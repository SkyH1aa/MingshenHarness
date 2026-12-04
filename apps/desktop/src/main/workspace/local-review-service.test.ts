import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type {
  FileChange,
  RunSummary,
  SessionMessage,
  SessionRunState,
  SessionView,
  TrajectoryEvent,
} from "../../shared/domain";
import type { Repository } from "../storage/repository";
import { createFileDiff } from "./file-diff";
import { stopGuardedWorkspaceIo } from "./guarded-workspace-io";
import { LocalReviewService } from "./local-review-service";

const exec = promisify(execFile);
const roots: string[] = [];

afterAll(async () => {
  await stopGuardedWorkspaceIo();
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

async function gitRepository() {
  const root = await mkdtemp(join(tmpdir(), "mingshen-local-review-"));
  roots.push(root);
  const git = async (...args: string[]) =>
    (await exec("git.exe", args, { cwd: root, windowsHide: true })).stdout;
  await git("init");
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.invalid");
  await git("config", "core.autocrlf", "false");
  await git("branch", "-M", "main");
  await writeFile(join(root, "tracked.txt"), "alpha\nbeta\ngamma\n");
  await git("add", ".");
  await git("commit", "-m", "fixture");
  return { root, git };
}

function session(workspacePath: string): SessionView {
  return {
    id: "session-review",
    title: "Review",
    parentSessionId: null,
    agentMode: "code",
    chatGroupId: null,
    providerId: null,
    modelId: null,
    agentProfileId: "primary",
    workspacePath,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "full_access",
    executionMode: "host",
    patchOnly: false,
    status: "idle",
    archived: false,
    pinned: false,
    createdAt: "2026-11-20T00:00:00.000Z",
    updatedAt: "2026-11-20T00:00:00.000Z",
    lastOpenedAt: "2026-11-20T00:00:00.000Z",
  };
}

function message(seq: number, runId: string, fileChanges: FileChange[]): SessionMessage {
  return {
    id: `message-${seq}`,
    sessionId: "session-review",
    seq,
    role: "assistant",
    parts: [
      {
        type: "run_summary",
        summary: {
          runId,
          durationMs: 1,
          toolCount: 1,
          fileChanges,
        },
      },
    ],
    createdAt: `2026-11-20T00:00:0${seq}.000Z`,
  };
}

function repository(input: {
  workspacePath: string;
  messages?: SessionMessage[];
  trajectory?: TrajectoryEvent[];
  latestRun?: SessionRunState | null;
  sessionOverrides?: Partial<SessionView>;
}) {
  return {
    getSession: (id: string) =>
      id === "session-review"
        ? { ...session(input.workspacePath), ...input.sessionOverrides }
        : null,
    getMessages: () => {
      throw new Error("Local review must not load complete messages.");
    },
    getReviewSummaryBatch: (
      _sessionId: string,
      options: Parameters<Repository["getReviewSummaryBatch"]>[1],
    ) => {
      const candidates = (input.messages ?? [])
        .filter((item) => options.beforeSeq === null || item.seq < options.beforeSeq)
        .sort((left, right) => right.seq - left.seq);
      const summaries: Array<Pick<RunSummary, "runId" | "fileChanges">> = [];
      let scannedMessages = 0;
      let scannedBytes = 0;
      let summaryBytes = 0;
      let nextBeforeSeq: number | null = null;
      let truncated = false;
      for (const item of candidates.slice(0, options.maxMessages)) {
        const bytes = Buffer.byteLength(JSON.stringify(item.parts));
        if (scannedBytes + bytes > options.maxSourceBytes) {
          truncated = scannedMessages === 0;
          break;
        }
        scannedMessages++;
        scannedBytes += bytes;
        nextBeforeSeq = item.seq;
        for (const part of [...item.parts].reverse()) {
          if (part.type !== "run_summary") continue;
          const summary = { runId: part.summary.runId, fileChanges: part.summary.fileChanges };
          const size = Buffer.byteLength(JSON.stringify(summary));
          if (
            summaries.length >= options.maxSummaryCount ||
            summaryBytes + size > options.maxSummaryBytes
          ) {
            truncated = true;
            break;
          }
          summaries.push(summary);
          summaryBytes += size;
          if (options.latestOnly) break;
        }
        if (truncated || (options.latestOnly && summaries.length)) break;
      }
      return {
        summaries,
        nextBeforeSeq,
        scannedMessages,
        scannedBytes,
        summaryBytes,
        truncated,
        exhausted: !truncated && scannedMessages === candidates.length,
      };
    },
    listTrajectory: () => input.trajectory ?? [],
    latestSessionRun: () => input.latestRun ?? null,
  } as never;
}

describe("LocalReviewService", () => {
  it("pages the complete file index and revalidates comments across file and diff pages", async () => {
    const { root } = await gitRepository();
    await mkdir(join(root, "many"));
    await Promise.all(
      Array.from({ length: 185 }, (_, index) =>
        writeFile(join(root, "many", `${String(index).padStart(3, "0")}.txt`), `file ${index}\n`),
      ),
    );
    const longPath = "many/184.txt";
    await writeFile(
      join(root, "many", "184.txt"),
      `${Array.from({ length: 5_001 }, (_, index) => `line ${index + 1}`).join("\n")}\n`,
    );
    const service = new LocalReviewService(repository({ workspacePath: root }));
    const request = { sessionId: "session-review", scope: "git" as const };
    const pages = await Promise.all(
      [0, 80, 160].map((fileOffset) =>
        service.get({ ...request, fileOffset, diffOffset: 0, detailPaths: [] }),
      ),
    );
    expect(pages.map((page) => page.files.length)).toEqual([80, 80, 25]);
    expect(pages.map((page) => page.filePage?.nextOffset)).toEqual([80, 160, null]);
    expect(pages.every((page) => page.filePage?.total === 185 && !page.truncated)).toBe(true);
    expect(new Set(pages.map((page) => page.comparisonRevision)).size).toBe(1);
    expect(new Set(pages.flatMap((page) => page.files.map((file) => file.path))).size).toBe(185);
    const first = await service.get({
      ...request,
      fileOffset: 160,
      diffOffset: 0,
      detailPaths: [longPath],
    });
    const last = await service.get({
      ...request,
      fileOffset: 160,
      diffOffset: 5_000,
      detailPaths: [longPath],
    });
    const firstFile = first.files.find((file) => file.path === longPath);
    const lastFile = last.files.find((file) => file.path === longPath);
    expect(firstFile?.diff?.lines).toHaveLength(1_000);
    expect(firstFile?.diffPage).toEqual({ offset: 0, nextOffset: 1_000, totalLines: 5_001 });
    expect(lastFile?.diff?.lines).toEqual([
      { type: "added", oldLine: null, newLine: 5_001, text: "line 5001" },
    ]);
    expect(lastFile?.version).toBe(firstFile?.version);
    const comments = [
      {
        path: longPath,
        version: firstFile?.version ?? "",
        side: "new" as const,
        startLine: 1,
        endLine: 1,
        text: "first",
        diffOffset: 0,
      },
      {
        path: longPath,
        version: lastFile?.version ?? "",
        side: "new" as const,
        startLine: 5_001,
        endLine: 5_001,
        text: "last",
        diffOffset: 5_000,
      },
    ];
    const result = await service.submit({ request, comments });
    expect(result.ok).toBe(true);
    expect(result.formattedText).toContain("line 5001");
    await writeFile(join(root, "many", "184.txt"), "changed after review\n");
    expect(await service.submit({ request, comments })).toMatchObject({
      ok: false,
      staleFiles: [longPath],
    });
    const legacy = await service.get({ ...request, detailPaths: [] });
    expect(legacy.files).toHaveLength(80);
    expect(legacy.truncated).toBe(true);
    expect(legacy.warnings.join("\n")).toContain("逐页查看全部文件");
    await writeFile(join(root, "many", "added-after-index.txt"), "new index member\n");
    const changedIndex = await service.get({ ...request, fileOffset: 80, detailPaths: [] });
    expect(changedIndex.comparisonRevision).not.toBe(pages[0]?.comparisonRevision);
  }, 45_000);

  it.each(["session", "previous"] as const)(
    "pages all recorded %s files and detects history changes within the same run",
    async (scope) => {
      const root = await mkdtemp(join(tmpdir(), "mingshen-history-review-pages-"));
      roots.push(root);
      const changes: FileChange[] = Array.from({ length: 185 }, (_, index) => ({
        path: `many/${String(index).padStart(3, "0")}.txt`,
        changeType: "created",
        additions: 1,
        deletions: 0,
        diff: {
          lines: [{ type: "added", oldLine: null, newLine: 1, text: `file ${index}` }],
          truncated: false,
        },
      }));
      const messages = [message(1, "same-run", changes)];
      const service = new LocalReviewService(repository({ workspacePath: root, messages }));
      const request = { sessionId: "session-review", scope, diffOffset: 0, detailPaths: [] };
      const pages = await Promise.all(
        [0, 80, 160].map((fileOffset) => service.get({ ...request, fileOffset })),
      );
      expect(pages.map((page) => page.files.length)).toEqual([80, 80, 25]);
      expect(pages.every((page) => page.filePage?.total === 185 && !page.truncated)).toBe(true);
      expect(new Set(pages.map((page) => page.comparisonRevision)).size).toBe(1);
      expect(new Set(pages.flatMap((page) => page.files.map((file) => file.path))).size).toBe(185);
      messages[0] = message(
        1,
        "same-run",
        changes.map((change, index) => (index === 184 ? { ...change, additions: 2 } : change)),
      );
      const changed = await service.get({ ...request, fileOffset: 160 });
      expect(changed.runId).toBe(pages[0]?.runId);
      expect(changed.comparisonRevision).not.toBe(pages[0]?.comparisonRevision);
    },
    20_000,
  );

  it("pages a committed branch without treating the first eighty files as the whole comparison", async () => {
    const { root, git } = await gitRepository();
    await git("checkout", "-b", "feature/many-files");
    await mkdir(join(root, "many"));
    await Promise.all(
      Array.from({ length: 185 }, (_, index) =>
        writeFile(join(root, "many", `${String(index).padStart(3, "0")}.txt`), `file ${index}\n`),
      ),
    );
    await git("add", ".");
    await git("commit", "-m", "many changed files");
    const service = new LocalReviewService(repository({ workspacePath: root }));
    const request = {
      sessionId: "session-review",
      scope: "branch" as const,
      baseRef: "main",
      detailPaths: [],
      diffOffset: 0,
    };
    const pages = await Promise.all(
      [0, 80, 160].map((fileOffset) => service.get({ ...request, fileOffset })),
    );
    expect(pages.map((page) => page.files.length)).toEqual([80, 80, 25]);
    expect(pages.every((page) => page.filePage?.total === 185 && !page.truncated)).toBe(true);
    expect(new Set(pages.map((page) => page.comparisonRevision)).size).toBe(1);
    expect(new Set(pages.flatMap((page) => page.files.map((file) => file.path))).size).toBe(185);
    await writeFile(join(root, "many", "next-commit.txt"), "next commit\n");
    await git("add", ".");
    await git("commit", "-m", "next comparison");
    const changed = await service.get({ ...request, fileOffset: 80 });
    expect(changed.comparisonRevision).not.toBe(pages[0]?.comparisonRevision);
  }, 30_000);

  it("reuses cached file details until the working contents change", async () => {
    const { root } = await gitRepository();
    await writeFile(join(root, "tracked.txt"), "alpha\ncached change\ngamma\n");
    const service = new LocalReviewService(repository({ workspacePath: root }));
    const internals = service as unknown as {
      gitBuffer: (root: string, args: string[], signal?: AbortSignal) => Promise<Buffer>;
    };
    const reads = vi.spyOn(internals, "gitBuffer");
    const request = {
      sessionId: "session-review",
      scope: "git" as const,
      fileOffset: 0,
      diffOffset: 0,
    };
    const first = await service.get(request);
    const cached = await service.get({ ...request, diffOffset: 1_000 });
    expect(reads).toHaveBeenCalledTimes(1);
    expect(cached.files[0]?.version).toBe(first.files[0]?.version);
    await writeFile(join(root, "tracked.txt"), "alpha\nnew change\ngamma\n");
    const changed = await service.get(request);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(changed.files[0]?.version).not.toBe(first.files[0]?.version);
  }, 30_000);

  it("preserves complete branch hunks, cached pages and comments beyond the worker edit budget", async () => {
    const { root, git } = await gitRepository();
    await git("checkout", "-b", "feature/branch-pages");
    const path = "branch-pages.txt";
    await writeFile(
      join(root, path),
      `${Array.from({ length: 5_001 }, (_, index) => `branch line ${index + 1}`).join("\n")}\n`,
    );
    await git("add", ".");
    await git("commit", "-m", "branch page fixture");
    const service = new LocalReviewService(repository({ workspacePath: root }));
    const internals = service as unknown as {
      gitBuffer: (root: string, args: string[], signal?: AbortSignal) => Promise<Buffer>;
      gitBlob: (root: string, revision: string, path: string) => Promise<string | null>;
    };
    const reads = vi.spyOn(internals, "gitBuffer");
    const blobs = vi.spyOn(internals, "gitBlob");
    const request = {
      sessionId: "session-review",
      scope: "branch" as const,
      baseRef: "main",
      fileOffset: 0,
      detailPaths: [path],
    };
    const first = await service.get({ ...request, diffOffset: 0 });
    const middle = await service.get({ ...request, diffOffset: 1_000 });
    const last = await service.get({ ...request, diffOffset: 5_000 });
    expect(first.warnings).toEqual([]);
    expect(first.files[0]?.diffPage).toEqual({
      offset: 0,
      nextOffset: 1_000,
      totalLines: 5_001,
    });
    expect(first.files[0]?.additions).toBe(5_001);
    expect(middle.files[0]?.diff?.lines).toHaveLength(1_000);
    expect(last.files[0]?.diff?.lines).toEqual([
      { type: "added", oldLine: null, newLine: 5_001, text: "branch line 5001" },
    ]);
    expect(middle.files[0]?.version).toBe(first.files[0]?.version);
    expect(last.files[0]?.version).toBe(first.files[0]?.version);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(blobs.mock.calls.filter((call) => call[2] === path)).toHaveLength(2);
    const comments = [
      {
        path,
        version: first.files[0]?.version ?? "",
        side: "new" as const,
        startLine: 1,
        endLine: 1,
        text: "first branch line",
        diffOffset: 0,
      },
      {
        path,
        version: last.files[0]?.version ?? "",
        side: "new" as const,
        startLine: 5_001,
        endLine: 5_001,
        text: "last branch line",
        diffOffset: 5_000,
      },
    ];
    const accepted = await service.submit({ request, comments });
    expect(accepted.ok).toBe(true);
    expect(accepted.formattedText).toContain("branch line 5001");
    expect(reads).toHaveBeenCalledTimes(1);
    expect(blobs.mock.calls.filter((call) => call[2] === path)).toHaveLength(2);
    await writeFile(join(root, path), "new committed branch contents\n");
    await git("add", ".");
    await git("commit", "-m", "invalidate branch cache");
    const changed = await service.get({ ...request, diffOffset: 0 });
    expect(reads).toHaveBeenCalledTimes(2);
    expect(changed.comparisonRevision).not.toBe(first.comparisonRevision);
    expect(changed.files[0]?.version).not.toBe(first.files[0]?.version);
    expect(await service.submit({ request, comments })).toMatchObject({
      ok: false,
      staleFiles: [path],
    });
  }, 30_000);

  it("cancels branch patch parsing between batches without publishing partial lines", async () => {
    const { root, git } = await gitRepository();
    await git("checkout", "-b", "feature/cancel-branch");
    await writeFile(join(root, "branch.txt"), "branch line\n".repeat(5_001));
    await git("add", ".");
    await git("commit", "-m", "cancellable branch");
    const service = new LocalReviewService(repository({ workspacePath: root }));
    const internals = service as unknown as {
      git: (
        root: string,
        args: string[],
        signal?: AbortSignal,
      ) => Promise<{ stdout: string; stderr: string }>;
    };
    const original = internals.git.bind(service);
    const controller = new AbortController();
    let requested = false;
    const patch = vi.spyOn(internals, "git").mockImplementation(async (...args) => {
      const result = await original(...args);
      if (args[1].includes("--unified=3")) {
        requested = true;
        setImmediate(() => controller.abort(new Error("cancelled branch parsing")));
      }
      return result;
    });
    const request = {
      sessionId: "session-review",
      scope: "branch" as const,
      baseRef: "main",
      diffOffset: 0,
    };
    try {
      await expect(service.get(request, controller.signal)).rejects.toThrow(
        "cancelled branch parsing",
      );
      expect(requested).toBe(true);
    } finally {
      patch.mockRestore();
    }
    const complete = await service.get(request);
    expect(complete.files[0]?.diffPage?.totalLines).toBe(5_001);
    expect(complete.files[0]?.diff?.truncated).toBe(false);
  }, 20_000);

  it.each([
    ["size", Buffer.alloc(2_000_001, 65)],
    ["lines", Buffer.from("x\n".repeat(100_001))],
    ["CR lines", Buffer.from("x\r".repeat(100_001))],
    ["binary", Buffer.from([65, 0, 66])],
  ] as const)(
    "checks the committed branch %s budget instead of a small working override",
    async (_kind, contents) => {
      const { root, git } = await gitRepository();
      await git("checkout", "-b", "feature/branch-budget");
      await writeFile(join(root, "branch.txt"), contents);
      await git("add", ".");
      await git("commit", "-m", "bounded committed blob");
      await writeFile(join(root, "branch.txt"), "small working override\n");
      const snapshot = await new LocalReviewService(repository({ workspacePath: root })).get({
        sessionId: "session-review",
        scope: "branch",
        baseRef: "main",
        diffOffset: 0,
      });
      expect(snapshot.files[0]).toMatchObject({ diff: null, countsAvailable: false });
      expect(snapshot.warnings.join("\n")).toMatch(/预算/);
    },
    20_000,
  );

  it("keeps batched version hashes byte-compatible and cancellable", async () => {
    const service = new LocalReviewService(repository({ workspacePath: tmpdir() }));
    const internals = service as unknown as {
      versionFor: (context: unknown, source: unknown, identity: string) => Promise<string>;
    };
    const source = {
      status: { path: "batched.txt", changeType: "created" },
      additions: 5_001,
      deletions: 0,
      diff: {
        lines: Array.from({ length: 5_001 }, (_, index) => ({
          type: "added",
          oldLine: null,
          newLine: index + 1,
          text: `line ${index}`,
        })),
        truncated: false,
      },
      workingHash: "synthetic-working-hash",
    };
    const context = { gitPrefix: "", isRepository: false, headCommit: null, baseCommit: null };
    const expected = createHash("sha256")
      .update(
        JSON.stringify({
          identity: "synthetic-identity",
          path: source.status.path,
          changeType: source.status.changeType,
          additions: source.additions,
          deletions: source.deletions,
          diff: source.diff,
          workingHash: source.workingHash,
          headBlob: null,
          baseBlob: null,
        }),
      )
      .digest("hex");
    expect(await internals.versionFor(context, source, "synthetic-identity")).toBe(expected);
    const controller = new AbortController();
    const pending = internals.versionFor(
      { ...context, signal: controller.signal },
      source,
      "synthetic-identity",
    );
    setImmediate(() => controller.abort(new Error("cancelled version hashing")));
    await expect(pending).rejects.toThrow("cancelled version hashing");
  });

  it("cancels a review without returning a partial snapshot", async () => {
    const { root } = await gitRepository();
    const service = new LocalReviewService(repository({ workspacePath: root }));
    const controller = new AbortController();
    controller.abort(new Error("cancelled review"));
    await expect(
      service.get({ sessionId: "session-review", scope: "git", fileOffset: 0 }, controller.signal),
    ).rejects.toThrow("cancelled review");
  });

  it("terminates the active diff worker when the request is cancelled", async () => {
    const { root } = await gitRepository();
    await writeFile(join(root, "tracked.txt"), "alpha\nupdated\ngamma\n");
    const service = new LocalReviewService(repository({ workspacePath: root }));
    const controller = new AbortController();
    const internals = service as unknown as {
      gitBuffer: (root: string, args: string[], signal?: AbortSignal) => Promise<Buffer>;
    };
    const original = internals.gitBuffer.bind(service);
    const terminate = vi.spyOn(Worker.prototype, "terminate");
    vi.spyOn(internals, "gitBuffer").mockImplementation(async (...args) => {
      const buffer = await original(...args);
      setImmediate(() => controller.abort(new Error("cancelled active diff")));
      return buffer;
    });
    try {
      await expect(
        service.get(
          { sessionId: "session-review", scope: "git", diffOffset: 0 },
          controller.signal,
        ),
      ).rejects.toThrow("cancelled active diff");
      expect(terminate).toHaveBeenCalled();
    } finally {
      terminate.mockRestore();
    }
  }, 20_000);

  it("indexes without reading working content and hydrates only requested files, including on submit", async () => {
    const { root } = await gitRepository();
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src", "long.txt"), "an example line\n".repeat(3_900));
    await writeFile(join(root, "tracked.txt"), "alpha\nupdated\ngamma\n");
    const service = new LocalReviewService(repository({ workspacePath: root }));
    const working = vi.spyOn(
      service as unknown as { readWorkingFile: (root: string, path: string) => Promise<unknown> },
      "readWorkingFile",
    );
    const request = { sessionId: "session-review", scope: "git" as const };
    const index = await service.get({ ...request, detailPaths: [] });
    expect(working).not.toHaveBeenCalled();
    expect(
      index.files.every((item) => item.detailPending && !item.version && item.diff === null),
    ).toBe(true);
    const detail = await service.get({ ...request, detailPaths: ["src/long.txt"] });
    const file = detail.files.find((item) => item.path === "src/long.txt");
    expect(file?.diff?.lines).toHaveLength(3_900);
    expect(detail.comparisonRevision).toEqual(index.comparisonRevision);
    const result = await service.submit({
      request: { ...request, detailPaths: [] },
      comments: [
        {
          path: "src/long.txt",
          version: file?.version ?? "",
          side: "new",
          startLine: 3900,
          endLine: 3900,
          text: "Check final line",
        },
      ],
    });
    expect(result.ok).toBe(true);
    expect(result.formattedText).toContain("3900-3900");
    expect(working.mock.calls.map((call) => call[1])).toEqual(["src/long.txt", "src/long.txt"]);
    await expect(service.get({ ...request, detailPaths: ["../elsewhere"] })).rejects.toThrow();
  }, 30_000);

  it("reuses the pinned HEAD blob for the diff and version while detecting later edits", async () => {
    const { root } = await gitRepository();
    await writeFile(join(root, "tracked.txt"), "alpha\nfirst change\ngamma\n");
    const service = new LocalReviewService(repository({ workspacePath: root }));
    const blobLookup = vi.spyOn(
      service as unknown as {
        gitBlob: (root: string, revision: string, path: string) => Promise<string | null>;
      },
      "gitBlob",
    );
    const request = { sessionId: "session-review", scope: "git" as const };
    const first = await service.get(request);
    const firstFile = first.files.find((file) => file.path === "tracked.txt");
    expect(firstFile?.countsAvailable).toBe(true);
    expect(firstFile?.diff?.lines.some((line) => line.text === "first change")).toBe(true);
    expect(blobLookup.mock.calls.filter((call) => call[2] === "tracked.txt")).toHaveLength(1);

    await writeFile(join(root, "tracked.txt"), "alpha\nsecond change\ngamma\n");
    const second = await service.get(request);
    const secondFile = second.files.find((file) => file.path === "tracked.txt");
    expect(secondFile?.countsAvailable).toBe(true);
    expect(secondFile?.diff?.lines.some((line) => line.text === "second change")).toBe(true);
    expect(secondFile?.version).not.toBe(firstFile?.version);
    expect(blobLookup.mock.calls.filter((call) => call[2] === "tracked.txt")).toHaveLength(2);
  }, 20_000);

  it("lists working changes and untracked files with valid selectable lines", async () => {
    const { root, git } = await gitRepository();
    await writeFile(join(root, "tracked.txt"), "alpha\nchanged\ngamma\n");
    await writeFile(join(root, "new.txt"), "first\nsecond\n");
    const statusBefore = await git("status", "--porcelain=v1");
    const service = new LocalReviewService(repository({ workspacePath: root }));

    const snapshot = await service.get({
      sessionId: "session-review",
      scope: "git",
    });
    const tracked = snapshot.files.find((file) => file.path === "tracked.txt");
    const untracked = snapshot.files.find((file) => file.path === "new.txt");

    expect(snapshot.currentBranch).toBe("main");
    expect(tracked?.changeType).toBe("modified");
    expect(tracked?.diff?.lines.some((line) => line.type === "added")).toBe(true);
    expect(untracked?.changeType).toBe("created");
    expect(untracked?.diff).not.toBeNull();
    expect(untracked?.additions).toBe(2);

    const added = tracked?.diff?.lines.find((line) => line.type === "added");
    const removed = tracked?.diff?.lines.find((line) => line.type === "removed");
    expect(added?.newLine).toBe(2);
    expect(removed?.oldLine).toBe(2);
    const result = await service.submit({
      request: { sessionId: "session-review", scope: "git" },
      comments: [
        {
          path: "tracked.txt",
          version: tracked?.version ?? "",
          side: "new",
          startLine: added?.newLine ?? 0,
          endLine: added?.newLine ?? 0,
          text: "请保留这一行并补充校验。",
        },
        {
          path: "tracked.txt",
          version: tracked?.version ?? "",
          side: "old",
          startLine: removed?.oldLine ?? 0,
          endLine: removed?.oldLine ?? 0,
          text: "被替换的内容需要保持兼容。",
        },
      ],
    });

    expect(result.ok).toBe(true);
    expect(result.formattedText).toContain("新行 2-2");
    expect(result.formattedText).toContain("旧行 2-2");
    expect(result.formattedText).toContain("changed");
    expect(result.formattedText).toContain("beta");
    expect(result.formattedText).toContain(`Diff 版本：${tracked?.version}`);
    expect(await git("status", "--porcelain=v1")).toBe(statusBefore);
  }, 20_000);

  it("preserves separate working diff hunks and shifted line numbers", async () => {
    const { root, git } = await gitRepository();
    const original = Array.from({ length: 120 }, (_, index) => `line ${index + 1}`);
    await writeFile(join(root, "tracked.txt"), `${original.join("\n")}\n`);
    await git("add", ".");
    await git("commit", "-m", "multi hunk baseline");
    const changed = [...original];
    changed[9] = "first changed";
    changed[99] = "last changed";
    changed.splice(60, 0, "inserted");
    await writeFile(join(root, "tracked.txt"), `${changed.join("\n")}\n`);
    const service = new LocalReviewService(repository({ workspacePath: root }));

    const snapshot = await service.get({ sessionId: "session-review", scope: "git" });
    const lines = snapshot.files[0]?.diff?.lines ?? [];
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "removed", oldLine: 10, text: "line 10" }),
        expect.objectContaining({ type: "added", newLine: 10, text: "first changed" }),
        expect.objectContaining({ type: "added", newLine: 61, text: "inserted" }),
        expect.objectContaining({ type: "removed", oldLine: 100, text: "line 100" }),
        expect.objectContaining({ type: "added", newLine: 101, text: "last changed" }),
      ]),
    );
    expect(lines.some((line) => line.text === "line 35")).toBe(false);
  }, 20_000);

  it("pins HEAD even if another process commits while a review is loading", async () => {
    const { root, git } = await gitRepository();
    const initialHead = (await git("rev-parse", "HEAD")).trim();
    await writeFile(join(root, "tracked.txt"), "alpha\ncommitted during review\ngamma\n");
    const service = new LocalReviewService(repository({ workspacePath: root }));
    const internals = service as unknown as {
      workingStatuses: (directory: string, head: string | null) => Promise<unknown>;
    };
    const original = internals.workingStatuses.bind(service);
    let capturedHead: string | null = null;
    internals.workingStatuses = async (directory, head) => {
      capturedHead = head;
      await git("add", ".");
      await git("commit", "-m", "concurrent change");
      return original(directory, head);
    };

    const snapshot = await service.get({ sessionId: "session-review", scope: "git" });
    expect(capturedHead).toBe(initialHead);
    expect(snapshot.files[0]?.diff?.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "removed", oldLine: 2, text: "beta" }),
        expect.objectContaining({ type: "added", newLine: 2, text: "committed during review" }),
      ]),
    );
  }, 20_000);

  it("reviews staged and untracked additions in an unborn repository", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-unborn-review-"));
    roots.push(root);
    const git = async (...args: string[]) =>
      (await exec("git.exe", args, { cwd: root, windowsHide: true })).stdout;
    await git("init");
    await writeFile(join(root, "staged.txt"), "staged\n");
    await git("add", "staged.txt");
    await writeFile(join(root, "untracked.txt"), "untracked\n");
    const service = new LocalReviewService(repository({ workspacePath: root }));

    const snapshot = await service.get({ sessionId: "session-review", scope: "git" });
    expect(snapshot.files.map((file) => file.path)).toEqual(["staged.txt", "untracked.txt"]);
    expect(snapshot.files.every((file) => file.diff?.lines[0]?.newLine === 1)).toBe(true);
  }, 20_000);

  it("does not expose selectable lines for a changed binary blob", async () => {
    const { root, git } = await gitRepository();
    await writeFile(join(root, "binary.bin"), Buffer.from([1, 0, 2]));
    await git("add", ".");
    await git("commit", "-m", "binary baseline");
    await writeFile(join(root, "binary.bin"), Buffer.from([1, 0, 3]));
    const service = new LocalReviewService(repository({ workspacePath: root }));

    const snapshot = await service.get({ sessionId: "session-review", scope: "git" });
    expect(snapshot.files.find((file) => file.path === "binary.bin")).toMatchObject({
      diff: null,
      countsAvailable: false,
    });
    expect(snapshot.warnings.join("\n")).toContain("二进制");
  }, 20_000);

  it("suppresses a working diff whose input exceeds the line budget", async () => {
    const { root, git } = await gitRepository();
    await writeFile(join(root, "tracked.txt"), "baseline\n");
    await git("add", ".");
    await git("commit", "-m", "line budget baseline");
    await writeFile(join(root, "tracked.txt"), "x\n".repeat(100_001));
    const service = new LocalReviewService(repository({ workspacePath: root }));

    const snapshot = await service.get({ sessionId: "session-review", scope: "git" });
    expect(snapshot.files[0]?.diff).toBeNull();
    expect(snapshot.warnings.join("\n")).toContain("行数限制");
  }, 20_000);

  it.skipIf(process.platform !== "win32")(
    "does not expose a Git working file replaced by an external hard link",
    async () => {
      const { root } = await gitRepository();
      const outside = await mkdtemp(join(tmpdir(), "mingshen-review-hardlink-outside-"));
      roots.push(outside);
      await writeFile(join(outside, "secret.txt"), "outside secret\n");
      await rm(join(root, "tracked.txt"));
      await link(join(outside, "secret.txt"), join(root, "tracked.txt"));
      const service = new LocalReviewService(repository({ workspacePath: root }));

      const snapshot = await service.get({ sessionId: "session-review", scope: "git" });
      expect(snapshot.files[0]?.diff).toBeNull();
      expect(snapshot.warnings.join("\n")).toContain("链接");
    },
    20_000,
  );

  it("rejects old line numbers when the target file changes after review", async () => {
    const { root } = await gitRepository();
    await writeFile(join(root, "tracked.txt"), "alpha\nreviewed\ngamma\n");
    const service = new LocalReviewService(repository({ workspacePath: root }));
    const snapshot = await service.get({
      sessionId: "session-review",
      scope: "git",
    });
    const file = snapshot.files.find((candidate) => candidate.path === "tracked.txt");
    const added = file?.diff?.lines.find((line) => line.type === "added");

    await writeFile(join(root, "tracked.txt"), "alpha\nchanged again\ngamma\n");
    const result = await service.submit({
      request: { sessionId: "session-review", scope: "git" },
      comments: [
        {
          path: "tracked.txt",
          version: file?.version ?? "",
          side: "new",
          startLine: added?.newLine ?? 2,
          endLine: added?.newLine ?? 2,
          text: "旧行号意见不应进入输入框。",
        },
      ],
    });

    expect(result.ok).toBe(false);
    expect(result.staleFiles).toEqual(["tracked.txt"]);
    expect(result.formattedText).toBeNull();
  }, 20_000);

  it("uses merge-base for a committed branch comparison", async () => {
    const { root, git } = await gitRepository();
    await git("checkout", "-b", "feature/review");
    await writeFile(join(root, "tracked.txt"), "alpha\nbranch change\ngamma\n");
    await git("add", ".");
    await git("commit", "-m", "feature");
    await writeFile(join(root, "tracked.txt"), "alpha\nworktree override\ngamma\n");
    const service = new LocalReviewService(repository({ workspacePath: root }));

    const snapshot = await service.get({
      sessionId: "session-review",
      scope: "branch",
      baseRef: "main",
    });
    const file = snapshot.files.find((candidate) => candidate.path === "tracked.txt");

    expect(snapshot.baseRef).toBe("main");
    expect(snapshot.currentBranch).toBe("feature/review");
    expect(file?.diff?.lines.some((line) => line.text === "branch change")).toBe(true);
    expect(file?.diff?.lines.some((line) => line.text === "worktree override")).toBe(false);
  }, 20_000);

  it("distinguishes the latest completed turn from the whole session", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-session-review-"));
    roots.push(root);
    const firstDiff = createFileDiff("old\n", "first\n").diff ?? undefined;
    const secondDiff = createFileDiff("old\n", "second\n").diff ?? undefined;
    const messages = [
      message(1, "run-1", [
        {
          path: "first.md",
          changeType: "modified",
          additions: 1,
          deletions: 1,
          diff: firstDiff,
        },
      ]),
      message(2, "run-2", [
        {
          path: "second.md",
          changeType: "modified",
          additions: 1,
          deletions: 1,
          diff: secondDiff,
        },
      ]),
    ];
    const service = new LocalReviewService(
      repository({
        workspacePath: root,
        messages,
        latestRun: {
          sessionId: "session-review",
          runId: "run-2",
          startedAt: "2026-11-20T00:00:02.000Z",
          completedAt: "2026-11-20T00:00:03.000Z",
          status: "completed",
        },
      }),
    );

    const sessionReview = await service.get({
      sessionId: "session-review",
      scope: "session",
    });
    const previousReview = await service.get({
      sessionId: "session-review",
      scope: "previous",
    });

    expect(sessionReview.files.map((file) => file.path)).toEqual(["first.md", "second.md"]);
    expect(previousReview.files.map((file) => file.path)).toEqual(["second.md"]);
    expect(previousReview.runId).toBe("run-2");
  }, 10_000);

  it("finds the real previous summary across batches of later non-summary messages", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-previous-review-"));
    roots.push(root);
    const prior = message(1, "run-last-summary", [
      { path: "last.md", changeType: "modified", additions: 1, deletions: 0 },
    ]);
    const later: SessionMessage[] = Array.from({ length: 130 }, (_, index) => ({
      id: `later-${index}`,
      sessionId: "session-review",
      seq: index + 2,
      role: "user" as const,
      parts: [{ type: "text" as const, text: "ordinary message" }],
      createdAt: "2026-11-20T00:00:00.000Z",
    }));
    const service = new LocalReviewService(
      repository({ workspacePath: root, messages: [prior, ...later] }),
    );

    const snapshot = await service.get({ sessionId: "session-review", scope: "previous" });

    expect(snapshot.runId).toBe("run-last-summary");
    expect(snapshot.files.map((file) => file.path)).toEqual(["last.md"]);
    expect(snapshot.truncated).toBe(false);
  }, 10_000);

  it("does not report an older summary as previous when a newer message exceeds the budget", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-previous-large-"));
    roots.push(root);
    const older = message(1, "older-run", [
      { path: "older.md", changeType: "modified", additions: 1, deletions: 0 },
    ]);
    const large: SessionMessage = {
      id: "large-message",
      sessionId: "session-review",
      seq: 2,
      role: "user",
      parts: [{ type: "text", text: "x".repeat(4 * 1024 * 1024) }],
      createdAt: "2026-11-20T00:00:00.000Z",
    };
    const service = new LocalReviewService(
      repository({ workspacePath: root, messages: [older, large] }),
    );

    const snapshot = await service.get({ sessionId: "session-review", scope: "previous" });

    expect(snapshot.runId).toBeNull();
    expect(snapshot.files).toEqual([]);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.warnings.join("\n")).toContain("无法确定上一轮");
    expect(snapshot.warnings.join("\n")).not.toContain("还没有已完成");
  }, 10_000);

  it("marks the session review incomplete when its summary limit is reached", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-session-limited-"));
    roots.push(root);
    const messages = Array.from({ length: 202 }, (_, index) =>
      message(index + 1, `run-${index + 1}`, [
        {
          path: index === 0 ? "older.md" : index === 201 ? "newest.md" : "shared.md",
          changeType: "modified",
          additions: 1,
          deletions: 0,
        },
      ]),
    );
    const service = new LocalReviewService(repository({ workspacePath: root, messages }));

    const snapshot = await service.get({ sessionId: "session-review", scope: "session" });

    expect(snapshot.files.map((file) => file.path)).toEqual(["newest.md", "shared.md"]);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.warnings.join("\n")).toContain("仅显示已检查部分");
    expect(snapshot.runId).toBe("run-202");
  }, 10_000);

  it("keeps Git and branch results within a nested workspace", async () => {
    const { root, git } = await gitRepository();
    const workspace = join(root, "project");
    await mkdir(workspace);
    await writeFile(join(workspace, "inside.txt"), "inside baseline\n");
    await writeFile(join(root, "outside.txt"), "outside baseline\n");
    await git("add", ".");
    await git("commit", "-m", "workspace baseline");
    await git("checkout", "-b", "feature/nested");
    await writeFile(join(workspace, "inside.txt"), "inside branch\n");
    await writeFile(join(root, "outside.txt"), "outside branch\n");
    await git("add", ".");
    await git("commit", "-m", "branch changes");
    await writeFile(join(workspace, "inside.txt"), "inside working\n");
    await writeFile(join(root, "outside.txt"), "outside working\n");
    await writeFile(join(workspace, "new.txt"), "new inside\n");
    const service = new LocalReviewService(repository({ workspacePath: workspace }));

    const working = await service.get({ sessionId: "session-review", scope: "git" });
    const branch = await service.get({
      sessionId: "session-review",
      scope: "branch",
      baseRef: "main",
    });

    expect(working.root).toBe(workspace);
    expect(working.files.map((file) => file.path)).toEqual(["inside.txt", "new.txt"]);
    expect(working.files.find((file) => file.path === "inside.txt")?.diff?.lines).toEqual(
      expect.arrayContaining([expect.objectContaining({ text: "inside working" })]),
    );
    expect(branch.files.map((file) => file.path)).toEqual(["inside.txt"]);
    expect(branch.files[0]?.diff?.lines).toEqual(
      expect.arrayContaining([expect.objectContaining({ text: "inside branch" })]),
    );
    await expect(
      service.get({ sessionId: "session-review", scope: "branch", baseRef: "--help" }),
    ).rejects.toThrow("所选基准分支不存在");
  }, 30_000);

  it("uses only the actual worktree for worktree sessions", async () => {
    const { root, git } = await gitRepository();
    const parent = await mkdtemp(join(tmpdir(), "mingshen-review-worktree-"));
    roots.push(parent);
    const worktree = join(parent, "worktree");
    await git("worktree", "add", "--detach", worktree, "HEAD");
    await writeFile(join(root, "tracked.txt"), "host change\n");
    await writeFile(join(worktree, "tracked.txt"), "worktree change\n");
    const source = repository({
      workspacePath: root,
      sessionOverrides: { executionMode: "worktree" },
    });

    await expect(
      new LocalReviewService(source).get({ sessionId: "session-review", scope: "git" }),
    ).rejects.toThrow("worktree 不可用");
    const service = new LocalReviewService(source, () => worktree);
    const snapshot = await service.get({ sessionId: "session-review", scope: "git" });
    expect(snapshot.workspacePath).toBe(worktree);
    expect(snapshot.root).toBe(worktree);
    expect(snapshot.files[0]?.diff?.lines.some((line) => line.text === "worktree change")).toBe(
      true,
    );
    expect(snapshot.files[0]?.diff?.lines.some((line) => line.text === "host change")).toBe(false);
  }, 30_000);

  it.skipIf(process.platform !== "win32")(
    "does not expose a recorded diff through a junction, hard link or oversized file",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "mingshen-review-guard-"));
      const outside = await mkdtemp(join(tmpdir(), "mingshen-review-outside-"));
      roots.push(root, outside);
      await writeFile(join(outside, "secret.txt"), "outside secret\n");
      await symlink(outside, join(root, "linked"), "junction");
      await link(join(outside, "secret.txt"), join(root, "hard.txt"));
      await writeFile(join(root, "large.txt"), Buffer.alloc(16 * 1024 * 1024 + 1, 65));
      const diff = createFileDiff("old\n", "outside secret\n").diff ?? undefined;
      const changes = ["linked/secret.txt", "hard.txt", "large.txt"].map((path) => ({
        path,
        changeType: "modified" as const,
        additions: 1,
        deletions: 1,
        diff,
      }));
      const service = new LocalReviewService(
        repository({ workspacePath: root, messages: [message(1, "run-1", changes)] }),
      );
      const snapshot = await service.get({ sessionId: "session-review", scope: "session" });

      expect(snapshot.files).toHaveLength(3);
      expect(snapshot.files.every((file) => file.diff === null)).toBe(true);
      expect(snapshot.warnings.join("\n")).toMatch(/链接/);
      expect(snapshot.warnings.join("\n")).toMatch(/16 MiB/);
    },
    30_000,
  );
});
