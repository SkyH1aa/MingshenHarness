import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyGuardedOperations,
  inspectGuardedPaths,
  listGuardedWorkspaceFiles,
} from "./guarded-workspace-io";
import { SnapshotService } from "./snapshot-service";

vi.mock("./guarded-workspace-io", () => ({
  applyGuardedOperations: vi.fn(),
  inspectGuardedPaths: vi.fn(),
  listGuardedWorkspaceFiles: vi.fn(),
}));

const temporaryRoots: string[] = [];

afterEach(async () => {
  vi.resetAllMocks();
  for (const root of temporaryRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "mingshen-snapshot-cancel-"));
  temporaryRoots.push(root);
  const workspace = join(root, "workspace");
  const snapshotRoot = join(root, "snapshots");
  await mkdir(workspace);
  await writeFile(join(workspace, "file.txt"), "original", "utf8");
  return { workspace, snapshotRoot, service: new SnapshotService(snapshotRoot) };
}

describe("SnapshotService cancellation", () => {
  it("does not enumerate or create a snapshot when already canceled", async () => {
    const { workspace, snapshotRoot, service } = await fixture();
    const controller = new AbortController();
    controller.abort();

    await expect(
      service.create({
        sessionId: "s",
        runId: "r",
        workspacePath: workspace,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(listGuardedWorkspaceFiles).not.toHaveBeenCalled();
    await expect(access(snapshotRoot)).rejects.toThrow();
    await expect(readFile(join(workspace, "file.txt"), "utf8")).resolves.toBe("original");
  });

  it.skipIf(process.platform !== "win32")(
    "passes cancellation to guarded enumeration before creating the destination",
    async () => {
      const { workspace, snapshotRoot, service } = await fixture();
      const controller = new AbortController();
      let started!: () => void;
      const enumerationStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      vi.mocked(listGuardedWorkspaceFiles).mockImplementationOnce(
        async (_root, _input, options) => {
          expect(options?.signal).toBe(controller.signal);
          started();
          return await new Promise((_resolve, reject) => {
            options?.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted", "AbortError")),
              { once: true },
            );
          });
        },
      );

      const pending = service.create({
        sessionId: "s",
        runId: "r",
        workspacePath: workspace,
        signal: controller.signal,
      });
      await enumerationStarted;
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(applyGuardedOperations).not.toHaveBeenCalled();
      await expect(access(snapshotRoot)).rejects.toThrow();
    },
  );

  it.skipIf(process.platform !== "win32")(
    "retains a non-restorable record if a guarded copy is canceled without confirmed completion",
    async () => {
      const { workspace, snapshotRoot, service } = await fixture();
      const controller = new AbortController();
      let started!: () => void;
      const copyStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      vi.mocked(listGuardedWorkspaceFiles).mockResolvedValueOnce({
        files: [{ path: "file.txt", size: 8 }],
        totalBytes: 8,
      });
      vi.mocked(applyGuardedOperations).mockImplementationOnce(async (input, options) => {
        expect(options?.signal).toBe(controller.signal);
        await writeFile(join(input.root, "file.txt"), "partial", "utf8");
        started();
        return await new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        });
      });

      const pending = service.create({
        sessionId: "s",
        runId: "r",
        workspacePath: workspace,
        signal: controller.signal,
      });
      await copyStarted;
      controller.abort();
      await expect(pending).rejects.toMatchObject({
        name: "AbortError",
        message: expect.stringContaining("SNAPSHOT_COPY_INCOMPLETE"),
      });
      const [id] = await readdir(snapshotRoot);
      expect(id).toBeTruthy();
      const snapshotDirectory = join(snapshotRoot, id as string);
      const record = JSON.parse(await readFile(join(snapshotDirectory, "incomplete.json"), "utf8"));
      expect(record).toMatchObject({
        id,
        sessionId: "s",
        runId: "r",
        workspacePath: workspace,
        state: "copying",
      });
      await expect(access(join(snapshotDirectory, "manifest.json"))).rejects.toThrow();
      await expect(readFile(join(snapshotDirectory, "files", "file.txt"), "utf8")).resolves.toBe(
        "partial",
      );
      expect(await service.list("s")).toEqual([]);
      await expect(readFile(join(workspace, "file.txt"), "utf8")).resolves.toBe("original");
    },
  );

  it.skipIf(process.platform !== "win32")(
    "cleans the temporary copy when cancellation follows confirmed copy completion",
    async () => {
      const { workspace, snapshotRoot, service } = await fixture();
      const controller = new AbortController();
      vi.mocked(listGuardedWorkspaceFiles).mockResolvedValueOnce({
        files: [{ path: "file.txt", size: 8 }],
        totalBytes: 8,
      });
      vi.mocked(applyGuardedOperations).mockImplementationOnce(async (input) => {
        await writeFile(join(input.root, "file.txt"), "original", "utf8");
        controller.abort();
        return { copied: 1, deleted: 0, asserted: 0, bytes: 8, copies: [] };
      });

      await expect(
        service.create({
          sessionId: "s",
          runId: "r",
          workspacePath: workspace,
          signal: controller.signal,
        }),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(await readdir(snapshotRoot)).toEqual([]);
      await expect(readFile(join(workspace, "file.txt"), "utf8")).resolves.toBe("original");
    },
  );

  it.skipIf(process.platform !== "win32")(
    "retains a non-restorable partial checkpoint when guarded copying has not been confirmed stopped",
    async () => {
      const { workspace, snapshotRoot, service } = await fixture();
      vi.mocked(inspectGuardedPaths).mockResolvedValueOnce([
        { path: "file.txt", state: "file", size: 8 },
      ]);
      vi.mocked(applyGuardedOperations).mockImplementationOnce(async (input) => {
        await writeFile(join(input.root, "file.txt"), "partial", "utf8");
        throw new Error("fixture: worker completion unconfirmed");
      });
      await expect(
        service.createFileCheckpoint({
          sessionId: "s",
          runId: "partial-run",
          workspacePath: workspace,
          paths: [join(workspace, "file.txt")],
        }),
      ).rejects.toThrow("SNAPSHOT_COPY_INCOMPLETE");
      const [id] = await readdir(snapshotRoot);
      expect(id).toBeTruthy();
      const snapshotDirectory = join(snapshotRoot, id as string);
      expect(
        JSON.parse(await readFile(join(snapshotDirectory, "incomplete.json"), "utf8")),
      ).toMatchObject({
        state: "copying",
        kind: "partial",
      });
      expect(await service.list("s")).toEqual([]);
      await expect(service.remove(id as string, workspace)).rejects.toThrow("未确认结束");
      await expect(readFile(join(snapshotDirectory, "files", "file.txt"), "utf8")).resolves.toBe(
        "partial",
      );
    },
  );
});
