import type { FileChange } from "../../../shared/domain";
import { fileChangeCountsUnavailable } from "../../../shared/file-change-counts";

type FileChangeCounts = Pick<FileChange, "additions" | "deletions" | "countsIncomplete">;

export function combineFileChangeCounts(
  previous: FileChangeCounts | undefined,
  current: FileChangeCounts,
): FileChangeCounts {
  return {
    additions: (previous?.additions ?? 0) + current.additions,
    deletions: (previous?.deletions ?? 0) + current.deletions,
    ...(previous?.countsIncomplete || current.countsIncomplete ? { countsIncomplete: true } : {}),
  };
}

export function fileChangeActivityDetail(
  detail: string,
  change: FileChange | null | undefined,
): string {
  if (!change) return detail;
  if (change.countsIncomplete) return detail.replace(/^\+\d+\s+-\d+\s*(?:·\s*)?/, "");
  if (fileChangeCountsUnavailable(change)) return detail.replace(/^\+0\s+-0\s*(?:·\s*)?/, "");
  return detail;
}
