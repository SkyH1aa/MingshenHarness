import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import sharp from "sharp";
import { removeOwnedSmokeDirectory } from "./cleanup-desktop-smoke.mjs";
import {
  acceptPolicies, assertFixtureAppPath, freePort, isolatedEnvironment, pointerClick, sleep, waitAnimationFrames, waitFor,
} from "./desktop-smoke-fixture.mjs";
import { experimentalExecutable } from "./experimental-executable.mjs";
import { captureRendererBuild, verifyRendererBuild } from "./renderer-build-observation.mjs";
import { startRendererScreencast } from "./renderer-screencast.mjs";
import { readStartupElectric, runHomeBrandControls } from "./startup-home-controls-supplement.mjs";

assert.equal(process.env.MSH_SMOKE_PACKAGED_EXE, undefined, "This smoke must not launch a packaged application");
const q = JSON.stringify;
const exec = promisify(execFile);
const temporary = await mkdtemp(join(tmpdir(), "mingshen-v1391-startup-home-"));
const profile = join(temporary, "profile");
const workspace = join(temporary, "workspace");
const evidence = resolve(".impeccable/review", `v1391-startup-home-${Date.now()}`);
const executable = experimentalExecutable();
const version = JSON.parse(await readFile(resolve("package.json"), "utf8")).version;
const requireBase = q(resolve("apps/desktop/package.json"));
const mainRendererUrl = pathToFileURL(resolve("apps/desktop/out/renderer/index.html")).href;
const errors = [];
const captures = [];
const recordings = [];
const activeRecordings = new Set();
const checks = [];
const verificationFailures = [];
const buildChecks = [];
const quitAttempts = [];
const retainFixture = process.argv.includes("--keep-fixture");
const quitMarker = `MSH_STARTUP_HOME_WILL_QUIT_${randomUUID()}_`;
const presentationFlags = [
  '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling', '--disable-features=CalculateNativeWinOcclusion',
];
let quitReceipt, resolveWillQuit, quitBuffer = "";
const willQuit = new Promise(done => { resolveWillQuit = done; });
let stage = "setup";
let child, exited, main, renderer, identity, startupIdentity, rendererNonce, initialBuild, outcome, failure;
let startupVerified = false, mainVerified = false, rendererVerified = false, mainPaused = false;
let pausedFrameId, complete = false, temporaryRemoved = false;

async function ownedListener(port) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const { stdout } = await exec("netstat.exe", ["-ano", "-p", "tcp"], {
      windowsHide: true, timeout: 10_000, maxBuffer: 8 * 1024 * 1024,
    });
    const owners = stdout.split(/\r?\n/).flatMap(line => {
      const fields = line.trim().split(/\s+/);
      return fields[0]?.toUpperCase() === "TCP" && fields[1]?.endsWith(`:${port}`)
        && fields[2]?.endsWith(":0") && /^\d+$/.test(fields.at(-1) || "") ? [Number(fields.at(-1))] : [];
    });
    if (owners.length) {
      assert.ok(owners.every(pid => pid === child.pid), "The debugger listener belongs to another process");
      return;
    }
    assert.equal(child.exitCode, null, "The source application exited before its debugger became ready");
    await sleep(100);
  }
  throw new Error(`Missing owned debugger listener: ${port}`);
}

async function connect(port, kind) {
  await ownedListener(port);
  let target;
  for (let attempt = 0; attempt < 450 && !target; attempt++) {
    const targets = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) })
      .then(response => response.json()).catch(() => []);
    target = targets.find(item => item.webSocketDebuggerUrl && (kind === "main" ? item.type === "node"
      : item.type === "page" && /\/renderer\/index\.html(?:[?#]|$)/.test(item.url)));
    if (!target) await sleep(100);
  }
  assert.ok(target, `Missing ${kind} debugger target`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map(), listeners = new Map();
  let sequence = 0;
  await new Promise((done, reject) => { socket.addEventListener("open", done, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  socket.addEventListener("message", event => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown")
      errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === "Inspector.targetCrashed") errors.push(`${kind} target crashed`);
    for (const listener of listeners.get(message.method) || []) listener(message.params);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id); clearTimeout(waiter.timer);
    message.error ? waiter.reject(new Error(message.error.message)) : waiter.done(message.result);
  });
  socket.addEventListener("close", () => {
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error(`${kind} inspector closed`)); }
    pending.clear();
  });
  const send = (method, params = {}) => new Promise((done, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${kind} timeout: ${method}`)); }, 60_000);
    pending.set(id, { done, reject, timer });
    socket.send(q({ id, method, params }));
  });
  return {
    send,
    onEvent(method, listener) {
      if (!listeners.has(method)) listeners.set(method, new Set());
      listeners.get(method).add(listener);
      return () => listeners.get(method)?.delete(listener);
    },
    async evaluate(expression) {
      const value = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (value.exceptionDetails) throw new Error(value.exceptionDetails.exception?.description || value.exceptionDetails.text);
      return value.result.value;
    },
    waitEvent(method) {
      return new Promise((done, reject) => {
        const listener = value => { clearTimeout(timer); listeners.get(method)?.delete(listener); done(value); };
        const timer = setTimeout(() => { listeners.get(method)?.delete(listener); reject(new Error(`Missing ${method}`)); }, 30_000);
        if (!listeners.has(method)) listeners.set(method, new Set());
        listeners.get(method).add(listener);
      });
    },
    close() { socket.close(); },
  };
}

const identityExpression = `(()=>{const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
  return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:app.getAppPath(),userData:app.getPath('userData')}})()`;
function assertIdentity(value, phase = "application") {
  assert.equal(value.pid, child.pid);
  assert.equal(resolve(value.executable).toLowerCase(), resolve(executable).toLowerCase());
  assert.equal(resolve(value.cwd).toLowerCase(), resolve("apps/desktop").toLowerCase());
  assertFixtureAppPath(value.appPath, executable, resolve("apps/desktop"), phase);
  assert.ok(value.argv.includes(`--mingshen-user-data=${profile}`));
  assert.ok(value.argv.includes(`--user-data-dir=${profile}`));
  assert.ok(resolve(value.userData).toLowerCase().startsWith(`${resolve(temporary)}${sep}`.toLowerCase()));
  if (phase === "application") assert.equal(resolve(value.userData).toLowerCase(), resolve(profile).toLowerCase());
}

async function bindRenderer() {
  assert.ok(mainVerified);
  rendererVerified = false;
  assertIdentity(await main.evaluate(identityExpression));
  rendererNonce = randomUUID();
  const source = `globalThis.__startupHomeNonce=${q(rendererNonce)};true`;
  await waitFor(main, `(async()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const windows=BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()&&!w.webContents.isLoading()&&w.webContents.getURL()===${q(mainRendererUrl)});
    if(windows.length!==1)return false;return windows[0].webContents.executeJavaScript(${q(source)})})()`);
  await waitFor(renderer, `globalThis.__startupHomeNonce===${q(rendererNonce)}`);
  rendererVerified = true;
}
async function verifyRenderer() {
  assert.ok(rendererVerified);
  assertIdentity(await main.evaluate(identityExpression));
  assert.equal(await renderer.evaluate(`globalThis.__startupHomeNonce===${q(rendererNonce)}`), true);
}
async function ownedPresentation(action) {
  assert.ok(mainVerified);
  assertIdentity(await main.evaluate(identityExpression));
  return main.evaluate(`(async()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const state=globalThis.__startupHomeFixture;const saved=state.presentation;
    const windows=BrowserWindow.getAllWindows().filter(window=>!window.isDestroyed()&&window.webContents.getURL()===${q(mainRendererUrl)});
    if(windows.length!==1)throw new Error('Owned presentation requires exactly one verified main renderer');
    const window=windows[0];if(saved&&saved.windowId!==window.id)throw new Error('Owned presentation window changed');
    if(${q(action)}==='isolate'){
      if(!await window.webContents.executeJavaScript(${q(`globalThis.__startupHomeNonce===${q(rendererNonce)}`)}))throw new Error('Owned presentation nonce changed');
      state.presentation??={windowId:window.id,originalAlwaysOnTop:window.isAlwaysOnTop(),actions:[]};
      window.setAlwaysOnTop(true,'floating');window.show();window.focus();
    }else if(${q(action)}==='minimize'){
      if(!saved)throw new Error('Owned presentation was not initialized');window.minimize();
    }else if(${q(action)}==='hide'){
      if(!saved)throw new Error('Owned presentation was not initialized');window.hide();
    }else if(${q(action)}==='observe'){
      if(!saved)throw new Error('Owned presentation was not initialized');
    }else if(${q(action)}==='show'){
      if(!saved)throw new Error('Owned presentation was not initialized');if(window.isMinimized())window.restore();if(!window.isVisible())window.show();if(!window.isFocused())window.focus();
    }else if(${q(action)}==='restore'){
      if(!saved)return null;window.setAlwaysOnTop(saved.originalAlwaysOnTop);
    }else throw new Error('Unknown owned presentation action');
    const prefs=window.webContents.getLastWebPreferences();
    const receipt={action:${q(action)},at:Date.now(),windowId:window.id,alwaysOnTop:window.isAlwaysOnTop(),minimized:window.isMinimized(),visible:window.isVisible(),
      focused:window.isFocused(),rendererFocused:window.webContents.isFocused(),configuredBackgroundThrottling:prefs.backgroundThrottling??null};
    state.presentation.actions.push(receipt);return{...receipt,originalAlwaysOnTop:state.presentation.originalAlwaysOnTop};})()`);
}
async function capture(name, clip) {
  await verifyRenderer();
  const nativePresentation = await ownedPresentation("show");
  if (!await renderer.evaluate('document.visibilityState==="visible"&&document.hasFocus()'))
    await renderer.send("Page.bringToFront");
  try { await waitFor(renderer, 'document.visibilityState==="visible"'); }
  catch (error) {
    const currentNative = await ownedPresentation('observe').catch(value => ({ error: String(value) }));
    const rendererState = await renderer.send('Runtime.evaluate', { expression: '({visibility:document.visibilityState,hidden:document.hidden,focused:document.hasFocus(),readyState:document.readyState,url:location.href})', returnByValue: true, timeout: 2_000 }).catch(value => ({ error: String(value) }));
    verificationFailures.push({ phase: 'capture visibility', name, nativePresentation, currentNative, rendererState });
    throw error;
  }
  await waitAnimationFrames(renderer, "startup/home native screenshot settle");
  const viewport = await renderer.evaluate("({width:innerWidth,height:innerHeight,devicePixelRatio})");
  const crop = clip || { x: 0, y: 0, width: viewport.width, height: viewport.height };
  assert.ok(crop.x >= 0 && crop.y >= 0 && crop.width > 0 && crop.height > 0
    && crop.x + crop.width <= viewport.width && crop.y + crop.height <= viewport.height, "The screenshot clip must fit the actual native viewport");
  const image = await renderer.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false,
    clip: { ...crop, scale: 1 / viewport.devicePixelRatio } });
  const file = join(evidence, `${name}.png`), bytes = Buffer.from(image.data, "base64");
  const pixels = await sharp(bytes).metadata();
  assert.equal(pixels.width, crop.width, "Screenshot pixels must match CSS-pixel mask coordinates without overriding native DPR");
  assert.equal(pixels.height, crop.height);
  await writeFile(file, bytes);
  captures.push({ file, bytes: bytes.length, viewport, clip: crop, nativePresentation, sha256: createHash("sha256").update(bytes).digest("hex") });
  return bytes;
}
async function verifyNativeViewport() {
  await verifyRenderer();
  await renderer.send("Emulation.clearDeviceMetricsOverride");
  const native = await main.evaluate(`(async()=>{
    if(process.pid!==${child.pid})throw new Error('Native viewport PID changed');
    const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const windows=BrowserWindow.getAllWindows().filter(window=>!window.isDestroyed()&&window.webContents.getURL()===${q(mainRendererUrl)});
    if(windows.length!==1)throw new Error('Native viewport requires one exact owned renderer URL');
    const window=windows[0];if(!await window.webContents.executeJavaScript(${q(`globalThis.__startupHomeNonce===${q(rendererNonce)}`)}))throw new Error('Native viewport nonce changed');
    return{pid:process.pid,windowId:window.id,content:window.getContentBounds(),bounds:window.getBounds()};})()`);
  await waitFor(renderer, `innerWidth===${native.content.width}&&innerHeight===${native.content.height}`, 2_500);
  const viewport = await renderer.evaluate("({width:innerWidth,height:innerHeight,devicePixelRatio})");
  assert.equal(viewport.width, native.content.width);
  assert.equal(viewport.height, native.content.height);
  return { native, viewport, boundary: "The real BrowserWindow content dimensions and unmodified native DPR are retained. Screenshots alone convert the actual DPR to CSS-pixel coordinates; this is not Windows DPI-matrix coverage." };
}
async function reload() {
  const previousNonce = rendererNonce;
  rendererVerified = false;
  await renderer.send("Page.reload");
  await waitFor(renderer, `globalThis.__startupHomeNonce!==${q(previousNonce)}`);
  await bindRenderer();
}
async function key(key, code, virtualKey) {
  await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: virtualKey,
    ...(key === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {}) });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: virtualKey });
}
async function click(selector) { await verifyRenderer(); await pointerClick(renderer, `document.querySelector(${q(selector)})`); }
async function screenshotDifference(before, after) {
  const [first, second] = await Promise.all([sharp(before).ensureAlpha().raw().toBuffer({ resolveWithObject: true }), sharp(after).ensureAlpha().raw().toBuffer({ resolveWithObject: true })]);
  assert.deepEqual(first.info, second.info);
  let changed = 0, total = 0;
  for (let i = 0; i < first.data.length; i += 4) {
    const delta = Math.max(...[0, 1, 2].map(offset => Math.abs(first.data[i + offset] - second.data[i + offset])));
    if (delta > 5) changed++;
    total += delta;
  }
  return { width: first.info.width, height: first.info.height, changedPixels: changed, meanMaximumChannelDifference: total / (first.info.width * first.info.height) };
}
async function record(name) {
  const recording = await startRendererScreencast(renderer, { directory: evidence, name, isVerified: () => rendererVerified });
  activeRecordings.add(recording);
  return recording;
}
async function finishRecording(recording) {
  const receipt = await recording.stop();
  activeRecordings.delete(recording);
  recordings.push(receipt);
  return receipt;
}

async function configureStartup({ channel = "app:bootstrap", delayMs = 0, reject = false } = {}) {
  assert.ok(mainVerified);
  assertIdentity(await main.evaluate(identityExpression));
  return main.evaluate(`(()=>{const state=globalThis.__startupHomeFixture;if(!state)throw new Error('Missing owned fixture');
    state.plan={channel:${q(channel)},remaining:1,delayMs:${delayMs},reject:${reject}};return state.plan})()`);
}
async function waitForExit(timeout) {
  let timer;
  try {
    return await Promise.race([exited, new Promise(done => { timer = setTimeout(() => done(null), timeout); })]);
  } finally { clearTimeout(timer); }
}
async function settleQuit(timeout) {
  let timer;
  try {
    const signal = await Promise.race([
      exited.then(value => ({ outcome: value })),
      willQuit.then(value => ({ receipt: value })),
      new Promise(done => { timer = setTimeout(() => done(null), timeout); }),
    ]);
    if (signal?.receipt) {
      quitAttempts.push({ method: "observed-electron-will-quit-disconnect-inspectors", ...signal.receipt });
      renderer?.close(); main?.close();
      return waitForExit(10_000);
    }
    return signal?.outcome ?? null;
  } finally { clearTimeout(timer); }
}

const bootObserver = `(()=>{
  const entries=globalThis.__startupHomeStages=[];
  const observe=()=>{const root=document.querySelector('.app-loading');
    const value={at:performance.now(),loading:!!root,text:root?.textContent.trim()??'',
      progress:(root?.matches('[data-startup-loader]')?root:root?.querySelector('[data-startup-loader]'))?.dataset.startupProgress??null,
      steps:[...document.querySelectorAll('[data-startup-step]')].map(node=>({step:node.dataset.startupStep,state:node.dataset.stepState})),
      error:!!document.querySelector('.app-loading--error')};
    const previous=entries.at(-1);if(!previous||JSON.stringify({...previous,at:0})!==JSON.stringify({...value,at:0})){entries.push(value);if(entries.length>64)entries.shift()}};
  const install=()=>{observe();new MutationObserver(observe).observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['data-startup-progress','data-step-state']})};
  if(document.documentElement)install();else document.addEventListener('DOMContentLoaded',install,{once:true});
})()`;
const videoObserver = `(()=>{
  const entries=globalThis.__startupHomeVideoStages=[];
  const observe=()=>{const host=document.querySelector('.home-video-text[data-video-text]');
    const value={at:performance.now(),exists:!!host,state:host?.dataset.videoTextState,flow:host?.dataset.flowState,
      attempts:host?.dataset.videoTextAttempts,reason:host?.dataset.videoTextReason,video:!!host?.querySelector('video')};
    const previous=entries.at(-1);if(!previous||JSON.stringify({...previous,at:0})!==JSON.stringify({...value,at:0})){entries.push(value);if(entries.length>64)entries.shift()}};
  const install=()=>{observe();new MutationObserver(observe).observe(document.documentElement,{subtree:true,childList:true,
    attributes:true,attributeFilter:['data-video-text-state','data-flow-state','data-video-text-attempts','data-video-text-reason']})};
  if(document.documentElement)install();else document.addEventListener('DOMContentLoaded',install,{once:true});
})()`;

async function runStartupChecks() {
  for (const [step, channel] of [["workspace", "app:bootstrap"], ["chats", "session:page"], ["groups", "chat-groups:list"]]) {
    stage = `actual startup stage ${step} with one exact local IPC delay`;
    await configureStartup({ channel, delayMs: 2200 });
    await reload();
    const selector = `[data-startup-step="${step}"]`;
    await waitFor(renderer, `document.querySelector(${q(selector)})?.dataset.stepState==='active'`);
    if (step === "workspace") {
      const electric = { name: "startup-electric-natural-resource-and-frames",
        boundary: "Read-only canvas pixels during the existing real 2200ms startup IPC hold. Actual host power and motion gates are unchanged; a static fallback is not motion acceptance." };
      checks.push(electric);
      await waitFor(renderer, "(()=>{const i=document.querySelector('[data-startup-loader] [data-reactbits-electric-logo] img');return i?.complete&&i.naturalWidth>0})()", 1000);
      electric.before = await readStartupElectric(renderer);
      await sleep(160);
      electric.after = await readStartupElectric(renderer);
      assert.equal(electric.before.exists, true);
      assert.equal(electric.after.exists, true);
      assert.ok(electric.after.img?.complete && electric.after.img.naturalWidth > 0);
      electric.observedCanvasMotion = electric.before.state === "running" && electric.after.state === "running"
        && electric.after.draws > electric.before.draws && electric.after.canvas?.nonzeroAlpha > 0
        && Number.isInteger(electric.before.canvas?.hash) && Number.isInteger(electric.after.canvas?.hash)
        && electric.before.canvas?.hash !== electric.after.canvas?.hash;
      electric.observation = electric.observedCanvasMotion ? "Real finite arc canvas pixels changed under recorded actual host gates"
        : electric.after.state === "static" ? "Real image resource and actual-host static fallback observed; arc motion not certified"
          : "Real image and canvas state observed; this bounded sample does not certify arc motion";
    }
    const initial = await renderer.evaluate(`(()=>{const root=document.querySelector('[data-startup-loader]'),status=root?.querySelector('[role="status"]');
      return{progress:root?.dataset.startupProgress,role:status?.getAttribute('role'),live:status?.getAttribute('aria-live'),
        statuses:root?.querySelectorAll('[role="status"]').length,stepListHidden:root?.querySelector('[data-startup-step-list]')?.getAttribute('aria-hidden'),
        steps:[...document.querySelectorAll('[data-startup-step]')].map(node=>({step:node.dataset.startupStep,state:node.dataset.stepState})),
        percentText:root?.textContent.match(/[0-9]+%/g)??[],horizontalOverflow:document.documentElement.scrollWidth>innerWidth+1}})()`);
    assert.equal(initial.steps.length, 3);
    assert.equal(initial.role, "status");
    assert.equal(initial.live, "polite");
    assert.equal(initial.statuses, 1);
    assert.equal(initial.stepListHidden, "true");
    assert.deepEqual(initial.percentText, [], "Real concurrent work must not be represented as an invented completion percentage");
    assert.equal(initial.horizontalOverflow, false);
    const frames = await renderer.evaluate(`new Promise(done=>{const start=performance.now();let count=0;const sample=()=>{count++;
      if(performance.now()-start>=240)done({count,elapsed:performance.now()-start});else requestAnimationFrame(sample)};requestAnimationFrame(sample)})`);
    assert.ok(frames.count >= 2, "A delayed local operation must not freeze renderer painting");
    assert.equal(await renderer.evaluate(`document.querySelector(${q(selector)})?.dataset.stepState`), "active");
    await capture(`startup-${step}-real-ipc-held`);
    await waitFor(renderer, '!document.querySelector(".app-loading")');
    const observed = await renderer.evaluate("globalThis.__startupHomeStages");
    assert.ok(observed.some(entry => entry.steps?.some(item => item.step === step && item.state === "active")));
    const calls = await main.evaluate("globalThis.__startupHomeFixture.calls");
    const call = calls.findLast(value => value.channel === channel && value.fixture && value.delayMs === 2200);
    assert.ok(call?.endedAt && call.endedAt - call.startedAt >= 2100, "The real promise must not resolve before the held operation finishes");
    checks.push({ name: "real-startup-delayed-operation", step, channel, delayMs: 2200, initial, frames, observed, call });
    buildChecks.push(await verifyRendererBuild(renderer, initialBuild, { isVerified: () => rendererVerified, verify: verifyRenderer }));
  }
  stage = "real startup error and natural in-place recovery";
  const retryFixture = await renderer.evaluate(`(async()=>{
    const provider=await window.mingshen.createProvider({name:'Startup retry synthetic provider',baseUrl:'http://127.0.0.1:1/v1',protocol:'openai_responses',
      authMode:'bearer',apiKey:'startup-retry-synthetic-not-a-real-key',keyLabel:'Synthetic fixture',neverReveal:true});
    const model=await window.mingshen.createModel({providerId:provider.id,modelId:'startup-retry-only',displayName:'startup-retry-only',contextWindow:8192,maxOutputTokens:2048,
      inputModalities:['text'],toolCalls:true,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    return{providerId:provider.id,modelId:model.models.find(value=>value.modelId==='startup-retry-only').id,modelRequests:0};
  })()`);
  await configureStartup({ reject: true });
  await reload();
  await waitFor(renderer, 'Boolean(document.querySelector(".app-loading--error button"))');
  const failed = await renderer.evaluate(`({text:document.querySelector('.app-loading--error')?.textContent,
    loaderStillMounted:!!document.querySelector('[data-startup-loader]'),buttons:document.querySelectorAll('.app-loading--error button').length})`);
  assert.ok(failed.text.includes("STARTUP_HOME_EXPECTED_BOOTSTRAP_FAILURE"));
  assert.equal(failed.loaderStillMounted, false);
  assert.equal(failed.buttons, 1);
  await capture("startup-failed-real-bootstrap");
  const failedDocumentNonce = rendererNonce;
  const recovery = { name: "real-startup-error-recovery", failed, fixture: retryFixture, previousDocumentNonce: failedDocumentNonce };
  checks.push(recovery);
  recovery.before = await main.evaluate("({calls:globalThis.__startupHomeFixture.calls,navigation:globalThis.__startupHomeFixture.navigation})");
  await renderer.evaluate(`(()=>{const button=document.querySelector('.app-loading--error button');
    const events=globalThis.__startupHomeRetryEvents=[];
    for(const name of ['pointerdown','pointerup','click'])document.addEventListener(name,event=>{
      if(!button||!(event.target instanceof Element)||event.target.closest('button')!==button)return;
      events.push({type:event.type,trusted:event.isTrusted,prevented:event.defaultPrevented,at:performance.now(),
        x:event.clientX,y:event.clientY});if(events.length>12)events.shift();
    },{capture:true,passive:true});return true})()`);
  await click(".app-loading--error button");
  try {
    const baselines = Object.fromEntries(["app:bootstrap", "session:page", "chat-groups:list"].map(channel =>
      [channel, recovery.before.calls.filter(call => call.channel === channel).length]));
    await waitFor(main, `(()=>{const calls=globalThis.__startupHomeFixture.calls,baseline=${q(baselines)};
      return Object.entries(baseline).every(([channel,count])=>{const matching=calls.filter(call=>call.channel===channel);
        return matching.length>count&&matching.at(-1).endedAt&&!matching.at(-1).error&&!matching.at(-1).rejected})})()`);
    await waitFor(renderer, '!document.querySelector(".app-loading")&&Boolean(document.querySelector(".app-shell"))');
    await verifyRenderer();
    assert.equal(await renderer.evaluate("location.href"), mainRendererUrl);
    assert.equal(await renderer.evaluate(`globalThis.__startupHomeNonce===${q(failedDocumentNonce)}`), true, "Natural startup retry must preserve the renderer document");
    const events = await renderer.evaluate("globalThis.__startupHomeRetryEvents");
    assert.ok(events.some(event => event.type === "click" && event.trusted), "Startup recovery must follow the actual trusted button click");
    recovery.events = events;
    await capture("startup-natural-retry-workspace-restored");
    await click('.app-topbar button[aria-label="打开设置"],[data-orbit-action="settings"]');
    await waitFor(renderer, 'Boolean(document.querySelector(".settings-workspace[role=dialog]"))');
    await capture("startup-natural-retry-settings-restored");
    await key("Escape", "Escape", 27);
    await waitFor(renderer, '!document.querySelector(".settings-workspace")');
  } catch (error) {
    recovery.after = await main.evaluate("({calls:globalThis.__startupHomeFixture.calls,navigation:globalThis.__startupHomeFixture.navigation})");
    recovery.document = await renderer.evaluate(`location.href===${q(mainRendererUrl)}?{
      url:location.href,nonce:globalThis.__startupHomeNonce,events:globalThis.__startupHomeRetryEvents??[],
      errorText:document.querySelector('.app-loading--error')?.textContent,visibility:document.visibilityState,
      focused:document.hasFocus(),readyState:document.readyState}:null`).catch(cause => ({ error: String(cause) }));
    if (!await renderer.evaluate(`globalThis.__startupHomeNonce===${q(failedDocumentNonce)}`).catch(() => false)) await bindRenderer();
    await capture("startup-natural-retry-failed");
    throw error;
  }
  assert.equal(await renderer.evaluate('Boolean(document.querySelector(".app-loading--error"))'), false);
  recovery.after = await main.evaluate("({calls:globalThis.__startupHomeFixture.calls,navigation:globalThis.__startupHomeFixture.navigation})");
  recovery.result = "The actual retry button was trusted-pointer-clicked; all three real initialization IPC handlers retried successfully, error/loading unmounted, workspace/settings recovered, and source URL/document nonce remained unchanged.";
  checks.push({ name: "bootstrap-fixture-receipts", calls: await main.evaluate("globalThis.__startupHomeFixture.calls") });
}

async function sceneBudget(budget) {
  assertIdentity(await main.evaluate(identityExpression));
  return main.evaluate(`(()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const state=globalThis.__startupHomeFixture;state.power={revision:(state.power?.revision??1000000)+1,allowed:${budget !== "off"},backdropBudget:${q(budget)}};
    for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed()&&window.webContents.getURL()===${q(mainRendererUrl)})
      window.webContents.send('ui:scene-power-event',state.power);return state.power})()`);
}

async function runControlledStartupElectric() {
  stage = "real startup loader electric pixels under explicitly simulated nominal AC power";
  const receipt = { name: "startup-electric-controlled-nominal-ac", syntheticPower: true,
    boundary: "The same owned real loader is reloaded with the existing 2200ms app:bootstrap hold. Only the scene-power IPC fixture simulates full nominal AC; physical battery, media, canvas drawing, animation clocks and product gates remain unchanged. This is not actual-host power acceptance or a performance benchmark." };
  checks.push(receipt);
  receipt.nativeHost = await main.evaluate("globalThis.__startupHomeFixture.nativePower.read()");
  receipt.beforePower = await renderer.evaluate("window.mingshen.getScenePowerState()");
  assertIdentity(await main.evaluate(identityExpression));
  receipt.simulatedPower = await main.evaluate(`(()=>{
    if(process.pid!==${child.pid})throw new Error('Controlled startup power ownership changed');
    const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const state=globalThis.__startupHomeFixture;state.power={revision:(state.power?.revision??1000000)+1,allowed:true,backdropBudget:'full',powerSource:'ac'};
    for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed()&&window.webContents.getURL()===${q(mainRendererUrl)})
      window.webContents.send('ui:scene-power-event',state.power);return state.power})()`);
  await configureStartup({ channel: "app:bootstrap", delayMs: 2200 });
  receipt.fixtureCallStart = await main.evaluate("globalThis.__startupHomeFixture.calls.length");
  await reload();
  await waitFor(renderer, "document.querySelector('[data-startup-step=workspace]')?.dataset.stepState==='active'");
  await waitFor(renderer, "(()=>{const i=document.querySelector('[data-startup-loader] [data-reactbits-electric-logo] img');return i?.complete&&i.naturalWidth>0})()", 1000);
  receipt.samples = [await readStartupElectric(renderer)];
  await sleep(180);
  receipt.samples.push(await readStartupElectric(renderer));
  await sleep(180);
  receipt.samples.push(await readStartupElectric(renderer));
  assert.ok(receipt.samples.every(sample => sample.exists && sample.img?.complete && sample.img.naturalWidth > 0),
    "The controlled sample must observe the actual mounted loader and loaded local logo");
  receipt.allCanvasReadbacksValid = receipt.samples.every(sample => !sample.canvas?.error && Number.isInteger(sample.canvas?.hash));
  receipt.observedCanvasMotion = receipt.allCanvasReadbacksValid && receipt.samples.some((sample, index, values) => index > 0
    && sample.state === "running" && values[index - 1].state === "running"
    && sample.draws > values[index - 1].draws && sample.canvas?.nonzeroAlpha > 0
    && Number.isInteger(sample.canvas?.hash) && Number.isInteger(values[index - 1].canvas?.hash)
    && sample.canvas.hash !== values[index - 1].canvas.hash);
  receipt.observation = receipt.observedCanvasMotion ? "Actual nonempty arc canvas pixels changed under explicitly simulated nominal AC"
    : "Actual logo and gate state recorded; this bounded controlled observation does not certify arc motion";
  receipt.captureState = await renderer.evaluate("({loaderMounted:!!document.querySelector('[data-startup-loader]'),workspaceStep:document.querySelector('[data-startup-step=workspace]')?.dataset.stepState})");
  await capture(`startup-electric-controlled-nominal-ac-${receipt.captureState.workspaceStep === "active" ? "held" : "after-hold"}`);
  await waitFor(renderer, '!document.querySelector(".app-loading")');
  receipt.call = await main.evaluate(`globalThis.__startupHomeFixture.calls.slice(${receipt.fixtureCallStart}).findLast(value=>value.channel==='app:bootstrap'&&value.fixture&&value.delayMs===2200)`);
  assert.ok(receipt.call?.endedAt && receipt.call.endedAt - receipt.call.startedAt >= 2100,
    "The controlled observation must retain the actual held bootstrap promise receipt");
  buildChecks.push(await verifyRendererBuild(renderer, initialBuild, { isVerified: () => rendererVerified, verify: verifyRenderer }));
}

async function videoState() {
  return renderer.evaluate(`(()=>{const root=document.querySelector('.home-video-text[data-video-text]'),video=root?.querySelector('video.home-video-text__video');
    const rect=root?.getBoundingClientRect(),css=root&&getComputedStyle(root);
    return{exists:!!root,dataset:root?{...root.dataset}:null,opacity:css?.opacity,mask:css?.maskImage||css?.webkitMaskImage,blend:css?.mixBlendMode,
      text:document.querySelector('.workspace-home__title')?.textContent,actualTitle:document.querySelector('.workspace-home__title-gradient')?.textContent,
      titleColor:document.querySelector('.workspace-home__title-gradient')&&getComputedStyle(document.querySelector('.workspace-home__title-gradient')).color,
      rect:rect?{x:Math.floor(rect.left),y:Math.floor(rect.top),width:Math.ceil(rect.right)-Math.floor(rect.left),height:Math.ceil(rect.bottom)-Math.floor(rect.top)}:null,
      viewport:{width:innerWidth,height:innerHeight},video:video?{readyState:video.readyState,paused:video.paused,ended:video.ended,currentTime:video.currentTime,
        width:video.videoWidth,height:video.videoHeight,src:video.currentSrc,loop:video.loop,muted:video.muted}:null}})()`);
}

async function videoPreconditions() {
  return renderer.evaluate(`(async()=>{
    const media=Object.fromEntries(['prefers-reduced-motion: reduce','prefers-reduced-transparency: reduce','prefers-contrast: more','forced-colors: active','hover: none']
      .map(query=>[query,matchMedia('('+query+')').matches]));
    let battery=null;if(typeof navigator.getBattery==='function')battery=await Promise.race([
      navigator.getBattery().then(value=>({charging:value.charging,level:value.level})).catch(error=>({error:String(error)})),
      new Promise(done=>setTimeout(()=>done({timeout:true}),1000))]);
    return{media,battery,visibility:document.visibilityState,focused:document.hasFocus(),root:{...document.documentElement.dataset}};
  })()`);
}

function videoEnvironmentPermits(environment) {
  const mediaPermits = !Object.entries(environment.media).some(([name, value]) => name !== "hover: none" && value);
  const battery = environment.battery;
  const batteryPermits = battery === null || typeof battery?.charging === "boolean" && typeof battery?.level === "number"
    && (battery.charging || battery.level > 0.25);
  return mediaPermits && batteryPermits && environment.visibility === "visible"
    && environment.root.motion !== "off" && environment.root.pageVisible !== "false";
}

async function glyphMask() {
  return renderer.evaluate(`(async()=>{const root=document.querySelector('.home-video-text[data-video-text]');
    if(!root)throw new Error('Missing real VideoText mask');const rect=root.getBoundingClientRect(),css=getComputedStyle(root);
    let raw=(css.maskImage||css.webkitMaskImage).trim();if(!raw.startsWith('url('))throw new Error('VideoText has no actual SVG mask');
    raw=raw.slice(4,-1).trim();if((raw[0]==='"'&&raw.at(-1)==='"')||(raw[0]==="'"&&raw.at(-1)==="'"))raw=raw.slice(1,-1);
    if(!raw.startsWith('data:image/svg+xml,'))throw new Error('VideoText mask must be an owned local SVG data URL');
    const image=new Image();await new Promise((done,reject)=>{image.onload=done;image.onerror=()=>reject(new Error('Cannot decode real glyph mask'));image.src=raw});
    const x=Math.floor(rect.left),y=Math.floor(rect.top),width=Math.ceil(rect.right)-x,height=Math.ceil(rect.bottom)-y;
    const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
    const context=canvas.getContext('2d');if(!context)throw new Error('Missing diagnostic 2D context');
    context.drawImage(image,rect.left-x,rect.top-y,rect.width,rect.height);
    return{clip:{x,y,width,height},png:canvas.toDataURL('image/png'),maskBytes:raw.length,lines:root.dataset.videoTextLines};})()`);
}

async function glyphDifference(before, after, maskPng) {
  const decoded = await Promise.all([before, after, Buffer.from(maskPng.split(",")[1], "base64")].map(bytes => sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
  const [first, second, mask] = decoded;
  assert.deepEqual(first.info, second.info);
  assert.deepEqual(first.info, mask.info);
  let glyphPixels = 0, changedGlyphPixels = 0, outsidePixels = 0, changedOutsidePixels = 0;
  let glyphDifference = 0;
  for (let index = 0; index < first.data.length; index += 4) {
    const delta = Math.max(...[0, 1, 2].map(offset => Math.abs(first.data[index + offset] - second.data[index + offset])));
    if (mask.data[index + 3] >= 160) { glyphPixels++; glyphDifference += delta; if (delta > 4) changedGlyphPixels++; }
    else if (mask.data[index + 3] <= 16) { outsidePixels++; if (delta > 4) changedOutsidePixels++; }
  }
  assert.ok(glyphPixels > 20, "A real text-shaped mask must contain opaque glyph pixels");
  return { glyphPixels, changedGlyphPixels, outsidePixels, changedOutsidePixels, meanGlyphDifference: glyphDifference / glyphPixels };
}

async function selectSession(id) {
  const selector = `[data-session-id="${id}"] .session-row`;
  await waitFor(renderer, `Boolean(document.querySelector(${q(selector)}))`);
  await click(selector);
  await waitFor(renderer, `document.querySelector(${q(selector)})?.classList.contains('session-row--selected')`);
  await waitFor(renderer, 'Boolean(document.querySelector(".composer textarea"))');
}

async function runNativeVideoCheck(fixture) {
  stage = "simple title under actual host scene budget without fixture override";
  assert.equal(await main.evaluate("globalThis.__startupHomeFixture.power"), null, "Native power evidence must precede every synthetic budget override");
  await reload();
  await waitFor(renderer, 'document.documentElement.dataset.interfaceStyle==="simple"&&!document.querySelector(".app-loading")');
  await selectSession(fixture.known);
  await reload();
  await waitFor(renderer, 'Boolean(document.querySelector(".home-video-text[data-video-text]"))');
  const receipt = { name: "videotext-native-host-budget", powerSource: "actual ui:scene-power-get; no fixture override", modelRequests: 0 };
  checks.push(receipt);
  receipt.hostBefore = await renderer.evaluate("window.mingshen.getScenePowerState()");
  receipt.nativeBefore = await main.evaluate("globalThis.__startupHomeFixture.nativePower.read()");
  assert.equal(receipt.nativeBefore.ready, true, "The independent native power observer was not ready");
  const native = receipt.nativeBefore;
  if (typeof native.current?.battery === "boolean") {
    assert.equal(receipt.hostBefore.powerSource, native.current.battery ? "battery" : "ac",
      "The bridge power source must agree with the actual Windows source");
  }
  receipt.nativeEconomyEstablished = native.current?.battery === false
    && typeof native.latestSpeedLimit === "number" && Number.isFinite(native.latestSpeedLimit)
    && native.latestSpeedLimit >= 15 && native.latestSpeedLimit < 100
    && native.current.thermalError === undefined && !["serious", "critical"].includes(native.current.thermal);
  if (receipt.nativeEconomyEstablished) {
    assert.equal(receipt.hostBefore.backdropBudget, "economy", "Eligible actual Windows AC economy must not be skipped as a bridge-off fallback");
    assert.equal(receipt.hostBefore.allowed, false, "Actual AC economy permits the one-shot 2D title, not the 3D gate");
  }
  receipt.preconditions = await videoPreconditions();
  receipt.before = await videoState();
  const powerPermits = receipt.hostBefore.backdropBudget === "full"
    || receipt.hostBefore.backdropBudget === "economy" && receipt.hostBefore.powerSource === "ac";
  receipt.environmentPermits = videoEnvironmentPermits(receipt.preconditions);
  receipt.playbackPermitted = powerPermits && receipt.environmentPermits;
  if (!receipt.playbackPermitted) {
    await sleep(1200);
    receipt.observed = await videoState();
    receipt.trajectory = await renderer.evaluate("globalThis.__startupHomeVideoStages");
    receipt.hostAfter = await renderer.evaluate("window.mingshen.getScenePowerState()");
    receipt.nativeAfter = await main.evaluate("globalThis.__startupHomeFixture.nativePower.read()");
    receipt.result = "Actual host/media gates do not permit this one-shot video. This is static-fallback evidence, not verified AC economy playback.";
    assert.equal(receipt.observed.video, null);
    assert.equal(receipt.observed.dataset.videoTextAttempts, "0");
    assert.equal(receipt.trajectory.some(value => value.state === "playing" || Number(value.attempts) > 0), false);
    assert.ok(receipt.observed.actualTitle?.trim());
    await capture("simple-native-host-title-static-fallback");
    return;
  }
  const recording = await record("simple-native-host-chinese-videotext");
  await waitFor(renderer, "document.querySelector('.home-video-text[data-video-text]')?.dataset.videoTextState==='playing'", 20_000);
  receipt.playing = await videoState();
  assert.equal(receipt.playing.actualTitle, "从一句目标开始");
  assert.ok(receipt.playing.video && !receipt.playing.video.paused && receipt.playing.video.width > 0);
  const mask = await glyphMask();
  receipt.actualMask = { clip: mask.clip, maskBytes: mask.maskBytes, lines: mask.lines };
  const first = await capture("simple-native-host-videotext-glyph-a", mask.clip);
  await sleep(200);
  const second = await capture("simple-native-host-videotext-glyph-b", mask.clip);
  receipt.later = await videoState();
  assert.ok(receipt.later.video?.currentTime > receipt.playing.video.currentTime);
  receipt.pixels = await glyphDifference(first, second, mask.png);
  assert.ok(receipt.pixels.changedGlyphPixels > 3);
  await capture("simple-native-host-videotext-full");
  await waitFor(renderer, '!document.querySelector(".home-video-text video")', 10_000);
  receipt.settled = await videoState();
  assert.equal(receipt.settled.dataset.videoTextAttempts, "1");
  assert.equal(receipt.settled.dataset.videoTextReason, "completed", "A decoded native-budget video must finish, not merely time out or become interrupted");
  assert.ok(Number(receipt.settled.dataset.videoTextMeasurements) <= 12);
  receipt.hostAfter = await renderer.evaluate("window.mingshen.getScenePowerState()");
  receipt.nativeAfter = await main.evaluate("globalThis.__startupHomeFixture.nativePower.read()");
  receipt.trajectory = await renderer.evaluate("globalThis.__startupHomeVideoStages");
  receipt.recording = await finishRecording(recording);
  assert.equal(receipt.recording.success, true);
  receipt.result = "Actual host budget allowed one local masked title-video pass with decoded-frame and glyph-pixel changes; it settled after one attempt. No synthetic scene event was injected.";
}

async function runNativeOrbitTitleCheck(fixture) {
  stage = "orbit actual-host natural eleven-phrase title sample";
  assert.equal(await main.evaluate("globalThis.__startupHomeFixture.power"), null, "Native loop evidence must precede synthetic scene budgets");
  await renderer.evaluate(`(async()=>window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),
    interfaceStyle:'orbit',motion:'system',orbitStaticBackground:false}))()`);
  await reload();
  await waitFor(renderer, 'document.documentElement.dataset.interfaceStyle==="orbit"&&!document.querySelector(".app-loading")');
  await selectSession(fixture.known);
  await renderer.send("Page.bringToFront");
  const read = `(()=>{const title=document.querySelector('.workspace-home__title-gradient'),heading=title?.closest('h1'),flow=document.querySelector('.chat-view .orbit-flow');
    return{at:performance.now(),text:title?.textContent,title:heading?.getAttribute('title'),semantic:heading?.querySelector('.visually-hidden')?.textContent,
      size:heading?.querySelector('.workspace-home__title-size')?.textContent,copyIndex:Number(title?.dataset.titleCopyIndex||0),headingIndex:Number(heading?.dataset.heroCopyIndex||0),
      count:Number(heading?.dataset.heroCopyCount||0),phrases:[...heading?.querySelectorAll('.workspace-home__title-reserve>span')||[]].map(node=>node.textContent),
      phase:title?.dataset.titlePhase,cycles:Number(title?.dataset.titleCycles||0),effect:title?.dataset.titleEffect,effectStage:title?.dataset.titleEffectStage,
      effectCycles:Number(title?.dataset.titleEffectCycles||0),bag:Number(title?.dataset.titleEffectBag||0),position:Number(title?.dataset.titleEffectPosition||0),history:title?.dataset.titleEffectHistory?.split(',')||[],flow:flow?{...flow.dataset}:null,
      run:document.querySelector('.chat-view')?.dataset.runState,visibility:document.visibilityState,hidden:document.hidden,focused:document.hasFocus(),
      root:{...document.documentElement.dataset}}})()`;
  const receipt = { name: "orbit-native-idle-eleven-phrase-sample", powerSource: "actual ui:scene-power-get; no synthetic budget override",
    modelRequests: 0, scope: "Visible local title DOM only; no conversation state or token stream mutation" };
  const assertCompleteTitle = value => {
    assert.equal(value.count, 11, "The real home retains all eleven complete phrases");
    assert.equal(value.phrases.length, 11);
    assert.equal(new Set(value.phrases).size, 11);
    assert.equal(value.copyIndex, value.headingIndex);
    for (const text of [value.title, value.semantic, value.size]) assert.equal(text, value.phrases[value.copyIndex], "Accessible and visible sizing authorities follow the current phrase");
  };
  checks.push(receipt);
  receipt.hostBefore = await renderer.evaluate("window.mingshen.getScenePowerState()");
  receipt.nativeBefore = await main.evaluate("globalThis.__startupHomeFixture.nativePower.read()");
  receipt.preconditions = await videoPreconditions();
  receipt.before = await renderer.evaluate(read);
  assertCompleteTitle(receipt.before);
  assert.notEqual(receipt.before.title, "CTX known synthetic session", "A custom session name must not replace the localized home heading");
  const powerPermits = receipt.hostBefore.backdropBudget === "full"
    || receipt.hostBefore.backdropBudget === "economy" && receipt.hostBefore.powerSource === "ac";
  receipt.loopPermitted = powerPermits && videoEnvironmentPermits(receipt.preconditions);
  if (!receipt.loopPermitted) {
    await sleep(1200);
    receipt.fallback = await renderer.evaluate(read);
    assert.equal(receipt.fallback.effectStage, "settled");
    assertCompleteTitle(receipt.fallback);
    assert.equal(receipt.fallback.text, receipt.fallback.semantic);
    receipt.result = "Actual host/media gates blocked the idle loop; only full-text static fallback was verified.";
    await capture("orbit-native-title-static-fallback");
  } else {
    await renderer.evaluate(`(()=>{const first=document.querySelector('.workspace-home__title-gradient');
      const entries=globalThis.__startupHomeTitleStages=[];const observe=()=>{const title=document.querySelector('.workspace-home__title-gradient'),flow=document.querySelector('.chat-view .orbit-flow');
        const rect=title?.getBoundingClientRect();const value={at:performance.now(),text:title?.textContent,
        phase:title?.dataset.titlePhase,cycles:Number(title?.dataset.titleCycles||0),effect:title?.dataset.titleEffect,effectStage:title?.dataset.titleEffectStage,
        effectCycles:Number(title?.dataset.titleEffectCycles||0),bag:Number(title?.dataset.titleEffectBag||0),position:Number(title?.dataset.titleEffectPosition||0),history:title?.dataset.titleEffectHistory?.split(',')||[],sameElement:title===first,
        flow:flow?.dataset.flowState,power:flow?.dataset.flowPowerSource,run:document.querySelector('.chat-view')?.dataset.runState,
        visibility:document.visibilityState,draftEmpty:!document.querySelector('.composer textarea')?.value.trim(),
        rect:rect?{width:rect.width,height:rect.height}:null};
        const previous=entries.at(-1);if(!previous||JSON.stringify({...previous,at:0})!==JSON.stringify({...value,at:0})){entries.push(value);if(entries.length>256)entries.shift()}};
      observe();globalThis.__startupHomeTitleVisibility=observe;document.addEventListener('visibilitychange',observe);
      globalThis.__startupHomeTitleObserver=new MutationObserver(observe);
      globalThis.__startupHomeTitleObserver.observe(document.querySelector('.chat-view'),{subtree:true,childList:true,characterData:true,attributes:true,
        attributeFilter:['data-title-phase','data-title-cycles','data-title-effect','data-title-effect-stage','data-title-effect-cycles','data-title-effect-bag','data-title-effect-position','data-title-effect-history','data-flow-state','data-flow-power-source','data-run-state']});return true})()`);
    await waitFor(renderer, "document.querySelector('.workspace-home__title-gradient')?.dataset.titleEffectStage==='active'", 15_000);
    receipt.bagStart = await renderer.evaluate(read);
    const recording = await record("orbit-native-idle-two-phrase-sample");
    try {
      recording.mark("actual host idle loop begins");
      const copies = new Map();
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline && copies.size < 2) {
        const value = await renderer.evaluate(read);
        assertCompleteTitle(value);
        if (value.effectStage === "active" && ["typewriter", "stroke", "particle"].includes(value.effect) && !copies.has(value.copyIndex)) {
          copies.set(value.copyIndex, value);
          await capture(`orbit-native-title-phrase-${value.copyIndex}-${value.effect}`);
        }
        await sleep(150);
      }
      receipt.phraseSamples = [...copies.values()];
      assert.equal(copies.size, 2, "Two complete phrases must advance through the natural host-permitted lifecycle");
      receipt.sampleEnd = await renderer.evaluate(read);
      assert.ok(receipt.sampleEnd.history.every((value,index,values)=>index===0||value!==values[index-1]), "Completed effects must not repeat across bag boundaries");
      receipt.sampleBoundary = "This bounded native-host sample observes two phrases and the eleven-phrase DOM. Complete effect-bag permutations are separately component-tested, not inferred from this recording.";
      recording.mark("two distinct natural phrases observed");
      receipt.recording = await finishRecording(recording);
    } finally {
      if (!receipt.recording) receipt.recording = await finishRecording(recording);
      receipt.finalLoopState = await renderer.evaluate(read);
      receipt.trajectory = await renderer.evaluate("globalThis.__startupHomeTitleStages");
      await renderer.evaluate("globalThis.__startupHomeTitleObserver?.disconnect();document.removeEventListener('visibilitychange',globalThis.__startupHomeTitleVisibility);true");
    }
    assert.equal(receipt.recording.success, true, "The natural title-bag recording must contain real accepted renderer frames");
    await click(".composer textarea");
    await renderer.send("Input.insertText", { text: "标题暂停验收" });
    await waitFor(renderer, "document.querySelector('.workspace-home__title-gradient')?.dataset.titleEffectStage==='settled'");
    receipt.input = await renderer.evaluate(read);
    assertCompleteTitle(receipt.input);
    assert.equal(receipt.input.text, receipt.input.semantic);
    await sleep(1100);
    const heldInput = await renderer.evaluate(read);
    assert.equal(heldInput.effectStage, "settled", "A nonempty draft must keep the title static after the transient pointer/input pause expires");
    assert.equal(heldInput.copyIndex, receipt.input.copyIndex, "A nonempty draft must not advance the current phrase");
    await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
    await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
    await key("Backspace", "Backspace", 8);
    await waitFor(renderer, "document.querySelector('.composer textarea')?.value===''&&document.querySelector('.workspace-home__title-gradient')?.dataset.titleEffectStage==='active'", 15_000);
    receipt.resumed = await renderer.evaluate(read);
    await renderer.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await waitFor(renderer, "document.querySelector('.workspace-home__title-gradient')?.dataset.titleEffectStage==='settled'");
    receipt.reduced = await renderer.evaluate(read);
    assertCompleteTitle(receipt.reduced);
    assert.equal(receipt.reduced.text, receipt.reduced.semantic);
    await capture("orbit-native-title-reduced-motion");
    await renderer.send("Emulation.setEmulatedMedia", { features: [] });
    receipt.nativeVisibility = [];
    for (const action of ["minimize", "hide"]) {
      stage = `orbit actual owned-window ${action} and restore fallback`;
      await waitFor(renderer, "document.querySelector('.workspace-home__title-gradient')?.dataset.titleEffectStage==='active'", 15_000);
      await renderer.evaluate(`(()=>{const title=document.querySelector('.workspace-home__title-gradient');
        const state=globalThis.__startupHomeHiddenTitle={entries:[],total:0};const observe=()=>{
          const entry={at:performance.now(),text:title?.textContent,phase:title?.dataset.titlePhase,cycles:Number(title?.dataset.titleCycles||0),
            effect:title?.dataset.titleEffect,effectStage:title?.dataset.titleEffectStage,effectCycles:Number(title?.dataset.titleEffectCycles||0),
            visibility:document.visibilityState,hidden:document.hidden,flow:document.querySelector('.chat-view .orbit-flow')?.dataset.flowState};
          const previous=state.entries.at(-1);if(!previous||JSON.stringify({...previous,at:0})!==JSON.stringify({...entry,at:0})){
            state.total++;state.entries.push(entry);if(state.entries.length>96)state.entries.shift()}};
        observe();state.visibility=observe;document.addEventListener('visibilitychange',observe);state.observer=new MutationObserver(observe);
        state.observer.observe(title,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['data-title-phase','data-title-cycles','data-title-effect','data-title-effect-stage','data-title-effect-cycles']});
        return true})()`);
      const attempt = { action, before: await renderer.evaluate(read), failures: [] };
      receipt.nativeVisibility.push(attempt);
      const collect = async (key, operation) => {
        try { attempt[key] = await operation(); }
        catch (error) { attempt.failures.push({ step: key, error: String(error) }); }
      };
      try {
        attempt.native = await ownedPresentation(action);
        attempt.nativeConfirmation = [attempt.native];
        for (let poll = 0; attempt.nativeConfirmation.at(-1).visible && poll < 20; poll++) {
          await sleep(50);
          attempt.nativeConfirmation.push(await ownedPresentation("observe"));
        }
        assert.equal(attempt.nativeConfirmation.at(-1).visible, false, 'The actual native window must be hidden before the grace interval begins');
        await sleep(250);
        attempt.early = await renderer.evaluate(read);
        // No renderer polling/timer or media override during the native-hidden observation interval.
        await sleep(2250);
        attempt.hidden = await renderer.evaluate(read);
      } catch (error) {
        attempt.failures.push({ step: 'observation', error: String(error) });
      } finally {
        await collect('final', () => renderer.evaluate(read));
        await collect('activity', () => renderer.evaluate(`(()=>{const state=globalThis.__startupHomeHiddenTitle;state?.observer.disconnect();
          if(state)document.removeEventListener('visibilitychange',state.visibility);return state?{entries:state.entries,total:state.total,overflow:state.total>96}:null})()`));
        await collect('nativeFinal', () => ownedPresentation("observe"));
        await collect('restoredWindow', () => ownedPresentation("show"));
      }
      const titleKey = value => JSON.stringify([value?.text, value?.phase, value?.cycles, value?.effect, value?.effectStage, value?.effectCycles]);
      const early = attempt.early ?? attempt.before;
      const hidden = attempt.hidden ?? attempt.final ?? attempt.before;
      const entries = attempt.activity?.entries ?? [];
      let previous = entries.findLast(value => value.at <= early.at) ?? entries[0];
      const titleChanges = [];
      for (const entry of entries.filter(value => value.at > early.at)) {
        if (titleKey(entry) !== titleKey(previous)) titleChanges.push(entry);
        previous = entry;
      }
      attempt.titleChangesAfterGrace = titleChanges;
      attempt.observationMs = hidden.at - early.at;
      attempt.sustainedTitleActivity = titleChanges.length >= 2
        && titleChanges.at(-1).at - titleChanges[0].at >= 250;
      const nativeHidden = attempt.nativeFinal?.visible === false;
      const settled = hidden.effectStage === 'settled' && hidden.text === hidden.semantic;
      attempt.behavior = attempt.failures.length ? 'native-background-observation-incomplete' : !nativeHidden ? "native-window-not-hidden"
        : attempt.sustainedTitleActivity ? "native-hidden-ongoing-title-updates"
          : hidden.hidden && settled
            ? "native-hidden-renderer-settled"
            : titleChanges.length ? "native-hidden-isolated-title-transition" : "native-hidden-no-title-updates-observed";
      attempt.boundary = "Native window state, document visibility and bounded title DOM mutations are reported separately. No observed title mutation is not a measurement of GPU/paint or whole-renderer power use.";
      attempt.success = !attempt.failures.length && nativeHidden && !attempt.sustainedTitleActivity && (!titleChanges.length || settled);
      attempt.inconclusive = !attempt.failures.length && nativeHidden && !attempt.sustainedTitleActivity && !attempt.success;
      if (attempt.failures.length || !nativeHidden || attempt.sustainedTitleActivity) {
        verificationFailures.push(`Actual owned-window ${action}: ${attempt.behavior}`);
      }
      await waitFor(renderer, "!document.hidden&&document.querySelector('.workspace-home__title-gradient')?.dataset.titleEffectStage==='active'", 15_000);
      attempt.visibleAgain = await renderer.evaluate(read);
    }
    await renderer.evaluate(`(async()=>window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),orbitStaticBackground:true}))()`);
    await reload();
    await waitFor(renderer, "document.documentElement.dataset.orbitBackground==='static'&&document.querySelector('.workspace-home__title-gradient')?.dataset.titleEffectStage==='settled'");
    receipt.static = await renderer.evaluate(read);
    assertCompleteTitle(receipt.static);
    assert.equal(receipt.static.text, receipt.static.semantic);
    await sleep(1100);
    assert.equal((await renderer.evaluate(read)).effectStage, "settled");
    await capture("orbit-native-title-static-setting");
    receipt.result = `Two actual-host natural phrases and complete eleven-phrase DOM, bounded renderer recording, nonempty input pause, clear-to-resume, reduced-motion and static-background full-text fallbacks verified. Actual native background title-activity checks: ${receipt.nativeVisibility.filter(value => value.success).length}/${receipt.nativeVisibility.length} passed. Effect-bag permutations, native visibility, document visibility and title DOM activity are reported separately; no GPU/power claim is made.`;
  }
  receipt.hostAfter = await renderer.evaluate("window.mingshen.getScenePowerState()");
  receipt.nativeAfter = await main.evaluate("globalThis.__startupHomeFixture.nativePower.read()");
  await renderer.evaluate(`(async()=>window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:'simple',orbitStaticBackground:false}))()`);
}

async function runHomeChecks() {
  stage = "create only synthetic model and empty sessions";
  checks.push({ name: "native-viewport-and-screenshot-coordinates", ...await verifyNativeViewport() });
  const fixture = await renderer.evaluate(`(async()=>{
    const provider=await window.mingshen.createProvider({name:'Startup/home synthetic provider',baseUrl:'http://127.0.0.1:1/v1',protocol:'openai_responses',
      authMode:'bearer',apiKey:'startup-home-synthetic-not-a-real-key',keyLabel:'Synthetic fixture',neverReveal:true});
    const make=label=>window.mingshen.createModel({providerId:provider.id,modelId:label,displayName:label,contextWindow:8192,maxOutputTokens:2048,
      inputModalities:['text'],toolCalls:true,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    const valid=await make('startup-home-valid'),retired=await make('startup-home-retired');
    const validId=valid.models.find(model=>model.modelId==='startup-home-valid').id;
    const retiredId=retired.models.find(model=>model.modelId==='startup-home-retired').id;
    await window.mingshen.setProjectTrust(${q(workspace)},true);
    const create=(title,modelId)=>window.mingshen.createSession({title,providerId:provider.id,modelId,workspacePath:${q(workspace)},
      agentMode:'code',systemPrompt:'Synthetic local context gauge sample. '.repeat(40),permissionMode:'full_access',reasoningLevel:null});
    const known=await create('CTX known synthetic session',validId),unknown=await create('CTX missing-model synthetic session',retiredId);
    await window.mingshen.removeModel(retiredId);
    for(const session of [known,unknown])await window.mingshen.setProjectMemoryEnabled(session.id,false);
    for(const mcp of await window.mingshen.listMcpServers())if(mcp.enabled)await window.mingshen.setMcpServerEnabled(mcp.id,false);
    await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:'simple',defaultLayout:'chat',motion:'system',orbitStaticBackground:false});
    return{known:known.id,unknown:unknown.id,validId,retiredId,providerId:provider.id,hostPower:await window.mingshen.getScenePowerState()};
  })()`);
  checks.push({ name: "synthetic-fixture", ...fixture, boundary: "The unknown session is created normally, then only its separate synthetic model is removed through the real provider API; no session/context record is patched. No request is sent." });
  try {
    checks.push(await runHomeBrandControls({ renderer, click, key, waitFor, sleep, capture, reload, selectSession, fixture,
      setStage: (next) => { stage = next; } }));
  } catch (error) {
    if (error.controlsReceipt) checks.push(error.controlsReceipt);
    throw error;
  }
  await runNativeVideoCheck(fixture);
  await runNativeOrbitTitleCheck(fixture);
  await runControlledStartupElectric();
  await sceneBudget("full");
  await reload();
  await waitFor(renderer, 'document.documentElement.dataset.interfaceStyle==="simple"&&!document.querySelector(".app-loading")');
  await selectSession(fixture.known);
  for (const theme of ["day", "night"]) {
    stage = `simple ${theme} actual VideoText glyph pixels`;
    if (await renderer.evaluate("document.documentElement.dataset.theme") !== theme)
      await click('.app-topbar button[aria-label="切换到日间主题"],.app-topbar button[aria-label="切换到夜间主题"]');
    await waitFor(renderer, `document.documentElement.dataset.theme===${q(theme)}`);
    await reload();
    const receipt = { name: "videotext-real-masked-glyphs", theme, power: "synthetic full-budget; not physical OS power" };
    checks.push(receipt);
    receipt.preconditions = await videoPreconditions();
    receipt.beforePlaying = await videoState();
    assert.ok(videoEnvironmentPermits(receipt.preconditions), "Synthetic full scene budget does not override actual battery/media/visibility gates; the playback case is environment-blocked");
    const recording = await record(`simple-${theme}-chinese-videotext`);
    await waitFor(renderer, `document.querySelector('.home-video-text[data-video-text]')?.dataset.videoTextState==='playing'`, 20_000);
    const playing = await videoState();
    receipt.playing = playing;
    assert.equal(playing.actualTitle, "从一句目标开始");
    assert.ok(playing.video && !playing.video.paused && playing.video.width > 0 && playing.video.height > 0);
    assert.equal(playing.video.loop, false);
    assert.equal(playing.dataset.videoTextAttempts, "1");
    assert.ok(Number(playing.dataset.videoTextMeasurements) <= 12);
    assert.ok(Number(playing.dataset.videoTextLines) >= 1);
    assert.ok(Number(playing.opacity) > 0);
    assert.ok(playing.actualTitle?.trim(), "The static complete title must remain available beneath the video");
    const mask = await glyphMask();
    receipt.actualMask = { clip: mask.clip, maskBytes: mask.maskBytes, lines: mask.lines };
    assert.ok(mask.clip.x >= 0 && mask.clip.y >= 0 && mask.clip.x + mask.clip.width <= playing.viewport.width
      && mask.clip.y + mask.clip.height <= playing.viewport.height, "The measured title mask must fit the actual viewport");
    const first = await capture(`simple-${theme}-videotext-glyph-a`, mask.clip);
    await sleep(200);
    const second = await capture(`simple-${theme}-videotext-glyph-b`, mask.clip);
    const later = await videoState();
    receipt.later = later;
    assert.ok(later.video && later.video.currentTime > playing.video.currentTime, "The actual local video must decode a later frame");
    const pixels = await glyphDifference(first, second, mask.png);
    receipt.pixels = pixels;
    assert.ok(pixels.changedGlyphPixels > 3, "Real screenshot pixels inside the text mask must change across decoded frames");
    await writeFile(join(evidence, `simple-${theme}-actual-glyph-mask.png`), Buffer.from(mask.png.split(",")[1], "base64"));
    await capture(`simple-${theme}-videotext-full`);
    await waitFor(renderer, '!document.querySelector(".home-video-text video")', 10_000);
    const settled = await videoState();
    receipt.settled = settled;
    assert.equal(settled.video, null);
    assert.equal(settled.dataset.videoTextAttempts, "1");
    assert.equal(settled.dataset.videoTextReason, "completed");
    const stillFirst = await capture(`simple-${theme}-videotext-settled-a`, mask.clip);
    await sleep(400);
    const stillSecond = await capture(`simple-${theme}-videotext-settled-b`, mask.clip);
    receipt.settledPixelObservation = await screenshotDifference(stillFirst, stillSecond);
    receipt.recording = await finishRecording(recording);
    assert.equal(receipt.recording.success, true);
  }
  stage = "VideoText reduced-motion interruption and no restart";
  await reload();
  await waitFor(renderer, `document.querySelector('.home-video-text[data-video-text]')?.dataset.videoTextState==='playing'`, 20_000);
  const beforeReduce = await videoState();
  await renderer.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await waitFor(renderer, '!document.querySelector(".home-video-text video")');
  const reduced = await videoState();
  await capture("simple-night-videotext-reduced-motion");
  await renderer.send("Emulation.setEmulatedMedia", { features: [] });
  await sleep(700);
  const restored = await videoState();
  assert.equal(restored.video, null, "An interrupted one-shot video must not restart in the same mounted title");
  assert.equal(restored.dataset.videoTextAttempts, "1");
  checks.push({ name: "videotext-reduced-motion", beforeReduce, reduced, restored });
  await sceneBudget("off");
  stage = "natural known CTX popup and semantic gauge";
  await selectSession(fixture.known);
  await click(".context-meter");
  await waitFor(renderer, 'Boolean(document.querySelector(".context-details .context-usage-gauge"))');
  const known = await renderer.evaluate(`(()=>{const popup=document.querySelector('.context-details'),meter=popup.querySelector('meter'),gauge=popup.querySelector('.context-usage-gauge');
    return{text:popup.textContent,trigger:document.querySelector('.context-meter').textContent,role:popup.getAttribute('role'),
      meter:{value:meter.value,min:meter.min,max:meter.max,label:meter.getAttribute('aria-label'),valueText:meter.getAttribute('aria-valuetext')},
      gauge:{width:gauge.getAttribute('width'),height:gauge.getAttribute('height'),hidden:gauge.getAttribute('aria-hidden'),motion:gauge.dataset.motion,
        used:gauge.querySelector('.context-usage-gauge__used')?.getAttribute('stroke-dasharray'),rest:gauge.querySelector('.context-usage-gauge__rest')?.getAttribute('stroke-dasharray')}}})()`);
  assert.equal(known.role, "dialog");
  assert.equal(known.meter.min, 0); assert.equal(known.meter.max, 100);
  assert.ok(Number.isFinite(known.meter.value) && known.meter.value >= 0 && known.meter.value <= 100);
  assert.equal(known.gauge.hidden, "true");
  assert.ok(known.meter.label && known.meter.valueText.endsWith("%"));
  await capture("context-known-natural-popup");
  await key("Escape", "Escape", 27);
  await waitFor(renderer, '!document.querySelector(".context-details")');
  assert.equal(await renderer.evaluate('document.activeElement===document.querySelector(".context-meter")'), true);
  stage = "natural unknown CTX fallback";
  await selectSession(fixture.unknown);
  await click(".context-meter");
  await waitFor(renderer, 'Boolean(document.querySelector(".context-details"))');
  const unknown = await renderer.evaluate(`({trigger:document.querySelector('.context-meter').textContent,text:document.querySelector('.context-details').textContent,
    gauges:document.querySelectorAll('.context-details .context-usage-gauge').length,meters:document.querySelectorAll('.context-details meter').length})`);
  assert.ok(unknown.trigger.includes("—"), "An unmeasurable context must not be shown as zero percent");
  assert.equal(unknown.gauges, 0); assert.equal(unknown.meters, 0);
  await capture("context-unknown-natural-fallback");
  await key("Escape", "Escape", 27);
  checks.push({ name: "context-natural-known-and-unknown", known, unknown, modelRequests: 0 });
}

try {
  assert.equal(version, "1.3.91");
  assert.equal(process.platform, "win32", "Source identity and listener checks currently target Windows");
  await Promise.all([mkdir(evidence, { recursive: true }), mkdir(workspace, { recursive: true })]);
  await exec("git", ["check-ignore", "--no-index", join(evidence, "result.json")], { windowsHide: true });
  const env = await isolatedEnvironment(temporary);
  const [mainPort, rendererPort] = await Promise.all([freePort(), freePort()]);
  stage = "launch owned source application";
  child = spawn(executable, [
    `--inspect-brk=${mainPort}`, ".", `--remote-debugging-port=${rendererPort}`,
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`,
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--proxy-server=http://127.0.0.1:1", "--proxy-bypass-list=127.0.0.1", "--disable-background-networking",
    ...presentationFlags,
  ], { cwd: resolve("apps/desktop"), env, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  child.stderr.on("data", chunk => {
    quitBuffer = (quitBuffer + chunk.toString()).slice(-4096);
    const marker = quitBuffer.indexOf(quitMarker);
    if (marker < 0 || quitReceipt) return;
    try {
      const value = JSON.parse(quitBuffer.slice(marker + quitMarker.length).split(/\r?\n/)[0]);
      if (value.pid === child.pid && value.event === "will-quit") { quitReceipt = value; resolveWillQuit(value); }
    } catch {}
  });
  exited = new Promise(done => { child.once("error", error => done({ error: String(error) })); child.once("exit", (code, signal) => done({ code, signal })); });
  main = await connect(mainPort, "main");
  const pause = main.waitEvent("Debugger.paused");
  await main.send("Debugger.enable");
  await main.send("Runtime.runIfWaitingForDebugger");
  const frame = await pause;
  mainPaused = true;
  pausedFrameId = frame.callFrames[0].callFrameId;
  const inspect = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId, expression: identityExpression, returnByValue: true });
  assert.ok(!inspect.exceptionDetails);
  startupIdentity = inspect.result.value;
  assertIdentity(startupIdentity, "paused-loader");
  startupVerified = true;
  const install = await main.send("Debugger.evaluateOnCallFrame", {
    callFrameId: pausedFrameId, returnByValue: true, expression: `(()=>{
      if(process.pid!==${child.pid})throw new Error('Main ownership changed');
      const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${requireBase})('electron');
      const deny=()=>{throw new Error('Startup/home smoke blocks external network')};
      globalThis.fetch=()=>Promise.reject(new Error('Startup/home smoke blocks external network'));
      builtin('net').Socket.prototype.connect=deny;builtin('tls').connect=deny;
      for(const name of ['dns','dns/promises'])for(const key of Object.keys(builtin(name)))
        if(/^(lookup|resolve|reverse)/.test(key)&&typeof builtin(name)[key]==='function')builtin(name)[key]=deny;
      builtin('module').syncBuiltinESMExports();
      electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
        {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
      const state=globalThis.__startupHomeFixture={plan:null,calls:[],navigation:[],power:null,nativeStartup:null,mainReady:null};
      const native=state.nativePower={ready:false,initial:null,latestSpeedLimit:null,events:[],truncated:0,read:null};
      const currentPower=()=>{const value={at:Date.now(),battery:null,thermal:null};
        try{value.battery=electron.powerMonitor.isOnBatteryPower()}catch(error){value.batteryError=String(error)}
        try{value.thermal=electron.powerMonitor.getCurrentThermalState()}catch(error){value.thermalError=String(error)}return value};
      native.read=()=>({ready:native.ready,initial:native.initial,current:native.ready?currentPower():null,
        latestSpeedLimit:native.latestSpeedLimit,truncated:native.truncated,events:[...native.events]});
      void electron.app.whenReady().then(()=>{
        native.ready=true;native.initial=currentPower();
        for(const type of ['speed-limit-change','thermal-state-change','on-ac','on-battery'])electron.powerMonitor.on(type,(...args)=>{
          const event={at:Date.now(),type,limit:args[0]?.limit,state:args[0]?.state};
          if(type==='speed-limit-change')native.latestSpeedLimit=args[0]?.limit;
          native.events.push(event);if(native.events.length>128){native.events.shift();native.truncated++}
        });
      });
      electron.app.on('will-quit',()=>process.stderr.write(${q(quitMarker)}+JSON.stringify({pid:process.pid,event:'will-quit',at:Date.now()})+String.fromCharCode(10)));
      const nativeMainUrl=builtin('url').pathToFileURL(${q(resolve("apps/desktop/out/renderer/index.html"))}).href;
      const once=electron.BrowserWindow.prototype.once;
      electron.BrowserWindow.prototype.once=function(event,listener){
        if(event!=='ready-to-show')return once.call(this,event,listener);
        const window=this;return once.call(window,event,function(...args){
          if(process.pid!==${child.pid})throw new Error('Main ready ownership changed');
          if(window.isDestroyed()||window.webContents.getURL()!==nativeMainUrl||state.mainReady)return listener.apply(window,args);
          const receipt=state.mainReady={pid:process.pid,senderId:window.webContents.id,url:window.webContents.getURL(),startedAt:Date.now(),delayMs:1800};
          setTimeout(()=>{receipt.releasedAt=Date.now();if(!window.isDestroyed())listener.apply(window,args)},receipt.delayMs);
        });
      };
      electron.app.on('web-contents-created',(_event,contents)=>{
        const record=(name,details={})=>{
          if(contents.isDestroyed()||contents.getURL()!==nativeMainUrl)return;
          state.navigation.push({event:name,senderId:contents.id,at:Date.now(),...details});
          if(state.navigation.length>96)state.navigation.shift();
        };
        contents.on('will-navigate',(event,url)=>{queueMicrotask(()=>record('will-navigate',
          {sourceDocument:contents.getURL()===nativeMainUrl,targetDocument:url===nativeMainUrl,prevented:event.defaultPrevented}))});
        contents.on('did-start-navigation',(_event,url,inPlace,mainFrame)=>record('did-start-navigation',
          {targetDocument:url===nativeMainUrl,inPlace,mainFrame}));
        contents.on('did-finish-load',()=>record('did-finish-load'));
        contents.on('did-fail-load',(_event,code,description,url,mainFrame)=>record('did-fail-load',
          {code,description,targetDocument:url===nativeMainUrl,mainFrame}));
        contents.once('dom-ready',()=>{
        void(async()=>{
          if(process.pid!==${child.pid})throw new Error('Native startup ownership changed');
          const expected=builtin('url').pathToFileURL(${q(resolve("apps/desktop/out/renderer/startup.html"))}).href;
          if(contents.isDestroyed()||contents.getURL()!==expected)return;
          const snapshot=await contents.executeJavaScript(\`(async()=>{
            const read=()=>({at:performance.now(),stage:document.querySelector('.startup-presentation')?.dataset.stage,
              lists:document.querySelectorAll('[data-startup-step-list]').length,
              steps:[...document.querySelectorAll('[data-startup-step-list] li')].map(node=>({...node.dataset,text:node.textContent.trim()})),
              viewport:{width:innerWidth,height:innerHeight}});
            const deadline=performance.now()+1000;
            while(!document.querySelector('[data-startup-step-list]')&&performance.now()<deadline)await new Promise(done=>setTimeout(done,16));
            const observed=globalThis.__startupHomeNativeStages=[read()];
            new MutationObserver(()=>{const next=read(),previous=observed.at(-1);
              if(JSON.stringify({...next,at:0})!==JSON.stringify({...previous,at:0})){observed.push(next);if(observed.length>32)observed.shift()}})
              .observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['data-step-state','data-stage']});
            return read()})()\`);
          state.nativeStartup={pid:process.pid,senderId:contents.id,url:contents.getURL(),snapshot};
          const width=Math.min(snapshot.viewport.width,1280),height=Math.min(snapshot.viewport.height,900);
          const clip={x:Math.floor((snapshot.viewport.width-width)/2),y:Math.floor((snapshot.viewport.height-height)/2),width,height};
          try{
            const image=await contents.capturePage(clip);
            state.nativeStartup.png=image.toPNG().toString('base64');state.nativeStartup.clip=clip;
            if(!contents.isDestroyed())state.nativeStartup.observed=await contents.executeJavaScript('globalThis.__startupHomeNativeStages');
          }catch(error){state.nativeStartup.captureError=String(error)}
        })().catch(error=>{state.nativeStartup??={pid:process.pid,senderId:contents.id};state.nativeStartup.error=String(error)});
      })});
      const handle=electron.ipcMain.handle.bind(electron.ipcMain);
      electron.ipcMain.handle=(channel,handler)=>handle(channel,async(...args)=>{
        if(channel==='ui:scene-power-get'&&state.power)return state.power;
        if(!['app:bootstrap','session:page','chat-groups:list'].includes(channel))return handler(...args);
        const record={channel,startedAt:Date.now(),fixture:false};state.calls.push(record);
        if(state.calls.length>128)state.calls.shift();
        const plan=state.plan;if(plan?.channel===channel&&plan.remaining>0){
          plan.remaining--;record.fixture=true;record.delayMs=plan.delayMs;record.rejected=plan.reject;
          if(plan.delayMs>0)await new Promise(done=>setTimeout(done,plan.delayMs));
          if(plan.reject){record.endedAt=Date.now();throw new Error('STARTUP_HOME_EXPECTED_BOOTSTRAP_FAILURE')}
        }
        try{const result=await handler(...args);record.endedAt=Date.now();return result}
        catch(error){record.endedAt=Date.now();record.error=String(error);throw error}
      });
      return true;
    })()`,
  });
  assert.ok(!install.exceptionDetails && install.result.value);
  await main.send("Debugger.resume");
  mainPaused = false;
  await main.send("Debugger.disable");
  renderer = await connect(rendererPort, "renderer");
  identity = await main.evaluate(identityExpression);
  assertIdentity(identity);
  mainVerified = true;
  await waitFor(main, "Boolean(globalThis.__startupHomeFixture.mainReady?.releasedAt)");
  await bindRenderer();
  checks.push({ name: "owned-window-presentation-isolation", ...await ownedPresentation("isolate"),
    presentationFlags, boundary: "Only the ownership/nonce/URL-verified isolated main window is temporarily always-on-top. Standard source-test Chromium flags prevent unrelated native occlusion and background timer throttling during reproducible visible capture. No visibility DOM/media, product lifecycle, content or pixel gate is overridden; actual minimize/restore is separately tested. These capture flags do not certify default host throttling or performance." });
  await renderer.send("Runtime.enable");
  await renderer.send("Page.enable");
  await renderer.send("Page.bringToFront");
  await renderer.send("Page.addScriptToEvaluateOnNewDocument", { source: `${bootObserver};${videoObserver}` });
  await renderer.evaluate(bootObserver);
  await renderer.evaluate(videoObserver);
  await waitFor(renderer, "Boolean(window.mingshen?.getAppInfo)");
  assert.equal(await renderer.evaluate("window.mingshen.getAppInfo().then(info=>info.version)"), version);
  initialBuild = await captureRendererBuild(renderer, { isVerified: () => rendererVerified, verify: verifyRenderer });
  stage = "natural first-run policy acceptance";
  await acceptPolicies(renderer);
  await waitFor(renderer, '!document.querySelector(".app-loading")');
  checks.push({ name: "initial-main-data-startup", stages: await renderer.evaluate("globalThis.__startupHomeStages"),
    boundary: "Fast App data phases may have elapsed before the debugger attached; no artificial minimum display time is inferred. Only the real main-window ready callback was delayed in the owned process for separate native-startup observation. Exact App promise delays are exercised separately." });
  const mainReady = await main.evaluate("globalThis.__startupHomeFixture.mainReady");
  assert.ok(mainReady?.releasedAt && mainReady.releasedAt - mainReady.startedAt >= 1750, "The owned fixture must observe the actual main-window ready callback");
  await waitFor(main, "Boolean(globalThis.__startupHomeFixture.nativeStartup)");
  const nativeStartup = await main.evaluate("globalThis.__startupHomeFixture.nativeStartup");
  assert.ok(nativeStartup.snapshot, "The owned native startup renderer must expose a real early DOM receipt");
  assert.equal(nativeStartup.pid, child.pid);
  assert.equal(nativeStartup.snapshot.lists, 1);
  assert.deepEqual(nativeStartup.snapshot.steps.map(item => item.startupStep), ["settings", "services", "window"]);
  if (nativeStartup.png) {
    const bytes = Buffer.from(nativeStartup.png, "base64"), file = join(evidence, "native-startup-real-stage-list.png");
    await writeFile(file, bytes);
    captures.push({ file, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  const { png: _nativePng, ...nativeReceipt } = nativeStartup;
  checks.push({ name: "native-startup-real-stage-list", ...nativeReceipt, mainReady,
    boundary: "The owned main process delays only the actual main-window ready callback by 1800ms to observe an early real DOM snapshot (and bounded renderer screenshot if still alive). This is not normal startup timing or evidence that every intermediate stage was visible. Production display duration and stage values are unchanged; App loader promises are tested separately." });
  await runStartupChecks();
  await runHomeChecks();
  buildChecks.push(await verifyRendererBuild(renderer, initialBuild, { isVerified: () => rendererVerified, verify: verifyRenderer }));
  assert.deepEqual(errors, []);
  assert.deepEqual(verificationFailures, []);
  stage = "functional verification complete";
  complete = true;
} catch (error) {
  failure = String(error.stack || error);
  process.exitCode = 1;
  console.error(`FAILED at ${stage}: ${failure}`);
  if (rendererVerified) await capture("failure").catch(() => {});
} finally {
  const cleanupError = error => { errors.push(String(error.stack || error)); process.exitCode = 1; };
  for (const recording of activeRecordings) {
    try { await finishRecording(recording); } catch (error) { cleanupError(error); }
  }
  if (mainVerified && child?.exitCode === null && child.signalCode === null) {
    try { checks.push({ name: "owned-window-presentation-restored", ...await ownedPresentation("restore") }); }
    catch (error) { cleanupError(error); }
  }
  let quitRequested = false;
  if (rendererVerified && child?.exitCode === null && child.signalCode === null) {
    try {
      await verifyRenderer();
      await renderer.evaluate('setTimeout(()=>{void window.mingshen.desktopAction("quit")},100);true');
      quitRequested = true;
      quitAttempts.push({ method: "natural-desktop-action", at: Date.now() });
    }
    catch { rendererVerified = false; }
  }
  if (child) outcome = await settleQuit(quitRequested ? 4_000 : 0);
  if (!outcome && main && startupVerified && child?.exitCode === null && child.signalCode === null) {
    try {
      if (quitRequested) cleanupError(new Error("The natural desktop quit did not settle within 4000ms; trying verified source-main app.quit"));
      const expression = `(()=>{if(process.pid!==${child.pid})throw new Error('Main ownership changed');const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');setTimeout(()=>app.quit(),100);return true})()`;
      if (mainPaused) {
        const inspected = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId, expression: identityExpression, returnByValue: true });
        assert.ok(!inspected.exceptionDetails); assertIdentity(inspected.result.value, "paused-loader");
        const quit = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId, expression, returnByValue: true });
        assert.ok(!quit.exceptionDetails); await main.send("Debugger.resume"); mainPaused = false;
      } else { assertIdentity(await main.evaluate(identityExpression)); await main.evaluate(expression); }
      quitRequested = true;
      quitAttempts.push({ method: "verified-source-main-app-quit", at: Date.now() });
    } catch (error) { cleanupError(error); }
  }
  if (child) {
    outcome ??= await settleQuit(10_000);
    if (!outcome && child.exitCode === null && child.signalCode === null) {
      cleanupError(new Error("Owned source process did not exit after bounded normal-quit attempts"));
      try {
        const signalled = child.kill("SIGTERM");
        quitAttempts.push({ method: "owned-spawn-handle-forced-cleanup", at: Date.now(), signalled });
      } catch (error) { cleanupError(error); }
      outcome = await waitForExit(10_000);
    }
    if (!outcome) { child.unref(); outcome = { stillRunning: true, pid: child.pid, profileRetained: profile }; }
    if (outcome.code !== 0 || outcome.signal || outcome.error) process.exitCode = 1;
  }
  renderer?.close(); main?.close();
  const cleanupErrorStart = errors.length;
  if (complete && process.exitCode !== 1 && outcome?.code === 0 && !retainFixture) {
    try { await removeOwnedSmokeDirectory(temporary, "mingshen-v1391-startup-home-"); temporaryRemoved = true; }
    catch (error) { cleanupError(error); }
  }
  const sourceReceipts = mainVerified ? checks.find(check => check.name === "bootstrap-fixture-receipts") : null;
  await mkdir(evidence, { recursive: true });
  await writeFile(join(evidence, "functional-result.json"), q({
    success: complete && !failure && cleanupErrorStart === 0 && outcome?.code === 0 && !outcome?.signal,
    version, stage, failure, verificationFailures, errors: errors.slice(0, cleanupErrorStart), outcome, quitAttempts, quitReceipt,
    identity, initialBuild, buildChecks, captures, recordings, checks,
    cleanup: { skippedByFlag: retainFixture, success: retainFixture ? null : temporaryRemoved, errors: errors.slice(cleanupErrorStart), retainedTemporary: temporaryRemoved ? null : temporary },
    boundary: "Functionality and normal application exit are evaluated separately from owned-fixture removal. The overall runner still fails on cleanup errors; this receipt does not relabel that failure as a successful run.",
  }, null, 2));
  await writeFile(join(evidence, "result.json"), q({
    success: complete && process.exitCode !== 1, version, stage, failure, verificationFailures, errors, outcome, quitAttempts, quitReceipt,
    startupIdentity, identity, initialBuild, buildChecks, startupVerified, mainVerified, rendererVerified,
    captures, recordings, checks, sourceReceipts, temporaryRemoved, retainedByRequest: retainFixture, retainedTemporary: temporaryRemoved ? null : temporary,
    boundaries: [
      "Only the source experimental executable with synthetic profile/workspace is launched; no installed or packaged application, real credentials, model request or user history.",
      "Startup delayed/rejected IPC cases wrap the actual product handler in this owned main process, never write loading steps or completion values into the DOM.",
      "Native startup evidence delays only the owned process's actual main-window ready callback by 1800ms; it is not a normal startup timing benchmark or a production minimum splash duration.",
      "Synthetic scene-power cases test UI lifecycle gates, not a physical battery, remote desktop or operating-system power transition.",
      "Video crops, decoded frame samples and pixel comparisons are local visual evidence, not physical optical refraction or a long-session performance benchmark.",
      "Unknown CTX is intentionally unmeasurable; no zero usage or gauge is fabricated. The script never sends a chat or image request.",
    ],
  }, null, 2));
  console.log(`Evidence: ${join(evidence, "result.json")}`);
}
