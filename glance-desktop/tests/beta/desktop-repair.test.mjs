import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { EventEmitter } from 'node:events';
import { isTrustedRenderer } from '../../ipc-session.js';
import { isBetaInvokeAllowed, betaSchedulePatch } from '../../beta-ipc.js';
import { launchVSCode } from '../../local-launch.js';
import { AuditLog, safeAppendAudit } from '../../audit-log.js';
import { createBridge, startBridgeServer } from '../../../glance-github/github-bridge.mjs';
import { once } from 'node:events';
const scratch = (t) => { const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wb-desktop-repair-')); t.after(()=>fs.rmSync(dir,{recursive:true,force:true})); return dir; };

test('same existing desktop file retains strict sender and frame identity across an alias', (t) => {
  const dir=scratch(t), actualDir=path.join(dir,'actual'), aliasDir=path.join(dir,'alias');
  fs.mkdirSync(actualDir); const file=path.join(actualDir,'中文 name.html'), alias=path.join(aliasDir,'中文 name.html'); fs.writeFileSync(file,'sample');
  fs.symlinkSync(actualDir,aliasDir,process.platform === 'win32' ? 'junction' : 'dir');
  const mainFrame={url:pathToFileURL(alias).href+'#section'};
  const webContents={mainFrame}; const window={isDestroyed:()=>false,webContents};
  assert.equal(isTrustedRenderer({sender:webContents,senderFrame:mainFrame},window,file),true);
  assert.equal(isTrustedRenderer({sender:{},senderFrame:mainFrame},window,file),false);
  assert.equal(isTrustedRenderer({sender:webContents,senderFrame:{url:mainFrame.url}},window,file),false);
  mainFrame.url=pathToFileURL(file).href+'?other=1'; assert.equal(isTrustedRenderer({sender:webContents,senderFrame:mainFrame},window,file),false);
  mainFrame.url=pathToFileURL(path.join(dir,'missing.html')).href; assert.equal(isTrustedRenderer({sender:webContents,senderFrame:mainFrame},window,file),false);
});
test('current Beta IPC keeps local review and M1 access settings but has no legacy decision or MCP mutators', () => {
  for(const name of ['run-gate','abort-gate','save-gate-decision','delete-gate-history','call-mcp-tool','save-mcp-server','delete-mcp-server','probe-mcp-server','future-channel']) assert.equal(isBetaInvokeAllowed('workbench:'+name),false,name);
  for(const name of ['get-model-config','update-agent-settings','save-model-provider','delete-model-provider','set-active-model','test-model-provider','detect-local-clis','get-patrol-workspace','save-patrol-policy','save-patrol-rule','save-repo-guardrail','generate-patrol-jobs','update-maintenance-job','save-repo-meta','get-audit-log','open-folder']) assert.equal(isBetaInvokeAllowed('workbench:'+name),true,name);
  for(const hours of [0,24,168]) assert.deepEqual(betaSchedulePatch({autoPatrolHours:hours}),{autoPatrolHours:hours});
  for(const limit of [5,20,500]) assert.deepEqual(betaSchedulePatch({dailyLimit:limit}),{dailyLimit:limit});
  assert.deepEqual(betaSchedulePatch({autoPatrolHours:24,dailyLimit:40}),{autoPatrolHours:24,dailyLimit:40});
  for(const patch of [{autoPatrolHours:0,providers:[]},{autoPatrolHours:2},{dailyLimit:4},{dailyLimit:501},{dailyLimit:20.5},{dailyLimit:'20'},null,{}]) assert.throws(()=>betaSchedulePatch(patch));
});
test('editor open request succeeds only after OS accepts the direct executable spawn', async () => {
  let invoked; const folder=path.resolve(os.tmpdir(),'synthetic project');
  const start=(...args)=>{invoked=args; const c=new EventEmitter();c.unref=()=>{};queueMicrotask(()=>c.emit('spawn'));return c;};
  assert.equal(await launchVSCode(folder,{platform:'linux',isDirectory:()=>true,start}),true);
  assert.deepEqual(invoked.slice(0,2),['code',[folder]]);
  const fail=()=>{const c=new EventEmitter();queueMicrotask(()=>c.emit('error',new Error('ENOENT')));return c;};
  assert.equal(await launchVSCode(folder,{platform:'linux',isDirectory:()=>true,start:fail}),false);
  assert.equal(await launchVSCode(path.resolve(os.tmpdir(),'missing'),{platform:'linux',isDirectory:()=>false,start}),false);
});
test('local JSONL corruption is reported rather than counted as valid history', (t) => {
  const log=new AuditLog(scratch(t));const row={action:'local-refusal',ok:false,blocked:true};log.append(row);
  fs.appendFileSync(log.logPath,'null\n[]\n{"action":"incomplete"}\n{broken\n');const report=log.read();assert.equal(report.items.length,1);assert.equal(report.totalCount,1);assert.match(report.readError,/4 行/);
});
test('a blocked write never claims its audit was written if disk append failed', async (t) => {
  const failingLog = { append() { throw new Error('synthetic storage failure'); } };
  const failed = safeAppendAudit(failingLog, { action: 'repo_star' });
  assert.deepEqual(failed, { audited: false, warning: '本地审计日志写入失败' });
  assert.doesNotMatch(failed.warning, /synthetic storage failure/);
  const bridge = createBridge({ initialOwner: 'owner', auditLog: failingLog, runGhRaw: async () => { throw new Error('must not call gh'); } });
  const server = startBridgeServer(bridge, { host: '127.0.0.1', port: 0, sessionToken: 'synthetic-session', autoWarmup: false });
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/parts/star`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Workbench-Session-Token': 'synthetic-session' },
    body: JSON.stringify({ fullName: 'owner/demo', star: true }),
  });
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.code, 'WRITE_FORBIDDEN');
  assert.equal(body.auditedByBridge, false);
  assert.match(body.auditWarning, /日志写入失败/);
});
test('damaged active patrol usage is surfaced and never replaced by a zero/default write', async (t) => {
  const { AgentEngine }=await import('../../agent-engine.js');const dir=scratch(t), file=path.join(dir,'agent-usage.json');const bad='{"calls": DEMO7}';fs.writeFileSync(file,bad);
  const engine=new AgentEngine(dir);assert.throws(()=>engine.recordPatrolTime(),/原文件未改动/);
  assert.equal(fs.readFileSync(file,'utf8'),bad);assert.equal(fs.existsSync(file+'.bak'),false);
  const config=engine.getPublicModelConfig();assert.match(config.readError,/agent-usage/);assert.doesNotMatch(config.readError,/DEMO7/);
});
test('Beta patrol settings never rewrite or back up legacy model credentials', async (t) => {
  const {readBetaSettings,saveBetaSettings}=await import('../../beta-settings.js');const dir=scratch(t),legacy=path.join(dir,'ai-models.json');
  const original='{"providers":[{"apiKey":"SYNTHETIC_ONLY"}],"autoPatrolHours":24}';fs.writeFileSync(legacy,original);
  assert.deepEqual(readBetaSettings(dir,24),{autoPatrolHours:24,mcpLocalActionsEnabled:false});saveBetaSettings(dir,{autoPatrolHours:168});
  assert.deepEqual(readBetaSettings(dir,24),{autoPatrolHours:168,mcpLocalActionsEnabled:false});assert.equal(fs.readFileSync(legacy,'utf8'),original);assert.equal(fs.existsSync(legacy+'.bak'),false);
  assert.throws(()=>saveBetaSettings(dir,{autoPatrolHours:0,providers:[]}),/无效配置/);
  saveBetaSettings(dir,{mcpLocalActionsEnabled:true});
  assert.deepEqual(readBetaSettings(dir,24),{autoPatrolHours:168,mcpLocalActionsEnabled:true});
  assert.equal(fs.readFileSync(legacy,'utf8'),original);
});
