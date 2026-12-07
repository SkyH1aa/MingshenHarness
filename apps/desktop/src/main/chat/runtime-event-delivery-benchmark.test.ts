import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import type { ChatStreamEvent } from "../../shared/domain";
import { RuntimeService } from "../runtime/runtime-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { TrajectoryService } from "../trajectories/trajectory-service";
import { RuntimeEventDelivery, type RuntimeEventDeliveryOptions } from "./runtime-event-delivery";

type ReplayMode = "global-barrier" | "batched-delta-candidate" | "run-scoped-delta-candidate";

interface ReplayResult {
  workers: number;
  mode: ReplayMode;
  offeredActivities: number;
  persistedActivities: number;
  trajectoryActivities: number;
  emittedDeltas: number;
  synchronousDeltas: number;
  elapsedMs: number;
  runtimeMs: number;
  trajectoryMs: number;
}

function replay(workers: number, mode: ReplayMode, sameRunDelta = false): ReplayResult {
  const database = openDatabase(":memory:");
  try {
    const repository = new Repository(database);
    const runtime = new RuntimeService(database, repository);
    const trajectory = new TrajectoryService(repository);
    const createSession = (parentSessionId?: string) =>
      repository.insertSession({
        title: "Event benchmark",
        ...(parentSessionId ? { parentSessionId } : {}),
        providerId: null,
        modelId: null,
        agentProfileId: "general",
        workspacePath: null,
        systemPrompt: "",
        reasoningLevel: null,
        permissionMode: "request_approval",
        executionMode: "host",
        patchOnly: false,
      });
    const parent = createSession();
    const children = Array.from({ length: workers }, (_, index) => {
      const session = createSession(parent.id);
      const { runId } = runtime.admitTurn({
        sessionId: session.id,
        idempotencyKey: `benchmark-${index}`,
        requestHash: "a".repeat(64),
        source: "test",
      });
      return { sessionId: session.id, runId };
    });

    let clock = 0;
    let nextTimerId = 0;
    const timers = new Map<number, { at: number; callback: () => void }>();
    let runtimeMs = 0;
    let trajectoryMs = 0;
    let persistedActivities = 0;
    let emittedDeltas = 0;
    let synchronousDeltas = 0;
    const emittedByRun = new Map(children.map(({ runId }) => [runId, [] as string[]]));
    const options: RuntimeEventDeliveryOptions = {
      now: () => clock,
      schedule: (callback, delayMs) => {
        nextTimerId += 1;
        timers.set(nextTimerId, { at: clock + delayMs, callback });
        return nextTimerId;
      },
      cancel: (id) => {
        timers.delete(id as number);
      },
      persist: (event) => {
        let start = performance.now();
        runtime.recordEvent(event);
        runtimeMs += performance.now() - start;
        start = performance.now();
        trajectory.record(event);
        trajectoryMs += performance.now() - start;
        if (event.type === "activity") persistedActivities += 1;
      },
      emit: (event) => {
        if (event.type === "assistant_delta" || event.type === "reasoning_delta") {
          emittedDeltas += 1;
          emittedByRun.get(event.runId)?.push(event.text);
        }
      },
    };
    const delivery = new RuntimeEventDelivery(options);
    // Test-only model: production retains the single global barrier and queue.
    const perRun = new Map(
      children.map(({ sessionId, runId }) => [
        JSON.stringify([sessionId, runId]),
        new RuntimeEventDelivery(options),
      ]),
    );

    function advanceClock(): void {
      clock += 0.25;
      for (const [id, timer] of timers) {
        if (timer.at > clock) continue;
        timers.delete(id);
        timer.callback();
      }
    }

    const rounds = 100;
    const started = performance.now();
    for (let round = 0; round < rounds; round += 1) {
      for (let index = 0; index < workers; index += 1) {
        const worker = children[index];
        const other = children[sameRunDelta ? index : (index + 1) % workers];
        if (!worker || !other) throw new Error("Missing benchmark child.");
        const activity: ChatStreamEvent = {
          type: "activity",
          activity: {
            id: `${worker.runId}:tool-call`,
            sessionId: worker.sessionId,
            runId: worker.runId,
            toolName: "write_file",
            kind: "edit",
            title: "Preparing file",
            detail: `Received ${round * 20} lines`,
            status: "running",
            startedAt: "2026-12-06T00:00:00.000Z",
            completedAt: null,
            durationMs: null,
            fileChange: null,
          },
        };
        const delta: ChatStreamEvent = {
          type: round % 2 ? "reasoning_delta" : "assistant_delta",
          sessionId: other.sessionId,
          runId: other.runId,
          text: `${round}`,
        };
        if (mode === "run-scoped-delta-candidate") {
          const activityQueue = perRun.get(JSON.stringify([worker.sessionId, worker.runId]));
          const deltaQueue = perRun.get(JSON.stringify([other.sessionId, other.runId]));
          if (!activityQueue || !deltaQueue) throw new Error("Missing benchmark queue.");
          activityQueue.enqueue(activity);
          const before = emittedDeltas;
          deltaQueue.enqueueBarrier(delta);
          if (emittedDeltas > before) synchronousDeltas += 1;
        } else {
          delivery.enqueue(activity);
          const before = emittedDeltas;
          if (mode === "global-barrier") delivery.enqueueBarrier(delta);
          else delivery.enqueue(delta);
          if (emittedDeltas > before) synchronousDeltas += 1;
        }
        advanceClock();
      }
    }
    for (const runDelivery of perRun.values()) runDelivery.flush();
    for (const child of children) delivery.enqueueBarrier({ type: "run_completed", ...child });
    const elapsedMs = performance.now() - started;
    const trajectoryActivities = Number(
      (
        database
          .prepare("select count(*) as count from trajectories where type = 'activity'")
          .get() as {
          count: number;
        }
      ).count,
    );

    for (const child of children)
      expect(emittedByRun.get(child.runId)).toEqual(
        Array.from({ length: rounds }, (_, index) => `${index}`),
      );
    expect(delivery.size).toBe(0);
    for (const runDelivery of perRun.values()) expect(runDelivery.size).toBe(0);
    return {
      workers,
      mode,
      offeredActivities: rounds * workers,
      persistedActivities,
      trajectoryActivities,
      emittedDeltas,
      synchronousDeltas,
      elapsedMs,
      runtimeMs,
      trajectoryMs,
    };
  } finally {
    database.close();
  }
}

describe("runtime event barrier benchmark", () => {
  it.each([6, 8])("measures %i interleaved child streams with isolated SQLite", (workers) => {
    const baseline = replay(workers, "global-barrier");
    const scopedCandidate = replay(workers, "run-scoped-delta-candidate");
    const candidate = replay(workers, "batched-delta-candidate");
    expect(baseline.persistedActivities).toBe(baseline.offeredActivities);
    expect(baseline.trajectoryActivities).toBe(baseline.persistedActivities);
    expect(scopedCandidate.persistedActivities).toBe(baseline.persistedActivities);
    expect(scopedCandidate.trajectoryActivities).toBe(scopedCandidate.persistedActivities);
    expect(scopedCandidate.synchronousDeltas).toBe(workers * 100);
    expect(candidate.persistedActivities).toBeLessThan(baseline.persistedActivities);
    expect(candidate.trajectoryActivities).toBe(candidate.persistedActivities);
    expect(baseline.emittedDeltas).toBe(workers * 100);
    expect(candidate.emittedDeltas).toBe(baseline.emittedDeltas);
    console.log(
      `EVENT_BARRIER_BENCHMARK ${JSON.stringify({ baseline, scopedCandidate, candidate })}`,
    );
  });

  it("also flushes every activity when each delta belongs to the same run", () => {
    const baseline = replay(6, "global-barrier", true);
    const scopedCandidate = replay(6, "run-scoped-delta-candidate", true);
    expect(scopedCandidate.persistedActivities).toBe(baseline.persistedActivities);
    expect(scopedCandidate.synchronousDeltas).toBe(600);
    expect(scopedCandidate.emittedDeltas).toBe(600);
  });
});
