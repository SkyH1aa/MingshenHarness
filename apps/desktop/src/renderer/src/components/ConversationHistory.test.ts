import { DOMParser } from "@xmldom/xmldom";
import { createElement, Fragment, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ActivityEvent, MessagePart, SessionMessage } from "../../../shared/domain";
import { collectActiveToolDetails, collectToolDetails } from "../lib/activity-details";
import { orbitTranscript } from "../lib/orbit-transcript";
import { ActivityTrail, ConversationHistory } from "./ChatView";

vi.mock("../i18n/index", () => ({
  useLocale: () => "zh-CN",
  getLocale: () => "zh-CN",
  tr: (text: string, values: unknown[] = []) =>
    text.replace(/\{(\d+)\}/g, (_match, index: string) => String(values[Number(index)] ?? "")),
}));
vi.mock("./DialogProvider", () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock("./MarkdownLite", () => ({
  MarkdownLite: ({ text }: { text: string }) => createElement("p", null, text),
}));
vi.mock("./VirtualConversation", () => ({
  VirtualConversation: ({
    items,
    renderItem,
  }: {
    items: unknown[];
    renderItem: (item: unknown) => ReactNode;
  }) => createElement(Fragment, null, ...items.map(renderItem)),
}));

const noop = () => undefined;
function message(
  id: string,
  seq: number,
  parts: MessagePart[],
  role: SessionMessage["role"] = "assistant",
): SessionMessage {
  return {
    id,
    seq,
    parts,
    role,
    sessionId: "session",
    createdAt: `2026-12-03T10:00:${String(seq).padStart(2, "0")}.000Z`,
  };
}
function call(
  callId: string,
  status: "completed" | "denied" | "running" = "completed",
): Extract<MessagePart, { type: "tool_call" }> {
  return {
    type: "tool_call",
    callId,
    name: callId === "denied" ? "write_file" : "exec_command",
    arguments: '{"command":"pnpm test"}',
    status,
  };
}
function history(messages: SessionMessage[], orbit: boolean, activities: ActivityEvent[] = []) {
  const toolDetails = collectToolDetails(messages);
  const activeToolDetails = collectActiveToolDetails(activities, toolDetails, true);
  return createElement(
    Fragment,
    null,
    createElement(ConversationHistory, {
      items: orbitTranscript(messages),
      scrollRef: { current: null },
      virtualRef: { current: null },
      sessionId: "session",
      child: false,
      workspacePath: null,
      orbit,
      messages,
      toolDetails,
      activeToolDetails,
      truncatedMessageIds: new Set<string>(),
      onOpenWorkspace: noop,
      onRewriteMessage: async () => undefined,
      onModePreparationChange: noop,
      rewriteDisabled: false,
      editingLocked: false,
      onOpenError: noop,
      onOpenFile: noop,
      allowLocalFiles: false,
    }),
    activities.length
      ? createElement(ActivityTrail, {
          orbit,
          activities,
          verifications: [],
          toolDetails,
          messages,
          onOpenFile: noop,
        })
      : null,
  );
}

describe("persisted conversation workflow paths", () => {
  for (const orbit of [false, true]) {
    it(`shows the latest interrupted/denied bodyless turn and lazily keeps older steps in ${orbit ? "Orbit" : "Simple"}`, () => {
      const messages = [
        message("old-user", 1, [{ type: "text", text: "Old question" }], "user"),
        message("old-assistant", 2, [call("old")]),
        message("user", 3, [{ type: "text", text: "Latest question" }], "user"),
        message("steps", 4, [call("latest"), call("denied", "denied")]),
        message(
          "result",
          5,
          [
            { type: "tool_result", callId: "latest", output: "Passed local test", isError: false },
            { type: "tool_result", callId: "denied", output: "Approval denied", isError: true },
          ],
          "tool",
        ),
      ];
      const html = renderToStaticMarkup(history(messages, orbit));
      expect(html.match(/data-message-id="user"/g)).toHaveLength(1);
      expect(html).not.toContain('data-call-id="old"');
      expect(html.match(/data-call-id="latest"/g)).toHaveLength(1);
      expect(html.match(/data-call-id="denied"/g)).toHaveLength(1);
      expect(html).toContain('data-ai-element="terminal"');
      expect(html).toContain("Passed local test");
      expect(html).toContain("1 项失败");
      expect(html).toContain('data-status="denied"');
      expect(html).not.toContain("tool-call__body");
    });

    it(`keeps mixed assistant text and its tool steps visible in ${orbit ? "Orbit" : "Simple"}`, () => {
      const html = renderToStaticMarkup(
        history(
          [message("mixed", 1, [{ type: "text", text: "Checking now" }, call("mixed-call")])],
          orbit,
        ),
      );
      expect(html).toContain("Checking now");
      expect(html.match(/data-call-id="mixed-call"/g)).toHaveLength(1);
      expect(html).toContain("pnpm test");
    });

    it(`hands a persisted active tool to the live trail once, then back to history in ${orbit ? "Orbit" : "Simple"}`, () => {
      const messages = [
        message("user", 1, [{ type: "text", text: "Execute" }], "user"),
        message("steps", 2, [call("active", "running")]),
      ];
      const activity: ActivityEvent = {
        id: "run:active",
        runId: "run",
        sessionId: "session",
        toolName: "exec_command",
        kind: "command",
        title: "Running local test",
        detail: "pnpm test",
        status: "running",
        startedAt: messages[1]?.createdAt ?? "",
        completedAt: null,
        durationMs: null,
        fileChange: null,
      };
      const active = renderToStaticMarkup(history(messages, orbit, [activity]));
      const settled = renderToStaticMarkup(history(messages, orbit));
      expect(active.match(/data-call-id="active"/g)).toHaveLength(1);
      expect(active).toContain('data-activity-id="run:active"');
      expect(settled.match(/data-call-id="active"/g)).toHaveLength(1);
      expect(settled).not.toContain('data-activity-id="run:active"');
    });

    it(`keeps elapsed time, the actual outcome and optional diff in one cell in ${orbit ? "Orbit" : "all non-Orbit styles"}`, () => {
      for (const withDiff of [false, true]) {
        const path = `D:\\workspace with spaces\\项目\\${"nested-folder\\".repeat(16)}source.ts`;
        const toolCall: Extract<MessagePart, { type: "tool_call" }> = {
          ...call("read"),
          name: "read_file",
          arguments: JSON.stringify({ path }),
        };
        const messages = [
          message("call", 1, [toolCall]),
          message(
            "result",
            2,
            [
              {
                type: "tool_result",
                callId: "read",
                output: "Actual file content",
                isError: false,
                outcome: {
                  status: "success",
                  effect: "none",
                  retryable: false,
                  codes: [],
                  validation: { status: "validated", source: "builtin" },
                  evidence: [],
                },
              },
            ],
            "tool",
          ),
        ];
        const activity: ActivityEvent = {
          id: "run:read",
          runId: "run",
          sessionId: "session",
          toolName: "read_file",
          kind: "read",
          title: withDiff ? `Update file ${path}` : `浏览目录 ${path}`,
          detail: path,
          status: "completed",
          startedAt: messages[0]?.createdAt ?? "",
          completedAt: messages[1]?.createdAt ?? "",
          durationMs: 316,
          fileChange: withDiff
            ? {
                path,
                changeType: "modified",
                additions: 1,
                deletions: 0,
                diff: {
                  truncated: false,
                  lines: [{ type: "added", newLine: 1, oldLine: null, text: "changed" }],
                },
              }
            : null,
        };
        const html = renderToStaticMarkup(
          createElement(ActivityTrail, {
            orbit,
            activities: [activity],
            verifications: [],
            toolDetails: collectToolDetails(messages),
            messages,
            onOpenFile: noop,
          }),
        );
        const document = new DOMParser().parseFromString(`<root>${html}</root>`, "application/xml");
        const spans = Array.from(document.getElementsByTagName("span"));
        const metadata = spans.find(
          (element) => element.getAttribute("class") === "activity-row__meta",
        );
        expect(metadata).toBeDefined();
        expect(metadata?.textContent).toBe("316 ms成功");
        const outcome = spans.filter(
          (element) => element.getAttribute("data-outcome-status") === "success",
        );
        expect(outcome).toHaveLength(1);
        expect(outcome[0]?.parentNode).toBe(metadata);
        expect(outcome[0]?.getAttribute("title")).toContain("结果状态: 成功");
        const row = metadata?.parentNode;
        const rowCells = Array.from(row?.childNodes ?? []).filter((node) => node.nodeType === 1);
        expect(rowCells).toHaveLength(3);
        const diffButtons = Array.from(metadata?.getElementsByTagName("button") ?? []);
        expect(diffButtons).toHaveLength(withDiff ? 1 : 0);
        if (withDiff) expect(diffButtons[0]?.getAttribute("aria-expanded")).toBe("false");
        expect(html.match(/data-call-id="read"/g)).toHaveLength(1);
        expect(html).toContain("参数与完整输出");
        expect(html).not.toContain("tool-call__body");
      }
    });
  }
});
