export const GIT_BRANCH_FOCUS_RETURN_MS = 5_000;

// A comparison reload temporarily disables its trigger and moves browser focus to body.
export function createGitBranchFocusReturn(trigger: HTMLButtonElement, contextKey: string) {
  const page = trigger.ownerDocument;
  const view = page.defaultView;
  const deadline = Date.now() + GIT_BRANCH_FOCUS_RETURN_MS;
  let disabledSeen = false;
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout>;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    clearTimeout(timer);
    page.removeEventListener("pointerdown", cancel, true);
    page.removeEventListener("keydown", cancel, true);
    page.removeEventListener("focusin", focusChanged, true);
    page.removeEventListener("visibilitychange", cancel, true);
    view?.removeEventListener("blur", cancel);
  };
  const focusChanged = (event: Event) => {
    if (event.target !== trigger && event.target !== page.body) cancel();
  };
  page.addEventListener("pointerdown", cancel, true);
  page.addEventListener("keydown", cancel, true);
  page.addEventListener("focusin", focusChanged, true);
  page.addEventListener("visibilitychange", cancel, true);
  view?.addEventListener("blur", cancel);
  timer = setTimeout(cancel, GIT_BRANCH_FOCUS_RETURN_MS);
  return {
    cancel,
    update(current: HTMLButtonElement | null, currentContext: string, disabled: boolean) {
      if (cancelled) return;
      if (current !== trigger || currentContext !== contextKey || Date.now() >= deadline) {
        cancel();
        return;
      }
      if (disabled) {
        disabledSeen = true;
        return;
      }
      if (!disabledSeen) return;
      const restore =
        trigger.isConnected &&
        !trigger.disabled &&
        page.activeElement === page.body &&
        page.visibilityState === "visible" &&
        page.hasFocus() &&
        !page.querySelector('[aria-modal="true"], [role="alertdialog"], dialog[open]');
      cancel();
      if (restore) trigger.focus({ preventScroll: true });
    },
  };
}
