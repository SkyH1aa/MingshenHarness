/** Port of the DSH agent-loop inbox claims and session/repair.ts.
 * Copyright (c) 2026 DeepSeek. MIT. See THIRD_PARTY_NOTICES.md.
 * Pending inputs remain durable in the host queues until the wire request is
 * committed. Recovery records evidence, never a replay of a possible write. */
import type { MessagePart, SessionMessage, SessionView } from "../../../shared/domain";
import type { ExecutionCheckpoint } from "../../../shared/workbench";
import type { Repository } from "../../storage/repository";
import type { ToolOutcomeService } from "../../tools/tool-outcome-service";

/** Port of the idle/running/maintenance reservation in ReactLoopAgent.
 * One cancellable owner spans preparation and model/tool activity. The host's
 * live map is also observed by shutdown, plan claims and durable queue wakeups.
 * A wake can acquire the session only after the old owner releases it. */
export class SessionActivity implements AbortController {
  private readonly controller = new AbortController();
  readonly signal: AbortSignal;
  private phase: "preparing" | "running" | "maintenance" | "idle" = "preparing";
  private runId: string | undefined;
  constructor(
    private readonly session: SessionView,
    private readonly active: Map<string, AbortController>,
    parentSignal?: AbortSignal,
  ) {
    if (session.agentMode === "chat")
      throw new Error("ChatAgent cannot reserve an agent activity.");
    this.signal = parentSignal
      ? AbortSignal.any([this.controller.signal, parentSignal])
      : this.controller.signal;
  }

  assertReserved(current: SessionView | null): void {
    this.signal.throwIfAborted();
    const { session } = this;
    if (this.phase !== "preparing" || this.active.has(session.id))
      throw new Error("该会话正在运行，请先停止或等待完成。");
    if (
      !current ||
      current.archived ||
      session.id !== current.id ||
      session.agentMode !== current.agentMode ||
      session.parentSessionId !== current.parentSessionId ||
      session.workspacePath !== current.workspacePath ||
      session.executionMode !== current.executionMode ||
      session.providerId !== current.providerId ||
      session.modelId !== current.modelId ||
      session.reasoningLevel !== current.reasoningLevel
    )
      throw new Error("SESSION_CHANGED: 准备期间会话、工作目录或模型已变化，请重新提交任务。");
  }

  begin(current: SessionView, runId: string, phase: "running" | "maintenance"): void {
    this.assertReserved(current);
    this.phase = phase;
    this.runId = runId;
    this.active.set(this.session.id, this);
  }

  abort(reason?: unknown): void {
    if (this.phase !== "idle") this.controller.abort(reason);
  }

  release(runId: string): void {
    if (this.runId !== runId || this.active.get(this.session.id) !== this) return;
    this.active.delete(this.session.id);
    this.phase = "idle";
  }
}

type Queued = Pick<SessionMessage, "id" | "createdAt"> & { text: string };
export class InboxClaim {
  readonly messages: SessionMessage[];
  private committed = false;
  constructor(
    sessionId: string,
    lastSeq: number,
    queue: readonly Queued[],
    private readonly changed: () => boolean,
    private readonly deliver: () => void,
  ) {
    const ids = new Set<string>();
    this.messages = queue.map(({ id, text, createdAt }, index) => {
      if (!id || ids.has(id)) throw new Error("同一条引导消息重复入队，已保留原始输入。");
      ids.add(id);
      return {
        id,
        sessionId,
        seq: lastSeq + index + 1,
        role: "user",
        parts: [{ type: "text", text }],
        createdAt,
      };
    });
  }
  current = (): boolean => this.committed || !this.changed();
  commit = (): void => {
    if (this.committed) return;
    if (!this.current()) throw new Error("待发送引导已更改，本步未发送。");
    this.deliver();
    this.committed = true;
  };
  assertProjected(messages: SessionMessage[]): void {
    const first = messages.length - this.messages.length;
    if (
      this.messages.some(
        (message, index) => JSON.stringify(messages[first + index]) !== JSON.stringify(message),
      )
    )
      throw new Error("运行中引导无法完整加入模型上下文，原文已保留。");
  }
}

type Position = NonNullable<ExecutionCheckpoint["agentLoop"]>;

/** The checkpoint is the cursor into the event log. Append both or neither.
 * The message anchor refers to the existing durable transcript rather than
 * duplicating provider payloads, local context, or tool arguments. */
export function saveAgentPosition(
  repository: Repository,
  sessionId: string,
  checkpoint: ExecutionCheckpoint,
  position: Position,
): void {
  const next = { ...checkpoint, agentLoop: position, updatedAt: new Date().toISOString() };
  repository.runInSavepoint(() => {
    const anchor = repository.getLastMessageIdentity(sessionId);
    repository.appendTrajectoryEvent({
      sessionId,
      runId: checkpoint.runId,
      type: `dsh/${position.phase}`,
      summary: position.step ? `步骤 ${position.step} · ${position.phase}` : position.phase,
      payload: { ...position, anchor, completedTools: next.completedTools },
    });
    repository.setSetting(`workbench.checkpoint.${sessionId}`, next);
  });
  Object.assign(checkpoint, next);
}

type ToolReceipt = Extract<MessagePart, { type: "tool_result" }>;

/** Run the normal bounded validator for a host cancellation, without
 * re-entering dispatch. A crash or a started effect never uses this path. */
export async function repairLiveStep(
  repository: Repository,
  sessionId: string,
  checkpoint: ExecutionCheckpoint,
  outcomes: ToolOutcomeService,
): Promise<SessionMessage[]> {
  const cancelled = new Map<string, ToolReceipt>();
  for (const { callId, seq, phase, name } of repository.toolDispatch.outstandingForTurn(
    sessionId,
    checkpoint.runId,
  )) {
    if (phase !== "queued" || !name) continue;
    const receipt = repository.toolDispatch.recover(sessionId, seq, callId, name);
    const { outcome } = await outcomes.normalize(
      { output: receipt.output, isError: true },
      {
        source: "builtin",
        toolName: name,
        status: "cancelled",
        effect: "none",
        mayHaveSideEffect: false,
        codes: ["TOOL_NOT_DISPATCHED"],
      },
    );
    const { status, effect, retryable, codes, validation, evidence } = outcome;
    cancelled.set(callId, {
      ...receipt,
      outcome: { status, effect, retryable, codes, validation, evidence },
    });
  }
  return repairInterruptedStep(repository, sessionId, checkpoint, cancelled);
}

/** Close outstanding pairs from the recorded dispatch state only. Unknown
 * effects stay in the safety checkpoint for inspection and human resolution. */
export function repairInterruptedStep(
  repository: Repository,
  sessionId: string,
  checkpoint: ExecutionCheckpoint,
  cancelled?: ReadonlyMap<string, ToolReceipt>,
): SessionMessage[] {
  const results: SessionMessage[] = [];
  const pending = new Map(checkpoint.uncertainTools.map((tool) => [tool.callId, tool]));
  repository.runInSavepoint(() => {
    for (const {
      callId,
      seq,
      phase,
      name: recordedName,
    } of repository.toolDispatch.outstandingForTurn(sessionId, checkpoint.runId)) {
      const name = recordedName ?? pending.get(callId)?.name ?? "unknown";
      const validated = phase === "queued" ? cancelled?.get(callId) : undefined;
      const receipt = validated ?? repository.toolDispatch.recover(sessionId, seq, callId, name);
      const message = repository.appendMessage({ sessionId, role: "tool", parts: [receipt] });
      results.push(message);
      repository.toolDispatch.consumeRecovered(sessionId, seq, callId);
      if (receipt.outcome?.effect === "uncertain") {
        pending.set(callId, { callId, name, state: "executing" });
      } else {
        pending.delete(callId);
      }
      repository.appendTrajectoryEvent({
        sessionId,
        runId: checkpoint.runId,
        type: "dsh/tool/result",
        summary: `中断工具回执 · ${name}`,
        payload: {
          callId,
          sourceSeq: seq,
          resultSeq: message.seq,
          codes: receipt.outcome?.codes,
          effect: receipt.outcome?.effect,
        },
      });
    }
    repository.setSetting(`workbench.checkpoint.${sessionId}`, {
      ...checkpoint,
      uncertainTools: [...pending.values()],
    });
  });
  checkpoint.uncertainTools = [...pending.values()];
  return results;
}

/** Protected startup checkpoints can be closed only after the settlement
 * observer verifies the interrupted run's effects. Preserve newer owners. */
export function recoverSettledAgentTurn(
  repository: Repository,
  sessionId: string,
  runId: string,
): void {
  const key = `workbench.checkpoint.${sessionId}`;
  const checkpoint = repository.getSetting(key) as ExecutionCheckpoint | null;
  if (
    checkpoint?.runId !== runId ||
    checkpoint.state !== "running" ||
    checkpoint.agentLoop?.engine !== "dsh"
  )
    return;
  const session = repository.getSession(sessionId);
  if (!session || session.agentMode === "chat") return;
  if (checkpoint.agentLoop.phase === "turn/end") {
    repository.setSetting(key, {
      ...checkpoint,
      state: "interrupted",
      updatedAt: new Date().toISOString(),
    });
    return;
  }
  closeInterruptedTurn(repository, sessionId, checkpoint);
}

/** Equivalent to session/repair.openTurnClosers. The durable cursor avoids a
 * full log replay at startup. A protected live owner is excluded by the host. */
export function closeInterruptedTurn(
  repository: Repository,
  sessionId: string,
  checkpoint: ExecutionCheckpoint,
): void {
  const cursor = checkpoint.agentLoop;
  if (cursor?.engine !== "dsh" || cursor.phase === "turn/end") return;
  if (
    !checkpoint.runId ||
    !Array.isArray(checkpoint.uncertainTools) ||
    checkpoint.uncertainTools.some(
      (tool) =>
        !tool ||
        typeof tool.callId !== "string" ||
        !tool.callId.trim() ||
        typeof tool.name !== "string" ||
        !tool.name.trim() ||
        !["executing", "pending"].includes(tool.state),
    ) ||
    !Number.isSafeInteger(cursor.step) ||
    cursor.step < 0 ||
    !Number.isSafeInteger(cursor.attempt) ||
    cursor.attempt < 0 ||
    ![
      "turn/start",
      "step/start",
      "request",
      "assistant/attempt",
      "retry",
      "tools",
      "step/end",
    ].includes(cursor.phase)
  )
    throw new Error("无法确认中断轮次的工具状态，原始记录已保留。");
  // Keep the caller's cursor intact if a later event append rolls back.
  const recovered = { ...checkpoint, state: "interrupted" as const };
  repository.runInSavepoint(() => {
    repairInterruptedStep(repository, sessionId, recovered);
    if (cursor.phase !== "step/end" && cursor.phase !== "turn/start") {
      saveAgentPosition(repository, sessionId, recovered, {
        ...cursor,
        phase: "step/end",
        reason: "interrupted",
      });
    }
    saveAgentPosition(repository, sessionId, recovered, {
      ...cursor,
      phase: "turn/end",
      reason: "interrupted",
    });
  });
  Object.assign(checkpoint, recovered);
}
