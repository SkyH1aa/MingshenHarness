import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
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
const temporary = await mkdtemp(join(tmpdir(), "mingshen-v138-recovery-"));
const home = join(temporary, "home");
const profile = join(temporary, "profile");
const databasePath = join(profile, "mingshen.db");
const evidence = resolve(".impeccable/review", `v138-recovery-runtime-${Date.now()}`);
const cases = ["confirm", "reject", "long", "normal"];
const workspaces = Object.fromEntries(cases.map((name) => [name, join(temporary, name)]));
const secret = `synthetic-${randomUUID()}`;
const passes = [];
const requests = [];
const exceptions = [];
const fixtureErrors = [];
const screenshots = [];
const runs = new Map();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const quote = JSON.stringify;
let stage = "setup";
let child;
let childExit;
let main;
let renderer;
let origin;
let sessionIds = {};
let naturalExits = 0;
let verifiedPackagedLaunches = 0;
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
    const history = JSON.stringify(body.messages ?? []);
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const scenario = [...history.matchAll(/RECOVERY_FIXTURE:([a-z]+)/g)].at(-1)?.[1];
    if (!Array.isArray(body.tools) || body.tools.length === 0)
      return textReply(response, `Synthetic recovery fixture context. ${scenario ? `RECOVERY_FIXTURE:${scenario}` : ""} Continue the current task.`);
    if (!scenario) return textReply(response, "Synthetic fixture");
    assert.ok(cases.includes(scenario), "Unexpected scenario");
    const round = (runs.get(scenario) ?? 0) + 1;
    runs.set(scenario, round);
    const toolResults = (body.messages ?? []).filter((message) => message.role === "tool");
    const lastResult = String(toolResults.at(-1)?.content ?? "");
    requests.push({ scenario, round, roles: (body.messages ?? []).map((message) => message.role), toolCount: body.tools.length, lastResult: lastResult.slice(0, 12000) });
    const call = (name, args) => toolReply(response, name, args, `${scenario}-${round}`);
    if (scenario === "normal") {
      if (round === 1) return call("read_file", { path: "evidence.txt" });
      if (round === 2) {
        assert.match(lastResult, /COMMAND_CLEANUP_UNCONFIRMED/);
        assert.doesNotMatch(lastResult, /RECOVERY_INSPECTION_EVIDENCE/);
        return call("run_command", { command: "exit 7", timeout_ms: 15000 });
      }
      if (round === 3) {
        assert.match(lastResult, /exit_code:\s*7/);
        assert.doesNotMatch(lastResult, /RECOVERY_INSPECTION_REQUIRED/);
        return call("write_file", { path: "normal-result.txt", content: "normal write after failed command\n" });
      }
      assert.equal(round, 4);
      assert.doesNotMatch(lastResult, /RECOVERY_INSPECTION_REQUIRED/);
      return textReply(response, "NORMAL_FIXTURE_COMPLETED");
    }
    if (round === 1) return call("write_file", { path: "blocked-first.txt", content: "must not exist" });
    if (round === 2) {
      assert.match(lastResult, /RECOVERY_INSPECTION_REQUIRED/);
      return call("read_file", { path: "evidence.txt" });
    }
    if (round === 3) {
      assert.match(lastResult, /Synthetic inspection evidence/);
      assert.match(lastResult, new RegExp(`RECOVERY_INSPECTION_EVIDENCE: call_id="${scenario}-2"`));
      return call("write_file", { path: "blocked-second.txt", content: "must not exist" });
    }
    if (round === 4) {
      assert.match(lastResult, /RECOVERY_INSPECTION_REQUIRED/);
      const summary = scenario === "long" ? `LONG_SUMMARY_START ${"长".repeat(3900)}` : "Inspected the synthetic workspace and stopped prior activity.";
      return call("resolve_interrupted", { summary });
    }
    if (round === 5) {
      assert.match(lastResult, scenario === "confirm" ? /Recovery inspected and confirmed/ : /Recovery remains blocked/);
      return call("write_file", { path: "recovery-result.txt", content: `${scenario} after decision\n` });
    }
    assert.equal(round, 6);
    if (scenario === "confirm") assert.doesNotMatch(lastResult, /RECOVERY_INSPECTION_REQUIRED/);
    else assert.match(lastResult, /RECOVERY_INSPECTION_REQUIRED/);
    return textReply(response, `${scenario.toUpperCase()}_FIXTURE_COMPLETED`);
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
  const ownership = `recovery-${randomUUID()}`;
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

async function selectSession(name) {
  const workspaceKey = workspaces[name].replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const group = `[...document.querySelectorAll('.session-group[data-workspace-key]')].find(element=>element.dataset.workspaceKey===${quote(workspaceKey)})`;
  const header = `(${group})?.querySelector('.session-group__header')`;
  await until(`Boolean(${header})`);
  if (await renderer.evaluate(`${header}.getAttribute('aria-expanded')==='false'`)) await renderer.evaluate(`${header}.click();true`);
  const row = `(${group})?.querySelector(${quote(`[data-session-id="${sessionIds[name]}"] .session-row`)})`;
  await click(row);
  await until(`Boolean((${row})?.classList.contains('session-row--selected'))`);
}

async function sendScenario(name) {
  await selectSession(name);
  const selector = '[data-testid="chat-composer-input"]';
  await until(`Boolean(document.querySelector(${quote(selector)})?.getClientRects().length)`);
  await renderer.evaluate(`document.querySelector(${quote(selector)}).focus();true`);
  await renderer.send("Input.insertText", { text: `RECOVERY_FIXTURE:${name} run the synthetic recovery test.` });
  await click('document.querySelector(\'[data-testid="chat-composer-send"]\')');
}

async function holdQuestionDelivery() {
  await main.evaluate(`(()=>{const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');const win=electron.BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('/renderer/index.html'));if(!win)throw new Error('Main renderer not found');const wc=win.webContents,handlers=electron.ipcMain._invokeHandlers,originalSend=wc.send,originalState=handlers.get('question:state');if(typeof originalState!=='function')throw new Error('Question state handler not found');const probe={calls:0,release:null,restore:null};const gate=new Promise(done=>{probe.release=done});wc.send=function(channel,event,...rest){if(channel==='runtime:event'&&['question_state','question_required'].includes(event?.type))return;return originalSend.call(this,channel,event,...rest)};handlers.set('question:state',async function(...args){probe.calls++;await gate;return originalState.apply(this,args)});probe.restore=()=>{wc.send=originalSend;handlers.set('question:state',originalState);probe.release()};globalThis.__recoveryDelivery=probe;return true})()`);
}

async function releaseQuestionDelivery() {
  await main.evaluate("globalThis.__recoveryDelivery.restore();true");
}

async function waitFinished(name, acceptable) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const state = await renderer.evaluate(`window.mingshen.getSessionRunState(${quote(sessionIds[name])})`);
    if (acceptable.includes(state?.status)) return state;
    await sleep(80);
  }
  throw new Error(`Run did not reach ${acceptable.join("/")} during ${stage}`);
}

async function chooseRecovery(name, label) {
  await until('Boolean(document.querySelector(\'.question-panel[aria-label="恢复核实"]\'))');
  const requestsNow = await renderer.evaluate("window.mingshen.getQuestionState().then(state=>state.requests)");
  const current = requestsNow.find((request) => request.sessionId === sessionIds[name]);
  assert.equal(current?.kind, "recovery");
  assert.ok(current.question.length <= 2000);
  if (name === "long") assert.ok(current.question.includes("LONG_SUMMARY_START"));
  await capture(`recovery-${name}`);
  await click(`[...document.querySelectorAll('.question-panel .question-option')].find(element=>element.querySelector('strong')?.textContent.trim()===${quote(label)})`);
  await clickText(".question-panel button", "提交回答");
}

function setting(key) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try { const row = db.prepare("select value_json from app_settings where key=?").get(key); return row ? JSON.parse(row.value_json) : null; }
  finally { db.close(); }
}

try {
  await Promise.all([home, profile, evidence, ...Object.values(workspaces)].map((path) => mkdir(path, { recursive: true })));
  if (packagedExecutable) {
    assert.equal(basename(packagedExecutable).toLowerCase(), "mingshenharness.exe", "Provide the unpacked application executable, not an installer");
    assert.ok((await stat(packagedExecutable)).isFile(), "The packaged application must be a file");
    assert.ok((await stat(join(dirname(packagedExecutable), "resources", "app.asar"))).isFile(), "The application archive must be alongside the packaged executable");
  }
  for (const name of cases) await writeFile(join(workspaces[name], "evidence.txt"), "Synthetic inspection evidence\nCOMMAND_CLEANUP_UNCONFIRMED\nMCP_OUTCOME_UNCERTAIN\nCONTAINER_CLEANUP_UNCONFIRMED\nEXTENSION_OUTCOME_UNCERTAIN\n");
  await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  origin = `http://127.0.0.1:${server.address().port}`;
  stage = "initial-application";
  await launch();
  sessionIds = await renderer.evaluate(`(async()=>{for(const server of await window.mingshen.listMcpServers())if(server.enabled)await window.mingshen.setMcpServerEnabled(server.id,false);const p=await window.mingshen.createProvider({name:'Synthetic recovery provider',baseUrl:${quote(`${origin}/v1`)},protocol:'openai_chat_completions',authMode:'bearer',apiKey:${quote(secret)},keyLabel:'Synthetic',neverReveal:true});const result=await window.mingshen.createModel({providerId:p.id,modelId:'recovery-synthetic',displayName:'Synthetic recovery model',contextWindow:2000000,maxOutputTokens:4096,inputModalities:['text'],outputModalities:['text'],toolCalls:true,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});const model=result.models.find(item=>item.modelId==='recovery-synthetic');if(!model)throw new Error('Synthetic model unavailable');const ids={};for(const [name,workspacePath] of Object.entries(${quote(workspaces)})){const session=await window.mingshen.createSession({title:'Synthetic '+name,workspacePath,providerId:p.id,modelId:model.id,reasoningLevel:null,permissionMode:'full_access',executionMode:'host',agentMode:'code'});ids[name]=session.id;await window.mingshen.setProjectMemoryEnabled(session.id,false)}await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:'simple',defaultLayout:'chat'});return ids})()`);
  await stop();
  stage = "seed-recovery";
  const db = new DatabaseSync(databasePath);
  try {
    db.exec("pragma foreign_keys = on; begin immediate");
    const put = db.prepare("insert into app_settings(key,value_json,updated_at) values(?,?,?) on conflict(key) do update set value_json=excluded.value_json,updated_at=excluded.updated_at");
    const run = db.prepare("insert into runtime_runs(id,session_id,status,source,created_at,started_at,updated_at,completed_at,terminal_reason) values(?,?,'interrupted','desktop',?,?,?,?,?)");
    const timestamp = "2025-01-01T00:00:00.000Z";
    for (const name of ["confirm", "reject", "long"]) {
      const sessionId = sessionIds[name];
      const runId = `prior-${name}`;
      db.prepare("update sessions set status='interrupted' where id=?").run(sessionId);
      run.run(runId, sessionId, timestamp, timestamp, timestamp, timestamp, "Synthetic interrupted run");
      put.run(`workbench.checkpoint.${sessionId}`, JSON.stringify({ runId, state: "interrupted", updatedAt: timestamp, lastSafeTool: null, lastSafeCallId: null, completedTools: 0, uncertainTools: [{ callId: "synthetic-prior-side-effect", name: "write_file", state: "executing" }] }), timestamp);
      put.run(`workbench.recovery.${sessionId}`, JSON.stringify({ uncertain: ["synthetic-prior-side-effect"] }), timestamp);
      const key = `workbench.writerBarrier.${createHash("sha256").update(resolve(workspaces[name]).toLowerCase()).digest("hex")}`;
      put.run(key, JSON.stringify({ sessionId, runId, owners: [{ sessionId, runId }], updatedAt: timestamp }), timestamp);
    }
    db.exec("commit");
    assert.equal(db.prepare("pragma integrity_check").get()?.integrity_check, "ok");
    assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
  } catch (error) {
    try { db.exec("rollback"); } catch {}
    throw error;
  } finally { db.close(); }
  stage = "restart";
  await launch();
  for (const name of cases) {
    stage = name;
    if (name === "confirm") await holdQuestionDelivery();
    await sendScenario(name);
    if (name === "confirm") {
      await until(`window.mingshen.getSessionRunState(${quote(sessionIds[name])}).then(state=>state?.status==='waiting_user')`);
      await until("Boolean(document.querySelector('.approval-submission'))");
      const before = await main.evaluate("globalThis.__recoveryDelivery.calls");
      await clickText(".approval-submission button", "刷新请求");
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && await main.evaluate("globalThis.__recoveryDelivery.calls") <= before) await sleep(50);
      assert.ok(await main.evaluate("globalThis.__recoveryDelivery.calls") > before, "Manual refresh must request authoritative question state");
      await capture("waiting-user-request-refresh");
      await releaseQuestionDelivery();
      record("A missing waiting_user question exposes a refresh control and restores the host question snapshot");
    }
    if (name !== "normal") await chooseRecovery(name, name === "confirm" ? "继续执行" : "保持暂停");
    await waitFinished(name, name === "confirm" || name === "normal" ? ["completed"] : ["failed", "interrupted"]);
    assert.equal(runs.get(name), name === "normal" ? 4 : 6, `${name} fixture must finish all model rounds`);
    const exists = async (path) => readFile(path, "utf8").then(() => true, (error) => { if (error.code === "ENOENT") return false; throw error; });
    if (name !== "normal") {
      assert.equal(await exists(join(workspaces[name], "blocked-first.txt")), false);
      assert.equal(await exists(join(workspaces[name], "blocked-second.txt")), false);
      assert.equal(await exists(join(workspaces[name], "recovery-result.txt")), name === "confirm");
      assert.equal(Boolean(setting(`workbench.recovery.${sessionIds[name]}`)), name !== "confirm");
      record(`${name}: host-verified reads, confirmation choice, protected writes and persisted barrier behaved correctly`);
    } else {
      assert.equal(await readFile(join(workspaces[name], "normal-result.txt"), "utf8"), "normal write after failed command\n");
      assert.equal(setting(`workbench.recovery.${sessionIds[name]}`), null);
      record("Marker text in a real file and a confirmed nonzero PowerShell command do not create recovery protection");
    }
  }
  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(exceptions, []);
  assert.equal(await main.evaluate("globalThis.__blockedNetwork"), 0);
  await stop();
  if (packagedExecutable) assert.equal(verifiedPackagedLaunches, 2, "Both launches must verify the packaged application");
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
  const report = { success: !failure, mode: packagedExecutable ? "packaged" : "source", verifiedPackagedLaunches, passes, requests, exceptions, fixtureErrors, screenshots, naturalExits, failure,
    cleanup: { status: "retained", reason: "isolated fixture retained for diagnostics", temporaryDirectory: basename(temporary) } };
  await writeFile(join(evidence, "result.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ success: !failure, passes: passes.length, evidence: join(evidence, "result.json"), naturalExits }));
  if (failure) process.exitCode = 1;
}
