import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  StartupPresentationLocale,
  StartupPresentationStage,
} from "../../shared/startup-presentation";
import {
  STARTUP_PRESENTATION_MAX_LIFETIME_MS,
  StartupPresentationController,
  type StartupPresentationSurface,
  waitForStartupPresentationBootstrap,
} from "./startup-presentation";

class FakeSurface implements StartupPresentationSurface {
  readonly senderId = 42;
  readonly stages: StartupPresentationStage[] = [];
  readonly locales: StartupPresentationLocale[] = [];
  shown = false;
  closed = false;
  private closedListener: (() => void) | null = null;
  loadPromise: Promise<void> = Promise.resolve();
  firstPaintPromise: Promise<boolean> = Promise.resolve(true);
  sendError: Error | null = null;
  readonly calls: string[] = [];

  load(): Promise<void> {
    this.calls.push("load");
    return this.loadPromise;
  }

  observeFirstPaint(): () => Promise<boolean> {
    this.calls.push("first-paint");
    return () => {
      this.calls.push("wait-for-paint");
      return this.firstPaintPromise;
    };
  }

  show(): void {
    this.calls.push("show");
    this.shown = true;
  }

  close(): void {
    this.closed = true;
    this.closedListener?.();
  }

  sendStage(stage: StartupPresentationStage, locale: StartupPresentationLocale): void {
    if (this.sendError) throw this.sendError;
    this.stages.push(stage);
    this.locales.push(locale);
  }

  onClosed(listener: () => void): () => void {
    this.closedListener = listener;
    return () => {
      this.closedListener = null;
    };
  }

  triggerClosed(): void {
    this.closedListener?.();
  }
}

function createController(
  surface: FakeSurface,
  readEnabled: () => unknown | Promise<unknown> = () => true,
) {
  return new StartupPresentationController({
    readEnabled,
    createSurface: () => surface,
  });
}

async function flushSurfaceLoad(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
});

describe("StartupPresentationController", () => {
  it("notifies optional work only after the startup surface is shown", async () => {
    const surface = new FakeSurface();
    const onPresentationShown = vi.fn(() => {
      expect(surface.shown).toBe(true);
      throw new Error("optional work failed");
    });
    const controller = new StartupPresentationController({
      readEnabled: () => true,
      createSurface: () => surface,
      onPresentationShown,
    });
    controller.start();
    await flushSurfaceLoad();
    expect(onPresentationShown).toHaveBeenCalledOnce();
    expect(controller.isPresenting()).toBe(true);
    controller.stop();

    const disabled = new StartupPresentationController({
      readEnabled: () => false,
      createSurface: () => new FakeSurface(),
      onPresentationShown,
    });
    disabled.start();
    await disabled.ready();
    expect(onPresentationShown).toHaveBeenCalledOnce();
  });

  it("loads, shows, and sends the latest real startup stage", async () => {
    const surface = new FakeSurface();
    const controller = createController(surface);

    controller.setStage("services");
    expect(controller.isPresenting()).toBe(false);
    controller.start();
    await vi.waitFor(() => expect(surface.shown).toBe(true));

    expect(surface.stages).toEqual(["services"]);
    expect(controller.isPresenting()).toBe(true);
    controller.stop();
    expect(surface.closed).toBe(true);
    expect(controller.isPresenting()).toBe(false);
    await controller.ready();
  });

  it("does not create a surface when startup animation is disabled", async () => {
    const surface = new FakeSurface();
    const createSurface = vi.fn(() => surface);
    const controller = new StartupPresentationController({
      readEnabled: () => false,
      createSurface,
    });

    controller.start();
    await controller.ready();

    expect(createSurface).not.toHaveBeenCalled();
    expect(surface.shown).toBe(false);
  });

  it("sends the saved language with the latest stage and defaults on a locale read error", async () => {
    const englishSurface = new FakeSurface();
    const english = new StartupPresentationController({
      readEnabled: () => true,
      readLocale: () => "en",
      createSurface: () => englishSurface,
    });
    english.start();
    await vi.waitFor(() => expect(englishSurface.shown).toBe(true));
    expect(englishSurface.locales).toEqual(["en"]);
    english.setStage("window");
    expect(englishSurface.locales).toEqual(["en", "en"]);
    english.stop();

    const fallbackSurface = new FakeSurface();
    const fallback = new StartupPresentationController({
      readEnabled: () => true,
      readLocale: () => {
        throw new Error("locale unavailable");
      },
      createSurface: () => fallbackSurface,
    });
    fallback.start();
    await vi.waitFor(() => expect(fallbackSurface.shown).toBe(true));
    expect(fallbackSurface.locales).toEqual(["zh-CN"]);
    fallback.stop();
  });

  it("fails open when preference reading throws", async () => {
    const surface = new FakeSurface();
    const createSurface = vi.fn(() => surface);
    const controller = new StartupPresentationController({
      readEnabled: () => {
        throw new Error("preference store unavailable");
      },
      createSurface,
    });

    controller.start();
    await expect(controller.ready()).resolves.toBeUndefined();
    expect(createSurface).not.toHaveBeenCalled();
  });

  it("fails open when the splash page fails to load", async () => {
    const surface = new FakeSurface();
    let rejectLoad: ((cause: Error) => void) | undefined;
    surface.loadPromise = new Promise<void>((_resolve, reject) => {
      rejectLoad = reject;
    });
    const controller = createController(surface);

    controller.start();
    await vi.waitFor(() => expect(controller.isTrustedSender(surface.senderId)).toBe(true));
    rejectLoad?.(new Error("renderer failed"));
    await expect(controller.ready()).resolves.toBeUndefined();
    expect(surface.shown).toBe(false);
    expect(surface.closed).toBe(true);
  });

  it("accepts skip only from the startup surface", async () => {
    const surface = new FakeSurface();
    const onSkipRequested = vi.fn();
    const controller = new StartupPresentationController({
      readEnabled: () => true,
      createSurface: () => surface,
      onSkipRequested,
    });
    controller.start();
    await vi.waitFor(() => expect(surface.shown).toBe(true));

    expect(controller.isTrustedSender(7)).toBe(false);
    expect(controller.handleSkip(7)).toBe(false);
    expect(surface.closed).toBe(false);
    expect(controller.handleSkip(surface.senderId)).toBe(true);
    expect(onSkipRequested).toHaveBeenCalledOnce();
    expect(surface.stages.at(-1)).toBe("window");
    expect(surface.closed).toBe(false);
    expect(controller.isPresenting()).toBe(true);

    await expect(controller.ready()).resolves.toBeUndefined();
    expect(surface.closed).toBe(true);
    expect(controller.handleSkip(surface.senderId)).toBe(false);
  });

  it("keeps a skip idempotent until the main renderer is safely ready", async () => {
    const surface = new FakeSurface();
    const onSkipRequested = vi.fn();
    const controller = new StartupPresentationController({
      readEnabled: () => true,
      createSurface: () => surface,
      onSkipRequested,
    });
    controller.start();
    await vi.waitFor(() => expect(surface.shown).toBe(true));

    expect(controller.handleSkip(surface.senderId)).toBe(true);
    expect(controller.handleSkip(surface.senderId)).toBe(true);
    expect(onSkipRequested).toHaveBeenCalledOnce();
    expect(surface.closed).toBe(false);
    controller.stop();
  });

  it("registers first-paint observation before load and waits for it after show", async () => {
    const surface = new FakeSurface();
    let finishPaint: ((painted: boolean) => void) | undefined;
    surface.firstPaintPromise = new Promise<boolean>((resolve) => {
      finishPaint = resolve;
    });
    const onPresentationShown = vi.fn(() => {
      expect(surface.calls.indexOf("first-paint")).toBeLessThan(surface.calls.indexOf("load"));
      expect(surface.calls.indexOf("show")).toBeGreaterThan(surface.calls.indexOf("load"));
      expect(surface.calls.indexOf("wait-for-paint")).toBeGreaterThan(
        surface.calls.indexOf("show"),
      );
      expect(surface.shown).toBe(true);
    });
    const controller = new StartupPresentationController({
      readEnabled: () => true,
      createSurface: () => surface,
      onPresentationShown,
    });

    controller.start();
    await vi.waitFor(() => expect(surface.shown).toBe(true));
    expect(onPresentationShown).not.toHaveBeenCalled();

    finishPaint?.(true);
    await vi.waitFor(() => expect(onPresentationShown).toHaveBeenCalledOnce());
    controller.stop();
  });

  it("reports an unavailable startup surface without prematurely settling", async () => {
    const surface = new FakeSurface();
    const onSurfaceUnavailable = vi.fn();
    const controller = new StartupPresentationController({
      readEnabled: () => true,
      createSurface: () => surface,
      onSurfaceUnavailable,
    });
    controller.start();
    await vi.waitFor(() => expect(surface.shown).toBe(true));

    controller.handleSurfaceUnavailable();
    controller.handleSurfaceUnavailable();

    expect(onSurfaceUnavailable).toHaveBeenCalledOnce();
    expect(surface.closed).toBe(false);
    expect(controller.isPresenting()).toBe(true);
    await expect(controller.ready()).resolves.toBeUndefined();
    expect(surface.closed).toBe(true);
  });

  it("does not dismiss the last visible surface when a stage send fails", async () => {
    const surface = new FakeSurface();
    const onSurfaceUnavailable = vi.fn();
    const controller = new StartupPresentationController({
      readEnabled: () => true,
      createSurface: () => surface,
      onSurfaceUnavailable,
    });
    controller.start();
    await vi.waitFor(() => expect(surface.shown).toBe(true));

    surface.sendError = new Error("render frame disposed");
    controller.setStage("services");

    expect(onSurfaceUnavailable).toHaveBeenCalledOnce();
    expect(surface.closed).toBe(false);
    expect(controller.isPresenting()).toBe(false);
    await expect(controller.ready()).resolves.toBeUndefined();
    expect(surface.closed).toBe(true);
  });

  it("requests main-window recovery when the startup surface closes unexpectedly", async () => {
    const surface = new FakeSurface();
    const onSurfaceUnavailable = vi.fn();
    const controller = new StartupPresentationController({
      readEnabled: () => true,
      createSurface: () => surface,
      onSurfaceUnavailable,
    });
    controller.start();
    await vi.waitFor(() => expect(surface.shown).toBe(true));

    surface.triggerClosed();

    expect(onSurfaceUnavailable).toHaveBeenCalledOnce();
    expect(controller.isPresenting()).toBe(false);
    await expect(controller.ready()).resolves.toBeUndefined();
  });

  it("immediately closes a shown presentation when the client is ready", async () => {
    vi.useFakeTimers();
    const surface = new FakeSurface();
    const controller = createController(surface);
    controller.start();
    await flushSurfaceLoad();
    expect(surface.shown).toBe(true);

    const first = controller.ready();
    const second = controller.ready();
    expect(second).toBe(first);
    expect(surface.stages.at(-1)).toBe("ready");
    expect(surface.closed).toBe(true);
    expect(controller.isPresenting()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    await expect(first).resolves.toBeUndefined();
    controller.setStage("services");
    expect(surface.stages.at(-1)).toBe("ready");
  });

  it("never creates a late presentation after the client becomes ready", async () => {
    vi.useFakeTimers();
    let releasePreference: ((enabled: boolean) => void) | undefined;
    const surface = new FakeSurface();
    const createSurface = vi.fn(() => surface);
    const onPresentationShown = vi.fn();
    const controller = new StartupPresentationController({
      readEnabled: () => new Promise<boolean>((resolve) => (releasePreference = resolve)),
      createSurface,
      onPresentationShown,
    });

    controller.setStage("window");
    expect(controller.isPresenting()).toBe(false);
    controller.start();
    const ready = controller.ready();
    expect(controller.isPresenting()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    await expect(ready).resolves.toBeUndefined();
    releasePreference?.(true);
    await flushSurfaceLoad();
    expect(createSurface).not.toHaveBeenCalled();
    expect(onPresentationShown).not.toHaveBeenCalled();
    expect(surface.shown).toBe(false);
  });

  it("does not hold a ready client for a preference read that never settles", async () => {
    vi.useFakeTimers();
    const surface = new FakeSurface();
    const controller = createController(surface, () => new Promise<boolean>(() => undefined));

    controller.start();
    const ready = controller.ready();
    await expect(ready).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    expect(surface.shown).toBe(false);
    expect(surface.closed).toBe(false);
  });

  it("immediately releases a disabled animation even when ready arrives first", async () => {
    vi.useFakeTimers();
    const surface = new FakeSurface();
    const createSurface = vi.fn(() => surface);
    const controller = new StartupPresentationController({
      readEnabled: () => false,
      createSurface,
    });
    controller.start();
    const ready = controller.ready();
    await expect(ready).resolves.toBeUndefined();
    expect(createSurface).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("immediately closes a slow loading surface and never reopens it", async () => {
    vi.useFakeTimers();
    let releaseLoad: (() => void) | undefined;
    const surface = new FakeSurface();
    surface.loadPromise = new Promise<void>((resolve) => (releaseLoad = resolve));
    const controller = createController(surface);
    controller.start();
    await flushSurfaceLoad();

    const ready = controller.ready();
    expect(surface.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await expect(ready).resolves.toBeUndefined();
    expect(surface.closed).toBe(true);
    releaseLoad?.();
    await flushSurfaceLoad();
    expect(surface.shown).toBe(false);
  });

  it("allows a trusted skip while waiting for a surface to load", async () => {
    vi.useFakeTimers();
    let releaseLoad: (() => void) | undefined;
    const surface = new FakeSurface();
    surface.loadPromise = new Promise<void>((resolve) => (releaseLoad = resolve));
    const controller = createController(surface);
    controller.start();
    await flushSurfaceLoad();

    expect(controller.handleSkip(surface.senderId)).toBe(true);
    await expect(controller.ready()).resolves.toBeUndefined();
    releaseLoad?.();
    await flushSurfaceLoad();
    expect(surface.shown).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not create a late presentation after a pending locale read", async () => {
    vi.useFakeTimers();
    let releaseLocale: ((locale: string) => void) | undefined;
    const surface = new FakeSurface();
    const createSurface = vi.fn(() => surface);
    const controller = new StartupPresentationController({
      readEnabled: () => true,
      readLocale: () => new Promise<string>((resolve) => (releaseLocale = resolve)),
      createSurface,
    });
    controller.start();
    await flushSurfaceLoad();
    const ready = controller.ready();
    await expect(ready).resolves.toBeUndefined();
    releaseLocale?.("en");
    await flushSurfaceLoad();
    expect(createSurface).not.toHaveBeenCalled();
    expect(surface.shown).toBe(false);
    expect(controller.isPresenting()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps real slow-start stages visible but adds no delay after readiness", async () => {
    vi.useFakeTimers();
    const surface = new FakeSurface();
    const controller = createController(surface);
    controller.start();
    await flushSurfaceLoad();
    await vi.advanceTimersByTimeAsync(2_000);
    controller.setStage("services");
    await vi.advanceTimersByTimeAsync(5_000);
    controller.setStage("window");
    expect(surface.closed).toBe(false);
    expect(surface.stages).toEqual(["preparing", "services", "window"]);

    const ready = controller.ready();
    expect(surface.stages.at(-1)).toBe("ready");
    expect(surface.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await expect(ready).resolves.toBeUndefined();
  });

  it("ready before start cannot reopen the presentation", async () => {
    vi.useFakeTimers();
    const surface = new FakeSurface();
    const controller = createController(surface);
    await expect(controller.ready()).resolves.toBeUndefined();
    controller.start();
    await flushSurfaceLoad();
    expect(surface.shown).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the splash visible at the global bound until a safe reveal is requested", async () => {
    vi.useFakeTimers();
    expect(STARTUP_PRESENTATION_MAX_LIFETIME_MS).toBe(8_000);
    const surface = new FakeSurface();
    const onLifetimeExpired = vi.fn();
    const controller = new StartupPresentationController({
      readEnabled: () => true,
      createSurface: () => surface,
      onLifetimeExpired,
    });

    controller.start();
    await flushSurfaceLoad();
    expect(controller.isTrustedSender(surface.senderId)).toBe(true);
    expect(surface.shown).toBe(true);
    await vi.advanceTimersByTimeAsync(7_999);
    expect(surface.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(onLifetimeExpired).toHaveBeenCalledOnce();
    expect(onLifetimeExpired).toHaveBeenCalledWith(STARTUP_PRESENTATION_MAX_LIFETIME_MS);
    expect(surface.closed).toBe(false);
    expect(controller.isPresenting()).toBe(true);

    await expect(controller.ready()).resolves.toBeUndefined();
    expect(surface.closed).toBe(true);
  });

  it("bounds the early bootstrap wait without dismissing a slow splash", async () => {
    vi.useFakeTimers();
    let releaseLoad: (() => void) | undefined;
    const surface = new FakeSurface();
    surface.loadPromise = new Promise<void>((resolve) => (releaseLoad = resolve));
    const controller = createController(surface);

    const bootstrap = waitForStartupPresentationBootstrap(controller, 100);
    await vi.advanceTimersByTimeAsync(100);
    await expect(bootstrap).resolves.toBe(false);
    expect(surface.closed).toBe(false);

    releaseLoad?.();
    await flushSurfaceLoad();
    expect(surface.shown).toBe(true);
    controller.stop();
  });

  it("reports bootstrap completion once the startup surface has been shown", async () => {
    const surface = new FakeSurface();
    const controller = createController(surface);

    await expect(waitForStartupPresentationBootstrap(controller, 100)).resolves.toBe(true);
    expect(surface.shown).toBe(true);
    controller.stop();
  });

  it("stop settles startup and remains safe after readiness", async () => {
    vi.useFakeTimers();
    const surface = new FakeSurface();
    const controller = createController(surface);
    controller.start();
    await vi.waitFor(() => expect(surface.shown).toBe(true));

    const ready = controller.ready();
    controller.stop();

    await expect(ready).resolves.toBeUndefined();
    expect(surface.closed).toBe(true);
  });
});
