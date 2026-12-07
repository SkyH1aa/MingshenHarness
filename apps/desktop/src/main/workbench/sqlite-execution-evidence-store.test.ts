import { describe, expect, it } from "vitest";
import type { PlanSnapshot } from "../../shared/execution-evidence";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { createPlanSnapshot } from "./execution-evidence";
import {
  SqliteExecutionEvidenceStore,
  SqliteExecutionEvidenceStoreError,
} from "./sqlite-execution-evidence-store";

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 5, 1, 0, seconds)).toISOString();

function fixture() {
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  const parent = repository.insertSession({
    title: "Evidence parent",
    providerId: null,
    modelId: null,
    agentProfileId: "primary",
    workspacePath: null,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: false,
  });
  const child = repository.insertSession({
    title: "Evidence child",
    parentSessionId: parent.id,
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
  const unrelated = repository.insertSession({
    title: "Evidence unrelated",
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
  const insertRun = (id: string, sessionId: string) =>
    database
      .prepare(
        `insert into runtime_runs (
           id, session_id, status, source, created_at, updated_at
         ) values (?, ?, 'running', 'test', ?, ?)`,
      )
      .run(id, sessionId, at(0), at(0));
  insertRun("parent-run", parent.id);
  insertRun("child-run", child.id);
  insertRun("other-run", unrelated.id);
  repository.setSetting("scheduler.parentRun.child-run", {
    parentRunId: "parent-run",
    parentSessionId: parent.id,
    childSessionId: child.id,
    kind: "team",
    createdAt: at(0),
  });
  return {
    database,
    store: new SqliteExecutionEvidenceStore(database),
    repository,
    parent,
    child,
    unrelated,
  };
}

function setTeamSnapshot(
  repository: Repository,
  input: {
    runId?: string;
    sessionId: string;
    teamId?: string;
    revision?: number;
    memberIds: string[];
  },
) {
  const runId = input.runId ?? "parent-run";
  const teamId = input.teamId ?? "team";
  const revision = input.revision ?? 1;
  repository.setSetting(`agentTeams.run.${runId}`, {
    snapshot: {
      runId,
      sessionId: input.sessionId,
      teamId,
      teamName: "Evidence team",
      teamRevision: revision,
      rules: "Fixture rules",
      startedAt: at(0),
      members: input.memberIds.map((memberId) => ({
        id: memberId,
        agentProfileId: `profile-${memberId}`,
        role: memberId,
        rules: `Rules for ${memberId}`,
        profileName: memberId,
        profileRole: "subagent",
        modelId: null,
        readOnly: false,
      })),
    },
    members: input.memberIds.map((memberId) => ({
      memberId,
      taskId: `task-${memberId}`,
      agentProfileId: `profile-${memberId}`,
      childSessionId: null,
      childRunId: null,
      status: "queued",
      startedAt: null,
      completedAt: null,
      error: null,
    })),
    dispatchedAt: null,
  });
}

function startTeamBinding(
  f: ReturnType<typeof fixture>,
  input: {
    id: string;
    memberId: string;
    teamRevision?: number;
    childSessionId?: string;
    childRunId?: string;
  },
) {
  const intent = f.store.insertTeamMemberBinding({
    id: input.id,
    parentRunId: "parent-run",
    parentSessionId: f.parent.id,
    teamId: "team",
    teamRevision: input.teamRevision ?? 1,
    memberId: input.memberId,
    wave: 0,
    dispatchAttemptId: `dispatch-${input.id}`,
    callId: `call-${input.id}`,
    spawnInputSha256: "a".repeat(64),
    createdAt: at(1),
  });
  const dispatched = f.store.transitionTeamMemberBinding({
    id: intent.id,
    expectedVersion: intent.stateVersion,
    state: "dispatched",
    updatedAt: at(2),
  });
  return f.store.transitionTeamMemberBinding({
    id: dispatched.id,
    expectedVersion: dispatched.stateVersion,
    state: "child_started",
    updatedAt: at(3),
    childSessionId: input.childSessionId ?? f.child.id,
    childRunId: input.childRunId ?? "child-run",
  });
}

function snapshot(sessionId: string, revision = 1, id = `snapshot-${revision}`): PlanSnapshot {
  return createPlanSnapshot({
    id,
    sessionId,
    generation: 2,
    revision,
    createdAt: at(revision),
    steps: [
      {
        id: "verify",
        content: "Run the mandatory verification.",
        status: "pending",
        priority: "high",
        dependsOn: [],
        updatedAt: at(0),
      },
    ],
  });
}

describe("SqliteExecutionEvidenceStore plan persistence", () => {
  it("stores immutable snapshots idempotently and rejects conflicting revision reuse", () => {
    const f = fixture();
    try {
      const first = snapshot(f.parent.id);
      expect(f.store.insertPlanSnapshot(first)).toEqual(first);
      expect(f.store.insertPlanSnapshot(first)).toEqual(first);
      expect(f.store.getPlanSnapshot(first.id)).toEqual(first);
      expect(() =>
        f.database
          .prepare("update plan_snapshots set canonical_plan_json = '{}' where id = ?")
          .run(first.id),
      ).toThrowError(/immutable/i);

      const conflicting = snapshot(f.parent.id, 1, "snapshot-conflict");
      expect(() => f.store.insertPlanSnapshot(conflicting)).toThrowError(/already has revision/i);
      expect(f.store.getPlanSnapshot(first.id)).toEqual(first);
    } finally {
      f.database.close();
    }
  });

  it("binds exact fingerprints in append order and resolves the run's frozen history", () => {
    const f = fixture();
    try {
      const first = f.store.insertPlanSnapshot(snapshot(f.parent.id, 1));
      const second = f.store.insertPlanSnapshot(snapshot(f.parent.id, 2));
      const firstBinding = f.store.insertRunPlanBinding({
        id: "binding-1",
        runId: "parent-run",
        ownerSessionId: f.parent.id,
        snapshotId: first.id,
        reason: "Initial plan",
        createdAt: at(3),
      });
      const secondBinding = f.store.insertRunPlanBinding({
        id: "binding-2",
        runId: "parent-run",
        ownerSessionId: f.parent.id,
        snapshotId: second.id,
        reason: "Appended coordination step",
        createdAt: at(4),
      });
      expect(firstBinding).toMatchObject({
        bindingSequence: 1,
        binding: { snapshotId: first.id, snapshotFingerprint: first.fingerprint },
      });
      expect(secondBinding).toMatchObject({
        bindingSequence: 2,
        binding: { snapshotId: second.id, snapshotFingerprint: second.fingerprint },
      });
      expect(f.store.resolveRunPlanHistory("parent-run")).toEqual([first, second]);
      expect(
        f.store.insertRunPlanBinding({
          id: "binding-1",
          runId: "parent-run",
          ownerSessionId: f.parent.id,
          snapshotId: first.id,
          reason: "Initial plan",
          createdAt: at(3),
        }),
      ).toEqual(firstBinding);
      expect(() =>
        f.store.insertRunPlanBinding({
          id: "binding-other-session",
          runId: "other-run",
          ownerSessionId: f.unrelated.id,
          snapshotId: first.id,
          reason: "Invalid owner",
          createdAt: at(5),
        }),
      ).toThrowError(/canonical plan session|direct child/i);
    } finally {
      f.database.close();
    }
  });
});

describe("SqliteExecutionEvidenceStore team CAS", () => {
  it("persists the dispatch/child/settlement lifecycle and rejects stale CAS", () => {
    const f = fixture();
    try {
      setTeamSnapshot(f.repository, {
        sessionId: f.parent.id,
        revision: 3,
        memberIds: ["reviewer"],
      });
      const intent = f.store.insertTeamMemberBinding({
        id: "team-binding",
        parentRunId: "parent-run",
        parentSessionId: f.parent.id,
        teamId: "team",
        teamRevision: 3,
        memberId: "reviewer",
        wave: 0,
        dispatchAttemptId: "dispatch-1",
        callId: "call-1",
        spawnInputSha256: "a".repeat(64),
        createdAt: at(1),
      });
      expect(intent.state).toBe("intent");
      expect(
        f.store.insertTeamMemberBinding({
          id: "team-binding",
          parentRunId: "parent-run",
          parentSessionId: f.parent.id,
          teamId: "team",
          teamRevision: 3,
          memberId: "reviewer",
          wave: 0,
          dispatchAttemptId: "dispatch-1",
          callId: "call-1",
          spawnInputSha256: "a".repeat(64),
          createdAt: at(1),
        }),
      ).toEqual(intent);

      const dispatched = f.store.transitionTeamMemberBinding({
        id: intent.id,
        expectedVersion: 1,
        state: "dispatched",
        updatedAt: at(2),
        spawnCallMessageId: "message-call",
      });
      expect(dispatched).toMatchObject({
        state: "dispatched",
        stateVersion: 2,
        childSessionId: null,
        childRunId: null,
      });
      expect(() =>
        f.store.transitionTeamMemberBinding({
          id: intent.id,
          expectedVersion: 1,
          state: "child_started",
          updatedAt: at(3),
          childSessionId: f.child.id,
          childRunId: "child-run",
        }),
      ).toThrowError(/expected 1, found 2/i);

      const started = f.store.transitionTeamMemberBinding({
        id: intent.id,
        expectedVersion: 2,
        state: "child_started",
        updatedAt: at(3),
        childSessionId: f.child.id,
        childRunId: "child-run",
        spawnResultMessageId: "message-spawned",
      });
      f.database.prepare("update runtime_runs set status='completed' where id='child-run'").run();
      const resultMessage = f.repository.appendMessage({
        sessionId: f.child.id,
        role: "assistant",
        parts: [{ type: "text", text: "REAL_REVIEW_RESULT" }],
      });
      const settled = f.store.transitionTeamMemberBinding({
        id: started.id,
        expectedVersion: started.stateVersion,
        state: "settled",
        updatedAt: at(4),
        resultMessageId: resultMessage.id,
        result: { outcome: "completed", resultRef: "child-run:child-run" },
      });
      expect(settled).toMatchObject({
        state: "settled",
        childSessionId: f.child.id,
        childRunId: "child-run",
        result: { outcome: "completed", resultRef: "child-run:child-run" },
      });
      expect(() =>
        f.store.transitionTeamMemberBinding({
          id: settled.id,
          expectedVersion: settled.stateVersion,
          state: "dispatched",
          updatedAt: at(5),
        }),
      ).toThrowError(/not allowed/i);
    } finally {
      f.database.close();
    }
  });

  it("keeps unknown terminal and prevents a second dispatch in the same member wave", () => {
    const f = fixture();
    try {
      setTeamSnapshot(f.repository, { sessionId: f.parent.id, memberIds: ["writer"] });
      const intent = f.store.insertTeamMemberBinding({
        id: "team-unknown",
        parentRunId: "parent-run",
        parentSessionId: f.parent.id,
        teamId: "team",
        teamRevision: 1,
        memberId: "writer",
        wave: 0,
        dispatchAttemptId: "dispatch-unknown",
        callId: "call-unknown",
        spawnInputSha256: "b".repeat(64),
        createdAt: at(1),
      });
      const unknown = f.store.markTeamMemberBindingUnknown({
        id: intent.id,
        expectedVersion: intent.stateVersion,
        updatedAt: at(2),
        reason: "Child admission outcome was not observable.",
      });
      expect(unknown).toMatchObject({
        state: "unknown",
        stateVersion: 2,
        result: { reason: "Child admission outcome was not observable." },
      });
      expect(f.store.canStartTeamMemberDispatch("parent-run", "writer", 0)).toBe(false);
      expect(() =>
        f.store.transitionTeamMemberBinding({
          id: unknown.id,
          expectedVersion: unknown.stateVersion,
          state: "dispatched",
          updatedAt: at(3),
        }),
      ).toThrowError(/unknown → dispatched is not allowed/i);
      expect(() =>
        f.store.insertTeamMemberBinding({
          id: "team-replay",
          parentRunId: "parent-run",
          parentSessionId: f.parent.id,
          teamId: "team",
          teamRevision: 1,
          memberId: "writer",
          wave: 0,
          dispatchAttemptId: "dispatch-replay",
          callId: "call-replay",
          spawnInputSha256: "c".repeat(64),
          createdAt: at(3),
        }),
      ).toThrowError(/already bound/i);
    } finally {
      f.database.close();
    }
  });

  it("enforces one-to-one child identities without partially updating the binding", () => {
    const f = fixture();
    try {
      setTeamSnapshot(f.repository, { sessionId: f.parent.id, memberIds: ["first", "second"] });
      const first = f.store.insertTeamMemberBinding({
        id: "team-first",
        parentRunId: "parent-run",
        parentSessionId: f.parent.id,
        teamId: "team",
        teamRevision: 1,
        memberId: "first",
        wave: 0,
        dispatchAttemptId: "dispatch-first",
        callId: "call-first",
        spawnInputSha256: "d".repeat(64),
        createdAt: at(1),
      });
      const second = f.store.insertTeamMemberBinding({
        id: "team-second",
        parentRunId: "parent-run",
        parentSessionId: f.parent.id,
        teamId: "team",
        teamRevision: 1,
        memberId: "second",
        wave: 0,
        dispatchAttemptId: "dispatch-second",
        callId: "call-second",
        spawnInputSha256: "e".repeat(64),
        createdAt: at(1),
      });
      const firstDispatched = f.store.transitionTeamMemberBinding({
        id: first.id,
        expectedVersion: 1,
        state: "dispatched",
        updatedAt: at(2),
      });
      f.store.transitionTeamMemberBinding({
        id: firstDispatched.id,
        expectedVersion: firstDispatched.stateVersion,
        state: "child_started",
        updatedAt: at(3),
        childSessionId: f.child.id,
        childRunId: "child-run",
      });
      const secondDispatched = f.store.transitionTeamMemberBinding({
        id: second.id,
        expectedVersion: 1,
        state: "dispatched",
        updatedAt: at(2),
      });
      let error: unknown;
      try {
        f.store.transitionTeamMemberBinding({
          id: secondDispatched.id,
          expectedVersion: secondDispatched.stateVersion,
          state: "child_started",
          updatedAt: at(3),
          childSessionId: f.child.id,
          childRunId: "child-run",
        });
      } catch (cause) {
        error = cause;
      }
      expect(error).toBeInstanceOf(SqliteExecutionEvidenceStoreError);
      expect((error as SqliteExecutionEvidenceStoreError).code).toBe("conflict");
      expect(f.store.getTeamMemberBinding(second.id)).toMatchObject({
        state: "dispatched",
        stateVersion: 2,
        childSessionId: null,
        childRunId: null,
      });
    } finally {
      f.database.close();
    }
  });

  it("rejects bindings outside the immutable startup member set or team revision", () => {
    const f = fixture();
    try {
      setTeamSnapshot(f.repository, { sessionId: f.parent.id, memberIds: ["reviewer"] });
      expect(() =>
        f.store.insertTeamMemberBinding({
          id: "wrong-revision",
          parentRunId: "parent-run",
          parentSessionId: f.parent.id,
          teamId: "team",
          teamRevision: 2,
          memberId: "reviewer",
          wave: 0,
          dispatchAttemptId: "dispatch-wrong-revision",
          callId: "call-wrong-revision",
          spawnInputSha256: "f".repeat(64),
          createdAt: at(1),
        }),
      ).toThrowError(/does not match.*team or revision/i);
      expect(() =>
        f.store.insertTeamMemberBinding({
          id: "outside-member",
          parentRunId: "parent-run",
          parentSessionId: f.parent.id,
          teamId: "team",
          teamRevision: 1,
          memberId: "outsider",
          wave: 0,
          dispatchAttemptId: "dispatch-outside",
          callId: "call-outside",
          spawnInputSha256: "f".repeat(64),
          createdAt: at(1),
        }),
      ).toThrowError(/exact startup member set/i);
      expect(f.store.listTeamMemberBindings("parent-run")).toEqual([]);
    } finally {
      f.database.close();
    }
  });

  it("revalidates the startup snapshot when an exact insertion is retried", () => {
    const f = fixture();
    try {
      setTeamSnapshot(f.repository, { sessionId: f.parent.id, memberIds: ["reviewer"] });
      const input = {
        id: "retry-binding",
        parentRunId: "parent-run",
        parentSessionId: f.parent.id,
        teamId: "team",
        teamRevision: 1,
        memberId: "reviewer",
        wave: 0,
        dispatchAttemptId: "dispatch-retry",
        callId: "call-retry",
        spawnInputSha256: "f".repeat(64),
        createdAt: at(1),
      };
      const inserted = f.store.insertTeamMemberBinding(input);
      expect(f.store.insertTeamMemberBinding(input)).toEqual(inserted);

      setTeamSnapshot(f.repository, { sessionId: f.parent.id, memberIds: ["outsider"] });
      expect(() => f.store.insertTeamMemberBinding(input)).toThrowError(
        /exact startup member set/i,
      );
    } finally {
      f.database.close();
    }
  });

  it("settles only on a completed child runtime with a real child assistant text message", () => {
    const f = fixture();
    try {
      setTeamSnapshot(f.repository, { sessionId: f.parent.id, memberIds: ["reviewer"] });
      const started = startTeamBinding(f, { id: "evidence", memberId: "reviewer" });
      const message = f.repository.appendMessage({
        sessionId: f.child.id,
        role: "assistant",
        parts: [{ type: "text", text: "REAL_CHILD_TEXT" }],
      });
      const settle = () =>
        f.store.transitionTeamMemberBinding({
          id: started.id,
          expectedVersion: started.stateVersion,
          state: "settled",
          updatedAt: at(4),
          resultMessageId: message.id,
          result: { outcome: "completed", resultRef: "child-run:child-run" },
        });

      expect(settle).toThrowError(/not completed/i);
      expect(f.store.getTeamMemberBinding(started.id)).toMatchObject({
        state: "child_started",
        stateVersion: started.stateVersion,
      });

      f.database.prepare("update runtime_runs set status='completed' where id='child-run'").run();
      const parentLink = f.repository.getSetting("scheduler.parentRun.child-run");
      f.database
        .prepare("delete from app_settings where key = 'scheduler.parentRun.child-run'")
        .run();
      expect(settle).toThrowError(/delegated parent link/i);
      expect(f.store.getTeamMemberBinding(started.id)).toMatchObject({
        state: "child_started",
        stateVersion: started.stateVersion,
      });
      f.repository.setSetting("scheduler.parentRun.child-run", parentLink);

      f.database
        .prepare("update messages set parts_json=? where id=?")
        .run(JSON.stringify([{ type: "text", text: "   " }]), message.id);
      expect(settle).toThrowError(/no non-whitespace text/i);
      expect(f.store.getTeamMemberBinding(started.id)).toMatchObject({
        state: "child_started",
        stateVersion: started.stateVersion,
      });

      f.database
        .prepare("update messages set role='user', parts_json=? where id=?")
        .run(JSON.stringify([{ type: "text", text: "REAL_CHILD_TEXT" }]), message.id);
      expect(settle).toThrowError(/not an assistant message/i);
      expect(f.store.getTeamMemberBinding(started.id)).toMatchObject({
        state: "child_started",
        stateVersion: started.stateVersion,
      });
    } finally {
      f.database.close();
    }
  });
});
