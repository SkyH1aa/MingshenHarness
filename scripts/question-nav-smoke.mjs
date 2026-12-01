import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { experimentalExecutable } from './experimental-executable.mjs';

const temporary = await mkdtemp(resolve(tmpdir(), 'mingshen-question-nav-'));
const profile = resolve(temporary, 'profile');
const screenshots = resolve('.impeccable/review', `question-nav-${Date.now()}`);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const syntheticSecret = `synthetic-${randomUUID()}`;
const passed = [];
const errors = [];
const captures = [];
let child, childExit, renderer, main, responseStream;
let rendererOwned = false;
let failure = null;
let shutdownFailure = null;
let diagnostics = null;
let shutdown = { launched: false, quitRequested: false, exited: false, natural: false, forced: false, exitCode: null };
let cleanup = { status: 'retained', reason: 'not-attempted', temporaryDirectory: basename(temporary) };
const server = createServer(async (request, response) => {
  for await (const _chunk of request) {}
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  responseStream = response;
  response.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'Streaming answer for navigation verification.\n\n'.repeat(30) })}\n\n`);
});

async function bounded(promise, ms) {
  let timer;
  try { return await Promise.race([promise, new Promise(done => { timer = setTimeout(() => done(null), ms); })]); }
  finally { clearTimeout(timer); }
}
async function freePort() {
  const listener = createNetServer();
  await new Promise((done, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', done); });
  const port = listener.address().port;
  await new Promise(done => listener.close(done));
  return port;
}
async function connect(port, kind) {
  let target;
  for (let index = 0; index < 120; index++) {
    try { target = (await fetch(`http://127.0.0.1:${port}/json`).then(result => result.json())).find(item => item.webSocketDebuggerUrl && (kind === 'main'
      ? item.type === 'node' : item.type === 'page' && /\/renderer\/index\.html(?:[?#]|$)/.test(item.url))); if (target) break; } catch {}
    await sleep(100);
  }
  assert.ok(target, `No debugger on ${port}`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, reject) => { socket.addEventListener('open', done, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  let next = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const value = JSON.parse(String(event.data));
    if (value.method === 'Runtime.exceptionThrown') errors.push(value.params.exceptionDetails.exception?.description || value.params.exceptionDetails.text);
    const waiter = pending.get(value.id);
    if (!waiter) return;
    pending.delete(value.id); clearTimeout(waiter.timer);
    value.error ? waiter.reject(new Error(value.error.message)) : waiter.done(value.result);
  });
  const send = (method, params = {}) => new Promise((done, reject) => {
    const id = ++next;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timeout: ${method}`)); }, 30000);
    pending.set(id, { done, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const value = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (value.exceptionDetails) throw new Error(value.exceptionDetails.exception?.description || value.exceptionDetails.text);
    return value.result.value;
  };
  return { evaluate, send, close: () => {
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error('Inspector connection closed')); }
    pending.clear();
    socket.close();
  } };
}
const until = async (expression, timeout = 20000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await renderer.evaluate(expression)) return; await sleep(60); }
  throw new Error(`Timed out: ${expression}`);
};
async function key(key, code, extra = {}) {
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, ...(key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}), ...extra });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, ...extra });
}
async function hover(index) {
  const center = await renderer.evaluate(`(()=>{const r=document.querySelectorAll('.question-nav__marker')[${index}].getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await renderer.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...center });
  await until('Boolean(document.querySelector(".question-nav__preview"))');
}
async function clickMarker(index) {
  await renderer.evaluate(`document.querySelectorAll('.question-nav__marker')[${index}].click();true`);
  await sleep(120);
}
async function shot(name) {
  const image = await renderer.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(resolve(screenshots, `${name}.png`), Buffer.from(image.data, 'base64'));
  captures.push(`${name}.png`);
}
const metrics = () => renderer.evaluate('(()=>{const el=document.querySelector(".conversation-scroll");return {top:el.scrollTop,gap:el.scrollHeight-el.clientHeight-el.scrollTop}})()');
async function seed(sessionId, count, start = 0) {
  const messages = [];
  for (let index = start; index < start + count; index++) {
    const text = index === 0 ? 'PS C:\\Users\\Ming> package-win.cmd\n请检查打包失败原因，保留错误信息和现有目录。' : index === 1 ? '<img src=x onerror="window.__unsafePreview=true">\n' + 'Long untrusted text '.repeat(80) : `历史问题 ${index + 1}：定位与修复第 ${index + 1} 个问题\n请阅读之前的代码，完成相关检查。`;
    messages.push({ id: `fixture-user-${index}`, role: 'user', parts: index === 2 ? [{ type: 'attachment', attachment: { name: 'notes.txt', kind: 'file', size: 4, mimeType: 'text/plain', dataUrl: 'data:text/plain;base64,dGVzdA==' } }] : [{ type: 'text', text }] });
    messages.push({ id: `fixture-assistant-${index}`, role: 'assistant', parts: [{ type: 'text', text: `### 第 ${index + 1} 轮检查结果\n\n` + '已检查相关实现，记录执行过程并保留必要的文件引用。\n\n'.repeat(7) }] });
  }
  await main.evaluate(`(()=>{const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(${JSON.stringify(resolve(profile, 'mingshen.db'))});const insert=db.prepare('insert into messages(id,session_id,seq,role,parts_json,created_at) values(?,?,?,?,?,?)');let seq=Number(db.prepare('select coalesce(max(seq),0) as seq from messages where session_id=?').get(${JSON.stringify(sessionId)}).seq);for(const m of ${JSON.stringify(messages)})insert.run(m.id,${JSON.stringify(sessionId)},++seq,m.role,JSON.stringify(m.parts),new Date().toISOString());db.close();return true})()`);
}

function failureDetails(error, kind) {
  const locations = [...String(error?.stack || '').matchAll(/question-nav-smoke\.mjs:(\d+):(\d+)/g)]
    .map(match => Number(match[1]));
  const scalar = value => typeof value === 'number' || typeof value === 'boolean' ? value : null;
  return { kind, errorName: ['AssertionError', 'TypeError', 'Error'].includes(error?.name) ? error.name : 'Error',
    lines: locations, expected: scalar(error?.expected), actual: scalar(error?.actual), lastPassed: passed.at(-1) ?? null };
}

async function stopOwnedElectron() {
  if (!child) return;
  shutdown.launched = true;
  try { main?.close(); } catch {}
  if (rendererOwned && child.exitCode === null && child.signalCode === null) {
    shutdown.quitRequested = Boolean(await bounded(
      renderer.evaluate('setTimeout(()=>{void window.mingshen.desktopAction("quit")},100);true').then(() => true, () => false), 2000));
  }
  try { renderer?.close(); } catch {}
  const initialExit = await bounded(childExit, 5000);
  if (!initialExit && child.exitCode === null && child.signalCode === null) {
    shutdown.forced = true;
    child.kill();
    await bounded(childExit, 5000);
  }
  shutdown.exited = child.exitCode !== null || child.signalCode !== null;
  shutdown.exitCode = child.exitCode;
  shutdown.natural = shutdown.quitRequested && shutdown.exited && !shutdown.forced && child.exitCode === 0 && child.signalCode === null;
  if (shutdown.exited || initialExit?.error) child = undefined;
  else child.unref();
  assert.ok(shutdown.exited, 'Owned Electron did not exit');
  assert.ok(shutdown.natural, 'Owned Electron did not exit naturally with code zero after quit');
}

async function cleanupOwnedTemporary(path) {
  const normalized = resolve(path);
  assert.ok(dirname(normalized) === resolve(tmpdir()) && basename(normalized).startsWith('mingshen-question-nav-'), 'Unsafe temporary cleanup path');
  const script = `const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
    const target=path.resolve(process.argv[1]),root=path.resolve(os.tmpdir());
    if(path.dirname(target)!==root||!path.basename(target).startsWith('mingshen-question-nav-'))process.exit(2);
    fs.rm(target,{recursive:true,force:true,maxRetries:0}).then(()=>process.exit(0),error=>process.exit(({EBUSY:3,EPERM:4,EACCES:5})[error.code]||1));`;
  const helper = spawn(process.execPath, ['-e', script, normalized], { windowsHide: true, stdio: 'ignore' });
  const ended = new Promise(done => {
    helper.once('error', () => done({ code: null, error: true }));
    helper.once('exit', code => done({ code, error: false }));
  });
  const outcome = await bounded(ended, 10000);
  if (outcome) return { status: outcome.code === 0 ? 'removed' : 'retained',
    reason: outcome.error ? 'helper-error' : ({ 0: 'removed', 2: 'unsafe-path', 3: 'EBUSY', 4: 'EPERM', 5: 'EACCES' })[outcome.code] || 'helper-failed',
    helperExitCode: outcome.code, temporaryDirectory: basename(normalized) };
  helper.kill();
  if (!await bounded(ended, 5000)) helper.unref();
  return { status: 'retained', reason: 'helper-timeout', temporaryDirectory: basename(normalized) };
}

try {
  await mkdir(screenshots, { recursive: true });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  execFileSync(process.execPath, [resolve('scripts/prepare-experimental-runtime.cjs')], { windowsHide: true, stdio: 'pipe' });
  const home = resolve(temporary, 'home');
  const appData = resolve(home, 'AppData/Roaming');
  const localAppData = resolve(home, 'AppData/Local');
  const programData = resolve(temporary, 'program-data');
  const childTemp = resolve(temporary, 'child-temp');
  await Promise.all([profile, home, appData, localAppData, programData, childTemp].map(path => mkdir(path, { recursive: true })));
  const env = { ...process.env };
  const overrides = { HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData,
    ProgramData: programData, TEMP: childTemp, TMP: childTemp, CODEX_HOME: resolve(home, '.codex'),
    CLAUDE_CONFIG_DIR: resolve(home, '.claude'), WORKBUDDY_CONFIG_DIR: resolve(home, '.workbuddy'),
    ZCODE_HOME: resolve(home, '.zcode'), CODEX_PLUS_STATE_DIR: resolve(home, '.codex-plus'),
    DSH_HOME: resolve(home, '.dsh'), XDG_CONFIG_HOME: resolve(home, '.config'),
    XDG_DATA_HOME: resolve(home, '.local/share'), QODER_CONFIG_DIR: resolve(home, '.qoder'),
    MSH_EXPERIMENTAL: '1', MSH_USER_DATA_DIR: profile, MSH_DISABLE_AUTO_DEPENDENCIES: '1', MSH_NOTIFICATION_FIXTURE: '1' };
  for (const [name, value] of Object.entries(overrides)) {
    for (const key of Object.keys(env)) if (key.toUpperCase() === name.toUpperCase()) delete env[key];
    env[name] = value;
  }
  for (const key of Object.keys(env)) if (['ELECTRON_RUN_AS_NODE', 'ZCODE_DATA_BASE_DIR', 'OPENCODE_CONFIG',
    'OPENCODE_CONFIG_DIR', 'OPENCODE_DB', 'QODER_PROJECTS_DIR', 'QODERCN_CONFIG_DIR', 'NODE_PATH', 'NODE_OPTIONS'].includes(key.toUpperCase())) delete env[key];
  const mainPort = await freePort();
  let rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  child = spawn(experimentalExecutable(),
    [`--inspect=${mainPort}`, '.', `--remote-debugging-port=${rendererPort}`, `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`],
    { cwd: resolve('apps/desktop'), env, windowsHide: true, stdio: 'ignore' });
  childExit = new Promise(done => {
    child.once('error', () => done({ error: true }));
    child.once('exit', (code, signal) => done({ code, signal }));
  });
  main = await connect(mainPort, 'main');
  assert.equal(await main.evaluate('process.pid'), child.pid, 'Main inspector must belong to the owned Electron process');
  await main.evaluate('globalThis.__fetch=fetch;globalThis.fetch=(url,options)=>String(url).includes("/rest/v1/rpc/")?Promise.resolve(Response.json([])):globalThis.__fetch(url,options);true');
  renderer = await connect(rendererPort, 'renderer');
  await renderer.send('Runtime.enable');
  await until('Boolean(document.querySelector(".policy-consents"))');
  const actualProfile = await main.evaluate(`process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron').app.getPath('userData')`);
  assert.equal(resolve(actualProfile).toLowerCase(), resolve(profile).toLowerCase(), 'Electron must use the owned profile');
  const ownership = `navigation-${randomUUID()}`;
  const ownershipScript = `globalThis.__questionNavSmokeOwnership=${JSON.stringify(ownership)};true`;
  const windows = await main.evaluate(`(async()=>{const electron=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron');
    const windows=electron.BrowserWindow.getAllWindows().filter(window=>window.webContents.getURL().includes('/renderer/index.html'));
    await Promise.all(windows.map(window=>window.webContents.executeJavaScript(${JSON.stringify(ownershipScript)})));return windows.length;})()`);
  assert.ok(windows > 0, 'Owned Electron renderer was not found');
  assert.equal(await renderer.evaluate('globalThis.__questionNavSmokeOwnership'), ownership, 'Renderer inspector must belong to the owned Electron window');
  rendererOwned = true;
  await sleep(5100);
  await renderer.evaluate('document.querySelectorAll(".policy-consents input").forEach(el=>el.click());true');
  await until('[...document.querySelectorAll(".policy-dialog button")].some(el=>el.textContent.trim()==="同意并继续"&&!el.disabled)');
  await renderer.evaluate('[...document.querySelectorAll(".policy-dialog button")].find(el=>el.textContent.trim()==="同意并继续").click();true');
  await until('[...document.querySelectorAll(".policy-dialog button")].some(el=>el.textContent.trim()==="开始使用"&&!el.disabled)');
  await renderer.evaluate('[...document.querySelectorAll(".policy-dialog button")].find(el=>el.textContent.trim()==="开始使用").click();true');
  await until('!document.querySelector(".policy-dialog")');
  const fixture = await renderer.evaluate(`(async()=>{
    const p=await window.mingshen.createProvider({name:'Local navigation fixture',baseUrl:'http://127.0.0.1:${server.address().port}/v1',protocol:'openai_responses',authMode:'bearer',apiKey:${JSON.stringify(syntheticSecret)},keyLabel:'Local',neverReveal:true});
    const result=await window.mingshen.createModel({providerId:p.id,modelId:'nav-fixture',contextWindow:200000,maxOutputTokens:8192,inputModalities:['text','file'],toolCalls:false,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    const config={providerId:p.id,modelId:result.models[0].id,workspacePath:null,permissionMode:'request_approval',reasoningLevel:null};
    const other=await window.mingshen.createSession({...config,title:'Empty conversation'});
    const active=await window.mingshen.createSession({...config,title:'Question navigation'});
    for(const mcp of await window.mingshen.listMcpServers())if(mcp.enabled)await window.mingshen.setMcpServerEnabled(mcp.id,false);
    return {active,other};})()`);
  await renderer.send('Page.reload'); await until('Boolean(document.querySelector(".conversation-empty"))');
  assert.equal(await renderer.evaluate('Boolean(document.querySelector(".question-nav"))'), false);
  passed.push('An empty conversation has no navigation rail');
  await seed(fixture.active.id, 1);
  await renderer.send('Page.reload');
  await until('document.querySelectorAll(".message--user").length===1');
  assert.equal(await renderer.evaluate('Boolean(document.querySelector(".question-nav"))'), false);
  passed.push('A single-question conversation stays uncluttered without a redundant rail');
  await seed(fixture.active.id, 17, 1);
  await renderer.send('Page.reload');
  await until('document.querySelectorAll(".question-nav__marker").length===18');
  await renderer.evaluate(`window.__navEvents=[];for(const name of ['resize','blur','focus'])window.addEventListener(name,()=>window.__navEvents.push(name));for(const name of ['pointerenter','pointerleave','focusin','focusout','scroll'])document.querySelector('.question-nav').addEventListener(name,event=>window.__navEvents.push(name+':'+event.target.className),true);true`);
  await until('document.querySelector(".question-nav__marker[aria-current]")?.getAttribute("aria-controls")==="message-fixture-user-17"');
  await hover(0);
  const preview = await renderer.evaluate('document.querySelector(".question-nav__preview").innerText');
  assert.match(preview, /PS C:\\Users\\Ming/); assert.match(preview, /请检查打包失败原因/);
  assert.equal(await renderer.evaluate('Boolean(document.querySelector(".question-nav__preview p, .question-nav__preview small"))'), false);
  await shot('question-nav-zh-night');
  passed.push('For fewer than 20 questions each has a marker; hover shows the bounded title and the latest is active initially');
  await clickMarker(0);
  await until('document.querySelector(".question-nav__marker[aria-current]")?.getAttribute("aria-controls")==="message-fixture-user-0"');
  assert.equal(await renderer.evaluate('document.querySelector(".question-nav__marker[aria-current]").getAttribute("aria-controls")'), 'message-fixture-user-0');
  const alignment = await renderer.evaluate('document.querySelector("#message-fixture-user-0").getBoundingClientRect().top-document.querySelector(".conversation-scroll").getBoundingClientRect().top');
  assert.ok(alignment >= 0 && alignment <= 24, `Question not aligned: ${alignment}`);
  assert.equal(await renderer.evaluate('Boolean(document.querySelector(".question-nav__preview"))'), false);
  passed.push('Clicking the first marker jumps to the original question and updates the reading marker');

  await hover(1); assert.equal(await renderer.evaluate('Boolean(document.querySelector(".question-nav__preview img"))||Boolean(window.__unsafePreview)'), false);
  await renderer.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 100, y: 70 });
  await until('!document.querySelector(".question-nav__preview")');
  await hover(2); assert.match(await renderer.evaluate('document.querySelector(".question-nav__preview strong").textContent'), /问题 3/);
  passed.push('Preview treats HTML as plain text and provides a title for attachment-only questions');

  await renderer.evaluate('document.querySelectorAll(".question-nav__marker")[0].focus({preventScroll:true});true');
  await key('ArrowDown', 'ArrowDown');
  assert.equal(await renderer.evaluate('document.activeElement.getAttribute("aria-controls")'), 'message-fixture-user-1');
  await key('Escape', 'Escape', { windowsVirtualKeyCode: 27 }); await until('!document.querySelector(".question-nav__preview")');
  await key('End', 'End'); await key('Enter', 'Enter', { windowsVirtualKeyCode: 13 });
  await until('document.querySelector(".question-nav__marker[aria-current]")?.getAttribute("aria-controls")==="message-fixture-user-17"');
  passed.push('Keyboard arrows/Home/End select markers, Escape dismisses preview and Enter jumps');

  await renderer.evaluate('document.querySelector(".conversation-scroll").scrollTop=0;true');
  await until('document.querySelector(".question-nav__marker[aria-current]")?.getAttribute("aria-controls")==="message-fixture-user-0"');
  await renderer.evaluate('document.querySelector(".conversation-scroll").scrollTop=document.querySelector(".conversation-scroll").scrollHeight;true');
  await until('document.querySelector(".question-nav__marker[aria-current]")?.getAttribute("aria-controls")==="message-fixture-user-17"');
  passed.push('Ordinary conversation scrolling updates the active marker in both directions');

  await renderer.evaluate(`window.mingshen.sendChat({sessionId:${JSON.stringify(fixture.active.id)},text:'New question while navigating history'})`);
  await until('document.querySelectorAll(".question-nav__marker").length===19 && Boolean(document.querySelector(".message--streaming"))');
  await clickMarker(4); const before = await metrics();
  await until('document.querySelectorAll(".chat-scroll-controls button").length===1');
  responseStream.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: '\nMORE_STREAM_CONTENT\n' + 'Later streamed paragraph.\n\n'.repeat(20) })}\n\n`);
  await until('document.querySelector(".message--streaming")?.textContent.includes("MORE_STREAM_CONTENT")'); await sleep(200);
  assert.ok(Math.abs((await metrics()).top - before.top) <= 2);
  responseStream.write(`data: ${JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 100, output_tokens: 300, total_tokens: 400 } } })}\n\n`); responseStream.end();
  await until('!document.querySelector(".message--streaming")'); assert.ok((await metrics()).gap > 100);
  passed.push('New questions appear live; jumping to history pauses following through later streaming and completion');

  await renderer.send('Emulation.setDeviceMetricsOverride', { width: 1040, height: 680, deviceScaleFactor: 1, mobile: false });
  await renderer.evaluate(`document.querySelector('.desktop-caption__actions button[aria-label="中文 / English"]').click();document.documentElement.dataset.theme='day';true`);
  await sleep(350);
  await hover(3);
  assert.match(await renderer.evaluate('document.querySelector(".question-nav__preview").innerText'), /Question 4 \/ 19/);
  const layout = await renderer.evaluate('(()=>{const p=document.querySelector(".question-nav__preview").getBoundingClientRect(),r=document.querySelector(".question-nav").getBoundingClientRect(),c=document.querySelector(".composer-wrap").getBoundingClientRect(),body=document.querySelector(".conversation").getBoundingClientRect();return {p:{top:p.top,bottom:p.bottom,left:p.left,right:p.right},rail:r.right,content:body.right,bottom:r.bottom,composer:c.top,w:innerWidth,h:innerHeight,overflow:document.documentElement.scrollWidth>innerWidth}})()');
  assert.ok(layout.p.top >= 0 && layout.p.bottom <= layout.h && layout.p.left >= 0 && layout.p.right <= layout.w && !layout.overflow);
  assert.ok(layout.bottom <= layout.composer && layout.content < layout.rail - 20);
  const controls = await renderer.evaluate('(()=>{const a=document.querySelector(".chat-scroll-controls").getBoundingClientRect(),r=document.querySelector(".question-nav").getBoundingClientRect(),c=document.querySelector(".composer-wrap").getBoundingClientRect(),text=document.querySelector(".conversation").getBoundingClientRect();return {left:a.left,top:a.top,textRight:text.right,railBottom:r.bottom,bottom:a.bottom,composerTop:c.top}})()');
  assert.ok(controls.left >= controls.textRight+2 && controls.top >= controls.railBottom+8 && controls.bottom < controls.composerTop, JSON.stringify(controls));
  await renderer.evaluate('document.querySelectorAll(".question-nav__marker")[3].focus({preventScroll:true});true');
  await shot('question-nav-en-day-compact');
  passed.push('English/day compact layout keeps previews inside the viewport and markers clear of text/composer');

  await renderer.send('Emulation.clearDeviceMetricsOverride');
  await sleep(350);
  await renderer.evaluate(`document.querySelector('.app-topbar button[aria-label="Open workspace"]').click();true`);
  await until('Boolean(document.querySelector(".workspace-panel"))');
  const dock = await renderer.evaluate('(()=>{const rail=document.querySelector(".question-nav").getBoundingClientRect(),panel=document.querySelector(".workspace-panel").getBoundingClientRect(),button=document.querySelector(".chat-scroll-controls button").getBoundingClientRect(),text=document.querySelector(".conversation").getBoundingClientRect();return {railRight:rail.right,panelLeft:panel.left,buttonLeft:button.left,buttonRight:button.right,textRight:text.right}})()');
  assert.ok(dock.railRight <= dock.panelLeft && dock.buttonRight <= dock.panelLeft && dock.buttonLeft >= dock.textRight+2, JSON.stringify(dock));
  await renderer.evaluate(`document.querySelector('.app-topbar button[aria-label="Open workspace"]').click();true`);
  passed.push('Opening the right workspace dock does not place navigation over that panel');

  await renderer.evaluate('[...document.querySelectorAll(".session-row__title")].find(el=>el.textContent==="Empty conversation").click();true');
  await until('!document.querySelector(".question-nav")');
  await renderer.evaluate('[...document.querySelectorAll(".session-row__title")].find(el=>el.textContent==="Question navigation").click();true');
  await until('document.querySelectorAll(".question-nav__marker").length===19');
  assert.equal(await renderer.evaluate('Boolean(document.querySelector(".question-nav__preview"))'), false);
  passed.push('Switching conversations resets previews and uses only the selected conversation history');

  await seed(fixture.active.id, 100, 18);
  await renderer.send('Page.reload');
  await until('document.querySelectorAll(".question-nav__marker").length===20');
  const ordinals = Array.from({ length: 20 }, (_, index) => 1 + Math.round((index * 118) / 19));
  const sampledMarkers = await renderer.evaluate(`Array.from(document.querySelectorAll('.question-nav__marker'), marker => ({id:marker.getAttribute('aria-controls'),label:marker.getAttribute('aria-label')}))`);
  assert.equal(sampledMarkers.length, 20);
  for (const [index, ordinal] of ordinals.entries()) {
    // The separately submitted streaming question is ordinal 19; later fixtures follow it.
    const fixtureIndex = ordinal <= 18 ? ordinal - 1 : ordinal - 2;
    assert.equal(sampledMarkers[index].id, `message-fixture-user-${fixtureIndex}`);
    assert.match(sampledMarkers[index].label, new RegExp(`(?:^|\\D)${ordinal} / 119(?:\\D|$)`));
  }
  assert.equal(await renderer.evaluate('Boolean(document.getElementById("message-fixture-user-0"))'), false);
  for (const index of [0, 7, 10, 19]) {
    const id = sampledMarkers[index].id;
    await clickMarker(index);
    await until(`Boolean(document.getElementById(${JSON.stringify(id)})) && document.querySelector('.question-nav__marker[aria-current]')?.getAttribute('aria-controls')===${JSON.stringify(id)}`);
    const position = await renderer.evaluate(`document.getElementById(${JSON.stringify(id)}).getBoundingClientRect().top-document.querySelector('.conversation-scroll').getBoundingClientRect().top`);
    assert.ok(position >= 0 && position <= 24, `Sample ${ordinals[index]} did not jump to the question start: ${position}`);
  }
  await hover(10);
  assert.match(await renderer.evaluate('document.querySelector(".question-nav__preview").innerText'), new RegExp(`Question ${ordinals[10]} / 119`));
  passed.push('119 questions use exactly 20 globally sampled markers; jumps load and align their actual target messages');

  await renderer.send('Emulation.setDeviceMetricsOverride', { width: 1040, height: 400, deviceScaleFactor: 1, mobile: false });
  await until('document.querySelector(".question-nav__rail").scrollHeight>document.querySelector(".question-nav__rail").clientHeight');
  await renderer.evaluate('document.querySelectorAll(".question-nav__marker")[19].focus({preventScroll:true});true');
  await key('Home', 'Home'); await sleep(120);
  assert.equal(await renderer.evaluate('document.activeElement.getAttribute("aria-controls")'), 'message-fixture-user-0');
  assert.ok(await renderer.evaluate('document.querySelector(".question-nav__rail").scrollTop < 10'));
  await key('End', 'End'); await sleep(120);
  const shortLayout = await renderer.evaluate('(()=>{const rail=document.querySelector(".question-nav").getBoundingClientRect(),composer=document.querySelector(".composer-wrap").getBoundingClientRect();return {bottom:rail.bottom,composerTop:composer.top,width:document.documentElement.scrollWidth,height:innerHeight,viewportWidth:innerWidth}})()');
  assert.ok(shortLayout.bottom <= shortLayout.composerTop && shortLayout.width <= shortLayout.viewportWidth, JSON.stringify(shortLayout));
  await shot('question-nav-en-day-low-height-20');
  const railBefore = await renderer.evaluate('(()=>{const rail=document.querySelector(".question-nav__rail"),r=rail.getBoundingClientRect();return {top:rail.scrollTop,x:r.x+r.width/2,y:r.y+r.height/2,chat:document.querySelector(".conversation-scroll").scrollTop}})()');
  assert.ok(railBefore.top > 0);
  await renderer.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: railBefore.x, y: railBefore.y, deltaX: 0, deltaY: -200 });
  await until(`document.querySelector('.question-nav__rail').scrollTop<${railBefore.top - Math.min(10, railBefore.top / 2)}`);
  assert.ok(Math.abs((await metrics()).top - railBefore.chat) <= 2);
  passed.push('At low height, keyboard and mouse-wheel navigation stays inside the rail without moving the conversation');
  await renderer.send('Emulation.clearDeviceMetricsOverride');
  const history = await renderer.evaluate(`window.mingshen.getSessionMessagePage({sessionId:${JSON.stringify(fixture.active.id)},limit:1})`);
  await renderer.evaluate(`window.mingshen.rewriteAndSendChat({sessionId:${JSON.stringify(fixture.active.id)},messageId:'fixture-user-3',text:'Edited question: supersede later history'})`);
  await until('document.querySelectorAll(".question-nav__marker").length===4');
  assert.equal(await renderer.evaluate(`window.mingshen.getSessionMessagePage({sessionId:${JSON.stringify(fixture.active.id)},aroundMessageId:'fixture-user-4'}).then(()=>false,()=>true)`), true);
  await renderer.evaluate(`window.mingshen.stopChat(${JSON.stringify(fixture.active.id)})`);
  assert.ok(history.total > 200);
  passed.push('Editing an earlier question removes obsolete markers with its replaced history');
  assert.deepEqual(errors, []);
} catch (error) {
  failure = failureDetails(error, error?.name === 'AssertionError' ? 'assertion' : 'runtime');
  if (rendererOwned) {
    diagnostics = await bounded(renderer.evaluate(`(()=>{const markers=[...document.querySelectorAll('.question-nav__marker')];
      const active=document.querySelector('.question-nav__marker[aria-current]'),scroll=document.querySelector('.conversation-scroll');
      const marker=markers[0]?.getBoundingClientRect();return {markerCount:markers.length,activeIndex:markers.indexOf(active),
        focusedIndex:markers.indexOf(document.activeElement),scrollTop:scroll?.scrollTop??null,previewVisible:Boolean(document.querySelector('.question-nav__preview')),
        firstMarker:marker?{top:marker.top,bottom:marker.bottom,left:marker.left,right:marker.right}:null};})()`).catch(() => null), 2000);
    await bounded(shot('question-nav-failure').catch(() => null), 2000);
  }
} finally {
  try { await stopOwnedElectron(); }
  catch (error) { shutdownFailure = failureDetails(error, 'electron-shutdown'); }
  try {
    server.closeAllConnections();
    if (server.listening) await new Promise(done => server.close(done));
  } catch (error) { shutdownFailure ??= failureDetails(error, 'server-shutdown'); }
  try {
    cleanup = child ? { status: 'retained', reason: 'electron-still-running', temporaryDirectory: basename(temporary) }
      : await cleanupOwnedTemporary(temporary);
  } catch { cleanup = { status: 'retained', reason: 'cleanup-check-failed', temporaryDirectory: basename(temporary) }; }
  const success = failure === null && shutdownFailure === null && shutdown.natural;
  const result = { success, passed, captures, failure, diagnostics, runtimeExceptions: errors.length, shutdown, shutdownFailure, cleanup };
  const evidencePath = `.impeccable/review/${basename(screenshots)}/result.json`;
  try {
    const serialized = JSON.stringify(result, null, 2);
    assert.ok(!serialized.includes(syntheticSecret) && !serialized.includes(temporary), 'Evidence must not include the synthetic credential or temporary path');
    await mkdir(screenshots, { recursive: true });
    await writeFile(resolve(screenshots, 'result.json'), serialized);
    console.log(JSON.stringify({ success, passed: passed.length, evidence: evidencePath, shutdown, cleanup }));
  } catch {
    console.error('Unable to write the question navigation smoke result.');
    process.exitCode = 1;
  }
  if (!success) process.exitCode = 1;
}
