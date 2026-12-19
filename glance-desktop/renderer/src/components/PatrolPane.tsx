import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { ExternalLink, FilePlus2, RefreshCw, Sparkles } from 'lucide-react';
import { patrolPresentation } from '../data-status.mjs';
import type { PatrolFinding, PatrolReport } from '../types';

interface PatrolPaneProps {
  autoPatrolHours: number;
  hasActiveModel?: boolean;
  onOpenUrl: (url: string) => void;
  onUpdateAutoPatrol: (hours: number) => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

const PRIORITY_VARIANT: Record<PatrolFinding['priority'], 'error' | 'warning' | 'info'> = {
  P0: 'error',
  P1: 'warning',
  P2: 'info',
};

export const PatrolPane: React.FC<PatrolPaneProps> = ({
  autoPatrolHours,
  hasActiveModel = false,
  onOpenUrl,
  onUpdateAutoPatrol,
  onNotify,
}) => {
  const [report, setReport] = useState<PatrolReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [deepLoading, setDeepLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const patrolRequest = useRef(0);

  const runPatrol = useCallback(async (deep = false, forceRefresh = false) => {
    const requestId = ++patrolRequest.current;
    if (deep) setDeepLoading(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await window.workbenchAPI.runPatrol(deep, forceRefresh);
      if (requestId !== patrolRequest.current) return;
      setReport(res);
      if (res.stale) {
        onNotify('GitHub 回源失败，当前展示为历史缓存', 'error');
      } else if (deep && res.aiSummary) {
        onNotify(`已完成 AI 深度巡检（${res.providerName || '默认模型'}）`);
      } else if (deep && res.aiError) {
        onNotify(res.aiError, 'error');
      }
    } catch (err) {
      if (requestId !== patrolRequest.current) return;
      setError(err instanceof Error ? err.message : '仓库巡检失败');
      onNotify(err instanceof Error ? err.message : '仓库巡检失败', 'error');
    } finally {
      if (requestId === patrolRequest.current) {
        setLoading(false);
        setDeepLoading(false);
      }
    }
  }, [onNotify]);

  useEffect(() => {
    runPatrol(false, false);
    return () => { patrolRequest.current++; };
  }, [runPatrol]);

  const handleCreateIssue = async (finding: PatrolFinding) => {
    setCreatingId(finding.id);
    try {
      const res = await window.workbenchAPI.createGitHubIssue({
        repo: finding.repo,
        title: `[巡检建议] ${finding.title}`,
        body: `**问题原因**：${finding.reason}\n\n**建议动作**：${finding.suggestion}\n\n*由工作台定期巡检自动生成*`,
      });
      if (res?.auditWarning) {
        onNotify(res.auditWarning, 'error');
      } else {
        onNotify(`已在 ${finding.repo} 创建 Issue`);
      }
      if (res.url) {
        onOpenUrl(res.url);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '创建 Issue 失败', 'error');
    } finally {
      setCreatingId(null);
    }
  };

  const presentation = patrolPresentation(report, loading, error);
  return (
    <div className="wb-pane">
      {error && <Banner status="error" title="本次巡检失败" description={error} />}
      <div className="wb-pane-head">
        <div>
          <Heading level={5} className="wb-section-heading">仓库定期巡检</Heading>
          <span className="wb-meta">
            {report
              ? `${report.stale ? '缓存时间（回源失败）：' : '上次扫描：'}${new Date(report.checkedAt).toLocaleString('zh-CN')}`
              : loading ? '正在扫描...' : '尚无成功巡检'}
          </span>
        </div>
        <div className="wb-card-actions">
          <Button
            label="立即巡检"
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={13} />}
            isLoading={loading}
            onClick={() => runPatrol(false, true)}
          />
          <Button
            label="AI 参谋"
            variant="primary"
            size="sm"
            icon={<Sparkles size={13} />}
            isLoading={deepLoading}
            isDisabled={true}
            onClick={() => runPatrol(true, true)}
          />
        </div>
      </div>

      <SegmentedControl
        value={String(autoPatrolHours)}
        onChange={(v) => onUpdateAutoPatrol(Number(v))}
        label="定时自动巡检频率"
        size="sm"
        layout="fill"
      >
        <SegmentedControlItem value="0" label="不定时（打开页扫描）" />
        <SegmentedControlItem value="24" label="每天自动" />
        <SegmentedControlItem value="168" label="每周自动" />
      </SegmentedControl>

      {report && (
        <div className="wb-kpi-grid">
          <div className="wb-kpi-btn">
            <span className="wb-kpi-num">{report.totalRepos}</span>
            <span className="wb-kpi-label">仓库</span>
          </div>
          <div className="wb-kpi-btn">
            <span className="wb-kpi-num">{report.openPrs}</span>
            <span className="wb-kpi-label">待审 PR</span>
          </div>
          <div className="wb-kpi-btn">
            <span className="wb-kpi-num">{report.openIssues}</span>
            <span className="wb-kpi-label">Issue</span>
          </div>
          <div className="wb-kpi-btn">
            <span className="wb-kpi-num">{report.urgentCount}</span>
            <span className="wb-kpi-label">P0 紧急</span>
          </div>
        </div>
      )}

      {report?.stale && (
        <Banner
          status="warning"
          title="回源失败：以下为历史缓存，并非最新巡检"
          description={report.staleError || '请检查网络或 gh 登录状态后重试'}
        />
      )}

      {report?.truncated && (
        <Banner
          status="warning"
          title="巡检只取得部分结果"
          description={report.truncationWarning || `已显示 ${report.returnedFindingsCount ?? report.findings.length} 条提示，总计 ${report.totalFindingsCount ?? '未确认'}；不能据此判断全库状态。`}
        />
      )}

      {report?.aiSummary && (
        <Banner
          status="info"
          title={`AI 巡检参谋建议（${report.providerName || '默认模型'}）`}
          description={report.aiSummary}
          collapsible={false}
        />
      )}

      {loading && !report ? (
        <div className="wb-scroll-list">
          <Skeleton height={86} radius={3} />
          <Skeleton height={86} radius={3} />
          <Skeleton height={86} radius={3} />
        </div>
      ) : !report || report.findings.length === 0 ? (
        <EmptyState
          title={presentation.title}
          description={presentation.description}
          isCompact
        />
      ) : (
        <div className="wb-scroll-list">
          {report.findings.map((f) => (
            <div key={f.id} className="wb-patrol-card">
              <Card padding={3} variant="default">
                <div className="wb-repo-card-inner">
                  <div className="wb-repo-head">
                    <span className="wb-meta">{f.repo}</span>
                    <Badge label={f.priority} variant={PRIORITY_VARIANT[f.priority]} />
                  </div>
                  <div className="wb-repo-title" style={{ whiteSpace: 'normal' }}>
                    {f.title}
                  </div>
                  <div className="wb-repo-desc">{f.reason}</div>
                  <div className="wb-repo-memo">{f.suggestion}</div>
                  <div className="wb-editor-row">
                    <Button
                      label="打开仓库"
                      variant="ghost"
                      size="sm"
                      icon={<ExternalLink size={13} />}
                      onClick={() => onOpenUrl(f.targetUrl || f.repoUrl)}
                    />
                    <Button
                      label="只读 Beta：未启用建 Issue"
                      isDisabled={true}
                      variant="secondary"
                      size="sm"
                      icon={<FilePlus2 size={13} />}
                      isLoading={creatingId === f.id}
                      onClick={() => handleCreateIssue(f)}
                    />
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
