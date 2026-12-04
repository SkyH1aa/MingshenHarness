import assert from 'node:assert/strict';
import sharp from 'sharp';

const q = JSON.stringify;
const shell = '.workbench-field[data-backdrop="orbit-scenes"][data-backdrop-scope="shell"]';
const ownerKey = '__upgradeOrbitBackdropOwner';
const scenePrimitives = { 'web-threads': 18, 'ghost-fibers': 42, 'aero-shards': 84 };
const frameTargets = { scene: { full: 60, economy: 30, static: 0 }, particles: { full: 30, economy: 24, static: 0 } };
const cadenceThresholds = { minimumObservedRateRatio: 0.7, maximumMeanIntervalMultiple: 1.5 };

export function assertOrbitBackdropLayer(state, index, scene, moving, economy = false) {
  const kind = index === 0 ? 'scene' : 'particles';
  assert.equal(state.metrics.kind, kind);
  assert.equal(state.mode, moving ? 'animated' : 'static');
  assert.equal(state.metrics.quality, state.quality);
  assert.equal(state.budget, state.metrics.framesPerSecond);
  assert.ok(Object.hasOwn(frameTargets[kind], state.quality), 'The layer must declare a known render quality');
  assert.equal(state.budget, frameTargets[kind][state.quality], 'The declared target must match its independent layer cadence contract');
  if (economy) assert.equal(state.quality, 'economy');
  const primitiveCeiling = (index === 0 ? scenePrimitives[scene] : 48) / (state.quality === 'economy' ? 2 : 1);
  assert.ok(Number.isFinite(primitiveCeiling), 'The selected scene must have an explicit geometry ceiling');
  assert.ok(Number.isInteger(state.metrics.primitives) && state.metrics.primitives > 0 && state.metrics.primitives <= primitiveCeiling, 'Actual geometry must fit its quality-specific primitive ceiling');
  assert.ok(Number.isInteger(state.metrics.vertices) && state.metrics.vertices > 0, 'Real rendered vertex telemetry is required');
  const verticesPerPrimitive = index === 1 ? 1 : scene === 'web-threads' ? state.quality === 'economy' ? 49 : 73 : scene === 'ghost-fibers' ? state.quality === 'economy' ? 33 : 49 : 7;
  assert.ok(state.metrics.vertices <= primitiveCeiling * verticesPerPrimitive, 'Rendered vertices must remain within the independent geometry budget');
  assert.ok(['standard', 'reduced'].includes(state.metrics.detail), 'Geometry pressure adaptation must remain observable');
  assert.ok(Number.isFinite(state.metrics.lastDrawDurationMs) && state.metrics.lastDrawDurationMs >= 0);
  if (moving) {
    assert.ok(state.quality === 'full' || state.quality === 'economy');
    assert.ok(state.metrics.lastFrameIntervalMs > 0 && Number.isFinite(state.metrics.lastFrameIntervalMs), 'Actual consecutive draw intervals must be observed');
    assert.ok(state.metrics.meanFrameIntervalMs > 0 && Number.isFinite(state.metrics.meanFrameIntervalMs));
  } else assert.equal(state.quality, 'static');
}

export async function compareBackdropComposites(first, second, excluded = []) {
  const left = await sharp(first).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const right = await sharp(second).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual(right.info, left.info, 'Backdrop composite dimensions must remain stable');
  const { width, height, channels } = left.info;
  const mask = new Uint8Array(width * height);
  for (const rect of excluded) {
    assert.ok(['left', 'top', 'width', 'height'].every(key => Number.isFinite(rect[key])), 'Screenshot exclusion geometry must be finite');
    assert.ok(rect.width >= 0 && rect.height >= 0, 'Screenshot exclusion dimensions cannot be negative');
    const x1 = Math.min(width, Math.max(0, Math.floor(rect.left - 4))), y1 = Math.min(height, Math.max(0, Math.floor(rect.top - 4)));
    const x2 = Math.max(0, Math.min(width, Math.ceil(rect.left + rect.width + 4)));
    const y2 = Math.max(0, Math.min(height, Math.ceil(rect.top + rect.height + 4)));
    for (let y = y1; y < y2; y++) mask.fill(1, y * width + x1, y * width + x2);
  }
  let pixelCount = 0, changedPixels = 0, maxDelta = 0, totalDelta = 0;
  for (let pixel = 0; pixel < mask.length; pixel++) {
    if (mask[pixel]) continue;
    const offset = pixel * channels;
    let delta = 0;
    for (let channel = 0; channel < channels; channel++) {
      const change = Math.abs(left.data[offset + channel] - right.data[offset + channel]);
      delta = Math.max(delta, change);
      totalDelta += change;
    }
    pixelCount++;
    if (delta >= 3) changedPixels++;
    maxDelta = Math.max(maxDelta, delta);
  }
  return { width, height, excludedRects: excluded.length, pixelCount, changedPixels, maxDelta,
    meanChannelDelta: pixelCount ? totalDelta / (pixelCount * channels) : 0 };
}

export async function runPersistentOrbitBackdrop({
  phase, renderer, main, pid, verifyMain, capture, pointerClick, waitFor, sleep, key,
  style, theme, chat, openSettings, closeSettings, setStaticBackground, setMedia, pixelDifference, receipt,
}) {
  Object.assign(receipt, { phase, samples: [], frameTargets, cadenceThresholds, boundaries: [
    'The existing app-shell scene and particle canvases are observed directly; no canvas method, frame clock, DOM, random selection or renderer state is replaced.',
    'Real owned-renderer screenshots must also change outside text, controls, media and unrelated active-animation regions; offscreen canvas motion alone is insufficient.',
    'Paint cadence is sampled with lightweight renderer counters between screenshots, outside synchronous canvas readbacks and PNG encoding.',
    'Only normal typing, workspace navigation, menus and visible settings are used. Streaming and long-history behavior require their separate natural workflow fixtures.',
    'Controlled battery/constraint events invoke the existing owned-main power fixture only; they are not native hardware battery proof.',
  ] });
  const click = selector => pointerClick(renderer, `document.querySelector(${q(selector)})`);
  const read = () => renderer.evaluate(`(()=>{
    const root=document.querySelector(${q(shell)}),owner=window[${q(ownerKey)}];
    if(!root)return{missing:true};
    const rect=root.getBoundingClientRect(),computed=getComputedStyle(root);
    const excluded=[],add=rect=>{if(rect.width>0&&rect.height>0&&rect.right>0&&rect.bottom>0&&rect.left<innerWidth&&rect.top<innerHeight)excluded.push({left:rect.left,top:rect.top,width:rect.width,height:rect.height})};
    for(const element of document.querySelectorAll('button,input,textarea,select,img,video,svg,canvas,[data-image-studio-background]'))
      if(!root.contains(element)&&element.getClientRects().length)add(element.getBoundingClientRect());
    for(const animation of document.getAnimations())if(animation.playState==='running'){
      const target=animation.effect?.target;if(target instanceof Element&&!root.contains(target))add(target.getBoundingClientRect());
    }
    const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);let text,scanned=0;
    while((text=walker.nextNode()))if(text.textContent.trim()&&!root.contains(text)){
      if(++scanned>6000)throw new Error('Persistent backdrop screenshot exclusion budget exceeded');
      const range=document.createRange();range.selectNodeContents(text);for(const box of range.getClientRects())add(box);
    }
    return{at:performance.now(),count:document.querySelectorAll(${q(shell)}).length,
      visibility:document.visibilityState,focus:document.hasFocus(),excluded,
      identity:root===owner?.root,scene:root.dataset.orbitScene,originalScene:owner?.scene,flowState:root.dataset.flowState,
      visible:!!root.getClientRects().length&&computed.display!=='none'&&computed.visibility!=='hidden',
      rect:{left:rect.left,top:rect.top,width:rect.width,height:rect.height},
      canvases:[...root.querySelectorAll('canvas')].map((canvas,index)=>({identity:canvas===owner?.canvases[index],
        width:canvas.width,height:canvas.height,mode:canvas.dataset.renderMode,quality:canvas.dataset.renderQuality,
        budget:Number(canvas.dataset.frameBudget),metrics:{...canvas.__mingshenBackdropMetrics},png:canvas.toDataURL('image/png')}))};
  })()`);
  const withoutPixels = state => { const { excluded, ...rest } = state; return { ...rest, excludedRects: excluded?.length, canvases: state.canvases?.map(({ png, ...canvas }) => canvas) }; };
  const readEnvironment = () => renderer.evaluate(`(async()=>{
    let battery;try{const value=await navigator.getBattery?.();if(value)battery={charging:value.charging,level:value.level}}catch{}
    return{power:await window.mingshen.getScenePowerState(),battery,hardwareConcurrency:navigator.hardwareConcurrency,deviceMemory:navigator.deviceMemory,
      motion:document.documentElement.dataset.motion,background:document.documentElement.dataset.orbitBackground,visibility:document.visibilityState,
      reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,flatMaterial:matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)').matches};
  })()`);
  const readMotion = () => renderer.evaluate(`(()=>{const root=document.querySelector(${q(shell)}),owner=window[${q(ownerKey)}];
    const composer=document.querySelector('.composer textarea');
    return{at:performance.now(),identity:root===owner?.root,scene:root?.dataset.orbitScene,originalScene:owner?.scene,composerFocused:document.activeElement===composer,draftLength:composer?.value.length,
      canvases:[...root.querySelectorAll('canvas')].map((canvas,index)=>({identity:canvas===owner?.canvases[index],mode:canvas.dataset.renderMode,
        quality:canvas.dataset.renderQuality,budget:Number(canvas.dataset.frameBudget),metrics:{...canvas.__mingshenBackdropMetrics}}))}})()`);
  const sample = async (name, { moving = true, economy = false, during } = {}) => {
    await waitFor(renderer, `(()=>{const root=document.querySelector(${q(shell)});return !!root&&root.querySelectorAll('canvas').length===2&&[...root.querySelectorAll('canvas')].every(canvas=>canvas.__mingshenBackdropMetrics&&canvas.dataset.renderMode===${q(moving ? 'animated' : 'static')}${moving ? '&&canvas.__mingshenBackdropMetrics.paints>=2&&canvas.__mingshenBackdropMetrics.lastFrameIntervalMs>0' : ''}${economy ? "&&canvas.dataset.renderQuality==='economy'" : ''})})()`);
    await sleep(850);
    const before = await read();
    const check = { name, moving, economy, before: withoutPixels(before), complete: false };
    receipt.samples.push(check);
    assert.equal(before.count, 1, 'Exactly one app-shell Orbit backdrop must exist');
    assert.equal(before.identity, true, 'The same shell must survive natural state changes');
    assert.equal(before.scene, before.originalScene, 'Navigation must preserve the originally selected scene');
    assert.equal(before.visible, true);
    assert.equal(before.visibility, 'visible');
    assert.equal(before.focus, true);
    assert.ok(before.rect.width > 100 && before.rect.height > 100);
    const firstComposite = await capture(`upgrade-orbit-persistent-${phase}-${name}-before`);
    const motionStart = await readMotion();
    if (during) await during(check);
    else await sleep(1_000);
    const motionEnd = await readMotion();
    const after = await read();
    const lastComposite = await capture(`upgrade-orbit-persistent-${phase}-${name}-after`);
    check.after = withoutPixels(after);
    check.elapsedMs = motionEnd.at - motionStart.at;
    check.cadence = { start: motionStart, end: motionEnd };
    for (const sample of [motionStart, motionEnd]) {
      assert.equal(sample.identity, true);
      assert.equal(sample.scene, before.scene);
      assert.equal(sample.canvases.length, 2);
    }
    assert.equal(after.identity, true);
    assert.equal(after.visibility, 'visible');
    assert.equal(after.focus, true);
    assert.equal(after.scene, before.scene, 'Natural state changes must not reroll the selected scene');
    assert.equal(after.scene, before.originalScene, 'The original scene must survive every natural state transition');
    assert.equal(after.canvases.length, 2);
    assert.deepEqual(after.rect, before.rect, 'Sampling must retain the actual shell geometry');
    check.layers = [];
    for (let index = 0; index < before.canvases.length; index++) {
      const first = before.canvases[index], last = after.canvases[index];
      const start = motionStart.canvases[index], end = motionEnd.canvases[index];
      const pixels = await pixelDifference(Buffer.from(first.png.split(',')[1], 'base64'),
        Buffer.from(last.png.split(',')[1], 'base64'), { left: 0, top: 0, width: last.width, height: last.height });
      const paints = end.metrics.paints - start.metrics.paints;
      const layer = { kind: last.metrics.kind, paints, pixels, observedFramesPerSecond: paints / check.elapsedMs * 1_000,
        lastFrameIntervalMs: end.metrics.lastFrameIntervalMs, meanFrameIntervalMs: end.metrics.meanFrameIntervalMs,
        lastDrawDurationMs: end.metrics.lastDrawDurationMs, primitives: end.metrics.primitives, vertices: end.metrics.vertices, detail: end.metrics.detail };
      check.layers.push(layer);
      assert.equal(first.identity, true);
      assert.equal(last.identity, true, 'The original canvases must remain mounted');
      assert.equal(last.width, first.width);
      assert.equal(last.height, first.height);
      assert.equal(last.metrics.disposed, false);
      for (const state of [first, start, end, last]) {
        assert.equal(state.identity, true);
        assertOrbitBackdropLayer(state, index, before.originalScene, moving, economy);
      }
      if (moving) {
        assert.ok(paints > 0, `${name}: ${last.metrics.kind} must continue drawing`);
        const budget = Math.max(start.budget, end.budget);
        assert.ok(paints <= Math.ceil(check.elapsedMs / 1000 * budget) + 2, `${name}: paint count exceeds its declared budget`);
        const minimumBudget = Math.min(start.budget, end.budget);
        layer.minimumObservedFramesPerSecond = minimumBudget * cadenceThresholds.minimumObservedRateRatio;
        layer.maximumMeanFrameIntervalMs = 1_000 / minimumBudget * cadenceThresholds.maximumMeanIntervalMultiple;
        assert.ok(layer.observedFramesPerSecond >= layer.minimumObservedFramesPerSecond, `${name}: actual paint rate falls below the visible cadence floor`);
        assert.ok(layer.meanFrameIntervalMs <= layer.maximumMeanFrameIntervalMs, `${name}: actual mean draw interval exceeds the smooth-motion threshold`);
        assert.ok(pixels.changedPixels > 20 && pixels.maxDelta >= 2, `${name}: motion must change actual ${last.metrics.kind} canvas pixels`);
      } else {
        assert.equal(first.budget, 0);
        assert.equal(last.budget, 0);
        assert.equal(paints, 0, `${name}: explicit opt-out must stop recurring paints`);
        assert.equal(last.metrics.paints, first.metrics.paints, `${name}: static state must also persist during capture`);
        assert.equal(pixels.changedPixels, 0, `${name}: explicit opt-out must leave the real bitmap unchanged`);
      }
    }
    check.composite = await compareBackdropComposites(firstComposite, lastComposite, [...before.excluded, ...after.excluded]);
    assert.ok(check.composite.pixelCount >= 1_000, `${name}: real backdrop must have an unmasked visible observation region`);
    if (moving) assert.ok(check.composite.changedPixels > 20 && check.composite.maxDelta >= 3, `${name}: actual visible backdrop pixels must move, not only hidden canvas pixels`);
    else assert.equal(check.composite.changedPixels, 0, `${name}: explicit opt-out must stop visible backdrop motion outside foreground effects`);
    check.complete = true;
    return check;
  };
  const controlledPower = async (type, payload) => {
    await verifyMain();
    await main.evaluate(`(()=>{if(process.pid!==${pid})throw new Error('Persistent backdrop power ownership changed');
      if(!globalThis.__materialPowerFixture||globalThis.__materialPowerFixture.restored)throw new Error('Owned power fixture is unavailable');
      globalThis.__materialPowerFixture.emit(${q(type)}${payload === undefined ? '' : `,${q(payload)}`});return true})()`);
  };
  const motionSelect = `[...document.querySelectorAll('.settings-row')].find(row=>row.querySelector('span')?.textContent.trim()==='\u52a8\u6001\u6548\u679c')?.querySelector('select')`;
  const setMotion = async value => {
    await openSettings('appearance');
    const index = await renderer.evaluate(`(()=>{const select=${motionSelect};if(!select)throw new Error('Motion preference is unavailable');return [...select.options].findIndex(option=>option.value===${q(value)})})()`);
    assert.ok(index >= 0, 'The original visible motion option must remain available');
    await pointerClick(renderer, motionSelect);
    await key('Home', 'Home', 36);
    for (let offset = 0; offset < index; offset++) await key('ArrowDown', 'ArrowDown', 40);
    await key('Enter', 'Enter', 13);
    await waitFor(renderer, `document.documentElement.dataset.motion===${q(value)}`);
    await closeSettings();
  };
  let originalDraft, originalMotion, failure;
  try {
    await chat();
    await style('orbit', '.workspace-home');
    await theme('night');
    await waitFor(renderer, `Boolean(document.querySelector(${q(shell)}))`);
    receipt.scene = await renderer.evaluate(`(()=>{const root=document.querySelector(${q(shell)});window[${q(ownerKey)}]={root,scene:root.dataset.orbitScene,canvases:[...root.querySelectorAll('canvas')]};return root.dataset.orbitScene})()`);
    originalDraft = await renderer.evaluate('document.querySelector(".composer textarea").value');
    originalMotion = await renderer.evaluate('(async()=>(await window.mingshen.getUiPreferences()).motion)()');
    if (phase === 'actual-host') {
      await sample('idle');
      await click('.composer textarea');
      await sample('typing', { during: async check => {
        let previous = await readMotion();
        assert.equal(previous.composerFocused, true, 'Continuous typing must target the real focused composer');
        check.typing = { beforeFirstInput: previous, observations: [] };
        await renderer.evaluate(`(()=>{const owner=window[${q(ownerKey)}],observation={events:[],overflow:false};
          observation.record=records=>{for(const record of records){if(observation.events.length>=128){observation.overflow=true;continue}
            observation.events.push({at:performance.now(),index:owner.canvases.indexOf(record.target),attribute:record.attributeName,oldValue:record.oldValue,value:record.target.getAttribute(record.attributeName)})}};
          observation.observer=new MutationObserver(observation.record);
          for(const canvas of owner.canvases)observation.observer.observe(canvas,{attributes:true,attributeOldValue:true,attributeFilter:['data-render-mode','data-render-quality','data-frame-budget']});
          owner.typing=observation;return true})()`);
        try {
          for (const text of ['Persistent ', 'Orbit ', 'typing ', 'fixture ', 'continues ', 'naturally']) {
            await renderer.send('Input.insertText', { text });
            const immediately = await readMotion();
            assert.equal(immediately.composerFocused, true);
            assert.equal(immediately.draftLength, previous.draftLength + text.length, 'Trusted input must reach the actual composer draft');
            await sleep(400);
            const current = await readMotion();
            check.typing.observations.push({ text, immediately, after: current });
            for (const state of [immediately, current]) {
              assert.equal(state.identity, true);
              assert.equal(state.scene, state.originalScene);
              assert.equal(state.canvases.length, 2);
              for (const canvas of state.canvases) {
                assert.equal(canvas.identity, true);
                assert.equal(canvas.mode, 'animated', 'Trusted input must never temporarily pause persistent chrome');
              }
            }
            for (let index = 0; index < current.canvases.length; index++)
              assert.ok(current.canvases[index].metrics.paints > previous.canvases[index].metrics.paints, 'Each continuous typing interval must contain a real backdrop paint');
            previous = current;
          }
        } finally {
          check.typing.transitions = await renderer.evaluate(`(()=>{const owner=window[${q(ownerKey)}],observation=owner.typing;
            observation.record(observation.observer.takeRecords());observation.observer.disconnect();delete owner.typing;return{events:observation.events,overflow:observation.overflow}})()`);
        }
        assert.equal(check.typing.transitions.overflow, false, 'The bounded input transition observer must not overflow');
        assert.equal(check.typing.transitions.events.some(event => (event.attribute === 'data-render-mode' || event.attribute === 'data-render-quality') && (event.oldValue === 'static' || event.value === 'static')), false, 'Input must not hide a transient pause between sampled endpoints');
      } });
      await key('a', 'KeyA', 65, 2);
      await key('Backspace', 'Backspace', 8);
      if (originalDraft) await renderer.send('Input.insertText', { text: originalDraft });
      for (const [surface, ready] of [['workstation', '.creative-editor h1'], ['image-studio', '.image-studio'], ['dashboard', '[data-testid="harness-dashboard"]']]) {
        await click(`.surface-navigation button[data-surface-action="${surface}"]`);
        await waitFor(renderer, `Boolean(document.querySelector(${q(ready)})?.getClientRects().length)`);
        await sample(surface);
      }
      await chat();
      await click('[data-testid="home-brand-menu-trigger"]');
      await waitFor(renderer, 'Boolean(document.querySelector("[data-home-brand-menu=open]"))');
      await sample('menu-overlay');
      await key('Escape', 'Escape', 27);
      await openSettings('appearance');
      await sample('settings');
      await closeSettings();
    } else {
      receipt.controlledTriggers = [];
      const resetControlled = async name => {
        await setMedia([]);
        await controlledPower('speed-limit-change', { limit: 100 });
        await controlledPower('on-ac');
        await waitFor(renderer, 'window.mingshen.getScenePowerState().then(value=>value.powerSource==="ac"&&value.backdropBudget==="full")');
        const sampleResult = await sample(`${name}-independent-baseline`);
        return { name, baseline: await readEnvironment(), qualities: sampleResult.after.canvases.map(canvas => canvas.quality) };
      };
      const completeTrigger = async trigger => {
        trigger.observed = await readEnvironment();
        trigger.proof = trigger.qualities.every(quality => quality === 'full') ? 'independent-full-to-economy-transition' : 'trigger-accepted-with-existing-economy-reason';
        receipt.controlledTriggers.push(trigger);
        if (trigger.proof !== 'independent-full-to-economy-transition') {
          (receipt.limitations ??= []).push(`${trigger.name}: real device or user preferences already required economy; continued movement is proved, but this trigger did not independently establish a full-to-economy transition.`);
        }
      };
      const batteryTrigger = await resetControlled('battery');
      await controlledPower('on-battery');
      await waitFor(renderer, 'window.mingshen.getScenePowerState().then(value=>value.powerSource==="battery")');
      await sample('battery', { economy: true });
      await completeTrigger(batteryTrigger);
      const speedTrigger = await resetControlled('constrained-budget');
      await controlledPower('speed-limit-change', { limit: 20 });
      await waitFor(renderer, 'window.mingshen.getScenePowerState().then(value=>value.powerSource==="ac"&&value.backdropBudget==="economy")');
      await sample('constrained-budget', { economy: true });
      await completeTrigger(speedTrigger);
      const motionTrigger = await resetControlled('reduced-motion');
      await setMedia([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
      await waitFor(renderer, 'matchMedia("(prefers-reduced-motion: reduce)").matches');
      await sample('reduced-motion-economy', { economy: true });
      await completeTrigger(motionTrigger);
      await setMedia([]);
      await setStaticBackground(true);
      await sample('explicit-static', { moving: false });
      await setStaticBackground(false);
      await setMotion('off');
      await sample('explicit-motion-off', { moving: false });
      await setMotion(originalMotion);
      await sample('resumed-after-opt-out');
    }
  } catch (error) {
    failure = error;
    receipt.failure = String(error.stack || error);
  } finally {
    try {
      if (await renderer.evaluate('Boolean(document.querySelector(".settings-workspace"))')) await closeSettings();
      if (phase !== 'actual-host') {
        await setMedia([]);
        await setStaticBackground(false);
        if (originalMotion) await setMotion(originalMotion);
        await controlledPower('speed-limit-change', { limit: 100 });
        await controlledPower('on-ac');
      }
      await chat();
      if (originalDraft !== undefined && await renderer.evaluate('document.querySelector(".composer textarea").value') !== originalDraft) {
        await click('.composer textarea');
        await key('a', 'KeyA', 65, 2);
        await key('Backspace', 'Backspace', 8);
        if (originalDraft) await renderer.send('Input.insertText', { text: originalDraft });
      }
      await renderer.evaluate(`(()=>{window[${q(ownerKey)}]?.typing?.observer.disconnect();delete window[${q(ownerKey)}];return true})()`);
      receipt.restored = true;
    } catch (error) {
      receipt.restorationFailure = String(error.stack || error);
      failure ??= error;
    }
  }
  if (failure) throw failure;
  receipt.complete = true;
  return receipt;
}
