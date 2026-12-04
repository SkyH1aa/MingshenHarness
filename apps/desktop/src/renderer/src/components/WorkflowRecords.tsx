import { CircleDot, ShieldX } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import type { MessagePart } from "../../../shared/domain";
import { tr, useLocale } from "../i18n/index";
import { summarizeWorkflowTools } from "../lib/workflow-summary";
import { ChainOfThought, ChainOfThoughtContent, ChainOfThoughtHeader } from "./ai-elements";
import "./WorkflowRecords.css";

type ToolCall = Extract<MessagePart, { type: "tool_call" }>;

export function WorkflowRecords({
  calls,
  hasReasoning,
  orbit,
  failedCount = 0,
  latestFailure = null,
  expandedByDefault = true,
  children,
}: {
  calls: readonly ToolCall[];
  hasReasoning: boolean;
  orbit: boolean;
  failedCount?: number;
  latestFailure?: { name: string; reason: string } | null;
  expandedByDefault?: boolean;
  children?: ReactNode;
}) {
  useLocale();
  const { count, groups } = summarizeWorkflowTools(calls);
  const runningCount = calls.filter((call) => call.status === "running").length;
  const deniedCount = calls.filter((call) => call.status === "denied").length;
  const revealSteps = expandedByDefault || runningCount > 0;
  const [open, setOpen] = useState(revealSteps);
  // A paged/rewritten turn may become the latest without remounting its row.
  // Reveal it, but do not close an older row the reader already opened/selected.
  useEffect(() => {
    if (revealSteps) setOpen(true);
  }, [revealSteps]);
  if (!count && !hasReasoning) return null;
  const translatedGroups = groups.map((group) => tr(group));
  const visibleGroups = translatedGroups.slice(0, 4).join(tr("、"));
  const remaining = translatedGroups.length - 4;
  const label = count
    ? tr("{0} 次工具调用：{1}", [
        count,
        remaining > 0 ? `${visibleGroups} ${tr("等 {0} 类", [remaining])}` : visibleGroups,
      ])
    : tr("思考摘要");
  const failureLabel = latestFailure
    ? [latestFailure.name, latestFailure.reason].filter(Boolean).join(": ")
    : "";

  return (
    <ChainOfThought
      open={open}
      onOpenChange={setOpen}
      className={`workflow-records${orbit ? " orbit-execution-records" : ""}`}
      data-testid="workflow-records"
      data-count={count}
      data-running-count={runningCount}
      data-denied-count={deniedCount}
      data-workflow-view="visible-records"
      data-default-expanded={expandedByDefault}
    >
      <ChainOfThoughtHeader title={translatedGroups.join(tr("、"))}>
        <span className="workflow-records__label">{label}</span>
        {runningCount ? (
          <span className="workflow-records__state">
            <CircleDot size={12} aria-hidden="true" />
            {tr("运行中")} {runningCount}
          </span>
        ) : null}
        {deniedCount ? (
          <span className="workflow-records__state workflow-records__state--denied">
            <ShieldX size={12} aria-hidden="true" />
            {tr("已拒绝")} {deniedCount}
          </span>
        ) : null}
        {failedCount > 0 ? (
          <span className="workflow-records__failed" title={failureLabel || undefined}>
            {tr("{0} 项失败", [failedCount])}
            {failureLabel ? ` · ${failureLabel}` : ""}
          </span>
        ) : null}
      </ChainOfThoughtHeader>
      <ChainOfThoughtContent className="workflow-records__list orbit-execution-list">
        {children}
      </ChainOfThoughtContent>
    </ChainOfThought>
  );
}
