/* CursorGrid radial cell activation/hold/fade and ElectricBorder periodic noise
 * adapted from React Bits, 5427a690fb5f489113f83cbfbde0f29e7f345e0c.
 * Copyright (c) 2026 David Haz, MIT + Commons Clause. See THIRD_PARTY_NOTICES.md.
 * Local Canvas2D sampling replaces the upstream WebGL2 programs. */
import { isScenePowerState, type ScenePowerState } from "../../../shared/scene-power";

export const COMPOSER_GRID_CELL = 24;
export const COMPOSER_EFFECT_DURATION = 900;
export const COMPOSER_EFFECT_FPS = 24;
export const COMPOSER_REST_FPS = 4;
export const COMPOSER_REST_ECONOMY_FPS = 2;
export const COMPOSER_EFFECT_MAX_WIDTH = 1440;
export const COMPOSER_EFFECT_MAX_HEIGHT = 640;

interface ComposerBatteryStatus extends EventTarget {
  readonly charging: boolean;
  readonly level: number;
}

type ComposerBatteryNavigator = Navigator & {
  getBattery?: () => Promise<ComposerBatteryStatus>;
};

export function composerGridLevel(distance: number, age: number, radius = 124) {
  const radial = Math.min(1, Math.max(0, 1 - distance / radius));
  const smooth = radial * radial * (3 - 2 * radial);
  return smooth * Math.min(1, Math.max(0, 1 - (age - 160) / 520));
}

// Upstream ring noise wraps the x lattice, keeping the electric seam continuous.
export function composerRingNoise(x: number, time: number, period: number, seed: number) {
  const scramble = (value: number) => {
    let hash = value >>> 0;
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x7feb352d);
    hash ^= hash >>> 15;
    hash = Math.imul(hash, 0x846ca68b);
    return (hash ^ (hash >>> 16)) >>> 0;
  };
  const slant = (ix: number, iy: number) => {
    const wrapped = ((ix % period) + period) % period;
    const hash = scramble(
      Math.imul(wrapped, 0x8da6b343) +
        Math.imul(iy + 65536, 0xd8163841) +
        Math.imul(seed, 0xcb1ab31f),
    );
    return [(hash & 255) / 127.5 - 1, ((hash >>> 8) & 255) / 127.5 - 1];
  };
  const ix = Math.floor(x);
  const iy = Math.floor(time);
  const fx = x - ix;
  const fy = time - iy;
  const fade = (value: number) => value ** 3 * (value * (value * 6 - 15) + 10);
  const dot = (dx: number, dy: number) => {
    const gradient = slant(ix + dx, iy + dy);
    return (gradient[0] ?? 0) * (fx - dx) + (gradient[1] ?? 0) * (fy - dy);
  };
  const a = dot(0, 0);
  const b = dot(1, 0);
  const c = dot(0, 1);
  const d = dot(1, 1);
  return a + fade(fx) * (b - a) + fade(fy) * (c - a) + fade(fx) * fade(fy) * (a - b - c + d);
}

export function composerBorderPoint(width: number, height: number, progress: number, radius = 8) {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  const horizontal = width - r * 2;
  const vertical = height - r * 2;
  const arc = (Math.PI * r) / 2;
  const lengths = [horizontal, arc, vertical, arc, horizontal, arc, vertical, arc];
  const perimeter = lengths.reduce((sum, length) => sum + length, 0);
  let rest = (((progress % 1) + 1) % 1) * perimeter;
  for (let side = 0; side < lengths.length; side++) {
    const length = lengths[side] ?? 0;
    if (rest > length && side < 7) {
      rest -= length;
      continue;
    }
    if (side === 0) return { x: r + rest, y: 0, nx: 0, ny: -1 };
    if (side === 2) return { x: width, y: r + rest, nx: 1, ny: 0 };
    if (side === 4) return { x: width - r - rest, y: height, nx: 0, ny: 1 };
    if (side === 6) return { x: 0, y: height - r - rest, nx: -1, ny: 0 };
    const corner = (side - 1) / 2;
    const angle = -Math.PI / 2 + corner * (Math.PI / 2) + (r > 0 ? rest / r : 0);
    const cx = corner < 2 ? width - r : r;
    const cy = corner === 0 || corner === 3 ? r : height - r;
    return {
      x: cx + Math.cos(angle) * r,
      y: cy + Math.sin(angle) * r,
      nx: Math.cos(angle),
      ny: Math.sin(angle),
    };
  }
  return { x: r, y: 0, nx: 0, ny: -1 };
}

export interface OrbitComposerEffectsHandle {
  setEnabled(enabled: boolean): void;
  dispose(): void;
}

export function mountOrbitComposerEffects(
  layer: HTMLElement,
  canvas: HTMLCanvasElement,
): OrbitComposerEffectsHandle {
  const composer = layer.closest<HTMLElement>(".composer");
  const context = canvas.getContext("2d", { alpha: true });
  if (!composer || !context) return { setEnabled() {}, dispose() {} };
  const root = document.documentElement;
  const fine = window.matchMedia("(hover: hover) and (pointer: fine)");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const flatMaterial = window.matchMedia(
    "(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
  );
  let enabled = false;
  let disposed = false;
  let timer: number | undefined;
  let scheduledAt = Infinity;
  let lastPaint = -Infinity;
  let activeUntil = 0;
  let touchedAt = -Infinity;
  let width = 0;
  let height = 0;
  let border: (ReturnType<typeof composerBorderPoint> & { progress: number })[] = [];
  let pointer = { x: -1000, y: -1000 };
  let primary = "#4ddbe8";
  let secondary = "#a18bff";
  let budget: NonNullable<ScenePowerState["backdropBudget"]> = "off";
  let powerRevision = -1;
  let inViewport = typeof IntersectionObserver !== "function";
  let battery: ComposerBatteryStatus | null = null;
  let batteryPending = false;
  let unsubscribePower: (() => void) | undefined;
  const allowed = () =>
    !disposed &&
    enabled &&
    budget !== "off" &&
    inViewport &&
    !reducedMotion.matches &&
    !flatMaterial.matches &&
    !batteryPending &&
    (!battery || battery.charging || battery.level > 0.25) &&
    root.dataset.interfaceStyle === "orbit" &&
    root.dataset.motion !== "off" &&
    root.dataset.orbitBackground !== "static" &&
    root.dataset.pageVisible !== "false" &&
    !document.hidden &&
    !composer.closest("[hidden], [inert]");
  const cancel = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
    scheduledAt = Infinity;
  };
  const clear = () => {
    cancel();
    activeUntil = 0;
    touchedAt = -Infinity;
    context.clearRect(0, 0, canvas.width, canvas.height);
    layer.dataset.composerEffectState = "static";
    layer.dataset.composerEffectRestState = "paused";
    layer.dataset.flowState = "paused";
  };
  const resize = () => {
    const bounds = composer.getBoundingClientRect();
    width = Math.min(COMPOSER_EFFECT_MAX_WIDTH, Math.max(0, bounds.width));
    height = Math.min(COMPOSER_EFFECT_MAX_HEIGHT, Math.max(0, bounds.height));
    // Fixed DPR=1 is intentional: this is chrome, never a text rendering layer.
    const rasterWidth = Math.ceil(width);
    const rasterHeight = Math.ceil(height);
    if (canvas.width !== rasterWidth || canvas.height !== rasterHeight) {
      canvas.width = rasterWidth;
      canvas.height = rasterHeight;
      const samples = Math.min(512, Math.ceil((width + height) / 5));
      border =
        samples > 0
          ? Array.from({ length: samples + 1 }, (_, index) => ({
              ...composerBorderPoint(
                Math.max(0, width - 8),
                Math.max(0, height - 8),
                index / samples,
              ),
              progress: index / samples,
            }))
          : [];
    }
    const style = getComputedStyle(composer);
    primary =
      style.getPropertyValue("--orbit-accent").trim() ||
      style.getPropertyValue("--v9-signal").trim() ||
      primary;
    secondary =
      style.getPropertyValue("--orbit-accent-secondary").trim() ||
      style.getPropertyValue("--v9-signal-2").trim() ||
      secondary;
  };
  const paintBorder = (time: number, envelope: number, displacement = 1) => {
    for (let strand = 0; strand < 2; strand++) {
      context.beginPath();
      border.forEach((base, index) => {
        const offset =
          composerRingNoise(base.progress * 18, time * 0.7 + strand * 3.1, 18, 3 + strand * 7) *
            2.1 +
          composerRingNoise(base.progress * 52, time * 1.9 + strand * 1.7, 52, 4 + strand * 7) *
            1.25;
        const x = 4 + base.x + base.nx * offset * displacement;
        const y = 4 + base.y + base.ny * offset * displacement;
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.strokeStyle = strand === 0 ? primary : secondary;
      context.globalAlpha = envelope * (strand === 0 ? 0.72 : 0.38);
      context.lineWidth = strand === 0 ? 1.05 : 0.7;
      context.stroke();
    }
    context.globalAlpha = 1;
  };
  const schedule = (at: number) => {
    if (timer !== undefined && scheduledAt <= at) return;
    cancel();
    scheduledAt = at;
    timer = window.setTimeout(paint, Math.max(1, Math.ceil(at - performance.now())));
  };
  const paint = () => {
    timer = undefined;
    scheduledAt = Infinity;
    if (!allowed() || width <= 0 || height <= 0) {
      clear();
      return;
    }
    const now = performance.now();
    const active = now < activeUntil;
    const economy = budget === "economy";
    lastPaint = now;
    context.clearRect(0, 0, canvas.width, canvas.height);
    layer.dataset.composerEffectState = active ? "active" : "static";
    layer.dataset.composerEffectRestState = economy ? "economy" : "running";
    layer.dataset.flowState = economy ? "economy" : "running";
    if (active) {
      const age = now - touchedAt;
      // A fixed raster and 24px cells bound work even for very tall drafts.
      for (let y = 12; y < height; y += COMPOSER_GRID_CELL) {
        for (let x = 12; x < width; x += COMPOSER_GRID_CELL) {
          const level = composerGridLevel(Math.hypot(x - pointer.x, y - pointer.y), age);
          if (level < 0.004) continue;
          context.globalAlpha = level * 0.38;
          context.strokeStyle = primary;
          context.lineWidth = 0.7;
          context.strokeRect(x - 11.5, y - 11.5, 23, 23);
          context.globalAlpha = level * 0.055;
          context.fillStyle = secondary;
          context.fillRect(x - 11, y - 11, 22, 22);
        }
      }
      const envelope = Math.min(1, Math.max(0, (activeUntil - now) / 340));
      paintBorder(now / 1000, 0.36 + envelope * 0.64);
      layer.dataset.composerEffectDraws = String(
        Number(layer.dataset.composerEffectDraws ?? 0) + 1,
      );
    } else {
      // Resting chrome is deliberately timer-driven, with no idle RAF or layout reads.
      paintBorder(now / 1000, 0.39 + Math.sin(now / 1800) * 0.045, 0.55);
      layer.dataset.composerEffectRestDraws = String(
        Number(layer.dataset.composerEffectRestDraws ?? 0) + 1,
      );
    }
    const fps = active
      ? economy
        ? 12
        : COMPOSER_EFFECT_FPS
      : economy
        ? COMPOSER_REST_ECONOMY_FPS
        : COMPOSER_REST_FPS;
    schedule(active ? Math.min(activeUntil, now + 1000 / fps) : now + 1000 / fps);
  };
  const wake = () => {
    if (!allowed() || width <= 0 || height <= 0) return;
    touchedAt = performance.now();
    activeUntil = touchedAt + COMPOSER_EFFECT_DURATION;
    if (layer.dataset.composerEffectState !== "active")
      layer.dataset.composerEffectState = "active";
    schedule(Math.max(touchedAt, lastPaint + 1000 / (budget === "economy" ? 12 : 24)));
  };
  const move = (event: PointerEvent) => {
    if (!fine.matches || event.pointerType === "touch" || !allowed()) return;
    const bounds = composer.getBoundingClientRect();
    pointer = {
      x: ((event.clientX - bounds.left) / Math.max(1, bounds.width)) * width,
      y: ((event.clientY - bounds.top) / Math.max(1, bounds.height)) * height,
    };
    wake();
  };
  const leave = () => {
    touchedAt = -Infinity;
  };
  const focus = () => {
    pointer = { x: width / 2, y: height - 12 };
    wake();
  };
  const refresh = () => {
    if (disposed) return;
    resize();
    if (!allowed()) clear();
    else if (timer === undefined) paint();
  };
  const acceptPower = (state: unknown) => {
    if (disposed || !isScenePowerState(state) || state.revision <= powerRevision) return;
    powerRevision = state.revision;
    budget = state.backdropBudget ?? (state.allowed ? "full" : "off");
    layer.dataset.flowPowerSource = state.powerSource ?? "unknown";
    refresh();
  };
  const attributes = new MutationObserver(refresh);
  attributes.observe(root, {
    attributes: true,
    subtree: true,
    attributeFilter: [
      "data-motion",
      "data-theme",
      "data-interface-style",
      "data-orbit-background",
      "data-page-visible",
      "hidden",
      "inert",
    ],
  });
  const observer = new ResizeObserver(refresh);
  observer.observe(composer);
  const visibilityObserver =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries) => {
          if (disposed) return;
          const entry = entries.find((item) => item.target === composer);
          if (!entry) return;
          inViewport = entry.isIntersecting && entry.intersectionRatio > 0;
          refresh();
        })
      : undefined;
  visibilityObserver?.observe(composer);
  composer.addEventListener("pointermove", move, { passive: true });
  composer.addEventListener("pointerleave", leave, { passive: true });
  composer.addEventListener("focusin", focus);
  document.addEventListener("visibilitychange", refresh);
  reducedMotion.addEventListener("change", refresh);
  flatMaterial.addEventListener("change", refresh);
  try {
    const bridge = window.mingshen ?? window.startupPresentation;
    if (bridge?.getScenePowerState && bridge.onScenePowerState) {
      unsubscribePower = bridge.onScenePowerState(acceptPower);
      void bridge
        .getScenePowerState()
        .then(acceptPower)
        .catch(() => undefined);
    }
  } catch {
    budget = "off";
  }
  const getBattery = (navigator as ComposerBatteryNavigator).getBattery;
  if (getBattery) {
    batteryPending = true;
    void Promise.resolve()
      .then(() => getBattery.call(navigator))
      .then((result) => {
        if (disposed) return;
        battery = result;
        batteryPending = false;
        battery.addEventListener("chargingchange", refresh);
        battery.addEventListener("levelchange", refresh);
        refresh();
      })
      .catch(() => {
        if (disposed) return;
        batteryPending = false;
        refresh();
      });
  }
  refresh();
  return {
    setEnabled(next) {
      if (enabled === next) return;
      enabled = next;
      refresh();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clear();
      unsubscribePower?.();
      observer.disconnect();
      visibilityObserver?.disconnect();
      attributes.disconnect();
      composer.removeEventListener("pointermove", move);
      composer.removeEventListener("pointerleave", leave);
      composer.removeEventListener("focusin", focus);
      document.removeEventListener("visibilitychange", refresh);
      reducedMotion.removeEventListener("change", refresh);
      flatMaterial.removeEventListener("change", refresh);
      battery?.removeEventListener("chargingchange", refresh);
      battery?.removeEventListener("levelchange", refresh);
      canvas.width = 0;
      canvas.height = 0;
      border = [];
    },
  };
}
