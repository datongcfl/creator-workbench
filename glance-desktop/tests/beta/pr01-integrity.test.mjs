import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const desktop = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const memory = require('../../account-memory');
const { AgentEngine } = require('../../agent-engine');
const { readBetaSettings, saveBetaSettings } = require('../../beta-settings');
function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-pr01-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  return dir;
}
function worker(code, args = []) {
  const child = spawn(process.execPath, ['-e', code, ...args], { cwd: desktop, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let stderr = '';
  child.stderr.on('data', value => { stderr += value; });
  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`worker ${code}: ${stderr}`)));
  });
  return { child, done };
}
const awaitReady = child => new Promise((resolve, reject) => { child.once('message', resolve); child.once('exit', code => reject(new Error('worker exited before ready: '+code))); });
const writerCode = `
const fs = require('fs');
const memory = require('./account-memory');
const { saveAccountRepoMeta } = require('./account-repo-meta');
const { createManualWorkOrder } = require('./patrol-planner');
const [dir, kind, start] = process.argv.slice(1);
process.send('ready');
process.once('message', async () => {
 try {
  for (let i = 0; i < 100; i++) {
   const id = Number(start) + i;
   const key = 'repo:' + id;
   if (kind === 'parts') memory.savePartCatalogItem(dir, 101, {fullName:'fixture/part'+id, url:'https://github.com/fixture/part'+id});
   if (kind === 'policies') memory.savePatrolPolicy(dir, 101, key, { notes:'entry-'+id });
   if (kind === 'guardrails') memory.saveRepoGuardrail(dir, 101, key, { id:'rule'+id, rule:'entry-'+id });
   if (kind === 'notes') saveAccountRepoMeta(dir, 101, key, { note:'entry-'+id });
   if (kind === 'jobs') await createManualWorkOrder({userDataDir:dir, accountId:101, repo:{id,name:'repo'+id}, title:'entry-'+id, rationale:'Synthetic concurrent save', category:'feature'});
  }
  process.disconnect();
 } catch (err) { console.error(err); process.exit(1); }
});`;
for (const kind of ['notes', 'parts', 'policies', 'guardrails', 'jobs']) {
  test(`PR01 two independent processes preserve all 200 ${kind} records`, { timeout: 60000 }, async t => {
    const dir = scratch(t);
    const a = worker(writerCode, [dir, kind, '1000']);
    const b = worker(writerCode, [dir, kind, '2000']);
    await Promise.all([awaitReady(a.child), awaitReady(b.child)]);
    a.child.send('go'); b.child.send('go');
    await Promise.all([a.done, b.done]);
    const data = kind === 'notes' ? require('../../account-repo-meta').readAccountRepoMeta(dir, 101)
      : memory.readMemoryFile(dir, 101, kind);
    const rows = kind === 'notes' ? Object.entries(data) : kind === 'parts' ? data.items
      : kind === 'jobs' ? data.jobs : Object.entries(data.byRepo);
    assert.equal(rows.length, 200);
    const serialized = JSON.stringify(data);
    for (const start of [1000, 2000]) for (let i = 0; i < 100; i++) {
      assert.ok(serialized.includes(kind === 'parts' ? 'fixture/part'+(start+i) : 'entry-'+(start+i)), `missing ${start+i}`);
    }
  });
}

for (const scenario of ['temporary', 'persistent at acquisition', 'persistent after save']) {
  test(`PR01 Windows gate mkdir EPERM is bounded and honest: ${scenario}`, t => {
    const { withFileLock, writeJson } = require('../../guarded-json');
    const dir = fs.realpathSync(scratch(t));
    const file = path.join(dir, 'state.json');
    const gate = file + '.write-lock.gate';
    fs.writeFileSync(file, '{"previous":true}');
    const originalMkdir = fs.mkdirSync;
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    const denied = Object.assign(new Error('synthetic Windows sharing or permission error'), { code: 'EPERM', syscall: 'mkdir' });
    let attempts = 0;
    let saved = false;
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'win32' });
    fs.mkdirSync = function (name, ...args) {
      if (name === gate && (scenario !== 'persistent after save' || saved)) {
        attempts += 1;
        if (scenario !== 'temporary' || attempts < 3) throw denied;
      }
      return originalMkdir.call(this, name, ...args);
    };
    try {
      const save = () => withFileLock(file, () => {
        writeJson(file, { updated: true });
        saved = true;
      }, { timeoutMs: 1500 });
      if (scenario === 'temporary') {
        save();
      } else if (scenario === 'persistent at acquisition') {
        assert.throws(save, error => error === denied);
        assert.deepEqual(fs.readdirSync(dir), ['state.json']);
      } else {
        assert.throws(save, error => {
          assert.equal(error.code, 'STORAGE_COMMITTED_LOCK_ERROR');
          assert.equal(error.cause, denied);
          assert.match(error.message, /本次文件写入已保存.*EPERM/);
          return true;
        });
        assert.equal(fs.existsSync(file + '.write-lock'), true, 'failed release must not guess lock ownership');
        assert.equal(fs.existsSync(gate), false, 'must never invent a gate after failed acquisition');
      }
      assert.ok(attempts >= 2, 'exercise a bounded retry of the exact atomic mkdir');
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), scenario === 'persistent at acquisition'
        ? { previous: true } : { updated: true });
    } finally {
      fs.mkdirSync = originalMkdir;
      Object.defineProperty(process, 'platform', originalPlatform);
    }
  });
}

test('PR01 process killed after temp fsync preserves old file and next writer can recover', { timeout: 10000 }, async t => {
  const dir = scratch(t), file = path.join(dir, 'state.json');
  fs.writeFileSync(file, '{"previous":true}');
  const writer = worker(`
const fs=require('fs'); const original=fs.fsyncSync;
fs.fsyncSync=function(fd) { original(fd); process.send('ready'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000); };
require('./guarded-json').writeJson(process.argv[1],{changed:true});
`, [file]);
  const exit = new Promise(resolve => writer.child.once('exit', resolve));
  writer.done.catch(() => {});
  await awaitReady(writer.child);
  writer.child.kill('SIGKILL'); await exit;
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { previous: true });
  require('../../guarded-json').writeJson(file, { recovered: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { recovered: true });
});

test('PR01 a held writer lock fails bounded without touching the primary file', { timeout: 10000 }, async t => {
  const { withFileLock } = require('../../guarded-json');
  const dir = scratch(t), file = path.join(dir, 'state.json');
  fs.writeFileSync(file, '{"previous":true}');
  // Use the public lock primitive in another live process, not a fabricated stale lock.
  const holder = worker(`require('./guarded-json').withFileLock(process.argv[1],()=>{process.send('ready'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000);});`, [file]);
  holder.done.catch(() => {});
  await awaitReady(holder.child);
  try {
    assert.throws(() => withFileLock(file, () => assert.fail('entered live lock'), { timeoutMs: 80 }), /正在写入|写入锁/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"previous":true}');
  } finally { const exit = new Promise(resolve=>holder.child.once('exit',resolve)); holder.child.kill('SIGKILL'); await exit; }
});

for (const hours of [24, 168]) {
  test(`PR01 unrelated settings preserve legacy ${hours}-hour cadence without credential copy`, t => {
    const dir = scratch(t), legacy = path.join(dir, 'ai-models.json');
    const bytes = JSON.stringify({autoPatrolHours:hours, providers:[{apiKey:'PR01-LEGACY-SYNTHETIC'}]});
    fs.writeFileSync(legacy, bytes);
    saveBetaSettings(dir, {mcpLocalActionsEnabled:true});
    assert.equal(readBetaSettings(dir).autoPatrolHours, hours);
    assert.equal(fs.readFileSync(legacy, 'utf8'), bytes);
    assert.equal(fs.existsSync(legacy+'.bak'), false);
  });
}
const secret = 'PR01-SYNTHETIC-KEY-NO-REAL-CREDENTIAL';
const provider = {id:'demo',kind:'api',name:'demo',baseUrl:'https://example.test/v1',model:'synthetic',apiKey:secret};
for (const [label, safeStorage] of [
  ['absent', null],
  ['unavailable', {isEncryptionAvailable:()=>false, encryptString:()=>Buffer.from('x')}],
  ['plaintext backend', {isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=> 'basic_text',encryptString:()=>Buffer.from('x')}],
  ['empty ciphertext', {encryptString:()=>Buffer.alloc(0)}],
  ['throws', {encryptString:()=>{throw new Error(secret);}}],
]) {
  test(`PR01 ${label} secure storage rejects plaintext persistence`, t => {
    const dir = scratch(t), engine = new AgentEngine(dir, '', '', {safeStorage});
    let failure;
    try { engine.saveModelProvider(provider); } catch (err) { failure = err; }
    assert.ok(failure, 'must not silently save plaintext');
    assert.equal(failure.message.includes(secret), false);
    for (const name of fs.readdirSync(dir)) {
      if (fs.statSync(path.join(dir,name)).isFile()) assert.equal(fs.readFileSync(path.join(dir,name),'utf8').includes(secret), false);
    }
  });
}
const fakeStorage = {
  encryptString: text => Buffer.from('encoded:'+text),
  decryptString: bytes => bytes.toString().slice('encoded:'.length),
};
test('PR01 legacy detection is read-only; migration is explicit, preserves metadata and makes only encrypted new backup', t => {
  const dir = scratch(t), file = path.join(dir,'ai-models.json');
  const old = JSON.stringify({providers:[provider], autoPatrolHours:168, customField:{untouched:true}});
  fs.writeFileSync(file,old);
  fs.writeFileSync(file+'.bak','historical backup retained');
  const engine = new AgentEngine(dir,'','',{safeStorage:fakeStorage});
  const report = engine.inspectLegacyCredentials();
  assert.equal(report.plaintextProviders,1);
  assert.equal(JSON.stringify(report).includes(secret),false);
  assert.equal(fs.readFileSync(file,'utf8'),old);
  assert.throws(()=>engine.migrateLegacyCredentials({confirmed:false}),/确认/);
  engine.migrateLegacyCredentials({confirmed:true});
  assert.equal(engine.readModelsConfig().providers[0].apiKey,secret);
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).autoPatrolHours,168);
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')).customField,{untouched:true});
  assert.equal(fs.readFileSync(file+'.bak','utf8'),'historical backup retained');
  const backups=fs.readdirSync(dir).filter(name=>name.includes('.recovery-'));
  assert.equal(backups.length,1);
  for(const name of ['ai-models.json',...backups]) assert.equal(fs.readFileSync(path.join(dir,name),'utf8').includes(secret),false);
});
test('PR01 failed legacy migration leaves original bytes and existing backups untouched', t => {
  const dir=scratch(t),file=path.join(dir,'ai-models.json'),bytes=JSON.stringify({providers:[provider],autoPatrolHours:24});
  fs.writeFileSync(file,bytes);fs.writeFileSync(file+'.bak','existing');
  const engine=new AgentEngine(dir,'','',{safeStorage:null});
  assert.throws(()=>engine.migrateLegacyCredentials({confirmed:true}),/安全存储/);
  assert.equal(fs.readFileSync(file,'utf8'),bytes);assert.equal(fs.readFileSync(file+'.bak','utf8'),'existing');
  assert.equal(fs.readdirSync(dir).filter(name=>name.includes('.recovery-')).length,0);
});

test('PR01 existing beta cadence does not consult a damaged unused legacy config', t => {
  const dir = scratch(t);
  fs.writeFileSync(path.join(dir, 'beta-settings.json'), JSON.stringify({ autoPatrolHours: 168 }));
  fs.writeFileSync(path.join(dir, 'ai-models.json'), '{damaged');
  assert.equal(saveBetaSettings(dir, { mcpLocalActionsEnabled: true }).autoPatrolHours, 168);
});
test('PR01 normal existing ciphertext updates and legacy inventory never reveal backup keys', t => {
  const dir = scratch(t), file = path.join(dir, 'ai-models.json');
  fs.writeFileSync(file, JSON.stringify({providers:[],dailyLimit:40}));
  const backupBytes = JSON.stringify({providers:[provider]});
  fs.writeFileSync(file+'.bak', backupBytes);
  const engine = new AgentEngine(dir,'','',{safeStorage:fakeStorage});
  const report = engine.inspectLegacyCredentials();
  assert.equal(report.backups[0].plaintextProviders, 1);
  assert.equal(JSON.stringify(report).includes(secret), false);
  engine.saveModelProvider(provider);
  engine.updateAgentSettings({dailyLimit:20});
  assert.equal(engine.readModelsConfig().dailyLimit,20);
  assert.equal(engine.readModelsConfig().providers[0].apiKey,secret);
  assert.equal(fs.readFileSync(file+'.bak','utf8'), backupBytes);
  for (const name of fs.readdirSync(dir).filter(name => name !== 'ai-models.json.bak')) {
    const entry=path.join(dir,name);
    if(fs.statSync(entry).isFile()) assert.equal(fs.readFileSync(entry,'utf8').includes(secret),false);
  }
});

test('PR01 damaged legacy credentials cannot block separate authorization or reset unknown cadence', t => {
  const dir = scratch(t), file = path.join(dir, 'ai-models.json');
  fs.writeFileSync(file, '{damaged legacy');
  assert.deepEqual(saveBetaSettings(dir, { mcpLocalActionsEnabled: true }), { mcpLocalActionsEnabled: true });
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'beta-settings.json'), 'utf8'));
  assert.equal(Object.hasOwn(raw, 'autoPatrolHours'), false);
  assert.equal(require('../../beta-settings').readBetaLocalActions(dir), true);
  assert.throws(() => readBetaSettings(dir), /原文件未改动/);
  assert.equal(fs.readFileSync(file,'utf8'), '{damaged legacy');
  assert.equal(fs.existsSync(file+'.bak'), false);
  fs.writeFileSync(file, JSON.stringify({ autoPatrolHours: 168, providers: [] }));
  assert.equal(readBetaSettings(dir).autoPatrolHours, 168);
  assert.equal(saveBetaSettings(dir, { mcpLocalActionsEnabled: false }).autoPatrolHours, 168);
});

test('PR01 100-job active-first projection is identical after an action and reload while 101 persist', async t => {
  const dir=scratch(t), planner=require('../../patrol-planner');
  const first=await planner.createManualWorkOrder({userDataDir:dir,accountId:101,repo:{id:1,name:'synthetic'},title:'seed',rationale:'Synthetic projection regression',category:'feature'});
  const jobs=Array.from({length:101},(_,i)=>({...first.job,id:'projection-'+i,fingerprint:'fp-'+i,status:i===100?'accepted':'ready',createdAt:new Date(Date.UTC(2026,0,1,0,0,i)).toISOString(),updatedAt:new Date(Date.UTC(2026,0,1,0,0,i)).toISOString()}));
  memory.writeMemoryFile(dir,101,'jobs',{version:1,jobs});
  const action=planner.updateMaintenanceJob({userDataDir:dir,accountId:101,jobId:'projection-0',status:'dispatched'});
  const reload=memory.publicWorkspaceSnapshot(memory.readAccountMemory(dir,101));
  assert.equal(action.jobs.length,100);assert.equal(reload.jobs.length,100);
  assert.deepEqual(action.jobs.map(job=>job.id),reload.jobs.map(job=>job.id));
  assert.ok(reload.jobs.some(job=>job.id==='projection-0'));
  assert.equal(reload.jobs.some(job=>job.id==='projection-100'),false);
  assert.equal(memory.readMemoryFile(dir,101,'jobs').jobs.length,101);
});

test('PR01 unsupported legacy CLI credentials reject migration without losing the only recovery copy', t => {
  for (const field of ['apiKey','apiKeyEncrypted']) {
    const dir=scratch(t),file=path.join(dir,'ai-models.json');
    const bytes=JSON.stringify({providers:[{id:'legacy-cli',kind:'cli',command:'synthetic-cli',[field]:secret}],oldExtension:{keep:true}});
    fs.writeFileSync(file,bytes);fs.writeFileSync(file+'.bak',bytes);
    const engine=new AgentEngine(dir,'','',{safeStorage:fakeStorage});
    let failure;try{engine.migrateLegacyCredentials({confirmed:true});}catch(err){failure=err;}
    assert.ok(failure);assert.match(failure.message,/CLI/);assert.equal(failure.message.includes(secret),false);
    assert.equal(fs.readFileSync(file,'utf8'),bytes);assert.equal(fs.readFileSync(file+'.bak','utf8'),bytes);
    assert.equal(fs.readdirSync(dir).filter(name=>name.includes('.recovery-')).length,0);
    assert.throws(()=>engine.updateAgentSettings({dailyLimit:20}));
    assert.equal(fs.readFileSync(file,'utf8'),bytes);
  }
});
test('PR01 a crash inside the ownership coordinator fails closed without deleting an unknown lock', { timeout: 10000 }, async t => {
  const dir=scratch(t),file=path.join(dir,'state.json');
  fs.writeFileSync(file,'{"original":true}');
  const holder=worker(`
const fs=require('fs');const write=fs.writeFileSync;
fs.writeFileSync=function(file,...args){
 if(String(file).endsWith('owner.json')) {process.send('ready');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000);}
 return write.call(this,file,...args);
};
require('./guarded-json').writeJson(process.argv[1],{replacement:true});`,[file]);
  holder.done.catch(()=>{});await awaitReady(holder.child);
  const exit=new Promise(resolve=>holder.child.once('exit',resolve));holder.child.kill('SIGKILL');await exit;
  assert.throws(()=>require('../../guarded-json').withFileLock(file,()=>assert.fail('unknown coordinator bypassed'),{timeoutMs:80}),/写入锁/);
  assert.equal(fs.readFileSync(file,'utf8'),'{"original":true}');
  assert.equal(fs.existsSync(file+'.write-lock.gate'),true);
});

for (const stage of ['commit complete', 'before commit', 'commit uncertain']) {
  test(`PR01 crashed waiting writer does not misreport ${stage} during owner cleanup`, { timeout: 20000 }, async t => {
    const dir = scratch(t), file = path.join(dir, 'state.json');
    fs.writeFileSync(file, '{"original":true}');
    const owner = worker(`
const fs = require('node:fs');
const { withFileLock, writeJson } = require('./guarded-json');
const [file, barrier, stage] = process.argv.slice(1);
const sleep = new Int32Array(new SharedArrayBuffer(4));
const rename = fs.renameSync;
function waitForCrashedWaiter() {
  process.send('ready');
  const end = Date.now() + 10000;
  while (!fs.existsSync(barrier) && Date.now() < end) Atomics.wait(sleep, 0, 0, 10);
  if (!fs.existsSync(barrier)) throw new Error('fixture synchronization timed out');
}
try {
  withFileLock(file, () => {
    if (stage === 'before commit') { waitForCrashedWaiter(); throw new Error('synthetic validation error'); }
    if (stage === 'commit uncertain') {
      fs.renameSync = (...args) => {
        rename(...args); waitForCrashedWaiter();
        throw Object.assign(new Error('synthetic indeterminate rename'), { code: 'EIO' });
      };
      writeJson(file, { updated: true });
    } else {
      writeJson(file, { updated: true });
      waitForCrashedWaiter();
    }
  }, { timeoutMs: 2000 });
  process.send({ code: 'UNEXPECTED_SUCCESS' });
} catch (e) { process.send({ code: e.code, message: e.message }); }
process.disconnect();`, [file, path.join(dir, 'waiter-exited'), stage]);
    await awaitReady(owner.child);
    const answer = awaitReady(owner.child);
    const waiter = worker(`
const fs = require('node:fs');
const original = fs.readFileSync;
fs.readFileSync = (file, ...args) => {
  if (String(file).endsWith('owner.json')) {
    process.send('ready');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
  }
  return original(file, ...args);
};
require('./guarded-json').writeJson(process.argv[1], { unexpected: true });`, [file]);
    waiter.done.catch(() => {});
    await awaitReady(waiter.child);
    const exit = new Promise(resolve => waiter.child.once('exit', resolve));
    waiter.child.kill('SIGKILL');
    await exit;
    fs.writeFileSync(path.join(dir, 'waiter-exited'), 'done');
    const outcome = await answer;
    await owner.done;
    assert.equal(fs.existsSync(file + '.write-lock.gate'), true);
    assert.equal(fs.existsSync(file + '.write-lock'), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), stage === 'before commit' ? { original: true } : { updated: true });
    if (stage === 'commit complete') {
      assert.equal(outcome.code, 'STORAGE_COMMITTED_LOCK_ERROR');
      assert.match(outcome.message, /已保存/);
      assert.doesNotMatch(outcome.message, /未改动|请重试/);
    } else if (stage === 'before commit') {
      assert.equal(outcome.code, 'STORAGE_LOCK_ERROR');
      assert.match(outcome.message, /未提交/);
      assert.doesNotMatch(outcome.message, /已保存/);
    } else {
      assert.equal(outcome.code, 'STORAGE_WRITE_UNCERTAIN');
      assert.match(outcome.message, /无法确认/);
      assert.doesNotMatch(outcome.message, /已保存|未改动/);
    }
    assert.match(outcome.message, /核对/);
  });
}

test('PR01 desktop IPC serializer preserves distinct storage outcomes for the renderer', () => {
  const main = fs.readFileSync(path.join(desktop, 'main.js'), 'utf8');
  const helper = main.slice(main.indexOf('function toSerializableIpcError'), main.indexOf('async function bridgeJsonRaw'));
  const { StorageReadError } = require('../../guarded-json');
  const serialize = new Function('StorageReadError', `${helper}\nreturn toSerializableIpcError;`)(StorageReadError);
  for (const code of ['STORAGE_BUSY', 'STORAGE_COMMITTED_LOCK_ERROR', 'STORAGE_LOCK_ERROR', 'STORAGE_WRITE_UNCERTAIN']) {
    const message = '合成写入阶段证据';
    const wrapped = serialize(Object.assign(new Error(message), { code }), 'PARTS_SAVE_FAILED');
    assert.equal(wrapped.code, code);
    assert.equal(wrapped.message, `${code}|${message}`);
  }
});

test('PR01 rejected work order reports partially saved feedback when the job file is busy', { timeout: 25000 }, async t => {
  const dir = scratch(t), planner = require('../../patrol-planner');
  const userData = { userDataDir: dir, accountId: 101 };
  const { job } = await planner.createManualWorkOrder({
    ...userData, repo: { id: 1, name: 'fixture' }, title: 'Fixture order', rationale: 'Synthetic review feedback', category: 'feature',
  });
  planner.updateMaintenanceJob({ ...userData, jobId: job.id, status: 'dispatched' });
  const jobFile = memory.memoryFilePath(dir, 101, 'jobs');
  const previousJobBytes = fs.readFileSync(jobFile, 'utf8');
  const holder = worker(`require('./guarded-json').withFileLock(process.argv[1], () => {
    process.send('ready');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
  });`, [jobFile]);
  holder.done.catch(() => {});
  await awaitReady(holder.child);
  try {
    const feedback = '保留紧急维护红线';
    assert.throws(() => planner.updateMaintenanceJob({
      ...userData, jobId: job.id, status: 'rejected', feedbackNote: feedback, promoteToGuardrail: true,
    }), err => {
      assert.equal(err.code, 'STORAGE_WRITE_UNCERTAIN');
      assert.equal(err.cause?.code, 'STORAGE_BUSY');
      assert.match(err.message, /已保存/);
      assert.match(err.message, /未能确认全部保存/);
      assert.match(err.message, /刷新核对/);
      assert.match(err.message, /不要直接重试/);
      assert.doesNotMatch(err.message, /未提交文件|原文件未改动/);
      const main = fs.readFileSync(path.join(desktop, 'main.js'), 'utf8');
      const helper = main.slice(main.indexOf('function toSerializableIpcError'), main.indexOf('async function bridgeJsonRaw'));
      const serialize = new Function('StorageReadError', `${helper}\nreturn toSerializableIpcError;`)(memory.StorageReadError);
      const serialized = serialize(err, 'JOB_UPDATE_FAILED');
      assert.equal(serialized.code, 'STORAGE_WRITE_UNCERTAIN');
      assert.equal(serialized.message, err.message);
      return true;
    });
    assert.equal(fs.readFileSync(jobFile, 'utf8'), previousJobBytes);
    assert.equal(memory.readMemoryFile(dir, 101, 'jobs').jobs[0].status, 'dispatched');
    assert.deepEqual(memory.readMemoryFile(dir, 101, 'guardrails').byRepo['repo:1'].map(row => row.rule), [feedback]);
    assert.equal(fs.existsSync(path.join(path.dirname(jobFile), '.transaction.write-lock')), false);
    assert.equal(fs.existsSync(jobFile + '.write-lock'), true);
  } finally {
    const exit = new Promise(resolve => holder.child.once('exit', resolve));
    holder.child.kill('SIGKILL');
    await exit;
  }
});
