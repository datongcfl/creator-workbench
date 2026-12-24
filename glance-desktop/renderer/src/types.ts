export type ViewMode = 'overview' | 'split' | 'github';

export type LeftSection = 'repos' | 'inbox' | 'patrol' | 'parts' | 'models';

export type ThemeSlug = 'neutral' | 'stone' | 'chocolate' | 'gothic' | 'matcha';

export type ColorMode = 'dark' | 'light';

export type FontPreset = 'sans' | 'wenkai' | 'serif' | 'mono';

export type FontScale = 'sm' | 'md' | 'lg';

export type ListLayout = 'card' | 'compact';

export type Density = 'compact' | 'default' | 'comfortable';

export type SurfaceStyle = 'card' | 'flat';

export type SortBy = 'updated' | 'stars' | 'noted' | 'name';

export type OverviewCols = 2 | 3;

export type FilterTab = 'all' | 'public' | 'private' | 'stars' | 'activity';

export type RepoStatus = 'active' | 'maintaining' | 'shipped' | 'archived';

export interface UiPrefs {
  themeSlug: ThemeSlug;
  colorMode: ColorMode;
  fontPreset: FontPreset;
  fontScale: FontScale;
  listLayout: ListLayout;
  density: Density;
  surfaceStyle: SurfaceStyle;
  sortBy: SortBy;
  overviewCols: OverviewCols;
}

export interface SummaryData {
  owner: string;
  totalRepos: number | null;
  publicCount: number | null;
  privateCount: number | null;
  recentStarsCount: number | null;
  starsTruncated?: boolean;
  latestUpdate: string;
}

export interface RepoItem {
  id: string;
  name: string;
  description: string;
  isPrivate: boolean;
  visibilityLabel: string;
  language: string;
  stars: number;
  starsText: string;
  updatedText: string;
  updatedDate: string;
  url: string;
}

export interface StarItem {
  id: string;
  stars?: number;
  fullName: string;
  description: string;
  language: string;
  starsText: string;
  url: string;
}

export interface ActivityEvent {
  repo: string;
  action: string;
  timeText: string;
  url: string;
}

export interface RepoLocalMeta {
  note?: string;
  status?: RepoStatus;
  localPath?: string;
  pinned?: boolean;
}

export type RepoMetaMap = Record<string, RepoLocalMeta>;
export type RepoMetaPatch = { [K in keyof RepoLocalMeta]?: RepoLocalMeta[K] | null };
export type RepoMetaPhase = 'idle' | 'loading' | 'ready' | 'failed';
export type LegacyRepoClaim = { legacyKey: string; repoKey: string };
export type LegacyRepoPreview = {
  owner: string;
  revision: string;
  candidates: Array<LegacyRepoClaim & { repoName: string; fields: RepoLocalMeta }>;
  skipped: Array<{ legacyKey: string; reason: 'invalid' | 'unmatched' | 'ambiguous' | 'conflict' }>;
};

export interface WorkbenchState extends UiPrefs {
  accountId?: string | null;
  accessEpoch?: number;
  mode: ViewMode;
  splitWidth: number;
  owner: string;
  accountNotice?: FirstRunNotice | null;
  prefsReadError?: string | null;
  backgroundError?: string | null;
  githubHome: string;
  rightHost?: 'github' | 'panel';
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

export interface InboxItem {
  id: string;
  kind: 'pr' | 'issue';
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string;
  createdAt: string;
  updatedAt: string;
  updatedText: string;
  commentsCount: number;
  headRefOid?: string;
}

export interface InboxDetail {
  kind: 'pr' | 'issue';
  repo: string;
  number: number;
  title: string;
  body: string;
  state: string;
  mergeable: string | null;
  additions: number;
  deletions: number;
  changedFiles: number;
  files: Array<{ path: string; additions: number; deletions: number }>;
  comments: Array<{ author: string; body: string; createdAt: string }>;
  labels: string[];
  headRefName: string;
  headRefOid?: string;
  baseRefName: string;
  author: string;
  updatedAt: string;
  url: string;
  readmeSnippet: string;
  warnings?: string[];
}

export interface ReviewCard {
  mode: 'rule' | 'ai';
  providerId?: string | null;
  providerName?: string | null;
  providerKind?: 'cli' | 'api' | null;
  durationMs?: number;
  traceId?: string | null;
  aiRawReply?: string | null;
  verdict: 'approve' | 'changes' | 'reject';
  summary: string;
  risks: string[];
  suggestion: string;
  draftReply: string;
  aiError?: string;
}

export interface PatrolFinding {
  id: string;
  priority: 'P0' | 'P1' | 'P2';
  repo: string;
  repoUrl: string;
  targetUrl: string;
  title: string;
  reason: string;
  suggestion: string;
}

export interface PatrolReport {
  batchId?: string;
  checkedAt: string;
  stale?: boolean;
  staleError?: string | null;
  truncated?: boolean;
  sourceTruncated?: boolean;
  findingsTruncated?: boolean;
  truncationWarning?: string | null;
  totalRepos: number;
  openPrs: number;
  openIssues: number;
  urgentCount: number;
  findings: PatrolFinding[];
  totalFindingsCount?: number;
  returnedFindingsCount?: number;
  aiSummary?: string | null;
  providerName?: string;
  aiError?: string;
}

export type PatrolScope = 'deps' | 'bugfix' | 'feature' | 'hygiene';
export type PatrolCadenceDays = 0 | 7 | 14 | 30;
export type PatrolRuleAction = 'ignore' | 'snooze';
export type MaintenanceJobStatus = 'ready' | 'dispatched' | 'accepted' | 'rejected' | 'dismissed';

export interface PatrolPolicy {
  enabled: boolean;
  scopes: PatrolScope[];
  cadenceDays: PatrolCadenceDays;
  preferredProviderId: string | null;
  autonomyLevel: 'L0';
  verifyCommands: string[];
  notes: string;
}

export type PatrolPoliciesMap = Record<string, PatrolPolicy>;
export type PatrolPolicyPatch = Partial<PatrolPolicy> & { toggleScope?: PatrolScope; toggleEnabled?: true; setScope?: { scope: PatrolScope; enabled: boolean } };

export interface PatrolRule {
  id: string;
  repoKey: string;
  category: PatrolScope | '*';
  fingerprint: string;
  action: PatrolRuleAction;
  until: string | null;
  reason: string;
  createdAt: string;
}

export interface RepoGuardrailEntry {
  id: string;
  rule: string;
  source: string;
  active: boolean;
  createdAt: string;
}

export interface GuardrailMap {
  global: RepoGuardrailEntry[];
  byRepo: Record<string, RepoGuardrailEntry[]>;
}

export interface MaintenanceJobBrief {
  contextSummary: string;
  proposedSteps: string[];
  guardrailsApplied: string[];
  verifyCommands: string[];
  handoffPrompt: string;
}

export interface MaintenanceJobFeedback {
  note: string;
  at: string;
}

export type JobOrigin = 'patrol' | 'parts' | 'manual';
export type GateLevel = 'light' | 'standard' | 'strict';
export type PartStance = 'preferred' | 'watch' | 'avoid';

export interface PartRef {
  fullName: string;
  url: string;
  licenseName: string;
  stance: PartStance | null;
}

export interface PartCatalogEntry {
  fullName: string;
  url: string;
  description: string;
  language: string;
  licenseName: string;
  safeLicense: boolean;
  stance: PartStance;
  tags: string[];
  note: string;
  adoptedInRepos: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PartCatalogInput {
  deleteFullName?: string;
  fullName?: string;
  url?: string;
  description?: string;
  language?: string;
  licenseName?: string;
  safeLicense?: boolean;
  stance?: PartStance;
  tags?: string[];
  note?: string;
  expectedNote?: string;
  expectedFields?: Partial<Pick<PartCatalogEntry, 'stance' | 'note' | 'tags'>>;
  adoptedInRepos?: string[];
}

export interface JobGeneratedBy {
  mode: 'rule' | 'ai' | 'mcp';
  providerName: string | null;
  providerKind: 'api' | 'cli' | null;
  traceId: string | null;
}

export interface MaintenanceJob {
  id: string;
  fingerprint: string;
  repoKey: string;
  repoName: string;
  category: PatrolScope;
  priority: 'P0' | 'P1' | 'P2';
  delta: 'new' | 'recurring';
  title: string;
  rationale: string;
  assignedProviderId: string | null;
  assignedProviderName: string | null;
  status: MaintenanceJobStatus;
  brief: MaintenanceJobBrief;
  feedback: MaintenanceJobFeedback | null;
  createdAt: string;
  updatedAt: string;
  origin?: JobOrigin;
  gateLevel?: GateLevel;
  partRef?: PartRef | null;
  generatedBy?: JobGeneratedBy | null;
}

export type PatrolJobCounts = { ready: number; dispatched: number; accepted: number };

export interface PatrolWorkspace {
  policies: PatrolPoliciesMap;
  rules: PatrolRule[];
  guardrails: GuardrailMap;
  jobs: MaintenanceJob[];
  jobCounts?: PatrolJobCounts;
  baselineCapturedAt: string | null;
}

export interface PatrolDeltaSummary {
  newCount: number;
  recurringCount: number;
  suppressedCount: number;
  candidateCount: number;
  managedRepoCount: number;
  unknownDependencyRepoCount?: number;
  archivedSkippedCount: number;
  baselineUpdated: boolean;
  baselineCapturedAt: string | null;
}

export interface GeneratePatrolJobsResult {
  generatedAt?: string | null;
  snapshot?: DashboardDataResponse;
  report: PatrolReport;
  deltaSummary: PatrolDeltaSummary;
  jobs: MaintenanceJob[];
  jobCounts?: PatrolJobCounts;
  aiUsed: boolean;
  providerId?: string | null;
  providerName: string | null;
  providerKind?: 'cli' | 'api' | null;
  aiSummary?: string | null;
  aiRawReply?: string | null;
  durationMs?: number;
  traceId?: string | null;
  aiError: string | null;
}

export interface PartCandidate {
  fullName: string;
  description: string;
  language: string;
  stars: number;
  starsText: string;
  updatedText: string;
  activeRecently: boolean;
  licenseName: string;
  safeLicense: boolean;
  alreadyStarred: boolean | null;
  starState?: 'starred' | 'not-starred' | 'unknown';
  url: string;
  difficulty: '低' | '中' | '高';
  fitReason: string;
  alreadyInDeps?: boolean;
  catalogEntry?: {
    fullName: string;
    stance: PartStance;
    note: string;
    tags: string[];
    adoptedInRepos: string[];
  } | null;
  fitScore?: number;
  caution?: string | null;
}

export interface PartsHuntResult extends SourceMeta {
  ruleBaseline?: PartsHuntResult;
  scope: { query: string; repoKey: string | null };
  mode: 'rule' | 'ai';
  providerId?: string | null;
  providerName?: string | null;
  providerKind?: 'cli' | 'api' | null;
  aiSummary?: string | null;
  aiRawReply?: string | null;
  durationMs?: number;
  traceId?: string | null;
  aiError?: string | null;
  effectiveQuery: string;
  localContextSummary?: string | null;
  localScanError?: string;
  truncated?: boolean;
  truncationWarning?: string | null;
  evaluatedCount?: number;
  items: PartCandidate[];
}

export interface ProviderPreset {
  label: string;
  baseUrl: string;
  model: string;
}

export interface ModelProviderPublic {
  id: string;
  kind: 'api' | 'cli';
  name: string;
  preset: string;
  baseUrl: string;
  model: string;
  command: string;
  args: string[];
  hasKey: boolean;
  apiKeyMasked: string;
}

export interface LocalCliCandidate {
  preset: string;
  name: string;
  command: string;
  args: string[];
  model: string;
  desc: string;
  resolvedPath: string;
}

export interface McpCandidate {
  id: string;
  name: string;
  command: string;
  args: string[];
  desc: string;
  resolvedPath: string;
}

export interface McpServerConfig {
  id: string;
  name: string;
  command: string;
  args: string[];
}

export interface McpProbeResult {
  ok: boolean;
  latencyMs: number;
  toolCount: number;
  tools: Array<{ name: string; description: string }>;
  diagnosticsOk?: boolean;
  error?: string | null;
}

export interface OutboundMcpInfo {
  scriptPath: string;
  userDataDir: string;
  configSnippet: string;
}

export type RepoVersionStatus = 'synced' | 'ahead' | 'behind' | 'unknown';

export interface BuildInfo {
  version: string;
  commit: string;
  commitFull: string;
  branch: string;
  dirty: boolean;
  builtAt: string;
  repoSlug: string;
}

export interface RepoVersionCheck extends BuildInfo {
  status: RepoVersionStatus;
  remoteBranch: string;
  aheadBy: number | null;
  behindBy: number | null;
  compareUrl: string | null;
  checkedAt: string;
  error: string | null;
}

export interface AiTraceSummary {
  scanBatchId?: string;
  scanCheckedAt?: string;
  id: string;
  taskType: 'patrol_plan' | 'patrol_summary' | 'parts_search_terms' | 'parts_eval' | 'inbox_review' | 'model_test';
  taskLabel: string;
  accountId: string | null;
  repoKey: string | null;
  repoName: string;
  providerId: string | null;
  providerName: string | null;
  providerKind: 'api' | 'cli' | null;
  providerTarget: string;
  status: 'ok' | 'fallback' | 'error' | 'aborted';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  parsedSummary: string;
  error: string | null;
}

export interface AiTraceEntry extends AiTraceSummary {
  systemPromptPreview: string;
  inputSummary: string;
  rawOutput: string;
  stderrPreview: string;
}

export interface AiTraceListResult {
  items: AiTraceSummary[];
  parseErrorCount: number;
}

export interface AiActiveRun {
  id: string;
  status?: 'running' | 'cancelling';
  taskType: string;
  taskLabel: string;
  stepLabel: string;
  providerId: string | null;
  providerName: string | null;
  providerKind: 'api' | 'cli' | null;
  accountId: string | null;
  repoKey: string | null;
  repoName: string;
  startedAt: string;
}

export interface AiActivityPayload {
  activeRun: AiActiveRun | null;
  activeRuns?: AiActiveRun[];
  latestTrace: AiTraceSummary | null;
}

export interface McpConfigPublic {
  servers: McpServerConfig[];
  readError?: string | null;
  detectedCandidates: McpCandidate[];
  outbound: {
    scriptPath: string;
    configSnippet: string;
  };
}

export interface ModelConfigPublic {
  accessRevision?: number;
  cliAccountId?: string | null;
  cliOwner?: string | null;
  mcpAuthorizationStatus?: 'pending' | 'off' | 'authorized' | 'unavailable' | 'stopped';
  activeId: string | null;
  dailyLimit: number;
  autoPatrolHours: number;
  mcpLocalActionsEnabled?: boolean;
  callsToday: number;
  lastPatrolAt: string | null;
  storagePath: string;
  readError?: string | null;
  presets: Record<string, ProviderPreset>;
  providers: ModelProviderPublic[];
}

export interface ModelProviderInput {
  id?: string;
  kind?: 'api' | 'cli';
  name: string;
  preset: string;
  baseUrl?: string;
  model: string;
  apiKey?: string;
  command?: string;
  args?: string[] | string;
  setAsActive?: boolean;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  action: string;
  owner: string;
  repo: string;
  number: number | null;
  kind: 'pr' | 'issue' | null;
  headSha: string;
  gateRecordId: string;
  ok: boolean;
  blocked: boolean;
  url: string;
  detail: string;
  error: string | null;
}

export interface AuditLogResponse {
  notice?: string;
  items: AuditLogEntry[];
  totalCount: number;
  readError: string | null;
  logPath: string;
}

export interface SourceMeta {
  stale?: boolean; staleError?: string | null; fetchedAt?: string;
  partial?: boolean; partialError?: string | null; truncated?: boolean; truncationWarning?: string | null;
}
export type DashboardSourceStatus = 'loading' | 'complete' | 'partial' | 'stale' | 'failed';
export type DashboardSourceStates = Record<'repos' | 'stars' | 'activity', DashboardSourceStatus>;
export interface FirstRunNotice { code: string; title: string; message: string; command?: string; }
export interface InboxSnapshot extends SourceMeta {
  items: InboxItem[];
  totalCount: number;
  returnedCount: number;
  prCount: number;
  issueCount: number;
}

export interface DashboardDataResponse {
  batchSequence?: number;
  refreshFailed: boolean; refreshError: string | null;
  state: 'complete' | 'partial' | 'stale' | 'failed'; dataError: string | null;
  connectionNotice: FirstRunNotice | null;
  summary: (SummaryData & SourceMeta) | null;
  repos: ({ items: RepoItem[] } & SourceMeta) | null;
  stars: ({ items: StarItem[] } & SourceMeta) | null;
  activity: ({ featured: RepoItem[]; events: ActivityEvent[] } & SourceMeta) | null;
  inbox: InboxSnapshot | null;
  inboxError: string | null;
  patrol: PatrolReport | null;
  patrolError: string | null;
}

export interface WorkbenchAPI {
  loadDashboardData: (forceRefresh?: boolean, requestId?: number) => Promise<DashboardDataResponse>;
  onScheduledDashboard: (callback: (data: DashboardDataResponse) => void) => () => void;
  onDashboardRepos: (callback: (update: { requestId: number; data: { items: RepoItem[] } & SourceMeta }) => void) => () => void;
  setMode: (mode: ViewMode) => void;
  setRightHost: (host: 'github' | 'panel') => void;
  setSplitWidth: (width: number) => void;
  setTheme: (slug: ThemeSlug) => void;
  setColorMode: (mode: ColorMode) => void;
  updatePrefs: (patch: Partial<UiPrefs>) => void;
  resetUiPrefs: () => void;
  navBack: () => void;
  navForward: () => void;
  navReload: () => void;
  openGitHubUrl: (url: string) => void;
  openExternal: () => void;
  requestState: () => void;
  onState: (callback: (state: WorkbenchState) => void) => () => void;
  onFocusSearch: (callback: () => void) => () => void;
  onToggleAppearance: (callback: () => void) => () => void;
  onAiActivity: (callback: (payload: AiActivityPayload) => void) => () => void;
  getRepoMeta: () => Promise<RepoMetaMap>;
  previewLegacyRepoMeta: () => Promise<LegacyRepoPreview>;
  confirmLegacyRepoMeta: (revision: string, claim: LegacyRepoClaim) => Promise<RepoMetaMap>;
  showLocalDataFolder: () => Promise<string>;
  saveRepoMeta: (repoKey: string, meta: RepoMetaPatch) => Promise<RepoMetaMap>;
  pickFolder: (defaultPath?: string) => Promise<string | null>;
  openFolder: (folderPath: string) => Promise<string>;
  openInVSCode: (folderPath: string) => Promise<boolean>;
  getInbox: () => Promise<{
    prCount: number;
    issueCount: number;
    prTotalCount?: number;
    issueTotalCount?: number;
    returnedCount?: number;
    totalCount: number;
    truncated?: boolean;
    truncationWarning?: string | null;
    fetchedAt?: string;
    stale?: boolean;
    staleError?: string | null;
    items: InboxItem[];
  }>;
  getInboxDetail: (params: { repo: string; number: number; kind: 'pr' | 'issue' }) => Promise<InboxDetail>;
  reviewInboxItem: (params: {
    repo: string; number: number; kind: 'pr' | 'issue'; forceAi?: boolean; providerId?: string | null;
    rowVersion: Pick<InboxItem, 'title' | 'updatedAt' | 'headRefOid'>;
  }) => Promise<{ detail: InboxDetail; review: ReviewCard }>;
  runPatrol: (deep?: boolean, forceRefresh?: boolean, providerId?: string | null) => Promise<PatrolReport>;
  huntParts: (params: {
    query: string;
    repoContext?: { name?: string; language?: string; description?: string; repoKey?: string } | null;
    useAi?: boolean;
    repoKey?: string | null;
    providerId?: string | null;
    includeRuleBaseline?: boolean;
  }) => Promise<PartsHuntResult>;
  getPartsCatalog: () => Promise<PartCatalogEntry[]>;
  savePartCatalogItem: (input: PartCatalogInput) => Promise<PartCatalogEntry[]>;
  createPartJob: (params: {
    repoKey: string;
    part: { fullName: string; url: string; licenseName: string; stance: PartStance | null };
    goal?: string;
    gateLevel?: GateLevel;
  }) => Promise<{ job: MaintenanceJob; jobs: MaintenanceJob[]; jobCounts?: PatrolJobCounts; deduplicated: boolean }>;
  createWorkOrder: (params: {
    repoKey: string;
    category: PatrolScope;
    priority: 'P0' | 'P1' | 'P2';
    gateLevel?: GateLevel;
    title: string;
    rationale?: string;
    proposedSteps?: string[];
    preferredProviderId?: string | null;
  }) => Promise<{ job: MaintenanceJob; jobs: MaintenanceJob[]; jobCounts?: PatrolJobCounts; deduplicated: boolean }>;
  getModelConfig: () => Promise<ModelConfigPublic>;
  saveModelProvider: (provider: ModelProviderInput) => Promise<ModelConfigPublic>;
  deleteModelProvider: (id: string) => Promise<ModelConfigPublic>;
  setActiveModel: (id: string) => Promise<ModelConfigPublic>;
  testModelProvider: (id: string) => Promise<{
    ok: boolean;
    latencyMs: number;
    reply?: string;
    error?: string | null;
    providerId?: string | null;
    providerName?: string | null;
    providerKind?: 'api' | 'cli' | null;
    traceId?: string | null;
  }>;
  detectLocalClis: () => Promise<LocalCliCandidate[]>;
  updateAgentSettings: (patch: { dailyLimit?: number; autoPatrolHours?: number; mcpLocalActionsEnabled?: boolean }) => Promise<ModelConfigPublic>;
  cancelAiRun: (runId?: string) => Promise<{ cancelled: boolean; count: number }>;
  getPatrolWorkspace: () => Promise<PatrolWorkspace>;
  savePatrolPolicy: (repoKey: string, patch: PatrolPolicyPatch) => Promise<PatrolPoliciesMap>;
  savePatrolRule: (ruleInput: Partial<PatrolRule> & { deleteId?: string }) => Promise<PatrolRule[]>;
  saveRepoGuardrail: (repoKey: string, guardrailInput: { id?: string; rule?: string; active?: boolean; delete?: boolean; deleteId?: string; source?: string }) => Promise<GuardrailMap>;
  generatePatrolJobs: (params: { forceRefresh?: boolean; useAi?: boolean; repoKey?: string; providerId?: string | null; defaultProviderId?: string | null }) => Promise<GeneratePatrolJobsResult>;
  updateMaintenanceJob: (jobId: string, patch: { status: MaintenanceJobStatus; feedbackNote?: string; promoteToGuardrail?: boolean; markPartAvoid?: boolean }) => Promise<{ jobs: MaintenanceJob[]; jobCounts?: PatrolJobCounts; guardrails: GuardrailMap; partsCatalog: PartCatalogEntry[] }>;
  getAuditLog: (params?: { limit?: number; repo?: string }) => Promise<AuditLogResponse>;
  getAiTraces: (params?: { limit?: number; taskType?: string | null; status?: string | null }) => Promise<AiTraceListResult>;
  getAiTraceDetail: (id: string) => Promise<AiTraceEntry | null>;
  getOutboundMcpInfo: () => Promise<OutboundMcpInfo>;
  probeWorkbenchMcp: () => Promise<McpProbeResult>;
  getBuildInfo: () => Promise<BuildInfo>;
  checkRepoVersion: () => Promise<RepoVersionCheck>;
}

declare global {
  interface Window {
    workbenchAPI: WorkbenchAPI;
  }
}
