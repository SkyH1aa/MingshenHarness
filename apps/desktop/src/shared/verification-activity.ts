import type {
  VerificationCommand,
  VerificationCommandStatus,
  VerificationCoverage,
  VerificationDispatchPhase,
  VerificationExecutionReceipt,
  VerificationJob,
  VerificationReceiptStatus,
  VerificationTermination,
} from "./verification";

export const MAX_VERIFICATION_ACTIVITY_ID_CHARS = 240;
export const MAX_VERIFICATION_ACTIVITY_LABEL_CHARS = 256;
export const MAX_VERIFICATION_ACTIVITY_COMMAND_CHARS = 512;
export const MAX_VERIFICATION_ACTIVITY_SUMMARY_CHARS = 1_024;

export interface VerificationActivityReceiptView {
  id: string;
  status: VerificationReceiptStatus;
  coverage: VerificationCoverage;
  terminationKind: VerificationTermination["kind"];
  summary: string;
  summaryTruncated: boolean;
  observedAt: string;
}

/**
 * Renderer-safe projection of a verification command. The durable records remain
 * authoritative; this view only carries bounded data needed by the live timeline.
 */
export interface VerificationActivityView {
  commandId: string;
  jobId: string;
  label: string;
  commandPreview: string;
  mandatory: boolean;
  coverage: VerificationCoverage;
  dispatchPhase: VerificationDispatchPhase;
  status: VerificationCommandStatus;
  revision: number;
  updatedAt: string;
  receipt: VerificationActivityReceiptView | null;
}

function boundedText(value: string, maxChars: number): { text: string; truncated: boolean } {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length <= maxChars
    ? { text: normalized, truncated: false }
    : { text: normalized.slice(0, maxChars), truncated: true };
}

function boundedIdentity(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > MAX_VERIFICATION_ACTIVITY_ID_CHARS)
    throw new Error(`${name} must be a non-empty identifier of at most 240 characters.`);
  return normalized;
}

export function verificationActivityView(
  job: VerificationJob,
  command: VerificationCommand,
  receipt: VerificationExecutionReceipt | null,
): VerificationActivityView {
  if (
    command.jobId !== job.id ||
    command.sessionId !== job.sessionId ||
    command.runId !== job.runId
  )
    throw new Error("Verification command does not belong to the supplied job.");
  if (
    receipt &&
    (receipt.commandId !== command.id ||
      receipt.coverage !== command.coverage ||
      receipt.termination.kind === undefined)
  )
    throw new Error("Verification receipt does not belong to the supplied command.");

  const label = boundedText(command.label, MAX_VERIFICATION_ACTIVITY_LABEL_CHARS);
  const commandPreview = boundedText(command.command, MAX_VERIFICATION_ACTIVITY_COMMAND_CHARS);
  const summary = receipt
    ? boundedText(receipt.output.summary, MAX_VERIFICATION_ACTIVITY_SUMMARY_CHARS)
    : null;

  return {
    commandId: boundedIdentity(command.id, "command.id"),
    jobId: boundedIdentity(job.id, "job.id"),
    label: label.text,
    commandPreview: commandPreview.text,
    mandatory: command.mandatory,
    coverage: command.coverage,
    dispatchPhase: command.dispatchPhase,
    status: command.status,
    revision: command.revision,
    updatedAt: command.updatedAt,
    receipt: receipt
      ? {
          id: boundedIdentity(receipt.id, "receipt.id"),
          status: receipt.status,
          coverage: receipt.coverage,
          terminationKind: receipt.termination.kind,
          summary: summary?.text ?? "",
          summaryTruncated: Boolean(receipt.output.truncated || summary?.truncated),
          observedAt: receipt.observedAt,
        }
      : null,
  };
}
