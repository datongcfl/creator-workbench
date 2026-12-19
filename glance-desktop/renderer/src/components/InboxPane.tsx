import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Check, RefreshCw, ShieldCheck, Sparkles, X } from 'lucide-react';
import { AiEngineBar } from './AiEngineBar';
import type { AiActivityPayload, AuditLogEntry, GatePrefillDraft, InboxDetail, InboxItem, ModelConfigPublic, ReviewCard } from '../types';

interface InboxPaneProps {
  aiActivity?: AiActivityPayload;
  hasActiveModel?: boolean;
  modelConfig?: ModelConfigPublic | null;
  onConfigChange?: (next: ModelConfigPublic) => void;
  onOpenAccess?: () => void;
  onOpenUrl: (url: string) => void;
  onCountChange: (count: number | null) => void;
  onSendToGate?: (draft: GatePrefillDraft) => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

const VERDICT_LABEL: Record<ReviewCard['verdict'], string> = {
  approve: '建议同意',
  changes: '建议核对/修改',
  reject: '建议打回',
};

const VERDICT_VARIANT: Record<ReviewCard['verdict'], 'success' | 'warning' | 'error'> = {
  approve: 'success',
  changes: 'warning',
  reject: 'error',
};

export const InboxPane: React.FC<InboxPaneProps> = ({
  aiActivity,
  hasActiveModel = false,
  modelConfig,
  onConfigChange,
  onOpenAccess,
  onOpenUrl,
  onCountChange,
  onSendToGate,
  onNotify,
}) => {
  const [items, setItems] = useState<InboxItem[]>([]);
  const [prCount, setPrCount] = useState<number | null>(null);
  const [issueCount, setIssueCount] = useState<number | null>(null);
  const [filterKind, setFilterKind] = useState<'all' | 'pr' | 'issue'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [detail, setDetail] = useState<InboxDetail | null>(null);
  const [review, setReview] = useState<ReviewCard | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [traceFocus, setTraceFocus] = useState<{ id: string | null; token: number }>({ id: null, token: 0 });
  const openTraceDetail = (traceId?: string | null) => {
    if (!traceId) return;
    setTraceFocus((prev) => ({ id: traceId, token: prev.token + 1 }));
  };
  const reviewRequest = useRef(0);
  const inboxRequest = useRef(0);
  const auditRequest = useRef(0);

  const [confirmApprove, setConfirmApprove] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [replyDraft, setReplyDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditItems, setAuditItems] = useState<AuditLogEntry[]>([]);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditNotice, setAuditNotice] = useState('仅显示当前账号绑定的本地记录；不是防篡改日志。');
  const [inboxMeta, setInboxMeta] = useState<{
    stale?: boolean;
    staleError?: string | null;
    fetchedAt?: string;
    truncated?: boolean;
    truncationWarning?: string | null;
    returnedCount?: number;
    totalCount?: number;
  }>({});

  const resetReview = useCallback(() => {
    reviewRequest.current++;
    setSelectedId(null);
    setDetail(null);
    setReview(null);
    setReviewError(null);
    setReplyDraft('');
    setReviewLoading(false);
    setConfirmApprove(false);
    setRejectOpen(false);
  }, []);

  const loadAuditLog = useCallback(async () => {
    const requestId = ++auditRequest.current;
    try {
      const res = await window.workbenchAPI.getAuditLog({ limit: 20 });
      if (requestId !== auditRequest.current) return;
      setAuditItems(res.items || []);
      setAuditError(res.readError || null);
      setAuditNotice(res.notice || '仅显示当前账号绑定的本地记录；不是防篡改日志。');
    } catch (err) {
      if (requestId !== auditRequest.current) return;
      setAuditError(err instanceof Error ? err.message : '审计日志读取失败');
    }
  }, []);

  const loadInbox = useCallback(async () => {
    const requestId = ++inboxRequest.current;
    resetReview();
    setLoading(true);
    setError(null);
    try {
      const res = await window.workbenchAPI.getInbox();
      if (requestId !== inboxRequest.current) return;
      setItems(res.items || []);
      setPrCount(res.prCount || 0);
      setIssueCount(res.issueCount || 0);
      setInboxMeta({
        stale: Boolean(res.stale),
        staleError: res.staleError || null,
        fetchedAt: res.fetchedAt,
        truncated: Boolean(res.truncated),
        truncationWarning: res.truncationWarning || null,
        returnedCount: res.returnedCount ?? (res.items || []).length,
        totalCount: res.totalCount ?? (res.items || []).length,
      });
      onCountChange(res.stale || res.truncated ? null : res.totalCount);
    } catch (err) {
      if (requestId !== inboxRequest.current) return;
      onCountChange(null);
      setError(err instanceof Error ? err.message : '无法获取待审动态');
    } finally {
      if (requestId === inboxRequest.current) setLoading(false);
    }
  }, [onCountChange, resetReview]);

  useEffect(() => {
    loadInbox();
    loadAuditLog();
    return () => { inboxRequest.current++; reviewRequest.current++; auditRequest.current++; };
  }, [loadAuditLog, loadInbox]);

  useEffect(() => {
    if (selectedId && !items.some(item => item.id === selectedId)) resetReview();
  }, [items, selectedId, resetReview]);

  const handleSelectItem = async (item: InboxItem, forceAi = false) => {
    const requestId = ++reviewRequest.current;
    setSelectedId(item.id);
    setDetail(null);
    setReview(null);
    setReviewError(null);
    setReplyDraft('');
    setConfirmApprove(false);
    setRejectOpen(false);
    onOpenUrl(item.url);

    setReviewLoading(true);
    try {
      const res = await window.workbenchAPI.reviewInboxItem({
        repo: item.repo,
        number: item.number,
        kind: item.kind,
        forceAi,
      });
      if (requestId !== reviewRequest.current) return;
      if (res.detail.repo !== item.repo || res.detail.number !== item.number || res.detail.kind !== item.kind) {
        throw new Error('审片详情与当前条目不一致，请重试。');
      }
      setDetail(res.detail);
      setReview(res.review);
      setReplyDraft(res.review.draftReply || '');
    } catch (err) {
      if (requestId !== reviewRequest.current) return;
      const message = err instanceof Error ? err.message : '读取审片详情失败';
      setReviewError(message);
      onNotify(message, 'error');
    } finally {
      if (requestId === reviewRequest.current) setReviewLoading(false);
    }
  };

  const handleApprove = async (item: InboxItem) => {
    setSubmitting(true);
    try {
      const res = await window.workbenchAPI.approveInboxItem({
        repo: item.repo,
        number: item.number,
        kind: item.kind,
        comment: replyDraft.trim() || undefined,
        expectedHeadSha: detail?.headRefOid,
      });
      if (res?.auditWarning) {
        onNotify(res.auditWarning, 'error');
      } else if (res?.commentWarning) {
        onNotify(res.commentWarning, 'error');
      } else {
        onNotify(
          item.kind === 'pr'
            ? `已同意并合并 ${item.repo} #${item.number}`
            : `已同意并关闭 ${item.repo} #${item.number}`,
        );
      }
      setSelectedId(null);
      setDetail(null);
      setReview(null);
      setConfirmApprove(false);
      await loadInbox();
      await loadAuditLog();
    } catch (err) {
      await loadAuditLog();
      onNotify(err instanceof Error ? err.message : '合并或关闭失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async (item: InboxItem, closeItem: boolean) => {
    setSubmitting(true);
    try {
      const res = await window.workbenchAPI.rejectInboxItem({
        repo: item.repo,
        number: item.number,
        kind: item.kind,
        reason: replyDraft.trim() || '暂不合并，请按意见修改后再提交。',
        closeItem,
      });
      if (res?.auditWarning) {
        onNotify(res.auditWarning, 'error');
      } else {
        onNotify(closeItem ? `已打回并关闭 #${item.number}` : `已发送审片意见到 #${item.number}`);
      }
      setRejectOpen(false);
      if (closeItem) {
        setSelectedId(null);
        setDetail(null);
        setReview(null);
      }
      await loadInbox();
      await loadAuditLog();
    } catch (err) {
      await loadAuditLog();
      onNotify(err instanceof Error ? err.message : '发送回复失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const visibleItems = items.filter((item) =>
    filterKind === 'all' ? true : item.kind === filterKind,
  );
  const activeProvider = modelConfig?.providers?.find((provider) => provider.id === modelConfig.activeId) || null;
  const activeEngineName = activeProvider?.name || '';

  return (
    <div className="wb-pane">
      <div className="wb-pane-head">
        <div>
          <Heading level={5} className="wb-section-heading">审片收件箱</Heading>
          <span className="wb-meta">
            待审 PR {error ? '未知' : prCount ?? '—'} 个 · 待办 Issue {error ? '未知' : issueCount ?? '—'} 个
          </span>
        </div>
        <div className="wb-card-actions">
          <Button
            label={auditOpen ? '收起审计' : `审计 (${auditItems.length})`}
            variant="ghost"
            size="sm"
            onClick={() => {
              setAuditOpen((v) => !v);
              loadAuditLog();
            }}
          />
          <IconButton
            label="刷新审片队列"
            icon={<RefreshCw size={14} />}
            variant="secondary"
            size="sm"
            isLoading={loading}
            onClick={loadInbox}
          />
        </div>
      </div>

      <AiEngineBar
        aiActivity={aiActivity}
        config={modelConfig}
        onConfigChange={onConfigChange}
        onOpenAccess={onOpenAccess}
        onNotify={onNotify}
        focusTraceId={traceFocus.id}
        focusToken={traceFocus.token}
      />

      {auditOpen && (
        <Card padding={3} variant="default">
          <div className="wb-gate-ctx-box">
            <div className="wb-repo-head">
              <span className="wb-gate-label">当前账号可见的本地审计记录</span>
              <Button label="刷新" variant="ghost" size="sm" onClick={loadAuditLog} />
            </div>
            <div className="wb-meta wb-source-status">{auditNotice}</div>
            {auditError && <div className="wb-gate-note">{auditError}</div>}
            {auditItems.length === 0 ? (
              <div className="wb-gate-note">当前可见范围没有记录；不等于所有操作都未发生。</div>
            ) : (
              <div className="wb-gate-history-list">
                {auditItems.slice(0, 6).map((a) => (
                  <div key={a.id} className="wb-gate-history-item">
                    <div className="wb-repo-head">
                      <span className="wb-meta">
                        {a.action} · {a.repo}
                        {a.number ? ` #${a.number}` : ''}
                        {a.headSha ? ` (${a.headSha.slice(0, 7)})` : ''}
                      </span>
                      <Badge
                        label={a.blocked ? '已拦截' : a.ok ? '成功' : '失败'}
                        variant={a.ok ? 'success' : a.blocked ? 'warning' : 'error'}
                      />
                    </div>
                    {(a.error || a.detail) && (
                      <div className="wb-gate-note">{a.error || a.detail}</div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      )}

      <SegmentedControl
        value={filterKind}
        onChange={(v) => setFilterKind(v as 'all' | 'pr' | 'issue')}
        label="审片类型筛选"
        size="sm"
        layout="fill"
      >
        <SegmentedControlItem value="all" label={`全部 (${error ? '未知' : items.length})`} />
        <SegmentedControlItem value="pr" label={`PR (${error ? '未知' : prCount ?? '—'})`} />
        <SegmentedControlItem value="issue" label={`Issue (${error ? '未知' : issueCount ?? '—'})`} />
      </SegmentedControl>

      {inboxMeta.stale && (
        <Banner
          status="warning"
          title="GitHub 回源失败，当前展示为历史缓存"
          description={
            inboxMeta.fetchedAt
              ? `缓存时间：${new Date(inboxMeta.fetchedAt).toLocaleString('zh-CN')} · ${inboxMeta.staleError || '请稍后重试'}`
              : inboxMeta.staleError || '请检查网络或 gh 登录状态后重试'
          }
        />
      )}

      {inboxMeta.truncated && inboxMeta.truncationWarning && (
        <Banner
          status="warning"
          title="待审列表已分页截断"
          description={inboxMeta.truncationWarning}
        />
      )}

      {error ? (
        <EmptyState
          title="审片收件箱加载失败"
          description={error}
          isCompact
          actions={<Button label="重试" variant="primary" size="sm" onClick={loadInbox} />}
        />
      ) : loading && items.length === 0 ? (
        <div className="wb-scroll-list">
          <Skeleton height={80} radius={3} />
          <Skeleton height={80} radius={3} />
          <Skeleton height={80} radius={3} />
        </div>
      ) : visibleItems.length === 0 ? (
        <EmptyState
          title="当前没有待审 PR 或 Issue"
          description="所有仓库都很干净，无需你拍板。"
          isCompact
        />
      ) : (
        <div className="wb-scroll-list">
          {visibleItems.map((item) => {
            const isSelected = selectedId === item.id;
            return (
              <div
                key={item.id}
                className={`wb-repo-card wb-inbox-item${isSelected ? ' is-current' : ''}`}
                onClick={() => handleSelectItem(item, false)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    handleSelectItem(item, false);
                  }
                }}
              >
                <Card padding={3} variant="default">
                  <div className="wb-repo-card-inner">
                    <div className="wb-repo-head">
                      <span className="wb-meta">
                        {item.repo} · #{item.number}
                      </span>
                      <Badge
                        label={item.kind === 'pr' ? 'PR' : 'Issue'}
                        variant={item.kind === 'pr' ? 'info' : 'warning'}
                      />
                    </div>

                    <div className="wb-repo-title" style={{ whiteSpace: 'normal' }}>
                      {item.title}
                    </div>

                    <div className="wb-meta">
                      <span>@{item.author}</span>
                      <span>·</span>
                      <span>{item.updatedText}</span>
                      <span>·</span>
                      <span>{item.commentsCount} 评论</span>
                    </div>

                    {isSelected && (
                      <div className="wb-review-card" onClick={(e) => e.stopPropagation()}>
                        {reviewLoading ? (
                          <>
                            <Skeleton height={18} radius={2} />
                            <Skeleton height={44} radius={2} />
                          </>
                        ) : reviewError ? (
                          <Banner status="error" title="审片详情未加载" description={reviewError} />
                        ) : review && detail ? (
                          <>
                            <div className="wb-repo-head">
                              <div className="wb-repo-badges">
                                <Badge
                                  label={VERDICT_LABEL[review.verdict]}
                                  variant={VERDICT_VARIANT[review.verdict]}
                                />
                                <Badge
                                  label={
                                    review.mode === 'ai'
                                      ? `AI 审片 · ${review.providerName || '默认模型'}`
                                      : '规则预审'
                                  }
                                  variant="neutral"
                                />
                                {review.mode === 'ai' && (review.providerKind || typeof review.durationMs === 'number') && (
                                  <span className="wb-meta">
                                    {review.providerKind === 'cli' ? '本机 CLI' : review.providerKind === 'api' ? '云端 API' : ''}
                                    {review.providerKind && typeof review.durationMs === 'number' ? ' · ' : ''}
                                    {typeof review.durationMs === 'number' ? `耗时 ${(review.durationMs / 1000).toFixed(1)}s` : ''}
                                  </span>
                                )}
                              </div>
                              <Button
                                label={hasActiveModel
                                  ? (activeEngineName ? `用 ${activeEngineName} 复核` : 'AI 复核')
                                  : '接入 AI 后可用'}
                                isDisabled={!hasActiveModel}
                                variant="ghost"
                                size="sm"
                                icon={<Sparkles size={12} />}
                                onClick={() => handleSelectItem(item, true)}
                              />
                            </div>

                            {review.aiError && (
                              <div className="wb-meta" style={{ whiteSpace: 'normal' }}>
                                提示：{review.aiError}
                              </div>
                            )}
                            {review.aiRawReply && (
                              <div className="wb-ai-trace-section" data-testid="inbox-ai-raw-reply">
                                <div className="wb-panel-label">模型原始回复（脱敏）</div>
                                <pre className="wb-ai-pre">{review.aiRawReply}</pre>
                              </div>
                            )}
                            {review.traceId && (review.mode === 'ai' || review.aiError || review.aiRawReply) && (
                              <div className="wb-card-actions">
                                <Button
                                  label="查看本次输入与原文"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => openTraceDetail(review.traceId)}
                                />
                              </div>
                            )}
                            {detail.warnings && detail.warnings.length > 0 && (
                              <div className="wb-meta" style={{ whiteSpace: 'normal' }}>
                                读取告警：{detail.warnings.join('；')}
                              </div>
                            )}

                            <div className="wb-repo-desc" style={{ WebkitLineClamp: 4 }}>
                              {review.summary}
                            </div>

                            {detail.kind === 'pr' && (
                              <div className="wb-meta">
                                改动 {detail.changedFiles} 个文件 · +{detail.additions} / -{detail.deletions}
                                {detail.headRefOid ? ` · 提交 ${detail.headRefOid.slice(0, 7)}` : ''}
                              </div>
                            )}

                            <ul className="wb-risk-list">
                              {review.risks.map((r, idx) => (
                                <li key={idx}>{r}</li>
                              ))}
                            </ul>

                            <div className="wb-repo-memo">{review.suggestion}</div>

                            <Divider variant="subtle" />

                            {confirmApprove ? (
                              <div className="wb-editor-row">
                                <span className="wb-meta">
                                  {item.kind === 'pr'
                                    ? '确认在 GitHub 合并此 PR？'
                                    : '确认关闭此 Issue？'}
                                </span>
                                <div className="wb-card-actions">
                                  <Button
                                    label="取消"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setConfirmApprove(false)}
                                  />
                                  <Button
                                    label={item.kind === 'pr' ? '确认合并' : '确认关闭'}
                                    variant="primary"
                                    size="sm"
                                    isLoading={submitting}
                                    onClick={() => handleApprove(item)}
                                  />
                                </div>
                              </div>
                            ) : rejectOpen ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                <TextInput
                                  label="审片回复内容"
                                  isLabelHidden
                                  value={replyDraft}
                                  onChange={setReplyDraft}
                                  placeholder="写下给作者或 Agent 的修改意见..."
                                  size="sm"
                                />
                                <div className="wb-editor-row">
                                  <Button
                                    label="取消"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setRejectOpen(false)}
                                  />
                                  <div className="wb-card-actions">
                                    <Button
                                      label="仅发留言"
                                      variant="secondary"
                                      size="sm"
                                      isLoading={submitting}
                                      onClick={() => handleReject(item, false)}
                                    />
                                    <Button
                                      label="打回并关闭"
                                      variant="destructive"
                                      size="sm"
                                      isLoading={submitting}
                                      onClick={() => handleReject(item, true)}
                                    />
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <div className="wb-editor-row" style={{ flexWrap: 'wrap' }}>
                                <div className="wb-card-actions">
                                  <Button
                                    label="只读 Beta：未启用写入"
                                    isDisabled={true}
                                    variant="primary"
                                    size="sm"
                                    icon={<Check size={14} />}
                                    onClick={() => setConfirmApprove(true)}
                                  />
                                  <Button
                                    label="打回 / 留言"
                                    isDisabled={true}
                                    variant="secondary"
                                    size="sm"
                                    icon={<X size={14} />}
                                    onClick={() => setRejectOpen(true)}
                                  />
                                </div>
                                {onSendToGate && (
                                  <Button
                                    label="送进后门交叉复核"
                                    isDisabled={true}
                                    variant="ghost"
                                    size="sm"
                                    icon={<ShieldCheck size={13} />}
                                    onClick={() => {
                                      const filesText = detail.files
                                        .slice(0, 12)
                                        .map((f) => `- ${f.path} (+${f.additions}/-${f.deletions})`)
                                        .join('\n');
                                      onSendToGate({
                                        domainPack: 'github',
                                        gate: 'post',
                                        targetRepo: item.repo,
                                        targetInboxItem: {
                                          repo: item.repo,
                                          number: item.number,
                                          kind: item.kind,
                                          url: item.url,
                                          title: item.title,
                                          headRefOid: detail.headRefOid,
                                        },
                                        topic: `请交叉复核 ${item.repo} ${item.kind.toUpperCase()} #${item.number}「${item.title}」是否存在隐患或返工点`,
                                        contextText: [
                                          `仓库：${item.repo} · ${item.kind.toUpperCase()} #${item.number}`,
                                          `标题：${detail.title}`,
                                          `统计：改动 ${detail.changedFiles} 文件 (+${detail.additions}/-${detail.deletions})`,
                                          detail.body ? `正文：\n${detail.body.slice(0, 1200)}` : '',
                                          filesText ? `变更文件：\n${filesText}` : '',
                                          detail.readmeSnippet ? `README：\n${detail.readmeSnippet.slice(0, 600)}` : '',
                                        ]
                                          .filter(Boolean)
                                          .join('\n\n'),
                                      });
                                    }}
                                  />
                                )}
                              </div>
                            )}
                          </>
                        ) : null}
                      </div>
                    )}
                  </div>
                </Card>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
