import type { MessageBoxOptions } from "electron";
import { describe, expect, it, vi } from "vitest";
import { MainRendererRecovery } from "./renderer-recovery";

const crashed = { reason: "crashed", exitCode: -2147483645 };

function fixture() {
  const state = {
    current: true,
    presented: true,
    quitting: false,
    destroyed: false,
    rendererDestroyed: false,
    visible: true,
    minimized: false,
    documentRevision: 7,
    locale: "zh-CN" as unknown,
  };
  const reload = vi.fn();
  const window = {
    isDestroyed: () => state.destroyed,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
    webContents: { isDestroyed: () => state.rendererDestroyed, reload },
  };
  const showDialog = vi.fn<(options: MessageBoxOptions) => Promise<{ response: number }>>(
    async () => ({ response: 1 }),
  );
  const readLocale = vi.fn(() => state.locale);
  const onFailure = vi.fn();
  const recovery = new MainRendererRecovery({
    window,
    isCurrent: () => state.current,
    isPresented: () => state.presented,
    isQuitting: () => state.quitting,
    documentRevision: () => state.documentRevision,
    readLocale,
    showDialog,
    onFailure,
  });
  return { state, reload, showDialog, readLocale, onFailure, recovery };
}

function holdDialog(context: ReturnType<typeof fixture>) {
  let answer: (response: number) => void = () => undefined;
  context.showDialog.mockImplementationOnce(
    () => new Promise((resolve) => (answer = (response) => resolve({ response }))),
  );
  return (response: number) => answer(response);
}

const unavailableStates = [
  ["current", false],
  ["presented", false],
  ["quitting", true],
  ["destroyed", true],
  ["rendererDestroyed", true],
  ["visible", false],
  ["minimized", true],
] as const;

describe("main renderer recovery", () => {
  it.each(["crashed", "oom"])(
    "waits for explicit acceptance before reloading a %s main renderer",
    async (reason) => {
      const context = fixture();
      const answer = holdDialog(context);
      const pending = context.recovery.handle({ ...crashed, reason });
      expect(context.showDialog).toHaveBeenCalledOnce();
      expect(context.showDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "error",
          buttons: ["重新打开界面", "稍后"],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
          detail: expect.stringContaining("0x80000003"),
        }),
      );
      const options = context.showDialog.mock.calls[0]?.[0];
      expect(options?.detail).toContain(reason === "oom" ? "内存不足" : "意外崩溃");
      expect(options?.detail).toContain("不会重新发送消息或重试任务");
      expect(context.reload).not.toHaveBeenCalled();
      answer(0);
      await pending;
      expect(context.reload).toHaveBeenCalledOnce();
      expect(context.onFailure).not.toHaveBeenCalled();
    },
  );

  it("keeps cancellation inert and uses the saved English locale", async () => {
    const context = fixture();
    context.state.locale = "en";
    await context.recovery.handle(crashed);
    expect(context.showDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "The main interface stopped unexpectedly",
        buttons: ["Reopen interface", "Later"],
        detail: expect.stringContaining("does not resend messages or retry tasks"),
      }),
    );
    expect(context.reload).not.toHaveBeenCalled();
    expect(context.onFailure).not.toHaveBeenCalled();
  });

  it.each([
    "clean-exit",
    "abnormal-exit",
    "killed",
    "launch-failed",
    "integrity-failure",
    "memory-eviction",
  ])("does not prompt or reload for %s", async (reason) => {
    const context = fixture();
    await context.recovery.handle({ ...crashed, reason });
    expect(context.showDialog).not.toHaveBeenCalled();
    expect(context.reload).not.toHaveBeenCalled();
  });

  it.each(unavailableStates)("suppresses the dialog when %s is %s", async (key, value) => {
    const context = fixture();
    context.state[key] = value;
    await context.recovery.handle(crashed);
    expect(context.showDialog).not.toHaveBeenCalled();
    expect(context.reload).not.toHaveBeenCalled();
    expect(context.onFailure).not.toHaveBeenCalled();
  });

  it.each(unavailableStates)(
    "ignores a delayed acceptance when %s becomes %s",
    async (key, value) => {
      const context = fixture();
      const answer = holdDialog(context);
      const pending = context.recovery.handle(crashed);
      context.state[key] = value;
      answer(0);
      await pending;
      expect(context.showDialog).toHaveBeenCalledOnce();
      expect(context.reload).not.toHaveBeenCalled();
    },
  );

  it("ignores a delayed acceptance after the original document loaded or failed again", async () => {
    const context = fixture();
    const answer = holdDialog(context);
    const pending = context.recovery.handle(crashed);
    context.state.documentRevision++;
    answer(0);
    await pending;
    expect(context.reload).not.toHaveBeenCalled();
  });

  it("allows only one pending prompt and never schedules a second recovery", async () => {
    const context = fixture();
    const answer = holdDialog(context);
    const pending = context.recovery.handle(crashed);
    await context.recovery.handle({ reason: "oom", exitCode: 0 });
    expect(context.showDialog).toHaveBeenCalledOnce();
    expect(context.reload).not.toHaveBeenCalled();
    answer(0);
    await pending;
    expect(context.reload).toHaveBeenCalledOnce();
    expect(context.showDialog).toHaveBeenCalledOnce();
  });

  it("does not apply an old prompt to a second renderer failure", async () => {
    const context = fixture();
    const answer = holdDialog(context);
    const pending = context.recovery.handle(crashed);
    context.state.documentRevision++;
    await context.recovery.handle({ reason: "oom", exitCode: 0 });
    answer(0);
    await pending;
    expect(context.reload).not.toHaveBeenCalled();
    expect(context.showDialog).toHaveBeenCalledOnce();
  });

  it("falls back to Chinese when the locale cannot be read", async () => {
    const context = fixture();
    context.readLocale.mockImplementationOnce(() => {
      throw new Error("Settings unavailable");
    });
    await context.recovery.handle(crashed);
    expect(context.showDialog).toHaveBeenCalledWith(
      expect.objectContaining({ buttons: ["重新打开界面", "稍后"] }),
    );
    expect(context.onFailure).not.toHaveBeenCalled();
  });

  it("records a dialog failure and releases the prompt lock without retrying", async () => {
    const context = fixture();
    const cause = new Error("Dialog unavailable");
    context.showDialog.mockRejectedValueOnce(cause);
    await context.recovery.handle(crashed);
    expect(context.onFailure).toHaveBeenCalledWith(cause);
    expect(context.showDialog).toHaveBeenCalledOnce();
    expect(context.reload).not.toHaveBeenCalled();
    await context.recovery.handle(crashed);
    expect(context.showDialog).toHaveBeenCalledTimes(2);
  });

  it("records a reload failure without retrying or keeping the prompt locked", async () => {
    const context = fixture();
    const cause = new Error("Reload unavailable");
    context.showDialog.mockResolvedValue({ response: 0 });
    context.reload.mockImplementationOnce(() => {
      throw cause;
    });
    await context.recovery.handle(crashed);
    expect(context.onFailure).toHaveBeenCalledWith(cause);
    expect(context.reload).toHaveBeenCalledOnce();
    expect(context.showDialog).toHaveBeenCalledOnce();
    await context.recovery.handle(crashed);
    expect(context.reload).toHaveBeenCalledTimes(2);
  });
});
