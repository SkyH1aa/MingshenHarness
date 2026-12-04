import { createHash } from "node:crypto";
import type { Repository } from "../storage/repository";

export const READ_EVIDENCE_TOOLS = new Set([
  "read_file",
  "read_document",
  "list_files",
  "search_files",
  "glob_files",
  "code_index",
  "lsp",
  "office_document",
]);
export const LOCAL_EDIT_TOOLS = new Set([
  "write_file",
  "replace_in_file",
  "apply_patch",
  "delete_file",
  "create_document",
  "web_download",
]);
export function toolFingerprint(name: string, args: Record<string, unknown>): string {
  const stable = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(stable)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([key, item]) => [key, stable(item)]),
          )
        : value;
  return createHash("sha256")
    .update(name)
    .update(JSON.stringify(stable(args)))
    .digest("hex");
}
interface Confirmed {
  callId: string;
  fingerprint: string;
  output: string;
  isError: boolean;
}
interface Recovery {
  sessionId: string;
  confirmed: Confirmed[];
  recoveredFingerprints: Set<string>;
  uncertain: string[];
  evidence: string[];
  resolved: boolean;
  unrecognizedBarrier?: { value: unknown };
}

const MAX_INSPECTION_EVIDENCE = 100;
const MAX_INSPECTION_CALL_ID_LENGTH = 512;

export class ExecutionSafetyService {
  private readonly runs = new Map<string, Recovery>();
  constructor(private readonly repository: Repository) {}
  begin(sessionId: string, runId: string, resumePreviousExecution = false): void {
    const checkpoint = this.repository.getSetting(`workbench.checkpoint.${sessionId}`) as {
      state?: string;
      uncertainTools?: unknown;
    } | null;
    const prior = this.repository.getSetting(`workbench.ledger.${sessionId}`) as Confirmed[] | null;
    const barrierKey = `workbench.recovery.${sessionId}`;
    const barrier = this.repository.getSetting(barrierKey);
    const barrierPresent =
      barrier !== null && barrier !== undefined
        ? true
        : (this.repository.hasSetting?.(barrierKey) ?? false);
    const barrierRecord =
      barrier && typeof barrier === "object" && !Array.isArray(barrier)
        ? (barrier as Record<string, unknown>)
        : null;
    const barrierKeys = barrierRecord ? Object.keys(barrierRecord) : [];
    const emptyBarrier =
      !!barrierRecord &&
      (barrierKeys.length === 0 ||
        (barrierKeys.length === 1 &&
          barrierKeys[0] === "uncertain" &&
          Array.isArray(barrierRecord.uncertain) &&
          barrierRecord.uncertain.length === 0));
    const knownBarrier =
      !!barrierRecord &&
      barrierKeys.length === 1 &&
      barrierKeys[0] === "uncertain" &&
      Array.isArray(barrierRecord.uncertain) &&
      barrierRecord.uncertain.every((item) => typeof item === "string" && item.trim().length > 0);
    const hasBarrier = barrierPresent && !emptyBarrier;
    const recovering =
      hasBarrier || checkpoint?.state === "interrupted" || checkpoint?.state === "failed";
    const checkpointTools = checkpoint?.uncertainTools;
    const invalidCheckpointTools =
      recovering &&
      checkpointTools !== undefined &&
      (!Array.isArray(checkpointTools) ||
        checkpointTools.some(
          (tool: unknown) =>
            !tool ||
            typeof tool !== "object" ||
            typeof (tool as { callId?: unknown }).callId !== "string" ||
            !(tool as { callId: string }).callId.trim() ||
            !["pending", "executing"].includes(String((tool as { state?: unknown }).state)),
        ));
    const uncertain = [
      ...new Set([
        ...(Array.isArray(barrierRecord?.uncertain)
          ? barrierRecord.uncertain.filter(
              (item): item is string => typeof item === "string" && item.trim().length > 0,
            )
          : []),
        ...(recovering && Array.isArray(checkpointTools)
          ? checkpointTools.flatMap((tool: unknown) => {
              if (!tool || typeof tool !== "object") return [];
              const candidate = tool as { callId?: unknown; state?: unknown };
              return candidate.state === "executing" &&
                typeof candidate.callId === "string" &&
                candidate.callId.trim()
                ? [candidate.callId]
                : [];
            })
          : []),
        ...(invalidCheckpointTools ? ["unrecognized-checkpoint-tools"] : []),
      ]),
    ];
    const requiresInspection = uncertain.length > 0 || hasBarrier;
    const preserveConfirmed = requiresInspection || (resumePreviousExecution && recovering);
    this.runs.set(runId, {
      sessionId,
      confirmed: preserveConfirmed ? (prior ?? []) : [],
      recoveredFingerprints: new Set(
        preserveConfirmed ? (prior ?? []).map((item) => item.fingerprint) : [],
      ),
      uncertain,
      evidence: [],
      resolved: !requiresInspection,
      ...(barrierPresent && !emptyBarrier && !knownBarrier
        ? { unrecognizedBarrier: { value: barrier } }
        : {}),
    });
    if (uncertain.length && (!hasBarrier || knownBarrier))
      this.repository.setSetting(barrierKey, { uncertain });
    if (!preserveConfirmed) this.repository.setSetting(`workbench.ledger.${sessionId}`, []);
  }
  inspect(runId: string): Recovery | undefined {
    return this.runs.get(runId);
  }
  before(
    runId: string,
    name: string,
    args: Record<string, unknown>,
    mutating: boolean,
  ): { output: string; isError: boolean } | null {
    const state = this.runs.get(runId);
    if (!state || !mutating) return null;
    const fingerprint = toolFingerprint(name, args);
    const previous = state.recoveredFingerprints.has(fingerprint)
      ? state.confirmed.findLast((item) => item.fingerprint === fingerprint)
      : null;
    if (previous)
      return {
        output: `Confirmed operation ${previous.callId} ${previous.isError ? "ended with an error" : "was already completed"}. It was NOT replayed. Previous result:\n${previous.output}`,
        isError: previous.isError,
      };
    if (!state.resolved)
      return {
        output: `RECOVERY_INSPECTION_REQUIRED: ${state.uncertain.join(", ")}. Inspect real state with read tools, then call resolve_interrupted with those successful inspection call IDs. Side effects remain blocked.`,
        isError: true,
      };
    return null;
  }
  completed(
    sessionId: string,
    runId: string,
    callId: string,
    name: string,
    args: Record<string, unknown>,
    result: { output: string; isError: boolean },
    mutating: boolean,
    evidenceEligible = !mutating,
  ): void {
    const state = this.runs.get(runId);
    if (!state) return;
    if (
      !state.resolved &&
      !mutating &&
      evidenceEligible &&
      !result.isError &&
      callId.trim().length > 0 &&
      callId.length <= MAX_INSPECTION_CALL_ID_LENGTH &&
      (READ_EVIDENCE_TOOLS.has(name) || name.startsWith("mcp__")) &&
      !state.evidence.includes(callId)
    ) {
      state.evidence.push(callId);
      if (state.evidence.length > MAX_INSPECTION_EVIDENCE) state.evidence.shift();
    }
    if (mutating) {
      state.confirmed.push({
        callId,
        fingerprint: toolFingerprint(name, args),
        output: "See the confirmed tool result in the preserved conversation history.",
        isError: result.isError,
      });
      state.confirmed = state.confirmed.slice(-2000);
      this.repository.setSetting(`workbench.ledger.${sessionId}`, state.confirmed);
    }
  }
  canResolve(runId: string, evidence: string[]): boolean {
    const state = this.runs.get(runId);
    return Boolean(
      state &&
        !state.resolved &&
        evidence.length &&
        new Set(evidence).size === evidence.length &&
        evidence.every((id) => id.trim().length > 0 && state.evidence.includes(id)),
    );
  }
  inspectionEvidence(runId: string): string[] {
    const state = this.runs.get(runId);
    return state && !state.resolved ? [...state.evidence] : [];
  }
  markUncertain(runId: string, callId: string): void {
    const state = this.runs.get(runId);
    if (!state) return;
    if (state.uncertain.includes(callId)) return;
    state.uncertain = [...state.uncertain, callId];
    state.resolved = false;
    state.evidence = [];
    this.repository.setSetting(`workbench.recovery.${state.sessionId}`, {
      uncertain: state.uncertain,
      ...(state.unrecognizedBarrier
        ? { unrecognizedPreviousRecord: state.unrecognizedBarrier.value }
        : {}),
    });
  }
  resolve(runId: string, clearStored = true): void {
    const state = this.runs.get(runId);
    if (state) {
      state.resolved = true;
      state.uncertain = [];
      delete state.unrecognizedBarrier;
      if (clearStored) this.repository.removeSetting(`workbench.recovery.${state.sessionId}`);
    }
  }
  finish(runId: string): void {
    this.runs.delete(runId);
  }
}
