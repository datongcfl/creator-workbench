export type ViewMode = 'overview' | 'split' | 'github';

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
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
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
}

declare global {
  interface Window {
    workbenchAPI: WorkbenchAPI;
  }
}
