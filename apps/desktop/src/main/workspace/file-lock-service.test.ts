import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, parse, posix, relative, resolve, sep, win32 } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CoordinationLeaseError, FileLockService, isSameOrDescendant } from "./file-lock-service";

describe("cross-agent file leases", () => {
  it("checks all active writers synchronously across filesystem aliases", async () => {
    const fixtureRoot = await mkdtemp(join(tmpdir(), "msh-lease-sync-"));
    const relativeFixture = relative(resolve(tmpdir()), resolve(fixtureRoot));
    if (
      !relativeFixture ||
      relativeFixture === ".." ||
      relativeFixture.startsWith(`..${sep}`) ||
      isAbsolute(relativeFixture)
    ) {
      throw new Error("Temporary test directory is outside the system temporary directory.");
    }
    const workspace = join(fixtureRoot, "work");
    const alias = join(fixtureRoot, "alias");
    const sibling = join(fixtureRoot, "work-old");
    const service = new FileLockService();
    const signal = new AbortController().signal;
    const owner = { runId: "owner", sessionId: "owner", label: "Owner" };
    try {
      await mkdir(workspace);
      await mkdir(sibling);
      await symlink(workspace, alias, process.platform === "win32" ? "junction" : "dir");
      expect(service.hasWorkspaceWriterSync(workspace)).toBe(false);
      expect(() => service.hasWorkspaceWriterSync("relative/path")).toThrow();
      const releaseFile = await service.acquire(
        [join(workspace, "nested", "file.ts")],
        false,
        owner,
        signal,
        async () => false,
      );
      expect(service.hasWorkspaceWriterSync(alias)).toBe(true);
      expect(service.hasWorkspaceWriterSync(sibling)).toBe(false);
      releaseFile();
      expect(service.hasWorkspaceWriterSync(alias)).toBe(false);

      const releaseDirectory = await service.acquire(
        [workspace],
        true,
        owner,
        signal,
        async () => false,
      );
      expect(service.hasWorkspaceWriterSync(join(alias, "nested"))).toBe(true);
      releaseDirectory();
      expect(service.hasWorkspaceWriterSync(join(alias, "nested"))).toBe(false);
    } finally {
      await rm(fixtureRoot, { recursive: true, force: true });
    }
  });

  it("compares Windows roots, network shares and path components without false prefix matches", () => {
    const within = (root: string, candidate: string) => isSameOrDescendant(root, candidate, win32);
    expect(within("C:\\", "C:\\Users\\work")).toBe(true);
    expect(within("C:\\WORK\\", "c:/work/project/file.ts")).toBe(true);
    expect(within("C:\\work", "C:\\work-old\\file.ts")).toBe(false);
    expect(within("C:\\work", "C:\\work\\..\\outside")).toBe(false);
    expect(within("C:\\", "D:\\work")).toBe(false);
    expect(within("\\\\server\\share\\", "\\\\server\\share\\work\\a.ts")).toBe(true);
    expect(within("\\\\server\\share\\work", "\\\\server\\share\\work-old")).toBe(false);
    expect(within("\\\\server\\share\\", "\\\\server\\other\\work")).toBe(false);
    expect(within("\\\\server\\share\\", "\\\\other\\share\\work")).toBe(false);
  });

  it("compares POSIX roots and component boundaries without folding case", () => {
    const within = (root: string, candidate: string) => isSameOrDescendant(root, candidate, posix);
    expect(within("/", "/home/work/a.ts")).toBe(true);
    expect(within("/home/work/", "/home/work/a.ts")).toBe(true);
    expect(within("/home/work", "/home/work-old/a.ts")).toBe(false);
    expect(within("/home/work", "/home/work/../outside")).toBe(false);
    expect(within("/home/Work", "/home/work/a.ts")).toBe(false);
  });

  it("detects a filesystem-root lease in both acquisition orders and workspace checks", async () => {
    const root = parse(resolve(".")).root;
    const descendant = join(root, "__mingshen_lease_test__", "child.ts");
    const signal = new AbortController().signal;
    const first = { runId: "first", sessionId: "first", label: "First" };
    const second = { runId: "second", sessionId: "second", label: "Second" };

    const rootFirst = new FileLockService();
    const releaseRoot = await rootFirst.acquire([root], true, first, signal, async () => false);
    expect(await rootFirst.hasWorkspaceWriter(descendant, new Set())).toBe(true);
    expect(await rootFirst.hasWorkspaceWriter(descendant, new Set([first.runId]))).toBe(false);
    await expect(
      rootFirst.acquire([descendant], false, second, signal, async () => false),
    ).rejects.toThrow("Writer retained");
    releaseRoot();

    const descendantFirst = new FileLockService();
    const releaseDescendant = await descendantFirst.acquire(
      [descendant],
      false,
      first,
      signal,
      async () => false,
    );
    expect(await descendantFirst.hasWorkspaceWriter(root, new Set())).toBe(true);
    await expect(
      descendantFirst.acquire([root], true, second, signal, async () => false),
    ).rejects.toThrow("Writer retained");
    releaseDescendant();
  });

  it("protects nested paths without treating sibling name prefixes as descendants", async () => {
    const service = new FileLockService();
    const root = resolve(".tmp-lease-scope-fixture");
    const workspace = join(root, "work");
    const sibling = join(root, "work-old", "file.ts");
    const child = join(workspace, "nested", "file.ts");
    const signal = new AbortController().signal;
    const first = { runId: "first", sessionId: "first", label: "First" };
    const second = { runId: "second", sessionId: "second", label: "Second" };
    const releaseDirectory = await service.acquire(
      [workspace],
      true,
      first,
      signal,
      async () => false,
    );
    try {
      expect(await service.hasWorkspaceWriter(child, new Set())).toBe(true);
      expect(await service.hasWorkspaceWriter(sibling, new Set())).toBe(false);
      await expect(
        service.acquire([child], false, second, signal, async () => false),
      ).rejects.toThrow("Writer retained");
      const releaseSibling = await service.acquire(
        [sibling],
        false,
        second,
        signal,
        async () => false,
      );
      releaseSibling();
    } finally {
      releaseDirectory();
    }
  });

  it("releases only explicitly scoped calls of the requested run", async () => {
    const service = new FileLockService();
    const signal = new AbortController().signal;
    const owner = { runId: "run", sessionId: "session", label: "A" };
    const path = resolve(".tmp-scoped-lease-fixture");
    const allowed = new Set(["call-a"]);

    expect(service.revision()).toBe(0);
    const releaseA = await service.acquire(
      [path],
      false,
      { ...owner, toolCallId: "call-a" },
      signal,
      async () => false,
    );
    const releaseA2 = await service.acquire(
      [path],
      false,
      { ...owner, toolCallId: "call-a" },
      signal,
      async () => false,
    );
    expect(service.hasUnscopedRunLease("run", allowed)).toBe(false);
    const releaseB = await service.acquire(
      [path],
      false,
      { ...owner, toolCallId: "call-b" },
      signal,
      async () => false,
    );
    const releaseUnscoped = await service.acquire([path], false, owner, signal, async () => false);
    const releaseEmpty = await service.acquire(
      [path],
      false,
      { ...owner, toolCallId: "" },
      signal,
      async () => false,
    );
    const releaseOtherRun = await service.acquire(
      [resolve(".tmp-scoped-other-run")],
      false,
      { ...owner, runId: "other", toolCallId: "call-a" },
      signal,
      async () => false,
    );
    expect(service.hasUnscopedRunLease("run", allowed)).toBe(true);
    expect(service.hasUnscopedRunLease("other", allowed)).toBe(false);
    const beforeRelease = service.revision();
    service.releaseRunCalls("run", allowed);
    expect(service.revision()).toBe(beforeRelease + 1);
    expect(service.hasRun("run")).toBe(true);
    expect(service.hasRun("other")).toBe(true);
    expect(service.hasUnscopedRunLease("run", allowed)).toBe(true);
    expect(service.hasUnscopedRunLease("other", new Set())).toBe(true);

    releaseA();
    releaseA2();
    service.releaseRunCalls("run", allowed);
    expect(service.revision()).toBe(beforeRelease + 1);
    releaseB();
    expect(service.hasUnscopedRunLease("run", new Set(["", "call-b"]))).toBe(true);
    releaseUnscoped();
    expect(service.hasUnscopedRunLease("run", new Set([""]))).toBe(true);
    releaseEmpty();
    expect(service.hasRun("run")).toBe(false);
    expect(service.hasRun("other")).toBe(true);
    releaseOtherRun();
    expect(service.hasRun("other")).toBe(false);
  });

  it("keeps another process in the same run locked when one acquisition releases", async () => {
    const service = new FileLockService();
    const root = resolve(".tmp-shared-command");
    const signal = new AbortController().signal;
    const owner = { runId: "a", sessionId: "a", label: "A" };
    const first = await service.acquire([root], true, owner, signal, async () => false);
    const second = await service.acquire([root], true, owner, signal, async () => false);
    expect(service.hasRun("a")).toBe(true);
    first();
    await expect(
      service.acquire([root], true, { ...owner, runId: "b" }, signal, async () => false),
    ).rejects.toThrow("Writer retained");
    expect(service.hasRun("a")).toBe(true);
    second();
    expect(service.hasRun("a")).toBe(false);
    await expect(
      service.acquire([root], true, { ...owner, runId: "b" }, signal, async () => false),
    ).resolves.toBeTypeOf("function");
  });
  it("atomically locks patch targets, preserves a chosen incumbent and transfers only after release", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-lock-"));
    const service = new FileLockService();
    const signal = new AbortController().signal;
    const owner = { runId: "a", sessionId: "a", label: "A" };
    const contender = { runId: "b", sessionId: "b", label: "B" };
    const choose = vi.fn(async () => false);
    try {
      await service.acquire([join(root, "x.ts"), join(root, "y.ts")], false, owner, signal, choose);
      await expect(
        service.acquire([join(root, "x.ts").toUpperCase()], false, contender, signal, choose),
      ).rejects.toThrow("conflict");
      expect(choose).toHaveBeenCalledOnce();
      await expect(
        service.acquire([root], true, contender, signal, async () => true),
      ).rejects.toThrow("still active");
      await service.acquire([join(root, "x.ts")], false, contender, signal, async () => {
        service.releaseRun("a");
        return true;
      });
      const denied = vi.fn(async () => false);
      await expect(
        service.acquire([join(root, "x.ts")], false, owner, signal, denied),
      ).rejects.toThrow("conflict");
      service.releaseRun("b");
      await service.acquire([join(root, "x.ts")], false, owner, signal, denied);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("releases temporary command directory leases, supports disjoint writers and aborts before locking", async () => {
    const service = new FileLockService();
    const signal = new AbortController().signal;
    const owner = { runId: "a", sessionId: "a", label: "A" };
    const release = await service.acquire(
      [resolve(".tmp-lock-fixture")],
      true,
      owner,
      signal,
      async () => false,
    );
    release();
    await service.acquire(
      [resolve(".tmp-lock-fixture/a.ts")],
      false,
      { ...owner, runId: "b" },
      signal,
      async () => false,
    );
    await service.acquire(
      [resolve(".tmp-lock-other/a.ts")],
      false,
      owner,
      signal,
      async () => false,
    );
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      service.acquire(
        [resolve(".tmp-lock-fixture")],
        true,
        owner,
        aborted.signal,
        async () => true,
      ),
    ).rejects.toThrow();
  });

  it("notifies a cooperating waiter on release without executing the pending operation", async () => {
    const service = new FileLockService();
    const signal = new AbortController().signal;
    const path = resolve(".tmp-coordination-wait");
    const holder = { runId: "parent", sessionId: "parent", label: "Parent" };
    const contender = { runId: "child", sessionId: "child", label: "Child" };
    const release = await service.acquire([path], false, holder, signal, async () => false);
    let ready!: () => void;
    const waiting = new Promise<void>((resolveReady) => (ready = resolveReady));
    const attempt = service.acquire([path], false, contender, signal, async (conflict) => {
      const pending = service.waitForRelease(conflict, signal);
      ready();
      throw new CoordinationLeaseError(conflict, await pending);
    });
    const outcome = expect(attempt).rejects.toMatchObject({
      code: "COORDINATION_REFRESH_REQUIRED",
      released: true,
      conflict: { owner: holder, contender },
    });

    await waiting;
    expect(service.hasRun("child")).toBe(false);
    release();
    await outcome;
    expect(service.hasRun("child")).toBe(false);
  });

  it("returns busy after a bounded wait without releasing or stopping the writer", async () => {
    const service = new FileLockService();
    const signal = new AbortController().signal;
    const path = resolve(".tmp-coordination-busy");
    const holder = { runId: "a", sessionId: "a", label: "A" };
    const contender = { runId: "b", sessionId: "b", label: "B" };
    const release = await service.acquire([path], false, holder, signal, async () => false);
    try {
      await expect(
        service.acquire([path], false, contender, signal, async (conflict) => {
          throw new CoordinationLeaseError(
            conflict,
            await service.waitForRelease(conflict, signal, 15),
          );
        }),
      ).rejects.toMatchObject({ code: "COORDINATION_WRITER_BUSY", released: false });
      expect(service.hasRun(holder.runId)).toBe(true);
      expect(service.hasRun(contender.runId)).toBe(false);
    } finally {
      release();
    }
  });

  it("cancels one waiter without disturbing the holder or another waiter", async () => {
    const service = new FileLockService();
    const holderSignal = new AbortController().signal;
    const firstController = new AbortController();
    const secondController = new AbortController();
    const reason = new Error("wait cancelled");
    const path = resolve(".tmp-coordination-cancel");
    const holder = { runId: "a", sessionId: "a", label: "A" };
    const release = await service.acquire([path], false, holder, holderSignal, async () => false);
    let readyFirst!: () => void;
    let readySecond!: () => void;
    const firstReady = new Promise<void>((resolveReady) => (readyFirst = resolveReady));
    const secondReady = new Promise<void>((resolveReady) => (readySecond = resolveReady));
    const first = service.acquire(
      [path],
      false,
      { runId: "b", sessionId: "b", label: "B" },
      firstController.signal,
      async (conflict) => {
        const pending = service.waitForRelease(conflict, firstController.signal);
        readyFirst();
        throw new CoordinationLeaseError(conflict, await pending);
      },
    );
    const second = service.acquire(
      [path],
      false,
      { runId: "c", sessionId: "c", label: "C" },
      secondController.signal,
      async (conflict) => {
        const pending = service.waitForRelease(conflict, secondController.signal);
        readySecond();
        throw new CoordinationLeaseError(conflict, await pending);
      },
    );
    const firstOutcome = expect(first).rejects.toBe(reason);
    const secondOutcome = expect(second).rejects.toMatchObject({
      code: "COORDINATION_REFRESH_REQUIRED",
      released: true,
    });

    try {
      await Promise.all([firstReady, secondReady]);
      firstController.abort(reason);
      await firstOutcome;
      expect(service.hasRun(holder.runId)).toBe(true);
      release();
      await secondOutcome;
    } finally {
      release();
      secondController.abort();
    }
  });

  it("waits for the specific conflicting lease and catches releases before subscription", async () => {
    const service = new FileLockService();
    const signal = new AbortController().signal;
    const path = resolve(".tmp-coordination-specific");
    const holder = { runId: "a", sessionId: "a", label: "A" };
    const contender = { runId: "b", sessionId: "b", label: "B" };
    const first = await service.acquire([path], false, holder, signal, async () => false);
    const second = await service.acquire([path], false, holder, signal, async () => false);
    let ready!: () => void;
    const waiting = new Promise<void>((resolveReady) => (ready = resolveReady));
    let settled = false;
    const attempt = service.acquire([path], false, contender, signal, async (conflict) => {
      const pending = service.waitForRelease(conflict, signal);
      ready();
      const released = await pending;
      settled = true;
      throw new CoordinationLeaseError(conflict, released);
    });
    const outcome = expect(attempt).rejects.toMatchObject({ released: true });
    try {
      await waiting;
      second();
      await Promise.resolve();
      expect(settled).toBe(false);
      first();
      await outcome;
      expect(service.hasRun(holder.runId)).toBe(false);

      const another = await service.acquire([path], false, holder, signal, async () => false);
      const acquired = await service.acquire([path], false, contender, signal, async (conflict) => {
        another();
        expect(await service.waitForRelease(conflict, signal)).toBe(true);
        return true;
      });
      acquired();
    } finally {
      first();
      second();
    }
  });

  it.each(["releaseRunCalls", "releaseRun"] as const)(
    "notifies waiters when the holder is settled through %s",
    async (releaseMethod) => {
      const service = new FileLockService();
      const signal = new AbortController().signal;
      const path = resolve(".tmp-coordination-settlement");
      const holder = { runId: "a", sessionId: "a", label: "A", toolCallId: "call-a" };
      const contender = { runId: "b", sessionId: "b", label: "B" };
      const release = await service.acquire([path], false, holder, signal, async () => false);
      let ready!: () => void;
      const waiting = new Promise<void>((resolveReady) => (ready = resolveReady));
      const attempt = service.acquire([path], false, contender, signal, async (conflict) => {
        const pending = service.waitForRelease(conflict, signal);
        ready();
        throw new CoordinationLeaseError(conflict, await pending);
      });
      const outcome = expect(attempt).rejects.toMatchObject({ released: true });
      try {
        await waiting;
        if (releaseMethod === "releaseRunCalls") service.releaseRunCalls("a", new Set(["call-a"]));
        else service.releaseRun("a");
        await outcome;
        expect(service.hasRun("a")).toBe(false);
      } finally {
        release();
      }
    },
  );
});
