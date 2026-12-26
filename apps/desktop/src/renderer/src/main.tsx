import { Component, lazy, type ReactNode, StrictMode, Suspense, useEffect } from "react";
import { createRoot } from "react-dom/client";

const DesktopSurface = lazy(async () => {
  const module = await import("./DesktopSurface");
  return { default: module.DesktopSurface };
});
const QuickChatSurface = lazy(async () => {
  const module = await import("./QuickChatSurface");
  return { default: module.QuickChatSurface };
});

const root = document.getElementById("root");
const quickChatSurface =
  new URLSearchParams(window.location.search).get("surface") === "quick-chat";

function DesktopEffects() {
  useEffect(() => {
    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      void import("./lib/v139-effects").then(
        ({ registerPointerSpotlight }) => {
          if (!cancelled) registerPointerSpotlight();
        },
        () => undefined,
      );
      void import("./lib/prism-pointer").then(
        ({ registerPrismPointer }) => {
          if (!cancelled) registerPrismPointer();
        },
        () => undefined,
      );
    };
    const idleHandle =
      typeof window.requestIdleCallback === "function"
        ? window.requestIdleCallback(run, { timeout: 1_000 })
        : window.setTimeout(run, 0);
    return () => {
      cancelled = true;
      if (typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleHandle);
      } else {
        window.clearTimeout(idleHandle);
      }
    };
  }, []);
  return null;
}

function SurfaceLoading() {
  return (
    <main className="boot-shell" role="status" aria-live="polite">
      <div className="boot-mark" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <div className="boot-title">Mingshen Harness</div>
      <div className="boot-status">正在加载工作区</div>
    </main>
  );
}

class SurfaceErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <main className="boot-shell boot-shell--error" role="alert">
          <h1>工作区加载失败</h1>
          <p>{this.state.error.message}</p>
          <button type="button" onClick={() => window.location.reload()}>
            重新加载
          </button>
        </main>
      );
    }
    return this.props.children;
  }
}

if (!root) {
  throw new Error("Missing renderer root");
}

if (quickChatSurface) {
  document.body.dataset.surface = "quick-chat";
}

createRoot(root).render(
  <StrictMode>
    <SurfaceErrorBoundary>
      <Suspense fallback={<SurfaceLoading />}>
        {quickChatSurface ? (
          <QuickChatSurface />
        ) : (
          <>
            <DesktopEffects />
            <DesktopSurface />
          </>
        )}
      </Suspense>
    </SurfaceErrorBoundary>
  </StrictMode>,
);
