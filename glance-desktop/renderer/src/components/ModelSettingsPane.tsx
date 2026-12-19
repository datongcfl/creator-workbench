import type { PageNotifier } from '../page-feedback';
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
  { name: 'workbench_get_diagnostics', desc: '读取工作台健康与同步诊断快照' },
  { name: 'workbench_list_ai_traces', desc: '列出近期 AI 调用过程摘要' },
  { name: 'workbench_get_ai_trace_detail', desc: '查看单次 AI 调用输入与原始输出' },
  { name: 'workbench_list_work_orders', desc: '读取待处理与历史维护工单' },
  { name: 'workbench_get_guardrails_and_rules', desc: '读取全局与单仓红线及降噪规则' },
  { name: 'workbench_list_parts_catalog', desc: '读取个人开源配件库记录' },
  { name: 'workbench_list_repos_meta', desc: '读取仓库中文备注、状态与本地路径' },
  { name: 'workbench_get_audit_log', desc: '读取当前账号可见的本地审计日志' },
  { name: 'workbench_search_parts', desc: '按关键词检索 GitHub 开源配件候选' },
  { name: 'workbench_save_part_catalog_item', desc: '受控写入/更新个人配件库标注' },
  { name: 'workbench_create_work_order', desc: '受控创建待审 L0 维护工单草稿' },
  { name: 'workbench_add_guardrail', desc: '受控新增全局或指定仓库维护红线' },
];

interface ModelSettingsPaneProps {
  config: ModelConfigPublic | null;
  onConfigChange: (next: ModelConfigPublic) => void;
  onNotify: PageNotifier;
  boundaryContent?: React.ReactNode;
  mcpSaving?: boolean;
  mcpActionError?: string | null;
  accessReadError?: string | null;
  accessReason?: string | null;
  onMcpAuthorization?: (enabled: boolean) => Promise<void>;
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
  mcpSaving = false,
  mcpActionError,
  accessReadError,
  accessReason,
  onMcpAuthorization,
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
  const mcpProbeAttempt = useRef(0);
  const [mcpProbing, setMcpProbing] = useState(false);
  const authorizationStatus = config?.mcpAuthorizationStatus || 'pending';
  const mcpLocalActionsEnabled = authorizationStatus === 'authorized';
  const authorizationPending = mcpSaving || authorizationStatus === 'pending';
  const authorizationUnknown = authorizationStatus === 'unavailable' || authorizationStatus === 'stopped';
  const configReadError = config?.readError || '';
  const localActionError = subTab === 'boundary' && mcpActionError ? mcpActionError : null;
  const otherConfigReadError = localActionError && configReadError === localActionError ? ''
    : localActionError && configReadError.endsWith('；' + localActionError)
      ? configReadError.slice(0, -localActionError.length - 1) : configReadError;
  const active = config?.providers.find(p => p.id === config.activeId);
  let aiDestination = '';
  if (active?.kind === 'api') {
    try { aiDestination = new URL(active.baseUrl).origin; } catch { aiDestination = '端点待确认'; }
  } else if (active?.kind === 'cli') aiDestination = active.command;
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
    const notify = onNotify.begin?.('save-api-provider') ?? onNotify;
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
      notify(`已保存云端模型「${name}」（仅存本机）`);
    } catch (err) {
      if (!mountedRef.current) return;
      notify(friendlyModelError(err, '保存模型失败'), 'error');
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleAddDetectedCli = async (cand: LocalCliCandidate) => {
    const notify = onNotify.begin?.('add-cli:' + cand.preset) ?? onNotify;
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
      notify(`已接入并默认启用本机 ${cand.name}`);
      return next;
    } catch (err) {
      if (!mountedRef.current) return null;
      notify(friendlyModelError(err, '接入本机 CLI 失败'), 'error');
      return null;
    }
  };

  const handleSaveCustomCli = async () => {
    const notify = onNotify.begin?.('save-custom-cli') ?? onNotify;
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
      notify('已保存自定义本机 CLI 并设为默认');
    } catch (err) {
      if (!mountedRef.current) return;
      notify(friendlyModelError(err, '保存 CLI 失败'), 'error');
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const [testConfigError, setTestConfigError] = useState<string | null>(null);
  const handleTest = async (id: string, label: string) => {
    setTestConfigError(null);
    setTestingId(id);
    setLastTestById(previous => {
      const entries = { ...previous }; delete entries[id]; return entries;
    });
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
      // A settings reread is not the result of the already completed connection test.
      void window.workbenchAPI.getModelConfig().then(latest => {
        if (mountedRef.current) onConfigChange(latest);
      }).catch(err => {
        if (mountedRef.current) setTestConfigError(friendlyModelError(err, '测试已结束，但无法刷新模型设置'));
      });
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
    const notify = onNotify.begin?.('delete-provider:' + id) ?? onNotify;
    try {
      const next = await window.workbenchAPI.deleteModelProvider(id);
      if (!mountedRef.current) return;
      onConfigChange(next);
      notify(`已移除「${label}」`);
    } catch (err) {
      if (!mountedRef.current) return;
      notify(friendlyModelError(err, '移除模型失败'), 'error');
    }
  };

  const handleSetActive = async (id: string, label: string) => {
    const notify = onNotify.begin?.('default-provider') ?? onNotify;
    try {
      const next = await window.workbenchAPI.setActiveModel(id);
      if (!mountedRef.current) return;
      onConfigChange(next);
      notify(`已将「${label}」设为默认 AI 引擎`);
    } catch (err) {
      if (!mountedRef.current) return;
      notify(friendlyModelError(err, '设置默认引擎失败'), 'error');
    }
  };

  const handleDailyLimit = async (limitStr: string) => {
    const notify = onNotify.begin?.('daily-limit') ?? onNotify;
    try {
      const next = await window.workbenchAPI.updateAgentSettings({
        dailyLimit: Number(limitStr),
      });
      if (!mountedRef.current) return;
      onConfigChange(next);
      notify(`每日调用熔断上限已设为 ${limitStr} 次`);
    } catch (err) {
      if (!mountedRef.current) return;
      notify(friendlyModelError(err, '每日上限保存失败'), 'error');
    }
  };

  const handleCopyMcpConfig = async () => {
    const notify = onNotify.begin?.('copy-mcp') ?? onNotify;
    const snippet = outboundInfo?.configSnippet;
    if (!snippet) {
      notify(outboundError || 'MCP 配置尚未加载完成，请稍后重试', 'error');
      return;
    }
    try {
      await navigator.clipboard.writeText(snippet);
      notify(mcpLocalActionsEnabled ? '已复制 12 工具 MCP 配置（已授权受控本地动作）' : '已复制只读 12 工具 MCP 配置');
    } catch (err) {
      notify(friendlyModelError(err, '复制 MCP 配置失败'), 'error');
    }
  };

  const handleProbeMcp = async () => {
    const attempt = ++mcpProbeAttempt.current;
    setMcpProbe(null);
    if (typeof window.workbenchAPI?.probeWorkbenchMcp !== 'function') {
      const message = '当前会话不支持自检 12 工具 MCP';
      setMcpProbe({ ok: false, latencyMs: 0, toolCount: 0, tools: [], diagnosticsOk: false, error: message });
      return;
    }
    setMcpProbing(true);
    try {
      const res = await window.workbenchAPI.probeWorkbenchMcp();
      if (!mountedRef.current || attempt !== mcpProbeAttempt.current) return;
      setMcpProbe(res);
    } catch (err) {
      if (!mountedRef.current || attempt !== mcpProbeAttempt.current) return;
      const message = friendlyModelError(err, 'MCP 自检失败');
      setMcpProbe({ ok: false, latencyMs: 0, toolCount: 0, tools: [], diagnosticsOk: false, error: message });
    } finally {
      if (mountedRef.current && attempt === mcpProbeAttempt.current) setMcpProbing(false);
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
        </div>
      </div>

      {accessReason && <p className="wb-meta-wrap" role="status" data-testid="access-setup-reason">{accessReason}</p>}
      {testConfigError && <Banner status="warning" title="未能刷新模型设置" description={testConfigError} collapsible={false} />}
      {accessReadError && !otherConfigReadError && <Banner status="error" title={accessReadError} collapsible={false} />}
      {otherConfigReadError && (
        <Banner
          status="error"
          title="模型配置读取失败，原文件未改动"
          description={otherConfigReadError}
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
          <Card padding={3} variant="default">
            <div className="wb-repo-card-inner">
              <div className="wb-repo-head">
                <span className="wb-panel-label">每日调用额度</span>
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
                          <span className="wb-repo-title">{p.name}</span>
                        </div>
                        {isActive && <Badge label="当前默认" variant="success" />}
                      </div>
                      <div className="wb-meta">
                        {p.model} · {p.apiKeyMasked}
                      </div>
                      <div className="wb-editor-row">
                        {!isActive && (
                          <Button
                            label="设为默认"
                            variant="secondary"
                            size="sm"
                            icon={<Check size={13} />}
                            onClick={() => handleSetActive(p.id, p.name)}
                          />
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
            <span className="wb-panel-label">本机 AI CLI</span>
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
                        <div className="wb-meta-wrap wb-cli-cmd" title={c.resolvedPath}>
                          路径：{c.resolvedPath}
                        </div>
                        <div className="wb-editor-row">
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
                          <span className="wb-repo-title">{p.name}</span>
                        </div>
                        {isActive && <Badge label="当前默认" variant="success" />}
                      </div>
                      <div className="wb-meta-wrap wb-cli-cmd" title={`${p.command} ${p.args.join(' ')}`}>
                        命令：{p.command} {p.args.join(' ')}
                      </div>
                      <div className="wb-editor-row">
                        {!isActive && (
                          <Button
                            label="设为默认"
                            variant="secondary"
                            size="sm"
                            icon={<Check size={13} />}
                            onClick={() => handleSetActive(p.id, p.name)}
                          />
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
          <Card padding={3} variant="default">
            <div className="wb-repo-card-inner" style={{ gap: 8 }}>
              <div className="wb-repo-head">
                <span className="wb-panel-label">对外诊断与受控本地协作 MCP</span>
                <span className="wb-meta">
                  {authorizationPending ? '正在确认' : authorizationUnknown ? '授权状态未确认'
                    : mcpLocalActionsEnabled ? '本地动作已授权 · 12 工具' : '纯只读 · 12 工具'}
                </span>
              </div>
              <div className="wb-repo-card-inner" style={{ gap: 6 }} data-testid="mcp-local-actions-panel">
                <label className="wb-checkbox-label">
                  <input
                    type="checkbox"
                    data-testid="mcp-local-actions-toggle"
                    checked={mcpLocalActionsEnabled}
                    disabled={authorizationPending || authorizationUnknown || !onMcpAuthorization}
                    onChange={() => {
                      mcpProbeAttempt.current++;
                      setMcpProbing(false);
                      setMcpProbe(null);
                      void onMcpAuthorization?.(!mcpLocalActionsEnabled);
                    }}
                  />
                  <span>允许外部 MCP 执行受控本地动作</span>
                </label>
                <div className="wb-meta-wrap">
                  当前模式：{authorizationPending ? '正在确认' : authorizationUnknown ? '授权未确认，本地动作不可用' : mcpLocalActionsEnabled ? '已授权受控本地动作（可一键撤销）' : '纯只读'}
                </div>
                {mcpActionError && <Banner status="error" title="授权未更新" description={mcpActionError} collapsible={false} />}
                {mcpLocalActionsEnabled && (
                  <Banner
                    status="warning"
                    title="本地动作授权已开启"
                    description="已授权外部 MCP 写入本机个人配件库、创建待审 L0 工单草稿与新增维护红线；远端 GitHub 写入、删除记录、终态审批与修改项目源码仍永久禁止。"
                    collapsible={false}
                  />
                )}
              </div>
              <div className="wb-meta-wrap" data-testid="access-boundaries">
                <div>GitHub CLI：{config?.cliOwner ? `${config.cliOwner}（账号 ${config.cliAccountId}）` : '正在确认'}；左栏远端只读，备注与目录关联按 CLI 账号保存在本机。</div>
                <div>GitHub 官方网页：独立登录，账号可能与 CLI 不同；网页内手动操作不是工作台代写。</div>
                <div>AI：{active ? `${active.name}（${active.kind === 'cli' ? '本机 CLI' : 'API'}：${aiDestination}）` : '未接入可选引擎'}。仅显式发起的 AI 分析会把该任务必要上下文发给所选引擎；CLI 仍遵循自身服务的数据政策。</div>
              </div>
              {outboundError && (
                <Banner status="error" title="对外只读 MCP 配置读取失败" description={outboundError} collapsible={false} />
              )}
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
              <details className="wb-mcp-details" data-testid="outbound-mcp-details">
                <summary className="wb-mcp-details-summary">
                  查看 MCP 配置、{OUTBOUND_MCP_TOOLS.length} 个工具与路径
                </summary>
                <div className="wb-mcp-details-body">
                  <div className="wb-panel-label">mcpServers 配置（直接复制到外部 Agent）</div>
                  <pre className="wb-ai-pre wb-ai-mcp-config" data-testid="outbound-mcp-config">
                    {outboundLoading && !outboundInfo
                      ? '正在读取 MCP 配置…'
                      : (outboundInfo?.configSnippet || '（尚未读取到 MCP 配置）')}
                  </pre>
                  <div className="wb-ai-mcp-tool-list">
                    {OUTBOUND_MCP_TOOLS.map((tool) => (
                      <div key={tool.name} className="wb-ai-mcp-tool-row">
                        <code>{tool.name}</code>
                        <span className="wb-meta-wrap">{tool.desc}</span>
                      </div>
                    ))}
                  </div>
                  {outboundInfo?.scriptPath && (
                    <div className="wb-meta-wrap wb-cli-cmd">
                      脚本：{outboundInfo.scriptPath}
                    </div>
                  )}
                  {outboundInfo?.userDataDir && (
                    <div className="wb-meta-wrap wb-cli-cmd">
                      用户数据目录：{outboundInfo.userDataDir}
                    </div>
                  )}
                </div>
              </details>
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
                    mcpProbe.tools.length > 0 && (
                      <div className="wb-meta" style={{ overflowWrap: 'anywhere' }}>
                        工具：{mcpProbe.tools.map((tool) => tool.name).join('、')}
                      </div>
                    )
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
