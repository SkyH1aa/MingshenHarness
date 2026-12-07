import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sleep, waitFor } from "./desktop-smoke-fixture.mjs";
import { createV1392DesktopFixture } from "./v1392-desktop-fixture.mjs";

const q = JSON.stringify;
const stage = process.env.MSH_1392_FOLLOWUP_STAGE ?? "all";
assert.ok(["all", "concurrency", "visuals", "catalog"].includes(stage));
assert.equal(process.env.MSH_1392_FOLLOWUP_FREEZE, "followup-20261204",
  "A new parent-authorized follow-up freeze is required");
assert.notEqual(process.env.MSH_1392_BUILD_ID, "88bd14a3-66ab-4d75-98b3-1fd9a3ec23e0",
  "The prior accepted build must not be used to certify follow-up changes");
assert.equal(process.env.MSH_1392_DESKTOP_RESUME_RECEIPT, undefined,
  "Follow-up acceptance requires a fresh owned synthetic profile");

const modes = ["code", "work", "chat"];
const token = randomUUID().replaceAll("-", "");
const prompts = Object.fromEntries(modes.map(mode => [mode, `LOCAL_FIXTURE_${token}_${mode.toUpperCase()}`]));
const replies = Object.fromEntries(modes.map(mode => [mode, `LOCAL_REPLY_${token}_${mode.toUpperCase()}`]));
const expectedSolidEffects = ["fold", "split", "blur", "text-type", "shuffle", "decrypted"];
const held = new Map();
const released = new Set();
const aborted = new Set();
const element = id => `document.querySelector('[data-testid="${id}"]')` ;
const hash = value => createHash("sha256").update(value).digest("hex");
let sessions;
let librarySeeded = false;

const fixture = await createV1392DesktopFixture({ respond: async ({ body, response, finish, receipt }) => {
  const serialized = q(body.input ?? []);
  const matches = modes.filter(mode => serialized.includes(prompts[mode]));
  if (!matches.length) { finish("Synthetic helper response."); receipt.scenario = "fixture-auxiliary"; return; }
  assert.equal(matches.length, 1, "A request contains prompt markers from different sessions");
  const mode = matches[0];
  receipt.scenario = `parallel-${mode}`;
  const calls = (body.input ?? []).filter(item => item.type === "function_call");
  const call = (name, args) => ({ type: "function_call", call_id: `${receipt.index}-${name}`, name, arguments: q(args) });
  const todos = status => [
    { id: "fixture-step-one", content: "Inspect synthetic input", status, priority: "high" },
    { id: "fixture-step-two", content: "Validate synthetic result", status, priority: "medium", dependsOn: ["fixture-step-one"] },
  ];
  if (mode === "code" && !calls.some(item => item.name === "update_todos")) {
    finish("Preparing the synthetic task.", [call("update_todos", { todos: todos("pending") })]); return;
  }
  if (mode === "code" && !calls.some(item => item.name === "begin_plan_step")) {
    finish("Starting the synthetic step.", [call("begin_plan_step", { step_id: "fixture-step-one" })]); return;
  }
  if (released.has(mode)) { finish(`${replies[mode]} FINAL`); return; }
  assert.ok(!held.has(mode), "Each synthetic session must own only one held request");
  if (!response.headersSent) response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
  const delta = text => {
    if (!response.destroyed && !response.writableEnded)
      response.write(`data: ${q({ type: "response.output_text.delta", delta: text })}\n\n`);
  };
  delta(`${replies[mode]} START\n`);
  let complete;
  const pending = new Promise(done => { complete = done; });
  const current = { mode, receipt, pump: index => delta(`${replies[mode]} STEP_${index}\n`), release: () => {
    if (released.has(mode)) return;
    released.add(mode); complete();
  } };
  held.set(mode, current);
  response.once("close", () => { if (!released.has(mode)) { aborted.add(mode); complete(); } });
  await pending;
  if (response.destroyed || response.writableEnded) return;
  if (mode === "code") finish("Synthetic checks finished.", [call("update_todos", { todos: todos("completed") })]);
  else finish(`${replies[mode]} FINAL`);
} });

async function visibleChat() {
  await waitFor(fixture.renderer, "Boolean(document.querySelector('.app-body:not([hidden]) .chat-view'))");
}

async function openSettings() {
  await fixture.click("[...document.querySelectorAll('.app-topbar button,.orbit-tool-rail button')].find(e=>/^(打开设置|Open settings)$/.test(e.getAttribute('aria-label')||''))");
  await waitFor(fixture.renderer, "Boolean(document.querySelector('.settings-workspace'))");
  const appearance = "[...document.querySelectorAll('.settings-navigation button,.settings-nav button,.settings-workspace nav button')].find(e=>/外观与语言|Appearance/.test(e.textContent))";
  if (await fixture.renderer.evaluate(`Boolean(${appearance})`)) await fixture.click(appearance);
  await waitFor(fixture.renderer, "Boolean(document.querySelector('input[name=\"interface-style\"]'))");
}

async function closeSettings() {
  await fixture.click("[...document.querySelectorAll('.settings-content__header button')].find(e=>/^(关闭设置|Close settings)$/.test(e.getAttribute('aria-label')||''))");
  await waitFor(fixture.renderer, "!document.querySelector('.settings-workspace')");
}

async function style(value) {
  if (await fixture.renderer.evaluate("document.documentElement.dataset.interfaceStyle") === value) return;
  await openSettings();
  await fixture.click(`document.querySelector('input[name="interface-style"][value="${value}"]')`);
  await waitFor(fixture.renderer, `window.mingshen.getUiPreferences().then(p=>p.interfaceStyle===${q(value)})`);
  const previous = await fixture.renderer.evaluate("globalThis.__v1392DesktopNonce");
  await fixture.click("document.querySelector('.interface-style-apply')");
  await waitFor(fixture.renderer, `globalThis.__v1392DesktopNonce!==${q(previous)}&&document.documentElement.dataset.interfaceStyle===${q(value)}&&!document.querySelector('.app-loading')`);
  await fixture.bind();
  await waitFor(fixture.renderer, "!document.querySelector('.settings-workspace')");
}

async function theme(value) {
  if (await fixture.renderer.evaluate("document.documentElement.dataset.theme") !== value)
    await fixture.click("[...document.querySelectorAll('.app-topbar button')].find(e=>/切换到日间主题|切换到夜间主题|Switch to (light|dark) theme/.test(e.getAttribute('aria-label')||''))");
  await waitFor(fixture.renderer, `document.documentElement.dataset.theme===${q(value)}&&!document.documentElement.dataset.v9Transition`);
}

async function surface(value) {
  await fixture.click(`document.querySelector('[data-surface-action="${value}"]')`);
  if (value === "conversation") await visibleChat();
  else await waitFor(fixture.renderer, `Boolean(document.querySelector('[data-app-surface="${value}"]:not([hidden]) ${value === "image-studio" ? ".image-studio:not(.image-studio--loading)" : "main"}'))`);
}

async function selectSession(mode, id) {
  if (!await fixture.renderer.evaluate("Boolean(document.querySelector('.app-body:not([hidden]) .chat-view'))")) await surface("conversation");
  const switcher = element(`agent-mode-${mode}`);
  const before = await fixture.renderer.evaluate(`({disabled:${switcher}?.disabled,selected:${switcher}?.getAttribute('aria-pressed')})`);
  assert.ok(before.selected === "true" || before.disabled === false, `Cannot switch to ${mode} while another session runs`);
  if (before.selected !== "true") await fixture.click(switcher);
  await waitFor(fixture.renderer, `${switcher}?.getAttribute('aria-pressed')==='true'`);
  const toggle = "[...document.querySelectorAll('.app-topbar button,.orbit-workspace-header button')].find(e=>/^(展开会话栏|展开对话栏|Expand session sidebar|Expand chat sidebar)$/.test(e.getAttribute('aria-label')||''))";
  if (await fixture.renderer.evaluate(`Boolean(${toggle})`)) await fixture.click(toggle);
  const selector = mode === "chat" ? `[data-session-id="${id}"] .chat-session-row__main` : `[data-session-id="${id}"] .session-row`;
  if (!await fixture.renderer.evaluate(`Boolean(document.querySelector(${q(selector)}))`)) {
    for (const candidate of [".session-group__header[aria-expanded=false]", ".session-group__show-all[aria-expanded=false]", ".chat-sidebar-group__header[aria-expanded=false]"]) {
      const count = await fixture.renderer.evaluate(`document.querySelectorAll(${q(candidate)}).length`);
      for (let i = 0; i < count; i++) await fixture.click(`document.querySelector(${q(candidate)})`);
    }
  }
  await waitFor(fixture.renderer, `Boolean(document.querySelector(${q(selector)}))`);
  await fixture.click(`document.querySelector(${q(selector)})`);
  const selected = mode === "chat" ? `[data-session-id="${id}"].chat-session-row--selected` : `[data-session-id="${id}"] .session-row--selected`;
  await waitFor(fixture.renderer, `Boolean(document.querySelector(${q(selected)}))&&Boolean(document.querySelector('.app-body:not([hidden]) .composer textarea'))`);
  if (await fixture.renderer.evaluate("Boolean(document.querySelector('.app-body[data-sidebar-drawer=true] .sidebar-host:not([hidden])'))")) {
    await fixture.click("[...document.querySelectorAll('.app-topbar button,.orbit-workspace-header button')].find(e=>/^(收起会话栏|收起对话栏|Collapse session sidebar|Collapse chat sidebar)$/.test(e.getAttribute('aria-label')||''))");
  }
  await waitFor(fixture.renderer, "!document.querySelector('.workbench-drawer-scrim')");
}

async function setup() {
  const { localOrigin, secret } = await fixture.open();
  await writeFile(join(fixture.workspace, "synthetic-input.md"), "# Synthetic acceptance data\n\nNo real user content is used.\n");
  sessions = await fixture.renderer.evaluate(`(async()=>{
    const provider=await window.mingshen.createProvider({name:'Isolated fixture',baseUrl:${q(`${localOrigin}/v1`)},protocol:'openai_responses',authMode:'bearer',apiKey:${q(secret)},keyLabel:'Fixture only',neverReveal:true});
    const catalog=await window.mingshen.createModel({providerId:provider.id,modelId:'v1392-desktop-fixture',displayName:'Local test model',contextWindow:128000,maxOutputTokens:2048,inputModalities:['text'],toolCalls:true,parallelToolCalls:true,reasoningLevels:['low','medium','high'],anthropicNoneBehavior:'disabled'});
    const base={providerId:provider.id,modelId:catalog.models[0].id,workspacePath:${q(fixture.workspace)},permissionMode:'full_access',executionMode:'host',reasoningLevel:'low'};
    await window.mingshen.setProjectTrust(${q(fixture.workspace)},true);
    await window.mingshen.setModelRetrySettings({maxRetries:0});
    for(const server of await window.mingshen.listMcpServers())if(server.enabled)await window.mingshen.setMcpServerEnabled(server.id,false);
    const group=await window.mingshen.createChatGroup('Synthetic group');
    const result={};for(const mode of ['code','work','chat']){result[mode]=await window.mingshen.createSession({...base,title:'Fixture '+mode,agentMode:mode,...(mode==='chat'?{workspacePath:null,chatGroupId:group.id,chatNetworkEnabled:false}:{} )});if(mode!=='chat')await window.mingshen.setProjectMemoryEnabled(result[mode].id,false)}
    result.empty=await window.mingshen.createSession({...base,title:'Fixture empty',agentMode:'code'});
    await window.mingshen.setProjectMemoryEnabled(result.empty.id,false);
    return result;})()`);
  await fixture.reload("simple");
  await fixture.resize("followup-wide", 1440, 900);
  return { localOrigin, secret };
}

async function catalogSearch({ localOrigin, secret }) {
  const ids = await fixture.renderer.evaluate(`(async()=>{
    const models=[];
    for (const name of ['North Studio','South Studio']) {
      const provider=await window.mingshen.createProvider({name,baseUrl:${q(localOrigin)}+'/'+name.slice(0,5)+'/v1',protocol:'openai_responses',authMode:'bearer',apiKey:${q(secret)},keyLabel:'Fixture',neverReveal:true});
      const drafts = name.startsWith('North') ? [['twin-01','Atlas North'],['draft-02','North Writer'],['image-79','Poster Maker']] : [['twin-01','Atlas South']];
      for (const [modelId, displayName] of drafts){const catalog=await window.mingshen.createModel({providerId:provider.id,modelId,displayName,contextWindow:32000,maxOutputTokens:2048,inputModalities:['text'],outputModalities:[modelId==='image-79'?'image':'text'],toolCalls:false,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
        const model=catalog.models.find(m=>m.modelId===modelId);models.push({providerId:provider.id,id:model.id,name:displayName});}
    }return models;})()`);
  await fixture.reload("simple");
  const query = selector => `document.querySelector(${q(selector)})`;
  const picker = ".model-picker__panel";
  const trigger = query(".app-body:not([hidden]) .chat-model-picker .model-picker__trigger");
  const panelInput = query(`${picker} .model-catalog-search input`);
  const settingsInput = query(".provider-setup .model-catalog-search input");
  const settingsDetail = ".provider-list > div:not([hidden])";
  const inspectSize = async (label, selector) => {
    const geometry = await fixture.renderer.evaluate(`(()=>{const e=${query(selector)},r=e.getBoundingClientRect();return {width:innerWidth,height:innerHeight,left:r.left,right:r.right,top:r.top,bottom:r.bottom,overflow:document.documentElement.scrollWidth-innerWidth}})()`);
    assert.ok(geometry.right > geometry.left && geometry.left >= -1 && geometry.right <= geometry.width + 1 && geometry.overflow <= 1, JSON.stringify(geometry));
    if(selector===picker) assert.ok(geometry.top>=-1 && geometry.bottom<=geometry.height+1);
    fixture.checks.push({ name:label, geometry });
    await fixture.capture(label);
  };
  const searchModels = async (term, expected) => {
    await fixture.fill(panelInput, term);
    const rows = await fixture.renderer.evaluate(`[...document.querySelectorAll('${picker} [data-model-config-id]')].map(e=>e.dataset.modelConfigId).sort()`);
    assert.deepEqual(rows, ids.filter(m=>expected.includes(m.name)).map(m=>m.id).sort(), term);
  };
  for (const [label,width,height] of [["wide",1440,900],["narrow",800,600]]) {
    fixture.setStage(`catalog-search-${label}`);
    await fixture.resize(`catalog-${label}`,width,height);
    await selectSession("code", sessions.empty.id);
    await fixture.click(trigger);
    await waitFor(fixture.renderer, `document.activeElement===${panelInput}`);
    await searchModels("NORTH STUDIO", ["Atlas North", "North Writer"]);
    await searchModels("aTlAs", ["Atlas North", "Atlas South"]);
    await searchModels("twin-01", ["Atlas North", "Atlas South"]);
    await searchModels("no-match-synthetic", []);
    await waitFor(fixture.renderer, `Boolean(${query(`${picker} .model-catalog-empty`)})`);
    await fixture.click(query(`${picker} .model-catalog-search button`));
    await waitFor(fixture.renderer, `document.activeElement===${panelInput}&&Boolean(${query(`${picker} .model-picker__favorites`)})`);
    await searchModels("south twin-01", ["Atlas South"]);
    await inspectSize(`catalog-composer-${label}`,picker);
    await fixture.key("ArrowDown","ArrowDown",40);
    await waitFor(fixture.renderer, `document.activeElement?.dataset.modelConfigId===${q(ids.find(m=>m.name==="Atlas South").id)}`);
    await fixture.key("Enter","Enter",13);
    await waitFor(fixture.renderer, `!${query(picker)}&&${trigger}.innerText.includes('Atlas South')`);
    const saved = await fixture.renderer.evaluate(`window.mingshen.getSession(${q(sessions.empty.id)})`);
    const chosen = ids.find(model=>model.name==="Atlas South");
    assert.equal(saved.modelId, chosen.id);
    assert.equal(saved.providerId, chosen.providerId);
    await fixture.click(trigger);
    await waitFor(fixture.renderer, `${panelInput}?.value===''`);
    await fixture.key("Escape","Escape",27);
    await waitFor(fixture.renderer, `!${query(picker)}&&document.activeElement===${trigger}`);

    await fixture.click("[...document.querySelectorAll('.app-topbar button,.orbit-tool-rail button')].find(e=>/^(打开设置|Open settings)$/.test(e.getAttribute('aria-label')||''))");
    await fixture.click("[...document.querySelectorAll('.settings-nav button')].find(e=>/供应商与模型|Providers and models/i.test(e.innerText))");
    const countRows = (n) => waitFor(fixture.renderer, `document.querySelectorAll('${settingsDetail} .model-row').length===${n}`);
    await fixture.fill(settingsInput, "north studio");
    await countRows(3);
    await fixture.fill(settingsInput, "IMAGE-79");
    await countRows(1);
    await waitFor(fixture.renderer, `${query(`${settingsDetail} .model-row`)}?.innerText.includes('Poster Maker')`);
    await fixture.fill(settingsInput, "twin-01");
    await waitFor(fixture.renderer, "document.querySelectorAll('.provider-master__row').length===2");
    await fixture.fill(settingsInput,"south atlas");
    await countRows(1);
    await waitFor(fixture.renderer, `${query(`${settingsDetail} .model-row`)}?.innerText.includes('Atlas South')`);
    await waitFor(fixture.renderer, "document.querySelector('.provider-master__row small')?.textContent==='Atlas South'");
    await inspectSize(`catalog-settings-${label}`,".provider-setup > .model-catalog-search");
    await fixture.click(`Array.from(${query(`${settingsDetail} .model-row`)}.querySelectorAll('button')).find(b=>/编辑|Edit/i.test(b.getAttribute('aria-label')||''))`);
    const draft = query(`${settingsDetail} .model-form input[name=contextWindow]`);
    await fixture.fill(draft, "62000");
    await fixture.fill(settingsInput, "no-match-synthetic");
    await waitFor(fixture.renderer, `Boolean(${query(".provider-setup .model-catalog-empty")})&&document.querySelectorAll('.provider-master__row').length===0`);
    await fixture.click(query(".provider-setup .model-catalog-search button"));
    await waitFor(fixture.renderer, `${settingsInput}.value===''&&document.querySelectorAll('.provider-master__row').length>=3`);
    await fixture.fill(settingsInput,"south atlas");
    await waitFor(fixture.renderer, `${draft}?.value==='62000'`);
    await fixture.click(query(`${settingsDetail} .model-form__heading button`));
    await closeSettings();
    fixture.checks.push({name:`catalog-${label}-selection-and-unsaved-draft`,providerAndName:true,wireId:true,combined:true,imageEligibility:true,noMatch:true,clear:true,enter:true,escape:true,draft:"62000"});
  }
  await fixture.resize("catalog-finished-wide",1440,900);
}

async function startHeld(mode) {
  const session = sessions[mode];
  await selectSession(mode, session.id);
  const previous = await fixture.renderer.evaluate(`window.mingshen.getSessionRunState(${q(session.id)})`);
  await fixture.fill("document.querySelector('.app-body:not([hidden]) .composer textarea')", `${prompts[mode]}: process only this synthetic session input.`);
  await fixture.click(element("chat-composer-send"));
  await waitFor(fixture.renderer, `window.mingshen.getSessionRunState(${q(session.id)}).then(s=>Boolean(s?.runId)&&s.runId!==${q(previous?.runId ?? null)})`);
  const deadline = Date.now() + 45_000;
  while (!held.has(mode) && Date.now() < deadline) await sleep(80);
  assert.ok(held.has(mode), `${mode} did not reach its local streaming hold`);
  const state = await fixture.renderer.evaluate(`window.mingshen.getSessionRunState(${q(session.id)})`);
  assert.equal(state.status, "running");
  return state;
}

async function runStates() {
  return fixture.renderer.evaluate(`Promise.all(${q(modes.map(mode => sessions[mode].id))}.map(id=>window.mingshen.getSessionRunState(id)))`);
}

async function complete(mode) {
  assert.ok(held.has(mode));
  held.get(mode).release();
  await waitFor(fixture.renderer, `window.mingshen.getSessionRunState(${q(sessions[mode].id)}).then(s=>s?.status==='completed'&&Boolean(s.completedAt))`, 60_000);
  await waitFor(fixture.renderer, `window.mingshen.getSessionMessages(${q(sessions[mode].id)}).then(ms=>ms.some(m=>m.role==='assistant'&&JSON.stringify(m).includes(${q(`${replies[mode]} FINAL`)})))`, 30_000);
}

async function stableScheduler(runs) {
  await selectSession("code", sessions.empty.id);
  await fixture.click(element("home-open-scheduler"));
  await waitFor(fixture.renderer, `${element("task-scheduler")}?.getAttribute('aria-busy')==='false'`);
  await fixture.click(element(`scheduler-task-${runs.code.runId}`));
  await waitFor(fixture.renderer, `Boolean(${element("scheduler-detail")})&&!${element("scheduler-detail-loading")}`);
  await fixture.click(element("scheduler-view-flowchart"));
  await waitFor(fixture.renderer, "document.querySelectorAll('.scheduler-flow__node').length===2");
  await fixture.renderer.evaluate(`(()=>{
    const detail=${element("scheduler-detail")},flow=document.querySelector('.scheduler-flow'),nodes=[...document.querySelectorAll('.scheduler-flow__node')];
    const probe={detail,flow,nodes,removed:[],samples:[],refreshes:0};
    probe.observer=new MutationObserver(records=>{for(const r of records)for(const removed of r.removedNodes)for(const [kind,target]of [['detail',detail],['flow',flow],...nodes.map((node,i)=>['node-'+i,node])])if(removed===target||(removed instanceof Element&&removed.contains(target)))probe.removed.push({kind,at:performance.now()})});
    probe.observer.observe(${element("task-scheduler")},{subtree:true,childList:true});globalThis.__followupSchedulerProbe=probe;return true;})()`);
  const sample = async label => {
    const state = await fixture.renderer.evaluate(`(()=>{const p=globalThis.__followupSchedulerProbe,d=${element("scheduler-detail")},f=document.querySelector('.scheduler-flow'),ns=[...document.querySelectorAll('.scheduler-flow__node')];
      const sample={label:${q(label)},sameDetail:p.detail===d,sameFlow:p.flow===f,sameNodes:ns.length===p.nodes.length&&ns.every((n,i)=>n===p.nodes[i]),connected:p.nodes.every(n=>n.isConnected),removed:[...p.removed],selected:${element(`scheduler-task-${runs.code.runId}`)}?.getAttribute('aria-pressed'),statuses:ns.map(n=>n.dataset.stepStatus)};p.samples.push(sample);return sample;})()`);
    assert.equal(state.sameDetail, true, `${label}: scheduler detail was remounted`);
    assert.equal(state.sameFlow, true, `${label}: scheduler flow was remounted`);
    assert.equal(state.sameNodes, true, `${label}: scheduler plan nodes were remounted`);
    assert.equal(state.connected, true);
    assert.deepEqual(state.removed, [], `${label}: scheduler removed retained detail nodes during refresh`);
    fixture.checks.push({ name: "scheduler-retained-node-identity", ...state });
  };
  await sample("initial");
  await fixture.capture("scheduler-streaming-before-updates");
  for (let index = 0; index < 3; index++) {
    for (const current of held.values()) if (!released.has(current.mode)) current.pump(index);
    await sleep(220);
  }
  await complete("chat");
  await sleep(1_800);
  await sample("chat-completion-refresh");
  await complete("work");
  await sleep(1_800);
  await sample("work-completion-refresh");
  await fixture.click(element("scheduler-refresh"));
  await waitFor(fixture.renderer, `${element("task-scheduler")}?.getAttribute('aria-busy')==='false'&&!${element("scheduler-detail-loading")}`);
  await sample("explicit-refresh");
  await complete("code");
  await sleep(1_800);
  await sample("selected-run-final-update");
  await fixture.capture("scheduler-streaming-after-updates");
  await fixture.renderer.evaluate("globalThis.__followupSchedulerProbe.observer.disconnect();true");
  const views = await fixture.renderer.evaluate("Array.from(document.querySelectorAll('[data-testid^=scheduler-view-]'), item=>item.dataset.testid.slice('scheduler-view-'.length))");
  assert.equal(views.length, 11);
  for (const [label, width, height] of [["wide",1440,900],["narrow",800,600]]) {
    await fixture.resize(`scheduler-layout-${label}`,width,height);
    for (const view of views) {
      const control = element(`scheduler-view-${view}`);
      if (await fixture.renderer.evaluate(`Boolean(${control}.closest('details:not([open])'))`)) await fixture.click(element("scheduler-more-views"));
      await fixture.click(control);
      await waitFor(fixture.renderer, `Boolean(document.querySelector('[data-scheduler-visual="${view}"]'))`);
      assert.equal(await fixture.renderer.evaluate("document.querySelectorAll('.task-scheduler__task-list time, .scheduler-run-node time, .scheduler-detail__facts').length"), 0);
      assert.ok(await fixture.renderer.evaluate("document.querySelector('.task-scheduler').scrollWidth <= document.querySelector('.task-scheduler').clientWidth + 1"));
      if (view === 'lanes' || view === 'flame') {
        const duration = await fixture.renderer.evaluate(view === 'lanes' ? "document.querySelector('.scheduler-lanes__time')?.textContent" : "document.querySelector('.scheduler-flame__block time')?.textContent");
        assert.match(duration, /\d/);
        await fixture.capture(`scheduler-${view}-${label}`);
      }
    }
    await fixture.click(element("scheduler-view-inbox"));
    await fixture.capture(`scheduler-inbox-${label}`);
  }
  fixture.checks.push({name:'scheduler-disclosure-and-duration-charts',views,viewports:['1440x900','800x600']});
  await fixture.resize('scheduler-restored',1440,900);
}

async function concurrency() {
  fixture.setStage("followup-parallel-three-agent-modes");
  const runs = {};
  for (const mode of modes) runs[mode] = await startHeld(mode);
  const simultaneouslyRunning = await runStates();
  assert.ok(simultaneouslyRunning.every(run => run.status === "running"));
  assert.equal(new Set(simultaneouslyRunning.map(run => run.runId)).size, 3);
  for (const mode of ["code", "chat", "work", "code"]) {
    await selectSession(mode, sessions[mode].id);
    const rendered = await fixture.renderer.evaluate("document.querySelector('.app-body:not([hidden]) .chat-view').innerText");
    assert.ok(rendered.includes(replies[mode]), `${mode}: its own streamed text is not visible`);
    for (const other of modes.filter(item => item !== mode)) assert.ok(!rendered.includes(replies[other]), `${mode}: another mode's text leaked into the active view`);
    assert.ok((await runStates()).every(run => run.status === "running"));
  }
  fixture.checks.push({ name: "three-modes-simultaneously-running-and-switchable", runs: Object.fromEntries(modes.map(mode => [mode, { runId: runs[mode].runId, status: runs[mode].status }])) });
  await fixture.capture("parallel-three-agent-modes");
  await stableScheduler(runs);
  const results = [];
  for (const mode of modes) {
    const messages = await fixture.renderer.evaluate(`window.mingshen.getSessionMessages(${q(sessions[mode].id)})`);
    const text = q(messages);
    assert.ok(text.includes(`${replies[mode]} FINAL`));
    for (const other of modes.filter(item => item !== mode)) {
      assert.ok(!text.includes(prompts[other])); assert.ok(!text.includes(replies[other]));
    }
    assert.ok(text.length < 30_000, "Synthetic response grew unexpectedly or repeated without a bound");
    results.push({ mode, messageCount: messages.length, serializedLength: text.length, sha256: hash(text) });
  }
  assert.deepEqual([...aborted], []);
  fixture.checks.push({ name: "parallel-final-response-and-prompt-isolation", results });
}

async function visualSnapshot() {
  return fixture.renderer.evaluate(`(()=>{const visible=e=>Boolean(e?.getClientRects().length)&&!e.closest('[hidden],[inert]');
    const heading=[...document.querySelectorAll('.workspace-home__title')].find(visible),copy=heading?.querySelector('.workspace-home__title-gradient');
    const scene=[...document.querySelectorAll('[data-image-studio-background]')].find(visible);
    const attrs=e=>e?Object.fromEntries([...e.attributes].filter(a=>a.name.startsWith('data-')).map(a=>[a.name,a.value])):null;
    const host=scene??heading,nodes=host?[host,...host.querySelectorAll('[data-title-visual], [data-title-glyph], .workspace-home__title-gradient, .image-studio-scene__art, [data-drift-column], .image-studio-drift-wall__item')].slice(0,32):[];
    const frame=nodes.map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return{attributes:attrs(e),transform:s.transform,opacity:s.opacity,filter:s.filter,clip:s.clipPath,width:r.width,height:r.height,x:r.x,y:r.y,text:e.textContent?.slice(0,64)}});
    const animations=(heading??scene)?.getAnimations({subtree:true}).slice(0,14).map(a=>({state:a.playState,time:Number(a.currentTime),rate:a.playbackRate}))??[];
    const canvas=scene?.querySelector('canvas');let canvasSample;try{if(canvas)canvasSample=canvas.toDataURL()}catch{canvasSample='unreadable'}
    return{effect:copy?.dataset.titleEffect,cycles:copy?.dataset.titleEffectCycles,history:copy?.dataset.titleEffectHistory,index:copy?.dataset.titleCopyIndex,text:heading?.getAttribute('title'),copy:copy?.textContent,heading:attrs(heading),frame,animations,scene:attrs(scene),canvasSample,focus:document.hasFocus(),visible:document.visibilityState,motion:document.documentElement.dataset.motion};})()`);
}

function compactSnapshot(snapshot) {
  const { canvasSample, ...rest } = snapshot;
  return { ...rest, ...(canvasSample ? { canvasSha256: hash(canvasSample) } : {}) };
}

function paintedFrame(snapshot) {
  return snapshot.frame.map(({ attributes: _attributes, ...frame }) => frame);
}

async function solidBackground(value, mode) {
  const state = await fixture.renderer.evaluate(`(()=>{const visible=e=>e.getClientRects().length>0;return{body:getComputedStyle(document.body).backgroundColor,decorations:[...document.querySelectorAll('.workbench-field,.orbit-backdrop,.image-studio-scene,.image-studio-drift-wall,.image-studio-trail')].filter(visible).map(e=>e.className)}})()`);
  const expected = value === "liangyi" ? mode === "day" ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)" : mode === "day" ? "rgb(255, 241, 247)" : "rgb(16, 6, 25)";
  assert.equal(state.body, expected);
  assert.deepEqual(state.decorations, []);
  fixture.checks.push({ name: "followup-solid-opaque-background", style: value, mode, ...state });
}

async function solidHero(value, mode) {
  fixture.setStage(`followup-solid-hero-${value}-${mode}`);
  const samples = [];
  const effects = new Set();
  const activeFrames = new Map();
  const deadline = Date.now() + 27_000;
  while (Date.now() < deadline) {
    const sample = compactSnapshot(await visualSnapshot());
    samples.push(sample);
    for (const effect of [sample.effect, ...(sample.history?.split(",") ?? [])]) if (expectedSolidEffects.includes(effect)) effects.add(effect);
    if (expectedSolidEffects.includes(sample.effect)) {
      const frames = activeFrames.get(sample.effect) ?? new Set();
      frames.add(hash(q({ frame: paintedFrame(sample), copy: sample.copy })));
      activeFrames.set(sample.effect, frames);
    }
    if (effects.size === 6 && expectedSolidEffects.every(effect => (activeFrames.get(effect)?.size ?? 0) >= 2)) break;
    await sleep(170);
  }
  assert.deepEqual(effects, new Set(expectedSolidEffects), `${value}/${mode}: not all six actual title effects played`);
  for (const effect of expectedSolidEffects) assert.ok(activeFrames.get(effect)?.size >= 2, `${value}/${mode}: ${effect} had no observed distinct real frame`);
  assert.ok(new Set(samples.map(sample => sample.index)).size >= 2, "Hero wording did not advance");
  await writeFile(join(fixture.evidence, `${value}-${mode}-hero-frames.json`), q(samples));
  fixture.checks.push({ name: "solid-six-title-effects-real-frames", style: value, mode, observed: [...effects], samples: samples.length, perEffectFrames: Object.fromEntries([...activeFrames].map(([effect, frames]) => [effect, frames.size])) });
  await fixture.capture(`${value}-${mode}-hero-active`);
  await fixture.fill("document.querySelector('.app-body:not([hidden]) .composer textarea')", "Synthetic draft");
  await sleep(220);
  const draft = await visualSnapshot();
  assert.equal(draft.effect, "static", "Draft entry must settle decorative title animation");
  assert.ok(draft.copy && draft.copy === draft.text, "Settled title must keep its complete readable wording");
  await fixture.fill("document.querySelector('.app-body:not([hidden]) .composer textarea')", "");
  await solidBackground(value, mode);
}

async function signature(label) {
  fixture.setStage(`followup-signature-${label}`);
  await fixture.click(element("home-brand-menu-trigger"));
  await fixture.click("document.querySelector('[data-home-brand-menu=open] button[role=menuitem]')");
  await waitFor(fixture.renderer, `${element("home-haiming-signature")}?.dataset.signatureState==='drawing'`);
  const read = () => fixture.renderer.evaluate(`(()=>{const e=${element("home-haiming-signature")};return{state:e?.dataset.signatureState,paths:[...e.querySelectorAll('path')].map(p=>({dash:getComputedStyle(p).strokeDashoffset,opacity:getComputedStyle(p).opacity})),animations:e.getAnimations({subtree:true}).map(a=>({time:Number(a.currentTime),state:a.playState}))}})()`);
  const first = await read();
  await fixture.capture(`${label}-signature-frame-a`);
  await sleep(320);
  const next = await read();
  assert.notDeepEqual(first.paths, next.paths, `${label}: signature had no real stroke-frame change`);
  assert.ok(next.animations.some(item => item.state === "running"));
  await fixture.capture(`${label}-signature-frame-b`);
  fixture.checks.push({ name: "signature-real-drawing-frames", label, first, next });
}

async function imageLibraryContext(label) {
  const context = await fixture.renderer.evaluate(`(async()=>{const visible=e=>Boolean(e?.getClientRects().length)&&!e.closest('[hidden],[inert]'),workspace=await window.mingshen.getImageStudioWorkspace(),projects=await window.mingshen.listImageStudioCanvases();return{libraryCount:projects.length,openDocuments:workspace.documents.length,activeDocumentId:workspace.activeDocumentId,visibleProjectCards:[...document.querySelectorAll('[data-testid="image-canvas-project"]')].filter(visible).length,visibleCanvasLibraryTab:[...document.querySelectorAll('[data-testid="image-library-canvases-tab"]')].filter(visible).map(e=>e.innerText),visibleEmpty:Boolean(document.querySelector('[data-app-surface="image-studio"]:not([hidden]) .image-viewport__empty')),visibleCanvas:Boolean(document.querySelector('[data-app-surface="image-studio"]:not([hidden]) [data-testid="image-canvas"]')),modeNavigation:['code','work','chat'].map(mode=>{const e=document.querySelector('[data-testid="agent-mode-'+mode+'"]'),r=e?.getBoundingClientRect();return{mode,visible:Boolean(r?.width&&r?.height),disabled:e?.disabled,selected:e?.getAttribute('aria-pressed')}})}})()`);
  assert.equal(context.openDocuments, 0);
  assert.equal(context.activeDocumentId, null);
  assert.equal(context.visibleEmpty, true);
  assert.equal(context.visibleCanvas, false);
  assert.ok(context.modeNavigation.every(mode => mode.visible && !mode.disabled));
  fixture.checks.push({ name: "image-empty-library-context", label, ...context });
  return context;
}

async function showCanvasLibrary() {
  if (await fixture.renderer.evaluate(`${element("image-library")}?.hidden`)) await fixture.click(element("image-library-toggle"));
  await fixture.click(element("image-library-canvases-tab"));
  await waitFor(fixture.renderer, `Boolean(${element("image-canvas-library")})&&${element("image-library-canvases-tab")}?.getAttribute('aria-selected')==='true'`);
}

async function seedClosedCanvasLibrary() {
  fixture.setStage("followup-synthetic-six-canvas-library");
  const initial = await imageLibraryContext("before-library-seed");
  assert.equal(initial.libraryCount, 0);
  for (let count = 1; count <= 6; count++) {
    await fixture.click(element("image-canvas-new"));
    await waitFor(fixture.renderer, `document.querySelectorAll('[data-testid="image-canvas-tab"]').length===${count}&&Boolean(${element("image-canvas")})`);
  }
  await waitFor(fixture.renderer, "window.mingshen.listImageStudioCanvases().then(ps=>ps.length===6)");
  for (let remaining = 5; remaining >= 0; remaining--) {
    await fixture.click("document.querySelector('.image-workspace__tab-close')");
    await waitFor(fixture.renderer, `document.querySelectorAll('[data-testid="image-canvas-tab"]').length===${remaining}&&!document.querySelector('.image-workspace__tab-close:disabled')`);
  }
  await showCanvasLibrary();
  await waitFor(fixture.renderer, "document.querySelectorAll('[data-testid=\"image-canvas-project\"]').length===6");
  const closed = await imageLibraryContext("six-projects-none-open");
  assert.equal(closed.libraryCount, 6);
  assert.equal(closed.visibleProjectCards, 6);
  librarySeeded = true;
  await fixture.capture("six-canvas-library-none-active");
}

async function imageEffects(value, label = "existing-library") {
  fixture.setStage(`followup-image-empty-${value}-${label}`);
  if (!await fixture.renderer.evaluate("Boolean(document.querySelector('[data-app-surface=\"image-studio\"]:not([hidden])'))")) await surface("image-studio");
  await waitFor(fixture.renderer, "Boolean(document.querySelector('.image-viewport__empty'))&&!document.querySelector('[data-testid=image-canvas]')");
  await waitFor(fixture.renderer, "Boolean(document.querySelector('[data-image-studio-background]'))");
  const gate = await fixture.renderer.evaluate(`(async()=>({scene:{...document.querySelector('[data-image-studio-background]').dataset},visibility:document.visibilityState,power:await window.mingshen.getScenePowerState(),threeD:(await window.mingshen.getUiPreferences()).orbit3dEnabled}))()`);
  fixture.checks.push({ name: "visible-studio-power-and-scene", style: value, label, gate });
  await waitFor(fixture.renderer, "['running','economy'].includes(document.querySelector('[data-image-studio-background]')?.dataset.backgroundState)", 10_000);
  if (librarySeeded) await showCanvasLibrary();
  const context = await imageLibraryContext(`${value}-${label}`);
  assert.equal(context.libraryCount, librarySeeded ? 6 : 0);
  if (librarySeeded) assert.equal(context.visibleProjectCards, 6);
  const first = compactSnapshot(await visualSnapshot());
  await fixture.capture(`${value}-${label}-empty-canvas-frame-a`);
  await sleep(420);
  const next = compactSnapshot(await visualSnapshot());
  assert.notDeepEqual({ frame: paintedFrame(first), canvas: first.canvasSha256 }, { frame: paintedFrame(next), canvas: next.canvasSha256 }, `${value}: empty-canvas background did not move across real visual frames`);
  await fixture.capture(`${value}-${label}-empty-canvas-frame-b`);
  const rect = await fixture.renderer.evaluate("(()=>{const r=document.querySelector('.image-viewport').getBoundingClientRect();return{left:r.left,top:r.top,width:r.width,height:r.height}})()");
  assert.ok(rect.width >= 220 && rect.height >= 180);
  for (const [x, y] of [[0.15, 0.22], [0.42, 0.30], [0.72, 0.42]]) {
    await fixture.renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rect.left + rect.width * x, y: rect.top + rect.height * y, button: "none" });
    await sleep(65);
  }
  await waitFor(fixture.renderer, "document.querySelector('.image-studio-trail')?.dataset.trailState==='moving'");
  await sleep(90);
  const trail = await fixture.renderer.evaluate("(()=>{const e=document.querySelector('.image-studio-trail');return{state:e?.dataset.trailState,images:[...e.querySelectorAll('img')].map(i=>({opacity:Number(getComputedStyle(i).opacity),loaded:i.complete&&i.naturalWidth>0,transform:getComputedStyle(i).transform})),animations:e.getAnimations({subtree:true}).map(a=>({state:a.playState,time:Number(a.currentTime)}))}})()");
  assert.ok(trail.images.some(image => image.loaded && image.opacity > 0.1), `${value}: trail has no visible loaded image`);
  assert.ok(trail.animations.some(animation => animation.state === "running"));
  await fixture.capture(`${value}-${label}-image-trail-active`);
  fixture.checks.push({ name: "empty-image-background-and-trail-motion", style: value, label, context, first, next, trail });
}

async function startBackgroundWork() {
  released.delete("work");
  held.delete("work");
  return startHeld("work");
}

async function finishBackgroundWork(backgroundWork, style) {
  const state = await fixture.renderer.evaluate(`window.mingshen.getSessionRunState(${q(sessions.work.id)})`);
  assert.equal(state.runId, backgroundWork.runId);
  assert.equal(state.status, "running");
  await complete("work");
  fixture.checks.push({ name: "background-work-active-during-visual-checks", style, runId: backgroundWork.runId });
}

async function visuals() {
  for (const value of ["simple", "orbit"]) {
    await style(value);
    const backgroundWork = await startBackgroundWork();
    await selectSession("code", sessions.empty.id);
    await signature(value);
    await surface("image-studio");
    if (!librarySeeded) {
      await imageEffects(value, "empty-library");
      await seedClosedCanvasLibrary();
    }
    await imageEffects(value);
    for (const mode of ["work", "chat", "code"]) {
      await fixture.click(element(`agent-mode-${mode}`));
      await waitFor(fixture.renderer, `${element(`agent-mode-${mode}`)}?.getAttribute('aria-pressed')==='true'`);
      await visibleChat();
      await surface("image-studio");
      await showCanvasLibrary();
      await imageLibraryContext(`${value}-image-navigation-${mode}`);
    }
    await fixture.capture(`${value}-existing-library-three-mode-navigation`);
    await surface("conversation");
    await finishBackgroundWork(backgroundWork, value);
  }
  for (const value of ["liangyi", "meizi"]) {
    await style(value);
    const backgroundWork = await startBackgroundWork();
    await selectSession("code", sessions.empty.id);
    for (const mode of ["day", "night"]) {
      await theme(mode);
      await solidHero(value, mode);
    }
    await signature(value);
    await surface("image-studio");
    await solidBackground(value, "night");
    await fixture.capture(`${value}-empty-canvas-opaque`);
    await surface("conversation");
    await finishBackgroundWork(backgroundWork, value);
  }
}

try {
  fixture.setStage("followup-new-frozen-build-open");
  const connection = await setup();
  if (["all", "catalog"].includes(stage)) await catalogSearch(connection);
  if (["all", "concurrency"].includes(stage)) await concurrency();
  if (["all", "visuals"].includes(stage)) await visuals();
  fixture.checks.push({ name: "followup-boundary", syntheticOnly: true, importedHistoryAndSnapshotSoftwareTests: "separate owner; not claimed by this desktop fixture", noRandomOrClockOverride: true });
  await fixture.close();
} catch (error) {
  for (const request of held.values()) request.release();
  await fixture.close(error);
}
