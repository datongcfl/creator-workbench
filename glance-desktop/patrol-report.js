const { randomUUID } = require('node:crypto');

// Rule-only projection shared by the dashboard batch and the standalone bridge scan.
function daysSince(iso, now) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.floor((now - ms) / 86400000));
}

function buildPatrolSnapshot(owner, reposMeta, inboxMeta, now = Date.now, { displayLimit = 24 } = {}) {
  const repos = reposMeta.data.items;
  const inbox = inboxMeta.data;
  const findings = [];

  for (const item of inbox.items) {
    const age = daysSince(item.updatedAt, now());
    const isSecurity = /安全|p0|漏洞|security|audit/i.test(item.title);
    if (isSecurity || (item.kind === 'pr' && age !== null && age >= 5)) {
      findings.push({
        id: `p0-${item.id}`,
        priority: 'P0',
        repo: item.repo,
        repoUrl: `https://github.com/${owner}/${item.repo}`,
        targetUrl: item.url,
        title: `${item.kind === 'pr' ? '长期未合 PR' : '高优安全/审计'}：#${item.number} ${item.title}`,
        reason: isSecurity
          ? '标题命中安全或 P0 优先级关键词，建议优先处置。'
          : `已等待 ${age} 天未合并，容易与后续提交产生冲突。`,
        suggestion: item.kind === 'pr' ? '前往审片收件箱查看改动并决定合并或打回。' : '查看问题详情并安排修复。',
      });
    } else {
      findings.push({
        id: `p1-${item.id}`,
        priority: 'P1',
        repo: item.repo,
        repoUrl: `https://github.com/${owner}/${item.repo}`,
        targetUrl: item.url,
        title: `待处理 ${item.kind === 'pr' ? 'PR' : 'Issue'}：#${item.number} ${item.title}`,
        reason: `${item.updatedText}更新 · 评论 ${item.commentsCount} 条。`,
        suggestion: '点进审片收件箱确认意见后一键同意或打回。',
      });
    }
  }

  for (const r of repos) {
    const age = daysSince(r.updatedAt, now());
    if (r.description === '暂无简介') {
      findings.push({
        id: `p1-desc-${r.name}`,
        priority: 'P1',
        repo: r.name,
        repoUrl: r.url,
        targetUrl: r.url,
        title: `${r.name} 缺少中文简介`,
        reason: `${r.visibilityLabel}仓库，目前 GitHub About 为空，AI 助理和外部访客难以快速理解用途。`,
        suggestion: '补充一句清晰的项目定位说明，方便后续检索与 AI 协同。',
      });
    } else if (!r.isPrivate && age !== null && age >= 14) {
      findings.push({
        id: `p2-stale-${r.name}`,
        priority: 'P2',
        repo: r.name,
        repoUrl: r.url,
        targetUrl: r.url,
        title: `公开仓库 ${r.name} 已 ${age} 天未更新`,
        reason: `当前语言 ${r.language}，近期无新提交。`,
        suggestion: '决定是继续迭代打磨成代表作，还是在 README 标注维护状态。',
      });
    }
  }

  const stale = Boolean(reposMeta.stale || inboxMeta.stale);
  const staleError =
    [reposMeta.staleError, inboxMeta.staleError].filter(Boolean).join('；') || null;
  const staleTimes = [
    reposMeta.stale ? reposMeta.fetchedAt : null,
    inboxMeta.stale ? inboxMeta.fetchedAt : null,
  ]
    .filter(Boolean)
    .sort();
  const freshTimes = [reposMeta.fetchedAt, inboxMeta.fetchedAt].filter(Boolean).sort();
  const checkedAt = stale
    ? staleTimes[0] || freshTimes[0]
    : freshTimes[freshTimes.length - 1] || new Date(now()).toISOString();

  const sourceTruncated = Boolean(reposMeta.data.truncated || inbox.truncated || reposMeta.data.partial || inbox.partial);
  const returnedFindingsCount = Math.min(findings.length, displayLimit ?? findings.length);
  const findingsTruncated = returnedFindingsCount < findings.length;
  const truncated = Boolean(sourceTruncated || findingsTruncated);
  const truncationWarning =
    [inbox.truncationWarning, reposMeta.data.truncationWarning,
      findingsTruncated ? `巡检仅展示前 ${returnedFindingsCount} 条（共 ${findings.length} 条）` : null].filter(Boolean).join('；') || null;

  const urgentCount = findings.filter((f) => f.priority === 'P0').length;
  return {
    batchId: randomUUID(),
    checkedAt,
    stale,
    staleError,
    truncated,
    sourceTruncated,
    findingsTruncated,
    truncationWarning,
    totalRepos: repos.length,
    openPrs: inbox.prCount,
    openIssues: inbox.issueCount,
    reportedOpenPrs: inbox.prTotalCount ?? null,
    reportedOpenIssues: inbox.issueTotalCount ?? null,
    urgentCount,
    totalFindingsCount: findings.length,
    returnedFindingsCount,
    findings: findings.slice(0, returnedFindingsCount),
  };
}

module.exports = { buildPatrolSnapshot };
