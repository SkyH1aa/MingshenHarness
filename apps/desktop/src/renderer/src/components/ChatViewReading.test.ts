import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApprovalRequest, SessionMessage, SessionView } from "../../../shared/domain";
import type { RuntimeRunStatus } from "../../../shared/runtime";
import type { SessionMessagePage } from "../../../shared/session-catalog";
import { LivePreviewStore } from "../lib/live-preview-store";
import { ChatView } from "./ChatView";

const appearance = vi.hoisted(() => ({ activeStyle: "simple" }));
vi.mock("../i18n/index", () => ({
  useLocale: () => "zh-CN",
  getLocale: () => "zh-CN",
  tr: (text: string, values: unknown[] = []) =>
    text.replace(/\{(\d+)\}/g, (_match, index: string) => String(values[Number(index)] ?? "")),
}));
vi.mock("./DialogProvider", () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock("./UiPreferences", () => ({
  useUiPreferences: () => ({
    activeStyle: appearance.activeStyle,
    ready: true,
    preferences: { motion: "full", composerRichPaste: false, orbitStaticBackground: false },
  }),
}));
vi.mock("../lib/use-composer-draft", () => ({
  composerDrafts: {},
  useComposerDraft: () => ({
    ready: true,
    saving: false,
    error: null,
    conflict: false,
    value: {
      revision: "draft",
      text: "",
      formatted: false,
      attachments: [],
      notificationDraftIds: [],
    },
  }),
}));
vi.mock("./VirtualConversation", async () => {
  const { createElement } = await import("react");
  return {
    VirtualConversation: ({
      items,
      getKey,
      renderItem,
    }: {
      items: unknown[];
      getKey: (item: unknown) => string;
      renderItem: (item: unknown) => ReturnType<typeof createElement>;
    }) =>
      createElement(
        "div",
        { "data-testid": "virtual-conversation" },
        items.map((item, index) =>
          createElement("div", { key: getKey(item) || index }, renderItem(item)),
        ),
      ),
  };
});
vi.mock("./MarkdownLite", async () => {
  const { createElement } = await import("react");
  return {
    MarkdownLite: ({ text }: { text: string }) => createElement("p", null, text),
  };
});
vi.mock("./ModelPicker", () => ({ ModelPicker: () => null }));
vi.mock("./ConversationSelectionTools", () => ({ ConversationSelectionTools: () => null }));

type Props = ComponentProps<typeof ChatView>;
const noop = () => undefined;
const done = async () => undefined;
const session: SessionView = {
  id: "selected",
  title: "Current conversation",
  parentSessionId: null,
  providerId: null,
  modelId: null,
  agentProfileId: "default",
  workspacePath: null,
  systemPrompt: "",
  reasoningLevel: null,
  permissionMode: "full_access",
  executionMode: "host",
  patchOnly: false,
  status: "idle",
  archived: false,
  pinned: false,
  createdAt: "2026-12-04T00:00:00.000Z",
  updatedAt: "2026-12-04T00:00:00.000Z",
  lastOpenedAt: "2026-12-04T00:00:00.000Z",
};
const first: SessionMessage = {
  id: "first-user",
  seq: 1,
  sessionId: session.id,
  role: "user",
  parts: [{ type: "text", text: "A first question" }],
  createdAt: session.createdAt,
};
function page(total: number, messages: SessionMessage[] = []): SessionMessagePage {
  return {
    total,
    messages,
    hasEarlier: total > messages.length,
    hasLater: false,
    firstSeq: messages[0]?.seq ?? null,
    lastSeq: messages.at(-1)?.seq ?? null,
    truncatedMessageIds: [],
  };
}
function render(overrides: Partial<Props> = {}) {
  const props: Props = {
    agentMode: "code",
    session,
    providers: [],
    agentProfiles: [],
    extensions: [],
    selectedExtensionIds: [],
    messages: [],
    historyPage: page(0),
    live: null,
    liveStore: new LivePreviewStore(),
    runState: null,
    usage: null,
    context: null,
    sessions: [session],
    allActivities: {},
    activities: [],
    approval: null,
    question: null,
    onNewSession: noop,
    onSelectSession: noop,
    onSend: done,
    onRewriteMessage: done,
    onModePreparationChange: noop,
    onStop: done,
    onFork: done,
    onCompact: done,
    onPatch: async () => session,
    onToggleExtension: done,
    onImportExtensions: async () => null,
    onOpenSettings: noop,
    onOpenWorkspace: noop,
    onOpenFile: noop,
    onSyncPending: done,
    onApprovalDecision: done,
    onQuestionAnswer: done,
    ...overrides,
  };
  return renderToStaticMarkup(createElement(ChatView, props));
}
function expectReading(html: string, reading: boolean) {
  expect(html.includes('data-simple-reading="true"')).toBe(reading);
  expect((html.match(/data-backdrop="cubes"/g) ?? []).length).toBe(1);
}

describe("selected Simple conversation reading surface", () => {
  beforeEach(() => {
    appearance.activeStyle = "simple";
  });

  it("keeps empty workspace and known empty conversation backgrounds full width", () => {
    expectReading(render({ session: null }), false);
    expectReading(render(), false);
    expectReading(render({ historyLoading: true }), false);
    expectReading(render({ historyError: "History refresh failed" }), false);
    expectReading(
      render({
        sessions: [session, { ...session, id: "other-running", status: "running" }],
        allActivities: { "other-running": [] },
      }),
      false,
    );
  });

  it("enables reading immediately on the first persisted user message before any live delta", () => {
    expectReading(render({ messages: [first], historyPage: page(1, [first]) }), true);
  });

  it.each<RuntimeRunStatus>([
    "accepted",
    "preparing",
    "running",
    "waiting_user",
    "waiting_approval",
    "completed",
    "interrupted",
    "failed",
    "blocked_policy",
  ])("retains the reading surface with existing content in %s", (status) => {
    expectReading(
      render({
        messages: [first],
        historyPage: page(1, [first]),
        runState: {
          sessionId: session.id,
          runId: "selected-run",
          startedAt: session.createdAt,
          completedAt: null,
          status,
        },
      }),
      true,
    );
  });

  it("retains idle history, long-history slices and recovery without requiring mounted rows", () => {
    const longHistory = render({ historyPage: page(20_600) });
    expectReading(longHistory, true);
    expect(longHistory).not.toContain('data-workspace-home="true"');
    expect(longHistory).not.toContain('class="conversation-empty workspace-home');
    const empty = render({ historyPage: page(0) });
    expectReading(empty, false);
    expect(empty).toContain('data-workspace-home="true"');
    expect(empty).toContain('class="conversation-empty workspace-home');
    expectReading(render({ historyPage: page(20_600), historyLoading: true }), true);
    expectReading(
      render({ historyPage: page(20_600), historyError: "History refresh failed" }),
      true,
    );
  });

  it("covers an unknown history only while its selected-session load is pending", () => {
    expectReading(render({ historyPage: null, historyLoading: true }), true);
    expectReading(render({ historyPage: null, historyLoading: false }), false);
    expectReading(render({ historyPage: page(0), historyLoading: true }), false);
  });

  it("does not carry a previous conversation reading surface into a selected empty one", () => {
    expectReading(render({ historyPage: page(20_600) }), true);
    expectReading(
      render({ session: { ...session, id: "empty-selected" }, historyPage: page(0) }),
      false,
    );
    expectReading(render({ historyPage: page(20_600) }), true);
  });

  it("keeps Compact and Orbit presentation outside the Simple reading rule", () => {
    const compact = render({ compact: true, messages: [first], historyPage: page(1, [first]) });
    expect(compact).not.toContain('data-simple-reading="true"');
    expect(compact).not.toContain('data-backdrop="cubes"');
    appearance.activeStyle = "orbit";
    const orbit = render({ messages: [first], historyPage: page(1, [first]) });
    expect(orbit).not.toContain('data-simple-reading="true"');
    expect(orbit).not.toContain('data-backdrop="cubes"');
  });

  it("renders attachment text and chips separately while keeping edit and resend available", () => {
    const attached: SessionMessage = {
      id: "attachment-user",
      seq: 1,
      sessionId: session.id,
      role: "user",
      parts: [
        { type: "text", text: "Please inspect this screenshot." },
        {
          type: "attachment",
          storedPartIndex: 1,
          attachment: {
            name: "screen.png",
            mimeType: "image/png",
            size: 2 * 1024 * 1024,
            kind: "image",
            dataUrl: "",
          },
        },
      ],
      createdAt: session.createdAt,
    };

    const html = render({ messages: [attached], historyPage: page(1, [attached]) });

    expect(html).toContain("Please inspect this screenshot.");
    expect(html).toContain("screen.png");
    expect(html).toContain("2.0 MiB");
    expect(html).toContain('data-load-state="loading"');
    expect(html).toContain('aria-label="修改消息"');
    expect(html).toContain('aria-label="重试消息"');
    expect(html).not.toContain("不能编辑或重新发送");
    expect(html).not.toContain("data:image/png;base64");
  });

  it("bounds oversized approval detail and tolerates malformed approval text", () => {
    const approval = {
      id: "approval-guard",
      sessionId: session.id,
      runId: "run-guard",
      toolCallId: "call-guard",
      toolName: undefined as unknown as string,
      summary: undefined as unknown as string,
      detail: `HEAD-${"x".repeat(30_000)}-TAIL`,
      pathScope: null,
      commandPrefix: null,
      risk: "normal",
      createdAt: session.createdAt,
      review: {
        state: "reviewing",
        reason: "r".repeat(3_000),
      },
    } satisfies ApprovalRequest;

    const html = render({ approval });

    expect(html).toContain("操作审批");
    expect(html).toContain("操作详情");
    expect(html).toContain("HEAD-");
    expect(html).not.toContain("-TAIL");
    expect(html).toContain('maxLength="2000"');
  });
});
