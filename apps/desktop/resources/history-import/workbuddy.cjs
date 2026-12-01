"use strict";

const { createHash } = require("node:crypto");
const path = require("node:path");
const { validPath } = require("./safe-io.cjs");

const MAX_SESSIONS = 100_000;
const MAX_MESSAGES_PER_SESSION = 5_000_000;
const MAX_TOTAL_MESSAGES = 5_000_000;
const MAX_TOTAL_TEXT_BYTES = 10 * 1024 * 1024 * 1024;
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const MAX_MESSAGE_BYTES = 8 * 1024 * 1024 - 128;
const DB_COLUMNS = [
  "id",
  "cwd",
  "title",
  "custom_title",
  "status",
  "created_at",
  "updated_at",
  "deleted_at",
  "visibility",
];

function date(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const result = new Date(value);
  return Number.isNaN(result.getTime()) ? null : result.toISOString();
}

function string(value, max = 4096) {
  return typeof value === "string" && value.length <= max && !value.includes("\0")
    ? value.trim()
    : "";
}

function titleText(value) {
  return typeof value === "string" ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim().slice(0, 256) : "";
}

function workspacePath(value) {
  const candidate = string(value);
  return candidate && path.isAbsolute(candidate) && validPath(candidate) ? candidate : null;
}

function safeId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 256 &&
    !/[\x00-\x1f\x7f/\\]/.test(value) && value !== "." && value !== "..";
}

function identifier(file, sessionId) {
  const normalized = path.resolve(file);
  const identity = process.platform === "win32" ? normalized.toLowerCase() : normalized;
  return createHash("sha256").update(identity).update("\0").update(sessionId).digest("hex");
}

function selectedRows(db, ids) {
  const schema = db.prepare("SELECT type, CASE WHEN length(CAST(sql AS BLOB)) <= 131072 THEN sql END AS sql FROM sqlite_schema WHERE name = ? COLLATE NOCASE LIMIT 1").get("sessions");
  if (!schema || schema.type !== "table" || typeof schema.sql !== "string" || !/^\s*CREATE\s+TABLE\b/i.test(schema.sql)) {
    throw new Error("unsupported session schema");
  }
  const available = new Set();
  let columns = 0;
  for (const item of db.prepare("PRAGMA table_xinfo('sessions')").iterate()) {
    if (++columns > 256) throw new Error("unsupported session schema");
    if (item.hidden === 0) available.add(String(item.name).toLowerCase());
  }
  if (!available.has("id")) throw new Error("missing session id");
  const selected = DB_COLUMNS.filter((name) => available.has(name));
  const fields = selected.map((name) => {
    if (name === "created_at" || name === "updated_at" || name === "deleted_at") {
      return `CASE WHEN typeof("${name}") IN ('integer','real') THEN "${name}" END AS "${name}"`;
    }
    const limit = name === "id" ? 1024 : name === "cwd" ? 16384 : 4096;
    return `CASE WHEN typeof("${name}") = 'text' AND length(CAST("${name}" AS BLOB)) <= ${limit} THEN "${name}" END AS "${name}"`;
  });
  if (available.has("deleted_at")) fields.push('typeof("deleted_at") AS "__deleted_at_type"');
  if (!ids.length) return [];
  const rows = [];
  for (let offset = 0; offset < ids.length; offset += 400) {
    const batch = ids.slice(offset, offset + 400);
    rows.push(...db.prepare(`SELECT ${fields.join(", ")} FROM sessions WHERE id IN (${batch.map(() => "?").join(", ")}) LIMIT 401`).all(...batch));
  }
  return rows;
}

function bodyText(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.map((part) => {
      if (typeof part === "string") return part;
      if (!part || typeof part !== "object") return "";
      if (["text", "input_text", "output_text"].includes(part.type) && typeof part.text === "string") return part.text;
      return "";
    }).filter(Boolean).join("\n");
  }
  if (value && typeof value === "object" && typeof value.text === "string" &&
      (!value.type || ["text", "input_text", "output_text"].includes(value.type))) return value.text;
  return "";
}

function visibleUserText(value) {
  const internalTags = ["system-reminder", "task-notification", "user-prompt-submit-hook", "local-command-stdout", "local-command-stderr"];
  const hasInternalTag = (text) => internalTags.some((tag) => new RegExp(`<\\/?${tag}\\b`, "i").test(text));
  const queries = [...value.matchAll(/<user_query>([\s\S]*?)<\/user_query>/g)];
  if (!queries.length) {
    const ambiguous = /<\/?user_query\b/i.test(value) || hasInternalTag(value);
    return { text: ambiguous ? "" : value, redacted: ambiguous, ambiguous };
  }
  const match = queries[0];
  if (queries.length !== 1 || /<\/?user_query\b/i.test(match[1]) || hasInternalTag(match[1])) {
    return { text: "", redacted: true, ambiguous: true };
  }
  let outside = value.slice(0, match.index) + value.slice(match.index + match[0].length);
  for (const tag of internalTags) {
    outside = outside.replace(new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}\\s*>`, "gi"), "");
  }
  if (outside.trim()) return { text: "", redacted: true, ambiguous: true };
  return { text: match[1], redacted: true, ambiguous: false };
}

function createTranscriptParser(fallbackId, budget, outputBudget, io) {
  const messages = typeof io.createMessages === "function" ? io.createMessages() : [];
  const warnings = new Set();
  let firstTime = null;
  let lastTime = null;
  let firstCwd = "";
  let aiTitle = "";
  let mismatched = false;
  let messageBytes = 0;
  let exhausted = false;
  let requiresReview = false;
  const consume = (line) => {
    if (!line.trim()) return true;
    if (messages.length >= budget) {
      warnings.add("历史消息达到本次扫描数量上限，部分内容未导入。");
      requiresReview = true;
      return false;
    }
    let item;
    try { item = JSON.parse(line); } catch { warnings.add("部分历史记录格式无效，未导入。"); requiresReview = true; return true; }
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      warnings.add("部分历史记录格式不受支持，未导入。");
      requiresReview = true;
      return true;
    }
    if (item.sessionId !== undefined && item.sessionId !== fallbackId) {
      mismatched = true;
      requiresReview = true;
      return true;
    }
    const provider = item.providerData && typeof item.providerData === "object" ? item.providerData : {};
    if (item.hidden === true || item.isHidden === true || item.visibility === "hidden" ||
        provider.hidden === true || provider.isMeta === true || provider.visibility === "hidden" ||
        provider.transcriptVisibility === "hidden" || provider.uiVisibility === "hidden") {
      warnings.add("内部上下文和隐藏记录未导入。 ".trim());
      return true;
    }
    const stamp = date(item.timestamp);
    if (stamp && !firstTime) firstTime = stamp;
    if (stamp) lastTime = stamp;
    if (!firstCwd) firstCwd = string(item.cwd);
    if (item.type === "ai-title") {
      aiTitle = string(item.aiTitle, 256) || aiTitle;
      return true;
    }
    const add = (role, kind, value) => {
      if (!value) return;
      if (messages.length >= budget) {
        warnings.add("历史消息达到本次扫描数量上限，部分内容未导入。");
        return;
      }
      let text = value;
      if (text.includes("\0")) {
        text = text.replace(/\0/g, "\ufffd");
        warnings.add("部分历史消息包含无效字符，已替换。 ".trim());
      }
      const encoded = Buffer.from(text, "utf8");
      if (encoded.length > MAX_MESSAGE_BYTES) {
        text = encoded.subarray(0, MAX_MESSAGE_BYTES).toString("utf8").replace(/\ufffd$/, "");
        warnings.add("部分历史消息超过长度限制，已截断。");
        requiresReview = true;
      }
      const message = { role, kind, text, ...(stamp ? { createdAt: stamp } : {}) };
      const size = Buffer.byteLength(JSON.stringify(message), "utf8") + 1;
      if (size > outputBudget - messageBytes) {
        warnings.add("历史内容达到本次输出大小上限，部分内容未导入。");
        requiresReview = true;
        exhausted = true;
        return;
      }
      messages.push(message);
      messageBytes += size;
    };
    if (item.type === "message") {
      const content = bodyText(item.content);
      const meta = item.role === "system" || item.role === "developer" || provider.isMeta === true || provider.isSummary === true || provider.isCompacted === true || Boolean(provider.compactType) || content.includes("<cb_summary>");
      if (meta) warnings.add("内部上下文和压缩摘要未导入。 ".trim());
      else if (item.role === "user" || item.role === "assistant") {
        const visible = item.role === "user" ? visibleUserText(content) : { text: content, redacted: false };
        if (visible.ambiguous) { warnings.add("部分用户记录的内部包装不明确，已跳过以免误导。 ".trim()); requiresReview = true; }
        else if (visible.redacted) warnings.add("来源附带的内部上下文已过滤。 ".trim());
        add(item.role, "text", visible.text);
        if (Array.isArray(item.content) && item.content.some((part) => part && typeof part === "object" && !["text", "input_text", "output_text"].includes(part.type))) {
          warnings.add("历史附件或非文本消息未导入。");
          requiresReview = true;
        }
      } else { warnings.add("部分未知角色的历史消息未导入。"); requiresReview = true; }
    } else if (item.type === "function_call") {
      const name = string(item.name, 256) || "unknown";
      const args = typeof item.arguments === "string" ? item.arguments : item.arguments == null ? "" : JSON.stringify(item.arguments);
      add("assistant", "tool", `[历史工具调用：${name}]${args ? `\n${args}` : ""}`);
    } else if (item.type === "function_call_result") {
      const output = bodyText(item.output);
      if (output) add("assistant", "tool", `[历史工具结果]\n${output}`);
      else { warnings.add("部分工具结果是外部文件或非文本内容，未导入。"); requiresReview = true; }
    } else if (item.type === "reasoning") {
      warnings.add("内部推理内容未导入。 ".trim());
    } else if (item.type === "summary") {
      warnings.add("未确认是否对用户可见的摘要未导入。 ".trim());
      requiresReview = true;
    } else if (item.type === "file-history-snapshot") {
      warnings.add("历史文件快照未导入，也不会恢复工作区文件。");
    } else if (item.type !== "session-meta") {
      warnings.add("部分历史记录类型未识别，未导入。");
      requiresReview = true;
    }
    return !exhausted;
  };
  const finish = (result = {}) => {
    if (mismatched) warnings.add("文件内存在不属于本会话的记录，已跳过。");
    if (result.skippedLines) { warnings.add("部分历史记录超过单行大小限制，未导入。"); requiresReview = true; }
    if (result.truncated) { warnings.add("历史文件未完整读取，部分内容未导入；可单独选择该来源或缩小范围后重试。"); requiresReview = true; }
    return { messages, messageBytes, warnings: [...warnings], firstTime, lastTime, firstCwd, aiTitle, requiresReview };
  };
  return { consume, finish };
}

async function readTranscript(io, file, id, budget, outputBudget) {
  const parser = createTranscriptParser(id, budget, outputBudget, io);
  try {
    if (typeof io.readJsonLines === "function") {
      const result = await io.readJsonLines(file, parser.consume, { maxLineBytes: MAX_LINE_BYTES });
      return parser.finish(result);
    }
    const raw = await io.readText(file);
    let skippedLines = 0;
    for (const line of raw.split("\n")) {
      if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) { skippedLines++; continue; }
      if (parser.consume(line) === false) break;
    }
    return parser.finish({ skippedLines });
  } catch (error) {
    parser.finish().messages.dispose?.();
    throw error;
  }
}

async function roots(context, customPath, io) {
  if (customPath) {
    const type = await io.statPath(customPath);
    if (type === "file") return [{ file: customPath, root: path.dirname(customPath), index: null }];
    if (type !== "directory") return [];
    const projects = path.join(customPath, "projects");
    if (await io.statPath(projects) === "directory") return [{ root: projects, index: path.join(customPath, "workbuddy.db") }];
    return [{ root: customPath, index: null }];
  }
  const domestic = context.env?.WORKBUDDY_CONFIG_DIR || path.join(context.home, ".workbuddy");
  const international = path.join(context.home, ".workbuddy-ai");
  return [...new Set([domestic, international].map((item) => path.resolve(item)))].map((home) => ({ root: path.join(home, "projects"), index: path.join(home, "workbuddy.db") }));
}

async function collectSource(source, context, customPath, io) {
  if (source !== "workbuddy") return { sessions: [], status: "unsupported", warnings: ["不支持的历史来源。"] };
  const sessions = [];
  const warnings = new Set();
  let found = false;
  let failed = false;
  let totalMessages = 0;
  let totalOutputBytes = 0;
  let emitted = 0;
  const sourceLimits = typeof io.limits === "function" ? io.limits() : {};
  const allowance = (value, fallback) => Number.isSafeInteger(value) && value >= 0 ? Math.min(value, fallback) : fallback;
  const sessionLimit = allowance(sourceLimits.sessions, MAX_SESSIONS);
  const messageLimit = allowance(sourceLimits.messages, MAX_TOTAL_MESSAGES);
  const outputLimit = allowance(sourceLimits.outputBytes, MAX_TOTAL_TEXT_BYTES);
  let descriptors;
  try { descriptors = await roots(context, customPath, io); }
  catch { return { sessions, status: "error", warnings: ["WorkBuddy 历史目录无法读取。"] }; }

  for (const descriptor of descriptors) {
    let files;
    try {
      if (descriptor.file) {
        files = path.extname(descriptor.file).toLowerCase() === ".jsonl" ? [descriptor.file] : [];
        found = true;
      } else {
        const rootType = await io.statPath(descriptor.root);
        if (!rootType) continue;
        found = true;
        if (rootType !== "directory") throw new Error("invalid root");
        files = await io.listFiles(descriptor.root, {
          depth: 2,
          extensions: [".jsonl"],
          order: "desc",
          onSkipped: () => {
            failed = true;
            warnings.add("部分 WorkBuddy 历史文件或目录项无法安全扫描，已跳过；请检查大小、权限及链接。");
          },
        });
      }
    } catch {
      failed = true;
      warnings.add("部分 WorkBuddy 历史目录无法读取。");
      continue;
    }
    files = files.filter((file) => path.extname(file).toLowerCase() === ".jsonl" && safeId(path.basename(file, path.extname(file))));
    if (typeof io.fileInfo === "function") {
      const dated = [];
      for (const file of files) {
        try {
          const info = await io.fileInfo(file);
          if (!info || !Number.isFinite(info.mtimeMs)) throw new Error("invalid file information");
          dated.push({ file, mtimeMs: info.mtimeMs });
        } catch {
          failed = true;
          warnings.add("部分 WorkBuddy 历史文件无法安全读取，已跳过。");
        }
      }
      files = dated.sort((a, b) => b.mtimeMs - a.mtimeMs || a.file.localeCompare(b.file)).map((item) => item.file);
    }
    if (files.length > MAX_SESSIONS) {
      files = files.slice(0, MAX_SESSIONS);
      warnings.add("WorkBuddy 候选文件超过本次扫描上限，仅扫描最近修改的部分；可缩小目录后重试。");
    }
    const ids = [...new Set(files.map((file) => path.basename(file, path.extname(file))))];
    let indexed = null;
    try {
      if (descriptor.index && await io.exists(descriptor.index)) {
        const readDatabase = io.readDatabaseSnapshot || io.readDatabase;
        const rows = await readDatabase.call(io, descriptor.index, (db) => selectedRows(db, ids));
        indexed = new Map();
        for (const row of rows) {
          if (typeof row.id !== "string" || indexed.has(row.id)) throw new Error("duplicate id");
          indexed.set(row.id, row);
        }
      } else warnings.add("未找到 WorkBuddy 会话索引，删除状态未验证。 ".trim());
    } catch (error) {
      failed = true;
      warnings.add(error?.message === "Close the source Agent before importing its active history database."
        ? "WorkBuddy 索引仍有活动数据库日志，该目录未导入；请关闭来源应用后重试。"
        : "WorkBuddy 会话索引不可安全读取，该目录未导入；请关闭来源应用并检查大小、权限及链接后重试。");
      continue;
    }
    const counts = new Map();
    for (const file of files) {
      const id = path.basename(file, path.extname(file));
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    for (const file of files) {
      const remaining = typeof io.remaining === "function" ? io.remaining() : null;
      if (Number.isFinite(remaining?.readBytes) && remaining.readBytes <= 0) {
        warnings.add("WorkBuddy 达到本次读取预算，仅显示部分结果；请单独选择该来源或缩小范围后重试。");
        failed = true;
        break;
      }
      if (emitted >= sessionLimit || totalMessages >= messageLimit || totalOutputBytes + 16 * 1024 >= outputLimit) {
        warnings.add("WorkBuddy 达到本次会话、消息或输出预算，仅显示部分结果；请单独选择该来源或缩小范围后重试。");
        failed = true;
        break;
      }
      const id = path.basename(file, path.extname(file));
      const origin = path.resolve(file);
      if (origin.length > 1024 || /[\x00-\x1f\x7f-\x9f]/.test(origin)) {
        warnings.add("部分历史文件路径过长或无效，未导入。 ".trim());
        continue;
      }
      const row = indexed?.get(id);
      if (typeof row?.deleted_at === "number" && row.deleted_at > 0) continue;
      let transcript;
      try {
        transcript = await readTranscript(
          io, file, id,
          Math.min(MAX_MESSAGES_PER_SESSION, messageLimit - totalMessages),
          outputLimit - totalOutputBytes - 16 * 1024,
        );
      }
      catch (error) {
        if (error?.code === "HISTORY_STAGING_FAILED") throw error;
        failed = true;
        warnings.add("部分 WorkBuddy 对话正文无法读取。");
        continue;
      }
      if (!transcript.messages.length) { transcript.messages.dispose?.(); continue; }
      const localWarnings = [...transcript.warnings];
      if (!row) localWarnings.push("未找到对应的会话索引，归档和删除状态未验证。");
      else {
        const deletionKnown = row.__deleted_at_type === "null" ||
          (["integer", "real"].includes(row.__deleted_at_type) &&
            Number.isFinite(row.deleted_at) && (row.deleted_at === -1 || row.deleted_at === 0));
        if (!deletionKnown) localWarnings.push("来源会话的删除状态未验证。");
        if (typeof row.status !== "string" && typeof row.visibility !== "string") localWarnings.push("来源会话的归档状态未验证。");
      }
      if (counts.get(id) > 1) localWarnings.push("不同目录中存在同 ID 的会话，请核对后选择。");
      const archived = String(row?.status || "").toLowerCase() === "archived" || String(row?.visibility || "").toLowerCase() === "archived";
      if (archived) localWarnings.push("来源会话已归档。");
      const title = titleText(row?.custom_title) || titleText(row?.title) || titleText(transcript.aiTitle) || titleText(`WorkBuddy ${id}`);
      const cwd = workspacePath(row?.cwd) || workspacePath(transcript.firstCwd);
      if ((row?.cwd || transcript.firstCwd) && !cwd) localWarnings.push("来源工作目录无效或不受支持，已忽略。 ".trim());
      const session = {
        source: "workbuddy",
        sourceId: identifier(file, id),
        origin,
        title,
        workspacePath: cwd,
        createdAt: date(row?.created_at) || transcript.firstTime,
        updatedAt: date(row?.updated_at) || transcript.lastTime,
        archived,
        messages: transcript.messages,
        warnings: localWarnings,
        ...(transcript.requiresReview ? { requiresReview: true } : {}),
      };
      const sessionBytes = transcript.messageBytes + Buffer.byteLength(JSON.stringify({ ...session, messages: [] }), "utf8") + 1;
      if (sessionBytes > outputLimit - totalOutputBytes) {
        failed = true;
        warnings.add("部分 WorkBuddy 会话超过本次输出预算，未导入；请单独选择该来源或缩小范围后重试。");
        transcript.messages.dispose?.();
        continue;
      }
      totalMessages += transcript.messages.length;
      totalOutputBytes += sessionBytes;
      if (typeof io.stageSession === "function") io.stageSession(session);
      else sessions.push(session);
      emitted++;
    }
  }
  return { sessions, count: emitted, status: emitted ? "found" : failed ? "error" : found ? "unsupported" : "not_found", warnings: [...warnings] };
}

module.exports = { collectSource };
