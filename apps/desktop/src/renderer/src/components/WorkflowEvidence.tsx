import { Check, ExternalLink, FileWarning, X } from "lucide-react";
import { memo, useMemo, useRef, useState } from "react";
import type { MessagePart } from "../../../shared/domain";
import { useLocale } from "../i18n";
import { collectWorkflowEvidence } from "../lib/workflow-evidence";
import {
  Source,
  Sources,
  SourcesContent,
  SourcesHeader,
  StackTrace,
  StackTraceContent,
  StackTraceHeader,
  TestResults,
  TestResultsContent,
  TestResultsHeader,
} from "./ai-elements";
import { CopyButton } from "./CopyButton";
import { useLocalLinkPreview } from "./SafeLinkPreview";
import "./WorkflowEvidence.css";

type ToolCall = Extract<MessagePart, { type: "tool_call" }>;

/** Optional views of returned evidence, never a substitute for the complete raw output. */
export const WorkflowEvidence = memo(function WorkflowEvidence({
  call,
  output,
  isError = false,
}: {
  call: ToolCall;
  output: string;
  isError?: boolean;
}) {
  const en = useLocale() === "en";
  const evidence = useMemo(
    () => collectWorkflowEvidence(call, output, isError),
    [call, output, isError],
  );
  const container = useRef<HTMLDivElement>(null);
  const linkPreview = useLocalLinkPreview(container, evidence.sources.length > 0);
  const [openError, setOpenError] = useState("");
  if (
    !evidence.sources.length &&
    !evidence.tests &&
    !evidence.testsRequested &&
    !evidence.frames.length &&
    !evidence.enhancedLimitReached
  )
    return null;
  return (
    <div ref={container} className="workflow-evidence" data-testid="workflow-evidence">
      {evidence.sources.length ? (
        <Sources defaultOpen className="workflow-evidence__sources" data-evidence-kind="sources">
          <SourcesHeader>
            <strong>{en ? "Returned sources" : "工具返回来源"}</strong>
            <span>{evidence.sourceCount}</span>
          </SourcesHeader>
          <SourcesContent>
            <ol>
              {evidence.sources.map((source) => (
                <li key={source.href}>
                  <Source
                    href={source.href}
                    title={source.title}
                    onClick={(event) => {
                      event.preventDefault();
                      setOpenError("");
                      void window.mingshen
                        .openExternalUrl(source.href)
                        .catch((error) =>
                          setOpenError(error instanceof Error ? error.message : String(error)),
                        );
                    }}
                  >
                    <span>
                      <strong>{source.title}</strong>
                      <small>
                        {source.host}
                        {source.path === "/" ? "" : source.path}
                      </small>
                    </span>
                    <ExternalLink size={13} aria-hidden="true" />
                  </Source>
                </li>
              ))}
            </ol>
            <p>
              {en
                ? "Links reported by the tool, not independently verified. Opens externally only when selected."
                : "仅展示工具返回的链接，未独立核验；点击后才在外部打开。"}
            </p>
            {evidence.sourceCount > evidence.sources.length ? (
              <p>
                {en
                  ? "More returned links are available in the complete output below."
                  : "更多返回链接请查看下方完整输出。"}
              </p>
            ) : null}
          </SourcesContent>
        </Sources>
      ) : null}
      {evidence.tests ? (
        <TestResults
          defaultOpen
          className="workflow-evidence__tests"
          data-evidence-kind="test-results"
          data-failed={evidence.tests.failed > 0}
        >
          <TestResultsHeader>
            <strong>{en ? "Reported test results" : "输出中的测试统计"}</strong>
            <span>{evidence.tests.format}</span>
          </TestResultsHeader>
          <TestResultsContent>
            <dl>
              <div data-test-status="passed">
                <dt>
                  <Check size={13} aria-hidden="true" />
                  {en ? "Passed" : "通过"}
                </dt>
                <dd>{evidence.tests.passed}</dd>
              </div>
              <div data-test-status="failed">
                <dt>
                  <X size={13} aria-hidden="true" />
                  {en ? "Failed" : "失败"}
                </dt>
                <dd>{evidence.tests.failed}</dd>
              </div>
              <div>
                <dt>{en ? "Skipped" : "跳过"}</dt>
                <dd>{evidence.tests.skipped ?? (en ? "Not reported" : "未报告")}</dd>
              </div>
              <div>
                <dt>{en ? "Total" : "总计"}</dt>
                <dd>{evidence.tests.total}</dd>
              </div>
            </dl>
            <p>
              {en
                ? "Counts reported in this command output; this view does not run or independently verify tests."
                : "统计来自本次命令输出；此视图不执行测试，也不代表独立复测。"}
            </p>
          </TestResultsContent>
        </TestResults>
      ) : evidence.testsRequested ? (
        <section className="workflow-evidence__missing" data-evidence-kind="test-results-missing">
          <FileWarning size={14} aria-hidden="true" />
          <p>
            {en
              ? "No recognizable test counts were returned. Read the complete command output; command success does not establish test success."
              : "未提供可识别的测试统计。请查看完整命令输出；命令成功不等于测试通过。"}
          </p>
        </section>
      ) : null}
      {evidence.frames.length ? (
        <StackTrace className="workflow-evidence__stack" data-evidence-kind="stack-trace">
          <StackTraceHeader status="error">
            <strong>{en ? "Error stack frames" : "错误栈帧"}</strong>
            <span>{evidence.frameCount}</span>
            <code className="workflow-evidence__frame-preview">{evidence.frames[0]?.trim()}</code>
          </StackTraceHeader>
          <StackTraceContent>
            <div className="workflow-evidence__stack-actions">
              <CopyButton
                text={evidence.frames.join("\n")}
                label={en ? "Copy displayed frames" : "复制展示栈帧"}
              />
            </div>
            <pre>{evidence.frames.join("\n")}</pre>
            <p>
              {en
                ? "Frames extracted from the returned error. Complete error and context remain in the raw output."
                : "栈帧提取自返回错误；完整错误及上下文仍保留在原始输出中。"}
            </p>
          </StackTraceContent>
        </StackTrace>
      ) : null}
      {evidence.enhancedLimitReached ? (
        <p className="workflow-evidence__limit">
          {en
            ? "Enhanced views use a bounded excerpt. The original output below is unchanged."
            : "增强视图使用有界摘要；下方原始输出保持完整。"}
        </p>
      ) : null}
      {openError ? (
        <p role="alert" className="workflow-evidence__open-error">
          {en ? "Could not open link: " : "链接打开失败："}
          {openError}
        </p>
      ) : null}
      {linkPreview}
    </div>
  );
});
