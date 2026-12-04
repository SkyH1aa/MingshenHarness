import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join, parse, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { acceptPolicies, assertFixtureAppPath, freePort, isolatedEnvironment, verifyIdentity } from './desktop-smoke-fixture.mjs';
import { experimentalExecutable } from './experimental-executable.mjs';

const screenshotRoot = resolve(process.env.MSH_SCREENSHOT_DIR || '.impeccable/review');
await mkdir(screenshotRoot, { recursive: true });
const screenshots = await mkdtemp(join(screenshotRoot, 'agent-selection-'));
const temporary = await mkdtemp(resolve(tmpdir(), 'mingshen-agent-selection-'));
const resultPath = resolve(screenshots, 'agent-selection-result.json');
const screenshotFiles = [];
const passed = [];
const requests = [];
const exceptions = [];
const fixtureErrors = [];
const cleanupErrors = [];
const sleep = ms => new Promise(done => setTimeout(done, ms));
const execFileAsync = promisify(execFile);
const profile = resolve(temporary, 'profile');
const requireBase = JSON.stringify(resolve('apps/desktop/package.json'));
const processIdentityExpression = `(()=>{const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
  return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:app.getAppPath(),userData:app.getPath('userData')}})()`;
let child, childExit, renderer, main, identity;
let rendererPort, startupIdentity, pausedFrameId, rendererNonce;
let startupVerified = false, mainPaused = false, ownedMain = false, ownedRenderer = false, networkGuardInstalled = false;
let failure = null, reloadCount = 0, normalExit = false, temporaryRemoved = false;
let complete = false;

function assertStartupIdentity(actual, executable, phase = 'application') {
  assert.equal(actual?.pid, child.pid, 'The main inspector must belong to the owned process');
  assert.equal(resolve(actual.executable).toLowerCase(), resolve(executable).toLowerCase());
  assert.equal(resolve(actual.cwd).toLowerCase(), resolve('apps/desktop').toLowerCase());
  assertFixtureAppPath(actual.appPath, executable, resolve('apps/desktop'), phase);
  assert.ok(actual.argv.includes('.'), 'Missing exact source application argument');
  for (const flag of [`--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`])
    assert.ok(actual.argv.includes(flag), `Missing isolated startup argument: ${flag}`);
  const local = relative(temporary, resolve(actual.userData));
  assert.ok(local && !local.startsWith('..') && !isAbsolute(local), 'Startup userData must remain under the isolated temporary root');
}

async function assertOwnedListener(port, wait = false) {
  assert.equal(process.platform, 'win32', 'This fixture requires Windows listener ownership verification');
  const deadline = Date.now() + (wait ? 45_000 : 0);
  for (;;) {
    const { stdout } = await execFileAsync('netstat.exe', ['-ano', '-p', 'tcp'], {
      windowsHide: true, timeout: 10_000, maxBuffer: 8 * 1024 * 1024,
    });
    const owners = stdout.split(/\r?\n/).flatMap(line => {
      const fields = line.trim().split(/\s+/);
      return fields[0]?.toUpperCase() === 'TCP' && fields[1]?.endsWith(`:${port}`)
        && fields[2]?.endsWith(':0') && /^\d+$/.test(fields.at(-1) || '') ? [Number(fields.at(-1))] : [];
    });
    if (owners.length) {
      assert.ok(owners.every(pid => pid === child.pid), `Port ${port} does not belong exclusively to the owned process`);
      return;
    }
    if (Date.now() >= deadline || child.exitCode !== null) throw new Error(`Owned inspector port ${port} is not listening`);
    await sleep(100);
  }
}

async function attachTarget(target, kind = 'renderer') {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map(), events = new Map();
  let sequence = 0;
  await new Promise((done, reject) => {
    socket.addEventListener('open', done, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    events.get(message.method)?.(message.params);
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Inspector.targetCrashed') exceptions.push(`${kind} target crashed`);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    message.error ? waiter.reject(new Error(message.error.message)) : waiter.done(message.result);
  });
  socket.addEventListener('close', () => {
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error(`${kind} inspector closed`)); }
    pending.clear();
    for (const waiter of events.values()) waiter.closed?.();
    events.clear();
  });
  return {
    send(method, params = {}) {
      return new Promise((done, reject) => {
        if (socket.readyState !== WebSocket.OPEN) return reject(new Error(`${kind} inspector closed`));
        const id = ++sequence;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${kind} timeout: ${method}`)); }, 30_000);
        pending.set(id, { done, reject, timer });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    async evaluate(expression) {
      const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    },
    waitEvent(method) {
      return new Promise((done, reject) => {
        const timer = setTimeout(() => { events.delete(method); reject(new Error(`${kind} event timeout: ${method}`)); }, 30_000);
        const finish = value => { clearTimeout(timer); events.delete(method); done(value); };
        finish.closed = () => { clearTimeout(timer); reject(new Error(`${kind} inspector closed before ${method}`)); };
        events.set(method, finish);
      });
    },
    close() { socket.close(); },
  };
}

async function connectOwnedMain(port) {
  await assertOwnedListener(port, true);
  const deadline = Date.now() + 45_000;
  let target;
  while (Date.now() < deadline && !target) {
    const targets = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) }).then(response => response.json()).catch(() => []);
    target = targets.find(item => item.type === 'node' && item.webSocketDebuggerUrl);
    if (!target) await sleep(100);
  }
  assert.ok(target, 'Missing owned main debugger target');
  const client = await attachTarget(target, 'main');
  try { await assertOwnedListener(port); } catch (error) { client.close(); throw error; }
  return client;
}

async function connectOwnedRenderer(oldDocument = null) {
  assert.ok(ownedMain, 'Verify the full main identity before selecting a renderer');
  await assertOwnedListener(rendererPort, true);
  const nonce = randomUUID();
  const marker = `(()=>{if(${JSON.stringify(oldDocument)}!==null&&globalThis.__agentSelectionOldDocument===${JSON.stringify(oldDocument)})return false;globalThis.__agentSelectionOwner=${JSON.stringify(nonce)};return true})()`;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const injected = await main.evaluate(`(async()=>{
        const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
        const windows=BrowserWindow.getAllWindows().filter(window=>{
          if(window.isDestroyed()||window.webContents.isLoading())return false;
          const raw=window.webContents.getURL();if(!raw)return false;const url=new URL(raw);
          return url.pathname.endsWith('/renderer/index.html')&&!url.searchParams.has('surface');
        });
        if(windows.length!==1)return false;
        return await windows[0].webContents.executeJavaScript(${JSON.stringify(marker)});
      })()`);
      if (!injected) { await sleep(100); continue; }
      const targets = await fetch(`http://127.0.0.1:${rendererPort}/json`, { signal: AbortSignal.timeout(1500) }).then(response => response.json());
      for (const target of targets) {
        if (target.type !== 'page' || !target.webSocketDebuggerUrl) continue;
        let client;
        try {
          client = await attachTarget(target);
          await assertOwnedListener(rendererPort);
          const actual = await client.evaluate('({nonce:globalThis.__agentSelectionOwner,surface:new URL(location.href).searchParams.get("surface")})');
          if (actual?.nonce !== nonce || actual.surface !== null) { client.close(); continue; }
          await client.send('Runtime.enable');
          await client.send('Page.enable');
          rendererNonce = nonce;
          ownedRenderer = true;
          return client;
        } catch { client?.close(); }
      }
    } catch {}
    await sleep(100);
  }
  throw new Error('Could not bind the main renderer to the owned Electron process');
}
const server = createServer(async (request, response) => {
  response.on('error', error => fixtureErrors.push(String(error)));
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'Agent configuration received and task completed.' })}\n\n`);
    response.end(`data: ${JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 } } })}\n\n`);
  } catch (error) {
    fixtureErrors.push(String(error.stack || error));
    if (!response.destroyed) response.destroy();
  }
});

const until = async (expression, timeout = 20000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (await renderer.evaluate(expression)) return; }
    catch (cause) { if (!/context|navigat|destroyed|reload/i.test(String(cause))) throw cause; }
    await sleep(60);
  }
  throw new Error(`Timed out: ${expression}`);
};
async function reloadPage() {
  const marker = randomUUID();
  await renderer.evaluate(`globalThis.__agentSelectionOldDocument=${JSON.stringify(marker)};true`);
  await renderer.send('Page.reload');
  renderer.close();
  renderer = undefined;
  ownedRenderer = false;
  renderer = await connectOwnedRenderer(marker);
  await until('Boolean(window.mingshen&&document.querySelector(".session-new-button"))');
  reloadCount++;
}
async function captureScreenshot(name) {
  assert.equal(await renderer.evaluate('Boolean(document.querySelector(".policy-dialog"))'), false,
    'The first-run manual must not obscure a target screenshot');
  if (name.endsWith('-en-day.png')) {
    assert.equal(await renderer.evaluate('document.documentElement.dataset.theme'), 'day',
      'English/day screenshot must use the persisted day theme');
  }
  const image = await renderer.send('Page.captureScreenshot', { format: 'png' });
  const path = resolve(screenshots, name);
  await writeFile(path, Buffer.from(image.data, 'base64'));
  screenshotFiles.push(path);
}
const profileSelectExpression = `[...document.querySelectorAll('.dialog form .field')].find(el=>el.querySelector('span')?.textContent.toLowerCase().includes('agent'))?.querySelector('select')`;
const subagentModelTriggerExpression = `document.querySelector('.settings-form-grid .model-picker__trigger[aria-label="Subagent model"]')`;
const modelButtonExpression = configId => `[...document.querySelectorAll('.model-picker__panel button.model-picker__model')].find(button=>button.dataset.modelConfigId===${JSON.stringify(configId)})`;
async function openComposerOptions() {
  await until('Boolean(document.querySelector("[data-testid=composer-options-toggle]")?.getClientRects().length)');
  await renderer.evaluate(`(()=>{const button=document.querySelector('[data-testid=composer-options-toggle]');if(button.getAttribute('aria-expanded')!=='true')button.click();return true})()`);
  await until('Boolean(document.querySelector(".composer-options:not([hidden]) .composer-agent select")?.getClientRects().length)');
}
async function openNew() {
  await until('Boolean(document.querySelector(".session-new-button"))');
  await renderer.evaluate('document.querySelector(".session-new-button").click();true');
  await until('Boolean(document.querySelector("#new-session-title"))');
}
async function choose(value) {
  await renderer.evaluate(`(()=>{const el=${profileSelectExpression};if(!el)throw new Error('Agent profile selector not found');el.value=${JSON.stringify(value)};el.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
}
async function submit(profileId) {
  const existing = (await renderer.evaluate('window.mingshen.bootstrap()')).sessions.map(s => s.id);
  await until('Boolean(document.querySelector(".dialog form button[type=submit]:not(:disabled)")?.getClientRects().length)');
  await renderer.evaluate('document.querySelector(".dialog form button[type=submit]").click();true');
  await until('!document.querySelector("#new-session-title")');
  const created = (await renderer.evaluate('window.mingshen.bootstrap()')).sessions.find(s => !existing.includes(s.id));
  assert.ok(created, 'The submitted conversation must be present in the bootstrap snapshot');
  assert.equal(created.agentProfileId, profileId);
  assert.equal(created.parentSessionId, null);
  assert.equal(created.permissionMode, 'request_approval');
  await openComposerOptions();
  await until(`document.querySelector('.composer-agent select')?.value===${JSON.stringify(profileId)}`);
  return created;
}
async function waitForRun(sessionId, runId) {
  assert.ok(runId, 'A submitted turn must return a run ID');
  const deadline = Date.now() + 60_000;
  let last;
  while (Date.now() < deadline) {
    last = await renderer.evaluate(`window.mingshen.getSessionRunState(${JSON.stringify(sessionId)})`);
    if (last?.runId === runId && ['completed', 'failed', 'interrupted', 'blocked_policy'].includes(last.status)) {
      assert.equal(last.status, 'completed', JSON.stringify(last));
      return;
    }
    await sleep(80);
  }
  throw new Error(`Run ${runId} did not settle: ${JSON.stringify(last)}`);
}
async function fillField(label, text) {
  await renderer.evaluate(`(()=>{const field=[...document.querySelectorAll('.settings-form-grid > .field')].find(el=>el.querySelector('span')?.textContent.trim()===${JSON.stringify(label)});const input=field.querySelector('input,textarea');input.focus();input.select();return true})()`);
  await renderer.send('Input.insertText', { text });
}
async function openSubagentModelPicker() {
  await renderer.evaluate(`(()=>{const button=${subagentModelTriggerExpression};if(!button)throw new Error('Subagent model picker not found');button.click();return true})()`);
  await until('Boolean(document.querySelector(".model-picker__panel"))');
}
async function chooseSubagentModel(configId) {
  await openSubagentModelPicker();
  await renderer.evaluate(`(()=>{const provider=[...document.querySelectorAll('.model-picker__panel .model-picker__provider-toggle')].find(button=>button.querySelector('strong')?.textContent.trim()==='Local Agent fixture');if(!provider)throw new Error('Fixture provider not found');if(provider.getAttribute('aria-expanded')!=='true')provider.click();return true})()`);
  await until(`Boolean(${modelButtonExpression(configId)})`);
  await renderer.evaluate(`(${modelButtonExpression(configId)}).click();true`);
  await until('!document.querySelector(".model-picker__panel")');
}

try {
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  execFileSync(process.execPath, [resolve('scripts/prepare-experimental-runtime.cjs')], { windowsHide: true, stdio: 'pipe' });
  const isolated = await isolatedEnvironment(temporary);
  const allowed = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_ARCHITEW6432', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'ALLUSERSPROFILE', 'TEMP', 'TMP', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'WORKBUDDY_CONFIG_DIR', 'ZCODE_HOME', 'CODEX_PLUS_STATE_DIR', 'DSH_HOME', 'QODER_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'MSH_EXPERIMENTAL', 'MSH_USER_DATA_DIR', 'MSH_DISABLE_AUTO_DEPENDENCIES', 'MSH_NOTIFICATION_FIXTURE']);
  const env = Object.fromEntries(Object.entries(isolated).filter(([key]) => allowed.has(key.toUpperCase())));
  const home = join(temporary, 'home');
  env.HOMEDRIVE = parse(home).root.replace(/[\/]$/, '');
  env.HOMEPATH = home.slice(env.HOMEDRIVE.length);
  const executable = experimentalExecutable();
  const mainPort = await freePort();
  rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  child = spawn(executable, [`--inspect-brk=${mainPort}`, '.', `--remote-debugging-port=${rendererPort}`, `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`, '--disable-background-networking', '--disable-sync', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1'], { cwd: resolve('apps/desktop'), env, windowsHide: true, stdio: 'ignore' });
  childExit = new Promise(done => {
    child.once('error', error => done({ error: String(error) }));
    child.once('exit', (code, signal) => done({ code, signal }));
  });
  main = await connectOwnedMain(mainPort);
  const paused = main.waitEvent('Debugger.paused');
  void paused.catch(() => {});
  await main.send('Debugger.enable');
  await main.send('Runtime.runIfWaitingForDebugger');
  pausedFrameId = (await paused).callFrames[0].callFrameId;
  mainPaused = true;
  const startup = await main.send('Debugger.evaluateOnCallFrame', { callFrameId: pausedFrameId, returnByValue: true, expression: processIdentityExpression });
  assert.ok(!startup.exceptionDetails, 'Could not read the paused startup identity');
  startupIdentity = startup.result.value;
  assertStartupIdentity(startupIdentity, executable, 'paused-loader');
  startupVerified = true;
  const localOrigin = `http://127.0.0.1:${server.address().port}`;
  const guard = await main.send('Debugger.evaluateOnCallFrame', { callFrameId: pausedFrameId, returnByValue: true, expression: `(()=>{
    if(process.pid!==${child.pid})throw new Error('Startup inspector ownership changed');
    const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${JSON.stringify(resolve('apps/desktop/package.json'))})('electron');
    const origin=${JSON.stringify(localOrigin)};
    const allowed=value=>{try{return new URL(typeof value==='string'?value:value.url).origin===origin}catch{return false}};
    globalThis.__agentSelectionOriginalFetch=fetch;
    globalThis.fetch=(input,options)=>{
      if(allowed(input))return globalThis.__agentSelectionOriginalFetch(input,options);
      const url=new URL(input instanceof Request?input.url:String(input));
      if(url.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));
      return Promise.reject(new Error('Agent selection fixture blocked a non-local fetch'));
    };
    const net=builtin('net'),connect=net.Socket.prototype.connect;
    net.Socket.prototype.connect=function(...input){
      const args=Array.isArray(input[0])?input[0]:input,raw=args[0];
      const options=typeof raw==='object'&&raw!==null?raw:{port:raw,host:args[1]};
      if(String(options.host||options.hostname)!=='127.0.0.1'||Number(options.port)!==${server.address().port})throw new Error('Agent selection fixture blocks non-local sockets');
      return connect.apply(this,input);
    };
    const deny=()=>{throw new Error('Agent selection fixture blocks non-local network')};
    builtin('tls').connect=deny;
    for(const name of ['dns','dns/promises']){const value=builtin(name);for(const key of Object.keys(value))if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny}
    builtin('module').syncBuiltinESMExports();
    electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
      {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(details,callback)=>callback({cancel:!allowed(details.url)})));
    return true;
  })()` });
  assert.ok(!guard.exceptionDetails && guard.result.value, 'Could not install the verified startup network guard');
  networkGuardInstalled = true;
  await main.send('Debugger.resume');
  mainPaused = false;
  pausedFrameId = null;
  await main.send('Debugger.disable');
  await assertOwnedListener(rendererPort, true);
  for (let attempt = 0; ; attempt++) {
    const actual = await main.evaluate(processIdentityExpression);
    assertStartupIdentity(actual, executable);
    if (resolve(actual.userData).toLowerCase() === profile.toLowerCase()
      && resolve(actual.appPath).toLowerCase() === resolve('apps/desktop').toLowerCase()) {
      assertStartupIdentity(actual, executable); identity = actual; break;
    }
    assert.ok(attempt < 599, 'The owned main process did not select its isolated profile');
    await sleep(100);
  }
  ownedMain = true;
  renderer = await connectOwnedRenderer();
  const marker = randomUUID();
  const markerScript = JSON.stringify(`globalThis.__agentSelectionOwner=${JSON.stringify(marker)};true`);
  const requireBase = JSON.stringify(resolve('apps/desktop/package.json'));
  const markOwnedWindow = `(async()=>{const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');const windows=electron.BrowserWindow.getAllWindows().filter(w=>{const url=w.webContents.getURL();return /\\/renderer\\/index\\.html(?:[?#]|$)/.test(url)&&!new URL(url).searchParams.has('surface')});for(const window of windows)await window.webContents.executeJavaScript(${markerScript});return windows.length})()`;
  let marked = false;
  for (let attempt = 0; attempt < 300 && !marked; attempt++) {
    marked = Boolean(await main.evaluate(markOwnedWindow));
    if (!marked) await sleep(100);
  }
  assert.ok(marked, 'The owned main window must be available');
  assert.equal(await renderer.evaluate('globalThis.__agentSelectionOwner'), marker, 'The renderer must belong to the owned main window');
  rendererNonce = marker;
  identity = await verifyIdentity(main, renderer, child, executable, temporary, '1.3.91');
  await acceptPolicies(renderer);
  await renderer.evaluate(`(async()=>{const p=await window.mingshen.createProvider({name:'Local Agent fixture',baseUrl:'http://127.0.0.1:${server.address().port}/v1',protocol:'openai_responses',authMode:'bearer',apiKey:'local-dummy',keyLabel:'Fixture',neverReveal:true});const result=await window.mingshen.createModel({providerId:p.id,modelId:'agent-fixture',displayName:'Agent fixture',contextWindow:128000,maxOutputTokens:4096,inputModalities:['text'],toolCalls:true,parallelToolCalls:true,reasoningLevels:[],anthropicNoneBehavior:'disabled'});await window.mingshen.createSession({providerId:p.id,modelId:result.models[0].id,title:'Agent selection',workspacePath:null,reasoningLevel:null,permissionMode:'request_approval'});for(const mcp of await window.mingshen.listMcpServers())if(mcp.enabled)await window.mingshen.setMcpServerEnabled(mcp.id,false);return true})()`);
  await reloadPage();
  const originals = await renderer.evaluate('window.mingshen.listAgentProfiles()');
  const builtinIds = ['primary','plan','general','explore','code-review','review-subagent','operations','operations-subagent','creative','brainstorm','coordinator','requirements','implementation','test','security','work-document','data','qa'].sort();
  const builtinCodeIds = builtinIds.filter(id => id !== 'work-document');
  assert.deepEqual(originals.filter(p => p.builtin).map(p => p.id).sort(), builtinIds);
  await openNew();
  assert.deepEqual(await renderer.evaluate(`[...(${profileSelectExpression})?.options??[]].map(o=>o.value).sort()`), builtinCodeIds);
  assert.equal(await renderer.evaluate(`(${profileSelectExpression})?.value`), 'primary');
  await captureScreenshot('agent-selection-zh-night.png');
  passed.push('New Code conversation lists all 17 applicable enabled defaults and still initially selects Mingshen');

  const created = [];
  for (const id of ['primary','plan','general','explore']) {
    if (created.length) await openNew();
    await choose(id); created.push(await submit(id));
  }
  passed.push('All four profiles create independent root conversations and keep their selected profile and permissions');
  for (const session of created) {
    await renderer.evaluate(`window.mingshen.updateSession({sessionId:${JSON.stringify(session.id)},title:${JSON.stringify(`Fixture ${session.agentProfileId}`)}})`);
    const before = requests.length;
    const accepted = await renderer.evaluate(`window.mingshen.sendChat({sessionId:${JSON.stringify(session.id)},text:'Check selected profile without invoking any tools.'})`);
    await waitForRun(session.id, accepted.runId);
    assert.equal(requests.length, before + 1);
    const request = requests.at(-1);
    assert.match(request.instructions, new RegExp(`"id"\\s*:\\s*"${session.agentProfileId}"`));
    assert.match(request.instructions, /"agent_depth"\s*:\s*0/);
    const tools = request.tools.map(tool => tool.name);
    if (['plan','explore'].includes(session.agentProfileId)) {
      for (const tool of ['write_file','replace_in_file','apply_patch','delete_file','run_command']) assert.ok(!tools.includes(tool), `${session.agentProfileId} unexpectedly offers ${tool}`);
    } else assert.ok(tools.includes('write_file'));
    assert.ok(tools.includes('read_file'));
  }
  passed.push('Four local model calls use the selected profile at root depth; Plan and Explore omit mutation/command tools');

  await reloadPage();
  for (const session of created) assert.equal((await renderer.evaluate('window.mingshen.bootstrap()')).sessions.find(s=>s.id===session.id).agentProfileId, session.agentProfileId);
  passed.push('The selected profiles persist after reloading the application');
  await renderer.evaluate(`document.querySelector('.desktop-caption__actions button[aria-label="中文 / English"]').click();true`);
  await until('Boolean(document.querySelector(\'.app-topbar button[aria-label="Switch to light theme"]\'))');
  await renderer.evaluate('document.querySelector(\'.app-topbar button[aria-label="Switch to light theme"]\').click();true');
  await until('document.documentElement.dataset.theme==="day"&&localStorage.getItem("mingshen.theme")==="day"');
  await openNew();
  const english = await renderer.evaluate(`[...(${profileSelectExpression})?.options??[]].map(o=>o.textContent)`);
  assert.equal(english.length, builtinCodeIds.length); assert.ok(english.some(s=>s.startsWith('Explore'))); assert.ok(english.every(s=>!/[\u4e00-\u9fff]/.test(s)));
  await captureScreenshot('agent-selection-en-day.png');
  await renderer.evaluate('document.querySelector(".dialog-scrim").click();true');
  passed.push('English/day and Chinese/night show all applicable choices with their purpose labels');

  await renderer.evaluate(`document.querySelector('.app-topbar button[aria-label="Open settings"]').click();true`);
  await until('Boolean(document.querySelector(".settings-workspace"))');
  await renderer.evaluate('[...document.querySelectorAll(".settings-nav__item")].find(el=>el.textContent.trim()==="Agent profiles").click();true');
  await until('[...document.querySelectorAll(".settings-content button")].some(el=>el.textContent.trim()==="New agent")');
  await renderer.evaluate('[...document.querySelectorAll(".settings-content button")].find(el=>el.textContent.trim()==="New agent").click();true');
  await until(`Boolean([...document.querySelectorAll('.settings-form-grid > .field')].find(el=>el.querySelector('span')?.textContent.trim()==='Type')?.querySelector('select'))`);
  const fixtureModelId = await renderer.evaluate(`window.mingshen.bootstrap().then(state=>state.providers.find(provider=>provider.name==='Local Agent fixture')?.models.find(model=>model.modelId==='agent-fixture')?.id)`);
  assert.ok(fixtureModelId, 'The local enabled model fixture must be available in Agent settings');
  const setDraftRole = async role => renderer.evaluate(`(()=>{const field=[...document.querySelectorAll('.settings-form-grid > .field')].find(el=>el.querySelector('span')?.textContent.trim()==='Type');const select=field?.querySelector('select');if(!select)return false;select.value=${JSON.stringify(role)};select.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  const hasSubagentModel = `[...document.querySelectorAll('.settings-form-grid > .field')].some(el=>el.querySelector('span')?.textContent.trim()==='Subagent model')`;
  assert.equal(await setDraftRole('primary'), true);
  await until(`!(${hasSubagentModel})`);
  assert.equal(await renderer.evaluate(hasSubagentModel), false);
  assert.equal(await setDraftRole('plan'), true);
  await until(`!(${hasSubagentModel})`);
  assert.equal(await renderer.evaluate(hasSubagentModel), false);
  assert.equal(await setDraftRole('all'), true);
  await until(hasSubagentModel);
  assert.equal(await renderer.evaluate(hasSubagentModel), true);
  assert.equal(await renderer.evaluate(`(${subagentModelTriggerExpression})?.querySelector('strong')?.textContent.trim()`), 'Use the parent conversation model');
  await chooseSubagentModel(fixtureModelId);
  assert.equal(await setDraftRole('subagent'), true);
  assert.equal(await renderer.evaluate(`(${subagentModelTriggerExpression})?.querySelector('strong')?.textContent.trim()`), 'Agent fixture');
  await openSubagentModelPicker();
  assert.equal(await renderer.evaluate(`(${modelButtonExpression(fixtureModelId)})?.getAttribute('aria-pressed')`), 'true');
  await renderer.evaluate(`(()=>{const inherit=document.querySelector('.model-picker__panel .model-picker__clear');if(!inherit)throw new Error('Parent model inheritance option not found');inherit.click();return true})()`);
  await until('!document.querySelector(".model-picker__panel")');
  assert.equal(await renderer.evaluate(`(${subagentModelTriggerExpression})?.querySelector('strong')?.textContent.trim()`), 'Use the parent conversation model');
  await chooseSubagentModel(fixtureModelId);
  passed.push('The shared Subagent model picker preserves role visibility, explicit selection and parent-model inheritance');
  await captureScreenshot('agent-submodel-editor-en-day.png');
  await fillField('Name', 'User created reviewer');
  await fillField('Description', 'Review project changes with concise evidence.');
  await fillField('System instructions', 'CUSTOM_UI_REVIEWER: Inspect the task and return useful findings.');
  await until('[...document.querySelectorAll(".settings-actions button")].some(el=>el.textContent.trim()==="Save agent"&&!el.disabled)');
  await renderer.evaluate('[...document.querySelectorAll(".settings-actions button")].find(el=>el.textContent.trim()==="Save agent").click();true');
  await until('[...document.querySelectorAll(".agent-profile-row strong")].some(el=>el.textContent==="User created reviewer")');
  const uiProfile = (await renderer.evaluate('window.mingshen.listAgentProfiles()')).find(p=>p.name==='User created reviewer');
  assert.equal(uiProfile.builtin, false); assert.equal(uiProfile.role, 'subagent');
  assert.equal(uiProfile.modelId, fixtureModelId);
  await renderer.evaluate('document.querySelector(".settings-content__header button").click();true');
  await openComposerOptions();
  assert.ok(await renderer.evaluate(`[...document.querySelector('.composer-agent select').options].some(o=>o.value===${JSON.stringify(uiProfile.id)})`));
  await openNew();
  assert.ok(await renderer.evaluate(`[...(${profileSelectExpression})?.options??[]].some(o=>o.value===${JSON.stringify(uiProfile.id)})`));
  assert.ok(await renderer.evaluate('document.querySelector(".agent-guide").textContent.includes("Review project changes with concise evidence.")'));
  await choose(uiProfile.id); const uiSession = await submit(uiProfile.id);
  passed.push('An Agent created in Settings immediately appears in both selectors and the purpose guide without restarting');

  const custom = [uiProfile];
  for (const role of ['primary','plan','all']) {
    const value = await renderer.evaluate(`window.mingshen.saveAgentProfile(${JSON.stringify({name:`Custom ${role}`,description:`Custom ${role} instructions and purpose`,role,instructions:`CUSTOM_${role.toUpperCase()}_PROFILE`,modelId:null,readOnly:role==='plan',enabled:true,hidden:role==='all',permissions:{},toolAllowlist:[]})})`);
    assert.equal(value.builtin, false); custom.push(value);
  }
  const disabled = await renderer.evaluate(`window.mingshen.saveAgentProfile(${JSON.stringify({name:'Disabled custom',description:'Must not be selectable',role:'subagent',instructions:'Disabled fixture',modelId:null,readOnly:false,enabled:false})})`);
  await reloadPage();
  await openComposerOptions();
  await openNew();
  const expectedIds = [...originals,...custom].filter(p=>p.enabled && (!p.applicableModes?.length || p.applicableModes.includes('code'))).map(p=>p.id).sort();
  assert.deepEqual(await renderer.evaluate(`[...(${profileSelectExpression})?.options??[]].map(o=>o.value).sort()`), expectedIds);
  assert.deepEqual(await renderer.evaluate('[...document.querySelector(".composer-agent select").options].map(o=>o.value).sort()'), expectedIds);
  const guide = await renderer.evaluate('document.querySelector(".agent-guide").innerText');
  for (const p of custom) assert.ok(guide.includes(p.name) && guide.includes(p.description));
  assert.ok(!guide.includes(disabled.name));
  await captureScreenshot('agent-selection-custom-en-day.png');
  await renderer.evaluate('document.querySelector(".dialog-scrim").click();true');
  passed.push('Custom primary/Plan/Subagent/all roles and @-hidden profiles appear with their descriptions; disabled profiles stay excluded');

  const customSessions = [uiSession];
  for (const p of custom.slice(1)) {
    await openNew(); await choose(p.id); customSessions.push(await submit(p.id));
  }
  for (const session of customSessions) {
    const p = custom.find(p=>p.id===session.agentProfileId);
    await renderer.evaluate(`window.mingshen.updateSession({sessionId:${JSON.stringify(session.id)},title:${JSON.stringify(`Custom fixture ${p.role}`)}})`);
    const before = requests.length;
    const accepted = await renderer.evaluate(`window.mingshen.sendChat({sessionId:${JSON.stringify(session.id)},text:'Verify the user-created profile without invoking tools.'})`);
    await waitForRun(session.id, accepted.runId);
    assert.equal(requests.length, before + 1);
    const request = requests.at(-1);
    assert.ok(request.instructions.includes(p.instructions));
    assert.ok(new RegExp(`"id"\\s*:\\s*"${p.id}"`).test(request.instructions));
    assert.match(request.instructions, /"agent_depth"\s*:\s*0/);
    const tools = request.tools.map(tool=>tool.name);
    assert.equal(tools.includes('write_file'), !p.readOnly);
  }
  await openComposerOptions();
  await renderer.evaluate(`(()=>{const select=document.querySelector('.composer-agent select');select.value=${JSON.stringify(uiProfile.id)};select.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  await until(`window.mingshen.bootstrap().then(s=>s.sessions.find(x=>x.id===${JSON.stringify(customSessions.at(-1).id)})?.agentProfileId===${JSON.stringify(uiProfile.id)})`);
  await reloadPage();
  await openComposerOptions();
  assert.equal(await renderer.evaluate('document.querySelector(".composer-agent select").value'), uiProfile.id);
  passed.push('Each custom role creates and runs an independent chat with its instructions and read-only boundary; header switching persists after reload');

  for (const original of [...originals,...custom].filter(p=>p.id!=='general')) await renderer.evaluate(`window.mingshen.saveAgentProfile(${JSON.stringify({ ...original, enabled: false })})`);
  await reloadPage();
  await openNew();
  assert.deepEqual(await renderer.evaluate(`[...(${profileSelectExpression})?.options??[]].map(o=>o.value)`), ['general']);
  assert.equal(await renderer.evaluate(`(${profileSelectExpression})?.value`), 'general');
  await submit('general');
  passed.push('Disabled profiles stay excluded and the enabled subagent profile is a valid default when Mingshen is disabled');
  assert.deepEqual(exceptions, [], 'The renderer must not throw or crash during the smoke test');
  assert.deepEqual(fixtureErrors, [], 'The local model fixture must not fail');
  complete = true;
} catch (cause) {
  failure = cause;
} finally {
  const cleanupFailure = cause => {
    cleanupErrors.push(String(cause.stack || cause));
    failure ??= cause;
  };
  let exit = null;
  if (child) {
    if (child.exitCode === null && child.signalCode === null) {
      let requested = false;
      if (ownedMain && ownedRenderer && renderer && identity) {
        try {
          const current = await main.evaluate(processIdentityExpression);
          assertStartupIdentity(current, experimentalExecutable());
          assert.equal(resolve(current.userData).toLowerCase(), profile.toLowerCase());
          assert.equal(await renderer.evaluate('globalThis.__agentSelectionOwner'), rendererNonce);
          await renderer.evaluate('setTimeout(()=>{void window.mingshen.desktopAction("quit")},100);true');
          requested = true;
        } catch {}
      }
      if (!requested && startupVerified && mainPaused && pausedFrameId) {
        try {
          const current = await main.send('Debugger.evaluateOnCallFrame', { callFrameId: pausedFrameId, returnByValue: true, expression: processIdentityExpression });
          assert.ok(!current.exceptionDetails, 'Could not recheck paused ownership before normal quit');
          assertStartupIdentity(current.result.value, experimentalExecutable(), 'paused-loader');
          const quit = await main.send('Debugger.evaluateOnCallFrame', { callFrameId: pausedFrameId, returnByValue: true, expression: `(()=>{
            if(process.pid!==${child.pid})throw new Error('Startup ownership changed before quit');
            const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${requireBase})('electron');
            if(!${networkGuardInstalled}){
              const deny=()=>{throw new Error('Agent selection fixture blocks network during shutdown')};
              globalThis.fetch=()=>Promise.reject(new Error('Agent selection fixture blocks network during shutdown'));
              builtin('net').Socket.prototype.connect=deny;builtin('tls').connect=deny;
              for(const name of ['dns','dns/promises']){const value=builtin(name);for(const key of Object.keys(value))if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny}
              builtin('module').syncBuiltinESMExports();
              electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
                {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
            }
            setTimeout(()=>electron.app.quit(),100);return true;
          })()` });
          assert.ok(!quit.exceptionDetails && quit.result.value, 'Could not guard and schedule paused normal quit');
          await main.send('Debugger.resume');
          mainPaused = false;
          pausedFrameId = null;
          requested = true;
        } catch (cause) { cleanupFailure(cause); }
      }
      if (!requested && startupVerified && !mainPaused && main) {
        try {
          const current = await main.evaluate(processIdentityExpression);
          assertStartupIdentity(current, experimentalExecutable());
          if (ownedMain) assert.equal(resolve(current.userData).toLowerCase(), profile.toLowerCase());
          await main.evaluate(`setTimeout(()=>process.getBuiltinModule('module').createRequire(${requireBase})('electron').app.quit(),100);true`);
          requested = true;
        } catch (cause) { cleanupFailure(cause); }
      }
      if (!requested) cleanupFailure(new Error('No fully verified application was available for normal quit; the owned process and fixture remain untouched'));
    }
  }
  try { renderer?.close(); main?.close(); } catch (cause) { cleanupFailure(cause); }
  if (child) {
    exit = await new Promise(done => {
      const timer = setTimeout(() => done(null), 30_000);
      childExit.then(result => { clearTimeout(timer); done(result); });
    });
    normalExit = exit?.code === 0 && !exit?.signal && !exit?.error;
    if (!exit) {
      child.unref();
      cleanupFailure(new Error(`Owned Electron did not exit naturally; retained profile at ${temporary} (PID ${child.pid})`));
    } else if (!normalExit) {
      cleanupFailure(new Error(`Owned Electron did not exit normally: ${JSON.stringify(exit)}`));
    }
  }
  try {
    server.closeAllConnections();
    if (server.listening) await new Promise(done => server.close(done));
  } catch (cause) { cleanupFailure(cause); }
  if (fixtureErrors.length && !failure) cleanupFailure(new Error(`Local fixture errors: ${JSON.stringify(fixtureErrors)}`));
  if (complete && !failure && normalExit && cleanupErrors.length === 0) {
    try {
      const local = relative(resolve(tmpdir()), temporary);
      assert.ok(local && !local.startsWith('..') && !isAbsolute(local), 'Invalid cleanup path');
      await rm(temporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 });
      temporaryRemoved = true;
    } catch (cause) { cleanupFailure(cause); }
  }
  const result = {
    passed, modelRequests: requests.length, reloadCount, screenshots: screenshotFiles,
    identity, startupIdentity, startupVerified, ownedMain, ownedRenderer, networkGuardInstalled, exceptions, fixtureErrors, normalExit, temporaryRemoved, exit, cleanupErrors,
    retainedTemporary: temporaryRemoved ? null : temporary,
    failure: failure ? String(failure.stack || failure) : null,
    methods: 'Owned temporary profile, synthetic local provider, real Electron UI and local SSE only.',
  };
  await writeFile(resultPath, JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ...result, resultPath }, null, 2));
}
if (failure) throw failure;
