import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionView } from "../../shared/domain";
import { ChatService } from "./chat-service";
import { DelegatedTaskRegistry } from "./delegated-task-service";

interface ChildResult {
  output: string;
  isError: boolean;
}

interface ParentControls {
  delegatedTasks: Map<string, DelegatedTaskRegistry<ChildResult>>;
  waitSubagents(
    runId: string,
    args?: object,
    session?: SessionView,
    signal?: AbortSignal,
    options?: { finalJoin?: boolean },
  ): Promise<{ output: string; isError: boolean }>;
}

function fixture() {
  const chat = new ChatService({
    repository: { getSetting: () => null },
    toolRegistry: { hasRunningCommands: () => false, commandSessions: () => [] },
    emit: vi.fn(),
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const controls = chat as unknown as ParentControls;
  const tasks = new DelegatedTaskRegistry<ChildResult>();
  controls.delegatedTasks.set("run", tasks);
  function add(id: string) {
    let resolve!: (result: ChildResult) => void;
    const promise = new Promise<ChildResult>((done) => {
      resolve = done;
    });
    tasks.add({ id, label: id, startedAt: "now", promise });
    tasks.markRunning(id);
    return { promise, resolve };
  }
  return { controls, tasks, add };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("parent waiting for background subagents", () => {
  it("returns partial results after the default 30-second wait without stopping remaining work", async () => {
    vi.useFakeTimers();
    const { controls, tasks, add } = fixture();
    const first = add("first");
    const second = add("second");
    let returned = false;
    const waiting = controls.waitSubagents("run", {}).then((result) => {
      returned = true;
      return result;
    });

    first.resolve({ output: "first finished", isError: false });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(returned).toBe(false);
    expect(tasks.get("second")?.status).toBe("running");
    await vi.advanceTimersByTimeAsync(1);

    const result = await waiting;
    expect(result.isError).toBe(false);
    expect(result.output).toContain("first finished");
    expect(result.output).toContain('PENDING_SUBAGENTS: ["second"]');
    expect(tasks.get("first")?.delivered).toBe(true);
    expect(tasks.get("second")?.status).toBe("running");
    expect(tasks.get("second")?.delivered).toBe(false);

    second.resolve({ output: "second finished", isError: false });
    await second.promise;
    expect((await controls.waitSubagents("run", { timeout_ms: 0 })).output).toContain(
      "second finished",
    );
    expect(tasks.waiterCount).toBe(0);
  });

  it("honors explicit timeouts and any-mode without cancelling the other child", async () => {
    vi.useFakeTimers();
    const { controls, tasks, add } = fixture();
    const first = add("first");
    const second = add("second");
    const immediate = await controls.waitSubagents("run", { timeout_ms: 0 });
    expect(immediate.output).toContain('PENDING_SUBAGENTS: ["first","second"]');

    const waiting = controls.waitSubagents("run", { mode: "any", timeout_ms: 60_000 });
    await vi.advanceTimersByTimeAsync(31_000);
    second.resolve({ output: "second result", isError: false });
    const result = await waiting;
    expect(result.output).toContain("second result");
    expect(result.output).toContain('PENDING_SUBAGENTS: ["first"]');
    expect(tasks.get("first")?.status).toBe("running");
    expect(tasks.waiterCount).toBe(0);
    first.resolve({ output: "first result", isError: false });
    await first.promise;
  });

  it("keeps the host final join waiting beyond 30 seconds until the child really settles", async () => {
    vi.useFakeTimers();
    const { controls, tasks, add } = fixture();
    const child = add("child");
    let returned = false;
    const joining = controls
      .waitSubagents("run", {}, undefined, undefined, { finalJoin: true })
      .then((result) => {
        returned = true;
        return result;
      });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(returned).toBe(false);
    expect(tasks.get("child")?.status).toBe("running");
    child.resolve({ output: "authoritative final result", isError: false });
    expect((await joining).output).toContain("authoritative final result");
    expect(tasks.get("child")?.delivered).toBe(true);
    expect(tasks.waiterCount).toBe(0);
  });

  it("allows the host final join to be stopped without cancelling the child in the registry", async () => {
    vi.useFakeTimers();
    const { controls, tasks, add } = fixture();
    const child = add("child");
    const controller = new AbortController();
    const joining = controls.waitSubagents("run", {}, undefined, controller.signal, {
      finalJoin: true,
    });
    const rejected = expect(joining).rejects.toThrow("parent stopped");
    controller.abort(new Error("parent stopped"));
    await rejected;
    expect(tasks.get("child")?.status).toBe("running");
    expect(tasks.waiterCount).toBe(0);
    child.resolve({ output: "cleanup complete", isError: false });
    await child.promise;
  });
});
