import type { SessionMessage } from "../../../shared/domain";
import type { SessionMessagePage, SessionMessagePageInput } from "../../../shared/session-catalog";

// Discarded pages remain available from SQLite.
export const HISTORY_WINDOW_LIMIT = 600;
export const HISTORY_WINDOW_CHAR_LIMIT = 8 * 1024 * 1024;
const messageSizes = new WeakMap<object, number>();

export function appendHistoryEvent(
  page: SessionMessagePage,
  message: SessionMessage,
): SessionMessagePage {
  const pageMessage = message.parts.some((part) => part.type === "attachment")
    ? {
        ...message,
        parts: message.parts.map((part, index) => {
          if (part.type !== "attachment") return part;
          const attachment = { ...part.attachment, dataUrl: "" };
          delete attachment.extractedContent;
          delete attachment.documentPageImages;
          return { ...part, storedPartIndex: index, attachment };
        }),
      }
    : message;
  const parts = JSON.stringify(pageMessage.parts);
  const oversized =
    parts.length > 2 * 1024 * 1024 ||
    (parts.length > 512 * 1024 && new TextEncoder().encode(parts).length > 2 * 1024 * 1024);
  const preview = oversized
    ? {
        ...pageMessage,
        parts: [{ type: "text" as const, text: "此消息超过显示预算，原文保留，可按需分段查看。" }],
      }
    : pageMessage;
  return mergeHistoryPage(
    page,
    {
      ...page,
      messages: [preview],
      firstSeq: message.seq,
      lastSeq: message.seq,
      total: page.total + 1,
      totalIsEstimate: true,
      hasLater: false,
      truncatedMessageIds: oversized ? [message.id] : [],
    },
    { afterSeq: page.lastSeq ?? 0 },
  );
}

function messageSize(message: SessionMessagePage["messages"][number]): number {
  let size = messageSizes.get(message);
  if (size === undefined) {
    size = JSON.stringify(message).length;
    messageSizes.set(message, size);
  }
  return size;
}

/** A latest-page read can finish after a newer committed message arrived over IPC. */
export function mergeHistoryReceipt(
  current: SessionMessagePage | null,
  incoming: SessionMessagePage,
  query: Pick<SessionMessagePageInput, "beforeSeq" | "afterSeq" | "aroundMessageId">,
  receivedNewMessages: boolean,
): SessionMessagePage {
  if (
    !receivedNewMessages ||
    !current ||
    current.hasLater ||
    query.beforeSeq !== undefined ||
    query.afterSeq !== undefined ||
    query.aroundMessageId !== undefined ||
    current.lastSeq === null ||
    current.lastSeq <= (incoming.lastSeq ?? 0)
  )
    return mergeHistoryPage(current, incoming, query);
  const end = incoming.lastSeq ?? 0;
  const newer = current.messages.filter((message) => message.seq > end);
  if (newer[0]?.seq !== end + 1) return current;
  return mergeHistoryPage(incoming, { ...current, messages: newer }, { afterSeq: end });
}

export function mergeHistoryPage(
  current: SessionMessagePage | null,
  incoming: SessionMessagePage,
  query: Pick<SessionMessagePageInput, "beforeSeq" | "afterSeq">,
): SessionMessagePage {
  const earlier = query.beforeSeq !== undefined;
  const later = query.afterSeq !== undefined;
  if (!current || (!earlier && !later)) return incoming;
  const existingIds = new Set(current.messages.map((message) => message.id));
  const additions = incoming.messages.filter((message) => !existingIds.has(message.id));
  const combined = earlier
    ? [...additions, ...current.messages]
    : [...current.messages, ...additions];
  let start = 0;
  let end = combined.length;
  let characters = combined.reduce((sum, message) => sum + messageSize(message), 0);
  while (
    end - start > 1 &&
    (end - start > HISTORY_WINDOW_LIMIT || characters > HISTORY_WINDOW_CHAR_LIMIT)
  ) {
    const index = earlier ? --end : start++;
    const removed = combined[index];
    if (removed) characters -= messageSize(removed);
  }
  const messages = combined.slice(start, end);
  const retained = new Set(messages.map((message) => message.id));
  return {
    ...current,
    ...incoming,
    ...(incoming.questions ? {} : current.questions ? { questions: current.questions } : {}),
    ...(incoming.totalQuestions === undefined && current.totalQuestions !== undefined
      ? { totalQuestions: current.totalQuestions }
      : {}),
    messages,
    firstSeq: messages[0]?.seq ?? null,
    lastSeq: messages.at(-1)?.seq ?? null,
    hasEarlier: earlier
      ? additions.length > 0 && incoming.hasEarlier
      : current.hasEarlier || start > 0,
    hasLater: later
      ? additions.length > 0 && incoming.hasLater
      : current.hasLater || end < combined.length,
    truncatedMessageIds: [
      ...new Set([...current.truncatedMessageIds, ...incoming.truncatedMessageIds]),
    ].filter((id) => retained.has(id)),
  };
}
