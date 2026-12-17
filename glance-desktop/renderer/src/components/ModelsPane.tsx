import React, { useCallback, useEffect, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Check, Copy, PlugZap, Plus, RefreshCw, Terminal, Trash2 } from 'lucide-react';
import type {
  LocalCliCandidate,
  McpCandidate,
  McpConfigPublic,
  McpProbeResult,
  ModelConfigPublic,
} from '../types';

interface ModelsPaneProps {
  config: ModelConfigPublic | null;
  onConfigChange: (next: ModelConfigPublic) => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

type AccessTab = 'api' | 'cli' | 'mcp';

export const ModelsPane: React.FC<ModelsPaneProps> = ({
  config,
  onConfigChange,
  onNotify,
}) => {
  const [subTab, setSubTab] = useState<AccessTab>('api');

  // Cloud API form state
  const [preset, setPreset] = useState('deepseek');
  const [name, setName] = useState('DeepSeek');
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com/v1');
  const [model, setModel] = useState('deepseek-chat');
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  // Local CLI state
  const [cliCandidates, setCliCandidates] = useState<LocalCliCandidate[]>([]);
  const [cliScanning, setCliScanning] = useState(false);
  const [cliName, setCliName] = useState('');
  const [cliCmd, setCliCmd] = useState('');
  const [cliArgs, setCliArgs] = useState('');

  // MCP state
  const [mcpConfig, setMcpConfig] = useState<McpConfigPublic | null>(null);
  const [mcpName, setMcpName] = useState('');
  const [mcpCmd, setMcpCmd] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpSaving, setMcpSaving] = useState(false);
  const [selfProbe, setSelfProbe] = useState<McpProbeResult | null>(null);
  const [selfProbing, setSelfProbing] = useState(false);
  const [probeResults, setProbeResults] = useState<Record<string, McpProbeResult>>({});
  const [probingId, setProbingId] = useState<string | null>(null);

  const presets = config?.presets || {};
  const apiProviders = (config?.providers || []).filter((p) => p.kind !== 'cli');
  const cliProviders = (config?.providers || []).filter((p) => p.kind === 'cli');

  const scanLocalClis = useCallback(async () => {
    setCliScanning(true);
    try {
      const list = await window.workbenchAPI.detectLocalClis();
      setCliCandidates(list || []);
    } finally {
      setCliScanning(false);
    }
  }, []);

  const loadMcpConfig = useCallback(async () => {
    const res = await window.workbenchAPI.getMcpConfig();
    setMcpConfig(res);
  }, []);

  useEffect(() => {
    if (subTab === 'cli') {
      scanLocalClis();
    } else if (subTab === 'mcp') {
      loadMcpConfig();
    }
  }, [loadMcpConfig, scanLocalClis, subTab]);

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
      onConfigChange(next);
      setApiKey('');
      onNotify(`已保存云端模型「${name}」（仅存本机）`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存模型失败', 'error');
    } finally {
      setSaving(false);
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
      onConfigChange(next);
      onNotify(`已接入并默认启用本机 ${cand.name}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '接入本机 CLI 失败', 'error');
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
      onConfigChange(next);
      setCliName('');
      setCliCmd('');
      setCliArgs('');
      onNotify('已保存自定义本机 CLI 并设为默认');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存 CLI 失败', 'error');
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
        onNotify(`${label} 连通失败：${res.error || '请检查配置'}`, 'error');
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
    onNotify(`已移除「${label}」`);
  };

  const handleSetActive = async (id: string, label: string) => {
    const next = await window.workbenchAPI.setActiveModel(id);
    onConfigChange(next);
    onNotify(`已将「${label}」设为默认 AI 引擎`);
  };

  const handleDailyLimit = async (limitStr: string) => {
    const next = await window.workbenchAPI.updateAgentSettings({
      dailyLimit: Number(limitStr),
    });
    onConfigChange(next);
    onNotify(`每日调用熔断上限已设为 ${limitStr} 次`);
  };

  const handleCopyOutboundMcp = async () => {
    if (!mcpConfig?.outbound?.configSnippet) return;
    await navigator.clipboard.writeText(mcpConfig.outbound.configSnippet);
    onNotify('已复制工作台 MCP 配置 JSON，可粘贴到外部 Agent');
  };

  const handleSelfProbeMcp = async () => {
    setSelfProbing(true);
    try {
      const res = await window.workbenchAPI.probeWorkbenchMcp();
      setSelfProbe(res);
      if (res.ok) {
        onNotify(`工作台 MCP 自测通过，已就绪 ${res.toolCount} 个标准工具`);
      } else {
        onNotify(res.error || '工作台 MCP 自测失败', 'error');
      }
    } finally {
      setSelfProbing(false);
    }
  };

  const handleAddDetectedMcp = async (cand: McpCandidate) => {
    const next = await window.workbenchAPI.saveMcpServer({
      id: `mcp_${cand.id}`,
      name: cand.name,
      command: cand.command,
      args: cand.args,
    });
    setMcpConfig(next);
    onNotify(`已登记外部 MCP「${cand.name}」`);
  };

  const handleSaveCustomMcp = async () => {
    setMcpSaving(true);
    try {
      const next = await window.workbenchAPI.saveMcpServer({
        name: mcpName || mcpCmd,
        command: mcpCmd,
        args: mcpArgs,
      });
      setMcpConfig(next);
      setMcpName('');
      setMcpCmd('');
      setMcpArgs('');
      onNotify('已保存外部 MCP 服务');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存 MCP 失败', 'error');
    } finally {
      setMcpSaving(false);
    }
  };

  const handleProbeExternalMcp = async (id: string, label: string) => {
    setProbingId(id);
    try {
      const res = await window.workbenchAPI.probeMcpServer(id);
      setProbeResults((prev) => ({ ...prev, [id]: res }));
      if (res.ok) {
        onNotify(`${label} 连接成功，发现 ${res.toolCount} 个工具`);
      } else {
        onNotify(`${label} 连接失败：${res.error || '请检查命令或环境'}`, 'error');
      }
    } finally {
      setProbingId(null);
    }
  };

  const handleDeleteMcp = async (id: string, label: string) => {
    const next = await window.workbenchAPI.deleteMcpServer(id);
    setMcpConfig(next);
    onNotify(`已移除 MCP「${label}」`);
  };

  return (
    <div className="wb-pane wb-models-pane" style={{ overflowY: 'auto' }}>
      <div className="wb-pane-head">
        <div>
          <Heading level={5}>模型与 Agent 接入中心</Heading>
          <span className="wb-meta">
            支持云端 API、本机免 Key CLI（如 Codex）以及双向标准 MCP
          </span>
        </div>
      </div>

      <SegmentedControl
        value={subTab}
        onChange={(v) => setSubTab(v as AccessTab)}
        label="接入方式切换"
        size="sm"
        layout="fill"
      >
        <SegmentedControlItem value="api" label="云端 API" />
        <SegmentedControlItem value="cli" label="本机 CLI" />
        <SegmentedControlItem value="mcp" label="MCP 连接" />
      </SegmentedControl>

      {subTab === 'api' && (
        <>
          <Banner
            status="info"
            title="本机物理隔离存储，绝不上传公开仓库"
            description="API Key 与本机配置保存在系统用户目录，与 Git 仓库完全隔离。"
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
            <div className="wb-panel-label">添加云端模型（国内主流 / Gemini）</div>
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
              onClick={scanLocalClis}
            />
          </div>

          {cliCandidates.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {cliCandidates.map((c) => {
                const alreadyAdded = cliProviders.some((p) => p.command === c.command);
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
                          <Button
                            label={alreadyAdded ? '已接入（更新）' : '一键接入并设为默认'}
                            variant="primary"
                            size="sm"
                            icon={<Terminal size={13} />}
                            onClick={() => handleAddDetectedCli(c)}
                          />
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
              title="未检测到预设 AI CLI"
              description="可在下方手动填写你电脑里已安装的任意命令行 AI 工具。"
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
                          <span className="wb-meta">审片/巡检/找配件正由它驱动</span>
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

      {subTab === 'mcp' && (
        <>
          <Card padding={3} variant="default">
            <div className="wb-repo-card-inner">
              <div className="wb-repo-head">
                <span className="wb-panel-label">工作台对外 MCP Server</span>
                <Badge label="stdio 标准协议" variant="info" />
              </div>
              <div className="wb-repo-desc">
                把本工作台暴露成标准 MCP 服务，供 Codex、Claude、Cursor 等外部 Agent 读取你的仓库、备注与审片队列。
              </div>
              {mcpConfig?.outbound?.configSnippet && (
                <pre
                  style={{
                    margin: 0,
                    padding: 8,
                    borderRadius: 6,
                    background: 'var(--color-background-body)',
                    border: '1px solid var(--color-border)',
                    fontFamily: 'var(--wb-font-mono)',
                    fontSize: 12,
                    overflowX: 'auto',
                    color: 'var(--color-text-secondary)',
                  }}
                >
                  {mcpConfig.outbound.configSnippet}
                </pre>
              )}
              <div className="wb-editor-row">
                <Button
                  label="复制配置 JSON"
                  variant="secondary"
                  size="sm"
                  icon={<Copy size={13} />}
                  onClick={handleCopyOutboundMcp}
                />
                <Button
                  label="自测 MCP 工具"
                  variant="primary"
                  size="sm"
                  icon={<PlugZap size={13} />}
                  isLoading={selfProbing}
                  onClick={handleSelfProbeMcp}
                />
              </div>
              {selfProbe && (
                <div className="wb-panel-section" style={{ marginTop: 4 }}>
                  <div className="wb-meta">
                    {selfProbe.ok
                      ? `连接正常（${selfProbe.latencyMs}ms）· 已暴露 ${selfProbe.toolCount} 个工具：`
                      : `自测失败：${selfProbe.error}`}
                  </div>
                  {selfProbe.ok && (
                    <div className="wb-chip-row">
                      {selfProbe.tools.map((t) => (
                        <span key={t.name} className="wb-mcp-tool-badge">
                          <Badge label={t.name} variant="neutral" />
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </Card>

          <Divider variant="subtle" />

          <div className="wb-panel-label">本机已发现的可接 MCP 工具</div>
          {mcpConfig?.detectedCandidates?.length ? (
            <div className="wb-chip-row">
              {mcpConfig.detectedCandidates.map((c) => (
                <Button
                  key={c.id}
                  label={`+ ${c.name}`}
                  variant="secondary"
                  size="sm"
                  onClick={() => handleAddDetectedMcp(c)}
                />
              ))}
            </div>
          ) : (
            <span className="wb-meta">未在 PATH 中扫描到常见 MCP 命令，可在下方手动添加。</span>
          )}

          {mcpConfig?.servers?.length ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="wb-panel-label">已登记的外部 MCP 服务（{mcpConfig.servers.length}）</div>
              {mcpConfig.servers.map((srv) => {
                const res = probeResults[srv.id];
                return (
                  <Card key={srv.id} padding={3} variant="default">
                    <div className="wb-repo-card-inner">
                      <div className="wb-repo-head">
                        <span className="wb-repo-title">{srv.name}</span>
                        {res && (
                          <Badge
                            label={res.ok ? `${res.toolCount} 工具` : '连接失败'}
                            variant={res.ok ? 'success' : 'error'}
                          />
                        )}
                      </div>
                      <div className="wb-meta">
                        {srv.command} {srv.args.join(' ')}
                      </div>
                      {res?.ok && res.tools.length > 0 && (
                        <div className="wb-chip-row">
                          {res.tools.slice(0, 6).map((t) => (
                            <Badge key={t.name} label={t.name} variant="neutral" />
                          ))}
                        </div>
                      )}
                      {res && !res.ok && res.error && (
                        <div className="wb-meta" style={{ whiteSpace: 'normal' }}>
                          {res.error}
                        </div>
                      )}
                      <div className="wb-editor-row">
                        <Button
                          label="连接探测"
                          variant="secondary"
                          size="sm"
                          icon={<PlugZap size={13} />}
                          isLoading={probingId === srv.id}
                          onClick={() => handleProbeExternalMcp(srv.id, srv.name)}
                        />
                        <Button
                          label="删除"
                          variant="ghost"
                          size="sm"
                          icon={<Trash2 size={13} />}
                          onClick={() => handleDeleteMcp(srv.id, srv.name)}
                        />
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          ) : null}

          <Divider variant="subtle" />

          <div className="wb-panel-section">
            <div className="wb-panel-label">手动登记外部 MCP Server (stdio)</div>
            <TextInput label="名称" value={mcpName} onChange={setMcpName} placeholder="如：本地文件系统 MCP" size="sm" />
            <TextInput label="启动命令" value={mcpCmd} onChange={setMcpCmd} placeholder="如：npx 或 uvx" size="sm" />
            <TextInput label="参数（空格分隔）" value={mcpArgs} onChange={setMcpArgs} placeholder="如：-y @modelcontextprotocol/server-filesystem ." size="sm" />
            <Button
              label="登记外部 MCP"
              variant="secondary"
              size="sm"
              icon={<Plus size={14} />}
              isLoading={mcpSaving}
              onClick={handleSaveCustomMcp}
            />
          </div>
        </>
      )}
    </div>
  );
};
