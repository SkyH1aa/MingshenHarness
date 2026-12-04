// Adapted from Inspira UI's ParticlesBg (MIT, rahulv.dev).
// Pinned source and license: THIRD_PARTY_NOTICES.md.

import {
  createOrbitBackdropMetrics,
  type OrbitScenePalette,
  readOrbitScenePalette,
} from "./orbit-background-scenes";
import type { FlowState } from "./orbit-flow-lifecycle";
import { createOrbitRenderPressure, subscribeOrbitFrames } from "./orbit-frame-clock";

export function createFieldParticle(width: number, height: number, random = Math.random) {
  return {
    x: random() * width,
    y: random() * height,
    radius: 1 + random() * 1.4,
    opacity: 0.48 + random() * 0.4,
    dx: (random() - 0.5) * 0.7,
    dy: (random() - 0.5) * 0.5,
    magnetism: 0.1 + random() * 4,
    translateX: 0,
    translateY: 0,
  };
}

export function mountWorkbenchParticles(canvas: HTMLCanvasElement, _history: boolean) {
  const { width, height } = canvas;
  const particles = Array.from({ length: 48 }, () => createFieldParticle(width, height));
  let ctx: CanvasRenderingContext2D | null = null;
  let state: FlowState = "paused";
  let mouseX = 0;
  let mouseY = 0;
  let pendingPointer = false;
  let pointerX = 0;
  let pointerY = 0;
  let boundsDirty = true;
  let left = 0;
  let top = 0;
  let displayWidth = 0;
  let displayHeight = 0;
  let disposed = false;
  let palette: OrbitScenePalette | undefined;
  let reduced = false;
  const pressure = createOrbitRenderPressure();
  const metrics = createOrbitBackdropMetrics(canvas, "particles");
  canvas.dataset.renderMode = "static";
  canvas.dataset.renderQuality = "static";
  canvas.dataset.frameBudget = "0";

  function trackPointer(event: PointerEvent) {
    if (state !== "running" || event.pointerType !== "mouse" || event.buttons) return;
    pointerX = event.clientX;
    pointerY = event.clientY;
    pendingPointer = true;
  }
  const invalidateBounds = () => {
    boundsDirty = true;
  };
  window.addEventListener("resize", invalidateBounds, { passive: true });

  function paintParticles(
    context: CanvasRenderingContext2D,
    colors: OrbitScenePalette,
    elapsedMs: number,
  ) {
    if (pendingPointer) {
      if (boundsDirty) {
        const rect = canvas.getBoundingClientRect();
        left = rect.left;
        top = rect.top;
        displayWidth = rect.width;
        displayHeight = rect.height;
        boundsDirty = false;
      }
      if (displayWidth && displayHeight) {
        mouseX = Math.max(-0.5, Math.min(0.5, (pointerX - left) / displayWidth - 0.5)) * width;
        mouseY = Math.max(-0.5, Math.min(0.5, (pointerY - top) / displayHeight - 0.5)) * height;
      }
      pendingPointer = false;
    }
    const movement = Math.min(250, elapsedMs) / 125;
    const attraction = 1 - Math.exp(-Math.min(250, elapsedMs) / 1436.667);
    context.clearRect(0, 0, width, height);
    const step = (state === "economy" ? 2 : 1) * (reduced ? 2 : 1);
    for (let index = 0; index < particles.length; index += step) {
      const p = particles[index];
      if (!p) continue;
      p.x = (p.x + p.dx * movement + width) % width;
      p.y = (p.y + p.dy * movement + height) % height;
      p.translateX += (mouseX / (50 / p.magnetism) - p.translateX) * attraction;
      p.translateY += (mouseY / (50 / p.magnetism) - p.translateY) * attraction;
      const x = p.x + p.translateX;
      const y = p.y + p.translateY;
      const edge = Math.min(x, width - x, y, height - y);
      context.globalAlpha = p.opacity * Math.max(0, Math.min(1, edge / 20));
      const color = p.magnetism < 2 ? colors.accent : colors.secondary;
      // Short local trails keep the reduced particle population legible.
      if (p.magnetism > 2.8) {
        context.strokeStyle = color;
        context.lineWidth = 0.85;
        context.globalAlpha *= 0.55;
        context.beginPath();
        context.moveTo(x - p.dx * 40, y - p.dy * 40);
        context.lineTo(x, y);
        context.stroke();
        context.globalAlpha /= 0.55;
      }
      context.fillStyle = color;
      context.beginPath();
      context.arc(x, y, p.radius, 0, Math.PI * 2);
      context.fill();
    }
    metrics.primitives = particles.length / step;
    metrics.vertices = metrics.primitives;
    context.globalAlpha = 1;
  }

  const paint = (now: number, elapsedMs: number, force = false) => {
    if (disposed || (state === "paused" && !force)) return;
    const started = performance.now();
    ctx ??= canvas.getContext("2d");
    if (!ctx) return;
    palette ??= readOrbitScenePalette();
    paintParticles(ctx, palette, elapsedMs);
    metrics.paints++;
    metrics.lastPaintAt = now;
    metrics.detail = reduced ? "reduced" : "standard";
    metrics.lastDrawDurationMs = Math.max(0, performance.now() - started);
    if (elapsedMs > 0) {
      metrics.lastFrameIntervalMs = elapsedMs;
      metrics.meanFrameIntervalMs = metrics.meanFrameIntervalMs
        ? metrics.meanFrameIntervalMs * 0.9 + elapsedMs * 0.1
        : elapsedMs;
      reduced = pressure.sample(elapsedMs, metrics.lastDrawDurationMs, metrics.framesPerSecond);
    }
  };
  const clock = subscribeOrbitFrames((now, elapsedMs) => paint(now, elapsedMs));
  const setState = (next: FlowState) => {
    if (disposed || next === state) return;
    state = next;
    reduced = false;
    pressure.reset();
    pendingPointer = false;
    metrics.lastFrameIntervalMs = 0;
    metrics.meanFrameIntervalMs = 0;
    metrics.framesPerSecond = next === "paused" ? 0 : next === "economy" ? 24 : 30;
    metrics.quality = next === "paused" ? "static" : next === "economy" ? "economy" : "full";
    canvas.dataset.frameBudget = String(metrics.framesPerSecond);
    canvas.dataset.renderMode = next === "paused" ? "static" : "animated";
    canvas.dataset.renderQuality = metrics.quality;
    window.removeEventListener("pointermove", trackPointer);
    if (next === "running") {
      window.addEventListener("pointermove", trackPointer, { passive: true });
    }
    clock.setRate(metrics.framesPerSecond);
  };
  const theme = new MutationObserver(() => {
    palette = undefined;
    paint(performance.now(), 0, true);
  });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  paint(performance.now(), 0, true);
  return {
    setState,
    dispose() {
      setState("paused");
      disposed = true;
      clock.dispose();
      window.removeEventListener("resize", invalidateBounds);
      metrics.disposed = true;
      theme.disconnect();
    },
  };
}
