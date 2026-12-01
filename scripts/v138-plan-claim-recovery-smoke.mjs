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
const temporary = await mkdtemp(join(tmpdir(), "mingshen-v138-plan-claim-"));
const home = join(temporary, "home");
const profile = join(temporary, "profile");
const databasePath = join(profile, "mingshen.db");
const evidence = resolve(".impeccable/review", `v138-plan-claim-recovery-${Date.now()}`);
const cases = ["auto", "confirm", "reject", "unchecked"];
const workspaces = Object.fromEntries(cases.map((name) => [name, join(temporary, name)]));
const secret = `synthetic-${randomUUID()}`;
const passes = [];
const requests = [];
const exceptions = [];
const fixtureErrors = [];
const screenshots = [];
const observedClaims = [];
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
let packagedArtifactHashes = null;
let rendererOwned = false;
let failure = null;

function record(description) {
  passes.push(description);
  console.log(`PASS ${passes.length}: ${description}`);
}

function claimRow(name) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return db.prepare("select id, status, owner_run_id, claim_version from plan_step_claims where id = ?")
      .get(`claim-${name}`);
  } finally {
    db.close();
  }
}

async function assertReleasedPending(name) {
  const state = await renderer.evaluate(`window.mingshen.getWorkbench(${quote(sessionIds[name])})`);
  const previous = claimRow(name);
  assert.equal(previous?.status, "released", `${name}: the old claim must be released`);
  assert.equal(previous.owner_run_id, `prior-${name}`);
  assert.ok(previous.claim_version > 1, `${name}: recovery must advance the claim version`);
  assert.equal(state.plan.steps.find((step) => step.id === `step-${name}`)?.status, "pending");
  assert.equal(state.plan.activeClaims?.some((claim) => claim.stepId === `step-${name}`) ?? false, false);
  const pendingQuestions = await renderer.evaluate("window.mingshen.getQuestionState().then(state=>state.requests)");
  assert.equal(pendingQuestions.some((request) => request.sessionId === sessionIds[name]), false);
  observedClaims.push({ scenario: name, oldClaimStatus: previous.status, stepStatus: "pending" });
}

async function assertStillBlocked(name) {
  const state = await renderer.evaluate(`window.mingshen.getWorkbench(${quote(sessionIds[name])})`);
  const previous = claimRow(name);
  assert.equal(previous?.status, "stale", `${name}: the old claim must remain protected`);
  assert.equal(state.plan.steps.find((step) => step.id === `step-${name}`)?.status, "in_progress");
  assert.ok(state.plan.activeClaims?.some((claim) => claim.id === `claim-${name}` && claim.status === "stale"));
  assert.ok(setting(`workbench.recovery.${sessionIds[name]}`), `${name}: the recovery barrier must remain`);
  observedClaims.push({ scenario: name, oldClaimStatus: previous.status, stepStatus: "in_progress" });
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
    const history = JSON.stringify(body.messages ?? []);
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const scenario = [...history.matchAll(/PLAN_CLAIM_FIXTURE:([a-z]+)/g)].at(-1)?.[1];
    if (!Array.isArray(body.tools) || body.tools.length === 0)
      return textReply(response, `Synthetic claim fixture context. ${scenario ? `PLAN_CLAIM_FIXTURE:${scenario}` : ""} Continue the current task.`);
    if (!scenario) return textReply(response, "Synthetic fixture");
    assert.ok(cases.includes(scenario), "Unexpected scenario");
    const round = (runs.get(scenario) ?? 0) + 1;
    runs.set(scenario, round);
    const toolResults = (body.messages ?? []).filter((message) => message.role === "tool");
    const lastResult = String(toolResults.at(-1)?.content ?? "");
    requests.push({ scenario, round, roles: (body.messages ?? []).map((message) => message.role), toolCount: body.tools.length, lastResult: lastResult.slice(0, 12000) });
    const call = (name, args) => toolReply(response, name, args, `${scenario}-${round}`);
    if (round === 1)
      return call("review_plan", { revision: 1, action: "keep", reason: "Continue the existing synthetic task." });
    if (round === 2) {
      assert.doesNotMatch(lastResult, /PLAN_CLAIM_CONFLICT|PLAN_REVIEW_REQUIRED|RECOVERY_INSPECTION_REQUIRED/);
      if (scenario === "auto") {
        await assertReleasedPending(scenario);
        return call("begin_plan_step", { step_id: `step-${scenario}` });
      }
      if (scenario === "unchecked")
        return call("resolve_interrupted", { summary: "No inspection was actually performed." });
      return call("read_file", { path: "evidence.txt" });
    }
    if (scenario === "unchecked") {
      if (round === 3) {
        assert.match(lastResult, /RECOVERY_INSPECTION_REQUIRED/);
        await assertStillBlocked(scenario);
        return call("write_file", { path: "result.txt", content: "must not exist\n" });
      }
      assert.equal(round, 4);
      assert.match(lastResult, /RECOVERY_INSPECTION_REQUIRED|PLAN_CLAIM_CONFLICT/);
      await assertStillBlocked(scenario);
      return textReply(response, "UNCHECKED_FIXTURE_COMPLETED");
    }
    if (scenario !== "auto" && round === 3) {
      assert.match(lastResult, /Synthetic inspection evidence/);
      assert.match(lastResult, new RegExp(`RECOVERY_INSPECTION_EVIDENCE: call_id="${scenario}-2"`));
      return call("resolve_interrupted", { summary: "Inspected the synthetic workspace and confirmed prior activity has stopped." });
    }
    if (scenario === "reject") {
      if (round === 4) {
        assert.match(lastResult, /Recovery remains blocked/);
        await assertStillBlocked(scenario);
        return call("write_file", { path: "result.txt", content: "must not exist\n" });
      }
      assert.equal(round, 5);
      assert.match(lastResult, /RECOVERY_INSPECTION_REQUIRED|PLAN_CLAIM_CONFLICT/);
      await assertStillBlocked(scenario);
      return textReply(response, "REJECT_FIXTURE_COMPLETED");
    }
    if (scenario === "confirm" && round === 4) {
      assert.match(lastResult, /Recovery inspected and confirmed/);
      await assertReleasedPending(scenario);
      return call("write_file", { path: "prior-effect.txt", content: "Previously committed synthetic output\n" });
    }
    if (scenario === "confirm" && round === 5) {
      assert.match(lastResult, /NOT replayed/);
      assert.equal(await readFile(join(workspaces[scenario], "prior-effect.txt"), "utf8"), "Previously committed synthetic output\n");
      return call("begin_plan_step", { step_id: `step-${scenario}` });
    }
    const beginRound = scenario === "auto" ? 2 : 5;
    if (round === beginRound + 1) {
      assert.doesNotMatch(lastResult, /PLAN_CLAIM_CONFLICT|PLAN_CLAIM_RECOVERY_REQUIRED|RECOVERY_INSPECTION_REQUIRED/);
      const state = await renderer.evaluate(`window.mingshen.getWorkbench(${quote(sessionIds[scenario])})`);
      assert.equal(state.plan.steps.find((item) => item.id === `step-${scenario}`)?.status, "in_progress");
      assert.ok(state.plan.activeClaims?.some((claim) => claim.stepId === `step-${scenario}` && claim.status === "active" && claim.ownerRunId !== `prior-${scenario}`));
      return call("write_file", { path: "result.txt", content: `${scenario} resumed after recovery\n` });
    }
    if (round === beginRound + 2) {
      assert.doesNotMatch(lastResult, /RECOVERY_INSPECTION_REQUIRED|PLAN_CLAIM_CONFLICT/);
      assert.equal(await readFile(join(workspaces[scenario], "result.txt"), "utf8"), `${scenario} resumed after recovery\n`);
      return call("update_todos", { todos: [{ id: `step-${scenario}`, content: `Synthetic ${scenario} step`, status: "completed", priority: "medium" }] });
    }
    assert.equal(round, beginRound + 3);
    assert.doesNotMatch(lastResult, /PLAN_CLAIM_CONFLICT|RECOVERY_INSPECTION_REQUIRED/);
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
  await renderer.send("Input.insertText", { text: `PLAN_CLAIM_FIXTURE:${name} continue the existing synthetic task.` });
  await click('document.querySelector(\'[data-testid="chat-composer-send"]\')');
}

async function waitFinished(name, acceptable) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const state = await renderer.evaluate(`window.mingshen.getSessionRunState(${quote(sessionIds[name])})`);
    if (state?.runId && state.runId !== `prior-${name}` && acceptable.includes(state.status)) return state;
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
  assert.match(current.question, /未完成步骤返回待办，不标成完成/);
  assert.match(current.question, /不重放已确认工具/);
  assert.match(current.question, /仅检查文件不能证明进程已经停止/);
  await capture(`plan-claim-${name}`);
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
    const [executable, asar] = await Promise.all([
      fileHash(packagedExecutable),
      fileHash(join(dirname(packagedExecutable), "resources", "app.asar")),
    ]);
    packagedArtifactHashes = { executable, asar };
  }
  for (const name of cases) {
    await writeFile(join(workspaces[name], "evidence.txt"), "Synthetic inspection evidence\n");
    await writeFile(join(workspaces[name], "prior-effect.txt"), "Previously committed synthetic output\n");
  }
  await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  origin = `http://127.0.0.1:${server.address().port}`;
  stage = "initial-application";
  await launch();
  sessionIds = await renderer.evaluate(`(async()=>{for(const server of await window.mingshen.listMcpServers())if(server.enabled)await window.mingshen.setMcpServerEnabled(server.id,false);const p=await window.mingshen.createProvider({name:'Synthetic plan claim provider',baseUrl:${quote(`${origin}/v1`)},protocol:'openai_chat_completions',authMode:'bearer',apiKey:${quote(secret)},keyLabel:'Synthetic',neverReveal:true});const result=await window.mingshen.createModel({providerId:p.id,modelId:'claim-synthetic',displayName:'Synthetic plan claim model',contextWindow:2000000,maxOutputTokens:4096,inputModalities:['text'],outputModalities:['text'],toolCalls:true,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});const model=result.models.find(item=>item.modelId==='claim-synthetic');if(!model)throw new Error('Synthetic model unavailable');const ids={};for(const [name,workspacePath] of Object.entries(${quote(workspaces)})){const session=await window.mingshen.createSession({title:'Synthetic '+name,workspacePath,providerId:p.id,modelId:model.id,reasoningLevel:null,permissionMode:'full_access',executionMode:'host',agentMode:'code'});ids[name]=session.id;await window.mingshen.setProjectMemoryEnabled(session.id,false)}await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:'simple',defaultLayout:'chat'});return ids})()`);
  await stop();
  stage = "seed-isolated-claims";
  const db = new DatabaseSync(databasePath);
  try {
    db.exec("pragma foreign_keys = on; begin immediate");
    const put = db.prepare("insert into app_settings(key,value_json,updated_at) values(?,?,?) on conflict(key) do update set value_json=excluded.value_json,updated_at=excluded.updated_at");
    const run = db.prepare("insert into runtime_runs(id,session_id,status,source,created_at,started_at,updated_at,completed_at,terminal_reason) values(?,?,'interrupted','desktop',?,?,?,?,?)");
    const generation = db.prepare("insert into plan_generations(session_id,generation,updated_at) values(?,1,?) on conflict(session_id) do update set generation=1,updated_at=excluded.updated_at");
    const todo = db.prepare("insert into session_todos(session_id,id,content,status,priority,updated_at) values(?,?,?,'in_progress','medium',?)");
    const claim = db.prepare("insert into plan_step_claims(id,session_id,generation,step_id,owner_session_id,owner_run_id,agent_profile_id,status,lease_until,heartbeat_at,attempt,revision,claim_version,summary,evidence_json,created_at,updated_at,completed_at) values(?,?,1,?,?,?,'mingshen','stale',?,?,1,1,1,?,'[]',?,?,null)");
    const timestamp = "2025-01-01T00:00:00.000Z";
    for (const name of cases) {
      const sessionId = sessionIds[name];
      const stepId = `step-${name}`;
      const ownerRunId = `prior-${name}`;
      const uncertain = name !== "auto";
      db.prepare("update sessions set status='interrupted' where id=?").run(sessionId);
      run.run(ownerRunId, sessionId, timestamp, timestamp, timestamp, timestamp, "Synthetic interrupted run");
      generation.run(sessionId, timestamp);
      todo.run(sessionId, stepId, `Synthetic ${name} step`, timestamp);
      put.run(`workbench.plan.${sessionId}`, JSON.stringify({ revision: 1, generation: 1, paused: false, reviewRequired: false, order: [stepId], breakpoints: [], dependencies: { [stepId]: [] }, updatedAt: timestamp }), timestamp);
      put.run(`workbench.checkpoint.${sessionId}`, JSON.stringify({ runId: ownerRunId, state: "interrupted", updatedAt: timestamp, lastSafeTool: null, lastSafeCallId: null, completedTools: 0, uncertainTools: uncertain ? [{ callId: `prior-write-${name}`, name: "write_file", state: "executing" }] : [] }), timestamp);
      claim.run(`claim-${name}`, sessionId, stepId, sessionId, ownerRunId, timestamp, timestamp, "Synthetic interrupted owner", timestamp, timestamp);
      if (uncertain) {
        const priorFingerprint = createHash("sha256").update("write_file").update(JSON.stringify({ content: "Previously committed synthetic output\n", path: "prior-effect.txt" })).digest("hex");
        put.run(`workbench.ledger.${sessionId}`, JSON.stringify([{ callId: `confirmed-write-${name}`, fingerprint: priorFingerprint, output: "Synthetic prior result", isError: false }]), timestamp);
        put.run(`workbench.recovery.${sessionId}`, JSON.stringify({ uncertain: [`prior-write-${name}`] }), timestamp);
        const key = `workbench.writerBarrier.${createHash("sha256").update(resolve(workspaces[name]).toLowerCase()).digest("hex")}`;
        put.run(key, JSON.stringify({ sessionId, runId: ownerRunId, owners: [{ sessionId, runId: ownerRunId }], updatedAt: timestamp }), timestamp);
      }
    }
    db.exec("commit");
    for (const name of cases) {
      const seeded = db.prepare("select status, owner_run_id from plan_step_claims where id=?").get(`claim-${name}`);
      const seededStep = db.prepare("select status from session_todos where session_id=? and id=?").get(sessionIds[name], `step-${name}`);
      assert.equal(seeded?.status, "stale");
      assert.equal(seeded.owner_run_id, `prior-${name}`);
      assert.equal(seededStep?.status, "in_progress");
    }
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
    await sendScenario(name);
    if (name === "confirm" || name === "reject")
      await chooseRecovery(name, name === "confirm" ? "继续执行" : "保持暂停");
    await waitFinished(name, name === "auto" || name === "confirm" ? ["completed"] : ["failed", "interrupted"]);
    assert.equal(runs.get(name), { auto: 5, confirm: 8, reject: 5, unchecked: 4 }[name], `${name} fixture must finish all model rounds`);
    const exists = async (path) => readFile(path, "utf8").then(() => true, (error) => { if (error.code === "ENOENT") return false; throw error; });
    const expectedWrite = name === "auto" || name === "confirm";
    assert.equal(await exists(join(workspaces[name], "result.txt")), expectedWrite);
    assert.equal(await readFile(join(workspaces[name], "prior-effect.txt"), "utf8"), "Previously committed synthetic output\n");
    assert.equal(Boolean(setting(`workbench.recovery.${sessionIds[name]}`)), !expectedWrite);
    assert.equal(claimRow(name)?.status, expectedWrite ? "released" : "stale");
    const questions = await renderer.evaluate("window.mingshen.getQuestionState().then(state=>state.requests)");
    assert.equal(questions.some((request) => request.sessionId === sessionIds[name]), false);
    record(`${name}: old claim, actual written file, prior output and recovery barrier matched the selected flow`);
  }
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
  const report = { success: !failure, mode: packagedExecutable ? "packaged" : "source", verifiedPackagedLaunches, packagedArtifactHashes, passes, requests, observedClaims, exceptions, fixtureErrors, screenshots, naturalExits, failure,
    cleanup: { status: "retained", reason: "isolated fixture retained for diagnostics", temporaryDirectory: basename(temporary) } };
  await writeFile(join(evidence, "result.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ success: !failure, passes: passes.length, evidence: join(evidence, "result.json"), naturalExits }));
  if (failure) process.exitCode = 1;
}
