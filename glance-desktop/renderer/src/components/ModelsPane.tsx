import React, { useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Check, PlugZap, Plus, Trash2 } from 'lucide-react';
import type { ModelConfigPublic } from '../types';

interface ModelsPaneProps {
  config: ModelConfigPublic | null;
  onConfigChange: (next: ModelConfigPublic) => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

export const ModelsPane: React.FC<ModelsPaneProps> = ({
  config,
  onConfigChange,
  onNotify,
}) => {
  const [preset, setPreset] = useState('deepseek');
  const [name, setName] = useState('DeepSeek');
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com/v1');
  const [model, setModel] = useState('deepseek-chat');
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  const presets = config?.presets || {};

  const applyPreset = (key: string) => {
    setPreset(key);
    const hit = presets[key];
    if (hit) {
      setName(hit.label);
      setBaseUrl(hit.baseUrl);
      setModel(hit.model);
    }
  };

  const handleSaveProvider = async () => {
    setSaving(true);
    try {
      const next = await window.workbenchAPI.saveModelProvider({
        name,
        preset,
        baseUrl,
        model,
        apiKey,
      });
      onConfigChange(next);
      setApiKey('');
      onNotify(`已保存模型「${name}」（仅存在本机安全目录）`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存模型失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (id: string, label: string) => {
    setTestingId(id);
    try {
      const res = await window.workbenchAPI.testModelProvider(id);
      if (res.ok) {
        onNotify(`${label} 连通正常（${res.latencyMs}ms）`);
      } else {
        onNotify(`${label} 连通失败：${res.error || '请检查 Key 或网络'}`, 'error');
      }
      const latest = await window.workbenchAPI.getModelConfig();
      onConfigChange(latest);
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (id: string, label: string) => {
    const next = await window.workbenchAPI.deleteModelProvider(id);
    onConfigChange(next);
    onNotify(`已移除模型「${label}」`);
  };

  const handleSetActive = async (id: string, label: string) => {
    const next = await window.workbenchAPI.setActiveModel(id);
    onConfigChange(next);
    onNotify(`已将「${label}」设为默认 AI 助理`);
  };

  const handleDailyLimit = async (limitStr: string) => {
    const next = await window.workbenchAPI.updateAgentSettings({
      dailyLimit: Number(limitStr),
    });
    onConfigChange(next);
    onNotify(`每日调用熔断上限已设为 ${limitStr} 次`);
  };

  return (
    <div className="wb-pane wb-models-pane" style={{ overflowY: 'auto' }}>
      <div className="wb-pane-head">
        <div>
          <Heading level={5}>多模型配置中心</Heading>
          <span className="wb-meta">
            不填 Key 也可使用规则审片与找配件；填 Key 后解锁 AI 深度参谋
          </span>
        </div>
      </div>

      <Banner
        status="info"
        title="本机物理隔离存储，绝不上传公开仓库"
        description="API Key 保存在系统 %APPDATA% 目录，与 Git 仓库完全隔离。"
        collapsible={false}
      />

      <Card padding={3} variant="default">
        <div className="wb-repo-card-inner">
          <div className="wb-repo-head">
            <span className="wb-panel-label">防刷爆熔断开关</span>
            <Badge
              label={`今日已调用 ${config?.callsToday ?? 0} / ${config?.dailyLimit ?? 40} 次`}
              variant="neutral"
            />
          </div>
          <SegmentedControl
            value={String(config?.dailyLimit ?? 40)}
            onChange={handleDailyLimit}
            label="每日调用上限"
            size="sm"
            layout="fill"
          >
            <SegmentedControlItem value="20" label="20 次/天" />
            <SegmentedControlItem value="40" label="40 次/天" />
            <SegmentedControlItem value="100" label="100 次/天" />
          </SegmentedControl>
        </div>
      </Card>

      {config && config.providers.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="wb-panel-label">已配置模型（{config.providers.length}）</div>
          {config.providers.map((p) => {
            const isActive = config.activeId === p.id;
            return (
              <Card key={p.id} padding={3} variant="default">
                <div className="wb-repo-card-inner">
                  <div className="wb-repo-head">
                    <div className="wb-repo-title-wrap">
                      <StatusDot
                        variant={isActive ? 'success' : 'neutral'}
                        label={isActive ? '默认模型' : '备用模型'}
                      />
                      <span className="wb-repo-title">{p.name}</span>
                    </div>
                    {isActive && <Badge label="当前默认" variant="success" />}
                  </div>
                  <div className="wb-meta">
                    {p.model} · {p.apiKeyMasked}
                  </div>
                  <div className="wb-editor-row">
                    {!isActive ? (
                      <Button
                        label="设为默认"
                        variant="secondary"
                        size="sm"
                        icon={<Check size={13} />}
                        onClick={() => handleSetActive(p.id, p.name)}
                      />
                    ) : (
                      <span className="wb-meta">审片、巡检、找配件将优先调用它</span>
                    )}
                    <div className="wb-card-actions">
                      <Button
                        label="测通"
                        variant="ghost"
                        size="sm"
                        icon={<PlugZap size={13} />}
                        isLoading={testingId === p.id}
                        onClick={() => handleTest(p.id, p.name)}
                      />
                      <Button
                        label="删除"
                        variant="ghost"
                        size="sm"
                        icon={<Trash2 size={13} />}
                        onClick={() => handleDelete(p.id, p.name)}
                      />
                    </div>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Divider variant="subtle" />

      <div className="wb-panel-section">
        <div className="wb-panel-label">添加模型（一键预置国内主流 / Gemini）</div>
        <div className="wb-preset-grid">
          {Object.entries(presets).map(([key, item]) => (
            <button
              key={key}
              type="button"
              className={`wb-sort-chip${preset === key ? ' is-active' : ''}`}
              style={{ border: '1px solid var(--color-border)', height: 30 }}
              onClick={() => applyPreset(key)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <TextInput
          label="显示名称"
          value={name}
          onChange={setName}
          placeholder="如：DeepSeek 主力"
          size="sm"
        />
        <TextInput
          label="接口地址 (Base URL)"
          value={baseUrl}
          onChange={setBaseUrl}
          placeholder="https://api.deepseek.com/v1"
          size="sm"
        />
        <TextInput
          label="模型名 (Model)"
          value={model}
          onChange={setModel}
          placeholder="deepseek-chat"
          size="sm"
        />
        <TextInput
          type="password"
          label="API Key（仅存本机）"
          value={apiKey}
          onChange={setApiKey}
          placeholder="sk-..."
          size="sm"
        />

        <Button
          label="保存模型配置"
          variant="primary"
          size="sm"
          icon={<Plus size={14} />}
          isLoading={saving}
          onClick={handleSaveProvider}
        />
      </div>
    </div>
  );
};
