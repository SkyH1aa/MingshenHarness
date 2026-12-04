export function composerInputSizing(): "native" | "measured" {
  return typeof CSS !== "undefined" && CSS.supports("field-sizing", "content")
    ? "native"
    : "measured";
}

export function resizeComposerInput(field: HTMLTextAreaElement | null): void {
  if (!field || field.dataset.composerAutosize === "native") return;
  field.style.height = "auto";
  field.style.height = `${Math.min(240, field.scrollHeight)}px`;
}

export function resetComposerInputHeight(field: HTMLTextAreaElement | null): void {
  if (!field || field.dataset.composerAutosize === "native") return;
  field.style.height = "auto";
}
