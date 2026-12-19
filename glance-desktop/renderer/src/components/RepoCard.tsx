import type { PageNotifier } from '../page-feedback';
import React, { useEffect, useRef, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { IconButton } from '@astryxdesign/core/IconButton';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Code2, FolderOpen, Pencil, Pin, Star } from 'lucide-react';
import { REPO_STATUS_LABELS } from '../repo-status';
import type { Density, ListLayout, RepoLocalMeta, RepoMetaPatch, RepoStatus, SurfaceStyle } from '../types';

export interface UnifiedCardItem {
  key: string;
  title: string;
  description: string;
  url: string;
  language: string;
  metaText: string;
  updatedDate?: string;
  starsNum?: number;
  visibilityLabel?: string;
  isPrivate?: boolean;
  starsText?: string;
  showStarBadge?: boolean;
}

interface RepoCardProps {
  item: UnifiedCardItem;
  meta?: RepoLocalMeta;
  metaReady: boolean;
  isActiveUrl: boolean;
  isKbdFocused?: boolean;
  kbdIndex?: number;
  listLayout: ListLayout;
  density: Density;
  surfaceStyle: SurfaceStyle;
  onOpenUrl: (url: string) => void;
  onSaveMeta: (repoKey: string, nextMeta: RepoMetaPatch) => Promise<void>;
  onNotify: PageNotifier;
}

const STATUS_VARIANT: Record<RepoStatus, 'success' | 'accent' | 'neutral' | 'warning'> = {
  active: 'success',
  maintaining: 'accent',
  shipped: 'neutral',
  archived: 'warning',
};

export const RepoCard: React.FC<RepoCardProps> = ({
  item,
  meta,
  metaReady,
  isActiveUrl,
  isKbdFocused = false,
  kbdIndex,
  listLayout,
  density,
  surfaceStyle,
  onOpenUrl,
  onSaveMeta,
  onNotify,
}) => {
  const [editing, setEditing] = useState(false);
  const [noteDraft, setNoteDraft] = useState(meta?.note || '');
  const [statusDraft, setStatusDraft] = useState<RepoStatus | 'none'>(meta?.status || 'none');
  const [localPathDraft, setLocalPathDraft] = useState(meta?.localPath || '');
  const [saving, setSaving] = useState(false);
  const [cardErrors, setCardErrors] = useState<Partial<Record<'pin' | 'save' | 'folder', string | null>>>({});
  const setCardError = (action: 'pin' | 'save' | 'folder', message: string | null) =>
    setCardErrors(previous => ({ ...previous, [action]: message }));
  const errorText = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback)
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '').replace(/^[A-Z][A-Z0-9_]+\|/, '');
  const baseline = useRef({ note: '', localPath: '', status: 'none' });

  useEffect(() => {
    if (!metaReady) setEditing(false);
  }, [metaReady]);

  const openEditor = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!metaReady || saving) return;
    baseline.current = { note: meta?.note || '', localPath: meta?.localPath || '', status: meta?.status || 'none' };
    setNoteDraft(baseline.current.note);
    setStatusDraft(meta?.status || 'none');
    setLocalPathDraft(baseline.current.localPath);
    setEditing((prev) => !prev);
  };

  const handleTogglePin = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!metaReady || saving) return;
    const nextPinned = !meta?.pinned;
    const notify = onNotify.begin?.('pin:' + item.key) ?? onNotify;
    setCardError('pin', null);
    setSaving(true);
    try {
      await onSaveMeta(item.key, { pinned: nextPinned });
      notify(nextPinned ? `已置顶 ${item.title}` : `已取消置顶 ${item.title}`);
    } catch (err) {
      setCardError('pin', errorText(err, '未能保存置顶状态'));
    } finally { setSaving(false); }
  };

  const handlePickFolder = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!metaReady) return;
    setCardError('folder', null);
    try {
      const picked = await window.workbenchAPI.pickFolder(localPathDraft || undefined);
      if (picked) setLocalPathDraft(picked);
    } catch (err) {
      setCardError('folder', errorText(err, '无法选取目录'));
    }
  };

  const handleSave = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!metaReady || saving) return;
    const patch: RepoMetaPatch = {};
    const note = noteDraft.trim();
    const localPath = localPathDraft.trim();
    if (note !== baseline.current.note.trim()) patch.note = note || null;
    if (localPath !== baseline.current.localPath.trim()) patch.localPath = localPath || null;
    if (statusDraft !== baseline.current.status) patch.status = statusDraft === 'none' ? null : statusDraft;
    if (!Object.keys(patch).length) { setEditing(false); return; }
    const notify = onNotify.begin?.('repo-details:' + item.key) ?? onNotify;
    setCardError('save', null);
    setSaving(true);
    try {
      await onSaveMeta(item.key, patch);
      setEditing(false);
      notify(`已保存 ${item.title} 的本地资料`);
    } catch (err) {
      setCardError('save', errorText(err, '未能保存本地资料'));
    } finally {
      setSaving(false);
    }
  };

  const handleOpenFolder = async (folderPath: string) => {
    const notify = onNotify.begin?.('open-folder:' + item.key) ?? onNotify;
    try {
      const error = await window.workbenchAPI.openFolder(folderPath);
      if (error) { notify('无法打开本地目录：' + error, 'error'); return; }
      notify('已打开本地目录：' + folderPath);
    } catch (err) {
      notify(err instanceof Error ? err.message : '无法打开本地目录', 'error');
    }
  };

  const handleOpenVSCode = async (folderPath: string) => {
    const notify = onNotify.begin?.('open-editor:' + item.key) ?? onNotify;
    try {
      const opened = await window.workbenchAPI.openInVSCode(folderPath);
      if (opened !== true) { notify('无法启动 VS Code，请确认 code 命令可用后重试。', 'error'); return; }
      notify('已请求 VS Code 打开 ' + item.title);
    } catch (err) {
      notify(err instanceof Error ? err.message : '无法启动 VS Code', 'error');
    }
  };

  const handleCardKeyDown = (e: React.KeyboardEvent) => {
    // A card can contain inputs and buttons. Let their own keyboard behavior run.
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    onOpenUrl(item.url);
  };

  const currentStatus = meta?.status;
  const isPinned = Boolean(meta?.pinned);
  const cardPadding = density === 'compact' ? 2 : density === 'comfortable' ? 4 : 3;

  const cardMessage = (action: 'pin' | 'save' | 'folder') => cardErrors[action] && metaReady
    ? <Banner status="error" title={cardErrors[action]!} collapsible={false} /> : null;
  const editorNode = editing && metaReady ? (
    <div className="wb-inline-editor" onClick={(e) => e.stopPropagation()}>
      <TextInput
        label="项目中文备注"
        isLabelHidden
        value={noteDraft}
        onChange={setNoteDraft}
        placeholder="写一句中文备注（如：上次停在哪个功能 / 用途）"
        size="sm"
        hasClear
      />

      <SegmentedControl
        value={statusDraft}
        onChange={(v) => setStatusDraft(v as RepoStatus | 'none')}
        label="项目状态"
        size="sm"
        layout="fill"
      >
        <SegmentedControlItem value="none" label="无状态" />
        <SegmentedControlItem value="active" label="进行中" />
        <SegmentedControlItem value="maintaining" label="维护中" />
        <SegmentedControlItem value="shipped" label="已定版" />
        <SegmentedControlItem value="archived" label="归档" />
      </SegmentedControl>

      <div className="wb-editor-row">
        <span className="wb-folder-pill" title={localPathDraft || '未绑定本地目录'}>
          {localPathDraft ? `本地：${localPathDraft}` : '未绑定本地目录'}
        </span>
        <Button
          label="选目录"
          variant="secondary"
          size="sm"
          icon={<FolderOpen size={13} />}
          onClick={handlePickFolder}
        />
        {localPathDraft && <Button label="清除目录关联" variant="ghost" size="sm" onClick={() => setLocalPathDraft('')} />}
      </div>

      {cardMessage('folder')}
      <div className="wb-editor-row">
        <Button
          label="取消"
          variant="ghost"
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            setEditing(false);
          }}
        />
        <Button
          label="保存设置"
          variant="primary"
          size="sm"
          isLoading={saving}
          onClick={handleSave}
        />
      </div>
      {cardMessage('save')}
    </div>
  ) : null;

  if (listLayout === 'compact') {
    return (
      <div
        className={`wb-compact-row${isActiveUrl ? ' is-current' : ''}${isKbdFocused ? ' is-kbd-focus' : ''}`}
        data-kbd-index={kbdIndex}
        onClick={() => onOpenUrl(item.url)}
        role="button"
        tabIndex={0}
        onKeyDown={handleCardKeyDown}
      >
        <div className="wb-compact-main">
          <div className="wb-repo-title-wrap">
            {currentStatus && (
              <span title={REPO_STATUS_LABELS[currentStatus]} style={{ display: 'inline-flex' }}>
                <StatusDot
                  variant={STATUS_VARIANT[currentStatus]}
                  label={REPO_STATUS_LABELS[currentStatus]}
                />
              </span>
            )}
            <span className="wb-repo-title" title={item.description ? `${item.title} — ${item.description}` : item.title}>
              {item.title}
            </span>
            {meta?.note && (
              <span className="wb-meta" style={{ maxWidth: 130 }} title={meta.note}>
                · {meta.note}
              </span>
            )}
          </div>

          <div className="wb-compact-meta" onClick={(e) => e.stopPropagation()}>
            <span className="wb-meta">{item.language}</span>
            {item.visibilityLabel && (
              <span className="wb-vis-tag">{item.visibilityLabel}</span>
            )}
            <IconButton
              label={isPinned ? '取消置顶' : '置顶仓库'}
              tooltip={isPinned ? '取消置顶' : '置顶到最前'}
              icon={<Pin size={14} />}
              variant={isPinned ? 'secondary' : 'ghost'}
              size="sm"
              isDisabled={!metaReady || saving}
              onClick={handleTogglePin}
            />
            {meta?.localPath && (
              <IconButton
                label="在 VS Code 中打开"
                tooltip={`VS Code: ${meta.localPath}`}
                icon={<Code2 size={14} />}
                variant="ghost"
                size="sm"
                onClick={() => handleOpenVSCode(meta.localPath!)}
              />
            )}
            <IconButton
              label="备注与目录"
              tooltip="备注 / 状态 / 本地目录"
              icon={<Pencil size={14} />}
              variant={editing ? 'secondary' : 'ghost'}
              size="sm"
              isDisabled={!metaReady || saving}
              onClick={openEditor}
            />
          </div>
        </div>
        {cardMessage('pin')}
        {editorNode}
      </div>
    );
  }

  const cardContent = (
    <div className="wb-repo-card-inner">
      <div className="wb-repo-head">
        <div className="wb-repo-title-wrap">
          {currentStatus && (
            <span title={REPO_STATUS_LABELS[currentStatus]} style={{ display: 'inline-flex' }}>
              <StatusDot
                variant={STATUS_VARIANT[currentStatus]}
                label={REPO_STATUS_LABELS[currentStatus]}
              />
            </span>
          )}
          <span className="wb-repo-title" title={item.title}>
            {item.title}
          </span>
        </div>

        <div className="wb-repo-badges">
          {item.visibilityLabel && (
            <span className="wb-vis-tag">{item.visibilityLabel}</span>
          )}
          {item.showStarBadge && item.starsText && (
            <Badge
              label={item.starsText}
              icon={<Star size={12} />}
              variant="warning"
            />
          )}
        </div>
      </div>

      <div className="wb-repo-desc">{item.description}</div>

      {meta?.note && !editing && (
        <div className="wb-repo-memo">备忘：{meta.note}</div>
      )}

      <div className="wb-repo-foot">
        <div className="wb-meta-row" title={[item.language, item.metaText, item.updatedDate].filter(Boolean).join(' · ')}>
          <span>{item.language}</span>
          <span>·</span>
          <span>{item.metaText}</span>
        </div>

        <div
          className={`wb-card-actions wb-hover-actions${isPinned || editing || isActiveUrl || Boolean(meta?.localPath) ? ' is-visible' : ''}`}
          onClick={(e) => e.stopPropagation()}
        >
          <IconButton
            label={isPinned ? '取消置顶' : '置顶仓库'}
            tooltip={isPinned ? '取消置顶' : '置顶到最前'}
            icon={<Pin size={14} />}
            variant={isPinned ? 'secondary' : 'ghost'}
            size="sm"
            isDisabled={!metaReady || saving}
            onClick={handleTogglePin}
          />
          {meta?.localPath && (
            <>
              <IconButton
                label="打开本地目录"
                tooltip={`打开本地目录：${meta.localPath}`}
                icon={<FolderOpen size={14} />}
                variant="ghost"
                size="sm"
                onClick={() => handleOpenFolder(meta.localPath!)}
              />
              <IconButton
                label="在 VS Code 中打开"
                tooltip={`在 VS Code 中打开：${meta.localPath}`}
                icon={<Code2 size={14} />}
                variant="ghost"
                size="sm"
                onClick={() => handleOpenVSCode(meta.localPath!)}
              />
            </>
          )}
          <IconButton
            label="备注与目录"
            tooltip="记录中文备注、状态或绑定本地目录"
            icon={<Pencil size={14} />}
            variant={editing ? 'secondary' : 'ghost'}
            size="sm"
            isDisabled={!metaReady || saving}
            onClick={openEditor}
          />
        </div>
      </div>

      {cardMessage('pin')}
      {editorNode}
    </div>
  );

  if (surfaceStyle === 'flat') {
    return (
      <div>
        <div
          className={`wb-flat-item${isActiveUrl ? ' is-current' : ''}${isKbdFocused ? ' is-kbd-focus' : ''}`}
          data-kbd-index={kbdIndex}
          onClick={() => onOpenUrl(item.url)}
          role="button"
          tabIndex={0}
          onKeyDown={handleCardKeyDown}
        >
          {cardContent}
        </div>
        <Divider variant="subtle" />
      </div>
    );
  }

  return (
    <div
      className={`wb-repo-card${isActiveUrl ? ' is-current' : ''}${isKbdFocused ? ' is-kbd-focus' : ''}`}
      data-kbd-index={kbdIndex}
      onClick={() => onOpenUrl(item.url)}
      role="button"
      tabIndex={0}
      onKeyDown={handleCardKeyDown}
    >
      <Card padding={cardPadding} variant="default">
        {cardContent}
      </Card>
    </div>
  );
};
