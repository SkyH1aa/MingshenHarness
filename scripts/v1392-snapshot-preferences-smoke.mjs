import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { sleep, waitFor } from "./desktop-smoke-fixture.mjs";
import { createV1392DesktopFixture } from "./v1392-desktop-fixture.mjs";

const q = JSON.stringify;
const marker = "V1392_SNAPSHOT_PREFERENCES";
const fileName = "snapshot-probe.txt";
const sourceFiles = new Map([
  [fileName, Buffer.from("Synthetic snapshot contents before the actual tool write.\n")],
  ["unchanged.bin", Buffer.from([0, 1, 2, 31, 127, 128, 254, 255])],
  ["nested/brief.md", Buffer.from("# Isolated snapshot fixture\n\nOnly synthetic files belong here.\n")],
]);
const updatedText = (scenario) => `${marker}_${scenario}_ACTUAL_WRITE\n`;
const samePath = (left, right) => resolve(left).toLowerCase() === resolve(right).toLowerCase();
const manifestPath = (path) => path.replaceAll("\\", "/");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const input = 'document.querySelector(\'.app-body:not([hidden]) [data-testid="chat-composer-input"]\')';
const automatic = 'document.querySelector(\'.snapshot-settings input[type="checkbox"]\')';
const receipts = [];
let fixture;
let closed = false;
let sessions;
let providerId;
let workspaces;
let rootEvidence;

assert.equal(process.env.MSH_1392_DESKTOP_RESUME_RECEIPT, undefined,
  "This fixture must start with a new isolated synthetic profile, not a pre-existing receipt");

async function respond({ body, finish, receipt }) {
  const userText = (body.input ?? []).filter((item) => item.role === "user")
    .map((item) => q(item.content)).join("\n");
  const scenario = ["AUTO_ON", "AUTO_OFF"].find((value) => userText.includes(`${marker}_${value}`));
  if (!scenario) {
    receipt.scenario = "auxiliary";
    finish("Isolated snapshot preference fixture.");
    return;
  }
  receipt.scenario = scenario;
  const calls = (body.input ?? []).filter((item) => item.type === "function_call");
  const call = (name, args) => ({ type: "function_call", call_id: `snapshot-${receipt.index}-${name}`,
    name, arguments: q(args) });
  if (!calls.some((item) => item.name === "read_file"))
    finish("Reading the synthetic file before its mutation.", [call("read_file", { path: fileName })]);
  else if (!calls.some((item) => item.name === "write_file"))
    finish("Applying the bounded synthetic mutation.", [call("write_file", { path: fileName, content: updatedText(scenario) })]);
  else finish(`${marker}_${scenario}_COMPLETED`);
}

async function launch() {
  fixture = await createV1392DesktopFixture({ respond });
  closed = false;
  rootEvidence ??= fixture.evidence;
  return fixture.open();
}

async function closeCurrent(error) {
  if (!fixture || closed) return;
  closed = true;
  const result = await fixture.close(error);
  receipts.push({ success: result.success, evidence: result.evidence, profile: result.profile,
    workspace: result.workspace, outcome: result.outcome, marker: result.marker, htmlSha256: result.htmlSha256 });
  if (!error) assert.equal(result.success, true, "Owned snapshot fixture must close naturally without cleanup or renderer errors");
  return result;
}

async function openSnapshots() {
  await fixture.click("[...document.querySelectorAll('.app-topbar button,.orbit-tool-rail button')].find(e=>/^(打开设置|Open settings)$/.test(e.getAttribute('aria-label')||''))");
  await waitFor(fixture.renderer, "Boolean(document.querySelector('.settings-workspace'))");
  await fixture.click("[...document.querySelectorAll('.settings-nav button')].find(e=>/^(快照与轨迹|运行轨迹|Snapshots and traces|Run history)$/.test(e.textContent.trim()))");
  await waitFor(fixture.renderer, `Boolean(${automatic})&&!${automatic}.disabled`);
}

async function closeSettings() {
  await fixture.click("[...document.querySelectorAll('.settings-content__header button')].find(e=>/^(关闭设置|Close settings)$/.test(e.getAttribute('aria-label')||''))");
  await waitFor(fixture.renderer, "!document.querySelector('.settings-workspace')");
}

async function selectSnapshotWorkspace(workspacePath) {
  const select = "document.querySelector('.snapshot-settings .runtime-history-session select')";
  await waitFor(fixture.renderer, `Boolean(${select})&&!${select}.disabled`);
  const index = await fixture.renderer.evaluate(`[...${select}.options].findIndex(option=>option.value===${q(workspacePath)})`);
  assert.ok(index >= 0, "The synthetic workspace must appear in the actual snapshot selector");
  if (!await fixture.renderer.evaluate(`${select}.value===${q(workspacePath)}`)) {
    await fixture.click(select);
    await fixture.key("Home", "Home", 36);
    for (let option = 0; option < index; option += 1) await fixture.key("ArrowDown", "ArrowDown", 40);
    await fixture.key("Enter", "Enter", 13);
  }
  await waitFor(fixture.renderer, `${select}.value===${q(workspacePath)}`);
}

async function assertPreference(expected, label) {
  await waitFor(fixture.renderer, `Boolean(${automatic})&&!${automatic}.disabled&&${automatic}.checked===${expected}`);
  const saved = await fixture.renderer.evaluate("window.mingshen.getSnapshotPreferences()");
  assert.deepEqual(saved, { autoCreate: expected }, `${label}: persisted preference does not match the real settings control`);
  fixture.checks.push({ name: "snapshot-preference-settings-readback", label, saved });
}

async function selectSession(id) {
  const row = `[data-session-id="${id}"] .session-row`;
  if (!await fixture.renderer.evaluate("Boolean(document.querySelector('.app-body:not([hidden]) .chat-view'))")) {
    await fixture.click("document.querySelector('[data-surface-action=conversation]')");
    await waitFor(fixture.renderer, "Boolean(document.querySelector('.app-body:not([hidden]) .chat-view'))");
  }
  if (!await fixture.renderer.evaluate("Boolean(document.querySelector('.app-body:not([hidden]) .sidebar-host:not([hidden])'))"))
    await fixture.click("[...document.querySelectorAll('.app-topbar button,.orbit-workspace-header button')].find(e=>/^(展开会话栏|Expand session sidebar)$/.test(e.getAttribute('aria-label')||''))");
  for (let attempt = 0; attempt < 8 && !await fixture.renderer.evaluate(`Boolean(document.querySelector(${q(row)}))`); attempt += 1) {
    const hiddenGroup = "document.querySelector('.session-group__header[aria-expanded=false]')";
    const showAll = "document.querySelector('.session-group__show-all[aria-expanded=false]')";
    if (await fixture.renderer.evaluate(`Boolean(${hiddenGroup})`)) await fixture.click(hiddenGroup);
    else if (await fixture.renderer.evaluate(`Boolean(${showAll})`)) await fixture.click(showAll);
    else break;
  }
  await waitFor(fixture.renderer, `Boolean(document.querySelector(${q(row)}))`);
  await fixture.click(`document.querySelector(${q(row)})`);
  await waitFor(fixture.renderer, `Boolean(document.querySelector(${q(`${row}.session-row--selected`)}))&&Boolean(${input})`);
  if (await fixture.renderer.evaluate("Boolean(document.querySelector('.app-body[data-sidebar-drawer=true] .sidebar-host:not([hidden])'))"))
    await fixture.click("[...document.querySelectorAll('.app-topbar button,.orbit-workspace-header button')].find(e=>/^(收起会话栏|Collapse session sidebar)$/.test(e.getAttribute('aria-label')||''))");
  await waitFor(fixture.renderer, `Boolean(${input}?.getClientRects().length)&&!document.querySelector('.workbench-drawer-scrim')`);
}

async function snapshotList(workspacePath) {
  return fixture.renderer.evaluate(`window.mingshen.listWorkspaceSnapshots(${q(workspacePath)})`);
}

async function diskSnapshot(snapshot, expectedFiles, label) {
  assert.match(snapshot.id, /^[a-f0-9-]{36}$/i);
  const profileRoot = await realpath(fixture.profile);
  const snapshotRoot = await realpath(join(fixture.profile, "snapshots"));
  assert.ok(snapshotRoot.toLowerCase().startsWith(`${profileRoot}${sep}`.toLowerCase()));
  const root = await realpath(join(snapshotRoot, snapshot.id));
  assert.ok(root.toLowerCase().startsWith(`${snapshotRoot}${sep}`.toLowerCase()));
  const manifest = JSON.parse(await readFile(join(root, "manifest.json"), "utf8"));
  assert.equal(manifest.id, snapshot.id);
  assert.equal(manifest.sessionId, snapshot.sessionId);
  assert.equal(manifest.runId, snapshot.runId);
  assert.ok(samePath(manifest.workspacePath, snapshot.workspacePath));
  assert.equal(manifest.kind ?? "full", snapshot.kind);
  assert.equal(manifest.fileCount, manifest.files.length);
  assert.equal(manifest.fileCount, snapshot.fileCount);
  assert.deepEqual(manifest.files.map(manifestPath).sort(), [...expectedFiles.keys()].map(manifestPath).sort());
  let bytes = 0;
  const files = [];
  for (const path of manifest.files) {
    assert.equal(typeof path, "string");
    assert.ok(path && !isAbsolute(path));
    const target = resolve(root, "files", path);
    const local = relative(resolve(root, "files"), target);
    assert.ok(local && !local.startsWith("..") && !isAbsolute(local));
    const actual = await readFile(target);
    assert.deepEqual(actual, expectedFiles.get(manifestPath(path)), `${label}: copied bytes differ for ${path}`);
    assert.equal((await stat(target)).isFile(), true);
    bytes += actual.length;
    files.push({ path, bytes: actual.length, sha256: hash(actual) });
  }
  assert.equal(manifest.totalBytes, bytes);
  await assert.rejects(access(join(root, "incomplete.json")), { code: "ENOENT" });
  fixture.checks.push({ name: "snapshot-real-disk-manifest-and-copies", label, id: snapshot.id,
    runId: snapshot.runId, kind: snapshot.kind, fileCount: manifest.fileCount, totalBytes: bytes, files });
}

async function mutate(session, scenario) {
  await selectSession(session.id);
  const previous = await fixture.renderer.evaluate(`window.mingshen.getSessionRunState(${q(session.id)})`);
  const previousSeq = await fixture.renderer.evaluate(`window.mingshen.getSessionMessages(${q(session.id)}).then(messages=>messages.reduce((max,m)=>Math.max(max,m.seq),0))`);
  await fixture.fill(input, `${marker}_${scenario}: read ${fileName}, replace it with the synthetic fixture text, then finish.`);
  await fixture.click('document.querySelector(\'.app-body:not([hidden]) [data-testid="chat-composer-send"]\')');
  await waitFor(fixture.renderer, `window.mingshen.getSessionRunState(${q(session.id)}).then(s=>Boolean(s?.runId)&&s.runId!==${q(previous?.runId ?? null)})`);
  const run = await fixture.renderer.evaluate(`window.mingshen.getSessionRunState(${q(session.id)})`);
  await waitFor(fixture.renderer, `window.mingshen.getSessionRunState(${q(session.id)}).then(s=>s?.runId===${q(run.runId)}&&s.status==='completed'&&Boolean(s.completedAt))`, 60_000);
  await waitFor(fixture.renderer, `window.mingshen.getSessionMessages(${q(session.id)}).then(messages=>messages.some(m=>m.seq>${previousSeq}&&m.role==='assistant'&&JSON.stringify(m).includes(${q(`${marker}_${scenario}_COMPLETED`)})))`, 60_000);
  assert.equal(await readFile(join(session.workspacePath, fileName), "utf8"), updatedText(scenario));
  const detail = await fixture.renderer.evaluate(`window.mingshen.getSchedulerTaskDetail(${q(run.runId)})`);
  assert.equal(detail.task.runId, run.runId);
  assert.ok(detail.events.some((event) => event.toolName === "write_file" && event.status === "success"),
    `${scenario}: an actual successful write_file event is required`);
  fixture.checks.push({ name: "snapshot-normal-send-actual-mutation", scenario, sessionId: session.id,
    runId: run.runId, eventCount: detail.events.length, fileSha256: hash(Buffer.from(updatedText(scenario))) });
  return run;
}

async function manualSnapshot(method) {
  const before = await snapshotList(workspaces.off);
  const ids = new Set(before.map((snapshot) => snapshot.id));
  const requestCount = fixture.requests.length;
  await fixture.fill(input, "/snapshot");
  const option = "[...document.querySelectorAll('#composer-slash-menu [role=option]')].find(e=>e.querySelector('strong')?.textContent.trim()==='/snapshot')";
  await waitFor(fixture.renderer, `Boolean(${option})&&!(${option}).disabled`);
  if (method === "menu-click") await fixture.click(option);
  else {
    assert.equal(method, "keyboard-enter");
    await fixture.key("Enter", "Enter", 13);
  }
  await waitFor(fixture.renderer, `[...document.querySelectorAll('.app-body:not([hidden]) .chat-view [role=status]')].some(element=>element.getClientRects().length&&/已创建完整文件快照|Created a full snapshot/.test(element.textContent))`, 60_000);
  await waitFor(fixture.renderer, `${input}?.value===''&&!document.querySelector('#composer-slash-menu')`);
  const after = await snapshotList(workspaces.off);
  const added = after.filter((snapshot) => !ids.has(snapshot.id));
  assert.equal(added.length, 1, `${method}: exactly one actual manual snapshot must be created`);
  const snapshot = added[0];
  assert.equal(snapshot.kind, "full");
  assert.equal(snapshot.sessionId, sessions.off.id);
  assert.match(snapshot.runId, /^manual:[a-f0-9-]{36}$/i);
  const expected = new Map(sourceFiles);
  expected.set(fileName, Buffer.from(updatedText("AUTO_OFF")));
  await diskSnapshot(snapshot, expected, method);
  await sleep(250);
  assert.equal(fixture.requests.length, requestCount, `${method}: /snapshot must not send a model request`);
  assert.deepEqual(await fixture.renderer.evaluate("window.mingshen.getSnapshotPreferences()"), { autoCreate: false });
  fixture.checks.push({ name: "snapshot-real-slash-command", method, snapshotId: snapshot.id,
    modelRequestsBefore: requestCount, modelRequestsAfter: fixture.requests.length });
  await fixture.capture(`snapshot-${method}-success`);
}

try {
  const { localOrigin, secret } = await launch();
  fixture.setStage("seed-new-synthetic-workspaces");
  workspaces = { on: join(fixture.workspace, "automatic-on"), off: join(fixture.workspace, "automatic-off") };
  for (const path of Object.values(workspaces)) {
    for (const [name, bytes] of sourceFiles) {
      const target = join(path, name);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
  }
  const setup = await fixture.renderer.evaluate(`(async()=>{
    const provider=await window.mingshen.createProvider({name:'1.4.02 snapshot local acceptance',baseUrl:${q(`${localOrigin}/v1`)},protocol:'openai_responses',authMode:'bearer',apiKey:${q(secret)},keyLabel:'Synthetic snapshot fixture',neverReveal:true});
    const catalog=await window.mingshen.createModel({providerId:provider.id,modelId:'v1392-desktop-fixture',displayName:'1.4.02 snapshot fixture',contextWindow:128000,maxOutputTokens:2048,inputModalities:['text'],toolCalls:true,parallelToolCalls:true,reasoningLevels:['low','medium','high'],anthropicNoneBehavior:'disabled'});
    const base={providerId:provider.id,modelId:catalog.models[0].id,permissionMode:'full_access',executionMode:'host',agentMode:'code',reasoningLevel:'low'};
    await window.mingshen.setModelRetrySettings({maxRetries:0});
    for(const server of await window.mingshen.listMcpServers())if(server.enabled)await window.mingshen.setMcpServerEnabled(server.id,false);
    const sessions={};for(const [name,path]of Object.entries(${q(workspaces)})){await window.mingshen.setProjectTrust(path,true);sessions[name]=await window.mingshen.createSession({...base,workspacePath:path,title:'1.4.02 snapshot '+name});await window.mingshen.setProjectMemoryEnabled(sessions[name].id,false)};
    return{providerId:provider.id,sessions};})()`);
  sessions = setup.sessions; providerId = setup.providerId;
  await fixture.reload("simple");
  await fixture.resize("snapshot-preferences-wide", 1440, 900);
  fixture.setStage("default-auto-on-real-mutation-control");
  await openSnapshots();
  const scoped = "document.querySelector('[data-testid=snapshot-managed-files]')";
  await waitFor(fixture.renderer, 'Boolean(' + scoped + '?.checked)&&!' + scoped + '.disabled');
  assert.deepEqual(await fixture.renderer.evaluate("window.mingshen.getSnapshotPreferences()"), { autoCreate: true, managedFilesOnly: true });
  await fixture.click(scoped);
  await waitFor(fixture.renderer, '!' + scoped + '.checked&&!' + scoped + '.disabled');
  await assertPreference(true, "explicit-full-before-first-edit");
  await closeSettings();
  assert.equal((await snapshotList(workspaces.on)).length, 0);
  const enabledRun = await mutate(sessions.on, "AUTO_ON");
  const enabled = (await snapshotList(workspaces.on)).filter((snapshot) => snapshot.runId === enabledRun.runId);
  const full = enabled.filter((snapshot) => snapshot.kind === "full");
  assert.equal(full.length, 1, "Explicit full first actual mutation must produce its automatic full snapshot");
  await diskSnapshot(full[0], sourceFiles, "explicit-pre-mutation-full");

  fixture.setStage("disable-through-real-settings-and-reload");
  await openSnapshots();
  await assertPreference(true, "before-ui-disable");
  await fixture.click(automatic);
  await assertPreference(false, "after-ui-disable");
  await fixture.capture("snapshot-auto-disabled-settings");
  await closeSettings();
  await fixture.reload("simple");
  await openSnapshots();
  await assertPreference(false, "after-renderer-reload");
  await closeSettings();
  const firstResult = await closeCurrent();

  process.env.MSH_1392_DESKTOP_RESUME_RECEIPT = join(firstResult.evidence, "result.json");
  const restarted = await launch();
  assert.ok(samePath(fixture.profile, firstResult.profile), "Natural restart must reuse only this fixture's own synthetic profile");
  fixture.setStage("natural-restart-persistence-readback");
  await fixture.renderer.evaluate(`(async()=>{const provider=(await window.mingshen.bootstrap()).providers.find(p=>p.id===${q(providerId)});if(!provider)throw new Error('Owned synthetic provider missing after restart');
    await window.mingshen.updateProvider({providerId:provider.id,name:provider.name,baseUrl:${q(`${restarted.localOrigin}/v1`)},protocol:'openai_responses',authMode:'bearer'});
    await window.mingshen.updateProviderKey({providerId:provider.id,keyId:provider.activeKeyId,label:'Synthetic snapshot fixture',apiKey:${q(restarted.secret)},neverReveal:true});return true;})()`);
  await openSnapshots();
  await assertPreference(false, "after-natural-process-restart");
  await closeSettings();

  fixture.setStage("disabled-auto-real-mutation-with-file-checkpoint");
  assert.equal((await snapshotList(workspaces.off)).length, 0, "Disabled control workspace must have no earlier manual or automatic snapshots");
  const disabledRun = await mutate(sessions.off, "AUTO_OFF");
  const disabled = await snapshotList(workspaces.off);
  assert.equal(disabled.filter((snapshot) => snapshot.kind === "full").length, 0,
    "Disabled automatic snapshots must not copy a full workspace during ordinary mutating sends");
  const partial = disabled.filter((snapshot) => snapshot.kind === "partial" && snapshot.runId === disabledRun.runId);
  assert.equal(partial.length, 1, "Managed file safety checkpoints must remain enabled");
  await diskSnapshot(partial[0], new Map([[fileName, sourceFiles.get(fileName)]]), "disabled-auto-keeps-file-checkpoint");

  fixture.setStage("manual-snapshot-real-slash-menu-and-enter");
  await manualSnapshot("menu-click");
  await manualSnapshot("keyboard-enter");
  await openSnapshots();
  await assertPreference(false, "manual-commands-do-not-enable-auto");
  await selectSnapshotWorkspace(workspaces.off);
  await waitFor(fixture.renderer, `([...document.querySelectorAll('.snapshot-settings .runtime-history-row')].filter(row=>row.innerText.includes('manual:')&&/完整快照|Full snapshot/.test(row.innerText))).length===2`);
  const settings = await fixture.renderer.evaluate(`(()=>{const root=document.querySelector('.snapshot-settings');return{
    workspace:root.querySelector('select').value,rows:[...root.querySelectorAll('.runtime-history-row')].map(e=>e.innerText)}})()`);
  assert.ok(samePath(settings.workspace, workspaces.off), "Settings must show the explicitly selected synthetic workspace");
  assert.equal(settings.rows.filter((text) => text.includes("manual:") && /完整快照|Full snapshot/.test(text)).length, 2);
  fixture.checks.push({ name: "snapshot-settings-real-manual-records", workspace: settings.workspace, rows: settings.rows });
  await fixture.capture("snapshot-manual-records-settings");
  await closeSettings();
  await closeCurrent();
  await writeFile(join(rootEvidence, "snapshot-preferences-summary.json"), `${q({ success: true, receipts,
    boundary: "Fresh synthetic profile and two synthetic workspaces only. UI checkbox, renderer reload, natural process restart, real ordinary tool mutations, slash menu click and Enter, IPC readback, settings rows and snapshot disk bytes are asserted. No user data, paid provider, build, installer, physical mouse or shared fixture modification." }, null, 2)}\n`);
} catch (error) {
  process.exitCode = 1;
  console.error(String(error.stack ?? error));
  await closeCurrent(error);
  if (rootEvidence) await writeFile(join(rootEvidence, "snapshot-preferences-summary.json"), `${q({ success: false, receipts, failure: String(error.stack ?? error) }, null, 2)}\n`);
} finally {
  delete process.env.MSH_1392_DESKTOP_RESUME_RECEIPT;
}
