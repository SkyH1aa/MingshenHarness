import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentTeamRunRecord } from "../../shared/agent-team";
import type {
  CompletionDeliveryStatus,
  CompletionReasonCode,
} from "../../shared/completion-decision";
import type { RuntimeRunStatus } from "../../shared/runtime";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { createPlanSnapshot } from "../workbench/execution-evidence";
import { SqliteExecutionEvidenceStore } from "../workbench/sqlite-execution-evidence-store";
import {
  SCHEDULER_CHILD_LIMIT,
  SCHEDULER_EVENT_LIMIT,
  SCHEDULER_PAGE_LIMIT,
  TaskSchedulerService,
} from "./task-scheduler-service";

const START = "2026-12-04T10:00:00.000Z";

describe("TaskSchedulerService", () => {
  let database: DatabaseSync;
  let repository: Repository;
  let scheduler: TaskSchedulerService;
  let now: number;

  const session = (title: string, parentSessionId?: string) =>
    repository.insertSession({
      title,
      ...(parentSessionId ? { parentSessionId } : {}),
      providerId: null,
      modelId: null,
      agentProfileId: "primary",
      workspacePath: "C:\\Fixture",
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "request_approval",
      executionMode: "host",
      patchOnly: false,
    });
  const run = (
    sessionId: string,
    id: string,
    status: RuntimeRunStatus = "completed",
    createdAt = START,
    delegatedRunId: string | null = null,
  ) => {
    database
      .prepare(`insert into runtime_runs(id, session_id, status, source, created_at, started_at,
      updated_at, completed_at, delegated_run_id) values (?, ?, ?, 'test', ?, ?, ?, ?, ?)`)
      .run(
        id,
        sessionId,
        status,
        createdAt,
        createdAt,
        createdAt,
        status === "completed" ? createdAt : null,
        delegatedRunId,
      );
    return id;
  };
  const completionDecision = (
    runId: string,
    sessionId: string,
    deliveryStatus: CompletionDeliveryStatus,
    reasonCode: CompletionReasonCode,
    createdAt = START,
  ) => {
    database
      .prepare(`insert into completion_decisions(
        id, runtime_run_id, session_id, goal_id, runtime_status, delivery_status,
        reason_code, criteria_snapshot_sha256, evidence_snapshot_json,
        unresolved_risks_json, artifact_revision, created_at
      ) values (?, ?, ?, null, 'completed', ?, ?, ?, ?, '[]', null, ?)`)
      .run(
        `decision-${runId}`,
        runId,
        sessionId,
        deliveryStatus,
        reasonCode,
        "fixture-hash",
        JSON.stringify({ schemaVersion: 1, criteria: [], teams: [] }),
        createdAt,
      );
  };
  const team = (sessionId: string, runId: string): AgentTeamRunRecord => ({
    dispatchedAt: null,
    snapshot: {
      runId,
      sessionId,
      teamId: "team-1",
      teamName: "Engineering",
      teamRevision: 1,
      rules: "Check the evidence",
      startedAt: START,
      members: [
        {
          id: "member-1",
          agentProfileId: "primary",
          role: "review",
          rules: "Review",
          profileName: "Mingshen",
          profileRole: "primary",
          modelId: null,
          readOnly: false,
        },
      ],
    },
    members: [
      {
        memberId: "member-1",
        taskId: "task-1",
        agentProfileId: "primary",
        childRunId: null,
        childSessionId: null,
        status: "queued",
        startedAt: null,
        completedAt: null,
        error: null,
      },
    ],
  });
  const event = (runId: string, sessionId: string, seq: number, detail: string) => {
    const payload = JSON.stringify({
      type: "activity",
      activity: {
        title: `Tool ${seq}`,
        detail,
        status: "completed",
        toolName: "read_file",
        durationMs: 42,
      },
    });
    database
      .prepare(`insert into runtime_events(run_id, session_id, seq, type, payload_json, byte_size,
      created_at) values (?, ?, ?, 'activity', ?, ?, ?)`)
      .run(runId, sessionId, seq, payload, Buffer.byteLength(payload), START);
  };

  beforeEach(() => {
    database = openDatabase(":memory:");
    repository = new Repository(database);
    now = Date.parse(START) + 60_000;
    scheduler = new TaskSchedulerService(database, repository, {
      now: () => new Date(now),
      getTeamRunRecord: (runId) =>
        repository.getSetting(`agentTeams.run.${runId}`) as AgentTeamRunRecord | null,
    });
    vi.spyOn(repository, "getMessages").mockImplementation(() => {
      throw new Error("Unbounded messages read");
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    database.close();
  });

  it("does not invent runs for pre-runtime or imported message history", () => {
    const older = session("Imported history");
    database
      .prepare(
        "insert into messages(id, session_id, seq, role, parts_json, created_at) values ('old-message', ?, 1, 'user', ?, ?)",
      )
      .run(older.id, JSON.stringify([{ type: "text", text: "Imported only" }]), START);
    expect(scheduler.list()).toMatchObject({
      tasks: [],
      hasMore: false,
      nextCursor: null,
      counts: { total: 0 },
    });
    expect(repository.getMessages).not.toHaveBeenCalled();
  });

  it("uses stable keyset pages for equal timestamps while newer runs arrive", () => {
    const root = session("Paged task");
    const expected = Array.from({ length: 95 }, (_, index) =>
      run(root.id, `run-${String(index).padStart(3, "0")}`),
    ).reverse();
    const first = scheduler.list({ limit: 30 });
    expect(first.tasks.map((task) => task.runId)).toEqual(expected.slice(0, 30));
    run(root.id, "newer-run", "running", "2026-12-04T10:01:00.000Z");
    const seen = first.tasks.map((task) => task.runId);
    let cursor = first.nextCursor;
    while (cursor) {
      const page = scheduler.list({ limit: 30, cursor });
      seen.push(...page.tasks.map((task) => task.runId));
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(95);
    expect(() => scheduler.list({ mode: "team", cursor: first.nextCursor })).toThrow(
      "changed filters",
    );
  });

  it("enforces bounded pages and rejects malformed filters and cursors", () => {
    const root = session("Bounded task");
    for (let index = 0; index < 90; index++) run(root.id, `run-${index}`);
    expect(scheduler.list().tasks).toHaveLength(40);
    expect(scheduler.list({ limit: 5_000 }).tasks).toHaveLength(SCHEDULER_PAGE_LIMIT);
    for (const input of [
      { limit: 0 },
      { limit: 1.5 },
      { limit: Number.NaN },
      { mode: "other" },
      { status: "queued" },
      { search: "x".repeat(201) },
      { cursor: "not-a-cursor" },
    ])
      expect(() => scheduler.list(input as never)).toThrow();
    expect(() => scheduler.detail("missing")).toThrow("not found");
    expect(() => scheduler.detail("\0")).toThrow("Invalid");
  });

  it("classifies real child and team runs without using the current session selection", () => {
    const root = session("Root task");
    const child = session("Child task", root.id);
    run(root.id, "old-single");
    run(root.id, "sub-parent", "running");
    run(child.id, "sub-child", "waiting_approval");
    run(root.id, "team-parent", "running");
    run(child.id, "team-child");
    repository.setSetting(`scheduler.children.sub-parent`, { runIds: ["sub-child"], total: 1 });
    repository.setSetting("scheduler.parentRun.sub-child", { parentRunId: "sub-parent" });
    repository.setSetting("scheduler.children.team-parent", { runIds: ["team-child"], total: 1 });
    repository.setSetting("scheduler.parentRun.team-child", { parentRunId: "team-parent" });
    repository.setSetting("agentTeams.run.team-parent", team(root.id, "team-parent"));
    repository.setSetting(`agentTeams.session.${root.id}`, { enabled: true, teamId: "team-1" });
    const page = scheduler.list();
    expect(page.counts).toEqual({
      total: 5,
      active: 2,
      waiting: 1,
      completed: 2,
      partial: 0,
      failed: 0,
      interrupted: 0,
      single: 1,
      subagent: 2,
      team: 2,
    });
    const modes = Object.fromEntries(page.tasks.map((task) => [task.runId, task.mode]));
    expect(modes).toEqual({
      "old-single": "single",
      "sub-parent": "subagent",
      "sub-child": "subagent",
      "team-parent": "team",
      "team-child": "team",
    });
    expect(scheduler.detail("team-child").team?.snapshot.runId).toBe("team-parent");
    expect(scheduler.list({ mode: "team" }).tasks).toHaveLength(2);
    expect(scheduler.list({ status: "waiting_approval" }).tasks.map((task) => task.runId)).toEqual([
      "sub-child",
    ]);
    expect(scheduler.list({ search: "Child task" }).counts.total).toBe(2);
    expect(scheduler.list({ search: "' OR 1=1 --" }).counts.total).toBe(0);
  });

  it("projects completion decisions into effective status, filters and counts", () => {
    const root = session("Completion decisions");
    run(root.id, "legacy-completed", "completed", "2026-12-04T09:00:00.000Z");
    run(root.id, "delivered-completed", "completed", "2026-12-04T10:00:00.000Z");
    run(root.id, "partial-completed", "completed", "2026-12-04T11:00:00.000Z");
    run(root.id, "failed-completed", "completed", "2026-12-04T12:00:00.000Z");
    run(root.id, "blocked-completed", "completed", "2026-12-04T13:00:00.000Z");
    completionDecision(
      "delivered-completed",
      root.id,
      "delivered",
      "VERIFIED",
      "2026-12-04T10:01:00.000Z",
    );
    completionDecision(
      "partial-completed",
      root.id,
      "partial",
      "TEAM_FAILED",
      "2026-12-04T11:01:00.000Z",
    );
    completionDecision(
      "failed-completed",
      root.id,
      "failed",
      "RUNTIME_FAILED",
      "2026-12-04T12:01:00.000Z",
    );
    completionDecision(
      "blocked-completed",
      root.id,
      "blocked",
      "RUNTIME_BLOCKED_POLICY",
      "2026-12-04T13:01:00.000Z",
    );

    const page = scheduler.list();
    const delivered = page.tasks.find((task) => task.runId === "delivered-completed");
    const partial = page.tasks.find((task) => task.runId === "partial-completed");
    const failed = page.tasks.find((task) => task.runId === "failed-completed");
    const blocked = page.tasks.find((task) => task.runId === "blocked-completed");
    const legacy = page.tasks.find((task) => task.runId === "legacy-completed");
    expect(delivered).toMatchObject({
      status: "completed",
      runtimeStatus: "completed",
      completionDecision: {
        deliveryStatus: "delivered",
        reasonCode: "VERIFIED",
      },
    });
    expect(partial).toMatchObject({ status: "partial", runtimeStatus: "completed" });
    expect(partial?.completionDecision).toEqual({
      id: "decision-partial-completed",
      deliveryStatus: "partial",
      reasonCode: "TEAM_FAILED",
      createdAt: "2026-12-04T11:01:00.000Z",
    });
    expect(failed).toMatchObject({
      status: "failed",
      runtimeStatus: "completed",
      completionDecision: {
        deliveryStatus: "failed",
        reasonCode: "RUNTIME_FAILED",
      },
    });
    expect(blocked).toMatchObject({
      status: "blocked_policy",
      runtimeStatus: "completed",
      completionDecision: {
        deliveryStatus: "blocked",
        reasonCode: "RUNTIME_BLOCKED_POLICY",
      },
    });
    expect(legacy).toMatchObject({
      status: "completed",
      runtimeStatus: "completed",
      completionDecision: null,
    });
    expect(page.counts).toMatchObject({
      total: 5,
      completed: 2,
      partial: 1,
      failed: 2,
      interrupted: 0,
    });
    expect(
      scheduler
        .list({ status: "completed" })
        .tasks.map((task) => task.runId)
        .sort(),
    ).toEqual(["delivered-completed", "legacy-completed"]);
    expect(scheduler.list({ status: "partial" }).tasks.map((task) => task.runId)).toEqual([
      "partial-completed",
    ]);
    expect(scheduler.list({ status: "failed" }).tasks.map((task) => task.runId)).toEqual([
      "failed-completed",
    ]);
    expect(scheduler.list({ status: "blocked_policy" }).tasks.map((task) => task.runId)).toEqual([
      "blocked-completed",
    ]);
    expect(scheduler.detail("partial-completed").task).toMatchObject({
      status: "partial",
      runtimeStatus: "completed",
      completionDecision: {
        deliveryStatus: "partial",
        reasonCode: "TEAM_FAILED",
      },
    });
  });

  it("shows exact legacy delegated runs even without newer scheduler link settings", () => {
    const root = session("Legacy parent");
    const child = session("Legacy child", root.id);
    run(child.id, "legacy-child");
    run(root.id, "legacy-parent", "completed", START, "legacy-child");
    const page = scheduler.list();
    expect(page.counts).toMatchObject({ total: 2, single: 0, subagent: 2 });
    expect(page.tasks.find((task) => task.runId === "legacy-parent")).toMatchObject({
      mode: "subagent",
      childCount: 1,
    });
    expect(scheduler.detail("legacy-parent").children.map((task) => task.runId)).toEqual([
      "legacy-child",
    ]);
    expect(scheduler.detail("legacy-child").task.parentRunId).toBe("legacy-parent");
    repository.setSetting("scheduler.children.legacy-parent", {
      runIds: ["legacy-child"],
      total: 1,
    });
    expect(scheduler.detail("legacy-parent").children).toHaveLength(1);
  });

  it("keeps sparse filtered cursor pages equivalent to real row classification", () => {
    const root = session("Mixed roots");
    const child = session("Mixed children", root.id);
    for (let index = 0; index < 60; index++) {
      const id = `sparse-${String(index).padStart(3, "0")}`;
      const childId = `${id}-child`;
      run(root.id, id, "completed", START, index % 3 === 1 ? childId : null);
      run(child.id, childId);
      if (index % 3 === 0) {
        repository.setSetting(`scheduler.children.${id}`, { runIds: [childId], total: 1 });
        repository.setSetting(`scheduler.parentRun.${childId}`, { parentRunId: id });
        repository.setSetting(`agentTeams.run.${id}`, team(root.id, id));
      } else if (index % 3 === 2) {
        repository.setSetting(`scheduler.children.${id}`, { runIds: [childId], total: 1 });
      }
    }
    for (let index = 0; index < 120; index++)
      run(root.id, `new-single-${index}`, "running", "2026-12-04T11:00:00.000Z");
    const all = [];
    let cursor: string | null = null;
    do {
      const page = scheduler.list({ limit: 41, cursor });
      all.push(...page.tasks);
      cursor = page.nextCursor;
    } while (cursor);
    for (const mode of ["single", "subagent", "team"] as const) {
      const ids: string[] = [];
      cursor = null;
      do {
        const page = scheduler.list({ mode, limit: 13, cursor });
        expect(page.tasks.every((task) => task.mode === mode)).toBe(true);
        ids.push(...page.tasks.map((task) => task.runId));
        cursor = page.nextCursor;
      } while (cursor);
      expect(ids).toEqual(all.filter((task) => task.mode === mode).map((task) => task.runId));
      expect(new Set(ids).size).toBe(ids.length);
      expect(scheduler.list({ mode, search: "absent-name" }).tasks).toEqual([]);
      const searched = scheduler.list({ mode, search: "Mixed children", limit: 80 });
      expect(searched.tasks.map((task) => task.runId)).toEqual(
        all
          .filter((task) => task.mode === mode && task.title === "Mixed children")
          .map((task) => task.runId),
      );
    }
  });

  it("supports deferred index setup for a read-only worker connection", () => {
    const exec = vi.spyOn(database, "exec");
    const readService = new TaskSchedulerService(database, null, { initializeIndexes: false });
    expect(exec).not.toHaveBeenCalled();
    readService.initializeIndexes();
    readService.initializeIndexes();
    expect(() => readService.list()).not.toThrow();
    expect(
      database
        .prepare("select name from sqlite_master where name = ?")
        .get("runtime_runs_scheduler_status_created_idx"),
    ).toMatchObject({ name: "runtime_runs_scheduler_status_created_idx" });
  });

  it("throttles full counters across event bursts while keeping visible task status live", () => {
    const root = session("Live task");
    run(root.id, "active", "running");
    expect(scheduler.list().counts).toMatchObject({ active: 1, completed: 0 });
    database.prepare("update runtime_runs set status = 'completed' where id = 'active'").run();
    for (let index = 0; index < 25; index++) scheduler.invalidate();
    const immediate = scheduler.list();
    expect(immediate.tasks[0]?.status).toBe("completed");
    expect(immediate.counts).toMatchObject({ active: 1, completed: 0 });
    now += 5_001;
    expect(scheduler.list().counts).toMatchObject({ active: 0, completed: 1 });
  });

  it("bounds event rows, individual payload size, total payload bytes and returned summaries", () => {
    const root = session("Long workflow");
    run(root.id, "events");
    for (let index = 1; index <= 150; index++) event("events", root.id, index, "x".repeat(32_000));
    event("events", root.id, 151, "x".repeat(96_000));
    const detail = scheduler.detail("events");
    expect(detail.events).toHaveLength(SCHEDULER_EVENT_LIMIT);
    expect(detail.events.every((entry) => entry.summary.length <= 2_000)).toBe(true);
    const readEvents = detail.events.filter((entry) => entry.summary === "x".repeat(2_000));
    expect(readEvents.length).toBeGreaterThan(50);
    expect(readEvents.length).toBeLessThan(66);
    expect(detail.events.at(-1)?.summary).toContain("preview budget");
    expect(detail.truncated.events).toBe(true);
    expect(JSON.stringify(detail).length).toBeLessThan(180_000);
    expect(repository.getMessages).not.toHaveBeenCalled();
  });

  it("bounds child tasks and only shows the current plan on the newest run", () => {
    const root = session("Plan task");
    const child = session("Worker", root.id);
    run(root.id, "old", "completed", "2026-12-04T09:00:00.000Z");
    run(root.id, "latest", "running");
    const childIds = Array.from({ length: 85 }, (_, index) => run(child.id, `child-${index}`));
    repository.setSetting("scheduler.children.latest", {
      runIds: childIds.slice(-80),
      total: childIds.length,
    });
    for (let index = 0; index < 205; index++)
      database
        .prepare(`insert into session_todos(session_id, id,
      content, status, priority, updated_at) values (?, ?, 'Task', 'pending', 'medium', ?)`)
        .run(root.id, `step-${index}`, START);
    expect(scheduler.detail("old").steps).toEqual([]);
    const latest = scheduler.detail("latest");
    expect(latest.steps).toHaveLength(200);
    expect(latest.children).toHaveLength(SCHEDULER_CHILD_LIMIT);
    expect(latest.truncated).toMatchObject({ children: true, steps: true });
  });

  it("projects persisted plan dependencies and order without attaching newer steps to old runs", () => {
    const root = session("Graph task");
    run(root.id, "before", "completed", "2026-12-04T09:00:00.000Z");
    run(root.id, "current", "running");
    for (const id of ["review", "implement", "inspect"])
      database
        .prepare(`insert into session_todos(
      session_id, id, content, status, priority, updated_at) values (?, ?, ?, 'pending', 'medium', ?)`)
        .run(root.id, id, id, START);
    repository.setSetting(`workbench.plan.${root.id}`, {
      order: ["inspect", "implement", "review"],
      dependencies: {
        inspect: [],
        implement: ["inspect"],
        review: ["implement", "missing", "implement"],
      },
    });
    const detail = scheduler.detail("current");
    expect(detail.steps.map((step) => [step.id, step.dependsOn])).toEqual([
      ["inspect", []],
      ["implement", ["inspect"]],
      ["review", ["implement"]],
    ]);
    expect(detail.truncated.steps).toBe(false);
    expect(scheduler.detail("before").steps).toEqual([]);
    repository.setSetting(`workbench.plan.${root.id}`, { oversized: "x".repeat(600_000) });
    expect(scheduler.detail("current").truncated.steps).toBe(true);
  });

  it("reports each claim's exact frozen plan identity instead of the current plan revision", () => {
    const root = session("Historical plan task");
    run(root.id, "historical-plan-run");
    database
      .prepare(
        `insert into session_todos(session_id, id, content, status, priority, updated_at)
         values (?, 'implement', 'Current plan text', 'in_progress', 'high', ?)`,
      )
      .run(root.id, START);
    repository.setSetting(`workbench.plan.${root.id}`, {
      generation: 1,
      revision: 2,
      order: ["implement"],
      dependencies: { implement: [] },
      updatedAt: START,
    });
    const snapshot = createPlanSnapshot({
      id: "historical-claim-snapshot",
      sessionId: root.id,
      generation: 1,
      revision: 1,
      steps: [
        {
          id: "implement",
          content: "Original frozen text",
          status: "pending",
          priority: "medium",
          dependsOn: [],
          updatedAt: START,
        },
      ],
      createdAt: START,
    });
    new SqliteExecutionEvidenceStore(database).insertPlanSnapshot(snapshot);
    database
      .prepare(
        `insert into plan_step_claims (
           id, session_id, generation, step_id, owner_session_id, owner_run_id,
           agent_profile_id, status, lease_until, heartbeat_at, attempt, revision,
           claim_version, summary, evidence_json, created_at, updated_at, completed_at
         ) values (
           'historical-claim', ?, 1, 'implement', ?, 'historical-plan-run',
           'primary', 'active', ?, ?, 1, 2, 1, '', '[]', ?, ?, null
         )`,
      )
      .run(root.id, root.id, START, START, START, START);
    database
      .prepare(
        `insert into plan_claim_snapshots (
           claim_id, snapshot_id, plan_session_id, snapshot_sha256,
           plan_generation, plan_revision, snapshot_created_at, bound_at
         ) values (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "historical-claim",
        snapshot.id,
        root.id,
        snapshot.fingerprint,
        snapshot.generation,
        snapshot.revision,
        snapshot.createdAt,
        START,
      );

    const detail = scheduler.detail("historical-plan-run");
    expect(detail.steps[0]?.content).toBe("Current plan text");
    expect(detail.claims[0]).toMatchObject({
      id: "historical-claim",
      revision: 2,
      planSnapshotId: snapshot.id,
      planSnapshotSha256: snapshot.fingerprint,
      planGeneration: snapshot.generation,
      planRevision: snapshot.revision,
    });
  });

  it("forwards a real child identity from activity metadata without guessing from display text", () => {
    const root = session("Handoff task");
    run(root.id, "handoff", "running");
    const write = (seq: number, childSessionId?: string) => {
      const payload = JSON.stringify({
        type: "activity",
        activity: {
          title: "Child started",
          detail: "child-session-guess",
          status: "running",
          ...(childSessionId ? { childSessionId } : {}),
        },
      });
      database
        .prepare(`insert into runtime_events(run_id, session_id, seq, type, payload_json, byte_size,
        created_at) values ('handoff', ?, ?, 'activity', ?, ?, ?)`)
        .run(root.id, seq, payload, Buffer.byteLength(payload), START);
    };
    write(1);
    write(2, "real-child");
    const detail = scheduler.detail("handoff");
    expect(detail.events[0]?.childSessionId).toBeUndefined();
    expect(detail.events[1]?.childSessionId).toBe("real-child");
  });
});
