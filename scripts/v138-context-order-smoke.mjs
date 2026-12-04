import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { experimentalExecutable } from "./experimental-executable.mjs";

const packagedInput = process.env.MSH_SMOKE_PACKAGED_EXE;
assert.ok(!packagedInput || isAbsolute(packagedInput), "MSH_SMOKE_PACKAGED_EXE must be absolute");
const packaged = packagedInput ? resolve(packagedInput) : null;
const requireBase = packaged
  ? "process.getBuiltinModule('path').join(process.resourcesPath,'app.asar','out','main','index.js')"
  : "process.cwd()+'/package.json'";
const temporary = await mkdtemp(join(tmpdir(), "mingshen-v138-context-order-"));
const home = join(temporary, "home");
const profile = join(temporary, "profile");
const programData = join(temporary, "program-data");
const workspaces = { alpha: join(temporary, "alpha"), beta: join(temporary, "beta"), gamma: join(temporary, "gamma") };
const evidence = resolve(".impeccable/review", `v138-context-order-${Date.now()}`);
const passes = [];
const observations = [];
const exceptions = [];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const quote = JSON.stringify;
let stage = "setup";
let child;
let childExit;
let main;
let desktop;
let quick;
let rendererPort;
let bound = false;
let startupGuardVerified = false;
let chromiumGuardVerified = false;
let failure;
let shutdownFailure = null;
let naturalExit = false;
let identitySummary = null;
let proxyServer;
let proxyConnections = 0;
let fixture;
let quickSession;

function pass(description) {
  passes.push(description);
  console.log(`PASS ${passes.length}: ${description}`);
}

async function freePort() {
  const server = createServer();
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}

async function targets(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(3000) });
  assert.equal(response.ok, true, "Inspector target query failed");
  return response.json();
}

async function connectTarget(target, label) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  let timer;
  try {
    await new Promise((done, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} inspector connection timed out`)), 5000);
      socket.addEventListener("open", done, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
  } catch (error) {
    try { socket.close(); } catch {}
    throw error;
  } finally {
    clearTimeout(timer);
  }
  const pending = new Map();
  const events = new Map();
  let sequence = 0;
  let collectExceptions = false;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    for (const listener of events.get(message.method) ?? []) listener(message.params);
    if (collectExceptions && ["Runtime.exceptionThrown", "Inspector.targetCrashed"].includes(message.method))
      exceptions.push({ label, method: message.method, text: message.params?.exceptionDetails?.text ?? "" });
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new Error(`${label}: ${message.error.message}`));
    else waiter.resolve(message.result);
  });
  socket.addEventListener("close", () => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`${label} inspector closed`));
    }
    pending.clear();
    for (const listeners of events.values()) for (const listener of listeners) listener(null);
    events.clear();
  });
  const send = (method, params = {}, timeout = 15_000) => new Promise((resolvePromise, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${label}: ${method} timed out`));
    }, timeout);
    pending.set(id, { resolve: resolvePromise, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression, timeout = 15_000) => {
    const value = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeout);
    if (value.exceptionDetails) throw new Error(value.exceptionDetails.exception?.description ?? value.exceptionDetails.text);
    return value.result.value;
  };
  const waitEvent = (method, timeout = 15_000) => new Promise((done, reject) => {
    const listeners = events.get(method) ?? new Set();
    events.set(method, listeners);
    const timer = setTimeout(() => { listeners.delete(listener); reject(new Error(`${label}: ${method} timed out`)); }, timeout);
    const listener = (value) => {
      clearTimeout(timer);
      listeners.delete(listener);
      if (value === null) reject(new Error(`${label} inspector closed before ${method}`));
      else done(value);
    };
    listeners.add(listener);
  });
  try {
    await send("Runtime.enable");
  } catch (error) {
    try { socket.close(); } catch {}
    throw error;
  }
  return { send, evaluate, waitEvent, capture: () => { collectExceptions = true; }, close: () => socket.close() };
}

async function installStartupNetworkGuard() {
  const paused = main.waitEvent("Debugger.paused");
  await main.send("Debugger.enable");
  await main.send("Runtime.runIfWaitingForDebugger");
  const event = await paused;
  assert.ok(event.callFrames?.length, "The owned app must pause before its first script");
  const identity = await main.send("Debugger.evaluateOnCallFrame", {
    callFrameId: event.callFrames[0].callFrameId,
    expression: "process.pid",
    returnByValue: true,
  });
  assert.equal(identity.result?.value, child.pid, "Startup inspector must belong to the owned process");
  const installation = await main.send("Debugger.evaluateOnCallFrame", {
    callFrameId: event.callFrames[0].callFrameId,
    returnByValue: true,
    expression: `(()=>{
      const builtin=process.getBuiltinModule.bind(process);
      const electron=builtin('module').createRequire(${requireBase})('electron');
      const guard={attempts:[],sessions:0,positive:null};
      globalThis.__contextOrderNetworkGuard=guard;
      const deny=(kind)=>function(){guard.attempts.push(kind);throw new Error('Context fixture blocked '+kind)};
      globalThis.fetch=(...args)=>{guard.attempts.push('fetch');return Promise.reject(new Error('Context fixture blocked fetch'))};
      for(const name of ['http','https']){
        const value=builtin(name);value.request=deny(name+'.request');value.get=deny(name+'.get');
      }
      const net=builtin('net');net.connect=deny('net.connect');net.createConnection=deny('net.createConnection');net.Socket.prototype.connect=deny('socket.connect');
      builtin('tls').connect=deny('tls.connect');
      builtin('dgram').createSocket=deny('dgram.createSocket');
      const childProcess=builtin('child_process');
      for(const name of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])childProcess[name]=deny('child_process.'+name);
      builtin('worker_threads').Worker=class{constructor(){guard.attempts.push('worker_threads.Worker');throw new Error('Context fixture blocked worker')}};
      if(electron.utilityProcess)electron.utilityProcess.fork=deny('utilityProcess.fork');
      for(const name of ['dns','dns/promises']){
        const value=builtin(name);
        for(const key of Object.keys(value))if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny(name+'.'+key);
      }
      builtin('module').syncBuiltinESMExports();
      const sessions=new WeakSet(),networkPatterns=['http://*/*','https://*/*','ws://*/*','wss://*/*'];
      function protectSession(value){
        if(sessions.has(value))return;
        const requests=value.webRequest,original=requests.onBeforeRequest.bind(requests);
        const install=function(filter,listener){
          if(typeof filter==='function'||filter===null){listener=filter;filter={urls:['<all_urls>']}}
          const urls=[...new Set([...(filter?.urls??['<all_urls>']),...networkPatterns])];
          return original({urls},(details,callback)=>{
            if(/^(https?|wss?):/i.test(details.url)){guard.attempts.push('chromium');callback({cancel:true});return}
            if(typeof listener==='function')listener(details,callback);else callback({});
          });
        };
        requests.onBeforeRequest=install;
        if(requests.onBeforeRequest!==install)throw new Error('Cannot install Chromium request guard');
        requests.onBeforeRequest({urls:networkPatterns},null);
        sessions.add(value);guard.sessions++;
      }
      electron.app.on('session-created',protectSession);
      const protectDefault=()=>protectSession(electron.session.defaultSession);
      if(electron.app.isReady())protectDefault();else electron.app.once('ready',protectDefault);
      const positive={};
      for(const [name,probe] of [
        ['http',()=>builtin('http').get('http://context-fixture.invalid')],
        ['https',()=>builtin('https').request('https://context-fixture.invalid')],
        ['socket',()=>new net.Socket().connect(1234,'203.0.113.1')],
        ['dns',()=>builtin('dns').lookup('context-fixture.invalid',()=>{})],
        ['dnsPromises',()=>builtin('dns/promises').lookup('context-fixture.invalid')],
        ['udp',()=>builtin('dgram').createSocket('udp4')],
        ['childProcess',()=>builtin('child_process').spawn('context-fixture')],
        ['worker',()=>new (builtin('worker_threads').Worker)('')],
      ]){try{probe();positive[name]=false}catch(error){positive[name]=String(error.message).startsWith('Context fixture blocked ')}}
      positive.fetch=globalThis.fetch('https://context-fixture.invalid').then(()=>false,error=>String(error.message)==='Context fixture blocked fetch');
      guard.positive=positive;
      guard.positiveCount=guard.attempts.length;
      return Object.entries(positive).every(([key,value])=>key==='fetch'||value===true);
    })()`,
  });
  assert.equal(installation.result?.value, true, `Startup network guard failed: ${JSON.stringify(installation.exceptionDetails)}`);
  await main.send("Debugger.resume");
  assert.equal(await main.evaluate("globalThis.__contextOrderNetworkGuard.positive.fetch"), true, "Global fetch positive control failed");
  startupGuardVerified = true;
}

async function connectMain(port) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const target = (await targets(port)).find((item) => item.type === "node" && item.webSocketDebuggerUrl);
      if (target) return connectTarget(target, "main");
    } catch {}
    await sleep(100);
  }
  throw new Error("Main inspector did not appear");
}

async function connectPage(surface) {
  const deadline = Date.now() + 45_000;
  const challenge = randomUUID();
  while (Date.now() < deadline) {
    try {
      const marked = await main.evaluate(`(async()=>{
        const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
        const windows=electron.BrowserWindow.getAllWindows().filter(w=>{
          const raw=w.webContents.getURL();
          return raw.includes('/renderer/index.html')&&(new URL(raw).searchParams.get('surface')??'main')===${quote(surface)};
        });
        if(windows.length!==1)return false;
        await windows[0].webContents.executeJavaScript(${quote(`globalThis.__mingshenContextOrderChallenge=${quote(challenge)}`)});
        return true;
      })()`);
      if (!marked) {
        await sleep(100);
        continue;
      }
      for (const target of await targets(rendererPort)) {
        if (target.type !== "page" || !target.webSocketDebuggerUrl || !/\/renderer\/index\.html(?:[?#]|$)/.test(target.url)) continue;
        const client = await connectTarget(target, surface);
        try {
          const owned = await client.evaluate(`globalThis.__mingshenContextOrderChallenge===${quote(challenge)}`);
          if (owned) {
            await client.evaluate("delete globalThis.__mingshenContextOrderChallenge;true");
            await client.send("Page.enable");
            client.capture();
            return client;
          }
        } catch {}
        client.close();
      }
    } catch {}
    await sleep(100);
  }
  throw new Error(`${surface} renderer did not appear`);
}

async function until(client, expression, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await client.evaluate(expression, Math.min(5000, timeout))) return;
    } catch (error) { lastError = String(error); }
    await sleep(60);
  }
  throw new Error(`Timed out at ${stage}: ${expression}${lastError ? ` (${lastError})` : ""}`);
}

async function meter(client) {
  return client.evaluate('document.querySelector(".context-meter")?.textContent?.trim() ?? null');
}

async function expectMeter(client, percent) {
  const expected = percent === null ? "CTX —" : `CTX ${percent}${typeof percent === "number" ? "%" : ""}`;
  await until(client, `document.querySelector('.context-meter')?.textContent?.trim().startsWith(${quote(expected)})`);
  const value = await meter(client);
  observations.push({ stage, value });
  return value;
}

function contextPercentage(snapshot) {
  if (!snapshot || !Number.isFinite(snapshot.usedTokens) || snapshot.usedTokens < 0) return null;
  const percent = Math.floor((snapshot.usedTokens / 100_000) * 100);
  return percent === 0 && snapshot.usedTokens ? "<1%" : percent;
}

async function installEventProbe(client) {
  await client.evaluate(`(()=>{
    globalThis.__contextOrderReceipts=new Set();
    globalThis.__contextOrderUnsubscribe=window.mingshen.onRuntimeEvent(event=>{
      if(event.__contextOrderId)globalThis.__contextOrderReceipts.add(event.__contextOrderId);
    });
    return true;
  })()`);
}

async function observeContextRead(sessionId) {
  const marker = randomUUID();
  await desktop.evaluate(`(()=>{
    if(globalThis.__contextOrderRestoreThen)throw new Error('Context observer already installed');
    const original=Promise.prototype.then;
    globalThis.__contextOrderContextRead=false;
    Promise.prototype.then=function(onFulfilled,onRejected){
      const wrapped=typeof onFulfilled==='function'?function(value){
        const match=Array.isArray(value)&&Array.isArray(value[0])&&value[1]?.sessionId===${quote(sessionId)}&&value[1]?.__contextOrderGateId===${quote(marker)}&&Array.isArray(value[2]);
        try{return onFulfilled.apply(this,arguments)}finally{if(match)globalThis.__contextOrderContextRead=true}
      }:onFulfilled;
      return original.call(this,wrapped,onRejected);
    };
    globalThis.__contextOrderRestoreThen=()=>{Promise.prototype.then=original;delete globalThis.__contextOrderRestoreThen};
    return true;
  })()`);
  return marker;
}

async function waitContextRead() {
  await until(desktop, "globalThis.__contextOrderContextRead===true");
  await desktop.evaluate("globalThis.__contextOrderRestoreThen?.();true");
  await desktop.evaluate("new Promise(done=>setTimeout(()=>setTimeout(done,0),0))");
}

async function click(client, expression) {
  await until(client, `Boolean((${expression})?.getClientRects().length&&!(${expression}).disabled)`);
  await client.evaluate(`(${expression}).click();true`);
}

async function selectSession(name) {
  const id = fixture.sessions[name].id;
  const key = workspaces[name].replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const group = `[...document.querySelectorAll('.session-group[data-workspace-key]')].find(element=>element.dataset.workspaceKey===${quote(key)})`;
  const header = `(${group})?.querySelector('.session-group__header')`;
  await until(desktop, `Boolean(${header})`);
  if (await desktop.evaluate(`${header}.getAttribute('aria-expanded')==='false'`)) await desktop.evaluate(`${header}.click();true`);
  const row = `(${group})?.querySelector(${quote(`[data-session-id="${id}"] .session-row`)})`;
  await click(desktop, row);
  await until(desktop, `Boolean((${row})?.classList.contains('session-row--selected'))`);
  await until(desktop, "Boolean(document.querySelector('.context-meter'))");
}

function context(sessionId, usedTokens, updatedAt, runId = "synthetic-context-run") {
  return {
    sessionId,
    runId,
    state: "ready",
    usedTokens,
    contextWindow: 100_000,
    source: "estimate",
    estimateScope: "request",
    providerId: fixture.providerId,
    modelId: fixture.modelId,
    lastCompactedAt: null,
    error: null,
    updatedAt,
  };
}

async function emit(surface, event) {
  const receipt = randomUUID();
  const result = await main.evaluate(`(()=>{
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const windows=electron.BrowserWindow.getAllWindows().filter(w=>{
      const raw=w.webContents.getURL();
      if(!raw.includes('/renderer/index.html'))return false;
      return (new URL(raw).searchParams.get('surface')??'main')===${quote(surface)};
    });
    if(windows.length!==1)throw new Error('Expected exactly one owned window for ${surface}');
    windows[0].webContents.send('runtime:event',${quote({ ...event, __contextOrderId: receipt })});
    return windows[0].webContents.id;
  })()`);
  assert.ok(Number.isSafeInteger(result));
  const client = surface === "main" ? desktop : quick;
  await until(client, `globalThis.__contextOrderReceipts?.has(${quote(receipt)})`);
  await client.evaluate("new Promise(done=>setTimeout(()=>setTimeout(done,0),0))");
}

async function armGate(channel, sessionId, contextMarker = null) {
  await main.evaluate(`(()=>{
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const handlers=electron.ipcMain._invokeHandlers;
    const channel=${quote(channel)},original=handlers.get(channel);
    if(typeof original!=='function')throw new Error('Missing IPC handler: '+channel);
    if(globalThis.__contextOrderGate)throw new Error('Gate already armed');
    const probe={channel,blocked:false,result:null,released:false,suppressedStateEvents:0,release:null,restore:null};
    let restoreSend=()=>{};
    if(channel==='quick-chat:action'){
      const windows=electron.BrowserWindow.getAllWindows().filter(w=>{
        const raw=w.webContents.getURL();
        return raw.includes('/renderer/index.html')&&new URL(raw).searchParams.get('surface')==='quick-chat';
      });
      if(windows.length!==1)throw new Error('Expected exactly one owned Quick Chat window');
      const contents=windows[0].webContents,descriptor=Object.getOwnPropertyDescriptor(contents,'send');
      const send=contents.send;
      contents.send=function(...args){
        if(args[0]==='quick-chat:event'){probe.suppressedStateEvents+=1;return}
        return send.apply(this,args);
      };
      restoreSend=()=>{
        if(descriptor)Object.defineProperty(contents,'send',descriptor);
        else delete contents.send;
      };
    }
    const wait=new Promise(done=>{probe.release=()=>{probe.released=true;done()}});
    handlers.set(channel,async function(...args){
      const value=await original.apply(this,args);
      const matching=channel==='context:usage'?args[1]===${quote(sessionId)}:args[1]==='toggle-pin';
      if(matching&&!probe.blocked){
        const marker=${quote(contextMarker)};
        if(channel==='context:usage'&&(!marker||!value))throw new Error('Missing context gate marker or response');
        const held=channel==='context:usage'?{...value,__contextOrderGateId:marker}:value;
        probe.blocked=true;probe.result=held;await wait;return held;
      }
      return value;
    });
    probe.restore=()=>{handlers.set(channel,original);restoreSend();probe.release();globalThis.__contextOrderGate=null};
    globalThis.__contextOrderGate=probe;
    return true;
  })()`);
}

async function waitGate() {
  await until(main, "globalThis.__contextOrderGate?.blocked===true");
  const captured = await main.evaluate("globalThis.__contextOrderGate?.result??null");
  assert.ok(captured, "Fixture must hold a real, non-null response");
  return captured;
}

async function releaseGate() {
  await main.evaluate("globalThis.__contextOrderGate?.restore();true");
  await sleep(250);
}

async function verifyIncompleteCounts(sessionId) {
  const runId = `context-order-display-${randomUUID()}`;
  const priorLocale = await desktop.evaluate('localStorage.getItem("mingshen.locale") === "en" ? "en" : "zh-CN"');
  const languageButton = `document.querySelector('button[aria-label="中文 / English"]')`;
  const selectors = [".activity-trail__current-main", ".live-change-summary"];
  const composerSelectors = [
    ".composer-format-switch button",
    ".composer-assist-controls > button",
    ".composer__footer-left > .extension-trigger",
    ".queue-next-button",
    ".metric-strip > *",
    ".effort-control",
    ".composer__actions > button",
  ];
  try {
    await emit("main", { type: "run_started", sessionId, runId });
    await emit("main", {
      type: "activity",
      activity: {
        id: `display-${randomUUID()}`, sessionId, runId, toolName: "write_file", kind: "edit",
        title: "更新文件", detail: "+0 -0 · 示例文件", status: "completed",
        startedAt: new Date().toISOString(), completedAt: new Date().toISOString(), durationMs: 1,
        fileChange: { path: "fixture.md", changeType: "modified", additions: 0, deletions: 0, countsIncomplete: true },
      },
    });
    await until(desktop, selectors.map((selector) => `Boolean(document.querySelector(${quote(`${selector} .change-counts-incomplete`)}))`).join("&&"));
    await until(desktop, 'Boolean(document.querySelector(\'[data-testid="chat-composer-input"]\'))');
    const focused = await desktop.evaluate(`(()=>{
      const input=document.querySelector('[data-testid="chat-composer-input"]');
      input.focus();return document.activeElement===input;
    })()`);
    assert.equal(focused, true, "Composer must receive focus before inserting a draft");
    await desktop.send("Input.insertText", { text: "Draft for layout verification" });
    await until(desktop, `document.querySelector('[data-testid="chat-composer-input"]')?.value===${quote("Draft for layout verification")}`);
    await until(desktop, 'Boolean(document.querySelector(".composer-format-switch"))');
    await click(desktop, 'document.querySelector("[data-testid=composer-options-toggle]")');
    await until(desktop, 'document.querySelector("[data-testid=composer-options-toggle]")?.getAttribute("aria-expanded")==="true"');
    for (const [locale, label] of [["zh-CN", "行数未完整统计"], ["en", "Line counts incomplete"]]) {
      const currentLocale = await desktop.evaluate('localStorage.getItem("mingshen.locale") === "en" ? "en" : "zh-CN"');
      if (currentLocale !== locale) await click(desktop, languageButton);
      await until(desktop, `document.documentElement.lang===${quote(locale)}`);
      await desktop.send("Emulation.setDeviceMetricsOverride", { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
      await until(desktop, selectors.map((selector) => `document.querySelector(${quote(`${selector} .change-counts-incomplete`)})?.textContent?.trim()===${quote(label)}`).join("&&"));
      await desktop.evaluate('document.querySelector(".activity-trail")?.scrollIntoView({block:"center"});new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))');
      const layout = await desktop.evaluate(`(()=>{
        const samples=${quote(selectors)}.map(selector=>{
          const container=document.querySelector(selector),text=container?.querySelector('.change-counts-incomplete');
          if(!container||!text)return null;
          const outer=container.getBoundingClientRect(),inner=text.getBoundingClientRect(),style=getComputedStyle(text);
          return {selector,text:text.textContent?.trim(),containerText:container.textContent,visible:inner.width>0&&inner.height>0&&style.visibility!=='hidden'&&style.display!=='none',
            container:{left:outer.left,right:outer.right,top:outer.top,bottom:outer.bottom,width:outer.width,clientWidth:container.clientWidth,scrollWidth:container.scrollWidth},
            textRect:{left:inner.left,right:inner.right,top:inner.top,bottom:inner.bottom,width:inner.width,clientWidth:text.clientWidth,scrollWidth:text.scrollWidth,clientHeight:text.clientHeight,scrollHeight:text.scrollHeight},viewport:{width:innerWidth,height:innerHeight}};
        });
        return samples;
      })()`);
      assert.equal(layout.length, selectors.length);
      for (const item of layout) {
        assert.ok(item?.visible, `${locale}: count notice must be visible`);
        assert.equal(item.text, label);
        assert.doesNotMatch(item.containerText, /(?:\+0|-0)(?!\d)/, `${locale}: incomplete counts must not display exact zeros`);
        assert.ok(item.textRect.left >= item.container.left - 1 && item.textRect.right <= item.container.right + 1, `${locale}: notice extends outside its container`);
        assert.ok(item.textRect.top >= item.container.top - 1 && item.textRect.bottom <= item.container.bottom + 1, `${locale}: notice extends outside its container vertically`);
        assert.ok(item.textRect.left >= -1 && item.textRect.right <= item.viewport.width + 1 && item.textRect.top >= -1 && item.textRect.bottom <= item.viewport.height + 1, `${locale}: notice extends outside viewport`);
        assert.ok(item.textRect.scrollWidth <= item.textRect.clientWidth + 1 && item.textRect.scrollHeight <= item.textRect.clientHeight + 1, `${locale}: notice is clipped`);
        assert.ok(item.container.scrollWidth <= item.container.clientWidth + 1, `${locale}: notice container overflows`);
      }
      observations.push({ stage: "incomplete-counts-render", locale, layout });
      const image = await desktop.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      await writeFile(join(evidence, `incomplete-counts-${locale}.png`), Buffer.from(image.data, "base64"));
      for (const [width, height] of [[800, 600], [1440, 900]]) {
        await desktop.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
        await desktop.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))");
        const controls = await desktop.evaluate(`(()=>${quote(composerSelectors)}.flatMap(selector=>
          [...document.querySelectorAll(selector)].map(element=>{
            const style=getComputedStyle(element),rect=element.getBoundingClientRect();
            if(style.display==='none'||style.visibility==='hidden'||rect.width<=0||rect.height<=0)return null;
            const parent=element.closest('.composer')?.getBoundingClientRect();
            return {selector,text:element.textContent?.trim()??'',display:style.display,visibility:style.visibility,
              left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,width:rect.width,height:rect.height,
              parent:parent?{left:parent.left,right:parent.right,top:parent.top,bottom:parent.bottom}:null,
              scrollWidth:element.scrollWidth,clientWidth:element.clientWidth};
          }).filter(Boolean)))()`);
        observations.push({ stage: "composer-draft-layout", locale, width, height, controls });
        const composerImage = await desktop.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
        await writeFile(join(evidence, `composer-draft-${locale}-${width}.png`), Buffer.from(composerImage.data, "base64"));
        for (const selector of composerSelectors)
          assert.ok(controls.some((item) => item.selector === selector), `${locale} ${width}: missing visible ${selector}`);
        assert.ok(controls.filter((item) => item.selector === ".composer-format-switch button").length >= 2,
          `${locale} ${width}: both format controls must be visible`);
        assert.ok(controls.some((item) => item.selector === ".composer__actions > button" && item.text === (locale === "en" ? "Stop" : "停止")),
          `${locale} ${width}: stop action must be visible`);
        for (const item of controls) {
          const description = `${locale} ${width}: ${item.selector} ${item.text}`;
          assert.ok(item.parent, `${description} is outside the composer`);
          assert.ok(item.left >= item.parent.left - 1 && item.right <= item.parent.right + 1 &&
            item.top >= item.parent.top - 1 && item.bottom <= item.parent.bottom + 1,
          `${description} extends outside the composer`);
          assert.ok(item.left >= -1 && item.right <= width + 1 && item.top >= -1 && item.bottom <= height + 1,
            `${description} extends outside the viewport`);
          assert.ok(item.scrollWidth <= item.clientWidth + 1, `${description} is clipped`);
        }
        for (let i = 0; i < controls.length; i++) {
          for (let j = i + 1; j < controls.length; j++) {
            const first = controls[i], second = controls[j];
            const overlapX = Math.min(first.right, second.right) - Math.max(first.left, second.left);
            const overlapY = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
            assert.ok(overlapX <= 1 || overlapY <= 1,
              `${locale} ${width}: ${first.selector} ${first.text} overlaps ${second.selector} ${second.text}`);
          }
        }
        pass(`Draft composer controls fit without overlap at ${width}x${height} (${locale}).`);
      }
      await desktop.send("Emulation.setDeviceMetricsOverride", { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
      await desktop.send("Emulation.clearDeviceMetricsOverride");
    }
    pass("Synthetic incomplete file counts display without false zeros in Chinese and English at the minimum supported width.");
  } finally {
    await desktop.evaluate('(()=>{const button=document.querySelector("[data-testid=composer-options-toggle]");if(button?.getAttribute("aria-expanded")==="true")button.click();return true})()').catch(() => undefined);
    await desktop.send("Emulation.clearDeviceMetricsOverride").catch(() => undefined);
    const current = await desktop.evaluate('localStorage.getItem("mingshen.locale") === "en" ? "en" : "zh-CN"').catch(() => priorLocale);
    if (current !== priorLocale) await click(desktop, languageButton).catch(() => undefined);
    await emit("main", { type: "run_completed", sessionId, runId }).catch(() => undefined);
  }
}

async function completeFirstRun() {
  await until(desktop, 'Boolean(document.querySelector(".policy-consents, .app-shell, .setup-shell"))', 60_000);
  if (await desktop.evaluate('Boolean(document.querySelector(".policy-consents"))')) {
    await desktop.evaluate('Promise.resolve(window.mingshen.readPolicy("terms","zh-CN")).catch(()=>null)');
    await sleep(5200);
    await desktop.evaluate('document.querySelectorAll(".policy-consents input").forEach(input=>input.click());true');
    for (const text of ["同意并继续", "开始使用"]) {
      const button = `[...document.querySelectorAll('.policy-dialog button')].find(item=>item.textContent.trim()===${quote(text)}&&!item.disabled)`;
      await click(desktop, button);
    }
    await until(desktop, '!document.querySelector(".policy-dialog")');
  }
  await until(desktop, 'Boolean(document.querySelector(".app-shell, .setup-shell"))', 60_000);
}

async function start() {
  const mainPort = await freePort();
  rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  const overrides = {
    HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"),
    ProgramData: programData, ALLUSERSPROFILE: programData, TEMP: join(temporary, "child-temp"), TMP: join(temporary, "child-temp"),
    CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"), WORKBUDDY_CONFIG_DIR: join(home, ".workbuddy"),
    ZCODE_HOME: join(home, ".zcode"), CODEX_PLUS_STATE_DIR: join(home, ".codex-plus"), DSH_HOME: join(home, ".dsh"),
    XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"), QODER_CONFIG_DIR: join(home, ".qoder"),
    MSH_EXPERIMENTAL: "1", MSH_USER_DATA_DIR: profile, MSH_DISABLE_AUTO_DEPENDENCIES: "1", MSH_NOTIFICATION_FIXTURE: "1",
  };
  await Promise.all([home, profile, programData, overrides.APPDATA, overrides.LOCALAPPDATA, overrides.TEMP, evidence, ...Object.values(workspaces)]
    .map((path) => mkdir(path, { recursive: true })));
  await mkdir(join(programData, "MingshenHarness"), { recursive: true });
  await writeFile(join(programData, "MingshenHarness", "managed-policy.json"), JSON.stringify({ version: 1, capabilities: { "network.request": "deny", "provider.request": "deny" } }));
  const env = { ...process.env };
  for (const [name, value] of Object.entries(overrides)) {
    for (const key of Object.keys(env)) if (key.toUpperCase() === name.toUpperCase()) delete env[key];
    env[name] = value;
  }
  for (const key of Object.keys(env)) if (["ELECTRON_RUN_AS_NODE", "ELECTRON_RENDERER_URL", "MSH_DEBUG_PORT", "ZCODE_DATA_BASE_DIR", "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "OPENCODE_DB", "QODER_PROJECTS_DIR", "QODERCN_CONFIG_DIR", "NODE_PATH", "NODE_OPTIONS"].includes(key.toUpperCase())) delete env[key];
  proxyServer = createServer((socket) => {
    proxyConnections += 1;
    socket.on("error", () => undefined);
    socket.destroy();
  });
  await new Promise((done, reject) => {
    proxyServer.once("error", reject);
    proxyServer.listen(0, "127.0.0.1", done);
  });
  const proxyPort = proxyServer.address().port;
  const executable = packaged ?? experimentalExecutable();
  if (packaged) {
    assert.equal(basename(packaged).toLowerCase(), "mingshenharness.exe");
    assert.ok((await stat(join(dirname(packaged), "resources", "app.asar"))).isFile());
  }
  child = spawn(executable, [`--inspect-brk=${mainPort}`, ...(packaged ? [] : ["."]), `--remote-debugging-port=${rendererPort}`,
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`, "--host-resolver-rules=MAP * ~NOTFOUND",
    `--proxy-server=http://127.0.0.1:${proxyPort}`, "--proxy-bypass-list=<-loopback>", "--disable-background-networking", "--disable-component-update", "--disable-domain-reliability", "--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
  { cwd: packaged ? dirname(packaged) : resolve("apps/desktop"), env, windowsHide: true, stdio: "ignore" });
  childExit = new Promise((done) => {
    child.once("error", (error) => done({ error: String(error) }));
    child.once("exit", (code, signal) => done({ code, signal }));
  });
  main = await connectMain(mainPort);
  await installStartupNetworkGuard();
  await until(main, `(()=>{
    const module=process.getBuiltinModule('module'),path=process.getBuiltinModule('path');
    const electron=module.createRequire(${requireBase})('electron'),appPath=electron.app.getAppPath();
    const localRequire=module.createRequire(path.join(appPath,'package.json'));
    const packageMain=path.resolve(appPath,localRequire('./package.json').main);
    const norm=value=>path.resolve(value).replaceAll('\\\\','/').toLowerCase();
    return norm(electron.app.getPath('userData'))===norm(${quote(profile)})&&Object.keys(localRequire.cache).some(item=>norm(item)===norm(packageMain));
  })()`, 60_000);
  const identity = await main.evaluate(`(()=>{
    const module=process.getBuiltinModule('module'),path=process.getBuiltinModule('path');
    const electron=module.createRequire(${requireBase})('electron'),appPath=electron.app.getAppPath();
    const localRequire=module.createRequire(path.join(appPath,'package.json'));
    const packageMain=path.resolve(appPath,localRequire('./package.json').main);
    const norm=value=>path.resolve(value).replaceAll('\\\\','/').toLowerCase();
    return{pid:process.pid,userData:electron.app.getPath('userData'),executable:process.execPath,isPackaged:electron.app.isPackaged,appPath,resources:process.resourcesPath,packageMain,loadedMain:Object.keys(localRequire.cache).some(item=>norm(item)===norm(packageMain))};
  })()`);
  const norm = (path) => resolve(path).replaceAll("\\", "/").toLowerCase();
  assert.equal(identity.pid, child.pid);
  assert.equal(norm(identity.userData), norm(profile));
  assert.equal(norm(identity.executable), norm(executable));
  assert.equal(identity.loadedMain, true, "The declared main script must be loaded");
  if (packaged) {
    assert.equal(identity.isPackaged, true);
    assert.equal(norm(identity.appPath), norm(join(identity.resources, "app.asar")));
  } else {
    assert.equal(norm(identity.appPath), norm(resolve("apps/desktop")));
  }
  assert.equal(norm(identity.packageMain), norm(join(identity.appPath, "out", "main", "index.js")));
  bound = true;
  identitySummary = { pid: identity.pid, executable: identity.executable, isPackaged: identity.isPackaged, appPath: identity.appPath, packageMain: identity.packageMain, loadedMain: true, profileVerified: true };
  main.capture();
  const browserGuard = await main.evaluate(`(async()=>{
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    await electron.app.whenReady();
    const guard=globalThis.__contextOrderNetworkGuard,before=guard.attempts.filter(kind=>kind==='chromium').length;
    const outcomes=await Promise.allSettled([
      electron.session.defaultSession.fetch('https://context-fixture.invalid/session'),
      electron.net.fetch('https://context-fixture.invalid/net'),
    ]);
    return{sessions:guard.sessions,blocked:guard.attempts.filter(kind=>kind==='chromium').length-before,
      rejected:outcomes.map(value=>value.status==='rejected')};
  })()`);
  assert.ok(browserGuard.sessions > 0 && browserGuard.blocked === 2 && browserGuard.rejected.every(Boolean), "Chromium session and net fetch positive controls must be blocked");
  chromiumGuardVerified = true;
  observations.push({ stage: "startup-network-guard", chromiumPositiveControls: browserGuard });
  desktop = await connectPage("main");
  await completeFirstRun();
}

async function stop() {
  if (!child) return;
  if (bound) {
    await main?.evaluate("globalThis.__contextOrderGate?.restore();true").catch(() => undefined);
    await desktop?.evaluate("globalThis.__contextOrderRestoreThen?.();globalThis.__contextOrderUnsubscribe?.();true").catch(() => undefined);
    await quick?.evaluate("globalThis.__contextOrderUnsubscribe?.();true").catch(() => undefined);
  }
  main?.close();
  let requestedQuit = false;
  if (bound && child.exitCode === null && desktop)
    requestedQuit = await desktop.evaluate('setTimeout(()=>void window.mingshen.desktopAction("quit"),50);true').then(() => true, () => false);
  quick?.close();
  desktop?.close();
  const ended = await Promise.race([childExit, sleep(10_000).then(() => null)]);
  if (!ended && child.exitCode === null) {
    child.kill();
    await Promise.race([childExit, sleep(5000)]);
    throw new Error("Owned Electron required forced termination");
  }
  assert.equal(requestedQuit, true, "Owned Electron must receive a quit request");
  assert.equal(ended?.code, 0, "Owned Electron must exit naturally");
  naturalExit = true;
  child = null;
}

try {
  stage = "startup";
  await start();
  stage = "create-isolated-fixture";
  fixture = await desktop.evaluate(`(async()=>{
    const p=await window.mingshen.createProvider({name:'Context order fixture',baseUrl:'https://context-fixture.invalid/v1',protocol:'openai_chat_completions',authMode:'bearer',apiKey:'fixture-only',keyLabel:'Fixture',neverReveal:true});
    const configured=await window.mingshen.createModel({providerId:p.id,modelId:'context-fixture',displayName:'Context fixture',contextWindow:100000,maxOutputTokens:4096,inputModalities:['text'],outputModalities:['text'],toolCalls:true,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    const model=configured.models.find(item=>item.modelId==='context-fixture');
    if(!model)throw new Error('Synthetic model unavailable');
    const sessions={};
    for(const [name,workspacePath] of Object.entries(${quote(workspaces)})){
      sessions[name]=await window.mingshen.createSession({title:'Context fixture '+name,workspacePath,providerId:p.id,modelId:model.id,reasoningLevel:null,permissionMode:'request_approval',executionMode:'host',agentMode:'code'});
      await window.mingshen.setProjectMemoryEnabled(sessions[name].id,false);
    }
    await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:'simple',defaultLayout:'chat'});
    return{providerId:p.id,modelId:model.id,sessions};
  })()`);
  const previousPage = await desktop.evaluate("performance.timeOrigin");
  await desktop.send("Page.reload").catch(() => undefined);
  desktop.close();
  await until(main, `(async()=>{
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    const windows=electron.BrowserWindow.getAllWindows().filter(w=>{
      const raw=w.webContents.getURL();
      return raw.includes('/renderer/index.html')&&(new URL(raw).searchParams.get('surface')??'main')==='main';
    });
    if(windows.length!==1||windows[0].webContents.isLoading())return false;
    return windows[0].webContents.executeJavaScript(${quote(`performance.timeOrigin!==${quote(previousPage)}&&document.readyState==='complete'`)});
  })()`, 60_000);
  desktop = await connectPage("main");
  await until(desktop, 'Boolean(document.querySelector(".app-shell"))', 60_000);
  await installEventProbe(desktop);
  await selectSession("alpha");

  stage = "main-event-order";
  const a = fixture.sessions.alpha.id;
  const b = fixture.sessions.beta.id;
  const stamp = "2099-01-01T00:00:03.000Z";
  await emit("main", { type: "context_updated", context: context(a, 30_000, stamp) });
  await expectMeter(desktop, 30);
  await emit("main", { type: "context_updated", context: context(a, 40_000, stamp) });
  await expectMeter(desktop, 40);
  await emit("main", { type: "context_updated", context: context(a, 10_000, "2099-01-01T00:00:01.000Z") });
  assert.match(await meter(desktop), /^CTX 40%/);
  pass("Main window accepts equal-timestamp progress and ignores a strictly older event.");

  stage = "main-session-switch";
  await selectSession("beta");
  await emit("main", { type: "context_updated", context: context(b, 20_000, stamp) });
  await expectMeter(desktop, 20);
  await emit("main", { type: "context_updated", context: context(a, 50_000, "2099-01-01T00:00:04.000Z") });
  assert.match(await meter(desktop), /^CTX 20%/);
  await selectSession("alpha");
  await expectMeter(desktop, 50);
  pass("Context events remain isolated by session while switching between two workspaces.");

  stage = "main-delayed-snapshot-control";
  await selectSession("beta");
  const g = fixture.sessions.gamma.id;
  await emit("main", { type: "conversation_rewound", sessionId: g, fromSeq: 1, session: fixture.sessions.gamma });
  const controlMarker = await observeContextRead(g);
  await armGate("context:usage", g, controlMarker);
  await selectSession("gamma");
  const controlContext = await waitGate();
  assert.equal(controlContext.sessionId, g);
  assert.equal(controlContext.__contextOrderGateId, controlMarker);
  assert.equal(await desktop.evaluate("globalThis.__contextOrderContextRead"), false);
  await expectMeter(desktop, null);
  await releaseGate();
  await waitContextRead();
  await expectMeter(desktop, contextPercentage(controlContext));
  pass("A delayed main-window context snapshot is applied when no rewind occurred.");

  stage = "main-delayed-snapshot-rewind";
  await selectSession("beta");
  const rewindMarker = await observeContextRead(a);
  await armGate("context:usage", a, rewindMarker);
  await selectSession("alpha");
  const heldContext = await waitGate();
  assert.equal(heldContext.sessionId, a);
  assert.equal(heldContext.__contextOrderGateId, rewindMarker);
  assert.equal(await desktop.evaluate("globalThis.__contextOrderContextRead"), false);
  await emit("main", { type: "conversation_rewound", sessionId: a, fromSeq: 1, session: fixture.sessions.alpha });
  await expectMeter(desktop, null);
  await releaseGate();
  await waitContextRead();
  assert.match(await meter(desktop), /^CTX —/);
  await emit("main", { type: "context_updated", context: context(a, 60_000, "2099-01-01T00:00:05.000Z") });
  await expectMeter(desktop, 60);
  pass("A delayed pre-rewind context snapshot cannot resurrect cleared state; subsequent progress is accepted.");

  stage = "quick-chat-setup";
  const initialQuick = await desktop.evaluate('window.mingshen.quickChatAction("show")');
  assert.ok(initialQuick?.session);
  quickSession = initialQuick.session;
  quick = await connectPage("quick-chat");
  await until(quick, 'Boolean(document.querySelector(".quick-chat .context-meter"))', 60_000);
  await installEventProbe(quick);
  const q = quickSession.id;
  stage = "quick-event-order";
  await emit("quick-chat", { type: "context_updated", context: context(q, 30_000, stamp) });
  await expectMeter(quick, 30);
  await emit("quick-chat", { type: "context_updated", context: context(q, 40_000, stamp) });
  await expectMeter(quick, 40);
  await emit("quick-chat", { type: "context_updated", context: context(q, 10_000, "2099-01-01T00:00:01.000Z") });
  assert.match(await meter(quick), /^CTX 40%/);
  await emit("quick-chat", { type: "context_updated", context: context(a, 70_000, "2099-01-01T00:00:07.000Z") });
  assert.match(await meter(quick), /^CTX 40%/);
  pass("Quick Chat accepts equal-timestamp progress, ignores older events, and rejects a different session.");

  stage = "quick-delayed-action-control";
  const pinState = `document.querySelector('[data-testid=quick-chat-pin]')?.getAttribute('aria-pressed')`;
  const pinBeforeControl = await quick.evaluate(pinState);
  assert.ok(["true", "false"].includes(pinBeforeControl));
  await armGate("quick-chat:action", q);
  await click(quick, "document.querySelector('[data-testid=quick-chat-pin]')");
  const controlQuick = await waitGate();
  assert.equal(controlQuick.session?.id, q);
  assert.ok(await main.evaluate("globalThis.__contextOrderGate?.suppressedStateEvents>0"), "The action's state event must be captured");
  assert.equal(await quick.evaluate(pinState), pinBeforeControl);
  await releaseGate();
  await until(quick, `${pinState}===${quote(pinBeforeControl === "true" ? "false" : "true")}`);
  await until(quick, 'Boolean(document.querySelector("[data-testid=quick-chat-pin]")&&!document.querySelector("[data-testid=quick-chat-pin]").disabled)');
  pass("A delayed Quick Chat action applies its response when no rewind occurred.");

  stage = "quick-delayed-action-rewind";
  const pinBeforeRewind = await quick.evaluate(pinState);
  await armGate("quick-chat:action", q);
  await click(quick, "document.querySelector('[data-testid=quick-chat-pin]')");
  const heldQuick = await waitGate();
  assert.equal(heldQuick.session?.id, q);
  assert.ok(heldQuick.context, "Held action must carry a context snapshot");
  assert.ok(await main.evaluate("globalThis.__contextOrderGate?.suppressedStateEvents>0"), "The action's state event must be captured");
  await emit("quick-chat", { type: "conversation_rewound", sessionId: q, fromSeq: 1, session: quickSession });
  await expectMeter(quick, null);
  await releaseGate();
  await until(quick, 'Boolean(document.querySelector("[data-testid=quick-chat-pin]")&&!document.querySelector("[data-testid=quick-chat-pin]").disabled)');
  assert.match(await meter(quick), /^CTX —/);
  assert.equal(await quick.evaluate(pinState), pinBeforeRewind, "The pre-rewind action snapshot must be ignored");
  await emit("quick-chat", { type: "context_updated", context: context(q, 60_000, "2099-01-01T00:00:05.000Z") });
  await expectMeter(quick, 60);
  pass("Quick Chat discards a delayed action snapshot after rewind and accepts new context.");

  stage = "quick-session-switch";
  const nextQuick = await desktop.evaluate('window.mingshen.quickChatAction("new")');
  assert.ok(nextQuick?.session?.id && nextQuick.session.id !== q);
  assert.notEqual(contextPercentage(nextQuick.context), 60, "The replacement snapshot must be visibly distinct from the previous session");
  await expectMeter(quick, contextPercentage(nextQuick.context));
  await emit("quick-chat", { type: "context_updated", context: context(nextQuick.session.id, 25_000, "2099-01-01T00:00:01.000Z") });
  await expectMeter(quick, 25);
  await emit("quick-chat", { type: "context_updated", context: context(q, 90_000, "2099-01-01T00:00:09.000Z") });
  assert.match(await meter(quick), /^CTX 25%/);
  pass("Changing the Quick Chat session replaces its context and ignores events from the prior session.");

  stage = "incomplete-counts-render";
  await selectSession("alpha");
  await verifyIncompleteCounts(a);

  stage = "final-audit";
  const networkAudit = await main.evaluate(`(()=>{
    const guard=globalThis.__contextOrderNetworkGuard;
    return {positiveCount:guard.positiveCount,attempts:guard.attempts,sessions:guard.sessions};
  })()`);
  assert.ok(networkAudit.positiveCount >= 9);
  observations.push({ stage: "network-audit", ...networkAudit, proxyConnections });
  assert.deepEqual(exceptions, []);
  await stop();
} catch (error) {
  failure = { stage, message: String(error?.message ?? error), stack: String(error?.stack ?? "") };
  console.error(failure);
} finally {
  if (child) {
    try { await stop(); } catch (error) {
      shutdownFailure = String(error?.message ?? error);
      failure ??= { stage: "shutdown", message: String(error?.message ?? error) };
      quick?.close(); desktop?.close(); main?.close();
      if (child.exitCode === null) { child.kill(); await Promise.race([childExit, sleep(5000)]); }
    }
  }
  if (proxyServer) await new Promise((done) => proxyServer.close(done));
  await mkdir(evidence, { recursive: true });
  const report = { success: !failure, mode: packaged ? "packaged" : "compiled", identity: identitySummary, passes, observations, exceptions, naturalExit, failure, shutdownFailure,
    scope: "Synthetic runtime events and real renderer behavior; does not verify filesystem diff scanning.",
    isolation: { temporaryDirectory: basename(temporary), profileVerified: bound, machinePolicyConfigured: "deny network.request and provider.request", startupGuardVerified, chromiumGuardVerified,
      networkObservation: "Only the recorded positive controls establish blocking; other attempted requests and proxy connections are reported without inferring that no requests occurred.", retained: true } };
  await writeFile(join(evidence, "result.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ success: !failure, passed: passes.length, evidence: join(evidence, "result.json"), naturalExit }));
  if (failure) process.exitCode = 1;
}
