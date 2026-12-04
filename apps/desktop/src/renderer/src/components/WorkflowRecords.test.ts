import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { MessagePart } from "../../../shared/domain";
import {
  summarizeWorkflowFailures,
  summarizeWorkflowTools,
  workflowPreview,
} from "../lib/workflow-summary";
import { WorkflowRecords } from "./WorkflowRecords";

vi.mock("../i18n/index", () => ({
  useLocale: () => "zh-CN",
  tr: (text: string, values: unknown[] = []) =>
    text.replace(/\{(\d+)\}/g, (_match, index: string) => String(values[Number(index)] ?? "")),
}));

function call(name: string, callId: string): Extract<MessagePart, { type: "tool_call" }> {
  return { type: "tool_call", name, callId, arguments: "{}", status: "completed" };
}

describe("workflow records", () => {
  it("counts actual calls and summarizes categories in their first-seen order", () => {
    expect(
      summarizeWorkflowTools([
        call("run_command", "1"),
        call("web_fetch", "2"),
        call("exec_command", "3"),
        call("read_file", "4"),
        call("glob_files", "5"),
        call("mcp__catalog__query", "6"),
        call("web_download", "7"),
      ]),
    ).toEqual({
      count: 7,
      groups: ["Shell", "Webfetch", "读取", "Glob", "mcp__catalog__query", "网页下载"],
    });
  });

  it("shows failed calls and the recorded steps immediately in the collapsible timeline", () => {
    const html = renderToStaticMarkup(
      createElement(
        WorkflowRecords,
        {
          calls: [call("run_command", "1"), call("read_file", "2")],
          hasReasoning: true,
          orbit: false,
          failedCount: 1,
          latestFailure: { name: "read_file", reason: "File not found" },
        },
        createElement("p", null, "reasoning and tool result"),
      ),
    );
    expect(html).toContain('data-testid="workflow-records"');
    expect(html).toContain('data-count="2"');
    expect(html).toContain("2 次工具调用：Shell、读取");
    expect(html).toContain("1 项失败");
    expect(html).toContain("read_file: File not found");
    expect(html).toContain("reasoning and tool result");
    expect(html).toContain('data-ai-element="chain-of-thought"');
    expect(html).toMatch(/<details[^>]*\sopen(?:=|\s|>)/);
  });

  it("summarizes the latest actual failed call and bounds its plain-text output", () => {
    const denied = { ...call("write_file", "3"), status: "denied" } as const;
    const result = summarizeWorkflowFailures([
      { call: call("read_file", "1"), details: { isError: true, output: "first failure" } },
      { call: call("run_command", "2"), details: { output: "successful result" } },
      { call: denied, details: { output: `Denied\n${"x".repeat(1000)}` } },
    ]);
    expect(result.count).toBe(2);
    expect(result.latest?.name).toBe("write_file");
    expect(result.latest?.reason).toHaveLength(160);
    expect(result.latest?.reason).toMatch(/^Denied x+…$/);
    expect(workflowPreview("one\n\ttwo\u0000three")).toBe("one twothree");
    expect(
      summarizeWorkflowFailures([{ call: call("read_file", "4"), details: undefined }]),
    ).toEqual({ count: 0, latest: null });
  });

  it("keeps reasoning-only records reachable and suppresses truly empty groups", () => {
    const reasoning = renderToStaticMarkup(
      createElement(WorkflowRecords, { calls: [], hasReasoning: true, orbit: true }, "Reasoning"),
    );
    const empty = renderToStaticMarkup(
      createElement(WorkflowRecords, { calls: [], hasReasoning: false, orbit: false }, "Hidden"),
    );
    expect(reasoning).toContain("思考摘要");
    expect(reasoning).toContain("Reasoning");
    expect(empty).toBe("");
  });

  it("attributes running and denied state to actual calls in both themes", () => {
    for (const orbit of [false, true]) {
      const html = renderToStaticMarkup(
        createElement(WorkflowRecords, {
          calls: [
            { ...call("run_command", "one"), status: "running" },
            { ...call("write_file", "two"), status: "denied" },
          ],
          hasReasoning: false,
          orbit,
        }),
      );
      expect(html).toContain('data-workflow-view="visible-records"');
      expect(html).toContain('data-running-count="1"');
      expect(html).toContain('data-denied-count="1"');
      expect(html).toContain("运行中");
      expect(html).toContain("已拒绝");
    }
  });

  it("keeps older records lazy while an active step cannot be hidden by its default", () => {
    const older = renderToStaticMarkup(
      createElement(
        WorkflowRecords,
        {
          calls: [call("read_file", "old")],
          hasReasoning: false,
          orbit: false,
          expandedByDefault: false,
        },
        createElement("p", null, "older full evidence"),
      ),
    );
    const active = renderToStaticMarkup(
      createElement(
        WorkflowRecords,
        {
          calls: [{ ...call("run_command", "live"), status: "running" }],
          hasReasoning: false,
          orbit: true,
          expandedByDefault: false,
        },
        createElement("p", null, "active step evidence"),
      ),
    );
    expect(older).toContain('data-default-expanded="false"');
    expect(older).not.toContain("older full evidence");
    expect(active).toContain("active step evidence");
  });
});
