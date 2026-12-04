import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, stat, statfs, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { assertFixtureAppPath } from "./desktop-smoke-fixture.mjs";
import { experimentalExecutable } from "./experimental-executable.mjs";
import { captureNativeSmokeScreenshot, resizeOwnedSmokeViewport } from "./native-smoke-viewport.mjs";
import { createOwnedWorkerDebugger } from "./owned-worker-debugger.mjs";

const keepFixture = process.argv.includes("--keep-fixture");
const packagedInput = process.env.MSH_SMOKE_PACKAGED_EXE;
assert.ok(!packagedInput || isAbsolute(packagedInput), "MSH_SMOKE_PACKAGED_EXE must be absolute");
const packagedExecutable = packagedInput ? resolve(packagedInput) : null;
const requireBase = packagedExecutable
  ? "process.getBuiltinModule('path').join(process.resourcesPath,'app.asar','out','main','index.js')"
  : "process.cwd()+'/package.json'";
function environmentInteger(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  assert.match(raw, /^\d+$/, `${name} must be an integer`);
  const value = Number(raw);
  assert.ok(Number.isSafeInteger(value) && value >= min && value <= max, `${name} is outside the supported range`);
  return value;
}
const libraryTargetMiB = environmentInteger("MSH_PERF_LIBRARY_MIB", 0, 0, 10_240);
assert.ok(libraryTargetMiB === 0 || libraryTargetMiB >= 192, "MSH_PERF_LIBRARY_MIB must be zero or at least 192");
const librarySessionCount = environmentInteger("MSH_PERF_LIBRARY_SESSIONS", 360, 24, 100_000);
const libraryTargetBytes = libraryTargetMiB * 1024 * 1024;
const temporary = await mkdtemp(join(tmpdir(), "mingshen-v138-history-performance-"));
const home = join(temporary, "home");
const profile = join(temporary, "profile");
const workspaces = Array.from({ length: 12 }, (_, index) => join(temporary, "workspaces", `project-${index}`));
const evidence = resolve(".impeccable/review", `v138-history-performance-${Date.now()}`);
const secret = `synthetic-${randomUUID()}`;
const heavySessionId = "v138-performance-heavy";
const baselineSessionId = "v138-performance-project-1-session-0";
const messageCount = 20_000;
const questionCount = messageCount / 2;
const oversizedSeq = messageCount - 1;
const messageId = (sequence) => `v138-performance-message-${String(sequence).padStart(5, "0")}`;
const oversizedId = messageId(oversizedSeq);
const projectDisplayName = "Synthetic Project Display Name";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const quote = JSON.stringify;
const execFileAsync = promisify(execFile);
const processIdentityExpression = `(()=>{const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
  return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:app.getAppPath(),userData:app.getPath('userData')}})()`;
const passes = [];
const timings = [];
const observations = [];
const screenshots = [];
const exceptions = [];
const workerDebuggers = [];
let stage = "setup";
let child;
let childExited;
let main;
let renderer;
let mainVerified = false;
let rendererVerified = false;
let fixtureBytes = 0;
let fixtureMessages = 0;
let fillerMessages = 0;
let packagedVerified = false;
let launches = 0;
let naturalExits = 0;
let startupVerified = false;
let startupIdentity;
let mainPaused = false;
let pausedFrameId;
let networkGuardInstalled = false;
let complete = false;
let mainListenerPort;
let rendererListenerPort;
let workers;
let failure;

function assertStartupIdentity(actual, phase = "application") {
  const executable = packagedExecutable ?? experimentalExecutable();
  const normalized = value => resolve(value).toLowerCase();
  assert.equal(actual?.pid, child?.pid, "The inspector must belong to the owned process");
  assert.equal(normalized(actual.executable), normalized(executable), "Executable mismatch");
  assert.equal(normalized(actual.cwd), normalized(packagedExecutable ? dirname(packagedExecutable) : resolve("apps/desktop")), "Application cwd mismatch");
  assert.ok(actual.argv.includes(`--mingshen-user-data=${profile}`), "The app profile argument differs");
  assert.ok(actual.argv.includes(`--user-data-dir=${profile}`), "The Chromium profile argument differs");
  assertFixtureAppPath(actual.appPath, executable, packagedExecutable ? join(dirname(packagedExecutable), "resources", "app.asar") : resolve("apps/desktop"), phase);
  const local = relative(temporary, resolve(actual.userData));
  assert.ok(local && !local.startsWith("..") && !isAbsolute(local), "Startup userData must remain under the isolated temporary root");
}

async function assertOwnedListener(port, wait = false) {
  assert.equal(process.platform, "win32", "This fixture requires Windows listener ownership verification");
  const deadline = Date.now() + (wait ? 45_000 : 0);
  for (;;) {
    const { stdout } = await execFileAsync("netstat.exe", ["-ano", "-p", "tcp"], { windowsHide: true, timeout: 10_000, maxBuffer: 8 * 1024 * 1024 });
    const owners = stdout.split(/\r?\n/).flatMap(line => {
      const fields = line.trim().split(/\s+/);
      return fields[0]?.toUpperCase() === "TCP" && fields[1]?.endsWith(`:${port}`)
        && fields[2]?.endsWith(":0") && /^\d+$/.test(fields.at(-1) || "") ? [Number(fields.at(-1))] : [];
    });
    if (owners.length) {
      assert.ok(owners.every(pid => pid === child?.pid), `Port ${port} does not belong exclusively to the owned process`);
      return;
    }
    if (Date.now() >= deadline || child?.exitCode !== null) throw new Error(`Owned inspector port ${port} is not listening`);
    await sleep(100);
  }
}

function record(description) {
  passes.push(description);
  console.log(`PASS ${passes.length}: ${description}`);
}

async function freePort() {
  const server = createServer();
  await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}

async function connect(port, kind) {
  await assertOwnedListener(port, true);
  let target;
  for (let attempt = 0; attempt < 300 && !target; attempt++) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) }).then((response) => response.json());
      target = targets.find((item) => item.webSocketDebuggerUrl && (kind === "main"
        ? item.type === "node"
        : item.type === "page" && (() => { try { const url = new URL(item.url); return url.pathname.endsWith("/renderer/index.html") && (url.searchParams.get("surface") || "main") === "main"; } catch { return false; } })()));
    } catch {}
    if (!target) await sleep(100);
  }
  assert.ok(target, `Missing ${kind} debugger target`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  const events = new Map();
  const listeners = new Map();
  const closeListeners = new Set();
  let resolveClosed;
  const closed = new Promise((done) => { resolveClosed = done; });
  let sequence = 0;
  await new Promise((done, reject) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    events.get(message.method)?.(message.params);
    for (const listener of listeners.get(message.method) ?? []) listener(message.params);
    if (message.method === "Runtime.exceptionThrown") exceptions.push({ kind, type: "runtime-exception" });
    if (message.method === "Inspector.targetCrashed") exceptions.push({ kind, type: "target-crashed" });
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new Error(`CDP ${methodLabel(waiter.method)} failed`));
    else waiter.done(message.result);
  });
  socket.addEventListener("close", () => {
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error(`${kind} inspector closed`)); }
    pending.clear();
    for (const waiter of events.values()) waiter.closed?.();
    events.clear();
    for (const listener of closeListeners) listener();
    closeListeners.clear();
    resolveClosed();
  });
  try { await assertOwnedListener(port); } catch (error) { socket.close(); throw error; }
  function send(method, params = {}, timeoutMs = 90_000) {
    return new Promise((done, reject) => {
      if (socket.readyState !== WebSocket.OPEN) return reject(new Error(`${kind} inspector closed`));
      const id = ++sequence;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP ${methodLabel(method)} timed out`)); }, timeoutMs);
      pending.set(id, { done, reject, timer, method });
      socket.send(quote({ id, method, params }));
    });
  }
  return {
    send, closed,
    onEvent(method, listener) {
      const callbacks = listeners.get(method) ?? new Set();
      callbacks.add(listener);
      listeners.set(method, callbacks);
      return () => {
        callbacks.delete(listener);
        if (!callbacks.size) listeners.delete(method);
      };
    },
    onClose(listener) {
      if (socket.readyState === WebSocket.CLOSED) listener();
      else closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    async evaluate(expression, timeoutMs = 90_000) {
      const output = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
      if (output.exceptionDetails) throw new Error("Inspected application evaluation failed");
      return output.result.value;
    },
    waitEvent(method) {
      return new Promise((done, reject) => {
        const timer = setTimeout(() => { events.delete(method); reject(new Error(`${kind} event timed out: ${method}`)); }, 30_000);
        const finish = value => { clearTimeout(timer); events.delete(method); done(value); };
        finish.closed = () => { clearTimeout(timer); reject(new Error(`${kind} inspector closed before ${method}`)); };
        events.set(method, finish);
      });
    },
    close() { for (const waiter of pending.values()) clearTimeout(waiter.timer); socket.close(); },
  };
}

function methodLabel(method) {
  return /^(Runtime|Page|Inspector|Emulation|Input)\.[A-Za-z]+$/.test(method) ? method : "command";
}

async function until(expression, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { if (await renderer.evaluate(expression, Math.min(timeoutMs, 30_000))) return; }
    catch (error) { if (!/evaluation failed|CDP Runtime.evaluate failed/.test(String(error))) throw error; }
    await sleep(80);
  }
  throw new Error(`Wait timed out during ${stage}`);
}

async function clickExpression(expression) {
  await until(`Boolean((${expression})?.getClientRects().length&&!(${expression}).disabled)`);
  const point = await renderer.evaluate(`(()=>{
    const element=${expression};element.scrollIntoView({block:'nearest',inline:'nearest'});
    const r=element.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,hit=document.elementFromPoint(x,y);
    return{x,y,reachable:Boolean(hit&&(hit===element||element.contains(hit)))};
  })()`);
  assert.equal(point.reachable, true, "UI control is not pointer-reachable");
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none", buttons: 0 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", buttons: 0, clickCount: 1 });
}

async function click(selector) { await clickExpression(`document.querySelector(${quote(selector)})`); }

async function clickText(selector, text) {
  await clickExpression(`[...document.querySelectorAll(${quote(selector)})].find(e=>e.getClientRects().length&&!e.disabled&&e.textContent.trim()===${quote(text)})`);
}

async function fill(selector, text) {
  await until(`Boolean(document.querySelector(${quote(selector)}))`);
  await renderer.evaluate(`(()=>{const e=document.querySelector(${quote(selector)});e.focus();e.select();return true})()`);
  if (text) await renderer.send("Input.insertText", { text });
  else {
    await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  }
  await until(`document.querySelector(${quote(selector)})?.value===${quote(text)}`);
}

async function capture(name) {
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 500, y: 90, button: "none", buttons: 0 });
  await renderer.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
  const image = await captureNativeSmokeScreenshot(renderer);
  await writeFile(join(evidence, `${name}.png`), Buffer.from(image.data, "base64"));
  screenshots.push(`${name}.png`);
}

async function acceptPolicies(firstRun) {
  if (!await renderer.evaluate('Boolean(document.querySelector(".policy-consents"))')) {
    assert.equal(firstRun, false, "The isolated first launch must show the real consent dialog");
    return;
  }
  await renderer.evaluate('Promise.resolve(window.mingshen.readPolicy("terms","zh-CN")).catch(()=>null)');
  await sleep(5_200);
  const count = await renderer.evaluate('document.querySelectorAll(".policy-consents input[type=checkbox]").length');
  assert.equal(count, 3, "The consent dialog must contain three checkboxes");
  for (let index = 0; index < count; index++)
    await clickExpression(`document.querySelectorAll('.policy-consents input[type=checkbox]')[${index}]`);
  assert.equal(await renderer.evaluate('[...document.querySelectorAll(".policy-consents input[type=checkbox]")].every(e=>e.checked)'), true);
  for (const text of ["同意并继续", "开始使用"]) await clickText(".policy-dialog button", text);
  await until('!document.querySelector(".policy-dialog")');
  if (await renderer.evaluate('Boolean(document.querySelector("#update-title"))')) {
    await clickText("button", "稍后再说");
    await until('!document.querySelector("#update-title")');
  }
}

async function launch(label) {
  const started = performance.now();
  const mainPort = await freePort();
  let rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  mainListenerPort = mainPort;
  rendererListenerPort = rendererPort;
  mainVerified = false; rendererVerified = false; startupVerified = false; networkGuardInstalled = false;
  mainPaused = false; pausedFrameId = undefined; startupIdentity = undefined;
  const appData = join(home, "AppData", "Roaming");
  const localAppData = join(home, "AppData", "Local");
  const programData = join(temporary, "program-data");
  const childTemp = join(temporary, "child-temp");
  await Promise.all([appData, localAppData, programData, childTemp].map((path) => mkdir(path, { recursive: true })));
  const allowed = new Set(["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "SYSTEMDRIVE", "OS", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "PROCESSOR_ARCHITEW6432"]);
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toUpperCase())));
  const overrides = { HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData,
    ProgramData: programData, ALLUSERSPROFILE: programData, TEMP: childTemp, TMP: childTemp, CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"), WORKBUDDY_CONFIG_DIR: join(home, ".workbuddy"),
    ZCODE_HOME: join(home, ".zcode"), CODEX_PLUS_STATE_DIR: join(home, ".codex-plus"),
    DSH_HOME: join(home, ".dsh"), XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"), QODER_CONFIG_DIR: join(home, ".qoder"),
    MSH_EXPERIMENTAL: "1", MSH_USER_DATA_DIR: profile, MSH_DISABLE_AUTO_DEPENDENCIES: "1", MSH_NOTIFICATION_FIXTURE: "1" };
  for (const [name, value] of Object.entries(overrides)) {
    for (const key of Object.keys(environment)) if (key.toUpperCase() === name.toUpperCase()) delete environment[key];
    environment[name] = value;
  }
  const homeRoot = parse(home).root;
  environment.HOMEDRIVE = homeRoot.endsWith(sep) ? homeRoot.slice(0, -1) : homeRoot;
  environment.HOMEPATH = home.slice(environment.HOMEDRIVE.length);
  const args = [`--inspect-brk=${mainPort}`, ...(packagedExecutable ? [] : ["."]), `--remote-debugging-port=${rendererPort}`, "--force-device-scale-factor=1",
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`, "--disable-background-networking", "--disable-sync",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1", "--proxy-server=http://127.0.0.1:1", "--proxy-bypass-list=127.0.0.1"];
  child = spawn(packagedExecutable ?? experimentalExecutable(), args,
    { cwd: packagedExecutable ? dirname(packagedExecutable) : resolve("apps/desktop"), env: environment, windowsHide: true, stdio: "ignore" });
  childExited = new Promise((done) => {
    child.once("error", error => done({ error: String(error) }));
    child.once("exit", (code, signal) => done({ code, signal }));
  });
  launches++;
  main = await connect(mainPort, "main");
  const paused = main.waitEvent("Debugger.paused");
  void paused.catch(() => {});
  await main.send("Debugger.enable");
  await main.send("Runtime.runIfWaitingForDebugger");
  pausedFrameId = (await paused).callFrames[0].callFrameId;
  mainPaused = true;
  const startup = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId, returnByValue: true, expression: processIdentityExpression });
  assert.ok(!startup.exceptionDetails, "Could not read the paused startup identity");
  startupIdentity = startup.result.value;
  assertStartupIdentity(startupIdentity, packagedExecutable ? "application" : "paused-loader");
  startupVerified = true;
  const guard = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId, returnByValue: true, expression: `(()=>{
    if(process.pid!==${child.pid})throw new Error('Startup inspector ownership changed');
    const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${requireBase})('electron');
    const origin='http://127.0.0.1:1';
    const allowed=value=>{try{return new URL(typeof value==='string'?value:value.url).origin===origin}catch{return false}};
    globalThis.__perfOriginalFetch=fetch;globalThis.__perfBlockedNetwork=0;
    globalThis.fetch=(input,options)=>{
      if(allowed(input))return globalThis.__perfOriginalFetch(input,options);
      const target=new URL(input instanceof Request?input.url:String(input));
      if(target.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));
      globalThis.__perfBlockedNetwork++;return Promise.reject(new Error('History fixture blocked a non-local fetch'));
    };
    const net=builtin('net'),connect=net.Socket.prototype.connect;
    net.Socket.prototype.connect=function(...input){
      const args=Array.isArray(input[0])?input[0]:input,raw=args[0];
      const options=typeof raw==='object'&&raw!==null?raw:{port:raw,host:args[1]};
      if(String(options.host||options.hostname)!=='127.0.0.1'||Number(options.port)!==1)
        throw new Error('History fixture blocks non-local sockets');
      return connect.apply(this,input);
    };
    const deny=()=>{throw new Error('History fixture blocks non-local network')};
    builtin('tls').connect=deny;
    for(const name of ['dns','dns/promises']){const value=builtin(name);for(const key of Object.keys(value))
      if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny}
    builtin('module').syncBuiltinESMExports();
    electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
      {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(details,callback)=>callback({cancel:!allowed(details.url)})));
    return true;
  })()` });
  assert.ok(!guard.exceptionDetails && guard.result.value, "Could not install the verified startup network guard");
  networkGuardInstalled = true;
  const workerDebugger = { launch: launches, label };
  workerDebuggers.push(workerDebugger);
  const launchWorkers = createOwnedWorkerDebugger({
    client: main,
    verify: () => {
      assert.ok(startupVerified && networkGuardInstalled, "Owned Worker debugger requires verified isolated startup");
      assertStartupIdentity(startupIdentity, packagedExecutable ? "application" : "paused-loader");
    },
    receipt: workerDebugger,
    onFailure: () => exceptions.push({ kind: "main", type: "worker-debugger" }),
  });
  workers = launchWorkers;
  main.onClose(() => launchWorkers.connectionClosed());
  await launchWorkers.enable();
  await main.send("Debugger.resume");
  mainPaused = false; pausedFrameId = undefined;
  await main.send("Debugger.disable");
  await main.send("Runtime.enable");
  await assertOwnedListener(rendererPort, true);
  const verifiedIdentity = await main.evaluate(processIdentityExpression);
  assertStartupIdentity(verifiedIdentity);
  assert.equal(resolve(verifiedIdentity.userData).toLowerCase(), resolve(profile).toLowerCase(), "Owned profile mismatch");
  mainVerified = true;
  renderer = await connect(rendererPort, "renderer");
  await renderer.send("Runtime.enable");
  await renderer.send("Inspector.enable");
  await renderer.send("Page.enable");
  const identity = await main.evaluate(`(()=>{const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    return {userData:electron.app.getPath('userData'),executable:process.execPath,appPath:electron.app.getAppPath()}})()`);
  const normalized = (value) => resolve(value).replaceAll("\\", "/").toLowerCase();
  assert.equal(normalized(identity.userData), normalized(profile), "Owned profile mismatch");
  assert.equal(normalized(identity.executable), normalized(packagedExecutable ?? experimentalExecutable()), "Executable mismatch");
  if (!packagedExecutable) assert.equal(normalized(identity.appPath), normalized(resolve("apps/desktop")), "Application path mismatch");
  const rendererToken = `history-fixture-${randomUUID()}`;
  await main.evaluate(`(async()=>{const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const windows=electron.BrowserWindow.getAllWindows().filter(w=>/\\/renderer\\/index\\.html(?:[?#]|$)/.test(w.webContents.getURL()));
    if(windows.length!==1)throw new Error('Expected one main renderer window');
    await windows[0].webContents.executeJavaScript(${quote(`globalThis.__historyFixtureIdentity=${quote(rendererToken)};true`)});return true})()`);
  assert.equal(await renderer.evaluate("globalThis.__historyFixtureIdentity"), rendererToken, "Renderer inspector must belong to the owned Electron window");
  rendererVerified = true;
  observations.push({ operation: "isolated-startup-ownership", label, startupVerified, networkGuardInstalled, mainVerified, rendererVerified,
    verified: ["listener-pid", "paused-pid-executable-cwd-appPath", "dual-profile-arguments", "temporary-root", "post-resume-profile", "main-owned-renderer-nonce"] });
  await renderer.send("Page.bringToFront");
  await renderer.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  observations.push({operation:'native-viewport',label,...await resizeOwnedSmokeViewport({main,renderer,pid:child.pid,nonceExpression:'globalThis.__historyFixtureIdentity',width:1440,height:900})});
  if (packagedExecutable) {
    const binding = await main.evaluate(`(()=>{const path=process.getBuiltinModule('path'),fs=process.getBuiltinModule('fs');
      const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
      return {isPackaged:electron.app.isPackaged,userData:electron.app.getPath('userData'),executable:process.execPath,
        archive:fs.existsSync(path.join(process.resourcesPath,'app.asar'))}})()`);
    assert.equal(binding.isPackaged, true);
    assert.equal(normalized(binding.userData), normalized(profile));
    assert.equal(normalized(binding.executable), normalized(packagedExecutable));
    assert.equal(binding.archive, true);
    packagedVerified = true;
  }
  await until('Boolean(document.querySelector(".policy-consents")||document.querySelector(".app-shell"))');
  const shellElapsedMs = performance.now() - started;
  await acceptPolicies(label === "first-run-before-fixture");
  if (label !== "first-run-before-fixture") {
    const workspaceKey = workspaces[0].replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
    await until(`Boolean([...document.querySelectorAll('.session-group[data-workspace-key]')].find(e=>e.dataset.workspaceKey===${quote(workspaceKey)})?.querySelector('.session-group__header'))`);
  }
  const elapsedMs = performance.now() - started;
  timings.push({ operation: label, elapsedMs: Math.round(elapsedMs), shellElapsedMs: Math.round(shellElapsedMs) });
  await launchWorkers.assertHealthy();
  return elapsedMs;
}

async function stop() {
  if (!child) return;
  const current = child;
  const currentWorkers = workers;
  let workerFailure;
  try { await currentWorkers?.assertHealthy(); }
  catch (error) { workerFailure = error; }
  let requested = false;
  const shutdownErrors = [];
  if (current.exitCode === null && current.signalCode === null && startupVerified && main) {
    if (mainVerified && rendererVerified && renderer && !mainPaused) {
      try {
        await assertOwnedListener(mainListenerPort);
        await assertOwnedListener(rendererListenerPort);
        const identity = await main.evaluate(processIdentityExpression, 10_000);
        assertStartupIdentity(identity);
        assert.equal(resolve(identity.userData).toLowerCase(), resolve(profile).toLowerCase(), "Owned profile changed before quit");
        await renderer.evaluate('setTimeout(()=>void window.mingshen.desktopAction("quit"),100);true', 10_000);
        requested = true;
      } catch (error) { shutdownErrors.push({ kind: error.name || "Error", phase: "renderer-normal-quit" }); }
    }
    if (!requested && mainPaused && pausedFrameId) {
      try {
        await assertOwnedListener(mainListenerPort);
        const identity = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId, returnByValue: true, expression: processIdentityExpression }, 10_000);
        assert.ok(!identity.exceptionDetails, "Could not recheck paused ownership before normal quit");
        assertStartupIdentity(identity.result.value, packagedExecutable ? "application" : "paused-loader");
        const quit = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId, returnByValue: true, expression: `(()=>{
          if(process.pid!==${current.pid})throw new Error('Startup ownership changed before quit');
          const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${requireBase})('electron');
          if(!${networkGuardInstalled}){
            const deny=()=>{throw new Error('History fixture blocks network during shutdown')};
            globalThis.fetch=()=>Promise.reject(new Error('History fixture blocks network during shutdown'));
            builtin('net').Socket.prototype.connect=deny;builtin('tls').connect=deny;builtin('module').syncBuiltinESMExports();
            electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
              {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
          }
          setTimeout(()=>electron.app.quit(),100);return true;
        })()` }, 10_000);
        assert.ok(!quit.exceptionDetails && quit.result.value, "Could not schedule paused normal quit");
        await main.send("Debugger.resume", {}, 10_000);
        mainPaused = false; pausedFrameId = undefined; requested = true;
      } catch (error) { shutdownErrors.push({ kind: error.name || "Error", phase: "paused-normal-quit" }); }
    }
    if (!requested && !mainPaused) {
      try {
        await assertOwnedListener(mainListenerPort);
        const identity = await main.evaluate(processIdentityExpression, 10_000);
        assertStartupIdentity(identity);
        if (mainVerified) assert.equal(resolve(identity.userData).toLowerCase(), resolve(profile).toLowerCase(), "Owned profile changed before fallback quit");
        await main.evaluate(`(()=>{if(process.pid!==${current.pid})throw new Error('Ownership changed before quit');
          setTimeout(()=>process.getBuiltinModule('module').createRequire(${requireBase})('electron').app.quit(),100);return true})()`, 10_000);
        requested = true;
      } catch (error) { shutdownErrors.push({ kind: error.name || "Error", phase: "main-normal-quit" }); }
    }
  }
  const currentRenderer = renderer;
  const currentMain = main;
  const shutdownDeadline = Date.now() + 30_000;
  currentRenderer?.close(); currentWorkers?.connectionClosed(); currentMain?.close(); renderer = undefined; main = undefined;
  rendererVerified = false; mainVerified = false;
  let timer;
  const outcome = await Promise.race([childExited, new Promise(done => {
    timer = setTimeout(() => done(null), Math.max(1, shutdownDeadline - Date.now()));
  })]);
  clearTimeout(timer);
  const exited = Boolean(outcome) && !outcome.error;
  const natural = exited && outcome.code === 0 && outcome.signal === null;
  observations.push({ operation: "electron-exit", exited, natural, forced: false, normalQuitRequested: requested, startupVerified, networkGuardInstalled,
    exitCode: outcome?.code ?? null, spawnError: Boolean(outcome?.error), shutdownErrors });
  if (outcome) { child = undefined; childExited = undefined; }
  else current.unref();
  if (natural) naturalExits++;
  let connectionFailure;
  try {
    await Promise.race([
      Promise.all([currentRenderer?.closed, currentMain?.closed]),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("History inspector connections did not close within the original shutdown deadline")),
          Math.max(1, shutdownDeadline - Date.now()));
      }),
    ]);
  } catch (error) { connectionFailure = error; }
  finally { clearTimeout(timer); }
  try { await currentWorkers?.assertHealthy(); }
  catch (error) { workerFailure ??= error; }
  workers = undefined;
  assert.ok(exited, "Owned Electron did not exit");
  assert.ok(natural, "Owned Electron did not exit naturally with code zero");
  assert.ok(startupVerified, "Owned Electron exited before startup ownership could be verified");
  if (workerFailure) throw workerFailure;
  if (connectionFailure) throw connectionFailure;
}

async function cleanupOwnedTemporary(path) {
  const normalized = resolve(path);
  assert.ok(normalized.startsWith(resolve(tmpdir()) + sep) && basename(normalized).startsWith("mingshen-v138-history-performance-"), "Unsafe temporary cleanup path");
  const script = `const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
    const target=path.resolve(process.argv[1]),root=path.resolve(os.tmpdir())+path.sep;
    if(!target.startsWith(root)||!path.basename(target).startsWith('mingshen-v138-history-performance-'))process.exit(2);
    fs.rm(target,{recursive:true,force:true,maxRetries:0}).then(()=>process.exit(0),()=>process.exit(1));`;
  const helper = spawn(process.execPath, ["-e", script, normalized], { windowsHide: true, stdio: "ignore" });
  const ended = new Promise((done) => {
    helper.once("error", () => done({ code: null, error: true }));
    helper.once("exit", (code) => done({ code, error: false }));
  });
  let deadline;
  const outcome = await Promise.race([ended, new Promise(done => { deadline = setTimeout(() => done(null), 10_000); })]);
  clearTimeout(deadline);
  if (outcome) return outcome.code === 0 ? "removed" : "retained";
  // This is the bounded deletion helper, never the Electron child.
  helper.kill();
  await Promise.race([ended, new Promise(done => { deadline = setTimeout(done, 5_000); })]);
  clearTimeout(deadline);
  return "retained";
}

function seedDatabase(seedId) {
  assert.equal(child, undefined, "Close the owned app before creating the fixture");
  const databasePath = resolve(profile, "mingshen.db");
  assert.ok(databasePath.startsWith(resolve(temporary) + sep), "Fixture database must stay inside the owned directory");
  const db = new DatabaseSync(databasePath);
  try {
    const base = db.prepare("select * from sessions where id=?").get(seedId);
    assert.ok(base, "The IPC-created fixture session is missing");
    const columns = Object.keys(base);
    const quotedColumns = columns.map((name) => `"${name.replaceAll('"', '""')}"`);
    const insertSession = db.prepare(`insert into sessions (${quotedColumns.join(",")}) values (${columns.map(() => "?").join(",")})`);
    const insertMessage = db.prepare("insert into messages (id,session_id,seq,role,parts_json,created_at) values (?,?,?,?,?,?)");
    const insertSetting = db.prepare(`insert into app_settings(key,value_json,updated_at) values(?,?,?)
      on conflict(key) do update set value_json=excluded.value_json,updated_at=excluded.updated_at`);
    const body = "Synthetic historical content for bounded rendering and storage. ".repeat(125);
    const oversized = `Synthetic oversized editable message. ${"Long synthetic content ".repeat(145_000)}`;
    const timestamp = "2026-01-01T00:00:00.000Z";
    const fillerSessions = [];
    db.exec("begin immediate");
    try {
      for (let ordinal = 0; ordinal < librarySessionCount; ordinal++) {
        const project = ordinal % workspaces.length;
        const index = Math.floor(ordinal / workspaces.length);
        const id = project === 0 && index === 0 ? heavySessionId : `v138-performance-project-${project}-session-${index}`;
        const updatedAt = new Date(Date.parse("2026-02-01T00:00:00.000Z") - ordinal * 1000).toISOString();
        const row = { ...base, id, title: `Synthetic session ${project}-${index}`, workspace_path: workspaces[project],
          created_at: timestamp, updated_at: updatedAt, last_opened_at: updatedAt, parent_session_id: null,
          forked_from_message_id: null, archived: 0, pinned: 0 };
        insertSession.run(...columns.map((column) => row[column]));
        insertSetting.run(`session.project-context.${id}`, JSON.stringify({ workspacePath: workspaces[project], branch: "main",
          branchRoot: workspaces[project], worktree: false, recordedAt: timestamp, resolved: true }), timestamp);
        if (id !== heavySessionId && id !== baselineSessionId) fillerSessions.push(id);
      }
      for (let sequence = 1; sequence <= messageCount; sequence++) {
        const role = sequence % 2 ? "user" : "assistant";
        const text = sequence === oversizedSeq ? oversized : `Synthetic message ${sequence}. ${body}`;
        const parts = JSON.stringify([{ type: "text", text }]);
        fixtureBytes += Buffer.byteLength(parts);
        fixtureMessages++;
        insertMessage.run(messageId(sequence), heavySessionId, sequence, role, parts, timestamp);
      }
      for (let sequence = 1; sequence <= 600; sequence++) {
        const parts = JSON.stringify([{ type: "text", text: `Synthetic baseline message ${sequence}. ${body}` }]);
        fixtureBytes += Buffer.byteLength(parts);
        fixtureMessages++;
        insertMessage.run(`v138-performance-baseline-${sequence}`, baselineSessionId, sequence,
          sequence % 2 ? "user" : "assistant", parts, timestamp);
      }
      db.exec("commit");
    } catch (error) { db.exec("rollback"); throw error; }
    if (libraryTargetBytes > fixtureBytes) {
      const parts = JSON.stringify([{ type: "text", text: "Synthetic indexed historical text stored as ordinary message content. ".repeat(512) }]);
      const partsBytes = Buffer.byteLength(parts);
      const batchBytes = 64 * 1024 * 1024;
      let pendingBytes = 0;
      let nextProgress = Math.ceil(fixtureBytes / (512 * 1024 * 1024)) * 512 * 1024 * 1024;
      db.exec("begin immediate");
      try {
        while (fixtureBytes < libraryTargetBytes) {
          const session = fillerSessions[fillerMessages % fillerSessions.length];
          const sequence = Math.floor(fillerMessages / fillerSessions.length) + 1;
          insertMessage.run(`v138-performance-filler-${fillerMessages}`, session, sequence,
            sequence % 2 ? "user" : "assistant", parts, timestamp);
          fixtureBytes += partsBytes;
          fixtureMessages++;
          fillerMessages++;
          pendingBytes += partsBytes;
          if (pendingBytes >= batchBytes) {
            db.exec("commit");
            db.exec("begin immediate");
            pendingBytes = 0;
          }
          if (fixtureBytes >= nextProgress) {
            console.log(`Synthetic message data: ${Math.floor(fixtureBytes / (1024 * 1024))} MiB`);
            nextProgress += 512 * 1024 * 1024;
          }
        }
        db.exec("commit");
      } catch (error) { db.exec("rollback"); throw error; }
    }
    assert.equal(db.prepare("select count(*) as n from messages where session_id=?").get(heavySessionId).n, messageCount);
    assert.equal(db.prepare("select count(*) as n from sessions").get().n, librarySessionCount + 1);
    assert.equal(db.prepare("select count(*) as n from messages").get().n, fixtureMessages);
    assert.ok(fixtureBytes > 128 * 1024 * 1024, "Synthetic message bodies must exceed 128 MiB");
    assert.ok(fixtureBytes >= libraryTargetBytes, "Synthetic message data fell below the requested library target");
    assert.equal(db.prepare("pragma integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
  } finally { db.close(); }
}

async function installIpcProbe() {
  await main.evaluate(`(()=>{
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const handlers=electron.ipcMain._invokeHandlers;
    const page=handlers?.get('session:message-page'),legacy=handlers?.get('session:messages');
    if(typeof page!=='function'||typeof legacy!=='function')throw new Error('Required handlers unavailable');
    globalThis.__perfPageRequests=[];globalThis.__perfPageStarted=[];globalThis.__perfLegacyHeavy=0;
    handlers.set('session:message-page',function(...args){
      const input=args[1],started=performance.now();
      if(input?.sessionId===${quote(heavySessionId)})globalThis.__perfPageStarted.push({beforeSeq:input.beforeSeq??null,afterSeq:input.afterSeq??null});
      return Promise.resolve(page.apply(this,args)).then(async result=>{
        if(input?.sessionId===${quote(heavySessionId)}&&input.beforeSeq!=null&&globalThis.__perfHoldBefore){
          globalThis.__perfBeforeHeld=true;await new Promise(resolve=>{globalThis.__perfReleaseBefore=resolve});
        }
        if(input?.sessionId===${quote(heavySessionId)})globalThis.__perfPageRequests.push({
          beforeSeq:input.beforeSeq??null,afterSeq:input.afterSeq??null,aroundMessageId:input.aroundMessageId??null,
          count:result.messages.length,firstSeq:result.firstSeq,lastSeq:result.lastSeq,
          hasEarlier:result.hasEarlier,hasLater:result.hasLater,total:result.total,
          responseBytes:Buffer.byteLength(JSON.stringify(result)),elapsedMs:performance.now()-started});
        return result;
      });
    });
    handlers.set('session:messages',function(...args){
      if(args[1]===${quote(heavySessionId)})globalThis.__perfLegacyHeavy++;
      return legacy.apply(this,args);
    });return true;
  })()`);
}

async function requests() { return await main.evaluate("globalThis.__perfPageRequests"); }

async function waitForRequest(predicate, timeoutMs = 30_000, startIndex = 0) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const matches = (await requests()).slice(startIndex).filter(predicate);
    if (matches.length) return matches.at(-1);
    await sleep(80);
  }
  throw new Error(`IPC page wait timed out during ${stage}`);
}

async function snapshot(name) {
  const view = await renderer.evaluate(`(()=>({
    domNodes:document.querySelectorAll('*').length,
    conversationNodes:document.querySelectorAll('.conversation *').length,
    renderedMessages:document.querySelectorAll('.conversation .message[data-message-id]').length,
    markers:document.querySelectorAll('.question-nav__marker').length,
    documentWidth:document.documentElement.scrollWidth,viewportWidth:innerWidth,
    rendererHeapBytes:performance.memory?.usedJSHeapSize??null
  }))()`);
  assert.ok(view.renderedMessages > 0 && view.renderedMessages <= 200, "Rendered message count exceeds the virtualized window allowance");
  assert.equal(view.markers, 20, "The navigation rail must show exactly twenty sampled questions");
  assert.ok(view.documentWidth <= view.viewportWidth + 1, "The application has page-wide horizontal overflow");
  observations.push({ operation: name, ...view });
  return view;
}

async function measureResponsiveness(name) {
  let started = performance.now();
  await main.evaluate("Date.now()");
  const mainRoundTripMs = performance.now() - started;
  started = performance.now();
  const groups = await renderer.evaluate("(async()=>({count:(await window.mingshen.listSessionGroups()).length}))()");
  const groupIpcRoundTripMs = performance.now() - started;
  assert.equal(groups.count, workspaces.length);
  const selector = ".session-search input";
  await until(`Boolean(document.querySelector(${quote(selector)})?.getClientRects().length)`);
  await click(selector);
  started = performance.now();
  await fill(selector, "synthetic responsiveness probe");
  const inputEchoMs = performance.now() - started;
  await fill(selector, "");
  for (const value of [mainRoundTripMs, groupIpcRoundTripMs, inputEchoMs])
    assert.ok(value < 30_000, "The application remained unresponsive for at least thirty seconds");
  timings.push({ operation: `responsiveness-${name}`, mainRoundTripMs: Math.round(mainRoundTripMs),
    groupIpcRoundTripMs: Math.round(groupIpcRoundTripMs), inputEchoMs: Math.round(inputEchoMs) });
}

async function verifyPageContract() {
  const data = await renderer.evaluate(`(async()=>{
    const input={sessionId:${quote(heavySessionId)},includeQuestions:true};
    const start=performance.now(),page=await window.mingshen.getSessionMessagePage(input),elapsedMs=performance.now()-start;
    const earlier=await window.mingshen.getSessionMessagePage({sessionId:input.sessionId,beforeSeq:page.firstSeq});
    const later=await window.mingshen.getSessionMessagePage({sessionId:input.sessionId,afterSeq:earlier.lastSeq});
    const ceiling=await window.mingshen.getSessionMessagePage({sessionId:input.sessionId,limit:1000});
    const summarize=p=>({count:p.messages.length,seq:p.messages.map(m=>m.seq),firstSeq:p.firstSeq,lastSeq:p.lastSeq,
      hasEarlier:p.hasEarlier,hasLater:p.hasLater,total:p.total,truncatedMessageIds:p.truncatedMessageIds,
      responseBytes:new TextEncoder().encode(JSON.stringify(p)).length,
      partsBytes:p.messages.reduce((n,m)=>n+new TextEncoder().encode(JSON.stringify(m.parts)).length,0)});
    return {elapsedMs,page:summarize(page),earlier:summarize(earlier),later:summarize(later),ceiling:summarize(ceiling),
      questions:page.questions?.map(q=>({id:q.id,seq:q.seq,ordinal:q.ordinal})),totalQuestions:page.totalQuestions};
  })()`);
  assert.equal(data.page.total, messageCount);
  assert.equal(data.page.count, 60);
  assert.equal(data.page.firstSeq, messageCount - 59);
  assert.equal(data.page.lastSeq, messageCount);
  assert.equal(data.page.hasEarlier, true);
  assert.equal(data.page.hasLater, false);
  assert.ok(data.page.truncatedMessageIds.includes(oversizedId), "Oversized message must be explicitly marked");
  assert.equal(data.earlier.lastSeq, data.page.firstSeq - 1);
  assert.equal(data.later.firstSeq, data.earlier.lastSeq + 1);
  assert.equal(data.ceiling.count, 100);
  for (const result of [data.page, data.earlier, data.later, data.ceiling]) {
    assert.ok(result.partsBytes <= 2 * 1024 * 1024 + 1024, "Message parts exceed the 2 MiB body budget");
    assert.ok(result.responseBytes <= 2 * 1024 * 1024 + 128 * 1024, "IPC response exceeds the body budget plus metadata allowance");
    assert.deepEqual(result.seq, [...result.seq].sort((a, b) => a - b));
    assert.equal(new Set(result.seq).size, result.seq.length);
  }
  assert.equal(data.totalQuestions, questionCount);
  assert.equal(data.questions.length, 20);
  for (let index = 0; index < data.questions.length; index++) {
    const ordinal = 1 + Math.round(index * (questionCount - 1) / 19);
    assert.equal(data.questions[index].ordinal, ordinal);
    assert.equal(data.questions[index].seq, ordinal * 2 - 1);
    assert.equal(data.questions[index].id, messageId(ordinal * 2 - 1));
  }
  timings.push({ operation: "direct-default-page", elapsedMs: Math.round(data.elapsedMs), responseBytes: data.page.responseBytes });
  observations.push({ operation: "page-contract", defaultMessages: data.page.count, maxMessages: data.ceiling.count,
    defaultResponseBytes: data.page.responseBytes, maxResponseBytes: data.ceiling.responseBytes,
    total: data.page.total, totalQuestions: data.totalQuestions, markers: data.questions.length,
    explicitOversizedMarkers: data.page.truncatedMessageIds.length });
  record("Production page IPC applies default and maximum page counts, byte budgets, cursor boundaries and twenty evenly distributed question ordinals.");
  return data.questions;
}

async function verifyFullText() {
  const measured = await renderer.evaluate(`(async()=>{
    const pieces=[];let offset=0,total=null,count=0,maxChunk=0;
    do{const page=await window.mingshen.getSessionMessageText({sessionId:${quote(heavySessionId)},messageId:${quote(oversizedId)},offset});
      if(page.offset!==offset||page.text.length>65536||page.totalCharacters<(total??0))throw new Error('Invalid text page');
      total=page.totalCharacters;maxChunk=Math.max(maxChunk,page.text.length);pieces.push(page.text);count++;
      if(count>100||page.nextOffset!==null&&page.nextOffset<=offset)throw new Error('Invalid text cursor');
      offset=page.nextOffset;
    }while(offset!==null);
    const expected=JSON.stringify([{type:'text',text:'Synthetic oversized editable message. '+'Long synthetic content '.repeat(145000)}]);
    return {equal:pieces.join('')===expected,total,count,maxChunk};
  })()`);
  assert.equal(measured.equal, true, "Read-only text chunks must reconstruct the original saved message exactly");
  assert.ok(measured.total > 2 * 1024 * 1024);
  assert.ok(measured.count > 1 && measured.maxChunk <= 65_536);
  observations.push({ operation: "oversized-original", characters: measured.total, chunks: measured.count, maxChunk: measured.maxChunk });
  record("The oversized message is explicitly marked, and bounded original-text IPC reconstructs its saved synthetic parts exactly.");
}

async function openHeavySession() {
  const workspaceKey = workspaces[0].replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const group = `[...document.querySelectorAll('.session-group[data-workspace-key]')].find(e=>e.dataset.workspaceKey===${quote(workspaceKey)})`;
  const header = `(${group})?.querySelector('.session-group__header')`;
  await until(`Boolean(${header})`);
  if (await renderer.evaluate(`${header}.getAttribute('aria-expanded')==='false'`)) await clickExpression(header);
  const row = `(${group})?.querySelector('[data-session-id="${heavySessionId}"] .session-row')`;
  await until(`Boolean(${row})`);
  const started = performance.now();
  await clickExpression(row);
  const request = await waitForRequest((item) => item.aroundMessageId === null && item.beforeSeq === null && item.afterSeq === null);
  await until(`Boolean(document.querySelector('.conversation [data-message-id="${messageId(messageCount)}"]'))`);
  const elapsedMs = performance.now() - started;
  assert.ok(elapsedMs < 30_000, "Opening the long session took at least thirty seconds");
  assert.ok(request.count <= 60 && request.responseBytes <= 2 * 1024 * 1024 + 128 * 1024);
  timings.push({ operation: "ui-open-long-session", elapsedMs: Math.round(elapsedMs),
    ipcElapsedMs: Math.round(request.elapsedMs), responseBytes: request.responseBytes });
  await snapshot("long-session-open");
  await capture("01-long-session-open");
  record("The long session opens through the real project sidebar, and the visible page stays bounded.");
  return { group, workspaceKey };
}

async function verifyUiPaging() {
  assert.equal(await renderer.evaluate(`[...document.querySelectorAll('.conversation-history-controls button')].some(e=>/查看更早的消息|查看较新的消息/.test(e.textContent))`), false);
  const scrollWheel = async (deltaY) => {
    const point = await renderer.evaluate(`(()=>{const e=document.querySelector('.conversation-scroll'),r=e.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})()`);
    await renderer.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: point.x, y: point.y, deltaX: 0, deltaY });
  };
  let seen = (await requests()).length;
  let started = performance.now();
  await renderer.evaluate(`(()=>{const sample=globalThis.__perfFrames={times:[],active:true};
    const frame=t=>{if(!sample.active)return;sample.times.push(t);requestAnimationFrame(frame)};requestAnimationFrame(frame);return true})()`);
  await main.evaluate('globalThis.__perfHoldBefore=true;globalThis.__perfBeforeHeld=false;true');
  await scrollWheel(-1000000);
  const holdDeadline = Date.now() + 30_000;
  while (!(await main.evaluate('Boolean(globalThis.__perfBeforeHeld)'))) {
    if (Date.now() >= holdDeadline) throw new Error('Timed out waiting for the earlier-page request');
    await sleep(80);
  }
  await sleep(200);
  const anchor = await renderer.evaluate(`(()=>{const s=document.querySelector('.conversation-scroll'),r=s.getBoundingClientRect();
    const e=[...s.querySelectorAll('[data-message-id]')].find(e=>{const b=e.getBoundingClientRect();return b.bottom>r.top&&b.top<r.bottom});
    const status=s.querySelector('.conversation-history-controls');return e?{id:e.dataset.messageId,top:e.getBoundingClientRect().top-r.top,
      scrollTop:s.scrollTop, viewportTop:r.top, statusHeight:status?.getBoundingClientRect().height??0}:null})()`);
  assert.ok(anchor, "A visible message must be available to test scroll anchoring");
  await main.evaluate('globalThis.__perfHoldBefore=false;globalThis.__perfReleaseBefore();true');
  const earlier = await waitForRequest((item) => item.beforeSeq !== null, 30_000, seen);
  await until(`!document.querySelector('.conversation-history-controls')`);
  await renderer.evaluate(`new Promise(resolve=>{let n=0;const frame=()=>++n>=12?resolve():requestAnimationFrame(frame);requestAnimationFrame(frame)})`);
  const after = await renderer.evaluate(`(()=>{const s=document.querySelector('.conversation-scroll'),r=s.getBoundingClientRect();const e=s.querySelector('[data-message-id="'+${quote(anchor.id)}+'"]');const status=s.querySelector('.conversation-history-controls');
    const ids=[...s.querySelectorAll('[data-message-id]')].map(e=>e.dataset.messageId);return {anchor:e?{id:e.dataset.messageId,top:e.getBoundingClientRect().top-r.top}:null,
      scrollTop:s.scrollTop,scrollHeight:s.scrollHeight,viewportTop:r.top,statusHeight:status?.getBoundingClientRect().height??0,first:ids[0],last:ids.at(-1)}})()`);
  const anchored = after.anchor;
  observations.push({ operation: "scroll-anchor", before:anchor, after });
  assert.notEqual(anchored, null, "The anchored message must remain mounted after prepending history");
  assert.ok(Math.abs(anchored.top-anchor.top)<=12, `Prepending history moved the viewport anchor by ${Math.round(anchored.top-anchor.top)}px`);
  await scrollWheel(-5000);
  await until(`Boolean(document.querySelector('.conversation [data-message-id="'+${quote(messageId(earlier.lastSeq))}+'"]'))`);
  let elapsedMs = performance.now() - started;
  assert.ok(elapsedMs < 30_000, "Loading an earlier page took at least thirty seconds");
  assert.equal(earlier.lastSeq, earlier.beforeSeq - 1);
  timings.push({ operation: "ui-scroll-earlier", elapsedMs: Math.round(elapsedMs), responseBytes: earlier.responseBytes });
  await snapshot("earlier-page");
  await capture("02-earlier-page");
  const marker = '.question-nav__marker';
  seen = (await requests()).length;
  await clickExpression(`document.querySelectorAll(${quote(marker)})[10]`);
  const around = await waitForRequest((item) => item.aroundMessageId !== null, 30_000, seen);
  await until(`Boolean(document.querySelector('.conversation [data-message-id="'+${quote(around.aroundMessageId)}+'"]'))`);
  seen = (await requests()).length;
  started = performance.now();
  await scrollWheel(1000000);
  const later = await waitForRequest((item) => item.afterSeq !== null, 30_000, seen);
  assert.equal(later.firstSeq, later.afterSeq + 1);
  elapsedMs = performance.now() - started;
  assert.ok(elapsedMs < 30_000, "Loading a later page took at least thirty seconds");
  timings.push({ operation: "ui-scroll-later", elapsedMs: Math.round(elapsedMs), responseBytes: later.responseBytes });
  await snapshot("later-page");
  const frameStats = await renderer.evaluate(`(()=>{const s=globalThis.__perfFrames;s.active=false;const gaps=s.times.slice(1).map((t,i)=>t-s.times[i]).sort((a,b)=>a-b);
    return {count:gaps.length,p95Ms:gaps.length?gaps[Math.floor((gaps.length-1)*.95)]:null,maxMs:gaps.at(-1)??null}})()`);
  observations.push({ operation: "scroll-animation-frames", ...frameStats,
    note: "Includes renderer time while IPC is pending; not a guarantee for other histories or hardware." });
  record("Real mouse-wheel scrolling requests adjacent, bounded pages in both directions without pagination buttons.");
}

async function verifyUiNavigation(questions) {
  for (const index of [0, 10, 19]) {
    const question = questions[index];
    const selector = `.question-nav__marker[aria-controls="message-${question.id}"]`;
    await until(`Boolean(document.querySelector(${quote(selector)}))`);
    const started = performance.now();
    const seen = (await requests()).length;
    await click(selector);
    const request = await waitForRequest((item) => item.aroundMessageId === question.id, 30_000, seen);
    await until(`Boolean(document.querySelector('.conversation [data-message-id="'+${quote(question.id)}+'"]'))`);
    await until(`(()=>{const scroll=document.querySelector('.conversation-scroll');
      const target=scroll?.querySelector('[data-message-id="'+${quote(question.id)}+'"]');
      if(!scroll||!target)return false;const top=target.getBoundingClientRect().top-scroll.getBoundingClientRect().top;
      return top>=-4&&top<=80})()`);
    const elapsedMs = performance.now() - started;
    assert.ok(elapsedMs < 30_000, "Jumping to a sampled question took at least thirty seconds");
    assert.ok(request.firstSeq <= question.seq && request.lastSeq >= question.seq);
    assert.ok(request.count <= 100 && request.responseBytes <= 2 * 1024 * 1024 + 128 * 1024);
    timings.push({ operation: `ui-question-marker-${index + 1}`, ordinal: question.ordinal,
      elapsedMs: Math.round(elapsedMs), responseBytes: request.responseBytes });
    const relativeTop = await renderer.evaluate(`(()=>{const scroll=document.querySelector('.conversation-scroll');
      return Math.round(scroll.querySelector('[data-message-id="'+${quote(question.id)}+'"]')
        .getBoundingClientRect().top-scroll.getBoundingClientRect().top)})()`);
    observations.push({ operation: `question-position-${index + 1}`, ordinal: question.ordinal, relativeTop });
    await snapshot(`question-marker-${index + 1}`);
  }
  await capture("03-navigation");
  record("Three evenly spaced markers navigate through real around-message IPC to the correct question in the long conversation.");
}

async function verifyUiOversized() {
  const article = `.conversation [data-message-id="${oversizedId}"]`;
  await until(`Boolean(document.querySelector(${quote(`${article} .large-message-source > summary`)}))`);
  const state = await renderer.evaluate(`(()=>{
    const article=document.querySelector(${quote(article)});
    const buttons=[...article.querySelectorAll('.message-actions button')];
    return {actions:buttons.length,allDisabled:buttons.every(button=>button.disabled),hasNotice:Boolean(article.querySelector('.conversation-history-note'))};
  })()`);
  assert.ok(state.actions >= 3 && state.allDisabled && state.hasNotice, "An oversized message must disclose the preview and disable destructive edit/retry actions");
  await click(`${article} .large-message-source > summary`);
  await until(`Boolean(document.querySelector(${quote(`${article} .large-message-source pre`)})?.textContent.length)`);
  await renderer.evaluate(`(()=>{globalThis.__perfOriginalFirstChunk=document.querySelector(${quote(`${article} .large-message-source pre`)}).textContent;return true})()`);
  await clickText(`${article} .large-message-source button`, "下一段");
  await until(`document.querySelector(${quote(`${article} .large-message-source pre`)})?.textContent!==globalThis.__perfOriginalFirstChunk`);
  const chunk = await renderer.evaluate(`(()=>{const text=document.querySelector(${quote(`${article} .large-message-source pre`)}).textContent;
    return {length:text.length,containsSyntheticData:text.includes('Long synthetic content')};})()`);
  assert.ok(chunk.length > 0 && chunk.length <= 65_536 && chunk.containsSyntheticData);
  await clickText(`${article} .large-message-source button`, "上一段");
  await until(`document.querySelector(${quote(`${article} .large-message-source pre`)})?.textContent===globalThis.__perfOriginalFirstChunk`);
  observations.push({ operation: "oversized-ui", disabledActions: state.actions, viewedChunkCharacters: chunk.length });
  record("The oversized user message discloses its limited preview, disables editing and retry, and pages the read-only original in both directions.");
}

async function verifyProjectRename(group) {
  const heading = await renderer.evaluate(`(()=>{const r=(${group}).querySelector('.session-group__heading').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...heading, button: "none", buttons: 0 });
  await clickExpression(`(${group})?.querySelector('[data-testid="project-rename"]')`);
  await fill('[data-testid="project-display-name"]', projectDisplayName);
  await click('[data-testid="project-rename-dialog"] button[type="submit"]');
  await until('!document.querySelector("[data-testid=project-rename-dialog]")');
  await until(`(${group})?.querySelector('.session-group__header')?.textContent.includes(${quote(projectDisplayName)})`);
  await until(`(()=>{const project=[...document.querySelectorAll('[data-testid="project-navigator"] [data-project-path]')]
    .find(e=>e.dataset.projectPath===${quote(workspaces[0])});return project?.getAttribute('aria-label')===${quote(projectDisplayName)}})()`);
  await click('button[data-view-mode="branch"]');
  await until(`(()=>{const groups=[...document.querySelectorAll('.session-group[data-workspace-key]')]
    .filter(e=>e.dataset.workspaceKey===${quote(workspaces[0].replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase())});
    return groups.length>0&&groups.every(e=>e.querySelector('.session-group__header')?.textContent.includes(${quote(projectDisplayName)}))})()`);
  await click('button[data-view-mode="project"]');
  await until(`(${group})?.querySelector('.session-group__header')?.textContent.includes(${quote(projectDisplayName)})`);
  const result = await renderer.evaluate(`(async()=>{
    const groups=await window.mingshen.listSessionGroups(),session=await window.mingshen.getSession(${quote(heavySessionId)});
    const selected=groups.find(item=>item.path===${quote(workspaces[0])});
    return {groups:groups.length,renamed:selected?.displayName===${quote(projectDisplayName)},workspaceUnchanged:session?.workspacePath===${quote(workspaces[0])}};
  })()`);
  assert.equal(result.groups, workspaces.length);
  assert.equal(result.renamed, true);
  assert.equal(result.workspaceUnchanged, true);
  assert.equal((await stat(workspaces[0])).isDirectory(), true);
  observations.push({ operation: "project-display-name", groupCount: result.groups, directoryExists: true, sessionPathPreserved: true });
  await capture("04-project-display-name");
  record("The project pencil saves a name shown in the project rail and branch groups while its directory and session association remain intact.");
}

async function verifyNameAfterRestart(workspaceKey) {
  const group = `[...document.querySelectorAll('.session-group[data-workspace-key]')].find(e=>e.dataset.workspaceKey===${quote(workspaceKey)})`;
  await until(`(${group})?.querySelector('.session-group__header')?.textContent.includes(${quote(projectDisplayName)})`);
  const persisted = await renderer.evaluate(`(async()=>{
    const groups=await window.mingshen.listSessionGroups(),session=await window.mingshen.getSession(${quote(heavySessionId)});
    return {renamed:groups.find(item=>item.path===${quote(workspaces[0])})?.displayName===${quote(projectDisplayName)},
      workspaceUnchanged:session?.workspacePath===${quote(workspaces[0])}};
  })()`);
  assert.deepEqual(persisted, { renamed: true, workspaceUnchanged: true });
  const heading = await renderer.evaluate(`(()=>{const r=(${group}).querySelector('.session-group__heading').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...heading, button: "none", buttons: 0 });
  await clickExpression(`(${group})?.querySelector('[data-testid="project-rename"]')`);
  await click('[data-testid="project-name-reset"]');
  await until('!document.querySelector("[data-testid=project-rename-dialog]")');
  const reset = await renderer.evaluate(`(async()=>{
    const groups=await window.mingshen.listSessionGroups(),session=await window.mingshen.getSession(${quote(heavySessionId)});
    return {cleared:groups.find(item=>item.path===${quote(workspaces[0])})?.displayName==null,
      workspaceUnchanged:session?.workspacePath===${quote(workspaces[0])}};
  })()`);
  assert.deepEqual(reset, { cleared: true, workspaceUnchanged: true });
  assert.equal((await stat(workspaces[0])).isDirectory(), true);
  record("After restarting the isolated application, the project name persists and the real reset button restores the directory-derived name.");
}

async function compareBaseline() {
  const result = await renderer.evaluate(`(async()=>{
    let started=performance.now();
    const page=await window.mingshen.getSessionMessagePage({sessionId:${quote(baselineSessionId)}});
    const pageElapsedMs=performance.now()-started;
    const pageBytes=new TextEncoder().encode(JSON.stringify(page)).length;
    started=performance.now();
    const legacy=await window.mingshen.getSessionMessages(${quote(baselineSessionId)});
    const legacyElapsedMs=performance.now()-started;
    return {pageElapsedMs,legacyElapsedMs,pageCount:page.messages.length,legacyCount:legacy.length,
      pageBytes,legacyBytes:new TextEncoder().encode(JSON.stringify(legacy)).length};
  })()`);
  assert.equal(result.pageCount, 60);
  assert.equal(result.legacyCount, 600);
  assert.ok(result.legacyBytes > result.pageBytes);
  timings.push({ operation: "same-database-smaller-session-baseline", pageElapsedMs: Math.round(result.pageElapsedMs),
    legacyElapsedMs: Math.round(result.legacyElapsedMs), pageBytes: result.pageBytes, legacyBytes: result.legacyBytes,
    pageMessages: result.pageCount, legacyMessages: result.legacyCount });
  record("A separate 600-message session in the same synthetic database measures page and legacy IPC response sizes and elapsed time without fully materializing the large session.");
}

async function saveResult(success, error) {
  await mkdir(evidence, { recursive: true });
  const content = {
    success, stage, mode: packagedExecutable ? "packaged" : "source", packagedVerified, keepFixture,
    fixture: { projects: workspaces.length, sessions: librarySessionCount + 1, requestedMessagePartsMiB: libraryTargetMiB,
      longSessionMessages: messageCount, baselineSessionMessages: 600, fillerMessages, totalMessages: fixtureMessages,
      messagePartsBytes: fixtureBytes },
    passes, timings, observations, screenshots, exceptions,
    workerDebuggers: workerDebuggers.map(({ failures, ...receipt }) => ({
      ...receipt, failures: failures.map(() => ({ kind: "worker-debugger" })),
    })),
    failure: error ? { stage, kind: error.name === "AssertionError" ? "assertion" : "runtime",
      assertion: error.name === "AssertionError" ? String(error.message).split(/\r?\n/, 1)[0].slice(0, 180) : null } : null,
    boundaries: [
      "The profile, project directories, credential and all session data are synthetic and isolated; no real user database or history is read.",
      "The base session was created through production IPC; the owned application was stopped before creating the synthetic SQLite fixture.",
      "The performance observations are measurements from this execution on this machine and are not a promise for other data or hardware.",
      "The legacy comparison uses a separate 600-message session in the same database to avoid copying the full large session into two Electron processes.",
      "The selected library size measures synthetic SQLite message parts, not a Zcode scan or end-to-end import; SQLite indexes, pages and journals consume additional disk space.",
      "Startup network guards apply to the verified main isolate and Chromium sessions; they are not an OS-wide or per-Worker network sandbox. Worker and native-child paths exercised here perform local computation and guarded filesystem operations.",
      "No end-to-end Zcode import, paid model, installation, other OS, or comprehensive accessibility and DPI matrix is exercised.",
      "The fixture fixes Chromium device scale to 1 for reproducible native-window performance measurements; it does not validate fractional Windows DPI.",
      "Screenshots require human review; automatic geometry and DOM counts do not prove visual quality.",
    ],
  };
  const serialized = JSON.stringify(content, null, 2);
  assert.ok(!serialized.includes(secret) && !serialized.includes(temporary) && !serialized.includes(projectDisplayName), "Evidence must not include fixture paths, names or credentials");
  await writeFile(join(evidence, success ? "result.json" : "failure.json"), serialized);
  return `.impeccable/review/${basename(evidence)}/${success ? "result.json" : "failure.json"}`;
}

try {
  await Promise.all([home, profile, evidence, ...workspaces].map((path) => mkdir(path, { recursive: true })));
  stage = "disk-capacity-check";
  const filesystem = await statfs(temporary);
  const availableBytes = Number(filesystem.bavail) * Number(filesystem.bsize);
  const requiredBytes = Math.max(libraryTargetBytes, 256 * 1024 * 1024) * 2 + 1024 * 1024 * 1024;
  assert.ok(Number.isSafeInteger(availableBytes) && availableBytes >= requiredBytes, "Insufficient temporary-volume capacity for the requested fixture");
  observations.push({ operation: "temporary-volume-capacity", availableBytes, requiredBytes });
  stage = "initial-isolated-application";
  await launch("first-run-before-fixture");
  const seedId = await renderer.evaluate(`(async()=>{
    for(const server of await window.mingshen.listMcpServers())if(server.enabled)await window.mingshen.setMcpServerEnabled(server.id,false);
    const provider=await window.mingshen.createProvider({name:'Synthetic provider',baseUrl:'http://127.0.0.1:1/v1',
      protocol:'openai_chat_completions',authMode:'bearer',apiKey:${quote(secret)},keyLabel:'Synthetic',neverReveal:true});
    const view=await window.mingshen.createModel({providerId:provider.id,modelId:'synthetic-performance',displayName:'Synthetic model',
      contextWindow:128000,maxOutputTokens:1024,inputModalities:['text'],outputModalities:['text'],toolCalls:false,
      parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    const model=view.models.find(item=>item.modelId==='synthetic-performance');
    if(!model)throw new Error('Fixture model unavailable');
    const session=await window.mingshen.createSession({title:'Synthetic seed',workspacePath:${quote(workspaces[0])},providerId:provider.id,
      modelId:model.id,reasoningLevel:null,permissionMode:'request_approval',executionMode:'host',agentMode:'code'});
    await window.mingshen.setProjectMemoryEnabled(session.id,false);
    await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:'simple',defaultLayout:'chat'});
    localStorage.setItem('mingshen.locale','zh-CN');localStorage.setItem('session-sidebar-view-mode','project');return session.id;
  })()`);
  await stop();
  stage = "synthetic-fixture";
  const seedStarted = performance.now();
  seedDatabase(seedId);
  timings.push({ operation: "fixture-creation", elapsedMs: Math.round(performance.now() - seedStarted) });
  observations.push({ operation: "fixture-database", fileBytes: (await stat(join(profile, "mingshen.db"))).size,
    messagePartsBytes: fixtureBytes, totalMessages: fixtureMessages, fillerMessages });
  record("The isolated synthetic SQLite library has twelve projects, a 20,000-message conversation, and the configured amount of ordinary text data.");

  stage = "cold-start";
  const coldStartupMs = await launch("cold-start-large-library-to-projects");
  assert.ok(coldStartupMs < 30_000, "Cold startup took at least thirty seconds");
  stage = "cold-start-responsiveness";
  await measureResponsiveness("cold-start");
  await installIpcProbe();
  stage = "open-long-session";
  const { group, workspaceKey } = await openHeavySession();
  stage = "long-session-responsiveness";
  await measureResponsiveness("long-session");
  stage = "ui-pagination";
  await verifyUiPaging();
  stage = "page-ipc-contract";
  const questions = await verifyPageContract();
  stage = "original-text-ipc";
  await verifyFullText();
  stage = "ui-question-navigation";
  await verifyUiNavigation(questions);
  stage = "ui-oversized-message";
  await verifyUiOversized();
  stage = "project-rename";
  await verifyProjectRename(group);
  assert.equal(await main.evaluate("globalThis.__perfLegacyHeavy"), 0, "The long conversation UI must not invoke legacy full-history IPC");
  assert.equal(await main.evaluate("globalThis.__perfBlockedNetwork"), 0, "Unexpected network access was blocked");
  stage = "legacy-comparison";
  await compareBaseline();
  stage = "restart-and-restore-project-name";
  await stop();
  await launch("restart-large-library-to-projects");
  await verifyNameAfterRestart(workspaceKey);
  assert.equal(await main.evaluate("globalThis.__perfBlockedNetwork"), 0);
  assert.deepEqual(exceptions, []);
  await stop();
  stage = "database-integrity";
  const db = new DatabaseSync(join(profile, "mingshen.db"), { readOnly: true });
  try {
    assert.equal(db.prepare("pragma integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
    assert.equal(db.prepare("select count(*) as n from messages where session_id=?").get(heavySessionId).n, messageCount);
  } finally { db.close(); }
  record("The owned Electron process exited and the isolated database retained every long-session message with valid integrity and foreign keys.");
  assert.equal(naturalExits, launches, "Every owned Electron launch must exit naturally");
  stage = "complete";
  complete = true;
} catch (error) {
  complete = false;
  failure = error;
  console.error(`FAIL during ${stage}`);
  console.error(error?.stack || String(error));
  process.exitCode = 1;
} finally {
  try { if (mainVerified) await main?.evaluate('globalThis.__perfHoldBefore=false;globalThis.__perfReleaseBefore?.();true'); } catch {}
  try { await stop(); }
  catch (error) { failure ??= error; complete = false; process.exitCode = 1; }
  try {
    await workers?.assertHealthy();
    assert.deepEqual(exceptions, [], "The isolated application reported late runtime or Worker errors");
    assert.equal(naturalExits, launches, "Every owned Electron launch must exit naturally");
  } catch (error) { failure ??= error; complete = false; process.exitCode = 1; }
  let cleanup = "retained";
  try {
    if (complete && process.exitCode !== 1 && !child && naturalExits === launches)
      cleanup = keepFixture ? "retained-requested" : await cleanupOwnedTemporary(temporary);
  }
  catch { cleanup = "retained"; }
  await writeFile(join(evidence, "cleanup.json"), JSON.stringify({ status: cleanup, keepFixture, electronStillRunning: Boolean(child) }, null, 2)).catch(() => undefined);
  const resultPath = await saveResult(complete && process.exitCode !== 1, failure).catch(() => {
    process.exitCode = 1;
    return "evidence unavailable";
  });
  console.log(`Evidence: ${resultPath}`);
}
