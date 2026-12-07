import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  acceptancePointer,
  assertAcceptanceCandidate,
  assertAcceptanceEvidence,
  assertAcceptancePointer,
  formatAcceptanceMatrix,
  parseExperimentalCheckOutput,
} from "./v1400-desktop-acceptance-lib.mjs";

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const buildArtifacts = require("./build-experimental-runtime.cjs");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const usage = `Mingshen Harness 1.4.00 desktop acceptance

Usage:
  node scripts/v1400-desktop-acceptance.mjs --run-after-root-clearance

The runner invokes the root check, asks the root command to build and naturally
launch the current experimental application, attaches the full unfiltered
16-cell desktop smoke to that exact process, and commits a success pointer only
after every Goal, performance, build and exit receipt agrees.
--run-after-root-clearance is mandatory because the fixture claims the single
desktop acceptance slot.

Options:
  --help        Print this help without building or launching Electron.
`;

function parseArguments(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  if (argv.includes("--skip-goal"))
    throw new Error("--skip-goal is not permitted: complete acceptance requires Goal verification");
  const unknown = argv.filter((value) => value !== "--run-after-root-clearance");
  if (unknown.length) throw new Error(`Unknown argument: ${unknown.join(", ")}`);
  if (!argv.includes("--run-after-root-clearance"))
    throw new Error("Missing --run-after-root-clearance");
  return { help: false };
}

function commandShell() {
  return process.env.ComSpec || process.env.COMSPEC || "cmd.exe";
}

function run(command, args, options = {}) {
  return exec(command, args, {
    cwd: root,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
}

function startStreaming(label, command, args, env) {
  const child = spawn(command, args, {
    cwd: root,
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
    process.stdout.write(chunk);
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
    process.stderr.write(chunk);
  });
  const handle = {
    label,
    child,
    completed: null,
    completion: null,
  };
  handle.completion = new Promise((done, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      handle.completed = { label, code, signal, stdout, stderr };
      done(handle.completed);
    });
  });
  return handle;
}

async function terminateTree(handle) {
  if (!handle?.child?.pid || handle.completed) return;
  try {
    await run("taskkill.exe", ["/PID", String(handle.child.pid), "/T", "/F"]);
  } catch {}
}

async function waitForPath(path, handles, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) return;
    const completed = handles.find((handle) => handle?.completed)?.completed;
    if (completed) {
      throw new Error(
        `${completed.label} exited before writing ${path}: ${JSON.stringify({
          code: completed.code,
          signal: completed.signal,
          stderr: completed.stderr.slice(-4000),
        })}`,
      );
    }
    await new Promise((done) => setTimeout(done, 120));
  }
  throw new Error(`Timed out waiting for ${path}`);
}

async function writeJsonOnce(path, value) {
  if (!isAbsolute(path)) throw new Error(`Receipt path must be absolute: ${path}`);
  if (existsSync(path)) throw new Error(`Refusing to overwrite an existing receipt: ${path}`);
  const temporary = join(dirname(path), `.${randomUUID()}.tmp`);
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
  try {
    await writeFile(path, await readFile(temporary), { flag: "wx" });
  } finally {
    await rm(temporary, { force: true });
  }
}

async function replaceJson(path, value) {
  await rm(path, { force: true });
  await writeJsonOnce(path, value);
}

function selectionAttempt(selection, receipt) {
  return {
    id: selection.buildId,
    root,
    receiptPath: resolve(selection.receiptPath),
    startedAt: receipt.startedAt,
    version: "1.4.00",
  };
}

async function verifyRootArtifacts({
  candidate,
  selectionPath,
  manifestPath,
  exitPath,
}) {
  const selection = JSON.parse(await readFile(selectionPath, "utf8"));
  assert.equal(selection.schemaVersion, 1);
  assert.equal(selection.source, "experimental-build-selection");
  assert.match(selection.buildId ?? "", /^[a-f0-9-]{36}$/i);
  assert.ok(isAbsolute(selection.receiptPath));
  const claimedReceipt = JSON.parse(await readFile(selection.receiptPath, "utf8"));
  const attempt = selectionAttempt(selection, claimedReceipt);
  const receipt = buildArtifacts.verifyBuildAttempt(root, attempt);
  const rendererIndex = receipt.artifacts.find((artifact) => artifact.file === "renderer/index.html");
  assert.match(rendererIndex?.sha256 ?? "", /^[a-f0-9]{64}$/);
  assert.equal(selection.manifestHash, receipt.manifestHash);
  assert.equal(selection.rendererIndexSha256, rendererIndex.sha256);
  assert.equal(candidate.build?.receipt?.id, receipt.id);
  assert.equal(candidate.build?.receipt?.manifestHash, receipt.manifestHash);
  assert.equal(candidate.build?.renderer?.index?.sha256, rendererIndex.sha256);

  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.source, "run-experimental-acceptance-manifest");
  assert.equal(manifest.success, true);
  assert.equal(manifest.build.id, receipt.id);
  assert.equal(manifest.build.manifestHash, receipt.manifestHash);
  assert.equal(manifest.build.rendererIndexSha256, rendererIndex.sha256);
  assert.equal(candidate.rootLaunch?.pid, manifest.pid);
  assert.equal(resolve(candidate.rootLaunch?.launchManifestPath).toLowerCase(), resolve(manifestPath).toLowerCase());
  assert.equal(resolve(candidate.rootLaunch?.launchExitPath).toLowerCase(), resolve(exitPath).toLowerCase());
  assert.equal(candidate.rootLaunch?.buildPointerPath, selectionPath);

  const launchExit = JSON.parse(await readFile(exitPath, "utf8"));
  assert.equal(launchExit.schemaVersion, 1);
  assert.equal(launchExit.source, "run-experimental-acceptance-exit");
  assert.equal(launchExit.success, true);
  assert.equal(launchExit.natural, true);
  assert.equal(launchExit.pid, manifest.pid);
  assert.equal(launchExit.outcome.code, 0);
  assert.equal(launchExit.outcome.signal, null);
  assert.equal(launchExit.outcome.natural, true);

  return { selection, attempt, receipt, rendererIndex, manifest, launchExit };
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(usage);
    return;
  }
  assert.equal(process.platform, "win32", "Desktop acceptance is Windows-only");
  const version = JSON.parse(await readFile(join(root, "package.json"), "utf8")).version;
  assert.equal(version, "1.4.00");

  const label = new Date().toISOString().replace(/[:.]/g, "-");
  const evidence = join(
    root,
    ".impeccable",
    "review",
    `v1400-desktop-acceptance-${label}-${randomUUID().slice(0, 8)}`,
  );
  await mkdir(evidence, { recursive: false });
  const resultPath = join(evidence, "result.json");
  const candidatePath = join(evidence, "v1400-acceptance-candidate.json");
  const candidatePointerPath = join(evidence, "candidate-pointer.json");
  const finalAcceptancePath = join(evidence, "v1400-acceptance.json");
  const pointerPath = join(evidence, "acceptance-pointer.json");
  const buildSelectionPath = join(evidence, "root-build-selection.json");
  const launchRequestPath = join(evidence, "root-launch-request.json");
  const launchManifestPath = join(evidence, "root-launch-manifest.json");
  const launchExitPath = join(evidence, "root-launch-exit.json");
  const desktopEvidence = join(evidence, "desktop-smoke");

  await writeJsonOnce(pointerPath, {
    schemaVersion: 1,
    success: false,
    status: "running",
    acceptancePath: null,
    startedAt: new Date().toISOString(),
  });

  const result = {
    schemaVersion: 1,
    version,
    success: false,
    startedAt: new Date().toISOString(),
    evidence,
    root,
    goalRequested: true,
    rootChain: null,
    build: null,
    smoke: null,
    acceptance: null,
  };
  const handles = [];
  let smokeHandle;
  let rootHandle;
  let finalWritten = false;
  try {
    const check = await run(commandShell(), ["/d", "/s", "/c", "run-experimental.cmd", "--check"]);
    const toolchain = parseExperimentalCheckOutput(check.stdout);
    const checkReceipt = {
      command: "run-experimental.cmd --check",
      exit: { code: 0, signal: null },
      toolchain,
      stdout: check.stdout.trim(),
    };
    result.toolchain = toolchain;

    const smokeEnv = { ...process.env };
    for (const name of [
      "MSH_EXPERIMENTAL_BUILD_ID",
      "MSH_EXPERIMENTAL_BUILD_PATH",
      "MSH_1400_UNRECEIPTED_SOURCE",
      "MSH_1400_ACCEPTANCE_POINTER",
      "MSH_1400_CANDIDATE_PATH",
      "MSH_1400_CANDIDATE_POINTER",
      "MSH_1400_DESKTOP_EVIDENCE",
      "MSH_1400_ROOT_BUILD_SELECTION",
      "MSH_1400_ROOT_LAUNCH_REQUEST",
      "MSH_1400_ROOT_LAUNCH_MANIFEST",
      "MSH_1400_ROOT_LAUNCH_EXIT",
      "MSH_1392_BUILD_ID",
      "MSH_1392_HTML_SHA256",
      "MSH_1392_DESKTOP_RESUME_RECEIPT",
      "MSH_1392_STYLE_FILTER",
      "MSH_SMOKE_PACKAGED_EXE",
    ]) delete smokeEnv[name];
    Object.assign(smokeEnv, {
      MSH_1400_DESKTOP_ACCEPTANCE: "1",
      MSH_1400_GOAL_FIXTURE: "1",
      MSH_1400_CANDIDATE_PATH: candidatePath,
      MSH_1400_CANDIDATE_POINTER: candidatePointerPath,
      MSH_1400_DESKTOP_EVIDENCE: desktopEvidence,
      MSH_1400_ROOT_BUILD_SELECTION: buildSelectionPath,
      MSH_1400_ROOT_LAUNCH_REQUEST: launchRequestPath,
      MSH_1400_ROOT_LAUNCH_MANIFEST: launchManifestPath,
      MSH_1400_ROOT_LAUNCH_EXIT: launchExitPath,
      MSH_1392_DESKTOP_STAGE: "all",
    });
    smokeHandle = startStreaming(
      "desktop smoke",
      process.execPath,
      [join(root, "scripts", "v1392-desktop-smoke.mjs"), "--run-after-root-clearance"],
      smokeEnv,
    );
    handles.push(smokeHandle);
    await waitForPath(launchRequestPath, handles, 120_000);

    const rootAcceptanceEnv = { ...process.env };
    for (const name of [
      "MSH_EXPERIMENTAL_BUILD_ID",
      "MSH_EXPERIMENTAL_BUILD_PATH",
      "MSH_1400_UNRECEIPTED_SOURCE",
      "MSH_1392_BUILD_ID",
      "MSH_1392_HTML_SHA256",
      "MSH_1392_DESKTOP_RESUME_RECEIPT",
      "MSH_1392_STYLE_FILTER",
      "MSH_SMOKE_PACKAGED_EXE",
    ]) delete rootAcceptanceEnv[name];
    Object.assign(rootAcceptanceEnv, {
      MSH_1400_ROOT_BUILD_SELECTION: buildSelectionPath,
      MSH_1400_ROOT_LAUNCH_REQUEST: launchRequestPath,
      MSH_1400_ROOT_LAUNCH_MANIFEST: launchManifestPath,
      MSH_1400_ROOT_LAUNCH_EXIT: launchExitPath,
    });
    rootHandle = startStreaming(
      "root acceptance",
      commandShell(),
      ["/d", "/s", "/c", "run-experimental.cmd", "--acceptance"],
      rootAcceptanceEnv,
    );
    handles.push(rootHandle);

    const first = await Promise.race([
      rootHandle.completion.then((outcome) => ({ kind: "root", outcome })),
      smokeHandle.completion.then((outcome) => ({ kind: "smoke", outcome })),
    ]);
    if (first.outcome.code !== 0 || first.outcome.signal !== null) {
      if (first.kind === "root") await terminateTree(smokeHandle);
      else await terminateTree(rootHandle);
    }
    const [rootOutcome, smokeOutcome] = await Promise.all([
      rootHandle.completion,
      smokeHandle.completion,
    ]);
    result.smoke = {
      exit: { code: smokeOutcome.code, signal: smokeOutcome.signal },
      stdoutTail: smokeOutcome.stdout.slice(-8000),
      stderrTail: smokeOutcome.stderr.slice(-8000),
    };
    assert.deepEqual(
      { code: rootOutcome.code, signal: rootOutcome.signal },
      { code: 0, signal: null },
      `Root acceptance failed: ${rootOutcome.stderr.slice(-8000)}`,
    );
    assert.deepEqual(
      { code: smokeOutcome.code, signal: smokeOutcome.signal },
      { code: 0, signal: null },
      `Desktop smoke failed: ${smokeOutcome.stderr.slice(-8000)}`,
    );

    const candidate = JSON.parse(await readFile(candidatePath, "utf8"));
    const candidateValidation = assertAcceptanceCandidate(candidate, {
      requireBuildReceipt: true,
      requireRootLaunch: true,
    });
    assert.equal(formatAcceptanceMatrix(candidateValidation.matrix), "16/16");
    const verified = await verifyRootArtifacts({
      candidate,
      selectionPath: buildSelectionPath,
      manifestPath: launchManifestPath,
      exitPath: launchExitPath,
    });
    const rootChain = {
      success: true,
      entry: "run-experimental.cmd",
      check: checkReceipt,
      buildLaunch: {
        command: "run-experimental.cmd --acceptance",
        exit: { code: rootOutcome.code, signal: rootOutcome.signal },
        build: {
          id: verified.receipt.id,
          receiptPath: verified.attempt.receiptPath,
          manifestHash: verified.receipt.manifestHash,
          rendererIndexSha256: verified.rendererIndex.sha256,
        },
        launch: {
          pid: verified.manifest.pid,
          manifestPath: launchManifestPath,
          exitPath: launchExitPath,
          outcome: {
            code: verified.launchExit.outcome.code,
            signal: verified.launchExit.outcome.signal,
            natural: verified.launchExit.outcome.natural,
          },
        },
      },
    };
    const finalArtifact = {
      ...candidate,
      success: true,
      status: "completed",
      smokePassed: true,
      completedAt: new Date().toISOString(),
      rootChain,
      validation: null,
    };
    const finalValidation = assertAcceptanceEvidence(finalArtifact, {
      requireBuildReceipt: true,
      requireRootLaunch: true,
      requireRootChain: true,
    });
    assert.equal(finalValidation.goalPassed, true, "Goal verification was not proven");
    const verifiedAfterExit = buildArtifacts.verifyBuildAttempt(root, verified.attempt);
    assert.equal(verifiedAfterExit.manifestHash, verified.receipt.manifestHash);
    await writeJsonOnce(finalAcceptancePath, finalArtifact);
    finalWritten = true;
    const pointer = acceptancePointer({
      candidatePath: finalAcceptancePath,
      candidate: finalArtifact,
      validation: finalValidation,
      rootChain,
    });
    await replaceJson(pointerPath, assertAcceptancePointer(pointer));
    result.rootChain = rootChain;
    result.build = {
      id: verified.receipt.id,
      receiptPath: verified.attempt.receiptPath,
      manifestHash: verified.receipt.manifestHash,
      artifactCount: verified.receipt.artifactCount,
      rendererIndexSha256: verified.rendererIndex.sha256,
      verifiedAfterExit: {
        manifestHash: verifiedAfterExit.manifestHash,
        completedAt: verifiedAfterExit.completedAt,
      },
    };
    result.acceptance = {
      path: finalAcceptancePath,
      pointerPath,
      matrix: formatAcceptanceMatrix(finalValidation.matrix),
      goalStatus: finalArtifact.goal.status,
      goalPassed: finalValidation.goalPassed,
      naturalExit: verified.launchExit.outcome,
    };
    result.success = true;
  } catch (cause) {
    result.failure = String(cause?.stack ?? cause);
    await rm(pointerPath, { force: true });
    await rm(finalAcceptancePath, { force: true });
    finalWritten = false;
    await replaceJson(pointerPath, {
      schemaVersion: 1,
      success: false,
      status: "failed",
      acceptancePath: null,
      failure: result.failure.split("\n")[0],
      completedAt: new Date().toISOString(),
    });
  } finally {
    for (const handle of handles) if (!handle.completed) await terminateTree(handle);
    result.completedAt = new Date().toISOString();
    await replaceJson(resultPath, result);
    console.log(JSON.stringify({
      success: result.success,
      evidence,
      result: resultPath,
      finalAcceptance: finalWritten ? finalAcceptancePath : null,
      matrix: result.acceptance?.matrix ?? null,
      goalPassed: result.acceptance?.goalPassed ?? false,
      failure: result.failure?.split("\n")[0] ?? null,
    }, null, 2));
    if (!result.success) process.exitCode = 1;
  }
}

try {
  await main();
} catch (cause) {
  console.error(String(cause?.stack ?? cause));
  process.exitCode = 1;
}
