import type { ModelStreamEvent } from "./model-stream";

// Retried requests start from the beginning. Track sizes, not model content,
// so replaying a partial response in different chunks cannot renew retries.
export class ModelAttemptProgress {
  private readonly toolLengths = new Map<number, number>();
  private readonly lengths = { text_delta: 0, reasoning_delta: 0, tools: 0 };

  constructor(
    private readonly furthest: { text_delta: number; reasoning_delta: number; tools: number },
  ) {}

  observe(event: ModelStreamEvent): "empty" | "replay" | "advanced" {
    let channel: keyof typeof this.lengths;
    if (event.type === "text_delta" || event.type === "reasoning_delta") {
      channel = event.type;
      const added = event.text.replace(/\s+/g, "").length;
      if (!added) return "empty";
      this.lengths[channel] += added;
    } else if (event.type === "tool_call_arguments_delta" || event.type === "tool_call_arguments") {
      channel = "tools";
      const previous = this.toolLengths.get(event.index) ?? 0;
      // Gateways can finish a series of deltas with the complete argument snapshot.
      const size =
        event.type === "tool_call_arguments_delta"
          ? previous + event.delta.replace(/\s+/g, "").length
          : event.arguments.replace(/\s+/g, "").length;
      if (size === previous) return "empty";
      this.toolLengths.set(event.index, size);
      this.lengths.tools += size - previous;
      if (!size) return "empty";
    } else return "empty";
    if (this.lengths[channel] <= this.furthest[channel]) return "replay";
    this.furthest[channel] = this.lengths[channel];
    return "advanced";
  }
}
