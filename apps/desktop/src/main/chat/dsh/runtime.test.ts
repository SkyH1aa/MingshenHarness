import { describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, SessionMessage, SessionView } from "../../../shared/domain";
import { SerialAdmission } from "../../workspace/serial-admission";
import { AssistantStreamAttempt } from "./assistant-stream";
import { emptyRound } from "./round";
import { InboxClaim, SessionActivity } from "./session";
import { SessionSurface } from "./surface";
import { executeToolBatch } from "./tool-batch";
import { ToolStep } from "./tool-step";
import { WorkspaceSession } from "./workspace";

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}
const session = {
  id: "session",
  agentMode: "code",
  workspacePath: "C:/test",
  executionMode: "host",
  parentSessionId: null,
} as SessionView;
const emitFixture = () => {
  const events: ChatStreamEvent[] = [];
  const round = emptyRound();
  const prepareTool = vi.fn();
  const stream = new AssistantStreamAttempt(round, {
    runId: "r",
    sessionId: "s",
    deferText: false,
    publish: (event) => events.push(event),
    prepareTool,
  });
  return { stream, events, round, prepareTool };
};
describe("DSH turn contracts", () => {
  it("coalesces pressure, publishes a paused tail and never reorders a channel switch", async () => {
    vi.useFakeTimers();
    try {
      const { stream, events } = emitFixture();
      for (let i = 0; i < 3000; i++) stream.push({ type: "text_delta", text: "A" });
      expect(events).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(17);
      expect(events).toHaveLength(2);
      stream.push({ type: "reasoning_delta", text: "B" });
      stream.push({ type: "reasoning_delta", text: "C" });
      stream.push({ type: "text_delta", text: "D" });
      expect(stream.settle()).toEqual([
        { type: "reasoning", text: "BC" },
        { type: "text", text: `${"A".repeat(3000)}D` },
      ]);
      expect(events.map((e) => ("text" in e ? e.text : "")).join("")).toBe(
        `${"A".repeat(3000)}BCD`,
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it("cancels a pending flush and refuses malformed or repeated tool identifiers", async () => {
    vi.useFakeTimers();
    try {
      const { stream, events } = emitFixture();
      stream.push({ type: "text_delta", text: "1" });
      stream.push({ type: "text_delta", text: "2" });
      stream.abandon();
      await vi.runAllTimersAsync();
      expect(events).toHaveLength(1);
      const attempt = emitFixture().stream;
      expect(() =>
        attempt.push({ type: "tool_call_arguments_delta", index: 0, delta: "{}" }),
      ).toThrow("缺少");
      attempt.push({ type: "tool_call_started", index: 0, name: "write_file", callId: "one" });
      expect(() =>
        attempt.push({ type: "tool_call_started", index: 1, name: "read_file", callId: "one" }),
      ).toThrow("重复");
    } finally {
      vi.useRealTimers();
    }
  });
  it("fills a free read slot while a slow reader is pending and commits before the writer in model order", async () => {
    const slow = gate(),
      third = gate();
    const started: number[] = [],
      committed: number[] = [];
    const result = executeToolBatch(
      {
        length: () => 5,
        parallel: async (index) => index !== 3,
        dispatch: async (index) => {
          started.push(index);
          if (!index) await slow.wait;
          if (index === 2) third.release();
          if (index === 3) expect(committed).toEqual([0, 1, 2]);
          return async () => {
            committed.push(index);
          };
        },
        afterBatch: async () => {
          committed.push(5);
        },
      },
      new AbortController().signal,
      2,
    );
    await third.wait;
    expect(started).toEqual([0, 1, 2]);
    expect(committed).toEqual([]);
    slow.release();
    await result;
    expect(committed).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it("drains admitted readers after an exception without admitting the next write", async () => {
    const slow = gate();
    const started: number[] = [];
    let drained = false;
    const result = executeToolBatch(
      {
        length: () => 3,
        parallel: async (index) => index < 2,
        dispatch: async (index) => {
          started.push(index);
          if (index === 1) throw new Error("broken reader");
          await slow.wait;
          drained = true;
          return undefined;
        },
        afterBatch: async () => {},
      },
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(started).toHaveLength(2));
    expect(drained).toBe(false);
    slow.release();
    await expect(result).rejects.toThrow("broken reader");
    expect(drained).toBe(true);
    expect(started).toEqual([0, 1]);
  });
  it("separates cancellation in the FIFO from post-admission cleanup and observes a total deadline", async () => {
    const queue = new SerialAdmission(),
      slow = gate(),
      abort = new AbortController();
    const fn = vi.fn(async () => 1);
    const first = queue.run(() => slow.wait);
    const cancelled = queue.run(fn, abort.signal);
    abort.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    await expect(queue.run(fn, undefined, 5)).rejects.toThrow("整体期限");
    expect(fn).not.toHaveBeenCalled();
    const next = queue.run(fn);
    slow.release();
    await first;
    await queue.drain();
    expect(await next).toBe(1);
    expect(fn).toHaveBeenCalledOnce();
  });
  it("protects unread result pairs, host context anchors and new user input", () => {
    const message = (
      seq: number,
      role: SessionMessage["role"],
      parts: SessionMessage["parts"],
    ): SessionMessage => ({ seq, id: `m${seq}`, sessionId: "s", role, parts, createdAt: "now" });
    const nodes = [
      message(1, "user", [{ type: "text", text: "task" }]),
      message(2, "assistant", [{ type: "text", text: "progress" }]),
      message(0, "user", [{ type: "text", text: "host fact" }]),
      message(3, "assistant", [
        { type: "tool_call", callId: "a", name: "read_file", arguments: "{}", status: "completed" },
      ]),
      message(4, "tool", [{ type: "tool_result", callId: "a", output: "result", isError: false }]),
    ];
    const surface = new SessionSurface(nodes, 8);
    expect(surface.balanced).toEqual([1, 3, 5]);
    expect(surface.compactable).toEqual([3]);
    expect(surface.selectCompactableRange(0, () => 1)).toBe(3);
    expect(() => new SessionSurface(nodes.slice(-1), 8)).toThrow("没有对应");
    expect(() => new SessionSurface([...nodes, ...nodes.slice(-2)], 8)).toThrow("重复");
  });
  it("keeps an aborted driver reserved until cleanup and isolates a later maintenance wake", () => {
    const active = new Map<string, AbortController>();
    const parent = new AbortController();
    const first = new SessionActivity(session, active, parent.signal);
    const next = new SessionActivity(session, active);
    expect(() => first.assertReserved({ ...session, modelId: "new" })).toThrow("SESSION_CHANGED");
    first.begin(session, "first", "running");
    parent.abort();
    expect(first.signal.aborted).toBe(true);
    expect(() => next.begin(session, "second", "maintenance")).toThrow("正在运行");
    first.release("wrong");
    expect(active.get(session.id)).toBe(first);
    first.release("first");
    next.begin(session, "second", "maintenance");
    first.release("first");
    expect(active.get(session.id)).toBe(next);
    expect(next.signal.aborted).toBe(false);
    next.abort();
    expect(next.signal.aborted).toBe(true);
    next.release("second");
    expect(active.size).toBe(0);
    expect(() => new SessionActivity({ ...session, agentMode: "chat" }, active)).toThrow(
      "ChatAgent",
    );
  });
  it("performs a single inbox commit across retries, keeps aborted claims pending and disallows duplicate identities", () => {
    const deliver = vi.fn(),
      item = { id: "item", createdAt: "now", text: "guide" };
    let changed = false;
    const claim = new InboxClaim("s", 4, [item], () => changed, deliver);
    claim.assertProjected(claim.messages);
    expect(claim.messages[0]?.seq).toBe(5);
    expect(() => claim.assertProjected([])).toThrow("引导");
    claim.commit();
    changed = true;
    claim.commit();
    expect(claim.current()).toBe(true);
    expect(deliver).toHaveBeenCalledOnce();
    expect(() => new InboxClaim("s", 5, [item, item], () => false, deliver)).toThrow("重复");
    expect(() => new InboxClaim("s", 5, [item], () => true, deliver).commit()).toThrow("更改");
    expect(deliver).toHaveBeenCalledOnce();
  });
  it("pins tool identity, isolated path and MCP policy across the model response", () => {
    const tool = {
      name: "mcp__a",
      description: "local",
      parameters: {},
      serverId: "a",
      toolName: "read",
      readOnly: true,
    };
    const step = new ToolStep(session, [tool]);
    expect(step.rejection(session, tool.name)).toBeNull();
    expect(step.rejection(session, "write_file")).toContain("UNKNOWN_TOOL");
    expect(step.rejection({ ...session, workspacePath: "D:/else" }, tool.name)).toContain(
      "WORKSPACE_CHANGED",
    );
    expect(step.matchesMcp({ ...tool, readOnly: false })).toBe(false);
    expect(step.matchesMcp({ ...tool, serverId: "b" })).toBe(false);
    expect(() => new ToolStep(session, [tool, tool])).toThrow("同名");
    expect(() => new ToolStep({ ...session, agentMode: "chat" }, [])).toThrow("ChatAgent");
  });
  it.each(["closed", "switched", "moved", "archived"])(
    "invalidates an in-flight approval when the session is %s",
    async (change) => {
      const controller = new AbortController();
      let live = session;
      const workspace = new WorkspaceSession(session, "run", controller.signal, {
        repository: { getSession: () => live },
      } as unknown as ConstructorParameters<typeof WorkspaceSession>[3]);
      const request = { id: "approval", sessionId: session.id, runId: "run" } as Parameters<
        typeof workspace.approve
      >[0];
      await workspace.open(async () => {
        throw new Error("unexpected approval");
      });
      const pending = gate();
      const response = workspace.approve(request, controller.signal, async () => {
        await pending.wait;
        return { approvalId: request.id, decision: "allow_session" };
      });
      expect(workspace.accepts(request)).toBe(true);
      if (change === "closed") workspace.close();
      if (change === "switched") live = { ...session, agentMode: "work" };
      if (change === "moved") live = { ...session, workspacePath: "C:/other" };
      if (change === "archived") live = { ...session, archived: true };
      expect(workspace.accepts(request)).toBe(false);
      pending.release();
      expect((await response).decision).toBe("deny");
      expect(() => workspace.assertCurrent()).toThrow("WORKSPACE_CHANGED");
      workspace.close();
    },
  );
  it("does not accept a mismatched approval, a stale response or a grant after cancellation", async () => {
    const controller = new AbortController();
    const workspace = new WorkspaceSession(session, "run", controller.signal, {
      repository: { getSession: () => session },
    } as unknown as ConstructorParameters<typeof WorkspaceSession>[3]);
    const request = { id: "id", sessionId: session.id, runId: "run" } as Parameters<
      typeof workspace.approve
    >[0];
    await workspace.open(async () => {
      throw new Error("unneeded");
    });
    const answer = vi.fn(async () => ({ approvalId: "wrong", decision: "allow_once" as const }));
    expect((await workspace.approve(request, controller.signal, answer)).decision).toBe("deny");
    expect(
      (await workspace.approve({ ...request, runId: "else" }, controller.signal, answer)).decision,
    ).toBe("deny");
    expect(answer).toHaveBeenCalledOnce();
    await expect(
      workspace.approve(request, controller.signal, async () => {
        controller.abort();
        return { approvalId: "id", decision: "allow_once" };
      }),
    ).rejects.toThrow();
    workspace.close();
  });
});
