import { createHash } from "node:crypto";
import type { SessionTodo } from "../../shared/domain";
import {
  type ApprovePlanInput,
  type BeginApprovedPlanStepInput,
  type BeginApprovedPlanStepResult,
  MAX_PLAN_APPROVAL_ID_CHARS,
  MAX_PLAN_APPROVAL_REASON_CHARS,
  PLAN_APPROVAL_SCHEMA_VERSION,
  type PlanApproval,
  PlanApprovalError,
  type PlanApprovalGate,
  type PlanApprovalStatus,
  type PlanApprovalView,
  type PlanMode,
  type PlanModeState,
  planApprovalKey,
  type RevokePlanApprovalInput,
  type SetPlanModeInput,
} from "../../shared/plan-approval";
import type { BeginPlanStepInput, SessionPlan } from "../../shared/workbench";

import type { SessionWorkbenchService } from "../chat/session-workbench-service";
import type { Repository } from "../storage/repository";
import { PlanClaimError, type PlanClaimService } from "./plan-claim-service";

const APPROVAL_SETTING_PREFIX = "workbench.planApproval.";
const MODE_SETTING_PREFIX = "workbench.planMode.";
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const APPROVAL_STATUSES = new Set<PlanApprovalStatus>(["approved", "revoked", "superseded"]);

function fail(code: PlanApprovalError["code"], message: string): never {
  throw new PlanApprovalError(code, message);
}

function settingKey(sessionId: string): string {
  return `${APPROVAL_SETTING_PREFIX}${sessionId}`;
}

function modeSettingKey(sessionId: string): string {
  return `${MODE_SETTING_PREFIX}${sessionId}`;
}

function boundedId(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > MAX_PLAN_APPROVAL_ID_CHARS ||
    value.includes("\u0000")
  )
    return fail("invalid", `${label}无效。`);
  return value.trim();
}

function safeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0)
    return fail("invalid", `${label}必须是非负整数。`);
  return Number(value);
}

function positiveInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1)
    return fail("invalid", `${label}必须是正整数。`);
  return Number(value);
}

function sha256(value: unknown, label: string): string {
  const normalized = boundedId(value, label);
  if (!SHA256_PATTERN.test(normalized)) return fail("invalid", `${label}不是 SHA-256 摘要。`);
  return normalized;
}

function reason(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.includes("\u0000"))
    return fail("invalid", "审批说明无效。");
  const normalized = value.trim();
  if (normalized.length > MAX_PLAN_APPROVAL_REASON_CHARS)
    return fail("invalid", `审批说明不能超过 ${MAX_PLAN_APPROVAL_REASON_CHARS} 个字符。`);
  return normalized || null;
}

function stableStep(step: SessionTodo): unknown {
  return {
    id: step.id,
    content: step.content.trim(),
    priority: step.priority,
    dependsOn: [...(step.dependsOn ?? [])].sort(),
  };
}

/**
 * The definition digest excludes volatile timestamps and progress. Starting,
 * completing or cancelling an already approved step is not a scope change;
 * content, dependencies, breakpoints and generation/revision remain bound.
 */
export function planDefinitionSha256(
  sessionId: string,
  generation: number,
  revision: number,
  steps: readonly SessionTodo[],
  breakpoints: readonly string[],
): string {
  const payload = {
    schemaVersion: 1,
    sessionId,
    generation,
    revision,
    breakpoints: [...new Set(breakpoints)].sort(),
    steps: [...steps].sort((left, right) => left.id.localeCompare(right.id)).map(stableStep),
  };
  return createHash("sha256").update(JSON.stringify(payload), "utf8").digest("hex");
}

export { planApprovalKey } from "../../shared/plan-approval";

function parseApproval(value: unknown): PlanApproval | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (
    raw.schemaVersion !== PLAN_APPROVAL_SCHEMA_VERSION ||
    typeof raw.sessionId !== "string" ||
    !raw.sessionId ||
    !Number.isSafeInteger(raw.generation) ||
    Number(raw.generation) < 1 ||
    !Number.isSafeInteger(raw.revision) ||
    Number(raw.revision) < 1 ||
    typeof raw.definitionSha256 !== "string" ||
    !SHA256_PATTERN.test(raw.definitionSha256) ||
    typeof raw.approvalKey !== "string" ||
    !raw.approvalKey ||
    !APPROVAL_STATUSES.has(raw.status as PlanApprovalStatus) ||
    raw.approvedBy !== "user" ||
    !Number.isFinite(Date.parse(String(raw.approvedAt))) ||
    (raw.revokedAt !== null && !Number.isFinite(Date.parse(String(raw.revokedAt)))) ||
    (raw.revokedBy !== null && raw.revokedBy !== "user") ||
    (raw.reason !== null && typeof raw.reason !== "string")
  )
    return null;
  return raw as unknown as PlanApproval;
}

export class PlanApprovalService {
  constructor(
    private readonly repository: Repository,
    private readonly claims: Pick<PlanClaimService, "plan"> & {
      begin?: (input: BeginPlanStepInput) => BeginApprovedPlanStepResult;
    },
    private readonly clock: () => number = Date.now,
    private readonly workbench?: SessionWorkbenchService,
    private readonly transaction?: <T>(operation: () => T) => T,
  ) {}

  get(sessionId: string): PlanApproval | null {
    boundedId(sessionId, "会话标识");
    const getSession = this.repository.getSession;
    if (typeof getSession === "function" && !getSession.call(this.repository, sessionId))
      fail("session_not_found", "会话不存在。");
    return parseApproval(this.repository.getSetting(settingKey(sessionId)));
  }

  hasStoredApproval(sessionId: string): boolean {
    boundedId(sessionId, "会话标识");
    return this.repository.hasSetting(settingKey(sessionId));
  }

  mode(sessionId: string): PlanModeState {
    boundedId(sessionId, "会话标识");
    const getSession = this.repository.getSession;
    if (typeof getSession === "function" && !getSession.call(this.repository, sessionId))
      fail("session_not_found", "会话不存在。");
    const stored = this.repository.getSetting(modeSettingKey(sessionId));
    const fallback = (mode: PlanMode): PlanModeState => ({
      schemaVersion: PLAN_APPROVAL_SCHEMA_VERSION,
      mode,
      updatedAt: "",
      approvedPlanGeneration: null,
      approvedPlanRevision: null,
      approvedApprovalKey: null,
    });
    if (!stored || typeof stored !== "object" || Array.isArray(stored))
      return fallback(
        this.repository.hasSetting(modeSettingKey(sessionId)) ? "plan" : "autonomous",
      );
    const raw = stored as Record<string, unknown>;
    if (
      raw.schemaVersion !== PLAN_APPROVAL_SCHEMA_VERSION ||
      (raw.mode !== "autonomous" && raw.mode !== "plan")
    )
      return fallback("plan");
    const approvedGeneration = raw.approvedPlanGeneration;
    const approvedRevision = raw.approvedPlanRevision;
    const approvedKey = raw.approvedApprovalKey;
    const completeActivation =
      Number.isSafeInteger(approvedGeneration) &&
      Number(approvedGeneration) > 0 &&
      Number.isSafeInteger(approvedRevision) &&
      Number(approvedRevision) > 0 &&
      typeof approvedKey === "string" &&
      approvedKey.length > 0 &&
      !approvedKey.includes("\u0000") &&
      approvedKey ===
        planApprovalKey(sessionId, Number(approvedGeneration), Number(approvedRevision));
    const emptyActivation =
      approvedGeneration === null && approvedRevision === null && approvedKey === null;
    // A persisted mode is a small state machine. Partial activation tuples are
    // not recoverable: treat them as Plan mode instead of guessing which
    // revision was authorized.
    if (
      (raw.mode === "plan" && !emptyActivation) ||
      (raw.mode === "autonomous" && !completeActivation)
    )
      return fallback("plan");
    return {
      schemaVersion: PLAN_APPROVAL_SCHEMA_VERSION,
      mode: raw.mode as PlanMode,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
      approvedPlanGeneration: completeActivation ? Number(approvedGeneration) : null,
      approvedPlanRevision: completeActivation ? Number(approvedRevision) : null,
      approvedApprovalKey: completeActivation ? approvedKey : null,
    };
  }

  setMode(input: SetPlanModeInput): PlanModeState {
    const sessionId = boundedId(input?.sessionId, "会话标识");
    const getSession = this.repository.getSession;
    if (typeof getSession === "function" && !getSession.call(this.repository, sessionId))
      fail("session_not_found", "会话不存在。");
    if (input.mode !== "autonomous" && input.mode !== "plan")
      return fail("invalid", "计划模式无效。");
    if (input.mode === "autonomous") {
      const plan = this.currentPlan(sessionId);
      const currentMode = this.mode(sessionId);
      const approval = this.get(sessionId);
      // An empty, unapproved Plan mode has no executable effect to protect.
      // Let the user leave it for the built-in Goal mode without weakening
      // the approval gate for any non-empty or approved plan.
      if (!plan.steps.length) {
        if (currentMode.mode === "plan" && Number.isFinite(Date.parse(currentMode.updatedAt))) {
          if (this.hasStoredApproval(sessionId)) {
            if (!approval) return fail("approval_mismatch", "计划审批记录无法读取。");
            return fail("plan_empty", "已有计划审批记录，不能直接退出计划模式。");
          }
          // A missing mode record is the normal autonomous state. An empty
          // activation tuple in a stored autonomous record must stay invalid.
          this.repository.removeSetting(modeSettingKey(sessionId));
          return this.mode(sessionId);
        }
        return fail("plan_empty", "进入计划模式前需要先创建计划。");
      }
      if (!plan.reviewRequired && currentMode.mode !== "plan")
        return fail("invalid", "当前计划不是待审批的计划模式计划。");
      if (
        approval?.status !== "approved" ||
        approval.sessionId !== sessionId ||
        approval.generation !== plan.generation ||
        approval.revision !== plan.revision ||
        approval.approvalKey !== planApprovalKey(sessionId, plan.generation, plan.revision) ||
        approval.definitionSha256 !==
          planDefinitionSha256(
            sessionId,
            plan.generation,
            plan.revision,
            plan.steps,
            plan.breakpoints,
          )
      )
        return fail("approval_missing", "计划尚未获批准，不能退出计划模式。");
      const at = new Date(this.clock()).toISOString();
      const next: PlanModeState = {
        schemaVersion: PLAN_APPROVAL_SCHEMA_VERSION,
        mode: "autonomous",
        updatedAt: at,
        approvedPlanGeneration: plan.generation,
        approvedPlanRevision: plan.revision,
        approvedApprovalKey: approval.approvalKey,
      };
      this.repository.setSetting(modeSettingKey(sessionId), next);
      return next;
    }
    const enterPlanMode = () => {
      const approval = this.get(sessionId);
      if (approval?.status === "approved")
        this.repository.setSetting(settingKey(sessionId), {
          ...approval,
          status: "superseded",
          reason: approval.reason ?? "重新进入计划模式，请重新审批。",
        });
      const next: PlanModeState = {
        schemaVersion: PLAN_APPROVAL_SCHEMA_VERSION,
        mode: "plan",
        updatedAt: new Date(this.clock()).toISOString(),
        approvedPlanGeneration: null,
        approvedPlanRevision: null,
        approvedApprovalKey: null,
      };
      this.repository.setSetting(modeSettingKey(sessionId), next);
      return next;
    };
    return this.transaction ? this.transaction(enterPlanMode) : enterPlanMode();
  }

  gate(sessionId: string): PlanApprovalGate {
    const plan = this.currentPlan(sessionId);
    return this.gateForPlan(sessionId, plan);
  }

  view(sessionId: string): PlanApprovalView {
    const plan = this.currentPlan(sessionId);
    return {
      planGeneration: plan.generation,
      planRevision: plan.revision,
      mode: this.mode(sessionId),
      gate: this.gateForPlan(sessionId, plan),
      approval: this.get(sessionId),
    };
  }

  private gateForPlan(sessionId: string, plan: SessionPlan): PlanApprovalGate {
    const definitionSha256 = planDefinitionSha256(
      sessionId,
      plan.generation,
      plan.revision,
      plan.steps,
      plan.breakpoints,
    );
    const approval = this.get(sessionId);
    const mode = this.mode(sessionId);
    if (!approval && this.hasStoredApproval(sessionId))
      return this.invalidGate("mismatch", "计划审批记录无法读取。", null, definitionSha256);
    if (!approval && this.mode(sessionId).approvedApprovalKey)
      return this.invalidGate(
        "missing",
        "计划审批记录缺失，不能继续执行。",
        null,
        definitionSha256,
      );
    if (approval?.status === "revoked")
      return this.invalidGate("revoked", "计划审批已撤销。", approval, definitionSha256);
    if (approval?.status === "superseded")
      return this.invalidGate("superseded", "计划审批已失效。", approval, definitionSha256);
    if (approval) {
      if (mode.mode === "plan")
        return this.invalidGate(
          "mismatch",
          "计划模式尚未激活已批准的执行绑定。",
          approval,
          definitionSha256,
        );
      if (
        approval.sessionId !== sessionId ||
        approval.generation !== plan.generation ||
        approval.revision !== plan.revision ||
        approval.approvalKey !== planApprovalKey(sessionId, plan.generation, plan.revision) ||
        approval.definitionSha256 !== definitionSha256 ||
        (mode.approvedApprovalKey !== null &&
          (mode.approvedApprovalKey !== approval.approvalKey ||
            mode.approvedPlanGeneration !== approval.generation ||
            mode.approvedPlanRevision !== approval.revision))
      )
        return this.invalidGate(
          "mismatch",
          "计划已变更，旧审批不能用于当前计划。",
          approval,
          definitionSha256,
        );
      return {
        allowed: true,
        status: "approved",
        approval,
        currentApprovalKey: approval.approvalKey,
        definitionSha256,
        reason: null,
      };
    }
    if (!plan.reviewRequired) {
      if (mode.mode === "plan")
        return this.invalidGate("missing", "计划模式仍需用户审批。", null, definitionSha256);
      return {
        allowed: true,
        status: "missing",
        approval: null,
        currentApprovalKey: planApprovalKey(sessionId, plan.generation, plan.revision),
        definitionSha256,
        reason: null,
      };
    }
    return this.invalidGate("missing", "计划需要用户审批后执行。", null, definitionSha256);
  }

  assertExecutable(sessionId: string): PlanApproval {
    const gate = this.gate(sessionId);
    if (!gate.allowed)
      return fail(
        gate.status === "missing"
          ? "approval_missing"
          : gate.status === "revoked"
            ? "approval_revoked"
            : gate.status === "superseded"
              ? "approval_superseded"
              : "approval_mismatch",
        gate.reason ?? "计划未获批准，不能执行。",
      );
    if (gate.approval?.status !== "approved")
      return fail("approval_not_required", "当前计划不需要持久审批。");
    return gate.approval;
  }

  /**
   * Use when the host is just about to create an external effect. Step progress
   * is intentionally allowed, while content, dependencies, breakpoints or plan
   * identity changes still invalidate the approval.
   */
  assertEffectAllowed(sessionId: string): void {
    const gate = this.gate(sessionId);
    if (gate.allowed) return;
    fail(
      gate.status === "revoked"
        ? "approval_revoked"
        : gate.status === "superseded"
          ? "approval_superseded"
          : gate.status === "mismatch"
            ? "approval_mismatch"
            : "approval_missing",
      gate.reason ?? "计划未获批准，不能执行外部操作。",
    );
  }

  approve(input: ApprovePlanInput): PlanApproval {
    const sessionId = boundedId(input?.sessionId, "会话标识");
    const plan = this.currentPlan(sessionId);
    if (!plan.steps.length) return fail("plan_empty", "没有可审批的计划。");
    if (!plan.reviewRequired && this.mode(sessionId).mode !== "plan")
      return fail("approval_not_required", "当前计划不需要用户审批。");
    const generation = positiveInteger(input.expectedGeneration, "计划 generation");
    const revision = safeInteger(input.expectedRevision, "计划 revision");
    if (generation !== plan.generation || revision !== plan.revision)
      return fail("plan_changed", "计划已更新，请重新检查最新计划后再批准。");
    const expectedDefinition = sha256(input.expectedDefinitionSha256, "计划定义摘要");
    const currentDefinition = planDefinitionSha256(
      sessionId,
      plan.generation,
      plan.revision,
      plan.steps,
      plan.breakpoints,
    );
    if (expectedDefinition !== currentDefinition)
      return fail("approval_mismatch", "计划定义与审批视图不一致，请重新加载。");
    const at = new Date(this.clock()).toISOString();
    const approval: PlanApproval = {
      schemaVersion: PLAN_APPROVAL_SCHEMA_VERSION,
      sessionId,
      generation: plan.generation,
      revision: plan.revision,
      definitionSha256: currentDefinition,
      approvalKey: planApprovalKey(sessionId, plan.generation, plan.revision),
      status: "approved",
      approvedAt: at,
      approvedBy: "user",
      revokedAt: null,
      revokedBy: null,
      reason: reason(input.reason),
    };
    this.repository.setSetting(settingKey(sessionId), approval);
    return approval;
  }

  /**
   * Starts the first reviewed step under the exact approval scope. The plan is
   * unlocked at this point because approval and reviewRequired describe the
   * same revision; later content changes still invalidate the approval.
   */
  beginApprovedStep(input: BeginApprovedPlanStepInput): BeginApprovedPlanStepResult {
    const sessionId = boundedId(input?.sessionId, "会话标识");
    const execute = () => {
      const plan = this.currentPlan(sessionId);
      if (!plan.reviewRequired) {
        const gate = this.gate(sessionId);
        if (!gate.allowed)
          return fail(
            gate.status === "revoked"
              ? "approval_revoked"
              : gate.status === "superseded"
                ? "approval_superseded"
                : gate.status === "missing"
                  ? "approval_missing"
                  : "approval_mismatch",
            gate.reason ?? "计划未获批准，不能开始步骤。",
          );
        const result = this.mutableClaims().begin({ ...input, sessionId });
        this.reconcile(sessionId, plan);
        return result;
      }
      if (input.revision !== plan.revision)
        throw new PlanClaimError("plan_changed", `Plan changed (revision ${plan.revision}).`);
      if (plan.paused) throw new PlanClaimError("plan_paused", "The plan is paused.");
      const step = plan.steps.find((item) => item.id === input.stepId);
      if (!step) throw new PlanClaimError("step_not_found", "Plan step not found.");
      if (step.status === "completed" || step.status === "cancelled")
        throw new PlanClaimError("step_terminal", "The selected plan step is already terminal.");
      const byId = new Map(plan.steps.map((item) => [item.id, item]));
      if (step.dependsOn?.some((id) => byId.get(id)?.status !== "completed"))
        throw new PlanClaimError("dependency_incomplete", "Complete all dependency steps first.");
      if (step.status === "pending" && plan.breakpoints.includes(step.id))
        throw new PlanClaimError("breakpoint", `Breakpoint reached at plan step ${step.id}.`);
      const existing = plan.activeClaims?.find((claim) => claim.stepId === step.id);
      if (
        existing &&
        (existing.ownerRunId !== input.runId ||
          existing.ownerSessionId !== input.ownerSessionId ||
          existing.status !== "active")
      )
        throw new PlanClaimError("claim_conflict", `Plan step ${step.id} is already claimed.`);
      const workbench = this.workbench;
      if (!workbench) return fail("invalid", "计划审批服务未接入计划写入能力，不能开始步骤。");
      const gate = this.gate(sessionId);
      if (!gate.allowed)
        return fail(
          gate.status === "revoked"
            ? "approval_revoked"
            : gate.status === "superseded"
              ? "approval_superseded"
              : gate.status === "missing"
                ? "approval_missing"
                : "approval_mismatch",
          gate.reason ?? "计划未获批准，不能开始步骤。",
        );
      const updated = workbench.update(
        {
          sessionId,
          revision: plan.revision,
          paused: false,
        },
        false,
        false,
        false,
      );
      const approval = this.get(sessionId);
      if (approval?.status !== "approved")
        return fail("approval_missing", "计划审批记录在执行开始时失效。");
      const rebound: PlanApproval = {
        ...approval,
        generation: updated.generation,
        revision: updated.revision,
        definitionSha256: planDefinitionSha256(
          sessionId,
          updated.generation,
          updated.revision,
          updated.steps,
          updated.breakpoints,
        ),
        approvalKey: planApprovalKey(sessionId, updated.generation, updated.revision),
      };
      this.rebindActivation(sessionId, approval, rebound);
      const result = this.mutableClaims().begin({
        ...input,
        sessionId,
        ownerSessionId: input.ownerSessionId,
        revision: updated.revision,
      });
      this.reconcile(sessionId, updated);
      return result;
    };
    if (!this.transaction) return fail("invalid", "计划审批服务缺少原子事务，不能开始步骤。");
    return this.transaction(execute);
  }

  revoke(input: RevokePlanApprovalInput): PlanApproval {
    const sessionId = boundedId(input?.sessionId, "会话标识");
    const current = this.get(sessionId);
    if (!current) return fail("approval_missing", "计划尚无审批记录。");
    const expected = input.expectedApprovalKey;
    if (
      typeof expected !== "string" ||
      !expected ||
      expected.length > MAX_PLAN_APPROVAL_ID_CHARS + 100 ||
      expected.includes("\u0000")
    )
      return fail("invalid", "审批标识无效。");
    if (expected !== current.approvalKey)
      return fail("approval_mismatch", "审批记录已变化，请刷新后重试。");
    if (current.status === "revoked") return current;
    const at = new Date(this.clock()).toISOString();
    const revoked: PlanApproval = {
      ...current,
      status: "revoked",
      revokedAt: at,
      revokedBy: "user",
      reason: reason(input.reason) ?? current.reason,
    };
    this.repository.setSetting(settingKey(sessionId), revoked);
    return revoked;
  }

  /**
   * Call immediately after a plan update. It persists invalidation only when a
   * previously approved definition no longer matches the new review scope.
   */
  reconcile(sessionId: string, previousProgress?: SessionPlan): PlanApproval | null {
    const plan = this.currentPlan(sessionId);
    const approval = this.get(sessionId);
    if (approval?.status !== "approved") return approval;
    const definition = planDefinitionSha256(
      sessionId,
      plan.generation,
      plan.revision,
      plan.steps,
      plan.breakpoints,
    );
    const exactScope =
      approval.sessionId === sessionId &&
      approval.generation === plan.generation &&
      approval.revision === plan.revision &&
      approval.approvalKey === planApprovalKey(sessionId, plan.generation, plan.revision) &&
      approval.definitionSha256 === definition;
    if (exactScope) return approval;
    if (
      previousProgress &&
      approval.sessionId === sessionId &&
      approval.generation === previousProgress.generation &&
      approval.revision === previousProgress.revision &&
      approval.approvalKey ===
        planApprovalKey(sessionId, previousProgress.generation, previousProgress.revision) &&
      approval.definitionSha256 ===
        planDefinitionSha256(
          sessionId,
          previousProgress.generation,
          previousProgress.revision,
          previousProgress.steps,
          previousProgress.breakpoints,
        ) &&
      plan.generation === previousProgress.generation &&
      planDefinitionSha256(sessionId, plan.generation, 0, plan.steps, plan.breakpoints) ===
        planDefinitionSha256(
          sessionId,
          previousProgress.generation,
          0,
          previousProgress.steps,
          previousProgress.breakpoints,
        )
    ) {
      const rebound: PlanApproval = {
        ...approval,
        revision: plan.revision,
        approvalKey: planApprovalKey(sessionId, plan.generation, plan.revision),
        definitionSha256: definition,
      };
      this.rebindActivation(sessionId, approval, rebound);
      return rebound;
    }
    const superseded: PlanApproval = {
      ...approval,
      status: "superseded",
      reason: approval.reason ?? "计划定义已变更，请重新审批。",
    };
    this.repository.setSetting(settingKey(sessionId), superseded);
    return superseded;
  }

  private currentPlan(sessionId: string) {
    const getSession = this.repository.getSession;
    if (typeof getSession === "function" && !getSession.call(this.repository, sessionId))
      fail("session_not_found", "会话不存在。");
    return this.claims.plan(sessionId);
  }

  private rebindActivation(sessionId: string, previous: PlanApproval, next: PlanApproval): void {
    const mode = this.mode(sessionId);
    if (mode.approvedApprovalKey !== null) {
      if (
        mode.mode !== "autonomous" ||
        mode.approvedApprovalKey !== previous.approvalKey ||
        mode.approvedPlanGeneration !== previous.generation ||
        mode.approvedPlanRevision !== previous.revision
      )
        fail("approval_mismatch", "计划执行绑定与审批记录不一致。");
      this.repository.setSetting(modeSettingKey(sessionId), {
        ...mode,
        approvedPlanGeneration: next.generation,
        approvedPlanRevision: next.revision,
        approvedApprovalKey: next.approvalKey,
      });
    }
    this.repository.setSetting(settingKey(sessionId), next);
  }

  private mutableClaims(): { begin: (input: BeginPlanStepInput) => BeginApprovedPlanStepResult } {
    const claims = this.claims;
    if (typeof claims.begin !== "function")
      return fail("invalid", "计划审批服务缺少计划领取能力。");
    return { begin: claims.begin.bind(claims) };
  }

  private invalidGate(
    status: PlanApprovalGate["status"],
    message: string,
    approval: PlanApproval | null = null,
    definitionSha256: string | null = null,
  ): PlanApprovalGate {
    return {
      allowed: false,
      status,
      approval,
      currentApprovalKey: null,
      definitionSha256,
      reason: message,
    };
  }
}
