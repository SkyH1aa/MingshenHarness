import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { experimentalExecutable } from "./experimental-executable.mjs";

const temporary = await mkdtemp(join(tmpdir(), "mingshen-v138-branches-"));
const home = join(temporary, "home");
const profile = join(temporary, "profile");
const workspace = join(temporary, "workspace");
const evidence = resolve(".impeccable/review", `v138-branch-pagination-${Date.now()}`);
const secret = `branch-pagination-fixture-${randomUUID()}`;
const passes = [];
const screenshots = [];
const exceptions = [];
const observations = [];
const expectedByBranch = { main: [], feature: [] };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const quote = JSON.stringify;
let child;
let main;
let renderer;

function record(description) {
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
    if (message.error) waiter.reject(new Error(message.error.message));
    else waiter.done(message.result);
  });
  const send = (method, params = {}) => new Promise((done, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP timeout: ${method}`));
    }, 60_000);
    pending.set(id, { done, reject, timer });
    socket.send(quote({ id, method, params }));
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

async function until(expression, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await renderer.evaluate(expression)) return;
    } catch (error) {
      if (!/context|navigat|destroyed|reload/i.test(String(error))) throw error;
    }
    await sleep(80);
  }
  throw new Error(`Timed out waiting for: ${expression}`);
}

async function clickExpression(target) {
  await until(`Boolean((${target})?.getClientRects().length&&!(${target}).disabled)`);
  const point = await renderer.evaluate(`(()=>{
    const element=${target};element.scrollIntoView({block:'nearest',inline:'nearest'});
    const rect=element.getBoundingClientRect(),x=rect.left+rect.width/2,y=rect.top+rect.height/2;
    const hit=document.elementFromPoint(x,y);
    return {x,y,reachable:Boolean(hit&&(hit===element||element.contains(hit)))};
  })()`);
  assert.equal(point.reachable, true, `Control is not pointer-reachable: ${target}`);
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none", buttons: 0 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1 });
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", buttons: 0, clickCount: 1 });
}

async function click(selector) {
  await clickExpression(`document.querySelector(${quote(selector)})`);
}

function groupSelector(branch) {
  return `.session-group[data-testid="session-group"][data-branch="${branch}"][data-worktree="false"]`;
}

async function clickGroupText(branch, text) {
  const target = `[...document.querySelectorAll(${quote(`${groupSelector(branch)} button.session-group__show-all`)})].find(element=>element.textContent.trim()===${quote(text)})`;
  await clickExpression(target);
}

async function openGroup(branch) {
  const header = `${groupSelector(branch)} .session-group__header`;
  await until(`Boolean(document.querySelector(${quote(header)}))`);
  if (await renderer.evaluate(`document.querySelector(${quote(header)}).getAttribute('aria-expanded')==='false'`))
    await click(header);
  await until(`document.querySelector(${quote(header)})?.getAttribute('aria-expanded')==='true'`);
}

async function acceptPolicies() {
  await until('Boolean(document.querySelector(".policy-consents"))');
  await renderer.evaluate('Promise.resolve(window.mingshen.readPolicy("terms","zh-CN")).catch(()=>null)');
  await sleep(5_200);
  await renderer.evaluate('document.querySelectorAll(".policy-consents input").forEach(input=>input.click());true');
  for (const label of ["同意并继续", "开始使用"]) {
    const target = `[...document.querySelectorAll('.policy-dialog button')].find(element=>!element.disabled&&element.textContent.trim()===${quote(label)})`;
    await until(`Boolean(${target})`);
    await renderer.evaluate(`${target}.click();true`);
  }
  await until('!document.querySelector(".policy-dialog")');
  if (await renderer.evaluate('Boolean(document.querySelector("#update-title"))')) {
    await renderer.evaluate('[...document.querySelectorAll("button")].find(element=>element.textContent.trim()==="稍后再说")?.click();true');
    await until('!document.querySelector("#update-title")');
  }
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
  const overrides = {
    HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData,
    ProgramData: programData, TEMP: childTemp, TMP: childTemp, CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"), WORKBUDDY_CONFIG_DIR: join(home, ".workbuddy"),
    ZCODE_HOME: join(home, ".zcode"), CODEX_PLUS_STATE_DIR: join(home, ".codex-plus"),
    DSH_HOME: join(home, ".dsh"), XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"), QODER_CONFIG_DIR: join(home, ".qoder"),
    MSH_EXPERIMENTAL: "1", MSH_USER_DATA_DIR: profile, MSH_DISABLE_AUTO_DEPENDENCIES: "1", MSH_NOTIFICATION_FIXTURE: "1",
  };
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
  await main.evaluate(`(()=>{globalThis.__branchBlockedNetwork=[];
    globalThis.fetch=(input)=>{const target=new URL(String(input&&typeof input==='object'&&'url' in input?input.url:input));
      if(target.pathname.includes('/rest/v1/rpc/'))return Promise.resolve(Response.json([]));
      globalThis.__branchBlockedNetwork.push(target.origin+target.pathname);return Promise.reject(new Error('Branch pagination smoke blocked network'))};return true})()`);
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
  child = undefined;
  renderer = undefined;
  main = undefined;
}

function seedDatabase(sessionId) {
  assert.equal(child, undefined, "The isolated app must be stopped before SQLite fixture creation");
  const path = resolve(profile, "mingshen.db");
  assert.ok(path.startsWith(resolve(temporary) + sep), "Fixture database escaped the owned temporary directory");
  const db = new DatabaseSync(path);
  try {
    const base = db.prepare("select * from sessions where id = ?").get(sessionId);
    assert.ok(base, "Real IPC-created session was not saved");
    assert.equal(base.workspace_path, workspace);
    assert.equal(db.prepare("select count(*) as count from sessions").get().count, 1);
    const columns = Object.keys(base);
    const quotedColumns = columns.map((column) => `"${column.replaceAll('"', '""')}"`);
    const insert = db.prepare(`insert into sessions (${quotedColumns.join(",")}) values (${columns.map(() => "?").join(",")})`);
    const update = db.prepare("update sessions set title=?,created_at=?,updated_at=?,last_opened_at=? where id=?");
    const setting = db.prepare(`insert into app_settings(key,value_json,updated_at) values(?,?,?)
      on conflict(key) do update set value_json=excluded.value_json,updated_at=excluded.updated_at`);
    db.exec("begin immediate");
    try {
      for (let index = 0; index < 240; index++) {
        const branch = index % 2 === 0 ? "main" : "feature";
        const id = index === 0 ? sessionId : `v138-branch-${String(index).padStart(3, "0")}`;
        const title = `V138 branch ${branch} ${String(index).padStart(3, "0")}`;
        const timestamp = new Date(Date.parse("2026-01-01T00:10:00.000Z") - index * 1000).toISOString();
        if (index === 0) update.run(title, timestamp, timestamp, timestamp, id);
        else {
          const row = { ...base, id, title, created_at: timestamp, updated_at: timestamp, last_opened_at: timestamp,
            parent_session_id: null, forked_from_message_id: null, archived: 0, pinned: 0 };
          insert.run(...columns.map((column) => row[column]));
        }
        const context = { workspacePath: workspace, branch, branchRoot: workspace, worktree: false,
          recordedAt: timestamp, resolved: true };
        setting.run(`session.project-context.${id}`, JSON.stringify(context), timestamp);
        expectedByBranch[branch].push(id);
      }
      db.exec("commit");
    } catch (error) {
      db.exec("rollback");
      throw error;
    }
    assert.equal(db.prepare("select count(*) as count from sessions").get().count, 240);
    assert.equal(db.prepare("pragma integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
  } finally {
    db.close();
  }
}

async function counts(mainCount, featureCount) {
  const expression = `(()=>{const count=branch=>{
    const group=document.querySelector('.session-group[data-testid="session-group"][data-branch="'+branch+'"][data-worktree="false"]');
    return group?.querySelector('code[title="此分支已加载的会话数"]')?.textContent.trim()};
    return count('main')===${quote(String(mainCount))}&&count('feature')===${quote(String(featureCount))}})()`;
  await until(expression);
  const snapshot = await renderer.evaluate(`(()=>{const groups=[...document.querySelectorAll('.session-group[data-testid="session-group"]')];
    return groups.map(group=>({branch:group.dataset.branch,worktree:group.dataset.worktree,workspace:group.dataset.workspaceKey,
      count:group.querySelector('code[title="此分支已加载的会话数"]')?.textContent.trim()??null}))})()`);
  assert.equal(snapshot.length, 2, "Exactly two recorded branch groups must be displayed");
  assert.equal(new Set(snapshot.map((group) => group.workspace)).size, 1, "Both branches must share the same workspace");
  assert.deepEqual(snapshot.map((group) => group.branch).sort(), ["feature", "main"]);
  observations.push({ kind: "loaded-counts", main: mainCount, feature: featureCount });
}

async function capture(name) {
  await renderer.send("Page.bringToFront");
  await renderer.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
  const screenshot = await renderer.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  const path = join(evidence, `${name}.png`);
  await writeFile(path, Buffer.from(screenshot.data, "base64"));
  screenshots.push(path);
}

async function collectVirtualRows(branch) {
  const selector = `${groupSelector(branch)} .session-virtual-scroll`;
  await until(`Boolean(document.querySelector(${quote(selector)}))`);
  await renderer.evaluate(`(()=>{const element=document.querySelector(${quote(selector)});element.scrollTop=0;element.dispatchEvent(new Event('scroll'));return true})()`);
  const seen = new Set();
  const indexesById = new Map();
  for (let step = 0; step < 200; step++) {
    await sleep(80);
    const state = await renderer.evaluate(`(()=>{const element=document.querySelector(${quote(selector)});
      const rows=[...element.querySelectorAll('[data-index]')].map(item=>({index:Number(item.dataset.index),id:item.querySelector('[data-session-id]')?.dataset.sessionId??null}));
      const top=element.scrollTop,bottom=element.scrollHeight-element.clientHeight;
      if(top<bottom){element.scrollTop=Math.min(bottom,top+Math.max(80,element.clientHeight/2));element.dispatchEvent(new Event('scroll'))}
      return {rows,top,bottom};})()`);
    assert.equal(new Set(state.rows.map((row) => row.id)).size, state.rows.length, `${branch}: duplicate rendered rows`);
    for (const row of state.rows) {
      assert.ok(expectedByBranch[branch].includes(row.id), `${branch}: unexpected or wrongly grouped row ${row.id}`);
      assert.ok(Number.isInteger(row.index) && row.index >= 0 && row.index < 120, `${branch}: invalid virtual row index`);
      const oldIndex = indexesById.get(row.id);
      assert.ok(oldIndex === undefined || oldIndex === row.index, `${branch}: the same session appears at different virtual positions`);
      indexesById.set(row.id, row.index);
      seen.add(row.id);
    }
    if (state.top >= state.bottom - 1) break;
    if (step === 199) throw new Error(`${branch}: virtual scroll did not reach the end`);
  }
  assert.deepEqual([...seen].sort(), [...expectedByBranch[branch]].sort(), `${branch}: missing or duplicated session across the full virtual list`);
  observations.push({ kind: "virtual-rows", branch, uniqueIds: seen.size });
}

async function saveResult(success, error) {
  await mkdir(evidence, { recursive: true });
  const path = join(evidence, success ? "result.json" : "failure.json");
  const content = JSON.stringify({ success, passes, screenshots, observations, exceptions,
    failure: error ? String(error.stack || error).replaceAll(secret, "[redacted]") : null,
    boundaries: ["Synthetic workspace, profile, credentials and SQLite data only; no real user data was read.",
      "Initial fixture session was created through production IPC; additional fixture sessions and their recorded branch contexts were inserted after the owned app exited.",
      "Pagination, context lookup, grouping, scrolling and click handlers use the running application; no renderer results are fabricated.",
      "The test does not cover malformed legacy paths, other operating systems, live models or every display configuration."] }, null, 2);
  assert.ok(!content.includes(secret), "Results must not contain the synthetic credential");
  await writeFile(path, content);
  return path;
}

try {
  await Promise.all([home, profile, workspace, evidence].map((path) => mkdir(path, { recursive: true })));
  await launch();
  const seedId = await renderer.evaluate(`(async()=>{
    for(const server of await window.mingshen.listMcpServers())if(server.enabled)await window.mingshen.setMcpServerEnabled(server.id,false);
    const provider=await window.mingshen.createProvider({name:'V138 branch fixture',baseUrl:'http://127.0.0.1:1/v1',
      protocol:'openai_chat_completions',authMode:'bearer',apiKey:${quote(secret)},keyLabel:'Fixture',neverReveal:true});
    const view=await window.mingshen.createModel({providerId:provider.id,modelId:'v138-branch-fixture',displayName:'V138 branch fixture',
      contextWindow:128000,maxOutputTokens:1024,inputModalities:['text'],outputModalities:['text'],toolCalls:false,
      parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    const model=view.models.find(item=>item.modelId==='v138-branch-fixture');
    if(!model)throw new Error('Fixture model not created');
    const session=await window.mingshen.createSession({title:'V138 branch seed',workspacePath:${quote(workspace)},
      providerId:provider.id,modelId:model.id,reasoningLevel:null,permissionMode:'request_approval',executionMode:'host',agentMode:'code'});
    await window.mingshen.setProjectMemoryEnabled(session.id,false);
    await window.mingshen.saveUiPreferences({...await window.mingshen.getUiPreferences(),interfaceStyle:'simple',defaultLayout:'chat'});
    localStorage.setItem('mingshen.locale','zh-CN');localStorage.setItem('session-sidebar-view-mode','project');
    return session.id;
  })()`);
  assert.deepEqual(await main.evaluate("globalThis.__branchBlockedNetwork"), []);
  await stop();
  seedDatabase(seedId);
  record("A real IPC-created session was used to seed 240 isolated sessions in one workspace; each has a persisted main or feature branch context.");

  await launch();
  const allIds = [...expectedByBranch.main, ...expectedByBranch.feature];
  const contexts = await renderer.evaluate(`window.mingshen.getProjectContexts(${quote(allIds)})`);
  for (const branch of ["main", "feature"]) for (const id of expectedByBranch[branch]) {
    assert.equal(contexts.contexts[id]?.branch, branch);
    assert.equal(contexts.contexts[id]?.workspacePath, workspace);
    assert.equal(contexts.contexts[id]?.worktree, false);
  }
  const pages = await renderer.evaluate(`(async()=>{const pages=[];let cursor=null;do{
    const page=await window.mingshen.listSessionPage({workspacePath:${quote(workspace)},limit:100,...(cursor?{cursor}:{})});
    pages.push({ids:page.sessions.map(session=>session.id),total:page.total,cursor:page.nextCursor});cursor=page.nextCursor;
  }while(cursor);return pages})()`);
  assert.deepEqual(pages.map((page) => page.ids.length), [100, 100, 40]);
  assert.ok(pages.every((page) => page.total === 240));
  assert.deepEqual(pages.flatMap((page) => page.ids).sort(), allIds.sort());
  assert.equal(new Set(pages.flatMap((page) => page.ids)).size, 240);
  record("Real context and paged-session IPC independently return all 240 unique fixture sessions in three pages.");

  await main.evaluate(`(()=>{
    const req=process.getBuiltinModule('module').createRequire(${quote(resolve("apps/desktop/out/main/index.js"))});
    const handlers=req('electron').ipcMain._invokeHandlers;
    const original=handlers?.get('session:page');
    if(typeof original!=='function')throw new Error('Real session page handler not found');
    globalThis.__branchPageRequests=[];
    handlers.set('session:page',function(...args){
      const input=args[1];
      return Promise.resolve(original.apply(this,args)).then(page=>{
        if(input?.workspacePath===${quote(workspace)}&&input.limit===100&&!input.query)
          globalThis.__branchPageRequests.push({cursor:input.cursor??null,nextCursor:page.nextCursor,ids:page.sessions.map(item=>item.id),total:page.total});
        return page;
      });
    });
    return true;
  })()`);
  const pageRequests = async (minimum) => {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const requests = await main.evaluate("globalThis.__branchPageRequests");
      if (requests.length >= minimum) return requests;
      await sleep(80);
    }
    throw new Error(`Timed out waiting for ${minimum} real workspace page requests`);
  };
  await click('button[data-view-mode="branch"]');
  await counts(50, 50);
  await openGroup("main");
  await openGroup("feature");
  await capture("01-initial-branches");
  await clickGroupText("main", "展开已加载会话（还有 47 个）");
  const firstRequest = (await pageRequests(1))[0];
  assert.equal(firstRequest.cursor, null);
  assert.equal(firstRequest.ids.length, 100);
  assert.ok(firstRequest.nextCursor);
  await until(`Boolean([...document.querySelectorAll(${quote(`${groupSelector("main")} button.session-group__show-all`)})].find(element=>element.textContent.trim()==='加载此工作文件夹的更多会话'&&!element.disabled))`);
  await counts(50, 50);
  await clickGroupText("feature", "加载此工作文件夹的更多会话");
  const secondRequest = (await pageRequests(2))[1];
  assert.equal(secondRequest.cursor, firstRequest.nextCursor);
  assert.equal(secondRequest.ids.length, 100);
  assert.ok(secondRequest.nextCursor);
  await counts(100, 100);
  await capture("02-second-workspace-page");
  await clickGroupText("main", "加载此工作文件夹的更多会话");
  const thirdRequest = (await pageRequests(3))[2];
  assert.equal(thirdRequest.cursor, secondRequest.nextCursor);
  assert.equal(thirdRequest.ids.length, 40);
  assert.equal(thirdRequest.nextCursor, null);
  const observedIds = [firstRequest, secondRequest, thirdRequest].flatMap((request) => request.ids);
  assert.equal(new Set(observedIds).size, 240);
  assert.deepEqual([...observedIds].sort(), [...allIds].sort());
  await counts(120, 120);
  for (const branch of ["main", "feature"]) {
    const selector = `${groupSelector(branch)} button.session-group__show-all`;
    assert.equal(await renderer.evaluate(`[...document.querySelectorAll(${quote(selector)})].some(element=>element.textContent.trim()==='加载此工作文件夹的更多会话')`), false);
  }
  record("After the initial overlapping page, loading from feature and then main advances the same workspace cursor to 200 and 240; both branch headers show loaded counts.");

  await clickGroupText("feature", "展开已加载会话（还有 117 个）");
  for (const branch of ["main", "feature"]) {
    await clickGroupText(branch, "显示更多（还有 20 个）");
    await collectVirtualRows(branch);
  }
  await capture("03-virtualized-branches");
  record("Both branch lists display every correct session exactly once when traversed, including virtualized rows beyond the first 100.");

  assert.deepEqual(exceptions, []);
  assert.deepEqual(await main.evaluate("globalThis.__branchBlockedNetwork"), []);
  await stop();
  const db = new DatabaseSync(join(profile, "mingshen.db"), { readOnly: true });
  try {
    assert.equal(db.prepare("pragma integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
    assert.equal(db.prepare("select count(*) as count from sessions").get().count, 240);
  } finally { db.close(); }
  record("The owned Electron process exits and the isolated database retains all 240 sessions with valid integrity and foreign keys.");
  console.log(`Evidence: ${await saveResult(true)}`);
} catch (error) {
  console.error(`Evidence: ${await saveResult(false, error).catch(() => "unable to write failure evidence")}`);
  console.error(error);
  process.exitCode = 1;
} finally {
  await stop();
  const normalized = resolve(temporary);
  assert.ok(normalized.startsWith(resolve(tmpdir()) + sep) && basename(normalized).startsWith("mingshen-v138-branches-"), "Unsafe temporary cleanup path");
  await rm(normalized, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}
