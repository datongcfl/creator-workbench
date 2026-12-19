import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { AgentEngine } = require('../../agent-engine');
const { writeReposIndex, readMemoryFile, indexedRepoPrivacy } = require('../../account-memory');
const { readBetaSettings, saveBetaSettings, saveBoundMcpAuthorization, readBoundMcpAuthorization } = require('../../beta-settings');
const { effectiveMcpAuthorization } = require('../../access-boundary');
function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-pr02-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test('PR02 private normalized repos regenerate only their owning account index', t => {
  const dir = scratch(t);
  const original = writeReposIndex(dir, '101', [{ id: 21, name: 'old', private: false }]);
  const rebuilt = writeReposIndex(dir, '101', [{ id: 21, name: 'old', isPrivate: true }, { id: 22, name: 'public', isPrivate: false },
    { id: 23, name: 'unknown' }, { id: 24, name: 'contradiction', isPrivate: false, private: true }]);
  assert.deepEqual(rebuilt.items.map(r => r.isPrivate), [true, false, null, true]);
  assert.equal(indexedRepoPrivacy({version:1}, original.items[0]), null);
  assert.deepEqual(readMemoryFile(dir,'101','reposIndex'), rebuilt);
  assert.deepEqual(readMemoryFile(dir,'202','reposIndex').items, []);
});
test('PR02 local MCP permission is not inherited from an unbound legacy switch or another account', t => {
  const dir = scratch(t);
  saveBetaSettings(dir, {autoPatrolHours:24, mcpLocalActionsEnabled: true});
  assert.equal(readBoundMcpAuthorization(dir, '101'), false);
  assert.throws(() => saveBoundMcpAuthorization(dir, null, true), /账号/);
  saveBoundMcpAuthorization(dir, '101', true);
  const policy = {allowOutboundLocalMcpActions: true};
  const live = {appRunning:true, appPid:process.pid, account:{bound:true, accountId:'101', stopped:false}, mcpLocalActionsEnabled:true};
  assert.equal(readBoundMcpAuthorization(dir,'101'), true);
  assert.equal(readBoundMcpAuthorization(dir,'202'), false);
  assert.equal(effectiveMcpAuthorization(dir, live, policy), true);
  for (const snapshot of [{...live,appRunning:false},{...live,appPid:undefined},{...live,mcpLocalActionsEnabled:false},
    {...live,account:{...live.account,bound:false}}, {...live,account:{...live.account,accountId:'202'}}, {...live,account:{...live.account,stopped:true}}]) {
    assert.equal(effectiveMcpAuthorization(dir,snapshot,policy), false);
  }
  saveBoundMcpAuthorization(dir,'101',false);
  assert.equal(effectiveMcpAuthorization(dir,live,policy),false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'beta-settings.json'))).autoPatrolHours,24);
});
test('PR02 model config honors the engine actually selected at use time, including legacy/default and restart', t => {
  const dir = scratch(t), file = path.join(dir, 'ai-models.json');
  const cli = id => ({id,name:id,kind:'cli',command:'synthetic',args:[],model:id});
  fs.writeFileSync(file,JSON.stringify({activeId:'missing',providers:[cli('one'),cli('two')]}));
  const model = new AgentEngine(dir);
  assert.equal(model.getActiveProvider().id,'one');
  assert.equal(model.getPublicModelConfig().activeId,'one');
  assert.throws(()=>model.setActiveModel('missing'),/引擎不存在/);
  assert.equal(model.setActiveModel('two').activeId,'two');
  const restarted = new AgentEngine(dir);
  assert.equal(restarted.getPublicModelConfig().activeId,'two');
  assert.equal(restarted.getActiveProvider().id,'two');
});

test('PR02 grants are independent across A enable, B enable, B revoke and reopen', t => {
  const dir = scratch(t), file = path.join(dir, 'beta-settings.json');
  const historical = {autoPatrolHours:168, mcpLocalActionsEnabled:true, mcpAccountId:'101'};
  fs.writeFileSync(file, JSON.stringify(historical));
  assert.equal(readBoundMcpAuthorization(dir,'101'),true);
  assert.equal(readBoundMcpAuthorization(dir,'202'),false);
  saveBoundMcpAuthorization(dir,'202',true);
  assert.equal(readBoundMcpAuthorization(dir,'101'),true);
  assert.equal(readBoundMcpAuthorization(dir,'202'),true);
  saveBoundMcpAuthorization(dir,'202',false);
  assert.equal(readBoundMcpAuthorization(dir,'101'),true);
  assert.equal(readBoundMcpAuthorization(dir,'202'),false);
  const saved = JSON.parse(fs.readFileSync(file,'utf8'));
  for (const [key, value] of Object.entries(historical)) assert.equal(saved[key], value, key);
  assert.deepEqual(saved.mcpAuthorizationByAccount, {'101':true, '202':false});
  saveBoundMcpAuthorization(dir,'101',false);
  assert.equal(readBoundMcpAuthorization(dir,'101'),false);
});

test('PR02 transient missing CLI proof is not a known account switch and reports same-account recovery', async () => {
  const { createAccountSession } = require('../../account-session');
  const { GhReadError } = require('../../first-run-status');
  let identity = {id:101,login:'alpha'}, failure = null, stops = 0;
  const observed = [];
  const session = createAccountSession(async () => {
    if (failure) throw new GhReadError(failure);
    return identity;
  }, () => stops++, result => observed.push(result));
  await session.verify();
  for (const code of ['GH_UNAVAILABLE','GH_NOT_LOGGED_IN','GH_AUTH_REJECTED']) {
    failure = code;
    await assert.rejects(session.verify(), { code });
    assert.equal(session.current.id, '101');
    assert.equal(observed.at(-1)?.verified, false);
    assert.equal(stops, 0);
    failure = null;
    assert.equal((await session.verify()).id,'101');
    assert.deepEqual(observed.at(-1), {verified:true,accountId:'101',owner:'alpha'});
  }
  identity = {id:202,login:'other'};
  await assert.rejects(session.verify(), { code:'GH_ACCOUNT_CHANGED' });
  assert.equal(stops,1);
});

test('PR06 explicitly disabled cadence survives account saves and reload even with an older active cadence', t => {
  const dir = scratch(t);
  fs.writeFileSync(path.join(dir, 'ai-models.json'), JSON.stringify({ autoPatrolHours: 168, providers: [] }));
  assert.equal(readBetaSettings(dir).autoPatrolHours, 168);
  saveBetaSettings(dir, { autoPatrolHours: 0 });
  saveBoundMcpAuthorization(dir, '101', true);
  saveBoundMcpAuthorization(dir, '202', true);
  saveBoundMcpAuthorization(dir, '202', false);
  assert.equal(readBetaSettings(dir).autoPatrolHours, 0);
  assert.equal(readBoundMcpAuthorization(dir, '101'), true);
  assert.equal(readBoundMcpAuthorization(dir, '202'), false);
});
