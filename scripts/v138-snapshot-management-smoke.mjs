import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { experimentalExecutable } from "./experimental-executable.mjs";

const input = process.env.MSH_SMOKE_PACKAGED_EXE;
assert.ok(!input || isAbsolute(input), "MSH_SMOKE_PACKAGED_EXE must be an absolute win-unpacked executable path");
const packaged = input ? resolve(input) : null;
const executable = packaged ?? experimentalExecutable();
const asar = packaged ? join(dirname(packaged), "resources", "app.asar") : null;
const requireBase = packaged
  ? "process.getBuiltinModule('path').join(process.resourcesPath,'app.asar','out','main','index.js')"
  : "process.cwd()+'/package.json'";
const expectedMain = packaged
  ? "path.join(process.resourcesPath,'app.asar','out','main','index.js')"
  : "path.join(process.cwd(),'out','main','index.js')";
const temporary = await mkdtemp(join(tmpdir(), "mingshen-v138-snapshot-management-"));
const home = join(temporary, "home");
const profile = join(temporary, "profile");
const programData = join(temporary, "program-data");
const workspace = join(temporary, "workspace");
const snapshotRoot = join(profile, "snapshots");
const evidence = resolve(".impeccable/review", `v138-snapshot-management-${Date.now()}`);
const quote = JSON.stringify;
const sleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));
const passes = [];
const screenshots = [];
const exceptions = [];
const launches = [];
const networkAudits = [];
let stage = "setup";
let child;
let childExit;
let main;
let renderer;
let rendererPort;
let owned = false;
let guardReady = false;
let verifiedGuards = 0;
let naturalExits = 0;
let fixture;
let beforeHashes;
let afterHashes;
let failure;
let shutdownFailure;
let seededSnapshots = 0;
let deletedSessions = 0;
let manuallyDeletedSnapshots = 0;

function pass(message) {
  passes.push(message);
  console.log(`PASS ${passes.length}: ${message}`);
}

async function hashFile(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function artifactHashes() {
  if (packaged) return { executable: await hashFile(executable), asar: await hashFile(asar) };
  const rendererAssets = resolve("apps/desktop/out/renderer/assets");
  const assets = (await readdir(rendererAssets)).filter((name) => /^index-.*\.(?:js|css)$/.test(name)).sort();
  assert.ok(assets.some((name) => name.endsWith(".js")) && assets.some((name) => name.endsWith(".css")), "Compiled renderer bundles are missing");
  const files = [executable, resolve("apps/desktop/out/main/index.js"), resolve("apps/desktop/out/preload/index.js"),
    resolve("apps/desktop/out/renderer/index.html"), ...assets.map((name) => join(rendererAssets, name))];
  return Object.fromEntries(await Promise.all(files.map(async (path) => [path, await hashFile(path)])));
}

async function freePort() {
  const server = createServer();
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}

async function targets(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(3000) });
  assert.equal(response.ok, true);
  return response.json();
}

async function connectTarget(target, label) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  let timer;
  try {
    await new Promise((done, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} inspector connection timed out`)), 5000);
      socket.addEventListener("open", done, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
  } catch (error) {
    try { socket.close(); } catch {}
    throw error;
  } finally {
    clearTimeout(timer);
  }
  const pending = new Map();
  const events = new Map();
  let sequence = 0;
  let collecting = false;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    for (const listener of events.get(message.method) ?? []) listener(message.params);
    if (collecting && ["Runtime.exceptionThrown", "Inspector.targetCrashed"].includes(message.method)) {
      exceptions.push({ label, method: message.method, text: message.params?.exceptionDetails?.text ?? "" });
    }
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new Error(`${label}: ${message.error.message}`));
    else waiter.resolve(message.result);
  });
  socket.addEventListener("close", () => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`${label} inspector closed`));
    }
    pending.clear();
    for (const listeners of events.values()) for (const listener of listeners) listener(null);
    events.clear();
  });
  const send = (method, params = {}, timeout = 15_000) => new Promise((done, reject) => {
    const id = ++sequence;
    const deadline = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${label}: ${method} timed out`));
    }, timeout);
    pending.set(id, { resolve: done, reject, timer: deadline });
    socket.send(quote({ id, method, params }));
  });
  const evaluate = async (expression, timeout = 15_000) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeout);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const waitEvent = (method, timeout = 15_000) => new Promise((done, reject) => {
    const listeners = events.get(method) ?? new Set();
    events.set(method, listeners);
    const deadline = setTimeout(() => {
      listeners.delete(listener);
      reject(new Error(`${label}: ${method} timed out`));
    }, timeout);
    const listener = (value) => {
      clearTimeout(deadline);
      listeners.delete(listener);
      if (value === null) reject(new Error(`${label} inspector closed before ${method}`));
      else done(value);
    };
    listeners.add(listener);
  });
  try { await send("Runtime.enable"); }
  catch (error) { socket.close(); throw error; }
  return { send, evaluate, waitEvent, capture: () => { collecting = true; }, close: () => socket.close() };
}

async function connectMain(port) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const target = (await targets(port)).find((item) => item.type === "node" && item.webSocketDebuggerUrl);
      if (target) return connectTarget(target, "main");
    } catch {}
    await sleep(100);
  }
  throw new Error("Main inspector did not appear");
}

async function installStartupGuard() {
  const paused = main.waitEvent("Debugger.paused");
  await main.send("Debugger.enable");
  await main.send("Runtime.runIfWaitingForDebugger");
  const event = await paused;
  assert.ok(event.callFrames?.length, "Expected a pause before the application's main entry");
  const pid = await main.send("Debugger.evaluateOnCallFrame", {
    callFrameId: event.callFrames[0].callFrameId, expression: "process.pid", returnByValue: true,
  });
  assert.ok(!pid.exceptionDetails, "Could not inspect the paused process identity");
  assert.equal(pid.result?.value, child.pid, "Paused inspector must belong to the spawned process before instrumentation");
  const result = await main.send("Debugger.evaluateOnCallFrame", {
    callFrameId: event.callFrames[0].callFrameId,
    returnByValue: true,
    expression: `(()=>{
      const builtin=process.getBuiltinModule.bind(process),path=builtin('path'),mod=builtin('module');
      const localRequire=mod.createRequire(${requireBase}),electron=localRequire('electron');
      const expected=${expectedMain}.replaceAll('\\\\','/').toLowerCase();
      const mainLoadedBefore=Object.keys(localRequire.cache).some(item=>item.replaceAll('\\\\','/').toLowerCase()===expected);
      if(mainLoadedBefore)throw new Error('Application main entry was loaded before guard installation');
      const guard={attempts:[],sessions:0,positive:{},mainLoadedBefore};globalThis.__snapshotSmokeGuard=guard;
      const deny=kind=>function(){guard.attempts.push(kind);throw new Error('Snapshot fixture blocked '+kind)};
      globalThis.fetch=()=>{guard.attempts.push('fetch');return Promise.reject(new Error('Snapshot fixture blocked fetch'))};
      for(const name of ['http','https']){const value=builtin(name);value.request=deny(name+'.request');value.get=deny(name+'.get')}
      const net=builtin('net');net.connect=deny('net.connect');net.createConnection=deny('net.createConnection');net.Socket.prototype.connect=deny('socket.connect');
      builtin('tls').connect=deny('tls.connect');
      const children=builtin('child_process');for(const name of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])children[name]=deny('child_process.'+name);
      builtin('worker_threads').Worker=class{constructor(){guard.attempts.push('worker_threads.Worker');throw new Error('Snapshot fixture blocked worker')}};
      if(electron.utilityProcess)electron.utilityProcess.fork=deny('utilityProcess.fork');
      for(const name of ['dns','dns/promises']){const value=builtin(name);for(const key of Object.keys(value))if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny(name+'.'+key)}
      mod.syncBuiltinESMExports();
      const sessions=new WeakSet(),patterns=['http://*/*','https://*/*','ws://*/*','wss://*/*'];
      function protect(value){
        if(sessions.has(value))return;
        const requests=value.webRequest,original=requests.onBeforeRequest.bind(requests);
        const install=function(filter,listener){
          if(typeof filter==='function'||filter===null){listener=filter;filter={urls:['<all_urls>']}}
          const urls=[...new Set([...(filter?.urls??['<all_urls>']),...patterns])];
          return original({urls},(details,callback)=>{
            if(/^(https?|wss?):/i.test(details.url)){guard.attempts.push('chromium');callback({cancel:true});return}
            if(typeof listener==='function')listener(details,callback);else callback({});
          });
        };
        requests.onBeforeRequest=install;
        if(requests.onBeforeRequest!==install)throw new Error('Cannot protect Chromium requests');
        requests.onBeforeRequest({urls:patterns},null);sessions.add(value);guard.sessions++;
      }
      electron.app.on('session-created',protect);
      if(electron.app.isReady())protect(electron.session.defaultSession);else electron.app.once('ready',()=>protect(electron.session.defaultSession));
      for(const [name,probe] of [
        ['http',()=>builtin('http').get('http://snapshot-fixture.invalid')],
        ['https',()=>builtin('https').request('https://snapshot-fixture.invalid')],
        ['socket',()=>new net.Socket().connect(1234,'203.0.113.1')],
        ['dns',()=>builtin('dns').lookup('snapshot-fixture.invalid',()=>{})],
        ['dnsPromises',()=>builtin('dns/promises').lookup('snapshot-fixture.invalid')],
        ['childProcess',()=>builtin('child_process').spawn('snapshot-fixture')],
        ['worker',()=>new (builtin('worker_threads').Worker)('')],
      ]){try{probe();guard.positive[name]=false}catch(error){guard.positive[name]=String(error.message).startsWith('Snapshot fixture blocked ')}}
      guard.positiveFetch=globalThis.fetch('https://snapshot-fixture.invalid').then(()=>false,error=>String(error.message)==='Snapshot fixture blocked fetch');
      guard.positiveCount=guard.attempts.length;
      return {pid:process.pid,mainLoadedBefore,positive:guard.positive};
    })()`,
  });
  assert.ok(!result.exceptionDetails, `Startup guard failed: ${JSON.stringify(result.exceptionDetails)}`);
  assert.equal(result.result.value.pid, child.pid, "Paused inspector must belong to the spawned process");
  assert.equal(result.result.value.mainLoadedBefore, false);
  assert.ok(Object.values(result.result.value.positive).every(Boolean), "Startup guard positive controls failed");
  const pause = { reason: event.reason, functionName: event.callFrames[0].functionName, url: event.callFrames[0].url ?? "", scriptId: event.callFrames[0].location.scriptId };
  await main.send("Debugger.resume");
  await main.send("Debugger.disable");
  assert.equal(await main.evaluate("globalThis.__snapshotSmokeGuard.positiveFetch"), true);
  guardReady = true;
  verifiedGuards++;
  return pause;
}

async function connectRenderer() {
  const deadline = Date.now() + 45_000;
  const challenge = randomUUID();
  while (Date.now() < deadline) {
    try {
      const marked = await main.evaluate(`(async()=>{
        const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
        const windows=electron.BrowserWindow.getAllWindows().filter(w=>{
          const url=w.webContents.getURL();return url.includes('/renderer/index.html')&&(new URL(url).searchParams.get('surface')??'main')==='main';
        });
        if(windows.length!==1)return false;
        await windows[0].webContents.executeJavaScript(${quote(`globalThis.__snapshotSmokeChallenge=${quote(challenge)}`)});return true;
      })()`);
      if (!marked) { await sleep(100); continue; }
      for (const target of await targets(rendererPort)) {
        if (target.type !== "page" || !target.webSocketDebuggerUrl || !/\/renderer\/index\.html(?:[?#]|$)/.test(target.url)) continue;
        const candidate = await connectTarget(target, "renderer");
        try {
          if (await candidate.evaluate(`globalThis.__snapshotSmokeChallenge===${quote(challenge)}`)) {
            await candidate.evaluate("delete globalThis.__snapshotSmokeChallenge;true");
            await candidate.send("Page.enable");
            candidate.capture();
            return candidate;
          }
        } catch {}
        candidate.close();
      }
    } catch {}
    await sleep(100);
  }
  throw new Error("Owned renderer did not appear");
}

async function until(client, expression, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try { if (await client.evaluate(expression, Math.min(5000, timeout))) return; }
    catch (error) { lastError = String(error); }
    await sleep(80);
  }
  throw new Error(`Timed out at ${stage}: ${expression}${lastError ? ` (${lastError})` : ""}`);
}

async function click(expression) {
  await until(renderer, `Boolean((${expression})?.getClientRects().length&&!(${expression}).disabled)`);
  const point = await renderer.evaluate(`(()=>{const element=${expression};element.scrollIntoView({block:'nearest',inline:'nearest'});const rect=element.getBoundingClientRect(),x=rect.left+rect.width/2,y=rect.top+rect.height/2,hit=document.elementFromPoint(x,y);return{x,y,reachable:Boolean(hit&&(hit===element||element.contains(hit)))}})()`);
  assert.equal(point.reachable, true, `Control is not pointer reachable: ${expression}`);
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none", buttons: 0 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", buttons: 0, clickCount: 1 });
}

async function clickText(selector, text) {
  await click(`[...document.querySelectorAll(${quote(selector)})].find(element=>element.getClientRects().length&&!element.disabled&&element.textContent.trim()===${quote(text)})`);
}

async function choose(expression, value) {
  await until(renderer, `Boolean((${expression})?.getClientRects().length&&!(${expression}).disabled)`);
  const options = await renderer.evaluate(`[...(${expression}).options].map(item=>item.value)`);
  assert.ok(options.includes(value), `Missing option ${value}`);
  if (await renderer.evaluate(`(${expression}).value===${quote(value)}`)) return;
  await renderer.evaluate(`(()=>{const select=${expression};select.value=${quote(value)};select.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  await until(renderer, `(${expression})?.value===${quote(value)}`);
}

async function inputText(expression, value) {
  await click(expression);
  await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await renderer.send("Input.insertText", { text: value });
  await until(renderer, `(${expression})?.value===${quote(value)}`);
}

async function capture(name) {
  await renderer.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
  const image = await renderer.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(join(evidence, `${name}.png`), Buffer.from(image.data, "base64"));
  screenshots.push(`${name}.png`);
}

async function completeFirstRun() {
  await until(renderer, 'Boolean(document.querySelector(".policy-consents, .app-shell, .setup-shell"))', 60_000);
  if (await renderer.evaluate('Boolean(document.querySelector(".policy-consents"))')) {
    await renderer.evaluate('Promise.resolve(window.mingshen.readPolicy("terms","zh-CN")).catch(()=>null)');
    await sleep(5200);
    await renderer.evaluate('document.querySelectorAll(".policy-consents input").forEach(input=>input.click());true');
    for (const text of ["同意并继续", "开始使用"]) await clickText(".policy-dialog button", text);
    await until(renderer, '!document.querySelector(".policy-dialog")');
  }
  await until(renderer, 'Boolean(document.querySelector(".app-shell, .setup-shell"))', 60_000);
}

async function launch() {
  owned = false;
  guardReady = false;
  const mainPort = await freePort();
  rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  const overrides = {
    HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"),
    ProgramData: programData, ALLUSERSPROFILE: programData, TEMP: join(temporary, "child-temp"), TMP: join(temporary, "child-temp"),
    CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"), WORKBUDDY_CONFIG_DIR: join(home, ".workbuddy"),
    ZCODE_HOME: join(home, ".zcode"), CODEX_PLUS_STATE_DIR: join(home, ".codex-plus"), DSH_HOME: join(home, ".dsh"),
    XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"), QODER_CONFIG_DIR: join(home, ".qoder"),
    MSH_EXPERIMENTAL: "1", MSH_USER_DATA_DIR: profile, MSH_DISABLE_AUTO_DEPENDENCIES: "1", MSH_NOTIFICATION_FIXTURE: "1",
  };
  await Promise.all([overrides.APPDATA, overrides.LOCALAPPDATA, overrides.ProgramData, overrides.TEMP].map((path) => mkdir(path, { recursive: true })));
  const env = { ...process.env };
  for (const [name, value] of Object.entries(overrides)) {
    for (const key of Object.keys(env)) if (key.toUpperCase() === name.toUpperCase()) delete env[key];
    env[name] = value;
  }
  for (const key of Object.keys(env)) if (["ELECTRON_RUN_AS_NODE", "ELECTRON_RENDERER_URL", "MSH_DEBUG_PORT", "ZCODE_DATA_BASE_DIR", "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "OPENCODE_DB", "QODER_PROJECTS_DIR", "QODERCN_CONFIG_DIR", "NODE_PATH", "NODE_OPTIONS"].includes(key.toUpperCase())) delete env[key];
  child = spawn(executable, [`--inspect-brk=${mainPort}`, ...(packaged ? [] : ["."]), `--remote-debugging-port=${rendererPort}`, `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`,
    "--host-resolver-rules=MAP * ~NOTFOUND", "--proxy-server=http://127.0.0.1:1", "--proxy-bypass-list=<-loopback>", "--disable-background-networking", "--disable-component-update", "--disable-domain-reliability", "--disable-quic"],
  { cwd: packaged ? dirname(executable) : resolve("apps/desktop"), env, windowsHide: true, stdio: "ignore" });
  childExit = new Promise((done) => {
    child.once("error", (error) => done({ error: String(error) }));
    child.once("exit", (code, signal) => done({ code, signal }));
  });
  main = await connectMain(mainPort);
  const pause = await installStartupGuard();
  await until(main, `(()=>{
    const module=process.getBuiltinModule('module'),path=process.getBuiltinModule('path'),electron=module.createRequire(${requireBase})('electron');
    const appPath=electron.app.getAppPath(),localRequire=module.createRequire(path.join(appPath,'package.json'));
    const packageMain=path.resolve(appPath,localRequire('./package.json').main),norm=value=>path.resolve(value).replaceAll('\\\\','/').toLowerCase();
    return norm(electron.app.getPath('userData'))===norm(${quote(profile)})&&Object.keys(localRequire.cache).some(item=>norm(item)===norm(packageMain));
  })()`, 60_000);
  const identity = await main.evaluate(`(()=>{
    const module=process.getBuiltinModule('module'),path=process.getBuiltinModule('path'),electron=module.createRequire(${requireBase})('electron');
    const appPath=electron.app.getAppPath(),localRequire=module.createRequire(path.join(appPath,'package.json')),packageMain=path.resolve(appPath,localRequire('./package.json').main),norm=value=>path.resolve(value).replaceAll('\\\\','/').toLowerCase();
    return{pid:process.pid,userData:electron.app.getPath('userData'),executable:process.execPath,isPackaged:electron.app.isPackaged,appPath,resources:process.resourcesPath,packageMain,loadedMain:Object.keys(localRequire.cache).some(item=>norm(item)===norm(packageMain)),electron:process.versions.electron,node:process.versions.node};
  })()`);
  const norm = (path) => resolve(path).replaceAll("\\", "/").toLowerCase();
  assert.equal(identity.pid, child.pid);
  assert.equal(norm(identity.userData), norm(profile));
  assert.equal(norm(identity.executable), norm(executable));
  if (packaged) {
    assert.equal(identity.isPackaged, true);
    assert.equal(norm(identity.resources), norm(dirname(asar)));
    assert.equal(norm(identity.appPath), norm(asar));
    assert.equal(norm(identity.packageMain), norm(join(asar, "out", "main", "index.js")));
  } else {
    assert.equal(norm(identity.appPath), norm(resolve("apps/desktop")));
    assert.equal(norm(identity.packageMain), norm(resolve("apps/desktop/out/main/index.js")));
  }
  assert.equal(identity.loadedMain, true);
  launches.push({ ...identity, profileVerified: true, pause });
  main.capture();
  const chromium = await main.evaluate(`(async()=>{
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');await electron.app.whenReady();
    const guard=globalThis.__snapshotSmokeGuard,before=guard.attempts.filter(item=>item==='chromium').length;
    const outcomes=await Promise.allSettled([electron.session.defaultSession.fetch('https://snapshot-fixture.invalid/session'),electron.net.fetch('https://snapshot-fixture.invalid/net')]);
    return{sessions:guard.sessions,blocked:guard.attempts.filter(item=>item==='chromium').length-before,rejected:outcomes.map(item=>item.status==='rejected')};
  })()`);
  assert.ok(chromium.sessions > 0 && chromium.blocked === 2 && chromium.rejected.every(Boolean), "Chromium positive controls failed");
  renderer = await connectRenderer();
  owned = true;
  assert.equal(await renderer.evaluate("window.mingshen.getAppInfo().then(info=>info.version)"), "1.3.81");
  await renderer.send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  await completeFirstRun();
  networkAudits.push({ pid: child.pid, chromiumPositiveControls: chromium });
}

async function stop() {
  if (!child) return;
  let auditFailure;
  if (main && guardReady) {
    const audit = await main.evaluate(`(()=>{const guard=globalThis.__snapshotSmokeGuard;return{attempts:guard.attempts.slice(0,100),attemptCount:guard.attempts.length,positiveCount:guard.positiveCount,sessions:guard.sessions}})()`, 5000).catch((error) => ({ error: String(error) }));
    const current = networkAudits.findLast((item) => item.pid === child.pid);
    if (current) current.final = audit;
    if (audit.error) auditFailure = new Error(`Network audit unavailable before shutdown: ${audit.error}`);
  }
  // Node may wait for inspector clients to disconnect before completing app.quit().
  main?.close();
  main = undefined;
  if (owned && child.exitCode === null) await renderer.evaluate('setTimeout(()=>void window.mingshen.desktopAction("quit"),50);true');
  renderer?.close();
  renderer = undefined;
  const ended = await Promise.race([childExit, sleep(10_000).then(() => null)]);
  if (!ended && child.exitCode === null) {
    child.kill();
    await Promise.race([childExit, sleep(5000)]);
    throw new Error("Owned Electron required forced termination");
  }
  assert.equal(ended?.code, 0, "Owned Electron must exit naturally");
  naturalExits++;
  child = undefined;
  owned = false;
  guardReady = false;
  if (auditFailure) throw auditFailure;
}

async function openSettings(section) {
  if (!await renderer.evaluate('Boolean(document.querySelector(".settings-workspace"))')) {
    await click('document.querySelector(\'.app-topbar button[aria-label="打开设置"],.app-topbar button[aria-label="Open settings"]\')');
  }
  await clickText(".settings-nav__item", section);
}

async function setLocale(locale) {
  await openSettings(locale === "en" ? "外观与语言" : "Appearance and language");
  await clickText(".segmented-control button", locale === "en" ? "English" : "Simplified Chinese");
  await until(renderer, `document.documentElement.lang===${quote(locale)}`);
}

async function reloadRenderer() {
  const previous = await renderer.evaluate("performance.timeOrigin");
  await renderer.send("Page.reload").catch(() => undefined);
  renderer.close();
  await until(main, `(async()=>{
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const windows=electron.BrowserWindow.getAllWindows().filter(w=>{const url=w.webContents.getURL();return url.includes('/renderer/index.html')&&(new URL(url).searchParams.get('surface')??'main')==='main'});
    if(windows.length!==1||windows[0].webContents.isLoading())return false;
    return windows[0].webContents.executeJavaScript(${quote(`performance.timeOrigin!==${quote(previous)}&&document.readyState==='complete'`)});
  })()`, 60_000);
  renderer = await connectRenderer();
  await until(renderer, 'Boolean(document.querySelector(".app-shell"))', 60_000);
}

async function seedSnapshot(id, sessionId, runId) {
  const root = join(snapshotRoot, id);
  const bytes = Buffer.from(`Snapshot fixture ${runId}\n`);
  await mkdir(join(root, "files"), { recursive: true });
  await writeFile(join(root, "files", "fixture.txt"), bytes);
  await writeFile(join(root, "manifest.json"), JSON.stringify({
    id, sessionId, runId, workspacePath: workspace, files: ["fixture.txt"], fileCount: 1,
    totalBytes: bytes.length, createdAt: new Date().toISOString(), kind: "full",
  }, null, 2));
  seededSnapshots++;
}

async function listSnapshots() {
  return renderer.evaluate(`window.mingshen.listWorkspaceSnapshots(${quote(workspace)})`);
}

async function selectFixtureSession() {
  const row = `document.querySelector(${quote(`.managed-session-row[data-session-id="${fixture.sessionA}"] input`)})`;
  await click(row);
  await until(renderer, `(${row})?.checked===true`);
  await click('document.querySelector(\'.session-management [data-session-action="delete"]\')');
  await until(renderer, 'Boolean(document.querySelector(".mingshen-dialog[role=alertdialog]"))');
}

const retentionMode = 'document.querySelector(\'.snapshot-settings select[aria-label="快照保留方式"],.snapshot-settings select[aria-label="Snapshot retention"]\')';
const retentionDays = 'document.querySelector(\'.snapshot-settings input[aria-label="快照保留天数"],.snapshot-settings input[aria-label="Snapshot retention days"]\')';
const workspaceSelect = 'document.querySelector(\'.snapshot-settings select[aria-label="快照工作目录"],.snapshot-settings select[aria-label="Snapshot workspace"]\')';

async function openSnapshots() {
  const english = await renderer.evaluate('document.documentElement.lang==="en"');
  await openSettings(english ? "Snapshots and traces" : "快照与轨迹");
  await until(renderer, `Boolean((${workspaceSelect})?.options.length)`);
  await choose(workspaceSelect, workspace);
  await until(renderer, 'Boolean(document.querySelector(".snapshot-settings .runtime-history-row"))');
}

try {
  await Promise.all([home, profile, programData, workspace, evidence].map((path) => mkdir(path, { recursive: true })));
  await mkdir(join(programData, "MingshenHarness"), { recursive: true });
  await writeFile(join(programData, "MingshenHarness", "managed-policy.json"), JSON.stringify({ version: 1, capabilities: { "network.request": "deny", "provider.request": "deny" } }));
  await writeFile(join(workspace, "fixture.txt"), "Original isolated workspace file\n");
  if (packaged) {
    assert.equal(basename(executable).toLowerCase(), "mingshenharness.exe", "Use win-unpacked application, not the installer");
    assert.ok((await stat(executable)).isFile() && (await stat(asar)).isFile());
  }
  beforeHashes = await artifactHashes();

  stage = "create-isolated-fixtures";
  await launch();
  fixture = await renderer.evaluate(`(async()=>{
    const provider=await window.mingshen.createProvider({name:'Snapshot fixture provider',baseUrl:'https://snapshot-fixture.invalid/v1',protocol:'openai_chat_completions',authMode:'bearer',apiKey:'fixture-only',keyLabel:'Fixture',neverReveal:true});
    const configured=await window.mingshen.createModel({providerId:provider.id,modelId:'snapshot-fixture',displayName:'Snapshot fixture',contextWindow:100000,maxOutputTokens:4096,inputModalities:['text'],outputModalities:['text'],toolCalls:true,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    const model=configured.models.find(item=>item.modelId==='snapshot-fixture');if(!model)throw new Error('Fixture model unavailable');
    const create=title=>window.mingshen.createSession({title,workspacePath:${quote(workspace)},providerId:provider.id,modelId:model.id,reasoningLevel:null,permissionMode:'request_approval',executionMode:'host',agentMode:'code'});
    const first=await create('Snapshot fixture A'),second=await create('Snapshot fixture B');
    await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:'simple',defaultLayout:'chat'});
    return{sessionA:first.id,sessionB:second.id};
  })()`);
  fixture.snapshotA = randomUUID();
  fixture.snapshotB = randomUUID();
  fixture.snapshotDelete = randomUUID();
  await seedSnapshot(fixture.snapshotA, fixture.sessionA, "alpha111-one");
  await seedSnapshot(fixture.snapshotB, fixture.sessionB, "beta2222-two");
  await seedSnapshot(fixture.snapshotDelete, fixture.sessionB, "delete33-three");
  const listed = await listSnapshots();
  assert.deepEqual(new Set(listed.map((item) => item.id)), new Set([fixture.snapshotA, fixture.snapshotB, fixture.snapshotDelete]));
  assert.deepEqual(new Set(listed.map((item) => item.sessionId)), new Set([fixture.sessionA, fixture.sessionB]));
  assert.deepEqual(await renderer.evaluate("window.mingshen.listSnapshotWorkspaces()"), [{ workspacePath: workspace, snapshotCount: 3 }]);
  await reloadRenderer();

  stage = "batch-delete-cancel-chinese";
  await openSettings("会话与数据");
  await selectFixtureSession();
  assert.match(await renderer.evaluate('document.querySelector("#mingshen-dialog-description").textContent'), /工作区快照.*保留/);
  await capture("session-delete-confirm-zh");
  await clickText(".mingshen-dialog__actions button", "取消");
  await until(renderer, '!document.querySelector(".mingshen-dialog")');
  assert.ok(await renderer.evaluate(`window.mingshen.getSession(${quote(fixture.sessionA)})`));
  assert.equal((await listSnapshots()).length, 3);
  pass("Chinese batch-delete confirmation states that workspace snapshots remain; cancellation retains the isolated session and snapshots");

  stage = "batch-delete-confirm-english";
  await setLocale("en");
  await openSettings("Sessions and data");
  await selectFixtureSession();
  assert.match(await renderer.evaluate('document.querySelector("#mingshen-dialog-description").textContent'), /Workspace snapshots and project files will be kept\./);
  await capture("session-delete-confirm-en");
  await clickText(".mingshen-dialog__actions button", "Delete permanently");
  await until(renderer, `window.mingshen.getSession(${quote(fixture.sessionA)}).then(value=>value===null)`);
  deletedSessions++;
  assert.ok(await renderer.evaluate(`window.mingshen.getSession(${quote(fixture.sessionB)})`));
  assert.deepEqual(new Set((await listSnapshots()).map((item) => item.id)), new Set([fixture.snapshotA, fixture.snapshotB, fixture.snapshotDelete]));
  await access(join(snapshotRoot, fixture.snapshotA, "manifest.json"));
  assert.equal(await readFile(join(workspace, "fixture.txt"), "utf8"), "Original isolated workspace file\n");
  pass("English batch-delete confirmation states snapshot retention; deleting the isolated session leaves all snapshots and workspace files intact");

  stage = "snapshot-list-and-days";
  await setLocale("zh-CN");
  await openSnapshots();
  await until(renderer, 'document.querySelectorAll(".snapshot-settings .runtime-history-row").length===3');
  const visible = await renderer.evaluate('document.querySelector(".snapshot-settings .runtime-history-list").innerText');
  for (const marker of ["alpha111", "beta2222", "delete33"]) assert.ok(visible.includes(marker));
  assert.equal(await renderer.evaluate(`${retentionMode}.value`), "forever");
  await capture("snapshot-desktop-list");
  await choose(retentionMode, "days");
  await inputText(retentionDays, "40");
  await clickText(".snapshot-settings button", "保存保留设置");
  await until(renderer, 'Boolean(document.querySelector(".mingshen-dialog"))');
  await clickText(".mingshen-dialog__actions button", "保存保留设置");
  await until(renderer, 'window.mingshen.getSnapshotRetention().then(value=>value.retentionDays===40)');
  await capture("snapshot-days-saved");
  pass("Settings list all three snapshots by workspace across both sessions, including the deleted session, and saves 40-day retention");
  await stop();

  stage = "restart-days-and-delete";
  await launch();
  await openSnapshots();
  await until(renderer, `(${retentionMode})?.value==='days'&&(${retentionDays})?.value==='40'`);
  assert.equal((await renderer.evaluate("window.mingshen.getSnapshotRetention()")).retentionDays, 40);
  const targetRow = `[...document.querySelectorAll('.snapshot-settings .runtime-history-row')].find(row=>row.textContent.includes('delete33'))`;
  await click(`(${targetRow})?.querySelector('button[aria-label="删除快照"]')`);
  await until(renderer, 'Boolean(document.querySelector(".mingshen-dialog"))');
  await clickText(".mingshen-dialog__actions button", "删除快照");
  await until(renderer, `window.mingshen.listWorkspaceSnapshots(${quote(workspace)}).then(rows=>rows.length===2&&!rows.some(row=>row.id===${quote(fixture.snapshotDelete)}))`);
  manuallyDeletedSnapshots++;
  await assert.rejects(access(join(snapshotRoot, fixture.snapshotDelete, "manifest.json")), { code: "ENOENT" });
  await access(join(snapshotRoot, fixture.snapshotA, "manifest.json"));
  await access(join(snapshotRoot, fixture.snapshotB, "manifest.json"));
  assert.equal(await readFile(join(workspace, "fixture.txt"), "utf8"), "Original isolated workspace file\n");
  pass("Forty-day retention survives a natural restart; manually deleting one snapshot removes only that snapshot and leaves the workspace intact");

  stage = "narrow-viewport-and-forever";
  await renderer.send("Emulation.setDeviceMetricsOverride", { width: 800, height: 720, deviceScaleFactor: 1, mobile: false });
  await choose(retentionMode, "forever");
  await clickText(".snapshot-settings button", "保存保留设置");
  await until(renderer, 'window.mingshen.getSnapshotRetention().then(value=>value.retentionDays===null)');
  await click('document.querySelector(\'.snapshot-settings button[aria-label="刷新快照"]\')');
  await until(renderer, 'document.querySelectorAll(".snapshot-settings .runtime-history-row").length===2');
  await capture("snapshot-narrow-permanent");
  pass("At 800 x 720 the real settings controls save permanent retention and refresh the remaining snapshots");
  await stop();

  stage = "restart-permanent";
  await launch();
  await renderer.send("Emulation.setDeviceMetricsOverride", { width: 800, height: 720, deviceScaleFactor: 1, mobile: false });
  await openSnapshots();
  await until(renderer, `(${retentionMode})?.value==='forever'`);
  assert.equal((await renderer.evaluate("window.mingshen.getSnapshotRetention()")).retentionDays, null);
  assert.deepEqual(new Set((await listSnapshots()).map((item) => item.id)), new Set([fixture.snapshotA, fixture.snapshotB]));
  await capture("snapshot-narrow-restarted");
  pass("Permanent retention and both remaining snapshots survive another natural restart");
  assert.deepEqual(exceptions, []);
  await stop();
  assert.equal(naturalExits, 3);
  const db = new DatabaseSync(join(profile, "mingshen.db"), { readOnly: true });
  try {
    assert.equal(db.prepare("pragma integrity_check").get()?.integrity_check, "ok");
    assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
  } finally { db.close(); }
  afterHashes = await artifactHashes();
  assert.deepEqual(afterHashes, beforeHashes, "Tested executable or built application files changed during the smoke test");
} catch (error) {
  failure = { stage, message: String(error?.message ?? error), stack: String(error?.stack ?? "") };
  console.error(failure);
  if (owned && renderer) await capture("failure-ui").catch(() => undefined);
} finally {
  if (child) {
    try { await stop(); }
    catch (error) {
      shutdownFailure = { message: String(error?.message ?? error), stack: String(error?.stack ?? ""), pid: child?.pid ?? null, exitCode: child?.exitCode ?? null, signalCode: child?.signalCode ?? null };
      failure ??= { stage: "shutdown", message: String(error?.message ?? error) };
      renderer?.close(); main?.close();
      if (child?.exitCode === null) { child.kill(); await Promise.race([childExit, sleep(5000)]); }
    }
  }
  await mkdir(evidence, { recursive: true });
  const report = {
    success: !failure, stage, mode: packaged ? "packaged" : "compiled", executable, asar, beforeHashes, afterHashes, launches, naturalExits, passes, screenshots,
    exceptions, networkAudits, failure, shutdownFailure,
    fixture: { sessionCount: fixture?.sessionA && fixture?.sessionB ? 2 : 0, seededSnapshots, deletedSessions, manuallyDeletedSnapshots, temporaryDirectory: basename(temporary), retained: true },
    isolation: {
      profileVerified: launches.length > 0 && launches.every((item) => item.profileVerified), machinePolicy: "deny network.request and provider.request",
      verifiedGuards,
      guard: "When verified, installed before application main entry: global fetch, Node HTTP(S), sockets, DNS, workers, child processes, Electron utility processes, and Chromium HTTP(S)/WS sessions; proxy and resolver fail-closed.",
      limitation: "Instrumentation and positive controls are not a system firewall and do not prove interception of every possible native or OS network channel.",
    },
    scope: "Synthetic snapshot manifests and sessions in a new isolated profile; real settings UI and IPC, no live model or user data. Snapshot creation and restore are outside this smoke test.",
  };
  await writeFile(join(evidence, "result.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ success: !failure, passes: passes.length, naturalExits, evidence: join(evidence, "result.json") }));
  if (failure) process.exitCode = 1;
}
