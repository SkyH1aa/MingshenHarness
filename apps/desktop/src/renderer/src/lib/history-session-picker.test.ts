import { describe, expect, it, vi } from "vitest";
import type { SessionView } from "../../../shared/domain";
import type { SessionPage, SessionPageInput } from "../../../shared/session-catalog";
import {
  HISTORY_SESSION_PAGE_SIZE,
  type HistorySessionPickerApi,
  isCurrentHistorySessionPage,
  loadHistorySessionPage,
  mergeHistorySessionOptions,
  readExtraHistorySessionPage,
} from "./history-session-picker";

function session(id: string, overrides: Partial<SessionView> = {}): SessionView {
  return {
    id,
    title: id,
    parentSessionId: null,
    providerId: null,
    modelId: null,
    agentProfileId: "default",
    workspacePath: "C:\\project",
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: false,
    status: "idle",
    archived: false,
    pinned: false,
    createdAt: "2026-11-11T00:00:00.000Z",
    updatedAt: "2026-11-11T00:00:00.000Z",
    lastOpenedAt: "2026-11-11T00:00:00.000Z",
    ...overrides,
  };
}

function sessionPage(sessions: SessionView[] = [], nextCursor: string | null = null): SessionPage {
  return { sessions, nextCursor, total: sessions.length, revision: 1 };
}

function api(result: SessionPage) {
  return {
    listSessionPage: vi.fn(async (_input: SessionPageInput) => result),
  } satisfies HistorySessionPickerApi;
}

describe("history session repository paging", () => {
  it("maps Code/Work and Chat sources to bounded repository pages", async () => {
    const target = api(sessionPage());
    await loadHistorySessionPage(target, {
      query: "  deploy  ",
      archived: true,
      source: "workspace",
      cursor: "cursor-2",
    });
    await loadHistorySessionPage(target, {
      query: "   ",
      archived: false,
      source: "chat",
      cursor: null,
    });
    expect(HISTORY_SESSION_PAGE_SIZE).toBe(100);
    expect(target.listSessionPage).toHaveBeenNthCalledWith(1, {
      query: "deploy",
      archived: true,
      agentMode: "workspace",
      limit: 100,
      cursor: "cursor-2",
    });
    const second = target.listSessionPage.mock.calls[1]?.[0];
    expect(second).toEqual({ archived: false, agentMode: "chat", limit: 100 });
    expect(second && "query" in second).toBe(false);
    expect(second && "cursor" in second).toBe(false);
  });
});

describe("loaded history session page identity", () => {
  it("rejects a previous index after a failed next-page request", () => {
    const scope = "workspace\u0000active\u0000";
    const firstPage = sessionPage([session("page-1")], "next-page");
    const loaded = { scope, index: 0, page: firstPage };

    expect(isCurrentHistorySessionPage(loaded, scope, 0)).toBe(true);
    expect(isCurrentHistorySessionPage(loaded, scope, 1)).toBe(false);
    expect(isCurrentHistorySessionPage(null, scope, 0)).toBe(false);
  });
});

describe("loaded Chat and subagent paging", () => {
  const chatRoots = Array.from({ length: 105 }, (_, index) =>
    session(`chat-${index}`, { agentMode: "chat" }),
  );
  const child = session("child", { parentSessionId: "root" });
  const codeRoot = session("code-root");
  const archivedChat = session("archived-chat", { agentMode: "chat", archived: true });
  const all = [...chatRoots, child, child, codeRoot, archivedChat];

  it("shows only Chat or child records and paginates them 100 at a time", () => {
    const first = readExtraHistorySessionPage(all, {
      query: "",
      archived: false,
      cursor: null,
    });
    expect(first.sessions).toHaveLength(100);
    expect(first.total).toBe(106);
    expect(first.nextCursor).toBe("100");
    expect(first.sessions.every((item) => item.agentMode === "chat")).toBe(true);
    const second = readExtraHistorySessionPage(all, {
      query: "",
      archived: false,
      cursor: "100",
    });
    expect(second.sessions).toHaveLength(6);
    expect(second.sessions.at(-1)?.id).toBe("child");
    expect(second.total).toBe(106);
    expect(second.nextCursor).toBeNull();
  });

  it("searches titles and ids within the selected archive scope", () => {
    const active = readExtraHistorySessionPage(all, {
      query: "  CHILD ",
      archived: false,
      cursor: null,
    });
    expect(active.sessions.map((item) => item.id)).toEqual(["child"]);
    const archived = readExtraHistorySessionPage(all, {
      query: "",
      archived: true,
      cursor: null,
    });
    expect(archived.sessions.map((item) => item.id)).toEqual(["archived-chat"]);
  });
});

describe("visible history session options", () => {
  const known = [
    session("chat-known", { agentMode: "chat" }),
    session("child-known", { parentSessionId: "root" }),
  ];
  const page = [session("page-1"), session("page-2")];

  it("renders only the current page and never injects unselected known records", () => {
    const options = mergeHistorySessionOptions(known, page, "page-1");
    expect(options.map((option) => option.id)).toEqual(["page-1", "page-2"]);
    expect(options).toHaveLength(2);
  });

  it("adds at most the selected known record outside the page", () => {
    const options = mergeHistorySessionOptions(known, page, "child-known");
    expect(options.map((option) => option.id)).toEqual(["child-known", "page-1", "page-2"]);
    expect(options[0]).toMatchObject({
      title: "child-known",
      child: true,
      synthetic: false,
    });
  });

  it("keeps a missing selection as one synthetic option and deduplicates pages", () => {
    const options = mergeHistorySessionOptions(
      known,
      [session("page-1"), session("page-1")],
      "missing",
    );
    expect(options.map((option) => option.id)).toEqual(["missing", "page-1"]);
    expect(options[0]?.synthetic).toBe(true);
  });
});
