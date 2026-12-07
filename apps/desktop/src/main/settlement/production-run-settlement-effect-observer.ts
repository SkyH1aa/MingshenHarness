import type { DatabaseSync } from "node:sqlite";
import type {
  RunSettlementEffectDomain,
  RunSettlementEffectObservation,
  RunSettlementEffectObserver,
} from "./run-settlement-service";

type Row = Record<string, unknown>;

export type ToolCleanupState = "clear" | "active" | "uncertain";

interface RuntimeAnchor {
  runId: string;
  sessionId: string;
  refs: string[];
  maxEventId: number;
  incompleteSettlement: boolean;
  firstEventRetained: boolean;
}

interface ToolCallEvidence {
  callId: string;
  name: string;
  argumentsText: string | null;
  refs: Set<string>;
  callEvents: number;
  results: ToolResultEvidence[];
}

interface ToolResultEvidence {
  ref: string;
  effect: string | null;
  status: string | null;
  outcome: Record<string, unknown> | null;
}

interface ActivityEvidence {
  activityId: string;
  refs: string[];
  runId: string;
  toolName: string;
  status: string;
  completedAt: string | null;
  filePath: string | null;
}

interface ToolEvidence {
  calls: Map<string, ToolCallEvidence>;
  activities: ActivityEvidence[];
  blocker: string | null;
}

interface ParsedTermination {
  kind: "exit" | "signal" | "timeout" | "cancelled" | "unknown";
  exitCode?: number;
  signal?: string;
  timeoutMs?: number;
  reason?: string;
}

const PROCESS_TOOL_NAMES = new Set(["run_command", "exec_command", "write_stdin"]);
const TEAM_DISPATCH_TOOL_NAMES = new Set(["spawn_subagent", "coordinate_agents"]);
const OFFICE_TOOL_NAMES = new Set(["office_document", "create_document"]);
const OFFICE_PATH_TOOL_NAMES = new Set([
  "write_file",
  "replace_in_file",
  "delete_file",
  "apply_patch",
  "run_command",
  "exec_command",
]);
const OFFICE_ARTIFACT_PATTERN = /\.(?:docx|xlsx|pptx|pdf)(?:\b|$)/i;
const TERMINAL_TOOL_EFFECTS = new Set(["none", "confirmed"]);
const TOOL_RESULT_STATUSES = new Set([
  "success",
  "partial",
  "failed",
  "denied",
  "cancelled",
  "unverified",
]);
const TERMINAL_OFFICE_STATUSES = new Set(["verified", "partial", "unverified", "blocked", "stale"]);
const TERMINAL_VERIFICATION_JOB_STATUSES = new Set([
  "passed",
  "failed",
  "blocked",
  "cancelled",
  "unknown",
]);
const TERMINAL_VERIFICATION_EXIT_STATUSES = new Set([
  "exited",
  "signalled",
  "timed_out",
  "cancelled",
  "unknown",
]);
const TERMINAL_VERIFICATION_RECEIPT_STATUSES = new Set(["passed", "failed", "blocked"]);
const VERIFICATION_COVERAGES = new Set(["covered", "not-covered", "unsupported"]);
const TERMINAL_TEAM_STATES = new Set(["settled", "failed", "cancelled"]);
const TERMINAL_CLAIM_STATUSES = new Set(["completed", "released"]);

function objectValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function arrayValue(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null;
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function timestampValue(value: unknown): string | null {
  const normalized = textValue(value);
  if (!normalized || !Number.isFinite(Date.parse(normalized))) return null;
  return normalized;
}

function parseTermination(value: unknown): ParsedTermination | null {
  const termination = objectValue(value);
  const kind = textValue(termination?.kind);
  if (!termination || !kind) return null;
  switch (kind) {
    case "exit": {
      const exitCode = termination.exitCode;
      return Number.isSafeInteger(exitCode) && Number(exitCode) >= 0
        ? { kind, exitCode: Number(exitCode) }
        : null;
    }
    case "signal": {
      const signal = textValue(termination.signal);
      return signal ? { kind, signal } : null;
    }
    case "timeout": {
      const timeoutMs = termination.timeoutMs;
      return Number.isSafeInteger(timeoutMs) && Number(timeoutMs) > 0
        ? { kind, timeoutMs: Number(timeoutMs) }
        : null;
    }
    case "cancelled":
    case "unknown": {
      const reason = textValue(termination.reason);
      return reason ? { kind, reason } : null;
    }
    default:
      return null;
  }
}

function processTerminationEvidence(outcome: Record<string, unknown> | null): {
  terminations: ParsedTermination[];
  issue: string | null;
} {
  if (!outcome) return { terminations: [], issue: "the normalized outcome is missing" };
  const evidence = arrayValue(outcome.evidence);
  if (!evidence) return { terminations: [], issue: "the normalized evidence list is missing" };
  const terminations: ParsedTermination[] = [];
  for (const value of evidence) {
    const entry = objectValue(value);
    if (!entry || !textValue(entry.kind))
      return { terminations: [], issue: "the normalized evidence contains an invalid entry" };
    if (entry.kind !== "process-termination") continue;
    const termination = parseTermination(entry.commandTermination);
    if (!termination)
      return { terminations: [], issue: "the process termination evidence is malformed" };
    terminations.push(termination);
  }
  if (outcome.commandTermination !== undefined) {
    const termination = parseTermination(outcome.commandTermination);
    if (!termination)
      return { terminations: [], issue: "the top-level process termination is malformed" };
    terminations.push(termination);
  }
  const unique = new Map(terminations.map((entry) => [JSON.stringify(entry), entry]));
  if (unique.size > 1)
    return { terminations: [], issue: "the process has conflicting termination evidence" };
  return { terminations: [...unique.values()], issue: null };
}

function processSessionEvidence(outcome: Record<string, unknown> | null): {
  session: { id: string; running: boolean } | null;
  issue: string | null;
} {
  if (!outcome) return { session: null, issue: "the normalized outcome is missing" };
  const evidence = arrayValue(outcome.evidence);
  if (!evidence) return { session: null, issue: "the normalized evidence list is missing" };
  let session: { id: string; running: boolean } | null = null;
  for (const value of evidence) {
    const entry = objectValue(value);
    if (entry?.kind !== "process-session") continue;
    if (session) return { session: null, issue: "multiple process-session receipts were found" };
    const receipt = objectValue(entry.processSession);
    const id = textValue(receipt?.id);
    if (!id || typeof receipt?.running !== "boolean")
      return { session: null, issue: "the process-session receipt is malformed" };
    session = { id, running: receipt.running };
  }
  return { session, issue: null };
}

function callArgumentValues(call: ToolCallEvidence): unknown {
  const normalized = call.argumentsText?.trim();
  if (!normalized) return null;
  return parseJson(normalized);
}

function containsOfficeArtifactPath(value: unknown): boolean {
  if (typeof value === "string") {
    if (OFFICE_ARTIFACT_PATTERN.test(value)) return true;
    const parsed = parseJson(value);
    return parsed === null ? false : containsOfficeArtifactPath(parsed);
  }
  if (Array.isArray(value)) return value.some(containsOfficeArtifactPath);
  const object = objectValue(value);
  return object ? Object.values(object).some(containsOfficeArtifactPath) : false;
}

function callMayEnterOffice(call: ToolCallEvidence): boolean {
  if (OFFICE_TOOL_NAMES.has(call.name)) return true;
  return (
    OFFICE_PATH_TOOL_NAMES.has(call.name) && containsOfficeArtifactPath(callArgumentValues(call))
  );
}

function toolResultIssue(result: ToolResultEvidence): string | null {
  if (!result.outcome) return "the normalized outcome is missing";
  if (!result.status || !TOOL_RESULT_STATUSES.has(result.status))
    return `the outcome status is ${result.status ?? "missing"}`;
  if (!result.effect || !TERMINAL_TOOL_EFFECTS.has(result.effect))
    return `the effect is ${result.effect ?? "missing"}`;
  return null;
}

function blocked(blocker: string, refs: readonly string[] = []): RunSettlementEffectObservation {
  return { state: "blocked", blocker, refs };
}

/**
 * Reads the durable effect receipts written by the production chat, Office,
 * verification, team and plan-claim paths. A run row plus its event boundary is
 * the positive proof used for a genuinely untouched domain.
 */
export class ProductionRunSettlementEffectObserver implements RunSettlementEffectObserver {
  constructor(
    private readonly database: DatabaseSync,
    private readonly dependencies: {
      runCleanupState: (runId: string) => ToolCleanupState;
    },
  ) {}

  observe(runId: string, domain: RunSettlementEffectDomain): RunSettlementEffectObservation {
    try {
      const anchor = this.runtimeAnchor(runId);
      if (!anchor) return blocked(`Runtime run ${runId} has no durable settlement anchor.`);
      if (anchor.incompleteSettlement && !anchor.firstEventRetained)
        return blocked(
          `Runtime run ${runId} has an incomplete settlement but its first event is no longer retained.`,
          anchor.refs,
        );
      const oversized = this.oversizedEventOmission(anchor.runId);
      if (oversized) return blocked(oversized, anchor.refs);
      switch (domain) {
        case "tools":
          return this.observeTools(anchor);
        case "processes":
          return this.observeProcesses(anchor);
        case "office":
          return this.observeOffice(anchor);
        case "verification":
          return this.observeVerification(anchor);
        case "team":
          return this.observeTeam(anchor);
        case "claims":
          return this.observeClaims(anchor);
      }
    } catch (error) {
      return blocked(
        `Durable ${domain} settlement evidence could not be inspected: ${
          error instanceof Error ? error.message : String(error)
        }`,
        [`runtime-run:${runId}`],
      );
    }
  }

  private runtimeAnchor(runId: string): RuntimeAnchor | null {
    const run = this.database
      .prepare(
        `select id, session_id, updated_at
         from runtime_runs where id = ?`,
      )
      .get(runId) as Row | undefined;
    if (!run) return null;
    const accepted = this.database
      .prepare("select id from accepted_turns where run_id = ? limit 1")
      .get(runId) as Row | undefined;
    const hasSettlements = Boolean(
      this.database
        .prepare(
          "select 1 as found from sqlite_master where type = 'table' and name = 'run_settlements'",
        )
        .get(),
    );
    const settlement = hasSettlements
      ? (this.database
          .prepare(
            `select phase, reconciliation_state
             from run_settlements where run_id = ?`,
          )
          .get(runId) as Row | undefined)
      : undefined;
    const firstEvent = this.database
      .prepare(
        `select event_id, seq, type
         from runtime_events where run_id = ? order by event_id limit 1`,
      )
      .get(runId) as Row | undefined;
    const lastEvent = this.database
      .prepare("select coalesce(max(event_id), 0) as event_id from runtime_events where run_id = ?")
      .get(runId) as Row;
    const refs = [`runtime-run:${runId}:${String(run.updated_at)}`];
    if (accepted) refs.push(`accepted-turn:${String(accepted.id)}`);
    if (firstEvent)
      refs.push(`runtime-event-start:${String(firstEvent.event_id)}:${String(firstEvent.type)}`);
    const maxEventId = Number(lastEvent.event_id ?? 0);
    refs.push(`runtime-event-boundary:${runId}:${maxEventId}`);
    return {
      runId,
      sessionId: String(run.session_id),
      refs,
      maxEventId,
      incompleteSettlement: Boolean(
        settlement &&
          (textValue(settlement.phase) !== "queue_settled" ||
            textValue(settlement.reconciliation_state) !== "settled"),
      ),
      firstEventRetained: Boolean(firstEvent && Number(firstEvent.seq) === 1),
    };
  }

  private oversizedEventOmission(runId: string): string | null {
    const row = this.database
      .prepare(
        `select event_id
         from runtime_events
         where run_id = ?
           and type = 'runtime.status'
           and instr(payload_json, 'OVERSIZED_EVENT_OMITTED:') > 0
         order by event_id
         limit 1`,
      )
      .get(runId) as Row | undefined;
    return row
      ? `OVERSIZED_EVENT_OMITTED: runtime event ${String(row.event_id)} omits content that may contain a tool call; settlement cannot infer that no process or file effect was present.`
      : null;
  }

  private toolEvidence(anchor: RuntimeAnchor): ToolEvidence {
    const calls = new Map<string, ToolCallEvidence>();
    const activities = new Map<string, ActivityEvidence>();
    let blocker: string | null = null;
    const rows = this.database
      .prepare(
        `select event_id, type, payload_json
         from runtime_events
         where run_id = ? and type in ('assistant_message', 'activity')
         order by event_id`,
      )
      .all(anchor.runId) as Row[];
    for (const row of rows) {
      const payload = objectValue(parseJson(row.payload_json));
      if (!payload) {
        blocker ??= `Runtime event ${String(row.event_id)} contains unreadable tool evidence.`;
        continue;
      }
      if (row.type === "activity") {
        const activity = objectValue(payload.activity);
        const activityId = textValue(activity?.id);
        const activitySessionId = textValue(activity?.sessionId);
        const toolName = textValue(activity?.toolName);
        const runId = textValue(activity?.runId);
        const status = textValue(activity?.status);
        const completedAt = activity?.completedAt == null ? null : textValue(activity.completedAt);
        const fileChange = objectValue(activity?.fileChange);
        const filePath = textValue(fileChange?.path);
        const envelopeRunId = textValue(payload.runId);
        const envelopeSessionId = textValue(payload.sessionId);
        if (
          !activity ||
          !activityId ||
          !toolName ||
          activitySessionId !== anchor.sessionId ||
          runId !== anchor.runId ||
          (envelopeRunId !== null && envelopeRunId !== anchor.runId) ||
          (envelopeSessionId !== null && envelopeSessionId !== anchor.sessionId) ||
          !status ||
          !["running", "completed", "failed"].includes(status) ||
          (activity.completedAt != null && !completedAt) ||
          (activity.fileChange != null && (!fileChange || !filePath))
        ) {
          blocker ??= `Runtime event ${String(row.event_id)} contains an invalid activity receipt.`;
          continue;
        }
        const ref = `runtime-event:${String(row.event_id)}:activity:${toolName}`;
        const existing = activities.get(activityId);
        if (existing) {
          if (existing.runId !== runId || existing.toolName !== toolName) {
            blocker ??= `Activity ${activityId} changed its run or tool identity.`;
            continue;
          }
          if (
            existing.status !== "running" &&
            (status === "running" || status !== existing.status)
          ) {
            blocker ??= `Activity ${activityId} changed terminal state from ${existing.status} to ${status}.`;
            continue;
          }
          existing.refs.push(ref);
          existing.status = status;
          existing.completedAt = completedAt;
          existing.filePath = filePath ?? existing.filePath;
          continue;
        }
        activities.set(activityId, {
          activityId,
          refs: [ref],
          runId,
          toolName,
          status,
          completedAt,
          filePath,
        });
        continue;
      }

      const message = objectValue(payload.message);
      const parts = arrayValue(message?.parts);
      const messageRole = textValue(message?.role);
      const validToolResultMessage =
        messageRole === "tool" &&
        parts !== null &&
        parts.length > 0 &&
        parts.every((part) => objectValue(part)?.type === "tool_result");
      if (
        !message ||
        !parts ||
        textValue(payload.runId) !== anchor.runId ||
        textValue(payload.sessionId) !== anchor.sessionId ||
        textValue(message.sessionId) !== anchor.sessionId ||
        (messageRole !== "assistant" && !validToolResultMessage)
      ) {
        blocker ??= `Runtime event ${String(row.event_id)} contains an invalid assistant message.`;
        continue;
      }
      for (const value of parts) {
        const part = objectValue(value);
        if (!part) {
          blocker ??= `Runtime event ${String(row.event_id)} contains an invalid message part.`;
          continue;
        }
        if (part.type === "tool_call") {
          if (messageRole !== "assistant") {
            blocker ??= `Runtime event ${String(row.event_id)} contains a tool call outside an assistant message.`;
            continue;
          }
          const callId = textValue(part.callId);
          const name = textValue(part.name);
          const argumentsText = textValue(part.arguments);
          const status = textValue(part.status);
          if (
            !callId ||
            !name ||
            !argumentsText ||
            !status ||
            !["pending", "running", "completed", "failed", "denied"].includes(status)
          ) {
            blocker ??= `Runtime event ${String(row.event_id)} contains an invalid tool call.`;
            continue;
          }
          const call = calls.get(callId) ?? {
            callId,
            name,
            argumentsText,
            refs: new Set<string>(),
            callEvents: 0,
            results: [],
          };
          if (call.name !== name) {
            blocker ??= `Tool call ${callId} changed names in durable evidence.`;
            continue;
          }
          if (call.argumentsText !== null && call.argumentsText !== argumentsText) {
            blocker ??= `Tool call ${callId} changed arguments in durable evidence.`;
            continue;
          }
          call.argumentsText = argumentsText;
          call.callEvents += 1;
          call.refs.add(`runtime-event:${String(row.event_id)}:tool-call:${callId}`);
          calls.set(callId, call);
        } else if (part.type === "tool_result") {
          if (messageRole !== "tool") {
            blocker ??= `Runtime event ${String(row.event_id)} contains a tool result outside a tool message.`;
            continue;
          }
          const callId = textValue(part.callId);
          if (!callId) {
            blocker ??= `Runtime event ${String(row.event_id)} contains an invalid tool result.`;
            continue;
          }
          const call = calls.get(callId) ?? {
            callId,
            name: "",
            argumentsText: null,
            refs: new Set<string>(),
            callEvents: 0,
            results: [],
          };
          const outcome = objectValue(part.outcome);
          const effect = textValue(outcome?.effect);
          const status = textValue(outcome?.status);
          if (typeof part.isError !== "boolean") {
            blocker ??= `Tool result ${callId} has no durable error state.`;
          }
          call.results.push({
            ref: `runtime-event:${String(row.event_id)}:tool-result:${callId}`,
            effect,
            status,
            outcome,
          });
          calls.set(callId, call);
        }
      }
    }
    return { calls, activities: [...activities.values()], blocker };
  }

  private observeTools(anchor: RuntimeAnchor): RunSettlementEffectObservation {
    const evidence = this.toolEvidence(anchor);
    if (evidence.blocker) return blocked(evidence.blocker, anchor.refs);
    const hasOutbox = this.database
      .prepare(
        "select 1 as found from sqlite_master where type = 'table' and name = 'chat_tool_dispatch_v1'",
      )
      .get() as Row | undefined;
    const outbox = hasOutbox
      ? (this.database
          .prepare(
            "select call_id, phase from chat_tool_dispatch_v1 where run_id = ? order by call_id",
          )
          .all(anchor.runId) as Row[])
      : [];
    if (outbox.length > 0)
      return blocked(
        `Tool dispatch receipts remain unsettled: ${outbox
          .map((row) => `${String(row.call_id)}=${String(row.phase)}`)
          .join(", ")}`,
        anchor.refs,
      );

    const refs = new Set(anchor.refs);
    if (evidence.calls.size === 0) {
      if (evidence.activities.length > 0)
        return blocked(
          `Tool activity exists without durable call and result evidence: ${evidence.activities
            .map((activity) => activity.toolName)
            .join(", ")}`,
          evidence.activities.flatMap((activity) => activity.refs),
        );
      return {
        state: "unused",
        refs: [...refs, `domain-scan:tools:${anchor.maxEventId}`],
      };
    }

    for (const call of evidence.calls.values()) {
      if (!call.name)
        return blocked(`Tool result ${call.callId} has no durable tool call.`, anchor.refs);
      for (const ref of call.refs) refs.add(ref);
      if (call.callEvents !== 1)
        return blocked(
          `Tool call ${call.callId} has ${call.callEvents} durable call events; exactly one is required.`,
          [...call.refs],
        );
      if (call.results.length !== 1)
        return blocked(
          `Tool call ${call.callId} has ${call.results.length} durable results; exactly one is required.`,
          [...call.refs],
        );
      const result = call.results[0];
      if (!result)
        return blocked(`Tool call ${call.callId} has no durable result.`, [...call.refs]);
      refs.add(result.ref);
      const issue = toolResultIssue(result);
      if (issue)
        return blocked(`Tool call ${call.callId} has invalid settlement evidence: ${issue}.`, [
          result.ref,
        ]);
    }
    for (const activity of evidence.activities) {
      if (activity.status === "running" || !activity.completedAt)
        return blocked(
          `Tool activity ${activity.toolName} has no terminal completion evidence.`,
          activity.refs,
        );
      for (const ref of activity.refs) refs.add(ref);
    }
    return { state: "settled", refs: [...refs] };
  }

  private observeProcesses(anchor: RuntimeAnchor): RunSettlementEffectObservation {
    const evidence = this.toolEvidence(anchor);
    if (evidence.blocker) return blocked(evidence.blocker, anchor.refs);
    let cleanup: ToolCleanupState;
    try {
      cleanup = this.dependencies.runCleanupState(anchor.runId);
    } catch (error) {
      return blocked(
        `Process cleanup state is unavailable: ${error instanceof Error ? error.message : String(error)}`,
        anchor.refs,
      );
    }
    if (cleanup !== "clear")
      return blocked(`Process cleanup state is ${cleanup}.`, [
        ...anchor.refs,
        `process-cleanup:${anchor.runId}:${cleanup}`,
      ]);

    const processCalls = [...evidence.calls.values()].filter((call) =>
      PROCESS_TOOL_NAMES.has(call.name),
    );
    const refs = new Set(anchor.refs);
    const sessions = new Map<string, { terminalObservations: number; resultRefs: string[] }>();
    for (const call of processCalls) {
      if (!call.name)
        return blocked(`Process result ${call.callId} has no durable process call.`, anchor.refs);
      for (const ref of call.refs) refs.add(ref);
      if (call.callEvents !== 1)
        return blocked(
          `Process call ${call.callId} has ${call.callEvents} durable call events; exactly one is required.`,
          [...call.refs],
        );
      if (call.results.length !== 1)
        return blocked(
          `Process call ${call.callId} has ${call.results.length} durable results; exactly one is required.`,
          [...call.refs],
        );
      const result = call.results[0];
      if (!result) return blocked(`Process call ${call.callId} has no durable result.`);
      refs.add(result.ref);
      const issue = toolResultIssue(result);
      if (issue)
        return blocked(`Process call ${call.callId} has invalid settlement evidence: ${issue}.`, [
          result.ref,
        ]);
      const validation = objectValue(result.outcome?.validation);
      if (
        textValue(validation?.status) !== "validated" ||
        textValue(validation?.source) !== "builtin"
      )
        return blocked(`Process call ${call.callId} lacks trusted built-in validation.`, [
          result.ref,
        ]);
      const terminalStatus = result.status === "success" || result.status === "failed";
      const safeNoEffect =
        result.effect === "none" && (result.status === "denied" || result.status === "cancelled");
      if (!terminalStatus && !safeNoEffect && result.status !== "partial")
        return blocked(
          `Process call ${call.callId} ended with nonterminal status ${result.status ?? "missing"}.`,
          [result.ref],
        );
      const sessionEvidence = processSessionEvidence(result.outcome);
      if (sessionEvidence.issue)
        return blocked(
          `Process call ${call.callId} has invalid session evidence: ${sessionEvidence.issue}.`,
          [result.ref],
        );
      const terminationEvidence = processTerminationEvidence(result.outcome);
      if (terminationEvidence.issue)
        return blocked(
          `Process call ${call.callId} has invalid termination evidence: ${terminationEvidence.issue}.`,
          [result.ref],
        );
      const session = sessionEvidence.session;
      if (!session) {
        if (result.effect === "none") {
          if (!terminalStatus && !safeNoEffect)
            return blocked(`Process call ${call.callId} has no durable session identity.`, [
              result.ref,
            ]);
          continue;
        }
        if (call.name !== "run_command")
          return blocked(
            `Process call ${call.callId} has no durable session identity for correlated polling.`,
            [result.ref],
          );
        if (
          !terminalStatus ||
          result.effect !== "confirmed" ||
          terminationEvidence.terminations.length !== 1
        )
          return blocked(
            `Direct process call ${call.callId} has no single structured termination receipt.`,
            [result.ref],
          );
        const termination = terminationEvidence.terminations[0];
        if (!termination || termination.kind === "unknown")
          return blocked(
            `Direct process call ${call.callId} termination is ${termination?.kind ?? "missing"}.`,
            [result.ref],
          );
        refs.add(`process-call:${call.callId}:terminal`);
        continue;
      }

      refs.add(`process-session:${session.id}:${session.running ? "running" : "terminal"}`);
      const sessionState = sessions.get(session.id) ?? {
        terminalObservations: 0,
        resultRefs: [],
      };
      sessionState.resultRefs.push(result.ref);
      if (sessionState.terminalObservations > 0)
        return blocked(
          `Process session ${session.id} has evidence after its terminal observation.`,
          [result.ref],
        );
      if (session.running) {
        if (
          result.status !== "partial" ||
          result.effect !== "confirmed" ||
          terminationEvidence.terminations.length !== 0
        )
          return blocked(
            `Running process session ${session.id} has contradictory terminal evidence.`,
            [result.ref],
          );
        sessions.set(session.id, sessionState);
        continue;
      }
      if (
        !terminalStatus ||
        result.effect !== "confirmed" ||
        terminationEvidence.terminations.length !== 1
      )
        return blocked(
          `Process session ${session.id} has no single durable terminal observation.`,
          [result.ref],
        );
      const termination = terminationEvidence.terminations[0];
      if (!termination || termination.kind === "unknown")
        return blocked(
          `Process session ${session.id} termination is ${termination?.kind ?? "missing"}.`,
          [result.ref],
        );
      sessionState.terminalObservations += 1;
      sessions.set(session.id, sessionState);
    }
    for (const [sessionId, session] of sessions) {
      if (session.terminalObservations !== 1)
        return blocked(
          `Process session ${sessionId} has ${session.terminalObservations} durable terminal observations; exactly one is required.`,
          session.resultRefs,
        );
    }
    return {
      state: processCalls.length > 0 ? "settled" : "unused",
      refs: [
        ...refs,
        `process-cleanup:${anchor.runId}:clear`,
        `domain-scan:processes:${anchor.maxEventId}`,
      ],
    };
  }

  private observeOffice(anchor: RuntimeAnchor): RunSettlementEffectObservation {
    const toolEvidence = this.toolEvidence(anchor);
    if (toolEvidence.blocker) return blocked(toolEvidence.blocker, anchor.refs);
    const rows = this.database
      .prepare(
        `select id, receipt_json, pending_batch_json
         from office_deliveries where run_id = ? order by created_at, id`,
      )
      .all(anchor.runId) as Row[];
    const events = this.database
      .prepare(
        `select event_id from runtime_events
         where run_id = ? and type = 'office_delivery_updated' order by event_id`,
      )
      .all(anchor.runId) as Row[];
    const officeCalls = [...toolEvidence.calls.values()].filter(callMayEnterOffice);
    const officeActivities = toolEvidence.activities.filter(
      (activity) => activity.filePath !== null && OFFICE_ARTIFACT_PATTERN.test(activity.filePath),
    );
    const evidenceRefs = new Set<string>(anchor.refs);
    for (const call of officeCalls) {
      for (const ref of call.refs) evidenceRefs.add(ref);
      for (const result of call.results) evidenceRefs.add(result.ref);
    }
    for (const activity of officeActivities) for (const ref of activity.refs) evidenceRefs.add(ref);
    for (const event of events) evidenceRefs.add(`runtime-event:${String(event.event_id)}`);

    if (rows.length === 0) {
      if (events.length > 0)
        return blocked("Office delivery events exist without a durable delivery receipt.", [
          ...evidenceRefs,
        ]);
      const runningOfficeActivity = officeActivities.find(
        (activity) => activity.status === "running" || !activity.completedAt,
      );
      if (runningOfficeActivity)
        return blocked(
          `Office activity ${runningOfficeActivity.toolName} has no terminal completion evidence.`,
          runningOfficeActivity.refs,
        );
      for (const call of officeCalls) {
        if (call.callEvents !== 1 || call.results.length !== 1)
          return blocked(
            `Office-capable tool call ${call.callId} lacks exactly one durable call and result.`,
            [...call.refs, ...call.results.map((result) => result.ref)],
          );
        const result = call.results[0];
        if (!result) return blocked(`Office-capable tool call ${call.callId} has no result.`);
        const issue = toolResultIssue(result);
        if (issue)
          return blocked(
            `Office-capable tool call ${call.callId} has invalid settlement evidence: ${issue}.`,
            [result.ref],
          );
        if (result.effect === "confirmed")
          return blocked(
            `Office-capable tool call ${call.callId} has a confirmed effect without a delivery receipt.`,
            [result.ref],
          );
      }
      const hadOfficeAttempt = officeCalls.length > 0 || officeActivities.length > 0;
      return {
        state: hadOfficeAttempt ? "settled" : "unused",
        refs: [...evidenceRefs, `domain-scan:office:${anchor.maxEventId}`],
      };
    }

    const refs = [...evidenceRefs];
    for (const row of rows) {
      const receipt = objectValue(parseJson(row.receipt_json));
      const status = textValue(receipt?.status);
      const ref = `office-delivery:${String(row.id)}`;
      refs.push(ref);
      if (!receipt || textValue(receipt.id) !== String(row.id))
        return blocked(`Office delivery ${String(row.id)} has an unreadable receipt.`, [ref]);
      if (
        textValue(receipt.sessionId) !== anchor.sessionId ||
        textValue(receipt.runId) !== anchor.runId
      )
        return blocked(`Office delivery ${String(row.id)} belongs to another run.`, [ref]);
      if (!status || !TERMINAL_OFFICE_STATUSES.has(status))
        return blocked(`Office delivery ${String(row.id)} has an invalid status.`, [ref]);
      if (!timestampValue(receipt.checkedAt))
        return blocked(`Office delivery ${String(row.id)} has not completed a check.`, [ref]);
      if (!objectValue(receipt.stages) || !objectValue(receipt.visual))
        return blocked(`Office delivery ${String(row.id)} has incomplete stage evidence.`, [ref]);
      if (row.pending_batch_json != null) {
        const pending = parseJson(row.pending_batch_json);
        if (pending === null && String(row.pending_batch_json).trim() !== "null")
          return blocked(`Office delivery ${String(row.id)} has unreadable pending work.`, [ref]);
        if (pending !== null)
          return blocked(`Office delivery ${String(row.id)} still has a pending visual batch.`, [
            ref,
          ]);
      }
      if (status === "verified") {
        const stages = objectValue(receipt.stages);
        if (
          ["package", "structure", "render", "visual"].some(
            (stage) => textValue(stages?.[stage]) !== "verified",
          )
        )
          return blocked(`Verified Office delivery ${String(row.id)} has incomplete stages.`, [
            ref,
          ]);
      }
    }
    return { state: "settled", refs };
  }

  private observeVerification(anchor: RuntimeAnchor): RunSettlementEffectObservation {
    const jobs = this.database
      .prepare(
        `select id, status from verification_jobs
         where parent_run_id = ? order by created_at, id`,
      )
      .all(anchor.runId) as Row[];
    if (jobs.length === 0) {
      const events = this.database
        .prepare(
          `select event_id from runtime_events
           where run_id = ? and type = 'verification_updated' order by event_id`,
        )
        .all(anchor.runId) as Row[];
      const goalLinks = this.database
        .prepare(
          `select id, goal_id from goal_run_links
           where runtime_run_id = ? order by created_at, id`,
        )
        .all(anchor.runId) as Row[];
      if (events.length > 0)
        return blocked("Verification events exist without a durable verification job.", [
          ...anchor.refs,
          ...events.map((row) => `runtime-event:${String(row.event_id)}`),
        ]);
      return {
        state: "unused",
        refs: [
          ...anchor.refs,
          ...goalLinks.map((row) => `goal-run-link:${String(row.id)}`),
          `domain-scan:verification:${anchor.maxEventId}`,
        ],
      };
    }

    const refs = [...anchor.refs];
    const jobStatus = new Map<string, string>();
    for (const job of jobs) {
      const status = textValue(job.status);
      const jobId = String(job.id);
      const ref = `verification-job:${jobId}`;
      refs.push(ref);
      if (!status || !TERMINAL_VERIFICATION_JOB_STATUSES.has(status))
        return blocked(`Verification job ${jobId} is ${status ?? "invalid"}.`, [ref]);
      jobStatus.set(jobId, status);
    }

    const commands = this.database
      .prepare(
        `select c.id, c.job_id, c.dispatch_phase, c.exit_status, c.exit_code,
                c.output_summary, c.tool_call_id, c.outcome_message_id,
                c.artifact_revision,
                r.id as receipt_id, r.status as receipt_status,
                r.exit_status as receipt_exit_status, r.exit_code as receipt_exit_code,
                r.tool_call_id as receipt_tool_call_id,
                r.outcome_message_id as receipt_outcome_message_id,
                r.artifact_revision as receipt_artifact_revision
         from verification_commands c
         join verification_jobs j on j.id = c.job_id
         left join verification_receipts r on r.command_id = c.id
         where j.parent_run_id = ?
         order by c.job_id, c.ordinal, r.created_at, r.id`,
      )
      .all(anchor.runId) as Row[];
    const receipts = new Map<string, Row[]>();
    const commandsByJob = new Map<string, string[]>();
    for (const row of commands) {
      const id = String(row.id);
      const entries = receipts.get(id) ?? [];
      entries.push(row);
      receipts.set(id, entries);
      const jobId = String(row.job_id);
      const commandIds = commandsByJob.get(jobId) ?? [];
      if (!commandIds.includes(id)) commandIds.push(id);
      commandsByJob.set(jobId, commandIds);
    }
    for (const [commandId, entries] of receipts) {
      const command = entries[0];
      if (!command) return blocked(`Verification command ${commandId} is missing.`);
      const ref = `verification-command:${commandId}`;
      refs.push(ref);
      const dispatchPhase = textValue(command.dispatch_phase);
      if (!dispatchPhase || !["settled", "unknown"].includes(dispatchPhase))
        return blocked(
          `Verification command ${commandId} dispatch is ${dispatchPhase ?? "missing"}.`,
          [ref],
        );
      const metadata = objectValue(parseJson(command.output_summary));
      const coverage = textValue(metadata?.coverage);
      const commandStatus = textValue(metadata?.status);
      const resultReference = textValue(metadata?.resultReference);
      if (
        metadata?.version !== 1 ||
        !coverage ||
        !VERIFICATION_COVERAGES.has(coverage) ||
        !commandStatus ||
        !["passed", "failed", "blocked", "cancelled", "unknown"].includes(commandStatus) ||
        resultReference !== textValue(command.outcome_message_id)
      )
        return blocked(`Verification command ${commandId} has incomplete command metadata.`, [ref]);
      if (
        !textValue(command.tool_call_id) ||
        !textValue(command.outcome_message_id) ||
        !textValue(command.artifact_revision)
      )
        return blocked(`Verification command ${commandId} has incomplete identity.`, [ref]);
      const durableReceipts = entries.filter((entry) => textValue(entry.receipt_id));
      if (durableReceipts.length !== 1)
        return blocked(
          `Verification command ${commandId} has ${durableReceipts.length} durable receipts; exactly one is required.`,
          [ref],
        );
      const receipt = durableReceipts[0];
      if (!receipt) return blocked(`Verification command ${commandId} has no receipt.`, [ref]);
      const receiptId = textValue(receipt.receipt_id);
      const receiptRef = `verification-receipt:${receiptId ?? "missing"}`;
      refs.push(receiptRef);
      const receiptStatus = textValue(receipt.receipt_status);
      const receiptExitStatus = textValue(receipt.receipt_exit_status);
      const commandExitStatus = textValue(command.exit_status);
      if (
        textValue(receipt.receipt_tool_call_id) !== textValue(command.tool_call_id) ||
        textValue(receipt.receipt_outcome_message_id) !== textValue(command.outcome_message_id) ||
        textValue(receipt.receipt_artifact_revision) !== textValue(command.artifact_revision)
      )
        return blocked(`Verification receipt ${receiptId ?? "missing"} has mismatched identity.`, [
          ref,
          receiptRef,
        ]);

      if (commandStatus === "blocked") {
        if (
          dispatchPhase !== "unknown" ||
          coverage === "covered" ||
          receiptStatus !== "blocked" ||
          receiptExitStatus !== "unknown" ||
          commandExitStatus !== null
        )
          return blocked(`Blocked verification command ${commandId} has nonterminal effects.`, [
            ref,
            receiptRef,
          ]);
        continue;
      }
      if (commandStatus === "unknown") {
        if (
          dispatchPhase !== "unknown" ||
          coverage !== "covered" ||
          receiptStatus !== "unknown" ||
          receiptExitStatus !== "unknown" ||
          commandExitStatus !== "unknown"
        )
          return blocked(`Unknown verification command ${commandId} has contradictory evidence.`, [
            ref,
            receiptRef,
          ]);
        continue;
      }
      if (commandStatus === "cancelled") {
        if (
          (dispatchPhase !== "settled" && dispatchPhase !== "unknown") ||
          coverage !== "covered" ||
          receiptStatus !== "unknown" ||
          receiptExitStatus !== "cancelled" ||
          commandExitStatus !== "cancelled"
        )
          return blocked(`Cancelled verification command ${commandId} has invalid evidence.`, [
            ref,
            receiptRef,
          ]);
        continue;
      }
      if (
        dispatchPhase !== "settled" ||
        coverage !== "covered" ||
        receiptStatus !== commandStatus ||
        !TERMINAL_VERIFICATION_RECEIPT_STATUSES.has(receiptStatus) ||
        !commandExitStatus ||
        !TERMINAL_VERIFICATION_EXIT_STATUSES.has(commandExitStatus) ||
        !receiptExitStatus ||
        !TERMINAL_VERIFICATION_EXIT_STATUSES.has(receiptExitStatus)
      )
        return blocked(`Verification command ${commandId} has invalid terminal evidence.`, [
          ref,
          receiptRef,
        ]);
      if (
        commandStatus === "passed" &&
        (commandExitStatus !== "exited" ||
          receiptExitStatus !== "exited" ||
          Number(command.exit_code) !== 0 ||
          Number(receipt.receipt_exit_code) !== 0)
      )
        return blocked(`Passed verification command ${commandId} lacks exit code 0.`, [
          ref,
          receiptRef,
        ]);
      if (
        commandStatus === "failed" &&
        ((commandExitStatus === "exited" && Number(command.exit_code) === 0) ||
          (receiptExitStatus === "exited" && Number(receipt.receipt_exit_code) === 0))
      )
        return blocked(`Failed verification command ${commandId} exited successfully.`, [
          ref,
          receiptRef,
        ]);
    }

    for (const [jobId, status] of jobStatus) {
      const commandIds = commandsByJob.get(jobId) ?? [];
      if (commandIds.length === 0) {
        if (status === "cancelled") continue;
        return blocked(`Verification job ${jobId} has no durable commands.`, [
          `verification-job:${jobId}`,
        ]);
      }
      const statuses = commandIds.map((commandId) => {
        const command = receipts.get(commandId)?.[0];
        return textValue(objectValue(parseJson(command?.output_summary))?.status);
      });
      const derived = statuses.some((entry) => entry === "failed")
        ? "failed"
        : statuses.some((entry) => entry === "blocked")
          ? "blocked"
          : statuses.some((entry) => entry === "unknown")
            ? "unknown"
            : statuses.some((entry) => entry === "cancelled")
              ? "cancelled"
              : statuses.every((entry) => entry === "passed")
                ? "passed"
                : "unknown";
      if (derived !== status)
        return blocked(
          `Verification job ${jobId} status ${status} does not match commands ${derived}.`,
          [`verification-job:${jobId}`],
        );
    }
    return { state: "settled", refs };
  }

  private observeTeam(anchor: RuntimeAnchor): RunSettlementEffectObservation {
    const evidence = this.toolEvidence(anchor);
    if (evidence.blocker) return blocked(evidence.blocker, anchor.refs);
    const teamRun = this.database
      .prepare("select 1 as found from app_settings where key = ?")
      .get(`agentTeams.run.${anchor.runId}`);
    const dispatchCalls = [...evidence.calls.values()].filter((call) =>
      TEAM_DISPATCH_TOOL_NAMES.has(call.name),
    );
    const rows = this.database
      .prepare(
        `select id, state, result_message_id, child_session_id, child_run_id, result_json
         from team_member_bindings
         where parent_run_id = ? order by wave, created_at, id`,
      )
      .all(anchor.runId) as Row[];
    if (rows.length === 0) {
      const refs = new Set<string>(anchor.refs);
      if (!teamRun)
        return {
          state: "unused",
          refs: [...refs, `domain-scan:team:${anchor.maxEventId}`],
        };
      for (const call of dispatchCalls) {
        for (const ref of call.refs) refs.add(ref);
        for (const result of call.results) refs.add(result.ref);
        if (call.callEvents !== 1 || call.results.length !== 1)
          return blocked(
            `Team dispatch call ${call.callId} lacks exactly one durable call and result.`,
            [...call.refs, ...call.results.map((result) => result.ref)],
          );
        const result = call.results[0];
        if (!result) return blocked(`Team dispatch call ${call.callId} has no result.`);
        const issue = toolResultIssue(result);
        if (issue)
          return blocked(
            `Team dispatch call ${call.callId} has invalid settlement evidence: ${issue}.`,
            [result.ref],
          );
        if (result.effect === "confirmed")
          return blocked(
            `Team dispatch call ${call.callId} has a confirmed effect without a durable binding.`,
            [result.ref],
          );
      }
      return {
        state: dispatchCalls.length > 0 ? "settled" : "unused",
        refs: [...refs, `domain-scan:team:${anchor.maxEventId}`],
      };
    }
    const refs = [...anchor.refs];
    for (const call of dispatchCalls) {
      for (const ref of call.refs) refs.push(ref);
      for (const result of call.results) refs.push(result.ref);
    }
    for (const row of rows) {
      const state = textValue(row.state);
      const ref = `team-binding:${String(row.id)}`;
      refs.push(ref);
      if (!state || !TERMINAL_TEAM_STATES.has(state))
        return blocked(`Team binding ${String(row.id)} is ${state ?? "invalid"}.`, [ref]);
      const result = objectValue(parseJson(row.result_json));
      const expectedOutcome =
        state === "settled" ? "completed" : state === "failed" ? "failed" : "cancelled";
      if (!result || textValue(result.outcome) !== expectedOutcome)
        return blocked(`Team binding ${String(row.id)} has no valid ${state} result.`, [ref]);
      const childSessionId = textValue(row.child_session_id);
      const childRunId = textValue(row.child_run_id);
      if ((childSessionId === null) !== (childRunId === null))
        return blocked(`Team binding ${String(row.id)} has a partial child identity.`, [ref]);
      if (state === "settled") {
        if (!childSessionId || !childRunId || !textValue(row.result_message_id))
          return blocked(`Settled team binding ${String(row.id)} has no durable result.`, [ref]);
        if (textValue(result.resultRef) !== `child-run:${childRunId}`)
          return blocked(`Settled team binding ${String(row.id)} has a result mismatch.`, [ref]);
        const resultMessage = this.database
          .prepare("select session_id, role, parts_json from messages where id = ?")
          .get(String(row.result_message_id)) as Row | undefined;
        if (
          !resultMessage ||
          textValue(resultMessage.session_id) !== childSessionId ||
          resultMessage.role !== "assistant" ||
          !arrayValue(parseJson(resultMessage.parts_json))
        )
          return blocked(`Settled team binding ${String(row.id)} lacks its result message.`, [
            ref,
            `message:${String(row.result_message_id)}`,
          ]);
        refs.push(`message:${String(row.result_message_id)}`);
      }
      if (childRunId) {
        const child = this.database
          .prepare("select session_id, status from runtime_runs where id = ?")
          .get(childRunId) as Row | undefined;
        const childStatus = textValue(child?.status);
        if (
          !childStatus ||
          textValue(child?.session_id) !== childSessionId ||
          !["completed", "failed", "interrupted", "blocked_policy"].includes(childStatus) ||
          (state === "settled" && childStatus !== "completed")
        )
          return blocked(
            `Team binding ${String(row.id)} child run is ${childStatus ?? "missing"}.`,
            [ref, `runtime-run:${childRunId}`],
          );
      }
    }
    return { state: "settled", refs };
  }

  private observeClaims(anchor: RuntimeAnchor): RunSettlementEffectObservation {
    const rows = this.database
      .prepare(
        `select id, status, completed_at from plan_step_claims
         where owner_run_id = ? order by created_at, id`,
      )
      .all(anchor.runId) as Row[];
    if (rows.length === 0) {
      const planBindings = this.database
        .prepare(
          `select rpb.id, rpb.snapshot_id, ps.canonical_plan_json
           from run_plan_bindings rpb
           left join plan_snapshots ps on ps.id = rpb.snapshot_id
           where rpb.run_id = ? order by rpb.binding_seq, rpb.id`,
        )
        .all(anchor.runId) as Row[];
      const bindingRefs = planBindings.map((row) => `run-plan-binding:${String(row.id)}`);
      let hasExecutionPlan = false;
      for (const row of planBindings) {
        const bindingRef = `run-plan-binding:${String(row.id)}`;
        const canonicalPlan = textValue(row.canonical_plan_json);
        if (!textValue(row.snapshot_id) || !canonicalPlan)
          return blocked(
            `Plan binding ${String(row.id)} does not resolve to its immutable snapshot.`,
            [bindingRef],
          );
        let parsed: unknown;
        try {
          parsed = JSON.parse(canonicalPlan);
        } catch {
          return blocked(`Plan binding ${String(row.id)} has an unreadable plan snapshot.`, [
            bindingRef,
          ]);
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
          return blocked(`Plan binding ${String(row.id)} has a malformed plan snapshot.`, [
            bindingRef,
          ]);
        const steps = (parsed as { steps?: unknown }).steps;
        if (!Array.isArray(steps))
          return blocked(`Plan binding ${String(row.id)} has no inspectable plan steps.`, [
            bindingRef,
          ]);
        if (
          steps.some((step) => {
            const status = textValue(objectValue(step)?.status);
            return status !== "completed" && status !== "cancelled";
          })
        )
          hasExecutionPlan = true;
      }
      if (hasExecutionPlan)
        return blocked(`Run ${anchor.runId} is plan-bound but has no terminal claims.`, [
          ...anchor.refs,
          ...bindingRefs,
        ]);
      return {
        state: "unused",
        refs: [...anchor.refs, ...bindingRefs, `domain-scan:claims:${anchor.maxEventId}`],
      };
    }
    const refs = [...anchor.refs];
    for (const row of rows) {
      const status = textValue(row.status);
      const ref = `plan-step-claim:${String(row.id)}`;
      refs.push(ref);
      if (!status || !TERMINAL_CLAIM_STATUSES.has(status))
        return blocked(`Plan step claim ${String(row.id)} is ${status ?? "invalid"}.`, [ref]);
      if (!timestampValue(row.completed_at))
        return blocked(`Plan step claim ${String(row.id)} has no durable completion time.`, [ref]);
    }
    return { state: "settled", refs };
  }
}
