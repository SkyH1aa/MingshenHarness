import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { waitFor } from "./desktop-smoke-fixture.mjs";
import { createV1392DesktopFixture } from "./v1392-desktop-fixture.mjs";

const q = JSON.stringify;
const source = "export const first = 1;\nexport const second = 2;";
const operations = [
  ["write_file", { path: "sample.ts", content: source }],
  ["create_document", { path: "report.docx", title: "Report", blocks: [{ type: "paragraph", text: "Verified report" }] }],
];
const fixture = await createV1392DesktopFixture({
  respond: async ({ body, finish, receipt }) => {
    const task = operations[receipt.functions.length];
    if (body.instructions?.includes("[PROJECT_MEMORY_SUMMARY]")) return finish("Verified the sample report and two lines of source code in the isolated workspace. No additional operations needed.");
    if (!task || !q(body.input).includes("APPROVAL_DIFF_TEST")) return finish("Verification finished.");
    const [name, args] = task;
    finish("", [{ type: "function_call", call_id: `check-${receipt.index}`, name, arguments: q(args) }]);
  },
});

try {
  const { localOrigin, secret } = await fixture.open();
  const evaluate = (expression) => fixture.renderer.evaluate(expression);
  const wait = (expression) => waitFor(fixture.renderer, expression, 15_000);
  const [approvalId, fileId] = await evaluate(`(async()=>{
    const api=window.mingshen;
    const provider=await api.createProvider({name:'Local fixture',baseUrl:${q(`${localOrigin}/v1`)},protocol:'openai_responses',authMode:'bearer',apiKey:${q(secret)},keyLabel:'Fixture',neverReveal:true});
    const catalog=await api.createModel({providerId:provider.id,modelId:'v1392-desktop-fixture',displayName:'Fixture',contextWindow:128000,maxOutputTokens:4096,inputModalities:['text'],toolCalls:true,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    await api.setProjectTrust(${q(fixture.workspace)},true);
    for(const server of await api.listMcpServers())if(server.enabled)await api.setMcpServerEnabled(server.id,false);
    const create = async permissionMode => (await api.createSession({title:'Check '+permissionMode,providerId:provider.id,modelId:catalog.models[0].id,workspacePath:${q(fixture.workspace)},reasoningLevel:null,permissionMode,approvalMode:'manual',executionMode:'host',agentMode:'code'})).id;
    return [await create('request_approval'),await create('full_access')];
  })()`);
  const select = async (id) => {
    await fixture.reload("simple");
    const selector = `[data-session-id="${id}"] .session-row`;
    const row = `document.querySelector(${q(selector)})`;
    const group = `document.querySelector('.session-group__header[aria-expanded=false]')`;
    await wait(`Boolean(${row} || ${group})`);
    if (!(await evaluate(`Boolean(${row})`))) await fixture.click(group);
    await wait(`Boolean(${row})`);
    if (!(await evaluate(`${row}.classList.contains('session-row--selected')`))) await fixture.click(row);
    await wait(`${row}?.classList.contains('session-row--selected')`);
  };
  await select(approvalId);
  await evaluate(`window.mingshen.sendChat({sessionId:${q(approvalId)},text:'APPROVAL_DIFF_TEST'})`);
  for (const [name] of operations) {
    fixture.setStage(`deny-${name}`);
    const button = "document.querySelector('.approval-panel .approval-panel__actions .btn--danger:not(:disabled)')";
    await wait(`Boolean(${button}) && window.mingshen.getApprovalState().then(s=>s.requests.some(r=>r.toolName===${q(name)}))`);
    await fixture.capture(`deny-${name}`);
    await fixture.click(button);
  }
  await wait(`window.mingshen.getApprovalState().then(s=>s.requests.length===0)`);
  await wait(`window.mingshen.getSessionRunState(${q(approvalId)}).then(run=>run?.status==='completed')`);
  await select(fileId);
  fixture.setStage("write");
  await evaluate(`window.mingshen.sendChat({sessionId:${q(fileId)},text:'APPROVAL_DIFF_TEST'})`);
  await waitFor(fixture.renderer, `window.mingshen.getSessionRunState(${q(fileId)}).then(run=>run?.status==='completed')`, 90_000);
  assert.equal(await readFile(join(fixture.workspace, "sample.ts"), "utf8"), source);
  const { size } = await stat(join(fixture.workspace, "report.docx"));
  const expectedSize = `${(size / 1024).toFixed(1)} KiB`;
  for (const stage of ["completed", "reloaded"]) {
    fixture.setStage(stage);
    if (stage === "reloaded") await select(fileId);
    const files = "[...document.querySelectorAll('.run-summary__file-open')].map(el=>el.textContent)";
    await wait(`${files}.length>=2`);
    const rows = await evaluate(files);
    assert.ok(rows.some(row=>row.includes("sample.ts") && /\+2\s*-0/.test(row)), q(rows));
    assert.ok(rows.some(row=>row.includes("report.docx") && row.includes(expectedSize)), q(rows));
    assert.doesNotMatch(await evaluate("document.body.innerText"), /\+0\s*-0/);
    await fixture.capture(stage);
    fixture.checks.push({ name: stage, rows, size });
  }
  await fixture.close();
} catch (error) {
  await fixture.close(error);
}
