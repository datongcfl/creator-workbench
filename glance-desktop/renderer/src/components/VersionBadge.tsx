import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import type { BuildInfo, RepoVersionCheck } from '../types';

function dotTone(check: RepoVersionCheck | null, info: BuildInfo | null): 'green' | 'yellow' | 'gray' {
  const dirty = check?.dirty ?? info?.dirty ?? false;
  if (dirty) return 'yellow';
  if (check?.status === 'synced') return 'green';
  if (check?.status === 'behind') return 'yellow';
  return 'gray';
}

function statusLabel(check: RepoVersionCheck | null, info: BuildInfo | null): string {
  const dirty = check?.dirty ?? info?.dirty ?? false;
  if (!check) return '尚未检查远端';
  if (check.status === 'synced') return dirty ? '与远端同步（本地有未提交改动）' : '已与远端同步';
  if (check.status === 'behind') {
    const behind = check.behindBy ?? 0;
    const base = behind > 0 ? `落后远端 ${behind} 个提交` : '落后远端';
    return dirty ? `${base}（本地有未提交改动）` : base;
  }
  return dirty ? '远端状态未知（本地有未提交改动）' : '远端状态未知';
}

export const VersionBadge: React.FC = () => {
  const [buildInfo, setBuildInfo] = useState<BuildInfo | null>(null);
  const [check, setCheck] = useState<RepoVersionCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [open, setOpen] = useState(false);

  const runCheck = useCallback(async () => {
    if (typeof window.workbenchAPI.checkRepoVersion !== 'function') return;
    setChecking(true);
    try {
      const result = await window.workbenchAPI.checkRepoVersion();
      setCheck(result);
    } catch {
      setCheck(null);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    if (typeof window.workbenchAPI.getBuildInfo === 'function') {
      window.workbenchAPI.getBuildInfo()
        .then((info) => { if (active) setBuildInfo(info); })
        .catch(() => {});
    }
    void runCheck();
    return () => { active = false; };
  }, [runCheck]);

  const version = check?.version ?? buildInfo?.version ?? '0.0.0';
  const shortSha = check?.commit ?? buildInfo?.commit ?? 'unknown';
  const branch = check?.branch ?? buildInfo?.branch ?? 'unknown';
  const builtAt = check?.builtAt ?? buildInfo?.builtAt ?? '';
  const dirty = check?.dirty ?? buildInfo?.dirty ?? false;
  const tone = dotTone(check, buildInfo);
  const label = `v${version} · ${shortSha}`;

  return (
    <footer className="wb-version-footer" data-testid="version-footer">
      {open && (
        <div className="wb-version-popover" role="dialog" aria-label="构建与版本详情" data-testid="version-popover">
          <div className="wb-version-popover-row">
            <span>版本</span>
            <strong>v{version}</strong>
          </div>
          <div className="wb-version-popover-row">
            <span>提交</span>
            <code>{check?.commitFull ? check.commitFull.slice(0, 12) : shortSha}</code>
          </div>
          <div className="wb-version-popover-row">
            <span>分支</span>
            <code>{branch}{dirty ? ' *' : ''}</code>
          </div>
          <div className="wb-version-popover-row">
            <span>远端对比</span>
            <span>{statusLabel(check, buildInfo)}</span>
          </div>
          {builtAt && (
            <div className="wb-version-popover-row">
              <span>构建时间</span>
              <span>{builtAt.replace('T', ' ').slice(0, 19)}Z</span>
            </div>
          )}
          {check?.error && (
            <div className="wb-version-error">{check.error}</div>
          )}
          <div className="wb-version-actions">
            <Button
              label={checking ? '检查中…' : '重新检查'}
              variant="ghost"
              size="sm"
              isDisabled={checking}
              onClick={() => { void runCheck(); }}
            />
            {check?.compareUrl && (
              <Button
                label="查看对比"
                variant="ghost"
                size="sm"
                onClick={() => window.workbenchAPI.openGitHubUrl(check.compareUrl!)}
              />
            )}
          </div>
        </div>
      )}

      <button
        type="button"
        className="wb-version-badge"
        data-testid="version-badge"
        data-status={check?.status ?? 'unknown'}
        data-dirty={dirty ? 'true' : 'false'}
        title={`${label} — ${statusLabel(check, buildInfo)}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className={`wb-version-dot is-${tone}`} aria-hidden="true" />
        <span className="wb-version-text">{label}</span>
        {dirty && <span className="wb-version-dirty">dirty</span>}
      </button>
    </footer>
  );
};
