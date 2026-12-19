import type { PatrolPolicy, PatrolPolicyPatch } from '../types';
import { defaultPolicy } from './patrol-ui';

type Policies = Record<string, PatrolPolicy>;
type Edit = { repoKey: string; patch: PatrolPolicyPatch };
type Save = (repoKey: string, patch: PatrolPolicyPatch) => Promise<Policies>;

// One queue per verified desktop account session, not one queue per component mount.
export function createPatrolPolicyQueue(save: Save) {
  let persisted: Policies = {};
  let edits: Edit[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  let revision = 0;
  let stopped = false;
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };

  function snapshot() {
    const policies = { ...persisted };
    for (const { repoKey, patch } of edits) {
      const current = policies[repoKey] || defaultPolicy();
      const { toggleScope, toggleEnabled, ...values } = patch;
      policies[repoKey] = {
        ...current, ...values,
        ...(toggleScope ? { scopes: current.scopes.includes(toggleScope)
          ? current.scopes.filter(scope => scope !== toggleScope) : [...current.scopes, toggleScope] } : {}),
        ...(toggleEnabled ? { enabled: !current.enabled } : {}),
      };
    }
    return policies;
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
      if (stopped) return Promise.resolve(false);
      const edit = { repoKey, patch };
      edits.push(edit);
      revision++;
      notify();
      const run = async () => {
        if (stopped) return false;
        try {
          const saved = await save(repoKey, patch);
          if (stopped) return false;
          persisted = saved;
          return true;
        } finally {
          edits = edits.filter(item => item !== edit);
          revision++;
          if (!stopped) notify();
        }
      };
      const next = tail.then(run, run);
      tail = next.catch(() => {});
      return next;
    },
    stop() {
      stopped = true;
      persisted = {};
      edits = [];
      revision++;
      listeners.clear();
    },
  };
}
