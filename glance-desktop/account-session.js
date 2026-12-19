const { GhReadError } = require('./first-run-status');
function canonicalId(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  return typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? value : null;
}
function createAccountSession(readIdentity, onStop, onVerification) {
  let pinned = null;
  let stopped = false;
  let inflightVerify = null;
  let clock = 0;
  let latestVerdict = 0;
  let previousVerified = null;
  function reportVerification(startedAt, identity) {
    if (startedAt < latestVerdict || stopped) return;
    latestVerdict = startedAt;
    const verified = Boolean(identity);
    if (previousVerified === verified) return;
    previousVerified = verified;
    onVerification?.(verified ? { verified, accountId: identity.id, owner: identity.login } : { verified });
  }
  const tick = () => { clock += 1; return clock; };
  function assertActive() { if (stopped) throw new GhReadError('GH_ACCOUNT_CHANGED'); }
  function stop() {
    if (!stopped) { stopped = true; onStop?.(); }
    assertActive();
  }
  async function runVerify(startedAt) {
    assertActive();
    let info;
    try { info = await readIdentity(); }
    catch (err) {
      assertActive();
      reportVerification(startedAt, null);
      throw err;
    }
    assertActive();
    const id = canonicalId(info?.id);
    const login = typeof info?.login === 'string' && /^[A-Za-z0-9-]+$/.test(info.login) ? info.login : null;
    if (!id || !login) {
      reportVerification(startedAt, null);
      throw new GhReadError('GH_UNAVAILABLE');
    }
    if (pinned && (pinned.id !== id || pinned.login.toLowerCase() !== login.toLowerCase())) stop();
    pinned ||= Object.freeze({ id, login });
    reportVerification(startedAt, pinned);
    return pinned;
  }
  function verify({ since = 0 } = {}) {
    assertActive();
    if (inflightVerify && inflightVerify.startedAt >= since) return inflightVerify.promise;
    const startedAt = tick();
    const promise = runVerify(startedAt).finally(() => {
      if (inflightVerify?.promise === promise) inflightVerify = null;
    });
    inflightVerify = { promise, startedAt };
    return promise;
  }
  function initial() {
    assertActive();
    if (pinned) return Promise.resolve(pinned);
    return verify();
  }
  async function read(work) {
    // Once pinned, don't reuse an earlier check for the post-request check.
    const identity = pinned ? await verify() : await initial();
    let result;
    let failure;
    try { result = await work(identity); } catch (err) { failure = err; }
    const completedAt = tick();
    await verify({ since: completedAt });
    if (failure) throw failure;
    return result;
  }
  // Public parts search still refuses stopped accounts and rechecks identity after
  // the work completes (discarding the result on account switch), but avoids a
  // redundant pre-request gh spawn when the account is already pinned.
  async function readSearch(work) {
    assertActive();
    const identity = pinned || await initial();
    let result;
    let failure;
    try { result = await work(identity); } catch (err) { failure = err; }
    const completedAt = tick();
    await verify({ since: completedAt });
    if (failure) throw failure;
    return result;
  }
  return { get current() { return pinned; }, assertActive, stop, initial, verify, read, readSearch };
}
async function pickFolderForAccount(check, showDialog) {
  const before = await check();
  const result = await showDialog();
  if (!result || result.canceled || !result.filePaths.length) return null;
  if (await check() !== before) throw new GhReadError('GH_ACCOUNT_CHANGED');
  return result.filePaths[0];
}
module.exports = { canonicalId, createAccountSession, pickFolderForAccount };
