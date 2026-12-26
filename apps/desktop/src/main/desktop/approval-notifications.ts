import { randomBytes } from "node:crypto";
import { type BrowserWindow, Notification } from "electron";
import type { ApprovalDecision, ApprovalRequest, ChatStreamEvent } from "../../shared/domain";
import { recordRuntimeError, sanitizeRuntimeText } from "../diagnostics/runtime-log";
import type { ApprovalBroker } from "../permissions/approval-broker";
import type { Repository } from "../storage/repository";

interface ApprovalRoute {
  request: ApprovalRequest;
  toast: Notification;
}

const SYNC_DELAY_MS = 40;
const MAX_ACTIVE_TOASTS = 6;

export class ApprovalNotifications {
  private readonly routes = new Map<string, ApprovalRoute>();
  private readonly notified = new Set<string>();
  private selectedSessionId: string | null = null;
  private disposed = false;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly onWindowState = () => this.scheduleSync();

  constructor(
    private readonly repository: Repository,
    private readonly window: BrowserWindow,
    private readonly iconPath: string,
    private readonly broker: ApprovalBroker,
    private readonly decide: (input: ApprovalDecision) => void,
    private readonly openSession: (sessionId: string) => void,
    private readonly onError: (message: string) => void,
  ) {
    this.window.on("focus", this.onWindowState);
    this.window.on("blur", this.onWindowState);
    this.window.on("show", this.onWindowState);
    this.window.on("hide", this.onWindowState);
    this.window.on("minimize", this.onWindowState);
    this.window.on("restore", this.onWindowState);
  }

  setActiveSession(sessionId: string | null): void {
    this.selectedSessionId = sessionId;
    this.scheduleSync();
  }

  refreshSettings(): void {
    for (const tag of this.routes.keys()) this.remove(tag);
    this.notified.clear();
    this.scheduleSync();
  }

  handle(event: ChatStreamEvent): void {
    if (this.disposed) return;
    if (
      event.type === "session_removed" ||
      event.type === "run_completed" ||
      event.type === "run_failed" ||
      event.type === "run_interrupted"
    ) {
      for (const [tag, route] of this.routes)
        if (
          route.request.sessionId === event.sessionId &&
          (event.type === "session_removed" || route.request.runId === event.runId)
        )
          this.remove(tag);
      this.scheduleSync();
      return;
    }
    if (event.type === "approval_state" || event.type === "approval_required") this.scheduleSync();
  }

  private foreground(sessionId: string): boolean {
    return (
      this.selectedSessionId === sessionId &&
      this.window.isFocused() &&
      this.window.isVisible() &&
      !this.window.isMinimized()
    );
  }

  private requestKey(request: ApprovalRequest): string {
    return `${request.id}\u0000${request.runId}\u0000${request.toolCallId}`;
  }

  // Coalesce broker and window events into one pass so a burst of parallel approvals
  // cannot build and show native toasts inside the approval request call stack.
  private scheduleSync(): void {
    if (this.disposed || this.syncTimer) return;
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      try {
        this.sync();
      } catch (cause) {
        this.failure(cause);
      }
    }, SYNC_DELAY_MS);
  }

  private sync(): void {
    if (this.disposed || this.window.isDestroyed()) return;
    const pending = this.broker.state().requests;
    const ids = new Set(pending.map((request) => this.requestKey(request)));
    for (const id of this.notified) if (!ids.has(id)) this.notified.delete(id);
    for (const [tag, route] of this.routes) {
      const request = this.broker.get(route.request.id);
      if (
        !request ||
        request.runId !== route.request.runId ||
        request.sessionId !== route.request.sessionId ||
        request.toolCallId !== route.request.toolCallId ||
        request.review?.state === "reviewing" ||
        this.foreground(request.sessionId)
      )
        this.remove(tag);
    }
    const raw = this.repository.getSetting("desktop.notificationSettings");
    const settings = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    if (
      settings.nativeEnabled === false ||
      settings.approvalEnabled === false ||
      !Notification.isSupported()
    )
      return;
    if (this.routes.size >= MAX_ACTIVE_TOASTS) return;
    for (const request of pending) {
      const key = this.requestKey(request);
      if (request.review?.state === "reviewing") {
        this.notified.delete(key);
        continue;
      }
      if (this.notified.has(key) || this.foreground(request.sessionId)) continue;
      if (this.routes.size >= MAX_ACTIVE_TOASTS) break;
      const session = this.repository.getSession(request.sessionId);
      if (!session) continue;
      const english = this.repository.getSetting("desktop.locale") === "en";
      const preview = settings.showPreview !== false;
      const headline = english ? "Approval required" : "等待批准";
      const scope = english ? "Approve allows this operation once." : "批准仅允许本次操作。";
      const body = preview
        ? `${headline} · ${sanitizeRuntimeText(request.toolName).slice(0, 60)}\n${sanitizeRuntimeText(request.summary).replace(/\s+/g, " ").slice(0, 160)}\n${scope}`
        : `${headline}\n${scope}`;
      const tag = randomBytes(8).toString("hex");
      this.notified.add(key);
      try {
        const toast = new Notification({
          id: tag,
          groupId: "mingshen-approvals",
          title: preview ? sanitizeRuntimeText(session.title).slice(0, 120) : "Mingshen Harness",
          body,
          icon: this.iconPath,
          silent: settings.sound === false,
          actions: [
            { type: "button", text: english ? "Approve once" : "批准" },
            { type: "button", text: english ? "Reject" : "拒绝" },
          ],
        });
        this.routes.set(tag, { request, toast });
        toast.on("close", () => {
          if (this.routes.get(tag)?.toast !== toast) return;
          this.routes.delete(tag);
          this.scheduleSync();
        });
        toast.on("click", () => this.open(tag));
        toast.on("action", (event, index) => this.act(tag, event.actionIndex ?? index));
        toast.on("failed", (_event, error) => {
          if (this.routes.get(tag)?.toast !== toast) return;
          this.remove(tag);
          this.failure(error);
          this.scheduleSync();
        });
        toast.show();
      } catch (cause) {
        this.remove(tag);
        this.failure(cause);
        this.scheduleSync();
      }
    }
  }

  activate(details: Electron.ActivationArguments): boolean {
    if (this.disposed) return false;
    const tag = new URLSearchParams(details.arguments).get("tag");
    if (!tag || !this.routes.has(tag)) return false;
    if (details.type === "action") this.act(tag, details.actionIndex);
    else if (details.type === "click") this.open(tag);
    return true;
  }

  private current(tag: string): ApprovalRequest | null {
    const route = this.routes.get(tag);
    if (!route) return null;
    const request = this.broker.get(route.request.id);
    return request &&
      request.sessionId === route.request.sessionId &&
      request.runId === route.request.runId &&
      request.toolCallId === route.request.toolCallId &&
      request.review?.state !== "reviewing" &&
      this.repository.getSession(request.sessionId)
      ? request
      : null;
  }

  private open(tag: string): void {
    try {
      const request = this.current(tag);
      if (request) this.openSession(request.sessionId);
    } catch (cause) {
      this.failure(cause);
    }
  }

  private act(tag: string, index: number | undefined): void {
    if (this.disposed || (index !== 0 && index !== 1)) return;
    let request: ApprovalRequest | null = null;
    try {
      request = this.current(tag);
      if (!request) {
        this.remove(tag);
        return;
      }
      // Consume the exact route before deciding: Windows can emit activation and instance events.
      this.remove(tag);
      this.decide({
        approvalId: request.id,
        decision: index === 0 ? "allow_once" : "deny",
        ...(index === 1
          ? {
              feedback:
                this.repository.getSetting("desktop.locale") === "en"
                  ? "User rejected this operation from the Windows notification."
                  : "用户通过 Windows 通知拒绝了此操作。",
            }
          : {}),
      });
    } catch (cause) {
      this.failure(cause);
      if (request) {
        try {
          this.openSession(request.sessionId);
        } catch (openCause) {
          this.failure(openCause);
        }
      }
    }
  }

  private failure(cause: unknown): void {
    let message = "Native approval notification failed.";
    try {
      message = sanitizeRuntimeText(cause instanceof Error ? cause.message : String(cause));
    } catch {
      // Fall back to a local constant if diagnostics sanitization itself fails.
    }
    try {
      recordRuntimeError("notifications.approval", cause);
    } catch {
      // Diagnostics and UI error reporting must never escape a timer or toast callback.
    }
    try {
      this.onError(message);
    } catch {
      // Keep native notification handlers fail-open so one UI callback cannot become uncaught.
    }
  }

  private remove(tag: string): void {
    const route = this.routes.get(tag);
    this.routes.delete(tag);
    try {
      route?.toast.close();
    } catch (cause) {
      this.failure(cause);
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = null;
    this.window.removeListener("focus", this.onWindowState);
    this.window.removeListener("blur", this.onWindowState);
    this.window.removeListener("show", this.onWindowState);
    this.window.removeListener("hide", this.onWindowState);
    this.window.removeListener("minimize", this.onWindowState);
    this.window.removeListener("restore", this.onWindowState);
    for (const tag of this.routes.keys()) this.remove(tag);
    this.notified.clear();
  }
}
