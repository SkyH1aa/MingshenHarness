import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cpus, release, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { sleep, waitFor } from "./desktop-smoke-fixture.mjs";
import { createV1392DesktopFixture } from "./v1392-desktop-fixture.mjs";

const q = JSON.stringify;
const roundsSetting = process.env.MSH_POPUP_ROUNDS ?? "3";
assert.ok(/^[1-6]$/.test(roundsSetting), "MSH_POPUP_ROUNDS must be an integer from 1 to 6");
const rounds = Number(roundsSetting);
const runToken = randomUUID();
const prompts = Object.freeze({
  "simple-stream": `POPUP_RESPONSIVENESS_SIMPLE_${runToken}`,
  "orbit-stream": `POPUP_RESPONSIVENESS_ORBIT_${runToken}`,
});
const thresholds = Object.freeze({
  popupP95Ms: 1000,
  popupMaxMs: 3000,
  frameP95Ms: 250,
  frameMaxMs: 2500,
  longTaskMinimumMs: 50,
  longTaskMaxMs: 1500,
  busyWindowMs: 1000,
  busyWindowBlockedMs: 500,
  sustainedBusyWindowCount: 3,
});
const machine = {
  platform: process.platform,
  architecture: process.arch,
  osRelease: release(),
  logicalCpus: cpus().length,
  cpuModel: cpus()[0]?.model ?? null,
  totalMemoryBytes: totalmem(),
};
const snapshots = [];
const failures = [];
const passes = [];
let streamReleased = false;
let streamChunks = 0;
let streamStarted = false;
let activePrompt = null;
const streamRequestCounts = new Map();
let diaryRequests = 0;
let sessionId;

const settingsTrigger = "[...document.querySelectorAll('.app-topbar button,.orbit-tool-rail button')].find(e=>/^(打开设置|Open settings)$/.test(e.getAttribute('aria-label')||''))";
const settingsReady = "Boolean(document.querySelector('.settings-workspace'))";
const settingsGone = "!document.querySelector('.settings-workspace')";
const settingsClose = "[...document.querySelectorAll('.settings-content__header button')].find(e=>/^(关闭设置|Close settings)$/.test(e.getAttribute('aria-label')||''))";
const navProviders = "[...document.querySelectorAll('.settings-nav button')].find(e=>/供应商与模型|Providers/.test(e.textContent))";
const navProvidersActive = "[...document.querySelectorAll('.settings-nav button')].some(e=>/供应商与模型|Providers/.test(e.textContent)&&e.classList.contains('settings-nav__item--active'))";
const navContext = "[...document.querySelectorAll('.settings-nav button')].find(e=>/上下文与压缩|Context/.test(e.textContent))";
const navContextActive = "[...document.querySelectorAll('.settings-nav button')].some(e=>/上下文与压缩|Context/.test(e.textContent)&&e.classList.contains('settings-nav__item--active'))";
const navAgents = "[...document.querySelectorAll('.settings-nav button')].find(e=>/Agent 配置|Agents/.test(e.textContent))";
const navAgentsActive = "[...document.querySelectorAll('.settings-nav button')].some(e=>/Agent 配置|Agents/.test(e.textContent)&&e.classList.contains('settings-nav__item--active'))";
const navHistory = "[...document.querySelectorAll('.settings-nav button')].find(e=>/快照与轨迹|Snapshots and traces/.test(e.textContent))";
const tracePicker = ".runtime-history-split > div:not(.snapshot-settings) .runtime-history-session";
const confirmTrigger = "document.querySelector('.provider-list > div:not([hidden]) .provider-section__header .btn--danger')";
const confirmReady = "Boolean(document.querySelector('.mingshen-dialog[role=alertdialog]'))";
const paletteTrigger = "document.querySelector('.app-topbar button[aria-label=\"命令面板\"], .app-topbar button[aria-label=\"Command palette\"]')";
const paletteReady = "Boolean(document.querySelector('.command-palette__backdrop'))";
const paletteGone = "!document.querySelector('.command-palette__backdrop')";
const modelTrigger = "document.querySelector('.app-body:not([hidden]) .chat-model-picker .model-picker__trigger')";
const modelReady = "Boolean(document.querySelector('.model-picker__panel'))";
const modelGone = "!document.querySelector('.model-picker__panel')";
const newSessionTrigger = "document.querySelector('.session-new-button')";
const newSessionReady = "Boolean(document.querySelector('.dialog[role=\"dialog\"] #new-session-title'))";
const newSessionGone = "!document.querySelector('.dialog[role=\"dialog\"] #new-session-title')";
const newSessionClose = "document.querySelector('.dialog[role=\"dialog\"] .dialog__header button.icon-button')";

const fixture = await createV1392DesktopFixture({
  requireBuildReceipt: true,
  respond: async ({ body, response, finish, receipt }) => {
    if (body.instructions?.includes("[PROJECT_MEMORY_SUMMARY]")) {
      diaryRequests += 1;
      receipt.scenario = `popup-diary-${diaryRequests}`;
      finish(diaryRequests === 2 ? "too short" :
        "本次检查隔离桌面中的会话设置与弹窗响应，在持续接收消息时重复切换窗口并打开菜单，随后核对侧栏计时、消息记录和项目记忆状态。");
      return;
    }
    const serialized = q(body.input ?? []);
    const phase = Object.keys(prompts).find(key => prompts[key] === activePrompt);
    if (!phase || !serialized.includes(activePrompt)) {
      finish("Synthetic popup auxiliary response.");
      return;
    }
    receipt.scenario = `popup-responsiveness-${phase}-held-stream`;
    assert.equal(activePrompt, prompts[phase], "The held stream must match the active popup phase");
    const phaseRequestCount = (streamRequestCounts.get(phase) ?? 0) + 1;
    streamRequestCounts.set(phase, phaseRequestCount);
    if (phaseRequestCount !== 1) {
      finish("Duplicate synthetic popup request completed without a second held stream.");
      return;
    }
    assert.ok(!response.headersSent, "The held stream must own its SSE response");
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    const delta = text => {
      if (!response.destroyed && !response.writableEnded)
        response.write(`data: ${q({ type: "response.output_text.delta", delta: text })}\n\n`);
    };
    delta("POPUP_STREAM_ACTIVE\n");
    streamStarted = true;
    while (!streamReleased && !response.destroyed && !response.writableEnded) {
      await sleep(24);
      if (streamReleased || response.destroyed || response.writableEnded) break;
      streamChunks += 1;
      delta(streamChunks % 12 === 0 ? `\n- stream checkpoint ${streamChunks} remains active\n` : `chunk-${streamChunks} `);
    }
    if (streamReleased && !response.destroyed && !response.writableEnded) finish("POPUP_STREAM_COMPLETE");
  },
});

let currentStage = "setup";
const setStage = value => {
  currentStage = value;
  fixture.setStage(value);
};

const withTimeout = (promise, ms, label) => Promise.race([
  promise,
  sleep(ms).then(() => {
    throw new Error(`${label} timed out after ${ms}ms`);
  }),
]);

async function ensureSidebar() {
  if (await fixture.renderer.evaluate("Boolean(document.querySelector('.app-body:not([hidden]) .sidebar-host:not([hidden])'))")) return;
  const toggle = "[...document.querySelectorAll('.app-topbar button,.orbit-workspace-header button')].find(e=>/^(展开会话栏|展开对话栏|Expand session sidebar|Expand chat sidebar)$/.test(e.getAttribute('aria-label')||''))";
  if (await fixture.renderer.evaluate(`Boolean(${toggle})`)) await fixture.click(toggle);
  await waitFor(fixture.renderer, "Boolean(document.querySelector('.app-body:not([hidden]) .sidebar-host:not([hidden])'))", 10_000);
}

async function expandSessionGroups() {
  for (let pass = 0; pass < 3; pass += 1) {
    let clicked = 0;
    for (const candidate of [".session-group__header[aria-expanded=false]", ".session-group__show-all[aria-expanded=false]"]) {
      const count = await fixture.renderer.evaluate(`document.querySelectorAll(${q(candidate)}).length`);
      for (let index = 0; index < count; index += 1) {
        if (!(await fixture.renderer.evaluate(`Boolean(document.querySelector(${q(candidate)}))`))) break;
        await fixture.click(`document.querySelector(${q(candidate)})`);
        clicked += 1;
      }
    }
    if (!clicked) return;
  }
}

async function selectSession(id) {
  const row = `[data-session-id="${id}"] .session-row`;
  const selected = `[data-session-id="${id}"] .session-row--selected`;
  await ensureSidebar();
  if (!(await fixture.renderer.evaluate(`Boolean(document.querySelector(${q(row)}))`))) await expandSessionGroups();
  await waitFor(fixture.renderer, `Boolean(document.querySelector(${q(row)}))`, 20_000);
  if (!(await fixture.renderer.evaluate(`Boolean(document.querySelector(${q(selected)}))`)))
    await fixture.click(`document.querySelector(${q(row)})`);
  await waitFor(fixture.renderer, `Boolean(document.querySelector(${q(selected)}))&&Boolean(document.querySelector('.app-body:not([hidden]) .composer textarea'))`, 20_000);
  if (await fixture.renderer.evaluate("Boolean(document.querySelector('.app-body[data-sidebar-drawer=true] .sidebar-host:not([hidden])'))"))
    await fixture.click("[...document.querySelectorAll('.app-topbar button,.orbit-workspace-header button')].find(e=>/^(收起会话栏|收起对话栏|Collapse session sidebar|Collapse chat sidebar)$/.test(e.getAttribute('aria-label')||''))");
  await waitFor(fixture.renderer, "!document.querySelector('.workbench-drawer-scrim')");
}

async function readOwnedWindowState() {
  const url = await withTimeout(fixture.renderer.evaluate("location.href"), 5000, "Owned renderer URL");
  const requireBase = q(resolve("apps/desktop/package.json"));
  return withTimeout(fixture.main.evaluate(`(()=>{
    if(process.pid!==${fixture.pid})throw new Error('Owned popup window PID changed');
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const windows=electron.BrowserWindow.getAllWindows().filter(window=>!window.isDestroyed()&&window.webContents.getURL()===${q(url)});
    if(windows.length!==1)throw new Error('Expected exactly one owned popup window');
    const window=windows[0];
    if(!window.__popupHealth){
      const events=window.__popupHealth=[];
      for(const name of ['unresponsive','responsive'])window.on(name,()=>events.push({name,at:Date.now()}));
    }
    return {pid:process.pid,windowId:window.id,visible:window.isVisible(),minimized:window.isMinimized(),
      events:window.__popupHealth,
      focused:window.isFocused(),alwaysOnTop:window.isAlwaysOnTop(),bounds:window.getBounds(),
      webContentsFocused:window.webContents.isFocused(),webContentsLoading:window.webContents.isLoading()};
  })()`), 5000, "Owned window state");
}

async function reloadWhileHidden() {
  const owned = await readOwnedWindowState();
  const url = await fixture.renderer.evaluate("location.href");
  const setHidden = (hide) => fixture.main.evaluate(`(()=>{
    if(process.pid!==${fixture.pid})throw new Error('Window process changed');
    const electron=process.getBuiltinModule('module').createRequire(${q(resolve("apps/desktop/package.json"))})('electron');
    const w=electron.BrowserWindow.fromId(${owned.windowId});
    if(!w||w.isDestroyed()||w.webContents.getURL()!==${q(url)})throw new Error('Window identity changed');
    if(${hide})w.hide();else w.showInactive();
    return w.isVisible();
  })()`);
  const started = Date.now();
  try {
    await setHidden(true);
    await waitFor(fixture.renderer, "document.hidden");
    await fixture.reload("simple");
    await waitFor(fixture.renderer, "document.hidden && !!document.querySelector('.app-shell')", 15_000);
    fixture.checks.push({ name: "popup-hidden-reload", durationMs: Date.now()-started, hidden: true });
  } finally {
    await setHidden(false);
  }
  await waitFor(fixture.renderer, "!document.hidden");
}

async function collectFailureDiagnostics(stage) {
  const diagnostics = { stage, at: new Date().toISOString() };
  try {
    diagnostics.renderer = await withTimeout(fixture.renderer.evaluate(`(()=>{
      const state=globalThis.__popupResponsiveness;
      return {now:performance.now(),
        document:{visibility:document.visibilityState,hidden:document.hidden,hasFocus:document.hasFocus(),
          width:innerWidth,height:innerHeight,screenX,screenY,outerWidth,outerHeight},
        probe:state?{phase:state.phase,started:state.started,active:state.active,nextLabel:state.nextLabel,
          ticks:state.ticks,lastFrameAtMs:state.lastFrameAtMs,frameMaxGapMs:state.frameMaxGapMs,
          rawEventCount:state.rawEvents.length,rawEvents:state.rawEvents.slice(-40),
          pending:state.pending.slice(-20),watchdogs:state.watchdogs.slice(-20),clicks:state.clicks.slice(-40),
          visibilityEvents:state.visibilityEvents.slice(-40),focusEvents:state.focusEvents.slice(-40),
          heartbeat:state.heartbeat.slice(-40)}:null,
        openSurfaces:{settings:Boolean(document.querySelector('.settings-workspace')),
          palette:Boolean(document.querySelector('.command-palette__backdrop')),
          model:Boolean(document.querySelector('.model-picker__panel')),
          newSession:Boolean(document.querySelector('.dialog #new-session-title'))}};
    })()`), 5000, "Failure renderer diagnostics");
  } catch (error) {
    diagnostics.rendererError = String(error);
  }
  try {
    diagnostics.window = await readOwnedWindowState();
  } catch (error) {
    diagnostics.windowError = String(error);
  }
  try {
    diagnostics.capture = await withTimeout(
      fixture.capture(`popup-failure-${String(stage).replace(/[^a-z0-9-]+/gi, "-")}`),
      10_000,
      "Failure capture",
    );
  } catch (error) {
    diagnostics.captureError = String(error);
  }
  try {
    await writeFile(join(fixture.evidence, "popup-responsiveness-diagnostics.json"), `${q(diagnostics, null, 2)}\n`);
  } catch (error) {
    diagnostics.writeError = String(error);
  }
  fixture.checks.push({
    name: "popup-failure-diagnostics",
    stage,
    rendererError: diagnostics.rendererError ?? null,
    windowError: diagnostics.windowError ?? null,
    captureError: diagnostics.captureError ?? null,
  });
  return diagnostics;
}

async function installProbe(phase) {
  const installed = await fixture.renderer.evaluate(`(()=>{
    const previous=globalThis.__popupResponsiveness;
    if(previous?.stop)previous.stop();
    const state=globalThis.__popupResponsiveness={phase:${q(phase)},started:performance.now(),
      longTasks:[],frames:[],clicks:[],rawEvents:[],pending:[],watchdogs:[],
      visibilityEvents:[],focusEvents:[],heartbeat:[],nextLabel:null,nextLabelAt:null,active:true,
      lastFrame:null,ticks:0,lastFrameAtMs:null,frameMaxGapMs:0};
    const environment=()=>({atMs:performance.now()-state.started,visibility:document.visibilityState,
      hidden:document.hidden,hasFocus:document.hasFocus(),ticks:state.ticks,
      lastFrameAgeMs:state.lastFrameAtMs===null?null:performance.now()-state.lastFrameAtMs});
    let handle=requestAnimationFrame(function first(now){
      if(!state.active)return;
      state.ticks+=1;
      state.lastFrame=now;
      state.lastFrameAtMs=now;
      handle=requestAnimationFrame(function tick(sample){
        if(!state.active)return;
        state.ticks+=1;
        if(state.lastFrame!==null){
          const gap=sample-state.lastFrame;
          state.frames.push(gap);
          if(gap>state.frameMaxGapMs)state.frameMaxGapMs=gap;
        }
        state.lastFrame=sample;
        state.lastFrameAtMs=sample;
        handle=requestAnimationFrame(tick);
      });
    });
    state.frameHandle=handle;
    if(PerformanceObserver.supportedEntryTypes.includes('longtask')){
      state.longTaskObserver=new PerformanceObserver(list=>{for(const entry of list.getEntries())
        state.longTasks.push({startMs:entry.startTime-state.started,durationMs:entry.duration})});
      state.longTaskObserver.observe({type:'longtask'});
    }
    const targetInfo=event=>{
      const target=event.target instanceof Element?event.target:null;
      return {tag:target?.tagName?.toLowerCase()??null,id:target?.id||null,
        className:typeof target?.className==='string'?target.className.slice(0,160):null,
        role:target?.getAttribute?.('role')??null,ariaLabel:target?.getAttribute?.('aria-label')??null,
        text:(target?.textContent??'').replace(/\\s+/g,' ').trim().slice(0,80)};
    };
    const capture=(kind,event)=>{
      const atMs=performance.now()-state.started;
      state.rawEvents.push({kind,atMs,key:kind==='key'?(event.key??null):null,
        target:targetInfo(event),...environment()});
      if(state.rawEvents.length>400)state.rawEvents.splice(0,state.rawEvents.length-400);
      if(!state.nextLabel)return;
      const label=state.nextLabel;state.nextLabel=null;
      state.nextLabelAt=null;
      const startedAt=performance.now();
      const pending={label,kind,armedAtMs:startedAt-state.started,armedAtAbsoluteMs:startedAt,
        visibility:document.visibilityState,hidden:document.hidden,hasFocus:document.hasFocus(),
        ticks:state.ticks,completed:false};
      state.pending.push(pending);
      if(state.pending.length>80)state.pending.splice(0,state.pending.length-80);
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        if(!state.active)return;
        const completedAt=performance.now();
        pending.completed=true;
        pending.completedAtMs=completedAt-state.started;
        pending.latencyMs=completedAt-startedAt;
        state.clicks.push({label,kind,latencyMs:pending.latencyMs,startMs:startedAt-state.started});
      }));
    };
    const onPointerDown=event=>capture('pointer',event);
    const onKeyDown=event=>capture('key',event);
    const onVisibility=()=>state.visibilityEvents.push({...environment(),event:'visibilitychange'});
    const onFocus=()=>state.focusEvents.push({...environment(),event:'focus'});
    const onBlur=()=>state.focusEvents.push({...environment(),event:'blur'});
    document.addEventListener('pointerdown',onPointerDown,true);
    document.addEventListener('keydown',onKeyDown,true);
    document.addEventListener('visibilitychange',onVisibility);
    window.addEventListener('focus',onFocus);
    window.addEventListener('blur',onBlur);
    state.heartbeatHandle=setInterval(()=>{
      state.heartbeat.push({...environment(),event:'heartbeat'});
      if(state.heartbeat.length>240)state.heartbeat.splice(0,state.heartbeat.length-240);
      const now=performance.now();
      for(const item of state.pending){
        if(item.completed||item.watchdogAtMs)continue;
        if(now-item.armedAtAbsoluteMs<5000)continue;
        item.watchdogAtMs=now-state.started;
        state.watchdogs.push({label:item.label,kind:item.kind,waitedMs:now-item.armedAtAbsoluteMs,
          visibility:document.visibilityState,hidden:document.hidden,hasFocus:document.hasFocus(),
          frames:state.frames.length,ticks:state.ticks,
          lastFrameAgeMs:state.lastFrameAtMs===null?null:now-state.lastFrameAtMs});
      }
      if(state.nextLabel&&state.nextLabelAt!==null&&now-state.nextLabelAt>=5000){
        const label=state.nextLabel;const armedAt=state.nextLabelAt;
        state.nextLabel=null;state.nextLabelAt=null;
        state.watchdogs.push({label,kind:'capture-missing',waitedMs:now-armedAt,
          visibility:document.visibilityState,hidden:document.hidden,hasFocus:document.hasFocus(),
          frames:state.frames.length,ticks:state.ticks,
          lastFrameAgeMs:state.lastFrameAtMs===null?null:now-state.lastFrameAtMs});
      }
    },250);
    state.stop=()=>{state.active=false;cancelAnimationFrame(state.frameHandle);clearInterval(state.heartbeatHandle);
      state.longTaskObserver?.disconnect();
      document.removeEventListener('pointerdown',onPointerDown,true);
      document.removeEventListener('keydown',onKeyDown,true);
      document.removeEventListener('visibilitychange',onVisibility);
      window.removeEventListener('focus',onFocus);window.removeEventListener('blur',onBlur)};
    return {longTaskSupported:Boolean(state.longTaskObserver),environment:environment()};
  })()`);
  const windowState = await readOwnedWindowState();
  fixture.checks.push({ name: "popup-window-state", phase, ...windowState });
  assert.equal(windowState.visible, true, `${phase} owned window must be visible for valid rAF/input timing`);
  assert.equal(windowState.minimized, false, `${phase} owned window must not be minimized for valid rAF/input timing`);
  fixture.checks.push({ name: "popup-probe-installed", phase, ...installed });
  return installed;
}

async function readProbe(phase) {
  const result = await fixture.renderer.evaluate(`(()=>{
    const state=globalThis.__popupResponsiveness;
    if(!state||state.phase!==${q(phase)})throw new Error('Popup probe phase mismatch');
    for(const entry of state.longTaskObserver?.takeRecords()??[])
      state.longTasks.push({startMs:entry.startTime-state.started,durationMs:entry.duration});
    const percentile=(values,p)=>values.length?values.slice().sort((a,b)=>a-b)[Math.ceil(values.length*p)-1]:null;
    const clickLatencies=state.clicks.map(item=>item.latencyMs);
    const frameIntervals=state.frames;
    const longTasks=state.longTasks;
    const durationMs=performance.now()-state.started;
    const busyWindows=Array.from({length:Math.ceil(durationMs/${thresholds.busyWindowMs})},(_,index)=>{
      const startMs=index*${thresholds.busyWindowMs},endMs=Math.min(durationMs,startMs+${thresholds.busyWindowMs});
      const blockedMs=longTasks.reduce((sum,task)=>sum+Math.max(0,Math.min(endMs,task.startMs+task.durationMs)-Math.max(startMs,task.startMs)),0);
      return {startMs,endMs,blockedMs};
    });
    let consecutive=0,maxConsecutiveBusyWindows=0;
    for(const window of busyWindows){const busy=window.blockedMs>=${thresholds.busyWindowBlockedMs};
      consecutive=busy?consecutive+1:0;maxConsecutiveBusyWindows=Math.max(maxConsecutiveBusyWindows,consecutive)}
    const value={phase:state.phase,durationMs,clicks:state.clicks,clickCount:clickLatencies.length,
      clickP95Ms:percentile(clickLatencies,.95),clickMaxMs:clickLatencies.length?Math.max(...clickLatencies):null,
      frameCount:frameIntervals.length,frameP95Ms:percentile(frameIntervals,.95),
      frameMaxMs:frameIntervals.length?Math.max(...frameIntervals):null,
      ticks:state.ticks,frameMaxGapMs:state.frameMaxGapMs,
      rawEventCount:state.rawEvents.length,rawEvents:state.rawEvents.slice(-80),
      pending:state.pending.slice(-40),watchdogs:state.watchdogs.slice(-20),
      visibilityEvents:state.visibilityEvents.slice(-20),focusEvents:state.focusEvents.slice(-20),
      heartbeat:state.heartbeat.slice(-40),
      document:{visibility:document.visibilityState,hidden:document.hidden,hasFocus:document.hasFocus()},
      longTaskSupported:Boolean(state.longTaskObserver),longTasks,longTaskCount:longTasks.length,
      longTaskMaxMs:longTasks.length?Math.max(...longTasks.map(task=>task.durationMs)):0,
      longTaskTotalMs:longTasks.reduce((sum,task)=>sum+task.durationMs,0),
      maxConsecutiveBusyWindows};
    state.stop?.();
    return value;
  })()`);
  snapshots.push({ ...result, machine, thresholds });
  fixture.checks.push({
    name: "popup-responsiveness-probe",
    phase,
    durationMs: result.durationMs,
    clickCount: result.clickCount,
    clickP95Ms: result.clickP95Ms,
    clickMaxMs: result.clickMaxMs,
    frameCount: result.frameCount,
    frameP95Ms: result.frameP95Ms,
    frameMaxMs: result.frameMaxMs,
    ticks: result.ticks,
    frameMaxGapMs: result.frameMaxGapMs,
    rawEventCount: result.rawEventCount,
    watchdogCount: result.watchdogs.length,
    visibilityEvents: result.visibilityEvents.length,
    focusEvents: result.focusEvents.length,
    document: result.document,
    longTaskSupported: result.longTaskSupported,
    longTaskCount: result.longTaskCount,
    longTaskMaxMs: result.longTaskMaxMs,
    longTaskTotalMs: result.longTaskTotalMs,
    maxConsecutiveBusyWindows: result.maxConsecutiveBusyWindows,
  });
  return result;
}

async function waitForClickRecord(label) {
  let waitError = null;
  try {
    await waitFor(fixture.renderer, `(()=>{const state=globalThis.__popupResponsiveness;
      return state?.clicks.some(item=>item.label===${q(label)})||
        state?.watchdogs.some(item=>item.label===${q(label)})})()`, 7000);
  } catch (error) {
    waitError = error;
  }
  const outcome = await fixture.renderer.evaluate(`(()=>{
    const state=globalThis.__popupResponsiveness;
    const click=state?.clicks.find(item=>item.label===${q(label)});
    if(click)return {click};
    return {watchdog:state?.watchdogs.find(item=>item.label===${q(label)})??null,
      phase:state?.phase,active:state?.active,nextLabel:state?.nextLabel,ticks:state?.ticks,
      frameCount:state?.frames.length??0,rawEventCount:state?.rawEvents.length??0,
      lastFrameAgeMs:state?.lastFrameAtMs==null?null:performance.now()-state.lastFrameAtMs,
      pending:state?.pending.filter(item=>item.label===${q(label)})??[],
      recentRawEvents:state?.rawEvents.slice(-10)??[],recentHeartbeat:state?.heartbeat.slice(-4)??[],
      document:{visibility:document.visibilityState,hidden:document.hidden,hasFocus:document.hasFocus()}};
  })()`).catch(error => ({ probeReadError: String(error) }));
  if (!outcome.click)
    throw new Error(`Popup click ${label} never completed on the second animation frame (waitError=${waitError ? String(waitError) : "none"}): ${q(outcome)}`);
  return outcome.click;
}

async function measurePointerClick(phase, label, expression, settleExpression, timeout = 10_000) {
  await fixture.renderer.evaluate(`(()=>{const state=globalThis.__popupResponsiveness;
    if(!state?.active)throw new Error('Popup probe is not active');
    state.nextLabel=${q(label)};state.nextLabelAt=performance.now();return true})()`);
  const wallStart = Date.now();
  await fixture.click(expression);
  await waitFor(fixture.renderer, settleExpression, timeout);
  const settleWallMs = Date.now() - wallStart;
  const sample = await waitForClickRecord(label);
  const record = { phase, label, kind: "pointer", latencyMs: sample.latencyMs, settleWallMs };
  fixture.checks.push({ name: `popup-interaction:${label}`, ...record });
  return record;
}

async function measureKey(phase, label, keyName, code, virtualKey, settleExpression, timeout = 10_000) {
  await fixture.renderer.evaluate(`(()=>{const state=globalThis.__popupResponsiveness;
    state.nextLabel=${q(label)};state.nextLabelAt=performance.now();return true})()`);
  const wallStart = Date.now();
  await fixture.key(keyName, code, virtualKey);
  await waitFor(fixture.renderer, settleExpression, timeout);
  const settleWallMs = Date.now() - wallStart;
  const sample = await waitForClickRecord(label);
  const record = { phase, label, kind: "key", latencyMs: sample.latencyMs, settleWallMs };
  fixture.checks.push({ name: `popup-interaction:${label}`, ...record });
  return record;
}

async function popupRound(phase, round, { includeModelPicker }) {
  setStage(`${phase}-round-${round}`);
  await measurePointerClick(phase, `${phase}:r${round}:settings-open`, settingsTrigger, settingsReady);
  await measurePointerClick(phase, `${phase}:r${round}:settings-providers`, navProviders, navProvidersActive);
  await measurePointerClick(phase, `${phase}:r${round}:confirm-open`, confirmTrigger, confirmReady);
  await measureKey(phase, `${phase}:r${round}:confirm-cancel`, "Escape", "Escape", 27, `!${confirmReady}&&${navProvidersActive}`);
  await measurePointerClick(phase, `${phase}:r${round}:settings-context`, navContext, navContextActive);
  await measurePointerClick(phase, `${phase}:r${round}:settings-agents`, navAgents, navAgentsActive);
  await measurePointerClick(phase, `${phase}:r${round}:settings-history`, navHistory,
    `document.querySelector('${tracePicker} select')?.value===${q(sessionId)}`);
  if (round) {
    const run = "document.querySelector('.trajectory-row > summary')";
    const event = "document.querySelector('.trajectory-row li summary')";
    const payload = "document.querySelector('.trajectory-row li pre')";
    await measurePointerClick(phase, `${phase}:r${round}:trace-open`, run, `Boolean(${event})`);
    assert.equal(await fixture.renderer.evaluate(`Boolean(${payload})`), false);
    await measurePointerClick(phase, `${phase}:r${round}:detail-open`, event, `Boolean(${payload}?.textContent)`);
    assert.ok(await fixture.renderer.evaluate(`JSON.parse(${payload}.textContent)!==null`));
    await measurePointerClick(phase, `${phase}:r${round}:detail-close`, event, `!${payload}`);
    await measurePointerClick(phase, `${phase}:r${round}:trace-close`, run, `!${event}`);
  } else {
    await fixture.renderer.evaluate(`(()=>{const scope=document.querySelector('${tracePicker} option[value="archived"]').parentElement;
      scope.value='archived';scope.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
    const next = `[...document.querySelectorAll('${tracePicker} button')].find(b=>/下一页|Next page/i.test(b.ariaLabel))`;
    const first = `document.querySelector('${tracePicker} select')`;
    await waitFor(fixture.renderer, `${first}.options.length===101 && !${next}?.disabled`);
    await measurePointerClick(phase, `${phase}:r${round}:archive-next`, next, `${first}.options.length===2 && ${next}?.disabled`);
    assert.equal(await fixture.renderer.evaluate(`${first}.value`), sessionId);
    await fixture.renderer.evaluate(`(()=>{const select=${first};select.selectedIndex=1;
      select.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
    await waitFor(fixture.renderer, `${first}.value!==${q(sessionId)}&&!document.querySelector('.trajectory-row')`);
    fixture.checks.push({ name: "history-archive-selection", phase, archived: 101 });
  }
  await measurePointerClick(phase, `${phase}:r${round}:settings-close`, settingsClose, settingsGone);

  const profilePalette = process.env.MSH_POPUP_PROFILE_PALETTE === "1" && round === 0;
  if (profilePalette) {
    await fixture.renderer.send("Performance.enable");
    await fixture.renderer.send("Profiler.enable");
    await fixture.renderer.send("Profiler.setSamplingInterval", { interval: 250 });
    await fixture.renderer.send("Profiler.start");
  }
  const before = profilePalette ? await fixture.renderer.send("Performance.getMetrics") : null;
  await measurePointerClick(phase, `${phase}:r${round}:palette-open`, paletteTrigger, paletteReady);
  if (profilePalette) {
    const after = await fixture.renderer.send("Performance.getMetrics");
    const { profile } = await fixture.renderer.send("Profiler.stop");
    await fixture.renderer.send("Profiler.disable");
    await fixture.renderer.send("Performance.disable");
    await writeFile(join(fixture.evidence, `${phase}-palette.json`), q({ before, after, profile }));
  }
  await fixture.renderer.send("Input.insertText", { text: "popup-probe" });
  await waitFor(fixture.renderer, `Boolean(document.querySelector('[data-command-id="custom:popup-probe"]'))`);
  await measureKey(phase, `${phase}:r${round}:palette-close`, "Escape", "Escape", 27, paletteGone);

  if (includeModelPicker) {
    await measurePointerClick(phase, `${phase}:r${round}:model-open`, modelTrigger, modelReady);
    await measureKey(phase, `${phase}:r${round}:model-close`, "Escape", "Escape", 27, modelGone);
  } else {
    const disabled = await fixture.renderer.evaluate(`Boolean(${modelTrigger}?.disabled)`);
    fixture.checks.push({ name: `popup-model-picker-disabled-while-streaming:${phase}:r${round}`, disabled,
      boundary: "The chat model trigger is intentionally disabled while a run is active; popup responsiveness under streaming is therefore measured on settings, command palette and new-session dialog." });
  }

  await ensureSidebar();
  await measurePointerClick(phase, `${phase}:r${round}:new-session-open`, newSessionTrigger, newSessionReady);
  await measurePointerClick(phase, `${phase}:r${round}:new-session-close`, newSessionClose, newSessionGone);
}

async function verifyPaletteShortcut(phase) {
  const focused = `document.activeElement?.getAttribute('data-testid')==='command-palette-input'`;
  const trigger = `(${paletteTrigger})`;
  await fixture.key("P", "KeyP", 80, 10);
  await waitFor(fixture.renderer, `${focused} && ${trigger}.ariaExpanded==='true'`);
  await fixture.key("P", "KeyP", 80, 10);
  await waitFor(fixture.renderer, `${paletteGone} && ${trigger}.ariaExpanded==='false'`);
  await fixture.key("P", "KeyP", 80, 10);
  await waitFor(fixture.renderer, `${focused} && Boolean(document.querySelector('[data-command-id="settings"][data-selected="true"]'))`);
  await fixture.key("Enter", "Enter", 13);
  await waitFor(fixture.renderer, `${settingsReady} && ${paletteGone}`);
  await fixture.click(settingsClose);
  await waitFor(fixture.renderer, settingsGone);
  fixture.checks.push({ name: "popup-palette-shortcut-and-command", phase });
}

async function setIdleStyle(value) {
  if (await fixture.renderer.evaluate("document.documentElement.dataset.interfaceStyle") === value) return;
  await fixture.click(settingsTrigger);
  await waitFor(fixture.renderer, settingsReady);
  const appearance = "[...document.querySelectorAll('.settings-navigation button,.settings-nav button,.settings-workspace nav button')].find(e=>/外观与语言|Appearance/.test(e.textContent))";
  if (await fixture.renderer.evaluate(`Boolean(${appearance})`)) await fixture.click(appearance);
  await waitFor(fixture.renderer, "Boolean(document.querySelector('input[name=\"interface-style\"]'))");
  await fixture.click(`document.querySelector('input[name="interface-style"][value="${value}"]')`);
  await waitFor(fixture.renderer, `window.mingshen.getUiPreferences().then(preferences=>preferences.interfaceStyle===${q(value)})`);
  const previous = await fixture.renderer.evaluate("globalThis.__v1392DesktopNonce");
  await fixture.click("document.querySelector('.interface-style-apply')");
  await waitFor(fixture.renderer, `globalThis.__v1392DesktopNonce!==${q(previous)}&&document.documentElement?.dataset.interfaceStyle===${q(value)}&&Boolean(document.querySelector('.app-shell'))&&!document.querySelector('.app-loading,.boot-shell')`, 30_000);
  await fixture.bind();
  await waitFor(fixture.renderer, settingsGone, 20_000);
}

async function startStream(phase) {
  activePrompt = prompts[phase];
  assert.ok(activePrompt, `Unknown popup stream phase: ${phase}`);
  streamReleased = false;
  streamStarted = false;
  const before = streamChunks;
  await fixture.renderer.evaluate(`(()=>{
    window.__popupDiary=[];
    window.__popupUnsubscribe=window.mingshen.onRuntimeEvent(event=>{
      if(event.type==='activity'&&event.activity.sessionId===${q(sessionId)}&&event.activity.toolName==='project_memory')
        window.__popupDiary.push({runId:event.activity.runId,status:event.activity.status});
    });
    return window.mingshen.sendChat({sessionId:${q(sessionId)},text:${q(activePrompt)}});
  })()`);
  await waitFor(fixture.renderer, `window.mingshen.getSessionRunState(${q(sessionId)}).then(state=>state?.status==='running')`, 20_000);
  const deadline = Date.now() + 20_000;
  while (!streamStarted && Date.now() < deadline) await sleep(50);
  assert.equal(streamStarted, true, "Synthetic popup stream did not start");
  while (streamChunks < before + 10 && Date.now() < deadline) await sleep(50);
  assert.ok(streamChunks >= before + 10, "Synthetic popup stream did not produce enough chunks");
  const state = await fixture.renderer.evaluate(`window.mingshen.getSessionRunState(${q(sessionId)})`);
  assert.equal(state?.status, "running", "The background stream must still be running before popup interactions");
  fixture.checks.push({ name: "popup-background-stream-started", phase, chunks: streamChunks });
}

async function stopStream(phase) {
  const state = await fixture.renderer.evaluate(`window.mingshen.getSessionRunState(${q(sessionId)})`);
  assert.equal(state?.status, "running", `The held background stream must still be running at the end of ${phase}`);
  assert.ok(streamChunks > 20, "The held background stream produced too few chunks");
  streamReleased = true;
  await waitFor(fixture.renderer, `window.mingshen.getSessionRunState(${q(sessionId)}).then(state=>state?.status==='completed')`, 30_000);
  const expectedDiary = phase === "simple-stream" ? "completed" : "failed";
  const row = `[data-session-id="${sessionId}"] .session-row--selected`;
  await waitFor(fixture.renderer, `Boolean(document.querySelector(${q(row)})) && !document.querySelector(${q(`${row} .session-row__elapsed`)}) && window.__popupDiary.length>0`, 10_000);
  const settled = await fixture.renderer.evaluate(`(async()=>{
    window.__popupUnsubscribe();
    const sessionId=${q(sessionId)};
    const session=await window.mingshen.getSession(sessionId);
    const pending=await window.mingshen.listRunSettlementRecoveries({sessionId});
    const messages=await window.mingshen.getSessionMessages(sessionId);
    const count=role=>messages.filter(m=>m.role===role).length;
    return {status:session.status,pending:pending.total,diary:window.__popupDiary,users:count('user'),answers:count('assistant')};
  })()`);
  const turn = phase === "simple-stream" ? 1 : 2;
  assert.deepEqual(settled, { status: "idle", pending: 0, diary: [{ runId: state.runId, status: expectedDiary }], users: turn, answers: turn });
  assert.equal(diaryRequests, turn);
  assert.equal(streamRequestCounts.get(phase), 1);
  fixture.checks.push({ name: "popup-diary-settled", phase, ...settled });
  activePrompt = null;
  fixture.checks.push({ name: "popup-background-stream-finished", phase, chunks: streamChunks });
}

function assertProbe(phase, result, { requireClicks = true } = {}) {
  assert.ok(result.durationMs > 0, `${phase} probe duration must be positive`);
  assert.notEqual(result.document?.hidden, true,
    `${phase} renderer was hidden at probe end; frame and input timing are not a valid responsiveness measurement`);
  assert.equal(result.watchdogs.length, 0,
    `${phase} recorded ${result.watchdogs.length} unresponsive interaction watchdog(s): ${q(result.watchdogs.slice(0, 3))}`);
  if (requireClicks) {
    assert.ok(result.clickCount >= 1, `${phase} must record at least one interaction`);
    assert.ok(result.clickP95Ms < thresholds.popupP95Ms,
      `${phase} popup click P95 ${result.clickP95Ms}ms exceeded ${thresholds.popupP95Ms}ms`);
    assert.ok(result.clickMaxMs < thresholds.popupMaxMs,
      `${phase} popup click max ${result.clickMaxMs}ms exceeded ${thresholds.popupMaxMs}ms`);
  }
  assert.ok(result.frameCount > 0, `${phase} must record animation frames`);
  assert.ok(result.frameP95Ms < thresholds.frameP95Ms,
    `${phase} frame P95 ${result.frameP95Ms}ms exceeded ${thresholds.frameP95Ms}ms`);
  assert.ok(result.frameMaxMs < thresholds.frameMaxMs,
    `${phase} frame max ${result.frameMaxMs}ms exceeded ${thresholds.frameMaxMs}ms`);
  if (result.longTaskSupported) {
    assert.ok(result.longTaskMaxMs < thresholds.longTaskMaxMs,
      `${phase} long task max ${result.longTaskMaxMs}ms exceeded ${thresholds.longTaskMaxMs}ms`);
    assert.ok(result.maxConsecutiveBusyWindows < thresholds.sustainedBusyWindowCount,
      `${phase} sustained blocking crossed ${thresholds.sustainedBusyWindowCount} consecutive windows`);
  }
}

let summary = null;
try {
  setStage("open-isolated-fixture");
  const { localOrigin, secret } = await fixture.open();
  const commandPath = join(fixture.workspace, ".mingshen", "commands");
  await mkdir(commandPath, { recursive: true });
  await writeFile(join(commandPath, "popup-probe.md"), "Synthetic menu result only.");
  setStage("create-synthetic-provider-session");
  const created = await fixture.renderer.evaluate(`(async()=>{
    const provider=await window.mingshen.createProvider({name:'Isolated popup fixture',
      baseUrl:${q(`${localOrigin}/v1`)},protocol:'openai_responses',authMode:'bearer',
      apiKey:${q(secret)},keyLabel:'Fixture only',neverReveal:true});
    const catalog=await window.mingshen.createModel({providerId:provider.id,modelId:'v1392-desktop-fixture',
      displayName:'Popup fixture model',contextWindow:128000,maxOutputTokens:4096,inputModalities:['text'],
      toolCalls:true,parallelToolCalls:true,reasoningLevels:['low','medium','high'],anthropicNoneBehavior:'disabled'});
    const base={providerId:provider.id,modelId:catalog.models[0].id,workspacePath:${q(fixture.workspace)},
      permissionMode:'full_access',executionMode:'host',reasoningLevel:'low'};
    await window.mingshen.setProjectTrust(${q(fixture.workspace)},true);
    await window.mingshen.setModelRetrySettings({maxRetries:0});
    for(const server of await window.mingshen.listMcpServers())if(server.enabled)await window.mingshen.setMcpServerEnabled(server.id,false);
    for(let i=0;i<101;i++){
      const archive=await window.mingshen.createSession({...base,title:'Archive fixture '+i,agentMode:'code'});
      await window.mingshen.updateSession({sessionId:archive.id,archived:true});
    }
    const session=await window.mingshen.createSession({...base,title:'Popup responsiveness fixture',agentMode:'code'});
    await window.mingshen.setProjectMemoryEnabled(session.id,true);
    return {sessionId:session.id};
  })()`);
  sessionId = created.sessionId;
  if (process.env.MSH_POPUP_VERIFY_HIDDEN_RELOAD === "1") {
    setStage("hidden-reload");
    await reloadWhileHidden();
  }
  setStage("visible-reload");
  await fixture.reload("simple");
  await fixture.resize("popup-responsiveness-1440x900", 1440, 900);
  await selectSession(sessionId);

  setStage("simple-idle-popup-baseline");
  await installProbe("simple-idle");
  await popupRound("simple-idle", 0, { includeModelPicker: true });
  const simpleIdle = await readProbe("simple-idle");
  assertProbe("simple-idle", simpleIdle);
  await verifyPaletteShortcut("simple-idle");

  setStage("simple-stream-popups");
  await startStream("simple-stream");
  await installProbe("simple-stream");
  const simpleChunksBefore = streamChunks;
  for (let round = 1; round <= rounds; round += 1)
    await popupRound("simple-stream", round, { includeModelPicker: false });
  const simpleStream = await readProbe("simple-stream");
  assertProbe("simple-stream", simpleStream);
  assert.ok(streamChunks >= simpleChunksBefore + rounds * 10,
    "Background stream must continue producing chunks through every simple-theme popup round");
  await stopStream("simple-stream");

  setStage("switch-orbit");
  await setIdleStyle("orbit");
  await selectSession(sessionId);

  setStage("orbit-idle-popup-baseline");
  await installProbe("orbit-idle");
  await popupRound("orbit-idle", 0, { includeModelPicker: true });
  const orbitIdle = await readProbe("orbit-idle");
  assertProbe("orbit-idle", orbitIdle);
  await verifyPaletteShortcut("orbit-idle");

  setStage("orbit-stream-popups");
  await startStream("orbit-stream");
  await installProbe("orbit-stream");
  const orbitChunksBefore = streamChunks;
  for (let round = 1; round <= rounds; round += 1)
    await popupRound("orbit-stream", round, { includeModelPicker: false });
  const orbitStream = await readProbe("orbit-stream");
  assertProbe("orbit-stream", orbitStream);
  assert.ok(streamChunks >= orbitChunksBefore + rounds * 10,
    "Background stream must continue producing chunks through every orbit-theme popup round");
  await stopStream("orbit-stream");
  setStage("resend-after-diary-failure");
  const editedId = await fixture.renderer.evaluate(`(async()=>{
    const sessionId=${q(sessionId)};
    const messages=await window.mingshen.getSessionMessages(sessionId);
    const original=messages.findLast(message=>message.role==='user');
    return (await window.mingshen.rewriteAndSendChat({sessionId,messageId:original.id,text:'Edited popup request'})).runId;
  })()`);
  await waitFor(fixture.renderer, `window.mingshen.getSessionRunState(${q(sessionId)}).then(run=>run?.runId===${q(editedId)}&&run.status==='completed')`, 30_000);
  const editResult = await fixture.renderer.evaluate(`(async()=>{
    const sessionId=${q(sessionId)};
    const messages=await window.mingshen.getSessionMessages(sessionId);
    return {texts:messages.filter(m=>m.role==='user').map(m=>m.parts.find(p=>p.type==='text')?.text),
      answers:messages.filter(m=>m.role==='assistant').length,
      memories:(await window.mingshen.getProjectMemory(sessionId)).memories,
      pending:(await window.mingshen.listRunSettlementRecoveries({sessionId})).total,
      status:(await window.mingshen.getSession(sessionId)).status};
  })()`);
  assert.deepEqual(editResult,{texts:[prompts["simple-stream"],"Edited popup request"],answers:2,memories:1,pending:0,status:"idle"});
  assert.equal(diaryRequests,3);
  fixture.checks.push({name:"popup-edit-after-diary-failure",...editResult});
  const nativeWindow = await readOwnedWindowState();
  fixture.checks.push({ name: "popup-native-window-health", ...nativeWindow });
  assert.deepEqual(nativeWindow.events, [], "Electron emitted a native window responsiveness event");

  passes.push("Real pointer clicks opened and closed settings, command palette, model picker and the new-session dialog on an isolated Electron renderer.");
  passes.push("In both simple and orbit themes, popup interactions stayed responsive while a synthetic provider streamed deltas in the background.");
  passes.push("One saved diary, one failed summary and an edited resend settled without duplicate messages, pending settlements or stale sidebar timers.");
  passes.push("In-page pointerdown-to-second-animation-frame latency, rAF intervals and >=50ms long tasks stayed within the predeclared limits.");
  fixture.checks.push({ name: "popup-responsiveness-pass", passes });
  summary = {
    success: true,
    receiptBound: true,
    rounds,
    thresholds,
    machine,
    nativeWindow,
    passes,
    snapshots,
    stream: { prompts, chunks: streamChunks, requests: Object.fromEntries(streamRequestCounts) },
    boundary: "Isolated Electron fixture with a loopback synthetic provider and a fresh profile. Pointer and key timing uses CDP input. Archive scope and selection use DOM change events outside click measurements. The chat model picker is disabled while running and measured idle. No real provider, physical input, installed app or user database was tested.",
  };
  await writeFile(join(fixture.evidence, "popup-responsiveness-summary.json"), `${q(summary, null, 2)}\n`);
  await fixture.close();
} catch (error) {
  failures.push(String(error.stack ?? error));
  streamReleased = true;
  if (fixture.evidence) {
    await writeFile(join(fixture.evidence, "popup-responsiveness-summary.json"), `${q({
      success: false, rounds, thresholds, machine, snapshots,
      stream: { prompts, chunks: streamChunks, requests: Object.fromEntries(streamRequestCounts) },
      failures, receiptBound: true,
      boundary: "Failed source-only isolated Electron popup responsiveness run; no retry was attempted and no production source was changed. No window foreground or always-on-top coercion was used, so visibility, rAF and event-capture failures are retained as failures.",
    }, null, 2)}\n`).catch(() => {});
  }
  try {
    await collectFailureDiagnostics(currentStage);
  } catch (diagnosticError) {
    fixture.checks.push({ name: "popup-failure-diagnostics-error", error: String(diagnosticError) });
  }
  // Page.reload invalidates the document nonce. Restore it on the verified app window for public quit.
  if (currentStage.endsWith("reload") || currentStage === "switch-orbit") await fixture.bind().catch(() => {});
  await fixture.close(error);
}
