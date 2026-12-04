import assert from 'node:assert/strict';
import sharp from 'sharp';
import { runWorkbenchFileTreeEffects } from './workbench-file-tree-effects.mjs';
import { waitAnimationFrames } from './desktop-smoke-fixture.mjs';
import { runPersistentOrbitBackdrop } from './workbench-orbit-persistence.mjs';

const q = JSON.stringify;
const titleSelector = '.workspace-home__title-gradient';
const cubeRoot = '.workbench-field[data-backdrop="cubes"]';
const cubeCanvas = `${cubeRoot} canvas.workbench-field__cubes`;
const backgroundRoot = '[data-image-studio-background]';
const backgroundModes = ['drift-wall', 'infinite-spiral', 'dither', 'orbit-images', 'spiral-3d'];

export async function runVisualUpgradeEffects({
  renderer, main, verifyMain, verifyRenderer, requireBase, pid, temporary, capture, prepareTransientCapture,
  pointerClick, waitFor, sleep, key, style, theme, setMedia, setStaticBackground, openSettings, closeSettings,
  reload, pixelDifference, allowSyntheticActionPower, beginRecording, endRecording,
  setStage, receipt, resizeViewport, cubesGeometryOnly = false, present = async () => {},
}) {
  Object.assign(receipt, {
    scope: 'Focused same-instance visual-upgrade acceptance, not the legacy complete material matrix.',
    baseline: [], controlled: [], failures: [], titleSamples: [], fileTree: {}, orbitBackdrop: {},
    boundaries: [
      'Only the isolated source experimental application is used. All provider network and chat/image generation remain blocked.',
      'The first phase uses actual host power and unmodified dynamic-background preferences. Controlled nominal AC power is a separately labelled second phase, never baseline proof.',
      'Screenshots and recordings contain owned-renderer frames only. A native always-on-top request is presentation assistance, not a product acceptance condition.',
      'Ordinary visual failures remain failed and do not prevent independent surfaces from being observed; ownership or document-binding loss aborts immediately.',
    ],
  });
  const click = selector => pointerClick(renderer, `document.querySelector(${q(selector)})`);
  const power = () => renderer.evaluate('window.mingshen.getScenePowerState()');
  const snapshot = selector => renderer.evaluate(`(()=>{
    const element=document.querySelector(${q(selector)});if(!element)return null;
    const r=element.getBoundingClientRect(),s=getComputedStyle(element);
    return{tag:element.tagName,attributes:Object.fromEntries([...element.attributes].filter(a=>a.name.startsWith('data-')).map(a=>[a.name,a.value])),
      visible:!!element.getClientRects().length&&r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none',
      rect:{left:r.left,top:r.top,width:r.width,height:r.height,right:r.right,bottom:r.bottom},
      visibility:document.visibilityState,focus:document.hasFocus(),theme:document.documentElement.dataset.theme,
      interfaceStyle:document.documentElement.dataset.interfaceStyle,background:s.backgroundColor,transform:s.transform,
      media:{reduced:matchMedia('(prefers-reduced-motion: reduce)').matches,hover:matchMedia('(hover: hover)').matches,motion:document.documentElement.dataset.motion},
      columns:[...element.querySelectorAll('[data-drift-column]')].map(column=>({index:column.dataset.driftColumn,transform:getComputedStyle(column).transform})),
      artworks:[...element.querySelectorAll('[data-studio-art-index]')].map(art=>({index:art.dataset.studioArtIndex,transform:getComputedStyle(art).transform,opacity:getComputedStyle(art).opacity})),
      animations:element.getAnimations({subtree:true}).map(a=>({playState:a.playState,currentTime:a.currentTime,duration:a.effect?.getComputedTiming().duration})),
      images:[...element.querySelectorAll('img')].map(image=>({src:image.getAttribute('src'),loaded:image.complete&&image.naturalWidth>0,width:image.naturalWidth,height:image.naturalHeight})),
      canvases:[...element.querySelectorAll('canvas')].map(canvas=>({width:canvas.width,height:canvas.height,attributes:{...canvas.dataset}}))};
  })()`);
  const visible = async selector => {
    await verifyRenderer();
    if (!await renderer.evaluate("document.visibilityState==='visible'&&document.hasFocus()"))
      await renderer.send('Page.bringToFront');
    await waitFor(renderer, `document.visibilityState==='visible'&&!!document.querySelector(${q(selector)})?.getClientRects().length`);
    const state = await snapshot(selector);
    assert.equal(state.visible, true, `Required visual surface is not visible: ${selector}`);
    assert.equal(state.visibility, 'visible');
    return state;
  };
  const runCase = async (group, name, action) => {
    setStage(`visual-upgrade/${group}/${name}`);
    await verifyMain();
    await verifyRenderer();
    await present(`scenario/${group}/${name}`);
    const entry = { name, status: 'running', powerBefore: await power() };
    receipt[group].push(entry);
    try {
      Object.assign(entry, await action());
      await verifyRenderer();
      entry.powerAfter = await power();
      entry.status = 'passed';
    } catch (error) {
      // A lost document or process is not an independent visual failure.
      await verifyMain();
      await verifyRenderer();
      entry.status = 'failed';
      entry.error = String(error.stack || error);
      receipt.failures.push({ group, name, error: entry.error });
      console.error(`Independent visual-upgrade failure: ${q(receipt.failures.at(-1))}`);
      await capture(`upgrade-${group}-${name}-failure`).catch(() => {});
    }
    return entry;
  };
  const sampleFrames = async (name, selector, count = 3, interval = 140) => {
    const state = await visible(selector);
    const states = [{ state, power: await power() }];
    let previous = await capture(`${name}-frame-0`);
    const canvasPixels = async () => renderer.evaluate(`(()=>{const c=document.querySelector(${q(cubeCanvas)});return c?{width:c.width,height:c.height,png:c.toDataURL('image/png')}:null})()`);
    let previousCanvas = selector === cubeRoot ? await canvasPixels() : undefined;
    const differences = [];
    const columnTransforms = [state.columns];
    for (let index = 1; index < count; index++) {
      await sleep(interval);
      const currentState = await visible(selector);
      states.push({ state: currentState, power: await power() });
      assert.deepEqual(currentState.rect, state.rect, `${name}: sampling changed surface geometry`);
      const current = await capture(`${name}-frame-${index}`);
      if (selector === cubeRoot) {
        const currentCanvas = await canvasPixels();
        assert.ok(previousCanvas && currentCanvas, 'A canvas disappeared during pixel observation');
        assert.equal(currentCanvas.width, previousCanvas.width);
        assert.equal(currentCanvas.height, previousCanvas.height);
        differences.push(await pixelDifference(Buffer.from(previousCanvas.png.split(',')[1], 'base64'), Buffer.from(currentCanvas.png.split(',')[1], 'base64'), { left: 0, top: 0, width: currentCanvas.width, height: currentCanvas.height }));
        previousCanvas = currentCanvas;
      } else differences.push(await pixelDifference(previous, current, state.rect));
      columnTransforms.push(currentState.columns);
      previous = current;
    }
    return { state, states, differences, columnTransforms, canvasOnly: selector === cubeRoot, changingFrames: differences.filter(value => value.changedPixels > 20 && value.maxDelta >= 3).length };
  };
  const frames = async (name, selector, count = 3, interval = 140) => {
    const transitions = [];
    // Product interaction protection lasts 800ms after actual pointerdown/keys.
    // Observe after that window without changing the product clock or lifecycle.
    for (let attempt = 0; attempt < 3; attempt++) {
      await sleep(850);
      const sampled = await sampleFrames(`${name}-attempt-${attempt}`, selector, count, interval);
      const signatures = sampled.states.map(({ state, power }) => JSON.stringify({
        state: state.attributes['data-flow-state'] || state.attributes['data-background-state'] || state.attributes['data-drift-state'],
        source: state.attributes['data-flow-power-source'], reason: state.attributes['data-background-reason'] || state.attributes['data-drift-reason'],
        power: { allowed: power.allowed, backdropBudget: power.backdropBudget, powerSource: power.powerSource },
      }));
      if (new Set(signatures).size === 1) return { ...sampled, attempt, transitions };
      transitions.push({ attempt, signatures });
    }
    assert.fail(`No stable actual lifecycle/power window for ${name}: ${q(transitions)}`);
  };
  const titleFrames = async (styleName, expected, sample) => {
    const { effect } = expected;
    const observations = [];
    const differences = [];
    const canvasDifferences = [];
    const schedule = effect === 'particle' ? [0, 140, 280, 1500, 1850, 2320] : [0, 140, 280];
    const takeFrame = effect === 'particle' && prepareTransientCapture
      ? await prepareTransientCapture(`title-${styleName}-${effect}`) : capture;
    Object.assign(sample, { complete: false, observations, differences, canvasDifferences, schedule,
      boundary: 'Particle samples follow the actual finite CSS animation clock through natural aggregation and the 1900-2350ms text handoff. Preflighted owned-renderer transient captures avoid late-frame orchestration delay; no animation, clock, random selection or pixel threshold is changed.' });
    const read = `(()=>{const e=document.querySelector(${q(titleSelector)});if(!e)return null;
      const s=getComputedStyle(e),r=e.closest('.workspace-home__title').getBoundingClientRect(),c=e.querySelector('canvas'),b=e.querySelector('.home-title-visual__base');
      const nodes=[e,...e.querySelectorAll('.home-title-visual__base,.home-title-visual__glyph,.home-title-visual__outline,.home-title-visual__fill,svg text')];
      const animation=e.getAnimations({subtree:true}).find(value=>value.animationName==='home-title-particles-settle');
      return{effect:e.dataset.titleEffect,stage:e.dataset.titleEffectStage,index:Number(e.dataset.titleCopyIndex||0),
        cycles:Number(e.dataset.titleEffectCycles||0),bag:Number(e.dataset.titleEffectBag||0),position:Number(e.dataset.titleEffectPosition||0),
        at:performance.now(),animation:animation?{name:animation.animationName,currentTime:typeof animation.currentTime==='number'?animation.currentTime:null,playState:animation.playState}:null,
        text:e.textContent,color:s.color,foregroundColors:[s.color,...['--rb-title-solid','--rb-title-middle','--rb-title-blue'].map(name=>s.getPropertyValue(name).trim())],
        rect:{left:r.left,top:r.top,width:r.width,height:r.height},
        signature:nodes.slice(0,32).map(n=>{const s=getComputedStyle(n);return[n.textContent,s.display,s.visibility,s.opacity,s.transform,s.filter,s.clipPath,s.strokeDashoffset]}),
        base:b?{opacity:getComputedStyle(b).opacity,color:getComputedStyle(b).color}:null,
        canvas:c?{width:c.width,height:c.height,opacity:getComputedStyle(c).opacity,png:c.toDataURL('image/png')}:null};})()`;
    const matches = state => state?.effect === effect && state.stage === 'active'
      && state.index === expected.index && state.cycles === expected.cycles
      && state.bag === expected.bag && state.position === expected.position;
    const interrupted = state => {
      sample.interruptedBy = state ? { effect: state.effect, stage: state.stage, index: state.index,
        cycles: state.cycles, bag: state.bag, position: state.position, animation: state.animation } : { missing: true };
      return sample;
    };
    const frames = [];
    const waitDeadline = Date.now() + 3000;
    for (let index = 0; index < schedule.length; index++) {
      if (effect !== 'particle' && index) await sleep(140);
      let state = await renderer.evaluate(read);
      if (!matches(state)) return interrupted(state);
      if (effect === 'particle') {
        assert.ok(Number.isFinite(state.animation?.currentTime), 'Particle title must expose its real finite CSS animation clock');
        while (state.animation.currentTime < schedule[index]) {
          assert.ok(Date.now() < waitDeadline, 'The natural particle animation clock must advance to its bounded sample');
          await sleep(Math.min(100, Math.max(1, schedule[index] - state.animation.currentTime)));
          state = await renderer.evaluate(read);
          if (!matches(state)) return interrupted(state);
          assert.ok(Number.isFinite(state.animation?.currentTime), 'Particle title must retain its real CSS animation clock');
        }
      }
      const captureName = `upgrade-controlled-title-${styleName}-${effect}-copy-${expected.index}-cycle-${expected.cycles}-sample-${sample.attempt}-frame-${index}`;
      const image = await takeFrame(captureName);
      const after = await renderer.evaluate(`(()=>{const e=document.querySelector(${q(titleSelector)});return e?{effect:e.dataset.titleEffect,stage:e.dataset.titleEffectStage,
        at:performance.now(),index:Number(e.dataset.titleCopyIndex||0),cycles:Number(e.dataset.titleEffectCycles||0),bag:Number(e.dataset.titleEffectBag||0),position:Number(e.dataset.titleEffectPosition||0)}:null})()`);
      const observation = { ...state, targetMs: schedule[index], captureName, afterCapture: after,
        canvas: state.canvas ? { width: state.canvas.width, height: state.canvas.height, opacity: state.canvas.opacity } : null };
      observations.push(observation);
      const completedFinalParticleHandoff = effect === 'particle' && index === schedule.length - 1
        && after?.effect === effect && after.stage === 'holding' && after.index === expected.index
        && after.cycles === expected.cycles + 1 && after.bag === expected.bag && after.position === expected.position;
      if (!matches(after) && !completedFinalParticleHandoff) return interrupted(after);
      if (completedFinalParticleHandoff) observation.completedNaturalHandoffDuringCapture = true;
      frames.push({ state, image, observation });
    }
    // Analyze after acquisition so image decoding does not consume the finite effect's sampling window.
    let previous;
    let previousCanvas;
    for (const { state, image, observation } of frames) {
      const metadata = await sharp(image).metadata();
      const crop = { left: Math.max(0, Math.floor(state.rect.left)), top: Math.max(0, Math.floor(state.rect.top)),
        width: Math.min(metadata.width - Math.max(0, Math.floor(state.rect.left)), Math.floor(state.rect.width)),
        height: Math.min(metadata.height - Math.max(0, Math.floor(state.rect.top)), Math.floor(state.rect.height)) };
      const colors = state.foregroundColors.map(value => {
        if (/^#[\da-f]{6}$/i.test(value)) return [1, 3, 5].map(start => Number.parseInt(value.slice(start, start + 2), 16));
        if (!/^rgba?\(/.test(value)) return null;
        const channels = value.match(/[\d.]+/g)?.map(Number);
        return channels?.length >= 3 && (channels.length < 4 || channels[3] > 0) ? channels.slice(0, 3) : null;
      }).filter(Boolean);
      assert.ok(colors.length, 'The rendered title must have a nontransparent solid or gradient foreground color');
      const pixels = await sharp(image).extract(crop).removeAlpha().raw().toBuffer();
      let foregroundPixels = 0;
      for (let at = 0; at < pixels.length; at += 3)
        if (colors.some(rgb => Math.max(...rgb.map((value, channel) => Math.abs(value - pixels[at + channel]))) <= 40)) foregroundPixels++;
      if (state.canvas) {
        const raw = await sharp(Buffer.from(state.canvas.png.split(',')[1], 'base64')).ensureAlpha().raw().toBuffer();
        let nontransparentPixels = 0, opaquePixels = 0, maxAlpha = 0;
        for (let at = 3; at < raw.length; at += 4) {
          if (raw[at] > 0) nontransparentPixels++;
          if (raw[at] === 255) opaquePixels++;
          maxAlpha = Math.max(maxAlpha, raw[at]);
        }
        observation.canvasPixels = { nontransparentPixels, opaquePixels, maxAlpha };
      }
      if (previous) differences.push(await pixelDifference(previous, image, state.rect));
      if (previousCanvas && state.canvas) canvasDifferences.push(await pixelDifference(
        Buffer.from(previousCanvas.png.split(',')[1], 'base64'), Buffer.from(state.canvas.png.split(',')[1], 'base64'),
        { left: 0, top: 0, width: state.canvas.width, height: state.canvas.height }));
      observation.foregroundPixels = foregroundPixels;
      previous = image;
      previousCanvas = state.canvas;
    }
    assert.ok(observations.some(state => state.foregroundPixels > 12), `${effect} must draw real title foreground pixels, not only update dataset state`);
    assert.ok(differences.some(value => value.changedPixels > 12 && value.maxDelta >= 3), `${effect} must change actual title-region pixels`);
    if (effect === 'particle') assert.ok(canvasDifferences.some(value => value.changedPixels > 12 && value.maxDelta >= 3), 'Particle title must change its own canvas pixels independently of the background');
    else assert.ok(new Set(observations.map(state => JSON.stringify(state.signature))).size > 1, `${effect} must change actual foreground text or computed glyph effects independently of background movement`);
    sample.complete = true;
    return sample;
  };
  const move = async (selector, xFraction, yFraction = 0.5) => {
    const state = await visible(selector);
    const x = state.rect.left + state.rect.width * xFraction;
    const y = state.rect.top + state.rect.height * yFraction;
    await renderer.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
    await waitAnimationFrames(renderer, 'visual-upgrade trusted pointer settle');
    return { x, y, state };
  };
  const chat = async () => {
    await pointerClick(renderer, 'document.querySelector(\'.surface-navigation button[data-surface-action="conversation"]\')');
    await waitFor(renderer, 'Boolean(document.querySelector(".workspace-home"))');
  };
  const studio = async () => {
    await pointerClick(renderer, 'document.querySelector(".surface-navigation [data-surface-action=image-studio]")');
    await waitFor(renderer, `(()=>{const e=document.querySelector(${q(backgroundRoot)});return !!e&&e.dataset.backgroundReason!=='initializing'&&!!e.getClientRects().length})()`, 5_000);
    await waitAnimationFrames(renderer, 'committed natural Image Studio entry');
  };
  const settle = async selector => {
    await waitFor(renderer, `(()=>{const e=document.querySelector(${q(selector)});return !!e&&!e.getAnimations({subtree:true}).some(a=>a.playState==='running'&&a.effect?.getComputedTiming().iterations!==Infinity)})()`);
    await waitAnimationFrames(renderer, 'visual-upgrade native transition settle');
  };

  receipt.actualPowerAtStart = await power();
  receipt.preferencesAtStart = await renderer.evaluate('window.mingshen.getUiPreferences()');
  assert.notEqual(receipt.preferencesAtStart.orbitStaticBackground, true, 'Focused baseline must not inherit the legacy static-background fixture');
  setStage('visual-upgrade/natural-session-entry');
  await click('.workspace-launchpad .workspace-launch-action');
  await waitFor(renderer, 'Boolean(document.querySelector("#new-session-title"))');
  await click('.dialog[aria-labelledby=new-session-title] button[type=submit]');
  await waitFor(renderer, 'Boolean(document.querySelector(".workspace-home"))&&!document.querySelector("#new-session-title")');
  await waitFor(renderer, 'Boolean(document.querySelector(".session-row--selected,.chat-session-row--selected")?.closest("[data-session-id]"))');
  const sessionId = await renderer.evaluate('document.querySelector(".session-row--selected,.chat-session-row--selected")?.closest("[data-session-id]")?.dataset.sessionId');
  assert.ok(sessionId, 'Natural session creation must select its new conversation');
  receipt.sessionId = sessionId;

  async function cubeCheck(group, styleName, palette, requireMotion, embedded = false) {
    const check = async () => {
      await chat();
      await style(styleName, '.workspace-home');
      await theme(palette);
      await visible(cubeRoot);
      await sleep(850);
      const canvas = await renderer.evaluate(`(()=>{const c=document.querySelector(${q(cubeCanvas)});return c?{width:c.width,height:c.height,png:c.toDataURL('image/png')}:null})()`);
      assert.ok(canvas?.width > 100 && canvas.height > 100, 'Cubes must have a real non-empty backing canvas');
      const actualPower = await power();
      const nativeState = await snapshot(cubeRoot);
      if (!requireMotion && actualPower.backdropBudget === 'off' && nativeState.attributes['data-flow-state'] === 'paused') {
        const state = nativeState;
        assert.equal(state.attributes['data-flow-state'], 'paused', 'An actual off power budget must pause the decorative field');
        await sleep(500);
        const after = await renderer.evaluate(`(()=>{const c=document.querySelector(${q(cubeCanvas)});return{width:c.width,height:c.height,png:c.toDataURL('image/png')}})()`);
        assert.equal(after.width, canvas.width);
        assert.equal(after.height, canvas.height);
        const pixels = await pixelDifference(Buffer.from(canvas.png.split(',')[1], 'base64'), Buffer.from(after.png.split(',')[1], 'base64'), { left: 0, top: 0, width: canvas.width, height: canvas.height });
        assert.equal(pixels.changedPixels, 0, 'Actual host power-off fallback must leave its real backing canvas unchanged');
        const foreground = await renderer.evaluate(`(()=>{const home=document.querySelector('.workspace-home'),heading=home?.querySelector('h1'),composer=home?.querySelector('.composer textarea');return{heading:heading?.querySelector('.visually-hidden')?.textContent,title:heading?.title,composerVisible:!!composer?.getClientRects().length}})()`);
        assert.ok(foreground.heading?.trim() && foreground.composerVisible, 'Power fallback must retain the real title and composer');
        assert.equal(foreground.title, foreground.heading);
        await capture(`upgrade-${group}-cubes-${styleName}-${palette}-actual-power-off-fallback`);
        return { actualPower, powerLimited: true, motionVerified: false, state, foreground, canvas: { width: canvas.width, height: canvas.height }, sampleDurationMs: 500, pixels,
          conclusion: 'Actual host power-off fallback only: the decorative canvas is unchanged and the complete title and composer remain available. No active Cubes motion or pointer response is inferred; controlled allowed-power evidence is separate.' };
      }
      const pixels = await sharp(Buffer.from(canvas.png.split(',')[1], 'base64')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      let painted = 0;
      let colored = 0;
      let maxChannelDelta = 0;
      for (let index = 0; index < pixels.data.length; index += pixels.info.channels) {
        if (pixels.data[index + 3] < 250) continue;
        painted++;
        const delta = Math.max(pixels.data[index], pixels.data[index + 1], pixels.data[index + 2])
          - Math.min(pixels.data[index], pixels.data[index + 1], pixels.data[index + 2]);
        maxChannelDelta = Math.max(maxChannelDelta, delta);
        if (delta > 8) colored++;
      }
      assert.ok(painted >= 100, 'Cubes canvas is blank');
      assert.ok(colored / painted < 0.01, 'Cubes must keep the requested grayscale palette');
      const sampled = await frames(`upgrade-${group}-cubes-${styleName}-${palette}`, cubeRoot, 4);
      const flowState = sampled.state.attributes['data-flow-state'];
      const canMove = flowState === 'running' || flowState === 'economy';
      if (requireMotion) assert.equal(canMove, true, 'Controlled Cubes motion acceptance must enter the trusted two-position pointer checks');
      if (requireMotion || canMove) assert.ok(sampled.changingFrames >= 2, 'Allowed Cubes auto ripple must change actual canvas pixels');
      else assert.equal(sampled.changingFrames, 0, 'A power-limited Cubes surface must remain static');
      let pointer;
      if (canMove) {
        // The observer invokes the untouched drawImage first; it never controls time, input or paint.
        await renderer.evaluate(`(()=>{
          if(window.__upgradeCubeProbe)throw new Error('A Cubes observer is already installed');
          const prototype=CanvasRenderingContext2D.prototype,original=Object.getOwnPropertyDescriptor(prototype,'drawImage');
          if(!original?.configurable||typeof original.value!=='function')throw new Error('Cannot observe original Cubes drawImage');
          const tiles=new Map(),events=[];let count=0,truncated=false;
          const replacement=function(...args){const result=original.value.apply(this,args);
            if(this.canvas.matches(${q(cubeCanvas)})&&args.length===9){count++;const value={frame:args[1]/args[3],angles:args[0].width/args[3],sourceWidth:args[3],x:args[5],y:args[6],width:args[7],height:args[8],at:performance.now()};
              const key=value.x+','+value.y;if(tiles.has(key)||tiles.size<2048)tiles.set(key,value);else truncated=true;}
            return result;};
          const input=e=>{if(events.length<16)events.push({x:e.clientX,y:e.clientY,trusted:e.isTrusted,at:performance.now()})};
          window.addEventListener('pointermove',input,true);
          Object.defineProperty(prototype,'drawImage',{...original,value:replacement});
          window.__upgradeCubeProbe={read:()=>({count,truncated,events:[...events],tiles:[...tiles.values()]}),restore:()=>{
            if(Object.getOwnPropertyDescriptor(prototype,'drawImage')?.value!==replacement)throw new Error('Cubes draw observer ownership changed');
            Object.defineProperty(prototype,'drawImage',original);window.removeEventListener('pointermove',input,true);delete window.__upgradeCubeProbe;}};return true;})()`);
        try {
          const observations = [];
          for (const [name, x, y] of [['left', 0.25, 0.3], ['right', 0.78, 0.7]]) {
            const beforeCanvas = await renderer.evaluate(`document.querySelector(${q(cubeCanvas)}).toDataURL('image/png')`);
            const point = await move(cubeRoot, x, y);
            const target = await renderer.evaluate(`(()=>{const c=document.querySelector(${q(cubeCanvas)}),r=c.getBoundingClientRect(),metrics=c.__mingshenCubesMetrics?.();
              if(!metrics)throw new Error('The native Cubes layout metrics are required for device-specific pointer attribution');
              const pitch=metrics.pitch,scale=c.width/r.width,scaleY=c.height/r.height;
              if(pitch!==62)throw new Error('Cubes must retain the reference 62 CSS-pixel pitch');
              const column=Math.floor((${point.x}-r.left)/pitch),row=Math.floor((${point.y}-r.top)/pitch),x=Math.round(column*pitch*scale),y=Math.round(row*pitch*scaleY);
              return{x,y,width:Math.round((column+1)*pitch*scale)-x,height:Math.round((row+1)*pitch*scaleY)-y,scale,scaleY,pitch,metrics,canvasRect:{left:r.left,top:r.top,width:r.width,height:r.height},devicePixelRatio};})()`);
            await waitFor(renderer, `(()=>{const p=window.__upgradeCubeProbe.read(),event=p.events.findLast(e=>e.trusted&&Math.abs(e.x-${point.x})<1&&Math.abs(e.y-${point.y})<1);return !!event&&p.tiles.some(t=>t.at>=event.at&&Math.abs(t.x-${target.x})<=1&&Math.abs(t.y-${target.y})<=1&&t.frame>=Math.floor((t.angles-1)*.75))})()`, 2_500);
            const observed = await renderer.evaluate('window.__upgradeCubeProbe.read()');
            assert.equal(observed.truncated, false, 'Cubes observation must fit its bounded grid without modifying product drawing');
            assert.ok(observed.events.some(event => event.trusted && Math.abs(event.x - point.x) < 1 && Math.abs(event.y - point.y) < 1), 'Cubes must receive actual trusted pointer input');
            assert.ok(observed.tiles.length > 0 && observed.tiles.every(tile => tile.angles === 48 && tile.sourceWidth === 96), 'The rendered Cubes atlas must expose all 48 angles at its native 96-pixel tile resolution');
            const input = observed.events.findLast(event => event.trusted && Math.abs(event.x - point.x) < 1 && Math.abs(event.y - point.y) < 1);
            const hotspot = observed.tiles.find(tile => Math.abs(tile.x - target.x) <= 1 && Math.abs(tile.y - target.y) <= 1);
            const afterCanvas = await renderer.evaluate(`document.querySelector(${q(cubeCanvas)}).toDataURL('image/png')`);
            const localPixels = await pixelDifference(Buffer.from(beforeCanvas.split(',')[1], 'base64'), Buffer.from(afterCanvas.split(',')[1], 'base64'), { left: target.x, top: target.y, width: target.width, height: target.height });
            assert.ok(localPixels.changedPixels > 12 && localPixels.maxDelta >= 3, 'The actual hovered Cubes tile must change its own canvas pixels after trusted pointer input');
            observations.push({ name, point, target, hotspot, observed, localPixels, latestHotspotPaintAfterInputMs: hotspot.at - input.at });
            await capture(`upgrade-${group}-cubes-${styleName}-${palette}-pointer-${name}`);
          }
          const [first, second] = observations;
          // A dirty tile stops drawing once it settles; its last zero-angle paint may precede later pointer input.
          await waitFor(renderer, `window.__upgradeCubeProbe.read().tiles.some(tile=>Math.abs(tile.x-${first.target.x})<=1&&Math.abs(tile.y-${first.target.y})<=1&&tile.frame<5&&tile.at>${first.hotspot.at})`, 2_500);
          const finalProbe = await renderer.evaluate('window.__upgradeCubeProbe.read()');
          const oldTile = finalProbe.tiles.find(tile => Math.abs(tile.x - first.target.x) <= 1 && Math.abs(tile.y - first.target.y) <= 1);
          assert.ok(oldTile && oldTile.frame < 5 && oldTile.at > first.hotspot.at, 'The first actually raised pointer tile must paint a fresh settled angle');
          pointer = { causal: true, observations, relaxedPriorHotspot: oldTile, pointerEvents: finalProbe.events };
        } catch (error) {
          const diagnostics = await renderer.evaluate(`({probe:window.__upgradeCubeProbe?.read(),visibility:document.visibilityState,focused:document.hasFocus(),flow:document.querySelector(${q(cubeRoot)})?.dataset})`).catch(readError => ({ readError: String(readError) }));
          error.stack = `${error.stack || error}\nCubes failure diagnostics: ${q(diagnostics)}`;
          throw error;
        } finally { await renderer.evaluate('window.__upgradeCubeProbe?.restore();true'); }
      } else pointer = { causal: false, reason: 'Actual host power does not permit pointer animation; no controlled result is substituted.' };
      return { canvas: { width: canvas.width, height: canvas.height, painted, colored, maxChannelDelta }, sampled, canMove, pointer,
        conclusion: requireMotion ? 'Actual grayscale pixels and multi-frame motion observed under controlled allowed power.' : 'Actual-host grayscale rendering and lifecycle state observed; motion is not inferred from controlled power.' };
    };
    return embedded ? check() : runCase(group, `cubes-${styleName}-${palette}`, check);
  }

  async function cubeGeometryChecks() {
    receipt.scope = 'Reference-size Cubes geometry, native compositor pixels and controlled power roundtrips in the isolated source Electron application.';
    const observations = receipt.cubeGeometry = [];
    const read = pixels => renderer.evaluate(`(()=>{
      const canvas=document.querySelector(${q(cubeCanvas)}),root=document.querySelector(${q(cubeRoot)}),owner=window.__upgradeGeometryOwner;
      if(!canvas||!root||!canvas.__mingshenCubesMetrics)throw new Error('The native Cubes canvas and metrics are required');
      const rect=canvas.getBoundingClientRect();return{at:performance.now(),identity:canvas===owner?.canvas&&root===owner?.root,
        metrics:canvas.__mingshenCubesMetrics(),width:canvas.width,height:canvas.height,devicePixelRatio,
        viewport:{width:innerWidth,height:innerHeight},rect:{left:rect.left,top:rect.top,width:rect.width,height:rect.height},
        state:root.dataset.flowState,powerSource:root.dataset.flowPowerSource,visibility:document.visibilityState,focus:document.hasFocus(),
        ...( ${pixels} ? {png:canvas.toDataURL('image/png')} : {})};})()`);
    const geometry = state => ({ pitch: state.metrics.pitch, columns: state.metrics.columns, rows: state.metrics.rows,
      cells: state.metrics.cells, width: state.width, height: state.height, rect: state.rect });
    const validate = (state, expectedRate) => {
      assert.equal(state.identity, true, 'Power and media changes must retain the actual Cubes canvas');
      assert.equal(state.metrics.disposed, false);
      assert.equal(state.metrics.pitch, 62, 'The small reference is exactly 93 native pixels at 150% scaling');
      assert.equal(state.metrics.columns, Math.ceil(state.rect.width / 62));
      assert.equal(state.metrics.rows, Math.ceil(state.rect.height / 62));
      assert.equal(state.metrics.cells, state.metrics.columns * state.metrics.rows);
      assert.equal(state.metrics.rasterWidth, state.width);
      assert.equal(state.metrics.rasterHeight, state.height);
      assert.ok(state.width <= 1440 && state.height <= 960, 'Raster work must retain its independent fixed budget');
      assert.ok(Math.abs(state.metrics.rasterScale - state.width / state.rect.width) < 0.000001);
      assert.ok(Math.abs(state.metrics.rasterScaleY - state.height / state.rect.height) < 0.000001);
      assert.ok(state.metrics.rasterScale <= 1.5 + 1 / state.rect.width);
      assert.equal(state.metrics.targetRate, expectedRate);
      assert.equal(state.metrics.animationCellLimit, state.metrics.reducedDetail ? 140 : 266);
      assert.ok(state.metrics.animatedCells <= state.metrics.animationCellLimit, 'Only the bounded local animation set may be active');
      assert.ok(Number.isFinite(state.metrics.maxDrawMs) && state.metrics.maxDrawMs >= 0);
      assert.ok(Number.isFinite(state.metrics.maxTilesPerFrame) && state.metrics.maxTilesPerFrame <= 532,
        'Each frame may update only its bounded active set and retiring prior cells');
      assert.ok(state.metrics.maxCandidateCells <= 489, 'Candidate work must remain bounded independently of total grid size');
    };
    const period = async (bytes, expectedX, expectedY, alpha = false) => {
      const raw = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const { width, height, channels } = raw.info;
      const measure = (vertical, expected) => {
        const values = [];
        const extent = vertical ? height : width;
        for (let shift = Math.max(3, Math.floor(expected * 0.65)); shift <= Math.min(extent - 1, Math.ceil(expected * 1.35)); shift++) {
          let sum = 0, count = 0;
          for (let top = 0; top < height - (vertical ? shift : 0); top += 3) {
            for (let left = 0; left < width - (vertical ? 0 : shift); left += 3) {
              const first = (top * width + left) * channels;
              const second = ((top + (vertical ? shift : 0)) * width + left + (vertical ? 0 : shift)) * channels;
              sum += Math.abs(raw.data[first + (alpha ? 3 : 0)] - raw.data[second + (alpha ? 3 : 0)]);
              count++;
            }
          }
          values.push({ shift, meanAbsoluteDelta: sum / count });
        }
        values.sort((left, right) => left.meanAbsoluteDelta - right.meanAbsoluteDelta);
        assert.ok(values.length && Math.abs(values[0].shift - expected) <= 2,
          `Actual ${vertical ? 'vertical' : 'horizontal'} pixels must repeat at the reference pitch: ${q(values.slice(0, 3))}`);
        return { expected, best: values[0], alternatives: values.slice(1, 4) };
      };
      let minimum = 255, maximum = 0;
      for (let offset = alpha ? 3 : 0; offset < raw.data.length; offset += channels) {
        minimum = Math.min(minimum, raw.data[offset]);maximum = Math.max(maximum, raw.data[offset]);
      }
      assert.ok(maximum - minimum >= 6, 'The measured image must contain visible painted cube edges');
      return { width, height, minimum, maximum, horizontal: measure(false, expectedX), vertical: measure(true, expectedY) };
    };
    const paintedBounds = async state => {
      const raw = await sharp(Buffer.from(state.png.split(',')[1], 'base64')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const scaleX = state.metrics.rasterScale, scaleY = state.metrics.rasterScaleY;
      const bounds = [];
      for (let row = 0; row < state.metrics.rows - 1; row++) for (let column = 0; column < state.metrics.columns - 1; column++) {
        const left = Math.round(column * 62 * scaleX), top = Math.round(row * 62 * scaleY);
        const right = Math.round((column + 1) * 62 * scaleX), bottom = Math.round((row + 1) * 62 * scaleY);
        let x1 = right, y1 = bottom, x2 = -1, y2 = -1;
        for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
          if (raw.data[(y * raw.info.width + x) * raw.info.channels + 3] < 32) continue;
          x1 = Math.min(x1, x);y1 = Math.min(y1, y);x2 = Math.max(x2, x);y2 = Math.max(y2, y);
        }
        if (x2 < x1 || y2 < y1) continue;
        bounds.push({ column, row, left: x1, top: y1, width: x2 - x1 + 1, height: y2 - y1 + 1,
          cssWidth: (x2 - x1 + 1) / scaleX, cssHeight: (y2 - y1 + 1) / scaleY });
      }
      const settled = bounds.filter(value => value.cssWidth >= 28 && value.cssWidth <= 43 && value.cssHeight >= 28 && value.cssHeight <= 43);
      assert.ok(settled.length >= 4, 'The fixed grid must paint multiple complete cubes with clear gaps');
      return { completeCells: bounds.length, settledCells: settled.length, samples: settled.slice(0, 12),
        cssWidth: { minimum: Math.min(...bounds.map(value => value.cssWidth)), maximum: Math.max(...bounds.map(value => value.cssWidth)) },
        cssHeight: { minimum: Math.min(...bounds.map(value => value.cssHeight)), maximum: Math.max(...bounds.map(value => value.cssHeight)) } };
    };
    const sample = async (name, expectedRate, nativePixels = false) => {
      setStage(`cubes-geometry/${name}`);
      await verifyMain();await verifyRenderer();
      await waitFor(renderer, `document.querySelector(${q(cubeCanvas)})?.__mingshenCubesMetrics?.().targetRate===${expectedRate}`);
      await waitAnimationFrames(renderer, 'Cubes budget-change paint settle');
      const before = await read(false);
      validate(before, expectedRate);
      await sleep(900);
      const after = await read(true);
      validate(after, expectedRate);
      assert.deepEqual(geometry(after), geometry(before), 'Geometry must remain stable during the observation');
      const elapsedMs = after.at - before.at, paints = after.metrics.paintedFrames - before.metrics.paintedFrames;
      const observation = { name, environment: await power(), before, after: { ...after, png: undefined }, elapsedMs,
        paints, observedFramesPerSecond: paints / elapsedMs * 1000, paintedBounds: await paintedBounds(after),
        canvasPeriod: await period(Buffer.from(after.png.split(',')[1], 'base64'), 62 * after.metrics.rasterScale, 62 * after.metrics.rasterScaleY, true) };
      observations.push(observation);
      assert.ok(paints > 0, 'An allowed Cubes field must keep drawing during the actual observation');
      assert.ok(paints <= Math.ceil(elapsedMs * expectedRate / 1000) + 2, 'The actual paint count must respect its declared target budget');
      if (nativePixels) {
        const bytes = await capture(`cubes-geometry-${name}-native`, { nativePixels: true });
        const image = await sharp(bytes).metadata(), scale = after.devicePixelRatio;
        assert.equal(image.width, Math.round(after.viewport.width * scale));
        assert.equal(image.height, Math.round(after.viewport.height * scale));
        const crop = { left: Math.ceil(after.rect.left * scale), top: Math.ceil(after.rect.top * scale),
          width: Math.floor(Math.min(after.rect.width, 62 * 7) * scale), height: Math.floor(62 * 2 * scale) };
        assert.ok(crop.left >= 0 && crop.top >= 0 && crop.left + crop.width <= image.width && crop.top + crop.height <= image.height);
        observation.nativeComposite = { dimensions: { width: image.width, height: image.height }, scale, crop,
          period: await period(await sharp(bytes).extract(crop).toBuffer(), 62 * scale, 62 * scale) };
      } else await capture(`cubes-geometry-${name}`);
      return observation;
    };
    const emitPower = async (events, expectedRate) => {
      await verifyMain();
      await main.evaluate(`(()=>{if(process.pid!==${pid}||!globalThis.__materialPowerFixture)throw new Error('Owned power fixture is unavailable');
        for(const [type,argument] of ${q(events)})globalThis.__materialPowerFixture.emit(type,argument);return true})()`);
      await waitFor(renderer, `document.querySelector(${q(cubeCanvas)})?.__mingshenCubesMetrics?.().targetRate===${expectedRate}`);
    };
    await chat();await style('simple', '.workspace-home');await theme('night');await resizeViewport(1440, 900);
    await visible(cubeRoot);
    await renderer.evaluate(`(()=>{const canvas=document.querySelector(${q(cubeCanvas)}),root=document.querySelector(${q(cubeRoot)});window.__upgradeGeometryOwner={canvas,root};return true})()`);
    receipt.actualPowerAtGeometryStart = await power();
    const natural = await read(false);
    receipt.naturalGeometry = natural;
    validate(natural, natural.metrics.targetRate);
    try {
      await allowSyntheticActionPower();await setMedia([]);
      const full = await sample('wide-ac', 60, true);
      await emitPower([['on-battery']], 30);
      const battery = await sample('wide-battery', 30);
      assert.deepEqual(geometry(battery.after), geometry(full.after), 'Battery mode must preserve every cube and gap');
      await emitPower([['on-ac'], ['speed-limit-change', { limit: 50 }]], 30);
      const constrained = await sample('wide-constrained', 30);
      assert.deepEqual(geometry(constrained.after), geometry(full.after), 'Host constraints must reduce work without enlarging cubes');
      await emitPower([['speed-limit-change', { limit: 100 }], ['thermal-state-change', { state: 'nominal' }]], 60);
      await setMedia([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
      const reduced = await sample('wide-reduced-motion', 30);
      assert.deepEqual(geometry(reduced.after), geometry(full.after), 'Reduced motion must preserve actual cube dimensions');
      await setMedia([]);
      const restored = await sample('wide-ac-restored', 60, true);
      assert.deepEqual(geometry(restored.after), geometry(full.after), 'The complete power roundtrip must preserve geometry');
      await resizeViewport(800, 600);
      const narrow = await sample('narrow-ac', 60, true);
      assert.equal(narrow.after.metrics.pitch, full.after.metrics.pitch);
      await emitPower([['on-battery']], 30);
      const narrowBattery = await sample('narrow-battery', 30);
      assert.deepEqual(geometry(narrowBattery.after), geometry(narrow.after));
      await emitPower([['on-ac']], 60);
      await resizeViewport(1440, 900);
      const final = await sample('wide-final-roundtrip', 60, true);
      assert.deepEqual(geometry(final.after), geometry(full.after), 'Native resize and power roundtrips must restore the exact original grid');
      const pointer = await cubeCheck('controlled', 'simple', 'night', true);
      assert.equal(pointer.status, 'passed');
      receipt.geometryPointerLatencyMs = pointer.pointer.observations.map(value => ({ name: value.name, latestHotspotPaintAfterInputMs: value.latestHotspotPaintAfterInputMs }));
      receipt.boundaries.push('Native compositor pixels and the independent canvas alpha period are measured at real host DPR. Paint rates, durations and trusted pointer latency describe these samples only; no universal FPS or hardware latency claim is made.');
      receipt.finished = true;
      return sessionId;
    } finally { await setMedia([]);await renderer.evaluate('delete window.__upgradeGeometryOwner;true'); }
  }

  async function navCheck(group, styleName) {
    return runCase(group, `gooey-nav-${styleName}`, async () => {
      await chat();
      await style(styleName, '.workspace-home');
      const selector = '[data-testid="agent-mode-switcher"][data-gooey-nav="react-bits"]';
      await visible(selector);
      const modes = [];
      const viewport = await renderer.evaluate('({width:innerWidth,height:innerHeight})');
      await renderer.evaluate(`(()=>{
        const events=[];const listener=event=>{if(!event.target.closest(${q(selector)})||!event.animationName.startsWith('agent-gooey-'))return;
          if(events.length<128)events.push({type:event.type,name:event.animationName,elapsed:event.elapsedTime,at:performance.now()});};
        document.addEventListener('animationstart',listener,true);document.addEventListener('animationend',listener,true);
        window.__upgradeGooeyProbe={clear(){events.length=0},read(){return events.slice()},restore(){document.removeEventListener('animationstart',listener,true);document.removeEventListener('animationend',listener,true);delete window.__upgradeGooeyProbe}};return true;})()`);
      try {
        for (const width of [styleName === 'orbit' ? 1440 : 800]) {
          await resizeViewport(width, 900);
          const icons = await renderer.evaluate(`Array.from(document.querySelectorAll(${q(selector + ' button[data-agent-mode] svg')}), icon => {
            const rect = icon.getBoundingClientRect();
            return { mode: icon.closest('button').dataset.agentMode, width: rect.width, height: rect.height, visible: icon.checkVisibility() };
          })`);
          assert.equal(icons.length, 3);
          for (const icon of icons) assert.ok(icon.visible && icon.width >= 12 && icon.height >= 12, `GooeyNav must show each mode icon: ${q(icon)}`);
          for (const mode of ['work', 'chat', 'code']) {
            const button = `[data-testid="agent-mode-${mode}"]`;
            await settle(selector);
            const prior = mode === 'work' ? { frame: await capture(`upgrade-${group}-gooey-${styleName}-${width}-before`), rect: (await snapshot(selector)).rect } : null;
            await renderer.evaluate('window.__upgradeGooeyProbe.clear();true');
            await click(button);
            await waitFor(renderer, `document.querySelector(${q(button)})?.getAttribute('aria-pressed')==='true'`);
            const live = await renderer.evaluate(`(()=>{const n=document.querySelector(${q(selector)}),e=n.querySelector('[data-gooey-effect]'),b=document.querySelector(${q(button)});
              return{state:e.dataset.gooeyState,filter:getComputedStyle(e.querySelector('.agent-mode-switcher__goo')).filter,particles:e.querySelectorAll('.agent-mode-switcher__particle').length,
                name:b.getAttribute('aria-label'),allowed:document.documentElement.dataset.motion!=='off'&&!matchMedia('(prefers-reduced-motion: reduce)').matches&&!matchMedia('(prefers-reduced-transparency: reduce)').matches&&!matchMedia('(prefers-contrast: more)').matches&&!matchMedia('(forced-colors: active)').matches&&matchMedia('(hover: hover)').matches,
                events:window.__upgradeGooeyProbe.read()};})()`);
            assert.ok(live.name?.length, 'Compact mode buttons must retain accessible names');
            assert.equal(live.particles, 10, 'GooeyNav must retain the actual bounded particle layer');
            if (live.allowed) {
              await waitFor(renderer, 'window.__upgradeGooeyProbe.read().some(event=>event.type==="animationstart"&&event.name==="agent-gooey-particle")');
              if (prior) {
                const transferred = await capture(`upgrade-${group}-gooey-${styleName}-${width}-${mode}-transfer`);
                live.pixels = await pixelDifference(prior.frame, transferred, prior.rect);
                assert.ok(live.pixels.changedPixels > 10 && live.pixels.maxDelta >= 3, 'The actual GooeyNav switch must visibly change its own rendered pixels');
              }
            }
            await waitFor(renderer, `document.querySelector(${q(selector + ' [data-gooey-effect]')})?.dataset.gooeyState==='settled'`);
            await settle(selector);
            const geometry = await renderer.evaluate(`(()=>{const b=document.querySelector(${q(button)}),p=document.querySelector(${q(selector + ' .agent-mode-switcher__effect')});
              const rect=e=>{const r=e.getBoundingClientRect();return{left:r.left,top:r.top,width:r.width,height:r.height}};
              return{button:rect(b),effect:rect(p),active:p.parentElement.dataset.gooeyActive,disabled:b.disabled,filter:getComputedStyle(p.querySelector('.agent-mode-switcher__goo')).filter,
                running:p.getAnimations({subtree:true}).filter(a=>a.playState==='running').length,events:window.__upgradeGooeyProbe.read(),viewport:{width:innerWidth,height:innerHeight}};})()`);
            assert.equal(geometry.active, mode);
            assert.equal(geometry.disabled, false);
            assert.equal(geometry.filter, 'none', 'Settled GooeyNav must release the alpha-merging filter');
            assert.equal(geometry.running, 0, 'No particle or selection animation may loop while idle');
            for (const field of ['left', 'top', 'width', 'height']) assert.ok(Math.abs(geometry.button[field] - geometry.effect[field]) <= 1.1, `GooeyNav ${field} must align with its selected slot: ${q(geometry)}`);
            modes.push({ mode, requestedWidth: width, live, geometry });
            if (mode === 'code') await capture(`upgrade-${group}-gooey-${styleName}-${width}-${mode}-selected`);
          }
        }
        // Changing agents deliberately focuses the composer. Reclicking the
        // selected native button establishes the keyboard starting point.
        await click('[data-testid=agent-mode-code]');
        await waitFor(renderer, 'document.activeElement?.dataset.agentMode==="code"');
        await key('Tab', 'Tab', 9);
        await waitFor(renderer, 'document.activeElement?.dataset.agentMode==="work"');
        await key('Enter', 'Enter', 13);
        await waitFor(renderer, 'document.querySelector("[data-testid=agent-mode-work]")?.getAttribute("aria-pressed")==="true"');
        await click('[data-testid=agent-mode-work]');
        await waitFor(renderer, 'document.activeElement?.dataset.agentMode==="work"');
        await key('Tab', 'Tab', 9);
        await waitFor(renderer, 'document.activeElement?.dataset.agentMode==="chat"');
        await key(' ', 'Space', 32);
        await waitFor(renderer, 'document.querySelector("[data-testid=agent-mode-chat]")?.getAttribute("aria-pressed")==="true"');
        await click('[data-testid=agent-mode-code]');
      } finally {
        await renderer.evaluate('window.__upgradeGooeyProbe?.restore();true');
        await resizeViewport(viewport.width, viewport.height);
      }
      assert.equal(modes.length, 3);
      return { modes, nativeKeyboard: ['Tab', 'Enter', 'Tab', 'Space'], compactNamesPreserved: true };
    });
  }

  async function titleSampleCheck(styleName) {
    return runCase('controlled', `natural-title-${styleName}`, async () => {
      await chat();
      await style(styleName, '.workspace-home');
      await theme('night');
      await reload('.workspace-home');
      await visible(titleSelector);
      const sceneGeometry = styleName === 'orbit' ? await renderer.evaluate(`(()=>{
        const home=document.querySelector('.workspace-home'),scene=home?.querySelector('.orbit-scene'),canvas=scene?.querySelector('canvas');
        const bounds=e=>{if(!e)return null;const r=e.getBoundingClientRect(),s=getComputedStyle(e);return{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height,display:s.display,visibility:s.visibility}};
        const h=bounds(home),s=bounds(scene);return{at:performance.now(),viewport:{width:innerWidth,height:innerHeight,deviceScaleFactor:devicePixelRatio},
          style:document.documentElement.dataset.interfaceStyle,theme:document.documentElement.dataset.theme,
          home:{clientWidth:home?.clientWidth,scrollWidth:home?.scrollWidth,rect:h},
          scene:{mounted:!!scene,rect:s},canvas:{mounted:!!canvas,rect:bounds(canvas),width:canvas?.width,height:canvas?.height,state:canvas?.dataset.orbitSceneState},
          withinHomeRight:s&&h?s.right<=h.right+1:null,boundary:'Read-only geometry at the existing nominal-AC natural Orbit title entry; no scene, power, viewport or motion gate is changed.'}})()`) : null;
      if (sceneGeometry) (receipt.orbitSceneGeometry ??= []).push({ ...sceneGeometry, power: await power() });
      const expected = styleName === 'orbit' ? ['typewriter', 'stroke', 'particle'] : ['tech', 'blur'];
      const observations = [];
      const copies = new Map();
      const diagnostics = { style: styleName, expected, copies: [], observations, complete: false };
      (receipt.titleAttempts ??= []).push(diagnostics);
      let movingForeground;
      let particleForeground;
      const requireParticle = styleName === 'orbit' && process.argv.includes('--require-orbit-particle-title');
      diagnostics.requireNaturalParticle = requireParticle;
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline && (copies.size < 2 || !movingForeground || requireParticle && !particleForeground)) {
        const state = await renderer.evaluate(`(()=>{const e=document.querySelector(${q(titleSelector)}),h=e.closest('h1');return{effect:e.dataset.titleEffect,stage:e.dataset.titleEffectStage,index:Number(e.dataset.titleCopyIndex||0),cycles:Number(e.dataset.titleEffectCycles||0),bag:Number(e.dataset.titleEffectBag||0),position:Number(e.dataset.titleEffectPosition||0),headingIndex:Number(h.dataset.heroCopyIndex||0),count:Number(h.dataset.heroCopyCount),semantic:h.querySelector('.visually-hidden').textContent,title:h.title,size:h.querySelector('.workspace-home__title-size').textContent,phrases:[...h.querySelectorAll('.workspace-home__title-reserve>span')].map(e=>e.textContent)}})()`);
        assert.equal(state.count, 11, 'The natural home must expose the complete eleven-phrase hero');
        assert.equal(state.phrases.length, 11);
        assert.equal(new Set(state.phrases).size, 11);
        assert.equal(state.headingIndex, state.index, 'Accessible and animated title indices must agree');
        for (const value of [state.semantic, state.title, state.size]) assert.equal(value, state.phrases[state.index], 'The current complete title remains the semantic authority');
        if (state.stage === 'active' && expected.includes(state.effect)) {
          copies.set(state.index, state);
          diagnostics.copies = [...copies.values()];
          if (!movingForeground || requireParticle && state.effect === 'particle' && !particleForeground) {
            const sample = { complete: false, attempt: observations.length };
            observations.push({ state, sample });
            await titleFrames(styleName, state, sample);
            if (sample.complete) {
              movingForeground ??= sample;
              if (state.effect === 'particle') particleForeground = sample;
            }
          }
        }
        await sleep(100);
      }
      assert.ok(copies.size >= 2, 'Two distinct complete phrases must advance through the natural title lifecycle');
      assert.ok(movingForeground, 'At least one naturally chosen theme-specific effect must alter real title pixels');
      if (requireParticle) assert.ok(particleForeground, 'This opt-in regression sample must exercise the original naturally chosen orbit particle effect');
      const result = { style: styleName, expected, copies: [...copies.values()], observations, boundary: 'Natural two-phrase sample with eleven-phrase DOM coverage; complete effect-bag permutations are covered by explicitly separate component tests, not inferred from this sample.' };
      if (sceneGeometry) result.orbitSceneGeometry = sceneGeometry;
      if (requireParticle) result.naturalParticleRegression = { complete: true, schedule: particleForeground.schedule };
      diagnostics.complete = true;
      receipt.titleSamples.push(result);
      return result;
    });
  }

  async function inspectBackground() {
    await waitFor(renderer, `(()=>{const e=document.querySelector(${q(backgroundRoot)});return !!e&&[...e.querySelectorAll('img')].every(i=>i.complete&&i.naturalWidth>0)})()`, 5_000);
    const state = await visible(backgroundRoot);
    const mode = state.attributes['data-image-studio-background'];
    assert.ok(backgroundModes.includes(mode), `Unknown natural studio background: ${mode}`);
    assert.ok(['running', 'economy', 'paused'].includes(state.attributes['data-background-state']));
    assert.ok(state.images.every(image => image.loaded), 'Every displayed local artwork must decode');
    if (mode === 'drift-wall') {
      assert.equal(state.images.length, 75, 'DriftWall retains all 75 local images');
      assert.equal(state.columns.length, 5, 'DriftWall retains five compositor columns');
    } else if (mode === 'dither') {
      assert.deepEqual(state.canvases.map(canvas => ({ width: canvas.width, height: canvas.height })), [{ width: 160, height: 96 }], 'Dither uses its actual bounded Bayer canvas');
    } else assert.equal(state.artworks.length, 15, 'The selected gallery retains all fifteen scene items');
    return { mode, state };
  }

  async function leaveStudio() {
    await chat();
    await waitFor(renderer, `(()=>{const s=document.querySelector('[data-app-surface="image-studio"]'),b=document.querySelector(${q(backgroundRoot)});return !!s&&s.hidden&&s.inert&&s.getAttribute('aria-hidden')==='true'&&b?.dataset.backgroundState==='paused'})()`, 2_500);
    const before = await snapshot(backgroundRoot);
    await sleep(160);
    const after = await snapshot(backgroundRoot);
    assert.equal(before.visible, false, 'Leaving Studio hides its retained surface');
    assert.equal(after.attributes['data-background-state'], 'paused');
    assert.deepEqual(after.columns, before.columns, 'Hidden Drift columns stop');
    assert.deepEqual(after.artworks, before.artworks, 'Hidden gallery transforms stop');
    assert.equal(after.attributes['data-background-paints'], before.attributes['data-background-paints'], 'Hidden canvas paint counters stop');
    assert.ok(after.animations.every(animation => animation.playState !== 'running'), 'Hidden backgrounds retain no running compositor animations');
    return { before, after };
  }

  async function studioShuffleCheck() {
    return runCase('baseline', 'natural-five-background-shuffle', async () => {
      await chat();
      await style('orbit', '.workspace-home');
      await resizeViewport(1440, 900);
      const entries = [];
      for (let index = 0; index < backgroundModes.length; index++) {
        await studio();
        const { mode, state } = await inspectBackground();
        await capture(`upgrade-baseline-studio-entry-${index}-${mode}`);
        const stable = await renderer.evaluate(`window.__upgradeBackgroundEntry=document.querySelector(${q(backgroundRoot)});true`);
        assert.equal(stable, true);
        try {
          if (await renderer.evaluate('document.querySelector("[data-testid=image-library-toggle]")?.getAttribute("aria-expanded")!=="true"')) await click('[data-testid=image-library-toggle]');
          for (const tab of ['canvases', 'assets']) {
            await click(`[data-testid=image-library-${tab}-tab]`);
            await waitFor(renderer, `document.querySelector('[data-testid=image-library-${tab}-tab]')?.getAttribute('aria-selected')==='true'`, 2_500);
            assert.equal(await renderer.evaluate(`document.querySelector(${q(backgroundRoot)})===window.__upgradeBackgroundEntry&&window.__upgradeBackgroundEntry.dataset.imageStudioBackground===${q(mode)}`), true, 'Library/history navigation must not reselect or remount the current background');
          }
        } finally { await renderer.evaluate('delete window.__upgradeBackgroundEntry;true'); }
        const hidden = await leaveStudio();
        entries.push({ index, mode, state, historySelectionStable: true, hidden });
      }
      assert.deepEqual(entries.map(entry => entry.mode).sort(), [...backgroundModes].sort(), 'Five ordinary entries must naturally exhaust the complete shuffle bag without patched random values');
      await studio();
      const beforeCanvas = await inspectBackground();
      await click('[data-testid=image-canvas-new]');
      await waitFor(renderer, `Boolean(document.querySelector('[data-testid=image-canvas]'))&&!document.querySelector(${q(backgroundRoot)})`, 2_500);
      await capture('upgrade-baseline-studio-real-empty-canvas');
      await click('[data-testid=image-canvas-tab] .image-workspace__tab-close');
      await waitFor(renderer, `Boolean(document.querySelector(${q(backgroundRoot)}))&&!document.querySelector('[data-testid=image-canvas]')`, 2_500);
      const restored = await inspectBackground();
      await leaveStudio();
      return { entries, beforeCanvas, restored, generatedImages: 0, boundary: 'Each natural selection and its native DOM/resources/lifecycle are observed. This actual-host phase does not substitute controlled-power animation for a host-limited background.' };
    });
  }

  async function selectedBackgroundCheck() {
    return runCase('controlled', 'natural-selected-background-motion', async () => {
      await studio();
      const selected = await inspectBackground();
      const sampled = await frames(`upgrade-controlled-selected-${selected.mode}`, backgroundRoot, 4, 160);
      const active = ['running', 'economy'].includes(sampled.state.attributes['data-background-state']);
      const rendererKind = sampled.state.attributes['data-background-renderer'];
      if (active && rendererKind !== 'static-fallback' && rendererKind !== 'static') assert.ok(sampled.changingFrames >= 2, 'The naturally selected active scene must alter real renderer pixels');
      const trail = await renderer.evaluate('Boolean(document.querySelector("[data-inspira-trail=image-motion]"))');
      assert.equal(trail, true, 'The existing foreground image trail remains available');
      const hidden = await leaveStudio();
      return { ...selected, sampled, active, rendererKind, trail, hidden, boundary: 'Motion proof covers only this naturally selected background; five-scene visual selection does not imply all renderers were animated on this host.' };
    });
  }

  if (cubesGeometryOnly) return cubeGeometryChecks();

  // The actual-host phase completes before any synthetic power event is installed.
  for (const palette of ['day', 'night']) await cubeCheck('baseline', 'simple', palette, false);
  for (const styleName of ['simple', 'orbit']) await navCheck('baseline', styleName);
  await runCase('baseline', 'persistent-orbit-background-actual-host', () => runPersistentOrbitBackdrop({
    phase: 'actual-host', renderer, main, pid, verifyMain, capture, pointerClick, waitFor, sleep, key,
    style, theme, chat, openSettings, closeSettings, setStaticBackground, setMedia, pixelDifference,
    receipt: (receipt.orbitBackdrop.actualHost = {}),
  }));
  await studioShuffleCheck();

  await runCase('baseline', 'natural-file-tree-and-folder-glyph', async () => {
    await chat();
    await style('simple', '.workspace-home');
    await theme('day');
    await runWorkbenchFileTreeEffects({ renderer, main, verifyMain, requireBase, pid, temporary, capture, pointerClick, waitFor, sleep, key, setStage, resizeViewport, folderOnly: true, receipt: receipt.fileTree });
    assert.equal(receipt.fileTree.checks.length, 2);
    const button = '.file-tree--structured .tree-row[role="treeitem"][title="aa-branch"][aria-expanded]';
    const glyph = `${button} [data-folder-glyph]`;
    await visible(glyph);
    await key('Home', 'Home', 36);
    await waitFor(renderer, `document.activeElement===document.querySelector(${q(button)})`);
    await key('ArrowLeft', 'ArrowLeft', 37);
    await waitFor(renderer, `document.querySelector(${q(glyph)})?.dataset.folderOpen==='false'`);
    await renderer.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 80, button: 'none' });
    await settle(glyph);
    const readFolder = () => renderer.evaluate(`(()=>{const button=document.querySelector(${q(button)}),glyph=button.querySelector('[data-folder-glyph]');
      return{expanded:button.getAttribute('aria-expanded'),open:glyph.dataset.folderOpen,hidden:glyph.getAttribute('aria-hidden'),tabIndex:glyph.getAttribute('tabindex'),role:glyph.getAttribute('role'),
        hover:button.matches(':hover'),focused:document.activeElement===button,children:[...button.closest('[role=tree]').querySelectorAll('[role=treeitem][aria-level="2"]')].map(row=>row.title),
        front:getComputedStyle(glyph.querySelector('.folder-glyph__front--left')).transform,paper:getComputedStyle(glyph.querySelector('.folder-glyph__paper--1')).transform}})()`);
    const before = await readFolder();
    assert.equal(before.hidden, 'true');
    assert.equal(before.tabIndex, null);
    assert.equal(before.role, null);
    await move(button, 0.5);
    await settle(glyph);
    const hover = await readFolder();
    assert.equal(hover.hover, true);
    const media = await renderer.evaluate('({reduced:matchMedia("(prefers-reduced-motion: reduce)").matches,hover:matchMedia("(hover: hover)").matches,motion:document.documentElement.dataset.motion})');
    if (!media.reduced && media.hover && media.motion !== 'off')
      assert.ok(hover.front !== before.front || hover.paper !== before.paper, 'Actual folder hover must alter its decorative front or paper transform');
    await capture('upgrade-baseline-folder-hover');
    await click(button);
    await waitFor(renderer, `(()=>{const b=document.querySelector(${q(button)}),g=b?.querySelector('[data-folder-glyph]');return !!g&&b.getAttribute('aria-expanded')===g.dataset.folderOpen&&g.dataset.folderOpen!==${q(before.open)}})()`);
    await key('ArrowLeft', 'ArrowLeft', 37);
    await waitFor(renderer, `(()=>{const b=document.querySelector(${q(button)});return b?.getAttribute('aria-expanded')==='false'&&b.querySelector('[data-folder-glyph]')?.dataset.folderOpen==='false'})()`);
    const closed = await readFolder();
    assert.equal(closed.focused, true, 'The natural folder treeitem must retain keyboard ownership');
    await key('ArrowRight', 'ArrowRight', 39);
    await waitFor(renderer, `(()=>{const b=document.querySelector(${q(button)});return b?.getAttribute('aria-expanded')==='true'&&b.querySelector('[data-folder-glyph]')?.dataset.folderOpen==='true'&&[...document.querySelectorAll('.file-tree [role=treeitem][aria-level="2"]')].some(row=>row.title.endsWith('child.ts'))})()`);
    const opened = await readFolder();
    await key('ArrowRight', 'ArrowRight', 39);
    await waitFor(renderer, 'document.activeElement?.getAttribute("aria-level")=="2"');
    const childFocus = await renderer.evaluate('({role:document.activeElement.getAttribute("role"),title:document.activeElement.title})');
    assert.ok(childFocus.title.endsWith('child.ts'));
    await capture('upgrade-baseline-folder-toggled');
    return { before, hover, media, closed, opened, childFocus, fileTreeChecks: receipt.fileTree.checks.length };
  });

  receipt.actualPowerAfterBaseline = await power();
  await allowSyntheticActionPower();
  receipt.controlledPower = await power();
  await setStaticBackground(false);
  await setMedia([]);
  await runCase('controlled', 'persistent-orbit-background-power-and-opt-outs', () => runPersistentOrbitBackdrop({
    phase: 'controlled', renderer, main, pid, verifyMain, capture, pointerClick, waitFor, sleep, key,
    style, theme, chat, openSettings, closeSettings, setStaticBackground, setMedia, pixelDifference,
    receipt: (receipt.orbitBackdrop.controlled = {}),
  }));
  for (const styleName of ['simple', 'orbit']) await titleSampleCheck(styleName);
  await cubeCheck('controlled', 'simple', 'night', true);
  await selectedBackgroundCheck();

  await runCase('controlled', 'reduced-motion', async () => {
    const diagnostics = receipt.reducedMotionAttempt = {};
    await chat();
    await style('simple', '.workspace-home');
    await theme('night');
    const originalMotion = await renderer.evaluate('window.mingshen.getUiPreferences().then(value=>value.motion)');
    const setMotion = async value => {
      await openSettings('appearance');
      const selector = `[...document.querySelectorAll('.settings-row')].find(row=>row.querySelector('span')?.textContent.trim()==='\u52a8\u6001\u6548\u679c')?.querySelector('select')`;
      const index = await renderer.evaluate(`(()=>{const select=${selector};if(!select)throw new Error('Motion preference is unavailable');return [...select.options].findIndex(option=>option.value===${q(value)})})()`);
      assert.ok(index >= 0, 'The original visible motion option must remain available');
      await pointerClick(renderer, selector);
      await key('Home', 'Home', 36);
      for (let offset = 0; offset < index; offset++) await key('ArrowDown', 'ArrowDown', 40);
      await key('Enter', 'Enter', 13);
      await waitFor(renderer, `document.documentElement.dataset.motion===${q(value)}`);
      await closeSettings();
    };
    await setMedia([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    try {
      await waitFor(renderer, `document.querySelector(${q(cubeRoot)})?.dataset.flowState==='economy'`);
      const cubes = await cubeCheck('controlled', 'simple', 'night', true, true);
      const economyMetrics = await renderer.evaluate(`document.querySelector(${q(cubeCanvas)}).__mingshenCubesMetrics()`);
      assert.equal(economyMetrics.targetRate, 30, 'System reduced motion keeps the native Cubes economy frame budget');
      assert.equal(economyMetrics.reducedDetail, true, 'System reduced motion uses a smaller animation budget');
      assert.equal(economyMetrics.pitch, 62, 'System reduced motion preserves the reference Cubes geometry');
      assert.equal(cubes.sampled.state.visible, true, 'The economy Cubes field remains visible');
      assert.equal(cubes.pointer.causal, true, 'Economy Cubes retain both trusted pointer positions and their own-pixel checks');
      Object.assign(diagnostics, { cubes, economyMetrics });
      await capture('upgrade-reduced-cubes-economy');
      const title = await snapshot(titleSelector);
      assert.equal(title.attributes['data-title-effect'], 'static');
      await sleep(350);
      const titleAfter = await snapshot(titleSelector);
      Object.assign(diagnostics, { title, titleAfter });
      assert.equal(titleAfter.attributes['data-title-copy-index'], title.attributes['data-title-copy-index'], 'Reduced-motion titles must not advance the current sentence');
      const nav = '[data-testid=agent-mode-switcher] [data-gooey-effect]';
      await click('[data-testid=agent-mode-work]');
      const navigation = await snapshot(nav);
      diagnostics.navigation = navigation;
      assert.equal(navigation.attributes['data-gooey-state'], 'settled');
      assert.ok(navigation.animations.every(animation => animation.playState !== 'running'), 'Reduced motion settles the native Gooey control without looping');
      await click('[data-testid=agent-mode-code]');
      const backgrounds = [];
      diagnostics.backgrounds = backgrounds;
      const pausedModes = new Set();
      for (let index = 0; index < 10 && pausedModes.size < backgroundModes.length; index++) {
        await studio();
        await waitFor(renderer, `document.querySelector(${q(backgroundRoot)})?.dataset.backgroundState==='paused'`, 2_500);
        const selected = await inspectBackground();
        const sampled = await frames(`upgrade-reduced-background-${index}-${selected.mode}`, backgroundRoot, 3, 120);
        assert.equal(sampled.state.attributes['data-background-state'], 'paused');
        assert.equal(sampled.changingFrames, 0, 'Reduced motion leaves the selected studio scene static');
        for (const columns of sampled.columnTransforms) assert.deepEqual(columns, sampled.columnTransforms[0], 'Reduced motion stops real wall transforms');
        for (const { state } of sampled.states) assert.deepEqual(state.artworks, sampled.state.artworks, 'Reduced motion stops real gallery transforms');
        backgrounds.push({ mode: selected.mode, sampled, hidden: await leaveStudio() });
        pausedModes.add(selected.mode);
      }
      assert.deepEqual([...pausedModes].sort(), [...backgroundModes].sort(), 'System reduce must settle every independent studio background including 3D');
      await chat();
      await setMedia([]);
      await renderer.evaluate(`(()=>{const layer=document.querySelector(${q(cubeRoot)}),canvas=document.querySelector(${q(cubeCanvas)});if(!layer||!canvas||!canvas.__mingshenCubesMetrics)throw new Error('The owned native Cubes canvas must exist before explicit off');window.__upgradeOffCube={layer,canvas,metrics:canvas.__mingshenCubesMetrics};return true})()`);
      await setMotion('off');
      await waitFor(renderer, `!document.querySelector(${q(cubeRoot)})&&window.__upgradeOffCube.metrics().disposed&&window.__upgradeOffCube.metrics().targetRate===0`);
      const offState = await renderer.evaluate(`(()=>{const owner=window.__upgradeOffCube,home=document.querySelector('.workspace-home'),title=home?.querySelector('h1'),composer=home?.closest('.chat-view')?.querySelector('.composer textarea');return{mounted:!!document.querySelector(${q(cubeRoot)}),connected:owner.canvas.isConnected,state:owner.layer.dataset.flowState,metrics:owner.metrics(),foreground:{title:title?.title,semantic:title?.querySelector('.visually-hidden')?.textContent,composerVisible:!!composer?.getClientRects().length}}})()`);
      diagnostics.offState = offState;
      assert.equal(offState.mounted, false, 'Explicit off unmounts the independent decorative Cubes component');
      assert.equal(offState.connected, false);
      assert.equal(offState.state, 'paused');
      assert.ok(offState.foreground.composerVisible && offState.foreground.title?.trim(), 'Explicit off preserves the actual readable title and composer');
      assert.equal(offState.foreground.title, offState.foreground.semantic);
      const readPausedCanvas = () => renderer.evaluate(`(()=>{const canvas=window.__upgradeOffCube.canvas;return{width:canvas.width,height:canvas.height,png:canvas.toDataURL('image/png'),metrics:window.__upgradeOffCube.metrics()}})()`);
      const beforeCanvas = await readPausedCanvas();
      await sleep(500);
      await waitAnimationFrames(renderer, 'explicit motion-off foreground settle');
      const afterCanvas = await readPausedCanvas();
      assert.equal(afterCanvas.width, beforeCanvas.width);
      assert.equal(afterCanvas.height, beforeCanvas.height);
      const cubePixels = await pixelDifference(Buffer.from(beforeCanvas.png.split(',')[1], 'base64'), Buffer.from(afterCanvas.png.split(',')[1], 'base64'), { left: 0, top: 0, width: afterCanvas.width, height: afterCanvas.height });
      assert.equal(cubePixels.changedPixels, 0, 'The visible explicit motion-off control must stop the real Cubes canvas');
      assert.equal(afterCanvas.metrics.paintedFrames, beforeCanvas.metrics.paintedFrames, 'The disposed native canvas must perform no additional paints');
      const explicitOff = { state: offState, sampleDurationMs: 500, canvas: { width: afterCanvas.width, height: afterCanvas.height }, pixels: cubePixels, beforeMetrics: beforeCanvas.metrics, afterMetrics: afterCanvas.metrics };
      diagnostics.explicitOff = explicitOff;
      await capture('upgrade-explicit-motion-off-cubes');
      return { cubes, economyMetrics, title, titleAfter, navigation, backgrounds, explicitOff, boundary: 'System reduced motion keeps economy Cubes pointer interaction; explicit motion off separately unmounts and disposes its native canvas. Title and all five independent Studio backgrounds remain static under system reduce.' };
    } finally {
      await renderer.evaluate('delete window.__upgradeOffCube;true');
      await setMedia([]);
      if (await renderer.evaluate('Boolean(document.querySelector(".settings-workspace"))')) await closeSettings();
      if (await renderer.evaluate('window.mingshen.getUiPreferences().then(value=>value.motion)') !== originalMotion) await setMotion(originalMotion);
      await chat();
    }
  });

  await runCase('controlled', 'renderer-only-recording', async () => {
    await chat();
    for (const styleName of ['simple', 'orbit']) {
      await style(styleName, '.workspace-home');
      await theme('night');
      await beginRecording(`visual-upgrade-${styleName}-effects`);
      try {
        if (styleName === 'simple') {
          await move(cubeRoot, 0.25, 0.4);
          await sleep(400);
          await move(cubeRoot, 0.7, 0.6);
        } else await move('.workspace-home__starters button', 0.25);
        await sleep(250);
        await capture(`upgrade-final-${styleName}-night`);
        await studio();
        await sleep(1_000);
        await chat();
      } finally { await endRecording(); }
    }
    return { rendererOnly: true, themeRecordings: ['simple', 'orbit'], boundary: 'Theme application reloads occur only between separate nonce-bound recordings.' };
  });
  await setMedia([]);
  await chat();
  receipt.finished = true;
  return sessionId;
}
