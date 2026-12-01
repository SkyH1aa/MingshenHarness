import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { MessagePart } from "../../../shared/domain";
import { summarizeWorkflowTools } from "../lib/workflow-summary";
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

  it("shows failed calls in the summary without mounting hidden rich output", () => {
    const html = renderToStaticMarkup(
      createElement(
        WorkflowRecords,
        {
          calls: [call("run_command", "1"), call("read_file", "2")],
          hasReasoning: true,
          orbit: false,
          failedCount: 1,
        },
        createElement("p", null, "reasoning and tool result"),
      ),
    );
    expect(html).toContain('data-testid="workflow-records"');
    expect(html).toContain('data-count="2"');
    expect(html).toContain("2 次工具调用：Shell、读取");
    expect(html).toContain("1 项失败");
    expect(html).not.toContain("reasoning and tool result");
    expect(html).not.toMatch(/<details[^>]*\sopen(?:=|\s|>)/);
  });

  it("keeps reasoning-only records reachable and suppresses truly empty groups", () => {
    const reasoning = renderToStaticMarkup(
      createElement(WorkflowRecords, { calls: [], hasReasoning: true, orbit: true }, "Reasoning"),
    );
    const empty = renderToStaticMarkup(
      createElement(WorkflowRecords, { calls: [], hasReasoning: false, orbit: false }, "Hidden"),
    );
    expect(reasoning).toContain("思考摘要");
    expect(reasoning).not.toContain("Reasoning");
    expect(empty).toBe("");
  });
});
