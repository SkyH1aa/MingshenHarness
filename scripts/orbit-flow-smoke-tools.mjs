import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sleep, waitFor } from "./desktop-smoke-fixture.mjs";
import { startRendererScreencast } from "./renderer-screencast.mjs";
import { assertOrbitBackdropLayer } from "./workbench-orbit-persistence.mjs";

const quote = JSON.stringify;
export const orbitFlowSelector = '.workbench-field[data-backdrop="orbit-scenes"][data-backdrop-scope="shell"]';
const selector = orbitFlowSelector;
const thresholds = Object.freeze({ minimumPixels: 5_000, channelDelta: 2, changedPixels: 100,
  changedFraction: 0.0005, idleIntervalMs: 1_200, pauseIntervalMs: 350,
  timerBoundaryAllowancePaints: 2, minimumWavePixels: 100 });

export function createOrbitFlowProbe(client, { directory, isVerified, verify }) {
  const checks = [];
  const recordings = [];
  const captures = [];

  async function owned() {
    assert.equal(isVerified(), true, "Orbit flow observations require a verified renderer");
    await verify();
  }

  async function install() {
    await owned();
    await client.evaluate(`(()=>{
      if(window.__orbitFlowSmokeProbe)return true;
      const root=document.querySelector(${quote(selector)});if(!root)throw new Error('Missing window-owned Orbit backdrop');
      const state=window.__orbitFlowSmokeProbe={root,originalScene:root.dataset.orbitScene,canvases:[...root.querySelectorAll('canvas')],events:[],count:0,truncated:0,draws:0,drawSamples:[],paints:0,paintSamples:[],fieldPaints:0,
        canvasCalls:{waves:0,field:0,scene:0},canvasSamples:[],webglCalls:0,webglSamples:[],webglContexts:0};
      const record=event=>{state.count++;const entry={type:event.type,trusted:event.isTrusted,atMs:performance.now()};
        if(state.events.length<500)state.events.push(entry);else state.truncated++};
      const types=['pointermove','pointerdown','keydown','input','scroll','wheel'];
      for(const type of types)window.addEventListener(type,record,{capture:true,passive:true});
      const restorers=[];
      for(const type of ['WebGLRenderingContext','WebGL2RenderingContext']){
        const prototype=window[type]?.prototype;if(!prototype)continue;
        for(const name of ['drawArrays','drawElements','drawArraysInstanced','drawElementsInstanced','clear']){
          const descriptor=Object.getOwnPropertyDescriptor(prototype,name);
          if(!descriptor?.configurable||typeof descriptor.value!=='function')continue;
          const original=descriptor.value,replacement=function(...args){
            state.webglCalls++;if(state.webglSamples.length<100)state.webglSamples.push({atMs:performance.now(),method:type+'.'+name});
            if(state.root.contains(this.canvas)){
              state.draws++;if(state.drawSamples.length<200)state.drawSamples.push({atMs:performance.now(),method:type+'.'+name});
            }
            return Reflect.apply(original,this,args);
          };
          Object.defineProperty(prototype,name,{...descriptor,value:replacement});
          restorers.push(()=>{if(Object.getOwnPropertyDescriptor(prototype,name)?.value===replacement)Object.defineProperty(prototype,name,descriptor)});
        }
      }
      const prototype=CanvasRenderingContext2D.prototype;
      for(const name of ['clearRect','drawImage','putImageData','fillRect','strokeRect','fill','stroke','fillText','strokeText','reset']){
        const descriptor=Object.getOwnPropertyDescriptor(prototype,name);
        if(!descriptor?.configurable||typeof descriptor.value!=='function'){
          if(name==='clearRect')throw new Error('Cannot observe real Canvas2D paint calls');
          continue;
        }
        const replacement=function(...args){
          const group=state.root.contains(this.canvas)&&this.canvas.matches?.('canvas.orbit-scene__canvas')?'waves':
            state.root.contains(this.canvas)&&this.canvas.matches?.('canvas.workbench-field__pattern')?'field':
            this.canvas.matches?.('.orbit-scene canvas')?'scene':null;
          if(group){
            state.canvasCalls[group]++;
            if(state.canvasSamples.length<100)state.canvasSamples.push({atMs:performance.now(),group,method:name});
            if(name==='clearRect'&&group==='waves'){state.paints++;if(state.paintSamples.length<300)state.paintSamples.push({atMs:performance.now()})}
            if(name==='clearRect'&&group==='field')state.fieldPaints++;
          }
          return Reflect.apply(descriptor.value,this,args);
        };
        Object.defineProperty(prototype,name,{...descriptor,value:replacement});
        restorers.push(()=>{if(Object.getOwnPropertyDescriptor(prototype,name)?.value===replacement)Object.defineProperty(prototype,name,descriptor)});
      }
      for(const type of ['HTMLCanvasElement','OffscreenCanvas']){
        const prototype=window[type]?.prototype,descriptor=prototype&&Object.getOwnPropertyDescriptor(prototype,'getContext');
        if(!descriptor?.configurable||typeof descriptor.value!=='function')continue;
        const replacement=function(kind,...args){
          const context=Reflect.apply(descriptor.value,this,[kind,...args]);
          if(context&&['webgl','webgl2','experimental-webgl'].includes(kind))state.webglContexts++;
          return context;
        };
        Object.defineProperty(prototype,'getContext',{...descriptor,value:replacement});
        restorers.push(()=>{if(Object.getOwnPropertyDescriptor(prototype,'getContext')?.value===replacement)Object.defineProperty(prototype,'getContext',descriptor)});
      }
      state.restore=()=>{for(const type of types)window.removeEventListener(type,record,true);
        for(const restore of restorers.reverse())restore();delete window.__orbitFlowSmokeProbe};
      return true;
    })()`);
  }

  async function inspect() {
    await owned();
    return client.evaluate(`(()=>{
      const layers=[...document.querySelectorAll(${quote(selector)})],flow=layers[0],r=flow?.getBoundingClientRect();
      const describe=animation=>({name:animation.animationName??null,playState:animation.playState,
        currentTime:typeof animation.currentTime==='number'?animation.currentTime:null,
        className:animation.effect?.target?.className??null,pseudo:animation.effect?.pseudoElement??null});
      const probe=window.__orbitFlowSmokeProbe;
      return{atMs:performance.now(),count:layers.length,state:flow?.dataset.flowState??null,
        identity:flow===probe?.root,sceneKind:flow?.dataset.orbitScene??null,originalScene:probe?.originalScene??null,
        visibility:document.visibilityState,theme:document.documentElement.dataset.theme,
        history:flow?.dataset.history??null,powerSource:flow?.dataset.flowPowerSource??null,
        scene:[...document.querySelectorAll('.orbit-scene canvas')].map(canvas=>({state:canvas.dataset.orbitSceneState??null,width:canvas.width,height:canvas.height})),
        fields:layers.map(element=>({kind:element.dataset.inspiraField,
          state:element.dataset.flowState,animations:element.getAnimations({subtree:true}).map(describe)})),
        rect:r?{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height}:null,
        animations:flow?flow.getAnimations({subtree:true}).map(describe):[],
        waves:[...(flow?.querySelectorAll('canvas.orbit-scene__canvas')??[])].map(canvas=>{
          const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
          let opaque=0,hash=2166136261;for(let index=0;index<pixels.length;index+=4){
            if(pixels[index+3])opaque++;hash=Math.imul(hash^pixels[index],16777619)>>>0;
          }
          return{width:canvas.width,height:canvas.height,dataset:{...canvas.dataset},nontransparentPixels:opaque,hash};
        }),
        backgrounds:[...(flow?.querySelectorAll('canvas')??[])].map((canvas,index)=>({
          identity:canvas===probe?.canvases[index],mode:canvas.dataset.renderMode,quality:canvas.dataset.renderQuality,
          budget:Number(canvas.dataset.frameBudget),metrics:{...canvas.__mingshenBackdropMetrics}})),
        paints:probe?{count:probe.paints,samples:probe.paintSamples.slice(-100)}:null,
        fieldPaints:probe?.fieldPaints??null,
        canvasCalls:probe?{...probe.canvasCalls}:null,canvasSamples:probe?.canvasSamples.slice(-30)??null,
        webgl:probe?{calls:probe.webglCalls,contexts:probe.webglContexts,samples:probe.webglSamples.slice(-30)}:null,
        draws:probe?{count:probe.draws,samples:probe.drawSamples.slice(-100)}:null,
        events:probe?{count:probe.count,truncated:probe.truncated,entries:probe.events.slice(-60)}:null};
    })()`);
  }

  async function sampleMask() {
    await owned();
    return client.evaluate(`(()=>{
      const flow=document.querySelector(${quote(selector)});if(!flow)throw new Error('Missing flow for background pixels');
      const r=flow.getBoundingClientRect(),clip={left:Math.max(0,r.left),top:Math.max(0,r.top),
        right:Math.min(innerWidth,r.right),bottom:Math.min(innerHeight,r.bottom)};
      for(let ancestor=flow.parentElement;ancestor;ancestor=ancestor.parentElement){
        const style=getComputedStyle(ancestor),bounds=ancestor.getBoundingClientRect();
        if(/hidden|clip|auto|scroll/.test(style.overflowX)){
          clip.left=Math.max(clip.left,bounds.left+ancestor.clientLeft);clip.right=Math.min(clip.right,bounds.left+ancestor.clientLeft+ancestor.clientWidth)}
        if(/hidden|clip|auto|scroll/.test(style.overflowY)){
          clip.top=Math.max(clip.top,bounds.top+ancestor.clientTop);clip.bottom=Math.min(clip.bottom,bounds.top+ancestor.clientTop+ancestor.clientHeight)}
      }
      const masks=[],rect=(bounds,padding=6)=>({left:bounds.left-padding,top:bounds.top-padding,
        right:bounds.right+padding,bottom:bounds.bottom+padding});
      const parent=flow.parentElement;
      if(parent.querySelector('.conversation')){
        const content=parent.querySelector('.conversation')?.getBoundingClientRect();
        if(content)masks.push({left:content.left-8,top:clip.top,right:content.right+8,bottom:clip.bottom});
      }
      for(const element of parent.querySelectorAll('button,input,textarea,select,[role=button],[data-prism-glass],.composer,.orbit-scene,.workspace-home__title,.workspace-home__signature,.settings-drawer,[role=dialog]')){
        if(flow.contains(element))continue;const bounds=element.getBoundingClientRect();
        if(bounds.width&&bounds.height)masks.push(rect(bounds));
      }
      const walker=document.createTreeWalker(parent,NodeFilter.SHOW_TEXT);
      while(walker.nextNode())if(walker.currentNode.textContent.trim()&&!flow.contains(walker.currentNode)){
        const range=document.createRange();range.selectNodeContents(walker.currentNode);
        for(const bounds of range.getClientRects())if(bounds.width&&bounds.height)masks.push(rect(bounds));
      }
      return{width:innerWidth,height:innerHeight,flow:{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height},
        clip,masks,regions:[{left:r.left,top:r.top,right:r.left+r.width*.14,bottom:r.bottom},
          {left:r.right-r.width*.14,top:r.top,right:r.right,bottom:r.bottom},
          {left:r.left,top:r.bottom-r.height*.22,right:r.right,bottom:r.bottom-r.height*.08}],
        scope:'Visible flow edges (14% sides; lower 8-22% band), excluding text, controls, glass cards, composer and 3D bounds'};
    })()`);
  }

  function pixelsFor(mask) {
    const indices = [];
    const within = (x, y, rect) => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
    for (let y = Math.max(0, Math.ceil(mask.clip.top)); y < Math.min(mask.height, Math.floor(mask.clip.bottom)); y++) {
      for (let x = Math.max(0, Math.ceil(mask.clip.left)); x < Math.min(mask.width, Math.floor(mask.clip.right)); x++) {
        if (mask.regions.some((region) => within(x, y, region)) && !mask.masks.some((region) => within(x, y, region))) {
          indices.push((y * mask.width + x) * 3);
        }
      }
    }
    assert.ok(indices.length >= thresholds.minimumPixels, `Too few unobstructed background pixels: ${indices.length}`);
    return indices;
  }

  async function capture(name) {
    await owned();
    const screenshot = await client.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    const buffer = Buffer.from(screenshot.data, "base64");
    const path = join(directory, `${name}.png`);
    await writeFile(path, buffer);
    const { default: sharp } = await import("sharp");
    const { data, info } = await sharp(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.channels, 3, "Expected RGB screenshot pixels");
    const result = { name, path, sha256: createHash("sha256").update(buffer).digest("hex"),
      width: info.width, height: info.height, observation: await inspect() };
    captures.push(result);
    return { ...result, pixels: data };
  }

  function difference(before, after, indices) {
    assert.equal(before.width, after.width);
    assert.equal(before.height, after.height);
    let changed = 0;
    let sum = 0;
    let maximum = 0;
    for (const index of indices) {
      const delta = Math.max(...[0, 1, 2].map((channel) => Math.abs(before.pixels[index + channel] - after.pixels[index + channel])));
      if (delta >= thresholds.channelDelta) changed++;
      sum += delta;
      maximum = Math.max(maximum, delta);
    }
    return { pixels: indices.length, changedPixels: changed, changedFraction: changed / indices.length,
      meanMaximumChannelDelta: sum / indices.length, maximumChannelDelta: maximum,
      before: before.path, after: after.path };
  }

  function assertState(observation, expected, label) {
    assert.equal(observation.count, 1, `${label}: expected exactly one independent flow layer`);
    assert.equal(observation.visibility, "visible", `${label}: the observed page was hidden`);
    assert.equal(observation.identity, true, `${label}: the window-owned backdrop was replaced`);
    assert.equal(observation.sceneKind, observation.originalScene, `${label}: the window-owned scene selection changed`);
    for (const layer of observation.backgrounds) assert.equal(layer.identity, true, `${label}: a persistent background canvas was replaced`);
    assert.ok(expected.includes(observation.state), `${label}: unexpected flow state ${observation.state}`);
  }

  async function idle(label, { record = true, expectedState, expectedPowerSource, noForegroundDrawing = false, observeConditions, activity } = {}) {
    await install();
    await waitFor(client, `['running','economy'].includes(document.querySelector(${quote(selector)})?.dataset.flowState)`);
    await sleep(1_000);
    const mask = await sampleMask();
    const indices = pixelsFor(mask);
    let recording;
    if (record) recording = await startRendererScreencast(client, { directory, name: label, isVerified });
    let initial;
    const conditions = [];
    const observe = async (phase) => { if (observeConditions) conditions.push({ phase, value: await observeConditions() }); };
    let result;
    let observationFailure;
    let stopped = false;
    let activityFailure;
    let pulse;
    try {
      initial = await inspect();
      await observe("initial");
      recording?.mark(activity ? "Trusted interaction continues while the persistent backdrop is observed" : "Idle interval begins; no input is dispatched until recording stops");
      if (activity) {
        await activity();
        pulse = (async () => {
          while (!stopped) { await sleep(160); if (!stopped) await activity(); }
        })().catch(error => { activityFailure = error; });
      }
      const frames = [await capture(`${label}-idle-0`)];
      await observe("frame-0");
      for (let index = 1; index <= 2; index++) {
        await sleep(thresholds.idleIntervalMs);
        frames.push(await capture(`${label}-idle-${index}`));
        await observe(`frame-${index}`);
      }
      await sleep(700);
      const final = await inspect();
      await observe("final");
      const finalMask = await sampleMask();
      const differences = frames.slice(1).map((frame, index) => difference(frames[index], frame, indices));
      const paintIntervalMs = final.atMs - initial.atMs;
      const paints = final.paints.count - initial.paints.count;
      result = { label, kind: activity ? "interaction-motion" : "idle-motion", initial, final, mask, finalMask, conditions, expectedState, expectedPowerSource, noForegroundDrawing, thresholds, differences,
        paintObservation: { durationMs: paintIntervalMs, paints, paintsPerSecond: paints / paintIntervalMs * 1000,
          budget: "scene-full60-economy30 / particles-full30-economy24",
          boundary: "Targets are checked separately from observed paint deltas and actual presentation pixels." } };
      checks.push(result);
      for (const frame of frames) assertState(frame.observation, ["running", "economy"], label);
      const observations = [initial, ...frames.map((frame) => frame.observation), final];
      if (expectedState) for (const observation of observations) {
        assert.equal(observation.state, expectedState, `${label}: flow left the required state`);
        assert.equal(observation.fields.length, 1, `${label}: workbench background was not uniquely mounted`);
        assert.equal(observation.fields[0].state, expectedState, `${label}: workbench background left the required state`);
      }
      if (expectedPowerSource) for (const observation of observations) assert.equal(observation.powerSource, expectedPowerSource, `${label}: flow changed its native power source`);
      if (expectedState || expectedPowerSource) assert.deepEqual(finalMask.flow, mask.flow, `${label}: native background geometry changed`);
      if (noForegroundDrawing) {
        assert.equal(final.canvasCalls.scene, initial.canvasCalls.scene, `${label}: the independently gated foreground scene continued issuing Canvas2D drawing calls`);
        assert.equal(final.webgl.calls, initial.webgl.calls, `${label}: the renderer continued issuing WebGL drawing calls`);
        assert.equal(final.webgl.contexts, initial.webgl.contexts, `${label}: a new WebGL context was requested`);
        for (const observation of observations) {
          assert.equal(observation.scene.length, 1, `${label}: the independently gated 3D scene canvas was not mounted`);
          for (const scene of observation.scene) assert.ok(["paused", "cached"].includes(scene.state), `${label}: 3D scene left its native disabled/cached state`);
        }
      }
      assert.equal(initial.fields.length, 1, `${label}: expected exactly one workbench background layer`);
      assert.ok(["running", "economy"].includes(initial.fields[0].state), `${label}: workbench background did not run while idle`);
      if (activity) assert.ok(final.events.count > initial.events.count, `${label}: trusted interaction did not continue`);
      else assert.equal(final.events.count, initial.events.count, `${label}: input or scroll occurred during the idle observation`);
      assert.equal(initial.waves.length, 1, `${label}: expected exactly one real wave canvas`);
      assert.ok(initial.waves[0].nontransparentPixels >= thresholds.minimumWavePixels,
        `${label}: the actual background scene bitmap is blank`);
      assert.equal(initial.backgrounds.length, 2, `${label}: scene and particle canvases must be independently observable`);
      for (let index = 0; index < initial.backgrounds.length; index++) {
        const before = initial.backgrounds[index], after = final.backgrounds[index];
        assertOrbitBackdropLayer(before, index, initial.sceneKind, true, expectedState === "economy");
        assertOrbitBackdropLayer(after, index, final.sceneKind, true, expectedState === "economy");
        const delta = after.metrics.paints - before.metrics.paints;
        assert.ok(delta >= 2, `${label}: actual persistent canvas ${index} did not repaint`);
        assert.ok(delta <= Math.ceil(paintIntervalMs / 1000 * Math.max(before.metrics.framesPerSecond, after.metrics.framesPerSecond)) + thresholds.timerBoundaryAllowancePaints,
          `${label}: canvas ${index} exceeded its declared frame budget`);
      }
      assert.notEqual(final.waves[0].hash, initial.waves[0].hash, `${label}: actual background scene pixels did not change`);
      for (const value of differences) {
        assert.ok(value.changedPixels >= thresholds.changedPixels && value.changedFraction >= thresholds.changedFraction,
          `${label}: background pixels did not show declared measurable motion: ${quote(value)}`);
      }
    } catch (error) {
      observationFailure = error;
      throw error;
    } finally {
      stopped = true;
      await pulse;
      if (recording) {
        let receipt;
        try { receipt = await recording.stop(); } catch (error) {
          if (observationFailure) throw new AggregateError([observationFailure, error], `${label}: observation and recording shutdown both failed\nObservation: ${String(observationFailure.stack || observationFailure)}\nRecording: ${String(error.stack || error)}`);
          throw error;
        }
        recordings.push(receipt);
        if (result) result.recording = receipt.manifestPath;
        if (!receipt.success) {
          const error = new Error(`${label}: real renderer recording failed: ${quote(receipt.errors)}`);
          if (observationFailure) throw new AggregateError([observationFailure, error], `${label}: observation and recording both failed\nObservation: ${String(observationFailure.stack || observationFailure)}\nRecording: ${String(error.stack || error)}`);
          throw error;
        }
      }
      if (activityFailure && !observationFailure) throw activityFailure;
    }
    return result;
  }

  async function paused(label, { activity, absent = false } = {}) {
    await install();
    let stopped = false;
    let activityFailure;
    let pulse;
    if (activity) {
      await activity();
      pulse = (async () => {
        while (!stopped) {
          await sleep(160);
          if (!stopped) await activity();
        }
      })().catch((error) => { activityFailure = error; });
    }
    try {
      await waitFor(client, absent ? `!document.querySelector(${quote(selector)})`
        : `document.querySelector(${quote(selector)})?.dataset.flowState==='paused'`, 12_000);
      if (absent) {
        const observation = await inspect();
        const result = { label, kind: "unmounted", observation };
        checks.push(result);
        assert.equal(observation.count, 0, `${label}: the flow layer is still mounted`);
        assert.ok(observation.fields.every((field) => field.state === "paused"), `${label}: the workbench background did not pause`);
        return result;
      }
      await sleep(100);
      const mask = await sampleMask();
      const before = await capture(`${label}-paused-0`);
      await sleep(thresholds.pauseIntervalMs);
      const after = await capture(`${label}-paused-1`);
      const afterMask = await sampleMask();
      assert.deepEqual(afterMask.flow, mask.flow, `${label}: background geometry changed during the paused sample`);
      const combinedMask = { ...mask, masks: [...mask.masks, ...afterMask.masks] };
      const pixels = difference(before, after, pixelsFor(combinedMask));
      const result = { label, kind: "paused-motion", mask, thresholds, before: before.observation,
        after: after.observation, afterMask, difference: pixels };
      checks.push(result);
      assertState(before.observation, ["paused"], label);
      assertState(after.observation, ["paused"], label);
      assert.equal(pixels.changedPixels, 0, `${label}: paused background pixels changed: ${quote(pixels)}`);
      assert.equal(after.observation.draws.count, before.observation.draws.count,
        `${label}: paused background continued to issue WebGL draw calls`);
      assert.equal(after.observation.paints.count, before.observation.paints.count,
        `${label}: paused background continued repainting its actual wave bitmap`);
      assert.equal(after.observation.fieldPaints, before.observation.fieldPaints,
        `${label}: paused workbench background continued issuing Canvas2D clear calls`);
      assert.equal(before.observation.backgrounds.length, 2, `${label}: static mode must retain both owned canvases`);
      for (let index = 0; index < before.observation.backgrounds.length; index++) {
        const first = before.observation.backgrounds[index], last = after.observation.backgrounds[index];
        assertOrbitBackdropLayer(first, index, before.observation.sceneKind, false);
        assertOrbitBackdropLayer(last, index, after.observation.sceneKind, false);
        assert.equal(last.metrics.paints, first.metrics.paints, `${label}: static canvas ${index} continued drawing`);
      }
      for (const animation of after.observation.animations) {
        assert.notEqual(animation.playState, "running", `${label}: ${animation.name} continued to run`);
      }
      for (const field of after.observation.fields) {
        assert.equal(field.state, "paused", `${label}: workbench background state did not pause`);
        assert.ok(field.animations.every((animation) => animation.playState !== "running"),
          `${label}: the workbench background kept a running CSS animation`);
      }
      if (activity) {
        assert.ok(after.observation.events.count > before.observation.events.count,
          `${label}: natural interaction did not continue during the pause sample`);
      }
      return result;
    } finally {
      stopped = true;
      await pulse;
      if (activityFailure) throw activityFailure;
    }
  }

  return { install, inspect, idle, paused, checks, recordings, captures, thresholds };
}
