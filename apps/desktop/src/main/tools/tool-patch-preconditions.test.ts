import { mkdirSync, rmSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionView } from "../../shared/domain";
import { PermissionStore } from "../permissions/permission-store";
import type { NativeSandboxService } from "../workspace/native-sandbox-service";
import { ToolOutcomeService } from "./tool-outcome-service";
import { type ToolExecutionContext, type ToolExecutionResult, ToolRegistry } from "./tool-registry";

const roots: string[] = [];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "mingshen-patch-preconditions-"));
  roots.push(root);
  const onEffectStart = vi.fn();
  const beforeEffect = vi.fn(async () => {});
  const beforeFileWrite = vi.fn(async (_path: string, _version: string) => {});
  const context: ToolExecutionContext = {
    session: {
      id: "session",
      workspacePath: root,
      permissionMode: "full_access",
      executionMode: "host",
    } as SessionView,
    runId: "run",
    toolCallId: "call",
    toolName: "apply_patch",
    signal: new AbortController().signal,
    permissions: new PermissionStore(),
    beforeEffect,
    beforeFileWrite,
    onEffectStart,
    requestApproval: async () => {
      throw new Error("Unexpected approval.");
    },
  };
  return {
    root,
    context,
    onEffectStart,
    beforeEffect,
    beforeFileWrite,
    registry: new ToolRegistry(),
  };
}

function updatePatch(path: string, from: string, to: string): string[] {
  return [`*** Update File: ${path}`, "@@", `-${from}`, `+${to}`];
}

async function normalized(result: ToolExecutionResult, toolName: string, effectStarted: boolean) {
  return await new ToolOutcomeService().normalize(result, {
    source: "builtin",
    toolName,
    mayHaveSideEffect: true,
    ...(!effectStarted && result.isError ? { effect: "none" as const } : {}),
  });
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("text mutation preconditions", () => {
  it.each([
    { text: "same\nsame\n", old: "same", error: "出现多次" },
    { text: "current\n", old: "missing", error: "不存在" },
  ])("rejects a replace without starting a write when $error", async ({ text, old, error }) => {
    const f = await fixture();
    const path = join(f.root, "sample.txt");
    await writeFile(path, text);
    const result = await f.registry.execute(
      "replace_in_file",
      { path: "sample.txt", old_text: old, new_text: "new" },
      f.context,
    );

    expect(result).toMatchObject({ isError: true, output: expect.stringContaining(error) });
    expect(result.fileMutationSettled).toBe("precondition_rejected");
    expect(f.beforeFileWrite).not.toHaveBeenCalled();
    expect(f.onEffectStart).not.toHaveBeenCalled();
    await expect(readFile(path, "utf8")).resolves.toBe(text);
    expect(await normalized(result, "replace_in_file", false)).toMatchObject({
      isError: true,
      status: "failed",
      effect: "none",
    });
  });

  it.each([
    { text: "same\nsame\n", old: "same", error: "出现多次" },
    { text: "current\n", old: "missing", error: "找不到" },
  ])("rejects a patch without starting a write when $error", async ({ text, old, error }) => {
    const f = await fixture();
    const path = join(f.root, "sample.txt");
    await writeFile(path, text);
    const result = await f.registry.execute(
      "apply_patch",
      {
        patch: ["*** Begin Patch", ...updatePatch("sample.txt", old, "new"), "*** End Patch"].join(
          "\n",
        ),
      },
      f.context,
    );

    expect(result).toMatchObject({ isError: true, output: expect.stringContaining(error) });
    expect(result.fileMutationSettled).toBe("precondition_rejected");
    expect(f.beforeFileWrite).not.toHaveBeenCalled();
    expect(f.onEffectStart).not.toHaveBeenCalled();
    await expect(readFile(path, "utf8")).resolves.toBe(text);
    expect(await normalized(result, "apply_patch", false)).toMatchObject({
      isError: true,
      status: "failed",
      effect: "none",
    });
  });

  it.each(["replace_in_file", "apply_patch"] as const)(
    "starts and confirms a unique %s edit",
    async (toolName) => {
      const f = await fixture();
      const path = join(f.root, "sample.txt");
      await writeFile(path, "before\n");
      const args =
        toolName === "apply_patch"
          ? {
              patch: [
                "*** Begin Patch",
                ...updatePatch("sample.txt", "before", "after"),
                "*** End Patch",
              ].join("\n"),
            }
          : { path: "sample.txt", old_text: "before", new_text: "after" };
      const result = await f.registry.execute(toolName, args, f.context);

      expect(result.isError).toBe(false);
      expect(result.fileMutationSettled).toBeUndefined();
      expect(f.onEffectStart).toHaveBeenCalledOnce();
      await expect(readFile(path, "utf8")).resolves.toBe("after\n");
      expect(await normalized(result, toolName, true)).toMatchObject({
        isError: false,
        effect: "confirmed",
      });
    },
  );

  it.each(["write_file", "replace_in_file", "delete_file", "apply_patch"] as const)(
    "rejects %s when another process changes the file while preparation is pending",
    async (toolName) => {
      const f = await fixture();
      const path = join(f.root, "sample.txt");
      await writeFile(path, "before\n");
      f.beforeFileWrite.mockImplementation(async () => {
        await writeFile(path, "external edit\n");
      });
      const args =
        toolName === "write_file"
          ? { path: "sample.txt", content: "after\n" }
          : toolName === "replace_in_file"
            ? { path: "sample.txt", old_text: "before", new_text: "after" }
            : toolName === "delete_file"
              ? { path: "sample.txt" }
              : {
                  patch: [
                    "*** Begin Patch",
                    ...updatePatch("sample.txt", "before", "after"),
                    "*** End Patch",
                  ].join("\n"),
                };

      const result = await f.registry.execute(toolName, args, f.context);

      expect(result).toMatchObject({
        isError: true,
        fileMutationSettled: "precondition_rejected",
        output: expect.stringContaining("EXTERNAL_FILE_CHANGED"),
      });
      expect(f.beforeEffect).toHaveBeenCalledOnce();
      expect(f.onEffectStart).not.toHaveBeenCalled();
      await expect(readFile(path, "utf8")).resolves.toBe("external edit\n");
      expect(await normalized(result, toolName, false)).toMatchObject({ effect: "none" });
    },
  );

  it("keeps completed patch blocks when a later target changes during preparation", async () => {
    const f = await fixture();
    const first = join(f.root, "first.txt");
    const second = join(f.root, "second.txt");
    await writeFile(first, "first old\n");
    await writeFile(second, "second old\n");
    f.beforeFileWrite.mockImplementation(async (path) => {
      if (path === second) await writeFile(second, "external edit\n");
    });
    const result = await f.registry.execute(
      "apply_patch",
      {
        patch: [
          "*** Begin Patch",
          ...updatePatch("first.txt", "first old", "first new"),
          ...updatePatch("second.txt", "second old", "second new"),
          "*** End Patch",
        ].join("\n"),
      },
      f.context,
    );
    expect(result).toMatchObject({
      isError: true,
      fileMutationSettled: "partial_patch",
      output: expect.stringContaining("EXTERNAL_FILE_CHANGED"),
      fileChanges: [{ path: first }],
    });
    expect(f.onEffectStart).toHaveBeenCalledOnce();
    await expect(readFile(first, "utf8")).resolves.toBe("first new\n");
    await expect(readFile(second, "utf8")).resolves.toBe("external edit\n");
    expect(await normalized(result, "apply_patch", true)).toMatchObject({ effect: "confirmed" });
  });

  it("settles earlier completed patch blocks when a later text precondition fails", async () => {
    const f = await fixture();
    await writeFile(join(f.root, "first.txt"), "first old\n");
    await writeFile(join(f.root, "second.txt"), "duplicate\nduplicate\n");
    const result = await f.registry.execute(
      "apply_patch",
      {
        patch: [
          "*** Begin Patch",
          ...updatePatch("first.txt", "first old", "first new"),
          ...updatePatch("second.txt", "duplicate", "replacement"),
          "*** End Patch",
        ].join("\n"),
      },
      f.context,
    );

    expect(result).toMatchObject({
      isError: true,
      fileMutationSettled: "partial_patch",
      fileChanges: [{ path: join(f.root, "first.txt"), changeType: "modified" }],
      output: expect.stringContaining("do not replay the entire patch"),
    });
    expect(f.beforeFileWrite).toHaveBeenCalledTimes(1);
    expect(f.onEffectStart).toHaveBeenCalledTimes(1);
    await expect(readFile(join(f.root, "first.txt"), "utf8")).resolves.toBe("first new\n");
    await expect(readFile(join(f.root, "second.txt"), "utf8")).resolves.toBe(
      "duplicate\nduplicate\n",
    );
    expect(await normalized(result, "apply_patch", true)).toMatchObject({
      isError: true,
      status: "failed",
      effect: "confirmed",
    });
  });

  it.each(
    ["host", "isolated"].flatMap((mode) =>
      ["beforeEffect", "beforeFileWrite", "approval", "read", "existing"].map((failure) => ({
        mode,
        failure,
      })),
    ),
  )(
    "keeps completed $mode blocks when the next block fails at $failure",
    async ({ mode, failure }) => {
      const f = await fixture();
      const first = join(f.root, "first.txt");
      const second = join(f.root, "second.txt");
      const files = new Map([
        ["first.txt", "first old\n"],
        ["second.txt", "second old\n"],
      ]);
      await writeFile(first, "first old\n");
      if (mode === "host" && failure === "read") mkdirSync(second);
      else await writeFile(second, "second old\n");
      if (failure === "beforeEffect") {
        f.beforeEffect.mockImplementation(async () => {
          if (f.beforeEffect.mock.calls.length === 2) throw new Error("policy changed");
        });
      }
      if (failure === "beforeFileWrite") {
        f.beforeFileWrite.mockImplementation(async (path) => {
          if (path === second) throw new Error("checkpoint rejected");
        });
      }
      if (failure === "approval") {
        f.context.forceApproval = true;
        f.context.requestApproval = async (request) => {
          if (request.pathScope === second) throw new Error("approval unavailable");
          return { approvalId: request.id, decision: "allow_once" };
        };
      }
      const fileOperation = vi.fn(
        async (_root: string, operation: { operation: string; path: string; content?: string }) => {
          if (operation.operation === "read") {
            if (failure === "read" && operation.path === "second.txt")
              throw new Error("isolated read failed");
            const content = files.get(operation.path);
            if (content === undefined) throw new Error("FILE_NOT_FOUND");
            return content;
          }
          if (operation.operation === "write_binary") {
            files.set(
              operation.path,
              Buffer.from(operation.content ?? "", "base64").toString("utf8"),
            );
            return undefined;
          }
          throw new Error(`Unexpected operation ${operation.operation}`);
        },
      );
      const registry =
        mode === "host"
          ? f.registry
          : new ToolRegistry({ fileOperation } as unknown as NativeSandboxService);
      const context =
        mode === "host"
          ? f.context
          : { ...f.context, session: { ...f.context.session, parentSessionId: "parent" } };
      const secondBlock =
        failure === "existing"
          ? ["*** Add File: second.txt", "+second new"]
          : updatePatch("second.txt", "second old", "second new");
      const result = await registry.execute(
        "apply_patch",
        {
          patch: [
            "*** Begin Patch",
            ...updatePatch("first.txt", "first old", "first new"),
            ...secondBlock,
            "*** End Patch",
          ].join("\n"),
        },
        context,
      );

      expect(result).toMatchObject({
        isError: true,
        fileMutationSettled: "partial_patch",
        fileChanges: [{ path: first, changeType: "modified" }],
        output: expect.stringContaining("do not replay the entire patch"),
      });
      expect(f.onEffectStart).toHaveBeenCalledOnce();
      if (mode === "host") {
        await expect(readFile(first, "utf8")).resolves.toBe("first new\n");
        if (failure !== "read")
          await expect(readFile(second, "utf8")).resolves.toBe("second old\n");
      } else {
        expect(files.get("first.txt")).toBe("first new\n");
        expect(files.get("second.txt")).toBe("second old\n");
        expect(
          fileOperation.mock.calls.filter(
            ([, operation]) => operation.operation === "write_binary",
          ),
        ).toHaveLength(1);
      }
      expect(await normalized(result, "apply_patch", true)).toMatchObject({ effect: "confirmed" });
    },
  );

  it("retains completed blocks but keeps cancellation conservative", async () => {
    const f = await fixture();
    const controller = new AbortController();
    f.context.signal = controller.signal;
    await writeFile(join(f.root, "first.txt"), "first old\n");
    await writeFile(join(f.root, "second.txt"), "second old\n");
    f.beforeEffect.mockImplementation(async () => {
      if (f.beforeEffect.mock.calls.length === 2) controller.abort();
    });
    const result = await f.registry.execute(
      "apply_patch",
      {
        patch: [
          "*** Begin Patch",
          ...updatePatch("first.txt", "first old", "first new"),
          ...updatePatch("second.txt", "second old", "second new"),
          "*** End Patch",
        ].join("\n"),
      },
      f.context,
    );
    expect(result).toMatchObject({
      isError: true,
      fileChanges: [{ path: join(f.root, "first.txt") }],
      output: expect.stringContaining("do not replay the entire patch"),
    });
    expect(result.fileMutationSettled).toBeUndefined();
    expect(f.onEffectStart).toHaveBeenCalledOnce();
    await expect(readFile(join(f.root, "second.txt"), "utf8")).resolves.toBe("second old\n");
    const outcome = await new ToolOutcomeService().normalize(result, {
      source: "builtin",
      toolName: "apply_patch",
      mayHaveSideEffect: true,
      signal: controller.signal,
    });
    expect(outcome).toMatchObject({ status: "cancelled", effect: "uncertain" });
  });

  it("settles isolated completed blocks and does not write a rejected later block", async () => {
    const f = await fixture();
    const files = new Map([
      ["first.txt", "first old\n"],
      ["second.txt", "duplicate\nduplicate\n"],
    ]);
    const fileOperation = vi.fn(
      async (_root: string, operation: { operation: string; path: string; content?: string }) => {
        const current = files.get(operation.path);
        if (operation.operation === "read") {
          if (current === undefined) throw new Error("FILE_NOT_FOUND");
          return current;
        }
        if (operation.operation === "write_binary") {
          files.set(
            operation.path,
            Buffer.from(operation.content ?? "", "base64").toString("utf8"),
          );
          return undefined;
        }
        throw new Error(`Unexpected operation ${operation.operation}`);
      },
    );
    const registry = new ToolRegistry({ fileOperation } as unknown as NativeSandboxService);
    const result = await registry.execute(
      "apply_patch",
      {
        patch: [
          "*** Begin Patch",
          ...updatePatch("first.txt", "first old", "first new"),
          ...updatePatch("second.txt", "duplicate", "replacement"),
          "*** End Patch",
        ].join("\n"),
      },
      { ...f.context, session: { ...f.context.session, parentSessionId: "parent" } },
    );

    expect(result).toMatchObject({
      isError: true,
      fileMutationSettled: "partial_patch",
      fileChanges: [{ path: join(f.root, "first.txt") }],
    });
    expect(files.get("first.txt")).toBe("first new\n");
    expect(files.get("second.txt")).toBe("duplicate\nduplicate\n");
    expect(f.onEffectStart).toHaveBeenCalledOnce();
    expect(
      fileOperation.mock.calls.filter(([, operation]) => operation.operation === "write_binary"),
    ).toHaveLength(1);
    expect(await normalized(result, "apply_patch", true)).toMatchObject({ effect: "confirmed" });
  });

  it("does not replace isolated text using a stale earlier read", async () => {
    const f = await fixture();
    let reads = 0;
    const fileOperation = vi.fn(async (_root: string, operation: { operation: string }) => {
      if (operation.operation === "read") return reads++ === 0 ? "before\n" : "external\n";
      throw new Error("A stale edit must not write.");
    });
    const registry = new ToolRegistry({ fileOperation } as unknown as NativeSandboxService);
    const result = await registry.execute(
      "replace_in_file",
      { path: "sample.txt", old_text: "before", new_text: "after" },
      { ...f.context, session: { ...f.context.session, parentSessionId: "parent" } },
    );
    expect(result).toMatchObject({
      isError: true,
      fileMutationSettled: "precondition_rejected",
      output: expect.stringContaining("EXTERNAL_FILE_CHANGED"),
    });
    expect(f.beforeEffect).not.toHaveBeenCalled();
    expect(f.onEffectStart).not.toHaveBeenCalled();
    expect(fileOperation).toHaveBeenCalledTimes(2);
  });

  it("does not apply an isolated add if its target appeared after the existence check", async () => {
    const f = await fixture();
    let reads = 0;
    const fileOperation = vi.fn(async (_root: string, operation: { operation: string }) => {
      if (operation.operation === "read") {
        if (reads++ === 0) throw new Error("FILE_NOT_FOUND");
        return "external\n";
      }
      throw new Error("A stale edit must not write.");
    });
    const registry = new ToolRegistry({ fileOperation } as unknown as NativeSandboxService);
    const result = await registry.execute(
      "apply_patch",
      { patch: "*** Begin Patch\n*** Add File: sample.txt\n+mine\n*** End Patch" },
      { ...f.context, session: { ...f.context.session, parentSessionId: "parent" } },
    );
    expect(result).toMatchObject({
      isError: true,
      fileMutationSettled: "precondition_rejected",
      output: expect.stringContaining("EXTERNAL_FILE_CHANGED"),
    });
    expect(f.beforeEffect).not.toHaveBeenCalled();
    expect(f.onEffectStart).not.toHaveBeenCalled();
  });

  it("keeps a failed write uncertain even after an earlier completed block", async () => {
    const f = await fixture();
    const first = join(f.root, "first.txt");
    const second = join(f.root, "second.txt");
    await writeFile(first, "first old\n");
    await writeFile(second, "second old\n");
    f.onEffectStart.mockImplementation(() => {
      if (f.onEffectStart.mock.calls.length === 2) {
        rmSync(second);
        mkdirSync(second);
      }
    });
    const result = await f.registry.execute(
      "apply_patch",
      {
        patch: [
          "*** Begin Patch",
          ...updatePatch("first.txt", "first old", "first new"),
          ...updatePatch("second.txt", "second old", "second new"),
          "*** End Patch",
        ].join("\n"),
      },
      f.context,
    );

    expect(result.isError).toBe(true);
    expect(result.fileMutationSettled).toBeUndefined();
    expect(f.onEffectStart).toHaveBeenCalledTimes(2);
    await expect(readFile(first, "utf8")).resolves.toBe("first new\n");
    expect(await normalized(result, "apply_patch", true)).toMatchObject({
      isError: true,
      effect: "uncertain",
      codes: expect.arrayContaining(["SIDE_EFFECT_UNCERTAIN"]),
    });
  });
});
