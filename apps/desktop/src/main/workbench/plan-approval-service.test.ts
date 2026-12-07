import { describe, expect, it, vi } from "vitest";
import type { SessionTodo } from "../../shared/domain";
import { PlanApprovalError } from "../../shared/plan-approval";
import { SessionWorkbenchService } from "../chat/session-workbench-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import {
  planApprovalKey as approvalKey,
  PlanApprovalService,
  planDefinitionSha256,
} from "./plan-approval-service";
import { PlanClaimService } from "./plan-claim-service";

function fixture() {
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  const session = repository.insertSession({
    title: "Approval plan",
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
  const claims = new PlanClaimService(database, repository);
  const workbench = new SessionWorkbenchService(repository, emit, claims);
  let clock = Date.parse("2026-12-06T00:00:00.000Z");
  const approvals = new PlanApprovalService(
    repository,
    claims,
    () => clock,
    workbench,
    repository.runInSavepoint.bind(repository),
  );
  return {
    database,
    repository,
    session,
    claims,
    workbench,
    approvals,
    setClock(value: number) {
      clock = value;
    },
  };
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
  updatedAt: "2026-12-06T00:00:00.000Z",
  dependsOn,
});

function reviewPlan(
  f: ReturnType<typeof fixture>,
  steps: SessionTodo[] = [step("a"), step("b", "pending", ["a"])],
  breakpoints: string[] = ["b"],
) {
  const plan = f.workbench.update(
    {
      sessionId: f.session.id,
      revision: 0,
      steps,
      breakpoints,
    },
    false,
    true,
  );
  const definitionSha256 = planDefinitionSha256(
    f.session.id,
    plan.generation,
    plan.revision,
    plan.steps,
    plan.breakpoints,
  );
  return { plan, definitionSha256 };
}

function expectCode(code: PlanApprovalError["code"], action: () => unknown): void {
  try {
    action();
    throw new Error(`Expected PlanApprovalError ${code}.`);
  } catch (error) {
    expect(error).toBeInstanceOf(PlanApprovalError);
    expect((error as PlanApprovalError).code).toBe(code);
  }
}

function activateReviewedPlan(f: ReturnType<typeof fixture>) {
  const { plan, definitionSha256 } = reviewPlan(f);
  f.approvals.setMode({ sessionId: f.session.id, mode: "plan" });
  const approval = f.approvals.approve({
    sessionId: f.session.id,
    expectedGeneration: plan.generation,
    expectedRevision: plan.revision,
    expectedDefinitionSha256: definitionSha256,
  });
  f.approvals.setMode({ sessionId: f.session.id, mode: "autonomous" });
  return { plan, approval };
}

function beginFirstStep(f: ReturnType<typeof fixture>, revision: number) {
  return f.approvals.beginApprovedStep({
    sessionId: f.session.id,
    runId: "approved-run",
    ownerSessionId: f.session.id,
    stepId: "a",
    revision,
  });
}

describe("persistent plan approval", () => {
  it("returns the identity and digest of the same plan snapshot", () => {
    const f = fixture();
    const { plan, definitionSha256 } = reviewPlan(f);
    expect(f.approvals.view(f.session.id)).toMatchObject({
      planGeneration: plan.generation,
      planRevision: plan.revision,
      gate: { definitionSha256 },
    });
  });

  it("can activate a legacy review approval so missing approval remains blocked", () => {
    const f = fixture();
    const { plan, definitionSha256 } = reviewPlan(f);
    f.repository.runInSavepoint(() => {
      f.approvals.approve({
        sessionId: f.session.id,
        expectedGeneration: plan.generation,
        expectedRevision: plan.revision,
        expectedDefinitionSha256: definitionSha256,
      });
      f.approvals.setMode({ sessionId: f.session.id, mode: "autonomous" });
    });
    expect(beginFirstStep(f, plan.revision).plan.reviewRequired).toBe(false);
    f.repository.removeSetting(`workbench.planApproval.${f.session.id}`);
    expect(f.approvals.gate(f.session.id)).toMatchObject({ allowed: false, status: "missing" });
  });

  it("approves only the exact reviewed generation, revision and definition", () => {
    const f = fixture();
    const { plan, definitionSha256 } = reviewPlan(f);
    f.setClock(Date.parse("2026-12-06T10:00:00.000Z"));
    const approved = f.approvals.approve({
      sessionId: f.session.id,
      expectedGeneration: plan.generation,
      expectedRevision: plan.revision,
      expectedDefinitionSha256: definitionSha256,
      reason: "Reviewed the proposed execution",
    });
    expect(approved).toMatchObject({
      sessionId: f.session.id,
      generation: plan.generation,
      revision: plan.revision,
      definitionSha256,
      approvalKey: approvalKey(f.session.id, plan.generation, plan.revision),
      status: "approved",
      approvedBy: "user",
      approvedAt: "2026-12-06T10:00:00.000Z",
      revokedAt: null,
      reason: "Reviewed the proposed execution",
    });
    expect(f.approvals.gate(f.session.id)).toMatchObject({
      allowed: true,
      status: "approved",
      currentApprovalKey: approved.approvalKey,
      reason: null,
    });
    expect(f.approvals.assertExecutable(f.session.id)).toEqual(approved);
  });

  it("fails closed for missing, revoked, mismatched and malformed persisted approval", () => {
    const f = fixture();
    const { plan, definitionSha256 } = reviewPlan(f);
    expectCode("approval_missing", () => f.approvals.assertExecutable(f.session.id));

    expectCode("approval_mismatch", () =>
      f.approvals.approve({
        sessionId: f.session.id,
        expectedGeneration: plan.generation,
        expectedRevision: plan.revision,
        expectedDefinitionSha256: "0".repeat(64),
      }),
    );
    const approved = f.approvals.approve({
      sessionId: f.session.id,
      expectedGeneration: plan.generation,
      expectedRevision: plan.revision,
      expectedDefinitionSha256: definitionSha256,
    });
    const revoked = f.approvals.revoke({
      sessionId: f.session.id,
      expectedApprovalKey: approved.approvalKey,
      reason: "User stopped the plan",
    });
    expect(revoked.status).toBe("revoked");
    expectCode("approval_revoked", () => f.approvals.assertExecutable(f.session.id));

    f.repository.setSetting(`workbench.planApproval.${f.session.id}`, {
      ...approved,
      status: "approved",
    });
    f.database
      .prepare("update app_settings set value_json = ? where key = ?")
      .run("{", `workbench.planApproval.${f.session.id}`);
    expect(f.approvals.gate(f.session.id)).toMatchObject({
      allowed: false,
      status: "mismatch",
      approval: null,
    });
    expectCode("approval_mismatch", () => f.approvals.assertExecutable(f.session.id));
  });

  it("rejects stale owner views and does not approve an empty plan", () => {
    const f = fixture();
    expectCode("plan_empty", () =>
      f.approvals.approve({
        sessionId: f.session.id,
        expectedGeneration: 1,
        expectedRevision: 1,
        expectedDefinitionSha256: "0".repeat(64),
      }),
    );
    const { plan, definitionSha256 } = reviewPlan(f);
    const next = f.workbench.update({
      sessionId: f.session.id,
      revision: plan.revision,
      steps: [step("a"), step("b", "pending", ["a"]), step("c")],
    });
    expectCode("plan_changed", () =>
      f.approvals.approve({
        sessionId: f.session.id,
        expectedGeneration: plan.generation,
        expectedRevision: plan.revision,
        expectedDefinitionSha256: definitionSha256,
      }),
    );
    expect(
      f.approvals.approve({
        sessionId: f.session.id,
        expectedGeneration: next.generation,
        expectedRevision: next.revision,
        expectedDefinitionSha256: planDefinitionSha256(
          f.session.id,
          next.generation,
          next.revision,
          next.steps,
          next.breakpoints,
        ),
      }).revision,
    ).toBe(next.revision);
  });

  it("invalidates approved scope when plan definition changes and never trusts revision alone", () => {
    const f = fixture();
    const { plan, definitionSha256 } = reviewPlan(f);
    const approved = f.approvals.approve({
      sessionId: f.session.id,
      expectedGeneration: plan.generation,
      expectedRevision: plan.revision,
      expectedDefinitionSha256: definitionSha256,
    });
    const changed = f.workbench.update({
      sessionId: f.session.id,
      revision: plan.revision,
      steps: [step("a"), { ...step("b"), content: "A different reviewed outcome" }],
      breakpoints: [],
    });
    expect(changed.revision).toBeGreaterThan(approved.revision);
    const superseded = f.approvals.reconcile(f.session.id);
    expect(superseded).toMatchObject({
      status: "superseded",
      revision: approved.revision,
      definitionSha256: approved.definitionSha256,
    });
    expect(f.approvals.gate(f.session.id)).toMatchObject({
      allowed: false,
      status: "superseded",
    });
    expectCode("approval_superseded", () => f.approvals.assertExecutable(f.session.id));
  });

  it("does not inherit approval when a fork copies the plan under a new session", () => {
    const f = fixture();
    const { plan, definitionSha256 } = reviewPlan(f);
    f.approvals.approve({
      sessionId: f.session.id,
      expectedGeneration: plan.generation,
      expectedRevision: plan.revision,
      expectedDefinitionSha256: definitionSha256,
    });
    const fork = f.repository.forkSession(f.session.id, null);
    expect(fork.id).not.toBe(f.session.id);
    expect(f.approvals.gate(fork.id)).toMatchObject({
      allowed: false,
      status: "missing",
    });
    expect(f.approvals.get(fork.id)).toBeNull();
  });

  it("allows execution when the current plan does not require review", () => {
    const f = fixture();
    f.workbench.update({
      sessionId: f.session.id,
      revision: 0,
      steps: [step("a")],
    });
    expect(f.approvals.gate(f.session.id)).toMatchObject({
      allowed: true,
      status: "missing",
      currentApprovalKey: approvalKey(
        f.session.id,
        f.workbench.state(f.session.id).plan.generation,
        f.workbench.state(f.session.id).plan.revision,
      ),
    });
    expectCode("approval_not_required", () => f.approvals.assertExecutable(f.session.id));
  });

  it("rejects stale revoke keys and unknown sessions", () => {
    const f = fixture();
    const { plan, definitionSha256 } = reviewPlan(f);
    const approved = f.approvals.approve({
      sessionId: f.session.id,
      expectedGeneration: plan.generation,
      expectedRevision: plan.revision,
      expectedDefinitionSha256: definitionSha256,
    });
    expectCode("approval_mismatch", () =>
      f.approvals.revoke({
        sessionId: f.session.id,
        expectedApprovalKey: "f".repeat(64),
      }),
    );
    expect(
      f.approvals.revoke({
        sessionId: f.session.id,
        expectedApprovalKey: approved.approvalKey,
      }).status,
    ).toBe("revoked");
    expectCode("session_not_found", () => f.approvals.gate("missing-session"));
  });

  it("keeps plan mode gated until the exact current revision is approved", () => {
    const f = fixture();
    const { plan, definitionSha256 } = reviewPlan(f);
    expect(f.approvals.mode(f.session.id).mode).toBe("autonomous");
    expect(f.approvals.setMode({ sessionId: f.session.id, mode: "plan" }).mode).toBe("plan");
    expectCode("approval_missing", () =>
      f.approvals.setMode({ sessionId: f.session.id, mode: "autonomous" }),
    );
    expectCode("approval_missing", () => f.approvals.assertExecutable(f.session.id));

    const approved = f.approvals.approve({
      sessionId: f.session.id,
      expectedGeneration: plan.generation,
      expectedRevision: plan.revision,
      expectedDefinitionSha256: definitionSha256,
    });
    expect(f.approvals.setMode({ sessionId: f.session.id, mode: "autonomous" })).toMatchObject({
      mode: "autonomous",
      approvedPlanGeneration: plan.generation,
      approvedPlanRevision: plan.revision,
      approvedApprovalKey: approved.approvalKey,
    });
    expect(f.approvals.assertExecutable(f.session.id)).toEqual(approved);
  });

  it("leaves an empty unapproved Plan mode and keeps ordinary plans autonomous", () => {
    const f = fixture();
    f.approvals.setMode({ sessionId: f.session.id, mode: "plan" });
    expect(f.approvals.view(f.session.id)).toMatchObject({
      mode: { mode: "plan" },
      gate: { allowed: false, status: "missing" },
    });

    const autonomous = f.approvals.setMode({ sessionId: f.session.id, mode: "autonomous" });
    expect(autonomous).toMatchObject({
      mode: "autonomous",
      approvedPlanGeneration: null,
      approvedPlanRevision: null,
      approvedApprovalKey: null,
    });
    expect(f.approvals.mode(f.session.id)).toEqual(autonomous);
    expect(f.approvals.view(f.session.id)).toMatchObject({
      mode: autonomous,
      gate: { allowed: true, status: "missing" },
    });

    f.workbench.update({ sessionId: f.session.id, revision: 0, steps: [step("a")] });
    expect(f.approvals.view(f.session.id)).toMatchObject({
      mode: { mode: "autonomous" },
      gate: { allowed: true, status: "missing" },
    });
  });

  it("does not treat an unreadable approval as an unapproved empty Plan", () => {
    const f = fixture();
    f.approvals.setMode({ sessionId: f.session.id, mode: "plan" });
    const key = `workbench.planApproval.${f.session.id}`;
    f.repository.setSetting(key, {});
    f.database.prepare("update app_settings set value_json = ? where key = ?").run("{", key);

    expectCode("approval_mismatch", () =>
      f.approvals.setMode({ sessionId: f.session.id, mode: "autonomous" }),
    );
    expect(f.approvals.view(f.session.id)).toMatchObject({
      mode: { mode: "plan" },
      gate: { allowed: false, status: "mismatch" },
    });
    expectCode("approval_mismatch", () => f.approvals.assertEffectAllowed(f.session.id));
  });

  it.each(["approved", "revoked", "superseded"] as const)(
    "does not discard a %s approval to leave an empty Plan",
    (status) => {
      const f = fixture();
      f.approvals.setMode({ sessionId: f.session.id, mode: "plan" });
      const at = "2026-12-06T00:00:00.000Z";
      f.repository.setSetting(`workbench.planApproval.${f.session.id}`, {
        schemaVersion: 1,
        sessionId: f.session.id,
        generation: 1,
        revision: 1,
        definitionSha256: "a".repeat(64),
        approvalKey: approvalKey(f.session.id, 1, 1),
        status,
        approvedAt: at,
        approvedBy: "user",
        revokedAt: status === "revoked" ? at : null,
        revokedBy: status === "revoked" ? "user" : null,
        reason: null,
      });

      expectCode("plan_empty", () =>
        f.approvals.setMode({ sessionId: f.session.id, mode: "autonomous" }),
      );
      expect(f.approvals.mode(f.session.id).mode).toBe("plan");
      expect(f.approvals.get(f.session.id)?.status).toBe(status);
      expect(f.approvals.gate(f.session.id).allowed).toBe(false);
    },
  );

  it("does not clear an unreadable mode record as an empty Plan exit", () => {
    const f = fixture();
    const key = `workbench.planMode.${f.session.id}`;
    f.repository.setSetting(key, {});
    f.database.prepare("update app_settings set value_json = ? where key = ?").run("{", key);

    expect(f.approvals.mode(f.session.id).mode).toBe("plan");
    expectCode("plan_empty", () =>
      f.approvals.setMode({ sessionId: f.session.id, mode: "autonomous" }),
    );
    expect(f.repository.hasSetting(key)).toBe(true);
    expect(f.approvals.gate(f.session.id)).toMatchObject({ allowed: false, status: "missing" });
  });

  it("does not clear an empty activation when its approval is missing", () => {
    const f = fixture();
    const key = `workbench.planMode.${f.session.id}`;
    f.repository.setSetting(key, {
      schemaVersion: 1,
      mode: "autonomous",
      updatedAt: "2026-12-06T00:00:00.000Z",
      approvedPlanGeneration: null,
      approvedPlanRevision: null,
      approvedApprovalKey: null,
    });

    expect(f.approvals.mode(f.session.id).mode).toBe("plan");
    expectCode("plan_empty", () =>
      f.approvals.setMode({ sessionId: f.session.id, mode: "autonomous" }),
    );
    expect(f.repository.hasSetting(key)).toBe(true);
    expect(f.approvals.gate(f.session.id).allowed).toBe(false);
  });

  it("consumes the exact approval when its first execution step starts", () => {
    const f = fixture();
    const { plan, approval } = activateReviewedPlan(f);

    const claimed = beginFirstStep(f, plan.revision);
    expect(claimed.plan.steps.find((item) => item.id === "a")?.status).toBe("in_progress");

    expect(f.approvals.gate(f.session.id)).toMatchObject({
      allowed: true,
      status: "approved",
      currentApprovalKey: approvalKey(f.session.id, claimed.plan.generation, claimed.plan.revision),
    });
    expect(f.approvals.get(f.session.id)).toMatchObject({
      status: "approved",
      revision: claimed.plan.revision,
    });
    expect(approval.revision).toBeLessThan(claimed.plan.revision);
    expect(() => f.approvals.assertEffectAllowed(f.session.id)).not.toThrow();
  });

  it("re-entering plan mode revokes the activation of an earlier approval", () => {
    const f = fixture();
    const { plan } = activateReviewedPlan(f);
    const planMode = f.approvals.setMode({ sessionId: f.session.id, mode: "plan" });
    expect(planMode).toMatchObject({
      mode: "plan",
      approvedPlanGeneration: null,
      approvedPlanRevision: null,
      approvedApprovalKey: null,
    });
    expect(f.approvals.gate(f.session.id)).toMatchObject({
      allowed: false,
      status: "superseded",
    });
    expectCode("approval_missing", () =>
      f.approvals.setMode({ sessionId: f.session.id, mode: "autonomous" }),
    );
    const definitionSha256 = f.approvals.gate(f.session.id).definitionSha256;
    if (!definitionSha256) throw new Error("Expected a definition digest for the reviewed plan.");
    f.approvals.approve({
      sessionId: f.session.id,
      expectedGeneration: plan.generation,
      expectedRevision: plan.revision,
      expectedDefinitionSha256: definitionSha256,
    });
    expect(f.approvals.setMode({ sessionId: f.session.id, mode: "autonomous" }).mode).toBe(
      "autonomous",
    );
  });

  it("continues enforcing revocation after the first claimed step clears reviewRequired", () => {
    const f = fixture();
    const { plan } = activateReviewedPlan(f);
    const claimed = beginFirstStep(f, plan.revision);
    expect(claimed.plan.reviewRequired).toBe(false);
    const current = f.approvals.get(f.session.id);
    expect(current?.status).toBe("approved");
    if (!current) throw new Error("Expected an active approval after beginning the first step.");
    f.approvals.revoke({
      sessionId: f.session.id,
      expectedApprovalKey: current.approvalKey,
    });
    expect(f.approvals.gate(f.session.id)).toMatchObject({ allowed: false, status: "revoked" });
    expectCode("approval_revoked", () => f.approvals.assertEffectAllowed(f.session.id));
  });

  it("rejects changed definitions after the first step even if the revision did not change", () => {
    const f = fixture();
    const { plan } = activateReviewedPlan(f);
    const claimed = beginFirstStep(f, plan.revision);
    expect(claimed.plan.reviewRequired).toBe(false);
    f.database
      .prepare("update session_todos set content = ? where session_id = ? and id = ?")
      .run("Altered after approval", f.session.id, "b");
    expect(f.workbench.state(f.session.id).plan.revision).toBe(claimed.plan.revision);
    expect(f.approvals.gate(f.session.id)).toMatchObject({ allowed: false, status: "mismatch" });
    expectCode("approval_mismatch", () => f.approvals.assertEffectAllowed(f.session.id));
    expect(f.approvals.reconcile(f.session.id)?.status).toBe("superseded");
    expect(f.approvals.gate(f.session.id)).toMatchObject({ allowed: false, status: "superseded" });
    expectCode("approval_superseded", () => f.approvals.assertEffectAllowed(f.session.id));
  });

  it("fails closed on an unreadable approval even after reviewRequired was cleared", () => {
    const f = fixture();
    const { plan } = activateReviewedPlan(f);
    const claimed = beginFirstStep(f, plan.revision);
    expect(claimed.plan.reviewRequired).toBe(false);
    f.database
      .prepare("update app_settings set value_json = ? where key = ?")
      .run("{", `workbench.planApproval.${f.session.id}`);
    expect(f.approvals.gate(f.session.id)).toMatchObject({
      allowed: false,
      status: "mismatch",
      approval: null,
    });
    expectCode("approval_mismatch", () => f.approvals.assertEffectAllowed(f.session.id));
  });

  it("fails closed when an activated plan loses its approval record", () => {
    const f = fixture();
    const { plan } = activateReviewedPlan(f);
    expect(beginFirstStep(f, plan.revision).plan.reviewRequired).toBe(false);
    f.database
      .prepare("delete from app_settings where key = ?")
      .run(`workbench.planApproval.${f.session.id}`);
    expect(f.approvals.gate(f.session.id).allowed).toBe(false);
    expect(() => f.approvals.assertEffectAllowed(f.session.id)).toThrow();
  });

  it.each([
    ["invalid JSON", "{"],
    ["an array", "[]"],
    ["an invalid mode", JSON.stringify({ schemaVersion: 1, mode: "unknown" })],
  ])("treats a stored mode containing %s as plan mode", (_label, stored) => {
    const f = fixture();
    const { plan } = activateReviewedPlan(f);
    expect(beginFirstStep(f, plan.revision).plan.reviewRequired).toBe(false);
    f.database
      .prepare("update app_settings set value_json = ? where key = ?")
      .run(stored, `workbench.planMode.${f.session.id}`);
    expect(f.approvals.mode(f.session.id).mode).toBe("plan");
  });

  it.each([
    ["a partial activation", { approvedPlanRevision: null }],
    [
      "an empty activation",
      { approvedPlanGeneration: null, approvedPlanRevision: null, approvedApprovalKey: null },
    ],
    ["an inconsistent key", { approvedApprovalKey: "wrong-key" }],
    ["an activated plan-mode record", { mode: "plan" }],
  ])("fails closed for %s", (_label, corrupt) => {
    const f = fixture();
    const { plan } = activateReviewedPlan(f);
    beginFirstStep(f, plan.revision);
    const current = f.approvals.mode(f.session.id);
    f.repository.setSetting(`workbench.planMode.${f.session.id}`, { ...current, ...corrupt });
    expect(f.approvals.mode(f.session.id).mode).toBe("plan");
    expect(f.approvals.gate(f.session.id).allowed).toBe(false);
    expect(() => f.approvals.assertEffectAllowed(f.session.id)).toThrow();
  });

  it("rebinds approval and activation after non-claim step progress", () => {
    const f = fixture();
    const workbench = new SessionWorkbenchService(f.repository, vi.fn());
    const approvals = new PlanApprovalService(
      f.repository,
      {
        plan: (sessionId) => workbench.state(sessionId).plan,
        begin: (input) => workbench.beginStep(input, false),
      },
      Date.now,
      workbench,
      f.repository.runInSavepoint.bind(f.repository),
    );
    approvals.setMode({ sessionId: f.session.id, mode: "plan" });
    const proposed = workbench.update(
      { sessionId: f.session.id, revision: 0, steps: [step("a"), step("b")] },
      false,
      true,
    );
    const digest = approvals.gate(f.session.id).definitionSha256;
    if (!digest) throw new Error("Expected a definition digest.");
    approvals.approve({
      sessionId: f.session.id,
      expectedGeneration: proposed.generation,
      expectedRevision: proposed.revision,
      expectedDefinitionSha256: digest,
    });
    approvals.setMode({ sessionId: f.session.id, mode: "autonomous" });
    const started = approvals.beginApprovedStep({
      sessionId: f.session.id,
      runId: "non-claim-run",
      ownerSessionId: f.session.id,
      stepId: "a",
      revision: proposed.revision,
    });
    expect(started.claim).toBeNull();
    expect(started.plan.revision).toBeGreaterThan(proposed.revision);
    expect(approvals.gate(f.session.id)).toMatchObject({ allowed: true, status: "approved" });
    expect(approvals.mode(f.session.id)).toMatchObject({
      approvedPlanRevision: started.plan.revision,
      approvedApprovalKey: approvals.get(f.session.id)?.approvalKey,
    });
  });

  it.each([
    ["stale revision", (revision: number) => ({ revision: revision - 1, stepId: "a" })],
    ["missing step", (revision: number) => ({ revision, stepId: "missing" })],
    ["unmet dependency", (revision: number) => ({ revision, stepId: "b" })],
  ])("does not unlock or alter approval when %s is rejected", (_name, invalidInput) => {
    const f = fixture();
    const { plan } = activateReviewedPlan(f);
    const beforePlan = f.workbench.state(f.session.id).plan;
    const beforeApproval = f.approvals.get(f.session.id);
    const beforeMode = f.approvals.mode(f.session.id);
    expect(() =>
      f.approvals.beginApprovedStep({
        sessionId: f.session.id,
        runId: "approved-run",
        ownerSessionId: f.session.id,
        ...invalidInput(plan.revision),
      }),
    ).toThrow();
    expect(f.workbench.state(f.session.id).plan).toEqual(beforePlan);
    expect(f.approvals.get(f.session.id)).toEqual(beforeApproval);
    expect(f.approvals.mode(f.session.id)).toEqual(beforeMode);
  });

  it("rolls back the plan unlock and approval rebind when the claim fails", () => {
    const f = fixture();
    const { plan } = activateReviewedPlan(f);
    const beforePlan = f.workbench.state(f.session.id).plan;
    const beforeApproval = f.approvals.get(f.session.id);
    const beforeMode = f.approvals.mode(f.session.id);
    vi.spyOn(f.claims, "begin").mockImplementationOnce(() => {
      throw new Error("Injected claim failure");
    });
    expect(() => beginFirstStep(f, plan.revision)).toThrow("Injected claim failure");
    expect(f.workbench.state(f.session.id).plan).toEqual(beforePlan);
    expect(f.approvals.get(f.session.id)).toEqual(beforeApproval);
    expect(f.approvals.mode(f.session.id)).toEqual(beforeMode);
  });

  it("blocks effects when execution changes beyond the approved revision", () => {
    const f = fixture();
    const { plan, definitionSha256 } = reviewPlan(f);
    f.approvals.approve({
      sessionId: f.session.id,
      expectedGeneration: plan.generation,
      expectedRevision: plan.revision,
      expectedDefinitionSha256: definitionSha256,
    });
    f.approvals.assertEffectAllowed(f.session.id);
    f.workbench.update({
      sessionId: f.session.id,
      revision: plan.revision,
      steps: [step("a"), step("b", "pending", ["a"]), step("c")],
    });
    expectCode("approval_mismatch", () => f.approvals.assertEffectAllowed(f.session.id));
  });
});
