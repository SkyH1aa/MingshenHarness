import type { Repository, ToolHistoryEvent } from "../storage/repository";

const MAX_CACHED_SESSIONS = 4;
const MAX_TOOL_EVENTS = 100_000;
const MAX_TOOL_METADATA_BYTES = 16 * 1024 * 1024;
const EVENTS_PER_YIELD = 512;

interface CachedHistory {
  lastSeq: number;
  lastId: string | null;
  rewriteRevision: number;
  externalVersion: number;
  events: ToolHistoryEvent[];
  bytes: number;
}

const caches = new WeakMap<Repository, Map<string, CachedHistory>>();

function cacheFor(repository: Repository): Map<string, CachedHistory> {
  let cache = caches.get(repository);
  if (!cache) {
    cache = new Map();
    caches.set(repository, cache);
  }
  return cache;
}

function eventBytes(event: ToolHistoryEvent): number {
  return (
    128 +
    Buffer.byteLength(event.callId) +
    Buffer.byteLength(event.createdAt) +
    Buffer.byteLength(event.name ?? "") +
    Buffer.byteLength(event.arguments ?? "") +
    Buffer.byteLength(event.effect ?? "")
  );
}

/** Scan authoritative tool metadata without retaining message bodies or guessing old outcomes. */
export async function scanToolHistory(
  repository: Repository,
  sessionId: string,
  visit: (event: ToolHistoryEvent) => void,
  signal?: AbortSignal,
  afterSeq = 0,
): Promise<void> {
  signal?.throwIfAborted();
  const stamp = repository.trackSessionMessageRevision(sessionId);
  const externalVersion = stamp.dataVersion;
  const cache = cacheFor(repository);
  let prior = cache.get(sessionId);
  if (
    prior &&
    (prior.externalVersion !== externalVersion ||
      prior.rewriteRevision !== stamp.rewriteRevision ||
      (prior.lastSeq > 0 &&
        (!prior.lastId || !repository.hasMessageAtSeq(sessionId, prior.lastSeq, prior.lastId))))
  ) {
    cache.delete(sessionId);
    prior = undefined;
  }

  const previousEvents = prior?.events ?? [];
  const additions: ToolHistoryEvent[] = [];
  let bytes = prior?.bytes ?? 0;
  let cursor = prior?.lastSeq ?? repository.verifiedPlainTextPrefix(sessionId);
  for (;;) {
    signal?.throwIfAborted();
    const batch = await repository.toolHistoryBatchAsync(sessionId, cursor, signal);
    for (const event of batch.events) {
      bytes += eventBytes(event);
      if (
        previousEvents.length + additions.length >= MAX_TOOL_EVENTS ||
        bytes > MAX_TOOL_METADATA_BYTES
      )
        throw new Error("历史工具元数据超过安全检查预算，无法确认未完成操作。");
      additions.push(event);
      if (additions.length % EVENTS_PER_YIELD === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        signal?.throwIfAborted();
      }
    }
    cursor = batch.lastSeq;
    if (batch.exhausted) break;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  signal?.throwIfAborted();
  const after = repository.trackSessionMessageRevision(sessionId);
  if (after.revision !== stamp.revision || after.dataVersion !== stamp.dataVersion)
    throw new Error("检查工具历史期间会话数据发生变化，请重试。");
  const last = repository.getLastMessageIdentity(sessionId);
  if ((last?.seq ?? 0) !== cursor) throw new Error("检查工具历史期间会话末尾发生变化，请重试。");

  // Events are ordered by message sequence. A caller with a validated prior
  // boundary can replay only the newly appended messages.
  let low = 0;
  let high = previousEvents.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((previousEvents[middle]?.seq ?? 0) <= afterSeq) low = middle + 1;
    else high = middle;
  }
  let visited = 0;
  for (const events of [previousEvents, additions]) {
    for (let index = events === previousEvents ? low : 0; index < events.length; index++) {
      const event = events[index];
      if (!event || event.seq <= afterSeq) continue;
      visit(event);
      visited += 1;
      if (visited % EVENTS_PER_YIELD === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        signal?.throwIfAborted();
      }
    }
  }
  signal?.throwIfAborted();
  const replayed = repository.trackSessionMessageRevision(sessionId);
  const replayedLast = repository.getLastMessageIdentity(sessionId);
  if (
    replayed.revision !== stamp.revision ||
    replayed.dataVersion !== stamp.dataVersion ||
    replayedLast?.id !== last?.id ||
    replayedLast?.seq !== last?.seq
  )
    throw new Error("回放工具历史期间会话数据发生变化，请重试。");

  cache.delete(sessionId);
  cache.set(sessionId, {
    lastSeq: cursor,
    lastId: last?.id ?? null,
    rewriteRevision: stamp.rewriteRevision,
    externalVersion,
    events: additions.length ? previousEvents.concat(additions) : previousEvents,
    bytes,
  });
  while (cache.size > MAX_CACHED_SESSIONS) {
    const oldest = cache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}
