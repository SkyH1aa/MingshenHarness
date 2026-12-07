import {
  fillStudioDither,
  type ImageStudioBackground,
  STUDIO_BACKGROUND_DURATION,
  STUDIO_BACKGROUND_FPS,
  studioGalleryKeyframes,
  studioGalleryPose,
} from "./image-studio-backgrounds";
import { mountImageStudioDriftWall } from "./image-studio-drift-wall";
import type { FlowState } from "./orbit-flow-lifecycle";

/** CSS/WAAPI owns gallery movement; no per-frame React state or geometry allocation. */
function createGalleryMotion(
  layer: HTMLElement,
  mode: "infinite-spiral" | "orbit-images" | "spiral-3d",
  enabled: boolean,
  ownsRendererLabel: boolean,
) {
  const items = Array.from(layer.querySelectorAll<HTMLElement>("[data-studio-art-index]"));
  let animations: Animation[] = [];
  let state: FlowState = "paused";
  let disposed = false;
  let width = 0;
  let height = 0;
  const sync = () => {
    for (const animation of animations) {
      animation.playbackRate = state === "economy" ? 0.4 : 1;
      if (state === "paused") animation.pause();
      else animation.play();
    }
  };
  const layout = () => {
    if (disposed || (width === layer.clientWidth && height === layer.clientHeight)) return;
    width = Math.max(1, layer.clientWidth);
    height = Math.max(1, layer.clientHeight);
    const progress = Number(animations[0]?.currentTime ?? 0);
    for (const animation of animations) animation.cancel();
    animations = [];
    const frames = studioGalleryKeyframes(mode, width, height);
    items.forEach((item, index) => {
      const phase = index / items.length;
      const pose = studioGalleryPose(mode, phase, width, height);
      item.style.transform = `translate(-50%, -50%) translate3d(${pose.x.toFixed(2)}px, ${pose.y.toFixed(2)}px, 0) rotate(${pose.rotate.toFixed(2)}deg) scale(${pose.scale.toFixed(4)})`;
      item.style.opacity = String(pose.opacity);
      if (!enabled || typeof item.animate !== "function") return;
      const animation = item.animate(frames, {
        duration: STUDIO_BACKGROUND_DURATION,
        iterations: Infinity,
        easing: "linear",
      });
      animation.pause();
      animation.currentTime = progress + phase * STUDIO_BACKGROUND_DURATION;
      animations.push(animation);
    });
    if (ownsRendererLabel)
      layer.dataset.backgroundRenderer = animations.length ? "compositor" : "static";
    sync();
  };
  layout();
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(layout) : null;
  observer?.observe(layer);
  return {
    setState(next: FlowState) {
      if (state === next) return;
      state = next;
      sync();
    },
    dispose() {
      disposed = true;
      observer?.disconnect();
      for (const animation of animations) animation.cancel();
      animations = [];
    },
  };
}

export function mountStudioGallery(
  layer: HTMLElement,
  mode: "infinite-spiral" | "orbit-images" | "spiral-3d",
  enabled: boolean,
): () => void {
  const motion = createGalleryMotion(layer, mode, enabled, true);
  const disposeFlow = mountImageStudioDriftWall(layer, enabled, motion.setState);
  return () => {
    disposeFlow();
    motion.dispose();
  };
}

export function mountStudioDither(layer: HTMLElement, enabled: boolean): () => void {
  const canvas = layer.querySelector("canvas");
  const context = canvas?.getContext("2d", { alpha: false });
  if (!canvas || !context) {
    layer.dataset.backgroundRenderer = "unavailable";
    return mountImageStudioDriftWall(layer, false);
  }
  // A fixed 160x96 field is scaled by the compositor, independent of viewport/DPR.
  canvas.width = 160;
  canvas.height = 96;
  const image = context.createImageData(canvas.width, canvas.height);
  let frame = 0;
  let last = 0;
  let elapsed = 0;
  let paints = 0;
  let state: FlowState = "paused";
  let disposed = false;
  const paint = () => {
    fillStudioDither(
      image.data,
      canvas.width,
      canvas.height,
      elapsed,
      document.documentElement.dataset.theme === "night",
    );
    context.putImageData(image, 0, 0);
    layer.dataset.backgroundPaints = String(++paints);
  };
  const tick = (now: number) => {
    frame = 0;
    if (disposed || state === "paused") return;
    const interval = 1000 / (state === "economy" ? 12 : STUDIO_BACKGROUND_FPS);
    if (!last || now - last >= interval - 0.2) {
      elapsed += last ? Math.min((now - last) / 1000, 0.1) : 1 / STUDIO_BACKGROUND_FPS;
      last = now;
      paint();
    }
    frame = window.requestAnimationFrame(tick);
  };
  layer.dataset.backgroundRenderer = "canvas2d-bayer";
  paint();
  const disposeFlow = mountImageStudioDriftWall(layer, enabled, (next) => {
    state = next;
    if (next === "paused") {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      last = 0;
    } else if (!frame) frame = window.requestAnimationFrame(tick);
  });
  const theme = new MutationObserver(() => {
    if (!disposed) paint();
  });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => {
    disposed = true;
    disposeFlow();
    theme.disconnect();
    if (frame) window.cancelAnimationFrame(frame);
  };
}

/** Load Three only for the selected scene and only after the shared power gate permits it. */
export function mountStudioSpiral3d(layer: HTMLElement, enabled: boolean): () => void {
  let disposed = false;
  let state: FlowState = "paused";
  let loading = false;
  let renderer: { update: (state: FlowState) => void; dispose: () => void } | undefined;
  const fallback = createGalleryMotion(layer, "spiral-3d", enabled, false);
  let webglVisible = false;
  const present = (visible: boolean) => {
    if (disposed) return;
    webglVisible = visible && state === "running";
    fallback.setState(webglVisible ? "paused" : state);
    layer.dataset.backgroundRenderer = webglVisible
      ? "webgl"
      : state === "paused"
        ? "static-fallback"
        : "compositor-fallback";
  };
  const disposeFlow = mountImageStudioDriftWall(layer, enabled, (next) => {
    state = next;
    present(webglVisible);
    renderer?.update(next === "running" ? next : "paused");
    if (disposed || next !== "running" || renderer || loading) return;
    loading = true;
    void import("./image-studio-spiral3d")
      .then(({ createStudioSpiral3d }) => {
        if (disposed || state !== "running") return;
        renderer = createStudioSpiral3d(layer, state, present);
        renderer?.update(state);
      })
      .catch(() => present(false))
      .finally(() => {
        loading = false;
      });
  });
  return () => {
    disposed = true;
    disposeFlow();
    renderer?.dispose();
    fallback.dispose();
  };
}

export function mountStudioBackground(
  layer: HTMLElement,
  mode: ImageStudioBackground,
  enabled: boolean,
) {
  if (mode === "dither") return mountStudioDither(layer, enabled);
  if (mode === "spiral-3d") return mountStudioSpiral3d(layer, enabled);
  if (mode === "infinite-spiral" || mode === "orbit-images")
    return mountStudioGallery(layer, mode, enabled);
  return mountImageStudioDriftWall(layer, enabled);
}
