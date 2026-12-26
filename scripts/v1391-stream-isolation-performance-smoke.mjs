import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { cpus, release, tmpdir, totalmem } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  acceptPolicies,
  assertFixtureAppPath,
  connect,
  freePort,
  isolatedEnvironment,
  pointerClick,
  sleep,
  waitAnimationFrames,
  waitFor,
  waitForWebSocketOpen,
} from "./desktop-smoke-fixture.mjs";
import { experimentalExecutable } from "./experimental-executable.mjs";
import { captureRendererBuild, verifyRendererBuild } from "./renderer-build-observation.mjs";
import { createOwnedWindowPresentation } from "./owned-window-presentation.mjs";
import { assertStreamBackgroundEvidence, installStreamBackgroundObservation } from "./stream-background-observation.mjs";
import { assertStreamSolidBackgroundEvidence, installStreamSolidBackgroundObservation } from "./stream-solid-background-observation.mjs";

const quote = JSON.stringify;
const historyCount = 6_000;
const warmupChunks = 10;
const observedChunks = 160;
const typingChunks = 100;
const totalChunks = warmupChunks + observedChunks + typingChunks;
const chunkIntervalMs = 25;
const inputSamples = 12;
const cpuThrottleSetting = process.env.MSH_STREAM_CPU_THROTTLE ?? "1";
assert.ok(cpuThrottleSetting === "1" || cpuThrottleSetting === "4", "MSH_STREAM_CPU_THROTTLE must be exactly 1 or 4");
const cpuThrottleRate = Number(cpuThrottleSetting);
const interfaceStyle = process.env.MSH_STREAM_INTERFACE_STYLE ?? "orbit";
const solidInterfaceStyle = interfaceStyle === "liangyi" || interfaceStyle === "meizi";
assert.ok(interfaceStyle === "simple" || interfaceStyle === "orbit" || solidInterfaceStyle, "MSH_STREAM_INTERFACE_STYLE must be exactly simple, orbit, liangyi or meizi");
const initialPalette = "day";
const scrollDiagnosticsEnabled = process.env.MSH_STREAM_SCROLL_DIAGNOSTICS === "1";
const retainFixtureSetting = process.env.MSH_STREAM_RETAIN_FIXTURE ?? "0";
assert.ok(retainFixtureSetting === "0" || retainFixtureSetting === "1", "MSH_STREAM_RETAIN_FIXTURE must be exactly 0 or 1");
const retainFixture = retainFixtureSetting === "1";
const presentationSetting = process.env.MSH_SMOKE_OWNED_ALWAYS_ON_TOP ?? "0";
assert.ok(presentationSetting === "0" || presentationSetting === "1", "MSH_SMOKE_OWNED_ALWAYS_ON_TOP must be exactly 0 or 1");
const typingProfileSetting = process.env.MSH_STREAM_PROFILE ?? "0";
assert.ok(typingProfileSetting === "0" || typingProfileSetting === "1", "MSH_STREAM_PROFILE must be exactly 0 or 1");
const typingProfile = { enabled: typingProfileSetting === "1", status: "not-started",
  maximumDurationMs: 20_000, maximumBytes: 16 * 1024 * 1024, samplingIntervalUs: 1000,
  phases: ['token-only', 'typing'],
  boundary: "Optional diagnostic CPU sampling adds overhead, not uninstrumented acceptance. The duration is a stop-request timer, not a strict actual duration limit; record/byte limits apply after CDP receipt, not to transport memory." };
const traceSetting = process.env.MSH_STREAM_TRACE ?? "0";
assert.ok(traceSetting === "0" || traceSetting === "1", "MSH_STREAM_TRACE must be exactly 0 or 1");
const timelineTrace = { enabled: traceSetting === "1", status: "not-started",
  maximumCaptureMs: 20_000, completionTimeoutMs: 5_000, maximumBytes: 32 * 1024 * 1024,
  readChunkBytes: 64 * 1024, maximumReadCalls: 513,
  categories: "-*,toplevel,devtools.timeline,disabled-by-default-devtools.timeline,blink.user_timing",
  boundary: "Opt-in diagnostic native timeline adds overhead and is not acceptance. Capture deadline requests stop; existing bounded inspector calls and trace stream transfer can extend elapsed time. No screenshots or network bodies are requested." };
const prompt = "STREAM_ISOLATION_SYNTHETIC_PROMPT";
const secret = `fixture-${randomUUID()}`;
const temporary = await mkdtemp(join(tmpdir(), "mingshen-stream-isolation-"));
const workspace = join(temporary, "workspace");
const evidence = resolve(".impeccable/review", `v1391-stream-isolation-${interfaceStyle}-${cpuThrottleRate}x-${Date.now()}-${randomUUID()}`);
const version = JSON.parse(await readFile(resolve("package.json"), "utf8")).version;
const runtimeErrors = [];
const fixtureErrors = [];
const passes = [];
const workerDebugger = { enabled: false, resumed: [], failures: [] };
const thresholds = Object.freeze({
  inputP95Ms: 1500, maxFrameMs: 4000, maxLongTaskMs: 1500, nonTimerTokenOnlyMutations: 0,
  longTaskMinimumMs: 50, busyWindowMs: 1000, busyWindowBlockedMs: 500, sustainedBusyWindowCount: 3,
});
const machine = {
  platform: process.platform, architecture: process.arch, osRelease: release(),
  logicalCpus: cpus().length, cpuModel: cpus()[0]?.model ?? null, totalMemoryBytes: totalmem(),
};
const requireBase = quote(resolve("apps/desktop/package.json"));
const profile = resolve(temporary, "profile");
const processIdentityExpression = `(()=>{
  const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
  return {pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,
    appPath:app.getAppPath(),userData:app.getPath('userData')};
})()`;
const markdownMetrics = {};
const buildObservation = { before: null, after: null };
const serverShutdown = { attempted: false, timeoutMs: 5_000, status: "not-started", failure: null };
const nativeViewport = { target: { width: 1920, height: 1080, devicePixelRatio: 1 },
  prepared: false, original: null, preparedState: null, stages: [], restored: null,
  boundary: "Only this verified synthetic Electron process forces device scale 1. The agreement uses its original native viewport. Performance uses actual native content bounds, not device-metric emulation; a viewport that cannot fit the display work area fails before resizing." };
let graphicsHardware = null;
let child;
let childExit;
let main;
let renderer;
let launchedExecutable;
let startupVerified = false;
let mainPaused = false;
let networkGuardInstalled = false;
let startupIdentity = null;
let pausedFrameId = null;
let mainVerified = false;
let rendererVerified = false;
let rendererNonce;
let identity;
let sessionId;
let runId;
let heldResponse;
let streamEnded = false;
let serverClosing = false;
let streamRequests = 0;
let titleRequests = 0;
let chunksSent = 0;
let measurements = null;
let composerSend = null;
let readingViewportPreparation = null;
let openSessionDiagnostics = null;
const backgroundAppearance = [];
async function captureBackgroundAppearance(phase, file, boundary) {
  assert.equal(await renderer.evaluate("globalThis.__streamIsolationFixtureNonce"), rendererNonce);
  const image = await renderer.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  const bytes = Buffer.from(image.data, "base64");
  assert.ok(bytes.length <= 8 * 1024 * 1024, "Background appearance screenshot exceeded its byte bound");
  await writeFile(join(evidence, file), bytes);
  backgroundAppearance.push({ phase, file, bytes: bytes.length,
    palette: await renderer.evaluate("document.documentElement.dataset.theme"),
    sha256: createHash("sha256").update(bytes).digest("hex"), boundary });
}
async function naturallySetPalette(palette) {
  assert.ok(["day", "night"].includes(palette));
  const current = await renderer.evaluate("document.documentElement.dataset.theme");
  if (current !== palette) {
    const label = palette === "day" ? "\u5207\u6362\u5230\u65e5\u95f4\u4e3b\u9898" : "\u5207\u6362\u5230\u591c\u95f4\u4e3b\u9898";
    await pointerClick(renderer, `document.querySelector('.app-topbar button[aria-label="${label}"]')`);
  }
  await waitFor(renderer, `document.documentElement.dataset.theme===${quote(palette)}&&localStorage.getItem('mingshen.theme')===${quote(palette)}`);
  await waitFor(renderer, "!document.documentElement.dataset.v9Transition", 5_000);
  await waitAnimationFrames(renderer, "natural-palette-after-transition");
  await sleep(650);
}
async function captureBackdropStatePair(phase, palette) {
  const expectations = quote({ palette });
  await renderer.evaluate(`(()=>{const observation=globalThis.__streamBackdropObservation;
    observation.checkpoint(${quote(phase + "Start")},${expectations});observation.capturePixels(${quote(phase + "Start")})})()`);
  await sleep(650);
  await renderer.evaluate(`(()=>{const observation=globalThis.__streamBackdropObservation;
    observation.capturePixels(${quote(phase + "End")});observation.checkpoint(${quote(phase + "End")},${expectations})})()`);
  await captureBackgroundAppearance(phase, `persistent-background-${phase}.png`,
    "Natural app palette and lifecycle state after performance timing. Raw canvas motion and resolved reading material are separate from this composited visual evidence.");
}
let outcome = null;
let cleanup = "not-started";
let cleanupError = null;
let cleanupHelper = null;
let failure;
let stage = "setup";
let preflight;
let typingProfilerEnabled = false, typingProfilerRunning = false, typingProfilerTimer, typingProfilerStop;
let typingProfilerOutput;
let traceStarted = false, traceTimer, traceCompletion, removeTraceListener, traceStop, traceOutput;
const presentation = createOwnedWindowPresentation({
  enabled: presentationSetting === "1", getMain: () => main, getRenderer: () => renderer, getPid: () => child.pid, requireBase,
  nonceExpression: () => `globalThis.__streamIsolationFixtureNonce===${quote(rendererNonce)}`,
  verify: async () => {
    assert.ok(mainVerified && rendererVerified, "Owned presentation requires a fully verified application");
    await verifyMainIdentity(launchedExecutable);
    assert.equal(await renderer.evaluate("globalThis.__streamIsolationFixtureNonce"), rendererNonce);
  },
});

async function stopTypingProfile(reason) {
  if (typingProfilerStop) return typingProfilerStop;
  if (!typingProfile.enabled || !typingProfilerEnabled) return;
  clearTimeout(typingProfilerTimer);
  typingProfilerStop = (async () => {
    assert.equal(await renderer.evaluate('globalThis.__streamIsolationFixtureNonce'), rendererNonce,
      'Renderer ownership changed before stopping the typing CPU profile');
    typingProfile.stoppedBy = reason;
    let profileFailure;
    try {
      if (typingProfilerRunning) {
        const { profile: raw } = await renderer.send('Profiler.stop');
        typingProfilerRunning = false;
        assert.ok(raw.nodes.length <= 50_000 && (raw.samples?.length ?? 0) <= 100_000,
          'Diagnostic CPU profile exceeded its bounded record count');
        const text = JSON.stringify(raw);
        assert.ok(Buffer.byteLength(text) <= typingProfile.maximumBytes, 'Diagnostic CPU profile exceeded its byte limit');
        typingProfilerOutput = text;
        typingProfile.durationMs = (raw.endTime - raw.startTime) / 1000;
        typingProfile.nodes = raw.nodes.length;
        typingProfile.samples = raw.samples?.length ?? 0;
        typingProfile.bytes = Buffer.byteLength(text);
        typingProfile.status = 'stopped';
      }
    } catch (error) {
      profileFailure = error;
      throw error;
    } finally {
      try {
        assert.equal(await renderer.evaluate('globalThis.__streamIsolationFixtureNonce'), rendererNonce);
        await renderer.send('Profiler.disable');
        typingProfilerEnabled = false;
      } catch (error) {
        if (profileFailure) throw new AggregateError([profileFailure, error],
          `${profileFailure.stack || profileFailure}\n\n${error.stack || error}`);
        throw error;
      }
    }
  })();
  void typingProfilerStop.catch(() => {});
  return typingProfilerStop;
}

async function startTypingProfile() {
  if (!typingProfile.enabled) return;
  assert.equal(await renderer.evaluate('globalThis.__streamIsolationFixtureNonce'), rendererNonce);
  await renderer.send('Profiler.enable');
  typingProfilerEnabled = true;
  await renderer.send('Profiler.setSamplingInterval', { interval: typingProfile.samplingIntervalUs });
  await renderer.send('Profiler.start');
  typingProfilerRunning = true;
  typingProfile.status = 'running';
  typingProfilerTimer = setTimeout(() => { void stopTypingProfile('duration-limit').catch(() => {}); }, typingProfile.maximumDurationMs);
}

async function stopTimelineTrace(reason) {
  if (traceStop) return traceStop;
  if (!timelineTrace.enabled || !traceStarted) return;
  clearTimeout(traceTimer);
  traceStop = (async () => {
    timelineTrace.stoppedBy = reason;
    let handle;
    try {
      assert.equal(await renderer.evaluate('globalThis.__streamIsolationFixtureNonce'), rendererNonce);
      await renderer.send('Tracing.end');
      let completionTimer;
      const complete = await Promise.race([traceCompletion, new Promise((_, reject) => {
        completionTimer = setTimeout(() => reject(new Error('Diagnostic trace completion deadline')),
          timelineTrace.completionTimeoutMs);
      })]).finally(() => clearTimeout(completionTimer));
      assert.ok(complete.stream, 'Diagnostic trace did not return a stream');
      handle = complete.stream;
      timelineTrace.dataLossOccurred = Boolean(complete.dataLossOccurred);
      const chunks = [];
      let bytes = 0, eof = false, reads = 0;
      while (!eof) {
        assert.ok(++reads <= timelineTrace.maximumReadCalls, 'Diagnostic trace exceeded its read-call bound');
        const part = await renderer.send('IO.read', { handle, size: timelineTrace.readChunkBytes });
        const chunk = Buffer.from(part.data, part.base64Encoded ? 'base64' : 'utf8');
        bytes += chunk.length;
        assert.ok(bytes <= timelineTrace.maximumBytes, 'Diagnostic trace exceeded its byte bound');
        chunks.push(chunk);
        eof = Boolean(part.eof);
      }
      traceOutput = Buffer.concat(chunks, bytes);
      timelineTrace.bytes = bytes;
      timelineTrace.reads = reads;
      timelineTrace.status = 'stopped';
      assert.equal(timelineTrace.dataLossOccurred, false, 'Diagnostic trace reported lost events');
    } catch (error) {
      timelineTrace.status = 'failed';
      timelineTrace.failure = String(error.stack || error);
      throw error;
    } finally {
      removeTraceListener?.();
      if (handle) await renderer.send('IO.close', { handle });
    }
  })();
  void traceStop.catch(() => {});
  return traceStop;
}

async function startTimelineTrace() {
  if (!timelineTrace.enabled) return;
  assert.equal(await renderer.evaluate('globalThis.__streamIsolationFixtureNonce'), rendererNonce);
  let complete;
  traceCompletion = new Promise(resolve => { complete = resolve; });
  removeTraceListener = renderer.onEvent('Tracing.tracingComplete', complete);
  await renderer.send('Tracing.start', { transferMode: 'ReturnAsStream', streamFormat: 'json',
    traceConfig: { recordMode: 'recordUntilFull', traceBufferSizeInKb: timelineTrace.maximumBytes / 1024,
      excludedCategories: ['*'], includedCategories: timelineTrace.categories.split(',').slice(1) } });
  traceStarted = true;
  timelineTrace.status = 'running';
  traceTimer = setTimeout(() => { void stopTimelineTrace('duration-limit').catch(() => {}); }, timelineTrace.maximumCaptureMs);
}

async function ensureNativeViewport(label, prepare = false) {
  assert.ok(mainVerified && rendererVerified, 'Native viewport requires verified fixture ownership');
  await verifyMainIdentity(launchedExecutable);
  assert.equal(await renderer.evaluate('globalThis.__streamIsolationFixtureNonce'), rendererNonce);
  const state = await main.evaluate(`(()=>{
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const windows=electron.BrowserWindow.getAllWindows().filter(window=>!window.isDestroyed()&&
      window.webContents.getURL().split('?')[0].split('#')[0].endsWith('/renderer/index.html'));
    if(windows.length!==1)throw new Error('Expected one owned renderer window');
    const window=windows[0],read=()=>({id:window.id,bounds:window.getBounds(),contentBounds:window.getContentBounds(),
      visible:window.isVisible(),minimized:window.isMinimized(),maximized:window.isMaximized(),focused:window.isFocused()});
    const before=read(),display=electron.screen.getDisplayMatching(before.bounds),workArea=display.workArea;
    if(${prepare})globalThis.__streamNativeViewportOriginal=before;
    if(window.isMinimized())window.restore();
    if(${prepare}){
      if(window.isMaximized())window.unmaximize();
      const bounds=window.getBounds(),content=window.getContentBounds();
      const width=1920+bounds.width-content.width,height=1080+bounds.height-content.height;
      if(width>workArea.width||height>workArea.height)throw new Error('Native 1920x1080 performance viewport does not fit display work area');
      window.setContentSize(1920,1080);
      const actual=window.getBounds();
      window.setPosition(workArea.x+Math.floor((workArea.width-actual.width)/2),workArea.y+Math.floor((workArea.height-actual.height)/2));
    }
    if(!window.isVisible())window.show();
    window.focus();
    return{before,after:read(),workArea,displayScaleFactor:display.scaleFactor};
  })()`);
  if (prepare) nativeViewport.original = state.before;
  nativeViewport.stages.push({ label, native: state });
  const bounds = state.after.bounds, work = state.workArea;
  assert.ok(bounds.x >= work.x && bounds.y >= work.y && bounds.x + bounds.width <= work.x + work.width &&
    bounds.y + bounds.height <= work.y + work.height, 'Owned benchmark window must stay fully inside the display work area');
  await waitAnimationFrames(renderer, `stream ${label} native viewport`);
  const page = await renderer.evaluate('({width:innerWidth,height:innerHeight,devicePixelRatio,visibility:document.visibilityState})');
  nativeViewport.stages.at(-1).page = page;
  assert.equal(page.width, state.after.contentBounds.width, 'Renderer width must match actual native content bounds');
  assert.equal(page.height, state.after.contentBounds.height, 'Renderer height must match actual native content bounds');
  assert.equal(page.width, 1920);
  assert.equal(page.height, 1080);
  assert.equal(page.devicePixelRatio, 1);
  assert.equal(page.visibility, 'visible');
  if (prepare) { nativeViewport.prepared = true; nativeViewport.preparedState = { native: state, page }; }
}

async function restoreNativeViewport() {
  if (!mainVerified || !rendererVerified) return;
  await verifyMainIdentity(launchedExecutable);
  assert.equal(await renderer.evaluate('globalThis.__streamIsolationFixtureNonce'), rendererNonce);
  await renderer.send('Emulation.clearDeviceMetricsOverride');
  await renderer.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await renderer.send('Emulation.setFocusEmulationEnabled', { enabled: false });
  nativeViewport.restored = await main.evaluate(`(()=>{
    const original=globalThis.__streamNativeViewportOriginal;
    if(!original)return{needed:false,emulationCleared:true};
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const window=electron.BrowserWindow.fromId(original.id);
    if(!window||window.isDestroyed()||!window.webContents.getURL().split('?')[0].split('#')[0].endsWith('/renderer/index.html'))
      throw new Error('Native viewport ownership changed before restore');
    if(window.isMinimized())window.restore();
    if(window.isMaximized())window.unmaximize();
    window.setBounds(original.bounds);
    if(original.maximized)window.maximize();
    if(original.minimized)window.minimize();
    if(!original.visible)window.hide();else if(!original.minimized)window.show();
    if(original.focused&&!original.minimized)window.focus();
    return{needed:true,emulationCleared:true,bounds:window.getBounds(),contentBounds:window.getContentBounds(),
      visible:window.isVisible(),minimized:window.isMinimized(),maximized:window.isMaximized()};
  })()`);
}

const chunkText = (index) => `stream_${String(index).padStart(4, "0")} `;

function assertStartupIdentity(actual, executable, phase = "application") {
  assert.equal(actual?.pid, child.pid, "The startup inspector must belong to the owned process");
  assert.equal(resolve(actual.executable).toLowerCase(), resolve(executable).toLowerCase());
  assert.equal(resolve(actual.cwd).toLowerCase(), resolve("apps/desktop").toLowerCase());
  assert.ok(actual.argv.includes("."), "The source application argument differs");
  assert.ok(actual.argv.includes(`--mingshen-user-data=${profile}`), "The app profile argument differs");
  assert.ok(actual.argv.includes(`--user-data-dir=${profile}`), "The Chromium profile argument differs");
  assertFixtureAppPath(actual.appPath, executable, resolve("apps/desktop"), phase);
  const local = relative(temporary, resolve(actual.userData));
  assert.ok(local && !local.startsWith("..") && !isAbsolute(local),
    "Startup userData must remain under the isolated temporary root");
}

async function assertOwnedListener(port, wait = false) {
  assert.equal(process.platform, "win32", "This fixture verifies debugger listener ownership on Windows");
  const deadline = Date.now() + (wait ? 45_000 : 0);
  for (;;) {
    const text = execFileSync("netstat.exe", ["-ano", "-p", "tcp"], {
      encoding: "utf8", windowsHide: true, timeout: 10_000, maxBuffer: 8 * 1024 * 1024,
    });
    const owners = text.split(/\r?\n/).flatMap((line) => {
      const fields = line.trim().split(/\s+/);
      return fields[0]?.toUpperCase() === "TCP" && fields[1]?.endsWith(`:${port}`)
        && fields[2]?.endsWith(":0") && /^\d+$/.test(fields.at(-1) || "") ? [Number(fields.at(-1))] : [];
    });
    if (owners.length) {
      assert.ok(owners.every((pid) => pid === child.pid), `Debugger port ${port} belongs to another process`);
      return;
    }
    if (Date.now() >= deadline || child.exitCode !== null || child.signalCode !== null)
      throw new Error(`No owned debugger listener at port ${port}`);
    await sleep(100);
  }
}

async function attachMainTarget(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  const events = new Map();
  const workerPending = new Map();
  const workerSessions = new Set();
  const workerResumes = new Set();
  let ownedWorkerDebugging = false;
  let workerSequence = 0;
  let sequence = 0;
  await waitForWebSocketOpen(socket, "owned main");
  const send = (method, params = {}, timeoutMs = 30_000) => new Promise((done, reject) => {
    if (socket.readyState !== WebSocket.OPEN) return reject(new Error("main inspector closed"));
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`main timeout: ${method}`)); }, timeoutMs);
    pending.set(id, { done, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const recordWorkerFailure = (error) => {
    const text = String(error);
    if (!workerDebugger.failures.includes(text)) {
      workerDebugger.failures.push(text);
      runtimeErrors.push(`Owned worker debugger: ${text}`);
    }
  };
  const rejectWorkerCommand = (key, error) => {
    const waiter = workerPending.get(key);
    if (!waiter) return;
    workerPending.delete(key);
    clearTimeout(waiter.timer);
    waiter.reject(error);
  };
  const finishWorkerCommand = (key) => {
    const waiter = workerPending.get(key);
    if (!waiter?.outerAcknowledged || !waiter.nestedAcknowledged) return;
    workerPending.delete(key);
    clearTimeout(waiter.timer);
    waiter.done();
  };
  const resumeOwnedWorker = async (params) => {
    assert.ok(ownedWorkerDebugging && startupVerified && networkGuardInstalled,
      "Worker debugger requires verified isolated startup");
    assertStartupIdentity(startupIdentity, launchedExecutable, "paused-loader");
    assert.equal(params?.workerInfo?.type, "worker");
    assert.match(params.workerInfo.workerId, /^[0-9]+$/);
    assert.ok(typeof params.sessionId === "string" && params.sessionId.length > 0 && params.sessionId.length <= 128,
      "Invalid owned worker debugger session");
    assert.ok(!workerSessions.has(params.sessionId), "Duplicate owned worker debugger session");
    workerSessions.add(params.sessionId);
    const commandId = ++workerSequence;
    const key = `${params.sessionId}:${commandId}`;
    const started = Date.now();
    // Both protocol acknowledgements must come through this verified main inspector.
    await new Promise((done, reject) => {
      const timer = setTimeout(() => rejectWorkerCommand(key,
        new Error("Owned worker debugger resume acknowledgements timed out")), 1000);
      workerPending.set(key, { done, reject, timer, sessionId: params.sessionId,
        outerAcknowledged: false, nestedAcknowledged: false });
      void send("NodeWorker.sendMessageToWorker", { sessionId: params.sessionId,
        message: quote({ id: commandId, method: "Runtime.runIfWaitingForDebugger" }),
      }, 1000).then(() => {
        const waiter = workerPending.get(key);
        if (waiter) { waiter.outerAcknowledged = true; finishWorkerCommand(key); }
      }, (error) => rejectWorkerCommand(key, error));
    });
    workerDebugger.resumed.push({ workerId: params.workerInfo.workerId, sessionId: params.sessionId,
      waitingForDebugger: params.waitingForDebugger === true, acknowledgementMs: Date.now() - started,
      outerAcknowledged: true, nestedAcknowledged: true });
  };
  socket.addEventListener("message", (event) => {
    let message;
    try { message = JSON.parse(String(event.data)); } catch (error) {
      recordWorkerFailure(new Error(`Invalid owned main debugger message: ${String(error)}`));
      return;
    }
    if (message.method === "NodeWorker.attachedToWorker") {
      const resumed = resumeOwnedWorker(message.params);
      workerResumes.add(resumed);
      void resumed.catch(recordWorkerFailure).finally(() => workerResumes.delete(resumed));
    }
    if (message.method === "NodeWorker.receivedMessageFromWorker") {
      try {
        assert.ok(ownedWorkerDebugging && workerSessions.has(message.params?.sessionId),
          "Worker message did not belong to an attached owned session");
        const reply = JSON.parse(message.params.message);
        const key = `${message.params.sessionId}:${reply.id}`;
        const waiter = workerPending.get(key);
        if (waiter) {
          if (reply.error) rejectWorkerCommand(key, new Error(reply.error.message));
          else if (Object.hasOwn(reply, "result")) {
            assert.ok(!waiter.nestedAcknowledged, "Duplicate owned worker resume acknowledgement");
            waiter.nestedAcknowledged = true;
            finishWorkerCommand(key);
          } else throw new Error("Invalid owned worker resume acknowledgement");
        }
      } catch (error) {
        recordWorkerFailure(error);
        for (const [key, waiter] of workerPending)
          if (waiter.sessionId === message.params?.sessionId) rejectWorkerCommand(key, error);
      }
    }
    if (message.method === "NodeWorker.detachedFromWorker") {
      for (const [key, waiter] of workerPending)
        if (waiter.sessionId === message.params?.sessionId)
          rejectWorkerCommand(key, new Error("Owned worker debugger detached before acknowledgements"));
    }
    events.get(message.method)?.(message.params);
    if (message.method === "Runtime.exceptionThrown")
      runtimeErrors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === "Inspector.targetCrashed") runtimeErrors.push("main target crashed");
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    message.error ? waiter.reject(new Error(message.error.message)) : waiter.done(message.result);
  });
  socket.addEventListener("close", () => {
    ownedWorkerDebugging = false;
    for (const key of workerPending.keys()) rejectWorkerCommand(key, new Error("Owned worker debugger connection closed"));
    workerSessions.clear();
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error("main inspector closed"));
    }
    pending.clear();
    for (const waiter of events.values()) waiter.closed();
    events.clear();
  });
  return {
    send,
    async enableOwnedWorkers() {
      assert.ok(startupVerified && networkGuardInstalled, "Worker debugger requires verified isolated startup");
      assertStartupIdentity(startupIdentity, launchedExecutable, "paused-loader");
      assert.ok(!ownedWorkerDebugging, "Owned worker debugger already enabled");
      ownedWorkerDebugging = true;
      await send("NodeWorker.enable", { waitForDebuggerOnStart: false });
      workerDebugger.enabled = true;
    },
    async assertOwnedWorkersHealthy() {
      await Promise.allSettled([...workerResumes]);
      assert.deepEqual(workerDebugger.failures, [], "Owned worker debugger failed");
      assert.equal(workerPending.size, 0, "Owned worker debugger acknowledgement is pending");
      assert.equal(workerResumes.size, 0, "Owned worker debugger resume is pending");
    },
    async evaluate(expression) {
      const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    },
    waitEvent(method) {
      return new Promise((done, reject) => {
        const timer = setTimeout(() => { events.delete(method); reject(new Error(`main event timeout: ${method}`)); }, 30_000);
        const finish = (value) => { clearTimeout(timer); events.delete(method); done(value); };
        finish.closed = () => { clearTimeout(timer); reject(new Error(`main inspector closed before ${method}`)); };
        events.set(method, finish);
      });
    },
    close() { socket.close(); },
  };
}

async function cleanupTemporaryBounded() {
  const target = resolve(temporary);
  const root = resolve(tmpdir());
  const fixturePrefix = "mingshen-stream-isolation-";
  const local = relative(root, target);
  assert.ok(local && !local.startsWith("..") && !isAbsolute(local) && !local.includes(sep)
    && basename(target).startsWith(fixturePrefix), "Unsafe cleanup path");
  const source = `
    import assert from 'node:assert/strict';
    import { realpath, rm } from 'node:fs/promises';
    import { tmpdir } from 'node:os';
    import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
    const [target, root, prefix] = process.argv.slice(1);
    assert.equal(prefix, 'mingshen-stream-isolation-');
    assert.equal(target, resolve(target));
    assert.equal(root, resolve(tmpdir()));
    assert.equal(dirname(target).toLowerCase(), root.toLowerCase());
    assert.ok(basename(target).startsWith(prefix));
    const [realTarget, realRoot] = await Promise.all([realpath(target), realpath(root)]);
    const local = relative(realRoot, realTarget);
    assert.ok(local && !local.startsWith('..') && !isAbsolute(local));
    assert.equal(dirname(realTarget).toLowerCase(), realRoot.toLowerCase());
    assert.equal(basename(realTarget), basename(target));
    assert.ok(basename(realTarget).startsWith(prefix));
    assert.equal(resolve(realRoot, basename(target)).toLowerCase(), realTarget.toLowerCase());
    await rm(realTarget, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  `;
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (["NODE_OPTIONS", "NODE_PATH", "ELECTRON_RUN_AS_NODE"].includes(key.toUpperCase())) delete env[key];
  return new Promise((done) => {
    const helper = spawn(process.execPath, ["--input-type=module", "--eval", source, target, root, fixturePrefix], {
      env, windowsHide: true, stdio: "ignore",
    });
    const details = { pid: helper.pid ?? null, timeoutMs: 15_000, timedOut: false,
      killRequested: false, code: null, signal: null, error: null };
    cleanupHelper = details;
    let settled = false;
    let exitDeadline;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      clearTimeout(exitDeadline);
      helper.unref();
      done(details);
    };
    const deadline = setTimeout(() => {
      details.timedOut = true;
      details.error = "Temporary cleanup helper timed out after 15000ms; fixture directory retained";
      try { details.killRequested = helper.kill(); } catch (error) { details.error += `; ${String(error)}`; }
      exitDeadline = setTimeout(finish, 2000);
    }, 15_000);
    helper.once("error", (error) => { details.error = String(error); finish(); });
    helper.once("exit", (code, signal) => {
      details.code = code;
      details.signal = signal;
      if (!details.timedOut && (code !== 0 || signal))
        details.error = `Temporary cleanup helper exited abnormally: ${JSON.stringify({ code, signal })}`;
      finish();
    });
  });
}

async function connectOwnedMain(port) {
  await assertOwnedListener(port, true);
  const deadline = Date.now() + 45_000;
  let target;
  while (Date.now() < deadline && !target) {
    const targets = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) })
      .then((response) => response.json()).catch(() => []);
    target = targets.find((item) => item.type === "node" && item.webSocketDebuggerUrl);
    if (!target) await sleep(100);
  }
  assert.ok(target, "Missing owned main debugger target");
  const client = await attachMainTarget(target);
  try { await assertOwnedListener(port); } catch (error) { client.close(); throw error; }
  return client;
}

async function verifyMainIdentity(executable) {
  await waitFor(main, `process.getBuiltinModule('module').createRequire(${requireBase})('electron').app.isReady()`);
  const actual = await main.evaluate(processIdentityExpression);
  assertStartupIdentity(actual, executable, "application");
  assert.equal(resolve(actual.userData).toLowerCase(), profile.toLowerCase());
  return actual;
}

async function bindRendererNonce() {
  assert.ok(mainVerified, "Do not bind a renderer before full main-process verification");
  rendererVerified = false;
  const nonce = randomUUID();
  const script = `globalThis.__streamIsolationFixtureNonce=${quote(nonce)};true`;
  const deadline = Date.now() + 60_000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const injected = await main.evaluate(`(async()=>{
        if(process.pid!==${child.pid})throw new Error('Main process identity changed');
        const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
        const windows=BrowserWindow.getAllWindows().filter(window=>{
          if(window.isDestroyed()||window.webContents.isLoading())return false;
          const raw=window.webContents.getURL();if(!raw)return false;
          const url=new URL(raw);
          return url.pathname.endsWith('/renderer/index.html')&&(url.searchParams.get('surface')||'main')==='main';
        });
        if(windows.length!==1)return false;
        await windows[0].webContents.executeJavaScript(${quote(script)});return true;
      })()`);
      if (injected && await renderer.evaluate("globalThis.__streamIsolationFixtureNonce") === nonce) {
        rendererNonce = nonce;
        rendererVerified = true;
        return;
      }
    } catch (error) {
      if (!/context|navigat|destroyed|reload/i.test(String(error))) throw error;
      lastError = error;
    }
    await sleep(100);
  }
  throw new Error(`Could not bind the main renderer to its verified owner${lastError ? `: ${String(lastError)}` : ""}`);
}

async function snapshotMarkdown(label) {
  assert.ok(rendererVerified, "Markdown metrics require an owned renderer");
  const value = await renderer.evaluate("globalThis.__mingshenMarkdownMetrics??null");
  assert.ok(value?.render && value?.stream, "The final build must expose content-free Markdown metrics");
  markdownMetrics[label] = value;
  return value;
}

function metricDifference(before, after) {
  const counters = { render: ["hits", "misses", "evictions", "oversized"],
    stream: ["splits", "lexedCharacters", "stableBlockReuses", "fullDocumentFallbacks"] };
  return Object.fromEntries(Object.entries(counters).map(([group, keys]) => [group, Object.fromEntries(
    keys.map((key) => [key, after[group][key] - before[group][key]]),
  )]));
}

function sendEvent(value) {
  assert.ok(heldResponse && !heldResponse.destroyed && !heldResponse.writableEnded, "Fixture stream is not open");
  heldResponse.write(`data: ${JSON.stringify(value)}\n\n`);
}

async function sendChunks(count) {
  for (let index = 0; index < count; index++) {
    sendEvent({ type: "response.output_text.delta", delta: chunkText(++chunksSent) });
    await sleep(chunkIntervalMs);
  }
}

const server = createServer(async (request, response) => {
  response.on("error", (error) => {
    if (!serverClosing && !streamEnded) fixtureErrors.push(`Response: ${String(error)}`);
  });
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > 8 * 1024 * 1024) throw new Error("Synthetic request exceeded 8 MiB");
      chunks.push(chunk);
    }
    assert.equal(request.method, "POST");
    assert.equal(new URL(request.url ?? "/", "http://127.0.0.1").pathname, "/v1/responses");
    assert.equal(request.headers.authorization, `Bearer ${secret}`);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    assert.equal(body.model, "stream-isolation-fixture");
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    if (!JSON.stringify(body).includes(prompt)) {
      titleRequests++;
      response.write(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: "Stream fixture" })}\n\n`);
      response.end(`data: ${JSON.stringify({ type: "response.completed", response: { status: "completed" } })}\n\n`);
      return;
    }
    assert.equal(heldResponse, undefined, "Unexpected duplicate fixture request");
    streamRequests++;
    heldResponse = response;
    response.flushHeaders();
  } catch (error) {
    fixtureErrors.push(String(error.stack || error).replaceAll(secret, "[redacted]"));
    if (!response.destroyed && !response.writableEnded) {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  }
});

async function waitForStream() {
  const deadline = Date.now() + 60_000;
  while (!heldResponse && Date.now() < deadline) await sleep(80);
  assert.ok(heldResponse, "The isolated model request did not reach the fixture server");
}

async function naturalComposerSend() {
  assert.ok(mainVerified && rendererVerified && rendererNonce, "Natural send requires the owned renderer");
  const owned = async () => assert.equal(await renderer.evaluate("globalThis.__streamIsolationFixtureNonce"),
    rendererNonce, "Renderer ownership changed during natural composer send");
  await owned();
  composerSend = {
    mode: "trusted-composer-input-and-send", captures: [],
    thresholds: { channelDelta: 2, changedPixels: 20, minimumAnimatedSamples: 2, maximumVisibleMs: 2000 },
    mediaBefore: await renderer.evaluate(`({motion:document.documentElement.dataset.motion,
      reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,
      contrast:matchMedia('(prefers-contrast: more)').matches,forcedColors:matchMedia('(forced-colors: active)').matches})`),
    mediaSimulation: "CDP no-preference motion/contrast and forced-colors:none, restored before performance warmup",
    boundary: "The short submitted-text foreground is measured before the original performance warmup. Its CSS animation is separate from the persistent shell scene and particle drawing observation.",
  };
  assert.notEqual(composerSend.mediaBefore.motion, "off", "The isolated natural-send fixture must permit motion");
  await renderer.send("Emulation.setEmulatedMedia", { features: [
    { name: "prefers-reduced-motion", value: "no-preference" },
    { name: "prefers-contrast", value: "no-preference" },
    { name: "forced-colors", value: "none" },
  ] });
  const selector = '.composer textarea[data-testid="chat-composer-input"]';
  const images = [];
  let observationFailure;
  let visible, activeCapture;
  let stopping = false, activeCaptureStarted = false;
  let captureClip;
  const commitCapture = async (image) => {
    await owned();
    await writeFile(join(evidence, image.entry.file), image.buffer);
    composerSend.captures.push(image.entry);
    images.push(image);
    return image.entry;
  };
  const capture = async (label, visibleState, { deferWrite = false } = {}) => {
    if (!visibleState) await owned();
    const state = visibleState ?? await renderer.evaluate(`globalThis.__streamComposerProbe.sample(${quote(label)})`);
    if (!captureClip) {
      const area = state.textRect;
      const left = Math.max(0, Math.floor(area.left - 2)), top = Math.max(0, Math.floor(area.top - 2));
      const right = Math.min(state.viewport.width, Math.ceil(area.right + 2));
      const bottom = Math.min(state.viewport.height, Math.ceil(area.bottom + 2));
      captureClip = { x: left, y: top, width: right - left, height: bottom - top, scale: 1 };
      assert.ok(Object.values(captureClip).every(Number.isFinite) && captureClip.width > 0 && captureClip.height > 0,
        "The foreground PNG needs a visible text clip");
      composerSend.captureClip = captureClip;
    }
    const screenshotRequestedAt = Date.now();
    const shot = await renderer.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false, clip: captureClip });
    const screenshotCompletedAt = Date.now();
    await owned();
    const buffer = Buffer.from(shot.data, "base64");
    const file = `composer-send-${label}.png`;
    const entry = { file, sha256: createHash("sha256").update(buffer).digest("hex"), state, clip: captureClip, screenshotRequestedAt, screenshotCompletedAt,
      screenshotDurationMs: screenshotCompletedAt - screenshotRequestedAt,
      requestedAfterStateMs: state.wallAt === undefined ? null : screenshotRequestedAt - state.wallAt };
    const image = { buffer, entry };
    return deferWrite ? image : commitCapture(image);
  };
  try {
    await renderer.evaluate(`(()=>{
      const field=document.querySelector(${quote(selector)}),composer=field?.closest('.composer');
      const layer=composer?.querySelector('[data-testid="composer-vanish"]');
      const button=composer?.querySelector('[data-testid="chat-composer-send"]');
      if(!field||!composer||!layer||!button)throw new Error('Natural composer send DOM is missing');
      const rect=element=>{const r=element.getBoundingClientRect();return{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height}};
      const probe={samples:[],events:[],firstVisible:null,finished:null,truncated:0};
      let frame,timeout,resolveVisible,rejectVisible,stopped=false;
      probe.visible=new Promise((resolve,reject)=>{resolveVisible=resolve;rejectVisible=reject});
      probe.visible.catch(()=>{});
      probe.sample=label=>{
        const style=getComputedStyle(layer),active=!layer.hidden&&layer.dataset.state==='vanishing'&&style.display!=='none';
        const range=document.createRange();range.selectNodeContents(layer);
        const bounds=range.getBoundingClientRect();
        const value={label,atMs:performance.now(),wallAt:Date.now(),viewport:{width:innerWidth,height:innerHeight},active,hidden:layer.hidden,state:layer.dataset.state,
          ariaHidden:layer.getAttribute('aria-hidden'),pointerEvents:style.pointerEvents,
          text:layer.textContent,children:layer.childElementCount,draft:field.value,disabled:field.disabled,
          field:rect(field),layer:rect(layer),textRect:{left:bounds.left,top:bounds.top,right:bounds.right,bottom:bounds.bottom,width:bounds.width,height:bounds.height},
          animations:[...layer.children].map(element=>({opacity:getComputedStyle(element).opacity,
            transform:getComputedStyle(element).transform,animations:element.getAnimations().map(animation=>({
              name:animation.animationName,playState:animation.playState,currentTime:animation.currentTime}))}))};
        if(probe.samples.length<160)probe.samples.push(value);else probe.truncated++;
        if(active&&!probe.firstVisible){probe.firstVisible=value;resolveVisible(value)}
        if(probe.firstVisible&&!active&&layer.hidden&&layer.childElementCount===0&&layer.dataset.state==='idle'&&!probe.finished)
          probe.finished=value;
        return value;
      };
      const observe=()=>{
        if(stopped)return;
        const value=probe.sample('mutation');
        if(value.active&&frame===undefined)frame=requestAnimationFrame(tick);
      };
      const tick=()=>{
        frame=undefined;if(stopped)return;
        const value=probe.sample('animation-frame');
        if(value.active)frame=requestAnimationFrame(tick);
      };
      const observer=new MutationObserver(observe);
      observer.observe(composer,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden','data-state']});
      const input=event=>{if(probe.events.length<30)probe.events.push({type:event.type,trusted:event.isTrusted,atMs:performance.now()})};
      const click=event=>{if(event.target===button||button.contains(event.target))input(event)};
      field.addEventListener('input',input);button.addEventListener('click',click);
      timeout=setTimeout(()=>rejectVisible(new Error('Successful natural send did not expose a visible vanish layer')),10000);
      probe.stop=()=>{stopped=true;clearTimeout(timeout);if(frame!==undefined)cancelAnimationFrame(frame);
        if(!probe.firstVisible)rejectVisible(new Error('Composer foreground observation cancelled before visibility'));
        observer.disconnect();field.removeEventListener('input',input);button.removeEventListener('click',click);
        return{samples:probe.samples,events:probe.events,firstVisible:probe.firstVisible,finished:probe.finished,truncated:probe.truncated,
          final:probe.sample('stopped')};};
      globalThis.__streamComposerProbe=probe;probe.sample('installed');return true;
    })()`);
    await pointerClick(renderer, `document.querySelector(${quote(selector)})`);
    assert.equal(await renderer.evaluate(`document.querySelector(${quote(selector)}).value`), "",
      "The natural-send fixture must start with an empty actual draft");
    await renderer.send("Input.insertText", { text: prompt });
    await waitFor(renderer, `document.querySelector(${quote(selector)})?.value===${quote(prompt)}`);
    composerSend.draftBeforeSend = await renderer.evaluate(`globalThis.__streamComposerProbe.sample('draft-before-send')`);
    visible = renderer.evaluate("globalThis.__streamComposerProbe.visible");
    void visible.catch(() => {});
    // Queue the real PNG at the first observed visibility, before extra CDP reads consume its short lifetime.
    activeCapture = visible.then(state => {
      if (stopping) return null;
      activeCaptureStarted = true;
      return capture("active", state, { deferWrite: true });
    });
    void activeCapture.catch(() => {});
    await pointerClick(renderer, 'document.querySelector("[data-testid=chat-composer-send]")');
    composerSend.firstVisible = await visible;
    assert.equal(composerSend.firstVisible.draft, "", "The submitted draft must clear before the vanish foreground starts");
    assert.equal(composerSend.firstVisible.text, prompt);
    assert.equal(composerSend.firstVisible.ariaHidden, "true");
    assert.equal(composerSend.firstVisible.pointerEvents, "none");
    assert.ok(composerSend.firstVisible.children >= 1 && composerSend.firstVisible.children <= 12);
    const active = await commitCapture(await activeCapture);
    assert.equal(active.state.active, true, "The PNG must correspond to the first visible submitted-text state; actual visibility is separately checked by its pixel comparison");
    await sleep(80);
    await capture("progress");
    await waitFor(renderer, "Boolean(globalThis.__streamComposerProbe.finished)", 4000);
    await capture("settled");
    composerSend.lifecycle = await renderer.evaluate("globalThis.__streamComposerProbe.stop()");
    const lifecycle = composerSend.lifecycle;
    assert.ok(lifecycle.events.some(event => event.type === "input" && event.trusted));
    assert.equal(lifecycle.events.filter(event => event.type === "click" && event.trusted).length, 1);
    assert.equal(lifecycle.final.draft, "");
    assert.equal(lifecycle.final.hidden, true);
    assert.equal(lifecycle.final.children, 0);
    assert.equal(lifecycle.final.state, "idle");
    assert.ok(lifecycle.finished.atMs - lifecycle.firstVisible.atMs <= composerSend.thresholds.maximumVisibleMs,
      "The submitted-text foreground did not finish within its bounded acceptance window");
    const animated = lifecycle.samples.filter(sample => sample.active && sample.animations.some(part =>
      part.animations.some(animation => animation.name === "composer-prompt-vanish" && animation.playState === "running")));
    const states = new Set(animated.map(sample => JSON.stringify(sample.animations.map(part => [part.opacity, part.transform]))));
    assert.ok(states.size >= composerSend.thresholds.minimumAnimatedSamples,
      "The submitted-text foreground did not expose distinct real CSS animation states");
    const first = images[0], last = images.at(-1);
    const { default: sharp } = await import("sharp");
    const imageMetadata = await Promise.all(images.map(image => sharp(image.buffer).metadata()));
    for (let index = 0; index < images.length; index++) {
      assert.equal(imageMetadata[index].width, captureClip.width, `Submitted-text PNG width changed: ${images[index].entry.file}`);
      assert.equal(imageMetadata[index].height, captureClip.height, `Submitted-text PNG height changed: ${images[index].entry.file}`);
      assert.deepEqual(images[index].entry.clip, captureClip, "Submitted-text PNG clips must remain identical");
    }
    const metadata = imageMetadata[0];
    const crop = { left: 0, top: 0, width: metadata.width, height: metadata.height };
    assert.ok(crop.width > 0 && crop.height > 0, "The foreground PNG needs a visible text crop");
    assert.ok(["left", "top", "right", "bottom"].every(key =>
      Math.abs(first.entry.state.field[key] - last.entry.state.field[key]) <= 1),
    "The composer moved during its submitted-text pixel comparison");
    const before = await sharp(first.buffer).extract(crop).removeAlpha().raw().toBuffer();
    const after = await sharp(last.buffer).extract(crop).removeAlpha().raw().toBuffer();
    assert.equal(before.length, after.length);
    let changedPixels = 0;
    for (let index = 0; index < before.length; index += 3)
      if (Math.max(...[0, 1, 2].map(channel => Math.abs(before[index + channel] - after[index + channel]))) >= composerSend.thresholds.channelDelta)
        changedPixels++;
    composerSend.pixels = { crop, viewportClip: captureClip, changedPixels, comparedPixels: crop.width * crop.height,
      channelDelta: composerSend.thresholds.channelDelta,
      boundary: "Real PNG RGB differences directly captured inside the same fixed submitted-text glyph bounds; clip coordinates are viewport-relative, comparison coordinates image-local. Outside chat content, spinner and send controls are excluded. No product content or pixel threshold is reduced." };
    assert.ok(changedPixels >= composerSend.thresholds.changedPixels,
      "The visible submitted-text foreground did not change actual PNG pixels before settling");
    await owned();
    await waitFor(renderer, `window.mingshen.getSessionRunState(${quote(sessionId)}).then(state=>Boolean(state?.runId))`);
    const run = await renderer.evaluate(`window.mingshen.getSessionRunState(${quote(sessionId)})`);
    assert.equal(run.sessionId, sessionId);
    composerSend.run = { sessionId: run.sessionId, runId: run.runId, status: run.status };
    passes.push("Trusted composer input and one real send click started the isolated run; the accepted draft cleared, a bounded decorative foreground changed actual PNG pixels, and its children were removed before performance warmup.");
    return run;
  } catch (error) {
    observationFailure = error;
    throw error;
  } finally {
    stopping = true;
    const cleanupFailures = [];
    if (rendererVerified) {
      try {
        await owned();
        composerSend.lifecycle ??= await renderer.evaluate("globalThis.__streamComposerProbe?.stop()??null");
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
    let settleTimer;
    try {
      const settled = await Promise.race([
        Promise.allSettled([visible, activeCapture]),
        new Promise((_, reject) => {
          settleTimer = setTimeout(() => {
            const error = new Error('Composer observation tasks did not settle within 15000ms after stop');
            reject(error);
          }, 15000);
        }),
      ]);
      const captureResult = settled[1];
      if (captureResult.status === "rejected" && activeCaptureStarted && captureResult.reason !== observationFailure)
        cleanupFailures.push(captureResult.reason);
      const visibleResult = settled[0];
      if (visibleResult.status === "rejected" && !observationFailure) cleanupFailures.push(visibleResult.reason);
    } catch (error) {
      cleanupFailures.push(error);
    } finally {
      clearTimeout(settleTimer);
    }
    if (rendererVerified) {
      try { await owned(); await renderer.send("Emulation.setEmulatedMedia", { features: [] }); }
      catch (error) { cleanupFailures.push(error); }
    }
    if (cleanupFailures.length) {
      composerSend.observerCleanupError = cleanupFailures.map(error => String(error.stack || error)).join("\n\n");
      const errors = observationFailure ? [observationFailure, ...cleanupFailures] : cleanupFailures;
      throw new AggregateError(errors, errors.map(error => String(error.stack || error)).join("\n\n"));
    }
  }
}

async function openSession() {
  const row = `[data-session-id="${sessionId}"] .session-row`;
  const workspaceKey = workspace.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const group = `[...document.querySelectorAll('.session-group[data-workspace-key]')]
    .find(element=>element.dataset.workspaceKey===${quote(workspaceKey)})`;
  const deadline = Date.now() + 45_000;
  const waitForOpen = (expression) => waitFor(renderer, expression, Math.max(0, deadline - Date.now()));
  const captureState = (phase) => renderer.evaluate(`(()=>{
    const sidebar=document.querySelector('.session-sidebar'),target=${group};
    const selected=document.querySelector('.session-row--selected')?.closest('[data-session-id]');
    const project=document.querySelector('[data-testid="project-select"]');
    return {phase:${quote(phase)},targetWorkspaceKey:${quote(workspaceKey)},targetSessionId:${quote(sessionId)},
      targetGroupPresent:Boolean(target),targetRowPresent:Boolean(document.querySelector(${quote(row)})),
      selectedSessionId:selected?.dataset.sessionId??null,selectedProject:project?.value??null,
      projectOptions:[...(project?.options??[])].slice(0,20).map(option=>({value:option.value,selected:option.selected})),
      sidebar:{present:Boolean(sidebar),visible:Boolean(sidebar?.getClientRects().length),
        hiddenAncestor:Boolean(sidebar?.closest('[hidden]')),search:sidebar?.querySelector('input')?.value??null},
      alerts:[...(sidebar?.querySelectorAll('[role="alert"]')??[])].map(element=>element.textContent.slice(0,1000)),
      empty:[...(sidebar?.querySelectorAll('.session-list__empty')??[])].map(element=>element.textContent.slice(0,300)),
      groups:[...document.querySelectorAll('.session-group')].slice(0,20).map(element=>({
        key:element.dataset.sessionGroupKey,workspaceKey:element.dataset.workspaceKey,
        active:element.classList.contains('session-group--active'),
        expanded:element.querySelector('.session-group__header')?.getAttribute('aria-expanded'),
        rows:[...element.querySelectorAll('[data-session-id]')].slice(0,100).map(row=>row.dataset.sessionId),
        more:[...element.querySelectorAll('.session-group__show-all')].map(button=>({
          expanded:button.getAttribute('aria-expanded'),disabled:button.disabled,text:button.textContent.slice(0,300)}))}))};
  })()`);
  const clickOpenControl = async (expression) => {
    await waitForOpen(`(()=>{const element=${expression};return !element||Boolean(element.getClientRects().length&&!element.disabled)})()`);
    await renderer.evaluate(`(()=>{(${expression})?.scrollIntoView({block:'nearest',inline:'nearest'});return true})()`);
    await waitAnimationFrames(renderer, 'stream typing input');
    const point = await renderer.evaluate(`(()=>{const element=${expression};if(!element)return null;
      const rect=element.getBoundingClientRect(),x=rect.left+rect.width/2,y=rect.top+rect.height/2;
      const hit=document.elementFromPoint(x,y);return {x,y,reachable:Boolean(hit&&(hit===element||element.contains(hit)))};})()`);
    if (!point) return;
    assert.ok(point.reachable, `Session control cannot be clicked: ${expression}`);
    for (const [type, buttons] of [["mouseMoved", 0], ["mousePressed", 1], ["mouseReleased", 0]]) {
      assert.ok(Date.now() < deadline, "Session row discovery exceeded its original 45000ms budget");
      await renderer.send("Input.dispatchMouseEvent", { type, x: point.x, y: point.y,
        button: type === "mouseMoved" ? "none" : "left", buttons, clickCount: 1 });
    }
  };
  openSessionDiagnostics = { rowDiscoveryBudgetMs: 45_000, step: "target-group", initial: null, failure: null, selected: null };
  try {
    openSessionDiagnostics.initial = await captureState("before-target-expansion");
    await waitForOpen(`Boolean((${group})?.querySelector('.session-group__header'))`);
    while (Date.now() < deadline) {
      const state = await renderer.evaluate(`(()=>{const target=${group};return {
        row:Boolean(document.querySelector(${quote(row)})),
        expanded:target?.querySelector('.session-group__header')?.getAttribute('aria-expanded')==='true',
        more:Boolean(target?.querySelector('.session-group__show-all[aria-expanded="false"]'))};})()`);
      if (state.row) break;
      if (!state.expanded) {
        openSessionDiagnostics.step = "target-group-expansion";
        await clickOpenControl(`(${group})?.querySelector('.session-group__header[aria-expanded="false"]')`);
        await waitForOpen(`(${group})?.querySelector('.session-group__header')?.getAttribute('aria-expanded')==='true'`);
      } else if (state.more) {
        openSessionDiagnostics.step = "target-show-all";
        await clickOpenControl(`(${group})?.querySelector('.session-group__show-all[aria-expanded="false"]')`);
        await waitForOpen(`!(${group})?.querySelector('.session-group__show-all[aria-expanded="false"]')`);
      } else {
        openSessionDiagnostics.step = "target-row";
        await sleep(80);
      }
    }
    openSessionDiagnostics.step = "target-row";
    await waitForOpen(`Boolean(document.querySelector(${quote(row)}))`);
    openSessionDiagnostics.step = "target-selection";
    if (!(await renderer.evaluate(`Boolean(document.querySelector(${quote(`${row}.session-row--selected`)}))`)))
      await pointerClick(renderer, `document.querySelector(${quote(row)})`);
    await waitFor(renderer, `Boolean(document.querySelector(${quote(`${row}.session-row--selected`)}))`);
    openSessionDiagnostics.step = "conversation-ready";
    await waitFor(renderer, "Boolean(document.querySelector('.conversation-scroll')&&document.querySelector('.composer textarea'))");
    openSessionDiagnostics.selected = await captureState("target-session-selected");
    openSessionDiagnostics.step = "ready";
  } catch (error) {
    try { openSessionDiagnostics.failure = await captureState("open-session-failure"); }
    catch (diagnosticError) { openSessionDiagnostics.diagnosticError = String(diagnosticError); }
    throw error;
  }
}

async function prepareReadingViewport() {
  assert.ok(rendererVerified, "Reading viewport preparation requires a verified renderer");
  const pointer = await renderer.evaluate(`(()=>{
    const scroll=document.querySelector('.conversation-scroll');
    scroll.scrollTop=Math.max(1,Math.floor((scroll.scrollHeight-scroll.clientHeight)*.45));
    const rect=scroll.getBoundingClientRect();
    return {x:Math.max(1,Math.min(innerWidth-1,rect.left+rect.width/2)),
      y:Math.max(1,Math.min(innerHeight-1,rect.top+rect.height/2))};
  })()`);
  // A real upward wheel records reading intent and explicitly pauses output following.
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...pointer });
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...pointer, deltaX: 0, deltaY: -120 });
  return renderer.evaluate(`new Promise(done=>{
    const started=performance.now(),samples=[];let previous=null,stableSince=started;
    const sample=()=>{
      const scroll=document.querySelector('.conversation-scroll'),parent=scroll.getBoundingClientRect();
      const visible=[...scroll.querySelectorAll('[data-message-id]')].filter(element=>{
        const rect=element.getBoundingClientRect();return rect.bottom>parent.top&&rect.top<parent.bottom;
      }).slice(0,8).map(element=>({id:element.dataset.messageId,top:element.getBoundingClientRect().top}));
      const current={atMs:performance.now()-started,scrollTop:scroll.scrollTop,scrollHeight:scroll.scrollHeight,
        clientHeight:scroll.clientHeight,followingPaused:Boolean(document.querySelector('.chat-scroll-controls__latest')),visible};
      const stable=previous&&current.followingPaused&&visible.length>=2&&
        Math.abs(current.scrollTop-previous.scrollTop)<=1&&Math.abs(current.scrollHeight-previous.scrollHeight)<=1&&
        current.clientHeight===previous.clientHeight&&visible.length===previous.visible.length&&
        visible.every((entry,index)=>entry.id===previous.visible[index].id&&Math.abs(entry.top-previous.visible[index].top)<=1);
      if(!stable)stableSince=performance.now();
      samples.push(current);if(samples.length>150)samples.shift();previous=current;
      const stableForMs=performance.now()-stableSince;
      if(stable&&stableForMs>=700)return done({settled:true,stableForMs,samples});
      if(performance.now()-started>=15000)return done({settled:false,stableForMs,samples});
      setTimeout(sample,100);
    };sample();
  })`);
}

async function installObservers() {
  assert.ok(rendererVerified, "Observers require a verified renderer");
  return renderer.evaluate(`(()=>{
    const scroll=document.querySelector('.conversation-scroll');
    const visible=[...scroll.querySelectorAll('[data-message-id]')].filter(element=>{
      const rect=element.getBoundingClientRect(),parent=scroll.getBoundingClientRect();
      return rect.bottom>parent.top&&rect.top<parent.bottom;
    }).slice(0,8);
    if(visible.length<2)throw new Error('Fewer than two visible historical nodes');
    const selectors={sidebar:'.sidebar-host',topbar:'.app-topbar',git:'.workspace-panel .side-panel'};
    const visibility=element=>{
      const rect=element.getBoundingClientRect(),style=getComputedStyle(element);
      return {mounted:element.isConnected,visible:!element.closest('[hidden]')&&style.display!=='none'&&
        style.visibility==='visible'&&Number(style.opacity)>0&&rect.width>0&&rect.height>0&&
        rect.bottom>0&&rect.right>0&&rect.top<innerHeight&&rect.left<innerWidth,
        rect:{left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom,width:rect.width,height:rect.height}};
    };
    const state=globalThis.__streamIsolation={started:performance.now(),events:0,inputs:[],longTasks:[],frames:[],frameSamples:[],marks:{},active:true,
      historical:visible.map(element=>({id:element.dataset.messageId,element,text:element.textContent,mutations:0,
        firstDetachedAtMs:null,firstDetachedPhase:null})),historySnapshots:[],historyDetachments:[],scrollEvents:[],surfaces:{}};
    const backdrop=globalThis.__streamBackdropObservation;
    if(!backdrop)throw new Error('Persistent shell background observation was not installed');
    state.backdropGuard=backdrop.data;
    state.recordBackdrop=phase=>backdrop.sample(phase);
    state.recordBackdrop('installed');
    state.readViewport=()=>{
      const parent=scroll.getBoundingClientRect(),active=document.activeElement;
      return {atMs:performance.now()-state.started,scrollTop:scroll.scrollTop,scrollHeight:scroll.scrollHeight,clientHeight:scroll.clientHeight,
        followingPaused:Boolean(document.querySelector('.chat-scroll-controls__latest')),
        visibleIds:[...scroll.querySelectorAll('[data-message-id]')].filter(element=>{
          const rect=element.getBoundingClientRect();return rect.bottom>parent.top&&rect.top<parent.bottom;
        }).map(element=>element.dataset.messageId),
        mountedIds:[...scroll.querySelectorAll('[data-message-id]')].map(element=>element.dataset.messageId),
        activeElement:active?{tag:active.tagName.toLowerCase(),className:typeof active.className==='string'?active.className:'',
          messageId:active.closest('[data-message-id]')?.getAttribute('data-message-id')??null}:null};
    };
    // Diagnostics forward native operations unchanged and never pin or reposition history.
    const diagnostic=state.scrollDiagnostics={enabled:${scrollDiagnosticsEnabled},scope:'verified isolated renderer conversation scroller only',
      boundary:'Native browser anchoring/focus/scrollIntoView need not call these JavaScript wrappers; observed row deltas are not virtualizer internal cache deltas; isTrusted does not distinguish CDP from physical input.',
      limits:{writes:500,layout:500,inputs:250,errors:20},writes:[],layout:[],inputs:[],errors:[],
      truncated:{writes:0,layout:0,inputs:0,errors:0},installedWriters:[]};
    state.stopScrollDiagnostics=()=>{};
    if(diagnostic.enabled){
    const diagnosticTime=()=>({atMs:performance.now()-state.started,phase:state.currentPhase??'installed'});
    const targetLabel=element=>({tag:element.tagName.toLowerCase(),
      className:typeof element.className==='string'?element.className:'',
      messageId:element.closest('[data-message-id]')?.getAttribute('data-message-id')??null});
    const appendDiagnostic=(name,value)=>{if(diagnostic[name].length<diagnostic.limits[name])diagnostic[name].push(value);
      else diagnostic.truncated[name]++};
    const diagnosticError=error=>appendDiagnostic('errors',{...diagnosticTime(),message:String(error).slice(0,500)});
    const scalar=value=>typeof value==='number'||typeof value==='string'||typeof value==='boolean'||value===null?value:typeof value;
    const ownData=(object,key)=>{const descriptor=object&&typeof object==='object'?Object.getOwnPropertyDescriptor(object,key):null;
      return descriptor&&'value' in descriptor?scalar(descriptor.value):null};
    const writerRecord=(kind,target,args,beforeTop,error)=>{if(target!==scroll)return;try{
      appendDiagnostic('writes',{...diagnosticTime(),kind,target:targetLabel(target),beforeTop,afterTop:scroll.scrollTop,
        scrollHeight:scroll.scrollHeight,clientHeight:scroll.clientHeight,
        followingPaused:Boolean(document.querySelector('.chat-scroll-controls__latest')),
        requested:kind==='scrollTop'?{top:scalar(args[0])}:typeof args[0]==='object'&&args[0]!==null
          ?{form:'options',top:ownData(args[0],'top'),left:ownData(args[0],'left'),behavior:ownData(args[0],'behavior')}
          :{form:'coordinates',left:scalar(args[0]),top:scalar(args[1])},
        error:error?String(error).slice(0,500):null,stack:new Error('scroll writer').stack?.split(String.fromCharCode(10)).slice(0,14).join(String.fromCharCode(10))??null});
    }catch(recordError){diagnosticError(recordError)}};
    const restorers=[];
    for(const name of ['scrollTop','scrollTo','scrollBy']){
      let owner=Element.prototype;while(owner&&!Object.prototype.hasOwnProperty.call(owner,name))owner=Object.getPrototypeOf(owner);
      const original=owner&&Object.getOwnPropertyDescriptor(owner,name);
      if(!original||!original.configurable)throw new Error('Cannot transparently diagnose Element.'+name);
      if(name==='scrollTop'){
        if(typeof original.get!=='function'||typeof original.set!=='function')throw new Error('Unexpected scrollTop descriptor');
        const replacement=function(value){const beforeTop=this===scroll?Reflect.apply(original.get,this,[]):null;
          let result,error;try{result=Reflect.apply(original.set,this,[value])}catch(cause){error=cause;throw cause}
          finally{writerRecord(name,this,[value],beforeTop,error)}return result};
        Object.defineProperty(owner,name,{...original,set:replacement});
        restorers.push(()=>{if(Object.getOwnPropertyDescriptor(owner,name)?.set===replacement)Object.defineProperty(owner,name,original)});
      }else{
        if(typeof original.value!=='function')throw new Error('Unexpected '+name+' descriptor');
        const replacement=function(...args){const beforeTop=this===scroll?scroll.scrollTop:null;
          let result,error;try{result=Reflect.apply(original.value,this,args)}catch(cause){error=cause;throw cause}
          finally{writerRecord(name,this,args,beforeTop,error)}return result};
        Object.defineProperty(owner,name,{...original,value:replacement});
        restorers.push(()=>{if(Object.getOwnPropertyDescriptor(owner,name)?.value===replacement)Object.defineProperty(owner,name,original)});
      }
      diagnostic.installedWriters.push('Element.'+name);
    }
    const list=scroll.querySelector('[data-virtual-conversation-index]')?.parentElement;
    if(!list)throw new Error('Virtual conversation list is missing for diagnostics');
    diagnostic.nativeScrolling={scrollOverflowAnchor:getComputedStyle(scroll).overflowAnchor,
      scrollBehavior:getComputedStyle(scroll).scrollBehavior,listOverflowAnchor:getComputedStyle(list).overflowAnchor};
    const rowSizes=new Map(),observedRows=new Set();
    const rowGeometry=row=>{const rect=row.getBoundingClientRect(),key=row.getAttribute('data-virtual-conversation-key');
      return {key,index:row.getAttribute('data-virtual-conversation-index'),
        messageIds:[...row.querySelectorAll('[data-message-id]')].map(element=>element.dataset.messageId),
        top:rect.top,height:rect.height,offsetHeight:row.offsetHeight,transform:row.style.transform}};
    const listGeometry=()=>({scrollTop:scroll.scrollTop,scrollHeight:scroll.scrollHeight,clientHeight:scroll.clientHeight,
      followingPaused:Boolean(document.querySelector('.chat-scroll-controls__latest')),height:list.getBoundingClientRect().height,
      inlineHeight:list.style.height,scrollMargin:list.getBoundingClientRect().top-scroll.getBoundingClientRect().top+scroll.scrollTop});
    const rowResize=new ResizeObserver(entries=>{try{const rows=[];for(const entry of entries){
        if(entry.target===list)continue;const current=rowGeometry(entry.target),previous=rowSizes.get(current.key);
        const borderBox=entry.borderBoxSize?.[0]?.blockSize??entry.target.offsetHeight;
        rowSizes.set(current.key,{height:current.height,borderBox});
        if(!previous||Math.abs(current.height-previous.height)>.01||Math.abs(borderBox-previous.borderBox)>.01)
          rows.push({...current,borderBox,previousHeight:previous?.height??null,previousBorderBox:previous?.borderBox??null,
            heightDelta:previous?current.height-previous.height:null,borderBoxDelta:previous?borderBox-previous.borderBox:null});
      }appendDiagnostic('layout',{...diagnosticTime(),kind:'resize',list:listGeometry(),rows});
    }catch(error){diagnosticError(error)}});
    const syncRows=()=>{const current=new Set(list.querySelectorAll(':scope > [data-virtual-conversation-index]'));
      for(const row of observedRows)if(!current.has(row)){rowResize.unobserve(row);observedRows.delete(row)}
      for(const row of current)if(!observedRows.has(row)){observedRows.add(row);rowResize.observe(row)}};
    rowResize.observe(list);syncRows();
    const layoutMutation=new MutationObserver(records=>{try{
      if(records.some(record=>record.type==='childList'&&record.target===list))syncRows();
      const relevant=records.filter(record=>record.target===list||record.target.parentElement===list);
      if(relevant.length)appendDiagnostic('layout',{...diagnosticTime(),kind:'mutation',list:listGeometry(),
        changes:relevant.slice(0,40).map(record=>({type:record.type,target:record.target===list?'list':'row',
          attribute:record.attributeName??null,oldValue:record.oldValue,addedNodes:record.addedNodes.length,removedNodes:record.removedNodes.length,
          row:record.target===list?null:rowGeometry(record.target)})),omittedChanges:Math.max(0,relevant.length-40)});
    }catch(error){diagnosticError(error)}});
    layoutMutation.observe(list,{subtree:true,childList:true,attributes:true,attributeFilter:['style'],attributeOldValue:true});
    const diagnosticInput=event=>{try{appendDiagnostic('inputs',{...diagnosticTime(),type:event.type,isTrusted:event.isTrusted,
      target:event.target instanceof Element?targetLabel(event.target):null,scrollTop:scroll.scrollTop,
      deltaX:event.type==='wheel'?event.deltaX:null,deltaY:event.type==='wheel'?event.deltaY:null,
      key:event.type==='keydown'?(event.key.length===1?'[character]':event.key):null,
      pointerType:event.pointerType??null,button:event.button??null,clientX:event.clientX??null,clientY:event.clientY??null});
    }catch(error){diagnosticError(error)}};
    const diagnosticInputs=['wheel','keydown','pointerdown','pointerup','focusin'];
    for(const name of diagnosticInputs)document.addEventListener(name,diagnosticInput,{capture:true,passive:true});
    let diagnosticsStopped=false;state.stopScrollDiagnostics=()=>{if(diagnosticsStopped)return;diagnosticsStopped=true;
      rowResize.disconnect();layoutMutation.disconnect();
      for(const name of diagnosticInputs)document.removeEventListener(name,diagnosticInput,true);
      for(const restore of restorers.reverse())restore()};
    appendDiagnostic('layout',{...diagnosticTime(),kind:'installed',list:listGeometry(),rows:[...observedRows].map(rowGeometry)});
    }
    state.readHistory=()=>state.historical.map(entry=>({id:entry.id,connected:entry.element.isConnected,
      sameNode:document.querySelector('[data-message-id="'+entry.id+'"]')===entry.element,
      currentIdMounted:Boolean(document.querySelector('[data-message-id="'+entry.id+'"]')),
      sameText:entry.element.textContent===entry.text,mutations:entry.mutations,
      firstDetachedAtMs:entry.firstDetachedAtMs,firstDetachedPhase:entry.firstDetachedPhase}));
    state.captureHistory=label=>{const snapshot={label,viewport:state.readViewport(),history:state.readHistory()};
      state.historySnapshots.push(snapshot);return snapshot};
    state.recordHistoryDetachments=records=>{
      const removed=[...records].flatMap(record=>[...record.removedNodes]);
      const detached=state.historical.filter(entry=>entry.firstDetachedAtMs===null&&
        (!entry.element.isConnected||removed.some(node=>node===entry.element||node.contains(entry.element))));
      if(!detached.length)return;
      const atMs=performance.now()-state.started;
      for(const entry of detached){entry.firstDetachedAtMs=atMs;entry.firstDetachedPhase=state.currentPhase??'installed'}
      state.historyDetachments.push({atMs,phase:state.currentPhase??'installed',ids:detached.map(entry=>entry.id),
        viewport:state.readViewport(),history:state.readHistory()});
    };
    state.historyLifecycleObserver=new MutationObserver(state.recordHistoryDetachments);
    state.historyLifecycleObserver.observe(document.documentElement,{subtree:true,childList:true});
    state.scrollListener=()=>{if(state.scrollEvents.length<500)state.scrollEvents.push(state.readViewport())};
    scroll.addEventListener('scroll',state.scrollListener,{passive:true});
    state.historyObservers=state.historical.map(entry=>{
      const observer=new MutationObserver(records=>{entry.mutations+=records.length});
      observer.observe(entry.element,{subtree:true,childList:true,attributes:true,characterData:true});return observer;
    });
    for(const [name,selector] of Object.entries(selectors)){
      const matches=[...document.querySelectorAll(selector)],element=matches[0];
      if(matches.length!==1||!visibility(element).visible)throw new Error('Expected one mounted, visible '+name);
      const data=state.surfaces[name]={selector,element,matchCount:matches.length,records:0,batches:0,
        childList:0,attributes:0,characterData:0,timerRecords:0,nonTimerRecords:0,raw:[],rawTruncated:0};
      data.observer=new MutationObserver(records=>{data.batches++;data.records+=records.length;
        for(const record of records){
          data[record.type]++;
          const target=record.target.nodeType===Node.ELEMENT_NODE?record.target:record.target.parentElement;
          const elapsed=target?.closest('.session-row__elapsed');
          const timer=name==='sidebar'&&Boolean(elapsed)&&(record.type==='characterData'||record.type==='childList');
          timer?data.timerRecords++:data.nonTimerRecords++;
          const sample={atMs:performance.now()-state.started,type:record.type,timerElapsed:timer,
            target:target?target.tagName.toLowerCase()+(target.classList.length?'.'+[...target.classList].join('.'):''):'detached',
            attribute:record.attributeName??null,addedNodes:record.addedNodes.length,removedNodes:record.removedNodes.length};
          if(data.raw.length<5000)data.raw.push(sample);else data.rawTruncated++;
        }});
      data.observer.observe(element,{subtree:true,childList:true,attributes:true,characterData:true});
    }
    if(PerformanceObserver.supportedEntryTypes.includes('longtask')){
      state.longTaskObserver=new PerformanceObserver(list=>{for(const entry of list.getEntries())
        if(entry.duration>=${thresholds.longTaskMinimumMs})state.longTasks.push({startMs:entry.startTime-state.started,durationMs:entry.duration})});
      state.longTaskObserver.observe({type:'longtask'});
    }
    const field=document.querySelector('.composer textarea');
    state.field=field;state.inputListener=()=>{const start=performance.now();
      requestAnimationFrame(()=>requestAnimationFrame(()=>state.inputs.push(performance.now()-start)))};
    field.addEventListener('input',state.inputListener);
    let previous=performance.now();const frame=now=>{if(!state.active)return;state.recordBackdrop('frame');state.frames.push(now-previous);
      state.frameSamples.push({atMs:now-state.started,intervalMs:now-previous});
      previous=now;requestAnimationFrame(frame)};requestAnimationFrame(frame);
    state.mark=label=>{state.currentPhase=label;state.marks[label]=performance.now()-state.started;
      if(${timelineTrace.enabled})performance.mark('mingshen-stream-'+label);
      backdrop.checkpoint(label);
      state.captureHistory(label);return state.marks[label]};
    state.unsubscribe=window.mingshen.onRuntimeEvent(event=>{
      if(event.type==='assistant_delta'&&event.sessionId===${quote(sessionId)}&&event.runId===${quote(runId)})state.events++;
    });
    state.snapshot=()=>Object.fromEntries(Object.entries(state.surfaces).map(([name,value])=>[name,{
      records:value.records,batches:value.batches,childList:value.childList,attributes:value.attributes,
      characterData:value.characterData,timerRecords:value.timerRecords,nonTimerRecords:value.nonTimerRecords,
      matchCount:document.querySelectorAll(value.selector).length,sameRoot:document.querySelector(value.selector)===value.element,
      ...visibility(value.element)}]));
    state.captureHistory('installed');
    return {visibleHistoricalNodes:visible.length,longTaskSupported:Boolean(state.longTaskObserver),history:state.historySnapshots[0],
      documentVisibility:document.visibilityState,viewport:{width:innerWidth,height:innerHeight},surfaces:state.snapshot(),
      scrollDiagnosticsEnabled:diagnostic.enabled,scrollDiagnosticWriters:diagnostic.installedWriters,
      backdropGuard:state.backdropGuard};
  })()`);
}

async function typeSamples() {
  await renderer.evaluate("document.querySelector('.composer textarea').focus({preventScroll:true});true");
  for (let index = 0; index < inputSamples; index++) {
    await renderer.send("Input.insertText", { text: String.fromCharCode(97 + index) });
    await renderer.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
    await sleep(35);
  }
}

function diffSurfaces(before, after) {
  return Object.fromEntries(Object.keys(before).map((name) => [name, {
    records: after[name].records - before[name].records,
    batches: after[name].batches - before[name].batches,
    childList: after[name].childList - before[name].childList,
    attributes: after[name].attributes - before[name].attributes,
    characterData: after[name].characterData - before[name].characterData,
    timerRecords: after[name].timerRecords - before[name].timerRecords,
    nonTimerRecords: after[name].nonTimerRecords - before[name].nonTimerRecords,
    matchCount: after[name].matchCount, mounted: after[name].mounted, visible: after[name].visible,
    sameRoot: after[name].sameRoot,
  }]));
}

try {
  await Promise.all([mkdir(workspace, { recursive: true }), mkdir(evidence, { recursive: true })]);
  preflight = {
    recordedAt: new Date().toISOString(), localRecordedAt: new Date().toString(), version, machine, thresholds, cpuThrottleRate,
    scrollDiagnostics: { enabled: scrollDiagnosticsEnabled, optIn: "MSH_STREAM_SCROLL_DIAGNOSTICS=1" },
    typingProfile: { ...typingProfile, optIn: "MSH_STREAM_PROFILE=1" },
    timelineTrace: { ...timelineTrace, optIn: "MSH_STREAM_TRACE=1" },
    scriptSha256: createHash("sha256").update(await readFile(new URL(import.meta.url))).digest("hex"),
    fixture: { historyMessages: historyCount, warmupChunks, observedChunks, typingChunks, chunkIntervalMs, inputSamples },
    sustainedBlockingDefinition: `${thresholds.sustainedBusyWindowCount} consecutive ${thresholds.busyWindowMs}ms windows each containing at least ${thresholds.busyWindowBlockedMs}ms of renderer long tasks >=${thresholds.longTaskMinimumMs}ms fail, in addition to the existing latency/frame/max-long-task limits.`,
    timerException: "Only sidebar childList/characterData changes inside .session-row__elapsed are exempt; raw totals and exact exception counts remain recorded. All other token-only sidebar/topbar/Git mutations must be zero.",
    coverage: "One simultaneous 1920x1080 sample must prove exactly one mounted, visible sidebar, topbar and Git panel; missing/hidden roots fail rather than count as zero.",
    reactBoundary: "DOM mutation and retained-node samples are not React render/reconciliation counts. Markdown LRU hits are only parser-cache hits, not React memo reuse.",
    percentileDefinition: "Nearest-rank percentile: sorted[ceil(sampleCount * p) - 1].",
    hardwareBoundary: cpuThrottleRate === 1
      ? "Actual current host without CPU throttling; no claim about physical low-end hardware."
      : "Actual current host with CDP 4x renderer CPU throttling as a simulated constraint, not a physical low-end machine; all original thresholds remain unchanged.",
  };
  await writeFile(join(evidence, "preflight.json"), JSON.stringify(preflight, null, 2));
  await writeFile(join(workspace, "synthetic.txt"), "Isolated streaming performance fixture.\n");
  execFileSync("git", ["-c", "init.defaultBranch=main", "init", "--quiet", workspace], {
    cwd: temporary, windowsHide: true, stdio: "pipe",
  });
  await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  const localOrigin = `http://127.0.0.1:${server.address().port}`;
  const env = await isolatedEnvironment(temporary);
  for (const key of Object.keys(env))
    if (["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "NODE_USE_ENV_PROXY"].includes(key.toUpperCase())) delete env[key];
  Object.assign(env, { HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1",
    ALL_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1,localhost", NODE_USE_ENV_PROXY: "1" });
  const mainPort = await freePort();
  let rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  launchedExecutable = experimentalExecutable();
  child = spawn(launchedExecutable, [
    `--inspect-brk=${mainPort}`, ".", `--remote-debugging-port=${rendererPort}`,
    "--force-device-scale-factor=1",
    `--mingshen-user-data=${profile}`,
    `--user-data-dir=${profile}`,
    "--disable-background-networking", "--disable-sync",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
    "--proxy-server=http://127.0.0.1:1", "--proxy-bypass-list=127.0.0.1;localhost",
  ], { cwd: resolve("apps/desktop"), env, windowsHide: true, stdio: "ignore" });
  childExit = new Promise((done) => {
    child.once("error", (error) => done({ error: String(error) }));
    child.once("exit", (code, signal) => done({ code, signal }));
  });
  stage = "main process ownership";
  main = await connectOwnedMain(mainPort);
  const paused = main.waitEvent("Debugger.paused");
  void paused.catch(() => {});
  await main.send("Debugger.enable");
  await main.send("Runtime.runIfWaitingForDebugger");
  pausedFrameId = (await paused).callFrames[0].callFrameId;
  mainPaused = true;
  const startup = await main.send("Debugger.evaluateOnCallFrame", {
    callFrameId: pausedFrameId, returnByValue: true, expression: processIdentityExpression,
  });
  assert.ok(!startup.exceptionDetails, "Could not read the paused startup identity");
  startupIdentity = startup.result.value;
  assertStartupIdentity(startupIdentity, launchedExecutable, "paused-loader");
  startupVerified = true;
  stage = "paused startup network isolation";
  const guard = await main.send("Debugger.evaluateOnCallFrame", {
    callFrameId: pausedFrameId, returnByValue: true, expression: `(()=>{
      if(process.pid!==${child.pid})throw new Error('Startup inspector ownership changed');
      const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${requireBase})('electron');
      const origin=${quote(localOrigin)};
      const urlOf=value=>new URL(value instanceof Request?value.url:String(value));
      const allowed=value=>{try{return urlOf(value).origin===origin}catch{return false}};
      globalThis.__streamOriginalFetch=fetch;globalThis.__streamBlockedFetches=0;
      globalThis.fetch=(input,options)=>{
        if(allowed(input))return globalThis.__streamOriginalFetch(input,options);
        const url=urlOf(input);
        if(url.href==='https://api.github.com/repos/SkyH1aa/MingshenHarness/releases/latest'&&
          (options?.method??(input instanceof Request?input.method:'GET')).toUpperCase()==='GET'){
          const version=${quote(version)},name='MingshenHarness-'+version+'-x64.zip';
          return Promise.resolve(Response.json({tag_name:'v'+version,draft:false,prerelease:false,
            published_at:'2026-12-10T00:00:00.000Z',body:'Isolated update metadata; no download.',
            assets:[{name,size:1024,state:'uploaded',digest:'sha256:'+'a'.repeat(64),
              browser_download_url:'https://github.com/SkyH1aa/MingshenHarness/releases/download/v'+version+'/'+name}]}));
        }
        if(url.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));
        globalThis.__streamBlockedFetches++;return Promise.reject(new Error('Fixture blocked non-loopback fetch'));
      };
      const net=builtin('net'),connect=net.Socket.prototype.connect;
      net.Socket.prototype.connect=function(...input){
        const args=Array.isArray(input[0])?input[0]:input,raw=args[0];
        const options=typeof raw==='object'&&raw!==null?raw:{port:raw,host:args[1]};
        if(String(options.host||options.hostname)!=='127.0.0.1'||Number(options.port)!==${server.address().port})
          throw new Error('Fixture blocked non-loopback socket');
        return connect.apply(this,input);
      };
      const deny=()=>{throw new Error('Fixture blocked non-loopback network')};
      builtin('tls').connect=deny;
      for(const name of ['dns','dns/promises']){const value=builtin(name);for(const key of Object.keys(value))
        if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny}
      builtin('module').syncBuiltinESMExports();
      electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
        {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(details,callback)=>callback({cancel:!allowed(details.url)})));
      return true;
    })()`,
  });
  assert.ok(!guard.exceptionDetails && guard.result.value, "Could not install the verified startup network guard");
  networkGuardInstalled = true;
  await main.enableOwnedWorkers();
  await main.send("Debugger.resume");
  mainPaused = false;
  pausedFrameId = null;
  await main.send("Debugger.disable");
  stage = "renderer ownership";
  await assertOwnedListener(rendererPort, true);
  identity = await verifyMainIdentity(launchedExecutable);
  mainVerified = true;
  renderer = await connect(rendererPort, "renderer", runtimeErrors);
  await assertOwnedListener(rendererPort);
  await bindRendererNonce();
  await renderer.send("Runtime.enable");
  await renderer.send("Inspector.enable");
  await renderer.send("Page.enable");
  await presentation.apply();
  await renderer.send("Page.bringToFront");
  await renderer.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await renderer.send("Emulation.setCPUThrottlingRate", { rate: cpuThrottleRate });
  await waitFor(renderer, "Boolean(window.mingshen?.getAppInfo)");
  identity.version = await renderer.evaluate("window.mingshen.getAppInfo().then(info=>info.version)");
  assert.equal(identity.version, version);
  stage = "first-run agreement";
  await waitFor(renderer, 'Boolean(document.querySelector(".policy-consents"))');
  nativeViewport.agreement = {
    native: await main.evaluate(`(()=>{const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
      const windows=electron.BrowserWindow.getAllWindows().filter(window=>!window.isDestroyed()&&
        window.webContents.getURL().split('?')[0].split('#')[0].endsWith('/renderer/index.html'));
      if(windows.length!==1)throw new Error('Expected one owned agreement window');
      const window=windows[0];return{bounds:window.getBounds(),contentBounds:window.getContentBounds()};})()`),
    page: await renderer.evaluate(`(()=>{const rect=document.querySelector('.policy-dialog').getBoundingClientRect();
      return{width:innerWidth,height:innerHeight,devicePixelRatio,dialog:{left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom}};})()`),
  };
  const agreement = nativeViewport.agreement;
  assert.equal(agreement.page.width, agreement.native.contentBounds.width);
  assert.equal(agreement.page.height, agreement.native.contentBounds.height);
  assert.equal(agreement.page.devicePixelRatio, 1);
  assert.ok(agreement.page.dialog.left >= 0 && agreement.page.dialog.top >= 0 &&
    agreement.page.dialog.right <= agreement.page.width && agreement.page.dialog.bottom <= agreement.page.height,
  'The first-run agreement must fit the native viewport before benchmark sizing');
  await acceptPolicies(renderer);
  stage = "native performance viewport";
  await ensureNativeViewport('after-agreement', true);
  graphicsHardware = await main.evaluate(`(async()=>{
    if(process.pid!==${child.pid})throw new Error('Graphics diagnostic process ownership changed');
    const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    let info=null,infoError=null;
    try{info=await app.getGPUInfo('basic')}catch(error){infoError=String(error.message||error)}
    return{hardwareAccelerationEnabled:app.isHardwareAccelerationEnabled(),featureStatus:app.getGPUFeatureStatus(),
      info,infoError,switches:Object.fromEntries(
        ['disable-gpu','disable-gpu-compositing','disable-software-rasterizer','use-angle','use-gl'].map(name=>
          [name,{present:app.commandLine.hasSwitch(name),value:app.commandLine.getSwitchValue(name)}])),
      boundary:'Collected before timing. An unavailable adapter query is recorded as infoError; wall-clock measurements apply to the observed renderer, not to hardware GPU utilization or power.'};
  })()`);
  const session = await renderer.evaluate(`(async()=>{
    const provider=await window.mingshen.createProvider({name:'Stream isolation fixture',
      baseUrl:${quote(`${localOrigin}/v1`)},protocol:'openai_responses',authMode:'bearer',
      apiKey:${quote(secret)},keyLabel:'Fixture',neverReveal:true});
    const model=await window.mingshen.createModel({providerId:provider.id,modelId:'stream-isolation-fixture',
      displayName:'Stream fixture',contextWindow:10000000,maxOutputTokens:8192,inputModalities:['text'],
      toolCalls:false,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    for(const item of await window.mingshen.listMcpServers())if(item.enabled)await window.mingshen.setMcpServerEnabled(item.id,false);
    const session=await window.mingshen.createSession({title:'Synthetic stream history',workspacePath:${quote(workspace)},
      providerId:provider.id,modelId:model.models[0].id,permissionMode:'full_access',executionMode:'host',
      agentMode:'code',reasoningLevel:null});
    await window.mingshen.setProjectMemoryEnabled(session.id,false);
    await window.mingshen.setModelRetrySettings({maxRetries:0});
    const key='@orbit:'+session.workspacePath.replaceAll('/','\\\\').replace(/\\\\+$/,'').toLowerCase();
    const projectKey=${quote(interfaceStyle)}==='orbit'?key:${quote(solidInterfaceStyle)}?'@'+${quote(interfaceStyle)}+':'+key.slice('@orbit:'.length):key.slice('@orbit:'.length);
    await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:${quote(interfaceStyle)},
      defaultLayout:'code',projects:{[projectKey]:{mode:'code',sidebarWidth:228,inspectorWidth:360,sidebarOpen:true,inspectorOpen:true}}});
    localStorage.setItem('mingshen.locale','zh-CN');localStorage.setItem('mingshen.theme',${quote(initialPalette)});return session;
  })()`);
  sessionId = session.id;
  assert.ok(sessionId);
  const database = join(temporary, "profile", "mingshen.db");
  const local = relative(resolve(temporary), resolve(database));
  assert.ok(local && !local.startsWith("..") && !local.startsWith(sep), "Unsafe synthetic database path");
  const seeded = await main.evaluate(`(()=>{
    const db=new(process.getBuiltinModule('node:sqlite').DatabaseSync)(${quote(database)});
    try{
      db.exec('begin immediate');
      const insert=db.prepare('insert into messages(id,session_id,seq,role,parts_json,created_at) values(?,?,?,?,?,?)');
      for(let index=1;index<=${historyCount};index++){
        const role=index%2?'user':'assistant',id='stream-history-'+String(index).padStart(5,'0');
        const text='Synthetic historical message '+index+'. '+'A bounded history sample with a code term and readable content. '.repeat(2);
        insert.run(id,${quote(sessionId)},index,role,JSON.stringify([{type:'text',text}]),'2026-01-01T00:00:00.000Z');
      }
      db.exec('commit');return db.prepare('select count(*) as count from messages where session_id=?').get(${quote(sessionId)}).count;
    }catch(error){try{db.exec('rollback')}catch{}throw error}finally{db.close()}
  })()`);
  assert.equal(seeded, historyCount);
  await renderer.evaluate("globalThis.__streamIsolationBeforeReload=true;true");
  await renderer.send("Page.reload");
  rendererVerified = false;
  await waitFor(renderer, "!globalThis.__streamIsolationBeforeReload&&Boolean(window.mingshen?.getAppInfo)");
  await bindRendererNonce();
  if (solidInterfaceStyle) {
    await waitFor(renderer, `document.documentElement.dataset.interfaceStyle===${quote(interfaceStyle)}&&Boolean(document.querySelector('.app-shell'))`);
    await renderer.evaluate(`globalThis.__streamBackdropObservation=(${installStreamSolidBackgroundObservation.toString()})(${quote(interfaceStyle)},${quote(initialPalette)},${historyCount});true`);
  }
  stage = "session selection";
  buildObservation.before = await captureRendererBuild(renderer, {
    isVerified: () => rendererVerified,
    verify: async () => {
      const current = await main.evaluate(processIdentityExpression);
      assertStartupIdentity(current, launchedExecutable);
      assert.equal(resolve(current.userData).toLowerCase(), profile.toLowerCase());
      assert.equal(await renderer.evaluate('globalThis.__streamIsolationFixtureNonce'), rendererNonce,
        'Renderer ownership changed before build observation');
    },
  });
  await openSession();
  const workspaceVisible = await renderer.evaluate(`(()=>{const panel=document.querySelector('.workspace-panel');
    if(!panel||panel.closest('[hidden]'))return false;const rect=panel.getBoundingClientRect(),style=getComputedStyle(panel);
    return rect.width>0&&rect.height>0&&style.display!=='none'&&style.visibility==='visible'})()`);
  if (!workspaceVisible) await pointerClick(renderer, interfaceStyle === "orbit"
    ? "document.querySelector('[data-orbit-action=files]')"
    : "document.querySelector('.app-topbar button[aria-label=\"\u6253\u5f00\u5de5\u4f5c\u533a\"]')");
  await waitFor(renderer, "Boolean(document.querySelector('.workspace-panel button[data-workspace-tab=git]'))");
  await pointerClick(renderer, "document.querySelector('.workspace-panel button[data-workspace-tab=git]')");
  await waitFor(renderer, "Boolean(document.querySelector('.workspace-panel .side-panel .git-status'))");
  await waitFor(renderer, "Boolean(document.querySelector('.sidebar-host:not([hidden]) .session-sidebar'))");
  await waitFor(renderer, "Boolean(document.querySelector('.workspace-panel[data-workspace-tab=git] button[data-workspace-tab=git][aria-selected=true]'))&&!document.querySelector('.workbench-drawer-scrim')&&!document.documentElement.dataset.v9Transition");
  await sleep(1000);
  stage = "streaming measurement";
  await ensureNativeViewport('before-stream');
  await snapshotMarkdown("beforeStream");
  if (!solidInterfaceStyle) await waitFor(renderer, interfaceStyle === "simple" ? `(()=>{const canvas=document.querySelector('main.chat-view:not(.chat-view--quick) > .workbench-field[data-backdrop="cubes"] > canvas.workbench-field__cubes');
    return Boolean(canvas?.__mingshenCubesMetrics?.().changedFrames>1)})()` : `(()=>{const root=document.querySelector('.app-shell--orbit > .workbench-field[data-backdrop="orbit-scenes"][data-backdrop-scope="shell"]');
    return ['web-threads','ghost-fibers','aero-shards'].includes(root?.dataset.orbitScene)&&
      root.querySelector(':scope > canvas.orbit-scene__canvas')?.dataset.orbitScene===root.dataset.orbitScene})()`);
  const idleBackdrop = await renderer.evaluate(`(()=>{
    ${solidInterfaceStyle ? "" : `globalThis.__streamBackdropObservation=(${installStreamBackgroundObservation.toString()})(${quote(interfaceStyle)},${quote(initialPalette)},${historyCount});`}
    const observation=globalThis.__streamBackdropObservation;
    return{checkpoint:observation.checkpoint('idleStart'),pixels:observation.capturePixels('idleStart')};
  })()`);
  await sleep(650);
  await renderer.evaluate("globalThis.__streamBackdropObservation.capturePixels('idleEnd');globalThis.__streamBackdropObservation.checkpoint('idleEnd')");
  await captureBackgroundAppearance("idle", "persistent-background-idle.png",
    "Synthetic full-workspace visual evidence outside performance timing; not an automatic contrast or occlusion proof.");
  const run = await naturalComposerSend();
  runId = run.runId;
  assert.ok(runId);
  await waitForStream();
  await sendChunks(warmupChunks);
  await waitFor(renderer, `document.querySelector('.message--streaming')?.textContent.includes(${quote(chunkText(warmupChunks).trim())})`);
  await snapshotMarkdown("afterWarmup");
  await renderer.evaluate("globalThis.__streamBackdropObservation.checkpoint('afterWarmup')");
  readingViewportPreparation = await prepareReadingViewport();
  assert.equal(readingViewportPreparation.settled, true, "The paused reading viewport did not become stable before sampling");
  const installed = await installObservers();
  assert.equal(installed.documentVisibility, "visible");
  assert.ok(Object.values(installed.surfaces).every((surface) =>
    surface.matchCount === 1 && surface.sameRoot && surface.mounted && surface.visible), "All target panels must be visible together");
  assert.equal(installed.longTaskSupported, true, "This performance acceptance requires renderer long-task entries");
  await renderer.evaluate("globalThis.__streamIsolation.mark('baselineStart')");
  const baselineStarted = performance.now();
  await sleep(1600);
  const baselineEnded = performance.now();
  await renderer.evaluate("globalThis.__streamIsolation.mark('baselineEnd')");
  const baseline = await renderer.evaluate("globalThis.__streamIsolation.snapshot()");
  await snapshotMarkdown("afterBaseline");
  await ensureNativeViewport('before-token-only');
  await startTimelineTrace();
  await startTypingProfile();
  await renderer.evaluate("globalThis.__streamIsolation.mark('tokenOnlyStart')");
  const streamingStarted = performance.now();
  await sendChunks(observedChunks);
  await waitFor(renderer, `globalThis.__streamIsolation.events>=${observedChunks}`, 30_000);
  await sleep(300);
  const streamingEnded = performance.now();
  await renderer.evaluate("globalThis.__streamIsolation.mark('tokenOnlyEnd')");
  const streaming = await renderer.evaluate("globalThis.__streamIsolation.snapshot()");
  await snapshotMarkdown("afterTokenOnly");
  await ensureNativeViewport('before-typing');
  await renderer.evaluate("globalThis.__streamIsolation.mark('typingStart')");
  await Promise.all([sendChunks(typingChunks), typeSamples()]);
  await waitFor(renderer, `globalThis.__streamIsolation.events>=${observedChunks + typingChunks}`, 30_000);
  await sleep(300);
  await renderer.evaluate("globalThis.__streamIsolation.mark('typingEnd')");
  await stopTypingProfile('typing-complete');
  await stopTimelineTrace('typing-complete');
  await snapshotMarkdown("afterTyping");
  measurements = await renderer.evaluate(`(()=>{
    const state=globalThis.__streamIsolation;state.recordBackdrop('measurement-end');state.active=false;state.unsubscribe();
    state.stopScrollDiagnostics();
    for(const entry of state.longTaskObserver?.takeRecords()??[])if(entry.duration>=${thresholds.longTaskMinimumMs})
      state.longTasks.push({startMs:entry.startTime-state.started,durationMs:entry.duration});
    state.longTaskObserver?.disconnect();state.historyObservers.forEach(observer=>observer.disconnect());
    state.recordHistoryDetachments(state.historyLifecycleObserver.takeRecords());
    state.historyLifecycleObserver.disconnect();
    document.querySelector('.conversation-scroll').removeEventListener('scroll',state.scrollListener);
    state.field.removeEventListener('input',state.inputListener);
    for(const surface of Object.values(state.surfaces))surface.observer.disconnect();
    const sorted=values=>values.slice().sort((a,b)=>a-b),percentile=(values,p)=>{
      const data=sorted(values);return data.length?data[Math.ceil(data.length*p)-1]:null};
    const durationMs=performance.now()-state.started;
    const busyWindows=Array.from({length:Math.ceil(durationMs/${thresholds.busyWindowMs})},(_,index)=>{
      const startMs=index*${thresholds.busyWindowMs},endMs=Math.min(durationMs,startMs+${thresholds.busyWindowMs});
      const blockedMs=state.longTasks.reduce((sum,task)=>sum+Math.max(0,Math.min(endMs,task.startMs+task.durationMs)-Math.max(startMs,task.startMs)),0);
      return {startMs,endMs,blockedMs,busy:endMs-startMs>=${thresholds.busyWindowMs}&&blockedMs>=${thresholds.busyWindowBlockedMs}};
    });
    let consecutive=0,maxConsecutiveBusyWindows=0;
    for(const window of busyWindows){consecutive=window.busy?consecutive+1:0;maxConsecutiveBusyWindows=Math.max(maxConsecutiveBusyWindows,consecutive)}
    return {events:state.events,durationMs,inputs:state.inputs,phaseBoundariesMs:state.marks,
      inputP95Ms:percentile(state.inputs,.95),frameCount:state.frames.length,frameP95Ms:percentile(state.frames,.95),
      frameIntervalsMs:state.frames,frameSamples:state.frameSamples,
      maxFrameMs:state.frames.length?Math.max(...state.frames):null,longTaskSupported:Boolean(state.longTaskObserver),
      longTasks:state.longTasks,longTaskCount:state.longTasks.length,
      longTaskP95Ms:percentile(state.longTasks.map(item=>item.durationMs),.95),
      longTaskTotalMs:state.longTasks.reduce((sum,item)=>sum+item.durationMs,0),
      maxLongTaskMs:state.longTasks.length?Math.max(...state.longTasks.map(item=>item.durationMs)):0,
      busyWindows,maxConsecutiveBusyWindows,
      history:state.readHistory(),historySnapshots:state.historySnapshots,historyDetachments:state.historyDetachments,scrollEvents:state.scrollEvents,
      backdropGuard:state.backdropGuard,
      scrollDiagnostics:state.scrollDiagnostics,
      surfaceRawMutations:Object.fromEntries(Object.entries(state.surfaces).map(([name,value])=>[name,{
        samples:value.raw,truncated:value.rawTruncated,totalRecords:value.records,timerRecords:value.timerRecords,nonTimerRecords:value.nonTimerRecords}])),
      afterTyping:state.snapshot()};
  })()`);
  measurements.installed = installed;
  measurements.idleBackdrop = idleBackdrop;
  measurements.baseline = { durationMs: baselineEnded - baselineStarted, surfaces: baseline };
  measurements.streaming = { durationMs: streamingEnded - streamingStarted, sentChunks: observedChunks,
    surfaces: diffSurfaces(baseline, streaming) };
  measurements.typing = { sentChunks: typingChunks, surfaces: diffSurfaces(streaming, measurements.afterTyping) };
  measurements.reactRenderCounts = null;
  measurements.reactRenderBoundary = "DOM mutation records and retained nodes do not measure React render or reconciliation calls.";
  measurements.backdropGuard = await renderer.evaluate(`(()=>{const observation=globalThis.__streamBackdropObservation;
    observation.checkpoint('measurementEnd');observation.capturePixels('activeAfterTimingStart');return observation.data})()`);
  await sleep(650);
  measurements.backdropGuard = await renderer.evaluate(`(()=>{const observation=globalThis.__streamBackdropObservation;
    observation.capturePixels('activeAfterTimingEnd');observation.checkpoint('activeAfterTimingEnd');return observation.data})()`);
  await captureBackgroundAppearance("active-after-timing", "persistent-background-active.png",
    "The stream is still active, but the performance interval has ended; screenshot capture does not enter the measured timings.");
  assert.equal(measurements.events, observedChunks + typingChunks, "Every measured SSE delta must reach the renderer event listener");
  assert.equal(measurements.inputs.length, inputSamples, "Every native input must reach its next painted frame");
  assert.ok(measurements.history.length >= 2 && measurements.history.every((item) => item.connected && item.sameNode && item.sameText && item.mutations === 0),
    "Sampled visible history nodes must stay attached and unchanged during streaming");
  assert.equal(measurements.historyDetachments.length, 0, "Sampled visible history nodes must never detach during streaming");
  assert.ok(measurements.history.every((item) => item.firstDetachedAtMs === null),
    "Sampled visible history nodes must not be removed and reinserted during streaming");
  assert.ok(Object.values(measurements.streaming.surfaces).every((item) =>
    item.matchCount === 1 && item.sameRoot && item.mounted && item.visible), "All target panels must stay mounted and visible");
  assert.ok(Object.values(measurements.streaming.surfaces).every((item) =>
    item.nonTimerRecords === thresholds.nonTimerTokenOnlyMutations), "Token-only deltas mutated a non-timer sidebar/topbar/Git DOM node");
  assert.ok(measurements.inputP95Ms < thresholds.inputP95Ms, "Input-to-frame P95 exceeded the fixture threshold");
  assert.ok(measurements.maxFrameMs < thresholds.maxFrameMs, "A renderer frame gap exceeded the fixture threshold");
  if (measurements.longTaskSupported)
    assert.ok(measurements.maxLongTaskMs < thresholds.maxLongTaskMs, "A renderer long task exceeded the fixture threshold");
  assert.ok(measurements.maxConsecutiveBusyWindows < thresholds.sustainedBusyWindowCount,
    "Renderer long tasks crossed the predeclared sustained-blocking threshold");
  passes.push("The visible historical DOM sample retained node identity and text through a real loopback stream.");
  passes.push("All three panels stayed mounted and visible; token-only deltas caused zero non-timer DOM mutations while elapsed-timer records remain separately counted.");
  passes.push("CDP input-to-frame latency, frame intervals and >=50ms renderer long tasks stayed within the predeclared individual and sustained-blocking thresholds.");
  if (interfaceStyle === "simple" || solidInterfaceStyle) {
    await naturallySetPalette("night");
    await captureBackdropStatePair("activeNight", "night");
  }
  sendEvent({ type: "response.completed", response: { status: "completed", usage: {
    input_tokens: 100, output_tokens: totalChunks, total_tokens: totalChunks + 100,
  } } });
  streamEnded = true;
  heldResponse.end();
  await waitFor(renderer, `window.mingshen.getSessionRunState(${quote(sessionId)}).then(state=>
    state?.runId===${quote(runId)}&&state.status==='completed')`, 60_000);
  if (interfaceStyle === "simple") {
    await waitFor(renderer, "document.querySelector('main.chat-view:not(.chat-view--quick)')?.dataset.simpleReading==='true'");
  }
  if (interfaceStyle === "simple" || solidInterfaceStyle) {
    await captureBackdropStatePair("finishedNight", "night");
    await naturallySetPalette("day");
  }
  await captureBackdropStatePair("finishedDay", "day");
  measurements.backdropGuard = await renderer.evaluate(`(()=>{const observation=globalThis.__streamBackdropObservation;
    observation.stop();return observation.data})()`);
  if (solidInterfaceStyle) assertStreamSolidBackgroundEvidence(measurements.backdropGuard);
  else assertStreamBackgroundEvidence(measurements.backdropGuard);
  if (solidInterfaceStyle) {
    passes.push("The selected solid shell retained identity from initial style readiness through natural send, 6,000-message history reading, SSE output, typing, natural day/night switches and completion; no decorative background, canvas or video mounted, even transiently.");
    passes.push("Resolved body, shell and conversation materials retained the exact requested opaque solid palette with no gradient, filter or backdrop sampling; business surfaces stayed pointer-reachable. These CSS/DOM checks are not pixel-difference or zero-frame-drop claims.");
  } else {
  passes.push(interfaceStyle === "simple"
    ? "One conversation-owned Cubes canvas retained identity through idle, send, history reading, streaming, typing, natural day/night changes and completion; the seeded conversation kept a pure white day or pure black night reading center and independently moving sides throughout."
    : "One shell-wide selected scene and independent particle canvas retained identity across idle, natural send, history reading, token-only output, typing and completion; non-selected scene canvases stayed unmounted.");
  passes.push("Captured real Canvas2D contexts drew repeatedly in every original performance phase; independent out-of-timing samples proved non-empty changing pixels, and business surfaces stayed pointer-reachable.");
  }
  const page = await renderer.evaluate(`window.mingshen.getSessionMessagePage({sessionId:${quote(sessionId)}})`);
  const expected = Array.from({ length: totalChunks }, (_, index) => chunkText(index + 1)).join("");
  const matching = page.messages.filter((message) => message.role === "assistant" &&
    message.parts.filter((part) => part.type === "text").map((part) => part.text).join("") === expected);
  assert.equal(matching.length, 1, "The persisted response must contain each delta exactly once");
  assert.equal(page.messages.filter(message => message.role === "user" && message.parts.filter(part =>
    part.type === "text").map(part => part.text).join("") === prompt).length, 1,
  "The natural send must persist the synthetic user prompt exactly once");
  await snapshotMarkdown("afterPersist");
  markdownMetrics.beforeToAfter = metricDifference(markdownMetrics.beforeStream, markdownMetrics.afterPersist);
  assert.equal(chunksSent, totalChunks);
  assert.equal(streamRequests, 1);
  assert.equal(await main.evaluate("globalThis.__streamBlockedFetches"), 0);
  await main.assertOwnedWorkersHealthy();
  assert.deepEqual(runtimeErrors, []);
  assert.deepEqual(fixtureErrors, []);
  passes.push("One completed persisted assistant message contains all synthetic stream chunks exactly once.");
} catch (error) {
  failure = error;
} finally {
  serverClosing = true;
  if (heldResponse && !heldResponse.writableEnded) heldResponse.destroy();
  if (rendererVerified && renderer) {
    try {
      assert.equal(await renderer.evaluate('globalThis.__streamIsolationFixtureNonce'), rendererNonce);
      await renderer.evaluate('globalThis.__streamBackdropObservation?.stop();true');
    } catch (error) { failure ??= error; }
  }
  try { await stopTypingProfile('runner-finally'); }
  catch (error) {
    typingProfile.status = 'failed';
    typingProfile.failure = String(error.stack || error);
    failure = failure ? new AggregateError([failure, error], `${failure.stack || failure}\n\n${error.stack || error}`) : error;
  }
  if (typingProfilerOutput) {
    try {
      const file = 'stream-renderer.cpuprofile';
      await writeFile(join(evidence, file), typingProfilerOutput);
      typingProfile.file = file;
      typingProfile.sha256 = createHash('sha256').update(typingProfilerOutput).digest('hex');
    } catch (error) { failure ??= error; }
  }
  try { await stopTimelineTrace('runner-finally'); }
  catch (error) { failure ??= error; }
  if (traceOutput) {
    try {
      timelineTrace.file = 'stream-renderer.trace.json';
      await writeFile(join(evidence, timelineTrace.file), traceOutput);
      timelineTrace.sha256 = createHash('sha256').update(traceOutput).digest('hex');
    } catch (error) { failure ??= error; }
  }
  if (rendererVerified && renderer && buildObservation.before) {
    try {
      buildObservation.after = await verifyRendererBuild(renderer, buildObservation.before, {
        isVerified: () => rendererVerified,
        verify: async () => {
          const current = await main.evaluate(processIdentityExpression);
          assertStartupIdentity(current, launchedExecutable);
          assert.equal(resolve(current.userData).toLowerCase(), profile.toLowerCase());
          assert.equal(await renderer.evaluate('globalThis.__streamIsolationFixtureNonce'), rendererNonce,
            'Renderer ownership changed before final build observation');
        },
      });
    } catch (error) { failure ??= error; }
  }
  try { await restoreNativeViewport(); }
  catch (error) { nativeViewport.restoreFailure = String(error.stack || error); failure ??= error; }
  if (scrollDiagnosticsEnabled && rendererVerified && renderer) {
    try {
      const diagnostic = await renderer.evaluate(`(()=>{const state=globalThis.__streamIsolation;
        state?.stopScrollDiagnostics?.();return state?.scrollDiagnostics??null})()`);
      if (diagnostic) {
        measurements ??= {};
        measurements.scrollDiagnostics = diagnostic;
      }
    } catch {}
  }
  if (presentation.receipt.original) {
    try { await presentation.restore(); } catch (error) {
      failure = failure ? new AggregateError([failure, error], `${failure.stack || failure}\n\n${error.stack || error}`) : error;
    }
  }
  if (child && child.exitCode === null && child.signalCode === null && startupVerified) {
    let requested = false;
    if (mainVerified && rendererVerified) {
      try {
        await renderer.evaluate('setTimeout(()=>{void window.mingshen.desktopAction("quit")},100);true');
        requested = true;
      } catch {}
    }
    if (!requested && mainPaused && pausedFrameId) {
      try {
        const current = await main.send("Debugger.evaluateOnCallFrame", {
          callFrameId: pausedFrameId, returnByValue: true, expression: processIdentityExpression,
        });
        assert.ok(!current.exceptionDetails, "Could not recheck paused ownership before normal quit");
        assertStartupIdentity(current.result.value, launchedExecutable, "paused-loader");
        const quit = await main.send("Debugger.evaluateOnCallFrame", {
          callFrameId: pausedFrameId, returnByValue: true, expression: `(()=>{
            if(process.pid!==${child.pid})throw new Error('Startup ownership changed before quit');
            const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${requireBase})('electron');
            if(!${networkGuardInstalled}){
              const deny=()=>{throw new Error('Fixture blocks network during shutdown')};
              globalThis.fetch=()=>Promise.reject(new Error('Fixture blocks network during shutdown'));
              builtin('net').Socket.prototype.connect=deny;builtin('tls').connect=deny;
              for(const name of ['dns','dns/promises']){const value=builtin(name);for(const key of Object.keys(value))
                if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny}
              builtin('module').syncBuiltinESMExports();
              electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
                {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
            }
            setTimeout(()=>electron.app.quit(),100);return true;
          })()`,
        });
        assert.ok(!quit.exceptionDetails && quit.result.value, "Could not schedule paused normal quit");
        await main.send("Debugger.resume");
        mainPaused = false;
        pausedFrameId = null;
        requested = true;
      } catch (error) { failure ??= error; }
    }
    if (!requested && !mainPaused) {
      try {
        const current = await main.evaluate(processIdentityExpression);
        assertStartupIdentity(current, launchedExecutable, "application");
        if (mainVerified) assert.equal(resolve(current.userData).toLowerCase(), profile.toLowerCase());
        await main.evaluate(`(()=>{if(process.pid!==${child.pid})throw new Error('Main process identity changed');
          const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
          setTimeout(()=>{if(process.pid===${child.pid})app.quit()},100);return true})()`);
        requested = true;
      } catch (error) { failure ??= error; }
    }
    if (!requested) failure ??= new Error("No verified application was available for normal quit; the isolated profile was retained");
  }
  try { await main?.assertOwnedWorkersHealthy(); } catch (error) { failure ??= error; }
  renderer?.close();
  main?.close();
  if (child) {
    outcome = await new Promise((done) => {
      const timer = setTimeout(() => done(null), 40_000);
      childExit.then((value) => { clearTimeout(timer); done(value); });
    });
    if (!outcome) {
      child.unref();
      failure ??= new Error("Owned Electron did not exit naturally; the isolated profile was retained");
    } else if (outcome.code !== 0 || outcome.signal || outcome.error) {
      failure ??= new Error(`Owned Electron exited abnormally: ${JSON.stringify(outcome)}`);
    }
  }
  try {
    serverShutdown.attempted = true;
    if (server.listening) await new Promise((done, reject) => {
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        error ? reject(error) : done();
      };
      const timer = setTimeout(() => finish(new Error("Synthetic provider server did not close within 5000ms")), serverShutdown.timeoutMs);
      try {
        server.close(finish);
        server.closeAllConnections();
      } catch (error) { finish(error); }
    });
    serverShutdown.status = "closed";
  } catch (error) {
    serverShutdown.status = "failed";
    serverShutdown.failure = String(error.stack || error).replaceAll(secret, "[redacted]").replaceAll(temporary, "[temporary]");
    failure ??= error;
    server.unref();
  }
  try { await main?.assertOwnedWorkersHealthy(); } catch (error) { failure ??= error; }
  if (runtimeErrors.length) failure ??= new Error("Renderer/main debugger recorded runtime errors");
  if (fixtureErrors.length) failure ??= new Error("The synthetic provider recorded fixture errors");
  const functionalSuccess = !failure;
  const cleanupEligible = functionalSuccess && (!child || outcome?.code === 0 && !outcome.signal && !outcome.error);
  cleanup = cleanupEligible ? retainFixture ? "retained-requested" : "pending" : child && !outcome ? "retained-running-process" : "retained-failure";
  const redact = (value) => String(value).replaceAll(secret, "[redacted]").replaceAll(temporary, "[temporary]");
  const functionalFailure = failure ? redact(failure.stack || failure) : null;
  const result = {
    success: functionalSuccess, functionalSuccess, functionalFailure,
    version, mode: "experimental-source", stage, machine, cpuThrottleRate, interfaceStyle, initialPalette, preflight,
    scrollDiagnostics: { enabled: scrollDiagnosticsEnabled, optIn: "MSH_STREAM_SCROLL_DIAGNOSTICS=1" },
    identity, startupIdentity, startupVerified, networkGuardInstalled, mainVerified, rendererVerified, workerDebugger, buildObservation,
    fixture: { historyMessages: historyCount, warmupChunks, observedChunks, typingChunks, chunkIntervalMs, inputSamples },
    thresholds, typingProfile, timelineTrace, nativeViewport, graphicsHardware, presentation: presentation.receipt, openSessionDiagnostics, readingViewportPreparation, measurements, composerSend, backgroundAppearance, markdownMetrics, passes, streamRequests, titleRequests, chunksSent,
    markdownBoundary: "render.hits/misses measure renderer-local sanitized-HTML LRU lookups; stream.stableBlockReuses measures splitter reuse. Neither metric measures React.memo hits or React render calls; those remain unmeasured.",
    runtimeErrors: runtimeErrors.map(redact), fixtureErrors: fixtureErrors.map(redact), outcome, serverShutdown, cleanup, cleanupError, cleanupHelper,
    cleanupPolicy: { retainFixture, optIn: "MSH_STREAM_RETAIN_FIXTURE=1",
      attempted: false,
      boundary: retainFixture ? "The isolated synthetic fixture was explicitly retained as local evidence; deletion was not attempted. No cleanup failure was suppressed."
        : "Cleanup is attempted only after functional success and natural process exit; any cleanup failure makes the overall runner fail." },
    retainedTemporary: cleanup === "removed" ? null : temporary,
    failure: failure ? redact(failure.stack || failure) : null,
    boundaries: [
      "The workspace, Git repository, profile, history and loopback Responses provider are isolated synthetic fixtures.",
      "Only already-mounted historical DOM nodes are sampled; virtualization and unloaded pages are not measured by the node-identity check.",
      "Surface MutationObserver records reflect DOM changes, including independent status or user-input changes; they do not prove which React components rendered.",
      "Only childList/characterData mutations inside sidebar .session-row__elapsed qualify for the separately recorded timer exception; all other token-only panel mutations fail.",
      "Input latency is measured from the renderer input event to two animation frames, not from a physical keyboard to display scanout.",
      solidInterfaceStyle
        ? "The solid branch continuously checks child-list mutations for decorative layer/canvas/video mounting without patching Canvas or adding an idle loop. Material pairs contain resolved CSS only and explicitly do not read or simulate pixels. Natural palette switches and composited background screenshots occur outside the unchanged original performance interval; exact composited colors and all other work surfaces require separate visual acceptance."
        : "Canvas2D clearRect interception forwards the native method unchanged and counts only captured background contexts. It does not measure actual FPS; raw-canvas pixel readback, natural palette switches and composited background screenshots happen outside the original performance interval. Raw pixels bypass CSS masking/occlusion. Other scenes, power budgets, hidden/reduced-motion degradation and exact composited center colors require separate visual acceptance runs.",
      "Long-task entries cover the renderer main thread only. Thresholds and timing results apply to this run and machine, not all devices or history shapes.",
      cpuThrottleRate === 1
        ? "This run uses the actual host at CDP CPU rate 1, without simulated renderer CPU throttling."
        : "This run uses CDP CPU rate 4 to simulate constrained renderer CPU throughput; it is not evidence from physical low-end hardware and uses unchanged thresholds.",
      "The experimental build is exercised; no release package, installed application, real provider or user data is used.",
    ],
  };
  await mkdir(evidence, { recursive: true });
  await writeFile(join(evidence, "functional-result.json"), JSON.stringify(result, null, 2));
  await writeFile(join(evidence, "result.json"), JSON.stringify(result, null, 2));
  if (cleanupEligible && !retainFixture) {
    result.cleanupPolicy.attempted = true;
    try {
      const details = await cleanupTemporaryBounded();
      if (details.error) throw new Error(details.error);
      cleanup = "removed";
    } catch (error) {
      cleanup = "retained";
      cleanupError = redact(error.stack || error);
      failure ??= error;
    }
    Object.assign(result, { success: !failure, cleanup, cleanupError, cleanupHelper,
      retainedTemporary: cleanup === "removed" ? null : temporary,
      failure: failure ? redact(failure.stack || failure) : null });
    await writeFile(join(evidence, "result.json"), JSON.stringify(result, null, 2));
  }
  console.log(`Evidence: ${join(evidence, "result.json")}`);
  if (failure) console.error(redact(failure.stack || failure));
}
if (failure) process.exitCode = 1;
