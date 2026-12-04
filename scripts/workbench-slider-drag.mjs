import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

function reasoningSliderTiltExpression(selector) {
  return `(()=>{
    const field=document.querySelector(${JSON.stringify(selector)}),track=field?.querySelector('.balance-slider__track');
    if(!field||!track)return {present:false};
    const rect=element=>{const box=element.getBoundingClientRect();return {left:box.left,right:box.right,
      top:box.top,bottom:box.bottom,width:box.width,height:box.height}};
    const matrix=value=>{const current=new DOMMatrixReadOnly(value==='none'?undefined:value);
      return {a:current.a,b:current.b,c:current.c,d:current.d,e:current.e,f:current.f,
        angle:Math.atan2(current.b,current.a)*180/Math.PI}};
    const fieldStyle=getComputedStyle(field),trackStyle=getComputedStyle(track),hitRect=rect(field);
    const stops=[...track.querySelectorAll('.balance-slider__stop')].map(element=>{
      const box=rect(element);return {x:box.left+box.width/2,y:box.top+box.height/2,rect:box}});
    const left=stops[0],right=stops.at(-1),y=hitRect.top+hitRect.height/2;
    const hits=[Math.min(8,hitRect.width/4),hitRect.width/2,hitRect.width-Math.min(8,hitRect.width/4)].map(offset=>{
      const x=hitRect.left+offset,hit=document.elementFromPoint(x,y);
      return {x,y,reachable:!!hit&&(hit===field||field.contains(hit)),tag:hit?.tagName,
        testId:hit?.getAttribute('data-testid')??null}});
    return {present:true,role:field.getAttribute('role'),level:field.getAttribute('aria-valuetext'),
      value:Number(field.getAttribute('aria-valuenow')),minimum:Number(field.getAttribute('aria-valuemin')),
      maximum:Number(field.getAttribute('aria-valuemax')),disabled:field.getAttribute('aria-disabled')==='true',
      visible:field.checkVisibility({checkVisibilityCSS:true}),focused:document.activeElement===field,
      hitRect,hits,fieldTransform:fieldStyle.transform,fieldMatrix:matrix(fieldStyle.transform),
      cursor:fieldStyle.cursor,touchAction:fieldStyle.touchAction,trackTransform:trackStyle.transform,
      trackMatrix:matrix(trackStyle.transform),trackPointerEvents:trackStyle.pointerEvents,
      trackHidden:track.getAttribute('aria-hidden')==='true',trackRect:rect(track),stops,
      endpoints:left&&right?{left,right,deltaX:right.x-left.x,deltaY:right.y-left.y}:null,
      animating:track.getAnimations().some(animation=>animation.playState==='running'),
      motion:document.documentElement.dataset.motion,reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,
      viewport:{width:innerWidth,height:innerHeight}};
  })()`;
}

export async function measureReasoningSliderTilt(renderer, selector) {
  return renderer.evaluate(reasoningSliderTiltExpression(selector));
}

export async function assertReasoningSliderTilt(renderer, selector, waitFor, level, {
  baseline,
  angleTolerance = .2,
  rectTolerance = .75,
} = {}) {
  const expectedAngle = { low: -4.5, medium: 0, high: 4.5 }[level];
  assert.ok(Number.isFinite(expectedAngle), `Unknown reasoning level for tilt assertion: ${level}`);
  await waitFor(renderer, `(()=>{const probe=${reasoningSliderTiltExpression(selector)};
    return probe.present&&probe.level===${JSON.stringify(level)}&&!probe.animating&&
      Math.abs(probe.trackMatrix.angle-(${expectedAngle}))<=${angleTolerance};})()`, 5000);
  const observed = await measureReasoningSliderTilt(renderer, selector);
  const detail = JSON.stringify({ level, expectedAngle, observed });
  assert.equal(observed.role, "slider", detail);
  assert.equal(observed.level, level, detail);
  assert.equal(observed.value, { low: 0, medium: 1, high: 2 }[level], detail);
  assert.equal(observed.minimum, 0, detail);
  assert.equal(observed.maximum, 2, detail);
  assert.ok(observed.visible && !observed.disabled, detail);
  assert.equal(observed.trackHidden, true, detail);
  assert.equal(observed.trackPointerEvents, "none", detail);
  assert.ok(Math.abs(observed.trackMatrix.angle - expectedAngle) <= angleTolerance, detail);
  const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  for (const [component, expected] of Object.entries(identity))
    assert.ok(Math.abs(observed.fieldMatrix[component] - expected) < .001,
      `The role=slider hit target must stay untransformed: ${detail}`);
  assert.ok(observed.hits.every(hit => hit.reachable), `The fixed horizontal rail must remain reachable: ${detail}`);
  const box = observed.hitRect;
  assert.ok(box.width > 0 && box.height >= 16 && box.left >= -1 && box.top >= -1
    && box.right <= observed.viewport.width + 1 && box.bottom <= observed.viewport.height + 1, detail);
  assert.equal(observed.stops.length, 3, detail);
  const endpoints = observed.endpoints;
  assert.ok(endpoints?.deltaX > 0, `Actual endpoint stops must have a positive horizontal span: ${detail}`);
  const projectedY = endpoints.deltaX * Math.tan(expectedAngle * Math.PI / 180);
  assert.ok(Math.abs(endpoints.deltaY - projectedY) <= rectTolerance,
    `Actual left/right stop heights must follow the painted track: ${detail}`);
  if (expectedAngle === 0) assert.ok(Math.abs(endpoints.deltaY) <= rectTolerance, detail);
  else assert.equal(Math.sign(endpoints.deltaY), Math.sign(expectedAngle), detail);
  if (baseline) {
    for (const edge of ["left", "right", "top", "bottom", "width", "height"])
      assert.ok(Math.abs(box[edge] - baseline.hitRect[edge]) <= rectTolerance,
        `Changing the painted angle must not move the role=slider rectangle (${edge}): ${detail}`);
  }
  return { ...observed, expectedAngle, angleTolerance, rectTolerance };
}

/** A trusted, held drag crosses both intermediate levels and the track boundary. */
export async function dragReasoningSlider(renderer, selector, waitFor, expected, { whileHeld } = {}) {
  const input = `document.querySelector(${JSON.stringify(selector)})`;
  const hit = await renderer.evaluate(`(()=>{const field=${input},box=field.getBoundingClientRect();
    const y=box.top+box.height/2,left=box.left+8,right=box.right-8;
    return {left,right,y,reachable:field.contains(document.elementFromPoint(left,y)),
      visible:field.checkVisibility({checkVisibilityCSS:true}),disabled:field.matches(':disabled,[aria-disabled=true]')};})()`);
  assert.ok(hit.reachable && hit.visible && !hit.disabled && hit.right > hit.left, JSON.stringify(hit));
  const mouse = (type, x, buttons) => renderer.send("Input.dispatchMouseEvent", {
    type, x, y: hit.y, buttons, button: type === "mouseMoved" && !buttons ? "none" : "left",
    clickCount: type === "mouseMoved" ? 0 : 1,
  });
  await renderer.evaluate(`(()=>{const field=${input},controller=new AbortController();
    window.__reasoningDrag?.controller.abort();const events=[];window.__reasoningDrag={controller,events};
    for(const type of ['pointerdown','pointermove','pointerup','pointercancel'])document.addEventListener(type,event=>{
      if(type!=='pointermove'||event.buttons) events.push({type,trusted:event.isTrusted,buttons:event.buttons,
        onTrack:field.contains(event.target),value:field.getAttribute('aria-valuetext')});
    },{capture:true,signal:controller.signal});return true})()`);
  try {
    await mouse("mouseMoved", hit.left, 0);
    await sleep(1100);
    await mouse("mousePressed", hit.left, 1);
    // A press without a single move used to leave the user's renderer black.
    await sleep(1500);
    const held = await renderer.evaluate(`(()=>{const f=${input},events=window.__reasoningDrag.events;
      return {alive:!!f&&f.matches(':active')&&!!document.querySelector('.composer textarea'),
        down:events.filter(e=>e.type==='pointerdown'&&e.buttons===1&&e.trusted&&e.onTrack).length,
        moves:events.filter(e=>e.type==='pointermove'&&e.buttons===1).length,
        up:events.some(e=>e.type==='pointerup'||e.type==='pointercancel'),label:f?.getAttribute('aria-valuetext')}
    })()`);
    assert.ok(held.alive && held.down === 1 && held.moves === 0 && !held.up, JSON.stringify(held));
    await whileHeld?.(held);
    for (const fraction of [.16, .37, .64, .9, 1.12, .1, .5, 1]) {
      await sleep(48);
      await mouse("mouseMoved", hit.left + (hit.right - hit.left) * fraction, 1);
    }
    await mouse("mouseReleased", hit.right, 0);
    const trace = await renderer.evaluate("window.__reasoningDrag.events");
    assert.ok(trace.some(e => e.type === "pointerdown" && e.trusted && e.onTrack), JSON.stringify(trace));
    assert.ok(trace.some(e => e.type === "pointerup" && e.trusted && e.onTrack), JSON.stringify(trace));
    assert.ok(new Set(trace.filter(e => e.type === "pointermove" && e.buttons === 1 && e.trusted && e.onTrack)
      .map(e => e.value)).size >= 2, `A click is not a working drag: ${JSON.stringify(trace)}`);
    await waitFor(renderer, `${input}?.getAttribute('aria-valuetext')===${JSON.stringify(expected)} && Boolean(document.querySelector('.composer textarea'))`, 5000);
    return { hit, held, events: trace };
  } finally {
    await renderer.evaluate("window.__reasoningDrag?.controller.abort();delete window.__reasoningDrag;true").catch(() => {});
  }
}
