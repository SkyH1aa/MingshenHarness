import type { MessagePart } from "../../../shared/domain";
import type { ToolStep } from "./tool-step";
export interface PendingToolCall {
  step?: ToolStep;
  index: number;
  callId: string;
  name: string;
  arguments: string;
  preparationPath?: string;
  preparationAdditions?: number;
  preparationDeletions?: number;
  preparationEmitted?: boolean;
  preparationStartedAt?: string;
  chainRootCallId?: string;
}

export interface RoundState {
  text: string;
  reasoning: string;
  toolCalls: Map<number, PendingToolCall>;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  responsesState: Extract<MessagePart, { type: "responses_state" }> | null;
  providerState: Extract<MessagePart, { type: "provider_state" }> | null;
}

export function emptyRound(): RoundState {
  return {
    text: "",
    reasoning: "",
    toolCalls: new Map(),
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
    responsesState: null,
    providerState: null,
  };
}
