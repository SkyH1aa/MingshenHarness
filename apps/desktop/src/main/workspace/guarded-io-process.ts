import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { Worker } from "node:worker_threads";

// Windows process creation can block. Only transport lives in this Worker; the
// guarded filesystem protocol and authorization remain in GuardedIoWorker.
const processBridgeSource = `
const { spawn } = require("node:child_process");
const { parentPort, workerData } = require("node:worker_threads");
let closed = false;
let childClosed = false;
let stopping = false;
const endedPipes = new Set();
const send = message => { if (!closed) parentPort.postMessage(message); };
const maybeClose = () => {
  if (childClosed && endedPipes.size === 2) {
    send({ kind: "closed" });
    closed = true;
    parentPort.close();
  }
};
const child = spawn(workerData.file, workerData.args, {
  windowsHide: true, stdio: ["pipe", "pipe", "pipe"]
});
child.once("spawn", () => send({ kind: "spawn", pid: child.pid }));
child.once("error", error => send({
  kind: "error", message: error.message, spawnFailed: !child.pid
}));
child.once("exit", (code, signal) => send({ kind: "exit", code, signal }));
child.once("close", () => { childClosed = true; maybeClose(); });
child.stdin.on("error", error => send({ kind: "stdin-error", message: error.message }));
for (const name of ["stdout", "stderr"]) {
  const pipe = child[name];
  const end = () => {
    if (endedPipes.has(name)) return;
    endedPipes.add(name);
    send({ kind: name + "-end" });
    maybeClose();
  };
  pipe.on("data", chunk => {
    if (stopping) return;
    pipe.pause();
    const bytes = Uint8Array.from(chunk);
    parentPort.postMessage({ kind: name, bytes }, [bytes.buffer]);
  });
  pipe.on("end", end);
  pipe.on("close", end);
  pipe.on("error", error => send({ kind: "error", message: error.message }));
}
parentPort.on("message", message => {
  if (message.kind === "write") {
    if (stopping) {
      send({ kind: "written", id: message.id, message: "Guarded process input is closed." });
      return;
    }
    child.stdin.write(message.bytes, error => send({
      kind: "written", id: message.id, message: error?.message
    }));
  } else if (message.kind === "end") {
    child.stdin.end();
  } else if (message.kind === "kill") {
    stopping = true;
    child.stdin.destroy();
    // ChildProcess retains the native process handle. Never signal a bare PID: a
    // queued exit message or failed transport may otherwise target a reused PID.
    child.kill();
    // Cancelled consumers need not drain data, but inherited open pipes still
    // have to close before the transport may report completed shutdown.
    child.stdout.resume();
    child.stderr.resume();
  } else if (message.kind === "resume" && !stopping) {
    child[message.pipe].resume();
  }
});
`;

type BridgeMessage =
  | { kind: "spawn"; pid: number }
  | { kind: "error"; message: string; spawnFailed?: boolean }
  | { kind: "stdin-error"; message: string }
  | { kind: "closed" }
  | { kind: "exit"; code: number | null; signal: NodeJS.Signals | null }
  | { kind: "stdout" | "stderr"; bytes: Uint8Array }
  | { kind: "stdout-end" | "stderr-end" }
  | { kind: "written"; id: number; message?: string };

export class GuardedIoProcess extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin: Writable;
  readonly closePromise: Promise<void>;
  private readonly worker: Worker;
  private readonly writes = new Map<number, (error?: Error | null) => void>();
  private writeId = 0;
  private processId: number | undefined;
  private transportClosed = false;
  private closureConfirmed = false;
  private childFinished = false;
  private stopping = false;
  private failureSent = false;
  private transportFailure: Error | null = null;
  private resolveClose!: () => void;
  private rejectClose!: (error: Error) => void;

  get pid(): number | undefined {
    return this.processId;
  }

  constructor(file: string, args: string[]) {
    super();
    this.closePromise = new Promise((resolve, reject) => {
      this.resolveClose = resolve;
      this.rejectClose = reject;
    });
    // A consumer may still be awaiting its first protocol response when an
    // abnormal transport exit rejects closure. stop() observes the same result.
    void this.closePromise.catch(() => undefined);
    this.worker = new Worker(processBridgeSource, {
      eval: true,
      workerData: { file, args },
    });
    this.stdin = new Writable({
      write: (bytes: Buffer, _encoding, done) => {
        if (this.childFinished || this.transportClosed || this.stopping) {
          done(new Error("Guarded process input is closed."));
          return;
        }
        const id = ++this.writeId;
        this.writes.set(id, done);
        this.post({ kind: "write", id, bytes });
      },
      final: (done) => {
        if (!this.childFinished && !this.transportClosed) this.post({ kind: "end" });
        done();
      },
    });
    this.worker.on("message", (message: BridgeMessage) => this.accept(message));
    this.worker.once("error", (failure) => {
      const error = failure instanceof Error ? failure : new Error(String(failure));
      this.transportFailure = error;
      this.finishStreams(error);
      this.fail(error);
    });
    this.worker.once("exit", (code) => {
      this.transportClosed = true;
      this.processId = undefined;
      if (!this.closureConfirmed) {
        const error =
          this.transportFailure ??
          new Error(`Guarded process transport exited before child closure (${code}).`);
        this.finishStreams(error);
        this.rejectClose(error);
        // Never invent a child exit after losing its native process handle.
        this.fail(error);
      } else {
        this.finishStreams();
        this.resolveClose();
      }
      this.emit("close");
    });
  }

  unref(): void {
    this.worker.unref();
  }

  kill(): boolean {
    if (this.transportClosed) return false;
    this.stopping = true;
    this.finishInput(new Error("Guarded process input is closed."));
    return this.post({ kind: "kill" });
  }

  async stop(timeoutMs: number): Promise<void> {
    this.kill();
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.closePromise,
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => {
            const error = new Error(
              "Guarded process and transport closure could not be confirmed.",
            );
            this.finishStreams(error);
            reject(error);
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private post(message: object): boolean {
    if (this.transportClosed) return false;
    try {
      this.worker.postMessage(message);
      return true;
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      this.transportFailure = failure;
      this.finishStreams(failure);
      this.fail(failure);
      return false;
    }
  }

  private accept(message: BridgeMessage): void {
    switch (message.kind) {
      case "spawn":
        this.processId = message.pid;
        this.emit("spawn");
        break;
      case "error": {
        if (message.spawnFailed) this.childFinished = true;
        const error = new Error(message.message);
        this.transportFailure = error;
        this.finishStreams(error);
        this.fail(error);
        break;
      }
      case "closed":
        this.closureConfirmed = true;
        break;
      case "stdin-error": {
        const error = new Error(message.message);
        this.finishInput(error);
        this.fail(error);
        break;
      }
      case "written": {
        const done = this.writes.get(message.id);
        this.writes.delete(message.id);
        done?.(message.message ? new Error(message.message) : undefined);
        break;
      }
      case "stdout":
      case "stderr": {
        if (this.stopping || this.transportFailure) break;
        const output = this[message.kind];
        const resume = () => this.post({ kind: "resume", pipe: message.kind });
        if (
          output.write(
            Buffer.from(message.bytes.buffer, message.bytes.byteOffset, message.bytes.byteLength),
          )
        ) {
          resume();
        } else {
          output.once("drain", resume);
        }
        break;
      }
      case "stdout-end":
        this.stdout.end();
        break;
      case "stderr-end":
        this.stderr.end();
        break;
      case "exit":
        this.childFinished = true;
        this.processId = undefined;
        this.finishInput(new Error("Guarded process input is closed."));
        this.emit("exit", message.code, message.signal);
        break;
    }
  }

  private finishInput(error: Error): void {
    const callbacks = [...this.writes.values()];
    this.writes.clear();
    if (!this.stdin.destroyed) this.stdin.destroy();
    for (const done of callbacks) done(error);
  }

  private finishStreams(error = new Error("Guarded process input is closed.")): void {
    this.finishInput(error);
    for (const output of [this.stdout, this.stderr]) {
      output.removeAllListeners("drain");
      if (!output.writableEnded) output.end();
    }
  }

  private fail(error: Error): void {
    if (this.failureSent) return;
    this.failureSent = true;
    this.emit("error", error);
  }
}
