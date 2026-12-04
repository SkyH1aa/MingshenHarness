import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionView } from "../../shared/domain";
import { PermissionStore } from "../permissions/permission-store";
import { type ToolExecutionContext, ToolRegistry } from "./tool-registry";

const io = vi.hoisted(() => ({
  path: "",
  errors: [] as string[],
  reads: 0,
  statErrors: [] as string[],
  stats: 0,
  holdRead: false,
  onRead: (): void => undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: async (...args: unknown[]) => {
      if (args[0] === io.path) {
        io.reads++;
        io.onRead();
        if (io.holdRead) {
          const signal = (args[1] as { signal: AbortSignal }).signal;
          await new Promise<void>((_resolve, reject) => {
            if (signal.aborted) reject(signal.reason);
            else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        const code = io.errors.shift();
        if (code) throw Object.assign(new Error(`fixture ${code}`), { code });
      }
      return await (actual.readFile as unknown as (...args: unknown[]) => Promise<Buffer>)(...args);
    },
    stat: async (...args: unknown[]) => {
      if (args[0] === io.path) {
        io.stats++;
        const code = io.statErrors.shift();
        if (code) throw Object.assign(new Error(`fixture ${code}`), { code });
      }
      return await (actual.stat as unknown as (...args: unknown[]) => Promise<unknown>)(...args);
    },
  };
});

const roots: string[] = [];

afterEach(async () => {
  io.path = "";
  io.errors = [];
  io.reads = 0;
  io.statErrors = [];
  io.stats = 0;
  io.holdRead = false;
  io.onRead = () => undefined;
  const parent = resolve(await realpath(tmpdir()));
  for (const root of roots.splice(0)) {
    const target = resolve(await realpath(root));
    if (!target.toLowerCase().startsWith(`${parent}${sep}`.toLowerCase()))
      throw new Error("Temporary fixture escaped its parent directory.");
    await rm(target, { recursive: true, force: true });
  }
});

async function fixture(name = "file.txt") {
  const root = await mkdtemp(join(tmpdir(), "mingshen-retry-read-"));
  roots.push(root);
  const path = join(root, name);
  await writeFile(path, "a bounded local read");
  io.path = path;
  const controller = new AbortController();
  const onRetry = vi.fn();
  const requestApproval = vi.fn(async (request) => ({
    approvalId: request.id,
    decision: "allow_once" as const,
  }));
  const context: ToolExecutionContext = {
    session: {
      id: "session",
      title: "Fixture",
      workspacePath: root,
      permissionMode: "full_access",
      executionMode: "host",
    } as SessionView,
    runId: "run",
    toolCallId: "call",
    toolName: "read_file",
    signal: controller.signal,
    permissions: new PermissionStore(),
    requestApproval,
    safeReadRetry: { onRetry },
  };
  return {
    root,
    name,
    controller,
    context,
    onRetry,
    requestApproval,
    registry: new ToolRegistry(),
  };
}

describe("bounded transient host file reads", () => {
  it("retries EBUSY and EAGAIN at most twice and exposes each scheduled retry", async () => {
    const f = await fixture();
    io.errors = ["EBUSY", "EAGAIN"];
    const result = await f.registry.execute("read_file", { path: f.name }, f.context);
    expect(result.isError).toBe(false);
    expect(result.output).toContain("a bounded local read");
    expect(io.reads).toBe(3);
    expect(io.stats).toBe(1);
    expect(f.onRetry.mock.calls).toEqual([
      [1, "EBUSY", 75],
      [2, "EAGAIN", 150],
    ]);
    expect(f.requestApproval).toHaveBeenCalledTimes(0);
  });

  it("returns the original failure after the retry budget is exhausted", async () => {
    const f = await fixture();
    io.errors = ["EAGAIN", "EAGAIN", "EBUSY", "EBUSY"];
    const result = await f.registry.execute("read_file", { path: f.name }, f.context);
    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining("fixture EBUSY"),
    });
    expect(io.reads).toBe(3);
    expect(f.onRetry).toHaveBeenCalledTimes(2);
  });

  it("does not retry unclassified failures, metadata, or unapproved execution", async () => {
    const f = await fixture();
    io.errors = ["EPERM"];
    expect((await f.registry.execute("read_file", { path: f.name }, f.context)).isError).toBe(true);
    expect(io.reads).toBe(1);
    expect(f.onRetry).not.toHaveBeenCalled();

    io.errors = [];
    io.statErrors = ["EBUSY"];
    expect((await f.registry.execute("read_file", { path: f.name }, f.context)).isError).toBe(true);
    expect(io.stats).toBe(2);
    expect(io.reads).toBe(1);
    expect(f.onRetry).not.toHaveBeenCalled();

    const { safeReadRetry: _unused, ...withoutCapability } = f.context;
    io.errors = ["EBUSY"];
    expect(
      (await f.registry.execute("read_file", { path: f.name }, withoutCapability)).isError,
    ).toBe(true);
    expect(io.reads).toBe(2);
    expect(f.onRetry).not.toHaveBeenCalled();
  });

  it.each(["read_document", "document-path"])("does not retry %s operations", async (kind) => {
    const f = await fixture(kind === "document-path" ? "file.pdf" : "file.txt");
    io.errors = ["EBUSY"];
    const toolName = kind === "read_document" ? "read_document" : "read_file";
    const result = await f.registry.execute(toolName, { path: f.name }, { ...f.context, toolName });
    expect(result.isError).toBe(true);
    expect(io.reads).toBe(1);
    expect(f.onRetry).not.toHaveBeenCalled();
  });

  it("aborts an in-progress backoff without another read", async () => {
    const f = await fixture();
    io.errors = ["EBUSY"];
    let retrySeen: () => void = () => undefined;
    const waiting = new Promise<void>((done) => {
      retrySeen = done;
    });
    f.onRetry.mockImplementation(() => retrySeen());
    const pending = f.registry.execute("read_file", { path: f.name }, f.context);
    await waiting;
    f.controller.abort();
    expect((await pending).isError).toBe(true);
    expect(io.reads).toBe(1);
    expect(f.onRetry).toHaveBeenCalledTimes(1);
  });

  it("aborts an active read without treating cancellation as a retryable failure", async () => {
    const f = await fixture();
    io.holdRead = true;
    let readStarted: () => void = () => undefined;
    const started = new Promise<void>((done) => {
      readStarted = done;
    });
    io.onRead = readStarted;
    const pending = f.registry.execute("read_file", { path: f.name }, f.context);
    await started;
    f.controller.abort();
    expect((await pending).isError).toBe(true);
    expect(io.reads).toBe(1);
    expect(f.onRetry).not.toHaveBeenCalled();
  });

  it("does not retry when recording the retry fails", async () => {
    const f = await fixture();
    io.errors = ["EAGAIN"];
    f.onRetry.mockImplementation(() => {
      throw new Error("fixture audit write failed");
    });
    const result = await f.registry.execute("read_file", { path: f.name }, f.context);
    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining("fixture audit write failed"),
    });
    expect(io.reads).toBe(1);
  });

  it("does not share a retrying read with a concurrent call lacking host permission", async () => {
    const f = await fixture();
    io.errors = ["EBUSY"];
    let retrySeen: () => void = () => undefined;
    const waiting = new Promise<void>((done) => {
      retrySeen = done;
    });
    f.onRetry.mockImplementation(() => retrySeen());
    const first = f.registry.execute("read_file", { path: f.name }, f.context);
    await waiting;
    io.errors.push("EBUSY");
    const { safeReadRetry: _unused, ...withoutCapability } = f.context;
    const second = await f.registry.execute(
      "read_file",
      { path: f.name },
      {
        ...withoutCapability,
        toolCallId: "hook-call",
      },
    );
    expect(second.isError).toBe(true);
    expect((await first).isError).toBe(false);
    expect(io.reads).toBe(3);
    expect(f.onRetry).toHaveBeenCalledTimes(1);
  });
});
