export function patrolPresentation(report, loading, error) {
  if (!report) return { state: loading ? 'loading' : 'failed', title: loading ? '正在扫描...' : '巡检未完成', description: error || '尚无成功的巡检结果，请重试。' };
  if (error) return { state: 'failed', title: '本次巡检失败，保留上次结果', description: error };
  if (loading) return { state: 'loading', title: '正在扫描...', description: '暂显示上次巡检，不能据此确认当前结果。' };
  if (report.stale || report.truncated) return { state: report.stale ? 'stale' : 'partial', title: '巡检结果不完整', description: report.staleError || report.truncationWarning || '不能据此判断全库状态良好。' };
  return { state: 'complete', title: '本次规则巡检未发现提示项', description: '仅覆盖当前规则与已返回的数据，不代表完整质量或安全审计。' };
}
