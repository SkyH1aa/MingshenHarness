import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  acceptancePointer,
  acceptanceMatrix,
  ACCEPTANCE_SCHEMA_TABLES,
  ROOT_ACCEPTANCE_EXIT_TIMEOUT_MS,
  assertAcceptanceCandidate,
  acceptanceStylesForRun,
  assertAcceptanceEvidence,
  assertAcceptanceMatrixCoverage,
  assertAcceptancePointer,
  formatAcceptanceMatrix,
  parseExperimentalCheckOutput,
  compareRgba,
  summarizeAppMetrics,
  summarizeDistribution,
  summarizeRgba,
} from "./v1400-desktop-acceptance-lib.mjs";
import { redactDiagnosticPayload } from "./v1392-desktop-fixture.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const hash = (character) => character.repeat(64);

function distribution(count = 120) {
  return {
    count,
    min: count ? 10 : null,
    max: count ? 20 : null,
    mean: count ? 15 : null,
    p50: count ? 15 : null,
    p95: count ? 19 : null,
  };
}

function memoryReceipt() {
  return {
    processes: 3,
    totalWorkingSetKb: 600,
    workingSetKb: distribution(3),
    groups: [],
  };
}

function longTaskReceipt() {
  return { supported: true, entries: [], summary: distribution(0) };
}

function pixelSummary(width, height) {
  return {
    width,
    height,
    channels: 4,
    nonTransparentRatio: 1,
    luminanceRange: 0.5,
    colorBuckets: 12,
  };
}

function completedMatrix() {
  return acceptanceMatrix().map((cell) => {
    const evidence = {
      geometry: {
        viewport: { width: cell.width, height: cell.height },
        body: { scroll: cell.width, client: cell.width },
        boxes: [{ width: 100, left: 10, right: 110, scroll: 100, client: 100 }],
      },
      goalForm: {
        viewport: { width: cell.width, height: cell.height },
        panel: { width: 400, left: 10, right: 410, top: 10, bottom: 400, scroll: 400, client: 400 },
        form: { scroll: 390, client: 390 },
        templates: [true, true, true],
        examples: true,
        command: true,
        text: "Goal contract examples",
      },
      workflow: {
        badges: [{ text: "成功", width: 24 }],
        steps: [{ directChildren: 3 }],
        headers: [{ height: 32 }],
      },
      successRow: { text: "成功", duration: "12ms" },
      screenshot: {
        path: `C:/evidence/${cell.key}.png`,
        bytes: 1024,
        sha256: hash("a"),
        viewport: { width: cell.width, height: cell.height },
        pixelSummary: pixelSummary(cell.width, cell.height),
      },
    };
    return {
      ...cell,
      success: true,
      evidence,
      ...(cell.width === 1440
        ? {
            metrics: {
              frameIntervals: distribution(),
              longTasks: longTaskReceipt(),
              memory: memoryReceipt(),
            },
          }
        : {}),
    };
  });
}

function completedLifecycle(style) {
  return {
    name: "background-lifecycle",
    success: true,
    label: `${style}-matrix-lifecycle`,
    style,
    before: { hidden: false, visibility: "visible" },
    hidden: { hidden: true, visibility: "hidden", state: "economy" },
    shown: { hidden: false, visibility: "visible" },
  };
}

function completedPreview() {
  const capture = { success: true, pixelSummary: pixelSummary(1440, 900) };
  return {
    name: "file-preview-render-scroll",
    success: true,
    markdown: { capture },
    html: { capture },
  };
}

function completedAttachmentEdit() {
  const imageBytes = 1_700_000;
  const imageSha256 = hash("d");
  return {
    name: "attachment-edit-history-and-rewrite",
    success: true,
    before: {
      textAttachmentSeparated: true,
      attachmentCount: 1,
      previewLoadedCount: 1,
      rawPayloadHidden: true,
      editActionEnabled: true,
      retryActionEnabled: true,
      sourceRecordBytes: 2_300_000,
      imageBytes,
      imageSha256,
      legacySizeMismatch: true,
    },
    editor: {
      textMatchesOriginal: true,
      attachmentCount: 1,
      previewLoadedCount: 1,
      retainedNotice: true,
      rawPayloadHidden: true,
      saveActionEnabled: true,
    },
    after: {
      rewrittenVisible: true,
      originalTextAbsent: true,
      textAttachmentSeparated: true,
      attachmentCount: 1,
      previewLoadedCount: 1,
      rawPayloadHidden: true,
      editActionEnabled: true,
      retryActionEnabled: true,
      assistantCompleted: true,
      editorClosed: true,
    },
    negative: {
      jsonVisibleAsText: true,
      attachmentCount: 0,
    },
    request: {
      textMatched: true,
      originalTextAbsent: true,
      inputImageCount: 1,
      imageBytes,
      imageSha256,
      imageSha256Matched: true,
      pngInputImage: true,
    },
  };
}

function completedGoal(ran = true) {
  if (!ran)
    return {
      ran: false,
      status: "skipped",
      reason: "Goal desktop interaction was not explicitly enabled.",
      boundary: "The Goal probe was explicitly skipped and is not a pass.",
    };
  return {
    ran: true,
    status: "passed",
    goalId: "goal-1",
    runId: "run-1",
    state: {
      goalStatus: "delivered",
      decisionStatus: "delivered",
      verification: ["passed"],
    },
  };
}

function completedSubagentLoad(count) {
  const metrics = [
    { type: "Browser", cpu: { percentCPUUsage: 10 }, memory: { workingSetSize: 100 } },
    { type: "Tab", cpu: { percentCPUUsage: 20 }, memory: { workingSetSize: 200 } },
  ];
  return {
    name: "continuous-subagent-load",
    success: true,
    count,
    peak: count,
    sustainedMs: 10_000,
    workers: Array.from({ length: count }, (_, index) => ({
      index, model: "v1400-subagent-override", deltas: 20,
    })),
    children: Array.from({ length: count }, () => ({ status: "completed" })),
    frameIntervals: distribution(),
    inputEcho: { samples: [10, 11, 12, 13, 14, 15], summary: distribution(6) },
    processMetrics: { first: metrics, second: metrics },
  };
}

function performance() {
  return {
    startup: {
      startedAt: "2026-12-06T00:00:00.000Z",
      rendererReadyAt: "2026-12-06T00:00:01.000Z",
      durationMs: 1000,
    },
    before: {
      frameIntervals: distribution(),
      longTasks: longTaskReceipt(),
      memory: memoryReceipt(),
    },
    after: {
      frameIntervals: distribution(),
      longTasks: longTaskReceipt(),
      memory: memoryReceipt(),
    },
  };
}

function rootAcceptanceChain() {
  return {
    success: true,
    entry: "run-experimental.cmd",
    check: {
      command: "run-experimental.cmd --check",
      exit: { code: 0, signal: null },
      toolchain: {
        node: "C:/Program Files/nodejs/node.exe",
        pnpm: "C:/Program Files/nodejs/pnpm.cmd",
        corepack: false,
      },
    },
    buildLaunch: {
      command: "run-experimental.cmd --acceptance",
      exit: { code: 0, signal: null },
      build: {
        id: "11111111-1111-4111-8111-111111111111",
        receiptPath:
          "C:/repo/.impeccable/review/experimental-build-attempts/11111111-1111-4111-8111-111111111111.json",
        manifestHash: hash("c"),
        rendererIndexSha256: hash("b"),
      },
      launch: {
        pid: 4242,
        manifestPath: "C:/evidence/launch.json",
        exitPath: "C:/evidence/launch-exit.json",
        outcome: { code: 0, signal: null, natural: true },
      },
    },
  };
}

function completedArtifact({ goalRan = true } = {}) {
  const matrix = completedMatrix();
  const matrixCoverage = assertAcceptanceMatrixCoverage(matrix);
  return {
    schemaVersion: 1,
    version: "1.4.00",
    success: true,
    status: "completed",
    startedAt: "2026-12-06T00:00:00.000Z",
    completedAt: "2026-12-06T00:01:00.000Z",
    matrix,
    matrixCoverage,
    schema: {
      name: "schema-13-fresh-profile",
      success: true,
      databasePath: "C:/isolated/profile/mingshen.db",
      userVersion: 13,
      tables: [...ACCEPTANCE_SCHEMA_TABLES],
      upgradeBackups: [],
    },
    preview: completedPreview(),
    attachmentEdit: completedAttachmentEdit(),
    lifecycle: [completedLifecycle("simple"), completedLifecycle("orbit")],
    goal: completedGoal(goalRan),
    goalModes: {
      success: true,
      automatic: { proposed: true, separatelyConfirmed: true },
      goal: { verifierKind: "manual_confirmation" },
      plan: { mode: "plan", allowed: false },
    },
    globalSubagentModel: {
      success: true,
      settings: { enabled: true, modelId: "fixture-global" },
      model: "v1400-subagent-override",
    },
    subagentLoads: [completedSubagentLoad(6), completedSubagentLoad(8)],
    performance: performance(),
    checks: [
      "schema-13-fresh-profile",
      "background-lifecycle",
      "frame-intervals",
      "long-task-observation",
      "electron-app-metrics",
      "file-preview-render-scroll",
      "attachment-edit-history-and-rewrite",
      "goal-and-verification",
      "goal-form-geometry",
      "goal-built-in-and-automatic",
      "global-subagent-model-ui",
      "continuous-subagent-load",
      "load-input-echo",
      "load-process-metrics",
    ].map((name) => ({ name })),
    build: {
      renderer: { index: { sha256: hash("b") } },
      receipt: {
        id: "11111111-1111-4111-8111-111111111111",
        manifestHash: hash("c"),
      },
      identity: { appPath: "C:/isolated/app", userData: "C:/isolated/profile" },
    },
    rootLaunch: {
      entry: "run-experimental.cmd",
      mode: "acceptance",
      adopted: true,
      pid: 4242,
      executable: "C:/electron/MingshenHarnessExperimental.exe",
      profile: "C:/isolated/profile",
      launchManifestPath: "C:/evidence/launch.json",
      launchExitPath: "C:/evidence/launch-exit.json",
      buildPointerPath: "C:/evidence/build-selection.json",
    },
    rootChain: rootAcceptanceChain(),
    naturalExit: {
      name: "natural-exit",
      success: true,
      natural: true,
      outcome: { code: 0, signal: null },
      cleanup: [],
    },
  };
}

test("acceptance mode always uses the complete unfiltered style set", () => {
  assert.deepEqual(acceptanceStylesForRun(undefined, { unfiltered: true }), [
    "simple",
    "orbit",
    "liangyi",
    "meizi",
  ]);
  assert.throws(
    () => acceptanceStylesForRun("orbit", { unfiltered: true }),
    /does not allow a style filter/,
  );
  assert.deepEqual(acceptanceStylesForRun("meizi,simple,meizi"), [
    "meizi",
    "simple",
  ]);
  assert.throws(() => acceptanceStylesForRun("unknown"), /Unknown desktop style filter/);
});

test("root exit receipt timeout leaves room for the full desktop acceptance matrix", () => {
  assert.equal(ROOT_ACCEPTANCE_EXIT_TIMEOUT_MS, 20 * 60_000);
  assert.ok(ROOT_ACCEPTANCE_EXIT_TIMEOUT_MS > 90_000);
});

test("the desktop acceptance matrix requires evidence for every cell", () => {
  const matrix = acceptanceMatrix();
  assert.equal(matrix.length, 16);
  assert.equal(new Set(matrix.map((entry) => entry.key)).size, 16);
  assert.deepEqual(matrix[0], {
    style: "simple",
    theme: "day",
    viewport: "narrow",
    width: 800,
    height: 600,
    key: ["simple", "day", "800x600"].join("-"),
  });
  assert.deepEqual(matrix.at(-1), {
    style: "meizi",
    theme: "night",
    viewport: "wide",
    width: 1440,
    height: 900,
    key: ["meizi", "night", "1440x900"].join("-"),
  });
  const completed = completedMatrix();
  const summary = assertAcceptanceMatrixCoverage(completed);
  assert.equal(summary.expected, 16);
  assert.equal(summary.observed, 16);
});

test("matrix coverage rejects incomplete keys and incomplete real-cell receipts", () => {
  const matrix = completedMatrix();
  assert.throws(
    () => assertAcceptanceMatrixCoverage(matrix.slice(1)),
    /Missing matrix cells/,
  );
  assert.throws(
    () => assertAcceptanceMatrixCoverage([...matrix, matrix[0]]),
    /Duplicate matrix cell/,
  );
  assert.throws(
    () =>
      assertAcceptanceMatrixCoverage([
        ...matrix,
        { style: "simple", theme: "day", width: 1280, height: 720, success: true },
      ]),
    /Unexpected matrix cell/,
  );
  const failed = structuredClone(matrix);
  failed[4].success = false;
  assert.throws(() => assertAcceptanceMatrixCoverage(failed), /Matrix cell did not pass/);
  const noGeometry = structuredClone(matrix);
  noGeometry[0].evidence.geometry = null;
  assert.throws(
    () => assertAcceptanceMatrixCoverage(noGeometry),
    /geometry is incomplete/,
  );
  const badPixels = structuredClone(matrix);
  badPixels[0].evidence.screenshot.pixelSummary.luminanceRange = 0;
  assert.throws(
    () => assertAcceptanceMatrixCoverage(badPixels),
    /decoded screenshot pixels/,
  );
  const noWideMetrics = structuredClone(matrix);
  delete noWideMetrics[1].metrics;
  assert.throws(
    () => assertAcceptanceMatrixCoverage(noWideMetrics),
    /frame intervals/,
  );
  const missingGoalForm = structuredClone(matrix);
  delete missingGoalForm[0].evidence.goalForm;
  assert.throws(() => assertAcceptanceMatrixCoverage(missingGoalForm), /Goal form geometry/);
  const overflowGoalForm = structuredClone(matrix);
  overflowGoalForm[0].evidence.goalForm.panel.right = 900;
  assert.throws(() => assertAcceptanceMatrixCoverage(overflowGoalForm), /Goal form geometry/);
});

test("orchestration validator accepts completed root-launched evidence", () => {
  const completed = assertAcceptanceEvidence(completedArtifact(), {
    requireBuildReceipt: true,
    requireRootLaunch: true,
    requireRootChain: true,
  });
  assert.equal(completed.goalPassed, true);
  assert.deepEqual(completed.lifecycle.sort(), ["orbit", "simple"]);
  assert.equal(completed.rootChain.success, true);
  assert.equal(formatAcceptanceMatrix(completed.matrix), "16/16");
});

test("successful acceptance cannot omit or skip the real Goal probe", () => {
  assert.throws(
    () =>
      assertAcceptanceEvidence(completedArtifact({ goalRan: false }), {
        requireBuildReceipt: true,
      }),
    /Goal must run and pass/,
  );
});

test("successful acceptance requires real automatic and built-in contract receipts", () => {
  const missing = structuredClone(completedArtifact());
  delete missing.goalModes;
  assert.throws(() => assertAcceptanceEvidence(missing), /goal modes receipt/);
  const unconfirmed = structuredClone(completedArtifact());
  unconfirmed.goalModes.automatic.separatelyConfirmed = false;
  assert.throws(() => assertAcceptanceEvidence(unconfirmed), /Goal mode receipt is incomplete/);
  const approved = structuredClone(completedArtifact());
  approved.goalModes.plan.allowed = true;
  assert.throws(() => assertAcceptanceEvidence(approved), /Goal mode receipt is incomplete/);
});

test("successful acceptance requires editable legacy attachment history and an intact rewrite", () => {
  const missing = structuredClone(completedArtifact());
  delete missing.attachmentEdit;
  assert.throws(() => assertAcceptanceEvidence(missing), /attachment edit receipt/);
  const exposed = structuredClone(completedArtifact());
  exposed.attachmentEdit.before.rawPayloadHidden = false;
  assert.throws(
    () => assertAcceptanceEvidence(exposed),
    /attachment edit history and rewrite receipt is incomplete/,
  );
  const dropped = structuredClone(completedArtifact());
  dropped.attachmentEdit.after.attachmentCount = 0;
  assert.throws(
    () => assertAcceptanceEvidence(dropped),
    /attachment edit history and rewrite receipt is incomplete/,
  );
  const convertedJson = structuredClone(completedArtifact());
  convertedJson.attachmentEdit.negative.attachmentCount = 1;
  assert.throws(
    () => assertAcceptanceEvidence(convertedJson),
    /attachment edit history and rewrite receipt is incomplete/,
  );
});

test("successful acceptance requires both continuously streaming 6 and 8 worker loads", () => {
  const missing = structuredClone(completedArtifact());
  missing.subagentLoads.pop();
  assert.throws(() => assertAcceptanceEvidence(missing), /both 6 and 8/);
  const insufficient = structuredClone(completedArtifact());
  insufficient.subagentLoads[1].workers[0].deltas = 1;
  assert.throws(() => assertAcceptanceEvidence(insufficient), /did not all stream and complete/);
  const brief = structuredClone(completedArtifact());
  brief.subagentLoads[0].sustainedMs = 9_999;
  assert.throws(() => assertAcceptanceEvidence(brief), /load count is invalid/);
  const wrongModel = structuredClone(completedArtifact());
  wrongModel.subagentLoads[0].workers[0].model = "primary";
  assert.throws(() => assertAcceptanceEvidence(wrongModel), /did not all stream and complete/);
  const stalled = structuredClone(completedArtifact());
  stalled.subagentLoads[0].inputEcho.samples[0] = 500;
  assert.throws(() => assertAcceptanceEvidence(stalled), /input echo is outside/);
  const slowFrames = structuredClone(completedArtifact());
  slowFrames.subagentLoads[1].frameIntervals.p95 = 100;
  assert.throws(() => assertAcceptanceEvidence(slowFrames), /frame p95 is outside/);
  const missingCpu = structuredClone(completedArtifact());
  delete missingCpu.subagentLoads[0].processMetrics.second[0].cpu;
  assert.throws(() => assertAcceptanceEvidence(missingCpu), /process metrics are incomplete/);
});

test("successful acceptance must prove adoption from the root launcher", () => {
  const missingLaunch = structuredClone(completedArtifact());
  delete missingLaunch.rootLaunch;
  assert.throws(
    () =>
      assertAcceptanceEvidence(missingLaunch, {
        requireBuildReceipt: true,
        requireRootLaunch: true,
      }),
    /root launcher receipt/,
  );

  const wrongEntry = structuredClone(completedArtifact());
  wrongEntry.rootLaunch.entry = "electron";
  assert.throws(
    () =>
      assertAcceptanceEvidence(wrongEntry, {
        requireBuildReceipt: true,
        requireRootLaunch: true,
      }),
    /root launcher receipt/,
  );
});

test("successful acceptance requires the completed root check/build/launch chain", () => {
  const direct = structuredClone(completedArtifact());
  delete direct.rootChain;
  assert.throws(
    () =>
      assertAcceptanceEvidence(direct, {
        requireBuildReceipt: true,
        requireRootLaunch: true,
        requireRootChain: true,
      }),
    /root acceptance chain/,
  );

  const failedLaunch = structuredClone(completedArtifact());
  failedLaunch.rootChain.buildLaunch.exit = { code: 1, signal: null };
  assert.throws(
    () =>
      assertAcceptanceEvidence(failedLaunch, {
        requireBuildReceipt: true,
        requireRootLaunch: true,
        requireRootChain: true,
      }),
    /root acceptance chain/,
  );
});

test("orchestration validator rejects missing or malformed acceptance receipts", () => {
  const cases = [
    [
      (artifact) => delete artifact.schema,
      /missing the schema receipt/,
    ],
    [
      (artifact) => { artifact.schema.success = false; },
      /schema receipt did not pass/,
    ],
    [
      (artifact) => {
        artifact.schema.tables = ACCEPTANCE_SCHEMA_TABLES.filter(
          (table) => table !== "verification_receipts",
        );
      },
      /does not prove a fresh schema 13 profile/,
    ],
    [
      (artifact) => { artifact.preview.success = false; },
      /preview receipt did not pass/,
    ],
    [
      (artifact) => { artifact.lifecycle = []; },
      /missing lifecycle receipts/,
    ],
    [
      (artifact) => delete artifact.goal,
      /missing the goal receipt/,
    ],
    [
      (artifact) => { artifact.goal = { ran: false, status: "failed" }; },
      /Goal must run and pass/,
    ],
    [
      (artifact) => { artifact.performance.before.frameIntervals.p50 = "bad"; },
      /frame intervals distribution has an invalid p50/,
    ],
    [
      (artifact) => delete artifact.performance.after.longTasks,
      /missing the after long-task observation receipt/,
    ],
    [
      (artifact) => { artifact.performance.after.memory.processes = 0; },
      /memory process count is malformed/,
    ],
    [
      (artifact) => { artifact.build.receipt = null; },
      /missing its bound build receipt/,
    ],
    [
      (artifact) => { artifact.naturalExit.success = false; },
      /natural exit receipt did not pass/,
    ],
  ];
  for (const [mutate, expected] of cases) {
    const artifact = structuredClone(completedArtifact());
    mutate(artifact);
    assert.throws(
      () => assertAcceptanceEvidence(artifact, { requireBuildReceipt: true }),
      expected,
    );
  }
});

test("acceptance pointers reject stale running and failed state", () => {
  assert.throws(
    () =>
      assertAcceptancePointer({
        schemaVersion: 1,
        success: false,
        status: "running",
        acceptancePath: null,
      }),
    /not successful/,
  );
  assert.throws(
    () =>
      assertAcceptancePointer({
        schemaVersion: 1,
        success: true,
        status: "running",
        acceptancePath: "C:/evidence/v1400-acceptance.json",
      }),
    /completed run/,
  );
  assert.equal(
    assertAcceptancePointer({
      schemaVersion: 1,
      success: true,
      status: "completed",
      acceptancePath: "C:/evidence/v1400-acceptance.json",
    }).status,
    "completed",
  );
});

test("smoke candidates remain non-success until the root chain is committed", () => {
  const artifact = structuredClone(completedArtifact());
  const candidate = {
    ...artifact,
    success: false,
    status: "smoke-completed",
    smokePassed: true,
  };
  const validation = assertAcceptanceCandidate(candidate, {
    requireBuildReceipt: true,
    requireRootLaunch: true,
  });
  assert.equal(validation.matrix.expected, 16);
  assert.equal(formatAcceptanceMatrix(validation.matrix), "16/16");

  const pointer = acceptancePointer({
    candidatePath: "C:/evidence/v1400-acceptance.json",
    candidate,
    validation,
    rootChain: rootAcceptanceChain(),
  });
  assert.equal(pointer.success, true);
  assert.equal(pointer.status, "completed");
  assert.equal(pointer.matrix, "16/16");
  assert.equal(pointer.goalPassed, true);
  assert.equal(pointer.rootChain.success, true);
});

test("experimental check output must expose an absolute toolchain", () => {
  const parsed = parseExperimentalCheckOutput(
    [
      "Node: C:\\Program Files\\nodejs\\node.exe",
      "pnpm: C:\\Program Files\\nodejs\\pnpm.cmd",
      "Data: C:\\Users\\smoke\\AppData\\Local\\MingshenHarnessExperimental",
    ].join("\r\n"),
  );
  assert.equal(parsed.node, "C:\\Program Files\\nodejs\\node.exe");
  assert.equal(parsed.pnpm, "C:\\Program Files\\nodejs\\pnpm.cmd");
  assert.equal(parsed.corepack, false);
  assert.throws(
    () => parseExperimentalCheckOutput("Node: relative\\node.exe\npnpm: relative\\pnpm.cmd"),
    /absolute pnpm path/,
  );
});

test("fixture diagnostics redact credentials, data URLs and long Base64 payloads", () => {
  const secret = "fixture-secret";
  const base64 = "A1b2C3d4+/".repeat(600);
  const diagnostic = JSON.stringify({
    secret,
    dataUrl: `data:image/png;base64,${base64}`,
    standalone: base64,
  });
  const redacted = redactDiagnosticPayload(diagnostic, secret);
  assert.doesNotMatch(redacted, new RegExp(secret));
  assert.doesNotMatch(redacted, /data:image\/png;base64/i);
  assert.doesNotMatch(redacted, new RegExp(base64.slice(0, 64)));
  assert.match(redacted, /\[redacted\]/);
  assert.match(redacted, /\[redacted-data-url\]/);
  assert.match(redacted, /\[redacted-base64\]/);

  const fixture = readFileSync(resolve(root, "scripts", "v1392-desktop-fixture.mjs"), "utf8");
  assert.match(fixture, /fixtureErrors\.push\(redactDiagnosticPayload\(/);
  assert.match(fixture, /failure = redactDiagnosticPayload\(/);
  assert.match(fixture, /errors\.push\(redactDiagnosticPayload\(/);
});

test("acceptance orchestration routes build and launch through the root command", () => {
  const source = readFileSync(resolve(root, "scripts", "v1400-desktop-acceptance.mjs"), "utf8");
  assert.match(source, /run-experimental\.cmd",\s*"--check"/);
  assert.match(source, /run-experimental\.cmd",\s*"--acceptance"/);
  assert.doesNotMatch(source, /buildArtifacts\.runBuild\s*\(/);
  assert.doesNotMatch(source, /provision-native-runtime/);
  assert.doesNotMatch(source, /provision-electron-runtime/);

  const launcher = readFileSync(resolve(root, "run-experimental.cmd"), "utf8");
  assert.match(launcher, /"%~1"=="--acceptance"/i);
  assert.match(launcher, /prepare-experimental-runtime\.cjs --launch/);
  const errorBlock = launcher.slice(launcher.indexOf(":error"));
  assert.match(errorBlock, /"%~1"=="--acceptance".*exit \/b 1/is);

  const smoke = readFileSync(resolve(root, "scripts", "v1392-desktop-smoke.mjs"), "utf8");
  assert.match(smoke, /acceptanceEvidence\.status = "smoke-completed"/);
  assert.match(smoke, /acceptanceEvidence\.success = false/);
  assert.match(smoke, /assertAcceptanceCandidate\(acceptanceEvidence/);
  assert.match(smoke, /insertAttachmentHistoryFixtures\(\)/);
  assert.match(smoke, /attachmentEditAcceptance\(\)/);
  assert.match(smoke, /inputModalities:\['text','image'\]/);
  assert.match(smoke, /send\(sessions\.preview\.id,/);
  assert.match(smoke, /selectSession\(sessions\.goal\.id\)/);
  assert.match(smoke, /document\.querySelector\('\.inspector-host'\)\?\.hidden===true/);
  assert.doesNotMatch(smoke, /acceptanceEvidence\.success = true/);
  assert.doesNotMatch(smoke, /MSH_1400_ACCEPTANCE_POINTER/);
});

test("RGBA summaries are deterministic and compare actual pixel changes", () => {
  const first = Uint8Array.from([
    0, 0, 0, 255,
    255, 255, 255, 255,
    255, 0, 0, 255,
    0, 255, 0, 255,
  ]);
  const second = Uint8Array.from([
    0, 0, 0, 255,
    255, 255, 255, 255,
    0, 0, 255, 255,
    0, 255, 0, 255,
  ]);
  const firstSummary = summarizeRgba(first, 2, 2, 4);
  const secondSummary = summarizeRgba(second, 2, 2, 4);
  assert.equal(firstSummary.pixelCount, 4);
  assert.equal(firstSummary.nonTransparent, 4);
  assert.equal(firstSummary.minimumLuminance, 0);
  assert.ok(Math.abs(firstSummary.maximumLuminance - 1) < Number.EPSILON * 4);
  assert.ok(Math.abs(firstSummary.luminanceRange - 1) < Number.EPSILON * 4);
  assert.notEqual(firstSummary.hash, secondSummary.hash);
  const difference = compareRgba(
    { data: first, width: 2, height: 2, channels: 4 },
    { data: second, width: 2, height: 2, channels: 4 },
    { channelThreshold: 2 },
  );
  assert.equal(difference.changedPixels, 1);
  assert.equal(difference.maximumChannelDelta, 255);
  assert.equal(difference.changedPixelRatio, 0.25);
});

test("distribution and Electron memory summaries retain raw measurements", () => {
  assert.deepEqual(summarizeDistribution([1, 2, 3, 4]), {
    count: 4,
    min: 1,
    max: 4,
    mean: 2.5,
    p50: 3,
    p95: 4,
  });
  const summary = summarizeAppMetrics([
    { type: "Browser", memory: { workingSetSize: 100, peakWorkingSetSize: 150 } },
    { type: "Renderer", memory: { workingSetSize: 300, peakWorkingSetSize: 500 } },
    { type: "GPU", memory: { workingSetSize: 200, peakWorkingSetSize: 250 } },
  ]);
  assert.equal(summary.processes, 3);
  assert.equal(summary.totalWorkingSetKb, 600);
  assert.equal(summary.workingSetKb.max, 300);
  assert.deepEqual(
    summary.groups.map((group) => [group.type, group.processes]),
    [
      ["Browser", 1],
      ["GPU", 1],
      ["Renderer", 1],
    ],
  );
});

test("complete desktop acceptance rejects --skip-goal before building or launching", () => {
  const result = spawnSync(
    process.execPath,
    [
      resolve(root, "scripts", "v1400-desktop-acceptance.mjs"),
      "--run-after-root-clearance",
      "--skip-goal",
    ],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 10_000,
      windowsHide: true,
    },
  );
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /--skip-goal is not permitted: complete acceptance requires Goal verification/);
});
