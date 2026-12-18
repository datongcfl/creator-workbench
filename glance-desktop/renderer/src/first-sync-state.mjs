// Repository null means there has not been a successful snapshot. Zero is a real result.
export function firstSyncState(syncState, confirmedRepoCount) {
  if (syncState === 'loading') return 'loading';
  if (confirmedRepoCount === null) return 'unavailable';
  if (syncState === 'failed' || syncState === 'stale') return 'stale';
  if (syncState === 'partial') return 'partial';
  return confirmedRepoCount === 0 ? 'empty' : 'ready';
}
