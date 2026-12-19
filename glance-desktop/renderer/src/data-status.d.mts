export function patrolPresentation(
  report: {
    stale?: boolean;
    truncated?: boolean;
    sourceTruncated?: boolean;
    findingsTruncated?: boolean;
    staleError?: string | null;
    truncationWarning?: string | null;
  } | null,
  loading: boolean,
  error: string | null,
): { state: string; title: string; description: string };
