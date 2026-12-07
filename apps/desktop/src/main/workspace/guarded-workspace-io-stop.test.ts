import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({ requests: [] as object[] }));

vi.mock("./guarded-io-process", () => ({
  GuardedIoProcess: class extends EventEmitter {
    readonly stdout = new PassThrough();
    readonly stderr = new PassThrough();
    readonly stdin = new Writable({
      write: (chunk: Buffer, _encoding, done) => {
        const line = chunk.toString("utf8").trim();
        if (line.startsWith("{")) transport.requests.push(JSON.parse(line));
        done();
      },
    });
    readonly closePromise = new Promise<void>(() => undefined);

    constructor() {
      super();
      queueMicrotask(() => {
        this.emit("spawn");
        this.stdout.write("READY\n");
      });
    }

    unref(): void {}

    async stop(): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 25));
      throw new Error("simulated unconfirmed native process closure");
    }
  },
}));

import { inspectGuardedPaths, stopGuardedWorkspaceIo } from "./guarded-workspace-io";

describe("guarded workspace IO shutdown", () => {
  it("rejects active and queued requests before an unconfirmed worker stop", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-guarded-stop-failure-"));
    transport.requests.length = 0;
    try {
      const active = inspectGuardedPaths(root, ["active.txt"]);
      await vi.waitFor(() => expect(transport.requests).toHaveLength(1), {
        timeout: 2_000,
        interval: 10,
      });
      const queued = inspectGuardedPaths(root, ["queued.txt"]);
      const stopping = stopGuardedWorkspaceIo();

      await expect(active).rejects.toThrow("请求已取消");
      await expect(queued).rejects.toThrow("受保护文件服务");
      await expect(stopping).rejects.toThrow("无法确认受保护文件守护进程");
      await expect(inspectGuardedPaths(root, ["later.txt"])).rejects.toThrow(
        /受保护文件服务正在关闭|无法确认受保护文件守护进程/,
      );
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});
