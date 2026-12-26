import { randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type {
  SnapshotPreferences,
  SnapshotRestoreResult,
  SnapshotRetention,
  SnapshotView,
  SnapshotWorkspace,
} from "../../shared/domain";
import {
  applyGuardedOperations,
  inspectGuardedPaths,
  listGuardedWorkspaceFiles,
} from "./guarded-workspace-io";
import { safeFilePath } from "./safe-file-path";
import { SerialAdmission } from "./serial-admission";
import { workspacePathsOverlap } from "./workspace-path-overlap";

const IGNORED_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  "dist",
  "out",
  "release",
  ".next",
  ".turbo",
  ".cache",
]);
export const SNAPSHOT_MAX_BYTES = 1024 * 1024 * 1024;
export const PARTIAL_CHECKPOINT_MAX_FILE_BYTES = 25 * 1024 * 1024;
export const PARTIAL_CHECKPOINT_MAX_BYTES = 128 * 1024 * 1024;
export const PARTIAL_CHECKPOINT_MAX_BYTES_PER_RUN = 128 * 1024 * 1024;
export const MAX_PARTIAL_CHECKPOINTS_PER_RUN = 128;
const MAX_FILES = 100_000;
const SNAPSHOT_RETENTION_KEY = "workspace.snapshotRetention";
const SNAPSHOT_PREFERENCES_KEY = "workspace.snapshotPreferences";
const SNAPSHOT_MAINTENANCE_INTERVAL = 60 * 60 * 1000;
const SNAPSHOT_MANIFEST_MAX_BYTES = 32 * 1024 * 1024;
const SNAPSHOT_ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

interface SnapshotServiceOptions {
  settings?: { getSetting(key: string): unknown; setSetting(key: string, value: unknown): void };
  isWorkspaceBusy?: (workspacePath: string) => boolean;
  onMaintenanceError?: (error: unknown) => void;
}

interface SnapshotManifestBase {
  id: string;
  sessionId: string;
  runId: string;
  workspacePath: string;
  files: string[];
  fileCount: number;
  totalBytes: number;
  createdAt: string;
}

interface FullSnapshotManifest extends SnapshotManifestBase {
  kind?: "full";
}

interface PartialSnapshotManifest extends SnapshotManifestBase {
  kind: "partial";
  missingPaths: string[];
}

type SnapshotManifest = FullSnapshotManifest | PartialSnapshotManifest;

interface CheckpointPath {
  absolutePath: string;
  relativePath: string;
  key: string;
}

function pathKey(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function workspaceKey(path: string): string {
  if (typeof path !== "string" || !isAbsolute(path)) throw new Error("工作目录必须是绝对路径。");
  return pathKey(resolve(path));
}

function assertNoOverlappingPaths(paths: CheckpointPath[], label: string): void {
  const keys = new Set<string>();
  for (const path of paths) {
    if (keys.has(path.key)) {
      throw new Error(`${label}包含重复或相互重叠的路径：${path.relativePath}`);
    }
    keys.add(path.key);
  }
  for (const path of paths) {
    let separator = path.key.lastIndexOf("/");
    while (separator > 0) {
      const ancestor = path.key.slice(0, separator);
      if (keys.has(ancestor)) {
        throw new Error(`${label}包含重复或相互重叠的路径：${path.relativePath}`);
      }
      separator = ancestor.lastIndexOf("/");
    }
  }
}

function assertSnapshotStorageOutsideWorkspace(workspacePath: string, snapshotRoot: string): void {
  const snapshotLocal = relative(workspacePath, snapshotRoot);
  if (!snapshotLocal || (!snapshotLocal.startsWith("..") && !isAbsolute(snapshotLocal))) {
    throw new Error("快照存储目录不能位于工作区内部。");
  }
}

async function resolveCheckpointPaths(
  workspacePath: string,
  paths: string[],
): Promise<CheckpointPath[]> {
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error("文件检查点至少需要一个目标路径。");
  }
  if (paths.length > MAX_FILES) {
    throw new Error(`单个文件检查点不能超过 ${MAX_FILES} 个目标路径。`);
  }

  const scopedPaths: CheckpointPath[] = [];
  for (const inputPath of paths) {
    if (typeof inputPath !== "string" || !isAbsolute(inputPath)) {
      throw new Error("文件检查点目标必须是工作区内的绝对路径。");
    }
    const localPath = relative(workspacePath, resolve(inputPath));
    const absolutePath = await safeFilePath(workspacePath, localPath);
    const relativePath = relative(workspacePath, absolutePath);
    scopedPaths.push({
      absolutePath,
      relativePath,
      key: pathKey(relativePath),
    });
  }
  assertNoOverlappingPaths(scopedPaths, "文件检查点");
  return scopedPaths;
}

async function validateManifestPaths(
  workspacePath: string,
  paths: string[],
  label: string,
): Promise<CheckpointPath[]> {
  if (!Array.isArray(paths)) throw new Error(`${label}清单损坏。`);
  const scopedPaths: CheckpointPath[] = [];
  for (const path of paths) {
    if (typeof path !== "string" || !path || isAbsolute(path)) {
      throw new Error(`${label}包含无效的相对路径。`);
    }
    const absolutePath = await safeFilePath(workspacePath, path);
    const relativePath = relative(workspacePath, absolutePath);
    scopedPaths.push({
      absolutePath,
      relativePath,
      key: pathKey(relativePath),
    });
  }
  assertNoOverlappingPaths(scopedPaths, label);
  return scopedPaths;
}

async function collectFiles(
  root: string,
  signal?: AbortSignal,
  current = root,
  result: string[] = [],
  budget = { bytes: 0 },
): Promise<string[]> {
  signal?.throwIfAborted();
  if (process.platform === "win32" && current === root && result.length === 0) {
    const listed = await listGuardedWorkspaceFiles(
      root,
      {
        ignoredDirectories: [...IGNORED_DIRECTORIES],
        maxFiles: MAX_FILES,
        maxTotalBytes: SNAPSHOT_MAX_BYTES,
      },
      signal ? { signal } : {},
    );
    signal?.throwIfAborted();
    return listed.files.map((file) => file.path);
  }
  const entries = await readdir(current, { withFileTypes: true });
  for (const entry of entries) {
    signal?.throwIfAborted();
    if (entry.isDirectory() && IGNORED_DIRECTORIES.has(entry.name)) {
      continue;
    }
    const fullPath = join(current, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(root, signal, fullPath, result, budget);
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    const metadata = await stat(fullPath);
    budget.bytes += metadata.size;
    if (budget.bytes > SNAPSHOT_MAX_BYTES) {
      throw new Error("工作区可快照文件超过 1 GiB，无法创建完整文件快照。");
    }
    result.push(relative(root, fullPath));
    if (result.length > MAX_FILES) {
      throw new Error(`工作区文件超过 ${MAX_FILES} 个，无法创建完整文件快照。`);
    }
  }
  return result;
}

async function readManifest(path: string): Promise<SnapshotManifest | null> {
  try {
    const root = dirname(path);
    const directory = await lstat(root);
    if (!directory.isDirectory() || directory.isSymbolicLink()) return null;
    try {
      await lstat(join(root, "incomplete.json"));
      return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
    }
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > SNAPSHOT_MANIFEST_MAX_BYTES)
      return null;
    const manifest = JSON.parse(await readFile(path, "utf8")) as SnapshotManifest;
    if (
      !manifest ||
      typeof manifest !== "object" ||
      typeof manifest.id !== "string" ||
      !SNAPSHOT_ID_PATTERN.test(manifest.id) ||
      manifest.id.toLowerCase() !== basename(root).toLowerCase() ||
      typeof manifest.workspacePath !== "string" ||
      !isAbsolute(manifest.workspacePath) ||
      typeof manifest.sessionId !== "string" ||
      typeof manifest.runId !== "string" ||
      typeof manifest.createdAt !== "string" ||
      !Number.isFinite(Date.parse(manifest.createdAt)) ||
      !Array.isArray(manifest.files) ||
      !Number.isSafeInteger(manifest.fileCount) ||
      manifest.fileCount < 0 ||
      (manifest.kind !== undefined && manifest.kind !== "full" && manifest.kind !== "partial")
    )
      return null;
    return manifest;
  } catch {
    return null;
  }
}

export class SnapshotService {
  private readonly checkpoints = new SerialAdmission();
  private readonly lockedSnapshots = new Set<string>();
  private readonly restoringWorkspaces = new Set<string>();
  private readonly capturingWorkspaces = new Set<string>();
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null;
  private maintenanceTask: Promise<void> | null = null;
  private maintenanceRequested = false;
  private disposed = false;

  constructor(
    private readonly snapshotRoot: string,
    private readonly options: SnapshotServiceOptions = {},
  ) {}

  getPreferences(): SnapshotPreferences {
    const stored = this.options.settings?.getSetting(SNAPSHOT_PREFERENCES_KEY);
    if (stored == null) return { autoCreate: true, managedFilesOnly: true };
    if (typeof stored !== "object" || Array.isArray(stored)) return { autoCreate: true };
    const saved = stored as Partial<SnapshotPreferences>;
    if (saved.autoCreate === false) return { autoCreate: false };
    if (saved.autoCreate === true && saved.managedFilesOnly === true)
      return { autoCreate: true, managedFilesOnly: true };
    return { autoCreate: true };
  }

  setPreferences(input: unknown): SnapshotPreferences {
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      typeof (input as { autoCreate?: unknown }).autoCreate !== "boolean" ||
      ("managedFilesOnly" in input && typeof input.managedFilesOnly !== "boolean")
    )
      throw new Error("自动创建快照设置无效。");
    if (!this.options.settings) throw new Error("快照设置不可用。");
    const { autoCreate, managedFilesOnly } = input as SnapshotPreferences;
    const preferences = {
      autoCreate,
      ...(autoCreate && managedFilesOnly ? { managedFilesOnly: true } : {}),
    };
    this.options.settings.setSetting(SNAPSHOT_PREFERENCES_KEY, preferences);
    return preferences;
  }

  getRetention(): SnapshotRetention {
    const stored = this.options.settings?.getSetting(SNAPSHOT_RETENTION_KEY);
    const days =
      stored && typeof stored === "object" && !Array.isArray(stored)
        ? (stored as { retentionDays?: unknown }).retentionDays
        : null;
    return {
      retentionDays:
        typeof days === "number" && Number.isSafeInteger(days) && days >= 1 && days <= 3650
          ? days
          : null,
    };
  }

  setRetention(input: unknown): SnapshotRetention {
    if (!input || typeof input !== "object" || Array.isArray(input) || !("retentionDays" in input))
      throw new Error("快照保留时间无效。");
    const days = (input as { retentionDays: unknown }).retentionDays;
    if (
      days !== null &&
      !(typeof days === "number" && Number.isSafeInteger(days) && days >= 1 && days <= 3650)
    )
      throw new Error("快照保留时间必须为永久或 1 至 3650 天的整数。");
    if (!this.options.settings) throw new Error("快照保留设置不可用。");
    const retention: SnapshotRetention = { retentionDays: days as number | null };
    this.options.settings.setSetting(SNAPSHOT_RETENTION_KEY, retention);
    if (this.maintenanceTimer) this.requestMaintenance();
    return retention;
  }

  startMaintenance(): void {
    if (this.maintenanceTimer || this.disposed) return;
    this.maintenanceTimer = setInterval(
      () => this.requestMaintenance(),
      SNAPSHOT_MAINTENANCE_INTERVAL,
    );
    this.maintenanceTimer.unref();
    this.requestMaintenance();
  }

  private requestMaintenance(): void {
    if (this.disposed) return;
    if (this.maintenanceTask) {
      this.maintenanceRequested = true;
      return;
    }
    this.maintenanceTask = this.cleanupExpired()
      .then(() => undefined)
      .catch((error: unknown) => this.options.onMaintenanceError?.(error))
      .finally(() => {
        this.maintenanceTask = null;
        if (this.maintenanceRequested && !this.disposed) {
          this.maintenanceRequested = false;
          this.requestMaintenance();
        }
      });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer);
    this.maintenanceTimer = null;
    await this.maintenanceTask;
  }

  async cleanupExpired(now = Date.now()): Promise<number> {
    if (this.getRetention().retentionDays === null) return 0;
    const manifests = await this.readAllManifests(() => this.disposed);
    let removed = 0;
    const failures: unknown[] = [];
    for (const manifest of manifests) {
      if (this.disposed) break;
      const days = this.getRetention().retentionDays;
      if (days === null) break;
      if (Date.parse(manifest.createdAt) > now - days * 24 * 60 * 60 * 1000) continue;
      try {
        if (await this.removeSnapshot(manifest.id, manifest.workspacePath, now)) removed += 1;
      } catch (error) {
        if (!(error instanceof Error) || !error.message.startsWith("SNAPSHOT_IN_USE:"))
          failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "部分过期快照未能清理。");
    return removed;
  }

  isWorkspaceRestoring(workspacePath: string): boolean {
    for (const restoring of this.restoringWorkspaces) {
      if (workspacePathsOverlap(workspacePath, restoring)) return true;
    }
    return false;
  }

  isWorkspaceSnapshotting(workspacePath: string): boolean {
    for (const capturing of this.capturingWorkspaces) {
      if (workspacePathsOverlap(workspacePath, capturing)) return true;
    }
    return false;
  }

  private assertWorkspaceIdle(workspacePath: string): void {
    if (
      this.isWorkspaceRestoring(workspacePath) ||
      this.isWorkspaceSnapshotting(workspacePath) ||
      this.options.isWorkspaceBusy?.(workspacePath)
    )
      throw new Error(
        "SNAPSHOT_IN_USE: 工作目录正在运行任务、恢复快照，或存在待核实的写入保护；请完成任务或核实后重试。",
      );
  }

  async removeForSession(sessionId: string): Promise<void> {
    for (const snapshot of await this.list(sessionId)) await this.remove(snapshot.id);
  }

  async createManual(input: { sessionId: string; workspacePath: string }): Promise<SnapshotView> {
    const key = workspaceKey(input.workspacePath);
    this.assertWorkspaceIdle(input.workspacePath);
    // Register before the first await so new runs and overlapping captures cannot race.
    this.capturingWorkspaces.add(key);
    try {
      return await this.create({ ...input, runId: `manual:${randomUUID()}` });
    } finally {
      this.capturingWorkspaces.delete(key);
    }
  }

  async create(input: {
    sessionId: string;
    runId: string;
    workspacePath: string;
    signal?: AbortSignal;
    onProgress?: (copied: number, total: number) => void;
  }): Promise<SnapshotView> {
    input.signal?.throwIfAborted();
    const id = randomUUID();
    const root = join(this.snapshotRoot, id);
    const filesRoot = join(root, "files");
    const incompletePath = join(root, "incomplete.json");
    const workspacePath = resolve(input.workspacePath);
    assertSnapshotStorageOutsideWorkspace(workspacePath, resolve(this.snapshotRoot));
    const files = await collectFiles(workspacePath, input.signal);
    input.signal?.throwIfAborted();

    let totalBytes = 0;
    let copyMayStillBeRunning = false;
    this.lockedSnapshots.add(id);
    try {
      await mkdir(filesRoot, { recursive: true });
      input.signal?.throwIfAborted();
      if (process.platform === "win32") {
        // A failed guarded request may still be stopping. Leave a non-restorable
        // record and copies intact until its process is known to have stopped.
        await writeFile(
          incompletePath,
          JSON.stringify({
            id,
            sessionId: input.sessionId,
            runId: input.runId,
            workspacePath,
            createdAt: new Date().toISOString(),
            state: "copying",
          }),
          "utf8",
        );
        input.signal?.throwIfAborted();
        // Yield the guard to other sessions between batches. The incomplete
        // marker stays in place until every batch has been acknowledged.
        input.onProgress?.(0, files.length);
        for (let offset = 0; offset < files.length; offset += 128) {
          input.signal?.throwIfAborted();
          const batch = files.slice(offset, offset + 128);
          copyMayStillBeRunning = true;
          const copied = await applyGuardedOperations(
            {
              root: filesRoot,
              sourceRoot: workspacePath,
              operations: batch.map((file) => ({
                kind: "copy" as const,
                sourcePath: file,
                targetPath: file,
                createParents: true,
              })),
            },
            input.signal ? { signal: input.signal } : {},
          );
          copyMayStillBeRunning = false;
          input.signal?.throwIfAborted();
          if (copied.copied !== batch.length) throw new Error("快照复制数量不匹配。");
          totalBytes += copied.bytes;
          if (totalBytes > SNAPSHOT_MAX_BYTES) throw new Error("快照期间文件增长超过 1 GiB。");
          input.onProgress?.(offset + batch.length, files.length);
        }
        copyMayStillBeRunning = false;
      } else {
        for (const file of files) {
          input.signal?.throwIfAborted();
          const source = await safeFilePath(workspacePath, file);
          const target = join(filesRoot, file);
          await mkdir(dirname(target), { recursive: true });
          input.signal?.throwIfAborted();
          await copyFile(source, target);
          input.signal?.throwIfAborted();
          totalBytes += (await stat(source)).size;
          if (totalBytes > SNAPSHOT_MAX_BYTES) throw new Error("快照期间文件增长超过 1 GiB。");
        }
      }

      input.signal?.throwIfAborted();
      const manifest: SnapshotManifest = {
        id,
        sessionId: input.sessionId,
        runId: input.runId,
        workspacePath,
        files,
        fileCount: files.length,
        totalBytes,
        createdAt: new Date().toISOString(),
      };
      await writeFile(join(root, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
      input.signal?.throwIfAborted();
      if (process.platform === "win32") await rm(incompletePath, { force: true });
      input.signal?.throwIfAborted();
      return this.toView(manifest);
    } catch (error) {
      if (copyMayStillBeRunning) {
        const message = error instanceof Error ? error.message : String(error);
        const incomplete = new Error(
          `SNAPSHOT_COPY_INCOMPLETE: 快照复制未确认结束，已保留记录和副本：${incompletePath}。${message}`,
          { cause: error },
        );
        if (error instanceof Error) incomplete.name = error.name;
        throw incomplete;
      }
      await rm(root, { recursive: true, force: true });
      throw error;
    } finally {
      this.lockedSnapshots.delete(id);
    }
  }

  async createFileCheckpoint(input: {
    sessionId: string;
    runId: string;
    workspacePath: string;
    paths: string[];
    signal?: AbortSignal;
  }): Promise<SnapshotView> {
    return this.checkpoints.run(() => this.createFileCheckpointLocked(input), input.signal);
  }

  private async createFileCheckpointLocked(input: {
    sessionId: string;
    runId: string;
    workspacePath: string;
    paths: string[];
    signal?: AbortSignal;
  }): Promise<SnapshotView> {
    input.signal?.throwIfAborted();
    const guardOptions = input.signal ? { signal: input.signal } : {};
    const workspacePath = resolve(input.workspacePath);
    assertSnapshotStorageOutsideWorkspace(workspacePath, resolve(this.snapshotRoot));
    const scopedPaths = await resolveCheckpointPaths(workspacePath, input.paths);

    const files: string[] = [];
    const missingPaths: string[] = [];
    let totalBytes = 0;
    if (process.platform === "win32") {
      const inspections = await inspectGuardedPaths(
        workspacePath,
        scopedPaths.map((path) => path.relativePath),
        guardOptions,
      );
      for (const inspection of inspections) {
        if (inspection.state === "missing") {
          missingPaths.push(inspection.path);
          continue;
        }
        if (inspection.size > PARTIAL_CHECKPOINT_MAX_FILE_BYTES) {
          throw new Error("单个文件超过 25 MiB，无法创建文件检查点。");
        }
        totalBytes += inspection.size;
        if (totalBytes > PARTIAL_CHECKPOINT_MAX_BYTES) {
          throw new Error("文件检查点超过 128 MiB，未创建检查点。");
        }
        files.push(inspection.path);
      }
    } else {
      for (const scopedPath of scopedPaths) {
        let metadata: Awaited<ReturnType<typeof lstat>>;
        try {
          metadata = await lstat(scopedPath.absolutePath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            missingPaths.push(scopedPath.relativePath);
            continue;
          }
          throw error;
        }
        if (metadata.isSymbolicLink()) {
          throw new Error("文件检查点目标不能是符号链接。");
        }
        if (!metadata.isFile()) {
          throw new Error(`文件检查点目标必须是普通文件：${scopedPath.relativePath}`);
        }
        if (metadata.size > PARTIAL_CHECKPOINT_MAX_FILE_BYTES) {
          throw new Error("单个文件超过 25 MiB，无法创建文件检查点。");
        }
        totalBytes += metadata.size;
        if (totalBytes > PARTIAL_CHECKPOINT_MAX_BYTES) {
          throw new Error("文件检查点超过 128 MiB，未创建文件检查点。");
        }
        files.push(scopedPath.relativePath);
      }
    }

    const runCheckpoints = (
      await this.readAllManifests(() => Boolean(input.signal?.aborted))
    ).filter((manifest) => manifest.kind === "partial" && manifest.runId === input.runId);
    input.signal?.throwIfAborted();
    if (runCheckpoints.length >= MAX_PARTIAL_CHECKPOINTS_PER_RUN) {
      throw new Error(
        `SNAPSHOT_CHECKPOINT_LIMIT: 同一运行最多创建 ${MAX_PARTIAL_CHECKPOINTS_PER_RUN} 个文件检查点，请结束当前轮次后继续。`,
      );
    }
    const checkpointBytes = runCheckpoints.reduce(
      (total, manifest) =>
        total +
        (Number.isFinite(manifest.totalBytes) && manifest.totalBytes > 0 ? manifest.totalBytes : 0),
      0,
    );
    if (checkpointBytes + totalBytes > PARTIAL_CHECKPOINT_MAX_BYTES_PER_RUN) {
      throw new Error(
        "SNAPSHOT_CHECKPOINT_LIMIT: 本轮局部文件检查点累计超过 128 MiB，未创建新的检查点。",
      );
    }

    const id = randomUUID();
    const root = join(this.snapshotRoot, id);
    const filesRoot = join(root, "files");
    const incompletePath = join(root, "incomplete.json");
    let copyMayStillBeRunning = false;
    this.lockedSnapshots.add(id);
    try {
      await mkdir(filesRoot, { recursive: true });
      let copiedBytes = 0;
      if (process.platform === "win32") {
        await writeFile(
          incompletePath,
          JSON.stringify({
            id,
            sessionId: input.sessionId,
            runId: input.runId,
            workspacePath,
            createdAt: new Date().toISOString(),
            state: "copying",
            kind: "partial",
          }),
          "utf8",
        );
        input.signal?.throwIfAborted();
        copyMayStillBeRunning = files.length > 0;
        const copied = files.length
          ? await applyGuardedOperations(
              {
                root: filesRoot,
                sourceRoot: workspacePath,
                operations: files.map((file) => ({
                  kind: "copy" as const,
                  sourcePath: file,
                  targetPath: file,
                  createParents: true,
                })),
              },
              guardOptions,
            )
          : { copies: [], bytes: 0 };
        copyMayStillBeRunning = false;
        for (const copy of copied.copies) {
          if (copy.bytes > PARTIAL_CHECKPOINT_MAX_FILE_BYTES) {
            throw new Error("检查点创建期间单个文件增长超过 25 MiB。");
          }
        }
        copiedBytes = copied.bytes;
        if (copiedBytes > PARTIAL_CHECKPOINT_MAX_BYTES) {
          throw new Error("检查点创建期间文件总量增长超过 128 MiB。");
        }
        if (checkpointBytes + copiedBytes > PARTIAL_CHECKPOINT_MAX_BYTES_PER_RUN) {
          throw new Error(
            "SNAPSHOT_CHECKPOINT_LIMIT: 检查点创建期间本轮累计超过 128 MiB，未保留检查点。",
          );
        }
      } else {
        for (const file of files) {
          const source = await safeFilePath(workspacePath, file);
          const target = join(filesRoot, file);
          await mkdir(dirname(target), { recursive: true });
          await copyFile(source, target);
          const copiedSize = (await stat(target)).size;
          if (copiedSize > PARTIAL_CHECKPOINT_MAX_FILE_BYTES) {
            throw new Error("检查点创建期间单个文件增长超过 25 MiB。");
          }
          copiedBytes += copiedSize;
          if (copiedBytes > PARTIAL_CHECKPOINT_MAX_BYTES) {
            throw new Error("检查点创建期间文件总量增长超过 128 MiB。");
          }
          if (checkpointBytes + copiedBytes > PARTIAL_CHECKPOINT_MAX_BYTES_PER_RUN) {
            throw new Error(
              "SNAPSHOT_CHECKPOINT_LIMIT: 检查点创建期间本轮累计超过 128 MiB，未保留检查点。",
            );
          }
        }
      }

      if (process.platform === "win32") {
        if (missingPaths.length)
          await applyGuardedOperations(
            {
              root: workspacePath,
              operations: missingPaths.map((missingPath) => ({
                kind: "assert" as const,
                path: missingPath,
                state: "missing" as const,
              })),
            },
            guardOptions,
          );
      } else {
        for (const missingPath of missingPaths) {
          try {
            await lstat(await safeFilePath(workspacePath, missingPath));
            throw new Error(`检查点目标在创建期间出现：${missingPath}`);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
        }
      }

      input.signal?.throwIfAborted();
      const manifest: PartialSnapshotManifest = {
        id,
        sessionId: input.sessionId,
        runId: input.runId,
        workspacePath,
        kind: "partial",
        files,
        missingPaths,
        fileCount: files.length,
        totalBytes: copiedBytes,
        createdAt: new Date().toISOString(),
      };
      await writeFile(join(root, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
      if (process.platform === "win32") await rm(incompletePath, { force: true });
      return this.toView(manifest);
    } catch (error) {
      if (copyMayStillBeRunning) {
        throw new Error(
          `SNAPSHOT_COPY_INCOMPLETE: 检查点复制未确认结束，已保留记录和副本：${incompletePath}。`,
          { cause: error },
        );
      }
      await rm(root, { recursive: true, force: true });
      throw error;
    } finally {
      this.lockedSnapshots.delete(id);
    }
  }

  async list(sessionId: string): Promise<SnapshotView[]> {
    return (await this.readAllManifests())
      .filter((manifest) => manifest.sessionId === sessionId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map((manifest) => this.toView(manifest));
  }

  async listWorkspaces(): Promise<SnapshotWorkspace[]> {
    const groups = new Map<string, SnapshotWorkspace>();
    for (const manifest of await this.readAllManifests()) {
      const key = workspaceKey(manifest.workspacePath);
      const existing = groups.get(key);
      if (existing) existing.snapshotCount += 1;
      else groups.set(key, { workspacePath: resolve(manifest.workspacePath), snapshotCount: 1 });
    }
    return [...groups.values()].sort((left, right) =>
      left.workspacePath.localeCompare(right.workspacePath),
    );
  }

  async listWorkspace(workspacePath: string): Promise<SnapshotView[]> {
    const key = workspaceKey(workspacePath);
    return (await this.readAllManifests())
      .filter((manifest) => workspaceKey(manifest.workspacePath) === key)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map((manifest) => this.toView(manifest));
  }

  async restore(snapshotId: string, workspacePath: string): Promise<SnapshotRestoreResult> {
    if (!SNAPSHOT_ID_PATTERN.test(snapshotId)) throw new Error("快照 ID 无效。");
    const id = snapshotId.toLowerCase();
    const key = workspaceKey(workspacePath);
    this.assertWorkspaceIdle(workspacePath);
    if (this.lockedSnapshots.has(id))
      throw new Error("SNAPSHOT_IN_USE: 快照正在使用中，请等待完成后重试。");
    this.lockedSnapshots.add(id);
    this.restoringWorkspaces.add(key);
    try {
      return await this.restoreLocked(snapshotId, workspacePath);
    } finally {
      this.restoringWorkspaces.delete(key);
      this.lockedSnapshots.delete(id);
    }
  }

  private async restoreLocked(
    snapshotId: string,
    workspacePath: string,
  ): Promise<SnapshotRestoreResult> {
    const root = resolve(this.snapshotRoot, snapshotId);
    const relativeRoot = relative(resolve(this.snapshotRoot), root);
    if (!relativeRoot || relativeRoot.startsWith("..") || isAbsolute(relativeRoot)) {
      throw new Error("快照路径无效。");
    }
    const manifest = await readManifest(join(root, "manifest.json"));
    if (!manifest) {
      throw new Error("快照不存在或已损坏。");
    }
    if (workspaceKey(manifest.workspacePath) !== workspaceKey(workspacePath)) {
      throw new Error("快照与当前工作目录不匹配。");
    }
    if (manifest.kind !== undefined && manifest.kind !== "full" && manifest.kind !== "partial") {
      throw new Error("快照类型无效。");
    }
    if (!Array.isArray(manifest.files)) {
      throw new Error("快照文件清单损坏。");
    }
    const isPartial = manifest.kind === "partial";
    const validatedFiles = await validateManifestPaths(workspacePath, manifest.files, "快照文件");
    let validatedMissingPaths: CheckpointPath[] = [];
    if (isPartial) {
      if (!Array.isArray(manifest.missingPaths)) {
        throw new Error("部分文件检查点清单损坏。");
      }
      validatedMissingPaths = await validateManifestPaths(
        workspacePath,
        manifest.missingPaths,
        "检查点缺失文件",
      );
      const combined = [...validatedFiles, ...validatedMissingPaths];
      if (combined.length === 0) throw new Error("部分文件检查点不包含目标路径。");
      assertNoOverlappingPaths(combined, "部分文件检查点");
      await this.assertRestoreTargetsAreFilesOrMissing(workspacePath, [
        ...manifest.files,
        ...manifest.missingPaths,
      ]);
    }

    if (process.platform === "win32") {
      const sourceInspections = await inspectGuardedPaths(
        join(root, "files"),
        validatedFiles.map((file) => file.relativePath),
      );
      if (sourceInspections.some((inspection) => inspection.state !== "file"))
        throw new Error("快照文件损坏。");
    } else {
      for (const file of validatedFiles) {
        if (!(await stat(await safeFilePath(join(root, "files"), file.relativePath))).isFile())
          throw new Error("快照文件损坏。");
      }
    }

    let safety: SnapshotView;
    if (isPartial) {
      await this.assertRestoreTargetsAreFilesOrMissing(workspacePath, [
        ...manifest.files,
        ...manifest.missingPaths,
      ]);
      safety = await this.createFileCheckpoint({
        sessionId: manifest.sessionId,
        runId: `redo:${manifest.runId}:${manifest.id}:${randomUUID()}`,
        workspacePath,
        paths: [...validatedFiles, ...validatedMissingPaths].map((path) => path.absolutePath),
      });
    } else {
      safety = await this.create({
        sessionId: manifest.sessionId,
        runId: `redo:${manifest.runId}`,
        workspacePath,
      });
    }

    if (isPartial) {
      await this.assertRestoreTargetsAreFilesOrMissing(workspacePath, [
        ...manifest.files,
        ...manifest.missingPaths,
      ]);
      if (process.platform === "win32") {
        const restored = await applyGuardedOperations({
          root: workspacePath,
          sourceRoot: join(root, "files"),
          operations: [
            ...[...manifest.files, ...manifest.missingPaths].map((path) => ({
              kind: "assert" as const,
              path,
              state: "file-or-missing" as const,
            })),
            ...manifest.missingPaths.map((path) => ({
              kind: "delete" as const,
              path,
              allowMissing: true,
            })),
            ...manifest.files.map((path) => ({
              kind: "copy" as const,
              sourcePath: path,
              targetPath: path,
              createParents: true,
            })),
          ],
        });
        return {
          restored: restored.copied,
          removed: restored.deleted,
          safetySnapshotId: safety.id,
        };
      }
      let removed = 0;
      let restored = 0;
      for (const missingPath of manifest.missingPaths) {
        const target = await safeFilePath(workspacePath, missingPath);
        try {
          if (!(await lstat(target)).isFile()) throw new Error("部分文件检查点恢复目标不是文件。");
          await rm(target);
          removed += 1;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      for (const file of manifest.files) {
        const source = await safeFilePath(join(root, "files"), file);
        const target = await safeFilePath(workspacePath, file);
        await mkdir(dirname(target), { recursive: true });
        await copyFile(source, target);
        restored += 1;
      }
      return { restored, removed, safetySnapshotId: safety.id };
    }

    const expected = new Set(
      manifest.files.map((file) =>
        process.platform === "win32"
          ? file.replaceAll("\\", "/").toLowerCase()
          : file.replaceAll("\\", "/"),
      ),
    );
    const currentFiles = await collectFiles(resolve(workspacePath));
    if (process.platform === "win32") {
      const toDelete = currentFiles.filter((file) => {
        const normalized = file.replaceAll("\\", "/");
        return !expected.has(normalized.toLowerCase());
      });
      const restored = await applyGuardedOperations({
        root: workspacePath,
        sourceRoot: join(root, "files"),
        operations: [
          ...toDelete.map((path) => ({
            kind: "delete" as const,
            path,
            allowMissing: true,
          })),
          ...manifest.files.map((path) => ({
            kind: "copy" as const,
            sourcePath: path,
            targetPath: path,
            createParents: true,
          })),
        ],
      });
      const finalFiles = await collectFiles(resolve(workspacePath));
      const normalizedFinal = finalFiles
        .map((file) => file.replaceAll("\\", "/").toLowerCase())
        .sort();
      const normalizedExpected = [...expected].sort();
      if (
        normalizedFinal.length !== normalizedExpected.length ||
        normalizedFinal.some((file, index) => file !== normalizedExpected[index])
      ) {
        throw new Error(
          `快照恢复期间工作区文件集合发生变化，结果未验证；可使用安全快照 ${safety.id} 恢复。`,
        );
      }
      return {
        restored: restored.copied,
        removed: restored.deleted,
        safetySnapshotId: safety.id,
      };
    }
    let removed = 0;
    for (const currentFile of currentFiles) {
      const normalized = currentFile.replaceAll("\\", "/");
      if (!expected.has(normalized)) {
        await rm(join(workspacePath, currentFile), { force: true });
        removed += 1;
      }
    }

    let restored = 0;
    for (const file of manifest.files) {
      const source = join(root, "files", file);
      const target = await safeFilePath(workspacePath, file);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(source, target);
      restored += 1;
    }
    return { restored, removed, safetySnapshotId: safety.id };
  }

  private async assertRestoreTargetsAreFilesOrMissing(
    workspacePath: string,
    paths: string[],
  ): Promise<void> {
    if (process.platform === "win32") {
      await inspectGuardedPaths(workspacePath, paths);
      return;
    }
    for (const path of paths) {
      const target = await safeFilePath(workspacePath, path);
      try {
        if (!(await lstat(target)).isFile()) {
          throw new Error(`文件检查点恢复目标不是普通文件：${path}`);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }

  private async readAllManifests(shouldStop?: () => boolean): Promise<SnapshotManifest[]> {
    await mkdir(this.snapshotRoot, { recursive: true });
    const entries = await readdir(this.snapshotRoot, { withFileTypes: true });
    const directories = entries.filter(
      (entry) => entry.isDirectory() && SNAPSHOT_ID_PATTERN.test(entry.name),
    );
    const manifests: SnapshotManifest[] = [];
    for (let index = 0; index < directories.length; index += 4) {
      if (shouldStop?.()) break;
      const batch = await Promise.all(
        directories
          .slice(index, index + 4)
          .map((entry) => readManifest(join(this.snapshotRoot, entry.name, "manifest.json"))),
      );
      for (const manifest of batch) {
        if (!manifest) continue;
        // Enumeration needs metadata only; the full path lists are loaded by restore.
        manifest.files = [];
        if (manifest.kind === "partial") manifest.missingPaths = [];
        manifests.push(manifest);
      }
    }
    return manifests;
  }

  async remove(snapshotId: string, workspacePath?: string): Promise<void> {
    await this.removeSnapshot(snapshotId, workspacePath);
  }

  private async removeSnapshot(
    snapshotId: string,
    expectedWorkspace?: string,
    expireAt?: number,
  ): Promise<boolean> {
    if (!SNAPSHOT_ID_PATTERN.test(snapshotId)) throw new Error("快照 ID 无效。");
    const id = snapshotId.toLowerCase();
    if (this.lockedSnapshots.has(id))
      throw new Error("SNAPSHOT_IN_USE: 快照正在使用中，请等待完成后重试。");
    this.lockedSnapshots.add(id);
    const target = resolve(this.snapshotRoot, snapshotId);
    const root = resolve(this.snapshotRoot);
    try {
      if (!basename(target) || relative(root, target).startsWith("..")) {
        throw new Error("快照路径无效。");
      }
      const manifest = await readManifest(join(target, "manifest.json"));
      if (!manifest) throw new Error("快照不存在、损坏或复制尚未确认结束。");
      if (
        expectedWorkspace !== undefined &&
        workspaceKey(manifest.workspacePath) !== workspaceKey(expectedWorkspace)
      )
        throw new Error("快照与所选工作目录不匹配。");
      this.assertWorkspaceIdle(manifest.workspacePath);
      if (expireAt !== undefined) {
        const days = this.getRetention().retentionDays;
        if (days === null || Date.parse(manifest.createdAt) > expireAt - days * 24 * 60 * 60 * 1000)
          return false;
      }
      await rm(target, { recursive: true, force: true });
      return true;
    } finally {
      this.lockedSnapshots.delete(id);
    }
  }

  private toView(manifest: SnapshotManifest): SnapshotView {
    return {
      id: manifest.id,
      sessionId: manifest.sessionId,
      runId: manifest.runId,
      workspacePath: manifest.workspacePath,
      fileCount: manifest.fileCount,
      createdAt: manifest.createdAt,
      kind: manifest.kind === "partial" ? "partial" : "full",
    };
  }
}
