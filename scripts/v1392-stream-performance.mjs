import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { verifyExperimentalExecutable } from "./experimental-executable.mjs";

const root = resolve(".");
const require = createRequire(import.meta.url);
const buildArtifacts = require("./build-experimental-runtime.cjs");
const buildId = process.env.MSH_1392_BUILD_ID;
const expectedHtmlSha256 = process.env.MSH_1392_HTML_SHA256;
const style = process.env.MSH_1392_STREAM_STYLE ?? "orbit";
const cpuThrottleSetting = process.env.MSH_1392_STREAM_CPU_THROTTLE ?? "1";
assert.ok(["1", "4"].includes(cpuThrottleSetting), "MSH_1392_STREAM_CPU_THROTTLE must be exactly 1 or 4");
const cpuThrottleRate = Number(cpuThrottleSetting);
assert.match(buildId ?? "", /^[a-f0-9-]{36}$/i, "An explicit parent-approved build ID is required");
assert.match(expectedHtmlSha256 ?? "", /^[a-f0-9]{64}$/, "The approved HTML SHA-256 is required");
assert.ok(["simple", "orbit", "liangyi", "meizi"].includes(style), "The stream benchmark requires a known interface style");
const reviewDirectory = resolve(".impeccable/review");
const receiptPath = resolve(reviewDirectory, "experimental-build-attempts", `${buildId}.json`);
const receiptBytes = await readFile(receiptPath);
const claimedReceipt = JSON.parse(receiptBytes.toString("utf8"));
const version = JSON.parse(await readFile("package.json", "utf8")).version;
assert.equal(version, "1.4.00");
assert.equal(claimedReceipt.id, buildId);
assert.equal(resolve(claimedReceipt.root).toLowerCase(), root.toLowerCase());
assert.equal(claimedReceipt.version, version);
const buildAttempt = {
  id: buildId,
  root,
  receiptPath,
  startedAt: claimedReceipt.startedAt,
  version,
};
const receipt = buildArtifacts.verifyBuildAttempt(root, buildAttempt);
assert.equal(receipt.source, buildArtifacts.RECEIPT_SOURCE);
assert.equal(receipt.artifactRoot, buildArtifacts.ARTIFACT_ROOT);
assert.deepEqual(receipt.requiredArtifacts, buildArtifacts.requiredArtifacts);
assert.equal(receipt.artifacts.find(artifact => artifact.file === "renderer/index.html")?.sha256, expectedHtmlSha256);
assert.equal(receipt.artifactCount, receipt.artifacts.length);
assert.ok(Number.isFinite(Date.parse(receipt.completedAt)));
const runtimeBefore = verifyExperimentalExecutable();

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const sourcePath = resolve("scripts/v1391-stream-isolation-performance-smoke.mjs");
const streamSource = await readFile(sourcePath);
const adapterPaths = ["scripts/v1392-stream-performance.mjs", "scripts/stream-background-observation.mjs", "scripts/stream-solid-background-observation.mjs"];
const adapters = await Promise.all(adapterPaths.map(async (path) => ({ path: resolve(path), bytes: await readFile(path) })));
const verifyBuild = async () => {
  assert.deepEqual(await readFile(receiptPath), receiptBytes, "The approved build receipt changed");
  assert.deepEqual(buildArtifacts.verifyBuildAttempt(root, buildAttempt), receipt,
    "The complete desktop build artifact manifest changed");
  assert.equal(sha256(await readFile("apps/desktop/out/renderer/index.html")), expectedHtmlSha256,
    "The current out HTML differs from the approved experiment");
  assert.deepEqual(await readFile(sourcePath), streamSource, "The original benchmark changed during this run");
  for (const adapter of adapters) assert.deepEqual(await readFile(adapter.path), adapter.bytes, "A benchmark adapter changed during this run: " + adapter.path);
};
await verifyBuild();
await mkdir(reviewDirectory, { recursive: true });
const before = new Set(await readdir(reviewDirectory));
const startedAt = new Date().toISOString();
process.env.MSH_STREAM_INTERFACE_STYLE = style;
process.env.MSH_STREAM_CPU_THROTTLE = cpuThrottleSetting;
process.env.MSH_STREAM_PROFILE = "0";
process.env.MSH_STREAM_TRACE = "0";
process.env.MSH_STREAM_RETAIN_FIXTURE = "1";
console.log(JSON.stringify({ stage: "approved-performance-build", buildId, expectedHtmlSha256, style, cpuThrottleRate }));
let failure = null;
let benchmarkResult = null;
let benchmarkReceipt = null;
let runtimeAtExit = null;
try {
  await import("./v1391-stream-isolation-performance-smoke.mjs");
  const created = (await readdir(reviewDirectory)).filter((name) =>
    !before.has(name) && name.startsWith(`v1391-stream-isolation-${style}-${cpuThrottleRate}x-`));
  assert.equal(created.length, 1, "This benchmark must create exactly one owned evidence folder");
  benchmarkReceipt = resolve(reviewDirectory, created[0], "result.json");
  benchmarkResult = JSON.parse(await readFile(benchmarkReceipt, "utf8"));
  assert.equal(benchmarkResult.version, version);
  assert.equal(benchmarkResult.interfaceStyle, style);
  assert.equal(benchmarkResult.cpuThrottleRate, cpuThrottleRate);
  assert.equal(benchmarkResult.success, true, benchmarkResult.failure ?? "The original benchmark failed");
  assert.equal(benchmarkResult.outcome?.code, 0, "The owned Electron must exit naturally");
  assert.equal(benchmarkResult.cleanup, "retained-requested");
  assert.equal(benchmarkResult.buildObservation?.before?.index?.sha256, expectedHtmlSha256);
  assert.equal(benchmarkResult.buildObservation?.after?.unchanged, true);
  assert.deepEqual(benchmarkResult.runtimeErrors, []);
  assert.deepEqual(benchmarkResult.fixtureErrors, []);
} catch (cause) {
  failure = String(cause.stack || cause);
  process.exitCode = 1;
} finally {
  try { await verifyBuild(); }
  catch (cause) { failure ??= String(cause.stack || cause); process.exitCode = 1; }
  try {
    runtimeAtExit = verifyExperimentalExecutable();
    assert.equal(runtimeAtExit.fingerprint, runtimeBefore.fingerprint);
    assert.equal(runtimeAtExit.executableHash, runtimeBefore.executableHash);
  } catch (cause) { failure ??= String(cause.stack || cause); process.exitCode = 1; }
  const report = {
    version, startedAt, finishedAt: new Date().toISOString(), buildId, expectedHtmlSha256,
    style, cpuThrottleRate, source: { path: sourcePath, sha256: sha256(streamSource) },
    adapters: adapters.map(({ path, bytes }) => ({ path, sha256: sha256(bytes) })),
    buildManifest: { manifestHash: receipt.manifestHash, artifactCount: receipt.artifactCount, totalBytes: receipt.totalBytes },
    runtimeFingerprint: { before: runtimeBefore, atExit: runtimeAtExit },
    benchmarkReceipt, passed: failure === null && !process.exitCode, failure,
    fixture: benchmarkResult?.fixture ?? null,
    measurements: benchmarkResult?.measurements ?? null,
    boundaries: [
      "The existing real Electron/SSE benchmark is shared. Original simple/orbit background paths, 6,000 historical messages, 270 SSE chunks, 12 real input samples and performance gates are preserved; a bounded solid-background observer supplies the new styles. Its v1391 filename is historical, not the tested product version.",
      "The process must be started by the private desktop launcher; this wrapper neither builds nor changes the input desktop.",
      "Synthetic fixtures are intentionally retained as private evidence. No normal user profile, real provider credentials, release package or installation is used.",
      "Existing individual/sustained blocking thresholds are unchanged. Actual timing distributions must be reported; threshold passage is not proof of zero frame drops.",
      cpuThrottleRate === 1
        ? "This is the actual current host at CDP CPU rate 1. Timings are specific to this measured device, build, theme and synthetic fixture, not every user's hardware or workspace."
        : "CDP CPU rate 4 simulates constrained renderer throughput on the current host; it is not a physical low-end-machine measurement and does not throttle every GPU, I/O or main-process workload. Original thresholds are unchanged.",
      "Each result applies only to its recorded style/rate. Solid results continuously reject decorative background mounts and include natural day/night material checks; controls and unrelated pages still require the separate real UI acceptance.",
    ],
  };
  const output = resolve(reviewDirectory, `v1392-stream-${style}-${cpuThrottleRate}x-${Date.now()}.json`);
  await writeFile(output, JSON.stringify(report, null, 2));
  console.log(`Performance binding receipt: ${output}`);
  if (failure) console.error(failure);
}
