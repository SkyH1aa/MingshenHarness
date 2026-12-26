import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { APP_VERSION } from "../../shared/release";
import type { ManagedPolicyService } from "../policy/managed-policy-service";
import {
  isNewerVersion,
  parseGitHubRelease,
  parseRelease,
  UpdateService,
  usesGitHubReleases,
} from "./update-service";

const metadata = [
  {
    version: "8.8.8",
    download_page_url: "https://example.com/",
    notes: "Test release",
    published_at: "2026-11-03T00:00:00Z",
  },
];
function githubRelease(
  version: string,
  overrides: Record<string, unknown> = {},
  assetOverrides: Record<string, unknown> = {},
) {
  const name = `MingshenHarness-${version}-x64.zip`;
  return {
    tag_name: `v${version}`,
    draft: false,
    prerelease: false,
    body: "GitHub test release",
    published_at: "2026-12-07T00:00:00Z",
    assets: [
      {
        name,
        size: 1024,
        state: "uploaded",
        digest: `sha256:${"a".repeat(64)}`,
        browser_download_url: `https://github.com/SkyH1aa/MingshenHarness/releases/download/v${version}/${name}`,
        ...assetOverrides,
      },
    ],
    ...overrides,
  };
}
const roots: string[] = [];
const services: UpdateService[] = [];

async function temporaryDirectory(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "mingshen-update-policy-test-"));
  roots.push(root);
  return root;
}

function policyHarness(): {
  service: ManagedPolicyService;
  assertOperational: ReturnType<typeof vi.fn>;
  assertCapability: ReturnType<typeof vi.fn>;
} {
  const assertOperational = vi.fn();
  const assertCapability = vi.fn();
  return {
    service: { assertOperational, assertCapability } as unknown as ManagedPolicyService,
    assertOperational,
    assertCapability,
  };
}

async function preparedInstaller(
  managedPolicy: ManagedPolicyService,
  active: () => number,
): Promise<{
  service: UpdateService;
  installer: string;
  handoff: ReturnType<typeof vi.fn>;
}> {
  const root = await temporaryDirectory();
  const installer = join(root, "installer-fixture.exe");
  const contents = Buffer.from("verified installer fixture, not executable");
  await writeFile(installer, contents);
  const handoff = vi.fn(async () => true);
  const service = new UpdateService(
    () => undefined,
    vi.fn(async () => Response.json(metadata)),
    {
      cacheDirectory: root,
      fetchPackage: vi.fn(),
      activeTasks: active,
      handoff,
    },
    managedPolicy,
  );
  Object.assign(service, {
    installer: {
      path: installer,
      sha256: createHash("sha256").update(contents).digest("hex"),
    },
  });
  services.push(service);
  return { service, installer, handoff };
}

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const service of services.splice(0)) service.stop();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});

describe("Release checks", () => {
  it.each([
    { installed: "1.3.90", candidate: "1.3.91", available: true },
    { installed: "1.3.91", candidate: "1.3.91", available: false },
    { installed: "1.3.91", candidate: "1.3.90", available: false },
    { installed: "1.3.81", candidate: "1.3.90", available: true },
    { installed: "1.3.9", candidate: "1.3.90", available: true },
    { installed: "1.3.90", candidate: "1.3.90", available: false },
    { installed: "1.3.90", candidate: "1.3.81", available: false },
    { installed: "1.3.90", candidate: "1.3.9", available: false },
  ])(
    "checks release $candidate against installed $installed",
    async ({ installed, candidate, available }) => {
      vi.resetModules();
      vi.doMock("../../shared/release", async (importOriginal) => ({
        ...(await importOriginal<typeof import("../../shared/release")>()),
        APP_VERSION: installed,
      }));
      try {
        const { UpdateService: VersionedUpdateService } = await import("./update-service");
        const emit = vi.fn();
        const service = new VersionedUpdateService(
          emit,
          vi.fn(async () => Response.json([{ ...metadata[0], version: candidate }])),
        );
        const status = await service.check();
        expect(status).toMatchObject({
          currentVersion: installed,
          state: available ? "available" : "current",
          release: { version: candidate },
        });
        expect(emit.mock.calls.at(-1)?.[1]).toBe(available);
        service.stop();
      } finally {
        vi.doUnmock("../../shared/release");
        vi.resetModules();
      }
    },
  );

  it("compares numeric components and rejects invalid versions and download schemes", () => {
    expect(isNewerVersion("1.10.0", "1.9.999")).toBe(true);
    expect(isNewerVersion("1.3.81", "1.3.8")).toBe(true);
    expect(isNewerVersion("1.3.8", "1.3.81")).toBe(false);
    expect(isNewerVersion("1.2.1", "1.2.1")).toBe(false);
    expect(() => isNewerVersion("1.1000.0", "1.2.1")).toThrow();
    expect(() =>
      parseRelease([{ ...metadata[0], download_page_url: "javascript:alert(1)" }]),
    ).toThrow();
    expect(() => parseRelease([...metadata, ...metadata])).toThrow("latest");
    expect(usesGitHubReleases("1.3.92")).toBe(false);
    expect(usesGitHubReleases("1.3.99")).toBe(false);
    expect(usesGitHubReleases("1.4.00")).toBe(true);
    expect(usesGitHubReleases("1.4.01")).toBe(true);
  });
  it("accepts only a stable, version-matched GitHub release with one digest-pinned ZIP", () => {
    expect(parseGitHubRelease(githubRelease("1.4.01"))).toMatchObject({
      version: "1.4.01",
      packageFormat: "zip",
      packageSize: 1024,
      packageSha256: "a".repeat(64),
      downloadUrl:
        "https://github.com/SkyH1aa/MingshenHarness/releases/download/v1.4.01/MingshenHarness-1.4.01-x64.zip",
    });
    expect(() => parseGitHubRelease(githubRelease("1.4.01", { draft: true }))).toThrow("stable");
    expect(() => parseGitHubRelease(githubRelease("1.4.01", { prerelease: true }))).toThrow(
      "stable",
    );
    expect(() => parseGitHubRelease(githubRelease("1.4.01", { tag_name: "v1.4.02" }))).toThrow(
      "do not match",
    );
    expect(() => parseGitHubRelease(githubRelease("1.4.01", {}, { digest: null }))).toThrow(
      "SHA-256",
    );
    expect(() =>
      parseGitHubRelease(
        githubRelease("1.4.01", {}, { browser_download_url: "https://evil.example/asset.zip" }),
      ),
    ).toThrow("Invalid GitHub update ZIP URL");

    const duplicated = githubRelease("1.4.01") as { assets: unknown[] };
    duplicated.assets.push(structuredClone(duplicated.assets[0]));
    expect(() => parseGitHubRelease(duplicated)).toThrow("exactly one");
  });
  it("checks at startup and every 24 hours, deduplicates notices and keeps errors visible", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn().mockImplementation(async () => Response.json(githubRelease("8.8.8")));
    const events: Array<{ state: string; notify: boolean }> = [];
    const service = new UpdateService(
      (status, notify) => events.push({ state: status.state, notify }),
      fetcher,
    );
    service.start();
    await service.check();
    expect(service.status()).toMatchObject({
      state: "available",
      currentVersion: APP_VERSION,
      release: {
        version: "8.8.8",
        downloadUrl:
          "https://github.com/SkyH1aa/MingshenHarness/releases/download/v8.8.8/MingshenHarness-8.8.8-x64.zip",
      },
    });
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      "https://api.github.com/repos/SkyH1aa/MingshenHarness/releases/latest",
    );
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(events.filter((e) => e.notify)).toHaveLength(1);
    fetcher.mockResolvedValueOnce(new Response("failed", { status: 503 }));
    expect((await service.check()).error).toContain("503");
    service.stop();
  });
  it("returns current without notifying when the installed version is latest", async () => {
    const emit = vi.fn();
    const service = new UpdateService(
      emit,
      vi.fn(async () => Response.json(githubRelease(APP_VERSION))),
    );
    expect((await service.check()).state).toBe("current");
    expect(emit.mock.calls.every(([, notify]) => !notify)).toBe(true);
  });
});

describe("Managed update policy boundaries", () => {
  it("keeps automatic checks unapproved and gates the v2 and legacy requests separately", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response("missing", { status: 404 }))
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json([]));
    const policy = policyHarness();
    const service = new UpdateService(
      () => undefined,
      fetcher,
      undefined,
      policy.service,
      "1.3.92",
    );
    services.push(service);

    expect((await service.check()).state).toBe("current");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(policy.assertCapability.mock.calls).toEqual([
      ["network.request", { approved: false }],
      ["network.request", { approved: false }],
    ]);

    expect((await service.check({ approved: true })).state).toBe("current");
    expect(policy.assertCapability).toHaveBeenLastCalledWith("network.request", {
      approved: true,
    });
  });

  it("does not silently approve an automatic check that policy marks as ask", async () => {
    const fetcher = vi.fn(async () => Response.json(githubRelease("1.4.03")));
    const policy = policyHarness();
    policy.assertCapability.mockImplementation(
      (capability: string, options?: { approved?: boolean }) => {
        if (capability === "network.request" && options?.approved !== true)
          throw new Error("POLICY_APPROVAL_REQUIRED");
      },
    );
    const service = new UpdateService(() => undefined, fetcher, undefined, policy.service);
    services.push(service);

    service.start();
    expect(await service.check()).toMatchObject({
      state: "error",
      error: "POLICY_APPROVAL_REQUIRED",
    });
    expect(fetcher).not.toHaveBeenCalled();
    service.stop();

    expect((await service.check({ approved: true })).state).toBe("available");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rechecks download network policy immediately before the package fetch", async () => {
    const root = await temporaryDirectory();
    const releaseFetcher = vi.fn(async () =>
      Response.json(githubRelease("1.4.03", {}, { size: 1 })),
    );
    const packageFetcher = vi.fn();
    const policy = policyHarness();
    let approvedNetworkChecks = 0;
    policy.assertCapability.mockImplementation(
      (capability: string, options?: { approved?: boolean }) => {
        if (capability !== "network.request") return;
        if (options?.approved !== true) throw new Error("POLICY_APPROVAL_REQUIRED");
        approvedNetworkChecks += 1;
        if (approvedNetworkChecks === 3) throw new Error("POLICY_INVALID");
      },
    );
    const service = new UpdateService(
      () => undefined,
      releaseFetcher,
      {
        cacheDirectory: root,
        fetchPackage: packageFetcher,
        activeTasks: () => 0,
        handoff: vi.fn(async () => true),
      },
      policy.service,
    );
    services.push(service);

    await service.check({ approved: true });
    await expect(service.download()).rejects.toThrow("POLICY_APPROVAL_REQUIRED");
    expect(packageFetcher).not.toHaveBeenCalled();
    await service.download({ approved: true });
    await vi.waitFor(() =>
      expect(service.status()).toMatchObject({ state: "error", error: "POLICY_INVALID" }),
    );
    expect(packageFetcher).not.toHaveBeenCalled();
  });

  it("bridges a 1.3.92 client to the SQL-published 1.4.00 package", async () => {
    const legacy = [
      {
        version: "1.4.00",
        download_page_url:
          "https://github.com/SkyH1aa/MingshenHarness/releases/download/v1.4.00/MingshenHarness-1.4.00-x64.zip",
        published_at: "2026-12-07T00:00:00Z",
        package_format: "zip",
        package_sha256: "b".repeat(64),
        package_size: 1234,
      },
    ];
    const fetcher = vi.fn(async () => Response.json(legacy));
    const service = new UpdateService(() => undefined, fetcher, undefined, undefined, "1.3.92");
    services.push(service);

    expect(await service.check()).toMatchObject({
      state: "available",
      currentVersion: "1.3.92",
      release: { version: "1.4.00", packageSize: 1234, packageSha256: "b".repeat(64) },
    });
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining("mingshen_get_latest_release_v2"),
      expect.anything(),
    );
  });

  it.each(["1.4.00", "1.4.01", "1.4.02"])(
    "uses only GitHub Releases for client %s",
    async (installed) => {
      const fetcher = vi.fn(async () => Response.json(githubRelease("1.4.03")));
      const service = new UpdateService(() => undefined, fetcher, undefined, undefined, installed);
      services.push(service);

      expect((await service.check()).release?.version).toBe("1.4.03");
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledWith(
        "https://api.github.com/repos/SkyH1aa/MingshenHarness/releases/latest",
        expect.anything(),
      );
    },
  );

  it.each([404, 429, 503])(
    "does not fall back to SQL when GitHub returns HTTP %s",
    async (status) => {
      const fetcher = vi.fn(async () => new Response("unavailable", { status }));
      const service = new UpdateService(() => undefined, fetcher, undefined, undefined, "1.4.00");
      services.push(service);

      expect((await service.check()).error).toContain(String(status));
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledWith(
        "https://api.github.com/repos/SkyH1aa/MingshenHarness/releases/latest",
        expect.anything(),
      );
    },
  );

  it("carries explicit install approval through the waiting-for-idle flow", async () => {
    let active = 1;
    const policy = policyHarness();
    const { service, installer, handoff } = await preparedInstaller(policy.service, () => active);

    await service.install({ approved: true });
    expect(policy.assertCapability).not.toHaveBeenCalledWith("command.execute", expect.anything());

    active = 0;
    await service.install();
    expect(policy.assertCapability).toHaveBeenCalledWith("command.execute", { approved: true });
    expect(handoff).toHaveBeenCalledOnce();
    expect(handoff).toHaveBeenCalledWith(installer, { approved: true });
  });

  it("rechecks command policy for the scheduled handoff and cannot bypass deny or invalid state", async () => {
    let active = 1;
    let policyBlocked = false;
    const policy = policyHarness();
    policy.assertCapability.mockImplementation((capability: string) => {
      if (capability === "command.execute" && policyBlocked) throw new Error("POLICY_INVALID");
    });
    const { service, handoff } = await preparedInstaller(policy.service, () => active);

    await service.install({ approved: true });
    expect(policy.assertCapability).not.toHaveBeenCalledWith("command.execute", expect.anything());

    active = 0;
    policyBlocked = true;
    await service.install();
    expect(policy.assertCapability).toHaveBeenCalledWith("command.execute", { approved: true });
    expect(handoff).not.toHaveBeenCalled();
    expect(service.status()).toMatchObject({ state: "error", error: "POLICY_INVALID" });
  });
});
