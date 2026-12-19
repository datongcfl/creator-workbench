import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Check, Copy, PlugZap, Plus, RefreshCw, ShieldCheck, Terminal, Trash2 } from 'lucide-react';
import type { LocalCliCandidate, McpProbeResult, ModelConfigPublic, OutboundMcpInfo } from '../types';

interface LastTestResult {
  ok: boolean;
  latencyMs: number;
  reply?: string;
  error?: string;
  traceId?: string | null;
  at: string;
}

const OUTBOUND_MCP_TOOLS: Array<{ name: string; desc: string }> = [
  { name: 'workbench_get_diagnostics', desc: '运行态诊断快照：版本、策略、账号绑定、模型与记忆摘要、最近错误' },
  { name: 'workbench_list_ai_traces', desc: '按当前绑定账号列出 AI 调用轨迹摘要（已脱敏）' },
  { name: 'workbench_get_ai_trace_detail', desc: '查看单次 AI 调用的输入摘要、系统提示词与原始输出' },
  { name: 'workbench_list_work_orders', desc: '读取统一维护 / 配件 / 手工工单列表' },
  { name: 'workbench_get_guardrails_and_rules', desc: '读取维护红线与降噪规则' },
  { name: 'workbench_list_parts_catalog', desc: '读取个人配件库条目' },
  { name: 'workbench_list_repos_meta', desc: '读取仓库索引、备注与维护契约（不含登录令牌）' },
  { name: 'workbench_get_audit_log', desc: '读取当前账号的本地审计日志' },
  { name: 'workbench_search_parts', desc: '只读检索公开开源配件，并标注个人配件库与本地依赖命中（无需开启本地动作）' },
  { name: 'workbench_save_part_catalog_item', desc: '受控本地动作：新增/更新个人配件库条目，默认保留并追加原备注（禁止删除）' },
  { name: 'workbench_create_work_order', desc: '受控本地动作：新建 ready 状态 L0 提案工单（禁止自批终态）' },
  { name: 'workbench_add_guardrail', desc: '受控本地动作：新增维护红线（禁止删除或停用已有红线）' },
];

interface ModelSettingsPaneProps {
  config: ModelConfigPublic | null;
  onConfigChange: (next: ModelConfigPublic) => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
  boundaryContent?: React.ReactNode;
}

type AccessTab = 'api' | 'cli' | 'boundary';

const DEFAULT_FORM = {
  preset: 'deepseek',
  name: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
};

function friendlyModelError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  const stripped = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '');
  const codeMatch = stripped.match(/^[A-Z][A-Z0-9_]+\|/);
  return codeMatch ? stripped.slice(codeMatch[0].length) : stripped;
}

export const ModelSettingsPane: React.FC<ModelSettingsPaneProps> = ({
  config,
  onConfigChange,
  onNotify,
  boundaryContent,
}) => {
  const [subTab, setSubTab] = useState<AccessTab>('api');

  const [preset, setPreset] = useState(DEFAULT_FORM.preset);
  const [name, setName] = useState(DEFAULT_FORM.name);
  const [baseUrl, setBaseUrl] = useState(DEFAULT_FORM.baseUrl);
  const [model, setModel] = useState(DEFAULT_FORM.model);
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [lastTestById, setLastTestById] = useState<Record<string, LastTestResult>>({});
  const [outboundInfo, setOutboundInfo] = useState<OutboundMcpInfo | null>(null);
  const [outboundLoading, setOutboundLoading] = useState(false);
  const [outboundError, setOutboundError] = useState<string | null>(null);
  const [mcpProbe, setMcpProbe] = useState<McpProbeResult | null>(null);
  const [mcpProbing, setMcpProbing] = useState(false);
  const [mcpSaving, setMcpSaving] = useState(false);
  const mcpLocalActionsEnabled = config?.mcpLocalActionsEnabled === true;
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  const [cliCandidates, setCliCandidates] = useState<LocalCliCandidate[]>([]);
  const [cliScanning, setCliScanning] = useState(false);
  const [cliName, setCliName] = useState('');
  const [cliCmd, setCliCmd] = useState('');
  const [cliArgs, setCliArgs] = useState('');
  const [cliError, setCliError] = useState<string | null>(null);

  const presets = config?.presets || {};
  const apiProviders = (config?.providers || []).filter((p) => p.kind !== 'cli');
  const cliProviders = (config?.providers || []).filter((p) => p.kind === 'cli');

  const scanLocalClis = useCallback(async () => {
    setCliScanning(true);
    setCliError(null);
    try {
      const list = await window.workbenchAPI.detectLocalClis();
      if (!mountedRef.current) return;
      setCliCandidates(list || []);
    } catch (err) {
      if (!mountedRef.current) return;
      setCliError(friendlyModelError(err, '本机 CLI 探测失败'));
    } finally {
      if (mountedRef.current) setCliScanning(false);
    }
  }, []);

  useEffect(() => {
    if (subTab === 'cli') void scanLocalClis();
  }, [scanLocalClis, subTab]);

  const loadOutboundMcpInfo = useCallback(async () => {
    if (typeof window.workbenchAPI?.getOutboundMcpInfo !== 'function') {
      setOutboundError('当前会话不支持读取对外只读 MCP 配置');
      return;
    }
    setOutboundLoading(true);
    setOutboundError(null);
    try {
      const info = await window.workbenchAPI.getOutboundMcpInfo();
      if (!mountedRef.current) return;
      setOutboundInfo(info);
    } catch (err) {
      if (!mountedRef.current) return;
      setOutboundError(friendlyModelError(err, '读取对外只读 MCP 配置失败'));
    } finally {
      if (mountedRef.current) setOutboundLoading(false);
    }
  }, []);

  useEffect(() => {
    if (subTab === 'boundary') void loadOutboundMcpInfo();
  }, [loadOutboundMcpInfo, subTab]);

  const applyPreset = (key: string) => {
    setPreset(key);
    const hit = presets[key];
    if (hit) {
      setName(hit.label);
      setBaseUrl(hit.baseUrl);
      setModel(hit.model);
    }
  };

  const handleSaveApiProvider = async () => {
    setSaving(true);
    try {
      const next = await window.workbenchAPI.saveModelProvider({
        kind: 'api',
        name,
        preset,
        baseUrl,
        model,
        apiKey,
      });
      if (!mountedRef.current) return;
      onConfigChange(next);
      setApiKey('');
      onNotify(`已保存云端模型「${name}」（仅存本机）`);
    } catch (err) {
      if (!mountedRef.current) return;
      onNotify(friendlyModelError(err, '保存模型失败'), 'error');
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleAddDetectedCli = async (cand: LocalCliCandidate) => {
    try {
      const next = await window.workbenchAPI.saveModelProvider({
        id: `cli_${cand.preset}`,
        kind: 'cli',
        name: cand.name,
        preset: cand.preset,
        command: cand.command,
        args: cand.args,
        model: cand.model,
        setAsActive: true,
      });
      if (!mountedRef.current) return null;
      onConfigChange(next);
      onNotify(`已接入并默认启用本机 ${cand.name}`);
      return next;
    } catch (err) {
      if (!mountedRef.current) return null;
      onNotify(friendlyModelError(err, '接入本机 CLI 失败'), 'error');
      return null;
    }
  };

  const handleSaveCustomCli = async () => {
    setSaving(true);
    try {
      const next = await window.workbenchAPI.saveModelProvider({
        kind: 'cli',
        name: cliName || cliCmd,
        preset: 'custom',
        command: cliCmd,
        args: cliArgs,
        model: cliCmd,
        setAsActive: true,
      });
      if (!mountedRef.current) return;
      onConfigChange(next);
      setCliName('');
      setCliCmd('');
      setCliArgs('');
      onNotify('已保存自定义本机 CLI 并设为默认');
    } catch (err) {
      if (!mountedRef.current) return;
      onNotify(friendlyModelError(err, '保存 CLI 失败'), 'error');
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleTest = async (id: string, label: string) => {
    setTestingId(id);
    try {
      const res = await window.workbenchAPI.testModelProvider(id);
      if (!mountedRef.current) return;
      setLastTestById((prev) => ({
        ...prev,
        [id]: {
          ok: res.ok === true,
          latencyMs: typeof res.latencyMs === 'number' ? res.latencyMs : 0,
          reply: res.reply || '',
          error: res.error || '',
          traceId: res.traceId || null,
          at: new Date().toISOString(),
        },
      }));
      if (res.ok) {
        onNotify(`${label} 连通正常（${res.latencyMs}ms）`);
      } else {
        onNotify(`${label} 连通失败：${res.error || '请检查配置'}`, 'error');
      }
      const latest = await window.workbenchAPI.getModelConfig();
      if (!mountedRef.current) return;
      onConfigChange(latest);
    } catch (err) {
      if (!mountedRef.current) return;
      const message = friendlyModelError(err, `${label} 测通失败`);
      setLastTestById((prev) => ({
        ...prev,
        [id]: {
          ok: false,
          latencyMs: 0,
          reply: '',
          error: message,
          traceId: null,
          at: new Date().toISOString(),
        },
      }));
      onNotify(message, 'error');
    } finally {
      if (mountedRef.current) setTestingId(null);
    }
  };

  const handleTestCandidate = async (cand: LocalCliCandidate) => {
    const id = `cli_${cand.preset}`;
    if (!cliProviders.some((p) => p.id === id)) {
      const added = await handleAddDetectedCli(cand);
      if (!added) return;
    }
    await handleTest(id, cand.name);
  };

  const handleDelete = async (id: string, label: string) => {
    try {
      const next = await window.workbenchAPI.deleteModelProvider(id);
      if (!mountedRef.current) return;
      onConfigChange(next);
      onNotify(`已移除「${label}」`);
    } catch (err) {
      if (!mountedRef.current) return;
      onNotify(friendlyModelError(err, '移除模型失败'), 'error');
    }
  };

  const handleSetActive = async (id: string, label: string) => {
    try {
      const next = await window.workbenchAPI.setActiveModel(id);
      if (!mountedRef.current) return;
      onConfigChange(next);
      onNotify(`已将「${label}」设为默认 AI 引擎`);
    } catch (err) {
      if (!mountedRef.current) return;
      onNotify(friendlyModelError(err, '设置默认引擎失败'), 'error');
    }
  };

  const handleDailyLimit = async (limitStr: string) => {
    try {
      const next = await window.workbenchAPI.updateAgentSettings({
        dailyLimit: Number(limitStr),
      });
      if (!mountedRef.current) return;
      onConfigChange(next);
      onNotify(`每日调用熔断上限已设为 ${limitStr} 次`);
    } catch (err) {
      if (!mountedRef.current) return;
      onNotify(friendlyModelError(err, '每日上限保存失败'), 'error');
    }
  };

  const handleCopyMcpConfig = async () => {
    const snippet = outboundInfo?.configSnippet;
    if (!snippet) {
      onNotify(outboundError || 'MCP 配置尚未加载完成，请稍后重试', 'error');
      return;
    }
    try {
      await navigator.clipboard.writeText(snippet);
      onNotify(mcpLocalActionsEnabled ? '已复制 12 工具 MCP 配置（已授权受控本地动作）' : '已复制只读 12 工具 MCP 配置');
    } catch (err) {
      onNotify(friendlyModelError(err, '复制 MCP 配置失败'), 'error');
    }
  };

  const handleToggleMcpLocalActions = async () => {
    const nextValue = !mcpLocalActionsEnabled;
    setMcpSaving(true);
    try {
      const next = await window.workbenchAPI.updateAgentSettings({ mcpLocalActionsEnabled: nextValue });
      if (!mountedRef.current) return;
      onConfigChange(next);
      setMcpProbe(null);
      onNotify(nextValue
        ? '已开启 MCP 受控本地动作：仅允许写入个人配件库、创建待审 L0 工单与新增维护红线'
        : '已关闭 MCP 受控本地动作，当前恢复纯只读模式');
    } catch (err) {
      if (!mountedRef.current) return;
      onNotify(friendlyModelError(err, 'MCP 本地动作授权保存失败'), 'error');
    } finally {
      if (mountedRef.current) setMcpSaving(false);
    }
  };

  const handleProbeMcp = async () => {
    if (typeof window.workbenchAPI?.probeWorkbenchMcp !== 'function') {
      const message = '当前会话不支持自检 12 工具 MCP';
      setMcpProbe({ ok: false, latencyMs: 0, toolCount: 0, tools: [], diagnosticsOk: false, error: message });
      onNotify(message, 'error');
      return;
    }
    setMcpProbing(true);
    try {
      const res = await window.workbenchAPI.probeWorkbenchMcp();
      if (!mountedRef.current) return;
      setMcpProbe(res);
      const modeLabel = mcpLocalActionsEnabled ? '已授权受控本地动作的 12 工具 MCP' : '只读 12 工具 MCP';
      if (res.ok) {
        onNotify(`${modeLabel} 自检通过：${res.toolCount} 个工具，诊断快照${res.diagnosticsOk ? '正常' : '异常'}（${res.latencyMs}ms）`);
      } else {
        onNotify(`${modeLabel} 自检失败：${res.error || '请查看详情'}`, 'error');
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const message = friendlyModelError(err, 'MCP 自检失败');
      setMcpProbe({ ok: false, latencyMs: 0, toolCount: 0, tools: [], diagnosticsOk: false, error: message });
      onNotify(message, 'error');
    } finally {
      if (mountedRef.current) setMcpProbing(false);
    }
  };

  const dailyLimitOptions = Array.from(
    new Set([20, 40, 100, 200, Number(config?.dailyLimit || 40)]),
  ).sort((a, b) => a - b);

  const renderTestResult = (id: string) => {
    const result = lastTestById[id];
    if (!result) return null;
    return (
      <div
        className={`wb-ai-test-result${result.ok ? ' is-ok' : ' is-error'}`}
        data-testid={`model-test-result-${id}`}
      >
        <div className="wb-repo-badges">
          <Badge label={result.ok ? '测通成功' : '测通失败'} variant={result.ok ? 'success' : 'error'} />
          <span className="wb-meta">耗时 {result.latencyMs}ms</span>
          {result.traceId && <span className="wb-meta">过程记录：{result.traceId}</span>}
        </div>
        {result.ok ? (
          <pre className="wb-ai-pre">{result.reply || '（模型返回成功，但没有文本回复）'}</pre>
        ) : (
          <pre className="wb-ai-pre">{result.error || '连通失败，未返回具体错误'}</pre>
        )}
      </div>
    );
  };

  return (
    <div className="wb-pane wb-models-pane" style={{ overflowY: 'auto' }}>
      <div className="wb-pane-head">
        <div>
          <Heading level={5} className="wb-section-heading">接入中心</Heading>
          <span className="wb-meta">
            云端 API 与本机免 Key CLI（含 Antigravity CLI）统一接入；GitHub 业务保持只读
          </span>
        </div>
      </div>

      {config?.readError && (
        <Banner
          status="error"
          title="模型配置读取失败，原文件未改动"
          description={config.readError}
        />
      )}

      <SegmentedControl
        value={subTab}
        onChange={(v) => setSubTab(v as AccessTab)}
        label="接入方式切换"
        size="sm"
        layout="fill"
      >
        <SegmentedControlItem value="api" label="云端 API" />
        <SegmentedControlItem value="cli" label="本机 CLI" />
        <SegmentedControlItem value="boundary" label="边界与数据" />
      </SegmentedControl>

      {subTab === 'api' && (
        <>
          <Banner
            status="info"
            title="本机隔离存储，绝不上传仓库数据"
            description="API Key 与本机模型配置保存在系统用户目录；可用时经系统加密后落盘，与 Git 仓库完全隔离。"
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
                {dailyLimitOptions.map((limit) => (
                  <SegmentedControlItem key={limit} value={String(limit)} label={`${limit} 次/天`} />
                ))}
              </SegmentedControl>
            </div>
          </Card>

          {apiProviders.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="wb-panel-label">已配置云端模型（{apiProviders.length}）</div>
              {apiProviders.map((p) => {
                const isActive = config?.activeId === p.id;
                return (
                  <Card key={p.id} padding={3} variant="default">
                    <div className="wb-repo-card-inner">
                      <div className="wb-repo-head">
                        <div className="wb-repo-title-wrap">
                          <StatusDot
                            variant={isActive ? 'success' : 'neutral'}
                            label={isActive ? '默认引擎' : '备用'}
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
                          <span className="wb-meta">审片、巡检与维护单将优先调用它</span>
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
                      {renderTestResult(p.id)}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}

          <Divider variant="subtle" />

          <div className="wb-panel-section">
            <div className="wb-panel-label">添加云端模型（OpenAI 兼容接口）</div>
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

            <TextInput label="显示名称" value={name} onChange={setName} placeholder="如：DeepSeek 主力" size="sm" />
            <TextInput label="接口地址 (Base URL)" value={baseUrl} onChange={setBaseUrl} placeholder="https://api.deepseek.com/v1" size="sm" />
            <TextInput label="模型名 (Model)" value={model} onChange={setModel} placeholder="deepseek-chat" size="sm" />
            <TextInput type="password" label="API Key（仅存本机）" value={apiKey} onChange={setApiKey} placeholder="sk-..." size="sm" />

            <Button
              label="保存云端模型"
              variant="primary"
              size="sm"
              icon={<Plus size={14} />}
              isLoading={saving}
              onClick={handleSaveApiProvider}
            />
          </div>
        </>
      )}

      {subTab === 'cli' && (
        <>
          <div className="wb-pane-head">
            <span className="wb-panel-label">自动探测当前电脑已安装的 AI CLI</span>
            <Button
              label="重新扫描"
              variant="secondary"
              size="sm"
              icon={<RefreshCw size={13} />}
              isLoading={cliScanning}
              onClick={() => { void scanLocalClis(); }}
            />
          </div>

          {cliError && <Banner status="error" title="本机 CLI 探测失败" description={cliError} />}

          {cliCandidates.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {cliCandidates.map((c) => {
                const existing = cliProviders.find((p) => p.id === `cli_${c.preset}` || p.command === c.command);
                return (
                  <div key={c.preset} className="wb-cli-candidate">
                    <Card padding={3} variant="default">
                      <div className="wb-repo-card-inner">
                        <div className="wb-repo-head">
                          <div className="wb-repo-title-wrap">
                            <StatusDot variant="success" label="已安装" />
                            <span className="wb-repo-title">{c.name}</span>
                          </div>
                          <Badge label={c.command} variant="info" />
                        </div>
                        <div className="wb-repo-desc">{c.desc}</div>
                        <div className="wb-meta" title={c.resolvedPath}>
                          路径：{c.resolvedPath}
                        </div>
                        <div className="wb-editor-row">
                          <span className="wb-meta">走本机已登录订阅，无需额外 API Key</span>
                          <div className="wb-card-actions">
                            <Button
                              label="测通"
                              variant="secondary"
                              size="sm"
                              icon={<PlugZap size={13} />}
                              isLoading={testingId === `cli_${c.preset}`}
                              onClick={() => { void handleTestCandidate(c); }}
                            />
                            <Button
                              label={existing ? '已接入（更新）' : '一键接入'}
                              variant="primary"
                              size="sm"
                              icon={<Terminal size={13} />}
                              onClick={() => { void handleAddDetectedCli(c); }}
                            />
                          </div>
                        </div>
                      </div>
                    </Card>
                  </div>
                );
              })}
            </div>
          ) : (
            <Banner
              status="warning"
              title={cliScanning ? '正在扫描本机 CLI…' : '未检测到预设 AI CLI'}
              description="可点击重新扫描，或在下方手动填写你电脑里已安装的任意命令行 AI 工具。"
              collapsible={false}
            />
          )}

          {cliProviders.length > 0 && (
            <>
              <Divider variant="subtle" />
              <div className="wb-panel-label">已接入的本机 CLI 引擎（{cliProviders.length}）</div>
              {cliProviders.map((p) => {
                const isActive = config?.activeId === p.id;
                return (
                  <Card key={p.id} padding={3} variant="default">
                    <div className="wb-repo-card-inner">
                      <div className="wb-repo-head">
                        <div className="wb-repo-title-wrap">
                          <StatusDot variant={isActive ? 'success' : 'neutral'} label={isActive ? '默认' : '备用'} />
                          <span className="wb-repo-title">{p.name}</span>
                        </div>
                        {isActive && <Badge label="当前默认" variant="success" />}
                      </div>
                      <div className="wb-meta">
                        命令：{p.command} {p.args.join(' ')}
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
                          <span className="wb-meta">审片、巡检与维护单正由它驱动</span>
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
                      {renderTestResult(p.id)}
                    </div>
                  </Card>
                );
              })}
            </>
          )}

          <Divider variant="subtle" />

          <div className="wb-panel-section">
            <div className="wb-panel-label">手动接入其他本机 CLI</div>
            <TextInput label="名称" value={cliName} onChange={setCliName} placeholder="如：Ollama Qwen2.5" size="sm" />
            <TextInput label="命令" value={cliCmd} onChange={setCliCmd} placeholder="如：ollama 或 claude" size="sm" />
            <TextInput label="参数（空格分隔）" value={cliArgs} onChange={setCliArgs} placeholder="如：run qwen2.5:7b" size="sm" />
            <Button
              label="保存自定义 CLI"
              variant="secondary"
              size="sm"
              icon={<Plus size={14} />}
              isLoading={saving}
              onClick={handleSaveCustomCli}
            />
          </div>
        </>
      )}

      {subTab === 'boundary' && (
        <div className="wb-panel-section" style={{ gap: 10 }}>
          <Banner
            status="info"
            title="只读 Beta 边界"
            description="GitHub 业务写入保持只读；云模型、本机 CLI 与对外只读诊断 MCP 已开放；双门自动执行与外部第三方 MCP 仍关闭。工作台不会修改你的本地项目源码或远端仓库。"
            collapsible={false}
          />
          <div data-testid="beta-policy-readonly" className="wb-meta" style={{ lineHeight: 1.7 }}>
            只读 Beta：云模型、本机 CLI 与对外只读诊断 MCP 已开放；GitHub 业务写入、双门自动执行与外部第三方 MCP 仍关闭。
          </div>
          <Card padding={3} variant="default">
            <div className="wb-repo-card-inner" style={{ gap: 8 }}>
              <div className="wb-repo-head">
                <span className="wb-panel-label">对外诊断与受控本地协作 MCP（9 只读 + 3 可选本地动作）</span>
                <Badge
                  label={mcpLocalActionsEnabled ? '本地动作已授权 · 12 工具' : '纯只读 · 12 工具'}
                  variant={mcpLocalActionsEnabled ? 'warning' : 'success'}
                />
              </div>
              <div className="wb-repo-desc">
                外部 Agent（如 Codex CLI / Claude Code / Cursor）可经标准 MCP stdio 接入，读取脱敏诊断快照、AI 调用记录、统一工单、红线与个人配件库；不调用 GitHub 写入、不需要桥接 Token。默认纯只读，本地动作需在此处显式授权。
              </div>
              <div className="wb-repo-card-inner" style={{ gap: 6 }} data-testid="mcp-local-actions-panel">
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="mcp-local-actions-toggle"
                    checked={mcpLocalActionsEnabled}
                    disabled={mcpSaving}
                    onChange={() => { void handleToggleMcpLocalActions(); }}
                  />
                  允许外部 MCP 执行受控本地动作（默认关闭）
                </label>
                <div className="wb-meta" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                  当前模式：{mcpLocalActionsEnabled ? '已授权受控本地动作（可一键撤销）' : '纯只读'}
                </div>
                {mcpLocalActionsEnabled && (
                  <Banner
                    status="warning"
                    title="本地动作授权已开启"
                    description="已授权外部 MCP 写入本机个人配件库、创建待审 L0 工单草稿与新增维护红线；远端 GitHub 写入、删除记录、终态审批与修改项目源码仍永久禁止。"
                    collapsible={false}
                  />
                )}
              </div>
              {outboundError && (
                <Banner status="error" title="对外只读 MCP 配置读取失败" description={outboundError} collapsible={false} />
              )}
              <div className="wb-ai-mcp-tool-list">
                {OUTBOUND_MCP_TOOLS.map((tool) => (
                  <div key={tool.name} className="wb-ai-mcp-tool-row">
                    <code>{tool.name}</code>
                    <span className="wb-meta">{tool.desc}</span>
                  </div>
                ))}
              </div>
              {outboundInfo?.scriptPath && (
                <div className="wb-meta" style={{ overflowWrap: 'anywhere' }}>
                  脚本：{outboundInfo.scriptPath}
                </div>
              )}
              {outboundInfo?.userDataDir && (
                <div className="wb-meta" style={{ overflowWrap: 'anywhere' }}>
                  用户数据目录：{outboundInfo.userDataDir}
                </div>
              )}
              <div className="wb-panel-label">mcpServers 配置（直接复制到外部 Agent）</div>
              <pre className="wb-ai-pre wb-ai-mcp-config" data-testid="outbound-mcp-config">
                {outboundLoading && !outboundInfo
                  ? '正在读取 MCP 配置…'
                  : (outboundInfo?.configSnippet || '（尚未读取到 MCP 配置）')}
              </pre>
              <div className="wb-card-actions">
                <Button
                  label="复制 MCP 配置"
                  variant="secondary"
                  size="sm"
                  icon={<Copy size={13} />}
                  isDisabled={!outboundInfo?.configSnippet}
                  onClick={() => { void handleCopyMcpConfig(); }}
                />
                <Button
                  label="自检 MCP（12 工具）"
                  variant="primary"
                  size="sm"
                  icon={<ShieldCheck size={13} />}
                  isLoading={mcpProbing}
                  onClick={() => { void handleProbeMcp(); }}
                />
              </div>
              {mcpProbe && (
                <div
                  className={`wb-ai-test-result${mcpProbe.ok ? ' is-ok' : ' is-error'}`}
                  data-testid="outbound-mcp-probe-result"
                >
                  <div className="wb-repo-badges">
                    <Badge label={mcpProbe.ok ? '自检通过' : '自检失败'} variant={mcpProbe.ok ? 'success' : 'error'} />
                    <span className="wb-meta">耗时 {mcpProbe.latencyMs}ms</span>
                    <span className="wb-meta">工具 {mcpProbe.toolCount} 个</span>
                    <span className="wb-meta">诊断快照{mcpProbe.diagnosticsOk ? '正常' : '异常'}</span>
                  </div>
                  {mcpProbe.ok ? (
                    <div className="wb-meta" style={{ overflowWrap: 'anywhere' }}>
                      已通过真实 stdio 子进程完成 initialize + tools/list + workbench_get_diagnostics（不调用任何写工具），且未传入任何桥接 Token。
                      {mcpProbe.tools.length > 0 ? ` 工具：${mcpProbe.tools.map((tool) => tool.name).join('、')}` : ''}
                    </div>
                  ) : (
                    <pre className="wb-ai-pre">{mcpProbe.error || '只读 MCP 自检失败'}</pre>
                  )}
                </div>
              )}
            </div>
          </Card>
          {boundaryContent}
        </div>
      )}
    </div>
  );
};
