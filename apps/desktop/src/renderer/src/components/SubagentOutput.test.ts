import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SessionView } from "../../../shared/domain";
import type { LivePreviewStore } from "../lib/live-preview-store";
import { SubagentOutput } from "./SubagentOutput";

vi.mock("../i18n", () => ({
  useLocale: () => "zh-CN",
  tr: (text: string, values: unknown[] = []) =>
    text.replace(/\{(\d+)\}/g, (_match, index: string) => String(values[Number(index)] ?? "")),
}));
vi.mock("../lib/live-preview-store", () => ({ useLivePreview: () => null }));
vi.mock("./MarkdownLite", () => ({ MarkdownLite: () => null }));

const session: SessionView = {
  id: "real-child-id",
  title: "Returned child title",
  parentSessionId: "real-parent-id",
  providerId: null,
  modelId: null,
  agentProfileId: "subagent",
  workspacePath: null,
  systemPrompt: "",
  reasoningLevel: null,
  permissionMode: "full_access",
  executionMode: "host",
  patchOnly: false,
  status: "idle",
  archived: false,
  pinned: false,
  createdAt: "2026-12-03T00:00:00Z",
  updatedAt: "2026-12-03T00:00:00Z",
  lastOpenedAt: "2026-12-03T00:00:00Z",
};

describe("subagent output identity", () => {
  it("keeps the actual child session entry reachable even without truncated output", () => {
    const html = renderToStaticMarkup(
      createElement(SubagentOutput, {
        parentId: session.parentSessionId as string,
        session,
        liveStore: {} as LivePreviewStore,
        onOpenFile: () => undefined,
        onOpenSession: () => undefined,
      }),
    );
    expect(html).toContain('data-session-id="real-child-id"');
    expect(html).toContain('data-parent-session-id="real-parent-id"');
    expect(html).toContain('data-testid="open-subagent-session"');
    expect(html).toContain("Returned child title");
    expect(html).toContain("空闲");
    expect(html).not.toContain("已完成");
  });
});
