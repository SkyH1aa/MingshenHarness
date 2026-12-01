import { ChevronDown, Workflow } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { MessagePart } from "../../../shared/domain";
import { tr, useLocale } from "../i18n/index";
import { summarizeWorkflowTools } from "../lib/workflow-summary";
import "./WorkflowRecords.css";

type ToolCall = Extract<MessagePart, { type: "tool_call" }>;

export function WorkflowRecords({
  calls,
  hasReasoning,
  orbit,
  failedCount = 0,
  children,
}: {
  calls: readonly ToolCall[];
  hasReasoning: boolean;
  orbit: boolean;
  failedCount?: number;
  children?: ReactNode;
}) {
  useLocale();
  const [visited, setVisited] = useState(false);
  const { count, groups } = summarizeWorkflowTools(calls);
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

  return (
    <details
      className={`workflow-records${orbit ? " orbit-execution-records" : ""}`}
      data-testid="workflow-records"
      data-count={count}
      onToggle={(event) => {
        if (event.target === event.currentTarget && event.currentTarget.open) setVisited(true);
      }}
    >
      <summary title={translatedGroups.join(tr("、"))}>
        <Workflow aria-hidden="true" size={15} />
        <span className="workflow-records__label">{label}</span>
        {failedCount > 0 ? (
          <span className="workflow-records__failed">{tr("{0} 项失败", [failedCount])}</span>
        ) : null}
        <ChevronDown className="workflow-records__chevron" aria-hidden="true" size={14} />
      </summary>
      {visited ? (
        <div className="workflow-records__list orbit-execution-list">{children}</div>
      ) : null}
    </details>
  );
}
