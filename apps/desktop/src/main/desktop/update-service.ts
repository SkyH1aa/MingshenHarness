import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ReleaseMetadata, UpdateStatus } from "../../shared/desktop";
import { APP_VERSION } from "../../shared/release";
import { recordRuntimeError } from "../diagnostics/runtime-log";
import type { ManagedPolicyService } from "../policy/managed-policy-service";
import {
  extractUpdateInstaller,
  fetchUpdateArchive,
  MAX_UPDATE_BYTES,
  sha256File,
} from "./update-package";

const RELEASE_RPC =
  "https://jgezpvmlnhycxslqbwcx.supabase.co/rest/v1/rpc/mingshen_get_latest_release";
const ZIP_RELEASE_RPC = `${RELEASE_RPC}_v2`;
const GITHUB_LATEST_RELEASE =
  "https://api.github.com/repos/SkyH1aa/MingshenHarness/releases/latest";
const GITHUB_RELEASE_DOWNLOAD_PREFIX = "/skyh1aa/mingshenharness/releases/download/";
const PUBLIC_KEY = "sb_publishable_B29ClgwZagW32Ow5x6VdKQ_IL65F7dl";
const PERIOD = 24 * 60 * 60 * 1000;
const MAX_RELEASE_JSON_BYTES = 512 * 1024;
const UPDATE_ZIP_NAME = /^MingshenHarness-(\d{1,3}\.\d{1,3}\.\d{1,3})-x64\.zip$/;

async function readBoundedResponse(
  response: Response,
  limit: number,
  label: string,
): Promise<string> {
  const contentLength = response.headers.get("content-length");
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > limit) {
    await response.body?.cancel();
    throw new Error(`${label} exceeds the ${limit}-byte limit.`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error(`${label} response is empty.`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error(`${label} exceeds the ${limit}-byte limit.`);
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function parseVersion(version: string): number[] {
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version))
    throw new Error("Invalid release version (expected x.x.x, up to three digits per part).");
  return version.split(".").map(Number);
}
export function isVersionAtLeast(candidate: string, minimum: string): boolean {
  const current = parseVersion(candidate);
  const floor = parseVersion(minimum);
  for (let i = 0; i < 3; i++)
    if (current[i] !== floor[i]) return (current[i] ?? 0) > (floor[i] ?? 0);
  return true;
}
export function usesGitHubReleases(version: string): boolean {
  return isVersionAtLeast(version, "1.4.00");
}
export function isNewerVersion(candidate: string, installed: string): boolean {
  const next = parseVersion(candidate);
  const current = parseVersion(installed);
  for (let i = 0; i < 3; i++) if (next[i] !== current[i]) return (next[i] ?? 0) > (current[i] ?? 0);
  return false;
}
export function parseRelease(input: unknown): ReleaseMetadata | null {
  if (!Array.isArray(input) || input.length > 1)
    throw new Error("Release endpoint must return at most the latest release.");
  if (!input.length) return null;
  const item = input[0] as Record<string, unknown>;
  if (
    !item ||
    typeof item.version !== "string" ||
    typeof item.download_page_url !== "string" ||
    typeof item.published_at !== "string"
  )
    throw new Error("Invalid release metadata.");
  parseVersion(item.version);
  const url = new URL(item.download_page_url);
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("Update links must use HTTPS without credentials.");
  if (!Number.isFinite(Date.parse(item.published_at))) throw new Error("Invalid release date.");
  const format = item.package_format ?? (/\.zip$/i.test(url.pathname) ? "zip" : "page");
  if (format !== "zip" && format !== "page") throw new Error("Invalid update package format.");
  const hash = item.package_sha256 ?? null;
  if (hash !== null && (typeof hash !== "string" || !/^[a-f0-9]{64}$/i.test(hash)))
    throw new Error("Invalid update ZIP SHA-256.");
  const size = item.package_size ?? null;
  if (
    size !== null &&
    (typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > MAX_UPDATE_BYTES)
  )
    throw new Error("Invalid update package size (maximum 2 GiB).");
  return {
    version: item.version,
    downloadUrl: url.href,
    notes: typeof item.notes === "string" ? item.notes.slice(0, 8000) : "",
    publishedAt: item.published_at,
    packageFormat: format,
    packageSha256: typeof hash === "string" ? hash.toLowerCase() : null,
    packageSize: size as number | null,
  };
}
export function parseGitHubRelease(input: unknown): ReleaseMetadata {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid GitHub release metadata.");
  const release = input as Record<string, unknown>;
  if (release.draft !== false || release.prerelease !== false)
    throw new Error("GitHub update checks require a published stable release.");
  if (
    typeof release.published_at !== "string" ||
    !Number.isFinite(Date.parse(release.published_at))
  )
    throw new Error("Invalid GitHub release date.");
  const tagName = typeof release.tag_name === "string" ? release.tag_name : null;
  const tagVersion = tagName ? /^[vV]?(\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(tagName)?.[1] : null;
  if (!tagVersion) throw new Error("Invalid GitHub release tag.");
  parseVersion(tagVersion);
  if (!Array.isArray(release.assets) || release.assets.length > 200)
    throw new Error("Invalid GitHub release assets.");
  const updates = release.assets.flatMap((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const asset = value as Record<string, unknown>;
    return typeof asset.name === "string" && UPDATE_ZIP_NAME.test(asset.name) ? [asset] : [];
  });
  if (updates.length !== 1)
    throw new Error("GitHub release must contain exactly one version-matched x64 update ZIP.");
  const asset = updates[0];
  if (!asset) throw new Error("GitHub release asset is missing.");
  const assetName = asset.name as string;
  const version = UPDATE_ZIP_NAME.exec(assetName)?.[1];
  if (!version || version !== tagVersion)
    throw new Error("GitHub release tag and update ZIP version do not match.");
  if (asset.state !== "uploaded") throw new Error("GitHub update ZIP is not fully uploaded.");
  if (
    typeof asset.size !== "number" ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > MAX_UPDATE_BYTES
  )
    throw new Error("Invalid GitHub update ZIP size (maximum 2 GiB).");
  if (typeof asset.digest !== "string" || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest))
    throw new Error("GitHub update ZIP must publish a SHA-256 digest.");
  if (typeof asset.browser_download_url !== "string")
    throw new Error("GitHub update ZIP has no download URL.");
  const url = new URL(asset.browser_download_url);
  const releasePath = url.pathname.toLowerCase();
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.origin !== "https://github.com" ||
    !releasePath.startsWith(GITHUB_RELEASE_DOWNLOAD_PREFIX) ||
    releasePath !== `${GITHUB_RELEASE_DOWNLOAD_PREFIX}${tagName}/${assetName}`.toLowerCase() ||
    url.search ||
    url.hash
  )
    throw new Error("Invalid GitHub update ZIP URL.");
  return {
    version,
    downloadUrl: url.href,
    notes: typeof release.body === "string" ? release.body.slice(0, 8000) : "",
    publishedAt: release.published_at,
    packageFormat: "zip",
    packageSha256: asset.digest.slice("sha256:".length).toLowerCase(),
    packageSize: asset.size,
  };
}
export interface UpdateRuntime {
  cacheDirectory: string;
  fetchPackage: typeof fetch;
  activeTasks: () => number;
  handoff: (installer: string, options: { approved: boolean }) => Promise<boolean>;
  validateUrl?: (url: string | URL) => Promise<URL>;
}
interface UpdateActionOptions {
  approved?: boolean;
}
export class UpdateService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private pending: Promise<UpdateStatus> | null = null;
  private lastNotified: string | null = null;
  private operation: Promise<void> | null = null;
  private controller: AbortController | null = null;
  private waitTimer: ReturnType<typeof setInterval> | null = null;
  private cache: string | null = null;
  private installer: { path: string; sha256: string } | null = null;
  private installing = false;
  private canceling = false;
  private stopped = false;
  private pendingApproved = false;
  private preparedUpdateApproved = false;
  private value: UpdateStatus = {
    state: "idle",
    currentVersion: APP_VERSION,
    checkedAt: null,
    release: null,
    error: null,
  };
  constructor(
    private readonly emit: (status: UpdateStatus, notify: boolean) => void,
    private readonly fetcher: typeof fetch = fetch,
    private readonly runtime?: UpdateRuntime,
    private readonly managedPolicy?: ManagedPolicyService,
    private readonly applicationVersion = APP_VERSION,
  ) {
    this.value = { ...this.value, currentVersion: applicationVersion };
  }
  private assertNetwork(operation: string, approved?: boolean): void {
    this.managedPolicy?.assertOperational(operation);
    this.managedPolicy?.assertCapability("network.request", { approved: approved === true });
  }
  private assertCommand(operation: string, approved?: boolean): void {
    this.managedPolicy?.assertOperational(operation);
    this.managedPolicy?.assertCapability("command.execute", { approved: approved === true });
  }
  status(): UpdateStatus {
    return { ...this.value };
  }
  start(): void {
    if (this.timer) return;
    this.stopped = false;
    void this.check();
    this.timer = setInterval(() => void this.check(), PERIOD);
    this.timer.unref?.();
  }
  stop(): void {
    this.stopped = true;
    this.controller?.abort();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.clearWait();
  }
  cancelHandoff(error: string): void {
    if (this.value.state !== "installing") return;
    this.clearWait();
    this.publish({
      state: "ready",
      installWhenIdle: false,
      waitingForTasks: 0,
      error,
    });
  }
  async shutdown(): Promise<void> {
    this.stop();
    await this.operation;
    if (this.value.state !== "installing") await this.cleanCache();
  }
  check(options: UpdateActionOptions = {}): Promise<UpdateStatus> {
    if (this.operation || this.installer || this.canceling || this.value.state === "installing")
      return Promise.resolve(this.status());
    const approved = options.approved === true;
    if (this.pending) {
      if (!approved || this.pendingApproved) return this.pending;
      return this.pending.then((status) =>
        status.state === "error" ? this.check({ approved: true }) : status,
      );
    }
    this.pendingApproved = approved;
    this.pending = this.perform(approved).finally(() => {
      this.pending = null;
      this.pendingApproved = false;
    });
    return this.pending;
  }
  private publish(patch: Partial<UpdateStatus>, notify = false): void {
    this.value = { ...this.value, ...patch };
    this.emit(this.status(), notify);
  }
  async download(options: UpdateActionOptions = {}): Promise<UpdateStatus> {
    if (this.pending) await this.pending;
    if (this.operation || this.installer || this.canceling || this.value.state === "installing")
      return this.status();
    const release = this.value.release;
    if (!this.runtime || !release || !isNewerVersion(release.version, this.applicationVersion))
      throw new Error("No newer release is available for download.");
    if (release.packageFormat !== "zip" || !release.packageSha256)
      throw new Error(
        "Automatic updates require a ZIP direct URL and its SHA-256 in release metadata.",
      );
    const approved = options.approved === true;
    this.assertNetwork("更新下载", approved);
    const controller = new AbortController();
    this.controller = controller;
    this.stopped = false;
    this.preparedUpdateApproved = approved;
    this.publish({
      state: "downloading",
      error: null,
      received: 0,
      total: release.packageSize,
      installWhenIdle: true,
    });
    this.operation = this.acquire(release, controller, approved).finally(() => {
      this.operation = null;
      if (this.controller === controller) this.controller = null;
    });
    // The IPC acknowledges immediately; progress and failures arrive through update events.
    void this.operation.then(() => {
      if (this.value.state === "ready" && this.value.installWhenIdle && !this.stopped)
        void this.install();
    });
    return this.status();
  }
  async cancel(): Promise<UpdateStatus> {
    if (this.value.state === "installing" || this.canceling) return this.status();
    this.canceling = true;
    try {
      this.clearWait();
      this.controller?.abort(new Error("Update canceled by user."));
      this.publish({ installWhenIdle: false, waitingForTasks: 0 });
      await this.operation;
      this.installer = null;
      this.preparedUpdateApproved = false;
      await this.cleanCache();
      this.publish({
        state: this.value.release ? "available" : "idle",
        error: null,
        received: 0,
        total: null,
      });
      return this.status();
    } finally {
      this.canceling = false;
    }
  }
  async install(options: UpdateActionOptions = {}): Promise<UpdateStatus> {
    if (
      !this.installer ||
      !this.runtime ||
      this.installing ||
      this.stopped ||
      this.canceling ||
      this.value.state === "installing"
    )
      return this.status();
    if (options.approved === true) this.preparedUpdateApproved = true;
    const approved = this.preparedUpdateApproved;
    const count = this.runtime.activeTasks();
    this.publish({ state: "ready", waitingForTasks: count, installWhenIdle: true, error: null });
    if (count) {
      if (!this.waitTimer) {
        this.waitTimer = setInterval(() => void this.install(), 1000);
        this.waitTimer.unref?.();
      }
      return this.status();
    }
    this.installing = true;
    this.clearWait();
    const prepared = this.installer;
    try {
      if ((await sha256File(prepared.path)) !== prepared.sha256)
        throw new Error("Prepared update installer was changed; download it again.");
      if (this.installer !== prepared || !this.value.installWhenIdle || this.stopped)
        return this.status();
      this.assertCommand("更新安装器交接", approved);
      // Handoff rechecks idleness synchronously and blocks new runs before quitting.
      const accepted = await this.runtime.handoff(this.installer.path, { approved });
      if (!accepted) {
        if (!this.stopped) {
          this.waitTimer = setInterval(() => void this.install(), 1000);
          this.waitTimer.unref?.();
        }
      } else this.publish({ state: "installing", waitingForTasks: 0 });
    } catch (cause) {
      if (this.installer !== prepared || this.canceling || this.stopped) return this.status();
      recordRuntimeError("updates.install", cause);
      this.publish({
        state: "error",
        error: String(cause instanceof Error ? cause.message : cause),
        installWhenIdle: false,
      });
      this.installer = null;
      this.preparedUpdateApproved = false;
      await this.cleanCache().catch((error) => recordRuntimeError("updates.cleanup", error));
    } finally {
      this.installing = false;
    }
    return this.status();
  }
  private clearWait(): void {
    if (this.waitTimer) clearInterval(this.waitTimer);
    this.waitTimer = null;
  }
  private async cleanCache(): Promise<void> {
    if (!this.cache || !this.runtime) return;
    const root = resolve(this.runtime.cacheDirectory);
    const path = resolve(this.cache);
    const child = relative(root, path);
    if (
      !child ||
      isAbsolute(child) ||
      child.startsWith(`..${sep}`) ||
      child === ".." ||
      resolve(root, child) !== path
    )
      throw new Error("Unsafe update cache cleanup path.");
    await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    this.cache = null;
  }
  private async acquire(
    release: ReleaseMetadata,
    controller: AbortController,
    approved: boolean,
  ): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60 * 1000)]);
    try {
      await this.cleanCache();
      await mkdir(runtime.cacheDirectory, { recursive: true });
      this.cache = await mkdtemp(join(runtime.cacheDirectory, `release-${release.version}-`));
      const archive = join(this.cache, "package.zip");
      this.assertNetwork("更新下载", approved);
      const response = await fetchUpdateArchive(
        release.downloadUrl,
        signal,
        runtime.fetchPackage,
        runtime.validateUrl,
      );
      const length = response.headers.get("content-length");
      const size = length && /^\d+$/.test(length) ? Number(length) : null;
      if (
        size !== null &&
        (size <= 0 ||
          size > MAX_UPDATE_BYTES ||
          (release.packageSize !== null && size !== release.packageSize))
      ) {
        await response.body?.cancel();
        throw new Error("Update download size does not match release metadata or exceeds 2 GiB.");
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Empty update download.");
      const file = await open(archive, "wx", 0o600);
      let received = 0;
      const hash = createHash("sha256");
      let previous = 0;
      try {
        while (true) {
          signal.throwIfAborted();
          const part = await reader.read();
          if (part.done) break;
          received += part.value.byteLength;
          if (
            received > MAX_UPDATE_BYTES ||
            (release.packageSize && received > release.packageSize)
          )
            throw new Error("Update download exceeds the expected size.");
          hash.update(part.value);
          let offset = 0;
          while (offset < part.value.byteLength) {
            const result = await file.write(part.value, offset, part.value.byteLength - offset);
            if (!result.bytesWritten) throw new Error("Unable to save update download.");
            offset += result.bytesWritten;
          }
          if (Date.now() - previous > 250) {
            previous = Date.now();
            this.publish({ received, total: release.packageSize ?? size });
          }
        }
        await file.sync();
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
        await file.close();
      }
      this.publish({ state: "verifying", received, total: release.packageSize ?? size });
      if (
        !received ||
        (release.packageSize && received !== release.packageSize) ||
        (size && received !== size)
      )
        throw new Error("Incomplete update ZIP download.");
      if (hash.digest("hex") !== release.packageSha256)
        throw new Error("Update ZIP SHA-256 mismatch; installation blocked.");
      this.publish({ state: "extracting" });
      const installer = await extractUpdateInstaller(
        archive,
        join(this.cache, `MingshenHarness-${release.version}-x64.exe`),
        release.version,
        signal,
      );
      signal.throwIfAborted();
      this.installer = installer;
      this.publish({ state: "ready", waitingForTasks: runtime.activeTasks(), error: null }, true);
    } catch (cause) {
      this.installer = null;
      this.preparedUpdateApproved = false;
      await this.cleanCache().catch((error) => recordRuntimeError("updates.cleanup", error));
      if (controller.signal.aborted) {
        this.publish({ state: "available", installWhenIdle: false, error: null });
      } else {
        recordRuntimeError("updates.download", cause);
        this.publish(
          {
            state: "error",
            installWhenIdle: false,
            error: cause instanceof Error ? cause.message : String(cause),
          },
          true,
        );
      }
    }
  }
  private async perform(approved: boolean): Promise<UpdateStatus> {
    this.value = { ...this.value, state: "checking", error: null };
    this.emit(this.status(), false);
    try {
      const release = usesGitHubReleases(this.applicationVersion)
        ? await this.fetchLatestGitHubRelease(approved)
        : await this.fetchLatestSqlRelease(approved);
      const available =
        release !== null && isNewerVersion(release.version, this.applicationVersion);
      this.value = {
        currentVersion: this.applicationVersion,
        state: available ? "available" : "current",
        checkedAt: new Date().toISOString(),
        release,
        error: null,
      };
      const notify = available && release.version !== this.lastNotified;
      if (notify) this.lastNotified = release.version;
      this.emit(this.status(), notify);
    } catch (cause) {
      recordRuntimeError("updates.check", cause);
      this.value = {
        ...this.value,
        state: "error",
        checkedAt: new Date().toISOString(),
        error: cause instanceof Error ? cause.message : String(cause),
      };
      this.emit(this.status(), false);
    }
    return this.status();
  }

  private async fetchLatestSqlRelease(approved: boolean): Promise<ReleaseMetadata | null> {
    const request: RequestInit = {
      method: "POST",
      headers: { apikey: PUBLIC_KEY, "Content-Type": "application/json" },
      body: "{}",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    };
    this.assertNetwork("更新检查", approved);
    let response = await this.fetcher(ZIP_RELEASE_RPC, request);
    if (response.status === 404) {
      await response.body?.cancel();
      this.assertNetwork("更新检查（兼容回退）", approved);
      response = await this.fetcher(RELEASE_RPC, request);
    }
    if (!response.ok)
      throw new Error(`Update check: HTTP ${response.status} ${response.statusText}`);
    return parseRelease(
      JSON.parse(await readBoundedResponse(response, 32_768, "Release metadata")),
    );
  }

  private async fetchLatestGitHubRelease(approved: boolean): Promise<ReleaseMetadata> {
    this.assertNetwork("GitHub Releases 更新检查", approved);
    const response = await this.fetcher(GITHUB_LATEST_RELEASE, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `MingshenHarness-Updater/${this.applicationVersion}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok)
      throw new Error(`GitHub update check: HTTP ${response.status} ${response.statusText}`);
    const releaseInput = JSON.parse(
      await readBoundedResponse(response, MAX_RELEASE_JSON_BYTES, "GitHub release metadata"),
    ) as unknown;
    return parseGitHubRelease(releaseInput);
  }
}
