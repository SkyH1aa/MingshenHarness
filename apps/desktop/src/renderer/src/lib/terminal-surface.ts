/** The terminal canvas needs explicit colors when the workbench palette changes. */
export function terminalSurface(variable: (name: string) => string, day: boolean) {
  const background = variable("--bg");
  const cursor = variable("--focus");
  return {
    background,
    cursor,
    cursorAccent: background,
    selectionBackground: /^#[0-9a-f]{6}$/i.test(cursor)
      ? `${cursor}${day ? "33" : "40"}`
      : variable("--brand-soft"),
  };
}
