import React from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { REPO_STATUS_LABELS } from '../repo-status';
import type {
  ModelProviderPublic,
  PatrolCadenceDays,
  PatrolPolicy,
  PatrolScope,
  PatrolPolicyPatch,
  RepoItem,
  RepoMetaMap,
  RepoStatus,
} from '../types';
import type { PatrolPolicyReceipt } from './patrol-policy-queue';
import { ALL_SCOPES, SCOPE_LABELS, defaultPolicy, sortContractRepos } from './patrol-ui';

export interface PatrolContractsViewProps {
  autoPatrolHours: number;
  onUpdateAutoPatrol: (hours: number) => void;
  repos: RepoItem[];
  repoMeta: RepoMetaMap;
  policies: Record<string, PatrolPolicy>;
  providers: ModelProviderPublic[];
  getVerifyDraft: (repoKey: string) => { value: string; submitting: boolean } | undefined;
  saveVerifyCommands: (repoKey: string) => Promise<boolean>;
  getPolicyReceipts: (repoKey: string) => PatrolPolicyReceipt[];
  expandedContracts?: Record<string, boolean>;
  onToggleContractExpanded?: (repoKey: string) => void;
  savePolicyPatch: (repoKey: string, patch: PatrolPolicyPatch) => Promise<boolean>;
  onVerifyDraftChange: (repoKey: string, value: string) => void;
  retryPolicyField: (repoKey: string, field: string) => Promise<boolean>;
}

const CONTRACT_FIELD_LABELS: Record<string, string> = {
  enabled: '维护开关',
  cadenceDays: '维护周期',
  preferredProviderId: '指派引擎',
  verifyCommands: '验收命令',
};

function contractFieldLabel(field: string) {
  if (field.startsWith('scope:')) return `维护范围 · ${SCOPE_LABELS[field.slice(6) as PatrolScope]}`;
  return CONTRACT_FIELD_LABELS[field] || '维护契约';
}

export function renderPatrolContractsView({
  autoPatrolHours,
  onUpdateAutoPatrol,
  repos,
  repoMeta,
  policies,
  providers,
  getVerifyDraft,
  saveVerifyCommands,
  getPolicyReceipts,
  expandedContracts = {},
  onToggleContractExpanded,
  savePolicyPatch,
  onVerifyDraftChange,
  retryPolicyField,
}: PatrolContractsViewProps): React.ReactNode {
  const sortedContractRepos = sortContractRepos(repos, repoMeta);
  return (
    <div className="wb-scroll-list">
      <Card padding={3} variant="default">
        <div className="wb-repo-card-inner">
          <div className="wb-repo-head">
            <span className="wb-panel-label">自动巡检频率</span>
          </div>
          <SegmentedControl
            value={String(autoPatrolHours)}
            onChange={(v) => onUpdateAutoPatrol(Number(v))}
            label="定时自动巡检频率"
            size="sm"
            layout="fill"
          >
            <SegmentedControlItem value="0" label="不定时（打开页扫描）" />
            <SegmentedControlItem value="24" label="每天自动" />
            <SegmentedControlItem value="168" label="每周自动" />
          </SegmentedControl>
        </div>
      </Card>

      {sortedContractRepos.length === 0 ? (
        <EmptyState
          title="当前账号没有可托管的个人仓库"
          description="同步 GitHub 数据后，可在这里为每个仓库开启维护契约。"
          isCompact
        />
      ) : sortedContractRepos.map((repo) => {
        const repoKey = `repo:${repo.id}`;
        const policy = policies[repoKey] || defaultPolicy();
        const meta = repoMeta[repoKey] || {};
        const status = meta.status as RepoStatus | undefined;
        const isArchived = status === 'archived';
        const hasMissingProvider = Boolean(
          policy.preferredProviderId && !providers.some((provider) => provider.id === policy.preferredProviderId),
        );
        const isExpanded = !isArchived && (policy.enabled || hasMissingProvider || Boolean(expandedContracts[repoKey]));
        const verifyDraft = getVerifyDraft(repoKey);
        const verifyValue = verifyDraft?.value ?? policy.verifyCommands.join('; ');
        const receipts = getPolicyReceipts(repoKey);
        const partial = receipts.some(item => item.state === 'saved') && receipts.some(item => item.state === 'failed');
        const statusLabel = status ? REPO_STATUS_LABELS[status] : '未标注';

        return (
          <Card key={repo.id} padding={isExpanded ? 3 : 2} variant="default">
            <div className="wb-repo-card-inner">
              <div className="wb-repo-head">
                <div className="wb-repo-title-wrap">
                  <span className="wb-repo-title" title={repo.name}>{repo.name}</span>
                  <span className="wb-meta">
                    {isArchived ? '已归档 · 不生成工单' : statusLabel}
                  </span>
                </div>
                <div className="wb-card-actions">
                  {!isArchived && !policy.enabled && !hasMissingProvider && onToggleContractExpanded && (
                    <Button
                      label={isExpanded ? '收起' : '配置'}
                      variant="ghost"
                      size="sm"
                      icon={isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      onClick={() => onToggleContractExpanded(repoKey)}
                    />
                  )}
                  {isArchived ? (
                    <Badge label="已归档" variant="neutral" />
                  ) : (
                    <Button
                      label={policy.enabled ? '已开启维护' : '开启维护'}
                      variant={policy.enabled ? 'secondary' : 'primary'}
                      size="sm"
                      onClick={() => { void savePolicyPatch(repoKey, { toggleEnabled: true }); }}
                    />
                  )}
                </div>
              </div>

              {receipts.length > 0 && (
                <div className="wb-contract-receipts" aria-live="polite">
                  {partial && <strong>部分字段未确认</strong>}
                  {receipts.map((receipt) => (
                    <div key={receipt.field} data-contract-field={receipt.field} data-contract-state={receipt.state}
                      className={`wb-contract-receipt${receipt.state === 'failed' ? ' is-failed' : ''}`}>
                      <span>{contractFieldLabel(receipt.field)}：{receipt.state === 'failed' ? receipt.message
                        : receipt.state === 'pending' ? '正在保存' : '已保存'}</span>
                      {receipt.state === 'failed' && receipt.retry && !isArchived && (
                        <Button label="仅重试此项" variant="secondary" size="sm"
                          onClick={() => { void retryPolicyField(repoKey, receipt.field); }} />
                      )}
                    </div>
                  ))}
                </div>
              )}
              {isExpanded && (
                <>
                  <div className="wb-meta" title={meta.localPath || '未绑定'}>
                    本地目录：{meta.localPath || '未绑定'}
                  </div>
                  <div className="wb-panel-section" style={{ gap: 6 }}>
                    <span className="wb-panel-label">维护范围</span>
                    <div className="wb-chip-row">
                      {ALL_SCOPES.map((scope) => {
                        const selected = policy.scopes.includes(scope);
                        return (
                          <button
                            key={scope}
                            type="button"
                            className={`wb-sort-chip${selected ? ' is-active' : ''}`}
                            style={{ border: '1px solid var(--color-border)', height: 28 }}
                            aria-pressed={selected}
                            onClick={() => { void savePolicyPatch(repoKey, { toggleScope: scope }); }}
                          >
                            {SCOPE_LABELS[scope]}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="wb-editor-row" style={{ flexWrap: 'wrap' }}>
                    <select
                      className="wb-select"
                      style={{ maxWidth: 220 }}
                      value={hasMissingProvider ? '__missing__' : (policy.preferredProviderId || '')}
                      onChange={(e) => {
                        if (e.target.value === '__missing__') return;
                        void savePolicyPatch(repoKey, { preferredProviderId: e.target.value || null });
                      }}
                    >
                      <option value="">默认指派：跟随当前默认引擎</option>
                      {hasMissingProvider && (
                        <option value="__missing__" disabled>原指派引擎已删除，请重新选择</option>
                      )}
                      {providers.map((provider) => (
                        <option key={provider.id} value={provider.id}>
                          {provider.name}
                        </option>
                      ))}
                    </select>
                    <select
                      className="wb-select"
                      style={{ maxWidth: 140 }}
                      value={String(policy.cadenceDays)}
                      onChange={(e) => {
                        void savePolicyPatch(repoKey, { cadenceDays: Number(e.target.value) as PatrolCadenceDays });
                      }}
                    >
                      <option value="0">手动维护</option>
                      <option value="7">每 7 天</option>
                      <option value="14">每 14 天</option>
                      <option value="30">每 30 天</option>
                    </select>
                  </div>
                  <div className="wb-editor-row" style={{ alignItems: 'flex-end' }}>
                    <div style={{ flex: 1, minWidth: 180 }}>
                      <TextInput
                        label="验收命令（分号分隔，最多 6 条）"
                        value={verifyValue}
                        onChange={(value) => onVerifyDraftChange(repoKey, value)}
                        placeholder="npm test"
                        size="sm"
                      />
                      {verifyDraft && !verifyDraft.submitting && <div className="wb-meta">未提交草稿</div>}
                    </div>
                    <Button
                      label="保存验收命令"
                      variant="secondary"
                      size="sm"
                      onClick={() => { void saveVerifyCommands(repoKey); }}
                    />
                  </div>
                </>
              )}
            </div>
          </Card>
        );
      })}
    </div>
  );
}
