import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, open, readdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createPortServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { experimentalExecutable } from "./experimental-executable.mjs";

const packagedInput = process.env.MSH_SMOKE_PACKAGED_EXE;
assert.ok(!packagedInput || isAbsolute(packagedInput), "Packaged executable must be absolute");
const packagedExecutable = packagedInput ? resolve(packagedInput) : null;
const requireBase = packagedExecutable
  ? "process.getBuiltinModule('path').join(process.resourcesPath,'app.asar','out','main','index.js')"
  : "process.cwd()+'/package.json'";
const temporary = await mkdtemp(join(tmpdir(), "mingshen-v138-context-restart-"));
const home = join(temporary, "home");
const profile = join(temporary, "profile");
const workspace = join(temporary, "workspace");
const sourceFile = join(temporary, "rollout-context-fixture.jsonl");
const databasePath = join(profile, "mingshen.db");
const evidence = resolve(".impeccable/review", `v138-context-restart-${Date.now()}`);
const secret = `synthetic-${randomUUID()}`;
const instruction = "SYNTHETIC_CONTEXT_RESTART_CONTINUE";
const answer = "SYNTHETIC_CONTEXT_RESTART_ANSWER";
const messageCount = 320;
const workspaceFileCount = 2048;
const usage = { prompt_tokens: 62000, completion_tokens: 100, total_tokens: 62100 };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const quote = JSON.stringify;
const requests = [];
const heartbeat = [];
const exceptions = [];
const failures = [];
const passes = [];
const observations = {};
let stage = "setup";
let child;
let childExit;
let main;
let renderer;
let rendererOwned = false;
let origin;
let sessionId;
let sourceBytes = 0;
let sourceDigest;
let originalDigest;
let launches = 0;
let naturalExits = 0;
let packagedVerified = false;
let startupGuardVerified = false;
let chromiumGuardVerified = false;
let heldFinal = false;
let releaseFinal;
let firstRequestCaptured;
const finalGate = new Promise((done) => { releaseFinal = done; });

function record(text) {
  passes.push(text);
  console.log(`PASS ${passes.length}: ${text}`);
}

async function bounded(promise, ms) {
  let timer;
  try { return await Promise.race([promise, new Promise((done) => { timer = setTimeout(() => done(null), ms); })]); }
  finally { clearTimeout(timer); }
}

const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      assert.ok(bytes < 8 * 1024 * 1024, "Fixture model input exceeded 8 MiB");
      chunks.push(Buffer.from(chunk));
    }
    assert.equal(request.method, "POST");
    assert.equal(new URL(request.url ?? "/", "http://127.0.0.1").pathname, "/v1/chat/completions");
    assert.equal(request.headers.authorization, `Bearer ${secret}`);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    assert.equal(body.model, "context-restart-synthetic");
    const wire = JSON.stringify(body.messages);
    const summary = /History fragment \d+:|Temporarily summarize the preceding completed conversation prefix|Summary hard limit:/.test(wire);
    if (!summary) assert.ok(wire.includes(instruction), "Final request omitted the instruction");
    const receivedAt = Date.now();
    firstRequestCaptured ??= (async () => {
      observations.snapshotCreateCallsBeforeFirstRequest = await main.evaluate("globalThis.__contextSmokeSnapshotCreateCalls");
      observations.snapshotsBeforeFirstRequest = await snapshotEntries();
    })();
    await firstRequestCaptured;
    requests.push({ summary, bytes, at: receivedAt });
    if (!summary) {
      heldFinal = true;
      await finalGate;
      if (response.destroyed) return;
    }
    const text = summary ? "Synthetic summary of the imported work. Preserve the current request." : answer;
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ id: "synthetic", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ id: "synthetic", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], ...(summary ? {} : { usage }) })}\n\n`);
    response.end("data: [DONE]\n\n");
  } catch (error) {
    failures.push({ phase: "fixture", kind: error?.name ?? "Error" });
    if (!response.headersSent) response.writeHead(500, { "Content-Type": "text/plain" });
    response.end("Synthetic fixture rejected the request.");
  }
});

async function createSource() {
  const handle = await open(sourceFile, "wx");
  const hash = createHash("sha256");
  const write = async (value) => {
    const line = `${JSON.stringify(value)}\n`;
    hash.update(line);
    await handle.writeFile(line);
  };
  const timestamp = "2026-01-01T00:00:00.000Z";
  try {
    await write({ timestamp, type: "session_meta", payload: { id: "context-restart-import", cwd: workspace, timestamp } });
    const padding = "Synthetic project notes for a long imported conversation. ".repeat(560);
    for (let index = 0; index < messageCount; index++) {
      const role = index % 2 ? "assistant" : "user";
      await write({ timestamp, type: "response_item", payload: { type: "message", role,
        content: [{ type: role === "user" ? "input_text" : "output_text", text: `SYNTHETIC_HISTORY_${index} ${padding}` }] } });
    }
  } finally { await handle.close(); }
  sourceBytes = (await stat(sourceFile)).size;
  sourceDigest = hash.digest("hex");
  assert.ok(sourceBytes > 2 * 1024 * 1024 && sourceBytes < 32 * 1024 * 1024);
}

async function createReadOnlyWorkspace() {
  const folders = Array.from({ length: 32 }, (_, index) => join(workspace, `module-${index}`));
  await Promise.all(folders.map((folder) => mkdir(folder, { recursive: true })));
  for (const folder of folders) {
    await Promise.all(Array.from({ length: workspaceFileCount / folders.length }, async (_, index) => {
      const file = join(folder, `fixture-${index}.txt`);
      await writeFile(file, `Synthetic read-only project content ${index}\n`);
      await chmod(file, 0o444);
    }));
  }
  assert.equal((await stat(join(folders[0], "fixture-0.txt"))).mode & 0o222, 0);
}

async function snapshotEntries() {
  try { return (await readdir(join(profile, "snapshots"))).length; }
  catch (error) { if (error?.code === "ENOENT") return 0; throw error; }
}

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
  const listeners = new Map();
  const scripts = [];
  let sequence = 0;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Debugger.scriptParsed") scripts.push(message.params);
    if (message.method === "Runtime.exceptionThrown") exceptions.push({ kind, type: "runtime-exception" });
    if (message.method === "Inspector.targetCrashed") exceptions.push({ kind, type: "target-crashed" });
    for (const listener of listeners.get(message.method) ?? []) listener(message.params);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new Error(`Inspector ${waiter.method} failed (${message.error.code}): ${message.error.message}`));
    else waiter.resolve(message.result);
  });
  const send = (method, params = {}, timeout = 30_000) => new Promise((resolvePromise, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${kind} inspector ${method} timed out`)); }, timeout);
    pending.set(id, { resolve: resolvePromise, reject, timer, method });
    socket.send(quote({ id, method, params }));
  });
  return {
    send,
    scripts,
    on(method, callback) {
      const callbacks = listeners.get(method) ?? [];
      callbacks.push(callback);
      listeners.set(method, callbacks);
    },
    async evaluate(expression, timeout = 30_000) {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeout);
      if (result.exceptionDetails) throw new Error("Inspected application evaluation failed");
      return result.result.value;
    },
    close() {
      for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error("Inspector closed")); }
      pending.clear();
      socket.close();
    },
  };
}

async function monitorSnapshotCreation() {
  const parsed = main.scripts.filter((script) => /[/\\]out[/\\]main[/\\]index\.js$/.test(script.url));
  const bundle = [...new Map(parsed.map((script) => [script.scriptId, script])).values()];
  const expectedHash = await main.evaluate(`(()=>{const fs=process.getBuiltinModule('fs'),path=process.getBuiltinModule('path');
    const file=${packagedExecutable ? "path.join(process.resourcesPath,'app.asar','out','main','index.js')" : "path.join(process.cwd(),'out','main','index.js')"};
    return process.getBuiltinModule('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex')})()`);
  const candidates = [];
  for (const script of bundle) {
    const { scriptSource } = await main.send("Debugger.getScriptSource", { scriptId: script.scriptId });
    candidates.push({ script, scriptSource, hash: createHash("sha256").update(scriptSource).digest("hex") });
  }
  const matching = candidates.filter((candidate) => candidate.hash === expectedHash);
  observations.snapshotMonitorScripts = { events: parsed.length, distinctIds: bundle.length,
    expectedHash, candidateHashes: candidates.map((candidate) => candidate.hash), matchingIds: matching.length };
  assert.ok(matching.length > 0, "No inspected main script matched the running bundle hash");
  await main.evaluate("globalThis.__contextSmokeSnapshotCreateCalls=0;true");
  const matchingIds = new Set(matching.map(({ script }) => script.scriptId));
  const urls = [...new Set(matching.map(({ script }) => script.url))];
  const { scriptSource } = matching[0];
  const breakpoints = [];
  observations.snapshotMonitorScripts.breakpoints = breakpoints;
  for (const url of urls) {
    const classStart = scriptSource.indexOf("var SnapshotService = class {");
    assert.ok(classStart >= 0, "SnapshotService was not found in the running application bundle");
    const createStart = scriptSource.indexOf("\n\tasync create(input) {", classStart);
    const nextMethod = scriptSource.indexOf("\n\tasync createFileCheckpoint(", classStart);
    assert.ok(createStart > classStart && nextMethod > createStart, "Could not locate the snapshot creation method");
    const sendStart = scriptSource.indexOf("\n\tasync send(input, parentSignal, resumePlan = false,");
    assert.ok(sendStart >= 0, "Could not locate the main chat send method");
    const attach = async (name, start, condition) => {
      const lineNumber = scriptSource.slice(0, scriptSource.indexOf("\n", start + 1) + 1).split("\n").length - 1;
      const result = await main.send("Debugger.setBreakpointByUrl", {
        url, lineNumber, condition,
      });
      breakpoints.push({ name, lineNumber, locations: result.locations });
      assert.ok(result.locations.length > 0, `No live ${name} breakpoint resolved`);
      for (const location of result.locations) {
        assert.ok(matchingIds.has(location.scriptId), `${name} resolved outside the hash-verified scripts`);
        assert.equal(location.lineNumber, lineNumber, `${name} resolved on an unexpected line`);
      }
    };
    await attach("snapshot-create", createStart, "(globalThis.__contextSmokeSnapshotCreateCalls++, false)");
    // Positive control later calls the captured method with an already-aborted signal.
    await attach("chat-send", sendStart, "(globalThis.__contextSmokeSnapshotCreate=SnapshotService.prototype.create, false)");
  }
}

async function verifySnapshotMonitor() {
  assert.equal(observations.snapshotCreateCallsBeforeFirstRequest, 0,
    "A full workspace snapshot was started before the first provider request");
  assert.equal(observations.snapshotsBeforeFirstRequest, 0,
    "The synthetic profile contained workspace snapshots before the first provider request");
  assert.equal(await main.evaluate("typeof globalThis.__contextSmokeSnapshotCreate"), "function",
    "The snapshot monitor did not capture the running application's method");
  const outcome = await main.evaluate(`(async()=>{try{
    await globalThis.__contextSmokeSnapshotCreate.call(null,{signal:AbortSignal.abort()});return 'resolved';
    }catch(error){return error?.name}})()`);
  assert.equal(outcome, "AbortError", "The positive control must abort before touching the filesystem");
  assert.equal(await main.evaluate("globalThis.__contextSmokeSnapshotCreateCalls"), 1,
    "The snapshot monitor failed its positive control");
  assert.equal(await snapshotEntries(), 0);
}

async function until(expression, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await renderer.evaluate(expression)) return;
    await sleep(60);
  }
  throw new Error(`Timed out during ${stage}`);
}

async function click(expression) {
  await until(`Boolean((${expression})?.getClientRects().length&&!(${expression}).disabled)`);
  const point = await renderer.evaluate(`(()=>{const e=${expression};e.scrollIntoView({block:'nearest'});
    const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,h=document.elementFromPoint(x,y);
    return{x,y,reachable:Boolean(h&&(h===e||e.contains(h)))};})()`);
  assert.equal(point.reachable, true, "Control is not pointer-reachable");
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none", buttons: 0 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", buttons: 0, clickCount: 1 });
}

async function acceptPolicies() {
  if (!await renderer.evaluate('Boolean(document.querySelector(".policy-consents"))')) return;
  await renderer.evaluate('Promise.resolve(window.mingshen.readPolicy("terms","zh-CN")).catch(()=>null)');
  await sleep(5200);
  await renderer.evaluate('document.querySelectorAll(".policy-consents input").forEach(e=>e.click());true');
  for (const text of ["同意并继续", "开始使用"]) await click(`[...document.querySelectorAll('.policy-dialog button')].find(e=>e.textContent.trim()===${quote(text)})`);
  await until('!document.querySelector(".policy-dialog")');
  if (await renderer.evaluate('Boolean(document.querySelector("#update-title"))'))
    await click('[...document.querySelectorAll("button")].find(e=>e.textContent.trim()==="稍后再说")');
}

async function launch() {
  startupGuardVerified = false;
  chromiumGuardVerified = false;
  const mainPort = await freePort();
  let rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  const appData = join(home, "AppData", "Roaming");
  const localAppData = join(home, "AppData", "Local");
  const programData = join(temporary, "program-data");
  const childTemp = join(temporary, "child-temp");
  await Promise.all([appData, localAppData, join(programData, "MingshenHarness"), childTemp]
    .map((path) => mkdir(path, { recursive: true })));
  await writeFile(join(programData, "MingshenHarness", "managed-policy.json"), JSON.stringify({
    version: 1, allowedProviders: ["Synthetic context provider"], allowedModels: ["context-restart-synthetic"],
  }));
  const environment = { ...process.env };
  const overrides = { HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData,
    ProgramData: programData, TEMP: childTemp, TMP: childTemp, CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"), WORKBUDDY_CONFIG_DIR: join(home, ".workbuddy"),
    ZCODE_HOME: join(home, ".zcode"), CODEX_PLUS_STATE_DIR: join(home, ".codex-plus"),
    DSH_HOME: join(home, ".dsh"), XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"),
    QODER_CONFIG_DIR: join(home, ".qoder"), MSH_EXPERIMENTAL: "1", MSH_USER_DATA_DIR: profile,
    MSH_DISABLE_AUTO_DEPENDENCIES: "1", MSH_NOTIFICATION_FIXTURE: "1" };
  for (const [name, value] of Object.entries(overrides)) {
    for (const key of Object.keys(environment)) if (key.toUpperCase() === name.toUpperCase()) delete environment[key];
    environment[name] = value;
  }
  for (const key of Object.keys(environment))
    if (["ELECTRON_RUN_AS_NODE", "ZCODE_DATA_BASE_DIR", "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "OPENCODE_DB",
      "QODER_PROJECTS_DIR", "QODERCN_CONFIG_DIR", "NODE_PATH", "NODE_OPTIONS", "ELECTRON_RENDERER_URL",
      "MSH_DEBUG_PORT", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS",
      "SSL_CERT_FILE", "SSL_CERT_DIR"].includes(key.toUpperCase())) delete environment[key];
  const args = [`--inspect-brk=${mainPort}`, ...(packagedExecutable ? [] : ["."]), `--remote-debugging-port=${rendererPort}`,
    "--disable-background-networking", "--proxy-server=http=127.0.0.1:9;https=127.0.0.1:9",
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`];
  child = spawn(packagedExecutable ?? experimentalExecutable(), args,
    { cwd: packagedExecutable ? dirname(packagedExecutable) : resolve("apps/desktop"), env: environment, windowsHide: true, stdio: "ignore" });
  launches++;
  childExit = new Promise((done) => { child.once("error", () => done({ error: true })); child.once("exit", (code, signal) => done({ code, signal })); });
  main = await connect(mainPort, "main");
  await main.send("Runtime.enable");
  const paused = new Promise((done) => main.on("Debugger.paused", done));
  await main.send("Debugger.enable");
  await main.send("Runtime.runIfWaitingForDebugger");
  const entryPause = await bounded(paused, 10_000);
  assert.ok(entryPause?.callFrames?.length, "Owned app did not pause before executing its entry script");
  const pid = await main.send("Debugger.evaluateOnCallFrame", {
    callFrameId: entryPause.callFrames[0].callFrameId,
    expression: "process.pid",
    returnByValue: true,
  });
  assert.equal(pid.result?.value, child.pid, "Main inspector must belong to the owned process");
  const entry = main.scripts.find((script) => /[/\\]out[/\\]main[/\\]index\.js$/.test(script.url));
  if (entry) {
    const location = entryPause.callFrames[0].location;
    assert.equal(location.scriptId, entry.scriptId, "Application entry must not have run before the guard");
    assert.ok(location.lineNumber <= 1, "Application entry must be paused at its first executable line");
  }
  const installation = await main.send("Debugger.evaluateOnCallFrame", {
    callFrameId: entryPause.callFrames[0].callFrameId,
    returnByValue: true,
    expression: `(()=>{globalThis.__contextSmokeBlockedNetwork=0;globalThis.__contextSmokeUpdateRequests=0;
    const builtin=process.getBuiltinModule.bind(process);
    const electron=builtin('module').createRequire(${requireBase})('electron');
    const deny=(kind)=>{globalThis.__contextSmokeBlockedNetwork++;throw new Error('Blocked by isolated smoke: '+kind)};
    const original=globalThis.fetch;
    globalThis.fetch=(input,options)=>{const target=new URL(String(input&&typeof input==='object'&&'url'in input?input.url:input));
      if(target.href==='https://jgezpvmlnhycxslqbwcx.supabase.co/rest/v1/rpc/mingshen_get_latest_release_v2'
        &&String(options?.method??'GET').toUpperCase()==='POST'){
        globalThis.__contextSmokeUpdateRequests++;return Promise.resolve(Response.json([]));}
      if(target.origin===${quote(origin)})return original(input,options);
      globalThis.__contextSmokeBlockedNetwork++;return Promise.reject(new Error('Blocked by isolated smoke: fetch'))};
    for(const name of ['http','https']){const mod=builtin(name),request=mod.request;
      mod.request=function(...args){const input=args[0];const target=typeof input==='string'||input instanceof URL
        ?new URL(input):input??{};const host=String(target.hostname??target.host??'localhost').replaceAll('[','').replaceAll(']','').toLowerCase();
        if(!['127.0.0.1','::1','localhost'].includes(host))return deny(name+'.request');
        return request.apply(this,args)};
      mod.get=function(...args){const req=mod.request(...args);req.end();return req};}
    const net=builtin('net'),socketConnect=net.Socket.prototype.connect;
    net.Socket.prototype.connect=function(...args){let config=args[0];
      if(typeof config==='number')config={port:config,host:typeof args[1]==='string'?args[1]:'localhost'};
      if(typeof config==='string')return deny('socket.path');
      if(Array.isArray(config))config=config[0];
      const host=String(config?.host??config?.hostname??'localhost').replaceAll('[','').replaceAll(']','').toLowerCase();
      if(!['127.0.0.1','::1','localhost'].includes(host))return deny('socket.connect');
      return socketConnect.apply(this,args)};
    builtin('tls').connect=()=>deny('tls.connect');
    builtin('dgram').createSocket=()=>deny('dgram.createSocket');
    for(const name of ['dns','dns/promises']){const dns=builtin(name);
      for(const key of Object.keys(dns))if(/^(lookup|resolve|reverse)/.test(key)&&typeof dns[key]==='function')dns[key]=()=>deny(name+'.'+key);}
    const sessions=new WeakSet(),networkPatterns=['http://*/*','https://*/*','ws://*/*','wss://*/*'];
    function protectSession(value){if(sessions.has(value))return;
      const requests=value.webRequest,originalRequest=requests.onBeforeRequest.bind(requests);
      const install=function(filter,listener){if(typeof filter==='function'||filter===null){listener=filter;filter={urls:['<all_urls>']}}
        const urls=[...new Set([...(filter?.urls??['<all_urls>']),...networkPatterns])];
        return originalRequest({urls},(details,callback)=>{if(/^(https?|wss?):/i.test(details.url)){
          globalThis.__contextSmokeBlockedNetwork++;callback({cancel:true});return}
          if(typeof listener==='function')listener(details,callback);else callback({});});};
      requests.onBeforeRequest=install;if(requests.onBeforeRequest!==install)throw new Error('No Chromium guard');
      requests.onBeforeRequest({urls:networkPatterns},null);sessions.add(value);}
    electron.app.on('session-created',protectSession);
    const protectDefault=()=>protectSession(electron.session.defaultSession);
    if(electron.app.isReady())protectDefault();else electron.app.once('ready',protectDefault);
    builtin('module').syncBuiltinESMExports();return true})()`,
  });
  assert.equal(installation.result?.value, true, "Could not install the pre-entry network guard");
  const workerInspector = { attached: 0, waiting: 0, resumeSent: 0, resumeFailed: 0, replies: 0 };
  (observations.workerInspectors ??= []).push(workerInspector);
  main.on("NodeWorker.attachedToWorker", (event) => {
    workerInspector.attached++;
    if (event.waitingForDebugger) workerInspector.waiting++;
    void main.send("NodeWorker.sendMessageToWorker", {
      sessionId: event.sessionId,
      message: quote({ id: 1, method: "Runtime.runIfWaitingForDebugger" }),
    }).then(() => { workerInspector.resumeSent++; }, () => { workerInspector.resumeFailed++; });
  });
  main.on("NodeWorker.receivedMessageFromWorker", (event) => {
    try {
      const reply = JSON.parse(event.message);
      if (reply.id === 1 && !reply.error) workerInspector.replies++;
    } catch {}
  });
  await main.send("NodeWorker.enable", { waitForDebuggerOnStart: false });
  await main.send("Debugger.resume");
  const guardControl = await main.evaluate(`(async()=>{let fetchBlocked=false,httpBlocked=false,socketBlocked=false,dnsBlocked=false,udpBlocked=false;
    const before=globalThis.__contextSmokeBlockedNetwork;
    try{await fetch('http://127.0.0.2:9/')}catch{fetchBlocked=true}
    try{process.getBuiltinModule('http').request('http://127.0.0.2:9/')}catch{httpBlocked=true}
    try{new (process.getBuiltinModule('net').Socket)().connect(9,'127.0.0.2')}catch{socketBlocked=true}
    try{process.getBuiltinModule('dns').lookup('fixture.invalid',()=>{})}catch{dnsBlocked=true}
    try{process.getBuiltinModule('dgram').createSocket('udp4')}catch{udpBlocked=true}
    const blocked=globalThis.__contextSmokeBlockedNetwork;globalThis.__contextSmokeBlockedNetwork=0;
    return{before,fetchBlocked,httpBlocked,socketBlocked,dnsBlocked,udpBlocked,blocked}})()`);
  assert.deepEqual(guardControl, { before: 0, fetchBlocked: true, httpBlocked: true, socketBlocked: true, dnsBlocked: true, udpBlocked: true, blocked: 5 },
    "Pre-entry network guards failed their loopback-only positive controls");
  startupGuardVerified = true;
  renderer = await connect(rendererPort, "renderer");
  await renderer.send("Runtime.enable");
  await renderer.send("Inspector.enable");
  await renderer.send("Page.enable");
  await renderer.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await until('Boolean(document.querySelector(".policy-consents")||document.querySelector(".app-shell"))');
  const binding = await main.evaluate(`(()=>{const path=process.getBuiltinModule('path'),fs=process.getBuiltinModule('fs');
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    return{isPackaged:electron.app.isPackaged,userData:electron.app.getPath('userData'),executable:process.execPath,
      archive:fs.existsSync(path.join(process.resourcesPath,'app.asar'))}})()`);
  const normalized = (value) => resolve(value).replaceAll("\\", "/").toLowerCase();
  assert.equal(normalized(binding.userData), normalized(profile));
  if (packagedExecutable) {
    assert.equal(binding.isPackaged, true);
    assert.equal(normalized(binding.executable), normalized(packagedExecutable));
    assert.equal(binding.archive, true);
    packagedVerified = true;
  }
  const token = randomUUID();
  const script = `globalThis.__contextSmokeOwner=${quote(token)};true`;
  await main.evaluate(`(async()=>{const e=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const windows=e.BrowserWindow.getAllWindows().filter(w=>w.webContents.getURL().includes('/renderer/index.html'));
    if(!windows.length)throw new Error('No renderer');await Promise.all(windows.map(w=>w.webContents.executeJavaScript(${quote(script)})));return true})()`);
  assert.equal(await renderer.evaluate("globalThis.__contextSmokeOwner"), token);
  rendererOwned = true;
  await acceptPolicies();
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await main.evaluate("globalThis.__contextSmokeUpdateRequests>0")) break;
    await sleep(50);
  }
  assert.ok(await main.evaluate("globalThis.__contextSmokeUpdateRequests>0"),
    "The startup update check did not use the pre-entry fetch interceptor");
  assert.equal(await main.evaluate("globalThis.__contextSmokeBlockedNetwork"), 0,
    "Unexpected network activity occurred before the Chromium guard control");
  const chromiumControl = await main.evaluate(`(async()=>{const e=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    let sessionBlocked=false,netBlocked=false;
    try{await e.session.defaultSession.fetch('http://127.0.0.2:9/')}catch{sessionBlocked=true}
    try{await e.net.fetch('http://127.0.0.2:9/')}catch{netBlocked=true}
    const blocked=globalThis.__contextSmokeBlockedNetwork;globalThis.__contextSmokeBlockedNetwork=0;
    return{sessionBlocked,netBlocked,blocked}})()`);
  assert.deepEqual(chromiumControl, { sessionBlocked: true, netBlocked: true, blocked: 2 },
    "Chromium session.fetch and net.fetch did not hit the request guard");
  chromiumGuardVerified = true;
}

async function stop() {
  if (!child) return;
  const current = child;
  try { main?.close(); } catch {}
  const quitRequested = rendererOwned && current.exitCode === null && current.signalCode === null
    ? Boolean(await bounded(renderer.evaluate('setTimeout(()=>void window.mingshen.desktopAction("quit"),50);true').then(() => true, () => false), 2000)) : false;
  try { renderer?.close(); } catch {}
  let exited = await bounded(childExit, 8000);
  let forced = false;
  if (!exited && current.exitCode === null && current.signalCode === null) {
    forced = true;
    current.kill();
    exited = await bounded(childExit, 5000);
  }
  const natural = quitRequested && !forced && current.exitCode === 0 && current.signalCode === null;
  if (natural) naturalExits++;
  if (exited) child = undefined;
  else current.unref();
  main = undefined;
  renderer = undefined;
  rendererOwned = false;
  assert.ok(natural, "Owned application did not exit naturally");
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

async function selectSession() {
  const key = workspace.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const group = `[...document.querySelectorAll('.session-group[data-workspace-key]')].find(e=>e.dataset.workspaceKey===${quote(key)})`;
  const header = `(${group})?.querySelector('.session-group__header')`;
  await until(`Boolean(${header})`);
  if (await renderer.evaluate(`${header}.getAttribute('aria-expanded')==='false'`)) await click(header);
  const row = `(${group})?.querySelector(${quote(`[data-session-id="${sessionId}"] .session-row`)})`;
  await click(row);
  await until(`Boolean((${row})?.classList.contains('session-row--selected'))`);
  await until('Boolean(document.querySelector(\'[data-testid="chat-composer-input"]\')?.getClientRects().length)');
}

async function submitAndMonitorPreparation() {
  const selector = '[data-testid="chat-composer-input"]';
  await renderer.evaluate(`(()=>{const e=document.querySelector(${quote(selector)});e.focus();return true})()`);
  await renderer.send("Input.insertText", { text: instruction });
  await until(`document.querySelector(${quote(selector)})?.value===${quote(instruction)}`);
  const startedAt = Date.now();
  const send = click('document.querySelector(\'[data-testid="chat-composer-send"]\')');
  let monitorFailure = null;
  const monitor = (async () => {
    while (!requests.length && Date.now() - startedAt < 60_000) {
      const started = performance.now();
      const wallStarted = Date.now();
      await renderer.evaluate("window.mingshen.listSessionGroups().then(groups=>groups.length)", 10_000);
      const elapsedMs = Math.round(performance.now() - started);
      heartbeat.push({ at: wallStarted, elapsedMs });
      if (elapsedMs >= 10_000) throw new Error("Preparation IPC exceeded ten seconds");
      await sleep(25);
    }
  })().catch((error) => { monitorFailure = error; });
  await send;
  const deadline = Date.now() + 120_000;
  while (!heldFinal && Date.now() < deadline) {
    if (monitorFailure) throw monitorFailure;
    await sleep(40);
  }
  await monitor;
  if (monitorFailure) throw monitorFailure;
  assert.equal(heldFinal, true, "Final provider request did not arrive");
  observations.toFirstRequestMs = requests[0].at - startedAt;
  observations.toFinalRequestMs = requests.find((item) => !item.summary).at - startedAt;
  observations.summaryRequestCount = requests.filter((item) => item.summary).length;
  observations.localPreparationHeartbeatSamples = heartbeat.filter((item) => item.at < requests[0].at).length;
  observations.localPreparationMaxIpcMs = heartbeat.length ? Math.max(...heartbeat.map((item) => item.elapsedMs)) : null;
  assert.ok(observations.localPreparationHeartbeatSamples > 0, "No preparation heartbeat was sampled before the first provider request");
}

function appendNewUserMessage() {
  assert.equal(child, undefined, "Synthetic database edits require the owned app to be stopped");
  const db = new DatabaseSync(databasePath);
  try {
    const last = db.prepare("select max(seq) as seq from messages where session_id=?").get(sessionId).seq;
    db.prepare("insert into messages (id,session_id,seq,role,parts_json,created_at) values (?,?,?,?,?,?)").run(
      `context-restart-added-${randomUUID()}`, sessionId, last + 1, "user",
      JSON.stringify([{ type: "text", text: "SYNTHETIC_NEW_USER_MESSAGE_AFTER_RESTART" }]), new Date().toISOString(),
    );
    assert.equal(db.prepare("pragma integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
  } finally { db.close(); }
}

function readSnapshotSetting() {
  assert.equal(child, undefined, "Synthetic database checks require the owned app to be stopped");
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = db.prepare("select value_json from app_settings where key=?").get(`context.snapshot.${sessionId}`);
    return row ? JSON.parse(row.value_json) : null;
  } finally { db.close(); }
}

try {
  await Promise.all([home, profile, workspace, evidence].map((path) => mkdir(path, { recursive: true })));
  await createReadOnlyWorkspace();
  await createSource();
  await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  origin = `http://127.0.0.1:${server.address().port}`;
  stage = "launch-before-import";
  await launch();
  await main.send("Debugger.disable");
  observations.scanDebuggerDisabled = true;
  observations.workerProbeSetup = await main.evaluate(`(()=>{
    const threads=process.getBuiltinModule('worker_threads');
    const debugArgCount=process.execArgv.filter(arg=>/^--inspect(?:-brk|-port)?(?:=|$)/.test(arg)).length;
    const Original=threads.Worker;
    const probe=globalThis.__contextSmokeWorkerProbe={debugArgCount,workers:[]};
    threads.Worker=new Proxy(Original,{construct(target,args,newTarget){
      const worker=Reflect.construct(target,args,newTarget);
      const isHistory=String(args[0]).replaceAll('\\\\','/').endsWith('/history-import/worker.cjs');
      if(isHistory){const item={threadId:worker.threadId,online:false,messages:0,progress:null,exit:null,error:null};
        probe.workers.push(item);worker.on('online',()=>{item.online=true});
        worker.on('message',value=>{item.messages++;if(value?.progress)item.progress={stage:value.progress.stage,
          bytesProcessed:value.progress.bytesProcessed,messages:value.progress.messages}});
        worker.on('exit',code=>{item.exit=code});worker.on('error',error=>{item.error=error?.name??'Error'});}
      return worker;}});
    return {debugArgCount:probe.debugArgCount}})()`);
  stage = "import-provider-setup";
  await renderer.evaluate(`(async()=>{
    for(const server of await window.mingshen.listMcpServers())if(server.enabled)await window.mingshen.setMcpServerEnabled(server.id,false);
    const provider=await window.mingshen.createProvider({name:'Synthetic context provider',baseUrl:${quote(`${origin}/v1`)},
      protocol:'openai_chat_completions',authMode:'bearer',apiKey:${quote(secret)},keyLabel:'Synthetic',neverReveal:true});
    await window.mingshen.createModel({providerId:provider.id,modelId:'context-restart-synthetic',displayName:'Synthetic context model',
      contextWindow:64000,maxOutputTokens:4096,inputModalities:['text'],outputModalities:['text'],toolCalls:false,
      parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    return true})()`);
  stage = "import-scan";
  let scan;
  try {
    scan = await renderer.evaluate(`(async()=>{
      const scan=await window.mingshen.scanLocalHistory({sources:['codex'],customPaths:[{source:'codex',path:${quote(sourceFile)}}]});
      if(scan.candidates.length!==1)throw new Error('Expected one synthetic candidate');
      return {scanId:scan.scanId,candidateId:scan.candidates[0].id}})()`, 120_000);
  } finally {
    observations.scanWorkerProbe = await bounded(main.evaluate('globalThis.__contextSmokeWorkerProbe'), 5000);
  }
  stage = "import-write";
  const imported = await renderer.evaluate(`window.mingshen.importLocalHistory({scanId:${quote(scan.scanId)},candidateIds:[${quote(scan.candidateId)}]})`, 120_000);
  assert.equal(imported.imported, 1);
  assert.equal(imported.messageCount, messageCount);
  assert.equal(imported.sessionIds.length, 1);
  sessionId = imported.sessionIds[0];
  stage = "import-disable-project-memory";
  await renderer.evaluate(`window.mingshen.setProjectMemoryEnabled(${quote(sessionId)},false)`);
  originalDigest = digestOriginal();
  assert.equal(originalDigest.count, messageCount);
  await stop();
  record("A real Codex import preserved the synthetic long history in an isolated profile.");

  stage = "preparation-and-request";
  await launch();
  await monitorSnapshotCreation();
  await selectSession();
  await renderer.evaluate(`(()=>{globalThis.__contextSmokeEvents=[];window.mingshen.onRuntimeEvent(e=>{
    if(e.type==='context_updated'&&e.context.sessionId===${quote(sessionId)})
      globalThis.__contextSmokeEvents.push({state:e.context.state,updatedAt:e.context.updatedAt,source:e.context.source,scope:e.context.estimateScope});});return true})()`);
  await submitAndMonitorPreparation();
  await verifySnapshotMonitor();
  assert.ok(requests.some((item) => item.summary), "Long imported history was not compressed");
  assert.equal(requests.filter((item) => !item.summary).length, 1);
  observations.prepared = await renderer.evaluate(`window.mingshen.getContextUsage(${quote(sessionId)})`);
  assert.equal(observations.prepared?.state, "ready");
  assert.equal(observations.prepared?.estimateScope, "request");
  const events = await renderer.evaluate("globalThis.__contextSmokeEvents");
  assert.ok(events.some((event) => event.state === "compacting"), "No compacting context event was emitted");
  for (let i = 1; i < events.length; i++)
    assert.ok(Date.parse(events[i].updatedAt) >= Date.parse(events[i - 1].updatedAt), "Context event timestamps moved backwards");
  observations.contextEvents = events;
  releaseFinal();
  await until(`document.querySelector('.conversation')?.textContent.includes(${quote(answer)})`, 60_000);
  await until(`window.mingshen.getSessionRunState(${quote(sessionId)}).then(s=>s?.status==='completed')`, 60_000);
  observations.calibrated = await renderer.evaluate(`window.mingshen.getContextUsage(${quote(sessionId)})`);
  assert.equal(observations.calibrated?.source, "provider");
  assert.equal(observations.calibrated?.usedTokens, 62100);
  assert.equal(await main.evaluate("globalThis.__contextSmokeBlockedNetwork"), 0);
  assert.deepEqual(digestOriginal(), originalDigest);
  await stop();
  record("Preparation stayed responsive and created no full snapshot before the first provider request in a 2,048-file read-only fixture; the snapshot monitor passed a positive control.");
  record("Bounded compaction and provider usage reached completion.");

  stage = "restart-restore";
  await launch();
  await selectSession();
  const restoreGetStarted = performance.now();
  observations.restored = await renderer.evaluate(`window.mingshen.getContextUsage(${quote(sessionId)})`);
  observations.restartContextGetMs = Math.round(performance.now() - restoreGetStarted);
  assert.equal(observations.restored?.source, "provider");
  assert.equal(observations.restored?.usedTokens, observations.calibrated.usedTokens);
  assert.equal(observations.restored?.restored, true);
  observations.contextMeter = await renderer.evaluate("document.querySelector('.context-meter')?.textContent");
  assert.ok(observations.contextMeter?.includes("97%"));
  assert.equal(await main.evaluate("globalThis.__contextSmokeBlockedNetwork"), 0);
  await stop();
  record("After restart, the same provider-calibrated context is restored in both IPC and the real context meter.");

  stage = "changed-history";
  appendNewUserMessage();
  await launch();
  await selectSession();
  observations.changed = await renderer.evaluate(`window.mingshen.getContextUsage(${quote(sessionId)})`);
  assert.equal(observations.changed?.source, "estimate");
  assert.equal(observations.changed?.estimateScope, "local");
  assert.notEqual(observations.changed?.usedTokens, observations.calibrated.usedTokens);
  assert.ok(Date.parse(observations.changed?.updatedAt) > Date.parse(observations.calibrated.updatedAt));
  await until('document.querySelector(".context-meter")?.textContent.includes("估算")');
  await click('document.querySelector(".context-meter")');
  await until('document.querySelector(".context-details")?.textContent.includes("本地上下文估算")');
  observations.changedContextMeter = await renderer.evaluate('document.querySelector(".context-meter")?.textContent');
  observations.changedContextDetailsLocalEstimate = await renderer.evaluate('document.querySelector(".context-details")?.textContent.includes("本地上下文估算")');
  assert.deepEqual(digestOriginal(), originalDigest);
  assert.equal(await main.evaluate("globalThis.__contextSmokeBlockedNetwork"), 0);
  await stop();
  observations.snapshotSettingAfterHistoryChange = readSnapshotSetting();
  assert.equal(observations.snapshotSettingAfterHistoryChange, null, "Stale provider request snapshot was not removed");
  assert.equal(launches, naturalExits);
  assert.deepEqual(exceptions, []);
  assert.deepEqual(failures, []);
  record("A later history edit invalidates the persisted request snapshot without changing imported originals.");
  stage = "complete";
} catch (error) {
  failures.push({ stage, kind: error?.name ?? "Error", message: String(error?.message ?? error).slice(0, 500) });
} finally {
  releaseFinal();
  try { await stop(); } catch (error) { failures.push({ stage, kind: "shutdown", message: String(error?.message ?? error).slice(0, 500) }); }
  server.closeAllConnections();
  if (server.listening) await new Promise((done) => server.close(done));
  const success = stage === "complete" && failures.length === 0 && naturalExits === launches;
  const result = { success, stage, mode: packagedExecutable ? "packaged" : "source", packagedVerified,
    startupGuardVerified, chromiumGuardVerified,
    fixture: { sourceBytes, sourceSha256: sourceDigest, messageCount, workspaceFileCount, originalDigest }, passes, requests, heartbeat,
    observations, launches, naturalExits, exceptions, failures,
    boundaries: ["All profiles, messages, credentials and model responses are synthetic and isolated.",
      "The test attempts to install fetch, Node HTTP/HTTPS/socket/DNS/UDP and Chromium request guards before application entry. Guard verification is reported separately; the model endpoint is loopback only.",
      "An isolated machine policy permits only the synthetic provider and model, and Chromium uses an unavailable loopback proxy; child processes, workers, other transports and OS-level network isolation are not verified.",
      "The preparation heartbeat is measured before the first loopback provider request on this machine; it is not a hardware-wide latency guarantee.",
      "Workspace files were marked read-only in the isolated synthetic fixture; this does not demonstrate Windows access-control isolation.",
      "The fixture does not use a paid model or verify the quality of an actual model summary.",
      "The temporary synthetic profile is retained for diagnostics; no real user profile is opened."] };
  const serialized = JSON.stringify(result, null, 2);
  assert.ok(!serialized.includes(secret) && !serialized.includes(temporary) && (!packagedExecutable || !serialized.includes(packagedExecutable)));
  await writeFile(join(evidence, "result.json"), serialized);
  console.log(JSON.stringify({ success, passes: passes.length, evidence: `.impeccable/review/${basename(evidence)}/result.json` }));
  if (!success) process.exitCode = 1;
}
