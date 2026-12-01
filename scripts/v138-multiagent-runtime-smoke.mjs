import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createPortServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { experimentalExecutable } from "./experimental-executable.mjs";

const packagedInput = process.env.MSH_SMOKE_PACKAGED_EXE;
assert.ok(!packagedInput || isAbsolute(packagedInput), "MSH_SMOKE_PACKAGED_EXE must be an absolute executable path");
const packagedExecutable = packagedInput ? resolve(packagedInput) : null;
const requireBase = packagedExecutable
  ? "process.getBuiltinModule('path').join(process.resourcesPath,'app.asar','out','main','index.js')"
  : "process.cwd()+'/package.json'";
const temporary = await mkdtemp(join(tmpdir(), "mingshen-v138-multiagent-"));
const home = join(temporary, "home");
const profile = join(temporary, "profile");
const databasePath = join(profile, "mingshen.db");
const evidence = resolve(".impeccable/review", `v138-multiagent-runtime-${Date.now()}`);
const workspace = join(temporary, "workspace");
const secret = `synthetic-${randomUUID()}`;
const passes = [];
const requests = [];
const exceptions = [];
const fixtureErrors = [];
const screenshots = [];
const rounds = new Map();
const gate = new Map();
const gateEvents = [];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const quote = JSON.stringify;
let stage = "setup";
let child;
let childExit;
let main;
let renderer;
let origin;
let sessionId;
let naturalExits = 0;
let verifiedPackagedLaunches = 0;
let packagedArtifactHashes = null;
let rendererOwned = false;
let failure = null;

function record(description) {
  passes.push(description);
  console.log(`PASS ${passes.length}: ${description}`);
}

function toolReply(response, name, args, id) {
  const event = (value) => response.write(`data: ${JSON.stringify(value)}\n\n`);
  event({ choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] });
  event({ choices: [{ delta: {}, finish_reason: "tool_calls" }] });
  response.end("data: [DONE]\n\n");
}

function textReply(response, text) {
  response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: null }] })}\n\n`);
  response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
  response.end("data: [DONE]\n\n");
}

async function fileHash(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      assert.ok(bytes <= 8 * 1024 * 1024, "Synthetic request exceeds fixture budget");
      chunks.push(Buffer.from(chunk));
    }
    assert.equal(new URL(request.url ?? "/", "http://127.0.0.1").pathname, "/v1/chat/completions");
    assert.equal(request.headers.authorization, `Bearer ${secret}`);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const messages = body.messages ?? [];
    assert.ok(Array.isArray(messages), "Provider messages must be an array");
    const wireCalls = new Map();
    const wireResults = new Map();
    for (const message of messages) {
      for (const call of message.tool_calls ?? [])
        wireCalls.set(call.id, (wireCalls.get(call.id) ?? 0) + 1);
      if (message.role === "tool")
        wireResults.set(message.tool_call_id, (wireResults.get(message.tool_call_id) ?? 0) + 1);
    }
    assert.deepEqual([...wireCalls.entries()].sort(), [...wireResults.entries()].sort(), "Each model request must contain paired tool calls and results");
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const childMessage = messages.find((message) => message.role === "user" && /子任务：MULTIAGENT_FIXTURE_CHILD_[AB]/.test(String(message.content ?? "")));
    const actor = childMessage ? /子任务：MULTIAGENT_FIXTURE_CHILD_([AB])/.exec(String(childMessage.content))[1] : "parent";
    const history = JSON.stringify(messages);
    if (!Array.isArray(body.tools) || body.tools.length === 0)
      return textReply(response, "Synthetic multi-agent fixture context. Continue the current task.");
    assert.ok(history.includes("MULTIAGENT_FIXTURE_"), "Fixture marker is required");
    const round = (rounds.get(actor) ?? 0) + 1;
    rounds.set(actor, round);
    const toolResults = messages.filter((message) => message.role === "tool");
    const lastResult = String(toolResults.at(-1)?.content ?? "");
    requests.push({ actor, round, roles: messages.map((message) => message.role), callCount: wireCalls.size, resultCount: wireResults.size, lastResult: lastResult.slice(0, 12000) });
    assert.doesNotMatch(lastResult, /RECOVERY_INSPECTION_REQUIRED|PLAN_CLAIM_CONFLICT|FILE_CONFLICT|COORDINATION_ONLY/i, `${actor} must not hit a spurious protection`);
    const call = (name, args) => toolReply(response, name, args, `${actor}-${round}-${name}`);
    if (actor === "parent" && round <= 2) {
      if (round === 2) assert.match(lastResult, /子 Agent 任务已安排/);
      const label = round === 1 ? "A" : "B";
      return call("spawn_subagent", { agent: "general", label: `Fixture ${label}`, task: `MULTIAGENT_FIXTURE_CHILD_${label}: write ${label.toLowerCase()}.txt and report.`, write_scope: [`${label.toLowerCase()}.txt`] });
    }
    if ((actor === "parent" && round === 3) || (actor !== "parent" && round === 1)) {
      if (actor === "parent") assert.match(lastResult, /子 Agent 任务已安排/);
      assert.equal(gate.has(actor), false, "Only one request per actor may enter the gate");
      gate.set(actor, response);
      gateEvents.push({ actor, at: Date.now(), event: "arrived" });
      if (gate.size === 3) {
        for (const [id, pending] of gate) {
          const filename = id === "parent" ? "c" : id.toLowerCase();
          gateEvents.push({ actor: id, at: Date.now(), event: "released" });
          toolReply(pending, "write_file", { path: `${filename}.txt`, content: `written by ${id}\n` }, `${id}-write`);
        }
      }
      return;
    }
    if (actor !== "parent") {
      assert.equal(round, 2, `${actor} must finish immediately after its file is written`);
      assert.match(lastResult, /已写入|wrote|written/i);
      assert.equal(await readFile(join(workspace, `${actor.toLowerCase()}.txt`), "utf8"), `written by ${actor}\n`);
      return textReply(response, `CHILD_${actor}_COMPLETE`);
    }
    if (round === 4) {
      assert.match(lastResult, /已写入|wrote|written/i);
      assert.equal(await readFile(join(workspace, "c.txt"), "utf8"), "written by parent\n");
      return call("wait_subagents", {});
    }
    assert.equal(round, 5, "Parent must collect both child results and finish");
    assert.match(lastResult, /CHILD_A_COMPLETE/);
    assert.match(lastResult, /CHILD_B_COMPLETE/);
    assert.doesNotMatch(lastResult, /失败|PENDING_SUBAGENTS/);
    return textReply(response, "PARENT_MULTIAGENT_COMPLETE");
  } catch (error) {
    fixtureErrors.push({ stage, message: String(error?.message ?? error) });
    if (!response.headersSent) response.writeHead(500, { "Content-Type": "text/plain" });
    response.end("Synthetic provider rejected the request.");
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
      target = targets.find((item) => item.webSocketDebuggerUrl && (kind === "main" ? item.type === "node" : item.type === "page" && /\/renderer\/index\.html(?:[?#]|$)/.test(item.url)));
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
    if (["Runtime.exceptionThrown", "Inspector.targetCrashed"].includes(message.method)) exceptions.push({ kind, method: message.method });
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new Error(`Inspector ${message.error.message}`));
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
      if (value.exceptionDetails) throw new Error(value.exceptionDetails.exception?.description ?? value.exceptionDetails.text);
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
  throw new Error(`Timed out during ${stage}: ${expression}`);
}

async function click(expression) {
  await until(`Boolean((${expression})?.getClientRects().length&&!(${expression}).disabled)`);
  const point = await renderer.evaluate(`(()=>{const element=${expression};element.scrollIntoView({block:'nearest',inline:'nearest'});const r=element.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,hit=document.elementFromPoint(x,y);return{x,y,reachable:Boolean(hit&&(hit===element||element.contains(hit)))}})()`);
  assert.equal(point.reachable, true, "UI target is not pointer-reachable");
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none", buttons: 0 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", buttons: 0, clickCount: 1 });
}

async function clickText(selector, text) {
  await click(`[...document.querySelectorAll(${quote(selector)})].find(element=>element.getClientRects().length&&!element.disabled&&element.textContent.trim()===${quote(text)})`);
}

async function capture(name) {
  await renderer.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
  const image = await renderer.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(join(evidence, `${name}.png`), Buffer.from(image.data, "base64"));
  screenshots.push(`${name}.png`);
}

async function launch() {
  rendererOwned = false;
  const mainPort = await freePort();
  let rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  const overrides = { HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"),
    ProgramData: join(temporary, "program-data"), TEMP: join(temporary, "child-temp"), TMP: join(temporary, "child-temp"),
    CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"), WORKBUDDY_CONFIG_DIR: join(home, ".workbuddy"),
    ZCODE_HOME: join(home, ".zcode"), CODEX_PLUS_STATE_DIR: join(home, ".codex-plus"), DSH_HOME: join(home, ".dsh"),
    XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"), QODER_CONFIG_DIR: join(home, ".qoder"),
    MSH_EXPERIMENTAL: "1", MSH_USER_DATA_DIR: profile, MSH_DISABLE_AUTO_DEPENDENCIES: "1", MSH_NOTIFICATION_FIXTURE: "1" };
  await Promise.all([overrides.APPDATA, overrides.LOCALAPPDATA, overrides.ProgramData, overrides.TEMP].map((path) => mkdir(path, { recursive: true })));
  const environment = { ...process.env };
  for (const [name, value] of Object.entries(overrides)) {
    for (const key of Object.keys(environment)) if (key.toUpperCase() === name.toUpperCase()) delete environment[key];
    environment[name] = value;
  }
  for (const key of Object.keys(environment)) if (["ELECTRON_RUN_AS_NODE", "ZCODE_DATA_BASE_DIR", "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "OPENCODE_DB", "QODER_PROJECTS_DIR", "QODERCN_CONFIG_DIR", "NODE_PATH", "NODE_OPTIONS"].includes(key.toUpperCase())) delete environment[key];
  const executable = packagedExecutable ?? experimentalExecutable();
  const args = [`--inspect=${mainPort}`, ...(packagedExecutable ? [] : ["."]), `--remote-debugging-port=${rendererPort}`, `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`];
  child = spawn(executable, args, { cwd: packagedExecutable ? dirname(packagedExecutable) : resolve("apps/desktop"), env: environment, windowsHide: true, stdio: "ignore" });
  childExit = new Promise((done) => { child.once("error", () => done({ error: true })); child.once("exit", (code, signal) => done({ code, signal })); });
  main = await connect(mainPort, "main");
  await main.send("Runtime.enable");
  const deadline = Date.now() + 30_000;
  let pid;
  while (Date.now() < deadline && !Number.isSafeInteger(pid)) { pid = await main.evaluate("process.pid"); if (!Number.isSafeInteger(pid)) await sleep(80); }
  assert.equal(pid, child.pid, "Main inspector must belong to the owned process");
  await main.evaluate(`(()=>{globalThis.__blockedNetwork=0;const original=globalThis.fetch;globalThis.fetch=(input,options)=>{const target=new URL(String(input&&typeof input==='object'&&'url' in input?input.url:input));if(target.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));if(target.origin===${quote(origin)})return original(input,options);globalThis.__blockedNetwork++;return Promise.reject(new Error('Blocked by isolated fixture'))};return true})()`);
  renderer = await connect(rendererPort, "renderer");
  await renderer.send("Runtime.enable");
  await renderer.send("Inspector.enable");
  await renderer.send("Page.enable");
  await renderer.send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  await until('Boolean(document.querySelector(".policy-consents")||document.querySelector(".app-shell"))');
  const binding = await main.evaluate(`(()=>{const path=process.getBuiltinModule('path'),fs=process.getBuiltinModule('fs');const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');return{isPackaged:electron.app.isPackaged,userData:electron.app.getPath('userData'),executable:process.execPath,appPath:electron.app.getAppPath(),resourcesPath:process.resourcesPath,archive:fs.existsSync(path.join(process.resourcesPath,'app.asar')),mainInArchive:fs.existsSync(path.join(process.resourcesPath,'app.asar','out','main','index.js'))}})()`);
  const normalized = (value) => resolve(value).replaceAll("\\", "/").toLowerCase();
  assert.equal(normalized(binding.userData), normalized(profile), "Electron must use the isolated profile");
  assert.equal(normalized(binding.executable), normalized(executable), "Inspector must use the requested executable");
  if (packagedExecutable) {
    assert.equal(binding.isPackaged, true, "The inspected app must actually be packaged");
    assert.equal(normalized(binding.resourcesPath), normalized(join(dirname(packagedExecutable), "resources")), "Resources must belong to the requested executable");
    assert.equal(normalized(binding.appPath), normalized(join(binding.resourcesPath, "app.asar")), "The loaded application must be app.asar");
    assert.equal(binding.archive, true, "The packaged app.asar must exist");
    assert.equal(binding.mainInArchive, true, "The packaged main entry must exist inside app.asar");
    verifiedPackagedLaunches++;
  }
  const ownership = `plan-claim-${randomUUID()}`;
  const code = `globalThis.__recoverySmokeOwnership=${quote(ownership)};true`;
  const count = await main.evaluate(`(async()=>{const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');const windows=electron.BrowserWindow.getAllWindows().filter(item=>item.webContents.getURL().includes('/renderer/index.html'));await Promise.all(windows.map(item=>item.webContents.executeJavaScript(${quote(code)})));return windows.length})()`);
  assert.ok(count > 0);
  assert.equal(await renderer.evaluate("globalThis.__recoverySmokeOwnership"), ownership);
  rendererOwned = true;
  if (await renderer.evaluate('Boolean(document.querySelector(".policy-consents"))')) {
    await renderer.evaluate('Promise.resolve(window.mingshen.readPolicy("terms","zh-CN")).catch(()=>null)');
    await sleep(5200);
    await renderer.evaluate('document.querySelectorAll(".policy-consents input").forEach(element=>element.click());true');
    for (const text of ["同意并继续", "开始使用"]) {
      const target = `[...document.querySelectorAll('.policy-dialog button')].find(element=>element.textContent.trim()===${quote(text)}&&!element.disabled)`;
      await until(`Boolean(${target})`);
      await renderer.evaluate(`${target}.click();true`);
    }
    await until('!document.querySelector(".policy-dialog")');
  }
  if (await renderer.evaluate('Boolean(document.querySelector("#update-title"))')) {
    await renderer.evaluate('[...document.querySelectorAll("button")].find(element=>element.textContent.trim()==="稍后再说")?.click();true');
    await until('!document.querySelector("#update-title")');
  }
}

async function stop() {
  if (!child) return;
  const current = child;
  main?.close();
  if (rendererOwned && current.exitCode === null) await renderer?.evaluate('setTimeout(()=>void window.mingshen.desktopAction("quit"),50);true');
  renderer?.close();
  const ended = await Promise.race([childExit, sleep(8000).then(() => null)]);
  if (!ended && current.exitCode === null) { current.kill(); await Promise.race([childExit, sleep(5000)]); throw new Error("Owned Electron required forced termination"); }
  assert.equal(current.exitCode, 0, "Owned Electron must exit naturally");
  naturalExits++;
  child = undefined;
  main = undefined;
  renderer = undefined;
  rendererOwned = false;
}

async function selectSession() {
  const workspaceKey = workspace.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const group = `[...document.querySelectorAll('.session-group[data-workspace-key]')].find(element=>element.dataset.workspaceKey===${quote(workspaceKey)})`;
  const header = `(${group})?.querySelector('.session-group__header')`;
  await until(`Boolean(${header})`);
  if (await renderer.evaluate(`${header}.getAttribute('aria-expanded')==='false'`)) await renderer.evaluate(`${header}.click();true`);
  const row = `(${group})?.querySelector(${quote(`[data-session-id="${sessionId}"] .session-row`)})`;
  await click(row);
  await until(`Boolean((${row})?.classList.contains('session-row--selected'))`);
}

async function sendScenario() {
  await selectSession();
  const selector = '[data-testid="chat-composer-input"]';
  await until(`Boolean(document.querySelector(${quote(selector)})?.getClientRects().length)`);
  await renderer.evaluate(`document.querySelector(${quote(selector)}).focus();true`);
  await renderer.send("Input.insertText", { text: "MULTIAGENT_FIXTURE_PARENT: delegate A and B, write C independently, then collect both results." });
  await click('document.querySelector(\'[data-testid="chat-composer-send"]\')');
}

async function waitFinished() {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const state = await renderer.evaluate(`window.mingshen.getSessionRunState(${quote(sessionId)})`);
    if (state?.runId && ["completed", "failed", "interrupted"].includes(state.status)) return state;
    await sleep(80);
  }
  throw new Error(`Run did not reach a terminal state during ${stage}; gate=${JSON.stringify(gateEvents)}; fixtureErrors=${JSON.stringify(fixtureErrors)}`);
}

function assertPairedMessages(messages, actor) {
  const calls = new Map();
  const results = new Map();
  for (const message of messages) for (const part of message.parts) {
    if (part.type === "tool_call") {
      assert.notEqual(part.name, "resolve_interrupted", `${actor}: must not call interruption recovery`);
      calls.set(part.callId, (calls.get(part.callId) ?? 0) + 1);
    }
    if (part.type === "tool_result") {
      assert.equal(part.isError, false, `${actor}: tool result reported an error: ${part.output}`);
      assert.doesNotMatch(part.output, /RECOVERY_INSPECTION_REQUIRED|PLAN_CLAIM_CONFLICT|FILE_CONFLICT|COORDINATION_ONLY/i);
      results.set(part.callId, (results.get(part.callId) ?? 0) + 1);
    }
  }
  assert.ok(calls.size, `${actor}: saved tool calls must exist`);
  assert.deepEqual([...calls.entries()].sort(), [...results.entries()].sort(), `${actor}: every saved tool call must have exactly its matching result`);
  for (const count of calls.values()) assert.equal(count, 1, `${actor}: a call ID cannot be duplicated`);
}

try {
  await Promise.all([home, profile, evidence, workspace].map((path) => mkdir(path, { recursive: true })));
  if (packagedExecutable) {
    assert.equal(basename(packagedExecutable).toLowerCase(), "mingshenharness.exe", "Provide the unpacked application executable, not an installer");
    assert.ok((await stat(packagedExecutable)).isFile(), "The packaged application must be a file");
    assert.ok((await stat(join(dirname(packagedExecutable), "resources", "app.asar"))).isFile(), "The application archive must be alongside the packaged executable");
    const [executable, asar] = await Promise.all([
      fileHash(packagedExecutable),
      fileHash(join(dirname(packagedExecutable), "resources", "app.asar")),
    ]);
    packagedArtifactHashes = { executable, asar };
  }
  await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  origin = `http://127.0.0.1:${server.address().port}`;
  stage = "initial-application";
  await launch();
  sessionId = await renderer.evaluate(`(async()=>{for(const server of await window.mingshen.listMcpServers())if(server.enabled)await window.mingshen.setMcpServerEnabled(server.id,false);const p=await window.mingshen.createProvider({name:'Synthetic multi-agent provider',baseUrl:${quote(`${origin}/v1`)},protocol:'openai_chat_completions',authMode:'bearer',apiKey:${quote(secret)},keyLabel:'Synthetic',neverReveal:true});const result=await window.mingshen.createModel({providerId:p.id,modelId:'multiagent-synthetic',displayName:'Synthetic multi-agent model',contextWindow:2000000,maxOutputTokens:4096,inputModalities:['text'],outputModalities:['text'],toolCalls:true,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});const model=result.models.find(item=>item.modelId==='multiagent-synthetic');if(!model)throw new Error('Synthetic model unavailable');const session=await window.mingshen.createSession({title:'Synthetic multi-agent collaboration',workspacePath:${quote(workspace)},providerId:p.id,modelId:model.id,reasoningLevel:null,permissionMode:'full_access',executionMode:'host',agentMode:'code'});await window.mingshen.setProjectMemoryEnabled(session.id,false);await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:'simple',defaultLayout:'chat'});return session.id})()`);
  await stop();
  stage = "restart";
  await launch();
  await renderer.evaluate(`globalThis.__multiagentEvents=[];globalThis.__multiagentUnsubscribe=window.mingshen.onRuntimeEvent(event=>{if(['question_required','question_state'].includes(event.type))globalThis.__multiagentEvents.push(event)});true`);
  stage = "disjoint-concurrent-writes";
  await sendScenario();
  const state = await waitFinished();
  assert.equal(state.status, "completed", `Parent run must complete: ${JSON.stringify(state)}`);
  assert.deepEqual([...gate.keys()].sort(), ["A", "B", "parent"]);
  assert.equal(gateEvents.filter((event) => event.event === "arrived").length, 3);
  assert.ok(gateEvents.slice(0, 3).every((event) => event.event === "arrived"), "All three model requests must be pending before any write is issued");
  for (const actor of ["A", "B", "parent"]) {
    const name = actor === "parent" ? "c" : actor.toLowerCase();
    assert.equal(await readFile(join(workspace, `${name}.txt`), "utf8"), `written by ${actor}\n`);
  }
  record("Two child model requests and the parent request were held concurrently, released together, and all three distinct workspace files contain the expected content");
  const children = await renderer.evaluate(`window.mingshen.listSessionPage({parentId:${quote(sessionId)}})`);
  assert.equal(children.sessions.length, 2, "Exactly two real child sessions must be created");
  assert.equal(children.total, 2);
  const allSessions = [{ id: sessionId, actor: "parent" }, ...children.sessions.map((child) => ({ id: child.id, actor: child.title }))];
  for (const item of allSessions) {
    const messages = await renderer.evaluate(`window.mingshen.getSessionMessages(${quote(item.id)})`);
    assertPairedMessages(messages, item.actor);
    if (item.actor === "parent") {
      const parts = messages.flatMap((message) => message.parts);
      assert.ok(parts.some((part) => part.type === "text" && part.text.includes("PARENT_MULTIAGENT_COMPLETE")));
      assert.ok(parts.some((part) => part.type === "tool_call" && part.name === "wait_subagents"));
      assert.ok(parts.some((part) => part.type === "tool_result" && part.output.includes("CHILD_A_COMPLETE") && part.output.includes("CHILD_B_COMPLETE")));
    }
  }
  record("Parent collected both child completions; persisted tool calls and results in all three sessions are paired and error-free");
  const questions = await renderer.evaluate("window.mingshen.getQuestionState().then(state=>state.requests)");
  const questionEvents = await renderer.evaluate("globalThis.__multiagentEvents");
  assert.deepEqual(questions, [], "No question should remain pending");
  assert.deepEqual(questionEvents.filter((event) => event.type === "question_required" || event.state?.requests?.length), [], "No conflict or recovery question may appear during collaboration");
  record("No file conflict, interruption recovery, or other question was presented");
  await capture("multiagent-completed");
  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(exceptions, []);
  assert.equal(await main.evaluate("globalThis.__blockedNetwork"), 0);
  await stop();
  const audited = new DatabaseSync(databasePath, { readOnly: true });
  try {
    assert.equal(audited.prepare("pragma integrity_check").get()?.integrity_check, "ok");
    assert.deepEqual(audited.prepare("pragma foreign_key_check").all(), []);
  } finally { audited.close(); }
  if (packagedExecutable) {
    assert.equal(verifiedPackagedLaunches, 2, "Both launches must verify the packaged application");
    const [executable, asar] = await Promise.all([
      fileHash(packagedExecutable),
      fileHash(join(dirname(packagedExecutable), "resources", "app.asar")),
    ]);
    assert.deepEqual({ executable, asar }, packagedArtifactHashes, "The tested executable and archive must not change during the test");
  }
} catch (error) {
  failure = { stage, message: String(error?.message ?? error), stack: String(error?.stack ?? "") };
  console.error(failure);
} finally {
  if (child) {
    try { await stop(); }
    catch (error) {
      failure ??= { stage: "shutdown", message: String(error?.message ?? error) };
      main?.close(); renderer?.close();
      if (child?.exitCode === null) { child.kill(); await Promise.race([childExit, sleep(5000)]); }
    }
  }
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  const report = { success: !failure, mode: packagedExecutable ? "packaged" : "source", verifiedPackagedLaunches, packagedArtifactHashes, passes, requests, gateEvents, exceptions, fixtureErrors, screenshots, naturalExits, failure,
    cleanup: { status: "retained", reason: "isolated fixture retained for diagnostics", temporaryDirectory: basename(temporary) } };
  await writeFile(join(evidence, "result.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ success: !failure, passes: passes.length, evidence: join(evidence, "result.json"), naturalExits }));
  if (failure) process.exitCode = 1;
}
