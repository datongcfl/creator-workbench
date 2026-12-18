const { GhReadError } = require('./first-run-status');
function canonicalId(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  return typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? value : null;
}
function createAccountSession(readIdentity, onStop) {
  let pinned = null;
  let stopped = false;
  let initialCheck = null;
  function assertActive() { if (stopped) throw new GhReadError('GH_ACCOUNT_CHANGED'); }
  function stop() {
    if (!stopped) { stopped = true; onStop?.(); }
    assertActive();
  }
  async function verify() {
    assertActive();
    let info;
    try { info = await readIdentity(); }
    catch (err) {
      assertActive();
      if (pinned && ['GH_NOT_LOGGED_IN', 'GH_AUTH_REJECTED'].includes(err?.code)) stop();
      throw err;
    }
    assertActive();
    const id = canonicalId(info?.id);
    const login = typeof info?.login === 'string' && /^[A-Za-z0-9-]+$/.test(info.login) ? info.login : null;
    if (!id || !login) throw new GhReadError('GH_UNAVAILABLE');
    if (pinned && (pinned.id !== id || pinned.login.toLowerCase() !== login.toLowerCase())) stop();
    pinned ||= Object.freeze({ id, login });
    return pinned;
  }
  function initial() {
    assertActive();
    if (pinned) return Promise.resolve(pinned);
    if (!initialCheck) initialCheck = verify().finally(() => { initialCheck = null; });
    return initialCheck;
  }
  async function read(work) {
    // Once pinned, don't reuse an earlier check for the post-request check.
    const identity = pinned ? await verify() : await initial();
    let result;
    let failure;
    try { result = await work(identity); } catch (err) { failure = err; }
    await verify();
    if (failure) throw failure;
    return result;
  }
  return { get current() { return pinned; }, assertActive, stop, initial, verify, read };
}
async function pickFolderForAccount(check, showDialog) {
  const before = await check();
  const result = await showDialog();
  if (!result || result.canceled || !result.filePaths.length) return null;
  if (await check() !== before) throw new GhReadError('GH_ACCOUNT_CHANGED');
  return result.filePaths[0];
}
module.exports = { canonicalId, createAccountSession, pickFolderForAccount };
