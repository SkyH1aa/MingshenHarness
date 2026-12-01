import { tr, useLocale } from "../i18n/index";
import { formatCount } from "../lib/format";

export function FileChangeCounts({
  additions,
  deletions,
  countsIncomplete,
  classPrefix,
}: {
  additions: number;
  deletions: number;
  countsIncomplete?: boolean | undefined;
  classPrefix: "activity-row" | "activity-diff" | "run-summary";
}) {
  useLocale();
  if (countsIncomplete) {
    return <span className="change-counts-incomplete">{tr("行数未完整统计")}</span>;
  }
  return (
    <>
      <span className={`${classPrefix}__added`}>+{formatCount(additions)}</span>
      <span className={`${classPrefix}__deleted`}>-{formatCount(deletions)}</span>
    </>
  );
}
