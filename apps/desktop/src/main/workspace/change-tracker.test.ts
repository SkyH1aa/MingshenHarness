import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ChangeSnapshot,
  changedFiles,
  snapshotWorkspaceChanges,
  type WorkspaceChangeSnapshot,
} from "./change-tracker";

const exec = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "mingshen-change-tracker-"));
  roots.push(root);
  const workspace = join(root, "repo");
  await mkdir(workspace);
  const git = async (...args: string[]) =>
    (await exec("git.exe", args, { cwd: workspace, windowsHide: true })).stdout;
  await git("init");
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.invalid");
  await git("config", "core.autocrlf", "false");
  await writeFile(join(workspace, "original.txt"), "old\n");
  await writeFile(join(workspace, "rename-source.txt"), "a\nb\nc\n");
  await git("add", ".");
  await git("commit", "-m", "fixture");
  return { workspace, git };
}

function snapshot(
  values: Array<[string, ChangeSnapshot]>,
  pathsComplete = true,
): WorkspaceChangeSnapshot {
  return Object.assign(new Map(values), { complete: pathsComplete, pathsComplete, reasons: [] });
}

describe("bounded workspace change snapshots", () => {
  it("reports staged and unstaged changes, renames, Unicode paths and bounded untracked lines", async () => {
    const { workspace, git } = await fixture();
    const before = await snapshotWorkspaceChanges(workspace);
    expect(before.complete).toBe(true);
    await writeFile(join(workspace, "original.txt"), "new\n");
    await git("add", "original.txt");
    await writeFile(join(workspace, "original.txt"), "new\nmore\n");
    await git("mv", "rename-source.txt", "重命名 目标.txt");
    await writeFile(join(workspace, "新建 文档.txt"), "one\ntwo\n");

    const after = await snapshotWorkspaceChanges(workspace);
    expect(after.complete).toBe(true);
    expect(after.get("original.txt")).toMatchObject({ status: "MM", additions: 2, deletions: 1 });
    expect(after.get("重命名 目标.txt")).toMatchObject({ status: "R " });
    expect(after.get("新建 文档.txt")).toMatchObject({ status: "??", additions: 2, deletions: 0 });
    expect(changedFiles(before, after)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "original.txt", changeType: "modified" }),
        expect.objectContaining({ path: "新建 文档.txt", changeType: "created", additions: 2 }),
      ]),
    );
  }, 20_000);

  it("never reads oversized or binary untracked files as accurate zero-line counts", async () => {
    const { workspace } = await fixture();
    const before = await snapshotWorkspaceChanges(workspace);
    await writeFile(join(workspace, "big.txt"), Buffer.alloc(256 * 1024 + 1, 65));
    await writeFile(join(workspace, "binary.dat"), Buffer.from([65, 0, 66]));
    const after = await snapshotWorkspaceChanges(workspace);
    expect(after.complete).toBe(false);
    expect(after.pathsComplete).toBe(true);
    expect(after.get("big.txt")).toMatchObject({ countsIncomplete: true });
    expect(after.get("binary.dat")).toMatchObject({ countsIncomplete: true });
    expect(changedFiles(before, after)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "big.txt", changeType: "created", countsIncomplete: true }),
        expect.objectContaining({ path: "binary.dat", countsIncomplete: true }),
      ]),
    );
  }, 20_000);

  it("caps the number of untracked files while retaining their paths", async () => {
    const { workspace } = await fixture();
    await Promise.all(
      Array.from({ length: 205 }, (_, index) =>
        writeFile(join(workspace, `item-${String(index).padStart(3, "0")}.txt`), "line\n"),
      ),
    );
    const after = await snapshotWorkspaceChanges(workspace);
    expect(after.pathsComplete).toBe(true);
    expect(after.size).toBe(205);
    expect([...after.values()].filter((value) => value.countsIncomplete)).toHaveLength(105);
    expect([...after.values()].filter((value) => value.additions === 1)).toHaveLength(100);
    expect(after.reasons).toContain("change-fingerprint-unavailable");
  }, 20_000);

  it("limits tracking to the selected workspace subdirectory using local paths", async () => {
    const { workspace, git } = await fixture();
    const nested = join(workspace, "项目Folder");
    await mkdir(nested);
    await writeFile(join(nested, "tracked.txt"), "old\n");
    await git("add", ".");
    await git("commit", "-m", "nested fixture");
    await writeFile(join(workspace, "original.txt"), "outside\n");
    await writeFile(join(nested, "tracked.txt"), "inside\nextra\n");
    await writeFile(join(nested, "新建.txt"), "local\n");

    const state = await snapshotWorkspaceChanges(join(workspace, "项目folder"));
    expect(state.complete).toBe(true);
    expect([...state.keys()].sort()).toEqual(["tracked.txt", "新建.txt"].sort());
    expect(state.get("tracked.txt")).toMatchObject({ additions: 2, deletions: 1 });
    expect(state.get("新建.txt")).toMatchObject({ additions: 1 });
  }, 20_000);

  it("marks non-repositories incomplete instead of treating them as clean", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-change-not-git-"));
    roots.push(root);
    const state = await snapshotWorkspaceChanges(root);
    expect(state.complete).toBe(false);
    expect(state.pathsComplete).toBe(false);
    expect(state.reasons).toContain("git-status-unavailable");
  });

  it("does not invent deletions, or creations from an incomplete baseline", () => {
    const tracked = { status: " M", additions: 1, deletions: 1 };
    expect(changedFiles(snapshot([["file.txt", tracked]]), snapshot([]))).toEqual([]);
    expect(changedFiles(snapshot([], false), snapshot([["file.txt", tracked]]))).toEqual([]);
    expect(changedFiles(snapshot([["file.txt", tracked]]), snapshot([], false))).toEqual([]);
    expect(changedFiles(snapshot([]), snapshot([["file.txt", tracked]]))).toEqual([
      { path: "file.txt", changeType: "modified", additions: 1, deletions: 1 },
    ]);
  });

  it("detects metadata changes even when line counts stay the same", async () => {
    const { workspace } = await fixture();
    await writeFile(join(workspace, "original.txt"), "first\n");
    await writeFile(join(workspace, "big.txt"), Buffer.alloc(256 * 1024 + 1, 65));
    const before = await snapshotWorkspaceChanges(workspace);
    await writeFile(join(workspace, "original.txt"), "second\n");
    await writeFile(join(workspace, "big.txt"), Buffer.alloc(256 * 1024 + 2, 66));
    const after = await snapshotWorkspaceChanges(workspace);
    expect(changedFiles(before, after)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "original.txt", changeType: "modified" }),
        expect.objectContaining({
          path: "big.txt",
          changeType: "modified",
          countsIncomplete: true,
        }),
      ]),
    );
  }, 20_000);

  it("propagates an already canceled request as AbortError even with a string reason", async () => {
    const controller = new AbortController();
    controller.abort("stopped");
    await expect(snapshotWorkspaceChanges(null, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
      cause: "stopped",
    });
  });

  it("cancels a running Git operation promptly", async () => {
    const { workspace, git } = await fixture();
    await writeFile(join(workspace, ".gitattributes"), "original.txt filter=hang\n");
    await git("add", ".gitattributes");
    await git("commit", "-m", "filter attribute");
    const script = join(workspace, "hang-filter.cjs");
    const pidFile = join(workspace, "filter.pid");
    await writeFile(
      script,
      'require("node:fs").appendFileSync(process.argv[2], String(process.pid) + "\\n"); setInterval(() => {}, 1000);\n',
    );
    const hangingFilter = `"${process.execPath.replaceAll("\\", "/")}" "${script.replaceAll("\\", "/")}" "${pidFile.replaceAll("\\", "/")}"`;
    await git("config", "filter.hang.clean", hangingFilter);
    await git("config", "filter.hang.required", "true");
    await writeFile(join(workspace, "original.txt"), "different\n");
    const controller = new AbortController();
    const pending = snapshotWorkspaceChanges(workspace, controller.signal);
    const until = Date.now() + 2_500;
    let pids: number[] = [];
    while (Date.now() < until) {
      try {
        pids = (await readFile(pidFile, "utf8"))
          .trim()
          .split("\n")
          .map(Number)
          .filter((pid) => pid > 0);
        if (pids.length) break;
      } catch {
        // The filter has not written its PID yet.
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(pids.length).toBeGreaterThan(0);
    const started = Date.now();
    controller.abort("stopped");
    await expect(pending).rejects.toMatchObject({ name: "AbortError", cause: "stopped" });
    expect(Date.now() - started).toBeLessThan(4_000);
    pids = (await readFile(pidFile, "utf8"))
      .trim()
      .split("\n")
      .map(Number)
      .filter((pid) => pid > 0);
    for (const pid of pids) {
      try {
        process.kill(pid, 0);
        throw new Error(`Filter process ${pid} is still running`);
      } catch (error) {
        expect(error).toMatchObject({ code: "ESRCH" });
      }
    }
  }, 20_000);
});
