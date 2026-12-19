import type { PageNotifier } from '../page-feedback';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { RefreshCw, Sparkles, X } from 'lucide-react';
import type {
  AiActiveRun,
  AiActivityPayload,
  AiTraceEntry,
  AiTraceSummary,
  ModelConfigPublic,
  ModelProviderPublic,
} from '../types';

interface AiEngineBarProps {
  config?: ModelConfigPublic | null;
  onConfigChange?: (next: ModelConfigPublic) => void;
  onOpenAccess?: () => void;
  onNotify?: PageNotifier;
  focusTraceId?: string | null;
  focusToken?: number;
  aiActivity?: AiActivityPayload;
}

const STATUS_LABEL: Record<AiTraceSummary['status'], string> = {
  ok: '成功',
  fallback: '已降级',
  error: '失败',
  aborted: '已中止',
};

const STATUS_VARIANT: Record<AiTraceSummary['status'], 'success' | 'warning' | 'error' | 'neutral'> = {
  ok: 'success',
  fallback: 'warning',
  error: 'error',
  aborted: 'neutral',
};

const TASK_LABELS: Record<string, string> = {
  patrol_plan: 'AI 维护规划',
  patrol_summary: 'AI 巡检总结',
  parts_search_terms: '提炼配件检索词',
  parts_eval: '配件适配评估',
  inbox_review: 'AI 审片复核',
  model_test: '引擎连通测试',
};

function providerLabel(provider?: Pick<ModelProviderPublic, 'kind' | 'name'> | null): string {
  if (!provider) return '尚未接入 AI 引擎';
  return `${provider.kind === 'cli' ? 'CLI' : '云端'} · ${provider.name}`;
}

function traceEngineLabel(trace: Pick<AiTraceSummary, 'providerName' | 'providerKind'>): string {
  if (!trace.providerName) return '未记录引擎';
  return `${trace.providerName}（${trace.providerKind === 'cli' ? '本机 CLI' : '云端 API'}）`;
}

function runEngineLabel(run: AiActiveRun): string {
  if (!run.providerName) return '未记录引擎';
  return `${run.providerName}（${run.providerKind === 'cli' ? '本机 CLI' : '云端 API'}）`;
}

function formatTime(value: string): string {
  const ts = Date.parse(value);
  if (!Number.isFinite(ts)) return value || '—';
  return new Date(ts).toLocaleString('zh-CN');
}

function formatDuration(ms?: number | null): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—';
  return `${(ms / 1000).toFixed(1)}s`;
}

function friendlyError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  const stripped = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '');
  const codeMatch = stripped.match(/^[A-Z][A-Z0-9_]+\|/);
  return codeMatch ? stripped.slice(codeMatch[0].length) : stripped;
}

export const AiEngineBar: React.FC<AiEngineBarProps> = ({
  config,
  onConfigChange,
  onOpenAccess,
  onNotify,
  focusTraceId,
  focusToken,
  aiActivity,
}) => {
  const [localConfig, setLocalConfig] = useState<ModelConfigPublic | null>(config ?? null);
  const [switching, setSwitching] = useState(false);
  const [cancellingIds, setCancellingIds] = useState<string[]>([]);
  const cancellationRequests = useRef(new Set<string>());
  const [localActiveRuns, setLocalActiveRuns] = useState<AiActiveRun[]>([]);
  const [localLatestTrace, setLocalLatestTrace] = useState<AiTraceSummary | null>(null);
  const activeRuns = aiActivity === undefined ? localActiveRuns :
    aiActivity.activeRuns ?? (aiActivity.activeRun ? [aiActivity.activeRun] : []);
  const hasActiveRuns = activeRuns.length > 0;
  const latestTrace = aiActivity !== undefined ? aiActivity.latestTrace : localLatestTrace;
  const [nowTs, setNowTs] = useState(() => Date.now());

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [traces, setTraces] = useState<AiTraceSummary[]>([]);
  const [parseErrorCount, setParseErrorCount] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [detail, setDetail] = useState<AiTraceEntry | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const detailRequest = useRef(0);
  const listRequest = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      detailRequest.current++;
      listRequest.current++;
    };
  }, []);

  useEffect(() => {
    if (config !== undefined) setLocalConfig(config);
  }, [config]);

  useEffect(() => {
    if (config !== undefined) return;
    let cancelled = false;
    if (typeof window.workbenchAPI?.getModelConfig !== 'function') return;
    window.workbenchAPI.getModelConfig()
      .then((next) => { if (!cancelled) setLocalConfig(next); })
      .catch(() => { /* 引擎栏读取失败时保持未接入提示 */ });
    return () => { cancelled = true; };
  }, [config]);

  useEffect(() => {
    // When mounted inside App the activity state is lifted to App so switching tabs
    // does not unmount and lose live progress. Keep a local fallback for standalone mounts.
    if (aiActivity !== undefined) return;
    if (typeof window.workbenchAPI?.onAiActivity !== 'function') return;
    const unsubscribe = window.workbenchAPI.onAiActivity((payload: AiActivityPayload) => {
      setLocalActiveRuns(payload?.activeRuns ?? (payload?.activeRun ? [payload.activeRun] : []));
      setLocalLatestTrace(payload?.latestTrace ?? null);
      if (payload?.activeRun || payload?.activeRuns?.length) setNowTs(Date.now());
    });
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [aiActivity]);

  useEffect(() => {
    if (!hasActiveRuns) return;
    setNowTs(Date.now());
    const timer = window.setInterval(() => setNowTs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveRuns]);

  const loadTraceList = useCallback(async () => {
    const requestId = ++listRequest.current;
    if (typeof window.workbenchAPI?.getAiTraces !== 'function') {
      setTraces([]);
      setListError('当前会话不支持读取 AI 过程记录');
      return;
    }
    setListLoading(true);
    setListError(null);
    try {
      const res = await window.workbenchAPI.getAiTraces({ limit: 40 });
      if (!mountedRef.current || requestId !== listRequest.current) return;
      setTraces(Array.isArray(res?.items) ? res.items : []);
      setParseErrorCount(typeof res?.parseErrorCount === 'number' ? res.parseErrorCount : 0);
    } catch (err) {
      if (!mountedRef.current || requestId !== listRequest.current) return;
      setListError(friendlyError(err, '读取 AI 过程记录失败'));
      setTraces([]);
    } finally {
      if (mountedRef.current && requestId === listRequest.current) setListLoading(false);
    }
  }, []);

  const openTraceDetail = useCallback(async (id: string) => {
    const requestId = ++detailRequest.current;
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    if (typeof window.workbenchAPI?.getAiTraceDetail !== 'function') {
      setDetailLoading(false);
      setDetailError('当前会话不支持查看 AI 过程详情');
      return;
    }
    try {
      const entry = await window.workbenchAPI.getAiTraceDetail(id);
      if (!mountedRef.current || requestId !== detailRequest.current) return;
      if (!entry) {
        setDetailError('未找到该调用记录（可能已轮转，或不属于当前绑定账号）');
      } else {
        setDetail(entry);
      }
    } catch (err) {
      if (!mountedRef.current || requestId !== detailRequest.current) return;
      setDetailError(friendlyError(err, '读取 AI 过程详情失败'));
    } finally {
      if (mountedRef.current && requestId === detailRequest.current) setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!focusTraceId) return;
    setDrawerOpen(true);
    setDetail(null);
    setDetailError(null);
    void openTraceDetail(focusTraceId);
  }, [focusTraceId, focusToken, openTraceDetail]);

  useEffect(() => {
    if (drawerOpen) void loadTraceList();
  }, [drawerOpen, latestTrace?.id, loadTraceList]);

  const providers = localConfig?.providers || [];
  const activeProvider = providers.find((provider) => provider.id === localConfig?.activeId) || null;
  const usableProviders = providers.filter((provider) => provider.kind === 'cli' || provider.hasKey === true);

  const handleSwitchEngine = async (id: string) => {
    if (!id) return;
    const notify = onNotify?.begin?.('default-provider') ?? onNotify;
    setSwitching(true);
    try {
      if (typeof window.workbenchAPI?.setActiveModel !== 'function') {
        throw new Error('当前会话不支持切换 AI 引擎');
      }
      const next = await window.workbenchAPI.setActiveModel(id);
      if (!mountedRef.current) return;
      setLocalConfig(next);
      onConfigChange?.(next);
      const picked = next.providers.find((provider) => provider.id === next.activeId);
      notify?.(`已切换 AI 引擎：${picked ? providerLabel(picked) : id}`);
    } catch (err) {
      if (!mountedRef.current) return;
      notify?.(friendlyError(err, '切换 AI 引擎失败'), 'error');
    } finally {
      if (mountedRef.current) setSwitching(false);
    }
  };

  const handleCancelRun = async (run: AiActiveRun) => {
    if (run.status === 'cancelling' || cancellationRequests.current.has(run.id)) return;
    const notify = onNotify?.begin?.('cancel-task:' + run.id) ?? onNotify;
    if (typeof window.workbenchAPI?.cancelAiRun !== 'function') {
      notify?.('当前会话不支持取消 AI 任务', 'error');
      return;
    }
    cancellationRequests.current.add(run.id);
    setCancellingIds(ids => [...ids, run.id]);
    try {
      const res = await window.workbenchAPI.cancelAiRun(run.id);
      if (!mountedRef.current) return;
      if (res?.cancelled) notify?.(`已请求停止「${run.taskLabel}」，正在终止底层请求…`);
      else notify?.(`「${run.taskLabel}」已结束，无需取消`);
    } catch (err) {
      if (mountedRef.current) notify?.(friendlyError(err, '取消 AI 任务失败'), 'error');
    } finally {
      cancellationRequests.current.delete(run.id);
      if (mountedRef.current) setCancellingIds(ids => ids.filter(id => id !== run.id));
    }
  };

  const closeDrawer = () => {
    detailRequest.current++;
    listRequest.current++;
    setDrawerOpen(false);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(false);
    setListError(null);
    setListLoading(false);
  };

  const backToList = () => {
    detailRequest.current++;
    setDetail(null);
    setDetailError(null);
    setDetailLoading(false);
    void loadTraceList();
  };

  return (
    <>
      <div className="wb-ai-engine-bar" data-testid="ai-engine-bar">
        <div className="wb-ai-engine-bar-main">
          <span className="wb-ai-engine-icon" aria-hidden="true" title="当前 AI 引擎">
            <Sparkles size={13} />
          </span>
          {usableProviders.length === 0 ? (onOpenAccess ? (
            <button
              type="button"
              className="wb-ai-engine-empty-link"
              data-testid="ai-engine-empty"
              onClick={onOpenAccess}
            >
              尚未接入 AI 引擎 · 去接入
            </button>
          ) : (
            <span className="wb-meta" data-testid="ai-engine-empty">尚未接入 AI 引擎</span>
          )) : (
            <select
              className="wb-select wb-ai-engine-select"
              data-testid="ai-engine-select"
              aria-label="当前 AI 引擎"
              title={activeProvider ? providerLabel(activeProvider) : '请选择 AI 引擎'}
              value={activeProvider?.id || ''}
              disabled={switching}
              onChange={(e) => { void handleSwitchEngine(e.target.value); }}
            >
              {!activeProvider && <option value="">请选择 AI 引擎</option>}
              {usableProviders.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  [{provider.kind === 'cli' ? 'CLI' : '云端'}] {provider.name}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="wb-ai-engine-actions">
          {latestTrace && !hasActiveRuns && (
            <button
              type="button"
              className="wb-ai-latest-trace"
              title={`最近一次调用：${STATUS_LABEL[latestTrace.status]} · ${latestTrace.taskLabel}`}
              aria-label={`最近一次调用：${STATUS_LABEL[latestTrace.status]} · ${latestTrace.taskLabel}`}
              onClick={() => {
                setDrawerOpen(true);
                void openTraceDetail(latestTrace.id);
              }}
            >
              <span className={`wb-ai-trace-dot is-${latestTrace.status}`} aria-hidden="true" />
              <span className="wb-ai-latest-trace-label">
                {STATUS_LABEL[latestTrace.status]} · {latestTrace.taskLabel}
              </span>
            </button>
          )}
          <Button
            label="过程记录"
            variant="secondary"
            size="sm"
            data-testid="ai-process-log-button"
            onClick={() => setDrawerOpen(true)}
          />
        </div>
      </div>

      {activeRuns.map((run) => (
        <div key={run.id} className="wb-ai-activity-banner" data-testid="ai-activity-banner" data-run-id={run.id} role="status">
          <span className="wb-ai-activity-dot" aria-hidden="true" />
          <span className="wb-ai-activity-text">
            {run.status === 'cancelling' ? '正在取消' : 'AI 执行中'}：{runEngineLabel(run)} · {run.stepLabel || run.taskLabel} · 已耗时 {Math.max(0, Math.floor((nowTs - Date.parse(run.startedAt)) / 1000))}s
          </span>
          <Button
            label="取消"
            variant="ghost"
            size="sm"
            icon={<X size={13} />}
            data-testid="ai-cancel-run-btn"
            isLoading={cancellingIds.includes(run.id) || run.status === 'cancelling'}
            onClick={() => { void handleCancelRun(run); }}
          />
        </div>
      ))}

      {drawerOpen && (
        <div
          className="wb-ai-trace-overlay"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeDrawer();
          }}
        >
          <aside className="wb-ai-trace-drawer" data-testid="ai-trace-drawer" aria-label="AI 过程记录">
            <div className="wb-ai-trace-drawer-head">
              <div>
                <span className="wb-panel-label">AI 过程记录</span>
              </div>
              <div className="wb-card-actions">
                {detail && (
                  <Button label="返回列表" variant="ghost" size="sm" onClick={backToList} />
                )}
                <Button
                  label="刷新"
                  variant="ghost"
                  size="sm"
                  icon={<RefreshCw size={12} />}
                  isLoading={listLoading}
                  onClick={() => { void loadTraceList(); }}
                />
                <Button
                  label="关闭"
                  variant="ghost"
                  size="sm"
                  icon={<X size={13} />}
                  onClick={closeDrawer}
                />
              </div>
            </div>

            {detailLoading ? (
              <div className="wb-ai-trace-empty">正在读取调用详情…</div>
            ) : detailError ? (
              <div className="wb-ai-trace-error" data-testid="ai-trace-detail-error">
                {detailError}
              </div>
            ) : detail ? (
              <div className="wb-ai-trace-detail" data-testid="ai-trace-detail">
                <div className="wb-ai-trace-detail-head">
                  <Badge label={STATUS_LABEL[detail.status]} variant={STATUS_VARIANT[detail.status]} />
                  <span className="wb-repo-title">{detail.taskLabel}</span>
                  <span className="wb-meta">
                    {traceEngineLabel(detail)} · 耗时 {formatDuration(detail.durationMs)}
                  </span>
                </div>
                <div className="wb-meta-wrap">
                  开始：{formatTime(detail.startedAt)} · 结束：{formatTime(detail.finishedAt)}
                  {detail.repoName ? ` · 仓库：${detail.repoName}` : ''}
                </div>
                <div className="wb-meta-wrap">
                  调用目标：{detail.providerTarget || '—'} · 记录 ID：{detail.id}
                </div>
                {(detail.taskType === 'patrol_plan' || detail.taskType === 'patrol_summary') && (
                  <div className="wb-meta-wrap">
                    生成于 {formatTime(detail.finishedAt)} · 扫描批次：{detail.scanBatchId || '旧记录未保存批次'}
                    {detail.scanCheckedAt ? ` · 扫描时间：${formatTime(detail.scanCheckedAt)}` : ''}
                  </div>
                )}
                {detail.parsedSummary && (
                  <div className="wb-ai-trace-section">
                    <div className="wb-panel-label">结构化结论摘要</div>
                    <div className="wb-ai-trace-text">{detail.parsedSummary}</div>
                  </div>
                )}
                {detail.error && (
                  <div className="wb-ai-trace-section">
                    <div className="wb-panel-label">错误原因</div>
                    <pre className="wb-ai-pre">{detail.error}</pre>
                  </div>
                )}
                <div className="wb-ai-trace-section">
                  <div className="wb-panel-label">本次输入摘要</div>
                  <pre className="wb-ai-pre" data-testid="ai-trace-detail-input">{detail.inputSummary || '（无输入摘要）'}</pre>
                </div>
                <details className="wb-ai-trace-section">
                  <summary className="wb-panel-label">系统提示词（脱敏预览）</summary>
                  <pre className="wb-ai-pre">{detail.systemPromptPreview || '（无系统提示词）'}</pre>
                </details>
                <div className="wb-ai-trace-section">
                  <div className="wb-panel-label">模型 / CLI 原始输出</div>
                  <pre className="wb-ai-pre" data-testid="ai-trace-detail-raw">{detail.rawOutput || '（无原始输出）'}</pre>
                </div>
                {detail.stderrPreview && (
                  <div className="wb-ai-trace-section">
                    <div className="wb-panel-label">CLI stderr</div>
                    <pre className="wb-ai-pre">{detail.stderrPreview}</pre>
                  </div>
                )}
              </div>
            ) : (
              <div className="wb-ai-trace-list" data-testid="ai-trace-list">
                {listError && <div className="wb-ai-trace-error">{listError}</div>}
                {parseErrorCount > 0 && (
                  <div className="wb-meta">已跳过 {parseErrorCount} 行损坏的轨迹记录。</div>
                )}
                {listLoading && traces.length === 0 ? (
                  <div className="wb-ai-trace-empty">正在读取过程记录…</div>
                ) : traces.length === 0 && !listError ? (
                  <div className="wb-ai-trace-empty">暂无 AI 调用记录。执行一次 AI 巡检、配件选型或审片复核后会出现在这里。</div>
                ) : traces.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="wb-ai-trace-item"
                    data-testid="ai-trace-item"
                    onClick={() => { void openTraceDetail(item.id); }}
                  >
                    <div className="wb-ai-trace-item-head">
                      <Badge label={STATUS_LABEL[item.status]} variant={STATUS_VARIANT[item.status]} />
                      <span className="wb-ai-trace-task">{item.taskLabel || TASK_LABELS[item.taskType] || item.taskType}</span>
                      <span className="wb-meta">{formatDuration(item.durationMs)}</span>
                    </div>
                    <div className="wb-meta">
                      {traceEngineLabel(item)} · {formatTime(item.startedAt)}
                      {item.repoName ? ` · ${item.repoName}` : ''}
                    </div>
                    <div className="wb-ai-trace-summary">
                      {item.parsedSummary || item.error || '（本次调用没有产出结构化摘要）'}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </aside>
        </div>
      )}
    </>
  );
};
