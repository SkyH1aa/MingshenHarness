"use strict";

const { createHash } = require("node:crypto");
const path = require("node:path");
const { validPath } = require("./safe-io.cjs");

const MAX_SESSIONS = 100000;
const MAX_SESSION_MESSAGES = 5000000;
const MAX_MESSAGES = 5000000;
const MAX_PARTS = 10000000;
const MAX_CELL_BYTES = 8 * 1024 * 1024;
const MAX_MESSAGE_PARTS = 16384;
const MAX_MESSAGE_PART_BYTES = 32 * 1024 * 1024;
const MAX_CONTENT_BYTES = 10 * 1024 * 1024 * 1024;
const MAX_INDEX_ROWS = 100000;
const MAX_INDEX_BYTES = 32 * 1024 * 1024;
const TOOL_TEXT_LIMIT = 8 * 1024 * 1024 - 256;
const OUTPUT_BUDGET = 10 * 1024 * 1024 * 1024;
const PARTIAL_WARNING = "Zcode 历史达到本次安全预算，仅显示已扫描的部分内容。";
const INTERNAL_SOURCES = new Set([
  "agent_listing_delta", "agent_control_message", "background_task", "goal-continuation",
  "goal_completion_verification", "goal_state_change", "plugin_reference", "bot_topic_context",
  "queued_system_notification", "resume_goal_state", "resume_referenced_session_context", "rewind",
  "selection_side_chat", "subagent", "subagent_message", "target_continuation", "task_notification",
  "task_status", "todo_reminder", "fork",
]);

function text(value, limit = 1024) {
  return typeof value === "string" && value.length <= limit && !value.includes("\0") ? value : "";
}

function boundedBudget(value, maximum) {
  return Number.isSafeInteger(value) && value >= 0 ? Math.min(value, maximum) : maximum;
}

function warningList() {
  const values = [];
  return {
    push(value) { if (values.length < 20 && !values.includes(value)) values.push(value); },
    [Symbol.iterator]() { return values[Symbol.iterator](); },
  };
}

function databaseWarning(error, label) {
  switch (error?.code) {
    case "HISTORY_SOURCE_CHANGED":
      return `${label}在扫描期间发生变化，请等待写入结束或关闭 Zcode 后重试。`;
    case "HISTORY_READ_BUDGET":
      return `${label}超过本次读取预算，请单独选择 Zcode 后重试。`;
    case "HISTORY_SNAPSHOT_COPY_BUDGET":
      return `${label}超过本次累计复制预算，请单独选择 Zcode 后重试。`;
    case "HISTORY_SNAPSHOT_BUDGET":
    case "HISTORY_FILE_TOO_LARGE":
      return `${label}超过快照大小预算，请检查剩余空间或选择更小的来源。`;
    case "HISTORY_DATABASE_JOURNAL":
      return `${label}存在未完成的回滚日志，请关闭 Zcode 后重试。`;
    default:
      return `${label}不可安全读取，请关闭 Zcode 后重试，并检查路径和权限。`;
  }
}

function parse(value) {
  if (typeof value !== "string") return null;
  try {
    const object = JSON.parse(value);
    return object && typeof object === "object" && !Array.isArray(object) ? object : null;
  } catch {
    return null;
  }
}

function label(value) {
  const original = typeof value === "string" ? value : "";
  const cleaned = original.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  const result = cleaned.slice(0, 256).trim();
  return { value: result || "Zcode 会话", changed: !result || result !== original };
}

function iso(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function table(db, name, required) {
  if (!["session", "message", "part", "tasks", "session_purge"].includes(name)) throw new Error("invalid schema");
  const row = db.prepare("SELECT type, CASE WHEN length(CAST(sql AS BLOB))<=131072 THEN sql END AS sql FROM sqlite_schema WHERE name = ? COLLATE BINARY").get(name);
  if (!row) return false;
  if (row.type !== "table" || typeof row.sql !== "string" || !/^\s*CREATE\s+TABLE\b/i.test(row.sql)) throw new Error("invalid schema");
  const columns = new Set();
  let count = 0;
  for (const column of db.prepare(`PRAGMA table_xinfo('${name}')`).iterate()) {
    if (++count > 256 || typeof column.name !== "string" || Buffer.byteLength(column.name) > 1024) throw new Error("invalid schema");
    if (column.hidden === 0) columns.add(column.name);
  }
  if (!required.every((name) => columns.has(name))) throw new Error("invalid schema");
  return columns;
}

async function locate(context, customPath, io) {
  const configuredBase = context.env?.ZCODE_DATA_BASE_DIR;
  const root = validPath(configuredBase) && path.isAbsolute(configuredBase)
    ? path.join(configuredBase, ".zcode")
    : path.join(context.home, ".zcode");
  if (!customPath) {
    return { database: path.join(root, "cli", "db", "db.sqlite"), index: path.join(root, "v2", "tasks-index.sqlite") };
  }
  const type = await io.statPath(customPath);
  if (type === "file") {
    const dbDir = path.dirname(customPath);
    const cliDir = path.dirname(dbDir);
    const appRoot = path.dirname(cliDir);
    const index = path.basename(customPath).toLowerCase() === "db.sqlite" &&
      path.basename(dbDir).toLowerCase() === "db" && path.basename(cliDir).toLowerCase() === "cli" &&
      path.basename(appRoot).toLowerCase() === ".zcode"
      ? path.join(appRoot, "v2", "tasks-index.sqlite") : null;
    return { database: customPath, index };
  }
  if (type !== "directory") return { database: customPath, index: null };
  const roots = [path.join(customPath, ".zcode"), customPath];
  for (const candidate of roots) {
    const database = path.join(candidate, "cli", "db", "db.sqlite");
    if (await io.statPath(database) === "file") return { database, index: path.join(candidate, "v2", "tasks-index.sqlite") };
  }
  return { database: path.join(customPath, "db.sqlite"), index: null };
}

function readIndex(db) {
  const columns = table(db, "tasks", ["task_id", "workspace_path", "deleted", "archived"]);
  if (!columns) throw new Error("missing task table");
  const optionalTitle = columns.has("title") ? "CASE WHEN typeof(title)='text' AND length(CAST(title AS BLOB))<=4096 THEN title END" : "NULL";
  const optionalLegacy = columns.has("acp_session_id") ? "CASE WHEN typeof(acp_session_id)='text' AND length(CAST(acp_session_id AS BLOB))<=1024 THEN acp_session_id END" : "NULL";
  const rows = db.prepare(`SELECT CASE WHEN typeof(task_id)='text' AND length(CAST(task_id AS BLOB))<=1024 THEN task_id END AS task_id,
    CASE WHEN typeof(workspace_path)='text' AND length(CAST(workspace_path AS BLOB))<=8192 THEN workspace_path END AS workspace_path,
    ${optionalTitle} AS title, ${optionalLegacy} AS legacy_id,
    CASE WHEN typeof(deleted)='integer' AND deleted IN (0,1) THEN deleted END AS deleted,
    CASE WHEN typeof(archived)='integer' AND archived IN (0,1) THEN archived END AS archived
    FROM tasks LIMIT ${MAX_INDEX_ROWS + 1}`);
  const deleted = new Set();
  const tasks = new Map();
  let count = 0;
  let bytes = 0;
  for (const row of rows.iterate()) {
    count++;
    bytes += [row.task_id, row.workspace_path, row.title, row.legacy_id]
      .reduce((total, value) => total + (typeof value === "string" ? Buffer.byteLength(value) : 0), 0);
    if (count > MAX_INDEX_ROWS || bytes > MAX_INDEX_BYTES) throw new Error("index budget");
    if (!text(row.task_id) || !text(row.workspace_path, 8192) || row.deleted === null || row.archived === null) throw new Error("invalid task");
    const ids = new Set([text(row.task_id), text(row.legacy_id)].filter(Boolean));
    for (const id of ids) {
      if (row.deleted === 1) deleted.add(id);
      const existing = tasks.get(id) || [];
      existing.push({ workspace: text(row.workspace_path, 8192), title: text(row.title, 4096), archived: row.archived === 1 });
      tasks.set(id, existing);
    }
  }
  return { tasks, deleted };
}

function readPurge(db) {
  if (!table(db, "session_purge", ["session_id", "state"])) return null;
  const rows = db.prepare(`SELECT CASE WHEN typeof(session_id)='text' AND length(CAST(session_id AS BLOB))<=1024
    THEN session_id END AS session_id FROM session_purge LIMIT ${MAX_INDEX_ROWS + 1}`);
  const deleted = new Set();
  let count = 0;
  let bytes = 0;
  for (const row of rows.iterate()) {
    count++;
    const id = text(row.session_id);
    if (!id) throw new Error("invalid purge record");
    bytes += Buffer.byteLength(id);
    if (count > MAX_INDEX_ROWS || bytes > MAX_INDEX_BYTES) throw new Error("purge budget");
    deleted.add(id);
  }
  return deleted;
}

function stringify(value) {
  try { return typeof value === "string" ? value : JSON.stringify(value ?? {}); }
  catch { return ""; }
}

function parseTool(data) {
  const state = data.state && typeof data.state === "object" ? data.state : {};
  const name = text(data.tool, 256) || "tool";
  const status = text(state.status, 32) || "unknown";
  const input = stringify(state.input);
  const output = status === "error" ? stringify(state.error) : stringify(state.output);
  const body = [`工具：${name}`, `状态：${status}`, input ? `参数：${input}` : "", output ? `结果：${output}` : ""].filter(Boolean).join("\n");
  const clean = body.replace(/\0/g, "[invalid]");
  const buffer = Buffer.from(clean, "utf8");
  const truncated = buffer.length > TOOL_TEXT_LIMIT;
  // TextDecoder omits an incomplete UTF-8 character at the byte boundary.
  const result = truncated ? new TextDecoder().decode(buffer.subarray(0, TOOL_TEXT_LIMIT), { stream: true }) : clean;
  return { body: result, truncated, sanitized: body.includes("\0") };
}

function orderedParts(info, rows) {
  if (info.role !== "assistant") return rows;
  const positions = [];
  const blocks = [];
  rows.forEach((part, index) => {
    if (part.data && ["text", "reasoning", "tool"].includes(part.data.type) &&
      !(part.data.type === "tool" && part.data.state?.input?.source === "browser_turn_end")) {
      positions.push(index);
      blocks.push(part);
    }
  });
  if (!blocks.every((part) => Number.isSafeInteger(part.data.blockIndex) && part.data.blockIndex >= 0)) return rows;
  const sorted = blocks.slice().sort((a, b) => a.data.blockIndex - b.data.blockIndex);
  const result = rows.slice();
  positions.forEach((position, index) => { result[position] = sorted[index]; });
  return result;
}

function internalMessage(info, parts) {
  const semantics = info.semantics && typeof info.semantics === "object" ? info.semantics : {};
  const metadata = info.metadata && typeof info.metadata === "object" ? info.metadata : {};
  if (info.synthetic === true || info.visibility === "model-only" || info.summary !== undefined ||
    semantics.kind === "compact_summary" || semantics.kind === "timeline_event" || semantics.kind === "fork_notice" ||
    semantics.uiVisibility === "hidden" || semantics.transcriptVisibility === "hidden") return true;
  const visibleAssistant = info.role === "assistant" && semantics.kind === "assistant_response" &&
    semantics.uiVisibility === "visible" && semantics.transcriptVisibility === "visible";
  if (visibleAssistant) return false;
  if (semantics.origin === "agent_runtime" || semantics.origin === "system") return true;
  if (semantics.providerVisibility === "visible" && semantics.origin !== "real_user" && !visibleAssistant) return true;
  if (semantics.origin === "real_user") return false;
  const sources = [info.source, metadata.source, semantics.source];
  for (const part of parts) {
    const item = part.data;
    const partMetadata = item.metadata && typeof item.metadata === "object" ? item.metadata : {};
    sources.push(partMetadata.source);
    if (item.type === "timeline" || partMetadata.forkContext?.kind === "session_fork") return true;
  }
  if (sources.some((source) => INTERNAL_SOURCES.has(source))) return true;
  const textParts = parts.filter((part) => part.data.type === "text" && part.data.ignored !== true && typeof part.data.text === "string");
  const firstText = textParts.map((part) => part.data.text).join("").trimStart();
  return firstText.startsWith('<system-reminder source="goal-continuation">') ||
    (firstText.startsWith("<system-reminder>") &&
      (firstText.includes("Continue working toward the active session goal.") || firstText.includes("Current session goal state"))) ||
    firstText.includes("Conversation rewind applied.") || firstText.includes("Workspace rewind applied.") ||
    ((info.synthetic === true || parts.some((part) => part.data.synthetic === true)) &&
      (firstText.startsWith("<task-notification>") || firstText.startsWith("<subagent-notification>")));
}

function readSessions(db, database, index, limits = {}, io = {}) {
  const maxSessions = boundedBudget(limits.sessions, MAX_SESSIONS);
  const maxMessages = boundedBudget(limits.messages, MAX_MESSAGES);
  const maxOutputBytes = boundedBudget(limits.outputBytes, OUTPUT_BUDGET);
  const sessionCols = table(db, "session", ["id", "directory", "title", "time_created", "time_updated"]);
  const messageCols = table(db, "message", ["id", "session_id", "time_created", "data"]);
  const partCols = table(db, "part", ["id", "session_id", "message_id", "time_created", "data"]);
  if (!sessionCols || !messageCols || !partCols) throw new Error("missing history table");
  const purged = readPurge(db);
  const where = sessionCols.has("time_deleted") ? "WHERE time_deleted IS NULL" : "";
  const archived = sessionCols.has("time_archived") ? "time_archived IS NOT NULL" : "0";
  const taskType = sessionCols.has("task_type")
    ? "CASE WHEN typeof(task_type)='text' AND length(CAST(task_type AS BLOB))<=128 THEN task_type END"
    : "NULL";
  const parent = sessionCols.has("parent_id") ? "parent_id IS NOT NULL" : "0";
  const sessions = db.prepare(`SELECT
    CASE WHEN typeof(id)='text' AND length(CAST(id AS BLOB))<=1024 THEN id END AS id,
    CASE WHEN typeof(directory)='text' AND length(CAST(directory AS BLOB))<=8192 THEN directory END AS directory,
    CASE WHEN typeof(title)='text' AND length(CAST(title AS BLOB))<=4096 THEN title END AS title,
    CASE WHEN typeof(time_created) IN ('integer','real') AND time_created BETWEEN -8640000000000000 AND 8640000000000000 THEN time_created END AS time_created,
    CASE WHEN typeof(time_updated) IN ('integer','real') AND time_updated BETWEEN -8640000000000000 AND 8640000000000000 THEN time_updated END AS time_updated,
    ${archived} AS archived_from_session, ${taskType} AS task_type, ${parent} AS has_parent
    FROM session ${where} ORDER BY time_updated DESC,id DESC LIMIT ${MAX_INDEX_ROWS + 1}`);
  const warnings = warningList();
  if (!sessionCols.has("time_deleted")) warnings.push("来源版本没有可识别的会话删除标记，请核对历史。 ".trim());
  if (!sessionCols.has("task_type")) warnings.push("来源版本缺少会话类型，无法完全识别旧版内部会话。");
  const messageOrder = messageCols.has("sequence") ? "sequence IS NULL,sequence,time_created,rowid" : "time_created,rowid";
  const joinedMessageOrder = messageCols.has("sequence") ? "m.sequence IS NULL,m.sequence,m.time_created,m.rowid" : "m.time_created,m.rowid";
  const joinedPartOrder = partCols.has("sequence") ? "p.sequence IS NULL,p.sequence,p.time_created,p.id" : "p.time_created,p.id";
  const messageStmt = db.prepare(`SELECT CASE WHEN typeof(id)='text' AND length(CAST(id AS BLOB))<=1024 THEN id END AS id,
    CASE WHEN typeof(time_created) IN ('integer','real') AND time_created BETWEEN -8640000000000000 AND 8640000000000000 THEN time_created END AS time_created,
    CASE WHEN typeof(data)='text' AND length(CAST(data AS BLOB))<=${MAX_CELL_BYTES} THEN data END AS data
    FROM message WHERE session_id=? ORDER BY ${messageOrder} LIMIT ?`);
  // One ordered join streams parts for the current message. Querying parts once
  // per message is quadratic for source databases without a suitable index.
  const partStmt = db.prepare(`SELECT CASE WHEN typeof(p.message_id)='text' AND length(CAST(p.message_id AS BLOB))<=1024 THEN p.message_id END AS message_id,
    CASE WHEN typeof(p.time_created) IN ('integer','real') AND p.time_created BETWEEN -8640000000000000 AND 8640000000000000 THEN p.time_created END AS time_created,
    CASE WHEN typeof(p.data)='text' AND length(CAST(p.data AS BLOB))<=${MAX_CELL_BYTES} THEN p.data END AS data
    FROM part AS p JOIN message AS m ON p.session_id=m.session_id AND p.message_id=m.id
    WHERE p.session_id=? ORDER BY ${joinedMessageOrder},${joinedPartOrder} LIMIT ?`);
  const result = [];
  let emitted = 0;
  let messageCount = 0;
  let partCount = 0;
  let contentBytes = 0;
  let truncated = false;
  let outputCount = 0;
  let outputBytes = 0;
  let serializedBytes = 0;
  let scannedSessions = 0;
  try {
  for (const session of sessions.iterate()) {
    scannedSessions++;
    if (scannedSessions > MAX_INDEX_ROWS) {
      truncated = true;
      break;
    }
    const id = text(session.id);
    if (!id || purged?.has(id) || (index && index.deleted.has(id))) continue;
    if (sessionCols.has("task_type") && !["interactive", "fork", "workflow_parent"].includes(session.task_type)) {
      warnings.push("子 Agent、内部工作流或未知类型会话未导入。");
      continue;
    }
    if (!sessionCols.has("task_type") && session.has_parent) {
      warnings.push("来源版本无法识别类型，带父会话的记录已跳过。");
      continue;
    }
    if (emitted >= maxSessions || messageCount >= maxMessages || outputCount >= maxMessages) { truncated = true; break; }
    if (partCount >= MAX_PARTS || contentBytes >= MAX_CONTENT_BYTES) { truncated = true; break; }
    const indexRows = index?.tasks.get(id) || [];
    const rawDirectory = text(session.directory, 8192);
    const directory = validPath(rawDirectory) && path.isAbsolute(rawDirectory) ? rawDirectory : null;
    const matches = indexRows.filter((item) => item.workspace === directory);
    const task = matches.length === 1 ? matches[0] : !directory && indexRows.length === 1 ? indexRows[0] : null;
    const sessionWarnings = warningList();
    if (!directory) sessionWarnings.push("原工作目录无效或不受支持，未导入目录。 ".trim());
    if (!index) sessionWarnings.push("桌面任务索引不可用，删除状态未验证，归档状态可能不完整。");
    else if (!task) sessionWarnings.push("未能唯一匹配桌面任务索引，删除状态未验证，归档状态可能不完整。");
    if (!purged || !sessionCols.has("time_deleted")) sessionWarnings.push("来源版本缺少删除记录，删除状态未验证。");
    if (!task && !sessionCols.has("time_archived")) sessionWarnings.push("来源版本缺少归档记录，归档状态未验证。");
    const title = label(task?.title || text(session.title, 4096));
    if (title.changed) sessionWarnings.push("原会话标题为空、过长或包含控制字符，显示标题已调整。");
    let sessionMessageCount = 0;
    let sessionTruncated = false;
    let sessionIncomplete = false;
    const messageBudget = Math.min(MAX_SESSION_MESSAGES, maxMessages - messageCount);
    const messages = typeof io.createMessages === "function" ? io.createMessages() : [];
    let handedOff = false;
    try {
    let outputTruncated = false;
    let serializedMessages = 0;
    const partsIterator = partStmt.iterate(id, MAX_PARTS - partCount + 1)[Symbol.iterator]();
    let nextPart = partsIterator.next();
    try {
    for (const row of messageStmt.iterate(id, messageBudget + 1)) {
      if (sessionMessageCount >= messageBudget) {
        if (messageBudget < MAX_SESSION_MESSAGES) truncated = true;
        sessionTruncated = true;
        break;
      }
      messageCount++;
      sessionMessageCount++;
      const parts = [];
      let partBytes = 0;
      let messagePartsTruncated = false;
      while (!nextPart.done && nextPart.value.message_id === row.id) {
        const part = nextPart.value;
        if (partCount >= MAX_PARTS) { truncated = true; break; }
        partCount++;
        if (typeof part.data !== "string") {
          sessionIncomplete = true;
          sessionWarnings.push("存在过大或格式无效的消息内容，已跳过。");
        } else {
          const size = Buffer.byteLength(part.data);
          contentBytes += size;
          partBytes += size;
          if (contentBytes > MAX_CONTENT_BYTES) { truncated = true; break; }
          if (parts.length >= MAX_MESSAGE_PARTS || partBytes > MAX_MESSAGE_PART_BYTES) messagePartsTruncated = true;
          else {
            const parsed = parse(part.data);
            if (!parsed) { sessionIncomplete = true; sessionWarnings.push("存在无法解析的消息内容，已跳过。"); }
            else parts.push({ data: parsed, time: part.time_created });
          }
        }
        nextPart = partsIterator.next();
      }
      if (truncated) break;
      if (messagePartsTruncated) {
        sessionIncomplete = true;
        sessionWarnings.push("单条消息包含过多内容，未导入该条消息，请在原应用核对。");
        continue;
      }
      if (typeof row.data !== "string") { sessionIncomplete = true; sessionWarnings.push("存在过大或格式无效的消息，已跳过。"); continue; }
      contentBytes += Buffer.byteLength(row.data);
      if (contentBytes > MAX_CONTENT_BYTES) { truncated = true; break; }
      const data = parse(row.data);
      if (!data || !text(row.id)) { sessionIncomplete = true; sessionWarnings.push("存在无法解析的消息，已跳过。"); continue; }
      if (!["user", "assistant"].includes(data.role)) {
        sessionWarnings.push("系统或其他非对话消息未导入。");
        continue;
      }
      if (internalMessage(data, parts)) continue;
      for (const part of orderedParts(data, parts)) {
        const item = part.data;
        if (item.ignored === true || item.metadata?.visibility === "model-only" ||
          item.metadata?.source === "goal-continuation") continue;
        const time = iso(item.time?.start) || iso(part.time) || iso(row.time_created);
        if (item.type === "text" && item.synthetic !== true && typeof item.text === "string" && item.text.trim()) {
          if (item.text.includes("\0")) { sessionIncomplete = true; sessionWarnings.push("包含无效字符的消息内容未导入。"); continue; }
          if (outputCount >= maxMessages) { outputTruncated = true; truncated = true; break; }
          if (messages.length >= MAX_SESSION_MESSAGES) { outputTruncated = true; break; }
          const size = Buffer.byteLength(item.text);
          if (size > maxOutputBytes - outputBytes) { outputTruncated = true; truncated = true; break; }
          outputBytes += size;
          const message = { role: data.role, text: item.text, createdAt: time, kind: "text" };
          serializedMessages += Buffer.byteLength(JSON.stringify(message)) + 1;
          messages.push(message);
          outputCount++;
        } else if (item.type === "tool" && data.role === "assistant") {
          if (item.state?.input?.source === "browser_turn_end") {
            sessionIncomplete = true;
            sessionWarnings.push("工具截图和附件未导入，请在原应用查看。");
            continue;
          }
          if (outputCount >= maxMessages) { outputTruncated = true; truncated = true; break; }
          if (messages.length >= MAX_SESSION_MESSAGES) { outputTruncated = true; break; }
          const tool = parseTool(item);
          const size = Buffer.byteLength(tool.body);
          if (size > maxOutputBytes - outputBytes) { outputTruncated = true; truncated = true; break; }
          outputBytes += size;
          const message = { role: "assistant", text: tool.body, createdAt: time, kind: "tool" };
          serializedMessages += Buffer.byteLength(JSON.stringify(message)) + 1;
          messages.push(message);
          outputCount++;
          if (tool.truncated) { sessionIncomplete = true; sessionWarnings.push("部分工具历史超过展示上限，已截断。"); }
          if (tool.sanitized) { sessionIncomplete = true; sessionWarnings.push("部分工具历史包含无效字符，已调整。"); }
          if (Array.isArray(item.state?.attachments) && item.state.attachments.length) {
            sessionIncomplete = true;
            sessionWarnings.push("附件引用未导入，请在原应用查看。");
          }
        } else if (item.type === "file") {
          sessionIncomplete = true;
          sessionWarnings.push("附件引用未导入，请在原应用查看。");
        } else if (item.type === "text" && item.synthetic !== true && typeof item.text !== "string") {
          sessionIncomplete = true;
          sessionWarnings.push("存在格式无效的消息内容，已跳过。");
        } else if (item.type !== "text") {
          if (!["reasoning", "step-start", "step-finish", "compaction"].includes(item.type)) sessionIncomplete = true;
          sessionWarnings.push("部分非文本或未知类型的消息内容未导入。");
        }
      }
      if (outputTruncated) break;
    }
    } finally {
      partsIterator.return?.();
    }
    if (truncated || sessionTruncated || outputTruncated) {
      sessionWarnings.push("会话历史达到安全预算，部分内容未扫描。");
      warnings.push(PARTIAL_WARNING);
    }
    if (messages.length) {
      const item = {
        source: "zcode", sourceId: createHash("sha256").update(process.platform === "win32" ? database.toLowerCase() : database).update("\0").update(id).digest("hex"), origin: database,
        title: title.value, workspacePath: directory,
        createdAt: iso(session.time_created), updatedAt: iso(session.time_updated),
        ...((task || sessionCols.has("time_archived")) ? { archived: !!session.archived_from_session || !!task?.archived } : {}),
        ...((truncated || sessionTruncated || outputTruncated || sessionIncomplete) ? { requiresReview: true } : {}),
        messages, warnings: [...new Set(sessionWarnings)].slice(0, 20),
      };
      let size = Buffer.byteLength(JSON.stringify({ ...item, messages: [] })) + serializedMessages + 1;
      if (size > maxOutputBytes - serializedBytes) {
        truncated = true;
        item.requiresReview = true;
        item.warnings = [...new Set([...item.warnings, "会话历史达到安全预算，部分内容未扫描。"])].slice(-20);
        size = Buffer.byteLength(JSON.stringify({ ...item, messages: [] })) + 1;
        let count = 0;
        for (const message of messages) {
          const addition = Buffer.byteLength(JSON.stringify(message)) + 1;
          if (size + addition > maxOutputBytes - serializedBytes) break;
          size += addition;
          count++;
        }
        if (typeof messages.truncate === "function") messages.truncate(count);
        else messages.length = count;
        warnings.push(PARTIAL_WARNING);
        if (!messages.length) break;
      }
      serializedBytes += size;
      if (typeof io.stageSession === "function") {
        io.stageSession(item);
        handedOff = true;
      } else result.push(item);
      emitted++;
    }
    } finally {
      if (!handedOff) messages.dispose?.();
    }
    if (truncated) break;
  }
  } catch (error) {
    if (error?.code !== "HISTORY_READ_BUDGET") throw error;
    truncated = true;
  }
  if (truncated) warnings.push(PARTIAL_WARNING);
  return { sessions: result, count: emitted, warnings: [...new Set(warnings)].slice(0, 20), limited: truncated };
}

async function collectSource(source, context, customPath, io) {
  if (source !== "zcode") return { sessions: [], status: "unsupported", warnings: [] };
  let location;
  try { location = await locate(context, customPath, io); }
  catch (error) { return { sessions: [], status: "error", warnings: [databaseWarning(error, "Zcode 会话数据库")] }; }
  location.database = path.resolve(location.database);
  if (location.index) location.index = path.resolve(location.index);
  if (location.database.length > 1024 || /[\u0000-\u001f\u007f-\u009f]/.test(location.database)) {
    return { sessions: [], status: "error", warnings: ["Zcode 会话数据库路径过长或包含不支持的字符。"] };
  }
  try {
    if (!(await io.exists(location.database))) return { sessions: [], status: "not_found", warnings: [] };
  } catch (error) {
    return { sessions: [], status: "error", warnings: [databaseWarning(error, "Zcode 会话数据库")] };
  }
  const readDatabase = typeof io.readDatabaseSnapshot === "function"
    ? (file, callback) => io.readDatabaseSnapshot(file, callback)
    : (file, callback) => io.readDatabase(file, callback);
  const limits = typeof io.limits === "function" ? io.limits() : {};
  let index = null;
  const warnings = [];
  try {
    if (location.index && await io.exists(location.index)) index = await readDatabase(location.index, readIndex);
    else warnings.push("未找到 Zcode 桌面任务索引，无法确认全部删除与归档状态。");
  } catch (error) {
    return { sessions: [], status: "error", warnings: [databaseWarning(error, "Zcode 桌面任务索引")] };
  }
  try {
    const result = await readDatabase(location.database, (db) => readSessions(db, location.database, index, limits, io));
    return { sessions: result.sessions, count: result.count, status: result.count ? "found" : result.limited ? "error" : "not_found", warnings: [...warnings, ...result.warnings] };
  } catch (error) {
    if (error?.code === "HISTORY_STAGING_FAILED") throw error;
    if (error instanceof Error && error.message === "HISTORY_SOURCE_BUDGET_EXCEEDED") throw error;
    return { sessions: [], status: "error", warnings: [...warnings, databaseWarning(error, "Zcode 会话数据库")] };
  }
}

module.exports = { collectSource };
