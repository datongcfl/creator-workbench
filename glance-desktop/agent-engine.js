const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const mcpClient = require('./mcp-client');
const { killProcessTree, resolveSafeCommand } = require('./process-utils');
const { extractJsonSafe } = require('./json-extract');
const beta = require('./beta-policy');
const { readJson, writeJson } = require('./guarded-json');
const { validModels } = require('./storage-schema');
const { decodeBridgeResponse, validateBridgePayload, withDeadline } = require('./dashboard-data');

const validUsage = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
  typeof value.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.date) &&
  Number.isSafeInteger(value.calls) && value.calls >= 0 &&
  (value.lastPatrolAt == null || typeof value.lastPatrolAt === 'string' && Number.isFinite(Date.parse(value.lastPatrolAt))));

const PROVIDER_PRESETS = {
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  zhipu: {
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
  },
  qwen: {
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
  },
  kimi: {
    label: 'Kimi (Moonshot)',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
  },
  doubao: {
    label: '豆包 (火山方舟)',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-pro-32k',
  },
  gemini: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
  },
  custom: {
    label: '自定义 OpenAI 兼容',
    baseUrl: '',
    model: '',
  },
};

const KNOWN_CLI_TEMPLATES = [
  {
    preset: 'agy',
    name: 'Google Antigravity CLI',
    command: 'agy',
    args: ['--mode', 'plan', '--output-format', 'text', '-p'],
    model: 'antigravity-cli',
    desc: '复用本机已登录的 Antigravity CLI（只读规划模式，免额外 API 费）',
  },
  {
    preset: 'codex',
    name: 'OpenAI Codex CLI',
    command: 'codex',
    args: ['exec', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only'],
    model: 'codex-cli',
    desc: '直接复用本机已登录的 Codex CLI，免额外 API 费',
  },
  {
    preset: 'claude',
    name: 'Claude Code CLI',
    command: 'claude',
    args: ['-p', '--output-format', 'text'],
    model: 'claude-cli',
    desc: '调用本机 Claude Code 非交互模式执行分析',
  },
  {
    preset: 'gemini',
    name: 'Gemini CLI',
    command: 'gemini',
    args: [],
    model: 'gemini-cli',
    desc: '调用本机 Gemini CLI 执行分析',
  },
  {
    preset: 'ollama',
    name: 'Ollama 本地大模型',
    command: 'ollama',
    args: ['run', 'qwen2.5:7b'],
    model: 'qwen2.5:7b',
    desc: '完全离线运行本地开源模型',
  },
  {
    preset: 'aider',
    name: 'Aider CLI',
    command: 'aider',
    args: ['--yes', '--no-git', '--message-file'],
    model: 'aider-cli',
    desc: '开源代码 Agent CLI',
  },
];

const CLI_OUTPUT_LIMIT_BYTES = 2 * 1024 * 1024;

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function ensureCliSandboxDir() {
  const dir = path.join(os.tmpdir(), 'wb-cli-sandbox');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function maskKey(key) {
  const s = String(key || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

function extractJsonBlock(text) {
  const parsed = extractJsonSafe(text);
  if (parsed === null) throw new Error('模型未返回有效 JSON 格式');
  return parsed;
}

function isAllowedProviderBaseUrl(raw) {
  try {
    const url = new URL(String(raw || '').trim());
    if (url.username || url.password) return false;
    if (url.protocol === 'https:') return true;
    if (url.protocol === 'http:') {
      const host = url.hostname.toLowerCase();
      return host === '127.0.0.1' || host === 'localhost';
    }
    return false;
  } catch {
    return false;
  }
}

function detectSafeStorage() {
  if (!process.versions.electron) return null;
  try {
    const electron = require('electron');
    const storage = electron?.safeStorage;
    return storage && typeof storage.isEncryptionAvailable === 'function' && storage.isEncryptionAvailable()
      ? storage
      : null;
  } catch {
    return null;
  }
}

class AgentEngine {
  constructor(
    userDataDir,
    bridgeBase = 'http://127.0.0.1:4782',
    bridgeSessionToken = process.env.WORKBENCH_SESSION_TOKEN || '',
    { safeStorage } = {},
  ) {
    this.userDataDir = userDataDir;
    this.bridgeBase = bridgeBase;
    this.bridgeSessionToken = String(bridgeSessionToken || '').trim();
    this.modelsPath = path.join(userDataDir, 'ai-models.json');
    this.usagePath = path.join(userDataDir, 'agent-usage.json');
    this.mcpPath = path.join(userDataDir, 'mcp-servers.json');
    this.safeStorage = safeStorage !== undefined ? safeStorage : detectSafeStorage();
    this._usageCache = null;
    this.lastModelsReadError = null;
    this.lastMcpReadError = null;
  }

  _decryptProvider(provider) {
    if (!provider || typeof provider !== 'object' || typeof provider.apiKeyEncrypted !== 'string' || !provider.apiKeyEncrypted) {
      return { provider, error: null };
    }
    if (!this.safeStorage) {
      return {
        provider: { ...provider, apiKey: '' },
        error: '模型 API Key 已加密但当前环境无法解密，请重新保存该模型',
      };
    }
    try {
      const decoded = this.safeStorage.decryptString(Buffer.from(provider.apiKeyEncrypted, 'base64'));
      const { apiKeyEncrypted: _encrypted, ...rest } = provider;
      return { provider: { ...rest, apiKey: decoded }, error: null };
    } catch {
      return {
        provider: { ...provider, apiKey: '' },
        error: '模型 API Key 解密失败，请重新保存该模型',
      };
    }
  }

  _normalizeProviderForStorage(provider) {
    if (!provider || typeof provider !== 'object') return provider;
    const { apiKey, apiKeyEncrypted, ...rest } = provider;
    if (provider.kind === 'cli') return rest;
    if (typeof apiKey === 'string' && apiKey) {
      if (this.safeStorage) {
        return {
          ...rest,
          apiKeyEncrypted: this.safeStorage.encryptString(apiKey).toString('base64'),
        };
      }
      return { ...rest, apiKey };
    }
    if (typeof apiKeyEncrypted === 'string' && apiKeyEncrypted) {
      return { ...rest, apiKeyEncrypted };
    }
    return rest;
  }

  readModelsConfig() {
    try {
      const parsed = readJson(this.modelsPath, {}, validModels);
      const keyErrors = [];
      const providers = [];
      if (Array.isArray(parsed.providers)) {
        for (const rawProvider of parsed.providers) {
          const { provider, error } = this._decryptProvider(rawProvider);
          if (error) keyErrors.push(error);
          providers.push(provider);
        }
      }
      this.lastModelsReadError = keyErrors.length ? keyErrors.join('；') : null;
      return {
        ...parsed,
        activeId: parsed.activeId || null,
        dailyLimit: Number(parsed.dailyLimit) > 0 ? Number(parsed.dailyLimit) : 40,
        autoPatrolHours: Number(parsed.autoPatrolHours) >= 0 ? Number(parsed.autoPatrolHours) : 0,
        providers,
      };
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        this.lastModelsReadError = null;
      } else {
        this.lastModelsReadError = `模型配置文件读取失败：${err?.message || '格式损坏'}`;
      }
      return {
        activeId: null,
        dailyLimit: 40,
        autoPatrolHours: 0,
        providers: [],
      };
    }
  }

  writeModelsConfig(cfg) {
    const storageCfg = {
      ...cfg,
      providers: Array.isArray(cfg.providers)
        ? cfg.providers.map((provider) => this._normalizeProviderForStorage(provider))
        : [],
    };
    writeJson(this.modelsPath, storageCfg, validModels);
  }

  readUsage() {
    const today = todayStr();
    const parsed = readJson(this.usagePath, { date: today, calls: 0, lastPatrolAt: null }, validUsage);
    return { ...parsed, date: today, calls: parsed.date === today ? parsed.calls : 0 };
  }

  writeUsage(usage) {
    const previous = readJson(this.usagePath, {}, (value) => Object.keys(value).length === 0 || validUsage(value));
    writeJson(this.usagePath, { ...previous, ...usage }, validUsage);
    this._usageCache = usage;
  }

  incrementUsage() {
    const today = todayStr();
    const base =
      this._usageCache && this._usageCache.date === today
        ? this._usageCache
        : this.readUsage();
    const next = {
      date: today,
      calls: (Number(base.calls) || 0) + 1,
      lastPatrolAt: base.lastPatrolAt || null,
    };
    this.writeUsage(next);
    return next;
  }

  recordPatrolTime() {
    const usage = this.readUsage();
    usage.lastPatrolAt = new Date().toISOString();
    this.writeUsage(usage);
    return usage.lastPatrolAt;
  }

  detectLocalClis() {
    if (!beta.allowModels) return [];
    const found = [];
    for (const item of KNOWN_CLI_TEMPLATES) {
      try {
        const launch = resolveSafeCommand(item.command, item.args);
        found.push({
          ...item,
          resolvedPath: launch.resolvedPath,
        });
      } catch {
        // Only report CLIs that can actually be launched through resolveSafeCommand.
      }
    }
    return found;
  }

  getPublicModelConfig() {
    const cfg = this.readModelsConfig();
    let usage;
    let usageError = null;
    try { usage = this.readUsage(); }
    catch (err) { usage = { calls: 0, lastPatrolAt: null }; usageError = err.message; }
    return {
      activeId: beta.allowModels ? cfg.activeId : null,
      dailyLimit: cfg.dailyLimit,
      autoPatrolHours: cfg.autoPatrolHours,
      callsToday: usage.calls,
      lastPatrolAt: usage.lastPatrolAt,
      storagePath: this.modelsPath,
      readError: [this.lastModelsReadError, usageError].filter(Boolean).join('; ') || null,
      presets: PROVIDER_PRESETS,
      providers: cfg.providers.map((p) => ({
        id: p.id,
        kind: p.kind === 'cli' ? 'cli' : 'api',
        name: p.name,
        preset: p.preset,
        baseUrl: p.baseUrl || '',
        model: p.model || '',
        command: p.command || '',
        args: Array.isArray(p.args) ? p.args : [],
        hasKey: p.kind === 'cli' ? Boolean(p.command) : Boolean(p.apiKey && String(p.apiKey).trim()),
        apiKeyMasked: p.kind === 'cli' ? `CLI · ${p.command}` : maskKey(p.apiKey),
      })),
    };
  }

  saveModelProvider(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('模型配置参数无效');
    }
    const cfg = this.readModelsConfig();
    const kind = input.kind === 'cli' ? 'cli' : 'api';
    const id = input.id && String(input.id).trim() ? String(input.id).trim() : `p_${Date.now()}`;
    const existingIdx = cfg.providers.findIndex((p) => p.id === id);

    let nextProvider;
    if (kind === 'cli') {
      const command = String(input.command || '').trim();
      const args = Array.isArray(input.args)
        ? input.args.map((s) => String(s).trim()).filter(Boolean)
        : String(input.args || '')
            .split(/\s+/)
            .map((s) => s.trim())
            .filter(Boolean);
      if (!command) {
        throw new Error('本机 CLI 命令不能为空');
      }
      nextProvider = {
        id,
        kind: 'cli',
        name: String(input.name || command).trim(),
        preset: String(input.preset || 'custom'),
        command,
        args,
        model: String(input.model || command).trim(),
      };
    } else {
      nextProvider = {
        id,
        kind: 'api',
        name: String(input.name || '未命名模型').trim(),
        preset: String(input.preset || 'custom'),
        baseUrl: String(input.baseUrl || '').trim().replace(/\/+$/, ''),
        model: String(input.model || '').trim(),
        apiKey:
          input.apiKey && String(input.apiKey).trim()
            ? String(input.apiKey).trim()
            : existingIdx >= 0
              ? cfg.providers[existingIdx].apiKey
              : '',
      };
      if (!nextProvider.baseUrl || !nextProvider.model || !nextProvider.apiKey) {
        throw new Error('Base URL、模型名称和 API Key 均不能为空');
      }
      if (!isAllowedProviderBaseUrl(nextProvider.baseUrl)) {
        throw new Error('模型 Base URL 仅允许 https://，本地调试仅允许 http://127.0.0.1 或 http://localhost');
      }
    }

    if (existingIdx >= 0) {
      cfg.providers[existingIdx] = { ...cfg.providers[existingIdx], ...nextProvider };
    } else {
      cfg.providers.push(nextProvider);
    }
    if (!cfg.activeId || input.setAsActive) {
      cfg.activeId = nextProvider.id;
    }
    this.writeModelsConfig(cfg);
    return this.getPublicModelConfig();
  }

  deleteModelProvider(id) {
    const cfg = this.readModelsConfig();
    cfg.providers = cfg.providers.filter((p) => p.id !== id);
    if (cfg.activeId === id) {
      cfg.activeId = cfg.providers[0]?.id || null;
    }
    this.writeModelsConfig(cfg);
    return this.getPublicModelConfig();
  }

  setActiveModel(id) {
    const cfg = this.readModelsConfig();
    if (cfg.providers.some((p) => p.id === id)) {
      cfg.activeId = id;
      this.writeModelsConfig(cfg);
    }
    return this.getPublicModelConfig();
  }

  updateAgentSettings(patch) {
    const cfg = this.readModelsConfig();
    if (patch && Number(patch.dailyLimit) > 0) {
      cfg.dailyLimit = Math.min(500, Math.max(5, Number(patch.dailyLimit)));
    }
    if (patch && Number(patch.autoPatrolHours) >= 0) {
      cfg.autoPatrolHours = Number(patch.autoPatrolHours);
    }
    this.writeModelsConfig(cfg);
    return this.getPublicModelConfig();
  }

  getActiveProvider() {
    const cfg = this.readModelsConfig();
    if (!cfg.activeId) return cfg.providers[0] || null;
    return cfg.providers.find((p) => p.id === cfg.activeId) || cfg.providers[0] || null;
  }

  getProviderById(id) {
    if (!id) return null;
    const cfg = this.readModelsConfig();
    return cfg.providers.find((p) => p.id === id) || null;
  }

  callCliProvider(provider, systemPrompt, userPrompt, signal = null) {
    if (!beta.allowModels) return Promise.reject(new Error('只读 Beta 未启用本机 CLI'));
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('已中止本轮调用'));
        return;
      }

      const cfg = this.readModelsConfig();
      const usage = this.readUsage();
      if (usage.calls >= cfg.dailyLimit) {
        reject(new Error(`今日 AI 调用已达上限（${cfg.dailyLimit} 次），可在接入中心调高额度`));
        return;
      }

      const fullPrompt = `${systemPrompt}\n\n${userPrompt}`.trim();
      const sandboxDir = ensureCliSandboxDir();
      const baseArgs = Array.isArray(provider.args) ? [...provider.args] : [];
      let tempOutFile = null;
      let tempMsgFile = null;
      let spawnArgs = baseArgs;

      const isCodex = provider.preset === 'codex' || /\bcodex(\.ps1|\.cmd|\.exe)?$/i.test(provider.command);
      const isClaude = provider.preset === 'claude' || /\bclaude(\.ps1|\.cmd|\.exe)?$/i.test(provider.command);
      const isGemini = provider.preset === 'gemini' || /\bgemini(\.ps1|\.cmd|\.exe)?$/i.test(provider.command);
      const isAider = provider.preset === 'aider' || /\baider(\.exe)?$/i.test(provider.command);
      const isAgy = provider.preset === 'agy' || /\bagy(\.exe|\.cmd)?$/i.test(provider.command);

      if (isCodex) {
        const filteredArgs = [];
        for (let i = 0; i < spawnArgs.length; i += 1) {
          const arg = spawnArgs[i];
          if (arg === '-s' || arg === '--sandbox') {
            i += 1;
            continue;
          }
          if (arg.startsWith('-s=') || arg.startsWith('--sandbox=')) continue;
          filteredArgs.push(arg);
        }
        spawnArgs = filteredArgs;
        tempOutFile = path.join(os.tmpdir(), `wb-codex-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
        if (!spawnArgs.includes('exec')) spawnArgs.unshift('exec');
        if (!spawnArgs.includes('--skip-git-repo-check')) spawnArgs.push('--skip-git-repo-check');
        if (!spawnArgs.includes('--ephemeral')) spawnArgs.push('--ephemeral');
        spawnArgs.push('-s', 'read-only');
        if (!spawnArgs.includes('-C') && !spawnArgs.includes('--cd')) {
          spawnArgs.push('-C', sandboxDir);
        }
        if (!spawnArgs.includes('-o') && !spawnArgs.includes('--output-last-message')) {
          spawnArgs.push('-o', tempOutFile);
        }
        if (!spawnArgs.includes('-')) {
          spawnArgs.push('-');
        }
      } else if (isClaude) {
        if (!spawnArgs.includes('-p') && !spawnArgs.includes('--print')) {
          spawnArgs.push('-p');
        }
        if (!spawnArgs.includes('--output-format')) {
          spawnArgs.push('--output-format', 'text');
        }
      } else if (isGemini) {
        if (spawnArgs.length > 0 && spawnArgs[spawnArgs.length - 1] === '-p') {
          spawnArgs.pop();
        }
      } else if (isAider) {
        tempMsgFile = path.join(os.tmpdir(), `wb-aider-msg-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
        fs.writeFileSync(tempMsgFile, fullPrompt, 'utf8');
        if (!spawnArgs.includes('--message-file')) {
          spawnArgs.push('--message-file', tempMsgFile);
        } else {
          const idx = spawnArgs.indexOf('--message-file');
          if (idx === spawnArgs.length - 1) {
            spawnArgs.push(tempMsgFile);
          }
        }
      } else if (isAgy) {
        const filteredArgs = [];
        for (let i = 0; i < spawnArgs.length; i += 1) {
          const arg = spawnArgs[i];
          if (arg === '--mode') {
            i += 1;
            continue;
          }
          if (arg.startsWith('--mode=') || arg === '-p') continue;
          filteredArgs.push(arg);
        }
        spawnArgs = filteredArgs;
        spawnArgs.push('--mode', 'plan');
        if (!spawnArgs.includes('--output-format')) {
          spawnArgs.push('--output-format', 'text');
        }
        spawnArgs.push('-p');
      }

      let launch;
      try {
        launch = resolveSafeCommand(provider.command, spawnArgs);
      } catch (err) {
        reject(err);
        return;
      }

      const child = spawn(launch.command, launch.args, {
        cwd: sandboxDir,
        env: { ...process.env, ...launch.env },
        windowsHide: true,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let settled = false;

      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        killProcessTree(child);
        cleanup();
        reject(new Error('已中止本轮调用'));
      };

      const cleanup = () => {
        if (signal) {
          try {
            signal.removeEventListener('abort', onAbort);
          } catch {
            // Ignore
          }
        }
        if (tempOutFile) {
          try {
            fs.unlinkSync(tempOutFile);
          } catch {
            // Ignore temp cleanup error
          }
        }
        if (tempMsgFile) {
          try {
            fs.unlinkSync(tempMsgFile);
          } catch {
            // Ignore temp cleanup error
          }
        }
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const failOutputLimit = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        killProcessTree(child);
        cleanup();
        reject(new Error('本机 CLI 输出超过 2MB 上限，已终止'));
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        killProcessTree(child);
        cleanup();
        reject(new Error('本机 CLI 执行超时 (90s)'));
      }, 90000);

      child.stdout.on('data', (d) => {
        const size = Buffer.isBuffer(d) ? d.length : Buffer.byteLength(String(d));
        if (stdoutBytes + size > CLI_OUTPUT_LIMIT_BYTES) {
          failOutputLimit();
          return;
        }
        stdoutBytes += size;
        stdout += d.toString('utf8');
      });
      child.stderr.on('data', (d) => {
        const size = Buffer.isBuffer(d) ? d.length : Buffer.byteLength(String(d));
        if (stderrBytes + size > CLI_OUTPUT_LIMIT_BYTES) {
          failOutputLimit();
          return;
        }
        stderrBytes += size;
        stderr += d.toString('utf8');
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        reject(err);
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        let reply = stdout.trim();
        if (tempOutFile && fs.existsSync(tempOutFile)) {
          try {
            const fileText = fs.readFileSync(tempOutFile, 'utf8').trim();
            if (fileText) reply = fileText;
          } catch {
            // Fallback to stdout
          }
        }
        cleanup();

        if (code !== 0 && !reply) {
          reject(new Error(`CLI 退出码 ${code}: ${(stderr || '无输出').slice(0, 200)}`));
          return;
        }
        if (!reply) {
          reject(new Error('本机 CLI 未返回有效输出'));
          return;
        }
        this.incrementUsage();
        resolve(reply);
      });

      child.stdin.on('error', () => {});
      try {
        child.stdin.write(fullPrompt);
        child.stdin.end();
      } catch {
        // The child may exit before stdin is ready; close/error handlers report the result.
      }
    });
  }

  async callProvider(provider, systemPrompt, userPrompt, maxTokens = 1200, signal = null) {
    if (!beta.allowModels) throw new Error('只读 Beta 未启用模型或本机 CLI 调用');
    if (signal?.aborted) {
      throw new Error('已中止本轮调用');
    }
    if (provider.kind === 'cli') {
      return this.callCliProvider(provider, systemPrompt, userPrompt, signal);
    }

    if (!isAllowedProviderBaseUrl(provider.baseUrl)) {
      throw new Error('模型 Base URL 仅允许 https://，本地调试仅允许 http://127.0.0.1 或 http://localhost');
    }

    const cfg = this.readModelsConfig();
    const usage = this.readUsage();
    if (usage.calls >= cfg.dailyLimit) {
      throw new Error(`今日 AI 调用已达上限（${cfg.dailyLimit} 次），可在接入中心调高额度或明日重置`);
    }

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), 60000);
    const endpoint = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`;

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${provider.apiKey}`,
        },
        body: JSON.stringify({
          model: provider.model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.3,
          max_tokens: maxTokens,
        }),
        signal: controller.signal,
        redirect: 'error',
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`模型接口返回 ${res.status}: ${text.slice(0, 180)}`);
      }

      const json = await res.json();
      const msg = json?.choices?.[0]?.message;
      const rawContent =
        (msg?.content && String(msg.content).trim()) ||
        (msg?.reasoning_content && String(msg.reasoning_content).trim()) ||
        '';
      if (!rawContent) {
        throw new Error('模型返回内容为空');
      }

      this.incrementUsage();
      return rawContent;
    } catch (err) {
      if (signal?.aborted) {
        throw new Error('已中止本轮调用');
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (signal) {
        try {
          signal.removeEventListener('abort', onAbort);
        } catch {
          // Ignore
        }
      }
    }
  }

  async testProvider(id) {
    const cfg = this.readModelsConfig();
    const provider = cfg.providers.find((p) => p.id === id);
    if (!provider) {
      return { ok: false, error: '未找到该模型/CLI 配置' };
    }
    const start = Date.now();
    try {
      const reply = await this.callProvider(
        provider,
        '你是一个连通性测试助手，只用中文简短回复“连通正常”。',
        '请回复 OK',
        32,
      );
      return { ok: true, latencyMs: Date.now() - start, reply };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - start, error: err?.message || '连接失败' };
    }
  }

  buildRuleReview(detail) {
    const risks = [];
    let verdict = 'approve';

    if (detail.kind === 'pr') {
      if (detail.mergeable === 'CONFLICTING') {
        verdict = 'changes';
        risks.push('当前 PR 与目标分支存在代码冲突，需先解决冲突再合并。');
      }
      if (detail.changedFiles >= 15 || detail.additions + detail.deletions >= 600) {
        if (verdict === 'approve') verdict = 'changes';
        risks.push(`本次改动较大（${detail.changedFiles} 个文件，+${detail.additions} / -${detail.deletions} 行），建议在右侧代码页抽查核心文件。`);
      }
      const sensitive = (detail.files || []).filter((f) =>
        /(\.env|secret|token|package\.json|\.github\/workflows)/i.test(f.path),
      );
      if (sensitive.length > 0) {
        risks.push(`涉及配置/依赖或敏感路径：${sensitive.map((s) => s.path).slice(0, 3).join('、')}`);
      }
      if (detail.deletions > detail.additions * 2 && detail.deletions > 80) {
        risks.push('删除行数明显高于新增行数，注意核对是否误删原有逻辑。');
      }
      if (risks.length === 0) {
        risks.push('未发现明显冲突或高风险配置路径修改。');
      }

      const summary = `PR #${detail.number}「${detail.title}」由 @${detail.author} 提交，共改动 ${detail.changedFiles} 个文件（+${detail.additions} / -${detail.deletions}）。`;
      const suggestion =
        verdict === 'approve'
          ? '改动范围清晰可控，建议确认右侧变更无误后直接点「同意合并」。'
          : '建议先在右侧官方 GitHub 页面核对冲突或大改动文件，再决定合并或打回。';
      const draftReply =
        verdict === 'approve'
          ? '已审阅，改动清晰，同意合并。'
          : '已初步审阅，请先核对大范围改动/冲突点后更新 PR。';

      return {
        mode: 'rule',
        verdict,
        summary,
        risks,
        suggestion,
        draftReply,
      };
    }

    const isP0 = /p0|安全|漏洞|崩溃|报错|紧急/i.test(`${detail.title} ${detail.body}`);
    if (isP0) {
      risks.push('标题或正文包含高优先级/安全类关键词，建议尽快安排修复或派给 Agent 出 PR。');
    } else {
      risks.push(`当前已有 ${detail.comments?.length || 0} 条讨论记录，待最终拍板关闭或转成 PR。`);
    }

    return {
      mode: 'rule',
      verdict: isP0 ? 'changes' : 'approve',
      summary: `Issue #${detail.number}「${detail.title}」由 @${detail.author} 发起。`,
      risks,
      suggestion: isP0 ? '建议先保留打开状态并派 Agent 修复，暂不直接关闭。' : '如已确认完成或无需继续跟进，可直接回复并关闭。',
      draftReply: isP0 ? '收到，已标记为高优先级，请先按问题清单提交修复 PR。' : '已确认，本次关闭该 Issue。',
    };
  }

  async reviewInboxItem(detail, forceAi = false) {
    const ruleResult = this.buildRuleReview(detail);
    if (!forceAi) {
      return ruleResult;
    }
    const provider = this.getActiveProvider();
    if (!provider) {
      return {
        ...ruleResult,
        aiError: '未配置默认模型或本机 CLI，仅展示本地规则预审',
      };
    }

    const systemPrompt = [
      '你是用户的 GitHub 首席代码审片助理。',
      '请根据真实 PR/Issue 信息与仓库 README 摘要，给出简洁、直接、人话的中文审片意见。',
      '必须严格只输出 JSON 对象，格式为：',
      '{"verdict":"approve|changes|reject","summary":"1-2句总结","risks":["风险点1","风险点2"],"suggestion":"给用户的明确决策建议","draftReply":"可直接发到 GitHub 评论区的简短中文回复"}',
    ].join('\n');

    const filesText = (detail.files || [])
      .slice(0, 12)
      .map((f) => `- ${f.path} (+${f.additions}/-${f.deletions})`)
      .join('\n');

    const repoLabel = detail.owner ? `${detail.owner}/${detail.repo}` : detail.repo;
    const userPrompt = [
      `仓库：${repoLabel}`,
      `类型：${detail.kind.toUpperCase()} #${detail.number}`,
      `标题：${detail.title}`,
      `作者：@${detail.author}`,
      `统计：改动 ${detail.changedFiles} 文件，+${detail.additions} / -${detail.deletions}，可合并状态=${detail.mergeable || '未知'}`,
      `正文：\n${detail.body || '（无正文）'}`,
      filesText ? `变更文件：\n${filesText}` : '',
      detail.readmeSnippet ? `仓库 README 节选：\n${detail.readmeSnippet.slice(0, 800)}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    try {
      const raw = await this.callProvider(provider, systemPrompt, userPrompt, 700);
      const parsed = extractJsonBlock(raw);
      return {
        mode: 'ai',
        providerName: provider.name,
        verdict: ['approve', 'changes', 'reject'].includes(parsed.verdict)
          ? parsed.verdict
          : ruleResult.verdict,
        summary: String(parsed.summary || ruleResult.summary),
        risks: Array.isArray(parsed.risks) && parsed.risks.length > 0
          ? parsed.risks.map(String).slice(0, 4)
          : ruleResult.risks,
        suggestion: String(parsed.suggestion || ruleResult.suggestion),
        draftReply: String(parsed.draftReply || ruleResult.draftReply),
      };
    } catch (err) {
      return {
        ...ruleResult,
        aiError: forceAi ? err?.message || 'AI 审片失败，已降级为规则预审' : undefined,
      };
    }
  }

  async runDeepPatrol(patrolData, deep = false) {
    const sourceTruncated = patrolData.sourceTruncated ?? patrolData.truncated;
    if (!patrolData.stale && !sourceTruncated) this.recordPatrolTime();
    if (!deep) {
      return { ...patrolData, aiSummary: null };
    }
    const provider = this.getActiveProvider();
    if (!provider) {
      return { ...patrolData, aiSummary: null, aiError: '未配置默认模型或本机 CLI，已展示规则巡检结果' };
    }

    const systemPrompt = [
      '你是用户的 GitHub 仓库管家，擅长用几句话帮用户抓住重点。',
      '根据巡检数据输出 3~5 条可直接落地的中文重点建议，指出最值得先处理哪个仓库以及原因，不超过 260 字。',
    ].join('\n');

    const topFindings = (patrolData.findings || [])
      .slice(0, 12)
      .map((f) => `[${f.priority}] ${f.repo}: ${f.title} (${f.reason})`)
      .join('\n');

    const userPrompt = [
      `总仓库：${patrolData.totalRepos}，待审 PR：${patrolData.openPrs}，待办 Issue：${patrolData.openIssues}，P0 紧急：${patrolData.urgentCount}`,
      `巡检条目：\n${topFindings}`,
    ].join('\n\n');

    try {
      const aiSummary = await this.callProvider(provider, systemPrompt, userPrompt, 500);
      return { ...patrolData, aiSummary, providerName: provider.name };
    } catch (err) {
      return { ...patrolData, aiSummary: null, aiError: err?.message || 'AI 巡检总结失败' };
    }
  }

  async huntParts(query, repoContext = null, { timeoutMs = 8000 } = {}) {
    // Ordinary search never sends input or repository context to a model.
    const searchResult = await withDeadline(async (signal) => {
      const res = await fetch(`${this.bridgeBase}/api/parts/search`, {
        method: 'POST', signal, redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          ...(this.bridgeSessionToken ? { 'X-Workbench-Session-Token': this.bridgeSessionToken } : {}),
        },
        body: JSON.stringify({
          query,
          searchTerms: '',
          language: repoContext?.language && !['文档', '通用'].includes(repoContext.language) ? repoContext.language : undefined,
        }),
      });
      const parsed = await decodeBridgeResponse(res, signal);
      if (!parsed.ok) throw Object.assign(new Error(parsed.json?.error || 'GitHub 配件检索接口失败'), { code: parsed.json?.code });
      return validateBridgePayload('parts', parsed.json);
    }, timeoutMs);

    const enrichRule = (item) => ({
      ...item,
      difficulty: item.safeLicense && item.activeRecently ? '低' : '中',
      fitReason: `${item.starsText} 星 · ${item.licenseName}${item.activeRecently ? ' · 近一年持续维护' : ' · 更新较早'}。`,
    });

    return { mode: 'rule', effectiveQuery: searchResult.effectiveQuery, items: searchResult.items.map(enrichRule),
      ...('truncated' in searchResult ? { truncated: searchResult.truncated, truncationWarning: searchResult.truncationWarning } : {}) };
  }

  // MCP Server Vault & Two-Way Bridge
  readMcpServers() {
    try {
      const raw = fs.readFileSync(this.mcpPath, 'utf8');
      const parsed = JSON.parse(raw);
      this.lastMcpReadError = null;
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        this.lastMcpReadError = null;
      } else {
        this.lastMcpReadError = `MCP 配置文件读取失败：${err?.message || '格式损坏'}`;
      }
      return [];
    }
  }

  writeMcpServers(list) {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    fs.writeFileSync(this.mcpPath, JSON.stringify(list, null, 2), 'utf8');
  }

  getOutboundMcpSnippet() {
    const scriptPath = path.join(__dirname, 'workbench-mcp.mjs');
    return {
      scriptPath,
      configSnippet: JSON.stringify(
        {
          mcpServers: {
            'creator-workbench': {
              command: 'node',
              args: [scriptPath],
            },
          },
        },
        null,
        2,
      ),
    };
  }

  getMcpConfig() {
    if (!beta.allowMcp) throw new Error('只读 Beta 首发未启用 MCP');
    return {
      servers: this.readMcpServers(),
      readError: this.lastMcpReadError,
      detectedCandidates: mcpClient.detectLocalMcpCandidates(),
      outbound: this.getOutboundMcpSnippet(),
    };
  }

  saveMcpServer(input) {
    if (!beta.allowMcp) throw new Error('只读 Beta 首发未启用 MCP');
    const list = this.readMcpServers();
    const id = input.id && String(input.id).trim() ? String(input.id).trim() : `mcp_${Date.now()}`;
    const command = String(input.command || '').trim();
    if (!command) throw new Error('MCP 启动命令不能为空');

    const args = Array.isArray(input.args)
      ? input.args.map((s) => String(s).trim()).filter(Boolean)
      : String(input.args || '')
          .split(/\s+/)
          .map((s) => s.trim())
          .filter(Boolean);

    const next = {
      id,
      name: String(input.name || command).trim(),
      command,
      args,
    };

    const idx = list.findIndex((s) => s.id === id);
    if (idx >= 0) list[idx] = next;
    else list.push(next);

    this.writeMcpServers(list);
    return this.getMcpConfig();
  }

  deleteMcpServer(id) {
    if (!beta.allowMcp) throw new Error('只读 Beta 首发未启用 MCP');
    const list = this.readMcpServers().filter((s) => s.id !== id);
    this.writeMcpServers(list);
    return this.getMcpConfig();
  }

  async probeMcpServer(id) {
    if (!beta.allowMcp) throw new Error('只读 Beta 首发未启用 MCP');
    const server = this.readMcpServers().find((s) => s.id === id);
    if (!server) {
      return { ok: false, toolCount: 0, tools: [], error: '未找到该 MCP 服务' };
    }
    return mcpClient.probeMcpServer(server);
  }

  async callMcpTool(id, toolName, toolArgs) {
    if (!beta.allowMcp) throw new Error('只读 Beta 首发未启用 MCP');
    const server = this.readMcpServers().find((s) => s.id === id);
    if (!server) throw new Error('未找到该 MCP 服务');
    return mcpClient.callMcpTool(server, toolName, toolArgs);
  }

  async probeWorkbenchMcp() {
    if (!beta.allowMcp) throw new Error('只读 Beta 首发未启用 MCP');
    const scriptPath = path.join(__dirname, 'workbench-mcp.mjs');
    return mcpClient.probeMcpServer({
      command: 'node',
      args: [scriptPath],
      env: {
        WORKBENCH_USER_DATA: this.userDataDir,
        WORKBENCH_BRIDGE_URL: this.bridgeBase,
        ...(this.bridgeSessionToken ? { WORKBENCH_SESSION_TOKEN: this.bridgeSessionToken } : {}),
      },
    });
  }
}

module.exports = { AgentEngine, PROVIDER_PRESETS, KNOWN_CLI_TEMPLATES };
