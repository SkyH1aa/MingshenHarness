import type { FileChange } from "./domain";

type FileChangeCountFields = Pick<FileChange, "additions" | "deletions"> &
  Partial<Pick<FileChange, "countsIncomplete" | "diff" | "sizeBytes">>;

/** Formats a byte count without requiring a file read. */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/**
 * A zero-line change carries no usable line statistics. Binary documents,
 * downloads and restored events may include an empty or context-only diff, so
 * "+0 -0" would still look like an exact textual diff when no line counts
 * exist.
 */
export function fileChangeCountsUnavailable(change: FileChangeCountFields): boolean {
  return change.additions === 0 && change.deletions === 0;
}

/**
 * Formats a compact summary for activity details. Documents and other binary
 * changes use the already-known byte size instead of pretending to have a
 * textual line diff.
 */
export function fileChangeCountSummary(change: FileChangeCountFields): string {
  if (!change.countsIncomplete && !fileChangeCountsUnavailable(change))
    return `+${change.additions} -${change.deletions}`;
  return change.sizeBytes === undefined ? "" : formatByteSize(change.sizeBytes);
}
