import React from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Plus, Shield, Trash2 } from 'lucide-react';
import type {
  GuardrailMap,
  PatrolPolicy,
  PatrolRule,
  RepoItem,
  RepoMetaMap,
} from '../types';
import {
  CATEGORY_LABELS,
  guardrailScopeOptions,
  repoNameByKey,
  sortContractRepos,
} from './patrol-ui';

export type GuardrailInput = {
  id?: string;
  rule?: string;
  active?: boolean;
  deleteId?: string;
  source?: string;
};

export interface PatrolGuardrailsViewProps {
  guardrails: GuardrailMap;
  rules: PatrolRule[];
  policies: Record<string, PatrolPolicy>;
  repos: RepoItem[];
  repoMeta: RepoMetaMap;
  newGuardrailScope: string;
  newGuardrail: string;
  guardrailBusy: boolean;
  onNewGuardrailScopeChange: (value: string) => void;
  onNewGuardrailChange: (value: string) => void;
  onAddGuardrail: () => void;
  onSaveGuardrail: (scopeKey: string, input: GuardrailInput) => void | Promise<unknown>;
  onRestoreRule: (ruleId: string) => void;
}

export function renderPatrolGuardrailsView({
  guardrails,
  rules,
  policies,
  repos,
  repoMeta,
  newGuardrailScope,
  newGuardrail,
  guardrailBusy,
  onNewGuardrailScopeChange,
  onNewGuardrailChange,
  onAddGuardrail,
  onSaveGuardrail,
  onRestoreRule,
}: PatrolGuardrailsViewProps): React.ReactNode {
  const scopeOptions = guardrailScopeOptions(guardrails, policies, sortContractRepos(repos, repoMeta));
  const renderGuardrailGroup = (scopeKey: string, entries: GuardrailMap['global']) => (
    <div key={scopeKey} className="wb-panel-section" style={{ gap: 6 }}>
      <div className="wb-panel-label" title={scopeKey === 'global' ? undefined : scopeKey}>
        {scopeKey === 'global' ? '全局红线' : repoNameByKey(scopeKey, repos)}
      </div>
      {entries.length === 0 ? (
        <span className="wb-meta">暂无维护红线</span>
      ) : entries.map((entry) => (
        <div key={entry.id} className="wb-repo-head" style={{ alignItems: 'flex-start' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="wb-repo-desc" style={{ whiteSpace: 'normal' }}>{entry.rule}</div>
            <div className="wb-meta">
              来源：{entry.source === 'rejected-feedback' ? '打回反馈' : entry.source} · {entry.active ? '启用中' : '已停用'}
            </div>
          </div>
          <div className="wb-card-actions">
            <Button
              label={entry.active ? '停用' : '启用'}
              variant="ghost"
              size="sm"
              isDisabled={guardrailBusy}
              onClick={() => { void onSaveGuardrail(scopeKey, { id: entry.id, active: !entry.active }); }}
            />
            <Button
              label="删除"
              variant="ghost"
              size="sm"
              icon={<Trash2 size={12} />}
              isDisabled={guardrailBusy}
              onClick={() => { void onSaveGuardrail(scopeKey, { deleteId: entry.id }); }}
            />
          </div>
        </div>
      ))}
    </div>
  );
  return (
    <div className="wb-scroll-list">
      <div className="wb-panel-section" style={{ gap: 8 }}>
        <div className="wb-panel-label">维护红线</div>
        <div className="wb-editor-row" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <select
            className="wb-select"
            style={{ maxWidth: 200 }}
            value={newGuardrailScope}
            onChange={(e) => onNewGuardrailScopeChange(e.target.value)}
          >
            {scopeOptions.map((scopeKey) => (
              <option key={scopeKey} value={scopeKey}>
                {scopeKey === 'global' ? '全局红线' : repoNameByKey(scopeKey, repos)}
              </option>
            ))}
          </select>
          <div style={{ flex: 1, minWidth: 180 }}>
            <TextInput
              label="新增维护红线"
              value={newGuardrail}
              onChange={onNewGuardrailChange}
              placeholder="如：不要改动公开 API 或数据库 schema"
              size="sm"
            />
          </div>
          <Button
            label="添加红线"
            variant="primary"
            size="sm"
            icon={<Plus size={13} />}
            isLoading={guardrailBusy}
            onClick={onAddGuardrail}
          />
        </div>
        {renderGuardrailGroup('global', guardrails.global || [])}
        {Object.entries(guardrails.byRepo || {}).map(([scopeKey, entries]) =>
          renderGuardrailGroup(scopeKey, entries),
        )}
      </div>

      <Divider variant="subtle" />

      <div className="wb-panel-section" style={{ gap: 8 }}>
        <div className="wb-panel-head">
          <span className="wb-panel-label">已忽略 / 暂缓提醒（{rules.length}）</span>
          <Shield size={14} />
        </div>
        {rules.length === 0 ? (
          <span className="wb-meta-wrap">暂无降噪规则。对维护工单点「暂缓 7 天」或「忽略此类」后会出现在这里。</span>
        ) : rules.map((rule) => {
          const fingerprintLabel = rule.fingerprint === '*' ? '全部（此类）' : rule.fingerprint;
          return (
            <Card key={rule.id} padding={3} variant="default">
              <div className="wb-repo-card-inner">
                <div className="wb-repo-head">
                  <span className="wb-repo-title" style={{ whiteSpace: 'normal' }}>
                    {rule.repoKey === '*' ? '全局' : repoNameByKey(rule.repoKey, repos)} · {rule.category === '*' ? '全部类别' : CATEGORY_LABELS[rule.category]}
                  </span>
                  <Badge
                    label={rule.action === 'ignore'
                      ? '永久忽略'
                      : (rule.until && Date.parse(rule.until) > Date.now() ? '暂缓中' : '已到期')}
                    variant={rule.action === 'ignore' || !(rule.until && Date.parse(rule.until) > Date.now()) ? 'neutral' : 'info'}
                  />
                </div>
                <div className="wb-meta-wrap" title={`匹配指纹：${fingerprintLabel}`}>
                  {rule.action === 'snooze' && rule.until ? `暂缓至 ${new Date(rule.until).toLocaleString('zh-CN')}` : '已忽略此类提醒'}
                  {rule.reason ? ` · ${rule.reason}` : ''}
                </div>
                <div className="wb-editor-row">
                  <span className="wb-meta" title={`匹配指纹：${fingerprintLabel}`}>
                    范围：{rule.fingerprint === '*' ? '同类别全部提醒' : '指定规则指纹'}
                  </span>
                  <Button
                    label="恢复提醒"
                    variant="secondary"
                    size="sm"
                    onClick={() => onRestoreRule(rule.id)}
                  />
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
