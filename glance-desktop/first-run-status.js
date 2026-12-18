// Only fixed, actionable messages cross the bridge. Never send gh stderr/stdout to the UI.
const NOTICES = Object.freeze({
  GH_ACCOUNT_CHANGED: Object.freeze({ title: 'GitHub CLI 账号已变更，已停止同步',
    message: '工作台已隐藏上一会话的数据。请确认 CLI 已切到要用的账号，再关闭并重新打开工作台。右侧 GitHub 网页登录独立，不随 CLI 切换。' }),
  GH_NOT_INSTALLED: Object.freeze({ title: '未找到 GitHub CLI（gh）',
    message: '安装 GitHub CLI，在新开的 PowerShell 中确认 gh --version 可用，然后重新启动工作台。',
    command: 'winget install --id GitHub.cli -e' }),
  GH_NOT_LOGGED_IN: Object.freeze({ title: 'GitHub CLI 尚未登录',
    message: '在 PowerShell 中登录，再点「重试同步」。右侧 GitHub 网页登录与 CLI 登录分开。',
    command: 'gh auth login --hostname github.com' }),
  GH_AUTH_REJECTED: Object.freeze({ title: 'GitHub CLI 登录未通过验证',
    message: '先检查 CLI 登录状态；若已失效，在 PowerShell 中重新登录，再点「重试同步」。右侧网页登录不替代 CLI 登录。',
    command: 'gh auth status --hostname github.com' }),
  GH_UNAVAILABLE: Object.freeze({ title: 'GitHub 数据暂不可用',
    message: '检查网络及当前 CLI 账号的 GitHub 访问权限，再点「重试同步」。这不一定是登录问题。',
    command: 'gh auth status --hostname github.com' }),
  BRIDGE_UNAVAILABLE: Object.freeze({ title: '无法连接本地工作台服务',
    message: '请重试同步；若仍失败，退出工作台后重开，并确认没有同时启动旧版。' }),
});
const hasNotice = (code) => typeof code === 'string' && Object.hasOwn(NOTICES, code);
function firstRunNotice(code, fallback = 'GH_UNAVAILABLE') {
  code = hasNotice(code) ? code : fallback;
  return { code, ...NOTICES[code] };
}
class GhReadError extends Error {
  constructor(code) { super(firstRunNotice(code).title); this.code = code; }
}
function classifyGhFailure(err) {
  if (err instanceof GhReadError) return err;
  if (err?.code === 'ENOENT') return new GhReadError('GH_NOT_INSTALLED');
  const stderr = typeof err?.stderr === 'string' ? err.stderr.slice(0, 4096).replace(/\x1b\[[0-9;]*m/g, '') : '';
  if (/(?:^|\n)\s*(?:gh:\s*)?(?:To get started with GitHub CLI, please run:\s*gh auth login\b|You are not logged into any GitHub hosts\b|You are not logged into any accounts on github\.com\b)/i.test(stderr)) {
    return new GhReadError('GH_NOT_LOGGED_IN');
  }
  if (/(?:^|\n)\s*(?:gh:\s*)?(?:HTTP 401\b|[^\n]+\(HTTP 401\))/i.test(stderr)) return new GhReadError('GH_AUTH_REJECTED');
  // A generic 403 can be permissions, rate limits, or a proxy. Do not infer logout.
  return new GhReadError('GH_UNAVAILABLE');
}
function publicBridgeFailure(err) {
  const notice = firstRunNotice(err instanceof GhReadError ? err.code : 'GH_UNAVAILABLE');
  return { code: notice.code, error: notice.title };
}
module.exports = { GhReadError, classifyGhFailure, firstRunNotice, hasNotice, publicBridgeFailure };
