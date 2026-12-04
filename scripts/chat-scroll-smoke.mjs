import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, parse, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { experimentalExecutable } from './experimental-executable.mjs';
import { acceptPolicies, assertFixtureAppPath, freePort, isolatedEnvironment, verifyIdentity } from './desktop-smoke-fixture.mjs';

const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const temporary = await mkdtemp(resolve(tmpdir(), 'mingshen-chat-scroll-'));
const screenshots = resolve('.impeccable/review', `v1391-chat-scroll-${Date.now()}`);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const passed = [];
const errors = [];
const cleanupErrors = [];
const execFileAsync = promisify(execFile);
const requireBase = JSON.stringify(resolve('apps/desktop/package.json'));
const profile = resolve(temporary, 'profile');
const processIdentityExpression = `(()=>{const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
  return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:app.getAppPath(),userData:app.getPath('userData')}})()`;
let responseStream;
let child;
let renderer;
let main;
let childExited;
let identity;
let outcome;
let failure;
let completed = false;
let ownedMain = false, startupVerified = false, mainPaused = false, networkGuardInstalled = false;
let startupIdentity = null, pausedFrameId = null, temporaryRemoved = false;
let line = 0;
const text = count => Array.from({ length: count }, () => `Output ${++line}: Inspect the earlier reasoning while later content continues to arrive.\n\n`).join('');
const event = value => {
  assert.ok(responseStream && !responseStream.destroyed, 'The local stream must be open');
  responseStream.write(`data: ${JSON.stringify(value)}\n\n`);
};
const append = count => event({ type: 'response.output_text.delta', delta: text(count) });
const server = createServer(async (request, response) => {
  for await (const _chunk of request) {}
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  responseStream = response;
  event({ type: 'response.reasoning_summary_text.delta', delta: 'Initial reasoning summary. This earlier evidence should remain readable while the response grows.\n'.repeat(8) });
  append(36);
});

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
    if (Date.now() >= deadline || child.exitCode !== null || child.signalCode !== null) throw new Error(`Owned inspector port ${port} is not listening`);
    await sleep(100);
  }
}

async function attachTarget(target, kind = 'renderer') {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map(), events = new Map();
  let sequence = 0;
  await new Promise((done, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error(`${kind} inspector handshake timed out`)); }, 15_000);
    socket.addEventListener('open', () => { clearTimeout(timer); done(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`${kind} inspector handshake failed`)); }, { once: true });
    socket.addEventListener('close', () => { clearTimeout(timer); reject(new Error(`${kind} inspector closed during handshake`)); }, { once: true });
  });
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    events.get(message.method)?.(message.params);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Inspector.targetCrashed') errors.push(`${kind} target crashed`);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    message.error ? waiter.reject(new Error(message.error.message)) : waiter.done(message.result);
  });
  socket.addEventListener('close', () => {
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error(`${kind} inspector closed`)); }
    pending.clear();
    for (const waiter of events.values()) waiter.closed();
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

async function connectOwnedPage(port, oldDocumentMarker = null) {
  assert.ok(ownedMain, 'Verify the complete main identity before selecting a renderer');
  await assertOwnedListener(port, true);
  const nonce = randomUUID();
  const code = `(()=>{if(${JSON.stringify(oldDocumentMarker)}!==null&&globalThis.__scrollFixtureOldDocument===${JSON.stringify(oldDocumentMarker)})return false;globalThis.__scrollFixtureNonce=${JSON.stringify(nonce)};return true})()`;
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
          const actual = await client.evaluate('({nonce:globalThis.__scrollFixtureNonce,surface:new URL(location.href).searchParams.get("surface")||"main"})');
          if (actual?.nonce !== nonce || actual.surface !== 'main') { client.close(); continue; }
          await client.send('Runtime.enable');
          await client.send('Page.enable');
          return client;
        } catch { client?.close(); }
      }
    } catch {}
    await sleep(100);
  }
  throw new Error('Could not bind the main renderer to the owned Electron process');
}

async function reloadOwnedRenderer(port) {
  const marker = randomUUID();
  await renderer.evaluate(`globalThis.__scrollFixtureOldDocument=${JSON.stringify(marker)};true`);
  await renderer.send('Page.reload');
  renderer.close();
  renderer = undefined;
  renderer = await connectOwnedPage(port, marker);
}

try {
  await mkdir(screenshots, { recursive: true });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const isolated = await isolatedEnvironment(temporary), mainPort = await freePort();
  const allowed = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_ARCHITEW6432', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'ALLUSERSPROFILE', 'TEMP', 'TMP', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'WORKBUDDY_CONFIG_DIR', 'ZCODE_HOME', 'CODEX_PLUS_STATE_DIR', 'DSH_HOME', 'QODER_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'MSH_EXPERIMENTAL', 'MSH_USER_DATA_DIR', 'MSH_DISABLE_AUTO_DEPENDENCIES', 'MSH_NOTIFICATION_FIXTURE']);
  const env = Object.fromEntries(Object.entries(isolated).filter(([key]) => allowed.has(key.toUpperCase())));
  const home = resolve(temporary, 'home');
  env.HOMEDRIVE = parse(home).root.replace(/[\\/]$/, '');
  env.HOMEPATH = home.slice(env.HOMEDRIVE.length);
  let rendererPort = await freePort(); while (rendererPort === mainPort) rendererPort = await freePort();
  const executable = experimentalExecutable();
  child = spawn(executable, [`--inspect-brk=${mainPort}`, '.', `--remote-debugging-port=${rendererPort}`,
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`, '--disable-background-networking', '--disable-sync',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1'],
  { cwd: resolve('apps/desktop'), env, windowsHide: true, stdio: 'ignore' });
  childExited = new Promise(done => { child.once('error', error => done({ error: String(error) })); child.once('exit', (code, signal) => done({ code, signal })); });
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
  const origin = `http://127.0.0.1:${server.address().port}`;
  const guard = await main.send('Debugger.evaluateOnCallFrame', { callFrameId: pausedFrameId, returnByValue: true, expression: `(()=>{
    if(process.pid!==${child.pid})throw new Error('Startup inspector ownership changed');
    const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${requireBase})('electron');
    const origin=${JSON.stringify(origin)};
    const allowed=value=>{try{return new URL(typeof value==='string'?value:value.url).origin===origin}catch{return false}};
    globalThis.__scrollOriginalFetch=fetch;globalThis.__scrollBlockedFetches=0;
    globalThis.fetch=(input,options)=>{
      if(allowed(input))return globalThis.__scrollOriginalFetch(input,options);
      const url=new URL(input instanceof Request?input.url:String(input));
      if(url.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));
      globalThis.__scrollBlockedFetches++;return Promise.reject(new Error('Scroll fixture blocked a non-local fetch'));
    };
    const net=builtin('net'),connect=net.Socket.prototype.connect;
    net.Socket.prototype.connect=function(...input){
      const args=Array.isArray(input[0])?input[0]:input,raw=args[0];
      const options=typeof raw==='object'&&raw!==null?raw:{port:raw,host:args[1]};
      if(String(options.host||options.hostname)!=='127.0.0.1'||Number(options.port)!==${server.address().port})
        throw new Error('Scroll fixture blocks non-local sockets');
      return connect.apply(this,input);
    };
    const deny=()=>{throw new Error('Scroll fixture blocks non-local network')};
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
  const identityDeadline = Date.now() + 60_000;
  for (;;) {
    const actual = await main.evaluate(processIdentityExpression);
    assertStartupIdentity(actual, executable);
    if (resolve(actual.userData).toLowerCase() === profile.toLowerCase()) { identity = actual; break; }
    assert.ok(Date.now() < identityDeadline, 'Timed out waiting for the owned main isolated profile');
    await sleep(80);
  }
  ownedMain = true;
  renderer = await connectOwnedPage(rendererPort);
  const send = (...args) => renderer.send(...args);
  const evaluate = expression => renderer.evaluate(expression);
  identity = await verifyIdentity(main, renderer, child, executable, temporary, version);
  await send('Page.bringToFront');
  const until = async (expression, timeout = 15000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) { if (await evaluate(expression)) return; await sleep(60); }
    throw new Error(`Timed out: ${expression}`);
  };
  const metrics = () => evaluate("(() => {const el=document.querySelector('.conversation-scroll');return {top:el.scrollTop,height:el.scrollHeight,client:el.clientHeight,gap:el.scrollHeight-el.clientHeight-el.scrollTop};})()");
  const atBottom = () => until("(() => {const el=document.querySelector('.conversation-scroll');return el.scrollHeight-el.clientHeight-el.scrollTop<=8;})()");
  const screenshot = async name => { const image = await send('Page.captureScreenshot', { format: 'png' }); await writeFile(resolve(screenshots, `${name}.png`), Buffer.from(image.data, 'base64')); };
  const settleScroll = async () => {
    let previous = (await metrics()).top;
    let stable = 0;
    for (let attempt = 0; attempt < 30 && stable < 3; attempt++) {
      await sleep(50);
      const current = (await metrics()).top;
      stable = Math.abs(current - previous) <= 1 ? stable + 1 : 0;
      previous = current;
    }
  };
  const verifyHeld = async (label, count = 10) => {
    await settleScroll();
    const before = await metrics();
    append(count);
    await until(`document.querySelector('.message--streaming')?.textContent.includes('Output ${line}:')`);
    await sleep(180);
    const after = await metrics();
    assert.ok(Math.abs(after.top - before.top) <= 2, `${label}: reading position changed: ${JSON.stringify({ before, after })}`);
    assert.ok(after.gap > 100, `${label}: unexpectedly returned to bottom`);
    passed.push(label);
  };
  await acceptPolicies(renderer);
  const sessions = await evaluate(`(async () => {
    const p=await window.mingshen.createProvider({name:'Scroll fixture',baseUrl:'http://127.0.0.1:${server.address().port}/v1',protocol:'openai_responses',authMode:'bearer',apiKey:'local-dummy',keyLabel:'Fixture',neverReveal:true});
    const model=await window.mingshen.createModel({providerId:p.id,modelId:'scroll-fixture',displayName:'Scroll fixture',contextWindow:128000,maxOutputTokens:16000,inputModalities:['text'],toolCalls:false,parallelToolCalls:false,reasoningLevels:['low'],anthropicNoneBehavior:'disabled'});
    const config={providerId:p.id,modelId:model.models[0].id,workspacePath:null,reasoningLevel:'low',permissionMode:'request_approval'};
    const other=await window.mingshen.createSession({...config,title:'Other conversation'});
    const active=await window.mingshen.createSession({...config,title:'Scroll regression'});
    for(const mcp of await window.mingshen.listMcpServers()) if(mcp.enabled) await window.mingshen.setMcpServerEnabled(mcp.id,false);
    return {active,other};
  })()`);
  await reloadOwnedRenderer(rendererPort);
  await until("document.querySelectorAll('.session-row').length===2");
  assert.equal(await evaluate("Boolean(document.querySelector('.chat-scroll-controls'))"), false);
  await evaluate("document.querySelector('.conversation-scroll').dispatchEvent(new WheelEvent('wheel',{deltaY:-80,bubbles:true}));true");
  await sleep(80);
  assert.equal(await evaluate("Boolean(document.querySelector('.chat-scroll-controls'))"), false);
  passed.push('Empty conversations show no unnecessary scroll controls');
  await evaluate(`window.mingshen.sendChat({sessionId:${JSON.stringify(sessions.active.id)},text:'Stream a response to verify reading position.'})`);
  await until("document.querySelector('.message--streaming')?.textContent.includes('Output 36:')");
  await atBottom();
  append(10);
  await until(`document.querySelector('.message--streaming')?.textContent.includes('Output ${line}:')`);
  await atBottom();
  await until("!document.querySelector('.chat-scroll-controls')");
  passed.push('Bottom follows streamed text and reasoning');

  const center = await evaluate("(() => {const r=document.querySelector('.conversation-scroll').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()");
  const readingWidth = await evaluate("document.querySelector('.conversation').getBoundingClientRect().width");
  const beforeWheel = await metrics();
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...center, deltaX: 0, deltaY: -600 });
  await until(`document.querySelector('.conversation-scroll').scrollTop < ${beforeWheel.top - 50}`);
  await verifyHeld('Mouse wheel up retains reading position through later output');
  await until("document.querySelectorAll('.chat-scroll-controls button').length===1");
  assert.equal(await evaluate("document.querySelector('.chat-scroll-controls__latest').getAttribute('aria-label')"), '回到底部并恢复自动跟随');
  assert.equal(await evaluate("document.querySelector('.chat-scroll-controls__latest').getAttribute('title')"), '回到底部并恢复自动跟随');
  assert.equal(await evaluate("document.querySelector('.conversation').getBoundingClientRect().width"), readingWidth);
  assert.ok(await evaluate("(()=>{const b=document.querySelector('.chat-scroll-controls button').getBoundingClientRect(),text=document.querySelector('.conversation').getBoundingClientRect(),view=document.querySelector('.conversation-scroll').getBoundingClientRect();return b.left>=text.right+2&&b.right<=view.right-6;})()"));
  passed.push('One labelled side button combines latest/follow, stays outside the reading column and causes no text reflow');
  await screenshot('v126-scroll-button-zh-night');

  const jump = await evaluate("(() => {const r=document.querySelector('.chat-scroll-controls__latest').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()");
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...jump, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...jump, button: 'left', clickCount: 1 });
  await atBottom();
  await until("!document.querySelector('.chat-scroll-controls')");
  await settleScroll();
  assert.equal(await evaluate("document.activeElement.className"), 'conversation-scroll');
  append(12);
  await until(`document.querySelector('.message--streaming')?.textContent.includes('Output ${line}:')`);
  await atBottom();
  await until("!document.querySelector('.chat-scroll-controls')");
  passed.push('Clicking the side button reaches the latest message and follows subsequent output immediately');

  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...center, deltaX: 0, deltaY: -350 });
  await until("Boolean(document.querySelector('.chat-scroll-controls__latest'))");
  await verifyHeld('Scrolling up after a button click pauses following again');
  await evaluate("document.querySelector('.chat-scroll-controls__latest').focus({preventScroll:true});true");
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await atBottom();
  await until("!document.querySelector('.chat-scroll-controls')");
  assert.equal(await evaluate("document.activeElement.className"), 'conversation-scroll');
  append(8);
  event({ type: 'response.reasoning_summary_text.delta', delta: '\nRESUMED_REASONING: Auto-follow also observes reasoning layout changes.\n'.repeat(6) });
  await until(`document.querySelector('.message--streaming')?.textContent.includes('Output ${line}:') && document.querySelector('.reasoning-block')?.textContent.includes('RESUMED_REASONING')`);
  await atBottom();
  passed.push('Keyboard resume follows later text/reasoning and retains usable focus');

  await evaluate("document.querySelector('.conversation-scroll').scrollTop-=400;true");
  await verifyHeld('Scrolling up after resume pauses again');

  await evaluate("(() => {const el=document.querySelector('.conversation-scroll');el.scrollTop=el.scrollHeight;return true;})()");
  await atBottom();
  // Let the synthetic scroll event restore following before generating more text.
  await settleScroll();
  append(6);
  await until(`document.querySelector('.message--streaming')?.textContent.includes('Output ${line}:')`);
  await atBottom();
  passed.push('Returning to the bottom resumes following');

  await evaluate("document.querySelector('.reasoning-block').open=false;true");
  await settleScroll();
  await atBottom();
  assert.equal(await evaluate("Boolean(document.querySelector('.chat-scroll-controls'))"), false);
  await evaluate("document.querySelector('.reasoning-block').open=true;true");
  await atBottom();
  append(4);
  await until(`document.querySelector('.message--streaming')?.textContent.includes('Output ${line}:')`);
  await atBottom();
  await until("!document.querySelector('.chat-scroll-controls')");
  passed.push('Collapsing and reopening reasoning while at the bottom keeps following enabled');

  await evaluate("document.querySelector('.conversation-scroll').focus();true");
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 });
  await until("(() => {const el=document.querySelector('.conversation-scroll');return el.scrollHeight-el.clientHeight-el.scrollTop>100;})()");
  await verifyHeld('Keyboard Page Up pauses following');

  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36, modifiers: 2 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36, modifiers: 2 });
  await until("document.querySelector('.conversation-scroll').scrollTop < 10");
  await settleScroll();
  const beforeReasoning = await metrics();
  event({ type: 'response.reasoning_summary_text.delta', delta: '\nADDITIONAL_REASONING: New evidence should not interrupt reading the earlier summary.\n'.repeat(8) });
  await until("document.querySelector('.message--streaming .reasoning-block')?.textContent.includes('ADDITIONAL_REASONING')");
  await sleep(120);
  assert.ok(Math.abs((await metrics()).top - beforeReasoning.top) <= 2);
  await verifyHeld('Reading earlier reasoning stays stable as reasoning and text grow');
  await screenshot('v123-scroll-reasoning-zh-night');

  await evaluate("(() => {const el=document.querySelector('.conversation-scroll');el.scrollTop=el.scrollHeight;return true;})()");
  await atBottom();
  // Direct scroll simulates a scrollbar thumb move without a wheel/key event.
  await evaluate("document.querySelector('.conversation-scroll').scrollTop-=450;true");
  await sleep(120);
  await verifyHeld('Scrollbar-position changes pause following');

  await evaluate("(() => {const el=document.querySelector('.conversation-scroll');el.scrollTop=el.scrollHeight;return true;})()");
  await atBottom();
  append(4);
  await until(`document.querySelector('.message--streaming')?.textContent.includes('Output ${line}:')`);
  await evaluate("(() => {const el=document.querySelector('.conversation-scroll');el.dispatchEvent(new WheelEvent('wheel',{deltaY:-2,bubbles:true}));el.scrollTop-=2;return true;})()");
  await sleep(60);
  await verifyHeld('Small upward gesture cancels pending follow frames');

  await send('Emulation.setDeviceMetricsOverride', { width: 1040, height: 680, deviceScaleFactor: 1, mobile: false });
  await evaluate("document.querySelector('.desktop-caption__actions button[aria-label=\"中文 / English\"]').click();document.documentElement.dataset.theme='day';true");
  await sleep(160);
  await verifyHeld('Compact window and language/theme changes retain the paused scroll');
  assert.equal(await evaluate("document.querySelector('.chat-scroll-controls__latest').getAttribute('aria-label')"), 'Jump to latest and resume auto-follow');
  const layout = await evaluate("(() => {const a=document.querySelector('.chat-scroll-controls').getBoundingClientRect(),s=document.querySelector('.conversation-scroll').getBoundingClientRect(),c=document.querySelector('.composer-wrap').getBoundingClientRect(),text=document.querySelector('.conversation').getBoundingClientRect();return {inside:a.left>=s.left&&a.right<=s.right&&a.top>=s.top&&a.bottom<=s.bottom&&a.bottom<c.top,outsideText:a.left>=text.right+2,overflow:document.documentElement.scrollWidth>innerWidth,buttons:[...document.querySelectorAll('.chat-scroll-controls button')].map(b=>{const r=b.getBoundingClientRect();return {width:r.width,height:r.height,overflow:b.scrollWidth>b.clientWidth}})};})()");
  assert.ok(layout.inside && layout.outsideText && !layout.overflow && layout.buttons.length===1 && layout.buttons.every(b => b.width>=32 && b.height>=32 && !b.overflow), JSON.stringify(layout));
  passed.push('English/day single side button fits a compact window without covering text or the composer');
  await screenshot('v126-scroll-button-en-day-compact');

  event({ type: 'response.completed', response: { usage: { input_tokens: 20, output_tokens: 500, total_tokens: 520 } } });
  responseStream.end();
  await until("document.querySelector('.run-status')?.textContent.includes('Completed')");
  assert.ok((await metrics()).gap > 100, 'Completion must not jump to the bottom');
  passed.push('Completed response does not pull a reader down');
  await evaluate("document.querySelector('.chat-scroll-controls__latest').click();true");
  await atBottom();
  await until("!document.querySelector('.chat-scroll-controls')");
  passed.push('Completed conversations use the same single button to reach the latest message');
  for (let index=0; index<4; index++) {
    await evaluate("document.querySelector('.conversation-scroll').scrollTop-=350;true");
    await until("Boolean(document.querySelector('.chat-scroll-controls'))");
    await evaluate("[...document.querySelectorAll('.session-row__title')].find(el=>el.textContent==='Other conversation').click();true");
    await until("Boolean(document.querySelector('.conversation-empty')) && !document.querySelector('.chat-scroll-controls')");
    await evaluate("[...document.querySelectorAll('.session-row__title')].find(el=>el.textContent==='Scroll regression').click();true");
    await until("document.querySelectorAll('.message').length>=2");
    await atBottom();
    await until("!document.querySelector('.chat-scroll-controls')");
  }
  passed.push('Opening a conversation still positions its latest messages');
  assert.equal((await evaluate('window.mingshen.getAppInfo()')).version, version);
  assert.ok((await evaluate("window.mingshen.readPolicy('manual','zh-CN')")).includes('保持阅读位置'));
  assert.ok((await evaluate("window.mingshen.readPolicy('manual','zh-CN')")).includes('恢复自动跟随'));
  assert.ok((await evaluate("window.mingshen.readPolicy('changelog','en')")).includes('single down-arrow'));
  assert.ok((await evaluate("window.mingshen.readPolicy('changelog','en')")).includes('Fixed forced scrolling'));
  assert.deepEqual(errors, []);
  completed = true;
} catch (error) {
  failure = String(error.stack || error);
  console.error(JSON.stringify({ passed, errors, ui: await renderer?.evaluate("({selected:document.querySelector('.session-row--selected')?.innerText,empty:Boolean(document.querySelector('.conversation-empty')),messages:document.querySelectorAll('.message').length,controls:document.querySelector('.chat-scroll-controls')?.outerHTML,top:document.querySelector('.conversation-scroll')?.scrollTop,height:document.querySelector('.conversation-scroll')?.scrollHeight,client:document.querySelector('.conversation-scroll')?.clientHeight})").catch(() => null) }, null, 2));
  if (renderer) { const image = await renderer.send('Page.captureScreenshot', { format: 'png' }).catch(() => null); if (image) await writeFile(resolve(screenshots, 'failure.png'), Buffer.from(image.data, 'base64')); }
  console.error(error);process.exitCode = 1;
} finally {
  const cleanupFailure = error => {
    const detail = String(error.stack || error);
    cleanupErrors.push(detail);
    failure ??= detail;
    process.exitCode = 1;
  };
  if (child && child.exitCode === null && child.signalCode === null && startupVerified) {
    let requested = false;
    if (mainPaused && pausedFrameId) {
      try {
        const current = await main.send('Debugger.evaluateOnCallFrame', { callFrameId: pausedFrameId, returnByValue: true, expression: processIdentityExpression });
        assert.ok(!current.exceptionDetails, 'Could not recheck paused ownership before normal quit');
        assertStartupIdentity(current.result.value, experimentalExecutable(), 'paused-loader');
        const quit = await main.send('Debugger.evaluateOnCallFrame', { callFrameId: pausedFrameId, returnByValue: true, expression: `(()=>{
          if(process.pid!==${child.pid})throw new Error('Startup ownership changed before quit');
          const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${requireBase})('electron');
          if(!${networkGuardInstalled}){
            const deny=()=>{throw new Error('Scroll fixture blocks network during shutdown')};
            globalThis.fetch=()=>Promise.reject(new Error('Scroll fixture blocks network during shutdown'));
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
    if (!requested) cleanupFailure(new Error('No verified application was available for normal quit; the process and fixture remain untouched'));
  }
  for (const client of [renderer, main]) {
    try { client?.close(); } catch (error) { cleanupFailure(error); }
  }
  if (child) {
    outcome = await new Promise(done => {
      const timer = setTimeout(() => done(null), 40_000);
      childExited.then(result => { clearTimeout(timer); done(result); });
    });
    if (!outcome) {
      child.unref();
      cleanupFailure(new Error(`Owned Electron did not exit naturally; retained profile at ${temporary} (PID ${child.pid})`));
    } else if (outcome.code !== 0 || outcome.signal || outcome.error) {
      cleanupFailure(new Error(`Owned Electron did not exit normally: ${JSON.stringify(outcome)}`));
    }
  }
  try {
    server.closeAllConnections();
    if (server.listening) await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
  } catch (error) { cleanupFailure(error); }
  if (errors.length && !failure) cleanupFailure(new Error(`Fixture errors: ${errors.join('; ')}`));
  if (completed && !failure && outcome?.code === 0 && !outcome.signal && !outcome.error) {
    try {
      const local = relative(resolve(tmpdir()), temporary);
      assert.ok(local && !local.startsWith('..') && !isAbsolute(local), 'Invalid temporary cleanup path');
      await rm(temporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      temporaryRemoved = true;
    } catch (error) { cleanupFailure(error); }
  }
  await writeFile(resolve(screenshots, 'result.json'), JSON.stringify({
    success: completed && !failure, version, identity, startupIdentity, startupVerified, ownedMain, networkGuardInstalled,
    outcome, passed, outputParagraphs: line, errors, cleanupErrors, failure, temporaryRemoved,
    retainedTemporary: temporaryRemoved ? null : temporary,
    boundary: 'Synthetic loopback Responses stream and isolated temporary profile; no real provider, account or user database. Scroll behavior assertions run only on the nonce-bound owned renderer.',
  }, null, 2));
  console.log(`Evidence: ${resolve(screenshots, 'result.json')}`);
}
