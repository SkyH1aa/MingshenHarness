import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApprovalDecision, ApprovalRequest, SessionView } from "../../shared/domain";
import { PermissionStore } from "../permissions/permission-store";
import type { NativeSandboxService } from "../workspace/native-sandbox-service";

const mocks = vi.hoisted(() => ({
  download: vi.fn(),
  stat: vi.fn(),
  write: vi.fn(),
}));

vi.mock("../security/network-policy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../security/network-policy")>()),
  publicDownload: mocks.download,
}));
vi.mock("../workspace/guarded-workspace-io", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../workspace/guarded-workspace-io")>()),
  statGuardedPath: mocks.stat,
  writeGuardedFile: mocks.write,
}));

import { ToolRegistry } from "./tool-registry";

let root = "";
const source = "https://files.example/report.pdf?private-query=not-for-approval";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mingshen-download-"));
  mocks.download.mockReset();
  mocks.stat.mockReset();
  mocks.write.mockReset();
  mocks.stat.mockResolvedValue({ state: "missing", directory: false, size: 0 });
  mocks.download.mockResolvedValue(
    new Response(Buffer.from("fixture data"), {
      status: 200,
      headers: { "Content-Type": "application/pdf" },
    }),
  );
  mocks.write.mockImplementation(async (_root: string, _path: string, bytes: Buffer) => ({
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  }));
});

afterEach(async () => {
  vi.useRealTimers();
  if (root) await rm(root, { recursive: true, force: true });
});

function context(overrides: Partial<SessionView> = {}) {
  return {
    session: {
      id: "download-session",
      agentMode: "code",
      workspacePath: root,
      permissionMode: "full_access",
      executionMode: "host",
      patchOnly: false,
      parentSessionId: null,
      ...overrides,
    } as SessionView,
    runId: "run",
    toolCallId: "call",
    toolName: "web_download",
    signal: new AbortController().signal,
    permissions: new PermissionStore(),
    requestApproval: vi.fn(
      async (_request: ApprovalRequest, _signal: AbortSignal): Promise<ApprovalDecision> => ({
        approvalId: "approval",
        decision: "allow_once",
      }),
    ),
    beforeFileWrite: vi.fn(async () => undefined),
    onEffectStart: vi.fn(),
    observeFile: vi.fn(),
  };
}

describe("web_download workspace gateway", () => {
  it.each(["code", "work"] as const)(
    "saves a new %s file via the binary gateway and reports digest and checkpoint",
    async (agentMode) => {
      const ctx = context({ agentMode });
      const result = await new ToolRegistry().execute(
        "web_download",
        { url: source, path: "assets/report.pdf" },
        ctx,
      );
      const hash = createHash("sha256").update("fixture data").digest("hex");
      expect(result).toMatchObject({
        isError: false,
        artifactHash: hash,
        fileChange: { path: resolve(root, "assets/report.pdf"), changeType: "created" },
      });
      expect(result.output).toContain(`SHA-256: ${hash}`);
      expect(mocks.write).toHaveBeenCalledWith(
        root,
        "assets/report.pdf",
        Buffer.from("fixture data"),
        "missing",
        expect.objectContaining({ createParents: true, signal: ctx.signal }),
      );
      expect(ctx.beforeFileWrite).toHaveBeenCalledWith(
        resolve(root, "assets/report.pdf"),
        "missing",
      );
      expect(ctx.onEffectStart).toHaveBeenCalledOnce();
      expect(ctx.observeFile).toHaveBeenCalledWith(resolve(root, "assets/report.pdf"), hash);
    },
  );

  it("does not fetch or overwrite an existing target", async () => {
    mocks.stat.mockResolvedValue({ state: "file", directory: false, size: 4 });
    const result = await new ToolRegistry().execute(
      "web_download",
      { url: source, path: "exists.pdf" },
      context(),
    );
    expect(result).toMatchObject({ isError: true, output: expect.stringContaining("已存在") });
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("requires an absent target at commit even when another writer wins the race", async () => {
    const target = join(root, "race.pdf");
    mocks.write.mockImplementation(async (_root, _path, _bytes, expected) => {
      expect(expected).toBe("missing");
      await writeFile(target, "external data");
      throw new Error("Target changed before binary write");
    });
    const ctx = context();
    const result = await new ToolRegistry().execute(
      "web_download",
      { url: source, path: "race.pdf" },
      ctx,
    );
    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining("Target changed"),
    });
    expect(ctx.onEffectStart).toHaveBeenCalledOnce();
    expect(ctx.observeFile).not.toHaveBeenCalled();
    await expect(readFile(target, "utf8")).resolves.toBe("external data");
  });

  it("uses separate write and web approvals in the isolated gateway", async () => {
    const fileOperation = vi.fn(async (_root, request: { operation: string }) =>
      request.operation === "exists" ? false : undefined,
    );
    const registry = new ToolRegistry({ fileOperation } as unknown as NativeSandboxService);
    const ctx = context({ permissionMode: "request_approval" });
    const result = await registry.execute("web_download", { url: source, path: "asset.pdf" }, ctx);
    expect(result.isError).toBe(false);
    expect(ctx.requestApproval).toHaveBeenCalledTimes(2);
    expect(ctx.requestApproval.mock.calls[0]?.[0]).toMatchObject({
      pathScope: resolve(root, "asset.pdf"),
      risk: "elevated",
    });
    expect(ctx.requestApproval.mock.calls[1]?.[0]).toMatchObject({
      pathScope: "web:https://files.example",
    });
    expect(JSON.stringify(ctx.requestApproval.mock.calls[1]?.[0])).not.toContain("private-query");
    expect(fileOperation).toHaveBeenCalledWith(
      root,
      expect.objectContaining({ operation: "write_binary", expectedHash: "missing" }),
      ctx.signal,
      expect.any(Object),
    );
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("does not fetch or write when the web approval is denied", async () => {
    const fileOperation = vi.fn(async () => false);
    const registry = new ToolRegistry({ fileOperation } as unknown as NativeSandboxService);
    const ctx = context({ permissionMode: "request_approval" });
    ctx.requestApproval
      .mockResolvedValueOnce({ approvalId: "path", decision: "allow_once" })
      .mockResolvedValueOnce({ approvalId: "network", decision: "deny" });
    const result = await registry.execute("web_download", { url: source, path: "x" }, ctx);
    expect(result.isError).toBe(true);
    expect(mocks.download).not.toHaveBeenCalled();
    expect(fileOperation).toHaveBeenCalledTimes(1);
    expect(ctx.onEffectStart).not.toHaveBeenCalled();
  });

  it("requires manual approval for a redirected address with an ask rule", async () => {
    let followed = false;
    mocks.download.mockImplementation(async (initial: URL, _signal, _agent, beforeRequest) => {
      await beforeRequest(null, initial);
      await beforeRequest(initial, new URL("https://cdn.example/file?secret=hidden"));
      followed = true;
      return new Response("asset", { status: 200 });
    });
    const ctx = {
      ...context(),
      authorizeWebDownloadDestination: vi.fn(async (url: string) => ({
        decision: url.includes("cdn.example") ? ("ask" as const) : ("allow" as const),
        revision: "fixture",
      })),
    };
    ctx.requestApproval.mockResolvedValueOnce({ approvalId: "redirect", decision: "deny" });
    const result = await new ToolRegistry().execute(
      "web_download",
      { url: source, path: "x" },
      ctx,
    );
    expect(result.isError).toBe(true);
    expect(followed).toBe(false);
    expect(ctx.requestApproval).toHaveBeenCalledTimes(1);
    const request = ctx.requestApproval.mock.calls[0]?.[0];
    expect(request).toMatchObject({ pathScope: "web:https://cdn.example", manualOnly: true });
    expect(JSON.stringify(request)).not.toContain("secret=hidden");
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("asks about each new origin in request approval mode before following it", async () => {
    mocks.download.mockImplementation(async (initial: URL, _signal, _agent, beforeRequest) => {
      await beforeRequest(null, initial);
      await beforeRequest(initial, new URL("https://cdn.example/file"));
      return new Response("asset", { status: 200 });
    });
    const fileOperation = vi.fn(async (_root, request: { operation: string }) =>
      request.operation === "exists" ? false : undefined,
    );
    const registry = new ToolRegistry({ fileOperation } as unknown as NativeSandboxService);
    const ctx = {
      ...context({ permissionMode: "request_approval" }),
      authorizeWebDownloadDestination: vi.fn(async () => ({
        decision: "allow" as const,
        revision: "fixture",
      })),
    };
    const result = await registry.execute("web_download", { url: source, path: "x" }, ctx);
    expect(result.isError).toBe(false);
    expect(ctx.requestApproval).toHaveBeenCalledTimes(3);
    expect(ctx.requestApproval.mock.calls[2]?.[0]).toMatchObject({
      pathScope: "web:https://cdn.example",
    });
    expect(ctx.authorizeWebDownloadDestination).toHaveBeenCalledWith(
      "https://cdn.example/file",
      expect.any(AbortSignal),
    );
  });

  it("requires manual initial approval if an ask rule appears after the ordinary approval", async () => {
    mocks.download.mockImplementation(async (initial: URL, _signal, _agent, beforeRequest) => {
      await beforeRequest(null, initial);
      return new Response("asset", { status: 200 });
    });
    const fileOperation = vi.fn(async (_root, request: { operation: string }) =>
      request.operation === "exists" ? false : undefined,
    );
    const registry = new ToolRegistry({ fileOperation } as unknown as NativeSandboxService);
    const ctx = {
      ...context({ permissionMode: "request_approval" }),
      authorizeWebDownloadDestination: vi.fn(async () => ({
        decision: "ask" as const,
        revision: "fixture",
      })),
    };
    const result = await registry.execute("web_download", { url: source, path: "x" }, ctx);
    expect(result.isError).toBe(false);
    expect(ctx.requestApproval).toHaveBeenCalledTimes(3);
    expect(ctx.requestApproval.mock.calls[1]?.[0]).not.toHaveProperty("manualOnly");
    expect(ctx.requestApproval.mock.calls[2]?.[0]).toMatchObject({
      pathScope: "web:https://files.example",
      manualOnly: true,
    });
  });

  it("requires new manual approval if destination permissions tighten during the transfer", async () => {
    let evaluations = 0;
    mocks.download.mockImplementation(async (initial: URL, _signal, _agent, beforeRequest) => {
      await beforeRequest(null, initial);
      return new Response("asset", { status: 200 });
    });
    const ctx = {
      ...context(),
      authorizeWebDownloadDestination: vi.fn(async () => ({
        decision: ++evaluations === 1 ? ("allow" as const) : ("ask" as const),
        revision: String(evaluations),
      })),
    };
    ctx.requestApproval.mockResolvedValueOnce({ approvalId: "changed", decision: "deny" });
    const result = await new ToolRegistry().execute(
      "web_download",
      { url: source, path: "x" },
      ctx,
    );
    expect(result.isError).toBe(true);
    expect(ctx.requestApproval.mock.calls[0]?.[0]).toMatchObject({ manualOnly: true });
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("checks changed policy after the asynchronous checkpoint and before writing", async () => {
    let blocked = false;
    mocks.download.mockImplementation(async (initial: URL, _signal, _agent, beforeRequest) => {
      await beforeRequest(null, initial);
      return new Response("asset", { status: 200 });
    });
    const ctx = {
      ...context(),
      beforeFileWrite: vi.fn(async () => {
        blocked = true;
      }),
      authorizeWebDownloadDestination: vi.fn(async () => {
        if (blocked) throw new Error("POLICY_BLOCKED: changed during checkpoint");
        return { decision: "allow" as const, revision: "fixture" };
      }),
    };
    const result = await new ToolRegistry().execute(
      "web_download",
      { url: source, path: "x" },
      ctx,
    );
    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining("POLICY_BLOCKED"),
    });
    expect(ctx.onEffectStart).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("does not reuse an earlier manual approval for a different ask rule", async () => {
    let evaluations = 0;
    mocks.download.mockImplementation(async (initial: URL, _signal, _agent, beforeRequest) => {
      await beforeRequest(null, initial);
      return new Response("asset", { status: 200 });
    });
    const ctx = {
      ...context(),
      forceApproval: true,
      initialWebDownloadApprovalRevision: "source-ask",
      authorizeWebDownloadDestination: vi.fn(async () => ({
        decision: "ask" as const,
        revision: ++evaluations === 1 ? "source-ask" : "write-ask",
      })),
    };
    ctx.requestApproval
      .mockResolvedValueOnce({ approvalId: "path", decision: "allow_once" })
      .mockResolvedValueOnce({ approvalId: "initial", decision: "allow_once" })
      .mockResolvedValueOnce({ approvalId: "changed", decision: "deny" });
    const result = await new ToolRegistry().execute(
      "web_download",
      { url: source, path: "x" },
      ctx,
    );
    expect(result.isError).toBe(true);
    expect(ctx.requestApproval).toHaveBeenCalledTimes(3);
    expect(ctx.requestApproval.mock.calls[2]?.[0]).toMatchObject({ manualOnly: true });
    expect(ctx.onEffectStart).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it.each([{ agentMode: "chat" as const }, { patchOnly: true }, { workspacePath: null }])(
    "blocks unsupported session state %j",
    async (state) => {
      const result = await new ToolRegistry().execute(
        "web_download",
        { url: source, path: "x" },
        context(state),
      );
      expect(result.isError).toBe(true);
      expect(mocks.download).not.toHaveBeenCalled();
      expect(mocks.write).not.toHaveBeenCalled();
    },
  );

  it.each(["../outside", ".git/config"])(
    "rejects path %s before making a request",
    async (path) => {
      const result = await new ToolRegistry().execute(
        "web_download",
        { url: source, path },
        context(),
      );
      expect(result.isError).toBe(true);
      expect(mocks.download).not.toHaveBeenCalled();
    },
  );

  it.each([
    { status: 206, headers: {} },
    { status: 200, headers: { "Content-Range": "bytes 0-6/10" } },
  ])("does not save an incomplete HTTP range %#", async (response) => {
    mocks.download.mockResolvedValue(new Response("partial", response));
    const result = await new ToolRegistry().execute(
      "web_download",
      { url: source, path: "x" },
      context(),
    );
    expect(result.isError).toBe(true);
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it.each([
    { headers: { "Content-Encoding": "gzip" }, error: "传输编码" },
    { headers: { "Content-Length": "100" }, error: "长度与服务器声明不一致" },
    { headers: { "Content-Length": "26214401" }, error: "超过 25 MiB" },
  ])("rejects an invalid or unsupported response before writing %#", async ({ headers, error }) => {
    mocks.download.mockResolvedValue(new Response("partial", { headers }));
    const ctx = context();
    const result = await new ToolRegistry().execute(
      "web_download",
      { url: source, path: "x" },
      ctx,
    );
    expect(result).toMatchObject({ isError: true, output: expect.stringContaining(error) });
    expect(ctx.onEffectStart).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("stops an in-flight request without writing when the user cancels", async () => {
    const controller = new AbortController();
    let started!: () => void;
    const startedPromise = new Promise<void>((resolvePromise) => {
      started = resolvePromise;
    });
    mocks.download.mockImplementation((_url: URL, signal: AbortSignal) => {
      started();
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
    const ctx = { ...context(), signal: controller.signal };
    const pending = new ToolRegistry().execute("web_download", { url: source, path: "x" }, ctx);
    await startedPromise;
    controller.abort();
    await expect(pending).resolves.toMatchObject({ isError: true, output: "网页下载已取消。" });
    expect(ctx.onEffectStart).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("times out after 90 seconds without starting a write", async () => {
    vi.useFakeTimers();
    let started!: () => void;
    const startedPromise = new Promise<void>((resolvePromise) => {
      started = resolvePromise;
    });
    mocks.download.mockImplementation((_url: URL, signal: AbortSignal) => {
      started();
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
    const ctx = context();
    const pending = new ToolRegistry().execute("web_download", { url: source, path: "x" }, ctx);
    await startedPromise;
    await vi.advanceTimersByTimeAsync(90_000);
    await expect(pending).resolves.toMatchObject({
      isError: true,
      output: "网页下载超时（90 秒上限）。",
    });
    expect(mocks.write).not.toHaveBeenCalled();
    expect(ctx.onEffectStart).not.toHaveBeenCalled();
  });
});
