import React, { useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Code2, FolderOpen, Pencil, Star } from 'lucide-react';
import type { RepoLocalMeta, RepoStatus } from '../types';

export interface UnifiedCardItem {
  key: string;
  title: string;
  description: string;
  url: string;
  language: string;
  metaText: string;
  visibilityLabel?: string;
  isPrivate?: boolean;
  starsText?: string;
  showStarBadge?: boolean;
}

interface RepoCardProps {
  item: UnifiedCardItem;
  meta?: RepoLocalMeta;
  isActiveUrl: boolean;
  onOpenUrl: (url: string) => void;
  onSaveMeta: (repoKey: string, nextMeta: RepoLocalMeta) => Promise<void>;
}

const STATUS_LABEL: Record<RepoStatus, string> = {
  active: '进行中',
  maintaining: '维护中',
  shipped: '已定版',
  archived: '归档',
};

const STATUS_VARIANT: Record<RepoStatus, 'success' | 'accent' | 'neutral' | 'warning'> = {
  active: 'success',
  maintaining: 'accent',
  shipped: 'neutral',
  archived: 'warning',
};

export const RepoCard: React.FC<RepoCardProps> = ({
  item,
  meta,
  isActiveUrl,
  onOpenUrl,
  onSaveMeta,
}) => {
  const [editing, setEditing] = useState(false);
  const [noteDraft, setNoteDraft] = useState(meta?.note || '');
  const [statusDraft, setStatusDraft] = useState<RepoStatus>(meta?.status || 'active');
  const [localPathDraft, setLocalPathDraft] = useState(meta?.localPath || '');
  const [saving, setSaving] = useState(false);

  const openEditor = (e: React.MouseEvent) => {
    e.stopPropagation();
    setNoteDraft(meta?.note || '');
    setStatusDraft(meta?.status || 'active');
    setLocalPathDraft(meta?.localPath || '');
    setEditing((prev) => !prev);
  };

  const handlePickFolder = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const picked = await window.workbenchAPI.pickFolder(localPathDraft || undefined);
    if (picked) {
      setLocalPathDraft(picked);
    }
  };

  const handleSave = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setSaving(true);
    try {
      await onSaveMeta(item.key, {
        note: noteDraft.trim(),
        status: noteDraft.trim() || localPathDraft.trim() || meta?.status ? statusDraft : undefined,
        localPath: localPathDraft.trim(),
      });
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const currentStatus = meta?.status;

  return (
    <div
      className={`wb-repo-card${isActiveUrl ? ' is-current' : ''}`}
      onClick={() => onOpenUrl(item.url)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpenUrl(item.url);
        }
      }}
    >
      <Card padding={3} variant="default">
        <div className="wb-repo-card-inner">
          <div className="wb-repo-head">
            <div className="wb-repo-title-wrap">
              {currentStatus && (
                <StatusDot
                  variant={STATUS_VARIANT[currentStatus]}
                  label={STATUS_LABEL[currentStatus]}
                />
              )}
              <span className="wb-repo-title" title={item.title}>
                {item.title}
              </span>
            </div>

            <div className="wb-repo-badges">
              {currentStatus && (
                <Badge label={STATUS_LABEL[currentStatus]} variant="neutral" />
              )}
              {item.visibilityLabel && (
                <Badge
                  label={item.visibilityLabel}
                  variant={item.isPrivate ? 'neutral' : 'info'}
                />
              )}
              {item.showStarBadge && item.starsText && (
                <Badge
                  label={item.starsText}
                  icon={<Star size={11} />}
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
            <div className="wb-meta">
              <span>{item.language}</span>
              <span>·</span>
              <span>{item.metaText}</span>
            </div>

            <div className="wb-card-actions" onClick={(e) => e.stopPropagation()}>
              {meta?.localPath && (
                <>
                  <Button
                    label="目录"
                    variant="ghost"
                    size="sm"
                    icon={<FolderOpen size={13} />}
                    tooltip={`打开本地目录：${meta.localPath}`}
                    onClick={() => window.workbenchAPI.openFolder(meta.localPath!)}
                  />
                  <Button
                    label="VS Code"
                    variant="ghost"
                    size="sm"
                    icon={<Code2 size={13} />}
                    tooltip={`在 VS Code 中打开：${meta.localPath}`}
                    onClick={() => window.workbenchAPI.openInVSCode(meta.localPath!)}
                  />
                </>
              )}
              <Button
                label="备注"
                variant={editing ? 'secondary' : 'ghost'}
                size="sm"
                icon={<Pencil size={12} />}
                tooltip="记录中文备注、状态或绑定本地目录"
                onClick={openEditor}
              />
            </div>
          </div>

          {editing && (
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
                onChange={(v) => setStatusDraft(v as RepoStatus)}
                label="项目状态"
                size="sm"
                layout="fill"
              >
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
              </div>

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
            </div>
          )}
        </div>
      </Card>
    </div>
  );
};
