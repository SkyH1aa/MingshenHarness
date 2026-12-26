import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { cpus, release, totalmem } from "node:os";
import { join } from "node:path";
import { sleep, waitFor } from "./desktop-smoke-fixture.mjs";
import { createV1392DesktopFixture } from "./v1392-desktop-fixture.mjs";

const q = JSON.stringify;
const prompt = `LONG_MARKDOWN_PHYSICS_${randomUUID()}`;
const sections = Array.from({ length: 240 }, (_, index) => {
  const n = index + 1;
  return `## 第 ${n} 题：均匀电阻丝与平衡电桥\n\n${
    "当电压表读数为零时，滑动触点两侧的电势相等。检查边界条件、量纲、代数推导与物理含义，并验证极限情形和单位换算。".repeat(3)
  }**结论**由 $R_${n}=\\rho L_${n}/A$ 得到。\n\n\\[\n\\frac{R_{AS}}{R_{SB}}=\\frac{y}{x-y},\\qquad 0 < y < x\n\\]\n\n$$\nE_${n}=\\frac{1}{2}mv^2\n$$\n\n- 保持横截面积不变。\n- 检查极限情形。\n\n| 物理量 | 单位 |\n| --- | --- |\n| 电阻 | 欧姆 |\n\n\`\`\`ts\nconst section${n} = ${n};\nconsole.log(section${n});\n\`\`\`\n\n`;
});
const source = sections.join("") + "## LONG_MARKDOWN_FINAL\n\nThe final **verified result** is $R=\\rho L/A$.\n";
assert.ok(source.length > 65 * 1024);
const sourceBytes = Buffer.byteLength(source, "utf8");
assert.ok(sourceBytes > 65 * 1024);
const sectionEnds = sections.reduce((ends, section) => [...ends, (ends.at(-1) ?? 0) + section.length], []);
const checkpoints = [
  sectionEnds.find(end => end > 32 * 1024),
  sectionEnds.find(end => end > 48 * 1024),
  sectionEnds.find(end => end > 65 * 1024),
  source.length,
];
assert.ok(checkpoints.every((value, index) => Number.isSafeInteger(value) && value > (checkpoints[index - 1] ?? 0)));
const limits = { frameP95Ms: 100, frameMaxMs: 2000, longTaskMaxMs: 1500 };
let reached = -1;
let released = -1;
let mainRequests = 0;
const samples = [];
const fixture = await createV1392DesktopFixture({
  respond: async ({ body, response, finish, receipt }) => {
    if (body.instructions?.includes("[PROJECT_MEMORY_SUMMARY]"))
      return finish("本次在隔离桌面中生成包含物理公式、表格、列表和代码块的长回复，分段核对渲染结果，并在回复保存后重新加载对话以核对原文。");
    if (!q(body.input ?? []).includes(prompt)) return finish("Synthetic auxiliary response.");
    mainRequests += 1;
    assert.equal(mainRequests, 1, "The synthetic long reply must be requested exactly once");
    receipt.scenario = "long-physics-markdown";
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    let offset = 0;
    for (const [index, end] of checkpoints.entries()) {
      while (offset < end && !response.destroyed && !response.writableEnded) {
        const next = Math.min(end, offset + 347);
        response.write(`data: ${q({ type: "response.output_text.delta", delta: source.slice(offset, next) })}\n\n`);
        offset = next;
        await sleep(12);
      }
      if (response.destroyed || response.writableEnded) return;
      reached = index;
      const deadline = Date.now() + 30_000;
      while (released < index && !response.destroyed && Date.now() < deadline) await sleep(20);
      assert.ok(released >= index, `Renderer did not acknowledge long-text checkpoint ${index}`);
    }
    finish("");
  },
});

const evaluate = expression => fixture.renderer.evaluate(expression);
const wait = expression => waitFor(fixture.renderer, expression, 20_000);
async function selectSession(id) {
  const row = `document.querySelector(${q(`[data-session-id="${id}"] .session-row`)})`;
  const group = "document.querySelector('.session-group__header[aria-expanded=false]')";
  await wait(`Boolean(${row} || ${group})`);
  if (!(await evaluate(`Boolean(${row})`))) await fixture.click(group);
  await wait(`Boolean(${row})`);
  if (!(await evaluate(`${row}.classList.contains('session-row--selected')`))) await fixture.click(row);
  await wait(`${row}?.classList.contains('session-row--selected')`);
}

async function inspect(prefix, streaming) {
  const selector = streaming ? ".message--streaming .markdown-body" : ".message--assistant[data-message-id] .markdown-body";
  const expected = {
    headings: (prefix.match(/^## /gm) ?? []).length,
    blockMath: (prefix.match(/\\\[\n[\s\S]*?\\\]\n/g) ?? []).length + (prefix.match(/\$\$\n[\s\S]*?\n\$\$\n/g) ?? []).length,
    code: (prefix.match(/```ts\n[\s\S]*?```\n/g) ?? []).length,
    lists: (prefix.match(/^- /gm) ?? []).length,
    tables: (prefix.match(/\| 物理量 \| 单位 \|\n\| --- \| --- \|\n\| 电阻 \| 欧姆 \|/g) ?? []).length,
  };
  await wait(`(()=>{const node=document.querySelector(${q(selector)});return node&&!node.querySelector('.markdown-stream-batch[aria-busy=true]')&&node.querySelectorAll('.math-block .katex').length>=${expected.blockMath}&&node.querySelectorAll('h2').length>=${expected.headings}&&node.querySelectorAll('li').length>=${expected.lists}})()`);
  const result = await evaluate(`(()=>{const node=document.querySelector(${q(selector)});
    const headings=[...node.querySelectorAll('h2')];
    return {headings:headings.length,lastHeading:headings.at(-1)?.textContent,
      blockMath:node.querySelectorAll('.math-block .katex').length,
      code:node.querySelectorAll('pre code').length,lists:node.querySelectorAll('li').length,tables:node.querySelectorAll('table').length,
      strong:node.querySelectorAll('strong').length,katexErrors:node.querySelectorAll('.katex-error').length,
      rawOverflow:document.querySelectorAll('.message--streaming .live-stream-source').length,
      metrics:window.__mingshenMarkdownMetrics??null,hidden:document.hidden};})()`);
  assert.equal(result.hidden, false, "Timing requires the naturally visible owned renderer");
  assert.equal(result.headings, expected.headings, q(result));
  assert.equal(result.blockMath, expected.blockMath, q(result));
  assert.equal(result.code, expected.code, q(result));
  assert.equal(result.lists, expected.lists, q(result));
  assert.equal(result.tables, expected.tables, q(result));
  assert.ok(result.strong > 0);
  assert.equal(result.katexErrors, 0);
  assert.equal(result.rawOverflow, 0, "Long response body must remain Markdown instead of raw overflow");
  fixture.checks.push({ name: "long-markdown-rich-output", streaming, units: prefix.length, expected, ...result });
  return result;
}

try {
  const { localOrigin, secret } = await fixture.open();
  fixture.setStage("long-markdown-setup");
  const sessionId = await evaluate(`(async()=>{const api=window.mingshen;
    const provider=await api.createProvider({name:'Long Markdown fixture',baseUrl:${q(`${localOrigin}/v1`)},protocol:'openai_responses',authMode:'bearer',apiKey:${q(secret)},keyLabel:'Fixture',neverReveal:true});
    const catalog=await api.createModel({providerId:provider.id,modelId:'v1392-desktop-fixture',displayName:'Long Markdown fixture',contextWindow:1000000,maxOutputTokens:100000,inputModalities:['text'],toolCalls:false,parallelToolCalls:false,reasoningLevels:[],anthropicNoneBehavior:'disabled'});
    await api.setProjectTrust(${q(fixture.workspace)},true);
    for(const server of await api.listMcpServers())if(server.enabled)await api.setMcpServerEnabled(server.id,false);
    return (await api.createSession({title:'Long physics Markdown',providerId:provider.id,modelId:catalog.models[0].id,workspacePath:${q(fixture.workspace)},reasoningLevel:null,permissionMode:'full_access',approvalMode:'manual',executionMode:'host',agentMode:'code'})).id;})()`);
  await fixture.reload("simple");
  await selectSession(sessionId);
  const beforeMetrics = await evaluate("window.__mingshenMarkdownMetrics??null");
  await evaluate(`(()=>{const state=window.__longMarkdownProbe={frames:[],longTasks:[],active:true,last:null};
    state.tick=now=>{if(!state.active)return;if(state.last!==null)state.frames.push(now-state.last);state.last=now;state.handle=requestAnimationFrame(state.tick)};
    state.handle=requestAnimationFrame(state.tick);
    if(PerformanceObserver.supportedEntryTypes.includes('longtask')){state.observer=new PerformanceObserver(list=>state.longTasks.push(...list.getEntries().map(e=>({start:e.startTime,duration:e.duration}))));state.observer.observe({type:'longtask'})}return true;})()`);
  await evaluate(`window.mingshen.sendChat({sessionId:${q(sessionId)},text:${q(prompt)}})`);
  for (const [index, end] of checkpoints.entries()) {
    fixture.setStage(`long-markdown-stream-${end}`);
    const deadline = Date.now() + 60_000;
    while (reached < index && Date.now() < deadline) await sleep(30);
    assert.equal(reached, index, `Synthetic stream failed to reach ${end} units`);
    samples.push(await inspect(source.slice(0, end), true));
    released = index;
  }
  await waitFor(fixture.renderer, `window.mingshen.getSessionRunState(${q(sessionId)}).then(run=>run?.status==='completed')`, 90_000);
  await wait("!document.querySelector('.message--streaming')");
  fixture.setStage("long-markdown-saved");
  const saved = await evaluate(`window.mingshen.getSessionMessages(${q(sessionId)}).then(messages=>messages.filter(m=>m.role==='assistant').map(m=>({id:m.id,text:m.parts.filter(p=>p.type==='text').map(p=>p.text).join('')})))`);
  const assistant = saved.find(message => message.text.includes("LONG_MARKDOWN_FINAL"));
  assert.ok(assistant, "The completed assistant response must be persisted");
  assert.equal(assistant.text, source, "Durable assistant response must preserve every source character once");
  await inspect(source, false);
  const performance = await evaluate(`(()=>{const s=window.__longMarkdownProbe;s.active=false;cancelAnimationFrame(s.handle);
    for(const e of s.observer?.takeRecords()??[])s.longTasks.push({start:e.startTime,duration:e.duration});s.observer?.disconnect();
    const sorted=s.frames.slice().sort((a,b)=>a-b);return {frames:s.frames.length,frameP95Ms:sorted[Math.ceil(sorted.length*.95)-1]??null,frameMaxMs:sorted.at(-1)??null,longTaskSupported:Boolean(s.observer),longTasks:s.longTasks,longTaskMaxMs:s.longTasks.reduce((max,e)=>Math.max(max,e.duration),0),metrics:window.__mingshenMarkdownMetrics??null};})()`);
  assert.ok(performance.frames >= 30, q(performance));
  assert.ok(performance.frameP95Ms <= limits.frameP95Ms, q(performance));
  assert.ok(performance.frameMaxMs <= limits.frameMaxMs, q(performance));
  assert.ok(performance.longTaskMaxMs <= limits.longTaskMaxMs, q(performance));
  assert.ok(performance.metrics?.stream, q(performance));
  assert.equal(performance.metrics.stream.fullDocumentFallbacks - (beforeMetrics?.stream.fullDocumentFallbacks ?? 0), 0);
  fixture.checks.push({ name: "long-markdown-performance", limits, ...performance });
  await fixture.capture("long-markdown-saved");
  fixture.setStage("long-markdown-reloaded");
  await fixture.reload("simple");
  await selectSession(sessionId);
  const reloaded = await inspect(source, false);
  assert.equal(reloaded.lastHeading, "LONG_MARKDOWN_FINAL");
  const reloadedAssistant = await evaluate(`window.mingshen.getSessionMessages(${q(sessionId)}).then(messages=>messages.filter(m=>m.role==='assistant').map(m=>m.parts.filter(p=>p.type==='text').map(p=>p.text).join('')).find(text=>text.includes('LONG_MARKDOWN_FINAL')))`);
  assert.equal(reloadedAssistant, source, "Reloaded history must retain the complete source");
  await fixture.capture("long-markdown-reloaded");
  await writeFile(join(fixture.evidence, "long-markdown.json"), `${q({
    sourceUnits: source.length, sourceBytes, sourceSha256: createHash("sha256").update(source).digest("hex"),
    checkpoints, sessionId, assistantMessageId: assistant.id, samples, performance,
    machine: { platform: process.platform, osRelease: release(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryBytes: totalmem() },
    boundary: "Isolated synthetic local SSE provider and owned Electron renderer. Frame values measure renderer rAF intervals, not physical display FPS or every device. No installed app, user database, external model, installer or release is used.",
  }, null, 2)}\n`);
  await fixture.close();
} catch (error) {
  released = checkpoints.length;
  await fixture.close(error);
}
