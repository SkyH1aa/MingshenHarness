import { IPC_CHANNELS } from "../../shared/ipc";
import {
  isRunSettlementRecoveryPhase,
  type RunSettlementRecoveryListInput,
  type RunSettlementRecoveryPage,
  type RunSettlementRecoveryResolveInput,
  type RunSettlementRecoveryResult,
  type RunSettlementRecoveryRetryInput,
} from "../../shared/run-settlement-recovery";

type IpcHandle = (
  channel: string,
  listener: (event: unknown, ...args: unknown[]) => unknown,
) => void;

interface RunSettlementRecoveryIpcServices {
  runSettlementReconciliationService: {
    list(input?: RunSettlementRecoveryListInput): RunSettlementRecoveryPage;
    resolve(input: RunSettlementRecoveryResolveInput): RunSettlementRecoveryResult;
    retry(input: RunSettlementRecoveryRetryInput): RunSettlementRecoveryResult;
  };
}

function recoveryRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

function assertRecoveryKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown) throw new Error(`${label} contains an unsupported field: ${unknown}.`);
}

function recoveryString(value: unknown, field: string, maximum = 256): string {
  if (typeof value !== "string" || !value.trim() || value.length > maximum)
    throw new Error(`${field} must contain between 1 and ${maximum} characters.`);
  return value;
}

export function normalizeRunSettlementRecoveryListInput(
  value: unknown,
): RunSettlementRecoveryListInput {
  if (value === undefined) return {};
  const input = recoveryRecord(value, "Run settlement list input");
  assertRecoveryKeys(input, ["sessionId", "limit", "offset"], "Run settlement list input");
  const result: RunSettlementRecoveryListInput = {};
  if (input.sessionId !== undefined)
    result.sessionId = recoveryString(input.sessionId, "sessionId");
  if (input.limit !== undefined) {
    if (
      typeof input.limit !== "number" ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 100
    )
      throw new Error("limit must be a whole number from 1 to 100.");
    result.limit = input.limit;
  }
  if (input.offset !== undefined) {
    if (
      typeof input.offset !== "number" ||
      !Number.isSafeInteger(input.offset) ||
      input.offset < 0 ||
      input.offset > 1_000_000_000
    )
      throw new Error("offset must be a whole number from 0 to 1000000000.");
    result.offset = input.offset;
  }
  return result;
}

export function normalizeRunSettlementRecoveryResolveInput(
  value: unknown,
): RunSettlementRecoveryResolveInput {
  const input = recoveryRecord(value, "Run settlement recovery input");
  assertRecoveryKeys(
    input,
    ["runId", "expectedRevision", "observedPhase", "reason", "confirmed", "queueDispatchNotSent"],
    "Run settlement recovery input",
  );
  const runId = recoveryString(input.runId, "runId");
  if (
    typeof input.expectedRevision !== "number" ||
    !Number.isSafeInteger(input.expectedRevision) ||
    input.expectedRevision <= 0
  )
    throw new Error("expectedRevision must be a positive whole number.");
  if (!isRunSettlementRecoveryPhase(input.observedPhase))
    throw new Error("observedPhase is invalid.");
  if (
    typeof input.reason !== "string" ||
    input.reason.trim().length < 8 ||
    input.reason.trim().length > 1_024
  )
    throw new Error("reason must contain between 8 and 1024 characters after trimming.");
  if (input.confirmed !== true)
    throw new Error("Explicit confirmation is required for settlement recovery.");

  let queueDispatchNotSent: RunSettlementRecoveryResolveInput["queueDispatchNotSent"];
  if (input.queueDispatchNotSent !== undefined) {
    const dispatch = recoveryRecord(
      input.queueDispatchNotSent,
      "Queue dispatch not-sent confirmation",
    );
    assertRecoveryKeys(
      dispatch,
      ["itemId", "requestId", "confirmed"],
      "Queue dispatch not-sent confirmation",
    );
    if (dispatch.confirmed !== true)
      throw new Error("The queue dispatch not-sent confirmation must be explicit.");
    queueDispatchNotSent = {
      itemId: recoveryString(dispatch.itemId, "queueDispatchNotSent.itemId"),
      requestId: recoveryString(dispatch.requestId, "queueDispatchNotSent.requestId"),
      confirmed: true,
    };
  }

  return {
    runId,
    expectedRevision: input.expectedRevision,
    observedPhase: input.observedPhase,
    reason: input.reason,
    confirmed: true,
    ...(queueDispatchNotSent ? { queueDispatchNotSent } : {}),
  };
}

export function normalizeRunSettlementRecoveryRetryInput(
  value: unknown,
): RunSettlementRecoveryRetryInput {
  const input = recoveryRecord(value, "Run settlement automatic recovery input");
  assertRecoveryKeys(
    input,
    ["runId", "expectedRevision"],
    "Run settlement automatic recovery input",
  );
  if (
    typeof input.expectedRevision !== "number" ||
    !Number.isSafeInteger(input.expectedRevision) ||
    input.expectedRevision <= 0
  )
    throw new Error("expectedRevision must be a positive whole number.");
  return {
    runId: recoveryString(input.runId, "runId"),
    expectedRevision: input.expectedRevision,
  };
}

export function registerRunSettlementRecoveryIpc(
  handle: IpcHandle,
  requireServices: () => RunSettlementRecoveryIpcServices,
): void {
  handle(IPC_CHANNELS.runSettlementRecoveryList, (_event, input) =>
    requireServices().runSettlementReconciliationService.list(
      normalizeRunSettlementRecoveryListInput(input),
    ),
  );
  handle(IPC_CHANNELS.runSettlementRecoveryResolve, (_event, input) =>
    requireServices().runSettlementReconciliationService.resolve(
      normalizeRunSettlementRecoveryResolveInput(input),
    ),
  );
  handle(IPC_CHANNELS.runSettlementRecoveryRetry, (_event, input) =>
    requireServices().runSettlementReconciliationService.retry(
      normalizeRunSettlementRecoveryRetryInput(input),
    ),
  );
}
