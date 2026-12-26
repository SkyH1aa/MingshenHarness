export interface StartupPaintFrameHost {
  requestAnimationFrame(callback: FrameRequestCallback): number;
  cancelAnimationFrame(handle: number): void;
}

/**
 * Waits for two committed animation frames before acknowledging the startup
 * surface. One frame proves a render; the second lets layout and paint settle.
 */
export function reportStartupAfterPaint(
  report: () => void,
  host: StartupPaintFrameHost = window,
): () => void {
  let firstFrame: number | null = null;
  let secondFrame: number | null = null;
  let cancelled = false;

  firstFrame = host.requestAnimationFrame(() => {
    firstFrame = null;
    secondFrame = host.requestAnimationFrame(() => {
      secondFrame = null;
      if (!cancelled) report();
    });
  });

  return () => {
    cancelled = true;
    if (firstFrame !== null) host.cancelAnimationFrame(firstFrame);
    if (secondFrame !== null) host.cancelAnimationFrame(secondFrame);
    firstFrame = null;
    secondFrame = null;
  };
}

// Occluded windows can stop receiving frames during a reload. Only unblock the
// module import on timeout; the native reveal gate still needs two real frames.
export function waitForBootstrapPaint(
  report: () => void,
  host: StartupPaintFrameHost = window,
): Promise<void> {
  return new Promise((resolve) => {
    const fallback = setTimeout(resolve, 250);
    reportStartupAfterPaint(() => {
      clearTimeout(fallback);
      resolve();
      report();
    }, host);
  });
}
