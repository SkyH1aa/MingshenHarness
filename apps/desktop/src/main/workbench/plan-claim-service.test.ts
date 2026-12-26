import { describe, expect, it, vi } from "vitest";
import type { SessionTodo } from "../../shared/domain";
import { SessionWorkbenchService } from "../chat/session-workbench-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { createPlanSnapshot } from "./execution-evidence";
import { PlanClaimError, PlanClaimService } from "./plan-claim-service";
import { SqliteExecutionEvidenceStore } from "./sqlite-execution-evidence-store";

function fixture() {
  const db = openDatabase(":memory:");
  const repository = new Repository(db);
  const session = repository.insertSession({
    title: "Claimed plan",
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
  const emit = vi.fn();
  const changed = vi.fn<(sessionId: string) => void>();
  const executionEvidence = new SqliteExecutionEvidenceStore(db);
  const claims = new PlanClaimService(db, repository, changed, executionEvidence);
  const service = new SessionWorkbenchService(repository, emit, claims);
  return { db, repository, session, emit, changed, claims, service, executionEvidence };
}

const step = (
  id: string,
  status: SessionTodo["status"] = "pending",
  dependsOn: string[] = [],
): SessionTodo => ({
  id,
  content: `Step ${id}`,
  status,
  priority: "medium",
  updatedAt: "",
  dependsOn,
});

function childSession(repository: Repository, parentSessionId: string) {
  return repository.insertSession({
    title: "Plan worker",
    parentSessionId,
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
}

describe("persistent plan claims", () => {
  it("binds every new claim to the exact immutable snapshot current at creation", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a"), step("b")],
      });
      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "snapshot-run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      });
      expect(claimed.claim).toMatchObject({
        generation: plan.generation,
        planGeneration: plan.generation,
        planRevision: plan.revision,
      });
      expect(claimed.claim.planSnapshotId).toMatch(/^[0-9a-f-]{36}$/);
      expect(claimed.claim.planSnapshotSha256).toMatch(/^[a-f0-9]{64}$/);
      const snapshot = f.claims.getClaimSnapshot(claimed.claim.id);
      expect(snapshot).toMatchObject({
        id: claimed.claim.planSnapshotId,
        sessionId: f.session.id,
        generation: plan.generation,
        revision: plan.revision,
        fingerprint: claimed.claim.planSnapshotSha256,
      });
      expect(snapshot?.steps).toEqual(
        plan.steps.map((item) => ({
          ...item,
          dependsOn: item.dependsOn ?? [],
        })),
      );
    } finally {
      f.db.close();
    }
  });

  it("reuses one frozen snapshot across multiple claims and an existing run binding", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a"), step("b")],
      });
      const prebound = createPlanSnapshot({
        id: "existing-admission-snapshot",
        sessionId: f.session.id,
        generation: plan.generation,
        revision: plan.revision,
        steps: plan.steps.map((item) => ({
          ...item,
          dependsOn: item.dependsOn ?? [],
        })),
        createdAt: new Date().toISOString(),
      });
      f.executionEvidence.insertPlanSnapshot(prebound);
      const first = f.claims.begin({
        sessionId: f.session.id,
        runId: "run-a",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      }).claim;
      const second = f.claims.begin({
        sessionId: f.session.id,
        runId: "run-b",
        ownerSessionId: f.session.id,
        stepId: "b",
        revision: plan.revision,
      }).claim;
      expect(first.planSnapshotId).toBe(prebound.id);
      expect(second.planSnapshotId).toBe(prebound.id);
      expect(first.planSnapshotSha256).toBe(prebound.fingerprint);
      expect(second.planSnapshotSha256).toBe(prebound.fingerprint);
      expect(f.executionEvidence.listPlanSnapshots(f.session.id)).toHaveLength(1);
    } finally {
      f.db.close();
    }
  });

  it("keeps the original snapshot and revision frozen when coordination appends work", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a")],
      });
      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      }).claim;
      const originalSnapshot = f.claims.getClaimSnapshot(claimed.id);
      const appended = f.service.materializeCoordinationSteps(f.session.id, plan.revision, [
        {
          taskId: "later",
          label: "Later",
          scope: "Appended after the claim",
          agentProfileId: "general",
        },
      ]);
      const current = f.claims.getClaim(claimed.id);
      expect(appended).toEqual([{ taskId: "later", planStepId: "coordination-later" }]);
      expect(current).toMatchObject({
        revision: plan.revision + 1,
        planRevision: plan.revision,
        planSnapshotId: claimed.planSnapshotId,
        planSnapshotSha256: claimed.planSnapshotSha256,
      });
      expect(f.claims.getClaimSnapshot(claimed.id)).toEqual(originalSnapshot);
      expect(originalSnapshot?.steps.map((item) => item.id)).toEqual(["a"]);
    } finally {
      f.db.close();
    }
  });

  it("fails closed when a new claim loses or corrupts its immutable snapshot binding", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a")],
      });
      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      }).claim;
      f.db.prepare("delete from plan_claim_snapshots where claim_id = ?").run(claimed.id);
      expect(() => f.claims.heartbeat({ claimId: claimed.id, ownerRunId: "run" })).toThrowError(
        expect.objectContaining({ code: "claim_snapshot_invalid" }),
      );
      expect(() =>
        f.claims.settle({
          claimId: claimed.id,
          ownerRunId: "run",
          status: "released",
          summary: "Must not settle without a frozen snapshot.",
        }),
      ).toThrowError(expect.objectContaining({ code: "claim_snapshot_invalid" }));
      f.db.prepare("update plan_step_claims set status = 'stale' where id = ?").run(claimed.id);
      expect(() =>
        f.claims.recover({
          sessionId: f.session.id,
          claimId: claimed.id,
          expectedVersion: claimed.claimVersion,
          summary: "Missing binding must not be recovered as a verified claim.",
        }),
      ).toThrowError(expect.objectContaining({ code: "claim_snapshot_invalid" }));
      expect(
        f.db.prepare("select status from plan_step_claims where id = ?").get(claimed.id),
      ).toMatchObject({
        status: "stale",
      });
    } finally {
      f.db.close();
    }
  });

  it("detects a tampered claim snapshot fingerprint", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a")],
      });
      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      }).claim;
      f.db.exec("drop trigger plan_claim_snapshots_no_update");
      f.db
        .prepare("update plan_claim_snapshots set snapshot_sha256 = ? where claim_id = ?")
        .run("0".repeat(64), claimed.id);
      expect(() => f.claims.heartbeat({ claimId: claimed.id, ownerRunId: "run" })).toThrowError(
        expect.objectContaining({ code: "claim_snapshot_invalid" }),
      );
    } finally {
      f.db.close();
    }
  });

  it("keeps pre-binding legacy claims recoverable without fabricating a snapshot", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a")],
      });
      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "legacy-run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      }).claim;
      f.db.prepare("delete from plan_claim_snapshots where claim_id = ?").run(claimed.id);
      f.db
        .prepare(
          `insert into plan_claim_snapshot_exemptions(claim_id, reason, created_at)
           values (?, 'legacy fixture', ?)`,
        )
        .run(claimed.id, new Date().toISOString());
      f.db.prepare("update plan_step_claims set status = 'stale' where id = ?").run(claimed.id);
      const recovered = f.claims.recover({
        sessionId: f.session.id,
        claimId: claimed.id,
        expectedVersion: claimed.claimVersion,
        summary: "Inspected the stopped legacy run without replaying its effects.",
      });
      expect(recovered.claim).toMatchObject({
        status: "released",
        planSnapshotId: null,
        planSnapshotSha256: null,
      });
      expect(recovered.plan.steps[0]?.status).toBe("pending");
      expect(f.executionEvidence.listPlanSnapshots(f.session.id)).toHaveLength(1);
    } finally {
      f.db.close();
    }
  });

  it("advances an active claim revision when unrelated plan work changes", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a"), step("b")],
      });
      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      }).claim;
      const snapshotBefore = f.claims.getClaimSnapshot(claimed.id);
      const claimedPlan = f.claims.plan(f.session.id);
      const updated = f.service.update({
        sessionId: f.session.id,
        revision: plan.revision,
        steps: claimedPlan.steps.map((item) =>
          item.id === "b" ? { ...item, content: "Unrelated work changed" } : item,
        ),
      });
      const current = f.claims.getClaim(claimed.id);
      expect(updated.revision).toBe(plan.revision + 1);
      expect(current).toMatchObject({
        id: claimed.id,
        status: "active",
        revision: updated.revision,
        planRevision: plan.revision,
        claimVersion: claimed.claimVersion + 1,
        planSnapshotId: claimed.planSnapshotId,
      });
      expect(f.claims.getClaimSnapshot(claimed.id)).toEqual(snapshotBefore);

      const completed = f.service.updateWithOwner(
        {
          sessionId: f.session.id,
          revision: updated.revision,
          steps: updated.steps.map((item) =>
            item.id === "a" ? { ...item, status: "completed" as const } : item,
          ),
        },
        "run",
      );
      expect(completed.activeClaims).toEqual([]);
      expect(completed.steps.find((item) => item.id === "a")?.status).toBe("completed");
    } finally {
      f.db.close();
    }
  });

  it("keeps ownership when another run advances unrelated plan work", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a"), step("b")],
      });
      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "owner-run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      }).claim;
      const claimedPlan = f.claims.plan(f.session.id);
      const updated = f.service.updateWithOwner(
        {
          sessionId: f.session.id,
          revision: plan.revision,
          steps: claimedPlan.steps.map((item) =>
            item.id === "b" ? { ...item, content: "Another run updated this step" } : item,
          ),
        },
        "other-run",
      );
      expect(f.claims.getClaim(claimed.id)).toMatchObject({
        ownerRunId: "owner-run",
        status: "active",
        revision: updated.revision,
      });
      expect(() =>
        f.service.updateWithOwner(
          {
            sessionId: f.session.id,
            revision: updated.revision,
            steps: updated.steps.map((item) =>
              item.id === "a" ? { ...item, status: "completed" as const } : item,
            ),
          },
          "other-run",
        ),
      ).toThrowError(/active owner|claim|active/i);
    } finally {
      f.db.close();
    }
  });

  it("does not refresh stale or cancel-requested claims during plan updates", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("stale"), step("cancelled"), step("free")],
      });
      const stale = f.claims.begin({
        sessionId: f.session.id,
        runId: "stale-run",
        ownerSessionId: f.session.id,
        stepId: "stale",
        revision: plan.revision,
      }).claim;
      const cancelled = f.claims.begin({
        sessionId: f.session.id,
        runId: "cancelled-run",
        ownerSessionId: f.session.id,
        stepId: "cancelled",
        revision: plan.revision,
      }).claim;
      f.db.prepare("update plan_step_claims set status = 'stale' where id = ?").run(stale.id);
      f.db
        .prepare("update plan_step_claims set status = 'cancel_requested' where id = ?")
        .run(cancelled.id);
      const staleBefore = f.claims.getClaim(stale.id);
      const cancelledBefore = f.claims.getClaim(cancelled.id);
      const claimedPlan = f.claims.plan(f.session.id);

      f.service.update({
        sessionId: f.session.id,
        revision: plan.revision,
        steps: claimedPlan.steps.map((item) =>
          item.id === "free" ? { ...item, content: "Unrelated work changed" } : item,
        ),
      });

      expect(f.claims.getClaim(stale.id)).toEqual(staleBefore);
      expect(f.claims.getClaim(cancelled.id)).toEqual(cancelledBefore);
    } finally {
      f.db.close();
    }
  });

  it("resumes historical revision drift only for the same live owner and unchanged step", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a"), step("b")],
      });
      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      }).claim;
      const claimedPlan = f.claims.plan(f.session.id);
      const updated = f.service.update({
        sessionId: f.session.id,
        revision: plan.revision,
        steps: claimedPlan.steps.map((item) =>
          item.id === "b" ? { ...item, content: "Unrelated work changed" } : item,
        ),
      });
      f.db
        .prepare("update plan_step_claims set revision = ? where id = ?")
        .run(plan.revision, claimed.id);
      const drifted = f.claims.getClaim(claimed.id);
      if (!drifted) throw new Error("Expected the drifted claim to remain readable.");

      const resumed = f.claims.begin({
        sessionId: f.session.id,
        runId: "run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: updated.revision,
      }).claim;

      expect(resumed).toMatchObject({
        id: claimed.id,
        status: "active",
        revision: updated.revision,
        claimVersion: drifted.claimVersion + 1,
      });
      expect(resumed.planRevision).toBe(plan.revision);
    } finally {
      f.db.close();
    }
  });

  it("rejects historical drift when the claimed step definition no longer matches its snapshot", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a")],
      });
      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      }).claim;
      const metadataKey = `workbench.plan.${f.session.id}`;
      const metadata = f.repository.getSetting(metadataKey) as Record<string, unknown>;
      f.repository.setSetting(metadataKey, { ...metadata, revision: plan.revision + 1 });
      f.db
        .prepare("update session_todos set content = ? where session_id = ? and id = ?")
        .run("Changed outside the claim guard", f.session.id, "a");
      const before = f.claims.getClaim(claimed.id);
      const planBefore = f.claims.plan(f.session.id);

      expect(() =>
        f.claims.begin({
          sessionId: f.session.id,
          runId: "run",
          ownerSessionId: f.session.id,
          stepId: "a",
          revision: planBefore.revision,
        }),
      ).toThrowError(expect.objectContaining({ code: "claim_snapshot_invalid" }));
      expect(f.claims.getClaim(claimed.id)).toEqual(before);
      expect(f.claims.plan(f.session.id)).toEqual(planBefore);
    } finally {
      f.db.close();
    }
  });

  it("does not resume revision drift without an immutable snapshot", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a"), step("b")],
      });
      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      }).claim;
      const claimedPlan = f.claims.plan(f.session.id);
      const updated = f.service.update({
        sessionId: f.session.id,
        revision: plan.revision,
        steps: claimedPlan.steps.map((item) =>
          item.id === "b" ? { ...item, content: "Unrelated work changed" } : item,
        ),
      });
      f.db.prepare("delete from plan_claim_snapshots where claim_id = ?").run(claimed.id);
      f.db
        .prepare(
          `insert into plan_claim_snapshot_exemptions(claim_id, reason, created_at)
           values (?, 'legacy fixture', ?)`,
        )
        .run(claimed.id, new Date().toISOString());
      f.db
        .prepare("update plan_step_claims set revision = ? where id = ?")
        .run(plan.revision, claimed.id);
      const before = f.claims.getClaim(claimed.id);

      expect(() =>
        f.claims.begin({
          sessionId: f.session.id,
          runId: "run",
          ownerSessionId: f.session.id,
          stepId: "a",
          revision: updated.revision,
        }),
      ).toThrowError(expect.objectContaining({ code: "claim_snapshot_invalid" }));
      expect(f.claims.getClaim(claimed.id)).toEqual(before);
    } finally {
      f.db.close();
    }
  });

  it("preserves live parent and child claims when coordinated steps are appended", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("parent"), step("child"), step("stale"), step("cancelled")],
      });
      const child = childSession(f.repository, f.session.id);
      const staleOwner = childSession(f.repository, f.session.id);
      const cancelledOwner = childSession(f.repository, f.session.id);
      const begin = (stepId: string, runId: string, ownerSessionId: string) =>
        f.claims.begin({
          sessionId: f.session.id,
          ownerSessionId,
          runId,
          stepId,
          revision: plan.revision,
        }).claim;
      const parent = begin("parent", "parent-run", f.session.id);
      const worker = begin("child", "child-run", child.id);
      const stale = begin("stale", "stale-run", staleOwner.id);
      const cancelled = begin("cancelled", "cancelled-run", cancelledOwner.id);
      f.db.prepare("update plan_step_claims set status = 'stale' where id = ?").run(stale.id);
      f.db
        .prepare("update plan_step_claims set status = 'cancel_requested' where id = ?")
        .run(cancelled.id);
      const staleBefore = f.claims.getClaim(stale.id);
      const cancelledBefore = f.claims.getClaim(cancelled.id);
      const before = f.claims.plan(f.session.id);
      const notifications: Array<{ revision: number; claimRevision: number | undefined }> = [];
      f.changed.mockClear();
      f.changed.mockImplementation((sessionId) => {
        notifications.push({
          revision: f.claims.plan(sessionId).revision,
          claimRevision: f.claims.getClaim(parent.id)?.revision,
        });
      });

      const linked = f.service.materializeCoordinationSteps(f.session.id, before.revision, [
        {
          taskId: "work-package",
          label: "Implement",
          scope: "A separate work package",
          agentProfileId: "general",
          planStepId: "coordination-work-package",
        },
      ]);
      const after = f.claims.plan(f.session.id);
      expect(linked).toEqual([{ taskId: "work-package", planStepId: "coordination-work-package" }]);
      expect(after.revision).toBe(before.revision + 1);
      expect(after.generation).toBe(before.generation);
      expect(f.changed).toHaveBeenCalledTimes(1);
      expect(f.changed).toHaveBeenCalledWith(f.session.id);
      expect(notifications).toEqual([{ revision: after.revision, claimRevision: after.revision }]);
      expect(after.steps.map(({ updatedAt: _updatedAt, ...item }) => item)).toEqual([
        ...before.steps.map(({ updatedAt: _updatedAt, ...item }) => item),
        expect.objectContaining({ id: "coordination-work-package", status: "pending" }),
      ]);
      for (const original of [parent, worker]) {
        expect(f.claims.getClaim(original.id)).toMatchObject({
          id: original.id,
          ownerSessionId: original.ownerSessionId,
          ownerRunId: original.ownerRunId,
          generation: original.generation,
          revision: after.revision,
          claimVersion: original.claimVersion + 1,
          status: "active",
          leaseUntil: original.leaseUntil,
        });
      }
      expect(f.claims.getClaim(stale.id)).toEqual(staleBefore);
      expect(f.claims.getClaim(cancelled.id)).toEqual(cancelledBefore);
      expect(() =>
        f.claims.settle({
          claimId: parent.id,
          ownerRunId: parent.ownerRunId,
          expectedVersion: parent.claimVersion,
          status: "completed",
        }),
      ).toThrowError(/changed|version/i);
      expect(
        f.claims.heartbeat({ claimId: worker.id, ownerRunId: worker.ownerRunId }),
      ).toMatchObject({
        revision: after.revision,
        status: "active",
      });
    } finally {
      f.db.close();
    }
  });

  it("does not reauthorize a claim whose revision was already obsolete before coordination", () => {
    const f = fixture();
    try {
      const plan = f.service.update({ sessionId: f.session.id, revision: 0, steps: [step("a")] });
      const claim = f.claims.begin({
        sessionId: f.session.id,
        ownerSessionId: f.session.id,
        runId: "parent-run",
        stepId: "a",
        revision: plan.revision,
      }).claim;
      f.db.prepare("update plan_step_claims set revision = ? where id = ?").run(0, claim.id);
      const before = f.claims.plan(f.session.id);
      const claimBefore = f.claims.getClaim(claim.id);
      expect(() =>
        f.service.materializeCoordinationSteps(f.session.id, before.revision, [
          { taskId: "new", label: "New", scope: "New work", agentProfileId: "general" },
        ]),
      ).toThrow();
      expect(f.claims.plan(f.session.id)).toEqual(before);
      expect(f.claims.getClaim(claim.id)).toEqual(claimBefore);
    } finally {
      f.db.close();
    }
  });

  it("rolls back the coordinated append if a live claim cannot be rebound atomically", () => {
    const f = fixture();
    try {
      const plan = f.service.update({ sessionId: f.session.id, revision: 0, steps: [step("a")] });
      const claim = f.claims.begin({
        sessionId: f.session.id,
        ownerSessionId: f.session.id,
        runId: "parent-run",
        stepId: "a",
        revision: plan.revision,
      }).claim;
      const before = f.claims.plan(f.session.id);
      const metadata = f.repository.getSetting(`workbench.plan.${f.session.id}`);
      f.changed.mockClear();
      f.db.exec(`
        create trigger ignore_coordination_claim_revision
        before update on plan_step_claims
        when new.revision <> old.revision
        begin
          select raise(ignore);
        end;
      `);
      expect(() =>
        f.service.materializeCoordinationSteps(f.session.id, before.revision, [
          { taskId: "new", label: "New", scope: "New work", agentProfileId: "general" },
        ]),
      ).toThrow();
      expect(f.claims.plan(f.session.id)).toEqual(before);
      expect(f.claims.getClaim(claim.id)).toEqual(claim);
      expect(f.repository.getSetting(`workbench.plan.${f.session.id}`)).toEqual(metadata);
      expect(f.changed).not.toHaveBeenCalled();
    } finally {
      f.db.close();
    }
  });

  it("rejects an obsolete revision after the plan advances to a new generation", () => {
    const f = fixture();
    try {
      const old = f.service.update({ sessionId: f.session.id, revision: 0, steps: [step("old")] });
      const current = f.service.update({
        sessionId: f.session.id,
        revision: old.revision,
        steps: [],
      });
      expect(current.generation).toBe(old.generation + 1);
      expect(() =>
        f.service.materializeCoordinationSteps(f.session.id, old.revision, [
          { taskId: "old-work", label: "Old", scope: "Old work", agentProfileId: "general" },
        ]),
      ).toThrowError(/plan changed/i);
      expect(f.claims.plan(f.session.id)).toEqual(current);
    } finally {
      f.db.close();
    }
  });

  it("rejects a mismatched generation even when revisions match and preserves an old stale claim", () => {
    const f = fixture();
    try {
      const old = f.service.update({ sessionId: f.session.id, revision: 0, steps: [step("old")] });
      const claim = f.claims.begin({
        sessionId: f.session.id,
        ownerSessionId: f.session.id,
        runId: "old-run",
        stepId: "old",
        revision: old.revision,
      }).claim;
      f.db.prepare("update plan_step_claims set status = 'stale' where id = ?").run(claim.id);
      // Simulate an externally restored or legacy record with a reused plan revision.
      f.db
        .prepare("update plan_generations set generation = generation + 1 where session_id = ?")
        .run(f.session.id);
      const current = f.claims.plan(f.session.id);
      const claimBefore = f.claims.getClaim(claim.id);
      expect(current.revision).toBe(old.revision);
      expect(current.generation).toBe(old.generation + 1);
      f.changed.mockClear();
      expect(() =>
        f.service.materializeCoordinationSteps(
          f.session.id,
          old.revision,
          [{ taskId: "old-work", label: "Old", scope: "Old work", agentProfileId: "general" }],
          old.generation,
        ),
      ).toThrowError(/plan changed/i);
      expect(f.claims.plan(f.session.id)).toEqual(current);
      expect(f.claims.getClaim(claim.id)).toEqual(claimBefore);
      expect(f.changed).not.toHaveBeenCalled();
    } finally {
      f.db.close();
    }
  });

  it("rolls back if a coordination callback also modifies an existing plan step", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("claimed"), step("unchanged")],
      });
      const claim = f.claims.begin({
        sessionId: f.session.id,
        ownerSessionId: f.session.id,
        runId: "parent-run",
        stepId: "claimed",
        revision: plan.revision,
      }).claim;
      const before = f.claims.plan(f.session.id);
      expect(() =>
        f.claims.materializeCoordinationSteps(
          {
            sessionId: f.session.id,
            revision: before.revision,
            tasks: [{ taskId: "new", label: "New", scope: "New work", agentProfileId: "general" }],
          },
          (sessionId, revision, steps, ownerRunId) =>
            f.service.updateWithOwner(
              {
                sessionId,
                revision,
                steps: steps.map((item) =>
                  item.id === "unchanged" ? { ...item, content: "Unexpected edit" } : item,
                ),
              },
              ownerRunId ?? "host:coordination-link",
              true,
              false,
              false,
            ),
        ),
      ).toThrow();
      expect(f.claims.plan(f.session.id)).toEqual(before);
      expect(f.claims.getClaim(claim.id)).toEqual(claim);
    } finally {
      f.db.close();
    }
  });

  it("atomically claims an eligible canonical step and rejects another owner", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a"), step("b", "pending", ["a"])],
      });
      expect(plan).toMatchObject({ generation: 1, revision: 1 });
      const unrelated = f.repository.insertSession({
        title: "Unrelated root",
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
      expect(() =>
        f.claims.begin({
          sessionId: f.session.id,
          runId: "foreign",
          ownerSessionId: unrelated.id,
          agentProfileId: "general",
          stepId: "a",
          revision: plan.revision,
        }),
      ).toThrowError(/direct child/);

      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "run-a",
        ownerSessionId: f.session.id,
        agentProfileId: "primary",
        stepId: "a",
        revision: plan.revision,
      });
      expect(claimed.claim).toMatchObject({
        stepId: "a",
        ownerRunId: "run-a",
        status: "active",
        attempt: 1,
      });
      expect(claimed.plan.steps.find((item) => item.id === "a")?.status).toBe("in_progress");
      const child = childSession(f.repository, f.session.id);
      expect(() =>
        f.claims.begin({
          sessionId: f.session.id,
          runId: "run-b",
          ownerSessionId: child.id,
          agentProfileId: child.agentProfileId,
          stepId: "a",
          revision: plan.revision,
        }),
      ).toThrowError(/already claimed/);
      expect(() =>
        f.claims.begin({
          sessionId: f.session.id,
          runId: "run-b",
          ownerSessionId: child.id,
          agentProfileId: child.agentProfileId,
          stepId: "b",
          revision: plan.revision,
        }),
      ).toThrowError(/dependency/);
    } finally {
      f.db.close();
    }
  });

  it("blocks at breakpoints without changing the plan and renews only a live owner lease", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("review")],
        breakpoints: ["review"],
      });
      let error: unknown;
      try {
        f.claims.begin({
          sessionId: f.session.id,
          runId: "run",
          ownerSessionId: f.session.id,
          stepId: "review",
          revision: plan.revision,
        });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(PlanClaimError);
      expect((error as PlanClaimError).code).toBe("breakpoint");
      expect(f.claims.listClaims(f.session.id)).toEqual([]);
      expect(f.claims.plan(f.session.id).steps[0]?.status).toBe("pending");
    } finally {
      f.db.close();
    }
  });

  it("marks an expired lease stale, never auto-releases it, and requires explicit recovery", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a")],
      });
      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      });
      f.db
        .prepare("update plan_step_claims set lease_until = ?, heartbeat_at = ? where id = ?")
        .run("2000-01-01T00:00:00.000Z", "2000-01-01T00:00:00.000Z", claimed.claim.id);
      expect(f.claims.listClaims(f.session.id)[0]?.status).toBe("stale");
      expect(() =>
        f.claims.heartbeat({ claimId: claimed.claim.id, ownerRunId: "run" }),
      ).toThrowError(/lease expired/);
      expect(() =>
        f.claims.begin({
          sessionId: f.session.id,
          runId: "new",
          ownerSessionId: childSession(f.repository, f.session.id).id,
          agentProfileId: "general",
          stepId: "a",
          revision: plan.revision,
        }),
      ).toThrowError(/already claimed/);
      expect(f.claims.listOwnerRunClaims("run")).toEqual([
        expect.objectContaining({ id: claimed.claim.id, status: "stale" }),
      ]);
      expect(() =>
        f.claims.settle({
          claimId: claimed.claim.id,
          ownerRunId: "run",
          status: "released",
          summary: "Verified the old run stopped and its effects are known.",
        }),
      ).toThrowError(/claim version/i);
      const recovered = f.claims.recover({
        sessionId: f.session.id,
        claimId: claimed.claim.id,
        expectedVersion: f.claims.getClaim(claimed.claim.id)?.claimVersion ?? 0,
        summary: "Verified the old run stopped and its effects are known.",
        evidence: ["runtime:interrupted", "inspection:read-session-files"],
      });
      expect(recovered.claim).toMatchObject({
        status: "released",
        evidence: ["runtime:interrupted", "inspection:read-session-files"],
      });
      expect(recovered.plan.steps[0]?.status).toBe("pending");
      expect(f.claims.listOwnerRunClaims("run")).toEqual([]);
    } finally {
      f.db.close();
    }
  });

  it("detects an expired lease on direct claim access so heartbeat and settle cannot revive it", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a")],
      });
      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      });
      f.db
        .prepare("update plan_step_claims set lease_until = ? where id = ?")
        .run("2000-01-01T00:00:00.000Z", claimed.claim.id);
      const current = f.claims.getClaim(claimed.claim.id);
      expect(current).toMatchObject({ status: "stale" });
      expect(() =>
        f.claims.heartbeat({ claimId: claimed.claim.id, ownerRunId: "run" }),
      ).toThrowError(/lease expired/i);
      expect(() =>
        f.claims.settleLive({
          claimId: claimed.claim.id,
          ownerRunId: "run",
          status: "released",
          expectedVersion: current?.claimVersion ?? 0,
        }),
      ).toThrowError(/expired or no longer active/i);
    } finally {
      f.db.close();
    }
  });

  it("requires the inspected claim version for recovery and rejects a stale CAS", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a")],
      });
      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      });
      f.db
        .prepare("update plan_step_claims set status = 'cancel_requested' where id = ?")
        .run(claimed.claim.id);
      const inspected = f.claims.getClaim(claimed.claim.id);
      expect(inspected?.status).toBe("cancel_requested");
      f.db
        .prepare("update plan_step_claims set claim_version = claim_version + 1 where id = ?")
        .run(claimed.claim.id);
      const planBeforeConflict = f.claims.plan(f.session.id);
      const metadataBeforeConflict = f.repository.getSetting(`workbench.plan.${f.session.id}`);
      expect(() =>
        f.claims.recover({
          sessionId: f.session.id,
          claimId: claimed.claim.id,
          expectedVersion: inspected?.claimVersion ?? 0,
          summary: "Inspected the stopped run and its effects.",
        }),
      ).toThrowError(/claim changed/i);
      expect(f.claims.plan(f.session.id)).toEqual(planBeforeConflict);
      expect(f.repository.getSetting(`workbench.plan.${f.session.id}`)).toEqual(
        metadataBeforeConflict,
      );
      const current = f.claims.getClaim(claimed.claim.id);
      const recovered = f.claims.recover({
        sessionId: f.session.id,
        claimId: claimed.claim.id,
        expectedVersion: current?.claimVersion ?? 0,
        summary: "Inspected the stopped run and its effects.",
      });
      expect(recovered.claim.status).toBe("released");
      expect(recovered.plan.steps[0]?.status).toBe("pending");
    } finally {
      f.db.close();
    }
  });

  it("rejects recovery from an old generation without changing a reused current step", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("shared")],
      });
      const oldClaim = f.claims.begin({
        sessionId: f.session.id,
        runId: "old-run",
        ownerSessionId: f.session.id,
        stepId: "shared",
        revision: plan.revision,
      }).claim;
      f.db.prepare("update plan_step_claims set status = 'stale' where id = ?").run(oldClaim.id);

      // Simulate legacy or externally restored state that bypassed normal generation guards.
      f.db
        .prepare("update plan_generations set generation = 2 where session_id = ?")
        .run(f.session.id);
      f.db
        .prepare("update session_todos set status = 'pending', content = ? where session_id = ?")
        .run("Current generation task", f.session.id);
      const newPlan = f.claims.plan(f.session.id);
      const currentClaim = f.claims.begin({
        sessionId: f.session.id,
        runId: "current-run",
        ownerSessionId: f.session.id,
        stepId: "shared",
        revision: newPlan.revision,
      }).claim;
      const inspectedOldClaim = f.claims.getClaim(oldClaim.id);
      const planBeforeRecovery = f.claims.plan(f.session.id);
      const metadataBeforeRecovery = f.repository.getSetting(`workbench.plan.${f.session.id}`);
      let error: unknown;
      try {
        f.claims.recover({
          sessionId: f.session.id,
          claimId: oldClaim.id,
          expectedVersion: inspectedOldClaim?.claimVersion ?? 0,
          summary: "Inspected the old run and its effects.",
        });
      } catch (caught) {
        error = caught;
      }
      expect(error).toMatchObject({ code: "plan_changed" });
      expect(f.claims.getClaim(oldClaim.id)).toEqual(inspectedOldClaim);
      expect(f.claims.getClaim(currentClaim.id)).toEqual(currentClaim);
      expect(f.claims.plan(f.session.id)).toEqual(planBeforeRecovery);
      expect(f.claims.plan(f.session.id).steps[0]).toMatchObject({
        id: "shared",
        content: "Current generation task",
        status: "in_progress",
      });
      expect(f.repository.getSetting(`workbench.plan.${f.session.id}`)).toEqual(
        metadataBeforeRecovery,
      );
    } finally {
      f.db.close();
    }
  });

  it("lets a legacy update_todos call complete only its own untouched claimed step", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a"), step("b")],
      });
      expect(() =>
        f.service.updateWithOwner(
          {
            sessionId: f.session.id,
            revision: plan.revision,
            steps: [step("a", "in_progress"), step("b")],
          },
          "run",
        ),
      ).toThrowError(/begin_plan_step|active claim/i);
      f.claims.begin({
        sessionId: f.session.id,
        runId: "run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      });
      const current = f.service.state(f.session.id).plan;
      expect(() =>
        f.service.updateWithOwner(
          {
            sessionId: f.session.id,
            revision: current.revision,
            steps: current.steps.map((item) =>
              item.id === "a" ? { ...item, content: "Changed under owner" } : item,
            ),
          },
          "run",
        ),
      ).toThrowError(/cannot change content/);
      const completed = f.service.updateWithOwner(
        {
          sessionId: f.session.id,
          revision: current.revision,
          steps: current.steps.map((item) =>
            item.id === "a" ? { ...item, status: "completed" as const } : item,
          ),
        },
        "run",
      );
      expect(completed.activeClaims).toEqual([]);
      expect(completed.steps.find((item) => item.id === "a")?.status).toBe("completed");
    } finally {
      f.db.close();
    }
  });

  it("does not let another run complete a step whose previous claim is stale", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a")],
      });
      const claim = f.claims.begin({
        sessionId: f.session.id,
        runId: "old-run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      }).claim;
      f.db
        .prepare("update plan_step_claims set lease_until = ? where id = ?")
        .run("2000-01-01T00:00:00.000Z", claim.id);
      const current = f.service.state(f.session.id).plan;
      const currentStep = current.steps.find((item) => item.id === "a");
      expect(currentStep?.status).toBe("in_progress");
      if (!currentStep) throw new Error("Expected the claimed step to remain present.");
      expect(() =>
        f.service.updateWithOwner(
          {
            sessionId: f.session.id,
            revision: current.revision,
            steps: [{ ...currentStep, status: "completed" }],
          },
          "new-run",
        ),
      ).toThrowError(/active claim|stale|inspect|recover/i);
      expect(f.service.state(f.session.id).plan.steps[0]?.status).toBe("in_progress");
      expect(f.claims.getClaim(claim.id)?.status).toBe("stale");
    } finally {
      f.db.close();
    }
  });

  it("does not report settlement when the active claim CAS update is lost", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a")],
      });
      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      });
      f.db.exec(`
        create trigger ignore_claim_settlement
        before update on plan_step_claims
        when new.status = 'released'
        begin
          select raise(ignore);
        end;
      `);
      expect(() =>
        f.claims.settle({
          claimId: claimed.claim.id,
          ownerRunId: "run",
          status: "released",
          summary: "This update must be rejected when CAS changes are lost.",
        }),
      ).toThrowError(/changed while it was being settled/i);
      expect(f.claims.getClaim(claimed.claim.id)).toMatchObject({
        status: "active",
        claimVersion: claimed.claim.claimVersion,
      });
    } finally {
      f.db.close();
    }
  });

  it("settles with the caller version after a heartbeat advances the claim", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a")],
      });
      const claimed = f.claims.begin({
        sessionId: f.session.id,
        runId: "run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      }).claim;
      const inspectedVersion = claimed.claimVersion;
      const heartbeat = f.claims.heartbeat({
        claimId: claimed.id,
        ownerRunId: "run",
      });
      expect(heartbeat.claimVersion).toBeGreaterThan(inspectedVersion);
      expect(() =>
        f.claims.settle({
          claimId: claimed.id,
          ownerRunId: "run",
          status: "completed",
          expectedVersion: inspectedVersion,
          summary: "A stale caller must not settle after heartbeat.",
        }),
      ).toThrowError(/changed while it was being settled/i);
      expect(f.claims.getClaim(claimed.id)).toMatchObject({
        status: "active",
        claimVersion: heartbeat.claimVersion,
      });

      expect(
        f.claims.settle({
          claimId: claimed.id,
          ownerRunId: "run",
          status: "completed",
          expectedVersion: heartbeat.claimVersion,
          summary: "The caller refreshed the claim version before settling.",
        }).claim,
      ).toMatchObject({ status: "completed" });
    } finally {
      f.db.close();
    }
  });

  it("advances generation on reset, strips live ownership from saved plans and rejects stale work", () => {
    const f = fixture();
    try {
      const plan = f.service.update({
        sessionId: f.session.id,
        revision: 0,
        steps: [step("a")],
      });
      f.claims.begin({
        sessionId: f.session.id,
        runId: "run",
        ownerSessionId: f.session.id,
        stepId: "a",
        revision: plan.revision,
      });
      const snapshot = f.service.saveProjectPlan(f.session.id, "Clean snapshot");
      expect(snapshot.plan.activeClaims).toBeUndefined();
      expect(() =>
        f.service.update({
          sessionId: f.session.id,
          revision: plan.revision,
          steps: [],
        }),
      ).toThrowError(/unresolved/);
      f.claims.settleOwnerRun("run", "released");
      const cleared = f.service.update({
        sessionId: f.session.id,
        revision: f.service.state(f.session.id).plan.revision,
        steps: [],
      });
      expect(cleared.generation).toBe(2);
      const bound = f.service.applyProjectPlan(f.session.id, snapshot.id, cleared.revision);
      expect(bound.generation).toBe(3);
      const rebuilt = f.service.update({
        sessionId: f.session.id,
        revision: bound.revision,
        steps: [step("replacement")],
      });
      expect(rebuilt.generation).toBe(4);
    } finally {
      f.db.close();
    }
  });
});
