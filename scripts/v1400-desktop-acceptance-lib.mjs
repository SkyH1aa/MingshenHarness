import assert from "node:assert/strict";
import { basename, isAbsolute } from "node:path";

export const ACCEPTANCE_STYLES = Object.freeze(["simple", "orbit", "liangyi", "meizi"]);
export const ACCEPTANCE_THEMES = Object.freeze(["day", "night"]);
export const ROOT_ACCEPTANCE_EXIT_TIMEOUT_MS = 20 * 60_000;
export const ACCEPTANCE_SCHEMA_TABLES = Object.freeze([
  "goals",
  "acceptance_criteria",
  "verification_jobs",
  "verification_commands",
  "verification_receipts",
  "run_settlements",
]);
export const ACCEPTANCE_VIEWPORTS = Object.freeze([
  Object.freeze({ id: "narrow", width: 800, height: 600 }),
  Object.freeze({ id: "wide", width: 1440, height: 900 }),
]);

export function acceptanceMatrix() {
  return ACCEPTANCE_STYLES.flatMap((style) =>
    ACCEPTANCE_THEMES.flatMap((theme) =>
      ACCEPTANCE_VIEWPORTS.map((viewport) =>
        Object.freeze({
          style,
          theme,
          viewport: viewport.id,
          width: viewport.width,
          height: viewport.height,
          key: `${style}-${theme}-${viewport.width}x${viewport.height}`,
        }),
      ),
    ),
  );
}

export function acceptanceStylesForRun(styleFilter, { unfiltered = false } = {}) {
  if (unfiltered) {
    if (typeof styleFilter === "string" && styleFilter.trim())
      throw new Error("1.4.00 desktop acceptance does not allow a style filter");
    return [...ACCEPTANCE_STYLES];
  }
  if (styleFilter === undefined || styleFilter === null || styleFilter === "")
    return [...ACCEPTANCE_STYLES];
  const styles = String(styleFilter)
    .split(",")
    .map((style) => style.trim())
    .filter(Boolean);
  if (!styles.length) return [...ACCEPTANCE_STYLES];
  const unknown = styles.filter((style) => !ACCEPTANCE_STYLES.includes(style));
  if (unknown.length) throw new Error(`Unknown desktop style filter: ${unknown.join(", ")}`);
  return [...new Set(styles)];
}

export function assertAcceptanceMatrixCoverage(entries) {
  if (!Array.isArray(entries)) throw new TypeError("Matrix coverage must be an array");
  const expected = acceptanceMatrix();
  const expectedByKey = new Map(expected.map((entry) => [entry.key, entry]));
  const observed = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") throw new TypeError("Matrix coverage entry is invalid");
    const { style, theme, width, height } = entry;
    if (!ACCEPTANCE_STYLES.includes(style)) throw new Error(`Unknown matrix style: ${style}`);
    if (!ACCEPTANCE_THEMES.includes(theme)) throw new Error(`Unknown matrix theme: ${theme}`);
    const key = `${style}-${theme}-${width}x${height}`;
    if (!expectedByKey.has(key)) throw new Error(`Unexpected matrix cell: ${key}`);
    if (observed.has(key)) throw new Error(`Duplicate matrix cell: ${key}`);
    if (entry.success !== true) throw new Error(`Matrix cell did not pass: ${key}`);
    assertMatrixCellEvidence(entry, key);
    observed.set(key, entry);
  }
  const missing = expected.filter((entry) => !observed.has(entry.key)).map((entry) => entry.key);
  if (missing.length) throw new Error(`Missing matrix cells: ${missing.join(", ")}`);
  return {
    expected: expected.length,
    observed: observed.size,
    styles: [...ACCEPTANCE_STYLES],
    themes: [...ACCEPTANCE_THEMES],
    viewports: ACCEPTANCE_VIEWPORTS.map(({ id, width, height }) => ({ id, width, height })),
    keys: expected.map((entry) => entry.key),
  };
}

export function formatAcceptanceMatrix(value) {
  if (Array.isArray(value)) {
    const coverage = assertAcceptanceMatrixCoverage(value);
    return `${coverage.observed}/${coverage.expected}`;
  }
  const coverage = requireRecord(value, "acceptance matrix coverage");
  if (
    !Number.isSafeInteger(coverage.expected) ||
    !Number.isSafeInteger(coverage.observed) ||
    coverage.expected !== acceptanceMatrix().length ||
    coverage.observed !== coverage.expected
  )
    throw new Error("Acceptance matrix coverage is incomplete");
  return `${coverage.observed}/${coverage.expected}`;
}

function assertMatrixCellEvidence(entry, key) {
  const evidence = entry.evidence;
  if (!evidence || typeof evidence !== "object")
    throw new Error(`Matrix cell has no desktop evidence: ${key}`);
  const geometry = evidence.geometry;
  if (
    !geometry ||
    geometry.viewport?.width !== entry.width ||
    geometry.viewport?.height !== entry.height
  )
    throw new Error(`Matrix cell geometry is incomplete or has the wrong viewport: ${key}`);
  if (!Array.isArray(geometry.boxes))
    throw new Error(`Matrix cell geometry lacks inspected controls: ${key}`);
  const goalForm = evidence.goalForm;
  if (
    !goalForm ||
    goalForm.viewport?.width !== entry.width ||
    goalForm.viewport?.height !== entry.height ||
    !Array.isArray(goalForm.templates) ||
    goalForm.templates.length !== 3 ||
    !goalForm.templates.every(Boolean) ||
    goalForm.examples !== true ||
    goalForm.command !== true ||
    ![goalForm.panel?.width, goalForm.panel?.left, goalForm.panel?.right,
      goalForm.panel?.top, goalForm.panel?.bottom, goalForm.panel?.scroll,
      goalForm.panel?.client, goalForm.form?.scroll, goalForm.form?.client].every(Number.isFinite) ||
    goalForm.panel?.width <= 0 ||
    goalForm.panel?.left < -1 ||
    goalForm.panel?.right > entry.width + 1 ||
    goalForm.panel?.top < -1 ||
    goalForm.panel?.bottom > entry.height + 1 ||
    goalForm.panel?.scroll > goalForm.panel?.client + 1 ||
    goalForm.form?.scroll > goalForm.form?.client + 1 ||
    typeof goalForm.text !== "string" || /预算|budget/i.test(goalForm.text)
  )
    throw new Error(`Matrix cell has no valid Goal form geometry: ${key}`);
  const workflow = evidence.workflow;
  if (
    !workflow ||
    !Array.isArray(workflow.badges) ||
    workflow.badges.length === 0 ||
    !Array.isArray(workflow.steps) ||
    workflow.steps.length === 0 ||
    !Array.isArray(workflow.headers) ||
    workflow.headers.length === 0
  )
    throw new Error(`Matrix cell has no completed workflow assertions: ${key}`);
  if (
    evidence.successRow?.text !== "成功" ||
    typeof evidence.successRow?.duration !== "string" ||
    !evidence.successRow.duration.trim()
  )
    throw new Error(`Matrix cell has no visible successful workflow row: ${key}`);
  const screenshot = evidence.screenshot;
  const pixels = screenshot?.pixelSummary;
  if (
    !screenshot ||
    typeof screenshot.path !== "string" ||
    !/^[a-f0-9]{64}$/i.test(screenshot.sha256 ?? "") ||
    pixels?.width !== entry.width ||
    pixels?.height !== entry.height ||
    pixels?.nonTransparentRatio < 0.999 ||
    pixels?.luminanceRange < 0.02 ||
    pixels?.colorBuckets < 4
  )
    throw new Error(`Matrix cell has no asserted decoded screenshot pixels: ${key}`);
  if (entry.width === 1440 && entry.height === 900) {
    const frames = requireDistribution(entry.metrics?.frameIntervals, `${key} frame intervals`, {
      count: 120,
    });
    if (!Number.isFinite(frames.p50) || frames.p50 <= 0 || frames.p50 >= 250)
      throw new Error(`Matrix cell frame intervals are outside their bound: ${key}`);
    requireLongTaskReceipt(entry.metrics?.longTasks, key);
    requireMemoryReceipt(entry.metrics?.memory, key);
  }
}

function requireRecord(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`Acceptance artifact is missing the ${label} receipt`);
  return value;
}

function requirePassedReceipt(value, label) {
  const receipt = requireRecord(value, label);
  if (receipt.success !== true)
    throw new Error(`Acceptance ${label} receipt did not pass`);
  return receipt;
}

function requireFinite(value, label, { minimum = -Infinity } = {}) {
  if (!Number.isFinite(value) || value < minimum)
    throw new Error(`Acceptance ${label} measurement is malformed`);
  return value;
}

function requireDistribution(value, label, { count } = {}) {
  const distribution = requireRecord(value, `${label} distribution`);
  if (!Number.isSafeInteger(distribution.count) || distribution.count < 0)
    throw new Error(`Acceptance ${label} distribution count is malformed`);
  if (count !== undefined && distribution.count !== count)
    throw new Error(`Acceptance ${label} distribution expected ${count} observations`);
  for (const name of ["min", "max", "mean", "p50", "p95"]) {
    if (distribution[name] !== null && !Number.isFinite(distribution[name]))
      throw new Error(`Acceptance ${label} distribution has an invalid ${name} value`);
  }
  return distribution;
}

function requireMemoryReceipt(value, label) {
  const memory = requireRecord(value, `${label} memory`);
  if (!Number.isSafeInteger(memory.processes) || memory.processes <= 0)
    throw new Error(`Acceptance ${label} memory process count is malformed`);
  requireFinite(memory.totalWorkingSetKb, `${label} memory total`, { minimum: 0 });
  requireDistribution(memory.workingSetKb, `${label} memory`, { count: memory.processes });
  return memory;
}

function requireLongTaskReceipt(value, label) {
  const observation = requireRecord(value, `${label} long-task observation`);
  if (typeof observation.supported !== "boolean" || !Array.isArray(observation.entries))
    throw new Error(`Acceptance ${label} long-task observation is malformed`);
  const distribution = requireDistribution(observation.summary, `${label} long-task`, {
    count: observation.entries.length,
  });
  for (const entry of observation.entries)
    requireFinite(entry?.duration, `${label} long-task duration`, { minimum: 0 });
  return { ...observation, summary: distribution };
}

function assertRootAcceptanceChain(rootChain, { rootLaunch, build }) {
  const chain = requirePassedReceipt(rootChain, "root acceptance chain");
  if (chain.entry !== "run-experimental.cmd") {
    throw new Error("Acceptance artifact is missing the root acceptance chain entry");
  }
  if (
    chain.check?.command !== "run-experimental.cmd --check" ||
    chain.check?.exit?.code !== 0 ||
    chain.check?.exit?.signal !== null ||
    !isAbsolute(chain.check?.toolchain?.node ?? "") ||
    !isAbsolute(chain.check?.toolchain?.pnpm ?? "") ||
    typeof chain.check?.toolchain?.corepack !== "boolean"
  ) {
    throw new Error("Acceptance artifact has an incomplete root acceptance chain check");
  }
  const buildLaunch = requireRecord(chain.buildLaunch, "root build and launch");
  if (
    buildLaunch.command !== "run-experimental.cmd --acceptance" ||
    buildLaunch.exit?.code !== 0 ||
    buildLaunch.exit?.signal !== null
  ) {
    throw new Error("Acceptance artifact has an incomplete root acceptance chain build and launch");
  }
  if (
    buildLaunch.build?.id !== build?.receipt?.id ||
    !/^[a-f0-9]{64}$/i.test(buildLaunch.build?.manifestHash ?? "") ||
    buildLaunch.build?.manifestHash !== build?.receipt?.manifestHash ||
    !/^[a-f0-9]{64}$/i.test(buildLaunch.build?.rendererIndexSha256 ?? "") ||
    buildLaunch.build?.rendererIndexSha256 !== build?.renderer?.index?.sha256 ||
    !isAbsolute(buildLaunch.build?.receiptPath ?? "")
  ) {
    throw new Error("Acceptance artifact root build receipt does not match the desktop build");
  }
  const launch = requireRecord(buildLaunch.launch, "root launch");
  if (
    launch.pid !== rootLaunch.pid ||
    !isAbsolute(launch.manifestPath ?? "") ||
    launch.manifestPath !== rootLaunch.launchManifestPath ||
    !isAbsolute(launch.exitPath ?? "") ||
    launch.exitPath !== rootLaunch.launchExitPath ||
    launch.outcome?.code !== 0 ||
    launch.outcome?.signal !== null ||
    launch.outcome?.natural !== true
  ) {
    throw new Error("Acceptance artifact has an incomplete root acceptance chain launch");
  }
  return chain;
}

function assertRootLaunchReceipt(rootLaunch) {
  const launch = requireRecord(rootLaunch, "root launcher");
  if (
    launch.entry !== "run-experimental.cmd" ||
    launch.mode !== "acceptance" ||
    launch.adopted !== true ||
    !Number.isSafeInteger(launch.pid) ||
    launch.pid <= 0 ||
    !isAbsolute(launch.executable ?? "") ||
    !isAbsolute(launch.profile ?? "") ||
    !isAbsolute(launch.launchManifestPath ?? "") ||
    !isAbsolute(launch.launchExitPath ?? "") ||
    !isAbsolute(launch.buildPointerPath ?? "")
  ) {
    throw new Error("Acceptance artifact is missing its root launcher receipt");
  }
  return launch;
}

function assertAcceptanceEvidenceInternal(
  artifact,
  {
    requireBuildReceipt = false,
    requireRootLaunch = false,
    requireRootChain = false,
    candidate = false,
  } = {},
) {
  const value = requireRecord(artifact, "acceptance artifact");
  if (value.schemaVersion !== 1) throw new Error("Acceptance artifact schema version must be 1");
  if (candidate) {
    if (value.success !== false || value.status !== "smoke-completed" || value.smokePassed !== true)
      throw new Error("Acceptance candidate is not a completed non-success smoke receipt");
  } else {
    if (value.success !== true) throw new Error("Acceptance artifact is not marked successful");
    if (value.status !== "completed") throw new Error("Acceptance artifact is not completed");
  }
  if (value.version !== "1.4.00") throw new Error("Acceptance artifact has the wrong product version");

  const matrixCoverage = assertAcceptanceMatrixCoverage(value.matrix);
  if (
    value.matrixCoverage?.expected !== matrixCoverage.expected ||
    value.matrixCoverage?.observed !== matrixCoverage.observed ||
    !Array.isArray(value.matrixCoverage?.keys) ||
    value.matrixCoverage.keys.length !== matrixCoverage.expected
  )
    throw new Error("Acceptance artifact matrix coverage summary is missing or inconsistent");

  const schema = requirePassedReceipt(value.schema, "schema");
  if (
    schema.userVersion !== 13 ||
    !Array.isArray(schema.tables) ||
    !ACCEPTANCE_SCHEMA_TABLES.every(
      (table) => schema.tables.includes(table),
    ) ||
    !Array.isArray(schema.upgradeBackups) ||
    schema.upgradeBackups.length !== 0
  )
    throw new Error("Acceptance schema receipt does not prove a fresh schema 13 profile");

  const preview = requirePassedReceipt(value.preview, "preview");
  for (const kind of ["markdown", "html"]) {
    const result = requireRecord(preview[kind], `${kind} preview`);
    requirePassedReceipt(result.capture, `${kind} preview capture`);
    if (!result.capture.pixelSummary)
      throw new Error(`Acceptance ${kind} preview capture lacks decoded pixels`);
  }

  const attachmentEdit = requirePassedReceipt(value.attachmentEdit, "attachment edit");
  if (
    attachmentEdit.before?.textAttachmentSeparated !== true ||
    attachmentEdit.before?.attachmentCount !== 1 ||
    attachmentEdit.before?.previewLoadedCount !== 1 ||
    attachmentEdit.before?.rawPayloadHidden !== true ||
    attachmentEdit.before?.editActionEnabled !== true ||
    attachmentEdit.before?.retryActionEnabled !== true ||
    attachmentEdit.before?.legacySizeMismatch !== true ||
    !Number.isSafeInteger(attachmentEdit.before?.sourceRecordBytes) ||
    attachmentEdit.before.sourceRecordBytes <= 2 * 1024 * 1024 ||
    !Number.isSafeInteger(attachmentEdit.before?.imageBytes) ||
    attachmentEdit.before.imageBytes <= 0 ||
    !/^[a-f0-9]{64}$/i.test(attachmentEdit.before?.imageSha256 ?? "") ||
    attachmentEdit.editor?.textMatchesOriginal !== true ||
    attachmentEdit.editor?.attachmentCount !== 1 ||
    attachmentEdit.editor?.previewLoadedCount !== 1 ||
    attachmentEdit.editor?.retainedNotice !== true ||
    attachmentEdit.editor?.rawPayloadHidden !== true ||
    attachmentEdit.editor?.saveActionEnabled !== true ||
    attachmentEdit.after?.rewrittenVisible !== true ||
    attachmentEdit.after?.originalTextAbsent !== true ||
    attachmentEdit.after?.textAttachmentSeparated !== true ||
    attachmentEdit.after?.attachmentCount !== 1 ||
    attachmentEdit.after?.previewLoadedCount !== 1 ||
    attachmentEdit.after?.rawPayloadHidden !== true ||
    attachmentEdit.after?.editActionEnabled !== true ||
    attachmentEdit.after?.retryActionEnabled !== true ||
    attachmentEdit.after?.assistantCompleted !== true ||
    attachmentEdit.after?.editorClosed !== true ||
    attachmentEdit.negative?.jsonVisibleAsText !== true ||
    attachmentEdit.negative?.attachmentCount !== 0 ||
    attachmentEdit.request?.textMatched !== true ||
    attachmentEdit.request?.originalTextAbsent !== true ||
    attachmentEdit.request?.inputImageCount !== 1 ||
    attachmentEdit.request?.imageBytes !== attachmentEdit.before.imageBytes ||
    attachmentEdit.request?.imageSha256 !== attachmentEdit.before.imageSha256 ||
    attachmentEdit.request?.imageSha256Matched !== true ||
    attachmentEdit.request?.pngInputImage !== true
  )
    throw new Error("Acceptance attachment edit history and rewrite receipt is incomplete");

  if (!Array.isArray(value.lifecycle) || value.lifecycle.length === 0)
    throw new Error("Acceptance artifact is missing lifecycle receipts");
  const lifecycleStyles = new Set();
  for (const lifecycle of value.lifecycle) {
    const receipt = requirePassedReceipt(lifecycle, "lifecycle");
    if (!["simple", "orbit"].includes(receipt.style))
      throw new Error(`Acceptance lifecycle has an unsupported style: ${receipt.style}`);
    if (
      receipt.before?.hidden !== false ||
      receipt.hidden?.hidden !== true ||
      receipt.hidden?.state !== "economy" ||
      receipt.shown?.hidden !== false
    )
      throw new Error(`Acceptance lifecycle receipt is incomplete: ${receipt.label ?? receipt.style}`);
    lifecycleStyles.add(receipt.style);
  }
  for (const style of ["simple", "orbit"])
    if (!lifecycleStyles.has(style))
      throw new Error(`Acceptance lifecycle is missing the ${style} window state`);

  const goal = requireRecord(value.goal, "goal");
  if (
    goal.ran !== true ||
    goal.status !== "passed" ||
    goal.state?.goalStatus !== "delivered" ||
    goal.state?.decisionStatus !== "delivered" ||
    !Array.isArray(goal.state?.verification) ||
    !goal.state.verification.includes("passed")
  )
    throw new Error("Acceptance Goal must run and pass with delivered verification");
  const goalPassed = true;

  const goalModes = requirePassedReceipt(value.goalModes, "goal modes");
  if (
    goalModes.automatic?.proposed !== true ||
    goalModes.automatic?.separatelyConfirmed !== true ||
    goalModes.goal?.verifierKind !== "manual_confirmation" ||
    goalModes.plan?.mode !== "plan" ||
    goalModes.plan?.allowed !== false
  )
    throw new Error("Acceptance Goal mode receipt is incomplete");
  const globalModel = requirePassedReceipt(value.globalSubagentModel, "global SubAgent model");
  if (
    globalModel.settings?.enabled !== true ||
    typeof globalModel.settings?.modelId !== "string" ||
    !globalModel.settings.modelId ||
    globalModel.model !== "v1400-subagent-override"
  )
    throw new Error("Acceptance global SubAgent model configuration is incomplete");
  if (!Array.isArray(value.subagentLoads) || value.subagentLoads.length !== 2)
    throw new Error("Acceptance requires both 6 and 8 concurrent SubAgent load receipts");
  const counts = new Set();
  for (const receipt of value.subagentLoads) {
    requirePassedReceipt(receipt, "concurrent SubAgent load");
    const count = receipt.count;
    if (![6, 8].includes(count) || counts.has(count) || receipt.peak !== count ||
      !Number.isFinite(receipt.sustainedMs) || receipt.sustainedMs < 10_000)
      throw new Error("Acceptance concurrent SubAgent load count is invalid");
    counts.add(count);
    if (
      !Array.isArray(receipt.workers) || receipt.workers.length !== count ||
      new Set(receipt.workers.map((worker) => worker.index)).size !== count ||
      !receipt.workers.every((worker) =>
        Number.isSafeInteger(worker.index) && worker.index >= 0 && worker.index < count &&
        worker.model === globalModel.model && Number.isSafeInteger(worker.deltas) && worker.deltas >= 20) ||
      !Array.isArray(receipt.children) || receipt.children.length !== count ||
      !receipt.children.every((child) => child.status === "completed")
    )
      throw new Error(`Acceptance ${count} concurrent SubAgent workers did not all stream and complete`);
    const frames = requireDistribution(receipt.frameIntervals, `${count} concurrent frame intervals`, { count: 120 });
    if (!Number.isFinite(frames.p95) || frames.p95 <= 0 || frames.p95 >= 100)
      throw new Error(`Acceptance ${count} concurrent frame p95 is outside its bound`);
    const echo = requireRecord(receipt.inputEcho, `${count} concurrent input echo`);
    if (!Array.isArray(echo.samples) || echo.samples.length !== 6 ||
      !echo.samples.every((sample) => Number.isFinite(sample) && sample >= 0 && sample < 500))
      throw new Error(`Acceptance ${count} concurrent input echo is outside its bound`);
    requireDistribution(echo.summary, `${count} concurrent input echo`, { count: 6 });
    for (const stage of ["first", "second"]) {
      const metrics = receipt.processMetrics?.[stage];
      if (!Array.isArray(metrics) ||
        !["Browser", "Tab"].every((type) => metrics.some((metric) =>
          (metric.type === type || (type === "Tab" && metric.type === "Renderer")) &&
          Number.isFinite(metric.cpu?.percentCPUUsage) && metric.cpu.percentCPUUsage >= 0 &&
          Number.isFinite(metric.memory?.workingSetSize) && metric.memory.workingSetSize >= 0)))
        throw new Error(`Acceptance ${count} concurrent ${stage} process metrics are incomplete`);
    }
  }

  const performance = requireRecord(value.performance, "performance");
  requireFinite(performance.startup?.durationMs, "startup duration", { minimum: 0 });
  for (const stage of ["before", "after"]) {
    const sample = requireRecord(performance[stage], `${stage} performance`);
    const frames = requireDistribution(sample.frameIntervals, `${stage} frame intervals`, {
      count: 120,
    });
    if (!Number.isFinite(frames.p50) || frames.p50 <= 0 || frames.p50 >= 250)
      throw new Error(`Acceptance ${stage} frame interval summary is outside its bound`);
    requireLongTaskReceipt(sample.longTasks, stage);
    requireMemoryReceipt(sample.memory, stage);
  }

  if (!Array.isArray(value.checks) || value.checks.length === 0)
    throw new Error("Acceptance artifact has no real fixture checks");
  for (const name of [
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
  ])
    if (!value.checks.some((check) => check?.name === name))
      throw new Error(`Acceptance artifact is missing the ${name} fixture check`);

  const build = requireRecord(value.build, "build identity");
  if (
    !/^[a-f0-9]{64}$/i.test(build.renderer?.index?.sha256 ?? "") ||
    !build.identity?.appPath ||
    !build.identity?.userData
  )
    throw new Error("Acceptance build identity is incomplete");
  if (requireBuildReceipt && !/^[a-f0-9]{64}$/i.test(build.receipt?.manifestHash ?? ""))
    throw new Error("Acceptance artifact is missing its bound build receipt");

  const rootLaunch = requireRootLaunch ? assertRootLaunchReceipt(value.rootLaunch) : value.rootLaunch;
  const rootChain = requireRootChain
    ? assertRootAcceptanceChain(value.rootChain, { rootLaunch, build })
    : value.rootChain;

  const naturalExit = requirePassedReceipt(value.naturalExit, "natural exit");
  assert.equal(naturalExit.outcome?.code, 0, "Acceptance application did not exit with code 0");
  assert.equal(naturalExit.outcome?.signal, null, "Acceptance application exit was signaled");
  if (naturalExit.natural !== true) throw new Error("Acceptance application did not exit naturally");

  return {
    success: true,
    matrix: matrixCoverage,
    schemaUserVersion: schema.userVersion,
    preview: true,
    attachmentEdit: true,
    lifecycle: [...lifecycleStyles],
    goalRan: goal.ran,
    goalPassed,
    goalModes: true,
    subagentCounts: [...counts].sort((left, right) => left - right),
    performanceStages: ["before", "after"],
    naturalExit: naturalExit.outcome,
    rootChain,
  };
}

export function assertAcceptanceEvidence(
  artifact,
  { requireBuildReceipt = false, requireRootLaunch = false, requireRootChain = false } = {},
) {
  return assertAcceptanceEvidenceInternal(artifact, {
    requireBuildReceipt,
    requireRootLaunch,
    requireRootChain,
  });
}

export function assertAcceptanceCandidate(
  artifact,
  { requireBuildReceipt = false, requireRootLaunch = true } = {},
) {
  return assertAcceptanceEvidenceInternal(artifact, {
    requireBuildReceipt,
    requireRootLaunch,
    requireRootChain: false,
    candidate: true,
  });
}

export function acceptancePointer({ candidatePath, candidate, validation, rootChain } = {}) {
  if (typeof candidatePath !== "string" || !isAbsolute(candidatePath))
    throw new Error("Acceptance candidate path must be absolute");
  const evidence = validation ?? assertAcceptanceCandidate(candidate, {
    requireBuildReceipt: true,
    requireRootLaunch: true,
  });
  const chain = assertRootAcceptanceChain(rootChain, {
    rootLaunch: candidate?.rootLaunch,
    build: candidate?.build,
  });
  return {
    schemaVersion: 1,
    success: true,
    status: "completed",
    acceptancePath: candidatePath,
    matrix: formatAcceptanceMatrix(evidence.matrix),
    matrixCoverage: evidence.matrix,
    goalPassed: evidence.goalPassed,
    performanceStages: evidence.performanceStages,
    naturalExit: evidence.naturalExit,
    buildReceipt: candidate.build.receipt,
    rendererIndexSha256: candidate.build.renderer.index.sha256,
    rootLaunch: candidate.rootLaunch,
    rootChain: chain,
    completedAt: new Date().toISOString(),
  };
}

export function parseExperimentalCheckOutput(output) {
  if (typeof output !== "string") throw new TypeError("Experimental check output must be text");
  const read = (label) => {
    const expression = new RegExp(`^${label}:\\s*(.+?)\\s*$`, "gmu");
    const values = [...output.matchAll(expression)].map((match) => match[1].trim());
    return values.find((value) => isAbsolute(value)) ?? values.at(-1) ?? null;
  };
  const node = read("Node");
  const pnpm = read("pnpm");
  const data = read("Data");
  if (!isAbsolute(pnpm ?? "")) throw new Error("Experimental check did not report an absolute pnpm path");
  if (!isAbsolute(node ?? "")) throw new Error("Experimental check did not report an absolute Node.js path");
  return {
    node,
    pnpm,
    corepack: basename(pnpm).toLowerCase() === "corepack.cmd",
    data,
  };
}

export function assertAcceptancePointer(pointer, { requireSuccess = true } = {}) {
  const receipt = requireRecord(pointer, "acceptance pointer");
  if (receipt.schemaVersion !== 1) throw new Error("Acceptance pointer schema version must be 1");
  if (requireSuccess && receipt.success !== true)
    throw new Error("Acceptance pointer is not successful");
  if (requireSuccess && receipt.status !== "completed")
    throw new Error("Acceptance pointer does not describe a completed run");
  if (
    requireSuccess &&
    (typeof receipt.acceptancePath !== "string" || !receipt.acceptancePath.trim())
  )
    throw new Error("Acceptance pointer has no artifact path");
  return receipt;
}

export function summarizeRgba(data, width, height, channels = 4) {
  if (!(data instanceof Uint8Array) && !Buffer.isBuffer(data))
    throw new TypeError("Pixel data must be a Uint8Array or Buffer");
  if (!Number.isSafeInteger(width) || width <= 0) throw new TypeError("Pixel width is invalid");
  if (!Number.isSafeInteger(height) || height <= 0) throw new TypeError("Pixel height is invalid");
  if (![3, 4].includes(channels)) throw new TypeError("Only RGB and RGBA pixels are supported");
  if (data.length !== width * height * channels)
    throw new Error(`Pixel buffer length ${data.length} does not match ${width}x${height}x${channels}`);
  let hash = 2166136261;
  let nonTransparent = 0;
  let minimumLuminance = 1;
  let maximumLuminance = 0;
  let totalLuminance = 0;
  let totalLuminanceSquared = 0;
  const colorBuckets = new Set();
  const pixels = width * height;
  for (let offset = 0, pixel = 0; pixel < pixels; pixel++, offset += channels) {
    const red = data[offset];
    const green = data[offset + 1];
    const blue = data[offset + 2];
    const alpha = channels === 4 ? data[offset + 3] : 255;
    const luminance = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
    if (alpha > 0) nonTransparent++;
    minimumLuminance = Math.min(minimumLuminance, luminance);
    maximumLuminance = Math.max(maximumLuminance, luminance);
    totalLuminance += luminance;
    totalLuminanceSquared += luminance * luminance;
    colorBuckets.add(`${red >> 3}:${green >> 3}:${blue >> 3}:${alpha >> 3}`);
    for (let channel = 0; channel < channels; channel++)
      hash = Math.imul(hash ^ data[offset + channel], 16777619);
  }
  const meanLuminance = totalLuminance / pixels;
  return {
    width,
    height,
    channels,
    pixelCount: pixels,
    hash: hash >>> 0,
    nonTransparent,
    nonTransparentRatio: nonTransparent / pixels,
    minimumLuminance,
    maximumLuminance,
    meanLuminance,
    luminanceRange: maximumLuminance - minimumLuminance,
    luminanceVariance: Math.max(0, totalLuminanceSquared / pixels - meanLuminance ** 2),
    colorBuckets: colorBuckets.size,
  };
}

export function compareRgba(left, right, options = {}) {
  const width = options.width ?? left.width;
  const height = options.height ?? left.height;
  const channels = options.channels ?? left.channels;
  const channelThreshold = options.channelThreshold ?? 2;
  if (left.width !== right.width || left.height !== right.height || left.channels !== right.channels)
    throw new Error("Pixel buffers must have identical dimensions");
  if (!left.data || !right.data || left.data.length !== right.data.length)
    throw new Error("Pixel buffers must contain the same amount of data");
  let changedPixels = 0;
  let maximumChannelDelta = 0;
  let totalChannelDelta = 0;
  for (let offset = 0; offset < left.data.length; offset += channels) {
    let pixelChanged = false;
    for (let channel = 0; channel < channels; channel++) {
      const delta = Math.abs(left.data[offset + channel] - right.data[offset + channel]);
      maximumChannelDelta = Math.max(maximumChannelDelta, delta);
      totalChannelDelta += delta;
      if (delta >= channelThreshold) pixelChanged = true;
    }
    if (pixelChanged) changedPixels++;
  }
  return {
    width,
    height,
    channels,
    channelThreshold,
    changedPixels,
    changedPixelRatio: changedPixels / (width * height),
    maximumChannelDelta,
    meanChannelDelta: totalChannelDelta / left.data.length,
  };
}

export function summarizeDistribution(values) {
  if (!Array.isArray(values)) throw new TypeError("Distribution values must be an array");
  const sorted = values
    .map((value) => {
      if (!Number.isFinite(value)) throw new TypeError("Distribution values must be finite numbers");
      return value;
    })
    .sort((left, right) => left - right);
  if (!sorted.length)
    return { count: 0, min: null, max: null, mean: null, p50: null, p95: null };
  const percentile = (fraction) => sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))];
  return {
    count: sorted.length,
    min: sorted[0],
    max: sorted.at(-1),
    mean: sorted.reduce((total, value) => total + value, 0) / sorted.length,
    p50: percentile(0.5),
    p95: percentile(0.95),
  };
}

export function summarizeAppMetrics(metrics) {
  if (!Array.isArray(metrics)) throw new TypeError("Electron app metrics must be an array");
  const byType = new Map();
  for (const metric of metrics) {
    const type = typeof metric?.type === "string" ? metric.type : "unknown";
    const workingSetKb = Number(metric?.memory?.workingSetSize ?? 0);
    const peakWorkingSetKb = Number(metric?.memory?.peakWorkingSetSize ?? 0);
    const current = byType.get(type) ?? { processes: 0, workingSetKb: [], peakWorkingSetKb: [] };
    current.processes++;
    current.workingSetKb.push(Number.isFinite(workingSetKb) ? workingSetKb : 0);
    current.peakWorkingSetKb.push(Number.isFinite(peakWorkingSetKb) ? peakWorkingSetKb : 0);
    byType.set(type, current);
  }
  const groups = [...byType.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([type, values]) => ({
      type,
      processes: values.processes,
      workingSetKb: summarizeDistribution(values.workingSetKb),
      peakWorkingSetKb: summarizeDistribution(values.peakWorkingSetKb),
    }));
  const workingSets = metrics
    .map((metric) => Number(metric?.memory?.workingSetSize))
    .filter(Number.isFinite);
  return {
    processes: metrics.length,
    totalWorkingSetKb: workingSets.reduce((total, value) => total + value, 0),
    workingSetKb: summarizeDistribution(workingSets),
    groups,
  };
}
