import {
  STARTUP_PRESENTATION_CHANNELS,
  STARTUP_PRESENTATION_SETTING_KEY,
  type StartupPresentationLocale,
  type StartupPresentationStage,
  startupPresentationEnabled,
} from "../../shared/startup-presentation";

export const STARTUP_PRESENTATION_MAX_LIFETIME_MS = 8_000;
export const STARTUP_PRESENTATION_BOOT_WAIT_MS = 2_500;

export interface StartupPresentationSurface {
  readonly senderId: number;
  load(): Promise<void>;
  observeFirstPaint?(): () => Promise<boolean>;
  show(): void;
  close(): void;
  sendStage(stage: StartupPresentationStage, locale: StartupPresentationLocale): void;
  onClosed(listener: () => void): () => void;
}

export interface StartupPresentationControllerOptions {
  readEnabled(): unknown | Promise<unknown>;
  readLocale?(): unknown | Promise<unknown>;
  createSurface(): StartupPresentationSurface;
  onPresentationShown?(): void;
  onSurfaceUnavailable?(): void;
  onSkipRequested?(): void;
  onLifetimeExpired?(maxLifetimeMs: number): void;
  maxLifetimeMs?: number;
  setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

type Timer = ReturnType<typeof setTimeout>;

export class StartupPresentationController {
  private readonly readEnabled: StartupPresentationControllerOptions["readEnabled"];
  private readonly readLocale: StartupPresentationControllerOptions["readLocale"];
  private readonly createSurface: StartupPresentationControllerOptions["createSurface"];
  private readonly onPresentationShown: StartupPresentationControllerOptions["onPresentationShown"];
  private readonly onSurfaceUnavailable: StartupPresentationControllerOptions["onSurfaceUnavailable"];
  private readonly onSkipRequested: StartupPresentationControllerOptions["onSkipRequested"];
  private readonly onLifetimeExpired: StartupPresentationControllerOptions["onLifetimeExpired"];
  private readonly maxLifetimeMs: number;
  private readonly setTimer: (callback: () => void, delayMs: number) => Timer;
  private readonly clearTimer: (timer: Timer) => void;
  private surface: StartupPresentationSurface | null = null;
  private removeClosedListener: (() => void) | null = null;
  private lifetimeTimer: Timer | null = null;
  private started = false;
  private readyRequested = false;
  private skipRequested = false;
  private surfaceUnavailableReported = false;
  private surfaceShown = false;
  private settled = false;
  private stage: StartupPresentationStage = "preparing";
  private locale: StartupPresentationLocale = "zh-CN";
  private readonly completion: Promise<void>;
  private resolveCompletion!: () => void;

  constructor(options: StartupPresentationControllerOptions) {
    this.readEnabled = options.readEnabled;
    this.readLocale = options.readLocale;
    this.createSurface = options.createSurface;
    this.onPresentationShown = options.onPresentationShown;
    this.onSurfaceUnavailable = options.onSurfaceUnavailable;
    this.onSkipRequested = options.onSkipRequested;
    this.onLifetimeExpired = options.onLifetimeExpired;
    this.maxLifetimeMs = options.maxLifetimeMs ?? STARTUP_PRESENTATION_MAX_LIFETIME_MS;
    this.setTimer = options.setTimer ?? setTimeout;
    this.clearTimer = options.clearTimer ?? clearTimeout;
    this.completion = new Promise((resolve) => {
      this.resolveCompletion = resolve;
    });
  }

  start(): Promise<void> {
    if (this.started || this.settled) return Promise.resolve();
    this.started = true;
    this.lifetimeTimer = this.setTimer(() => {
      this.lifetimeTimer = null;
      try {
        this.onLifetimeExpired?.(this.maxLifetimeMs);
      } catch {
        // A diagnostic or recovery hook must not dismiss the splash.
      }
    }, this.maxLifetimeMs);
    return this.openSurface();
  }

  setStage(stage: StartupPresentationStage): void {
    if (this.settled || this.readyRequested) return;
    this.stage = stage;
    this.sendStage(stage);
  }

  setLocale(locale: StartupPresentationLocale): void {
    if (this.settled || this.locale === locale) return;
    this.locale = locale;
    this.sendStage(this.stage);
  }

  ready(): Promise<void> {
    if (this.settled || this.readyRequested) return this.completion;
    this.readyRequested = true;
    this.stage = "ready";
    if (this.surfaceShown) this.sendStage("ready");
    // The presentation follows real startup work; it never delays an already
    // ready client to complete its animation or finish loading its own page.
    this.finish();
    return this.completion;
  }

  isTrustedSender(senderId: number): boolean {
    return this.surface !== null && !this.settled && senderId === this.surface.senderId;
  }

  isPresenting(): boolean {
    return this.surfaceShown && !this.settled;
  }

  handleSurfaceUnavailable(): void {
    if (this.settled || this.surfaceUnavailableReported) return;
    this.surfaceUnavailableReported = true;
    try {
      this.onSurfaceUnavailable?.();
    } catch {
      // Recovery is a request to reveal the main window, not a reason to
      // dismiss the final visible surface.
    }
  }

  handleSkip(senderId: number): boolean {
    if (!this.isTrustedSender(senderId)) return false;
    if (this.skipRequested) return true;
    this.skipRequested = true;
    this.setStage("window");
    try {
      this.onSkipRequested?.();
    } catch {
      // Skipping only requests an early reveal; it must never dismiss the
      // splash before the main renderer confirms a painted frame.
    }
    return true;
  }

  fail(): void {
    this.finish();
  }

  stop(): void {
    this.finish();
  }

  dispose(): void {
    this.finish();
  }

  private async openSurface(): Promise<void> {
    let enabled: unknown;
    try {
      enabled = await this.readEnabled();
    } catch {
      this.finish();
      return;
    }
    if (this.settled || !startupPresentationEnabled(enabled)) {
      this.finish();
      return;
    }

    try {
      try {
        this.locale = (await this.readLocale?.()) === "en" ? "en" : "zh-CN";
      } catch {
        this.locale = "zh-CN";
      }
      if (this.settled) return;
      const surface = this.createSurface();
      this.surface = surface;
      this.removeClosedListener = surface.onClosed(() => {
        if (this.settled || this.surface !== surface) return;
        this.surface = null;
        this.removeClosedListener = null;
        this.surfaceShown = false;
        this.handleSurfaceUnavailable();
      });
      // Register the paint listener before loadFile/loadURL. A fast startup page
      // can report its first frame before did-finish-load settles.
      const waitForFirstPaint = surface.observeFirstPaint?.();
      await surface.load();
      if (this.settled || this.surface !== surface) return;
      surface.sendStage(this.stage, this.locale);
      surface.show();
      if (this.settled || this.surface !== surface) return;
      this.surfaceShown = true;
      // A hidden BrowserWindow may throttle requestAnimationFrame. Wait only
      // after the native window has been shown so the paint signal is genuine.
      await waitForFirstPaint?.();
      if (this.settled || this.surface !== surface) return;
      try {
        this.onPresentationShown?.();
      } catch {
        // Optional work must not prevent the animation from finishing.
      }
    } catch {
      this.finish();
    }
  }

  private sendStage(stage: StartupPresentationStage): void {
    if (!this.surface || this.settled) return;
    try {
      this.surface.sendStage(stage, this.locale);
    } catch {
      this.surfaceShown = false;
      this.handleSurfaceUnavailable();
    }
  }

  private finish(): void {
    if (this.settled) return;
    this.settled = true;
    this.clearActiveTimers();
    try {
      this.removeClosedListener?.();
    } catch {
      // Listener cleanup must not block main-window startup.
    }
    this.removeClosedListener = null;
    const surface = this.surface;
    this.surface = null;
    try {
      surface?.close();
    } catch {
      // Startup UI cleanup must not prevent the main window from opening.
    }
    this.resolveCompletion();
  }

  private clearActiveTimers(): void {
    if (this.lifetimeTimer !== null) this.clearTimer(this.lifetimeTimer);
    this.lifetimeTimer = null;
  }
}

export async function waitForStartupPresentationBootstrap(
  controller: Pick<StartupPresentationController, "start">,
  timeoutMs = STARTUP_PRESENTATION_BOOT_WAIT_MS,
): Promise<boolean> {
  let timer: Timer | null = null;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
    (timer as Timer & { unref?: () => void }).unref?.();
  });
  const started = controller.start().then(() => true);
  const completed = await Promise.race([started, timeout]);
  if (timer !== null) clearTimeout(timer);
  return completed;
}

export { STARTUP_PRESENTATION_CHANNELS, STARTUP_PRESENTATION_SETTING_KEY };
