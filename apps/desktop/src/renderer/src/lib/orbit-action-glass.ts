import { isScenePowerState } from "../../../shared/scene-power";

// Edge refraction adapted from LiquidGlassUI, revision b3b8c2bd82c3499e96d46e1edaa9a7819a7f5157.
// Copyright (c) 2026 Wei-Zhang09. Its Snell profile credits archisvaze/liquid-glass
// (MIT), Copyright (c) 2026 Archis Vaze. See THIRD_PARTY_NOTICES.md.
export type ActionGlassMap = {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
  bezel: number;
  scale: number;
};

export function createActionGlassMap(
  actualWidth: number,
  actualHeight: number,
  actualRadius: number,
): ActionGlassMap | null {
  if (
    !Number.isFinite(actualWidth) ||
    !Number.isFinite(actualHeight) ||
    !Number.isFinite(actualRadius) ||
    actualWidth < 16 ||
    actualHeight < 16 ||
    actualRadius < 2
  )
    return null;
  const resolution = Math.min(1, 512 / actualWidth, 192 / actualHeight);
  const width = Math.max(1, Math.floor(actualWidth * resolution));
  const height = Math.max(1, Math.floor(actualHeight * resolution));
  const radius = Math.min(actualRadius * resolution, Math.min(width, height) / 2);
  const bezel = Math.min(10, Math.max(radius - 1, 1), Math.min(width, height) * 0.08);
  if (bezel <= 1) return null;

  const surface = (x: number) => (1 - (1 - x) ** 4) ** 0.25;
  const profile = new Float64Array(128);
  const eta = 1 / 1.5;
  for (let index = 0; index < profile.length; index += 1) {
    const x = index / profile.length;
    const y = surface(x);
    const slope = (surface(x + 1e-4) - y) / 1e-4;
    const magnitude = Math.hypot(slope, 1);
    const nx = -slope / magnitude;
    const ny = -1 / magnitude;
    const refract = eta * ny + Math.sqrt(1 - eta * eta * (1 - ny * ny));
    const rx = -refract * nx;
    const ry = eta - refract * ny;
    profile[index] = rx * ((y * bezel + 12 * resolution) / ry);
  }
  const maximum = Math.max(1, ...Array.from(profile, Math.abs));
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < pixels.length; index += 4) {
    pixels[index] = 128;
    pixels[index + 1] = 128;
    pixels[index + 3] = 255;
  }
  // Only the rounded rim bends the backdrop; the center stays neutral.
  for (let py = 0; py < height; py += 1) {
    for (let px = 0; px < width; px += 1) {
      const x = px < radius ? px - radius : px >= width - radius ? px - width + radius : 0;
      const y = py < radius ? py - radius : py >= height - radius ? py - height + radius : 0;
      const distance = Math.hypot(x, y);
      const fromEdge = radius - distance;
      if (distance === 0 || fromEdge < -1 || fromEdge > bezel) continue;
      const opacity = Math.min(1, 1 + fromEdge);
      const sample = Math.max(0, Math.min(127, Math.floor((fromEdge / bezel) * 128)));
      const offset = ((profile[sample] ?? 0) / maximum) * 127 * opacity;
      const index = (py * width + px) * 4;
      pixels[index] = 128 - (x / distance) * offset;
      pixels[index + 1] = 128 - (y / distance) * offset;
    }
  }
  return {
    width,
    height,
    pixels,
    bezel: bezel / resolution,
    scale: Math.min(24, (maximum / resolution) * 1.35),
  };
}

export function mountActionGlass(effects: HTMLElement): () => void {
  const button = effects.closest<HTMLButtonElement>("button");
  const lens = effects.querySelector<HTMLElement>(".orbit-action-effects__lens");
  const image = effects.querySelector<SVGFEImageElement>("feImage");
  const channels = effects.querySelectorAll<SVGFEDisplacementMapElement>("feDisplacementMap");
  if (!button || !lens || !image || channels.length !== 3) return () => undefined;
  const root = document.documentElement;
  const flat = window.matchMedia(
    "(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
  );
  const canRefract =
    /(?:Chrome|Chromium)\//.test(navigator.userAgent) &&
    CSS.supports("backdrop-filter", 'url("#orbit-glass")');
  let visible = typeof IntersectionObserver === "undefined";
  let disposed = false;
  let pending: number | undefined;
  let useIdle = false;
  let mapKey = "";
  let powerAllowed = false;
  let powerRevision = -1;
  let unsubscribePower: (() => void) | undefined;

  const allowed = () =>
    !disposed &&
    visible &&
    powerAllowed &&
    effects.isConnected &&
    root.dataset.interfaceStyle === "orbit" &&
    root.dataset.motion !== "off" &&
    root.dataset.pageVisible !== "false" &&
    root.dataset.orbitBackground !== "static" &&
    !document.hidden &&
    !flat.matches &&
    !button.matches(":disabled") &&
    !button.closest('[data-run-state="running"], [hidden], [inert]');
  const cancel = () => {
    if (pending === undefined) return;
    if (useIdle) window.cancelIdleCallback(pending);
    else window.clearTimeout(pending);
    pending = undefined;
  };
  const build = () => {
    pending = undefined;
    if (!allowed()) return;
    const rect = button.getBoundingClientRect();
    const radius = Number.parseFloat(window.getComputedStyle(button).borderTopLeftRadius);
    const key = `${Math.round(rect.width)}:${Math.round(rect.height)}:${radius}`;
    if (key !== mapKey) {
      const map = createActionGlassMap(rect.width, rect.height, radius);
      if (!map) return;
      const canvas = document.createElement("canvas");
      canvas.width = map.width;
      canvas.height = map.height;
      const context = canvas.getContext("2d");
      if (!context) return;
      const pixels = context.createImageData(map.width, map.height);
      pixels.data.set(map.pixels);
      context.putImageData(pixels, 0, 0);
      image.setAttribute("href", canvas.toDataURL());
      channels.forEach((channel, index) => {
        channel.setAttribute("scale", String(map.scale * ([0.94, 1, 1.06][index] ?? 1)));
      });
      lens.dataset.glassMapWidth = String(map.width);
      lens.dataset.glassMapHeight = String(map.height);
      mapKey = key;
    }
    lens.dataset.glassReady = "true";
  };
  const refresh = () => {
    cancel();
    delete effects.dataset.effectsAllowed;
    delete lens.dataset.glassReady;
    if (!allowed()) return;
    effects.dataset.effectsAllowed = "true";
    if (!canRefract) return;
    useIdle = typeof window.requestIdleCallback === "function";
    pending = useIdle
      ? window.requestIdleCallback(build, { timeout: 500 })
      : window.setTimeout(build, 64);
  };
  const mutations = new MutationObserver(refresh);
  mutations.observe(root, {
    attributes: true,
    attributeFilter: [
      "data-interface-style",
      "data-motion",
      "data-page-visible",
      "data-orbit-background",
    ],
  });
  for (
    let target: HTMLElement | null = button;
    target && target !== root;
    target = target.parentElement
  ) {
    mutations.observe(target, {
      attributes: true,
      attributeFilter: ["data-run-state", "data-workspace-home", "disabled", "hidden", "inert"],
    });
  }
  const resize = new ResizeObserver(refresh);
  resize.observe(button);
  const intersection =
    typeof IntersectionObserver === "undefined"
      ? undefined
      : new IntersectionObserver((entries) => {
          visible = entries[0]?.isIntersecting ?? false;
          refresh();
        });
  intersection?.observe(button);
  flat.addEventListener("change", refresh);
  document.addEventListener("visibilitychange", refresh);
  const acceptPower = (state: unknown) => {
    if (disposed || !isScenePowerState(state) || state.revision <= powerRevision) return;
    powerRevision = state.revision;
    powerAllowed = (state.backdropBudget ?? (state.allowed ? "full" : "off")) !== "off";
    refresh();
  };
  try {
    const bridge = window.mingshen;
    if (bridge?.getScenePowerState && bridge.onScenePowerState) {
      unsubscribePower = bridge.onScenePowerState(acceptPower);
      void bridge
        .getScenePowerState()
        .then(acceptPower)
        .catch(() => undefined);
    }
  } catch {
    powerAllowed = false;
  }
  refresh();
  return () => {
    disposed = true;
    cancel();
    mutations.disconnect();
    resize.disconnect();
    intersection?.disconnect();
    unsubscribePower?.();
    flat.removeEventListener("change", refresh);
    document.removeEventListener("visibilitychange", refresh);
    delete effects.dataset.effectsAllowed;
    delete lens.dataset.glassReady;
    delete lens.dataset.glassMapWidth;
    delete lens.dataset.glassMapHeight;
    image.removeAttribute("href");
  };
}
