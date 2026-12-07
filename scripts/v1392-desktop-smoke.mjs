import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { sleep, waitFor } from "./desktop-smoke-fixture.mjs";
import { createV1392DesktopFixture } from "./v1392-desktop-fixture.mjs";
import {
  acceptanceMatrix,
  ACCEPTANCE_SCHEMA_TABLES,
  assertAcceptanceCandidate,
  acceptanceStylesForRun,
  assertAcceptanceMatrixCoverage,
  compareRgba,
  summarizeAppMetrics,
  summarizeDistribution,
  summarizeRgba,
} from "./v1400-desktop-acceptance-lib.mjs";

const q = JSON.stringify;
const exec = promisify(execFile);
const smokeStartedAt = Date.now();
const desktopRequire = createRequire(resolve("apps/desktop/package.json"));
const sharp = desktopRequire("sharp");
const marker = "V1392_DESKTOP_ACCEPTANCE";
const teamRules = `${marker}_TEAM_RULES: verify the local fixture only; no shell or file writes.`;
const memberMarkers = [`${marker}_PRIMARY_MEMBER`, `${marker}_SUBAGENT_MEMBER`];
const observedMembers = new Set();
const observedLeaderResults = new Set();
const heldRequests = new Map();
const releasedRequests = new Set();
const loadRuns = new Map([6, 8].map((count) => [count, {
  count, active: 0, peak: 0, workers: new Map(), startedAt: null, cancelled: false,
}]));
const phase = process.env.MSH_1392_DESKTOP_STAGE ?? "all";
assert.ok(["all", "styles", "scheduler", "menu", "work"].includes(phase));
const acceptanceMode = process.env.MSH_1400_DESKTOP_ACCEPTANCE === "1";
const unreceiptedSource = process.env.MSH_1400_UNRECEIPTED_SOURCE === "1";
const attachmentOriginalText =
  `${marker}_ATTACHMENT_EDIT_HISTORY: inspect the synthetic image and keep it attached.`;
const attachmentRewrittenText =
  `${marker}_ATTACHMENT_EDIT_REWRITTEN: inspect the edited synthetic image and keep it attached.`;
const attachmentNegativeText = JSON.stringify({
  type: "attachment",
  attachment: {
    kind: "image",
    mimeType: "image/png",
    size: 3,
    dataUrl: "data:image/png;base64,AAAA",
  },
});
const attachmentFixture = acceptanceMode ? await createSyntheticAttachmentFixture() : null;
let attachmentRequestEvidence = null;
let attachmentHistoryEvidence = null;
const visualStyles = acceptanceStylesForRun(process.env.MSH_1392_STYLE_FILTER, {
  unfiltered: acceptanceMode,
});
if (unreceiptedSource) throw new Error("Unreceipted source mode is not permitted for 1.4 desktop acceptance");
if (acceptanceMode) {
  assert.equal(phase, "all", "1.4 desktop acceptance requires the complete smoke flow");
  assert.equal(process.env.MSH_1392_DESKTOP_RESUME_RECEIPT, undefined, "1.4 desktop acceptance requires a fresh profile");
  assert.equal(process.env.MSH_1400_GOAL_FIXTURE, "1", "1.4 desktop acceptance requires the real Goal fixture");
}
const requireBuildReceipt = true;
const fixture = await createV1392DesktopFixture({
  requireBuildReceipt,
  respond: async ({ body, response, finish, receipt }) => {
  const instructions = body.instructions ?? "";
  const serialized = q(body.input ?? []);
  const userText = (body.input ?? []).filter((item) => item.role === "user")
    .map((item) => q(item.content)).join("\n");
  if (instructions.includes("You draft a reviewable acceptance contract")) {
    receipt.scenario = "automatic-contract-draft";
    finish(q({
      objective: "Review the synthetic local acceptance result.",
      constraints: ["Do not modify the synthetic fixture."],
      acceptanceCriteria: [{
        statement: "The user can inspect the completed result.",
        verifierKind: "manual_confirmation",
        specJson: {},
        mandatory: true,
      }],
    }));
    return;
  }
  const teamLeader = instructions.includes("[AGENT_TEAM run_id=");
  if (teamLeader) {
    receipt.teamInstructions = instructions;
    for (const value of memberMarkers) if (serialized.includes(`${value}: verified`)) observedLeaderResults.add(value);
    for (const purpose of ["SNAPSHOT_HOLD", "CANCEL_HOLD"]) {
      const key = `${marker}_${purpose}`;
      if (userText.includes(key) && !releasedRequests.has(key)) {
        receipt.scenario = purpose;
        await new Promise((done) => {
          heldRequests.set(key, () => { releasedRequests.add(key); done(); });
        });
      }
    }
  }
  const member = memberMarkers.find((value) => instructions.includes(value));
  if (member && !teamLeader) {
    observedMembers.add(member);
    assert.ok(instructions.includes("User-configured Agent Team member rules"), "Actual team member instructions are required");
    const calls = (body.input ?? []).filter((item) => item.type === "function_call");
    if (!calls.some((item) => item.name === "read_file")) {
      finish("正在核对本地资料。", [{ type: "function_call", call_id: `member-${member}-read`, name: "read_file", arguments: q({ path: "brief.md" }) }]);
    } else finish(`${member}: verified the local brief without modifications.`);
    receipt.scenario = member;
    return;
  }
  if (!serialized.includes(marker)) {
    finish("Local acceptance helper");
    receipt.scenario = "auxiliary";
    return;
  }
  if (serialized.includes(`${marker}_ATTACHMENT_EDIT_REWRITTEN`)) {
    assert.ok(attachmentFixture, "The attachment edit scenario requires its synthetic PNG");
    assert.ok(userText.includes(attachmentRewrittenText), "The rewritten text is missing from the provider request");
    assert.ok(
      !userText.includes(attachmentOriginalText),
      "The superseded text remained in the rewritten provider request",
    );
    const content = Array.isArray(body.input)
      ? body.input.flatMap((item) =>
          item?.role === "user" && Array.isArray(item.content) ? item.content : [],
        )
      : [];
    const images = content.filter((item) => item?.type === "input_image");
    assert.equal(images.length, 1, "The rewritten provider request must contain exactly one image");
    const imageUrl = images[0]?.image_url;
    assert.equal(typeof imageUrl, "string", "The rewritten provider request image URL is malformed");
    const comma = imageUrl.indexOf(",");
    assert.ok(imageUrl.startsWith("data:image/png;base64,") && comma > 0,
      "The rewritten provider request image must be a PNG data URL");
    const imageBytes = Buffer.from(imageUrl.slice(comma + 1), "base64");
    const imageSha256 = createHash("sha256").update(imageBytes).digest("hex");
    assert.equal(imageBytes.length, attachmentFixture.png.length,
      "The rewritten provider request image byte count changed");
    assert.equal(imageSha256, attachmentFixture.sha256,
      "The rewritten provider request image bytes changed");
    attachmentRequestEvidence = {
      textMatched: true,
      originalTextAbsent: true,
      inputImageCount: images.length,
      imageBytes: imageBytes.length,
      imageSha256,
      imageSha256Matched: true,
      pngInputImage: true,
    };
    receipt.scenario = "attachment-edit-rewrite";
    receipt.attachmentEdit = attachmentRequestEvidence;
    finish(`${marker}_ATTACHMENT_EDIT_COMPLETED\n\n${marker}_COMPLETED`);
    return;
  }
  if (serialized.includes(`${marker}_FILE_PREVIEW`)) {
    finish(`${marker}_COMPLETED\n\n\`v1400-long-preview.md\`\n\n\`v1400-preview.html\``);
    receipt.scenario = "file-preview";
    return;
  }
  const loadWorker = userText.match(/V1392_DESKTOP_ACCEPTANCE_LOAD_WORKER_(6|8)_(\d+)/);
  if (loadWorker) {
    const count = Number(loadWorker[1]);
    const index = Number(loadWorker[2]);
    const load = loadRuns.get(count);
    assert.ok(load && index >= 0 && index < count && !load.workers.has(index));
    const worker = { index, model: body.model, deltas: 0, startedAt: Date.now(), release: null };
    load.workers.set(index, worker);
    load.startedAt ??= worker.startedAt;
    load.active++;
    load.peak = Math.max(load.peak, load.active);
    receipt.scenario = `continuous-subagent-${count}-${index}`;
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    await new Promise((done) => {
      let stopped = false;
      const stop = () => {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        load.active--;
        worker.completedAt = Date.now();
        done();
      };
      const timer = setInterval(() => {
        if (response.destroyed || response.writableEnded) return stop();
        worker.deltas++;
        response.write(`data: ${q({ type: "response.output_text.delta", delta: ` ${index}.${worker.deltas}` })}\n\n`);
      }, 50);
      worker.release = stop;
      response.once("close", stop);
      if (load.cancelled) stop();
    });
    finish(`Continuous synthetic worker ${index} completed.`);
    return;
  }
  const isOrdinaryWorker = /子任务：V1392_DESKTOP_ACCEPTANCE_ORDINARY_WORKER/.test(userText);
  if (isOrdinaryWorker) {
    finish("The independent SubAgent verified the local fixture.");
    receipt.scenario = "ordinary-subagent-worker";
    return;
  }
  const calls = (body.input ?? []).filter((item) => item.type === "function_call");
  const has = (name) => calls.some((item) => item.name === name);
  const call = (name, args) => ({ type: "function_call", call_id: `${receipt.index}-${name}`, name, arguments: q(args) });
  const todos = (status) => [{ id: "local-brief", content: "核对本地验收资料", status, priority: "high" }];
  const loadParent = userText.match(/V1392_DESKTOP_ACCEPTANCE_LOAD_PARENT_(6|8)/);
  if (loadParent) {
    const count = Number(loadParent[1]);
    receipt.scenario = `continuous-parent-${count}`;
    if (!has("spawn_subagent")) {
      finish("启动独立的本地持续输出任务。", Array.from({ length: count }, (_, index) => ({
        type: "function_call",
        call_id: `${receipt.index}-load-${count}-${index}`,
        name: "spawn_subagent",
        arguments: q({
          agent: "V1392 SubAgent",
          label: `Local worker ${index + 1}`,
          task: `${marker}_LOAD_WORKER_${count}_${index}: stream the synthetic local result without tools.`,
        }),
      })));
    } else if (!has("wait_subagents")) {
      finish("等待并汇总本地任务。", [call("wait_subagents", {})]);
    } else {
      finish(`${marker}_COMPLETED\n\nAll synthetic workers completed.`);
    }
    return;
  }
  receipt.scenario = teamLeader ? "team-leader" : serialized.includes(`${marker}_WITH_SUBAGENT`) ? "with-subagent" : "single";
  if (!has("update_todos")) finish("正在检查资料与验收范围。", [call("update_todos", { todos: todos("pending") })]);
  else if (!has("begin_plan_step")) finish("领取本轮资料核对步骤。", [call("begin_plan_step", { step_id: "local-brief" })]);
  else if (!has("read_file")) finish("正在读取项目说明。", [call("read_file", { path: "brief.md" })]);
  else if (!teamLeader && serialized.includes(`${marker}_WITH_SUBAGENT`) && !has("spawn_subagent"))
    finish("安排独立复核。", [call("spawn_subagent", { agent: "review-subagent", label: "独立只读复核",
      task: `${marker}_ORDINARY_WORKER: verify this fixture independently without tools or file modifications.` })]);
  else if (!teamLeader && serialized.includes(`${marker}_WITH_SUBAGENT`) && !has("wait_subagents"))
    finish("收集复核结果。", [call("wait_subagents", {})]);
  else if (calls.filter((item) => item.name === "update_todos").length < 2)
    finish("资料已经核对。", [call("update_todos", { todos: todos("completed") })]);
  else {
    const hold = userText.match(/V1392_DESKTOP_ACCEPTANCE_WORKFLOW_HOLD_[a-z]+/)?.[0];
    if (hold && !releasedRequests.has(hold)) {
      receipt.scenario = "workflow-live-hold";
      await new Promise((done) => { heldRequests.set(hold, () => { releasedRequests.add(hold); done(); }); });
    }
    finish(`${marker}_COMPLETED\n\n已核对本地资料，未修改任何项目文件。`);
  }
  },
});

const element = (testId) => `document.querySelector('[data-testid="${testId}"]')`;
let sessions, team, fixtureModelIds;
let error;
const acceptanceEntries = [];
const acceptanceCells = acceptanceMatrix();
const acceptanceCellsByKey = new Map(acceptanceCells.map((entry) => [entry.key, entry]));
const acceptanceArtifactPath = acceptanceMode
  ? process.env.MSH_1400_CANDIDATE_PATH
  : join(fixture.evidence, "v1400-acceptance.json");
if (acceptanceMode && !isAbsolute(acceptanceArtifactPath ?? ""))
  throw new Error("1.4 desktop acceptance requires an absolute candidate path");
const acceptanceEvidence = acceptanceMode ? {
  schemaVersion: 1,
  version: "1.4.00",
  startedAt: new Date(smokeStartedAt).toISOString(),
  matrix: acceptanceEntries,
  lifecycle: [],
  performance: {},
} : null;
const acceptancePointer = acceptanceMode
  ? process.env.MSH_1400_CANDIDATE_POINTER
  : null;
if (acceptanceMode && !isAbsolute(acceptancePointer ?? ""))
  throw new Error("1.4 desktop acceptance requires an absolute candidate pointer path");
if (acceptanceMode) {
  await writeFile(
    resolve(acceptancePointer),
    `${q({
      schemaVersion: 1,
      success: false,
      status: "running",
      acceptancePath: resolve(acceptanceArtifactPath),
      startedAt: acceptanceEvidence.startedAt,
    }, null, 2)}\n`,
  );
}

async function theme(value) {
  fixture.setStage(`theme-${value}`);
  if (await fixture.renderer.evaluate("document.documentElement.dataset.theme") !== value)
    await fixture.click("[...document.querySelectorAll('.app-topbar button')].find(e=>/切换到日间主题|切换到夜间主题|Switch to (light|dark) theme/.test(e.getAttribute('aria-label')||''))");
  await waitFor(fixture.renderer, `document.documentElement.dataset.theme===${q(value)}&&!document.documentElement.dataset.v9Transition`);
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

async function locale(value) {
  await openSettings();
  await fixture.click(`[...document.querySelectorAll('.settings-workspace button')].find(e=>${value === "en" ? "/^English$/" : "/^(简体中文|Simplified Chinese)$/"}.test(e.textContent.trim()))`);
  await waitFor(fixture.renderer, `document.documentElement.lang===${q(value)}`);
  await closeSettings();
}

async function checkOrbitSettings(mode) {
  await openSettings();
  const previews = await fixture.renderer.evaluate(`(()=>{
    const read=e=>{const s=getComputedStyle(e);return{text:e.closest('.theme-card')?.innerText,bg:s.getPropertyValue('--preview-ground').trim(),panel:s.getPropertyValue('--preview-glass').trim(),accent:s.getPropertyValue('--preview-accent').trim(),image:s.backgroundImage,filter:s.backdropFilter}};
    return{day:read(document.querySelector('.theme-card__preview--day')),night:read(document.querySelector('.theme-card__preview--night')),
      thumbnail:read(document.querySelector('.interface-style-thumbnail--orbit'))};
  })()`);
  assert.match(previews.day.text, /日间 · 朱红/);
  assert.match(previews.night.text, /夜间 · 赛博/);
  assert.equal(previews.day.bg.toLowerCase(), "#f5f3f1");
  assert.equal(previews.night.bg.toLowerCase(), "#101115");
  assert.equal(previews.day.accent.toLowerCase(), "#c34525");
  assert.equal(previews.night.accent.toLowerCase(), "#4ddbe8");
  assert.equal(previews.thumbnail.accent.toLowerCase(), mode === "day" ? "#c34525" : "#4ddbe8");
  await checkGeometry(`orbit-settings-${mode}`);
  await fixture.renderer.evaluate("document.querySelector('.theme-card__preview--day')?.scrollIntoView({block:'center',inline:'nearest'})");
  await fixture.capture(`orbit-settings-${mode}`);
  fixture.checks.push({ name: "orbit-settings-palette-and-labels", mode, ...previews });
  await closeSettings();
}

async function style(value) {
  fixture.setStage(`style-${value}`);
  if (await fixture.renderer.evaluate("document.documentElement.dataset.interfaceStyle") === value) return;
  await openSettings();
  await fixture.click(`document.querySelector('input[name="interface-style"][value="${value}"]')`);
  await waitFor(fixture.renderer, `window.mingshen.getUiPreferences().then(p=>p.interfaceStyle===${q(value)})`);
  await fixture.capture(`settings-pending-${value}`);
  const previousNonce = await fixture.renderer.evaluate("globalThis.__v1392DesktopNonce");
  await fixture.click("document.querySelector('.interface-style-apply')");
  await waitFor(fixture.renderer, `globalThis.__v1392DesktopNonce!==${q(previousNonce)}&&Boolean(window.mingshen?.getAppInfo)&&
    !document.querySelector('.app-loading')&&document.documentElement.dataset.interfaceStyle===${q(value)}`);
  await fixture.bind();
  await waitFor(fixture.renderer, "!document.querySelector('.settings-workspace')");
}

async function selectSession(id) {
  fixture.setStage(`select-session-${id}`);
  if (!await fixture.renderer.evaluate("Boolean(document.querySelector('.app-body:not([hidden]) .chat-view'))")) await surface("conversation");
  if (!await fixture.renderer.evaluate("Boolean(document.querySelector('.app-body:not([hidden]) .sidebar-host:not([hidden])'))"))
    await fixture.click("[...document.querySelectorAll('.app-topbar button,.orbit-workspace-header button')].find(e=>/^(展开会话栏|Expand session sidebar)$/.test(e.getAttribute('aria-label')||''))");
  const row = `[data-session-id="${id}"] .session-row`;
  if (!await fixture.renderer.evaluate(`Boolean(document.querySelector(${q(row)}))`)) {
    const collapsed = "document.querySelector('.session-group__header[aria-expanded=false]')";
    if (await fixture.renderer.evaluate(`Boolean(${collapsed})`)) await fixture.click(collapsed);
    const showAll = "document.querySelector('.session-group__show-all[aria-expanded=false]')";
    if (await fixture.renderer.evaluate(`Boolean(${showAll})`)) await fixture.click(showAll);
  }
  await waitFor(fixture.renderer, `Boolean(document.querySelector(${q(row)}))`);
  await fixture.click(`document.querySelector(${q(row)})`);
  await waitFor(fixture.renderer, `Boolean(document.querySelector(${q(`${row}.session-row--selected`)}))&&Boolean(document.querySelector('.composer textarea'))`);
  if (await fixture.renderer.evaluate("Boolean(document.querySelector('.app-body[data-sidebar-drawer=true] .sidebar-host:not([hidden])'))"))
    await fixture.click("[...document.querySelectorAll('.app-topbar button,.orbit-workspace-header button')].find(e=>/^(收起会话栏|Collapse session sidebar)$/.test(e.getAttribute('aria-label')||''))");
  await waitFor(fixture.renderer, "Boolean(document.querySelector('.app-body:not([hidden]) .composer textarea')?.getClientRects().length)&&!document.querySelector('.workbench-drawer-scrim')");
}

async function checkGeometry(label) {
  const state = await fixture.renderer.evaluate(`(()=>{
    const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';
    const important=[...document.querySelectorAll('[data-testid="agent-team-controls"],[data-testid="task-scheduler"],.agent-team-editor,.composer,.settings-content__header')].filter(visible);
    const boxes=important.map(e=>{const r=e.getBoundingClientRect();return{class:e.className,testId:e.dataset.testid,left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height,scroll:e.scrollWidth,client:e.clientWidth}});
    return{viewport:{width:innerWidth,height:innerHeight},body:{scroll:document.body.scrollWidth,client:document.documentElement.clientWidth},boxes};
  })()`);
  assert.ok(state.body.scroll <= state.body.client + 1, `${label}: page horizontally overflows: ${q(state)}`);
  for (const box of state.boxes) {
    assert.ok(box.width > 0 && box.left >= -1 && box.right <= state.viewport.width + 1, `${label}: control escapes viewport: ${q(box)}`);
    assert.ok(box.scroll <= box.client + 1, `${label}: control content overflows horizontally: ${q(box)}`);
  }
  fixture.checks.push({ name: "layout-geometry", label, ...state });
  return state;
}

async function checkSolid(value, mode) {
  const state = await fixture.renderer.evaluate(`(()=>{const root=document.documentElement;
    const current=getComputedStyle(root),body=getComputedStyle(document.body),main=document.querySelector('main.chat-view');
    const backgrounds=[...document.querySelectorAll('.workbench-field,.orbit-backdrop,.image-studio-background,.image-studio-empty-background canvas')].map(e=>({class:e.className,visible:e.getClientRects().length>0}));
    return{style:root.dataset.interfaceStyle,mode:root.dataset.theme,background:current.getPropertyValue('--bg').trim(),body:body.backgroundColor,
      main:main?getComputedStyle(main).backgroundColor:null,backgrounds,canvases:[...document.querySelectorAll('canvas')].filter(e=>e.getClientRects().length).map(e=>e.className)};
  })()`);
  assert.equal(state.style, value); assert.equal(state.mode, mode);
  const expected = value === "liangyi" ? mode === "day" ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)"
    : mode === "day" ? "rgb(255, 241, 247)" : "rgb(16, 6, 25)";
  assert.equal(state.body, expected, `${value}/${mode}: body must use the requested opaque flat theme`);
  assert.ok(!state.backgrounds.some((item) => item.visible), `${value}/${mode}: dynamic backdrop remains mounted and visible`);
  fixture.checks.push({ name: "solid-background", expected, ...state });
}

async function surface(value) {
  await fixture.click(`document.querySelector('[data-surface-action="${value}"]')`);
  await waitFor(fixture.renderer, value === "conversation"
    ? "Boolean(document.querySelector('.app-body:not([hidden]) .chat-view'))"
    : `Boolean(document.querySelector('[data-app-surface="${value}"]:not([hidden]) ${value === "image-studio" ? ".image-studio:not(.image-studio--loading)" : "main"}'))`);
}

async function imageSurface(value, mode) {
  await surface("image-studio");
  await checkGeometry(`${value}-${mode}-image`);
  if (value === "liangyi" || value === "meizi") await checkSolid(value, mode);
  if (value === "orbit") {
    const material = await fixture.renderer.evaluate(`(()=>{
      const e=document.querySelector('[data-inspira-card="empty"]'),s=getComputedStyle(e);
      return{image:s.backgroundImage,color:s.backgroundColor,filter:s.backdropFilter,material:s.getPropertyValue('--om-card-material').trim(),accent:s.getPropertyValue('--orbit-accent').trim()};
    })()`);
    assert.ok(material.material.length > 50, "The empty canvas card must inherit the current reflective material");
    assert.equal(material.filter, "none");
    assert.ok(!/#c5f6ff|#c9c4ff|rgb\(197, 246, 255\)|rgb\(201, 196, 255\)/i.test(material.image), "Retired ice glass palette remains on the image card");
    fixture.checks.push({ name: "orbit-image-reflective-material", mode, ...material });
  }
  await fixture.capture(`${value}-${mode}-image`);
  await surface("conversation");
}

async function checkWorkflow(label) {
  const data = await fixture.renderer.evaluate(`(()=>{
    const visible=e=>e.getClientRects().length&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
    const candidates=[...document.querySelectorAll('.activity-row__outcome,.workflow-tool-status')].filter(e=>visible(e)&&/^(成功|完成|失败|运行中|Success|Completed|Failed|Running)(?:$|\\s|·)/i.test(e.textContent.trim()));
    const badges=candidates.map(e=>{const r=e.getBoundingClientRect(),text=e.textContent.trim(),walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);let node;const rects=[];
      while(node=walker.nextNode()){for(let i=0;i<node.textContent.length;i++){if(!node.textContent[i].trim())continue;const range=document.createRange();range.setStart(node,i);range.setEnd(node,i+1);const c=range.getBoundingClientRect();rects.push({text:node.textContent[i],top:c.top,left:c.left,width:c.width,height:c.height})}}
      const style=getComputedStyle(e);return{text,width:r.width,height:r.height,top:r.top,whiteSpace:style.whiteSpace,flexShrink:style.flexShrink,rects};});
    const steps=[...document.querySelectorAll('.workflow-live .activity-row')].filter(visible).map(e=>{const r=e.getBoundingClientRect(),title=e.children[1]?.getBoundingClientRect(),meta=e.querySelector('.activity-row__meta')?.getBoundingClientRect();return{class:e.className,width:r.width,height:r.height,top:r.top,bottom:r.bottom,directChildren:e.children.length,titleWidth:title?.width,metaWidth:meta?.width,text:e.textContent.trim().slice(0,80)}});
    const headers=[...document.querySelectorAll('.tool-call > .ai-element-header')].filter(visible).map(e=>{const r=e.getBoundingClientRect();return{width:r.width,height:r.height,text:e.textContent.trim().slice(0,100)}});
    const successes=[...document.querySelectorAll('.workflow-live .activity-row__outcome[data-outcome-status=success]')].filter(visible).map(e=>{
      const row=e.closest('.activity-row'),duration=row?.querySelector('.activity-row__duration');
      return{text:e.textContent.trim(),duration:duration?.textContent.trim(),characters:badges.find(b=>b.text===e.textContent.trim())?.rects};
    });
    return{badges,steps,headers,successes,locale:document.documentElement.lang,viewport:{width:innerWidth,height:innerHeight}};
  })()`);
  assert.ok(data.badges.length > 0, `${label}: expected real tool success badges`);
  assert.ok(data.successes.length > 0, `${label}: expected an actual tool outcome with success status`);
  for (const success of data.successes) {
    assert.ok(success.duration, `${label}: actual successful tool row must display its duration`);
    if (data.locale.startsWith("zh")) {
      assert.equal(success.text, "成功");
      const characters = success.characters.filter((item) => item.text === "成" || item.text === "功");
      assert.equal(characters.length, 2);
      assert.ok(Math.abs(characters[0].top - characters[1].top) <= 2, `${label}: 成功 characters must occupy the same line`);
    }
  }
  for (const badge of data.badges) {
    assert.ok(badge.width >= 18, `${label}: status badge is squeezed`);
    assert.ok(badge.rects.length > 0);
    assert.ok(Math.max(...badge.rects.map((item) => item.top)) - Math.min(...badge.rects.map((item) => item.top)) <= 2,
      `${label}: status characters wrap vertically: ${q(badge)}`);
  }
  assert.ok(data.steps.length > 0, `${label}: expected real activity rows`);
  assert.ok(data.headers.length > 0, `${label}: expected actual AI Elements tool headers`);
  for (const step of data.steps) {
    assert.equal(step.directChildren, 3, `${label}: receipt metadata must occupy one grid cell`);
    assert.ok(step.width >= Math.min(260, data.viewport.width * 0.3), `${label}: workflow content is squeezed: ${q(step)}`);
    assert.ok(step.titleWidth >= Math.min(100, step.width * 0.25), `${label}: actual title width is squeezed: ${q(step)}`);
    assert.ok(step.height <= 52, `${label}: collapsed receipt has excessive vertical whitespace: ${q(step)}`);
  }
  for (const header of data.headers) assert.ok(header.height <= 52, `${label}: tool header has excessive whitespace: ${q(header)}`);
  fixture.checks.push({ name: "workflow-status-and-density", label, ...data });
  return data;
}

async function captureWorkflowSuccess(label) {
  const row = "document.querySelector('.workflow-live .activity-row__outcome[data-outcome-status=success]')?.closest('.activity-row')";
  await fixture.renderer.evaluate(`${row}?.scrollIntoView({block:'center',inline:'nearest'})`);
  const state = await fixture.renderer.evaluate(`(()=>{const row=${row},e=row?.querySelector('.activity-row__outcome'),duration=row?.querySelector('.activity-row__duration');
    if(!row||!e||!duration)return null;const r=row.getBoundingClientRect(),walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT),characters=[];let n;
    while(n=walker.nextNode())for(let i=0;i<n.textContent.length;i++)if(/[成功]/.test(n.textContent[i])){const range=document.createRange();range.setStart(n,i);range.setEnd(n,i+1);characters.push({text:n.textContent[i],top:range.getBoundingClientRect().top})}
    return{text:e.textContent.trim(),duration:duration.textContent.trim(),characters,top:r.top,bottom:r.bottom,viewport:innerHeight};})()`);
  assert.ok(state && state.text === "成功" && state.duration, `${label}: screenshot must contain a genuine 成功 row with duration`);
  assert.equal(state.characters.length, 2);
  assert.ok(Math.abs(state.characters[0].top-state.characters[1].top)<=2);
  assert.ok(state.top >= 0 && state.bottom <= state.viewport, `${label}: actual successful row is outside screenshot viewport`);
  fixture.checks.push({ name: "successful-row-screenshot", label, ...state });
  await fixture.capture(label);
  return state;
}

async function menuKeyboardProbe(label) {
  const read = () => fixture.renderer.evaluate(`(()=>{const active=document.activeElement,panel=${element("reasoning-menu-panel")};
    return{active:{tag:active?.tagName,id:active?.dataset.testid,text:active?.textContent?.trim().slice(0,60)},panel:panel?{visibility:getComputedStyle(panel).visibility,display:getComputedStyle(panel).display}:null,focus:document.hasFocus()}})()`);
  await fixture.click(element("reasoning-menu-trigger"));
  await waitFor(fixture.renderer, `Boolean(${element("reasoning-menu-panel")})`);
  const opened = await read();
  await sleep(150);
  const settled = await read();
  await fixture.key("ArrowDown", "ArrowDown", 40);
  const afterArrow = await read();
  await fixture.renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: "\r", unmodifiedText: "\r" });
  await fixture.renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await sleep(100);
  const afterEnter = await read();
  fixture.checks.push({ name: "reasoning-keyboard-focus", label, opened, settled, afterArrow, afterEnter });
  await fixture.capture(label);
  assert.ok(!afterEnter.panel, `${label}: real keyboard selection did not close menu: ${q({opened,settled,afterArrow,afterEnter})}`);
}

async function begin(id, text) {
  await selectSession(id);
  const previous = await fixture.renderer.evaluate(`window.mingshen.getSessionRunState(${q(id)})`);
  const previousSeq = await fixture.renderer.evaluate(`window.mingshen.getSessionMessages(${q(id)}).then(messages=>messages.reduce((maximum,m)=>Math.max(maximum,m.seq),0))`);
  await fixture.fill("document.querySelector('.composer textarea')", text);
  await fixture.click(element("chat-composer-send"));
  await waitFor(fixture.renderer, `window.mingshen.getSessionRunState(${q(id)}).then(state=>Boolean(state?.runId)&&state.runId!==${q(previous?.runId ?? null)})`);
  const run = await fixture.renderer.evaluate(`window.mingshen.getSessionRunState(${q(id)})`);
  return { ...run, previousSeq };
}

async function completed(id, runId, previousSeq) {
  await waitFor(fixture.renderer, `window.mingshen.getSessionRunState(${q(id)}).then(state=>state?.runId===${q(runId)}&&state.status==='completed'&&Boolean(state.completedAt))`, 60_000);
  await waitFor(fixture.renderer, `window.mingshen.getSessionMessages(${q(id)}).then(messages=>messages.some(m=>m.role==='assistant'&&m.seq>${previousSeq}&&JSON.stringify(m).includes(${q(`${marker}_COMPLETED`)})))`, 60_000);
  await sleep(200);
}

async function send(id, text) {
  const run = await begin(id, text);
  await completed(id, run.runId, run.previousSeq);
  return run;
}

async function listProfileFiles() {
  const files = [];
  const pending = [fixture.profile];
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else files.push(path);
    }
  }
  return files;
}

async function freshProfileSchemaProbe() {
  assert.equal(process.env.MSH_1392_DESKTOP_RESUME_RECEIPT, undefined);
  assert.ok(fixture.profile.startsWith(fixture.temporary));
  const databasePath = join(fixture.profile, "mingshen.db");
  const database = new DatabaseSync(databasePath, { readOnly: true });
  let userVersion;
  let tables;
  try {
    userVersion = database.prepare("pragma user_version").get()?.user_version;
    tables = database
      .prepare("select name from sqlite_master where type = 'table' order by name")
      .all()
      .map((row) => row.name);
  } finally {
    database.close();
  }
  assert.equal(userVersion, 13, "A fresh 1.4.00 profile must create schema 13");
  for (const table of ACCEPTANCE_SCHEMA_TABLES)
    assert.ok(tables.includes(table), `Schema 13 is missing ${table}`);
  const backups = (await listProfileFiles()).filter((path) =>
    path.toLowerCase().includes(".pre-v13-backup-"),
  );
  assert.deepEqual(backups, [], "A fresh schema 13 profile must not create an upgrade backup");
  const receipt = {
    name: "schema-13-fresh-profile",
    success: true,
    databasePath,
    userVersion,
    tables,
    upgradeBackups: backups,
  };
  fixture.checks.push(receipt);
  return receipt;
}

async function createSyntheticAttachmentFixture() {
  const width = 768;
  const height = 768;
  const channels = 3;
  const pixels = Buffer.alloc(width * height * channels);
  let state = 0x6d2b79f5;
  for (let index = 0; index < pixels.length; index++) {
    state = (state ^ (state << 13)) >>> 0;
    state = (state ^ (state >>> 17)) >>> 0;
    state = (state ^ (state << 5)) >>> 0;
    pixels[index] = state & 0xff;
  }
  const png = await sharp(pixels, { raw: { width, height, channels } })
    .png({ compressionLevel: 6, palette: false })
    .toBuffer();
  const dataUrl = `data:image/png;base64,${png.toString("base64")}`;
  const serializedBytes = Buffer.byteLength(
    JSON.stringify([
      {
        type: "text",
        text: JSON.stringify([
          { type: "text", text: attachmentOriginalText },
          {
            type: "attachment",
            attachment: {
              kind: "image",
              size: 385504,
              dataUrl,
            },
          },
        ]),
      },
    ]),
  );
  assert.ok(serializedBytes > 2 * 1024 * 1024,
    "The synthetic legacy attachment record must exercise the large-message path");
  assert.ok(serializedBytes < 3.5 * 1024 * 1024,
    "The synthetic attachment record must remain below the local fixture request bound");
  return {
    dataUrl,
    png,
    sha256: createHash("sha256").update(png).digest("hex"),
    serializedBytes,
  };
}

async function insertAttachmentHistoryFixtures() {
  assert.ok(attachmentFixture, "The acceptance attachment fixture was not created");
  assert.equal(attachmentHistoryEvidence, null, "Attachment history must be seeded only once");
  const databasePath = join(fixture.profile, "mingshen.db");
  const database = new DatabaseSync(databasePath);
  const attachmentMessageId = randomUUID();
  const negativeMessageId = randomUUID();
  const createdAt = new Date().toISOString();
  const attachmentPartsJson = JSON.stringify([{
    type: "text",
    text: JSON.stringify([
      { type: "text", text: attachmentOriginalText },
      {
        type: "attachment",
        attachment: {
          kind: "image",
          size: 385504,
          dataUrl: attachmentFixture.dataUrl,
        },
      },
    ]),
  }]);
  const negativePartsJson = JSON.stringify([
    { type: "text", text: attachmentNegativeText },
  ]);
  assert.equal(Buffer.byteLength(attachmentPartsJson), attachmentFixture.serializedBytes);
  let transactionOpen = false;
  try {
    database.exec("pragma busy_timeout = 5000");
    database.exec("pragma foreign_keys = on");
    database.exec("begin immediate");
    transactionOpen = true;
    const nextSeqFor = (sessionId) =>
      Number(database.prepare(
        "select coalesce(max(seq), 0) + 1 as seq from messages where session_id = ?",
      ).get(sessionId)?.seq);
    const insert = database.prepare(
      "insert into messages (id, session_id, seq, role, parts_json, created_at) values (?, ?, ?, ?, ?, ?)",
    );
    const attachmentSessionId = sessions["attachment-edit"].id;
    const negativeSessionId = sessions["attachment-json-text"].id;
    insert.run(
      attachmentMessageId,
      attachmentSessionId,
      nextSeqFor(attachmentSessionId),
      "user",
      attachmentPartsJson,
      createdAt,
    );
    insert.run(
      negativeMessageId,
      negativeSessionId,
      nextSeqFor(negativeSessionId),
      "user",
      negativePartsJson,
      createdAt,
    );
    const updateSession = database.prepare(
      "update sessions set updated_at = ?, last_opened_at = ? where id = ?",
    );
    updateSession.run(createdAt, createdAt, attachmentSessionId);
    updateSession.run(createdAt, createdAt, negativeSessionId);
    const storedBytes = Number(database.prepare(
      "select octet_length(parts_json) as bytes from messages where id = ?",
    ).get(attachmentMessageId)?.bytes);
    assert.equal(storedBytes, Buffer.byteLength(attachmentPartsJson));
    database.exec("commit");
    transactionOpen = false;
    attachmentHistoryEvidence = {
      attachmentMessageId,
      negativeMessageId,
      sourceRecordBytes: storedBytes,
      imageBytes: attachmentFixture.png.length,
      imageSha256: attachmentFixture.sha256,
      legacySizeMismatch: 385504 !== attachmentFixture.png.length,
    };
    return attachmentHistoryEvidence;
  } catch (error) {
    if (transactionOpen) {
      try {
        database.exec("rollback");
      } catch {
        // Keep the original seeding failure.
      }
    }
    throw error;
  } finally {
    database.close();
  }
}

async function waitForAttachmentRequestEvidence() {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (attachmentRequestEvidence) return attachmentRequestEvidence;
    await sleep(100);
  }
  assert.fail("The rewritten attachment message never reached the synthetic provider");
}

async function captureAcceptanceImage(label) {
  const capture = await fixture.capture(label);
  const decoded = await sharp(await readFile(capture.path))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixelData = {
    data: new Uint8Array(decoded.data),
    width: decoded.info.width,
    height: decoded.info.height,
    channels: decoded.info.channels,
  };
  const summary = summarizeRgba(
    pixelData.data,
    pixelData.width,
    pixelData.height,
    pixelData.channels,
  );
  assert.equal(summary.width, capture.viewport.width);
  assert.equal(summary.height, capture.viewport.height);
  assert.ok(summary.nonTransparentRatio >= 0.999, `${label}: screenshot became transparent`);
  assert.ok(summary.luminanceRange >= 0.02, `${label}: screenshot has no visible luminance contrast`);
  assert.ok(summary.colorBuckets >= 4, `${label}: screenshot contains too few rendered colors`);
  const receipt = { ...capture, success: true, pixelSummary: summary };
  fixture.checks.push({ name: "acceptance-pixels", label, ...receipt });
  return { receipt, pixels: pixelData, summary };
}

async function measureFrameIntervals(label) {
  const values = await fixture.renderer.evaluate(`(async()=>{
    const intervals=[];let previous=performance.now();
    for(let index=0;index<120;index++)await new Promise(done=>requestAnimationFrame(now=>{
      intervals.push(now-previous);previous=now;done();}));
    return intervals;})()`);
  const summary = summarizeDistribution(values);
  assert.equal(summary.count, 120);
  assert.ok(summary.p50 > 0 && summary.p50 < 250, `${label}: median frame interval is outside the diagnostic bound`);
  fixture.checks.push({ name: "frame-intervals", label, summary, boundary: "Diagnostic requestAnimationFrame sampling; not a guaranteed display frame-rate certification." });
  return summary;
}

async function measureLongTasks(label) {
  const values = await fixture.renderer.evaluate(`(async()=>new Promise(done=>{
    const entries=[];let observer;
    try{observer=new PerformanceObserver(list=>entries.push(...list.getEntries().map(entry=>({startTime:entry.startTime,duration:entry.duration}))));
      observer.observe({type:"longtask",buffered:true});}catch(error){done({supported:false,error:String(error),entries:[]});return;}
    setTimeout(()=>{observer.disconnect();done({supported:true,entries});},300);}))()`);
  const durations = values.entries.map((entry) => entry.duration);
  const summary = summarizeDistribution(durations);
  fixture.checks.push({ name: "long-task-observation", label, supported: values.supported, entries: values.entries, summary });
  return { ...values, summary };
}

async function memoryProbe(label) {
  const metrics = await fixture.main.evaluate(`process.getBuiltinModule('module')
    .createRequire(${q(resolve("apps/desktop/package.json"))})('electron').app.getAppMetrics()`);
  const summary = summarizeAppMetrics(metrics);
  fixture.checks.push({ name: "electron-app-metrics", label, raw: metrics, summary });
  return summary;
}

async function setOwnedWindowVisible(visible) {
  const url = await fixture.renderer.evaluate("location.href");
  return fixture.main.evaluate(`(()=>{
    const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${q(resolve("apps/desktop/package.json"))})('electron');
    const windows=BrowserWindow.getAllWindows().filter(window=>!window.isDestroyed()&&window.webContents.getURL()===${q(url)});
    if(windows.length!==1)throw new Error('Background probe requires one exact owned renderer');
    const ownedWindow=windows[0];
    if(${visible}){ownedWindow.restore();ownedWindow.show();ownedWindow.focus();}else ownedWindow.hide();
    return{windowId:ownedWindow.id,visible:ownedWindow.isVisible(),focused:ownedWindow.isFocused()};
  })()`);
}

async function backgroundLifecycleProbe(style, label) {
  if (!["simple", "orbit"].includes(style)) return null;
  await waitFor(fixture.renderer, "Boolean(document.querySelector('.workbench-field[data-backdrop]'))");
  const read = () =>
    fixture.renderer.evaluate(`(()=>{const field=document.querySelector('.workbench-field[data-backdrop]');
      return{hidden:document.hidden,visibility:document.visibilityState,state:field?.dataset.flowState,reason:field?.dataset.flowReason,
        powerSource:field?.dataset.flowPowerSource,backdrop:field?.dataset.backdrop};})()`);
  const before = await read();
  assert.equal(before.hidden, false);
  let hidden;
  let shown;
  try {
    await setOwnedWindowVisible(false);
    await waitFor(
      fixture.renderer,
      "document.hidden===true&&document.querySelector('.workbench-field[data-backdrop]')?.dataset.flowState==='economy'",
    );
    hidden = await read();
    assert.equal(hidden.visibility, "hidden");
    assert.equal(hidden.state, "economy");
    if (style === "simple") assert.match(hidden.reason ?? "", /(?:^|,)hidden(?:,|$)/);
  } finally {
    await setOwnedWindowVisible(true);
    await waitFor(fixture.renderer, "document.hidden===false");
  }
  shown = await read();
  assert.equal(shown.visibility, "visible");
  if (style === "simple") assert.doesNotMatch(shown.reason ?? "", /(?:^|,)hidden(?:,|$)/);
  const receipt = {
    name: "background-lifecycle",
    success: true,
    label,
    style,
    before,
    hidden,
    shown,
    boundary: "Actual BrowserWindow hide/show and renderer visibility events; not a visibility override or animation-clock override.",
  };
  fixture.checks.push(receipt);
  return receipt;
}

async function filePreviewAcceptance() {
  fixture.setStage("file-preview-render-scroll");
  await fixture.resize("file-preview-wide", 1440, 900);
  await send(sessions.preview.id, `${marker}_FILE_PREVIEW: open the bounded long local previews.`);
  if (!await fixture.renderer.evaluate("Boolean(document.querySelector('.workspace-panel'))")) {
    await fixture.click(
      "[...document.querySelectorAll('button')].find(button=>" +
        "/^(打开工作区|Open workspace)$/.test(button.getAttribute('aria-label')||''))",
    );
  }
  await waitFor(fixture.renderer, "Boolean(document.querySelector('.workspace-panel'))");
  await waitFor(
    fixture.renderer,
    `Boolean(document.querySelector('[data-mingshen-file="v1400-long-preview.md"]'))`,
  );
  await fixture.click(`document.querySelector('[data-mingshen-file="v1400-long-preview.md"]')`);
  await waitFor(
    fixture.renderer,
    "Boolean(document.querySelector('.workspace-preview[data-preview-kind=markdown] .workspace-preview__reading'))",
  );
  const markdown = await fixture.renderer.evaluate(`(async()=>{
    const reading=document.querySelector('.workspace-preview__reading');
    const body=document.querySelector('.workspace-preview__body');
    if(!reading||!body)throw new Error('Markdown preview did not render');
    const before={text:reading.innerText,scrollTop:body.scrollTop,scrollHeight:body.scrollHeight,clientHeight:body.clientHeight};
    body.scrollTop=body.scrollHeight;
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    return{before,after:{scrollTop:body.scrollTop,scrollHeight:body.scrollHeight,clientHeight:body.clientHeight}};
  })()`);
  assert.match(markdown.before.text, /V1400_PREVIEW_END/);
  assert.ok(markdown.before.scrollHeight > markdown.before.clientHeight, "Long Markdown preview did not become scrollable");
  assert.ok(markdown.after.scrollTop > 0, "Long Markdown preview did not scroll");
  const markdownCapture = await captureAcceptanceImage("v1400-long-markdown-bottom");
  await fixture.click(`document.querySelector('[data-mingshen-file="v1400-preview.html"]')`);
  await waitFor(
    fixture.renderer,
    "Boolean(document.querySelector('.workspace-preview[data-preview-kind=html] iframe'))",
  );
  const html = await fixture.renderer.evaluate(`(()=>{
    const preview=document.querySelector('.workspace-preview[data-preview-kind=html]');
    const frame=preview?.querySelector('iframe');
    if(!frame)throw new Error('HTML preview iframe did not render');
    const rect=frame.getBoundingClientRect();
    return{sandbox:frame.getAttribute('sandbox'),srcDoc:frame.getAttribute('srcdoc'),rect:{width:rect.width,height:rect.height,top:rect.top,bottom:rect.bottom}};
  })()`);
  assert.equal(html.sandbox, "");
  assert.match(html.srcDoc ?? "", /V1400_HTML_PREVIEW/);
  assert.ok(html.rect.width > 0 && html.rect.height >= 240);
  const htmlCapture = await captureAcceptanceImage("v1400-html-preview");
  await fixture.click(`[...document.querySelectorAll('.workspace-panel__header > button[aria-label]')]
    .find(button=>/关闭工作区|Close workspace/.test(button.getAttribute('aria-label')||''))`);
  await waitFor(fixture.renderer, "document.querySelector('.inspector-host')?.hidden===true");
  const receipt = {
    name: "file-preview-render-scroll",
    success: true,
    markdown: { ...markdown, capture: markdownCapture.receipt },
    html: { ...html, capture: htmlCapture.receipt },
  };
  fixture.checks.push(receipt);
  return receipt;
}

async function attachmentEditAcceptance() {
  assert.ok(attachmentFixture, "The attachment acceptance fixture is unavailable");
  assert.ok(attachmentHistoryEvidence, "The attachment history fixture was not seeded");
  fixture.setStage("attachment-edit-history");
  await fixture.resize("attachment-edit-wide", 1440, 900);
  const sessionId = sessions["attachment-edit"].id;
  const negativeSessionId = sessions["attachment-json-text"].id;
  const articleSelector = `.message--user[data-message-id="${attachmentHistoryEvidence.attachmentMessageId}"]`;
  const contentExpression =
    `document.querySelector(${q(articleSelector)})?.querySelector('.message__content')?.innerText.trim()`;
  await selectSession(sessionId);
  await waitFor(fixture.renderer,
    `${contentExpression}===${q(attachmentOriginalText)}`);
  await fixture.renderer.evaluate(
    `document.querySelector(${q(articleSelector)})?.scrollIntoView({block:'center',inline:'nearest'})`,
  );
  await waitFor(fixture.renderer,
    `document.querySelector(${q(`${articleSelector} .message-attachment__preview`)})?.dataset.loadState==='loaded'`,
    60_000);
  const before = await fixture.renderer.evaluate(`(()=>{
    const article=document.querySelector(${q(articleSelector)});
    const content=article?.querySelector('.message__content');
    const attachments=article?.querySelector('.message-attachments');
    const visible=article?.innerText??'';
    const actions=[...(article?.querySelectorAll('.message-action')??[])];
    const edit=actions.find(button=>/^(修改消息|Edit message)$/.test(button.getAttribute('aria-label')??''));
    const retry=actions.find(button=>/^(重试消息|Retry message)$/.test(button.getAttribute('aria-label')??''));
    const attachmentCount=attachments?.querySelectorAll('.message-attachment').length??0;
    const previewLoadedCount=attachments?.querySelectorAll('.message-attachment__preview[data-load-state=loaded]').length??0;
    return{
      textAttachmentSeparated:Boolean(content&&attachments)&&content.innerText.trim()===${q(attachmentOriginalText)},
      attachmentCount,
      previewLoadedCount,
      rawPayloadHidden:!/data:[^\\s]+;base64,/i.test(visible)&&!/"type"\\s*:\\s*"attachment"/i.test(visible)&&!/[A-Za-z0-9+/]{512,}={0,2}/.test(visible),
      editActionEnabled:Boolean(edit&&!edit.disabled),
      retryActionEnabled:Boolean(retry&&!retry.disabled),
   };})()`);
  assert.equal(before.textAttachmentSeparated, true, "Legacy attachment text was not rendered separately");
  assert.equal(before.attachmentCount, 1, "Legacy attachment did not render as one attachment");
  assert.equal(before.previewLoadedCount, 1, "Legacy attachment preview did not load");
  assert.equal(before.rawPayloadHidden, true, "The page exposed serialized attachment JSON or Base64");
  assert.equal(before.editActionEnabled, true, "The loaded attachment message cannot be edited");
  assert.equal(before.retryActionEnabled, true, "The loaded attachment message cannot be retried");
  assert.ok(attachmentHistoryEvidence.sourceRecordBytes > 2 * 1024 * 1024);
  assert.equal(attachmentHistoryEvidence.legacySizeMismatch, true);
  await fixture.capture("attachment-edit-history");

  await fixture.click(`(()=>{const article=document.querySelector(${q(articleSelector)});
    return [...(article?.querySelectorAll('.message-action')??[])].find(button=>
      /^(修改消息|Edit message)$/.test(button.getAttribute('aria-label')??''));})()`);
  const editorSelector = `${articleSelector} .user-message-editor`;
  await waitFor(fixture.renderer, `Boolean(document.querySelector(${q(editorSelector)}))`);
  await waitFor(fixture.renderer,
    `document.querySelector(${q(`${editorSelector} .message-attachment__preview`)})?.dataset.loadState==='loaded'`,
    60_000);
  const editor = await fixture.renderer.evaluate(`(()=>{
    const root=document.querySelector(${q(editorSelector)});
    const text=root?.querySelector('textarea')?.value??'';
    const visible=root?.innerText??'';
    const save=[...(root?.querySelectorAll('.user-message-editor__actions button')??[])].find(button=>
      /^(保存并发送|Save and send)$/.test(button.textContent.trim()));
    return{
      textMatchesOriginal:text===${q(attachmentOriginalText)},
      attachmentCount:root?.querySelectorAll('.message-attachment').length??0,
      previewLoadedCount:root?.querySelectorAll('.message-attachment__preview[data-load-state=loaded]').length??0,
      retainedNotice:/(原附件会保留并随本次重发|original attachments will be kept and resent)/i.test(visible),
      rawPayloadHidden:!/data:[^\\s]+;base64,/i.test(visible)&&!/[A-Za-z0-9+/]{512,}={0,2}/.test(visible),
      saveActionEnabled:Boolean(save&&!save.disabled),
    };})()`);
  assert.equal(editor.textMatchesOriginal, true, "The editor did not start with the original message text");
  assert.equal(editor.attachmentCount, 1, "The editor did not retain exactly one original attachment");
  assert.equal(editor.previewLoadedCount, 1, "The editor attachment preview did not load");
  assert.equal(editor.retainedNotice, true, "The editor did not disclose attachment retention");
  assert.equal(editor.rawPayloadHidden, true, "The editor exposed serialized attachment JSON or Base64");
  assert.equal(editor.saveActionEnabled, true, "The edit-and-send action is disabled");
  await fixture.capture("attachment-edit-editor");

  const previousSeq = await fixture.renderer.evaluate(
    `window.mingshen.getSessionMessages(${q(sessionId)}).then(messages=>messages.reduce((maximum,message)=>Math.max(maximum,message.seq),0))`,
  );
  await fixture.fill(`document.querySelector(${q(`${editorSelector} textarea`)})`, attachmentRewrittenText);
  await waitFor(fixture.renderer, `(()=>{const root=document.querySelector(${q(editorSelector)});
    return [...(root?.querySelectorAll('.user-message-editor__actions button')??[])]
      .some(button=>/^(保存并发送|Save and send)$/.test(button.textContent.trim())&&!button.disabled);})()`);
  await fixture.click(`(()=>{const root=document.querySelector(${q(editorSelector)});
    return [...(root?.querySelectorAll('.user-message-editor__actions button')??[])]
      .find(button=>/^(保存并发送|Save and send)$/.test(button.textContent.trim()));})()`);
  const request = await waitForAttachmentRequestEvidence();
  await waitFor(fixture.renderer,
    `window.mingshen.getSessionMessages(${q(sessionId)}).then(messages=>messages.some(message=>
      message.role==='assistant'&&message.seq>${previousSeq}&&
      JSON.stringify(message).includes(${q(`${marker}_ATTACHMENT_EDIT_COMPLETED`)})))`,
    60_000);
  await waitFor(fixture.renderer,
    `window.mingshen.getSessionRunState(${q(sessionId)}).then(state=>state?.status==='completed'&&Boolean(state.completedAt))`,
    60_000);
  const rewrittenArticleExpression =
    `[...document.querySelectorAll('.message--user[data-message-id]')].find(article=>
      article.querySelector('.message__content')?.innerText.trim()===${q(attachmentRewrittenText)})`;
  await waitFor(fixture.renderer, `Boolean(${rewrittenArticleExpression})`, 60_000);
  await fixture.renderer.evaluate(
    `${rewrittenArticleExpression}?.scrollIntoView({block:'center',inline:'nearest'})`,
  );
  await waitFor(fixture.renderer,
    `${rewrittenArticleExpression}?.querySelector('.message-attachment__preview')?.dataset.loadState==='loaded'`,
    60_000);
  const after = await fixture.renderer.evaluate(`(()=>{
    const rewritten=${rewrittenArticleExpression};
    const content=rewritten?.querySelector('.message__content');
    const attachments=rewritten?.querySelector('.message-attachments');
    const visible=rewritten?.innerText??'';
    const conversation=document.querySelector('.chat-view')?.innerText??'';
    const actions=[...(rewritten?.querySelectorAll('.message-action')??[])];
    const edit=actions.find(button=>/^(修改消息|Edit message)$/.test(button.getAttribute('aria-label')??''));
    const retry=actions.find(button=>/^(重试消息|Retry message)$/.test(button.getAttribute('aria-label')??''));
    return{
      rewrittenVisible:content?.innerText.trim()===${q(attachmentRewrittenText)},
      originalTextAbsent:!conversation.includes(${q(attachmentOriginalText)}),
      textAttachmentSeparated:Boolean(content&&attachments),
      attachmentCount:attachments?.querySelectorAll('.message-attachment').length??0,
      previewLoadedCount:attachments?.querySelectorAll('.message-attachment__preview[data-load-state=loaded]').length??0,
      rawPayloadHidden:!/data:[^\\s]+;base64,/i.test(visible)&&!/"type"\\s*:\\s*"attachment"/i.test(visible)&&!/[A-Za-z0-9+/]{512,}={0,2}/.test(visible),
      editActionEnabled:Boolean(edit&&!edit.disabled),
      retryActionEnabled:Boolean(retry&&!retry.disabled),
      assistantCompleted:[...document.querySelectorAll('.message--assistant')].some(message=>
        message.innerText.includes(${q(`${marker}_ATTACHMENT_EDIT_COMPLETED`)})),
      editorClosed:!document.querySelector(${q(editorSelector)}),
    };})()`);
  assert.equal(after.rewrittenVisible, true, "The rewritten message text did not replace the old text");
  assert.equal(after.originalTextAbsent, true, "The superseded message text remained visible");
  assert.equal(after.textAttachmentSeparated, true, "The rewritten text and attachment are not separate");
  assert.equal(after.attachmentCount, 1, "The rewritten message did not retain exactly one attachment");
  assert.equal(after.previewLoadedCount, 1, "The rewritten attachment preview did not load");
  assert.equal(after.rawPayloadHidden, true, "The rewritten message exposed serialized attachment JSON or Base64");
  assert.equal(after.editActionEnabled, true, "The rewritten attachment message cannot be edited again");
  assert.equal(after.retryActionEnabled, true, "The rewritten attachment message cannot be retried again");
  assert.equal(after.assistantCompleted, true, "The assistant response did not complete after the attachment rewrite");
  assert.equal(after.editorClosed, true, "The attachment editor did not close after sending");
  assert.equal(request.imageBytes, attachmentHistoryEvidence.imageBytes);
  assert.equal(request.imageSha256, attachmentHistoryEvidence.imageSha256);
  await fixture.capture("attachment-edit-rewritten");

  const negativeSelector = `.message--user[data-message-id="${attachmentHistoryEvidence.negativeMessageId}"]`;
  await selectSession(negativeSessionId);
  await waitFor(fixture.renderer,
    `document.querySelector(${q(`${negativeSelector} .message__content`)})?.innerText.trim()===${q(attachmentNegativeText)}`);
  const negative = await fixture.renderer.evaluate(`(()=>{
    const article=document.querySelector(${q(negativeSelector)});
    return{
      jsonVisibleAsText:article?.querySelector('.message__content')?.innerText.trim()===${q(attachmentNegativeText)},
      attachmentCount:article?.querySelectorAll('.message-attachments .message-attachment').length??0,
    };})()`);
  assert.equal(negative.jsonVisibleAsText, true, "Legacy attachment-shaped JSON text was not preserved as text");
  assert.equal(negative.attachmentCount, 0, "Legacy attachment-shaped JSON text was incorrectly converted to an attachment");
  await fixture.capture("attachment-shaped-json-text");

  const receipt = {
    name: "attachment-edit-history-and-rewrite",
    success: true,
    before: {
      textAttachmentSeparated: before.textAttachmentSeparated,
      attachmentCount: before.attachmentCount,
      previewLoadedCount: before.previewLoadedCount,
      rawPayloadHidden: before.rawPayloadHidden,
      editActionEnabled: before.editActionEnabled,
      retryActionEnabled: before.retryActionEnabled,
      sourceRecordBytes: attachmentHistoryEvidence.sourceRecordBytes,
      imageBytes: attachmentHistoryEvidence.imageBytes,
      imageSha256: attachmentHistoryEvidence.imageSha256,
      legacySizeMismatch: attachmentHistoryEvidence.legacySizeMismatch,
    },
    editor: {
      textMatchesOriginal: editor.textMatchesOriginal,
      attachmentCount: editor.attachmentCount,
      previewLoadedCount: editor.previewLoadedCount,
      retainedNotice: editor.retainedNotice,
      rawPayloadHidden: editor.rawPayloadHidden,
      saveActionEnabled: editor.saveActionEnabled,
    },
    after: {
      rewrittenVisible: after.rewrittenVisible,
      originalTextAbsent: after.originalTextAbsent,
      textAttachmentSeparated: after.textAttachmentSeparated,
      attachmentCount: after.attachmentCount,
      previewLoadedCount: after.previewLoadedCount,
      rawPayloadHidden: after.rawPayloadHidden,
      editActionEnabled: after.editActionEnabled,
      retryActionEnabled: after.retryActionEnabled,
      assistantCompleted: after.assistantCompleted,
      editorClosed: after.editorClosed,
    },
    negative: {
      jsonVisibleAsText: negative.jsonVisibleAsText,
      attachmentCount: negative.attachmentCount,
    },
    request: {
      textMatched: request.textMatched,
      originalTextAbsent: request.originalTextAbsent,
      inputImageCount: request.inputImageCount,
      imageBytes: request.imageBytes,
      imageSha256: request.imageSha256,
      imageSha256Matched: request.imageSha256Matched,
      pngInputImage: request.pngInputImage,
    },
  };
  fixture.checks.push(receipt);
  return receipt;
}

async function goalVerificationAcceptance() {
  const surface = await fixture.renderer.evaluate(`(()=>{
    const methods=['listGoals','getGoal','createGoal','setGoalStatus'];
    return{
      api:methods.every(name=>typeof window.mingshen?.[name]==='function'),
      missingApi:methods.filter(name=>typeof window.mingshen?.[name]!=='function'),
      trigger:Boolean(${element("goal-control-trigger")})
    };
  })()`);
  if (process.env.MSH_1400_GOAL_FIXTURE !== "1") {
    if (acceptanceMode) throw new Error("1.4 desktop acceptance cannot skip the real Goal fixture");
    const receipt = {
      ran: false,
      status: "skipped",
      reason: "Goal desktop interaction was not explicitly enabled.",
      surface,
      boundary:
        "Goal and verification desktop interaction is guarded by MSH_1400_GOAL_FIXTURE=1 and was not executed.",
    };
    fixture.checks.push({ name: "goal-and-verification", ...receipt });
    return receipt;
  }
  if (!surface.api && !surface.trigger) {
    if (acceptanceMode)
      throw new Error(`Goal API and Goal UI trigger are both absent from the acceptance build: ${q(surface)}`);
    const receipt = {
      ran: false,
      status: "skipped",
      reason: "Goal API and Goal UI trigger are both absent from this desktop build.",
      surface,
      boundary: "An absent optional Goal surface is recorded as skipped, never as a pass.",
    };
    fixture.checks.push({ name: "goal-and-verification", ...receipt });
    return receipt;
  }
  assert.ok(surface.api, `Goal UI is present but the API is incomplete: ${q(surface.missingApi)}`);
  assert.ok(surface.trigger, "Goal API is present but the Goal UI trigger is missing");
  fixture.setStage("goal-verification");
  await fixture.resize("goal-wide", 1440, 900);
  await selectSession(sessions.goal.id);
  await fixture.click(element("goal-control-trigger"));
  await waitFor(fixture.renderer, `Boolean(${element("goal-create")})`);
  await fixture.click(element("goal-create"));
  await waitFor(fixture.renderer, `Boolean(${element("goal-form")})`);
  await fixture.fill(element("goal-objective"), "Verify the deterministic command acceptance path.");
  await fixture.fill(element("goal-criterion"), "The verification command exits successfully.");
  await fixture.fill(element("goal-spec-command"), `node -e "process.stdout.write('verified')"`);
  await fixture.click(element("goal-save"));
  await waitFor(
    fixture.renderer,
    `${element("goal-select")}?.value&&!${element("goal-form")}`,
  );
  const goalId = await fixture.renderer.evaluate(`${element("goal-select")}.value`);
  if (await fixture.renderer.evaluate(`${element("goal-control-panel")}?.contains(document.activeElement)`))
    await fixture.click(element("goal-control-trigger"));
  const run = await send(
    sessions.goal.id,
    `${marker}_SINGLE: complete the selected command-verification goal.`,
  );
  await waitFor(
    fixture.renderer,
    `window.mingshen.getGoal(${q(sessions.goal.id)},${q(goalId)}).then(goal=>goal.goal.status==='delivered')`,
    60_000,
  );
  await waitFor(
    fixture.renderer,
    `Boolean(document.querySelector('[data-testid="workflow-verification-row"][data-status="passed"]'))`,
    60_000,
  );
  await waitFor(
    fixture.renderer,
    `Boolean(document.querySelector('[data-testid="goal-completion-receipt"][data-status="delivered"]'))`,
    60_000,
  );
  const state = await fixture.renderer.evaluate(`Promise.all([
    window.mingshen.getGoal(${q(sessions.goal.id)},${q(goalId)}),
    window.mingshen.getGoalCompletionDecision(${q(sessions.goal.id)},${q(run.runId)})
  ]).then(([goal,decision])=>({
    goalStatus:goal.goal.status,
    decisionStatus:decision?.deliveryStatus??null,
    coverage:decision?.mandatoryCriteria?.map(item=>({status:item.status}))??[],
    verification:[...document.querySelectorAll('[data-testid="workflow-verification-row"]')].map(row=>row.dataset.status),
    receipt:document.querySelector('[data-testid="goal-completion-receipt"]')?.textContent??""
  }))`);
  assert.equal(state.goalStatus, "delivered");
  assert.equal(state.decisionStatus, "delivered");
  assert.ok(state.verification.includes("passed"));
  assert.match(state.receipt, /VERIFIED/);
  await fixture.capture("goal-verification-delivered");
  const receipt = { ran: true, status: "passed", goalId, runId: run.runId, surface, state };
  fixture.checks.push({ name: "goal-and-verification", ...receipt });
  return receipt;
}

async function goalFormGeometry(label) {
  await fixture.click(element("goal-control-trigger"));
  await waitFor(fixture.renderer, `Boolean(${element("goal-create")})`);
  await fixture.click(element("goal-create"));
  await waitFor(fixture.renderer, `Boolean(${element("goal-form")})`);
  const state = await fixture.renderer.evaluate(`(()=>{
    const panel=${element("goal-control-panel")},form=${element("goal-form")};
    const rect=panel.getBoundingClientRect();
    return{viewport:{width:innerWidth,height:innerHeight},panel:{left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,width:rect.width,height:rect.height,scroll:panel.scrollWidth,client:panel.clientWidth},
      form:{scroll:form.scrollWidth,client:form.clientWidth},
      templates:['goal-template-goal','goal-template-plan','goal-template-auto'].map(id=>Boolean(document.querySelector('[data-testid="'+id+'"]'))),
      examples:Boolean(${element("goal-acceptance-examples")}),command:Boolean(${element("goal-spec-command")}),
      text:panel.innerText};
  })()`);
  assert.ok(state.panel.width > 0 && state.panel.left >= -1 && state.panel.right <= state.viewport.width + 1 &&
    state.panel.top >= -1 && state.panel.bottom <= state.viewport.height + 1,
    `${label}: Goal panel is outside the viewport: ${q(state.panel)}`);
  assert.ok(state.panel.scroll <= state.panel.client + 1 && state.form.scroll <= state.form.client + 1,
    `${label}: Goal panel overflows horizontally: ${q(state)}`);
  assert.ok(state.templates.every(Boolean) && state.examples && state.command, `${label}: Goal form is missing its normal controls`);
  assert.doesNotMatch(state.text, /预算|budget/i, `${label}: Goal form must not impose a budget`);
  await fixture.capture(`${label}-goal-form`);
  await fixture.click(element("goal-control-trigger"));
  fixture.checks.push({ name: "goal-form-geometry", label, ...state });
  return state;
}

async function goalModesAcceptance() {
  fixture.setStage("goal-built-in-and-automatic");
  await selectSession(sessions["goal-auto"].id);
  await fixture.click(element("goal-control-trigger"));
  await waitFor(fixture.renderer, `Boolean(${element("goal-create")})`);
  await fixture.click(element("goal-create"));
  await fixture.click(element("goal-template-auto"));
  await fixture.fill(element("goal-objective"), "Review the synthetic local acceptance result.");
  await fixture.click(element("goal-auto-draft"));
  await waitFor(fixture.renderer, `${element("goal-criterion")}?.value==='The user can inspect the completed result.'`, 60_000);
  assert.equal(await fixture.renderer.evaluate(`${element("goal-verifier")}.value`), "manual_confirmation");
  await fixture.click(element("goal-save"));
  await waitFor(fixture.renderer, `Boolean(${element("goal-proposal-review")})`);
  const proposedId = await fixture.renderer.evaluate(`${element("goal-select")}.value`);
  const proposed = await fixture.renderer.evaluate(`window.mingshen.getGoal(${q(sessions["goal-auto"].id)},${q(proposedId)})`);
  assert.equal(proposed.goal.createdBy, "agent_proposal");
  assert.equal(proposed.goal.confirmedAt, null);
  await fixture.capture("goal-automatic-proposal");
  await fixture.click(element("goal-proposal-confirm"));
  await waitFor(fixture.renderer, `window.mingshen.getGoal(${q(sessions["goal-auto"].id)},${q(proposedId)}).then(value=>Boolean(value.goal.confirmedAt))`);
  const confirmed = await fixture.renderer.evaluate(`window.mingshen.getGoal(${q(sessions["goal-auto"].id)},${q(proposedId)})`);
  assert.ok(confirmed.goal.confirmedAt);
  await fixture.click(element("goal-control-trigger"));

  await selectSession(sessions["goal-mode"].id);
  await fixture.click(element("goal-control-trigger"));
  await waitFor(fixture.renderer, `Boolean(${element("goal-create")})`);
  await fixture.click(element("goal-create"));
  await fixture.click(element("goal-template-goal"));
  await waitFor(fixture.renderer, `${element("goal-verifier")}?.value==='manual_confirmation'`);
  await fixture.fill(element("goal-objective"), "Deliver the synthetic local goal.");
  await fixture.click(element("goal-save"));
  await waitFor(fixture.renderer, `${element("goal-select")}?.value&&!${element("goal-form")}`);
  const goalId = await fixture.renderer.evaluate(`${element("goal-select")}.value`);
  const goal = await fixture.renderer.evaluate(`window.mingshen.getGoal(${q(sessions["goal-mode"].id)},${q(goalId)})`);
  assert.equal(goal.acceptanceCriteria[0].verifierKind, "manual_confirmation");
  await fixture.click(element("goal-control-trigger"));

  await selectSession(sessions["goal-plan"].id);
  await fixture.click(element("goal-control-trigger"));
  await waitFor(fixture.renderer, `Boolean(${element("goal-create")})`);
  await fixture.click(element("goal-create"));
  await fixture.click(element("goal-template-plan"));
  await waitFor(fixture.renderer, `window.mingshen.getPlanApproval(${q(sessions["goal-plan"].id)}).then(value=>value.mode.mode==='plan'&&!value.gate.allowed)`);
  await waitFor(fixture.renderer, `Boolean(${element("goal-plan-wait")})`);
  const plan = await fixture.renderer.evaluate(`window.mingshen.getPlanApproval(${q(sessions["goal-plan"].id)})`);
  assert.equal(plan.mode.mode, "plan");
  assert.equal(plan.gate.allowed, false);
  await fixture.capture("goal-plan-awaiting-approval");
  await fixture.click(element("goal-control-trigger"));
  const receipt = {
    name: "goal-built-in-and-automatic",
    success: true,
    automatic: { goalId: proposedId, proposed: true, separatelyConfirmed: true },
    goal: { goalId, verifierKind: goal.acceptanceCriteria[0].verifierKind },
    plan: { mode: plan.mode.mode, allowed: plan.gate.allowed },
    boundary: "The automatic draft uses the isolated local mock model. Plan mode entry is observed; approval and execution are separate tests.",
  };
  fixture.checks.push(receipt);
  return receipt;
}

async function configureGlobalSubagentModel() {
  fixture.setStage("global-subagent-model-ui");
  await openSettings();
  await fixture.click("[...document.querySelectorAll('.settings-navigation button,.settings-nav button,.settings-workspace nav button')].find(e=>/Agent 配置|Agent settings/i.test(e.textContent))");
  const section = "[...document.querySelectorAll('.settings-block')].find(e=>/全局 SubAgent 模型|Global SubAgent model/i.test(e.querySelector('h3')?.textContent||''))";
  await waitFor(fixture.renderer, `Boolean(${section}?.querySelector('input[type=checkbox]:not(:disabled)'))`);
  const checkbox = `${section}.querySelector('input[type=checkbox]')`;
  if (!await fixture.renderer.evaluate(`${checkbox}.checked`)) await fixture.click(checkbox);
  await fixture.click(`${section}.querySelector('.model-picker__trigger')`);
  await waitFor(fixture.renderer, "Boolean(document.querySelector('.model-picker__panel input[type=search]'))");
  await fixture.fill("document.querySelector('.model-picker__panel input[type=search]')", "v1400-subagent-override");
  const option = `document.querySelector(${q(`[data-model-config-id="${fixtureModelIds.global}"]`)})`;
  await waitFor(fixture.renderer, `Boolean(${option})`);
  await fixture.click(option);
  await fixture.click(element("subagent-global-model-save"));
  await waitFor(fixture.renderer, `Boolean(${element("subagent-global-model-saved")})`);
  const saved = await fixture.renderer.evaluate("window.mingshen.getSubagentModelOverride()");
  assert.deepEqual(saved, { enabled: true, modelId: fixtureModelIds.global });
  await fixture.capture("global-subagent-model-saved");
  await closeSettings();
  const receipt = { name: "global-subagent-model-ui", success: true, settings: saved,
    model: "v1400-subagent-override", boundary: "Configured through the real settings UI in an isolated profile." };
  fixture.checks.push(receipt);
  return receipt;
}

async function measureLoadInputEcho(label) {
  const field = "document.querySelector('.composer textarea')";
  await waitFor(fixture.renderer, `${field}&&!${field}.disabled`);
  await fixture.click(field);
  const initial = await fixture.renderer.evaluate(`${field}.value`);
  assert.equal(initial, "", `${label}: expected an empty synthetic draft`);
  const samples = [];
  for (const character of "sample") {
    const expected = initial + "sample".slice(0, samples.length + 1);
    const started = performance.now();
    await fixture.renderer.send("Input.insertText", { text: character });
    await waitFor(fixture.renderer, `${field}?.value===${q(expected)}`, 10_000);
    samples.push(performance.now() - started);
  }
  const summary = summarizeDistribution(samples);
  assert.equal(summary.count, 6);
  assert.ok(summary.max < 500, `${label}: input echo exceeded 500ms: ${q(summary)}`);
  fixture.checks.push({ name: "load-input-echo", label, samples, summary,
    boundary: "CDP text input to observed textarea value; includes protocol and polling overhead, not physical-key latency." });
  return { samples, summary };
}

async function measureLoadProcessMetrics(label) {
  const read = () => fixture.main.evaluate(`process.getBuiltinModule('module')
    .createRequire(${q(resolve("apps/desktop/package.json"))})('electron').app.getAppMetrics()`);
  const first = await read();
  await sleep(1_000);
  const second = await read();
  for (const type of ["Browser", "Tab"]) {
    // Electron reports renderer processes as Tab on current releases and Renderer on others.
    const matching = second.filter((metric) => metric.type === type || (type === "Tab" && metric.type === "Renderer"));
    assert.ok(matching.length > 0, `${label}: missing ${type} process metrics`);
    for (const metric of matching) {
      assert.ok(Number.isFinite(metric.cpu?.percentCPUUsage) && metric.cpu.percentCPUUsage >= 0,
        `${label}: missing ${metric.type} CPU sample`);
      assert.ok(Number.isFinite(metric.memory?.workingSetSize) && metric.memory.workingSetSize >= 0,
        `${label}: missing ${metric.type} working set`);
    }
  }
  fixture.checks.push({ name: "load-process-metrics", label, first, second,
    boundary: "Electron app.getAppMetrics samples for the isolated owned application, not system-wide utilization." });
  return { first, second };
}

function releaseLoadWorkers(load) {
  load.cancelled = true;
  for (const worker of load.workers.values()) worker.release?.();
}

async function continuousSubagentAcceptance(count) {
  const load = loadRuns.get(count);
  assert.ok(load && load.active === 0 && load.workers.size === 0);
  fixture.setStage(`continuous-subagents-${count}`);
  const configured = await fixture.renderer.evaluate(`window.mingshen.setAgentRuntimeSettings({maxConcurrentSubagents:${count}})`);
  assert.equal(configured.maxConcurrentSubagents, count);
  const run = await begin(sessions[`load-${count}`].id, `${marker}_LOAD_PARENT_${count}: run independent local workers.`);
  try {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline && load.active !== count) await sleep(100);
    assert.equal(load.active, count, `Only ${load.active}/${count} workers entered the live stream`);
    assert.equal(load.peak, count);
    assert.equal(load.workers.size, count);
    const fullyActiveAt = Date.now();
    assert.ok([...load.workers.values()].every((worker) => worker.model === "v1400-subagent-override"),
      "Every child must use the explicitly configured global model");
    const [frameIntervals, inputEcho, processMetrics] = await Promise.all([
      measureFrameIntervals(`load-${count}`),
      measureLoadInputEcho(`load-${count}`),
      measureLoadProcessMetrics(`load-${count}`),
      sleep(10_000),
    ]);
    assert.ok(frameIntervals.p95 < 100, `load-${count}: p95 frame interval exceeded 100ms: ${q(frameIntervals)}`);
    assert.equal(load.active, count, "All streams must remain active throughout sampling");
    const sustainedMs = Date.now() - fullyActiveAt;
    assert.ok(sustainedMs >= 10_000);
    const workers = [...load.workers.values()].map(({ index, model, deltas, startedAt }) => ({ index, model, deltas, startedAt }));
    assert.ok(workers.every((worker) => worker.deltas >= 20), "Each concurrent worker must sustain streaming output");
    await fixture.capture(`continuous-subagents-${count}`);
    releaseLoadWorkers(load);
    await completed(sessions[`load-${count}`].id, run.runId, run.previousSeq);
    assert.equal(load.active, 0);
    const detail = await fixture.renderer.evaluate(`window.mingshen.getSchedulerTaskDetail(${q(run.runId)})`);
    assert.equal(detail.task.status, "completed");
    assert.equal(detail.children.length, count, "Each observed worker must have a persisted child run");
    assert.ok(detail.children.every((child) => child.status === "completed"), "All child runs must finish");
    const receipt = { name: "continuous-subagent-load", success: true, count, peak: load.peak, sustainedMs,
      runId: run.runId, workers, children: detail.children, frameIntervals, inputEcho, processMetrics,
      boundary: "Real Electron and local runtime using an isolated synthetic streaming provider; not a real-vendor or all-hardware performance guarantee." };
    fixture.checks.push(receipt);
    return receipt;
  } finally {
    releaseLoadWorkers(load);
  }
}

async function writeAcceptanceArtifact(artifact) {
  await writeFile(resolve(acceptanceArtifactPath), `${q(artifact, null, 2)}\n`);
  if (acceptancePointer) {
    await writeFile(
      resolve(acceptancePointer),
      `${q({
        schemaVersion: 1,
        success: false,
        status: artifact.status ?? "failed",
        acceptancePath: resolve(acceptanceArtifactPath),
        candidate: true,
        smokePassed: artifact.smokePassed === true,
        expectedCells: artifact.matrixCoverage?.expected ?? null,
        observedCells: artifact.matrixCoverage?.observed ?? null,
        matrix: artifact.matrixCoverage &&
          artifact.matrixCoverage.expected === artifact.matrixCoverage.observed
          ? `${artifact.matrixCoverage.observed}/${artifact.matrixCoverage.expected}`
          : null,
        goalRan: artifact.goal?.ran ?? null,
        goalStatus: artifact.goal?.status ?? null,
      }, null, 2)}\n`,
    );
  }
  return acceptanceArtifactPath;
}

function acceptanceBuildEvidence(closeResult) {
  if (!closeResult) return null;
  return {
    version: closeResult.version,
    renderer: closeResult.build,
    receipt: closeResult.buildReceipt,
    identity: closeResult.identity,
    rootLaunch: closeResult.rootLaunch,
    runtimeFingerprint: closeResult.runtimeFingerprint,
  };
}

function acceptanceExitEvidence(closeResult) {
  if (!closeResult) return null;
  return {
    name: "natural-exit",
    success: closeResult.success === true && closeResult.outcome?.code === 0,
    natural: Boolean(closeResult.outcome &&
      closeResult.outcome.error === undefined &&
      closeResult.outcome.code === 0 &&
      closeResult.outcome.signal === null &&
      closeResult.outcome.natural === true),
    outcome: closeResult.outcome,
    cleanup: closeResult.cleanup,
    rendererErrors: closeResult.errors,
    fixtureErrors: closeResult.fixtureErrors,
  };
}

async function writeAcceptanceFailure(cause, closeResult) {
  const artifact = {
    schemaVersion: 1,
    version: "1.4.00",
    success: false,
    status: "failed",
    smokePassed: false,
    startedAt: acceptanceEvidence.startedAt,
    completedAt: new Date().toISOString(),
    failure:
      closeResult?.failure ??
      String(cause?.stack ?? cause ?? "Desktop acceptance failed without a diagnostic"),
    matrix: acceptanceEntries,
    matrixCoverage: acceptanceEvidence.matrixCoverage ?? null,
    schema: acceptanceEvidence.schema ?? null,
    preview: acceptanceEvidence.preview ?? null,
    lifecycle: acceptanceEvidence.lifecycle,
    goal: acceptanceEvidence.goal ?? null,
    goalModes: acceptanceEvidence.goalModes ?? null,
    globalSubagentModel: acceptanceEvidence.globalSubagentModel ?? null,
    attachmentEdit: acceptanceEvidence.attachmentEdit ?? null,
    subagentLoads: acceptanceEvidence.subagentLoads ?? [],
    performance: acceptanceEvidence.performance,
    checks: closeResult?.checks ?? fixture.checks,
    build: acceptanceBuildEvidence(closeResult),
    rootLaunch: closeResult?.rootLaunch ?? null,
    naturalExit: acceptanceExitEvidence(closeResult),
  };
  await writeAcceptanceArtifact(artifact);
  return artifact;
}

async function waitHeld(key) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (heldRequests.has(key)) return;
    await sleep(80);
  }
  assert.fail(`The real team leader did not reach ${key}`);
}

async function teamRunSnapshotsAndCancel() {
  const key = `${marker}_SNAPSHOT_HOLD`;
  const run = await begin(sessions.snapshot.id, `${key}: verify the selected team's immutable run configuration.`);
  await waitHeld(key);
  const original = await fixture.renderer.evaluate(`window.mingshen.getSchedulerTaskDetail(${q(run.runId)})`);
  assert.equal(original.team.snapshot.rules, teamRules);
  assert.equal(original.team.snapshot.teamRevision, team.revision);
  await fixture.click(element("agent-team-open"));
  const revisedRules = `${teamRules}\n${marker}_NEXT_TURN_ONLY`;
  await fixture.fill(element("agent-team-rules"), revisedRules);
  await fixture.click(element("agent-team-save"));
  await waitFor(fixture.renderer, `!${element("agent-team-editor")}&&Boolean(${element("agent-team-next-run")})`);
  team = await fixture.renderer.evaluate(`window.mingshen.listAgentTeams().then(teams=>teams.find(t=>t.id===${q(team.id)}))`);
  assert.equal(team.rules, revisedRules);
  assert.ok(team.revision > original.team.snapshot.teamRevision);
  const unchanged = await fixture.renderer.evaluate(`window.mingshen.getSchedulerTaskDetail(${q(run.runId)})`);
  assert.deepEqual(unchanged.team.snapshot, original.team.snapshot);
  await fixture.capture("team-next-turn-snapshot");
  heldRequests.get(key)();
  await completed(sessions.snapshot.id, run.runId, run.previousSeq);
  const next = await send(sessions.snapshot.id, `${marker}_NEXT_SNAPSHOT: verify the revised team.`);
  const revised = await fixture.renderer.evaluate(`window.mingshen.getSchedulerTaskDetail(${q(next.runId)})`);
  assert.equal(revised.team.snapshot.rules, revisedRules);
  assert.equal(revised.team.snapshot.teamRevision, team.revision);
  const cancelKey = `${marker}_CANCEL_HOLD`;
  const cancelled = await begin(sessions.cancel.id, `${cancelKey}: hold this synthetic model request until the user stops the run.`);
  await waitHeld(cancelKey);
  await fixture.click(element("chat-composer-stop"));
  heldRequests.get(cancelKey)();
  await waitFor(fixture.renderer, `window.mingshen.getSessionRunState(${q(sessions.cancel.id)}).then(state=>state?.runId===${q(cancelled.runId)}&&state.status==='interrupted')`, 60_000);
  await waitFor(fixture.renderer, `window.mingshen.getSchedulerTaskDetail(${q(cancelled.runId)}).then(detail=>detail.team.members.every(m=>['completed','cancelled','failed'].includes(m.status)))`, 60_000);
  const stopped = await fixture.renderer.evaluate(`window.mingshen.getSchedulerTaskDetail(${q(cancelled.runId)})`);
  assert.equal(stopped.task.status, "interrupted");
  assert.ok(stopped.team.members.every((member) => ["completed", "cancelled", "failed"].includes(member.status)));
  fixture.checks.push({ name: "team-immutable-run-next-turn-and-cancel", original: original.team, revised: revised.team, cancelled: stopped });
}

async function addMember(profileName, role, rules) {
  const select = element("agent-team-add-profile");
  const option = await fixture.renderer.evaluate(`(()=>{const e=${select};return [...e.options].map((o,index)=>({index,value:o.value,text:o.textContent})).find(o=>o.text.startsWith(${q(profileName)}))})()`);
  assert.ok(option, `Missing actual profile ${profileName}`);
  await fixture.click(element("agent-team-add-profile"));
  await fixture.key("Home", "Home", 36);
  for (let index = 0; index < option.index; index++) await fixture.key("ArrowDown", "ArrowDown", 40);
  await fixture.key("Enter", "Enter", 13);
  await waitFor(fixture.renderer, `${select}.value===${q(option.value)}`);
  await fixture.click(element("agent-team-add-member"));
  const count = await fixture.renderer.evaluate("document.querySelectorAll('[data-testid=agent-team-member]').length");
  const member = `document.querySelectorAll('[data-testid="agent-team-member"]')[${count - 1}]`;
  await fixture.fill(`${member}.querySelector('[data-testid="agent-team-member-role"]')`, role);
  await fixture.fill(`${member}.querySelector('[data-testid="agent-team-member-rules"]')`, rules);
}

async function configureTeam() {
  await selectSession(sessions.team.id);
  await fixture.click(element("agent-team-open"));
  await waitFor(fixture.renderer, `Boolean(${element("agent-team-editor")})`);
  await fixture.fill(element("agent-team-name"), "本地验收团队");
  await fixture.fill(element("agent-team-description"), "真实主 Agent 和 SubAgent 复用验收");
  await fixture.fill(element("agent-team-rules"), teamRules);
  await addMember("V1392 Primary", "资料核对", memberMarkers[0]);
  await addMember("V1392 SubAgent", "独立复核", memberMarkers[1]);
  await checkGeometry("team-editor-wide");
  await fixture.resize("team-editor-narrow", 800, 600);
  await checkGeometry("team-editor-narrow");
  await fixture.capture("team-editor-narrow");
  await fixture.key("Tab", "Tab", 9);
  assert.equal(await fixture.renderer.evaluate("document.querySelector('[data-testid=agent-team-editor]').contains(document.activeElement)"), true);
  await fixture.click(element("agent-team-save"));
  await waitFor(fixture.renderer, `!${element("agent-team-editor")}&&${element("agent-team-toggle")}?.checked`);
  team = await fixture.renderer.evaluate("window.mingshen.listAgentTeams().then(teams=>teams.find(t=>t.name==='本地验收团队'))");
  assert.equal(team.members.length, 2);
  assert.deepEqual(new Set(team.members.map((member) => member.rules)), new Set(memberMarkers));
  assert.equal(team.rules, teamRules);
  const selected = await fixture.renderer.evaluate(`window.mingshen.getSessionAgentTeam(${q(sessions.team.id)})`);
  assert.equal(selected.enabled, true); assert.equal(selected.teamId, team.id);
  await fixture.reload("simple");
  await selectSession(sessions.team.id);
  await waitFor(fixture.renderer, `${element("agent-team-toggle")}?.checked`);
  await fixture.click(element("agent-team-open"));
  await fixture.fill(element("agent-team-name"), "Unsaved should be discarded");
  await fixture.key("Escape", "Escape", 27);
  await waitFor(fixture.renderer, `!${element("agent-team-editor")}`);
  assert.equal((await fixture.renderer.evaluate("window.mingshen.listAgentTeams()"))[0].name, "本地验收团队");
  fixture.checks.push({ name: "team-editor-persistence", team, selection: selected });
  await fixture.resize("team-editor-restored", 1440, 900);
}

async function scheduler() {
  fixture.setStage("scheduler-real-tasks");
  await fixture.resize("scheduler-restored-wide", 1440, 900);
  const page = await fixture.renderer.evaluate("window.mingshen.listSchedulerTasks({limit:50})");
  for (const mode of ["single", "subagent", "team"]) assert.ok(page.tasks.some((task) => task.mode === mode), `Missing actual ${mode} run`);
  const teamTask = page.tasks.find((task) => task.mode === "team" && task.sessionId === sessions.team.id);
  assert.ok(teamTask);
  const detail = await fixture.renderer.evaluate(`window.mingshen.getSchedulerTaskDetail(${q(teamTask.runId)})`);
  assert.equal(detail.team.snapshot.teamId, team.id);
  assert.equal(detail.team.members.length, 2);
  for (const member of detail.team.members) {
    assert.equal(member.status, "completed");
    assert.ok(member.childSessionId && member.childRunId);
  }
  fixture.checks.push({ name: "scheduler-real-data", page, teamDetail: detail });
  // The actual empty conversation homepage provides the user-facing entry.
  await selectSession(sessions.empty.id);
  await fixture.click(element("home-open-scheduler"));
  await waitFor(fixture.renderer, `Boolean(${element("task-scheduler")})`);
  for (const mode of ["single", "subagent", "team"]) {
    await fixture.click(element(`scheduler-mode-${mode}`));
    await waitFor(fixture.renderer, `${element("task-scheduler")}?.getAttribute('aria-busy')==='false'&&document.querySelectorAll('[data-testid^=scheduler-task-]').length>0`);
    const ids = await fixture.renderer.evaluate("[...document.querySelectorAll('[data-testid^=scheduler-task-]')].map(e=>e.dataset.testid.slice('scheduler-task-'.length))");
    const expected = new Set(page.tasks.filter((task) => task.mode === mode).map((task) => task.runId));
    assert.ok(ids.length > 0 && ids.every((id) => expected.has(id)), `Actual ${mode} filter displayed mismatched task rows`);
    fixture.checks.push({ name: "scheduler-mode-filter", mode, ids });
  }
  await fixture.click(element("scheduler-mode-all"));
  await waitFor(fixture.renderer, `${element("task-scheduler")}?.getAttribute('aria-busy')==='false'`);
  await fixture.fill(element("scheduler-search"), teamTask.runId);
  await waitFor(fixture.renderer, `${element("scheduler-search")}.value===${q(teamTask.runId)}`);
  await fixture.click(`${element("scheduler-search")}.closest('form').querySelector('button[type=submit]')`);
  await waitFor(fixture.renderer, `${element("task-scheduler")}?.getAttribute('aria-busy')==='false'&&document.querySelectorAll('[data-testid^=scheduler-task-]').length===1&&Boolean(${element(`scheduler-task-${teamTask.runId}`)})`);
  const searched = await fixture.renderer.evaluate("[...document.querySelectorAll('[data-testid^=scheduler-task-]')].map(e=>e.dataset.testid.slice('scheduler-task-'.length))");
  assert.deepEqual(searched, [teamTask.runId], "Exact actual Run ID search must find only the selected task");
  await fixture.fill(element("scheduler-search"), "");
  await waitFor(fixture.renderer, `${element("scheduler-search")}.value===''`);
  await fixture.click(`${element("scheduler-search")}.closest('form').querySelector('button[type=submit]')`);
  await waitFor(fixture.renderer, `${element("task-scheduler")}?.getAttribute('aria-busy')==='false'&&Boolean(${element(`scheduler-task-${teamTask.runId}`)})`);
  await fixture.click(element(`scheduler-task-${teamTask.runId}`));
  await waitFor(fixture.renderer, `Boolean(${element("scheduler-detail")})`);
  const views = await fixture.renderer.evaluate("[...document.querySelectorAll('[data-testid^=scheduler-view-]')].map(e=>e.dataset.testid)");
  assert.ok(views.length >= 9 && views.length <= 11, `Expected 9-11 working scheduler views, got ${views.length}`);
  async function pickView(id) {
    if (await fixture.renderer.evaluate(`Boolean(${element(id)}.closest('details:not([open])'))`)) await fixture.click(element("scheduler-more-views"));
    await fixture.click(element(id));
  }
  for (const id of views) {
    await pickView(id);
    await sleep(80);
    await checkGeometry(id);
    if (id === "scheduler-view-flowchart" || id === "scheduler-view-crew") await fixture.capture(`${id}-wide`);
  }
  await fixture.capture("scheduler-team-wide");
  await fixture.resize("scheduler-narrow", 800, 600);
  await pickView("scheduler-view-crew");
  await checkGeometry("scheduler-narrow");
  await fixture.capture("scheduler-team-narrow");
  await fixture.click(element("scheduler-open-conversation"));
  await waitFor(fixture.renderer, `Boolean(document.querySelector(${q(`[data-session-id="${sessions.team.id}"] .session-row--selected`)}))&&Boolean(document.querySelector('.app-body:not([hidden]) .composer textarea'))`);
  fixture.checks.push({ name: "scheduler-views-and-session-navigation", views, runId: teamTask.runId });
}

async function workTeam(localOrigin, secret) {
  fixture.setStage("work-agent-real-team");
  const work = await fixture.renderer.evaluate(`(async()=>{
    const base=${q(sessions.empty)},provider=(await window.mingshen.bootstrap()).providers.find(p=>p.id===base.providerId);
    if(!provider)throw new Error('Owned synthetic provider missing');
    await window.mingshen.updateProvider({providerId:provider.id,name:provider.name,baseUrl:${q(`${localOrigin}/v1`)},protocol:'openai_responses',authMode:'bearer'});
    await window.mingshen.updateProviderKey({providerId:provider.id,keyId:provider.activeKeyId,label:'Synthetic fixture',apiKey:${q(secret)},neverReveal:true});
    const session=await window.mingshen.createSession({providerId:base.providerId,modelId:base.modelId,workspacePath:${q(fixture.workspace)},permissionMode:'full_access',executionMode:'host',agentMode:'code',reasoningLevel:'low',title:'1.4.00 work-team'});
    await window.mingshen.setProjectMemoryEnabled(session.id,false);
    await window.mingshen.setSessionAgentTeam({sessionId:session.id,teamId:${q(team.id)},enabled:false});
    return session;})()`);
  await fixture.reload("simple");
  await fixture.resize("work-agent-wide", 1440, 900);
  await selectSession(work.id);
  await fixture.click(element("agent-mode-work"));
  await waitFor(fixture.renderer, `${element("agent-mode-work")}?.getAttribute('aria-pressed')==='true'&&window.mingshen.bootstrap().then(b=>b.sessions.some(s=>s.id===${q(work.id)}&&s.agentMode==='work'))`);
  await waitFor(fixture.renderer, `${element("agent-team-select")}?.value===${q(team.id)}&&!${element("agent-team-toggle")}?.disabled`);
  await fixture.click(element("agent-team-toggle"));
  await waitFor(fixture.renderer, `${element("agent-team-toggle")}?.checked===true`);
  const run = await send(work.id, `${marker}_WORK_TEAM: verify the local brief with the selected team.`);
  assert.deepEqual(observedMembers, new Set(memberMarkers));
  assert.deepEqual(observedLeaderResults, new Set(memberMarkers));
  const detail = await fixture.renderer.evaluate(`window.mingshen.getSchedulerTaskDetail(${q(run.runId)})`);
  assert.equal(detail.task.mode, "team");
  assert.equal(detail.task.status, "completed");
  assert.equal(detail.team.snapshot.teamId, team.id);
  assert.equal(detail.team.members.length, 2);
  assert.ok(detail.team.members.every(member=>member.status==="completed"&&member.childRunId&&member.childSessionId));
  fixture.checks.push({name:"work-agent-team-actual-send",workSessionId:work.id,runId:run.runId,observedMembers:[...observedMembers],observedLeaderResults:[...observedLeaderResults],detail});
  await fixture.capture("work-agent-team-completed");
  await style("orbit");
  for(const mode of ["day","night"]){await theme(mode);await checkOrbitSettings(mode)}
}

let closeResult;
try {
  fixture.setStage("launch-owned-source");
  const { localOrigin, secret, startup } = await fixture.open();
  if (acceptanceMode) acceptanceEvidence.schema = await freshProfileSchemaProbe();
  if (phase === "scheduler" || phase === "menu" || phase === "work") {
    assert.ok(process.env.MSH_1392_DESKTOP_RESUME_RECEIPT, "Scheduler continuation requires the prior owned synthetic fixture");
    sessions = await fixture.renderer.evaluate("window.mingshen.listSessionPage({query:'1.4.00 ',agentMode:'code',limit:100}).then(page=>Object.fromEntries(page.sessions.filter(s=>s.title.startsWith('1.4.00 ')).map(s=>[s.title.slice('1.4.00 '.length),s])))");
    team = (await fixture.renderer.evaluate("window.mingshen.listAgentTeams()"))[0];
    assert.ok(sessions.empty);
    if (phase === "scheduler") { assert.ok(sessions.team && team); await scheduler(); }
    else if (phase === "work") { assert.ok(team); await workTeam(localOrigin,secret); }
    else {
      await fixture.resize("menu-probe-wide", 1440, 900);
      await selectSession(sessions.empty.id);
      await menuKeyboardProbe("solid-menu-keyboard-probe");
    }
  } else {
  await writeFile(join(fixture.workspace, "brief.md"), "# Local acceptance\n\nThis synthetic brief is used only by the isolated 1.4.00 desktop test.\n");
  const sessionNames = [
    "single",
    "subagent",
    "team",
    "empty",
    "snapshot",
    "cancel",
    "workflow-simple",
    "workflow-orbit",
    "workflow-liangyi",
    "workflow-meizi",
    ...(acceptanceMode ? ["preview", "goal", "goal-auto", "goal-mode", "goal-plan", "load-6", "load-8"] : []),
    ...(acceptanceMode ? ["attachment-edit", "attachment-json-text"] : []),
  ];
  if (acceptanceMode) {
    const markdown = [
      "# Long local preview",
      "",
      ...Array.from({ length: 140 }, (_, index) =>
        `Preview row ${String(index + 1).padStart(3, "0")}: deterministic synthetic content for real scrolling.`),
      "",
      "V1400_PREVIEW_END",
      "",
    ].join("\n");
    const html = `<!doctype html><html><body>
      <main><h1>V1400_HTML_PREVIEW</h1>
      ${Array.from({ length: 80 }, (_, index) => `<p>Rows ${index + 1}: isolated local preview content.</p>`).join("")}
      </main></body></html>`;
    await Promise.all([
      writeFile(join(fixture.workspace, "v1400-long-preview.md"), markdown),
      writeFile(join(fixture.workspace, "v1400-preview.html"), html),
    ]);
    await exec("git", ["init", "--quiet"], { cwd: fixture.workspace, windowsHide: true });
    await exec("git", ["config", "user.name", "Mingshen Desktop Acceptance"], {
      cwd: fixture.workspace,
      windowsHide: true,
    });
    await exec("git", ["config", "user.email", "desktop-acceptance@example.invalid"], {
      cwd: fixture.workspace,
      windowsHide: true,
    });
    await exec("git", ["add", "--all"], { cwd: fixture.workspace, windowsHide: true });
    await exec("git", ["commit", "--quiet", "-m", "Synthetic acceptance baseline"], {
      cwd: fixture.workspace,
      windowsHide: true,
    });
  }
  await fixture.renderer.evaluate(`(async()=>{
    const provider=await window.mingshen.createProvider({name:'1.4.00 local acceptance',baseUrl:${q(`${localOrigin}/v1`)},protocol:'openai_responses',authMode:'bearer',apiKey:${q(secret)},keyLabel:'Synthetic fixture',neverReveal:true});
    const catalog=await window.mingshen.createModel({providerId:provider.id,modelId:'v1392-desktop-fixture',displayName:'1.4.00 local fixture',contextWindow:128000,maxOutputTokens:2048,inputModalities:['text','image'],toolCalls:true,parallelToolCalls:true,reasoningLevels:['low','medium','high'],anthropicNoneBehavior:'disabled'});
    const primaryModelId=catalog.models.find(model=>model.modelId==='v1392-desktop-fixture').id;
    const alternate=await window.mingshen.createModel({providerId:provider.id,modelId:'v1400-subagent-override',displayName:'1.4.00 local SubAgent override',contextWindow:128000,maxOutputTokens:2048,inputModalities:['text'],toolCalls:true,parallelToolCalls:true,reasoningLevels:['low','medium','high'],anthropicNoneBehavior:'disabled'});
    const globalModelId=alternate.models.find(model=>model.modelId==='v1400-subagent-override').id;
    const base={providerId:provider.id,modelId:primaryModelId,workspacePath:${q(fixture.workspace)},permissionMode:'full_access',executionMode:'host',agentMode:'code',reasoningLevel:'low'};
    await window.mingshen.setProjectTrust(${q(fixture.workspace)},true);
    await window.mingshen.setModelRetrySettings({maxRetries:0});
    for(const server of await window.mingshen.listMcpServers())if(server.enabled)await window.mingshen.setMcpServerEnabled(server.id,false);
    const result={};for(const name of ${q(sessionNames)}){result[name]=await window.mingshen.createSession({...base,title:'1.4.00 '+name});await window.mingshen.setProjectMemoryEnabled(result[name].id,false)};
    for(const [name,role]of [['V1392 Primary','primary'],['V1392 SubAgent','subagent']])await window.mingshen.saveAgentProfile({name,role,description:'Synthetic 1.4.00 member',instructions:'Verify only the supplied synthetic local brief.',readOnly:true,enabled:true,modelId:primaryModelId,applicableModes:['code','work']});
    return {sessions:result,modelIds:{primary:primaryModelId,global:globalModelId}}})()`).then((value) => { sessions = value.sessions; fixtureModelIds = value.modelIds; });
  if (acceptanceMode) await insertAttachmentHistoryFixtures();
  await fixture.reload("simple");
  await fixture.resize("initial-wide", 1440, 900);
  if (acceptanceMode) {
    acceptanceEvidence.performance.startup = startup;
    acceptanceEvidence.performance.before = {
      frameIntervals: await measureFrameIntervals("acceptance-before-matrix"),
      longTasks: await measureLongTasks("acceptance-before-matrix"),
      memory: await memoryProbe("acceptance-before-matrix"),
    };
  }
  if (phase === "all") {
  await configureTeam();
  await send(sessions.single.id, `${marker}_SINGLE: verify the local brief.`);
  await send(sessions.subagent.id, `${marker}_WITH_SUBAGENT: verify the local brief with an independent reviewer.`);
  await send(sessions.team.id, `${marker}_TEAM: verify the local brief with the selected team.`);
  assert.deepEqual(observedMembers, new Set(memberMarkers), "Both actual configured member profiles must have served this run");
  assert.deepEqual(observedLeaderResults, new Set(memberMarkers), "The lead must receive the actual results from both members");
  for (const id of [sessions.snapshot.id, sessions.cancel.id])
    await fixture.renderer.evaluate(`window.mingshen.setSessionAgentTeam({sessionId:${q(id)},teamId:${q(team.id)},enabled:true})`);
  await teamRunSnapshotsAndCancel();
  await scheduler();
  }
  for (const visualStyle of visualStyles) {
    await style(visualStyle);
    if (acceptanceMode && ["simple", "orbit"].includes(visualStyle)) {
      const lifecycle = await backgroundLifecycleProbe(visualStyle, `${visualStyle}-matrix-lifecycle`);
      if (lifecycle) acceptanceEvidence.lifecycle.push(lifecycle);
    }
    const workflowSession = sessions[`workflow-${visualStyle}`];
    const hold = `${marker}_WORKFLOW_HOLD_${visualStyle}`;
    const workflowRun = await begin(workflowSession.id, `${hold}: verify the brief then wait for the local UI acceptance to finish.`);
    await waitHeld(hold);
    await fixture.resize("workflow-narrow", 800, 600);
    for (const mode of ["day", "night"]) {
      await theme(mode);
      const narrowKey = `${visualStyle}-${mode}-800x600`;
      const narrowEvidence = {
        resize: await fixture.resize(`${narrowKey}-native`, 800, 600),
        geometry: await checkGeometry(`${visualStyle}-${mode}-narrow`),
        workflow: await checkWorkflow(`${visualStyle}-${mode}-workflow-narrow`),
        successRow: await captureWorkflowSuccess(`${visualStyle}-${mode}-workflow-success-narrow`),
      };
      await locale("en");
      narrowEvidence.localizedWorkflow =
        await checkWorkflow(`${visualStyle}-${mode}-english-workflow-narrow`);
      await locale("zh-CN");
      if (visualStyle === "liangyi" || visualStyle === "meizi") {
        narrowEvidence.solid = await checkSolid(visualStyle, mode);
      }
      const narrowCapture = acceptanceMode
        ? await captureAcceptanceImage(narrowKey)
        : await fixture.capture(`${visualStyle}-${mode}-narrow`);
      if (acceptanceMode) narrowEvidence.screenshot = narrowCapture.receipt;
      if (acceptanceMode) {
        await selectSession(sessions.empty.id);
        narrowEvidence.goalForm = await goalFormGeometry(narrowKey);
        await selectSession(workflowSession.id);
      }

      const wideKey = `${visualStyle}-${mode}-1440x900`;
      const wideEvidence = {
        resize: await fixture.resize(`${wideKey}-native`, 1440, 900),
        geometry: await checkGeometry(`${visualStyle}-${mode}-wide`),
        workflow: await checkWorkflow(`${visualStyle}-${mode}-workflow-wide`),
        successRow: await captureWorkflowSuccess(`${visualStyle}-${mode}-workflow-success-wide`),
      };
      const wideCapture = acceptanceMode
        ? await captureAcceptanceImage(wideKey)
        : await fixture.capture(`${visualStyle}-${mode}-wide`);
      if (acceptanceMode) wideEvidence.screenshot = wideCapture.receipt;
      if (visualStyle === "orbit") await checkOrbitSettings(mode);
      await selectSession(sessions.empty.id);
      if (acceptanceMode) wideEvidence.goalForm = await goalFormGeometry(wideKey);
      if (visualStyle === "liangyi" || visualStyle === "meizi") {
        await menuKeyboardProbe(`${visualStyle}-${mode}-menu-keyboard`);
      }
      await imageSurface(visualStyle, mode);
      await selectSession(sessions.empty.id);
      if (visualStyle === "liangyi" || visualStyle === "meizi") await checkSolid(visualStyle, mode);
      await checkGeometry(`${visualStyle}-${mode}-empty-home`);
      await fixture.capture(`${visualStyle}-${mode}-empty-home`);
      await selectSession(workflowSession.id);
      if (acceptanceMode) {
        const frameIntervals = await measureFrameIntervals(wideKey);
        const longTasks = await measureLongTasks(wideKey);
        const memory = await memoryProbe(wideKey);
        for (const [viewport, width, height] of [["narrow", 800, 600], ["wide", 1440, 900]]) {
          const cell = acceptanceCellsByKey.get(`${visualStyle}-${mode}-${width}x${height}`);
          assert.ok(cell, `Acceptance matrix is missing ${visualStyle}/${mode}/${width}x${height}`);
          acceptanceEntries.push({
            ...cell,
            success: true,
            evidence: viewport === "narrow" ? narrowEvidence : wideEvidence,
            metrics: viewport === "wide" ? { frameIntervals, longTasks, memory } : undefined,
          });
        }
      }
      await fixture.resize(`${visualStyle}-${mode}-return-narrow`, 800, 600);
    }
    heldRequests.get(hold)();
    await completed(workflowSession.id, workflowRun.runId, workflowRun.previousSeq);
  }
  if (acceptanceMode) {
    const matrix = assertAcceptanceMatrixCoverage(acceptanceEntries);
    acceptanceEvidence.matrixCoverage = matrix;
    acceptanceEvidence.preview = await filePreviewAcceptance();
    acceptanceEvidence.attachmentEdit = await attachmentEditAcceptance();
    acceptanceEvidence.goal = await goalVerificationAcceptance();
    acceptanceEvidence.goalModes = await goalModesAcceptance();
    acceptanceEvidence.globalSubagentModel = await configureGlobalSubagentModel();
    acceptanceEvidence.subagentLoads = [];
    for (const count of [6, 8])
      acceptanceEvidence.subagentLoads.push(await continuousSubagentAcceptance(count));
    acceptanceEvidence.performance.after = {
      frameIntervals: await measureFrameIntervals("acceptance-after-matrix"),
      longTasks: await measureLongTasks("acceptance-after-matrix"),
      memory: await memoryProbe("acceptance-after-matrix"),
    };
  }
  }
} catch (cause) {
  error = cause;
  for (const release of heldRequests.values()) release();
  for (const load of loadRuns.values()) releaseLoadWorkers(load);
}
try {
  closeResult = await fixture.close(error);
} catch (cause) {
  error ??= cause;
  process.exitCode = 1;
}
if (!error && !closeResult?.success) {
  error = new Error(
    `Post-close acceptance verification failed: ${q({
      outcome: closeResult?.outcome ?? null,
      cleanup: closeResult?.cleanup ?? [],
      rendererErrors: closeResult?.errors ?? [],
      fixtureErrors: closeResult?.fixtureErrors ?? [],
    })}`,
  );
}
if (!error && acceptanceMode && closeResult?.success) {
  try {
    acceptanceEvidence.completedAt = new Date().toISOString();
    acceptanceEvidence.checks = closeResult.checks;
    acceptanceEvidence.build = acceptanceBuildEvidence(closeResult);
    acceptanceEvidence.rootLaunch = closeResult.rootLaunch;
    acceptanceEvidence.naturalExit = acceptanceExitEvidence(closeResult);
    acceptanceEvidence.status = "smoke-completed";
    acceptanceEvidence.success = false;
    acceptanceEvidence.smokePassed = true;
    acceptanceEvidence.validation = assertAcceptanceCandidate(acceptanceEvidence, {
      requireBuildReceipt: true,
      requireRootLaunch: true,
    });
    await writeAcceptanceArtifact(acceptanceEvidence);
  } catch (cause) {
    error = cause;
    process.exitCode = 1;
    console.error(String(cause.stack ?? cause));
  }
}
if (error && acceptanceMode) {
  try {
    await writeAcceptanceFailure(error, closeResult);
  } catch (cause) {
    process.exitCode = 1;
    console.error(String(cause.stack ?? cause));
  }
}
