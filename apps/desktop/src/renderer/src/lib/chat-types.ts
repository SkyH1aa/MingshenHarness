export interface LiveRun {
  runId: string;
  text: string;
  reasoning: string;
  startedAt: number;
  textTruncated?: boolean;
  reasoningTruncated?: boolean;
}

const MAX_LIVE_PREVIEW_UNITS = 32 * 1024;

/** Keep the visible stream bounded; persisted messages retain the complete content. */
export function appendLivePreview(
  existing: string,
  delta: string,
  wasTruncated = false,
): { text: string; truncated: boolean } {
  if (wasTruncated) return { text: existing, truncated: true };
  const available = Math.max(0, MAX_LIVE_PREVIEW_UNITS - existing.length);
  if (delta.length <= available) return { text: existing + delta, truncated: false };
  if (available === 0) {
    const previous = existing.charCodeAt(existing.length - 1);
    const next = delta.charCodeAt(0);
    return {
      text:
        previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
          ? existing.slice(0, -1)
          : existing,
      truncated: true,
    };
  }
  let end = available;
  const previous = delta.charCodeAt(end - 1);
  const next = delta.charCodeAt(end);
  if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end -= 1;
  return { text: existing + delta.slice(0, end), truncated: true };
}

export interface SessionUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}
