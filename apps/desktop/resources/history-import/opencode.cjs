"use strict";

// Readers use only the session tables in the public OpenCode schema. Credentials,
// provider state, instructions, blobs and event logs are never queried.
const path = require("node:path");
const { createHash } = require("node:crypto");
const { validPath } = require("./safe-io.cjs");

const MAX_SESSIONS = 100000;
const MAX_MESSAGES = 5000000;
const MAX_SESSION_MESSAGES = 5000000;
const MAX_PARTS = 10000000;
const MAX_CELL = 8 * 1024 * 1024;
const MAX_INPUT = 10 * 1024 * 1024 * 1024;
const MAX_OUTPUT = 10 * 1024 * 1024 * 1024;
const MAX_TEXT = 8 * 1024 * 1024 - 256;
const MAX_TOOL = 8 * 1024 * 1024 - 256;
const BUDGET = "HISTORY_SOURCE_BUDGET_EXCEEDED";
const PARTIAL_SESSION = "该会话达到本次扫描预算，仅保留部分记录；其余记录未读取或未保留，请在原应用核对。";
const PARTIAL_SOURCE = "OpenCode 历史达到本次扫描预算，仅显示已读取的部分；不完整会话须核对后手动选择，可单独扫描该来源重试。";
const INCOMPLETE_STORAGE = "OpenCode 旧版 JSON 历史未能完整扫描，仅显示已读取的部分；请在原应用核对后手动选择，必要时单独扫描该来源重试。";

function object(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function parse(value) {
  if (typeof value !== "string") return null;
  try {
    const result = JSON.parse(value);
    return result && typeof result === "object" && !Array.isArray(result) ? result : null;
  } catch { return null; }
}

function clean(value, limit, warnings) {
  if (typeof value !== "string") return "";
  const result = value.replace(/data:[^\s,;]{1,120}(?:;[^\s,]{1,80})?;base64,[a-z0-9+/=_-]+/gi, "[附件数据已省略]")
    .replace(/\b[a-zA-Z0-9+/=_-]{1024,}\b/g, "[长编码内容已省略]")
    .replace(/\0/g, "");
  if (result !== value) warnings.add("部分附件数据、长编码内容或无效字符已省略。");
  const bytes = Buffer.from(result, "utf8");
  if (bytes.length <= limit) return result;
  warnings.add("部分消息或工具输出超过长度限制，内容已截断。");
  return new TextDecoder().decode(bytes.subarray(0, limit), { stream: true });
}

function title(value) {
  const result = typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim() : "";
  return result.slice(0, 256) || "OpenCode 会话";
}

function iso(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function internal(value) {
  return /^\s*(?:<environment_context>|<user_instructions>|<permissions instructions>|<app-context>|# AGENTS\.md instructions\b|<system-reminder\b)/i.test(value);
}

function visible(record) {
  const metadata = object(record.metadata);
  return record.synthetic !== true && record.ignored !== true && record.visibility !== "model-only" &&
    metadata.visibility !== "model-only" && metadata.uiVisibility !== "hidden" &&
    metadata.transcriptVisibility !== "hidden";
}

function toolText(part, warnings) {
  const state = object(part.state);
  const name = clean(part.tool || part.name || "工具", 256, warnings).replace(/[\r\n]/g, " ");
  const status = clean(state.status || "unknown", 64, warnings);
  let input = "";
  try { input = typeof state.input === "string" ? state.input : JSON.stringify(state.input ?? {}); } catch { /* omit */ }
  let output = typeof state.output === "string" ? state.output : "";
  if (!output && Array.isArray(state.content)) output = state.content.map((item) => object(item).type === "text" ? object(item).text : "").filter((item) => typeof item === "string").join("\n");
  if (!output && typeof state.error === "string") output = state.error;
  if (!output && typeof object(state.error).message === "string") output = state.error.message;
  const body = [`工具：${name}`, `状态：${status}`, input ? `参数：${input}` : "", output ? `结果：${output}` : ""].filter(Boolean).join("\n");
  if (Array.isArray(state.attachments) && state.attachments.length) warnings.add("附件引用未导入，请在原应用查看。");
  return clean(body, MAX_TOOL, warnings);
}

function appendPart(messages, role, part, timestamp, warnings, budget) {
  const item = object(part);
  if (!visible(item)) return;
  if (item.type === "text") {
    const text = clean(item.text, MAX_TEXT, warnings);
    if (text && !internal(text)) push(messages, role, text, timestamp, "text", budget);
    else if (text) warnings.add("部分内部指令或上下文已过滤。");
  } else if (item.type === "tool" && role === "assistant") {
    warnings.add("工具调用仅作为历史记录导入，不会重新执行。");
    push(messages, "assistant", toolText(item, warnings), timestamp, "tool", budget);
  } else if (item.type === "file" || item.type === "image") {
    warnings.add("附件引用未导入，请在原应用查看。");
  } else if (item.type !== "reasoning" && !["step-start", "step-finish", "snapshot", "patch"].includes(item.type)) {
    warnings.add("部分非文本或未知类型的消息内容未导入。");
  }
}

function push(messages, role, text, timestamp, kind, budget) {
  if (!text || !text.trim()) return;
  if (++budget.outputMessages > budget.maxMessages || messages.length >= MAX_SESSION_MESSAGES) throw new Error(BUDGET);
  budget.outputBytes += Buffer.byteLength(text, "utf8");
  if (budget.outputBytes > budget.maxOutput) throw new Error(BUDGET);
  messages.push({ role, text, createdAt: iso(timestamp), kind });
}

function checkedJson(value, budget) {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > MAX_CELL) return null;
  budget.inputBytes += Buffer.byteLength(value, "utf8");
  if (budget.inputBytes > budget.maxInput) throw new Error(BUDGET);
  return parse(value);
}

function table(db, name, required) {
  if (!["session", "session_v2", "session_message", "session_part", "message", "part"].includes(name)) throw new Error("invalid table");
  const row = db.prepare("SELECT type, CASE WHEN length(CAST(sql AS BLOB))<=131072 THEN sql END AS sql FROM sqlite_schema WHERE name = ? COLLATE BINARY").get(name);
  if (!row) return null;
  if (row.type !== "table" || typeof row.sql !== "string" || !/^\s*CREATE\s+TABLE\b/i.test(row.sql)) throw new Error("invalid history schema");
  const columns = new Set();
  let count = 0;
  for (const column of db.prepare(`PRAGMA table_xinfo('${name}')`).iterate()) {
    if (++count > 256 || typeof column.name !== "string" || Buffer.byteLength(column.name) > 1024) throw new Error("invalid history schema");
    if (column.hidden === 0) columns.add(column.name);
  }
  if (!required.every((column) => columns.has(column))) throw new Error("invalid history schema");
  return columns;
}

function textColumn(name, bytes = 8192) {
  return `CASE WHEN typeof(${name})='text' AND length(CAST(${name} AS BLOB))<=${bytes} THEN ${name} END AS ${name}`;
}

function rowTime(name, alias = name) {
  return `CASE WHEN typeof(${name}) IN ('integer','real') AND ${name} BETWEEN -8640000000000000 AND 8640000000000000 THEN ${name} END AS ${alias}`;
}

function bounded(value, maximum) {
  return Number.isSafeInteger(value) && value >= 0 ? Math.min(value, maximum) : maximum;
}

function newBudget(limits = {}) {
  return { rows: 0, parts: 0, inputBytes: 0, outputMessages: 0, outputBytes: 0,
    maxMessages: bounded(limits.messages, MAX_MESSAGES), maxOutput: bounded(limits.outputBytes, MAX_OUTPUT),
    maxInput: bounded(limits.readBytes, MAX_INPUT) };
}

function budgetError(error) {
  return error?.code !== "HISTORY_STAGING_FAILED" &&
    (error?.message === BUDGET || error?.code === "HISTORY_READ_BUDGET");
}

function fitSession(session, maxBytes) {
  // Never serialize an entire conversation into one string. Message collections
  // can be disk-backed during a large scan.
  const fit = () => {
    let bytes = Buffer.byteLength(JSON.stringify({ ...session, messages: [] }), "utf8");
    let count = 0;
    for (const message of session.messages) {
      const addition = Buffer.byteLength(JSON.stringify(message), "utf8") + (count ? 1 : 0);
      if (bytes + addition > maxBytes) break;
      bytes += addition;
      count++;
    }
    return { count, bytes };
  };
  let result = fit();
  if (result.count === session.messages.length && result.bytes <= maxBytes)
    return { session, partial: false, bytes: result.bytes };
  session.requiresReview = true;
  session.warnings = [...new Set([...session.warnings, PARTIAL_SESSION])].slice(-20);
  result = fit();
  if (typeof session.messages.truncate === "function") session.messages.truncate(result.count);
  else session.messages.length = result.count;
  return { session: result.count ? session : null, partial: true, bytes: result.bytes };
}

function readDb(db, database, limits = {}, io = {}) {
  const budget = newBudget(limits);
  const maxSessions = bounded(limits.sessions, MAX_SESSIONS);
  const warnings = new Set();
  const modern = table(db, "session_v2", ["id", "directory", "title", "time_created", "time_updated"]);
  // The upstream migration retains the V1 tables even after a V2 session is
  // deleted. Once V2 exists, treating V1 as a fallback can resurrect history.
  const old = modern ? null : table(db, "session", ["id", "directory", "title", "time_created", "time_updated"]);
  if (modern && db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'session' COLLATE BINARY LIMIT 1").get()) {
    warnings.add("检测到新版历史表，已跳过保留的旧版历史以避免恢复已删除会话；缺失的会话请在 OpenCode 中完成迁移后重试。");
  }
  const v2 = table(db, "session_message", ["id", "session_id", "type", "seq", "time_created", "data"]);
  const split = v2 ? table(db, "session_part", ["message_id", "session_id", "ordinal", "type", "data"]) : null;
  const v1message = modern ? null : table(db, "message", ["id", "session_id", "data"]);
  const v1part = modern ? null : table(db, "part", ["id", "message_id", "session_id", "data"]);
  const v1time = v1message?.has("time_created") ? "time_created" : v1message?.has("created_at") ? "created_at" : null;
  if (modern && !v2) throw new Error("missing current session messages");
  if (!modern && !old) throw new Error("missing sessions");
  if (!v2 && !(old && v1message && v1part)) throw new Error("missing messages");
  if (!!v1message !== !!v1part) throw new Error("incomplete legacy messages");
  if (v1message && !v1time) throw new Error("missing legacy message time");

  const v2Messages = v2 && db.prepare(`SELECT ${textColumn("id", 1024)}, ${textColumn("type", 128)}, ${rowTime("time_created")}, ${textColumn("data", MAX_CELL)} FROM session_message WHERE session_id=? ORDER BY seq, id LIMIT ?`);
  const splitParts = split && db.prepare(`SELECT ${textColumn("type", 128)}, ${textColumn("data", MAX_CELL)} FROM session_part WHERE session_id=? AND message_id=? ORDER BY ordinal LIMIT ?`);
  const v1Messages = v1message && db.prepare(`SELECT ${textColumn("id", 1024)}, ${rowTime(v1time, "time_created")}, ${textColumn("data", MAX_CELL)} FROM message WHERE session_id=? ORDER BY ${v1time}, id LIMIT ?`);
  const v1Parts = v1part && db.prepare(`SELECT ${textColumn("data", MAX_CELL)} FROM part WHERE session_id=? AND message_id=? ORDER BY id LIMIT ?`);
  const result = [];
  const seen = new Set();
  let limited = false;
  let committedBytes = 0;
  let emitted = 0;
  let emittedMessages = 0;

  try {
  for (const [name, columns, mode] of [["session_v2", modern, "v2"], ["session", old, "mixed"]]) {
    if (!columns) continue;
    const marker = (field) => columns.has(field) ? `${field} IS NOT NULL` : "0";
    const archived = columns.has("time_archived") ? "time_archived IS NOT NULL" : "NULL";
    const deleted = columns.has("time_deleted") ? "WHERE time_deleted IS NULL" : "";
    const rows = db.prepare(`SELECT ${textColumn("id", 1024)}, ${textColumn("directory")}, ${textColumn("title", 4096)}, ${rowTime("time_created")}, ${rowTime("time_updated")}, ${marker("parent_id")} AS has_parent, ${marker("fork_session_id")} AS has_fork, (${marker("revert")} OR ${marker("revert_message_id")}) AS has_revert, ${archived} AS archived FROM ${name} ${deleted} ORDER BY time_updated DESC, id DESC LIMIT ${MAX_SESSIONS + 1}`);
    let scanned = 0;
    for (const session of rows.iterate()) {
      if (++scanned > MAX_SESSIONS) throw new Error(BUDGET);
      if (typeof session.id !== "string" || !session.id || seen.has(session.id)) continue;
      seen.add(session.id);
      if (session.has_parent) { warnings.add("子 Agent 会话未自动导入。"); continue; }
      if (session.has_revert) { warnings.add("包含未完成回退状态的会话未导入，请在原应用确认后重试。"); continue; }
      if (emitted >= maxSessions) throw new Error(BUDGET);
      const sessionWarnings = new Set();
      if (session.archived === null) sessionWarnings.add("来源版本缺少归档记录，归档状态未验证。");
      if (session.has_fork) sessionWarnings.add("此会话包含分支关系；父会话未自动合并。");
      const directory = validPath(session.directory) ? session.directory : null;
      if (!directory) sessionWarnings.add("原工作目录无效或不受支持，未导入目录。");
      const messages = typeof io.createMessages === "function" ? io.createMessages() : [];
      let handedOff = false;
      let foundModern = false;
      let partialSession = false;
      try {
      try {
      if (v2Messages) {
        for (const row of v2Messages.iterate(session.id, budget.maxMessages - budget.rows + 1)) {
          foundModern = true;
          if (++budget.rows > budget.maxMessages) throw new Error(BUDGET);
          const data = checkedJson(row.data, budget);
          if (!data || typeof row.id !== "string") { sessionWarnings.add("部分消息无法解析，已跳过。"); continue; }
          if (!visible(data)) continue;
          if (row.type === "user") {
            const value = clean(data.text, MAX_TEXT, sessionWarnings);
            if (value && !internal(value)) push(messages, "user", value, row.time_created, "text", budget);
            else if (value) sessionWarnings.add("部分内部指令或上下文已过滤。");
            if (Array.isArray(data.files) && data.files.length) sessionWarnings.add("附件引用未导入，请在原应用查看。");
          } else if (row.type === "assistant") {
            if (splitParts) {
              for (const part of splitParts.iterate(session.id, row.id, MAX_PARTS - budget.parts + 1)) {
                if (++budget.parts > MAX_PARTS) throw new Error(BUDGET);
                const value = checkedJson(part.data, budget);
                if (!value || typeof part.type !== "string") { sessionWarnings.add("部分消息内容无法解析，已跳过。"); continue; }
                appendPart(messages, "assistant", { ...value, type: part.type }, row.time_created, sessionWarnings, budget);
              }
            }
            if (Array.isArray(data.content)) {
              for (const part of data.content) {
                if (++budget.parts > MAX_PARTS) throw new Error(BUDGET);
                appendPart(messages, "assistant", part, row.time_created, sessionWarnings, budget);
              }
            }
          } else if (row.type === "shell") {
            sessionWarnings.add("工具调用仅作为历史记录导入，不会重新执行。");
            const part = { name: "shell", state: { status: data.status, input: data.command, output: data.output } };
            push(messages, "assistant", toolText(part, sessionWarnings), row.time_created, "tool", budget);
          } else if (row.type === "compaction") sessionWarnings.add("压缩摘要和内部上下文未导入，历史可能不完整。");
        }
      }
      if (!foundModern && mode === "mixed" && v1Messages && v1Parts) {
        for (const row of v1Messages.iterate(session.id, budget.maxMessages - budget.rows + 1)) {
          if (++budget.rows > budget.maxMessages) throw new Error(BUDGET);
          const data = checkedJson(row.data, budget);
          if (!data || typeof row.id !== "string") { sessionWarnings.add("部分消息无法解析，已跳过。"); continue; }
          if (data.role === "assistant" && data.summary === true) { sessionWarnings.add("压缩摘要和内部上下文未导入，历史可能不完整。"); continue; }
          if (!["user", "assistant"].includes(data.role) || !visible(data)) continue;
          for (const part of v1Parts.iterate(session.id, row.id, MAX_PARTS - budget.parts + 1)) {
            if (++budget.parts > MAX_PARTS) throw new Error(BUDGET);
            const value = checkedJson(part.data, budget);
            if (!value) { sessionWarnings.add("部分消息内容无法解析，已跳过。"); continue; }
            appendPart(messages, data.role, value, row.time_created, sessionWarnings, budget);
          }
        }
      }
      } catch (error) {
        if (!budgetError(error)) throw error;
        partialSession = true;
        limited = true;
        sessionWarnings.add(PARTIAL_SESSION);
      }
      if (messages.length) {
        const sourceId = createHash("sha256").update(process.platform === "win32" ? database.toLowerCase() : database).update("\0").update(session.id).digest("hex");
        const candidate = { source: "opencode", sourceId, origin: database, title: title(session.title), workspacePath: directory,
          createdAt: iso(session.time_created), updatedAt: iso(session.time_updated),
          ...(session.archived === null ? {} : { archived: !!session.archived }), messages,
          warnings: [...sessionWarnings].slice(-20), ...(sessionWarnings.size ? { requiresReview: true } : {}) };
        const fitted = fitSession(candidate, budget.maxOutput - committedBytes);
        if (fitted.session) {
          committedBytes += fitted.bytes;
          emittedMessages += fitted.session.messages.length;
          if (typeof io.stageSession === "function") {
            io.stageSession(fitted.session);
            handedOff = true;
          } else result.push(fitted.session);
          emitted++;
        }
        if (fitted.partial) limited = true;
      }
      } finally {
        if (!handedOff) messages.dispose?.();
      }
      if (partialSession || limited) break;
    }
  }
  } catch (error) {
    if (!budgetError(error)) throw error;
    limited = true;
  }
  if (limited) warnings.add(PARTIAL_SOURCE);
  return { sessions: result, count: emitted, messageCount: emittedMessages, bytes: committedBytes, warnings: [...warnings].slice(0, 20), limited };
}

function exportSession(raw, file) {
  const info = object(raw.info);
  if (typeof info.id !== "string" || !Array.isArray(raw.messages) || raw.messages.length > MAX_MESSAGES) return null;
  if (info.revert) throw new Error("revert");
  const warnings = new Set(["手动导出的文件无法核实来源中的删除或归档变化。"]);
  const budget = newBudget();
  const messages = [];
  let partCount = 0;
  for (const entry of raw.messages) {
    const message = object(entry);
    const header = object(message.info);
    if (!["user", "assistant"].includes(header.role) || !visible(header) || (header.role === "assistant" && header.summary === true)) continue;
    const parts = Array.isArray(message.parts) ? message.parts : [];
    partCount += parts.length;
    if (partCount > MAX_PARTS) throw new Error(BUDGET);
    for (const part of parts) appendPart(messages, header.role, part, object(header.time).created, warnings, budget);
  }
  if (!messages.length) return null;
  const directory = validPath(info.directory) ? info.directory : null;
  if (!directory) warnings.add("原工作目录无效或不受支持，未导入目录。");
  if (info.parentID || info.forkSessionID) warnings.add("此文件包含子 Agent 或分支关系；父会话未自动合并。");
  const archived = object(info.time).archived;
  if (archived === undefined) warnings.add("来源版本缺少归档记录，归档状态未验证。");
  const sourceId = createHash("sha256").update(process.platform === "win32" ? file.toLowerCase() : file).update("\0").update(info.id).digest("hex");
  return { source: "opencode", sourceId, origin: file, title: title(info.title), workspacePath: directory,
    createdAt: iso(object(info.time).created), updatedAt: iso(object(info.time).updated),
    ...(archived === undefined ? {} : { archived: !!archived }), messages, warnings: [...warnings].slice(0, 20),
    ...(warnings.size ? { requiresReview: true } : {}) };
}

function storageId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value);
}

function storageName(file) {
  const name = path.basename(file);
  const id = name.endsWith(".json") ? name.slice(0, -5) : "";
  return storageId(id) ? id : null;
}

async function storageRecord(io, file) {
  if (typeof io.fileInfo === "function") {
    const info = await io.fileInfo(file);
    if (!info || info.size > MAX_CELL) return null;
  }
  const value = await io.readText(file);
  if (Buffer.byteLength(value, "utf8") > MAX_CELL) return null;
  return parse(value);
}

async function collectStorage(storage, io, limits) {
  const warnings = new Set(["旧版 JSON 存储不是事务快照，删除、归档及扫描期间的变化无法完整核实，请在原应用核对。"]);
  const budget = newBudget(limits);
  const maxSessions = bounded(limits.sessions, MAX_SESSIONS);
  const sessions = [];
  let committedBytes = 0;
  let emitted = 0;
  let emittedMessages = 0;
  let limited = false;
  let incomplete = false;
  const list = async (directory, depth) => {
    if (await io.statPath(directory) !== "directory") throw new Error("missing storage directory");
    let skipped = false;
    const files = await io.listFiles(directory, { depth, extensions: [".json"], onSkipped: () => { skipped = true; } });
    if (skipped) {
      incomplete = true;
      if (depth === 0) throw new Error("incomplete storage directory");
    }
    return files;
  };
  const sessionRoot = path.join(storage, "session");
  const candidates = await list(sessionRoot, 1);
  const counts = new Map();
  for (const file of candidates) {
    const id = storageName(file);
    if (id) counts.set(id, (counts.get(id) || 0) + 1);
  }
  for (const file of candidates) {
    if (emitted >= maxSessions) { limited = true; break; }
    const relative = path.relative(sessionRoot, file).split(path.sep);
    const id = storageName(file);
    if (relative.length !== 2 || !storageId(relative[0]) || !id) {
      warnings.add("部分旧版会话路径无效，已跳过。");
      continue;
    }
    let info;
    let partialSession = false;
    const sessionWarnings = new Set(["旧版 JSON 历史不是事务快照，请在原应用核对完整性及当前状态。"]);
    const messages = typeof io.createMessages === "function" ? io.createMessages() : [];
    let ordered;
    let handedOff = false;
    const groups = [];
    try {
    try {
      info = await storageRecord(io, file);
      if (!info || info.id !== id || info.projectID !== relative[0] || counts.get(id) !== 1) { warnings.add("部分旧版会话标识或项目归属不匹配，已跳过。"); continue; }
      if (info.parentID) { warnings.add("子 Agent 会话未自动导入。"); continue; }
      if (info.revert || info.revertMessageID) { warnings.add("包含未完成回退状态的会话未导入，请在原应用确认后重试。"); continue; }
      if (info.forkSessionID) sessionWarnings.add("此会话包含分支关系；父会话未自动合并。");
      const messageDirectory = path.join(storage, "message", id);
      const messageFiles = (await list(messageDirectory, 0)).sort();
      const messageIds = new Set();
      for (const messageFile of messageFiles) {
        if (++budget.rows > budget.maxMessages) throw new Error(BUDGET);
        const messageId = storageName(messageFile);
        const header = messageId && await storageRecord(io, messageFile);
        if (!header || header.id !== messageId || header.sessionID !== id || messageIds.has(messageId)) {
          sessionWarnings.add("部分消息标识或会话归属不匹配，已跳过。");
          continue;
        }
        messageIds.add(messageId);
        const time = object(header.time).created;
        const timestamp = typeof time === "number" && Number.isFinite(time) ? time : null;
        if (header.role === "assistant" && header.summary === true) { sessionWarnings.add("压缩摘要和内部上下文未导入，历史可能不完整。"); continue; }
        if (!["user", "assistant"].includes(header.role) || !visible(header)) continue;
        const start = messages.length;
        try {
          const partDirectory = path.join(storage, "part", messageId);
          const partFiles = (await list(partDirectory, 0)).sort();
          for (const partFile of partFiles) {
            if (++budget.parts > MAX_PARTS) throw new Error(BUDGET);
            const partId = storageName(partFile);
            const part = partId && await storageRecord(io, partFile);
            if (!part || part.id !== partId || part.messageID !== messageId || part.sessionID !== id) {
              sessionWarnings.add("部分消息内容的标识或归属不匹配，已跳过。");
              continue;
            }
            appendPart(messages, header.role, part, timestamp, sessionWarnings, budget);
          }
        } finally {
          if (messages.length > start) groups.push({ id: messageId, time: timestamp, start, end: messages.length });
        }
      }
    } catch (error) {
      if (error?.code === "HISTORY_STAGING_FAILED") throw error;
      if (budgetError(error)) { partialSession = true; limited = true; sessionWarnings.add(PARTIAL_SESSION); }
      else {
        incomplete = true;
        warnings.add("部分旧版会话或目录无法完整读取，已跳过对应会话。");
        continue;
      }
    }
    if (info && messages.length) {
      groups.sort((a, b) => (a.time ?? 0) - (b.time ?? 0) || a.id.localeCompare(b.id));
      ordered = typeof io.createMessages === "function" ? io.createMessages() : [];
      for (const group of groups) {
        for (let index = group.start; index < group.end; index++) {
          ordered.push(typeof messages.get === "function" ? messages.get(index) : messages[index]);
        }
      }
      const directory = validPath(info.directory) ? info.directory : null;
      if (!directory) sessionWarnings.add("原工作目录无效或不受支持，未导入目录。");
      const time = object(info.time);
      if (time.archived === undefined) sessionWarnings.add("来源版本缺少归档记录，归档状态未验证。");
      const sourceId = createHash("sha256").update(process.platform === "win32" ? storage.toLowerCase() : storage).update("\0").update(id).digest("hex");
      const session = { source: "opencode", sourceId, origin: storage, title: title(info.title), workspacePath: directory,
        createdAt: iso(time.created), updatedAt: iso(time.updated),
        ...(time.archived === undefined ? {} : { archived: !!time.archived }), messages: ordered,
        warnings: [...sessionWarnings].slice(-20), requiresReview: true };
      const fitted = fitSession(session, budget.maxOutput - committedBytes);
      if (fitted.session) {
        committedBytes += fitted.bytes;
        emittedMessages += fitted.session.messages.length;
        if (typeof io.stageSession === "function") {
          io.stageSession(fitted.session);
          handedOff = true;
        } else sessions.push(fitted.session);
        emitted++;
      }
      if (fitted.partial) limited = true;
    }
    } finally {
      messages.dispose?.();
      if (!handedOff) ordered?.dispose?.();
    }
    if (partialSession || limited) break;
  }
  if (limited) warnings.add(PARTIAL_SOURCE);
  if (incomplete) warnings.add(INCOMPLETE_STORAGE);
  return { sessions, count: emitted, messageCount: emittedMessages, bytes: committedBytes, warnings: [...warnings].slice(0, 20), limited: limited || incomplete };
}

async function collectSource(source, context, customPath, io) {
  if (source !== "opencode") return { sessions: [], status: "unsupported", warnings: [] };
  const env = object(context.env);
  const data = validPath(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(context.home, ".local", "share");
  const root = path.join(data, "opencode");
  let location = customPath;
  if (!location && typeof env.OPENCODE_DB === "string" && env.OPENCODE_DB.trim()) {
    if (env.OPENCODE_DB === ":memory:") return { sessions: [], status: "not_found", warnings: ["OpenCode 使用内存数据库，无法从本地文件导入。"] };
    location = path.isAbsolute(env.OPENCODE_DB) ? env.OPENCODE_DB : path.resolve(root, env.OPENCODE_DB);
    if (!validPath(location) || (!path.isAbsolute(env.OPENCODE_DB) && path.relative(root, location).startsWith(".."))) return { sessions: [], status: "error", warnings: ["OpenCode 数据库配置路径不受支持。"] };
  }
  const warnings = new Set();
  let files = [];
  let errors = 0;
  let storage = null;
  const onSkipped = () => {
    errors++;
    warnings.add("部分 OpenCode 文件或目录项超出安全上限、不可读取或为链接，已跳过；大型数据库可通过 OpenCode 官方 export 导出 JSON 后选择导入。");
  };
  try {
    if (location) {
      const kind = await io.statPath(location);
      if (kind === "file") files = [location];
      else if (kind === "directory") {
        const entries = await io.listFiles(location, { depth: 0, extensions: [".db", ".sqlite", ".json"], onSkipped });
        const databases = entries.filter((file) => /\.(?:db|sqlite)$/i.test(file));
        // A skipped database may be authoritative; never silently substitute an older export.
        if (databases.length) files = databases;
        else if (!errors) {
          const candidate = path.basename(location).toLowerCase() === "storage" ? location : path.join(location, "storage");
          if (await io.statPath(path.join(candidate, "session")) === "directory") storage = candidate;
          else files = entries.filter((file) => /\.json$/i.test(file));
        }
      } else return { sessions: [], status: "not_found", warnings: [] };
    } else if (await io.exists(root)) {
      files = (await io.listFiles(root, { depth: 0, extensions: [".db"], onSkipped })).filter((file) => /^opencode(?:-[a-z0-9._-]+)?\.db$/i.test(path.basename(file)));
      if (!files.length && !errors && await io.statPath(path.join(root, "storage", "session")) === "directory") storage = path.join(root, "storage");
    }
  } catch (error) {
    const warning = error?.message === "History file exceeds limits or is linked."
      ? "OpenCode 文件超过单文件上限或存在不支持的链接；可通过 OpenCode 官方 export 导出 JSON 后选择导入。"
      : "OpenCode 路径无法安全读取，请检查文件大小、权限及链接。";
    return { sessions: [], status: "error", warnings: [warning] };
  }
  const sourceLimits = typeof io.limits === "function" ? io.limits() : {};
  const maxSessions = bounded(sourceLimits.sessions, MAX_SESSIONS);
  const maxMessages = bounded(sourceLimits.messages, MAX_MESSAGES);
  const maxOutput = bounded(sourceLimits.outputBytes, MAX_OUTPUT);
  if (storage) {
    try {
      const result = await collectStorage(storage, io, sourceLimits);
      for (const warning of result.warnings) warnings.add(warning);
      return { sessions: result.sessions, count: result.count, status: result.count ? "found" : result.limited ? "error" : "unsupported", warnings: [...warnings].slice(0, 20) };
    } catch (error) {
      if (error?.code === "HISTORY_STAGING_FAILED") throw error;
      return { sessions: [], status: "error", warnings: [budgetError(error)
        ? "旧版 JSON 历史达到本次读取预算，请单独选择来源或缩小范围后重试。"
        : "旧版 JSON 历史无法安全读取，请检查路径和权限。"] };
    }
  }
  const sessions = [];
  let emitted = 0;
  let totalMessages = 0;
  let totalBytes = 0;
  let limited = false;
  for (const rawFile of files.sort()) {
    if (emitted >= maxSessions || totalMessages >= maxMessages || totalBytes >= maxOutput) { limited = true; break; }
    const file = path.resolve(rawFile);
    if (file.length > 1024 || /[\u0000-\u001f\u007f-\u009f]/.test(file)) { errors++; continue; }
    try {
      let result;
      if (/\.json$/i.test(file)) {
        const text = await io.readText(file);
        const data = parse(text);
        const item = data && exportSession(data, file);
        result = { sessions: item ? [item] : [], warnings: item ? [] : ["部分文件不是受支持的 OpenCode 官方导出，已跳过。"] };
      } else {
        const readDatabase = typeof io.readDatabaseSnapshot === "function" ? io.readDatabaseSnapshot : io.readDatabase;
        const remainingRead = typeof io.remaining === "function" ? io.remaining().readBytes : sourceLimits.readBytes;
        result = await readDatabase.call(io, file, (db) => readDb(db, file, {
          sessions: maxSessions - emitted, messages: maxMessages - totalMessages,
          outputBytes: maxOutput - totalBytes, readBytes: remainingRead,
        }, io));
      }
      for (const warning of result.warnings) warnings.add(warning);
      if (typeof io.stageSession === "function" && !/\.json$/i.test(file)) {
        emitted += result.count;
        totalMessages += result.messageCount;
        totalBytes += result.bytes;
      }
      for (const session of result.sessions) {
        const size = Buffer.byteLength(JSON.stringify(session));
        if (emitted >= maxSessions || totalMessages + session.messages.length > maxMessages || totalBytes + size > maxOutput) { limited = true; break; }
        totalMessages += session.messages.length;
        totalBytes += size;
        if (typeof io.stageSession === "function") io.stageSession(session);
        else sessions.push(session);
        emitted++;
      }
      if (result.limited || limited) { limited = true; break; }
    } catch (error) {
      if (error?.code === "HISTORY_STAGING_FAILED") throw error;
      if (budgetError(error)) { limited = true; break; }
      if (error?.message === "revert") warnings.add("包含未完成回退状态的会话未导入，请在原应用确认后重试。");
      else {
        errors++;
        if (error?.code === "HISTORY_DATABASE_JOURNAL" || error?.message === "Close the source Agent before importing its active history database.") {
          warnings.add("OpenCode 数据库仍有活动日志（回滚日志），请关闭来源应用后重试，或使用官方 export 导出 JSON 后选择导入。");
        } else if (error?.code === "HISTORY_SOURCE_CHANGED") {
          warnings.add("OpenCode 数据库在创建快照期间发生变化，请稍后重试或先关闭来源应用。");
        } else if (error?.code === "HISTORY_SNAPSHOT_BUDGET") {
          warnings.add("OpenCode 数据库及日志超过快照空间预算，请使用官方 export 导出 JSON 后选择导入。");
        } else if (error?.code === "HISTORY_SNAPSHOT_COPY_BUDGET") {
          warnings.add("数据库及日志达到本次10 GiB累计复制预算，请单独重扫该来源或使用原应用导出。");
        } else if (error?.message === "History file exceeds limits or is linked.") {
          warnings.add("OpenCode 文件超过单文件上限或存在不支持的链接；可使用官方 export 导出 JSON 后选择导入。");
        }
      }
    }
  }
  if (limited) warnings.add(PARTIAL_SOURCE);
  if (errors) warnings.add("部分 OpenCode 文件无法安全读取或格式不受支持，请关闭原软件后重试。");
  return { sessions, count: emitted, status: emitted ? "found" : errors || limited ? "error" : files.length ? "unsupported" : "not_found", warnings: [...warnings].slice(0, 20) };
}

module.exports = { collectSource };
