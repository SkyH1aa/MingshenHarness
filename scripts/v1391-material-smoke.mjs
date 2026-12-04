import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { removeOwnedSmokeDirectory } from "./cleanup-desktop-smoke.mjs";
import {
  acceptPolicies,
  assertFixtureAppPath,
  freePort,
  isolatedEnvironment,
  pointerClick,
  sleep,
  waitFor,
  waitAnimationFrames,
} from "./desktop-smoke-fixture.mjs";
import { experimentalExecutable } from "./experimental-executable.mjs";
import { startRendererScreencast } from "./renderer-screencast.mjs";
import { runWorkbenchMaterialSurfaces, runWorkbenchSelectionSweeps } from "./workbench-material-surfaces.mjs";
import { runWorkbenchInputEffects } from "./workbench-input-effects.mjs";
import { runWorkbenchActionEffects } from "./workbench-action-effects.mjs";
import { runWorkbenchFileTreeEffects } from "./workbench-file-tree-effects.mjs";
import { runWorkbenchImageEffects } from "./workbench-image-effects.mjs";
import { captureRendererBuild, verifyRendererBuild } from "./renderer-build-observation.mjs";
import { runVisualUpgradeEffects } from "./workbench-visual-upgrade-effects.mjs";
import { createOwnedWorkerDebugger } from "./owned-worker-debugger.mjs";

assert.equal(process.env.MSH_SMOKE_PACKAGED_EXE, undefined, "Material smoke is source-only; packaged executables are forbidden");
const executable = experimentalExecutable();
const workbenchOnly = process.argv.includes("--workbench-only");
const cubesGeometryOnly = process.argv.includes("--cubes-geometry-only");
const visualUpgradeOnly = process.argv.includes("--visual-upgrade-only") || cubesGeometryOnly;
const materialRepairOnly = process.argv.includes("--material-repair-only");
assert.ok(!(workbenchOnly && visualUpgradeOnly), 'Focused visual-upgrade and legacy workbench-only modes are distinct');
assert.ok(!materialRepairOnly || workbenchOnly, 'Material repair mode requires the workbench-only lifecycle');
const keepFixture = process.argv.includes("--keep-fixture");
const requestedDeviceScaleFactor = process.env.MSH_MATERIAL_FORCE_DPR_ONE === "1" ? 1 : null;
assert.ok(process.env.MSH_MATERIAL_FORCE_DPR_ONE === undefined || requestedDeviceScaleFactor === 1,
  "The optional material smoke native scale override must be exactly 1");
const fixturePrefix = visualUpgradeOnly ? 'mingshen-v1391-visual-upgrade-' : 'mingshen-v1391-material-';
const temporary = await mkdtemp(join(tmpdir(), fixturePrefix));
const profile = join(temporary, "profile");
const evidence = resolve(".impeccable/review", `${visualUpgradeOnly ? 'v1391-visual-upgrade' : 'v1391-material'}-${Date.now()}`);
const version = JSON.parse(await readFile(resolve("package.json"), "utf8")).version;
const requireBase = JSON.stringify(resolve("apps/desktop/package.json"));
const q = JSON.stringify;
const execFileAsync = promisify(execFile);
const errors = [];
const captures = [];
const transientCaptures = [];
const transientCaptureChecks = [];
const passed = [];
const matrix = [];
const draftChecks = [];
const pixelChecks = [];
const layoutChecks = [];
const keyboardChecks = [];
const rendererBuildChecks = [];
const rendererNavigation = [];
const settingsChecks = [];
const presentationChecks = [];
const quitDiagnostics = [];
const fallbacks = [];
const recordings = [];
const workbenchChecks = {};
const selectionSweepChecks = {};
const inputEffectChecks = {};
const actionEffectChecks = {};
const fileTreeChecks = {};
const imageEffectChecks = {};
const visualUpgradeChecks = {};
const workerDebugger = { resumed: [] };
let child;
let childExited;
let main;
let renderer;
let rendererPort;
let identity;
let startupIdentity;
let startupVerified = false;
let mainVerified = false;
let rendererVerified = false;
let networkGuardInstalled = false;
let pausedFrameId;
let rendererNonce;
let stage = "setup";
let complete = false;
let failure;
let outcome;
let sessionId;
let activeRecording;
let temporaryRemoved = false;
let workerFailure;
let workers;
let rendererBuild;
let requestCounts;
let requestGuardsInstalled = false;
let staticBackdrop;
let rendererObserversInstalled = false;
let actionPower;
let powerFixtureInstalled = false;
let presentationFixtureInstalled = false;
const scenarioFailures = [];

async function independentScenario(name, run) {
  try { await run(); }
  catch (error) {
    await assertRendererBuildOwner();
    const observation = { name, stage, error: String(error.stack || error) };
    scenarioFailures.push(observation);
    console.error(`Independent scenario failure: ${q(observation)}`);
    await capture(`scenario-${name}-failure`);
  }
}

async function recoverConversation() {
  await endRecording();
  await setMedia([]);
  if (await renderer.evaluate('Boolean(document.querySelector(".settings-workspace"))')) await closeSettings();
  await pointerClick(renderer, 'document.querySelector(\'.surface-navigation button[data-surface-action="conversation"]\')');
  await waitFor(renderer, 'Boolean(document.querySelector(".workspace-home"))');
  if (await renderer.evaluate('Boolean(document.querySelector(".inspector-host:not([hidden]) .workspace-panel"))')) {
    await pointerClick(renderer, 'document.querySelector(\'.workspace-panel__header > button[aria-label="关闭工作区"]\')');
    await waitFor(renderer, 'Boolean(document.querySelector(".inspector-host[hidden]"))');
  }
}

const homeRoot = '.chat-view[data-workspace-home="true"]';
const homeStarters = `${homeRoot} > .workspace-home__starters[data-testid="chat-empty-starters"]`;
const homeFirstCard = `${homeStarters} > button:first-child`;
const entryRoot = (entry) => entry === ".workspace-home" ? homeRoot : entry;
const entryCards = (entry) => `${entry === ".workspace-home" ? homeStarters : entry} button[data-prism-glass]`;

const identityExpression = `(()=>{
  const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
  return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,
    appPath:app.getAppPath(),userData:app.getPath('userData'),
    environment:{HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,APPDATA:process.env.APPDATA,
      LOCALAPPDATA:process.env.LOCALAPPDATA,ProgramData:process.env.ProgramData,MSH_USER_DATA_DIR:process.env.MSH_USER_DATA_DIR}};
})()`;

function assertIdentity(actual, phase = "application") {
  assert.equal(actual.pid, child.pid, "Main inspector ownership changed");
  assert.equal(resolve(actual.executable).toLowerCase(), resolve(executable).toLowerCase());
  assert.equal(resolve(actual.cwd).toLowerCase(), resolve("apps/desktop").toLowerCase());
  assertFixtureAppPath(actual.appPath, executable, resolve("apps/desktop"), phase);
  for (const flag of [".", `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`])
    assert.ok(actual.argv.includes(flag), `Missing exact source startup argument: ${flag}`);
  const root = `${resolve(temporary)}${sep}`.toLowerCase();
  for (const value of [actual.userData, ...Object.values(actual.environment)])
    assert.ok(typeof value === "string" && resolve(value).toLowerCase().startsWith(root), "Data path left isolated fixture");
  assert.equal(resolve(actual.environment.MSH_USER_DATA_DIR).toLowerCase(), resolve(profile).toLowerCase());
  if (phase === "application") assert.equal(resolve(actual.userData).toLowerCase(), resolve(profile).toLowerCase());
}

async function assertOwnedListener(port, wait = false) {
  assert.equal(process.platform, "win32", "Listener ownership verification requires Windows");
  const deadline = Date.now() + (wait ? 45_000 : 0);
  for (;;) {
    const { stdout } = await execFileAsync("netstat.exe", ["-ano", "-p", "tcp"], {
      windowsHide: true, timeout: 10_000, maxBuffer: 8 * 1024 * 1024,
    });
    const owners = stdout.split(/\r?\n/).flatMap((line) => {
      const fields = line.trim().split(/\s+/);
      return fields[0]?.toUpperCase() === "TCP" && fields[1]?.endsWith(`:${port}`)
        && fields[2]?.endsWith(":0") && /^\d+$/.test(fields.at(-1) || "") ? [Number(fields.at(-1))] : [];
    });
    if (owners.length) {
      assert.ok(owners.every((owner) => owner === child.pid), `Port ${port} is not exclusively owned by fixture PID ${child.pid}`);
      return;
    }
    if (Date.now() >= deadline || child.exitCode !== null) throw new Error(`Missing owned listener ${port}`);
    await sleep(100);
  }
}

async function connect(port, kind) {
  let target;
  for (let attempt = 0; attempt < 450 && !target; attempt++) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) }).then((response) => response.json());
      target = targets.find((item) => item.webSocketDebuggerUrl && (kind === "main" ? item.type === "node"
        : item.type === "page" && /\/renderer\/index\.html(?:[?#]|$)/.test(item.url)));
    } catch {}
    if (!target) await sleep(100);
  }
  assert.ok(target, `Missing ${kind} debugger target`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, reject) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const pending = new Map();
  const listeners = new Map();
  const closeListeners = new Set();
  let resolveClosed;
  const closed = new Promise((done) => { resolveClosed = done; });
  let sequence = 0;
  const send = (method, params = {}) => new Promise((done, reject) => {
    if (socket.readyState !== WebSocket.OPEN) return reject(new Error(`${kind} inspector is closed`));
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${kind} timeout: ${method}`)); }, 60_000);
    pending.set(id, { done, reject, timer });
    socket.send(q({ id, method, params }));
  });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown")
      errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === "Inspector.targetCrashed") errors.push(`${kind} target crashed`);
    for (const listener of listeners.get(message.method) || []) listener(message.params);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    message.error ? waiter.reject(new Error(message.error.message)) : waiter.done(message.result);
  });
  socket.addEventListener("close", () => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`${kind} inspector closed`));
    }
    pending.clear();
    for (const listener of closeListeners) listener();
    closeListeners.clear();
    resolveClosed();
  });
  const onEvent = (method, listener) => {
    if (!listeners.has(method)) listeners.set(method, new Set());
    listeners.get(method).add(listener);
    return () => { listeners.get(method)?.delete(listener); };
  };
  return {
    send, onEvent, closed,
    onClose(listener) {
      if (socket.readyState === WebSocket.CLOSED) listener();
      else closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    async evaluate(expression) {
      if (kind === "renderer" && workerFailure) throw new Error(workerFailure);
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    },
    waitEvent(method) {
      return new Promise((done, reject) => {
        let unsubscribe;
        const timer = setTimeout(() => { unsubscribe(); reject(new Error(`${kind} event timed out: ${method}`)); }, 30_000);
        unsubscribe = onEvent(method, (value) => { clearTimeout(timer); unsubscribe(); done(value); });
      });
    },
    close() { socket.close(); },
  };
}

async function bindRenderer(oldDocument = null) {
  assert.ok(mainVerified, "Renderer binding requires a fully verified main process");
  rendererVerified = false;
  assertIdentity(await main.evaluate(identityExpression));
  await assertOwnedListener(rendererPort, true);
  rendererNonce = randomUUID();
  const source = `(()=>{if(${q(oldDocument)}!==null&&window.__materialOldDocument===${q(oldDocument)})return false;
    window.__materialNonce=${q(rendererNonce)};return true})()`;
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline && !rendererVerified) {
    try {
      const injected = await main.evaluate(`(async()=>{
        if(process.pid!==${child.pid})throw new Error('Main process ownership changed');
        const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
        const windows=BrowserWindow.getAllWindows().filter(window=>{
          if(window.isDestroyed()||window.webContents.isLoading())return false;
          const raw=window.webContents.getURL();if(!raw)return false;const url=new URL(raw);
          return url.pathname.endsWith('/renderer/index.html')&&!url.searchParams.has('surface');
        });
        if(windows.length!==1)return false;
        return windows[0].webContents.executeJavaScript(${q(source)});
      })()`);
      if (injected) rendererVerified = await renderer.evaluate(`window.__materialNonce===${q(rendererNonce)}`);
    } catch (error) {
      if (!/context.*(?:destroy|not found)|execution context|navigat|loading|reload/i.test(String(error))) throw error;
    }
    if (!rendererVerified) await sleep(100);
  }
  assert.ok(rendererVerified, "Renderer was not freshly bound to the verified process");
  if (!rendererObserversInstalled) {
    rendererObserversInstalled = true;
    renderer.onEvent("Page.frameNavigated", ({ frame, type }) => {
      rendererNavigation.push({ stage, at: new Date().toISOString(), event: "frameNavigated", url: frame.url, frameId: frame.id, parentId: frame.parentId, type });
    });
    renderer.onEvent("Runtime.executionContextsCleared", () => {
      rendererNavigation.push({ stage, at: new Date().toISOString(), event: "executionContextsCleared" });
    });
  }
  await renderer.send("Runtime.enable");
  await renderer.send("Page.enable");
  await isolateOwnedPresentation(oldDocument ? 'reload' : 'initial');
  await renderer.send("Page.bringToFront");
  const ownership = { isVerified: () => rendererVerified, verify: assertRendererBuildOwner };
  const build = rendererBuild
    ? await verifyRendererBuild(renderer, rendererBuild, ownership)
    : await captureRendererBuild(renderer, ownership);
  rendererBuild ??= build;
  rendererBuildChecks.push({ phase: oldDocument ? "reload" : "initial", nonce: rendererNonce, ...build });
}

async function isolateOwnedPresentation(phase) {
  assertIdentity(await main.evaluate(identityExpression));
  await assertRendererIdentity();
  presentationFixtureInstalled = true;
  const observed = await main.evaluate(`(async()=>{
    if(process.pid!==${child.pid})throw new Error('Material presentation ownership changed');
    const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const candidates=[];for(const window of BrowserWindow.getAllWindows()){
      if(window.isDestroyed()||window.webContents.isLoading())continue;
      const raw=window.webContents.getURL();if(!raw)continue;const url=new URL(raw);
      if(!url.pathname.endsWith('/renderer/index.html')||url.searchParams.has('surface'))continue;
      if(await window.webContents.executeJavaScript('window.__materialNonce')===${q(rendererNonce)})candidates.push(window);
    }
    if(candidates.length!==1)throw new Error('Material presentation requires one nonce-bound main window');
    const window=candidates[0];const fixture=globalThis.__materialPresentationFixture??={windows:new Map(),restored:false};
    if(fixture.restored)throw new Error('Material presentation was already restored');
    let original=fixture.windows.get(window.id);if(!original){original={window,alwaysOnTop:window.isAlwaysOnTop(),bounds:window.getBounds(),maximized:window.isMaximized(),fullScreen:window.isFullScreen()};fixture.windows.set(window.id,original);}
    const presentationAttempts=[];fixture.presentationAttempts??=[];fixture.presentationAttempts.push({phase:${q(phase)},windowId:window.id,attempts:presentationAttempts});
    const before={alwaysOnTop:window.isAlwaysOnTop(),visible:window.isVisible(),minimized:window.isMinimized(),focused:window.isFocused()};
    if(before.minimized)window.restore();if(!window.isVisible())window.show();if(!window.isFocused())window.focus();
    if(!original.alwaysOnTop&&!window.isAlwaysOnTop())window.setAlwaysOnTop(true);
    for(let poll=0;poll<50&&(!window.isVisible()||window.isMinimized());poll++){
      await new Promise(done=>setTimeout(done,50));
      if(window.isDestroyed())throw new Error('Owned material presentation window was destroyed while showing');
    }
    if(window.isDestroyed())throw new Error('Owned material presentation window was destroyed');
    if(await window.webContents.executeJavaScript('window.__materialNonce')!==${q(rendererNonce)})throw new Error('Owned material presentation document changed');
    presentationAttempts.push({before,alwaysOnTop:window.isAlwaysOnTop(),visible:window.isVisible(),minimized:window.isMinimized(),focused:window.isFocused()});
    return{pid:process.pid,windowId:window.id,webContentsId:window.webContents.id,url:window.webContents.getURL(),
      nonce:await window.webContents.executeJavaScript('window.__materialNonce'),originalAlwaysOnTop:original.alwaysOnTop,
      alwaysOnTop:window.isAlwaysOnTop(),visible:window.isVisible(),minimized:window.isMinimized(),focused:window.isFocused(),bounds:window.getBounds(),presentationAttempts};
  })()`);
  assert.equal(observed.nonce, rendererNonce);
  assert.equal(observed.visible, true);
  assert.equal(observed.minimized, false, 'Owned visual observation requires a restored native window');
  presentationChecks.push({ phase, ...observed });
}

async function assertRendererIdentity() {
  assert.ok(rendererVerified, "Unverified renderer operation refused");
  const actual = await renderer.evaluate("({nonce:window.__materialNonce,url:location.href,readyState:document.readyState,style:document.documentElement.dataset.interfaceStyle,visibility:document.visibilityState})");
  assert.equal(actual.nonce, rendererNonce, `Renderer document changed without ownership rebinding: ${q(actual)}`);
}

async function assertRendererBuildOwner() {
  assertIdentity(await main.evaluate(identityExpression));
  await assertRendererIdentity();
}

async function reload(expected) {
  assert.equal(activeRecording, undefined, "Do not reload while recording an owned renderer");
  const marker = randomUUID();
  await renderer.evaluate(`window.__materialOldDocument=${q(marker)};true`);
  rendererVerified = false;
  await renderer.send("Page.reload");
  await bindRenderer(marker);
  await waitFor(renderer, `Boolean(document.querySelector(${q(expected)}))`);
}

async function capture(name, { nativePixels = false } = {}) {
  await assertRendererIdentity();
  await isolateOwnedPresentation(`capture/${name}`);
  if (!await renderer.evaluate('document.visibilityState==="visible"&&document.hasFocus()'))
    await renderer.send("Page.bringToFront");
  await waitFor(renderer, 'document.visibilityState==="visible"');
  await waitAnimationFrames(renderer, "material geometry settle");
  const viewport = await renderer.evaluate("({width:innerWidth,height:innerHeight,deviceScaleFactor:devicePixelRatio})");
  const image = await renderer.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false,
    clip: { x: 0, y: 0, width: viewport.width, height: viewport.height, scale: nativePixels ? 1 : 1 / viewport.deviceScaleFactor } });
  const bytes = Buffer.from(image.data, "base64");
  const pixels = await sharp(bytes).metadata();
  assert.equal(pixels.width, Math.round(viewport.width * (nativePixels ? viewport.deviceScaleFactor : 1)), "Renderer screenshot must match its explicitly selected native or CSS coordinate scale");
  assert.equal(pixels.height, Math.round(viewport.height * (nativePixels ? viewport.deviceScaleFactor : 1)));
  await writeFile(join(evidence, `${name}.png`), bytes);
  captures.push(`${name}.png`);
  return bytes;
}

async function prepareTransientCapture(phase) {
  await assertRendererIdentity();
  await isolateOwnedPresentation(`transient/${phase}`);
  await waitFor(renderer, 'document.visibilityState==="visible"&&document.hasFocus()');
  const binding = await renderer.evaluate('({nonce:window.__materialNonce,url:location.href,width:innerWidth,height:innerHeight,deviceScaleFactor:devicePixelRatio})');
  assert.equal(binding.nonce, rendererNonce);
  return async (name) => {
    const observed = await renderer.evaluate('({nonce:window.__materialNonce,url:location.href,width:innerWidth,height:innerHeight,deviceScaleFactor:devicePixelRatio,visible:document.visibilityState==="visible",focus:document.hasFocus()})');
    const { visible, focus, ...current } = observed;
    assert.deepEqual(current, binding, 'A transient capture must retain its preflighted owned document and native viewport');
    assert.equal(visible, true);
    assert.equal(focus, true);
    const started = performance.now();
    const image = await renderer.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, captureBeyondViewport: false,
      clip: { x: 0, y: 0, width: binding.width, height: binding.height, scale: 1 / binding.deviceScaleFactor } });
    const bytes = Buffer.from(image.data, 'base64');
    assert.deepEqual(bytes.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    assert.equal(bytes.readUInt32BE(16), binding.width);
    assert.equal(bytes.readUInt32BE(20), binding.height);
    assert.ok(transientCaptures.length < 100, 'The finite transient-capture evidence queue must remain bounded');
    transientCaptures.push({ name, bytes, width: binding.width, height: binding.height });
    transientCaptureChecks.push({ phase, name, bytes: bytes.length, screenshotMs: performance.now() - started,
      format: 'lossless-png', optimizeForSpeed: true, deferredMetadataAndWrite: true });
    return bytes;
  };
}

async function resizeViewport(width, height) {
  assert.ok(Number.isInteger(width) && Number.isInteger(height) && width >= 800 && height >= 600, "The native viewport must respect the product's minimum content size");
  await isolateOwnedPresentation(`native-viewport/${width}x${height}`);
  await renderer.send("Emulation.clearDeviceMetricsOverride");
  const url = await renderer.evaluate("location.href");
  const native = await main.evaluate(`(async()=>{
    if(process.pid!==${child.pid})throw new Error('Viewport PID changed');
    const {BrowserWindow,screen}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const windows=BrowserWindow.getAllWindows().filter(window=>!window.isDestroyed()&&window.webContents.getURL()===${q(url)});
    if(windows.length!==1)throw new Error('Viewport requires one exact owned renderer URL');
    const window=windows[0];if(await window.webContents.executeJavaScript('window.__materialNonce')!==${q(rendererNonce)})throw new Error('Viewport nonce changed');
    const saved=globalThis.__materialPresentationFixture?.windows.get(window.id);if(!saved||saved.window!==window)throw new Error('Viewport original state is not owned');
    if(window.isFullScreen())window.setFullScreen(false);if(window.isMaximized())window.unmaximize();
    const before=window.getBounds(),content=window.getContentBounds(),workArea=screen.getDisplayMatching(before).workArea;
    const maxWidth=workArea.width-(before.width-content.width),maxHeight=workArea.height-(before.height-content.height);
    if(maxWidth<800||maxHeight<600)throw new Error('Display cannot fit the native minimum viewport');
    window.setContentSize(Math.min(${width},maxWidth),Math.min(${height},maxHeight));
    const fitted=window.getBounds();window.setPosition(Math.round(workArea.x+(workArea.width-fitted.width)/2),Math.round(workArea.y+(workArea.height-fitted.height)/2));
    return{pid:process.pid,windowId:window.id,url:window.webContents.getURL(),requested:{width:${width},height:${height}},workArea,content:window.getContentBounds(),bounds:window.getBounds()};
  })()`);
  await waitFor(renderer, `innerWidth===${native.content.width}&&innerHeight===${native.content.height}`, 2_500);
  const observed = await renderer.evaluate("({width:innerWidth,height:innerHeight,deviceScaleFactor:devicePixelRatio})");
  assert.equal(observed.width, native.content.width);
  assert.equal(observed.height, native.content.height);
  presentationChecks.push({ phase: "native-viewport", ...native, renderer: observed });
  await waitAnimationFrames(renderer, "native content-size settle");
  return { ...native, renderer: observed };
}

async function bounds(width, height, entry) {
  await assertRendererIdentity();
  await resizeViewport(width, height);
  await sleep(300);
  const geometry = await renderer.evaluate(`(()=>{
    const root=document.querySelector(${q(entryRoot(entry))});
    const buttons=[...root.querySelectorAll('button[data-prism-glass]')];
    const rect=element=>{const value=element.getBoundingClientRect();return{left:value.left,right:value.right,top:value.top,bottom:value.bottom,width:value.width,height:value.height}};
    const inspected=[root.querySelector('.workspace-home__signature'),root.querySelector('h1'),...buttons,
      ...root.querySelectorAll('.workspace-launch-action > strong,.conversation-empty__starter-label'),
      ...(document.querySelector('.composer')?[document.querySelector('.composer')]:[])];
    const containers=[root,...root.querySelectorAll('.workspace-home,.workspace-home__starters,.workspace-launchpad__actions,.composer-wrap,.composer')];
    const innerOverflow=containers.filter(element=>element.clientWidth>0&&element.scrollWidth>element.clientWidth+1)
      .map(element=>({tag:element.tagName,className:element.className,clientWidth:element.clientWidth,scrollWidth:element.scrollWidth,overflowX:getComputedStyle(element).overflowX}));
    const overflowDiagnostics=innerOverflow.length?containers.filter(element=>element.clientWidth>0&&element.scrollWidth>element.clientWidth+1).map(container=>({
      className:container.className,rect:rect(container),children:[container,...container.querySelectorAll('*')].map(element=>{
        const style=getComputedStyle(element),box=rect(element),parent=element.parentElement&&rect(element.parentElement);
        const pseudo=name=>{const value=getComputedStyle(element,name);return{content:value.content,display:value.display,position:value.position,width:value.width,height:value.height,left:value.left,right:value.right,inset:value.inset,transform:value.transform,overflow:value.overflow}};
        return{tag:element.tagName,className:element.className,rect:box,parent,clientWidth:element.clientWidth,scrollWidth:element.scrollWidth,
          position:style.position,display:style.display,minWidth:style.minWidth,maxWidth:style.maxWidth,width:style.width,overflowX:style.overflowX,transform:style.transform,
          before:pseudo('::before'),after:pseudo('::after')};
      })})):[];
    return{overflow:document.documentElement.scrollWidth>innerWidth+1,innerOverflow,root:rect(root),elements:inspected.map(element=>{
      const value=rect(element),hit=document.elementFromPoint(value.left+value.width/2,value.top+value.height/2);
      const visible={left:0,top:0,right:innerWidth,bottom:innerHeight};
      for(let ancestor=element.parentElement;ancestor;ancestor=ancestor.parentElement){
        const style=getComputedStyle(ancestor),box=ancestor.getBoundingClientRect();
        if(/auto|scroll|hidden|clip/.test(style.overflowX)){
          visible.left=Math.max(visible.left,box.left+ancestor.clientLeft);
          visible.right=Math.min(visible.right,box.left+ancestor.clientLeft+ancestor.clientWidth);
        }
        if(/auto|scroll|hidden|clip/.test(style.overflowY)){
          visible.top=Math.max(visible.top,box.top+ancestor.clientTop);
          visible.bottom=Math.min(visible.bottom,box.top+ancestor.clientTop+ancestor.clientHeight);
        }
      }
      return{...value,visible:!!hit&&(element===hit||element.contains(hit)),label:element.textContent.trim(),
        clipped:value.left<visible.left-1||value.right>visible.right+1||value.top<visible.top-1||value.bottom>visible.bottom+1,
        clipBounds:visible,
        textFits:element.scrollWidth<=element.clientWidth+1};}),count:buttons.length,overflowDiagnostics,
      draftField:(()=>{const field=document.querySelector('.composer > textarea:not([hidden])');if(!field)return null;const style=getComputedStyle(field);return{rect:rect(field),clientHeight:field.clientHeight,scrollHeight:field.scrollHeight,maxHeight:style.maxHeight,overflowY:style.overflowY,textLength:field.value.length}})()};
  })()`);
  if (geometry.overflowDiagnostics.length) layoutChecks.push({ phase: 'overflow-diagnostic', entry, width, height, diagnostics: geometry.overflowDiagnostics });
  assert.equal(geometry.overflow, false, q(geometry));
  assert.deepEqual(geometry.innerOverflow, [], `A home container has hidden or scrollable horizontal overflow: ${q(geometry.innerOverflow)}`);
  assert.equal(geometry.count, entry === ".workspace-launchpad" ? 2 : 3);
  for (const element of geometry.elements) {
    assert.ok(element.width > 0 && element.height > 0 && element.left >= -1 && element.right <= width + 1
      && element.top >= -1 && element.bottom <= height + 1, `Element is outside viewport: ${q(element)}`);
    assert.equal(element.visible, true, `Element is obscured: ${q(element)}`);
    assert.equal(element.clipped, false, `Element is clipped by a scrolling/overflow ancestor: ${q(element)}`);
    assert.equal(element.textFits, true, `Element text overflows: ${q(element)}`);
  }
  if (entry === ".workspace-home") {
    const styleName = await renderer.evaluate('document.documentElement.dataset.interfaceStyle');
    const layout = await renderer.evaluate(`(()=>{
      const rect=element=>{const box=element.getBoundingClientRect();return{left:box.left,right:box.right,top:box.top,bottom:box.bottom,width:box.width,height:box.height}};
      const root=document.querySelector(${q(homeRoot)});
      const title=root.querySelector('.workspace-home__title'),composer=root.querySelector('.composer'),starters=document.querySelector(${q(homeStarters)});
      const textarea=composer.querySelector('textarea');
      const context=document.querySelector('.workspace-home__context');
      const before=(first,second)=>!!(first.compareDocumentPosition(second)&Node.DOCUMENT_POSITION_FOLLOWING);
      const buttons=[...starters.querySelectorAll('button')];
      return{title:rect(title),context:context?rect(context):null,composer:rect(composer),starters:rect(starters),composerCount:document.querySelectorAll('.composer').length,
        dom:{titleBeforeComposer:before(title,composer),titleBeforeStarters:before(title,starters),composerBeforeStarters:before(composer,starters),startersBeforeComposer:before(starters,composer)},
        tabIndices:[textarea,...buttons].map(element=>element.tabIndex),positiveTabIndices:[...root.querySelectorAll('[tabindex]')].filter(element=>element.tabIndex>0).map(element=>({tag:element.tagName,tabIndex:element.tabIndex}))};
    })()`);
    assert.equal(layout.composerCount, 1, "The empty session must retain exactly one composer");
    assert.ok(layout.dom.titleBeforeComposer && layout.dom.titleBeforeStarters, `The home title must precede its actions in DOM order: ${q(layout)}`);
    assert.deepEqual(layout.tabIndices, [0, 0, 0, 0], "Composer and starters must retain their native keyboard order");
    assert.deepEqual(layout.positiveTabIndices, [], "The home must not override DOM order with positive tab indices");
    assert.ok(Math.abs(layout.composer.left - layout.starters.left) <= 1
      && Math.abs(layout.composer.right - layout.starters.right) <= 1,
    `The composer and starter actions must share both column edges: ${q(layout)}`);
    assert.ok(layout.title.bottom <= layout.composer.top, `The composer must follow the empty-session title: ${q(layout)}`);
    if (styleName === "orbit") {
      assert.equal(layout.dom.composerBeforeStarters, true, `Orbit DOM order must place the composer before its starter actions: ${q(layout)}`);
      assert.ok(layout.composer.bottom <= layout.starters.top, `Orbit starter actions must sit below the existing composer: ${q(layout)}`);
      const titleGap = layout.composer.top - layout.title.bottom;
      const starterGap = layout.starters.top - layout.composer.bottom;
      assert.ok(titleGap >= 12 && titleGap <= 104, `The title and composer must remain close with a readable gap: ${q(layout)}`);
      assert.ok(starterGap >= 12 && starterGap <= 48, `The composer and starter actions must share a compact rhythm: ${q(layout)}`);
      layoutChecks.push({ style: styleName, width, height, titleGap, starterGap, ...layout });
    } else {
      assert.equal(layout.dom.startersBeforeComposer, true, `Simple DOM order must place its starter actions before the composer: ${q(layout)}`);
      assert.ok(layout.starters.bottom <= layout.composer.top, `Simple paper actions must sit above the composer: ${q(layout)}`);
      const starterGap = layout.composer.top - layout.starters.bottom;
      assert.ok(starterGap >= 12 && starterGap <= 48, `Simple paper actions and composer must remain a compact group: ${q(layout)}`);
      layoutChecks.push({ style: styleName, width, height, starterGap, ...layout });
    }
    await verifyKeyboardOrder(styleName, width, height);
  }
  return geometry;
}

async function settingsState() {
  return renderer.evaluate(`(()=>{
    const describe=element=>{if(!element)return null;const r=element.getBoundingClientRect(),style=getComputedStyle(element);
      const x=Math.max(0,Math.min(innerWidth-1,r.left+r.width/2)),y=Math.max(0,Math.min(innerHeight-1,r.top+r.height/2));
      const hit=document.elementFromPoint(x,y);return{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height,
        display:style.display,visibility:style.visibility,reachable:!!hit&&(hit===element||element.contains(hit)),
        hit:hit?{tag:hit.tagName,className:hit.className,text:hit.textContent.trim().slice(0,80)}:null};};
    const workspace=document.querySelector('.settings-workspace');return{
      viewport:{width:innerWidth,height:innerHeight,scrollX,scrollY},visibility:document.visibilityState,focused:document.hasFocus(),
      style:document.documentElement.dataset.interfaceStyle,section:document.querySelector('.settings-content__header h2')?.textContent.trim(),
      entry:describe(document.querySelector('.app-topbar button[aria-label="打开设置"],.orbit-tool-rail button[data-orbit-action="settings"]')),
      workspace:describe(workspace),close:describe(document.querySelector('.settings-content__header button[aria-label="关闭设置"]')),
      appearanceOptions:workspace?.querySelectorAll('.interface-style-option').length??0};})()`);
}

async function openSettings(section = 'appearance') {
  await assertRendererIdentity();
  await renderer.send('Page.bringToFront');
  const check = { stage, requestedSection: section ?? null, before: await settingsState() };
  settingsChecks.push(check);
  try {
    if (!check.before.workspace)
      await pointerClick(renderer, `document.querySelector('.app-topbar button[aria-label="\u6253\u5f00\u8bbe\u7f6e"],.orbit-tool-rail button[data-orbit-action="settings"]')`);
    await waitFor(renderer, `(()=>{const element=document.querySelector('.settings-workspace');if(!element)return false;
      const r=element.getBoundingClientRect(),style=getComputedStyle(element);return r.width>0&&r.height>0
        &&r.left<innerWidth&&r.right>0&&r.top<innerHeight&&r.bottom>0&&style.display!=='none'&&style.visibility==='visible';})()`);
    check.opened = await settingsState();
    if (section === 'appearance') {
      await pointerClick(renderer, `[...document.querySelectorAll('.settings-nav__item')].find(button=>button.textContent.trim()==='外观与语言')`);
      await waitFor(renderer, `document.querySelector('.settings-content__header h2')?.textContent.trim()==='外观与语言'
        &&Boolean(document.querySelector('.interface-style-options'))`);
    }
    check.ready = await settingsState();
  } catch (error) {
    check.failure = String(error.stack || error);
    check.failed = await settingsState().catch(() => null);
    throw error;
  }
}

async function closeSettings() {
  await pointerClick(renderer, `document.querySelector('.settings-content__header button[aria-label="\u5173\u95ed\u8bbe\u7f6e"]')`);
  await waitFor(renderer, '!document.querySelector(".settings-workspace")');
}

async function setStaticBackground(next) {
  await openSettings('appearance');
  const selector = `[...document.querySelectorAll('.settings-row')].find(row=>row.querySelector('span')?.textContent.trim()==='\u5149\u8f68\uff1a\u9759\u6001\u80cc\u666f')?.querySelector('input[type="checkbox"]')`;
  if (!await renderer.evaluate(`Boolean(${selector})`))
    await pointerClick(renderer, `[...document.querySelectorAll('.settings-nav__item')].find(button=>button.textContent.trim()==='\u5916\u89c2\u4e0e\u8bed\u8a00')`);
  await waitFor(renderer, `Boolean(${selector})`);
  if (await renderer.evaluate(`(${selector}).checked!==${next}`)) await pointerClick(renderer, selector);
  await waitFor(renderer, `(async()=>document.documentElement.dataset.orbitBackground===${q(next ? "static" : "dynamic")}
    &&(await window.mingshen.getUiPreferences()).orbitStaticBackground===${next})()`);
  await closeSettings();
}

async function allowSyntheticActionPower() {
  if (powerFixtureInstalled) return;
  await assertRendererIdentity();
  actionPower = { actual: await renderer.evaluate('window.mingshen.getScenePowerState()'), synthetic: true, nativeEventsSuppressed: true };
  assertIdentity(await main.evaluate(identityExpression));
  powerFixtureInstalled = true;
  await main.evaluate(`(()=>{
    if(process.pid!==${child.pid})throw new Error('Action power ownership changed');
    const monitor=process.getBuiltinModule('module').createRequire(${requireBase})('electron').powerMonitor;
    const original=new Map(),suppressed=new Map(),events=[],changed=[];
    const names={'speed-limit-change':'onSpeed','thermal-state-change':'onThermal','on-ac':'onAc','on-battery':'onBattery'};
    const record=(source,type,args)=>{events.push({source,type,limit:args[0]?.limit,state:args[0]?.state});if(events.length>64)events.shift()};
    for(const [type,name]of Object.entries(names)){
      const listeners=monitor.listeners(type);if(listeners.length!==1||listeners[0].name!==name)throw new Error('Unexpected product power listeners: '+type);
      original.set(type,listeners);
    }
    const fixture={events,restored:false,emit:(type,...args)=>{
      if(!(type in names)||fixture.restored)throw new Error('Invalid controlled power event');
      record('fixture',type,args);for(const listener of original.get(type))listener.apply(monitor,args);
    },restore:()=>{if(fixture.restored)return;for(const type of changed){const listeners=original.get(type),observer=suppressed.get(type);
      if(observer)monitor.removeListener(type,observer);for(const listener of listeners){monitor.removeListener(type,listener);monitor.on(type,listener)}}fixture.restored=true;}};
    globalThis.__materialPowerFixture=fixture;
    for(const[type,listeners]of original){changed.push(type);for(const listener of listeners)monitor.removeListener(type,listener);
      const observer=(...args)=>record('host-suppressed',type,args);suppressed.set(type,observer);monitor.on(type,observer);}
    fixture.emit('speed-limit-change',{limit:100});fixture.emit('thermal-state-change',{state:'nominal'});fixture.emit('on-ac');return true;
  })()`);
  actionPower.simulated = await renderer.evaluate('window.mingshen.getScenePowerState()');
  assert.ok(actionPower.simulated.allowed || actionPower.simulated.backdropBudget === "full");
}

async function style(next, entry) {
  assert.equal(activeRecording, undefined, "Do not switch style while recording an owned renderer");
  if (await renderer.evaluate("document.documentElement.dataset.interfaceStyle") === next) return;
  await openSettings('appearance');
  await pointerClick(renderer, `document.querySelector('.interface-style-option[data-interface-style="${next}"]')`);
  await waitFor(renderer, `window.mingshen.getUiPreferences().then(value=>value.interfaceStyle===${q(next)})`);
  const marker = randomUUID();
  await renderer.evaluate(`window.__materialOldDocument=${q(marker)};true`);
  await pointerClick(renderer, 'document.querySelector(".interface-style-apply")');
  rendererVerified = false;
  await bindRenderer(marker);
  await waitFor(renderer, `document.documentElement.dataset.interfaceStyle===${q(next)}&&Boolean(document.querySelector(${q(entry)}))`);
}

async function theme(next) {
  if (await renderer.evaluate("document.documentElement.dataset.theme") !== next)
    await pointerClick(renderer, `document.querySelector('.app-topbar button[aria-label="\u5207\u6362\u5230\u65e5\u95f4\u4e3b\u9898"],.app-topbar button[aria-label="\u5207\u6362\u5230\u591c\u95f4\u4e3b\u9898"]')`);
  await waitFor(renderer, `document.documentElement.dataset.theme===${q(next)}`);
  await sleep(700);
  await waitFor(renderer, '!document.documentElement.dataset.v9Transition', 5_000);
  await waitAnimationFrames(renderer, `${next} theme transition completion`);
  settingsChecks.push({ phase: 'theme-transition-ready', requested: next,
    observed: await renderer.evaluate(`({theme:document.documentElement.dataset.theme,
      transitionMarker:document.documentElement.dataset.v9Transition||null,
      runningAnimations:document.getAnimations().filter(animation=>animation.playState==='running').map(animation=>({
        name:animation.animationName||animation.transitionProperty,pseudoElement:animation.effect?.pseudoElement||null,
        target:animation.effect?.target?.className}))})`) });
}

async function move(selector, fraction) {
  await assertRendererIdentity();
  await renderer.send("Page.bringToFront");
  await waitFor(renderer, 'document.visibilityState==="visible"');
  const point = await renderer.evaluate(`(()=>{
    const element=document.querySelector(${q(selector)}),r=element.getBoundingClientRect();
    const x=r.left+r.width*${fraction},y=r.top+r.height*.43,hit=document.elementFromPoint(x,y);
    window.__materialPointerCleanup?.();
    const trace=[];window.__materialPointerTrace=trace;
    const record=value=>{trace.push({at:performance.now(),...value});if(trace.length>80)trace.shift()};
    const events=['pointermove','pointerout','pointerleave','pointercancel','blur','focus','visibilitychange'];
    const listener=event=>record({type:event.type,target:event.target?.className,targetTag:event.target?.tagName,
      intendedTarget:event.target===element||(event.target instanceof Node&&element.contains(event.target)),
      relatedTarget:event.relatedTarget?.className,relatedTag:event.relatedTarget?.tagName,x:event.clientX,y:event.clientY,
      visibility:document.visibilityState,focus:document.hasFocus()});
    for(const event of events)window.addEventListener(event,listener,true);
    const observer=new MutationObserver(records=>{for(const mutation of records)record({type:'attribute',
      name:mutation.attributeName,target:mutation.target.className,value:mutation.target.getAttribute(mutation.attributeName)})});
    for(let ancestor=element;ancestor;ancestor=ancestor.parentElement)observer.observe(ancestor,{attributes:true,
      attributeFilter:['data-prism-glass','data-prism-shell','data-workspace-home','data-run-state',
        'data-interface-style','data-motion','data-page-visible','data-theme','class','style','hidden','inert','disabled']});
    window.__materialPointerCleanup=()=>{observer.disconnect();for(const event of events)window.removeEventListener(event,listener,true)};
    return{x,y,reachable:!!hit&&(hit===element||element.contains(hit)),
      hit:{tag:hit?.tagName,className:hit?.className,text:hit?.textContent?.trim().slice(0,80)},
      rect:{left:r.left,top:r.top,width:r.width,height:r.height}};
  })()`);
  assert.equal(point.reachable, true, "Material pointer position is obscured");
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none" });
  await waitFor(renderer, `(()=>{const element=document.querySelector(${q(selector)});if(!element||document.visibilityState!=='visible'||!element.matches(':hover'))return false;
    const root=document.documentElement,enabled=element.matches('[data-prism-shell],[data-prism-glass],.creative-template')&&root.dataset.interfaceStyle==='orbit'&&root.dataset.motion!=='off'
      &&matchMedia('(hover: hover) and (pointer: fine)').matches&&!matchMedia('(prefers-reduced-motion: reduce)').matches
      &&!matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)').matches;
    if(enabled&&(!element.hasAttribute('data-prism-lit')||element.style.getPropertyValue('--prism-x')!==${q(`${Math.round(point.x - point.rect.left)}px`)}
      ||element.style.getPropertyValue('--prism-y')!==${q(`${Math.round(point.y - point.rect.top)}px`)}))return false;
    return !element.getAnimations({subtree:true}).some(animation=>animation.playState==='running'&&Number.isFinite(animation.effect?.getComputedTiming().endTime));})()`);
  await waitAnimationFrames(renderer, "material visual settle");
  return point;
}

async function material(selector, groupSelector) {
  return renderer.evaluate(`(()=>{
    const element=document.querySelector(${q(selector)}),style=getComputedStyle(element),before=getComputedStyle(element,'::before'),after=getComputedStyle(element,'::after');
    return{lit:element.hasAttribute('data-prism-lit'),x:element.style.getPropertyValue('--prism-x'),y:element.style.getPropertyValue('--prism-y'),hovered:element.matches(':hover'),
      runtime:{visibility:document.visibilityState,focus:document.hasFocus(),root:{...document.documentElement.dataset},
        finePointer:matchMedia('(hover: hover) and (pointer: fine)').matches,
        reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,
        flatMaterial:matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)').matches},
      pointerTrace:[...window.__materialPointerTrace||[]],
      groupTargets:${groupSelector ? `[...document.querySelectorAll(${q(groupSelector)})].map(target=>({lit:target.hasAttribute('data-prism-lit'),x:target.style.getPropertyValue('--prism-x'),y:target.style.getPropertyValue('--prism-y')}))` : "[]"},
      activeTargets:[...document.querySelectorAll('[data-prism-lit]')].map(target=>({target:target===element,
        tag:target.tagName,className:target.className,x:target.style.getPropertyValue('--prism-x'),y:target.style.getPropertyValue('--prism-y')})),
      backgroundImage:style.backgroundImage,backgroundColor:style.backgroundColor,backdropFilter:style.backdropFilter,
      boxShadow:style.boxShadow,before:{display:before.display,opacity:before.opacity,transition:before.transitionDuration},
      after:{display:after.display,opacity:after.opacity},focusVisible:element.matches(':focus-visible'),outlineStyle:style.outlineStyle,outlineWidth:style.outlineWidth};
  })()`);
}

async function pixelDifference(first, second, rect) {
  const metadata = await sharp(first).metadata();
  const left = Math.max(0, Math.ceil(rect.left + 5));
  const top = Math.max(0, Math.ceil(rect.top + 5));
  const width = Math.min(metadata.width - left, Math.floor(rect.width - 10));
  const height = Math.min(metadata.height - top, Math.floor(rect.height - 10));
  assert.ok(width > 10 && height > 10, "Material screenshot crop is empty");
  const crop = { left, top, width, height };
  const firstPixels = await sharp(first).extract(crop).removeAlpha().raw().toBuffer();
  const secondPixels = await sharp(second).extract(crop).removeAlpha().raw().toBuffer();
  assert.equal(firstPixels.length, secondPixels.length);
  let changed = 0;
  let absoluteDelta = 0;
  let maxDelta = 0;
  for (let index = 0; index < firstPixels.length; index += 3) {
    const red = Math.abs(firstPixels[index] - secondPixels[index]);
    const green = Math.abs(firstPixels[index + 1] - secondPixels[index + 1]);
    const blue = Math.abs(firstPixels[index + 2] - secondPixels[index + 2]);
    const delta = Math.max(red, green, blue);
    if (delta >= 3) changed++;
    maxDelta = Math.max(maxDelta, delta);
    absoluteDelta += red + green + blue;
  }
  return { crop, changedPixels: changed, pixelCount: width * height, changedRatio: changed / (width * height),
    meanChannelDelta: absoluteDelta / firstPixels.length, maxDelta };
}

async function edgePixelDifference(first, second, rect) {
  const metadata = await sharp(first).metadata();
  const left = Math.max(0, Math.ceil(rect.left));
  const top = Math.max(0, Math.ceil(rect.top));
  const width = Math.min(metadata.width - left, Math.floor(rect.width) - 1);
  const height = Math.min(metadata.height - top, Math.floor(rect.height) - 1);
  assert.ok(width > 10 && height > 10, "The selection edge screenshot crop is empty");
  const crop = { left, top, width, height };
  const firstPixels = await sharp(first).extract(crop).removeAlpha().raw().toBuffer();
  const secondPixels = await sharp(second).extract(crop).removeAlpha().raw().toBuffer();
  assert.equal(firstPixels.length, secondPixels.length);
  let pixelCount = 0;
  let changedPixels = 0;
  let absoluteDelta = 0;
  let maxDelta = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x >= 4 && x < width - 4 && y >= 4 && y < height - 4) continue;
      const index = (y * width + x) * 3;
      const deltas = [0, 1, 2].map((channel) => Math.abs(firstPixels[index + channel] - secondPixels[index + channel]));
      const delta = Math.max(...deltas);
      pixelCount++;
      if (delta >= 3) changedPixels++;
      maxDelta = Math.max(maxDelta, delta);
      absoluteDelta += deltas.reduce((sum, value) => sum + value, 0);
    }
  }
  return { crop, edgeBand: 4, pixelCount, changedPixels, changedRatio: changedPixels / pixelCount,
    meanChannelDelta: absoluteDelta / (pixelCount * 3), maxDelta };
}

async function verifyPointerCard(entry, styleName, themeName, cardIndex) {
  const selector = `${entryCards(entry)}:nth-child(${cardIndex})`;
  const suffix = cardIndex === 1 ? "" : `-card-${cardIndex}`;
  const pointA = await move(selector, 0.22);
  const firstState = await material(selector, entryCards(entry));
  const first = await capture(`${styleName}-${themeName}-${entry.slice(1)}${suffix}-pointer-left`);
  const pointB = await move(selector, 0.78);
  const secondState = await material(selector, entryCards(entry));
  const second = await capture(`${styleName}-${themeName}-${entry.slice(1)}${suffix}-pointer-right`);
  const litCards = secondState.groupTargets;
  const check = { entry, style: styleName, theme: themeName, cardIndex, pointA, pointB, firstState, secondState, litCards, status: "checking" };
  pixelChecks.push(check);
  assert.deepEqual(pointA.rect, pointB.rect, "Pointer movement changed the material button dimensions");
  const pixels = await pixelDifference(first, second, pointA.rect);
  check.pixels = pixels;
  if (styleName === "orbit") {
    assert.equal(firstState.lit, true, q(firstState));
    assert.equal(secondState.lit, true, q(secondState));
    assert.notEqual(firstState.x, secondState.x, "Pointer local x was not updated on the same button");
    for (const [point, state] of [[pointA, firstState], [pointB, secondState]]) {
      assert.equal(state.x, `${Math.round(point.x - point.rect.left)}px`, "Pointer local x differs from the dispatched mouse position");
      assert.equal(state.y, `${Math.round(point.y - point.rect.top)}px`, "Pointer local y differs from the dispatched mouse position");
    }
    for (const [index, card] of litCards.entries()) {
      assert.equal(card.lit, index === cardIndex - 1, "Only the card under the pointer may retain a hotspot");
      if (index !== cardIndex - 1) {
        assert.equal(card.x, "", "An unhovered card retained local pointer x");
        assert.equal(card.y, "", "An unhovered card retained local pointer y");
      }
    }
    assert.ok(pixels.changedPixels >= 100 && pixels.changedRatio >= 0.02 && pixels.maxDelta >= 5,
      `The same glass button must visibly respond at two pointer positions: ${q(pixels)}`);
  } else {
    assert.equal(firstState.lit, false);
    assert.equal(secondState.lit, false);
    assert.equal(firstState.x, "");
    assert.equal(secondState.x, "");
    assert.ok(pixels.changedRatio < 0.005, `Simple style unexpectedly moves material pixels: ${q(pixels)}`);
    for (const card of litCards) {
      assert.equal(card.lit, false);
      assert.equal(card.x, "");
      assert.equal(card.y, "");
    }
  }
  check.status = "passed";
}

async function verifyPointer(entry, styleName, themeName) {
  const count = await renderer.evaluate(`document.querySelectorAll(${q(entryCards(entry))}).length`);
  assert.equal(count, entry === ".workspace-launchpad" ? 2 : 3);
  for (let cardIndex = 1; cardIndex <= count; cardIndex++) {
    try { await verifyPointerCard(entry, styleName, themeName, cardIndex); }
    catch (error) {
      await assertRendererBuildOwner();
      const failure = { stage, entry, style: styleName, theme: themeName, cardIndex, error: String(error.stack || error) };
      scenarioFailures.push(failure);
      console.error(`Independent card failure: ${q(failure)}`);
    }
  }
}

async function key(keyName, code, virtualKey, modifiers = 0) {
  await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: keyName, code, windowsVirtualKeyCode: virtualKey, modifiers,
    ...(keyName === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {}) });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: keyName, code, windowsVirtualKeyCode: virtualKey, modifiers });
}

async function focusByKeyboard(selector) {
  for (let attempt = 0; attempt < 80; attempt++) {
    await key("Tab", "Tab", 9, 8);
    if (await renderer.evaluate(`document.activeElement===document.querySelector(${q(selector)})`)) break;
  }
  assert.equal(await renderer.evaluate(`document.activeElement===document.querySelector(${q(selector)})`), true, "Keyboard traversal did not return to starter button");
  assert.equal((await material(selector)).focusVisible, true, "Keyboard-focused starter has no focus-visible state");
}

async function verifyKeyboardOrder(styleName, width, height) {
  const expected = styleName === "orbit"
    ? ["composer", "starter-0", "starter-1", "starter-2"]
    : ["starter-0", "starter-1", "starter-2", "composer"];
  if (styleName === "orbit") await pointerClick(renderer, 'document.querySelector(".composer textarea")');
  else await focusByKeyboard(homeFirstCard);
  const sequence = [];
  const traversal = [];
  for (let attempt = 0; attempt < 80; attempt++) {
    const active = await renderer.evaluate(`(()=>{
      const element=document.activeElement,root=document.querySelector(${q(homeRoot)});
      const index=[...document.querySelectorAll(${q(`${homeStarters} > button`)})].indexOf(element);
      return{identity:element===root.querySelector('.composer textarea')?'composer':index>=0?'starter-'+index:null,
        tag:element?.tagName,label:element?.getAttribute('aria-label')||element?.textContent?.trim().slice(0,100)};
    })()`);
    traversal.push(active);
    if (active.identity) {
      sequence.push(active.identity);
      assert.equal(active.identity, expected[sequence.length - 1],
        `Forward Tab traversal must follow the visual home order: ${q({ styleName, width, height, expected, sequence, traversal })}`);
      if (sequence.length === expected.length) break;
    }
    await key("Tab", "Tab", 9);
  }
  assert.deepEqual(sequence, expected, "All home actions must be reachable in native forward Tab order");
  keyboardChecks.push({ style: styleName, width, height, expected, sequence, traversal });
}

async function exerciseStarter(styleName, name = styleName) {
  const selector = homeFirstCard;
  const seed = `Existing ${styleName} draft - preserve this text.`;
  const composerToken = randomUUID();
  await renderer.evaluate(`window.__materialComposerIdentity={token:${q(composerToken)},element:document.querySelector('.composer textarea')};true`);
  await pointerClick(renderer, 'document.querySelector(".composer textarea")');
  await key("a", "KeyA", 65, 2);
  await renderer.send("Input.insertText", { text: seed });
  const originalMessages = await renderer.evaluate(`window.mingshen.getSessionMessages(${q(sessionId)})`);
  assert.equal(originalMessages.length, 0, "Empty home already has transcript messages");
  activeRecording?.mark("pointer starter appends to the existing draft and focuses composer");
  await pointerClick(renderer, `document.querySelector(${q(selector)})`);
  await waitFor(renderer, `document.querySelector('.composer textarea').value.startsWith(${q(`${seed}\n\n`)})&&document.activeElement===document.querySelector('.composer textarea')`);
  const afterPointer = await renderer.evaluate('document.querySelector(".composer textarea").value');
  assert.equal(await renderer.evaluate(`window.__materialComposerIdentity.token===${q(composerToken)}&&window.__materialComposerIdentity.element===document.querySelector('.composer textarea')`),
    true, "Pointer starter activation must retain the existing composer textarea");
  const prompt = afterPointer.slice(seed.length + 2);
  assert.ok(prompt.length > 10, "Starter did not append its prompt");
  if (activeRecording) await sleep(400);
  activeRecording?.mark("keyboard traversal exposes the starter focus outline");
  await focusByKeyboard(selector);
  const focusState = await material(selector);
  assert.notEqual(focusState.outlineStyle, "none", "Keyboard starter focus has no outline");
  assert.ok(parseFloat(focusState.outlineWidth) >= 1, "Keyboard starter outline is not visible");
  await capture(`${name}-starter-keyboard-focus`);
  if (activeRecording) await sleep(400);
  activeRecording?.mark("Enter appends the starter again without sending");
  await key("Enter", "Enter", 13);
  const expected = `${afterPointer}\n\n${prompt}`;
  await waitFor(renderer, `document.querySelector('.composer textarea').value===${q(expected)}&&document.activeElement===document.querySelector('.composer textarea')`);
  await waitFor(renderer, `window.mingshen.getComposerDraft(${q(sessionId)}).then(value=>value?.text===${q(expected)})`);
  assert.equal(await renderer.evaluate(`window.__materialComposerIdentity.token===${q(composerToken)}&&window.__materialComposerIdentity.element===document.querySelector('.composer textarea')`),
    true, "Keyboard starter activation must retain the existing composer textarea");
  assert.deepEqual(await renderer.evaluate(`window.mingshen.getSessionMessages(${q(sessionId)})`), originalMessages);
  const sendCount = await main.evaluate("globalThis.__materialFixtureSendCount");
  assert.equal(sendCount, 0, "A starter must not call chat:send");
  if (activeRecording) await sleep(400);
  passed.push(`${styleName}: pointer and keyboard starter activation preserve/append the existing draft, focus the composer, persist text, and send nothing.`);
}

async function clearDraft() {
  await pointerClick(renderer, 'document.querySelector(".composer textarea")');
  await key("a", "KeyA", 65, 2);
  await key("Backspace", "Backspace", 8);
  await waitFor(renderer, 'document.querySelector(".composer textarea").value===""');
  await waitFor(renderer, `window.mingshen.getComposerDraft(${q(sessionId)}).then(value=>!value?.text)`);
}

async function setMedia(features) {
  await renderer.send("Emulation.setEmulatedMedia", { features: [
    { name: "prefers-reduced-motion", value: "no-preference" },
    { name: "prefers-reduced-transparency", value: "no-preference" },
    { name: "prefers-contrast", value: "no-preference" },
    { name: "forced-colors", value: "none" },
    ...features,
  ].filter((feature, index, list) => list.findLastIndex((item) => item.name === feature.name) === index) });
  await sleep(150);
}

async function fallback(label, features, fullyFlat) {
  const selector = homeFirstCard;
  await setMedia(features);
  const point = await move(selector, 0.2);
  const first = await capture(`orbit-${label}-left`);
  await move(selector, 0.8);
  const second = await capture(`orbit-${label}-right`);
  const state = await material(selector);
  const pixels = await pixelDifference(first, second, point.rect);
  assert.equal(state.lit, false, `${label}: pointer light remains enabled`);
  assert.equal(state.x, "", `${label}: retained local pointer coordinates`);
  assert.ok(state.before.display === "none" || state.before.opacity === "0", `${label}: moving glare is visible`);
  assert.ok(pixels.changedRatio < 0.005, `${label}: flat/static button pixels move with pointer: ${q(pixels)}`);
  if (fullyFlat) {
    assert.equal(state.backgroundImage, "none", `${label}: material background was not flattened`);
    assert.equal(state.backdropFilter, "none", `${label}: backdrop blur remains enabled`);
    assert.equal(state.boxShadow, "none", `${label}: material shadow remains enabled`);
    assert.equal(state.before.display, "none", `${label}: glare layer remains displayed`);
    assert.equal(state.after.display, "none", `${label}: prismatic rim remains displayed`);
  }
  fallbacks.push({ label, features, fullyFlat, state, pixels });
}

async function beginRecording(name) {
  await assertRendererIdentity();
  assert.equal(activeRecording, undefined);
  activeRecording = await startRendererScreencast(renderer, { directory: evidence, name, isVerified: () => rendererVerified });
}

async function endRecording() {
  if (!activeRecording) return;
  const recording = activeRecording;
  activeRecording = undefined;
  const result = await recording.stop();
  recordings.push(result);
  assert.equal(result.success, true, `Renderer screencast failed: ${q(result)}`);
  const path = join(evidence, `${result.name}.gif`);
  await sharp(result.encoded.path, { animated: true }).gif({ effort: 1 }).toFile(path);
  const metadata = await sharp(path, { animated: true }).metadata();
  assert.ok(metadata.pages >= 2, "GIF must contain multiple real renderer frames");
  assert.equal(metadata.pages, metadata.delay?.length, "GIF frame delays are missing");
  result.gif = { path, pages: metadata.pages, width: metadata.width, frameHeight: metadata.pageHeight,
    durationMs: metadata.delay.reduce((sum, delay) => sum + delay, 0) };
}

try {
  await mkdir(evidence, { recursive: true });
  const env = await isolatedEnvironment(temporary);
  const mainPort = await freePort();
  rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  child = spawn(executable, [`--inspect-brk=${mainPort}`, ".", `--remote-debugging-port=${rendererPort}`,
    ...(requestedDeviceScaleFactor === 1 ? ["--force-device-scale-factor=1"] : []),
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`, "--host-resolver-rules=MAP * ~NOTFOUND",
    "--proxy-server=http://127.0.0.1:1", "--proxy-bypass-list=<-loopback>", "--disable-background-networking",
    "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling", "--disable-features=CalculateNativeWinOcclusion"],
  { cwd: resolve("apps/desktop"), env, windowsHide: true, stdio: "ignore" });
  childExited = new Promise((done) => {
    child.once("error", (error) => done({ error: String(error) }));
    child.once("exit", (code, signal) => done({ code, signal }));
  });
  stage = "verify isolated startup and block network";
  await assertOwnedListener(mainPort, true);
  main = await connect(mainPort, "main");
  await assertOwnedListener(mainPort);
  const paused = main.waitEvent("Debugger.paused");
  await main.send("Debugger.enable");
  await main.send("Runtime.runIfWaitingForDebugger");
  pausedFrameId = (await paused).callFrames[0].callFrameId;
  const startup = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId,
    returnByValue: true, expression: identityExpression });
  assert.ok(!startup.exceptionDetails && startup.result.value, "Could not inspect isolated startup");
  startupIdentity = startup.result.value;
  assertIdentity(startupIdentity, "paused-loader");
  startupVerified = true;
  const guard = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId, returnByValue: true, expression: `(()=>{
    if(process.pid!==${child.pid})throw new Error('Inspector process ownership changed');
    const builtin=process.getBuiltinModule.bind(process),{app}=builtin('module').createRequire(${requireBase})('electron');
    const deny=()=>{throw new Error('Material fixture blocks all network')};
    globalThis.fetch=()=>Promise.reject(new Error('Material fixture blocks all network'));
    for(const name of ['http','https']){const value=builtin(name);value.request=value.get=deny}
    const net=builtin('net');net.connect=net.createConnection=net.Socket.prototype.connect=deny;
    builtin('tls').connect=deny;
    for(const name of ['dns','dns/promises']){const value=builtin(name);for(const key of Object.keys(value))
      if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny}
    builtin('module').syncBuiltinESMExports();
    app.on('session-created',session=>session.webRequest.onBeforeRequest(
      {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
    return true;
  })()` });
  assert.ok(!guard.exceptionDetails && guard.result.value, "Could not install startup network isolation");
  networkGuardInstalled = true;
  workers = createOwnedWorkerDebugger({
    client: main,
    verify: () => {
      assert.ok(startupVerified && networkGuardInstalled, "Owned Worker debugger requires verified isolated startup");
      assertIdentity(startupIdentity, "paused-loader");
    },
    receipt: workerDebugger,
    onFailure: (error) => { workerFailure = String(error); errors.push(workerFailure); },
  });
  main.onClose(() => workers.connectionClosed());
  await workers.enable();
  await main.send("Runtime.enable");
  await main.send("Debugger.resume");
  pausedFrameId = undefined;
  await main.send("Debugger.disable");
  await assertOwnedListener(rendererPort, true);
  renderer = await connect(rendererPort, "renderer");
  identity = await main.evaluate(identityExpression);
  assertIdentity(identity);
  mainVerified = true;
  await bindRenderer();
  await waitFor(renderer, "Boolean(window.mingshen?.getAppInfo)");
  identity.version = await renderer.evaluate("window.mingshen.getAppInfo().then(value=>value.version)");
  assert.equal(identity.version, version);
  await resizeViewport(1440, 900);
  await setMedia([]);
  stage = "first-run agreements and synthetic model";
  await acceptPolicies(renderer);
  await renderer.evaluate(`(async()=>{
    const provider=await window.mingshen.createProvider({name:'Material fixture provider',baseUrl:'http://127.0.0.1:1/v1',
      protocol:'openai_responses',authMode:'bearer',apiKey:'synthetic-material-only',keyLabel:'Fixture',neverReveal:true});
    const model=await window.mingshen.createModel({providerId:provider.id,modelId:'material-fixture',displayName:'Material fixture model',
      contextWindow:128000,maxOutputTokens:4096,inputModalities:['text','image'],toolCalls:false,parallelToolCalls:false,
      reasoningLevels:['low','medium','high'],anthropicNoneBehavior:'disabled'});
    return{providerId:provider.id,modelId:model.models[0].id};
  })()`);
  await reload(".workspace-launchpad");
  await setMedia([]);
  requestGuardsInstalled = true;
  await main.evaluate(`(()=>{
    if(process.pid!==${child.pid})throw new Error('Main process ownership changed');
    const {ipcMain}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const handlers=ipcMain._invokeHandlers;
    for(const channel of ['chat:send','image-studio:generate'])
      if(typeof handlers.get(channel)!=='function')throw new Error('Missing guarded IPC handler: '+channel);
    globalThis.__materialFixtureSendCount=0;
    globalThis.__materialFixtureImageCount=0;
    handlers.set('chat:send',()=>{globalThis.__materialFixtureSendCount++;throw new Error('Material fixture forbids sending chat')});
    handlers.set('image-studio:generate',()=>{globalThis.__materialFixtureImageCount++;throw new Error('Material fixture forbids image generation')});
    return true;
  })()`);
  if (visualUpgradeOnly) {
    sessionId = await runVisualUpgradeEffects({
      renderer, main, verifyMain: async () => assertIdentity(await main.evaluate(identityExpression)),
      verifyRenderer: assertRendererBuildOwner, requireBase, pid: child.pid, temporary,
      capture, prepareTransientCapture, pointerClick, waitFor, sleep, key, style, theme, bounds, setMedia,
      openSettings, closeSettings, setStaticBackground, reload, pixelDifference,
      allowSyntheticActionPower, beginRecording, endRecording,
      present: isolateOwnedPresentation, resizeViewport,
      setStage: (next) => { stage = next; }, receipt: visualUpgradeChecks, cubesGeometryOnly,
    });
    assert.equal(visualUpgradeChecks.finished, true, 'Focused visual-upgrade helper did not finish');
    assert.deepEqual(visualUpgradeChecks.failures, [], 'All focused visual-upgrade cases must pass');
    if (cubesGeometryOnly) {
      assert.equal(visualUpgradeChecks.cubeGeometry.length, 8, 'Reference geometry must survive full, battery, constrained, reduced-motion and native wide/narrow roundtrips');
      assert.equal(visualUpgradeChecks.controlled.length, 1, 'The geometry focus retains one trusted two-position native Cubes pixel-response case');
      assert.equal(visualUpgradeChecks.geometryPointerLatencyMs.length, 2);
      passed.push('Fixed reference-size Cubes preserve actual painted and native compositor pitch through power, accessibility and native viewport roundtrips; trusted pointer pixels and latency are recorded.');
    } else {
      assert.equal(visualUpgradeChecks.baseline.length, 7, 'The actual-power phase covers persistent cross-surface Orbit, Cubes palettes, native Gooey controls, first-folder keyboard traversal and the natural five-scene shuffle');
      assert.equal(visualUpgradeChecks.controlled.length, 7, 'The controlled phase covers persistent Orbit battery/constraints/opt-outs, natural title samples, Cubes response, one selected studio scene, reduced motion and renderer recording');
      assert.equal(visualUpgradeChecks.titleSamples.length, 2, 'Both themes must provide natural changing-title samples');
      passed.push('Focused actual-host and separately labelled controlled-power visual-upgrade cases passed; the legacy material matrix was not run in this invocation.');
    }
  } else {
  stage = "static background preference for attributable material pixels";
  await openSettings();
  const staticBackgroundCheckbox = `[...document.querySelectorAll('.settings-row')].find(row=>row.querySelector('span')?.textContent.trim()==='\u5149\u8f68\uff1a\u9759\u6001\u80cc\u666f')?.querySelector('input[type="checkbox"]')`;
  await waitFor(renderer, `Boolean(${staticBackgroundCheckbox})`);
  if (!await renderer.evaluate(`(${staticBackgroundCheckbox}).checked`)) await pointerClick(renderer, staticBackgroundCheckbox);
  await waitFor(renderer, '(async()=>document.documentElement.dataset.orbitBackground==="static"&&(await window.mingshen.getUiPreferences()).orbitStaticBackground===true)()');
  staticBackdrop = await renderer.evaluate(`window.mingshen.getUiPreferences().then(preferences=>({
    requested:true,checked:(${staticBackgroundCheckbox}).checked,persisted:preferences.orbitStaticBackground,
    runtime:document.documentElement.dataset.orbitBackground}))`);
  assert.deepEqual(staticBackdrop, { requested: true, checked: true, persisted: true, runtime: "static" });
  await closeSettings();
  if (!workbenchOnly) {
  for (const styleName of ["simple", "orbit"]) {
    stage = `${styleName} natural launchpad matrix`;
    await style(styleName, ".workspace-launchpad");
    for (const themeName of ["night", "day"]) {
      await theme(themeName);
      for (const [width, height] of [[1440, 900], [800, 600]]) {
        const geometry = await bounds(width, height, ".workspace-launchpad");
        await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 80, button: "none" });
        await capture(`${styleName}-${themeName}-workspace-launchpad-${width}x${height}`);
        matrix.push({ entry: "launchpad", style: styleName, theme: themeName, width, height, geometry });
      }
      await bounds(1440, 900, ".workspace-launchpad");
      await verifyPointer(".workspace-launchpad", styleName, themeName);
    }
  }
  passed.push("The natural no-session launchpad is rendered in Simple/Orbit, day/night, wide/compact; every action and heading fits and is unobscured.");
  }
  await style("orbit", ".workspace-launchpad");
  await theme("night");
  await resizeViewport(1440, 900);
  await allowSyntheticActionPower();
  if (!materialRepairOnly) {
  await runWorkbenchActionEffects({
    renderer, capture, pointerClick, waitFor, sleep, setStaticBackground, closeSettings,
    power: actionPower, phase: "launchpad", setStage: (next) => { stage = next; }, receipt: actionEffectChecks,
  });
  }
  stage = "natural launchpad to empty session home";
  await pointerClick(renderer, 'document.querySelector(".workspace-launchpad .workspace-launch-action")');
  await waitFor(renderer, 'Boolean(document.querySelector("#new-session-title"))');
  const initialReasoningSelect = `[...document.querySelectorAll('.dialog[aria-labelledby=new-session-title] label.field')].find(label=>label.querySelector('span')?.textContent.trim()==='思考等级')?.querySelector('select')`;
  await pointerClick(renderer, initialReasoningSelect);
  await key("Home", "Home", 36);
  await key("ArrowDown", "ArrowDown", 40);
  await key("ArrowDown", "ArrowDown", 40);
  await key("Enter", "Enter", 13);
  await waitFor(renderer, `(${initialReasoningSelect})?.value==='medium'`);
  await pointerClick(renderer, 'document.querySelector(".dialog[aria-labelledby=new-session-title] button[type=submit]")');
  await waitFor(renderer, 'Boolean(document.querySelector(".workspace-home"))&&!document.querySelector("#new-session-title")');
  await waitFor(renderer, 'Boolean(document.querySelector(".session-row--selected,.chat-session-row--selected")?.closest("[data-session-id]"))');
  sessionId = await renderer.evaluate('document.querySelector(".session-row--selected,.chat-session-row--selected")?.closest("[data-session-id]")?.dataset.sessionId');
  assert.ok(sessionId, "Natural new-session entry did not select its created conversation");
  passed.push("Pointer-clicking launchpad New and submitting the normal session dialog creates/selects the empty-session home without replacing DOM.");
  if (!workbenchOnly) {
  for (const styleName of ["orbit", "simple"]) {
    stage = `${styleName} natural empty session matrix`;
    await style(styleName, ".workspace-home");
    await clearDraft();
    for (const themeName of ["night", "day"]) {
      await theme(themeName);
      for (const [width, height] of [[1440, 900], [800, 600]]) {
        const geometry = await bounds(width, height, ".workspace-home");
        await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 80, button: "none" });
        await capture(`${styleName}-${themeName}-workspace-home-${width}x${height}`);
        matrix.push({ entry: "home", style: styleName, theme: themeName, width, height, geometry });
      }
      await bounds(1440, 900, ".workspace-home");
      await verifyPointer(".workspace-home", styleName, themeName);
    }
    await exerciseStarter(styleName);
    const draftGeometry = await bounds(800, 600, ".workspace-home");
    await capture(`${styleName}-workspace-home-with-starter-draft-800x600`);
    draftChecks.push({ style: styleName, width: 800, height: 600, geometry: draftGeometry });
    passed.push(`${styleName}: compact home remains fully visible after pointer/keyboard starter draft appends: ${q(draftGeometry.root)}.`);
    await bounds(1440, 900, ".workspace-home");
  }
  passed.push("The natural empty-session home is rendered in Simple/Orbit, day/night, wide/compact; starter and composer geometry is stable.");
  }
  await independentScenario('workbench-material', async () => {
  await runWorkbenchMaterialSurfaces({
    renderer, capture, style, theme, openSettings, closeSettings, pointerClick, resizeViewport,
    waitFor, sleep, key, move, material, pixelDifference, setStage: (next) => { stage = next; }, receipt: workbenchChecks,
    templateControlsOnly: materialRepairOnly,
  });
  assert.equal(workbenchChecks.surfaces.length, materialRepairOnly ? 2 : 36);
  assert.equal(workbenchChecks.pointerChecks.length, materialRepairOnly ? 6 : 20);
  assert.equal(workbenchChecks.inertChecks.length, materialRepairOnly ? 4 : 12);
  passed.push(materialRepairOnly
    ? "Focused Orbit day/night template controls retain strict actual pointer pixel, unchanged selection, dimensions and exclusive-hotspot checks; their separate reading surfaces retain opaque contrast and no pointer material."
    : "The complete workbench material matrix covers conversation, workstation, Image Studio, tasks, empty review and settings in both themes and palettes; selected and unselected material cards visibly respond while separate reading content remains inert.");
  });
  if (!materialRepairOnly) {
  await recoverConversation();
  await independentScenario('selection-sweeps', async () => {
  await runWorkbenchSelectionSweeps({
    prepareTransientCapture,
    renderer, capture, style, theme, openSettings, closeSettings, pointerClick, resizeViewport,
    waitFor, sleep, edgePixelDifference, setStage: (next) => { stage = next; }, receipt: selectionSweepChecks,
  });
  assert.equal(selectionSweepChecks.checks.length, 4);
  assert.equal(selectionSweepChecks.staticChecks.length, 4);
  passed.push("Template-mode and Image Studio library selections retain actual selected/unselected semantics in Orbit day/night; computed paint visibly changes and settled edge pixels remain stable without the removed halo sweep, including the explicit static-background preference.");
  });
  await recoverConversation();
  await style("orbit", ".workspace-home");
  await theme("night");
  const fixtureUpload = join(temporary, "synthetic-material-upload.png");
  await sharp({ create: { width: 96, height: 64, channels: 3, background: { r: 32, g: 190, b: 154 } } }).png().toFile(fixtureUpload);
  await independentScenario('input-effects', async () => {
  await runWorkbenchInputEffects({
    renderer, capture, pointerClick, waitFor, sleep, key, fixtureFile: fixtureUpload, resizeViewport, style,
    clearDraft, setMedia, openSettings, closeSettings, reload,
    setStage: (next) => { stage = next; }, receipt: inputEffectChecks,
  });
  assert.equal(inputEffectChecks.sliderChecks.length, 2);
  assert.equal(inputEffectChecks.uploadChecks.length, 1);
  assert.equal(inputEffectChecks.placeholderChecks.length, 5);
  passed.push("Orbit Option Wheel and Simple BalanceSlider preserve real pointer/keyboard changes, compact controls, focus return and session persistence; the normal footer upload button selects, validates, shows and removes an owned synthetic PNG without sending.");
  });
  await recoverConversation();
  await independentScenario('starter-action', async () => {
  await runWorkbenchActionEffects({
    renderer, capture, pointerClick, waitFor, sleep, setStaticBackground, closeSettings,
    power: actionPower, phase: "starter", setStage: (next) => { stage = next; }, receipt: actionEffectChecks,
  });
  assert.equal(actionEffectChecks.checks.length, 2);
  passed.push("Natural New/model/starter buttons mount bounded RGB SVG glass maps only under the explicitly synthetic allowed-power case; finite Gradient/Glow/Shimmer feedback ends without looping, the provider button opens its real settings destination and the starter only appends an unsent draft.");
  });
  await recoverConversation();
  await independentScenario('image-effects', async () => {
  await runWorkbenchImageEffects({
    renderer, capture, prepareTransientCapture, pointerClick, waitFor, sleep, key, fixtureFile: fixtureUpload, resizeViewport,
    setStaticBackground, setMedia, style, theme, pixelDifference,
    setStage: (next) => { stage = next; }, receipt: imageEffectChecks,
  });
  assert.equal(imageEffectChecks.checks.length, 8);
  assert.equal(imageEffectChecks.suppressed.length, 3);
  passed.push("The ordinary empty Image Studio shows a bounded six-image finite trail and pointer-reactive create card; native import, new canvas, closing and reopening a saved project retain real state. Orbit day/night and Simple day/night project cards produce actual pointer PNG differences, with separate static/reduced-motion fallbacks and no generation.");
  });
  await recoverConversation();
  await style("simple", ".workspace-home");
  await theme("day");
  if (!workbenchOnly) {
  await independentScenario('recordings-and-accessibility', async () => {
  stage = "Simple renderer-only starter recording";
  await beginRecording("simple-material-interaction");
  activeRecording.mark("same paper button remains static at two real pointer positions");
  await move(homeFirstCard, 0.2);
  await move(homeFirstCard, 0.8);
  await exerciseStarter("simple", "simple-recorded");
  await endRecording();
  stage = "Orbit renderer-only material recording";
  await style("orbit", ".workspace-home");
  await theme("night");
  await bounds(1440, 900, ".workspace-home");
  await beginRecording("orbit-material-interaction");
  activeRecording.mark("same-button pointer hotspot left then right");
  await move(homeFirstCard, 0.2);
  await move(homeFirstCard, 0.8);
  activeRecording.mark("keyboard-focus starter and append existing draft without send");
  await exerciseStarter("orbit", "orbit-recorded");
  activeRecording.mark("system reduced-motion static material");
  await fallback("reduced-motion", [{ name: "prefers-reduced-motion", value: "reduce" }], false);
  activeRecording.mark("system reduced-transparency flat material");
  await fallback("reduced-transparency", [{ name: "prefers-reduced-transparency", value: "reduce" }], true);
  await endRecording();
  stage = "material accessibility and motion controls";
  await fallback("increased-contrast", [{ name: "prefers-contrast", value: "more" }], true);
  await fallback("forced-colors", [{ name: "forced-colors", value: "active" }], true);
  await setMedia([]);
  await openSettings();
  const motionSelect = `[...document.querySelectorAll('.settings-row')].find(row=>row.querySelector('span')?.textContent.trim()==='\u52a8\u6001\u6548\u679c')?.querySelector('select')`;
  await pointerClick(renderer, motionSelect);
  await key("End", "End", 35);
  await key("Enter", "Enter", 13);
  await waitFor(renderer, '(async()=>document.documentElement.dataset.motion==="off"&&(await window.mingshen.getUiPreferences()).motion==="off")()');
  await closeSettings();
  await fallback("motion-off", [], false);
  await waitFor(renderer, 'document.getAnimations().filter(animation=>animation.playState==="running").length===0');
  passed.push("Reduced motion and the visible motion-off control disable local pointer/glare changes; transparency/contrast/forced-colors render flat with no blur, shadow, or glass layers.");
  });
  }
  }
  await recoverConversation();
  await independentScenario('file-tree', async () => {
  await runWorkbenchFileTreeEffects({
    renderer, main, verifyMain: async () => assertIdentity(await main.evaluate(identityExpression)),
    requireBase, pid: child.pid, temporary, capture, pointerClick, waitFor, sleep, key, resizeViewport,
    setStage: (next) => { stage = next; }, receipt: fileTreeChecks,
  });
  assert.equal(fileTreeChecks.checks.length, 4);
  passed.push("An ordinary untrusted directory selection opens an owned synthetic workspace; root paging, virtualized nested keyboard traversal, editor file opening and native command-search highlights are validated without replacing renderer data.");
  });
  }
  requestCounts = await main.evaluate("({chat:globalThis.__materialFixtureSendCount,image:globalThis.__materialFixtureImageCount})");
  assert.deepEqual(requestCounts, { chat: 0, image: 0 });
  assert.equal((await renderer.evaluate(`window.mingshen.getSessionMessages(${q(sessionId)})`)).length, 0);
  assert.equal(matrix.length, workbenchOnly || visualUpgradeOnly ? 0 : 16);
  const finalBuild = await verifyRendererBuild(renderer, rendererBuild, { isVerified: () => rendererVerified, verify: assertRendererBuildOwner });
  rendererBuildChecks.push({ phase: "final", nonce: rendererNonce, ...finalBuild });
  await workers.assertHealthy();
  assert.deepEqual(errors, []);
  assert.deepEqual(scenarioFailures, [], 'All independent material scenes must pass');
  complete = true;
} catch (error) {
  failure = String(error.stack || error);
  console.error(`FAILED at ${stage}: ${failure}`);
  process.exitCode = 1;
  if (rendererVerified) await capture("failure").catch(() => {});
} finally {
  const cleanupFailure = (error) => {
    const text = String(error.stack || error);
    errors.push(text);
    failure ??= text;
    process.exitCode = 1;
  };
  try { await endRecording(); } catch (error) { cleanupFailure(error); }
  try { await workers?.assertHealthy(); } catch (error) { cleanupFailure(error); }
  if (requestGuardsInstalled && mainVerified && child?.exitCode === null) {
    try {
      assertIdentity(await main.evaluate(identityExpression));
      requestCounts = await main.evaluate(`(()=>{if(process.pid!==${child.pid})throw new Error('Request counter ownership changed');
        return{chat:globalThis.__materialFixtureSendCount,image:globalThis.__materialFixtureImageCount}})()`);
      assert.deepEqual(requestCounts, { chat: 0, image: 0 }, 'No chat or image request may occur, including before a failed visual case');
    } catch (error) { cleanupFailure(error); }
  }
  if (rendererBuild && rendererVerified && child?.exitCode === null) {
    try {
      const build = await verifyRendererBuild(renderer, rendererBuild, { isVerified: () => rendererVerified, verify: assertRendererBuildOwner });
      rendererBuildChecks.push({ phase: "before-normal-quit", nonce: rendererNonce, ...build });
    } catch (error) { cleanupFailure(error); }
  }
  if (presentationFixtureInstalled && mainVerified && child?.exitCode === null) {
    try {
      assertIdentity(await main.evaluate(identityExpression));
      const restored = await main.evaluate(`(()=>{
        if(process.pid!==${child.pid})throw new Error('Material presentation restore ownership changed');
        const fixture=globalThis.__materialPresentationFixture;if(!fixture)return{restored:true,installed:false,windows:[]};
        if(fixture.restored)throw new Error('Owned material presentation was already restored');
        const windows=[];for(const original of fixture.windows.values()){const window=original.window;if(window.isDestroyed()){windows.push({destroyed:true});continue;}
          if(window.isFullScreen())window.setFullScreen(false);if(window.isMaximized())window.unmaximize();
          if(original.bounds)window.setBounds(original.bounds);if(original.maximized)window.maximize();if(original.fullScreen)window.setFullScreen(true);
          window.setAlwaysOnTop(original.alwaysOnTop);windows.push({windowId:window.id,originalAlwaysOnTop:original.alwaysOnTop,alwaysOnTop:window.isAlwaysOnTop(),originalBounds:original.bounds,bounds:window.getBounds()});}
        fixture.restored=true;return{restored:fixture.restored,installed:true,windows,presentationAttempts:fixture.presentationAttempts};
      })()`);
      assert.equal(restored.restored, true);
      for (const window of restored.windows)
        if (!window.destroyed) assert.equal(window.alwaysOnTop, window.originalAlwaysOnTop);
      presentationChecks.push({ phase: 'restored-before-normal-quit', ...restored });
    } catch (error) { cleanupFailure(error); }
  }
  if (powerFixtureInstalled && mainVerified && child?.exitCode === null) {
    try {
      assertIdentity(await main.evaluate(identityExpression));
      const powerEvents = await main.evaluate(`(()=>{if(process.pid!==${child.pid})throw new Error('Power restore ownership changed');
        const fixture=globalThis.__materialPowerFixture;if(!fixture)return{events:[],restored:true,installed:false};
        fixture.restore();return{events:fixture.events,restored:fixture.restored,installed:true}})()`);
      Object.assign(actionPower, powerEvents);
    } catch (error) { cleanupFailure(error); }
  }
  let quitRequested = false;
  if (child?.exitCode === null && child.signalCode === null && startupVerified) {
    try {
      if (pausedFrameId) {
        const actual = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId, returnByValue: true, expression: identityExpression });
        assert.ok(!actual.exceptionDetails, "Could not verify paused fixture before exit");
        assertIdentity(actual.result.value, "paused-loader");
        const result = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId, returnByValue: true, expression: `(()=>{
          if(process.pid!==${child.pid})throw new Error('Paused ownership changed');
          const builtin=process.getBuiltinModule.bind(process),{app}=builtin('module').createRequire(${requireBase})('electron');
          const deny=()=>{throw new Error('Material fixture blocks all network during exit')};
          globalThis.fetch=()=>Promise.reject(new Error('Material fixture blocks all network during exit'));
          builtin('net').Socket.prototype.connect=deny;builtin('tls').connect=deny;builtin('module').syncBuiltinESMExports();
          app.on('session-created',session=>session.webRequest.onBeforeRequest(
            {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
          app.once('ready',()=>app.quit());setTimeout(()=>app.quit(),100);return true;
        })()` });
        assert.ok(!result.exceptionDetails && result.result.value, "Could not request guarded paused exit");
        await main.send("Debugger.resume");
        pausedFrameId = undefined;
      } else {
        assertIdentity(await main.evaluate(identityExpression));
        let rendererQuitRequested = false;
        if (rendererVerified) {
          try {
            await assertRendererIdentity();
            await renderer.evaluate('setTimeout(()=>void window.mingshen.desktopAction("quit"),100);true');
            rendererQuitRequested = true;
          } catch (error) {
            quitDiagnostics.push({ phase: "renderer-quit-unavailable", error: String(error.stack || error) });
          }
        }
        if (!rendererQuitRequested) {
          const quitIdentity = await main.evaluate(identityExpression);
          assertIdentity(quitIdentity);
          await main.evaluate(`(()=>{if(process.pid!==${child.pid})throw new Error('Normal quit ownership changed');
            setTimeout(()=>process.getBuiltinModule('module').createRequire(${requireBase})('electron').app.quit(),100);return true})()`);
          quitDiagnostics.push({ phase: "verified-main-normal-quit", identity: quitIdentity });
        }
      }
      quitRequested = true;
    } catch (error) { cleanupFailure(error); }
  }
  if (child?.exitCode === null && child.signalCode === null && !quitRequested)
    cleanupFailure(new Error("No ownership-verified normal quit was available; fixture retained"));
  const shutdownDeadline = Date.now() + 40_000;
  renderer?.close();
  workers?.connectionClosed();
  main?.close();
  if (child) {
    let timer;
    outcome = await Promise.race([childExited, new Promise((done) => {
      timer = setTimeout(() => done(null), Math.max(1, shutdownDeadline - Date.now()));
    })]);
    clearTimeout(timer);
    if (!outcome) {
      child.unref();
      outcome = { stillRunning: true, pid: child.pid };
    }
    if (outcome.code !== 0 || outcome.signal || outcome.error || outcome.stillRunning)
      cleanupFailure(new Error(`Abnormal material fixture exit: ${q(outcome)}`));
  }
  let closeTimer;
  try {
    await Promise.race([
      Promise.all([renderer?.closed, main?.closed]),
      new Promise((_, reject) => {
        closeTimer = setTimeout(() => reject(new Error("Material inspector connections did not close within the original shutdown deadline")),
          Math.max(1, shutdownDeadline - Date.now()));
      }),
    ]);
  } catch (error) { cleanupFailure(error); }
  finally { clearTimeout(closeTimer); }
  try {
    await workers?.assertHealthy();
    assert.deepEqual(errors, [], "The isolated application reported late runtime or Worker errors");
  } catch (error) { cleanupFailure(error); }
  if (complete && process.exitCode !== 1 && !keepFixture) {
    try {
      const realTemporary = await realpath(temporary);
      const realTempRoot = await realpath(tmpdir());
      assert.ok(realTemporary.toLowerCase().startsWith(`${realTempRoot}${sep}`.toLowerCase())
        && basename(realTemporary).startsWith(fixturePrefix), "Unsafe temporary cleanup path");
      await removeOwnedSmokeDirectory(realTemporary, fixturePrefix);
      temporaryRemoved = true;
    } catch (error) { cleanupFailure(error); }
  }
  await mkdir(evidence, { recursive: true });
  for (const pending of transientCaptures) {
    try {
      const pixels = await sharp(pending.bytes).metadata();
      assert.equal(pixels.width, pending.width);
      assert.equal(pixels.height, pending.height);
      await writeFile(join(evidence, `${pending.name}.png`), pending.bytes);
      captures.push(`${pending.name}.png`);
    } catch (error) { cleanupFailure(error); }
  }
  try {
    await workers?.assertHealthy();
    assert.deepEqual(errors, [], "The isolated application reported late runtime or Worker errors");
  } catch (error) { cleanupFailure(error); }
  await writeFile(join(evidence, "result.json"), JSON.stringify({
    success: complete && process.exitCode !== 1 && errors.length === 0, version, stage, executable, identity, startupIdentity, workbenchOnly, visualUpgradeOnly, cubesGeometryOnly, materialRepairOnly, keepFixture, requestedDeviceScaleFactor, requestCounts, staticBackdrop,
    startupVerified, mainVerified, rendererVerified, networkGuardInstalled, outcome, sessionId,
    rendererBuild, rendererBuildChecks, rendererNavigation, settingsChecks, presentationChecks, quitDiagnostics, captures, transientCaptureChecks, matrix, layoutChecks, keyboardChecks, draftChecks, pixelChecks, workbenchChecks, selectionSweepChecks, inputEffectChecks, actionEffectChecks, imageEffectChecks, fileTreeChecks, visualUpgradeChecks, actionPower, fallbacks, recordings, passed, errors, scenarioFailures, failure, workerDebugger, workerFailure,
    temporaryRemoved, retainedTemporary: temporaryRemoved ? null : temporary,
    boundaries: [
      keepFixture ? "The explicit --keep-fixture option intentionally retains only this isolated synthetic fixture for local evidence; no cleanup is attempted. All functional, identity, network and normal-exit gates still apply." : "Successful runs remove only their owned isolated fixture; failed runs retain their fixture for diagnosis.",
      "Source-only experimentalExecutable() with an isolated temporary HOME/AppData/profile and synthetic local model; no installed or packaged build is launched.",
      "Before source application startup, the verified main isolate blocks fetch and Node HTTP(S), TCP/TLS and DNS entry points; new Electron sessions cancel HTTP(S) and WebSocket requests. Browser proxy/resolver flags apply separately. These controls are not an OS-wide or per-Worker network sandbox.",
      "The guard, Diff and Git Workers exercised here are restricted by their audited local computation, guarded PowerShell and local Git call paths; main-isolate network monkeypatches do not apply inside Worker isolates or native child processes. Temporary HOME/AppData/profile directories isolate normal application history, while inherited environment variables are not proof that every external credential is absent.",
      "Natural launchpad and session-dialog entry are used; no replacement DOM or captured background is injected.",
      "Visible material and pixel checks use standard test-only Chromium occlusion/backgrounding flags and request native always-on-top presentation on the uniquely PID/profile/URL/nonce-verified owned main window. The native AOT boolean is diagnostic only; document visibility, ownership, actual frames, geometry and pixels remain strict. Its original setting is restored before normal quit. No other process/window or DOM visibility is changed; hidden/minimized downgrade and normal host throttling behavior require their separate lifecycle/performance tests.",
      ...(cubesGeometryOnly ? [
        "This focus checks only the Simple Cubes reference-size geometry, its actual alpha-mask period and native compositor pixels, bounded local paint work, and two-position trusted pointer response. It does not certify the full visual-upgrade or legacy material matrix.",
        "Real host power is recorded before separately controlled AC, battery, constrained and reduced-motion cases. Native window resizing is used without device-metrics emulation. Actual paint cadence, draw cost and pointer latency are observations for this host and sample, not universal hardware guarantees.",
      ] : visualUpgradeOnly ? [
        "This focused run observes actual-host Cubes, GooeyNav, the natural five-scene studio shuffle and first-folder keyboard behavior before a separately labelled controlled AC phase. It does not execute or certify the legacy launchpad/starter material matrix.",
        "The baseline does not enable the legacy static-background preference. Cubes comparisons use actual canvas PNG pixels plus a bounded observer that calls original drawImage unchanged. Studio resource/lifecycle coverage is distinct from the controlled natural selected-scene motion sample.",
        "Title samples and all five background entries run naturally without random/time mocking; complete effect-bag permutations belong to separate component tests. Native product controls retain keyboard ownership. Viewports resize only the verified experimental BrowserWindow, never its emulated page beyond native content.",
      ] : materialRepairOnly ? [
        "Focused repair scope only: Orbit day/night selected and unselected template pointer pixels, unchanged template selection, toolbar response, solid title/body reading surfaces, and the ordinary synthetic workspace file-tree path. Previously passing input, upload, image, starter, general workbench, and accessibility matrices are not repeated or certified by this receipt.",
        "The normal persisted static-background preference isolates real pointer A/B pixels from continuous backdrop motion. Explicitly controlled AC/nominal scene power remains a separate synthetic fixture condition, not a physical host-power observation or benchmark.",
      ] : [
        "Pointer comparisons use actual PNG RGB pixels inside the same button after real CDP mouse movement and settled glare; DOM variables alone are not pixel proof.",
        "The visible static-background preference is enabled and persisted before pointer A/B comparisons, so continuous backdrop movement cannot be misattributed to a local material response; continuous-background behavior needs its separate dynamic-effect checks.",
        "Every launchpad/starter card is checked independently; only its own dispatched local pointer coordinates may change.",
        "Empty sessions retain one composer; Orbit places it between the title and starter actions while Simple paper places its actions above the composer. Native DOM and forward Tab order, shared column edges, gaps and inner horizontal overflow are measured at wide and compact sizes; DOM order is not rewritten by the fixture.",
      ]),
      "The actual owned renderer URL, out HTML, module entry and linked CSS SHA-256 are captured after binding and verified across reloads and before normal exit. Lazy chunks and remaining out resources belong to the separate packaging audit, not this bounded observation.",
      "GIF and animated WebP derive only from owned-renderer Page.screencastFrame pixels, never the operating-system desktop; the OS pointer is not recorded.",
      cubesGeometryOnly
        ? "Reduced-motion media is explicitly emulated to verify an economy animation budget with unchanged physical cube dimensions. Other accessibility and explicit-off matrices remain separate."
        : materialRepairOnly
        ? "This focused repair does not repeat the system-media or motion-fallback matrices."
        : visualUpgradeOnly
        ? "Reduced-motion media is explicitly emulated for repeatable Cubes, title and DriftWall checks. Reduced-transparency, contrast and forced-color matrices remain in the separate legacy material run."
        : "System media preferences are explicitly emulated for repeatable accessibility checks. Motion fallback is static glass; reduced transparency/contrast/forced colors are fully flat.",
      "No chat request is sent. Real providers, installed-package behavior, native transparency, and all long-session performance require separate checks.",
    ],
  }, null, 2));
  console.log(`Evidence: ${join(evidence, "result.json")}`);
}
