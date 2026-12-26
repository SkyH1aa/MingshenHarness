import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDirectoryAliasOrSkip,
  removeDirectoryAliasBounded,
  removeTemporaryRootBounded,
} from "./directory-alias-fixture";
import { SnapshotService } from "./snapshot-service";

const roots: string[] = [];
const aliasPaths: string[] = [];

afterEach(async () => {
  for (const aliasPath of aliasPaths.splice(0)) {
    await removeDirectoryAliasBounded(aliasPath);
  }
  for (const root of roots.splice(0)) await removeTemporaryRootBounded(root);
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "mingshen-snapshot-management-"));
  roots.push(root);
  const snapshotRoot = join(root, "snapshots");
  const workspace = join(root, "workspace");
  await mkdir(snapshotRoot);
  await mkdir(workspace);
  await writeFile(join(workspace, "keep.txt"), "untouched");
  const settings = new Map<string, unknown>();
  let busy = false;
  const service = new SnapshotService(snapshotRoot, {
    settings: {
      getSetting: (key) => settings.get(key) ?? null,
      setSetting: (key, value) => void settings.set(key, value),
    },
    isWorkspaceBusy: () => busy,
  });
  async function snapshot(input: {
    sessionId: string;
    workspacePath?: string;
    createdAt?: string;
    incomplete?: boolean;
    kind?: "partial";
  }) {
    const id = randomUUID();
    const directory = join(snapshotRoot, id);
    await mkdir(directory);
    await writeFile(
      join(directory, "manifest.json"),
      JSON.stringify({
        id,
        sessionId: input.sessionId,
        runId: `run-${input.sessionId}`,
        workspacePath: input.workspacePath ?? workspace,
        files: [],
        fileCount: 0,
        totalBytes: 0,
        createdAt: input.createdAt ?? "2025-01-01T00:00:00.000Z",
        ...(input.kind ? { kind: input.kind, missingPaths: ["old.txt"] } : {}),
      }),
    );
    if (input.incomplete) await writeFile(join(directory, "incomplete.json"), "{}");
    return id;
  }
  return {
    root,
    snapshotRoot,
    workspace,
    settings,
    service,
    snapshot,
    setBusy: (value: boolean) => (busy = value),
  };
}

describe("workspace snapshot management", () => {
  it("defaults automatic full snapshots on and persists an explicit opt-out independently of retention", async () => {
    const f = await fixture();
    expect(f.service.getPreferences()).toEqual({ autoCreate: true, managedFilesOnly: true });
    f.settings.set("workspace.snapshotPreferences", { autoCreate: true });
    expect(f.service.getPreferences()).toEqual({ autoCreate: true });
    expect(f.service.setPreferences({ autoCreate: true, managedFilesOnly: true })).toEqual({
      autoCreate: true,
      managedFilesOnly: true,
    });
    expect(() =>
      f.service.setPreferences({ autoCreate: true, managedFilesOnly: "false" }),
    ).toThrow();
    expect(f.service.setPreferences({ autoCreate: false })).toEqual({ autoCreate: false });
    expect(f.service.getPreferences()).toEqual({ autoCreate: false });
    expect(
      new SnapshotService(f.snapshotRoot, {
        settings: {
          getSetting: (key) => f.settings.get(key),
          setSetting: (key, value) => void f.settings.set(key, value),
        },
      }).getPreferences(),
    ).toEqual({ autoCreate: false });
    expect(f.service.getRetention()).toEqual({ retentionDays: null });
    for (const input of [null, false, {}, { autoCreate: 0 }, { autoCreate: "false" }])
      expect(() => f.service.setPreferences(input)).toThrow();
    expect(f.service.getPreferences()).toEqual({ autoCreate: false });
    f.settings.set("workspace.snapshotPreferences", { autoCreate: "false" });
    expect(f.service.getPreferences()).toEqual({ autoCreate: true });
  });

  it("locks overlapping manual captures before awaiting and releases on failure", async () => {
    const f = await fixture();
    let reject!: (reason: Error) => void;
    const capture = vi.spyOn(f.service, "create").mockImplementation(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    const pending = f.service.createManual({ sessionId: "s", workspacePath: f.workspace });
    expect(f.service.isWorkspaceSnapshotting(f.workspace)).toBe(true);
    expect(f.service.isWorkspaceSnapshotting(join(f.workspace, "child"))).toBe(true);
    expect(f.service.isWorkspaceSnapshotting(join(f.root, "other"))).toBe(false);
    await expect(
      f.service.createManual({ sessionId: "second", workspacePath: f.workspace }),
    ).rejects.toThrow("SNAPSHOT_IN_USE");
    expect(capture).toHaveBeenCalledOnce();
    reject(new Error("fixture capture failed"));
    await expect(pending).rejects.toThrow("fixture capture failed");
    expect(f.service.isWorkspaceSnapshotting(f.workspace)).toBe(false);
    f.setBusy(true);
    await expect(
      f.service.createManual({ sessionId: "s", workspacePath: f.workspace }),
    ).rejects.toThrow("SNAPSHOT_IN_USE");
    expect(capture).toHaveBeenCalledOnce();
  });

  it("creates a real manual snapshot and restoration safety backup with automatic snapshots off", async () => {
    const f = await fixture();
    f.service.setPreferences({ autoCreate: false });
    const manual = await f.service.createManual({
      sessionId: "manual-session",
      workspacePath: f.workspace,
    });
    expect(manual).toMatchObject({ sessionId: "manual-session", kind: "full", fileCount: 1 });
    expect(manual.runId).toMatch(/^manual:/);
    await writeFile(join(f.workspace, "keep.txt"), "changed");
    const restored = await f.service.restore(manual.id, f.workspace);
    expect(restored.restored).toBe(1);
    expect((await f.service.listWorkspace(f.workspace)).map((item) => item.id)).toContain(
      restored.safetySnapshotId,
    );
    expect(await readFile(join(f.workspace, "keep.txt"), "utf8")).toBe("untouched");
    await f.service.restore(restored.safetySnapshotId, f.workspace);
    expect(await readFile(join(f.workspace, "keep.txt"), "utf8")).toBe("changed");
    expect(f.service.getPreferences()).toEqual({ autoCreate: false });
  }, 20_000);

  it("groups complete legacy and partial snapshots by working folder across sessions", async () => {
    const f = await fixture();
    const other = join(f.root, "other");
    const first = await f.snapshot({ sessionId: "deleted" });
    const second = await f.snapshot({ sessionId: "current", kind: "partial" });
    await f.snapshot({ sessionId: "different", workspacePath: other });
    await f.snapshot({ sessionId: "incomplete", incomplete: true });

    expect(await f.service.listWorkspaces()).toEqual(
      expect.arrayContaining([
        { workspacePath: f.workspace, snapshotCount: 2 },
        { workspacePath: other, snapshotCount: 1 },
      ]),
    );
    expect((await f.service.listWorkspaces()).length).toBe(2);
    const snapshots = await f.service.listWorkspace(join(f.workspace, "."));
    expect(snapshots).toHaveLength(2);
    expect(snapshots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: first, sessionId: "deleted", kind: "full" }),
        expect.objectContaining({ id: second, sessionId: "current", kind: "partial" }),
      ]),
    );
    if (process.platform === "win32") {
      expect(await f.service.listWorkspace(f.workspace.toUpperCase())).toHaveLength(2);
    }
    await expect(f.service.listWorkspace("relative")).rejects.toThrow("绝对路径");
  });

  it("defaults to permanent, validates limits, and deletes only expired complete snapshots", async () => {
    const f = await fixture();
    const now = Date.parse("2026-01-11T00:00:00.000Z");
    const expired = await f.snapshot({ sessionId: "old", createdAt: "2026-01-01T00:00:00.000Z" });
    const recent = await f.snapshot({ sessionId: "new", createdAt: "2026-01-10T00:00:00.000Z" });
    const incomplete = await f.snapshot({ sessionId: "incomplete", incomplete: true });

    expect(f.service.getRetention()).toEqual({ retentionDays: null });
    expect(await f.service.cleanupExpired(now)).toBe(0);
    expect(() => f.service.setRetention({ retentionDays: 0 })).toThrow();
    expect(() => f.service.setRetention({ retentionDays: 3651 })).toThrow();
    expect(() => f.service.setRetention({ retentionDays: 2.5 })).toThrow();
    expect(() => f.service.setRetention({ retentionDays: "2" })).toThrow();
    expect(f.service.setRetention({ retentionDays: 2 })).toEqual({ retentionDays: 2 });
    expect(await f.service.cleanupExpired(now)).toBe(1);
    await expect(access(join(f.snapshotRoot, expired))).rejects.toThrow();
    await expect(access(join(f.snapshotRoot, recent))).resolves.toBeUndefined();
    await expect(
      access(join(f.snapshotRoot, incomplete, "incomplete.json")),
    ).resolves.toBeUndefined();
    await expect(readFile(join(f.workspace, "keep.txt"), "utf8")).resolves.toBe("untouched");
    expect(f.service.setRetention({ retentionDays: null })).toEqual({ retentionDays: null });
  });

  it("refuses deletion and restoration while the workspace is busy and retries retention later", async () => {
    const f = await fixture();
    const id = await f.snapshot({ sessionId: "busy" });
    f.service.setRetention({ retentionDays: 1 });
    f.setBusy(true);
    await expect(f.service.remove(id, f.workspace)).rejects.toThrow("SNAPSHOT_IN_USE");
    await expect(f.service.restore(id, f.workspace)).rejects.toThrow("SNAPSHOT_IN_USE");
    expect(await f.service.cleanupExpired(Date.parse("2026-01-01T00:00:00.000Z"))).toBe(0);
    await expect(access(join(f.snapshotRoot, id))).resolves.toBeUndefined();
    f.setBusy(false);
    expect(await f.service.cleanupExpired(Date.parse("2026-01-01T00:00:00.000Z"))).toBe(1);
  });

  it("checks directory ownership and retains unconfirmed copies on manual deletion", async () => {
    const f = await fixture();
    const id = await f.snapshot({ sessionId: "s" });
    const incomplete = await f.snapshot({ sessionId: "incomplete", incomplete: true });
    await expect(f.service.remove(id, join(f.root, "wrong"))).rejects.toThrow("不匹配");
    await expect(f.service.remove(id, "")).rejects.toThrow("绝对路径");
    await expect(f.service.remove(incomplete, f.workspace)).rejects.toThrow("未确认结束");
    await expect(f.service.restore(incomplete, f.workspace)).rejects.toThrow("不存在或已损坏");
    await f.service.remove(id, f.workspace);
    await expect(access(join(f.snapshotRoot, id))).rejects.toThrow();
    await expect(access(join(f.snapshotRoot, incomplete))).resolves.toBeUndefined();
    await expect(readFile(join(f.workspace, "keep.txt"), "utf8")).resolves.toBe("untouched");
  });

  it("rechecks the current retention policy immediately before deleting each record", async () => {
    const f = await fixture();
    const id = await f.snapshot({ sessionId: "s" });
    let reads = 0;
    const service = new SnapshotService(f.snapshotRoot, {
      settings: {
        getSetting: () => ({ retentionDays: ++reads >= 3 ? null : 1 }),
        setSetting: () => undefined,
      },
    });
    expect(await service.cleanupExpired(Date.parse("2026-01-01T00:00:00.000Z"))).toBe(0);
    await expect(access(join(f.snapshotRoot, id))).resolves.toBeUndefined();
  });

  it("runs configured retention in the background and disposes the maintenance timer", async () => {
    const f = await fixture();
    const id = await f.snapshot({ sessionId: "s" });
    f.service.setRetention({ retentionDays: 1 });
    f.service.startMaintenance();
    try {
      await vi.waitFor(async () => {
        await expect(access(join(f.snapshotRoot, id))).rejects.toThrow();
      });
    } finally {
      await f.service.dispose();
    }
    await expect(readFile(join(f.workspace, "keep.txt"), "utf8")).resolves.toBe("untouched");
  });

  it("locks a restoring workspace and snapshot before the first asynchronous read", async () => {
    const f = await fixture();
    const id = await f.snapshot({ sessionId: "s", incomplete: true });
    const restoring = f.service.restore(id, f.workspace);
    expect(f.service.isWorkspaceRestoring(f.workspace)).toBe(true);
    await expect(f.service.remove(id, f.workspace)).rejects.toThrow("SNAPSHOT_IN_USE");
    await expect(restoring).rejects.toThrow();
    expect(f.service.isWorkspaceRestoring(f.workspace)).toBe(false);
  });

  it("protects overlapping folders and aliases while a snapshot is being restored", async (context) => {
    const f = await fixture();
    const id = await f.snapshot({ sessionId: "s", incomplete: true });
    const alias = join(f.root, "workspace-alias");
    if (!(await createDirectoryAliasOrSkip(context, f.workspace, alias))) return;
    aliasPaths.push(alias);
    const restoring = f.service.restore(id, f.workspace);
    expect(f.service.isWorkspaceRestoring(join(f.workspace, "missing", "child"))).toBe(true);
    expect(f.service.isWorkspaceRestoring(f.root)).toBe(true);
    expect(f.service.isWorkspaceRestoring(alias)).toBe(true);
    expect(f.service.isWorkspaceRestoring(join(f.root, "workspace-neighbor"))).toBe(false);
    await expect(f.service.restore(id, join(alias, "child"))).rejects.toThrow("SNAPSHOT_IN_USE");
    await expect(restoring).rejects.toThrow();
    expect(f.service.isWorkspaceRestoring(alias)).toBe(false);
  });
});
