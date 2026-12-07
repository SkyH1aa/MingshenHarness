export const VERIFICATION_DISPATCH_PHASES = [
  "queued",
  "reading",
  "dispatched",
  "hook",
  "settled",
  "unknown",
] as const;

export type VerificationDispatchPhase = (typeof VERIFICATION_DISPATCH_PHASES)[number];

export const VERIFICATION_COVERAGES = ["covered", "not-covered", "unsupported"] as const;

export type VerificationCoverage = (typeof VERIFICATION_COVERAGES)[number];

export type VerificationCommandStatus =
  | "queued"
  | "running"
  | "passed"
  | "failed"
  | "cancelled"
  | "blocked"
  | "unknown";

export type VerificationReceiptStatus = Exclude<VerificationCommandStatus, "queued" | "running">;

export interface VerificationExitTermination {
  kind: "exit";
  exitCode: number;
}

export interface VerificationSignalTermination {
  kind: "signal";
  signal: string;
}

export interface VerificationTimeoutTermination {
  kind: "timeout";
  timeoutMs: number;
}

export interface VerificationCancelledTermination {
  kind: "cancelled";
  reason: string;
}

export interface VerificationUnknownTermination {
  kind: "unknown";
  reason: string;
}

export type VerificationTermination =
  | VerificationExitTermination
  | VerificationSignalTermination
  | VerificationTimeoutTermination
  | VerificationCancelledTermination
  | VerificationUnknownTermination;

export interface VerificationOutputEvidence {
  stdoutDigest: string | null;
  stderrDigest: string | null;
  summary: string;
  truncated: boolean;
}

export interface VerificationJob {
  id: string;
  goalId: string;
  sessionId: string;
  runId: string;
  planStepId: string | null;
  goalRevision: number;
  acceptanceContractSha256: string;
  attempt: number;
  artifactRevision: string;
  createdAt: string;
}

export interface VerificationEvidenceLinkInput {
  jobId: string;
  receiptId: string;
  criterionId: string;
  criterionRevision: number;
  verdict: "passed" | "failed" | "blocked" | "not_covered" | "unknown";
  summary: string;
}

export interface VerificationCommand {
  id: string;
  jobId: string;
  sessionId: string;
  runId: string;
  label: string;
  command: string;
  mandatory: boolean;
  coverage: VerificationCoverage;
  toolCallId: string;
  resultReference: string;
  dispatchPhase: VerificationDispatchPhase;
  status: VerificationCommandStatus;
  artifactRevision: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface VerificationExecutionReceipt {
  id: string;
  commandId: string;
  toolCallId: string;
  resultReference: string;
  artifactRevision: string;
  coverage: VerificationCoverage;
  status: VerificationReceiptStatus;
  termination: VerificationTermination;
  output: VerificationOutputEvidence;
  dispatchPhase: "settled" | "unknown";
  observedAt: string;
}

const LEGAL_TRANSITIONS: Readonly<
  Record<VerificationDispatchPhase, readonly VerificationDispatchPhase[]>
> = {
  queued: ["reading", "unknown"],
  reading: ["dispatched", "unknown"],
  dispatched: ["hook", "settled", "unknown"],
  hook: ["settled", "unknown"],
  settled: [],
  unknown: [],
};

export function isLegalVerificationDispatchTransition(
  from: VerificationDispatchPhase,
  to: VerificationDispatchPhase,
): boolean {
  return LEGAL_TRANSITIONS[from].includes(to);
}

export function verificationStatusForDispatchPhase(
  phase: VerificationDispatchPhase,
): VerificationCommandStatus {
  switch (phase) {
    case "queued":
      return "queued";
    case "reading":
    case "dispatched":
    case "hook":
      return "running";
    case "unknown":
      return "unknown";
    case "settled":
      throw new Error("A settled verification command requires a receipt.");
  }
}

export function isPassingVerificationReceipt(
  receipt: Pick<VerificationExecutionReceipt, "coverage" | "status" | "termination">,
): boolean {
  return (
    receipt.coverage === "covered" &&
    receipt.status === "passed" &&
    receipt.termination.kind === "exit" &&
    receipt.termination.exitCode === 0
  );
}
