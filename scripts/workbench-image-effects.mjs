import assert from "node:assert/strict";

const q = JSON.stringify;

export async function runWorkbenchImageEffects({
  resizeViewport,
  renderer, capture, prepareTransientCapture, pointerClick, waitFor, sleep, key, fixtureFile, setStaticBackground,
  setMedia, style, theme, pixelDifference, setStage, receipt,
}) {
  const checks = [];
  const suppressed = [];
  const trailObservations = [];
  Object.assign(receipt, { checks, suppressed, trailObservations, boundaries: [
    "The empty viewport before any canvas, central create action, local asset import, native image selection, new canvas, close/reopen and My canvases tab are ordinary product entries. The chooser supplies only an owned synthetic PNG. No generated image, renderer fixture record or replacement visual DOM is injected.",
    "Pointer comparisons use current renderer PNGs and the actual opted-in image card. Trail images are the product's fixed local six-image pool. Combined viewport pixels and real image animations establish the visible effect, not a lens-only optical measurement.",
    "Finite animation completion and post-leave subtree stability are observed. This does not claim that all application RAF callbacks, arbitrary image-library sizes or every host GPU/power mode were profiled.",
    "The unchanged 760 ms trail uses cubic-bezier(.16,1,.3,1); its natural opacity > .5 interval is approximately 10.867-143.496 ms. Early PNGs are requested after 40 ms and retain the original pre-capture opacity/pixel gates. Post-capture state and same image slots are recorded without claiming an instantaneous compositor time or requiring opacity to survive screenshot transport latency. No animation is paused, sought or lengthened.",
  ] });
  const element = selector => `document.querySelector(${q(selector)})`;
  const click = selector => pointerClick(renderer, element(selector));
  const card = '.image-asset[data-inspira-card=asset]';
  const canvasCard = '.image-canvas-project[data-inspira-card=canvas]';
  const trail = '.image-viewport--empty > .image-studio-trail[data-inspira-trail]';
  const trailState = () => renderer.evaluate(`(()=>{const target=${element(trail)};return{now:performance.now(),visibility:document.visibilityState,focus:document.hasFocus(),state:target.dataset.trailState,count:target.children.length,images:[...target.querySelectorAll('img')].map(image=>({slot:image.dataset.trailSlot,opacity:Number(getComputedStyle(image).opacity),left:image.style.left,top:image.style.top})),animations:target.getAnimations({subtree:true}).map(animation=>({slot:animation.effect.target?.dataset.trailSlot,startTime:animation.startTime,state:animation.playState,currentTime:animation.currentTime,duration:animation.effect.getComputedTiming().duration,iterations:animation.effect.getComputedTiming().iterations}))}})()`);

  async function conversation() {
    await pointerClick(renderer, 'document.querySelector(\'.surface-navigation button[data-surface-action="conversation"]\')');
    await waitFor(renderer, 'Boolean(document.querySelector(".chat-view"))');
  }

  async function studio() {
    await click('.surface-navigation button[data-surface-action="image-studio"]');
    await waitFor(renderer, 'Boolean(document.querySelector(".image-studio__header"))');
    if (await renderer.evaluate('document.querySelector("[data-testid=image-library-toggle]")?.getAttribute("aria-expanded")!=="true"'))
      await click('[data-testid=image-library-toggle]');
    await waitFor(renderer, 'Boolean(document.querySelector(".image-library")?.getClientRects().length)');
  }

  async function point(selector, x, y) {
    await renderer.send("Page.bringToFront");
    await waitFor(renderer, 'document.visibilityState==="visible"');
    const observed = await renderer.evaluate(`(()=>{const target=${element(selector)},r=target.getBoundingClientRect(),x=r.left+r.width*${x},y=r.top+r.height*${y},hit=document.elementFromPoint(x,y);
      return{x,y,reachable:!!hit&&(target===hit||target.contains(hit)),rect:{left:r.left,top:r.top,width:r.width,height:r.height}}})()`);
    assert.equal(observed.reachable, true, `The ordinary image effect target is obscured: ${selector}`);
    await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: observed.x, y: observed.y, button: "none" });
    return observed;
  }

  async function cardState(selector) {
    return renderer.evaluate(`(()=>{const target=${element(selector)},style=getComputedStyle(target),glare=target.querySelector('.image-studio-card__glare'),direction=target.querySelector('.image-studio-card__direction');
      return{active:target.dataset.cardActive,entry:target.dataset.cardEntry,x:target.style.getPropertyValue('--studio-pointer-x'),y:target.style.getPropertyValue('--studio-pointer-y'),
        rotateX:target.style.getPropertyValue('--studio-rotate-x'),rotateY:target.style.getPropertyValue('--studio-rotate-y'),transform:style.transform,background:style.backgroundImage,
        glare:{display:getComputedStyle(glare).display,opacity:Number(getComputedStyle(glare).opacity)},direction:{display:getComputedStyle(direction).display,transform:getComputedStyle(direction).transform},
        activeCount:document.querySelectorAll('.image-studio [data-card-active]').length,animations:target.getAnimations({subtree:true}).filter(animation=>animation.playState==='running').length,
        image:target.querySelector('img')?{loaded:target.querySelector('img').complete,width:target.querySelector('img').naturalWidth}:null}})()`);
  }

  async function verifyCard(selector, name, entry) {
    await waitFor(renderer, "['running','economy'].includes(document.querySelector('.image-studio')?.dataset.flowState)");
    const appearance = await renderer.evaluate("document.documentElement.dataset.interfaceStyle+'-'+document.documentElement.dataset.theme");
    await point('.image-studio__header', .45, .5);
    const firstPoint = await point(selector, .12, .5);
    await sleep(380);
    const firstState = await cardState(selector);
    const first = await capture(`${appearance}-inspira-${name}-left`);
    await point(selector, .84, .5);
    await sleep(380);
    const secondState = await cardState(selector);
    const second = await capture(`${appearance}-inspira-${name}-right`);
    const pixels = await pixelDifference(first, second, firstPoint.rect);
    for (const state of [firstState, secondState]) {
      assert.equal(state.active, "true");
      assert.equal(state.entry, entry);
      assert.equal(state.activeCount, 1, "Only the currently hovered image card may retain effect state");
      assert.equal(state.glare.display, "block");
      assert.ok(state.glare.opacity > 0);
      assert.notEqual(state.transform, "none");
    }
    assert.notEqual(firstState.x, secondState.x);
    assert.notEqual(firstState.rotateY, secondState.rotateY);
    assert.ok(pixels.changedPixels >= 100 && pixels.changedRatio >= .02 && pixels.maxDelta >= 5,
      `The real ${name} pixels did not visibly follow the pointer: ${q(pixels)}`);
    await point('.image-studio__header', .45, .5);
    await sleep(650);
    const left = await cardState(selector);
    assert.equal(left.active, undefined);
    assert.equal(left.x, "");
    assert.equal(left.y, "");
    assert.equal(left.animations, 0);
    checks.push({ name, appearance, firstPoint, firstState, secondState, pixels, left });
  }

  setStage("Inspira Image Trail: finite local image pool in the ordinary empty viewport");
  await resizeViewport(1440, 900);
  await renderer.evaluate('window.dispatchEvent(new Event("resize"));true');
  await setStaticBackground(false);
  await studio();
  assert.equal(await renderer.evaluate('document.querySelectorAll("[data-testid=image-canvas-tab]").length'), 0, "The first trail path must work before creating any canvas");
  await waitFor(renderer, `Boolean(${element(trail)})&&document.querySelector('.image-studio')?.dataset.imageEffects==='idle'`);
  await waitFor(renderer, `['running','economy'].includes(document.querySelector('.image-studio')?.dataset.flowState)&&['running','economy'].includes(document.querySelector('.image-viewport--empty')?.dataset.flowState)`);
  await waitFor(renderer, `(()=>{const images=[...${element(trail)}.querySelectorAll('img')];return images.length===6&&images.every(image=>image.complete&&image.naturalWidth>0)})()`);
  const pool = await renderer.evaluate(`(()=>{const target=${element(trail)};return{count:target.children.length,state:target.dataset.trailState,images:[...target.querySelectorAll('img')].map(image=>({src:image.src,loaded:image.complete,width:image.naturalWidth,slot:image.dataset.trailSlot}))}})()`);
  assert.equal(pool.count, 6);
  assert.ok(pool.images.every(image => image.loaded && image.width > 0 && image.src.startsWith("file:")));
  const timedTrailCapture = await prepareTransientCapture('image-studio-trail');
  await point('.image-studio__header', .45, .5);
  const beforeTrail = await timedTrailCapture("orbit-night-inspira-image-trail-before");
  const firstTrailPoint = await point('.image-viewport--empty', .18, .2);
  await point('.image-viewport--empty', .78, .24);
  await sleep(40);
  const moving = await trailState();
  const activeTrail = await timedTrailCapture("orbit-night-inspira-image-trail-moving");
  const movingAfterCapture = await trailState();
  trailObservations.push({ name: 'empty-viewport', requestedDelayMs: 40, pool, firstTrailPoint, moving, movingAfterCapture });
  const trailPixels = await pixelDifference(beforeTrail, activeTrail, firstTrailPoint.rect);
  assert.equal(moving.state, "moving");
  assert.equal(moving.count, 6);
  assert.ok(moving.images.some(image => image.opacity > .5));
  const observedSlots = moving.images.filter(image => image.opacity > .5).map(image => ({
    before: image, after: movingAfterCapture.images.find(after => after.slot === image.slot),
  }));
  for (const slot of observedSlots) {
    assert.ok(slot.after, 'The naturally sampled trail image slot must remain identifiable after the PNG returns');
    assert.equal(slot.after.left, slot.before.left);
    assert.equal(slot.after.top, slot.before.top);
  }
  Object.assign(trailObservations.at(-1), { observedSlots, postCaptureNaturallyIdle: movingAfterCapture.state === 'idle' });
  for (const state of [moving, movingAfterCapture]) {
    assert.equal(state.visibility, 'visible');
    assert.equal(state.focus, true);
  }
  assert.ok(moving.animations.some(animation => animation.state === "running" && animation.duration === 760 && animation.iterations === 1));
  assert.ok(trailPixels.changedPixels >= 100 && trailPixels.changedRatio >= .005 && trailPixels.maxDelta >= 8);
  await sleep(950);
  const settledTrail = await renderer.evaluate(`(()=>{const target=${element(trail)};return{state:target.dataset.trailState,count:target.children.length,animations:target.getAnimations({subtree:true}).filter(animation=>animation.playState==='running').length,visible:[...target.querySelectorAll('img')].filter(image=>Number(getComputedStyle(image).opacity)>.001).length}})()`);
  assert.deepEqual(settledTrail, { state: "idle", count: 6, animations: 0, visible: 0 });
  await point('.image-viewport--empty', .4, .75);
  await point('.image-studio__header', .45, .5);
  const leftTrail = await renderer.evaluate(`(()=>{const target=${element(trail)};return{state:target.dataset.trailState,animations:target.getAnimations({subtree:true}).filter(animation=>animation.playState==='running').length,visible:[...target.querySelectorAll('img')].filter(image=>Number(getComputedStyle(image).opacity)>.001).length}})()`);
  assert.deepEqual(leftTrail, { state: "idle", animations: 0, visible: 0 });
  checks.push({ name: "finite-empty-viewport-trail", pool, moving, movingAfterCapture, settledTrail, leftTrail, trailPixels });
  await verifyCard('.image-viewport__empty[data-inspira-card=empty]', "empty-create-card", "left");

  setStage("Inspira Image Cards: native import and ordinary asset selection");
  await click('[data-testid=image-library-assets-tab]');
  await renderer.send("Page.setInterceptFileChooserDialog", { enabled: true });
  try {
    const pending = renderer.waitEvent("Page.fileChooserOpened");
    void pending.catch(() => {});
    await click('[data-testid=image-import]');
    const chooser = await pending;
    assert.equal(chooser.mode, "selectMultiple");
    assert.ok(Number.isInteger(chooser.backendNodeId) && chooser.backendNodeId > 0);
    await renderer.send("DOM.setFileInputFiles", { files: [fixtureFile], backendNodeId: chooser.backendNodeId });
    await waitFor(renderer, `document.querySelectorAll(${q(card)}).length===1&&${element(card)}.querySelector('img')?.complete&&document.querySelector('.image-studio')?.dataset.imageEffects==='idle'`);
    receipt.import = { fixtureFile, chooser, inputCleared: await renderer.evaluate('document.querySelector("[data-testid=image-import-input]").value===""') };
    assert.equal(receipt.import.inputCleared, true);
  } finally {
    await renderer.send("Page.setInterceptFileChooserDialog", { enabled: false });
  }
  await verifyCard(card, "image-asset-card", "left");
  await click(`${card} .image-asset__select`);
  await waitFor(renderer, `${element(`${card} .image-asset__select`)}?.getAttribute('aria-pressed')==='true'`);
  await key("Enter", "Enter", 13);
  await waitFor(renderer, `${element(`${card} .image-asset__select`)}?.getAttribute('aria-pressed')==='false'`);
  checks.at(-1).naturalSelectionRestored = true;

  setStage("Inspira 3D Canvas Cards: normal new-canvas and local project entry");
  await click('[data-testid=image-canvas-new]');
  await waitFor(renderer, 'Boolean(document.querySelector(".image-canvas-surface"))');
  await click('[data-testid=image-library-canvases-tab]');
  await waitFor(renderer, `Boolean(${element(canvasCard)}?.getClientRects().length)&&document.querySelector('.image-studio')?.dataset.imageEffects==='idle'`);
  await verifyCard(canvasCard, "image-canvas-card", "left");
  assert.equal(await renderer.evaluate(`Boolean(${element(trail)})`), false, "The trail must not remain mounted over an actual canvas");
  checks.at(-1).trailUnmountedForRealCanvas = true;

  setStage("Inspira Image Trail: saved project without an open canvas");
  await click('[data-testid=image-canvas-tab] .image-workspace__tab-close');
  await waitFor(renderer, `Boolean(${element(trail)})&&Boolean(${element(canvasCard)}?.getClientRects().length)&&document.querySelector('.image-studio')?.dataset.imageEffects==='idle'`);
  await waitFor(renderer, "['running','economy'].includes(document.querySelector('.image-viewport--empty')?.dataset.flowState)");
  const savedState = await renderer.evaluate(`({tabs:document.querySelectorAll('[data-testid=image-canvas-tab]').length,projects:document.querySelectorAll(${q(canvasCard)}).length,canvases:document.querySelectorAll('.image-canvas-surface').length})`);
  assert.deepEqual(savedState, { tabs: 0, projects: 1, canvases: 0 });
  const timedSavedCapture = await prepareTransientCapture('image-studio-saved-project-trail');
  await point('.image-studio__header', .45, .5);
  const savedBefore = await timedSavedCapture("orbit-night-inspira-saved-project-trail-before");
  const savedPoint = await point('.image-viewport--empty', .2, .25);
  await point('.image-viewport--empty', .8, .3);
  await sleep(40);
  const savedTrail = await trailState();
  const savedMoving = await timedSavedCapture("orbit-night-inspira-saved-project-trail-moving");
  const savedAfterCapture = await trailState();
  trailObservations.push({ name: 'saved-project', requestedDelayMs: 40, savedState, savedPoint, moving: savedTrail, movingAfterCapture: savedAfterCapture });
  const savedPixels = await pixelDifference(savedBefore, savedMoving, savedPoint.rect);
  assert.equal(savedTrail.state, "moving");
  assert.ok(savedTrail.animations.some(animation => animation.state === 'running'));
  assert.ok(savedPixels.changedPixels >= 100 && savedPixels.changedRatio >= .005 && savedPixels.maxDelta >= 8);
  await click(`${canvasCard} .image-canvas-project__open`);
  await waitFor(renderer, 'Boolean(document.querySelector(".image-canvas-surface"))');
  assert.equal(await renderer.evaluate(`Boolean(${element(trail)})`), false);
  checks.push({ name: "saved-project-unselected-trail", savedState, savedTrail, savedAfterCapture, savedPixels, reopened: true });

  setStage("Inspira Image Cards: visible orbit day materials");
  await theme("day");
  await verifyCard(canvasCard, "image-canvas-card", "left");

  setStage("Inspira Image Cards: static and reduced-motion fallbacks");
  for (const gate of ["static-background", "reduced-motion"]) {
    if (gate === "static-background") await setStaticBackground(true);
    else {
      await setStaticBackground(false);
      await setMedia([{ name: "prefers-reduced-motion", value: "reduce" }]);
    }
    await point(canvasCard, .2, .5);
    await sleep(350);
    const state = await cardState(canvasCard);
    assert.equal(state.active, undefined);
    assert.equal(state.x, "");
    assert.equal(state.glare.display, "none");
    assert.equal(state.transform, "none");
    assert.equal(state.animations, 0);
    suppressed.push({ gate, state });
    await capture(`orbit-day-inspira-image-card-${gate}`);
  }
  await setMedia([]);
  await setStaticBackground(true);
  await conversation();
  await style("simple", ".workspace-home");
  await theme("day");
  await studio();
  await click('[data-testid=image-library-canvases-tab]');
  await waitFor(renderer, `Boolean(${element(canvasCard)}?.getClientRects().length)`);
  await verifyCard(canvasCard, "image-canvas-card", "left");
  checks.at(-1).orbitStaticPreferenceIgnored = true;
  await theme("night");
  await verifyCard(canvasCard, "image-canvas-card", "left");
  await setMedia([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await point(canvasCard, .2, .5);
  await sleep(350);
  const simpleReduced = await cardState(canvasCard);
  assert.equal(simpleReduced.active, undefined);
  assert.equal(simpleReduced.x, "");
  assert.equal(simpleReduced.glare.display, "none");
  assert.equal(simpleReduced.transform, "none");
  assert.equal(simpleReduced.animations, 0);
  suppressed.push({ gate: "simple-reduced-motion", state: simpleReduced });
  await capture("simple-night-inspira-image-canvas-card-reduced-motion");
  await setMedia([]);
  assert.equal(await renderer.evaluate('document.querySelectorAll(".image-generation-request").length'), 0);
  await conversation();
  return receipt;
}
