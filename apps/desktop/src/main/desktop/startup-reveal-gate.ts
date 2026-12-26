export class StartupRevealGate {
  private revealed = false;
  private closed = false;
  private readonly waiters = new Set<(revealed: boolean) => void>();

  async wait(): Promise<void> {
    if (this.closed) throw new Error("The main window closed before it was shown.");
    if (this.revealed) return;
    const revealed = await new Promise<boolean>((resolve) => this.waiters.add(resolve));
    if (!revealed) throw new Error("The main window was not shown.");
  }

  reveal(): void {
    if (this.closed) return;
    this.revealed = true;
    this.settleWaiters(true);
  }

  cancelPending(): void {
    this.settleWaiters(false);
  }

  close(): void {
    this.closed = true;
    this.settleWaiters(false);
  }

  private settleWaiters(revealed: boolean): void {
    for (const resolve of this.waiters) resolve(revealed);
    this.waiters.clear();
  }
}

export async function waitForStartupVisibility(options: {
  isCurrent(): boolean;
  isVisible(): boolean;
  delay?: () => Promise<void>;
  attempts?: number;
}): Promise<boolean> {
  const delay = options.delay ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 25)));
  const attempts = options.attempts ?? 80;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (!options.isCurrent()) return false;
    if (options.isVisible()) return true;
    await delay();
  }
  return options.isCurrent() && options.isVisible();
}

export class StartupVisibilityConfirmation {
  private revision = 0;
  private active = false;
  private recheck = false;

  constructor(
    private readonly options: {
      isCurrent(): boolean;
      isVisible(): boolean;
      onVisible(): void;
      onFailure(cause: unknown): void;
      delay?: () => Promise<void>;
      attempts?: number;
    },
  ) {}

  request(): void {
    if (!this.options.isCurrent()) return;
    if (this.active) {
      this.recheck = true;
      return;
    }
    this.active = true;
    this.recheck = false;
    void this.confirm(this.revision);
  }

  cancel(): void {
    this.revision++;
    this.active = false;
    this.recheck = false;
  }

  private async confirm(revision: number): Promise<void> {
    const isCurrent = () => revision === this.revision && this.options.isCurrent();
    try {
      const visible = await waitForStartupVisibility({ ...this.options, isCurrent });
      if (!isCurrent()) return;
      if (visible && this.options.isVisible()) {
        this.recheck = false;
        this.options.onVisible();
      } else if (!this.recheck) {
        this.options.onFailure(new Error("The main window did not become visible."));
      }
    } catch (cause) {
      if (isCurrent() && !this.recheck) this.options.onFailure(cause);
    } finally {
      if (revision === this.revision) {
        this.active = false;
        if (this.recheck && this.options.isCurrent()) this.request();
      }
    }
  }
}

export const STARTUP_REVEAL_FALLBACK_MS = 4_000;

type RevealTimer = ReturnType<typeof setTimeout>;

/**
 * Keeps a covered window eligible to paint until its renderer acknowledges
 * the first committed frame. The caller restores the normal Electron
 * background-throttling policy once that acknowledgement is trusted.
 */
export class StartupRendererThrottleGuard {
  private state: "held" | "released" | "closed" = "held";

  constructor(private readonly setThrottlingAllowed: (allowed: boolean) => void) {
    this.setThrottlingAllowed(false);
  }

  hold(): void {
    if (this.state !== "released") return;
    this.state = "held";
    this.setThrottlingAllowed(false);
  }

  resetForReload(): void {
    if (this.state === "closed" || this.state === "held") return;
    this.state = "held";
    this.setThrottlingAllowed(false);
  }

  release(): void {
    if (this.state !== "held") return;
    this.state = "released";
    this.setThrottlingAllowed(true);
  }

  close(): void {
    if (this.state === "closed") return;
    const restoreDefault = this.state === "held";
    this.state = "closed";
    if (restoreDefault) this.setThrottlingAllowed(true);
  }
}

export interface StartupWindowRevealCoordinatorOptions {
  isCurrent(): boolean;
  isVisible(): boolean;
  show(): void;
  reveal(): void;
  onFailure(cause: unknown): void;
  fallbackMs?: number;
  visibilityDelay?: () => Promise<void>;
  visibilityAttempts?: number;
  setTimer?: (callback: () => void, delayMs: number) => RevealTimer;
  clearTimer?: (timer: RevealTimer) => void;
}

/**
 * Keeps the splash above the main window until both native visibility and a
 * renderer-painted acknowledgement succeed. The fallback only asks the OS to
 * show the window behind the splash; it never dismisses the splash by itself.
 */
export class StartupWindowRevealCoordinator {
  private showRequested = false;
  private windowVisible = false;
  private rendererPainted = false;
  private revealed = false;
  private closed = false;
  private fallbackTimer: RevealTimer | null = null;
  private readonly fallbackMs: number;
  private readonly setTimer: (callback: () => void, delayMs: number) => RevealTimer;
  private readonly clearTimer: (timer: RevealTimer) => void;
  private readonly visibilityConfirmation: StartupVisibilityConfirmation;

  constructor(private readonly options: StartupWindowRevealCoordinatorOptions) {
    this.fallbackMs = options.fallbackMs ?? STARTUP_REVEAL_FALLBACK_MS;
    this.setTimer = options.setTimer ?? setTimeout;
    this.clearTimer = options.clearTimer ?? clearTimeout;
    this.visibilityConfirmation = new StartupVisibilityConfirmation({
      isCurrent: () => this.canOperate(),
      isVisible: options.isVisible,
      onVisible: () => this.confirmWindowVisible(),
      onFailure: options.onFailure,
      ...(options.visibilityDelay ? { delay: options.visibilityDelay } : {}),
      ...(options.visibilityAttempts !== undefined ? { attempts: options.visibilityAttempts } : {}),
    });
    this.armFallback();
  }

  requestShow(): void {
    if (!this.canOperate()) return;
    try {
      if (!this.options.isVisible()) this.options.show();
      this.showRequested = true;
    } catch (cause) {
      this.showRequested = false;
      this.options.onFailure(cause);
      this.armFallback();
      return;
    }
    this.visibilityConfirmation.request();
  }

  reportRendererPainted(): void {
    if (this.rendererPainted || !this.canOperate()) return;
    this.rendererPainted = true;
    this.revealIfReady();
  }

  resetRendererPaint(): void {
    if (!this.closed && !this.revealed) this.rendererPainted = false;
  }

  cancelPendingVisibility(): void {
    this.visibilityConfirmation.cancel();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearFallback();
    this.visibilityConfirmation.cancel();
  }

  private canOperate(): boolean {
    return !this.closed && !this.revealed && this.options.isCurrent();
  }

  private confirmWindowVisible(): void {
    if (!this.canOperate()) return;
    this.windowVisible = true;
    this.revealIfReady();
  }

  private revealIfReady(): void {
    if (
      !this.canOperate() ||
      !this.showRequested ||
      !this.windowVisible ||
      !this.rendererPainted ||
      !this.options.isVisible()
    )
      return;
    this.revealed = true;
    this.clearFallback();
    this.visibilityConfirmation.cancel();
    try {
      this.options.reveal();
    } catch (cause) {
      this.options.onFailure(cause);
    }
  }

  private armFallback(): void {
    if (this.fallbackTimer !== null || this.closed || this.revealed) return;
    this.fallbackTimer = this.setTimer(() => {
      this.fallbackTimer = null;
      if (!this.canOperate()) return;
      this.requestShow();
      this.armFallback();
    }, this.fallbackMs);
    (this.fallbackTimer as RevealTimer & { unref?: () => void }).unref?.();
  }

  private clearFallback(): void {
    if (this.fallbackTimer === null) return;
    this.clearTimer(this.fallbackTimer);
    this.fallbackTimer = null;
  }
}

export async function readPolicyAfterReveal<T>(options: {
  waitForReveal: boolean;
  gate: StartupRevealGate;
  isCurrent(): boolean;
  read(): Promise<T>;
}): Promise<T> {
  if (options.waitForReveal) await options.gate.wait();
  if (!options.isCurrent()) throw new Error("The main window is no longer available.");
  return options.read();
}
