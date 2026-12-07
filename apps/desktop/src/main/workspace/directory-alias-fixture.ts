import { type ChildProcess, spawn } from "node:child_process";
import { rm, symlink, unlink } from "node:fs/promises";
import { join } from "node:path";

const ALIAS_CREATION_TIMEOUT_MS = 15_000;
const PROCESS_TERMINATION_TIMEOUT_MS = 5_000;
const ALIAS_CLEANUP_TIMEOUT_MS = 5_000;
const TEMPORARY_ROOT_CLEANUP_TIMEOUT_MS = 20_000;
const TIMED_OUT = Symbol("timed-out");

interface SkipContext {
  skip: (note?: string) => void;
}

interface ProcessOutcome {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
}

function waitForProcessOutcome(child: ChildProcess): Promise<ProcessOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: ProcessOutcome) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };
    child.once("error", (error) => finish({ code: null, signal: null, error }));
    child.once("close", (code, signal) => finish({ code, signal }));
    if (child.exitCode !== null || child.signalCode !== null) {
      finish({ code: child.exitCode, signal: child.signalCode });
    }
  });
}

async function settlesWithin<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T | typeof TIMED_OUT> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<typeof TIMED_OUT>((resolve) => {
        timeout = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function taskkillExecutable(): string {
  return join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
}

async function stopOwnedProcessTree(
  child: ChildProcess,
  outcome: Promise<ProcessOutcome>,
): Promise<boolean> {
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    try {
      const killer = spawn(taskkillExecutable(), ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      const killerOutcome = waitForProcessOutcome(killer);
      let killerSettled = await settlesWithin(killerOutcome, PROCESS_TERMINATION_TIMEOUT_MS);
      if (killerSettled === TIMED_OUT) {
        killer.kill();
        killerSettled = await settlesWithin(killerOutcome, 1_000);
      }
      if (killerSettled === TIMED_OUT || killerSettled.error || killerSettled.code !== 0) {
        child.kill();
      }
    } catch {
      child.kill();
    }
  }

  let childSettled = await settlesWithin(outcome, PROCESS_TERMINATION_TIMEOUT_MS);
  if (childSettled === TIMED_OUT) {
    child.kill();
    childSettled = await settlesWithin(outcome, 1_000);
  }
  return childSettled !== TIMED_OUT;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

export async function createDirectoryAliasOrSkip(
  context: SkipContext,
  target: string,
  linkPath: string,
): Promise<boolean> {
  if (process.platform !== "win32") {
    try {
      await symlink(target, linkPath, "dir");
      return true;
    } catch (error) {
      context.skip(
        `Directory alias fixture skipped: symlink failed${errorCode(error) ? ` (${errorCode(error)})` : ""}.`,
      );
      return false;
    }
  }

  let child: ChildProcess;
  try {
    child = spawn(
      process.env.ComSpec ?? "cmd.exe",
      ["/d", "/c", "mklink", "/J", linkPath, target],
      { windowsHide: true, stdio: "ignore" },
    );
  } catch (error) {
    context.skip(
      `Windows junction fixture skipped: mklink failed${errorCode(error) ? ` (${errorCode(error)})` : ""}.`,
    );
    return false;
  }
  const outcomePromise = waitForProcessOutcome(child);
  const outcome = await settlesWithin(outcomePromise, ALIAS_CREATION_TIMEOUT_MS);
  if (outcome !== TIMED_OUT && !outcome.error && outcome.code === 0 && outcome.signal === null) {
    return true;
  }

  const closeConfirmed = await stopOwnedProcessTree(child, outcomePromise);
  await removeDirectoryAliasBounded(linkPath);
  const reason =
    outcome === TIMED_OUT
      ? `timed out after ${ALIAS_CREATION_TIMEOUT_MS} ms`
      : outcome.error
        ? `failed${errorCode(outcome.error) ? ` (${errorCode(outcome.error)})` : ""}`
        : `exited with code ${outcome.code ?? "unknown"}`;
  context.skip(
    `Windows junction fixture skipped: mklink ${reason}; owned process close ${closeConfirmed ? "confirmed" : "not confirmed"}.`,
  );
  return false;
}

async function cleanupWithin(operation: () => Promise<unknown>, timeoutMs: number): Promise<void> {
  try {
    await settlesWithin(Promise.resolve().then(operation), timeoutMs);
  } catch {
    // Fixtures are best-effort cleanup; the explicit alias removal below avoids
    // recursive directory removal walking through a junction.
  }
}

export async function removeDirectoryAliasBounded(linkPath: string): Promise<void> {
  await cleanupWithin(() => unlink(linkPath), ALIAS_CLEANUP_TIMEOUT_MS);
}

export async function removeTemporaryRootBounded(root: string): Promise<void> {
  await cleanupWithin(
    () =>
      rm(root, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      }),
    TEMPORARY_ROOT_CLEANUP_TIMEOUT_MS,
  );
}
