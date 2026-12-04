import type { ScenePowerSource } from "../../../shared/scene-power";
import { measureHomeVideoMask, serializeHomeVideoMask } from "./home-video-mask";
import { type FlowState, mountOrbitFlow } from "./orbit-flow-lifecycle";

interface HomeVideoOptions {
  title: string;
  source: string;
  enabled: () => boolean;
}

/** One decorative introduction; the real heading always remains fully visible underneath. */
export function mountHomeVideoText(
  host: HTMLElement,
  text: HTMLElement,
  options: HomeVideoOptions,
) {
  let disposed = false;
  let attempted = false;
  let generation = 0;
  let measurements = 0;
  let maskTitle = options.title;
  let flow: FlowState = "paused";
  let powerSource: ScenePowerSource = "unknown";
  let video: HTMLVideoElement | undefined;
  let idle: number | undefined;
  let idleIsTimeout = false;
  let timeout: number | undefined;
  let removeVideoEvents: (() => void) | undefined;
  const root = document.documentElement;
  const eligible = () =>
    !disposed &&
    options.enabled() &&
    (flow === "running" || (flow === "economy" && powerSource === "ac")) &&
    root.dataset.interfaceStyle === "simple" &&
    root.dataset.motion !== "off" &&
    root.dataset.pageVisible !== "false" &&
    !document.hidden;
  const setState = (state: string, reason: string) => {
    host.dataset.videoTextState = state;
    host.dataset.videoTextReason = reason;
  };
  const cancelIdle = () => {
    if (idle === undefined) return;
    if (idleIsTimeout) window.clearTimeout(idle);
    else window.cancelIdleCallback(idle);
    idle = undefined;
  };
  const release = (reason: string) => {
    generation++;
    cancelIdle();
    if (timeout !== undefined) window.clearTimeout(timeout);
    timeout = undefined;
    removeVideoEvents?.();
    removeVideoEvents = undefined;
    if (video) {
      const previous = video;
      video = undefined;
      try {
        previous.pause();
      } catch {
        /* Unavailable decoder still uses the static heading. */
      }
      previous.removeAttribute("src");
      try {
        previous.load();
      } catch {
        /* Some disabled media backends reject load. */
      }
      previous.remove();
    }
    host.style.removeProperty("mask-image");
    host.style.removeProperty("-webkit-mask-image");
    setState(attempted ? "settled" : "static", reason);
  };
  const updateMask = () => {
    if (disposed || ++measurements > 12) return false;
    host.dataset.videoTextMeasurements = String(measurements);
    try {
      const mask = measureHomeVideoMask(text, maskTitle);
      const svg = mask && serializeHomeVideoMask(mask);
      if (!svg || !mask) return false;
      const image = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
      host.style.maskImage = image;
      host.style.webkitMaskImage = image;
      host.dataset.videoTextLines = String(mask.lines.length);
      return true;
    } catch {
      return false;
    }
  };
  const start = () => {
    idle = undefined;
    if (!eligible() || attempted) return;
    maskTitle = text.textContent || options.title;
    host.dataset.videoTextTitle = maskTitle;
    if (!updateMask()) {
      attempted = true;
      release("unmeasurable");
      return;
    }
    attempted = true;
    host.dataset.videoTextAttempts = "1";
    const epoch = ++generation;
    const media = document.createElement("video");
    video = media;
    media.className = "home-video-text__video";
    media.muted = true;
    media.playsInline = true;
    media.loop = false;
    media.preload = "auto";
    media.disablePictureInPicture = true;
    media.tabIndex = -1;
    media.setAttribute("aria-hidden", "true");
    const current = () => !disposed && epoch === generation && video === media;
    const playing = () => {
      if (!current()) return;
      if (!eligible()) {
        release("interrupted");
        return;
      }
      setState("playing", "playing");
    };
    const ended = () => {
      if (current()) release("completed");
    };
    const failed = () => {
      if (current()) release("error");
    };
    media.addEventListener("playing", playing);
    media.addEventListener("ended", ended);
    media.addEventListener("error", failed);
    removeVideoEvents = () => {
      media.removeEventListener("playing", playing);
      media.removeEventListener("ended", ended);
      media.removeEventListener("error", failed);
    };
    host.append(media);
    setState("loading", "loading");
    media.src = options.source;
    timeout = window.setTimeout(() => {
      if (current()) release("timeout");
    }, 3400);
    try {
      void media.play().then(playing).catch(failed);
    } catch {
      failed();
    }
  };
  const refresh = () => {
    if (disposed) return;
    if (!eligible()) {
      if (video || idle !== undefined) release(attempted ? "interrupted" : "gate");
      return;
    }
    if (attempted || idle !== undefined || document.fonts?.status === "loading") return;
    if (typeof CSS === "undefined" || !CSS.supports("mask-image", 'url("x.svg")')) {
      attempted = true;
      release("unsupported");
      return;
    }
    if (typeof window.requestIdleCallback === "function") {
      idleIsTimeout = false;
      idle = window.requestIdleCallback(start, { timeout: 700 });
    } else {
      idleIsTimeout = true;
      idle = window.setTimeout(start, 96);
    }
  };
  host.dataset.videoTextAttempts = "0";
  setState("static", "budget");
  const rootObserver = new MutationObserver(refresh);
  rootObserver.observe(root, {
    attributes: true,
    attributeFilter: ["data-interface-style", "data-motion", "data-page-visible"],
  });
  const resizeObserver =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          if (disposed) return;
          if (video && !updateMask()) release("unmeasurable");
          else if (!video) refresh();
        })
      : undefined;
  resizeObserver?.observe(text);
  const fontFinished = () => {
    if (disposed) return;
    if (video && !updateMask()) release("unmeasurable");
    else refresh();
  };
  document.fonts?.addEventListener("loadingdone", fontFinished);
  document.addEventListener("visibilitychange", refresh);
  const unmountFlow = mountOrbitFlow(host, (state, source) => {
    flow = state;
    powerSource = source;
    refresh();
  });
  void document.fonts?.ready.then(fontFinished).catch(() => undefined);
  refresh();
  return {
    refresh,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      rootObserver.disconnect();
      resizeObserver?.disconnect();
      document.fonts?.removeEventListener("loadingdone", fontFinished);
      document.removeEventListener("visibilitychange", refresh);
      unmountFlow();
      release("disposed");
    },
  };
}
