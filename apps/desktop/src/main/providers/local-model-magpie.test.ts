import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ManagedPolicyService } from "../policy/managed-policy-service";
import { collectMagpieSource } from "./local-model-magpie";

const key = "fixture-magpie-key";
let home: string;
let server: Server | undefined;

function manifest(baseUrl = "http://127.0.0.1:3425/v1") {
  return {
    schemaVersion: 1,
    id: "mingshen-harness",
    magpie: { baseUrl, apiKey: key, apiStyle: "chat_completions" },
    models: [
      {
        id: "provider/model",
        name: "Test",
        context: 131072,
        output: 8192,
        images: true,
        efforts: ["low", "high"],
        native_endpoints: ["/v1/chat/completions"],
      },
      { id: "other/responses", native_endpoints: ["/v1/responses"] },
    ] as Record<string, unknown>[],
  };
}

async function storeManifest(value: unknown) {
  const folder = join(home, ".mingshen-harness");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "magpie.json"), JSON.stringify(value));
}

async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<string> {
  const fixture = createServer(handler);
  server = fixture;
  await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  const address = fixture.address();
  if (!address || typeof address === "string") throw new Error("fixture server failed");
  return `http://127.0.0.1:${address.port}/v1`;
}

describe("Magpie local import", () => {
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "mingshen-magpie-test-"));
  });
  afterEach(async () => {
    if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
    await rm(home, { recursive: true, force: true });
  });

  it("loads a bounded handshake, reuses a matching gateway and preserves declared capabilities", async () => {
    await storeManifest(manifest());
    const result = await collectMagpieSource(
      { sources: ["magpie"], magpieGateway: { baseUrl: "http://127.0.0.1:3425/v1/" } },
      { homeDir: home },
    );
    expect(result.sources[0]?.status).toBe("found");
    expect(result.candidates).toHaveLength(2);
    const chat = result.candidates.find((item) => item.protocol === "openai_chat_completions");
    const responses = result.candidates.find((item) => item.protocol === "openai_responses");
    expect(chat?.apiKey).toBe(key);
    expect(chat?.models[0]).toMatchObject({
      modelId: "provider/model",
      contextWindow: 131072,
      contextWindowDeclared: true,
      inputModalities: ["text", "image"],
      outputModalities: ["text"],
      toolCalls: false,
      reasoningLevels: ["low", "high"],
    });
    expect(chat?.warnings.length).toBeGreaterThan(0);
    expect(responses?.models[0]?.modelId).toBe("other/responses");
    expect(responses?.models[0]?.contextWindowDeclared).toBe(false);
  });

  it("rereads the effective 200K agent window after Magpie changes its handshake", async () => {
    const value = manifest();
    value.models[0] = { ...value.models[0], id: "provider/model", context: 922000 };
    await storeManifest(value);
    const before = await collectMagpieSource({ sources: ["magpie"] }, { homeDir: home });
    expect(before.candidates[0]?.models[0]?.contextWindow).toBe(922000);
    value.models[0] = { ...value.models[0], id: "provider/model", context: 200000 };
    await storeManifest(value);
    const after = await collectMagpieSource({ sources: ["magpie"] }, { homeDir: home });
    expect(after.candidates[0]?.models[0]).toMatchObject({
      contextWindow: 200000,
      contextWindowDeclared: true,
    });
  });

  it("reads the gateway context_window field instead of falling back to 32K", async () => {
    const baseUrl = await listen((_req, res) => {
      res.end(JSON.stringify({ data: [{ id: "provider/model", context_window: 200000 }] }));
    });
    const result = await collectMagpieSource(
      { sources: ["magpie"], magpieGateway: { baseUrl, apiKey: key } },
      { homeDir: home },
    );
    expect(result.candidates[0]?.models[0]).toMatchObject({
      contextWindow: 200000,
      contextWindowDeclared: true,
    });
  });

  it("prefers matching agent windows over generic gateway metadata, but not another key", async () => {
    const baseUrl = await listen((_req, res) => {
      res.end(
        JSON.stringify({
          data: [{ id: "provider/model", context_window: 922000, max_output_tokens: 128000 }],
        }),
      );
    });
    const value = manifest(baseUrl);
    value.models[0] = { ...value.models[0], id: "provider/model", context: 200000 };
    await storeManifest(value);
    const scan = (apiKey: string) =>
      collectMagpieSource(
        { sources: ["magpie"], magpieGateway: { baseUrl, apiKey } },
        { homeDir: home },
      );
    expect((await scan(key)).candidates[0]?.models[0]?.contextWindow).toBe(200000);
    expect((await scan("another-fixture-key")).candidates[0]?.models[0]?.contextWindow).toBe(
      922000,
    );
  });

  it("never reuses a manifest credential for a different gateway", async () => {
    await storeManifest(manifest());
    const result = await collectMagpieSource(
      { sources: ["magpie"], magpieGateway: { baseUrl: "http://127.0.0.1:4444/v1" } },
      { homeDir: home },
    );
    expect(result.candidates).toEqual([]);
  });

  it("fetches explicit credentials only after policy checks", async () => {
    let observedAuthorization: string | undefined;
    const baseUrl = await listen((req, res) => {
      observedAuthorization = req.headers.authorization;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "provider/model" }] }));
    });
    const policy = {
      assertOperational: vi.fn(),
      assertCapability: vi.fn(),
    } as unknown as ManagedPolicyService;
    const result = await collectMagpieSource(
      { sources: ["magpie"], magpieGateway: { baseUrl, apiKey: key } },
      { homeDir: home, managedPolicy: policy },
    );
    expect(policy.assertOperational).toHaveBeenCalledWith("local-model-import");
    expect(policy.assertCapability).toHaveBeenCalledWith("network.request", { approved: true });
    expect(observedAuthorization).toBe(`Bearer ${key}`);
    expect(result.candidates[0]?.models[0]?.modelId).toBe("provider/model");
    expect(result.candidates[0]?.warnings.length).toBeGreaterThan(0);
  });

  it.each([
    "http://localhost:3425/v1",
    "http://127.1:3425/v1",
    "http://127.0.0.1.evil.invalid:3425/v1",
    "https://127.0.0.1:3425/v1",
    "http://user@127.0.0.1:3425/v1",
    "http://127.0.0.1:3425/v1?key=secret",
    "http://127.0.0.1:3425/v1/other",
  ])("rejects nonliteral or nonlocal gateway %s", async (baseUrl) => {
    const result = await collectMagpieSource(
      { sources: ["magpie"], magpieGateway: { baseUrl, apiKey: key } },
      { homeDir: home },
    );
    expect(result.sources[0]?.status).toBe("error");
    expect(result.candidates).toEqual([]);
  });

  it("does not follow redirects", async () => {
    let requests = 0;
    const baseUrl = await listen((_req, res) => {
      requests++;
      res.writeHead(302, { location: "http://127.0.0.1:1/other" });
      res.end();
    });
    const result = await collectMagpieSource(
      { sources: ["magpie"], magpieGateway: { baseUrl, apiKey: key } },
      { homeDir: home },
    );
    expect(result.sources[0]?.status).toBe("error");
    expect(requests).toBe(1);
  });

  it("rejects an oversized manifest", async () => {
    await storeManifest({ payload: "x".repeat(2 * 1024 * 1024 + 1) });
    const result = await collectMagpieSource({ sources: ["magpie"] }, { homeDir: home });
    expect(result.sources[0]?.status).toBe("error");
  });

  it.each([{}, { magpie: {} }])(
    "treats a disconnected Magpie's restored file as not configured",
    async (value) => {
      await storeManifest(value);
      const result = await collectMagpieSource({ sources: ["magpie"] }, { homeDir: home });
      expect(result.sources[0]?.status).toBe("not_found");
    },
  );

  it("retains valid models and reports another invalid manifest", async () => {
    await storeManifest(manifest());
    const broken = join(home, "broken.json");
    await writeFile(broken, "{");
    const result = await collectMagpieSource(
      { sources: ["magpie"], customFiles: [{ source: "magpie", path: broken }] },
      { homeDir: home },
    );
    expect(result.sources[0]?.status).toBe("error");
    expect(result.candidates.length).toBeGreaterThan(0);
    expect(result.candidates[0]?.warnings.join(" ")).toContain("部分 Magpie 连接清单");
  });

  it("rejects a manifest symlink when the platform permits creating it", async () => {
    if (process.platform === "win32") return;
    const folder = join(home, ".mingshen-harness");
    const target = join(home, "target.json");
    await mkdir(folder);
    await writeFile(target, JSON.stringify(manifest()));
    try {
      await symlink(target, join(folder, "magpie.json"), "file");
    } catch (error) {
      if (["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) return;
      throw error;
    }
    const result = await collectMagpieSource({ sources: ["magpie"] }, { homeDir: home });
    expect(result.sources[0]?.status).toBe("error");
    expect(result.candidates).toEqual([]);
  });
});
