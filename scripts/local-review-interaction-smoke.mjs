import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { removeOwnedSmokeDirectory } from "./cleanup-desktop-smoke.mjs";
import { experimentalExecutable } from "./experimental-executable.mjs";
import { assertFixtureAppPath, pointerClick } from "./desktop-smoke-fixture.mjs";
import { captureNativeSmokeScreenshot, resizeOwnedSmokeViewport } from "./native-smoke-viewport.mjs";

const desktop = resolve("apps/desktop");
const entry = resolve(process.env.MSH_REVIEW_BUILD_ENTRY || join(desktop, "out/main/index.js"));
assert.ok(isAbsolute(entry));
assert.equal(entry, join(desktop, "out/main/index.js"), "Only the source experimental build may be exercised");
const keepFixture = process.argv.includes("--keep-fixture");
const temporary = await mkdtemp(join(tmpdir(), "mingshen-review-interaction-"));
const profile = join(temporary, "profile");
const workspace = join(temporary, "workspace");
const evidence = resolve(".impeccable/review", `review-interaction-${Date.now()}`);
const executable = experimentalExecutable();
const version = JSON.parse(await readFile(resolve("package.json"), "utf8")).version;
const execFileAsync = promisify(execFile);
const q = JSON.stringify;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const errors = [];
const checks = [];
const measurements = {};
const rendererDiagnosticLimit = 512;
const rendererDiagnostics = { events: [], droppedEvents: 0, domains: [] };
measurements.rendererDiagnostics = rendererDiagnostics;
const observeRenderer = (event, details = {}) => {
  if (rendererDiagnostics.events.length >= rendererDiagnosticLimit) {
    rendererDiagnostics.droppedEvents += 1;
    return;
  }
  rendererDiagnostics.events.push({ at: new Date().toISOString(), stage, event, ...details });
};
const cleanupErrors = [];
const captures = [];
const applicationOutput = { stdout: [], stderr: [] };
const applicationOutputBytes = { stdout: 0, stderr: 0 };
const applicationOutputLimit = 512 * 1024;
const applicationLifecycle = [];
const observeChild = (event, details = {}) => applicationLifecycle.push({ at: new Date().toISOString(), stage, event, ...details });
let child, exited, closed, main, renderer, rendererRaw, stage = "setup";
let applicationStdioClosed = false;
let identity, startupIdentity, osIdentity, outcome, failure, pausedFrame;
let completed = false, startupVerified = false, mainVerified = false, rendererVerified = false, temporaryRemoved = false;
let networkGuardInstalled = false, currentNonce = null, rendererIdentityFailure;
let workerDebuggerFailure;
let mainPort, rendererPort;

function assertMainIdentity(actual) {
  assert.equal(actual.pid, child.pid);
  assert.equal(resolve(actual.executable).toLowerCase(), resolve(executable).toLowerCase());
  assert.equal(resolve(actual.cwd).toLowerCase(), desktop.toLowerCase());
  assert.ok(actual.argv.includes(`--mingshen-user-data=${profile}`));
  assert.ok(actual.argv.includes(`--user-data-dir=${profile}`));
}

async function verifyProcess() {
  assert.equal(process.platform, "win32", "The fixture verifies Windows process ownership");
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-Command",
    `$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${child.pid}'; if($null -eq $p){exit 2}; $p | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress`],
  { windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 });
  const actual = JSON.parse(stdout.replace(/^\uFEFF/, "").trim());
  assert.equal(actual.ProcessId, child.pid);
  assert.equal(resolve(actual.ExecutablePath).toLowerCase(), resolve(executable).toLowerCase());
  const commandLine = actual.CommandLine.toLowerCase();
  for (const argument of [`--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`, `--inspect-brk=${mainPort}`]) {
    assert.ok(commandLine.includes(argument.toLowerCase()), `Owned process is missing ${argument}`);
  }
  osIdentity = actual;
}

async function ownedListener(port, wait = false) {
  const deadline = Date.now() + (wait ? 45000 : 0);
  for (;;) {
    const { stdout } = await execFileAsync("netstat.exe", ["-ano", "-p", "tcp"], { windowsHide: true, timeout: 10000, maxBuffer: 8 * 1024 * 1024 });
    const owners = stdout.split(/\r?\n/).flatMap((line) => {
      const fields = line.trim().split(/\s+/);
      return fields[0]?.toUpperCase() === "TCP" && fields[1]?.endsWith(`:${port}`)
        && fields[2]?.endsWith(":0") && /^\d+$/.test(fields.at(-1) || "") ? [Number(fields.at(-1))] : [];
    });
    if (owners.length) {
      assert.ok(owners.every((pid) => pid === child.pid), `Port ${port} is owned by another process`);
      await verifyProcess();
      return;
    }
    if (Date.now() >= deadline || child.exitCode !== null) throw new Error(`Owned port ${port} is not listening`);
    await sleep(100);
  }
}

async function freePort() {
  const server = createServer();
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  const port = server.address().port;
  await new Promise((done, reject) => server.close((error) => (error ? reject(error) : done())));
  return port;
}

async function connect(target, label) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, reject) => {
    const cleanup = () => { clearTimeout(timer); socket.removeEventListener("open", opened); socket.removeEventListener("error", failed); socket.removeEventListener("close", closed); };
    const opened = () => { cleanup(); done(); };
    const failed = (error) => { cleanup(); socket.close(); reject(error instanceof Error ? error : new Error(`${label} inspector connection failed`)); };
    const closed = () => { cleanup(); reject(new Error(`${label} inspector closed before opening`)); };
    const timer = setTimeout(() => failed(new Error(`${label} inspector connection timeout`)), 30000);
    socket.addEventListener("open", opened, { once: true });
    socket.addEventListener("error", failed, { once: true });
    socket.addEventListener("close", closed, { once: true });
  });
  const pending = new Map();
  const events = new Map();
  const workerPending = new Map();
  const workerSessions = new Set();
  const rendererRequests = new Map();
  const rendererWorkerTargets = new Set();
  let workerSequence = 0, ownedWorkerDebugging = false;
  let id = 0;
  const rejectWorkerCommand = (key, error) => {
    const waiter = workerPending.get(key);
    if (!waiter) return;
    workerPending.delete(key);
    clearTimeout(waiter.timer);
    waiter.reject(error);
  };
  const resumeOwnedWorker = async (params) => {
    assert.equal(label, "main");
    assert.ok(ownedWorkerDebugging && startupVerified && networkGuardInstalled, "Worker debugger requires verified isolated startup");
    assertMainIdentity(startupIdentity);
    assert.equal(params?.workerInfo?.type, "worker");
    assert.match(params.workerInfo.workerId, /^[0-9]+$/);
    assert.ok(typeof params.sessionId === "string" && params.sessionId.length > 0 && params.sessionId.length <= 128);
    if (workerSessions.has(params.sessionId)) throw new Error("Duplicate worker debugger session");
    workerSessions.add(params.sessionId);
    const commandId = ++workerSequence;
    const key = `${params.sessionId}:${commandId}`;
    const started = Date.now();
    // NodeWorker sessions are nested in this owned main inspector, never discovered from external targets.
    await new Promise((done, reject) => {
      const timer = setTimeout(() => rejectWorkerCommand(key, new Error("Owned worker debugger resume timed out")), 1000);
      workerPending.set(key, { done, reject, timer, sessionId: params.sessionId });
      void send("NodeWorker.sendMessageToWorker", {
        sessionId: params.sessionId,
        message: q({ id: commandId, method: "Runtime.runIfWaitingForDebugger" }),
      }).catch((error) => rejectWorkerCommand(key, error));
    });
    measurements.workerDebugger.resumed.push({
      workerId: params.workerInfo.workerId, sessionId: params.sessionId,
      waitingForDebugger: params.waitingForDebugger === true, acknowledgementMs: Date.now() - started,
    });
  };
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (label === "main" && message.method === "NodeWorker.attachedToWorker") {
      void resumeOwnedWorker(message.params).catch((error) => {
        workerDebuggerFailure = String(error);
        errors.push(`Owned worker debugger: ${workerDebuggerFailure}`);
      });
    }
    if (label === "main" && message.method === "NodeWorker.receivedMessageFromWorker") {
      const reply = JSON.parse(message.params.message);
      const key = `${message.params.sessionId}:${reply.id}`;
      const workerWaiter = workerPending.get(key);
      if (workerWaiter) {
        if (reply.error) rejectWorkerCommand(key, new Error(reply.error.message));
        else { workerPending.delete(key); clearTimeout(workerWaiter.timer); workerWaiter.done(reply.result); }
      }
    }
    if (label === "main" && message.method === "NodeWorker.detachedFromWorker") {
      for (const [key, waiter] of workerPending) {
        if (waiter.sessionId === message.params.sessionId) rejectWorkerCommand(key, new Error("Owned worker debugger detached before acknowledgement"));
      }
    }
    const eventWaiter = events.get(message.method);
    if (eventWaiter) { clearTimeout(eventWaiter.timer); events.delete(message.method); eventWaiter.done(message.params); }
    if (label === "renderer" && rendererVerified && (message.method === "Runtime.executionContextsCleared"
      || (message.method === "Page.frameNavigated" && !message.params.frame.parentId))) {
      revokeRendererIdentity(`Unexpected renderer lifecycle event: ${message.method}`);
    }
    if (label === "renderer" && message.method === "Runtime.exceptionThrown") {
      errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    }
    if (label === "renderer") {
      const params = message.params;
      if (message.method === "Log.entryAdded") {
        const entry = params.entry;
        observeRenderer(message.method, { source: entry.source, level: entry.level,
          text: entry.text?.slice(0, 4000), url: entry.url, lineNumber: entry.lineNumber,
          workerId: entry.workerId, networkRequestId: entry.networkRequestId,
          frames: entry.stackTrace?.callFrames?.slice(0, 8) });
      }
      if (message.method === "Network.requestWillBeSent" &&
          (params.type === "Worker" || /review-diff/.test(params.request.url))) {
        if (rendererRequests.size < 128) rendererRequests.set(params.requestId, params.request.url);
        observeRenderer(message.method, { requestId: params.requestId, type: params.type,
          url: params.request.url, initiator: params.initiator?.type });
      }
      if (message.method === "Network.responseReceived" && rendererRequests.has(params.requestId)) {
        observeRenderer(message.method, { requestId: params.requestId, type: params.type,
          url: params.response.url, status: params.response.status, mimeType: params.response.mimeType,
          fromDiskCache: params.response.fromDiskCache, fromServiceWorker: params.response.fromServiceWorker });
      }
      if (message.method === "Network.loadingFailed") {
        observeRenderer(message.method, { requestId: params.requestId, type: params.type,
          url: rendererRequests.get(params.requestId), errorText: params.errorText,
          canceled: params.canceled, blockedReason: params.blockedReason });
      }
      if (["Target.targetCreated", "Target.targetInfoChanged"].includes(message.method) &&
          params.targetInfo?.type === "worker") {
        if (rendererWorkerTargets.size < 128) rendererWorkerTargets.add(params.targetInfo.targetId);
        observeRenderer(message.method, { targetId: params.targetInfo.targetId,
          type: params.targetInfo.type, url: params.targetInfo.url, attached: params.targetInfo.attached });
      }
      if (["Target.targetDestroyed", "Target.targetCrashed"].includes(message.method) &&
          rendererWorkerTargets.has(params.targetId)) {
        observeRenderer(message.method, { targetId: params.targetId, status: params.status, errorCode: params.errorCode });
        rendererWorkerTargets.delete(params.targetId);
      }
      if (message.method === "Inspector.targetCrashed") observeRenderer(message.method, params);
    }
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    message.error ? waiter.reject(new Error(message.error.message)) : waiter.done(message.result);
  });
  const dispose = () => {
    ownedWorkerDebugging = false;
    for (const key of workerPending.keys()) rejectWorkerCommand(key, new Error(`${label} worker debugger connection closed`));
    workerSessions.clear();
    if (label === "renderer") revokeRendererIdentity("Renderer inspector closed");
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`${label} connection closed`));
    }
    pending.clear();
    for (const waiter of events.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`${label} connection closed before event`));
    }
    events.clear();
  };
  socket.addEventListener("close", dispose);
  const send = (method, params = {}) => new Promise((done, reject) => {
    const sequence = ++id;
    if (socket.readyState !== WebSocket.OPEN) return reject(new Error(`${label} connection closed`));
    const timer = setTimeout(() => { pending.delete(sequence); reject(new Error(`${label}: ${method} timed out`)); }, 60000);
    pending.set(sequence, { done, reject, timer });
    socket.send(q({ id: sequence, method, params }));
  });
  return {
    send,
    enableOwnedWorkers: async () => {
      assert.equal(label, "main");
      assert.ok(startupVerified && networkGuardInstalled, "Worker debugger requires verified isolated startup");
      assertMainIdentity(startupIdentity);
      measurements.workerDebugger = { enabled: true, resumed: [] };
      ownedWorkerDebugging = true;
      await send("NodeWorker.enable", { waitForDebuggerOnStart: false });
    },
    evaluate: async (expression) => {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    },
    event: (method) => new Promise((done, reject) => {
      const timer = setTimeout(() => { events.delete(method); reject(new Error(`${method} timed out`)); }, 15000);
      events.set(method, { timer, done, reject });
    }),
    close: () => { dispose(); socket.close(); },
  };
}

async function connectPort(port, filter, label) {
  await ownedListener(port, true);
  for (let i = 0; i < 450; i++) {
    const targets = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) }).then((response) => response.json()).catch(() => []);
    const target = targets.find((item) => item.webSocketDebuggerUrl && filter(item));
    if (target) {
      const connection = await connect(target, label);
      try { await ownedListener(port); } catch (error) { connection.close(); throw error; }
      return connection;
    }
    await sleep(100);
  }
  throw new Error(`${label} inspector unavailable`);
}

function revokeRendererIdentity(reason) {
  rendererVerified = false; currentNonce = null; rendererIdentityFailure = reason;
}

async function evaluateOwned(expression) {
  assert.ok(rendererVerified && currentNonce, "Review fixture renderer identity is not verified");
  const nonce = currentNonce;
  try {
    const value = await rendererRaw.evaluate(`(async()=>{
      const verify=()=>{if(globalThis.__reviewFixtureNonce!==${q(nonce)})throw new Error('Review fixture renderer identity mismatch')};
      verify();const value=await (0,eval)(${q(expression)});verify();return value;
    })()`);
    assert.ok(rendererVerified && currentNonce === nonce, "Review fixture renderer identity changed during operation");
    return value;
  } catch (error) {
    if (/context|navigat|destroyed|reload|identity/i.test(String(error))) {
      revokeRendererIdentity(String(error));
      throw new Error("Review fixture renderer identity revoked", { cause: error });
    }
    throw error;
  }
}

async function sendOwned(method, params = {}) {
  await evaluateOwned("true");
  const nonce = currentNonce;
  try {
    const result = await rendererRaw.send(method, params);
    assert.ok(rendererVerified && currentNonce === nonce, "Review fixture renderer identity changed during command");
    await evaluateOwned("true");
    return result;
  } catch (error) {
    revokeRendererIdentity(String(error));
    throw new Error("Review fixture renderer identity revoked", { cause: error });
  }
}

async function verifyRenderer(oldMarker = null) {
  assert.ok(mainVerified, "Main identity must be verified before renderer binding");
  rendererVerified = false; currentNonce = null;
  const nonce = randomUUID();
  const script = `(()=>{if(${q(oldMarker)}!==null&&globalThis.__reviewOldDocument===${q(oldMarker)})return false;globalThis.__reviewFixtureNonce=${q(nonce)};return true})()`;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline && !rendererVerified) {
    const injected = await main.evaluate(`(async()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${q(join(desktop, "package.json"))})('electron');
      const windows=BrowserWindow.getAllWindows().filter(win=>{if(win.isDestroyed()||win.webContents.isLoading())return false;
        const raw=win.webContents.getURL();if(!raw)return false;const u=new URL(raw);return u.pathname.endsWith('/renderer/index.html')&&!u.searchParams.get('surface')});
      if(windows.length!==1)return false;return windows[0].webContents.executeJavaScript(${q(script)});})()`);
    if (injected) {
      rendererVerified = await rendererRaw.evaluate(`globalThis.__reviewFixtureNonce===${q(nonce)}`);
      if (rendererVerified) currentNonce = nonce;
    }
    if (!rendererVerified) await sleep(100);
  }
  assert.ok(rendererVerified, "Renderer nonce does not belong to the verified main process");
}

async function wait(expression, timeout = 45000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    if (workerDebuggerFailure) throw new Error(`Owned worker debugger: ${workerDebuggerFailure}`);
    try { if (await renderer.evaluate(expression)) return; } catch (error) {
      if (!rendererVerified || /identity/i.test(String(error))) throw error;
      last = String(error);
    }
    await sleep(100);
  }
  throw new Error(`${stage}: timed out on ${expression}${last ? ` (${last})` : ""}`);
}

async function click(expression) {
  assert.ok(rendererVerified, "Refusing UI input to an unverified renderer");
  await wait(`Boolean((${expression})?.getClientRects().length&&!(${expression}).disabled)`);
  const observation = { expression, pointerGuard: "desktop-smoke-fixture.pointerClick", budgetMs: 2000, events: [] };
  (measurements.pointerClicks ??= []).push(observation);
  await renderer.evaluate(`(()=>{
    const target=${expression};target.scrollIntoView({block:'nearest',inline:'nearest'});
    globalThis.__reviewPointerTrace={target,events:[]};
    if(!globalThis.__reviewPointerObserver){
      globalThis.__reviewPointerObserver=true;
      for(const type of ['pointerdown','pointerup','click'])document.addEventListener(type,event=>{
        const trace=globalThis.__reviewPointerTrace;if(!trace)return;
        trace.events.push({type,trusted:event.isTrusted,x:event.clientX,y:event.clientY,
          targetTag:event.target?.tagName,
          targetTestId:event.target?.closest?.('[data-testid]')?.getAttribute('data-testid')??null,
          requestedTarget:event.target===trace.target||trace.target.contains(event.target)});
      },true);
    }return true;
  })()`);
  await pointerClick(renderer, expression);
  observation.events = await renderer.evaluate('globalThis.__reviewPointerTrace.events');
  assert.deepEqual(observation.events.map(event=>[event.type,event.trusted,event.requestedTarget]),
    [['pointerdown',true,true],['pointerup',true,true],['click',true,true]], 'One trusted click must reach the settled requested control');
}
const query = (selector) => `document.querySelector(${q(selector)})`;
async function clickStableSubmit(label) {
  assert.ok(rendererVerified, "Refusing submit input to an unverified renderer");
  const observation = { label, beforeMove: [], afterMove: [], events: [] };
  (measurements.submitClicks ??= []).push(observation);
  await main.evaluate(`(()=>{
    if(process.pid!==${child.pid})throw new Error('Review submit observer ownership changed');
    if(globalThis.__reviewSubmitTrace)return true;
    const ipc=process.getBuiltinModule('module').createRequire(${q(join(desktop, "package.json"))})('electron').ipcMain;
    const channel='local-review:submit',original=ipc._invokeHandlers.get(channel);
    if(!original)throw new Error('Missing review submit observer handler');
    const calls=globalThis.__reviewSubmitTrace=[];
    ipc.removeHandler(channel);ipc.handle(channel,async(...args)=>{
      const input=args[1],call={startedAt:Date.now(),sessionId:input?.request?.sessionId,
        scope:input?.request?.scope,comments:input?.comments?.length,
        paths:input?.comments?.map(comment=>comment.path)};
      calls.push(call);
      try{const result=await original(...args);Object.assign(call,{completedAt:Date.now(),ok:result?.ok,
        staleFiles:result?.staleFiles,formattedCharacters:result?.formattedText?.length??0});return result}
      catch(error){Object.assign(call,{completedAt:Date.now(),error:String(error)});throw error}
    });return true;
  })()`);
  observation.ipcBefore = await main.evaluate('globalThis.__reviewSubmitTrace.length');
  await wait(`Boolean(${query('[data-testid=local-review-submit]')}?.getClientRects().length&&!${query('[data-testid=local-review-submit]')}.disabled)`);
  await renderer.evaluate(`(()=>{
    globalThis.__reviewSubmitPointerEvents=[];
    if(!globalThis.__reviewSubmitPointerObserver){
      globalThis.__reviewSubmitPointerObserver=true;
      for(const type of ['pointerdown','pointerup','click'])document.addEventListener(type,event=>{
        const button=document.querySelector('[data-testid=local-review-submit]'),target=event.target;
        globalThis.__reviewSubmitPointerEvents.push({type,trusted:event.isTrusted,at:performance.now(),
          x:event.clientX,y:event.clientY,targetTag:target?.tagName,
          targetTestId:target?.closest?.('[data-testid]')?.getAttribute('data-testid')??null,
          targetDisabled:target?.closest?.('button')?.disabled??null,
          submitTarget:Boolean(button&&(target===button||button.contains(target))),
          submitConnected:button?.isConnected??false,submitDisabled:button?.disabled??null});
      },true);
    }
    document.querySelector('[data-testid=local-review-submit]').scrollIntoView({block:'nearest',inline:'nearest'});
    return true;
  })()`);
  const settle = async (target, point = null) => {
    const snapshots = [];
    for (let i = 0; i < 2; i++) {
      if (i) await sleep(40);
      snapshots.push(await renderer.evaluate(`(()=>{
      const el=document.querySelector('[data-testid=local-review-submit]');
        if(!el)return{connected:false,enabled:false};const r=el.getBoundingClientRect();
        const x=${point ? point.x : 'r.left+r.width/2'},y=${point ? point.y : 'r.top+r.height/2'},hit=document.elementFromPoint(x,y);
        return{connected:el.isConnected,enabled:!el.disabled,left:r.left,top:r.top,width:r.width,height:r.height,x,y,
          visibilityState:document.visibilityState,hasFocus:document.hasFocus(),
          hitTag:hit?.tagName,hitTestId:hit?.closest?.('[data-testid]')?.getAttribute('data-testid')??null,
          reachable:Boolean(hit&&(hit===el||el.contains(hit)))};
      })()`));
    }
    observation[target].push(...snapshots);
    const [first, second] = snapshots;
    return snapshots.every(sample => sample.connected && sample.enabled && sample.reachable && sample.width > 0 && sample.height > 0)
      && ['left', 'top', 'width', 'height'].every(field => Math.abs(first[field] - second[field]) <= 0.5)
      ? second : null;
  };
  let point;
  let afterMove;
  const deadline = Date.now() + 5000;
  observation.pointerMoves = 0;
  do {
    point = await settle('beforeMove');
    if (point) {
      await renderer.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none' });
      observation.pointerMoves++;
      afterMove = await settle('afterMove', point);
    }
    if (!afterMove) await sleep(40);
  } while (!afterMove && Date.now() < deadline);
  assert.ok(point && afterMove, `Submit did not remain pointer-reachable within the original deadline: ${label}`);
  observation.beforePress = await renderer.evaluate(`(()=>{const el=${query('[data-testid=local-review-submit]')},hit=document.elementFromPoint(${point.x},${point.y});
    return{connected:el?.isConnected??false,enabled:!!el&&!el.disabled,reachable:!!el&&!!hit&&(hit===el||el.contains(hit)),
      hitTag:hit?.tagName,hitTestId:hit?.closest?.('[data-testid]')?.getAttribute('data-testid')??null}})()`);
  assert.ok(observation.beforePress.connected && observation.beforePress.enabled && observation.beforePress.reachable);
  await renderer.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1 });
  await renderer.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 0, clickCount: 1 });
  observation.events = await renderer.evaluate('globalThis.__reviewSubmitPointerEvents');
  assert.deepEqual(observation.events.map(event => [event.type, event.trusted, event.submitTarget]),
    [['pointerdown', true, true], ['pointerup', true, true], ['click', true, true]], 'One trusted click must reach the settled submit button');
}
async function fill(selector, text) {
  await click(query(selector));
  await renderer.send("Input.insertText", { text });
}
async function key(name, code, windowsVirtualKeyCode, modifiers = 0) {
  for (const type of ["keyDown", "keyUp"]) await renderer.send("Input.dispatchKeyEvent", {
    type, key: name, code, windowsVirtualKeyCode, modifiers,
    ...(type === "keyDown" && name === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {}),
  });
}
async function palette() {
  await key("P", "KeyP", 80, 10);
  await wait('Boolean(document.querySelector("[data-testid=command-palette-input]"))');
}
async function addComment(selector, text) {
  await click(query(selector));
  await fill("[data-testid=local-review-comment-input]", text);
  await click(query("[data-testid=local-review-add-comment]"));
  await wait(`document.querySelector('[data-testid=local-review-pending]')?.textContent.includes(${q(text)})`);
}
async function capture(name) {
  assert.ok(rendererVerified, "Refusing to capture an unverified renderer");
  const image = await captureNativeSmokeScreenshot(renderer);
  await writeFile(join(evidence, `${name}.png`), Buffer.from(image.data, "base64"));
  captures.push(`${name}.png`);
}
async function page(kind, direction = "next") {
  const nav = `[data-review-pagination="${kind}"]`;
  const before = await renderer.evaluate(`${query(`${nav} span`)}?.textContent`);
  assert.ok(before, `Missing ${kind} pagination`);
  const observation = { kind, direction, before, startedAt: new Date().toISOString() };
  (measurements.pagination ??= []).push(observation);
  try {
    await click(query(`${nav} button[aria-label$="${direction === "next" ? "下一页" : "上一页"}"]`));
    observation.clickedAt = new Date().toISOString();
    await wait(`${query(`${nav} span`)}?.textContent&&${query(`${nav} span`)}.textContent!==${q(before)}`);
    return renderer.evaluate(`${query(`${nav} span`)}.textContent`);
  } finally {
    observation.finishedAt = new Date().toISOString();
    observation.after = await renderer.evaluate(`(()=>({
      label:${query(`${nav} span`)}?.textContent??null,
      error:document.querySelector('.local-review__error[role=alert]')?.textContent??null,
      selectedPath:document.querySelector('.local-review__diff header code')?.textContent??null,
      rows:document.querySelectorAll('.local-review__line').length
    }))()`).catch(error => ({ observationFailure: String(error) }));
  }
}
async function findFile(path) {
  const selector = `[data-review-file="${path}"] .local-review__file-main`;
  for (let attempt = 0; attempt < 10; attempt++) {
    if (await renderer.evaluate(`Boolean(${query(selector)})`)) return selector;
    const next = '[data-review-pagination="files"] button[aria-label="文件下一页"]';
    assert.equal(await renderer.evaluate(`Boolean(${query(next)}&&!${query(next)}.disabled)`), true, `File not reachable through bounded pages: ${path}`);
    await page("files");
  }
  throw new Error(`Too many file pages while locating ${path}`);
}
async function selectFile(path) {
  await click(query(await findFile(path)));
  await wait(`document.querySelector('.local-review__diff header code')?.textContent===${q(path)}`);
}
async function selectScope(scope) {
  await click(query(`[data-testid="local-review"] [role="tab"][data-review-scope="${scope}"]`));
  await wait(`document.querySelector('[data-testid=local-review]')?.dataset.reviewScope===${q(scope)}&&Boolean(document.querySelector('[data-review-file]'))`);
}
async function verifyBranchedMenuKeyboard() {
  const trigger = '[data-testid=git-compare-branch-trigger]';
  const panel = '[data-testid=git-branched-menu-panel]';
  const search = `${panel} input[type=search]`;
  const close = `${panel} .git-branched-menu__search button`;
  const defaultBranch = `${panel} .git-branched-menu__default`;
  const section = `${panel} .git-branched-menu__section > button`;
  const branch = (name) => `${panel} [data-git-reference=${q(name)}]`;
  const observations = [];
  measurements.branchedMenuKeyboard = observations;
  const focus = async (selector, label) => {
    await wait(`document.activeElement===${query(selector)}`);
    observations.push({ key: label, focused: selector });
  };
  const opened = async () => {
    await wait(`Boolean(${query(panel)})&&${query(trigger)}?.getAttribute('aria-expanded')==='true'`);
    await focus(search, 'open focuses search');
    const references = await renderer.evaluate(`[...document.querySelectorAll(${q(`${panel} [data-git-reference]`)})].map(el=>el.dataset.gitReference)`);
    assert.deepEqual(references, ['main', 'review-fixture']);
  };
  const closed = async (restored) => {
    await wait(`!${query(panel)}&&${query(trigger)}?.getAttribute('aria-expanded')==='false'`);
    if (restored) await focus(trigger, 'closed restores trigger');
    assert.equal(await renderer.evaluate(`Boolean(${query('[data-testid=local-review]')})`), true, 'Closing a comparison menu must not close review');
  };

  await click(query(trigger));
  await opened();
  await key('Tab', 'Tab', 9);
  await focus(close, 'Tab search to close');
  await key('Tab', 'Tab', 9);
  await focus(defaultBranch, 'Tab close to default');
  await key('Tab', 'Tab', 9);
  await focus(section, 'Tab default to branch section');
  await key('Tab', 'Tab', 9);
  await focus(branch('main'), 'Tab section to first branch');
  await key('Tab', 'Tab', 9, 8);
  await focus(section, 'Shift+Tab returns to section');
  await key('Enter', 'Enter', 13);
  await wait(`${query(section)}?.getAttribute('aria-expanded')==='false'&&${query(`${panel} .git-branched-menu__body`)}?.inert===true`);
  await key('Tab', 'Tab', 9);
  await closed(false);

  await click(query(trigger));
  await opened();
  await key('Escape', 'Escape', 27);
  await closed(true);
  await key('ArrowDown', 'ArrowDown', 40);
  await opened();
  await key('ArrowDown', 'ArrowDown', 40);
  await focus(defaultBranch, 'ArrowDown search to default');
  await key('ArrowDown', 'ArrowDown', 40);
  await focus(branch('main'), 'ArrowDown to main');
  await key('ArrowDown', 'ArrowDown', 40);
  await focus(branch('review-fixture'), 'ArrowDown to final branch');
  await key('ArrowDown', 'ArrowDown', 40);
  await focus(defaultBranch, 'ArrowDown wraps to default');
  await key('ArrowUp', 'ArrowUp', 38);
  await focus(branch('review-fixture'), 'ArrowUp wraps to last branch');
  await key('Home', 'Home', 36);
  await focus(defaultBranch, 'Home chooses first reference');
  await key('End', 'End', 35);
  await focus(branch('review-fixture'), 'End chooses last reference');
  await click(query(search));
  await renderer.send('Input.insertText', { text: 'main' });
  await wait(`document.querySelectorAll(${q(`${panel} [data-git-reference]`)}).length===1`);
  await key('Home', 'Home', 36);
  await focus(search, 'Home retains search input');
  assert.equal(await renderer.evaluate(`${query(search)}.selectionStart`), 0);
  await key('End', 'End', 35);
  await focus(search, 'End retains search input');
  assert.equal(await renderer.evaluate(`${query(search)}.selectionStart`), 4);
  await key('Escape', 'Escape', 27);
  await closed(true);
  await key('ArrowUp', 'ArrowUp', 38);
  await opened();
  await key('ArrowDown', 'ArrowDown', 40);
  await key('End', 'End', 35);
  await focus(branch('review-fixture'), 'End selects explicit comparison target');
  await key('Enter', 'Enter', 13);
  await closed(true);
  await wait(`${query(trigger)}?.textContent.includes('review-fixture')&&!${query(trigger)}.disabled`);
  assert.equal(await renderer.evaluate(`${query('[data-testid=local-review]')}.dataset.reviewScope`), 'branch');
  await key('ArrowDown', 'ArrowDown', 40);
  await opened();
  await key('ArrowDown', 'ArrowDown', 40);
  await key('Enter', 'Enter', 13);
  await closed(true);
  await wait(`${query(trigger)}?.textContent.includes('main')&&!${query(trigger)}.disabled`);
  checks.push('Branched Menu: natural pointer/keyboard opening, Tab/Shift+Tab order, inert folded branches, focus-out closing, ArrowDown/ArrowUp wrap, Home/End references versus search caret, Enter selection and Escape trigger focus restoration.');
}
async function selectSession(session) {
  await palette();
  const input = '[data-testid=command-palette-input]';
  const result = `[data-testid="command-palette-session"][data-session-id="${session.id}"]`;
  await fill(input, session.title);
  await wait(`(() => {
    const search = ${query(input)}, item = ${query(result)};
    return Boolean(item && document.activeElement === search && search.value === ${q(session.title)}
      && item.getAttribute('aria-selected') === 'true' && search.getAttribute('aria-activedescendant') === item.id);
  })()`);
  await key('Enter', 'Enter', 13);
  await wait(`!document.querySelector('[data-testid=command-palette]')&&Boolean(document.querySelector('[data-session-id="${session.id}"] .session-row--selected'))`);
}
async function holdSubmission() {
  await main.evaluate(`(()=>{const ipc=process.getBuiltinModule('module').createRequire(${q(join(desktop, "package.json"))})('electron').ipcMain;
    const channel='local-review:submit',original=ipc._invokeHandlers.get(channel);if(!original)throw new Error('Missing review handler');
    globalThis.__reviewRelease=undefined;ipc.removeHandler(channel);globalThis.__reviewRestore=()=>{ipc.removeHandler(channel);ipc.handle(channel,original)};
    ipc.handle(channel,async(...args)=>{const result=await original(...args);await new Promise(resolve=>{globalThis.__reviewRelease=resolve});return result});return true})()`);
  await click(query("[data-testid=local-review-submit]"));
  await main.evaluate(`new Promise((resolve,reject)=>{const start=Date.now();const timer=setInterval(()=>{if(globalThis.__reviewRelease){clearInterval(timer);resolve(true)}else if(Date.now()-start>10000){clearInterval(timer);reject(new Error('Review submission did not reach fixture gate'))}},25)})`);
}
async function releaseSubmission() {
  await main.evaluate('globalThis.__reviewRelease();globalThis.__reviewRestore();true');
  await sleep(500);
}

try {
  await Promise.all(["src/deep", "notes", "many", "branch"].map((path) => mkdir(join(workspace, path), { recursive: true })));
  await mkdir(evidence, { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: workspace, windowsHide: true, stdio: "pipe" });
  git("init", "-b", "main");
  git("config", "user.name", "Review Fixture");
  git("config", "user.email", "review@example.invalid");
  await writeFile(join(workspace, "tracked.txt"), "before\n");
  const trackedPaths = Array.from({ length: 185 }, (_, index) => `many/${String(index).padStart(3, "0")}.txt`);
  await Promise.all(trackedPaths.map((path, index) => writeFile(join(workspace, path), `before ${index}\n`)));
  git("add", ".");
  git("commit", "-m", "baseline");
  git("switch", "-c", "review-fixture");
  await writeFile(join(workspace, "branch.txt"), "branch fixture\n");
  await Promise.all(trackedPaths.map((_, index) => writeFile(join(workspace, `branch/${String(index).padStart(3, "0")}.txt`), `branch ${index}\n`)));
  git("add", "branch.txt", "branch");
  git("commit", "-m", "branch change");
  await writeFile(join(workspace, "tracked.txt"), "after\n");
  await Promise.all(trackedPaths.map((path, index) => writeFile(join(workspace, path), `after ${index}\n`)));
  await writeFile(join(workspace, "src/deep/large.txt"), Array.from({ length: 5001 }, (_, index) => `review line ${index + 1}\n`).join(""));
  await writeFile(join(workspace, "notes/session.txt"), "session fixture\n");
  measurements.trackedChanges = git("diff", "--name-only").toString("utf8").trim().split(/\r?\n/).length;
  assert.equal(measurements.trackedChanges, 186);
  measurements.largeDiffLines = 5001;

  mainPort = await freePort();
  rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  const home = join(temporary, "home");
  const overrides = {
    HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData/Roaming"), LOCALAPPDATA: join(home, "AppData/Local"),
    ProgramData: join(temporary, "program-data"), ALLUSERSPROFILE: join(temporary, "program-data"), TEMP: join(temporary, "child-temp"), TMP: join(temporary, "child-temp"),
    CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"), WORKBUDDY_CONFIG_DIR: join(home, ".workbuddy"), ZCODE_HOME: join(home, ".zcode"),
    CODEX_PLUS_STATE_DIR: join(home, ".codex-plus"), DSH_HOME: join(home, ".dsh"), QODER_CONFIG_DIR: join(home, ".qoder"),
    XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local/share"), MSH_EXPERIMENTAL: "1", MSH_USER_DATA_DIR: profile,
    MSH_DISABLE_AUTO_DEPENDENCIES: "1", MSH_NOTIFICATION_FIXTURE: "1",
  };
  await Promise.all([overrides.APPDATA, overrides.LOCALAPPDATA, overrides.ProgramData, overrides.TEMP].map((path) => mkdir(path, { recursive: true })));
  const env = { ...process.env };
  for (const [name, value] of Object.entries(overrides)) {
    for (const key of Object.keys(env)) if (key.toUpperCase() === name.toUpperCase()) delete env[key];
    env[name] = value;
  }
  for (const key of Object.keys(env)) if (["ELECTRON_RUN_AS_NODE", "ELECTRON_RENDERER_URL", "MSH_DEBUG_PORT", "NODE_OPTIONS", "NODE_PATH"].includes(key.toUpperCase())) delete env[key];
  child = spawn(executable, [`--inspect-brk=${mainPort}`, ".", `--remote-debugging-port=${rendererPort}`, "--force-device-scale-factor=1", `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`, "--host-resolver-rules=MAP * ~NOTFOUND", "--proxy-server=http://127.0.0.1:1", "--proxy-bypass-list=<-loopback>", "--disable-background-networking"], { cwd: desktop, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  observeChild("spawn", { pid: child.pid, executable });
  for (const name of ["stdout", "stderr"]) child[name].on("data", (chunk) => {
    const remaining = applicationOutputLimit - applicationOutputBytes[name];
    if (remaining > 0) {
      const captured = Buffer.from(chunk).subarray(0, remaining);
      applicationOutput[name].push(captured);
      applicationOutputBytes[name] += captured.length;
    }
  });
  closed = new Promise((done) => child.once("close", (code, signal) => {
    applicationStdioClosed = true;
    observeChild("close", { code, signal });
    done({ code, signal });
  }));
  exited = new Promise((done) => {
    child.once("error", (error) => { observeChild("error", { error: String(error) }); done({ error: String(error) }); });
    child.once("exit", (code, signal) => { observeChild("exit", { code, signal }); done({ code, signal }); });
  });
  stage = "main inspector";
  main = await connectPort(mainPort, (item) => item.type === "node", "main");
  const paused = main.event("Debugger.paused");
  paused.catch(() => {});
  await main.send("Debugger.enable");
  await main.send("Runtime.runIfWaitingForDebugger");
  pausedFrame = (await paused).callFrames[0].callFrameId;
  const startup = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrame, returnByValue: true, expression: `(()=>{const {app}=process.getBuiltinModule('module').createRequire(${q(join(desktop, "package.json"))})('electron');return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:app.getAppPath(),userData:app.getPath('userData')}})()` });
  assert.ok(!startup.exceptionDetails, "Could not read paused startup identity");
  startupIdentity = startup.result.value;
  assertMainIdentity(startupIdentity);
  assertFixtureAppPath(startupIdentity.appPath, executable, desktop, "paused-loader");
  assert.ok(resolve(startupIdentity.userData).toLowerCase().startsWith(`${resolve(temporary)}${sep}`.toLowerCase()), "Startup userData must be isolated");
  startupVerified = true;
  const guard = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrame, returnByValue: true, expression: `(()=>{
    if(process.pid!==${child.pid})throw new Error('Unexpected inspector process');
    const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${q(join(desktop, "package.json"))})('electron');
    const lifecycle=(event,details={})=>{try{builtin('fs').appendFileSync(${q(join(evidence, "application-lifecycle.jsonl"))},JSON.stringify({at:new Date().toISOString(),pid:process.pid,event,...details})+String.fromCharCode(10))}catch{}};
    lifecycle('observation-installed');
    process.on('exit',code=>lifecycle('process-exit',{code}));
    process.on('uncaughtExceptionMonitor',error=>lifecycle('uncaught-exception',{error:String(error?.stack??error)}));
    for(const event of ['before-quit','will-quit','window-all-closed'])electron.app.on(event,()=>lifecycle(event));
    electron.app.on('quit',(_,code)=>lifecycle('quit',{code}));
    electron.app.on('child-process-gone',(_,details)=>lifecycle('child-process-gone',details));
    electron.app.on('browser-window-created',(_,window)=>{
      const windowId=window.id,webContentsId=window.webContents.id;lifecycle('window-created',{windowId,webContentsId});
      for(const event of ['show','hide','focus','blur','close','closed'])window.on(event,()=>lifecycle('window-'+event,{windowId,webContentsId}));
      window.webContents.on('render-process-gone',(_,details)=>lifecycle('render-process-gone',{windowId,webContentsId,...details}));
      window.webContents.on('destroyed',()=>lifecycle('webcontents-destroyed',{windowId,webContentsId}));
    });
    globalThis.fetch=()=>Promise.reject(new Error('Review fixture blocks network'));
    const deny=()=>{throw new Error('Review fixture blocks network')};
    for(const name of ['http','https']){const value=builtin(name);value.request=value.get=deny}
    const net=builtin('net');net.connect=net.createConnection=net.Socket.prototype.connect=deny;builtin('tls').connect=deny;
    for(const name of ['dns','dns/promises']){const value=builtin(name);for(const key of Object.keys(value))if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny}
    builtin('module').syncBuiltinESMExports();
    electron.app.on('session-created',session=>session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
    return true;
  })()` });
  assert.ok(!guard.exceptionDetails && guard.result.value, "Could not isolate startup");
  networkGuardInstalled = true;
  await main.enableOwnedWorkers();
  await main.send("Debugger.resume");
  pausedFrame = undefined;
  await main.send("Debugger.disable");
  stage = "renderer connection";
  await ownedListener(rendererPort, true);
  const identityDeadline = Date.now() + 45000;
  do {
    identity = await main.evaluate(`(()=>{const e=process.getBuiltinModule('module').createRequire(${q(join(desktop, "package.json"))})('electron');return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,userData:e.app.getPath('userData'),appPath:e.app.getAppPath()}})()`);
    assertMainIdentity(identity);
    if (resolve(identity.userData).toLowerCase() === profile.toLowerCase()) break;
    await sleep(100);
  } while (Date.now() < identityDeadline);
  assert.equal(resolve(identity.userData).toLowerCase(), profile.toLowerCase());
  assertFixtureAppPath(identity.appPath, executable, desktop);
  mainVerified = true;
  rendererRaw = await connectPort(rendererPort, (item) => item.type === "page" && /\/renderer\/index\.html(?:[?#]|$)/.test(item.url) && !new URL(item.url).searchParams.get("surface"), "renderer");
  renderer = { evaluate: evaluateOwned, send: sendOwned, close: () => rendererRaw.close() };
  await verifyRenderer();
  await renderer.send("Runtime.enable");
  await renderer.send("Page.enable");
  for (const [method, params] of [["Log.enable", {}],
    ["Network.enable", { maxTotalBufferSize: 65536, maxResourceBufferSize: 32768 }],
    ["Target.setDiscoverTargets", { discover: true }]]) {
    try {
      await renderer.send(method, params);
      rendererDiagnostics.domains.push({ method, enabled: true });
    } catch (error) {
      rendererDiagnostics.domains.push({ method, enabled: false, error: String(error) });
    }
  }
  measurements.nativeViewport = await resizeOwnedSmokeViewport({main,renderer,pid:child.pid,nonceExpression:'globalThis.__reviewFixtureNonce',width:1440,height:900});
  assert.ok((await renderer.evaluate("location.href")).startsWith("file:"));
  await wait("Boolean(window.mingshen?.getAppInfo)");
  identity.version = await renderer.evaluate("window.mingshen.getAppInfo().then(info=>info.version)");
  assert.equal(identity.version, version);

  stage = "first-run agreement";
  await wait('Boolean(document.querySelector(".policy-consents"))');
  await renderer.evaluate('Promise.resolve(window.mingshen.readPolicy("terms","zh-CN")).catch(()=>null)');
  await sleep(5200);
  const count = await renderer.evaluate('document.querySelectorAll(".policy-consents input[type=checkbox]").length');
  assert.equal(count, 3);
  for (let i = 0; i < count; i++) await click(`document.querySelectorAll('.policy-consents input[type=checkbox]')[${i}]`);
  await click('[...document.querySelectorAll(".policy-dialog button")].find(el=>el.textContent.trim()==="同意并继续")');
  await click('[...document.querySelectorAll(".policy-dialog button")].find(el=>el.textContent.trim()==="开始使用")');
  await wait('!document.querySelector(".policy-dialog")&&Boolean(document.querySelector(".setup-shell,.app-shell"))');

  stage = "fixture session";
  const fixture = await renderer.evaluate(`(async()=>{
    const p=await window.mingshen.createProvider({name:'Review fixture provider',baseUrl:'http://127.0.0.1:1/v1',protocol:'openai_responses',authMode:'bearer',apiKey:'fixture-only',keyLabel:'Fixture',neverReveal:true});
    const catalog=await window.mingshen.createModel({providerId:p.id,modelId:'review-fixture',displayName:'Review fixture',contextWindow:128000,maxOutputTokens:2000,inputModalities:['text'],toolCalls:true,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    await window.mingshen.setProjectTrust(${q(workspace)},true);
    const session=await window.mingshen.createSession({title:'Review interaction fixture',workspacePath:${q(workspace)},providerId:p.id,modelId:catalog.models[0].id,permissionMode:'full_access',executionMode:'host',agentMode:'code',reasoningLevel:null});
    await window.mingshen.saveComposerDraft({sessionId:session.id,baseRevision:null,revision:'fixture-draft',text:'Existing draft',formatted:false,attachmentIds:[],notificationDraftIds:[],addedAttachments:[]});
    return session;
  })()`);
  const other = await renderer.evaluate(`window.mingshen.createSession({title:'Other review receipt fixture',workspacePath:${q(workspace)},providerId:${q(fixture.providerId)},modelId:${q(fixture.modelId)},permissionMode:'full_access',executionMode:'host',agentMode:'code',reasoningLevel:null})`);
  await main.evaluate(`(()=>{const db=new(process.getBuiltinModule('node:sqlite').DatabaseSync)(${q(join(profile, "mingshen.db"))});
    const changes=Array.from({length:185},(_,index)=>({path:'many/'+String(index).padStart(3,'0')+'.txt',changeType:'modified',additions:1,deletions:1,diff:{truncated:false,lines:[{type:'removed',oldLine:1,newLine:null,text:'before '+index},{type:'added',oldLine:null,newLine:1,text:'after '+index}]}}));
    changes.push({path:'notes/session.txt',changeType:'created',additions:1,deletions:0,diff:{truncated:false,lines:[{type:'added',oldLine:null,newLine:1,text:'session fixture'}]}});
    const summary={runId:'fixture-review-run',toolCount:185,durationMs:1,fileChanges:changes};
    const seq=db.prepare('select max(seq) as seq from messages where session_id=?').get(${q(fixture.id)}).seq||0;
    db.prepare('insert into messages(id,session_id,seq,role,parts_json,created_at) values(?,?,?,?,?,?)').run('fixture-review-summary',${q(fixture.id)},seq+1,'assistant',JSON.stringify([{type:'run_summary',summary}]),new Date().toISOString());db.close();return true})()`);
  const reloadMarker = randomUUID();
  await renderer.evaluate(`globalThis.__reviewOldDocument=${q(reloadMarker)};true`);
  rendererVerified = false; currentNonce = null;
  await rendererRaw.send("Page.reload");
  await verifyRenderer(reloadMarker);
  await wait('Boolean(document.querySelector(".composer textarea"))');
  await selectSession(fixture);
  await palette();
  await click(query('[data-command-id="review"]'));
  await wait('Boolean(document.querySelector("[data-testid=local-review]"))');

  stage = "git file pages and large diff pages";
  await wait('Boolean(document.querySelector(\'[data-review-file="many/000.txt"]\'))');
  assert.match(await renderer.evaluate('document.querySelector(\'[data-review-pagination="files"] span\')?.textContent'), /1.80 \/ 188/);
  await selectFile("many/000.txt");
  await wait('document.querySelector(\'.local-review__line--added[data-review-new-line="1"]\')?.textContent.includes("after 0")');
  await addComment('.local-review__line--added[data-review-new-line="1"]', "FIRST_FILE_PAGE_COMMENT");
  await page("files");
  await page("files");
  assert.match(await renderer.evaluate('document.querySelector(\'[data-review-pagination="files"] span\')?.textContent'), /161.188 \/ 188/);
  await wait('Boolean(document.querySelector(\'[data-review-file="src/deep/large.txt"]\'))');
  await click(query('.local-review__folder[title="src/deep"]'));
  assert.equal(await renderer.evaluate('Boolean(document.querySelector(\'[data-review-file="src/deep/large.txt"]\'))'), false);
  await click(query('.local-review__folder[title="src/deep"]'));
  await selectFile("src/deep/large.txt");
  await wait('Boolean(document.querySelector(\'.local-review__line[data-review-new-line="1"]\'))');
  measurements.initialRows = await renderer.evaluate('document.querySelectorAll(".local-review__line").length');
  await renderer.evaluate('(()=>{const el=document.querySelector(".local-review__code");el.scrollTop=el.scrollHeight;return true})()');
  await wait('Boolean(document.querySelector(\'.local-review__line[data-review-new-line="1000"]\'))');
  await addComment('.local-review__line[data-review-new-line="1000"]', "FIRST_DIFF_PAGE_COMMENT");
  for (let offset = 1000; offset <= 5000; offset += 1000) {
    const label = await page("diff");
    assert.ok(label.includes(String(offset + 1)), `Wrong diff page: ${label}`);
  }
  await wait('Boolean(document.querySelector(\'.local-review__line[data-review-new-line="5001"]\'))');
  measurements.finalRows = await renderer.evaluate('document.querySelectorAll(".local-review__line").length');
  assert.ok(measurements.initialRows < 100 && measurements.finalRows < 100, q(measurements));
  await capture("large-diff-last-line");
  await addComment('.local-review__line[data-review-new-line="5001"]', "LAST_DIFF_PAGE_COMMENT");
  await selectFile("tracked.txt");
  await wait('Boolean(document.querySelector(\'.local-review__line--added[data-review-new-line="1"]\'))');
  await addComment('.local-review__line--added[data-review-new-line="1"]', "TRACKED_FILE_COMMENT");
  await selectFile("src/deep/large.txt");
  await wait('Boolean(document.querySelector(\'.local-review__line[data-review-new-line="1"]\'))');
  assert.equal(await renderer.evaluate('document.querySelectorAll("[data-review-pending-path]").length'), 4);
  await click(query("[data-testid=local-review-submit]"));
  await wait(`window.mingshen.getComposerDraft(${q(fixture.id)}).then(d=>['FIRST_FILE_PAGE_COMMENT','FIRST_DIFF_PAGE_COMMENT','LAST_DIFF_PAGE_COMMENT','TRACKED_FILE_COMMENT'].every(text=>d?.text.includes(text)))`);
  const draft = await renderer.evaluate(`window.mingshen.getComposerDraft(${q(fixture.id)})`);
  assert.ok(draft.text.startsWith("Existing draft"));
  assert.match(draft.text, /1000-1000/);
  assert.match(draft.text, /5001-5001/);
  checks.push("Git: 186 real tracked modifications, 188 indexed files across three pointer-selected pages, a 5001-line diff across six pointer-selected pages, bounded virtual rows, cross-file/page comments and existing draft preservation.");

  stage = "stale file protection";
  await selectFile("tracked.txt");
  await wait('Boolean(document.querySelector(\'.local-review__line--added[data-review-new-line="1"]\'))');
  await addComment('.local-review__line--added[data-review-new-line="1"]', "STALE_COMMENT");
  await writeFile(join(workspace, "tracked.txt"), "changed after selection\n");
  await click(query("[data-testid=local-review-submit]"));
  await wait('Boolean(document.querySelector(".local-review__error[role=alert]"))');
  assert.equal((await renderer.evaluate(`window.mingshen.getComposerDraft(${q(fixture.id)})`)).text.includes("STALE_COMMENT"), false);
  assert.ok(await renderer.evaluate('document.querySelector("[data-testid=local-review-pending]")?.textContent.includes("STALE_COMMENT")'));
  await click(query('.local-review__toolbar button[title="刷新审阅"]'));
  await wait('document.querySelector(\'[data-review-file="tracked.txt"]\')?.dataset.reviewStale==="true"');
  await click(query('[data-review-pending-path="tracked.txt"] button'));
  await wait('!document.querySelector("[data-testid=local-review-pending]")');
  checks.push("A file changed after selection rejects the stale comment and preserves the draft");

  stage = "detail retry and selection error lifetime";
  await selectFile("src/deep/large.txt");
  await wait('Boolean(document.querySelector(\'.local-review__line[data-review-new-line="1"]\'))');
  await main.evaluate(`(()=>{const ipc=process.getBuiltinModule('module').createRequire(${q(join(desktop, "package.json"))})('electron').ipcMain;
    const channel='local-review:get',original=ipc._invokeHandlers.get(channel);if(!original)throw new Error('Missing review getter');
    let rejected=false;globalThis.__reviewRestoreGet=()=>{ipc.removeHandler(channel);ipc.handle(channel,original)};
    ipc.removeHandler(channel);ipc.handle(channel,(...args)=>{if(!rejected&&args[1]?.detailPaths?.includes('tracked.txt')){rejected=true;throw new Error('SYNTHETIC_REVIEW_DETAIL_RETRY')}return original(...args)});return true})()`);
  await selectFile("tracked.txt");
  await wait('document.querySelector(\'.local-review__error[role=alert]\')?.textContent.includes("SYNTHETIC_REVIEW_DETAIL_RETRY")');
  await selectFile("tracked.txt");
  assert.ok(await renderer.evaluate('document.querySelector(\'.local-review__error[role=alert]\')?.textContent.includes("SYNTHETIC_REVIEW_DETAIL_RETRY")'));
  await click('[...document.querySelectorAll(".local-review__error button")].find(el=>el.textContent.trim()==="重试")');
  await wait('!document.querySelector(\'.local-review__error[role=alert]\')&&document.querySelector(\'.local-review__line--added[data-review-new-line="1"]\')?.textContent.includes("changed after selection")');
  await main.evaluate('globalThis.__reviewRestoreGet();true');
  checks.push("A one-shot detail failure stays visible on repeated selection; the actual Retry button reloads the selected file.");

  stage = "external index revision resets file paging";
  await addComment('.local-review__line--added[data-review-new-line="1"]', "INDEX_CHANGE_COMMENT");
  await writeFile(join(workspace, "000-added.txt"), "external index change\n");
  await click(query('[data-review-pagination="files"] button[aria-label="文件上一页"]'));
  await wait('document.querySelector(\'.local-review__warnings[role=status]\')?.textContent.includes("翻页期间比较内容已变化")');
  await wait('document.querySelector(\'[data-review-pagination="files"] span\')?.textContent.includes("1–80 / 189")');
  assert.ok(await renderer.evaluate('document.querySelector(\'[data-testid=local-review-pending]\')?.textContent.includes("INDEX_CHANGE_COMMENT")'));
  await clickStableSubmit('external index addition');
  await wait(`window.mingshen.getComposerDraft(${q(fixture.id)}).then(d=>d?.text.includes('INDEX_CHANGE_COMMENT'))`);
  await selectFile("tracked.txt");
  await wait('document.querySelector(\'.local-review__line--added[data-review-new-line="1"]\')?.textContent.includes("changed after selection")');
  await addComment('.local-review__line--added[data-review-new-line="1"]', "INDEX_DELETE_COMMENT");
  await rm(join(workspace, "000-added.txt"));
  await click(query('[data-review-pagination="files"] button[aria-label="文件上一页"]'));
  await wait('document.querySelector(\'[data-review-pagination="files"] span\')?.textContent.includes("1–80 / 188")');
  assert.ok(await renderer.evaluate('document.querySelector(\'[data-testid=local-review-pending]\')?.textContent.includes("INDEX_DELETE_COMMENT")'));
  await clickStableSubmit('external index removal');
  await wait(`window.mingshen.getComposerDraft(${q(fixture.id)}).then(d=>d?.text.includes('INDEX_DELETE_COMMENT'))`);
  checks.push("External file addition and removal each change the full comparison revision, restart file paging, preserve off-page pending comments and permit host revalidation on submit.");

  stage = "branch, session and previous review";
  await selectScope('branch');
  const branchBeforeKeyboard = git('branch', '--show-current').toString('utf8').trim();
  await verifyBranchedMenuKeyboard();
  assert.equal(git('branch', '--show-current').toString('utf8').trim(), branchBeforeKeyboard, 'Comparison selection must not switch the Git working tree');
  await capture('branched-menu-keyboard-complete');
  for (const [scope, path, lineText, comment] of [
    ["branch", "branch/184.txt", "branch 184", "BRANCH_COMMENT"],
    ["session", "notes/session.txt", "session fixture", "SESSION_COMMENT"],
    ["previous", "notes/session.txt", "session fixture", "PREVIOUS_COMMENT"],
  ]) {
    await selectScope(scope);
    await selectFile(path);
    await wait(`document.querySelector('.local-review__line--added[data-review-new-line="1"]')?.textContent.includes(${q(lineText)})`);
    await addComment('.local-review__line--added[data-review-new-line="1"]', comment);
  }
  await selectScope("branch");
  await wait('document.querySelector("[data-testid=local-review-pending]")?.textContent.includes("BRANCH_COMMENT")');
  await capture("branch-comment-restored");
  checks.push("Branch, session and previous scopes each reach a file after index 160 through actual file page buttons; pending comments remain scoped and restore when switching scopes.");

  stage = "late submission after scope changes";
  await holdSubmission();
  await selectScope("session");
  await wait('document.querySelector("[data-testid=local-review-pending]")?.textContent.includes("SESSION_COMMENT")');
  await selectScope("branch");
  await wait('document.querySelector("[data-testid=local-review-pending]")?.textContent.includes("BRANCH_COMMENT")');
  await releaseSubmission();
  assert.equal((await renderer.evaluate(`window.mingshen.getComposerDraft(${q(fixture.id)})`)).text.includes("BRANCH_COMMENT"), false);
  assert.ok(await renderer.evaluate('document.querySelector("[data-testid=local-review-pending]")?.textContent.includes("BRANCH_COMMENT")'));
  await click(query("[data-testid=local-review-submit]"));
  await wait(`window.mingshen.getComposerDraft(${q(fixture.id)}).then(d=>d?.text.includes('BRANCH_COMMENT'))`);
  checks.push("A delayed branch submission is ignored after branch/session/branch switching; a new submission still works");

  stage = "late submission after session switch";
  await selectFile("branch/184.txt");
  await wait('document.querySelector(\'.local-review__line--added[data-review-new-line="1"]\')?.textContent.includes("branch 184")');
  await addComment('.local-review__line--added[data-review-new-line="1"]', "LATE_OTHER_SESSION_COMMENT");
  await holdSubmission();
  await selectSession(other);
  await releaseSubmission();
  for (const session of [fixture, other]) {
    assert.equal((await renderer.evaluate(`window.mingshen.getComposerDraft(${q(session.id)})`))?.text.includes("LATE_OTHER_SESSION_COMMENT") ?? false, false);
  }
  checks.push("Switching to another actual session before an IPC review receipt resolves cannot write the formatted comments into either composer.");
  await capture("session-switch-receipt-isolation");
  assert.deepEqual(errors, []);
  completed = true;
} catch (error) {
  failure = String(error.stack || error);
  if (rendererVerified) {
    await capture("failure").catch(() => {});
    measurements.failureBody = await renderer.evaluate("document.body.innerText").catch(() => null);
  }
  console.error(JSON.stringify({ stage, failure, checks, errors, evidence }, null, 2));
  process.exitCode = 1;
} finally {
  const cleanupFailure = (error) => {
    const text = String(error.stack || error);
    cleanupErrors.push(text);
    failure ??= text;
    process.exitCode = 1;
  };
  if (child?.exitCode === null && child.signalCode === null) {
    let requested = false;
    if (main && startupVerified) {
      try {
        await verifyProcess();
        const expression = `(()=>{const {app}=process.getBuiltinModule('module').createRequire(${q(join(desktop, "package.json"))})('electron');return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:app.getAppPath(),userData:app.getPath('userData')}})()`;
        const actual = pausedFrame
          ? await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrame, returnByValue: true, expression }).then((result) => {
            assert.ok(!result.exceptionDetails, "Cannot recheck paused shutdown identity");
            return result.result.value;
          })
          : await main.evaluate(expression);
        assertMainIdentity(actual);
        assertFixtureAppPath(actual.appPath, executable, desktop, pausedFrame ? "paused-loader" : "application");
        assert.ok(resolve(actual.userData).toLowerCase().startsWith(`${resolve(temporary)}${sep}`.toLowerCase()), "Quit requires isolated userData");
        if (mainVerified) assert.equal(resolve(actual.userData).toLowerCase(), profile.toLowerCase());
        if (mainVerified && !pausedFrame) {
          measurements.submitIpc = await main.evaluate('globalThis.__reviewSubmitTrace??[]');
          if (rendererVerified && measurements.submitClicks?.length) {
            measurements.submitClicks.at(-1).finalEvents = await renderer.evaluate('globalThis.__reviewSubmitPointerEvents??[]');
          }
        }
        const quit = `(()=>{
          if(process.pid!==${child.pid})throw new Error('Review fixture ownership changed before quit');
          const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${q(join(desktop, "package.json"))})('electron');
          if(!${networkGuardInstalled}){
            const deny=()=>{throw new Error('Review fixture blocks network during shutdown')};
            globalThis.fetch=()=>Promise.reject(new Error('Review fixture blocks network during shutdown'));
            for(const name of ['http','https']){const value=builtin(name);value.request=value.get=deny}
            const net=builtin('net'),tls=builtin('tls'),dns=builtin('dns');
            net.Socket.prototype.connect=deny;net.connect=deny;net.createConnection=deny;tls.connect=deny;
            for(const name of ['lookup','lookupService','resolve','resolve4','resolve6','resolveAny','resolveCaa','resolveCname','resolveMx','resolveNaptr','resolveNs','resolvePtr','resolveSoa','resolveSrv','resolveTxt','reverse']){
              if(typeof dns[name]==='function')dns[name]=deny;
              if(typeof dns.promises?.[name]==='function')dns.promises[name]=async()=>deny();
              if(typeof dns.Resolver?.prototype[name]==='function')dns.Resolver.prototype[name]=deny;
              if(typeof dns.promises?.Resolver?.prototype[name]==='function')dns.promises.Resolver.prototype[name]=async()=>deny();
            }
            builtin('module').syncBuiltinESMExports();
            electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
              {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
          }
          setTimeout(()=>electron.app.quit(),100);return true;
        })()`;
        if (pausedFrame) {
          const result = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrame, returnByValue: true, expression: quit });
          assert.ok(!result.exceptionDetails && result.result.value, "Cannot schedule normal startup quit");
          await main.send("Debugger.resume");
          pausedFrame = undefined;
        } else await main.evaluate(quit);
        networkGuardInstalled = true;
        requested = true;
      } catch (error) { cleanupFailure(error); }
    }
    if (!requested) cleanupFailure(new Error("No verified owned application was available for normal quit; the process and fixture remain untouched"));
  }
  renderer?.close();
  main?.close();
  if (child) {
    const exitDeadline = Date.now() + 40000;
    outcome = await new Promise((done) => {
      const timer = setTimeout(() => done(null), Math.max(0, exitDeadline - Date.now()));
      exited.then((result) => { clearTimeout(timer); done(result); });
    });
    if (outcome && !applicationStdioClosed) {
      const closeOutcome = await new Promise((done) => {
        const timer = setTimeout(() => done(null), Math.max(0, exitDeadline - Date.now()));
        closed.then((result) => { clearTimeout(timer); done(result); });
      });
      if (!closeOutcome) cleanupFailure(new Error("Application stdio close was not observed within the original natural-exit budget"));
    }
    if (!outcome) {
      child.unref();
      outcome = { error: "Natural exit timed out; retained the owned process and fixture", stillRunning: true };
    }
    if (outcome.code !== 0 || outcome.signal || outcome.error || outcome.stillRunning) {
      cleanupFailure(new Error(`Abnormal fixture exit: ${q(outcome)}`));
    }
  }
  if (!keepFixture && completed && process.exitCode !== 1 && outcome?.code === 0 && !outcome.signal) {
    try {
      await removeOwnedSmokeDirectory(temporary, "mingshen-review-interaction-");
      temporaryRemoved = true;
    } catch (error) { cleanupFailure(error); }
  }
  await mkdir(evidence, { recursive: true });
  await Promise.all(Object.entries(applicationOutput).map(([name, chunks]) =>
    writeFile(join(evidence, `electron-${name}.log`), Buffer.concat(chunks)).catch(cleanupFailure)));
  await writeFile(join(evidence, "result.json"), JSON.stringify({
    success: completed && process.exitCode !== 1, version, entry, identity, startupIdentity, osIdentity,
    stage, startupVerified, mainVerified, rendererVerified, networkGuardInstalled, rendererIdentityFailure, outcome,
    temporaryRemoved, keepFixture, retainedTemporary: temporaryRemoved ? null : temporary,
    checks, measurements, errors, cleanupErrors, captures, failure, applicationLifecycle, applicationOutputLimit, applicationOutputBytes, applicationStdioClosed,
    boundaries: [
      "Temporary real Git project with 186 tracked modifications, 188 initial working-tree files and 5001 added diff lines; recorded session summaries are synthetic.",
      "The UI acts through pointer input, including file/diff paging and Retry; only fixture setup and one-shot IPC delay/error injection use isolated test APIs.",
      "One Windows source Electron environment; this does not prove zero latency, all review inputs, package installation or a clean-machine launch.",
      "Any failure preserves the isolated profile and receipts; this script never kills an application process.",
    ],
  }, null, 2));
  console.log(JSON.stringify({ success: completed && process.exitCode !== 1, checks, measurements, evidence }, null, 2));
}
