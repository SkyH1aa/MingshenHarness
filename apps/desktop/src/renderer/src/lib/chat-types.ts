export interface LiveRun {
  runId: string;
  text: string;
  reasoning: string;
  startedAt: number;
  textChunks?: readonly string[];
  reasoningChunks?: readonly string[];
  textTail?: string;
  reasoningTail?: string;
}

export { LIVE_PREVIEW_MARKDOWN_UNITS as MAX_LIVE_PREVIEW_UNITS } from "../../../shared/streamed-text";

export interface SessionUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}
