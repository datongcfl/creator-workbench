import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { REPO_STATUS_LABELS } from '../repo-status';
import type { LegacyRepoClaim, LegacyRepoPreview } from '../types';

const skippedReasons = {
  invalid: '来源或字段不支持',
  unmatched: '当前账号无个人仓库匹配',
  ambiguous: '存在同名或身份歧义',
  conflict: '当前仓库已有本地资料',
} as const;

export const LegacyRepoRecovery: React.FC<{
  onConfirm: (revision: string, claim: LegacyRepoClaim) => Promise<void>;
}> = ({ onConfirm }) => {
  const [preview, setPreview] = useState<LegacyRepoPreview | null>(null);
  const [selected, setSelected] = useState<LegacyRepoClaim | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const [auditError, setAuditError] = useState('');
  const mounted = useRef(true);
  const requestSeq = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requestSeq.current++;
    };
  }, []);

  async function load() {
    const requestId = ++requestSeq.current;
    setPreview(null); setSelected(null); setResult(''); setBusy(true);
    try {
      const next = await window.workbenchAPI.previewLegacyRepoMeta();
      if (!mounted.current || requestId !== requestSeq.current) return;
      setPreview(next);
    } catch (error) {
      if (!mounted.current || requestId !== requestSeq.current) return;
      setResult(error instanceof Error ? error.message : '无法读取恢复清单，请重试');
    } finally {
      if (mounted.current && requestId === requestSeq.current) setBusy(false);
    }
  }

  async function confirm() {
    if (!preview || !selected || busy) return;
    const requestId = ++requestSeq.current;
    const { revision } = preview;
    const claim = selected;
    setBusy(true); setPreview(null); setSelected(null); setResult('');
    try {
      await onConfirm(revision, claim);
      if (!mounted.current || requestId !== requestSeq.current) return;
      setResult('已恢复一条本地备注。旧文件未改动。');
    } catch (error) {
      if (!mounted.current || requestId !== requestSeq.current) return;
      setResult(error instanceof Error ? error.message : '未恢复旧备注，请重新预览');
    } finally {
      if (mounted.current && requestId === requestSeq.current) setBusy(false);
    }
  }

  async function openDataFolder() {
    setAuditError('');
    try {
      const failed = await window.workbenchAPI.showLocalDataFolder();
      if (mounted.current && failed) setAuditError('无法打开本地数据目录，请按说明手动查找。');
    } catch {
      if (mounted.current) setAuditError('无法打开本地数据目录，请按说明手动查找。');
    }
  }

  return (
    <>
      <section aria-labelledby="beta-legacy-title" className="wb-panel-section">
        <h2 id="beta-legacy-title" className="wb-panel-label">恢复旧仓库备注</h2>
        <p>旧文件只记了仓库短名，无法证明属于哪个账号。只有你确认确实属于所示 CLI 账号和仓库的条目，才选取并复制；不会覆盖任何现有本地资料，也不会发给 GitHub。</p>
        <div><Button size="sm" label="预览旧备注" onClick={load} isDisabled={busy} /></div>
        {busy && <p role="status">正在核验 CLI 账号和完整的个人仓库列表…</p>}
        {preview && <div data-testid="beta-legacy-preview">
          <p>当前 CLI 账号：<strong>{preview.owner}</strong></p>
          {preview.candidates.length === 0
            ? <p>{preview.skipped.length ? '没有可以安全匹配的旧备注。' : '未找到可预览的旧仓库备注。'}</p>
            : <ul style={{ paddingInlineStart: '1.5em', overflowWrap: 'anywhere' }}>
              {preview.candidates.map(({ legacyKey, repoKey, repoName, fields }) => <li key={legacyKey}>
                <p><strong>{preview.owner}/{repoName}</strong>（旧短名：{legacyKey.slice(5)}，仓库 ID：{repoKey.slice(5)}）</p>
                {fields.note && <p style={{ whiteSpace: 'pre-wrap' }}>备注：{fields.note}</p>}
                {fields.localPath && <p>目录：{fields.localPath}</p>}
                {fields.status && <p>状态：{REPO_STATUS_LABELS[fields.status]}</p>}
                {fields.pinned && <p>置顶：是</p>}
                <Button size="sm" aria-pressed={selected?.legacyKey === legacyKey}
                  label={`选择恢复 ${repoName}`}
                  onClick={() => setSelected({ legacyKey, repoKey })}>
                  {selected?.legacyKey === legacyKey ? '已选取此条' : '选取此条'}
                </Button>
              </li>)}
            </ul>}
          {preview.skipped.length > 0 && <details>
            <summary>跳过 {preview.skipped.length} 条（点此查看原因）</summary>
            <ul style={{ overflowWrap: 'anywhere' }}>
              {preview.skipped.map(({ legacyKey, reason }) => <li key={legacyKey}>{legacyKey}：{skippedReasons[reason]}</li>)}
            </ul>
          </details>}
          {selected && <p>确认复制到 {preview.owner}/{preview.candidates.find(row => row.legacyKey === selected.legacyKey)?.repoName}，且不改旧文件。</p>}
          <Button size="sm" label="确认恢复选中的一条" isDisabled={!selected || busy} onClick={confirm} data-testid="beta-legacy-confirm" />
        </div>}
        {result && <p role="status" data-testid="beta-legacy-result">{result}</p>}
      </section>
      <section aria-labelledby="beta-audit-title" className="wb-panel-section">
        <h2 id="beta-audit-title" className="wb-panel-label">旧审计记录（单独保留）</h2>
        <p>打开数据目录后，可在本机查看或手动复制 <code>github-audit-log.jsonl</code>。旧记录不随备注归入任何账号，工作台不重写这份存档，也不上传。</p>
        <div><Button size="sm" label="打开本地数据目录" onClick={openDataFolder} /></div>
        {auditError && <p role="status">{auditError}</p>}
      </section>
    </>
  );
};
