import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createPortServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { experimentalExecutable } from "./experimental-executable.mjs";

const temporary = await mkdtemp(join(tmpdir(), "mingshen-v138-local-model-"));
const packagedExecutable = process.env.MSH_SMOKE_PACKAGED_EXE
  ? resolve(process.env.MSH_SMOKE_PACKAGED_EXE)
  : null;
const profile = join(temporary, "profile");
const home = join(temporary, "home");
const workspace = join(temporary, "workspace");
const evidence = resolve(".impeccable/review", `v138-local-model-${Date.now()}`);
const secret = `v138-synthetic-secret-${randomUUID()}`;
const manualSecret = `v138-manual-secret-${randomUUID()}`;
const passed = [];
const screenshots = [];
const measurements = [];
const exceptions = [];
const providerRequests = [];
const fixtureErrors = [];
const sleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));
const quote = JSON.stringify;
let child;
let main;
let renderer;
let fixtureOrigin;
let secondaryOrigin;
let redirectOrigin;
let fixtureSession;

const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const bodyText = Buffer.concat(chunks).toString("utf8");
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const body = bodyText ? JSON.parse(bodyText) : {};
    providerRequests.push({ method: request.method, path: url.pathname, model: body.model });

    if (request.method === "GET" && url.pathname === "/v1/models") {
      assert.equal(request.headers.authorization === `Bearer ${secret}`, true, "Synthetic model-list authorization is missing or invalid");
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ object: "list", data: [
        { id: "v138-magpie-one", name: "V138 Magpie One", context: 128000, output: 4096, native_endpoints: ["/v1/chat/completions"] },
        { id: "v138-magpie-two", name: "V138 Magpie Two", context: 64000, output: 2048, native_endpoints: ["/v1/chat/completions"] },
      ] }));
      return;
    }
    if (request.method === "POST" && url.pathname === "/v1/chat/completions") {
      assert.equal(body.model, "v138-magpie-one");
      assert.equal(request.headers.authorization === `Bearer ${secret}`, true, "Synthetic chat authorization is missing or invalid");
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(`data: ${JSON.stringify({
        id: "v138-fixture", object: "chat.completion.chunk", choices: [{
          index: 0, delta: { role: "assistant", content: "V138 synthetic gateway response." }, finish_reason: null,
        }],
      })}\n\n`);
      response.write(`data: ${JSON.stringify({
        id: "v138-fixture", object: "chat.completion.chunk", choices: [{
          index: 0, delta: {}, finish_reason: "stop",
        }],
      })}\n\n`);
      response.end("data: [DONE]\n\n");
      return;
    }
    throw new Error(`Unexpected local fixture endpoint: ${request.method} ${url.pathname}`);
  } catch (error) {
    fixtureErrors.push(String(error.stack || error));
    if (!response.headersSent) response.writeHead(500, { "Content-Type": "text/plain" });
    response.end("Synthetic fixture rejected the request.");
  }
});
const secondaryServer = createServer((request, response) => server.emit("request", request, response));
const redirectServer = createServer((request, response) => {
  providerRequests.push({ method: request.method, path: "redirect:/v1/models" });
  response.writeHead(302, { Location: `${fixtureOrigin}/redirected-models` });
  response.end();
});

function record(description) {
  passed.push(description);
  console.log(`PASS ${passed.length}: ${description}`);
}

async function freePort() {
  const probe = createPortServer();
  await new Promise((done, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", done);
  });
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
  const send = (method, params = {}) => new Promise((done, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP timeout: ${method}`));
    }, 60_000);
    pending.set(id, { done, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  return {
    send,
    async evaluate(expression) {
      const output = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (output.exceptionDetails) throw new Error(output.exceptionDetails.exception?.description || output.exceptionDetails.text);
      return output.result.value;
    },
    close() {
      for (const waiter of pending.values()) clearTimeout(waiter.timer);
      socket.close();
    },
  };
}

async function until(expression, timeout = 30_000) {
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

async function setViewport(width, height) {
  await renderer.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await renderer.evaluate('window.dispatchEvent(new Event("resize"));true');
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
    const panel=document.querySelector('[data-testid="local-model-import-panel"]');
    if(!panel)return null;
    const bounds=element=>{const rect=element.getBoundingClientRect();return{left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,width:rect.width,height:rect.height}};
    const r=bounds(panel);
    return {name:${quote(name)},width:innerWidth,height:innerHeight,panel:r,
      documentWidth:document.documentElement.scrollWidth,bodyWidth:document.body.scrollWidth,
      controls:[...panel.querySelectorAll('button,input,select')].filter(element=>element.getClientRects().length).map(element=>({
        testId:element.dataset.testid??null,rect:bounds(element),disabled:element.disabled
      }))};
  })()`);
  assert.ok(geometry && geometry.panel.width > 0 && geometry.panel.height > 0, `${name}: missing import panel`);
  assert.ok(geometry.documentWidth <= geometry.width + 1 && geometry.bodyWidth <= geometry.width + 1, `${name}: document overflows horizontally`);
  measurements.push(geometry);
  await capture(name);
}

async function measureVisible(name, selector) {
  await until(`Boolean(document.querySelector(${quote(selector)})?.getClientRects().length)`);
  await renderer.evaluate(`document.querySelector(${quote(selector)}).scrollIntoView({block:'start',inline:'nearest'});true`);
  await sleep(150);
  const geometry = await renderer.evaluate(`(()=>{
    const panel=document.querySelector('[data-testid="local-model-import-panel"]');
    const target=document.querySelector(${quote(selector)});
    const clip=e=>{
      let r=e.getBoundingClientRect(),left=Math.max(0,r.left),right=Math.min(innerWidth,r.right),top=Math.max(0,r.top),bottom=Math.min(innerHeight,r.bottom);
      for(let p=e.parentElement;p;p=p.parentElement){const s=getComputedStyle(p),b=p.getBoundingClientRect();
        if(['auto','scroll','hidden','clip'].includes(s.overflowX)){left=Math.max(left,b.left);right=Math.min(right,b.right)}
        if(['auto','scroll','hidden','clip'].includes(s.overflowY)){top=Math.max(top,b.top);bottom=Math.min(bottom,b.bottom)}}
      return {left,right,top,bottom,width:Math.max(0,right-left),height:Math.max(0,bottom-top)};
    };
    const controls=[...panel.querySelectorAll('button,input,select')].map(e=>({testId:e.dataset.testid??null,rect:clip(e)})).filter(x=>x.rect.width>2&&x.rect.height>2);
    const overlaps=[];for(let i=0;i<controls.length;i++)for(let j=i+1;j<controls.length;j++){
      const a=controls[i].rect,b=controls[j].rect;
      if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1)overlaps.push([controls[i].testId,controls[j].testId]);
    }
    return {name:${quote(name)},width:innerWidth,height:innerHeight,target:clip(target),controls,overlaps,documentWidth:document.documentElement.scrollWidth,bodyWidth:document.body.scrollWidth};
  })()`);
  assert.ok(geometry.target.width > 0 && geometry.target.height > 0, `${name}: target is not visible`);
  assert.ok(geometry.controls.length > 0, `${name}: no visible controls`);
  assert.ok(geometry.documentWidth <= geometry.width + 1 && geometry.bodyWidth <= geometry.width + 1, `${name}: document overflows horizontally`);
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
  await clickText(".settings-nav__item", english ? "Providers and models" : "供应商与模型");
  await until('Boolean(document.querySelector("[data-testid=local-model-import-toggle]"))');
  if (!await renderer.evaluate('Boolean(document.querySelector("[data-testid=local-model-import-panel]"))'))
    await click("[data-testid=local-model-import-toggle]");
  await until('Boolean(document.querySelector("[data-testid=local-model-import-panel]"))');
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
  await renderer.evaluate('globalThis.__v138ReloadMarker="old";true');
  await renderer.send("Page.reload");
  await until('globalThis.__v138ReloadMarker===undefined&&Boolean(window.mingshen&&document.querySelector(".session-sidebar"))');
}

async function present(style, locale, theme, width, height) {
  await closeSettings();
  await renderer.evaluate(`(async()=>{
    await window.mingshen.desktopAction('locale',${quote(locale)});
    localStorage.setItem('mingshen.locale',${quote(locale)});
    localStorage.setItem('mingshen.theme',${quote(theme)});
    await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:${quote(style)}});
  })()`);
  await reload();
  await until(`document.documentElement.dataset.interfaceStyle===${quote(style)}`);
  await setViewport(width, height);
  await openSettings();
}

async function createFixtures() {
  const paths = {
    codex: join(home, ".codex", "config.toml"),
    codexCustom: join(temporary, "fixture-files", "custom-codex.toml"),
    trae: join(home, "AppData", "Roaming", "Trae", "User", "globalStorage", "state.vscdb"),
    claude: join(home, ".claude", "settings.json"),
    zcode: join(home, ".zcode", "v2", "config.json"),
    workbuddy: join(home, ".workbuddy", "models.json"),
    codexplusplus: join(home, ".codex-session-delete", "settings.json"),
    ccswitch: join(home, ".cc-switch", "cc-switch.db"),
    magpie: join(home, ".mingshen-harness", "magpie.json"),
    commandcode: join(home, ".commandcode", "providers.json"),
    deepseek_harness: join(home, ".dsh", "profiles", "web", "cordis.patch.yml"),
    deepseekHistory: join(home, ".dsh", "sessions", "fixture-project", "packaged-history", "session.v4.jsonl"),
    opencode: join(home, ".config", "opencode", "opencode.json"),
    qoder: join(home, ".qoder", "settings.json"),
    malformed: join(temporary, "fixture-files", "malformed.json"),
  };
  const directories = new Set(Object.values(paths).map((path) => resolve(path, "..")));
  await Promise.all([...directories].map((path) => mkdir(path, { recursive: true })));
  const json = (value) => JSON.stringify(value, null, 2);
  await Promise.all([
    writeFile(paths.codex, `model_provider = "fixture"\nmodel = "v138-codex-default"\n[model_providers.fixture]\nname = "V138 Codex"\nbase_url = "${fixtureOrigin}/codex/v1"\nwire_api = "responses"\n`),
    writeFile(paths.codexCustom, `model_provider = "fixture"\nmodel = "v138-codex-manual"\n[model_providers.fixture]\nname = "V138 Custom Codex"\nbase_url = "${fixtureOrigin}/manual/v1"\nwire_api = "responses"\n`),
    writeFile(paths.claude, json({ env: { ANTHROPIC_BASE_URL: `${fixtureOrigin}/claude/v1`, ANTHROPIC_MODEL: "v138-claude", ANTHROPIC_API_KEY: secret } })),
    writeFile(paths.zcode, json({ provider: { custom: { name: "V138 Zcode", kind: "openai-compatible", source: "custom", enabled: true, options: { baseURL: `${fixtureOrigin}/zcode/v1`, apiKey: secret }, models: { "v138-zcode": { name: "V138 Zcode Model" } } } } })),
    writeFile(paths.workbuddy, json([{ id: "v138-workbuddy", name: "V138 WorkBuddy", vendor: "V138 WorkBuddy", url: `${fixtureOrigin}/workbuddy/v1/chat/completions`, apiKey: secret }])),
    writeFile(paths.codexplusplus, json({ relayProfiles: [
      { id: "v138-fixture", name: "V138 Codex++", upstreamBaseUrl: `${fixtureOrigin}/codexpp/v1`, relayMode: "pureApi", protocol: "responses", modelList: "v138-codexpp-one\nv138-codexpp-two", apiKeys: [{ id: "fixture", apiKey: secret }], activeApiKeyId: "fixture" },
      { id: "v138-origin", name: "V138 Codex++ Origin", upstreamBaseUrl: fixtureOrigin, relayMode: "pureApi", protocol: "responses", modelList: "v138-codexpp-origin", apiKeys: [{ id: "fixture", apiKey: secret }], activeApiKeyId: "fixture" },
    ] })),
    writeFile(paths.magpie, json({ schemaVersion: 1, id: "mingshen-harness", name: "Mingshen Harness", magpie: { baseUrl: `${fixtureOrigin}/v1`, apiKey: secret, apiStyle: "chat_completions" }, models: [
      { id: "v138-magpie-one", name: "V138 Magpie One", context: 922000, output: 8192, images: true, efforts: ["low", "high"] },
      { id: "v138-magpie-two", name: "V138 Magpie Two", context: 64000, output: 4096 },
    ] })),
    writeFile(paths.commandcode, json({ provider: { fixture: { name: "V138 CommandCode", baseURL: `${fixtureOrigin}/command/v1`, models: { "v138-command": {} } } } })),
    writeFile(paths.deepseek_harness, `- id: llm-pi-ai\n  config:\n    providers:\n      fixture:\n        api: openai-completions\n        baseURL: ${fixtureOrigin}/deepseek/v1\n        models:\n          - id: v138-deepseek\n`),
    writeFile(paths.deepseekHistory, [
      { type: "session", version: 4, id: "packaged-history", createdAt: Date.parse("2026-01-01T00:00:00Z"), cwd: workspace, delegationDepth: 0 },
      { type: "user/message", surfaceOp: "append", data: { role: "user", source: { kind: "user" }, content: [{ type: "text", text: "V138 packaged history question" }] } },
      { type: "assistant/message", surfaceOp: "append", data: { message: { role: "assistant", source: { kind: "model" }, content: [{ type: "text", text: "V138 packaged history response" }] } } },
      { type: "session/title", data: { title: "V138 packaged history" } },
    ].map((item) => JSON.stringify(item)).join("\n") + "\n"),
    writeFile(paths.opencode, json({ provider: { fixture: { name: "V138 OpenCode", models: { "v138-opencode": { name: "V138 OpenCode Model" } } } } })),
    writeFile(paths.qoder, json({ providers: {
      fixture: { displayName: "V138 Qoder", type: "openai-compatible", protocol: "openai", authType: "bearer", baseUrl: `${fixtureOrigin}/qoder/v1/chat/completions`, apiKey: secret, models: [{ model: "v138-qoder", displayName: "V138 Qoder Model" }] },
      incomplete: { displayName: "V138 Qoder Incomplete", protocol: "openai", baseUrl: `${fixtureOrigin}/v1`, apiKey: secret, models: [{ model: "v138-qoder-incomplete", displayName: "V138 Qoder Incomplete Model" }] },
    } })),
    writeFile(paths.malformed, "{ synthetic invalid configuration"),
  ]);
  const database = new DatabaseSync(paths.ccswitch);
  try {
    database.exec("CREATE TABLE providers (id TEXT NOT NULL, app_type TEXT NOT NULL, name TEXT NOT NULL, settings_config TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', is_current INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(id, app_type))");
    database.prepare("INSERT INTO providers(id,app_type,name,settings_config,meta,is_current) VALUES(?,?,?,?,?,?)").run(
      "v138-cc", "workbuddy", "V138 CCSwitch", json({ vendor: "V138 CCSwitch", url: `${fixtureOrigin}/ccswitch/v1/chat/completions`, apiKey: secret, models: [{ id: "v138-ccswitch", name: "V138 CCSwitch Model" }] }), "{}", 0,
    );
  } finally { database.close(); }
  const trae = new DatabaseSync(paths.trae);
  try {
    trae.exec("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)");
    trae.prepare("INSERT INTO ItemTable VALUES(?,?)").run("fixture.AI.agent.model.model_list_map", json({ solo_agent: [
      { config_name: "v138-trae-one", display_name: "V138 Trae One", context_window_tokens: { max: 128000 }, max_tokens: 4096 },
      { config_name: "v138-trae-two", display_name: "V138 Trae Two" },
    ] }));
  } finally { trae.close(); }
  return paths;
}

async function chooseFixture(source, path) {
  await main.evaluate(`(()=>{
    const electron=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron');
    if(!globalThis.__v138OriginalOpenDialog)globalThis.__v138OriginalOpenDialog=electron.dialog.showOpenDialog;
    globalThis.__v138ChosenFile=${quote(path)};
    electron.dialog.showOpenDialog=async()=>({canceled:false,filePaths:[globalThis.__v138ChosenFile]});
    return true;
  })()`);
  await click(`[data-testid=local-model-file-${source}]`);
  await until(`document.querySelector('[data-testid=local-model-file-path-${source}]')?.title===${quote(path)}`);
}

async function scanUi() {
  await click("[data-testid=local-model-scan]");
  await until('Boolean(document.querySelector("[data-testid=local-model-status-codex]"))', 60_000);
  await until('document.querySelector("[data-testid=local-model-import-panel]")?.getAttribute("aria-busy")==="false"', 60_000);
}

async function clearSelection() {
  const checked = await renderer.evaluate('document.querySelector("[data-testid=local-model-select-all]")?.checked');
  if (!checked) await click("[data-testid=local-model-select-all]");
  await click("[data-testid=local-model-select-all]");
  assert.equal(await renderer.evaluate('[...document.querySelectorAll("[data-testid=local-model-model]")].filter(input=>input.checked).length'), 0);
}

function modelSelector(source, id) {
  return `[data-testid=local-model-candidate][data-source=${source}] [data-testid=local-model-model][data-model-id=${quote(id)}]`;
}

async function launch(restarting = false) {
  const mainPort = await freePort();
  let rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  const appData = join(home, "AppData", "Roaming");
  const localAppData = join(home, "AppData", "Local");
  const programData = join(temporary, "program-data");
  const childTemp = join(temporary, "child-temp");
  await Promise.all([appData, localAppData, programData, childTemp].map((path) => mkdir(path, { recursive: true })));
  const environment = { ...process.env };
  const overrides = {
    HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData,
    ProgramData: programData, TEMP: childTemp, TMP: childTemp, CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"), WORKBUDDY_CONFIG_DIR: join(home, ".workbuddy"),
    ZCODE_HOME: join(home, ".zcode"), CODEX_PLUS_STATE_DIR: join(home, ".codex-session-delete"),
    DSH_HOME: join(home, ".dsh"), XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"), QODER_CONFIG_DIR: join(home, ".qoder"),
    MSH_EXPERIMENTAL: "1", MSH_USER_DATA_DIR: profile,
    MSH_DISABLE_AUTO_DEPENDENCIES: "1", MSH_NOTIFICATION_FIXTURE: "1",
  };
  for (const [name, value] of Object.entries(overrides)) {
    for (const key of Object.keys(environment)) if (key.toUpperCase() === name.toUpperCase()) delete environment[key];
    environment[name] = value;
  }
  for (const key of Object.keys(environment))
    if (["ELECTRON_RUN_AS_NODE", "ZCODE_DATA_BASE_DIR", "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "OPENCODE_DB", "QODER_PROJECTS_DIR", "QODERCN_CONFIG_DIR", "NODE_PATH", "NODE_OPTIONS"].includes(key.toUpperCase())) delete environment[key];
  const args = [`--inspect=${mainPort}`, ...(packagedExecutable ? [] : ["."]), `--remote-debugging-port=${rendererPort}`,
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`];
  child = spawn(packagedExecutable ?? experimentalExecutable(), args, {
    cwd: packagedExecutable ? dirname(packagedExecutable) : resolve("apps/desktop"), env: environment, windowsHide: true, stdio: "ignore",
  });
  main = await connect(mainPort, "main");
  await main.send("Runtime.enable");
  await main.evaluate(`(()=>{
    globalThis.__v138OriginalFetch=globalThis.fetch;
    globalThis.__v138BlockedNetwork=[];
    globalThis.fetch=(input,options)=>{
      const target=new URL(String(input&&typeof input==='object'&&'url' in input?input.url:input));
      if(${quote([fixtureOrigin, secondaryOrigin, redirectOrigin])}.includes(target.origin))return globalThis.__v138OriginalFetch(input,options);
      if(target.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));
      globalThis.__v138BlockedNetwork.push(target.origin+target.pathname);
      return Promise.reject(new Error('V138 smoke blocked non-fixture network request'));
    };
    return true;
  })()`);
  renderer = await connect(rendererPort, "renderer");
  await renderer.send("Runtime.enable");
  await renderer.send("Inspector.enable");
  await renderer.send("Page.enable");
  await renderer.send("Page.bringToFront");
  await renderer.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  if (packagedExecutable) {
    const bundle = await main.evaluate(`(()=>{
      const path=process.getBuiltinModule('path');
      const fs=process.getBuiltinModule('fs');
      const requireFromBundle=process.getBuiltinModule('module').createRequire(path.join(process.resourcesPath,'app.asar','out','main','index.js'));
      const electron=requireFromBundle('electron');
      return {isPackaged:electron.app.isPackaged,userData:electron.app.getPath('userData'),executable:process.execPath,
        resources:process.resourcesPath,archiveExists:fs.existsSync(path.join(process.resourcesPath,'app.asar')),
        yaml:requireFromBundle.resolve('yaml'),historyWorkerExists:fs.existsSync(path.join(process.resourcesPath,'history-import','worker.cjs'))};
    })()`);
    const normalized = (value) => resolve(value).replaceAll("\\", "/").toLowerCase();
    assert.equal(bundle.isPackaged, true, "The inspected app must actually be packaged");
    assert.equal(normalized(bundle.userData), normalized(profile), "Packaged smoke must use the isolated profile");
    assert.equal(normalized(bundle.executable), normalized(packagedExecutable));
    assert.equal(bundle.archiveExists, true);
    assert.equal(bundle.historyWorkerExists, true);
    const yaml = normalized(bundle.yaml);
    assert.ok(["app.asar/node_modules/yaml/", "app.asar.unpacked/node_modules/yaml/"].some((segment) =>
      yaml.startsWith(normalized(bundle.resources) + "/" + segment)), `YAML resolved outside the packaged application: ${yaml}`);
    record("The real packaged executable uses the isolated profile, an actual app.asar YAML dependency, and its packaged history worker.");
  }
  if (restarting) {
    await until("Boolean(window.mingshen?.bootstrap)");
    await renderer.evaluate("window.mingshen.bootstrap({paged:true})");
    return;
  }
  await acceptPolicies();
  await renderer.evaluate(`(async()=>{
    for(const item of await window.mingshen.listMcpServers())if(item.enabled)await window.mingshen.setMcpServerEnabled(item.id,false);
    await window.mingshen.setModelRetrySettings({maxRetries:0});
    const provider=await window.mingshen.createProvider({name:'V138 seed',
      baseUrl:${quote(`${fixtureOrigin}/seed/v1`)},protocol:'openai_chat_completions',authMode:'bearer',
      apiKey:${quote(secret)},keyLabel:'Synthetic fixture',neverReveal:true});
    const view=await window.mingshen.createModel({providerId:provider.id,modelId:'v138-seed',displayName:'V138 seed',
      contextWindow:128000,maxOutputTokens:1024,inputModalities:['text'],outputModalities:['text'],
      toolCalls:true,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    const model=view.models.find(item=>item.modelId==='v138-seed');
    if(!model)throw new Error('Seed model was not created');
    const session=await window.mingshen.createSession({title:'V138 isolated import',providerId:provider.id,
      modelId:model.id,workspacePath:${quote(workspace)},reasoningLevel:null,permissionMode:'full_access',executionMode:'host'});
    await window.mingshen.setProjectMemoryEnabled(session.id,false);
    await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),defaultLayout:'chat'});
    globalThis.__v138SessionId=session.id;
    return true;
  })()`);
  fixtureSession = await renderer.evaluate("globalThis.__v138SessionId");
  await reload();
}

async function stop() {
  if (!child) return;
  const current = child;
  const ended = current.exitCode !== null || current.signalCode !== null
    ? Promise.resolve() : new Promise((done) => current.once("exit", done));
  await Promise.race([main?.evaluate(`(()=>{
    const electron=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron');
    if(globalThis.__v138OriginalOpenDialog)electron.dialog.showOpenDialog=globalThis.__v138OriginalOpenDialog;
    if(globalThis.__v138OriginalFetch)globalThis.fetch=globalThis.__v138OriginalFetch;
    return true;
  })()`).catch(() => undefined), sleep(2_000)]);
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
}

async function result(success, error) {
  await mkdir(evidence, { recursive: true });
  const path = join(evidence, success ? "result.json" : "failure.json");
  const content = JSON.stringify({
    success, passed, screenshots, measurements, providerRequests, exceptions, fixtureErrors,
    failure: error ? String(error.stack || error) : null,
    boundaries: [
      "Isolated temporary home, profile and workspace; synthetic credentials and loopback provider only.",
      "The file chooser is directed to owned fixtures; scanning, preview, import and provider requests use production code.",
      "Fixture checks do not certify every upstream installation layout, paid model, operating-system theme, DPI or assistive technology.",
      "No real profile, key, installer, network provider or user database is used.",
      ...(packagedExecutable ? ["Packaged mode runs the actual executable and verifies its ASAR and history worker with synthetic profiles; it does not run the installer itself."] : []),
    ],
  }, null, 2);
  assert.ok(!content.includes(secret) && !content.includes(manualSecret), "Result must not leak synthetic credentials");
  await writeFile(path, content);
  return path;
}

try {
  await Promise.all([workspace, profile, home, evidence].map((path) => mkdir(path, { recursive: true })));
  await writeFile(join(workspace, "README.md"), "# V138 isolated smoke workspace\n");
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  for (const fixtureServer of [secondaryServer, redirectServer]) await new Promise((done, reject) => {
    fixtureServer.once("error", reject);
    fixtureServer.listen(0, "127.0.0.1", done);
  });
  fixtureOrigin = `http://127.0.0.1:${server.address().port}`;
  secondaryOrigin = `http://127.0.0.1:${secondaryServer.address().port}`;
  redirectOrigin = `http://127.0.0.1:${redirectServer.address().port}`;
  const fixtures = await createFixtures();
  const sourceDirectories = [resolve(fixtures.trae, ".."), resolve(fixtures.ccswitch, "..")];
  const beforeFiles = await Promise.all(sourceDirectories.map((directory) => readdir(directory).then((files) => files.sort())));
  const hash = async (path) => createHash("sha256").update(await readFile(path)).digest("hex");
  const staticSources = [fixtures.codex, fixtures.codexCustom, fixtures.claude, fixtures.zcode, fixtures.workbuddy,
    fixtures.codexplusplus, fixtures.magpie, fixtures.commandcode, fixtures.deepseek_harness, fixtures.deepseekHistory,
    fixtures.opencode, fixtures.qoder];
  const staticHashes = await Promise.all(staticSources.map(hash));
  const beforeHashes = await Promise.all([fixtures.trae, fixtures.ccswitch].map(hash));
  await launch();
  assert.ok(fixtureSession, "An isolated initial session is required");

  const sources = ["zcode", "trae", "workbuddy", "codex", "claude_code", "codexplusplus", "ccswitch", "magpie", "commandcode", "deepseek_harness", "opencode", "qoder"];
  const detected = await renderer.evaluate(`window.mingshen.scanLocalModels({sources:${quote(sources)}})`);
  assert.deepEqual(detected.sources.map((item) => item.source), sources);
  assert.ok(Date.parse(detected.expiresAt) > Date.now());
  for (const source of sources) {
    assert.equal(detected.sources.find((item) => item.source === source)?.status, "found", `${source}: synthetic source was not found`);
    assert.ok(detected.candidates.some((candidate) => candidate.source === source && candidate.models.length), `${source}: no model candidates`);
  }
  const magpieDetected = detected.candidates.find((candidate) => candidate.source === "magpie");
  assert.equal(magpieDetected?.credentialAvailable, true);
  assert.ok(magpieDetected.models.some((model) => model.modelId === "v138-magpie-one"));
  assert.ok(!JSON.stringify(detected).includes(secret) && !JSON.stringify(detected).includes(manualSecret));
  assert.deepEqual(await Promise.all([fixtures.trae, fixtures.ccswitch].map(hash)), beforeHashes);
  assert.deepEqual(await Promise.all(staticSources.map(hash)), staticHashes);
  assert.deepEqual(await Promise.all(sourceDirectories.map((directory) => readdir(directory).then((files) => files.sort()))), beforeFiles);
  assert.equal(detected.candidates.find((candidate) => candidate.source === "trae")?.connectionRequired, true);
  assert.equal(detected.candidates.find((candidate) => candidate.source === "commandcode")?.credentialAvailable, false);
  for (const source of ["deepseek_harness", "opencode"])
    assert.equal(detected.candidates.find((candidate) => candidate.source === source)?.connectionRequired, true);
  assert.equal(detected.candidates.find((candidate) => candidate.source === "qoder")?.credentialAvailable, true);
  record("All twelve synthetic installed formats were scanned through real IPC without exposing credentials or changing source files; missing connections and available Qoder credentials were identified.");

  const cppOrigin = detected.candidates.find((candidate) => candidate.source === "codexplusplus" && candidate.models.some((model) => model.modelId === "v138-codexpp-origin"));
  const qoderIncomplete = detected.candidates.find((candidate) => candidate.source === "qoder" && candidate.models.some((model) => model.modelId === "v138-qoder-incomplete"));
  assert.ok(cppOrigin, "The pure-origin CodexPlusPlus model must be present in the IPC scan");
  assert.equal(cppOrigin.baseUrl, `${fixtureOrigin}/v1`);
  assert.equal(cppOrigin.protocol, "openai_responses");
  assert.equal(cppOrigin.credentialAvailable, true);
  assert.notEqual(cppOrigin.connectionRequired, true);
  assert.ok(qoderIncomplete, "The incomplete Qoder model must be present in the IPC scan");
  assert.equal(qoderIncomplete.baseUrl, "");
  assert.equal(qoderIncomplete.protocol, "openai_chat_completions");
  assert.equal(qoderIncomplete.connectionRequired, true);
  assert.equal(qoderIncomplete.credentialAvailable, false);
  assert.ok(!JSON.stringify({ cppOrigin, qoderIncomplete }).includes(secret));
  assert.equal(providerRequests.length, 0, "Scanning local source fixtures must not call a model gateway");
  assert.deepEqual(await Promise.all(staticSources.map(hash)), staticHashes);
  record("The real IPC scan recognizes a pure-origin CodexPlusPlus profile and requires a manually confirmed connection for an incomplete Qoder profile without leaking source credentials.");

  await setViewport(1440, 900);
  await openSettings();
  await scanUi();
  const cppOriginSelector = modelSelector("codexplusplus", "v138-codexpp-origin");
  const qoderIncompleteSelector = modelSelector("qoder", "v138-qoder-incomplete");
  const qoderIncompleteCandidate = '[data-testid=local-model-candidate][data-source=qoder]:has([data-model-id="v138-qoder-incomplete"])';
  assert.match(await renderer.evaluate('document.querySelector("[data-testid=local-model-status-codexplusplus]")?.textContent ?? ""'), /发现/);
  assert.match(await renderer.evaluate('document.querySelector("[data-testid=local-model-status-qoder]")?.textContent ?? ""'), /发现/);
  assert.equal(await renderer.evaluate(`document.querySelector(${quote(cppOriginSelector)})?.checked`), true);
  assert.equal(await renderer.evaluate(`document.querySelector(${quote(qoderIncompleteSelector)})?.checked`), false);
  assert.equal(await renderer.evaluate('document.body.innerText.includes(' + quote(secret) + ')'), false);
  await clearSelection();
  await click(cppOriginSelector);
  await click(qoderIncompleteSelector);
  assert.equal(await renderer.evaluate('Boolean(document.querySelector("[data-testid=local-model-missing-connection]"))'), true);
  assert.equal(await renderer.evaluate('Boolean(document.querySelector("[data-testid=local-model-missing-credentials]"))'), true);
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=local-model-import]")?.disabled'), true);
  await measureVisible("cpp-origin-qoder-manual-simple-zh-1440", qoderIncompleteCandidate);
  await fill(`${qoderIncompleteCandidate} [data-testid=local-model-alias]`, "V138 Qoder Incomplete UI");
  await fill(`${qoderIncompleteCandidate} [data-testid=local-model-connection-url]`, `${fixtureOrigin}/qoder-confirmed/v1`);
  await renderer.evaluate(`(()=>{const element=document.querySelector(${quote(`${qoderIncompleteCandidate} [data-testid=local-model-connection-protocol]`)});element.value='openai_chat_completions';element.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  await fill(`${qoderIncompleteCandidate} [data-testid=local-model-key]`, manualSecret);
  await click("[data-testid=local-model-import]");
  await until('Boolean(document.querySelector("[data-testid=local-model-result]"))', 60_000);
  const importedCompat = await renderer.evaluate("window.mingshen.bootstrap()");
  const importedCppOrigin = importedCompat.providers.find((provider) => provider.name === "V138 Codex++ Origin");
  const importedQoderIncomplete = importedCompat.providers.find((provider) => provider.name === "V138 Qoder Incomplete UI");
  assert.equal(importedCppOrigin?.baseUrl, `${fixtureOrigin}/v1`);
  assert.equal(importedCppOrigin?.protocol, "openai_responses");
  assert.ok(importedCppOrigin.models.some((model) => model.modelId === "v138-codexpp-origin"));
  assert.equal(importedQoderIncomplete?.baseUrl, `${fixtureOrigin}/qoder-confirmed/v1`);
  assert.equal(importedQoderIncomplete?.protocol, "openai_chat_completions");
  assert.ok(importedQoderIncomplete.models.some((model) => model.modelId === "v138-qoder-incomplete"));
  assert.ok(importedQoderIncomplete.keys.length && importedQoderIncomplete.keys.every((key) => key.neverReveal));
  assert.ok(!JSON.stringify(importedCompat).includes(secret) && !JSON.stringify(importedCompat).includes(manualSecret));
  assert.equal(providerRequests.length, 0, "Importing local source fixtures must not call a model gateway");
  assert.deepEqual(await Promise.all(staticSources.map(hash)), staticHashes);
  await closeSettings();
  record("The real settings UI shows both candidates, requires Qoder connection confirmation, and imports the selected synthetic models without contacting a provider or changing source files.");

  if (packagedExecutable) {
    assert.ok(detected.candidates.some((candidate) => candidate.source === "deepseek_harness" && candidate.models.some((model) => model.modelId === "v138-deepseek")), "The real packaged YAML worker must parse the fixture");
    const history = await renderer.evaluate("window.mingshen.scanLocalHistory({sources:['deepseek_harness']})");
    assert.equal(history.sources[0]?.status, "found");
    const candidate = history.candidates.find((item) => item.title === "V138 packaged history");
    assert.equal(candidate?.messageCount, 2);
    assert.ok(history.defaultModel, "The isolated seed model must be available");
    const imported = await renderer.evaluate(`window.mingshen.importLocalHistory({scanId:${quote(history.scanId)},candidateIds:[${quote(candidate.id)}]})`);
    assert.equal(imported.imported, 1);
    const messages = await renderer.evaluate(`window.mingshen.getSessionMessages(${quote(imported.sessionIds[0])})`);
    assert.ok(JSON.stringify(messages).includes("V138 packaged history question") && JSON.stringify(messages).includes("V138 packaged history response"));
    assert.deepEqual(await Promise.all(staticSources.map(hash)), staticHashes);
    assert.deepEqual(exceptions, []);
    assert.deepEqual(fixtureErrors, []);
    assert.deepEqual(await main.evaluate("globalThis.__v138BlockedNetwork"), []);
    record("The packaged DeepSeek YAML worker parses its real fixture and the packaged history worker scans and imports both messages without changing the source.");
  } else {

  assert.equal(process.platform, "win32", "The junction integration check must run on Windows");
  const junctionRoot = join(temporary, "junctions");
  const junctionTargetRoot = join(temporary, "junction-targets");
  await Promise.all([junctionRoot, junctionTargetRoot].map((path) => mkdir(path, { recursive: true })));
  const junctionCases = [];
  for (const source of ["workbuddy", "magpie", "trae", "ccswitch"]) {
    const targetDirectory = join(junctionTargetRoot, source);
    const junctionDirectory = join(junctionRoot, source);
    const file = join(targetDirectory, basename(fixtures[source]));
    await mkdir(targetDirectory, { recursive: true });
    await copyFile(fixtures[source], file);
    const marker = `v138-junction-${source}-only`;
    if (source === "workbuddy" || source === "magpie") {
      const data = JSON.parse(await readFile(file, "utf8"));
      if (source === "workbuddy") data[0].id = marker;
      else data.models = [{ id: marker, name: marker, native_endpoints: ["/v1/chat/completions"] }];
      await writeFile(file, JSON.stringify(data));
    } else {
      const database = new DatabaseSync(file);
      try {
        if (source === "trae") {
          const value = JSON.stringify({ solo_agent: [{ config_name: marker, display_name: marker }] });
          database.prepare("UPDATE ItemTable SET value=? WHERE key=?").run(value, "fixture.AI.agent.model.model_list_map");
        } else {
          const row = database.prepare("SELECT settings_config FROM providers WHERE id=? AND app_type=?").get("v138-cc", "workbuddy");
          const settings = JSON.parse(row.settings_config);
          settings.models = [{ id: marker, name: marker }];
          database.prepare("UPDATE providers SET settings_config=? WHERE id=? AND app_type=?")
            .run(JSON.stringify(settings), "v138-cc", "workbuddy");
        }
      } finally { database.close(); }
    }
    junctionCases.push({ source, targetDirectory, junctionDirectory, file, marker });
  }
  const fingerprintDirectory = async (directory) => {
    const names = (await readdir(directory)).sort();
    return { names, hashes: await Promise.all(names.map((name) => hash(join(directory, name)))) };
  };
  const junctionFixtureDirectories = junctionCases.flatMap(({ source, targetDirectory }) => [
    resolve(fixtures[source], ".."), targetDirectory,
  ]);
  const beforeJunction = await Promise.all(junctionFixtureDirectories.map(fingerprintDirectory));
  for (const { source, targetDirectory, junctionDirectory, file, marker } of junctionCases) {
    await symlink(targetDirectory, junctionDirectory, "junction");
    assert.equal((await lstat(junctionDirectory)).isSymbolicLink(), true, `${source}: expected a real directory junction`);
    assert.equal((await realpath(junctionDirectory)).toLowerCase(), (await realpath(targetDirectory)).toLowerCase());
    const scan = (path) => renderer.evaluate(`window.mingshen.scanLocalModels({sources:[${quote(source)}],customFiles:[{source:${quote(source)},path:${quote(path)}}]})`);
    const direct = await scan(file);
    assert.equal(direct.sources[0]?.status, "found", `${source}: the direct synthetic fixture must be readable`);
    assert.ok(direct.candidates.some((candidate) => candidate.models.some((model) => model.modelId === marker)), `${source}: direct fixture marker missing`);
    const linked = await scan(join(junctionDirectory, basename(file)));
    assert.equal(linked.sources[0]?.status, "error", `${source}: the junction must be refused`);
    assert.ok(!linked.candidates.some((candidate) => candidate.models.some((model) => model.modelId === marker)), `${source}: the linked fixture was read`);
  }
  assert.deepEqual(await Promise.all(junctionFixtureDirectories.map(fingerprintDirectory)), beforeJunction);
  record("Real Windows directory junctions to four owned fixtures are refused through IPC; direct files are readable, unique linked models are absent, and source/target contents remain unchanged.");

  const invalidFile = await renderer.evaluate(`window.mingshen.scanLocalModels({sources:['zcode'],customFiles:[{source:'zcode',path:${quote(fixtures.malformed)}}]})`);
  assert.equal(invalidFile.sources[0].status, "error");
  assert.equal(invalidFile.candidates.length, 0);
  record("Malformed local configuration produces a bounded source error through the real scan and does not create candidates.");

  const liveFixtures = [["trae", fixtures.trae], ["ccswitch", fixtures.ccswitch]];
  for (const [source, path] of liveFixtures) {
    const active = new DatabaseSync(path);
    try {
      active.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
      if (source === "trae") active.prepare("UPDATE ItemTable SET value=value||' ' WHERE key=?").run("fixture.AI.agent.model.model_list_map");
      else active.prepare("UPDATE providers SET name=? WHERE id=? AND app_type=?").run("V138 CCSwitch active", "v138-cc", "workbuddy");
      const directory = resolve(path, "..");
      const names = (await readdir(directory)).sort();
      const hashes = await Promise.all(names.map((name) => hash(join(directory, name))));
      const live = await renderer.evaluate(`window.mingshen.scanLocalModels({sources:[${quote(source)}]})`);
      assert.equal(live.sources[0].status, "error", `${source}: live WAL must require closing the source app`);
      assert.deepEqual((await readdir(directory)).sort(), names);
      assert.deepEqual(await Promise.all(names.map((name) => hash(join(directory, name)))), hashes);
    } finally { active.close(); }
  }
  record("A live WAL for Trae and CCSwitch is refused; database, WAL and shared-memory files and directory entries remain byte-for-byte unchanged by the Electron scan.");

  const gatewayWithoutKey = await renderer.evaluate(`window.mingshen.scanLocalModels({sources:['magpie'],magpieGateway:{baseUrl:${quote(`${secondaryOrigin}/v1`)}}})`);
  assert.equal(gatewayWithoutKey.candidates.length, 0);
  assert.ok(!providerRequests.some((request) => request.path === "/v1/models"));
  const gatewayWithKey = await renderer.evaluate(`window.mingshen.scanLocalModels({sources:['magpie'],magpieGateway:{baseUrl:${quote(`${secondaryOrigin}/v1`)},apiKey:${quote(secret)}}})`);
  assert.ok(gatewayWithKey.candidates.some((candidate) => candidate.source === "magpie" && candidate.models.some((model) => model.modelId === "v138-magpie-one")));
  assert.ok(providerRequests.some((request) => request.path === "/v1/models"));
  assert.ok(!JSON.stringify(gatewayWithKey).includes(secret));
  const invalidGateway = await renderer.evaluate(`window.mingshen.scanLocalModels({sources:['magpie'],magpieGateway:{baseUrl:'https://example.org/v1',apiKey:${quote(secret)}}}).then(value=>({value}),()=>({rejected:true}))`);
  assert.ok(invalidGateway.rejected || invalidGateway.value.sources[0].status === "error");
  const redirectedGateway = await renderer.evaluate(`window.mingshen.scanLocalModels({sources:['magpie'],magpieGateway:{baseUrl:${quote(`${redirectOrigin}/v1`)},apiKey:${quote(secret)}}}).then(value=>({value}),()=>({rejected:true}))`);
  assert.ok(redirectedGateway.rejected || redirectedGateway.value.sources[0].status === "error");
  assert.equal(providerRequests.some((request) => request.path === "/redirected-models"), false);
  assert.deepEqual(await main.evaluate("globalThis.__v138BlockedNetwork"), []);
  record("A different manually entered gateway needs its own key; its authenticated model list works, while a non-loopback gateway and redirect do not reach another host.");

  await setViewport(1440, 900);
  await openSettings();
  await chooseFixture("codex", fixtures.codexCustom);
  await scanUi();
  for (const source of sources)
    assert.equal(await renderer.evaluate(`Boolean(document.querySelector(${quote(`[data-testid=local-model-status-${source}]`)}))`), true);
  assert.equal(await renderer.evaluate(`document.querySelector(${quote(modelSelector("codex", "v138-codex-manual"))})?.checked`), true);
  assert.equal(await renderer.evaluate(`document.querySelector(${quote(modelSelector("trae", "v138-trae-one"))})?.checked`), false);
  assert.equal(await renderer.evaluate('document.body.innerText.includes(' + quote(secret) + ')'), false);
  await measure("simple-zh-results-1440");
  await measureVisible("twelve-sources-simple-zh-1440-statuses", ".local-model-import__statuses");
  await measureVisible("twelve-sources-simple-zh-1440-results", ".local-model-import__candidates");
  await fill("[data-testid=local-model-search]", "v138-codex-manual");
  assert.equal(await renderer.evaluate('document.querySelectorAll("[data-testid=local-model-model]").length'), 1);
  await fill("[data-testid=local-model-search]", "");
  record("Search filters the real scan results without disclosing locally discovered credentials.");
  await clearSelection();
  await click(modelSelector("codex", "v138-codex-manual"));
  const codexCandidate = '[data-testid=local-model-candidate][data-source=codex]:has([data-model-id="v138-codex-manual"])';
  await until('Boolean(document.querySelector("[data-testid=local-model-missing-credentials]"))');
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=local-model-import]")?.disabled'), true);
  await fill(`${codexCandidate} [data-testid=local-model-alias]`, "V138 Codex Custom");
  await fill(`${codexCandidate} [data-testid=local-model-key]`, manualSecret);
  await click("[data-testid=local-model-import]");
  await until('Boolean(document.querySelector("[data-testid=local-model-result]"))', 60_000);
  const afterCodex = await renderer.evaluate("window.mingshen.bootstrap()");
  const importedCodex = afterCodex.providers.find((provider) => provider.name === "V138 Codex Custom");
  assert.ok(importedCodex?.models.some((model) => model.modelId === "v138-codex-manual"));
  assert.ok(!JSON.stringify(afterCodex).includes(manualSecret));
  assert.ok(importedCodex.keys.every((key) => key.neverReveal));
  record("The real file picker routes an owned Codex fixture into the actual scan; missing credentials disable import until supplied, and the chosen model and custom provider name persist without revealing the key.");

  await scanUi();
  await clearSelection();
  await click(modelSelector("codex", "v138-codex-manual"));
  await fill(`${codexCandidate} [data-testid=local-model-alias]`, "V138 Codex Custom");
  if (await renderer.evaluate('document.querySelector("[data-testid=local-model-import]")?.disabled'))
    await fill(`${codexCandidate} [data-testid=local-model-key]`, manualSecret);
  await click("[data-testid=local-model-import]");
  await until('Boolean(document.querySelector("[data-testid=local-model-result]"))', 60_000);
  const duplicateResult = await renderer.evaluate('document.querySelector("[data-testid=local-model-result]")?.textContent');
  assert.match(duplicateResult, /跳过\s*1\s*个模型/);
  const afterRepeat = await renderer.evaluate("window.mingshen.bootstrap()");
  assert.equal(afterRepeat.providers.length, afterCodex.providers.length);
  assert.equal(afterRepeat.providers.find((provider) => provider.id === importedCodex.id).models.length, importedCodex.models.length);
  record("A repeated scan and import skips the existing model and does not duplicate or replace the imported provider.");

  await scanUi();
  await clearSelection();
  await click(modelSelector("trae", "v138-trae-one"));
  assert.equal(await renderer.evaluate('Boolean(document.querySelector("[data-testid=local-model-missing-connection]"))'), true);
  const traeCandidate = '[data-testid=local-model-candidate][data-source=trae]:has([data-model-id="v138-trae-one"])';
  await fill(`${traeCandidate} [data-testid=local-model-connection-url]`, `${fixtureOrigin}/trae/v1`);
  await renderer.evaluate(`(()=>{const element=document.querySelector(${quote(`${traeCandidate} [data-testid=local-model-connection-protocol]`)});element.value='openai_chat_completions';element.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  await fill(`${traeCandidate} [data-testid=local-model-key]`, manualSecret);
  await click("[data-testid=local-model-import]");
  await until('Boolean(document.querySelector("[data-testid=local-model-result]"))', 60_000);
  const afterTrae = await renderer.evaluate("window.mingshen.bootstrap()");
  assert.ok(afterTrae.providers.some((provider) => provider.models.some((model) => model.modelId === "v138-trae-one")));
  assert.ok(!afterTrae.providers.some((provider) => provider.models.some((model) => model.modelId === "v138-trae-two")));
  record("Trae models are initially unchecked because the cache has no connection details; selecting one requires a URL, protocol and key before import.");

  await scanUi();
  await clearSelection();
  for (const [source, id] of [["commandcode", "v138-command"], ["deepseek_harness", "v138-deepseek"], ["opencode", "v138-opencode"], ["qoder", "v138-qoder"]])
    await click(modelSelector(source, id));
  assert.equal(await renderer.evaluate('Boolean(document.querySelector("[data-testid=local-model-missing-connection]"))'), true);
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=local-model-import]")?.disabled'), true);
  for (const [source, id, label] of [["commandcode", "v138-command", "V138 CommandCode UI"], ["deepseek_harness", "v138-deepseek", "V138 DeepSeek UI"], ["opencode", "v138-opencode", "V138 OpenCode UI"], ["qoder", "v138-qoder", "V138 Qoder UI"]]) {
    const candidate = `[data-testid=local-model-candidate][data-source=${source}]:has([data-model-id=${quote(id)}])`;
    await fill(`${candidate} [data-testid=local-model-alias]`, label);
    if (source === "deepseek_harness" || source === "opencode") {
      await fill(`${candidate} [data-testid=local-model-connection-url]`, `${fixtureOrigin}/${source}/v1`);
      await renderer.evaluate(`(()=>{const element=document.querySelector(${quote(`${candidate} [data-testid=local-model-connection-protocol]`)});element.value='openai_chat_completions';element.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
    }
    if (source !== "qoder") await fill(`${candidate} [data-testid=local-model-key]`, manualSecret);
  }
  await click("[data-testid=local-model-import]");
  await until('Boolean(document.querySelector("[data-testid=local-model-result]"))', 60_000);
  const afterExtra = await renderer.evaluate("window.mingshen.bootstrap()");
  for (const [label, id] of [["V138 CommandCode UI", "v138-command"], ["V138 DeepSeek UI", "v138-deepseek"], ["V138 OpenCode UI", "v138-opencode"], ["V138 Qoder UI", "v138-qoder"]]) {
    const provider = afterExtra.providers.find((item) => item.name === label);
    assert.ok(provider?.models.some((model) => model.modelId === id), `${label}: selected model was not persisted`);
    assert.equal(provider.protocol, "openai_chat_completions");
    assert.ok(provider.keys.length && provider.keys.every((key) => key.neverReveal));
  }
  assert.ok(!JSON.stringify(afterExtra).includes(secret) && !JSON.stringify(afterExtra).includes(manualSecret));
  assert.deepEqual(await Promise.all(staticSources.map(hash)), staticHashes);
  record("The four new sources import through the real UI after required connection and credential completion; selected models persist and source files and secrets remain protected.");

  await scanUi();
  await clearSelection();
  await click(modelSelector("magpie", "v138-magpie-one"));
  await click(modelSelector("codexplusplus", "v138-codexpp-one"));
  const magpieCandidate = '[data-testid=local-model-candidate][data-source=magpie]:has([data-model-id="v138-magpie-one"])';
  await fill(`${magpieCandidate} [data-testid=local-model-alias]`, "V138 Magpie UI");
  await click("[data-testid=local-model-import]");
  await until('Boolean(document.querySelector("[data-testid=local-model-result]"))', 60_000);
  const imported = await renderer.evaluate("window.mingshen.bootstrap()");
  const gateway = imported.providers.find((provider) => provider.name === "V138 Magpie UI");
  const magpieModel = gateway?.models.find((model) => model.modelId === "v138-magpie-one");
  assert.ok(gateway && magpieModel, "The selected Magpie model must be persisted");
  assert.equal(gateway.models.some((model) => model.modelId === "v138-magpie-two"), false);
  assert.ok(imported.providers.some((provider) => provider.models.some((model) => model.modelId === "v138-codexpp-one")));
  assert.equal(imported.providers.some((provider) => provider.models.some((model) => model.modelId === "v138-codexpp-two")), false);
  assert.ok(!JSON.stringify(imported).includes(secret));
  record("Selecting one Magpie model and one Codex++ model imports only those models; the matching saved gateway retains its previously discovered credential without rendering it.");

  const chatSession = await renderer.evaluate(`(async()=>{
    const session=await window.mingshen.createSession({title:'V138 imported Magpie test',providerId:${quote(gateway.id)},
      modelId:${quote(magpieModel.id)},workspacePath:${quote(workspace)},reasoningLevel:null,permissionMode:'full_access',executionMode:'host'});
    await window.mingshen.setProjectMemoryEnabled(session.id,false);
    return session.id;
  })()`);
  assert.equal(magpieModel.contextWindow, 922000);
  const originalHandshake = await readFile(fixtures.magpie, "utf8");
  try {
    const handshake = JSON.parse(originalHandshake);
    handshake.models.find((model) => model.id === "v138-magpie-one").context = 200000;
    await writeFile(fixtures.magpie, JSON.stringify(handshake));
    await scanUi();
    await clearSelection();
    await click(modelSelector("magpie", "v138-magpie-one"));
    await fill(`${magpieCandidate} [data-testid=local-model-alias]`, "V138 Magpie UI");
    await click("[data-testid=local-model-import]");
    await until('Boolean(document.querySelector("[data-testid=local-model-result]"))', 60_000);
    assert.match(await renderer.evaluate('document.querySelector("[data-testid=local-model-result]").textContent'), /更新 1 个上下文窗口/);
    const refreshed = await renderer.evaluate("window.mingshen.bootstrap()");
    const updated = refreshed.providers.find((provider) => provider.id === gateway.id);
    assert.equal(updated.models.find((model) => model.id === magpieModel.id)?.contextWindow, 200000);
    assert.equal(updated.models.length, gateway.models.length);
    assert.equal((await renderer.evaluate(`window.mingshen.getSession(${quote(chatSession)})`)).modelId, magpieModel.id);
    assert.equal((await renderer.evaluate(`window.mingshen.getContextUsage(${quote(chatSession)})`)).contextWindow, 200000);
    await capture("magpie-200k-context-refresh");
    record("Reimport through the real UI refreshes 922K to 200K, reports the update, retains model IDs and existing session links, and supplies the new window to session context accounting.");
  } finally {
    await writeFile(fixtures.magpie, originalHandshake);
  }
  await renderer.evaluate(`window.mingshen.sendChat({sessionId:${quote(chatSession)},text:'Reply briefly to the local V138 fixture.'})`);
  await until(`(async()=>{const messages=await window.mingshen.getSessionMessages(${quote(chatSession)});const session=await window.mingshen.getSession(${quote(chatSession)});return session?.status==='idle'&&JSON.stringify(messages).includes('V138 synthetic gateway response.')})()`, 60_000);
  assert.ok(providerRequests.some((request) => request.path === "/v1/chat/completions" && request.model === "v138-magpie-one"));
  record("A session using the imported Magpie model made an authenticated real OpenAI-compatible streaming request to the local gateway and persisted its answer.");

  for (const [style, locale, theme, width, height] of [
    ["simple", "zh-CN", "day", 1440, 900], ["simple", "en", "night", 1040, 680],
    ["simple", "zh-CN", "night", 680, 680], ["simple", "en", "day", 680, 680],
    ["orbit", "zh-CN", "night", 1440, 900], ["orbit", "en", "day", 1040, 680],
    ["orbit", "zh-CN", "day", 680, 680], ["orbit", "en", "night", 680, 680],
  ]) {
    await present(style, locale, theme, width, height);
    await measure(`${style}-${locale}-${theme}-${width}`);
    if (style === "orbit" && locale === "en" && theme === "night" && width === 680) {
      await scanUi();
      assert.equal(await renderer.evaluate('document.querySelectorAll("[data-testid^=local-model-status-]").length'), 12);
      await measureVisible("twelve-sources-orbit-en-night-680-statuses", ".local-model-import__statuses");
      await measureVisible("twelve-sources-orbit-en-night-680-results", ".local-model-import__candidates");
    }
  }
  record("The import panel is measured in both interface styles, both languages, day/night and 1440/1040/680 viewports; screenshot evidence is saved for visual review.");

  const diagnosticPath = join(temporary, "diagnostics-export.json");
  await main.evaluate(`(()=>{
    const electron=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron');
    globalThis.__v138OriginalSaveDialog=electron.dialog.showSaveDialog;
    electron.dialog.showSaveDialog=async()=>({canceled:false,filePath:${quote(diagnosticPath)}});
    return true;
  })()`);
  try { await renderer.evaluate("window.mingshen.exportRuntimeLogs()"); }
  finally {
    await main.evaluate(`(()=>{
      const electron=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron');
      electron.dialog.showSaveDialog=globalThis.__v138OriginalSaveDialog;
      return true;
    })()`);
  }
  const diagnostics = await readFile(diagnosticPath, "utf8");
  assert.ok(!diagnostics.includes(secret) && !diagnostics.includes(manualSecret));
  assert.deepEqual(exceptions, []);
  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(await main.evaluate("globalThis.__v138BlockedNetwork"), []);
  record("Exported diagnostics do not expose either synthetic key; the fixture recorded no nonlocal fetch, uncaught exception or local-provider error.");

  const beforeRestart = await renderer.evaluate("window.mingshen.bootstrap({paged:true})");
  const requestsBeforeRestart = providerRequests.length;
  try {
    for (const contextWindow of [64000, 512000]) {
      await stop();
      const handshake = JSON.parse(originalHandshake);
      handshake.models.find((model) => model.id === "v138-magpie-one").context = contextWindow;
      await writeFile(fixtures.magpie, JSON.stringify(handshake));
      await launch(true);
      const state = await renderer.evaluate("window.mingshen.bootstrap({paged:true})");
      assert.equal(state.providers.length, beforeRestart.providers.length);
      const saved = state.providers.find((provider) => provider.id === gateway.id);
      assert.equal(saved.models.length, gateway.models.length);
      assert.equal(saved.models.find((model) => model.id === magpieModel.id)?.contextWindow, contextWindow);
      assert.equal((await renderer.evaluate(`window.mingshen.getSession(${quote(chatSession)})`)).modelId, magpieModel.id);
      assert.equal((await renderer.evaluate(`window.mingshen.getContextUsage(${quote(chatSession)})`)).contextWindow, contextWindow);
      assert.equal(providerRequests.length, requestsBeforeRestart, "Startup context synchronization must not call a model or gateway");
      assert.deepEqual(await main.evaluate("globalThis.__v138BlockedNetwork"), []);
    }
    assert.deepEqual(exceptions, []);
    record("Two real process restarts automatically follow changed Magpie windows (64K then 512K) without scanning/importing again or making network requests; existing model IDs, conversation links and effective CTX stay consistent.");
  } finally {
    await writeFile(fixtures.magpie, originalHandshake);
  }
  }
  await stop();
  const db = new DatabaseSync(join(profile, "mingshen.db"), { readOnly: true });
  try {
    assert.equal(db.prepare("pragma integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
  } finally { db.close(); }
  record("The isolated app exits and its SQLite database passes integrity and foreign-key checks.");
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
  for (const fixtureServer of [secondaryServer, redirectServer]) {
    fixtureServer.closeAllConnections();
    if (fixtureServer.listening) await new Promise((done) => fixtureServer.close(done));
  }
  const normalized = resolve(temporary);
  assert.ok(normalized.startsWith(resolve(tmpdir()) + sep) && basename(normalized).startsWith("mingshen-v138-local-model-"), "Unsafe temporary cleanup path");
  await rm(normalized, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}
