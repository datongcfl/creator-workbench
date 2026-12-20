import type { PatrolPolicy, PatrolPolicyPatch, PatrolScope } from '../types';
import { defaultPolicy, friendlyError } from './patrol-ui';

type Policies = Record<string, PatrolPolicy>;
type Draft = { value: string };
type Edit = { repoKey: string; patch: PatrolPolicyPatch; field: string; draft?: Draft };
type Save = (repoKey: string, patch: PatrolPolicyPatch) => Promise<Policies>;
export type PatrolPolicyReceipt =
  | { field: string; state: 'pending' | 'saved' }
  | { field: string; state: 'failed'; message: string; retry: boolean };
type WriteStatus = { edit: Edit; receipt: PatrolPolicyReceipt };

function changeScope(scopes: PatrolScope[], scope: PatrolScope, enabled: boolean) {
  return enabled
    ? (scopes.includes(scope) ? scopes : [...scopes, scope])
    : scopes.filter(item => item !== scope);
}

// One queue, field receipt map and draft set per verified account session.
// Neither navigating away nor later replies can consume a different edit.
export function createPatrolPolicyQueue(save: Save) {
  let persisted: Policies = {};
  let edits: Edit[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  let revision = 0;
  let stopped = false;
  const drafts = new Map<string, Draft>();
  const receipts = new Map<string, Map<string, WriteStatus>>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };

  function snapshot() {
    const policies = { ...persisted };
    for (const { repoKey, patch } of edits) {
      const current = policies[repoKey] || defaultPolicy();
      const { setScope, ...values } = patch;
      policies[repoKey] = {
        ...current, ...values,
        ...(setScope ? { scopes: changeScope(current.scopes, setScope.scope, setScope.enabled) } : {}),
      };
    }
    return policies;
  }

  function submit(edit: Edit) {
    if (stopped) return Promise.resolve(false);
    const { repoKey, field, patch, draft } = edit;
    const repoReceipts = receipts.get(repoKey) ?? new Map<string, WriteStatus>();
    receipts.set(repoKey, repoReceipts);
    const status: WriteStatus = { edit, receipt: { field, state: 'pending' } };
    repoReceipts.set(field, status);
    edits.push(edit);
    revision++;
    notify();
    const run = async () => {
      if (stopped) return false;
      try {
        const saved = await save(repoKey, patch);
        if (stopped) return false;
        persisted = saved;
        status.receipt = { field, state: 'saved' };
        if (draft && drafts.get(repoKey) === draft) drafts.delete(repoKey);
        return true;
      } catch (err) {
        if (stopped) return false;
        const raw = err instanceof Error ? err.message : String(err);
        status.receipt = {
          field, state: 'failed', message: friendlyError(err, '维护契约保存失败'),
          // For an uncertain/committed write, follow the storage receipt's
          // instructions to verify first rather than inviting an immediate retry.
          retry: !/STORAGE_(?:WRITE_UNCERTAIN|COMMITTED_LOCK_ERROR)\|/.test(raw),
        };
        throw err;
      } finally {
        edits = edits.filter(item => item !== edit);
        revision++;
        if (!stopped) notify();
      }
    };
    const next = tail.then(run, run);
    tail = next.catch(() => {});
    return next;
  }

  return {
    snapshot,
    revision: () => revision,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    load(policies: Policies, readRevision: number) {
      if (!stopped && readRevision === revision && edits.length === 0) persisted = policies;
    },
    enqueue(repoKey: string, patch: PatrolPolicyPatch) {
      const current = snapshot()[repoKey] || defaultPolicy();
      const { toggleEnabled, toggleScope, ...values } = patch;
      const field = toggleScope ? `scope:${toggleScope}` : toggleEnabled ? 'enabled' : (Object.keys(values)[0] ?? '');
      const requested = {
        ...values,
        ...(toggleEnabled ? { enabled: !current.enabled } : {}),
        ...(toggleScope ? { setScope: { scope: toggleScope, enabled: !current.scopes.includes(toggleScope) } } : {}),
      };
      return submit({ repoKey, patch: requested, field });
    },
    retry(repoKey: string, field: string) {
      const status = receipts.get(repoKey)?.get(field);
      return status?.receipt.state === 'failed' && status.receipt.retry ? submit(status.edit) : Promise.resolve(false);
    },
    receipts(repoKey: string) {
      return [...(receipts.get(repoKey)?.values() ?? [])].map(status => status.receipt);
    },
    verifyDraft(repoKey: string) {
      const draft = drafts.get(repoKey);
      if (!draft) return undefined;
      const sending = receipts.get(repoKey)?.get('verifyCommands');
      return { value: draft.value, submitting: sending?.receipt.state === 'pending' && sending.edit.draft === draft };
    },
    saveVerifyCommands(repoKey: string) {
      const draft = drafts.get(repoKey);
      const current = snapshot()[repoKey] || defaultPolicy();
      const commands = draft
        ? draft.value.split(/[\n;]+/).map(item => item.trim()).filter(Boolean)
        : [...current.verifyCommands];
      return submit({ repoKey, field: 'verifyCommands', patch: { verifyCommands: commands }, draft });
    },
    setVerifyDraft(repoKey: string, value: string) {
      if (stopped) return;
      drafts.set(repoKey, { value });
      notify();
    },
    stop() {
      stopped = true;
      persisted = {};
      edits = [];
      drafts.clear();
      receipts.clear();
      revision++;
      listeners.clear();
    },
  };
}
