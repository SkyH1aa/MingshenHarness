import type { MessagePart, SessionMessage } from "../../../shared/domain";

interface OrbitTranscriptEntry {
  messages: SessionMessage[];
  execution: boolean;
  showAssistantHeader: boolean;
}

type ToolCall = Extract<MessagePart, { type: "tool_call" }>;
type ExecutionPart = Extract<MessagePart, { type: "reasoning" | "tool_call" }>;

/** Keep the latest visible turn useful without mounting every older tool log. */
export function latestTranscriptTurnIds(messages: readonly SessionMessage[]): ReadonlySet<string> {
  let start = messages.length - 1;
  while (start > 0 && messages[start]?.role !== "user") start -= 1;
  return new Set(messages.slice(Math.max(0, start)).map((message) => message.id));
}

export function orderedExecutionParts(
  message: SessionMessage,
  visibleCalls: ReadonlySet<ToolCall>,
): Array<{ part: ExecutionPart; index: number }> {
  const result: Array<{ part: ExecutionPart; index: number }> = [];
  message.parts.forEach((part, index) => {
    if (
      (part.type === "reasoning" && part.text.trim()) ||
      (part.type === "tool_call" && visibleCalls.has(part))
    ) {
      result.push({ part, index });
    }
  });
  return result;
}

function invisiblePart(part: MessagePart): boolean {
  return (
    part.type === "responses_state" ||
    part.type === "provider_state" ||
    ((part.type === "text" || part.type === "reasoning") && !part.text.trim())
  );
}

export function orbitTranscript(
  messages: readonly SessionMessage[],
  visibleToolMessageIds: ReadonlySet<string> = new Set(),
): OrbitTranscriptEntry[] {
  return appendTranscript([], messages, 0, visibleToolMessageIds);
}

function appendTranscript(
  prefix: OrbitTranscriptEntry[],
  messages: readonly SessionMessage[],
  start: number,
  visibleToolMessageIds: ReadonlySet<string>,
): OrbitTranscriptEntry[] {
  const entries = prefix.slice();
  const last = entries.at(-1);
  let execution = last?.execution ? last : null;
  let assistantHeaderPending = !last || last.messages.at(-1)?.role === "user";

  for (let index = start; index < messages.length; index += 1) {
    const message = messages[index];
    if (!message) continue;
    if (message.role === "tool" && !visibleToolMessageIds.has(message.id)) continue;
    if (message.role === "assistant" && message.parts.every(invisiblePart)) continue;

    const executionOnly =
      message.role === "assistant" &&
      message.parts.every(
        (part) => invisiblePart(part) || part.type === "tool_call" || part.type === "reasoning",
      );
    const showAssistantHeader = message.role === "assistant" && assistantHeaderPending;
    assistantHeaderPending = message.role === "user";

    if (executionOnly) {
      if (!execution || execution.messages.length >= 20) {
        execution = { messages: [], execution: true, showAssistantHeader };
        entries.push(execution);
      } else if (execution === last) {
        execution = { ...execution, messages: execution.messages.slice() };
        entries[entries.length - 1] = execution;
      }
      execution.messages.push(message);
    } else {
      execution = null;
      entries.push({ messages: [message], execution: false, showAssistantHeader });
    }
  }
  return entries;
}

/** Paged history keeps message references on append. Only a trailing execution group can grow. */
export function createTranscriptSelector() {
  let previous: readonly SessionMessage[] = [];
  let visible: ReadonlySet<string> = new Set();
  let entries: OrbitTranscriptEntry[] = [];
  return (messages: readonly SessionMessage[], visibleToolIds: ReadonlySet<string>) => {
    const sameVisibility =
      visible === visibleToolIds ||
      (visible.size === visibleToolIds.size && [...visible].every((id) => visibleToolIds.has(id)));
    if (sameVisibility && messages === previous) return entries;
    const startsWithHistory =
      sameVisibility &&
      previous.length <= messages.length &&
      previous.every((message, index) => messages[index] === message);
    entries = startsWithHistory
      ? appendTranscript(entries, messages, previous.length, visibleToolIds)
      : orbitTranscript(messages, visibleToolIds);
    previous = messages;
    visible = visibleToolIds;
    return entries;
  };
}
