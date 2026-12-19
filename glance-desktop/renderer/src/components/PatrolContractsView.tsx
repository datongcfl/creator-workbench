import React from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { TextInput } from '@astryxdesign/core/TextInput';
import { REPO_STATUS_LABELS } from '../repo-status';
import type {
  ModelProviderPublic,
  PatrolCadenceDays,
  PatrolPolicy,
  PatrolScope,
  RepoItem,
  RepoMetaMap,
  RepoStatus,
} from '../types';
import { ALL_SCOPES, SCOPE_LABELS, defaultPolicy, sortContractRepos } from './patrol-ui';

export interface PatrolContractsViewProps {
  autoPatrolHours: number;
  onUpdateAutoPatrol: (hours: number) => void;
  repos: RepoItem[];
  repoMeta: RepoMetaMap;
  policies: Record<string, PatrolPolicy>;
  providers: ModelProviderPublic[];
  verifyDrafts: Record<string, string>;
  savePolicyPatch: (repoKey: string, patch: Partial<PatrolPolicy>) => Promise<boolean>;
  onVerifyDraftChange: (repoKey: string, value: string) => void;
  onVerifyDraftClear: (repoKey: string) => void;
}

export function renderPatrolContractsView({
  autoPatrolHours,
  onUpdateAutoPatrol,
  repos,
  repoMeta,
  policies,
  providers,
  verifyDrafts,
  savePolicyPatch,
  onVerifyDraftChange,
  onVerifyDraftClear,
}: PatrolContractsViewProps): React.ReactNode {
  const sortedContractRepos = sortContractRepos(repos, repoMeta);
  return (
    <div className="wb-scroll-list">
      <Card padding={3} variant="default">
        <div className="wb-repo-card-inner">
          <div className="wb-repo-head">
            <span className="wb-panel-label">自动巡检频率</span>
            <span className="wb-meta">L0 只读规划：只生成工单，不会自动改代码或写入 GitHub</span>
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
        const verifyValue = verifyDrafts[repoKey] ?? policy.verifyCommands.join('; ');
        return (
          <Card key={repo.id} padding={3} variant="default">
            <div className="wb-repo-card-inner">
              <div className="wb-repo-head">
                <div className="wb-repo-title-wrap">
                  <span className="wb-repo-title">{repo.name}</span>
                  <Badge label={status ? REPO_STATUS_LABELS[status] : '未标注'} variant="neutral" />
                  {isArchived && <Badge label="已归档不生成工单" variant="neutral" />}
                </div>
                <Button
                  label={policy.enabled ? '已开启维护' : '开启维护'}
                  variant={policy.enabled ? 'secondary' : 'primary'}
                  size="sm"
                  isDisabled={isArchived}
                  onClick={() => { void savePolicyPatch(repoKey, { enabled: !policy.enabled }); }}
                />
              </div>
              <div className="wb-meta">
                本地目录：{meta.localPath ? meta.localPath : '未绑定（只做规则巡检，不做本地扫描）'}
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
                        onClick={() => {
                          const scopes = selected
                            ? policy.scopes.filter((item) => item !== scope)
                            : [...policy.scopes, scope];
                          void savePolicyPatch(repoKey, { scopes });
                        }}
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
                  value={policy.preferredProviderId && !providers.some((provider) => provider.id === policy.preferredProviderId)
                    ? '__missing__'
                    : (policy.preferredProviderId || '')}
                  onChange={(e) => {
                    if (e.target.value === '__missing__') return;
                    void savePolicyPatch(repoKey, { preferredProviderId: e.target.value || null });
                  }}
                >
                  <option value="">默认指派：跟随当前默认引擎</option>
                  {policy.preferredProviderId && !providers.some((provider) => provider.id === policy.preferredProviderId) && (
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
                </div>
                <Button
                  label="保存验收命令"
                  variant="secondary"
                  size="sm"
                  onClick={async () => {
                    const commands = verifyValue.split(/[\n;]+/).map((item) => item.trim()).filter(Boolean);
                    const ok = await savePolicyPatch(repoKey, { verifyCommands: commands });
                    if (ok) onVerifyDraftClear(repoKey);
                  }}
                />
              </div>
            </div>
          </Card>
        );
      })}
    </div>
  );
}
