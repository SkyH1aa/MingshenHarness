import assert from "node:assert/strict";
import { sleep, waitFor } from "./desktop-smoke-fixture.mjs";
import { createV1392DesktopFixture } from "./v1392-desktop-fixture.mjs";

// Requires the root-selected build receipt in MSH_1392_BUILD_ID and
// MSH_1392_HTML_SHA256, plus --run-after-root-clearance. Never selects an old build.
const q = JSON.stringify;
const prompt = "V1401_RECONNECT_SMOKE";
const markers = ["RECONNECT_FIRST_RECOVERY", "RECONNECT_SECOND_RECOVERY", "RECONNECT_THIRD_RECOVERY"];
const retryPattern = /Reconnecting|正在自动尝试重连/i;
let requestCount = 0;
let held;
const fixture = await createV1392DesktopFixture({
  respond: async ({ body, response, finish }) => {
    if (body.instructions?.includes("[PROJECT_MEMORY_SUMMARY]"))
      return finish("本次使用隔离的桌面会话验证网络中断后的重连状态，在输出尚未结束时记录工作流和底部状态，并在多次独立中断后检查任务是否完成。");
    if (!q(body.input).includes(prompt)) return finish("Isolated fixture ready.");
    requestCount++;
    assert.ok(requestCount <= markers.length + 1, `Unexpected model request: ${requestCount}`);
    if (requestCount === 1) {
      response.writeHead(503, { "Content-Type": "text/plain", "retry-after-ms": "1500" });
      response.end("Synthetic temporary failure; no real upstream was contacted.");
      return;
    }
    assert.equal(held, undefined, "Only one synthetic stream may remain open");
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    // Each successful retry replays the old answer and extends it before the next interruption.
    response.write(`data: ${q({ type: "response.output_text.delta", delta: markers.slice(0, requestCount - 1).join("\n") })}\n\n`);
    held = { response, finish, index: requestCount };
  },
});

try {
  const { localOrigin, secret } = await fixture.open();
  const evaluate = (expression) => fixture.renderer.evaluate(expression);
  const wait = (expression, timeout = 20_000) => waitFor(fixture.renderer, expression, timeout);
  const sessionId = await evaluate(`(async()=>{
    const api=window.mingshen;
    const provider=await api.createProvider({name:'Local reconnect fixture',baseUrl:${q(`${localOrigin}/v1`)},protocol:'openai_responses',authMode:'bearer',apiKey:${q(secret)},keyLabel:'Fixture',neverReveal:true});
    const catalog=await api.createModel({providerId:provider.id,modelId:'v1392-desktop-fixture',displayName:'Reconnect fixture',contextWindow:128000,maxOutputTokens:4096,inputModalities:['text'],toolCalls:true,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    await api.setProjectTrust(${q(fixture.workspace)},true);
    for(const server of await api.listMcpServers())if(server.enabled)await api.setMcpServerEnabled(server.id,false);
    await api.setModelRetrySettings({maxRetries:2});
    return (await api.createSession({title:'Reconnect UI check',providerId:provider.id,modelId:catalog.models[0].id,workspacePath:${q(fixture.workspace)},reasoningLevel:null,permissionMode:'full_access',approvalMode:'manual',executionMode:'host',agentMode:'code'})).id;
  })()`);
  await fixture.reload("simple");
  const row = `document.querySelector('[data-session-id="${sessionId}"] .session-row')`;
  const group = "document.querySelector('.session-group__header[aria-expanded=false]')";
  await wait(`Boolean(${row} || ${group})`);
  if (!(await evaluate(`Boolean(${row})`))) await fixture.click(group);
  await wait(`Boolean(${row})`);
  if (!(await evaluate(`${row}.classList.contains('session-row--selected')`))) await fixture.click(row);
  await wait(`${row}?.classList.contains('session-row--selected')`);
  await evaluate(`globalThis.__reconnectEvents=[];window.mingshen.onRuntimeEvent(e=>{
    if(e.type==='activity'&&e.activity.sessionId===${q(sessionId)}&&e.activity.toolName==='model_retry')
      globalThis.__reconnectEvents.push({status:e.activity.status,title:e.activity.title});
  });true`);
  fixture.setStage("initial-failure");
  await evaluate(`window.mingshen.sendChat({sessionId:${q(sessionId)},text:${q(prompt)}})`);
  await wait("globalThis.__reconnectEvents.some(e=>e.status==='running')");
  const firstRetry = await evaluate("globalThis.__reconnectEvents.find(e=>e.status==='running')");
  assert.match(firstRetry.title, /[（(]1\/2[）)]/);
  await fixture.capture("initial-retry-1-of-2");

  const readUi = () => evaluate(`(()=>({
    bottom:document.querySelector('.run-status')?.innerText??'',
    workflow:document.querySelector('.activity-trail')?.innerText??'',
    active:[...document.querySelectorAll('.activity-trail [data-running-activity]')].map(e=>e.innerText),
    events:globalThis.__reconnectEvents,
  }))()`);
  const checkRecovered = async (index) => {
    fixture.setStage(`recovered-stream-${index}`);
    await wait(`document.body.innerText.includes(${q(markers[index - 1])})`);
    await wait(`globalThis.__reconnectEvents.filter(e=>e.status==='completed').length>=${index}`);
    await wait(`!/(Reconnecting|正在自动尝试重连)/i.test(document.querySelector('.run-status')?.innerText??'')`);
    const ui = await readUi();
    assert.ok(ui.bottom.trim(), "Bottom run status must remain visible during a held stream");
    assert.ok(ui.workflow.trim(), "The real workflow must remain visible during a held stream");
    assert.doesNotMatch(ui.bottom, retryPattern);
    assert.ok(ui.active.every(text => !retryPattern.test(text)), q(ui));
    assert.match(ui.workflow, /Connection recovered|连接已恢复/);
    assert.equal(await evaluate(`window.mingshen.getSessionRunState(${q(sessionId)}).then(r=>r?.status)`), "running");
    assert.equal(held?.index, index + 1);
    assert.equal(held.response.writableEnded, false, "The stream must still be open when recovery is observed");
    await fixture.capture(`recovered-open-stream-${index}`);
    // Observe a stable interval instead of only a transient activity update.
    await sleep(750);
    const stable = await readUi();
    assert.doesNotMatch(stable.bottom, retryPattern);
    assert.ok(stable.active.every(text => !retryPattern.test(text)), q(stable));
    fixture.checks.push({ name: `recovered-open-stream-${index}`, ...stable });
  };

  await checkRecovered(1);
  for (let index = 2; index <= markers.length; index++) {
    fixture.setStage(`disconnection-${index}`);
    const interrupted = held;
    held = undefined;
    interrupted.response.end(); // Valid delta followed by EOF without response.completed.
    await wait(`globalThis.__reconnectEvents.filter(e=>e.status==='running').length>=${index}`);
    const retries = await evaluate("globalThis.__reconnectEvents.filter(e=>e.status==='running')");
    assert.equal(retries.length, index, q(retries));
    assert.ok(retries.every(event => /[（(]1\/2[）)]/.test(event.title)), q(retries));
    fixture.checks.push({ name: `disconnection-${index}-resets-to-1-of-2`, retries });
    await fixture.capture(`disconnection-${index}-retry-1-of-2`);
    await checkRecovered(index);
  }
  fixture.setStage("complete");
  const successful = held;
  held = undefined;
  successful.finish("\nRECONNECT_FINAL_COMPLETE");
  await wait(`window.mingshen.getSessionRunState(${q(sessionId)}).then(r=>r?.status==='completed')`, 60_000);
  await wait("document.body.innerText.includes('RECONNECT_FINAL_COMPLETE')");
  assert.equal(requestCount, markers.length + 1);
  const saved = await evaluate(`window.mingshen.getSessionMessages(${q(sessionId)}).then(messages=>messages.filter(m=>m.role==='assistant').map(m=>m.parts.filter(p=>p.type==='text').map(p=>p.text).join('')))`);
  assert.deepEqual(saved, [[...markers, "RECONNECT_FINAL_COMPLETE"].join("\n")]);
  const completed = await readUi();
  assert.doesNotMatch(completed.bottom, retryPattern);
  assert.ok(completed.active.every(text => !retryPattern.test(text)), q(completed));
  fixture.checks.push({ name: "completed-after-three-independent-disconnections", requestCount, ...completed });
  await fixture.capture("completed");
  await fixture.close();
} catch (error) {
  await fixture.close(error);
}
