import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUpdateInput, SessionView } from "../../../shared/domain";
import type { SessionPageInput } from "../../../shared/session-catalog";
import type { WorkbenchState } from "../../../shared/workbench";
import type { LivePreviewStore } from "../lib/live-preview-store";

const hooks = vi.hoisted(() => {
  type Effect = {
    deps: readonly unknown[] | undefined;
    cleanup: (() => void) | undefined;
  };
  const slots: unknown[] = [];
  const effects: Effect[] = [];
  let cursor = 0;
  let pending: (() => void)[] = [];
  const unchanged = (left?: readonly unknown[], right?: readonly unknown[]) =>
    Boolean(
      left &&
        right &&
        left.length === right.length &&
        left.every((value, index) => Object.is(value, right[index])),
    );
  return {
    reset() {
      for (const effect of effects) effect?.cleanup?.();
      slots.length = 0;
      effects.length = 0;
      cursor = 0;
      pending = [];
    },
    render<T>(component: () => T): T {
      cursor = 0;
      const tree = component();
      const callbacks = pending;
      pending = [];
      for (const callback of callbacks) callback();
      return tree;
    },
    useState<T>(initial: T | (() => T)) {
      const index = cursor++;
      if (!(index in slots))
        slots[index] = typeof initial === "function" ? (initial as () => T)() : initial;
      return [
        slots[index] as T,
        (next: T | ((value: T) => T)) => {
          slots[index] =
            typeof next === "function" ? (next as (value: T) => T)(slots[index] as T) : next;
        },
      ] as const;
    },
    useRef<T>(initial: T) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index] as { current: T };
    },
    useMemo<T>(factory: () => T, deps: readonly unknown[]) {
      const index = cursor++;
      const previous = slots[index] as { value: T; deps: readonly unknown[] } | undefined;
      if (!previous || !unchanged(previous.deps, deps)) slots[index] = { value: factory(), deps };
      return (slots[index] as { value: T }).value;
    },
    useCallback<T>(callback: T, deps: readonly unknown[]) {
      const index = cursor++;
      const previous = slots[index] as { callback: T; deps: readonly unknown[] } | undefined;
      if (!previous || !unchanged(previous.deps, deps)) slots[index] = { callback, deps };
      return (slots[index] as { callback: T }).callback;
    },
    useEffect(callback: () => undefined | (() => void), deps?: readonly unknown[]) {
      const index = cursor++;
      const previous = effects[index];
      if (previous && unchanged(previous.deps, deps)) return;
      pending.push(() => {
        previous?.cleanup?.();
        const cleanup = callback();
        effects[index] = { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined };
      });
    },
  };
});
const dialogs = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: hooks.useState,
  useRef: hooks.useRef,
  useMemo: hooks.useMemo,
  useCallback: hooks.useCallback,
  useEffect: hooks.useEffect,
}));
vi.mock("../i18n/index", () => ({
  tr: (source: string, values: unknown[] = []) =>
    source.replace(/\{(\d+)\}/g, (_match, index: string) => String(values[Number(index)] ?? "")),
  getLocale: () => "zh-CN",
  useLocale: () => "zh-CN",
}));
vi.mock("./DialogProvider", () => ({ useDialog: () => dialogs }));
vi.mock("./UiPreferences", () => ({ useUiPreferences: () => ({ activeStyle: "simple" }) }));

import { ChatSidebar } from "./ChatSidebar";
import { SessionManagementSettings } from "./SessionManagementSettings";
import { TaskWorkbench } from "./TaskWorkbench";

type Element = { type: unknown; props: Record<string, unknown> };
function elements(value: unknown): Element[] {
  if (Array.isArray(value)) return value.flatMap(elements);
  if (!value || typeof value !== "object" || !("props" in value)) return [];
  const node = value as Element;
  return [node, ...elements(node.props.children)];
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function session(id: string, overrides: Partial<SessionView> = {}): SessionView {
  return {
    id,
    title: `Saved ${id}`,
    parentSessionId: null,
    providerId: null,
    modelId: null,
    agentProfileId: "default",
    workspacePath: "C:\\fixture\\project",
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: false,
    status: "interrupted",
    archived: true,
    pinned: false,
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T00:00:00.000Z",
    lastOpenedAt: "2026-12-03T00:00:00.000Z",
    ...overrides,
  };
}
function catalog(chat: boolean) {
  const root = session("root", { agentMode: chat ? "chat" : "code" });
  const child = session("child", { parentSessionId: root.id, agentMode: chat ? "chat" : "code" });
  const records = new Map([root, child].map((item) => [item.id, item]));
  const api = {
    listSessionPage: vi.fn(async (input: SessionPageInput) => {
      const rows = [...records.values()].filter(
        (item) =>
          item.parentSessionId === (input.parentId ?? null) && item.archived === input.archived,
      );
      return { sessions: rows, nextCursor: null, total: rows.length, revision: 1 };
    }),
    getSession: vi.fn(async (id: string) => records.get(id) ?? null),
    updateSession: vi.fn(async (input: SessionUpdateInput, _expected?: unknown) => {
      const updated = { ...root, ...input, archived: input.archived ?? root.archived };
      records.set(root.id, updated);
      records.set(child.id, { ...child, archived: updated.archived });
      return updated;
    }),
    removeSession: vi.fn(async (_id: string) => {}),
    resumeTask: vi.fn(async (_id: string) => {}),
    restoreSnapshot: vi.fn(async () => {}),
  };
  vi.stubGlobal("window", { mingshen: api });
  return { root, child, records, api };
}
function controls(renderTree: () => unknown) {
  const render = () => elements(hooks.render(renderTree));
  const find = (name: string, value: unknown) => {
    const node = render().find((item) => item.props[name] === value);
    if (!node) throw new Error(`Missing control ${name}=${String(value)}`);
    return node;
  };
  const click = (name: string, value: unknown) => {
    const node = find(name, value);
    expect(node.props.disabled).not.toBe(true);
    (node.props.onClick as () => void)();
  };
  const change = (name: string, value: unknown, target: Record<string, unknown>) => {
    (find(name, value).props.onChange as (event: { target: unknown }) => void)({ target });
  };
  return { render, find, click, change };
}
function chatFixture() {
  const f = catalog(true);
  const props = {
    sessions: [f.root],
    groups: [],
    selectedSessionId: null,
    onSelect: vi.fn(),
    onNewChat: vi.fn(),
    creatingChatSession: false,
    chatSessionError: "",
    catalogReady: true,
    catalogError: "",
    onRetryCatalog: vi.fn(),
    onLoadSessions: vi.fn(),
    onPatch: f.api.updateSession,
    onRemove: f.api.removeSession,
    onBatchChanged: vi.fn(async () => {}),
    onBatchBusyChange: vi.fn(),
    onCreateGroup: vi.fn(async () => {}),
    onRenameGroup: vi.fn(async () => {}),
    onRemoveGroup: vi.fn(async () => {}),
  };
  return { ...f, ...controls(() => ChatSidebar(props)) };
}
const checkpoint = (name: string): WorkbenchState => ({
  plan: {
    revision: 2,
    generation: 1,
    paused: true,
    updatedAt: "2026-12-03T00:00:00.000Z",
    steps: [
      {
        id: name,
        content: name,
        status: "in_progress",
        priority: "high",
        updatedAt: "2026-12-03T00:00:00.000Z",
      },
    ],
    breakpoints: [name],
  },
  checkpoint: {
    runId: `run-${name}`,
    state: "interrupted",
    updatedAt: "2026-12-03T00:00:00.000Z",
    lastSafeTool: "read_file",
    lastSafeCallId: "read-call",
    completedTools: 1,
    uncertainTools: [],
  },
});
function workbenchFixture() {
  const a = session("A", { archived: false });
  const b = session("B", { archived: false });
  let selected = a;
  const api = {
    getWorkbench: vi.fn(async (id: string) => checkpoint(`plan-${id}`)),
    getPlanApproval: vi.fn(async () => ({
      planGeneration: 1,
      planRevision: 2,
      mode: { mode: "autonomous" },
      gate: { allowed: true, status: "not_required" },
      approval: null,
    })),
    listSessionPage: vi.fn(async () => ({ sessions: [], nextCursor: null, total: 0 })),
    onRuntimeEvent: vi.fn(() => () => {}),
    resumeTask: vi.fn(async (_id: string) => {}),
    restoreSnapshot: vi.fn(async () => {}),
  };
  vi.stubGlobal("window", { mingshen: api });
  const f = controls(() => {
    const boundary = TaskWorkbench({
      session: selected,
      sessions: [a, b],
      activities: {},
      liveStore: {} as LivePreviewStore,
      onSelect: vi.fn(),
      onOpenFile: vi.fn(),
      docked: true,
    });
    return typeof boundary.type === "function" ? boundary.type(boundary.props) : boundary;
  });
  return {
    ...f,
    api,
    switchSession: () => {
      hooks.reset();
      selected = b;
    },
  };
}
beforeEach(() => {
  hooks.reset();
  dialogs.confirm.mockReset();
});
afterEach(() => {
  hooks.reset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("conversation restoration and task execution boundaries", () => {
  it("confirms a single archived chat and leaves it untouched when canceled", async () => {
    const f = chatFixture();
    f.click("data-testid", "chat-archive-toggle");
    await vi.waitFor(() => expect(f.find("data-testid", "chat-archived-restore")).toBeTruthy());
    expect(dialogs.confirm).not.toHaveBeenCalled();
    dialogs.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    f.click("data-testid", "chat-archived-restore");
    await vi.waitFor(() => {
      expect(dialogs.confirm).toHaveBeenCalledTimes(1);
      expect(f.find("data-testid", "chat-archived-restore").props.disabled).toBe(false);
    });
    expect(dialogs.confirm.mock.calls[0]?.[0]).toMatchObject({
      title: "恢复对话？",
      confirmLabel: "恢复对话",
      description: expect.stringContaining("Saved root"),
    });
    expect(f.api.updateSession).not.toHaveBeenCalled();
    f.click("data-testid", "chat-archived-restore");
    await vi.waitFor(() =>
      expect(f.api.updateSession).toHaveBeenCalledWith({ sessionId: "root", archived: false }),
    );
    expect(f.api.resumeTask).not.toHaveBeenCalled();
    expect(f.api.restoreSnapshot).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "confirms root and descendant counts before bulk restore (chat=%s)",
    async (chat) => {
      const f = chat ? chatFixture() : catalog(false);
      const ui = chat
        ? (f as ReturnType<typeof chatFixture>)
        : controls(() =>
            SessionManagementSettings({
              activeSessionId: "root",
              onChanged: async () => {},
              onBusyChange: () => {},
            }),
          );
      if (chat) {
        ui.click("data-testid", "chat-archive-toggle");
        await vi.waitFor(() =>
          expect(ui.find("data-testid", "chat-archived-restore")).toBeTruthy(),
        );
        ui.click("data-testid", "chat-batch-toggle");
        ui.change("data-testid", "chat-batch-select-all", { checked: true });
      } else {
        ui.render();
        await vi.waitFor(() => expect(ui.find("id", "managed-status").props.disabled).toBe(false));
        ui.change("id", "managed-status", { value: "archived" });
        ui.change("id", "managed-select-all", { checked: true });
      }
      dialogs.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      ui.click("data-session-action", "restore");
      await vi.waitFor(() => {
        expect(dialogs.confirm).toHaveBeenCalledTimes(1);
        expect(ui.find("data-session-action", "restore").props.disabled).toBe(false);
      });
      expect(dialogs.confirm.mock.calls[0]?.[0].description).toContain("1 个主会话及 1 个子会话");
      expect(dialogs.confirm.mock.calls[0]?.[0].description).toContain("不会继续运行任务");
      expect(dialogs.confirm.mock.calls[0]?.[0].description).toContain("不会恢复或修改工作文件");
      expect(f.api.updateSession).not.toHaveBeenCalled();
      expect(f.records.get("root")?.archived).toBe(true);
      ui.click("data-session-action", "restore");
      await vi.waitFor(() => expect(f.api.updateSession).toHaveBeenCalledTimes(1));
      expect(f.api.updateSession.mock.calls[0]?.[0]).toEqual({
        sessionId: "root",
        archived: false,
      });
      expect(f.api.resumeTask).not.toHaveBeenCalled();
      expect(f.api.restoreSnapshot).not.toHaveBeenCalled();
    },
  );

  it("explains real task execution and does not resume a canceled confirmation", async () => {
    const f = workbenchFixture();
    f.render();
    await vi.waitFor(() => expect(f.find("aria-label", "从恢复点继续")).toBeTruthy());
    dialogs.confirm.mockResolvedValueOnce(false);
    f.click("aria-label", "从恢复点继续");
    await vi.waitFor(() => expect(f.find("aria-label", "从恢复点继续").props.disabled).toBe(false));
    expect(dialogs.confirm.mock.calls[0]?.[0]).toMatchObject({
      title: "继续运行任务？",
      confirmLabel: "继续运行",
      description: expect.stringContaining("发起新的模型请求"),
    });
    expect(dialogs.confirm.mock.calls[0]?.[0].description).toContain("按已有权限执行工具");
    expect(dialogs.confirm.mock.calls[0]?.[0].description).toContain("文件检查点需单独恢复");
    expect(f.api.resumeTask).not.toHaveBeenCalled();
    expect(f.api.restoreSnapshot).not.toHaveBeenCalled();
  });

  it("keeps the confirmed task identity and ignores its late receipt after switching sessions", async () => {
    const f = workbenchFixture();
    f.render();
    await vi.waitFor(() => expect(f.find("aria-label", "从恢复点继续")).toBeTruthy());
    const decision = deferred<boolean>();
    const receipt = deferred<WorkbenchState>();
    dialogs.confirm.mockReturnValueOnce(decision.promise);
    const originalClick = f.find("aria-label", "从恢复点继续").props.onClick as () => void;
    originalClick();
    originalClick();
    expect(dialogs.confirm).toHaveBeenCalledTimes(1);
    f.switchSession();
    f.render();
    await vi.waitFor(() => expect(f.api.getWorkbench).toHaveBeenCalledWith("B"));
    f.api.getWorkbench.mockImplementation(async (id) =>
      id === "A" ? receipt.promise : checkpoint("plan-B"),
    );
    decision.resolve(true);
    await vi.waitFor(() => expect(f.api.resumeTask).toHaveBeenCalledWith("A"));
    receipt.resolve(checkpoint("old-A-receipt"));
    await vi.waitFor(() => expect(f.find("aria-label", "从恢复点继续").props.disabled).toBe(false));
    const serialized = JSON.stringify(f.render());
    expect(serialized).toContain("plan-B");
    expect(serialized).not.toContain("old-A-receipt");
    expect(f.api.resumeTask).toHaveBeenCalledTimes(1);
  });
});
