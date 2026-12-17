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
  totalRepos: number;
  publicCount: number;
  privateCount: number;
  recentStarsCount: number;
  latestUpdate: string;
}

export interface RepoItem {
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

export interface WorkbenchState extends UiPrefs {
  mode: ViewMode;
  splitWidth: number;
  owner: string;
  githubHome: string;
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
  baseRefName: string;
  author: string;
  updatedAt: string;
  url: string;
  readmeSnippet: string;
}

export interface ReviewCard {
  mode: 'rule' | 'ai';
  providerName?: string;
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
  checkedAt: string;
  totalRepos: number;
  openPrs: number;
  openIssues: number;
  urgentCount: number;
  findings: PatrolFinding[];
  aiSummary?: string | null;
  providerName?: string;
  aiError?: string;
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
  alreadyStarred: boolean;
  url: string;
  difficulty: '低' | '中' | '高';
  fitReason: string;
}

export interface PartsHuntResult {
  mode: 'rule' | 'ai';
  providerName?: string;
  effectiveQuery: string;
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
  error?: string;
}

export interface McpConfigPublic {
  servers: McpServerConfig[];
  detectedCandidates: McpCandidate[];
  outbound: {
    scriptPath: string;
    configSnippet: string;
  };
}

export interface ModelConfigPublic {
  activeId: string | null;
  dailyLimit: number;
  autoPatrolHours: number;
  callsToday: number;
  lastPatrolAt: string | null;
  storagePath: string;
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

export interface WorkbenchAPI {
  setMode: (mode: ViewMode) => void;
  setSplitWidth: (width: number) => void;
  openThemeMenu: () => void;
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
  getRepoMeta: () => Promise<RepoMetaMap>;
  saveRepoMeta: (repoKey: string, meta: RepoLocalMeta) => Promise<RepoMetaMap>;
  pickFolder: (defaultPath?: string) => Promise<string | null>;
  openFolder: (folderPath: string) => Promise<string>;
  openInVSCode: (folderPath: string) => Promise<boolean>;
  getInbox: () => Promise<{ prCount: number; issueCount: number; totalCount: number; items: InboxItem[] }>;
  getInboxDetail: (params: { repo: string; number: number; kind: 'pr' | 'issue' }) => Promise<InboxDetail>;
  reviewInboxItem: (params: { repo: string; number: number; kind: 'pr' | 'issue'; forceAi?: boolean }) => Promise<{ detail: InboxDetail; review: ReviewCard }>;
  approveInboxItem: (params: { repo: string; number: number; kind: 'pr' | 'issue'; comment?: string }) => Promise<{ ok: boolean }>;
  rejectInboxItem: (params: { repo: string; number: number; kind: 'pr' | 'issue'; reason: string; closeItem?: boolean }) => Promise<{ ok: boolean }>;
  runPatrol: (deep?: boolean) => Promise<PatrolReport>;
  createGitHubIssue: (params: { repo: string; title: string; body: string }) => Promise<{ ok: boolean; url: string }>;
  huntParts: (params: { query: string; repoContext?: { name: string; language: string; description: string } | null }) => Promise<PartsHuntResult>;
  toggleStarPart: (fullName: string, star: boolean) => Promise<{ ok: boolean; starred: boolean }>;
  getModelConfig: () => Promise<ModelConfigPublic>;
  saveModelProvider: (provider: ModelProviderInput) => Promise<ModelConfigPublic>;
  deleteModelProvider: (id: string) => Promise<ModelConfigPublic>;
  setActiveModel: (id: string) => Promise<ModelConfigPublic>;
  testModelProvider: (id: string) => Promise<{ ok: boolean; latencyMs?: number; reply?: string; error?: string }>;
  updateAgentSettings: (patch: { dailyLimit?: number; autoPatrolHours?: number }) => Promise<ModelConfigPublic>;
  detectLocalClis: () => Promise<LocalCliCandidate[]>;
  getMcpConfig: () => Promise<McpConfigPublic>;
  saveMcpServer: (server: { id?: string; name: string; command: string; args: string[] | string }) => Promise<McpConfigPublic>;
  deleteMcpServer: (id: string) => Promise<McpConfigPublic>;
  probeMcpServer: (id: string) => Promise<McpProbeResult>;
  callMcpTool: (id: string, toolName: string, args?: Record<string, unknown>) => Promise<unknown>;
  probeWorkbenchMcp: () => Promise<McpProbeResult>;
}

declare global {
  interface Window {
    workbenchAPI: WorkbenchAPI;
  }
}
