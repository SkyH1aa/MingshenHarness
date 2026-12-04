import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { experimentalExecutable } from './experimental-executable.mjs';
import { acceptPolicies, assertFixtureAppPath, freePort, isolatedEnvironment, pointerClick } from './desktop-smoke-fixture.mjs';
import { captureNativeSmokeScreenshot, resizeOwnedSmokeViewport } from './native-smoke-viewport.mjs';

const temporary = await mkdtemp(resolve(tmpdir(), 'mingshen-message-copy-'));
const screenshots = resolve('.impeccable/review', `v1391-message-copy-${Date.now()}`);
const currentVersion = JSON.parse(await readFile(resolve('package.json'), 'utf8')).version;
const memoryClipboard = process.env.MSH_COPY_CLIPBOARD === 'memory';
const keepFixture = process.argv.includes('--keep-fixture');
const desktop = resolve('apps/desktop');
const profile = resolve(temporary, 'profile');
const executable = experimentalExecutable();
const requireBase = JSON.stringify(resolve(desktop, 'package.json'));
const execFileAsync = promisify(execFile);
const sleep = ms => new Promise(done => setTimeout(done, ms));
async function withTimeout(promise, ms, fallback) {
  let timer;
  try {
    return await Promise.race([promise, new Promise(done => { timer = setTimeout(() => done(fallback), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}
const firstCode = 'const greeting = "你好 & <world>";\n\tconsole.log(greeting);\n';
const secondCode = 'SELECT \'quote\', "double", 1 < 2;\n';
const answer = `## 复制验证\n\n**完整回复**与行内代码 \`inline-only\`。\n\n\`\`\`typescript\n${firstCode}\`\`\`\n\n\`\`\`sql\n${secondCode}\`\`\`\n\n    indented & <text>\n\n\`\`\`\n${'long_line_'.repeat(50)}\n\`\`\`\n\n末尾结论。`;
const passed = [], errors = [], cleanupErrors = [];
const nativeViewports = [];
let child, childExited, main, renderer, rendererRaw, identity, outcome, failure, completed = false;
const clipboardSaved = false, clipboardRestored = false, clipboardRestoreStatus = 'not-applicable-memory';
let memoryWriteCount = 0;
let lastTestClipboard, streaming = false, requests = 0, releaseStream, streamHeld = false;
let startupVerified = false, mainVerified = false, rendererVerified = false, temporaryRemoved = false;
let networkGuardInstalled = false, currentNonce = null, rendererIdentityFailure;
let startupIdentity, osIdentity, pausedFrame, mainPort, rendererPort;
let stage = 'setup';
const streamHold = new Promise(done => { releaseStream = done; });
const server = createServer(async (request, response) => {
  const chunks = []; for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  if ((body.instructions || '').includes('会话标题生成')) {
    response.end(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: '复制验证' })}\n\ndata: ${JSON.stringify({ type: 'response.completed' })}\n\n`);
    return;
  }
  requests++; streaming = true;
  for (let offset = 0; offset < answer.length && !response.destroyed; offset += 35) {
    response.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: answer.slice(offset, offset + 35) })}\n\n`);
    if (!streamHeld && offset + 35 >= answer.indexOf(firstCode) + firstCode.length + 3) {
      streamHeld = true;
      await streamHold;
    }
    await sleep(100);
  }
  response.end(`data: ${JSON.stringify({ type: 'response.completed' })}\n\n`); streaming = false;
});
const processIdentityExpression = `(()=>{const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
  return{pid:process.pid,executable:process.execPath,cwd:process.cwd(),argv:process.argv,appPath:app.getAppPath(),userData:app.getPath('userData')}})()`;
function assertStartupIdentity(actual, phase = 'application') {
  assert.equal(actual.pid, child.pid);
  assert.equal(resolve(actual.executable).toLowerCase(), resolve(executable).toLowerCase());
  assert.equal(resolve(actual.cwd).toLowerCase(), desktop.toLowerCase());
  assertFixtureAppPath(actual.appPath, executable, desktop, phase);
  assert.ok(actual.argv.includes(`--mingshen-user-data=${profile}`));
  assert.ok(actual.argv.includes(`--user-data-dir=${profile}`));
  assert.ok(resolve(actual.userData).toLowerCase().startsWith(`${resolve(temporary)}${sep}`.toLowerCase()), 'Startup userData must be isolated');
}
async function verifyProcess() {
  assert.equal(process.platform, 'win32', 'This fixture verifies Windows process ownership');
  const {stdout}=await execFileAsync('powershell.exe',['-NoProfile','-Command',
    `$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${child.pid}'; if($null -eq $p){exit 2}; $p | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress`],
  {windowsHide:true,timeout:10000,maxBuffer:1024*1024});
  const actual=JSON.parse(stdout.replace(/^\uFEFF/,'').trim());
  assert.equal(actual.ProcessId,child.pid);
  assert.equal(resolve(actual.ExecutablePath).toLowerCase(),resolve(executable).toLowerCase());
  for(const argument of [`--mingshen-user-data=${profile}`,`--user-data-dir=${profile}`,`--inspect-brk=${mainPort}`])
    assert.ok(actual.CommandLine.toLowerCase().includes(argument.toLowerCase()),`Owned process is missing ${argument}`);
  osIdentity=actual;
}
async function ownedListener(port,wait=false) {
  const deadline=Date.now()+(wait?45000:0);
  for(;;){
    const {stdout}=await execFileAsync('netstat.exe',['-ano','-p','tcp'],{windowsHide:true,timeout:10000,maxBuffer:8*1024*1024});
    const owners=stdout.split(/\r?\n/).flatMap(line=>{const fields=line.trim().split(/\s+/);
      return fields[0]?.toUpperCase()==='TCP'&&fields[1]?.endsWith(`:${port}`)&&fields[2]?.endsWith(':0')&&/^\d+$/.test(fields.at(-1)||'')?[Number(fields.at(-1))]:[]});
    if(owners.length){assert.ok(owners.every(pid=>pid===child.pid),`Port ${port} is owned by another process`);await verifyProcess();return;}
    if(Date.now()>=deadline||child.exitCode!==null)throw new Error(`Owned inspector port ${port} is not listening`);
    await sleep(100);
  }
}
async function connectOwned(port,kind) {
  await ownedListener(port,true);
  let target;
  const deadline=Date.now()+45000;
  while(Date.now()<deadline&&!target){
    const targets=await fetch(`http://127.0.0.1:${port}/json`,{signal:AbortSignal.timeout(1500)}).then(response=>response.json()).catch(()=>[]);
    target=targets.find(item=>item.webSocketDebuggerUrl&&(kind==='main'?item.type==='node':
      item.type==='page'&&/\/renderer\/index\.html(?:[?#]|$)/.test(item.url)&&!new URL(item.url).searchParams.get('surface')));
    if(!target)await sleep(100);
  }
  assert.ok(target,`Missing owned ${kind} inspector`);
  const socket=new WebSocket(target.webSocketDebuggerUrl),pending=new Map(),events=new Map();
  let sequence=0;
  await new Promise((done,reject)=>{
    const cleanup=()=>{clearTimeout(timer);socket.removeEventListener('open',opened);socket.removeEventListener('error',failed);socket.removeEventListener('close',closed);};
    const opened=()=>{cleanup();done();};
    const failed=error=>{cleanup();socket.close();reject(error instanceof Error?error:new Error(`${kind} inspector connection failed`));};
    const closed=()=>{cleanup();reject(new Error(`${kind} inspector closed before opening`));};
    const timer=setTimeout(()=>failed(new Error(`${kind} inspector connection timeout`)),30000);
    socket.addEventListener('open',opened,{once:true});socket.addEventListener('error',failed,{once:true});socket.addEventListener('close',closed,{once:true});
  });
  const dispose=()=>{
    for(const waiter of pending.values()){clearTimeout(waiter.timer);waiter.reject(new Error(`${kind} inspector closed`));}pending.clear();
    for(const waiter of events.values()){clearTimeout(waiter.timer);waiter.reject(new Error(`${kind} inspector closed before event`));}events.clear();
  };
  socket.addEventListener('message',event=>{
    const message=JSON.parse(String(event.data)),listener=events.get(message.method);
    if(kind==='renderer'&&rendererVerified&&(message.method==='Runtime.executionContextsCleared'||
      (message.method==='Page.frameNavigated'&&!message.params.frame.parentId)))
      revokeRendererIdentity(`Unexpected renderer lifecycle event: ${message.method}`);
    if(listener){clearTimeout(listener.timer);events.delete(message.method);listener.done(message.params);}
    if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.exception?.description||message.params.exceptionDetails.text);
    if(message.method==='Inspector.targetCrashed')errors.push(`${kind} target crashed`);
    const waiter=pending.get(message.id);if(!waiter)return;pending.delete(message.id);clearTimeout(waiter.timer);
    message.error?waiter.reject(new Error(message.error.message)):waiter.done(message.result);
  });
  socket.addEventListener('close',()=>{if(kind==='renderer')revokeRendererIdentity('Renderer inspector closed');dispose();});
  const send=(method,params={})=>new Promise((done,reject)=>{
    if(socket.readyState!==WebSocket.OPEN)return reject(new Error(`${kind} inspector closed`));
    const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(new Error(`${kind} timeout: ${method}`));},30000);
    pending.set(id,{done,reject,timer});socket.send(JSON.stringify({id,method,params}));
  });
  const client={send,async evaluate(expression){const result=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result.value;},
    waitEvent(method){return new Promise((done,reject)=>{const timer=setTimeout(()=>{events.delete(method);reject(new Error(`${kind} event timeout: ${method}`));},30000);events.set(method,{done,reject,timer});});},
    close(){dispose();socket.close();}};
  try{await ownedListener(port);}catch(error){client.close();throw error;}
  return client;
}
function revokeRendererIdentity(reason) {
  rendererVerified=false;currentNonce=null;rendererIdentityFailure=reason;
}
async function evaluateOwned(expression) {
  assert.ok(rendererVerified&&currentNonce,'Copy fixture renderer identity is not verified');
  const nonce=currentNonce;
  try{
    const value=await rendererRaw.evaluate(`(async()=>{
      const verify=()=>{if(globalThis.__copyFixtureNonce!==${JSON.stringify(nonce)})throw new Error('Copy fixture renderer identity mismatch')};
      verify();const value=await (0,eval)(${JSON.stringify(expression)});verify();return value;
    })()`);
    assert.ok(rendererVerified&&currentNonce===nonce,'Copy fixture renderer identity changed during operation');
    return value;
  }catch(error){
    if(/context|navigat|destroyed|reload|identity/i.test(String(error))){
      revokeRendererIdentity(String(error));
      throw new Error('Copy fixture renderer identity revoked',{cause:error});
    }
    throw error;
  }
}
async function sendOwned(method,params={}) {
  await evaluateOwned('true');
  const nonce=currentNonce;
  try{
    const result=await rendererRaw.send(method,params);
    assert.ok(rendererVerified&&currentNonce===nonce,'Copy fixture renderer identity changed during command');
    await evaluateOwned('true');
    return result;
  }catch(error){
    revokeRendererIdentity(String(error));
    throw new Error('Copy fixture renderer identity revoked',{cause:error});
  }
}
async function verifyRenderer(oldMarker=null) {
  assert.ok(mainVerified,'Main ownership must be verified before binding a renderer');
  rendererVerified=false;currentNonce=null;
  const nonce=randomUUID(),script=`(()=>{if(${JSON.stringify(oldMarker)}!==null&&globalThis.__copyFixtureOldDocument===${JSON.stringify(oldMarker)})return false;globalThis.__copyFixtureNonce=${JSON.stringify(nonce)};return true})()`;
  const deadline=Date.now()+45000;
  while(Date.now()<deadline&&!rendererVerified){
    const injected=await main.evaluate(`(async()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
      const windows=BrowserWindow.getAllWindows().filter(win=>{if(win.isDestroyed()||win.webContents.isLoading())return false;const raw=win.webContents.getURL();
        if(!raw)return false;const url=new URL(raw);return url.pathname.endsWith('/renderer/index.html')&&!url.searchParams.get('surface')});
      if(windows.length!==1)return false;return windows[0].webContents.executeJavaScript(${JSON.stringify(script)});})()`);
    if(injected){
      rendererVerified=await rendererRaw.evaluate(`globalThis.__copyFixtureNonce===${JSON.stringify(nonce)}`);
      if(rendererVerified)currentNonce=nonce;
    }
    if(!rendererVerified)await sleep(100);
  }
  assert.ok(rendererVerified,'Renderer nonce does not belong to the owned main process');
}
async function reloadOwnedRenderer() {
  assert.ok(rendererVerified,'Only an owned renderer may be reloaded');
  const marker=randomUUID();
  await renderer.evaluate(`globalThis.__copyFixtureOldDocument=${JSON.stringify(marker)};true`);
  rendererVerified=false;currentNonce=null;
  await rendererRaw.send('Page.reload');
  await verifyRenderer(marker);
}
async function until(expression) {
  assert.ok(rendererVerified, 'Cannot inspect UI before renderer ownership is verified');
  const end=Date.now()+30000;
  while(Date.now()<end){
    if(await renderer.evaluate(expression))return;
    await sleep(50);
  }
  throw new Error(`Timed out: ${expression}`);
}
async function click(selector,text) {
  assert.ok(rendererVerified, 'Cannot operate an unverified renderer');
  const element=text?`[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.textContent.trim()===${JSON.stringify(text)}&&!e.disabled)`:`document.querySelector(${JSON.stringify(selector)})`;
  await pointerClick(renderer, element);
}
// Deliberately memory-only: this fixture never reads or writes the OS clipboard.
const canonicalSnapshot = items => JSON.stringify(items.map(entries => JSON.stringify(entries.map(entry => JSON.stringify(entry)).sort())).sort());
async function installMemoryClipboard(value) {
  assert.ok(memoryClipboard && rendererVerified, 'Only an owned renderer-memory clipboard may be used');
  await renderer.evaluate(`(()=>{
    window.__copyFixtureValue=${JSON.stringify(value)};
    window.__copyFixtureWrites=0;
    Object.defineProperty(navigator.clipboard,'writeText',{
      configurable:true,writable:true,value:async text=>{window.__copyFixtureValue=text;window.__copyFixtureWrites++}
    });
    return true;
  })()`);
  memoryWriteCount = 0;
}
async function clipboardSnapshot() {
  assert.ok(memoryClipboard && rendererVerified, 'Native clipboard access is disabled');
  const text = await renderer.evaluate('window.__copyFixtureValue');
  return [[{type:'text/plain',kind:'blob',mime:'text/plain',data:Buffer.from(text,'utf8').toString('base64')}]];
}
function snapshotText(snapshot) {
  const entry = snapshot.flat().find(item => item.type === 'text/plain' && item.kind === 'blob');
  return entry ? Buffer.from(entry.data, 'base64').toString('utf8').replaceAll('\r\n','\n') : null;
}
async function assertClipboardOwned() {
  if (!lastTestClipboard || canonicalSnapshot(await clipboardSnapshot()) !== canonicalSnapshot(lastTestClipboard))
    throw new Error('Clipboard changed outside the fixture; stopping before another write');
}
async function setSentinel(sentinel) {
  await installMemoryClipboard(sentinel);
  lastTestClipboard = await clipboardSnapshot();
}
async function expectClipboard(text) {
  for(let i=0;i<100;i++) {
    const snapshot = await clipboardSnapshot();
    const writes = memoryClipboard ? await renderer.evaluate('window.__copyFixtureWrites') : null;
    if (snapshotText(snapshot) === text && (!memoryClipboard || writes > memoryWriteCount)) {
      if (memoryClipboard) memoryWriteCount = writes;
      lastTestClipboard = snapshot;
      return;
    }
    if (canonicalSnapshot(snapshot) !== canonicalSnapshot(lastTestClipboard))
      throw new Error('Clipboard changed outside the fixture while waiting for a copy');
    await sleep(50);
  }
  throw new Error('The expected fixture clipboard content was not observed');
}
async function shot(name) { assert.ok(rendererVerified, 'Cannot capture an unverified renderer');await sleep(180);const value=await captureNativeSmokeScreenshot(renderer);await writeFile(resolve(screenshots,`${name}.png`),Buffer.from(value.data,'base64')); }
try {
  assert.ok(memoryClipboard,'Set MSH_COPY_CLIPBOARD=memory explicitly; native clipboard tests are disabled');
  await mkdir(screenshots,{recursive:true});await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const env=await isolatedEnvironment(temporary);mainPort=await freePort();
  rendererPort=await freePort();while(rendererPort===mainPort)rendererPort=await freePort();
  child=spawn(executable,[`--inspect-brk=${mainPort}`,'.',`--remote-debugging-port=${rendererPort}`,'--force-device-scale-factor=1',`--mingshen-user-data=${profile}`,`--user-data-dir=${profile}`,'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--disable-background-networking'],{cwd:desktop,env,windowsHide:true,stdio:'ignore'});
  childExited=new Promise(done=>{child.once('error',error=>done({error:String(error)}));child.once('exit',(code,signal)=>done({code,signal}));});
  stage='owned startup and network isolation';
  main=await connectOwned(mainPort,'main');
  const paused=main.waitEvent('Debugger.paused');paused.catch(()=>{});
  await main.send('Debugger.enable');await main.send('Runtime.runIfWaitingForDebugger');
  pausedFrame=(await paused).callFrames[0].callFrameId;
  const startup=await main.send('Debugger.evaluateOnCallFrame',{callFrameId:pausedFrame,returnByValue:true,expression:processIdentityExpression});
  assert.ok(!startup.exceptionDetails,'Cannot read paused startup identity');
  startupIdentity=startup.result.value;assertStartupIdentity(startupIdentity,'paused-loader');startupVerified=true;
  const allowedOrigin=`http://127.0.0.1:${server.address().port}`;
  const guard=await main.send('Debugger.evaluateOnCallFrame',{callFrameId:pausedFrame,returnByValue:true,expression:`(()=>{
    if(process.pid!==${child.pid})throw new Error('Startup ownership changed');
    const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron'),originalFetch=globalThis.fetch;
    globalThis.fetch=(input,options)=>{const url=new URL(input instanceof Request?input.url:String(input));
      if(url.origin===${JSON.stringify(allowedOrigin)})return originalFetch(input,options);
      if(url.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));
      return Promise.reject(new Error('Copy fixture blocks non-loopback network'));};
    electron.app.on('session-created',session=>session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(details,callback)=>callback({cancel:new URL(details.url).origin!==${JSON.stringify(allowedOrigin)}})));
    return true;})()`});
  assert.ok(!guard.exceptionDetails&&guard.result.value,'Cannot install the verified loopback network guard');
  networkGuardInstalled=true;
  await main.send('Debugger.resume');pausedFrame=undefined;await main.send('Debugger.disable');
  await ownedListener(rendererPort,true);
  const identityDeadline=Date.now()+45000;
  do{identity=await main.evaluate(processIdentityExpression);assertStartupIdentity(identity);
    if(resolve(identity.userData).toLowerCase()===profile.toLowerCase())break;await sleep(100);
  }while(Date.now()<identityDeadline);
  assert.equal(resolve(identity.userData).toLowerCase(),profile.toLowerCase());mainVerified=true;
  rendererRaw=await connectOwned(rendererPort,'renderer');
  renderer={evaluate:evaluateOwned,send:sendOwned,close:()=>rendererRaw.close()};await verifyRenderer();
  await renderer.send('Runtime.enable');await renderer.send('Page.enable');await renderer.send('Page.bringToFront');
  await until('Boolean(window.mingshen?.getAppInfo)');
  identity.version=await renderer.evaluate('window.mingshen.getAppInfo().then(info=>info.version)');
  assert.equal(identity.version,currentVersion);
  await main.evaluate(`globalThis.__electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');true`);
  stage='first-run agreements';
  await acceptPolicies(renderer);
  const session=await renderer.evaluate(`(async()=>{const p=await window.mingshen.createProvider({name:'Copy fixture',baseUrl:'http://127.0.0.1:${server.address().port}/v1',protocol:'openai_responses',authMode:'bearer',apiKey:'local-copy-fixture',keyLabel:'Fixture',neverReveal:true});const provider=await window.mingshen.createModel({providerId:p.id,modelId:'copy',displayName:'Copy fixture',contextWindow:128000,maxOutputTokens:4096,inputModalities:['text'],toolCalls:true,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});for(const m of await window.mingshen.listMcpServers())if(m.enabled)await window.mingshen.setMcpServerEnabled(m.id,false);return window.mingshen.createSession({title:'复制按钮验证',providerId:p.id,modelId:provider.models[0].id,workspacePath:null,permissionMode:'full_access',reasoningLevel:null})})()`);
  await reloadOwnedRenderer();await until('Boolean(document.querySelector(".composer textarea"))');
  await renderer.evaluate('true');
  await main.evaluate(`(async()=>{
    const w=globalThis.__electron.BrowserWindow.getAllWindows().find(win=>new URL(win.webContents.getURL()).pathname.endsWith('/renderer/index.html'));
    if(!w||!await w.webContents.executeJavaScript(${JSON.stringify(`globalThis.__copyFixtureNonce===${JSON.stringify(currentNonce)}`)}))throw new Error('Copy fixture window identity mismatch');
    w.show();w.focus();return true;
  })()`);
  await until('document.hasFocus()');
  stage='streaming and completed copy memory assertions';
  const sentinel = `mingshen-copy-fixture-${randomUUID()}`;
  await setSentinel(sentinel);
  await renderer.evaluate(`window.mingshen.sendChat({sessionId:${JSON.stringify(session.id)},text:'展示四种代码块，验证复制原文。'})`);
  await until(`document.querySelector('.message--streaming pre code')?.textContent===${JSON.stringify(firstCode)}`);
  for(let i=0;i<100&&!streamHeld;i++)await sleep(50);
  assert.equal(streamHeld,true,'The fixture must pause after the first code block');
  await until('Boolean(document.querySelector(".message--streaming .markdown-code-toolbar .copy-control > button"))');
  assert.equal(streaming,true);assert.equal(await renderer.evaluate('document.querySelectorAll(".message--streaming .message-actions--assistant").length'),0);
  const renderedCode = await renderer.evaluate('document.querySelector(".message--streaming pre code")?.textContent');
  assert.ok(renderedCode && renderedCode.length > 0);
  await assertClipboardOwned();
  await click('.message--streaming .markdown-code-toolbar .copy-control > button');
  await expectClipboard(renderedCode);
  const copiedCode = snapshotText(lastTestClipboard);
  assert.ok(copiedCode && renderedCode.startsWith(copiedCode), 'The streaming copy must be a nonempty exact prefix of the rendered code');
  releaseStream();
  await until(`window.mingshen.getSession(${JSON.stringify(session.id)}).then(s=>s.status==='idle')`);
  await until('document.querySelectorAll(".message--assistant .markdown-code-toolbar .copy-control > button").length===4');
  passed.push('Streaming code blocks expose Copy without a full-reply button; updates and finalization preserve valid React/DOM state');
  await assertClipboardOwned();
  await click('.message-actions--assistant button');await expectClipboard(answer);
  assert.equal(await renderer.evaluate('document.querySelector(".message-actions--assistant button").title'),'已复制');
  await renderer.evaluate('document.querySelector(".conversation-scroll").scrollTop=document.querySelector(".conversation-scroll").scrollHeight;true');
  await shot('v129-message-copy-reply');
  passed.push('Completed reply copies exact original Markdown including all code blocks, Chinese and final conclusion; success feedback is visible');
  const blocks=await renderer.evaluate('[...document.querySelectorAll(".message--assistant pre code")].map(e=>e.textContent)');
  assert.equal(blocks[0],firstCode);assert.equal(blocks[1],secondCode);assert.equal(blocks[2],'indented & <text>\n');
  for(let i=0;i<blocks.length;i++) {
    await assertClipboardOwned();
    await renderer.evaluate(`document.querySelectorAll('.message--assistant .markdown-code-toolbar .copy-control > button')[${i}].click();true`);
    await expectClipboard(blocks[i]);
  }
  assert.equal(await renderer.evaluate('document.querySelectorAll(".message--assistant .markdown-body p .markdown-code-toolbar").length'),0);
  passed.push('Every fenced, unlabeled and indented block copies only its own code, preserving tabs, newlines, quotes, angle brackets and ampersands; inline code is unchanged');
  await renderer.evaluate('globalThis.__writeText=navigator.clipboard.writeText.bind(navigator.clipboard);navigator.clipboard.writeText=()=>Promise.reject(new Error("Local clipboard fixture failure"));true');
  await assertClipboardOwned();
  await click('.message-actions--assistant button');await until('Boolean(document.querySelector(".message-actions--assistant [role=alert]"))');
  assert.equal(await renderer.evaluate('document.querySelector(".message-actions--assistant button").disabled'),false);
  await assertClipboardOwned();
  await renderer.evaluate('navigator.clipboard.writeText=globalThis.__writeText;true');await click('.message-actions--assistant button');await expectClipboard(answer);
  await until('!document.querySelector(".message-actions--assistant [role=alert]")');
  passed.push('Clipboard failure stays local with a retryable themed error; retry copies successfully without altering the conversation');
  await renderer.evaluate('document.querySelector(".conversation-scroll").scrollTop=0;true');
  await shot('v129-message-copy-zh-night');
  await renderer.evaluate('window.mingshen.desktopAction("locale","en").then(()=>{localStorage.setItem("mingshen.locale","en");localStorage.setItem("mingshen.theme","day")})');
  await reloadOwnedRenderer();
  await until('document.querySelectorAll(".message--assistant .markdown-code-toolbar .copy-control > button").length===4');
  await installMemoryClipboard(snapshotText(lastTestClipboard));
  nativeViewports.push(await resizeOwnedSmokeViewport({main,renderer,pid:child.pid,nonceExpression:'globalThis.__copyFixtureNonce',width:1040,height:680}));
  const button='.message--assistant .markdown-code-toolbar .copy-control > button';
  assert.equal(await renderer.evaluate(`document.querySelector(${JSON.stringify(button)}).getAttribute('aria-label')`),'Copy code');
  assert.equal(await renderer.evaluate('document.querySelector(".message-actions--assistant button").getAttribute("aria-label")'),'Copy response');
  await renderer.evaluate(`document.querySelector(${JSON.stringify(button)}).focus();true`);
  await assertClipboardOwned();
  await renderer.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});
  await renderer.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await expectClipboard(firstCode);
  await until('document.querySelector(".markdown-code-toolbar .copy-control > button").title==="Copied"');
  assert.ok(await renderer.evaluate('(()=>{const e=document.querySelector(".markdown-code-toolbar [role=status]");return e.classList.contains("visually-hidden")&&e.getBoundingClientRect().width<=1})()'));
  assert.ok(await renderer.evaluate('[...document.querySelectorAll(".message--assistant .markdown-code-block")].every(e=>e.getBoundingClientRect().right<=innerWidth)'));
  await renderer.evaluate('document.querySelectorAll(".message--assistant .markdown-code-block")[3].scrollIntoView({block:"center",inline:"nearest"});true');
  await renderer.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))');
  const longBlock = await renderer.evaluate(`(()=>{const block=document.querySelectorAll('.message--assistant .markdown-code-block')[3];
    const pre=block.querySelector('pre'),button=block.querySelector('.markdown-code-toolbar .copy-control > button'),r=button.getBoundingClientRect();
    const x=r.left+r.width/2,y=r.top+r.height/2,hit=document.elementFromPoint(x,y),max=pre.scrollWidth-pre.clientWidth;
    pre.scrollLeft=max;
    return {max,scrollLeft:pre.scrollLeft,overflowX:getComputedStyle(pre).overflowX,
      reachable:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&Boolean(hit&&(hit===button||button.contains(hit)))};
  })()`);
  assert.ok(longBlock.max>0 && longBlock.scrollLeft>0 && ['auto','scroll'].includes(longBlock.overflowX), 'The long code block must scroll horizontally');
  assert.equal(longBlock.reachable,true,'The long code copy button must remain pointer-reachable');
  await shot('v129-message-copy-en-day');
  passed.push('Reload preserves copy controls; English day compact layout and keyboard Enter work; long code scrolls without pushing controls outside the viewport');
  assert.deepEqual(errors,[]);assert.equal(requests,1);
  completed = true;
} catch(cause) {
  failure = String(cause.stack || cause);
  const body = rendererVerified ? await withTimeout(renderer.evaluate('document.body.innerText').catch(()=>null),2000,null) : null;
  console.error(JSON.stringify({passed,errors,body},null,2));
  if(rendererVerified)await withTimeout(shot('v129-message-copy-failure').catch(()=>{}),2000);
  console.error(cause);process.exitCode=1;
} finally {
  releaseStream();
  const cleanupFailure=error=>{const text=String(error.stack||error);cleanupErrors.push(text);failure??=text;process.exitCode=1;};
  if(child?.exitCode===null&&child.signalCode===null){
    let quitRequested=false;
    if(main&&startupVerified){
      try{
        await verifyProcess();
        const actual=pausedFrame?await main.send('Debugger.evaluateOnCallFrame',{callFrameId:pausedFrame,returnByValue:true,expression:processIdentityExpression}).then(result=>{
          assert.ok(!result.exceptionDetails,'Cannot recheck paused shutdown identity');return result.result.value;
        }):await main.evaluate(processIdentityExpression);
        assertStartupIdentity(actual,pausedFrame?'paused-loader':'application');
        if(mainVerified)assert.equal(resolve(actual.userData).toLowerCase(),profile.toLowerCase());
        const expression=`(()=>{
          if(process.pid!==${child.pid})throw new Error('Startup ownership changed before quit');
          const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${requireBase})('electron');
          if(!${networkGuardInstalled}){
            const deny=()=>{throw new Error('Copy fixture blocks network during shutdown')};
            globalThis.fetch=()=>Promise.reject(new Error('Copy fixture blocks network during shutdown'));
            const net=builtin('net'),tls=builtin('tls'),dns=builtin('dns');
            net.Socket.prototype.connect=deny;net.connect=deny;net.createConnection=deny;tls.connect=deny;
            for(const name of ['lookup','lookupService','resolve','resolve4','resolve6','resolveAny','resolveCaa','resolveCname','resolveMx','resolveNaptr','resolveNs','resolvePtr','resolveSoa','resolveSrv','resolveTxt','reverse']){
              if(typeof dns[name]==='function')dns[name]=deny;
              if(typeof dns.promises?.[name]==='function')dns.promises[name]=async()=>deny();
              if(typeof dns.Resolver?.prototype[name]==='function')dns.Resolver.prototype[name]=deny;
              if(typeof dns.promises?.Resolver?.prototype[name]==='function')dns.promises.Resolver.prototype[name]=async()=>deny();
            }
            builtin('module').syncBuiltinESMExports();
            electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
              {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,callback)=>callback({cancel:true})));
          }
          setTimeout(()=>electron.app.quit(),100);return true;
        })()`;
        if(pausedFrame){
          const result=await main.send('Debugger.evaluateOnCallFrame',{callFrameId:pausedFrame,returnByValue:true,expression});
          assert.ok(!result.exceptionDetails&&result.result.value,'Cannot request normal startup quit');
          await main.send('Debugger.resume');pausedFrame=undefined;
        }else await main.evaluate(expression);
        networkGuardInstalled=true;
        quitRequested=true;
      }catch(error){cleanupFailure(error);}
    }
    if(!quitRequested)cleanupFailure(new Error('No verified owned application was available for normal quit; process and fixture retained untouched'));
  }
  renderer?.close();main?.close();
  if(child){
    outcome=await withTimeout(childExited,40000,null);
    if(!outcome){outcome={code:null,signal:null,alive:true};child.unref();}
    if(outcome.code!==0||outcome.signal||outcome.alive||outcome.error)cleanupFailure(new Error(`Abnormal fixture exit: ${JSON.stringify(outcome)}`));
  }
  try{server.closeAllConnections();if(server.listening)await new Promise((done,reject)=>server.close(error=>error?reject(error):done()));}
  catch(error){cleanupFailure(error);}
  if(!keepFixture&&completed&&process.exitCode!==1&&outcome?.code===0&&!outcome.signal){
    try{
      const actual=await realpath(temporary),root=await realpath(tmpdir());
      assert.ok(actual.toLowerCase().startsWith(`${root}${sep}`.toLowerCase())&&basename(actual).startsWith('mingshen-message-copy-'),'Unsafe fixture cleanup path');
      await rm(actual,{recursive:true,force:true,maxRetries:3,retryDelay:200});temporaryRemoved=true;
    }catch(error){cleanupFailure(error);}
  }
  const profilePreserved=!temporaryRemoved;
  await mkdir(screenshots,{recursive:true});
  await writeFile(resolve(screenshots,'result.json'),JSON.stringify({success:completed&&process.exitCode!==1,version:currentVersion,stage,identity,startupIdentity,osIdentity,startupVerified,mainVerified,rendererVerified,networkGuardInstalled,rendererIdentityFailure,outcome,passed,requests,errors,cleanupErrors,nativeViewports,clipboardMode:memoryClipboard?'renderer-memory':'disabled-not-memory',clipboardSaved,clipboardRestored,clipboardRestoreStatus,keepFixture,profilePreserved,retainedProfile:profilePreserved?temporary:undefined,failure,boundaries:['All five copy checks use an explicitly selected renderer-memory clipboard, never the OS clipboard.','Only the isolated source Electron process is exercised; no installer or installed application is started.','Any failure retains the isolated profile even when the owned application naturally exits with code zero; no process is killed.']},null,2));
  console.log(`Evidence: ${resolve(screenshots,'result.json')}`);
}
