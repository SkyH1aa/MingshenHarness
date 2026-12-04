import assert from "node:assert/strict";
import { assertReasoningSliderTilt, dragReasoningSlider } from "./workbench-slider-drag.mjs";

const q = JSON.stringify;

export async function runWorkbenchInputEffects({
  resizeViewport,
  renderer, capture, pointerClick, waitFor, sleep, key, fixtureFile, setStage, receipt,
  clearDraft, setMedia, openSettings, closeSettings, reload, style,
}) {
  const sliderChecks = [];
  const uploadChecks = [];
  const placeholderChecks = [];
  Object.assign(receipt, { sliderChecks, uploadChecks, placeholderChecks, boundaries: [
    "Orbit's actual OptionWheel and Simple's retained BalanceSlider use the configured synthetic model's real discrete low/medium/high levels. Native pointer/keyboard input updates the selected session and is verified through persisted session reads and reload; no rendered value or session record is patched by the fixture. Styles switch through the existing visible settings/apply path and owned renderer rebinding. sliderChecks retains two entries, one per style, each containing its wide and compact observations.",
    "Attachment upload starts at the real visible product button. Chromium's native file-chooser event selects only a synthetic PNG under this fixture's owned temporary root; the existing attachment handler validates and displays it, and the normal Remove button clears it before continuing.",
    "No chat or image generation is sent. Sending-time vanish behavior belongs to the separate local-provider stream workflow and is not certified by these unsent drafts.",
    "Placeholder rotation is observed from the real empty selected session; input, attachment, reduced-motion and the visible motion-off setting restore its original native textarea placeholder. OS visibility, IME and real successful-send behavior remain separately scoped.",
  ] });
  const expression = (selector) => `document.querySelector(${q(selector)})`;
  const click = (selector) => pointerClick(renderer, expression(selector));
  const slider = '[data-testid="reasoning-balance-input"]';
  const sliderTrigger = '[data-testid="reasoning-balance-trigger"]';
  const sliderClosed = `${expression(sliderTrigger)}?.getAttribute('aria-expanded')==='false' && !${expression(slider)}`;
  const sliderClosedFocused = `${sliderClosed} && document.activeElement===${expression(sliderTrigger)}`;
  const wheel = '[data-testid="reasoning-option-wheel"]';
  const wheelTrigger = '[data-testid="reasoning-option-wheel-trigger"]';
  assert.equal(typeof style, "function", "Reasoning smoke requires the owned visible style-switch helper");

  async function selectedSession() {
    const id = await renderer.evaluate('document.querySelector(".session-row--selected")?.closest("[data-session-id]")?.dataset.sessionId');
    assert.ok(id, "Composer effects must operate on a real selected session");
    return renderer.evaluate(`window.mingshen.getSession(${q(id)})`);
  }

  async function sliderState() {
    const dom = await renderer.evaluate(`(()=>{const input=${expression(slider)},trigger=${expression(sliderTrigger)},entry=input??trigger,box=entry.getBoundingClientRect();
      const owner=input?.closest('[data-testid="reasoning-balance-slider"]');
      return{count:document.querySelectorAll(${q(slider)}).length,value:input&&Number(input.ariaValueNow),min:input&&Number(input.ariaValueMin),max:input&&Number(input.ariaValueMax),
        disabled:input?input.ariaDisabled==='true':trigger.disabled,visible:!!input?.getClientRects().length,role:input?.getAttribute('role'),
        checkVisibility:input?.checkVisibility({checkVisibilityCSS:true}),composerWidth:entry.closest('.composer')?.getBoundingClientRect().width,
        inMore:!!entry.closest('.composer-options'),moreHidden:entry.closest('.composer-options')?.hidden,
        compactMenu:!!trigger,compactOpen:trigger?.getAttribute('aria-expanded')==='true',
        compactSummaryVisible:!!trigger?.getClientRects().length,
        label:owner?.textContent.trim(),rect:{left:box.left,top:box.top,width:box.width,height:box.height},
        viewport:{width:innerWidth,height:innerHeight},overflow:document.documentElement.scrollWidth>innerWidth+1}})()`);
    return { ...dom, session: await selectedSession() };
  }

  async function persistedLevel(level) {
    await waitFor(renderer, `(async()=>{const id=document.querySelector('.session-row--selected')?.closest('[data-session-id]')?.dataset.sessionId;
      return !!id&&(await window.mingshen.getSession(id))?.reasoningLevel===${q(level)}})()`);
  }

  async function runSimpleSlider() {
  setStage("Simple BalanceSlider: wide native pointer and keyboard");
  await resizeViewport(1440, 900);
  await renderer.evaluate('window.dispatchEvent(new Event("resize"));true');
  await waitFor(renderer, `Boolean((${expression(slider)}??${expression(sliderTrigger)})?.getClientRects().length)`);
  const original = await sliderState();
  assert.equal(original.disabled, false);
  assert.equal(original.session.reasoningLevel, "medium", "The natural new-session fixture must start with an explicit restorable reasoning level");
  assert.equal(original.inMore, false, "Reasoning must retain its own direct visible entry");
  if (original.compactMenu) {
    assert.equal(original.compactSummaryVisible, true, "A width-constrained home composer must expose its actual thinking summary");
    if (!original.compactOpen) await click(sliderTrigger);
  }
  await waitFor(renderer, `Boolean(${expression(slider)}?.getClientRects().length)`);
  const opened = await sliderState();
  assert.equal(opened.visible, true);
  assert.equal(opened.count, 1);
  assert.equal(opened.role, "slider");
  assert.equal(opened.min, 0);
  assert.equal(opened.max, 2);
  const wideInitialTilt = await assertReasoningSliderTilt(renderer, slider, waitFor, "medium");
  const drag = await dragReasoningSlider(renderer, slider, waitFor, "high");
  await persistedLevel("high");
  const pointer = await sliderState();
  assert.equal(pointer.value, 2);
  const widePointerTilt = await assertReasoningSliderTilt(renderer, slider, waitFor, "high", { baseline: wideInitialTilt });
  await key("Home", "Home", 36);
  await persistedLevel("low");
  const home = await sliderState();
  assert.equal(home.value, 0);
  const wideLowTilt = await assertReasoningSliderTilt(renderer, slider, waitFor, "low", { baseline: wideInitialTilt });
  await key("ArrowRight", "ArrowRight", 39);
  await persistedLevel("medium");
  const arrow = await sliderState();
  assert.equal(arrow.value, 1);
  const wideMediumTilt = await assertReasoningSliderTilt(renderer, slider, waitFor, "medium", { baseline: wideInitialTilt });
  await key("End", "End", 35);
  await persistedLevel("high");
  const end = await sliderState();
  assert.equal(end.value, 2);
  assert.equal(end.overflow, false);
  const wideHighTilt = await assertReasoningSliderTilt(renderer, slider, waitFor, "high", { baseline: wideInitialTilt });
  const wideCheck = { name: "wide-continuous-drag", original, opened, drag, pointer, home, arrow, end,
    tilt: { initial: wideInitialTilt, pointer: widePointerTilt, low: wideLowTilt, medium: wideMediumTilt, high: wideHighTilt } };
  await capture("simple-night-inspira-reasoning-slider-wide");
  if (opened.compactMenu) {
    await key("Escape", "Escape", 27);
    await waitFor(renderer, sliderClosedFocused);
  }

  setStage("Simple BalanceSlider: visible compact entry and native focus");
  await resizeViewport(800, 600);
  await renderer.evaluate('window.dispatchEvent(new Event("resize"));true');
  await sleep(350);
  const compactHidden = await sliderState();
  assert.equal(compactHidden.count, 0);
  assert.equal(compactHidden.inMore, false, "Reasoning must not disappear into unrelated composer settings");
  assert.equal(compactHidden.compactMenu, true);
  assert.equal(compactHidden.compactSummaryVisible, true, "A compact composer must retain its visible thinking entry");
  assert.equal(compactHidden.visible, false, "The compact thinking entry expands its one actual slider on demand");
  await click(sliderTrigger);
  await waitFor(renderer, `Boolean(${expression(slider)}?.getClientRects().length)`);
  const compactDrag = await dragReasoningSlider(renderer, slider, waitFor, "high");
  await persistedLevel("high");
  const compactHighTilt = await assertReasoningSliderTilt(renderer, slider, waitFor, "high");
  await key("Home", "Home", 36);
  await persistedLevel("low");
  const compact = await sliderState();
  const compactLowTilt = await assertReasoningSliderTilt(renderer, slider, waitFor, "low", { baseline: compactHighTilt });
  assert.equal(compact.count, 1);
  assert.equal(compact.value, 0);
  assert.equal(compact.compactOpen, true);
  assert.equal(compact.overflow, false);
  assert.ok(compact.rect.left >= -1 && compact.rect.top >= -1
    && compact.rect.left + compact.rect.width <= compact.viewport.width + 1
    && compact.rect.top + compact.rect.height <= compact.viewport.height + 1,
  "The compact slider must remain inside the viewport");
  await capture("simple-night-inspira-reasoning-slider-compact");
  await key("ArrowRight", "ArrowRight", 39);
  await persistedLevel("medium");
  const compactMediumTilt = await assertReasoningSliderTilt(renderer, slider, waitFor, "medium", { baseline: compactHighTilt });
  const restore = { low: 0, medium: 1, high: 2 }[original.session.reasoningLevel];
  assert.ok(Number.isInteger(restore), "Do not replace an unset reasoning level with a fabricated default during restoration");
  await key("Home", "Home", 36);
  for (let index = 0; index < restore; index++) await key("ArrowRight", "ArrowRight", 39);
  await persistedLevel(["low", "medium", "high"][restore]);
  await key("Escape", "Escape", 27);
  await waitFor(renderer, sliderClosedFocused);
  const compactCheck = { name: "compact-direct-entry", collapsed: compactHidden, compact, drag: compactDrag,
    tilt: { high: compactHighTilt, low: compactLowTilt, medium: compactMediumTilt }, restored: await selectedSession() };
  await resizeViewport(1440, 900);
  await renderer.evaluate('window.dispatchEvent(new Event("resize"));true');
  await sleep(350);
  const footerEntry = await sliderState();
  if (footerEntry.compactMenu && !footerEntry.compactOpen) await click(sliderTrigger);
  await waitFor(renderer, `Boolean(${expression(slider)}?.getClientRects().length)`);
  const footer = await renderer.evaluate(`(()=>{const rect=element=>{const value=element.getBoundingClientRect();return{left:value.left,right:value.right,top:value.top,bottom:value.bottom,width:value.width,height:value.height}};
    const owner=document.querySelector('[data-testid=reasoning-balance-slider]'),send=document.querySelector('[data-testid=chat-composer-send]');
    const box=send.getBoundingClientRect(),hit=document.elementFromPoint(box.left+box.width/2,box.top+box.height/2);
    return{slider:rect(owner),send:rect(send),sendReachable:!!hit&&(send===hit||send.contains(hit)),overflow:document.documentElement.scrollWidth>innerWidth+1}})()`);
  assert.ok(footer.slider.height >= 44, "The balance slider must retain its full 44px control surface");
  assert.ok(footer.slider.right <= footer.send.left || footer.send.right <= footer.slider.left
    || footer.slider.bottom <= footer.send.top || footer.send.bottom <= footer.slider.top, "Reasoning and the critical send control may not overlap");
  assert.equal(footer.overflow, false);
  assert.equal(footer.sendReachable, true, "Simple reasoning must not cover the critical send control");
  compactCheck.footer = footer;
  if (footerEntry.compactMenu) {
    await click(slider);
    await key("Escape", "Escape", 27);
    await waitFor(renderer, sliderClosedFocused);
  }
  await reload(".workspace-home");
  await persistedLevel(original.session.reasoningLevel);
  const restored = await selectedSession();
  assert.equal(restored.id, original.session.id, "Reload must restore the same Simple session, not another session's choice");
  assert.equal(restored.status, "idle", "Changing reasoning must not submit or start a run");
  assert.equal(await renderer.evaluate(`document.querySelectorAll(${q(wheel)}).length`), 0, "Simple must retain BalanceSlider, not the Orbit wheel");
  return { name: "simple-balance-slider", style: "simple", wide: wideCheck, compact: compactCheck, restored };
  }

  async function wheelState() {
    const dom = await renderer.evaluate(`(()=>{const input=${expression(wheel)},trigger=${expression(wheelTrigger)},entry=trigger??input;
      const rect=element=>{if(!element)return null;const box=element.getBoundingClientRect();return{left:box.left,right:box.right,top:box.top,bottom:box.bottom,width:box.width,height:box.height}};
      const options=input?[...input.querySelectorAll('[role=option]')]:[],panel=input?.closest('.reasoning-wheel-panel');
      return{style:document.documentElement.dataset.interfaceStyle,count:document.querySelectorAll(${q(wheel)}).length,
        sliderCount:document.querySelectorAll(${q(slider)}).length,triggerCount:document.querySelectorAll(${q(wheelTrigger)}).length,
        value:input?Number(input.dataset.wheelIndex):null,state:input?.dataset.wheelState,role:input?.getAttribute('role'),
        label:input?.getAttribute('aria-label'),disabled:input?.getAttribute('aria-disabled'),tabIndex:input?.tabIndex,
        focused:document.activeElement===input,active:input?.getAttribute('aria-activedescendant'),
        options:options.map(option=>({id:option.id,text:option.textContent.trim(),selected:option.getAttribute('aria-selected')})),
        visible:!!input?.getClientRects().length&&input.checkVisibility({checkVisibilityCSS:true}),
        inMore:!!entry?.closest('.composer-options'),triggerVisible:!!trigger?.getClientRects().length&&trigger.checkVisibility({checkVisibilityCSS:true}),
        expanded:trigger?.getAttribute('aria-expanded'),triggerFocused:document.activeElement===trigger,
        portal:!!panel&&panel.parentElement===document.body,rect:rect(input),panel:rect(panel),
        composerWidth:document.querySelector('.composer')?.getBoundingClientRect().width,
        viewport:{width:innerWidth,height:innerHeight},overflow:document.documentElement.scrollWidth>innerWidth+1}})()`);
    return { ...dom, session: await selectedSession() };
  }

  function assertWheel(state, expected) {
    assert.equal(state.style, "orbit");
    assert.equal(state.count, 1, "Exactly one real Orbit wheel may be mounted");
    assert.equal(state.sliderCount, 0, "Orbit must not retain a second hidden BalanceSlider");
    assert.equal(state.role, "listbox");
    assert.ok(state.label?.length, "The real reasoning listbox must retain its accessible name");
    assert.equal(state.disabled, "false");
    assert.equal(state.tabIndex, 0);
    assert.equal(state.visible, true);
    assert.equal(state.inMore, false, "Reasoning must retain its own direct visible entry");
    assert.equal(state.value, expected);
    assert.deepEqual(state.options.map(option => option.text), ["low", "medium", "high"], "Only configured model levels may be presented");
    assert.deepEqual(state.options.map(option => option.selected), [0, 1, 2].map(index => String(index === expected)));
    assert.equal(state.active, state.options[expected].id, "Active-descendant semantics must match the persisted selection");
    assert.equal(state.session.reasoningLevel, ["low", "medium", "high"][expected]);
    assert.equal(state.overflow, false);
  }

  async function openWheel() {
    if (await renderer.evaluate(`Boolean(${expression(wheelTrigger)})`)) {
      await click(wheelTrigger);
      await waitFor(renderer, `${expression(wheelTrigger)}?.getAttribute('aria-expanded')==='true'&&document.activeElement===${expression(wheel)}`);
    }
    await waitFor(renderer, `Boolean(${expression(wheel)}?.getClientRects().length)&&${expression(wheel)}.checkVisibility({checkVisibilityCSS:true})`);
  }

  async function closeWheel() {
    await key("Escape", "Escape", 27);
    await waitFor(renderer, `${expression(wheelTrigger)}?.getAttribute('aria-expanded')==='false'&&!${expression(wheel)}&&document.activeElement===${expression(wheelTrigger)}`);
  }

  async function reasoningFooter(selector) {
    const footer = await renderer.evaluate(`(()=>{const owner=${expression(selector)},send=document.querySelector('[data-testid=chat-composer-send]');
      const rect=element=>{const box=element.getBoundingClientRect();return{left:box.left,right:box.right,top:box.top,bottom:box.bottom,width:box.width,height:box.height}};
      if(!owner||!send)return{present:false};const a=rect(owner),b=rect(send),hit=document.elementFromPoint(b.left+b.width/2,b.top+b.height/2);
      return{present:true,control:a,send:b,sendReachable:!!hit&&(send===hit||send.contains(hit)),
        viewport:{width:innerWidth,height:innerHeight},overflow:document.documentElement.scrollWidth>innerWidth+1}})()`);
    assert.equal(footer.present, true, "Reasoning and critical send controls must both be present");
    assert.ok(footer.control.width > 0 && footer.control.height >= (selector === wheel ? 44 : 36), "The actual reasoning entry must retain its full control surface");
    assert.ok(footer.send.width > 0 && footer.send.height > 0);
    assert.equal(footer.sendReachable, true, "Neither the wheel nor its decoration may cover the critical send control");
    assert.ok(footer.control.right <= footer.send.left || footer.send.right <= footer.control.left
      || footer.control.bottom <= footer.send.top || footer.send.bottom <= footer.control.top, "Reasoning and send must not overlap");
    for (const box of [footer.control, footer.send]) {
      assert.ok(box.left >= -1 && box.top >= -1 && box.right <= footer.viewport.width + 1
        && box.bottom <= footer.viewport.height + 1, "Reasoning and send must remain inside the viewport");
    }
    assert.equal(footer.overflow, false);
    return footer;
  }

  async function runOrbitWheel() {
    setStage("Orbit OptionWheel: real pointer drag and Home/Arrow/End persistence");
    await resizeViewport(1440, 900);
    await renderer.evaluate('window.dispatchEvent(new Event("resize"));true');
    await waitFor(renderer, `Boolean(${expression(wheel)}||${expression(wheelTrigger)})`);
    const original = await wheelState();
    assert.equal(original.session.reasoningLevel, "medium", "Use the fixture's explicit restorable reasoning level");
    await openWheel();
    await waitFor(renderer, `${expression(wheel)}?.dataset.wheelState==='settled'`);
    const opened = await wheelState();
    assertWheel(opened, 1);
    const point = await renderer.evaluate(`(()=>{const target=${expression(wheel)},box=target.getBoundingClientRect(),
      x=box.left+box.width*.75,y=box.top+box.height/2,hit=document.elementFromPoint(x,y);
      return{x,y,reachable:!!hit&&(target===hit||target.contains(hit)),hit:hit?.tagName,hitClass:hit?.className}})()`);
    assert.equal(point.reachable, true, "The actual wheel must receive its native pointer gesture");
    await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none" });
    await renderer.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1 });
    await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y - 6, button: "left", buttons: 1 });
    await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y - 25, button: "left", buttons: 1 });
    await renderer.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y - 25, button: "left", buttons: 0, clickCount: 1 });
    await persistedLevel("high");
    const pointer = await wheelState();
    assertWheel(pointer, 2);
    assert.equal(pointer.focused, true);
    await key("Home", "Home", 36);
    await persistedLevel("low");
    const home = await wheelState();
    assertWheel(home, 0);
    await key("ArrowRight", "ArrowRight", 39);
    await persistedLevel("medium");
    const arrow = await wheelState();
    assertWheel(arrow, 1);
    await key("End", "End", 35);
    await persistedLevel("high");
    const end = await wheelState();
    assertWheel(end, 2);
    await capture("orbit-night-react-bits-reasoning-wheel-wide");
    if (opened.triggerCount) await closeWheel();
    const wideFooter = await reasoningFooter(opened.triggerCount ? wheelTrigger : wheel);

    setStage("Orbit OptionWheel: compact portal, blur, native focus and restoration");
    await resizeViewport(800, 600);
    await renderer.evaluate('window.dispatchEvent(new Event("resize"));true');
    await waitFor(renderer, `${expression(wheelTrigger)}?.getAttribute('aria-expanded')==='false'&&!${expression(wheel)}`);
    const collapsed = await wheelState();
    assert.equal(collapsed.triggerCount, 1, "Narrow Orbit must expose exactly one direct reasoning trigger");
    assert.equal(collapsed.triggerVisible, true);
    assert.equal(collapsed.inMore, false);
    assert.equal(collapsed.count, 0, "The closed compact entry must not leave a duplicate hidden listbox");
    assert.equal(collapsed.sliderCount, 0);
    const compactFooter = await reasoningFooter(wheelTrigger);
    await openWheel();
    const compactOpened = await wheelState();
    assertWheel(compactOpened, 2);
    assert.equal(compactOpened.portal, true, "The narrow wheel must use the real unclipped document-body portal");
    assert.equal(compactOpened.focused, true, "Opening the compact wheel must move native focus to its listbox");
    assert.equal(compactOpened.expanded, "true");
    const compactOpenFooter = await reasoningFooter(wheelTrigger);
    for (const box of [compactOpened.rect, compactOpened.panel]) {
      assert.ok(box && box.left >= -1 && box.top >= -1 && box.right <= compactOpened.viewport.width + 1
        && box.bottom <= compactOpened.viewport.height + 1, "The compact wheel and panel must remain inside the viewport");
    }
    await key("Home", "Home", 36);
    await persistedLevel("low");
    const compactHome = await wheelState();
    assertWheel(compactHome, 0);
    await key("ArrowDown", "ArrowDown", 40);
    await persistedLevel("medium");
    const compact = await wheelState();
    assertWheel(compact, 1);
    await capture("orbit-night-react-bits-reasoning-wheel-compact");
    const blurPoint = await renderer.evaluate(`(()=>{const target=document.querySelector('[data-testid=chat-composer-input]'),box=target.getBoundingClientRect(),
      x=box.left+Math.min(16,box.width/4),y=box.top+Math.min(16,box.height/2),hit=document.elementFromPoint(x,y);
      return{x,y,reachable:hit===target,hit:hit?.tagName,hitClass:hit?.className}})()`);
    assert.equal(blurPoint.reachable, true, "The real textarea must remain reachable while the narrow wheel is open");
    await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: blurPoint.x, y: blurPoint.y, button: "none" });
    await renderer.send("Input.dispatchMouseEvent", { type: "mousePressed", x: blurPoint.x, y: blurPoint.y, button: "left", buttons: 1, clickCount: 1 });
    await renderer.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: blurPoint.x, y: blurPoint.y, button: "left", buttons: 0, clickCount: 1 });
    await waitFor(renderer, `!${expression(wheel)}&&${expression(wheelTrigger)}?.getAttribute('aria-expanded')==='false'&&document.activeElement===document.querySelector('[data-testid=chat-composer-input]')`);
    await persistedLevel("medium");
    const blurred = await wheelState();
    assert.equal(blurred.session.id, original.session.id);
    await openWheel();
    const reopened = await wheelState();
    assertWheel(reopened, 1);
    await key("Enter", "Enter", 13);
    await waitFor(renderer, `${expression(wheelTrigger)}?.getAttribute('aria-expanded')==='false'&&!${expression(wheel)}&&document.activeElement===${expression(wheelTrigger)}`);
    await persistedLevel("medium");
    const entered = await selectedSession();
    assert.equal(entered.id, original.session.id);
    assert.equal(entered.status, "idle", "Enter on the wheel must close it, not send the composer");
    await openWheel();
    const restore = { low: 0, medium: 1, high: 2 }[original.session.reasoningLevel];
    assert.ok(Number.isInteger(restore), "Do not manufacture a fallback reasoning level during restoration");
    await key("Home", "Home", 36);
    for (let index = 0; index < restore; index++) await key("ArrowRight", "ArrowRight", 39);
    await persistedLevel(original.session.reasoningLevel);
    await closeWheel();
    await resizeViewport(1440, 900);
    await renderer.evaluate('window.dispatchEvent(new Event("resize"));true');
    await reload(".workspace-home");
    await persistedLevel(original.session.reasoningLevel);
    const restored = await selectedSession();
    assert.equal(restored.id, original.session.id, "Reload must preserve the exact Orbit session choice");
    assert.equal(restored.status, "idle", "Reasoning input and Enter/Escape must not submit a conversation");
    await openWheel();
    const reloaded = await wheelState();
    assertWheel(reloaded, restore);
    if (reloaded.triggerCount) await closeWheel();
    return { name: "orbit-option-wheel", style: "orbit", wide: { original, opened, point, pointer, home, arrow, end, footer: wideFooter },
      compact: { collapsed, opened: compactOpened, home: compactHome, compact, blurPoint, blurred, reopened, entered, footer: compactFooter, openFooter: compactOpenFooter }, restored, reloaded };
  }

  await style("orbit", ".workspace-home");
  sliderChecks.push(await runOrbitWheel());
  await style("simple", ".workspace-home");
  sliderChecks.push(await runSimpleSlider());
  await style("orbit", ".workspace-home");
  assert.equal(sliderChecks.length, 2, "Keep the caller's two-entry reasoning receipt contract");

  async function placeholderState() {
    return renderer.evaluate(`(()=>{const layer=document.querySelector('[data-testid=composer-placeholder]'),field=document.querySelector('[data-testid=chat-composer-input]');
      return{hidden:layer.hidden,display:getComputedStyle(layer).display,text:layer.textContent,index:layer.dataset.placeholderIndex,cycle:field.dataset.placeholderCycle,
        stepCount:layer.querySelectorAll('.composer-placeholder__steps>i').length,activeSteps:layer.querySelectorAll('.composer-placeholder__steps>i[data-active=true]').length,
        value:field.value,nativeText:field.placeholder,nativeColor:getComputedStyle(field,'::placeholder').color,
        nativeOpacity:Number(getComputedStyle(field,'::placeholder').opacity),sameField:window.__materialInputField===field,
        motion:document.documentElement.dataset.motion,visibility:document.visibilityState,changes:window.__materialPlaceholderChanges??[]}})()`);
  }

  async function assertNativePlaceholder(name) {
    await waitFor(renderer, 'document.querySelector("[data-testid=composer-placeholder]")?.hidden===true&&document.querySelector("[data-testid=chat-composer-input]")?.dataset.placeholderCycle===undefined');
    const observed = await placeholderState();
    assert.equal(observed.sameField, true, "Effects must not replace the original composer textarea");
    assert.ok(observed.nativeText.length > 0);
    assert.notEqual(observed.nativeColor, "rgba(0, 0, 0, 0)");
    assert.ok(observed.nativeOpacity > 0, "The idle native hint must become visible when the overlay leaves");
    placeholderChecks.push({ name, observed });
    return observed;
  }

  setStage("Inspira placeholder: one real finite suggestion cycle");
  await clearDraft();
  await reload(".workspace-home");
  await renderer.evaluate(`(()=>{window.__materialInputField=document.querySelector('[data-testid=chat-composer-input]');
    const layer=document.querySelector('[data-testid=composer-placeholder]');window.__materialPlaceholderChanges=[];
    window.__materialPlaceholderObserver?.disconnect();window.__materialPlaceholderObserver=new MutationObserver(records=>{
      if(records.some(record=>record.attributeName==='data-placeholder-index'))window.__materialPlaceholderChanges.push({at:performance.now(),index:layer.dataset.placeholderIndex,text:layer.textContent})});
    window.__materialPlaceholderObserver.observe(layer,{attributes:true,attributeFilter:['data-placeholder-index']});return true})()`);
  await waitFor(renderer, 'document.querySelector("[data-testid=composer-placeholder]")?.hidden===false');
  const firstPlaceholder = await placeholderState();
  assert.equal(firstPlaceholder.index, "0", "A fresh empty composer must immediately show its first real suggested prompt");
  assert.notEqual(firstPlaceholder.text, firstPlaceholder.nativeText, "The first suggestion must be visibly distinguishable from the ordinary native placeholder");
  assert.equal(firstPlaceholder.stepCount, 4);
  assert.equal(firstPlaceholder.activeSteps, 1);
  assert.equal(firstPlaceholder.nativeOpacity, 0, "Only the rotating question may paint inside the empty field");
  await waitFor(renderer, 'window.__materialPlaceholderChanges?.some(change=>change.index==="1")', 6000);
  await capture("orbit-night-inspira-placeholder-next-prompt");
  await waitFor(renderer, 'window.__materialPlaceholderChanges?.length===4&&document.querySelector("[data-testid=composer-placeholder]")?.dataset.placeholderIndex==="0"', 20000);
  const completedCycle = await placeholderState();
  assert.equal(completedCycle.nativeOpacity, 0);
  assert.deepEqual(completedCycle.changes.map(change => change.index), ["1", "2", "3", "0"]);
  await sleep(4500);
  const settledCycle = await placeholderState();
  assert.deepEqual(settledCycle.changes, completedCycle.changes, "After one cycle the idle placeholder must leave no continuing rotation");
  placeholderChecks.push({ name: "one-finite-cycle", first: firstPlaceholder, completed: completedCycle, settled: settledCycle });
  await click('[data-testid=chat-composer-input]');
  await renderer.send("Input.insertText", { text: "Natural placeholder input fixture" });
  await assertNativePlaceholder("input-yields-to-native-field");
  await clearDraft();
  await waitFor(renderer, 'document.querySelector("[data-testid=composer-placeholder]")?.hidden===false');
  await setMedia([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await assertNativePlaceholder("reduced-motion");
  await capture("orbit-night-inspira-placeholder-reduced-motion");
  await setMedia([]);
  await waitFor(renderer, 'document.querySelector("[data-testid=composer-placeholder]")?.hidden===false');
  await openSettings();
  const motion = `[...document.querySelectorAll('.settings-row')].find(row=>row.querySelector('span')?.textContent.trim()==='动态效果')?.querySelector('select')`;
  await clickExpression(motion);
  await key("End", "End", 35);
  await key("Enter", "Enter", 13);
  await waitFor(renderer, '(async()=>document.documentElement.dataset.motion==="off"&&(await window.mingshen.getUiPreferences()).motion==="off")()');
  await closeSettings();
  await assertNativePlaceholder("visible-motion-off-preference");
  await openSettings();
  await clickExpression(motion);
  await key("Home", "Home", 36);
  await key("Enter", "Enter", 13);
  await waitFor(renderer, '(async()=>document.documentElement.dataset.motion==="system"&&(await window.mingshen.getUiPreferences()).motion==="system")()');
  await closeSettings();
  await waitFor(renderer, 'document.querySelector("[data-testid=composer-placeholder]")?.hidden===false');

  async function clickExpression(value) {
    return pointerClick(renderer, value);
  }

  setStage("Inspira attachment button: native chooser and unsent draft removal");
  const mode = await renderer.evaluate('document.querySelector(".chat-view")?.dataset.agentMode');
  const direct = mode === "chat";
  const trigger = direct ? '[data-testid="chat-attachments"]' : '[data-testid="composer-file-upload"]';
  await waitFor(renderer, `Boolean(${expression(trigger)}?.getClientRects().length)`);
  assert.equal(await renderer.evaluate(`document.querySelectorAll(${q(trigger)}).length`), 1, "Upload must have one natural primary entry");
  assert.equal(await renderer.evaluate(`!!${expression(trigger)}.closest('.composer__footer')`), true, "The actual upload entry must be visible directly in the composer, without opening capabilities");
  assert.equal(await renderer.evaluate('document.querySelectorAll(".draft-attachment").length'), 0);
  const uploadGeometry = await renderer.evaluate(`(()=>{const target=${expression(trigger)},r=target.getBoundingClientRect(),copy=target.querySelector('.composer-file-upload__copy'),paper=target.querySelector('.composer-upload-glyph__paper');
    return{width:r.width,height:r.height,left:r.left,right:r.right,top:r.top,bottom:r.bottom,textFits:target.scrollWidth<=target.clientWidth+1,
      copyFits:!copy||copy.scrollWidth<=copy.clientWidth+1,paper:paper?getComputedStyle(paper).transform:null,viewport:{width:innerWidth,height:innerHeight}}})()`);
  assert.equal(uploadGeometry.textFits, true);
  assert.equal(uploadGeometry.copyFits, true);
  assert.ok(uploadGeometry.left>=-1&&uploadGeometry.right<=uploadGeometry.viewport.width+1
    &&uploadGeometry.top>=-1&&uploadGeometry.bottom<=uploadGeometry.viewport.height+1, "The visible upload control and its copy must fit inside the viewport");
  const uploadPoint = {x:uploadGeometry.left+uploadGeometry.width*.5,y:uploadGeometry.top+uploadGeometry.height*.5};
  await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...uploadPoint, button: "none" });
  await sleep(500);
  const uploadedHover = await renderer.evaluate(`(()=>{const target=${expression(trigger)},paper=target.querySelector('.composer-upload-glyph__paper');return{hovered:target.matches(':hover'),paper:paper?getComputedStyle(paper).transform:null}})()`);
  assert.equal(uploadedHover.hovered, true);
  assert.notEqual(uploadedHover.paper, null);
  assert.notEqual(uploadedHover.paper, "none", "The real file tile must lift on an allowed natural hover");
  await capture("orbit-night-inspira-upload-hover");
  await renderer.send("Page.setInterceptFileChooserDialog", { enabled: true });
  try {
    const pending = renderer.waitEvent("Page.fileChooserOpened");
    void pending.catch(() => {});
    await click(trigger);
    const chooser = await pending;
    assert.equal(chooser.mode, "selectMultiple");
    assert.ok(Number.isInteger(chooser.backendNodeId) && chooser.backendNodeId > 0);
    await renderer.send("DOM.setFileInputFiles", { files: [fixtureFile], backendNodeId: chooser.backendNodeId });
    await waitFor(renderer, 'document.querySelectorAll(".draft-attachment").length===1');
    const attached = await renderer.evaluate(`({name:document.querySelector(".draft-attachment strong")?.textContent,
      text:document.querySelector(".draft-attachment")?.textContent.trim(),
      invalid:!!document.querySelector(".draft-attachment--incompatible"),
      composerReady:!!document.querySelector(".composer textarea"),inputCleared:[...document.querySelectorAll("input[type=file]")].every(input=>input.value==="")})`);
    assert.ok(attached.name?.endsWith(".png"));
    assert.equal(attached.invalid, false, "The configured image-capable model must accept the synthetic PNG");
    assert.equal(attached.composerReady, true);
    assert.equal(attached.inputCleared, true);
    await assertNativePlaceholder("attachment-yields-to-native-field");
    await capture("orbit-night-inspira-native-upload-draft");
    await click(".draft-attachment button");
    await waitFor(renderer, 'document.querySelectorAll(".draft-attachment").length===0');
    uploadChecks.push({ mode, trigger, fixtureFile, chooser, attached, uploadGeometry, uploadedHover, removed: true });
  } finally {
    await renderer.send("Page.setInterceptFileChooserDialog", { enabled: false });
  }
  await renderer.evaluate('window.__materialPlaceholderObserver?.disconnect();delete window.__materialPlaceholderObserver;true');
  await waitFor(renderer, 'document.querySelector("[data-testid=composer-placeholder]")?.hidden===false');
  return receipt;
}
