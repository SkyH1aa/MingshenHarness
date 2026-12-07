import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  type AcceptanceCriterion,
  type AcceptanceCriterionInput,
  canonicalAcceptanceContract,
  canonicalGoalJson,
  type GoalAggregate,
  type GoalBudget,
  type GoalBudgetInput,
  type GoalCreateInput,
  type GoalEditInput,
  type GoalJsonObject,
  type GoalRecord,
  type GoalRunLink,
  type GoalRunLinkInput,
  type GoalStatus,
  MAX_GOAL_CONSTRAINT_CHARS,
  MAX_GOAL_CONSTRAINTS,
  MAX_GOAL_CRITERIA,
  MAX_GOAL_CRITERION_STATEMENT_CHARS,
  MAX_GOAL_DURATION_MS,
  MAX_GOAL_OBJECTIVE_CHARS,
  MAX_GOAL_PARALLEL_AGENTS,
  MAX_GOAL_RETRIES,
  MAX_GOAL_RUN_ID_CHARS,
  MAX_GOAL_SESSION_ID_CHARS,
  MAX_GOAL_STEPS,
  MAX_GOAL_TOKENS,
  MAX_GOAL_TOOL_CALLS,
  normalizeGoalVerifierSpec,
} from "../../shared/goal";

export type GoalErrorCode =
  | "GOAL_INVALID"
  | "GOAL_NOT_FOUND"
  | "GOAL_REVISION_CONFLICT"
  | "GOAL_ALREADY_EXISTS"
  | "GOAL_CONFIRMATION_REQUIRED"
  | "GOAL_STATUS_INVALID"
  | "GOAL_RUN_CONFLICT";

export class GoalError extends Error {
  constructor(
    readonly code: GoalErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "GoalError";
  }
}

export interface GoalDatabaseIdentity {
  ownsDatabase(database: DatabaseSync): boolean;
}

/**
 * The expectedRevision is the compare-and-set fence. A database implementation
 * should perform the read and write in one immediate transaction and return
 * false when the current revision no longer matches.
 */
export interface GoalStore {
  sharesDatabaseWith?(identity: GoalDatabaseIdentity): boolean;
  get(goalId: string): GoalAggregate | null;
  listBySession(sessionId: string): GoalAggregate[];
  save(
    aggregate: GoalAggregate,
    expectedRevision: number | null,
    expectedUpdatedAt?: string,
  ): boolean;
  getRunLink(runtimeRunId: string): GoalRunLink | null;
  getAcceptanceContract(goalId: string, revision: number): string | null;
  addRunLink(link: GoalRunLink): boolean;
  listRunLinks(goalId: string): GoalRunLink[];
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class MemoryGoalStore implements GoalStore {
  private readonly goals = new Map<string, GoalAggregate>();
  private readonly runLinks = new Map<string, GoalRunLink>();
  private readonly contracts = new Map<string, string>();

  get(goalId: string): GoalAggregate | null {
    const value = this.goals.get(goalId);
    return value ? clone(value) : null;
  }

  listBySession(sessionId: string): GoalAggregate[] {
    return [...this.goals.values()]
      .filter((entry) => entry.goal.sessionId === sessionId)
      .sort(
        (left, right) =>
          Date.parse(right.goal.updatedAt) - Date.parse(left.goal.updatedAt) ||
          right.goal.id.localeCompare(left.goal.id),
      )
      .map(clone);
  }

  save(
    aggregate: GoalAggregate,
    expectedRevision: number | null,
    expectedUpdatedAt?: string,
  ): boolean {
    const current = this.goals.get(aggregate.goal.id);
    if (expectedRevision === null) {
      if (current) return false;
    } else if (
      !current ||
      current.goal.revision !== expectedRevision ||
      (expectedUpdatedAt !== undefined && current.goal.updatedAt !== expectedUpdatedAt)
    ) {
      return false;
    }
    const contractKey = `${aggregate.goal.id}\0${aggregate.goal.revision}`;
    const contract = canonicalAcceptanceContract(
      aggregate.goal.id,
      aggregate.goal.revision,
      aggregate.acceptanceCriteria,
    );
    const existingContract = this.contracts.get(contractKey);
    if (existingContract && existingContract !== contract)
      throw new Error("A Goal acceptance contract revision is immutable.");
    this.contracts.set(contractKey, contract);
    this.goals.set(aggregate.goal.id, clone(aggregate));
    return true;
  }

  getRunLink(runtimeRunId: string): GoalRunLink | null {
    const value = this.runLinks.get(runtimeRunId);
    return value ? clone(value) : null;
  }

  getAcceptanceContract(goalId: string, revision: number): string | null {
    return this.contracts.get(`${goalId}\0${revision}`) ?? null;
  }

  addRunLink(link: GoalRunLink): boolean {
    if (this.runLinks.has(link.runtimeRunId)) return false;
    this.runLinks.set(link.runtimeRunId, clone(link));
    return true;
  }

  listRunLinks(goalId: string): GoalRunLink[] {
    return [...this.runLinks.values()]
      .filter((link) => link.goalId === goalId)
      .sort((left, right) => left.linkedAt.localeCompare(right.linkedAt))
      .map(clone);
  }
}

export interface GoalServiceOptions {
  clock?: () => Date;
  idFactory?: () => string;
}

const RUN_RELATIONS = new Set<GoalRunLink["relation"]>([
  "primary",
  "resume",
  "verification",
  "subagent",
]);
const COMPLETION_STATUSES = new Set<GoalStatus>([
  "delivered",
  "partial",
  "failed",
  "blocked",
  "unknown",
]);

function goalError(code: GoalErrorCode, message: string): never {
  throw new GoalError(code, message);
}

function boundedText(value: unknown, name: string, maximum: number, required = true): string {
  if (typeof value !== "string" || value.includes("\0"))
    goalError("GOAL_INVALID", `${name} must be text without null characters.`);
  const text = value.trim();
  if ((required && !text) || text.length > maximum)
    goalError(
      "GOAL_INVALID",
      `${name} must contain ${required ? "1" : "0"}-${maximum} characters.`,
    );
  return text;
}

function validId(value: unknown, name: string, maximum: number): string {
  return boundedText(value, name, maximum);
}

function normalizeConstraints(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_GOAL_CONSTRAINTS)
    goalError("GOAL_INVALID", `Constraints must contain at most ${MAX_GOAL_CONSTRAINTS} items.`);
  const constraints = value.map((item, index) =>
    boundedText(item, `Constraint ${index + 1}`, MAX_GOAL_CONSTRAINT_CHARS),
  );
  if (new Set(constraints).size !== constraints.length)
    goalError("GOAL_INVALID", "Constraints must be distinct.");
  return constraints;
}

function optionalBudgetInteger(
  value: unknown,
  name: string,
  maximum: number,
  minimum = 1,
): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || Number(value) < minimum || Number(value) > maximum)
    goalError("GOAL_INVALID", `${name} must be an integer between ${minimum} and ${maximum}.`);
  return Number(value);
}

function normalizeBudget(input: GoalBudgetInput | undefined): GoalBudget {
  if (input === undefined) input = {};
  if (!input || typeof input !== "object" || Array.isArray(input))
    goalError("GOAL_INVALID", "A legacy Goal budget must be an object.");
  return {
    maxSteps: optionalBudgetInteger(input.maxSteps, "maxSteps", MAX_GOAL_STEPS),
    maxToolCalls: optionalBudgetInteger(input.maxToolCalls, "maxToolCalls", MAX_GOAL_TOOL_CALLS),
    maxRetries: optionalBudgetInteger(input.maxRetries, "maxRetries", MAX_GOAL_RETRIES, 0),
    maxDurationMs: optionalBudgetInteger(
      input.maxDurationMs,
      "maxDurationMs",
      MAX_GOAL_DURATION_MS,
    ),
    maxParallelAgents: optionalBudgetInteger(
      input.maxParallelAgents,
      "maxParallelAgents",
      MAX_GOAL_PARALLEL_AGENTS,
      0,
    ),
    maxTokens: optionalBudgetInteger(input.maxTokens, "maxTokens", MAX_GOAL_TOKENS),
  };
}

function criterionSemantic(
  criterion: Pick<
    AcceptanceCriterion,
    "statement" | "verifierKind" | "specJson" | "mandatory" | "ordinal"
  >,
): string {
  return canonicalGoalJson({
    statement: criterion.statement,
    verifierKind: criterion.verifierKind,
    specJson: criterion.specJson,
    mandatory: criterion.mandatory,
    ordinal: criterion.ordinal,
  });
}

function budgetJson(budget: GoalBudget): GoalJsonObject {
  return {
    maxSteps: budget.maxSteps,
    maxToolCalls: budget.maxToolCalls,
    maxRetries: budget.maxRetries,
    maxDurationMs: budget.maxDurationMs,
    maxParallelAgents: budget.maxParallelAgents,
    maxTokens: budget.maxTokens,
  };
}

function normalizeCriteria(
  goalId: string,
  inputs: unknown,
  previous: readonly AcceptanceCriterion[],
  idFactory: () => string,
): AcceptanceCriterion[] {
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > MAX_GOAL_CRITERIA)
    goalError("GOAL_INVALID", `Acceptance criteria must contain 1-${MAX_GOAL_CRITERIA} items.`);
  const previousById = new Map(previous.map((criterion) => [criterion.id, criterion]));
  const ids = new Set<string>();
  let responseOnly = false;
  let deterministic = false;
  const normalized = inputs.map((raw, ordinal) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      goalError("GOAL_INVALID", `Acceptance criterion ${ordinal + 1} is invalid.`);
    const input = raw as AcceptanceCriterionInput;
    const requestedId =
      input.id === undefined ? null : validId(input.id, "Criterion ID", MAX_GOAL_RUN_ID_CHARS);
    if (requestedId && previous.length > 0 && !previousById.has(requestedId))
      goalError(
        "GOAL_INVALID",
        `Acceptance criterion ${requestedId} does not belong to this Goal.`,
      );
    if (requestedId && ids.has(requestedId))
      goalError("GOAL_INVALID", "Acceptance criterion IDs must be distinct.");
    const id = requestedId ?? validId(idFactory(), "Criterion ID", MAX_GOAL_RUN_ID_CHARS);
    if (ids.has(id)) goalError("GOAL_INVALID", "Acceptance criterion IDs must be distinct.");
    ids.add(id);
    if (typeof input.mandatory !== "boolean")
      goalError("GOAL_INVALID", "Acceptance mandatory must be boolean.");
    let specJson: GoalJsonObject;
    try {
      specJson = normalizeGoalVerifierSpec(
        input.verifierKind,
        input.specJson,
        `第 ${ordinal + 1} 条验收标准`,
      );
    } catch (error) {
      goalError(
        "GOAL_INVALID",
        error instanceof Error ? error.message : "Acceptance specification is invalid.",
      );
    }
    if (input.verifierKind === "response_only") responseOnly = true;
    else deterministic = true;
    const current = previousById.get(id);
    const draft = {
      id,
      goalId,
      statement: boundedText(
        input.statement,
        `Acceptance criterion ${ordinal + 1}`,
        MAX_GOAL_CRITERION_STATEMENT_CHARS,
      ),
      verifierKind: input.verifierKind,
      specJson: clone(specJson),
      mandatory: input.mandatory,
      ordinal,
      revision: current?.revision ?? 1,
    } satisfies AcceptanceCriterion;
    if (current && criterionSemantic(current) !== criterionSemantic(draft))
      draft.revision = current.revision + 1;
    return draft;
  });
  if (!normalized.some((criterion) => criterion.mandatory))
    goalError("GOAL_INVALID", "A Goal must contain at least one mandatory acceptance criterion.");
  if (responseOnly && deterministic)
    goalError(
      "GOAL_INVALID",
      "response_only acceptance cannot be mixed with artifact, command, receipt or render verification.",
    );
  return normalized;
}

function sameAggregateContent(left: GoalAggregate, right: GoalAggregate): boolean {
  return (
    left.goal.objective === right.goal.objective &&
    canonicalGoalJson(left.goal.constraints) === canonicalGoalJson(right.goal.constraints) &&
    canonicalGoalJson(budgetJson(left.budget)) === canonicalGoalJson(budgetJson(right.budget)) &&
    canonicalGoalJson(
      left.acceptanceCriteria.map((criterion) => ({
        ...criterion,
        specJson: criterion.specJson,
      })),
    ) ===
      canonicalGoalJson(
        right.acceptanceCriteria.map((criterion) => ({
          ...criterion,
          specJson: criterion.specJson,
        })),
      )
  );
}

export class GoalService {
  private readonly clock: () => Date;
  private readonly idFactory: () => string;

  constructor(
    private readonly store: GoalStore,
    options: GoalServiceOptions = {},
  ) {
    this.clock = options.clock ?? (() => new Date());
    this.idFactory = options.idFactory ?? randomUUID;
  }

  sharesDatabaseWith(identity: GoalDatabaseIdentity): boolean {
    return (
      !!identity &&
      typeof identity.ownsDatabase === "function" &&
      this.store.sharesDatabaseWith?.(identity) === true
    );
  }

  get(goalId: string): GoalAggregate {
    const id = validId(goalId, "Goal ID", MAX_GOAL_RUN_ID_CHARS);
    const aggregate = this.store.get(id);
    if (!aggregate) goalError("GOAL_NOT_FOUND", `Goal ${id} does not exist.`);
    return clone(aggregate);
  }

  listBySession(sessionId: string): GoalAggregate[] {
    const id = validId(sessionId, "Session ID", MAX_GOAL_SESSION_ID_CHARS);
    return this.store.listBySession(id).map(clone);
  }

  createUserGoal(input: GoalCreateInput): GoalAggregate {
    return this.create(input, "user");
  }

  proposeGoal(input: GoalCreateInput): GoalAggregate {
    return this.create(input, "agent_proposal");
  }

  confirmProposal(goalId: string, expectedRevision: number): GoalAggregate {
    const current = this.requireGoal(goalId);
    this.assertRevision(current, expectedRevision);
    if (current.goal.createdBy !== "agent_proposal")
      goalError("GOAL_STATUS_INVALID", "Only an Agent proposal needs confirmation.");
    if (current.goal.status !== "draft" || current.goal.confirmedAt !== null)
      goalError("GOAL_STATUS_INVALID", "The Goal proposal is not waiting for confirmation.");
    const timestamp = this.timestamp();
    return this.persistUpdate(current, expectedRevision, {
      ...current,
      goal: {
        ...current.goal,
        status: "active",
        revision: current.goal.revision + 1,
        confirmedAt: timestamp,
        updatedAt: timestamp,
      },
    });
  }

  update(goalId: string, expectedRevision: number, input: GoalEditInput): GoalAggregate {
    const current = this.requireGoal(goalId);
    this.assertRevision(current, expectedRevision);
    if (!["draft", "active", "paused"].includes(current.goal.status))
      goalError("GOAL_STATUS_INVALID", "A terminal Goal cannot be edited.");
    const objective = boundedText(input.objective, "Goal objective", MAX_GOAL_OBJECTIVE_CHARS);
    const constraints = normalizeConstraints(input.constraints);
    const budget =
      input.budget === undefined ? clone(current.budget) : normalizeBudget(input.budget);
    const acceptanceCriteria = normalizeCriteria(
      current.goal.id,
      input.acceptanceCriteria,
      current.acceptanceCriteria,
      this.idFactory,
    );
    const timestamp = this.timestamp();
    const next: GoalAggregate = {
      goal: {
        ...current.goal,
        objective,
        constraints,
        revision: current.goal.revision + 1,
        updatedAt: timestamp,
      },
      acceptanceCriteria,
      budget,
    };
    if (sameAggregateContent(current, next)) return current;
    return this.persistUpdate(current, expectedRevision, next);
  }

  updateTarget(
    goalId: string,
    expectedRevision: number,
    expectedUpdatedAt: string,
    input: { objective: string; constraints: string[] },
  ): GoalAggregate {
    const current = this.requireGoal(goalId);
    this.assertRevision(current, expectedRevision);
    if (typeof expectedUpdatedAt !== "string" || current.goal.updatedAt !== expectedUpdatedAt)
      goalError("GOAL_REVISION_CONFLICT", "The Goal target changed. Reload before saving again.");
    if (current.goal.status !== "active" || !current.goal.confirmedAt)
      goalError("GOAL_STATUS_INVALID", "Only a confirmed active Goal target can be updated.");
    const objective = boundedText(input.objective, "Goal objective", MAX_GOAL_OBJECTIVE_CHARS);
    const constraints = normalizeConstraints(input.constraints);
    if (
      current.goal.objective === objective &&
      canonicalGoalJson(current.goal.constraints) === canonicalGoalJson(constraints)
    )
      return current;
    const timestamp = this.timestampAfter(current.goal.updatedAt);
    return this.persistUpdate(current, expectedRevision, {
      ...current,
      goal: {
        ...current.goal,
        objective,
        constraints,
        revision: current.goal.revision + 1,
        updatedAt: timestamp,
      },
    });
  }

  pause(goalId: string, expectedRevision: number): GoalAggregate {
    return this.transition(goalId, expectedRevision, "active", "paused");
  }

  resume(goalId: string, expectedRevision: number): GoalAggregate {
    return this.transition(goalId, expectedRevision, "paused", "active");
  }

  /**
   * Projects an immutable completion decision onto the Goal without creating a
   * new Goal or acceptance revision. The revision remains the contract identity
   * current run links are compared against.
   */
  projectCompletionStatus(
    goalId: string,
    expectedRevision: number,
    expectedAcceptanceContractSha256: string,
    status: GoalStatus,
  ): GoalAggregate {
    const current = this.requireGoal(goalId);
    this.assertRevision(current, expectedRevision);
    if (!COMPLETION_STATUSES.has(status))
      goalError("GOAL_STATUS_INVALID", "Completion projection requires a terminal Goal status.");
    const contractSha256 = /^[a-f0-9]{64}$/i.test(expectedAcceptanceContractSha256)
      ? expectedAcceptanceContractSha256.toLowerCase()
      : goalError("GOAL_INVALID", "expectedAcceptanceContractSha256 must be a SHA-256 digest.");
    const contract = canonicalAcceptanceContract(
      current.goal.id,
      current.goal.revision,
      current.acceptanceCriteria,
    );
    if (createHash("sha256").update(contract, "utf8").digest("hex") !== contractSha256)
      goalError(
        "GOAL_REVISION_CONFLICT",
        "The completion decision belongs to a stale Goal acceptance contract.",
      );
    if (current.goal.status === status) return current;
    if (current.goal.status === "draft")
      goalError("GOAL_STATUS_INVALID", "A draft Goal cannot receive a completion projection.");
    const timestamp = this.timestamp();
    return this.persistUpdate(current, expectedRevision, {
      ...current,
      goal: {
        ...current.goal,
        status,
        updatedAt: timestamp,
      },
    });
  }

  linkRun(input: GoalRunLinkInput): GoalRunLink {
    const current = this.requireGoal(input.goalId);
    const runtimeRunId = validId(input.runtimeRunId, "Runtime run ID", MAX_GOAL_RUN_ID_CHARS);
    if (!RUN_RELATIONS.has(input.relation))
      goalError("GOAL_INVALID", `Unknown Goal run relation: ${String(input.relation)}.`);
    if (current.goal.status !== "active" || !current.goal.confirmedAt)
      goalError("GOAL_CONFIRMATION_REQUIRED", "Only a confirmed active Goal can bind a run.");
    const contract = canonicalAcceptanceContract(
      current.goal.id,
      current.goal.revision,
      current.acceptanceCriteria,
    );
    const link: GoalRunLink = {
      goalId: current.goal.id,
      runtimeRunId,
      relation: input.relation,
      goalRevision: current.goal.revision,
      acceptanceContractSha256: createHash("sha256").update(contract).digest("hex"),
      budgetSnapshot: clone(current.budget),
      linkedAt: this.timestamp(),
    };
    return this.persistRunLink(link);
  }

  linkInheritedRun(input: { parentRunId: string; runtimeRunId: string }): GoalRunLink {
    const parentRunId = validId(input.parentRunId, "Parent runtime run ID", MAX_GOAL_RUN_ID_CHARS);
    const runtimeRunId = validId(input.runtimeRunId, "Runtime run ID", MAX_GOAL_RUN_ID_CHARS);
    if (parentRunId === runtimeRunId)
      goalError("GOAL_RUN_CONFLICT", "A Goal run cannot inherit its own binding.");
    const parent = this.store.getRunLink(parentRunId);
    if (!parent || !["primary", "resume"].includes(parent.relation))
      goalError("GOAL_RUN_CONFLICT", "The parent run has no eligible Goal binding.");
    this.requireGoal(parent.goalId);
    this.getRunAcceptanceContract(parentRunId);
    return this.persistRunLink({
      goalId: parent.goalId,
      runtimeRunId,
      relation: "subagent",
      goalRevision: parent.goalRevision,
      acceptanceContractSha256: parent.acceptanceContractSha256,
      budgetSnapshot: clone(parent.budgetSnapshot),
      linkedAt: this.timestamp(),
    });
  }

  private persistRunLink(link: GoalRunLink): GoalRunLink {
    const existing = this.store.getRunLink(link.runtimeRunId);
    if (existing) {
      if (
        existing.goalId === link.goalId &&
        existing.relation === link.relation &&
        existing.goalRevision === link.goalRevision &&
        existing.acceptanceContractSha256 === link.acceptanceContractSha256 &&
        canonicalGoalJson(budgetJson(existing.budgetSnapshot)) ===
          canonicalGoalJson(budgetJson(link.budgetSnapshot))
      )
        return clone(existing);
      goalError(
        "GOAL_RUN_CONFLICT",
        `Runtime run ${link.runtimeRunId} is already linked to another Goal contract.`,
      );
    }
    if (!this.store.addRunLink(link))
      goalError("GOAL_RUN_CONFLICT", `Runtime run ${link.runtimeRunId} was linked concurrently.`);
    return clone(link);
  }

  getRunLink(runtimeRunId: string): GoalRunLink | null {
    const id = validId(runtimeRunId, "Runtime run ID", MAX_GOAL_RUN_ID_CHARS);
    const link = this.store.getRunLink(id);
    return link ? clone(link) : null;
  }

  getRunAcceptanceContract(runtimeRunId: string): string {
    const id = validId(runtimeRunId, "Runtime run ID", MAX_GOAL_RUN_ID_CHARS);
    const link = this.store.getRunLink(id);
    if (!link) goalError("GOAL_NOT_FOUND", `Runtime run ${id} has no Goal binding.`);
    const contract = this.store.getAcceptanceContract(link.goalId, link.goalRevision);
    if (
      !contract ||
      createHash("sha256").update(contract, "utf8").digest("hex") !== link.acceptanceContractSha256
    )
      goalError("GOAL_RUN_CONFLICT", "The frozen Goal acceptance contract is missing or invalid.");
    return contract;
  }

  listRunLinks(goalId: string): GoalRunLink[] {
    const id = validId(goalId, "Goal ID", MAX_GOAL_RUN_ID_CHARS);
    this.requireGoal(id);
    return this.store.listRunLinks(id).map(clone);
  }

  private create(input: GoalCreateInput, createdBy: GoalRecord["createdBy"]): GoalAggregate {
    const sessionId = validId(input.sessionId, "Session ID", MAX_GOAL_SESSION_ID_CHARS);
    const goalId = validId(this.idFactory(), "Goal ID", MAX_GOAL_RUN_ID_CHARS);
    const objective = boundedText(input.objective, "Goal objective", MAX_GOAL_OBJECTIVE_CHARS);
    const constraints = normalizeConstraints(input.constraints);
    const acceptanceCriteria = normalizeCriteria(
      goalId,
      input.acceptanceCriteria,
      [],
      this.idFactory,
    );
    const budget = normalizeBudget(input.budget);
    const timestamp = this.timestamp();
    const aggregate: GoalAggregate = {
      goal: {
        id: goalId,
        sessionId,
        objective,
        constraints,
        status: createdBy === "user" ? "active" : "draft",
        revision: 1,
        createdBy,
        confirmedAt: createdBy === "user" ? timestamp : null,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      acceptanceCriteria,
      budget,
    };
    if (!this.store.save(aggregate, null))
      goalError("GOAL_ALREADY_EXISTS", `Goal ${goalId} already exists.`);
    return clone(aggregate);
  }

  private transition(
    goalId: string,
    expectedRevision: number,
    from: GoalStatus,
    to: GoalStatus,
  ): GoalAggregate {
    const current = this.requireGoal(goalId);
    this.assertRevision(current, expectedRevision);
    if (current.goal.status !== from)
      goalError("GOAL_STATUS_INVALID", `Goal status must be ${from} to become ${to}.`);
    const timestamp = this.timestamp();
    return this.persistUpdate(current, expectedRevision, {
      ...current,
      goal: {
        ...current.goal,
        status: to,
        revision: current.goal.revision + 1,
        updatedAt: timestamp,
      },
    });
  }

  private requireGoal(goalId: string): GoalAggregate {
    const id = validId(goalId, "Goal ID", MAX_GOAL_RUN_ID_CHARS);
    const aggregate = this.store.get(id);
    if (!aggregate) goalError("GOAL_NOT_FOUND", `Goal ${id} does not exist.`);
    return clone(aggregate);
  }

  private assertRevision(current: GoalAggregate, expectedRevision: number): void {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)
      goalError("GOAL_INVALID", "expectedRevision must be a positive integer.");
    if (current.goal.revision !== expectedRevision)
      goalError(
        "GOAL_REVISION_CONFLICT",
        "The Goal changed. Reload it before saving a new revision.",
      );
  }

  private persistUpdate(
    current: GoalAggregate,
    expectedRevision: number,
    next: GoalAggregate,
  ): GoalAggregate {
    if (!this.store.save(next, expectedRevision, current.goal.updatedAt)) {
      const latest = this.store.get(current.goal.id);
      if (!latest) goalError("GOAL_NOT_FOUND", `Goal ${current.goal.id} no longer exists.`);
      goalError(
        "GOAL_REVISION_CONFLICT",
        "The Goal changed while saving. Reload it before trying again.",
      );
    }
    return clone(next);
  }

  private timestamp(): string {
    const value = this.clock();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
      goalError("GOAL_INVALID", "Goal clock returned an invalid date.");
    return value.toISOString();
  }

  private timestampAfter(previous: string): string {
    const prior = Date.parse(previous);
    if (!Number.isFinite(prior)) goalError("GOAL_INVALID", "Stored Goal update time is invalid.");
    const now = this.timestamp();
    const current = Date.parse(now);
    return new Date(current > prior ? current : prior + 1).toISOString();
  }
}
