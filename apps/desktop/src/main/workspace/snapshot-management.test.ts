import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SnapshotService } from "./snapshot-service";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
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

  it("protects overlapping folders and aliases while a snapshot is being restored", async () => {
    const f = await fixture();
    const id = await f.snapshot({ sessionId: "s", incomplete: true });
    const alias = join(f.root, "workspace-alias");
    await symlink(f.workspace, alias, process.platform === "win32" ? "junction" : "dir");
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
