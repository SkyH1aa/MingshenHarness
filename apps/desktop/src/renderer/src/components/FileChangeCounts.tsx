import type { FileDiff } from "../../../shared/domain";
import { fileChangeCountsUnavailable, formatByteSize } from "../../../shared/file-change-counts";
import { tr, useLocale } from "../i18n/index";
import { formatCount } from "../lib/format";

export function FileChangeCounts({
  additions,
  deletions,
  countsIncomplete,
  diff,
  sizeBytes,
  classPrefix,
}: {
  additions: number;
  deletions: number;
  countsIncomplete?: boolean | undefined;
  diff?: FileDiff | undefined;
  sizeBytes?: number | undefined;
  classPrefix: "activity-row" | "activity-diff" | "run-summary";
}) {
  useLocale();
  if (countsIncomplete) {
    return <span className="change-counts-incomplete">{tr("行数未完整统计")}</span>;
  }
  if (fileChangeCountsUnavailable({ additions, deletions, diff })) {
    const size = sizeBytes === undefined ? "" : formatByteSize(sizeBytes);
    if (size) return <span className="change-counts-incomplete">{size}</span>;
    return <span className="change-counts-incomplete">{tr("无行数统计")}</span>;
  }
  return (
    <>
      <span className={`${classPrefix}__added`}>+{formatCount(additions)}</span>
      <span className={`${classPrefix}__deleted`}>-{formatCount(deletions)}</span>
    </>
  );
}
