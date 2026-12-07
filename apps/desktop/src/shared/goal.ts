export const GOAL_CONTRACT_SCHEMA_VERSION = 1;
export const MAX_GOAL_SESSION_ID_CHARS = 160;
export const MAX_GOAL_OBJECTIVE_CHARS = 8_000;
export const MAX_GOAL_CONSTRAINTS = 32;
export const MAX_GOAL_CONSTRAINT_CHARS = 2_000;
export const MAX_GOAL_CRITERIA = 32;
export const MAX_GOAL_CRITERION_STATEMENT_CHARS = 2_000;
export const MAX_GOAL_CRITERION_SPEC_CHARS = 16_384;
export const MAX_GOAL_RUN_ID_CHARS = 160;
export const MAX_GOAL_STEPS = 100_000;
export const MAX_GOAL_TOOL_CALLS = 1_000_000;
export const MAX_GOAL_RETRIES = 100;
export const MAX_GOAL_DURATION_MS = 30 * 24 * 60 * 60 * 1_000;
export const MAX_GOAL_PARALLEL_AGENTS = 8;
export const MAX_GOAL_TOKENS = 100_000_000_000;
export const MAX_GOAL_VERIFICATION_COMMAND_CHARS = 2_000;
export const MAX_GOAL_ARTIFACT_PATH_CHARS = 4_096;
export const MAX_GOAL_DELIVERY_ID_CHARS = 240;

export type GoalStatus =
  | "draft"
  | "active"
  | "paused"
  | "delivered"
  | "partial"
  | "failed"
  | "blocked"
  | "unknown";

export type GoalCreatedBy = "user" | "agent_proposal";

export type GoalAcceptanceVerifierKind =
  | "command_exit"
  | "test_result"
  | "artifact_exists"
  | "artifact_hash"
  | "artifact_content"
  | "office_receipt"
  | "visual_render"
  | "manual_confirmation"
  | "response_only";

export const GOAL_ACCEPTANCE_VERIFIER_KINDS: readonly GoalAcceptanceVerifierKind[] = [
  "command_exit",
  "test_result",
  "artifact_exists",
  "artifact_hash",
  "artifact_content",
  "office_receipt",
  "visual_render",
  "manual_confirmation",
  "response_only",
];

export type GoalRunRelation = "primary" | "resume" | "verification" | "subagent";

export type GoalJsonPrimitive = null | boolean | number | string;
export type GoalJsonValue = GoalJsonPrimitive | GoalJsonValue[] | { [key: string]: GoalJsonValue };
export type GoalJsonObject = { [key: string]: GoalJsonValue };

export interface AcceptanceCriterionInput {
  id?: string;
  statement: string;
  verifierKind: GoalAcceptanceVerifierKind;
  specJson: GoalJsonObject;
  mandatory: boolean;
}

export interface AcceptanceCriterion {
  id: string;
  goalId: string;
  statement: string;
  verifierKind: GoalAcceptanceVerifierKind;
  specJson: GoalJsonObject;
  mandatory: boolean;
  ordinal: number;
  revision: number;
}

export interface GoalBudgetInput {
  maxSteps?: number | null;
  maxToolCalls?: number | null;
  maxRetries?: number | null;
  maxDurationMs?: number | null;
  maxParallelAgents?: number | null;
  maxTokens?: number | null;
}

export interface GoalBudget {
  maxSteps: number | null;
  maxToolCalls: number | null;
  maxRetries: number | null;
  maxDurationMs: number | null;
  maxParallelAgents: number | null;
  maxTokens: number | null;
}

export interface GoalRecord {
  id: string;
  sessionId: string;
  objective: string;
  constraints: string[];
  status: GoalStatus;
  revision: number;
  createdBy: GoalCreatedBy;
  confirmedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GoalAggregate {
  goal: GoalRecord;
  acceptanceCriteria: AcceptanceCriterion[];
  budget: GoalBudget;
}

export interface GoalCreateInput {
  sessionId: string;
  objective: string;
  constraints: string[];
  acceptanceCriteria: AcceptanceCriterionInput[];
  budget?: GoalBudgetInput;
}

export interface GoalEditInput {
  objective: string;
  constraints: string[];
  acceptanceCriteria: AcceptanceCriterionInput[];
  budget?: GoalBudgetInput;
}

export interface GoalRunLink {
  goalId: string;
  runtimeRunId: string;
  relation: GoalRunRelation;
  goalRevision: number;
  acceptanceContractSha256: string;
  budgetSnapshot: GoalBudget;
  linkedAt: string;
}

export interface GoalRunLinkInput {
  goalId: string;
  runtimeRunId: string;
  relation: GoalRunRelation;
}

export interface GoalUpdateIpcInput {
  sessionId: string;
  goalId: string;
  expectedRevision: number;
  input: GoalEditInput;
}

export interface GoalTargetUpdateIpcInput {
  sessionId: string;
  goalId: string;
  expectedRevision: number;
  expectedUpdatedAt: string;
  objective: string;
  constraints: string[];
}

export interface GoalStatusIpcInput {
  sessionId: string;
  goalId: string;
  expectedRevision: number;
  action: "pause" | "resume";
}

export interface GoalProposalConfirmationInput {
  sessionId: string;
  goalId: string;
  expectedRevision: number;
}

/** Validate the exact parameters consumed by the corresponding evidence producer. */
export function normalizeGoalVerifierSpec(
  kind: unknown,
  value: unknown,
  label = "验收参数",
): GoalJsonObject {
  if (
    typeof kind !== "string" ||
    !GOAL_ACCEPTANCE_VERIFIER_KINDS.includes(kind as GoalAcceptanceVerifierKind)
  )
    throw new Error(`${label} 使用了未知验收方式。`);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} specJson 必须是 JSON 对象。`);
  const spec = value as Record<string, unknown>;
  const keys = (expected: readonly string[]) => {
    const actual = Object.keys(spec);
    if (actual.length !== expected.length || actual.some((key) => !expected.includes(key)))
      throw new Error(`${label} 的字段必须严格为 ${expected.join("、") || "空"}。`);
  };
  const text = (field: string, fieldLabel: string, maximum: number, preserve = false): string => {
    const raw = spec[field];
    if (typeof raw !== "string" || raw.includes("\0"))
      throw new Error(`${label} ${fieldLabel} 必须是有效文本。`);
    const normalized = preserve ? raw : raw.trim();
    if (!normalized || normalized.length > maximum)
      throw new Error(`${label} ${fieldLabel} 必须非空且不超过 ${maximum} 个字符。`);
    return normalized;
  };
  const artifactPath = (): string => {
    const path = text("path", "路径", MAX_GOAL_ARTIFACT_PATH_CHARS);
    const parts = path.split(/[\\/]/);
    if (
      path.startsWith("/") ||
      path.startsWith("\\") ||
      /^[a-zA-Z]:/.test(path) ||
      parts.some(
        (part) =>
          part === ".." ||
          part.toLowerCase() === ".git" ||
          part.includes(":") ||
          Array.from(part).some((character) => character.charCodeAt(0) < 32) ||
          (part !== "." && /[. ]$/.test(part)) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      ) ||
      parts.every((part) => !part || part === ".")
    )
      throw new Error(
        `${label} 路径 必须是工作区内的相对路径，不能使用绝对路径、.. 或 Git 元数据。`,
      );
    return path;
  };
  let result: GoalJsonObject;
  switch (kind as GoalAcceptanceVerifierKind) {
    case "command_exit":
    case "test_result":
      keys(["command"]);
      result = { command: text("command", "命令", MAX_GOAL_VERIFICATION_COMMAND_CHARS) };
      break;
    case "artifact_exists":
      keys(["path"]);
      result = { path: artifactPath() };
      break;
    case "artifact_hash": {
      keys(["path", "sha256"]);
      const sha256 = text("sha256", "SHA-256", 64);
      if (!/^[a-f0-9]{64}$/.test(sha256))
        throw new Error(`${label} SHA-256 必须是 64 位小写十六进制。`);
      result = { path: artifactPath(), sha256 };
      break;
    }
    case "artifact_content":
      keys(["path", "expected"]);
      result = { path: artifactPath(), expected: text("expected", "预期内容", 16_384, true) };
      break;
    case "office_receipt":
      keys(["deliveryId"]);
      result = { deliveryId: text("deliveryId", "交付 ID", MAX_GOAL_DELIVERY_ID_CHARS) };
      break;
    case "visual_render":
      keys(["deliveryId", "page"]);
      if (!Number.isSafeInteger(spec.page) || Number(spec.page) < 1 || Number(spec.page) > 10_000)
        throw new Error(`${label} 页码必须是正整数，且不超过 10000。`);
      result = {
        deliveryId: text("deliveryId", "交付 ID", MAX_GOAL_DELIVERY_ID_CHARS),
        page: Number(spec.page),
      };
      break;
    case "manual_confirmation":
    case "response_only":
      keys([]);
      result = {};
      break;
  }
  if (canonicalGoalJson(result).length > MAX_GOAL_CRITERION_SPEC_CHARS)
    throw new Error(`${label} 验收参数过长。`);
  return result;
}

function compareKeys(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonicalJsonValue(value: GoalJsonValue, ancestors: Set<object>): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Goal JSON numbers must be finite.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    if (ancestors.has(value)) throw new Error("Goal JSON cannot contain cycles.");
    ancestors.add(value);
    const result = `[${value.map((item) => canonicalJsonValue(item, ancestors)).join(",")}]`;
    ancestors.delete(value);
    return result;
  }
  if (typeof value !== "object") throw new Error("Goal JSON contains an unsupported value.");
  if (ancestors.has(value)) throw new Error("Goal JSON cannot contain cycles.");
  ancestors.add(value);
  const entries = Object.keys(value)
    .sort(compareKeys)
    .map((key) => {
      const nested = value[key];
      if (nested === undefined) throw new Error("Goal JSON values cannot be undefined.");
      return `${JSON.stringify(key)}:${canonicalJsonValue(nested, ancestors)}`;
    });
  ancestors.delete(value);
  return `{${entries.join(",")}}`;
}

export function canonicalGoalJson(value: GoalJsonValue): string {
  return canonicalJsonValue(value, new Set());
}

/**
 * This material is hashed in the main process. It intentionally includes stable
 * goal and criterion revisions so an old run binding cannot inherit edited
 * acceptance rules.
 */
export function canonicalAcceptanceContract(
  goalId: string,
  goalRevision: number,
  acceptanceCriteria: readonly AcceptanceCriterion[],
): string {
  return canonicalGoalJson({
    schemaVersion: GOAL_CONTRACT_SCHEMA_VERSION,
    goalId,
    goalRevision,
    acceptanceCriteria: [...acceptanceCriteria]
      .sort((left, right) => left.ordinal - right.ordinal || compareKeys(left.id, right.id))
      .map((criterion) => ({
        id: criterion.id,
        statement: criterion.statement,
        verifierKind: criterion.verifierKind,
        specJson: criterion.specJson,
        mandatory: criterion.mandatory,
        ordinal: criterion.ordinal,
        revision: criterion.revision,
      })),
  });
}
