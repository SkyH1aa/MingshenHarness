import type { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { GuardedIoProcess } from "./guarded-io-process";

const transport = vi.hoisted(() => ({
  worker: null as EventEmitter | null,
  messages: [] as object[],
}));

vi.mock("node:worker_threads", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  return {
    Worker: class extends Emitter {
      constructor() {
        super();
        transport.worker = this;
        transport.messages.length = 0;
      }
      postMessage(message: object): void {
        transport.messages.push(message);
      }
      unref(): void {}
    },
  };
});

describe("GuardedIoProcess failed transport", () => {
  it("reports a broken input pipe even when no write callback is pending", async () => {
    const child = new GuardedIoProcess("not-launched", []);
    const errors: Error[] = [];
    child.on("error", (error) => errors.push(error));
    transport.worker?.emit("message", { kind: "spawn", pid: 12345 });
    transport.worker?.emit("message", { kind: "stdin-error", message: "input pipe closed" });
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toBe("input pipe closed");
    expect(child.stdin.destroyed).toBe(true);
    const stop = child.stop(100);
    expect(transport.messages).toContainEqual({ kind: "kill" });
    transport.worker?.emit("message", { kind: "exit", code: 1, signal: null });
    transport.worker?.emit("message", { kind: "closed" });
    transport.worker?.emit("exit", 0);
    await expect(stop).resolves.toBeUndefined();
  });

  it("settles startup writes and streams without inventing child exit", async () => {
    const child = new GuardedIoProcess("not-launched", []);
    const errors: Error[] = [];
    const exits: unknown[] = [];
    child.on("error", (error) => errors.push(error));
    child.on("exit", (...args) => exits.push(args));
    child.stdin.on("error", () => undefined);
    const writeResult = new Promise<Error | null | undefined>((resolve) => {
      child.stdin.write("pending", resolve);
    });
    const failure = new Error("Worker initialization failed");
    transport.worker?.emit("error", failure);
    transport.worker?.emit("exit", 1);
    expect(await writeResult).toBe(failure);
    await expect(child.closePromise).rejects.toBe(failure);
    await expect(child.stop(100)).rejects.toBe(failure);
    expect(errors).toEqual([failure]);
    expect(exits).toEqual([]);
    expect(child.stdin.destroyed).toBe(true);
    expect(child.stdout.writableEnded).toBe(true);
    expect(child.stderr.writableEnded).toBe(true);
  });

  it("never treats parent exit alone as confirmed transport closure", async () => {
    const child = new GuardedIoProcess("not-launched", []);
    child.on("error", () => undefined);
    child.stdin.on("error", () => undefined);
    transport.worker?.emit("message", { kind: "spawn", pid: 12345 });
    const numericKill = vi.spyOn(process, "kill");
    expect(child.kill()).toBe(true);
    expect(transport.messages).toContainEqual({ kind: "kill" });
    expect(numericKill).not.toHaveBeenCalled();
    numericKill.mockRestore();
    transport.worker?.emit("message", { kind: "exit", code: 0, signal: null });
    expect(child.pid).toBeUndefined();
    transport.worker?.emit("exit", 0);
    await expect(child.closePromise).rejects.toThrow("before child closure");
  });

  it("waits for both output pipes and Worker closure after the parent has exited", async () => {
    const child = new GuardedIoProcess("not-launched", []);
    child.stdin.on("error", () => undefined);
    transport.worker?.emit("message", { kind: "spawn", pid: 12345 });
    transport.worker?.emit("message", { kind: "exit", code: 0, signal: null });
    transport.worker?.emit("message", { kind: "stdout-end" });
    expect(child.pid).toBeUndefined();
    // Keep stderr and the transport explicitly open. Unlike a timed native
    // descendant, this fixture cannot be reaped by the Windows parent's Job.
    await expect(child.stop(10)).rejects.toThrow("could not be confirmed");
    expect(child.stdout.writableEnded).toBe(true);
    expect(child.stderr.writableEnded).toBe(true);
    transport.worker?.emit("message", { kind: "stderr-end" });
    transport.worker?.emit("message", { kind: "closed" });
    let closed = false;
    void child.closePromise.then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(closed).toBe(false);
    transport.worker?.emit("exit", 0);
    await expect(child.closePromise).resolves.toBeUndefined();
    expect(closed).toBe(true);
  });
});
