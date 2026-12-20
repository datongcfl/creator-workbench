import type { PageNotifier } from '../page-feedback';
import React, { useEffect, useRef, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ExternalLink, Pencil, Search, Sparkles, Trash2, X } from 'lucide-react';
import { AiEngineBar } from './AiEngineBar';
import type {
  AiActivityPayload,
  GateLevel,
  ModelConfigPublic,
  PartCandidate,
  PartCatalogEntry,
  PartCatalogInput,
  PartsHuntResult,
  PartStance,
  RepoItem,
  RepoMetaMap,
} from '../types';

export interface PartsPaneState {
  targetRepoKey: string;
  query: string;
  result: PartsHuntResult | null;
  ruleResult?: PartsHuntResult | null;
}

interface PartsHunterPaneProps {
  aiActivity?: AiActivityPayload;
  repos: RepoItem[];
  repoMeta?: RepoMetaMap;
  hasActiveModel?: boolean;
  modelConfig?: ModelConfigPublic | null;
  paneState?: PartsPaneState;
  onPaneStateChange?: (patch: Partial<PartsPaneState>) => void;
  refreshToken?: number;
  onConfigChange?: (next: ModelConfigPublic) => void;
  onOpenUrl: (url: string) => void;
  onOpenAccess?: () => void;
  onOpenPatrolJobs?: () => void;
  onNotify: PageNotifier;
}

type PartsView = 'find' | 'catalog';
type CatalogFilter = 'all' | PartStance;

interface JobFormState {
  fullName: string;
  url: string;
  licenseName: string;
  stance: PartStance | null;
  repoKey: string;
  gateLevel: GateLevel;
  goal: string;
}

const QUICK_NEEDS = [
  'Markdown 编辑器',
  '图表可视化',
  'React 组件库',
  'AI Agent 框架',
  '视频音频剪辑',
  'ESP32 界面',
];

const STANCE_META: Record<PartStance, { label: string; variant: 'success' | 'info' | 'error' }> = {
  preferred: { label: '御用首选', variant: 'success' },
  watch: { label: '备选观察', variant: 'info' },
  avoid: { label: '已标淘汰 · 避坑', variant: 'error' },
};

const CATALOG_FILTERS: { value: CatalogFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'preferred', label: '御用首选' },
  { value: 'watch', label: '备选观察' },
  { value: 'avoid', label: '踩坑淘汰' },
];

const PartsViewTab: React.FC<{ value: PartsView; children: string; testId: string }> = ({ value, children, testId }) => (
  <SegmentedControlItem value={value} label={children} data-testid={testId} />
);

type CatalogEditorField = 'stance' | 'note' | 'tags' | 'tagInput';
type CatalogEditor = {
  id: number;
  revision: number;
  changedAt: Record<CatalogEditorField, number>;
  base: Pick<PartCatalogEntry, 'fullName' | 'stance' | 'note' | 'tags'>;
  stance: PartStance;
  note: string;
  tags: string[];
  tagText: string;
  editingTag: string | null;
  tagError: string | null;
};
type CatalogEditorUpdate = Partial<Pick<CatalogEditor, 'stance' | 'note' | 'tags' | 'tagText' | 'editingTag' | 'tagError'>>;
type CatalogEditors = { active: string | null; drafts: Record<string, CatalogEditor> };

function reviseCatalogEditor(draft: CatalogEditor, patch: CatalogEditorUpdate): CatalogEditor {
  const changedAt = { ...draft.changedAt };
  const revision = draft.revision + 1;
  if (Object.hasOwn(patch, 'stance')) changedAt.stance = revision;
  if (Object.hasOwn(patch, 'note')) changedAt.note = revision;
  if (Object.hasOwn(patch, 'tags')) changedAt.tags = revision;
  if (Object.hasOwn(patch, 'tagText') || Object.hasOwn(patch, 'editingTag')) changedAt.tagInput = revision;
  return { ...draft, ...patch, revision, changedAt };
}

function noteForTextArea(note: string) {
  return note.replace(/\r\n?/g, '\n');
}

function noteFromTextArea(note: string, original: string) {
  const previous = noteForTextArea(original);
  if (note === previous) return original;
  if (!original.includes('\r')) return note;

  // Browsers expose all textarea separators as LF. Preserve the original
  // bytes for line breaks outside the edited span; new line breaks use LF.
  let prefix = 0;
  while (prefix < previous.length && prefix < note.length && previous[prefix] === note[prefix]) prefix++;
  let suffix = 0;
  while (suffix < previous.length - prefix && suffix < note.length - prefix &&
      previous[previous.length - suffix - 1] === note[note.length - suffix - 1]) suffix++;
  const endings = new Map<number, string>();
  let collapsed = 0;
  for (const match of original.matchAll(/\r\n|\r|\n/g)) {
    endings.set((match.index ?? 0) - collapsed, match[0]);
    collapsed += match[0].length - 1;
  }
  return note.replace(/\n/g, (_newline, index: number) => {
    const unchangedIndex = index < prefix ? index
      : index >= note.length - suffix ? index + previous.length - note.length : -1;
    return endings.get(unchangedIndex) ?? '\n';
  });
}

function beginCatalogEdit(entry: PartCatalogEntry, id: number): CatalogEditor {
  const { fullName, stance, note, tags } = entry;
  return {
    id, revision: 0, changedAt: { stance: 0, note: 0, tags: 0, tagInput: 0 },
    base: { fullName, stance, note, tags: [...tags] },
    stance, note: noteForTextArea(note), tags: [...tags], tagText: '', editingTag: null, tagError: null,
  };
}

function settleCatalogTag(draft: CatalogEditor): CatalogEditor {
  const { tags, tagText, editingTag } = draft;
  const reset = tagText || editingTag !== null
    ? reviseCatalogEditor(draft, { tagText: '', editingTag: null, tagError: null }) : draft;
  if (editingTag === null && !tagText.trim()) return reset;
  if (editingTag !== null && tagText === noteForTextArea(editingTag)) return reset;
  const tag = (editingTag === null ? tagText : noteFromTextArea(tagText, editingTag)).trim();
  if (tag.length < 1 || tag.length > 32) return { ...draft, tagError: '单个标签需为 1–32 字。' };
  if (tags.some(old => old !== editingTag && old.toLowerCase() === tag.toLowerCase())) {
    return { ...draft, tagError: '这个标签已存在。' };
  }
  if (editingTag === null && tags.length >= 8) return { ...draft, tagError: '最多保留 8 个标签。' };
  return reviseCatalogEditor(reset, { tags: editingTag === null ? [...tags, tag] : tags.map(old => old === editingTag ? tag : old) });
}

function catalogEditorPatch(draft: CatalogEditor): PartCatalogInput | null {
  const { base, stance, note, tags } = draft;
  const values: Partial<Pick<PartCatalogEntry, 'stance' | 'note' | 'tags'>> = {};
  const expectedFields: typeof values = {};
  if (stance !== base.stance) { values.stance = stance; expectedFields.stance = base.stance; }
  const storedNote = noteFromTextArea(note, base.note);
  if (storedNote !== base.note) { values.note = storedNote; expectedFields.note = base.note; }
  if (tags.length !== base.tags.length || tags.some((tag, index) => tag !== base.tags[index])) {
    values.tags = tags;
    expectedFields.tags = base.tags;
  }
  return Object.keys(values).length ? { fullName: base.fullName, ...values, expectedFields } : null;
}

// A reply confirms only the submitted draft. A newly typed value for a
// different field still owns the baseline the user saw; advancing that
// baseline to an outside writer’s value would defeat the S01 conflict guard.
function acceptCatalogSave(current: CatalogEditor, submitted: CatalogEditor,
  patch: PartCatalogInput, saved: PartCatalogEntry): CatalogEditor | null {
  if (current.revision === submitted.revision) return null;
  const stanceChanged = current.changedAt.stance !== submitted.changedAt.stance;
  const noteChanged = current.changedAt.note !== submitted.changedAt.note;
  const tagsChanged = current.changedAt.tags !== submitted.changedAt.tags ||
    current.changedAt.tagInput !== submitted.changedAt.tagInput;
  return {
    ...current,
    base: {
      ...current.base,
      stance: Object.hasOwn(patch, 'stance') || !stanceChanged ? saved.stance : current.base.stance,
      note: Object.hasOwn(patch, 'note') || !noteChanged ? saved.note : current.base.note,
      tags: Object.hasOwn(patch, 'tags') || !tagsChanged ? [...saved.tags] : current.base.tags,
    },
    stance: stanceChanged ? current.stance : saved.stance,
    note: noteChanged ? current.note : noteForTextArea(saved.note),
    tags: tagsChanged ? current.tags : [...saved.tags],
  };
}

function friendlyError(err: unknown, fallback = '操作失败'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  const match = raw.match(/[A-Z][A-Z0-9_]+\|/);
  return match ? raw.slice((match.index || 0) + match[0].length) : raw;
}

function catalogView(entry: PartCatalogEntry | null | undefined): PartCandidate['catalogEntry'] {
  if (!entry) return null;
  return {
    fullName: entry.fullName,
    stance: entry.stance,
    note: entry.note,
    tags: [...entry.tags],
    adoptedInRepos: [...entry.adoptedInRepos],
  };
}

export const PartsHunterPane: React.FC<PartsHunterPaneProps> = ({
  aiActivity,
  repos,
  repoMeta = {},
  hasActiveModel = false,
  modelConfig,
  paneState,
  onPaneStateChange,
  refreshToken = 0,
  onConfigChange,
  onOpenUrl,
  onOpenAccess,
  onOpenPatrolJobs,
  onNotify,
}) => {
  const [view, setView] = useState<PartsView>('find');
  const [localPane, setLocalPane] = useState<PartsPaneState>({ targetRepoKey: '', query: '', result: null });
  const { targetRepoKey, query, result: savedResult, ruleResult = null } = paneState ?? localPane;
  const targetRepo = repos.find((repo) => `repo:${repo.id}` === targetRepoKey);
  const activeProvider = modelConfig?.providers?.find(provider => provider.id === modelConfig.activeId);
  let aiDestination = '尚未接入引擎，可在「接入」中配置';
  if (hasActiveModel && activeProvider?.kind === 'cli') {
    const commandName = activeProvider.command.split(/[\\/]/).pop() || '已配置命令';
    aiDestination = `${activeProvider.name} · 本机 CLI ${commandName}；是否联网由该 CLI 决定`;
  } else if (hasActiveModel && activeProvider?.kind === 'api') {
    let host = '地址未确认';
    try {
      const url = new URL(activeProvider.baseUrl);
      if (['https:', 'http:'].includes(url.protocol)) host = url.origin;
    } catch { /* Do not echo a malformed or incomplete URL. */ }
    aiDestination = `${activeProvider.name} · API ${host} · 模型 ${activeProvider.model || '未设置'}`;
  }
  const aiDataNotice = '会按需提交：当前需求、目标仓库名（可能是私库）/语言/简介及本地依赖摘要；提词可用避坑配件名和备注；评估可用红线、公开候选资料、配件备注与定位。';

  const missingTarget = Boolean(targetRepoKey && !targetRepo);
  const inputRef = useRef({ query, targetRepoKey, missingTarget });
  inputRef.current = { query, targetRepoKey, missingTarget };
  const belongsTo = (value: PartsHuntResult | null, q: string, repoKey: string | null) =>
    Boolean(value?.scope && value.scope.query === q && value.scope.repoKey === repoKey);
  const result = !missingTarget && belongsTo(savedResult, query.trim(), targetRepoKey || null) ? savedResult : null;
  const updatePane = (patch: Partial<PartsPaneState>) => {
    if (onPaneStateChange) onPaneStateChange(patch);
    if (!paneState) setLocalPane(previous => ({ ...previous, ...patch }));
  };
  const [loadingMode, setLoadingMode] = useState<'rule' | 'ai' | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [aiFailure, setAiFailure] = useState<string | null>(null);
  const [traceFocus, setTraceFocus] = useState<{ id: string | null; token: number }>({ id: null, token: 0 });
  const openTraceDetail = (traceId?: string | null) => {
    if (!traceId) return;
    setTraceFocus((prev) => ({ id: traceId, token: prev.token + 1 }));
  };

  const [catalog, setCatalog] = useState<PartCatalogEntry[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>('all');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogBusyName, setCatalogBusyName] = useState<string | null>(null);
  const [editors, setEditors] = useState<CatalogEditors>({ active: null, drafts: {} });
  const editorId = useRef(0);
  const pendingEdits = useRef(new Set<string>());
  const [pendingEditKeys, setPendingEditKeys] = useState<Set<string>>(() => new Set());
  const catalogEditor = editors.active ? editors.drafts[editors.active] : null;

  const putEditor = (key: string, id: number | null, change: (current: CatalogEditor) => CatalogEditor | null) => {
    setEditors(state => {
      const current = state.drafts[key];
      if (!current || (id !== null && current.id !== id)) return state;
      const next = change(current);
      if (next === current) return state;
      const drafts = { ...state.drafts };
      if (next) drafts[key] = next;
      else delete drafts[key];
      return { active: !next && state.active === key ? null : state.active, drafts };
    });
  };
  const openCatalogEdit = (entry: PartCatalogEntry) => {
    const key = entry.fullName.toLowerCase();
    const draft = beginCatalogEdit(entry, ++editorId.current);
    setEditors(state => ({
      active: key, drafts: state.drafts[key] ? state.drafts : { ...state.drafts, [key]: draft },
    }));
  };
  const reviseActiveEditor = (change: (current: CatalogEditor) => CatalogEditor | null) => {
    if (catalogEditor && editors.active) putEditor(editors.active, catalogEditor.id, change);
  };
  const editCatalog = (patch: CatalogEditorUpdate) => reviseActiveEditor(current => reviseCatalogEditor(current, patch));
  const commitTag = () => reviseActiveEditor(settleCatalogTag);
  const startTagEdit = (tag: string) => reviseActiveEditor(current => {
    if (current.editingTag === tag) return current;
    const completed = settleCatalogTag(current);
    if (completed.tagError) return completed;
    return reviseCatalogEditor(completed, { editingTag: tag, tagText: noteForTextArea(tag) });
  });
  const removeTag = (tag: string) => reviseActiveEditor(current => reviseCatalogEditor(current, {
    tags: current.tags.filter(old => old !== tag), tagError: null,
    ...(current.editingTag === tag ? { editingTag: null, tagText: '' } : {}),
  }));
  const isCatalogBusy = (name: string) => catalogBusyName === name || pendingEditKeys.has(name.toLowerCase());

  const [jobForm, setJobForm] = useState<JobFormState | null>(null);
  const [jobBusy, setJobBusy] = useState(false);
  const [jobCreated, setJobCreated] = useState(false);

  const mountedRef = useRef(true);
  const requestSeq = useRef(0);
  const catalogRequest = useRef(0);

  const changeInputs = (patch: Partial<Pick<PartsPaneState, 'targetRepoKey' | 'query'>>) => {
    const previous = inputRef.current;
    const next = { ...previous, ...patch };
    next.missingTarget = Boolean(next.targetRepoKey && !repos.some(repo => `repo:${repo.id}` === next.targetRepoKey));
    inputRef.current = next;
    if (next.query.trim() !== previous.query.trim() || next.targetRepoKey !== previous.targetRepoKey) {
      requestSeq.current++;
      setLoadingMode(null);
      setSearchError(null);
      setAiFailure(null);
      setJobForm(null);
      setJobCreated(false);
      updatePane({ ...patch, result: null, ruleResult: null });
    } else updatePane(patch);
  };
  const setTargetRepoKey = (value: string) => changeInputs({ targetRepoKey: value });
  const setQuery = (value: string) => changeInputs({ query: value });

  const activeRepos = repos.filter((repo) => repoMeta[`repo:${repo.id}`]?.status !== 'archived');

  const applySavedCatalog = (items: PartCatalogEntry[]) => {
    if (!mountedRef.current) return;
    if (!Array.isArray(items)) throw new Error('无法确认配件库保存后的状态，请重新读取。');
    // The mutation is authoritative over any refresh that started before it completed.
    catalogRequest.current++;
    setCatalog(items);
    setCatalogLoading(false);
    setCatalogError(null);
  };

  const applySavedCatalogRow = (saved: PartCatalogEntry) => {
    catalogRequest.current++;
    setCatalog(items => items.map(item => item.fullName.toLowerCase() === saved.fullName.toLowerCase() &&
      Date.parse(item.updatedAt) <= Date.parse(saved.updatedAt) ? saved : item));
    setCatalogLoading(false);
    setCatalogError(null);
  };

  const refreshCatalog = async () => {
    if (typeof window.workbenchAPI.getPartsCatalog !== 'function') return;
    const requestId = ++catalogRequest.current;
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const items = await window.workbenchAPI.getPartsCatalog();
      if (!mountedRef.current || requestId !== catalogRequest.current) return;
      if (!Array.isArray(items)) throw new Error('配件库读取结果无效。');
      setCatalog(items);
    } catch (err) {
      if (!mountedRef.current || requestId !== catalogRequest.current) return;
      const message = friendlyError(err, '个人配件库读取失败');
      setCatalogError(message);
    } finally {
      if (mountedRef.current && requestId === catalogRequest.current) setCatalogLoading(false);
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    void refreshCatalog();
    return () => {
      mountedRef.current = false;
      requestSeq.current++;
      catalogRequest.current++;
    };
    // Run once on mount; all reloads are explicit user actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (refreshToken > 0) void refreshCatalog();
    // Refresh local memory when the desktop window regains focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  const handleHunt = async (customQuery?: string, useAi = false) => {
    if (customQuery !== undefined) setQuery(customQuery);
    const q = inputRef.current.query.trim();
    if (!q) return;
    if (inputRef.current.missingTarget) {
      setSearchError('已选仓库不在当前可核对的列表里，请重新选择目标；未改为全局搜索。');
      return;
    }
    if (useAi && !hasActiveModel) {
      onNotify('请先在「接入」页配置云端模型或本机 CLI，再使用 AI 选型推荐', 'info');
      if (onOpenAccess) onOpenAccess();
      return;
    }
    const repoKey = inputRef.current.targetRepoKey || null;
    const providerId = modelConfig?.activeId ?? null;
    const requestId = ++requestSeq.current;
    const isCurrent = () => mountedRef.current && requestId === requestSeq.current
      && inputRef.current.query.trim() === q && (inputRef.current.targetRepoKey || null) === repoKey
      && !inputRef.current.missingTarget;
    let base = belongsTo(ruleResult, q, repoKey) ? ruleResult : null;
    setJobCreated(false);
    setJobForm(null);
    setSearchError(null);
    setAiFailure(null);

    const runOne = async (ai: boolean): Promise<PartsHuntResult | null> => {
      setLoadingMode(ai ? 'ai' : 'rule');
      try {
        const answer = await window.workbenchAPI.huntParts({ query: q, useAi: ai, repoKey,
          ...(ai ? { providerId, includeRuleBaseline: !base } : {}),
        });
        if (!isCurrent()) return null;
        if (!belongsTo(answer, q, repoKey)) throw new Error('返回结果与本次关键词或目标仓库不一致。');
        if (ai && belongsTo(answer.ruleBaseline ?? null, q, repoKey)) {
          base = answer.ruleBaseline!;
          updatePane({ result: base, ruleResult: base });
        }
        if (ai && answer.mode === 'ai' && base?.items.length) {
          const baseByName = new Map(base.items.map(item => [item.fullName.toLowerCase(), item]));
          const aiNames = new Set(answer.items.map(item => item.fullName.toLowerCase()));
          return { ...answer, items: [
            ...answer.items.map(item => ({ ...baseByName.get(item.fullName.toLowerCase()), ...item })),
            ...base.items.filter(item => !aiNames.has(item.fullName.toLowerCase())),
          ] };
        }
        return answer;
      } catch (err) {
        if (!isCurrent()) return null;
        const message = friendlyError(err, ai ? 'AI 选型推荐失败' : '搜索开源配件失败');
        if (ai && base) setAiFailure(message);
        else setSearchError(message);
        return null;
      }
    };

    try {
      if (!useAi) {
        base = await runOne(false);
        if (!base || !isCurrent()) return;
        updatePane({ result: base, ruleResult: base });
      }
      if (useAi && isCurrent()) {
        const answer = await runOne(true);
        if (answer && isCurrent()) updatePane({ result: answer });
      }
    } finally {
      if (mountedRef.current && requestId === requestSeq.current) setLoadingMode(null);
    }
  };

  const saveStanceForItem = async (item: PartCandidate, stance: PartStance) => {
    const notify = onNotify.begin?.('catalog-stance:' + item.fullName.toLowerCase()) ?? onNotify;
    if (typeof window.workbenchAPI.savePartCatalogItem !== 'function') {
      notify('当前会话不支持保存个人配件库', 'error');
      return;
    }
    setCatalogBusyName(item.fullName);
    try {
      const items = await window.workbenchAPI.savePartCatalogItem({
        fullName: item.fullName,
        url: item.url,
        description: item.description,
        language: item.language,
        licenseName: item.licenseName,
        safeLicense: item.safeLicense,
        stance,
      });
      if (!mountedRef.current) return;
      applySavedCatalog(items);
      notify(`已将 ${item.fullName} 记为${STANCE_META[stance].label}`);
    } catch (err) {
      if (mountedRef.current) notify(friendlyError(err, '保存个人配件库失败'), 'error');
    } finally {
      if (mountedRef.current) setCatalogBusyName(null);
    }
  };

  const openJobFormFor = (part: { fullName: string; url: string; licenseName: string; stance: PartStance | null }) => {
    const preferredKey = activeRepos.some((repo) => `repo:${repo.id}` === targetRepoKey)
      ? targetRepoKey
      : (activeRepos[0] ? `repo:${activeRepos[0].id}` : '');
    setJobForm({
      fullName: part.fullName,
      url: part.url,
      licenseName: part.licenseName,
      stance: part.stance,
      repoKey: preferredKey,
      gateLevel: 'standard',
      goal: '',
    });
  };

  const submitPartJob = async () => {
    const notify = onNotify.begin?.('part-work-order') ?? onNotify;
    if (!jobForm) return;
    if (!jobForm.repoKey) {
      notify('请先选择接入工单的目标仓库', 'error');
      return;
    }
    if (typeof window.workbenchAPI.createPartJob !== 'function') {
      notify('当前会话不支持创建配件接入工单', 'error');
      return;
    }
    setJobBusy(true);
    try {
      const res = await window.workbenchAPI.createPartJob({
        repoKey: jobForm.repoKey,
        part: {
          fullName: jobForm.fullName,
          url: jobForm.url,
          licenseName: jobForm.licenseName,
          stance: jobForm.stance,
        },
        goal: jobForm.goal.trim(),
        gateLevel: jobForm.gateLevel,
      });
      if (!mountedRef.current) return;
      setJobForm(null);
      setJobCreated(true);
      notify(res?.deduplicated
        ? '已有相同配件的活跃接入工单，已刷新该工单'
        : '已生成配件接入工单，可在「巡检」查看');
    } catch (err) {
      if (mountedRef.current) notify(friendlyError(err, '生成配件接入工单失败'), 'error');
    } finally {
      if (mountedRef.current) setJobBusy(false);
    }
  };

  const saveCatalogEdit = async (entry: PartCatalogEntry) => {
    const key = entry.fullName.toLowerCase();
    if (catalogEditor?.base.fullName !== entry.fullName || pendingEdits.current.has(key)) return;
    const notify = onNotify.begin?.('catalog-edit:' + key) ?? onNotify;
    if (typeof window.workbenchAPI.savePartCatalogItem !== 'function') {
      notify('当前会话不支持保存个人配件库', 'error');
      return;
    }
    const submitted = settleCatalogTag(catalogEditor);
    // A pending, valid tag is part of this submission even if the user did
    // not click Add first. Keep it in the editable array while IPC is in flight.
    putEditor(key, submitted.id, current => current.revision === catalogEditor.revision ? submitted : current);
    if (submitted.tagError) return;
    const patch = catalogEditorPatch(submitted);
    if (!patch) {
      putEditor(key, submitted.id, current => current.revision === submitted.revision ? null : current);
      notify('没有需要保存的改动', 'info');
      return;
    }
    pendingEdits.current.add(key);
    setPendingEditKeys(new Set(pendingEdits.current));
    try {
      const items = await window.workbenchAPI.savePartCatalogItem(patch);
      if (!mountedRef.current) return;
      const saved = Array.isArray(items) ? items.find(item => item.fullName.toLowerCase() === key) : undefined;
      if (!saved) throw new Error('无法确认刚保存的配件记录，请先刷新核对。');
      // An older reply for A must not replace the whole catalog after B was saved.
      applySavedCatalogRow(saved);
      putEditor(key, submitted.id, current => acceptCatalogSave(current, submitted, patch, saved));
      notify(`已更新 ${entry.fullName} 的配件库记录`);
    } catch (err) {
      if (mountedRef.current) {
        if (catalogEditor.revision !== submitted.revision) {
          putEditor(key, submitted.id, current => {
            // A failed request kept no confirmed tag change. Put the pending
            // input back exactly as entered unless the user later touched tags.
            if (current.changedAt.tags !== submitted.changedAt.tags ||
                current.changedAt.tagInput !== submitted.changedAt.tagInput) return current;
            return reviseCatalogEditor(current, {
              tags: catalogEditor.tags, tagText: catalogEditor.tagText,
              editingTag: catalogEditor.editingTag, tagError: catalogEditor.tagError,
            });
          });
        }
        notify(friendlyError(err, '保存个人配件库失败'), 'error');
        if (err instanceof Error && /PART_(?:NOTE|CATALOG)_CONFLICT\|/.test(err.message)) void refreshCatalog();
      }
    } finally {
      pendingEdits.current.delete(key);
      if (mountedRef.current) setPendingEditKeys(new Set(pendingEdits.current));
    }
  };

  const deleteCatalogItem = async (entry: PartCatalogEntry) => {
    const notify = onNotify.begin?.('catalog-delete:' + entry.fullName.toLowerCase()) ?? onNotify;
    if (typeof window.workbenchAPI.savePartCatalogItem !== 'function') {
      notify('当前会话不支持保存个人配件库', 'error');
      return;
    }
    setCatalogBusyName(entry.fullName);
    try {
      const items = await window.workbenchAPI.savePartCatalogItem({ deleteFullName: entry.fullName });
      if (!mountedRef.current) return;
      applySavedCatalog(items);
      putEditor(entry.fullName.toLowerCase(), null, () => null);
      if (jobForm?.fullName === entry.fullName) setJobForm(null);
      notify(`已从个人配件库删除 ${entry.fullName}`);
    } catch (err) {
      if (mountedRef.current) notify(friendlyError(err, '删除配件库条目失败'), 'error');
    } finally {
      if (mountedRef.current) setCatalogBusyName(null);
    }
  };

  const repoNameByKey = (repoKey: string) => {
    const id = repoKey.startsWith('repo:') ? repoKey.slice(5) : '';
    const repo = repos.find((item) => String(item.id) === id);
    return repo ? repo.name : repoKey;
  };

  const targetMeta = targetRepoKey ? repoMeta[targetRepoKey] : undefined;
  const catalogKeyword = catalogSearch.trim().toLowerCase();
  const filteredCatalog = catalog.filter((entry) =>
    // A concurrent update may move a record out of its filter; keep the
    // active editor visible so conflict feedback never hides its draft.
    catalogEditor?.base.fullName === entry.fullName ||
    ((catalogFilter === 'all' || entry.stance === catalogFilter) && (!catalogKeyword ||
      `${entry.fullName} ${entry.description} ${entry.language} ${entry.note} ${entry.tags.join(' ')}`
        .toLowerCase().includes(catalogKeyword))));
  const catalogByFullName = new Map(catalog.map((entry) => [entry.fullName.toLowerCase(), entry]));

  const renderJobForm = () => {
    if (!jobForm) return null;
    return (
      <div className="wb-panel-section" style={{ gap: 6, marginTop: 8 }}>
        <div className="wb-panel-label">生成配件接入工单 · {jobForm.fullName}</div>
        {activeRepos.length === 0 ? (
          <div className="wb-meta">暂无可选的非归档仓库，请先在仓库列表中添加或取消归档。</div>
        ) : (
          <select
            className="wb-select"
            aria-label="接入工单目标仓库"
            value={jobForm.repoKey}
            onChange={(e) => setJobForm({ ...jobForm, repoKey: e.target.value })}
          >
            <option value="">选择目标仓库</option>
            {activeRepos.map((repo) => (
              <option key={repo.id} value={`repo:${repo.id}`}>
                {repo.name}
              </option>
            ))}
          </select>
        )}
        <select
          className="wb-select"
          aria-label="接入工单把关等级"
          value={jobForm.gateLevel}
          onChange={(e) => setJobForm({ ...jobForm, gateLevel: e.target.value as GateLevel })}
        >
          <option value="light">原型探索（light）</option>
          <option value="standard">常规把关（standard）</option>
          <option value="strict">严格把关（strict）</option>
        </select>
        <TextInput
          label="接入目标"
          value={jobForm.goal}
          onChange={(value) => setJobForm({ ...jobForm, goal: value })}
          placeholder="一句话说明要接入什么能力，如：接入暗色 Markdown 预览"
          size="sm"
        />
        <div className="wb-card-actions">
          <Button label="取消" variant="ghost" size="sm" onClick={() => setJobForm(null)} />
          <Button
            label="确认生成接入工单"
            variant="primary"
            size="sm"
            isLoading={jobBusy}
            onClick={() => { void submitPartJob(); }}
          />
        </div>
      </div>
    );
  };

  const showAiConclusion = Boolean(result && (result.aiSummary || result.aiRawReply || result.mode === 'ai' || result.providerName));

  return (
    <div className="wb-pane">
      <div className="wb-pane-head">
        <div>
          <Heading level={5} className="wb-section-heading">开源配件猎手</Heading>
        </div>
      </div>

      <AiEngineBar
        aiActivity={aiActivity}
        config={modelConfig}
        onConfigChange={onConfigChange}
        onOpenAccess={onOpenAccess}
        onNotify={onNotify}
        focusTraceId={traceFocus.id}
        focusToken={traceFocus.token}
      />

      <SegmentedControl
        value={view}
        onChange={(value) => setView(value as PartsView)}
        label="配件视图切换"
        size="sm"
        layout="fill"
      >
        <PartsViewTab value="find" testId="parts-tab-find">找配件</PartsViewTab>
        <PartsViewTab value="catalog" testId="parts-tab-catalog">我的配件库</PartsViewTab>
      </SegmentedControl>

      {jobCreated && (
        <Banner
          status="info"
          title="已生成配件接入工单"
          description="工单已写入统一队列，可在「巡检 → 维护工单」中查看、复制交接单或标记完成。"
          collapsible={false}
        />
      )}
      {jobCreated && onOpenPatrolJobs && (
        <div className="wb-card-actions">
          <Button label="去巡检查看" variant="secondary" size="sm" onClick={onOpenPatrolJobs} />
        </div>
      )}

      {view === 'find' && (
        <>
          <select
            className="wb-select"
            data-testid="parts-repo-select"
            aria-label="选择需要找配件的目标仓库"
            value={targetRepoKey}
            onChange={(e) => setTargetRepoKey(e.target.value)}
          >
            <option value="">不限仓库（自由搜 GitHub 开源配件）</option>
            {missingTarget && <option value={targetRepoKey} disabled>已选仓库暂无法核对</option>}
            {repos.map((r) => (
              <option key={r.id} value={`repo:${r.id}`}>
                给 {r.name} 找配件（{r.language}）
              </option>
            ))}
          </select>
          {targetRepo && (
            <div className="wb-meta">
              本地目录：{targetMeta?.localPath || '未绑定'}
            </div>
          )}

          <div className="wb-parts-search">
            <TextInput
              label="搜索开源配件"
              isLabelHidden
              value={query}
              onChange={setQuery}
              onEnter={() => handleHunt(undefined, false)}
              placeholder="输入需求，如：暗色 Markdown 编辑器"
              startIcon={<Search size={15} />}
              hasClear
              size="sm"
              data-testid="parts-query-input"
            />
            <div className="wb-parts-search-actions">
              <Button
                label="找配件"
                variant="primary"
                size="sm"
                data-testid="parts-search-rule-btn"
                isLoading={loadingMode === 'rule'}
                onClick={() => handleHunt(undefined, false)}
              />
              <Button
                label="AI 选型推荐"
                variant="secondary"
                size="sm"
                icon={<Sparkles size={13} />}
                data-testid="parts-search-ai-btn"
                isLoading={loadingMode === 'ai'}
                onClick={() => handleHunt(undefined, true)}
              />
            </div>
          </div>
          <div className="wb-meta wb-parts-input-notice" data-testid="parts-rule-input-notice">
            找配件：以检索词和搜索条件在 GitHub 查公开仓库，不调用模型。
          </div>
          <div className="wb-meta wb-parts-input-notice" data-testid="parts-ai-input-notice">
            <strong>主动 AI 选型：</strong>{aiDestination}。{aiDataNotice}
          </div>

          <div className="wb-chip-row">
            {QUICK_NEEDS.map((tag) => {
              const isSelected = query.trim() === tag;
              return (
                <button
                  key={tag}
                  type="button"
                  className={`wb-sort-chip${isSelected ? ' is-active' : ''}`}
                  aria-pressed={isSelected}
                  onClick={() => handleHunt(tag, false)}
                >
                  {tag}
                </button>
              );
            })}
          </div>

          {!searchError && result && showAiConclusion && loadingMode !== 'rule' && (
            <Card padding={3} variant="default">
              <div className="wb-ai-conclusion-card" data-testid="parts-ai-conclusion">
                <div className="wb-ai-conclusion-head">
                  <Badge label="AI 选型结论" variant="info" />
                  <span className="wb-meta">
                    {result.mode === 'ai'
                      ? `由 ${result.providerName || 'AI 引擎'} 提炼检索词「${result.effectiveQuery}」`
                      : result.aiError
                        ? `AI 选型已回退规则检索「${result.effectiveQuery}」`
                        : `规则检索「${result.effectiveQuery}」`}
                    {result.providerKind ? ` · ${result.providerKind === 'cli' ? '本机 CLI' : '云端 API'}` : ''}
                    {typeof result.durationMs === 'number' ? ` · 耗时 ${(result.durationMs / 1000).toFixed(1)}s` : ''}
                  </span>
                </div>
                {typeof result.evaluatedCount === 'number' && result.items.length > result.evaluatedCount && (
                  <div className="wb-meta-wrap" data-testid="parts-ai-evaluated-note">
                    本次 AI 评估了前 {result.evaluatedCount} 个候选（共 {result.items.length} 个）；其余候选保留规则排序，未纳入评分。
                  </div>
                )}
                {result.aiSummary ? (
                  <div className="wb-ai-conclusion-text">{result.aiSummary}</div>
                ) : result.aiRawReply ? (
                  <pre className="wb-ai-pre">{result.aiRawReply}</pre>
                ) : (
                  <div className="wb-meta">（本次调用没有产出自然语言结论）</div>
                )}
                {result.traceId && (
                  <div className="wb-card-actions">
                    <Button
                      label="查看本次输入与原文"
                      variant="secondary"
                      size="sm"
                      onClick={() => openTraceDetail(result.traceId)}
                    />
                  </div>
                )}
              </div>
            </Card>
          )}

          {!loadingMode && !searchError && (aiFailure || result?.aiError) && (
            <Banner
              status="warning"
              title="AI 选型已回退规则检索，已保留规则候选"
              description={`${aiFailure || result?.aiError || '请稍后重试或切换 AI 引擎'}。重试将使用 ${aiDestination}。${aiDataNotice}`}
              endContent={(
                <Button
                  label="重试 AI 选型"
                  variant="secondary"
                  size="sm"
                  icon={<Sparkles size={13} />}
                  data-testid="parts-retry-ai-btn"
                  onClick={() => { void handleHunt(undefined, true); }}
                />
              )}
            />
          )}

          {loadingMode && !result ? (
            <div className="wb-scroll-list">
              <Skeleton height={96} radius={3} />
              <Skeleton height={96} radius={3} />
              <Skeleton height={96} radius={3} />
            </div>
          ) : searchError || missingTarget ? (
            <EmptyState title="配件搜索未完成" description={searchError || '已选仓库暂无法核对，请重新选择目标。'} isCompact />
          ) : !result ? (
            <EmptyState
              title="搜索现成的开源配件"
              description="输入关键词，或点上方的常用需求。按 GitHub 返回结果展示近期活跃度、许可信息与个人配件库标注。"
              isCompact
            />
          ) : result.items.length === 0 ? (
            <EmptyState
              title={result.stale || result.partial || result.truncated ? '配件结果不完整，不能确认没有匹配' : '没找到匹配的开源配件'}
              description={result.stale || result.partial || result.truncated
                ? result.truncationWarning || result.partialError || '本次没有可显示的候选，请重试。'
                : `关键词「${result.effectiveQuery}」没有返回结果，换个说法试试。`}
              isCompact
            />
          ) : (
            <div className="wb-scroll-list">
              <div className="wb-meta wb-source-status">
                目标：{targetRepo?.name ?? '不限仓库'} · 检索词：{result.effectiveQuery} · 已返回 {result.items.length} 个候选
                {typeof result.evaluatedCount === 'number' ? ` · AI 已评估 ${result.evaluatedCount} 个` : ''}
                {result.mode === 'ai' ? ` · AI 选型推荐${result.providerName ? `（${result.providerName}）` : ''}` : ' · 规则检索'}
              </div>
              {(result.stale || result.partial || result.truncated) && (
                <Banner
                  status="warning"
                  title={result.stale ? '当前展示历史缓存' : '结果未完整核验'}
                  description={result.truncationWarning || result.partialError || '仅展示已返回的候选与收藏状态。'}
                />
              )}
              {result.localContextSummary && (
                <div className="wb-meta-wrap">本地只读上下文：{result.localContextSummary}</div>
              )}
              {result.items.map((item) => {
                const unevaluated = result.mode === 'ai' && typeof item.fitScore !== 'number';
                const liveEntry = catalogByFullName.get(item.fullName.toLowerCase()) || null;
                const liveCatalogEntry = catalogView(liveEntry);
                const stance = liveEntry?.stance;
                const stanceMeta = stance ? STANCE_META[stance] : null;
                const hasFitScore = typeof item.fitScore === 'number';
                const defaultAvoidCaution = '你此前已将该配件标为淘汰/避坑';
                const oldAvoid = item.catalogEntry?.stance === 'avoid';
                const staleAvoidCaution = oldAvoid && stance !== 'avoid'
                  && (!stance || item.caution === (item.catalogEntry?.note || defaultAvoidCaution));
                const cautionText = stance === 'avoid'
                  ? (liveEntry?.note || (oldAvoid ? defaultAvoidCaution : (item.caution || defaultAvoidCaution)))
                  : (staleAvoidCaution ? null : item.caution);
                return (
                  <div key={item.fullName} className="wb-part-card" data-testid="parts-card">
                    <Card padding={3} variant="default">
                      <div className="wb-repo-card-inner">
                        <div className="wb-repo-head">
                          <span className="wb-repo-title" title={item.fullName}>
                            {item.fullName}
                          </span>
                          <div className="wb-repo-badges">
                            {stanceMeta && (
                              <Badge label={stanceMeta.label} variant={stanceMeta.variant} />
                            )}
                            {hasFitScore && (
                              <Badge label={`匹配 ${item.fitScore}`} variant="info" />
                            )}
                          </div>
                        </div>
                        <div className="wb-meta wb-part-meta">
                          {item.starsText ? `★ ${item.starsText}` : '星标数未返回'}
                          {item.safeLicense ? ' · 许可初筛' : ''}
                          {item.alreadyInDeps ? ' · 已在依赖中' : ''}
                        </div>
                        {item.starState === 'unknown' || item.alreadyStarred == null ? (
                          <div className="wb-meta wb-source-status">收藏状态未完整核验</div>
                        ) : null}
                        <div className="wb-repo-desc">{item.description}</div>
                        {liveCatalogEntry?.note && (
                          <div className="wb-meta-wrap">我的配件库备注：{liveCatalogEntry.note}</div>
                        )}
                        {unevaluated ? (
                          <div className="wb-meta-wrap">
                            未纳入本次 AI 评估（超出前 {result.evaluatedCount} 个候选上限），保留规则排序。
                          </div>
                        ) : (
                          <div className="wb-repo-memo">
                            适配度（难度 {item.difficulty}）：{item.fitReason}
                          </div>
                        )}
                        {cautionText && (
                          <Banner status="warning" title="避坑提示" description={cautionText} />
                        )}
                        <div className="wb-part-foot">
                          <span className="wb-meta wb-part-meta">
                            {item.language || '语言未标注'} · {item.updatedText || '更新时间未知'}更新
                            {item.licenseName ? ` · ${item.licenseName}` : ''}
                          </span>
                          <div className="wb-card-actions">
                            <Button
                              label="看源码"
                              variant="ghost"
                              size="sm"
                              icon={<ExternalLink size={13} />}
                              onClick={() => onOpenUrl(item.url)}
                            />
                            <Button
                              label="记为御用"
                              variant="secondary"
                              size="sm"
                              isDisabled={isCatalogBusy(item.fullName)}
                              onClick={() => { void saveStanceForItem(item, 'preferred'); }}
                            />
                            <Button
                              label="标为避坑"
                              variant="ghost"
                              size="sm"
                              isDisabled={isCatalogBusy(item.fullName)}
                              onClick={() => { void saveStanceForItem(item, 'avoid'); }}
                            />
                            <Button
                              label="生成接入工单"
                              variant="primary"
                              size="sm"
                              onClick={() => openJobFormFor({
                                fullName: item.fullName,
                                url: item.url,
                                licenseName: item.licenseName,
                                stance: stance || null,
                              })}
                            />
                          </div>
                        </div>
                        {jobForm?.fullName === item.fullName && renderJobForm()}
                      </div>
                    </Card>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {view === 'catalog' && (
        <>
          <div className="wb-chip-row">
            {CATALOG_FILTERS.map((filter) => (
              <button
                key={filter.value}
                type="button"
                className={`wb-sort-chip${catalogFilter === filter.value ? ' is-active' : ''}`}
                aria-pressed={catalogFilter === filter.value}
                onClick={() => setCatalogFilter(filter.value)}
              >
                {filter.label}
              </button>
            ))}
            <Button
              label="刷新配件库"
              variant="ghost"
              size="sm"
              isLoading={catalogLoading}
              onClick={() => { void refreshCatalog(); }}
            />
          </div>
          <TextInput
            label="搜索我的配件库"
            isLabelHidden
            value={catalogSearch}
            onChange={setCatalogSearch}
            placeholder="按仓库名、描述、标签或备注过滤..."
            startIcon={<Search size={15} />}
            hasClear
            size="sm"
          />
          {catalogError && (
            <Banner status="error" title={catalog.length ? '个人配件库读取失败，显示上次结果' : '个人配件库读取失败'} description={catalogError} />
          )}
          {catalogLoading && catalog.length === 0 ? (
            <div className="wb-scroll-list">
              <Skeleton height={96} radius={3} />
              <Skeleton height={96} radius={3} />
            </div>
          ) : catalogError && catalog.length === 0 ? (
            <EmptyState title="无法确认配件库内容" description="不是空库，请重试读取。" isCompact />
          ) : filteredCatalog.length === 0 ? (
            <EmptyState
              title={catalog.length === 0 ? '个人配件库还是空的' : '没有符合筛选条件的配件'}
              description={catalog.length === 0
                ? '在「找配件」中把合适的开源仓库记为御用首选或备选观察，它们会自动沉淀到这里。'
                : '试试切换定位筛选，或清空搜索关键词。'}
              isCompact
            />
          ) : (
            <div className="wb-scroll-list">
              {filteredCatalog.map((entry) => {
                const stanceMeta = STANCE_META[entry.stance];
                const adoptedNames = entry.adoptedInRepos.map(repoNameByKey).join('、');
                return (
                  <div key={entry.fullName} className="wb-part-card" data-testid="parts-catalog-card">
                    <Card padding={3} variant="default">
                      <div className="wb-repo-card-inner">
                        <div className="wb-repo-head">
                          <span className="wb-repo-title" title={entry.fullName}>{entry.fullName}</span>
                          <div className="wb-repo-badges">
                            <Badge label={stanceMeta.label} variant={stanceMeta.variant} />
                          </div>
                        </div>
                        <div className="wb-repo-desc">{entry.description || '（暂无描述）'}</div>
                        <div className="wb-meta">
                          {entry.language || '语言未标注'} · {entry.licenseName || '许可未核验'}
                          {entry.safeLicense ? ' · 许可初筛' : ''}
                        </div>
                        <div className="wb-repo-memo wb-parts-catalog-note">我的备注：{entry.note || '（暂无备注）'}</div>
                        <div className="wb-meta-wrap">
                          {entry.stance === 'avoid' && entry.adoptedInRepos.length > 0
                            ? `曾采用仓库（当前已标淘汰）：${adoptedNames}`
                            : `已采用仓库：${adoptedNames || '尚未记录'}`}
                        </div>
                        {catalogEditor?.base.fullName === entry.fullName ? (
                          <div className="wb-panel-section" style={{ gap: 6, marginTop: 6 }}>
                            <select
                              className="wb-select"
                              aria-label="配件库定位"
                              value={catalogEditor.stance}
                              onChange={(e) => editCatalog({ stance: e.target.value as PartStance })}
                            >
                              <option value="preferred">御用首选</option>
                              <option value="watch">备选观察</option>
                              <option value="avoid">踩坑淘汰</option>
                            </select>
                            <TextArea
                              label="配件备注"
                              rows={3}
                              value={catalogEditor.note}
                              onChange={note => editCatalog({ note })}
                              placeholder="记录适用场景、坑点或接入注意事项..."
                              size="sm"
                            />
                            <div className="wb-panel-section" data-testid="catalog-tag-editor">
                              <div className="wb-part-tags" aria-label="当前标签">
                                {catalogEditor.tags.map(tag => (
                                  <span key={tag} className="wb-part-tag">
                                    <button type="button" className="wb-tag-action" aria-label={`编辑标签 ${tag}`}
                                      onClick={() => startTagEdit(tag)}>
                                      {tag}<Pencil size={11} aria-hidden="true" />
                                    </button>
                                    <button type="button" className="wb-tag-action" aria-label={`移除标签 ${tag}`}
                                      onClick={() => removeTag(tag)}><X size={12} aria-hidden="true" /></button>
                                  </span>
                                ))}
                              </div>
                              <TextArea
                                label="标签内容"
                                description="每次只输入一个标签；空格和逗号会保留。"
                                value={catalogEditor.tagText}
                                onChange={tagText => editCatalog({ tagText, tagError: null })}
                                placeholder="如：dark mode"
                                rows={1}
                                size="sm"
                              />
                              {catalogEditor.tagError && <div className="wb-meta wb-tag-error" role="status">{catalogEditor.tagError}</div>}
                              <div className="wb-card-actions">
                                <Button label={catalogEditor.editingTag !== null ? '确认修改' : '添加标签'}
                                  variant="secondary" size="sm" onClick={commitTag} />
                                {catalogEditor.editingTag !== null && (
                                  <Button label="取消修改标签" variant="ghost" size="sm"
                                    onClick={() => editCatalog({ editingTag: null, tagText: '', tagError: null })} />
                                )}
                              </div>
                            </div>
                            <div className="wb-card-actions">
                              <Button label="取消编辑" variant="ghost" size="sm" onClick={() => reviseActiveEditor(() => null)} />
                              <Button
                                label="保存配件"
                                variant="primary"
                                size="sm"
                                isLoading={isCatalogBusy(entry.fullName)}
                                onClick={() => { void saveCatalogEdit(entry); }}
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="wb-part-foot">
                            <div className="wb-part-tags">
                              {entry.tags.length > 0 ? entry.tags.map((tag) => (
                                <span key={tag} className="wb-part-tag">{tag}</span>
                              )) : (
                                <span className="wb-meta">暂无标签</span>
                              )}
                            </div>
                            <div className="wb-card-actions">
                              <Button
                                label="打开源码"
                                variant="ghost"
                                size="sm"
                                icon={<ExternalLink size={13} />}
                                onClick={() => onOpenUrl(entry.url)}
                              />
                              <Button
                                label="编辑"
                                variant="ghost"
                                size="sm"
                                onClick={() => openCatalogEdit(entry)}
                              />
                              <Button
                                label="删除"
                                variant="ghost"
                                size="sm"
                                icon={<Trash2 size={12} />}
                                isDisabled={isCatalogBusy(entry.fullName)}
                                onClick={() => { void deleteCatalogItem(entry); }}
                              />
                              {entry.stance !== 'avoid' && (
                                <Button
                                  label="生成接入工单"
                                  variant="primary"
                                  size="sm"
                                  onClick={() => openJobFormFor({
                                    fullName: entry.fullName,
                                    url: entry.url,
                                    licenseName: entry.licenseName,
                                    stance: entry.stance,
                                  })}
                                />
                              )}
                            </div>
                          </div>
                        )}
                        {jobForm?.fullName === entry.fullName && renderJobForm()}
                      </div>
                    </Card>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
};
