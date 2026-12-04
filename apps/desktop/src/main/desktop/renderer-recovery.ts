import type { MessageBoxOptions } from "electron";

interface RecoveryWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  webContents: {
    isDestroyed(): boolean;
    reload(): void;
  };
}

export class MainRendererRecovery {
  private pending = false;

  constructor(
    private readonly options: {
      window: RecoveryWindow;
      isCurrent(): boolean;
      isPresented(): boolean;
      isQuitting(): boolean;
      documentRevision(): number;
      readLocale(): unknown;
      showDialog(options: MessageBoxOptions): Promise<{ response: number }>;
      onFailure(cause: unknown): void;
    },
  ) {}

  async handle(details: { reason: string; exitCode: number }): Promise<void> {
    if (this.pending || (details.reason !== "crashed" && details.reason !== "oom")) return;
    this.pending = true;
    try {
      if (!this.canRecover()) return;
      const revision = this.options.documentRevision();
      let english = false;
      try {
        english = this.options.readLocale() === "en";
      } catch {
        english = false;
      }
      const exitCode = `${details.exitCode} (0x${(details.exitCode >>> 0).toString(16).padStart(8, "0")})`;
      const diagnosis = english
        ? `Reason: ${details.reason}\nExit code: ${exitCode}`
        : `原因：${details.reason}\n退出代码：${exitCode}`;
      const explanation =
        details.reason === "oom"
          ? english
            ? "The main interface ran out of memory."
            : "主界面的渲染进程因内存不足而退出。"
          : english
            ? "The main interface's renderer process crashed."
            : "主界面的渲染进程意外崩溃。";
      const result = await this.options.showDialog({
        type: "error",
        title: "Mingshen Harness",
        message: english ? "The main interface stopped unexpectedly" : "主界面意外中断",
        detail: `${explanation}\n\n${
          english
            ? "Reopen the interface to view saved state. Unsaved interface content may be lost. Reopening does not resend messages or retry tasks."
            : "可以重新打开界面以查看已保存的状态。尚未保存的界面内容可能丢失。重新打开界面不会重新发送消息或重试任务。"
        }\n\n${diagnosis}`,
        buttons: english ? ["Reopen interface", "Later"] : ["重新打开界面", "稍后"],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (
        result.response === 0 &&
        revision === this.options.documentRevision() &&
        this.canRecover()
      )
        this.options.window.webContents.reload();
    } catch (cause) {
      this.options.onFailure(cause);
    } finally {
      this.pending = false;
    }
  }

  private canRecover(): boolean {
    const window = this.options.window;
    return (
      this.options.isCurrent() &&
      this.options.isPresented() &&
      !this.options.isQuitting() &&
      !window.isDestroyed() &&
      !window.webContents.isDestroyed() &&
      window.isVisible() &&
      !window.isMinimized()
    );
  }
}
