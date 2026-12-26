/** Adapted from DeepSeek Harness compaction/tool-pairing.ts and
 * compaction-basic/region.ts. Copyright (c) 2026 DeepSeek, MIT.
 * A projected SQLite page is immutable for the life of this selection. Host
 * context nodes (seq=0) stay with the real message that introduced them. */
import type { SessionMessage } from "../../../shared/domain";

export class SessionSurface {
  readonly balanced: number[] = [];
  private readonly answered = new Set<number>();
  private unread: number | undefined;
  private lastReply = -1;
  constructor(
    private readonly nodes: readonly SessionMessage[],
    maxCalls: number,
  ) {
    const pending = new Set<string>();
    const seen = new Set<string>();
    for (const [index, message] of nodes.entries()) {
      // A new user turn closes the previous desktop turn. Its completed
      // evidence must be included in a summary replay on this new request.
      if (message.role === "user" && message.seq !== 0) this.unread = undefined;
      if (message.role === "assistant" && message.parts.length) {
        this.lastReply = index;
        this.unread = undefined;
      }
      for (const part of message.parts) {
        if (part.type === "tool_call") {
          if (
            typeof part.callId !== "string" ||
            !part.callId ||
            part.callId.length > 512 ||
            seen.size >= maxCalls
          )
            throw new Error("单段历史的工具调用标识或数量超过压缩预算；原始记录已保留。");
          if (seen.has(part.callId))
            throw new Error("历史中存在重复的工具调用标识；无法安全压缩，原始记录已保留。");
          seen.add(part.callId);
          pending.add(part.callId);
        } else if (part.type === "tool_result") {
          if (!pending.delete(part.callId))
            throw new Error("历史中存在没有对应调用的工具结果；无法安全压缩，原始记录已保留。");
          if (!pending.size && this.lastReply >= 0) this.unread = this.lastReply;
        }
      }
      if (pending.size) continue;
      if (message.seq === 0) {
        if (this.balanced.at(-1) === index) {
          this.balanced[this.balanced.length - 1] = index + 1;
          if (this.answered.delete(index)) this.answered.add(index + 1);
        }
        continue;
      }
      this.balanced.push(index + 1);
      if (message.role === "assistant" || message.role === "tool") this.answered.add(index + 1);
    }
  }

  /** Partial pages have a continuation beyond this projection. Only a complete
   * surface can identify the live, as yet unread step. */
  get compactable(): number[] {
    const unread = this.unread;
    return this.balanced.filter(
      (cut) =>
        (unread === undefined || cut <= unread) && (this.answered.has(cut) || cut === unread),
    );
  }

  /** Preserve unread results with their originating message and retain the
   * newest whole nodes until the tail budget is reached. Never split a pair. */
  selectCompactableRange(retainTokens: number, price: (node: SessionMessage) => number): number {
    const tailUser = this.nodes.findLastIndex(
      (message) => message.role === "user" && message.seq !== 0,
    );
    if (tailUser > this.lastReply && this.answered.has(tailUser)) return tailUser;
    let keep = this.nodes.length;
    let retained = 0;
    while (keep > 0 && (keep > (this.unread ?? this.nodes.length) || retained < retainTokens)) {
      const node = this.nodes[--keep];
      if (node) retained += price(node);
    }
    const eligible = (cut: number) => this.answered.has(cut) || cut === this.unread;
    // A single large reply may exceed the preferred raw-tail budget. Relax
    // that budget before failing pressure relief, while keeping unread pairs.
    return (
      this.balanced.findLast((cut) => cut <= keep && eligible(cut)) ??
      this.balanced.findLast((cut) => cut <= (this.unread ?? this.nodes.length) && eligible(cut)) ??
      0
    );
  }
}
