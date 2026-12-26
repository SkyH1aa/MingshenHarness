import assert from "node:assert/strict";
import { sleep, waitFor } from "./desktop-smoke-fixture.mjs";
import { createV1392DesktopFixture } from "./v1392-desktop-fixture.mjs";

// Requires the root-selected build receipt in MSH_1392_BUILD_ID and
// MSH_1392_HTML_SHA256, plus --run-after-root-clearance. Never selects an old build.
const q = JSON.stringify;
const query = (selector) => `document.querySelector(${q(selector)})`;
const initialPrompt = "V1401_STEERING_INITIAL_PROMPT";
const originalEditText = "V1401_STEERING_EDIT_ORIGINAL_5821";
const editedText = "V1401_STEERING_EDIT_SAVED_7429";
const removedText = "V1401_STEERING_WITHDRAW_REMOVE_9184";
const firstBoundary = "V1401_STEERING_FIRST_BOUNDARY";
const finalAnswer = "V1401_STEERING_FINAL_ANSWER";
const memorySummary =
  "本次隔离桌面会话已完成运行中补充消息的编辑与撤回验证，仅保留修改后的补充内容并用于后续模型请求，任务完成状态自动清空且刷新后不残留。";

const controlSelectors = [
  "chat-steering-edit",
  "chat-steering-withdraw",
  "chat-steering-editor",
  "chat-steering-save",
  "chat-steering-cancel",
];
const controlQuery = controlSelectors
  .map((id) => `[data-testid="${id}"]`)
  .join(",");

let initialHeld = null;
let continuationHeld = null;
let requestNumber = 0;

function collectStrings(value, output = []) {
  if (typeof value === "string") output.push(value);
  else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, output);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectStrings(item, output);
  }
  return output;
}

function occurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function holdResponse(response, kind) {
  response.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  response.write(
    `data: ${q({
      type: "response.output_text.delta",
      delta: `V1401_STEERING_${kind}_OPEN`,
    })}\n\n`,
  );
}

const fixture = await createV1392DesktopFixture({
  respond: async ({ body, response, finish }) => {
    if (body.instructions?.includes("[PROJECT_MEMORY_SUMMARY]")) {
      return finish(memorySummary);
    }
    if ((body.instructions ?? "").includes("会话标题生成")) {
      return finish("1.4.01 本地验收");
    }
    const inputText = collectStrings(body.input).join("\n");
    requestNumber += 1;
    if (inputText.includes(editedText)) {
      assert.ok(initialHeld, "Continuation arrived before the first response was held");
      assert.equal(continuationHeld, null, "Only one continuation response may be held");
      assert.ok(requestNumber <= 2, `Unexpected continuation request ${requestNumber}`);
      holdResponse(response, "CONTINUATION");
      continuationHeld = { response, finish, body, inputText };
      return;
    }
    if (inputText.includes(initialPrompt)) {
      assert.equal(requestNumber, 1, `Unexpected initial request number ${requestNumber}`);
      assert.equal(initialHeld, null, "The initial response was already held");
      holdResponse(response, "INITIAL");
      initialHeld = { response, finish, body, inputText };
      return;
    }
    throw new Error(
      `Unexpected synthetic model request ${requestNumber}: ${inputText.slice(0, 600)}`,
    );
  },
});

const evaluate = (expression) => fixture.renderer.evaluate(expression);
const wait = (expression, timeout = 30_000) =>
  waitFor(fixture.renderer, expression, timeout);

async function waitHost(check, label, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await sleep(40);
  }
  throw new Error(
    `Timed out waiting for ${label}; requestNumber=${requestNumber}, ` +
      `initialHeld=${Boolean(initialHeld)}, continuationHeld=${Boolean(continuationHeld)}`,
  );
}

let sessionId;

async function selectSession(id) {
  const row = `document.querySelector(${q(`[data-session-id="${id}"] .session-row`)})`;
  const group = "document.querySelector('.session-group__header[aria-expanded=false]')";
  await wait(`Boolean(${row} || ${group})`);
  if (!(await evaluate(`Boolean(${row})`))) await fixture.click(group);
  await wait(`Boolean(${row})`);
  if (!(await evaluate(`${row}.classList.contains('session-row--selected')`))) {
    await fixture.click(row);
  }
  await wait(`${row}?.classList.contains('session-row--selected')`);
}

function pendingTextsEqualExpression(texts) {
  const expected = q(q(texts));
  return `window.mingshen.getRunSteering(${q(sessionId)}).then(state=>{
    const actual=(state?.messages??[]).filter(message=>message.status==="pending").map(message=>message.text);
    return JSON.stringify(actual)===${expected};
  })`;
}

async function sendSteering(text) {
  await wait(
    `Boolean(document.querySelector('[data-testid="chat-composer-input"]')&&!document.querySelector('[data-testid="chat-composer-input"]').disabled)`,
  );
  await fixture.fill(query('[data-testid="chat-composer-input"]'), text);
  await wait(
    `document.querySelector('[data-testid="chat-composer-input"]')?.value===${q(text)}`,
  );
  await wait(
    `(()=>{const button=document.querySelector('[data-testid="chat-steering-send"]');return Boolean(button&&!button.disabled&&button.getClientRects().length)})()`,
  );
  await fixture.click(query('[data-testid="chat-steering-send"]'));
  await wait(
    `window.mingshen.getRunSteering(${q(sessionId)}).then(state=>(state?.messages??[]).some(message=>message.text===${q(text)}&&message.status==="pending"))`,
  );
  await wait(
    `[...document.querySelectorAll('[data-testid="chat-steering-message"][data-status="pending"]')].some(node=>node.textContent.includes(${q(text)}))`,
  );
  await wait(
    `document.querySelector('[data-testid="chat-composer-input"]')?.value===""`,
  );
}

function itemControlExpression(status, text, testId) {
  return `(()=>{
    const item=[...document.querySelectorAll('[data-testid="chat-steering-message"]')]
      .find(node=>node.dataset.status===${q(status)}&&node.textContent.includes(${q(text)}));
    const control=item?.querySelector('[data-testid="${testId}"]');
    return control&&!control.disabled&&control.getClientRects().length?control:null;
  })()`;
}

const saveControlExpression = `(()=>{
  const editor=document.querySelector('[data-testid="chat-steering-editor"]');
  const item=editor?.closest('[data-testid="chat-steering-message"]');
  const control=item?.querySelector('[data-testid="chat-steering-save"]');
  return control&&!control.disabled&&control.getClientRects().length?control:null;
})()`;

try {
  const { localOrigin, secret } = await fixture.open();
  fixture.setStage("steering-setup");
  sessionId = await evaluate(`(async()=>{
    const api=window.mingshen;
    const provider=await api.createProvider({
      name:'Local steering fixture',
      baseUrl:${q(`${localOrigin}/v1`)},
      protocol:'openai_responses',
      authMode:'bearer',
      apiKey:${q(secret)},
      keyLabel:'Fixture',
      neverReveal:true
    });
    const catalog=await api.createModel({
      providerId:provider.id,
      modelId:'v1392-desktop-fixture',
      displayName:'Steering fixture',
      contextWindow:128000,
      maxOutputTokens:4096,
      inputModalities:['text'],
      toolCalls:false,
      parallelToolCalls:false,
      reasoningLevels:[],
      anthropicNoneBehavior:'disabled'
    });
    await api.setProjectTrust(${q(fixture.workspace)},true);
    for(const server of await api.listMcpServers())if(server.enabled)await api.setMcpServerEnabled(server.id,false);
    return (await api.createSession({
      title:'Steering UI check',
      providerId:provider.id,
      modelId:catalog.models[0].id,
      workspacePath:${q(fixture.workspace)},
      reasoningLevel:null,
      permissionMode:'full_access',
      approvalMode:'manual',
      executionMode:'host',
      agentMode:'code'
    })).id;
  })()`);

  await fixture.reload("simple");
  await selectSession(sessionId);
  await wait(
    `Boolean(document.querySelector('[data-testid="chat-composer-input"]')&&!document.querySelector('[data-testid="chat-composer-input"]').disabled)`,
  );
  assert.equal(
    await evaluate(`Boolean(document.querySelector('[data-testid="chat-steering-tray"]'))`),
    false,
    "The steering tray must be absent before guidance is queued",
  );

  fixture.setStage("initial-prompt-held");
  await fixture.fill(query('[data-testid="chat-composer-input"]'), initialPrompt);
  await wait(
    `document.querySelector('[data-testid="chat-composer-input"]')?.value===${q(initialPrompt)}`,
  );
  await wait(
    `(()=>{const button=document.querySelector('[data-testid="chat-composer-send"]');return Boolean(button&&!button.disabled&&button.getClientRects().length)})()`,
  );
  await fixture.click(query('[data-testid="chat-composer-send"]'));
  await waitHost(() => initialHeld, "initial held model response");
  await wait(
    `window.mingshen.getRunSteering(${q(sessionId)}).then(state=>Boolean(state?.accepting&&state.runId))`,
  );
  const runId = await evaluate(
    `window.mingshen.getRunSteering(${q(sessionId)}).then(state=>state?.runId??null)`,
  );
  assert.ok(runId, "The active run must expose a run ID for steering");

  fixture.setStage("pending-steering");
  await sendSteering(originalEditText);
  await sendSteering(removedText);
  await wait(pendingTextsEqualExpression([originalEditText, removedText]));
  await wait(
    `document.querySelectorAll('[data-testid="chat-steering-message"][data-status="pending"]').length===2`,
  );

  fixture.setStage("edit-pending-steering");
  await fixture.click(
    itemControlExpression("pending", originalEditText, "chat-steering-edit"),
  );
  await wait(`Boolean(document.querySelector('[data-testid="chat-steering-editor"]'))`);
  await fixture.fill(query('[data-testid="chat-steering-editor"]'), editedText);
  await wait(
    `document.querySelector('[data-testid="chat-steering-editor"]')?.value===${q(editedText)}`,
  );
  await wait(`Boolean(${saveControlExpression})`);
  await fixture.click(saveControlExpression);
  await wait(pendingTextsEqualExpression([editedText, removedText]));
  await wait(`!document.querySelector('[data-testid="chat-steering-editor"]')`);
  await wait(`(()=>{
    const nodes=[...document.querySelectorAll('[data-testid="chat-steering-message"][data-status="pending"]')];
    return nodes.length===2&&nodes.some(node=>node.textContent.includes(${q(editedText)}))&&nodes.some(node=>node.textContent.includes(${q(removedText)}))&&nodes.every(node=>!node.textContent.includes(${q(originalEditText)}));
  })()`);

  fixture.setStage("withdraw-pending-steering");
  await fixture.click(
    itemControlExpression("pending", removedText, "chat-steering-withdraw"),
  );
  await wait(pendingTextsEqualExpression([editedText]));
  await wait(`(()=>{
    const nodes=[...document.querySelectorAll('[data-testid="chat-steering-message"][data-status="pending"]')];
    return nodes.length===1&&nodes[0].textContent.includes(${q(editedText)})&&!nodes[0].textContent.includes(${q(removedText)});
  })()`);
  const pendingInspection = await evaluate(`(()=>{
    const nodes=[...document.querySelectorAll('[data-testid="chat-steering-message"]')];
    return nodes.map(node=>({
      status:node.dataset.status,
      text:node.querySelector('p')?.textContent?.trim()??'',
      controls:${q(controlSelectors)}.filter(id=>node.querySelector('[data-testid="'+id+'"]'))
    }));
  })()`);
  assert.equal(pendingInspection.length, 1, q(pendingInspection));
  assert.equal(pendingInspection[0].status, "pending");
  assert.equal(pendingInspection[0].text, editedText);
  assert.ok(
    pendingInspection[0].controls.includes("chat-steering-edit"),
    "Pending guidance must expose an edit control",
  );
  assert.ok(
    pendingInspection[0].controls.includes("chat-steering-withdraw"),
    "Pending guidance must expose a withdraw control",
  );
  fixture.checks.push({
    name: "steering-pending-edit-and-withdraw",
    runId,
    pendingInspection,
  });
  await fixture.capture("steering-pending-edited-and-withdrawn");

  fixture.setStage("continuation-held");
  const first = await waitHost(() => initialHeld, "first held response object");
  assert.equal(first.response.writableEnded, false, "The first synthetic stream must still be open");
  initialHeld.finish(firstBoundary);
  const continuation = await waitHost(
    () => continuationHeld,
    "held continuation model response",
  );
  assert.equal(
    continuation.response.writableEnded,
    false,
    "The continuation stream must remain open while delivered guidance is inspected",
  );
  assert.equal(
    occurrences(continuation.inputText, editedText),
    1,
    "Edited guidance must reach the continuation request exactly once",
  );
  assert.equal(
    occurrences(continuation.inputText, removedText),
    0,
    "Withdrawn guidance must not reach the continuation request",
  );
  assert.equal(
    occurrences(continuation.inputText, originalEditText),
    0,
    "The pre-edit guidance must not reach the continuation request",
  );
  assert.equal(
    occurrences(continuation.inputText, initialPrompt),
    1,
    "The original user prompt must remain in the continuation context",
  );
  fixture.checks.push({
    name: "steering-continuation-request",
    requestNumber: requestNumber,
    editedOccurrences: occurrences(continuation.inputText, editedText),
    removedOccurrences: occurrences(continuation.inputText, removedText),
    originalEditOccurrences: occurrences(continuation.inputText, originalEditText),
    initialOccurrences: occurrences(continuation.inputText, initialPrompt),
  });

  fixture.setStage("delivered-held");
  await wait(`(()=>{
    const nodes=[...document.querySelectorAll('[data-testid="chat-steering-message"][data-status="delivered"]')];
    return nodes.length===1&&nodes[0].querySelector('p')?.textContent?.trim()===${q(editedText)};
  })()`);
  await wait(`window.mingshen.getRunSteering(${q(sessionId)}).then(state=>{
    const delivered=(state?.messages??[]).filter(message=>message.status==="delivered");
    return delivered.length===1&&delivered[0].text===${q(editedText)};
  })`);
  const deliveredInspection = await evaluate(`(()=>{
    const items=[...document.querySelectorAll('[data-testid="chat-steering-message"]')];
    return {
      total:items.length,
      delivered:items.filter(item=>item.dataset.status==="delivered").map(item=>({
        text:item.querySelector('p')?.textContent?.trim()??'',
        controls:[...item.querySelectorAll(${q(controlQuery)})].map(control=>control.dataset.testid)
      }))
    };
  })()`);
  assert.equal(deliveredInspection.total, 1, q(deliveredInspection));
  assert.equal(deliveredInspection.delivered.length, 1, q(deliveredInspection));
  assert.equal(deliveredInspection.delivered[0].text, editedText);
  assert.deepEqual(
    deliveredInspection.delivered[0].controls,
    [],
    "Delivered guidance must not expose edit or withdraw controls",
  );
  fixture.checks.push({
    name: "steering-delivered-read-only",
    ...deliveredInspection,
  });
  await fixture.capture("steering-delivered-while-continuation-open");

  fixture.setStage("completion-clears-steering");
  continuation.finish(finalAnswer);
  await waitFor(
    fixture.renderer,
    `window.mingshen.getSessionRunState(${q(sessionId)}).then(run=>run?.status==='completed')`,
    90_000,
  );
  await wait(
    `!document.querySelector('[data-testid="chat-steering-tray"]')&&!document.querySelector('[data-testid="chat-steering-message"]')`,
  );
  await wait(
    `window.mingshen.getRunSteering(${q(sessionId)}).then(state=>state===null)`,
  );
  const clearedState = await evaluate(
    `window.mingshen.getRunSteering(${q(sessionId)})`,
  );
  assert.equal(clearedState, null, "Completed runs must clear the persisted steering state");
  await wait(
    `window.mingshen.getSessionMessages(${q(sessionId)}).then(messages=>JSON.stringify(messages).includes(${q(finalAnswer)}))`,
  );
  const history = await evaluate(
    `window.mingshen.getSessionMessages(${q(sessionId)}).then(messages=>messages.map(message=>({
      role:message.role,
      text:(message.parts??[]).filter(part=>part.type==="text").map(part=>part.text).join("")
    })))`,
  );
  const userTexts = history.filter((message) => message.role === "user").map((m) => m.text);
  assert.equal(
    userTexts.filter((text) => text === initialPrompt).length,
    1,
    q(userTexts),
  );
  assert.equal(
    userTexts.filter((text) => text === editedText).length,
    1,
    q(userTexts),
  );
  assert.equal(
    userTexts.some((text) => text.includes(originalEditText)),
    false,
    "The edited-away guidance text must not remain in persisted user history",
  );
  assert.equal(
    userTexts.some((text) => text.includes(removedText)),
    false,
    "Withdrawn guidance must not appear in persisted user history",
  );
  fixture.checks.push({
    name: "steering-cleared-after-completion",
    persistedState: clearedState,
    trayPresent: await evaluate(
      `Boolean(document.querySelector('[data-testid="chat-steering-tray"]'))`,
    ),
    userTexts,
  });
  await fixture.capture("steering-completed-tray-cleared");

  fixture.setStage("reloaded-without-steering");
  await fixture.reload("simple");
  await selectSession(sessionId);
  await wait(
    `Boolean(document.querySelector('[data-testid="chat-composer-input"]'))`,
  );
  assert.equal(
    await evaluate(
      `Boolean(document.querySelector('[data-testid="chat-steering-tray"]'))`,
    ),
    false,
    "Reloading a completed conversation must not resurrect the steering tray",
  );
  const reloadedState = await evaluate(
    `window.mingshen.getRunSteering(${q(sessionId)})`,
  );
  assert.equal(reloadedState, null, "Reloaded completed conversation must have no steering state");
  const reloadedHistory = await evaluate(
    `window.mingshen.getSessionMessages(${q(sessionId)}).then(messages=>messages.map(message=>({
      role:message.role,
      text:(message.parts??[]).filter(part=>part.type==="text").map(part=>part.text).join("")
    })))`,
  );
  assert.deepEqual(
    reloadedHistory.filter((message) => message.role === "user").map((m) => m.text),
    userTexts,
    "Reloaded history must preserve the same user and steering messages",
  );
  fixture.checks.push({
    name: "steering-cleared-after-reload",
    persistedState: reloadedState,
    trayPresent: await evaluate(
      `Boolean(document.querySelector('[data-testid="chat-steering-tray"]'))`,
    ),
    messageCount: reloadedHistory.length,
  });
  await fixture.capture("steering-reloaded-tray-cleared");
  await fixture.close();
} catch (error) {
  await fixture.close(error);
}
