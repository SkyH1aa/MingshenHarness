const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { Worker } = require("node:worker_threads");

const root = path.resolve(__dirname, "..");
const desktop = createRequire(path.join(root, "apps/desktop/package.json"));
const load = desktop("jiti").createJiti(path.join(root, "package.json"), { fsCache: false });
const { openDatabase } = load("./apps/desktop/src/main/storage/database.ts");
const { Repository } = load("./apps/desktop/src/main/storage/repository.ts");
const {
  TaskSchedulerService,
  SCHEDULER_PAGE_LIMIT,
  SCHEDULER_EVENT_LIMIT,
  SCHEDULER_CHILD_LIMIT,
  SCHEDULER_EVENT_BYTE_BUDGET,
} = load("./apps/desktop/src/main/scheduler/task-scheduler-service.ts");

const smallRoots = 7_200;
const totalRuns = 100_000;
const longMessageCount = 20_000;
const messageTextBytes = 8_192;
const detailEventCount = 300;
const detailChildCount = 96;
const detailStepCount = 240;
const detailClaimCount = 144;
const repetitionCount = 12;
const workerSetting = process.env.MSH_1392_SCHEDULER_WORKER ?? "0";
assert.ok(["0", "1"].includes(workerSetting), "MSH_1392_SCHEDULER_WORKER must be 0 or 1");
const workerEnabled = workerSetting === "1";
const detailRootId = "root-run-000000001";
const detailSessionId = "root-session-000000001";
const epoch = Date.parse("2026-01-01T00:00:00.000Z");
let serviceClockMs = Date.parse("2026-12-04T00:00:00.000Z");
const clock = () => new Date(serviceClockMs);
const timestamp = (offset) => new Date(epoch + offset).toISOString();
const identifier = (prefix, index) => `${prefix}-${String(index).padStart(9, "0")}`;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const ms = (value) => Number(value.toFixed(3));
const sleep = (delay) => new Promise((resolve) => setTimeout(resolve, delay));
const statuses = ["accepted", "preparing", "running", "waiting_approval", "waiting_user", "completed", "failed", "interrupted", "blocked_policy"];
const snapshotPaths = [
  "apps/desktop/src/main/scheduler/task-scheduler-service.ts",
  "apps/desktop/src/main/storage/database.ts",
  "apps/desktop/src/main/storage/repository.ts",
  "apps/desktop/src/shared/scheduler.ts",
  "scripts/v1392-scheduler-performance.cjs",
  ...(workerEnabled ? [
    "apps/desktop/src/main/scheduler/task-scheduler-reader.ts",
    "apps/desktop/src/main/scheduler/task-scheduler-worker.ts",
    "apps/desktop/src/main/scheduler/task-scheduler-worker-protocol.ts",
  ] : []),
];

function distribution(values) {
  if (!values.length) return { count: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: values.length,
    minMs: ms(sorted[0]),
    medianMs: ms(sorted[Math.floor((values.length - 1) / 2)]),
    p95Ms: ms(sorted[Math.ceil(values.length * 0.95) - 1]),
    maxMs: ms(sorted.at(-1)),
  };
}

function sources() {
  return snapshotPaths.map((relative) => {
    const bytes = fs.readFileSync(path.join(root, relative));
    return { path: relative, bytes: bytes.length, sha256: sha256(bytes) };
  });
}

function safeError(cause, temporary) {
  return String(cause.stack || cause).replaceAll(temporary, "[synthetic-temporary]");
}

async function main() {
  const parent = fs.realpathSync(os.tmpdir());
  const capacity = fs.statfsSync(parent);
  assert.ok(capacity.bavail * capacity.bsize >= 1_024 ** 3, "The isolated fixture requires at least 1 GiB free space");
  const temporary = await fsp.mkdtemp(path.join(parent, "msh-v1392-scheduler-perf-"));
  const output = path.join(root, ".impeccable/review", `v1392-scheduler-performance-${Date.now()}.json`);
  const databaseFile = path.join(temporary, "synthetic.sqlite");
  const sourceBefore = sources();
  const report = {
    version: desktop("./package.json").version,
    startedAt: new Date().toISOString(),
    command: `${workerEnabled ? "MSH_1392_SCHEDULER_WORKER=1 " : ""}node scripts/v1392-scheduler-performance.cjs`,
    environment: {
      node: process.version, executable: process.execPath, platform: process.platform,
      architecture: process.arch, osRelease: os.release(), cpuModel: os.cpus()[0]?.model,
      logicalCpus: os.cpus().length, totalMemoryBytes: os.totalmem(), freeMemoryAtStartBytes: os.freemem(),
    },
    sources: sourceBefore,
    workload: {
      smallRootRuns: smallRoots, totalRuns, longMessageCount, messageTextBytes,
      detailEventCount, detailChildCount, detailStepCount, detailClaimCount, repetitionCount, workerEnabled,
      description: "Synthetic persisted root, SubAgent and team runs with real session/run foreign keys and durable child/team links. Messages and event payloads are ordinary UTF-8 test text. No model, network, shell, GUI or user profile is used.",
    },
    gates: {
      pageMaximum: SCHEDULER_PAGE_LIMIT, detailEventMaximum: SCHEDULER_EVENT_LIMIT,
      detailChildrenMaximum: SCHEDULER_CHILD_LIMIT, eventByteBudget: SCHEDULER_EVENT_BYTE_BUDGET,
      strictCursorTraversal: true, exactIdsAndClassifications: true, noMessageOrTrajectorySql: true,
      forbiddenRepositoryCatalogReads: true,
      timingBoundary: "Functional and bounded-data assertions are strict. Response times are reported distributions; no invented numeric SLO is used as evidence of universal smoothness.",
    },
    sql: { statements: [], invocations: 0, forbidden: [] },
    measurements: {}, phases: [], passed: false, cleaned: false,
    boundaries: [
      "These measurements exercise the current TypeScript TaskSchedulerService and SQLite source directly, not IPC serialization or a painted Electron frame.",
      "Synthetic counts do not represent a user's actual work. The intentionally long conversation is used only to detect unrelated-message reads.",
      "A deterministic service clock makes durations and cursor timestamps reproducible. Immediate invalidation is measured separately from a dirty-cache refresh after a 6-second clock advance.",
      "Repeated synchronous queries yield between samples so heartbeat delay is measured without intentionally blocking a whole test loop.",
      "No full release build or installation is performed; the source hashes bind this service benchmark independently of renderer acceptance.",
      "The optional Worker phase exercises the actual TaskSchedulerReader and Worker protocol against the same database. Only its trusted worker entry is bootstrapped from TypeScript with jiti; it is not acceptance of the final compiled Electron Worker path or a painted renderer.",
    ],
  };
  let database;
  let heartbeat;
  const expected = new Map();
  const sqlRecords = new Map();
  const summarizedSql = () => [...sqlRecords.values()].map(({ samples, ...statement }) => ({
    ...statement, timings: distribution(samples),
  }));
  let historyHash;
  try {
    assert.equal(report.version, "1.4.00");
    assert.equal(SCHEDULER_PAGE_LIMIT, 80);
    assert.equal(SCHEDULER_EVENT_LIMIT, 128);
    assert.equal(SCHEDULER_CHILD_LIMIT, 80);
    assert.equal(SCHEDULER_EVENT_BYTE_BUDGET, 2 * 1_024 ** 2);
    database = openDatabase(databaseFile);
    const repository = new Repository(database);
    const sessionInsert = database.prepare(`insert into sessions(
      id,title,provider_id,model_id,workspace_path,system_prompt,reasoning_level,permission_mode,
      execution_mode,patch_only,status,archived,pinned,created_at,updated_at,last_opened_at,
      parent_session_id,forked_from_message_id,agent_mode,chat_group_id,agent_profile_id
    ) values(?,?,null,null,?,'',null,'request_approval','host',0,'idle',0,0,?,?,?, ?,null,'code',null,?)`);
    const runInsert = database.prepare(`insert into runtime_runs(
      id,session_id,status,source,created_at,started_at,updated_at,completed_at
    ) values(?,?,?,'performance-fixture',?,?,?,?)`);
    const settingInsert = database.prepare("insert or replace into app_settings(key,value_json,updated_at) values(?,?,?)");
    const addRun = (id, sessionId, status, at, mode, parentSessionId = null, parentRunId = null) => {
      const terminal = ["completed", "failed", "interrupted", "blocked_policy"].includes(status);
      sessionInsert.run(sessionId, `Synthetic ${mode} ${id}`, temporary, at, at, at, parentSessionId, parentSessionId ? "general" : "primary");
      runInsert.run(id, sessionId, status, at, at, at, terminal ? at : null);
      expected.set(id, { sessionId, status, mode, createdAt: at });
      if (parentRunId) settingInsert.run(`scheduler.parentRun.${id}`, JSON.stringify({ parentRunId, parentSessionId }), at);
    };
    const seedStarted = performance.now();
    database.exec("begin immediate");
    try {
      for (let index = 0; index < smallRoots; index++) {
        const id = identifier("root-run", index), sessionId = identifier("root-session", index);
        const mode = ["single", "subagent", "team"][index % 3];
        const status = statuses[Math.floor(index / 3) % statuses.length];
        const at = timestamp(Math.floor(index / 3) * 10);
        addRun(id, sessionId, status, at, mode);
        if (mode === "single") continue;
        const childCount = id === detailRootId ? detailChildCount : 1;
        const childIds = [];
        const memberRuns = [];
        for (let childIndex = 0; childIndex < childCount; childIndex++) {
          const childId = `${id}-child-${String(childIndex).padStart(3, "0")}`;
          const childSessionId = `${sessionId}-child-${String(childIndex).padStart(3, "0")}`;
          addRun(childId, childSessionId, status, at, mode === "team" ? "team" : "subagent", sessionId, id);
          childIds.push(childId);
          memberRuns.push({ memberId: "member-1", taskId: childId, agentProfileId: "general", childSessionId, childRunId: childId,
            status: "completed", startedAt: at, completedAt: at, error: null });
        }
        settingInsert.run(`scheduler.children.${id}`, JSON.stringify({ runIds: childIds.slice(-80), total: childCount }), at);
        if (mode === "team") {
          const record = {
            snapshot: { runId: id, sessionId, teamId: "synthetic-team", teamName: "Synthetic Team", teamRevision: 1,
              rules: "Only synthetic test work.", startedAt: at,
              members: [{ id: "member-1", agentProfileId: "general", profileName: "General", profileRole: "subagent",
                modelId: null, readOnly: false, role: "Implementation", rules: "Use the synthetic workspace." }] },
            members: memberRuns,
          };
          settingInsert.run(`agentTeams.run.${id}`, JSON.stringify(record), at);
        }
      }
      database.exec("commit");
    } catch (cause) { database.exec("rollback"); throw cause; }
    report.smallFixture = { runs: expected.size, creationMs: ms(performance.now() - seedStarted) };

    const poisonedRepository = new Proxy(repository, {
      get(target, key) {
        if (["getMessages", "listSessions", "listWorkspaceSessions", "listChildSessions", "listTrajectory"].includes(String(key)))
          return () => { throw new Error(`Unbounded repository read: ${String(key)}`); };
        const member = Reflect.get(target, key, target);
        return typeof member === "function" ? member.bind(target) : member;
      },
    });
    const observedDatabase = new Proxy(database, {
      get(target, key) {
        if (key === "prepare") return (sql) => {
          assert.equal(/\b(?:from|join)\s+(?:messages|trajectories)\b/i.test(sql), false,
            "The scheduler must never query message/trajectory content");
          const statement = target.prepare(sql);
          const normalized = sql.replace(/\s+/g, " ").trim();
          if (!sqlRecords.has(normalized)) sqlRecords.set(normalized, { sql: normalized, calls: 0, maximumRows: 0, samples: [] });
          const observation = sqlRecords.get(normalized);
          return new Proxy(statement, {
            get(subject, operation) {
              const value = Reflect.get(subject, operation, subject);
              if (typeof value !== "function") return value;
              return (...args) => {
                const started = performance.now();
                const output = Reflect.apply(value, subject, args);
                if (["all", "get", "iterate"].includes(String(operation))) {
                  report.sql.invocations++;
                  observation.calls++;
                  if (operation !== "iterate") observation.samples.push(performance.now() - started);
                  if (operation === "all") observation.maximumRows = Math.max(observation.maximumRows, output.length);
                  if (operation === "get") observation.maximumRows = Math.max(observation.maximumRows, output ? 1 : 0);
                }
                return output;
              };
            },
          });
        };
        const member = Reflect.get(target, key, target);
        return typeof member === "function" ? member.bind(target) : member;
      },
    });
    const constructorStarted = performance.now();
    const service = new TaskSchedulerService(observedDatabase, poisonedRepository, { now: clock });
    report.smallFixture.schedulerInitializationMs = ms(performance.now() - constructorStarted);
    const calls = [];
    const measure = async (label, operation) => {
      await sleep(20);
      const started = performance.now();
      const value = operation();
      const elapsedMs = performance.now() - started;
      calls.push({ label, elapsedMs });
      return { value, elapsedMs };
    };
    const ensurePage = (page, requestedLimit = 80) => {
      assert.ok(page.tasks.length <= Math.min(SCHEDULER_PAGE_LIMIT, requestedLimit));
      assert.equal(page.hasMore, page.nextCursor !== null);
      assert.ok(Buffer.byteLength(JSON.stringify(page)) < 256 * 1_024, "A bounded task page exceeded 256 KiB");
      for (const task of page.tasks) {
        const fixture = expected.get(task.runId);
        assert.ok(fixture, `Unexpected run ${task.runId}`);
        assert.equal(task.sessionId, fixture.sessionId);
        assert.equal(task.status, fixture.status);
        assert.equal(task.mode, fixture.mode, task.runId);
        assert.equal(task.createdAt, fixture.createdAt);
      }
    };
    const countExpected = () => {
      const counts = { total: expected.size, active: 0, waiting: 0, completed: 0, failed: 0, interrupted: 0, single: 0, subagent: 0, team: 0 };
      for (const run of expected.values()) {
        counts[run.mode]++;
        if (["accepted", "preparing", "running"].includes(run.status)) counts.active++;
        else if (["waiting_approval", "waiting_user"].includes(run.status)) counts.waiting++;
        else if (["failed", "blocked_policy"].includes(run.status)) counts.failed++;
        else counts[run.status]++;
      }
      return counts;
    };
    const groupMetrics = (prefix) => Object.fromEntries([...new Set(calls.filter((call) => call.label.startsWith(prefix)).map((call) => call.label))]
      .map((label) => [label, distribution(calls.filter((call) => call.label === label).map((call) => call.elapsedMs))]));

    const heartbeatValues = [];
    let lastTick = performance.now();
    heartbeat = setInterval(() => {
      const tick = performance.now();
      heartbeatValues.push(Math.max(0, tick - lastTick - 16));
      lastTick = tick;
    }, 16);
    const smallCold = await measure("small.cold", () => service.list({ limit: 80 }));
    ensurePage(smallCold.value);
    assert.deepEqual(smallCold.value.counts, countExpected());
    const beforeLongHistory = smallCold.value.tasks;
    const seen = new Set();
    let cursor = null, traversalPages = 0;
    const traversalStarted = performance.now();
    do {
      const { value: page } = await measure("small.traversal", () => service.list({ limit: 80, cursor }));
      ensurePage(page);
      for (const task of page.tasks) {
        assert.ok(!seen.has(task.runId), `Duplicate cursor result ${task.runId}`);
        seen.add(task.runId);
      }
      cursor = page.nextCursor;
      traversalPages++;
      assert.ok(traversalPages <= Math.ceil(expected.size / 80));
    } while (cursor);
    assert.deepEqual([...seen].sort(), [...expected.keys()].sort());
    report.smallTraversal = { pages: traversalPages, ids: seen.size, sha256: sha256([...seen].sort().join("\n")), wallMs: ms(performance.now() - traversalStarted) };
    report.phases.push("Exact full traversal of all mixed tasks, including equal creation timestamps and durable parent/team links.");

    for (const mode of ["single", "subagent", "team"]) {
      const { value: page } = await measure(`small.mode.${mode}`, () => service.list({ mode, limit: 80 }));
      ensurePage(page);
      assert.ok(page.tasks.length > 0 && page.tasks.every((task) => task.mode === mode));
    }
    for (const status of statuses) {
      const { value: page } = await measure(`small.status.${status}`, () => service.list({ status, limit: 80 }));
      ensurePage(page);
      assert.ok(page.tasks.length > 0 && page.tasks.every((task) => task.status === status));
    }
    const searchIds = new Set();
    let searchCursor = null;
    do {
      const searched = service.list({ search: detailRootId, limit: 80, cursor: searchCursor });
      ensurePage(searched);
      for (const task of searched.tasks) {
        assert.ok(!searchIds.has(task.runId), "Search cursor duplicated a matching task");
        searchIds.add(task.runId);
      }
      searchCursor = searched.nextCursor;
    } while (searchCursor);
    assert.deepEqual([...searchIds].sort(), [...expected.keys()].filter((id) => id.includes(detailRootId)).sort());
    assert.ok(searchIds.has(detailRootId));
    assert.throws(() => service.list({ mode: "single", cursor: smallCold.value.nextCursor }), /cursor|filter/i);
    assert.throws(() => service.list({ cursor: "not-json" }), /cursor/i);

    const historySeedStarted = performance.now();
    const message = database.prepare("insert into messages(id,session_id,seq,role,parts_json,created_at) values(?,?,?,?,?,?)");
    const historyDigest = createHash("sha256");
    database.exec("begin immediate");
    try {
      for (let index = 0; index < longMessageCount; index++) {
        const text = `${String(index).padStart(8, "0")}\n${"Synthetic long history. ".repeat(420)}`.slice(0, messageTextBytes);
        assert.equal(Buffer.byteLength(text), messageTextBytes);
        const parts = JSON.stringify([{ type: "text", text }]);
        historyDigest.update(parts);
        message.run(identifier("message", index), detailSessionId, index + 1, index % 2 ? "assistant" : "user", parts, timestamp(index));
      }
      database.exec("commit");
    } catch (cause) { database.exec("rollback"); throw cause; }
    historyHash = historyDigest.digest("hex");
    report.longHistory = { messages: longMessageCount, textBytes: longMessageCount * messageTextBytes, creationMs: ms(performance.now() - historySeedStarted), sha256: historyHash };
    service.invalidate();
    const afterHistory = await measure("small.afterLongHistory", () => service.list({ limit: 80 }));
    ensurePage(afterHistory.value);
    assert.deepEqual(afterHistory.value.tasks, beforeLongHistory);
    assert.deepEqual(afterHistory.value.counts, countExpected());
    report.phases.push("A 20,000-message/160 MiB conversation leaves the scheduler page and counts unchanged; message SQL and full repository reads are forbidden.");

    database.exec("begin immediate");
    try {
      const event = database.prepare("insert into runtime_events(session_id,run_id,seq,type,payload_json,byte_size,created_at) values(?,?,?,?,?,?,?)");
      for (let index = 0; index < detailEventCount; index++) {
        const detail = `Synthetic event ${index}. ${"x".repeat(index % 8 === 0 ? 96 * 1_024 : 32 * 1_024)}`;
        const payload = JSON.stringify({ type: "activity", activity: { status: "completed", title: `Event ${index}`, toolName: "synthetic", detail } });
        event.run(detailSessionId, detailRootId, index + 1, "activity", payload, Buffer.byteLength(payload), timestamp(index));
      }
      const todo = database.prepare("insert into session_todos(session_id,id,content,status,priority,updated_at) values(?,?,?,?,?,?)");
      for (let index = 0; index < detailStepCount; index++)
        todo.run(detailSessionId, identifier("step", index), `Synthetic step ${index}`, "pending", "medium", timestamp(index));
      const claim = database.prepare(`insert into plan_step_claims(id,session_id,generation,step_id,owner_session_id,owner_run_id,
        agent_profile_id,status,lease_until,heartbeat_at,attempt,revision,claim_version,summary,evidence_json,created_at,updated_at)
        values(?,?,1,?,?,?,'general','completed',?,?,1,0,1,?,'[]',?,?)`);
      for (let index = 0; index < detailClaimCount; index++)
        claim.run(identifier("claim", index), detailSessionId, identifier("step", index), detailSessionId, detailRootId,
          timestamp(index), timestamp(index), `Synthetic completed claim ${index}`, timestamp(index), timestamp(index));
      database.exec("commit");
    } catch (cause) { database.exec("rollback"); throw cause; }
    const { value: detail } = await measure("small.detail", () => service.detail(detailRootId));
    assert.equal(detail.task.runId, detailRootId);
    assert.equal(detail.events.length, 128);
    assert.equal(detail.children.length, 80);
    assert.equal(detail.steps.length, 200);
    assert.equal(detail.claims.length, 128);
    assert.deepEqual(detail.truncated, { events: true, children: true, steps: true, claims: true });
    assert.ok(detail.events.every((event) => event.summary.length <= 2_000));
    assert.ok(detail.events.some((event) => event.summary.includes("preview budget")));
    assert.ok(Buffer.byteLength(JSON.stringify(detail)) < 1_024 ** 2, "Detail DTO must remain below 1 MiB despite large event data");
    for (let repetition = 0; repetition < repetitionCount; repetition++) {
      const { value } = await measure("small.detail.repeat", () => service.detail(detailRootId));
      assert.deepEqual(value.truncated, detail.truncated);
    }
    report.detail = { events: detail.events.length, children: detail.children.length, steps: detail.steps.length, claims: detail.claims.length,
      truncated: detail.truncated, serializedBytes: Buffer.byteLength(JSON.stringify(detail)) };

    const expansionStarted = performance.now();
    database.exec("begin immediate");
    try {
      for (let index = expected.size; expected.size < totalRuns; index++) {
        const id = identifier("expanded-run", index), sessionId = identifier("expanded-session", index);
        addRun(id, sessionId, statuses[index % statuses.length], timestamp(1_000_000 + Math.floor(index / 3)), "single");
      }
      database.exec("commit");
    } catch (cause) { database.exec("rollback"); throw cause; }
    report.largeFixture = { runs: expected.size, expansionMs: ms(performance.now() - expansionStarted) };
    service.invalidate();
    serviceClockMs += 6_000;
    const { value: largeCold } = await measure("large.cold", () => service.list({ limit: 80 }));
    ensurePage(largeCold);
    assert.deepEqual(largeCold.counts, countExpected());
    for (let repetition = 0; repetition < repetitionCount; repetition++) {
      const { value: hot } = await measure("large.hot", () => service.list({ limit: 80 }));
      ensurePage(hot);
      assert.deepEqual(hot.counts, countExpected());
      service.invalidate();
      const { value: throttled } = await measure("large.invalidatedThrottled", () => service.list({ limit: 80 }));
      ensurePage(throttled);
      assert.deepEqual(throttled.counts, countExpected());
      service.invalidate();
      serviceClockMs += 6_000;
      const { value: invalidated } = await measure("large.invalidatedRefresh", () => service.list({ limit: 80 }));
      ensurePage(invalidated);
      assert.deepEqual(invalidated.counts, countExpected());
    }
    for (const mode of ["single", "subagent", "team"]) {
      const { value: filtered } = await measure(`large.mode.${mode}`, () => service.list({ mode, limit: 80 }));
      ensurePage(filtered);
      assert.ok(filtered.tasks.length > 0 && filtered.tasks.every((task) => task.mode === mode));
    }
    report.largeModeTraversal = {};
    for (const mode of ["subagent", "team"]) {
      const filteredIds = new Set();
      const expectedIds = [...expected].filter(([, run]) => run.mode === mode).map(([id]) => id).sort();
      let filteredCursor = null, filteredPages = 0;
      do {
        const { value: page } = await measure(`large.modeTraversal.${mode}`,
          () => service.list({ mode, limit: 80, cursor: filteredCursor }));
        ensurePage(page);
        for (const task of page.tasks) {
          assert.equal(task.mode, mode);
          assert.ok(!filteredIds.has(task.runId), `Duplicate ${mode} cursor result ${task.runId}`);
          filteredIds.add(task.runId);
        }
        filteredCursor = page.nextCursor;
        filteredPages++;
        assert.ok(filteredPages <= Math.ceil(expectedIds.length / 80));
      } while (filteredCursor);
      assert.deepEqual([...filteredIds].sort(), expectedIds);
      report.largeModeTraversal[mode] = {
        pages: filteredPages, ids: filteredIds.size, sha256: sha256(expectedIds.join("\n")),
      };
      for (let repetition = 0; repetition < repetitionCount; repetition++) {
        const { value: empty } = await measure(`large.modeEmpty.${mode}`,
          () => service.list({ mode, search: "absent-performance-task-1392", limit: 80 }));
        ensurePage(empty);
        assert.deepEqual(empty.tasks, []);
        assert.equal(empty.hasMore, false);
        assert.equal(empty.nextCursor, null);
      }
    }
    report.phases.push("100,000 persisted tasks measured for cold, warm and invalidated-list costs, mode filters, exact sparse-mode pagination and repeated empty sparse-mode search.");
    report.measurements = { ...groupMetrics("small."), ...groupMetrics("large.") };
    await sleep(20);
    clearInterval(heartbeat);
    heartbeat = null;
    report.heartbeat = { intervalMs: 16, lateness: distribution(heartbeatValues), boundary: "Includes synthetic fixture creation and source-service samples; it is not an Electron renderer FPS measurement." };
    if (workerEnabled) {
      const {
        TaskSchedulerReader, SCHEDULER_READER_MAX_PENDING, SCHEDULER_READER_TIMEOUT_MS,
      } = load("./apps/desktop/src/main/scheduler/task-scheduler-reader.ts");
      const workerSource = [
        "const {createRequire}=require('node:module');",
        `const appRequire=createRequire(${JSON.stringify(path.join(root, "apps/desktop/package.json"))});`,
        `const load=appRequire('jiti').createJiti(${JSON.stringify(path.join(root, "package.json"))},{fsCache:false});`,
        `load(${JSON.stringify(path.join(root, "apps/desktop/src/main/scheduler/task-scheduler-worker.ts"))});`,
      ].join("\n");
      const expectedCounts = countExpected();
      const workerCalls = [];
      const workerHeartbeats = [];
      const workers = [];
      let workerTimer, reader;
      let lastWorkerTick = performance.now();
      const workerReport = report.worker = {
        startedAt: new Date().toISOString(), passed: false, measurements: {},
        configuration: { maximumPending: SCHEDULER_READER_MAX_PENDING, timeoutMs: SCHEDULER_READER_TIMEOUT_MS,
          detailRepetitions: repetitionCount, refreshRepetitions: 4, refreshWaitMs: 5_200,
          hostHeartbeatIntervalMs: 16, bootstrapSha256: sha256(workerSource) },
        workers,
        boundaries: [
          "Actual Node Worker threads execute the unmodified source Worker runtime with its own read-only SQLite connection; no worker message or query is mocked.",
          "The injected factory changes only the source entry bootstrap from the .js production path to the same .ts runtime. workerData, empty execArgv and the 128 MiB old-generation resource limit are preserved.",
          "Cold wall time includes jiti Worker startup and therefore is not the packaged JavaScript startup time. Hot samples may hit the Reader's declared 750 ms cache; invalidated samples always dispatch a Worker message.",
          "Dirty refresh samples wait 5.2 real seconds before invalidation to exceed the source counter cache's 5-second minimum. These are distinct from immediate dirty-cache samples.",
          "Host event-loop heartbeat is sampled only during Worker API operations and their deliberate waits, after fixture construction. It is not renderer FPS or physical input latency.",
        ],
      };
      const observeWorkerCall = async (label, operation) => {
        await sleep(20);
        const started = performance.now();
        const value = await operation();
        workerCalls.push({ label, elapsedMs: performance.now() - started });
        return value;
      };
      const validateWorkerPage = (page, limit = 80) => {
        ensurePage(page, limit);
        assert.deepEqual(page.counts, expectedCounts);
      };
      try {
        assert.equal(SCHEDULER_READER_MAX_PENDING, 8);
        reader = new TaskSchedulerReader(database, {
          createWorker(file, options) {
            assert.equal(path.resolve(file), path.join(root, "apps/desktop/src/main/scheduler/task-scheduler-worker.js"));
            assert.deepEqual(options.execArgv, []);
            assert.deepEqual(options.resourceLimits, { maxOldGenerationSizeMb: 128 });
            assert.equal(options.workerData.databasePath, databaseFile);
            const worker = new Worker(workerSource, { ...options, eval: true });
            const observation = { threadId: worker.threadId, startedAt: new Date().toISOString(),
              requests: 0, messages: 0, error: null, exitCode: null, exited: false };
            workers.push(observation);
            const postMessage = worker.postMessage.bind(worker);
            worker.postMessage = (...arguments_) => {
              observation.requests++;
              return postMessage(...arguments_);
            };
            worker.on("message", () => { observation.messages++; });
            worker.once("error", (cause) => { observation.error = safeError(cause, temporary); });
            worker.once("exit", (code) => {
              observation.exitCode = code; observation.exited = true; observation.exitedAt = new Date().toISOString();
            });
            return worker;
          },
        });
        workerTimer = setInterval(() => {
          const tick = performance.now();
          workerHeartbeats.push(Math.max(0, tick - lastWorkerTick - 16));
          lastWorkerTick = tick;
        }, 16);
        validateWorkerPage(await observeWorkerCall("coldStartup", () => reader.list({ limit: 80 })));
        for (let repetition = 0; repetition < repetitionCount; repetition++) {
          validateWorkerPage(await observeWorkerCall("hot", () => reader.list({ limit: 80 })));
          reader.invalidate();
          validateWorkerPage(await observeWorkerCall("invalidatedThrottled", () => reader.list({ limit: 80 })));
        }
        for (let repetition = 0; repetition < workerReport.configuration.refreshRepetitions; repetition++) {
          await sleep(workerReport.configuration.refreshWaitMs);
          reader.invalidate();
          validateWorkerPage(await observeWorkerCall("invalidatedRefresh", () => reader.list({ limit: 80 })));
        }
        for (const mode of ["subagent", "team"]) {
          for (let repetition = 0; repetition < repetitionCount; repetition++) {
            reader.invalidate();
            const filtered = await observeWorkerCall(`mode.${mode}`, () => reader.list({ mode, limit: 80 }));
            validateWorkerPage(filtered);
            assert.ok(filtered.tasks.length > 0 && filtered.tasks.every((task) => task.mode === mode));
          }
          reader.invalidate();
          const empty = await observeWorkerCall(`modeEmpty.${mode}`,
            () => reader.list({ mode, search: "absent-performance-task-1392", limit: 80 }));
          ensurePage(empty);
          assert.deepEqual(empty.tasks, []);
          assert.equal(empty.counts.total, 0);
        }
        for (let repetition = 0; repetition < repetitionCount; repetition++) {
          reader.invalidate();
          const readDetail = await observeWorkerCall("detail", () => reader.detail(detailRootId));
          assert.equal(readDetail.task.runId, detailRootId);
          assert.equal(readDetail.events.length, detail.events.length);
          assert.equal(readDetail.children.length, detail.children.length);
          assert.equal(readDetail.steps.length, detail.steps.length);
          assert.equal(readDetail.claims.length, detail.claims.length);
          assert.deepEqual(readDetail.truncated, detail.truncated);
        }
        reader.invalidate();
        const requestsBeforeCoalescing = workers.reduce((sum, worker) => sum + worker.requests, 0);
        const coalesced = await observeWorkerCall("coalesced16",
          () => Promise.all(Array.from({ length: 16 }, () => reader.list({ mode: "team", limit: 80 }))));
        assert.equal(workers.reduce((sum, worker) => sum + worker.requests, 0) - requestsBeforeCoalescing, 1);
        for (const page of coalesced) validateWorkerPage(page);
        assert.notEqual(coalesced[0], coalesced[1], "Coalesced callers must receive isolated DTO objects");
        const firstTitle = coalesced[1].tasks[0].title;
        coalesced[0].tasks[0].title = "Synthetic caller-local DTO mutation";
        assert.equal(coalesced[1].tasks[0].title, firstTitle);
        workerReport.coalescing = { callers: 16, workerRequests: 1, isolatedClones: true };
        reader.invalidate();
        const backpressure = await observeWorkerCall("boundedQueue10", () => Promise.allSettled(
          Array.from({ length: 10 }, (_, index) => reader.list({ limit: index + 1 }))));
        assert.equal(backpressure.filter((item) => item.status === "fulfilled").length, SCHEDULER_READER_MAX_PENDING);
        assert.equal(backpressure.filter((item) => item.status === "rejected").length, 10 - SCHEDULER_READER_MAX_PENDING);
        for (const [index, item] of backpressure.entries()) {
          if (item.status === "fulfilled") validateWorkerPage(item.value, index + 1);
          else assert.match(item.reason.message, /busy/i);
        }
        workerReport.backpressure = { requests: 10, fulfilled: 8, rejectedBusy: 2 };
        reader.invalidate();
        const pendingAtClose = Promise.allSettled([reader.list({ limit: 80 }), reader.list({ mode: "team", limit: 80 })]);
        const closingStarted = performance.now();
        await reader.dispose();
        const closed = await pendingAtClose;
        workerReport.disposeMs = ms(performance.now() - closingStarted);
        assert.ok(closed.every((item) => item.status === "rejected" && /closed/i.test(item.reason.message)));
        await assert.rejects(reader.list(), /closed/i);
        assert.ok(workers.length > 0 && workers.every((worker) => worker.exited && !worker.error));
        workerReport.closedPendingRejected = closed.length;
        workerReport.passed = true;
      } finally {
        await reader?.dispose();
        if (workerTimer) clearInterval(workerTimer);
        workerReport.finishedAt = new Date().toISOString();
        workerReport.measurements = Object.fromEntries([...new Set(workerCalls.map((call) => call.label))]
          .map((label) => [label, distribution(workerCalls.filter((call) => call.label === label).map((call) => call.elapsedMs))]));
        workerReport.hostHeartbeat = { intervalMs: 16, lateness: distribution(workerHeartbeats) };
      }
    }
    const digest = createHash("sha256");
    let actualMessages = 0;
    for (const row of database.prepare("select parts_json from messages where session_id = ? order by seq").iterate(detailSessionId)) {
      digest.update(row.parts_json);
      actualMessages++;
    }
    assert.equal(actualMessages, longMessageCount);
    assert.equal(digest.digest("hex"), historyHash, "Scheduler operations changed the long history");
    assert.deepEqual(database.prepare("pragma foreign_key_check").all(), []);
    assert.equal(database.prepare("pragma quick_check").get().quick_check, "ok");
    assert.deepEqual(sources(), sourceBefore, "Source changed during the service benchmark");
    report.sql.statements = summarizedSql();
    const payloadSelects = report.sql.statements.filter((item) => /select event_id, payload_json/i.test(item.sql));
    assert.ok(payloadSelects.length > 0);
    assert.ok(payloadSelects.every((item) => item.maximumRows <= 64), "The 2 MiB event payload budget must reduce 32 KiB reads below 65 rows");
    report.maximumEventPayloadRows = Math.max(...payloadSelects.map((item) => item.maximumRows));
    report.memoryAtEnd = process.memoryUsage();
    report.databaseBytes = fs.statSync(databaseFile).size;
    report.passed = true;
  } catch (cause) {
    report.error = safeError(cause, temporary);
    report.sql.statements = summarizedSql();
    process.exitCode = 1;
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    try { database?.close(); }
    catch (cause) { report.closeError = safeError(cause, temporary); process.exitCode = 1; }
    try {
      const owned = fs.realpathSync(temporary);
      assert.equal(path.dirname(owned), parent, "The cleanup target left its checked temporary parent");
      assert.match(path.basename(owned), /^msh-v1392-scheduler-perf-[A-Za-z0-9]+$/);
      await fsp.rm(owned, { recursive: true, maxRetries: 3, retryDelay: 100 });
      report.cleaned = !fs.existsSync(owned);
    } catch (cause) { report.cleanupError = safeError(cause, temporary); process.exitCode = 1; }
    report.finishedAt = new Date().toISOString();
    await fsp.mkdir(path.dirname(output), { recursive: true });
    await fsp.writeFile(output, JSON.stringify(report, null, 2));
    console.log(`Evidence ${output}`);
    console.log(JSON.stringify({ passed: report.passed, cleaned: report.cleaned, measurements: report.measurements,
      detail: report.detail, error: report.error, cleanupError: report.cleanupError }, null, 2));
  }
}

main().catch((cause) => { console.error(cause.stack || cause); process.exitCode = 1; });
