"use strict";

const { isMainThread, parentPort, workerData } = require("node:worker_threads");

const MAX_ARGUMENT_BYTES = 1024 * 1024;
const MAX_METADATA_BYTES = 2 * 1024 * 1024;
const MAX_EVENTS = 4096;
const MAX_ROW_BYTES = 64 * 1024 * 1024;
const MAX_BATCH_BYTES = 1024 * 1024;
const MAX_ROWS = 32;

function error(code) {
  const value = new Error(code);
  value.code = code;
  return value;
}

function validRow(row) {
  return (
    row &&
    typeof row === "object" &&
    typeof row.id === "string" &&
    row.id.length > 0 &&
    row.id.length <= 1024 &&
    typeof row.sessionId === "string" &&
    row.sessionId.length > 0 &&
    row.sessionId.length <= 1024 &&
    Number.isSafeInteger(row.seq) &&
    row.seq > 0 &&
    typeof row.createdAt === "string" &&
    row.createdAt.length <= 1024 &&
    Number.isSafeInteger(row.bytes) &&
    row.bytes >= 0 &&
    row.bytes <= MAX_ROW_BYTES
  );
}

function validateRows(rows) {
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(validRow))
    throw error("TOOL_HISTORY_INVALID_ROWS");
  const seen = new Set();
  let bytes = 0;
  for (const row of rows) {
    if (seen.has(row.id)) throw error("TOOL_HISTORY_INVALID_ROWS");
    seen.add(row.id);
    bytes += row.bytes;
  }
  if (bytes > MAX_BATCH_BYTES && rows.length !== 1)
    throw error("TOOL_HISTORY_BATCH_LIMIT");
}

function eventBytes(event) {
  return (
    128 +
    Buffer.byteLength(event.callId) +
    Buffer.byteLength(event.createdAt) +
    Buffer.byteLength(event.name ?? "") +
    Buffer.byteLength(event.arguments ?? "") +
    Buffer.byteLength(event.effect ?? "")
  );
}

function parseToolHistoryParts(partsJson, row) {
  if (
    typeof partsJson !== "string" ||
    !row ||
    !Number.isSafeInteger(row.seq) ||
    row.seq <= 0 ||
    typeof row.createdAt !== "string"
  )
    throw error("TOOL_HISTORY_CORRUPT");
  let parts;
  try {
    parts = JSON.parse(partsJson);
  } catch {
    throw error("TOOL_HISTORY_CORRUPT");
  }
  if (!Array.isArray(parts)) throw error("TOOL_HISTORY_CORRUPT");
  const events = [];
  let metadataBytes = 0;
  for (const part of parts) {
    if (!part || typeof part !== "object" || Array.isArray(part)) continue;
    if (part.type !== "tool_call" && part.type !== "tool_result") continue;
    if (typeof part.callId !== "string" || !part.callId)
      throw error("TOOL_HISTORY_INVALID_CALL_ID");
    let event;
    if (part.type === "tool_call") {
      if (typeof part.name !== "string" || !part.name)
        throw error("TOOL_HISTORY_INVALID_CALL");
      let args = part.arguments;
      if (args && typeof args === "object") {
        args = JSON.stringify(args, (_key, value) => {
          if (typeof value === "number" && !Number.isFinite(value))
            throw error("TOOL_HISTORY_INVALID_CALL");
          return value;
        });
      }
      if (typeof args !== "string" || Buffer.byteLength(args) > MAX_ARGUMENT_BYTES)
        throw error("TOOL_HISTORY_INVALID_CALL");
      event = {
        seq: row.seq,
        createdAt: row.createdAt,
        type: "tool_call",
        callId: part.callId,
        name: part.name,
        arguments: args,
      };
    } else {
      event = {
        seq: row.seq,
        createdAt: row.createdAt,
        type: "tool_result",
        callId: part.callId,
        // SQLite json_extract returned 0 for false/zero; missing/null was not 0.
        isError: part.isError !== false && part.isError !== 0,
      };
      if (part.outcome && typeof part.outcome.effect === "string")
        event.effect = part.outcome.effect;
    }
    metadataBytes += eventBytes(event);
    if (events.length >= MAX_EVENTS || metadataBytes > MAX_METADATA_BYTES)
      throw error("TOOL_HISTORY_METADATA_LIMIT");
    events.push(event);
  }
  return events;
}

function readRows(databasePath, rows) {
  validateRows(rows);
  const { DatabaseSync } = require("node:sqlite");
  const database = new DatabaseSync(databasePath, { readOnly: true, allowExtension: false });
  try {
    database.exec(
      "PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA cache_size=-8192; PRAGMA mmap_size=0; BEGIN;",
    );
    const read = database.prepare(
      "SELECT parts_json, created_at FROM messages WHERE id=? AND session_id=? AND seq=? AND octet_length(parts_json)=?",
    );
    const result = [];
    let count = 0;
    let bytes = 0;
    for (const row of rows) {
      const stored = read.get(row.id, row.sessionId, row.seq, row.bytes);
      if (!stored || stored.created_at !== row.createdAt || typeof stored.parts_json !== "string")
        throw error("TOOL_HISTORY_CHANGED");
      const events = parseToolHistoryParts(stored.parts_json, row);
      for (const event of events) {
        count++;
        bytes += eventBytes(event);
        if (count > MAX_EVENTS || bytes > MAX_METADATA_BYTES)
          throw error("TOOL_HISTORY_METADATA_LIMIT");
      }
      result.push({ id: row.id, seq: row.seq, events });
    }
    database.exec("COMMIT");
    return result;
  } finally {
    database.close();
  }
}

module.exports = { parseToolHistoryParts };

if (!isMainThread && workerData?.kind === "mingshen-tool-history-v1") {
  try {
    const rows = readRows(workerData.databasePath, workerData.rows);
    parentPort.postMessage({ ok: true, rows });
  } catch (cause) {
    const code = typeof cause?.code === "string" && /^TOOL_HISTORY_[A-Z_]+$/.test(cause.code)
      ? cause.code
      : "TOOL_HISTORY_READ_FAILED";
    parentPort.postMessage({ ok: false, code });
  }
}
