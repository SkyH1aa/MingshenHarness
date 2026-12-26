/** DeepSeek Harness assistant-stream.ts and agent.ts step(), adapted for the
 * desktop wire protocols, replay envelopes and ordered UI delivery.
 * Copyright (c) 2026 DeepSeek. MIT. See THIRD_PARTY_NOTICES.md. */
import type { ChatStreamEvent, MessagePart } from "../../../shared/domain";
import type { ModelStreamEvent } from "../../providers/model-stream";
import type { PendingToolCall, RoundState } from "./round";

export interface StreamSink {
  sessionId: string;
  runId: string;
  deferText: boolean;
  publish(event: ChatStreamEvent): void;
  prepareTool(call: PendingToolCall): void;
}

type Channel = "assistant_delta" | "reasoning_delta";

/** A fresh assembler belongs to each request attempt. Uncommitted tool
 * fragments never reach the dispatcher, even when a retry reuses indices. */
export class AssistantStreamAttempt {
  private channel: Channel | undefined;
  private pending = "";
  private lastFlush = -Infinity;
  private ended = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly callIds = new Set<string>();
  private readonly previews = new Map<number, { length: number; time: number }>();

  constructor(
    private readonly round: RoundState,
    private readonly sink: StreamSink,
  ) {}

  private flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.channel || !this.pending) return;
    const text = this.pending;
    this.pending = "";
    this.lastFlush = performance.now();
    this.sink.publish({
      type: this.channel,
      sessionId: this.sink.sessionId,
      runId: this.sink.runId,
      text,
    });
  }

  private append(channel: Channel, text: string): void {
    if (this.channel !== channel) {
      this.flush();
      this.channel = channel;
      this.lastFlush = -Infinity;
    }
    this.pending += text;
    const remaining = 16 - (performance.now() - this.lastFlush);
    if (this.pending.length >= 4096 || remaining <= 0) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), remaining);
  }

  push(event: ModelStreamEvent): void {
    if (this.ended) throw new Error("Stream attempt is already closed.");
    const { round, sink } = this;
    if (event.type === "text_delta") {
      round.text += event.text;
      if (!sink.deferText) this.append("assistant_delta", event.text);
      return;
    }
    if (event.type === "reasoning_delta") {
      round.reasoning += event.text;
      this.append("reasoning_delta", event.text);
      return;
    }
    this.flush();
    switch (event.type) {
      case "tool_call_started": {
        if (
          !event.callId ||
          !event.name ||
          round.toolCalls.has(event.index) ||
          this.callIds.has(event.callId)
        )
          throw new Error("模型返回了重复或缺失的工具调用标识，本步尚未执行。");
        this.callIds.add(event.callId);
        const call = { index: event.index, callId: event.callId, name: event.name, arguments: "" };
        round.toolCalls.set(call.index, call);
        sink.prepareTool(call);
        break;
      }
      case "tool_call_arguments":
      case "tool_call_arguments_delta": {
        const call = round.toolCalls.get(event.index);
        if (!call) throw new Error("模型工具参数缺少对应调用，本步尚未执行。");
        call.arguments =
          event.type === "tool_call_arguments" ? event.arguments : call.arguments + event.delta;
        // Avoid decoding the entire accumulated file for each streamed token.
        const prior = this.previews.get(event.index);
        const time = performance.now();
        if (
          !prior ||
          event.type === "tool_call_arguments" ||
          time - prior.time >= 60 ||
          call.arguments.length - prior.length >= Math.max(2048, prior.length / 4)
        ) {
          this.previews.set(event.index, { length: call.arguments.length, time });
          sink.prepareTool(call);
        }
        break;
      }
      case "responses_state":
        round.responsesState = { ...event };
        break;
      case "provider_state":
        round.providerState = { type: "provider_state", state: event.state };
        break;
      case "usage": {
        const { inputTokens, outputTokens, totalTokens } = event;
        Object.assign(round, { inputTokens, outputTokens, totalTokens });
        sink.publish({
          type: "usage",
          sessionId: sink.sessionId,
          runId: sink.runId,
          inputTokens,
          outputTokens,
          totalTokens,
        });
        break;
      }
    }
  }

  abandon(): void {
    clearTimeout(this.timer);
    this.ended = true;
    this.pending = "";
  }

  settle(): MessagePart[] {
    if (this.ended) throw new Error("Stream attempt settled twice.");
    this.ended = true;
    this.flush();
    const { round } = this;
    if (!round.text.trim() && !round.reasoning.trim() && !round.toolCalls.size)
      throw new Error("模型没有返回可显示内容或工具调用。");
    const parts: MessagePart[] = [];
    if (round.reasoning) parts.push({ type: "reasoning", text: round.reasoning });
    if (round.text) parts.push({ type: "text", text: round.text });
    for (const call of [...round.toolCalls.values()].sort((a, b) => a.index - b.index)) {
      if (this.previews.get(call.index)?.length !== call.arguments.length)
        this.sink.prepareTool(call);
      parts.push({
        type: "tool_call",
        name: call.name,
        callId: call.callId,
        arguments: call.arguments,
        status: "pending",
      });
    }
    if (round.responsesState) parts.push(round.responsesState);
    if (round.providerState) parts.push(round.providerState);
    return parts;
  }
}
