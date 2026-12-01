import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createPortServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { experimentalExecutable } from "./experimental-executable.mjs";

const temporary = await mkdtemp(join(tmpdir(), "mingshen-v138-selection-"));
const home = join(temporary, "home");
const profile = join(temporary, "profile");
const workspace = join(temporary, "workspace");
const evidence = resolve(".impeccable/review", `v138-selection-workflow-${Date.now()}`);
const syntheticSecret = `v138-synthetic-${randomUUID()}`;
const passes = [];
const screenshots = [];
const measurements = [];
const requests = [];
const exceptions = [];
const fixtureErrors = [];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const quote = JSON.stringify;
let child;
let main;
let renderer;
let origin;
let heldResponse;

const fixtureMarkdown = [
  "V138_SELECTION_START alpha **bold** and `inline` V138_SELECTION_END.",
  "",
  "```text",
  "V138_CODE_BLOCK_ONLY",
  "```",
  "",
  ...Array.from({ length: 28 }, (_, index) => `V138_SCROLL_PARAGRAPH_${String(index).padStart(2, "0")} is an isolated fixture line.\n`),
].join("\n");

function finish(response, text, output = [], reasoning = "") {
  if (response.destroyed) return;
  if (!response.headersSent) response.writeHead(200, { "Content-Type": "text/event-stream" });
  if (reasoning)
    response.write(`data: ${quote({ type: "response.reasoning_summary_text.delta", delta: reasoning })}\n\n`);
  if (text) response.write(`data: ${quote({ type: "response.output_text.delta", delta: text })}\n\n`);
  response.end(`data: ${quote({ type: "response.completed", response: {
    status: "completed", output, usage: { input_tokens: 120, output_tokens: 30, total_tokens: 150 },
  } })}\n\n`);
}

const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    assert.equal(request.method, "POST");
    assert.equal(new URL(request.url ?? "/", "http://127.0.0.1").pathname, "/v1/responses");
    assert.equal(request.headers.authorization, `Bearer ${syntheticSecret}`);
    assert.equal(body.model, "v138-selection-fixture");
    const input = body.input ?? [];
    assert.ok(Array.isArray(input));
    const userItems = input.filter((item) => item.role === "user");
    const currentUser = userItems.map((item) => quote(item.content ?? "")).findLast((content) =>
      ["V138_SIDE_QUESTION", "V138_HOLD_MAIN", "V138_SEED_MARKDOWN"].some((marker) => content.includes(marker))) ?? "";
    const calls = input.filter((item) => item.type === "function_call");
    const marker = currentUser.includes("V138_SIDE_QUESTION") ? "side"
      : currentUser.includes("V138_HOLD_MAIN") ? "hold"
        : currentUser.includes("V138_SEED_MARKDOWN") ? "seed" : "unknown";
    requests.push({ marker, model: body.model, calls: calls.map((call) => call.name),
      userText: currentUser, toolNames: (body.tools ?? []).map((tool) => tool.name), at: Date.now() });
    if (marker === "seed") return finish(response, fixtureMarkdown);
    if (marker === "side") return finish(response, "V138_SIDE_REPLY with **Markdown**.");
    if (marker === "hold" && !calls.some((call) => call.name === "read_file")) {
      return finish(response, "", [
        { type: "function_call", call_id: "v138-read-one", name: "read_file", arguments: quote({ path: "one.txt" }) },
        { type: "function_call", call_id: "v138-read-two", name: "read_file", arguments: quote({ path: "two.txt" }) },
      ], "V138_WORKFLOW_REASONING: inspect both isolated files.");
    }
    if (marker === "hold") {
      assert.equal(heldResponse, undefined, "Only one main response may be held");
      const outputs = quote(input.filter((item) => item.type === "function_call_output"));
      assert.ok(outputs.includes("V138_FILE_ONE") && outputs.includes("V138_FILE_TWO"), "Both real file reads must reach the model");
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(`data: ${quote({ type: "response.output_text.delta", delta: "V138_MAIN_STREAMING while side chat is open." })}\n\n`);
      heldResponse = response;
      return;
    }
    throw new Error("Unexpected synthetic provider request");
  } catch (error) {
    fixtureErrors.push(String(error.stack || error).replaceAll(syntheticSecret, "[redacted]"));
    if (!response.headersSent) response.writeHead(500, { "Content-Type": "text/plain" });
    response.end("Synthetic provider rejected the request.");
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
      const targets = await fetch(`http://127.0.0.1:${port}/json`).then((response) => response.json());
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
  const send = (method, params = {}) => new Promise((done, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 60_000);
    pending.set(id, { done, reject, timer });
    socket.send(quote({ id, method, params }));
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

async function until(expression, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (await renderer.evaluate(expression)) return; }
    catch (error) { if (!/context|navigat|destroyed|reload/i.test(String(error))) throw error; }
    await sleep(80);
  }
  throw new Error(`Timed out waiting for: ${expression}`);
}

async function untilHost(predicate, description, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(80);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

const api = (name, ...args) => renderer.evaluate(`window.mingshen.${name}(${args.map(quote).join(",")})`);

async function click(selector, index = 0) {
  const target = `document.querySelectorAll(${quote(selector)})[${index}]`;
  await until(`Boolean(${target}?.getClientRects().length&&!${target}.disabled)`);
  const point = await renderer.evaluate(`(()=>{const element=${target};
    element.scrollIntoView({block:'nearest',inline:'nearest'});const rect=element.getBoundingClientRect();
    const x=rect.left+rect.width/2,y=rect.top+rect.height/2,hit=document.elementFromPoint(x,y);
    return {x,y,reachable:Boolean(hit&&(hit===element||element.contains(hit)))};})()`);
  assert.equal(point.reachable, true, `Control is not pointer-reachable: ${selector}`);
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none", buttons: 0 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", buttons: 0, clickCount: 1 });
}

async function fill(selector, text) {
  await until(`Boolean(document.querySelector(${quote(selector)})?.getClientRects().length)`);
  await renderer.evaluate(`(()=>{const element=document.querySelector(${quote(selector)});element.focus();element.select();return true})()`);
  if (text) await renderer.send("Input.insertText", { text });
  else {
    await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  }
  await until(`document.querySelector(${quote(selector)})?.value===${quote(text)}`);
}

async function append(selector, text) {
  await until(`Boolean(document.querySelector(${quote(selector)})?.getClientRects().length)`);
  await renderer.evaluate(`(()=>{const element=document.querySelector(${quote(selector)});element.focus();
    element.setSelectionRange(element.value.length,element.value.length);return true})()`);
  await renderer.send("Input.insertText", { text });
}

async function capture(name, selector) {
  await renderer.send("Page.bringToFront");
  await renderer.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
  const geometry = await renderer.evaluate(`(()=>{const clip=element=>{const r=element.getBoundingClientRect();
    let left=Math.max(0,r.left),right=Math.min(innerWidth,r.right),top=Math.max(0,r.top),bottom=Math.min(innerHeight,r.bottom);
    for(let parent=element.parentElement;parent;parent=parent.parentElement){const s=getComputedStyle(parent),p=parent.getBoundingClientRect();
      if(['auto','scroll','hidden','clip'].includes(s.overflowX)){left=Math.max(left,p.left);right=Math.min(right,p.right)}
      if(['auto','scroll','hidden','clip'].includes(s.overflowY)){top=Math.max(top,p.top);bottom=Math.min(bottom,p.bottom)}}
    return {left,right,top,bottom,width:Math.max(0,right-left),height:Math.max(0,bottom-top)}};
    const target=document.querySelector(${quote(selector)});
    const controls=target?[...target.querySelectorAll('button,input,textarea,select')].map((element,index)=>({
      id:element.dataset.testid||element.getAttribute('aria-label')||String(index),rect:clip(element)}))
      .filter(item=>item.rect.width>2&&item.rect.height>2):[];
    const overlaps=[];for(let i=0;i<controls.length;i++)for(let j=i+1;j<controls.length;j++){
      const a=controls[i].rect,b=controls[j].rect;
      if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1)
        overlaps.push([controls[i].id,controls[j].id]);}
    return {name:${quote(name)},width:innerWidth,height:innerHeight,documentWidth:document.documentElement.scrollWidth,
      bodyWidth:document.body.scrollWidth,target:target?clip(target):null,controls,overlaps};})()`);
  assert.ok(geometry.target?.width > 0 && geometry.target?.height > 0, `${name}: target is not visible`);
  assert.ok(geometry.documentWidth <= geometry.width + 1 && geometry.bodyWidth <= geometry.width + 1, `${name}: horizontal overflow`);
  assert.deepEqual(geometry.overlaps, [], `${name}: visible controls overlap`);
  measurements.push(geometry);
  const image = await renderer.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  const path = join(evidence, `${name}.png`);
  await writeFile(path, Buffer.from(image.data, "base64"));
  screenshots.push(path);
}

async function inspectMainAccess(name) {
  const access = await renderer.evaluate(`(()=>{
    const inspect=selector=>{const element=document.querySelector(selector);if(!element)return null;
      const r=element.getBoundingClientRect();let left=Math.max(0,r.left),right=Math.min(innerWidth,r.right),
        top=Math.max(0,r.top),bottom=Math.min(innerHeight,r.bottom);
      for(let parent=element.parentElement;parent;parent=parent.parentElement){
        const s=getComputedStyle(parent),p=parent.getBoundingClientRect();
        if(['auto','scroll','hidden','clip'].includes(s.overflowX)){left=Math.max(left,p.left);right=Math.min(right,p.right)}
        if(['auto','scroll','hidden','clip'].includes(s.overflowY)){top=Math.max(top,p.top);bottom=Math.min(bottom,p.bottom)}}
      const belongs=hit=>Boolean(hit&&(hit===element||element.contains(hit)));
      const describe=hit=>hit?{tag:hit.tagName.toLowerCase(),testId:hit.getAttribute('data-testid'),
        className:typeof hit.className==='string'?hit.className.slice(0,160):''}:null;
      const cx=(left+right)/2,cy=(top+bottom)/2,center=document.elementFromPoint(cx,cy);
      let longestReachable=0;
      for(const fraction of [0.25,0.5,0.75]){let run=0;const y=top+(bottom-top)*fraction;
        for(let x=left+4;x<right;x+=8){if(belongs(document.elementFromPoint(x,y))){run+=8;longestReachable=Math.max(longestReachable,run)}else run=0}}
      return {rect:{left,right,top,bottom,width:Math.max(0,right-left),height:Math.max(0,bottom-top)},
        center:{x:cx,y:cy,reachable:belongs(center),hit:describe(center)},longestReachable};};
    return {name:${quote(name)},reader:inspect('.conversation-scroll'),composer:inspect('[data-testid=chat-composer-input]')};})()`);
  measurements.push(access);
  for (const target of ["reader", "composer"]) {
    assert.ok(access[target]?.rect.width > 0 && access[target]?.rect.height > 0, `${name}: main ${target} is not visible`);
    assert.ok(access[target].longestReachable >= 80, `${name}: main ${target} has less than 80px of pointer-reachable width`);
  }
}

async function verifyComposerRestored() {
  await click("[data-testid=chat-composer-input]");
  assert.equal(await renderer.evaluate('document.activeElement===document.querySelector("[data-testid=chat-composer-input]")'), true,
    "Closing the side chat must restore a focusable main composer");
}

async function dragText(startSelector, first, endSelector, last) {
  await until(`Boolean(document.querySelector(${quote(startSelector)})&&document.querySelector(${quote(endSelector)}))`);
  await renderer.evaluate(`window.getSelection()?.removeAllRanges();document.querySelector(${quote(startSelector)}).scrollIntoView({block:'center'});true`);
  await sleep(200);
  const points = await renderer.evaluate(`(()=>{
    const find=(selector,text,last)=>{const root=document.querySelector(selector),walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
      let node,match;while(node=walker.nextNode()){const offset=(node.textContent||'').indexOf(text);
        if(offset>=0){match={node,offset:offset+(last?text.length:0)};if(!last)break;}}return match;};
    const start=find(${quote(startSelector)},${quote(first)},false),end=find(${quote(endSelector)},${quote(last)},true);
    if(!start||!end)throw Error('Missing rendered selection markers');
    start.node.parentElement?.scrollIntoView({block:'center',inline:'nearest'});
    const character=(node,offset)=>{const range=document.createRange();range.setStart(node,offset);range.setEnd(node,offset+1);return range.getBoundingClientRect()};
    const a=character(start.node,start.offset),b=character(end.node,end.offset-1);
    const point=(rect,right)=>({x:right?rect.right-1:rect.left+1,y:rect.top+rect.height/2});
    return {start:point(a,false),end:point(b,true)};})()`);
  for (const point of [points.start, points.end])
    assert.ok(point.x > 0 && point.y > 0, `Selection point is outside viewport: ${quote(point)}`);
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...points.start, button: "none", buttons: 0 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mousePressed", ...points.start, button: "left", buttons: 1, clickCount: 1 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...points.end, button: "left", buttons: 1 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...points.end, button: "left", buttons: 0, clickCount: 1 });
  return renderer.evaluate("String(window.getSelection())");
}

async function selectMessageText(selector) {
  const selected = await dragText(selector, "V138_SELECTION_START", selector, "V138_SELECTION_END");
  assert.ok(selected.includes("alpha") && selected.includes("bold") && selected.includes("inline"), `Pointer did not select the expected mixed Markdown: ${selected}`);
}

async function setAttachment(path) {
  await click("[data-testid=capability-picker-trigger]");
  await until('Boolean(document.querySelector("[data-testid=capability-picker-panel] input[type=file]"))');
  const document = await renderer.send("DOM.getDocument");
  const target = await renderer.send("DOM.querySelector", { nodeId: document.root.nodeId,
    selector: "[data-testid=capability-picker-panel] input[type=file]" });
  assert.ok(target.nodeId, "Missing real attachment input");
  await renderer.send("DOM.setFileInputFiles", { nodeId: target.nodeId, files: [path] });
  await until(`document.querySelector('.draft-attachment')?.textContent.includes(${quote(basename(path))})`);
}

async function acceptPolicies() {
  await until('Boolean(document.querySelector(".policy-consents"))');
  await renderer.evaluate('Promise.resolve(window.mingshen.readPolicy("terms","zh-CN")).catch(()=>null)');
  await sleep(5_200);
  await renderer.evaluate('document.querySelectorAll(".policy-consents input").forEach(input=>input.click());true');
  for (const label of ["同意并继续", "开始使用"]) {
    const match = `[...document.querySelectorAll('.policy-dialog button')].find(el=>!el.disabled&&el.textContent.trim()===${quote(label)})`;
    await until(`Boolean(${match})`);
    await renderer.evaluate(`${match}.click();true`);
  }
  await until('!document.querySelector(".policy-dialog")');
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
  child = spawn(experimentalExecutable(), [`--inspect=${mainPort}`, ".", `--remote-debugging-port=${rendererPort}`,
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`],
  { cwd: resolve("apps/desktop"), env: environment, windowsHide: true, stdio: "ignore" });
  main = await connect(mainPort, "main");
  await main.send("Runtime.enable");
  await main.evaluate(`(()=>{globalThis.__selectionOriginalFetch=globalThis.fetch;globalThis.__selectionBlockedNetwork=[];
    globalThis.fetch=(input,options)=>{const target=new URL(String(input&&typeof input==='object'&&'url' in input?input.url:input));
      if(target.origin===${quote(origin)})return globalThis.__selectionOriginalFetch(input,options);
      if(target.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));
      globalThis.__selectionBlockedNetwork.push(target.origin+target.pathname);return Promise.reject(new Error('Selection smoke blocked non-fixture network request'))};return true})()`);
  renderer = await connect(rendererPort, "renderer");
  await renderer.send("Runtime.enable");
  await renderer.send("Inspector.enable");
  await renderer.send("Page.enable");
  await renderer.send("Page.bringToFront");
  await renderer.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await renderer.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await until('Boolean(document.querySelector(".policy-consents")||document.querySelector(".app-shell"))');
  if (await renderer.evaluate('Boolean(document.querySelector(".policy-consents"))')) await acceptPolicies();
}

async function stop() {
  if (!child) return;
  const current = child;
  const ended = current.exitCode !== null || current.signalCode !== null
    ? Promise.resolve() : new Promise((done) => current.once("exit", done));
  await Promise.race([renderer?.evaluate('setTimeout(()=>void window.mingshen.desktopAction("quit"),50);true').catch(() => undefined), sleep(2_000)]);
  await Promise.race([ended, sleep(8_000)]);
  renderer?.close();
  main?.close();
  if (current.exitCode === null && current.signalCode === null) {
    current.kill();
    await Promise.race([ended, sleep(5_000)]);
  }
  assert.ok(current.exitCode !== null || current.signalCode !== null, "Owned Electron did not exit");
  child = null;
  renderer = undefined;
  main = undefined;
}

async function result(success, error) {
  await mkdir(evidence, { recursive: true });
  const path = join(evidence, success ? "result.json" : "failure.json");
  const content = quote({ success, passes, screenshots, measurements, requests, exceptions, fixtureErrors,
    failure: error ? String(error.stack || error).replaceAll(syntheticSecret, "[redacted]") : null,
    boundaries: ["Temporary synthetic home, profile and workspace; no real user data or keys.",
      "The Responses provider is a loopback fixture; application sessions, tools, IPC and UI run production code.",
      "Screenshots do not certify every Windows DPI, theme or accessibility workflow."] }, null, 2);
  assert.ok(!content.includes(syntheticSecret), "Result must not contain the synthetic credential");
  await writeFile(path, content);
  return path;
}

async function waitRun(sessionId, runId, expected) {
  await until(`window.mingshen.getSessionRunState(${quote(sessionId)}).then(run=>run?.runId===${quote(runId)}&&run.status===${quote(expected)})`, 60_000);
  return api("getSessionRunState", sessionId);
}

async function reload() {
  await renderer.evaluate('globalThis.__selectionReload="old";true');
  await renderer.send("Page.reload");
  await until('globalThis.__selectionReload===undefined&&Boolean(window.mingshen&&document.querySelector(".session-sidebar"))');
}

async function selectSession(id) {
  const row = `[data-session-id=${quote(id)}] .session-row`;
  const selected = `Boolean(document.querySelector(${quote(`${row}.session-row--selected`)}))`;
  await sleep(500);
  if (await renderer.evaluate(selected)) return;
  await until('Boolean(document.querySelector(".session-group__header"))');
  await renderer.evaluate(`(()=>{if(!document.querySelector(${quote(row)}))document.querySelector('.session-group__header[aria-expanded=false]')?.click();return true})()`);
  if (await renderer.evaluate(selected)) return;
  await click(row);
  await until(`Boolean(document.querySelector(${quote(`${row}.session-row--selected`)}))`);
}

async function setPresentation(style, locale, theme, width, height) {
  await renderer.evaluate(`(async()=>{await window.mingshen.desktopAction('locale',${quote(locale)});
    localStorage.setItem('mingshen.locale',${quote(locale)});localStorage.setItem('mingshen.theme',${quote(theme)});
    await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:${quote(style)}})})()`);
  await renderer.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await reload();
  await until(`document.documentElement.dataset.interfaceStyle===${quote(style)}`);
  await renderer.evaluate('window.dispatchEvent(new Event("resize"));true');
  if (width <= 680) {
    const visible = (selector) => `(()=>{const element=document.querySelector(${quote(selector)});if(!element)return false;
      const rect=element.getBoundingClientRect(),style=getComputedStyle(element);
      return Boolean(element.getClientRects().length&&rect.width>0&&rect.height>0&&rect.right>0&&rect.left<innerWidth&&
        rect.bottom>0&&rect.top<innerHeight&&style.display!=='none'&&style.visibility!=='hidden')})()`;
    const workspaceClose = ".workspace-panel__header > .icon-button";
    const sidebarClose = ".session-sidebar__heading > button";
    if (await renderer.evaluate(visible(workspaceClose))) {
      await click(workspaceClose);
      await until(`!${visible(workspaceClose)}`);
    }
    if (await renderer.evaluate(visible(sidebarClose))) {
      await click(sidebarClose);
      await until(`!${visible(sidebarClose)}`);
    }
  }
}

async function inspectWorkflow(name) {
  const group = '[data-testid=workflow-records][data-count="2"]';
  await until(`Boolean(document.querySelector(${quote(group)}))`);
  assert.equal(await renderer.evaluate(`document.querySelector(${quote(group)}).open`), false, `${name}: workflow should default to collapsed`);
  const storedBefore = await api("getSessionMessages", primarySessionId);
  await click(`${group} > summary`);
  await until(`document.querySelector(${quote(group)}).open&&document.querySelectorAll(${quote(`${group} .tool-call`)}).length===2`);
  const details = await renderer.evaluate(`(()=>{const group=document.querySelector(${quote(group)});
    return {count:group.dataset.count,toolNames:[...group.querySelectorAll('.tool-call > summary')].map(item=>item.textContent.trim()),
      hasReasoning:Boolean(group.querySelector('.reasoning-block'))}})()`);
  assert.equal(details.count, "2");
  assert.ok(details.toolNames.every((name) => name.includes("read_file")), `${name}: missing actual tool calls`);
  assert.equal(details.hasReasoning, true, `${name}: reasoning must be grouped with execution`);
  await click(`${group} .reasoning-block > summary`);
  await until(`document.querySelector(${quote(`${group} .reasoning-block`)})?.open&&document.querySelector(${quote(`${group} .reasoning-block`)})?.textContent.includes('V138_WORKFLOW_REASONING')`);
  await click(`${group} .tool-call > summary`, 0);
  await until(`document.querySelectorAll(${quote(`${group} .tool-call`)})[0]?.open&&document.querySelectorAll(${quote(`${group} .tool-call`)})[0]?.textContent.includes('V138_FILE_ONE')`);
  await click(`${group} .tool-call > summary`, 1);
  await until(`document.querySelectorAll(${quote(`${group} .tool-call`)})[1]?.open&&document.querySelectorAll(${quote(`${group} .tool-call`)})[1]?.textContent.includes('V138_FILE_TWO')`);
  await until(`document.querySelector(${quote(group)})?.textContent.includes('V138_FILE_ONE')&&document.querySelector(${quote(group)})?.textContent.includes('V138_FILE_TWO')`);
  assert.ok(await renderer.evaluate(`document.querySelector(${quote(group)})?.textContent.includes('V138_WORKFLOW_REASONING')`));
  await capture(name, group);
  await click(`${group} > summary`);
  assert.equal(await renderer.evaluate(`document.querySelector(${quote(group)}).open`), false);
  await click(`${group} > summary`);
  await until(`document.querySelector(${quote(group)})?.textContent.includes('V138_FILE_ONE')&&document.querySelector(${quote(group)})?.textContent.includes('V138_FILE_TWO')`);
  assert.deepEqual(await api("getSessionMessages", primarySessionId), storedBefore, `${name}: folding must not mutate stored messages`);
}

let primarySessionId;

try {
  await Promise.all([home, profile, workspace, evidence].map((path) => mkdir(path, { recursive: true })));
  await Promise.all([
    writeFile(join(workspace, "one.txt"), "V138_FILE_ONE: one isolated read-only file.\n"),
    writeFile(join(workspace, "two.txt"), "V138_FILE_TWO: another isolated read-only file.\n"),
    writeFile(join(workspace, "draft-attachment.txt"), "V138_ATTACHMENT_BODY\n"),
  ]);
  await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  origin = `http://127.0.0.1:${server.address().port}`;
  await launch();
  const config = await renderer.evaluate(`(async()=>{
    for(const server of await window.mingshen.listMcpServers())if(server.enabled)await window.mingshen.setMcpServerEnabled(server.id,false);
    await window.mingshen.setModelRetrySettings({maxRetries:0});
    const saver=await window.mingshen.getTokenSaver();await window.mingshen.setTokenSaver({...saver.settings,enabled:false});
    await window.mingshen.configureCompletionNotifications({nativeEnabled:false,taskbarEnabled:false,showPreview:false,sound:false});
    const provider=await window.mingshen.createProvider({name:'V138 isolated selection provider',
      baseUrl:${quote(`${origin}/v1`)},protocol:'openai_responses',authMode:'bearer',apiKey:${quote(syntheticSecret)},keyLabel:'Synthetic fixture',neverReveal:true});
    const view=await window.mingshen.createModel({providerId:provider.id,modelId:'v138-selection-fixture',displayName:'V138 selection fixture',
      contextWindow:128000,maxOutputTokens:4096,inputModalities:['text'],outputModalities:['text'],toolCalls:true,parallelToolCalls:true,
      reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    const model=view.models.find(item=>item.modelId==='v138-selection-fixture');
    if(!model)throw new Error('Synthetic model was not created');
    await window.mingshen.setProjectTrust(${quote(workspace)},true);
    const sessionOptions={workspacePath:${quote(workspace)},providerId:provider.id,modelId:model.id,reasoningLevel:null,
      permissionMode:'full_access',executionMode:'host',agentMode:'code'};
    const other=await window.mingshen.createSession({...sessionOptions,title:'V138 other selection session'});
    const primary=await window.mingshen.createSession({...sessionOptions,title:'V138 primary selection session'});
    await window.mingshen.setProjectMemoryEnabled(other.id,false);await window.mingshen.setProjectMemoryEnabled(primary.id,false);
    await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:'simple',defaultLayout:'chat'});
    localStorage.setItem('mingshen.locale','zh-CN');localStorage.setItem('mingshen.theme','day');
    return {primaryId:primary.id,otherId:other.id,providerId:provider.id,modelId:model.id};
  })()`);
  primarySessionId = config.primaryId;
  await reload();
  await selectSession(config.primaryId);
  const seed = await api("sendChat", { sessionId: config.primaryId, text: "V138_SEED_MARKDOWN" });
  await waitRun(config.primaryId, seed.runId, "completed");
  const message = '.conversation-scroll .message--assistant:not(.message--streaming) .message__content';
  await until(`document.querySelector(${quote(message)})?.textContent.includes('V138_SELECTION_END')`);
  await fill("[data-testid=chat-composer-input]", "V138_EXISTING_DRAFT");
  await setAttachment(join(workspace, "draft-attachment.txt"));
  await selectMessageText(message);
  await until('Boolean(document.querySelector("[data-testid=selection-toolbar]"))');
  await capture("simple-zh-1440-selection", "[data-testid=selection-toolbar]");
  await click("[data-testid=selection-add-to-chat]");
  await until('document.querySelector("[data-testid=chat-composer-input]")?.value.includes("**bold**")');
  const draft = await renderer.evaluate('document.querySelector("[data-testid=chat-composer-input]").value');
  assert.ok(draft.startsWith("V138_EXISTING_DRAFT"));
  assert.ok(draft.includes("`inline`"));
  assert.ok(draft.includes("> "), "Selected Markdown must be formatted as a quotation");
  assert.ok(await renderer.evaluate('document.querySelector(".draft-attachment")?.textContent.includes("draft-attachment.txt")'));
  record("A real pointer selection across text, strong and inline code appends a Markdown quote without losing the original draft or attachment.");

  const beforePartial = await renderer.evaluate('document.querySelector("[data-testid=chat-composer-input]").value');
  const partialBold = await dragText(message, "old", message, "old");
  assert.equal(partialBold, "old");
  await until('Boolean(document.querySelector("[data-testid=selection-toolbar]"))');
  await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await until('!document.querySelector("[data-testid=selection-toolbar]")');
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=chat-composer-input]").value'), beforePartial);
  await click(`${message} p`);
  await until("window.getSelection()?.isCollapsed===true");
  assert.equal(await dragText(message, "old", message, "old"), "old");
  await until('Boolean(document.querySelector("[data-testid=selection-toolbar]"))');
  await click("[data-testid=selection-add-to-chat]");
  await until('document.querySelector("[data-testid=chat-composer-input]")?.value.includes("> **old**")');

  const partialCode = await dragText(message, "CODE_BLOCK", message, "CODE_BLOCK");
  assert.equal(partialCode, "CODE_BLOCK");
  await until('Boolean(document.querySelector("[data-testid=selection-toolbar]"))');
  await click("[data-testid=selection-add-to-chat]");
  await until('document.querySelector("[data-testid=chat-composer-input]")?.value.includes("> ```")');
  const withCode = await renderer.evaluate('document.querySelector("[data-testid=chat-composer-input]").value');
  assert.ok(withCode.includes("CODE_BLOCK") && !withCode.includes("复制代码") && !withCode.includes("Copy code"));
  record("Partial strong and code-block selections preserve their Markdown context without importing code toolbar controls; Escape dismisses the actions without changing the draft.");

  await selectMessageText(message);
  await until('Boolean(document.querySelector("[data-testid=selection-toolbar]"))');
  const scroll = await renderer.evaluate(`(()=>{const element=document.querySelector('.conversation-scroll'),r=element.getBoundingClientRect();
    return {top:element.scrollTop,max:element.scrollHeight-element.clientHeight,x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  assert.ok(scroll.max > scroll.top + 20, "Fixture must have remaining scrollable content");
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: scroll.x, y: scroll.y, deltaX: 0, deltaY: 200 });
  await until(`document.querySelector('.conversation-scroll').scrollTop>${scroll.top + 1}`);
  await until('!document.querySelector("[data-testid=selection-toolbar]")');
  record("Scrolling the actual conversation dismisses the selection toolbar.");

  await click(`${message} p`);
  await sleep(250);
  assert.equal(await renderer.evaluate('Boolean(document.querySelector("[data-testid=selection-toolbar]"))'), false, "An empty selection must not expose actions");
  const crossMessage = await dragText('.conversation-scroll .message--user .message__content', "V138_SEED_MARKDOWN", message, "V138_SELECTION_START");
  assert.ok(crossMessage.includes("V138_SEED") && crossMessage.includes("V138_SELECTION"));
  await sleep(250);
  assert.equal(await renderer.evaluate('Boolean(document.querySelector("[data-testid=selection-toolbar]"))'), false, "A selection across distinct messages must not expose actions");
  record("Empty and cross-message selections do not expose message quote actions.");

  const holding = await api("sendChat", { sessionId: config.primaryId, text: "V138_HOLD_MAIN" });
  await untilHost(() => Boolean(heldResponse), "the held main model response");
  await waitRun(config.primaryId, holding.runId, "running");
  const streaming = '.conversation-scroll .message--streaming .message__content';
  await until(`document.querySelector(${quote(streaming)})?.textContent.includes('V138_MAIN_STREAMING')`);
  const liveSelection = await dragText(streaming, "V138_MAIN_STREAMING", streaming, "open");
  assert.ok(liveSelection.includes("V138_MAIN_STREAMING"));
  await sleep(250);
  assert.equal(await renderer.evaluate('Boolean(document.querySelector("[data-testid=selection-toolbar]"))'), false, "A changing streaming message must not expose stale-selection actions");
  record("Live streaming text cannot be captured as a stale saved-message selection.");

  const beforeOpen = requests.length;
  await selectMessageText(message);
  await until('Boolean(document.querySelector("[data-testid=selection-toolbar]"))');
  await click("[data-testid=selection-open-side-chat]");
  await until('Boolean(document.querySelector("[data-testid=selection-side-chat]:not([hidden]) [data-testid=selection-side-quote]"))');
  const side = '[data-testid=selection-side-chat]';
  assert.equal(await renderer.evaluate(`document.querySelector(${quote(side)}).dataset.sessionId`), "", "Opening a quote must not create a blank chat");
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=selection-side-network]").getAttribute("aria-pressed")'), "false");
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=selection-side-model]").value'), config.modelId);
  assert.ok(await renderer.evaluate('document.querySelector("[data-testid=selection-side-quote] strong")?.textContent.includes("bold")'));
  assert.ok(await renderer.evaluate('document.querySelector("[data-testid=selection-side-quote] code")?.textContent.includes("inline")'));
  await capture("simple-zh-1440-side-quote", side);
  await inspectMainAccess("simple-zh-day-1440-main-with-side");
  await sleep(300);
  assert.equal(requests.length, beforeOpen, "Opening the side panel must not send a model request");
  assert.equal((await api("getSessionRunState", config.primaryId)).runId, holding.runId);
  await fill("[data-testid=selection-side-input]", "V138_SIDE_QUESTION: explain the selected text.");
  await click("[data-testid=selection-side-send]");
  await untilHost(() => requests.some((item) => item.marker === "side"), "the explicit side-chat request");
  await until(`document.querySelector(${quote(side)})?.dataset.sessionId`);
  const sideId = await renderer.evaluate(`document.querySelector(${quote(side)}).dataset.sessionId`);
  assert.ok(sideId && sideId !== config.primaryId);
  await until(`document.querySelector(${quote(side)})?.textContent.includes('V138_SIDE_REPLY')`);
  const sideSession = await api("getSession", sideId);
  assert.equal(sideSession.agentMode, "chat");
  assert.equal(sideSession.workspacePath, null);
  assert.equal(sideSession.chatNetworkEnabled, false);
  const sideRequests = requests.filter((item) => item.marker === "side");
  assert.equal(sideRequests.length, 1);
  assert.ok(sideRequests[0].userText.includes("**bold**") && sideRequests[0].userText.includes("`inline`"));
  assert.ok(sideRequests[0].userText.includes("V138_SIDE_QUESTION"));
  assert.ok(sideRequests[0].toolNames.every((name) => ["web_search", "web_fetch"].includes(name)));
  const parentDuringSide = await api("getSessionRunState", config.primaryId);
  assert.equal(parentDuringSide.runId, holding.runId);
  assert.equal(parentDuringSide.status, "running");
  assert.ok(await renderer.evaluate(`Boolean(document.querySelector(${quote(`[data-session-id=${quote(config.primaryId)}] .session-row--selected`)}))`));
  await until(`window.mingshen.getSessionRunState(${quote(sideId)}).then(run=>run?.status==='completed')`);
  const sideMessages = await api("getSessionMessages", sideId);
  assert.ok(quote(sideMessages).includes("V138_SIDE_REPLY") && quote(sideMessages).includes("V138_SIDE_QUESTION"));
  assert.ok(await renderer.evaluate('document.querySelector("[data-testid=selection-side-message] strong")?.textContent.includes("bold")'));
  record("Side chat sends only on explicit action, uses a separate offline ChatAgent session, renders Markdown and leaves the same main run active.");

  await click("[data-testid=selection-side-close]");
  await verifyComposerRestored();
  await selectSession(config.otherId);
  await until('Boolean(document.querySelector("[data-testid=chat-composer-input]"))');
  const otherDraft = await renderer.evaluate('document.querySelector("[data-testid=chat-composer-input]").value');
  assert.ok(!otherDraft.includes("V138_EXISTING_DRAFT") && !otherDraft.includes("V138_SELECTION_START"));
  await fill("[data-testid=chat-composer-input]", "V138_OTHER_DRAFT");
  await selectSession(config.primaryId);
  await until('document.querySelector("[data-testid=chat-composer-input]")?.value.includes("V138_EXISTING_DRAFT")');
  assert.ok(await renderer.evaluate('document.querySelector(".draft-attachment")?.textContent.includes("draft-attachment.txt")'));
  await selectMessageText(message);
  await until('Boolean(document.querySelector("[data-testid=selection-toolbar]"))');
  await click("[data-testid=selection-open-side-chat]");
  await until(`document.querySelector(${quote(side)})?.dataset.sessionId===${quote(sideId)}&&document.querySelector(${quote(side)})?.textContent.includes('V138_SIDE_REPLY')`);
  assert.equal((await api("getSessionRunState", config.primaryId)).runId, holding.runId);
  assert.equal((await api("getSessionRunState", config.primaryId)).status, "running");
  await click("[data-testid=selection-side-close]");
  record("Switching conversations keeps drafts and attachments isolated, then reopening the side chat restores the same persisted ChatAgent messages without stopping the main run.");

  finish(heldResponse, " V138_MAIN_FINISHED");
  heldResponse = null;
  await waitRun(config.primaryId, holding.runId, "completed");
  await until('document.querySelector(".conversation-scroll")?.textContent.includes("V138_MAIN_FINISHED")');
  await inspectWorkflow("simple-zh-1440-workflow");
  record("Simple theme groups two real completed file reads and reasoning; details survive repeated folding and the stored messages remain unchanged.");

  assert.deepEqual(await main.evaluate("globalThis.__selectionBlockedNetwork"), []);
  await stop();
  await launch();
  await selectSession(config.primaryId);
  await until(`document.querySelector(${quote(message)})?.textContent.includes('V138_SELECTION_END')`);
  await selectMessageText(message);
  await until('Boolean(document.querySelector("[data-testid=selection-toolbar]"))');
  await click("[data-testid=selection-open-side-chat]");
  await until(`document.querySelector(${quote(side)})?.dataset.sessionId===${quote(sideId)}&&document.querySelector(${quote(side)})?.textContent.includes('V138_SIDE_REPLY')`);
  assert.equal((await api("getSession", sideId)).agentMode, "chat");
  await click("[data-testid=selection-side-close]");
  record("After the actual Electron process exits and restarts with the isolated profile, the original side-chat session and its sent messages are restored.");

  const presentations = [
    ["simple", "zh-CN", "day", 680, 680],
    ["simple", "en", "day", 680, 680],
    ["simple", "en", "day", 1440, 900],
    ["orbit", "zh-CN", "night", 680, 680],
    ["orbit", "zh-CN", "night", 1440, 900],
    ["orbit", "en", "night", 1440, 900],
    ["orbit", "en", "night", 680, 680],
  ];
  for (const [style, locale, theme, width, height] of presentations) {
    const name = `${style}-${locale === "zh-CN" ? "zh" : "en"}-${theme}-${width}`;
    await setPresentation(style, locale, theme, width, height);
    await until('Boolean(document.querySelector(".conversation-scroll"))');
    await until(`document.querySelector(${quote(message)})?.textContent.includes('V138_SELECTION_END')`);
    if (name === "orbit-en-night-680") await inspectWorkflow(`${name}-workflow`);
    await selectMessageText(message);
    await until('Boolean(document.querySelector("[data-testid=selection-toolbar]"))');
    await capture(`${name}-selection`, "[data-testid=selection-toolbar]");
    await click("[data-testid=selection-open-side-chat]");
    await until(`document.querySelector(${quote(side)})?.dataset.sessionId===${quote(sideId)}&&document.querySelector(${quote(side)})?.textContent.includes('V138_SIDE_REPLY')`);
    await capture(`${name}-side-chat`, side);
    await inspectMainAccess(`${name}-main-with-side`);
    assert.ok(await renderer.evaluate(`document.querySelector(${quote(side)})?.textContent.includes(${quote(locale === "en" ? "Side chat" : "侧边聊天")})`));
    await click('[data-testid=selection-side-quote] button');
    await click("[data-testid=selection-side-close]");
    await verifyComposerRestored();
  }
  record("Both themes restore side-chat history and show selection and side-chat controls without document overflow or overlapping controls across Chinese and English at 680px and 1440px; the main reader and composer remain pointer-reachable with the side panel open, and the composer regains focus when it closes.");

  await setPresentation("simple", "zh-CN", "day", 1440, 900);
  await stop();
  const db = new DatabaseSync(join(profile, "mingshen.db"));
  try {
    const firstSeq = Number(db.prepare("select coalesce(max(seq), 0) as seq from messages where session_id=?").get(sideId).seq);
    const insert = db.prepare("insert into messages (id,session_id,seq,role,parts_json,created_at) values (?,?,?,?,?,?)");
    db.exec("begin immediate");
    try {
      for (let index = 1; index <= 680; index++) {
        const id = `v138-side-history-${String(index).padStart(4, "0")}`;
        insert.run(id, sideId, firstSeq + index, index % 2 ? "user" : "assistant",
          quote([{ type: "text", text: `${id} ${"Synthetic side history. ".repeat(12)}` }]), "2026-01-01T00:00:00.000Z");
      }
      db.exec("commit");
    } catch (error) { db.exec("rollback"); throw error; }
    assert.equal(db.prepare("pragma integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
  } finally { db.close(); }
  await launch();
  await selectSession(config.primaryId);
  await until(`document.querySelector(${quote(message)})?.textContent.includes('V138_SELECTION_END')`);
  await selectMessageText(message);
  await until('Boolean(document.querySelector("[data-testid=selection-toolbar]"))');
  await click("[data-testid=selection-open-side-chat]");
  await until(`document.querySelector(${quote(side)})?.dataset.sessionId===${quote(sideId)}&&document.querySelector(${quote(side)})?.textContent.includes('v138-side-history-0680')`);
  assert.equal(await renderer.evaluate(`Boolean(document.querySelector(${quote(side)})?.querySelector('button[data-testid*=history]'))`), false);
  const sideViewport = ".selection-side-chat__messages";
  let first = await renderer.evaluate(`document.querySelector(${quote(sideViewport)}).querySelector('[data-message-id]')?.dataset.messageId`);
  for (let page = 0; page < 24; page++) {
    const before = await renderer.evaluate(`(()=>{const el=document.querySelector(${quote(sideViewport)});el.scrollTop=0;el.dispatchEvent(new Event('scroll',{bubbles:true}));
      const node=[...el.querySelectorAll('[data-message-id]')].find(item=>item.getBoundingClientRect().bottom>el.getBoundingClientRect().top);
      return node?{id:node.dataset.messageId,top:node.getBoundingClientRect().top}:null})()`);
    await until(`document.querySelector(${quote(sideViewport)})?.querySelector('[data-message-id]')?.dataset.messageId!==${quote(first)}`, 30_000);
    if (page === 0 && before) {
      const displacement = await renderer.evaluate(`(()=>{const el=document.querySelector(${quote(sideViewport)}),node=[...el.querySelectorAll('[data-message-id]')].find(item=>item.dataset.messageId===${quote(before.id)});return node?node.getBoundingClientRect().top-${before.top}:null})()`);
      assert.ok(displacement !== null && Math.abs(displacement) <= 4, `Side history anchor shifted: ${displacement}`);
    }
    first = await renderer.evaluate(`document.querySelector(${quote(sideViewport)}).querySelector('[data-message-id]')?.dataset.messageId`);
    if (first === "v138-side-history-0001" || !first?.startsWith("v138-side-history-")) break;
  }
  assert.ok(first === "v138-side-history-0001" || !first?.startsWith("v138-side-history-"), `Did not reach earlier side history: ${first}`);
  let last = await renderer.evaluate(`document.querySelector(${quote(sideViewport)}).querySelector('[data-message-id]:last-of-type')?.dataset.messageId`);
  for (let page = 0; page < 24 && last !== "v138-side-history-0680"; page++) {
    await renderer.evaluate(`(()=>{const el=document.querySelector(${quote(sideViewport)});el.scrollTop=el.scrollHeight;el.dispatchEvent(new Event('scroll',{bubbles:true}));return true})()`);
    await until(`document.querySelector(${quote(sideViewport)})?.querySelector('[data-message-id]:last-of-type')?.dataset.messageId!==${quote(last)}`, 30_000);
    last = await renderer.evaluate(`document.querySelector(${quote(sideViewport)}).querySelector('[data-message-id]:last-of-type')?.dataset.messageId`);
  }
  assert.equal(last, "v138-side-history-0680");
  record("A restarted isolated side chat loads 680 synthetic messages at the scroll edges without history buttons, preserves the first visible anchor on prepend, and returns to the newest messages after bounded-window eviction.");

  assert.deepEqual(exceptions, []);
  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(await main.evaluate("globalThis.__selectionBlockedNetwork"), []);
  console.log(`Evidence: ${await result(true)}`);
} catch (error) {
  if (renderer) {
    try {
      const image = await renderer.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      const path = join(evidence, "failure-ui.png");
      await writeFile(path, Buffer.from(image.data, "base64"));
      screenshots.push(path);
    } catch {}
  }
  console.error(`Evidence: ${await result(false, error).catch(() => "unable to write failure evidence")}`);
  console.error(error);
  process.exitCode = 1;
} finally {
  heldResponse?.destroy();
  await stop();
  server.closeAllConnections();
  if (server.listening) await new Promise((done) => server.close(done));
  const normalized = resolve(temporary);
  assert.ok(normalized.startsWith(resolve(tmpdir()) + sep) && basename(normalized).startsWith("mingshen-v138-selection-"), "Unsafe temporary cleanup path");
  await rm(normalized, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}
