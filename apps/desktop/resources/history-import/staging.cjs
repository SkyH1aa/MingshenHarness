"use strict";

const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const BYTE_BUDGET = 10 * 1024 ** 3;
const MAX_SESSIONS = 100_000;
const MAX_MESSAGES = 5_000_000;
const MAX_MESSAGE_BYTES = 8 * 1024 ** 2;
const MAX_RECORD_BYTES = 32 * 1024 ** 2;

function fail() { throw new Error("HISTORY_SOURCE_BUDGET_EXCEEDED"); }
function iso(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || value.length > 80 || !Number.isFinite(Date.parse(value))) throw new Error("Invalid history timestamp.");
  return new Date(value).toISOString();
}
function label(value, maximum) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maximum || /[\x00-\x1f\x7f-\x9f]/.test(value.trim())) throw new Error("Invalid history metadata.");
  return value.trim();
}
function normalizedMessage(value) {
  if (!value || typeof value !== "object" || !["user", "assistant"].includes(value.role) ||
      typeof value.text !== "string" || !value.text || value.text.includes("\0") ||
      value.kind !== undefined && !["text", "tool", "note"].includes(value.kind)) throw new Error("Invalid history message.");
  const raw = { role: value.role, text: value.text, createdAt: iso(value.createdAt), kind: value.kind ?? "text" };
  const prefix = raw.kind === "tool" ? "[历史工具记录，仅供阅读]\n" : raw.kind === "note" ? "[历史备注，仅供阅读]\n" : "";
  const bytes = Buffer.byteLength(prefix + raw.text);
  if (bytes > MAX_MESSAGE_BYTES) fail();
  return { raw, bytes };
}

function storageFailure(error) {
  if (!error || typeof error !== "object") error = new Error("History staging storage failed.");
  if (error.code !== "HISTORY_STAGING_FAILED") {
    error.historyCode = error.code;
    error.code = "HISTORY_STAGING_FAILED";
  }
  throw error;
}

function guardedStorage(database) {
  const call = (action) => { try { return action(); } catch (error) { storageFailure(error); } };
  return {
    exec(sql) { return call(() => database.exec(sql)); },
    close() { return call(() => database.close()); },
    prepare(sql) {
      const statement = call(() => database.prepare(sql));
      return {
        run(...args) { return call(() => statement.run(...args)); },
        get(...args) { return call(() => statement.get(...args)); },
        *iterate(...args) {
          try { yield* statement.iterate(...args); } catch (error) { storageFailure(error); }
        },
      };
    },
  };
}

function createStaging(databaseFile, onProgress = () => {}) {
  const db = guardedStorage(new DatabaseSync(databaseFile, { allowExtension: false }));
  db.exec(`PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; PRAGMA synchronous=NORMAL;
    PRAGMA cache_size=-8192; PRAGMA mmap_size=0; PRAGMA temp_store=FILE;
    CREATE TABLE sessions (seq INTEGER PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE messages (session_seq INTEGER NOT NULL, ordinal INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(session_seq, ordinal)) WITHOUT ROWID;
    CREATE TABLE buffers (buffer_id INTEGER NOT NULL, ordinal INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(buffer_id, ordinal)) WITHOUT ROWID;
    CREATE TABLE scratch (store_id INTEGER NOT NULL, key TEXT NOT NULL, position INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(store_id, key)) WITHOUT ROWID;
    CREATE INDEX scratch_order ON scratch(store_id, position);`);
  const addBuffer = db.prepare("INSERT INTO buffers VALUES(?,?,?)");
  const getBuffer = db.prepare("SELECT data FROM buffers WHERE buffer_id=? AND ordinal=?");
  const updateBuffer = db.prepare("UPDATE buffers SET data=? WHERE buffer_id=? AND ordinal=?");
  const bufferRows = db.prepare("SELECT data FROM buffers WHERE buffer_id=? ORDER BY ordinal");
  const reverseBufferRows = db.prepare("SELECT data FROM buffers WHERE buffer_id=? ORDER BY ordinal DESC");
  const addScratch = db.prepare("INSERT INTO scratch VALUES(?,?,?,?) ON CONFLICT(store_id,key) DO UPDATE SET data=excluded.data");
  const getScratch = db.prepare("SELECT data FROM scratch WHERE store_id=? AND key=?");
  const scratchRows = db.prepare("SELECT key,data FROM scratch WHERE store_id=? ORDER BY position");
  const reverseScratchRows = db.prepare("SELECT key,data FROM scratch WHERE store_id=? ORDER BY position DESC");
  const addSession = db.prepare("INSERT INTO sessions(seq,data) VALUES(?,?)");
  const addMessage = db.prepare("INSERT INTO messages VALUES(?,?,?)");
  let sequence = 0;
  let bufferId = 0;
  let scratchId = 0;
  let liveBytes = 0;
  let scratchBytes = 0;
  let recordsProcessed = 0;
  let totals = { sessions: 0, messages: 0, bytes: 0 };
  let checkpoint;
  let closed = false;
  const active = new Set();
  function advanced() {
    recordsProcessed++;
    if (recordsProcessed % 256 === 0) onProgress({ ...totals, recordsProcessed });
  }
  function charge(delta, kind = "buffer") {
    const current = kind === "scratch" ? scratchBytes : liveBytes;
    if (delta > BYTE_BUDGET - current) fail();
    if (kind === "scratch") scratchBytes += delta;
    else liveBytes += delta;
  }
  function serialize(value) {
    const data = JSON.stringify(value);
    if (typeof data !== "string" || Buffer.byteLength(data) > MAX_RECORD_BYTES) fail();
    return data;
  }
  function createMessages() {
    const id = ++bufferId;
    let count = 0;
    let bytes = 0;
    let disposed = false;
    const guard = () => { if (disposed) throw new Error("History buffer was disposed."); };
    const target = {
      get length() { return count; },
      set length(value) { this.truncate(value); },
      get byteLength() { return bytes; },
      push(...values) {
        guard();
        for (const value of values) {
          if (count >= MAX_MESSAGES) fail();
          const data = serialize(value);
          const size = Buffer.byteLength(data);
          charge(size);
          try { addBuffer.run(id, count, data); }
          catch (error) { charge(-size); throw error; }
          count++;
          bytes += size;
          advanced();
        }
        return count;
      },
      get(index) {
        guard();
        if (!Number.isSafeInteger(index) || index < 0 || index >= count) return undefined;
        const row = getBuffer.get(id, index);
        return row ? JSON.parse(row.data) : undefined;
      },
      at(index) { return this.get(index < 0 ? count + index : index); },
      set(index, value) {
        guard();
        if (!Number.isSafeInteger(index) || index < 0 || index >= count) throw new Error("Invalid history buffer index.");
        const previous = getBuffer.get(id, index);
        const data = serialize(value);
        const delta = Buffer.byteLength(data) - Buffer.byteLength(previous.data);
        charge(delta);
        try { updateBuffer.run(data, id, index); }
        catch (error) { charge(-delta); throw error; }
        bytes += delta;
        advanced();
      },
      pop() {
        guard();
        if (!count) return undefined;
        const value = this.get(count - 1);
        this.truncate(count - 1);
        return value;
      },
      truncate(length) {
        guard();
        if (!Number.isSafeInteger(length) || length < 0 || length > count) throw new Error("Invalid history buffer length.");
        const removed = Number(db.prepare("SELECT coalesce(sum(length(CAST(data AS BLOB))),0) AS bytes FROM buffers WHERE buffer_id=? AND ordinal>=?").get(id, length).bytes);
        db.prepare("DELETE FROM buffers WHERE buffer_id=? AND ordinal>=?").run(id, length);
        count = length;
        bytes -= removed;
        charge(-removed);
      },
      splice(start) {
        if (start < 0) start = Math.max(0, count + start);
        this.truncate(Math.min(count, start));
        return [];
      },
      slice(start = 0, end = count) {
        guard();
        start = start < 0 ? Math.max(0, count + start) : start;
        end = end < 0 ? Math.max(0, count + end) : Math.min(end, count);
        if (end - start > 10_000) throw new Error("Use a history iterator for large buffers.");
        return Array.from({ length: Math.max(0, end - start) }, (_, index) => this.get(start + index));
      },
      find(predicate) { let index = 0; for (const value of this) { if (predicate(value, index++)) return value; } },
      *values(options = {}) {
        guard();
        const statement = options.reverse ? reverseBufferRows : bufferRows;
        for (const row of statement.iterate(id)) yield JSON.parse(row.data);
      },
      [Symbol.iterator]() { return this.values(); },
      dispose() {
        if (disposed) return;
        db.prepare("DELETE FROM buffers WHERE buffer_id=?").run(id);
        charge(-bytes);
        count = bytes = 0;
        disposed = true;
        active.delete(target);
      },
    };
    active.add(target);
    return new Proxy(target, {
      get(object, key) { return typeof key === "string" && /^(0|[1-9]\d*)$/.test(key) ? object.get(Number(key)) : Reflect.get(object, key); },
      set(object, key, value) {
        if (typeof key === "string" && /^(0|[1-9]\d*)$/.test(key)) object.set(Number(key), value);
        else Reflect.set(object, key, value);
        return true;
      },
    });
  }
  function createScratchStore() {
    const id = ++scratchId;
    let next = 0;
    let count = 0;
    let bytes = 0;
    let disposed = false;
    const guard = () => { if (disposed) throw new Error("History scratch store was disposed."); };
    const store = {
      get size() { return count; },
      get(key) { guard(); const row = getScratch.get(id, String(key)); return row ? JSON.parse(row.data) : undefined; },
      has(key) { guard(); return !!getScratch.get(id, String(key)); },
      put(key, value) {
        guard();
        key = String(key);
        if (Buffer.byteLength(key) > 2048 || key.includes("\0")) throw new Error("Invalid history scratch key.");
        const data = serialize(value);
        const previous = getScratch.get(id, key);
        if (!previous && count >= MAX_MESSAGES) fail();
        const delta = Buffer.byteLength(data) - (previous ? Buffer.byteLength(previous.data) : 0);
        charge(delta, "scratch");
        try { addScratch.run(id, key, next, data); }
        catch (error) { charge(-delta, "scratch"); throw error; }
        next++;
        bytes += delta;
        if (!previous) count++;
        advanced();
      },
      delete(key) {
        guard(); key = String(key);
        const previous = getScratch.get(id, key);
        if (!previous) return false;
        db.prepare("DELETE FROM scratch WHERE store_id=? AND key=?").run(id, key);
        const removed = Buffer.byteLength(previous.data);
        bytes -= removed; count--; charge(-removed, "scratch");
        return true;
      },
      *entries(options = {}) {
        guard();
        const statement = options.reverse ? reverseScratchRows : scratchRows;
        for (const row of statement.iterate(id)) yield [row.key, JSON.parse(row.data)];
      },
      *values(options = {}) { for (const [, value] of this.entries(options)) yield value; },
      dispose() {
        if (disposed) return;
        db.prepare("DELETE FROM scratch WHERE store_id=?").run(id);
        charge(-bytes, "scratch"); bytes = count = 0; disposed = true; active.delete(store);
      },
    };
    active.add(store);
    return store;
  }
  function writeSession(session) {
    if (totals.sessions >= MAX_SESSIONS) fail();
    const sourceId = label(session.sourceId, 2048);
    const title = label(session.title, 256);
    const origin = label(session.origin, 4096);
    const createdAt = iso(session.createdAt);
    const updatedAt = iso(session.updatedAt);
    if (session.workspacePath !== null && typeof session.workspacePath !== "string") throw new Error("Invalid history workspace.");
    if (!session.messages || typeof session.messages[Symbol.iterator] !== "function") throw new Error("Invalid history messages.");
    const seq = ++sequence;
    const hash = createHash("sha256");
    hash.update(JSON.stringify([session.source, sourceId, session.workspacePath, title, createdAt, updatedAt, session.archived === true]).slice(0, -1)).update(",[");
    let count = 0;
    let bytes = 0;
    let excerpt = "";
    let fallbackExcerpt = "";
    db.exec("SAVEPOINT history_session");
    try {
      for (const value of session.messages) {
        const { raw, bytes: size } = normalizedMessage(value);
        if (count + totals.messages >= MAX_MESSAGES || size > BYTE_BUDGET - totals.bytes - bytes) fail();
        const data = JSON.stringify(raw);
        if (count) hash.update(",");
        hash.update(data);
        addMessage.run(seq, count++, data);
        bytes += size;
        if (raw.kind === "text") {
          if (!fallbackExcerpt) fallbackExcerpt = Array.from(raw.text.slice(0, 400)).slice(0, 200).join("");
          if (!excerpt && raw.role === "user") excerpt = Array.from(raw.text.slice(0, 400)).slice(0, 200).join("");
        }
        recordsProcessed++;
        if (count % 256 === 0) onProgress({ ...totals, messages: totals.messages + count, bytes: totals.bytes + bytes, recordsProcessed });
      }
      if (!count) throw new Error("Empty history session.");
      hash.update("]]");
      const { messages: _messages, ...metadata } = session;
      const data = { ...metadata, sourceId, title, origin, createdAt, updatedAt, archived: session.archived === true,
        messageCount: count, byteCount: bytes, excerpt: excerpt || fallbackExcerpt, digest: hash.digest("hex") };
      const encoded = JSON.stringify(data);
      if (Buffer.byteLength(encoded) > 64 * 1024) throw new Error("Invalid history metadata size.");
      addSession.run(seq, encoded);
      db.exec("RELEASE history_session");
      totals = { sessions: totals.sessions + 1, messages: totals.messages + count, bytes: totals.bytes + bytes };
      session.messages.dispose?.();
      onProgress({ ...totals, recordsProcessed });
      return seq;
    } catch (error) { db.exec("ROLLBACK TO history_session; RELEASE history_session"); throw error; }
  }
  function stageSession(session) {
    try { return writeSession(session); }
    catch (error) { storageFailure(error); }
  }
  function removeStagedSession(seq) {
    if (!Number.isSafeInteger(seq)) throw new Error("Invalid history handle.");
    const row = db.prepare("SELECT data FROM sessions WHERE seq=?").get(seq);
    if (!row) return;
    const data = JSON.parse(row.data);
    db.prepare("DELETE FROM messages WHERE session_seq=?").run(seq);
    db.prepare("DELETE FROM sessions WHERE seq=?").run(seq);
    totals.sessions--; totals.messages -= data.messageCount; totals.bytes -= data.byteCount;
  }
  function markStagedSessionsForReview(handles, warning) {
    for (const seq of handles) {
      const row = db.prepare("SELECT data FROM sessions WHERE seq=?").get(seq);
      if (!row) continue;
      const data = JSON.parse(row.data);
      data.requiresReview = true;
      data.warnings = [...new Set([...data.warnings, warning])].slice(0, 32);
      db.prepare("UPDATE sessions SET data=? WHERE seq=?").run(JSON.stringify(data), seq);
    }
  }
  function disposeBuffers() { for (const item of [...active]) item.dispose(); }
  return {
    createMessages, createScratchStore, stageSession, removeStagedSession, markStagedSessionsForReview,
    usage() { return { ...totals, recordsProcessed }; },
    beginSource() { checkpoint = { ...totals }; db.exec("SAVEPOINT history_source"); },
    commitSource() { disposeBuffers(); db.exec("RELEASE history_source"); checkpoint = undefined; },
    rollbackSource() {
      disposeBuffers(); db.exec("ROLLBACK TO history_source; RELEASE history_source");
      totals = checkpoint; checkpoint = undefined;
    },
    close() {
      if (closed) return;
      closed = true;
      try { disposeBuffers(); } finally { db.close(); }
    },
  };
}

module.exports = { createStaging, normalizedMessage, BYTE_BUDGET, MAX_SESSIONS, MAX_MESSAGES };
