export type ViewMode = 'overview' | 'split' | 'github';

export type ThemeSlug = 'neutral' | 'stone' | 'chocolate' | 'gothic' | 'matcha';

export type ColorMode = 'dark' | 'light';

export type FilterTab = 'all' | 'public' | 'private' | 'stars' | 'activity';

export type RepoStatus = 'active' | 'maintaining' | 'shipped' | 'archived';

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
}

export type RepoMetaMap = Record<string, RepoLocalMeta>;

export interface WorkbenchState {
  mode: ViewMode;
  splitWidth: number;
  themeSlug: ThemeSlug;
  colorMode: ColorMode;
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
  navBack: () => void;
  navForward: () => void;
  navReload: () => void;
  openGitHubUrl: (url: string) => void;
  openExternal: () => void;
  requestState: () => void;
  onState: (callback: (state: WorkbenchState) => void) => () => void;
  onFocusSearch: (callback: () => void) => () => void;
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
