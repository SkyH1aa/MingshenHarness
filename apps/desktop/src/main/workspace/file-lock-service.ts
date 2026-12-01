import { realpath } from "node:fs/promises";
import * as path from "node:path";
import { dirname, join, resolve } from "node:path";
import { canonicalWorkspacePath } from "./workspace-path-overlap";

export interface EditOwner {
  sessionId: string;
  runId: string;
  label: string;
  toolCallId?: string;
}
export interface EditConflict {
  path: string;
  owner: EditOwner;
  contender: EditOwner;
}

export class CoordinationLeaseError extends Error {
  readonly code: "COORDINATION_REFRESH_REQUIRED" | "COORDINATION_WRITER_BUSY";

  constructor(
    readonly conflict: EditConflict,
    readonly released: boolean,
  ) {
    const code = released ? "COORDINATION_REFRESH_REQUIRED" : "COORDINATION_WRITER_BUSY";
    super(
      released
        ? `${code}: The previous writer released its lease. The pending operation was not executed; inspect the current files and prepare the operation again.`
        : `${code}: Another cooperating Agent still holds the write lease. The pending operation was not executed; continue independent work or retry after the writer finishes.`,
    );
    this.name = "CoordinationLeaseError";
    this.code = code;
  }
}

interface Lease {
  path: string;
  directory: boolean;
  owner: EditOwner;
}

const MAX_COORDINATION_WAIT_MS = 60_000;

async function canonical(path: string): Promise<string> {
  let cursor = resolve(path);
  const tail: string[] = [];
  for (;;) {
    try {
      return join(await realpath(cursor), ...tail).toLowerCase();
    } catch (error) {
      if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      const parent = dirname(cursor);
      if (parent === cursor) return resolve(path).toLowerCase();
      tail.unshift(cursor.slice(parent.length).replace(/^[\\/]/, ""));
      cursor = parent;
    }
  }
}

export function isSameOrDescendant(
  root: string,
  candidate: string,
  pathApi: Pick<typeof path, "relative" | "isAbsolute" | "sep"> = path,
): boolean {
  const relativePath = pathApi.relative(root, candidate);
  return (
    relativePath === "" ||
    (relativePath !== ".." &&
      !relativePath.startsWith(`..${pathApi.sep}`) &&
      !pathApi.isAbsolute(relativePath))
  );
}

function overlaps(a: Lease, b: Lease): boolean {
  return (
    a.path === b.path ||
    (a.directory && isSameOrDescendant(a.path, b.path)) ||
    (b.directory && isSameOrDescendant(b.path, a.path))
  );
}

export class FileLockService {
  private leases: Lease[] = [];
  private gate: Promise<void> = Promise.resolve();
  private leaseRevision = 0;
  private readonly conflictLeases = new WeakMap<EditConflict, Lease>();
  private readonly leaseChangeListeners = new Set<() => void>();

  revision(): number {
    return this.leaseRevision;
  }

  private changed(): void {
    this.leaseRevision++;
    for (const listener of this.leaseChangeListeners) listener();
  }

  /** Waits only for the exact lease reported to the active conflict callback. */
  async waitForRelease(
    conflict: EditConflict,
    signal: AbortSignal,
    timeoutMs = 1_000,
  ): Promise<boolean> {
    signal.throwIfAborted();
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0)
      throw new RangeError("Lease wait timeout must be a finite non-negative number.");
    const lease = this.conflictLeases.get(conflict);
    if (!lease) throw new Error("Lease conflict is no longer active.");
    if (!this.leases.includes(lease)) return true;

    return await new Promise<boolean>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        this.leaseChangeListeners.delete(onChange);
        signal.removeEventListener("abort", onAbort);
        if (timer !== undefined) clearTimeout(timer);
      };
      const finish = (released: boolean) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(released);
      };
      const onChange = () => {
        if (!this.leases.includes(lease)) finish(true);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(signal.reason);
      };

      this.leaseChangeListeners.add(onChange);
      signal.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => finish(false), Math.min(timeoutMs, MAX_COORDINATION_WAIT_MS));
      // Recheck after subscribing so a concurrent release or cancellation cannot be missed.
      if (signal.aborted) onAbort();
      else onChange();
    });
  }

  async acquire(
    paths: string[],
    directory: boolean,
    owner: EditOwner,
    signal: AbortSignal,
    choose: (conflict: EditConflict) => Promise<boolean>,
  ): Promise<() => void> {
    const targets = [...new Set(await Promise.all(paths.map(canonical)))].sort();
    for (;;) {
      signal.throwIfAborted();
      let release: () => void = () => {};
      const previous = this.gate;
      this.gate = new Promise<void>((done) => {
        release = done;
      });
      await previous;
      let conflict: Lease | undefined;
      let conflictPath = "";
      try {
        for (const path of targets) {
          conflict = this.leases.find(
            (lease) =>
              lease.owner.runId !== owner.runId && overlaps(lease, { path, directory, owner }),
          );
          if (conflict) {
            conflictPath = path;
            break;
          }
        }
        if (!conflict) {
          signal.throwIfAborted();
          const acquired: Lease[] = [];
          // Each acquisition owns its lifetime, including overlapping processes in one run.
          for (const path of targets) {
            const lease = { path, directory, owner };
            this.leases.push(lease);
            acquired.push(lease);
          }
          if (acquired.length) this.changed();
          return () => {
            const before = this.leases.length;
            this.leases = this.leases.filter((lease) => !acquired.includes(lease));
            if (this.leases.length !== before) this.changed();
          };
        }
      } finally {
        release();
      }
      // The decision callback must wait for the previous writer to stop before releasing its lease.
      const detail = { path: conflictPath, owner: conflict.owner, contender: owner };
      this.conflictLeases.set(detail, conflict);
      let chosen: boolean;
      try {
        chosen = await choose(detail);
      } finally {
        this.conflictLeases.delete(detail);
      }
      if (!chosen)
        throw new Error(
          `File edit conflict: ${conflictPath}. Writer retained: ${conflict.owner.label}. No change executed.`,
        );
      signal.throwIfAborted();
      if (this.leases.includes(conflict))
        throw new Error("Previous writer is still active; edit remains blocked.");
    }
  }

  releaseRun(runId: string): void {
    const before = this.leases.length;
    this.leases = this.leases.filter((lease) => lease.owner.runId !== runId);
    if (this.leases.length !== before) this.changed();
  }

  hasRun(runId: string): boolean {
    return this.leases.some((lease) => lease.owner.runId === runId);
  }

  hasUnscopedRunLease(runId: string, allowedCallIds: ReadonlySet<string>): boolean {
    return this.leases.some(
      (lease) =>
        lease.owner.runId === runId &&
        (!lease.owner.toolCallId?.trim() || !allowedCallIds.has(lease.owner.toolCallId)),
    );
  }

  releaseRunCalls(runId: string, allowedCallIds: ReadonlySet<string>): void {
    const before = this.leases.length;
    this.leases = this.leases.filter(
      (lease) =>
        lease.owner.runId !== runId ||
        !lease.owner.toolCallId?.trim() ||
        !allowedCallIds.has(lease.owner.toolCallId),
    );
    if (this.leases.length !== before) this.changed();
  }

  hasWorkspaceWriterSync(workspacePath: string): boolean {
    // Lease keys use canonical()'s existing case folding on every platform.
    const root = canonicalWorkspacePath(workspacePath).toLowerCase();
    return this.leases.some(
      (lease) =>
        isSameOrDescendant(root, lease.path) ||
        (lease.directory && isSameOrDescendant(lease.path, root)),
    );
  }

  async hasWorkspaceWriter(
    workspacePath: string,
    allowedRuns: ReadonlySet<string>,
  ): Promise<boolean> {
    const root = await canonical(workspacePath);
    return this.leases.some(
      (lease) =>
        !allowedRuns.has(lease.owner.runId) &&
        (isSameOrDescendant(root, lease.path) ||
          (lease.directory && isSameOrDescendant(lease.path, root))),
    );
  }
}
