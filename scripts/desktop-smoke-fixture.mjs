import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";

export function assertFixtureAppPath(actualAppPath, launchedExecutable, applicationPath, phase = "application") {
  assert.ok(["application", "paused-loader"].includes(phase), "Unknown desktop fixture identity phase");
  const canonical = (value) => realpathSync.native(resolve(value)).toLowerCase();
  const executable = realpathSync.native(resolve(launchedExecutable));
  const expected = phase === "paused-loader"
    ? join(dirname(executable), "resources", "default_app.asar") : applicationPath;
  assert.equal(canonical(actualAppPath), canonical(expected), `Unexpected appPath during ${phase}`);
  return { phase, appPath: realpathSync.native(resolve(actualAppPath)) };
}

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export function waitForWebSocketOpen(socket, label, timeoutMs = 10_000) {
  assert.ok(Number.isFinite(timeoutMs) && timeoutMs > 0, "Debugger handshake timeout must be positive and finite");
  return new Promise((done, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeEventListener("open", opened);
      socket.removeEventListener("error", failed);
      socket.removeEventListener("close", closed);
      if (!error) { done(); return; }
      try { socket.close(); } catch (closeError) {
        reject(new AggregateError([error, closeError], error.message));
        return;
      }
      reject(error);
    };
    const opened = () => finish();
    const failed = () => finish(new Error(`${label} debugger WebSocket failed before open`));
    const closed = () => finish(new Error(`${label} debugger WebSocket closed before open`));
    const timer = setTimeout(() => finish(new Error(`${label} debugger WebSocket handshake timed out after ${timeoutMs}ms`)), timeoutMs);
    socket.addEventListener("open", opened);
    socket.addEventListener("error", failed);
    socket.addEventListener("close", closed);
    if (socket.readyState === 1) opened();
    else if (socket.readyState === 2 || socket.readyState === 3) closed();
  });
}

export async function freePort() {
  const server = createServer();
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  const port = server.address().port;
  await new Promise((done, reject) => server.close((error) => error ? reject(error) : done()));
  return port;
}

export async function isolatedEnvironment(temporary) {
  const home = join(temporary, "home");
  const programData = join(temporary, "program-data");
  const overrides = {
    HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"), ProgramData: programData,
    ALLUSERSPROFILE: programData, TEMP: join(temporary, "child-temp"), TMP: join(temporary, "child-temp"),
    CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    WORKBUDDY_CONFIG_DIR: join(home, ".workbuddy"), ZCODE_HOME: join(home, ".zcode"),
    CODEX_PLUS_STATE_DIR: join(home, ".codex-plus"), DSH_HOME: join(home, ".dsh"),
    QODER_CONFIG_DIR: join(home, ".qoder"), XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"), MSH_EXPERIMENTAL: "1",
    MSH_USER_DATA_DIR: join(temporary, "profile"), MSH_DISABLE_AUTO_DEPENDENCIES: "1",
    MSH_NOTIFICATION_FIXTURE: "1",
  };
  await Promise.all([overrides.APPDATA, overrides.LOCALAPPDATA, programData, overrides.TEMP]
    .map((path) => mkdir(path, { recursive: true })));
  const env = { ...process.env };
  for (const [name, value] of Object.entries(overrides)) {
    for (const key of Object.keys(env)) if (key.toUpperCase() === name.toUpperCase()) delete env[key];
    env[name] = value;
  }
  for (const key of Object.keys(env)) {
    if (["ELECTRON_RUN_AS_NODE", "ELECTRON_RENDERER_URL", "MSH_DEBUG_PORT", "ZCODE_DATA_BASE_DIR",
      "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "OPENCODE_DB", "QODER_PROJECTS_DIR", "QODERCN_CONFIG_DIR",
      "NODE_OPTIONS", "NODE_PATH"].includes(key.toUpperCase())) delete env[key];
  }
  return env;
}

export async function connect(port, kind, errors) {
  let target;
  for (let attempt = 0; attempt < 450 && !target; attempt++) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) })
        .then((response) => response.json());
      target = targets.find((item) => item.webSocketDebuggerUrl && (kind === "main"
        ? item.type === "node" : item.type === "page" && /\/renderer\/index\.html(?:[?#]|$)/.test(item.url)));
    } catch {}
    if (!target) await sleep(100);
  }
  assert.ok(target, `Missing ${kind} debugger target`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  const eventListeners = new Map();
  let sequence = 0;
  await waitForWebSocketOpen(socket, kind);
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown")
      errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === "Inspector.targetCrashed") errors.push(`${kind} target crashed`);
    for (const listener of eventListeners.get(message.method) ?? []) listener(message.params);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    message.error ? waiter.reject(new Error(message.error.message)) : waiter.done(message.result);
  });
  socket.addEventListener("close", () => {
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error(`${kind} inspector closed`)); }
    pending.clear();
  });
  const send = (method, params = {}) => new Promise((done, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${kind} timeout: ${method}`)); }, 60_000);
    pending.set(id, { done, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  return {
    send,
    onEvent(method, listener) {
      const listeners = eventListeners.get(method) ?? new Set();
      listeners.add(listener);
      eventListeners.set(method, listeners);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) eventListeners.delete(method);
      };
    },
    async evaluate(expression) {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    },
    close() { socket.close(); },
  };
}

export async function waitFor(renderer, expression, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (await renderer.evaluate(expression)) return; }
    catch (error) { if (!/context|navigat|destroyed|reload/i.test(String(error))) throw error; }
    await sleep(80);
  }
  throw new Error(`Timed out waiting for: ${expression}`);
}

export async function waitAnimationFrames(renderer, label = "visual frame probe") {
  return renderer.evaluate(`new Promise((done,reject)=>{
    let first,second,frames=0;
    const timer=setTimeout(()=>{cancelAnimationFrame(first);cancelAnimationFrame(second);
      const probe=window.__upgradeCubeProbe?.read(),lastDraw=probe?.tiles?.reduce((latest,tile)=>Math.max(latest,tile.at),0);
      reject(new Error('Animation-frame deadline: '+JSON.stringify({label:${JSON.stringify(label)},frames,visibility:document.visibilityState,focus:document.hasFocus(),performanceNow:performance.now(),lastDrawAt:lastDraw??null,flow:document.querySelector('[data-flow-state]')?.getAttribute('data-flow-state'),drift:document.querySelector('[data-drift-state]')?.getAttribute('data-drift-state')})));
    },2000);
    first=requestAnimationFrame(()=>{frames++;second=requestAnimationFrame(()=>{frames++;clearTimeout(timer);done(true)})});
  })`);
}

export async function pointerClick(renderer, expression) {
  await waitFor(renderer, `Boolean((${expression})?.getClientRects().length&&!(${expression}).disabled)`);
  const key = `__desktopSmokePointer_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const read = (point) => renderer.evaluate(`(()=>{const element=globalThis[${JSON.stringify(key)}],candidate=${expression};
    if(!element?.isConnected||element!==candidate||element.disabled)return {valid:false};
    const r=element.getBoundingClientRect(),x=${point ? JSON.stringify(point.x) : 'r.left+r.width/2'},y=${point ? JSON.stringify(point.y) : 'r.top+r.height/2'},hit=document.elementFromPoint(x,y);
    return {valid:r.width>0&&r.height>0,x,y,left:r.left,top:r.top,width:r.width,height:r.height,
      reachable:Boolean(hit&&(hit===element||element.contains(hit))),visibility:document.visibilityState,focus:document.hasFocus()};})()`);
  const stable = (a, b) => a.valid && b.valid && a.reachable && b.reachable &&
    ['left', 'top', 'width', 'height'].every(field => Math.abs(a[field] - b[field]) <= 0.5);
  let last;
  let failure;
  try {
    await renderer.evaluate(`(()=>{const element=${expression};globalThis[${JSON.stringify(key)}]=element;
      element.scrollIntoView({block:'nearest',inline:'nearest'});return true})()`);
    const startedAt = Date.now();
    let deadline = startedAt + 2000;
    let visibilityGraceUsed = false;
    // Hidden Chromium windows can suspend rAF; native pointer safety depends on geometry instead.
    while (Date.now() < deadline) {
      const before = await read();
      await sleep(40);
      const point = await read();
      last = { before, point };
      if (!stable(before, point)) continue;
      await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none" });
      await sleep(40);
      const after = await read(point);
      last.after = after;
      if (
        !visibilityGraceUsed &&
        after.valid &&
        after.reachable &&
        (point.visibility !== after.visibility || point.focus !== after.focus)
      ) {
        visibilityGraceUsed = true;
        deadline += 2000;
      }
      if (!stable(point, after)) continue;
      await renderer.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1 });
      await renderer.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", buttons: 0, clickCount: 1 });
      return;
    }
    assert.fail(`Control did not settle within ${deadline - startedAt}ms: ${expression}; ${JSON.stringify(last)}`);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try { await renderer.evaluate(`delete globalThis[${JSON.stringify(key)}]`); }
    catch (error) {
      if (failure) throw new AggregateError([failure, error], failure.message);
      throw error;
    }
  }
}

export async function acceptPolicies(renderer) {
  await waitFor(renderer, 'Boolean(document.querySelector(".policy-consents"))');
  await renderer.evaluate('Promise.resolve(window.mingshen.readPolicy("terms","zh-CN")).catch(()=>null)');
  await sleep(5_200);
  const count = await renderer.evaluate('document.querySelectorAll(".policy-consents input[type=checkbox]").length');
  assert.equal(count, 3, "The three agreement checkboxes must be visible");
  for (let index = 0; index < count; index++)
    await pointerClick(renderer, `document.querySelectorAll('.policy-consents input[type=checkbox]')[${index}]`);
  assert.equal(await renderer.evaluate('[...document.querySelectorAll(".policy-consents input[type=checkbox]")].every(input=>input.checked)'), true);
  for (const label of ["同意并继续", "开始使用"]) {
    const target = `[...document.querySelectorAll('.policy-dialog button')].find(element=>element.textContent.trim()===${JSON.stringify(label)})`;
    await pointerClick(renderer, target);
  }
  await waitFor(renderer, '!document.querySelector(".policy-dialog")');
}

export async function verifyIdentity(main, renderer, child, executable, temporary, version) {
  const requireBase = JSON.stringify(resolve("apps/desktop/package.json"));
  const identity = await main.evaluate(`(()=>{const electron=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    return {pid:process.pid,executable:process.execPath,userData:electron.app.getPath('userData'),appPath:electron.app.getAppPath()}})()`);
  assert.equal(identity.pid, child.pid);
  assert.equal(resolve(identity.executable).toLowerCase(), resolve(executable).toLowerCase());
  assert.equal(resolve(identity.userData).toLowerCase(), resolve(temporary, "profile").toLowerCase());
  assert.equal(resolve(identity.appPath).toLowerCase(), resolve("apps/desktop").toLowerCase());
  await waitFor(renderer, "Boolean(window.mingshen?.getAppInfo)");
  identity.version = await renderer.evaluate("window.mingshen.getAppInfo().then(info=>info.version)");
  assert.equal(identity.version, version);
  return identity;
}
