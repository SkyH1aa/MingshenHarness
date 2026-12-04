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

const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const evidenceRoot = resolve(process.env.MSH_SCREENSHOT_DIR || '.impeccable/review');
await mkdir(evidenceRoot, { recursive: true });
const evidence = await mkdtemp(join(evidenceRoot, 'quick-chat-stream-reconstruction-'));
const temporary = await mkdtemp(join(tmpdir(), 'mingshen-quick-stream-'));
const resultPath = join(evidence, 'result.json');
const prompt = 'QUICK_RECONSTRUCTION_FIXTURE';
const firstText = 'TEXTFIRST ';
const laterText = 'TEXTSECOND';
const firstReasoning = 'REASONFIRST ';
const laterReasoning = 'REASONSECOND';
const passed = [];
const exceptions = [];
const fixtureErrors = [];
const cleanupErrors = [];
const screenshots = [];
const sleep = ms => new Promise(done => setTimeout(done, ms));
const execFileAsync = promisify(execFile);
const requireBase = JSON.stringify(resolve('apps/desktop/package.json'));
const profile = resolve(temporary, 'profile');
const processIdentityExpression = `(()=>{const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
  return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:app.getAppPath(),userData:app.getPath('userData')}})()`;
let child, childExit, main, desktop, quick, heldResponse, identity;
let ownedMain = false, finishedStream = false, closingServer = false, temporaryRemoved = false;
let startupVerified = false, mainPaused = false, networkGuardInstalled = false, complete = false;
let startupIdentity = null, pausedFrameId = null;
let mainRequests = 0, titleRequests = 0, outcome = null, failure = null;
let sessionId = null, runId = null, firstRevision = null, secondRevision = null;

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

function sendEvent(response, value) {
  assert.ok(response && !response.destroyed && !response.writableEnded, 'The fixture stream must remain open');
  response.write(`data: ${JSON.stringify(value)}\n\n`);
}

const server = createServer(async (request, response) => {
  response.on('error', error => {
    if (!closingServer && !finishedStream) fixtureErrors.push(`Response stream: ${String(error)}`);
  });
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) throw new Error('Fixture request exceeds 8 MiB');
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const serialized = JSON.stringify(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    if (/会话标题生成|conversation title/i.test(serialized)) {
      titleRequests++;
      sendEvent(response, { type: 'response.output_text.delta', delta: 'Quick Chat fixture' });
      sendEvent(response, { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 5 } } });
      response.end();
      return;
    }
    if (!serialized.includes(prompt) || heldResponse) throw new Error('Unexpected model request');
    mainRequests++;
    heldResponse = response;
    response.flushHeaders();
  } catch (error) {
    if (!closingServer) fixtureErrors.push(`Fixture server: ${String(error)}`);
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
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`${kind} inspector closed`));
    }
    pending.clear();
    for (const waiter of events.values()) waiter.closed?.();
    events.clear();
  });
  return {
    send(method, params = {}) {
      return new Promise((done, reject) => {
        if (socket.readyState !== WebSocket.OPEN) return reject(new Error(`${kind} inspector closed`));
        const id = ++sequence;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 30_000);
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

async function connectOwnedPage(port, surface, oldDocumentMarker = null) {
  assert.ok(ownedMain, 'Verify the main process before selecting a renderer');
  await assertOwnedListener(port, true);
  const nonce = randomUUID();
  const code = `(()=>{if(${JSON.stringify(oldDocumentMarker)}!==null&&globalThis.__quickFixtureOldDocument===${JSON.stringify(oldDocumentMarker)})return false;globalThis.__quickFixtureNonce=${JSON.stringify(nonce)};return true})()`;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const injected = await main.evaluate(`(async()=>{
        const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
        const windows=BrowserWindow.getAllWindows().filter(window=>{
          if(window.isDestroyed()||window.webContents.isLoading())return false;
          const raw=window.webContents.getURL();
          if(!raw)return false;
          const url=new URL(raw);
          return url.pathname.endsWith('/renderer/index.html')&&(url.searchParams.get('surface')||'main')===${JSON.stringify(surface)};
        });
        if(windows.length!==1)return false;
        return await windows[0].webContents.executeJavaScript(${JSON.stringify(code)});
      })()`);
      if (!injected) { await sleep(100); continue; }
      const targets = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) }).then(response => response.json());
      for (const target of targets) {
        if (target.type !== 'page' || !target.webSocketDebuggerUrl) continue;
        let client;
        try {
          client = await attachTarget(target);
          await assertOwnedListener(port);
          const actual = await client.evaluate('({nonce:globalThis.__quickFixtureNonce,surface:new URL(location.href).searchParams.get("surface")||"main"})');
          if (actual?.nonce !== nonce || actual.surface !== surface) { client.close(); continue; }
          await client.send('Runtime.enable');
          await client.send('Page.enable');
          return client;
        } catch {
          client?.close();
        }
      }
    } catch {}
    await sleep(100);
  }
  throw new Error(`Could not bind ${surface} renderer to owned Electron process`);
}

async function reloadQuick(port) {
  const marker = randomUUID();
  await quick.evaluate(`globalThis.__quickFixtureOldDocument=${JSON.stringify(marker)};true`);
  await quick.send('Page.reload');
  quick.close();
  quick = undefined;
  quick = await connectOwnedPage(port, 'quick-chat', marker);
  await until(() => quick.evaluate(`window.mingshen.getQuickChatState().then(state=>state.session?.id===${JSON.stringify(sessionId)})`), 'reloaded Quick Chat session');
  if (await quick.evaluate('document.visibilityState === "hidden"')) {
    const reopened = await desktop.evaluate('window.mingshen.quickChatAction("show")');
    assert.equal(reopened?.session?.id, sessionId, 'Reopening a hidden Quick Chat must keep the streamed conversation');
    await until(() => quick.evaluate('document.visibilityState === "visible"'), 'reopened Quick Chat window');
  }
}

async function capture(name) {
  const image = await quick.send('Page.captureScreenshot', { format: 'png' });
  const path = join(evidence, `${name}.png`);
  await writeFile(path, Buffer.from(image.data, 'base64'));
  screenshots.push(path);
}

async function expandReasoningForRead(messageExpression) {
  const blockExpression = `(${messageExpression})?.querySelector('details.reasoning-block')`;
  if (!(await quick.evaluate(`Boolean(${blockExpression})`))) return;
  const summaryExpression = `(${blockExpression})?.querySelector(':scope > summary[data-slot="trace-collapsible-trigger"]')`;
  if (!(await quick.evaluate(`Boolean((${blockExpression})?.open)`))) await pointerClick(quick, summaryExpression);
  await until(() => quick.evaluate(`(()=>{
    const block=${blockExpression};
    return Boolean(block?.open&&block.querySelector('[data-slot="trace-collapsible-content"] p'));
  })()`), 'expanded Quick Chat reasoning content');
}

async function readLiveDom() {
  await expandReasoningForRead(`(()=>{
    const messages=[...document.querySelectorAll('.message--streaming')];
    return messages.length===1?messages[0]:null;
  })()`);
  return quick.evaluate(`(()=>{
    const messages=[...document.querySelectorAll('.message--streaming')];
    const message=messages[0];
    return {count:messages.length,text:message?.querySelector('.message__content')?.textContent??null,
      reasoning:message?.querySelector('.reasoning-block p')?.textContent??null};
  })()`);
}

async function waitForLive(text, reasoning, label) {
  await until(async () => {
    const view = await readLiveDom();
    return view.count === 1 && view.text?.trim() === text.trim() && view.reasoning?.trim() === reasoning.trim();
  }, label);
  const view = await readLiveDom();
  assert.equal(view.count, 1);
  assert.equal(view.text.trim(), text.trim());
  assert.equal(view.reasoning.trim(), reasoning.trim());
}

async function waitForStoredDom(messageId) {
  const messageExpression = `(()=>{
    const items=[...document.querySelectorAll('.message--assistant[data-message-id]')].filter(el=>el.dataset.messageId===${JSON.stringify(messageId)});
    return items.length===1?items[0]:null;
  })()`;
  await until(async () => {
    await expandReasoningForRead(messageExpression);
    return quick.evaluate(`(()=>{
      const item=[...document.querySelectorAll('.message--assistant[data-message-id]')].filter(el=>el.dataset.messageId===${JSON.stringify(messageId)});
      return !document.querySelector('.message--streaming')&&item.length===1&&
        item[0].querySelector('.message__content')?.textContent.trim()===${JSON.stringify((firstText + laterText).trim())}&&
        item[0].querySelector('.reasoning-block p')?.textContent.trim()===${JSON.stringify((firstReasoning + laterReasoning).trim())};
    })()`);
  }, 'one persisted assistant message in Quick Chat');
  const counts = await quick.evaluate(`(()=>{
    const content=[...document.querySelectorAll('.message--assistant[data-message-id]')].map(node=>node.textContent).join(' ');
    return Object.fromEntries(${JSON.stringify(['TEXTFIRST', 'TEXTSECOND', 'REASONFIRST', 'REASONSECOND'])}.map(token=>[token,content.split(token).length-1]));
  })()`);
  assert.deepEqual(counts, { TEXTFIRST: 1, TEXTSECOND: 1, REASONFIRST: 1, REASONSECOND: 1 });
}

try {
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
    const origin=${JSON.stringify(localOrigin)};
    const allowed=value=>{try{return new URL(typeof value==='string'?value:value.url).origin===origin}catch{return false}};
    globalThis.__quickOriginalFetch=fetch;globalThis.__quickBlockedFetches=0;
    globalThis.fetch=(input,options)=>{
      if(allowed(input))return globalThis.__quickOriginalFetch(input,options);
      const url=new URL(input instanceof Request?input.url:String(input));
      if(url.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));
      globalThis.__quickBlockedFetches++;return Promise.reject(new Error('Quick Chat fixture blocked a non-local fetch'));
    };
    const net=builtin('net'),connect=net.Socket.prototype.connect;
    net.Socket.prototype.connect=function(...input){
      const args=Array.isArray(input[0])?input[0]:input,raw=args[0];
      const options=typeof raw==='object'&&raw!==null?raw:{port:raw,host:args[1]};
      if(String(options.host||options.hostname)!=='127.0.0.1'||Number(options.port)!==${server.address().port})
        throw new Error('Quick Chat fixture blocks non-local sockets');
      return connect.apply(this,input);
    };
    const deny=()=>{throw new Error('Quick Chat fixture blocks non-local network')};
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
  desktop = await connectOwnedPage(rendererPort, 'main');
  identity = await verifyIdentity(main, desktop, child, executable, temporary, version);
  await acceptPolicies(desktop);
  const configured = await desktop.evaluate(`(async()=>{
    const provider=await window.mingshen.createProvider({name:'Quick stream fixture',baseUrl:${JSON.stringify(`${localOrigin}/v1`)},protocol:'openai_responses',authMode:'bearer',apiKey:'quick-stream-fixture-only',keyLabel:'Fixture',neverReveal:true});
    const model=await window.mingshen.createModel({providerId:provider.id,modelId:'quick-stream-fixture',displayName:'Quick stream fixture',contextWindow:128000,maxOutputTokens:4096,inputModalities:['text'],toolCalls:false,parallelToolCalls:false,reasoningLevels:['low'],anthropicNoneBehavior:'disabled'});
    for(const mcp of await window.mingshen.listMcpServers())if(mcp.enabled)await window.mingshen.setMcpServerEnabled(mcp.id,false);
    return {providerId:provider.id,modelId:model.models[0]?.id};
  })()`);
  assert.ok(configured.modelId, 'The synthetic model must be available');
  const initial = await desktop.evaluate('window.mingshen.quickChatAction("show")');
  assert.ok(initial?.session, `Quick Chat did not create its session: ${JSON.stringify(initial?.error)}`);
  assert.equal(initial.session.agentMode, 'chat');
  assert.equal(initial.session.workspacePath, null);
  sessionId = initial.session.id;
  quick = await connectOwnedPage(rendererPort, 'quick-chat');
  await until(() => quick.evaluate(`window.mingshen.getQuickChatState().then(state=>state.session?.id===${JSON.stringify(sessionId)})`), 'Quick Chat session');
  await until(() => quick.evaluate('Boolean(document.querySelector("[data-testid=chat-composer-input]")&&!document.querySelector("[data-testid=chat-composer-input]").disabled)'), 'Quick Chat composer');
  await quick.evaluate('document.querySelector("[data-testid=chat-composer-input]").focus();true');
  await quick.send('Input.insertText', { text: prompt });
  await pointerClick(quick, 'document.querySelector("[data-testid=chat-composer-send]")');
  await until(() => heldResponse, 'local streamed model request', 60_000);
  sendEvent(heldResponse, { type: 'response.reasoning_summary_text.delta', delta: firstReasoning });
  sendEvent(heldResponse, { type: 'response.output_text.delta', delta: firstText });
  const first = await until(async () => {
    const state = await desktop.evaluate('window.mingshen.getQuickChatState()');
    return state.livePreview?.text === firstText && state.livePreview?.reasoning === firstReasoning ? state : null;
  }, 'first stream snapshot');
  assert.ok(first.livePreview.runId);
  runId = first.livePreview.runId;
  assert.equal(first.runState.runId, runId);
  assert.equal(first.runState.status, 'running');
  firstRevision = first.previewRevision;
  assert.ok(Number.isSafeInteger(firstRevision));
  await waitForLive(firstText, firstReasoning, 'first visible stream chunks');
  passed.push('The real Quick Chat window receives and snapshots the first streamed reasoning and text chunks');

  await reloadQuick(rendererPort);
  await waitForLive(firstText, firstReasoning, 'stream restored after reload');
  const afterReload = await desktop.evaluate('window.mingshen.getQuickChatState()');
  assert.equal(afterReload.livePreview.runId, runId);
  assert.equal(afterReload.livePreview.text, firstText);
  assert.equal(afterReload.livePreview.reasoning, firstReasoning);
  assert.equal(afterReload.previewRevision, firstRevision);
  await capture('running-after-reload');
  passed.push('Reload reconstructs exactly the same active run, reasoning and text from the owned main-process snapshot');

  sendEvent(heldResponse, { type: 'response.reasoning_summary_text.delta', delta: laterReasoning });
  sendEvent(heldResponse, { type: 'response.output_text.delta', delta: laterText });
  const second = await until(async () => {
    const state = await desktop.evaluate('window.mingshen.getQuickChatState()');
    return state.livePreview?.text === firstText + laterText && state.livePreview?.reasoning === firstReasoning + laterReasoning ? state : null;
  }, 'continued stream snapshot');
  assert.equal(second.livePreview.runId, runId);
  secondRevision = second.previewRevision;
  assert.ok(secondRevision > firstRevision);
  await waitForLive(firstText + laterText, firstReasoning + laterReasoning, 'continued visible stream without duplicates');
  passed.push('Later real SSE deltas append once to the restored text and reasoning');

  sendEvent(heldResponse, { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 20, output_tokens: 20, total_tokens: 40 } } });
  finishedStream = true;
  heldResponse.end();
  await until(async () => {
    const state = await desktop.evaluate(`window.mingshen.getSessionRunState(${JSON.stringify(sessionId)})`);
    if (state?.runId === runId && ['failed', 'interrupted', 'blocked_policy'].includes(state.status)) throw new Error(`Run failed: ${JSON.stringify(state)}`);
    return state?.runId === runId && state.status === 'completed';
  }, 'actual completed run', 60_000);
  await until(async () => {
    const state = await desktop.evaluate('window.mingshen.getQuickChatState()');
    return state.runState?.runId === runId && state.runState.status === 'completed' && state.livePreview === null;
  }, 'terminal snapshot without a live preview');
  const messages = await desktop.evaluate(`window.mingshen.getSessionMessages(${JSON.stringify(sessionId)})`);
  const replies = messages.filter(message => message.role === 'assistant' && message.parts.some(part => part.type === 'text' || part.type === 'reasoning'));
  assert.equal(replies.length, 1, 'The completed run must persist exactly one assistant answer');
  const answer = replies[0];
  assert.equal(answer.parts.filter(part => part.type === 'text').map(part => part.text).join(''), firstText + laterText);
  assert.equal(answer.parts.filter(part => part.type === 'reasoning').map(part => part.text).join(''), firstReasoning + laterReasoning);
  assert.equal(messages.filter(message => message.role === 'user' && message.parts.some(part => part.type === 'text' && part.text === prompt)).length, 1);
  assert.equal(mainRequests, 1, 'The test run must issue exactly one fixture model request');
  await waitForStoredDom(answer.id);
  await reloadQuick(rendererPort);
  await waitForStoredDom(answer.id);
  const reloadedMessages = await desktop.evaluate(`window.mingshen.getSessionMessages(${JSON.stringify(sessionId)})`);
  const reloadedReplies = reloadedMessages.filter(message => message.role === 'assistant' && message.parts.some(part => part.type === 'text' || part.type === 'reasoning'));
  assert.deepEqual(reloadedReplies, [answer], 'Reload must not create or alter a persisted assistant answer');
  await capture('completed-after-reload');
  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(exceptions, []);
  passed.push('The completed run clears its preview and keeps one exact persisted answer, including reasoning, across another reload');
  complete = true;
} catch (error) {
  failure = error;
} finally {
  const cleanupFailure = error => {
    cleanupErrors.push(String(error.stack || error));
    failure ??= error;
  };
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
            const deny=()=>{throw new Error('Quick Chat fixture blocks network during shutdown')};
            globalThis.fetch=()=>Promise.reject(new Error('Quick Chat fixture blocks network during shutdown'));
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
  for (const client of [quick, desktop, main]) {
    try { client?.close(); } catch (error) { cleanupFailure(error); }
  }
  if (child) {
    outcome = await new Promise(done => {
      const timer = setTimeout(() => done(null), 40_000);
      childExit.then(result => { clearTimeout(timer); done(result); });
    });
    if (!outcome) {
      child.unref();
      cleanupFailure(new Error(`Owned Electron did not exit naturally; retained profile at ${temporary} (PID ${child.pid})`));
    } else if (outcome.code !== 0 || outcome.signal || outcome.error) {
      cleanupFailure(new Error(`Owned Electron did not exit normally: ${JSON.stringify(outcome)}`));
    }
  }
  try {
    closingServer = true;
    server.closeAllConnections();
    if (server.listening) await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
  } catch (error) { cleanupFailure(error); }
  if (fixtureErrors.length && !failure) cleanupFailure(new Error(`Fixture errors: ${fixtureErrors.join('; ')}`));
  if (exceptions.length && !failure) cleanupFailure(new Error(`Renderer exceptions: ${exceptions.join('; ')}`));
  if (complete && !failure && outcome?.code === 0 && !outcome.signal && !outcome.error) {
    try {
      await removeOwnedSmokeDirectory(temporary, 'mingshen-quick-stream-');
      temporaryRemoved = true;
    } catch (error) { cleanupFailure(error); }
  }
  const result = {
    success: complete && !failure, version, identity, startupIdentity, startupVerified, ownedMain, networkGuardInstalled,
    sessionId, runId, firstRevision, secondRevision,
    passed, mainRequests, titleRequests, screenshots, exceptions, fixtureErrors, cleanupErrors,
    outcome, temporaryRemoved, retainedTemporary: temporaryRemoved ? null : temporary,
    failure: failure ? String(failure.stack || failure) : null,
    boundary: 'Synthetic loopback Responses stream and isolated temporary profile; no real provider, account or user database. Reload reconstructs an existing renderer document; renderer crash or destroy/recreate recovery is not exercised.',
  };
  await writeFile(resultPath, JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ...result, resultPath }, null, 2));
}
if (failure) throw failure;
