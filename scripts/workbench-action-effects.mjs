import assert from "node:assert/strict";

const q = JSON.stringify;

export async function runWorkbenchActionEffects({
  renderer, capture, pointerClick, waitFor, sleep, setStaticBackground, closeSettings,
  power, phase, setStage, receipt,
}) {
  receipt.checks ??= [];
  receipt.boundaries ??= [
    "The existing New, model-configuration and starter actions retain their real handlers. Decorative effect state and SVG displacement maps are read from the naturally mounted controls without visual style injection.",
    "Real host power is recorded before a separately identified synthetic AC/nominal/full-budget case. Native power events are suppressed only inside the owned temporary experimental process and the original listeners are restored before normal exit; this is not a Windows power-switch test.",
    "PNG map dimensions, RGB displacement channels, CSS filter activation and natural hover screenshots establish an active bounded SVG refraction layer with combined visual feedback. Lens-only pixel contribution and physical optical accuracy are not certified.",
  ];
  const element = (selector) => `document.querySelector(${q(selector)})`;
  const click = (selector) => pointerClick(renderer, element(selector));

  async function hover(selector) {
    await renderer.send("Page.bringToFront");
    await waitFor(renderer, 'document.visibilityState==="visible"');
    const point = await renderer.evaluate(`(()=>{const target=${element(selector)},box=target.getBoundingClientRect();
      const x=box.left+box.width*.36,y=box.top+box.height*.52,hit=document.elementFromPoint(x,y);
      return{x,y,reachable:!!hit&&(target===hit||target.contains(hit))}})()`);
    assert.equal(point.reachable, true);
    await renderer.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none" });
  }

  async function state(selector) {
    return renderer.evaluate(`(()=>{const target=${element(selector)},effects=target.querySelector('.orbit-action-effects'),
      lens=effects.querySelector('.orbit-action-effects__lens'),filter=effects.querySelector('filter'),image=effects.querySelector('feImage'),
      lensStyle=getComputedStyle(lens),replacement=target.querySelector('.orbit-action__replacement');
      const layers=[...effects.querySelectorAll('span')].map(layer=>{const style=getComputedStyle(layer);return{
        className:layer.className,display:style.display,opacity:Number(style.opacity),transform:style.transform,
        animationName:style.animationName,duration:style.animationDuration,iterations:style.animationIterationCount}});
      const map=image.getAttribute('href');let dimensions=null;
      if(map?.startsWith('data:image/png;base64,')){const bytes=Uint8Array.from(atob(map.split(',')[1]),value=>value.charCodeAt(0));
        const view=new DataView(bytes.buffer);dimensions={width:view.getUint32(16),height:view.getUint32(20),pngBytes:bytes.length,
          rgbaBytes:view.getUint32(16)*view.getUint32(20)*4};}
      return{variant:target.dataset.orbitAction,enabled:!target.disabled,hovered:target.matches(':hover'),focusVisible:target.matches(':focus-visible'),
        visible:document.visibilityState,static:document.documentElement.dataset.orbitBackground,
        effectsAllowed:effects.dataset.effectsAllowed,ready:lens.dataset.glassReady,dimensions,
        filter:{id:filter.id,colorInterpolation:filter.getAttribute('color-interpolation-filters'),
          channels:[...effects.querySelectorAll('feDisplacementMap')].map(channel=>({in:channel.getAttribute('in'),in2:channel.getAttribute('in2'),
            x:channel.getAttribute('xChannelSelector'),y:channel.getAttribute('yChannelSelector'),scale:Number(channel.getAttribute('scale'))}))},
        lens:{display:lensStyle.display,filter:lensStyle.backdropFilter},layers,
        replacement:replacement?{text:replacement.textContent.trim(),opacity:Number(getComputedStyle(replacement).opacity),transform:getComputedStyle(replacement).transform}:null,
        animations:target.getAnimations({subtree:true}).map(animation=>({name:animation.animationName,playState:animation.playState,
          currentTime:animation.currentTime,timing:animation.effect.getComputedTiming()}))};})()`);
  }

  async function verifyStatic(selector) {
    await hover(selector);
    await sleep(250);
    const observed = await state(selector);
    assert.equal(observed.static, "static");
    assert.equal(observed.effectsAllowed, undefined);
    assert.equal(observed.ready, undefined);
    assert.equal(observed.lens.display, "none");
    assert.equal(observed.animations.some((animation) => animation.name?.startsWith("orbit-action-")), false);
    return observed;
  }

  async function verifyActive(selector, expectedAnimations, delay = 200) {
    await hover(phase === "launchpad" ? ".workspace-launchpad .workspace-home__title" : ".workspace-home__title");
    await waitFor(renderer, `${element(selector)}?.querySelector('.orbit-action-effects')?.dataset.effectsAllowed==='true'
      &&${element(selector)}?.querySelector('.orbit-action-effects__lens')?.dataset.glassReady==='true'`);
    const unhovered = await state(selector);
    assert.equal(unhovered.lens.display, "none");
    await hover(selector);
    await sleep(delay);
    const early = await state(selector);
    const prefix = `orbit-night-inspira-${early.variant}`;
    await capture(`${prefix}-active`);
    assert.equal(early.visible, "visible");
    assert.equal(early.hovered, true);
    assert.equal(early.effectsAllowed, "true");
    assert.equal(early.ready, "true");
    assert.equal(early.lens.display, "block");
    assert.ok(early.lens.filter.includes(early.filter.id), "The natural lens must use its own SVG filter");
    assert.equal(early.filter.colorInterpolation, "sRGB");
    assert.equal(early.filter.channels.length, 3);
    for (const channel of early.filter.channels) {
      assert.equal(channel.in, "SourceGraphic");
      assert.equal(channel.in2, "map");
      assert.equal(channel.x, "R");
      assert.equal(channel.y, "G");
      assert.ok(channel.scale > 0 && channel.scale <= 26);
    }
    assert.ok(early.dimensions.width > 0 && early.dimensions.width <= 512
      && early.dimensions.height > 0 && early.dimensions.height <= 192
      && early.dimensions.rgbaBytes <= 393216, "The actual generated PNG displacement map must remain bounded");
    for (const name of expectedAnimations) {
      const animation = early.animations.find((value) => value.name === name);
      assert.ok(animation && animation.playState === "running", `Missing natural ${name} animation: ${q(early)}`);
      assert.equal(animation.timing.iterations, 1, "Button effects must only run once");
    }
    await sleep(1300);
    const settled = await state(selector);
    await capture(`${prefix}-settled`);
    assert.equal(settled.animations.some((animation) => expectedAnimations.includes(animation.name) && animation.playState === "running"), false,
      "A button effect must stop while the pointer remains on the same button");
    return { selector, power, unhovered, early, settled };
  }

  if (phase === "launchpad") {
    const gradient = 'button[data-orbit-action="gradient"]';
    const interactive = 'button[data-orbit-action="interactive"]';
    setStage("Inspira real launchpad buttons: static gate");
    const staticGradient = await verifyStatic(gradient);
    const staticInteractive = await verifyStatic(interactive);
    await setStaticBackground(false);
    setStage("Inspira real launchpad GradientButton and bounded lens");
    const gradientCheck = await verifyActive(gradient, ["orbit-action-flash", "orbit-action-gradient"]);
    setStage("Inspira real provider button: expanding dot, label and finite glow");
    const interactiveCheck = await verifyActive(interactive, ["orbit-action-glow"]);
    assert.equal(interactiveCheck.settled.replacement.opacity, 1);
    assert.equal(interactiveCheck.settled.replacement.transform, "none");
    assert.ok(interactiveCheck.settled.replacement.text.length > 0);
    await click(interactive);
    await waitFor(renderer, 'document.querySelector(".settings-content__header h2")?.textContent.trim()==="供应商与模型"');
    await capture("orbit-night-inspira-provider-button-real-destination");
    await closeSettings();
    receipt.checks.push({ name: "launchpad-buttons", staticGradient, staticInteractive, gradientCheck, interactiveCheck, providerDestination: true });
    await setStaticBackground(true);
  } else {
    const shimmer = '.workspace-home__starters button[data-orbit-action="shimmer"]';
    setStage("Inspira real starter ShimmerButton: static gate");
    const staticShimmer = await verifyStatic(shimmer);
    const original = await renderer.evaluate('document.querySelector(".composer textarea").value');
    await setStaticBackground(false);
    setStage("Inspira real starter ShimmerButton: finite track and unsent draft");
    const active = await verifyActive(shimmer, ["orbit-action-flash", "orbit-action-shimmer-slide", "orbit-action-shimmer-spin"]);
    await click(shimmer);
    await waitFor(renderer, `document.querySelector('.composer textarea').value.length>${original.length}
      &&document.activeElement===document.querySelector('.composer textarea')`);
    const draft = await renderer.evaluate('document.querySelector(".composer textarea").value');
    assert.ok(draft.startsWith(original), "The shimmer starter must preserve existing draft content");
    receipt.checks.push({ name: "starter-shimmer", staticShimmer, active, original, draft, sent: false });
    await setStaticBackground(true);
  }
  return receipt;
}
