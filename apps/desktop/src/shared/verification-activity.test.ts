import { describe, expect, it } from "vitest";
import type {
  VerificationCommand,
  VerificationExecutionReceipt,
  VerificationJob,
} from "./verification";
import {
  MAX_VERIFICATION_ACTIVITY_COMMAND_CHARS,
  MAX_VERIFICATION_ACTIVITY_LABEL_CHARS,
  MAX_VERIFICATION_ACTIVITY_SUMMARY_CHARS,
  verificationActivityView,
} from "./verification-activity";

const job: VerificationJob = {
  id: "job-1",
  goalId: "goal-1",
  sessionId: "session-1",
  runId: "run-1",
  planStepId: "step-1",
  goalRevision: 2,
  acceptanceContractSha256: "a".repeat(64),
  attempt: 1,
  artifactRevision: "artifact-1",
  createdAt: "2026-12-06T00:00:00.000Z",
};

const command: VerificationCommand = {
  id: "command-1",
  jobId: job.id,
  sessionId: job.sessionId,
  runId: job.runId,
  label: "L".repeat(MAX_VERIFICATION_ACTIVITY_LABEL_CHARS + 20),
  command: `pnpm test ${"x".repeat(MAX_VERIFICATION_ACTIVITY_COMMAND_CHARS + 20)}`,
  mandatory: true,
  coverage: "covered",
  toolCallId: "tool-call-1",
  resultReference: "result-1",
  dispatchPhase: "hook",
  status: "running",
  artifactRevision: job.artifactRevision,
  createdAt: "2026-12-06T00:00:01.000Z",
  updatedAt: "2026-12-06T00:00:02.000Z",
  revision: 4,
};

const receipt: VerificationExecutionReceipt = {
  id: "receipt-1",
  commandId: command.id,
  toolCallId: command.toolCallId,
  resultReference: command.resultReference,
  artifactRevision: command.artifactRevision,
  coverage: "covered",
  status: "passed",
  termination: { kind: "exit", exitCode: 0 },
  output: {
    stdoutDigest: "b".repeat(64),
    stderrDigest: null,
    summary: "S".repeat(MAX_VERIFICATION_ACTIVITY_SUMMARY_CHARS + 20),
    truncated: false,
  },
  dispatchPhase: "settled",
  observedAt: "2026-12-06T00:00:03.000Z",
};

describe("verification activity projection", () => {
  it("projects command and receipt evidence into bounded renderer fields", () => {
    const view = verificationActivityView(job, command, receipt);

    expect(view.commandId).toBe("command-1");
    expect(view.jobId).toBe("job-1");
    expect(view.label).toHaveLength(MAX_VERIFICATION_ACTIVITY_LABEL_CHARS);
    expect(view.commandPreview).toHaveLength(MAX_VERIFICATION_ACTIVITY_COMMAND_CHARS);
    expect(view.receipt).toMatchObject({
      id: "receipt-1",
      status: "passed",
      terminationKind: "exit",
      summaryTruncated: true,
    });
    expect(view.receipt?.summary).toHaveLength(MAX_VERIFICATION_ACTIVITY_SUMMARY_CHARS);
  });

  it("rejects a command or receipt from another verification job", () => {
    expect(() => verificationActivityView(job, { ...command, jobId: "job-2" }, receipt)).toThrow(
      "does not belong",
    );
    expect(() =>
      verificationActivityView(job, command, { ...receipt, commandId: "command-2" }),
    ).toThrow("does not belong");
  });
});
