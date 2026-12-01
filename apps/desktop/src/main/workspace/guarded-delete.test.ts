import { createHash } from "node:crypto";
import {
  access,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deleteGuardedFile,
  GuardedWritePreconditionError,
  inspectGuardedPaths,
  stopGuardedWorkspaceIo,
  writeGuardedFile,
} from "./guarded-workspace-io";

const roots: string[] = [];
const hash = (content: string) => createHash("sha256").update(content).digest("hex");

afterEach(async () => {
  await stopGuardedWorkspaceIo();
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "mingshen-guarded-delete-"));
  roots.push(root);
  return root;
}

describe.skipIf(process.platform !== "win32")("hash-guarded deletion", () => {
  it("returns a structured conflict before mutation and deletes only the matching file", async () => {
    const root = await fixture();
    const target = join(root, "target.txt");
    await writeFile(target, "external content");

    await expect(deleteGuardedFile(root, "target.txt", hash("stale"))).resolves.toEqual({
      status: "conflict",
      sha256: hash("external content"),
    });
    await expect(readFile(target, "utf8")).resolves.toBe("external content");
    await expect(
      deleteGuardedFile(root, "target.txt", hash("external content").toUpperCase()),
    ).resolves.toEqual({ status: "deleted", sha256: hash("external content") });
    await expect(access(target)).rejects.toMatchObject({ code: "ENOENT" });
  }, 20_000);

  it("pins the file and its ancestor until the matching delete is committed", async () => {
    const root = await fixture();
    const directory = join(root, "folder");
    const target = join(directory, "target.txt");
    await mkdir(directory);
    await writeFile(target, "before");
    await inspectGuardedPaths(root, ["folder/target.txt"]);

    const pending = deleteGuardedFile(root, "folder/target.txt", hash("before"), {
      holdMilliseconds: 2_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    await expect(writeFile(target, "external")).rejects.toThrow();
    await expect(rename(directory, join(root, "moved"))).rejects.toThrow();
    await expect(pending).resolves.toEqual({ status: "deleted", sha256: hash("before") });
    await expect(access(target)).rejects.toMatchObject({ code: "ENOENT" });
  }, 20_000);

  it("does not classify missing targets, invalid input, or cancellation as conflicts", async () => {
    const root = await fixture();
    const target = join(root, "target.txt");
    await writeFile(target, "before");
    await expect(deleteGuardedFile(root, "target.txt", "invalid")).rejects.toThrow("SHA-256");
    await expect(deleteGuardedFile(root, "missing.txt", hash("before"))).rejects.toThrow();
    await inspectGuardedPaths(root, ["target.txt"]);
    const controller = new AbortController();
    const pending = deleteGuardedFile(root, "target.txt", hash("before"), {
      holdMilliseconds: 5_000,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 250);
    await expect(pending).rejects.toThrow("已取消");
    await expect(readFile(target, "utf8")).resolves.toBe("before");
  }, 20_000);

  it("does not report cancellation after delete disposition as a no-effect conflict", async () => {
    const root = await fixture();
    const target = join(root, "target.txt");
    const environmentKey = "MINGSHEN_GUARDED_DELETE_TEST_AFTER_MARK_MS";
    const previous = process.env[environmentKey];
    process.env[environmentKey] = "5000";
    try {
      await writeFile(target, "before");
      await inspectGuardedPaths(root, ["target.txt"]);
      const controller = new AbortController();
      const pending = deleteGuardedFile(root, "target.txt", hash("before"), {
        signal: controller.signal,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      await vi.waitFor(
        async () => {
          await expect(readFile(target)).rejects.toThrow();
        },
        { timeout: 4_000, interval: 25 },
      );
      controller.abort();
      const error = await pending;
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain("已取消");
      expect(error).not.toHaveProperty("status", "conflict");
      await expect(access(target)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (previous === undefined) delete process.env[environmentKey];
      else process.env[environmentKey] = previous;
    }
  }, 20_000);

  it("rejects hard links and linked parent directories without deleting outside data", async () => {
    const root = await fixture();
    const workspace = join(root, "workspace");
    const outside = join(root, "outside");
    await mkdir(workspace);
    await mkdir(outside);
    const outsideFile = join(outside, "sentinel.txt");
    await writeFile(outsideFile, "sentinel");
    await link(outsideFile, join(workspace, "hard.txt"));
    await symlink(outside, join(workspace, "linked"), "junction");
    await expect(deleteGuardedFile(workspace, "hard.txt", hash("sentinel"))).rejects.toThrow(
      "硬链接",
    );
    await expect(
      deleteGuardedFile(workspace, "linked/sentinel.txt", hash("sentinel")),
    ).rejects.toThrow("符号链接或目录链接");
    await expect(readFile(outsideFile, "utf8")).resolves.toBe("sentinel");
  }, 20_000);

  it("distinguishes trusted write precondition refusals from other failures", async () => {
    const root = await fixture();
    const target = join(root, "target.txt");
    await writeFile(target, "external");
    await expect(
      writeGuardedFile(root, "target.txt", Buffer.from("replacement"), hash("stale")),
    ).rejects.toBeInstanceOf(GuardedWritePreconditionError);
    await expect(
      writeGuardedFile(root, "target.txt", Buffer.from("replacement"), "missing", {
        createParents: true,
      }),
    ).rejects.toBeInstanceOf(GuardedWritePreconditionError);
    await expect(readFile(target, "utf8")).resolves.toBe("external");
    expect(await readdir(root)).toEqual(["target.txt"]);

    await expect(
      writeGuardedFile(
        root,
        "EXTERNAL_FILE_CHANGED.txt",
        Buffer.from("replacement"),
        hash("stale"),
      ),
    ).rejects.toBeInstanceOf(GuardedWritePreconditionError);
  }, 20_000);

  it("treats a file removed after a version check as a no-effect write conflict", async () => {
    const root = await fixture();
    const target = join(root, "target.txt");
    await writeFile(target, "before");
    const expected = hash(await readFile(target, "utf8"));
    await rm(target);

    await expect(
      writeGuardedFile(root, "target.txt", Buffer.from("replacement"), expected),
    ).rejects.toBeInstanceOf(GuardedWritePreconditionError);
    await expect(access(target)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(root)).toEqual([]);
  }, 20_000);

  it("does not classify a missing target as no-effect if it created a parent", async () => {
    const root = await fixture();
    const error = await writeGuardedFile(
      root,
      "new/target.txt",
      Buffer.from("replacement"),
      hash("before"),
      { createParents: true },
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(GuardedWritePreconditionError);
    await expect(readdir(join(root, "new"))).resolves.toEqual([]);
  }, 20_000);

  it("keeps a concurrent creation uncertain if this write created its parent directory", async () => {
    const root = await fixture();
    const environmentKey = "MINGSHEN_GUARDED_WRITE_TEST_AFTER_PARENT_MS";
    const previous = process.env[environmentKey];
    process.env[environmentKey] = "3000";
    const controller = new AbortController();
    let pending: Promise<unknown> | undefined;
    try {
      await inspectGuardedPaths(root, ["missing"]);
      pending = writeGuardedFile(root, "new/target.txt", Buffer.from("proposed"), "missing", {
        createParents: true,
        signal: controller.signal,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      await vi.waitFor(() => access(join(root, "new")), { timeout: 2_000, interval: 25 });
      await writeFile(join(root, "new", "target.txt"), "external");
      const error = await pending;
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(GuardedWritePreconditionError);
      await expect(readFile(join(root, "new", "target.txt"), "utf8")).resolves.toBe("external");
    } finally {
      controller.abort();
      if (pending) await pending;
      if (previous === undefined) delete process.env[environmentKey];
      else process.env[environmentKey] = previous;
    }
  }, 20_000);
});
