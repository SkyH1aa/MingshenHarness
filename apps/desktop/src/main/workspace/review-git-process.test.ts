import { execFile } from "node:child_process";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { execFileInReviewWorker } from "./review-git-process";

const roots: string[] = [];
const options = () => ({
  cwd: process.cwd(),
  env: { ...process.env },
  timeout: 5_000,
  maxBuffer: 1024,
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe("review Git process transport", () => {
  it("preserves arguments, cwd, environment, UTF-8 output and stderr", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-review-git-worker-"));
    roots.push(root);
    const args = [
      "-e",
      'process.stdout.write(JSON.stringify({args:process.argv.slice(1),cwd:process.cwd(),env:process.env.MSH_REVIEW_TRANSPORT_TEST}));process.stderr.write("水青");',
      "literal arg",
      "--flag-without-shell",
    ];
    const result = await execFileInReviewWorker(process.execPath, args, {
      ...options(),
      cwd: root,
      env: { ...process.env, MSH_REVIEW_TRANSPORT_TEST: "literal env" },
      encoding: "utf8",
    });
    expect(JSON.parse(result.stdout)).toEqual({
      args: ["literal arg", "--flag-without-shell"],
      cwd: root,
      env: "literal env",
    });
    expect(result.stderr).toBe("水青");
  });

  it("preserves exact blob bytes", async () => {
    const result = await execFileInReviewWorker(
      process.execPath,
      ["-e", "process.stdout.write(Buffer.from([0,255,194,128,13,10]));"],
      { ...options(), encoding: "buffer" },
    );
    expect(result.stdout).toEqual(Buffer.from([0, 255, 194, 128, 13, 10]));
    expect(result.stderr).toEqual(Buffer.alloc(0));
  });

  it("preserves execFile nonzero errors and captured output", async () => {
    const args = [
      "-e",
      'process.stdout.write("partial");process.stderr.write("failed");process.exit(7);',
    ];
    const direct = await promisify(execFile)(process.execPath, args, {
      ...options(),
      windowsHide: true,
      encoding: "utf8",
    }).then(
      () => {
        throw new Error("The failing fixture unexpectedly succeeded.");
      },
      (error: NodeJS.ErrnoException) => error,
    );
    await expect(
      execFileInReviewWorker(process.execPath, args, { ...options(), encoding: "utf8" }),
    ).rejects.toMatchObject({
      name: direct.name,
      message: direct.message,
      code: direct.code,
      stdout: "partial",
      stderr: "failed",
    });
  });

  it("enforces the original output byte budget and timeout", async () => {
    await expect(
      execFileInReviewWorker(
        process.execPath,
        ["-e", "process.stdout.write(Buffer.alloc(512 * 1024));"],
        { ...options(), encoding: "buffer" },
      ),
    ).rejects.toMatchObject({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" });
    await expect(
      execFileInReviewWorker(process.execPath, ["-e", "setInterval(() => {}, 1000);"], {
        ...options(),
        timeout: 40,
        encoding: "utf8",
      }),
    ).rejects.toMatchObject({ killed: true });
  });

  it("confirms owned process closure before settling cancellation", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-review-git-abort-"));
    roots.push(root);
    const marker = join(root, "ready");
    const controller = new AbortController();
    const pending = execFileInReviewWorker(
      process.execPath,
      [
        "-e",
        'require("node:fs").writeFileSync(process.argv[1], "ready");setInterval(() => {}, 1000);',
        marker,
      ],
      { ...options(), encoding: "utf8", signal: controller.signal },
    );
    const failure = pending.catch((error: Error) => error);
    const deadline = Date.now() + 4_000;
    while (true) {
      if (
        await access(marker).then(
          () => true,
          () => false,
        )
      )
        break;
      if (Date.now() > deadline) throw new Error("Review Git test process did not become ready.");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    controller.abort(new Error("cancel review"));
    expect(await failure).toMatchObject({ name: "AbortError", code: "ABORT_ERR" });
  });

  it("does not start a child for a signal already cancelled", async () => {
    const controller = new AbortController();
    const reason = new Error("already cancelled");
    controller.abort(reason);
    expect(() =>
      execFileInReviewWorker(process.execPath, ["-e", "throw new Error('must not start');"], {
        ...options(),
        encoding: "utf8",
        signal: controller.signal,
      }),
    ).toThrow(reason);
  });
});
