const GITHUB_HOSTS = new Set([
  'github.com',
  'gist.github.com',
  'github.dev',
  'raw.githubusercontent.com',
  'codeload.github.com',
]);

const OAUTH_POPUP_HOSTS = new Set([
  'accounts.google.com',
  'appleid.apple.com',
]);

function parseUrl(rawUrl) {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

function isSafeExternalUrl(rawUrl) {
  const u = parseUrl(rawUrl);
  return Boolean(u && (u.protocol === 'https:' || u.protocol === 'http:'));
}

function isGitHubUrl(rawUrl) {
  const u = parseUrl(rawUrl);
  if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return false;
  return GITHUB_HOSTS.has(u.hostname.toLowerCase());
}

function isOAuthPopupUrl(rawUrl) {
  const u = parseUrl(rawUrl);
  if (!u || u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  if (OAUTH_POPUP_HOSTS.has(host)) return true;
  return host === 'github.com' && u.pathname.startsWith('/login/oauth');
}

function resolveNavigationAction(rawUrl, isMainFrame = true) {
  if (rawUrl === 'about:blank' || isGitHubUrl(rawUrl) || isOAuthPopupUrl(rawUrl)) {
    return { preventDefault: false, openExternal: false };
  }
  return {
    preventDefault: true,
    openExternal: Boolean(isMainFrame) && isSafeExternalUrl(rawUrl),
  };
}

module.exports = {
  GITHUB_HOSTS,
  OAUTH_POPUP_HOSTS,
  isSafeExternalUrl,
  isGitHubUrl,
  isOAuthPopupUrl,
  resolveNavigationAction,
};
