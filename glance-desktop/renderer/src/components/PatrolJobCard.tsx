import React from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Check, Clock, Copy, ExternalLink, EyeOff, X } from 'lucide-react';
import type { MaintenanceJob, ModelProviderPublic, RepoItem } from '../types';
import {
  CATEGORY_LABELS,
  GATE_META,
  ORIGIN_META,
  PRIORITY_VARIANT,
  TERMINAL_STATUS_META,
  generatedByMeta,
  providerLabelFor,
} from './patrol-ui';

export interface PatrolJobCardProps {
  job: MaintenanceJob;
  mode: 'active' | 'history';
  expanded: boolean;
  actionBusy: boolean;
  rejectOpen: boolean;
  rejectNote: string;
  rejectPromote: boolean;
  rejectMarkAvoid: boolean;
  repos: RepoItem[];
  providers: ModelProviderPublic[];
  onOpenUrl: (url: string) => void;
  onToggleExpanded: (jobId: string) => void;
  onCopyHandoff: (job: MaintenanceJob) => void;
  onAccept: (job: MaintenanceJob) => void;
  onToggleReject: (job: MaintenanceJob) => void;
  onDismiss: (job: MaintenanceJob, action: 'snooze' | 'ignore') => void;
  onRejectNoteChange: (value: string) => void;
  onRejectPromoteChange: (value: boolean) => void;
  onRejectMarkAvoidChange: (value: boolean) => void;
  onCancelReject: () => void;
  onConfirmReject: (job: MaintenanceJob) => void;
}

function renderJobDetail(job: MaintenanceJob) {
  return (
    <div className="wb-ai-job-detail" data-testid={`job-brief-${job.id}`}>
      <div className="wb-ai-job-detail-section">
        <div className="wb-panel-label">上下文分析</div>
        <div className="wb-ai-trace-text">{job.brief.contextSummary || '（无上下文分析）'}</div>
      </div>
      <div className="wb-ai-job-detail-section">
        <div className="wb-panel-label">建议步骤</div>
        {job.brief.proposedSteps.length > 0 ? (
          <ol className="wb-ai-job-steps">
            {job.brief.proposedSteps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        ) : (
          <span className="wb-meta">（无建议步骤）</span>
        )}
      </div>
      <div className="wb-ai-job-detail-section">
        <div className="wb-panel-label">已应用红线</div>
        {job.brief.guardrailsApplied.length > 0 ? (
          <ul className="wb-ai-job-list">
            {job.brief.guardrailsApplied.map((rule, index) => (
              <li key={index}>{rule}</li>
            ))}
          </ul>
        ) : (
          <span className="wb-meta">（未应用红线）</span>
        )}
      </div>
      <div className="wb-ai-job-detail-section">
        <div className="wb-panel-label">验收命令</div>
        {job.brief.verifyCommands.length > 0 ? (
          <ul className="wb-ai-job-commands">
            {job.brief.verifyCommands.map((command, index) => (
              <li key={index}><code>{command}</code></li>
            ))}
          </ul>
        ) : (
          <span className="wb-meta">（未配置验收命令）</span>
        )}
      </div>
      <div className="wb-ai-job-detail-section">
        <div className="wb-panel-label">完整交接单原文</div>
        <pre className="wb-ai-pre wb-ai-handoff-pre">{job.brief.handoffPrompt}</pre>
      </div>
    </div>
  );
}

export function renderPatrolJobCard({
  job,
  mode,
  expanded,
  actionBusy,
  rejectOpen,
  rejectNote,
  rejectPromote,
  rejectMarkAvoid,
  repos,
  providers,
  onOpenUrl,
  onToggleExpanded,
  onCopyHandoff,
  onAccept,
  onToggleReject,
  onDismiss,
  onRejectNoteChange,
  onRejectPromoteChange,
  onRejectMarkAvoidChange,
  onCancelReject,
  onConfirmReject,
}: PatrolJobCardProps): React.ReactNode {
  const generatedBy = generatedByMeta(job);
  const terminal = mode === 'history' && (job.status === 'accepted' || job.status === 'rejected' || job.status === 'dismissed')
    ? TERMINAL_STATUS_META[job.status]
    : null;
  const repo = repos.find((item) => `repo:${item.id}` === job.repoKey);
  return (
    <div
      key={job.id}
      className="wb-patrol-card"
      data-testid={mode === 'history' ? 'patrol-history-job-card' : 'patrol-job-card'}
    >
      <Card padding={3} variant="default">
        <div className="wb-repo-card-inner">
          <div className="wb-repo-head">
            {mode === 'history' ? (
              <span className="wb-meta">{job.repoName}</span>
            ) : repo?.url ? (
              <button
                type="button"
                className="wb-meta"
                style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', textDecoration: 'underline' }}
                title="在右侧打开 GitHub 仓库视图"
                onClick={() => onOpenUrl(repo.url)}
              >
                {job.repoName} <ExternalLink size={11} />
              </button>
            ) : (
              <span className="wb-meta">{job.repoName}</span>
            )}
            <div className="wb-repo-badges">
              {terminal && <Badge label={terminal.label} variant={terminal.variant} />}
              <Badge label={generatedBy.label} variant={generatedBy.variant} />
              {mode === 'active' && (
                <Badge label={job.delta === 'new' ? '新增' : '持续'} variant={job.delta === 'new' ? 'info' : 'neutral'} />
              )}
              <Badge
                label={ORIGIN_META[job.origin ?? 'patrol'].label}
                variant={ORIGIN_META[job.origin ?? 'patrol'].variant}
              />
              <Badge
                label={GATE_META[job.gateLevel ?? 'standard'].label}
                variant={GATE_META[job.gateLevel ?? 'standard'].variant}
              />
              <Badge label={job.priority} variant={PRIORITY_VARIANT[job.priority]} />
            </div>
          </div>
          <div className="wb-repo-title" style={{ whiteSpace: 'normal' }}>{job.title}</div>
          <div className="wb-repo-desc" style={{ WebkitLineClamp: 4 }}>{job.rationale}</div>
          {job.partRef && (
            <div className="wb-meta">
              选定配件：
              <button
                type="button"
                style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', textDecoration: 'underline', color: 'inherit', font: 'inherit' }}
                title="打开配件源码仓库"
                onClick={() => onOpenUrl(job.partRef?.url || '')}
              >
                {job.partRef.fullName} <ExternalLink size={11} />
              </button>
              （{job.partRef.licenseName || '许可未核验'}）
            </div>
          )}
          {mode === 'history' ? (
            <div className="wb-meta">
              更新时间：{job.updatedAt ? new Date(job.updatedAt).toLocaleString('zh-CN') : '—'}
              {' · '}指派 Agent：{providerLabelFor(job, providers)}
            </div>
          ) : (
            <>
              <div className="wb-meta">
                {CATEGORY_LABELS[job.category]} · 指派 Agent：{providerLabelFor(job, providers)}
                {' · '}红线 {job.brief.guardrailsApplied.length} 条
                {job.brief.verifyCommands.length > 0 ? ` · 验收命令 ${job.brief.verifyCommands.length} 条` : ' · 未配置验收命令'}
              </div>
              {job.status === 'dispatched' && (
                <div className="wb-meta">已复制交接单，等待外部 Agent 执行。</div>
              )}
            </>
          )}
          {mode === 'history' && job.feedback?.note && (
            <div className="wb-repo-memo" data-testid="patrol-job-feedback-note">
              处理/打回记录：{job.feedback.note}
              {job.feedback.at ? `（${new Date(job.feedback.at).toLocaleString('zh-CN')}）` : ''}
            </div>
          )}
          <div className="wb-editor-row" style={{ flexWrap: 'wrap' }}>
            <Button
              label={expanded ? '收起详情' : '展开详情 / 预览交接单'}
              variant="secondary"
              size="sm"
              onClick={() => onToggleExpanded(job.id)}
            />
            <Button
              label="复制交接单"
              variant={mode === 'history' ? 'secondary' : 'primary'}
              size="sm"
              icon={<Copy size={13} />}
              isLoading={actionBusy}
              onClick={() => { void onCopyHandoff(job); }}
            />
            {mode === 'active' && (
              <>
                <Button
                  label="标记完成"
                  variant="secondary"
                  size="sm"
                  icon={<Check size={13} />}
                  isDisabled={actionBusy}
                  onClick={() => onAccept(job)}
                />
                <Button
                  label="打回 / 记红线"
                  variant="ghost"
                  size="sm"
                  icon={<X size={13} />}
                  isDisabled={actionBusy}
                  onClick={() => onToggleReject(job)}
                />
                <Button
                  label="暂缓 7 天"
                  variant="ghost"
                  size="sm"
                  icon={<Clock size={13} />}
                  isDisabled={actionBusy}
                  onClick={() => onDismiss(job, 'snooze')}
                />
                <Button
                  label="忽略此类"
                  variant="ghost"
                  size="sm"
                  icon={<EyeOff size={13} />}
                  isDisabled={actionBusy}
                  onClick={() => onDismiss(job, 'ignore')}
                />
              </>
            )}
          </div>
          {expanded && renderJobDetail(job)}
          {mode === 'active' && rejectOpen && (
            <div className="wb-panel-section" style={{ gap: 6 }}>
              <TextInput
                label="打回原因 / 新红线"
                value={rejectNote}
                onChange={onRejectNoteChange}
                placeholder="写下你否决的原因或必须遵守的约束..."
                size="sm"
                data-testid="patrol-reject-note"
              />
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                <input
                  type="checkbox"
                  data-testid="patrol-reject-promote"
                  checked={rejectPromote}
                  onChange={(e) => onRejectPromoteChange(e.target.checked)}
                />
                同步写入本仓库维护红线
              </label>
              {(job.origin ?? 'patrol') === 'parts' && job.partRef && (
                <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                  <input
                    type="checkbox"
                    data-testid="patrol-reject-avoid"
                    checked={rejectMarkAvoid}
                    onChange={(e) => onRejectMarkAvoidChange(e.target.checked)}
                  />
                  同步将该配件标为淘汰（保留原备注并追加打回原因，同时移出本仓库采用记录）
                </label>
              )}
              <div className="wb-card-actions">
                <Button
                  label="取消打回"
                  variant="ghost"
                  size="sm"
                  onClick={onCancelReject}
                />
                <Button
                  label="确认打回"
                  variant="destructive"
                  size="sm"
                  isLoading={actionBusy}
                  onClick={() => { void onConfirmReject(job); }}
                />
              </div>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
