import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import {
  acceptPolicies,
  assertFixtureAppPath,
  freePort,
  isolatedEnvironment,
  pointerClick,
  sleep,
  waitFor,
} from "./desktop-smoke-fixture.mjs";
import { experimentalExecutable } from "./experimental-executable.mjs";
import { removeOwnedSmokeDirectory } from "./cleanup-desktop-smoke.mjs";
import { createOrbitFlowProbe, orbitFlowSelector } from "./orbit-flow-smoke-tools.mjs";
import { captureRendererBuild, verifyRendererBuild } from "./renderer-build-observation.mjs";
import { createOwnedWindowPresentation } from "./owned-window-presentation.mjs";

const packaged = process.env.MSH_SMOKE_PACKAGED_EXE;
const presentationSetting = process.env.MSH_SMOKE_OWNED_ALWAYS_ON_TOP ?? "0";
assert.ok(presentationSetting === "0" || presentationSetting === "1", "MSH_SMOKE_OWNED_ALWAYS_ON_TOP must be exactly 0 or 1");
assert.equal(packaged, undefined, "Orbit scene smoke is source-only; packaged executables are forbidden");
assert.ok(!packaged || isAbsolute(packaged), "MSH_SMOKE_PACKAGED_EXE must be an absolute path");
const executable = packaged ? resolve(packaged) : experimentalExecutable();
if (packaged) assert.equal(basename(executable).toLowerCase(), "mingshenharness.exe");
const temporary = await mkdtemp(join(tmpdir(), "mingshen-orbit-scene-"));
const profile = join(temporary, "profile");
const workspace = join(temporary, "workspace");
const evidence = resolve(".impeccable/review", `v1391-orbit-scene-${Date.now()}`);
const requireBase = packaged
  ? "process.getBuiltinModule('path').join(process.resourcesPath,'app.asar','package.json')"
  : JSON.stringify(resolve("apps/desktop/package.json"));
const q = JSON.stringify;
const execFileAsync = promisify(execFile);
const errors = [];
const captures = [];
const passed = [];
const limitations = [];
const snapshots = [];
const gateChecks = [];
const placementChecks = [];
const viewportChecks = [];
const flowProbes = [];
const buildObservation = { before: null, after: null };
const workerDebugger = { resumed: [] };
let child;
let childExited;
let main;
let renderer;
let flow;
let identity;
let power;
let simulatedPower;
let powerEvents;
let nativePowerObservation;
let nativeEconomyObservation;
let exit;
let failure;
let failureDiagnostics;
let failureFlowDiagnostics;
let completed = false;
let stage = "setup";
let mainVerified = false;
let rendererVerified = false;
let startupVerified = false;
let startupIdentity;
let pausedFrame;
let rendererPort;
let rendererNonce;
let networkGuardInstalled = false;
let browserSimulation = false;
let workerFailure;
let rendererBindingDiagnostics;
let cleanup = "not-started";
let cleanupError;
const presentation = createOwnedWindowPresentation({
  enabled: presentationSetting === "1", getMain: () => main, getRenderer: () => renderer, getPid: () => child.pid, requireBase,
  nonceExpression: () => `globalThis.__orbitSceneFixtureNonce===${q(rendererNonce)}`,
  verify: async () => {
    assert.ok(mainVerified && rendererVerified, "Owned presentation requires a fully verified application");
    assertCurrentIdentity(await main.evaluate(processIdentityExpression), true);
    assert.equal(await renderer.evaluate("globalThis.__orbitSceneFixtureNonce"), rendererNonce);
  },
});
const browserPowerToken = randomUUID();
const browserPowerScript = `(()=>{
  const battery=new EventTarget();Object.defineProperties(battery,{charging:{value:true},level:{value:1}});
  Object.defineProperty(navigator,'getBattery',{configurable:true,value:async()=>battery});
  window.__orbitBatteryFixture={token:${q(browserPowerToken)},battery};
  const draw=CanvasRenderingContext2D.prototype.drawImage;
  window.__orbitEntranceProbe={frames:0,hashes:[],samples:[],startedAt:null,endedAt:null};
  CanvasRenderingContext2D.prototype.drawImage=function(...args){
    const result=draw.apply(this,args);
    if(this.canvas.matches('.orbit-scene canvas[data-orbit-scene-state]')){
      const probe=window.__orbitEntranceProbe,data=this.getImageData(0,0,this.canvas.width,this.canvas.height).data;
      let hash=2166136261;for(let i=0;i<data.length;i+=16)hash=Math.imul(hash^data[i],16777619)>>>0;
      probe.frames++;probe.hashes.push(hash);probe.startedAt??=performance.now();probe.endedAt=performance.now();
      const sample={frame:probe.frames,hash,png:this.canvas.toDataURL('image/png')};
      if([1,6,12,24].includes(probe.frames))probe.samples.push(sample);
      probe.last=sample;
    }
    return result;
  };
})()`;
const processIdentityExpression = `(()=>{
  const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
  return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:electron.app.getAppPath(),userData:electron.app.getPath('userData'),
    environment:{HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,APPDATA:process.env.APPDATA,LOCALAPPDATA:process.env.LOCALAPPDATA,ProgramData:process.env.ProgramData,MSH_USER_DATA_DIR:process.env.MSH_USER_DATA_DIR}};
})()`;

function assertCurrentIdentity(actual, final = false, phase = 'application') {
  assert.equal(actual?.pid, child.pid, 'Inspector process ownership changed');
  assert.equal(resolve(actual.executable).toLowerCase(), resolve(executable).toLowerCase());
  assert.equal(resolve(actual.cwd).toLowerCase(), resolve(packaged ? dirname(executable) : 'apps/desktop').toLowerCase());
  const applicationPath = resolve(packaged ? join(dirname(executable), 'resources', 'app.asar') : 'apps/desktop');
  assertFixtureAppPath(actual.appPath, executable, applicationPath, phase);
  if (!packaged) assert.ok(actual.argv.includes('.'), 'Missing exact source application argument');
  for (const flag of [`--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`])
    assert.ok(actual.argv.includes(flag), `Missing isolated startup argument: ${flag}`);
  const root = `${resolve(temporary).toLowerCase()}${sep}`;
  for (const path of [actual.userData, ...Object.values(actual.environment)])
    assert.ok(typeof path === 'string' && resolve(path).toLowerCase().startsWith(root), 'Data path left the isolated fixture');
  assert.equal(resolve(actual.environment.MSH_USER_DATA_DIR).toLowerCase(), resolve(profile).toLowerCase());
  if (final) assert.equal(resolve(actual.userData).toLowerCase(), resolve(profile).toLowerCase());
}

async function listenerOwners(port) {
  assert.equal(process.platform, "win32", "This desktop fixture requires Windows listener ownership verification");
  const { stdout } = await execFileAsync("netstat.exe", ["-ano", "-p", "tcp"], {
    windowsHide: true,
    timeout: 10_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout.split(/\r?\n/).flatMap((line) => {
    const fields = line.trim().split(/\s+/);
    if (fields[0]?.toUpperCase() !== "TCP" || !fields[1]?.endsWith(`:${port}`)
      || !fields[2]?.endsWith(":0") || !/^\d+$/.test(fields.at(-1) || "")) return [];
    return [Number(fields.at(-1))];
  });
}

async function assertOwnedListener(port, pid, wait = false) {
  const deadline = Date.now() + (wait ? 45_000 : 0);
  for (;;) {
    const owners = await listenerOwners(port);
    if (owners.length) {
      assert.ok(owners.every((owner) => owner === pid), `Port ${port} belongs to another process`);
      return;
    }
    if (Date.now() >= deadline || child?.exitCode !== null) throw new Error(`Port ${port} is not listening in process ${pid}`);
    await sleep(100);
  }
}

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
  const subscribers = new Map();
  const workerPending = new Map();
  let sequence = 0;
  let workerSequence = 0;
  await new Promise((done, reject) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    const listener = events.get(message.method);
    if (listener) listener(message.params);
    for (const subscriber of subscribers.get(message.method) ?? []) subscriber(message.params);
    if (message.method === "Runtime.exceptionThrown")
      errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === "Inspector.targetCrashed") errors.push(`${kind} target crashed`);
    if (kind === "main" && message.method === "NodeWorker.attachedToWorker") {
      void (async () => {
        assert.ok(startupVerified && networkGuardInstalled, "Owned Worker debugger requires verified isolated startup");
        assert.equal(message.params.workerInfo.type, "worker");
        assert.match(message.params.workerInfo.workerId, /^[0-9]+$/);
        const commandId = ++workerSequence;
        const key = `${message.params.sessionId}:${commandId}`;
        await new Promise((done, reject) => {
          const timer = setTimeout(() => { workerPending.delete(key); reject(new Error("Owned Worker debugger acknowledgement timed out")); }, 1000);
          workerPending.set(key, { done, reject, timer });
          void send("NodeWorker.sendMessageToWorker", { sessionId: message.params.sessionId,
            message: q({ id: commandId, method: "Runtime.runIfWaitingForDebugger" }),
          }).catch(reject);
        });
        workerDebugger.resumed.push({ workerId: message.params.workerInfo.workerId, waitingForDebugger: message.params.waitingForDebugger });
      })().catch((error) => { workerFailure = String(error); errors.push(workerFailure); });
    }
    if (kind === "main" && message.method === "NodeWorker.receivedMessageFromWorker") {
      const reply = JSON.parse(message.params.message);
      const key = `${message.params.sessionId}:${reply.id}`;
      const waiter = workerPending.get(key);
      if (waiter) {
        workerPending.delete(key);
        clearTimeout(waiter.timer);
        reply.error ? waiter.reject(new Error(reply.error.message)) : waiter.done(reply.result);
      }
    }
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    message.error ? waiter.reject(new Error(message.error.message)) : waiter.done(message.result);
  });
  socket.addEventListener("close", () => {
    for (const waiter of [...pending.values(), ...workerPending.values()]) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`${kind} inspector closed`));
    }
    pending.clear();
    workerPending.clear();
    subscribers.clear();
  });
  const send = (method, params = {}) => new Promise((done, reject) => {
    if (socket.readyState !== WebSocket.OPEN) return reject(new Error(`${kind} inspector is closed`));
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${kind} timeout: ${method}`)); }, 60_000);
    pending.set(id, { done, reject, timer });
    socket.send(q({ id, method, params }));
  });
  return {
    send,
    onEvent(method, listener) {
      assert.equal(typeof listener, "function");
      const listeners = subscribers.get(method) ?? new Set();
      listeners.add(listener);
      subscribers.set(method, listeners);
      return () => { listeners.delete(listener); if (!listeners.size) subscribers.delete(method); };
    },
    async evaluate(expression) {
      if (kind === "renderer" && workerFailure) throw new Error(workerFailure);
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    },
    waitEvent(method) {
      return new Promise((done, reject) => {
        const timer = setTimeout(() => { events.delete(method); reject(new Error(`${kind} event timeout: ${method}`)); }, 30_000);
        events.set(method, (value) => { clearTimeout(timer); events.delete(method); done(value); });
      });
    },
    close() { socket.close(); },
  };
}

const canvas = ".orbit-scene canvas[data-orbit-scene-state]";
const state = () => `document.querySelector(${q(canvas)})?.dataset.orbitSceneState`;
const setting = (label, control) => `[...document.querySelectorAll('.settings-row')].find(row=>row.querySelector('span')?.textContent.trim()===${q(label)})?.querySelector(${q(control)})`;

async function reload(expected) {
  assert.equal(await renderer.evaluate('globalThis.__orbitSceneFixtureNonce'), rendererNonce, 'Renderer ownership changed before reload');
  if (browserSimulation) await renderer.send('Page.addScriptToEvaluateOnNewDocument', { source: browserPowerScript });
  const oldDocument = randomUUID();
  await renderer.evaluate(`window.__orbitReload=${q(oldDocument)};true`);
  rendererVerified = false;
  await renderer.send("Page.reload");
  await bindRenderer(oldDocument);
  await waitFor(renderer, `!window.__orbitReload&&Boolean(document.querySelector(${q(expected)}))`);
}

async function bindRenderer(oldDocument = null) {
  rendererVerified = false;
  assert.ok(mainVerified, 'The full main process identity must precede renderer binding');
  assertCurrentIdentity(await main.evaluate(processIdentityExpression), true);
  await assertOwnedListener(rendererPort, child.pid, true);
  rendererNonce = randomUUID();
  const code = `(()=>{if(${q(oldDocument)}!==null&&window.__orbitReload===${q(oldDocument)})return false;globalThis.__orbitSceneFixtureNonce=${q(rendererNonce)};return true})()`;
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline && !rendererVerified) {
    const injected = await main.evaluate(`(async()=>{const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
      const windows=electron.BrowserWindow.getAllWindows().filter(win=>{
        if(win.isDestroyed()||win.webContents.isLoading())return false;
        const raw=win.webContents.getURL();if(!raw)return false;const url=new URL(raw);
        return url.pathname.endsWith('/renderer/index.html')&&!url.searchParams.has('surface');
      });
      if(windows.length!==1)return false;
      return await windows[0].webContents.executeJavaScript(${q(code)});
    })()`);
    if (injected) {
      const candidate = await connect(rendererPort, 'renderer');
      await assertOwnedListener(rendererPort, child.pid);
      const actual = await candidate.evaluate('({nonce:globalThis.__orbitSceneFixtureNonce,surface:new URL(location.href).searchParams.get("surface")})');
      if (actual?.nonce === rendererNonce && actual.surface === null) {
        renderer?.close();
        renderer = candidate;
        await renderer.send('Runtime.enable');
        await renderer.send('Page.enable');
        await renderer.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        await renderer.send('Page.bringToFront');
        if (browserSimulation) {
          await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        }
        rendererVerified = true;
        const client = renderer;
        const nonce = rendererNonce;
        flow = createOrbitFlowProbe(client, { directory: evidence,
          isVerified: () => rendererVerified && renderer === client && rendererNonce === nonce,
          verify: async () => assert.equal(await client.evaluate('globalThis.__orbitSceneFixtureNonce'), nonce,
            'Renderer ownership changed before flow observation'),
        });
        flowProbes.push(flow);
      } else candidate.close();
    }
    if (!rendererVerified) await sleep(100);
  }
  if (!rendererVerified) rendererBindingDiagnostics = await main.evaluate(`(()=>{
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    return electron.BrowserWindow.getAllWindows().map(window=>({id:window.id,destroyed:window.isDestroyed(),
      loading:window.webContents.isLoading(),url:window.webContents.getURL()}));
  })()`);
  assert.ok(rendererVerified, 'Renderer is not the fresh document owned by the verified main process');
}

async function capture(name) {
  assert.ok(rendererVerified, "Refusing to capture an unverified renderer");
  assert.equal(await renderer.evaluate('globalThis.__orbitSceneFixtureNonce'), rendererNonce, 'Renderer ownership changed before capture');
  await renderer.send("Page.bringToFront");
  await waitFor(renderer, 'document.visibilityState==="visible"');
  await renderer.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
  const image = await renderer.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(join(evidence, `${name}.png`), Buffer.from(image.data, "base64"));
  captures.push(`${name}.png`);
}

async function viewport(width, height) {
  await renderer.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await renderer.evaluate('window.dispatchEvent(new Event("resize"));true');
  await sleep(250);
  const geometry = await renderer.evaluate(`(()=>{
    const root=document.querySelector('.empty-work,.conversation-empty'),title=root?.querySelector('h1'),r=title?.getBoundingClientRect();
    const hit=r&&document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    const rect=value=>({left:value.left,top:value.top,right:value.right,bottom:value.bottom,width:value.width,height:value.height});
    const describe=element=>{const style=getComputedStyle(element);return{tag:element.tagName,className:element.className,
      text:element.textContent?.trim().slice(0,160),pointerEvents:style.pointerEvents,userSelect:style.userSelect,
      position:style.position,zIndex:style.zIndex,opacity:style.opacity,visibility:style.visibility,display:style.display,
      rect:rect(element.getBoundingClientRect())}};
    const titleRange=document.createRange();if(title)titleRange.selectNodeContents(title);
    const scene=document.querySelector(${q(canvas)});
    return {overflow:document.documentElement.scrollWidth>innerWidth+1,title:r&&{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height},
      theme:document.documentElement.dataset.theme,transition:document.documentElement.dataset.v9Transition??null,
      titleStyle:title&&describe(title),titleTextRects:title?[...titleRange.getClientRects()].map(rect):[],
      hit:hit&&describe(hit),hitAncestors:hit?[hit.parentElement,hit.parentElement?.parentElement,hit.parentElement?.parentElement?.parentElement].filter(Boolean).map(describe):[],
      hitStack:r?document.elementsFromPoint(r.left+r.width/2,r.top+r.height/2).slice(0,8).map(describe):[],
      transitionAnimations:document.getAnimations().filter(animation=>animation.effect?.pseudoElement?.startsWith('::view-transition')
        ||/v9-theme/.test(animation.animationName??'')).map(animation=>({name:animation.animationName??null,
          pseudo:animation.effect?.pseudoElement??null,playState:animation.playState,currentTime:animation.currentTime,
          duration:animation.effect?.getTiming().duration})),
      titleHit:!!hit&&(hit===title||title.contains(hit)),pointerEvents:scene&&getComputedStyle(scene).pointerEvents,
      sceneOpacity:scene&&getComputedStyle(scene.parentElement).opacity};
  })()`);
  viewportChecks.push({ width, height, ...geometry });
  assert.equal(geometry.overflow, false, q(geometry));
  assert.ok(geometry.title && geometry.title.width > 0 && geometry.title.height > 0, q(geometry));
  assert.ok(geometry.title.left >= -1 && geometry.title.right <= width + 1 && geometry.title.top >= -1 && geometry.title.bottom <= height + 1, q(geometry));
  assert.equal(geometry.titleHit, true, `The heading must remain visible and unobstructed: ${q(geometry)}`);
  assert.equal(geometry.pointerEvents, "none", q(geometry));
  assert.ok(Number(geometry.sceneOpacity) > 0, q(geometry));
  await verifyScenePlacement(width, height);
}

async function verifyScenePlacement(width, height) {
  const placement = await renderer.evaluate(`(()=>{
    const root=document.querySelector('.workspace-launchpad,.workspace-home'),scene=document.querySelector(${q(canvas)});
    const rect=value=>({left:value.left,top:value.top,right:value.right,bottom:value.bottom,width:value.width,height:value.height});
    const sceneRect=scene.getBoundingClientRect(),rootRect=root.getBoundingClientRect();
    const data=scene.getContext('2d').getImageData(0,0,scene.width,scene.height).data;
    let minX=scene.width,minY=scene.height,maxX=-1,maxY=-1,pixels=0;
    for(let y=0;y<scene.height;y++)for(let x=0;x<scene.width;x++)if(data[(y*scene.width+x)*4+3]>0){
      pixels++;minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);
    }
    const alphaBounds=pixels?{left:minX,top:minY,right:maxX+1,bottom:maxY+1}:null;
    const scaleX=sceneRect.width/scene.width,scaleY=sceneRect.height/scene.height;
    const paintedBounds=alphaBounds&&{
      left:sceneRect.left+alphaBounds.left*scaleX,top:sceneRect.top+alphaBounds.top*scaleY,
      right:sceneRect.left+alphaBounds.right*scaleX,bottom:sceneRect.top+alphaBounds.bottom*scaleY};
    const clip={left:0,top:0,right:innerWidth,bottom:innerHeight},clippingAncestors=[];
    for(let ancestor=scene.parentElement;ancestor;ancestor=ancestor.parentElement){
      const style=getComputedStyle(ancestor),bounds=ancestor.getBoundingClientRect();
      const clipsX=/hidden|clip|auto|scroll/.test(style.overflowX),clipsY=/hidden|clip|auto|scroll/.test(style.overflowY);
      if(!clipsX&&!clipsY)continue;
      const sx=ancestor.offsetWidth?bounds.width/ancestor.offsetWidth:1,sy=ancestor.offsetHeight?bounds.height/ancestor.offsetHeight:1;
      const client={left:bounds.left+ancestor.clientLeft*sx,top:bounds.top+ancestor.clientTop*sy,
        right:bounds.left+(ancestor.clientLeft+ancestor.clientWidth)*sx,bottom:bounds.top+(ancestor.clientTop+ancestor.clientHeight)*sy};
      if(clipsX){clip.left=Math.max(clip.left,client.left);clip.right=Math.min(clip.right,client.right)}
      if(clipsY){clip.top=Math.max(clip.top,client.top);clip.bottom=Math.min(clip.bottom,client.bottom)}
      clippingAncestors.push({tag:ancestor.tagName,className:ancestor.className,clipsX,clipsY,client});
    }
    const textRects=[];
    for(const element of root.querySelectorAll('.workspace-home__signature,.workspace-home__title')){
      const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
      while(walker.nextNode())if(walker.currentNode.textContent.trim()){
        const range=document.createRange();range.selectNodeContents(walker.currentNode);
        for(const bounds of range.getClientRects())if(bounds.width&&bounds.height)
          textRects.push({text:walker.currentNode.textContent.trim(),...rect(bounds)});
      }
    }
    const intersects=(a,b)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;
    const overlaps=paintedBounds?textRects.filter(bounds=>intersects(paintedBounds,bounds)):[];
    return{theme:document.documentElement.dataset.theme,entry:root.classList.contains('workspace-home')?'home':'launchpad',
      viewport:{width:innerWidth,height:innerHeight},root:rect(rootRect),chatView:root.closest('.chat-view')?rect(root.closest('.chat-view').getBoundingClientRect()):null,canvas:rect(sceneRect),
      pixels,bitmap:{width:scene.width,height:scene.height},alphaBounds,paintedBounds,clip,clippingAncestors,
      textRects,overlaps,enforced:innerWidth<=800||rootRect.width<=520};
  })()`);
  placementChecks.push(placement);
  assert.equal(placement.viewport.width, width);
  assert.equal(placement.viewport.height, height);
  if (!placement.enforced) return;
  assert.ok(placement.pixels > 100 && placement.paintedBounds, `Narrow scene must contain actual pixels: ${q(placement)}`);
  const bounds = placement.paintedBounds;
  assert.ok(bounds.left >= placement.clip.left - 1 && bounds.right <= placement.clip.right + 1
    && bounds.top >= placement.clip.top - 1 && bounds.bottom <= placement.clip.bottom + 1,
  `Narrow scene painted pixels leave the viewport or a clipping ancestor: ${q(placement)}`);
  assert.ok(placement.textRects.length > 0, `Narrow scene brand/title text rectangles are missing: ${q(placement)}`);
  assert.equal(placement.overlaps.length, 0, `Narrow scene painted bounds intersect brand/title text: ${q(placement)}`);
}

async function simulatedGates(label) {
  const result = await renderer.evaluate(`(async()=>{
    const host=await window.mingshen.getScenePowerState(),battery=await navigator.getBattery();
    return{host,browser:{charging:battery.charging,level:battery.level,
      fixture:window.__orbitBatteryFixture?.token===${q(browserPowerToken)}&&window.__orbitBatteryFixture?.battery===battery},
      hidden:document.hidden,reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,
      flatMaterial:matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)').matches,
      motion:document.documentElement.dataset.motion,scene:${state()}};
  })()`);
  gateChecks.push({ label, ...result });
  assert.equal(result.host.allowed, true, `${label}: simulated host power gate is not enabled: ${q(result)}`);
  assert.equal(result.browser.fixture, true, `${label}: browser battery was not installed before this document: ${q(result)}`);
  assert.equal(result.browser.charging, true, q(result));
  assert.equal(result.browser.level, 1, q(result));
  assert.equal(result.hidden, false, q(result));
  assert.equal(result.reducedMotion, false, q(result));
  assert.equal(result.flatMaterial, false, q(result));
  assert.notEqual(result.motion, "off", q(result));
  return result;
}

async function verifySnapshot(label, finiteEntrance = false) {
  await renderer.send("Page.bringToFront");
  await waitFor(renderer, 'document.visibilityState==="visible"');
  if (browserSimulation) await simulatedGates(label);
  // Initial host-power IPC is asynchronous; paused is not a completed enabled-state check.
  await waitFor(renderer, `["settled","cached","unavailable"].includes(${state()})`, 12_000);
  const result = await renderer.evaluate(`(()=>{
    const canvas=document.querySelector(${q(canvas)}),data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    let pixels=0;for(let i=3;i<data.length;i+=4)if(data[i]>0)pixels++;
    return{state:canvas.dataset.orbitSceneState,pixels,width:canvas.width,height:canvas.height};
  })()`);
  assert.ok(["settled", "cached"].includes(result.state), `${label}: scene was ${result.state}`);
  assert.ok(result.pixels > 100, `${label}: empty scene: ${q(result)}`);
  const image = await renderer.evaluate(`document.querySelector(${q(canvas)}).toDataURL('image/png')`);
  const stem = label.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const path = join(evidence, `${stem}-canvas.png`);
  await writeFile(path, Buffer.from(image.split(",")[1], "base64"));
  const entrance = await renderer.evaluate(`(()=>{
    const probe=window.__orbitEntranceProbe;if(!probe)return null;
    const samples=[...probe.samples];if(probe.last&&!samples.some(sample=>sample.frame===probe.last.frame))samples.push(probe.last);
    return{frames:probe.frames,hashes:probe.hashes,elapsedMs:probe.endedAt-probe.startedAt,samples};
  })()`);
  if (finiteEntrance) {
    assert.ok(entrance && entrance.frames >= 2 && entrance.frames <= 40, `${label}: entrance is not bounded: ${q(entrance && { frames: entrance.frames, elapsedMs: entrance.elapsedMs })}`);
    assert.ok(new Set(entrance.hashes).size >= 2, `${label}: entrance canvas pixels did not change`);
  }
  const entranceSamples = [];
  for (const sample of entrance?.samples || []) {
    const samplePath = join(evidence, `${stem}-frame-${String(sample.frame).padStart(2, "0")}.png`);
    await writeFile(samplePath, Buffer.from(sample.png.split(",")[1], "base64"));
    entranceSamples.push({ frame: sample.frame, hash: sample.hash, path: samplePath });
  }
  await renderer.evaluate(`(()=>{
    const context=CanvasRenderingContext2D.prototype,clear=context.clearRect,draw=context.drawImage,put=context.putImageData;
    const initial=document.querySelector(${q(canvas)});
    window.__orbitDrawProbe={count:0,events:[],restore:()=>{context.clearRect=clear;context.drawImage=draw;context.putImageData=put}};
    const record=(canvas,method)=>{if(!canvas.matches(${q(canvas)}))return;const probe=window.__orbitDrawProbe;probe.count++;
      if(probe.events.length<10)probe.events.push({method,state:canvas.dataset.orbitSceneState,connected:canvas.isConnected,
        initial:canvas===initial,stack:new Error().stack});};
    context.clearRect=function(...args){record(this.canvas,'clearRect');return clear.apply(this,args)};
    context.drawImage=function(...args){record(this.canvas,'drawImage');return draw.apply(this,args)};
    context.putImageData=function(...args){record(this.canvas,'putImageData');return put.apply(this,args)};
    return true;
  })()`);
  await sleep(2200);
  const later = await renderer.evaluate("(()=>{const probe=window.__orbitDrawProbe;const result={count:probe.count,events:probe.events};probe.restore();delete window.__orbitDrawProbe;return result})()");
  snapshots.push({ label, ...result, path, finiteEntrance, entrance: entrance && {
    frames: entrance.frames, hashes: entrance.hashes, elapsedMs: entrance.elapsedMs, samples: entranceSamples,
  }, settledDraws: later });
  assert.equal(later.count, 0, `${label}: the settled snapshot continued drawing: ${q(later)}`);
  passed.push(`${label}: settled, ${result.pixels} nontransparent pixels, no canvas redraw for 2.2 seconds.`);
}

async function setTheme(theme) {
  if (await renderer.evaluate("document.documentElement.dataset.theme") !== theme) {
    await pointerClick(renderer, 'document.querySelector(\'.app-topbar button[aria-label="切换到日间主题"],.app-topbar button[aria-label="切换到夜间主题"]\')');
  }
  await waitFor(renderer, `document.documentElement.dataset.theme===${q(theme)}`);
  if (browserSimulation) await simulatedGates(`Theme changed to ${theme}`);
  await waitFor(renderer, `["settled","cached"].includes(${state()})`, 12_000);
  // The native view-transition top layer intentionally intercepts hit-testing while revealing the new theme.
  await waitFor(renderer, `!document.documentElement.dataset.v9Transition&&!document.getAnimations().some(animation=>
    (animation.effect?.pseudoElement?.startsWith('::view-transition')||/v9-theme/.test(animation.animationName??''))
      &&(animation.playState==='running'||animation.pending))`, 5_000);
  await renderer.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))');
}

async function openSettings() {
  await pointerClick(renderer, 'document.querySelector(\'.app-topbar button[aria-label="打开设置"],.orbit-tool-rail button[data-orbit-action="settings"]\')');
  await waitFor(renderer, 'Boolean(document.querySelector(".settings-workspace"))');
}

async function closeSettings() {
  await pointerClick(renderer, 'document.querySelector(\'.settings-content__header button[aria-label="关闭设置"]\')');
  await waitFor(renderer, '!document.querySelector(".settings-workspace")');
}

async function checkbox(label, field, enabled) {
  const control = setting(label, 'input[type="checkbox"]');
  await waitFor(renderer, `Boolean(${control})`);
  if (await renderer.evaluate(`${control}.checked`) !== enabled) await pointerClick(renderer, control);
  await waitFor(renderer, `window.mingshen.getUiPreferences().then(p=>p.${field}===${enabled})`);
}

async function selectMotion(value) {
  const control = setting("动态效果", "select");
  await pointerClick(renderer, control);
  const key = value === "off" ? "End" : "Home";
  await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: value === "off" ? 35 : 36 });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: value === "off" ? 35 : 36 });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await waitFor(renderer, `window.mingshen.getUiPreferences().then(p=>p.motion===${q(value)})`);
}

async function selectSession(sessionId) {
  const row = `[data-session-id="${sessionId}"] .session-row`;
  if (!await renderer.evaluate(`Boolean(document.querySelector(${q(row)}))`))
    await pointerClick(renderer, 'document.querySelector(".session-group__header[aria-expanded=false]")');
  await waitFor(renderer, `Boolean(document.querySelector(${q(row)}))`);
  if (!await renderer.evaluate(`Boolean(document.querySelector(${q(`${row}.session-row--selected`)}))`))
    await pointerClick(renderer, `document.querySelector(${q(row)})`);
}

async function clearDraft() {
  await pointerClick(renderer, 'document.querySelector(".composer textarea")');
  await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await waitFor(renderer, 'document.querySelector(".composer textarea").value===""');
}

async function actualPowerConditions() {
  assert.equal(browserSimulation, false, "Native power evidence must precede all simulated conditions");
  assertCurrentIdentity(await main.evaluate(processIdentityExpression), true);
  assert.equal(await renderer.evaluate('globalThis.__orbitSceneFixtureNonce'), rendererNonce, "Native power renderer ownership changed");
  const result = await renderer.evaluate(`(async()=>{
    const host=await window.mingshen.getScenePowerState(),preferences=await window.mingshen.getUiPreferences();let browser=null;
    if(navigator.getBattery)try{const battery=await navigator.getBattery();browser={charging:battery.charging,level:battery.level}}catch{}
    return{at:Date.now(),host,browser,batteryFixtureInstalled:!!window.__orbitBatteryFixture,
      reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,
      flatMaterial:matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)').matches,
      visible:document.visibilityState==='visible',transition:document.documentElement.dataset.v9Transition??null,
      preferences:{motion:preferences.motion,orbitStaticBackground:preferences.orbitStaticBackground,orbit3dEnabled:preferences.orbit3dEnabled},
      scene:${state()},flow:document.querySelector(${q(orbitFlowSelector)})?.dataset.flowState??null,
      flowPowerSource:document.querySelector(${q(orbitFlowSelector)})?.dataset.flowPowerSource??null};
  })()`);
  const native = await main.evaluate('({fixtureInstalled:!!globalThis.__orbitScenePowerFixture,observation:globalThis.__orbitNativePowerObservation?.read()??null})');
  return { ...result, native };
}

function nativeEconomyEligible(value) {
  return value.host.powerSource === "ac" && value.host.backdropBudget === "economy" && value.host.allowed === false
    && value.visible && !value.reducedMotion && !value.flatMaterial && value.preferences.motion !== "off"
    && !value.preferences.orbitStaticBackground
    && (!value.browser || value.browser.charging || value.browser.level > 0.25);
}

class NativeGateInterruptedError extends Error {}

function assertNativeEconomyConditions(value, startedAt, initialTruncated, allowTransition = false) {
  assert.equal(value.native.fixtureInstalled, false, "A main-process fixture contaminated native power evidence");
  assert.equal(value.batteryFixtureInstalled, false, "A browser battery fixture contaminated native power evidence");
  const native = value.native.observation;
  assert.equal(native?.ready, true, "The native power observer was not ready");
  assert.equal(native.active, true, "The native power observer was stopped during observation");
  assert.equal(native.truncated, initialTruncated, "Native power events overflowed during the observation window");
  assert.ok(typeof native.latestSpeedLimit === "number" && Number.isFinite(native.latestSpeedLimit), "No valid real Windows CPU speed-limit event was observed");
  assert.equal(typeof native.current?.battery, "boolean", "Native Windows battery telemetry was unavailable");
  assert.equal(native.current?.thermalError, undefined, "Native Windows thermal telemetry failed");
  const nativeGateChanged = native.current?.battery !== false || native.latestSpeedLimit < 15 || native.latestSpeedLimit >= 100
    || ["serious", "critical"].includes(native.current?.thermal)
    || native.events.some(event => event.at >= startedAt &&
      (event.type === "on-battery" || event.type === "speed-limit-change" && (event.limit < 15 || event.limit >= 100)
        || event.type === "thermal-state-change" && ["serious", "critical"].includes(event.state)));
  const visibleGateChanged = !value.visible || value.reducedMotion || value.flatMaterial || value.preferences.motion === "off"
    || value.preferences.orbitStaticBackground || value.browser && !value.browser.charging && value.browser.level <= 0.25;
  if (nativeGateChanged || visibleGateChanged) throw new NativeGateInterruptedError(`Actual native/media gate changed: ${q(value)}`);
  assert.equal(nativeEconomyEligible(value), true, `The bridge disagreed with eligible real native AC economy conditions: ${q(value)}`);
  if (!allowTransition) assert.equal(value.transition, null, "A theme transition contaminated native background pixel motion");
}

async function observeActualEconomy(initial) {
  nativeEconomyObservation = { kind: "actual-native-ac-economy", simulated: false, status: "not-applicable", initial, samples: [] };
  assert.equal(initial.batteryFixtureInstalled, false, "A browser battery fixture contaminated the native observation");
  assert.equal(initial.native.fixtureInstalled, false, "A main-process power fixture contaminated the native observation");
  assert.ok(["ac", "battery", "unknown"].includes(initial.host.powerSource), "Native power source was not provided by the product bridge");
  const actual = initial.native.observation;
  const actualNativeEconomy = actual?.ready && actual.active && actual.current?.battery === false
    && typeof actual.latestSpeedLimit === "number" && Number.isFinite(actual.latestSpeedLimit)
    && actual.latestSpeedLimit >= 15 && actual.latestSpeedLimit < 100
    && !["serious", "critical"].includes(actual.current?.thermal)
    && initial.visible && !initial.reducedMotion && !initial.flatMaterial && initial.preferences.motion !== "off"
    && !initial.preferences.orbitStaticBackground
    && (!initial.browser || initial.browser.charging || initial.browser.level > 0.25);
  if (!actualNativeEconomy) {
    nativeEconomyObservation.reason = "Actual raw Windows telemetry or actual visibility/media/preferences did not establish native AC economy eligibility.";
    limitations.push("Unmocked native AC economy motion was not eligible in this run; controlled scenarios do not replace this evidence.");
    return;
  }
  const startedAt = Date.now();
  const initialTruncated = initial.native.observation?.truncated;
  nativeEconomyObservation.status = "observing";
  nativeEconomyObservation.startedAt = startedAt;
  nativeEconomyObservation.setupSamples = [];
  try {
    assertNativeEconomyConditions(initial, startedAt, initialTruncated, true);
    const waitNative = async (expression, timeout = 12_000) => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const value = await actualPowerConditions();
        nativeEconomyObservation.setupSamples.push(value);
        if (nativeEconomyObservation.setupSamples.length > 20) nativeEconomyObservation.setupSamples.shift();
        assertNativeEconomyConditions(value, startedAt, initialTruncated, true);
        if (await renderer.evaluate(expression)) return;
        await sleep(80);
      }
      throw new Error(`Timed out waiting for native AC economy: ${expression}`);
    };
    await waitNative(`!document.documentElement.dataset.v9Transition&&!document.getAnimations().some(a=>a.playState==='running'&&String(a.effect?.pseudoElement??'').includes('view-transition'))`);
    await waitNative(`${state()}==='paused'&&document.querySelector(${q(orbitFlowSelector)})?.dataset.flowState==='economy'&&document.querySelector(${q(orbitFlowSelector)})?.dataset.flowPowerSource==='ac'`);
    const sample = async () => {
      const value = await actualPowerConditions();
      nativeEconomyObservation.samples.push(value);
      assertNativeEconomyConditions(value, startedAt, initialTruncated);
      return value;
    };
    nativeEconomyObservation.flow = await flow.idle("actual-native-ac-economy-flow", {
      record: true, expectedState: "economy", expectedPowerSource: "ac", noForegroundDrawing: true, observeConditions: sample,
    });
    for (const value of nativeEconomyObservation.samples) assertNativeEconomyConditions(value, startedAt, initialTruncated);
    nativeEconomyObservation.status = "passed";
    nativeEconomyObservation.completedAt = Date.now();
    passed.push("Actual unmocked Windows AC economy conditions retain the owned scene/particle canvases and show their measured pixel motion; the independently gated foreground 3D scene issues no draws or new WebGL contexts.");
  } catch (error) {
    nativeEconomyObservation.failure = String(error.stack || error);
    const interrupted = error instanceof NativeGateInterruptedError;
    nativeEconomyObservation.status = interrupted ? "interrupted-native-gate-change" : "failed";
    try { nativeEconomyObservation.later = await actualPowerConditions(); } catch (diagnosticError) {
      nativeEconomyObservation.diagnosticError = String(diagnosticError.stack || diagnosticError);
      throw new AggregateError([error, diagnosticError], `Native economy failure and later diagnostic read failed\nOriginal: ${String(error.stack || error)}\nDiagnostic: ${String(diagnosticError.stack || diagnosticError)}`);
    }
    if (!interrupted) throw error;
    limitations.push("Real native AC economy observation was interrupted by a recorded host gate change and is not accepted as passed. Subsequent simulated conditions remain separate.");
  }
}

try {
  await Promise.all([mkdir(workspace, { recursive: true }), mkdir(evidence, { recursive: true })]);
  const env = await isolatedEnvironment(temporary);
  const mainPort = await freePort();
  rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  child = spawn(executable, [`--inspect-brk=${mainPort}`, ...(packaged ? [] : ["."]), `--remote-debugging-port=${rendererPort}`,
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`, "--host-resolver-rules=MAP * ~NOTFOUND",
    "--proxy-server=http://127.0.0.1:1", "--proxy-bypass-list=<-loopback>", "--disable-background-networking"],
  { cwd: packaged ? dirname(executable) : resolve("apps/desktop"), env, windowsHide: true, stdio: "ignore" });
  childExited = new Promise((done) => {
    child.once("error", (error) => done({ error: String(error) }));
    child.once("exit", (code, signal) => done({ code, signal }));
  });
  stage = "startup network isolation";
  await assertOwnedListener(mainPort, child.pid, true);
  main = await connect(mainPort, "main");
  await assertOwnedListener(mainPort, child.pid);
  const paused = main.waitEvent("Debugger.paused");
  await main.send("Debugger.enable");
  await main.send("Runtime.runIfWaitingForDebugger");
  const stop = await paused;
  pausedFrame = stop.callFrames[0]?.callFrameId;
  assert.ok(pausedFrame, "Missing owned startup frame");
  const startup = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrame, returnByValue: true, expression: `(()=>{
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:electron.app.getAppPath(),userData:electron.app.getPath('userData'),
      environment:{HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,APPDATA:process.env.APPDATA,LOCALAPPDATA:process.env.LOCALAPPDATA,ProgramData:process.env.ProgramData,MSH_USER_DATA_DIR:process.env.MSH_USER_DATA_DIR}};
  })()` });
  assert.ok(!startup.exceptionDetails && startup.result.value, "Could not inspect startup identity");
  startupIdentity = startup.result.value;
  assert.equal(startupIdentity.pid, child.pid);
  assert.equal(resolve(startupIdentity.executable).toLowerCase(), resolve(executable).toLowerCase());
  assert.equal(resolve(startupIdentity.cwd).toLowerCase(), resolve(packaged ? dirname(executable) : "apps/desktop").toLowerCase());
  assertCurrentIdentity(startupIdentity, false, packaged ? 'application' : 'paused-loader');
  for (const flag of [`--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`])
    assert.ok(startupIdentity.argv.includes(flag), `Missing isolated startup argument: ${flag}`);
  const isolatedRoot = `${resolve(temporary).toLowerCase()}${sep}`;
  for (const path of [startupIdentity.userData, ...Object.values(startupIdentity.environment)])
    assert.ok(typeof path === "string" && resolve(path).toLowerCase().startsWith(isolatedRoot), "Startup data path is outside the isolated fixture");
  assert.equal(resolve(startupIdentity.environment.MSH_USER_DATA_DIR).toLowerCase(), resolve(profile).toLowerCase());
  startupVerified = true;
  const guard = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrame, returnByValue: true, expression: `(()=>{
    if(process.pid!==${child.pid})throw new Error('Inspector belongs to another process');
    const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${requireBase})('electron');
    globalThis.fetch=()=>Promise.reject(new Error('Orbit scene fixture blocks network'));
    const deny=()=>{throw new Error('Orbit scene fixture blocks network')};
    for(const name of ['http','https']){const value=builtin(name);value.request=value.get=deny}
    const net=builtin('net');net.connect=net.createConnection=net.Socket.prototype.connect=deny;
    builtin('tls').connect=deny;
    for(const name of ['dns','dns/promises']){const value=builtin(name);for(const key of Object.keys(value))if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny}
    builtin('module').syncBuiltinESMExports();
    electron.app.on('session-created',session=>session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
    const native={active:false,ready:false,initial:null,latestSpeedLimit:null,events:[],truncated:0,read:null,stop:null},listeners=[];
    const current=()=>{const value={at:Date.now(),battery:null,thermal:null};
      try{value.battery=electron.powerMonitor.isOnBatteryPower()}catch(error){value.batteryError=String(error)}
      try{value.thermal=electron.powerMonitor.getCurrentThermalState()}catch(error){value.thermalError=String(error)}return value};
    native.read=()=>({active:native.active,ready:native.ready,initial:native.initial,current:native.ready?current():null,
      latestSpeedLimit:native.latestSpeedLimit,truncated:native.truncated,events:[...native.events]});
    native.stop=()=>{for(const [type,listener]of listeners)electron.powerMonitor.removeListener(type,listener);native.active=false;return native.read()};
    globalThis.__orbitNativePowerObservation=native;
    void electron.app.whenReady().then(()=>{
      native.ready=true;native.initial=current();native.active=true;
      for(const type of ['speed-limit-change','thermal-state-change','on-ac','on-battery']){
        const listener=(...args)=>{const event={at:Date.now(),type,limit:args[0]?.limit,state:args[0]?.state};
          if(type==='speed-limit-change')native.latestSpeedLimit=args[0]?.limit;native.events.push(event);if(native.events.length>128){native.events.shift();native.truncated++}};
        listeners.push([type,listener]);electron.powerMonitor.on(type,listener);
      }
    });
    return true;
  })()` });
  assert.ok(!guard.exceptionDetails && guard.result.value, "Could not isolate startup network");
  networkGuardInstalled = true;
  await main.send("NodeWorker.enable", { waitForDebuggerOnStart: false });
  await main.send("Debugger.resume");
  pausedFrame = undefined;
  await main.send("Debugger.disable");
  await assertOwnedListener(rendererPort, child.pid, true);
  renderer = await connect(rendererPort, "renderer");
  await assertOwnedListener(rendererPort, child.pid);
  identity = await main.evaluate(`(()=>{const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    return{pid:process.pid,executable:process.execPath,userData:electron.app.getPath('userData'),appPath:electron.app.getAppPath(),isPackaged:electron.app.isPackaged}})()`);
  assert.equal(identity.pid, child.pid);
  assert.equal(resolve(identity.executable).toLowerCase(), resolve(executable).toLowerCase());
  assert.equal(resolve(identity.userData).toLowerCase(), resolve(profile).toLowerCase());
  assert.equal(resolve(identity.appPath).toLowerCase(), resolve(packaged ? join(dirname(executable), "resources", "app.asar") : "apps/desktop").toLowerCase());
  if (packaged) assert.equal(identity.isPackaged, true);
  assertCurrentIdentity(await main.evaluate(processIdentityExpression), true);
  mainVerified = true;
  stage = "renderer ownership";
  await bindRenderer();
  await presentation.apply();
  await waitFor(renderer, "Boolean(window.mingshen?.getAppInfo)");
  identity.version = await renderer.evaluate("window.mingshen.getAppInfo().then(info=>info.version)");
  assert.equal(identity.version, "1.3.91");
  buildObservation.before = await captureRendererBuild(renderer, {
    isVerified: () => rendererVerified,
    verify: async () => {
      assertCurrentIdentity(await main.evaluate(processIdentityExpression), true);
      assert.equal(await renderer.evaluate('globalThis.__orbitSceneFixtureNonce'), rendererNonce,
        'Renderer ownership changed before build observation');
    },
  });
  await viewportInitial();
  stage = "first-run agreements";
  await acceptPolicies(renderer);
  passed.push("Three agreements were clicked in a new isolated profile.");

  stage = "isolated model and empty workspace";
  const fixture = await renderer.evaluate(`(async()=>{
    const provider=await window.mingshen.createProvider({name:'Orbit scene fixture',baseUrl:'http://127.0.0.1:1/v1',protocol:'openai_responses',authMode:'bearer',apiKey:'fixture-only',keyLabel:'Fixture',neverReveal:true});
    const model=await window.mingshen.createModel({providerId:provider.id,modelId:'orbit-scene-fixture',displayName:'Orbit scene fixture',contextWindow:128000,maxOutputTokens:4096,inputModalities:['text'],toolCalls:false,parallelToolCalls:false,reasoningLevels:['none'],anthropicNoneBehavior:'disabled'});
    await window.mingshen.setModelRetrySettings({maxRetries:0});
    return{providerId:provider.id,modelId:model.models[0].id};
  })()`);
  await reload(".empty-work");
  assert.equal(await renderer.evaluate(`Boolean(document.querySelector(${q(canvas)}))`), false, "Simple theme must not mount the scene");
  await openSettings();
  await pointerClick(renderer, 'document.querySelector(\'.interface-style-option[data-interface-style="orbit"]\')');
  await waitFor(renderer, 'window.mingshen.getUiPreferences().then(p=>p.interfaceStyle==="orbit")');
  const styleDocument = randomUUID();
  await renderer.evaluate(`window.__orbitReload=${q(styleDocument)};true`);
  rendererVerified = false;
  await pointerClick(renderer, 'document.querySelector(".interface-style-apply")');
  await bindRenderer(styleDocument);
  await waitFor(renderer, '!window.__orbitReload&&document.documentElement.dataset.interfaceStyle==="orbit"&&Boolean(document.querySelector(".empty-work"))');
  await waitFor(renderer, `Boolean(document.querySelector(${q(canvas)}))`);
  power = await actualPowerConditions();
  stage = "actual native AC economy background";
  await observeActualEconomy(power);
  const browserAllows = !power.browser || power.browser.charging || power.browser.level > 0.25;
  if (power.host.allowed && browserAllows && !power.reducedMotion) {
    try {
      await verifySnapshot("Actual host power and motion preferences");
    } catch (error) {
      const later = await renderer.evaluate(`(async()=>{
        const host=await window.mingshen.getScenePowerState();let browser=null;
        if(navigator.getBattery)try{const b=await navigator.getBattery();browser={charging:b.charging,level:b.level}}catch{}
        return{host,browser,reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches};
      })()`);
      const browserNowAllows = !later.browser || later.browser.charging || later.browser.level > 0.25;
      if (later.host.allowed && browserNowAllows && !later.reducedMotion) throw error;
      await waitFor(renderer, `${state()}==='paused'`, 12_000);
      power = { ...power, later, interruptedEnabledCheck: String(error.stack || error) };
      passed.push("A real host power/motion transition correctly paused the scene during the enabled-state observation.");
      limitations.push("Actual enabled rendering was interrupted by a later real host gate change; subsequent enabled rendering uses simulated fixture conditions.");
    }
  } else {
    await waitFor(renderer, `${state()}==='paused'`, 12_000);
    passed.push("Actual host conditions correctly pause the independent 3D scene.");
    limitations.push("Actual full-budget 3D rendering was not established; subsequent enabled 3D rendering uses simulated fixture conditions.");
  }
  nativePowerObservation = await main.evaluate('globalThis.__orbitNativePowerObservation.stop()');

  stage = "simulated power and motion conditions";
  browserSimulation = true;
  await renderer.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  await main.evaluate(`(()=>{const e=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const monitor=e.powerMonitor,controlled=new Set(['speed-limit-change','thermal-state-change','on-ac','on-battery']);
    const events=[];
    const record=(source,type,args)=>{events.push({source,type,limit:args[0]?.limit,state:args[0]?.state});if(events.length>64)events.shift()};
    const originalListeners=new Map();
    // Native Electron events can bypass a replaced JS emit method; isolate their listeners instead.
    for(const type of controlled){
      const listeners=monitor.listeners(type),expected={
        'speed-limit-change':'onSpeed','thermal-state-change':'onThermal','on-ac':'onAc','on-battery':'onBattery'}[type];
      if(listeners.length!==1||listeners[0].name!==expected)throw new Error('Unexpected product power listeners: '+type);
      originalListeners.set(type,listeners);
      for(const listener of listeners)monitor.removeListener(type,listener);
      monitor.on(type,(...args)=>record('host-suppressed',type,args));
    }
    globalThis.__orbitScenePowerFixture={events,emit:(type,...args)=>{
      if(!controlled.has(type))throw new Error('Unexpected fixture power event');
      record('fixture',type,args);for(const listener of originalListeners.get(type))listener.apply(monitor,args);return true;
    }};
    const fixture=globalThis.__orbitScenePowerFixture;
    fixture.emit('speed-limit-change',{limit:100});fixture.emit('thermal-state-change',{state:'nominal'});fixture.emit('on-ac');return true})()`);
  await reload(".empty-work");
  simulatedPower = await renderer.evaluate(`(async()=>{
    const host=await window.mingshen.getScenePowerState();let browser=null;
    if(navigator.getBattery)try{const b=await navigator.getBattery();browser={charging:b.charging,level:b.level}}catch{}
    return{host,browser,hidden:document.hidden,reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,scene:${state()}};
  })()`);
  await verifySnapshot("Simulated AC and no reduced motion", true);
  limitations.push("Power events and browser battery state were simulated after recording the actual host state; native power events are recorded and suppressed during these controlled scenarios. This does not verify the Windows battery-saver switch.");
  for (const theme of ["night", "day"]) {
    stage = `empty workspace ${theme}`;
    await setTheme(theme);
    for (const [width, height] of [[1440, 900], [800, 600]]) {
      await viewport(width, height);
      await capture(`empty-work-${theme}-${width}x${height}-simulated-ac`);
    }
    await viewport(1440, 900);
    await flow.idle(`empty-work-${theme}-flow`);
  }
  await renderer.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await main.evaluate("globalThis.__orbitScenePowerFixture.emit('on-battery');true");
  await waitFor(renderer, `["paused","cached"].includes(${state()})`);
  await waitFor(renderer, `document.querySelector(${q(orbitFlowSelector)})?.dataset.flowState==="economy"`);
  await flow.idle("simulated-economy-flow", { record: false });
  await main.evaluate("globalThis.__orbitScenePowerFixture.emit('on-ac');true");
  await waitFor(renderer, `["settled","cached"].includes(${state()})`, 12_000);
  await renderer.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await waitFor(renderer, `["paused","cached"].includes(${state()})`);
  await renderer.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  await waitFor(renderer, `["settled","cached"].includes(${state()})`, 12_000);
  await main.evaluate(`(()=>{const e=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const w=e.BrowserWindow.getAllWindows().find(win=>/\\/renderer\\/index\\.html/.test(win.webContents.getURL()));if(!w)throw new Error('Missing main window');w.hide();return true})()`);
  await waitFor(renderer, `document.hidden&&["paused","cached"].includes(${state()})`);
  await main.evaluate(`(()=>{const e=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const w=e.BrowserWindow.getAllWindows().find(win=>/\\/renderer\\/index\\.html/.test(win.webContents.getURL()));if(!w)throw new Error('Missing main window');w.show();return true})()`);
  await waitFor(renderer, `!document.hidden&&["settled","cached"].includes(${state()})`, 12_000);
  passed.push("Simulated battery, reduced motion and a genuinely hidden window stop the renderer and retain only a cached frame when one exists.");

  stage = "appearance controls";
  await openSettings();
  await flow.idle("settings-open-persistent-flow", { record: false });
  await checkbox("光轨：静态背景", "orbitStaticBackground", true);
  await waitFor(renderer, `!document.querySelector(${q(canvas)})`);
  await closeSettings();
  await sleep(1_000);
  await flow.paused("static-background-flow");
  await capture("static-background-natural-workspace");
  await openSettings();
  await checkbox("光轨：静态背景", "orbitStaticBackground", false);
  await checkbox("光轨：3D 背景", "orbit3dEnabled", false);
  await waitFor(renderer, `!document.querySelector(${q(canvas)})`);
  await closeSettings();
  await sleep(1_000);
  await waitFor(renderer, `!document.querySelector(${q(canvas)})`);
  await flow.idle("3d-disabled-natural-workspace-flow", { record: false });
  await capture("3d-disabled-natural-workspace");
  await openSettings();
  await checkbox("光轨：3D 背景", "orbit3dEnabled", true);
  await selectMotion("off");
  await waitFor(renderer, `!document.querySelector(${q(canvas)})`);
  await closeSettings();
  await sleep(1_000);
  await flow.paused("motion-off-natural-workspace-flow");
  await openSettings();
  await selectMotion("system");
  await closeSettings();
  await waitFor(renderer, `["settled","cached"].includes(${state()})`, 12_000);
  passed.push("The visible static-background, 3D and motion controls persist changes and unmount the scene when disabled.");

  stage = "empty conversation";
  const session = await renderer.evaluate(`window.mingshen.createSession({title:'Orbit scene fixture',workspacePath:${q(workspace)},providerId:${q(fixture.providerId)},modelId:${q(fixture.modelId)},permissionMode:'request_approval',reasoningLevel:null})`);
  await reload(".session-group__header");
  await selectSession(session.id);
  await waitFor(renderer, `Boolean(document.querySelector('.conversation-empty ${canvas}'))`);
  await verifySnapshot("Empty conversation under simulated AC", true);
  for (const theme of ["night", "day"]) {
    await setTheme(theme);
    for (const [width, height] of [[1440, 900], [800, 600]]) {
      await viewport(width, height);
      await capture(`empty-session-${theme}-${width}x${height}-simulated-ac`);
    }
    await viewport(1440, 900);
    await flow.idle(`empty-session-${theme}-flow`, { record: false });
  }
  stage = "natural typing preserves the window-owned background";
  await pointerClick(renderer, 'document.querySelector(".composer textarea")');
  await flow.idle("composer-typing-persistent-flow", { record: false, activity: () => renderer.send("Input.insertText", { text: "x" }) });
  await clearDraft();
  stage = "send retains only a cached history frame";
  await renderer.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await pointerClick(renderer, 'document.querySelector(".composer textarea")');
  await renderer.send("Input.insertText", { text: "Orbit scene test message" });
  await renderer.evaluate(`(()=>{
    const get=HTMLCanvasElement.prototype.getContext;
    window.__orbitContextProbe={count:0,restore:()=>HTMLCanvasElement.prototype.getContext=get};
    HTMLCanvasElement.prototype.getContext=function(kind,...args){if(/webgl/i.test(kind))window.__orbitContextProbe.count++;return get.call(this,kind,...args)};
    return true;
  })()`);
  await pointerClick(renderer, 'document.querySelector("[data-testid=chat-composer-send]")');
  await waitFor(renderer, `Boolean(document.querySelector(".orbit-scene--backdrop"))&&${state()}==='cached'`, 30_000);
  await verifySnapshot("History backdrop after composer send");
  const webglRequests=await renderer.evaluate("(()=>{const count=window.__orbitContextProbe.count;window.__orbitContextProbe.restore();delete window.__orbitContextProbe;return count})()");
  assert.equal(webglRequests, 0, "Sending must reuse the cached frame without requesting WebGL");
  await capture("history-backdrop-simulated-ac");
  passed.push("Composer send mounts a bounded cached history frame without requesting WebGL; fixture network is blocked.");
  await flow.idle("history-idle-day-flow");
  await setHistoryTheme("night");
  await flow.idle("history-idle-night-flow");

  stage = "natural scrolling preserves the window-owned history background";
  const scrollingSession = await renderer.evaluate(`window.mingshen.createSession({title:'Flow scroll fixture',workspacePath:${q(workspace)},providerId:${q(fixture.providerId)},modelId:${q(fixture.modelId)},permissionMode:'request_approval',reasoningLevel:null})`);
  assertCurrentIdentity(await main.evaluate(processIdentityExpression), true);
  const database = join(profile, "mingshen.db");
  assert.ok(resolve(database).toLowerCase().startsWith(`${resolve(temporary)}${sep}`.toLowerCase()));
  const seeded = await main.evaluate(`(()=>{
    const db=new(process.getBuiltinModule('node:sqlite').DatabaseSync)(${q(database)});
    try{
      db.exec('begin immediate');const insert=db.prepare('insert into messages(id,session_id,seq,role,parts_json,created_at) values(?,?,?,?,?,?)');
      for(let index=1;index<=32;index++)insert.run('flow-scroll-'+index,${q(scrollingSession.id)},index,index%2?'user':'assistant',
        JSON.stringify([{type:'text',text:'Synthetic background scroll fixture '+index+'. '+'Visible conversation history with a stable reading surface. '.repeat(24)}]),'2026-01-01T00:00:00.000Z');
      db.exec('commit');return db.prepare('select count(*) as count from messages where session_id=?').get(${q(scrollingSession.id)}).count;
    }catch(error){try{db.exec('rollback')}catch{}throw error}finally{db.close()}
  })()`);
  assert.equal(seeded, 32);
  await reload(".session-group__header");
  await selectSession(scrollingSession.id);
  await waitFor(renderer, 'document.querySelector(".conversation-scroll").scrollHeight>document.querySelector(".conversation-scroll").clientHeight+200');
  await flow.idle("scrollable-history-idle-flow", { record: false });
  const scrollPoint = await renderer.evaluate(`(()=>{const element=document.querySelector('.conversation-scroll'),r=element.getBoundingClientRect();
    return{x:r.left+r.width*.5,y:r.top+r.height*.5,before:element.scrollTop,
      delta:element.scrollTop>100?-74:74}})()`);
  await flow.idle("conversation-scrolling-persistent-flow", { record: false, activity: () => renderer.send("Input.dispatchMouseEvent", {
    type: "mouseWheel", x: scrollPoint.x, y: scrollPoint.y, deltaX: 0, deltaY: scrollPoint.delta, pointerType: "mouse",
  }) });
  assert.ok(await renderer.evaluate(`Math.abs(document.querySelector('.conversation-scroll').scrollTop-${q(scrollPoint.before)})>1`),
    "The trusted wheel input did not scroll the conversation");
  passed.push("The original window-owned scene and particle canvases retain visible pixel motion in both palettes during idle, trusted typing and scrolling; foreground 3D cached-frame checks remain independent.");
  assert.deepEqual(errors, []);
  completed = true;
} catch (error) {
  failure = String(error.stack || error);
  console.error(`FAILED at ${stage}: ${failure}`);
  if (rendererVerified && flow) failureFlowDiagnostics = await flow.inspect().catch((error) => ({ error: String(error) }));
  if (rendererVerified) failureDiagnostics = await renderer.evaluate(`(async()=>{
    const scene=document.querySelector(${q(canvas)}),probe=window.__orbitEntranceProbe;
    const host=await window.mingshen.getScenePowerState(),battery=await navigator.getBattery();
    return{scene:scene?.dataset.orbitSceneState,hidden:document.hidden,visibility:document.visibilityState,
      host,battery:{charging:battery.charging,level:battery.level,fixture:window.__orbitBatteryFixture?.battery===battery},
      reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,
      flatMaterial:matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)').matches,
      root:{...document.documentElement.dataset},preferences:await window.mingshen.getUiPreferences(),
      viewport:{width:innerWidth,height:innerHeight,scale:devicePixelRatio},probe:probe&&{frames:probe.frames,hashes:probe.hashes,
        startedAt:probe.startedAt,endedAt:probe.endedAt},resources:performance.getEntriesByType('resource').map(entry=>entry.name).filter(name=>/orbit|three/.test(name))};
  })()`).catch((error) => ({ error: String(error) }));
  if (rendererVerified) await capture("failure").catch(() => {});
  process.exitCode = 1;
} finally {
  if (rendererVerified && renderer && buildObservation.before) {
    try {
      buildObservation.after = await verifyRendererBuild(renderer, buildObservation.before, {
        isVerified: () => rendererVerified,
        verify: async () => {
          assertCurrentIdentity(await main.evaluate(processIdentityExpression), true);
          assert.equal(await renderer.evaluate('globalThis.__orbitSceneFixtureNonce'), rendererNonce,
            'Renderer ownership changed before final build observation');
        },
      });
    } catch (error) {
      failure ??= `Final build observation failed: ${String(error.stack || error)}`;
      process.exitCode = 1;
    }
  }
  if (mainVerified && main) {
    try { powerEvents = await main.evaluate('globalThis.__orbitScenePowerFixture?.events??null'); } catch {}
    try { nativePowerObservation = await main.evaluate('globalThis.__orbitNativePowerObservation?.stop()??null'); } catch {}
  }
  const cleanupFailure = (error) => {
    const details = `Fixture shutdown failed: ${String(error.stack || error)}`;
    failure = failure ? `${failure}\n\n${details}` : details;
    console.error(details);
    process.exitCode = 1;
  };
  if (presentation.receipt.original) {
    try { await presentation.restore(); } catch (error) { cleanupFailure(error); }
  }
  if (child?.exitCode === null && child?.signalCode === null) {
    let requested = false;
    if (startupVerified && pausedFrame) {
      try {
        const current = await main.send('Debugger.evaluateOnCallFrame', { callFrameId: pausedFrame, returnByValue: true, expression: processIdentityExpression });
        assert.ok(!current.exceptionDetails, 'Could not recheck paused ownership before quit');
        assertCurrentIdentity(current.result.value, false, packaged ? 'application' : 'paused-loader');
        const quit = await main.send('Debugger.evaluateOnCallFrame', { callFrameId: pausedFrame, returnByValue: true, expression: `(()=>{
          if(process.pid!==${child.pid})throw new Error('Startup ownership changed before quit');
          const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${requireBase})('electron');
          if(!${networkGuardInstalled}){
            const deny=()=>{throw new Error('Orbit scene fixture blocks network during shutdown')};
            globalThis.fetch=()=>Promise.reject(new Error('Orbit scene fixture blocks network during shutdown'));
            for(const name of ['http','https']){const value=builtin(name);value.request=value.get=deny}
            const net=builtin('net');net.connect=net.createConnection=net.Socket.prototype.connect=deny;
            builtin('tls').connect=deny;
            for(const name of ['dns','dns/promises']){const value=builtin(name);for(const key of Object.keys(value))if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny}
            builtin('module').syncBuiltinESMExports();
            electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
              {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
          }
          electron.app.once('ready',()=>electron.app.quit());setTimeout(()=>electron.app.quit(),0);return true;
        })()` });
        assert.ok(!quit.exceptionDetails && quit.result.value, 'Could not guard and schedule paused normal quit');
        await main.send('Debugger.resume');
        pausedFrame = undefined;
        requested = true;
      } catch (error) { cleanupFailure(error); }
    } else if (mainVerified || startupVerified) {
      try {
        assertCurrentIdentity(await main.evaluate(processIdentityExpression), mainVerified);
        if (rendererVerified && renderer) {
          assert.equal(await renderer.evaluate('globalThis.__orbitSceneFixtureNonce'), rendererNonce, 'Renderer ownership changed before quit');
          await renderer.evaluate('setTimeout(()=>void window.mingshen.desktopAction("quit"),50);true');
        } else await main.evaluate(`setTimeout(()=>process.getBuiltinModule('module').createRequire(${requireBase})('electron').app.quit(),50);true`);
        requested = true;
      } catch (error) { cleanupFailure(error); }
    }
    if (!requested) cleanupFailure(new Error('No fully verified application was available for normal quit; the owned process and fixture were left intact'));
  }
  renderer?.close();
  main?.close();
  if (child) {
    let exitTimer;
    try {
      exit = await Promise.race([childExited, new Promise((done) => { exitTimer = setTimeout(() => done(null), 40_000); })]);
    } finally {
      clearTimeout(exitTimer);
    }
    if (!exit) {
      child.unref();
      exit = { error: "Natural exit timed out; the owned process and fixture were left intact", stillRunning: true };
    }
    if (exit.code !== 0 || exit.signal || exit.stillRunning) {
      failure ??= `Abnormal fixture exit: ${q(exit)}`;
      console.error(failure);
      process.exitCode = 1;
    }
  }
  const functionalSuccess = completed && process.exitCode !== 1;
  const functionalFailure = failure ?? null;
  const writeResult = (file = "result.json", functionalOnly = false) => writeFile(join(evidence, file), JSON.stringify({
    success: functionalOnly ? functionalSuccess : functionalSuccess && cleanup === "removed",
    functionalSuccess, functionalFailure, version: "1.3.91", packaged: Boolean(packaged), stage, identity,
    mainVerified, rendererVerified, startupVerified, startupIdentity, networkGuardInstalled, buildObservation,
    exit, actualPower: power, nativePowerObservation, nativeEconomyObservation, simulatedPower, powerEvents, captures, snapshots, gateChecks, placementChecks, viewportChecks,
    flow: flowProbes.map((probe) => ({ thresholds: probe.thresholds, checks: probe.checks, captures: probe.captures, recordings: probe.recordings })),
    workerDebugger, workerFailure, rendererBindingDiagnostics, presentation: presentation.receipt, passed, errors, failure, failureDiagnostics, failureFlowDiagnostics, limitations,
    cleanup, cleanupError, retainedTemporary: cleanup === "removed" ? null : temporary,
    retainedFixtureOnFailure: functionalSuccess ? null : temporary,
    boundaries: ["Synthetic provider and isolated workspace/profile; all HTTP and WebSocket requests are blocked.",
      "Screenshots and canvas measurements require human visual review; these checks do not prove all long-session performance or installed-package behavior.",
      "Native AC economy samples precede battery/media emulation, exclude whole title/brand regions, and bind measured CSS pixel motion to actual bridge/Windows gate samples. Canvas counters cover relevant visible layers' listed drawing methods; WebGL counters cover renderer JavaScript clear/draw and new-context calls, not browser compositor/GPU-driver internals.",
      "Functional evidence is written before bounded owned-root cleanup. Locked system logs remain untouched and cleanup failure is reported separately from the functional result."],
  }, null, 2));
  await mkdir(evidence, { recursive: true });
  cleanup = functionalSuccess ? "pending" : "retained-failure";
  await writeResult("functional-result.json", true);
  await writeResult();
  console.log(`Check evidence before cleanup: ${join(evidence, "result.json")}`);
  if (functionalSuccess) {
    try {
      await removeOwnedSmokeDirectory(temporary, "mingshen-orbit-scene-");
      cleanup = "removed";
    } catch (error) {
      cleanup = "retained";
      cleanupError = String(error.stack || error);
      failure ??= `Fixture cleanup failed: ${cleanupError}`;
      process.exitCode = 1;
      console.error(`Fixture cleanup retained: ${cleanupError}`);
    }
  }
  await writeResult();
  console.log(`Evidence: ${join(evidence, "result.json")}`);
}

async function viewportInitial() {
  await renderer.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
}

async function setHistoryTheme(theme) {
  if (await renderer.evaluate("document.documentElement.dataset.theme") !== theme)
    await pointerClick(renderer, 'document.querySelector(\'.app-topbar button[aria-label="切换到日间主题"],.app-topbar button[aria-label="切换到夜间主题"]\')');
  await waitFor(renderer, `document.documentElement.dataset.theme===${q(theme)}`);
}
