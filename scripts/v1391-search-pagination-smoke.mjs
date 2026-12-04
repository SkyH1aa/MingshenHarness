import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join, parse, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { removeOwnedSmokeDirectory } from './cleanup-desktop-smoke.mjs';
import { acceptPolicies, assertFixtureAppPath, freePort, isolatedEnvironment, pointerClick, verifyIdentity } from './desktop-smoke-fixture.mjs';
import { experimentalExecutable } from './experimental-executable.mjs';
import { captureNativeSmokeScreenshot, resizeOwnedSmokeViewport } from './native-smoke-viewport.mjs';
import { createOwnedWorkerDebugger } from './owned-worker-debugger.mjs';

const keepFixture = process.argv.includes('--keep-fixture');
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const evidenceRoot = resolve(process.env.MSH_SCREENSHOT_DIR || '.impeccable/review');
await mkdir(evidenceRoot, { recursive: true });
const evidence = await mkdtemp(join(evidenceRoot, 'v1391-search-pagination-'));
const temporary = await mkdtemp(join(tmpdir(), 'mingshen-search-pagination-'));
const profile = join(temporary, 'profile');
const workspace = join(temporary, 'workspace');
const resultPath = join(evidence, 'result.json');
const requireBase = JSON.stringify(resolve('apps/desktop/package.json'));
const processIdentityExpression = `(()=>{const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
  return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:app.getAppPath(),userData:app.getPath('userData')}})()`;
const q = JSON.stringify;
const sleep = ms => new Promise(done => setTimeout(done, ms));
const execFileAsync = promisify(execFile);
const passed = [];
const exceptions = [];
const fixtureErrors = [];
const cleanupErrors = [];
const screenshots = [];
const measurements = { matchingTrackedFiles: 185, maximumLiveFileRows: 0, scrollSamples: 0 };
const workerDebugger = { resumed: [] };
measurements.workerDebugger = workerDebugger;
let child, childExit, main, desktop, identity, startupIdentity, pausedFrameId, outcome, failure;
let workers;
let ownedMain = false, startupVerified = false, mainPaused = false, networkGuardInstalled = false;
let complete = false, temporaryRemoved = false, closingServer = false, searchHookInstalled = false;
let primary, matchingSession, chat, worktreeSession, worktreeRoot;
let modelRequests = 0, titleRequests = 0, searchCalls = [];
let retryKeyboard = null;

function assertStartupIdentity(actual, executable, phase = 'application') {
  assert.equal(actual?.pid, child.pid, 'The inspector must belong to the owned process');
  assert.equal(resolve(actual.executable).toLowerCase(), resolve(executable).toLowerCase());
  assert.equal(resolve(actual.cwd).toLowerCase(), resolve('apps/desktop').toLowerCase());
  assert.ok(actual.argv.includes(`--mingshen-user-data=${profile}`), 'The app profile argument differs');
  assert.ok(actual.argv.includes(`--user-data-dir=${profile}`), 'The Chromium profile argument differs');
  assertFixtureAppPath(actual.appPath, executable, resolve('apps/desktop'), phase);
  const local = relative(temporary, resolve(actual.userData));
  assert.ok(local && !local.startsWith('..') && !isAbsolute(local), 'Startup userData must remain under the isolated temporary root');
}

const server = createServer(async (request, response) => {
  response.on('error', error => { if (!closingServer) fixtureErrors.push(`Response: ${String(error)}`); });
  try {
    assert.equal(request.method, 'POST');
    assert.equal(new URL(request.url, 'http://127.0.0.1').pathname, '/v1/responses');
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      assert.ok(size <= 8 * 1024 * 1024, 'Fixture request exceeds 8 MiB');
      chunks.push(chunk);
    }
    const serialized = JSON.stringify(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    const title = /会话标题生成|conversation title/i.test(serialized);
    if (title) titleRequests++;
    else {
      assert.ok(serialized.includes('SEARCH_WORKTREE_FIXTURE'), 'Unexpected model fixture request');
      modelRequests++;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    response.write(`data: ${q({ type: 'response.output_text.delta', delta: title ? 'Search fixture' : 'Isolated worktree ready.' })}\n\n`);
    response.write(`data: ${q({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 5 } } })}\n\n`);
    response.end();
  } catch (error) {
    if (!closingServer) fixtureErrors.push(`Server: ${String(error)}`);
    if (!response.destroyed && !response.writableEnded) {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  }
});
server.on('error', error => { if (!closingServer) fixtureErrors.push(`Server: ${String(error)}`); });

async function until(check, label, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    await workers?.assertHealthy();
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      if (!/context|navigat|destroyed|reload|inspector closed/i.test(String(error))) throw error;
      lastError = error;
    }
    await sleep(80);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${String(lastError)}` : ''}`);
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
  const pending = new Map();
  const events = new Map();
  const listeners = new Map();
  let resolveClosed;
  const closed = new Promise(done => { resolveClosed = done; });
  let sequence = 0;
  await new Promise((done, reject) => {
    socket.addEventListener('open', done, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    events.get(message.method)?.(message.params);
    for (const listener of listeners.get(message.method) ?? []) listener(message.params);
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Inspector.targetCrashed') exceptions.push(`${kind} target crashed`);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    message.error ? waiter.reject(new Error(message.error.message)) : waiter.done(message.result);
  });
  socket.addEventListener('close', () => {
    if (kind === 'main') workers?.connectionClosed();
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`${kind} inspector closed`));
    }
    pending.clear();
    for (const waiter of events.values()) waiter.closed?.();
    events.clear();
    resolveClosed();
  });
  return {
    closed,
    onEvent(method, listener) {
      const active = listeners.get(method) ?? new Set();
      active.add(listener);
      listeners.set(method, active);
      return () => {
        active.delete(listener);
        if (!active.size) listeners.delete(method);
      };
    },
    send(method, params = {}) {
      return new Promise((done, reject) => {
        if (socket.readyState !== WebSocket.OPEN) return reject(new Error(`${kind} inspector closed`));
        const id = ++sequence;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 30_000);
        pending.set(id, { done, reject, timer });
        socket.send(q({ id, method, params }));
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
    const targets = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) })
      .then(response => response.json()).catch(() => []);
    target = targets.find(item => item.type === 'node' && item.webSocketDebuggerUrl);
    if (!target) await sleep(100);
  }
  assert.ok(target, 'Missing owned main debugger target');
  const client = await attachTarget(target, 'main');
  try { await assertOwnedListener(port); } catch (error) { client.close(); throw error; }
  return client;
}

async function connectOwnedPage(port) {
  assert.ok(ownedMain, 'Verify the main process before selecting a renderer');
  await assertOwnedListener(port, true);
  const nonce = randomUUID();
  const code = `(()=>{globalThis.__searchFixtureNonce=${q(nonce)};return true})()`;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const injected = await main.evaluate(`(async()=>{
        const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
        const windows=BrowserWindow.getAllWindows().filter(window=>{
          if(window.isDestroyed()||window.webContents.isLoading())return false;
          const raw=window.webContents.getURL();if(!raw)return false;const url=new URL(raw);
          return url.pathname.endsWith('/renderer/index.html')&&(url.searchParams.get('surface')||'main')==='main';
        });
        if(windows.length!==1)return false;
        return await windows[0].webContents.executeJavaScript(${q(code)});
      })()`);
      if (!injected) { await sleep(100); continue; }
      const targets = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) }).then(response => response.json());
      for (const target of targets) {
        if (target.type !== 'page' || !target.webSocketDebuggerUrl) continue;
        let client;
        try {
          client = await attachTarget(target);
          await assertOwnedListener(port);
          const actual = await client.evaluate('({nonce:globalThis.__searchFixtureNonce,surface:new URL(location.href).searchParams.get("surface")||"main"})');
          if (actual?.nonce !== nonce || actual.surface !== 'main') { client.close(); continue; }
          await client.send('Runtime.enable');
          await client.send('Page.enable');
          return client;
        } catch { client?.close(); }
      }
    } catch {}
    await sleep(100);
  }
  throw new Error('Could not bind renderer to owned Electron process');
}

const api = (name, ...args) => desktop.evaluate(`window.mingshen[${q(name)}](...${q(args)})`);
const query = selector => `document.querySelector(${q(selector)})`;
async function waitDom(expression, label, timeout) {
  return until(() => desktop.evaluate(expression), label, timeout);
}
async function key(name, code, windowsVirtualKeyCode, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp'])
    await desktop.send('Input.dispatchKeyEvent', { type, key: name, code, windowsVirtualKeyCode, modifiers,
      ...(type === 'keyDown' && name === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) });
}
async function openPalette() {
  assert.equal(await desktop.evaluate('Boolean(document.querySelector("[data-testid=command-palette]"))'), false);
  await key('P', 'KeyP', 80, 10);
  await waitDom('document.activeElement?.getAttribute("data-testid")==="command-palette-input"', 'native palette shortcut and focused input');
}
async function closePalette() {
  await key('Escape', 'Escape', 27);
  await waitDom('!document.querySelector("[data-testid=command-palette]")', 'closed palette');
}
async function search(text) {
  await pointerClick(desktop, query('[data-testid=command-palette-input]'));
  await key('a', 'KeyA', 65, 2);
  await desktop.send('Input.insertText', { text });
  await waitDom(`${query('[data-testid=command-palette-input]')}.value===${q(text)}`, 'actual palette input');
}
async function selectSession(session) {
  await openPalette();
  await search(session.title);
  await pointerClick(desktop, query(`[data-testid="command-palette-session"][data-session-id="${session.id}"]`));
  await waitDom('!document.querySelector("[data-testid=command-palette]")', 'session selected by actual palette result');
  await openPalette();
  await waitDom(`document.querySelector('.command-palette__scope')?.textContent.includes(${q(session.title)})`, 'selected session palette scope');
  await closePalette();
}
async function fileRows() {
  const state = await desktop.evaluate(`(()=>{const root=${query('[data-testid=command-palette-results]')};return{
    paths:[...document.querySelectorAll('[data-testid=command-palette-file]')].map(node=>node.dataset.path),
    rowCount:root?.querySelectorAll('[data-palette-key]').length??0,
    scrollTop:root?.scrollTop??0,scrollHeight:root?.scrollHeight??0,clientHeight:root?.clientHeight??0,
    loading:Boolean(document.querySelector('.command-palette__search .spin')),
    retry:Boolean(document.querySelector('.command-palette__continuation button'))}})()`);
  measurements.maximumLiveFileRows = Math.max(measurements.maximumLiveFileRows, state.paths.length);
  assert.ok(state.rowCount < 50, `Virtualized palette mounted ${state.rowCount} rows`);
  return state;
}
async function scrollFiles(deltaY = 288) {
  const point = await desktop.evaluate(`(()=>{const r=${query('[data-testid=command-palette-results]')}.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  await desktop.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: point.x, y: point.y, deltaX: 0, deltaY });
  await sleep(80);
}
async function capture(name) {
  const image = await captureNativeSmokeScreenshot(desktop);
  const path = join(evidence, `${name}.png`);
  await writeFile(path, Buffer.from(image.data, 'base64'));
  screenshots.push(path);
}

async function installSearchHook() {
  await main.evaluate(`(()=>{
    const ipc=process.getBuiltinModule('module').createRequire(${requireBase})('electron').ipcMain;
    const channel='workspace:search-files',original=ipc._invokeHandlers.get(channel);
    if(!original)throw new Error('Missing real workspace search handler');
    const fixture={calls:[],gate:null,held:new Map(),sequence:0,original};
    globalThis.__searchPaginationFixture=fixture;ipc.removeHandler(channel);
    ipc.handle(channel,async(event,input)=>{
      if(fixture.calls.length>=250)throw new Error('Fixture search invocation bound exceeded');
      const record={...input,startedAt:Date.now(),completedAt:null,root:null,count:null,held:false,failed:false};fixture.calls.push(record);
      const gate=!input.cancel&&fixture.gate&&fixture.gate.query===input.query&&fixture.gate.remaining>0&&(!fixture.gate.cursorOnly||input.cursor)?fixture.gate:null;
      if(gate){gate.remaining--;if(gate.kind==='fail'){record.failed=true;record.completedAt=Date.now();throw new Error('SEARCH_PAGINATION_FIXTURE_RETRY')}}
      try{const result=await original(event,input);record.root=result.root;record.count=result.items.length;
        if(gate?.kind==='hold'){record.held=true;const id=++fixture.sequence;await new Promise(done=>fixture.held.set(id,done));fixture.held.delete(id)}
        record.completedAt=Date.now();return result;
      }catch(error){record.failed=true;record.completedAt=Date.now();throw error}
    });
    fixture.restore=()=>{for(const release of fixture.held.values())release();fixture.held.clear();ipc.removeHandler(channel);ipc.handle(channel,original)};
    return true;
  })()`);
  searchHookInstalled = true;
}
async function armGate(queryText, kind, cursorOnly = false) {
  await main.evaluate(`(()=>{const f=globalThis.__searchPaginationFixture;f.gate={query:${q(queryText)},kind:${q(kind)},cursorOnly:${q(cursorOnly)},remaining:1};return true})()`);
}
async function heldCount() { return main.evaluate('globalThis.__searchPaginationFixture.held.size'); }
async function releaseHeld() {
  await main.evaluate('(()=>{const f=globalThis.__searchPaginationFixture;for(const release of f.held.values())release();return true})()');
  await until(async () => await heldCount() === 0, 'released real search responses');
}
async function readSearchCalls() { return main.evaluate('globalThis.__searchPaginationFixture.calls'); }

try {
  await mkdir(join(workspace, 'src'), { recursive: true });
  await Promise.all(Array.from({ length: 185 }, (_, index) =>
    writeFile(join(workspace, 'src', `pagination-fixture-${String(index).padStart(3, '0')}.txt`), `actual tracked search fixture ${index}\n`)));
  await writeFile(join(workspace, 'src', 'replacement-only.ts'), 'export const replacementOnly = true;\n');
  await writeFile(join(workspace, 'src', 'settings-search-fixture.ts'), 'export const settingsSearchFixture = true;\n');
  const gitEnvironment = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: 'NUL',
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = (args, cwd = workspace) => execFileSync('git.exe', [
    '-c', 'core.hooksPath=NUL', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd, env: gitEnvironment, windowsHide: true, stdio: 'pipe' });
  git(['init', '-b', 'main']);
  git(['config', 'user.name', 'Search Pagination Fixture']);
  git(['config', 'user.email', 'search-pagination@example.invalid']);
  git(['add', '.']);
  git(['commit', '-m', 'Synthetic search pagination fixture']);
  assert.equal(git(['ls-files', 'src/pagination-fixture-*']).toString('utf8').trim().split(/\r?\n/).length, 185);
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  execFileSync(process.execPath, [resolve('scripts/prepare-experimental-runtime.cjs')], { windowsHide: true, stdio: 'pipe' });
  const isolated = await isolatedEnvironment(temporary);
  const allowed = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_ARCHITEW6432', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'ALLUSERSPROFILE', 'TEMP', 'TMP', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'WORKBUDDY_CONFIG_DIR', 'ZCODE_HOME', 'CODEX_PLUS_STATE_DIR', 'DSH_HOME', 'QODER_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'MSH_EXPERIMENTAL', 'MSH_USER_DATA_DIR', 'MSH_DISABLE_AUTO_DEPENDENCIES', 'MSH_NOTIFICATION_FIXTURE']);
  const env = Object.fromEntries(Object.entries(isolated).filter(([key]) => allowed.has(key.toUpperCase())));
  const home = join(temporary, 'home');
  env.HOMEDRIVE = parse(home).root.replace(/[\\/]$/, '');
  env.HOMEPATH = home.slice(env.HOMEDRIVE.length);
  const executable = experimentalExecutable();
  const mainPort = await freePort();
  let rendererPort = await freePort();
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
    const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${requireBase})('electron');
    const origin=${q(localOrigin)};
    const allowed=value=>{try{return new URL(typeof value==='string'?value:value.url).origin===origin}catch{return false}};
    globalThis.__searchOriginalFetch=fetch;globalThis.__searchBlockedFetches=0;
    globalThis.fetch=(input,options)=>{
      if(allowed(input))return globalThis.__searchOriginalFetch(input,options);
      const url=new URL(input instanceof Request?input.url:String(input));
      if(url.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));
      globalThis.__searchBlockedFetches++;return Promise.reject(new Error('Search fixture blocked a non-local fetch'));
    };
    const net=builtin('net'),connect=net.Socket.prototype.connect;
    net.Socket.prototype.connect=function(...input){
      const args=Array.isArray(input[0])?input[0]:input,raw=args[0];
      const options=typeof raw==='object'&&raw!==null?raw:{port:raw,host:args[1]};
      if(String(options.host||options.hostname)!=='127.0.0.1'||Number(options.port)!==${server.address().port})
        throw new Error('Search fixture blocks non-local sockets');
      return connect.apply(this,input);
    };
    const deny=()=>{throw new Error('Search fixture blocks non-local network')};
    builtin('tls').connect=deny;
    for(const name of ['dns','dns/promises']){const value=builtin(name);for(const key of Object.keys(value))
      if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny}
    builtin('module').syncBuiltinESMExports();
    electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
      {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(details,callback)=>callback({cancel:!allowed(details.url)})));
    return true;
  })()` });
  assert.ok(!guard.exceptionDetails && guard.result.value, 'Could not install the verified startup network guard');
  networkGuardInstalled = true;
  workers = createOwnedWorkerDebugger({
    client: main,
    verify: () => {
      assert.ok(startupVerified && networkGuardInstalled, 'Worker resume requires verified isolated startup');
      assertStartupIdentity(startupIdentity, executable, 'paused-loader');
    },
    receipt: workerDebugger,
    onFailure: error => exceptions.push(`Owned Worker debugger: ${String(error)}`),
  });
  await workers.enable();
  await main.send('Debugger.resume');
  mainPaused = false;
  pausedFrameId = null;
  await main.send('Debugger.disable');
  await assertOwnedListener(rendererPort, true);
  await until(async () => {
    const actual = await main.evaluate(processIdentityExpression);
    assertStartupIdentity(actual, executable);
    if (resolve(actual.userData).toLowerCase() !== profile.toLowerCase()) return false;
    identity = actual;
    return true;
  }, 'owned main process and isolated profile', 60_000);
  ownedMain = true;
  desktop = await connectOwnedPage(rendererPort);
  identity = await verifyIdentity(main, desktop, child, executable, temporary, version);
  await acceptPolicies(desktop);
  measurements.nativeViewport = await resizeOwnedSmokeViewport({main,renderer:desktop,pid:child.pid,nonceExpression:'globalThis.__searchFixtureNonce',width:1440,height:900});
  const configured = await desktop.evaluate(`(async()=>{
    for(const mcp of await window.mingshen.listMcpServers())if(mcp.enabled)await window.mingshen.setMcpServerEnabled(mcp.id,false);
    await window.mingshen.setModelRetrySettings({maxRetries:0});
    await window.mingshen.configureCompletionNotifications({nativeEnabled:false,taskbarEnabled:false,showPreview:false,sound:false});
    const provider=await window.mingshen.createProvider({name:'Search pagination fixture',baseUrl:${q(`${localOrigin}/v1`)},protocol:'openai_responses',authMode:'bearer',apiKey:'synthetic-search-fixture-not-a-real-key',keyLabel:'Fixture',neverReveal:true});
    const catalog=await window.mingshen.createModel({providerId:provider.id,modelId:'search-pagination-fixture',displayName:'Search fixture',contextWindow:128000,maxOutputTokens:2048,inputModalities:['text'],toolCalls:false,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    return {providerId:provider.id,modelId:catalog.models.find(item=>item.modelId==='search-pagination-fixture')?.id};
  })()`);
  assert.ok(configured.modelId, 'Synthetic model must be available');
  await api('setProjectTrust', workspace, true);
  const sessionInput = { workspacePath: workspace, ...configured, reasoningLevel: null, permissionMode: 'full_access', executionMode: 'host', agentMode: 'code' };
  primary = await api('createSession', { ...sessionInput, title: 'Pagination primary fixture' });
  matchingSession = await api('createSession', { ...sessionInput, title: 'settings independent session fixture' });
  worktreeSession = await api('createSession', { ...sessionInput, executionMode: 'worktree', title: 'Pagination worktree fixture' });
  chat = await api('createSession', { ...sessionInput, workspacePath: null, agentMode: 'chat', permissionMode: 'request_approval', title: 'Pagination Chat fixture' });
  await api('setProjectMemoryEnabled', worktreeSession.id, false);
  const run = await api('sendChat', { sessionId: worktreeSession.id, text: 'SEARCH_WORKTREE_FIXTURE: finish without tools.' });
  await until(async () => {
    const state = await api('getSessionRunState', worktreeSession.id);
    if (state?.runId === run.runId && ['failed', 'interrupted', 'blocked_policy'].includes(state.status)) throw new Error(`Worktree fixture failed: ${q(state)}`);
    return state?.runId === run.runId && state.status === 'completed';
  }, 'real background completion and managed worktree', 60_000);
  worktreeRoot = join(profile, 'worktrees', worktreeSession.id);
  git(['switch', '-c', 'search-worktree'], worktreeRoot);
  await writeFile(join(worktreeRoot, 'src', 'worktree-search-only.ts'), 'export const worktreeSearchOnly = true;\n');
  await api('updateSession', { sessionId: worktreeSession.id, executionMode: 'host' });
  await api('updateSession', { sessionId: worktreeSession.id, executionMode: 'worktree' });
  await until(() => api('getProjectContexts', [worktreeSession.id]).then(value => value.contexts[worktreeSession.id]?.branch === 'search-worktree'), 'real worktree branch context');
  await installSearchHook();
  await selectSession(primary);

  await openPalette();
  await search('pagination-fixture-');
  await waitDom('Boolean(document.querySelector("[data-testid=command-palette-file]"))', 'first real file page');
  const observed = new Set();
  for (let index = 0; index < 300 && observed.size < 185; index++) {
    const state = await fileRows();
    measurements.scrollSamples++;
    for (const path of state.paths) observed.add(resolve(path).toLowerCase());
    assert.equal(state.retry, false, 'Real pagination must not require a retry');
    await scrollFiles();
  }
  assert.equal(observed.size, 185, 'Every tracked match must be reachable through actual free scrolling');
  const paginationCalls = (await readSearchCalls()).filter(item => item.query === 'pagination-fixture-' && !item.cancel && item.completedAt);
  assert.ok(paginationCalls.length >= 5, '185 matches must traverse more than the first 40-result page');
  assert.ok(paginationCalls.every(item => item.count <= 40), 'Every UI file page must retain the default 40-result bound');
  measurements.observedUniqueFiles = observed.size;
  measurements.completedPaginationPages = paginationCalls.length;
  await capture('bounded-scroll-pagination');
  passed.push('Native Ctrl+Shift+P, actual text input and wheel scrolling reach all 185 tracked matches across bounded real IPC pages while fewer than 50 result rows are mounted');
  await closePalette();

  await armGate('settings', 'hold');
  await openPalette();
  await search('settings');
  await until(async () => await heldCount() === 1, 'held completed real file scan');
  await waitDom('Boolean(document.querySelector("[data-command-id=settings]"))', 'commands visible independently of pending file response');
  await waitDom(`Boolean(document.querySelector('[data-testid="command-palette-session"][data-session-id="${matchingSession.id}"]'))`, 'sessions visible independently of pending file response');
  assert.equal(await heldCount(), 1, 'The file response must still be held while independent sections are visible');
  await capture('commands-and-sessions-during-file-wait');
  await releaseHeld();
  await closePalette();
  passed.push('A held real file scan does not block independently resolved command and conversation sections');

  for (const closeBeforeReplacement of [false, true]) {
    await armGate('pagination-fixture-', 'hold');
    await openPalette();
    await search('pagination-fixture-');
    await until(async () => await heldCount() === 1, 'held stale real file response');
    if (closeBeforeReplacement) { await closePalette(); await openPalette(); }
    await search('replacement-only');
    await waitDom(`[...document.querySelectorAll('[data-testid=command-palette-file]')].some(node=>node.dataset.path.endsWith('replacement-only.ts'))`, 'replacement query result before stale response');
    await releaseHeld();
    await sleep(250);
    const rows = await fileRows();
    assert.equal(rows.paths.length, 1);
    assert.ok(rows.paths[0].endsWith('replacement-only.ts'));
    assert.equal(await desktop.evaluate(`${query('[data-testid=command-palette-input]')}.value`), 'replacement-only');
    await closePalette();
  }
  assert.ok((await readSearchCalls()).some(item => item.query === 'pagination-fixture-' && item.cancel), 'Obsolete real scans must receive cancellation');
  passed.push('Changing query and closing/reopening both reject a late real response; cancellation is observed and only the new query remains visible');

  const retryScenarioStart = (await readSearchCalls()).length;
  await armGate('pagination-fixture-', 'fail', true);
  await openPalette();
  await search('pagination-fixture-');
  await waitDom('Boolean(document.querySelector("[data-testid=command-palette-file]"))', 'real first page before continuation failure');
  for (let index = 0; index < 40 && !await desktop.evaluate('Boolean(document.querySelector(".command-palette__continuation button"))'); index++) await scrollFiles();
  await waitDom('Boolean(document.querySelector(".command-palette__continuation button"))', 'one-shot controlled continuation failure');
  const editorBeforeRetry = await desktop.evaluate('[...document.querySelectorAll(".editor-pane textarea,.workspace-panel .editor-textarea")].map(node=>node.value)');
  await pointerClick(desktop, query('[data-testid=command-palette-input]'));
  let retryFocused = false;
  for (let index = 0; index < 80 && !retryFocused; index++) {
    await key('Tab', 'Tab', 9);
    retryFocused = await desktop.evaluate('document.activeElement?.matches(".command-palette__continuation button")===true');
  }
  assert.ok(retryFocused, 'Retry must be reachable using native Tab navigation');
  await desktop.evaluate(`(()=>{
    const button=document.querySelector('.command-palette__continuation button');
    if(document.activeElement!==button)throw new Error('Retry lost native keyboard focus');
    const state={events:[],focusedBeforeEnter:true};globalThis.__searchRetryKeyboard=state;
    for(const type of ['keydown','keypress','keyup','click'])button.addEventListener(type,event=>{
      if(state.events.length<12)state.events.push({type:event.type,key:event.key??null,
        trusted:event.isTrusted,defaultPrevented:event.defaultPrevented,targetIsRetry:event.currentTarget===button});
    });return true;
  })()`);
  await key('Enter', 'Enter', 13);
  await waitDom('Boolean(document.querySelector("[data-testid=command-palette]"))&&!document.querySelector(".command-palette__continuation button")', 'native Enter retries instead of activating a selected result');
  await until(async () => (await readSearchCalls()).slice(retryScenarioStart).filter(item => item.query === 'pagination-fixture-' && item.cursor && !item.cancel && item.completedAt && !item.failed).length >= 1, 'successful retried real continuation');
  retryKeyboard = await desktop.evaluate('globalThis.__searchRetryKeyboard');
  assert.ok(retryKeyboard?.events.some(event => event.type === 'keydown' && event.key === 'Enter' && event.trusted), 'Retry must receive a trusted native Enter keydown');
  assert.ok(retryKeyboard.events.some(event => event.type === 'click' && event.trusted && event.targetIsRetry), 'Native Enter must activate the focused Retry button');
  assert.equal(await desktop.evaluate(`${query('[data-testid=command-palette-input]')}.value`), 'pagination-fixture-');
  assert.deepEqual(await desktop.evaluate('[...document.querySelectorAll(".editor-pane textarea,.workspace-panel .editor-textarea")].map(node=>node.value)'), editorBeforeRetry, 'Retry must not accidentally open the selected file');
  await capture('keyboard-retry-keeps-palette-open');
  await closePalette();
  passed.push('A one-shot IPC continuation failure exposes native Tab+Enter Retry; retry succeeds without closing the palette or accidentally opening the selected file');

  await selectSession(chat);
  const callsBeforeChat = (await readSearchCalls()).length;
  await openPalette();
  await search('pagination-fixture-');
  await sleep(650);
  assert.equal((await fileRows()).paths.length, 0);
  assert.equal((await readSearchCalls()).slice(callsBeforeChat).filter(item => !item.cancel).length, 0, 'Chat must not invoke workspace file search');
  await closePalette();
  passed.push('Selecting the real Chat session naturally disables file search and does not invoke workspace search IPC');

  await selectSession(worktreeSession);
  await openPalette();
  await search('worktree-search-only');
  await waitDom('Boolean(document.querySelector("[data-testid=command-palette-file]"))', 'actual worktree-only file UI result');
  const worktreeRows = await fileRows();
  assert.equal(worktreeRows.paths.length, 1);
  assert.equal(resolve(worktreeRows.paths[0]).toLowerCase(), resolve(worktreeRoot, 'src', 'worktree-search-only.ts').toLowerCase());
  const visibleRoot = await desktop.evaluate('document.querySelector(".command-palette__scope code")?.title');
  assert.equal(resolve(visibleRoot).toLowerCase(), resolve(worktreeRoot).toLowerCase());
  await pointerClick(desktop, query('[data-testid=command-palette-file]'));
  await waitDom('[...document.querySelectorAll(".editor-pane textarea,.workspace-panel .editor-textarea")].some(node=>node.value.includes("worktreeSearchOnly"))', 'actual file opened from worktree palette result');
  await capture('worktree-file-opened');
  await selectSession(primary);
  await openPalette();
  await search('worktree-search-only');
  await waitDom('Boolean(document.querySelector(".command-palette__empty"))', 'host checkout does not contain worktree-only file');
  assert.equal((await fileRows()).paths.length, 0);
  await closePalette();
  passed.push('A real managed Git worktree is created by a local completion; its unique file is found and opened through the UI using the worktree root and is absent from the host checkout');

  searchCalls = await readSearchCalls();
  await workers.assertHealthy();
  assert.equal(modelRequests, 1, 'Only the isolated worktree setup requires a model request');
  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(exceptions, []);
  complete = true;
} catch (error) {
  failure = error;
} finally {
  const cleanupFailure = error => { cleanupErrors.push(String(error.stack || error)); failure ??= error; };
  if (desktop) {
    try { retryKeyboard = await desktop.evaluate(`(()=>{const state=globalThis.__searchRetryKeyboard;if(!state)return null;
      const active=document.activeElement;return {...state,activeTag:active?.tagName??null,
        retryFocused:active?.matches('.command-palette__continuation button')??false,
        paletteOpen:Boolean(document.querySelector('[data-testid=command-palette]')),
        query:document.querySelector('[data-testid=command-palette-input]')?.value??null,
        continuation:document.querySelector('.command-palette__continuation')?.textContent?.slice(0,500)??null}})()`); } catch {}
  }
  if (ownedMain && searchHookInstalled) {
    try {
      searchCalls = await readSearchCalls();
      await main.evaluate('globalThis.__searchPaginationFixture.restore();true');
    } catch (error) { cleanupFailure(error); }
  }
  try { await workers?.assertHealthy(); } catch (error) { cleanupFailure(error); }
  if (child && child.exitCode === null && child.signalCode === null && startupVerified) {
    let requested = false;
    if (ownedMain && desktop && identity) {
      try { await desktop.evaluate('setTimeout(()=>{void window.mingshen.desktopAction("quit")},100);true'); requested = true; } catch {}
    }
    if (!requested && mainPaused && pausedFrameId) {
      try {
        const current = await main.send('Debugger.evaluateOnCallFrame', { callFrameId: pausedFrameId, returnByValue: true, expression: processIdentityExpression });
        assert.ok(!current.exceptionDetails, 'Could not recheck paused ownership before normal quit');
        assertStartupIdentity(current.result.value, experimentalExecutable(), 'paused-loader');
        const quit = await main.send('Debugger.evaluateOnCallFrame', { callFrameId: pausedFrameId, returnByValue: true, expression: `(()=>{
          if(process.pid!==${child.pid})throw new Error('Startup ownership changed before quit');
          const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${requireBase})('electron');
          if(!${networkGuardInstalled}){
            const deny=()=>{throw new Error('Search fixture blocks network during shutdown')};
            globalThis.fetch=()=>Promise.reject(new Error('Search fixture blocks network during shutdown'));
            builtin('net').Socket.prototype.connect=deny;builtin('tls').connect=deny;builtin('module').syncBuiltinESMExports();
            electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
              {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
          }
          setTimeout(()=>electron.app.quit(),100);return true;
        })()` });
        assert.ok(!quit.exceptionDetails && quit.result.value, 'Could not schedule paused normal quit');
        await main.send('Debugger.resume');
        mainPaused = false;
        pausedFrameId = null;
        requested = true;
      } catch (error) { cleanupFailure(error); }
    }
    if (!requested && !mainPaused) {
      try {
        const current = await main.evaluate(processIdentityExpression);
        assertStartupIdentity(current, experimentalExecutable());
        if (ownedMain) assert.equal(resolve(current.userData).toLowerCase(), profile.toLowerCase());
        await main.evaluate(`(()=>{
          if(process.pid!==${child.pid})throw new Error('Main ownership changed before quit');
          setTimeout(()=>process.getBuiltinModule('module').createRequire(${requireBase})('electron').app.quit(),100);return true;
        })()`);
        requested = true;
      } catch (error) { cleanupFailure(error); }
    }
    if (!requested) cleanupFailure(new Error('No verified application was available for normal quit; the owned process and fixture remain untouched'));
  }
  const shutdownDeadline = Date.now() + 40_000;
  for (const client of [desktop, main]) {
    try { client?.close(); } catch (error) { cleanupFailure(error); }
  }
  if (child) {
    outcome = await new Promise(done => {
      const timer = setTimeout(() => done(null), Math.max(0, shutdownDeadline - Date.now()));
      childExit.then(result => { clearTimeout(timer); done(result); });
    });
    if (!outcome) {
      child.unref();
      cleanupFailure(new Error(`Owned Electron did not exit naturally; retained profile at ${temporary} (PID ${child.pid})`));
    } else if (outcome.code !== 0 || outcome.signal || outcome.error) {
      cleanupFailure(new Error(`Owned Electron did not exit normally: ${q(outcome)}`));
    }
  }
  for (const client of [desktop, main]) {
    if (!client) continue;
    const closed = await new Promise(done => {
      const timer = setTimeout(() => done(false), Math.max(0, shutdownDeadline - Date.now()));
      client.closed.then(() => { clearTimeout(timer); done(true); });
    });
    if (!closed) cleanupFailure(new Error('Owned inspector did not close within the application shutdown deadline'));
  }
  try {
    closingServer = true;
    server.closeAllConnections();
    if (server.listening) await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
  } catch (error) { cleanupFailure(error); }
  try { await workers?.assertHealthy(); } catch (error) { cleanupFailure(error); }
  if (fixtureErrors.length && !failure) cleanupFailure(new Error(`Fixture errors: ${fixtureErrors.join('; ')}`));
  if (exceptions.length && !failure) cleanupFailure(new Error(`Renderer exceptions: ${exceptions.join('; ')}`));
  if (!keepFixture && complete && !failure && outcome?.code === 0 && !outcome.signal && !outcome.error) {
    try {
      await removeOwnedSmokeDirectory(temporary, 'mingshen-search-pagination-');
      temporaryRemoved = true;
    } catch (error) { cleanupFailure(error); }
  }
  const result = {
    success: complete && !failure, version, identity, startupIdentity, startupVerified, ownedMain, networkGuardInstalled,
    passed, measurements, searchCalls, retryKeyboard, modelRequests, titleRequests, screenshots, exceptions, fixtureErrors, cleanupErrors, outcome,
    sessionIds: { primary: primary?.id, matching: matchingSession?.id, chat: chat?.id, worktree: worktreeSession?.id },
    temporaryRemoved, keepFixture, retainedTemporary: temporaryRemoved ? null : temporary,
    failure: failure ? String(failure.stack || failure) : null,
    boundary: 'Synthetic tracked Git repository, one real managed worktree, loopback Responses provider, isolated temporary profile, existing Ctrl+Shift+P entry. Production file scanning and pagination are retained; a verified-main IPC wrapper only delays real responses or injects one retryable continuation failure. Does not measure multi-gigabyte search throughput, low-end hardware or installed-release startup. No real account, credentials or user data.',
  };
  await writeFile(resultPath, q(result, null, 2));
  console.log(q({ ...result, resultPath }, null, 2));
}
if (failure) throw failure;
