import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, open, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createPortServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { experimentalExecutable } from "./experimental-executable.mjs";

const packagedInput = process.env.MSH_SMOKE_PACKAGED_EXE;
assert.ok(!packagedInput || isAbsolute(packagedInput), "MSH_SMOKE_PACKAGED_EXE must be absolute");
const packagedExecutable = packagedInput ? resolve(packagedInput) : null;
const requireBase = packagedExecutable
  ? "process.getBuiltinModule('path').join(process.resourcesPath,'app.asar','out','main','index.js')"
  : "process.cwd()+'/package.json'";
const temporary = await mkdtemp(join(tmpdir(), "mingshen-v138-runtime-"));
const home = join(temporary, "home");
const profile = join(temporary, "profile");
const workspace = join(temporary, "workspace");
const databasePath = join(profile, "mingshen.db");
const evidence = resolve(".impeccable/review", `v138-history-runtime-${Date.now()}`);
const secret = `synthetic-${randomUUID()}`;
const markerFirst = "RUNTIME_FIXTURE_FIRST_CONSTRAINT";
const markerLast = "RUNTIME_FIXTURE_LAST_CONSTRAINT";
const firstId = "v138-runtime-message-000001";
const lastId = "v138-runtime-message-004501";
const firstInstruction = "RUNTIME_FIXTURE_CONTINUE_FIRST";
const secondInstruction = "RUNTIME_FIXTURE_CONTINUE_SECOND";
const finalFirst = "RUNTIME_FIXTURE_ANSWER_FIRST";
const finalSecond = "RUNTIME_FIXTURE_ANSWER_SECOND";
const messageCount = 5000;
const importSource = join(temporary, "rollout-import-long.jsonl");
const importOld = "IMPORT_FIXTURE_OLD_OMITTED_CONSTRAINT";
const importRecent = "IMPORT_FIXTURE_RECENT_RETAINED_CONSTRAINT";
const importCpuInstruction = "IMPORT_FIXTURE_CANCEL_CPU";
const importGateInstruction = "IMPORT_FIXTURE_CANCEL_SUMMARY";
const importFinalInstruction = "IMPORT_FIXTURE_CONTINUE_FINAL";
const importAnswer = "IMPORT_FIXTURE_FINAL_ANSWER";
const parallelInstruction = "IMPORT_FIXTURE_PARALLEL_REQUEST";
const parallelAnswer = "IMPORT_FIXTURE_PARALLEL_ANSWER";
const importToolCount = 34;
const importRecentCount = 200;
const importedMessageCount = 1 + importToolCount + importRecentCount;
const modelWindow = 64_000;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const quote = JSON.stringify;
const passes = [];
const screenshots = [];
const exceptions = [];
const fixtureErrors = [];
const requests = [];
const checkpointObservations = [];
const heartbeat = [];
let stage = "setup";
let child;
let childExit;
let main;
let renderer;
let rendererOwned = false;
let sessionId;
let origin;
let launches = 0;
let naturalExits = 0;
let packagedVerified = false;
let fixtureBytes = 0;
let baselineDigest;
let secondModelWaiting = false;
let releaseSecondModel;
const secondModelGate = new Promise((resolveGate) => { releaseSecondModel = resolveGate; });
let importedSessionId;
let parallelSessionId;
let importFixtureBytes = 0;
let importBaselineDigest;
let importSourceDigest;
let importedSummaryWaiting = false;
let importedSummaryClosed = false;
let releaseImportedSummary;
const importedSummaryGate = new Promise((resolveGate) => { releaseImportedSummary = resolveGate; });
const importMetrics = {};
let shutdownObservations = [];
let failure = null;
let stopFailure = null;
let failureDiagnostics = null;
const navigationObservations = [];
let cleanup = { status: "retained", reason: "not-attempted", temporaryDirectory: basename(temporary) };

async function bounded(promise, ms) {
  let timer;
  try { return await Promise.race([promise, new Promise((done) => { timer = setTimeout(() => done(null), ms); })]); }
  finally { clearTimeout(timer); }
}

function record(description) {
  passes.push(description);
  console.log(`PASS ${passes.length}: ${description}`);
}

function checkpoint() {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = db.prepare("select value_json from app_settings where key = ?").get(`context.checkpoint.${sessionId}`);
    if (!row) return null;
    const value = JSON.parse(row.value_json);
    const anchor = db.prepare("select id from messages where session_id = ? and seq = ?").get(sessionId, value.throughSeq);
    return { throughSeq: value.throughSeq, matchesAnchor: Boolean(anchor && anchor.id === value.throughId),
      firstRetained: typeof value.summary === "string" && value.summary.includes(markerFirst),
      lastRetained: typeof value.summary === "string" && value.summary.includes(markerLast),
      firstIdRetained: typeof value.summary === "string" && value.summary.includes(firstId),
      lastIdRetained: typeof value.summary === "string" && value.summary.includes(lastId) };
  } finally { db.close(); }
}

function observeCheckpoint() {
  const value = checkpoint();
  if (value && checkpointObservations.at(-1)?.throughSeq !== value.throughSeq) checkpointObservations.push(value);
  return value;
}

// Mirrors the application's conservative text-only wire estimate for this fixture.
function estimateWireTokens(body) {
  const textTokens = (text) => {
    let ascii = 0;
    let other = 0;
    for (const char of text) {
      if ((char.codePointAt(0) ?? 0) <= 0x7f) ascii++;
      else other += 1.5;
    }
    return Math.ceil(ascii / 3.5 + other);
  };
  const count = (value) => {
    if (typeof value === "string") return textTokens(value);
    if (Array.isArray(value)) return value.reduce((sum, item) => sum + count(item) + 4, 0);
    if (value && typeof value === "object")
      return Object.entries(value).reduce((sum, [key, item]) => sum + textTokens(key) + count(item) + 2, 0);
    return 1;
  };
  return 32 + count({ system: body.system ?? body.instructions ?? body.systemInstruction,
    messages: body.messages ?? body.input ?? body.contents, tools: body.tools });
}

const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      assert.ok(bytes <= 8 * 1024 * 1024, "Synthetic provider request exceeded its budget");
      chunks.push(Buffer.from(chunk));
    }
    assert.equal(request.method, "POST");
    assert.equal(new URL(request.url ?? "/", "http://127.0.0.1").pathname, "/v1/chat/completions");
    assert.equal(request.headers.authorization, `Bearer ${secret}`);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    assert.equal(body.model, "runtime-synthetic");
    assert.ok(Array.isArray(body.messages));
    const conversation = JSON.stringify(body.messages);
    const summary = /History fragment \d+:|Temporarily summarize the preceding completed conversation prefix|Summary hard limit:/.test(conversation);
    const observed = [markerFirst, markerLast, firstId, lastId].filter((item) => conversation.includes(item));
    const index = requests.length;
    const phase = stage;
    const importedPhase = phase.startsWith("import-");
    const isParallel = conversation.includes(parallelInstruction);
    const currentCheckpoint = importedPhase ? null : observeCheckpoint();
    if (summary) assert.ok(requests.filter((entry) => entry.summary && entry.phase === stage).length < 128,
      "The per-run summary request budget was exceeded");
    let text;
    if (importedPhase && !isParallel) {
      const estimatedTokens = estimateWireTokens(body);
      assert.ok(estimatedTokens <= Math.floor(modelWindow * 0.85), "Imported request exceeds 85% of the configured window");
      assert.ok(!conversation.includes(importOld), "An omitted old imported constraint reached the provider");
      assert.notEqual(phase, "import-cpu-cancel", "The pre-summary cancellation reached the provider");
      if (summary) {
        assert.ok(!requests.some((entry) => entry.phase === phase && entry.summary), "Imported history triggered multiple summary requests");
        text = `Synthetic imported continuation summary. ${conversation.includes(importRecent) ? importRecent : ""}`;
      } else {
        assert.equal(phase, "import-finish", "An interrupted imported run reached the final model");
        assert.ok(conversation.includes(importFinalInstruction), "Imported final request lost its latest instruction");
        assert.ok(conversation.includes(importRecent), "Imported final request lost the recent constraint");
        text = importAnswer;
      }
      requests.push({ index, phase, summary, bytes, estimatedTokens, messageCount: body.messages.length,
        oldRetained: conversation.includes(importOld), recentRetained: conversation.includes(importRecent), parallel: false });
      if (summary && phase === "import-gate-cancel") {
        importedSummaryWaiting = true;
        response.once("close", () => { importedSummaryClosed = true; });
        await importedSummaryGate;
        if (response.destroyed) return;
      }
    } else if (isParallel) {
      assert.equal(phase, "import-gate-cancel", "The parallel request must run during the blocked summary");
      assert.equal(importedSummaryWaiting, true, "The summary must already be waiting");
      text = parallelAnswer;
      requests.push({ index, phase, summary: false, bytes, messageCount: body.messages.length, parallel: true });
    } else if (summary) {
      text = `Synthetic continuation summary. ${observed.join(" ")}`;
      await sleep(40);
    } else {
      const first = conversation.includes(firstInstruction);
      const second = conversation.includes(secondInstruction);
      assert.ok(first || second, "The final request did not include a current synthetic instruction");
      if (stage === "first-send") assert.ok(first && !second, "First instruction mismatch");
      if (stage === "second-send") assert.ok(second, "Second instruction mismatch");
      assert.ok(observed.includes(markerFirst) && observed.includes(markerLast), "Final request lost a retained constraint");
      assert.ok(observed.includes(firstId) && observed.includes(lastId), "Final request lost source references");
      text = second ? finalSecond : finalFirst;
    }
    if (!importedPhase && !isParallel) requests.push({ index, phase, summary, bytes, messageCount: body.messages.length,
      firstRetained: observed.includes(markerFirst), lastRetained: observed.includes(markerLast),
      firstIdRetained: observed.includes(firstId), lastIdRetained: observed.includes(lastId), checkpointSeq: currentCheckpoint?.throughSeq ?? null });
    if (!summary && stage === "second-send") {
      secondModelWaiting = true;
      await secondModelGate;
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ id: "runtime-fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ id: "runtime-fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
    response.end("data: [DONE]\n\n");
  } catch (error) {
    fixtureErrors.push({ stage, kind: error?.name === "AssertionError" ? "assertion" : "runtime" });
    if (!response.headersSent) response.writeHead(500, { "Content-Type": "text/plain" });
    response.end("Synthetic fixture rejected the request.");
  }
});

async function freePort() {
  const listener = createPortServer();
  await new Promise((done, reject) => { listener.once("error", reject); listener.listen(0, "127.0.0.1", done); });
  const port = listener.address().port;
  await new Promise((done) => listener.close(done));
  return port;
}

async function connect(port, kind) {
  let target;
  for (let attempt = 0; attempt < 300 && !target; attempt++) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json`).then((value) => value.json());
      target = targets.find((item) => item.webSocketDebuggerUrl && (kind === "main" ? item.type === "node"
        : item.type === "page" && /\/renderer\/index\.html(?:[?#]|$)/.test(item.url)));
    } catch {}
    if (!target) await sleep(100);
  }
  assert.ok(target, `Missing ${kind} inspector`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, reject) => { socket.addEventListener("open", done, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  const pending = new Map();
  let sequence = 0;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown") exceptions.push({ kind, type: "runtime-exception" });
    if (message.method === "Inspector.targetCrashed") exceptions.push({ kind, type: "target-crashed" });
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new Error("Inspector command failed"));
    else waiter.resolve(message.result);
  });
  const send = (method, params = {}, timeout = 30_000) => new Promise((resolvePromise, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Inspector ${method} timed out`)); }, timeout);
    pending.set(id, { resolve: resolvePromise, reject, timer });
    socket.send(quote({ id, method, params }));
  });
  return {
    send,
    async evaluate(expression, timeout = 30_000) {
      const value = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeout);
      if (value.exceptionDetails) throw new Error("Inspected application evaluation failed");
      return value.result.value;
    },
    close() {
      for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error("Inspector closed")); }
      pending.clear();
      socket.close();
    },
  };
}

async function until(expression, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await renderer.evaluate(expression)) return;
    await sleep(80);
  }
  throw new Error(`Timed out during ${stage}`);
}

async function untilMain(expression, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await main.evaluate(expression)) return;
    await sleep(80);
  }
  throw new Error(`Main-process wait timed out during ${stage}`);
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

async function clickText(selector, text) {
  await clickExpression(`[...document.querySelectorAll(${quote(selector)})].find(element=>element.getClientRects().length&&!element.disabled&&element.textContent.trim()===${quote(text)})`);
}

async function submitFromComposer(instruction, expectedDraft = "") {
  const selector = '[data-testid="chat-composer-input"]';
  await until(`(()=>{const element=document.querySelector(${quote(selector)});return Boolean(element&&element.getClientRects().length&&!element.disabled&&element.value===${quote(expectedDraft)})})()`);
  await renderer.evaluate(`(()=>{const element=document.querySelector(${quote(selector)});element.focus();return true})()`);
  if (expectedDraft) {
    await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
    await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  }
  await renderer.send("Input.insertText", { text: instruction });
  await until(`document.querySelector(${quote(selector)})?.value===${quote(instruction)}`);
  await clickExpression('document.querySelector(\'[data-testid="chat-composer-send"]\')');
}

async function openEarlierPage() {
  navigationObservations.push({ point: `${stage}-before-earlier`, ...(await navigationState()) });
  const previousRequests = await main.evaluate('globalThis.__runtimeNavigationProbe.events.length');
  const point = await renderer.evaluate(`(()=>{const e=document.querySelector('.conversation-scroll'),r=e.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: point.x, y: point.y, deltaX: 0, deltaY: -1000000 });
  navigationObservations.push({ point: `${stage}-after-earlier-scroll`, ...(await navigationState()) });
  await untilMain(`globalThis.__runtimeNavigationProbe.events.slice(${previousRequests}).some(e=>e.session==='long'&&e.beforeSeq!==null&&e.count>0)`);
  // The newly prepended page preserves the prior anchor. Continue the physical scroll
  // to enter it before asserting visible content, just as a reader would.
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: point.x, y: point.y, deltaX: 0, deltaY: -1200 });
  await until(`(()=>{const s=document.querySelector('.conversation-scroll'),r=s?.getBoundingClientRect();return Boolean(r&&[...s.querySelectorAll('[data-message-id]')].some(e=>{
    const match=/^v138-runtime-message-(\\d{6})$/.exec(e.dataset.messageId||'');const b=e.getBoundingClientRect();
    return match&&Number(match[1])<4941&&b.bottom>r.top&&b.top<r.bottom}))})()`);
  navigationObservations.push({ point: `${stage}-earlier-applied`, ...(await navigationState()) });
}

async function navigationState() {
  return renderer.evaluate(`(()=>{
    const all=[...document.querySelectorAll('.conversation [data-message-id]')];
    const ids=all.map(element=>element.dataset.messageId).filter(id=>/^v138-runtime-message-\\d{6}$/.test(id));
    const scroll=document.querySelector('.conversation-scroll');
    const composer=document.querySelector('[data-testid="chat-composer-input"]');
    const send=document.querySelector('[data-testid="chat-composer-send"]');
    const stop=document.querySelector('[data-testid="chat-composer-stop"]');
    const sessionSelected=id=>Boolean(id&&document.querySelector('[data-session-id="'+id+'"] .session-row--selected'));
    return {at:Date.now(),selectedLong:sessionSelected(${quote(sessionId)}),selectedParallel:sessionSelected(${quote(parallelSessionId)}),
      selectedImported:sessionSelected(${quote(importedSessionId ?? "")}),messageCount:all.length,syntheticCount:ids.length,
      firstId:ids[0]||null,lastId:ids.at(-1)||null,has4940:ids.includes('v138-runtime-message-004940'),
      has5000:ids.includes('v138-runtime-message-005000'),scroll:scroll?{top:scroll.scrollTop,height:scroll.scrollHeight,viewport:scroll.clientHeight}:null,
      loading:[...document.querySelectorAll('.conversation-history-controls')].some(element=>element.textContent.includes('正在加载会话记录')),
      composer:{visible:Boolean(composer?.getClientRects().length),disabled:Boolean(composer?.disabled),
        empty:composer?.value==='',sendVisible:Boolean(send?.getClientRects().length),sendDisabled:Boolean(send?.disabled),
        stopVisible:Boolean(stop?.getClientRects().length),stopDisabled:Boolean(stop?.disabled)}}})()`);
}

async function installNavigationProbe() {
  await main.evaluate(`(()=>{
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const handlers=electron.ipcMain._invokeHandlers,original=handlers?.get('session:message-page');
    if(typeof original!=='function')throw new Error('History page handler unavailable');
    const probe={events:[],restore:null};
    const append=event=>{if(probe.events.length<250)probe.events.push(event)};
    const wrapped=function(event,input){
      const record={at:Date.now(),session:input?.sessionId===${quote(sessionId)}?'long':input?.sessionId===${quote(parallelSessionId)}?'parallel':'other',
        beforeSeq:Number.isSafeInteger(input?.beforeSeq)?input.beforeSeq:null,
        afterSeq:Number.isSafeInteger(input?.afterSeq)?input.afterSeq:null,around:Boolean(input?.aroundMessageId),
        limit:Number.isSafeInteger(input?.limit)?input.limit:null,includeQuestions:input?.includeQuestions===true};
      try{
        const result=original.call(this,event,input);
        return Promise.resolve(result).then(page=>{
          append({...record,returnedAt:Date.now(),firstSeq:page?.firstSeq??null,lastSeq:page?.lastSeq??null,
            hasEarlier:page?.hasEarlier===true,hasLater:page?.hasLater===true,count:Array.isArray(page?.messages)?page.messages.length:null});
          return page;
        },error=>{append({...record,returnedAt:Date.now(),failed:true});throw error});
      }catch(error){append({...record,returnedAt:Date.now(),failed:true});throw error}
    };
    handlers.set('session:message-page',wrapped);
    probe.restore=()=>{if(handlers.get('session:message-page')===wrapped)handlers.set('session:message-page',original)};
    globalThis.__runtimeNavigationProbe=probe;return true;
  })()`);
}

async function installDelayedSendReceipt() {
  await main.evaluate(`(()=>{
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const handlers=electron.ipcMain._invokeHandlers,original=handlers?.get('chat:send');
    if(typeof original!=='function')throw new Error('Send handler unavailable');
    const probe={held:false,released:false,release:null,restore:null};
    probe.restore=()=>handlers.set('chat:send',original);
    handlers.set('chat:send',async function(...args){
      const result=await original.apply(this,args);
      if(args[1]?.sessionId===${quote(sessionId)}&&args[1]?.text===${quote(secondInstruction)}){
        if(!result?.runId)throw new Error('Missing real send receipt');
        probe.held=true;await new Promise(done=>{probe.release=done});probe.released=true;
      }
      return result;
    });
    globalThis.__runtimeSendReceipt=probe;return true;
  })()`);
}

async function capture(name) {
  await renderer.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
  const image = await renderer.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(join(evidence, `${name}.png`), Buffer.from(image.data, "base64"));
  screenshots.push(`${name}.png`);
}

async function acceptPolicies() {
  if (!await renderer.evaluate('Boolean(document.querySelector(".policy-consents"))')) return;
  await renderer.evaluate('Promise.resolve(window.mingshen.readPolicy("terms","zh-CN")).catch(()=>null)');
  await sleep(5200);
  await renderer.evaluate('document.querySelectorAll(".policy-consents input").forEach(element=>element.click());true');
  for (const text of ["同意并继续", "开始使用"]) {
    const target = `[...document.querySelectorAll('.policy-dialog button')].find(element=>element.textContent.trim()===${quote(text)}&&!element.disabled)`;
    await until(`Boolean(${target})`);
    await renderer.evaluate(`${target}.click();true`);
  }
  await until('!document.querySelector(".policy-dialog")');
  if (await renderer.evaluate('Boolean(document.querySelector("#update-title"))')) {
    await renderer.evaluate('[...document.querySelectorAll("button")].find(element=>element.textContent.trim()==="稍后再说")?.click();true');
    await until('!document.querySelector("#update-title")');
  }
}

async function launch() {
  const mainPort = await freePort();
  let rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  const appData = join(home, "AppData", "Roaming");
  const localAppData = join(home, "AppData", "Local");
  const programData = join(temporary, "program-data");
  const childTemp = join(temporary, "child-temp");
  await Promise.all([appData, localAppData, programData, childTemp].map((path) => mkdir(path, { recursive: true })));
  const environment = { ...process.env };
  const overrides = { HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData,
    ProgramData: programData, TEMP: childTemp, TMP: childTemp, CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"), WORKBUDDY_CONFIG_DIR: join(home, ".workbuddy"),
    ZCODE_HOME: join(home, ".zcode"), CODEX_PLUS_STATE_DIR: join(home, ".codex-plus"),
    DSH_HOME: join(home, ".dsh"), XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"), QODER_CONFIG_DIR: join(home, ".qoder"),
    MSH_EXPERIMENTAL: "1", MSH_USER_DATA_DIR: profile, MSH_DISABLE_AUTO_DEPENDENCIES: "1", MSH_NOTIFICATION_FIXTURE: "1" };
  for (const [name, value] of Object.entries(overrides)) {
    for (const key of Object.keys(environment)) if (key.toUpperCase() === name.toUpperCase()) delete environment[key];
    environment[name] = value;
  }
  for (const key of Object.keys(environment))
    if (["ELECTRON_RUN_AS_NODE", "ZCODE_DATA_BASE_DIR", "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "OPENCODE_DB",
      "QODER_PROJECTS_DIR", "QODERCN_CONFIG_DIR", "NODE_PATH", "NODE_OPTIONS"].includes(key.toUpperCase())) delete environment[key];
  const args = [`--inspect=${mainPort}`, ...(packagedExecutable ? [] : ["."]), `--remote-debugging-port=${rendererPort}`,
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`];
  child = spawn(packagedExecutable ?? experimentalExecutable(), args,
    { cwd: packagedExecutable ? dirname(packagedExecutable) : resolve("apps/desktop"), env: environment, windowsHide: true, stdio: "ignore" });
  launches++;
  childExit = new Promise((done) => {
    child.once("error", () => done({ error: true }));
    child.once("exit", (code, signal) => done({ code, signal }));
  });
  main = await connect(mainPort, "main");
  await main.send("Runtime.enable");
  let inspectedPid;
  const pidDeadline = Date.now() + 30_000;
  while (Date.now() < pidDeadline) {
    const value = await main.evaluate("process.pid");
    if (Number.isSafeInteger(value) && value > 0) {
      inspectedPid = value;
      break;
    }
    await sleep(80);
  }
  assert.ok(inspectedPid, "Main inspector did not expose a positive process ID within 30 seconds");
  assert.equal(inspectedPid, child.pid, "Main inspector must belong to the owned process");
  await main.evaluate(`(()=>{globalThis.__runtimeBlockedNetwork=0;const original=globalThis.fetch;
    globalThis.fetch=(input,options)=>{const target=new URL(String(input&&typeof input==='object'&&'url' in input?input.url:input));
      if(target.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));
      if(target.origin===${quote(origin)})return original(input,options);
      globalThis.__runtimeBlockedNetwork++;return Promise.reject(new Error('Blocked by isolated smoke'))};return true})()`);
  renderer = await connect(rendererPort, "renderer");
  await renderer.send("Runtime.enable");
  await renderer.send("Inspector.enable");
  await renderer.send("Page.enable");
  await renderer.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await until('Boolean(document.querySelector(".policy-consents")||document.querySelector(".app-shell"))');
  const binding = await main.evaluate(`(()=>{const path=process.getBuiltinModule('path'),fs=process.getBuiltinModule('fs');
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    return {isPackaged:electron.app.isPackaged,userData:electron.app.getPath('userData'),executable:process.execPath,
      archive:fs.existsSync(path.join(process.resourcesPath,'app.asar'))}})()`);
  const normalized = (value) => resolve(value).replaceAll("\\", "/").toLowerCase();
  assert.equal(normalized(binding.userData), normalized(profile));
  if (packagedExecutable) {
    assert.equal(binding.isPackaged, true);
    assert.equal(normalized(binding.executable), normalized(packagedExecutable));
    assert.equal(binding.archive, true);
    packagedVerified = true;
  }
  const ownership = `runtime-${randomUUID()}`;
  const script = `globalThis.__runtimeSmokeOwnership=${quote(ownership)};true`;
  const windows = await main.evaluate(`(async()=>{const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const windows=electron.BrowserWindow.getAllWindows().filter(window=>window.webContents.getURL().includes('/renderer/index.html'));
    await Promise.all(windows.map(window=>window.webContents.executeJavaScript(${quote(script)})));return windows.length})()`);
  assert.ok(windows > 0, "Owned application renderer is unavailable");
  assert.equal(await renderer.evaluate("globalThis.__runtimeSmokeOwnership"), ownership);
  rendererOwned = true;
  await acceptPolicies();
}

async function stop() {
  if (!child) return;
  const current = child;
  try { main?.close(); } catch {}
  let quitRequested = false;
  if (rendererOwned && current.exitCode === null && current.signalCode === null)
    quitRequested = Boolean(await bounded(renderer.evaluate('setTimeout(()=>void window.mingshen.desktopAction("quit"),50);true').then(() => true, () => false), 2000));
  try { renderer?.close(); } catch {}
  const exitedBeforeForce = await bounded(childExit, 8000);
  let forced = false;
  if (!exitedBeforeForce && current.exitCode === null && current.signalCode === null) {
    forced = true;
    current.kill();
    await bounded(childExit, 5000);
  }
  const exited = current.exitCode !== null || current.signalCode !== null;
  const natural = quitRequested && exited && !forced && current.exitCode === 0 && current.signalCode === null;
  shutdownObservations.push({ quitRequested, exited, natural, forced, exitCode: current.exitCode });
  if (exited || exitedBeforeForce?.error) child = undefined;
  else current.unref();
  rendererOwned = false;
  renderer = undefined;
  main = undefined;
  if (natural) naturalExits++;
  assert.ok(exited && natural, "Owned Electron failed to exit naturally with code zero");
}

function digestOriginal() {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const hash = createHash("sha256");
    let count = 0;
    for (const row of db.prepare("select id,seq,role,parts_json,created_at from messages where session_id=? and seq<=? order by seq").iterate(sessionId, messageCount)) {
      hash.update(JSON.stringify([row.id, row.seq, row.role, row.parts_json, row.created_at]));
      count++;
    }
    return { count, sha256: hash.digest("hex") };
  } finally { db.close(); }
}

function seed() {
  assert.equal(child, undefined, "Fixture creation requires the owned application to be stopped");
  const db = new DatabaseSync(databasePath);
  try {
    const insert = db.prepare("insert into messages (id,session_id,seq,role,parts_json,created_at) values (?,?,?,?,?,?)");
    const padding = "Ordinary synthetic history for continuation and responsiveness. ".repeat(33);
    const timestamp = "2026-01-01T00:00:00.000Z";
    db.exec("begin immediate");
    try {
      for (let sequence = 1; sequence <= messageCount; sequence++) {
        const id = `v138-runtime-message-${String(sequence).padStart(6, "0")}`;
        const marker = sequence === 1 ? markerFirst : sequence === 4501 ? markerLast : "";
        const parts = JSON.stringify([{ type: "text", text: `${marker} Synthetic message ${sequence}. ${padding}` }]);
        fixtureBytes += Buffer.byteLength(parts);
        insert.run(id, sessionId, sequence, sequence % 2 ? "user" : "assistant", parts, timestamp);
      }
      db.exec("commit");
    } catch (error) { db.exec("rollback"); throw error; }
    assert.equal(db.prepare("pragma integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
  } finally { db.close(); }
  assert.ok(fixtureBytes >= 8 * 1024 * 1024 && fixtureBytes <= 16 * 1024 * 1024, "Synthetic history must be between 8 and 16 MiB");
  baselineDigest = digestOriginal();
  assert.equal(baselineDigest.count, messageCount);
}

async function fileDigest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function createImportedSource() {
  assert.equal(child, undefined, "The large source fixture must be prepared while the owned application is stopped");
  const timestamp = "2026-01-01T00:00:00.000Z";
  const expected = [];
  const outputPhrase = "A synthetic tool output contains ordinary words and verified project details. ";
  const outputBytes = 8 * 1024 * 1024 - 8192;
  const outputPadding = outputPhrase.repeat(Math.ceil(outputBytes / outputPhrase.length)).slice(0, outputBytes);
  const recentPadding = "Recent synthetic work history records the agreed project status and next action. ".repeat(26);
  const handle = await open(importSource, "wx");
  const add = async (payload, role, storedText) => {
    expected.push({ role, bytes: Buffer.byteLength(storedText), sha256: createHash("sha256").update(storedText).digest("hex") });
    await handle.writeFile(`${JSON.stringify({ timestamp, type: "response_item", payload })}\n`);
  };
  try {
    await handle.writeFile(`${JSON.stringify({ timestamp, type: "session_meta",
      payload: { id: "v138-import-runtime", cwd: workspace, timestamp } })}\n`);
    const first = `${importOld} An old source constraint that must not be sent in this limited continuation.`;
    await add({ type: "message", role: "user", content: [{ type: "input_text", text: first }] }, "user", first);
    for (let index = 0; index < importToolCount; index++) {
      const output = `IMPORT_FIXTURE_TOOL_${String(index).padStart(3, "0")}_START\n${outputPadding}\nIMPORT_FIXTURE_TOOL_${String(index).padStart(3, "0")}_END`;
      const stored = `[历史工具记录，仅供阅读]\n[只读历史工具记录] 工具结果\n${output}`;
      assert.ok(Buffer.byteLength(stored) < 8 * 1024 * 1024 && Buffer.byteLength(stored) > 8 * 1024 * 1024 - 10_000);
      await add({ type: "function_call_output", call_id: `import-tool-${index}`, output }, "assistant", stored);
    }
    for (let index = 0; index < importRecentCount; index++) {
      const role = index % 2 ? "assistant" : "user";
      const text = `IMPORT_FIXTURE_RECENT_${String(index).padStart(3, "0")} ${index >= 170 ? importRecent : ""} ${recentPadding}`;
      await add({ type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] }, role, text);
    }
  } finally { await handle.close(); }
  assert.equal(expected.length, importedMessageCount);
  importFixtureBytes = (await stat(importSource)).size;
  assert.ok(importFixtureBytes > 256 * 1024 * 1024, "The actual imported history must exceed 256 MiB");
  importSourceDigest = await fileDigest(importSource);
  return expected;
}

function importedDigest(expected) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const hash = createHash("sha256");
    let count = 0;
    let storedBytes = 0;
    let largeToolOutputs = 0;
    const rows = db.prepare("select id,seq,role,parts_json,created_at from messages where session_id=? and seq<=? order by seq");
    for (const row of rows.iterate(importedSessionId, importedMessageCount)) {
      const parts = JSON.parse(row.parts_json);
      assert.equal(parts.length, 1);
      assert.equal(parts[0].type, "text");
      const text = parts[0].text;
      if (expected) {
        const wanted = expected[count];
        assert.ok(wanted, "The imported history contains an unexpected original message");
        assert.equal(row.role, wanted.role);
        assert.equal(Buffer.byteLength(text), wanted.bytes);
        assert.equal(createHash("sha256").update(text).digest("hex"), wanted.sha256);
      }
      if (text.startsWith("[历史工具记录，仅供阅读]\n[只读历史工具记录] 工具结果\n")) largeToolOutputs++;
      storedBytes += Buffer.byteLength(row.parts_json);
      hash.update(JSON.stringify([row.id, row.seq, row.role, row.parts_json, row.created_at]));
      count++;
    }
    assert.equal(count, importedMessageCount);
    assert.equal(largeToolOutputs, importToolCount);
    assert.ok(storedBytes > 256 * 1024 * 1024);
    const provenance = db.prepare("select value_json from app_settings where key=?").get(`history.import.${importedSessionId}`);
    const value = provenance && JSON.parse(provenance.value_json);
    assert.equal(value?.source, "codex");
    assert.equal(value?.sourceId, "v138-import-runtime");
    assert.equal(value?.sessionId, importedSessionId);
    return { count, storedBytes, largeToolOutputs, sha256: hash.digest("hex") };
  } finally { db.close(); }
}

function clearImportedDerivedCache() {
  assert.equal(child, undefined, "Derived-cache simulation requires the owned application to be stopped");
  const db = new DatabaseSync(databasePath);
  try {
    const result = db.prepare("delete from message_tool_history_cache_v1 where session_id=?").run(importedSessionId);
    assert.equal(Number(result.changes), importedMessageCount, "The source import must initially produce a derived row for every message");
    assert.equal(db.prepare("select count(*) as count from message_tool_history_cache_v1 where session_id=?").get(importedSessionId).count, 0);
  } finally { db.close(); }
}

function importedCheckpoint() {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = db.prepare("select value_json from app_settings where key=?").get(`context.checkpoint.${importedSessionId}`);
    if (!row) return null;
    const value = JSON.parse(row.value_json);
    const anchor = db.prepare("select id from messages where session_id=? and seq=?").get(importedSessionId, value.throughSeq);
    return { throughSeq: value.throughSeq, matchesAnchor: anchor?.id === value.throughId,
      omittedEarlierHistory: value.omittedEarlierHistory === true };
  } finally { db.close(); }
}

async function installStorageProbe() {
  const result = await main.evaluate(`(()=>{const sqlite=process.getBuiltinModule('node:sqlite'),prototype=sqlite.DatabaseSync.prototype;
    const original=prototype.prepare;globalThis.__runtimeStorageProbe={phase:'verify',counts:{verify:{full:0,pages:0},first:{full:0,pages:0},second:{full:0,pages:0}}};
    prototype.prepare=function(sql){const normalized=String(sql).replace(/\\s+/g,' ').trim().toLowerCase();
      const counts=globalThis.__runtimeStorageProbe.counts[globalThis.__runtimeStorageProbe.phase];
      if(normalized==='select * from messages where session_id = ? order by seq asc')counts.full++;
      if(normalized.includes('octet_length(parts_json) as bytes from messages where session_id = ? and seq > ? order by seq asc limit ?'))counts.pages++;
      return original.call(this,sql)};
    const db=new sqlite.DatabaseSync(':memory:');db.exec('create table messages(session_id text,seq integer)');
    db.prepare('select * from messages where session_id = ? order by seq asc').all('synthetic');db.close();
    return globalThis.__runtimeStorageProbe.counts.verify.full})()`);
  assert.equal(result, 1, "The storage instrumentation must observe the full-history query");
}

async function inputEcho() {
  const selector = ".session-search input";
  const value = "runtime probe";
  await renderer.evaluate(`(()=>{const element=document.querySelector(${quote(selector)});if(!element||!element.getClientRects().length)throw new Error('Missing input');element.focus();element.select();return true})()`);
  await renderer.send("Input.insertText", { text: value }, 30_000);
  const echoed = await renderer.evaluate(`document.querySelector(${quote(selector)})?.value===${quote(value)}`, 30_000);
  assert.equal(echoed, true, "The search input did not echo the typed text");
  await renderer.evaluate(`(()=>{const element=document.querySelector(${quote(selector)});element.focus();element.select();return true})()`);
  await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  assert.equal(await renderer.evaluate(`document.querySelector(${quote(selector)})?.value===''`), true);
}

async function measureHeartbeat(phase) {
  const measure = async (operation) => { const started = performance.now(); await operation(); return Math.round(performance.now() - started); };
  const [mainMs, ipcMs, inputMs] = await Promise.all([
    measure(() => main.evaluate("Date.now()")),
    measure(() => renderer.evaluate("window.mingshen.listSessionGroups().then(groups=>groups.length)")),
    measure(inputEcho),
  ]);
  heartbeat.push({ phase, mainMs, ipcMs, inputMs,
    duringSummary: requests.some((entry) => entry.phase === stage && entry.summary) && !requests.some((entry) => entry.phase === stage && !entry.summary) });
  assert.ok(mainMs < 10_000 && ipcMs < 10_000 && inputMs < 10_000, "Application heartbeat took at least ten seconds");
}

async function sendAndMonitor(phase, instruction, answer, afterSubmit) {
  await submitFromComposer(instruction);
  let monitoring = true;
  let monitorError;
  const monitor = (async () => {
    while (monitoring) {
      await measureHeartbeat(phase);
      if (monitoring) await sleep(150);
    }
  })().catch((error) => { monitorError = error; });
  const started = performance.now();
  try {
    if (afterSubmit) await afterSubmit();
    const deadline = Date.now() + 180_000;
    let completed = false;
    while (Date.now() < deadline) {
      if (monitorError) throw monitorError;
      const state = await renderer.evaluate(`(async()=>{const session=await window.mingshen.getSession(${quote(sessionId)});
        const page=await window.mingshen.getSessionMessagePage({sessionId:${quote(sessionId)}});
        return {status:session?.status,answer:JSON.stringify(page.messages).includes(${quote(answer)})}})()`);
      if (state.status === "idle" && state.answer) { completed = true; break; }
      if (state.status === "failed" || state.status === "error" || state.status === "interrupted") throw new Error("The real chat run did not complete");
      await sleep(150);
    }
    assert.ok(completed, "The real chat run did not complete within three minutes");
  } finally {
    monitoring = false;
    await monitor;
  }
  if (monitorError) throw monitorError;
  return Math.round(performance.now() - started);
}

async function selectWorkspaceSession(id) {
  const workspaceKey = workspace.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const group = `[...document.querySelectorAll('.session-group[data-workspace-key]')].find(element=>element.dataset.workspaceKey===${quote(workspaceKey)})`;
  const header = `(${group})?.querySelector('.session-group__header')`;
  await until(`Boolean(${header})`);
  if (await renderer.evaluate(`${header}.getAttribute('aria-expanded')==='false'`)) await renderer.evaluate(`${header}.click();true`);
  const row = `(${group})?.querySelector(${quote(`[data-session-id="${id}"] .session-row`)})`;
  await clickExpression(row);
  await until(`Boolean((${row})?.classList.contains('session-row--selected'))`);
  await until('Boolean(document.querySelector(\'[data-testid="chat-composer-input"]\')?.getClientRects().length)');
}

async function waitForRunStatus(id, wanted, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const state = await renderer.evaluate(`window.mingshen.getSessionRunState(${quote(id)})`, 5000);
    if (wanted.includes(state?.status)) return state;
    await sleep(40);
  }
  throw new Error(`Run did not reach ${wanted.join("/")} during ${stage}`);
}

async function measureDirectoryIpc() {
  const started = performance.now();
  await renderer.evaluate("window.mingshen.listSessionGroups().then(groups=>groups.length)", 5000);
  const elapsed = Math.round(performance.now() - started);
  assert.ok(elapsed < 5000, "Session directory IPC exceeded five seconds");
  return elapsed;
}

async function installCpuStopProbe() {
  await main.evaluate(`(()=>{
    const threads=process.getBuiltinModule('node:worker_threads');
    const path=process.getBuiltinModule('node:path');
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const original=threads.Worker;
    const probe={triggered:false,createdAt:null,onlineAt:null,messageAt:null,exitAt:null,scriptSettledAt:null,
      scriptError:null,threadId:null,rowBytes:null,restore:null};
    const script=${quote(`(()=>{const button=document.querySelector('[data-testid="chat-composer-stop"]');
      const state=globalThis.__runtimeCpuStop={clickedAt:null,visible:Boolean(button&&button.getClientRects().length),
        enabled:Boolean(button&&!button.disabled),directoryStartedAt:null,directorySettledAt:null,directoryError:null};
      if(!state.visible||!state.enabled)throw new Error('Real stop control unavailable');
      state.directoryStartedAt=Date.now();
      void window.mingshen.listSessionGroups().then(()=>{state.directorySettledAt=Date.now()})
        .catch(()=>{state.directoryError='directory IPC failed';state.directorySettledAt=Date.now()});
      button.addEventListener('click',()=>{state.clickedAt=Date.now()},{once:true,capture:true});
      button.click();if(!state.clickedAt)throw new Error('Real stop control did not receive a click');return true})()`)};
    const wrapped=new Proxy(original,{construct(target,args,newTarget){
      const worker=Reflect.construct(target,args,newTarget),data=args[1]?.workerData,rows=data?.rows;
      const matching=data?.kind==='mingshen-tool-history-v1'&&typeof data.databasePath==='string'&&
        path.resolve(data.databasePath).toLowerCase()===path.resolve(${quote(databasePath)}).toLowerCase()&&
        Array.isArray(rows)&&rows.length===1&&rows[0]?.sessionId===${quote(importedSessionId)}&&rows[0]?.bytes>7*1024*1024;
      if(!probe.triggered&&matching){
        const windows=electron.BrowserWindow.getAllWindows().filter(window=>window.webContents.getURL().includes('/renderer/index.html'));
        if(windows.length!==1)throw new Error('CPU probe requires exactly one owned renderer');
        probe.triggered=true;probe.createdAt=Date.now();probe.threadId=worker.threadId;probe.rowBytes=rows[0].bytes;
        worker.once('message',()=>{probe.messageAt=Date.now()});
        worker.once('exit',()=>{probe.exitAt=Date.now()});
        worker.once('online',()=>{
          probe.onlineAt=Date.now();
          void windows[0].webContents.executeJavaScript(script).then(()=>{probe.scriptSettledAt=Date.now()})
            .catch(()=>{probe.scriptError='renderer stop probe failed';probe.scriptSettledAt=Date.now()});
        });
      }
      return worker;
    }});
    probe.restore=()=>{if(threads.Worker===wrapped)threads.Worker=original};
    threads.Worker=wrapped;
    globalThis.__runtimeCpuProbe=probe;return true;
  })()`);
}

async function runImportedScenarios(expected) {
  stage = "import-create";
  await launch();
  const snapshot = await renderer.evaluate(`window.mingshen.scanLocalHistory({sources:['codex'],customPaths:[{source:'codex',path:${quote(importSource)}}]})`, 600_000);
  assert.equal(snapshot.sources[0]?.status, "found");
  assert.equal(snapshot.candidates.length, 1);
  assert.equal(snapshot.candidates[0].messageCount, importedMessageCount);
  const imported = await renderer.evaluate(`window.mingshen.importLocalHistory({scanId:${quote(snapshot.scanId)},candidateIds:[${quote(snapshot.candidates[0].id)}]})`, 600_000);
  assert.equal(imported.imported, 1);
  assert.equal(imported.messageCount, importedMessageCount);
  assert.equal(imported.sessionIds.length, 1);
  importedSessionId = imported.sessionIds[0];
  await renderer.evaluate(`window.mingshen.setProjectMemoryEnabled(${quote(importedSessionId)},false)`);
  importBaselineDigest = importedDigest(expected);
  assert.equal(await fileDigest(importSource), importSourceDigest, "Import must not change the original source file");
  assert.equal(importedCheckpoint(), null);
  record("A genuine Codex scan and import preserves every synthetic message byte-for-byte, including 34 almost-8-MiB read-only tool outputs and the recorded source provenance.");
  await stop();
  clearImportedDerivedCache();
  assert.deepEqual(importedDigest(), importBaselineDigest);
  stage = "import-restart";
  await launch();
  await selectWorkspaceSession(importedSessionId);
  assert.equal(importedCheckpoint(), null);

  stage = "import-cpu-cancel";
  await installCpuStopProbe();
  await submitFromComposer(importCpuInstruction);
  await untilMain('Boolean(globalThis.__runtimeCpuProbe?.triggered)', 180_000);
  await untilMain('Boolean(globalThis.__runtimeCpuProbe?.scriptSettledAt)', 30_000);
  const cpuProbe = await main.evaluate(`(()=>{const p=globalThis.__runtimeCpuProbe;
    return {createdAt:p.createdAt,onlineAt:p.onlineAt,messageAt:p.messageAt,exitAt:p.exitAt,
      scriptError:p.scriptError,threadId:p.threadId,rowBytes:p.rowBytes}})()`);
  importMetrics.cpuWorker = cpuProbe;
  assert.equal(cpuProbe.scriptError, null, "The real stop control must be invoked from the worker probe");
  const cpuUi = await renderer.evaluate('globalThis.__runtimeCpuStop');
  importMetrics.cpuUi = cpuUi;
  assert.ok(cpuUi?.visible && cpuUi?.enabled, "The real stop control must be visible and enabled");
  const cpuStart = cpuUi.clickedAt;
  assert.ok(Number.isFinite(cpuStart));
  assert.ok(Number.isFinite(cpuProbe.onlineAt) && cpuStart >= cpuProbe.onlineAt,
    "Stop must be clicked after the large-row worker goes online");
  assert.ok(cpuProbe.messageAt === null || cpuStart <= cpuProbe.messageAt,
    "The large-row worker must not have returned before the stop click");
  assert.ok(cpuProbe.exitAt === null || cpuStart <= cpuProbe.exitAt,
    "The large-row worker must not have exited before the stop click");
  assert.ok(cpuProbe.threadId > 0 && cpuProbe.rowBytes > 7 * 1024 * 1024);
  const cpuInterrupted = await waitForRunStatus(importedSessionId, ["interrupted"], 5000);
  importMetrics.cpuStopMs = Date.now() - cpuStart;
  assert.ok(importMetrics.cpuStopMs < 5000, "CPU-stage stop settlement exceeded five seconds");
  await until('Boolean(globalThis.__runtimeCpuStop?.directorySettledAt)', 5000);
  const cpuDirectory = await renderer.evaluate('globalThis.__runtimeCpuStop');
  importMetrics.cpuUi = cpuDirectory;
  assert.equal(cpuDirectory.directoryError, null);
  assert.ok(cpuDirectory.directoryStartedAt >= cpuProbe.onlineAt && cpuDirectory.directoryStartedAt <= cpuStart,
    "Directory IPC must start while the large-row worker is active and before cancellation");
  importMetrics.cpuDirectoryIpcMs = cpuDirectory.directorySettledAt - cpuDirectory.directoryStartedAt;
  assert.ok(importMetrics.cpuDirectoryIpcMs < 5000, "Session directory IPC exceeded five seconds during worker scanning");
  await untilMain('Boolean(globalThis.__runtimeCpuProbe?.exitAt)', 5000);
  importMetrics.cpuWorker = await main.evaluate(`(()=>{const p=globalThis.__runtimeCpuProbe;
    return {threadId:p.threadId,rowBytes:p.rowBytes,createdAt:p.createdAt,onlineAt:p.onlineAt,
      messageAt:p.messageAt,exitAt:p.exitAt,clickedAt:${cpuStart}}})()`);
  assert.ok(importMetrics.cpuWorker.exitAt >= cpuStart, "The worker must exit after the stop click");
  assert.ok(cpuInterrupted.runId);
  assert.equal(requests.filter((entry) => entry.phase === stage).length, 0, "CPU cancellation must precede every provider request");
  assert.equal(importedCheckpoint(), null, "Interrupted preparation must not save a compaction checkpoint");
  await main.evaluate('globalThis.__runtimeCpuProbe.restore();true');
  assert.deepEqual(importedDigest(), importBaselineDigest);
  record("While the imported history's large-row worker is online and has not returned, the real stop control interrupts its run and a concurrent directory IPC remains responsive; no provider request or checkpoint is created.");

  stage = "import-gate-cancel";
  await submitFromComposer(importGateInstruction, importCpuInstruction);
  const deadline = Date.now() + 180_000;
  while (!importedSummaryWaiting && Date.now() < deadline) await sleep(40);
  assert.equal(importedSummaryWaiting, true, "The imported summary request must reach the gated provider");
  importMetrics.gateDirectoryIpcMs = await measureDirectoryIpc();
  const parallelStarted = performance.now();
  await selectWorkspaceSession(parallelSessionId);
  await submitFromComposer(parallelInstruction);
  await waitForRunStatus(parallelSessionId, ["completed"], 10_000);
  await until(`document.querySelector('.conversation')?.textContent.includes(${quote(parallelAnswer)})`, 10_000);
  importMetrics.parallelMs = Math.round(performance.now() - parallelStarted);
  assert.ok(importMetrics.parallelMs < 10_000, "An independent session took ten seconds or longer to send and receive");
  assert.equal(importedSummaryClosed, false, "The first session must still wait at the summary gate");
  await selectWorkspaceSession(importedSessionId);
  const stopStarted = performance.now();
  await clickExpression('document.querySelector(\'[data-testid="chat-composer-stop"]\')');
  const gateInterrupted = await waitForRunStatus(importedSessionId, ["interrupted"], 5000);
  importMetrics.gateStopMs = Math.round(performance.now() - stopStarted);
  assert.ok(importMetrics.gateStopMs < 5000, "Summary-stage stop settlement exceeded five seconds");
  assert.ok(gateInterrupted.runId && gateInterrupted.runId !== cpuInterrupted.runId);
  const closeDeadline = Date.now() + 5000;
  while (!importedSummaryClosed && Date.now() < closeDeadline) await sleep(40);
  assert.equal(importedSummaryClosed, true, "Stopping must abort the pending summary request");
  releaseImportedSummary();
  assert.equal(importedCheckpoint(), null, "An interrupted summary must not save a checkpoint");
  assert.equal(requests.filter((entry) => entry.phase === stage && entry.summary).length, 1);
  assert.deepEqual(importedDigest(), importBaselineDigest);
  record("While a summary response is held, another real composer sends and receives normally; stopping the imported run aborts that request without committing a checkpoint.");

  stage = "import-finish";
  const completedStarted = performance.now();
  await submitFromComposer(importFinalInstruction);
  await waitForRunStatus(importedSessionId, ["completed"], 180_000);
  await until(`document.querySelector('.conversation')?.textContent.includes(${quote(importAnswer)})`, 30_000);
  importMetrics.completionMs = Math.round(performance.now() - completedStarted);
  const finalRequests = requests.filter((entry) => entry.phase === stage);
  assert.equal(finalRequests.filter((entry) => entry.summary).length, 1, "Imported first continuation must use exactly one summary request");
  assert.equal(finalRequests.filter((entry) => !entry.summary).length, 1);
  assert.ok(finalRequests.every((entry) => !entry.oldRetained && entry.estimatedTokens <= Math.floor(modelWindow * 0.85)));
  assert.equal(finalRequests.find((entry) => !entry.summary)?.recentRetained, true);
  const finalCheckpoint = importedCheckpoint();
  assert.ok(finalCheckpoint?.matchesAnchor && finalCheckpoint.omittedEarlierHistory, "Checkpoint must record the omitted old history and a valid local anchor");
  assert.deepEqual(importedDigest(), importBaselineDigest);
  assert.equal(await fileDigest(importSource), importSourceDigest);
  importMetrics.checkpoint = finalCheckpoint;
  await capture("imported-continuation");
  record("The imported conversation continues with exactly one bounded summary and one final request, retaining recent context, explicitly recording the omitted old history, and preserving all local originals.");
}

async function cleanupOwnedTemporary(path) {
  const normalized = resolve(path);
  assert.ok(dirname(normalized) === resolve(tmpdir()) && basename(normalized).startsWith("mingshen-v138-runtime-"), "Unsafe cleanup path");
  const script = `const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
    const target=path.resolve(process.argv[1]),root=path.resolve(os.tmpdir());
    if(path.dirname(target)!==root||!path.basename(target).startsWith('mingshen-v138-runtime-'))process.exit(2);
    fs.rm(target,{recursive:true,force:true,maxRetries:0}).then(()=>process.exit(0),error=>process.exit(({EBUSY:3,EPERM:4,EACCES:5})[error.code]||1));`;
  const helper = spawn(process.execPath, ["-e", script, normalized], { windowsHide: true, stdio: "ignore" });
  const ended = new Promise((done) => { helper.once("error", () => done({ code: null, error: true })); helper.once("exit", (code) => done({ code, error: false })); });
  const outcome = await bounded(ended, 10_000);
  if (outcome) return { status: outcome.code === 0 ? "removed" : "retained",
    reason: outcome.error ? "helper-error" : ({ 0: "removed", 2: "unsafe-path", 3: "EBUSY", 4: "EPERM", 5: "EACCES" })[outcome.code] || "helper-failed",
    helperExitCode: outcome.code, temporaryDirectory: basename(normalized) };
  helper.kill();
  if (!await bounded(ended, 5000)) helper.unref();
  return { status: "retained", reason: "helper-timeout", temporaryDirectory: basename(normalized) };
}

function failureDetails(error) {
  const lines = [...String(error?.stack || "").matchAll(/v138-history-runtime-smoke\.mjs:(\d+):(\d+)/g)].map((match) => Number(match[1]));
  return { stage, kind: error?.name === "AssertionError" ? "assertion" : "runtime", lines, lastPassed: passes.at(-1) ?? null };
}

try {
  await Promise.all([home, profile, workspace, evidence].map((path) => mkdir(path, { recursive: true })));
  await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  origin = `http://127.0.0.1:${server.address().port}`;
  stage = "initial-application";
  await launch();
  const createdSessions = await renderer.evaluate(`(async()=>{
    for(const server of await window.mingshen.listMcpServers())if(server.enabled)await window.mingshen.setMcpServerEnabled(server.id,false);
    const provider=await window.mingshen.createProvider({name:'Synthetic runtime provider',baseUrl:${quote(`${origin}/v1`)},
      protocol:'openai_chat_completions',authMode:'bearer',apiKey:${quote(secret)},keyLabel:'Synthetic',neverReveal:true});
    const result=await window.mingshen.createModel({providerId:provider.id,modelId:'runtime-synthetic',displayName:'Synthetic runtime model',
      contextWindow:64000,maxOutputTokens:4096,inputModalities:['text'],outputModalities:['text'],toolCalls:false,
      parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    const model=result.models.find(item=>item.modelId==='runtime-synthetic');if(!model)throw new Error('Synthetic model unavailable');
    const session=await window.mingshen.createSession({title:'Synthetic long conversation',workspacePath:${quote(workspace)},providerId:provider.id,
      modelId:model.id,reasoningLevel:null,permissionMode:'request_approval',executionMode:'host',agentMode:'code'});
    const parallel=await window.mingshen.createSession({title:'Synthetic independent conversation',workspacePath:${quote(workspace)},providerId:provider.id,
      modelId:model.id,reasoningLevel:null,permissionMode:'request_approval',executionMode:'host',agentMode:'code'});
    await window.mingshen.setProjectMemoryEnabled(session.id,false);
    await window.mingshen.setProjectMemoryEnabled(parallel.id,false);
    await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:'simple',defaultLayout:'chat'});
    return {sessionId:session.id,parallelSessionId:parallel.id}})()`);
  sessionId = createdSessions.sessionId;
  parallelSessionId = createdSessions.parallelSessionId;
  await stop();
  stage = "fixture";
  seed();
  record("The IPC-created session contains 5,000 ordinary synthetic messages, with an 8 to 16 MiB original body and a recorded digest.");
  stage = "restart";
  await launch();
  await until('Boolean(document.querySelector(".session-search input")?.getClientRects().length)');
  await installNavigationProbe();
  await selectWorkspaceSession(sessionId);
  await until('Boolean(document.querySelector(\'.conversation [data-message-id="v138-runtime-message-005000"]\'))');
  await installStorageProbe();
  await main.evaluate("globalThis.__runtimeStorageProbe.phase='first';true");
  stage = "first-send";
  await openEarlierPage();
  const firstElapsedMs = await sendAndMonitor("first", firstInstruction, finalFirst);
  await until(`(()=>{const conversation=document.querySelector('.conversation');return Boolean(conversation?.textContent.includes(${quote(firstInstruction)})&&conversation.textContent.includes(${quote(finalFirst)}))})()`);
  assert.equal(await renderer.evaluate(`[...document.querySelectorAll('.conversation-history-controls button')].some(element=>/查看更早的消息|查看较新的消息/.test(element.textContent))`), false,
    "History navigation must not require pagination buttons");
  const firstCheckpoint = observeCheckpoint();
  assert.ok(firstCheckpoint?.matchesAnchor && firstCheckpoint.throughSeq >= 4501, "The first checkpoint must advance across the late constraint");
  assert.ok(firstCheckpoint.firstRetained && firstCheckpoint.lastRetained && firstCheckpoint.firstIdRetained && firstCheckpoint.lastIdRetained,
    "The checkpoint must retain observed constraints and source references");
  const firstRequests = requests.filter((entry) => entry.phase === "first-send");
  assert.ok(firstRequests.filter((entry) => entry.summary).length >= 2 && firstRequests.filter((entry) => entry.summary).length <= 128);
  assert.equal(firstRequests.filter((entry) => !entry.summary).length, 1);
  assert.ok(checkpointObservations.filter((item) => item.matchesAnchor).length >= 2, "Multiple checkpoints must be observed");
  assert.ok(checkpointObservations.every((item, index, all) => item.matchesAnchor && (index === 0 || item.throughSeq > all[index - 1].throughSeq)));
  assert.ok(heartbeat.filter((item) => item.phase === "first" && item.duringSummary).length >= 2, "Heartbeat must be sampled during compaction");
  assert.deepEqual(digestOriginal(), baselineDigest);
  await capture("first-continuation");
  record("A real composer submission from an older page returns to the latest user and assistant messages; multiple summary windows and preserved history remain verified.");
  await main.evaluate("globalThis.__runtimeStorageProbe.phase='second';true");
  stage = "second-send";
  await openEarlierPage();
  await installDelayedSendReceipt();
  const secondElapsedMs = await sendAndMonitor("second", secondInstruction, finalSecond, async () => {
    await untilMain('Boolean(globalThis.__runtimeSendReceipt?.held)', 180_000);
    const deadline = Date.now() + 180_000;
    while (!secondModelWaiting && Date.now() < deadline) await sleep(80);
    assert.equal(secondModelWaiting, true, "The real model request must be waiting before navigation");
    await clickExpression(`document.querySelector(${quote(`.question-nav__marker[aria-controls="message-${firstId}"]`)})`);
    await until(`Boolean(document.querySelector(${quote(`.conversation [data-message-id="${firstId}"]`)}))`);
    await main.evaluate('globalThis.__runtimeSendReceipt.release();true');
    await untilMain('Boolean(globalThis.__runtimeSendReceipt?.released)');
    await until('document.querySelector(\'[data-testid="chat-composer-input"]\')?.value===\'\'');
    await sleep(500);
    assert.equal(await renderer.evaluate(`Boolean(document.querySelector(${quote(`.conversation [data-message-id="${firstId}"]`)}))`), true,
      "A late send receipt must not replace the page chosen by the reader");
    assert.equal(await renderer.evaluate(`Boolean(document.querySelector('.conversation [data-message-id="v138-runtime-message-005000"]'))`), false);
    releaseSecondModel();
  });
  assert.equal(await renderer.evaluate(`Boolean(document.querySelector(${quote(`.conversation [data-message-id="${firstId}"]`)}))`), true,
    "The delayed model response must not pull the reader back to the latest page");
  const secondCheckpoint = observeCheckpoint();
  assert.ok(secondCheckpoint?.matchesAnchor && secondCheckpoint.throughSeq >= firstCheckpoint.throughSeq);
  assert.deepEqual(digestOriginal(), baselineDigest);
  const secondRequests = requests.filter((entry) => entry.phase === "second-send");
  assert.equal(secondRequests.filter((entry) => !entry.summary).length, 1);
  assert.ok(secondRequests.filter((entry) => entry.summary).length <= 4, "The checkpoint should avoid repeating all summary windows");
  assert.ok(secondRequests.reduce((sum, entry) => sum + entry.bytes, 0) < firstRequests.reduce((sum, entry) => sum + entry.bytes, 0) / 3,
    "The second request traffic should be substantially smaller");
  const storage = await main.evaluate("globalThis.__runtimeStorageProbe.counts");
  assert.equal(storage.first.full, 0, "First continuation must not issue the full-history SQL query");
  assert.equal(storage.second.full, 0, "Second continuation must not issue the full-history SQL query");
  assert.ok(storage.first.pages >= 2 && storage.second.pages < storage.first.pages, "The second continuation must read fewer bounded history pages");
  assert.equal(await main.evaluate("globalThis.__runtimeBlockedNetwork"), 0);
  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(exceptions, []);
  await capture("second-continuation");
  record("A reader-selected question survives the delayed send receipt and model response; the next run reuses its checkpoint and preserves the original records.");
  stage = "ordinary-shutdown";
  await stop();
  assert.deepEqual(digestOriginal(), baselineDigest);
  const expectedImported = await createImportedSource();
  await runImportedScenarios(expectedImported);
  assert.equal(await main.evaluate("globalThis.__runtimeBlockedNetwork"), 0);
  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(exceptions, []);
  stage = "shutdown";
  await stop();
  assert.equal(naturalExits, launches);
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    assert.equal(db.prepare("pragma integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
  } finally { db.close(); }
  assert.deepEqual(digestOriginal(), baselineDigest);
  assert.deepEqual(importedDigest(), importBaselineDigest);
  record("All owned application launches exit naturally and the isolated database passes integrity and foreign-key checks.");
  stage = "complete";
  globalThis.__runtimeSmokeMetrics = { firstElapsedMs, secondElapsedMs, firstCheckpoint, secondCheckpoint, storage, imported: importMetrics };
} catch (error) {
  failure = failureDetails(error);
  failureDiagnostics = { navigation: null, pageIpc: null, screenshotCaptured: false };
  try { if (rendererOwned) failureDiagnostics.navigation = await bounded(navigationState(), 4000); } catch {}
  try { if (main) failureDiagnostics.pageIpc = await bounded(main.evaluate('globalThis.__runtimeNavigationProbe?.events??null'), 4000); } catch {}
  try { if (rendererOwned) failureDiagnostics.screenshotCaptured = Boolean(await bounded(capture('failure').then(() => true), 4000)); } catch {}
} finally {
  releaseSecondModel();
  releaseImportedSummary();
  try { await main?.evaluate('globalThis.__runtimeSendReceipt?.release?.();globalThis.__runtimeSendReceipt?.restore?.();true'); } catch {}
  try { await main?.evaluate('globalThis.__runtimeCpuProbe?.restore?.();true'); } catch {}
  try { await main?.evaluate('globalThis.__runtimeNavigationProbe?.restore?.();true'); } catch {}
  try { await stop(); } catch (error) { stopFailure = failureDetails(error); }
  try { server.closeAllConnections(); if (server.listening) await new Promise((done) => server.close(done)); }
  catch { stopFailure ??= { stage, kind: "server-shutdown", lines: [] }; }
  try {
    cleanup = child ? { status: "retained", reason: "electron-still-running", temporaryDirectory: basename(temporary) }
      : await cleanupOwnedTemporary(temporary);
  } catch { cleanup = { status: "retained", reason: "cleanup-check-failed", temporaryDirectory: basename(temporary) }; }
  const success = failure === null && stopFailure === null && naturalExits === launches && stage === "complete";
  const heartbeatMaxima = Object.fromEntries(["first", "second"].map((phase) => {
    const samples = heartbeat.filter((item) => item.phase === phase);
    return [phase, { samples: samples.length, duringSummary: samples.filter((item) => item.duringSummary).length,
      mainMs: samples.length ? Math.max(...samples.map((item) => item.mainMs)) : null,
      ipcMs: samples.length ? Math.max(...samples.map((item) => item.ipcMs)) : null,
      inputMs: samples.length ? Math.max(...samples.map((item) => item.inputMs)) : null }];
  }));
  const result = { success, stage, mode: packagedExecutable ? "packaged" : "source", packagedVerified,
    fixture: { messageCount, messagePartsBytes: fixtureBytes, originalDigest: baselineDigest,
      imported: { messageCount: importedMessageCount, sourceBytes: importFixtureBytes, originalDigest: importBaselineDigest,
        sourceSha256: importSourceDigest, largeToolOutputs: importToolCount } }, passes, screenshots,
    requests, checkpointObservations, heartbeat, heartbeatMaxima, metrics: globalThis.__runtimeSmokeMetrics ?? { imported: importMetrics },
    exceptions, fixtureErrors, navigationObservations, failureDiagnostics, shutdownObservations, cleanup, failure, stopFailure,
    boundaries: ["All profiles, messages, credentials and model responses are synthetic and isolated.",
      "The summary fixture only forwards markers and IDs observed in its input; it does not evaluate model summary quality.",
      "The storage probe observes the exact current full-history SQL and bounded-page SQL in this application's main process.",
      "This measures one synthetic 8 to 16 MiB ordinary conversation and one larger Codex-source import on this machine, not every historical format, hardware configuration or model.",
      "Screenshots require human review; the loopback fixture performs no paid model request or external tool operation."] };
  try {
    const serialized = JSON.stringify(result, null, 2);
    assert.ok(!serialized.includes(secret) && !serialized.includes(temporary) && (!packagedExecutable || !serialized.includes(packagedExecutable)),
      "Evidence must not include credentials or local paths");
    await mkdir(evidence, { recursive: true });
    await writeFile(join(evidence, "result.json"), serialized);
    console.log(JSON.stringify({ success, passes: passes.length, evidence: `.impeccable/review/${basename(evidence)}/result.json`, cleanup }));
  } catch {
    console.error("Unable to write sanitized runtime smoke evidence.");
    process.exitCode = 1;
  }
  if (!success) process.exitCode = 1;
}
