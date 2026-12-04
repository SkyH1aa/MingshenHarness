import { Worker } from "node:worker_threads";

const reviewGitWorker = `
const { execFile } = require("node:child_process");
const { parentPort, workerData } = require("node:worker_threads");
const cancelled = new Int32Array(workerData.cancelled);
const controller = new AbortController();
let closed = false;
let result;
const finish = () => {
  if (!closed || !result) return;
  const transfers = [];
  for (const key of ["stdout", "stderr"]) {
    if (Buffer.isBuffer(result[key])) {
      const bytes = Uint8Array.from(result[key]);
      result[key] = bytes;
      transfers.push(bytes.buffer);
    }
  }
  parentPort.postMessage(result, transfers);
  parentPort.close();
};
const record = (error, stdout, stderr) => {
  result = { stdout, stderr, error: error ? {
    name: error.name, message: error.message, code: error.code,
    signal: error.signal, killed: error.killed, cmd: error.cmd,
    errno: error.errno, syscall: error.syscall, path: error.path,
    spawnargs: error.spawnargs
  } : null };
  finish();
};
if (Atomics.load(cancelled, 0)) {
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  error.code = "ABORT_ERR";
  closed = true;
  record(error, workerData.options.encoding === "buffer" ? Buffer.alloc(0) : "",
    workerData.options.encoding === "buffer" ? Buffer.alloc(0) : "");
} else {
  const child = execFile(workerData.file, workerData.args, {
    ...workerData.options, windowsHide: true, signal: controller.signal
  }, record);
  // execFile may invoke its callback before close on abort/spawn failure. The
  // owning Worker must observe actual process and pipe closure before replying.
  child.once("close", () => { closed = true; finish(); });
  parentPort.on("message", message => {
    if (message === "abort") controller.abort();
  });
  if (Atomics.load(cancelled, 0)) controller.abort();
}
`;

interface ReviewExecOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeout: number;
  maxBuffer: number;
  signal?: AbortSignal;
}

interface WorkerResult {
  stdout: string | Uint8Array;
  stderr: string | Uint8Array;
  error: (Record<string, unknown> & { name: string; message: string }) | null;
}

export function execFileInReviewWorker(
  file: string,
  args: string[],
  options: ReviewExecOptions & { encoding: "buffer" },
): Promise<{ stdout: Buffer; stderr: Buffer }>;
export function execFileInReviewWorker(
  file: string,
  args: string[],
  options: ReviewExecOptions & { encoding: "utf8" },
): Promise<{ stdout: string; stderr: string }>;
export function execFileInReviewWorker(
  file: string,
  args: string[],
  options: ReviewExecOptions & { encoding: "buffer" | "utf8" },
): Promise<{ stdout: Buffer | string; stderr: Buffer | string }> {
  const { signal, ...processOptions } = options;
  signal?.throwIfAborted();
  const cancelled = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(reviewGitWorker, {
    eval: true,
    workerData: { file, args, options: processOptions, cancelled: cancelled.buffer },
  });
  return new Promise((resolve, reject) => {
    let result: WorkerResult | undefined;
    let failure: Error | undefined;
    const abort = () => {
      Atomics.store(cancelled, 0, 1);
      worker.postMessage("abort");
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    worker.once("message", (value: WorkerResult) => {
      result = value;
    });
    worker.once("error", (error) => {
      failure = error instanceof Error ? error : new Error(String(error));
    });
    worker.once("exit", (code) => {
      signal?.removeEventListener("abort", abort);
      if (failure || !result || code !== 0) {
        reject(
          failure ?? new Error(`Review Git transport exited without process closure (${code}).`),
        );
        return;
      }
      const output = (value: string | Uint8Array) =>
        typeof value === "string"
          ? value
          : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      const stdout = output(result.stdout);
      const stderr = output(result.stderr);
      if (result.error) {
        const error = Object.assign(new Error(result.error.message), result.error, {
          stdout,
          stderr,
        });
        if (error.name === "AbortError" && signal?.aborted)
          Object.assign(error, { cause: signal.reason });
        reject(error);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}
