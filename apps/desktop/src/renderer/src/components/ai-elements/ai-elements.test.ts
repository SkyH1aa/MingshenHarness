import { createElement, type ElementType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CodeBlock, CodeBlockContent } from "./code-block";
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  type TraceCollapsibleProps,
  TraceCollapsibleTrigger,
  TraceLine,
} from "./trace";
import {
  ChainOfThought,
  ChainOfThoughtHeader,
  Checkpoint,
  CheckpointContent,
  CheckpointTrigger,
  Plan,
  Queue,
  QueueSection,
  QueueSectionContent,
  QueueSectionHeader,
  Reasoning,
  Source,
  Sources,
  StackTrace,
  Subagent,
  Task,
  Terminal,
  TerminalContent,
  TestResults,
  Tool,
} from "./workflow-elements";

const disclosures: [string, ElementType<TraceCollapsibleProps>][] = [
  ["chain-of-thought", ChainOfThought],
  ["sources", Sources],
  ["stack-trace", StackTrace],
  ["subagent", Subagent],
  ["terminal", Terminal],
  ["test-results", TestResults],
  ["tool", Tool],
  ["task", Task],
  ["reasoning", Reasoning],
  ["plan", Plan],
];
const evaluateOutput = vi.fn();
function ExpensiveOutput() {
  evaluateOutput();
  return createElement("p", null, "large-output");
}

describe("upstream shadcn AI Elements compositions", () => {
  it.each(disclosures)(
    "composes %s using actual Trace slots and native disclosure",
    (kind, Root) => {
      const html = renderToStaticMarkup(
        createElement(
          Root,
          { defaultOpen: true, className: "app-workflow" },
          createElement(ChainOfThoughtHeader, { status: "running" }, "Real visible event"),
          createElement(TraceCollapsibleContent, null, "Real returned output"),
        ),
      );
      expect(html).toContain('data-slot="trace"');
      expect(html).toContain(`<details data-slot="trace-collapsible"`);
      expect(html).toContain(`data-ai-element="${kind}"`);
      expect(html).toContain("app-workflow");
      expect(html).toContain("<summary");
      expect(html).toContain('data-expanded="true"');
      expect(html).toContain('data-slot="trace-line"');
      expect(html).toContain('data-status="running"');
      expect(html).toContain('data-slot="trace-title"');
      expect(html).toContain("Real returned output");
    },
  );

  it("does not evaluate the expensive closed content subtree", () => {
    evaluateOutput.mockClear();
    const html = renderToStaticMarkup(
      createElement(
        Tool,
        null,
        createElement(TraceCollapsibleTrigger, null, "Tool result"),
        createElement(TraceCollapsibleContent, null, createElement(ExpensiveOutput)),
      ),
    );
    expect(evaluateOutput).not.toHaveBeenCalled();
    expect(html).not.toContain("large-output");
    expect(html).toContain('data-expanded="false"');
  });

  it("supports deliberate keepMounted output and controlled open state", () => {
    const html = renderToStaticMarkup(
      createElement(
        TraceCollapsible,
        { open: false, defaultOpen: true },
        createElement(TraceCollapsibleTrigger, null, "Details"),
        createElement(TraceCollapsibleContent, { keepMounted: true }, "preserved-output"),
      ),
    );
    expect(html).toContain('data-expanded="false"');
    expect(html).toContain('class="ai-trace-content" hidden=""');
    expect(html).toContain("preserved-output");
    expect(html).not.toMatch(/<details[^>]* open/);
  });

  it("opens streaming reasoning without inventing reasoning text", () => {
    const html = renderToStaticMarkup(
      createElement(
        Reasoning,
        { isStreaming: true, duration: 2 },
        createElement(TraceCollapsibleTrigger, null, "Provider summary"),
        createElement(TraceCollapsibleContent, null, "Only supplied text"),
      ),
    );
    expect(html).toContain('data-streaming="true"');
    expect(html).toContain('data-duration="2"');
    expect(html).toContain("Only supplied text");
    expect(html).not.toContain("Thinking");
  });

  it("composes queue sections rather than making action buttons part of a summary", () => {
    const html = renderToStaticMarkup(
      createElement(
        Queue,
        { "aria-label": "Pending prompts" },
        createElement(
          QueueSection,
          { defaultOpen: true },
          createElement(QueueSectionHeader, null, "1 queued"),
          createElement(
            QueueSectionContent,
            null,
            createElement(TraceLine, { status: "pending" }, "User prompt"),
            createElement("button", { type: "button" }, "Remove"),
          ),
        ),
      ),
    );
    expect(html).toContain('data-ai-element="queue"');
    expect(html).toContain('data-status="pending"');
    expect(html).not.toMatch(/<summary[^>]*>[\s\S]*<button[\s\S]*<\/summary>/);
  });

  it("renders a checkpoint Marker separator with an actual user action", () => {
    const html = renderToStaticMarkup(
      createElement(
        Checkpoint,
        null,
        createElement(
          CheckpointContent,
          null,
          "Persisted checkpoint",
          createElement(
            CheckpointTrigger,
            { disabled: true, title: "Cannot restore while running" },
            "Restore",
          ),
        ),
      ),
    );
    expect(html).toContain('data-slot="marker"');
    expect(html).toContain('data-variant="separator"');
    expect(html).toContain('data-ai-element="checkpoint"');
    expect(html).toContain('type="button"');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain("<summary");
  });

  it("keeps terminal output selectable and escaped in bounded CodeBlock slots", () => {
    const html = renderToStaticMarkup(
      createElement(
        Terminal,
        { defaultOpen: true },
        createElement(TraceCollapsibleTrigger, null, "Actual command"),
        createElement(TerminalContent, null, "<script>not executable</script>\nline 2"),
      ),
    );
    expect(html).toContain('data-slot="code-block"');
    expect(html).toContain('data-slot="code-block-content"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });

  it("preserves local controlled source links without a preview fetch or embedding", () => {
    const html = renderToStaticMarkup(
      createElement(
        Source,
        { href: "https://example.invalid/docs", onClick: (event) => event.preventDefault() },
        "Returned citation",
      ),
    );
    expect(html).toContain('href="https://example.invalid/docs"');
    expect(html).toContain("Returned citation");
    expect(html).not.toMatch(/<(img|iframe|script)/);
  });

  it("keeps CodeBlock variants and caller-provided accessibility attributes", () => {
    const html = renderToStaticMarkup(
      createElement(
        CodeBlock,
        { variant: "destructive", size: "sm" },
        createElement(CodeBlockContent, { wrap: true, "aria-label": "Raw error output" }, "error"),
      ),
    );
    expect(html).toContain('data-variant="destructive"');
    expect(html).toContain('data-size="sm"');
    expect(html).toContain('aria-label="Raw error output"');
    expect(html).toContain('data-wrap="true"');
  });
});
