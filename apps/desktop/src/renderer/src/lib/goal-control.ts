import type {
  CompletionDeliveryStatus,
  CompletionReasonCode,
} from "../../../shared/completion-decision";
import {
  type AcceptanceCriterionInput,
  canonicalGoalJson,
  type GoalAcceptanceVerifierKind,
  type GoalAggregate,
  type GoalCreateInput,
  type GoalEditInput,
  type GoalJsonObject,
  type GoalProposalConfirmationInput,
  MAX_GOAL_CRITERIA,
  MAX_GOAL_CRITERION_SPEC_CHARS,
  MAX_GOAL_CRITERION_STATEMENT_CHARS,
  normalizeGoalVerifierSpec,
} from "../../../shared/goal";
import type { PlanApprovalView } from "../../../shared/plan-approval";

export interface GoalCriterionDraft {
  key: string;
  id?: string;
  statement: string;
  verifierKind: GoalAcceptanceVerifierKind;
  specJson: string;
  mandatory: boolean;
}

export type GoalCriterionPatch = Partial<Omit<GoalCriterionDraft, "key">>;

export interface GoalDraft {
  objective: string;
  constraints: string;
  criteria: GoalCriterionDraft[];
}

export type GoalTemplateKind = "goal" | "plan";

const VERIFIER_DEFAULTS: Record<GoalAcceptanceVerifierKind, GoalJsonObject> = {
  command_exit: { command: "pnpm test" },
  test_result: { command: "pnpm test" },
  artifact_exists: { path: "dist/output" },
  artifact_hash: { path: "dist/output", sha256: "" },
  artifact_content: { path: "dist/output", expected: "" },
  office_receipt: { deliveryId: "" },
  visual_render: { deliveryId: "", page: 1 },
  manual_confirmation: {},
  response_only: {},
};

export function defaultGoalSpec(kind: GoalAcceptanceVerifierKind): string {
  return JSON.stringify(VERIFIER_DEFAULTS[kind], null, 2);
}

export function goalSpecValue(criterion: GoalCriterionDraft, key: string): string {
  try {
    const value = specObject(criterion.specJson)[key];
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
  } catch {
    return "";
  }
}

export function updateGoalSpecValue(
  criterion: GoalCriterionDraft,
  key: string,
  value: string,
  type: "string" | "number" = "string",
): string {
  let specification: GoalJsonObject = {};
  try {
    specification = specObject(criterion.specJson);
  } catch {
    // A malformed advanced JSON should not prevent ordinary fields from being repaired.
  }
  const normalized = value.trim();
  if (!normalized) delete specification[key];
  else if (type === "number") {
    const parsed = Number(normalized);
    if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error("页面序号必须是正整数。");
    specification[key] = parsed;
  } else {
    specification[key] = value;
  }
  return JSON.stringify(specification, null, 2);
}

export interface GoalVerifierGuidance {
  description: string;
  example: string;
  emptyParameters?: boolean;
}

export const GOAL_ACCEPTANCE_EXAMPLES = {
  goals: ["npm test", "pnpm run test:unit", "pytest tests/", "go test ./..."],
  builds: ["npm run build"],
  custom: ["npm run <已存在的脚本名>"],
} as const;

export const GOAL_VERIFIER_GUIDANCE: Record<GoalAcceptanceVerifierKind, GoalVerifierGuidance> = {
  command_exit: {
    description:
      "执行命令后，退出码 0 是通过的必要条件；还需有效执行记录、验收覆盖与工作区稳定性。",
    example: "pnpm test",
  },
  test_result: {
    description:
      "执行测试命令后，退出码 0 是通过的必要条件；还需有效执行记录、验收覆盖与工作区稳定性。",
    example: "pnpm run test:unit",
  },
  artifact_exists: {
    description:
      "检查目标工作区内的普通文件是否存在。填写相对工作区的路径，不要使用绝对路径或 ..。",
    example: "dist/output.zip",
  },
  artifact_hash: {
    description:
      "检查工作区内文件的 SHA-256 是否与填写值完全一致。可用 PowerShell 的 Get-FileHash -Algorithm SHA256 计算，并填写 64 位小写摘要。",
    example: "dist/output.zip + 64 位小写十六进制摘要",
  },
  artifact_content: {
    description: "将工作区内文件按 UTF-8 读取，内容必须与预期文本完整、精确一致。",
    example: "dist/result.txt + 完整预期文本",
  },
  office_receipt: {
    description: "检查指定 Office 交付记录及其当前产物是否齐全，不执行命令。",
    example: "交付 ID",
  },
  visual_render: {
    description: "检查 Office 交付的指定页面视觉渲染；不适用于任意网页截图。",
    example: "交付 ID + 页面 1",
  },
  manual_confirmation: {
    description: "运行结束后在目标面板填写实际观察结果，并明确选择通过或未通过；不需要填写参数。",
    example: "无需参数",
    emptyParameters: true,
  },
  response_only: {
    description: "仅在最终回复本身就是完整交付时使用；不能与文件、命令或人工验收混用。",
    example: "无需参数",
    emptyParameters: true,
  },
};

let nextCriterionDraftKey = 0;

function criterionDraftKey(): string {
  nextCriterionDraftKey += 1;
  return `criterion-draft-${nextCriterionDraftKey}`;
}

export function emptyGoalCriterionDraft(
  verifierKind: GoalAcceptanceVerifierKind = "command_exit",
): GoalCriterionDraft {
  return {
    key: criterionDraftKey(),
    statement: "验收结果符合目标要求",
    verifierKind,
    specJson: defaultGoalSpec(verifierKind),
    mandatory: true,
  };
}

export function appendGoalCriterion(
  criteria: readonly GoalCriterionDraft[],
  verifierKind: GoalAcceptanceVerifierKind = "command_exit",
): GoalCriterionDraft[] {
  if (criteria.length >= MAX_GOAL_CRITERIA) return [...criteria];
  return [...criteria, emptyGoalCriterionDraft(verifierKind)];
}

export function updateGoalCriterion(
  criteria: readonly GoalCriterionDraft[],
  key: string,
  patch: GoalCriterionPatch,
): GoalCriterionDraft[] {
  return criteria.map((criterion) =>
    criterion.key === key ? { ...criterion, ...patch } : criterion,
  );
}

export function removeGoalCriterion(
  criteria: readonly GoalCriterionDraft[],
  key: string,
): GoalCriterionDraft[] {
  if (criteria.length <= 1) return [...criteria];
  return criteria.filter((criterion) => criterion.key !== key);
}

export function emptyGoalDraft(): GoalDraft {
  return {
    objective: "",
    constraints: "",
    criteria: [emptyGoalCriterionDraft()],
  };
}

export function goalTemplateDraft(kind: GoalTemplateKind): GoalDraft {
  if (kind === "plan") {
    return {
      objective: "制定一份经过用户审批的可执行计划",
      constraints: [
        "在用户批准计划前不得修改文件或执行产生副作用的命令。",
        "计划必须说明步骤、依赖、风险、验证方式和回滚边界。",
      ].join("\n"),
      criteria: [
        {
          ...emptyGoalCriterionDraft("manual_confirmation"),
          statement: "用户已审阅并明确批准可执行计划",
        },
      ],
    };
  }
  return {
    objective: "",
    constraints: "",
    criteria: [
      {
        ...emptyGoalCriterionDraft("manual_confirmation"),
        statement: "交付结果满足目标且用户能够复核",
      },
    ],
  };
}

export function isGoalPlanAwaitingApproval(planApproval: PlanApprovalView | null): boolean {
  return planApproval?.mode.mode === "plan" && !planApproval.gate.allowed;
}

export function goalDraftFromAggregate(aggregate: GoalAggregate): GoalDraft {
  if (aggregate.acceptanceCriteria.length === 0) throw new Error("Goal 缺少验收标准。");
  return {
    objective: aggregate.goal.objective,
    constraints: aggregate.goal.constraints.join("\n"),
    criteria: [...aggregate.acceptanceCriteria]
      .sort((left, right) => left.ordinal - right.ordinal || left.id.localeCompare(right.id))
      .map((criterion) => ({
        key: criterionDraftKey(),
        id: criterion.id,
        statement: criterion.statement,
        verifierKind: criterion.verifierKind,
        specJson: JSON.stringify(criterion.specJson, null, 2),
        mandatory: criterion.mandatory,
      })),
  };
}

function specObject(value: string): GoalJsonObject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    throw new Error("验收参数必须是有效 JSON。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("验收参数必须是 JSON 对象。");
  if (canonicalGoalJson(parsed as GoalJsonObject).length > MAX_GOAL_CRITERION_SPEC_CHARS)
    throw new Error("验收参数内容过长。");
  return parsed as GoalJsonObject;
}

function constraints(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/\r?\n/)
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ];
}

function criterionInputs(criteria: readonly GoalCriterionDraft[]): AcceptanceCriterionInput[] {
  if (criteria.length < 1 || criteria.length > MAX_GOAL_CRITERIA)
    throw new Error(`验收标准必须包含 1-${MAX_GOAL_CRITERIA} 条。`);
  const ids = new Set<string>();
  const inputs = criteria.map((criterion, index): AcceptanceCriterionInput => {
    const statement = criterion.statement.trim();
    if (!statement) throw new Error(`请填写第 ${index + 1} 条验收标准。`);
    if (statement.length > MAX_GOAL_CRITERION_STATEMENT_CHARS)
      throw new Error(`第 ${index + 1} 条验收标准过长。`);
    const id = criterion.id?.trim();
    if (id) {
      if (ids.has(id)) throw new Error("验收标准 ID 不能重复。");
      ids.add(id);
    }
    return {
      ...(id ? { id } : {}),
      statement,
      verifierKind: criterion.verifierKind,
      specJson: normalizeGoalVerifierSpec(
        criterion.verifierKind,
        specObject(criterion.specJson),
        `第 ${index + 1} 条验收标准`,
      ),
      mandatory: criterion.mandatory,
    };
  });
  if (!inputs.some((criterion) => criterion.mandatory))
    throw new Error("至少需要一条必须满足的验收标准。");
  const responseOnly = inputs.some((criterion) => criterion.verifierKind === "response_only");
  const deterministic = inputs.some((criterion) => criterion.verifierKind !== "response_only");
  if (responseOnly && deterministic) throw new Error("仅回答验证不能与其他验收方式混用。");
  return inputs;
}

export function buildGoalCreateInput(sessionId: string, draft: GoalDraft): GoalCreateInput {
  const objective = draft.objective.trim();
  if (!objective) throw new Error("请填写目标。");
  return {
    sessionId,
    objective,
    constraints: constraints(draft.constraints),
    acceptanceCriteria: criterionInputs(draft.criteria),
  };
}

export function buildGoalEditInput(draft: GoalDraft): GoalEditInput {
  const objective = draft.objective.trim();
  if (!objective) throw new Error("请填写目标。");
  return {
    objective,
    constraints: constraints(draft.constraints),
    acceptanceCriteria: criterionInputs(draft.criteria),
  };
}

export function goalStatusLabel(status: GoalAggregate["goal"]["status"], english: boolean): string {
  const labels: Record<GoalAggregate["goal"]["status"], [string, string]> = {
    draft: ["草稿", "Draft"],
    active: ["进行中", "Active"],
    paused: ["已暂停", "Paused"],
    delivered: ["已交付", "Delivered"],
    partial: ["部分完成", "Partial"],
    failed: ["失败", "Failed"],
    blocked: ["受阻", "Blocked"],
    unknown: ["待核对", "Unknown"],
  };
  return labels[status][english ? 1 : 0];
}

export function goalOriginLabel(
  createdBy: GoalAggregate["goal"]["createdBy"],
  english: boolean,
): string {
  return createdBy === "agent_proposal"
    ? english
      ? "Agent proposal"
      : "Agent 提议"
    : english
      ? "User Goal"
      : "用户目标";
}

export function isPendingAgentProposal(aggregate: GoalAggregate): boolean {
  return (
    aggregate.goal.createdBy === "agent_proposal" &&
    aggregate.goal.status === "draft" &&
    aggregate.goal.confirmedAt === null
  );
}

export function goalDisplayStatusLabel(aggregate: GoalAggregate, english: boolean): string {
  if (isPendingAgentProposal(aggregate)) return english ? "Awaiting confirmation" : "待确认";
  return goalStatusLabel(aggregate.goal.status, english);
}

export function buildGoalProposalConfirmationInput(
  aggregate: GoalAggregate,
  sessionId: string,
): GoalProposalConfirmationInput {
  if (aggregate.goal.sessionId !== sessionId) throw new Error("Goal 不属于当前会话。");
  if (!isPendingAgentProposal(aggregate))
    throw new Error("该 Agent 提议已经确认或状态不再可确认。");
  return {
    sessionId,
    goalId: aggregate.goal.id,
    expectedRevision: aggregate.goal.revision,
  };
}

export function completionDeliveryStatusLabel(
  status: CompletionDeliveryStatus,
  english: boolean,
): string {
  const labels: Record<CompletionDeliveryStatus, [string, string]> = {
    delivered: ["已验收", "Delivered"],
    partial: ["部分完成", "Partial"],
    failed: ["交付失败", "Failed"],
    blocked: ["证据不足", "Blocked"],
    unknown: ["待核对", "Unknown"],
  };
  return labels[status][english ? 1 : 0];
}

export function completionReasonLabel(reason: CompletionReasonCode, english: boolean): string {
  const labels: Record<CompletionReasonCode, [string, string]> = {
    VERIFIED: ["验收证据齐全", "Verification evidence is complete"],
    RUNTIME_FAILED: ["运行失败", "The run failed"],
    RUNTIME_INTERRUPTED: ["运行被中断", "The run was interrupted"],
    RUNTIME_BLOCKED_POLICY: ["策略阻止了运行", "Policy blocked the run"],
    SETTLEMENT_NOT_READY: ["运行结算尚未就绪", "Run settlement is not ready"],
    GOAL_BINDING_MISSING: ["缺少目标绑定", "The Goal binding is missing"],
    GOAL_BINDING_STALE: ["目标绑定已过期", "The Goal binding is stale"],
    GOAL_NOT_ACTIVE: ["目标当前不可运行", "The Goal is not active"],
    ACCEPTANCE_CONTRACT_INVALID: ["验收合同无效", "The acceptance contract is invalid"],
    ACCEPTANCE_INCOMPLETE: ["验收证据不完整", "Acceptance evidence is incomplete"],
    ACCEPTANCE_FAILED: ["验收未通过", "Acceptance verification failed"],
    TEAM_INCOMPLETE: ["团队执行证据不完整", "Team execution evidence is incomplete"],
    TEAM_FAILED: ["团队成员执行失败", "A team member failed"],
    UNRESOLVED_RISKS: ["仍存在未决风险", "Unresolved risks remain"],
  };
  return labels[reason][english ? 1 : 0];
}
