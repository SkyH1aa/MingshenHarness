import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { QuestionRequest } from "../../../shared/domain";
import { AgentQuestionPanel } from "./AgentQuestionPanel";

vi.mock("../i18n", () => ({
  tr: (text: string) => text,
}));

function renderQuestion(kind: NonNullable<QuestionRequest["kind"]>): string {
  const request: QuestionRequest = {
    id: "question-id",
    sessionId: "session-id",
    runId: "run-id",
    kind,
    header: "核实状态",
    question: "确认检查结果？",
    options: [
      { label: "继续执行", description: "按检查结果继续。" },
      { label: "保持暂停", description: "继续保留保护。" },
    ],
    createdAt: "2026-11-30T00:00:00.000Z",
  };
  return renderToStaticMarkup(
    createElement(AgentQuestionPanel, {
      request,
      onAnswer: vi.fn(),
      onSyncPending: vi.fn(),
    }),
  );
}

describe("agent and host questions", () => {
  it("labels the host recovery confirmation separately and requires a selection", () => {
    const html = renderQuestion("recovery");
    expect(html).toContain('aria-label="恢复核实"');
    expect(html).toContain("确认检查结果？");
    expect(html).toContain("继续执行");
    expect(html).toContain("保持暂停");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
  });

  it("keeps an ordinary Agent question visually distinct", () => {
    const html = renderQuestion("agent");
    expect(html).toContain('aria-label="Agent 提问"');
    expect(html).not.toContain('aria-label="恢复核实"');
  });
});
