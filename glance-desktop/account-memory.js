const path = require('node:path');
const crypto = require('node:crypto');
const { isRecord, readJson, writeJson, withFileLock, StorageReadError } = require('./guarded-json');
const { isGitHubUrl } = require('./url-policy');

const ACCOUNT_MEMORY_ROOT = 'workbench-memory-accounts';
const MEMORY_VERSION = 1;
const REPOS_INDEX_VERSION = 2;
const REPO_KEY_RE = /^repo:[1-9][0-9]*$/;
const SCOPES = Object.freeze(['deps', 'bugfix', 'feature', 'hygiene']);
const CADENCES = Object.freeze([0, 7, 14, 30]);
const PRIORITIES = Object.freeze(['P0', 'P1', 'P2']);
const JOB_STATUSES = Object.freeze(['ready', 'dispatched', 'accepted', 'rejected', 'dismissed']);
const MAX_JOBS = 100;
const MAX_BASELINE_FINGERPRINTS = 500;
const MAX_PARTS = 300;
const MAX_PART_NOTE_LENGTH = 1000;
const MAX_REPOS_INDEX = 500;
const PART_STANCES = Object.freeze(['preferred', 'watch', 'avoid']);
const FULL_NAME_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const JOB_ORIGINS = Object.freeze(['patrol', 'parts', 'manual']);
const GATE_LEVELS = Object.freeze(['light', 'standard', 'strict']);
const isIso = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const isText = (value, max, min = 0) => typeof value === 'string' && value.length >= min && value.length <= max;
const isStringArray = (value, maxItems, maxLen, minLen = 0) =>
  Array.isArray(value) && value.length <= maxItems &&
  value.every((item) => isText(item, maxLen, minLen));
const hasOnlyKeys = (value, allowed) => Object.keys(value).every((key) => allowed.includes(key));
const unique = (list) => new Set(list).size === list.length;

function normalizeAccountId(accountId) {
  const id = typeof accountId === 'string'
    ? accountId
    : Number.isSafeInteger(accountId) && accountId > 0
      ? String(accountId)
      : '';
  if (!/^[1-9][0-9]*$/.test(id)) {
    throw new Error('未验证 GitHub 账号 ID，无法读取或保存工作台记忆');
  }
  return id;
}

function accountMemoryDir(userDataDir, accountId) {
  if (typeof userDataDir !== 'string' || !userDataDir) {
    throw new Error('本地数据目录无效，无法读取或保存工作台记忆');
  }
  return path.join(userDataDir, ACCOUNT_MEMORY_ROOT, normalizeAccountId(accountId));
}

function validPolicy(value) {
  return isRecord(value) &&
    hasOnlyKeys(value, ['enabled', 'scopes', 'cadenceDays', 'preferredProviderId', 'autonomyLevel', 'verifyCommands', 'notes']) &&
    typeof value.enabled === 'boolean' &&
    Array.isArray(value.scopes) && value.scopes.every((scope) => SCOPES.includes(scope)) &&
    unique(value.scopes) &&
    CADENCES.includes(value.cadenceDays) &&
    (value.preferredProviderId === null || isText(value.preferredProviderId, 128, 1)) &&
    value.autonomyLevel === 'L0' &&
    isStringArray(value.verifyCommands, 6, 160, 1) &&
    isText(value.notes, 2000);
}

function validPolicies(value) {
  return isRecord(value) && hasOnlyKeys(value, ['version', 'byRepo']) &&
    value.version === MEMORY_VERSION && isRecord(value.byRepo) &&
    Object.entries(value.byRepo).every(([repoKey, policy]) => REPO_KEY_RE.test(repoKey) && validPolicy(policy));
}

function validBaseline(value) {
  return isRecord(value) && hasOnlyKeys(value, ['version', 'capturedAt', 'findingFingerprints', 'openInboxIds']) &&
    value.version === MEMORY_VERSION &&
    (value.capturedAt === null || isIso(value.capturedAt)) &&
    isRecord(value.findingFingerprints) &&
    Object.keys(value.findingFingerprints).length <= MAX_BASELINE_FINGERPRINTS &&
    Object.entries(value.findingFingerprints).every(([fingerprint, meta]) =>
      isText(fingerprint, 256, 1) && isRecord(meta) &&
      hasOnlyKeys(meta, ['firstSeenAt', 'lastSeenAt', 'priority']) &&
      isIso(meta.firstSeenAt) && isIso(meta.lastSeenAt) && PRIORITIES.includes(meta.priority)) &&
    isStringArray(value.openInboxIds, 500, 160);
}

function validRule(value) {
  return isRecord(value) &&
    hasOnlyKeys(value, ['id', 'repoKey', 'category', 'fingerprint', 'action', 'until', 'reason', 'createdAt']) &&
    isText(value.id, 100, 1) &&
    (value.repoKey === '*' || REPO_KEY_RE.test(value.repoKey)) &&
    (value.category === '*' || SCOPES.includes(value.category)) &&
    isText(value.fingerprint, 256, 1) &&
    (value.action === 'ignore' || value.action === 'snooze') &&
    (value.action === 'ignore' ? value.until === null : isIso(value.until)) &&
    isText(value.reason, 500) &&
    isIso(value.createdAt);
}

function validRules(value) {
  return isRecord(value) && hasOnlyKeys(value, ['version', 'rules']) &&
    value.version === MEMORY_VERSION &&
    Array.isArray(value.rules) && value.rules.length <= 500 &&
    value.rules.every(validRule) &&
    unique(value.rules.map((rule) => rule.id));
}

function validGuardrailEntry(value) {
  return isRecord(value) &&
    hasOnlyKeys(value, ['id', 'rule', 'source', 'active', 'createdAt']) &&
    isText(value.id, 100, 1) &&
    isText(value.rule, 500, 1) && value.rule.trim().length > 0 &&
    isText(value.source, 64, 1) &&
    typeof value.active === 'boolean' &&
    isIso(value.createdAt);
}

function validGuardrailList(value) {
  return Array.isArray(value) && value.length <= 100 && value.every(validGuardrailEntry) &&
    unique(value.map((entry) => entry.id));
}

function validGuardrails(value) {
  return isRecord(value) && hasOnlyKeys(value, ['version', 'byRepo', 'global']) &&
    value.version === MEMORY_VERSION &&
    validGuardrailList(value.global) &&
    isRecord(value.byRepo) &&
    Object.entries(value.byRepo).every(([repoKey, list]) => REPO_KEY_RE.test(repoKey) && validGuardrailList(list));
}

function validBrief(value) {
  return isRecord(value) &&
    hasOnlyKeys(value, ['contextSummary', 'proposedSteps', 'guardrailsApplied', 'verifyCommands', 'handoffPrompt']) &&
    isText(value.contextSummary, 4000) &&
    isStringArray(value.proposedSteps, 12, 500) &&
    isStringArray(value.guardrailsApplied, 20, 500) &&
    isStringArray(value.verifyCommands, 6, 160) &&
    isText(value.handoffPrompt, 12000);
}

function isValidFullName(value) {
  return isText(value, 160, 3) && FULL_NAME_RE.test(value);
}

function isValidPartUrl(value) {
  if (!isText(value, 500, 1) || !isGitHubUrl(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'github.com';
  } catch {
    return false;
  }
}

function validPartRef(value) {
  return value === null || (isRecord(value) &&
    hasOnlyKeys(value, ['fullName', 'url', 'licenseName', 'stance']) &&
    isValidFullName(value.fullName) &&
    isValidPartUrl(value.url) &&
    isText(value.licenseName, 120) &&
    (value.stance === null || PART_STANCES.includes(value.stance)));
}

function validPartEntry(value) {
  return isRecord(value) &&
    hasOnlyKeys(value, [
      'fullName', 'url', 'description', 'language', 'licenseName', 'safeLicense',
      'stance', 'tags', 'note', 'adoptedInRepos', 'createdAt', 'updatedAt',
    ]) &&
    isValidFullName(value.fullName) &&
    isValidPartUrl(value.url) &&
    isText(value.description, 500) &&
    isText(value.language, 60) &&
    isText(value.licenseName, 120) &&
    typeof value.safeLicense === 'boolean' &&
    PART_STANCES.includes(value.stance) &&
    Array.isArray(value.tags) && value.tags.length <= 8 &&
    value.tags.every((tag) => isText(tag, 32, 1)) &&
    unique(value.tags.map((tag) => tag.toLowerCase())) &&
    isText(value.note, MAX_PART_NOTE_LENGTH) &&
    Array.isArray(value.adoptedInRepos) && value.adoptedInRepos.length <= 50 &&
    value.adoptedInRepos.every((repoKey) => typeof repoKey === 'string' && REPO_KEY_RE.test(repoKey)) &&
    unique(value.adoptedInRepos) &&
    isIso(value.createdAt) && isIso(value.updatedAt);
}

function validPartsCatalog(value) {
  return isRecord(value) &&
    hasOnlyKeys(value, ['version', 'items']) &&
    value.version === MEMORY_VERSION &&
    Array.isArray(value.items) && value.items.length <= MAX_PARTS &&
    value.items.every(validPartEntry) &&
    unique(value.items.map((item) => item.fullName.toLowerCase()));
}

function validRepoIndexItem(value) {
  const idOk = (Number.isSafeInteger(value?.id) && value.id > 0) ||
    (typeof value?.id === 'string' && /^[1-9][0-9]*$/.test(value.id));
  return isRecord(value) &&
    hasOnlyKeys(value, ['repoKey', 'id', 'name', 'language', 'isPrivate', 'description']) &&
    typeof value.repoKey === 'string' && REPO_KEY_RE.test(value.repoKey) &&
    idOk &&
    isText(value.name, 160, 1) &&
    isText(value.language, 60) &&
    (value.isPrivate === null || typeof value.isPrivate === 'boolean') &&
    isText(value.description, 500);
}

function validReposIndex(value) {
  return isRecord(value) &&
    hasOnlyKeys(value, ['version', 'updatedAt', 'items']) &&
    [MEMORY_VERSION, REPOS_INDEX_VERSION].includes(value.version) &&
    isIso(value.updatedAt) &&
    Array.isArray(value.items) && value.items.length <= MAX_REPOS_INDEX &&
    value.items.every(validRepoIndexItem) &&
    unique(value.items.map((item) => item.repoKey));
}

function validJob(value) {
  return isRecord(value) &&
    hasOnlyKeys(value, [
      'id', 'fingerprint', 'repoKey', 'repoName', 'category', 'priority', 'delta',
      'title', 'rationale', 'assignedProviderId', 'assignedProviderName', 'status',
      'brief', 'feedback', 'createdAt', 'updatedAt',
      'origin', 'gateLevel', 'partRef', 'generatedBy',
    ]) &&
    isText(value.id, 100, 1) &&
    isText(value.fingerprint, 256, 1) &&
    REPO_KEY_RE.test(value.repoKey) &&
    isText(value.repoName, 160, 1) &&
    SCOPES.includes(value.category) &&
    PRIORITIES.includes(value.priority) &&
    (value.delta === 'new' || value.delta === 'recurring') &&
    isText(value.title, 200, 1) &&
    isText(value.rationale, 2000, 1) &&
    (value.assignedProviderId === null || isText(value.assignedProviderId, 128, 1)) &&
    (value.assignedProviderName === null || isText(value.assignedProviderName, 160, 1)) &&
    JOB_STATUSES.includes(value.status) &&
    validBrief(value.brief) &&
    (value.feedback === null || (isRecord(value.feedback) &&
      hasOnlyKeys(value.feedback, ['note', 'at']) && isText(value.feedback.note, 1000) && isIso(value.feedback.at))) &&
    (!Object.hasOwn(value, 'origin') || JOB_ORIGINS.includes(value.origin)) &&
    (!Object.hasOwn(value, 'gateLevel') || GATE_LEVELS.includes(value.gateLevel)) &&
    (!Object.hasOwn(value, 'partRef') || validPartRef(value.partRef)) &&
    (!Object.hasOwn(value, 'generatedBy') || value.generatedBy === null || validGeneratedBy(value.generatedBy)) &&
    isIso(value.createdAt) && isIso(value.updatedAt);
}

function validGeneratedBy(value) {
  return isRecord(value) &&
    hasOnlyKeys(value, ['mode', 'providerName', 'providerKind', 'traceId']) &&
    (value.mode === 'rule' || value.mode === 'ai' || value.mode === 'mcp') &&
    (value.providerName === null || isText(value.providerName, 160, 1)) &&
    (value.providerKind === null || value.providerKind === 'api' || value.providerKind === 'cli') &&
    (value.traceId === null || isText(value.traceId, 100, 1));
}

function normalizeJobDefaults(job) {
  if (!isRecord(job)) throw new Error('工单数据无效');
  return {
    ...job,
    origin: job.origin ?? 'patrol',
    gateLevel: job.gateLevel ?? 'standard',
    partRef: job.partRef ?? null,
    generatedBy: job.generatedBy ?? null,
  };
}

function validJobs(value) {
  return isRecord(value) && hasOnlyKeys(value, ['version', 'jobs']) &&
    value.version === MEMORY_VERSION &&
    Array.isArray(value.jobs) &&
    value.jobs.every(validJob) &&
    unique(value.jobs.map((job) => job.id));
}

const FILES = Object.freeze({
  policies: {
    file: 'patrol-policies.json',
    fallback: () => ({ version: MEMORY_VERSION, byRepo: {} }),
    valid: validPolicies,
  },
  baseline: {
    file: 'patrol-baseline.json',
    fallback: () => ({ version: MEMORY_VERSION, capturedAt: null, findingFingerprints: {}, openInboxIds: [] }),
    valid: validBaseline,
  },
  rules: {
    file: 'patrol-rules.json',
    fallback: () => ({ version: MEMORY_VERSION, rules: [] }),
    valid: validRules,
  },
  guardrails: {
    file: 'repo-guardrails.json',
    fallback: () => ({ version: MEMORY_VERSION, byRepo: {}, global: [] }),
    valid: validGuardrails,
  },
  jobs: {
    file: 'maintenance-jobs.json',
    fallback: () => ({ version: MEMORY_VERSION, jobs: [] }),
    valid: validJobs,
  },
  parts: {
    file: 'parts-catalog.json',
    fallback: () => ({ version: MEMORY_VERSION, items: [] }),
    valid: validPartsCatalog,
  },
  reposIndex: {
    file: 'repos-index.json',
    fallback: () => ({ version: REPOS_INDEX_VERSION, updatedAt: new Date(0).toISOString(), items: [] }),
    valid: validReposIndex,
  },
});

function memoryFilePath(userDataDir, accountId, kind) {
  const spec = FILES[kind];
  if (!spec) throw new Error('未知的工作台记忆类型');
  return path.join(accountMemoryDir(userDataDir, accountId), spec.file);
}

function withAccountMemoryWrite(userDataDir, accountId, mutate) {
  return withFileLock(path.join(accountMemoryDir(userDataDir, accountId), '.transaction'), mutate);
}
function serializedMemoryWriter(writer) {
  return (...args) => withAccountMemoryWrite(args[0], args[1], () => writer(...args));
}

function readMemoryFile(userDataDir, accountId, kind) {
  const spec = FILES[kind];
  if (!spec) throw new Error('未知的工作台记忆类型');
  return readJson(memoryFilePath(userDataDir, accountId, kind), spec.fallback, spec.valid);
}

function writeMemoryFile(userDataDir, accountId, kind, value) {
  const spec = FILES[kind];
  if (!spec) throw new Error('未知的工作台记忆类型');
  const file = memoryFilePath(userDataDir, accountId, kind);
  writeJson(file, value, spec.valid);
  return value;
}

function readAccountMemory(userDataDir, accountId) {
  return {
    policies: readMemoryFile(userDataDir, accountId, 'policies'),
    baseline: readMemoryFile(userDataDir, accountId, 'baseline'),
    rules: readMemoryFile(userDataDir, accountId, 'rules'),
    guardrails: readMemoryFile(userDataDir, accountId, 'guardrails'),
    jobs: readMemoryFile(userDataDir, accountId, 'jobs'),
    parts: readMemoryFile(userDataDir, accountId, 'parts'),
    reposIndex: readMemoryFile(userDataDir, accountId, 'reposIndex'),
  };
}

function writeReposIndex(userDataDir, accountId, repos) {
  const items = [];
  const seen = new Set();
  for (const raw of Array.isArray(repos) ? repos : []) {
    if (!isRecord(raw)) continue;
    const id = raw.id;
    const idOk = (Number.isSafeInteger(id) && id > 0) || (typeof id === 'string' && /^[1-9][0-9]*$/.test(id));
    if (!idOk) continue;
    const repoKey = `repo:${id}`;
    if (seen.has(repoKey)) continue;
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!name || name.length > 160) continue;
    const item = {
      repoKey,
      id,
      name,
      language: typeof raw.language === 'string' ? raw.language.trim().slice(0, 60) : '',
      isPrivate: raw.isPrivate === true || raw.private === true || raw.visibility === 'private' || raw.visibility === 'internal'
        ? true : raw.isPrivate === false || raw.private === false || raw.visibility === 'public' ? false : null,
      description: typeof raw.description === 'string' ? raw.description.trim().slice(0, 500) : '',
    };
    if (!validRepoIndexItem(item)) continue;
    seen.add(repoKey);
    items.push(item);
    if (items.length >= MAX_REPOS_INDEX) break;
  }
  const envelope = { version: REPOS_INDEX_VERSION, updatedAt: new Date().toISOString(), items };
  writeMemoryFile(userDataDir, accountId, 'reposIndex', envelope);
  return envelope;
}

function indexedRepoPrivacy(index, item) {
  // v1 indexed normalized repos as public by default; wait for a fresh rebuild.
  return index.version === REPOS_INDEX_VERSION ? item.isPrivate : null;
}

function projectMaintenanceJobs(list) {
  if (list.length <= MAX_JOBS) return list;
  const entries = list.map((job, index) => ({ job, index }));
  const drop = new Set();
  const terminal = entries
    .filter(({ job }) => ['accepted', 'rejected', 'dismissed'].includes(job.status))
    .sort((a, b) => Date.parse(a.job.updatedAt) - Date.parse(b.job.updatedAt) || a.index - b.index);
  for (const entry of terminal) {
    if (entries.length - drop.size <= MAX_JOBS) break;
    drop.add(entry.index);
  }
  if (entries.length - drop.size > MAX_JOBS) {
    const remaining = entries
      .filter(({ index }) => !drop.has(index))
      .sort((a, b) => Date.parse(a.job.createdAt) - Date.parse(b.job.createdAt) || a.index - b.index);
    for (const entry of remaining) {
      if (entries.length - drop.size <= MAX_JOBS) break;
      drop.add(entry.index);
    }
  }
  return list.filter((_, index) => !drop.has(index));
}

function publicJobProjection(jobs) {
  const jobCounts = { ready: 0, dispatched: 0, accepted: 0 };
  for (const job of jobs) {
    if (Object.hasOwn(jobCounts, job.status)) jobCounts[job.status]++;
  }
  return { jobs: projectMaintenanceJobs(jobs), jobCounts };
}

function publicWorkspaceSnapshot(memory) {
  return {
    policies: memory.policies.byRepo,
    rules: memory.rules.rules,
    guardrails: { global: memory.guardrails.global, byRepo: memory.guardrails.byRepo },
    ...publicJobProjection(memory.jobs.jobs),
    baselineCapturedAt: memory.baseline.capturedAt,
  };
}

function normalizePolicy(existing, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('维护契约修改无效');
  const allowed = ['enabled', 'scopes', 'cadenceDays', 'preferredProviderId', 'autonomyLevel', 'verifyCommands', 'notes', 'toggleScope', 'toggleEnabled', 'setScope'];
  if (Object.keys(patch).some((key) => !allowed.includes(key))) throw new Error('维护契约包含不支持的字段');
  const base = validPolicy(existing)
    ? existing
    : {
        enabled: false,
        scopes: ['deps', 'hygiene'],
        cadenceDays: 7,
        preferredProviderId: null,
        autonomyLevel: 'L0',
        verifyCommands: [],
        notes: '',
      };
  if (Object.hasOwn(patch, 'toggleScope')) {
    if (!SCOPES.includes(patch.toggleScope) || Object.hasOwn(patch, 'scopes')) throw new Error('维护范围切换参数无效');
    const scope = patch.toggleScope;
    patch = { ...patch, scopes: base.scopes.includes(scope) ? base.scopes.filter(value => value !== scope) : [...base.scopes, scope] };
  }
  if (Object.hasOwn(patch, 'setScope')) {
    const requested = patch.setScope;
    if (!isRecord(requested) || Object.keys(requested).length !== 2 || !SCOPES.includes(requested.scope) ||
        typeof requested.enabled !== 'boolean' || Object.hasOwn(patch, 'scopes') || Object.hasOwn(patch, 'toggleScope')) {
      throw new Error('维护范围设置参数无效');
    }
    const { scope, enabled } = requested;
    patch = { ...patch, scopes: enabled
      ? (base.scopes.includes(scope) ? [...base.scopes] : [...base.scopes, scope])
      : base.scopes.filter(value => value !== scope) };
  }
  if (Object.hasOwn(patch, 'toggleEnabled')) {
    if (patch.toggleEnabled !== true || Object.hasOwn(patch, 'enabled')) throw new Error('托管开关切换参数无效');
    patch = { ...patch, enabled: !base.enabled };
  }
  const next = { ...base, autonomyLevel: 'L0' };
  if (Object.hasOwn(patch, 'enabled')) {
    if (typeof patch.enabled !== 'boolean') throw new Error('维护开关必须为布尔值');
    next.enabled = patch.enabled;
  }
  if (Object.hasOwn(patch, 'scopes')) {
    if (!Array.isArray(patch.scopes) || !patch.scopes.every((scope) => SCOPES.includes(scope)) ||
        !unique(patch.scopes)) {
      throw new Error('维护范围仅支持 deps、bugfix、feature、hygiene');
    }
    next.scopes = [...patch.scopes];
  }
  if (Object.hasOwn(patch, 'cadenceDays')) {
    if (!CADENCES.includes(patch.cadenceDays)) throw new Error('维护周期仅支持 0、7、14、30 天');
    next.cadenceDays = patch.cadenceDays;
  }
  if (Object.hasOwn(patch, 'preferredProviderId')) {
    if (patch.preferredProviderId !== null && !isText(patch.preferredProviderId, 128, 1)) {
      throw new Error('默认指派 Agent 无效');
    }
    next.preferredProviderId = patch.preferredProviderId;
  }
  if (Object.hasOwn(patch, 'verifyCommands')) {
    if (!Array.isArray(patch.verifyCommands) || patch.verifyCommands.length > 6) {
      throw new Error('验收命令最多 6 条');
    }
    const cleaned = patch.verifyCommands.map((command) => String(command || '').trim()).filter(Boolean);
    if (cleaned.some((command) => command.length > 160)) throw new Error('单条验收命令不能超过 160 字');
    next.verifyCommands = cleaned;
  }
  if (Object.hasOwn(patch, 'notes')) {
    if (!isText(patch.notes, 2000)) throw new Error('维护备注不能超过 2000 字');
    next.notes = patch.notes;
  }
  if (!validPolicy(next)) throw new Error('维护契约字段无效');
  return next;
}

function isValidRepoKey(repoKey) {
  return typeof repoKey === 'string' && REPO_KEY_RE.test(repoKey);
}

function isValidGuardrailKey(key) {
  return key === 'global' || isValidRepoKey(key);
}

function savePatrolPolicy(userDataDir, accountId, repoKey, patch) {
  if (!isValidRepoKey(repoKey)) throw new Error('无效的仓库 ID，无法保存维护契约');
  const envelope = readMemoryFile(userDataDir, accountId, 'policies');
  const nextPolicy = normalizePolicy(envelope.byRepo[repoKey], patch);
  const nextEnvelope = {
    version: MEMORY_VERSION,
    byRepo: { ...envelope.byRepo, [repoKey]: nextPolicy },
  };
  writeMemoryFile(userDataDir, accountId, 'policies', nextEnvelope);
  return nextEnvelope.byRepo;
}

function savePatrolRule(userDataDir, accountId, ruleInput) {
  if (!isRecord(ruleInput)) throw new Error('降噪规则无效');
  const envelope = readMemoryFile(userDataDir, accountId, 'rules');
  if (Object.hasOwn(ruleInput, 'deleteId')) {
    const deleteId = ruleInput.deleteId;
    if (!isText(deleteId, 100, 1)) throw new Error('待恢复的降噪规则 ID 无效');
    const nextRules = envelope.rules.filter((rule) => rule.id !== deleteId);
    if (nextRules.length === envelope.rules.length) return envelope.rules;
    writeMemoryFile(userDataDir, accountId, 'rules', { version: MEMORY_VERSION, rules: nextRules });
    return nextRules;
  }
  const repoKey = ruleInput.repoKey === '*' ? '*' : ruleInput.repoKey;
  if (repoKey !== '*' && !isValidRepoKey(repoKey)) throw new Error('降噪规则仓库范围无效');
  const category = ruleInput.category === '*' ? '*' : ruleInput.category;
  if (category !== '*' && !SCOPES.includes(category)) throw new Error('降噪规则类别无效');
  const fingerprint = isText(ruleInput.fingerprint, 256, 1) ? ruleInput.fingerprint.trim() : '';
  if (!fingerprint) throw new Error('降噪规则指纹不能为空');
  if (ruleInput.action !== 'ignore' && ruleInput.action !== 'snooze') throw new Error('降噪动作无效');
  const reason = ruleInput.reason == null ? '' : ruleInput.reason;
  if (!isText(reason, 500)) throw new Error('降噪原因不能超过 500 字');
  let until = null;
  if (ruleInput.action === 'snooze') {
    if (ruleInput.until == null) {
      until = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    } else {
      if (!isIso(ruleInput.until)) throw new Error('暂缓截止时间无效');
      until = new Date(ruleInput.until).toISOString();
    }
  }
  const sameScope = (rule) =>
    rule.repoKey === repoKey && rule.category === category && rule.fingerprint === fingerprint;
  const existing = typeof ruleInput.id === 'string' ? envelope.rules.find((rule) => rule.id === ruleInput.id) : null;
  const duplicate = envelope.rules.find((rule) => sameScope(rule) && (!existing || rule.id !== existing.id));
  const target = existing || duplicate || null;
  const id = target ? target.id :
    isText(ruleInput.id, 100, 1) && /^[A-Za-z0-9_.:-]+$/.test(ruleInput.id)
      ? ruleInput.id
      : `rule_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const nextRule = {
    id,
    repoKey,
    category,
    fingerprint,
    action: ruleInput.action,
    until,
    reason,
    createdAt: target ? target.createdAt : new Date().toISOString(),
  };
  if (!validRule(nextRule)) throw new Error('降噪规则字段无效');
  const nextRules = target
    ? envelope.rules
        .filter((rule) => rule.id === id || !sameScope(rule))
        .map((rule) => (rule.id === id ? nextRule : rule))
    : [...envelope.rules, nextRule];
  if (nextRules.length > 500) throw new Error('降噪规则数量已达上限');
  writeMemoryFile(userDataDir, accountId, 'rules', { version: MEMORY_VERSION, rules: nextRules });
  return nextRules;
}

function saveRepoGuardrail(userDataDir, accountId, repoKey, guardrailInput) {
  if (!isValidGuardrailKey(repoKey)) throw new Error('红线作用范围无效');
  if (!isRecord(guardrailInput)) throw new Error('红线内容无效');
  const envelope = readMemoryFile(userDataDir, accountId, 'guardrails');
  const currentList = repoKey === 'global' ? envelope.global : (envelope.byRepo[repoKey] || []);
  const deleteId = guardrailInput.delete === true ? guardrailInput.id :
    (Object.hasOwn(guardrailInput, 'deleteId') ? guardrailInput.deleteId : undefined);
  let nextList;
  if (deleteId !== undefined) {
    if (!isText(deleteId, 100, 1)) throw new Error('待删除红线 ID 无效');
    nextList = currentList.filter((entry) => entry.id !== deleteId);
  } else if (typeof guardrailInput.id === 'string' && currentList.some((entry) => entry.id === guardrailInput.id)) {
    const existing = currentList.find((entry) => entry.id === guardrailInput.id);
    const rule = Object.hasOwn(guardrailInput, 'rule') ? String(guardrailInput.rule || '').trim() : existing.rule;
    if (!rule || rule.length > 500) throw new Error('红线内容不能为空且不超过 500 字');
    const active = Object.hasOwn(guardrailInput, 'active') ? guardrailInput.active : existing.active;
    if (typeof active !== 'boolean') throw new Error('红线启用状态无效');
    const updated = { ...existing, rule, active };
    if (!validGuardrailEntry(updated)) throw new Error('红线字段无效');
    nextList = currentList.map((entry) => (entry.id === existing.id ? updated : entry));
  } else {
    const rule = String(guardrailInput.rule || '').trim();
    if (!rule || rule.length > 500) throw new Error('红线内容不能为空且不超过 500 字');
    const active = Object.hasOwn(guardrailInput, 'active') ? guardrailInput.active : true;
    if (typeof active !== 'boolean') throw new Error('红线启用状态无效');
    const source = isText(guardrailInput.source, 64, 1) ? guardrailInput.source : 'manual';
    const id = isText(guardrailInput.id, 100, 1) && /^[A-Za-z0-9_.:-]+$/.test(guardrailInput.id)
      ? guardrailInput.id
      : `gr_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    if (currentList.some((entry) => entry.id === id)) throw new Error('红线 ID 已存在');
    const entry = { id, rule, source, active, createdAt: new Date().toISOString() };
    if (!validGuardrailEntry(entry)) throw new Error('红线字段无效');
    nextList = [...currentList, entry];
  }
  if (nextList.length > 100) throw new Error('红线数量已达上限');
  const byRepo = { ...envelope.byRepo };
  if (repoKey === 'global') {
    const nextEnvelope = { version: MEMORY_VERSION, byRepo, global: nextList };
    writeMemoryFile(userDataDir, accountId, 'guardrails', nextEnvelope);
    return { global: nextList, byRepo };
  }
  if (nextList.length) byRepo[repoKey] = nextList;
  else delete byRepo[repoKey];
  writeMemoryFile(userDataDir, accountId, 'guardrails', { version: MEMORY_VERSION, byRepo, global: envelope.global });
  return { global: envelope.global, byRepo };
}

function resolvePartNote(input, existing, appendNote) {
  if (!Object.hasOwn(input, 'note')) return { note: existing, noteStatus: 'not_provided' };
  if (typeof input.note !== 'string') throw new Error('配件备注无效');
  if (!appendNote) {
    if (input.note.length > MAX_PART_NOTE_LENGTH) throw new Error('配件备注无效');
    return { note: input.note, noteStatus: input.note === existing ? 'unchanged' : 'replaced' };
  }
  const added = input.note.trim();
  // Match only whole lines (or a contiguous group). Like the textarea,
  // recognize LF, CRLF and legacy bare CR without rewriting old bytes.
  const lines = value => value.replace(/\r\n?/g, '\n');
  if (!added || ('\n' + lines(existing) + '\n').includes('\n' + lines(added) + '\n')) {
    return { note: existing, noteStatus: 'unchanged' };
  }
  const separator = existing && !/[\r\n]$/.test(existing) ? '\n' : '';
  const note = existing + separator + added;
  if (note.length > MAX_PART_NOTE_LENGTH) {
    throw new Error(`配件备注超过 ${MAX_PART_NOTE_LENGTH} 字符上限，本次未追加；原备注保留。`);
  }
  return { note, noteStatus: 'appended' };
}

const CATALOG_EDITOR_FIELDS = ['stance', 'tags', 'note'];
const CATALOG_EDITOR_LABELS = { stance: '定位', tags: '标签', note: '备注' };

function checkPartEditSnapshot(input, existing, appendNote) {
  const fromEditor = Object.hasOwn(input, 'expectedFields');
  const legacyNote = Object.hasOwn(input, 'expectedNote');
  if (!fromEditor && !legacyNote) return;
  const expected = fromEditor ? input.expectedFields : { note: input.expectedNote };
  if (appendNote || (fromEditor && legacyNote) || !isRecord(expected)) {
    throw new Error('配件编辑起点无效，请重新打开编辑');
  }
  const fields = CATALOG_EDITOR_FIELDS.filter(field => Object.hasOwn(expected, field));
  const matchingEdits = hasOnlyKeys(expected, CATALOG_EDITOR_FIELDS) && fields.length > 0 &&
    fields.every(field => Object.hasOwn(input, field)) &&
    (!fromEditor || hasOnlyKeys(input, ['fullName', 'expectedFields', ...fields]));
  if (!matchingEdits ||
      (Object.hasOwn(expected, 'stance') && !PART_STANCES.includes(expected.stance)) ||
      (Object.hasOwn(expected, 'tags') && !isStringArray(expected.tags, 8, 32, 1)) ||
      (Object.hasOwn(expected, 'note') && !isText(expected.note, MAX_PART_NOTE_LENGTH))) {
    throw new Error('配件编辑字段与起点不一致，请重新打开编辑');
  }
  const changed = fields.filter(field => {
    if (!existing) return true;
    const snapshot = expected[field];
    const current = existing[field];
    return field === 'tags'
      ? snapshot.length !== current.length || snapshot.some((value, index) => value !== current[index])
      : snapshot !== current;
  });
  if (!changed.length) return;
  const labels = changed.map(field => CATALOG_EDITOR_LABELS[field]).join('、');
  throw Object.assign(new Error(`配件${labels}已被其他操作更新，本次未保存，草稿仍保留。请核对最新记录后重新打开编辑。`), {
    code: changed.length === 1 && changed[0] === 'note' ? 'PART_NOTE_CONFLICT' : 'PART_CATALOG_CONFLICT',
  });
}

function updatePartCatalogItem(userDataDir, accountId, input,
  { now = () => new Date(), appendNote = false, reportNoop = false } = {}) {
  if (!isRecord(input)) throw new Error('配件库条目无效');
  const envelope = readMemoryFile(userDataDir, accountId, 'parts');
  if (Object.hasOwn(input, 'deleteFullName')) {
    if (Object.hasOwn(input, 'expectedFields') || Object.hasOwn(input, 'expectedNote')) {
      throw new Error('删除配件不能同时提交编辑草稿');
    }
    const fullName = typeof input.deleteFullName === 'string' ? input.deleteFullName.trim() : '';
    if (!isValidFullName(fullName)) throw new Error('配件仓库名无效');
    const lower = fullName.toLowerCase();
    const nextItems = envelope.items.filter((item) => item.fullName.toLowerCase() !== lower);
    if (nextItems.length !== envelope.items.length) {
      writeMemoryFile(userDataDir, accountId, 'parts', { version: MEMORY_VERSION, items: nextItems });
    }
    return { items: nextItems, item: null, saved: nextItems.length !== envelope.items.length, noteStatus: 'not_provided' };
  }

  const fullName = typeof input.fullName === 'string' ? input.fullName.trim() : '';
  if (!isValidFullName(fullName)) throw new Error('配件仓库名无效');
  const existingIndex = envelope.items.findIndex((item) => item.fullName.toLowerCase() === fullName.toLowerCase());
  const existing = existingIndex >= 0 ? envelope.items[existingIndex] : null;
  // Re-read and compare the edited fields while the account writer is held.
  // Unchanged fields are not in this patch and keep their current disk values.
  checkPartEditSnapshot(input, existing, appendNote);
  const nowValue = typeof now === 'function' ? now() : now;
  const nowDate = nowValue instanceof Date ? nowValue : new Date(nowValue);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('配件库时间戳无效');
  const nowIso = nowDate.toISOString();

  const url = Object.hasOwn(input, 'url') ? input.url : existing?.url;
  if (!isValidPartUrl(url)) throw new Error('配件仓库链接必须为 https://github.com/...');
  const readText = (key, max, fallback, label) => {
    if (!Object.hasOwn(input, key)) return fallback;
    if (!isText(input[key], max)) throw new Error(`${label}无效`);
    return input[key];
  };
  const description = readText('description', 500, existing?.description ?? '', '配件描述');
  const language = readText('language', 60, existing?.language ?? '', '配件语言');
  const licenseName = readText('licenseName', 120, existing?.licenseName ?? '', '配件许可');
  const safeLicense = Object.hasOwn(input, 'safeLicense') ? input.safeLicense : (existing?.safeLicense ?? false);
  if (typeof safeLicense !== 'boolean') throw new Error('配件许可安全标记无效');
  const stance = Object.hasOwn(input, 'stance') ? input.stance : (existing?.stance ?? 'watch');
  if (!PART_STANCES.includes(stance)) throw new Error('配件定位无效，仅支持 preferred、watch、avoid');
  const { note, noteStatus } = resolvePartNote(input, existing?.note ?? '', appendNote);

  const previousTags = existing?.tags ?? [];
  const rawTags = Object.hasOwn(input, 'tags') ? input.tags : previousTags;
  if (!Array.isArray(rawTags)) throw new Error('配件标签无效');
  const tags = [];
  const tagSeen = new Set();
  for (const raw of rawTags) {
    if (typeof raw !== 'string') throw new Error('配件标签无效');
    // Keep retained legacy values byte-for-byte; only newly entered tags are trimmed.
    const tag = previousTags.includes(raw) ? raw : raw.trim();
    if (!tag || tag.length > 32) throw new Error('配件标签需为 1~32 字');
    const key = tag.toLowerCase();
    if (!tagSeen.has(key)) {
      tagSeen.add(key);
      tags.push(tag);
    }
  }
  if (tags.length > 8) throw new Error('配件标签最多 8 个');

  if (Object.hasOwn(input, 'adoptedInRepos') && !Array.isArray(input.adoptedInRepos)) {
    throw new Error('已采用仓库列表无效');
  }
  const rawRepos = [
    ...(existing?.adoptedInRepos ?? []),
    ...(Object.hasOwn(input, 'adoptedInRepos') ? input.adoptedInRepos : []),
  ];
  const removeRepos = new Set();
  if (Object.hasOwn(input, 'removeAdoptedRepos')) {
    if (!Array.isArray(input.removeAdoptedRepos) || input.removeAdoptedRepos.length > 50) {
      throw new Error('待移除的已采用仓库列表无效');
    }
    for (const repoKey of input.removeAdoptedRepos) {
      if (typeof repoKey !== 'string' || !REPO_KEY_RE.test(repoKey)) throw new Error('待移除的已采用仓库 ID 无效');
      removeRepos.add(repoKey);
    }
  }
  const adoptedInRepos = [];
  for (const repoKey of rawRepos) {
    if (typeof repoKey !== 'string' || !REPO_KEY_RE.test(repoKey)) throw new Error('已采用仓库 ID 无效');
    if (removeRepos.has(repoKey)) continue;
    if (!adoptedInRepos.includes(repoKey)) adoptedInRepos.push(repoKey);
  }
  if (adoptedInRepos.length > 50) throw new Error('已采用仓库最多 50 个');

  const nextEntry = {
    fullName: existing ? existing.fullName : fullName,
    url,
    description,
    language,
    licenseName,
    safeLicense,
    stance,
    tags,
    note,
    adoptedInRepos,
    createdAt: existing ? existing.createdAt : nowIso,
    updatedAt: nowIso,
  };
  if (!validPartEntry(nextEntry)) throw new Error('配件库字段无效');
  if (reportNoop && existing && Object.entries(nextEntry).every(([key, value]) =>
    key === 'updatedAt' || (Array.isArray(value)
      ? value.length === existing[key].length && value.every((item, index) => item === existing[key][index])
      : value === existing[key]))) {
    return { items: envelope.items, item: existing, saved: false, noteStatus };
  }
  if (!existing && envelope.items.length >= MAX_PARTS) {
    throw new Error('个人配件库已达 300 条上限，请先删除不需要的条目');
  }
  const nextItems = existing
    ? envelope.items.map((item, index) => (index === existingIndex ? nextEntry : item))
    : [...envelope.items, nextEntry];
  writeMemoryFile(userDataDir, accountId, 'parts', { version: MEMORY_VERSION, items: nextItems });
  return { items: nextItems, item: nextEntry, saved: true, noteStatus };
}

// Both desktop replacement and MCP append read, merge and return the stored
// row under the same account transaction, not a caller's earlier snapshot.
const changePartCatalogItem = serializedMemoryWriter(updatePartCatalogItem);
function savePartCatalogItem(userDataDir, accountId, input, options) {
  return changePartCatalogItem(userDataDir, accountId, input, options).items;
}
function savePartCatalogItemWithResult(userDataDir, accountId, input, { appendNote = false } = {}) {
  return changePartCatalogItem(userDataDir, accountId, input, { appendNote, reportNoop: true });
}

module.exports = {
  withAccountMemoryWrite,
  ACCOUNT_MEMORY_ROOT,
  MEMORY_VERSION,
  REPO_KEY_RE,
  SCOPES,
  CADENCES,
  PRIORITIES,
  JOB_STATUSES,
  MAX_JOBS,
  MAX_BASELINE_FINGERPRINTS,
  MAX_PARTS,
  MAX_REPOS_INDEX,
  PART_STANCES,
  FULL_NAME_RE,
  JOB_ORIGINS,
  GATE_LEVELS,
  FILES,
  accountMemoryDir,
  memoryFilePath,
  readMemoryFile,
  writeMemoryFile,
  readAccountMemory,
  writeReposIndex,
  indexedRepoPrivacy,
  publicWorkspaceSnapshot,
  publicJobProjection,
  projectMaintenanceJobs,
  normalizePolicy,
  savePatrolPolicy,
  savePatrolRule,
  saveRepoGuardrail,
  savePartCatalogItem,
  savePartCatalogItemWithResult,
  normalizeAccountId,
  isValidRepoKey,
  isValidGuardrailKey,
  isValidFullName,
  isValidPartUrl,
  validPolicy,
  validPolicies,
  validBaseline,
  validRule,
  validRules,
  validGuardrailEntry,
  validGuardrails,
  validPartRef,
  validPartEntry,
  validPartsCatalog,
  validRepoIndexItem,
  validReposIndex,
  validGeneratedBy,
  validJob,
  validJobs,
  normalizeJobDefaults,
  StorageReadError,
};

module.exports.writeMemoryFile = serializedMemoryWriter(writeMemoryFile);

module.exports.savePatrolPolicy = serializedMemoryWriter(savePatrolPolicy);

module.exports.savePatrolRule = serializedMemoryWriter(savePatrolRule);

module.exports.saveRepoGuardrail = serializedMemoryWriter(saveRepoGuardrail);

module.exports.writeReposIndex = serializedMemoryWriter(writeReposIndex);
