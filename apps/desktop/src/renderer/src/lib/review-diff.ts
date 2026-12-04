import type { FileDiff } from "../../../shared/domain";

export interface ReviewHunk {
  index: number;
  oldLine: number | null;
  newLine: number | null;
}

export interface DiffPresentation {
  hunks: ReviewHunk[];
  copyText: string;
  columns: number;
}

/** Git and recorded tool changes both supply numbered rows, with gaps between hunks. */
export function prepareReviewDiff(diff: FileDiff): DiffPresentation {
  const hunks: ReviewHunk[] = [];
  const text: string[] = [];
  let oldLine: number | null = null;
  let newLine: number | null = null;
  let columns = 0;
  for (const [index, row] of diff.lines.entries()) {
    if (
      index === 0 ||
      (oldLine !== null && row.oldLine !== null && row.oldLine !== oldLine + 1) ||
      (newLine !== null && row.newLine !== null && row.newLine !== newLine + 1)
    ) {
      hunks.push({ index, oldLine: row.oldLine, newLine: row.newLine });
      oldLine = null;
      newLine = null;
    }
    oldLine = row.oldLine ?? oldLine;
    newLine = row.newLine ?? newLine;
    text.push(`${row.type === "added" ? "+" : row.type === "removed" ? "-" : " "}${row.text}`);
    columns = Math.max(columns, row.text.length);
  }
  return { hunks, copyText: text.join("\n"), columns };
}
