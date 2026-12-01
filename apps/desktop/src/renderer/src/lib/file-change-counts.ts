import type { FileChange } from "../../../shared/domain";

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
  return change?.countsIncomplete ? detail.replace(/^\+\d+\s+-\d+\s*(?:·\s*)?/, "") : detail;
}
