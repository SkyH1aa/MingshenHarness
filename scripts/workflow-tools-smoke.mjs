import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as portServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { acceptPolicies, assertFixtureAppPath, isolatedEnvironment } from "./desktop-smoke-fixture.mjs";
import { experimentalExecutable } from "./experimental-executable.mjs";

const temporary = await mkdtemp(join(tmpdir(), "mingshen-workflow-tools-"));
const project = join(temporary, "project");
const evidence = resolve(".impeccable/review", `v134-workflow-tools-${Date.now()}`);
const profile = join(temporary, "profile");
const executable = experimentalExecutable();
const appPath = resolve("apps/desktop");
const q = JSON.stringify;
const passed = [], requests = [], exceptions = [], screenshots = [], serviceErrors = [], approvals = [], workerIntervals = [];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let child, main, renderer, session, model, provider;
let maxConcurrentWorkers = 0, concurrentWorkers = 0;
let holdPlanning = false;
let holdDraft = false;
let stage = "fixture setup";
let exited, outcome, failure, identity, startupIdentity, pausedFrameId, rendererNonce;
let startupVerified = false, mainVerified = false, rendererVerified = false;
let mainPaused = false, networkGuardInstalled = false, complete = false, temporaryRemoved = false;
let workerDebuggerFailure;
const workerDebugger = { enabled: false, resumed: [] };

const suggestions = {
  suggestions: [
    {
      title: "Strengthen regression coverage",
      summary: "Add focused boundary and integration checks for the actual project workflow.",
      rationale: "The repository contains a working baseline and needs evidence for future changes.",
      steps: ["Inspect current tests and ownership", "Add checks for uncovered boundary conditions"],
      risks: ["Avoid tests that only mirror the implementation"],
      verification: ["Run the targeted regression suite and inspect its actual output"],
    },
    {
      title: "Improve operational documentation",
      summary: "Document setup, failure recovery and supported deployment prerequisites for maintainers.",
      rationale: "Clear operational guidance reduces recovery time without changing production code.",
      steps: ["Review the existing README and runtime entry", "Write concrete startup and recovery steps"],
      risks: ["Do not claim integrations that were not exercised"],
      verification: ["Check every documented command and local link"],
    },
    {
      title: "Measure the user workflow",
      summary: "Measure repeated project actions before making a targeted performance improvement.",
      rationale: "The next performance decision should come from observed workflow latency and limits.",
      steps: ["Identify the slowest repeated action", "Capture a reproducible local measurement"],
      risks: ["Keep private user content out of the measurements"],
      verification: ["Compare repeatable before and after measurements"],
    },
  ],
};

function finish(response, text, output = []) {
  if (response.destroyed) return;
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  if (text) response.write(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: text })}\n\n`);
  response.end(`data: ${JSON.stringify({ type: "response.completed", response: {
    status: "completed", output, usage: { input_tokens: 500, output_tokens: 120, total_tokens: 620 },
  } })}\n\n`);
}

const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    const instructions = body.instructions || "";
    const input = body.input || [];
    const userText = input.filter((item) => item.role === "user").map((item) => JSON.stringify(item.content)).join("\n");
    const calls = input.filter((item) => item.type === "function_call");
    const has = (name) => calls.some((item) => item.name === name);
    const tool = (name, args) => ({ type: "function_call", name, call_id: `fixture-${requests.length}-${name}`, arguments: JSON.stringify(args) });
    requests.push({ url: request.url, body, at: Date.now() });
    if (instructions.includes("[PROJECT_MEMORY_SUMMARY]")) {
      assert.deepEqual(body.tools ?? [], []);
      return finish(response, "The isolated project workflow was inspected through explicit local fixtures. Draft refinement preserved the supplied intent, temporary guidance applied only to its accepted turn, and repository evidence informed the next planning choices. Verification records distinguish completed work from missing evidence. Future changes should preserve file boundaries, approval requirements, draft persistence and independently confirmed runtime results.");
    }
    if (instructions.includes("draft editor for Mingshen Harness")) {
      assert.deepEqual(body.tools ?? [], []);
      if (holdDraft) return;
      return finish(response, "Polished workflow draft with all original constraints preserved.");
    }
    if (userText.includes("AUTODRIVE_EVIDENCE_JSON")) {
      assert.deepEqual(body.tools ?? [], []);
      if (holdPlanning) return;
      return finish(response, JSON.stringify(suggestions));
    }
    if (userText.includes("子任务：") && /WORKFLOW_WORKER_[AB]/.test(userText)) {
      const worker = userText.includes("WORKFLOW_WORKER_A") ? "A" : "B";
      if (!has("read_file")) {
        const interval = { worker, start: Date.now(), end: null };
        workerIntervals.push(interval);
        concurrentWorkers += 1;
        maxConcurrentWorkers = Math.max(maxConcurrentWorkers, concurrentWorkers);
        await sleep(250);
        concurrentWorkers -= 1;
        interval.end = Date.now();
        return finish(response, "", [tool("read_file", { path: "src/example.ts" })]);
      }
      if (!has("request_verification") && !userText.includes("WORKFLOW_COORDINATION_BLOCKED")) return finish(response, "", [tool("request_verification", { commands: [`Write-Output 'WORKFLOW_VERIFIED_${worker}'`] })]);
      return finish(response, `Worker ${worker} inspected src/example.ts and requested explicit verification.`);
    }
    if (userText.includes("独立复核协同目标：WORKFLOW_COORDINATION")) {
      if (!has("read_file")) return finish(response, "", [tool("read_file", { path: "src/example.ts" })]);
      return finish(response, JSON.stringify({ verdict: "passed", summary: "The assigned evidence and parent verification were checked.", evidence: ["src/example.ts was read by QA", "Parent verification contains WORKFLOW_VERIFIED_A and WORKFLOW_VERIFIED_B"] }));
    }
    if (userText.includes("WORKFLOW_COORDINATION")) {
      if (!has("coordinate_agents")) return finish(response, "", [tool("coordinate_agents", {
        goal: `${userText.includes("WORKFLOW_COORDINATION_BLOCKED") ? "WORKFLOW_COORDINATION_BLOCKED" : "WORKFLOW_COORDINATION"}: independently inspect two project concerns`,
        qa_criteria: "Read the actual source and require successful explicit parent verification.",
        tasks: [
          { label: "Source boundary", agent: "implementation", task: "WORKFLOW_WORKER_A: read src/example.ts and report its export.", context: "Do not modify files." },
          { label: "Safety boundary", agent: "data", task: "WORKFLOW_WORKER_B: read src/example.ts and report safety evidence.", context: "Do not modify files." },
        ],
      })]);
      if (!has("read_file")) return finish(response, "", [tool("read_file", { path: "README.md" })]);
      if (!has("wait_subagents")) return finish(response, "", [tool("wait_subagents", {})]);
      return finish(response, "WORKFLOW_COORDINATION_FINISHED");
    }
    return finish(response, "WORKFLOW_TURN_FINISHED");
  } catch (cause) {
    serviceErrors.push(cause.stack || String(cause));
    if (!response.headersSent) response.writeHead(500);
    response.end("Local workflow fixture failed.");
  }
});

async function port() {
  const probe = portServer();
  await new Promise((done, reject) => { probe.once("error", reject); probe.listen(0, "127.0.0.1", done); });
  const number = probe.address().port;
  await new Promise((done) => probe.close(done));
  return number;
}

async function connect(number, kind) {
  await assertOwnedListener(number);
  let target;
  for (let attempt = 0; attempt < 450 && !target; attempt++) {
    try {
      target = (await fetch(`http://127.0.0.1:${number}/json`, { signal: AbortSignal.timeout(1500) }).then((value) => value.json())).find((item) => item.webSocketDebuggerUrl && (kind === "main"
        ? item.type === "node" : item.type === "page" && /\/renderer\/index\.html(?:[?#]|$)/.test(item.url)));
    } catch {}
    if (!target) await sleep(100);
  }
  assert.ok(target, `Missing ${kind} debugger`);
  const debuggerUrl = new URL(target.webSocketDebuggerUrl);
  assert.equal(debuggerUrl.protocol, "ws:");
  assert.equal(debuggerUrl.hostname, "127.0.0.1");
  assert.equal(Number(debuggerUrl.port), number);
  await assertOwnedListener(number);
  const socket = new WebSocket(target.webSocketDebuggerUrl), pending = new Map();
  const events = new Map();
  const workerPending = new Map();
  const workerSessions = new Set();
  let workerSequence = 0, ownedWorkerDebugging = false;
  let sequence = 0;
  try {
    await new Promise((done, reject) => {
      const timer = setTimeout(() => { socket.close(); reject(new Error(`${kind} inspector did not open`)); }, 15_000);
      socket.addEventListener("open", () => { clearTimeout(timer); done(); }, { once: true });
      socket.addEventListener("error", (error) => { clearTimeout(timer); reject(error); }, { once: true });
    });
    await assertOwnedListener(number);
  } catch (error) { socket.close(); throw error; }
  const rejectWorkerCommand = (key, error) => {
    const waiter = workerPending.get(key);
    if (!waiter) return;
    workerPending.delete(key);
    clearTimeout(waiter.timer);
    waiter.reject(error);
  };
  const resumeOwnedWorker = async (params) => {
    assert.equal(kind, "main");
    assert.ok(ownedWorkerDebugging && startupVerified && networkGuardInstalled, "Worker debugger requires verified isolated startup");
    assertMainIdentity(startupIdentity, true, "paused-loader");
    assert.equal(params?.workerInfo?.type, "worker");
    assert.match(params.workerInfo.workerId, /^[0-9]+$/);
    assert.ok(typeof params.sessionId === "string" && params.sessionId.length > 0 && params.sessionId.length <= 128);
    if (workerSessions.has(params.sessionId)) throw new Error("Duplicate worker debugger session");
    workerSessions.add(params.sessionId);
    const commandId = ++workerSequence;
    const key = `${params.sessionId}:${commandId}`;
    const started = Date.now();
    // Worker sessions are nested in this owned main inspector, never discovered from external targets.
    await new Promise((done, reject) => {
      const timer = setTimeout(() => rejectWorkerCommand(key, new Error("Owned worker debugger resume timed out")), 1000);
      workerPending.set(key, { done, reject, timer, sessionId: params.sessionId });
      void send("NodeWorker.sendMessageToWorker", { sessionId: params.sessionId,
        message: q({ id: commandId, method: "Runtime.runIfWaitingForDebugger" }),
      }).catch((error) => rejectWorkerCommand(key, error));
    });
    workerDebugger.resumed.push({ workerId: params.workerInfo.workerId, sessionId: params.sessionId,
      waitingForDebugger: params.waitingForDebugger === true, acknowledgementMs: Date.now() - started });
  };
  const closeWorkerDebugging = () => {
    ownedWorkerDebugging = false;
    for (const key of workerPending.keys()) rejectWorkerCommand(key, new Error(`${kind} worker debugger connection closed`));
    workerSessions.clear();
  };
  socket.addEventListener("message", (event) => {
    const value = JSON.parse(String(event.data));
    if (kind === "main" && value.method === "NodeWorker.attachedToWorker") {
      void resumeOwnedWorker(value.params).catch((error) => {
        workerDebuggerFailure = String(error);
        exceptions.push(`Owned worker debugger: ${workerDebuggerFailure}`);
        process.exitCode = 1;
      });
    }
    if (kind === "main" && value.method === "NodeWorker.receivedMessageFromWorker") {
      const reply = JSON.parse(value.params.message);
      const key = `${value.params.sessionId}:${reply.id}`;
      const waiter = workerPending.get(key);
      if (waiter) {
        if (reply.error) rejectWorkerCommand(key, new Error(reply.error.message));
        else { workerPending.delete(key); clearTimeout(waiter.timer); waiter.done(reply.result); }
      }
    }
    if (kind === "main" && value.method === "NodeWorker.detachedFromWorker") {
      for (const [key, waiter] of workerPending) {
        if (waiter.sessionId === value.params.sessionId) rejectWorkerCommand(key, new Error("Owned worker debugger detached before acknowledgement"));
      }
    }
    events.get(value.method)?.done(value.params);
    if (kind === "renderer" && value.method === "Runtime.exceptionThrown") exceptions.push(value.params.exceptionDetails.exception?.description || value.params.exceptionDetails.text);
    const waiter = pending.get(value.id);
    if (!waiter) return;
    pending.delete(value.id); clearTimeout(waiter.timer);
    value.error ? waiter.reject(new Error(value.error.message)) : waiter.done(value.result);
  });
  socket.addEventListener("close", () => {
    closeWorkerDebugging();
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error(`${kind} inspector closed during ${stage}`)); }
    pending.clear();
    for (const event of events.values()) event.reject(new Error(`${kind} inspector closed during ${stage}`));
    events.clear();
  });
  const send = (method, params = {}) => new Promise((done, reject) => {
    if (socket.readyState !== WebSocket.OPEN) return reject(new Error(`${kind} inspector closed`));
    const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error(`${kind} CDP timeout during ${stage}: ${method}`)); }, 60_000);
    pending.set(id, { done, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  return {
    send,
    async enableOwnedWorkers() {
      assert.equal(kind, "main");
      assert.ok(startupVerified && networkGuardInstalled, "Worker debugger requires verified isolated startup");
      assertMainIdentity(startupIdentity, true, "paused-loader");
      workerDebugger.enabled = true;
      ownedWorkerDebugging = true;
      await send("NodeWorker.enable", { waitForDebuggerOnStart: false });
    },
    assertOwnedWorkersHealthy() {
      assert.equal(kind, "main");
      assert.equal(workerDebuggerFailure, undefined, "Owned worker debugger failed");
      assert.equal(workerPending.size, 0, "Owned worker debugger acknowledgement is pending");
    },
    waitEvent(method) {
      return new Promise((done, reject) => {
        const timer = setTimeout(() => { events.delete(method); reject(new Error(`${kind} ${method} timed out`)); }, 30_000);
        events.set(method, {
          done(value) { clearTimeout(timer); events.delete(method); done(value); },
          reject(error) { clearTimeout(timer); events.delete(method); reject(error); },
        });
      });
    },
    evaluate: async (expression) => {
      if (kind === "renderer" && workerDebuggerFailure) throw new Error(`Owned worker debugger: ${workerDebuggerFailure}`);
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    },
    close: () => {
      closeWorkerDebugging();
      for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error(`${kind} inspector closed`)); }
      pending.clear();
      for (const event of events.values()) event.reject(new Error(`${kind} inspector closed`));
      events.clear(); socket.close();
    },
  };
}

async function assertOwnedListener(number) {
  assert.equal(process.platform, "win32", "Listener ownership verification requires Windows");
  const command = `$items=@(Get-NetTCPConnection -LocalPort ${number} -State Listen -ErrorAction SilentlyContinue | `
    + "ForEach-Object {$_.OwningProcess} | Sort-Object -Unique); $items | ForEach-Object {[Console]::Out.WriteLine($_)}";
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const stdout = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command],
      { encoding: "utf8", timeout: 10_000, windowsHide: true });
    const owners = stdout.trim() ? stdout.trim().split(/\s+/).map(Number) : [];
    if (owners.length) {
      assert.ok(owners.every((pid) => pid === child.pid), `Port ${number} belongs to ${owners.join(", ")}, not ${child.pid}`);
      return;
    }
    assert.equal(child.exitCode, null, "Electron exited before opening its debugger port");
    assert.equal(child.signalCode, null, "Electron was signalled before opening its debugger port");
    await sleep(100);
  }
  throw new Error(`Missing owned listener on ${number}`);
}

const identityExpression = `(()=>{const {app}=process.getBuiltinModule('module').createRequire(${q(join(appPath, "package.json"))})('electron');
  return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:app.getAppPath(),userData:app.getPath('userData')}})()`;
function assertMainIdentity(actual, startup = false, phase = "application") {
  assert.equal(actual.pid, child.pid);
  assert.equal(resolve(actual.executable).toLowerCase(), resolve(executable).toLowerCase());
  assert.equal(resolve(actual.cwd).toLowerCase(), appPath.toLowerCase());
  assertFixtureAppPath(actual.appPath, executable, appPath, phase);
  assert.ok(actual.argv.includes(`--mingshen-user-data=${profile}`), "Application profile argument differs");
  assert.ok(actual.argv.includes(`--user-data-dir=${profile}`), "Chromium profile argument differs");
  if (startup) assert.ok(resolve(actual.userData).toLowerCase().startsWith(`${resolve(temporary)}${sep}`.toLowerCase()),
    "Startup userData is outside the isolated fixture root");
  else assert.equal(resolve(actual.userData).toLowerCase(), resolve(profile).toLowerCase());
}
async function bindOwnedRenderer(oldDocumentMarker = null) {
  assert.ok(mainVerified, "Main identity must be verified before renderer binding");
  assertMainIdentity(await main.evaluate(identityExpression));
  rendererVerified = false;
  rendererNonce = randomUUID();
  const source = `(()=>{if(document.readyState==='loading'||(${q(oldDocumentMarker)}!==null&&globalThis.__workflowOldDocument===${q(oldDocumentMarker)}))return false;
    globalThis.__workflowWindowNonce=${q(rendererNonce)};return true})()`;
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline && !rendererVerified) {
    try {
      const injected = await main.evaluate(`(async()=>{
        if(process.pid!==${child.pid})throw new Error('Main identity changed');
        const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${q(join(appPath, "package.json"))})('electron');
        const windows=BrowserWindow.getAllWindows().filter(window=>{
          if(window.isDestroyed()||window.webContents.isLoading())return false;
          const raw=window.webContents.getURL();if(!raw)return false;const url=new URL(raw);
          return url.pathname.endsWith('/renderer/index.html')&&!url.searchParams.get('surface');
        });
        if(windows.length!==1)return false;
        return windows[0].webContents.executeJavaScript(${q(source)});
      })()`);
      if (injected) rendererVerified = await renderer.evaluate(`globalThis.__workflowWindowNonce===${q(rendererNonce)}`);
    } catch (error) {
      if (!/context.*(?:destroy|not found)|execution context|navigat|loading|reload/i.test(String(error))) throw error;
    }
    if (!rendererVerified) await sleep(100);
  }
  assert.ok(rendererVerified, "New renderer document does not belong to the verified main process");
}
async function assertRendererIdentity() {
  assert.ok(rendererVerified, "Refusing to operate on an unverified renderer");
  try {
    assert.equal(await renderer.evaluate(`globalThis.__workflowWindowNonce===${q(rendererNonce)}`), true,
      "Renderer document changed without a fresh ownership binding");
  } catch (cause) { rendererVerified = false; throw cause; }
}
const api = async (name, ...args) => {
  await assertRendererIdentity();
  return renderer.evaluate(`window.mingshen.${name}(${args.map((value) => JSON.stringify(value)).join(",")})`);
};
async function until(expression, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    await assertRendererIdentity();
    try {
      if (await renderer.evaluate(`(()=>{if(globalThis.__workflowWindowNonce!==${q(rendererNonce)})
        throw new Error('Renderer document changed without rebinding');return (${expression})})()`)) return;
    } catch (cause) {
      if (/context|reload|destroyed|navigat|without rebinding/i.test(String(cause))) rendererVerified = false;
      throw cause;
    }
    await sleep(80);
  }
  throw new Error(`Timed out: ${expression}`);
}
async function click(selector) {
  await until(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el||el.disabled||el.getBoundingClientRect().width<1)return false;el.click();return true})()`);
}
async function fill(selector, text) {
  await until(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});return Boolean(el&&!el.disabled&&el.getBoundingClientRect().width>0)})()`);
  await renderer.evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});el.focus();el.select();return true})()`);
  if (text) await renderer.send("Input.insertText", { text });
  else {
    await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  }
}
async function capture(name) {
  await assertRendererIdentity();
  await sleep(150);
  await assertRendererIdentity();
  const image = await renderer.send("Page.captureScreenshot", { format: "png" });
  const path = join(evidence, `${name}.png`);
  await writeFile(path, Buffer.from(image.data, "base64")); screenshots.push(path);
}
async function reload(selector) {
  await assertRendererIdentity();
  const oldDocumentMarker = randomUUID();
  await renderer.evaluate(`globalThis.__workflowOldDocument=${q(oldDocumentMarker)};true`);
  rendererVerified = false;
  await renderer.send("Page.reload");
  await bindOwnedRenderer(oldDocumentMarker);
  await until(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
}
async function inspectorGeometry() {
  return renderer.evaluate(`(()=>{const panel=document.querySelector(".inspector-host"),handle=document.querySelector(".panel-resize--right"),tasks=document.querySelector(".task-workbench"),body=document.querySelector(".app-body");const box=e=>{const r=e?.getBoundingClientRect();return r&&{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};return{viewport:{width:innerWidth,height:innerHeight},panel:box(panel),tasks:box(tasks),aria:handle?.getAttribute("aria-valuenow"),orientation:handle?.getAttribute("aria-orientation"),width:body?.style.getPropertyValue("--inspector-width")}})()`);
}
async function expectInspector(width) {
  try {
    await until(`(()=>{const p=document.querySelector(".inspector-host"),h=document.querySelector(".panel-resize--right");return Boolean(p&&h&&Math.abs(p.getBoundingClientRect().width-${width})<2&&Number(h.getAttribute("aria-valuenow"))===${width}&&h.getAttribute("aria-orientation")==="vertical")})()`);
  } catch (cause) {
    throw new Error(`${cause.message}\nInspector geometry: ${JSON.stringify(await inspectorGeometry())}`);
  }
}
async function waitRun(runId) {
  const deadline = Date.now() + 60_000, approved = new Set();
  while (Date.now() < deadline) {
    for (const request of (await api("getApprovalState")).requests) {
      if (approved.has(request.id)) continue;
      assert.equal(request.sessionId, session.id, "Only the owned parent may request verification approval");
      assert.equal(request.toolName, "run_command");
      assert.match(request.detail, /Write-Output 'WORKFLOW_VERIFIED_[AB]'/);
      const verificationSession = await api("getSession", request.sessionId);
      assert.equal(verificationSession.workspacePath, project);
      assert.equal(verificationSession.executionMode, "host");
      if (request.commandCwd !== undefined) assert.equal(request.commandCwd, project);
      else {
        const parameters = JSON.parse(request.detail);
        assert.match(parameters.command, /^Write-Output 'WORKFLOW_VERIFIED_[AB]'$/);
        assert.deepEqual(Object.keys(parameters).sort(), ["command", "timeout_ms"]);
        assert.equal(parameters.timeout_ms, 120000);
      }
      approved.add(request.id); approvals.push(request);
      await api("decideApproval", { approvalId: request.id, decision: "allow_once" });
    }
    const run = await api("getSessionRunState", session.id);
    if (run && (!runId || run.runId === runId) && ["completed", "failed", "interrupted", "blocked_policy"].includes(run.status)) {
      assert.equal(run.status, "completed", JSON.stringify(run));
      return;
    }
    await sleep(80);
  }
  throw new Error(`Owned workflow run did not settle: ${runId}`);
}
async function send(text, instruction) {
  const accepted = await api("sendChat", { sessionId: session.id, text, ...(instruction ? { temporaryInstruction: instruction } : {}) });
  await waitRun(accepted?.runId);
}
async function saveResult(success, cause) {
  await mkdir(evidence, { recursive: true });
  const resultPath = join(evidence, success ? "result.json" : "failure.json");
  await writeFile(resultPath, JSON.stringify({ success, stage, passed, maxConcurrentWorkers, workerIntervals, approvals, requests, exceptions, serviceErrors, screenshots,
    identity, startupIdentity, startupVerified, mainVerified, rendererVerified, networkGuardInstalled, outcome, workerDebugger, workerDebuggerFailure,
    temporaryRemoved, retainedTemporary: temporaryRemoved ? null : temporary,
    failure: cause ? String(cause.stack || cause) : null,
    boundaries: ["Owned isolated project/profile and synthetic local provider only.", "No paid provider, real credential, user profile, installer, cloud write or repository commit.", "UI screenshots and viewport measurements do not certify the complete Windows DPI/accessibility matrix."],
  }, null, 2));
  return resultPath;
}

try {
  await mkdir(join(project, "src"), { recursive: true });
  await mkdir(evidence, { recursive: true });
  await writeFile(join(project, "README.md"), "# Workflow fixture\nA small isolated project for workbench verification.\n");
  await writeFile(join(project, "src/example.ts"), "export const answer = 41;\n");
  const git = (args) => execFileSync("git", args, { cwd: project, windowsHide: true, stdio: "pipe" });
  git(["init", "-b", "main"]); git(["config", "user.name", "Local Fixture"]); git(["config", "user.email", "fixture@example.invalid"]);
  git(["add", "."]); git(["commit", "-m", "Fixture baseline"]);
  await writeFile(join(project, "src/example.ts"), "export const answer = 42;\n");
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const mainPort = await port(); let rendererPort = await port();
  while (rendererPort === mainPort) rendererPort = await port();
  const environment = await isolatedEnvironment(temporary);
  assert.equal(environment.MSH_USER_DATA_DIR, profile);
  child = spawn(executable, [
    `--inspect-brk=${mainPort}`, ".", `--remote-debugging-port=${rendererPort}`,
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`,
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--proxy-server=http://127.0.0.1:1",
    "--proxy-bypass-list=127.0.0.1", "--disable-background-networking",
  ], { cwd: appPath, env: environment, windowsHide: true, stdio: "ignore" });
  exited = new Promise((done) => {
    child.once("error", (error) => done({ error: String(error) }));
    child.once("exit", (code, signal) => done({ code, signal }));
  });
  stage = "main inspector";
  main = await connect(mainPort, "main");
  const paused = main.waitEvent("Debugger.paused");
  void paused.catch(() => {});
  await main.send("Debugger.enable");
  await main.send("Runtime.runIfWaitingForDebugger");
  const stop = await paused;
  mainPaused = true;
  pausedFrameId = stop.callFrames[0].callFrameId;
  const startup = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId,
    returnByValue: true, expression: identityExpression });
  assert.ok(!startup.exceptionDetails, "Could not inspect paused startup identity");
  startupIdentity = startup.result.value;
  assertMainIdentity(startupIdentity, true, "paused-loader");
  startupVerified = true;
  stage = "startup network isolation";
  const guard = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId,
    returnByValue: true, expression: `(()=>{
      if(process.pid!==${child.pid})throw new Error('Inspector belongs to another process');
      const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${q(join(appPath, "package.json"))})('electron');
      const origin=${q(`http://127.0.0.1:${server.address().port}`)};
      const allowed=value=>{try{return new URL(typeof value==='string'?value:value.url).origin===origin}catch{return false}};
      const originalFetch=globalThis.fetch;
      globalThis.fetch=(url,options)=>allowed(url)?originalFetch(url,options):Promise.reject(new Error('Workflow fixture blocks network'));
      const net=builtin('net'),originalConnect=net.Socket.prototype.connect;
      net.Socket.prototype.connect=function(...input){
        const args=Array.isArray(input[0])?input[0]:input;
        const value=args[0],options=typeof value==='object'&&value!==null?value:
          typeof value==='string'&&Number.isNaN(Number(value))?{path:value}:{port:value,host:args[1]};
        const slash=String.fromCharCode(92);
        if(typeof options.path==='string'&&['.','?'].some(prefix=>
          options.path.toLowerCase().startsWith(slash+slash+prefix+slash+'pipe'+slash)))return originalConnect.apply(this,input);
        if(String(options.host||options.hostname)!=='127.0.0.1'||Number(options.port)!==${server.address().port})
          throw new Error('Workflow fixture blocks socket connection');
        return originalConnect.apply(this,input);
      };
      const deny=()=>{throw new Error('Workflow fixture blocks network')};
      builtin('tls').connect=deny;
      for(const name of ['dns','dns/promises']){const value=builtin(name);for(const key of Object.keys(value))
        if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny}
      builtin('module').syncBuiltinESMExports();
      electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
        {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(details,callback)=>callback({cancel:!allowed(details.url)})));
      return true;
    })()` });
  assert.ok(!guard.exceptionDetails && guard.result.value, "Could not install startup network isolation");
  networkGuardInstalled = true;
  await main.enableOwnedWorkers();
  await main.send("Debugger.resume");
  mainPaused = false;
  await main.send("Debugger.disable");
  stage = "renderer inspector";
  renderer = await connect(rendererPort, "renderer");
  identity = await main.evaluate(identityExpression);
  assertMainIdentity(identity);
  mainVerified = true;
  await bindOwnedRenderer();
  await renderer.send("Runtime.enable");
  await renderer.send("Page.enable");
  await until("Boolean(window.mingshen?.getAppInfo)");
  stage = "first-run agreements";
  await acceptPolicies(renderer);
  stage = "local fixture setup";
  await renderer.evaluate('(async()=>{for(const s of await window.mingshen.listMcpServers())if(s.enabled)await window.mingshen.setMcpServerEnabled(s.id,false);await window.mingshen.setModelRetrySettings({maxRetries:0});const saver=await window.mingshen.getTokenSaver();await window.mingshen.setTokenSaver({...saver.settings,enabled:false});await window.mingshen.configureCompletionNotifications({nativeEnabled:false,taskbarEnabled:false,showPreview:false,sound:false});localStorage.setItem("mingshen.theme","day");return true})()');
  provider = await api("createProvider", { name: "Workflow local fixture", protocol: "openai_responses", baseUrl: `http://127.0.0.1:${server.address().port}/v1`, authMode: "bearer", apiKey: "synthetic-workflow-key", keyLabel: "Fixture", neverReveal: true });
  const catalog = await api("createModel", { providerId: provider.id, modelId: "workflow-fixture", displayName: "Workflow fixture", contextWindow: 200_000, maxOutputTokens: 12_000, inputModalities: ["text"], toolCalls: true, parallelToolCalls: true, reasoningLevels: [], anthropicNoneBehavior: "disabled" });
  model = catalog.models.find((item) => item.modelId === "workflow-fixture");
  await api("setProjectTrust", project, true);
  session = await api("createSession", { title: "Workflow tools fixture", workspacePath: project, providerId: provider.id, modelId: model.id, reasoningLevel: null, permissionMode: "full_access", executionMode: "host", agentMode: "code" });
  await reload(".app-shell");
  stage = "draft refinement";
  await click("[data-testid=composer-options-toggle]");
  await until('Boolean(document.querySelector("[data-testid=composer-assist-controls]"))');

  await fill("[data-testid=chat-composer-input]", "  Workflow draft that preserves its material constraints.  ");
  await click("[data-testid=composer-polish-trigger]");
  await until('Boolean(document.querySelector("[data-testid=draft-polish-dialog]"))');
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=chat-composer-input]").value'), "  Workflow draft that preserves its material constraints.  ");
  await click("[data-testid=draft-polish-apply]");
  await until('document.querySelector("[data-testid=chat-composer-input]")?.value.startsWith("Polished workflow draft")');
  assert.equal(requests.filter((item) => item.body.instructions?.includes("draft editor")).length, 1);
  passed.push("Draft refinement uses an empty tool catalog, preserves the source until preview acceptance and applies the confirmed result.");

  stage = "draft cancellation";
  holdDraft = true;
  const cancellationDraft = "  Preserve this draft when refinement is cancelled.  ";
  await fill("[data-testid=chat-composer-input]", cancellationDraft);
  const previousPolishes = requests.filter((item) => item.body.instructions?.includes("draft editor")).length;
  await click("[data-testid=composer-polish-trigger]");
  const polishDeadline = Date.now() + 15_000;
  while (requests.filter((item) => item.body.instructions?.includes("draft editor")).length === previousPolishes) {
    assert.ok(Date.now() < polishDeadline, "Cancellable draft request never reached the local provider");
    await sleep(80);
  }
  await click("[data-testid=draft-polish-cancel]");
  await until('!document.querySelector("[data-testid=draft-polish-cancel]")&&!document.querySelector("[data-testid=draft-polish-dialog]")');
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=chat-composer-input]").value'), cancellationDraft);
  holdDraft = false;
  passed.push("Cancelling draft refinement aborts an in-flight request and retains the complete original draft without a late preview.");

  stage = "temporary guidance";
  await api("setProjectTone", { sessionId: session.id, preset: "concise" });
  await fill("[data-testid=chat-composer-input]", "");
  await send("WORKFLOW_FIRST_TURN", "WORKFLOW_ONE_TURN_ONLY");
  await send("WORKFLOW_SECOND_TURN");
  const turns = requests.filter((item) => !item.body.instructions?.includes("draft editor") && JSON.stringify(item.body.input).includes("WORKFLOW_FIRST_TURN"));
  assert.ok(turns.some((item) => item.body.instructions?.includes("WORKFLOW_ONE_TURN_ONLY")));
  assert.ok(turns.some((item) => JSON.stringify(item.body.input).includes("WORKFLOW_SECOND_TURN") && !item.body.instructions?.includes("WORKFLOW_ONE_TURN_ONLY")));
  passed.push("Temporary guidance affects one accepted run, project tone remains workspace scoped, and later history does not inherit the temporary system context.");

  stage = "review comments";
  const review = await api("getLocalReview", { sessionId: session.id, scope: "git" });
  const changed = review.files.find((item) => item.path.replaceAll("\\", "/") === "src/example.ts");
  assert.ok(changed?.diff?.lines.some((line) => line.type === "added" && line.newLine === 1));
  const comment = { path: changed.path, version: changed.version, side: "new", startLine: 1, endLine: 1, text: "Keep this answer covered by a focused regression check." };
  const formatted = await api("submitLocalReviewComments", { request: { sessionId: session.id, scope: "git" }, comments: [comment] });
  assert.equal(formatted.ok, true); assert.match(formatted.formattedText, /src[\\/]example\.ts/);
  await writeFile(join(project, "src/example.ts"), "export const answer = 43;\n");
  const stale = await api("submitLocalReviewComments", { request: { sessionId: session.id, scope: "git" }, comments: [comment] });
  assert.equal(stale.ok, false); assert.ok(stale.staleFiles.length);
  passed.push("Git review has actual numbered diffs, formats a valid line comment and rejects a comment after the file changes.");

  for (const scope of ["branch", "session", "previous"]) {
    const result = await api("getLocalReview", { sessionId: session.id, scope, ...(scope === "branch" ? { baseRef: "main" } : {}) });
    assert.equal(result.scope, scope);
  }
  passed.push("All four local review scopes respond through the real desktop IPC.");

  stage = "command palette";
  await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "P", code: "KeyP", modifiers: 10, windowsVirtualKeyCode: 80 });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "P", code: "KeyP", modifiers: 10, windowsVirtualKeyCode: 80 });
  await until('Boolean(document.querySelector(".command-palette"))');
  await capture("command-palette-day");
  await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await until('!document.querySelector(".command-palette")');
  passed.push("Ctrl+Shift+P opens the real unified command palette and Escape dismisses it.");

  stage = "AutoDrive suggestions";
  const historyBeforePlanning = await api("getSessionMessages", session.id);
  const sourceBeforePlanning = await readFile(join(project, "src/example.ts"), "utf8");
  await fill("[data-testid=chat-composer-input]", "Existing project notes.");
  if (!(await renderer.evaluate('Boolean(document.querySelector(".workspace-panel")?.getClientRects().length)')))
    await click('button[aria-label="打开工作区"]');
  await click('[data-workspace-tab="tasks"]');
  await until('Boolean(document.querySelector("[data-testid=autodrive-suggest]")?.getClientRects().length)');
  await click("[data-testid=autodrive-suggest]");
  await until('document.querySelectorAll("[data-autodrive-choice]").length>=3');
  const planningRequest = requests.findLast((item) => JSON.stringify(item.body.input).includes("AUTODRIVE_EVIDENCE_JSON"));
  assert.ok(planningRequest, "Missing actual AutoDrive request");
  assert.equal(planningRequest.body.model, model.modelId);
  assert.ok(JSON.stringify(planningRequest.body.input).includes("src/example.ts"));
  assert.deepEqual(planningRequest.body.tools ?? [], []);
  await capture("autodrive-three-proposals-day");
  await click('[data-autodrive-choice="suggestion-2"]');
  await click("[data-testid=autodrive-apply]");
  await until('!document.querySelector("[data-testid=autodrive-dialog]")&&document.querySelector("[data-testid=chat-composer-input]")?.value.includes("Improve operational documentation")');
  assert.ok((await renderer.evaluate('document.querySelector("[data-testid=chat-composer-input]").value')).startsWith("Existing project notes."));
  assert.deepEqual(await api("getSessionMessages", session.id), historyBeforePlanning);
  assert.equal(await readFile(join(project, "src/example.ts"), "utf8"), sourceBeforePlanning);
  passed.push("AutoDrive uses the current model and bounded real source evidence without tools or file/history changes, presents three proposals and appends only the chosen direction to the existing draft.");

  stage = "AutoDrive cancellation";
  holdPlanning = true;
  const priorPlanningRequests = requests.filter((item) => JSON.stringify(item.body.input).includes("AUTODRIVE_EVIDENCE_JSON")).length;
  const planningDraft = await renderer.evaluate('document.querySelector("[data-testid=chat-composer-input]").value');
  await click("[data-testid=autodrive-suggest]");
  const planningDeadline = Date.now() + 15_000;
  while (requests.filter((item) => JSON.stringify(item.body.input).includes("AUTODRIVE_EVIDENCE_JSON")).length === priorPlanningRequests) {
    assert.ok(Date.now() < planningDeadline, "Cancellable AutoDrive request never reached the local provider");
    await sleep(80);
  }
  await click("[data-testid=autodrive-cancel]");
  await until('!document.querySelector("[data-testid=autodrive-cancel]")&&!document.querySelector("[data-testid=autodrive-suggest]").disabled');
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=chat-composer-input]").value'), planningDraft);
  assert.deepEqual(await api("getSessionMessages", session.id), historyBeforePlanning);
  assert.equal(await readFile(join(project, "src/example.ts"), "utf8"), sourceBeforePlanning);
  holdPlanning = false;
  passed.push("Cancelling an in-flight AutoDrive provider request releases the UI without replacing the draft, history or project source.");

  stage = "concurrent agent coordination";
  await send("WORKFLOW_COORDINATION");
  const coordinated = await api("getAgentCoordination", session.id);
  assert.equal(coordinated.phase, "completed", JSON.stringify(coordinated));
  assert.equal(coordinated.qa.status, "passed");
  assert.equal(coordinated.verification.status, "passed");
  assert.ok(coordinated.tasks.every((item) => item.status === "completed"));
  assert.equal(new Set([...coordinated.tasks.map((item) => item.childSessionId), coordinated.qa.childSessionId]).size, 3);
  assert.ok(maxConcurrentWorkers >= 2, "Workers did not actually overlap");
  const independentParents = requests.filter((item) => item.body.input?.some((entry) => entry.type === "function_call" && entry.name === "coordinate_agents") && !JSON.stringify(item.body.input).includes("子任务："));
  const firstWorkerResponse = Math.min(...workerIntervals.map((item) => item.end));
  assert.ok(independentParents.some((parent) => parent.at < firstWorkerResponse && parent.body.input.some((entry) => entry.type === "function_call_output" && String(entry.output).includes("协同任务已安排"))), "The parent did not continue after delegation and before workers produced a response");
  assert.equal(await readFile(join(project, "src/example.ts"), "utf8"), sourceBeforePlanning);
  await until('document.querySelector("[data-testid=agent-coordination]")?.dataset.quality==="passed"');
  await capture("coordination-real-parallel-qa");
  passed.push("Two actual worker sessions overlap while the parent continues, explicit verification commands run with ordinary approval, and a separate QA session produces persisted passed quality and live UI state.");

  stage = "blocked verification";
  const successfulSession = session;
  session = await api("createSession", { title: "Blocked verification fixture", workspacePath: project, providerId: provider.id, modelId: model.id, reasoningLevel: null, permissionMode: "full_access", executionMode: "host", agentMode: "code" });
  await send("WORKFLOW_COORDINATION_BLOCKED");
  const blockedCoordination = await api("getAgentCoordination", session.id);
  assert.equal(blockedCoordination.phase, "failed", JSON.stringify(blockedCoordination));
  assert.equal(blockedCoordination.verification.status, "blocked");
  assert.equal(blockedCoordination.qa.status, "failed");
  await api("removeSession", session.id);
  session = successfulSession;
  passed.push("When workers request no actual verification, verification stays blocked, a model's passed QA statement is downgraded to failed and the coordination is not reported completed.");

  stage = "orbit task inspector";
  const preferences = await api("getUiPreferences");
  const orbitProjectKey = `@orbit:${project.replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase()}`;
  await api("saveUiPreferences", { ...preferences, interfaceStyle: "orbit", projects: { ...preferences.projects, [orbitProjectKey]: {
    mode: "code", sidebarWidth: 228, inspectorWidth: 480, sidebarOpen: true, inspectorOpen: true,
  } } });
  await renderer.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await reload(".orbit-tool-rail");
  await expectInspector(480);
  await click('button[data-workspace-tab="tasks"]');
  await until('document.querySelector(".workspace-panel")?.dataset.workspaceTab==="tasks"&&Boolean(document.querySelector(".task-workbench"))');
  const geometry = await inspectorGeometry();
  assert.ok(geometry.tasks.width > 0 && geometry.tasks.height > 0 &&
    geometry.tasks.left >= geometry.panel.left - 1 && geometry.tasks.right <= geometry.panel.right + 1 &&
    geometry.tasks.top >= geometry.panel.top - 1 && geometry.tasks.bottom <= geometry.panel.bottom + 1,
  `Task view must fit within the inspector: ${JSON.stringify(geometry)}`);
  await capture("orbit-task-inspector");
  await reload(".orbit-tool-rail");
  await expectInspector(480);
  assert.equal((await api("getUiPreferences")).projects[orbitProjectKey]?.inspectorWidth, 480);
  await renderer.evaluate('document.querySelector(".panel-resize--right").focus();true');
  await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Home", code: "Home", windowsVirtualKeyCode: 36 });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Home", code: "Home", windowsVirtualKeyCode: 36 });
  await expectInspector(360);
  await until(`window.mingshen.getUiPreferences().then(p=>p.projects[${JSON.stringify(orbitProjectKey)}]?.inspectorWidth===360)`);
  await reload(".orbit-tool-rail");
  await expectInspector(360);
  passed.push("Orbit task view fits inside the inspector; its saved width and keyboard-adjusted minimum persist with matching accessible splitter values across reloads.");

  stage = "orbit terminal";
  await renderer.evaluate('window.__workflowTerminalOutput={};window.__workflowTerminalUnsubscribe=window.mingshen.onTerminalEvent(e=>{if(e.type==="output")window.__workflowTerminalOutput[e.terminalId]=(window.__workflowTerminalOutput[e.terminalId]||"")+e.data});true');
  await click('[data-orbit-action="terminal"]');
  await until('document.querySelectorAll(".interactive-terminal__tab").length===1&&Boolean(document.querySelector(".xterm-helper-textarea"))');
  const firstTerminal = (await api("listTerminals", session.id))[0];
  assert.ok(firstTerminal.pid > 0); assert.equal(firstTerminal.cwd, project);
  await renderer.evaluate('document.querySelector(".interactive-terminal__pane[data-active=true] .xterm-helper-textarea").focus();true');
  await renderer.send("Input.insertText", { text: "Write-Output ('WORKFLOW_TERMINAL_'+'A')" });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await until(`window.__workflowTerminalOutput[${JSON.stringify(firstTerminal.id)}]?.includes("WORKFLOW_TERMINAL_A")`);
  await click(".interactive-terminal__new");
  await until('document.querySelectorAll(".interactive-terminal__tab").length===2');
  const twoTerminals = await api("listTerminals", session.id);
  assert.equal(twoTerminals.length, 2); assert.equal(new Set(twoTerminals.map((item) => item.pid)).size, 2);
  assert.equal(await renderer.evaluate('(()=>{const s=document.querySelector(".interactive-terminal__status-label");return Boolean(s&&getComputedStyle(s).whiteSpace==="nowrap"&&s.getBoundingClientRect().height<20)})()'), true, "Narrow terminal status should stay on one line");
  await capture("orbit-real-shell-tabs");
  await click(".interactive-terminal__tab:first-child .interactive-terminal__tab-main");
  assert.equal(await renderer.evaluate(`document.querySelector('.interactive-terminal__pane[data-active=true]')?.dataset.terminalId===${JSON.stringify(firstTerminal.id)}`), true);
  await click(".interactive-terminal__tab:first-child .interactive-terminal__tab-close");
  await until('document.querySelectorAll(".interactive-terminal__tab").length===1');
  await click(".interactive-terminal__tab-close");
  await until(`window.mingshen.listTerminals(${JSON.stringify(session.id)}).then(items=>items.length===0)`);
  for (const terminal of twoTerminals) {
    await until(`window.mingshen.listTerminals(${JSON.stringify(session.id)}).then(items=>!items.some(item=>item.id===${JSON.stringify(terminal.id)}))`);
    assert.equal(await main.evaluate(`(()=>{try{process.kill(${terminal.pid},0);return true}catch{return false}})()`), false, "Closed owned shell must actually exit");
  }
  await renderer.evaluate('window.__workflowTerminalUnsubscribe();true');
  passed.push("The real xterm surface accepts keyboard input, two independent PowerShell tabs run in the project, tab switching works and closing each tab confirms process exit.");

  main.assertOwnedWorkersHealthy();
  assert.deepEqual(exceptions, []); assert.deepEqual(serviceErrors, []);
  assert.equal(passed.length, 12, "All twelve original workflow assertions must complete");
  complete = true;
} catch (cause) {
  failure = cause;
  process.exitCode = 1;
  await capture("failure").catch(() => undefined);
  console.error(JSON.stringify({ stage, passed, failure: String(cause.stack || cause) }, null, 2));
} finally {
  const cleanupFailure = (cause) => {
    failure ??= cause;
    exceptions.push(`Cleanup: ${String(cause.stack || cause)}`);
    process.exitCode = 1;
  };
  let quitRequested = false;
  if (rendererVerified && child?.exitCode === null && child.signalCode === null) {
    try {
      await assertRendererIdentity();
      await renderer.evaluate(`(()=>{if(globalThis.__workflowWindowNonce!==${q(rendererNonce)})throw new Error('Renderer identity changed');
        setTimeout(()=>{if(globalThis.__workflowWindowNonce===${q(rendererNonce)})void window.mingshen.desktopAction('quit')},50);return true})()`);
      quitRequested = true;
    } catch (cause) { rendererVerified = false; cleanupFailure(cause); }
  }
  if (mainPaused && startupVerified && child?.exitCode === null && child.signalCode === null) {
    try {
      const pausedIdentity = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId,
        returnByValue: true, expression: identityExpression });
      assert.ok(!pausedIdentity.exceptionDetails, "Could not inspect paused cleanup identity");
      assertMainIdentity(pausedIdentity.result.value, true, "paused-loader");
      const closed = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrameId, returnByValue: true,
        expression: `(()=>{
          if(process.pid!==${child.pid})throw new Error('Main identity changed');
          const builtin=process.getBuiltinModule.bind(process),deny=()=>{throw new Error('Workflow fixture blocks network')};
          globalThis.fetch=()=>Promise.reject(new Error('Workflow fixture blocks network'));
          builtin('net').Socket.prototype.connect=deny;builtin('tls').connect=deny;
          const {app}=builtin('module').createRequire(${q(join(appPath, "package.json"))})('electron');
          app.on('session-created',session=>session.webRequest.onBeforeRequest(
            {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
          builtin('module').syncBuiltinESMExports();app.quit();return true;
        })()` });
      assert.ok(!closed.exceptionDetails && closed.result.value, "Could not request isolated paused-main quit");
      networkGuardInstalled = true;
      await main.send("Debugger.resume");
      mainPaused = false;
      quitRequested = true;
    } catch (cause) { cleanupFailure(cause); }
  }
  if (!quitRequested && !mainPaused && startupVerified && !rendererVerified
      && child?.exitCode === null && child.signalCode === null) {
    try {
      assertMainIdentity(await main.evaluate(identityExpression), !mainVerified, "application");
      if (rendererNonce) {
        const source = `globalThis.__workflowWindowNonce===${q(rendererNonce)}`;
        const ownedNonce = await main.evaluate(`(async()=>{
          const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${q(join(appPath, "package.json"))})('electron');
          const windows=BrowserWindow.getAllWindows().filter(window=>{
            if(window.isDestroyed()||window.webContents.isLoading())return false;
            const raw=window.webContents.getURL();if(!raw)return false;const url=new URL(raw);
            return url.pathname.endsWith('/renderer/index.html')&&!url.searchParams.get('surface');
          });
          return windows.length===1&&await windows[0].webContents.executeJavaScript(${q(source)});
        })()`);
        assert.equal(ownedNonce, true, "Refusing main quit after renderer document ownership changed");
      }
      await main.evaluate(`(()=>{if(process.pid!==${child.pid})throw new Error('Main identity changed');
        const {app}=process.getBuiltinModule('module').createRequire(${q(join(appPath, "package.json"))})('electron');
        setTimeout(()=>{if(process.pid===${child.pid})app.quit()},50);return true})()`);
      quitRequested = true;
    } catch (cause) { cleanupFailure(cause); }
  }
  if (child?.exitCode === null && child.signalCode === null && !quitRequested)
    cleanupFailure(new Error("No verified owned process was available for normal quit; process and profile retained"));
  renderer?.close();
  main?.close();
  if (child) {
    outcome = await new Promise((done) => {
      const timer = setTimeout(() => done(null), 15_000);
      exited.then((value) => { clearTimeout(timer); done(value); });
    });
    if (!outcome) {
      child.unref();
      outcome = { stillRunning: true, pid: child.pid, profileRetained: profile };
      cleanupFailure(new Error("Owned Electron did not exit naturally within 15 seconds"));
    }
    if (outcome.code !== 0 || outcome.signal || outcome.error)
      cleanupFailure(new Error(`Owned Electron exit was not clean: ${q(outcome)}`));
  }
  try {
    server.closeAllConnections();
    if (server.listening) await new Promise((done, reject) => server.close((error) => error ? reject(error) : done()));
  } catch (cause) { cleanupFailure(cause); }
  if (complete && !failure && process.exitCode !== 1 && outcome?.code === 0 && !outcome.signal && !outcome.error) {
    try {
      const actualTemporary = await realpath(temporary);
      const actualRoot = await realpath(tmpdir());
      const local = relative(actualRoot, actualTemporary);
      assert.ok(local && !local.startsWith("..") && !isAbsolute(local)
        && basename(actualTemporary).startsWith("mingshen-workflow-tools-"), "Unsafe cleanup path");
      await rm(actualTemporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      temporaryRemoved = true;
    } catch (cause) { cleanupFailure(cause); }
  }
  const success = complete && !failure && process.exitCode !== 1 && outcome?.code === 0;
  console.log(JSON.stringify({ success, passed, screenshots, resultPath: await saveResult(success, failure),
    retainedTemporary: temporaryRemoved ? null : temporary }, null, 2));
}
