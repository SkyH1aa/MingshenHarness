import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Reuse the isolated Electron bootstrap and network guard in memory.
const source = await readFile(new URL("./v138-context-order-smoke.mjs", import.meta.url), "utf8");
const start = '  stage = "main-event-order";';
const end = '  stage = "final-audit";';
assert.equal(source.split(start).length, 2, "Expected one context-test start marker");
assert.equal(source.split(end).length, 2, "Expected one context-test end marker");
const begin = source.indexOf(start);
const finish = source.indexOf(end, begin);
assert.ok(finish > begin, "Sidebar checks require a complete fixture setup");
const orbit = process.env.MSH_SIDEBAR_ORBIT === "1";

const checks = String.raw`
  stage = "sidebar-setup";
  async function visible(selector) {
    return desktop.evaluate("[...document.querySelectorAll(" + quote(selector) + ")].filter(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none'}).length");
  }
  async function screenshot(name) {
    const image = await desktop.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    await writeFile(join(evidence, name + ".png"), Buffer.from(image.data, "base64"));
  }
  await until(desktop, 'Boolean(document.querySelector("[data-testid=project-select]"))');
  assert.equal(await visible('[data-testid=project-select]'), 1, "Project selector should be visible once");
  assert.equal(await visible('[data-testid=session-view-toggle]'), 1, "Project/branch control should be visible");
  assert.ok(await visible('[data-testid=session-group]') > 0, "A project group should be visible");
  pass("Project picker, project/branch switch and workspace group are available in the main window.");

  stage = "sidebar-project-switch";
  const select = 'document.querySelector("[data-testid=project-select]")';
  const options = await desktop.evaluate('[...' + select + '.options].map(option=>({value:option.value,text:option.textContent}))');
  assert.ok(options.length >= 3, "All three populated workspaces must be selectable");
  for (const name of ["beta", "alpha"]) {
    await desktop.evaluate('(()=>{const el=' + select + ';el.value=' + quote(workspaces[name]) + ';el.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
    await until(desktop, select + '.value===' + quote(workspaces[name]));
    await until(desktop, 'Boolean(document.querySelector(' + quote('[data-session-id="' + fixture.sessions[name].id + '"] .session-row--selected') + '))');
  }
  pass("Selecting another populated project switches to its conversation and returns to the original project.");

  stage = "sidebar-project-search";
  const search = 'document.querySelector(".session-search input, input[placeholder*=搜索会话], input[placeholder*=Search]")';
  await until(desktop, 'Boolean(' + search + ')');
  const term = "Context fixture alpha";
  await desktop.evaluate('(' + search + ').focus();true');
  await desktop.send("Input.insertText", { text: term });
  await until(desktop, '(' + search + ').value===' + quote(term));
  await desktop.evaluate('(' + search + ').select();true');
  await desktop.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await desktop.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace" });
  await until(desktop, '(' + search + ').value === ""');
  pass("Conversation search accepts input and can be cleared.");

  stage = "sidebar-inspector";
  if (!(await visible('.workspace-panel'))) {
    await click(desktop, ${orbit} ? 'document.querySelector("[data-orbit-action=panels]")' : 'document.querySelector("button[aria-label=打开工作区]")');
  }
  await until(desktop, 'Boolean(document.querySelector(".workspace-panel")?.getClientRects().length)');
  for (const tab of ["review", "files", "terminal", "tasks", "review"]) {
    const button = 'document.querySelector(' + quote('.workspace-tab[data-workspace-tab="' + tab + '"]') + ')';
    await click(desktop, button);
    await until(desktop, 'document.querySelector(".workspace-panel")?.dataset.workspaceTab === ' + quote(tab));
    observations.push({ stage, tab, visiblePanel: await desktop.evaluate('document.querySelector(".workspace-panel")?.innerText.slice(0,800)') });
  }
  pass("Review, files and terminal tabs switch through their normal controls.");

  if (${orbit}) {
    stage = "sidebar-orbit-agents";
    await click(desktop, 'document.querySelector(".orbit-workspace-header [data-layout=agents]")');
    await until(desktop, 'document.querySelector(".workspace-panel")?.dataset.workspaceTab === "tasks"');
    await until(desktop, 'document.querySelector(".task-workbench")?.dataset.taskView === "agents"');
    pass("The collaboration layout opens the Agents task view.");
    await click(desktop, 'document.querySelector("[data-task-tab=plan]")');
    await until(desktop, 'document.querySelector(".task-workbench")?.innerText.includes("检查项目与验证结果")');
    await screenshot('orbit-task-plan-zh');
    pass("The task view displays a persisted plan step.");
    await click(desktop, 'document.querySelector(".workspace-tab[data-workspace-tab=review]")');
    await until(desktop, 'document.querySelector(".workspace-panel")?.dataset.workspaceTab === "review"');
    const sessionScope = '[...document.querySelectorAll(".local-review__scopes button")].find(b=>b.textContent.trim()==="会话")';
    await click(desktop, sessionScope);
    await until(desktop, 'Boolean((' + sessionScope + ')?.getAttribute("aria-selected")==="true")');
    pass("Review can switch to the session scope after opening the Agents view.");
  }

  stage = "plan-long-owner-layout";
  await click(desktop, 'document.querySelector(".workspace-tab[data-workspace-tab=tasks]")');
  await until(desktop, 'document.querySelector(".workspace-panel")?.dataset.workspaceTab === "tasks"');
  const planTab = 'document.querySelector("[data-task-tab=plan]")';
  await until(desktop, 'Boolean(' + planTab + ')');
  await click(desktop, planTab);
  await until(desktop, 'Boolean(document.querySelector(".plan-step__content"))');
  // The fixture augments an actual rendered step with an active claim and dependency.
  // It checks the same DOM and styles used by a persisted claim without starting a model run.
  await desktop.evaluate("(()=>{const step=document.querySelector('.plan-step');const body=step.querySelector('.plan-step__content');body.querySelector('strong').textContent='增量接入1201，补齐安全适配、缓存版本和离线回归';const status=body.querySelector('.plan-step__status');status.textContent='执行中';const owner=document.createElement('span');owner.className='plan-step__owner';owner.textContent='fcca843a-934d-45b3-96e3-cae23257470c';status.append(owner);const dependency=document.createElement('small');dependency.textContent='依赖步骤 1';body.append(dependency);return true})()");
  for (const width of [180, 340]) {
    await desktop.evaluate('document.querySelector(".plan-steps").style.width=' + quote(width + 'px'));
    // An occluded Chromium window may suspend animation frames. The subsequent
    // bounding-box reads force layout even when the timeout wins this race.
    await desktop.evaluate('Promise.race([new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))),new Promise(done=>setTimeout(done,250))])');
    const layout = await desktop.evaluate("(()=>{const step=document.querySelector('.plan-step'),content=step.querySelector('.plan-step__content');const title=content.querySelector('strong'),owner=content.querySelector('.plan-step__owner');const bounds=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};return {step:bounds(step),content:bounds(content),title:bounds(title),owner:bounds(owner),text:content.innerText,controls:[...step.querySelectorAll('button')].map(e=>({label:e.getAttribute('aria-label'),rect:bounds(e)}))}})()");
    observations.push({stage,width,layout});
    assert.ok(layout.content.width >= width - 90, 'Task title must retain available row width');
    assert.ok(layout.title.height < 140, 'Task title must not wrap into a vertical column');
    assert.ok(layout.owner.left >= layout.content.left - 1 && layout.owner.right <= layout.content.right + 1, 'Owner must stay inside content');
    assert.ok(layout.text.includes('执行中') && layout.text.includes('fcca843a-934d-45b3-96e3-cae23257470c') && layout.text.includes('依赖步骤 1'));
    assert.equal(layout.controls.length, 2);
    assert.ok(layout.controls.every(control => control.label && control.rect.width > 0 && control.rect.height > 0));
    await screenshot('plan-long-owner-' + width);
  }
  await desktop.evaluate('document.querySelector(".plan-steps").style.removeProperty("width");true');
  pass("Plan title, complete owner ID, status, dependency and labelled actions fit narrow and wide rows.");

  stage = "sidebar-layout";
  for (const [width, height] of [[1440, 900], [1024, 768], [800, 600]]) {
    await desktop.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await desktop.evaluate('Promise.race([new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))),new Promise(done=>setTimeout(done,250))])');
    const measurement = await desktop.evaluate('(()=>{const s=["[data-testid=project-select]","[data-testid=session-view-toggle]",".workspace-panel__header"];return s.map(selector=>{const e=document.querySelector(selector),r=e?.getBoundingClientRect();return {selector,rect:r?{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}:null,viewport:{width:innerWidth,height:innerHeight}}})})()');
    observations.push({ stage, width, height, measurement });
    await screenshot('sidebars-' + width);
    if (width === 1440) assert.ok(measurement.every(item => item.rect?.width > 0 && item.rect?.height > 0), "Both sidebars must be visible in the wide window");
    for (const item of measurement) {
      if (!item.rect || item.rect.width === 0 || item.rect.height === 0) continue;
      assert.ok(item.rect.left >= -1 && item.rect.right <= width + 1 && item.rect.top >= -1 && item.rect.bottom <= height + 1,
        width + ': ' + item.selector + ' extends outside the viewport');
    }
  }
  pass("Sidebar controls stay within the viewport at 1440, 1024 and 800 pixels.");
  if (${orbit}) {
    stage = "sidebar-orbit-english";
    await desktop.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await click(desktop, 'document.querySelector(\'button[aria-label="中文 / English"]\')');
    await until(desktop, 'document.documentElement.lang === "en"');
    await click(desktop, 'document.querySelector(".workspace-tab[data-workspace-tab=tasks]")');
    await until(desktop, 'document.querySelector(".workspace-panel")?.dataset.workspaceTab === "tasks"');
    await screenshot('orbit-task-en-1440');
    assert.ok(await visible('[data-testid=project-select]') && await visible('.workspace-panel__header'));
    pass("The English task view and project selector remain accessible at wide size.");
  }
`;

const helperUrl = pathToFileURL(resolve("scripts/experimental-executable.mjs")).href;
const prepared = `${source.slice(0, begin)}${checks.replaceAll('${orbit}', String(orbit))}${source.slice(finish)}`
  .replace("executionMode:'host',agentMode:'code'", "executionMode:'host',agentMode:name==='beta'?'work':'code'")
  .replace("interfaceStyle:'simple',defaultLayout:'chat'", `interfaceStyle:'${orbit ? "orbit" : "simple"}',defaultLayout:'chat'`)
  .replace('    return{providerId:p.id,modelId:model.id,sessions};', `    const state=await window.mingshen.getWorkbench(sessions.alpha.id);
    await window.mingshen.updatePlan({sessionId:sessions.alpha.id,revision:state.plan.revision,steps:[{id:'sidebar-fixture-step',content:'检查项目与验证结果',status:'in_progress',priority:'medium',updatedAt:new Date().toISOString()}]});
    localStorage.setItem('mingshen.theme','day');
    return{providerId:p.id,modelId:model.id,sessions};`)
  .replace('"./experimental-executable.mjs"', JSON.stringify(helperUrl))
  .replaceAll("v138-context-order-", "v138-sidebar-")
  .replace('  console.error(failure);', `  console.error({stage: failure.stage, message: failure.message});
  if (desktop) {
    const page = await desktop.evaluate('({url:location.href,html:document.body.innerText.slice(0,5000),classes:document.body.className})').catch(() => null);
    observations.push({stage:'failure-page',page});
    const image = await desktop.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false}).catch(() => null);
    if(image?.data)await writeFile(join(evidence,'failure.png'),Buffer.from(image.data,'base64'));
  }`)
  .replace('scope: "Synthetic runtime events and real renderer behavior; does not verify filesystem diff scanning."',
    'scope: "Isolated Electron sidebar navigation and viewport checks with provider and network requests blocked."');
await import(`data:text/javascript;base64,${Buffer.from(prepared).toString("base64")}`);
