import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createPortServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { experimentalExecutable } from "./experimental-executable.mjs";

const packagedInput = process.env.MSH_SMOKE_PACKAGED_EXE;
assert.ok(!packagedInput || isAbsolute(packagedInput), "MSH_SMOKE_PACKAGED_EXE must be an absolute executable path");
const packagedExecutable = packagedInput ? resolve(packagedInput) : null;
const electronRequireBase = packagedExecutable
  ? "process.getBuiltinModule('path').join(process.resourcesPath,'app.asar','out','main','index.js')"
  : "process.cwd()+'/package.json'";
const temporary = await mkdtemp(join(tmpdir(), "mingshen-v138-history-"));
const home = join(temporary, "home");
const profile = join(temporary, "profile");
const workspace = join(temporary, "workspace");
const evidence = resolve(".impeccable/review", `v138-history-import-${Date.now()}`);
const secret = `history-synthetic-${randomUUID()}`;
const sentinel = join(workspace, "SHOULD_NOT_EXIST.txt");
const passes = [];
const screenshots = [];
const measurements = [];
const historyObservations = [];
const exceptions = [];
const fixtureErrors = [];
const providerRequests = [];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const quote = JSON.stringify;
const sources = ["workbuddy", "zcode", "codex", "claude_code", "commandcode", "deepseek_harness", "opencode", "qoder"];
const t0 = "2026-01-01T00:00:00.000Z";
const t1 = "2026-01-01T00:00:01.000Z";
const t2 = "2026-01-01T00:00:02.000Z";
const wbTitle = "V138 WorkBuddy indexed title";
const zTitle = "V138 Zcode indexed title";
const codexTitle = "V138 Codex indexed title";
const claudeTitle = "V138 Claude selected branch title";
const commandTitle = "V138 CommandCode indexed title";
const deepseekTitle = "V138 DeepSeek Harness title";
const deepseekMultiTitle = "V138 DeepSeek multi-frame";
const openCodeTitle = "V138 OpenCode title";
const qoderTitle = "V138 Qoder user title";
const wbPrivate = "V138_ASSISTANT_BODY_NOT_IN_SCAN_PREVIEW";
const wbUser = `V138_WORKBUDDY_USER ${"x".repeat(260)} USER_END_NOT_IN_PREVIEW`;
let child;
let main;
let renderer;
let origin;
let modelInfo;
let packagedBinding;
let packagedVerified = false;

const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    assert.equal(request.method, "POST");
    assert.equal(url.pathname, "/v1/chat/completions");
    assert.equal(request.headers.authorization, `Bearer ${secret}`);
    assert.equal(body.model, "history-text-second");
    assert.ok(Array.isArray(body.messages));
    const conversation = JSON.stringify(body.messages);
    const markers = [
      ["workbuddy", "V138_WORKBUDDY_USER", wbPrivate, "V138_TOOL_ARGUMENTS"],
      ["commandcode", "V138_COMMAND_USER", "V138_COMMAND_ASSISTANT", "V138_COMMAND_TOOL"],
      ["deepseek_harness", "V138_DEEPSEEK_USER", "V138_DEEPSEEK_ASSISTANT", "V138_DEEPSEEK_TOOL"],
      ["opencode", "V138_OPENCODE_USER", "V138_OPENCODE_ASSISTANT", "V138_OPENCODE_TOOL"],
      ["qoder", qoderTitle, "V138_QODER_ASSISTANT", "历史工具记录"],
    ];
    const selected = markers.find(([source]) => conversation.includes(`V138_CONTINUE_REQUEST ${source}`));
    assert.ok(selected, "No matching synthetic continuation");
    assert.ok(selected.slice(1).every((marker) => conversation.includes(marker)), `Missing visible history: ${selected[0]}`);
    assert.ok(body.messages.every((message) => message.role !== "tool" && !message.tool_calls && !message.tool_call_id));
    providerRequests.push({ method: request.method, path: url.pathname, model: body.model, source: selected[0], messages: body.messages.length });
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ id: "history-fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "V138 history fixture response." }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ id: "history-fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
    response.end("data: [DONE]\n\n");
  } catch (error) {
    fixtureErrors.push(String(error.stack || error).replaceAll(secret, "[redacted]"));
    if (!response.headersSent) response.writeHead(500, { "Content-Type": "text/plain" });
    response.end("Synthetic fixture rejected the request.");
  }
});

function record(description) {
  passes.push(description);
  console.log(`PASS ${passes.length}: ${description}`);
}

async function freePort() {
  const probe = createPortServer();
  await new Promise((done, reject) => { probe.once("error", reject); probe.listen(0, "127.0.0.1", done); });
  const port = probe.address().port;
  await new Promise((done) => probe.close(done));
  return port;
}

async function connect(port, kind) {
  let target;
  for (let attempt = 0; attempt < 240 && !target; attempt++) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json`).then((value) => value.json());
      target = targets.find((item) => item.webSocketDebuggerUrl && (kind === "main"
        ? item.type === "node"
        : item.type === "page" && /\/renderer\/index\.html(?:[?#]|$)/.test(item.url)));
    } catch {}
    if (!target) await sleep(100);
  }
  assert.ok(target, `Missing ${kind} debugger target`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  let sequence = 0;
  await new Promise((done, reject) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown")
      exceptions.push({ kind, text: message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text });
    if (message.method === "Inspector.targetCrashed") exceptions.push({ kind, text: "target crashed" });
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    message.error ? waiter.reject(new Error(message.error.message)) : waiter.done(message.result);
  });
  const send = (method, params = {}, timeoutMs = 60_000) => new Promise((done, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, timeoutMs);
    pending.set(id, { done, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  return {
    send,
    async evaluate(expression, timeoutMs = 60_000) {
      const output = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
      if (output.exceptionDetails) throw new Error(output.exceptionDetails.exception?.description || output.exceptionDetails.text);
      return output.result.value;
    },
    close() { for (const waiter of pending.values()) clearTimeout(waiter.timer); socket.close(); },
  };
}

async function until(expression, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (await renderer.evaluate(expression)) return; }
    catch (error) { if (!/context|navigat|destroyed|reload/i.test(String(error))) throw error; }
    await sleep(80);
  }
  throw new Error(`Timed out waiting for: ${expression}`);
}

async function click(selector) {
  await until(`Boolean(document.querySelector(${quote(selector)})?.getClientRects().length&&!document.querySelector(${quote(selector)}).disabled)`);
  await renderer.evaluate(`document.querySelector(${quote(selector)}).click();true`);
}

async function clickText(selector, text) {
  const target = `[...document.querySelectorAll(${quote(selector)})].find(element=>element.getClientRects().length&&!element.disabled&&element.textContent.trim()===${quote(text)})`;
  await until(`Boolean(${target})`);
  await renderer.evaluate(`${target}.click();true`);
}

async function fill(selector, text) {
  await until(`Boolean(document.querySelector(${quote(selector)}))`);
  await renderer.evaluate(`(()=>{const element=document.querySelector(${quote(selector)});element.focus();element.select();return true})()`);
  if (text) await renderer.send("Input.insertText", { text });
  else {
    await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  }
  await until(`document.querySelector(${quote(selector)})?.value===${quote(text)}`);
}

async function select(selector, value) {
  await renderer.evaluate(`(()=>{const element=document.querySelector(${quote(selector)});element.value=${quote(value)};element.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  await until(`document.querySelector(${quote(selector)})?.value===${quote(value)}`);
}

async function capture(name) {
  await renderer.send("Page.bringToFront");
  await renderer.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
  const image = await renderer.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  const path = join(evidence, `${name}.png`);
  await writeFile(path, Buffer.from(image.data, "base64"));
  screenshots.push(path);
}

async function measure(name) {
  const geometry = await renderer.evaluate(`(()=>{
    const panel=document.querySelector('[data-testid="history-import-panel"]');if(!panel)return null;
    const rect=element=>{const r=element.getBoundingClientRect();return{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};
    return {name:${quote(name)},width:innerWidth,height:innerHeight,panel:rect(panel),documentWidth:document.documentElement.scrollWidth,
      bodyWidth:document.body.scrollWidth,controls:[...panel.querySelectorAll('button,input,select')].filter(e=>e.getClientRects().length).map(e=>({testId:e.dataset.testid??null,rect:rect(e),disabled:e.disabled}))};
  })()`);
  assert.ok(geometry && geometry.panel.width > 0 && geometry.panel.height > 0, `${name}: missing panel`);
  assert.ok(geometry.documentWidth <= geometry.width + 1 && geometry.bodyWidth <= geometry.width + 1, `${name}: horizontal overflow`);
  measurements.push(geometry);
  await capture(name);
}

async function measureVisible(name, selector) {
  await until(`Boolean(document.querySelector(${quote(selector)})?.getClientRects().length)`);
  await renderer.evaluate(`document.querySelector(${quote(selector)}).scrollIntoView({block:'start',inline:'nearest'});true`);
  await sleep(150);
  const geometry = await renderer.evaluate(`(()=>{
    const panel=document.querySelector('[data-testid="history-import-panel"]');
    const target=document.querySelector(${quote(selector)});
    const clip=e=>{
      let r=e.getBoundingClientRect(), left=Math.max(0,r.left), right=Math.min(innerWidth,r.right), top=Math.max(0,r.top), bottom=Math.min(innerHeight,r.bottom);
      for(let p=e.parentElement;p;p=p.parentElement){const s=getComputedStyle(p),b=p.getBoundingClientRect();
        if(['auto','scroll','hidden','clip'].includes(s.overflowX)){left=Math.max(left,b.left);right=Math.min(right,b.right)}
        if(['auto','scroll','hidden','clip'].includes(s.overflowY)){top=Math.max(top,b.top);bottom=Math.min(bottom,b.bottom)}}
      return {left,right,top,bottom,width:Math.max(0,right-left),height:Math.max(0,bottom-top)};
    };
    const targetRect=clip(target);
    const controls=[...panel.querySelectorAll('button,input,select')].map(e=>({testId:e.dataset.testid??null,rect:clip(e)})).filter(x=>x.rect.width>2&&x.rect.height>2);
    const overlaps=[];for(let i=0;i<controls.length;i++)for(let j=i+1;j<controls.length;j++){
      const a=controls[i].rect,b=controls[j].rect;
      if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1)
        overlaps.push([controls[i].testId,controls[j].testId]);
    }
    return {name:${quote(name)},width:innerWidth,height:innerHeight,target:targetRect,controls,overlaps,documentWidth:document.documentElement.scrollWidth,bodyWidth:document.body.scrollWidth};
  })()`);
  assert.ok(geometry.target.width > 0 && geometry.target.height > 0, `${name}: target is not visible`);
  assert.ok(geometry.controls.length > 0, `${name}: no visible controls`);
  assert.ok(geometry.documentWidth <= geometry.width + 1 && geometry.bodyWidth <= geometry.width + 1, `${name}: horizontal overflow`);
  assert.deepEqual(geometry.overlaps, [], `${name}: visible controls overlap`);
  measurements.push(geometry);
  await capture(name);
}

async function acceptPolicies() {
  await until('Boolean(document.querySelector(".policy-consents"))');
  await renderer.evaluate('Promise.resolve(window.mingshen.readPolicy("terms","zh-CN")).catch(()=>null)');
  await sleep(5_200);
  await renderer.evaluate('document.querySelectorAll(".policy-consents input").forEach(input=>input.click());true');
  await clickText(".policy-dialog button", "同意并继续");
  await clickText(".policy-dialog button", "开始使用");
  await until('!document.querySelector(".policy-dialog")');
  if (await renderer.evaluate('Boolean(document.querySelector("#update-title"))')) {
    await clickText("button", "稍后再说");
    await until('!document.querySelector("#update-title")');
  }
}

async function openSettings() {
  if (!await renderer.evaluate('Boolean(document.querySelector(".settings-workspace"))'))
    await click('.app-topbar button[aria-label="打开设置"],.app-topbar button[aria-label="Open settings"],.orbit-tool-rail button[data-orbit-action="settings"]');
  const english = await renderer.evaluate('document.documentElement.lang==="en"');
  await clickText(".settings-nav__item", english ? "Sessions and data" : "会话与数据");
  await until('Boolean(document.querySelector("[data-testid=history-import-toggle]"))');
  if (!await renderer.evaluate('Boolean(document.querySelector("[data-testid=history-import-panel]"))')) await click("[data-testid=history-import-toggle]");
}

async function closeSettings() {
  if (!await renderer.evaluate('Boolean(document.querySelector(".settings-workspace"))')) return;
  await click(".settings-content__header button");
  await until('!document.querySelector(".settings-workspace")||Boolean(document.querySelector(".mingshen-dialog"))');
  if (await renderer.evaluate('Boolean(document.querySelector(".mingshen-dialog"))')) {
    await click(".mingshen-dialog__actions button:last-child");
    await until('!document.querySelector(".settings-workspace")');
  }
}

async function reload() {
  await renderer.evaluate('globalThis.__historyReloadMarker="old";true');
  await renderer.send("Page.reload");
  await until('globalThis.__historyReloadMarker===undefined&&Boolean(window.mingshen&&document.querySelector(".session-sidebar"))');
}

async function present(style, locale, theme, width, height) {
  await closeSettings();
  await renderer.evaluate(`(async()=>{await window.mingshen.desktopAction('locale',${quote(locale)});
    localStorage.setItem('mingshen.locale',${quote(locale)});localStorage.setItem('mingshen.theme',${quote(theme)});
    await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:${quote(style)}})})()`);
  await reload();
  await until(`document.documentElement.dataset.interfaceStyle===${quote(style)}`);
  await renderer.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await renderer.evaluate('window.dispatchEvent(new Event("resize"));true');
  await openSettings();
}

const lines = (records) => `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;

async function createFixtures() {
  const paths = {
    workbuddy: join(home, ".workbuddy"), zcode: join(home, ".zcode"),
    codex: join(home, ".codex"), claude: join(home, ".claude"),
    commandcode: join(home, ".commandcode"), deepseek_harness: join(home, ".dsh"),
    opencode: join(home, ".local", "share", "opencode"), qoder: join(home, ".qoder"),
  };
  const wb = join(paths.workbuddy, "projects", "project-one", "wb-session.jsonl");
  const zdb = join(paths.zcode, "cli", "db", "db.sqlite");
  const zindex = join(paths.zcode, "v2", "tasks-index.sqlite");
  const codexDirectory = join(paths.codex, "sessions", "2026", "01", "01");
  const codex = join(codexDirectory, "rollout-primary.jsonl");
  const codexAmbiguous = join(codexDirectory, "rollout-ambiguous-a.jsonl");
  const claude = join(paths.claude, "projects", "fixture-project", "claude-primary.jsonl");
  const command = join(paths.commandcode, "projects", "fixture-project", "command-session.jsonl");
  const deepseek = join(paths.deepseek_harness, "sessions", "fixture-project", "deepseek-session", "session.v4.jsonl");
  const deepseekMulti = join(paths.deepseek_harness, "sessions", "fixture-project", "deepseek-multi", "session.v4.jsonl.zstd");
  const openCodeDb = join(paths.opencode, "opencode.db");
  const qoder = join(paths.qoder, "projects", "fixture-project", "qoder-session.jsonl");
  const qoderMixed = join(dirname(qoder), "qoder-mixed.jsonl");
  const qoderBefore = join(dirname(qoder), "qoder-a-before.jsonl");
  const qoderBroken = join(dirname(qoder), "qoder-broken.jsonl");
  const workspaceForward = `${workspace.toUpperCase().replaceAll("\\", "/")}/`;
  const workspaceMixed = workspace.toLowerCase().replaceAll("\\", "/");
  await Promise.all([dirname(wb), dirname(zdb), dirname(zindex), codexDirectory, dirname(claude), dirname(command), dirname(deepseek), dirname(deepseekMulti), paths.opencode, dirname(qoder)].map((path) => mkdir(path, { recursive: true })));
  await writeFile(wb, lines([
    { type: "message", id: "wb-u", role: "user", sessionId: "wb-session", cwd: workspace, timestamp: Date.parse(t0), content: [{ type: "input_text", text: wbUser }] },
    { type: "message", id: "wb-a", role: "assistant", sessionId: "wb-session", timestamp: Date.parse(t1), content: [{ type: "output_text", text: wbPrivate }] },
    { type: "function_call", id: "wb-call", sessionId: "wb-session", timestamp: Date.parse(t2), name: "exec_command", arguments: `V138_TOOL_ARGUMENTS ${sentinel}` },
    { type: "function_call_result", id: "wb-result", sessionId: "wb-session", timestamp: Date.parse(t2), output: "V138_TOOL_RESULT" },
  ]));
  const wbdb = new DatabaseSync(join(paths.workbuddy, "workbuddy.db"));
  try {
    wbdb.exec("CREATE TABLE sessions(id TEXT PRIMARY KEY,cwd TEXT,title TEXT,custom_title TEXT,status TEXT,created_at INTEGER,updated_at INTEGER,deleted_at INTEGER)");
    wbdb.prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?)").run("wb-session", workspace, "Original WB", wbTitle, "active", Date.parse(t0), Date.parse(t2), null);
  } finally { wbdb.close(); }
  const z = new DatabaseSync(zdb);
  try {
    z.exec("CREATE TABLE session(id TEXT PRIMARY KEY,project_id TEXT,directory TEXT,title TEXT,time_created INTEGER,time_updated INTEGER,time_archived INTEGER,time_deleted INTEGER,task_type TEXT,parent_id TEXT); CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,sequence INTEGER,time_created INTEGER,time_updated INTEGER,data TEXT); CREATE TABLE part(id TEXT PRIMARY KEY,message_id TEXT,session_id TEXT,sequence INTEGER,time_created INTEGER,time_updated INTEGER,data TEXT); CREATE TABLE session_purge(session_id TEXT,state TEXT)");
    z.prepare("INSERT INTO session VALUES(?,?,?,?,?,?,?,?,?,?)").run("z-session", "project", workspace, "Original Zcode", Date.parse(t0), Date.parse(t2), Date.parse(t2), null, "interactive", null);
    const msg = z.prepare("INSERT INTO message VALUES(?,?,?,?,?,?)");
    const part = z.prepare("INSERT INTO part VALUES(?,?,?,?,?,?,?)");
    for (const [id, role, index, value] of [["z-u", "user", 1, "V138_ZCODE_USER"], ["z-a", "assistant", 2, "V138_ZCODE_ASSISTANT"]]) {
      const semantics = role === "user"
        ? { origin: "real_user", providerVisibility: "visible" }
        : { origin: "agent_runtime", kind: "assistant_response", uiVisibility: "visible", transcriptVisibility: "visible", providerVisibility: "visible" };
      msg.run(id, "z-session", index, Date.parse(t0) + index * 1000, Date.parse(t0) + index * 1000, JSON.stringify({ role, semantics }));
      part.run(`${id}-part`, id, "z-session", 1, Date.parse(t0) + index * 1000, Date.parse(t0) + index * 1000, JSON.stringify({ type: "text", text: value, blockIndex: 0 }));
    }
    part.run("z-tool", "z-a", "z-session", 2, Date.parse(t2), Date.parse(t2), JSON.stringify({ type: "tool", tool: "exec_command", blockIndex: 1, state: { status: "completed", input: { marker: "V138_ZCODE_TOOL" }, output: "done" } }));
  } finally { z.close(); }
  const zi = new DatabaseSync(zindex);
  try {
    zi.exec("CREATE TABLE tasks(task_id TEXT,workspace_path TEXT,deleted INTEGER,archived INTEGER,title TEXT,acp_session_id TEXT)");
    zi.prepare("INSERT INTO tasks VALUES(?,?,?,?,?,?)").run("z-session", workspace, 0, 1, zTitle, null);
  } finally { zi.close(); }
  const codexRecords = (id, user) => [
    { timestamp: t0, type: "session_meta", payload: { id, cwd: workspace, timestamp: t0 } },
    { timestamp: t1, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: user }] } },
    { timestamp: t2, type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: `V138_CODEX_ASSISTANT ${id}` }] } },
  ];
  await writeFile(codex, lines(codexRecords("codex-primary", "V138_CODEX_USER")));
  await writeFile(join(paths.codex, "session_index.jsonl"), lines([{ id: "codex-primary", thread_name: codexTitle }]));
  for (let index = 0; index < 52; index++) {
    const id = `codex-filler-${String(index).padStart(2, "0")}`;
    await writeFile(join(codexDirectory, `rollout-${id}.jsonl`), lines(codexRecords(id, `V138 pagination ${id}`)));
  }
  await writeFile(codexAmbiguous, lines(codexRecords("codex-ambiguous", "V138_CODEX_AMBIGUOUS_FIRST")));
  await writeFile(join(codexDirectory, "rollout-ambiguous-b.jsonl"), lines(codexRecords("codex-ambiguous", "V138_CODEX_AMBIGUOUS_SECOND")));
  await writeFile(claude, lines([
    { type: "user", uuid: "cu1", parentUuid: null, sessionId: "claude-primary", cwd: workspace, timestamp: t0, message: { role: "user", content: "V138_CLAUDE_USER" } },
    { type: "assistant", uuid: "ca1", parentUuid: "cu1", sessionId: "claude-primary", timestamp: t1, message: { role: "assistant", content: [{ type: "text", text: "V138_CLAUDE_FIRST" }] } },
    { type: "user", uuid: "cu-branch", parentUuid: "ca1", sessionId: "claude-primary", timestamp: t2, message: { role: "user", content: "V138_CLAUDE_OTHER_BRANCH" } },
    { type: "user", uuid: "cu2", parentUuid: "ca1", sessionId: "claude-primary", timestamp: t2, message: { role: "user", content: "V138_CLAUDE_SELECTED_BRANCH" } },
    { type: "assistant", uuid: "ca2", parentUuid: "cu2", sessionId: "claude-primary", timestamp: t2, message: { role: "assistant", content: [{ type: "text", text: "V138_CLAUDE_FINAL" }] } },
    { type: "custom-title", sessionId: "claude-primary", customTitle: claudeTitle },
  ]));
  await writeFile(command, lines([
    { type: "session", version: 3, id: "command-session", timestamp: t0, cwd: workspaceForward },
    { type: "message", id: "command-user", parentId: null, timestamp: t1, message: { role: "user", content: [{ type: "text", text: "V138_COMMAND_USER" }] } },
    { type: "message", id: "command-assistant", parentId: "command-user", timestamp: t2, message: { role: "assistant", content: [{ type: "text", text: "V138_COMMAND_ASSISTANT" }, { type: "tool_use", id: "command-tool", name: "exec_command", input: { marker: "V138_COMMAND_TOOL", path: sentinel } }] } },
  ]));
  await writeFile(join(dirname(command), "command-session.meta.json"), JSON.stringify({ title: commandTitle }));
  await writeFile(deepseek, lines([
    { type: "session", version: 4, id: "deepseek-session", createdAt: Date.parse(t0), cwd: workspaceMixed, delegationDepth: 0 },
    { type: "user/message", surfaceOp: "append", data: { role: "user", source: { kind: "user" }, content: [{ type: "text", text: "V138_DEEPSEEK_USER" }] } },
    { type: "assistant/message", surfaceOp: "append", data: { message: { role: "assistant", source: { kind: "model" }, content: [{ type: "text", text: "V138_DEEPSEEK_ASSISTANT" }] } } },
    { type: "tool/call", data: { name: "exec_command", arguments: `V138_DEEPSEEK_TOOL ${sentinel}` } },
    { type: "session/title", data: { title: deepseekTitle } },
  ]));
  await writeFile(deepseekMulti, Buffer.concat([
    zstdCompressSync(Buffer.from(lines([
      { type: "session", version: 4, id: "deepseek-multi", createdAt: Date.parse(t0), cwd: workspaceForward, delegationDepth: 0 },
      { type: "user/message", surfaceOp: "append", data: { role: "user", source: { kind: "user" }, content: [{ type: "text", text: deepseekMultiTitle }] } },
    ]))),
    zstdCompressSync(Buffer.from(lines([
      { type: "assistant/message", surfaceOp: "append", data: { message: { role: "assistant", source: { kind: "model" }, content: [{ type: "text", text: "V138_DEEPSEEK_SECOND_ZSTD_FRAME" }] } } },
    ]))),
  ]));
  const openCode = new DatabaseSync(openCodeDb);
  try {
    openCode.exec("CREATE TABLE session_v2(id TEXT PRIMARY KEY,directory TEXT,title TEXT,time_created INTEGER,time_updated INTEGER,time_archived INTEGER); CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,seq INTEGER,time_created INTEGER,data TEXT)");
    openCode.prepare("INSERT INTO session_v2 VALUES(?,?,?,?,?,?)").run("opencode-session", workspaceForward, openCodeTitle, Date.parse(t0), Date.parse(t2), null);
    const message = openCode.prepare("INSERT INTO session_message VALUES(?,?,?,?,?,?)");
    message.run("open-user", "opencode-session", "user", 1, Date.parse(t1), JSON.stringify({ text: "V138_OPENCODE_USER" }));
    message.run("open-assistant", "opencode-session", "assistant", 2, Date.parse(t2), JSON.stringify({ content: [{ type: "text", text: "V138_OPENCODE_ASSISTANT" }, { type: "tool", tool: "exec_command", state: { status: "completed", input: { marker: "V138_OPENCODE_TOOL", path: sentinel }, output: "done" } }] }));
  } finally { openCode.close(); }
  await writeFile(qoder, lines([
    { type: "user", uuid: "qoder-user", parentUuid: null, sessionId: "qoder-session", timestamp: t0, cwd: workspaceMixed, message: { role: "user", content: qoderTitle } },
    { type: "assistant", uuid: "qoder-assistant", parentUuid: "qoder-user", sessionId: "qoder-session", timestamp: t1, message: { role: "assistant", content: [{ type: "text", text: "V138_QODER_ASSISTANT" }, { type: "tool_use", id: "qoder-tool", name: "exec_command", input: { marker: "V138_QODER_TOOL", path: sentinel } }] } },
  ]));
  await writeFile(qoderBefore, lines([
    { type: "user", uuid: "qoder-before", parentUuid: null, sessionId: "qoder-before", timestamp: t0, cwd: workspace, message: { role: "user", content: "V138_QODER_BEFORE_DAMAGED_METADATA" } },
  ]));
  await writeFile(qoderBroken, lines([
    { type: "user", uuid: "qoder-broken", parentUuid: null, sessionId: "qoder-broken", timestamp: t0, cwd: workspace, message: { role: "user", content: "V138_QODER_MUST_BE_SKIPPED" } },
  ]));
  await writeFile(join(dirname(qoder), "qoder-broken-session.json"), "{broken");
  await writeFile(qoderMixed, lines([
    { type: "user", uuid: "qoder-mixed-first", parentUuid: null, sessionId: "qoder-mixed-a", timestamp: t0, cwd: workspace, message: { role: "user", content: "V138_QODER_AMBIGUOUS_FIRST" } },
    { type: "assistant", uuid: "qoder-mixed-second", parentUuid: "qoder-mixed-first", sessionId: "qoder-mixed-b", timestamp: t1, message: { role: "assistant", content: "V138_QODER_AMBIGUOUS_SECOND" } },
  ]));
  return { ...paths, wb, zdb, zindex, codexFile: codex, codexAmbiguous, claudeFile: claude, command, deepseek, deepseekMulti, openCodeDb, qoderFile: qoder, qoderMixed };
}

async function fingerprints(roots) {
  const result = [];
  async function visit(root, directory) {
    const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    result.push({ root: basename(root), directory: relative(root, directory), entries: entries.map((entry) => entry.name) });
    for (const entry of entries) {
      const path = join(directory, entry.name);
      assert.equal((await lstat(path)).isSymbolicLink(), false, "Fixture source must not contain a link");
      if (entry.isDirectory()) await visit(root, path);
      else {
        assert.equal(entry.isFile(), true);
        result.push({ root: basename(root), file: relative(root, path), sha256: createHash("sha256").update(await readFile(path)).digest("hex") });
      }
    }
  }
  for (const root of roots) await visit(root, root);
  return result;
}

async function fileSha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function createBulkMessageFixtures() {
  const root = join(temporary, "bulk-message-workbuddy");
  const project = join(root, "projects", "bulk-messages");
  const workdir = join(temporary, "bulk-message-workspace");
  await Promise.all([project, workdir].map((path) => mkdir(path, { recursive: true })));
  const expected = new Map();
  const body = "This synthetic office conversation records a project decision, its rationale, and the next agreed action. ";
  const content = body.repeat(Math.ceil((192 * 1024) / body.length)).slice(0, 192 * 1024);
  const index = new DatabaseSync(join(root, "workbuddy.db"));
  let messageBytes = 0;
  try {
    index.exec("CREATE TABLE sessions(id TEXT PRIMARY KEY,cwd TEXT,title TEXT,custom_title TEXT,status TEXT,created_at INTEGER,updated_at INTEGER,deleted_at INTEGER)");
    const insert = index.prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?)");
    for (let number = 0; number < 100; number++) {
      const id = `wb-bulk-${String(number).padStart(3, "0")}`;
      const title = `V138 WorkBuddy content ${String(number).padStart(3, "0")}`;
      const messages = ["user", "assistant"].map((role, sequence) => {
        const text = `V138_BULK_${id}_${sequence}_BEGIN ${content} V138_BULK_${id}_${sequence}_END`;
        const bytes = Buffer.byteLength(text);
        messageBytes += bytes;
        expected.set(`${title}:${sequence + 1}`, {
          role,
          bytes,
          sha256: createHash("sha256").update(text).digest("hex"),
        });
        return { type: "message", id: `${id}-${sequence}`, role, sessionId: id, cwd: workdir,
          timestamp: Date.parse(sequence ? t2 : t0), content: [{ type: role === "user" ? "input_text" : "output_text", text }] };
      });
      await writeFile(join(project, `${id}.jsonl`), lines(messages));
      insert.run(id, workdir, title, null, "active", Date.parse(t0), Date.parse(t2), null);
    }
  } finally { index.close(); }
  assert.ok(messageBytes > 32 * 1024 * 1024, "Visible message text alone must exceed 32 MiB");
  return { root, workdir, expected, messageBytes, before: await fingerprints([root]) };
}

async function verifySingleLargeCodexHistory() {
  const root = join(temporary, "single-large-codex");
  const workdir = join(temporary, "single-large-workspace");
  await Promise.all([root, workdir].map((path) => mkdir(path, { recursive: true })));
  const file = join(root, "rollout-single-large.jsonl");
  const handle = await open(file, "wx");
  const expected = [];
  const phrase = "This synthetic project conversation records the implementation, verification, and remaining work in clear detail. ";
  const content = phrase.repeat(Math.ceil((192 * 1024) / phrase.length)).slice(0, 192 * 1024);
  let bytes = 0;
  try {
    await handle.writeFile(lines([{ timestamp: t0, type: "session_meta", payload: { id: "single-large", cwd: workdir, timestamp: t0 } }]));
    for (let index = 0; index < 180; index++) {
      const role = index % 2 ? "assistant" : "user";
      const text = `V138_SINGLE_${String(index).padStart(3, "0")}_BEGIN ${content} V138_SINGLE_${String(index).padStart(3, "0")}_END`;
      const length = Buffer.byteLength(text);
      bytes += length;
      expected.push({ role, length, sha256: createHash("sha256").update(text).digest("hex") });
      await handle.writeFile(lines([{ timestamp: index % 2 ? t2 : t1, type: "response_item", payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] } }]));
    }
  } finally { await handle.close(); }
  assert.ok(bytes > 32 * 1024 * 1024 && (await lstat(file)).size > 32 * 1024 * 1024);
  const before = await fileSha256(file);
  const snapshot = await renderer.evaluate(`window.mingshen.scanLocalHistory({sources:['codex'],customPaths:[{source:'codex',path:${quote(file)}}]})`, 300_000);
  assert.equal(snapshot.sources[0].status, "found");
  assert.equal(snapshot.candidates.length, 1);
  assert.equal(snapshot.candidates[0].messageCount, expected.length);
  assert.match(snapshot.candidates[0].excerpt, /^V138_SINGLE_000_BEGIN/);
  assert.equal(snapshot.candidates[0].requiresReview, true);
  const imported = await renderer.evaluate(`window.mingshen.importLocalHistory({scanId:${quote(snapshot.scanId)},candidateIds:[${quote(snapshot.candidates[0].id)}]})`, 300_000);
  assert.equal(imported.imported, 1);
  assert.equal(imported.messageCount, expected.length);
  assert.equal(imported.sessionIds.length, 1);
  const database = new DatabaseSync(join(profile, "mingshen.db"), { readOnly: true });
  let checked = 0;
  let storedBytes = 0;
  try {
    for (const row of database.prepare("SELECT role,parts_json FROM messages WHERE session_id=? ORDER BY seq").iterate(imported.sessionIds[0])) {
      const wanted = expected[checked];
      assert.ok(wanted, "Unexpected extra message in the large Codex conversation");
      const parts = JSON.parse(row.parts_json);
      assert.equal(parts.length, 1);
      assert.equal(parts[0].type, "text");
      assert.equal(row.role, wanted.role);
      assert.equal(Buffer.byteLength(parts[0].text), wanted.length);
      assert.equal(createHash("sha256").update(parts[0].text).digest("hex"), wanted.sha256);
      if (checked === 0 || checked === expected.length - 1)
        assert.ok(parts[0].text.endsWith(`V138_SINGLE_${String(checked).padStart(3, "0")}_END`));
      storedBytes += wanted.length;
      checked++;
    }
  } finally { database.close(); }
  assert.equal(checked, expected.length);
  assert.equal(storedBytes, bytes);
  assert.equal(await fileSha256(file), before, "Large Codex source must remain unchanged");
  record("One Codex history with more than 32 MiB of visible messages retains all 180 messages and both endpoints; each persisted message hash matches the unchanged source fixture.");
}

async function scanLargeAndActiveFixtures(fixtures) {
  const root = join(temporary, "large-active-history");
  const workbuddy = join(root, "workbuddy");
  const workbuddyProject = join(workbuddy, "projects", "project-one");
  const codex = join(root, "codex");
  const zcodeDb = join(root, "zcode-wal.sqlite");
  const openCodeDb = join(root, "opencode-wal.db");
  await Promise.all([workbuddyProject, codex].map((path) => mkdir(path, { recursive: true })));
  await Promise.all([copyFile(fixtures.zdb, zcodeDb), copyFile(fixtures.openCodeDb, openCodeDb)]);

  const wbDb = new DatabaseSync(join(workbuddy, "workbuddy.db"));
  const filler = lines([{ type: "session-meta", padding: "x".repeat(1024 * 1024) }]);
  let workbuddyBytes = 0;
  try {
    wbDb.exec("CREATE TABLE sessions(id TEXT PRIMARY KEY,cwd TEXT,title TEXT,custom_title TEXT,status TEXT,created_at INTEGER,updated_at INTEGER,deleted_at INTEGER)");
    const insert = wbDb.prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?)");
    for (let index = 0; index < 3; index++) {
      const id = `wb-large-${index}`;
      const file = join(workbuddyProject, `${id}.jsonl`);
      const handle = await open(file, "wx");
      try {
        await handle.writeFile(lines([{ type: "message", id: `${id}-start`, role: "user", sessionId: id, cwd: workspace, timestamp: Date.parse(t0), content: [{ type: "input_text", text: `V138_WB_LARGE_${index}_START` }] }]));
        for (let chunk = 0; chunk < 12; chunk++) await handle.writeFile(filler);
        await handle.writeFile(lines([{ type: "message", id: `${id}-end`, role: "assistant", sessionId: id, timestamp: Date.parse(t2), content: [{ type: "output_text", text: `V138_WB_LARGE_${index}_END` }] }]));
      } finally { await handle.close(); }
      const size = (await lstat(file)).size;
      assert.ok(size < 32 * 1024 * 1024, "Each large WorkBuddy history must remain below 32 MiB");
      workbuddyBytes += size;
      insert.run(id, workspace, `V138 WorkBuddy large ${index}`, null, "active", Date.parse(t0), Date.parse(t2), null);
    }
  } finally { wbDb.close(); }
  assert.ok(workbuddyBytes > 32 * 1024 * 1024, "Combined WorkBuddy histories must exceed 32 MiB");

  const pair = (text) => lines([
    { timestamp: t0, type: "session_meta", payload: { id: "codex-compression-pair", cwd: workspace, timestamp: t0 } },
    { timestamp: t1, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } },
  ]);
  const plain = pair("V138_CODEX_PLAIN_ONLY");
  const compressed = pair("V138_CODEX_COMPRESSED_ONLY");
  await writeFile(join(codex, "rollout-pair.jsonl"), plain);
  await writeFile(join(codex, "rollout-pair.jsonl.zst"), zstdCompressSync(Buffer.from(compressed)));

  if (!packagedExecutable) {
    const large = new DatabaseSync(zcodeDb);
    try {
      assert.equal(large.prepare("PRAGMA auto_vacuum").get().auto_vacuum, 0);
      large.exec("CREATE TABLE smoke_padding(data BLOB); INSERT INTO smoke_padding VALUES(zeroblob(135266304)); DELETE FROM smoke_padding; DROP TABLE smoke_padding;");
    } finally { large.close(); }
    assert.ok((await lstat(zcodeDb)).size > 128 * 1024 * 1024, "Zcode fixture database must exceed 128 MiB");
  }

  let zcode;
  let opencode;
  try {
    zcode = new DatabaseSync(zcodeDb);
    opencode = new DatabaseSync(openCodeDb);
    for (const db of [zcode, opencode]) {
      assert.equal(db.prepare("PRAGMA journal_mode=WAL").get().journal_mode, "wal");
      db.exec("PRAGMA wal_autocheckpoint=0");
    }
    const [zcodeBase, openCodeBase] = await Promise.all([fileSha256(zcodeDb), fileSha256(openCodeDb)]);
    const time = Date.parse(t2) + 1000;
    zcode.exec("BEGIN");
    zcode.prepare("INSERT INTO session VALUES(?,?,?,?,?,?,?,?,?,?)").run("z-wal-session", "project", workspace, "V138 Zcode WAL only", time, time, null, null, "interactive", null);
    zcode.prepare("INSERT INTO message VALUES(?,?,?,?,?,?)").run("z-wal-user", "z-wal-session", 1, time, time, JSON.stringify({ role: "user", semantics: { origin: "real_user", providerVisibility: "visible" } }));
    zcode.prepare("INSERT INTO part VALUES(?,?,?,?,?,?,?)").run("z-wal-part", "z-wal-user", "z-wal-session", 1, time, time, JSON.stringify({ type: "text", text: "V138_ZCODE_WAL_USER", blockIndex: 0 }));
    zcode.exec("COMMIT");
    opencode.exec("BEGIN");
    opencode.prepare("INSERT INTO session_v2 VALUES(?,?,?,?,?,?)").run("open-wal-session", workspace, "V138 OpenCode WAL only", time, time, null);
    opencode.prepare("INSERT INTO session_message VALUES(?,?,?,?,?,?)").run("open-wal-user", "open-wal-session", "user", 1, time, JSON.stringify({ text: "V138_OPENCODE_WAL_USER" }));
    opencode.exec("COMMIT");
    assert.deepEqual(await Promise.all([fileSha256(zcodeDb), fileSha256(openCodeDb)]), [zcodeBase, openCodeBase], "WAL-only inserts must not modify the database files");
    const protectedFiles = [zcodeDb, `${zcodeDb}-wal`, openCodeDb, `${openCodeDb}-wal`];
    for (const wal of [protectedFiles[1], protectedFiles[3]]) assert.ok((await lstat(wal)).size > 0, "The source WAL must remain active during the scan");
    const before = await Promise.all(protectedFiles.map(fileSha256));
    const customPaths = [
      { source: "workbuddy", path: workbuddy },
      { source: "zcode", path: zcodeDb },
      { source: "codex", path: codex },
      { source: "opencode", path: openCodeDb },
    ];
    const snapshot = await renderer.evaluate(`window.mingshen.scanLocalHistory({sources:${quote(sources)},customPaths:${quote(customPaths)}})`);
    assert.deepEqual(await Promise.all(protectedFiles.map(fileSha256)), before, "Scanning must not alter either source database or its WAL");
    for (const source of sources) assert.equal(snapshot.sources.find((item) => item.source === source)?.status, "found", `${source}: joint large-history scan must preserve usable results`);
    const workbuddyCandidates = snapshot.candidates.filter((item) => item.source === "workbuddy");
    assert.equal(workbuddyCandidates.length, 3, "All three large WorkBuddy histories must be retained");
    for (const candidate of workbuddyCandidates) {
      assert.match(candidate.excerpt, /^V138_WB_LARGE_[0-2]_START$/);
      assert.equal(candidate.messageCount, 2, "Both visible messages must survive each large history");
      assert.ok(!candidate.requiresReview, "Complete synthetic histories should not need review");
    }
    record("An eight-source IPC scan retains all three complete WorkBuddy conversations when their combined files exceed 32 MiB, and other sources remain available.");

    const codexCandidates = snapshot.candidates.filter((item) => item.source === "codex");
    assert.equal(codexCandidates.length, 1, "Official compressed and plain siblings must form one candidate");
    assert.equal(codexCandidates[0].excerpt, "V138_CODEX_PLAIN_ONLY", "The plain Codex sibling must be preferred");
    assert.ok(!JSON.stringify(codexCandidates).includes("V138_CODEX_COMPRESSED_ONLY"));
    assert.ok(!snapshot.sources.find((item) => item.source === "codex").warnings.some((warning) => warning.includes("无法确认现行版本；已跳过整组")));
    record("Codex plain and .jsonl.zst compression siblings retain the plain conversation instead of being discarded as conflicting versions.");

    for (const [source, title, excerpt] of [["zcode", "V138 Zcode WAL only", "V138_ZCODE_WAL_USER"], ["opencode", "V138 OpenCode WAL only", "V138_OPENCODE_WAL_USER"]]) {
      assert.ok(snapshot.candidates.some((candidate) => candidate.source === source && candidate.title === title && candidate.excerpt === excerpt), `${source}: newest WAL-only conversation must be visible`);
    }
    record("Active Zcode and OpenCode WAL-only conversations are scanned while both original databases and WAL files retain their SHA-256 hashes.");
    if (!packagedExecutable) record("The active Zcode source remains readable with a database larger than 128 MiB; streaming hashes avoid loading it into memory.");
  } finally {
    opencode?.close();
    zcode?.close();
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
    ZCODE_HOME: join(home, ".zcode"), CODEX_PLUS_STATE_DIR: join(home, ".codex-session-delete"),
    DSH_HOME: join(home, ".dsh"), XDG_DATA_HOME: join(home, ".local", "share"), QODER_CONFIG_DIR: join(home, ".qoder"),
    MSH_EXPERIMENTAL: "1", MSH_USER_DATA_DIR: profile, MSH_DISABLE_AUTO_DEPENDENCIES: "1", MSH_NOTIFICATION_FIXTURE: "1" };
  for (const [name, value] of Object.entries(overrides)) {
    for (const key of Object.keys(environment)) if (key.toUpperCase() === name.toUpperCase()) delete environment[key];
    environment[name] = value;
  }
  for (const key of Object.keys(environment))
    if (["ZCODE_DATA_BASE_DIR", "OPENCODE_DB", "QODER_PROJECTS_DIR", "QODERCN_CONFIG_DIR", "NODE_PATH", "NODE_OPTIONS"].includes(key.toUpperCase())) delete environment[key];
  delete environment.ELECTRON_RUN_AS_NODE;
  const args = [`--inspect=${mainPort}`, ...(packagedExecutable ? [] : ["."]), `--remote-debugging-port=${rendererPort}`,
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`];
  child = spawn(packagedExecutable ?? experimentalExecutable(), args,
    { cwd: packagedExecutable ? dirname(packagedExecutable) : resolve("apps/desktop"), env: environment, windowsHide: true, stdio: "ignore" });
  main = await connect(mainPort, "main");
  await main.send("Runtime.enable");
  await main.evaluate(`(()=>{globalThis.__historyOriginalFetch=globalThis.fetch;globalThis.__historyBlockedNetwork=[];
    globalThis.fetch=(input,options)=>{const target=new URL(String(input&&typeof input==='object'&&'url' in input?input.url:input));
      if(target.origin===${quote(origin)})return globalThis.__historyOriginalFetch(input,options);
      if(target.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));
      globalThis.__historyBlockedNetwork.push(target.origin+target.pathname);return Promise.reject(new Error('History smoke blocked non-fixture network request'))};return true})()`);
  renderer = await connect(rendererPort, "renderer");
  await renderer.send("Runtime.enable");
  await renderer.send("Inspector.enable");
  await renderer.send("Page.enable");
  await renderer.send("Page.bringToFront");
  await renderer.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  if (packagedExecutable) {
    packagedBinding = await main.evaluate(`(()=>{
      const path=process.getBuiltinModule('path');
      const fs=process.getBuiltinModule('fs');
      const requireFromBundle=process.getBuiltinModule('module').createRequire(path.join(process.resourcesPath,'app.asar','out','main','index.js'));
      const electron=requireFromBundle('electron');
      return {isPackaged:electron.app.isPackaged,userData:electron.app.getPath('userData'),executable:process.execPath,
        archiveExists:fs.existsSync(path.join(process.resourcesPath,'app.asar')),
        historyWorkerExists:fs.existsSync(path.join(process.resourcesPath,'history-import','worker.cjs'))};
    })()`);
    const normalized = (value) => resolve(value).replaceAll("\\", "/").toLowerCase();
    assert.equal(packagedBinding.isPackaged, true, "The inspected app must actually be packaged");
    assert.equal(normalized(packagedBinding.userData), normalized(profile), "Packaged smoke must use the isolated profile");
    assert.equal(normalized(packagedBinding.executable), normalized(packagedExecutable), "The inspected app must be the requested executable");
    assert.equal(packagedBinding.archiveExists, true, "The packaged app.asar must exist");
    assert.equal(packagedBinding.historyWorkerExists, true, "The packaged history worker must exist");
    packagedVerified = true;
    record("The packaged executable uses the isolated profile and contains the application archive and history worker.");
  }
  await acceptPolicies();
  await renderer.evaluate(`(async()=>{for(const item of await window.mingshen.listMcpServers())if(item.enabled)await window.mingshen.setMcpServerEnabled(item.id,false);
    await window.mingshen.setModelRetrySettings({maxRetries:0});return true})()`);
}

async function configureModels() {
  return await renderer.evaluate(`(async()=>{
    const createProvider=async(name,protocol)=>window.mingshen.createProvider({name,baseUrl:${quote(`${origin}/v1`)},protocol,authMode:'bearer',apiKey:${quote(secret)},keyLabel:'Synthetic',neverReveal:true});
    const image=await createProvider('V138 image first','openai_images');
    await window.mingshen.createModel({providerId:image.id,modelId:'history-image',displayName:'V138 image',contextWindow:1,maxOutputTokens:1,inputModalities:['text'],outputModalities:['image'],toolCalls:false,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    globalThis.__historyImageProvider=image.id;
    return {imageProviderId:image.id};
  })()`);
}

async function createTextProviders() {
  return await renderer.evaluate(`(async()=>{
    const add=async(name,id)=>{const provider=await window.mingshen.createProvider({name,baseUrl:${quote(`${origin}/v1`)},protocol:'openai_chat_completions',authMode:'bearer',apiKey:${quote(secret)},keyLabel:'Synthetic',neverReveal:true});
      const view=await window.mingshen.createModel({providerId:provider.id,modelId:id,displayName:id,contextWindow:128000,maxOutputTokens:1024,inputModalities:['text'],outputModalities:['text'],toolCalls:true,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
      return {providerId:provider.id,modelId:view.models.find(item=>item.modelId===id).id}};
    const first=await add('V138 text first','history-text-first');await new Promise(done=>setTimeout(done,30));
    const second=await add('V138 text second','history-text-second');return {first,second};
  })()`);
}

async function chooseFixture(source, kind, path) {
  await main.evaluate(`(()=>{const electron=process.getBuiltinModule('module').createRequire(${electronRequireBase})('electron');
    if(!globalThis.__historyOriginalDialog)globalThis.__historyOriginalDialog=electron.dialog.showOpenDialog;
    globalThis.__historyChosenFile=${quote(path)};globalThis.__historyDialogOptions=null;
    electron.dialog.showOpenDialog=async(...args)=>{globalThis.__historyDialogOptions=args.at(-1);return {canceled:false,filePaths:[globalThis.__historyChosenFile]}};return true})()`);
  await click(`[data-testid=history-${kind === "directory" ? "path" : "file"}-${source}]`);
  await until(`document.querySelector('[data-testid=history-path-value-${source}]')?.title===${quote(path)}`);
  const options = await main.evaluate("globalThis.__historyDialogOptions");
  assert.ok(options?.properties?.includes(kind === "directory" ? "openDirectory" : "openFile"));
}

async function installHistoryProbe() {
  await renderer.evaluate(`(()=>{
    if(globalThis.__historyProbe)return true;
    const panel=document.querySelector('[data-testid="history-import-panel"]');
    if(!panel)throw new Error('History panel is unavailable');
    const p={events:[],snapshots:[],autoCancel:null,operationId:null,cancelIssued:false,cancelSnapshot:null};
    const sample=()=>{
      const view=document.querySelector('[data-testid="history-progress"]');
      const bar=view?.querySelector('progress');
      if(!view||!bar)return;
      const current={label:bar.getAttribute('aria-label'),value:bar.getAttribute('value'),max:bar.getAttribute('max'),text:view.innerText};
      if(p.snapshots.length<500&&JSON.stringify(p.snapshots.at(-1))!==JSON.stringify(current))p.snapshots.push(current);
      const event=p.events.findLast(item=>item.phase===p.autoCancel&&item.operationId===p.operationId);
      const button=view.querySelector('[data-testid="history-cancel"]');
      const readAmount=current.text.split('已读取（预算）')[1]?.split('/')[0]?.trim();
      const readyScan=p.autoCancel==='scan'&&event?.stage==='parse'&&event.bytesProcessed>0&&current.value===null&&current.text.includes('10 GiB')&&readAmount&&readAmount!=='0 B';
      const readyImport=p.autoCancel==='import'&&event?.stage==='write'&&event.completed>0&&event.completed<event.total&&Number(current.value)>0&&Number(current.value)<event.total&&Number(current.max)===event.total;
      if(!p.cancelIssued&&button&&!button.disabled&&(readyScan||readyImport)){
        p.cancelIssued=true;p.cancelSnapshot={event,current};button.click();
      }
    };
    p.unsubscribe=window.mingshen.onHistoryImportProgress(event=>{
      if(p.autoCancel){
        if(event.phase!==p.autoCancel)return;
        if(!p.operationId)p.operationId=event.operationId;
        if(event.operationId!==p.operationId)return;
      }
      p.events.push(event);queueMicrotask(sample);
    });
    p.observer=new MutationObserver(sample);
    p.observer.observe(panel,{subtree:true,childList:true,attributes:true,characterData:true});
    globalThis.__historyProbe=p;return true;
  })()`);
}

async function resetHistoryProbe(autoCancel = null) {
  await installHistoryProbe();
  await renderer.evaluate(`(()=>{const p=globalThis.__historyProbe;p.events=[];p.snapshots=[];p.autoCancel=${quote(autoCancel)};p.operationId=null;p.cancelIssued=false;p.cancelSnapshot=null;return true})()`);
}

async function scanUi() {
  await installHistoryProbe();
  const eventOffset = await renderer.evaluate("globalThis.__historyProbe.events.length");
  await click("[data-testid=history-scan]");
  await until(`globalThis.__historyProbe.events.slice(${eventOffset}).some(item=>item.phase==='scan')`, 180_000);
  const operationId = await renderer.evaluate(`globalThis.__historyProbe.events.slice(${eventOffset}).find(item=>item.phase==='scan').operationId`);
  await until(`globalThis.__historyProbe.events.slice(${eventOffset}).some(item=>item.operationId===${quote(operationId)}&&item.phase==='scan'&&item.stage==='complete'&&item.completed>0)`, 180_000);
  await until('Boolean(document.querySelector("[data-testid=history-status-workbuddy]"))&&document.querySelector(".history-import")?.getAttribute("aria-busy")==="false"', 180_000);
}

async function verifyReviewSelection() {
  await select("[data-testid=history-source-filter]", "codex");
  await fill("[data-testid=history-search]", "V138_CODEX_AMBIGUOUS");
  await until('document.querySelectorAll("[data-testid=history-candidate]").length===2');
  assert.equal(await renderer.evaluate('document.querySelectorAll("[data-testid=history-candidate-requires-review]").length'), 2);
  assert.equal(await renderer.evaluate('[...document.querySelectorAll("[data-testid=history-candidate-select]")].every(item=>!item.checked)'), true);
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=history-select-all]").disabled'), true);
  await click("[data-testid=history-candidate-select]");
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=history-candidate-select]").checked'), true);
  await click("[data-testid=history-candidate-select]");
  await click("[data-testid=history-include-review]");
  assert.equal(await renderer.evaluate('[...document.querySelectorAll("[data-testid=history-candidate-select]")].every(item=>!item.checked)'), true);
  await click("[data-testid=history-select-all]");
  assert.equal(await renderer.evaluate('[...document.querySelectorAll("[data-testid=history-candidate-select]")].every(item=>item.checked)'), true);
  const before = (await renderer.evaluate("window.mingshen.bootstrap()" )).sessions.length;
  await click("[data-testid=history-import]");
  await until('Boolean(document.querySelector(".mingshen-dialog[role=alertdialog]"))');
  const dialog = await renderer.evaluate('document.querySelector(".mingshen-dialog").innerText');
  assert.match(dialog, /其中\s*2\s*个需要核对/);
  assert.match(dialog, /历史可能不完整、包含旧稿或缺少附件/);
  await clickText(".mingshen-dialog__actions button", "取消");
  assert.equal((await renderer.evaluate("window.mingshen.bootstrap()" )).sessions.length, before);
  await click("[data-testid=history-select-all]");
  await click("[data-testid=history-include-review]");
  await fill("[data-testid=history-search]", "");
  await select("[data-testid=history-source-filter]", "");
  record("Conflicting Codex versions default to unchecked, allow manual selection, require explicit opt-in for bulk selection and show review risks before import.");
}

async function verifyBulkProgressAndCancellation() {
  const bulk = await createBulkMessageFixtures();
  await chooseFixture("workbuddy", "directory", bulk.root);
  const beforeCount = (await renderer.evaluate(`window.mingshen.listSessionPage({workspacePath:${quote(bulk.workdir)},limit:1})`)).total;
  assert.equal(beforeCount, 0);

  await resetHistoryProbe("scan");
  await click("[data-testid=history-scan]");
  await until('globalThis.__historyProbe.cancelIssued', 180_000);
  await until('document.querySelector("[data-testid=history-status-message]")?.textContent.includes("扫描已取消")&&document.querySelector(".history-import")?.getAttribute("aria-busy")==="false"', 180_000);
  let probe = await renderer.evaluate('(({events,snapshots,cancelIssued,cancelSnapshot})=>({events,snapshots,cancelIssued,cancelSnapshot}))(globalThis.__historyProbe)');
  assert.equal(probe.cancelIssued, true);
  assert.equal(probe.cancelSnapshot.current.value, null, "Scan progress must be indeterminate");
  assert.match(probe.cancelSnapshot.current.text, /已读取（预算）/);
  assert.match(probe.cancelSnapshot.current.text, /10 GiB/);
  assert.ok(probe.cancelSnapshot.event.bytesProcessed > 0);
  assert.ok(probe.events.some((event) => event.phase === "scan" && event.stage === "cancelled"));
  assert.equal((await renderer.evaluate(`window.mingshen.listSessionPage({workspacePath:${quote(bulk.workdir)},limit:1})`)).total, 0);
  historyObservations.push({ name: "scan-cancel", ...probe });
  await capture("bulk-scan-cancelled");

  await resetHistoryProbe();
  await scanUi();
  probe = await renderer.evaluate('(({events,snapshots})=>({events,snapshots}))(globalThis.__historyProbe)');
  assert.ok(probe.events.some((event) => event.phase === "scan" && event.stage === "parse" && event.bytesProcessed > 0 && event.total === null));
  assert.ok(probe.snapshots.some((item) => item.label === "扫描历史" && item.value === null && item.text.includes("10 GiB")));
  assert.ok(!JSON.stringify(probe.events).includes("V138_BULK_"), "Progress events must not contain message text");
  historyObservations.push({ name: "scan-complete", ...probe });
  if (!await renderer.evaluate('document.querySelector("[data-testid=history-select-all]").checked')) await click("[data-testid=history-select-all]");
  await click("[data-testid=history-select-all]");
  await select("[data-testid=history-source-filter]", "workbuddy");
  await fill("[data-testid=history-search]", "V138 WorkBuddy content");
  assert.equal(await renderer.evaluate('document.querySelectorAll("[data-testid=history-candidate]").length'), 50);
  await click("[data-testid=history-select-all]");
  assert.match(await renderer.evaluate('document.querySelector("[data-testid=history-import-panel]").innerText'), /已选\s*100\s*个/);
  await click("[data-testid=history-import]");
  await until('Boolean(document.querySelector(".mingshen-dialog[role=alertdialog]"))');
  await resetHistoryProbe("import");
  await clickText(".mingshen-dialog__actions button", "导入");
  await until('globalThis.__historyProbe.cancelIssued', 180_000);
  await until('document.querySelector("[data-testid=history-result]")?.textContent.includes("导入已取消")&&document.querySelector(".history-import")?.getAttribute("aria-busy")==="false"', 180_000);
  probe = await renderer.evaluate('(({events,snapshots,cancelIssued,cancelSnapshot})=>({events,snapshots,cancelIssued,cancelSnapshot}))(globalThis.__historyProbe)');
  const cancelled = probe.events.findLast((event) => event.phase === "import" && event.stage === "cancelled");
  assert.ok(cancelled && cancelled.completed > 0 && cancelled.completed < 100);
  assert.equal(cancelled.total, 100);
  assert.equal(Number(probe.cancelSnapshot.current.max), 100);
  assert.ok(Number(probe.cancelSnapshot.current.value) > 0);
  assert.match(await renderer.evaluate('document.querySelector("[data-testid=history-result]").textContent'), /已完成的会话已保留/);
  const firstCount = (await renderer.evaluate(`window.mingshen.listSessionPage({workspacePath:${quote(bulk.workdir)},limit:1})`)).total;
  assert.equal(firstCount, cancelled.sessions);
  assert.equal(firstCount, cancelled.completed);
  assert.equal(await renderer.evaluate('[...document.querySelectorAll("[data-testid=history-candidate-select]")].every(item=>item.disabled?!item.checked:item.checked)'), true);
  historyObservations.push({ name: "import-cancel", ...probe });
  await capture("bulk-import-partial");

  await click("[data-testid=history-import]");
  await until('Boolean(document.querySelector(".mingshen-dialog[role=alertdialog]"))');
  await resetHistoryProbe();
  await clickText(".mingshen-dialog__actions button", "导入");
  await until('Boolean(document.querySelector("[data-testid=history-result]"))&&document.querySelector(".history-import")?.getAttribute("aria-busy")==="false"', 180_000);
  probe = await renderer.evaluate('(({events,snapshots})=>({events,snapshots}))(globalThis.__historyProbe)');
  const complete = probe.events.findLast((event) => event.phase === "import" && event.stage === "complete");
  assert.ok(complete);
  assert.equal(complete.total, 100 - firstCount);
  assert.equal(complete.completed, complete.total);
  assert.equal(complete.sessions, complete.total);
  assert.equal((await renderer.evaluate(`window.mingshen.listSessionPage({workspacePath:${quote(bulk.workdir)},limit:1})`)).total, 100);
  historyObservations.push({ name: "import-resume", ...probe });

  const database = new DatabaseSync(join(profile, "mingshen.db"), { readOnly: true });
  let bytes = 0;
  try {
    const rows = database.prepare("SELECT s.title,m.seq,m.role,m.parts_json FROM sessions s JOIN messages m ON m.session_id=s.id WHERE s.workspace_path=? ORDER BY s.title,m.seq");
    for (const row of rows.iterate(bulk.workdir)) {
      const key = `${row.title}:${row.seq}`;
      const expected = bulk.expected.get(key);
      assert.ok(expected, `Unexpected or duplicated persisted message: ${key}`);
      const parts = JSON.parse(row.parts_json);
      assert.equal(parts.length, 1);
      assert.equal(parts[0].type, "text");
      assert.equal(row.role, expected.role);
      const value = parts[0].text;
      assert.equal(Buffer.byteLength(value), expected.bytes);
      assert.equal(createHash("sha256").update(value).digest("hex"), expected.sha256);
      bytes += Buffer.byteLength(value);
      bulk.expected.delete(key);
    }
  } finally { database.close(); }
  assert.equal(bulk.expected.size, 0);
  assert.equal(bytes, bulk.messageBytes);
  assert.ok(bytes > 32 * 1024 * 1024);
  assert.deepEqual(await fingerprints([bulk.root]), bulk.before, "Scanning and importing must not change source files");

  await resetHistoryProbe();
  await scanUi();
  await select("[data-testid=history-source-filter]", "workbuddy");
  await fill("[data-testid=history-search]", "V138 WorkBuddy content");
  assert.equal(await renderer.evaluate('[...document.querySelectorAll("[data-testid=history-candidate-select]")].every(item=>item.disabled&&!item.checked)'), true);
  await click("[data-testid=history-include-review]");
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=history-select-all]").disabled'), true);
  await click("[data-testid=history-path-clear-workbuddy]");
  await scanUi();
  record("Real UI and IPC scan/import progress, cancellation and retry preserve partial commits; 100 conversations and more than 32 MiB of visible messages persist byte-for-byte without changing their sources.");
}

async function stop() {
  if (!child) return;
  const current = child;
  const ended = current.exitCode !== null || current.signalCode !== null ? Promise.resolve() : new Promise((done) => current.once("exit", done));
  await Promise.race([main?.evaluate(`(()=>{const electron=process.getBuiltinModule('module').createRequire(${electronRequireBase})('electron');
    if(globalThis.__historyOriginalDialog)electron.dialog.showOpenDialog=globalThis.__historyOriginalDialog;
    if(globalThis.__historyOriginalFetch)globalThis.fetch=globalThis.__historyOriginalFetch;return true})()`).catch(() => undefined), sleep(2_000)]);
  await Promise.race([renderer?.evaluate('setTimeout(()=>void window.mingshen.desktopAction("quit"),50);true').catch(() => undefined), sleep(2_000)]);
  await Promise.race([ended, sleep(8_000)]);
  renderer?.close(); main?.close();
  if (current.exitCode === null && current.signalCode === null) { current.kill(); await Promise.race([ended, sleep(5_000)]); }
  assert.ok(current.exitCode !== null || current.signalCode !== null, "Owned Electron did not exit");
  child = null;
}

async function result(success, error) {
  await mkdir(evidence, { recursive: true });
  const path = join(evidence, success ? "result.json" : "failure.json");
  const content = JSON.stringify({ success, passes, screenshots, measurements, historyObservations, providerRequests, exceptions, fixtureErrors,
    failure: error ? String(error.stack || error).replaceAll(secret, "[redacted]") : null,
    boundaries: ["Temporary synthetic profiles and histories only; no real user data or credentials.",
      "File and directory pickers return owned fixtures; scanning, preview, import and model traffic use production IPC and code.",
      ...(packagedExecutable ? ["A SQLite database larger than 128 MiB is exercised only in the non-packaged full run; active WAL fixtures also run against the packaged application."] : []),
      "The loopback provider is synthetic; this does not validate every vendor version, OS DPI, accessibility workflow or paid model.",
      ...(packagedExecutable ? [packagedVerified
        ? `Actual packaged executable: ${packagedBinding.executable}; isolated user data: ${packagedBinding.userData}; installer not run.`
        : `Requested packaged executable: ${packagedExecutable}; intended isolated user data: ${profile}; binding not verified; installer not run.`] : [])] }, null, 2);
  assert.ok(!content.includes(secret), "Result must not leak synthetic credentials");
  await writeFile(path, content);
  return path;
}

try {
  await Promise.all([home, profile, workspace, evidence].map((path) => mkdir(path, { recursive: true })));
  await writeFile(join(workspace, "README.md"), "# V138 isolated synthetic workspace\n");
  await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  origin = `http://127.0.0.1:${server.address().port}`;
  const fixtures = await createFixtures();
  const sourceRoots = [fixtures.workbuddy, fixtures.zcode, fixtures.codex, fixtures.claude, fixtures.commandcode, fixtures.deepseek_harness, fixtures.opencode, fixtures.qoder];
  const before = await fingerprints(sourceRoots);
  await launch();

  if (process.argv.includes("--visual-only")) {
    const models = await createTextProviders();
    await renderer.evaluate(`(async()=>{const session=await window.mingshen.createSession({title:'History visual fixture',providerId:${quote(models.first.providerId)},modelId:${quote(models.first.modelId)},workspacePath:${quote(workspace)},reasoningLevel:null,permissionMode:'request_approval',executionMode:'host'});
      await window.mingshen.setProjectMemoryEnabled(session.id,false);await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),defaultLayout:'chat'});return true})()`);
    await reload();
    await renderer.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await openSettings();
    await scanUi();
    assert.equal(await renderer.evaluate('document.querySelectorAll("[data-testid^=history-status-]").length'), 8);
    await measureVisible("visual-simple-zh-1440-panel", "[data-testid=history-import-panel]");
    await measureVisible("visual-simple-zh-1440-results", "[data-testid=history-candidates]");
    await present("orbit", "en", "night", 680, 680);
    await scanUi();
    assert.equal(await renderer.evaluate('document.querySelectorAll("[data-testid^=history-status-]").length'), 8);
    await measureVisible("visual-orbit-en-night-680-panel", "[data-testid=history-import-panel]");
    await measureVisible("visual-orbit-en-night-680-results", "[data-testid=history-candidates]");
    assert.deepEqual(await fingerprints(sourceRoots), before);
    record("The visible history import panel and populated results have no control overlap or page-wide horizontal overflow in 1440px simple Chinese and 680px Orbit English night layouts.");
  } else {
  const scan = async () => renderer.evaluate(`window.mingshen.scanLocalHistory({sources:${quote(sources)}})`);
  const scanWithoutModel = await scan();
  assert.equal(scanWithoutModel.defaultModel, null);
  for (const source of sources) assert.equal(scanWithoutModel.sources.find((item) => item.source === source)?.status, "found", `${source}: fixture not detected`);
  assert.ok(scanWithoutModel.candidates.length >= 61);
  const ambiguousCodex = scanWithoutModel.candidates.filter((item) => item.excerpt.startsWith("V138_CODEX_AMBIGUOUS_"));
  assert.deepEqual(ambiguousCodex.map((item) => item.excerpt).sort(), ["V138_CODEX_AMBIGUOUS_FIRST", "V138_CODEX_AMBIGUOUS_SECOND"]);
  assert.equal(new Set(ambiguousCodex.map((item) => item.id)).size, 2);
  assert.ok(ambiguousCodex.every((item) => item.source === "codex" && item.requiresReview && item.warnings.some((warning) => warning.includes("作为独立候选保留"))));
  assert.ok(!JSON.stringify(scanWithoutModel.candidates).includes("V138_QODER_AMBIGUOUS"));
  assert.ok(!JSON.stringify(scanWithoutModel.candidates).includes("V138_QODER_MUST_BE_SKIPPED"));
  assert.ok(scanWithoutModel.sources.find((item) => item.source === "codex")?.warnings.join(" ").includes("作为独立候选保留"));
  assert.ok(scanWithoutModel.sources.find((item) => item.source === "qoder")?.warnings.join(" ").includes("包含不同会话标识"));
  assert.ok(scanWithoutModel.sources.find((item) => item.source === "qoder")?.warnings.join(" ").includes("元信息无法安全读取"));
  assert.ok(scanWithoutModel.candidates.some((item) => item.title === "V138_QODER_BEFORE_DAMAGED_METADATA"));
  assert.ok(scanWithoutModel.candidates.some((item) => item.title === qoderTitle));
  assert.equal(scanWithoutModel.candidates.find((candidate) => candidate.title === deepseekMultiTitle)?.messageCount, 2, "DeepSeek multi-frame Zstd must include both frames");
  assert.ok(scanWithoutModel.candidates.every((item) => item.messageCount > 0 && !Object.hasOwn(item, "messages")));
  assert.ok(!JSON.stringify(scanWithoutModel).includes(wbPrivate));
  assert.ok(!JSON.stringify(scanWithoutModel).includes("USER_END_NOT_IN_PREVIEW"));
  const noModel = await renderer.evaluate(`window.mingshen.importLocalHistory({scanId:${quote(scanWithoutModel.scanId)},candidateIds:[${quote(scanWithoutModel.candidates[0].id)}]}).then(()=>null,e=>String(e.message))`);
  assert.match(noModel, /文本供应商或模型.*不可用/);
  const selectedCodex = await renderer.evaluate(`window.mingshen.scanLocalHistory({sources:['codex'],customPaths:[{source:'codex',path:${quote(fixtures.codexAmbiguous)}}]})`);
  assert.equal(selectedCodex.candidates.length, 1);
  assert.ok(selectedCodex.candidates[0].warnings.join(" ").includes("可能是已撤回或过期的旧稿"));
  const selectedQoder = await renderer.evaluate(`window.mingshen.scanLocalHistory({sources:['qoder'],customPaths:[{source:'qoder',path:${quote(fixtures.qoderMixed)}}]})`);
  assert.equal(selectedQoder.sources[0].status, "unsupported");
  assert.equal(selectedQoder.candidates.length, 0);
  assert.ok(selectedQoder.sources[0].warnings.join(" ").includes("包含不同会话标识"));
  const bulkCodex = join(temporary, "codex-large-synthetic");
  await mkdir(bulkCodex);
  await Promise.all(Array.from({ length: 501 }, (_, index) => {
    const id = `v138-bulk-${String(index).padStart(3, "0")}`;
    return writeFile(join(bulkCodex, `rollout-${id}.jsonl`), lines([
      { type: "session_meta", payload: { id, cwd: workspace, timestamp: t0 } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: `V138 bulk ${id}` }] } },
    ]));
  }));
  const bulkScan = await renderer.evaluate(`window.mingshen.scanLocalHistory({sources:['codex','qoder'],customPaths:[{source:'codex',path:${quote(bulkCodex)}},{source:'qoder',path:${quote(dirname(fixtures.qoderFile))}}]})`);
  assert.equal(bulkScan.sources.find((item) => item.source === "codex")?.status, "found");
  assert.equal(bulkScan.sources.find((item) => item.source === "codex")?.count, 501);
  assert.equal(bulkScan.candidates.filter((item) => item.source === "codex").length, 501);
  assert.equal(bulkScan.sources.find((item) => item.source === "qoder")?.status, "found");
  assert.equal(bulkScan.sources.find((item) => item.source === "qoder")?.count, 2);
  assert.ok(bulkScan.sources.find((item) => item.source === "qoder")?.warnings.join(" ").includes("元信息无法安全读取"));
  record("All 501 Codex histories remain available while a damaged Qoder metadata file does not hide its other conversations.");
  await scanLargeAndActiveFixtures(fixtures);
  await configureModels();
  const imageOnly = await scan();
  assert.equal(imageOnly.defaultModel, null);
  const models = await createTextProviders();
  const withTwoModels = await scan();
  assert.equal(withTwoModels.defaultModel?.modelId, models.first.modelId);
  const stale = await renderer.evaluate(`window.mingshen.importLocalHistory({scanId:${quote(imageOnly.scanId)},candidateIds:[${quote(imageOnly.candidates[0].id)}]}).then(()=>null,e=>String(e.message))`);
  assert.match(stale, /过期|失效/);
  await renderer.evaluate(`window.mingshen.removeProvider(${quote(models.first.providerId)})`);
  const changedModel = await renderer.evaluate(`window.mingshen.importLocalHistory({scanId:${quote(withTwoModels.scanId)},candidateIds:[${quote(withTwoModels.candidates[0].id)}]}).then(()=>null,e=>String(e.message))`);
  assert.match(changedModel, /模型|扫描/);
  const stable = await scan();
  assert.equal(stable.defaultModel?.modelId, models.second.modelId);
  modelInfo = models.second;
  assert.deepEqual(await fingerprints(sourceRoots), before);
  record("Eight history sources scan without full transcripts; conflicting Codex histories remain separate review candidates, mixed Qoder IDs are skipped, and unavailable or changed default models block import.");
  await verifySingleLargeCodexHistory();

  await renderer.evaluate(`(async()=>{const session=await window.mingshen.createSession({title:'History seed',providerId:${quote(modelInfo.providerId)},modelId:${quote(modelInfo.modelId)},workspacePath:${quote(workspace)},reasoningLevel:null,permissionMode:'request_approval',executionMode:'host'});
    await window.mingshen.setProjectMemoryEnabled(session.id,false);await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),defaultLayout:'chat'});return true})()`);
  await reload();
  await renderer.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await openSettings();
  await chooseFixture("workbuddy", "directory", fixtures.workbuddy);
  await click("[data-testid=history-path-clear-workbuddy]");
  await chooseFixture("codex", "file", fixtures.codexFile);
  await click("[data-testid=history-path-clear-codex]");
  await scanUi();
  for (const source of sources) assert.equal(await renderer.evaluate(`Boolean(document.querySelector(${quote(`[data-testid=history-status-${source}]`)}))`), true);
  assert.equal(await renderer.evaluate('document.querySelectorAll("[data-testid=history-candidate]").length'), 50);
  await measure("simple-zh-results-1440");
  await measureVisible("eight-sources-simple-zh-1440-panel", "[data-testid=history-import-panel]");
  await measureVisible("eight-sources-simple-zh-1440-results", "[data-testid=history-candidates]");
  await verifyReviewSelection();
  await verifyBulkProgressAndCancellation();
  await click("[data-testid=history-page-next]");
  assert.ok(await renderer.evaluate('document.querySelectorAll("[data-testid=history-candidate]").length') > 0);
  await click("[data-testid=history-page-previous]");
  await select("[data-testid=history-source-filter]", "workbuddy");
  assert.equal(await renderer.evaluate('document.querySelectorAll("[data-testid=history-candidate]").length'), 1);
  await select("[data-testid=history-source-filter]", "");
  const projectOptions = await renderer.evaluate('[...document.querySelector("[data-testid=history-project-filter]").options].map(item=>item.value)');
  const workspaceKey = workspace.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  assert.deepEqual(projectOptions.filter((item) => item === workspaceKey), [workspaceKey]);
  await select("[data-testid=history-project-filter]", workspaceKey);
  assert.equal(await renderer.evaluate('document.querySelectorAll("[data-testid=history-candidate]").length'), 50);
  await fill("[data-testid=history-search]", wbTitle);
  await select("[data-testid=history-source-filter]", "codex");
  await click("[data-testid=history-rescan-workbuddy]");
  await until('Boolean(document.querySelector("[data-testid=history-rescan-scope]"))&&document.querySelector(".history-import")?.getAttribute("aria-busy")==="false"', 70_000);
  assert.deepEqual(await renderer.evaluate('[...document.querySelectorAll("[data-testid^=history-status-]")].map(element=>element.dataset.testid)'), ["history-status-workbuddy"]);
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=history-search]").value'), wbTitle);
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=history-source-filter]").value'), "codex");
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=history-project-filter]").value'), workspaceKey);
  assert.equal(await renderer.evaluate('document.querySelectorAll("[data-testid=history-candidate]").length'), 0);
  assert.match(await renderer.evaluate('document.querySelector("[data-testid=history-rescan-scope]").textContent'), /仅显示.*Workbuddy.*此前的筛选条件仍然生效/);
  await measureVisible("workbuddy-only-rescan-filters-1440", "[data-testid=history-rescan-scope]");
  await scanUi();
  await until('!document.querySelector("[data-testid=history-rescan-scope]")&&document.querySelectorAll("[data-testid^=history-status-]").length===8', 70_000);
  record("A single-source UI rescan preserves the search, conflicting source and project filters, clearly labels its scope, and a full rescan restores all source statuses.");
  await select("[data-testid=history-project-filter]", "");
  if (!await renderer.evaluate('document.querySelector("[data-testid=history-select-all]").checked')) await click("[data-testid=history-select-all]");
  await click("[data-testid=history-select-all]");
  await fill("[data-testid=history-search]", wbTitle);
  assert.equal(await renderer.evaluate('document.querySelectorAll("[data-testid=history-candidate]").length'), 1);
  await click("[data-testid=history-candidate-select]");
  const sessionCountBefore = (await renderer.evaluate("window.mingshen.bootstrap()")).sessions.length;
  await click("[data-testid=history-import]");
  await until('Boolean(document.querySelector(".mingshen-dialog[role=alertdialog]"))');
  assert.ok(await renderer.evaluate('document.querySelector(".mingshen-dialog").innerText.includes("纯文本工具记录")'));
  await clickText(".mingshen-dialog__actions button", "取消");
  assert.equal((await renderer.evaluate("window.mingshen.bootstrap()")).sessions.length, sessionCountBefore);
  await click("[data-testid=history-import]");
  await clickText(".mingshen-dialog__actions button", "导入");
  await until('Boolean(document.querySelector("[data-testid=history-result]"))', 70_000);
  assert.match(await renderer.evaluate('document.querySelector("[data-testid=history-result]").textContent'), /已导入\s*1\s*个会话/);
  const workSession = (await renderer.evaluate("window.mingshen.bootstrap()")).sessions.find((item) => item.title === wbTitle);
  assert.ok(workSession);
  record("Real native folder/file pickers, search, source/project filters and 50-row pagination work; cancel leaves sessions unchanged and explicit confirmation imports one selected conversation.");

  let snapshot = await scan();
  const workCandidate = snapshot.candidates.find((candidate) => candidate.title === wbTitle);
  assert.equal(workCandidate.alreadyImported, true);
  const duplicate = await renderer.evaluate(`window.mingshen.importLocalHistory({scanId:${quote(snapshot.scanId)},candidateIds:[${quote(workCandidate.id)}]})`);
  assert.equal(duplicate.imported, 0);
  assert.equal(duplicate.skipped, 1);
  snapshot = await scan();
  const selected = [zTitle, codexTitle, claudeTitle, commandTitle, deepseekTitle, deepseekMultiTitle, openCodeTitle, qoderTitle].map((title) => {
    const item = snapshot.candidates.find((candidate) => candidate.title === title);
    assert.ok(item, `Missing ${title}`);
    return item;
  });
  const imported = await renderer.evaluate(`window.mingshen.importLocalHistory({scanId:${quote(snapshot.scanId)},candidateIds:${quote(selected.map((item) => item.id))}})`);
  assert.equal(imported.imported, 8);
  assert.equal(imported.defaultModel.modelId, modelInfo.modelId);
  const allImported = [workSession.id, ...imported.sessionIds];
  for (const id of allImported) {
    const data = await renderer.evaluate(`(async()=>({session:await window.mingshen.getSession(${quote(id)}),messages:await window.mingshen.getSessionMessages(${quote(id)}),run:await window.mingshen.getSessionRunState(${quote(id)}),todos:await window.mingshen.listSessionTodos(${quote(id)}),workbench:await window.mingshen.getWorkbench(${quote(id)}),approvals:await window.mingshen.getApprovalState()}))()`);
    assert.equal(data.session.status, "idle");
    assert.equal(data.session.permissionMode, "request_approval");
    assert.equal(data.session.workspacePath, workspace, `${data.session.title}: existing workspace spelling must be retained`);
    assert.equal(data.session.modelId, modelInfo.modelId);
    assert.equal(data.session.createdAt, t0);
    assert.equal(data.run, null);
    assert.deepEqual(data.todos, []);
    assert.deepEqual(data.workbench.plan.steps, []);
    assert.deepEqual(data.workbench.plan.activeClaims ?? [], []);
    assert.equal(data.workbench.checkpoint, null);
    assert.equal(data.approvals.requests.some((item) => item.sessionId === id), false);
    assert.ok(data.messages.length > 0 && data.messages.every((message) => ["user", "assistant"].includes(message.role) && message.parts.every((part) => part.type === "text")));
    const text = JSON.stringify(data.messages);
    if (data.session.title === wbTitle) {
      assert.equal(data.session.agentMode, "work");
      assert.ok(text.includes("V138_TOOL_ARGUMENTS") && text.includes("历史工具记录"));
    } else assert.equal(data.session.agentMode, "code");
    if (data.session.title === zTitle) assert.equal(data.session.archived, true);
    if (data.session.title === claudeTitle) assert.ok(text.includes("V138_CLAUDE_SELECTED_BRANCH") && !text.includes("V138_CLAUDE_OTHER_BRANCH"));
    if (data.session.title === deepseekMultiTitle) assert.ok(text.includes("V138_DEEPSEEK_SECOND_ZSTD_FRAME"));
    if ([commandTitle, deepseekTitle, openCodeTitle, qoderTitle].includes(data.session.title)) assert.ok(text.includes("历史工具记录"), `${data.session.title}: missing static tool record`);
  }
  const grouped = await renderer.evaluate(`(async()=>({groups:await window.mingshen.listSessionGroups(),page:await window.mingshen.listSessionPage({workspacePath:${quote(workspace)},limit:100}),archived:await window.mingshen.listSessionPage({workspacePath:${quote(workspace)},limit:100,archived:true})}))()`);
  assert.equal(grouped.groups.filter((group) => group.path === workspace).length, 1);
  assert.equal(grouped.page.total + grouped.archived.total, allImported.length + 1);
  assert.equal(new Set(allImported).size, 9);
  assert.deepEqual(await fingerprints(sourceRoots), before);
  record("Eight sources, including a concatenated two-frame DeepSeek Zstd transcript, import independent conversations into the existing workspace despite case and slash variants; metadata and static tool history remain intact.");

  await appendFile(fixtures.wb, lines([{ type: "message", id: "wb-update", role: "user", sessionId: "wb-session", timestamp: Date.parse(t2) + 1000, content: [{ type: "input_text", text: "V138_SOURCE_UPDATE" }] }]));
  const updatedFingerprint = await fingerprints(sourceRoots);
  snapshot = await scan();
  let updated = snapshot.candidates.find((candidate) => candidate.title === wbTitle);
  assert.equal(updated.alreadyImported, false);
  const changed = await renderer.evaluate(`window.mingshen.importLocalHistory({scanId:${quote(snapshot.scanId)},candidateIds:[${quote(updated.id)}]})`);
  assert.equal(changed.imported, 1);
  assert.notEqual(changed.sessionIds[0], workSession.id);
  await renderer.evaluate(`window.mingshen.removeSession(${quote(changed.sessionIds[0])})`);
  snapshot = await scan();
  updated = snapshot.candidates.find((candidate) => candidate.title === wbTitle);
  assert.equal(updated.alreadyImported, false);
  const reimport = await renderer.evaluate(`window.mingshen.importLocalHistory({scanId:${quote(snapshot.scanId)},candidateIds:[${quote(updated.id)}]})`);
  assert.equal(reimport.imported, 1);
  assert.notEqual(reimport.sessionIds[0], changed.sessionIds[0]);
  assert.deepEqual(await fingerprints(sourceRoots), updatedFingerprint);
  record("A source update creates a separate imported copy; deleting that copy permits importing the same snapshot again, without changing any source file.");

  const continuations = [["workbuddy", workSession.id], ...[["commandcode", commandTitle], ["deepseek_harness", deepseekTitle], ["opencode", openCodeTitle], ["qoder", qoderTitle]].map(([source, title]) => [source, imported.sessionIds[selected.findIndex((candidate) => candidate.title === title)]])];
  for (const [source, sessionId] of continuations) {
    assert.ok(sessionId, `${source}: imported session missing`);
    await renderer.evaluate(`window.mingshen.setProjectMemoryEnabled(${quote(sessionId)},false)`);
    await renderer.evaluate(`window.mingshen.sendChat({sessionId:${quote(sessionId)},text:${quote(`V138_CONTINUE_REQUEST ${source}`)}})`);
    await until(`(async()=>{const session=await window.mingshen.getSession(${quote(sessionId)});const messages=await window.mingshen.getSessionMessages(${quote(sessionId)});return session?.status==='idle'&&JSON.stringify(messages).includes('V138 history fixture response.')})()`, 70_000);
    assert.equal(await renderer.evaluate(`window.mingshen.getSession(${quote(sessionId)}).then(x=>x.permissionMode)`), "request_approval");
  }
  assert.deepEqual(providerRequests.map((request) => request.source), continuations.map(([source]) => source));
  await assert.rejects(lstat(sentinel), { code: "ENOENT" });
  record("Continuing WorkBuddy and all four newly supported conversations sends visible history and static tool text to the loopback model; historical tools do not run and approval permissions remain in force.");

  for (const [style, locale, theme, width, height] of [
    ["simple", "zh-CN", "day", 1040, 680], ["simple", "en", "night", 1040, 680],
    ["simple", "zh-CN", "night", 680, 680], ["simple", "en", "day", 680, 680],
    ["orbit", "zh-CN", "night", 1040, 680], ["orbit", "en", "day", 1040, 680],
    ["orbit", "zh-CN", "day", 680, 680], ["orbit", "en", "night", 680, 680],
  ]) {
    await present(style, locale, theme, width, height);
    await measure(`${style}-${locale}-${theme}-${width}`);
    if (style === "orbit" && locale === "en" && width === 680) {
      await scanUi();
      assert.equal(await renderer.evaluate('document.querySelectorAll("[data-testid^=history-status-]").length'), 8);
      await measureVisible("eight-sources-orbit-en-night-680-panel", "[data-testid=history-import-panel]");
      await measureVisible("eight-sources-orbit-en-night-680-results", "[data-testid=history-candidates]");
    }
  }
  assert.deepEqual(exceptions, []);
  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(await main.evaluate("globalThis.__historyBlockedNetwork"), []);
  record("The import panel was measured in both interface styles, Chinese and English, day/night and 1040/680 widths; no unhandled exceptions, local-provider errors or blocked external requests occurred.");
  }
  assert.deepEqual(exceptions, []);
  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(await main.evaluate("globalThis.__historyBlockedNetwork"), []);
  await stop();
  const db = new DatabaseSync(join(profile, "mingshen.db"), { readOnly: true });
  try {
    assert.equal(db.prepare("pragma integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
  } finally { db.close(); }
  record("Owned Electron exits and its isolated SQLite database passes integrity and foreign-key checks.");
  console.log(`Evidence: ${await result(true)}`);
} catch (error) {
  if (renderer) await capture("failure").catch(() => undefined);
  console.error(`Evidence: ${await result(false, error).catch(() => "unable to write failure evidence")}`);
  console.error(error);
  process.exitCode = 1;
} finally {
  await stop();
  server.closeAllConnections();
  if (server.listening) await new Promise((done) => server.close(done));
  const normalized = resolve(temporary);
  assert.ok(normalized.startsWith(resolve(tmpdir()) + sep) && basename(normalized).startsWith("mingshen-v138-history-"), "Unsafe temporary cleanup path");
  let cleanup = { status: "removed" };
  try {
    await rm(normalized, { recursive: true, force: true, maxRetries: 0 });
  } catch (error) {
    if (!["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes(error.code)) throw error;
    cleanup = { status: "retained", code: error.code, directory: normalized };
    console.warn(`Owned temporary directory retained after cleanup ${error.code}: ${normalized}`);
  }
  await mkdir(evidence, { recursive: true });
  await writeFile(join(evidence, "cleanup.json"), JSON.stringify(cleanup, null, 2));
}
