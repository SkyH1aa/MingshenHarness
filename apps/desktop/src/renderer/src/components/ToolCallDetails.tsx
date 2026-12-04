import { ChevronRight } from "lucide-react";
import { memo, useMemo, useState } from "react";
import type { MessagePart } from "../../../shared/domain";
import { tr, useLocale } from "../i18n/index";
import { formatToolArguments } from "../lib/activity-details";
import { workflowToolKind, workflowToolState } from "../lib/workflow-evidence";
import {
  CodeBlock,
  CodeBlockContent,
  Subagent,
  SubagentContent,
  SubagentHeader,
  Terminal,
  TerminalContent,
  TerminalHeader,
  Tool,
  ToolContent,
  ToolHeader,
  ToolInput,
  ToolOutput,
} from "./ai-elements";
import { CopyButton } from "./CopyButton";
import { WorkflowEvidence } from "./WorkflowEvidence";
import { WorkflowLinkedText } from "./WorkflowLinkedText";
import "./ToolCallDetails.css";

type ToolCall = Extract<MessagePart, { type: "tool_call" }>;

function parseArguments(value: string): Record<string, unknown> {
  if (value.length > 256 * 1024) return {};
  try {
    const parsed: unknown = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export const ToolCallDetails = memo(function ToolCallDetails({
  toolCall,
  output,
  isError,
  orbit,
  activityStatus,
}: {
  toolCall: ToolCall;
  output: string | undefined;
  isError: boolean | undefined;
  orbit: boolean;
  activityStatus?: "running" | "completed" | "failed" | "denied";
}) {
  const en = useLocale() === "en";
  const [open, setOpen] = useState(false);
  const parsed = useMemo(() => parseArguments(toolCall.arguments), [toolCall.arguments]);
  const stringArg = (key: string) => (typeof parsed[key] === "string" ? parsed[key] : "");
  const command = stringArg("command");
  const target = stringArg("path") || stringArg("query") || stringArg("url");
  const formatted = useMemo(
    () => (open ? formatToolArguments(toolCall.arguments) : ""),
    [open, toolCall.arguments],
  );
  const hasResult = output !== undefined;
  const status = workflowToolState(
    activityStatus ? { ...toolCall, status: activityStatus } : toolCall,
    output,
    isError,
  );
  const kind = workflowToolKind(toolCall.name);
  const statusLabel = {
    requested: tr("已请求"),
    running: tr("运行中"),
    completed: tr("完成"),
    failed: tr("失败"),
    denied: tr("已拒绝"),
  }[status];
  const traceStatus =
    status === "failed" || status === "denied"
      ? "error"
      : status === "running"
        ? "running"
        : status === "requested"
          ? "pending"
          : undefined;
  const childLabel = stringArg("label") || stringArg("agent") || stringArg("task_id");

  return (
    <Tool
      defaultOpen
      className={`${
        status === "failed" || status === "denied"
          ? "tool-call tool-call--error"
          : "tool-call tool-call--expanded"
      }${orbit ? " orbit-execution-step" : ""}`}
      data-status={status}
      data-call-id={toolCall.callId}
      data-tool-kind={kind}
    >
      <ToolHeader {...(traceStatus ? { status: traceStatus } : {})}>
        <code className="workflow-tool-name">{toolCall.name}</code>
        {target ? (
          <span className="workflow-tool-target" title={target.slice(0, 600)}>
            {target.slice(0, 180)}
          </span>
        ) : null}
        <span className="workflow-tool-status">{statusLabel}</span>
      </ToolHeader>
      <ToolContent>
        {kind === "terminal" ? (
          <Terminal defaultOpen className="workflow-terminal" data-evidence-kind="terminal">
            <TerminalHeader>
              <strong>{en ? "Terminal" : "终端"}</strong>
              {command ? <code>{command.slice(0, 220)}</code> : null}
            </TerminalHeader>
            <TerminalContent>
              {output ? (
                <CodeBlock size="sm">
                  <CodeBlockContent wrap>
                    <WorkflowLinkedText text={output} maxLength={520} />
                  </CodeBlockContent>
                </CodeBlock>
              ) : (
                <small>{hasResult ? (en ? "No output" : "无输出") : statusLabel}</small>
              )}
            </TerminalContent>
          </Terminal>
        ) : null}
        {kind === "subagent" ? (
          <Subagent defaultOpen className="workflow-subagent" data-evidence-kind="subagent">
            <SubagentHeader>
              <strong>{en ? "Subagent" : "子 Agent"}</strong>
              {childLabel ? <span>{childLabel.slice(0, 120)}</span> : null}
            </SubagentHeader>
            <SubagentContent>
              {stringArg("task") ? (
                <p>
                  <WorkflowLinkedText text={stringArg("task")} maxLength={360} />
                </p>
              ) : null}
              {output ? (
                <pre>
                  <WorkflowLinkedText text={output} maxLength={520} />
                </pre>
              ) : null}
            </SubagentContent>
          </Subagent>
        ) : null}
        {hasResult ? (
          <WorkflowEvidence call={toolCall} output={output} isError={isError ?? false} />
        ) : null}
        <details
          className="workflow-raw"
          onToggle={(event) => {
            if (event.target === event.currentTarget) setOpen(event.currentTarget.open);
          }}
        >
          <summary>
            <ChevronRight size={12} aria-hidden="true" />
            {en ? "Input and full output" : "参数与完整输出"}
          </summary>
          {open ? (
            <div className="tool-call__body">
              <div className="tool-call__receipt">
                <span>{en ? "Call ID" : "调用标识"}</span>
                <code>{toolCall.callId}</code>
              </div>
              {command ? (
                <section>
                  <header className="tool-call__section-heading">
                    <strong>{tr("\u547D\u4EE4")}</strong>
                    <CopyButton text={command} label={tr("复制完整内容")} />
                  </header>
                  <pre>{command}</pre>
                </section>
              ) : null}
              <section>
                <header className="tool-call__section-heading">
                  <strong>{tr("\u53C2\u6570")}</strong>
                  <CopyButton text={formatted} label={tr("复制完整内容")} />
                </header>
                <ToolInput>{formatted}</ToolInput>
              </section>
              {hasResult ? (
                <section>
                  <header className="tool-call__section-heading">
                    <strong>
                      {kind === "terminal"
                        ? en
                          ? "Terminal output · complete"
                          : "终端输出 · 完整"
                        : en
                          ? "Raw output · complete"
                          : "原始输出 · 完整"}
                    </strong>
                    <CopyButton text={output} label={tr("复制完整内容")} />
                  </header>
                  <ToolOutput>
                    <WorkflowLinkedText text={output} />
                  </ToolOutput>
                </section>
              ) : null}
            </div>
          ) : null}
        </details>
      </ToolContent>
    </Tool>
  );
});
