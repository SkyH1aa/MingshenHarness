/** Port of DeepSeek Harness ReactLoopAgent.turn/step, session-checkpoint-policy
 * and llm-retry. Copyright (c) 2026 DeepSeek, MIT. See THIRD_PARTY_NOTICES.md.
 * A desktop run is one durable turn. The desktop inbox owns follow-ups and
 * steering claims. Every step sees a fresh model/tool projection and its own
 * cancellable attempt. No Cordis container or external harness process. */
import type { MessagePart } from "../../../shared/domain";
import { normalizeModelRetrySettings } from "../../../shared/model-retry";
import type { ExecutionCheckpoint } from "../../../shared/workbench";
import { ModelAttemptProgress } from "../../providers/model-attempt-progress";
import {
  ModelOutputLimitError,
  ModelRequestError,
  retryDelayMs,
  waitForRetry,
} from "../../providers/model-request-error";
import {
  type ModelStreamEvent,
  type StreamTurnInput,
  streamModelAttempt,
} from "../../providers/model-stream";
import { redactSecrets } from "../../security/redact";
import { AssistantStreamAttempt, type StreamSink } from "./assistant-stream";
import { emptyRound, type RoundState } from "./round";
import { executeToolBatch, type ToolPipeline } from "./tool-batch";

export interface PreparedRequest {
  input: StreamTurnInput;
  progress(event: ModelStreamEvent): void;
  fail(error: unknown): never;
  finish(): void;
}
export interface PreparedStep {
  round: RoundState;
  sink: StreamSink;
  prepareRequest(): Promise<PreparedRequest | "changed" | "withdrawn">;
  commit(parts: MessagePart[]): void;
  stopping(): Promise<"continue" | "completed">;
  tools(): ToolPipeline;
}
type Position = NonNullable<ExecutionCheckpoint["agentLoop"]>;
interface AgentOptions {
  runId: string;
  sessionId: string;
  providerId: string;
  modelId: string;
  reasoningLevel: string | null;
  signal: AbortSignal;
  previousRunId?: string;
  canStep(index: number): boolean;
  prepareTurn(): Promise<(index: number) => Promise<PreparedStep>>;
  finishTurn(): Promise<void>;
  checkpoint(position: Position): void;
  recover(): Promise<void>;
}

export class ReactLoopAgent {
  private phase: "idle" | "running" | "settled" = "idle";
  private step = 0;
  private attempt = 0;
  constructor(private readonly host: AgentOptions) {}

  private boundary(phase: Position["phase"], reason?: Position["reason"]): void {
    const { providerId, modelId, previousRunId } = this.host;
    this.host.checkpoint({
      engine: "dsh",
      phase,
      step: this.step,
      attempt: this.attempt,
      modelId,
      providerId,
      ...(reason ? { reason } : {}),
      ...(previousRunId ? { previousRunId } : {}),
    });
  }

  async turn(): Promise<void> {
    if (this.phase !== "idle") throw new Error("Agent turn already reserved.");
    const { signal } = this.host;
    this.phase = "running";
    this.boundary("turn/start");
    let reason: Position["reason"] = "completed";
    try {
      signal.throwIfAborted();
      const prepareStep = await this.host.prepareTurn();
      await this.runSteps(prepareStep);
      signal.throwIfAborted();
      await this.host.finishTurn();
      signal.throwIfAborted();
    } catch (cause) {
      if (signal.aborted) reason = "aborted";
      else if (cause instanceof ModelOutputLimitError) reason = "max-tokens";
      else if (
        cause instanceof Error &&
        "code" in cause &&
        String(cause.code).startsWith("POLICY_")
      )
        reason = "blocked";
      else reason = "error";
      throw cause;
    } finally {
      this.phase = "settled";
      this.boundary("turn/end", reason);
    }
  }

  private async runSteps(prepareStep: (index: number) => Promise<PreparedStep>): Promise<void> {
    const { signal } = this.host;
    while (this.host.canStep(this.step)) {
      signal.throwIfAborted();
      const step = await prepareStep(this.step);
      signal.throwIfAborted();
      this.step++;
      this.attempt = 0;
      this.boundary("step/start");
      try {
        const finished = await this.request(step);
        if (finished === "withdrawn") return;
        signal.throwIfAborted();
        step.commit(finished);
        if (step.round.toolCalls.size) {
          const batch = step.tools();
          this.boundary("tools");
          await executeToolBatch(batch, signal);
        } else if ((await step.stopping()) === "completed") return;
      } catch (cause) {
        // All admitted tool bodies have settled. Close missing pairs from the
        // durable outbox before closing the step, even on cooperative abort.
        try {
          await this.host.recover();
        } catch (repair) {
          throw new AggregateError([cause, repair], "无法记录中断工具状态，已停止本轮。", {
            cause,
          });
        }
        throw cause;
      } finally {
        this.boundary("step/end");
      }
    }
    throw new Error("工具调用轮次达到上限，已停止以避免无限循环。");
  }

  private async request(step: PreparedStep): Promise<MessagePart[] | "withdrawn"> {
    const { signal } = this.host;
    for (;;) {
      signal.throwIfAborted();
      const claim = await step.prepareRequest();
      if (claim === "changed") continue;
      if (claim === "withdrawn") return claim;
      try {
        const parts = await this.attempts(step, claim);
        if (parts) return parts;
      } catch (error) {
        claim.fail(error);
      } finally {
        claim.finish();
      }
    }
  }

  private async attempts(
    step: PreparedStep,
    claim: PreparedRequest,
  ): Promise<MessagePart[] | null> {
    const { input } = claim;
    const { signal, retry } = input;
    if (
      this.host.sessionId !== step.sink.sessionId ||
      this.host.runId !== step.sink.runId ||
      input.provider.id !== this.host.providerId ||
      input.reasoningLevel !== this.host.reasoningLevel ||
      input.model.id !== this.host.modelId ||
      signal !== this.host.signal
    )
      throw new Error("运行或模型在本步准备后发生变化，已停止发送。");
    const limit = retry ? normalizeModelRetrySettings(retry).maxRetries : 0;
    const furthest = { text_delta: 0, reasoning_delta: 0, tools: 0 };
    let consecutive = 0;
    let reconnecting = false;
    for (;;) {
      signal.throwIfAborted();
      this.attempt++;
      this.boundary("request");
      const progress = new ModelAttemptProgress(furthest);
      const live = new AssistantStreamAttempt(step.round, step.sink);
      try {
        for await (const event of streamModelAttempt(input, this.attempt)) {
          signal.throwIfAborted();
          claim.progress(event);
          const state = progress.observe(event);
          if (state === "advanced") consecutive = 0;
          if (reconnecting && state !== "empty") {
            reconnecting = false;
            retry?.onRecovered?.();
          }
          live.push(event);
        }
        signal.throwIfAborted();
        if (input.isRequestCurrent?.() === false) {
          live.abandon();
          Object.assign(step.round, emptyRound());
          return null;
        }
        if (reconnecting) retry?.onRecovered?.();
        return live.settle();
      } catch (error) {
        live.abandon();
        this.boundary(
          "assistant/attempt",
          signal.aborted
            ? "aborted"
            : error instanceof ModelOutputLimitError
              ? "max-tokens"
              : "error",
        );
        signal.throwIfAborted();
        if (
          !retry ||
          !(error instanceof ModelRequestError) ||
          !error.retryable ||
          consecutive >= limit
        )
          throw error;
        reconnecting = true;
        const delayMs = retryDelayMs(++consecutive, error.retryAfterMs);
        this.boundary("retry");
        retry.onRetry({
          attempt: consecutive,
          maxRetries: limit,
          delayMs,
          error: redactSecrets(error.message, [input.apiKey]),
        });
        Object.assign(step.round, emptyRound());
        await waitForRetry(delayMs, signal);
      }
    }
  }
}
