// Wave profile ported from React Bits FloatingLines, Copyright (c) 2025 David Haz.
// Revision 7d4233f8e6efa60bfed6f52ef07b12ca6dbe77a9. See THIRD_PARTY_NOTICES.md.
import type { FlowState } from "./orbit-flow-lifecycle";

export function floatingLineHeight(x: number, offset: number, time: number): number {
  const movement = time * 0.1;
  const amplitude = Math.sin(offset + time * 0.2) * 0.3;
  return Math.sin(x + offset + movement) * amplitude;
}

type Palette = "day" | "night";
const colors: Record<Palette, readonly [string, string, string]> = {
  day: ["#325dcc", "#704cce", "#397dac"],
  night: ["#64c6ff", "#ab82ff", "#728cff"],
};

// Fixed resolution and stroke count keep this decorative surface independent of window DPR.
export function mountFloatingLines(canvas: HTMLCanvasElement, history: boolean) {
  const { width, height } = canvas;
  let context: CanvasRenderingContext2D | null = null;
  let gradient: CanvasGradient | null = null;
  let palette: Palette | undefined;
  let state: FlowState = "paused";
  let timer: number | undefined;
  let time = 3.5;
  let previousTime: number | undefined;
  let disposed = false;

  const paint = () => {
    if (disposed || state === "paused") return;
    context ??= canvas.getContext("2d");
    if (!context) return;
    const activePalette = document.documentElement.dataset.theme === "day" ? "day" : "night";
    if (!gradient || palette !== activePalette) {
      palette = activePalette;
      gradient = context.createLinearGradient(0, 0, width, height * 0.2);
      for (const [index, color] of colors[palette].entries())
        gradient.addColorStop(index / 2, color);
    }
    const now = performance.now();
    if (previousTime !== undefined) time += Math.min(now - previousTime, 125) * 0.0024;
    previousTime = now;
    context.clearRect(0, 0, width, height);
    context.lineJoin = "round";
    context.strokeStyle = gradient;
    for (let line = 0; line < 9; line++) {
      const offset = 2 + line * 0.15;
      context.beginPath();
      for (let x = 0; x <= width; x += 8) {
        const u = x / width;
        const wave = floatingLineHeight(u * 5.4 + line * 0.05, offset, time);
        const y = height * (0.56 + wave * 1.25 + (u - 0.5) * 0.32) + (line - 4) * 2.5;
        if (x === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      }
      context.lineWidth = line === 4 ? 2.3 : 0.9;
      context.globalAlpha = line === 4 ? 0.9 : 0.48;
      context.stroke();
    }
    // Existing conversations and economy mode move the cached bitmap on the compositor.
    if (state === "running" && !history) timer = window.setTimeout(paint, Math.ceil(1000 / 16));
  };

  const setState = (next: FlowState) => {
    if (disposed || next === state) return;
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
    previousTime = undefined;
    state = next;
    paint();
  };
  const theme = new MutationObserver(() => {
    if (state !== "paused" && (history || state === "economy")) paint();
  });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return {
    setState,
    dispose() {
      setState("paused");
      disposed = true;
      theme.disconnect();
    },
  };
}
