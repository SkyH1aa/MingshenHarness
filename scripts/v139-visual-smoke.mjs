import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { experimentalExecutable } from './experimental-executable.mjs';

const packaged = process.env.MSH_SMOKE_PACKAGED_EXE;
assert.ok(!packaged || isAbsolute(packaged), 'MSH_SMOKE_PACKAGED_EXE must be an absolute path');
const executable = packaged ? resolve(packaged) : experimentalExecutable();
if (packaged) assert.equal(basename(executable).toLowerCase(), 'mingshenharness.exe');
const temporary = await mkdtemp(join(tmpdir(), 'mingshen-v139-visual-'));
const profile = join(temporary, 'profile');
const workspace = join(temporary, 'workspace');
const evidence = resolve('.impeccable/review', `v139-visual-${Date.now()}`);
const q = JSON.stringify;
const sleep = ms => new Promise(done => setTimeout(done, ms));
const requireBase = packaged ? "process.getBuiltinModule('path').join(process.resourcesPath,'app.asar','package.json')" : q(resolve('apps/desktop/package.json'));
const errors = [], captures = [];
let child, exited, main, renderer, stage = 'setup';

async function freePort() {
  const server = createServer();
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  const value = server.address().port;
  await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
  return value;
}
async function connect(target, label) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, reject) => { socket.addEventListener('open', done, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  const pending = new Map(), events = new Map();
  let id = 0;
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    if (events.has(message.method)) events.get(message.method)(message.params);
    if (label === 'renderer' && message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id); clearTimeout(entry.timer);
    message.error ? entry.reject(new Error(message.error.message)) : entry.done(message.result);
  });
  socket.addEventListener('close', () => { for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error(`${label} connection closed`)); } pending.clear(); });
  const send = (method, params = {}) => new Promise((done, reject) => {
    const sequence = ++id;
    const timer = setTimeout(() => { pending.delete(sequence); reject(new Error(`${label}: ${method} timed out`)); }, 15000);
    pending.set(sequence, { done, reject, timer });
    socket.send(q({ id: sequence, method, params }));
  });
  const evaluate = async expression => {
    const value = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (value.exceptionDetails) throw new Error(value.exceptionDetails.exception?.description ?? value.exceptionDetails.text);
    return value.result.value;
  };
  const waitEvent = method => new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 15000);
    events.set(method, value => { clearTimeout(timer); events.delete(method); done(value); });
  });
  return { send, evaluate, waitEvent, close: () => socket.close() };
}
async function connectPort(port, filter, label) {
  for (let i = 0; i < 450; i++) {
    try {
      const result = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) }).then(response => response.json());
      const target = result.find(item => item.webSocketDebuggerUrl && filter(item));
      if (target) return await connect(target, label);
    } catch {}
    await sleep(100);
  }
  throw new Error(`${label} inspector unavailable`);
}
async function wait(expression, timeout = 45000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { if (await renderer.evaluate(expression)) return; } catch (error) { last = String(error); }
    await sleep(100);
  }
  throw new Error(`${stage}: timed out on ${expression}${last ? ` (${last})` : ''}`);
}
async function click(expression) {
  await wait(`Boolean((${expression})?.getClientRects().length&&!(${expression}).disabled)`);
  const p = await renderer.evaluate(`(()=>{const el=${expression};el.scrollIntoView({block:'nearest'});const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,hit=document.elementFromPoint(x,y);return{x,y,reachable:!!hit&&(hit===el||el.contains(hit))}})()`);
  assert.ok(p.reachable, `Control cannot be clicked: ${expression}`);
  await renderer.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'none' });
  await renderer.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 });
  await renderer.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1 });
}
async function clickText(selector, text) {
  await click(`[...document.querySelectorAll(${q(selector)})].find(el=>el.getClientRects().length&&el.textContent.trim()===${q(text)})`);
}
async function reload() {
  await renderer.evaluate('window.__v139Reload=true;true');
  await renderer.send('Page.reload');
  await wait('!window.__v139Reload&&Boolean(document.querySelector(".composer textarea"))');
}
async function capture(name) {
  await renderer.send('Page.bringToFront');
  await wait('document.visibilityState==="visible"');
  await renderer.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))');
  const image = await renderer.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(join(evidence, `${name}.png`), Buffer.from(image.data, 'base64'));
  captures.push(`${name}.png`);
}
async function bounds(width, height) {
  await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await renderer.evaluate('window.dispatchEvent(new Event("resize"));true');
  await sleep(200);
  const geometry = await renderer.evaluate(`(()=>{const rect=s=>{const r=document.querySelector(s)?.getBoundingClientRect();return r&&{left:r.left,right:r.right,bottom:r.bottom,width:r.width,height:r.height}};return{overflow:document.documentElement.scrollWidth>innerWidth+1,caption:rect('.desktop-caption'),shell:rect('.app-shell'),composer:rect('.composer')}})()`);
  assert.equal(geometry.overflow, false, q(geometry));
  for (const key of ['caption', 'shell', 'composer']) {
    const rect = geometry[key];
    assert.ok(rect && rect.width > 0 && rect.height > 0 && rect.left >= -1 && rect.right <= width + 1 && rect.bottom <= height + 1, `${key}: ${q(geometry)}`);
  }
}
async function pressEscape() {
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
}
async function exerciseComposer(style, theme) {
  stage = `${style} ${theme} composer options`;
  const toggle = 'document.querySelector("[data-testid=composer-options-toggle]")';
  await bounds(800, 600);
  // A narrow workspace may have an inspector drawer open; dismiss its scrim as a user would.
  if (await renderer.evaluate('Boolean(document.querySelector(".workbench-drawer-scrim")?.getClientRects().length)')) {
    const point = await renderer.evaluate(`(()=>{
      const scrim=document.querySelector('.workbench-drawer-scrim'),r=scrim.getBoundingClientRect();
      for(let y=r.top+10;y<r.bottom;y+=20)for(let x=r.left+10;x<r.right;x+=20)
        if(document.elementFromPoint(x,y)===scrim)return{x,y};
      return null;
    })()`);
    assert.ok(point, 'An open drawer must provide a reachable dismiss surface');
    await renderer.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 });
    await renderer.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1 });
    await wait('!document.querySelector(".workbench-drawer-scrim")');
  }
  await wait(`${toggle}?.getAttribute('aria-expanded')==='false'`);
  assert.equal(await renderer.evaluate('document.querySelector(".composer-options")?.hidden'), true);
  await click(toggle);
  await wait(`${toggle}?.getAttribute('aria-expanded')==='true'`);
  const narrow = await renderer.evaluate(`(()=>{
    const composer=document.querySelector('.composer'),options=document.querySelector('.composer-options'),button=${toggle};
    const rect=element=>{const r=element.getBoundingClientRect();return{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width}};
    return{composer:rect(composer),options:rect(options),hidden:options.hidden,controls:button.getAttribute('aria-controls'),id:options.id,
      modelName:document.querySelector('.chat-model-picker .model-picker__trigger')?.getAttribute('aria-label'),
      providerHidden:getComputedStyle(document.querySelector('.chat-model-picker .model-picker__inline-provider')).display==='none',
      effortCount:document.querySelectorAll('.composer [data-testid=reasoning-balance-trigger],.composer [data-testid=reasoning-balance-input],.composer [data-testid=reasoning-option-wheel-trigger],.composer [data-testid=reasoning-option-wheel]').length};
  })()`);
  assert.equal(narrow.hidden, false);
  assert.equal(narrow.controls, narrow.id);
  assert.equal(narrow.effortCount, 1);
  assert.match(narrow.modelName, /Visual fixture model/);
  assert.match(narrow.modelName, /Visual fixture provider/);
  assert.ok(narrow.options.left >= narrow.composer.left - 1 && narrow.options.right <= narrow.composer.right + 1 &&
    narrow.options.top >= narrow.composer.top - 1 && narrow.options.bottom <= narrow.composer.bottom + 1,
  `Narrow options extend outside the composer: ${q(narrow)}`);
  await capture(`${style}-${theme}-composer-options`);

  await bounds(1920, 1080);
  const effort = style === 'orbit' ? 'reasoning-option-wheel' : 'reasoning-balance';
  const field = `[data-testid=${style === 'orbit' ? effort : effort+'-input'}]`, trigger = `[data-testid=${effort}-trigger]`;
  await wait(`Boolean(document.querySelector(${q(field+','+trigger)}))`);
  assert.equal(await renderer.evaluate(`document.querySelectorAll(${q(field+','+trigger)}).length`), 1);
  await bounds(800, 600);
  await wait(`Boolean(document.querySelector(${q(trigger)})?.getClientRects().length)`);
  assert.equal(await renderer.evaluate(`document.querySelectorAll(${q(field+','+trigger)}).length`), 1);
  assert.equal(await renderer.evaluate(`document.querySelector(${q(trigger)}).closest('.composer-options')===null`), true, 'Thinking must retain a visible compact primary entry rather than hiding in More');
  await renderer.evaluate('document.querySelector(".composer-options .composer-agent select").focus();true');
  await pressEscape();
  await wait(`${toggle}?.getAttribute('aria-expanded')==='false'&&document.activeElement===${toggle}`);
  await click(`document.querySelector(${q(trigger)})`);
  await wait(`document.querySelector(${q(trigger)})?.getAttribute('aria-expanded')==='true'&&Boolean(document.querySelector(${q(field)})?.getClientRects().length)`);
  await click(`document.querySelector(${q(field)})`);
  await pressEscape();
  await wait(`document.querySelector(${q(trigger)})?.getAttribute('aria-expanded')==='false'&&document.activeElement===document.querySelector(${q(trigger)})`);
  assert.equal(await renderer.evaluate('document.querySelectorAll(".composer__footer [data-testid=composer-file-upload]").length'), 1);
  assert.match(await renderer.evaluate('document.querySelector(".composer__footer [data-testid=composer-file-upload]").textContent'), /上传附件/);

  await click('document.querySelector("[data-testid=capability-picker-trigger]")');
  await wait('Boolean(document.querySelector("[data-testid=capability-picker-panel]"))');
  assert.equal(await renderer.evaluate('document.querySelectorAll("[data-testid=capability-picker-panel] .extension-attachment-action").length'), 0, 'Do not duplicate the primary upload entry in the capabilities dialog');
  await pressEscape();
  await wait('!document.querySelector("[data-testid=capability-picker-panel]")&&document.activeElement===document.querySelector("[data-testid=capability-picker-trigger]")');
  if (style === 'orbit') {
    const actions = await renderer.evaluate('[...document.querySelectorAll(".orbit-tool-rail [data-orbit-action]")].map(el=>el.dataset.orbitAction)');
    assert.deepEqual(actions, ['files', 'terminal', 'review', 'settings']);
    assert.equal(await renderer.evaluate('document.querySelectorAll(".orbit-workspace-header [data-orbit-action=panels]").length'), 1);
  }
}

try {
  await Promise.all([mkdir(workspace, { recursive: true }), mkdir(evidence, { recursive: true })]);
  const mainPort = await freePort();
  let rendererPort = await freePort();
  while (rendererPort === mainPort) rendererPort = await freePort();
  const home = join(temporary, 'home');
  const overrides = {
    HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
    ProgramData: join(temporary, 'program-data'), ALLUSERSPROFILE: join(temporary, 'program-data'), TEMP: join(temporary, 'child-temp'), TMP: join(temporary, 'child-temp'),
    CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'), WORKBUDDY_CONFIG_DIR: join(home, '.workbuddy'), ZCODE_HOME: join(home, '.zcode'),
    CODEX_PLUS_STATE_DIR: join(home, '.codex-plus'), DSH_HOME: join(home, '.dsh'), QODER_CONFIG_DIR: join(home, '.qoder'),
    XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'), MSH_EXPERIMENTAL: '1', MSH_USER_DATA_DIR: profile,
    MSH_DISABLE_AUTO_DEPENDENCIES: '1', MSH_NOTIFICATION_FIXTURE: '1',
  };
  await Promise.all([overrides.APPDATA, overrides.LOCALAPPDATA, overrides.ProgramData, overrides.TEMP].map(path => mkdir(path, { recursive: true })));
  const env = { ...process.env };
  for (const [name, value] of Object.entries(overrides)) {
    for (const key of Object.keys(env)) if (key.toUpperCase() === name.toUpperCase()) delete env[key];
    env[name] = value;
  }
  for (const key of Object.keys(env)) if (['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MSH_DEBUG_PORT', 'ZCODE_DATA_BASE_DIR', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_DB', 'QODER_PROJECTS_DIR', 'QODERCN_CONFIG_DIR', 'NODE_OPTIONS', 'NODE_PATH'].includes(key.toUpperCase())) delete env[key];
  child = spawn(executable, [`--inspect-brk=${mainPort}`, ...(packaged ? [] : ['.']), `--remote-debugging-port=${rendererPort}`,
    `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`, '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:1',
    '--proxy-bypass-list=<-loopback>', '--disable-background-networking'], { cwd: packaged ? dirname(executable) : resolve('apps/desktop'), env, windowsHide: true, stdio: 'ignore' });
  exited = new Promise(done => { child.once('error', error => done({ error: String(error) })); child.once('exit', (code, signal) => done({ code, signal })); });
  stage = 'main inspector';
  main = await connectPort(mainPort, item => item.type === 'node', 'main');
  const paused = main.waitEvent('Debugger.paused');
  await main.send('Debugger.enable');
  await main.send('Runtime.runIfWaitingForDebugger');
  const stop = await paused;
  const guard = await main.send('Debugger.evaluateOnCallFrame', { callFrameId: stop.callFrames[0].callFrameId, returnByValue: true, expression: `(()=>{
    if(process.pid!==${child.pid})throw new Error('Inspector belongs to another process');
    const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${requireBase})('electron');
    globalThis.fetch=()=>Promise.reject(new Error('Visual fixture blocks network'));
    const deny=()=>{throw new Error('Visual fixture blocks network')};
    for(const name of ['http','https']){const value=builtin(name);value.request=value.get=deny}
    const net=builtin('net');net.connect=net.createConnection=net.Socket.prototype.connect=deny;
    builtin('tls').connect=deny;
    for(const name of ['dns','dns/promises']){const value=builtin(name);for(const key of Object.keys(value))if(/^(lookup|resolve|reverse)/.test(key)&&typeof value[key]==='function')value[key]=deny}
    builtin('module').syncBuiltinESMExports();
    electron.app.on('session-created',session=>session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
    return true;
  })()` });
  assert.ok(!guard.exceptionDetails && guard.result.value, 'Could not isolate startup network');
  await main.send('Debugger.resume');
  await main.send('Debugger.disable');
  stage = 'renderer connection';
  renderer = await connectPort(rendererPort, item => item.type === 'page' && /\/renderer\/index\.html(?:[?#]|$)/.test(item.url), 'renderer');
  await renderer.send('Runtime.enable');
  await renderer.send('Page.enable');
  const identity = await main.evaluate(`(()=>{const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');return{pid:process.pid,executable:process.execPath,userData:electron.app.getPath('userData'),appPath:electron.app.getAppPath(),isPackaged:electron.app.isPackaged}})()`);
  assert.equal(identity.pid, child.pid);
  assert.equal(resolve(identity.executable).toLowerCase(), resolve(executable).toLowerCase());
  assert.equal(resolve(identity.userData).toLowerCase(), resolve(profile).toLowerCase());
  assert.equal(resolve(identity.appPath).toLowerCase(), resolve(packaged ? join(dirname(executable), 'resources', 'app.asar') : 'apps/desktop').toLowerCase());
  if (packaged) assert.equal(identity.isPackaged, true);
  await wait('Boolean(window.mingshen?.getAppInfo)');
  assert.equal(await renderer.evaluate('window.mingshen.getAppInfo().then(info=>info.version)'), '1.4.00');
  await renderer.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  stage = 'first-run agreement';
  await wait('Boolean(document.querySelector(".policy-consents"))');
  await renderer.evaluate('Promise.resolve(window.mingshen.readPolicy("terms","zh-CN")).catch(()=>null)');
  await sleep(5200);
  const count = await renderer.evaluate('document.querySelectorAll(".policy-consents input[type=checkbox]").length');
  assert.ok(count > 0, 'Agreement checkboxes are missing');
  for (let i = 0; i < count; i++) await click(`document.querySelectorAll('.policy-consents input[type=checkbox]')[${i}]`);
  assert.equal(await renderer.evaluate('[...document.querySelectorAll(".policy-consents input[type=checkbox]")].every(el=>el.checked)'), true);
  await clickText('.policy-dialog button', '同意并继续');
  await clickText('.policy-dialog button', '开始使用');
  await wait('!document.querySelector(".policy-dialog")&&Boolean(document.querySelector(".setup-shell,.app-shell"))');
  console.log('PASS: first-run agreement completed with pointer clicks in an isolated profile');
  stage = 'local fixture';
  await renderer.evaluate(`(async()=>{
    const p=await window.mingshen.createProvider({name:'Visual fixture provider',baseUrl:'http://127.0.0.1:1/v1',protocol:'openai_responses',authMode:'bearer',apiKey:'fixture-only',keyLabel:'Fixture',neverReveal:true});
    const m=await window.mingshen.createModel({providerId:p.id,modelId:'visual-fixture',displayName:'Visual fixture model',contextWindow:128000,maxOutputTokens:8192,inputModalities:['text'],toolCalls:true,parallelToolCalls:true,reasoningLevels:['none'],anthropicNoneBehavior:'disabled'});
    await window.mingshen.createSession({title:'本地设计检查',workspacePath:${q(workspace)},providerId:p.id,modelId:m.models[0].id,permissionMode:'full_access',reasoningLevel:null});return true;
  })()`);
  await reload();
  for (const style of ['simple', 'orbit']) {
    stage = `${style} style`;
    if (style === 'orbit') {
      await click('document.querySelector(\'.app-topbar button[aria-label="打开设置"],.orbit-tool-rail button[data-orbit-action="settings"]\')');
      await click('document.querySelector(\'.interface-style-option[data-interface-style="orbit"]\')');
      await wait('window.mingshen.getUiPreferences().then(p=>p.interfaceStyle==="orbit")');
      await renderer.evaluate('window.__v139Reload=true;true');
      await click('document.querySelector(".interface-style-apply")');
      await wait('!window.__v139Reload&&document.documentElement.dataset.interfaceStyle==="orbit"&&Boolean(document.querySelector(".composer textarea"))');
    }
    for (const theme of ['night', 'day']) {
      stage = `${style} ${theme}`;
      if (await renderer.evaluate('document.documentElement.dataset.theme') !== theme) await click('document.querySelector(\'.app-topbar button[aria-label="切换到日间主题"],.app-topbar button[aria-label="切换到夜间主题"]\')');
      await wait(`document.documentElement.dataset.theme===${q(theme)}`);
      await sleep(700);
      await bounds(1440, 900); await capture(`${style}-${theme}`);
      await bounds(800, 600); await capture(`${style}-${theme}-compact`);
      await exerciseComposer(style, theme);
    }
    await bounds(1440, 900);
    await click('document.querySelector(".composer textarea")');
    assert.equal(await renderer.evaluate('document.activeElement===document.querySelector(".composer textarea")'), true);
    assert.ok(await renderer.evaluate('getComputedStyle(document.querySelector(".composer")).borderColor'));
    assert.equal(await renderer.evaluate('getComputedStyle(document.querySelector(".composer"),"::before").animationName'), 'none', 'An idle focused composer must have a static ring');
    await renderer.evaluate('(async()=>window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),motion:"off"}))()');
    await reload();
    await wait('document.documentElement.dataset.motion==="off"');
    assert.equal(await renderer.evaluate('document.getAnimations().filter(a=>a.playState==="running").length'), 0);
    await renderer.evaluate('(async()=>window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),motion:"system"}))()');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await reload();
    assert.equal(await renderer.evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches'), true);
    assert.equal(await renderer.evaluate('document.getAnimations().filter(a=>a.playState==="running").length'), 0);
    await renderer.send('Emulation.setEmulatedMedia', { features: [] });
    console.log(`PASS: ${style} day/night, compact bounds, focus, motion off and reduced motion`);
  }
  assert.deepEqual(errors, []);
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ version: '1.4.00', packaged: Boolean(packaged), identity, captures, exceptions: errors }, null, 2));
  console.log(`Screenshots: ${evidence}`);
} catch (error) {
  console.error(`FAILED at ${stage}:`, error);
  if (renderer) await capture('failure').catch(() => {});
  process.exitCode = 1;
} finally {
  main?.close();
  if (renderer && child?.exitCode === null) await renderer.evaluate('setTimeout(()=>void window.mingshen.desktopAction("quit"),50);true').catch(() => {});
  renderer?.close();
  if (child && child.exitCode === null) {
    const result = await Promise.race([exited, sleep(10000).then(() => null)]);
    if (!result) { child.kill(); await Promise.race([exited, sleep(5000)]); console.error('Fixture required forced termination'); process.exitCode = 1; }
    else if (result.code !== 0) { console.error('Fixture exited abnormally:', result); process.exitCode = 1; }
  }
  const root = resolve(tmpdir()) + sep;
  assert.ok(temporary.startsWith(root) && temporary.slice(root.length).startsWith('mingshen-v139-visual-'), 'Unsafe fixture cleanup path');
  await rm(temporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}
