import { describe, expect, it, vi } from "vitest";
import { ChatService } from "./chat-service";

function fixture() {
  const children = new Map<string, string[]>([
    ["parent", ["delegated", "historical"]],
    ["historical", ["grandchild"]],
  ]);
  const removed: string[] = [];
  const cancelApproval = vi.fn();
  const cancelQuestion = vi.fn();
  const chat = new ChatService({
    repository: {
      getSetting: () => null,
      listChildSessions: (id: string) => (children.get(id) ?? []).map((child) => ({ id: child })),
      removeSession: (id: string) => removed.push(id),
    },
    approvalBroker: { cancelSession: cancelApproval },
    questionBroker: { cancelSession: cancelQuestion },
    permissions: { clearSession: vi.fn() },
    emit: vi.fn(),
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    activeRuns: Map<string, AbortController>;
    acceptedRunIds: Map<string, string>;
    delegatedRunIds: Map<string, string>;
    preparingControllers: Map<string, AbortController>;
    preparingSends: Map<string, Promise<unknown>>;
    autoDrives: Map<string, { controller: AbortController; promise: Promise<unknown> }>;
    runPromises: Map<string, Promise<unknown>>;
    waitForRun(runId: string, signal?: AbortSignal): Promise<void>;
  };
  return { chat, internal, removed, cancelApproval, cancelQuestion };
}

function active(f: ReturnType<typeof fixture>, session: string, run: string) {
  const controller = new AbortController();
  f.internal.activeRuns.set(session, controller);
  f.internal.acceptedRunIds.set(session, run);
  return controller;
}

describe("subagent cancellation ownership", () => {
  it("does not discard a shared run when one waiter is cancelled", async () => {
    const f = fixture();
    let finish!: () => void;
    const completion = new Promise<void>((resolve) => {
      finish = resolve;
    });
    f.internal.runPromises.set("child", completion);
    const controller = new AbortController();
    const first = f.internal.waitForRun("child", controller.signal);
    let secondDone = false;
    const second = f.internal.waitForRun("child").then(() => {
      secondDone = true;
    });
    controller.abort();
    await expect(first).rejects.toThrow("运行已取消");
    expect(f.internal.runPromises.get("child")).toBe(completion);
    expect(secondDone).toBe(false);
    finish();
    await second;
    expect(secondDone).toBe(true);
  });
  it("stops the exact delegated run and leaves independently running historical children alone", () => {
    const f = fixture();
    const parent = active(f, "parent", "parent-run");
    const delegated = active(f, "delegated", "delegated-run");
    const historical = active(f, "historical", "historical-run");
    f.internal.delegatedRunIds.set("parent-run", "delegated-run");

    expect(f.chat.stopRun("parent-run")).toBe(true);
    expect(delegated.signal.aborted).toBe(true);
    expect(historical.signal.aborted).toBe(false);
    expect(parent.signal.aborted).toBe(false);
    expect(f.cancelApproval).toHaveBeenCalledWith("delegated");
    expect(f.cancelApproval).not.toHaveBeenCalledWith("historical");
  });

  it("does not stop a later child run when the old delegated run has already ended", () => {
    const f = fixture();
    const parent = active(f, "parent", "parent-run");
    const newChild = active(f, "delegated", "later-run");
    f.internal.delegatedRunIds.set("parent-run", "old-run");

    expect(f.chat.stopRun("parent-run")).toBe(false);
    expect(parent.signal.aborted).toBe(false);
    expect(newChild.signal.aborted).toBe(false);
  });

  it("stops the parent and propagates its cancellation signal only to its own workers", () => {
    const f = fixture();
    const parent = active(f, "parent", "parent-run");
    const historical = active(f, "historical", "historical-run");
    const currentChildSignal = AbortSignal.any([parent.signal, new AbortController().signal]);

    f.chat.stop("parent");

    expect(parent.signal.aborted).toBe(true);
    expect(currentChildSignal.aborted).toBe(true);
    expect(historical.signal.aborted).toBe(false);
    expect(f.cancelQuestion).toHaveBeenCalledExactlyOnceWith("parent");
  });

  it("stops every live session on shutdown request", () => {
    const f = fixture();
    const parent = active(f, "parent", "parent-run");
    const historical = active(f, "historical", "historical-run");
    const preparing = new AbortController();
    const autoDrive = new AbortController();
    f.internal.preparingControllers.set("preparing", preparing);
    f.internal.autoDrives.set("auto", { controller: autoDrive, promise: Promise.resolve() });

    f.chat.stopAll();

    expect(parent.signal.aborted).toBe(true);
    expect(historical.signal.aborted).toBe(true);
    expect(preparing.signal.aborted).toBe(true);
    expect(autoDrive.signal.aborted).toBe(true);
  });

  it("stops and removes all descendants when the user removes a session tree", async () => {
    const f = fixture();
    const parent = active(f, "parent", "parent-run");
    const historical = active(f, "historical", "historical-run");
    const grandchild = active(f, "grandchild", "grandchild-run");

    await f.chat.removeSession("parent");

    expect(parent.signal.aborted).toBe(true);
    expect(historical.signal.aborted).toBe(true);
    expect(grandchild.signal.aborted).toBe(true);
    expect(f.removed).toEqual(
      expect.arrayContaining(["parent", "delegated", "historical", "grandchild"]),
    );
    expect(f.removed.at(-1)).toBe("parent");
  });
});
