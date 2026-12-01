import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer as createPortServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { experimentalExecutable } from "./experimental-executable.mjs";
import { createProtocolFixture } from "./v138-image-protocol-fixture.mjs";
import { DatabaseSync } from "node:sqlite";

// Use only a fresh build, a disposable profile and synthetic loopback data.
const require = createRequire(resolve("apps/desktop/package.json"));
const { createCanvas } = require("@napi-rs/canvas");
const packagedInput = process.env.MSH_SMOKE_PACKAGED_EXE;
assert.ok(!packagedInput || isAbsolute(packagedInput), "MSH_SMOKE_PACKAGED_EXE must be an absolute executable path");
const packagedExecutable = packagedInput ? resolve(packagedInput) : null;
const temporary = await mkdtemp(join(tmpdir(), "mingshen-v138-image-protocol-"));
const home = join(temporary, "home");
const profile = join(temporary, "profile");
const workspace = join(temporary, "workspace");
const evidence = resolve(".impeccable/review", `v138-image-protocol-${Date.now()}`);
const key = `v138-synthetic-${randomUUID()}`;
const quote = JSON.stringify;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const passed = [], screenshots = [], geometry = [], exceptions = [], legacySeeds = [];
let child, main, renderer, origin, packagedBinding, environment, mainPort, rendererPort;

function fixturePng(background, foreground) {
  const canvas = createCanvas(128, 96);
  const context = canvas.getContext("2d");
  context.fillStyle = background;
  context.fillRect(0, 0, 128, 96);
  context.fillStyle = foreground;
  context.fillRect(13, 17, 66, 55);
  return canvas.toBuffer("image/png");
}

const outputImage = fixturePng("#164957", "#e3aa51");
const references = [
  fixturePng("#555e9b", "#e6d8a0"), fixturePng("#692b33", "#aee1b7"),
  fixturePng("#3a6958", "#f4b67b"), fixturePng("#335d91", "#e99b88"),
];
const { server, requests, fixtureErrors } = createProtocolFixture({
  imageBase64: outputImage.toString("base64"),
  referenceBase64: references.map((image) => image.toString("base64")),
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
        ? item.type === "node" : item.type === "page" && /\/renderer\/index\.html(?:[?#]|$)/.test(item.url)));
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

async function until(expression, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (await renderer.evaluate(expression)) return; }
    catch (error) { if (!/context|reload|destroyed|navigat/i.test(String(error))) throw error; }
    await sleep(80);
  }
  throw new Error(`Timed out: ${expression}`);
}

async function api(name, ...args) {
  return renderer.evaluate(`window.mingshen[${quote(name)}](...${quote(args)})`);
}

async function click(selector) {
  await until(`(()=>{const e=document.querySelector(${quote(selector)});if(!e||e.disabled||e.closest('[hidden]'))return false;
    const s=getComputedStyle(e),r=e.getBoundingClientRect();if(s.display==='none'||s.visibility!=='visible'||r.width<1||r.height<1)return false;
    e.scrollIntoView({block:'nearest',inline:'nearest'});e.click();return true})()`);
}

async function fill(selector, text) {
  await until(`Boolean(document.querySelector(${quote(selector)})?.getBoundingClientRect().width)`);
  await renderer.evaluate(`(()=>{const e=document.querySelector(${quote(selector)});e.scrollIntoView({block:'nearest'});e.focus();e.select();return true})()`);
  await renderer.send("Input.insertText", { text });
  await until(`document.querySelector(${quote(selector)})?.value===${quote(text)}`);
}

async function selectValue(selector, value) {
  await renderer.evaluate(`(()=>{const e=document.querySelector(${quote(selector)});if(!(e instanceof HTMLSelectElement)||e.disabled)throw Error('select unavailable');
    e.value=${quote(value)};e.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  await until(`document.querySelector(${quote(selector)})?.value===${quote(value)}`);
}

async function openSurface() {
  await click('[data-surface-action="image-studio"]');
  await until(`(()=>{const e=document.querySelector('.app-studio-host[data-app-surface="image-studio"]');
    return Boolean(e&&e.getBoundingClientRect().width&&document.querySelector('.image-studio__header'))})()`);
}

async function setInspector() {
  if (await renderer.evaluate('document.querySelector("#image-studio-inspector")?.hidden!==false'))
    await click('[data-testid=image-inspector-toggle]');
  await until('document.querySelector("#image-studio-inspector")?.hidden===false');
}

async function reload() {
  await renderer.evaluate('globalThis.__imageProtocolReload="old";true');
  await renderer.send("Page.reload");
  await until('globalThis.__imageProtocolReload===undefined&&Boolean(document.querySelector(".app-shell"))');
}

async function capture(name) {
  const result = await renderer.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  const path = join(evidence, `${name}.png`);
  await writeFile(path, Buffer.from(result.data, "base64"));
  screenshots.push(path);
}

async function inspectLayout(style, locale, width) {
  await renderer.evaluate(`(async()=>{await window.mingshen.desktopAction('locale',${quote(locale)});
    localStorage.setItem('mingshen.locale',${quote(locale)});localStorage.setItem('mingshen.theme','day');
    await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:${quote(style)}})})()`);
  await renderer.send("Emulation.setDeviceMetricsOverride", { width, height: 680, deviceScaleFactor: 1, mobile: false });
  await reload();
  await until(`document.documentElement.dataset.interfaceStyle===${quote(style)}&&document.documentElement.lang===${quote(locale)}`);
  await openSurface();
  await setInspector();
  await renderer.evaluate('document.querySelector("[data-testid=image-generation-settings]").scrollIntoView({block:"start"});true');
  await sleep(150);
  const layout = await renderer.evaluate(`(()=>{const names=['image-api-protocol','image-parameter-mode','image-response-format'];
    const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};
    return {viewport:{width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth},
      controls:names.map(name=>({name,...rect(document.querySelector('[data-testid="'+name+'"]'))})),
      endpoint:rect(document.querySelector('[data-testid=image-generation-endpoint] output'))}})()`);
  assert.ok(layout.viewport.scrollWidth <= width + 1, `${style}/${locale}/${width}: document overflow`);
  for (const control of [...layout.controls, layout.endpoint]) {
    assert.ok(control.width > 0 && control.height > 0 && control.left >= -1 && control.right <= width + 1 && control.top >= -1 && control.bottom <= 681,
      `${style}/${locale}/${width}: control outside viewport ${JSON.stringify(control)}`);
  }
  for (let i = 1; i < layout.controls.length; i++)
    assert.ok(layout.controls[i - 1].bottom <= layout.controls[i].top + 1, `${style}/${locale}/${width}: controls overlap`);
  const name = `${style}-${locale}-${width}`;
  geometry.push({ name, ...layout });
  await capture(name);
}

async function inspectCompatibleLayout(style, locale, width) {
  await renderer.evaluate(`(async()=>{await window.mingshen.desktopAction('locale',${quote(locale)});
    localStorage.setItem('mingshen.locale',${quote(locale)});localStorage.setItem('mingshen.theme','day');
    await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:${quote(style)}})})()`);
  await renderer.send("Emulation.setDeviceMetricsOverride", { width, height: 680, deviceScaleFactor: 1, mobile: false });
  await reload();
  await until(`document.documentElement.dataset.interfaceStyle===${quote(style)}&&document.documentElement.lang===${quote(locale)}`);
  await openSurface();
  await setInspector();
  await selectValue('[data-testid=image-api-protocol]', "openai_images");
  await selectValue('[data-testid=image-parameter-mode]', "compatible");
  await until(`(async()=>(await window.mingshen.getImageStudioWorkspace()).generation.parameterMode==='compatible')()`);
  await until('Boolean(document.querySelector("[data-testid=image-compatible-size]"))');
  const targets = [
    ["protocol", '[data-testid=image-api-protocol]'],
    ["endpoint", '[data-testid=image-generation-endpoint] output'],
    ["mode", '[data-testid=image-parameter-mode]'],
    ["size", '[data-testid=image-compatible-size]'],
    ["format", '[data-testid=image-response-format]'],
    ["count1", '.image-choice-grid--count button:nth-of-type(1)'],
    ["count4", '.image-choice-grid--count button:nth-of-type(4)'],
    ["count5", '.image-choice-grid--count button:nth-of-type(5)'],
    ["customCount", '.image-choice-grid--count input[type=number]'],
    ["generate", '[data-testid=image-generate]'],
  ];
  const layout = await renderer.evaluate(`(()=>{const panel=document.querySelector('#image-studio-inspector');
    const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};
    const controls=${quote(targets)}.map(([name,selector])=>{const e=document.querySelector(selector);if(!e)throw Error('Missing '+selector);
      e.scrollIntoView({block:'nearest',inline:'nearest'});const r=rect(e),p=rect(panel);
      const hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
      return {name,...r,panel:p,contentTop:r.top+panel.scrollTop,contentBottom:r.bottom+panel.scrollTop,
        disabled:Boolean(e.disabled),hit:Boolean(hit&&(hit===e||e.contains(hit))),
        textOverflow:e instanceof HTMLButtonElement&&e.scrollWidth>e.clientWidth+1,max:e.getAttribute('max')};});
    return {viewport:{width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth},controls}})()`);
  assert.ok(layout.viewport.scrollWidth <= width + 1, `${style}/${locale}/${width}: compatibility document overflow`);
  for (const control of layout.controls) {
    assert.ok(control.width > 0 && control.height > 0 && control.left >= Math.max(-1, control.panel.left - 1) &&
      control.right <= Math.min(width + 1, control.panel.right + 1) && control.top >= Math.max(-1, control.panel.top - 1) &&
      control.bottom <= Math.min(681, control.panel.bottom + 1), `${style}/${locale}/${width}: clipped ${JSON.stringify(control)}`);
    assert.ok(control.disabled || control.hit, `${style}/${locale}/${width}: obscured ${JSON.stringify(control)}`);
    assert.equal(control.textOverflow, false, `${style}/${locale}/${width}: button text overflow ${JSON.stringify(control)}`);
  }
  const byName = Object.fromEntries(layout.controls.map((control) => [control.name, control]));
  assert.equal(byName.format.disabled, true);
  assert.equal(byName.count1.disabled, false);
  assert.equal(byName.count4.disabled, false);
  assert.equal(byName.count5.disabled, true);
  assert.equal(byName.customCount.max, "4");
  assert.ok(byName.mode.contentBottom <= byName.size.contentTop + 1, `${style}/${locale}/${width}: mode overlaps compatibility size`);
  assert.ok(byName.size.contentBottom <= byName.format.contentTop + 1, `${style}/${locale}/${width}: compatibility size overlaps response format`);
  const name = `compatible-${style}-${locale}-${width}`;
  geometry.push({ name, ...layout });
  await renderer.evaluate('document.querySelector("[data-testid=image-parameter-mode]").scrollIntoView({block:"center"});true');
  await sleep(150);
  await capture(name);
}

function requestFor(marker) {
  const matches = requests.filter((entry) => entry.marker === marker);
  assert.equal(matches.length, 1, `${marker}: expected exactly one upstream request`);
  assert.equal(matches[0].method, "POST");
  return matches[0];
}

function assertImagesAuto(request, model, marker, referenceCount = 0) {
  assert.equal(request.path, referenceCount ? "/v1/images/edits" : "/v1/images/generations");
  assert.equal(request.body.model, model);
  const newline = referenceCount ? "\r\n" : "\n";
  assert.equal(request.body.prompt, `${marker}${newline}${newline}Avoid these elements: ${marker}_NEGATIVE`);
  assert.equal(request.body.n, referenceCount ? "1" : 1);
  assert.equal(request.body.size, "auto");
  assert.equal(request.body.quality, "auto");
  assert.equal("response_format" in request.body, false);
}

function seedLegacyWorkspace({ marker, model, legacyProtocol, referenceIds }) {
  assert.ok(!child || child.exitCode !== null || child.signalCode !== null, "Cannot edit the isolated database while Electron is running");
  const database = new DatabaseSync(join(profile, "mingshen.db"));
  try {
    const settingKey = "image.studio.workspace.v1";
    const row = database.prepare("select value_json from app_settings where key = ?").get(settingKey);
    assert.ok(row, "Expected a saved isolated workspace before writing the legacy fixture");
    const stored = JSON.parse(row.value_json);
    stored.imageModel = model;
    stored.prompt = marker;
    stored.negativePrompt = `${marker}_NEGATIVE`;
    stored.selectedAssetIds = referenceIds;
    stored.generation.referenceEnabled = referenceIds.length > 0;
    stored.generation.resolution = "auto";
    stored.generation.aspectRatio = "auto";
    stored.generation.quality = "auto";
    stored.generation.imageCount = 1;
    stored.generation.transparentBackground = false;
    if (legacyProtocol === "missing") {
      delete stored.generation.apiProtocol;
      delete stored.generation.parameterMode;
      delete stored.generation.responseFormat;
    } else {
      stored.generation.apiProtocol = "provider";
      stored.generation.parameterMode = "standard";
      stored.generation.responseFormat = "default";
    }
    const result = database.prepare("update app_settings set value_json = ? where key = ?").run(JSON.stringify(stored), settingKey);
    assert.equal(result.changes, 1);
    const reread = JSON.parse(database.prepare("select value_json from app_settings where key = ?").get(settingKey).value_json);
    assert.equal(reread.prompt, marker);
    assert.deepEqual(reread.imageModel, model);
    assert.deepEqual(reread.selectedAssetIds, referenceIds);
    if (legacyProtocol === "missing") {
      for (const field of ["apiProtocol", "parameterMode", "responseFormat"]) assert.equal(Object.hasOwn(reread.generation, field), false);
    } else assert.equal(reread.generation.apiProtocol, "provider");
    legacySeeds.push({ marker, legacyProtocol, referenceCount: referenceIds.length, checkedRawDatabase: true });
  } finally { database.close(); }
}

function assertAsset(asset, prompt, negative) {
  assert.ok(asset, `${prompt}: generated asset missing`);
  assert.equal(asset.source, "generated");
  assert.equal(asset.prompt, prompt);
  assert.equal(asset.negativePrompt, negative);
  assert.equal(asset.promptOrigin, "mingshen_generated");
  assert.equal(asset.promptMetadataVersion, 1);
}

async function saveResult(success, error) {
  await mkdir(evidence, { recursive: true });
  const path = join(evidence, success ? "result.json" : "failure.json");
  const content = JSON.stringify({ success, passed, screenshots, geometry, exceptions, fixtureErrors, legacySeeds, packagedBinding: packagedBinding ?? null,
    requests: requests.map(({ method, path, contentType, marker, body, status }) => ({ method, path, marker, model: body?.model, status, contentType: contentType.split(";")[0] })),
    failure: error ? String(error.stack || error) : null,
    boundaries: ["Isolated profile and synthetic loopback provider; no paid provider or real account.",
      "UI and IPC exercise the actual application; protocol fixtures do not establish upstream vendor compatibility.",
      "Viewport geometry is not an accessibility or native DPI certification.",
      "Synthetic legacy profile rows are written only after the isolated app exits; this is not an installed-version upgrade test.",
      "Provider prose accompanying a generated image is not asserted as a persisted result; original positive and negative prompts are checked.",
      ...(packagedExecutable ? ["The unpacked packaged executable and its ASAR are checked; the installer is not run."] : [])],
  }, null, 2).replaceAll(key, "[redacted]");
  assert.equal(content.includes(key), false);
  await writeFile(path, content);
  return path;
}

async function launchApp() {
  mainPort = await freePort(); rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  const args = [`--inspect=${mainPort}`, ...(packagedExecutable ? [] : ["."]), `--remote-debugging-port=${rendererPort}`,
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`];
  child = spawn(packagedExecutable ?? experimentalExecutable(), args, {
    cwd: packagedExecutable ? dirname(packagedExecutable) : resolve("apps/desktop"), env: environment, windowsHide: true, stdio: "ignore",
  });
  main = await connect(mainPort, "main");
  await main.send("Runtime.enable");
  await main.evaluate(`(()=>{const original=globalThis.fetch;globalThis.__imageProtocolBlocked=[];globalThis.fetch=(input,options)=>{
    const target=new URL(String(input&&typeof input==='object'&&'url' in input?input.url:input));
    if(target.origin===${quote(origin)})return original(input,options);
    if(target.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));
    globalThis.__imageProtocolBlocked.push(target.origin);return Promise.reject(Error('isolated fixture blocked nonlocal network'))};return true})()`);
  renderer = await connect(rendererPort, "renderer");
  await renderer.send("Runtime.enable");
  await renderer.send("Page.enable");
  if (packagedExecutable) {
    packagedBinding = await main.evaluate(`(()=>{
      const path=process.getBuiltinModule('path'),fs=process.getBuiltinModule('fs');
      const requireFromBundle=process.getBuiltinModule('module').createRequire(path.join(process.resourcesPath,'app.asar','out','main','index.js'));
      const electron=requireFromBundle('electron');
      return {isPackaged:electron.app.isPackaged,userData:electron.app.getPath('userData'),executable:process.execPath,
        electronVersion:process.versions.electron,type:process.type,archiveExists:fs.existsSync(path.join(process.resourcesPath,'app.asar'))};
    })()`);
    const normalized = (value) => resolve(value).replaceAll("\\", "/").toLowerCase();
    assert.equal(packagedBinding.isPackaged, true, "The inspected app must actually be packaged");
    assert.equal(normalized(packagedBinding.userData), normalized(profile), "Packaged smoke must use the isolated profile");
    assert.equal(normalized(packagedBinding.executable), normalized(packagedExecutable), "The inspected app must be the requested executable");
    assert.equal(packagedBinding.archiveExists, true, "The packaged app.asar must exist");
  }
}

async function stopApp() {
  if (!child) return;
  const blocked = main ? await main.evaluate("globalThis.__imageProtocolBlocked").catch((error) => error) : [];
  const ended = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((done) => child.once("exit", done));
  main?.close(); main = undefined;
  await Promise.race([renderer?.evaluate('setTimeout(()=>void window.mingshen.desktopAction("quit"),50);true').catch(() => undefined), sleep(2_000)]);
  await Promise.race([ended, sleep(8_000)]);
  renderer?.close();
  const forced = child.exitCode === null && child.signalCode === null;
  if (forced) { child.kill(); await Promise.race([ended, sleep(5_000)]); }
  assert.ok(child.exitCode !== null || child.signalCode !== null, "Owned Electron did not exit");
  child = undefined; renderer = undefined; main = undefined;
  assert.deepEqual(blocked, []);
  assert.equal(forced, false, "The isolated app must close normally before its database is edited");
}

try {
  const appData = join(home, "AppData", "Roaming"), localAppData = join(home, "AppData", "Local");
  const programData = join(temporary, "program-data"), childTemp = join(temporary, "child-temp");
  await Promise.all([home, profile, workspace, appData, localAppData, programData, childTemp, evidence].map((path) => mkdir(path, { recursive: true })));
  await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  origin = `http://127.0.0.1:${server.address().port}`;
  environment = { ...process.env };
  const overrides = { HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData, ProgramData: programData, TEMP: childTemp, TMP: childTemp,
    CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"), WORKBUDDY_CONFIG_DIR: join(home, ".workbuddy"),
    ZCODE_HOME: join(home, ".zcode"), CODEX_PLUS_STATE_DIR: join(home, ".codex-session-delete"), DSH_HOME: join(home, ".dsh"),
    XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"), QODER_CONFIG_DIR: join(home, ".qoder"),
    MSH_EXPERIMENTAL: "1", MSH_USER_DATA_DIR: profile, MSH_DISABLE_AUTO_DEPENDENCIES: "1", MSH_NOTIFICATION_FIXTURE: "1" };
  for (const [name, value] of Object.entries(overrides)) {
    for (const existing of Object.keys(environment)) if (existing.toUpperCase() === name.toUpperCase()) delete environment[existing];
    environment[name] = value;
  }
  for (const name of Object.keys(environment)) if (["ELECTRON_RUN_AS_NODE", "NODE_PATH", "NODE_OPTIONS", "ZCODE_DATA_BASE_DIR", "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "OPENCODE_DB", "QODER_PROJECTS_DIR", "QODERCN_CONFIG_DIR"].includes(name.toUpperCase())) delete environment[name];
  await launchApp();
  await until('Boolean(document.querySelector(".policy-consents"))');
  await renderer.evaluate('Promise.resolve(window.mingshen.readPolicy("terms","zh-CN")).catch(()=>null)');
  await sleep(5_200);
  await renderer.evaluate('document.querySelectorAll(".policy-consents input").forEach(e=>e.click());true');
  for (const text of ["同意并继续", "开始使用"])
    await until(`(()=>{const e=[...document.querySelectorAll('.policy-dialog button')].find(e=>!e.disabled&&e.textContent.trim()===${quote(text)});if(!e)return false;e.click();return true})()`);
  await until('!document.querySelector(".policy-dialog")');

  const configured = await renderer.evaluate(`(async()=>{
    for(const item of await window.mingshen.listMcpServers())if(item.enabled)await window.mingshen.setMcpServerEnabled(item.id,false);
    const result={};
    for(const [name,protocol,modelId] of [['images','openai_images','v138-protocol-image'],['chat','openai_chat_completions','v138-chat-image'],['responses','openai_responses','v138-responses-image']]){
      const provider=await window.mingshen.createProvider({name:'V138 synthetic '+name,baseUrl:${quote(`${origin}/v1`)},protocol,authMode:'bearer',apiKey:${quote(key)},keyLabel:'Synthetic',neverReveal:true});
      const catalog=await window.mingshen.createModel({providerId:provider.id,modelId,displayName:'V138 '+name,contextWindow:1,maxOutputTokens:1,inputModalities:['text'],outputModalities:['image'],toolCalls:false,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
      result[name]={providerId:provider.id,modelId:catalog.models.find(item=>item.modelId===modelId).id};
    }
    const state=await window.mingshen.getImageStudioWorkspace();
    result.initialGeneration=state.generation;
    await window.mingshen.saveImageStudioWorkspace({...state,imageModel:result.chat,prompt:'V138_UI_IMAGES',negativePrompt:'V138_UI_IMAGES_NEGATIVE',generation:{...state.generation,parameterMode:'standard',responseFormat:'default',resolution:'auto',aspectRatio:'auto',quality:'auto',imageCount:1,referenceEnabled:false}});
    return result;
  })()`);
  for (const model of [configured.images, configured.chat, configured.responses]) assert.ok(model.providerId && model.modelId);
  assert.equal(configured.initialGeneration.apiProtocol, "openai_images", "New workspaces must default to Images");
  await reload();
  await openSurface();
  await setInspector();
  await until('document.querySelector("[data-testid=image-prompt]")?.value==="V138_UI_IMAGES"');
  await until(`document.querySelector('[data-testid=image-generation-endpoint] output')?.title===${quote(`${origin}/v1/images/generations`)}`);
  await click('[data-testid=image-generate]');
  await until(`(async()=>{const s=await window.mingshen.getImageStudioWorkspace();return s.assets.some(a=>a.prompt==='V138_UI_IMAGES')})()`, 60_000);
  await until(`[...document.querySelectorAll('[data-testid=image-generation-request]')].some(e=>e.dataset.status==='completed'&&e.textContent.includes('V138_UI_IMAGES'))`, 60_000);
  let current = await api("getImageStudioWorkspace"), request;
  assertAsset(current.assets.find((asset) => asset.prompt === "V138_UI_IMAGES"), "V138_UI_IMAGES", "V138_UI_IMAGES_NEGATIVE");
  const ui = requestFor("V138_UI_IMAGES");
  assertImagesAuto(ui, "v138-chat-image", "V138_UI_IMAGES");
  passed.push("UI: a new workspace with a Chat provider defaults to Images, sends auto size/quality, and persists prompt provenance and completion.");

  await setInspector();
  await fill('[data-testid=image-prompt]', "V138_COMPAT_RETRY");
  await fill('[data-testid=image-negative-prompt]', "V138_COMPAT_RETRY_NEGATIVE");
  await until(`(async()=>{const s=await window.mingshen.getImageStudioWorkspace();return s.prompt==='V138_COMPAT_RETRY'&&s.negativePrompt==='V138_COMPAT_RETRY_NEGATIVE'})()`);
  const beforeCompatibleRetry = (await api("getImageStudioWorkspace")).assets.length;
  await click('[data-testid=image-generate]');
  await until(`[...document.querySelectorAll('[data-testid=image-generation-request]')].some(e=>e.dataset.status==='failed'&&e.textContent.includes('V138_COMPAT_RETRY'))`, 60_000);
  await sleep(600);
  assert.equal(requests.filter((entry) => entry.marker === "V138_COMPAT_RETRY").length, 1, "A 400 must not automatically resend the request");
  assert.equal((await api("getImageStudioWorkspace")).assets.length, beforeCompatibleRetry);
  await click('[data-testid=image-enable-compatible]');
  await until(`(async()=>(await window.mingshen.getImageStudioWorkspace()).generation.parameterMode==='compatible')()`);
  await sleep(600);
  assert.equal(requests.filter((entry) => entry.marker === "V138_COMPAT_RETRY").length, 1, "Enabling compatibility must not generate an image");
  assert.equal((await api("getImageStudioWorkspace")).assets.length, beforeCompatibleRetry);
  await reload();
  await openSurface();
  await setInspector();
  await until(`document.querySelector('[data-testid=image-parameter-mode]')?.value==='compatible'&&document.querySelector('[data-testid=image-prompt]')?.value==='V138_COMPAT_RETRY'`);
  assert.equal(requests.filter((entry) => entry.marker === "V138_COMPAT_RETRY").length, 1, "Reloading compatibility settings must not generate an image");
  await click('[data-testid=image-generate]');
  await until(`[...document.querySelectorAll('[data-testid=image-generation-request]')].some(e=>e.dataset.status==='completed'&&e.textContent.includes('V138_COMPAT_RETRY'))`, 60_000);
  const retryRequests = requests.filter((entry) => entry.marker === "V138_COMPAT_RETRY");
  assert.deepEqual(retryRequests.map((entry) => entry.status), [400, 200]);
  assert.deepEqual(Object.keys(retryRequests[1].body).sort(), ["model", "n", "prompt", "size"]);
  const afterCompatibleRetry = await api("getImageStudioWorkspace");
  assert.equal(afterCompatibleRetry.assets.length, beforeCompatibleRetry + 1);
  assertAsset(afterCompatibleRetry.assets.find((asset) => asset.prompt === "V138_COMPAT_RETRY"), "V138_COMPAT_RETRY", "V138_COMPAT_RETRY_NEGATIVE");
  await setInspector();
  await selectValue('[data-testid=image-parameter-mode]', "standard");
  await until(`(async()=>(await window.mingshen.getImageStudioWorkspace()).generation.parameterMode==='standard')()`);
  passed.push("Strict gateway: standard receives HTTP 400; the user enables compatibility without a request, then explicitly retries and saves both original prompts.");

  await setInspector();
  const referencePaths = await Promise.all(references.map(async (image, index) => {
    const path = join(temporary, `v138-ref-${index}.png`);
    await writeFile(path, image);
    return path;
  }));
  const documentNode = await renderer.send("DOM.getDocument", { depth: 1 });
  const referenceInput = await renderer.send("DOM.querySelector", { nodeId: documentNode.root.nodeId, selector: "[data-testid=image-reference-input]" });
  assert.ok(referenceInput.nodeId, "Reference upload input is missing");
  await renderer.send("DOM.setFileInputFiles", { nodeId: referenceInput.nodeId, files: referencePaths });
  await until(`document.querySelector('[data-testid=image-reference-toggle]')?.checked&&document.querySelectorAll('[data-testid=image-reference-item]').length===3&&Boolean(document.querySelector('[data-testid=image-reference-overflow]'))`, 60_000);
  await until(`(async()=>{const s=await window.mingshen.getImageStudioWorkspace();return s.selectedAssetIds.length===4&&s.generation.referenceEnabled})()`, 60_000);
  const afterUpload = await api("getImageStudioWorkspace");
  const refIds = afterUpload.selectedAssetIds;
  assert.equal(refIds.length, 4);
  assert.deepEqual(refIds.map((id) => afterUpload.assets.find((asset) => asset.id === id)?.name), referencePaths.map((_, index) => `v138-ref-${index}.png`));
  await fill('[data-testid=image-prompt]', "V138_UI_REFERENCE");
  await fill('[data-testid=image-negative-prompt]', "V138_UI_REFERENCE_NEGATIVE");
  await until(`(async()=>{const s=await window.mingshen.getImageStudioWorkspace();return s.prompt==='V138_UI_REFERENCE'&&s.negativePrompt==='V138_UI_REFERENCE_NEGATIVE'})()`);
  await click('[data-testid=image-generate]');
  await until(`[...document.querySelectorAll('[data-testid=image-generation-request]')].some(e=>e.dataset.status==='completed'&&e.textContent.includes('V138_UI_REFERENCE'))`, 60_000);
  const uiReference = requestFor("V138_UI_REFERENCE");
  assertImagesAuto(uiReference, "v138-chat-image", "V138_UI_REFERENCE", 3);
  assert.deepEqual(uiReference.body["image[]"].map((image) => image.base64), references.slice(0, 3).map((image) => image.toString("base64")));
  assertAsset((await api("getImageStudioWorkspace")).assets.find((asset) => asset.prompt === "V138_UI_REFERENCE"), "V138_UI_REFERENCE", "V138_UI_REFERENCE_NEGATIVE");
  await setInspector();
  await click('[data-testid=image-reference-toggle]');
  await until('document.querySelector("[data-testid=image-reference-toggle]")?.checked===false');
  passed.push("UI: uploading four references shows three previews and overflow, and generation sends only the first three in order.");

  const legacyCases = [
    { marker: "V138_LEGACY_MISSING_CHAT", model: configured.chat, upstreamModel: "v138-chat-image", legacyProtocol: "missing", referenceIds: refIds },
    { marker: "V138_LEGACY_MISSING_RESPONSES", model: configured.responses, upstreamModel: "v138-responses-image", legacyProtocol: "missing", referenceIds: [] },
    { marker: "V138_LEGACY_PROVIDER_CHAT", model: configured.chat, upstreamModel: "v138-chat-image", legacyProtocol: "provider", referenceIds: [] },
    { marker: "V138_LEGACY_PROVIDER_RESPONSES", model: configured.responses, upstreamModel: "v138-responses-image", legacyProtocol: "provider", referenceIds: refIds },
  ];
  for (const fixture of legacyCases) {
    await stopApp();
    seedLegacyWorkspace(fixture);
    await launchApp();
    await until('Boolean(document.querySelector(".app-shell"))');
    await openSurface();
    await setInspector();
    await until(`document.querySelector('[data-testid=image-prompt]')?.value===${quote(fixture.marker)}`);
    await until(`document.querySelector('[data-testid=image-generation-endpoint] output')?.title===${quote(`${origin}/v1/${fixture.referenceIds.length ? "images/edits" : "images/generations"}`)}`);
    current = await api("getImageStudioWorkspace");
    assert.deepEqual(current.imageModel, fixture.model);
    assert.equal(current.generation.apiProtocol, "openai_images");
    assert.equal(current.generation.parameterMode, "standard");
    assert.equal(current.generation.responseFormat, "default");
    assert.deepEqual(current.selectedAssetIds, fixture.referenceIds);
    assert.equal(await renderer.evaluate('document.querySelector("[data-testid=image-api-protocol]").value'), "openai_images");
    await click('[data-testid=image-generate]');
    await until(`[...document.querySelectorAll('[data-testid=image-generation-request]')].some(e=>e.dataset.status==='completed'&&e.textContent.includes(${quote(fixture.marker)}))`, 60_000);
    request = requestFor(fixture.marker);
    assertImagesAuto(request, fixture.upstreamModel, fixture.marker, fixture.referenceIds.length);
    if (fixture.referenceIds.length) {
      assert.equal("image" in request.body, false);
      assert.deepEqual(request.body["image[]"].map((image) => image.base64), references.slice(0, 3).map((image) => image.toString("base64")));
    }
    assertAsset((await api("getImageStudioWorkspace")).assets.find((asset) => asset.prompt === fixture.marker), fixture.marker, `${fixture.marker}_NEGATIVE`);
    await reload();
    await openSurface();
    await setInspector();
    await until(`document.querySelector('[data-testid=image-prompt]')?.value===${quote(fixture.marker)}`);
    current = await api("getImageStudioWorkspace");
    assert.deepEqual(current.imageModel, fixture.model);
    assert.equal(current.generation.apiProtocol, "openai_images");
    assert.equal(current.generation.parameterMode, "standard");
    assert.equal(current.generation.responseFormat, "default");
  }
  passed.push("Four raw legacy database fixtures: missing fields and saved provider values reopen as Images for Chat and Responses providers, including multipart references.");

  await click('[data-testid=image-reference-toggle]');
  await until(`(async()=>!(await window.mingshen.getImageStudioWorkspace()).generation.referenceEnabled)()`);
  const initial = await api("getImageStudioWorkspace");
  const base = { ...initial.generation, apiProtocol: "openai_images", parameterMode: "standard", responseFormat: "default", resolution: "auto", aspectRatio: "auto", quality: "auto", imageCount: 1, referenceEnabled: false };
  const generate = async (marker, generation, ids = [], model = configured.images) => api("generateImageStudioImage", {
    requestId: `v138-${randomUUID()}`, model, prompt: marker, negativePrompt: `${marker}_NEGATIVE`, generation,
    ...(ids.length ? { referenceAssetIds: ids } : {}), addToActiveCanvas: false,
  });
  const imageStandard = await generate("V138_IMAGES_STANDARD", { ...base, responseFormat: "b64_json" });
  assert.equal(imageStandard.generatedAssets.length, 1);
  assertAsset(imageStandard.generatedAssets[0], "V138_IMAGES_STANDARD", "V138_IMAGES_STANDARD_NEGATIVE");
  request = requestFor("V138_IMAGES_STANDARD");
  assert.equal(request.path, "/v1/images/generations");
  assert.equal(request.body.response_format, "b64_json");
  assert.equal(request.body.n, 1);
  assert.equal(request.body.size, "auto");
  assert.equal(request.body.quality, "auto");
  const minimal = await generate("V138_IMAGES_MINIMAL", { ...base, parameterMode: "minimal", responseFormat: "url", resolution: "1k", aspectRatio: "1:1", quality: "high", transparentBackground: true });
  assert.equal(minimal.generatedAssets.length, 1);
  request = requestFor("V138_IMAGES_MINIMAL");
  assert.equal(request.path, "/v1/images/generations");
  assert.deepEqual(Object.keys(request.body).sort(), ["model", "n", "prompt"]);
  passed.push("Images: explicit base64 format and minimal mode omit the appropriate optional request fields.");

  const single = await generate("V138_REFERENCE_SINGLE", { ...base, referenceEnabled: true }, [refIds[0]]);
  assert.equal(single.generatedAssets.length, 1);
  request = requestFor("V138_REFERENCE_SINGLE");
  assert.equal(request.path, "/v1/images/edits");
  assert.match(request.contentType, /^multipart\/form-data/i);
  assert.equal(request.body.n, "1");
  assert.equal(request.body.image.name, "reference-1.png");
  assert.equal(request.body.image.type, "image/png");
  assert.equal(request.body.image.base64, references[0].toString("base64"));
  assert.equal("image[]" in request.body, false);
  const many = await generate("V138_REFERENCE_MANY", { ...base, referenceEnabled: true }, refIds);
  assert.equal(many.generatedAssets.length, 1);
  request = requestFor("V138_REFERENCE_MANY");
  assert.equal(request.path, "/v1/images/edits");
  assert.equal("image" in request.body, false);
  assert.deepEqual(request.body["image[]"].map((image) => image.name), ["reference-1.png", "reference-2.png", "reference-3.png"]);
  assert.deepEqual(request.body["image[]"].map((image) => image.base64), references.slice(0, 3).map((image) => image.toString("base64")));
  passed.push("Images edits: one multipart image and the first three of four selected references preserve exact bytes and order.");

  const compatible = { ...base, parameterMode: "compatible", compatibleSize: "auto", responseFormat: "url", quality: "high", transparentBackground: true,
    resolution: "1k", aspectRatio: "1:1", width: 1024, height: 1024 };
  const compatibleReference = await generate("V138_COMPAT_REFERENCE", { ...compatible, referenceEnabled: true }, refIds);
  assert.equal(compatibleReference.generatedAssets.length, 1);
  assert.deepEqual(compatibleReference.warnings, []);
  assertAsset(compatibleReference.generatedAssets[0], "V138_COMPAT_REFERENCE", "V138_COMPAT_REFERENCE_NEGATIVE");
  request = requestFor("V138_COMPAT_REFERENCE");
  assert.equal(request.path, "/v1/images/edits");
  assert.deepEqual(Object.keys(request.body).sort(), ["image[]", "model", "n", "prompt", "size"]);
  assert.deepEqual(request.body["image[]"].map((image) => image.base64), references.slice(0, 3).map((image) => image.toString("base64")));

  for (const [marker, size] of [["V138_COMPAT_1K", "1K"], ["V138_COMPAT_RATIO", "16:9"], ["V138_COMPAT_PIXELS", "1024x1024"]]) {
    const result = await generate(marker, { ...compatible, compatibleSize: size });
    assert.equal(result.generatedAssets.length, 1);
    assertAsset(result.generatedAssets[0], marker, `${marker}_NEGATIVE`);
    assert.deepEqual(result.warnings, size === "1024x1024" ? [{ code: "size_mismatch", imageIndex: 1, requestedWidth: 1024, requestedHeight: 1024, actualWidth: 128, actualHeight: 96 }] : []);
    request = requestFor(marker);
    assert.deepEqual(Object.keys(request.body).sort(), ["model", "n", "prompt", "size"]);
    assert.equal(request.body.size, size);
  }
  const four = await generate("V138_COMPAT_MAX", { ...compatible, imageCount: 4 });
  assert.equal(four.generatedAssets.length, 4);
  for (const asset of four.generatedAssets) assertAsset(asset, "V138_COMPAT_MAX", "V138_COMPAT_MAX_NEGATIVE");
  assert.equal(requestFor("V138_COMPAT_MAX").body.n, 4);
  const beforeRejected = { requests: requests.length, assets: (await api("getImageStudioWorkspace")).assets.length };
  for (const [marker, settings, model, expected] of [
    ["V138_COMPAT_TOO_MANY", { ...compatible, imageCount: 5 }, configured.images, /最多生成\s*4\s*张/],
    ["V138_COMPAT_BAD_SIZE", { ...compatible, compatibleSize: "invalid-size" }, configured.images, /参数|尺寸/],
    ["V138_COMPAT_BAD_PROTOCOL", { ...compatible, apiProtocol: "openai_chat_completions" }, configured.chat, /仅适用于\s*Images/],
  ]) {
    let rejected;
    try { await generate(marker, settings, [], model); }
    catch (error) { rejected = error; }
    assert.ok(rejected, `${marker}: invalid compatibility settings must be rejected`);
    assert.match(String(rejected), expected);
  }
  await sleep(500);
  assert.equal(requests.length, beforeRejected.requests, "Invalid compatibility settings must be rejected before the upstream request");
  assert.equal((await api("getImageStudioWorkspace")).assets.length, beforeRejected.assets);
  passed.push("Compatible Images: strict generation/edit field allowlists, exact ordered reference bytes, dynamic and explicit size warnings, four-image limit and local invalid count, size and protocol rejection.");

  const mixed = await generate("V138_CHAT_MIXED", { ...base, apiProtocol: "openai_chat_completions", referenceEnabled: true }, refIds, configured.chat);
  assert.equal(mixed.generatedAssets.length, 1);
  assertAsset(mixed.generatedAssets[0], "V138_CHAT_MIXED", "V138_CHAT_MIXED_NEGATIVE");
  request = requestFor("V138_CHAT_MIXED");
  assert.equal(request.path, "/v1/chat/completions");
  assert.deepEqual(Object.keys(request.body).sort(), ["messages", "modalities", "model", "stream"]);
  assert.equal(request.body.messages[0].content[0].text, "V138_CHAT_MIXED\n\nAvoid these elements: V138_CHAT_MIXED_NEGATIVE");
  assert.equal(request.body.stream, false);
  assert.deepEqual(request.body.modalities, ["image", "text"]);
  assert.deepEqual(request.body.messages[0].content.filter((item) => item.type === "image_url").map((item) => item.image_url.url), references.slice(0, 3).map((image) => `data:image/png;base64,${image.toString("base64")}`));
  const chatImages = await generate("V138_CHAT_IMAGES", { ...base, apiProtocol: "openai_chat_completions", parameterMode: "minimal" }, [], configured.chat);
  assert.equal(chatImages.generatedAssets.length, 1);
  request = requestFor("V138_CHAT_IMAGES");
  assert.equal(request.path, "/v1/chat/completions");
  assert.equal("modalities" in request.body, false);
  passed.push("Chat Completions: mixed text/Markdown image and message.images save; data URL references are limited to three and minimal mode omits modalities.");

  const responses = await generate("V138_RESPONSES", { ...base, apiProtocol: "openai_responses", referenceEnabled: true }, refIds, configured.responses);
  assert.equal(responses.generatedAssets.length, 1);
  assertAsset(responses.generatedAssets[0], "V138_RESPONSES", "V138_RESPONSES_NEGATIVE");
  request = requestFor("V138_RESPONSES");
  assert.equal(request.path, "/v1/responses");
  assert.deepEqual(Object.keys(request.body).sort(), ["input", "model", "stream", "tool_choice", "tools"]);
  assert.equal(request.body.input[0].content[0].text, "V138_RESPONSES\n\nAvoid these elements: V138_RESPONSES_NEGATIVE");
  assert.deepEqual(request.body.tool_choice, { type: "image_generation" });
  assert.equal(request.body.stream, false);
  assert.deepEqual(request.body.input[0].content.filter((item) => item.type === "input_image").map((item) => item.image_url), references.slice(0, 3).map((image) => `data:image/png;base64,${image.toString("base64")}`));
  assert.deepEqual(request.body.tools, [{ type: "image_generation" }]);
  passed.push("Responses: image_generation_call result and three data URL inputs use the Responses route and preserve source prompts.");

  for (const marker of ["V138_ERROR_SIZE", "V138_ERROR_FORMAT", "V138_TEXT_ONLY"]) {
    const before = (await api("getImageStudioWorkspace")).assets.length;
    let error;
    const errorGeneration = marker === "V138_ERROR_SIZE"
      ? { ...base, resolution: "1k", aspectRatio: "1:1", width: 1024, height: 1024 }
      : marker === "V138_ERROR_FORMAT" ? { ...base, responseFormat: "b64_json" }
      : { ...base, apiProtocol: "openai_chat_completions" };
    try { await generate(marker, errorGeneration, [], marker === "V138_TEXT_ONLY" ? configured.chat : configured.images); }
    catch (cause) { error = cause; }
    assert.ok(error, `${marker}: invalid upstream result must reject`);
    if (marker === "V138_TEXT_ONLY") assert.match(String(error), /只返回了文字/);
    else {
      assert.match(String(error), /HTTP 400/);
      assert.match(String(error), marker === "V138_ERROR_SIZE" ? /尺寸/ : /返回格式/);
      assert.match(String(error), /手动重试/);
    }
    await sleep(500);
    assert.equal((await api("getImageStudioWorkspace")).assets.length, before, `${marker}: unexpected asset`);
    request = requestFor(marker);
    assert.equal(request.path, marker === "V138_TEXT_ONLY" ? "/v1/chat/completions" : "/v1/images/generations");
    if (marker === "V138_ERROR_SIZE") assert.equal(request.body.size, "1024x1024");
    if (marker === "V138_ERROR_FORMAT") assert.equal(request.body.response_format, "b64_json");
  }
  passed.push("400 size/format responses and text-only replies fail without a saved image or automatic second upstream request.");

  await setInspector();
  for (const [protocol, endpoint] of [["openai_images", "images/generations"], ["openai_chat_completions", "chat/completions"], ["openai_responses", "responses"]]) {
    await selectValue('[data-testid=image-api-protocol]', protocol);
    await until(`document.querySelector('[data-testid=image-generation-endpoint] output')?.title===${quote(`${origin}/v1/`)}+${quote(endpoint)}`);
    await until(`(async()=>(await window.mingshen.getImageStudioWorkspace()).generation.apiProtocol===${quote(protocol)})()`);
    await reload();
    await openSurface();
    await setInspector();
    await until(`document.querySelector('[data-testid=image-api-protocol]')?.value===${quote(protocol)}&&document.querySelector('[data-testid=image-generation-endpoint] output')?.title===${quote(`${origin}/v1/`)}+${quote(endpoint)}`);
    assert.equal(await renderer.evaluate('document.querySelector("[data-testid=image-response-format]").disabled'), protocol !== "openai_images");
  }
  await selectValue('[data-testid=image-api-protocol]', "openai_images");
  await selectValue('[data-testid=image-parameter-mode]', "minimal");
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=image-response-format]").disabled'), true);
  await selectValue('[data-testid=image-parameter-mode]', "standard");
  assert.equal(await renderer.evaluate('document.querySelector("[data-testid=image-response-format]").disabled'), false);
  passed.push("UI: explicit protocol selections survive reload and show their actual endpoint; format selector follows protocol and minimal-mode availability.");

  for (const style of ["simple", "orbit"]) for (const locale of ["zh-CN", "en"]) for (const width of [1040, 680])
    await inspectLayout(style, locale, width);
  passed.push("Protocol controls and endpoint fit without overlap across two styles, two languages and 1040/680 viewports.");
  for (const style of ["simple", "orbit"]) for (const locale of ["zh-CN", "en"]) for (const width of [1040, 680])
    await inspectCompatibleLayout(style, locale, width);
  passed.push("Compatible controls fit and remain reachable across two styles, two languages and 1040/680 viewports; count and response format limits are visible.");
  assert.deepEqual(exceptions, []);
  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(await main.evaluate("globalThis.__imageProtocolBlocked"), []);
  assert.equal(requests.length, 23, "Existing scenarios and bounded compatibility retries must make the expected number of requests");
  console.log(JSON.stringify({ success: true, passed, screenshots: screenshots.length, requests: requests.length, resultPath: await saveResult(true) }, null, 2));
} catch (error) {
  if (renderer) await capture("failure").catch(() => undefined);
  console.error(JSON.stringify({ passed, resultPath: await saveResult(false, error), body: await renderer?.evaluate("document.body.innerText").catch(() => null) }, null, 2));
  throw error;
} finally {
  try { await stopApp(); }
  finally {
    server.closeAllConnections();
    if (server.listening) await new Promise((done) => server.close(done));
    const local = relative(resolve(tmpdir()), temporary);
    assert.ok(local && !local.startsWith("..") && !isAbsolute(local) && local.startsWith("mingshen-v138-image-protocol-"), "Unsafe temporary cleanup path");
    await rm(temporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}
