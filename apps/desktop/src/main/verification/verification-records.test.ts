import { describe, expect, it } from "vitest";
import type {
  VerificationCommand,
  VerificationCoverage,
  VerificationExecutionReceipt,
  VerificationTermination,
} from "../../shared/verification";
import {
  InMemoryVerificationRecordStore,
  VerificationRecordError,
  VerificationRecordService,
  validateVerificationReceipt,
} from "./verification-records";

const NOW = "2026-12-05T12:00:00.000Z";
const STDOUT_DIGEST = "a".repeat(64);
const STDERR_DIGEST = "b".repeat(64);

function fixture(coverage: VerificationCoverage = "covered") {
  let generatedId = 0;
  const service = new VerificationRecordService(
    new InMemoryVerificationRecordStore(),
    () => new Date(NOW),
    () => `generated-${++generatedId}`,
  );
  const job = service.createJob({
    goalId: "goal-one",
    sessionId: "session-one",
    runId: "run-one",
    goalRevision: 1,
    acceptanceContractSha256: "c".repeat(64),
    attempt: 1,
    artifactRevision: "artifact-revision-7",
  });
  const command = service.addCommand({
    jobId: job.id,
    label: "Unit tests",
    command: "pnpm test",
    mandatory: true,
    coverage,
    toolCallId: "tool-call-one",
    resultReference: "tool-result:verification-one",
  });
  return { service, job, command };
}

function receipt(
  command: VerificationCommand,
  input: {
    status?: VerificationExecutionReceipt["status"];
    termination?: VerificationTermination;
    resultReference?: string;
    toolCallId?: string;
    artifactRevision?: string;
    coverage?: VerificationCoverage;
    dispatchPhase?: VerificationExecutionReceipt["dispatchPhase"];
  } = {},
): VerificationExecutionReceipt {
  return {
    id: "receipt-one",
    commandId: command.id,
    toolCallId: input.toolCallId ?? command.toolCallId,
    resultReference: input.resultReference ?? command.resultReference,
    artifactRevision: input.artifactRevision ?? command.artifactRevision,
    coverage: input.coverage ?? command.coverage,
    status: input.status ?? "passed",
    termination: input.termination ?? { kind: "exit", exitCode: 0 },
    output: {
      stdoutDigest: STDOUT_DIGEST,
      stderrDigest: STDERR_DIGEST,
      summary: "Focused verification passed.",
      truncated: false,
    },
    dispatchPhase: input.dispatchPhase ?? "settled",
    observedAt: NOW,
  };
}

function dispatch(command: VerificationCommand, service: VerificationRecordService) {
  const reading = service.transitionCommand(command.id, 1, "reading");
  return service.transitionCommand(reading.id, reading.revision, "dispatched");
}

describe("persistent verification records", () => {
  it("rejects a second job for the same Goal run and attempt", () => {
    const { service, job } = fixture();

    expect(() =>
      service.createJob({
        goalId: job.goalId,
        sessionId: job.sessionId,
        runId: job.runId,
        planStepId: "different-plan-step",
        goalRevision: job.goalRevision,
        acceptanceContractSha256: job.acceptanceContractSha256,
        attempt: job.attempt,
        artifactRevision: job.artifactRevision,
      }),
    ).toThrow("already exists for this Goal run and attempt");
  });

  it("binds commands to stable tool calls, result references and artifact revisions", () => {
    const { service, job, command } = fixture();
    expect(service.getJob(job.id)).toEqual(job);
    expect(command).toMatchObject({
      jobId: job.id,
      sessionId: job.sessionId,
      runId: job.runId,
      toolCallId: "tool-call-one",
      resultReference: "tool-result:verification-one",
      artifactRevision: "artifact-revision-7",
      coverage: "covered",
      mandatory: true,
      dispatchPhase: "queued",
      status: "queued",
      revision: 1,
    });
    expect(() =>
      service.addCommand({
        jobId: job.id,
        label: "Duplicate tool call",
        command: "pnpm lint",
        mandatory: false,
        coverage: "covered",
        toolCallId: "tool-call-one",
        resultReference: "tool-result:another",
      }),
    ).toThrow("already bound");
  });

  it("enforces phases and only passes a covered command after dispatch", () => {
    const { service, command } = fixture();
    expect(() => service.transitionCommand(command.id, 1, "dispatched")).toThrow(
      "Cannot move a verification command",
    );
    expect(() => service.transitionCommand(command.id, 1, "settled")).toThrow(
      "terminal verification phase requires a receipt",
    );
    expect(() =>
      service.finalizeCommand(command.id, {
        expectedRevision: 1,
        receipt: receipt(command),
      }),
    ).toThrow("A command can only pass after it has actually been dispatched.");

    const dispatched = dispatch(command, service);
    expect(dispatched).toMatchObject({
      dispatchPhase: "dispatched",
      status: "running",
      revision: 3,
    });
    const result = service.finalizeCommand(command.id, {
      expectedRevision: dispatched.revision,
      receipt: receipt(command),
    });
    expect(result).toMatchObject({
      status: "passed",
      dispatchPhase: "settled",
      toolCallId: command.toolCallId,
      resultReference: command.resultReference,
      artifactRevision: command.artifactRevision,
    });
    expect(service.getCommand(command.id)).toMatchObject({
      dispatchPhase: "settled",
      status: "passed",
      revision: 4,
    });
    expect(service.getReceipt(command.id)).toEqual(result);
  });

  it("rejects stale revisions, mismatched immutable identities and changed artifacts", () => {
    const { service, command } = fixture();
    const dispatched = dispatch(command, service);
    expect(() =>
      service.finalizeCommand(command.id, {
        expectedRevision: 2,
        receipt: receipt(command),
      }),
    ).toThrow("revision changed");

    for (const [changed, message] of [
      [receipt(command, { toolCallId: "other-tool-call" }), "tool call identity"],
      [receipt(command, { resultReference: "tool-result:other" }), "result reference"],
      [receipt(command, { artifactRevision: "artifact-revision-8" }), "different artifact"],
    ] as const) {
      expect(() => validateVerificationReceipt(dispatched, changed)).toThrow(message);
    }
    expect(service.getReceipt(command.id)).toBeNull();
    expect(service.getCommand(command.id)).toEqual(dispatched);
  });

  it("retains non-zero exit, signal and timeout outcomes as failed evidence", () => {
    for (const termination of [
      { kind: "exit", exitCode: 2 },
      { kind: "signal", signal: "SIGTERM" },
      { kind: "timeout", timeoutMs: 30_000 },
    ] satisfies VerificationTermination[]) {
      const { service, command } = fixture();
      const dispatched = dispatch(command, service);
      const result = service.finalizeCommand(command.id, {
        expectedRevision: dispatched.revision,
        receipt: receipt(command, { status: "failed", termination }),
      });
      expect(result.status).toBe("failed");
      expect(result.termination).toEqual(termination);
    }
  });

  it("rolls back a command transition when receipt identity cannot be committed", () => {
    const { service, job, command } = fixture();
    const second = service.addCommand({
      jobId: job.id,
      label: "Type check",
      command: "pnpm typecheck",
      mandatory: true,
      coverage: "covered",
      toolCallId: "tool-call-two",
      resultReference: "tool-result:verification-two",
    });
    const firstDispatched = dispatch(command, service);
    service.finalizeCommand(command.id, {
      expectedRevision: firstDispatched.revision,
      receipt: receipt(command),
    });
    const secondDispatched = dispatch(second, service);
    expect(() =>
      service.finalizeCommand(second.id, {
        expectedRevision: secondDispatched.revision,
        receipt: receipt(second, { toolCallId: second.toolCallId }),
      }),
    ).toThrow("receipt identity already exists");
    expect(service.getCommand(second.id)).toEqual(secondDispatched);
    expect(service.getReceipt(second.id)).toBeNull();
  });

  it("retains trusted termination in fail-closed unknown evidence and never retries", () => {
    const { service, command } = fixture();
    expect(() => service.transitionCommand(command.id, 1, "unknown")).toThrow(
      "terminal verification phase requires a receipt",
    );
    const reading = service.transitionCommand(command.id, 1, "reading");
    const result = service.finalizeCommand(command.id, {
      expectedRevision: reading.revision,
      receipt: receipt(command, {
        status: "unknown",
        termination: { kind: "exit", exitCode: 0 },
        dispatchPhase: "unknown",
      }),
    });
    expect(result).toMatchObject({ status: "unknown", dispatchPhase: "unknown" });
    expect(service.getCommand(command.id)).toMatchObject({
      status: "unknown",
      dispatchPhase: "unknown",
    });
    expect(() => service.transitionCommand(command.id, 3, "dispatched")).toThrow(
      "already terminal",
    );
  });

  it("atomically dispatches a command and derives receipt status from host evidence", () => {
    const { service, job } = fixture();
    const command = service.beginCommand({
      jobId: job.id,
      label: "Type check",
      command: "pnpm typecheck",
      mandatory: true,
      coverage: "covered",
      toolCallId: "tool-call-typecheck",
      resultReference: "tool-result-typecheck",
    });
    expect(command).toMatchObject({
      dispatchPhase: "dispatched",
      status: "running",
      revision: 3,
    });

    const receipt = service.settleCommand({
      commandId: command.id,
      expectedRevision: command.revision,
      receiptId: "receipt-typecheck",
      observedAt: NOW,
      termination: { kind: "exit", exitCode: 0 },
      output: {
        stdoutDigest: STDOUT_DIGEST,
        stderrDigest: STDERR_DIGEST,
        summary: "Typecheck passed.",
        truncated: false,
      },
      workspaceStable: true,
      result: {
        toolCallId: command.toolCallId,
        resultReference: command.resultReference,
        artifactRevision: command.artifactRevision,
        isError: false,
        running: false,
        cleanupUnconfirmed: false,
        commandExecutionSettled: true,
        status: "success",
        effect: "confirmed",
        validationStatus: "validated",
      },
    });
    expect(receipt).toMatchObject({
      status: "passed",
      dispatchPhase: "settled",
      termination: { kind: "exit", exitCode: 0 },
    });
  });

  it("keeps an exit-zero verification unknown when the workspace changed", () => {
    const { service, job } = fixture();
    const command = service.beginCommand({
      jobId: job.id,
      label: "Unit tests",
      command: "pnpm test",
      mandatory: true,
      coverage: "covered",
      toolCallId: "tool-call-tests",
      resultReference: "tool-result-tests",
    });
    const receipt = service.settleCommand({
      commandId: command.id,
      expectedRevision: command.revision,
      receiptId: "receipt-tests",
      observedAt: NOW,
      termination: { kind: "exit", exitCode: 0 },
      output: {
        stdoutDigest: STDOUT_DIGEST,
        stderrDigest: STDERR_DIGEST,
        summary: "Tests exited zero after modifying the workspace.",
        truncated: false,
      },
      workspaceStable: false,
      result: {
        toolCallId: command.toolCallId,
        resultReference: command.resultReference,
        artifactRevision: command.artifactRevision,
        isError: false,
        running: false,
        cleanupUnconfirmed: false,
        commandExecutionSettled: true,
        status: "success",
        effect: "confirmed",
        validationStatus: "validated",
      },
    });
    expect(receipt).toMatchObject({
      status: "unknown",
      dispatchPhase: "unknown",
      termination: { kind: "exit", exitCode: 0 },
    });
    expect(receipt.output.summary).toContain("workspace changed");
  });

  it("cannot promote not-covered or unsupported checks to passed", () => {
    for (const coverage of ["not-covered", "unsupported"] as const) {
      const { service, command } = fixture(coverage);
      expect(() =>
        service.finalizeCommand(command.id, {
          expectedRevision: 1,
          receipt: receipt(command, { status: "passed", dispatchPhase: "unknown" }),
        }),
      ).toThrow("must be terminal blocked/unknown evidence");
      const blocked = service.finalizeCommand(command.id, {
        expectedRevision: 1,
        receipt: receipt(command, {
          status: "blocked",
          termination: { kind: "unknown", reason: "Path is not covered by this runner." },
          dispatchPhase: "unknown",
        }),
      });
      expect(blocked).toMatchObject({
        coverage,
        status: "blocked",
        dispatchPhase: "unknown",
      });
      expect(service.getCommand(command.id)).toMatchObject({
        status: "blocked",
        dispatchPhase: "unknown",
      });
    }
  });

  it("links blocked and not-covered terminal receipts as non-passing evidence", () => {
    for (const coverage of ["not-covered", "unsupported"] as const) {
      const { service, job, command } = fixture(coverage);
      const receiptResult = service.finalizeCommand(command.id, {
        expectedRevision: command.revision,
        receipt: receipt(command, {
          status: "blocked",
          termination: { kind: "unknown", reason: "No supported check was available." },
          dispatchPhase: "unknown",
        }),
      });
      service.linkEvidence({
        jobId: job.id,
        receiptId: receiptResult.id,
        criterionId: "criterion-one",
        criterionRevision: 1,
        verdict: coverage === "not-covered" ? "not_covered" : "blocked",
        summary: "The verification path could not produce covered evidence.",
      });
      expect(service.getReceipt(command.id)).toEqual(receiptResult);
    }
  });

  it("rejects evidence links whose receipt belongs to another job", () => {
    const { service, job, command } = fixture("unsupported");
    const receiptResult = service.finalizeCommand(command.id, {
      expectedRevision: command.revision,
      receipt: receipt(command, {
        status: "blocked",
        termination: { kind: "unknown", reason: "Fixture verification gap." },
        dispatchPhase: "unknown",
      }),
    });
    const otherJob = service.createJob({
      goalId: job.goalId,
      sessionId: job.sessionId,
      runId: job.runId,
      goalRevision: job.goalRevision,
      acceptanceContractSha256: job.acceptanceContractSha256,
      attempt: job.attempt + 1,
      artifactRevision: job.artifactRevision,
    });

    expect(() =>
      service.linkEvidence({
        jobId: otherJob.id,
        receiptId: receiptResult.id,
        criterionId: "criterion-one",
        criterionRevision: 1,
        verdict: "blocked",
        summary: "The receipt belongs to the first verification job.",
      }),
    ).toThrow("persisted job and receipt");
  });

  it("returns typed validation errors for unsafe evidence", () => {
    const { service, command } = fixture();
    const dispatched = dispatch(command, service);
    const invalid = {
      ...receipt(command),
      output: {
        ...receipt(command).output,
        stdoutDigest: "not-a-digest",
      },
    };
    expect(() => validateVerificationReceipt(dispatched, invalid)).toThrow(VerificationRecordError);
  });
});
