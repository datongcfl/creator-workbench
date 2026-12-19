import React, { useEffect, useRef, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ExternalLink, Search, Sparkles, Star } from 'lucide-react';
import type { PartCandidate, PartsHuntResult, RepoItem } from '../types';

interface PartsHunterPaneProps {
  repos: RepoItem[];
  hasActiveModel?: boolean;
  onOpenUrl: (url: string) => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

const QUICK_NEEDS = [
  'Markdown 编辑器',
  '图表可视化',
  'React 组件库',
  'AI Agent 框架',
  '视频音频剪辑',
  'ESP32 界面',
];

export const PartsHunterPane: React.FC<PartsHunterPaneProps> = ({
  repos,
  hasActiveModel = false,
  onOpenUrl,
  onNotify,
}) => {
  const [targetRepoName, setTargetRepoName] = useState<string>('');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const [result, setResult] = useState<PartsHuntResult | null>(null);

  useEffect(() => () => { requestSeq.current++; }, []);
  const [starringName, setStarringName] = useState<string | null>(null);

  const handleHunt = async (customQuery?: string) => {
    const q = (customQuery ?? query).trim();
    if (!q) return;
    if (customQuery !== undefined) setQuery(customQuery);
    const requestId = ++requestSeq.current;
    setLoading(true);
    setSearchError(null);
    try {
      const targetRepo = repos.find((r) => r.name === targetRepoName);
      const res = await window.workbenchAPI.huntParts({
        query: q,
        repoContext: targetRepo
          ? {
              name: targetRepo.name,
              language: targetRepo.language,
              description: targetRepo.description,
            }
          : null,
      });
      if (requestId === requestSeq.current) setResult(res);
    } catch (err) {
      if (requestId === requestSeq.current) {
        const message = err instanceof Error ? err.message : '搜索开源配件失败';
        setSearchError(message);
        onNotify(message, 'error');
      }
    } finally {
      if (requestId === requestSeq.current) setLoading(false);
    }
  };

  const handleToggleStar = async (item: PartCandidate) => {
    setStarringName(item.fullName);
    const nextStar = !item.alreadyStarred;
    try {
      const res = await window.workbenchAPI.toggleStarPart(item.fullName, nextStar);
      setResult((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((p) =>
                p.fullName === item.fullName ? { ...p, alreadyStarred: nextStar } : p,
              ),
            }
          : prev,
      );
      if (res?.auditWarning) {
        onNotify(res.auditWarning, 'error');
      } else {
        onNotify(nextStar ? `已收藏 ${item.fullName}` : `已取消收藏 ${item.fullName}`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '收藏操作失败', 'error');
    } finally {
      setStarringName(null);
    }
  };

  return (
    <div className="wb-pane">
      <div className="wb-pane-head">
        <div>
          <Heading level={5} className="wb-section-heading">开源配件猎手</Heading>
          <span className="wb-meta">
            {hasActiveModel
              ? 'AI 将自动提炼英文关键词并评估适配度'
              : '仅搜索公开仓库；检索词发给 GitHub，不发给 AI 模型'}
          </span>
        </div>
        {hasActiveModel && <Badge label="AI 选型增强" icon={<Sparkles size={11} />} variant="info" />}
      </div>

      <select
        className="wb-select"
        aria-label="选择需要找配件的目标仓库"
        value={targetRepoName}
        onChange={(e) => setTargetRepoName(e.target.value)}
      >
        <option value="">不限仓库（自由搜 GitHub 开源配件）</option>
        {repos.map((r) => (
          <option key={r.id} value={r.name}>
            给 {r.name} 找配件（{r.language}）
          </option>
        ))}
      </select>

      <div className="wb-parts-search">
        <TextInput
          label="搜索开源配件"
          isLabelHidden
          value={query}
          onChange={setQuery}
          onEnter={() => handleHunt()}
          placeholder="输入需求，如：暗色 Markdown 编辑器"
          startIcon={<Search size={15} />}
          hasClear
          size="sm"
        />
        <Button
          label="找配件"
          variant="primary"
          size="sm"
          isLoading={loading}
          onClick={() => handleHunt()}
        />
      </div>

      <div className="wb-chip-row">
        {QUICK_NEEDS.map((tag) => (
          <button
            key={tag}
            type="button"
            className="wb-sort-chip is-active"
            onClick={() => handleHunt(tag)}
          >
            {tag}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="wb-scroll-list">
          <Skeleton height={96} radius={3} />
          <Skeleton height={96} radius={3} />
          <Skeleton height={96} radius={3} />
        </div>
      ) : searchError ? (
        <EmptyState title="配件搜索未完成" description={searchError} isCompact />
      ) : !result ? (
        <EmptyState
          title="搜索现成的开源配件"
          description="输入关键词，或点上方的常用需求。按 GitHub 返回结果展示近期活跃度和许可信息。"
          isCompact
        />
      ) : result.items.length === 0 ? (
        <EmptyState
          title="没找到匹配的开源配件"
          description={`关键词「${result.effectiveQuery}」没有返回结果，换个说法试试。`}
          isCompact
        />
      ) : (
        <div className="wb-scroll-list">
          <div className="wb-meta wb-source-status">
            检索词：{result.effectiveQuery} · 已返回 {result.items.length} 个候选
          </div>
          {result.truncated && <Banner status="warning" title="结果未完整核验" description={result.truncationWarning || '仅展示已返回的候选与收藏状态。'} />}
          {result.items.map((item) => (
            <div key={item.fullName} className="wb-part-card">
              <Card padding={3} variant="default">
                <div className="wb-repo-card-inner">
                  <div className="wb-repo-head">
                    <span className="wb-repo-title" title={item.fullName}>
                      {item.fullName}
                    </span>
                    <div className="wb-repo-badges">
                      <Badge label={item.starsText} icon={<Star size={11} />} variant="warning" />
                      {item.safeLicense && <Badge label="许可初筛" variant="success" />}
                    </div>
                  </div>
                  {item.starState === 'unknown' || item.alreadyStarred == null ? (
                    <div className="wb-meta wb-source-status">收藏状态未完整核验</div>
                  ) : null}
                  <div className="wb-repo-desc">{item.description}</div>
                  <div className="wb-repo-memo">
                    适配度（难度 {item.difficulty}）：{item.fitReason}
                  </div>
                  <div className="wb-repo-foot">
                    <span className="wb-meta">
                      {item.language} · {item.updatedText}更新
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
                        label="只读 Beta：收藏未启用"
                        isDisabled={true}
                        variant={item.alreadyStarred ? 'secondary' : 'primary'}
                        size="sm"
                        icon={<Star size={13} />}
                        isLoading={starringName === item.fullName}
                        onClick={() => handleToggleStar(item)}
                      />
                    </div>
                  </div>
                </div>
              </Card>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
