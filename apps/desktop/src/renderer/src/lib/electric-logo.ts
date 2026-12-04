/*
 * Raster coverage, edge sampling and short bowed arcs adapted from React Bits
 * ElectricLogo.tsx, f6ca0448b525380bf8ee724df0dbe368cf3aaaac (David Haz).
 * MIT + Commons Clause. See THIRD_PARTY_NOTICES.md.
 * A bounded Canvas2D outline replaces upstream OGL/SDF shaders for startup;
 * the original local atom image remains the always-visible product identity.
 */
import { mountOrbitFlow } from "./orbit-flow-lifecycle";

export const ELECTRIC_LOGO_RASTER = 144;
export const ELECTRIC_LOGO_FRAME_MS = 1000 / 24;
export const ELECTRIC_LOGO_MAX_DURATION_MS = 5_000;

export interface ElectricLogoTrace {
  width: number;
  height: number;
  edges: readonly { x: number; y: number }[];
  mask: Uint8ClampedArray<ArrayBuffer>;
}

export function traceElectricLogo(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): ElectricLogoTrace | null {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 2 ||
    height < 2 ||
    width > ELECTRIC_LOGO_RASTER ||
    height > ELECTRIC_LOGO_RASTER ||
    data.length !== width * height * 4
  )
    return null;
  const coverage = new Float32Array(width * height);
  let clear = 0;
  for (let index = 0; index < coverage.length; index++)
    if ((data[index * 4 + 3] ?? 0) < 250) clear++;
  // Upstream also supports opaque artwork by distinguishing it from its border.
  let red = 0;
  let green = 0;
  let blue = 0;
  let samples = 0;
  if (clear <= coverage.length * 0.01) {
    const sample = (index: number) => {
      red += data[index * 4] ?? 0;
      green += data[index * 4 + 1] ?? 0;
      blue += data[index * 4 + 2] ?? 0;
      samples++;
    };
    for (let x = 0; x < width; x++) {
      sample(x);
      sample((height - 1) * width + x);
    }
    for (let y = 0; y < height; y++) {
      sample(y * width);
      sample(y * width + width - 1);
    }
    red /= samples;
    green /= samples;
    blue /= samples;
  }
  for (let index = 0; index < coverage.length; index++) {
    const difference = Math.max(
      Math.abs((data[index * 4] ?? 0) - red),
      Math.abs((data[index * 4 + 1] ?? 0) - green),
      Math.abs((data[index * 4 + 2] ?? 0) - blue),
    );
    coverage[index] =
      clear > coverage.length * 0.01
        ? (data[index * 4 + 3] ?? 0) / 255
        : Math.min(1, Math.max(0, (difference - 24) / 48));
  }
  const mask = new Uint8ClampedArray(data.length);
  const points: { x: number; y: number }[] = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const index = y * width + x;
      if ((coverage[index] ?? 0) < 0.1) continue;
      const edge =
        (coverage[index] ?? 0) -
        Math.min(
          coverage[index - 1] ?? 0,
          coverage[index + 1] ?? 0,
          coverage[index - width] ?? 0,
          coverage[index + width] ?? 0,
        );
      if (edge <= 0.04) continue;
      mask.set([255, 255, 255, Math.round(Math.min(1, edge * 1.8) * 255)], index * 4);
      points.push({ x: x + 0.5, y: y + 0.5 });
    }
  }
  if (points.length < 2) return null;
  const stride = Math.max(1, Math.ceil(points.length / 384));
  return { width, height, mask, edges: points.filter((_, index) => index % stride === 0) };
}

const randomAt = (seed: number) => {
  const value = Math.sin(seed * 127.1 + 311.7) * 43_758.5453;
  return value - Math.floor(value);
};

export function electricArc(trace: ElectricLogoTrace, seed: number, time: number) {
  const size = Math.max(trace.width, trace.height);
  const start = trace.edges[Math.floor(randomAt(seed) * trace.edges.length)];
  if (!start) return null;
  for (let attempt = 0; attempt < 24; attempt++) {
    const end = trace.edges[Math.floor(randomAt(seed + attempt + 1) * trace.edges.length)];
    if (!end) continue;
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    if (length < size * 0.08 || length > size * 0.3) continue;
    const normal = { x: -(end.y - start.y) / length, y: (end.x - start.x) / length };
    const midpoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
    const outward =
      (midpoint.x - trace.width / 2) * normal.x + (midpoint.y - trace.height / 2) * normal.y;
    const bow = length * (0.2 + randomAt(seed + 63) * 0.3) * (outward < 0 ? -1 : 1);
    return Array.from({ length: 13 }, (_, index) => {
      const progress = index / 12;
      let jag = 0;
      let wave = Math.max(length * 0.3, 14);
      let weight = 0.7 + length * 0.035;
      for (let octave = 0; octave < 3; octave++) {
        jag += Math.sin((progress * length) / wave + seed + time * (1.4 + octave * 1.1)) * weight;
        wave *= 0.42;
        weight *= 0.4;
      }
      const offset = (bow + jag) * Math.sin(Math.PI * progress);
      return {
        x: start.x + (end.x - start.x) * progress + normal.x * offset,
        y: start.y + (end.y - start.y) * progress + normal.y * offset,
      };
    });
  }
  return null;
}

export function mountElectricLogo(element: HTMLElement, canvas: HTMLCanvasElement, src: string) {
  let disposed = false;
  let eligible = false;
  let frame = 0;
  let lastPaint = -Infinity;
  let startedAt: number | null = null;
  let trace: ElectricLogoTrace | null = null;
  let mask: HTMLCanvasElement | null = null;
  let image: HTMLImageElement | null = null;
  let pendingFrame = 0;
  const context = canvas.getContext("2d", { alpha: true });
  if (!context) return () => undefined;
  canvas.width = ELECTRIC_LOGO_RASTER;
  canvas.height = ELECTRIC_LOGO_RASTER;
  const cancel = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };
  const stop = (reason: string) => {
    cancel();
    context.clearRect(0, 0, canvas.width, canvas.height);
    element.dataset.electricState = reason;
  };
  const paint = (now: number) => {
    frame = 0;
    if (disposed || !eligible || !trace || !mask) return;
    if (startedAt === null) startedAt = now;
    if (now - startedAt >= ELECTRIC_LOGO_MAX_DURATION_MS) {
      stop("settled");
      return;
    }
    if (now - lastPaint >= ELECTRIC_LOGO_FRAME_MS) {
      lastPaint = now;
      const time = (now - startedAt) / 1000;
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.save();
      context.globalCompositeOperation = "lighter";
      context.shadowColor = "#71eddd";
      context.shadowBlur = 7;
      context.globalAlpha = 0.45 + Math.sin(time * 7.1) * 0.12;
      context.drawImage(mask, Math.sin(time * 6.2) * 0.6, Math.cos(time * 4.7) * 0.6);
      for (let index = 0; index < 3; index++) {
        const cycle = time * (1.25 + index * 0.17) + index * 0.31;
        const age = cycle - Math.floor(cycle);
        const points = electricArc(trace, index * 71 + Math.floor(cycle) * 17, time);
        if (!points || age > 0.72) continue;
        context.globalAlpha = Math.sin((Math.PI * age) / 0.72) * 0.95;
        context.strokeStyle = index === 1 ? "#c3b6ff" : "#b9fff4";
        context.lineWidth = 0.8;
        context.beginPath();
        points.forEach((point, pointIndex) => {
          if (pointIndex === 0) context.moveTo(point.x, point.y);
          else context.lineTo(point.x, point.y);
        });
        context.stroke();
      }
      context.restore();
      element.dataset.electricDraws = String(Number(element.dataset.electricDraws ?? 0) + 1);
    }
    frame = requestAnimationFrame(paint);
  };
  const load = () => {
    if (image || disposed) return;
    image = new Image();
    image.decoding = "async";
    image.onload = () => {
      if (disposed || !image || !eligible) {
        image = null;
        return;
      }
      const raster = document.createElement("canvas");
      raster.width = ELECTRIC_LOGO_RASTER;
      raster.height = ELECTRIC_LOGO_RASTER;
      const rasterContext = raster.getContext("2d", { willReadFrequently: true });
      if (!rasterContext) return;
      try {
        rasterContext.drawImage(image, 24, 24, 96, 96);
        trace = traceElectricLogo(
          rasterContext.getImageData(0, 0, raster.width, raster.height).data,
          raster.width,
          raster.height,
        );
        if (!trace) return;
        rasterContext.putImageData(new ImageData(trace.mask, trace.width, trace.height), 0, 0);
        rasterContext.globalCompositeOperation = "source-in";
        rasterContext.fillStyle = "#9bf7e9";
        rasterContext.fillRect(0, 0, raster.width, raster.height);
        mask = raster;
        if (!frame) frame = requestAnimationFrame(paint);
      } catch {
        stop("unavailable");
      }
    };
    image.onerror = () => stop("unavailable");
    image.src = src;
  };
  const refresh = () => {
    if (disposed) return;
    eligible =
      element.dataset.flowState === "running" &&
      element.dataset.flowPowerSource === "ac" &&
      document.documentElement.dataset.motion !== "off";
    if (!eligible) {
      if (pendingFrame) cancelAnimationFrame(pendingFrame);
      pendingFrame = 0;
      stop("static");
      return;
    }
    if (startedAt !== null && performance.now() - startedAt >= ELECTRIC_LOGO_MAX_DURATION_MS)
      return;
    element.dataset.electricState = "running";
    // No image readback or raster work runs before the first painted frame.
    if (!trace && !pendingFrame)
      pendingFrame = requestAnimationFrame(() => {
        pendingFrame = requestAnimationFrame(() => {
          pendingFrame = 0;
          if (eligible && !disposed) load();
        });
      });
    else if (trace && !frame) frame = requestAnimationFrame(paint);
  };
  const attributes = new MutationObserver(refresh);
  attributes.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-motion"],
  });
  const releaseFlow = mountOrbitFlow(element, refresh);
  refresh();
  return () => {
    if (disposed) return;
    disposed = true;
    if (pendingFrame) cancelAnimationFrame(pendingFrame);
    if (image) {
      image.onload = null;
      image.onerror = null;
    }
    attributes.disconnect();
    releaseFlow();
    stop("unmounted");
    image = null;
    mask = null;
    trace = null;
  };
}
