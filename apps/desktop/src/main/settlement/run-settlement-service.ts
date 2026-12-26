import { RUNTIME_TERMINAL_STATUSES } from "../../shared/runtime";
import {
  type AdvanceRunSettlementInput,
  type BeginRunSettlementInput,
  type ListIncompleteRunSettlementsInput,
  type MarkRunSettlementNeedsReconciliationInput,
  nextSettlementPhase,
  type ResumeRunSettlementInput,
  RUN_SETTLEMENT_EFFECT_PHASES,
  RUN_SETTLEMENT_PHASES,
  type RunSettlement,
  RunSettlementError,
  type RunSettlementPhase,
  type RunSettlementRuntimeObservation,
  type RunSettlementStore,
  type RunSettlementTerminalIntent,
} from "./run-settlement";

const MAX_REASON_LENGTH = 1_024;

export const RUN_SETTLEMENT_EFFECT_DOMAINS = [
  "tools",
  "processes",
  "office",
  "verification",
  "team",
  "claims",
] as const;

export type RunSettlementEffectDomain = (typeof RUN_SETTLEMENT_EFFECT_DOMAINS)[number];

export type RunSettlementEffectObservation =
  | { state: "settled"; refs: readonly string[] }
  | { state: "unused"; refs: readonly string[] }
  | { state: "blocked"; blocker: string; refs?: readonly string[] };

/**
 * Observers must be synchronous and read durable evidence. An "unused" result
 * is valid only when the observer can positively prove the domain was never
 * entered; missing rows alone are not proof.
 */
export interface RunSettlementEffectObserver {
  observe(runId: string, domain: RunSettlementEffectDomain): RunSettlementEffectObservation;
}

const RUN_SETTLEMENT_EFFECT_PHASE_BY_DOMAIN: Readonly<
  Record<RunSettlementEffectDomain, RunSettlementPhase>
> = {
  tools: "tools_settled",
  processes: "processes_settled",
  office: "office_settled",
  verification: "verification_settled",
  team: "team_settled",
  claims: "claims_settled",
};

function effectDomainForPhase(phase: RunSettlementPhase): RunSettlementEffectDomain | null {
  const entry = Object.entries(RUN_SETTLEMENT_EFFECT_PHASE_BY_DOMAIN).find(
    ([, effectPhase]) => effectPhase === phase,
  );
  return (entry?.[0] as RunSettlementEffectDomain | undefined) ?? null;
}

function evidenceRefsAreValid(refs: unknown): refs is readonly string[] {
  return (
    Array.isArray(refs) &&
    refs.length > 0 &&
    refs.every((ref) => typeof ref === "string" && ref.trim().length > 0)
  );
}

function effectObservationBlocker(
  domain: RunSettlementEffectDomain,
  observation: RunSettlementEffectObservation,
): string | null {
  if (observation == null || typeof observation !== "object")
    return `The ${domain} observer returned no structured evidence.`;
  if (observation.state === "settled" || observation.state === "unused") {
    if (evidenceRefsAreValid(observation.refs)) return null;
    return `The ${domain} observer returned ${observation.state} without durable evidence references.`;
  }
  if (observation.state === "blocked") {
    const blocker = typeof observation.blocker === "string" ? observation.blocker.trim() : "";
    return blocker || `The ${domain} observer reported an unspecified blocker.`;
  }
  return `The ${domain} observer returned an unsupported state.`;
}

function evidenceReconciliationReason(domain: RunSettlementEffectDomain, blocker: string): string {
  const prefix = `Settlement cannot advance past ${domain}: `;
  return `${prefix}${blocker.slice(0, MAX_REASON_LENGTH - prefix.length)}`;
}

function requiredText(value: string, field: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > MAX_REASON_LENGTH)
    throw new RunSettlementError(
      "SETTLEMENT_INVALID",
      `${field} must contain between 1 and ${MAX_REASON_LENGTH} characters.`,
    );
  return normalized;
}

function optionalText(value: string | null | undefined): string | null {
  if (value == null) return null;
  const normalized = value.trim();
  if (!normalized) return null;
  if (normalized.length > MAX_REASON_LENGTH)
    throw new RunSettlementError(
      "SETTLEMENT_INVALID",
      `Terminal reason must not exceed ${MAX_REASON_LENGTH} characters.`,
    );
  return normalized;
}

function assertUsable(record: RunSettlement): void {
  if (record.reconciliationState === "needs_reconciliation")
    throw new RunSettlementError(
      "SETTLEMENT_NEEDS_RECONCILIATION",
      "Run settlement requires explicit reconciliation before it can advance.",
    );
  if (record.reconciliationState === "settled")
    throw new RunSettlementError("SETTLEMENT_PHASE_INVALID", "A settled run cannot advance.");
}

function assertTerminalIntent(
  current: RunSettlementTerminalIntent,
  requested: RunSettlementTerminalIntent | undefined,
): RunSettlementTerminalIntent {
  if (requested && current !== "pending" && requested !== current)
    throw new RunSettlementError(
      "SETTLEMENT_TERMINAL_FROZEN",
      `Terminal intent ${current} cannot be replaced by ${requested}.`,
    );
  return requested ?? current;
}

function assertExpectedRevision(record: RunSettlement, expectedRevision: number): void {
  if (
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision <= 0 ||
    expectedRevision !== record.revision
  )
    throw new RunSettlementError(
      "SETTLEMENT_CAS_CONFLICT",
      `Expected settlement revision ${expectedRevision}, found ${record.revision}.`,
    );
}

function assertObservedRuntimeTerminal(
  observation: RunSettlementRuntimeObservation,
  intendedTerminalStatus: RunSettlementTerminalIntent,
): void {
  if (!RUNTIME_TERMINAL_STATUSES.has(observation.status))
    throw new RunSettlementError(
      "SETTLEMENT_RUNTIME_NOT_TERMINAL",
      `Runtime is still ${observation.status}; runtime_settled requires a terminal Runtime.`,
    );
  if (observation.status !== intendedTerminalStatus)
    throw new RunSettlementError(
      "SETTLEMENT_RUNTIME_INTENT_MISMATCH",
      `Runtime ended ${observation.status}, but settlement intended ${intendedTerminalStatus}.`,
    );
}

export function canReconcileTerminalIntent(
  current: RunSettlementTerminalIntent,
  requested: RunSettlementTerminalIntent,
): boolean {
  if (current === requested) return true;
  if (requested === "pending") return false;
  if (current === "pending") return true;
  const allowed: Record<
    Exclude<RunSettlementTerminalIntent, "pending">,
    ReadonlySet<RunSettlementTerminalIntent>
  > = {
    completed: new Set(["interrupted", "failed"]),
    failed: new Set(["interrupted"]),
    interrupted: new Set(["failed"]),
    blocked_policy: new Set(["interrupted", "failed"]),
  };
  return allowed[current].has(requested);
}

function assertReconciliationTerminalTransition(
  current: RunSettlementTerminalIntent,
  requested: RunSettlementTerminalIntent,
): void {
  if (canReconcileTerminalIntent(current, requested)) return;
  if (requested === "pending") {
    throw new RunSettlementError(
      "SETTLEMENT_RECONCILIATION_INVALID",
      "Reconciliation cannot clear a known terminal intent back to pending.",
    );
  }
  if (current !== "pending") {
    throw new RunSettlementError(
      "SETTLEMENT_RECONCILIATION_INVALID",
      `Reconciliation cannot upgrade terminal intent ${current} to ${requested}.`,
    );
  }
}

export class RunSettlementService {
  constructor(
    private readonly store: RunSettlementStore,
    private readonly now: () => Date = () => new Date(),
    private readonly effectObserver: RunSettlementEffectObserver | null = null,
  ) {}

  begin(input: BeginRunSettlementInput): RunSettlement {
    const actualSessionId = this.store.runtimeSessionId(input.runId);
    if (actualSessionId == null)
      throw new RunSettlementError("RUN_NOT_FOUND", `Runtime run ${input.runId} was not found.`);
    if (actualSessionId !== input.sessionId)
      throw new RunSettlementError(
        "RUN_SESSION_MISMATCH",
        `Runtime run ${input.runId} belongs to session ${actualSessionId}, not ${input.sessionId}.`,
      );

    const existing = this.store.get(input.runId);
    if (existing) {
      if (existing.sessionId !== input.sessionId)
        throw new RunSettlementError(
          "RUN_SESSION_MISMATCH",
          `Run settlement ${input.runId} belongs to another session.`,
        );
      return existing;
    }

    const timestamp = this.now().toISOString();
    const record: RunSettlement = {
      runId: input.runId,
      sessionId: input.sessionId,
      phase: "pending_effects",
      intendedTerminalStatus: input.intendedTerminalStatus ?? "pending",
      reconciliationState: "active",
      reconciliationReason: null,
      lastReconciliationReason: null,
      revision: 1,
      terminalReason: null,
      startedAt: timestamp,
      updatedAt: timestamp,
      needsReconciliationAt: null,
      lastReconciledAt: null,
      runtimeSettledAt: null,
      completionSettledAt: null,
      sessionSettledAt: null,
      settledAt: null,
    };
    if (this.store.insert(record)) return record;

    const raced = this.store.get(input.runId);
    if (!raced)
      throw new RunSettlementError(
        "SETTLEMENT_INVALID",
        `Run settlement ${input.runId} could not be created or loaded.`,
      );
    if (raced.sessionId !== input.sessionId)
      throw new RunSettlementError(
        "RUN_SESSION_MISMATCH",
        `Run settlement ${input.runId} belongs to another session.`,
      );
    return raced;
  }

  advance(input: AdvanceRunSettlementInput): RunSettlement {
    const current = this.require(input.runId);
    assertExpectedRevision(current, input.expectedRevision);
    assertUsable(current);

    const expectedPhase = nextSettlementPhase(current.phase);
    if (expectedPhase !== input.phase)
      throw new RunSettlementError(
        "SETTLEMENT_PHASE_INVALID",
        `Expected next phase ${expectedPhase ?? "none"}, received ${input.phase}.`,
      );
    if (
      RUN_SETTLEMENT_PHASES.indexOf(input.phase) >=
      RUN_SETTLEMENT_PHASES.indexOf("checkpoint_settled")
    )
      this.verifyEffectDomains(current.runId);
    const effectDomain = effectDomainForPhase(input.phase);
    if (effectDomain) this.assertEffectEvidence(current, effectDomain);

    const intendedTerminalStatus = assertTerminalIntent(
      current.intendedTerminalStatus,
      input.intendedTerminalStatus,
    );
    if (input.phase === "runtime_settled" && intendedTerminalStatus === "pending")
      throw new RunSettlementError(
        "SETTLEMENT_TERMINAL_PENDING",
        "Runtime cannot be settled before a terminal intent is recorded.",
      );
    const runtimeObservation =
      input.phase === "runtime_settled" && this.store.runtimeObservation
        ? this.store.runtimeObservation(input.runId)
        : null;
    if (input.phase === "runtime_settled" && this.store.runtimeObservation) {
      if (!runtimeObservation)
        throw new RunSettlementError(
          "RUN_NOT_FOUND",
          `Runtime run ${input.runId} disappeared before runtime settlement.`,
        );
      assertObservedRuntimeTerminal(runtimeObservation, intendedTerminalStatus);
    }
    if (
      (input.phase === "completion_settled" ||
        input.phase === "session_settled" ||
        input.phase === "queue_settled") &&
      current.runtimeSettledAt == null
    )
      throw new RunSettlementError(
        "SETTLEMENT_PHASE_INVALID",
        "Runtime must be settled before completion, session, or queue settlement.",
      );

    const timestamp = this.now().toISOString();
    const record: RunSettlement = {
      ...current,
      phase: input.phase,
      intendedTerminalStatus,
      terminalReason:
        input.terminalReason === undefined
          ? (runtimeObservation?.terminalReason ?? current.terminalReason)
          : optionalText(input.terminalReason),
      revision: current.revision + 1,
      updatedAt: timestamp,
      runtimeSettledAt: input.phase === "runtime_settled" ? timestamp : current.runtimeSettledAt,
      completionSettledAt:
        input.phase === "completion_settled" ? timestamp : current.completionSettledAt,
      sessionSettledAt: input.phase === "session_settled" ? timestamp : current.sessionSettledAt,
      reconciliationState: input.phase === "queue_settled" ? "settled" : "active",
      settledAt: input.phase === "queue_settled" ? timestamp : null,
    };
    if (input.phase === "queue_settled" && record.sessionSettledAt == null)
      throw new RunSettlementError(
        "SETTLEMENT_PHASE_INVALID",
        "Session must be settled before final queue settlement.",
      );
    if (!this.store.compareAndSwap(record, current.revision))
      throw new RunSettlementError(
        "SETTLEMENT_CAS_CONFLICT",
        `Run settlement ${input.runId} changed while phase ${input.phase} was advancing.`,
      );
    return record;
  }

  advanceThrough(
    runId: string,
    throughPhase: RunSettlement["phase"],
    input: {
      intendedTerminalStatus?: RunSettlementTerminalIntent;
      terminalReason?: string | null;
    } = {},
  ): RunSettlement {
    let current = this.require(runId);
    const target = RUN_SETTLEMENT_PHASES.indexOf(throughPhase);
    if (target < 0)
      throw new RunSettlementError(
        "SETTLEMENT_INVALID",
        `Unknown settlement phase ${throughPhase}.`,
      );
    while (RUN_SETTLEMENT_PHASES.indexOf(current.phase) < target) {
      const phase = nextSettlementPhase(current.phase);
      if (!phase)
        throw new RunSettlementError("SETTLEMENT_PHASE_INVALID", "No settlement phase remains.");
      current = this.advance({
        runId,
        expectedRevision: current.revision,
        phase,
        ...(phase === "runtime_settled" && input.intendedTerminalStatus
          ? { intendedTerminalStatus: input.intendedTerminalStatus }
          : {}),
        ...(phase === "runtime_settled" && input.terminalReason !== undefined
          ? { terminalReason: input.terminalReason }
          : {}),
      });
    }
    return current;
  }

  advanceThroughEffectDomains(runId: string): RunSettlement {
    let current = this.require(runId);
    for (const phase of RUN_SETTLEMENT_EFFECT_PHASES) current = this.advanceThrough(runId, phase);
    return current;
  }

  /**
   * Re-read every effect domain from durable evidence. Recovery and explicit
   * reconciliation call this even when the persisted phase is already beyond
   * the effects so a phase label cannot substitute for current evidence.
   */
  verifyEffectDomains(runId: string, requiredHostReceipts: readonly string[] = []): RunSettlement {
    const current = this.require(runId);
    for (const domain of RUN_SETTLEMENT_EFFECT_DOMAINS) {
      this.assertEffectEvidence(current, domain, domain === "tools" ? requiredHostReceipts : []);
    }
    return current;
  }

  markNeedsReconciliation(input: MarkRunSettlementNeedsReconciliationInput): RunSettlement {
    const current = this.require(input.runId);
    assertExpectedRevision(current, input.expectedRevision);
    const reason = requiredText(input.reason, "Reconciliation reason");
    if (current.reconciliationState === "settled")
      throw new RunSettlementError(
        "SETTLEMENT_RECONCILIATION_INVALID",
        "A settled run cannot enter reconciliation.",
      );
    if (current.reconciliationState === "needs_reconciliation") {
      if (current.reconciliationReason === reason) return current;
      throw new RunSettlementError(
        "SETTLEMENT_RECONCILIATION_INVALID",
        "The run already has a different reconciliation reason; explicit resolution is required.",
      );
    }

    const timestamp = this.now().toISOString();
    const record: RunSettlement = {
      ...current,
      reconciliationState: "needs_reconciliation",
      reconciliationReason: reason,
      revision: current.revision + 1,
      updatedAt: timestamp,
      needsReconciliationAt: timestamp,
      terminalReason:
        input.terminalReason === undefined
          ? current.terminalReason
          : optionalText(input.terminalReason),
    };
    if (!this.store.compareAndSwap(record, current.revision))
      throw new RunSettlementError(
        "SETTLEMENT_CAS_CONFLICT",
        `Run settlement ${input.runId} changed while reconciliation was requested.`,
      );
    return record;
  }

  resumeAfterReconciliation(input: ResumeRunSettlementInput): RunSettlement {
    const current = this.require(input.runId);
    assertExpectedRevision(current, input.expectedRevision);
    if (current.reconciliationState !== "needs_reconciliation")
      throw new RunSettlementError(
        "SETTLEMENT_RECONCILIATION_INVALID",
        "Only a run marked needs_reconciliation can be resumed.",
      );
    if (input.observedPhase !== current.phase)
      throw new RunSettlementError(
        "SETTLEMENT_RECONCILIATION_INVALID",
        `Observed phase ${input.observedPhase} does not match persisted phase ${current.phase}.`,
      );
    this.verifyEffectDomains(input.runId);

    const resolution = requiredText(input.reason, "Reconciliation resolution");
    const intendedTerminalStatus = input.intendedTerminalStatus ?? current.intendedTerminalStatus;
    assertReconciliationTerminalTransition(current.intendedTerminalStatus, intendedTerminalStatus);
    const timestamp = this.now().toISOString();
    const record: RunSettlement = {
      ...current,
      intendedTerminalStatus,
      reconciliationState: "active",
      reconciliationReason: null,
      lastReconciliationReason: resolution,
      lastReconciledAt: timestamp,
      needsReconciliationAt: null,
      revision: current.revision + 1,
      updatedAt: timestamp,
      terminalReason:
        input.terminalReason === undefined
          ? current.terminalReason
          : optionalText(input.terminalReason),
    };
    if (!this.store.compareAndSwap(record, current.revision))
      throw new RunSettlementError(
        "SETTLEMENT_CAS_CONFLICT",
        `Run settlement ${input.runId} changed while reconciliation was resumed.`,
      );

    return record;
  }

  get(runId: string): RunSettlement | null {
    return this.store.get(runId);
  }

  listIncomplete(input: ListIncompleteRunSettlementsInput = {}): RunSettlement[] {
    return this.store.listIncomplete(input);
  }

  countIncomplete(input: Pick<ListIncompleteRunSettlementsInput, "sessionId"> = {}): number {
    return this.store.countIncomplete(input);
  }

  private require(runId: string): RunSettlement {
    const record = this.store.get(runId);
    if (!record)
      throw new RunSettlementError(
        "SETTLEMENT_NOT_FOUND",
        `Run settlement ${runId} was not found.`,
      );
    return record;
  }

  private assertEffectEvidence(
    current: RunSettlement,
    domain: RunSettlementEffectDomain,
    requiredHostReceipts: readonly string[] = [],
  ): void {
    let blocker: string;
    if (!this.effectObserver) {
      blocker = `No durable ${domain} effect observer is available.`;
    } else {
      try {
        const observation = this.effectObserver.observe(current.runId, domain);
        blocker = effectObservationBlocker(domain, observation) ?? "";
        if (
          !blocker &&
          domain === "claims" &&
          current.reconciliationReason === legacyUnclaimedPlanReason(current.runId) &&
          (observation.state !== "unused" ||
            !observation.refs.includes(`unstarted-plan:${current.runId}`))
        )
          blocker = "The original unstarted plan could not be verified.";
        // A legacy orphan-activity error is only explained by a matching durable
        // host receipt. An empty event history cannot clear it on restart.
        if (
          !blocker &&
          requiredHostReceipts.length > 0 &&
          (observation.state !== "unused" ||
            !requiredHostReceipts.every((name) =>
              observation.refs.some((ref) => ref.endsWith(`:activity:${name}`)),
            ))
        ) {
          blocker = "The original host activity receipts could not be verified.";
        }
      } catch (error) {
        blocker = error instanceof Error ? error.message : String(error);
      }
    }
    if (!blocker) return;

    const reason = evidenceReconciliationReason(domain, blocker);
    if (current.reconciliationState === "active") {
      this.markNeedsReconciliation({
        runId: current.runId,
        expectedRevision: current.revision,
        reason,
      });
    }
    throw new RunSettlementError("SETTLEMENT_NEEDS_RECONCILIATION", reason);
  }
}

export function legacyUnclaimedPlanReason(runId: string): string {
  return `Settlement cannot advance past claims: Run ${runId} is plan-bound but has no terminal claims.`;
}
