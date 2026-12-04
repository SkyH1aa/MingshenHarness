import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { MessagePart } from "../../../shared/domain";
import { WorkflowEvidence } from "./WorkflowEvidence";

vi.mock("../i18n", () => ({ useLocale: () => "zh-CN", tr: (text: string) => text }));

const call = (name: string, command = ""): Extract<MessagePart, { type: "tool_call" }> => ({
  type: "tool_call",
  name,
  callId: "returned-call",
  arguments: JSON.stringify({ command }),
  status: "completed",
});
const render = (name: string, output: string, command = "", isError = false) =>
  renderToStaticMarkup(
    createElement(WorkflowEvidence, { call: call(name, command), output, isError }),
  );

describe("workflow evidence views", () => {
  it("shows only returned source metadata and no remote previews", () => {
    const html = render(
      "web_search",
      "1. Real returned title\nhttps://example.com/actual\nReturned snippet",
    );
    expect(html).toContain('data-evidence-kind="sources"');
    expect(html).toContain('href="https://example.com/actual"');
    expect(html).toContain("未独立核验");
    expect(html).not.toMatch(/<(?:img|iframe|video|script)\b/i);
    expect(render("exec_command", "See https://example.com")).toBe("");
  });
  it("renders explicit test counts but never infers results from exit status", () => {
    const html = render("exec_command", "Tests 2 passed | 1 failed (3)", "pnpm test");
    expect(html).toContain('data-evidence-kind="test-results"');
    expect(html).toContain('data-failed="true"');
    expect(html).toContain("不代表独立复测");
    const missing = render("exec_command", "Process exited with code 0", "pnpm test");
    expect(missing).toContain('data-evidence-kind="test-results-missing"');
    expect(missing).toContain("命令成功不等于测试通过");
    expect(missing).not.toContain('data-test-status="passed"');
  });
  it("keeps error frames collapsible and treats frame text as inert text", () => {
    const html = render(
      "exec_command",
      "Error\n at <img src=x> (src/actual.ts:12:3)\n at other (src/other.ts:3)",
      "",
      true,
    );
    expect(html).toContain('data-evidence-kind="stack-trace"');
    expect(html).toContain("src/actual.ts:12:3");
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("src/other.ts:3");
    expect(html).not.toMatch(/<details[^>]*\sopen(?:=|\s|>)/);
    expect(html).not.toMatch(/<img\b/);
  });
});
