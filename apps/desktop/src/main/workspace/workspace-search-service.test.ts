import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import * as guardedIo from "./guarded-workspace-io";
import { WorkspaceSearchService } from "./workspace-search-service";

const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await guardedIo.stopGuardedWorkspaceIo();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("WorkspaceSearchService", () => {
  it("searches bounded file names without following ignored directories or junctions", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-workspace-search-"));
    const outside = await mkdtemp(join(tmpdir(), "mingshen-outside-search-"));
    roots.push(root, outside);
    await mkdir(join(root, "src", "components"), { recursive: true });
    await mkdir(join(root, "node_modules", "ignored"), { recursive: true });
    await writeFile(join(root, "src", "components", "CommandPalette.tsx"), "");
    await writeFile(join(root, "node_modules", "ignored", "CommandPalette.tsx"), "");
    await writeFile(join(outside, "CommandPalette.tsx"), "");
    await symlink(outside, join(root, "outside-link"), "junction");
    const result = await new WorkspaceSearchService().findFiles(root, {
      sessionId: "session",
      query: "commandpalette",
    });
    expect(result.items.map((item) => item.relativePath)).toEqual([
      join("src", "components", "CommandPalette.tsx"),
    ]);
    expect(result.truncated).toBe(false);
  }, 30_000);

  it("derives the search root from the session and rejects ChatAgent", async () => {
    const database = openDatabase(":memory:");
    const root = await mkdtemp(join(tmpdir(), "mingshen-session-search-"));
    const otherRoot = await mkdtemp(join(tmpdir(), "mingshen-other-search-"));
    roots.push(root, otherRoot);
    try {
      const repository = new Repository(database);
      const create = (
        agentMode: "code" | "chat",
        workspacePath: string | null,
        executionMode: "host" | "worktree" = "host",
      ) =>
        repository.insertSession({
          title: "Fixture",
          providerId: null,
          modelId: null,
          agentMode,
          agentProfileId: "primary",
          workspacePath,
          systemPrompt: "",
          reasoningLevel: null,
          permissionMode: "request_approval",
          executionMode,
          patchOnly: false,
        });
      const session = create("code", root);
      const worktree = create("code", root, "worktree");
      const chat = create("chat", null);
      await writeFile(join(root, "session-owner.ts"), "");
      await writeFile(join(otherRoot, "session-owner.ts"), "");
      const service = new WorkspaceSearchService();

      const result = await service.findSessionFiles(repository, {
        sessionId: session.id,
        query: "session-owner",
        ...({ workspacePath: otherRoot } as object),
      });

      expect(result.root).toBe(root);
      expect(result.items.map((item) => item.path)).toEqual([join(root, "session-owner.ts")]);
      await expect(
        service.findSessionFiles(repository, { sessionId: chat.id, query: "session-owner" }),
      ).rejects.toThrow("ChatAgent");
      await expect(
        service.findSessionFiles(repository, { sessionId: worktree.id, query: "session-owner" }),
      ).rejects.toThrow("工作树尚未建立");

      const treeService = new WorkspaceSearchService((id) =>
        id === worktree.id ? otherRoot : null,
      );
      const treeResult = await treeService.findSessionFiles(repository, {
        sessionId: worktree.id,
        query: "session-owner",
      });
      expect(treeResult.root).toBe(otherRoot);
      expect(treeResult.items.map((item) => item.path)).toEqual([
        join(otherRoot, "session-owner.ts"),
      ]);
    } finally {
      database.close();
    }
  }, 30_000);

  it("skips reparse entries and paths replaced after enumeration", async () => {
    const list = vi
      .spyOn(guardedIo, "listGuardedDirectoryPage")
      .mockImplementation(async (_root, path) => {
        if (!path)
          return {
            entries: [
              { name: "outside", directory: true, reparse: true, size: 0 },
              { name: "changed", directory: true, reparse: false, size: 0 },
              { name: "match.ts", directory: false, reparse: false, size: 0 },
              { name: "match-swap.ts", directory: false, reparse: false, size: 0 },
            ],
            nextOffset: 4,
            hasMore: false,
          };
        throw new Error("directory replaced by a junction");
      });
    const stat = vi.spyOn(guardedIo, "statGuardedPath").mockImplementation(async (_root, path) => {
      if (path === "match-swap.ts") throw new Error("file replaced by a link");
      return { state: "file", directory: false, size: 0 };
    });

    const root = resolveFixtureRoot();
    const result = await new WorkspaceSearchService().findFiles(root, {
      sessionId: "session",
      query: "match",
    });
    expect(result.items.map((item) => item.relativePath)).toEqual(["match.ts"]);
    expect(stat).toHaveBeenCalledWith(root, "match-swap.ts", expect.any(Object));
    expect(list).not.toHaveBeenCalledWith(root, "outside", expect.any(Object), expect.any(Object));
    expect(list).toHaveBeenCalledWith(root, "changed", expect.any(Object), expect.any(Object));
    expect(result.skipped).toBe(2);
  });

  it("propagates a guarded root failure", async () => {
    vi.spyOn(guardedIo, "listGuardedDirectoryPage").mockRejectedValue(
      new Error("root unavailable"),
    );
    await expect(
      new WorkspaceSearchService().findFiles(resolveFixtureRoot(), {
        sessionId: "session",
        query: "match",
      }),
    ).rejects.toThrow("root unavailable");
  });

  it("continues past 20,000 scanned entries and returns all matches in bounded pages", async () => {
    const root = resolveFixtureRoot();
    const entries = Array.from({ length: 20_205 }, (_, index) => ({
      name: index < 20_005 ? `unrelated-${index}.txt` : `match-${index}.txt`,
      directory: false,
      reparse: false,
      size: 0,
    }));
    const list = vi
      .spyOn(guardedIo, "listGuardedDirectoryPage")
      .mockImplementation(async (_root, _path, input) => ({
        entries: entries.slice(input.offset, input.offset + input.limit),
        nextOffset: Math.min(entries.length, input.offset + input.limit),
        hasMore: input.offset + input.limit < entries.length,
      }));
    vi.spyOn(guardedIo, "statGuardedPath").mockResolvedValue({
      state: "file",
      directory: false,
      size: 0,
    });
    const service = new WorkspaceSearchService();
    const results: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await service.findFiles(root, {
        sessionId: "session",
        query: "match",
        ...(cursor ? { cursor } : {}),
      });
      expect(page.items.length).toBeLessThanOrEqual(40);
      results.push(...page.items.map((item) => item.name));
      cursor = page.nextCursor ?? undefined;
      pages += 1;
      expect(pages).toBeLessThan(100);
    } while (cursor);
    expect(results).toHaveLength(200);
    expect(new Set(results).size).toBe(200);
    expect(list.mock.calls.every((call) => call[2].limit <= 128)).toBe(true);
    expect(pages).toBeGreaterThan(40);
  });

  it("binds cursors to their query, session and root and supports cancellation", async () => {
    const entries = Array.from({ length: 100 }, (_, index) => ({
      name: `match-${index}.ts`,
      directory: false,
      reparse: false,
      size: 0,
    }));
    vi.spyOn(guardedIo, "listGuardedDirectoryPage").mockImplementation(
      async (_root, _path, input) => ({
        entries: entries.slice(input.offset, input.offset + input.limit),
        nextOffset: Math.min(entries.length, input.offset + input.limit),
        hasMore: input.offset + input.limit < entries.length,
      }),
    );
    vi.spyOn(guardedIo, "statGuardedPath").mockResolvedValue({
      state: "file",
      directory: false,
      size: 0,
    });
    const service = new WorkspaceSearchService();
    const root = resolveFixtureRoot();
    const first = await service.findFiles(root, { sessionId: "session", query: "match", limit: 5 });
    const cursor = first.nextCursor;
    expect(cursor).toBeTruthy();
    if (!cursor) throw new Error("Expected a cursor");
    await expect(
      service.findFiles(root, { sessionId: "session", query: "other", cursor }),
    ).rejects.toThrow("工作区已改变");
    await expect(
      service.findFiles(root, { sessionId: "other", query: "match", cursor }),
    ).rejects.toThrow("工作区已改变");
    await expect(
      service.findFiles(join(root, "other"), { sessionId: "session", query: "match", cursor }),
    ).rejects.toThrow("工作区已改变");
    await service.findFiles(root, { sessionId: "session", query: "match", cursor, cancel: true });
    await expect(
      service.findFiles(root, { sessionId: "session", query: "match", cursor }),
    ).rejects.toThrow("已过期");
  });

  it("retries a failed continuation without losing the previous scan position", async () => {
    const entries = Array.from({ length: 8 }, (_, index) => ({
      name: `match-${index}.ts`,
      directory: false,
      reparse: false,
      size: 0,
    }));
    vi.spyOn(guardedIo, "listGuardedDirectoryPage").mockResolvedValue({
      entries,
      nextOffset: 8,
      hasMore: false,
    });
    const stat = vi
      .spyOn(guardedIo, "statGuardedPath")
      .mockResolvedValue({ state: "file", directory: false, size: 0 });
    const service = new WorkspaceSearchService();
    const root = resolveFixtureRoot();
    const first = await service.findFiles(root, { sessionId: "session", query: "match", limit: 4 });
    if (!first.nextCursor) throw new Error("Expected a cursor");
    stat.mockRejectedValueOnce(new Error("受保护文件操作超过整体期限。"));
    const next = { sessionId: "session", query: "match", limit: 4, cursor: first.nextCursor };
    await expect(service.findFiles(root, next)).rejects.toThrow("超过整体期限");
    const recovered = await service.findFiles(root, next);
    expect(new Set([...first.items, ...recovered.items].map((item) => item.name)).size).toBe(8);
    expect(recovered.hasMore).toBe(false);
  });

  it("cancels an unreturned first page without deleting a replacement scan", async () => {
    type DirectoryPage = Awaited<ReturnType<typeof guardedIo.listGuardedDirectoryPage>>;
    let finishFirst: (page: DirectoryPage) => void = () => {};
    const page: DirectoryPage = {
      entries: [
        { name: "match-a.ts", directory: false, reparse: false, size: 0 },
        { name: "match-b.ts", directory: false, reparse: false, size: 0 },
      ],
      nextOffset: 2,
      hasMore: false,
    };
    vi.spyOn(guardedIo, "listGuardedDirectoryPage")
      .mockImplementationOnce(
        () =>
          new Promise<DirectoryPage>((resolve) => {
            finishFirst = resolve;
          }),
      )
      .mockResolvedValue(page);
    vi.spyOn(guardedIo, "statGuardedPath").mockResolvedValue({
      state: "file",
      directory: false,
      size: 0,
    });
    const service = new WorkspaceSearchService();
    const root = resolveFixtureRoot();
    const input = { sessionId: "session", query: "match", requestId: "first-page", limit: 1 };
    const first = service.findFiles(root, input);
    const cancelled = expect(first).rejects.toThrow("已取消");
    await expect(service.findFiles(root, input)).rejects.toThrow("已接纳");
    await service.findFiles(root, {
      sessionId: input.sessionId,
      query: input.query,
      cursor: input.requestId,
      cancel: true,
    });
    const replacement = await service.findFiles(root, input);
    expect(replacement.nextCursor).toBe(input.requestId);
    finishFirst(page);
    await cancelled;
    const final = await service.findFiles(root, {
      sessionId: input.sessionId,
      query: input.query,
      cursor: replacement.nextCursor ?? "missing",
    });
    expect(final.items.map((item) => item.name)).toEqual(["match-b.ts"]);
    expect(final.hasMore).toBe(false);
  });

  it("rejects invalid request identities and ambiguous cursor inputs before scanning", async () => {
    const list = vi.spyOn(guardedIo, "listGuardedDirectoryPage");
    const service = new WorkspaceSearchService();
    const root = resolveFixtureRoot();
    const input = { sessionId: "session", query: "match" };
    await expect(service.findFiles(root, { ...input, cursor: "" })).rejects.toThrow("游标无效");
    await expect(service.findFiles(root, { ...input, requestId: "bad/id" })).rejects.toThrow(
      "请求标识无效",
    );
    await expect(
      service.findFiles(root, { ...input, requestId: "request", cursor: "cursor" }),
    ).rejects.toThrow("不能同时设置");
    expect(list).not.toHaveBeenCalled();
  });

  it("aborts cancelled I/O and bounds unsettled pages despite rapid query replacement", async () => {
    type DirectoryPage = Awaited<ReturnType<typeof guardedIo.listGuardedDirectoryPage>>;
    const page: DirectoryPage = {
      entries: [{ name: "match.ts", directory: false, reparse: false, size: 0 }],
      nextOffset: 1,
      hasMore: false,
    };
    const completions: Array<() => void> = [];
    const signals: AbortSignal[] = [];
    const list = vi
      .spyOn(guardedIo, "listGuardedDirectoryPage")
      .mockImplementation(async (_root, _path, _input, options) => {
        if (completions.length >= 8) return page;
        if (options?.signal) signals.push(options.signal);
        return new Promise<DirectoryPage>((resolve) => {
          completions.push(() => resolve(page));
        });
      });
    const stat = vi.spyOn(guardedIo, "statGuardedPath").mockResolvedValue({
      state: "file",
      directory: false,
      size: 0,
    });
    const service = new WorkspaceSearchService();
    const root = resolveFixtureRoot();
    const input = { sessionId: "session", query: "match" };
    const cancelled: Array<Promise<void>> = [];
    for (let index = 0; index < 8; index++) {
      const requestId = `pending-${index}`;
      cancelled.push(
        expect(service.findFiles(root, { ...input, requestId })).rejects.toThrow("已取消"),
      );
      await service.findFiles(root, { ...input, cursor: requestId, cancel: true });
    }
    expect(signals).toHaveLength(8);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    await expect(service.findFiles(root, { ...input, requestId: "overflow" })).rejects.toThrow(
      "搜索繁忙",
    );
    expect(list).toHaveBeenCalledTimes(8);
    for (const finish of completions) finish();
    await Promise.all(cancelled);
    const result = await service.findFiles(root, { ...input, requestId: "recovered" });
    expect(result.items.map((item) => item.name)).toEqual(["match.ts"]);
    expect(stat).toHaveBeenCalledWith(
      root,
      "match.ts",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("expires idle cursors and retains no more than eight scans", async () => {
    let now = 0;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    vi.spyOn(guardedIo, "listGuardedDirectoryPage").mockResolvedValue({
      entries: [
        { name: "match-a.ts", directory: false, reparse: false, size: 0 },
        { name: "match-b.ts", directory: false, reparse: false, size: 0 },
      ],
      nextOffset: 2,
      hasMore: false,
    });
    vi.spyOn(guardedIo, "statGuardedPath").mockResolvedValue({
      state: "file",
      directory: false,
      size: 0,
    });
    const service = new WorkspaceSearchService();
    const root = resolveFixtureRoot();
    const first = await service.findFiles(root, { sessionId: "session", query: "match", limit: 1 });
    now = 5 * 60_000;
    await expect(
      service.findFiles(root, {
        sessionId: "session",
        query: "match",
        cursor: first.nextCursor ?? "missing",
      }),
    ).rejects.toThrow("已过期");
    const cursors: string[] = [];
    for (let index = 0; index < 9; index++) {
      now += 1;
      const page = await service.findFiles(root, {
        sessionId: `session-${index}`,
        query: "match",
        limit: 1,
      });
      cursors.push(page.nextCursor ?? "missing");
    }
    await expect(
      service.findFiles(root, {
        sessionId: "session-0",
        query: "match",
        cursor: cursors[0] ?? "missing",
      }),
    ).rejects.toThrow("已过期");
    const latest = await service.findFiles(root, {
      sessionId: "session-8",
      query: "match",
      cursor: cursors[8] ?? "missing",
    });
    expect(latest.items).toHaveLength(1);
    expect(latest.hasMore).toBe(false);
  });
});

function resolveFixtureRoot(): string {
  return join(tmpdir(), "mingshen-guarded-search-fixture");
}
