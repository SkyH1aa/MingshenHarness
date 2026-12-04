/** Reuses the desktop document surface; closing it leaves the caller in place. */
export function openAppChangelog(): void {
  window.dispatchEvent(new CustomEvent("mingshen:document", { detail: "changelog" }));
}
