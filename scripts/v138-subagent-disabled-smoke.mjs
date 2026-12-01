import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, stat, writeFile } from "node:fs/promises";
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
const temporary = await mkdtemp(join(tmpdir(), "mingshen-v138-subagent-disabled-"));
const home = join(temporary, "home");
const profile = join(temporary, "profile");
const databasePath = join(profile, "mingshen.db");
const evidence = resolve(".impeccable/review", `v138-subagent-disabled-${Date.now()}`);
const workspace = join(temporary, "workspace");
const secret = `synthetic-${randomUUID()}`;
const passes = [];
const requests = [];
const denials = [];
const exceptions = [];
const fixtureErrors = [];
const screenshots = [];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const quote = JSON.stringify;
let stage = "setup";
let child;
let childExit;
let main;
let renderer;
let origin;
let fixture;
let childSessionId;
let phase = "setup";
let naturalExits = 0;
let verifiedPackagedLaunches = 0;
let packagedArtifactHashes = null;
let sourceArtifactHashes = null;
const launchBindings = [];
let rendererOwned = false;
let failure = null;
let heldChildResponse;
let failureUi = null;

function record(description) {
  passes.push(description);
  console.log(`PASS ${passes.length}: ${description}`);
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
    const history = JSON.stringify(messages);
    const tools = (body.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
    assert.ok(Array.isArray(body.tools), "A real tool-capable model request is required");
    const marker = phase === "initial-child" ? "DISABLE_FIXTURE_CHILD_INITIAL"
      : phase === "disabled-parent" ? "DISABLE_FIXTURE_PARENT"
        : phase === "restored-child" ? "DISABLE_FIXTURE_CHILD_RESTORED"
          : phase === "restored-parent" ? "DISABLE_FIXTURE_PARENT_RESTORED" : null;
    assert.ok(marker && history.includes(marker), `Unexpected provider request during ${phase}`);
    if (phase === "disabled-parent") {
      assert.ok(tools.includes("read_file"), "Disabling subagents must not hide ordinary tools");
      assert.ok(!tools.includes("spawn_subagent") && !tools.includes("coordinate_agents"),
        "Disabled delegation tools must not be present on the wire");
    }
    if (phase === "restored-parent")
      assert.ok(tools.includes("spawn_subagent") && tools.includes("coordinate_agents"),
        "Re-enabling subagents must restore delegation tools on the wire");
    requests.push({ phase, marker, tools });
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    if (phase === "initial-child") {
      assert.equal(heldChildResponse, undefined, "Only one child response may be held");
      heldChildResponse = response;
      return;
    }
    return textReply(response, `${marker}_COMPLETE`);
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
  const binding = await main.evaluate(`(()=>{const path=process.getBuiltinModule('path'),fs=process.getBuiltinModule('fs'),createRequire=process.getBuiltinModule('module').createRequire,electron=createRequire(${requireBase})('electron'),appPath=electron.app.getAppPath(),localRequire=createRequire(path.join(appPath,'package.json')),packageMain=path.resolve(appPath,localRequire('./package.json').main),normalize=value=>path.resolve(value).replaceAll('\\\\','/').toLowerCase();return{isPackaged:electron.app.isPackaged,userData:electron.app.getPath('userData'),executable:process.execPath,appPath,packageMain,loadedMain:Object.keys(localRequire.cache).some(item=>normalize(item)===normalize(packageMain)),resourcesPath:process.resourcesPath,archive:fs.existsSync(path.join(process.resourcesPath,'app.asar')),mainInArchive:fs.existsSync(path.join(process.resourcesPath,'app.asar','out','main','index.js')),node:process.versions.node,electron:process.versions.electron}})()`);
  const normalized = (value) => resolve(value).replaceAll("\\", "/").toLowerCase();
  assert.equal(normalized(binding.userData), normalized(profile), "Electron must use the isolated profile");
  assert.equal(normalized(binding.executable), normalized(executable), "Inspector must use the requested executable");
  const ownership = `subagent-disabled-${randomUUID()}`;
  const code = `globalThis.__recoverySmokeOwnership=${quote(ownership)};true`;
  const count = await main.evaluate(`(async()=>{const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');const windows=electron.BrowserWindow.getAllWindows().filter(item=>item.webContents.getURL().includes('/renderer/index.html'));await Promise.all(windows.map(item=>item.webContents.executeJavaScript(${quote(code)})));return windows.length})()`);
  assert.ok(count > 0);
  assert.equal(await renderer.evaluate("globalThis.__recoverySmokeOwnership"), ownership);
  rendererOwned = true;
  assert.equal(await renderer.evaluate("window.mingshen.getAppInfo().then(info=>info.version)"), "1.3.81");
  assert.ok(binding.node && binding.electron, "The inspected process must be Electron's Node runtime");
  assert.equal(binding.loadedMain, true, "The app's declared main entry must be loaded in the actual Electron process");
  if (packagedExecutable) {
    assert.equal(binding.isPackaged, true, "The inspected app must actually be packaged");
    assert.equal(normalized(binding.resourcesPath), normalized(join(dirname(packagedExecutable), "resources")), "Resources must belong to the requested executable");
    assert.equal(normalized(binding.appPath), normalized(join(binding.resourcesPath, "app.asar")), "The loaded application must be app.asar");
    assert.equal(binding.archive, true, "The packaged app.asar must exist");
    assert.equal(binding.mainInArchive, true, "The packaged main entry must exist inside app.asar");
    assert.equal(normalized(binding.packageMain), normalized(join(binding.appPath, "out", "main", "index.js")));
    verifiedPackagedLaunches++;
  } else {
    assert.equal(normalized(binding.appPath), normalized(resolve("apps/desktop")));
    assert.equal(normalized(binding.packageMain), normalized(resolve("apps/desktop/out/main/index.js")));
  }
  launchBindings.push({ isPackaged: binding.isPackaged, pid, node: binding.node, electron: binding.electron });
  await main.evaluate(`(()=>{const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');globalThis.__blockedWebNetwork=0;for(const window of electron.BrowserWindow.getAllWindows().filter(item=>item.webContents.getURL().includes('/renderer/index.html')))window.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(details,callback)=>{const local=new URL(details.url).origin===${quote(origin)};if(!local)globalThis.__blockedWebNetwork++;callback({cancel:!local})});return true})()`);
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

const settingsBlock = `[...document.querySelectorAll('.settings-block')].find(section=>[...section.querySelectorAll('h3')].some(heading=>['Agent 并行执行','Agent parallel execution'].includes(heading.textContent.trim())))`;
const settingsInput = `(${settingsBlock})?.querySelector('input[type="number"]')`;
const settingsSave = `(${settingsBlock})?.querySelector('.settings-actions button')`;

async function openRuntimeSettings() {
  await click('document.querySelector(\'.app-topbar button[aria-label="打开设置"],.app-topbar button[aria-label="Open settings"]\')');
  await click(`[...document.querySelectorAll('.settings-nav__item')].find(button=>['运行与集成','Runtime and integrations'].includes(button.textContent.trim()))`);
  await until(`Boolean((${settingsInput})?.getClientRects().length)`);
}

async function typeLimit(value) {
  await click(settingsInput);
  await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  if (value) await renderer.send("Input.insertText", { text: value });
  else {
    await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  }
  await until(`(${settingsInput})?.value===${quote(value)}`);
}

async function setLimit(value) {
  await typeLimit(value);
  await click(settingsSave);
}

async function waitFinished(sessionId, runId) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const state = await renderer.evaluate(`window.mingshen.getSessionRunState(${quote(sessionId)})`);
    if (state?.runId && (!runId || state.runId === runId) && ["completed", "failed", "interrupted", "blocked_policy"].includes(state.status)) return state;
    await sleep(80);
  }
  throw new Error(`Run did not reach a terminal state during ${stage}; fixtureErrors=${JSON.stringify(fixtureErrors)}`);
}

async function send(sessionId, text) {
  return await renderer.evaluate(`window.mingshen.sendChat({sessionId:${quote(sessionId)},text:${quote(text)}})`);
}

async function denied(expression) {
  const result = await renderer.evaluate(`Promise.resolve().then(()=>${expression}).then(()=>null,error=>String(error?.message??error))`);
  assert.match(result ?? "", /SUBAGENTS_DISABLED|子 Agent 已关闭|subagents? (?:are )?disabled/i,
    `Expected a clear disabled error, got ${result}`);
  return result;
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
  } else {
    const [executable, main] = await Promise.all([
      fileHash(experimentalExecutable()),
      fileHash(resolve("apps/desktop/out/main/index.js")),
    ]);
    sourceArtifactHashes = { executable, main };
  }
  await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  origin = `http://127.0.0.1:${server.address().port}`;
  stage = "initial-application";
  await launch();
  fixture = await renderer.evaluate(`(async()=>{for(const server of await window.mingshen.listMcpServers())if(server.enabled)await window.mingshen.setMcpServerEnabled(server.id,false);await window.mingshen.setModelRetrySettings({maxRetries:0});const p=await window.mingshen.createProvider({name:'Synthetic subagent setting provider',baseUrl:${quote(`${origin}/v1`)},protocol:'openai_chat_completions',authMode:'bearer',apiKey:${quote(secret)},keyLabel:'Synthetic',neverReveal:true});const result=await window.mingshen.createModel({providerId:p.id,modelId:'subagent-synthetic',displayName:'Synthetic subagent model',contextWindow:2000000,maxOutputTokens:4096,inputModalities:['text'],outputModalities:['text'],toolCalls:true,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});const model=result.models.find(item=>item.modelId==='subagent-synthetic');if(!model)throw new Error('Synthetic model unavailable');const profiles=await window.mingshen.listAgentProfiles();const valid=profiles.filter(item=>item.enabled&&item.role==='subagent'&&(!item.applicableModes?.length||item.applicableModes.includes('code'))&&/^[a-zA-Z0-9_\\-\\u4e00-\\u9fff]+$/.test(item.id));const profile=valid.find(item=>item.id==='general')??valid[0];if(!profile)throw new Error('No usable subagent profile');const session=await window.mingshen.createSession({title:'Synthetic subagent parent',workspacePath:${quote(workspace)},providerId:p.id,modelId:model.id,reasoningLevel:null,permissionMode:'full_access',executionMode:'host',agentMode:'code'});await window.mingshen.setProjectMemoryEnabled(session.id,false);await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:'simple',defaultLayout:'chat'});return{providerId:p.id,modelId:model.id,parentId:session.id,profileId:profile.id}})()`);
  assert.equal(await renderer.evaluate("window.mingshen.getAgentRuntimeSettings().then(value=>value.maxConcurrentSubagents)"), 3);

  stage = "busy-setting-rejected";
  phase = "initial-child";
  const initialRun = await send(fixture.parentId, `@${fixture.profileId} DISABLE_FIXTURE_CHILD_INITIAL`);
  const deadline = Date.now() + 30_000;
  while (!heldChildResponse && Date.now() < deadline) await sleep(80);
  assert.ok(heldChildResponse, "The real child model request must be pending before changing the limit");
  const children = await renderer.evaluate(`window.mingshen.listSessionPage({parentId:${quote(fixture.parentId)}})`);
  assert.equal(children.sessions.length, 1);
  childSessionId = children.sessions[0].id;
  assert.equal(children.sessions[0].parentSessionId, fixture.parentId);
  await until(`window.mingshen.getSessionRunState(${quote(childSessionId)}).then(value=>value?.status==='running')`);
  await openRuntimeSettings();
  await until(`(${settingsInput})?.value==='3'`);
  await setLimit("0");
  await until(`Boolean((${settingsBlock})?.querySelector('[role="alert"]')?.textContent.trim())&&(${settingsInput})?.value==='3'`);
  assert.match(await renderer.evaluate(`(${settingsBlock})?.querySelector('[role="alert"]')?.textContent ?? ''`), /子 Agent|subagents?/i);
  assert.equal(await renderer.evaluate("window.mingshen.getAgentRuntimeSettings().then(value=>value.maxConcurrentSubagents)"), 3);
  assert.equal(heldChildResponse.writableEnded, false, "Rejected setting change must not finish the active child");
  await capture("busy-setting-rejected");
  record("A real running child prevents disabling; the settings UI reports the error and restores the authoritative value 3");

  stage = "disabled-setting-save";
  await setLimit("");
  await until(`Boolean((${settingsBlock})?.querySelector('[role="alert"]')?.textContent.trim())&&(${settingsInput})?.value===''`);
  assert.match(await renderer.evaluate(`(${settingsBlock})?.querySelector('[role="alert"]')?.textContent ?? ''`), /0.*8/);
  assert.equal(await renderer.evaluate("window.mingshen.getAgentRuntimeSettings().then(value=>value.maxConcurrentSubagents)"), 3);
  textReply(heldChildResponse, "DISABLE_FIXTURE_CHILD_INITIAL_COMPLETE");
  heldChildResponse = undefined;
  assert.equal((await waitFinished(fixture.parentId, initialRun.runId)).status, "completed");
  assert.equal((await waitFinished(childSessionId)).status, "completed");
  assert.ok(JSON.stringify(await renderer.evaluate(`window.mingshen.getSessionMessages(${quote(childSessionId)})`)).includes("DISABLE_FIXTURE_CHILD_INITIAL_COMPLETE"));
  await setLimit("0");
  await until(`(${settingsInput})?.value==='0'&&Boolean((${settingsBlock})?.querySelector('[role="status"]')?.textContent.trim())`);
  assert.equal(await renderer.evaluate("window.mingshen.getAgentRuntimeSettings().then(value=>value.maxConcurrentSubagents)"), 0);
  await capture("disabled-setting-saved");
  record("An empty input is rejected without changing 3; once the child completes, entering 0 and saving succeeds");
  assert.equal(await main.evaluate("globalThis.__blockedNetwork"), 0);
  assert.equal(await main.evaluate("globalThis.__blockedWebNetwork"), 0);
  await stop();
  stage = "restart";
  await launch();
  await openRuntimeSettings();
  await until(`(${settingsInput})?.value==='0'`);
  assert.equal(await renderer.evaluate("window.mingshen.getAgentRuntimeSettings().then(value=>value.maxConcurrentSubagents)"), 0);
  await capture("disabled-setting-restarted");
  record("The disabled value 0 survives a natural application restart and is displayed by the actual settings UI");
  await click('document.querySelector(\'.settings-content__header button\')');
  await until('!document.querySelector(".settings-workspace")');

  stage = "disabled-parent";
  const newParent = await renderer.evaluate(`window.mingshen.createSession({title:'Synthetic disabled parent',workspacePath:${quote(workspace)},providerId:${quote(fixture.providerId)},modelId:${quote(fixture.modelId)},reasoningLevel:null,permissionMode:'full_access',executionMode:'host',agentMode:'code'})`);
  await renderer.evaluate(`window.mingshen.setProjectMemoryEnabled(${quote(newParent.id)},false)`);
  phase = "disabled-parent";
  const normal = await send(newParent.id, "DISABLE_FIXTURE_PARENT: reply briefly.");
  assert.equal((await waitFinished(newParent.id, normal.runId)).status, "completed");
  assert.ok(JSON.stringify(await renderer.evaluate(`window.mingshen.getSessionMessages(${quote(newParent.id)})`)).includes("DISABLE_FIXTURE_PARENT_COMPLETE"));
  assert.equal(requests.filter((item) => item.phase === "disabled-parent").length, 1);
  record("A new parent completes normally while its actual model request retains read_file and omits spawn_subagent and coordinate_agents");

  stage = "disabled-child-paths";
  phase = "disabled-rejections";
  const beforeRejected = requests.length;
  const beforeChildren = await renderer.evaluate(`window.mingshen.listSessionPage({parentId:${quote(newParent.id)}})`);
  denials.push(await denied(`window.mingshen.sendChat({sessionId:${quote(newParent.id)},text:${quote(`@${fixture.profileId} DISABLE_FIXTURE_DENIED_MENTION`)}})`));
  denials.push(await denied(`window.mingshen.sendChat({sessionId:${quote(childSessionId)},text:'DISABLE_FIXTURE_DENIED_CHILD'})`));
  denials.push(await denied(`window.mingshen.compactChat(${quote(childSessionId)})`));
  await sleep(800);
  assert.equal(requests.length, beforeRejected, "Rejected child paths must not reach the provider");
  const afterChildren = await renderer.evaluate(`window.mingshen.listSessionPage({parentId:${quote(newParent.id)}})`);
  assert.equal(afterChildren.total, beforeChildren.total, "A rejected mention must not create a child");
  const oldMessages = JSON.stringify(await renderer.evaluate(`window.mingshen.getSessionMessages(${quote(childSessionId)})`));
  assert.ok(oldMessages.includes("DISABLE_FIXTURE_CHILD_INITIAL_COMPLETE"));
  assert.ok(!oldMessages.includes("DISABLE_FIXTURE_DENIED_CHILD"));
  record("Manual @ delegation, continuing the existing child, and child compaction all reject clearly without a model request or a new child; old history remains readable");

  stage = "restore-and-continue";
  await openRuntimeSettings();
  await setLimit("3");
  await until(`(${settingsInput})?.value==='3'&&Boolean((${settingsBlock})?.querySelector('[role="status"]')?.textContent.trim())`);
  assert.equal(await renderer.evaluate("window.mingshen.getAgentRuntimeSettings().then(value=>value.maxConcurrentSubagents)"), 3);
  await capture("restored-setting");
  await click('document.querySelector(\'.settings-content__header button\')');
  await until('!document.querySelector(".settings-workspace")');
  phase = "restored-child";
  const resumed = await send(childSessionId, "DISABLE_FIXTURE_CHILD_RESTORED: reply briefly.");
  assert.equal((await waitFinished(childSessionId, resumed.runId)).status, "completed");
  const resumedMessages = JSON.stringify(await renderer.evaluate(`window.mingshen.getSessionMessages(${quote(childSessionId)})`));
  assert.ok(resumedMessages.includes("DISABLE_FIXTURE_CHILD_INITIAL_COMPLETE") && resumedMessages.includes("DISABLE_FIXTURE_CHILD_RESTORED_COMPLETE"));
  phase = "restored-parent";
  const restored = await send(newParent.id, "DISABLE_FIXTURE_PARENT_RESTORED: reply briefly.");
  assert.equal((await waitFinished(newParent.id, restored.runId)).status, "completed");
  assert.deepEqual(requests.map((item) => item.phase), ["initial-child", "disabled-parent", "restored-child", "restored-parent"]);
  record("Restoring 3 permits the existing child to continue with preserved history and returns delegation tools to the parent's model request");
  assert.deepEqual(await renderer.evaluate("window.mingshen.getQuestionState().then(state=>state.requests)"), []);
  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(exceptions, []);
  assert.equal(await main.evaluate("globalThis.__blockedNetwork"), 0);
  assert.equal(await main.evaluate("globalThis.__blockedWebNetwork"), 0);
  await stop();
  assert.equal(naturalExits, 2, "Both owned Electron launches must exit naturally");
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
  } else {
    const [executable, main] = await Promise.all([
      fileHash(experimentalExecutable()),
      fileHash(resolve("apps/desktop/out/main/index.js")),
    ]);
    assert.deepEqual({ executable, main }, sourceArtifactHashes, "The source executable and built main entry must not change during the test");
  }
} catch (error) {
  failure = { stage, message: String(error?.message ?? error), stack: String(error?.stack ?? "") };
  console.error(failure);
  if (rendererOwned) {
    try {
      failureUi = await renderer.evaluate(`(async()=>{const block=${settingsBlock},input=(${settingsInput}),button=(${settingsSave});let persisted;try{persisted=await window.mingshen.getAgentRuntimeSettings()}catch(error){persisted=String(error?.message??error)}return{input:input?{value:input.value,disabled:input.disabled,outerHTML:input.outerHTML}:null,button:button?{text:button.textContent.trim(),disabled:button.disabled,outerHTML:button.outerHTML}:null,blockText:block?.innerText??null,alert:block?.querySelector('[role="alert"]')?.textContent??null,status:block?.querySelector('[role="status"]')?.textContent??null,persisted}})()`);
      console.error("Failure UI:", JSON.stringify(failureUi));
      await capture("failure-ui");
    } catch (diagnosticError) {
      failureUi = { diagnosticError: String(diagnosticError?.message ?? diagnosticError) };
    }
  }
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
  const report = { success: !failure, mode: packagedExecutable ? "packaged" : "source", runnerNode: process.version, launchBindings, verifiedPackagedLaunches, packagedArtifactHashes, sourceArtifactHashes, passes, requests, denials, exceptions, fixtureErrors, screenshots, naturalExits, failure, failureUi,
    cleanup: { status: "retained", reason: "isolated fixture retained for diagnostics", temporaryDirectory: basename(temporary) } };
  await writeFile(join(evidence, "result.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ success: !failure, passes: passes.length, evidence: join(evidence, "result.json"), naturalExits }));
  if (failure) process.exitCode = 1;
}
