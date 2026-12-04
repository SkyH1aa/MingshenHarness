import assert from "node:assert/strict";
import { waitAnimationFrames } from "./desktop-smoke-fixture.mjs";

const q = JSON.stringify;

export async function runWorkbenchMaterialSurfaces({
  resizeViewport,
  renderer, capture, style, theme, openSettings, closeSettings, pointerClick,
  waitFor, sleep, key, move, material, pixelDifference, setStage, receipt, templateControlsOnly = false,
}) {
  const surfaces = [];
  const pointerChecks = [];
  const inertChecks = [];
  const captures = [];
  const failures = [];
  const liveComparatorFailures = [];
  Object.assign(receipt, { surfaces, pointerChecks, inertChecks, captures, failures, liveComparatorFailures, boundaries: [
    "All scenes are reached by normal pointer or keyboard controls in the owned isolated renderer; no replacement DOM or preview-only route is injected.",
    "Template mode changes only local synthetic drafts. No chat, image generation, terminal, cloud request, file export, or user profile is used.",
    "Task and review chrome use this naturally created empty session; live plan, approval, populated Diff, and real provider behavior need their separate workflow checks.",
    "Solid reading-surface contrast uses actual computed colors up to the nearest opaque ancestor and refuses textured or blurred layers within that stack. It is not a contrast certification for every pixel of a textured material.",
    "Transparent Simple header controls retain the original live A/A-held/B/B-held pixel comparison. A separately labelled same-canvas-frame comparison freezes only that decorative canvas instance's clearRect/drawImage calls, leaves all target input/material state live, and applies the unchanged pixel threshold to the button itself. Live comparator failures are retained, not rewritten as live passes.",
    "The portal topbar shares a native draggable caption. Its arbitrary geometric center is retained as an observation, while every visible enabled button/select must independently be unobscured and no-drag. Noninteractive drag-region samples are checked separately against the caption hierarchy and computed app-region; this is not a native window-move certification.",
  ] });
  const readExpression = (selector) => `document.querySelector(${q(selector)})`;
  const click = (selector) => pointerClick(renderer, readExpression(selector));
  const wait = (selector) => waitFor(renderer, `Boolean(${readExpression(selector)}?.getClientRects().length)`);
  const screenshot = async (name) => {
    captures.push(`${name}.png`);
    return capture(name);
  };

  async function viewport(width, height) {
    await resizeViewport(width, height);
    await sleep(350);
  }

  const headerCanvas = '.creative-workstation__header > .workbench-field[data-backdrop="cubes"] > canvas.workbench-field__cubes';
  async function canvasState(selector) {
    return renderer.evaluate(`(async()=>{const canvas=document.querySelector(${q(headerCanvas)}),target=${readExpression(selector)};
      if(!canvas)return{present:false};const context=canvas.getContext('2d'),box=canvas.getBoundingClientRect();
      const bytes=context.getImageData(0,0,canvas.width,canvas.height).data;
      const digest=await crypto.subtle.digest('SHA-256',bytes);
      return{present:true,targetWithinHeader:canvas.closest('.creative-workstation__header').contains(target),
        width:canvas.width,height:canvas.height,rect:{left:box.left,top:box.top,width:box.width,height:box.height},
        sha256:[...new Uint8Array(digest)].map(value=>value.toString(16).padStart(2,'0')).join(''),
        flowState:canvas.parentElement.dataset.flowState,powerSource:canvas.parentElement.dataset.flowPowerSource};})()`);
  }

  async function verifyFrozenHeaderPointer(name, styleName, themeName, selector, frozen) {
    const probeKey = `__materialCanvasFrame_${Date.now()}`;
    frozen.scope = 'Only the existing Simple header decorative canvas 2D draw calls; target input, DOM, CSS, and material handlers remain live.';
    const beforeNavigation = await renderer.evaluate(`(()=>{const owner=document.querySelector('.creative-workstation');
      return{library:owner.dataset.libraryOpen,preview:owner.dataset.previewOpen}})()`);
    await renderer.evaluate(`(()=>{const canvas=document.querySelector(${q(headerCanvas)}),context=canvas.getContext('2d');
      const descriptors={},calls={clearRect:0,drawImage:0};for(const name of Object.keys(calls)){
        descriptors[name]=Object.getOwnPropertyDescriptor(context,name);
        Object.defineProperty(context,name,{configurable:true,writable:true,value(){calls[name]++}});}
      window[${q(probeKey)}]={canvas,context,descriptors,calls};return true})()`);
    try {
      frozen.before = await canvasState(selector);
      const pointA = await move(selector, 0.22);
      const firstState = await material(selector);
      const first = await screenshot(`${styleName}-${themeName}-workbench-${name}-same-background-left`);
      await sleep(180);
      const heldA = await screenshot(`${styleName}-${themeName}-workbench-${name}-same-background-left-held`);
      const pointB = await move(selector, 0.78);
      const secondState = await material(selector);
      const second = await screenshot(`${styleName}-${themeName}-workbench-${name}-same-background-right`);
      await sleep(180);
      const heldB = await screenshot(`${styleName}-${themeName}-workbench-${name}-same-background-right-held`);
      Object.assign(frozen, { pointA, pointB, firstState, secondState,
        pixels: await pixelDifference(first, second, pointA.rect),
        leftTimeControl: await pixelDifference(first, heldA, pointA.rect),
        rightTimeControl: await pixelDifference(second, heldB, pointB.rect),
        after: await canvasState(selector),
        suppressedCalls: await renderer.evaluate(`({...window[${q(probeKey)}].calls})`) });
      assert.deepEqual(frozen.before, frozen.after, 'The non-target header canvas must retain exactly the same bitmap, dimensions and runtime state');
      assert.ok(frozen.suppressedCalls.clearRect > 0 && frozen.suppressedCalls.drawImage > 0, 'The same-frame control must observe real decorative drawing attempts');
      assert.deepEqual(pointA.rect, pointB.rect, 'The same-background pointer comparison must retain the target dimensions');
      for (const state of [firstState, secondState]) {
        assert.equal(state.lit, false);
        assert.equal(state.x, '');
        assert.equal(state.y, '');
        assert.equal(state.backdropFilter, 'none');
        assert.deepEqual(state.activeTargets, []);
      }
      assert.ok(frozen.pixels.changedRatio < 0.005, `${name}: Simple button itself changes with pointer position over the same background: ${q(frozen.pixels)}`);
      frozen.targetGatePassed = true;
      return frozen;
    } finally {
      frozen.restored = await renderer.evaluate(`(()=>{const probe=window[${q(probeKey)}];if(!probe)return false;
        for(const[name,descriptor]of Object.entries(probe.descriptors)){if(descriptor)Object.defineProperty(probe.context,name,descriptor);else delete probe.context[name];}
        probe.restored=true;return true})()`);
      await pointerClick(renderer, 'document.querySelector(\'.surface-navigation button[data-surface-action="conversation"]\')');
      await waitFor(renderer, `!window[${q(probeKey)}].canvas.isConnected`);
      await click('.surface-navigation button[data-surface-action="workstation"]');
      await wait('.creative-editor h1');
      for (const [attribute, selector] of [['library', '[data-testid="creative-library-toggle"]'], ['preview', '[data-testid="creative-preview-toggle"]']]) {
        if (await renderer.evaluate(`document.querySelector('.creative-workstation').dataset[${q(`${attribute}Open`)}]!==${q(beforeNavigation[attribute])}`)) await click(selector);
      }
      await renderer.evaluate(`(()=>{delete window[${q(probeKey)}];return true})()`);
    }
  }

  async function inspect(name, styleName, themeName, selectors, reading = []) {
    setStage(`${styleName}/${themeName}: ${name} geometry and material`);
    await waitAnimationFrames(renderer, `${name} material-surface readiness`);
    const settledAnimations = await renderer.evaluate(`(async()=>{
      const animations=new Set();for(const selector of ${q(selectors)}){
        for(let element=document.querySelector(selector);element;element=element.parentElement)
          for(const animation of element.getAnimations())animations.add(animation);
      }
      const finite=[...animations].filter(animation=>animation.playState==='running'
        &&Number.isFinite(animation.effect?.getComputedTiming().endTime));
      const records=finite.map(animation=>({name:animation.animationName||animation.transitionProperty,
        target:animation.effect.target.className,duration:animation.effect.getComputedTiming().duration}));
      let timer;try{await Promise.race([Promise.all(finite.map(animation=>animation.finished.catch(()=>{}))),
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Finite material transitions did not settle: '+JSON.stringify(records))),5000)})]);}
      finally{clearTimeout(timer)}return records;
    })()`);
    const snapshot = await renderer.evaluate(`(()=>{
      const rgba=value=>{const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
        const context=canvas.getContext('2d',{willReadFrequently:true});context.fillStyle=value;context.fillRect(0,0,1,1);
        return [...context.getImageData(0,0,1,1).data].map((value,index)=>index===3?value/255:value)};
      const composite=(front,back)=>{const a=front[3]+back[3]*(1-front[3]);return a?
        [...front.slice(0,3).map((value,index)=>(value*front[3]+back[index]*back[3]*(1-front[3]))/a),a]:[0,0,0,0]};
      const luminance=rgb=>rgb.slice(0,3).map(value=>value/255).map(value=>value<=.04045?value/12.92:((value+.055)/1.055)**2.4)
        .reduce((sum,value,index)=>sum+value*[.2126,.7152,.0722][index],0);
      const result=${q(selectors)}.map(selector=>{
        const element=document.querySelector(selector);if(!element)return{selector,missing:true};
        const rect=element.getBoundingClientRect(),computed=getComputedStyle(element),before=getComputedStyle(element,'::before');
        const x=rect.left+rect.width/2,y=rect.top+rect.height/2,hit=document.elementFromPoint(x,y);
        const regions=node=>{const result=[];for(let item=node;item;item=item.parentElement){
          result.push({tag:item.tagName,className:item.className,region:getComputedStyle(item).getPropertyValue('-webkit-app-region')});
          if(item.matches('.desktop-caption'))break;}return result};
        const describe=node=>node&&{tag:node.tagName,className:typeof node.className==='string'?node.className:node.className?.baseVal,
          aria:node.getAttribute('aria-label'),title:node.getAttribute('title')};
        let topbarInteractions;
        if(element.matches('.app-topbar')){
          const caption=element.closest('.desktop-caption');
          const controls=[...element.querySelectorAll('button:not(:disabled),select:not(:disabled)')].flatMap(control=>{
            const box=control.getBoundingClientRect(),style=getComputedStyle(control);
            if(!control.getClientRects().length||box.width<=0||box.height<=0||style.visibility!=='visible')return[];
            const hit=document.elementFromPoint(box.left+box.width/2,box.top+box.height/2);
            return[{target:describe(control),rect:{left:box.left,top:box.top,width:box.width,height:box.height},
              hit:describe(hit),reachable:!!hit&&(control===hit||control.contains(hit)),regions:regions(control)}];
          });
          const dragSamples=[];for(const fraction of [.25,.5,.75])for(let x=rect.left+12;x<rect.right-12;x+=48){
            const y=rect.top+rect.height*fraction,hit=document.elementFromPoint(x,y);if(!hit)continue;
            const trail=regions(hit);
            if(hit.closest('button,select,input,a,summary,[role=button],[role=tab]')||trail.some(item=>item.region==='no-drag'))continue;
            dragSamples.push({x,y,hit:describe(hit),sameCaption:!!caption&&(caption===hit||caption.contains(hit)),
              effectiveDrag:trail.some(item=>item.region==='drag'),regions:trail});
          }
          topbarInteractions={controls,dragSamples};
        }
        const ancestors=[];let opaqueAncestor=false;
        for(let ancestor=element;ancestor;ancestor=ancestor.parentElement){
          const style=getComputedStyle(ancestor),color=rgba(style.backgroundColor);
          ancestors.push({tag:ancestor.tagName,className:ancestor.className,color,
            backgroundImage:style.backgroundImage,backdropFilter:style.backdropFilter});
          if(color[3]>=.999){opaqueAncestor=true;break;}
        }
        let background=[255,255,255,1];for(const ancestor of [...ancestors].reverse())background=composite(ancestor.color,background);
        const foreground=composite(rgba(computed.color),background),a=luminance(foreground),b=luminance(background);
        return{selector,text:element.textContent.trim().slice(0,280),left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,
          width:rect.width,height:rect.height,reachable:!!hit&&(element===hit||element.contains(hit)),centerHit:describe(hit),topbarInteractions,
          overflowDiagnostics:element.scrollWidth>element.clientWidth+1?[element,...element.querySelectorAll('*')].map(child=>{
            const box=child.getBoundingClientRect(),style=getComputedStyle(child),pseudo=name=>{const value=getComputedStyle(child,name);return{content:value.content,display:value.display,position:value.position,width:value.width,height:value.height,left:value.left,right:value.right,inset:value.inset,transform:value.transform}};
            return{tag:child.tagName,className:child.className,left:box.left,right:box.right,top:box.top,bottom:box.bottom,width:box.width,height:box.height,clientWidth:child.clientWidth,scrollWidth:child.scrollWidth,
              position:style.position,display:style.display,minWidth:style.minWidth,maxWidth:style.maxWidth,overflowX:style.overflowX,transform:style.transform,before:pseudo('::before'),after:pseudo('::after')};
          }):[],
          textFits:element.scrollWidth<=element.clientWidth+1,color:computed.color,backgroundColor:computed.backgroundColor,
          backgroundImage:computed.backgroundImage,backdropFilter:computed.backdropFilter,boxShadow:computed.boxShadow,
          borderColor:computed.borderColor,borderRadius:computed.borderRadius,opacity:computed.opacity,
          before:{display:before.display,opacity:before.opacity},effectiveBackground:background,foreground,
          readingStack:{opaqueAncestor,layers:ancestors},
          contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
      });
      return{name:${q(name)},settledAnimations:${q(settledAnimations)},style:document.documentElement.dataset.interfaceStyle,theme:document.documentElement.dataset.theme,
        transitionMarker:document.documentElement.dataset.v9Transition||null,
        runningAnimations:document.getAnimations().filter(animation=>animation.playState==='running').map(animation=>({
          name:animation.animationName||animation.transitionProperty,pseudoElement:animation.effect?.pseudoElement||null,target:animation.effect?.target?.className})),
        viewport:{width:innerWidth,height:innerHeight},overflow:document.documentElement.scrollWidth>innerWidth+1,surfaces:result};
    })()`);
    surfaces.push(snapshot);
    const observeSurface = (selector, run) => {
      try { run(); }
      catch (error) {
        const failure = { kind: 'surface', name, style: styleName, theme: themeName, selector, error: String(error.stack || error) };
        failures.push(failure);
        console.error(`Independent workbench surface failure: ${q(failure)}`);
      }
    };
    observeSurface(null, () => {
      assert.equal(snapshot.style, styleName);
      assert.equal(snapshot.theme, themeName);
      assert.equal(snapshot.overflow, false, `${name}: the workbench overflows horizontally`);
    });
    for (const surface of snapshot.surfaces) {
      observeSurface(surface.selector, () => {
      assert.equal(surface.missing, undefined, `${name}: missing ${surface.selector}`);
      assert.ok(surface.width > 0 && surface.height > 0 && surface.left >= -1
        && surface.right <= snapshot.viewport.width + 1 && surface.top >= -1
        && surface.bottom <= snapshot.viewport.height + 1, `${name}: surface leaves viewport: ${q(surface)}`);
      if (surface.selector === '.app-topbar') {
        const { controls, dragSamples } = surface.topbarInteractions;
        assert.ok(controls.length > 0, `${name}: the topbar has no visible enabled controls`);
        for (const control of controls) {
          assert.equal(control.reachable, true, `${name}: a real topbar control is obscured: ${q(control)}`);
          assert.equal(control.regions[0].region, 'no-drag', `${name}: a real topbar control is incorrectly draggable: ${q(control)}`);
        }
        assert.ok(dragSamples.length > 0, `${name}: no noninteractive topbar drag region remains`);
        for (const sample of dragSamples) {
          assert.equal(sample.sameCaption, true, `${name}: external content obscures the topbar drag region: ${q(sample)}`);
          assert.equal(sample.effectiveDrag, true, `${name}: a noninteractive topbar gap loses its native drag region: ${q(sample)}`);
        }
      } else {
        assert.equal(surface.reachable, true, `${name}: surface center is obscured: ${q(surface)}`);
      }
      assert.equal(surface.textFits, true, `${name}: surface has inner horizontal overflow: ${q(surface)}`);
      if (reading.includes(surface.selector)) {
        assert.equal(surface.readingStack.opaqueAncestor, true, `${name}: reading content has no opaque backing surface`);
        assert.ok(surface.readingStack.layers.every((layer) => layer.backgroundImage === "none"
          && layer.backdropFilter === "none"), `${name}: reading content depends on a textured or blurred backdrop: ${q(surface)}`);
        assert.ok(surface.contrast >= 4.5, `${name}: solid reading surface text contrast is below 4.5: ${q(surface)}`);
        assert.equal(surface.backdropFilter, "none", `${name}: reading content must remain independent of live backdrop blur`);
      }
      });
    }
    await screenshot(`${styleName}-${themeName}-workbench-${name}-${snapshot.viewport.width}x${snapshot.viewport.height}`);
    return snapshot;
  }

  async function verifyPointerRaw(name, styleName, themeName, selector) {
    setStage(`${styleName}/${themeName}: ${name} local pointer pixels`);
    assert.equal(await renderer.evaluate(`${readExpression(selector)}?.matches('button[data-prism-shell],button.creative-template')`), true,
      `${name}: the test must target a real material toolbar, template card, or navigation button`);
    const templateSelection = await renderer.evaluate(`(()=>{const target=${readExpression(selector)};return target.matches('.creative-template')?{id:target.dataset.templateId,selected:target.getAttribute('aria-pressed')}:null})()`);
    const pointA = await move(selector, 0.22);
    const firstState = await material(selector);
    const firstCanvas = styleName === 'simple' ? await canvasState(selector) : undefined;
    const first = await screenshot(`${styleName}-${themeName}-workbench-${name}-pointer-left`);
    let leftTimeControl;
    if (styleName === 'simple') {
      await sleep(180);
      const held = await screenshot(`${styleName}-${themeName}-workbench-${name}-pointer-left-time-control`);
      leftTimeControl = await pixelDifference(first, held, pointA.rect);
    }
    const pointB = await move(selector, 0.78);
    const secondState = await material(selector);
    const secondCanvas = styleName === 'simple' ? await canvasState(selector) : undefined;
    const second = await screenshot(`${styleName}-${themeName}-workbench-${name}-pointer-right`);
    let rightTimeControl;
    if (styleName === 'simple') {
      await sleep(180);
      const held = await screenshot(`${styleName}-${themeName}-workbench-${name}-pointer-right-time-control`);
      rightTimeControl = await pixelDifference(second, held, pointB.rect);
    }
    const pixels = await pixelDifference(first, second, pointA.rect);
    const check = { name, style: styleName, theme: themeName, selector, templateSelection, pointA, pointB, firstState, secondState, pixels, leftTimeControl, rightTimeControl, firstCanvas, secondCanvas };
    pointerChecks.push(check);
    assert.deepEqual(pointA.rect, pointB.rect, "Workbench pointer response must not change target dimensions");
    if (styleName === "orbit") {
      assert.equal(firstState.lit, true, `${name}: Orbit material did not accept the local pointer`);
      assert.equal(secondState.lit, true, `${name}: Orbit material lost its local pointer`);
      assert.notEqual(firstState.x, secondState.x);
      assert.equal(firstState.x, `${Math.round(pointA.x - pointA.rect.left)}px`);
      assert.equal(secondState.x, `${Math.round(pointB.x - pointB.rect.left)}px`);
      assert.equal(firstState.y, `${Math.round(pointA.y - pointA.rect.top)}px`);
      assert.equal(secondState.y, `${Math.round(pointB.y - pointB.rect.top)}px`);
      assert.ok(pixels.changedPixels >= 100 && pixels.changedRatio >= 0.02 && pixels.maxDelta >= 5,
        `${name}: actual workbench material pixels do not follow the pointer: ${q(pixels)}`);
    } else {
      for (const state of [firstState, secondState]) {
        assert.equal(state.lit, false, `${name}: Simple acquired Orbit pointer state`);
        assert.equal(state.x, "");
        assert.equal(state.y, "");
        assert.equal(state.backdropFilter, "none", `${name}: Simple should keep an opaque paper surface`);
      }
      try {
        assert.ok(pixels.changedRatio < 0.005, `${name}: Simple material changes with pointer position: ${q(pixels)}`);
      } catch (error) {
        if (!firstCanvas?.targetWithinHeader) throw error;
        check.liveComparatorFailure = String(error.stack || error);
        liveComparatorFailures.push({ name, style: styleName, theme: themeName, selector, error: check.liveComparatorFailure });
      }
      if (firstCanvas?.targetWithinHeader) {
        assert.equal(firstCanvas.present, true);
        assert.equal(secondCanvas.present, true);
        assert.notEqual(firstCanvas.sha256, secondCanvas.sha256, 'The separate live observation must demonstrate that the real Cubes background is dynamic');
        check.sameBackground = {};
        await verifyFrozenHeaderPointer(name, styleName, themeName, selector, check.sameBackground);
      }
    }
    for (const { activeTargets } of [firstState, secondState]) {
      assert.ok(styleName === "orbit" ? activeTargets.length === 1 && activeTargets[0].target : activeTargets.length === 0,
        `${name}: another workbench control retained a pointer hotspot: ${q(activeTargets)}`);
    }
    if (templateSelection) {
      check.templateSelectionAfter = await renderer.evaluate(`(()=>{const target=${readExpression(selector)};return{id:target.dataset.templateId,selected:target.getAttribute('aria-pressed')}})()`);
      assert.deepEqual(check.templateSelectionAfter, templateSelection, 'Pointer reflection must not select or replace a template');
    }
  }

  async function verifyInertRaw(name, styleName, themeName, selector) {
    setStage(`${styleName}/${themeName}: ${name} inert material pixels`);
    assert.equal(await renderer.evaluate(`${readExpression(selector)}?.matches('[data-prism-shell],[data-prism-glass]')`), false,
      `${name}: the inert check must target a separate reading surface`);
    const pointA = await move(selector, 0.22);
    const firstState = await material(selector);
    const first = await screenshot(`${styleName}-${themeName}-workbench-${name}-inert-left`);
    const pointB = await move(selector, 0.78);
    const secondState = await material(selector);
    const second = await screenshot(`${styleName}-${themeName}-workbench-${name}-inert-right`);
    // The common comparator insets 5px; a short body line needs a 1px vertical inset.
    const pixelRect = name === 'template-body-reading'
      ? { ...pointA.rect, top: pointA.rect.top - 4, height: pointA.rect.height + 8 }
      : pointA.rect;
    const pixels = await pixelDifference(first, second, pixelRect);
    inertChecks.push({ name, style: styleName, theme: themeName, selector, pointA, pointB, firstState, secondState, pixelRect, pixels });
    assert.deepEqual(pointA.rect, pointB.rect, "Inert workbench content must retain its dimensions");
    for (const state of [firstState, secondState]) {
      assert.equal(state.lit, false, `${name}: reading content acquired a pointer hotspot`);
      assert.equal(state.x, "");
      assert.equal(state.y, "");
    }
    assert.equal(await renderer.evaluate('document.querySelectorAll("[data-prism-lit]").length'), 0,
      `${name}: leaving the toolbar did not clear the pointer hotspot`);
    assert.ok(pixels.changedRatio < 0.005, `${name}: inert content changed with pointer position: ${q(pixels)}`);
  }

  async function observeControl(kind, run, name, styleName, themeName, selector) {
    try { await run(name, styleName, themeName, selector); }
    catch (error) {
      const failure = { kind, name, style: styleName, theme: themeName, selector, error: String(error.stack || error) };
      failures.push(failure);
      console.error(`Independent workbench control failure: ${q(failure)}`);
      await screenshot(`${styleName}-${themeName}-workbench-${name}-${kind}-failure`);
    }
  }
  const verifyPointer = (...args) => observeControl('pointer', verifyPointerRaw, ...args);
  const verifyInert = (...args) => observeControl('inert', verifyInertRaw, ...args);

  async function conversation() {
    if (await renderer.evaluate('Boolean(document.querySelector(".settings-workspace"))')) await closeSettings();
    await pointerClick(renderer, 'document.querySelector(\'.surface-navigation button[data-surface-action="conversation"]\')');
    await wait(".chat-view");
    if (await renderer.evaluate('Boolean(document.querySelector(".inspector-host:not([hidden]) .workspace-panel"))')) {
      await click('.workspace-panel__header > button[aria-label="关闭工作区"]');
      await waitFor(renderer, 'Boolean(document.querySelector(".inspector-host[hidden]"))');
    }
  }

  async function inspector(tab, styleName) {
    if (styleName === "orbit") await click('.orbit-tool-rail button[data-orbit-action="review"]');
    else await click('.app-topbar button[aria-label="打开工作区"]');
    await wait(".workspace-panel");
    await click(`.workspace-tabs button[data-workspace-tab="${tab}"]`);
    await waitFor(renderer, `document.querySelector('.workspace-panel')?.dataset.workspaceTab===${q(tab)}`);
  }

  for (const styleName of templateControlsOnly ? ["orbit"] : ["orbit", "simple"]) {
    await conversation();
    await style(styleName, ".workspace-home");
    for (const themeName of ["night", "day"]) {
      setStage(`${styleName}/${themeName}: workbench material surfaces`);
      await viewport(1440, 900);
      await theme(themeName);
      if (!templateControlsOnly) await inspect("conversation", styleName, themeName,
        [".app-topbar", ".session-sidebar", ".composer", ".session-row--selected"]);
      await click('.surface-navigation button[data-surface-action="workstation"]');
      await wait(".creative-editor h1");
      for (const [attribute, selector] of [["library", '[data-testid="creative-library-toggle"]'],
        ["preview", '[data-testid="creative-preview-toggle"]']]) {
        if (await renderer.evaluate(`document.querySelector('.creative-workstation')?.dataset[${q(`${attribute}Open`)}]!=="true"`))
          await click(selector);
      }
      await inspect("workstation", styleName, themeName,
        [".creative-workstation__header", ".creative-template[data-prism-shell]", ".creative-editor__intro", ".creative-editor h1", ".creative-editor__intro p", ".creative-preview__hero"],
        [".creative-editor h1", ".creative-editor__intro p"]);
      await verifyPointer("template-toolbar", styleName, themeName, '[data-testid="creative-library-toggle"]');
      await verifyPointer("selected-template", styleName, themeName, '.creative-template[data-prism-shell]');
      await verifyPointer("unselected-template", styleName, themeName, '.creative-template[aria-pressed="false"]');
      await verifyInert("template-reading", styleName, themeName, '.creative-editor h1');
      await verifyInert("template-body-reading", styleName, themeName, '.creative-editor__intro p');
      if (templateControlsOnly) {
        await conversation();
        continue;
      }
      await click('[data-testid="creative-mode-detailed"]');
      await waitFor(renderer, 'document.querySelector("[data-testid=creative-mode-detailed]")?.getAttribute("aria-pressed")==="true"');
      const description = await renderer.evaluate('document.querySelector("[data-testid=creative-description]").textContent.trim()');
      assert.ok(description.length > 30, "The detailed template mode must render real template content");
      await click('[data-testid="creative-mode-brief"]');
      await waitFor(renderer, 'document.querySelector("[data-testid=creative-mode-brief]")?.getAttribute("aria-pressed")==="true"');
      const localDraft = `Material ${styleName} ${themeName} local draft`;
      await click(".creative-field input");
      await key("a", "KeyA", 65, 2);
      await renderer.send("Input.insertText", { text: localDraft });
      await waitFor(renderer, `document.querySelector('.creative-field input').value===${q(localDraft)}`);
      await inspect("workstation-editor", styleName, themeName,
        [".creative-workstation__header", ".creative-field input", ".creative-editor__footer"], [".creative-field input"]);
      await click('.surface-navigation button[data-surface-action="image-studio"]');
      await wait(".image-studio__header");
      for (const selector of ['[data-testid="image-library-toggle"]', '[data-testid="image-inspector-toggle"]']) {
        if (await renderer.evaluate(`${readExpression(selector)}?.getAttribute("aria-expanded")!=="true"`)) await click(selector);
      }
      await inspect("image-studio", styleName, themeName,
        [".image-studio__header", ".image-library", ".image-workspace__toolbar", ".image-inspector", ".image-generation-settings__select"]);
      await verifyPointer("image-library-tab", styleName, themeName, '[data-testid="image-library-assets-tab"][data-prism-shell]');
      assert.equal(await renderer.evaluate('document.querySelectorAll(".image-generation-request").length'), 0,
        "Material navigation must not create an image generation request");
      await conversation();
      await inspector("tasks", styleName);
      await inspect("tasks", styleName, themeName,
        [".workspace-panel__header", '.workspace-tabs button[data-workspace-tab="tasks"]', ".task-workbench__header", ".task-workbench__body"]);
      await click('.workspace-tabs button[data-workspace-tab="review"]');
      await waitFor(renderer, 'document.querySelector(".workspace-panel")?.dataset.workspaceTab==="review"');
      await inspect("review", styleName, themeName,
        [".workspace-panel__header", '.workspace-tabs button[data-workspace-tab="review"]', ".local-review__empty", ".local-review__empty p", ".review-checks"],
        [".local-review__empty p"]);
      await conversation();
      await openSettings();
      await inspect("settings", styleName, themeName,
        [".settings-nav", ".settings-nav__item--active", ".settings-content__header", ".settings-content__header h2"]);
      await verifyPointer("settings-navigation", styleName, themeName, ".settings-nav__item--active[data-prism-shell]");
      await verifyInert("settings-heading", styleName, themeName, ".settings-content__header h2");
      await pointerClick(renderer, '[...document.querySelectorAll(".settings-nav__item")].find(button=>button.textContent.trim()==="供应商与模型")');
      await waitFor(renderer, 'document.querySelector(".settings-content__header h2")?.textContent.trim()==="供应商与模型"');
      await inspect("settings-providers", styleName, themeName,
        [".settings-content__header", ".settings-content__header h2", '.provider-master button[aria-current="true"]', ".provider-section__header"]);
      await viewport(800, 600);
      await inspect("settings-compact", styleName, themeName,
        [".settings-workspace", ".settings-content__header", ".settings-nav__item--active"]);
      await closeSettings();
      await viewport(1440, 900);
      await conversation();
    }
  }
  assert.deepEqual(failures, [], 'All workbench material controls must retain their original assertions');
  return receipt;
}

export async function runWorkbenchSelectionSweeps({
  resizeViewport,
  renderer, capture, prepareTransientCapture, style, theme, openSettings, closeSettings, pointerClick,
  waitFor, sleep, edgePixelDifference, setStage, receipt,
}) {
  const checks = [];
  const staticChecks = [];
  const preferences = [];
  const failures = [];
  Object.assign(receipt, { checks, staticChecks, preferences, failures, boundaries: [
    "Selection feedback follows real template-mode and Image Studio library-tab clicks. The removed halo sweep is not treated as a required feature: the new material must visibly distinguish the selected state and remain static after its ordinary transition.",
    "Actual selected/unselected semantics, computed paint, geometry, two settled PNGs and the absence of recurring animation are observed without replacing DOM, seeking animations or injecting visual styles.",
    "The visible static-background preference is exercised independently and restored before the remaining material checks. Both modes must retain the real selection and must not revive the former sweep.",
  ] });
  const element = (selector) => `document.querySelector(${q(selector)})`;
  const click = (selector) => pointerClick(renderer, element(selector));
  const checkbox = `[...document.querySelectorAll('.settings-row')].find(row=>row.querySelector('span')?.textContent.trim()==='\u5149\u8f68\uff1a\u9759\u6001\u80cc\u666f')?.querySelector('input[type="checkbox"]')`;

  async function setStatic(next) {
    await openSettings();
    if (!await renderer.evaluate(`Boolean(${checkbox})`))
      await pointerClick(renderer, `[...document.querySelectorAll('.settings-nav__item')].find(button=>button.textContent.trim()==='\u5916\u89c2\u4e0e\u8bed\u8a00')`);
    await waitFor(renderer, `Boolean(${checkbox})`);
    if (await renderer.evaluate(`(${checkbox}).checked!==${next}`)) await pointerClick(renderer, checkbox);
    await waitFor(renderer, `(async()=>document.documentElement.dataset.orbitBackground===${q(next ? "static" : "dynamic")}
      &&(await window.mingshen.getUiPreferences()).orbitStaticBackground===${next})()`);
    preferences.push(await renderer.evaluate(`window.mingshen.getUiPreferences().then(value=>({
      requested:${next},checked:(${checkbox}).checked,persisted:value.orbitStaticBackground,
      runtime:document.documentElement.dataset.orbitBackground}))`));
    await closeSettings();
  }

  async function leaveControl(selector) {
    const point = await renderer.evaluate(`(()=>{const target=${element(selector)},box=target.getBoundingClientRect();
      const x=box.left+box.width/2,y=box.top+box.height/2,hit=document.elementFromPoint(x,y);
      return{x,y,rect:{left:box.left,top:box.top,width:box.width,height:box.height},
        hit:hit&&{tag:hit.tagName,className:hit.className},reachable:!!hit&&(target===hit||target.contains(hit))}})()`);
    assert.equal(point.reachable, true, `The neutral pointer position must be real unobscured content: ${q(point)}`);
    await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none" });
    await waitFor(renderer, 'document.querySelectorAll("[data-prism-lit]").length===0');
  }

  function stateExpression(selector) {
    return `(()=>{const target=${element(selector)},box=target.getBoundingClientRect(),paint=getComputedStyle(target),after=getComputedStyle(target,'::after');
      return{now:performance.now(),visibility:document.visibilityState,focus:document.hasFocus(),
        selected:target.getAttribute('aria-pressed')||target.getAttribute('aria-selected'),
        static:document.documentElement.dataset.orbitBackground,
        lit:target.hasAttribute('data-prism-lit'),rect:{left:box.left,top:box.top,width:box.width,height:box.height},
        paint:{backgroundColor:paint.backgroundColor,backgroundImage:paint.backgroundImage,borderColor:paint.borderColor,color:paint.color,boxShadow:paint.boxShadow},
        after:{opacity:Number(after.opacity),animationName:after.animationName,duration:after.animationDuration,
          iterations:after.animationIterationCount,backgroundPosition:after.backgroundPosition},
        animations:target.getAnimations({subtree:true}).map(animation=>({
          name:animation.animationName,playState:animation.playState,currentTime:animation.currentTime,
          timing:animation.effect.getComputedTiming()}))};})()`;
  }

  async function state(selector) {
    return renderer.evaluate(stateExpression(selector));
  }

  async function verifyStaticRaw(name, palette, alternate, target, neutral) {
    return verifySelection(name, palette, alternate, target, neutral, "static", staticChecks);
  }

  async function verifySweepRaw(name, palette, alternate, target, neutral) {
    return verifySelection(name, palette, alternate, target, neutral, "dynamic", checks);
  }

  async function verifySelection(name, palette, alternate, target, neutral, backgroundMode, results) {
    setStage(`orbit/${palette}: ${name} ${backgroundMode} selected material`);
    await click(alternate);
    await leaveControl(neutral);
    await sleep(350);
    const unselected = await state(target);
    assert.equal(unselected.selected, "false", "The alternate control must genuinely deselect the target");
    await click(target);
    await leaveControl(neutral);
    await sleep(350);
    const selected = await state(target);
    const first = await capture(`orbit-${palette}-workbench-${name}-${backgroundMode}-selected`);
    await sleep(600);
    const settled = await state(target);
    const second = await capture(`orbit-${palette}-workbench-${name}-${backgroundMode}-settled`);
    const pixels = await edgePixelDifference(first, second, selected.rect);
    results.push({ name, palette, target, backgroundMode, unselected, selected, settled, pixels });
    assert.notDeepEqual(selected.paint, unselected.paint, "A real selection must have a visible material distinction");
    assert.deepEqual(selected.rect, settled.rect, "Selected material must not change its control dimensions");
    assert.deepEqual(selected.paint, settled.paint, "Selected material must settle without a recurring paint change");
    for (const observed of [selected, settled]) {
      assert.equal(observed.visibility, "visible");
      assert.equal(observed.selected, "true");
      assert.equal(observed.static, backgroundMode);
      assert.equal(observed.lit, false, "Selection pixels must be independent of pointer glare");
      assert.equal(observed.after.animationName, "none", "The removed halo sweep must not return");
      assert.ok(observed.animations.every(animation => animation.playState !== "running"), "The selected control must not retain a running animation");
    }
    assert.ok(pixels.changedRatio < 0.005, `Selected-control pixels must remain stable after settling: ${q(pixels)}`);
  }

  async function observeSelection(kind, run, name, palette, alternate, target, neutral) {
    try { await run(name, palette, alternate, target, neutral); }
    catch (error) {
      const failure = { kind, name, palette, target, error: String(error.stack || error) };
      failures.push(failure);
      console.error(`Independent selection control failure: ${q(failure)}`);
      await capture(`orbit-${palette}-workbench-${name}-${kind}-failure`);
    }
  }
  const verifyStatic = (...args) => observeSelection('static', verifyStaticRaw, ...args);
  const verifySweep = (...args) => observeSelection('dynamic', verifySweepRaw, ...args);

  await style("orbit", ".workspace-home");
  await resizeViewport(1440, 900);
  for (const palette of ["night", "day"]) {
    await theme(palette);
    await click('.surface-navigation button[data-surface-action="workstation"]');
    await waitFor(renderer, 'Boolean(document.querySelector(".creative-editor h1"))');
    const brief = '[data-testid="creative-mode-brief"]';
    const detailed = '[data-testid="creative-mode-detailed"]';
    await verifyStatic("template-mode", palette, brief, detailed, ".creative-editor h1");
    await setStatic(false);
    await verifySweep("template-mode", palette, brief, detailed, ".creative-editor h1");
    await click('.surface-navigation button[data-surface-action="image-studio"]');
    await waitFor(renderer, 'Boolean(document.querySelector(".image-studio__header"))');
    if (!await renderer.evaluate('document.querySelector("[data-testid=image-library-toggle]")?.getAttribute("aria-expanded")==="true"'))
      await click('[data-testid="image-library-toggle"]');
    const canvases = '[data-testid="image-library-canvases-tab"]';
    const assets = '[data-testid="image-library-assets-tab"]';
    const libraryHeading = ".image-library__heading + .image-library__heading > strong";
    await verifySweep("image-library-tab", palette, canvases, assets, libraryHeading);
    await setStatic(true);
    await verifyStatic("image-library-tab", palette, canvases, assets, libraryHeading);
    await pointerClick(renderer, 'document.querySelector(\'.surface-navigation button[data-surface-action="conversation"]\')');
    await waitFor(renderer, 'Boolean(document.querySelector(".workspace-home"))');
  }
  await style("simple", ".workspace-home");
  await theme("day");
  assert.deepEqual(failures, [], 'All real selection controls must retain visible, stable selected material');
  return receipt;
}
