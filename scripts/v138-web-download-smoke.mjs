import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createPortServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { experimentalExecutable } from "./experimental-executable.mjs";

// Run only against a freshly built app. All profiles and content are synthetic.
const temporary = await mkdtemp(join(tmpdir(), "mingshen-v138-web-download-"));
const home = join(temporary, "home");
const profile = join(temporary, "profile");
const workspace = join(temporary, "workspace");
const evidence = resolve(".impeccable/review", `v138-web-download-${Date.now()}`);
const syntheticKey = `v138-fixture-${randomUUID()}`;
const publicFixtureUrl = "https://www.rfc-editor.org/rfc/rfc9110.txt";
const passed = [], requests = [], fixtureErrors = [], exceptions = [], targetRequests = [];
const publicChecks = [];
const quote = JSON.stringify;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let main, renderer, child, origin;

function complete(response, text, output = []) {
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  if (text) response.write(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: text })}\n\n`);
  response.end(`data: ${JSON.stringify({ type: "response.completed", response: {
    status: "completed", output, usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 },
  } })}\n\n`);
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/private-target") {
      targetRequests.push({ method: request.method, path: url.pathname });
      response.writeHead(200, { "Content-Type": "application/octet-stream" });
      response.end("PRIVATE_LOOPBACK_CONTENT");
      return;
    }
    assert.equal(request.method, "POST");
    assert.equal(url.pathname, "/v1/responses");
    assert.equal(request.headers.authorization, `Bearer ${syntheticKey}`);
    const chunks = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    assert.equal(body.model, "v138-download");
    const input = body.input || [];
    const userText = input.filter((item) => item.role === "user")
      .map((item) => JSON.stringify(item.content)).filter((text) => text.includes("DOWNLOAD_FIXTURE_"))
      .at(-1) ?? "";
    const marker = /DOWNLOAD_FIXTURE_(CODE|WORK|CHAT)_(PRIVATE|PUBLIC)/.exec(userText);
    const mode = marker?.[1]?.toLowerCase(), stage = marker?.[2]?.toLowerCase();
    assert.ok(mode && stage, "Unexpected model request in isolated fixture");
    const callId = `download-${mode}-${stage}`;
    const calls = input.filter((item) => item.type === "function_call" && item.name === "web_download" && item.call_id === callId);
    requests.push({ mode, stage, body });
    if (!calls.length) {
      return complete(response, "", [{
        type: "function_call", name: "web_download", call_id: callId,
        arguments: JSON.stringify(stage === "public"
          ? { url: publicFixtureUrl, path: `rfc-${mode}.txt` }
          : { url: `${origin}/private-target`, path: `blocked-${mode}.bin` }),
      }]);
    }
    complete(response, `DOWNLOAD_FIXTURE_${mode.toUpperCase()}_${stage.toUpperCase()}_DONE`);
  } catch (error) {
    fixtureErrors.push(String(error.stack || error));
    if (!response.headersSent) response.writeHead(500, { "Content-Type": "text/plain" });
    response.end("Synthetic model fixture failed.");
  }
});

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
  const socket = new WebSocket(target.webSocketDebuggerUrl), pending = new Map();
  let sequence = 0;
  await new Promise((done, reject) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown") exceptions.push({ kind, text: message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text });
    if (message.method === "Inspector.targetCrashed") exceptions.push({ kind, text: "target crashed" });
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    message.error ? waiter.reject(new Error(message.error.message)) : waiter.done(message.result);
  });
  const send = (method, params = {}) => new Promise((done, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 60_000);
    pending.set(id, { done, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  return {
    send,
    async evaluate(expression) {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    },
    close() { for (const waiter of pending.values()) clearTimeout(waiter.timer); socket.close(); },
  };
}

async function until(expression, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (await renderer.evaluate(expression)) return; }
    catch (error) { if (!/context|navigat|destroyed|reload/i.test(String(error))) throw error; }
    await sleep(80);
  }
  throw new Error(`Timed out: ${expression}`);
}

async function acceptPolicies() {
  await until('Boolean(document.querySelector(".policy-consents"))');
  await renderer.evaluate('document.querySelectorAll(".policy-consents input").forEach(element=>element.click());true');
  for (const text of ["同意并继续", "开始使用"]) {
    await until(`(()=>{const e=[...document.querySelectorAll(".policy-dialog button")].find(e=>!e.disabled&&e.textContent.trim()===${quote(text)});if(!e)return false;e.click();return true})()`);
  }
  await until('!document.querySelector(".policy-dialog")');
}

async function waitRun(sessionId, runId) {
  const deadline = Date.now() + 130_000;
  while (Date.now() < deadline) {
    const run = await renderer.evaluate(`window.mingshen.getSessionRunState(${quote(sessionId)})`);
    if (run?.runId === runId && ["completed", "failed", "interrupted", "blocked_policy"].includes(run.status)) {
      assert.equal(run.status, "completed", JSON.stringify(run));
      return;
    }
    assert.equal((await renderer.evaluate("window.mingshen.getApprovalState()"))?.requests?.length, 0, "Full-access fixture should not require an approval");
    await sleep(80);
  }
  throw new Error(`Run did not settle: ${runId}`);
}

async function stop() {
  if (!child) return;
  const current = child;
  const ended = current.exitCode !== null || current.signalCode !== null ? Promise.resolve() : new Promise((done) => current.once("exit", done));
  await Promise.race([renderer?.evaluate('setTimeout(()=>void window.mingshen.desktopAction("quit"),50);true').catch(() => undefined), sleep(2_000)]);
  await Promise.race([ended, sleep(8_000)]);
  renderer?.close(); main?.close();
  if (current.exitCode === null && current.signalCode === null) {
    current.kill();
    await Promise.race([ended, sleep(5_000)]);
  }
  assert.ok(current.exitCode !== null || current.signalCode !== null, "Owned Electron did not exit");
  child = null;
}

async function result(success, error) {
  await mkdir(evidence, { recursive: true });
  const path = join(evidence, success ? "result.json" : "failure.json");
  const content = JSON.stringify({ success, complete: success && publicChecks.every((item) => item.status === "passed") && publicChecks.length === 2,
    passed, publicChecks, requests, targetRequests, exceptions, fixtureErrors,
    failure: error ? String(error.stack || error) : null,
    boundaries: ["Isolated profile, temporary project and synthetic local provider.", "Real network policy must reject the loopback download without contacting it; no policy bypass or real profile is used.", "Public checks use the specified fixed RFC resource and report any failed request as unverified rather than claiming a success.", "Successful MXC and Docker downloads are not exercised; redirection/size/path cases use separate controlled transport tests."],
  }, null, 2).replaceAll(syntheticKey, "[redacted]");
  assert.equal(content.includes(syntheticKey), false, "Evidence must not contain even the synthetic key");
  await writeFile(path, content);
  return path;
}

try {
  const appData = join(home, "AppData", "Roaming"), localAppData = join(home, "AppData", "Local");
  const programData = join(temporary, "program-data"), childTemp = join(temporary, "child-temp");
  await Promise.all([home, profile, workspace, appData, localAppData, programData, childTemp, evidence].map((path) => mkdir(path, { recursive: true })));
  await writeFile(join(workspace, "README.md"), "# Synthetic download fixture\n");
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${server.address().port}`;
  const mainPort = await freePort(); let rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  const environment = { ...process.env };
  const overrides = { HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData, ProgramData: programData, TEMP: childTemp, TMP: childTemp,
    CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"), WORKBUDDY_CONFIG_DIR: join(home, ".workbuddy"),
    ZCODE_HOME: join(home, ".zcode"), CODEX_PLUS_STATE_DIR: join(home, ".codex-session-delete"), DSH_HOME: join(home, ".dsh"),
    XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"), QODER_CONFIG_DIR: join(home, ".qoder"),
    MSH_EXPERIMENTAL: "1", MSH_USER_DATA_DIR: profile, MSH_DISABLE_AUTO_DEPENDENCIES: "1", MSH_NOTIFICATION_FIXTURE: "1" };
  for (const [name, value] of Object.entries(overrides)) {
    for (const key of Object.keys(environment)) if (key.toUpperCase() === name.toUpperCase()) delete environment[key];
    environment[name] = value;
  }
  for (const key of Object.keys(environment)) if (["ELECTRON_RUN_AS_NODE", "NODE_PATH", "NODE_OPTIONS", "ZCODE_DATA_BASE_DIR", "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "OPENCODE_DB", "QODER_PROJECTS_DIR", "QODERCN_CONFIG_DIR"].includes(key.toUpperCase())) delete environment[key];
  child = spawn(experimentalExecutable(), [`--inspect=${mainPort}`, ".", `--remote-debugging-port=${rendererPort}`,
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`], { cwd: resolve("apps/desktop"), env: environment, windowsHide: true, stdio: "ignore" });
  main = await connect(mainPort, "main");
  await main.send("Runtime.enable");
  await main.evaluate(`(()=>{const original=globalThis.fetch;globalThis.fetch=(input,options)=>{
    const target=new URL(String(input&&typeof input==='object'&&'url' in input?input.url:input));
    if(target.origin===${quote(origin)})return original(input,options);
    if(target.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));
    return Promise.reject(new Error('V138 isolated fixture blocked a nonlocal request'));
  };return true})()`);
  renderer = await connect(rendererPort, "renderer");
  await renderer.send("Runtime.enable");
  await acceptPolicies();
  const setup = await renderer.evaluate(`(async()=>{
    for(const item of await window.mingshen.listMcpServers())if(item.enabled)await window.mingshen.setMcpServerEnabled(item.id,false);
    await window.mingshen.setModelRetrySettings({maxRetries:0});
    const saver=await window.mingshen.getTokenSaver();await window.mingshen.setTokenSaver({...saver.settings,enabled:false});
    const provider=await window.mingshen.createProvider({name:'V138 synthetic web download',baseUrl:${quote(`${origin}/v1`)},protocol:'openai_responses',authMode:'bearer',apiKey:${quote(syntheticKey)},keyLabel:'Synthetic',neverReveal:true});
    const configured=await window.mingshen.createModel({providerId:provider.id,modelId:'v138-download',displayName:'V138 download',contextWindow:128000,maxOutputTokens:4096,inputModalities:['text'],outputModalities:['text'],toolCalls:true,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    await window.mingshen.setProjectTrust(${quote(workspace)},true);
    return {providerId:provider.id,modelId:configured.models.find(item=>item.modelId==='v138-download').id};
  })()`);
  for (const mode of ["code", "work", "chat"]) {
    const session = await renderer.evaluate(`window.mingshen.createSession({title:${quote(`V138 ${mode} download`)},workspacePath:${mode === "chat" ? "null" : quote(workspace)},providerId:${quote(setup.providerId)},modelId:${quote(setup.modelId)},reasoningLevel:null,permissionMode:'full_access',executionMode:'host',agentMode:${quote(mode)}${mode === "chat" ? ",chatNetworkEnabled:true" : ""}})`);
    if (mode !== "chat") await renderer.evaluate(`window.mingshen.setProjectMemoryEnabled(${quote(session.id)},false)`);
    const sent = await renderer.evaluate(`window.mingshen.sendChat({sessionId:${quote(session.id)},text:${quote(`DOWNLOAD_FIXTURE_${mode.toUpperCase()}_PRIVATE`)}})`);
    await waitRun(session.id, sent.runId);
    const turns = requests.filter((entry) => entry.mode === mode && entry.stage === "private");
    assert.ok(turns.length, `No model requests for ${mode}`);
    const toolNames = (turns[0].body.tools || []).map((tool) => tool.name);
    assert.equal(toolNames.includes("web_download"), mode !== "chat", `${mode} download tool visibility`);
    assert.ok(turns.length >= 2, `${mode} did not continue after the download tool`);
    const messages = await renderer.evaluate(`window.mingshen.getSessionMessages(${quote(session.id)})`);
    const parts = messages.flatMap((message) => message.parts || []);
    assert.ok(parts.some((part) => part.type === "tool_call" && part.name === "web_download"));
    const failure = parts.find((part) => part.type === "tool_result" && part.callId === `download-${mode}-private` && part.isError === true);
    assert.ok(failure, `${mode} denial not recorded`);
    if (mode !== "chat") {
      assert.match(failure.output, /private|loopback|metadata|内网|回环|私有/i, `${mode} must reach the network policy, not fail schema validation`);
    } else {
      assert.match(failure.output, /CHAT_TOOL_DENIED/, "ChatAgent must reject a model-requested download");
    }
    assert.equal((await readdir(workspace)).includes(`blocked-${mode}.bin`), false);
    assert.deepEqual(targetRequests, [], "Private target was contacted");
    passed.push(`${mode}: tool catalog and loopback boundary verified`);
    console.log(`PASS ${passed.length}: ${mode}`);
    if (mode !== "chat") {
      const name = `rfc-${mode}.txt`, target = join(workspace, name);
      assert.equal((await readdir(workspace)).includes(name), false, "Public fixture output must start absent");
      const publicSent = await renderer.evaluate(`window.mingshen.sendChat({sessionId:${quote(session.id)},text:${quote(`DOWNLOAD_FIXTURE_${mode.toUpperCase()}_PUBLIC`)}})`);
      await waitRun(session.id, publicSent.runId);
      const publicTurns = requests.filter((entry) => entry.mode === mode && entry.stage === "public");
      assert.ok(publicTurns.length >= 2, `${mode} did not continue after the public download`);
      const publicMessages = await renderer.evaluate(`window.mingshen.getSessionMessages(${quote(session.id)})`);
      const publicParts = publicMessages.flatMap((message) => message.parts || []);
      const publicResult = publicParts.find((part) => part.type === "tool_result" && part.callId === `download-${mode}-public`);
      assert.ok(publicResult, `${mode} did not record a public download result`);
      if (publicResult.isError) {
        assert.equal((await readdir(workspace)).includes(name), false, "An unsuccessful download must not leave its destination file");
        publicChecks.push({ mode, status: "unverified", reason: publicResult.output });
        console.log(`UNVERIFIED ${mode} public download: ${publicResult.output}`);
      } else {
        const bytes = await readFile(target);
        assert.ok(bytes.length > 0 && bytes.length <= 25 * 1024 * 1024, `${mode}: unexpected file size`);
        const pathFromRoot = relative(await realpath(workspace), await realpath(target));
        assert.ok(pathFromRoot && !pathFromRoot.startsWith(`..${sep}`) && pathFromRoot !== ".." && !isAbsolute(pathFromRoot), `${mode}: output escaped the isolated workspace`);
        assert.match(bytes.subarray(0, 8_192).toString("utf8"), /HTTP Semantics|RFC 9110/i, `${mode}: response is not the RFC fixture`);
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        assert.equal(Number(/Bytes:\s*(\d+)/i.exec(publicResult.output)?.[1]), bytes.length, `${mode}: reported size differs`);
        assert.equal(/SHA-256:\s*([a-f\d]{64})/i.exec(publicResult.output)?.[1]?.toLowerCase(), sha256, `${mode}: reported SHA-256 differs`);
        const summary = publicParts.find((part) => part.type === "run_summary" && part.summary?.runId === publicSent.runId)?.summary;
        assert.ok(summary?.fileChanges?.some((change) => change.changeType === "created" && change.path.replaceAll("\\", "/").endsWith(name)), `${mode}: missing created FileChange`);
        publicChecks.push({ mode, status: "passed", bytes: bytes.length, sha256, fileChange: "created" });
        passed.push(`${mode}: public RFC bytes, size, SHA-256 and created FileChange verified`);
        console.log(`PASS ${passed.length}: ${mode} public RFC`);
      }
    }
  }
  assert.deepEqual(exceptions, []);
  assert.deepEqual(fixtureErrors, []);
  await stop();
  console.log(`Evidence: ${await result(true)}`);
} catch (error) {
  console.error(`Evidence: ${await result(false, error).catch(() => "unable to write evidence")}`);
  console.error(error);
  process.exitCode = 1;
} finally {
  await stop();
  server.closeAllConnections();
  if (server.listening) await new Promise((done) => server.close(done));
  const target = resolve(temporary);
  assert.ok(target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith("mingshen-v138-web-download-"), "Unsafe temporary cleanup path");
  await rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}
