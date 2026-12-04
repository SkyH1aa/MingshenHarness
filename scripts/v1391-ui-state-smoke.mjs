import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { experimentalExecutable } from "./experimental-executable.mjs";
import { assertFixtureAppPath, freePort, isolatedEnvironment, pointerClick, sleep, waitFor } from "./desktop-smoke-fixture.mjs";
import { startRendererScreencast } from "./renderer-screencast.mjs";

const q = JSON.stringify;
const execFileAsync = promisify(execFile);
const temporary = await mkdtemp(join(tmpdir(), "mingshen-v1391-ui-state-"));
const profile = join(temporary, "profile");
const workspace = join(temporary, "workspace");
const evidence = resolve(".impeccable/review", `v1391-ui-state-${Date.now()}`);
const version = JSON.parse(await readFile(resolve("package.json"), "utf8")).version;
const secret = `ui-state-fixture-${randomUUID()}`;
const executable = experimentalExecutable();
const captures = [];
const passed = [];
const errors = [];
const serverErrors = [];
const requests = [];
const held = new Map();
const recordings = [];
let child;
let exited;
let main;
let renderer;
let identity;
let startupVerified = false;
let mainVerified = false;
let rendererVerified = false;
let mainPaused = false;
let pausedFrameId;
let networkGuardInstalled = false;
let outcome;
let failure;
let stage = "setup";
let complete = false;
let rendererNonce;
let activeRecording;
let temporaryRemoved = false;
let startupIdentity;
let workerDebuggerFailure;
const workerDebugger = { enabled: false, resumed: [] };

function assertMainStartupIdentity(actual) {
  assert.equal(actual.pid, child.pid);
  assert.equal(resolve(actual.executable).toLowerCase(), resolve(executable).toLowerCase());
  assert.equal(resolve(actual.cwd).toLowerCase(), resolve("apps/desktop").toLowerCase());
  assertFixtureAppPath(actual.appPath, executable, resolve("apps/desktop"), "paused-loader");
  assert.ok(resolve(actual.userData).toLowerCase().startsWith(`${resolve(temporary)}${sep}`.toLowerCase()),
    "Startup userData must remain under the isolated fixture root");
  assert.ok(actual.argv.includes(`--mingshen-user-data=${profile}`), "Startup profile argument differs");
  assert.ok(actual.argv.includes(`--user-data-dir=${profile}`), "Chromium startup profile argument differs");
}

function finish(response, text, output) {
  if (response.destroyed) return;
  if (!response.headersSent) response.writeHead(200, { "Content-Type": "text/event-stream" });
  if (text) response.write(`data: ${q({ type: "response.output_text.delta", delta: text })}\n\n`);
  response.end(`data: ${q({ type: "response.completed", response: {
    status: "completed", ...(output ? { output } : {}),
    usage: { input_tokens: 300, output_tokens: 100, total_tokens: 400 },
  } })}\n\n`);
}

const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    assert.equal(request.method, "POST");
    assert.equal(new URL(request.url ?? "/", "http://127.0.0.1").pathname, "/v1/responses");
    assert.equal(request.headers.authorization, `Bearer ${secret}`);
    assert.equal(body.model, "ui-state-fixture");
    if ((body.instructions || "").includes("会话标题生成")) {
      finish(response, "界面验收会话");
      return;
    }
    const input = Array.isArray(body.input) ? body.input : [];
    const userText = input.filter((item) => item.role === "user").map((item) => q(item.content)).join("\n");
    const style = ["simple", "orbit"].find((item) => userText.includes(`UI_STATE_${item}`));
    assert.ok(style, "Missing fixture marker in provider request");
    const calls = input.filter((item) => item.type === "function_call");
    const prefix = `ui-state-${style}`;
    const has = (suffix) => calls.some((item) => item.call_id === `${prefix}-${suffix}`);
    const call = (suffix, name, args) => ({
      type: "function_call", call_id: `${prefix}-${suffix}`, name, arguments: q(args),
    });
    requests.push({ style, calls: calls.map((item) => item.name) });
    if (!has("plan")) {
      finish(response, "我会先核对项目资料，然后整理结果。", [call("plan", "update_todos", { todos: [
        { id: "inspect", content: "核对项目资料与工作目标", status: "pending", priority: "high" },
        { id: "deliver", content: "整理结论并验证交付", status: "pending", priority: "medium", dependsOn: ["inspect"] },
      ] })]);
    } else if (!has("read")) {
      finish(response, "正在读取项目说明。", [call("read", "read_file", { path: "brief.md" })]);
    } else {
      assert.equal(held.has(style), false, `Unexpected duplicate held response for ${style}`);
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(`data: ${q({ type: "response.output_text.delta", delta:
        "## 工作进展\n\n已读取项目说明，正在整理结论。\n\n- 保留关键背景\n- 准备可执行的下一步\n\n" })}\n\n`);
      held.set(style, response);
    }
  } catch (error) {
    serverErrors.push(String(error.stack || error).replaceAll(secret, "[redacted]"));
    if (!response.headersSent) response.writeHead(500, { "Content-Type": "text/plain" });
    response.end("Isolated UI fixture rejected the request.");
  }
});

async function connect(port, kind) {
  let target;
  for (let attempt = 0; attempt < 450 && !target; attempt++) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) })
        .then((response) => response.json());
      target = targets.find((item) => item.webSocketDebuggerUrl && (kind === "main"
        ? item.type === "node" : item.type === "page" && /\/renderer\/index\.html(?:[?#]|$)/.test(item.url)));
    } catch {}
    if (!target) await sleep(100);
  }
  assert.ok(target, `Missing ${kind} debugger target`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  const events = new Map();
  const eventListeners = new Map();
  const workerPending = new Map();
  const workerSessions = new Set();
  let workerSequence = 0, ownedWorkerDebugging = false;
  let sequence = 0;
  await new Promise((done, reject) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const rejectWorkerCommand = (key, error) => {
    const waiter = workerPending.get(key);
    if (!waiter) return;
    workerPending.delete(key);
    clearTimeout(waiter.timer);
    waiter.reject(error);
  };
  const resumeOwnedWorker = async (params) => {
    assert.equal(kind, "main");
    assert.ok(ownedWorkerDebugging && startupVerified && networkGuardInstalled, "Worker debugger requires verified isolated startup");
    assertMainStartupIdentity(startupIdentity);
    assert.equal(params?.workerInfo?.type, "worker");
    assert.match(params.workerInfo.workerId, /^[0-9]+$/);
    assert.ok(typeof params.sessionId === "string" && params.sessionId.length > 0 && params.sessionId.length <= 128);
    if (workerSessions.has(params.sessionId)) throw new Error("Duplicate worker debugger session");
    workerSessions.add(params.sessionId);
    const commandId = ++workerSequence;
    const key = `${params.sessionId}:${commandId}`;
    const started = Date.now();
    // Worker sessions are nested in this owned main inspector, never discovered from external targets.
    await new Promise((done, reject) => {
      const timer = setTimeout(() => rejectWorkerCommand(key, new Error("Owned worker debugger resume timed out")), 1000);
      workerPending.set(key, { done, reject, timer, sessionId: params.sessionId });
      void send("NodeWorker.sendMessageToWorker", { sessionId: params.sessionId,
        message: q({ id: commandId, method: "Runtime.runIfWaitingForDebugger" }),
      }).catch((error) => rejectWorkerCommand(key, error));
    });
    workerDebugger.resumed.push({ workerId: params.workerInfo.workerId, sessionId: params.sessionId,
      waitingForDebugger: params.waitingForDebugger === true, acknowledgementMs: Date.now() - started });
  };
  const closeWorkerDebugging = () => {
    ownedWorkerDebugging = false;
    for (const key of workerPending.keys()) rejectWorkerCommand(key, new Error(`${kind} worker debugger connection closed`));
    workerSessions.clear();
  };
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (kind === "main" && message.method === "NodeWorker.attachedToWorker") {
      void resumeOwnedWorker(message.params).catch((error) => {
        workerDebuggerFailure = String(error);
        errors.push(`Owned worker debugger: ${workerDebuggerFailure}`);
        process.exitCode = 1;
      });
    }
    if (kind === "main" && message.method === "NodeWorker.receivedMessageFromWorker") {
      const reply = JSON.parse(message.params.message);
      const key = `${message.params.sessionId}:${reply.id}`;
      const waiter = workerPending.get(key);
      if (waiter) {
        if (reply.error) rejectWorkerCommand(key, new Error(reply.error.message));
        else { workerPending.delete(key); clearTimeout(waiter.timer); waiter.done(reply.result); }
      }
    }
    if (kind === "main" && message.method === "NodeWorker.detachedFromWorker") {
      for (const [key, waiter] of workerPending) {
        if (waiter.sessionId === message.params.sessionId) rejectWorkerCommand(key, new Error("Owned worker debugger detached before acknowledgement"));
      }
    }
    if (events.has(message.method)) events.get(message.method)(message.params);
    for (const listener of eventListeners.get(message.method) || []) listener(message.params);
    if (message.method === "Runtime.exceptionThrown")
      errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === "Inspector.targetCrashed") errors.push(`${kind} target crashed`);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    message.error ? waiter.reject(new Error(message.error.message)) : waiter.done(message.result);
  });
  socket.addEventListener("close", () => {
    closeWorkerDebugging();
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`${kind} inspector closed`));
    }
    pending.clear();
  });
  const send = (method, params = {}) => new Promise((done, reject) => {
    if (socket.readyState !== WebSocket.OPEN) return reject(new Error(`${kind} inspector closed`));
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${kind} timeout: ${method}`)); }, 60_000);
    pending.set(id, { done, reject, timer });
    socket.send(q({ id, method, params }));
  });
  return {
    send,
    async enableOwnedWorkers() {
      assert.equal(kind, "main");
      assert.ok(startupVerified && networkGuardInstalled, "Worker debugger requires verified isolated startup");
      assertMainStartupIdentity(startupIdentity);
      workerDebugger.enabled = true;
      ownedWorkerDebugging = true;
      await send("NodeWorker.enable", { waitForDebuggerOnStart: false });
    },
    assertOwnedWorkersHealthy() {
      assert.equal(kind, "main");
      assert.equal(workerDebuggerFailure, undefined, "Owned worker debugger failed");
      assert.equal(workerPending.size, 0, "Owned worker debugger acknowledgement is pending");
    },
    onEvent(method, listener) {
      if (!eventListeners.has(method)) eventListeners.set(method, new Set());
      eventListeners.get(method).add(listener);
      return () => {
        eventListeners.get(method)?.delete(listener);
        if (!eventListeners.get(method)?.size) eventListeners.delete(method);
      };
    },
    async evaluate(expression) {
      if (kind === "renderer" && workerDebuggerFailure) throw new Error(`Owned worker debugger: ${workerDebuggerFailure}`);
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    },
    waitEvent(method) {
      return new Promise((done, reject) => {
        const timer = setTimeout(() => { events.delete(method); reject(new Error(`${method} timed out`)); }, 30_000);
        events.set(method, (value) => { clearTimeout(timer); events.delete(method); done(value); });
      });
    },
    close() { closeWorkerDebugging(); socket.close(); },
  };
}

async function bindOwnedRenderer(oldDocumentMarker = null) {
  assert.ok(mainVerified, "The main identity must be verified before binding a renderer");
  rendererVerified = false;
  rendererNonce = randomUUID();
  const source = `(()=>{if(${q(oldDocumentMarker)}!==null&&globalThis.__uiStateOldDocument===${q(oldDocumentMarker)})return false;
    globalThis.__uiStateWindowNonce=${q(rendererNonce)};return true})()`;
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline && !rendererVerified) {
    try {
      const injected = await main.evaluate(`(async()=>{
        if(process.pid!==${child.pid})throw new Error('Main process identity changed');
        const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${q(resolve("apps/desktop/package.json"))})('electron');
        const windows=BrowserWindow.getAllWindows().filter(window=>{
          if(window.isDestroyed()||window.webContents.isLoading())return false;
          const raw=window.webContents.getURL();if(!raw)return false;const url=new URL(raw);
          return url.pathname.endsWith('/renderer/index.html')&&!url.searchParams.get('surface');
        });
        if(windows.length!==1)return false;
        return windows[0].webContents.executeJavaScript(${q(source)});
      })()`);
      if (injected) rendererVerified = await renderer.evaluate(`globalThis.__uiStateWindowNonce===${q(rendererNonce)}`);
    } catch (error) {
      if (!/context.*(?:destroy|not found)|execution context|navigat|loading|reload/i.test(String(error))) throw error;
    }
    if (!rendererVerified) await sleep(100);
  }
  assert.ok(rendererVerified, "The new renderer document does not belong to the verified main process");
}

async function assertRendererIdentity() {
  assert.ok(rendererVerified, "Refusing to operate on an unverified renderer");
  assert.equal(await renderer.evaluate(`globalThis.__uiStateWindowNonce===${q(rendererNonce)}`), true,
    "The renderer document changed without a fresh ownership check");
}

async function beginRecording(name) {
  await assertRendererIdentity();
  assert.equal(activeRecording, undefined, "Renderer recordings must run serially");
  activeRecording = await startRendererScreencast(renderer, { directory: evidence, name, isVerified: () => rendererVerified });
}

async function endRecording() {
  if (!activeRecording) return;
  const recording = activeRecording;
  activeRecording = undefined;
  const result = await recording.stop();
  recordings.push(result);
  assert.equal(result.success, true, `Renderer recording failed: ${q(result)}`);
  assert.equal(result.truncated, false, "The renderer recording was truncated");
  assert.deepEqual(result.errors, [], "Renderer recording failed");
  assert.ok(result.frames >= 2, "An interaction recording must contain more than one real screencast frame");
}

async function acceptPolicies() {
  await waitFor(renderer, 'Boolean(document.querySelector(".policy-consents"))');
  await renderer.evaluate('Promise.resolve(window.mingshen.readPolicy("terms","zh-CN")).catch(()=>null)');
  await sleep(5_200);
  const count = await renderer.evaluate('document.querySelectorAll(".policy-consents input[type=checkbox]").length');
  assert.equal(count, 3, "The three agreement checkboxes must be visible");
  for (let index = 0; index < count; index++) {
    activeRecording?.mark(`pointer agreement checkbox ${index + 1}`);
    await pointerClick(renderer, `document.querySelectorAll('.policy-consents input[type=checkbox]')[${index}]`);
    await sleep(350);
  }
  assert.equal(await renderer.evaluate('[...document.querySelectorAll(".policy-consents input[type=checkbox]")].every(input=>input.checked)'), true);
  for (const label of ["同意并继续", "开始使用"]) {
    activeRecording?.mark(`pointer ${label}`);
    await pointerClick(renderer, `[...document.querySelectorAll('.policy-dialog button')].find(element=>element.textContent.trim()===${q(label)})`);
    await sleep(350);
  }
  await waitFor(renderer, '!document.querySelector(".policy-dialog")');
}

async function assertOwnedListener(port) {
  assert.equal(process.platform, "win32", "Listener ownership verification requires Windows");
  const command = `$items=@(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | `
    + "ForEach-Object {$_.OwningProcess} | Sort-Object -Unique); "
    + "$items | ForEach-Object {[Console]::Out.WriteLine($_)}";
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command],
      { timeout: 10_000, windowsHide: true });
    const owners = stdout.trim() ? stdout.trim().split(/\s+/).map(Number) : [];
    if (owners.length) {
      assert.ok(owners.every((pid) => pid === child.pid), `Port ${port} belongs to ${owners.join(", ")}, not ${child.pid}`);
      return;
    }
    assert.equal(child.exitCode, null, "Electron exited before opening its debugger port");
    await sleep(100);
  }
  throw new Error(`No owned listening process found for port ${port}`);
}

async function capture(name) {
  await assertRendererIdentity();
  await renderer.send("Page.bringToFront");
  await waitFor(renderer, 'document.visibilityState==="visible"');
  await renderer.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
  const image = await renderer.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(join(evidence, `${name}.png`), Buffer.from(image.data, "base64"));
  captures.push(`${name}.png`);
}

async function bounds(width, height) {
  await assertRendererIdentity();
  await renderer.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await renderer.evaluate('window.dispatchEvent(new Event("resize"));true');
  await sleep(250);
  const geometry = await renderer.evaluate(`(()=>{
    const rect=selector=>{const r=document.querySelector(selector)?.getBoundingClientRect();
      return r&&{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};
    return {overflow:document.documentElement.scrollWidth>innerWidth+1,composer:rect('.composer'),shell:rect('.app-shell')};
  })()`);
  assert.equal(geometry.overflow, false, q(geometry));
  for (const key of ["shell", "composer"]) {
    const rect = geometry[key];
    assert.ok(rect && rect.width > 0 && rect.height > 0 && rect.left >= -1 && rect.right <= width + 1
      && rect.top >= -1 && rect.bottom <= height + 1, `${key}: ${q(geometry)}`);
  }
}

async function selectSession(id) {
  const row = `[data-session-id="${id}"] .session-row`;
  await renderer.evaluate(`(()=>{if(!document.querySelector(${q(row)}))
    document.querySelector('.session-group__header[aria-expanded=false]')?.click();return true})()`);
  await waitFor(renderer, `Boolean(document.querySelector(${q(row)}))`);
  if (!(await renderer.evaluate(`Boolean(document.querySelector(${q(`${row}.session-row--selected`)}))`))) {
    await pointerClick(renderer, `document.querySelector(${q(row)})`);
    await waitFor(renderer, `Boolean(document.querySelector(${q(`${row}.session-row--selected`)}))`);
  }
}

async function openTasks(style) {
  await bounds(1440, 900);
  if (style === "orbit") {
    await pointerClick(renderer, 'document.querySelector(\'.orbit-tool-rail button[data-orbit-action="review"]\')');
  } else {
    await pointerClick(renderer, 'document.querySelector(\'.app-topbar button[data-layout="code"]\')');
  }
  await waitFor(renderer, 'document.querySelector(".inspector-host")?.hidden===false');
  await pointerClick(renderer, 'document.querySelector(\'.workspace-tabs button[data-workspace-tab="tasks"]\')');
  await waitFor(renderer, 'document.querySelector(".workspace-panel")?.dataset.workspaceTab==="tasks"&&document.querySelectorAll(".plan-step").length===2');
}

try {
  await Promise.all([mkdir(workspace, { recursive: true }), mkdir(evidence, { recursive: true })]);
  await writeFile(join(workspace, "brief.md"), "# 项目说明\n\n核对界面任务与执行记录。\n");
  await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  const serverPort = server.address().port;
  const env = await isolatedEnvironment(temporary);
  const mainPort = await freePort();
  let rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  child = spawn(executable, [
    `--inspect-brk=${mainPort}`, ".", `--remote-debugging-port=${rendererPort}`,
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`,
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--proxy-server=http://127.0.0.1:1",
    "--proxy-bypass-list=127.0.0.1", "--disable-background-networking",
  ], { cwd: resolve("apps/desktop"), env, windowsHide: true, stdio: "ignore" });
  exited = new Promise((done) => {
    child.once("error", (error) => done({ error: String(error) }));
    child.once("exit", (code, signal) => done({ code, signal }));
  });
  stage = "install startup network guard";
  await assertOwnedListener(mainPort);
  main = await connect(mainPort, "main");
  await assertOwnedListener(mainPort);
  const paused = main.waitEvent("Debugger.paused");
  await main.send("Debugger.enable");
  await main.send("Runtime.runIfWaitingForDebugger");
  const stop = await paused;
  mainPaused = true;
  pausedFrameId = stop.callFrames[0].callFrameId;
  const startup = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: stop.callFrames[0].callFrameId,
    returnByValue: true, expression: `(()=>{const {app}=process.getBuiltinModule('module').createRequire(${q(resolve("apps/desktop/package.json"))})('electron');
      return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:app.getAppPath(),userData:app.getPath('userData')}})()` });
  assert.ok(!startup.exceptionDetails, "Could not inspect startup process identity");
  startupIdentity = startup.result.value;
  assertMainStartupIdentity(startupIdentity);
  startupVerified = true;
  const guard = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: stop.callFrames[0].callFrameId,
    returnByValue: true, expression: `(()=>{
      if(process.pid!==${child.pid})throw new Error('Inspector belongs to another process');
      const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${q(resolve("apps/desktop/package.json"))})('electron');
      const origin=${q(`http://127.0.0.1:${serverPort}`)};
      const allowed=value=>{try{return new URL(typeof value==='string'?value:value.url).origin===origin}catch{return false}};
      const originalFetch=globalThis.fetch;
      globalThis.fetch=(url,options)=>allowed(url)?originalFetch(url,options):Promise.reject(new Error('UI fixture blocks network'));
      const net=builtin('net'),originalConnect=net.Socket.prototype.connect;
      net.Socket.prototype.connect=function(...input){
        const args=Array.isArray(input[0])?input[0]:input;
        const value=args[0],options=typeof value==='object'&&value!==null?value:{port:value,host:args[1]};
        if(String(options.host||options.hostname)!=='127.0.0.1'||Number(options.port)!==${serverPort})
          throw new Error('UI fixture blocks socket connection');
        return originalConnect.apply(this,input);
      };
      const deny=()=>{throw new Error('UI fixture blocks network')};
      builtin('tls').connect=deny;
      for(const name of ['dns','dns/promises']){const value=builtin(name);for(const key of Object.keys(value))
        if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny}
      builtin('module').syncBuiltinESMExports();
      electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
        {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(details,callback)=>callback({cancel:!allowed(details.url)})));
      return true;
    })()` });
  assert.ok(!guard.exceptionDetails && guard.result.value, "Could not install startup network isolation");
  networkGuardInstalled = true;
  await main.enableOwnedWorkers();
  await main.send("Debugger.resume");
  mainPaused = false;
  await main.send("Debugger.disable");
  await assertOwnedListener(rendererPort);
  renderer = await connect(rendererPort, "renderer");
  await assertOwnedListener(rendererPort);
  identity = await main.evaluate(`(()=>{const electron=process.getBuiltinModule('module').createRequire(${q(resolve("apps/desktop/package.json"))})('electron');
    return {pid:process.pid,executable:process.execPath,userData:electron.app.getPath('userData'),appPath:electron.app.getAppPath()}})()`);
  assert.equal(identity.pid, child.pid);
  assert.equal(resolve(identity.executable).toLowerCase(), resolve(executable).toLowerCase());
  assert.equal(resolve(identity.userData).toLowerCase(), resolve(profile).toLowerCase());
  assertFixtureAppPath(identity.appPath, executable, resolve("apps/desktop"), "application");
  mainVerified = true;
  const windowNonce = rendererNonce = randomUUID();
  await main.evaluate(`(async()=>{
    if(process.pid!==${child.pid})throw new Error('Main process identity changed');
    const electron=process.getBuiltinModule('module').createRequire(${q(resolve("apps/desktop/package.json"))})('electron');
    const windows=electron.BrowserWindow.getAllWindows().filter(window=>!window.isDestroyed()&&
      /\\/renderer\\/index\\.html(?:[?#]|$)/.test(window.webContents.getURL()));
    if(windows.length!==1)throw new Error('Expected exactly one owned renderer window');
    await windows[0].webContents.executeJavaScript(${q(`globalThis.__uiStateWindowNonce=${q(windowNonce)};true`)});
    return true;
  })()`);
  assert.equal(await renderer.evaluate("globalThis.__uiStateWindowNonce"), windowNonce,
    "Renderer target does not belong to the verified process");
  rendererVerified = true;
  await renderer.send("Runtime.enable");
  await renderer.send("Page.enable");
  await renderer.send("Page.bringToFront");
  await waitFor(renderer, "Boolean(window.mingshen?.getAppInfo)");
  identity.version = await renderer.evaluate("window.mingshen.getAppInfo().then(info=>info.version)");
  assert.equal(identity.version, version);
  stage = "first-run agreement";
  await beginRecording("first-run-agreements");
  await acceptPolicies();
  await sleep(750);
  await endRecording();
  passed.push("Three agreement checkboxes and both continuation buttons were pointer-clicked in a renderer-only screencast.");
  stage = "create isolated sessions";
  const fixture = await renderer.evaluate(`(async()=>{
    const provider=await window.mingshen.createProvider({name:'界面验收供应商',baseUrl:${q(`http://127.0.0.1:${serverPort}/v1`)},
      protocol:'openai_responses',authMode:'bearer',apiKey:${q(secret)},keyLabel:'Fixture',neverReveal:true});
    const model=await window.mingshen.createModel({providerId:provider.id,modelId:'ui-state-fixture',displayName:'界面验收模型',
      contextWindow:128000,maxOutputTokens:4096,inputModalities:['text'],toolCalls:true,parallelToolCalls:false,
      reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    for(const mcp of await window.mingshen.listMcpServers())if(mcp.enabled)await window.mingshen.setMcpServerEnabled(mcp.id,false);
    await window.mingshen.setProjectTrust(${q(workspace)},true);
    const sessions={};
    for(const style of ['simple','orbit']){
      const session=await window.mingshen.createSession({title:'界面验收 '+style,workspacePath:${q(workspace)},
        providerId:provider.id,modelId:model.models[0].id,permissionMode:'full_access',reasoningLevel:null});
      await window.mingshen.setProjectMemoryEnabled(session.id,false);
      sessions[style]=session.id;
    }
    return sessions;
  })()`);

  for (const style of ["simple", "orbit"]) {
    stage = `${style} reload`;
    const oldDocumentMarker = randomUUID();
    await renderer.evaluate(`(async()=>{await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),
      interfaceStyle:${q(style)},defaultLayout:'chat'});window.__uiStateOldDocument=${q(oldDocumentMarker)};window.__uiStateReload=true})()`);
    rendererVerified = false;
    await renderer.send("Page.reload");
    await bindOwnedRenderer(oldDocumentMarker);
    await waitFor(renderer, `!window.__uiStateReload&&document.documentElement.dataset.interfaceStyle===${q(style)}&&Boolean(document.querySelector('.composer textarea'))`);
    await selectSession(fixture[style]);
    stage = `${style} real tool and streaming run`;
    const run = await renderer.evaluate(`window.mingshen.sendChat({sessionId:${q(fixture[style])},text:${q(`UI_STATE_${style}：请核对项目资料并整理进展。`)}})`);
    const deadline = Date.now() + 90_000;
    while (!held.has(style) && Date.now() < deadline) {
      if (workerDebuggerFailure) throw new Error(`Owned worker debugger: ${workerDebuggerFailure}`);
      assert.deepEqual(serverErrors, []);
      await sleep(100);
    }
    assert.ok(held.has(style), `Provider did not reach a live response for ${style}`);
    await waitFor(renderer, 'document.querySelector(".chat-view")?.dataset.runState==="running"&&document.querySelector(".message--streaming")?.textContent.includes("工作进展")');
    const persisted = await renderer.evaluate(`window.mingshen.getSessionMessages(${q(fixture[style])})`);
    const parts = persisted.flatMap((message) => message.parts);
    assert.ok(parts.some((part) => part.type === "tool_call" && part.name === "read_file"), "Missing actual read_file call");
    assert.ok(parts.some((part) => part.type === "tool_result" && !part.isError && part.output.includes("核对界面任务")), "Missing successful file result");
    assert.equal((await renderer.evaluate(`window.mingshen.getWorkbench(${q(fixture[style])})`)).plan.steps.length, 2);

    for (const theme of ["night", "day"]) {
      stage = `${style} ${theme} live transcript`;
      if (theme === "day") {
        await beginRecording(`${style}-theme-tasks-settings`);
        activeRecording.mark("pointer switch to day theme");
      }
      if ((await renderer.evaluate("document.documentElement.dataset.theme")) !== theme)
        await pointerClick(renderer, 'document.querySelector(\'.app-topbar button[aria-label="切换到日间主题"],.app-topbar button[aria-label="切换到夜间主题"]\')');
      await waitFor(renderer, `document.documentElement.dataset.theme===${q(theme)}`);
      await bounds(1440, 900);
      await capture(`${style}-${theme}-running`);
      await bounds(800, 600);
      await capture(`${style}-${theme}-running-compact`);
      await bounds(1440, 900);
      activeRecording?.mark("pointer open tasks");
      await openTasks(style);
      await capture(`${style}-${theme}-tasks`);
      await pointerClick(renderer, 'document.querySelector(\'.workspace-panel__header button[aria-label="关闭工作区"]\')');
      await waitFor(renderer, 'document.querySelector(".inspector-host")?.hidden===true');
      activeRecording?.mark("pointer open settings");
      await pointerClick(renderer, 'document.querySelector(\'.app-topbar button[aria-label="打开设置"],.orbit-tool-rail button[data-orbit-action="settings"]\')');
      await waitFor(renderer, 'Boolean(document.querySelector(".settings-layer"))');
      await capture(`${style}-${theme}-settings`);
      await pointerClick(renderer, 'document.querySelector(\'.settings-content__header button[aria-label="关闭设置"]\')');
      await waitFor(renderer, '!document.querySelector(".settings-layer")');
      if (theme === "day") {
        await sleep(750);
        await endRecording();
      }
    }
    stage = `${style} commit response`;
    finish(held.get(style), "界面验收结果已整理完成。");
    await waitFor(renderer, `window.mingshen.getSessionRunState(${q(fixture[style])}).then(state=>state?.runId===${q(run.runId)}&&state.status==='completed')`, 60_000);
    await waitFor(renderer, '[...document.querySelectorAll(".message--assistant:not(.message--streaming)")].some(message=>message.textContent.includes("工作进展"))');
    passed.push(`${style}: real plan and file tool result, live transcript, settings, and day/night captures at wide and compact sizes`);
  }
  main.assertOwnedWorkersHealthy();
  assert.deepEqual(serverErrors, []);
  assert.deepEqual(errors, []);
  complete = true;
} catch (error) {
  failure = String(error.stack || error).replaceAll(secret, "[redacted]");
  console.error(`FAILED at ${stage}: ${failure}`);
  process.exitCode = 1;
  if (rendererVerified) await capture("failure").catch(() => {});
} finally {
  const cleanupFailure = (error) => {
    const text = String(error.stack || error).replaceAll(secret, "[redacted]");
    errors.push(text);
    failure ??= text;
    process.exitCode = 1;
  };
  try { await endRecording(); } catch (error) { cleanupFailure(error); }
  for (const response of held.values()) if (!response.writableEnded) response.destroy();
  let quitRequested = false;
  if (rendererVerified && child?.exitCode === null && child.signalCode === null) {
    try {
      await assertRendererIdentity();
      await renderer.evaluate('setTimeout(()=>{void window.mingshen.desktopAction("quit")},100);true');
      quitRequested = true;
    } catch { rendererVerified = false; }
  }
  if (mainPaused && startupVerified) {
    let pausedIdentityVerified = false;
    try {
      const pausedIdentity = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId, returnByValue: true,
        expression: `(()=>{const {app}=process.getBuiltinModule('module').createRequire(${q(resolve("apps/desktop/package.json"))})('electron');
          return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:app.getAppPath(),userData:app.getPath('userData')}})()` });
      assert.ok(!pausedIdentity.exceptionDetails, "Could not inspect paused cleanup identity");
      const actual = pausedIdentity.result.value;
      assert.equal(actual.pid, child.pid);
      assert.equal(resolve(actual.executable).toLowerCase(), resolve(executable).toLowerCase());
      assert.equal(resolve(actual.cwd).toLowerCase(), resolve("apps/desktop").toLowerCase());
      assert.ok(actual.argv.includes(`--mingshen-user-data=${profile}`), "Paused cleanup profile argument differs");
      assert.ok(actual.argv.includes(`--user-data-dir=${profile}`), "Paused cleanup Chromium profile argument differs");
      assert.ok(resolve(actual.userData).toLowerCase().startsWith(`${resolve(temporary)}${sep}`.toLowerCase()));
      assertFixtureAppPath(actual.appPath, executable, resolve("apps/desktop"), "paused-loader");
      pausedIdentityVerified = true;
    } catch (error) { cleanupFailure(error); }
    if (pausedIdentityVerified && !networkGuardInstalled) {
      const closed = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId, returnByValue: true,
        expression: `(()=>{
          if(process.pid!==${child.pid})throw new Error('Main process identity changed');
          const builtin=process.getBuiltinModule.bind(process),deny=()=>{throw new Error('UI fixture blocks network')};
          globalThis.fetch=()=>Promise.reject(new Error('UI fixture blocks network'));
          builtin('net').Socket.prototype.connect=deny;builtin('tls').connect=deny;
          const electron=builtin('module').createRequire(${q(resolve("apps/desktop/package.json"))})('electron');
          electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
            {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
          builtin('module').syncBuiltinESMExports();electron.app.quit();return true;
        })()` }).catch((error) => { errors.push(`Could not close paused fixture safely: ${String(error)}`); return null; });
      networkGuardInstalled = Boolean(closed && !closed.exceptionDetails && closed.result.value);
    }
    if (pausedIdentityVerified && networkGuardInstalled) {
      await main.send("Debugger.resume").then(() => { mainPaused = false; }).catch(() => {});
    }
  }
  if (!quitRequested && !mainPaused && startupVerified && child?.exitCode === null && child.signalCode === null) {
    try {
      const actual = await main.evaluate(`(()=>{const {app}=process.getBuiltinModule('module').createRequire(${q(resolve("apps/desktop/package.json"))})('electron');
        return{pid:process.pid,executable:process.execPath,appPath:app.getAppPath(),userData:app.getPath('userData')}})()`);
      assert.equal(actual.pid, child.pid);
      assert.equal(resolve(actual.executable).toLowerCase(), resolve(executable).toLowerCase());
      assertFixtureAppPath(actual.appPath, executable, resolve("apps/desktop"), "application");
      if (mainVerified) assert.equal(resolve(actual.userData).toLowerCase(), resolve(profile).toLowerCase());
      else assert.ok(resolve(actual.userData).toLowerCase().startsWith(`${resolve(temporary)}${sep}`.toLowerCase()));
      await main.evaluate(`(()=>{
        if(process.pid!==${child.pid})throw new Error('Main process identity changed');
        const {app}=process.getBuiltinModule('module').createRequire(${q(resolve("apps/desktop/package.json"))})('electron');
        setTimeout(()=>{if(process.pid===${child.pid})app.quit()},100);return true;
      })()`);
      quitRequested = true;
    } catch (error) { cleanupFailure(new Error(`Could not schedule verified exit: ${String(error)}`)); }
  }
  if (child?.exitCode === null && child.signalCode === null && !quitRequested)
    cleanupFailure(new Error("No verified owned process was available for normal quit; retained the process and profile"));
  renderer?.close();
  main?.close();
  if (child) {
    outcome = await new Promise((done) => {
      const timer = setTimeout(() => done(null), 15_000);
      exited.then((value) => { clearTimeout(timer); done(value); });
    });
    if (!outcome) {
      child.unref();
      outcome = { stillRunning: true, pid: child.pid, profileRetained: profile };
      process.exitCode = 1;
    }
    if (outcome.code !== 0 || outcome.signal || outcome.error) process.exitCode = 1;
  }
  try {
    server.closeAllConnections();
    if (server.listening) await new Promise((done, reject) => server.close((error) => error ? reject(error) : done()));
  } catch (error) { cleanupFailure(error); }
  if (complete && process.exitCode !== 1 && outcome?.code === 0 && !outcome.signal && !outcome.error) {
    try {
      const realTemporary = await realpath(temporary);
      const realTempRoot = await realpath(tmpdir());
      assert.ok(realTemporary.toLowerCase().startsWith(`${realTempRoot}${sep}`.toLowerCase())
        && basename(realTemporary).startsWith("mingshen-v1391-ui-state-"), "Unsafe temporary cleanup path");
      await rm(realTemporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      temporaryRemoved = true;
    } catch (error) { cleanupFailure(new Error(`Fixture cleanup failed: ${String(error.stack || error)}`)); }
  }
  await mkdir(evidence, { recursive: true });
  await writeFile(join(evidence, "result.json"), q({
    success: complete && process.exitCode !== 1, version, stage, identity, startupIdentity, startupVerified, mainVerified, rendererVerified,
    outcome, captures, recordings, passed, requests, temporaryRemoved, retainedTemporary: temporaryRemoved ? null : temporary,
    errors, serverErrors, failure, workerDebugger, workerDebuggerFailure,
    boundaries: [
      "Synthetic isolated workspace, profile and local fixture provider; no real history or credentials.",
      "Covers source Electron only; installed package and real providers require separate checks.",
      "Real read_file and plan tool records are exercised; failure, policy-blocked, approval and interrupted states are not generated.",
      "Inherited Worker inspector startup pauses are resumed only through acknowledged sessions nested in the verified main debugger; Worker options and tool validation are unchanged.",
      "Screenshots and geometry do not prove zero dropped frames under long conversations or large repositories.",
      "Recordings contain only CDP renderer screencast frames, never the Windows desktop; animated WebP is not MP4 and does not capture the OS pointer.",
    ],
  }, null, 2));
  console.log(`Evidence: ${join(evidence, "result.json")}`);
}
