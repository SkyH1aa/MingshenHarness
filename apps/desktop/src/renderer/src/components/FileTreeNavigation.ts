export interface FileTreeNavigationRow {
  id: string;
  parentId: string | null;
  directory: boolean;
  expanded?: boolean;
}

export type FileTreeKeyAction = {
  type: "focus" | "expand" | "collapse" | "activate";
  id: string;
};

export function fileTreeReplacementId(
  previous: readonly FileTreeNavigationRow[],
  rows: readonly FileTreeNavigationRow[],
  removedId: string,
): string | null {
  const index = previous.findIndex((row) => row.id === removedId);
  const removed = previous[index];
  if (!removed) return rows[0]?.id ?? null;
  const previousIds = new Set(previous.map((row) => row.id));
  return (
    rows.find((row) => row.parentId === removed.parentId && !previousIds.has(row.id))?.id ??
    rows.find((row) => row.id === removed.parentId)?.id ??
    rows[Math.min(index, rows.length - 1)]?.id ??
    null
  );
}

export function fileTreeKeyAction(
  rows: readonly FileTreeNavigationRow[],
  index: number,
  key: string,
): FileTreeKeyAction | null {
  const row = rows[index];
  if (!row) return null;
  if (key === "Enter" || key === " ") return { type: "activate", id: row.id };
  if (key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End") {
    const target =
      key === "Home"
        ? 0
        : key === "End"
          ? rows.length - 1
          : Math.max(0, Math.min(rows.length - 1, index + (key === "ArrowDown" ? 1 : -1)));
    const destination = rows[target];
    return destination ? { type: "focus", id: destination.id } : null;
  }
  if (key === "ArrowRight" && row.directory) {
    if (!row.expanded) return { type: "expand", id: row.id };
    const child = rows[index + 1];
    if (child?.parentId === row.id) return { type: "focus", id: child.id };
  }
  if (key === "ArrowLeft") {
    if (row.directory && row.expanded) return { type: "collapse", id: row.id };
    if (row.parentId) return { type: "focus", id: row.parentId };
  }
  return null;
}
