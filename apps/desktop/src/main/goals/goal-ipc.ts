import type {
  GoalAggregate,
  GoalCreateInput,
  GoalEditInput,
  GoalProposalConfirmationInput,
  GoalStatusIpcInput,
  GoalTargetUpdateIpcInput,
  GoalUpdateIpcInput,
} from "../../shared/goal";
import { IPC_CHANNELS } from "../../shared/ipc";
import type {
  GoalManualEvidenceResult,
  GoalManualEvidenceSubmission,
} from "../../shared/manual-evidence";
import { RUNTIME_TERMINAL_STATUSES } from "../../shared/runtime";
import type { CompletionDecisionService } from "../completion/completion-decision-service";
import type { RuntimeService } from "../runtime/runtime-service";
import type { Repository } from "../storage/repository";
import type { GoalService } from "./goal-service";
import type { ManualEvidenceService } from "./manual-evidence-service";

export interface GoalIpcServices {
  goalService: GoalService;
  completionDecisionService: CompletionDecisionService;
  manualEvidenceService?: ManualEvidenceService;
  readFinalArtifactRevision?(runtimeRunId: string): string | null;
  updateRunningGoal?(input: GoalTargetUpdateIpcInput): GoalAggregate;
  runtimeService: Pick<RuntimeService, "getRun">;
  repository: Pick<Repository, "getSession">;
}

type Handler = (event: unknown, ...args: unknown[]) => unknown;

function invalid(message: string): never {
  throw new Error(`Invalid Goal request: ${message}`);
}

function sessionId(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 160 || value.includes("\0"))
    invalid("conversation id");
  return value;
}

function goalId(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 160 || value.includes("\0"))
    invalid("goal id");
  return value;
}

function revision(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) invalid("expected revision");
  return Number(value);
}

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(name);
  return value as Record<string, unknown>;
}

export class GoalIpcService {
  constructor(private readonly services: GoalIpcServices) {}

  list(rawSessionId: unknown): GoalAggregate[] {
    const id = this.requireSession(rawSessionId);
    return this.services.goalService.listBySession(id);
  }

  get(rawSessionId: unknown, rawGoalId: unknown): GoalAggregate {
    return this.requireOwnedGoal(rawSessionId, rawGoalId);
  }

  getCompletionDecision(rawSessionId: unknown, rawRunId: unknown) {
    const ownedSessionId = this.requireSession(rawSessionId);
    const runId = sessionId(rawRunId);
    const run = this.services.runtimeService.getRun(runId);
    if (run.sessionId !== ownedSessionId)
      throw new Error("Completion decision run does not belong to this conversation.");
    if (!RUNTIME_TERMINAL_STATUSES.has(run.status))
      throw new Error("Completion decision is unavailable until the run is terminal.");
    const decision = this.services.completionDecisionService.getByRuntimeRunId(runId);
    if (decision && decision.sessionId !== ownedSessionId)
      throw new Error("Completion decision does not belong to this conversation.");
    return decision;
  }

  getManualEvidenceContext(rawSessionId: unknown, rawRunId: unknown) {
    const ownedSessionId = this.requireSession(rawSessionId);
    const runId = sessionId(rawRunId);
    const run = this.services.runtimeService.getRun(runId);
    if (run.sessionId !== ownedSessionId)
      throw new Error("Manual evidence run does not belong to this conversation.");
    if (!this.services.manualEvidenceService)
      throw new Error("Manual evidence service is unavailable.");
    return this.services.manualEvidenceService.readContext({
      sessionId: ownedSessionId,
      runId,
    });
  }

  submitManualEvidence(rawInput: unknown): GoalManualEvidenceResult {
    const input = object(rawInput, "manual evidence input");
    const ownedSessionId = this.requireSession(input.sessionId);
    if (!this.services.manualEvidenceService)
      throw new Error("Manual evidence service is unavailable.");
    const service = this.services.manualEvidenceService;
    const context = service.readContext({
      sessionId: ownedSessionId,
      runId: sessionId(input.runId),
    });
    if (this.services.completionDecisionService.getByRuntimeRunId(context.runId))
      throw new Error(
        "A terminal completion decision already exists. Manual evidence cannot replace it.",
      );
    const evidence = service.submit(rawInput as unknown as GoalManualEvidenceSubmission);
    const artifactRevision = this.services.readFinalArtifactRevision?.(evidence.runtimeRunId);
    const completionDecision = service.hasOutstandingMandatoryCriteria({
      sessionId: ownedSessionId,
      runId: evidence.runtimeRunId,
    })
      ? null
      : this.services.completionDecisionService.decide({
          runtimeRunId: evidence.runtimeRunId,
          ...(artifactRevision === undefined ? {} : { artifactRevision }),
        });
    return { evidence, completionDecision };
  }

  create(rawInput: unknown): GoalAggregate {
    const input = object(rawInput, "create input");
    this.requireSession(input.sessionId);
    return this.services.goalService.createUserGoal(input as unknown as GoalCreateInput);
  }

  propose(rawInput: unknown): GoalAggregate {
    const input = object(rawInput, "proposal input");
    this.requireSession(input.sessionId);
    return this.services.goalService.proposeGoal(input as unknown as GoalCreateInput);
  }

  confirmProposal(rawInput: unknown): GoalAggregate {
    const input = object(
      rawInput,
      "proposal confirmation input",
    ) as Partial<GoalProposalConfirmationInput>;
    this.requireOwnedGoal(input.sessionId, input.goalId);
    return this.services.goalService.confirmProposal(
      goalId(input.goalId),
      revision(input.expectedRevision),
    );
  }

  update(rawInput: unknown): GoalAggregate {
    const input = object(rawInput, "update input") as unknown as GoalUpdateIpcInput;
    this.requireOwnedGoal(input.sessionId, input.goalId);
    const expectedRevision = revision(input.expectedRevision);
    const edit = object(input.input, "edit input");
    return this.services.goalService.update(
      goalId(input.goalId),
      expectedRevision,
      edit as unknown as GoalEditInput,
    );
  }

  updateTargetOnly(rawInput: unknown): GoalAggregate {
    const input = object(rawInput, "target update input") as unknown as GoalTargetUpdateIpcInput;
    this.requireOwnedGoal(input.sessionId, input.goalId);
    const expectedRevision = revision(input.expectedRevision);
    if (
      typeof input.objective !== "string" ||
      !Array.isArray(input.constraints) ||
      input.constraints.some((constraint) => typeof constraint !== "string")
    )
      return invalid("target update content");
    if (!this.services.updateRunningGoal)
      return invalid("running goal update service is unavailable");
    return this.services.updateRunningGoal({
      ...input,
      expectedRevision,
    });
  }

  setStatus(rawInput: unknown): GoalAggregate {
    const input = object(rawInput, "status input") as unknown as GoalStatusIpcInput;
    this.requireOwnedGoal(input.sessionId, input.goalId);
    const expectedRevision = revision(input.expectedRevision);
    if (input.action === "pause")
      return this.services.goalService.pause(goalId(input.goalId), expectedRevision);
    if (input.action === "resume")
      return this.services.goalService.resume(goalId(input.goalId), expectedRevision);
    return invalid("status action");
  }

  private requireSession(rawSessionId: unknown): string {
    const id = sessionId(rawSessionId);
    if (!this.services.repository.getSession(id))
      throw new Error("Goal conversation was not found.");
    return id;
  }

  private requireOwnedGoal(rawSessionId: unknown, rawGoalId: unknown): GoalAggregate {
    const id = this.requireSession(rawSessionId);
    const aggregate = this.services.goalService.get(goalId(rawGoalId));
    if (aggregate.goal.sessionId !== id)
      throw new Error("Goal does not belong to this conversation.");
    return aggregate;
  }
}

/** Registration must use the host's trusted-sender and consent-wrapped handler. */
export function registerGoalIpc(
  handle: (channel: string, handler: Handler) => void,
  services: () => GoalIpcServices,
): void {
  handle(IPC_CHANNELS.goalsList, (_event, rawSessionId) =>
    new GoalIpcService(services()).list(rawSessionId),
  );
  handle(IPC_CHANNELS.goalGet, (_event, rawSessionId, rawGoalId) =>
    new GoalIpcService(services()).get(rawSessionId, rawGoalId),
  );
  handle(IPC_CHANNELS.goalCompletionDecisionGet, (_event, rawSessionId, rawRunId) =>
    new GoalIpcService(services()).getCompletionDecision(rawSessionId, rawRunId),
  );
  handle(IPC_CHANNELS.goalManualEvidenceContext, (_event, rawSessionId, rawRunId) =>
    new GoalIpcService(services()).getManualEvidenceContext(rawSessionId, rawRunId),
  );
  handle(IPC_CHANNELS.goalManualEvidenceSubmit, (_event, input) =>
    new GoalIpcService(services()).submitManualEvidence(input),
  );
  handle(IPC_CHANNELS.goalCreate, (_event, input) => new GoalIpcService(services()).create(input));
  handle(IPC_CHANNELS.goalPropose, (_event, input) =>
    new GoalIpcService(services()).propose(input),
  );
  handle(IPC_CHANNELS.goalConfirmProposal, (_event, input) =>
    new GoalIpcService(services()).confirmProposal(input),
  );
  handle(IPC_CHANNELS.goalUpdate, (_event, input) => new GoalIpcService(services()).update(input));
  handle(IPC_CHANNELS.goalUpdateTarget, (_event, input) =>
    new GoalIpcService(services()).updateTargetOnly(input),
  );
  handle(IPC_CHANNELS.goalSetStatus, (_event, input) =>
    new GoalIpcService(services()).setStatus(input),
  );
}
