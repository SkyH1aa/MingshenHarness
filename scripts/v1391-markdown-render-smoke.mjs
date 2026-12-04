import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { removeOwnedSmokeDirectory } from "./cleanup-desktop-smoke.mjs";
import { experimentalExecutable } from "./experimental-executable.mjs";
import { createOwnedWorkerDebugger } from "./owned-worker-debugger.mjs";
import {
  acceptPolicies,
  assertFixtureAppPath,
  freePort,
  isolatedEnvironment,
  pointerClick,
  sleep,
  waitFor,
} from "./desktop-smoke-fixture.mjs";

const keepFixture = process.argv.includes("--keep-fixture");
const temporary = await mkdtemp(join(tmpdir(), "mingshen-markdown-render-"));
const workspace = join(temporary, "workspace");
const filePath = join(workspace, "markdown-fixture.txt");
const fileText = "ISOLATED_MARKDOWN_FILE_CONTENT\n";
const evidence = resolve(".impeccable/review", `v1391-markdown-render-${Date.now()}`);
const version = JSON.parse(await readFile(resolve("package.json"), "utf8")).version;
const syntheticSecret = `markdown-fixture-${randomUUID()}`;
const passed = [];
const errors = [];
const serverErrors = [];
const cleanupErrors = [];
const metricSamples = [];
const captures = [];
const workerDebugger = { resumed: [] };
const execFileAsync = promisify(execFile);
const requireBase = JSON.stringify(resolve("apps/desktop/package.json"));
const expectedExecutable = experimentalExecutable();
const profile = resolve(temporary, "profile");
let child;
let childExited;
let main;
let renderer;
let identity;
let outcome;
let failure;
let heldResponse;
let requests = 0;
let completed = false;
let mainVerified = false;
let rendererVerified = false;
let temporaryRemoved = false;
let stage = "setup";
let metricsBeforeFenced;
let metricsAfterFenced;
let metricsBeforeRemount;
let metricsAfterRemount;
let startupVerified = false;
let pausedFrame;
let startupIdentity;
let networkGuardInstalled = false;
let workers;

const first = "## MARKDOWN_STREAM_HEADING\n\n- first item\n\n- sec";
const second = "ond item\n\nParagraph after list.\n\n```ts\nconst value = 2;\nconst marker = \"]: $$ <\";\n<img src=\"broken\" onerror=\"globalThis.__markdownXss=99\">\n\n";
const third = "console.log(value);\n```\n\nAfter code fence.\n\n";
const fourth = [
  "Inline formula $x^2$.",
  "",
  `Open this isolated file: ${filePath}`,
  "",
  "MARKDOWN_PATH_READY",
  "",
  "",
].join("\n");
const fifth = [
  '<img src="data:image/gif;base64,broken" onerror="globalThis.__markdownXss=1">',
  '<a href="javascript:globalThis.__markdownXss=2" onclick="globalThis.__markdownXss=3">unsafe link</a>',
  '<script>globalThis.__markdownXss=4</script>',
  '<iframe src="javascript:globalThis.__markdownXss=5"></iframe>',
  "",
  "MARKDOWN_HTML_READY",
  "",
  "",
].join("\n");
const sixth = [
  "$$",
  "a+b=c",
  "$$",
  "",
  "MARKDOWN_RENDER_COMPLETE",
].join("\n");
const source = first + second + third + fourth + fifth + sixth;
const expectedCode = 'const value = 2;\nconst marker = "]: $$ <";\n<img src="broken" onerror="globalThis.__markdownXss=99">\n\nconsole.log(value);\n';

async function ownedListener(port, wait = false) {
  assert.equal(process.platform, "win32", "This fixture requires Windows listener ownership verification");
  const deadline = Date.now() + (wait ? 45_000 : 0);
  for (;;) {
    const { stdout } = await execFileAsync("netstat.exe", ["-ano", "-p", "tcp"], {
      windowsHide: true, timeout: 10_000, maxBuffer: 8 * 1024 * 1024,
    });
    const owners = stdout.split(/\r?\n/).flatMap((line) => {
      const fields = line.trim().split(/\s+/);
      return fields[0]?.toUpperCase() === "TCP" && fields[1]?.endsWith(`:${port}`)
        && fields[2]?.endsWith(":0") && /^\d+$/.test(fields.at(-1) || "") ? [Number(fields.at(-1))] : [];
    });
    if (owners.length) {
      assert.ok(owners.every((pid) => pid === child.pid), `Port ${port} belongs to another process`);
      return;
    }
    if (Date.now() >= deadline || child.exitCode !== null) throw new Error(`Owned port ${port} is not listening`);
    await sleep(100);
  }
}

async function connectOwned(port, kind) {
  await ownedListener(port, true);
  let target;
  for (let attempt = 0; attempt < 450 && !target; attempt++) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) }).then((response) => response.json());
      target = targets.find((item) => item.webSocketDebuggerUrl && (kind === "main" ? item.type === "node"
        : item.type === "page" && /\/renderer\/index\.html(?:[?#]|$)/.test(item.url)));
    } catch {}
    if (!target) await sleep(100);
  }
  assert.ok(target, `Missing ${kind} debugger target`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  const events = new Map();
  const listeners = new Map();
  let resolveClosed;
  const closed = new Promise(done => { resolveClosed = done; });
  let sequence = 0;
  await new Promise((done, reject) => { socket.addEventListener("open", done, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  try { await ownedListener(port); }
  catch (error) { socket.close(); throw error; }
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    events.get(message.method)?.(message.params);
    for (const listener of listeners.get(message.method) ?? []) listener(message.params);
    if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === "Inspector.targetCrashed") errors.push(`${kind} target crashed`);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    message.error ? waiter.reject(new Error(message.error.message)) : waiter.done(message.result);
  });
  socket.addEventListener("close", () => {
    if (kind === "main") workers?.connectionClosed();
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error(`${kind} inspector closed`)); }
    pending.clear();
    resolveClosed();
  });
  const send = (method, params = {}) => new Promise((done, reject) => {
    if (socket.readyState !== WebSocket.OPEN) return reject(new Error(`${kind} inspector closed`));
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${kind} timeout: ${method}`)); }, 60_000);
    pending.set(id, { done, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  return { send, closed, onEvent(method, listener) {
    const active = listeners.get(method) ?? new Set();
    active.add(listener);
    listeners.set(method, active);
    return () => {
      active.delete(listener);
      if (!active.size) listeners.delete(method);
    };
  }, async evaluate(expression) {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }, waitEvent(method) { return new Promise((done, reject) => {
    const timer = setTimeout(() => { events.delete(method); reject(new Error(`Timed out: ${method}`)); }, 30_000);
    events.set(method, (value) => { clearTimeout(timer); events.delete(method); done(value); });
  }); }, close() { socket.close(); } };
}

function assertMainIdentity(actual) {
  assert.equal(actual.pid, child.pid);
  assert.equal(resolve(actual.executable).toLowerCase(), resolve(expectedExecutable).toLowerCase());
  assert.equal(resolve(actual.cwd).toLowerCase(), resolve("apps/desktop").toLowerCase());
  assert.ok(actual.argv.includes(`--mingshen-user-data=${profile}`));
  assert.ok(actual.argv.includes(`--user-data-dir=${profile}`));
}

async function verifyRenderer(oldMarker = null) {
  assert.ok(mainVerified, "Main identity must be verified before renderer binding");
  rendererVerified = false;
  const nonce = randomUUID();
  const script = `(()=>{if(${JSON.stringify(oldMarker)}!==null&&globalThis.__markdownOldDocument===${JSON.stringify(oldMarker)})return false;globalThis.__markdownFixtureNonce=${JSON.stringify(nonce)};return true})()`;
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline && !rendererVerified) {
    try {
      const injected = await main.evaluate(`(async()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
        const windows=BrowserWindow.getAllWindows().filter(win=>{if(win.isDestroyed()||win.webContents.isLoading())return false;
          const raw=win.webContents.getURL();if(!raw)return false;const u=new URL(raw);return u.pathname.endsWith('/renderer/index.html')&&!(u.searchParams.get('surface'))});
        if(windows.length!==1)return false;return windows[0].webContents.executeJavaScript(${JSON.stringify(script)});})()`);
      if (injected) rendererVerified = await renderer.evaluate(`globalThis.__markdownFixtureNonce===${JSON.stringify(nonce)}`);
    } catch (error) {
      if (!/context|navigat|destroyed|reload/i.test(String(error))) throw error;
    }
    if (!rendererVerified) await sleep(100);
  }
  assert.ok(rendererVerified, "Renderer nonce does not belong to the verified main process");
}

async function sampleMetrics(label) {
  assert.ok(rendererVerified, "Cannot sample an unverified renderer");
  const sample = await renderer.evaluate("window.__mingshenMarkdownMetrics");
  assert.ok(sample?.render && sample?.stream, "Markdown metrics getter is missing");
  assert.equal(sample.render.maxBytes, 4 * 1024 * 1024);
  assert.equal(sample.render.maxEntries, 128);
  assert.ok(sample.render.retainedTextBytes <= sample.render.maxBytes);
  assert.ok(sample.render.entries <= sample.render.maxEntries);
  metricSamples.push({ label, ...sample });
  return sample;
}

async function capture(name) {
  assert.ok(rendererVerified, "Refusing to capture an unverified renderer");
  const image = await renderer.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(join(evidence, `${name}.png`), Buffer.from(image.data, "base64"));
  captures.push(`${name}.png`);
}

function sendDelta(text) {
  assert.ok(heldResponse && !heldResponse.destroyed, "The fixture response must be open");
  heldResponse.write(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: text })}\n\n`);
}

const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    assert.equal(request.method, "POST");
    assert.equal(new URL(request.url ?? "/", "http://127.0.0.1").pathname, "/v1/responses");
    assert.equal(request.headers.authorization, `Bearer ${syntheticSecret}`);
    assert.equal(body.model, "markdown-render-fixture");
    assert.equal(heldResponse, undefined, "Only one response is expected");
    requests += 1;
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    heldResponse = response;
    sendDelta(first);
  } catch (error) {
    serverErrors.push(String(error.stack || error).replaceAll(syntheticSecret, "[redacted]"));
    if (!response.headersSent) response.writeHead(500, { "Content-Type": "text/plain" });
    response.end("Synthetic provider rejected the request.");
  }
});

async function waitForResponse() {
  const deadline = Date.now() + 45_000;
  while (!heldResponse && Date.now() < deadline) await sleep(80);
  assert.ok(heldResponse, "The application did not request the fixture response");
}

const live = ".message--streaming .message__content";
const saved = ".message--assistant:not(.message--streaming) .message__content";
const selector = (value) => JSON.stringify(value);

async function inspectContent(root) {
  return renderer.evaluate(`(()=>{
    const root=document.querySelector(${selector(root)});
    if(!root)return null;
    const clone=root.cloneNode(true);
    for(const slot of clone.querySelectorAll('.markdown-code-copy-slot'))slot.replaceChildren();
    const blocks=[...clone.querySelectorAll('.markdown-stream-block')];
    return {
      html:blocks.map(block=>block.innerHTML).join(''),
      list:[...root.querySelectorAll('ul > li')].map(item=>item.textContent.trim()),
      code:root.querySelector('pre code')?.textContent??null,
      inlineMath:Boolean(root.querySelector('.math-inline .katex')),
      blockMath:Boolean(root.querySelector('.math-block .katex-display')),
      fileLinks:[...root.querySelectorAll('a[data-mingshen-file]')].map(a=>a.dataset.mingshenFile),
      unsafeElements:[...root.querySelectorAll('script,iframe,object,embed,svg')]
        .filter(element=>!element.closest('.markdown-code-toolbar')).length,
      unsafeAttributes:[...root.querySelectorAll('*')].flatMap(element=>[...element.attributes]
        .filter(attribute=>/^on/i.test(attribute.name)||(/^(href|src)$/i.test(attribute.name)&&/^\\s*javascript:/i.test(attribute.value)))
        .map(attribute=>attribute.name+'='+attribute.value)),
      xss:globalThis.__markdownXss,
    };
  })()`);
}

async function assertSafeAndComplete(root) {
  const content = await inspectContent(root);
  assert.ok(content, `Missing Markdown content: ${root}`);
  assert.deepEqual(content.list, ["first item", "second item"]);
  assert.equal(content.code, expectedCode);
  assert.equal(content.inlineMath, true);
  assert.equal(content.blockMath, true);
  assert.ok(content.fileLinks.includes(filePath), `Missing file link: ${JSON.stringify(content.fileLinks)}`);
  assert.equal(content.unsafeElements, 0);
  assert.deepEqual(content.unsafeAttributes, []);
  assert.equal(content.xss, 0);
  return content;
}

async function openFile(root) {
  const target = `[...document.querySelectorAll(${selector(`${root} a[data-mingshen-file]`)})]`
    + `.find(a=>a.dataset.mingshenFile===${selector(filePath)})`;
  await waitFor(renderer, `Boolean((${target})?.getClientRects().length)`);
  await renderer.evaluate(`(()=>{(${target}).scrollIntoView({block:'nearest',inline:'nearest'});return true})()`);
  await renderer.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
  // A wrapped inline link's union-box center can fall between its actual fragments.
  const geometry = await renderer.evaluate(`(()=>{
    const element=${target};
    const fragments=[...element.getClientRects()].map(r=>({left:r.left,right:r.right,top:r.top,bottom:r.bottom}));
    for(const rect of fragments){
      const left=Math.max(0,rect.left),right=Math.min(innerWidth,rect.right);
      const top=Math.max(0,rect.top),bottom=Math.min(innerHeight,rect.bottom);
      if(right<=left||bottom<=top)continue;
      const x=(left+right)/2,y=(top+bottom)/2,hit=document.elementFromPoint(x,y);
      if(hit&&(hit===element||element.contains(hit)))return {point:{x,y},fragments};
    }
    return {point:null,fragments};
  })()`);
  assert.ok(geometry.point, `File link has no hit-tested visible fragment: ${JSON.stringify(geometry)}`);
  const { x, y } = geometry.point;
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
  await renderer.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
  await waitFor(renderer, `document.querySelector('.workspace-panel .editor-textarea')?.value===${selector(fileText)}`);
  assert.equal(await renderer.evaluate("document.querySelector('.inspector-host')?.hidden"), false);
}

try {
  await Promise.all([mkdir(workspace, { recursive: true }), mkdir(evidence, { recursive: true })]);
  await writeFile(filePath, fileText);
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  const env = await isolatedEnvironment(temporary);
  const mainPort = await freePort();
  let rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  child = spawn(expectedExecutable, [
    `--inspect-brk=${mainPort}`,
    ".",
    `--remote-debugging-port=${rendererPort}`,
    `--mingshen-user-data=${profile}`,
    `--user-data-dir=${profile}`,
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
    "--proxy-server=http://127.0.0.1:1",
    "--proxy-bypass-list=127.0.0.1",
    "--disable-background-networking",
  ], { cwd: resolve("apps/desktop"), env, windowsHide: true, stdio: "ignore" });
  childExited = new Promise((done) => {
    child.once("error", (error) => done({ error: String(error) }));
    child.once("exit", (code, signal) => done({ code, signal }));
  });
  stage = "owned startup and network isolation";
  main = await connectOwned(mainPort, "main");
  const paused = main.waitEvent("Debugger.paused");
  paused.catch(() => {});
  await main.send("Debugger.enable");
  await main.send("Runtime.runIfWaitingForDebugger");
  pausedFrame = (await paused).callFrames[0].callFrameId;
  const startup = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrame, returnByValue: true, expression:
    `(()=>{const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:app.getAppPath(),userData:app.getPath('userData')}})()` });
  assert.ok(!startup.exceptionDetails, "Could not read paused startup identity");
  startupIdentity = startup.result.value;
  assertMainIdentity(startupIdentity);
  assertFixtureAppPath(startupIdentity.appPath, expectedExecutable, resolve("apps/desktop"), "paused-loader");
  const isolatedStartupPath = resolve(startupIdentity.userData).toLowerCase();
  assert.ok(isolatedStartupPath.startsWith(`${resolve(temporary)}${sep}`.toLowerCase()), "Startup userData must be isolated");
  startupVerified = true;
  const allowedOrigin = `http://127.0.0.1:${server.address().port}`;
  const guarded = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrame, returnByValue: true, expression: `(()=>{
    if(process.pid!==${child.pid})throw new Error('Inspector ownership changed');
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const originalFetch=globalThis.fetch;globalThis.__markdownBlockedFetches=0;
    globalThis.fetch=(input,options)=>{const url=new URL(input instanceof Request?input.url:String(input));
      if(url.origin===${selector(allowedOrigin)})return originalFetch(input,options);
      if(url.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));
      globalThis.__markdownBlockedFetches++;return Promise.reject(new Error('Markdown fixture blocks non-loopback network'));};
    const builtin=process.getBuiltinModule.bind(process),net=builtin('net'),originalConnect=net.Socket.prototype.connect;
    net.Socket.prototype.connect=function(...input){
      const args=Array.isArray(input[0])?input[0]:input,value=args[0];
      const options=typeof value==='object'&&value!==null?value:{port:value,host:args[1]};
      if(String(options.host||options.hostname)!=='127.0.0.1'||Number(options.port)!==${server.address().port})
        throw new Error('Markdown fixture blocks non-loopback socket');
      return originalConnect.apply(this,input);
    };
    const deny=()=>{throw new Error('Markdown fixture blocks network')};builtin('tls').connect=deny;
    for(const name of ['dns','dns/promises']){const value=builtin(name);for(const key of Object.keys(value))
      if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny}
    builtin('module').syncBuiltinESMExports();
    electron.app.on('session-created',session=>session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(details,callback)=>callback({cancel:new URL(details.url).origin!==${selector(allowedOrigin)}})));
    return true;})()` });
  assert.ok(!guarded.exceptionDetails && guarded.result.value, "Could not install the owned startup network guard");
  networkGuardInstalled = true;
  workers = createOwnedWorkerDebugger({
    client: main,
    verify: () => {
      assert.ok(startupVerified && networkGuardInstalled, "Worker resume requires verified isolated startup");
      assertMainIdentity(startupIdentity);
      assertFixtureAppPath(startupIdentity.appPath, expectedExecutable, resolve("apps/desktop"), "paused-loader");
      assert.ok(resolve(startupIdentity.userData).toLowerCase().startsWith(`${resolve(temporary)}${sep}`.toLowerCase()));
    },
    receipt: workerDebugger,
    onFailure: error => errors.push(`Owned Worker debugger: ${String(error)}`),
  });
  await workers.enable();
  await main.send("Debugger.resume");
  pausedFrame = undefined;
  await main.send("Debugger.disable");
  await ownedListener(rendererPort, true);
  identity = await main.evaluate(`(()=>{const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,userData:app.getPath('userData'),appPath:app.getAppPath()}})()`);
  assertMainIdentity(identity);
  assert.equal(resolve(identity.userData).toLowerCase(), profile.toLowerCase());
  assertFixtureAppPath(identity.appPath, expectedExecutable, resolve("apps/desktop"), "application");
  mainVerified = true;
  renderer = await connectOwned(rendererPort, "renderer");
  await verifyRenderer();
  await renderer.send("Runtime.enable");
  await renderer.send("Page.enable");
  await renderer.send("Page.bringToFront");
  await waitFor(renderer, "Boolean(window.mingshen?.getAppInfo)");
  identity.version = await renderer.evaluate("window.mingshen.getAppInfo().then(info=>info.version)");
  assert.equal(identity.version, version);
  stage = "first-run agreements";
  await acceptPolicies(renderer);
  passed.push("The owned isolated renderer accepted all three agreements through pointer input.");
  const fixture = await renderer.evaluate(`(async()=>{
    const provider=await window.mingshen.createProvider({name:'Markdown fixture',
      baseUrl:${selector(`http://127.0.0.1:${server.address().port}/v1`)},protocol:'openai_responses',
      authMode:'bearer',apiKey:${selector(syntheticSecret)},keyLabel:'Fixture',neverReveal:true});
    const model=await window.mingshen.createModel({providerId:provider.id,modelId:'markdown-render-fixture',
      displayName:'Markdown fixture',contextWindow:128000,maxOutputTokens:4096,inputModalities:['text'],
      toolCalls:false,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    for(const mcp of await window.mingshen.listMcpServers())if(mcp.enabled)await window.mingshen.setMcpServerEnabled(mcp.id,false);
    const session=await window.mingshen.createSession({title:'Markdown rendering fixture',workspacePath:${selector(workspace)},
      providerId:provider.id,modelId:model.models[0].id,reasoningLevel:null,permissionMode:'request_approval'});
    const other=await window.mingshen.createSession({title:'Markdown cache remount',workspacePath:${selector(workspace)},
      providerId:provider.id,modelId:model.models[0].id,reasoningLevel:null,permissionMode:'request_approval'});
    await window.mingshen.setProjectMemoryEnabled(session.id,false);
    return {session,other,memoryEnabled:(await window.mingshen.getProjectMemory(session.id)).enabled};
  })()`);
  assert.equal(fixture.memoryEnabled, false, "The single-response Markdown fixture must not request an unrelated project-memory summary");
  const { session, other } = fixture;
  const reloadMarker = randomUUID();
  await renderer.evaluate(`globalThis.__markdownOldDocument=${selector(reloadMarker)};true`);
  await renderer.send("Page.reload");
  await verifyRenderer(reloadMarker);
  await waitFor(renderer, "Boolean(document.querySelector('.session-group__header'))");
  const row = `[data-session-id="${session.id}"] .session-row`;
  const targetGroup = `Array.from(document.querySelectorAll('.session-group')).find(group=>group.dataset.workspaceKey?.replaceAll('\\\\','/').toLowerCase()===${selector(workspace.replaceAll("\\", "/").toLowerCase())})?.querySelector('.session-group__header')`;
  await waitFor(renderer, `Boolean(${targetGroup})`);
  if (await renderer.evaluate(`(${targetGroup})?.getAttribute('aria-expanded')==='false'`)) {
    await pointerClick(renderer, targetGroup);
  }
  await waitFor(renderer, `Boolean(document.querySelector(${selector(row)})?.getClientRects().length)`);
  if (!(await renderer.evaluate(`Boolean(document.querySelector(${selector(`${row}.session-row--selected`)}))`))) {
    await pointerClick(renderer, `document.querySelector(${selector(row)})`);
    await waitFor(renderer, `Boolean(document.querySelector(${selector(`${row}.session-row--selected`)}))`);
  }
  await renderer.evaluate("globalThis.__markdownXss=0;true");
  await sampleMetrics("before-stream");
  stage = "incremental fenced Markdown";
  const run = await renderer.evaluate(`window.mingshen.sendChat({sessionId:${selector(session.id)},text:'Render the fixture response.'})`);
  await waitForResponse();
  await waitFor(renderer, `document.querySelector(${selector(live)})?.textContent.includes('first item')`);
  await waitFor(renderer, `document.querySelector(${selector(live)})?.querySelector('h2')?.textContent==='MARKDOWN_STREAM_HEADING'`);
  await renderer.evaluate(`globalThis.__markdownStableHeading=document.querySelector(${selector(`${live} h2`)});true`);
  metricsBeforeFenced = await sampleMetrics("after-first-heading");

  sendDelta(second);
  await waitFor(renderer, `document.querySelector(${selector(live)})?.textContent.includes('const value = 2;')`);
  assert.equal(await renderer.evaluate(`globalThis.__markdownStableHeading===document.querySelector(${selector(`${live} h2`)})`), true,
    "Appending to a later block must retain the existing heading DOM node");
  assert.deepEqual((await inspectContent(live)).list, ["first item", "second item"]);
  passed.push("A list split across deltas renders as one list while an earlier closed block retains its DOM node.");

  sendDelta(third);
  await waitFor(renderer, `document.querySelector(${selector(live)})?.textContent.includes('After code fence.')`);
  assert.equal((await inspectContent(live)).code, expectedCode);
  assert.equal(await renderer.evaluate(`Boolean(document.querySelector(${selector(`${live} .markdown-code-toolbar .copy-control > button`)}))`), true);
  assert.equal(await renderer.evaluate(`globalThis.__markdownStableHeading===document.querySelector(${selector(`${live} h2`)})`), true);
  metricsAfterFenced = await sampleMetrics("after-special-fenced-code");
  assert.equal(metricsAfterFenced.stream.fullDocumentFallbacks, metricsBeforeFenced.stream.fullDocumentFallbacks,
    "Fence contents <, ]: and $$ must not trigger a full-document fallback");
  assert.ok(metricsAfterFenced.stream.stableBlockReuses > metricsBeforeFenced.stream.stableBlockReuses);
  passed.push("Special fenced code remains literal, preserves the heading node, and increments stable-block reuse without full-document fallback.");

  sendDelta(fourth);
  await waitFor(renderer, `document.querySelector(${selector(live)})?.textContent.includes('MARKDOWN_PATH_READY')`);
  const partial = await inspectContent(live);
  assert.equal(partial.inlineMath, true);
  assert.ok(partial.fileLinks.includes(filePath), `Missing file link: ${JSON.stringify(partial.fileLinks)}`);
  assert.equal(await renderer.evaluate(`globalThis.__markdownStableHeading===document.querySelector(${selector(`${live} h2`)})`), true);
  await openFile(live);
  passed.push("A cached incremental response renders inline math and opens the local-file link in the workspace.");
  await pointerClick(renderer, "document.querySelector('.workspace-panel__header button[aria-label=\"关闭工作区\"]')");
  await waitFor(renderer, "document.querySelector('.inspector-host')?.hidden===true");
  await capture("incremental-stable-blocks");

  stage = "raw HTML fallback and sanitization";
  sendDelta(fifth);
  await waitFor(renderer, `document.querySelector(${selector(live)})?.textContent.includes('MARKDOWN_HTML_READY')`);
  const afterUnsafe = await sampleMetrics("after-raw-html-before-display-math");
  assert.ok(afterUnsafe.stream.fullDocumentFallbacks > metricsAfterFenced.stream.fullDocumentFallbacks,
    "Actual raw HTML must take the full-document fallback path before display math is appended");
  const unsafeContent = await inspectContent(live);
  assert.equal(unsafeContent.unsafeElements, 0);
  assert.deepEqual(unsafeContent.unsafeAttributes, []);
  assert.equal(unsafeContent.xss, 0);
  sendDelta(sixth);
  await waitFor(renderer, `document.querySelector(${selector(live)})?.textContent.includes('MARKDOWN_RENDER_COMPLETE')`);
  await sleep(200);
  const liveContent = await assertSafeAndComplete(live);
  await sampleMetrics("after-display-math");
  passed.push("The live DOM renders display math and removes scripts, frames, event attributes and javascript URLs.");

  heldResponse.end(`data: ${JSON.stringify({ type: "response.completed", response: {
    status: "completed", usage: { input_tokens: 10, output_tokens: 100, total_tokens: 110 },
  } })}\n\n`);
  await waitFor(renderer, `window.mingshen.getSessionRunState(${selector(session.id)})
    .then(state=>state?.runId===${selector(run.runId)}&&state.status==='completed')`, 60_000);
  await waitFor(renderer, `document.querySelector(${selector(saved)})?.textContent.includes('MARKDOWN_RENDER_COMPLETE')`);
  await sleep(200);
  const savedContent = await assertSafeAndComplete(saved);
  await sampleMetrics("after-completion");
  assert.equal(savedContent.html, liveContent.html, "Completed rendering must match the complete live rendering");
  const messages = await renderer.evaluate(`window.mingshen.getSessionMessages(${selector(session.id)})`);
  assert.ok(messages.some((message) => message.role === "assistant" && message.parts.some(
    (part) => part.type === "text" && part.text === source,
  )), "Persisted message must contain the complete original Markdown");
  await openFile(saved);
  await pointerClick(renderer, "document.querySelector('.workspace-panel__header button[aria-label=\"关闭工作区\"]')");
  await waitFor(renderer, "document.querySelector('.inspector-host')?.hidden===true");
  passed.push("The persisted response retains the original Markdown; its sanitized completed DOM matches the live DOM and its local-file link opens the fixture.");
  stage = "warm-cache remount";
  const otherRow = `[data-session-id="${other.id}"] .session-row`;
  await waitFor(renderer, `Boolean(document.querySelector(${selector(otherRow)}))`);
  await pointerClick(renderer, `document.querySelector(${selector(otherRow)})`);
  await waitFor(renderer, `!document.querySelector(${selector(saved)})?.textContent.includes('MARKDOWN_RENDER_COMPLETE')`);
  metricsBeforeRemount = await sampleMetrics("before-warm-remount");
  await pointerClick(renderer, `document.querySelector(${selector(row)})`);
  await waitFor(renderer, `document.querySelector(${selector(saved)})?.textContent.includes('MARKDOWN_RENDER_COMPLETE')`);
  await assertSafeAndComplete(saved);
  metricsAfterRemount = await sampleMetrics("after-warm-remount");
  assert.ok(metricsAfterRemount.render.hits > metricsBeforeRemount.render.hits, "A genuinely remounted saved response must hit the renderer-local sanitized-HTML LRU");
  passed.push("Unmounting and reopening the saved response increases the sanitized-HTML LRU hit counter while staying within its byte and entry bounds.");
  await capture("completed-warm-cache");
  await workers.assertHealthy();
  assert.equal(requests, 1);
  assert.deepEqual(serverErrors, []);
  assert.deepEqual(errors, []);
  completed = true;
} catch (error) {
  failure = String(error.stack || error).replaceAll(syntheticSecret, "[redacted]");
  console.error(failure);
  process.exitCode = 1;
  if (rendererVerified) await capture("failure").catch((captureError) => cleanupErrors.push(`Failure screenshot: ${String(captureError)}`));
} finally {
  if (heldResponse && !heldResponse.writableEnded) heldResponse.destroy();
  const cleanupFailure = (error) => {
    cleanupErrors.push(String(error.stack || error));
    failure ??= String(error.stack || error);
    process.exitCode = 1;
  };
  try { await workers?.assertHealthy(); } catch (error) { cleanupFailure(error); }
  if (child?.exitCode === null && child.signalCode === null) {
    let requested = false;
    if (rendererVerified) {
      try { await renderer.evaluate('setTimeout(()=>{void window.mingshen.desktopAction("quit")},100);true'); requested = true; }
      catch {}
    }
    if (!requested && mainVerified) {
      try {
        assert.equal(await main.evaluate("process.pid"), child.pid);
        await main.evaluate(`setTimeout(()=>process.getBuiltinModule('module').createRequire(${requireBase})('electron').app.quit(),100);true`);
        requested = true;
      } catch (error) { cleanupFailure(error); }
    }
    if (!requested && startupVerified && pausedFrame) {
      try {
        const recheck = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrame, returnByValue: true, expression:
          `(()=>{const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:app.getAppPath(),userData:app.getPath('userData')}})()` });
        assert.ok(!recheck.exceptionDetails, "Could not recheck paused cleanup identity");
        assertMainIdentity(recheck.result.value);
        assertFixtureAppPath(recheck.result.value.appPath, expectedExecutable, resolve("apps/desktop"), "paused-loader");
        assert.ok(resolve(recheck.result.value.userData).toLowerCase().startsWith(`${resolve(temporary)}${sep}`.toLowerCase()), "Paused cleanup userData must remain isolated");
        const result = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrame, returnByValue: true, expression: `(()=>{
          if(process.pid!==${child.pid})throw new Error('Startup ownership changed');
          const app=process.getBuiltinModule('module').createRequire(${requireBase})('electron').app;
          globalThis.fetch=()=>Promise.reject(new Error('Closing isolated fixture'));
          process.getBuiltinModule('net').Socket.prototype.connect=()=>{throw new Error('Closing isolated fixture')};
          app.on('session-created',session=>session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
          setTimeout(()=>app.quit(),100);return true})()` });
        assert.ok(!result.exceptionDetails && result.result.value);
        await main.send("Debugger.resume");
        requested = true;
      } catch (error) { cleanupFailure(error); }
    }
    if (!requested && startupVerified && !pausedFrame) {
      try {
        await main.evaluate(`(()=>{
          if(process.pid!==${child.pid}||process.execPath.toLowerCase()!==${selector(expectedExecutable.toLowerCase())}
            ||process.cwd().toLowerCase()!==${selector(resolve("apps/desktop").toLowerCase())}
            ||!process.argv.includes(${selector(`--mingshen-user-data=${profile}`)})
            ||!process.argv.includes(${selector(`--user-data-dir=${profile}`)}))throw new Error('Startup ownership changed');
          const app=process.getBuiltinModule('module').createRequire(${requireBase})('electron').app;
          if(app.getAppPath().toLowerCase()!==${selector(resolve("apps/desktop").toLowerCase())})throw new Error('Application path changed');
          setTimeout(()=>app.quit(),100);return true})()`);
        requested = true;
      } catch (error) { cleanupFailure(error); }
    }
    if (!requested) cleanupFailure(new Error("No verified owned application was available for normal quit; the process and fixture remain untouched"));
  }
  const shutdownDeadline = Date.now() + 40_000;
  renderer?.close();
  main?.close();
  if (child) {
    outcome = await new Promise((done) => {
      const timer = setTimeout(() => done(null), Math.max(0, shutdownDeadline - Date.now()));
      childExited.then((value) => { clearTimeout(timer); done(value); });
    });
    if (!outcome) {
      child.unref();
      outcome = { error: "Natural exit timed out; retained the owned process and fixture", stillRunning: true };
    }
    if (outcome.code !== 0 || outcome.signal || outcome.error || outcome.stillRunning) {
      cleanupFailure(new Error(`Abnormal fixture exit: ${JSON.stringify(outcome)}`));
    }
  }
  for (const client of [renderer, main]) {
    if (!client) continue;
    const closed = await new Promise(done => {
      const timer = setTimeout(() => done(false), Math.max(0, shutdownDeadline - Date.now()));
      client.closed.then(() => { clearTimeout(timer); done(true); });
    });
    if (!closed) cleanupFailure(new Error("Owned inspector did not close within the application shutdown deadline"));
  }
  try {
    server.closeAllConnections();
    if (server.listening) await new Promise((done, reject) => server.close((error) => error ? reject(error) : done()));
  } catch (error) { cleanupFailure(error); }
  try { await workers?.assertHealthy(); } catch (error) { cleanupFailure(error); }
  if (errors.length && !failure) cleanupFailure(new Error("The owned application reported runtime errors"));
  if (serverErrors.length && !failure) cleanupFailure(new Error("The isolated Markdown provider reported errors"));
  if (!keepFixture && completed && process.exitCode !== 1 && outcome?.code === 0 && !outcome.signal) {
    try {
      await removeOwnedSmokeDirectory(temporary, "mingshen-markdown-render-");
      temporaryRemoved = true;
    } catch (error) { cleanupFailure(error); }
  }
  await mkdir(evidence, { recursive: true });
  await writeFile(join(evidence, "result.json"), JSON.stringify({
    success: completed && process.exitCode !== 1,
    version,
    identity,
    startupIdentity,
    stage,
    startupVerified, mainVerified, rendererVerified, networkGuardInstalled, workerDebugger,
    outcome,
    temporaryRemoved, keepFixture, retainedTemporary: temporaryRemoved ? null : temporary,
    passed,
    requests,
    errors,
    serverErrors,
    cleanupErrors, metricSamples, captures,
    metricInterpretation: "stableBlockReuses counts stream splitting reuse and heading identity observes retained DOM. Neither is an actual React render count. render.hits counts sanitized-HTML LRU reuse; the remount comparison deliberately unmounts the saved response first.",
    failure,
    boundaries: [
      "Synthetic isolated workspace, profile and loopback provider; no real history or credentials.",
      "Automatic project-memory summarization is disabled and read back before the single Markdown response; memory generation is not under test.",
      "Tests actual source Electron DOM and file preview, not an installed package or every Markdown input.",
    ],
  }, null, 2));
  console.log(`Evidence: ${join(evidence, "result.json")}`);
}
