import assert from "node:assert/strict";
import { waitAnimationFrames, waitFor } from "./desktop-smoke-fixture.mjs";
import { createV1392DesktopFixture } from "./v1392-desktop-fixture.mjs";

const q = JSON.stringify;
const query = (selector) => `document.querySelector(${q(selector)})`;
const click = (selector) => fixture.click(query(selector));
const wait = (condition) => waitFor(fixture.renderer, condition, 12000);
let generatedPng;
const fixture = await createV1392DesktopFixture({
  respond({ body, response }) {
    assert.equal(body.tool_choice?.type, "image_generation");
    assert.ok(generatedPng);
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(q({ status: "completed", output: [
      { type: "image_generation_call", status: "completed", result: generatedPng },
    ] }));
  },
});

async function seed({ localOrigin, secret }) {
  const api = window.mingshen;
  const provider = await api.createProvider({ name: "Image fixture", protocol: "openai_responses",
    baseUrl: `${localOrigin}/v1`, authMode: "bearer", apiKey: secret, keyLabel: "Fixture", neverReveal: true });
  const catalog = await api.createModel({ providerId: provider.id, modelId: "v1392-desktop-fixture",
    displayName: "Image fixture", contextWindow: 4096, maxOutputTokens: 1024, inputModalities: ["text"],
    outputModalities: ["image"], toolCalls: false, parallelToolCalls: false, reasoningLevels: [],
    anthropicNoneBehavior: "disabled" });
  const model = { providerId: provider.id, modelId: catalog.models[0].id };
  const { generation } = await api.getImageStudioWorkspace();
  await api.generateImageStudioImage({ requestId: crypto.randomUUID(), model, prompt: "Blue harbor",
    negativePrompt: "Letters", generation: { ...generation, apiProtocol: "openai_responses", resolution: "auto", aspectRatio: "auto" } });
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const workspace = await api.importImageStudioAssets(Array.from({ length: 10 }, (_, i) => {
    canvas.width = i % 2 ? 512 : 288;
    canvas.height = i % 2 ? 288 : 512;
    ctx.fillStyle = `hsl(${i * 36} 50% 36%)`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "white";
    ctx.textAlign = "center";
    ctx.font = "90px sans-serif";
    ctx.fillText(String(i + 1), canvas.width / 2, canvas.height / 2 + 32);
    return { name: `asset-${i + 1}-long-test-file-name.png`, dataUrl: canvas.toDataURL() };
  }));
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await api.saveImageStudioWorkspace({ ...workspace, activeDocumentId: id, imageModel: model,
    documents: [{ id, name: "Studio", width: 1600, height: 1000, background: "#101619", zoom: 0.39,
      offsetX: 40, offsetY: 40, layers: [], createdAt: now, updatedAt: now }] });
  return workspace.assets.length;
}

// Run inside the real scroll container so clipping, overlays and off-center icons fail independently.
function inspectLibrary() {
  const grid = document.querySelector(".image-library__grid");
  const cards = [...grid.querySelectorAll(".image-asset")];
  const failures = [];
  let maxOffset = 0;
  let mostOffset;
  function checkButton(button, label) {
    const rect = button.getBoundingClientRect();
    const icon = button.querySelector("svg").getBoundingClientRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    const offset = Math.max(Math.abs(x - icon.x - icon.width / 2), Math.abs(y - icon.y - icon.height / 2));
    if (offset > maxOffset) {
      maxOffset = offset;
      mostOffset = { label, buttonWidth: rect.width, iconWidth: icon.width };
    }
    if (icon.left < rect.left || icon.right > rect.right || icon.top < rect.top || icon.bottom > rect.bottom)
      failures.push(`${label} icon outside button`);
    if (button.disabled || !button.contains(document.elementFromPoint(x, y)) || !icon.width || !icon.height)
      failures.push(`${label} unreachable`);
  }
  checkButton(document.querySelector(".image-library__collapse.icon-button"), "collapse");
  for (const button of document.querySelectorAll(".image-library__batch-actions button")) {
    if (button.scrollWidth > button.clientWidth || button.offsetHeight > 32)
      failures.push(`${button.dataset.testid} label overflow`);
  }
  for (const [i, card] of cards.entries()) {
    card.scrollIntoView({ block: "nearest", behavior: "instant" });
    const box = card.getBoundingClientRect();
    const row = card.querySelector(".image-asset__actions");
    const actions = row.getBoundingClientRect();
    const prompt = card.querySelector(".image-asset__prompt-state").getBoundingClientRect();
    if (actions.bottom > box.bottom || actions.top < prompt.bottom || !prompt.height || row.children.length !== 4)
      failures.push(`card ${i} cropped`);
    for (const [j, button] of [...row.children].entries()) {
      checkButton(button, `${i}/${j}`);
      const rect = button.getBoundingClientRect();
      if (rect.left < box.left || rect.right > box.right || rect.bottom > box.bottom) failures.push(`${i}/${j} outside`);
    }
  }
  return { failures, maxOffset, mostOffset, count: cards.length, height: cards[0].offsetHeight, scrollHeight: grid.scrollHeight,
    clientHeight: grid.clientHeight, overflowX: grid.scrollWidth - grid.clientWidth, scrollTop: grid.scrollTop,
    zoom: document.querySelector(".image-workspace__tools > span").textContent };
}

async function hover(selector) {
  const point = await fixture.renderer.evaluate(`(()=>{const rect=${query(selector)}.getBoundingClientRect();
    return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}})()`);
  await fixture.renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await wait(`!!${query(`${selector}:hover`)}`);
  await waitAnimationFrames(fixture.renderer);
}

async function checkSize(label, width, height) {
  fixture.setStage(label);
  await fixture.resize(label, width, height);
  if (await fixture.renderer.evaluate("document.querySelector('#image-studio-library').hidden"))
    await click("[data-testid=image-library-toggle]");
  await wait("document.querySelectorAll('.image-asset').length===11 && document.querySelector('.image-asset__preview img')?.naturalWidth>0");
  await hover(".image-library__collapse.icon-button");
  const result = await fixture.renderer.evaluate(`(${inspectLibrary})()`);
  fixture.checks.push({ name: "asset-actions", label, ...result });
  assert.equal(result.zoom, "39%");
  assert.equal(result.count, 11);
  assert.deepEqual(result.failures, [], q(result));
  assert.ok(result.maxOffset <= 0.75 && result.overflowX <= 1 && result.scrollTop > 0, q(result));
  await wait("document.querySelector('.image-asset:last-child img')?.naturalWidth>0");
  await fixture.capture(label);
}

async function exerciseActions(label) {
  fixture.setStage(`${label}-actions`);
  await hover(".image-asset:last-child [data-testid=image-asset-import-prompt]");
  await wait("getComputedStyle(document.querySelector('.image-asset:last-child')).transform==='none'");
  await click(".image-asset:last-child [data-testid=image-asset-import-prompt]");
  await click("[role=alertdialog] .mingshen-dialog__actions .btn--primary");
  await wait(`window.mingshen.getImageStudioWorkspace().then(w=>w.prompt==='Blue harbor'&&w.negativePrompt==='Letters')`);
  await wait(`${query("[data-testid=image-prompt]")}?.value==='Blue harbor'&&${query("[data-testid=image-negative-prompt]")}?.value==='Letters'`);
  await click(".image-asset:first-child .image-asset__actions button:last-child");
  await wait("!!document.querySelector('[role=alertdialog] .btn--danger-solid')");
  await click("[role=alertdialog] .mingshen-dialog__actions .btn--secondary");
  await wait("!document.querySelector('[role=alertdialog]') && document.querySelectorAll('.image-asset').length===11");
  await click(".image-asset:first-child .image-asset__select");
  await wait("!!document.querySelector('.image-asset--selected .image-asset__preview b')");
  await click(".image-asset:first-child .image-asset__actions button:nth-child(3)");
  await wait("!!document.querySelector('.image-canvas-layer--selected img')?.naturalWidth");
  const layerOffset = await fixture.renderer.evaluate(`(()=>{const layer=${query(".image-canvas-layer--selected")};
    const box=layer.getBoundingClientRect(), image=layer.querySelector('img').getBoundingClientRect();
    return Math.max(...['top','left','bottom','right'].map(edge=>Math.abs(box[edge]-image[edge])))})()`);
  assert.ok(layerOffset <= 0.75, `Selection offset: ${layerOffset}`);
  await click(".image-library__collapse.icon-button");
  await wait("document.querySelector('#image-studio-library').hidden");
  await click("[data-testid=image-library-toggle]");
  await wait(`document.querySelectorAll('.image-asset').length===11 &&
    getComputedStyle(document.querySelector('.image-asset--selected')).borderColor !==
    getComputedStyle(document.querySelector('.image-asset:not(.image-asset--selected)')).borderColor`);
  await fixture.capture(`${label}-selected`);
  await wait("window.mingshen.getImageStudioWorkspace().then(w=>w.selectedAssetIds.length===1 && w.documents[0].layers.length===1)");
  fixture.checks.push({ name: "restore-cancel-delete-select-add-collapse", label, layerOffset });
}

async function checkFullLibrary() {
  fixture.setStage("full-library");
  await fixture.resize("full-library", 1440, 900);
  const ids = await fixture.renderer.evaluate(`(async()=>{
    const api=window.mingshen,canvas=document.createElement('canvas');
    canvas.width=canvas.height=64;
    const ctx=canvas.getContext('2d');
    let w=await api.getImageStudioWorkspace();
    while(w.assets.length<200){
      const files=Array.from({length:Math.min(20,200-w.assets.length)},(_,i)=>{
        const n=w.assets.length+i;
        ctx.fillStyle='hsl('+n+' 50% 36%)';ctx.fillRect(0,0,64,64);
        return {name:'batch-'+n+'.png',dataUrl:canvas.toDataURL()};
      });
      w=await api.importImageStudioAssets(files);
    }
    await api.saveImageStudioWorkspace({...w,selectedAssetIds:[],prompt:'Before',negativePrompt:'Before'});
    return w.assets.map(a=>a.id).reverse();
  })()`);
  assert.equal(ids.length, 200);
  await fixture.reload("orbit");
  await click("[data-surface-action=image-studio]");
  const count = "document.querySelectorAll('.image-asset').length";
  const search = query(".image-library__search input");
  await wait(`${count}===48`);
  await fixture.fill(search, "Blue harbor");
  await wait(`${count}===1 && document.querySelector('.image-asset').dataset.assetId===${q(ids.at(-1))}`);
  await click(".image-asset__select");
  await fixture.click(search);
  await fixture.key("a", "KeyA", 65, 2);
  await fixture.key("Backspace", "Backspace", 8);
  await wait(`${count}===49 && document.querySelector('.image-asset--selected')?.dataset.assetId===${q(ids.at(-1))}`);
  await click("[data-testid=image-assets-clear-selection]");
  await wait(`${count}===48`);
  for (const n of [96, 144, 192, 200]) {
    await fixture.renderer.evaluate(`(()=>{const g=${query(".image-library__grid")};g.scrollTop=g.scrollHeight;return true})()`);
    await wait(`${count}===${n}`);
  }
  assert.deepEqual(await fixture.renderer.evaluate("[...document.querySelectorAll('.image-asset')].map(e=>e.dataset.assetId)"), ids);
  await click(".image-asset:last-child [data-testid=image-asset-import-prompt]");
  await click("[role=alertdialog] .mingshen-dialog__actions .btn--primary");
  await wait("window.mingshen.getImageStudioWorkspace().then(w=>w.prompt==='Blue harbor'&&w.negativePrompt==='Letters')");
  await fixture.capture("full-library-last-asset");
  fixture.checks.push({ name: "full-library-search-selection-scroll-restore", count: ids.length });
}

let failure;
try {
  const { localOrigin, secret } = await fixture.open();
  fixture.setStage("seed-library");
  generatedPng = await fixture.renderer.evaluate(`(()=>{const c=document.createElement('canvas');c.width=1088;c.height=608;
    const ctx=c.getContext('2d');ctx.fillStyle='#3776ba';ctx.fillRect(0,0,c.width,c.height);return c.toDataURL().split(',')[1]})()`);
  assert.equal(await fixture.renderer.evaluate(`(${seed})(${q({ localOrigin, secret })})`), 11);
  for (const style of ["liangyi", "meizi", "simple", "orbit"]) {
    for (const theme of ["night", "day"]) {
      const label = `${style}-${theme}`;
      fixture.setStage(`${label}-reload`);
      await fixture.renderer.evaluate(`(async()=>{const api=window.mingshen,w=await api.getImageStudioWorkspace();
        await api.saveImageStudioWorkspace({...w,prompt:'Before',negativePrompt:'Before',selectedAssetIds:[],
          documents:w.documents.map(doc=>({...doc,layers:[]}))});
        await api.saveUiPreferences({...await api.getUiPreferences(),interfaceStyle:${q(style)}});
        localStorage.setItem('mingshen.theme',${q(theme)});return true})()`);
      await fixture.reload(style);
      await wait(`document.documentElement.dataset.theme===${q(theme)} && !!document.querySelector('[data-surface-action=image-studio]')`);
      await click("[data-surface-action=image-studio]");
      await wait("!!document.querySelector('.image-canvas-surface')");
      await checkSize(`${label}-wide`, 1440, 900);
      await checkSize(`${label}-medium`, 1024, 768);
      await checkSize(`${label}-narrow`, 800, 600);
      await exerciseActions(label);
    }
  }
  await checkFullLibrary();
} catch (error) {
  failure = error;
  await fixture.bind().catch(() => {});
} finally {
  await fixture.close(failure);
}
