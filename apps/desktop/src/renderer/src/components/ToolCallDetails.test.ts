import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { MessagePart } from "../../../shared/domain";
import { ToolCallDetails } from "./ToolCallDetails";

vi.mock("../i18n/index", () => ({ useLocale: () => "zh-CN", tr: (text: string) => text }));

describe("tool call receipts", () => {
  for (const orbit of [false, true]) {
    it(`retains failed and denied receipts without result data in ${orbit ? "orbit" : "simple"}`, () => {
      for (const status of ["denied", "failed", "running"] as const) {
        const toolCall: Extract<MessagePart, { type: "tool_call" }> = {
          type: "tool_call",
          name: "exec_command",
          arguments: '{"command":"pnpm test"}',
          callId: "real-call-identity",
          status,
        };
        const html = renderToStaticMarkup(
          createElement(ToolCallDetails, {
            toolCall,
            output: undefined,
            isError: undefined,
            orbit,
          }),
        );
        expect(html).toContain(`data-status="${status}"`);
        expect(html).toContain('data-tool-kind="terminal"');
        expect(html).toContain('data-call-id="real-call-identity"');
        expect(html).toContain('data-ai-element="tool"');
        expect(html).toContain('data-ai-element="terminal"');
        expect(html).not.toContain("tool-call__body");
        expect(html).not.toContain('data-ai-element="test-results"');
      }
    });
  }
  it("shows bounded terminal output without mounting a long raw log", () => {
    const toolCall: Extract<MessagePart, { type: "tool_call" }> = {
      type: "tool_call",
      name: "exec_command",
      arguments: "{}",
      callId: "real-id",
      status: "completed",
    };
    const html = renderToStaticMarkup(
      createElement(ToolCallDetails, {
        toolCall,
        output: `START ${"x".repeat(40_000)} RAW END`,
        isError: false,
        orbit: false,
      }),
    );
    expect(html).toContain('data-status="completed"');
    expect(html).toContain("START ");
    expect(html).not.toContain("RAW END");
    expect(html).not.toContain("workflow-evidence");
  });
  it("shows real returned source links, test counts and delegated work before opening raw logs", () => {
    const scenarios = [
      [
        "web_search",
        "1. Actual guide\nhttps://example.org/guide\nReturned guide",
        "sources",
        "Actual guide",
      ],
      ["exec_command", "# tests 3\n# pass 2\n# fail 1", "test-results", "通过"],
      ["spawn_subagent", "Assigned task 217", "subagent", "Assigned task 217"],
    ] as const;
    for (const orbit of [false, true])
      for (const [name, output, kind, label] of scenarios) {
        const toolCall: Extract<MessagePart, { type: "tool_call" }> = {
          type: "tool_call",
          callId: name,
          name,
          arguments: "{}",
          status: "completed",
        };
        const html = renderToStaticMarkup(
          createElement(ToolCallDetails, { toolCall, output, orbit, isError: false }),
        );
        expect(html).toContain(`data-ai-element="${kind}"`);
        expect(html).toContain(label);
        expect(html).not.toContain('class="tool-call__body"');
      }
  });
  it("keeps long commands and mixed-language targets in their own header slots", () => {
    for (const orbit of [false, true]) {
      const path = `D:\\my project\\中文目录\\${"long-path\\".repeat(20)}example.ts`;
      const command = `git -C "${path}" status --short; ${"echo long-command; ".repeat(30)}`;
      const toolCall: Extract<MessagePart, { type: "tool_call" }> = {
        type: "tool_call",
        name: "exec_command",
        arguments: JSON.stringify({ path, command }),
        callId: "long-terminal",
        status: "completed",
      };
      const html = renderToStaticMarkup(
        createElement(ToolCallDetails, {
          toolCall,
          output: "Actual command output",
          isError: false,
          orbit,
        }),
      );
      expect(html).toMatch(/class="workflow-tool-target"[^>]*>D:\\my project\\中文目录/);
      expect(html).toContain('<span class="workflow-tool-status">完成</span>');
      expect(html.match(/class="workflow-tool-status"/g)).toHaveLength(1);
      expect(html).toContain('data-evidence-kind="terminal"');
      expect(html).toContain("Actual command output");
      expect(html).toContain("git -C &quot;");
      expect(html).not.toContain("tool-call__body");
    }
  });
});
