import { execFile, spawn } from "node:child_process";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import type { FileChange } from "../../shared/domain";

const SNAPSHOT_TIMEOUT_MS = 3_000;
const MAX_GIT_OUTPUT_BYTES = 2_000_000;
const MAX_UNTRACKED_FILE_BYTES = 256 * 1024;
const MAX_UNTRACKED_TOTAL_BYTES = 2 * 1024 * 1024;
const MAX_UNTRACKED_FILES = 100;
const MAX_FINGERPRINT_FILES = 200;
const PROCESS_CLEANUP_TIMEOUT_MS = 2_500;

export interface ChangeSnapshot {
  status: string;
  additions: number;
  deletions: number;
  countsIncomplete?: boolean;
  /** Best-effort metadata for detecting changes with unchanged line counts. */
  fingerprint?: string;
}

export interface WorkspaceChangeSnapshot extends Map<string, ChangeSnapshot> {
  /** False when paths, line counts or change fingerprints are incomplete. */
  complete: boolean;
  /** False when Git status did not provide the entire set of changed paths. */
  pathsComplete: boolean;
  reasons: string[];
}

function createSnapshot(): WorkspaceChangeSnapshot {
  return Object.assign(new Map<string, ChangeSnapshot>(), {
    complete: true,
    pathsComplete: true,
    reasons: [] as string[],
  });
}

function incomplete(snapshot: WorkspaceChangeSnapshot, reason: string, paths = false): void {
  snapshot.complete = false;
  if (paths) snapshot.pathsComplete = false;
  if (!snapshot.reasons.includes(reason)) snapshot.reasons.push(reason);
}

function throwIfCanceled(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error && signal.reason.name === "AbortError") throw signal.reason;
  throw Object.assign(
    new Error("Workspace change collection was canceled.", { cause: signal.reason }),
    {
      name: "AbortError",
    },
  );
}

/** A canceled or timed-out filesystem request must not delay the caller. */
function abortable<T>(
  operation: Promise<T>,
  signal: AbortSignal,
  lateValue?: (value: T) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    operation.then(
      (value) => {
        if (settled) {
          lateValue?.(value);
          return;
        }
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

interface GitOutput {
  text: string;
  complete: boolean;
  cleanupUnconfirmed: boolean;
}

async function git(
  workspacePath: string,
  args: string[],
  deadline: AbortSignal,
  userSignal?: AbortSignal,
): Promise<GitOutput> {
  throwIfCanceled(userSignal);
  if (deadline.aborted) return { text: "", complete: false, cleanupUnconfirmed: false };
  return await new Promise<GitOutput>((resolveGit) => {
    const child = spawn(
      "git.exe",
      [
        "--no-optional-locks",
        "-c",
        "core.hooksPath=NUL",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "diff.external=",
        ...args,
      ],
      {
        cwd: workspacePath,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const chunks: Buffer[] = [];
    let bytes = 0;
    let complete = false;
    let cleanupUnconfirmed = false;
    let stopping = false;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      deadline.removeEventListener("abort", stop);
      resolveGit({
        text: Buffer.concat(chunks, bytes).toString("utf8"),
        complete,
        cleanupUnconfirmed,
      });
    };
    const stop = () => {
      if (stopping) return;
      stopping = true;
      child.stdout.pause();
      const afterCleanup = () => {
        // An inherited pipe must not keep a canceled snapshot pending.
        child.stdout.destroy();
        child.unref();
        finish();
      };
      if (child.exitCode !== null || child.signalCode !== null) {
        afterCleanup();
        return;
      }
      if (child.pid && process.platform === "win32") {
        const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
        execFile(
          taskkill,
          ["/PID", String(child.pid), "/T", "/F"],
          { windowsHide: true, timeout: PROCESS_CLEANUP_TIMEOUT_MS },
          (error) => {
            if (error) {
              cleanupUnconfirmed = true;
              console.error(
                "Workspace change tracking could not confirm Git process-tree cleanup:",
                error.message,
              );
              if (child.exitCode === null && child.signalCode === null) child.kill();
            }
            afterCleanup();
          },
        );
      } else {
        child.kill();
        afterCleanup();
      }
    };
    child.stdout.on("data", (chunk: Buffer) => {
      const available = MAX_GIT_OUTPUT_BYTES - bytes;
      if (available > 0) {
        const part = chunk.subarray(0, available);
        chunks.push(part);
        bytes += part.length;
      }
      if (chunk.length > available) stop();
    });
    child.once("error", () => {
      if (!stopping) finish();
    });
    child.once("close", (code) => {
      complete = code === 0 && !stopping;
      if (!stopping) finish();
    });
    deadline.addEventListener("abort", stop, { once: true });
    if (deadline.aborted) stop();
  }).then((result) => {
    throwIfCanceled(userSignal);
    return result;
  });
}

function terminatedRecords(text: string): string[] {
  const records = text.split("\0");
  // The last record may be a truncated path on a timeout or maxBuffer failure.
  records.pop();
  return records;
}

function collectStatus(snapshot: WorkspaceChangeSnapshot, text: string, prefix: string): void {
  const records = terminatedRecords(text);
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (!record || record.length < 4 || record[2] !== " ") continue;
    const status = record.slice(0, 2);
    const rootPath = record.slice(3);
    // With -z, the first rename/copy path is the destination; the second is the source.
    if (/[RC]/.test(status)) {
      if (i + 1 >= records.length) break;
      i += 1;
    }
    const matchesPrefix =
      process.platform === "win32"
        ? rootPath.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase()
        : rootPath.startsWith(prefix);
    if (!matchesPrefix) {
      incomplete(snapshot, "git-status-outside-workspace", true);
      continue;
    }
    const path = rootPath.slice(prefix.length);
    if (!path) continue;
    snapshot.set(path, { status, additions: 0, deletions: 0 });
  }
}

function collectNumstat(snapshot: WorkspaceChangeSnapshot, text: string): void {
  const records = terminatedRecords(text);
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (!record) continue;
    const firstTab = record.indexOf("\t");
    const secondTab = record.indexOf("\t", firstTab + 1);
    if (firstTab < 0 || secondTab < 0) continue;
    const addedRaw = record.slice(0, firstTab);
    const deletedRaw = record.slice(firstTab + 1, secondTab);
    let path = record.slice(secondTab + 1);
    if (!path) {
      // A renamed numstat entry contains empty path, source, destination as three records.
      if (i + 2 >= records.length) break;
      path = records[i + 2] ?? "";
      i += 2;
    }
    if (!path) continue;
    const current = snapshot.get(path) ?? { status: " M", additions: 0, deletions: 0 };
    if (!/^\d+$/.test(addedRaw) || !/^\d+$/.test(deletedRaw)) {
      current.countsIncomplete = true;
      incomplete(snapshot, "binary-or-unknown-line-count");
    } else {
      current.additions += Number(addedRaw);
      current.deletions += Number(deletedRaw);
    }
    snapshot.set(path, current);
  }
}

interface ReadBudget {
  files: number;
  remainingBytes: number;
}

async function countFileLines(
  workspacePath: string,
  canonicalRoot: string,
  path: string,
  budget: ReadBudget,
  signal: AbortSignal,
): Promise<number | null> {
  if (budget.files >= MAX_UNTRACKED_FILES || budget.remainingBytes <= 0) return null;
  budget.files += 1;
  const target = join(workspacePath, path);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const entry = await abortable(lstat(target), signal);
    if (!entry.isFile() || entry.isSymbolicLink() || entry.size > MAX_UNTRACKED_FILE_BYTES)
      return null;
    if (entry.size > budget.remainingBytes) return null;
    const canonical = await abortable(realpath(target), signal);
    const local = relative(canonicalRoot, canonical);
    if (
      !local ||
      isAbsolute(local) ||
      local === ".." ||
      local.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)
    )
      return null;
    handle = await abortable(
      open(target, "r"),
      signal,
      (late) => void late.close().catch(() => {}),
    );
    const opened = await abortable(handle.stat(), signal);
    if (
      !opened.isFile() ||
      opened.dev !== entry.dev ||
      opened.ino !== entry.ino ||
      opened.size !== entry.size
    )
      return null;
    let total = 0;
    let newlines = 0;
    let lastByte = -1;
    while (total < opened.size) {
      const bytes = Buffer.allocUnsafe(Math.min(64 * 1024, opened.size - total));
      const read = await abortable(handle.read(bytes, 0, bytes.length, total), signal);
      if (read.bytesRead === 0) return null;
      total += read.bytesRead;
      budget.remainingBytes -= read.bytesRead;
      for (let i = 0; i < read.bytesRead; i += 1) {
        const byte = bytes[i];
        if (byte === 0) return null;
        if (byte === 10) newlines += 1;
        if (byte !== undefined) lastByte = byte;
      }
    }
    const finished = await abortable(handle.stat(), signal);
    if (finished.size !== opened.size || finished.mtimeMs !== opened.mtimeMs) return null;
    return total === 0 ? 0 : newlines + (lastByte === 10 ? 0 : 1);
  } catch {
    return null;
  } finally {
    if (handle) {
      const closing = handle.close().catch(() => {});
      if (!signal.aborted) await closing;
    }
  }
}

export async function snapshotWorkspaceChanges(
  workspacePath: string | null,
  signal?: AbortSignal,
): Promise<WorkspaceChangeSnapshot> {
  throwIfCanceled(signal);
  const snapshot = createSnapshot();
  if (!workspacePath) return snapshot;

  const timeout = AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const prefixResult = await git(workspacePath, ["rev-parse", "--show-prefix"], deadline, signal);
  if (prefixResult.cleanupUnconfirmed) incomplete(snapshot, "git-process-cleanup-unconfirmed");
  if (!prefixResult.complete || !prefixResult.text.endsWith("\n")) {
    incomplete(snapshot, "git-status-unavailable", true);
    return snapshot;
  }
  const prefix = prefixResult.text.slice(0, -1).replace(/\r$/, "");
  if (prefix && !prefix.endsWith("/")) {
    incomplete(snapshot, "git-status-unavailable", true);
    return snapshot;
  }
  const status = await git(
    workspacePath,
    ["status", "--porcelain=v1", "-z", "-uall", "--", "."],
    deadline,
    signal,
  );
  collectStatus(snapshot, status.text, prefix);
  if (status.cleanupUnconfirmed) incomplete(snapshot, "git-process-cleanup-unconfirmed");
  if (!status.complete) {
    incomplete(snapshot, "git-status-unavailable", true);
    for (const change of snapshot.values()) change.countsIncomplete = true;
  }
  if (!status.complete || snapshot.size === 0) return snapshot;

  const diffResults = await Promise.allSettled([
    git(
      workspacePath,
      ["diff", "--relative", "--no-ext-diff", "--no-textconv", "--numstat", "-z", "--", "."],
      deadline,
      signal,
    ),
    git(
      workspacePath,
      [
        "diff",
        "--cached",
        "--relative",
        "--no-ext-diff",
        "--no-textconv",
        "--numstat",
        "-z",
        "--",
        ".",
      ],
      deadline,
      signal,
    ),
  ]);
  throwIfCanceled(signal);
  const diffTexts = diffResults.map((result) => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
  for (const diff of diffTexts) collectNumstat(snapshot, diff.text);
  if (diffTexts.some((diff) => diff.cleanupUnconfirmed))
    incomplete(snapshot, "git-process-cleanup-unconfirmed");
  if (diffTexts.some((diff) => !diff.complete)) {
    incomplete(snapshot, "git-numstat-unavailable");
    for (const change of snapshot.values())
      if (change.status !== "??") change.countsIncomplete = true;
  }

  let canonicalRoot: string | null = null;
  try {
    canonicalRoot = await abortable(realpath(workspacePath), deadline);
  } catch {
    throwIfCanceled(signal);
  }
  const budget = { files: 0, remainingBytes: MAX_UNTRACKED_TOTAL_BYTES };
  let fingerprints = 0;
  for (const [path, change] of snapshot) {
    throwIfCanceled(signal);
    if (!change.status.includes("D")) {
      if (fingerprints < MAX_FINGERPRINT_FILES && !deadline.aborted) {
        fingerprints += 1;
        try {
          const entry = await abortable(lstat(join(workspacePath, path)), deadline);
          change.fingerprint = `${entry.dev}:${entry.ino}:${entry.size}:${entry.mtimeMs}:${entry.ctimeMs}`;
        } catch {
          throwIfCanceled(signal);
          incomplete(snapshot, "change-fingerprint-unavailable");
        }
      } else {
        incomplete(snapshot, "change-fingerprint-unavailable");
      }
    }
    if (change.status !== "??") continue;
    const count =
      canonicalRoot && !deadline.aborted
        ? await countFileLines(workspacePath, canonicalRoot, path, budget, deadline)
        : null;
    throwIfCanceled(signal);
    if (count === null) {
      change.countsIncomplete = true;
      incomplete(snapshot, "untracked-line-count-unavailable");
    } else {
      change.additions = count;
    }
  }
  return snapshot;
}

export function changedFiles(
  before: Map<string, ChangeSnapshot>,
  after: Map<string, ChangeSnapshot>,
): FileChange[] {
  const changes: FileChange[] = [];
  const beforePathsComplete = (before as Partial<WorkspaceChangeSnapshot>).pathsComplete !== false;
  for (const [path, next] of after) {
    const previous = before.get(path);
    if (!previous && !beforePathsComplete) continue;
    if (
      previous &&
      previous.status === next.status &&
      previous.additions === next.additions &&
      previous.deletions === next.deletions &&
      (!previous.fingerprint || !next.fingerprint || previous.fingerprint === next.fingerprint)
    )
      continue;
    const changeType = next.status.includes("D")
      ? "deleted"
      : !previous && (next.status === "??" || next.status.includes("A"))
        ? "created"
        : "modified";
    changes.push({
      path,
      changeType,
      additions: Math.max(0, next.additions - (previous?.additions ?? 0)),
      deletions: Math.max(0, next.deletions - (previous?.deletions ?? 0)),
      ...(next.countsIncomplete || previous?.countsIncomplete ? { countsIncomplete: true } : {}),
    });
  }
  // A tracked path disappearing from `git status` may simply have become clean.
  return changes;
}
