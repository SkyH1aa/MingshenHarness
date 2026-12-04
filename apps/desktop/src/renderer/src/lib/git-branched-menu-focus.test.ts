import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGitBranchFocusReturn, GIT_BRANCH_FOCUS_RETURN_MS } from "./git-branched-menu-focus";

function fixture() {
  const body = {};
  const view = new EventTarget();
  const page = Object.assign(new EventTarget(), {
    body,
    activeElement: body as object | null,
    visibilityState: "visible",
    defaultView: view,
    hasFocus: vi.fn(() => true),
    querySelector: vi.fn((): object | null => null),
  });
  const focus = vi.fn();
  const trigger = { ownerDocument: page, isConnected: true, disabled: false, focus };
  focus.mockImplementation(() => {
    page.activeElement = trigger;
  });
  const button = trigger as unknown as HTMLButtonElement;
  const restore = createGitBranchFocusReturn(button, "session-a/root-a/active");
  const update = (disabled: boolean, context = "session-a/root-a/active") => {
    trigger.disabled = disabled;
    if (disabled) page.activeElement = body;
    restore.update(button, context, disabled);
  };
  const focusIn = (target: object) => {
    page.activeElement = target;
    const event = new Event("focusin");
    Object.defineProperty(event, "target", { value: target });
    page.dispatchEvent(event);
  };
  return { page, view, trigger, button, focus, restore, update, focusIn };
}

describe("bounded comparison-menu focus return", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("restores body focus once after a loading disable cycle without scrolling", () => {
    const state = fixture();
    const removed = vi.spyOn(state.page, "removeEventListener");
    state.update(true);
    state.update(true);
    state.update(false);
    state.update(true);
    state.update(false);
    expect(state.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    expect(removed).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not schedule focus without an observed loading disable", () => {
    const state = fixture();
    state.update(false);
    expect(state.focus).not.toHaveBeenCalled();
    state.restore.cancel();
  });

  it.each(["trigger", "input", "null"])("requires activeElement to be body, not %s", (target) => {
    const state = fixture();
    state.update(true);
    state.page.activeElement =
      target === "trigger" ? state.trigger : target === "input" ? {} : null;
    state.update(false);
    expect(state.focus).not.toHaveBeenCalled();
  });

  it("does not reclaim focus after another control was focused and later blurred", () => {
    const state = fixture();
    state.update(true);
    state.focusIn({});
    state.page.activeElement = state.page.body;
    state.update(false);
    expect(state.focus).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["pointerdown", "keydown", "visibilitychange"])("cancels on intervening %s", (type) => {
    const state = fixture();
    state.update(true);
    state.page.dispatchEvent(new Event(type));
    state.update(false);
    expect(state.focus).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels on window blur rather than reclaiming focus on return", () => {
    const state = fixture();
    state.update(true);
    state.view.dispatchEvent(new Event("blur"));
    state.update(false);
    expect(state.focus).not.toHaveBeenCalled();
  });

  it.each(["session-b/root-a/active", "session-a/root-b/active", "session-a/root-a/inactive"])(
    "cancels a changed context: %s",
    (context) => {
      const state = fixture();
      state.update(true);
      state.update(true, context);
      state.update(false);
      expect(state.focus).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("does not transfer restoration to a replacement trigger", () => {
    const state = fixture();
    state.update(true);
    state.restore.update(
      { ...state.trigger } as unknown as HTMLButtonElement,
      "session-a/root-a/active",
      false,
    );
    state.update(false);
    expect(state.focus).not.toHaveBeenCalled();
  });

  it.each(["disconnected", "disabled", "hidden", "unfocused", "modal"])(
    "does not focus while %s",
    (condition) => {
      const state = fixture();
      state.update(true);
      state.trigger.disabled = condition === "disabled";
      if (condition === "disconnected") state.trigger.isConnected = false;
      if (condition === "hidden") state.page.visibilityState = "hidden";
      if (condition === "unfocused") state.page.hasFocus.mockReturnValue(false);
      if (condition === "modal") state.page.querySelector.mockReturnValue({});
      state.restore.update(state.button, "session-a/root-a/active", false);
      expect(state.focus).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("expires instead of restoring after a long-running reload", () => {
    const state = fixture();
    state.update(true);
    vi.advanceTimersByTime(GIT_BRANCH_FOCUS_RETURN_MS);
    state.update(false);
    expect(state.focus).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels and removes all observers on unmount", () => {
    const state = fixture();
    const removed = vi.spyOn(state.page, "removeEventListener");
    const removedView = vi.spyOn(state.view, "removeEventListener");
    state.update(true);
    state.restore.cancel();
    state.restore.cancel();
    state.update(false);
    expect(state.focus).not.toHaveBeenCalled();
    expect(removed).toHaveBeenCalledTimes(4);
    expect(removedView).toHaveBeenCalledExactlyOnceWith("blur", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });
});
