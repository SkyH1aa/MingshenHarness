import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  configurationFingerprint,
  completionReceiptsFromMessages,
  completionReceiptsFromTrajectories,
  gradeTask,
  loadBaseline,
  observationsFromMessages,
  prepareTaskWorkspace,
  reportExitCode,
  runLiveBaseline,
  runOfflineBaseline,
  summarizeReport,
  validateLiveConfig,
} from "./harness-eval.mjs";

const model = {
  protocol: "openai_responses",
  modelId: "actual-model-id",
  reasoning: "low",
  contextWindow: 200000,
  maxOutputTokens: 30000,
};

test("model fingerprints include actual routing and every generation budget", () => {
  const fingerprint = configurationFingerprint(model);
  assert.equal(fingerprint, configurationFingerprint({ ...model, displayName: "Different UI label" }));
  for (const change of [
    { protocol: "openai_chat_completions" },
    { modelId: "other-backend-id" },
    { reasoning: "high" },
    { contextWindow: 128000 },
    { maxOutputTokens: 4096 },
    { endpoint: "https://other.example/v1" },
  ]) assert.notEqual(fingerprint, configurationFingerprint({ ...model, ...change }));
  assert.throws(() => configurationFingerprint({ ...model, modelId: "" }));
  assert.throws(() => configurationFingerprint({ ...model, maxOutputTokens: 0 }));
});

test("fixed offline baseline is reproducible and never claims a paid model evaluation", async () => {
  const suite = await loadBaseline();
  assert.equal(suite.version, 3);
  assert.equal(suite.applicationVersion, "1.4.00");
  assert.equal(suite.tasks.length, 60);
  assert.deepEqual(
    Object.fromEntries(["L1", "L2", "L3"].map(tier => [tier, suite.tasks.filter(task => task.tier === tier).length])),
    { L1: 20, L2: 20, L3: 20 },
  );
  assert.equal(new Set(suite.tasks.map(task => task.id)).size, 60);
  assert.equal(suite.tasks[0].id, "responses-state");
  assert.equal(suite.tasks.at(-1).id, "synthetic-verification-dispatch");
  assert.equal(suite.tasks.filter(task => task.syntheticOnly).length, 6);
  const first = await runOfflineBaseline(suite);
  const second = await runOfflineBaseline(suite);
  assert.deepEqual(first, second);
  assert.equal(first.summary.total, 120);
  assert.equal(first.summary.passed, 120);
  assert.equal(first.summary.failed, 0);
  assert.equal(first.summary.incomplete, 0);
  assert.equal(first.summary.evidenceComplete, true);
  assert.equal(first.summary.evidenceCoverage, 1);
  assert.deepEqual(first.summary.byTier, {
    L1: { total: 40, passed: 40, failed: 0, incomplete: 0, skipped: 0 },
    L2: { total: 40, passed: 40, failed: 0, incomplete: 0, skipped: 0 },
    L3: { total: 40, passed: 40, failed: 0, incomplete: 0, skipped: 0 },
  });
  assert.equal(first.offlineFixtureOnly, true);
  assert.equal(first.liveModelEvidenceCollected, false);
  assert.equal(first.modelQualityMeasured, false);
  assert.ok(first.runs.every(run => run.evidenceSource === "synthetic_fixture"));
  assert.ok(first.runs.every(run => run.metrics.totalTokens === null && run.metrics.durationMs === null));
  assert.ok(first.comparisons.every(pair => pair.comparable === false));
  assert.match(first.limitations.join(" "), /No model was called/);
  assert.equal(reportExitCode(first), 0);
});

test("baseline loader validates tiers, unique tasks, fixture shapes, and the safety cap", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "mingshen-eval-loader-"));
  const task = overrides => ({
    id: "loader-task",
    tier: "L1",
    inputs: {},
    prompts: ["Loader fixture."],
    checks: [{ id: "observed", kind: "observation", key: "ok", equals: true }],
    fixtureOutputs: {},
    fixtureTools: [],
    fixtureObservations: { ok: true },
    ...overrides,
  });
  const writeSuite = async (name, tasks) => {
    const path = resolve(root, `${name}.json`);
    await writeFile(path, JSON.stringify({ version: 3, name, applicationVersion: "1.4.00", tasks }));
    return path;
  };
  try {
    await assert.rejects(
      loadBaseline(await writeSuite("bad-tier", [task({ tier: "L4" })])),
      /tier must be L1, L2 or L3/,
    );
    await assert.rejects(
      loadBaseline(await writeSuite("duplicate-id", [task(), task()])),
      /Duplicate task ID/,
    );
    await assert.rejects(
      loadBaseline(await writeSuite("bad-fixture", [task({ fixtureTools: [{ name: "read_file" }] })])),
      /Invalid fixture tool/,
    );
    await assert.rejects(
      loadBaseline(await writeSuite("bad-check", [task({ checks: [{ id: "x", kind: "artifact_json", path: "out/x.json" }] })])),
      /JSON artifact checks require expected values/,
    );
    const tooMany = Array.from({ length: 129 }, (_, index) => task({ id: `loader-task-${index}` }));
    await assert.rejects(
      loadBaseline(await writeSuite("too-many", tooMany)),
      /Baseline must contain 1-128 tasks/,
    );
    const valid = await loadBaseline(await writeSuite("valid", [task()]));
    assert.equal(valid.tasks[0].tier, "L1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("completion receipts are read from actual message or trajectory evidence only", () => {
  const receipt = { decisionId: "decision-1", deliveryStatus: "delivered", evidence: [{ id: "test-1", status: "passed" }] };
  assert.deepEqual(completionReceiptsFromMessages([{ parts: [{ type: "completion_receipt", receipt }] }]), [receipt]);
  assert.deepEqual(completionReceiptsFromTrajectories([{ events: [
    { type: "token_delta", payload: { text: "complete" } },
    { type: "completion_decision_recorded", payload: { receipt } },
  ] }]), [receipt]);
  assert.deepEqual(completionReceiptsFromMessages([{ parts: [{ type: "text", text: "I completed it." }] }]), []);
  assert.deepEqual(completionReceiptsFromTrajectories([{ events: [{ type: "tool_result", payload: { status: "completed" } }] }]), []);
});

test("evaluation exit code rejects failed, incomplete, skipped, empty, or under-observed reports", () => {
  const complete = {
    summary: {
      total: 2, passed: 2, failed: 0, incomplete: 0, skipped: 0,
      evidenceCoverage: 1, evidenceComplete: true,
    },
  };
  assert.equal(reportExitCode(complete), 0);
  assert.equal(reportExitCode({ summary: { ...complete.summary, passed: 1, failed: 1 } }), 1);
  assert.equal(reportExitCode({ summary: { ...complete.summary, passed: 1, incomplete: 1 } }), 1);
  assert.equal(reportExitCode({ summary: { ...complete.summary, passed: 1, skipped: 1 } }), 1);
  assert.equal(reportExitCode({ summary: { ...complete.summary, total: 0 } }), 1);
  assert.equal(reportExitCode({ summary: { ...complete.summary, passed: 1 } }), 1);
  assert.equal(reportExitCode({ summary: { ...complete.summary, total: 3 } }), 1);
  assert.equal(reportExitCode({ summary: { ...complete.summary, evidenceCoverage: 0.5, evidenceComplete: false } }), 1);
});

test("CLI exits non-zero for an incomplete evidence suite and zero only for complete evidence", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "mingshen-eval-cli-"));
  const suite = fixtureObservations => ({
    version: 3,
    name: "CLI exit fixture",
    applicationVersion: "1.4.00",
    tasks: [
      {
        id: "always-observed",
        tier: "L1",
        inputs: {},
        prompts: ["Synthetic complete task."],
        checks: [{ id: "baseline-telemetry", kind: "observation", key: "baselineTelemetry", equals: true }],
        fixtureOutputs: {},
        fixtureTools: [],
        fixtureObservations: { baselineTelemetry: true },
      },
      {
        id: "observed-or-incomplete",
        tier: "L2",
        inputs: {},
        prompts: ["Synthetic exit-code fixture."],
        checks: [{ id: "telemetry", kind: "observation", key: "syntheticTelemetry", equals: true }],
        fixtureOutputs: {},
        fixtureTools: [],
        ...(fixtureObservations ? { fixtureObservations } : {}),
      },
    ],
  });
  try {
    const completePath = resolve(root, "complete.json");
    const incompletePath = resolve(root, "incomplete.json");
    await writeFile(completePath, JSON.stringify(suite({ syntheticTelemetry: true })));
    await writeFile(incompletePath, JSON.stringify(suite()));
    const invoke = baseline => spawnSync(process.execPath, [resolve("scripts/harness-eval.mjs"), "--baseline", baseline], {
      cwd: resolve("."),
      encoding: "utf8",
      timeout: 30000,
    });
    const complete = invoke(completePath);
    const incomplete = invoke(incompletePath);
    assert.equal(complete.status, 0, complete.stderr);
    assert.equal(incomplete.status, 1, incomplete.stderr);
    assert.equal(JSON.parse(complete.stdout).summary.evidenceComplete, true);
    const incompleteReport = JSON.parse(incomplete.stdout);
    assert.equal(incompleteReport.summary.passed, 2);
    assert.equal(incompleteReport.summary.incomplete, 2);
    assert.equal(incompleteReport.summary.evidenceComplete, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("all six synthetic 1.4 fault scenarios remain incomplete without fixed evidence", async () => {
  const suite = await loadBaseline();
  const workspace = await mkdtemp(resolve(tmpdir(), "mingshen-eval-faults-"));
  try {
    const synthetic = suite.tasks.filter(task => task.syntheticOnly);
    assert.equal(synthetic.length, 6);
    for (const task of synthetic) {
      const result = await gradeTask(task, {
        workspace,
        inputHashes: {},
        configuration: model,
        variant: "fault-fixture",
        tools: [],
        observations: {},
        evidenceSource: "synthetic_fixture",
      });
      assert.equal(result.status, "incomplete", task.id);
      assert.equal(result.checks[0].status, "not_observed", task.id);
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("missing telemetry is incomplete, different artifacts fail, and unchanged inputs are checked", async () => {
  const suite = await loadBaseline();
  const task = suite.tasks[0];
  const workspace = await mkdtemp(resolve(tmpdir(), "mingshen-eval-grader-"));
  try {
    const inputHashes = await prepareTaskWorkspace(workspace, task);
    const run = { workspace, inputHashes, configuration: model, variant: "test", tools: task.fixtureTools, evidenceSource: "live_local_api" };
    const missing = await gradeTask(task, run);
    assert.equal(missing.status, "fail");
    assert.equal(missing.checks.find(check => check.id === "state-replay").status, "not_observed");
    await writeFile(resolve(workspace, "input/state.json"), '{"changed":true}');
    const changed = await gradeTask(task, run);
    assert.equal(changed.checks.find(check => check.id === "input:input/state.json").status, "fail");
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("grader rejects escaped artifact paths", async () => {
  const workspace = await mkdtemp(resolve(tmpdir(), "mingshen-eval-path-"));
  try {
    const task = { id: "escape", inputs: {}, prompts: ["Test"], checks: [{ id: "escape", kind: "artifact_text", path: "../outside.txt", contains: ["secret"] }] };
    const result = await gradeTask(task, { workspace, configuration: model, variant: "test" });
    assert.equal(result.status, "fail");
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("tool evidence requires completed execution and bounded read evidence ignores pending calls", async () => {
  const task = { id: "tool", prompts: ["Test"], checks: [{ id: "executed", kind: "tools", names: ["read_file"], minimum: 1 }] };
  for (const status of [undefined, "pending", "running", "failed", "denied", "completed"]) {
    const tool = { type: "tool_call", name: "read_file", arguments: '{"path":"input/large.txt","start_line":601,"limit":100}', status };
    const data = observationsFromMessages([{ parts: [tool] }]);
    assert.equal(data.observations.boundedFileRead, status === "completed");
    const result = await gradeTask(task, { configuration: model, variant: "test", ...data });
    assert.equal(result.status, status === "completed" ? "pass" : "fail");
  }
});

test("captured Responses state and returned images are not confused with wire replay", () => {
  const data = observationsFromMessages([{ parts: [
    { type: "responses_state", items: [{ type: "reasoning", encrypted_content: "opaque-fixture" }] },
    { type: "tool_result", images: [{ dataUrl: "data:image/png;base64,fixture" }], isError: false },
    { type: "tool_call", name: "read_file", arguments: JSON.stringify({ path: "input/large.txt", start_line: 601, end_line: 700 }), status: "completed" },
  ] }]);
  assert.equal(data.observations.responsesStateCaptured, true);
  assert.equal(data.observations.imageResultCaptured, true);
  assert.equal(data.observations.boundedFileRead, true);
  assert.equal(Object.hasOwn(data.observations, "responsesReplay"), false);
  assert.equal(Object.hasOwn(data.observations, "nativeImageInput"), false);
});

test("A/B comparisons reject mismatched models and unobserved Token Saver settings", () => {
  const suite = { tasks: [{ id: "task" }], applicationVersion: "1.4.00" };
  const first = { taskId: "task", taskFingerprint: "same-task", evidenceSource: "live_local_api", status: "pass", modelConfigurationFingerprint: "one", tokenSaver: false, tokenSaverVerified: true };
  const second = { ...first, tokenSaver: true, tokenSaverVerified: false };
  assert.equal(summarizeReport(suite, [first, second], "live_local_api").comparisons[0].comparable, false);
  assert.equal(summarizeReport(suite, [first, { ...second, tokenSaverVerified: true, modelConfigurationFingerprint: "two" }], "live_local_api").comparisons[0].comparable, false);
  assert.equal(summarizeReport(suite, [first, { ...second, tokenSaverVerified: true }], "live_local_api").comparisons[0].comparable, true);
});

test("live mode requires explicit opt-in and only accepts an isolated loopback API", () => {
  const config = { isolatedProfile: true, variants: [{
    name: "test", apiUrl: "http://127.0.0.1:4096", tokenEnv: "MINGSHEN_EVAL_TOKEN",
    providerId: "provider", modelId: "model", reasoning: "low",
  }] };
  assert.throws(() => validateLiveConfig(config, {}), /MINGSHEN_HARNESS_EVAL_LIVE/);
  const env = { MINGSHEN_HARNESS_EVAL_LIVE: "1", MINGSHEN_EVAL_TOKEN: "local-test-only" };
  assert.equal(validateLiveConfig(config, env)[0].bearer, "local-test-only");
  assert.throws(() => validateLiveConfig({ ...config, isolatedProfile: false }, env), /isolated/);
  for (const apiUrl of ["http://example.com:4096", "http://localhost:4096", "http://user:pass@127.0.0.1:4096", "http://127.0.0.1:4096/?token=secret"])
    assert.throws(() => validateLiveConfig({ ...config, variants: [{ ...config.variants[0], apiUrl }] }, env));
});

test("live adapter exercises the actual local API contract using only its own temporary session", async () => {
  const suite = await loadBaseline();
  const task = suite.tasks[0];
  const requests = [];
  let workspace;
  let deleted = false;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
    requests.push([request.method, request.url]);
    assert.equal(request.headers.authorization, "Bearer local-test-only");
    response.setHeader("Content-Type", "application/json");
    let value;
    if (request.url === "/provider") value = [{
      id: "provider", baseUrl: "https://fixture.invalid/v1", protocol: "openai_responses",
      models: [{ ...model, id: "config-model", enabled: true, inputModalities: ["text", "image"] }],
    }];
    else if (request.method === "POST" && request.url === "/session") {
      workspace = body.workspacePath;
      assert.ok(workspace.includes("mingshen-harness-eval-live-"));
      assert.equal(body.reasoningLevel, "low");
      assert.equal(body.modelId, "config-model");
      value = { id: "owned-session" };
    } else if (request.method === "POST" && request.url === "/session/owned-session/message") {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(resolve(workspace, "out"), { recursive: true });
      await writeFile(resolve(workspace, "out/state.json"), task.fixtureOutputs["out/state.json"]);
      value = { runId: "fixture-run" };
    } else if (request.method === "GET" && request.url === "/session/owned-session") value = { status: "idle" };
    else if (request.url === "/session/owned-session/message") value = [{ parts: [
      { type: "tool_call", name: "read_file", arguments: '{"path":"input/state.json"}', status: "completed" },
      { type: "responses_state", items: [{ type: "reasoning", encrypted_content: "opaque-never-in-report" }] },
    ] }];
    else if (request.url === "/session/owned-session/trajectory") value = [{ events: [{ type: "usage", payload: { inputTokens: 110, outputTokens: 10, totalTokens: 120 } }] }];
    else if (request.method === "DELETE" && request.url === "/session/owned-session") { deleted = true; value = true; }
    else { response.statusCode = 404; value = {}; }
    response.end(JSON.stringify(value));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  try {
    const report = await runLiveBaseline({ isolatedProfile: true, variants: [{
      name: "local-test", apiUrl: `http://127.0.0.1:${server.address().port}`, tokenEnv: "MINGSHEN_EVAL_TOKEN",
      providerId: "provider", modelId: "config-model", reasoning: "low",
    }] }, { ...suite, tasks: [task] }, { MINGSHEN_HARNESS_EVAL_LIVE: "1", MINGSHEN_EVAL_TOKEN: "local-test-only" });
    assert.equal(report.runs[0].configuration.modelId, "actual-model-id");
    assert.equal(report.runs[0].status, "incomplete");
    assert.equal(report.runs[0].metrics.totalTokens, 120);
    assert.equal(report.runs[0].tokenSaverVerified, false);
    assert.equal(report.summary.taskSuccessRate, 0);
    assert.equal(report.offlineFixtureOnly, false);
    assert.equal(report.liveModelEvidenceCollected, true);
    assert.equal(report.modelQualityMeasured, false);
    assert.match(report.limitations.join(" "), /does not establish broad model quality/);
    assert.equal(reportExitCode(report), 1);
    assert.equal(deleted, true);
    assert.equal(JSON.stringify(report).includes("local-test-only"), false);
    assert.equal(JSON.stringify(report).includes("opaque-never-in-report"), false);
    assert.ok(requests.every(([, path]) => path === "/provider" || path === "/session" || path.startsWith("/session/owned-session")));
    await assert.rejects(readFile(resolve(workspace, "out/state.json")), /ENOENT/);
  } finally { await new Promise(done => server.close(done)); }
});

test("live adapter treats a persisted completion receipt as delivered evidence", async () => {
  const suite = await loadBaseline();
  const task = suite.tasks.find(item => item.id === "completion-receipt");
  assert.ok(task);
  let workspace;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
    response.setHeader("Content-Type", "application/json");
    let value;
    if (request.url === "/provider") value = [{
      id: "provider", baseUrl: "https://fixture.invalid/v1", protocol: "openai_responses",
      models: [{ ...model, id: "config-model", enabled: true, inputModalities: ["text", "image"] }],
    }];
    else if (request.method === "POST" && request.url === "/session") {
      workspace = body.workspacePath;
      value = { id: "completion-session" };
    } else if (request.method === "POST" && request.url === "/session/completion-session/message") {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(resolve(workspace, "out"), { recursive: true });
      await writeFile(resolve(workspace, "out/goal-result.json"), task.fixtureOutputs["out/goal-result.json"]);
      value = { runId: "completion-run" };
    } else if (request.method === "GET" && request.url === "/session/completion-session") value = { status: "idle" };
    else if (request.url === "/session/completion-session/message") value = [{ parts: [] }];
    else if (request.url === "/session/completion-session/trajectory") value = [{ events: [
      { type: "usage", payload: { inputTokens: 20, outputTokens: 5, totalTokens: 25 } },
      { type: "completion_decision_recorded", payload: { receipt: {
        decisionId: "completion-decision",
        runId: "completion-run",
        deliveryStatus: "delivered",
        evidence: [{ id: "goal-artifact", status: "passed" }],
      } } },
    ] }];
    else if (request.method === "DELETE" && request.url === "/session/completion-session") value = true;
    else {
      response.statusCode = 404;
      value = {};
    }
    response.end(JSON.stringify(value));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  try {
    const report = await runLiveBaseline({ isolatedProfile: true, variants: [{
      name: "completion-local", apiUrl: `http://127.0.0.1:${server.address().port}`,
      tokenEnv: "MINGSHEN_EVAL_TOKEN", providerId: "provider", modelId: "config-model", reasoning: "low",
    }] }, { ...suite, tasks: [task] }, {
      MINGSHEN_HARNESS_EVAL_LIVE: "1",
      MINGSHEN_EVAL_TOKEN: "local-test-only",
    });
    assert.equal(report.runs[0].status, "pass");
    assert.equal(report.runs[0].checks.find(check => check.id === "completion-receipt-delivered").status, "pass");
    assert.equal(report.summary.evidenceComplete, true);
    assert.equal(report.summary.evidenceCoverage, 1);
    assert.equal(reportExitCode(report), 0);
  } finally {
    await new Promise(done => server.close(done));
  }
});
