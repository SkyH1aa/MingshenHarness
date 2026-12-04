import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { GuardedIoProcess } from "./guarded-io-process";

describe("GuardedIoProcess", () => {
  it("preserves input, output, stderr and the observed child exit", async () => {
    const child = new GuardedIoProcess(process.execPath, [
      "-e",
      'process.stdin.pipe(process.stdout);process.stderr.write("diagnostic");',
    ]);
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    const exit = once(child, "exit");
    const outputEnd = once(child.stdout, "end");
    const errorEnd = once(child.stderr, "end");
    await once(child, "spawn");
    expect(child.pid).toBeGreaterThan(0);
    child.stdin.end("round trip \u6c34\u9752\n");
    expect(await exit).toEqual([0, null]);
    await outputEnd;
    await errorEnd;
    expect(Buffer.concat(stdout).toString()).toBe("round trip \u6c34\u9752\n");
    expect(Buffer.concat(stderr).toString()).toBe("diagnostic");
    await expect(child.closePromise).resolves.toBeUndefined();
    expect(child.pid).toBeUndefined();
  });

  it("backs up large output until the main consumer resumes", async () => {
    const bytes = 512 * 1024;
    const child = new GuardedIoProcess(process.execPath, [
      "-e",
      `process.stdout.write(Buffer.alloc(${bytes}, 120));`,
    ]);
    const exit = once(child, "exit");
    await once(child, "spawn");
    child.stdin.end();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(child.stdout.readableLength).toBeLessThanOrEqual(128 * 1024);
    let received = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      received += chunk.length;
    });
    await once(child.stdout, "end");
    expect(await exit).toEqual([0, null]);
    expect(received).toBe(bytes);
    await expect(child.closePromise).resolves.toBeUndefined();
  });

  it("reports spawn failures without an invented successful exit", async () => {
    const child = new GuardedIoProcess("mingshen-nonexistent-guarded-process.exe", []);
    child.stdin.on("error", () => undefined);
    const errors = once(child, "error");
    const exits: unknown[] = [];
    child.on("exit", (...args) => exits.push(args));
    const writeError = new Promise<Error | null | undefined>((resolve) => {
      child.stdin.write("pending at startup", resolve);
    });
    expect((await errors)[0]).toBeInstanceOf(Error);
    expect(await writeError).toBeInstanceOf(Error);
    await expect(child.closePromise).resolves.toBeUndefined();
    expect(child.stdin.destroyed).toBe(true);
    expect(child.stdout.writableEnded).toBe(true);
    expect(child.stderr.writableEnded).toBe(true);
    expect(exits).toEqual([]);
  });

  it("cancels before spawn completes and observes actual termination", async () => {
    const child = new GuardedIoProcess(process.execPath, ["-e", "setInterval(() => {}, 1000);"]);
    child.stdin.on("error", () => undefined);
    const exit = once(child, "exit");
    expect(child.kill()).toBe(true);
    const [code, signal] = await exit;
    expect(code === null || code !== 0 || signal !== null).toBe(true);
    await expect(child.closePromise).resolves.toBeUndefined();
  });

  it("cancels through the owned process handle and closes unread output", async () => {
    const child = new GuardedIoProcess(process.execPath, [
      "-e",
      "process.stdout.write(Buffer.alloc(1024 * 1024));setInterval(() => {}, 1000);",
    ]);
    child.stdin.on("error", () => undefined);
    await once(child, "spawn");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(child.pid).toBeGreaterThan(0);
    await expect(child.stop(5_000)).resolves.toBeUndefined();
    expect(child.pid).toBeUndefined();
    expect(child.stdin.destroyed).toBe(true);
    expect(child.stdout.writableEnded).toBe(true);
    expect(child.stderr.writableEnded).toBe(true);
    expect(child.kill()).toBe(false);
  });
});
