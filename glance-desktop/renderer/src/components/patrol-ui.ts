import type {
  GateLevel,
  GuardrailMap,
  JobOrigin,
  MaintenanceJob,
  ModelProviderPublic,
  PatrolFinding,
  PatrolPolicy,
  PatrolScope,
  RepoItem,
  RepoMetaMap,
} from '../types';

export const PRIORITY_VARIANT: Record<PatrolFinding['priority'], 'error' | 'warning' | 'info'> = {
  P0: 'error',
  P1: 'warning',
  P2: 'info',
};

export const SCOPE_LABELS: Record<PatrolScope, string> = {
  deps: '升级',
  bugfix: '修Bug',
  feature: '功能',
  hygiene: '文档卫生',
};
export const ALL_SCOPES: PatrolScope[] = ['deps', 'bugfix', 'feature', 'hygiene'];
export const CATEGORY_LABELS: Record<PatrolScope, string> = {
  deps: '依赖',
  bugfix: '修Bug',
  feature: '功能',
  hygiene: '卫生',
};
export const STATUS_ORDER: Record<string, number> = { active: 0, maintaining: 1, shipped: 2, archived: 3 };
export const ORIGIN_META: Record<JobOrigin, { label: string; variant: 'neutral' | 'info' | 'success' }> = {
  patrol: { label: '巡检', variant: 'neutral' },
  parts: { label: '配件接入', variant: 'info' },
  manual: { label: '开发工单', variant: 'success' },
};
export const GATE_META: Record<GateLevel, { label: string; variant: 'neutral' | 'info' | 'warning' }> = {
  light: { label: '原型探索', variant: 'info' },
  standard: { label: '常规', variant: 'neutral' },
  strict: { label: '严格把关', variant: 'warning' },
};
export const JOB_ORIGIN_FILTERS: { value: 'all' | JobOrigin; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'patrol', label: '巡检' },
  { value: 'parts', label: '配件' },
  { value: 'manual', label: '开发' },
];
export const TERMINAL_STATUS_META: Record<'accepted' | 'rejected' | 'dismissed', { label: string; variant: 'success' | 'error' | 'neutral' }> = {
  accepted: { label: '已完成', variant: 'success' },
  rejected: { label: '已打回', variant: 'error' },
  dismissed: { label: '已忽略/暂缓', variant: 'neutral' },
};

export function generatedByMeta(job: MaintenanceJob): { label: string; variant: 'neutral' | 'info' } {
  const generatedBy = job.generatedBy;
  if (generatedBy?.mode === 'mcp') {
    return { label: `MCP · ${generatedBy.providerName || '外部 Agent'}`, variant: 'info' };
  }
  if (generatedBy?.mode === 'ai') {
    return { label: `AI · ${generatedBy.providerName || '模型'}`, variant: 'info' };
  }
  return { label: '规则生成', variant: 'neutral' };
}

export function friendlyError(err: unknown, fallback = '操作失败'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  const match = raw.match(/[A-Z][A-Z0-9_]+\|/);
  return match ? raw.slice((match.index || 0) + match[0].length) : raw;
}

export function defaultPolicy(): PatrolPolicy {
  return {
    enabled: false,
    scopes: ['deps', 'hygiene'],
    cadenceDays: 7,
    preferredProviderId: null,
    autonomyLevel: 'L0',
    verifyCommands: [],
    notes: '',
  };
}

export function providerLabelFor(job: MaintenanceJob, providers: ModelProviderPublic[]): string {
  if (job.assignedProviderId) {
    const known = providers.find((provider) => provider.id === job.assignedProviderId);
    if (known) return known.name;
    if (providers.length > 0) return '原指派引擎已删除（请重新指派）';
    if (job.assignedProviderName) return job.assignedProviderName;
    return '原指派引擎已删除（请重新指派）';
  }
  return job.assignedProviderName || '未指派';
}

export function repoNameByKey(repoKey: string, repos: RepoItem[]): string {
  const id = repoKey.startsWith('repo:') ? repoKey.slice(5) : '';
  const repo = repos.find((item) => String(item.id) === id);
  return repo ? repo.name : repoKey;
}

export function sortContractRepos(repos: RepoItem[], repoMeta: RepoMetaMap): RepoItem[] {
  return [...repos].sort((a, b) => {
    const aStatus = repoMeta[`repo:${a.id}`]?.status || '';
    const bStatus = repoMeta[`repo:${b.id}`]?.status || '';
    const order = (STATUS_ORDER[aStatus] ?? 2) - (STATUS_ORDER[bStatus] ?? 2);
    return order || a.name.localeCompare(b.name);
  });
}

export function guardrailScopeOptions(
  guardrails: GuardrailMap,
  policies: Record<string, PatrolPolicy>,
  sortedContractRepos: RepoItem[],
): string[] {
  return Array.from(new Set([
    'global',
    ...Object.keys(guardrails.byRepo || {}),
    ...Object.keys(policies),
    ...sortedContractRepos.map((repo) => `repo:${repo.id}`),
  ]));
}
