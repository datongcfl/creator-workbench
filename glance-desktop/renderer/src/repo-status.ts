import type { RepoStatus } from './types';

export const REPO_STATUS_LABELS: Record<RepoStatus, string> = {
  active: '进行中',
  maintaining: '维护中',
  shipped: '已定版',
  archived: '归档',
};
