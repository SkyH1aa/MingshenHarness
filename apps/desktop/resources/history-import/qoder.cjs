"use strict";

const path = require("node:path");
const { createHash } = require("node:crypto");
const { validPath } = require("./safe-io.cjs");

const MAX_SESSIONS = 100_000;
const MAX_MESSAGES = 5_000_000;
const MAX_SESSION_MESSAGES = 5_000_000;
const MAX_RECORDS = 5_000_000;
const MAX_BYTES = 10 * 1024 * 1024 * 1024;
const MAX_TEXT = 8 * 1024 * 1024 - 128;
const MAX_TOOL = MAX_TEXT - 512;
const BUDGET = "HISTORY_SOURCE_BUDGET_EXCEEDED";
const MIXED_SESSIONS = "QODER_MIXED_SESSION_IDS";
const UNKNOWN_STATE = "Qoder 历史的删除及归档状态无法完整验证，请在导入前核对。";

function object(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function clean(value, max, warnings) {
  if (typeof value !== "string") return "";
  const result = value.replace(/data:[^\s,;]{1,120}(?:;[^\s,]{1,80})?;base64,[a-z0-9+/=_-]+/gi, "[附件数据已省略]")
    .replace(/\b[a-zA-Z0-9+/=_-]{1024,}\b/g, "[长编码内容已省略]").replace(/\0/g, "");
  if (result !== value) warnings.add("部分附件数据、长编码内容或无效字符已省略。");
  const bytes = Buffer.from(result, "utf8");
  if (bytes.length > max) warnings.add("部分消息或工具输出超过长度限制，内容已截断。");
  return bytes.length > max ? bytes.subarray(0, max).toString("utf8").replace(/\ufffd$/, "") : result;
}

function label(value, fallback = "") {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, 80) || fallback : fallback;
}

function iso(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

function isInternal(value) {
  return /^\s*(?:<environment_context>|<user_instructions>|<permissions instructions>|<app-context>|# AGENTS\.md instructions\b|<system-reminder\b|<task-notification\b|<local-command-caveat\b)/i.test(value);
}

function toolContent(value, warnings) {
  if (typeof value === "string") return clean(value, MAX_TOOL, warnings);
  if (Array.isArray(value)) {
    const text = value.map((part) => {
      const item = object(part);
      return item.type === "text" && typeof item.text === "string" ? item.text : "";
    }).filter(Boolean).join("\n");
    if (value.some((part) => object(part).type !== "text")) warnings.add("部分非文本工具结果未导入。");
    return clean(text, MAX_TOOL, warnings);
  }
  if (value && typeof value === "object") {
    warnings.add("结构化工具结果仅导入可识别的文本字段。");
    const fields = object(value);
    const text = ["text", "content", "output", "result"]
      .map((key) => typeof fields[key] === "string" ? fields[key] : "")
      .filter(Boolean).join("\n");
    return clean(text, MAX_TOOL, warnings);
  }
  return "";
}

function tool(name, content, warnings) {
  const toolName = label(name, "工具");
  const text = toolContent(content, warnings);
  return `[只读历史工具记录] ${toolName}${text ? `\n${text}` : "（参数或结果未导入）"}`;
}

function scratch(io) {
  if (typeof io.createScratchStore === "function") return io.createScratchStore();
  const values = new Map();
  return {
    get: (key) => values.get(key),
    put: (key, value) => values.set(key, value),
    entries: (options) => options?.reverse ? [...values.entries()].reverse() : values.entries(),
    values: (options) => options?.reverse ? [...values.values()].reverse() : values.values(),
    dispose: () => values.clear(),
  };
}

function recordKey(id) { return createHash("sha256").update(id).digest("hex"); }
function sequence(io) { return typeof io.createMessages === "function" ? io.createMessages() : []; }
function reversed(items) { return Array.isArray(items) ? items.slice().reverse() : items.values({ reverse: true }); }
function unbranchedId(record) {
  return typeof record.uuid === "string" && record.uuid ? record.uuid :
    typeof record.id === "string" && Object.hasOwn(record, "parent_id") ? record.id : "";
}

function isHidden(record) {
  const message = object(record.message);
  const origin = object(record.origin);
  return record.isMeta === true || record.is_meta === true || record.isSynthetic === true ||
    record.isCompactSummary === true || record.isSidechain === true ||
    record.subagentId || record.subagent_id ||
    ["system", "developer", "summary", "progress"].includes(record.type) ||
    ["system", "developer"].includes(record.role) || ["system", "developer"].includes(message.role) ||
    ["analysis", "reasoning", "thinking"].includes(record.phase || record.channel || message.phase || message.channel) ||
    ["system", "agent_runtime"].includes(origin.kind);
}

// Collapse repeated snapshots by record ID, then follow the latest non-sidechain leaf.
function selectChain(records, warnings, io, hasParent) {
  const nodes = scratch(io);
  const refs = scratch(io);
  const visited = scratch(io);
  const chain = sequence(io);
  try {
  for (const [position, record] of records.entries()) {
    const id = hasParent ? (typeof record.uuid === "string" && record.uuid ? record.uuid : record.id) : unbranchedId(record);
    if (typeof id !== "string" || !id || (hasParent && id.length > 200)) continue;
    const key = recordKey(id);
    const previous = nodes.get(key);
    if (previous && previous.id !== id) throw new Error("Ambiguous history record.");
    if (previous) warnings.add("来源包含同一消息的多个快照，已使用最后一个。");
    nodes.put(key, { id, position });
  }
  if (!hasParent) {
    for (const [position, record] of records.entries()) {
      const id = unbranchedId(record);
      if (!id || nodes.get(recordKey(id))?.position === position) chain.push(position);
    }
    return { chain, reverse: false };
  }
  for (const record of records.values()) {
    if (!isHidden(record) && (record.type === "user" || record.type === "assistant" || record.role === "user" || record.role === "assistant") &&
        !(typeof record.uuid === "string" && record.uuid) && !(typeof record.id === "string" && record.id)) {
      warnings.add("部分可见消息没有分支标识，无法安全归入主链，未导入。");
      break;
    }
  }
  for (const node of nodes.values()) {
    const record = records.get(node.position);
    const parent = record.parentUuid ?? record.parent_id;
    if (typeof parent === "string" && parent) refs.put(recordKey(parent), true);
  }
  let selected = null;
  let firstTerminal = "";
  let multiple = false;
  let leafCounter = 0;
  for (const [key, node] of nodes.entries()) {
    if (refs.get(key)) continue;
    let leaf = node;
    leafCounter++;
    while (leaf && isHidden(records.get(leaf.position)) && visited.get(recordKey(leaf.id)) !== leafCounter) {
      visited.put(recordKey(leaf.id), leafCounter);
      const record = records.get(leaf.position);
      const parent = record.parentUuid ?? record.parent_id;
      leaf = typeof parent === "string" && parent ? nodes.get(recordKey(parent)) : null;
    }
    if (!leaf) continue;
    if (!firstTerminal) firstTerminal = leaf.id;
    else if (firstTerminal !== leaf.id) multiple = true;
    if (!selected || Number(leaf.position) > Number(selected.position)) selected = leaf;
  }
  if (!selected) { warnings.add("无法确定 Qoder 会话主分支，已跳过。"); return { chain, reverse: true }; }
  if (multiple) warnings.add("会话包含多个分支；只导入最后的可见主链，未合并其他分支。");
  let current = selected;
  leafCounter++;
  while (current) {
    const key = recordKey(current.id);
    if (visited.get(key) === leafCounter) { warnings.add("会话父记录存在循环，已停止回溯。"); break; }
    visited.put(key, leafCounter);
    chain.push(current.position);
    const record = records.get(current.position);
    const parent = record.parentUuid ?? record.parent_id;
    if (typeof parent !== "string" || !parent) break;
    current = nodes.get(recordKey(parent));
    if (!current) { warnings.add("会话父记录缺失，历史可能不完整。"); break; }
  }
  return { chain, reverse: true };
  } catch (error) {
    chain.dispose?.();
    throw error;
  } finally { nodes.dispose(); refs.dispose(); visited.dispose(); }
}

async function parseSession(io, file, metadata, indexTitle) {
  const warnings = new Set([UNKNOWN_STATE, "附件、隐藏推理、内部指令和不可识别的事件不会作为可执行状态导入。"]);
  if (metadata.parent_session_id || metadata.fork_from) warnings.add("来源包含分支关系，父会话未自动合并。");
  const records = scratch(io);
  const ids = (record) => [record.sessionId, record.session_id]
    .filter((value) => typeof value === "string" && value.trim())
    .map((value) => value.trim());
  const sessionIds = new Set(ids(metadata));
  let hasParent = false, count = 0, requiresReview = false;
  const consume = (line) => {
    if (++count > MAX_RECORDS) throw new Error(BUDGET);
    if (!line.trim()) return true;
    let record;
    try { record = JSON.parse(line); } catch { warnings.add("部分历史记录无法解析，已跳过。"); requiresReview = true; return true; }
    if (!record || typeof record !== "object" || Array.isArray(record)) { warnings.add("部分历史记录无法解析，已跳过。"); requiresReview = true; return true; }
    for (const id of ids(record)) sessionIds.add(id);
    if (sessionIds.size > 1) throw new Error(MIXED_SESSIONS);
    if (((typeof record.uuid === "string" && record.uuid) || (typeof record.id === "string" && record.id && Object.hasOwn(record, "parent_id"))) &&
      typeof (record.parentUuid ?? record.parent_id) === "string" && (record.parentUuid ?? record.parent_id)) hasParent = true;
    records.put(String(count).padStart(10, "0"), record);
    return true;
  };
  let messages;
  let chain;
  try {
  let readResult;
  if (typeof io.readJsonLines === "function") readResult = await io.readJsonLines(file, consume, { maxLineBytes: 8 * 1024 * 1024 });
  else {
    const content = await io.readText(file);
    for (const line of content.split("\n")) consume(line);
  }
  if (readResult?.skippedLines || readResult?.truncated) { warnings.add("历史文件未完整读取或含超长记录，请在原应用核对。"); requiresReview = true; }
  const sourceId = sessionIds.values().next().value || "";
  const selected = selectChain(records, warnings, io, hasParent);
  chain = selected.chain;
  messages = sequence(io);
  let sessionMeta = {};
  for (const record of records.values()) {
    if (record.type === "session_meta" && (!sourceId || ids(record).includes(sourceId))) { sessionMeta = record; break; }
  }
  let workspace = validPath(metadata.working_dir) ? metadata.working_dir : validPath(sessionMeta.cwd) ? sessionMeta.cwd : null;
  if (metadata.working_dir && !validPath(metadata.working_dir)) warnings.add("来源工作目录无效或不受支持，已忽略。");
  let created = null;
  let updated = null;
  let firstUser = "";
  let messageBytes = 0;
  const add = (role, text, when, kind = "text") => {
    if (!text || !text.trim()) return;
    if (messages.length >= MAX_SESSION_MESSAGES) throw new Error(BUDGET);
    const item = { role, text, createdAt: iso(when), kind };
    messageBytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (messageBytes > MAX_BYTES) throw new Error(BUDGET);
    if (!firstUser && role === "user" && kind === "text") firstUser = text;
    messages.push(item);
  };
  for (const position of selected.reverse ? reversed(chain) : chain) {
    const record = records.get(position);
    if (record.type === "session_meta" || isHidden(record)) continue;
    if (!workspace && validPath(record.cwd)) workspace = record.cwd;
    else if (!workspace && record.cwd) warnings.add("来源工作目录无效或不受支持，已忽略。");
    const when = record.timestamp ?? record.created_at;
    const parsedTime = iso(when);
    if (parsedTime) { created ??= parsedTime; updated = parsedTime; }
    const msg = object(record.message);
    const roleRaw = ["user", "assistant", "model", "gemini"].includes(record.type) ? record.type : record.role ?? msg.role;
    const role = roleRaw === "user" ? "user" : ["assistant", "model", "gemini"].includes(roleRaw) ? "assistant" : null;
    const content = typeof msg.content === "string" ? msg.content : null;
    if (role && content !== null) {
      const text = clean(content, MAX_TEXT, warnings);
      if (!(role === "user" && isInternal(text))) add(role, text, when);
      else warnings.add("来源附带的内部上下文已过滤。");
    }
    const parts = Array.isArray(msg.content) ? msg.content : Array.isArray(msg.parts) ? msg.parts : Array.isArray(record.parts) ? record.parts : [];
    let pendingText = "";
    const flushText = () => {
      if (pendingText && role) {
        const value = clean(pendingText, MAX_TEXT, warnings);
        if (!(role === "user" && isInternal(value))) add(role, value, when);
        else warnings.add("来源附带的内部上下文已过滤。");
      }
      pendingText = "";
    };
    for (const raw of parts) {
      const part = object(raw);
      const data = object(part.data);
      if (part.thought === true || ["thinking", "redacted_thinking", "reasoning"].includes(part.type)) continue;
      const text = part.type === "text" ? (part.text ?? data.text) : !part.type ? part.text : null;
      if (role && typeof text === "string") {
        pendingText += text;
        continue;
      }
      flushText();
      if (["tool_use", "tool_call"].includes(part.type)) {
        add("assistant", tool(part.name ?? data.name, "", warnings), when, "tool");
      } else if (part.type === "tool_result") {
        add("assistant", tool("工具结果", part.content ?? data.content, warnings), when, "tool");
      } else if (object(part.functionCall).name) {
        add("assistant", tool(part.functionCall.name, "", warnings), when, "tool");
      } else if (object(part.functionResponse).name) {
        add("assistant", tool(part.functionResponse.name, part.functionResponse.response, warnings), when, "tool");
      } else if (["image", "image_url", "document", "attachment", "file"].includes(part.type) || part.inlineData || part.fileData) {
        warnings.add("部分图片、音频或文档附件未导入。");
      } else if (part.type && part.type !== "finish") warnings.add("部分未知的消息内容未导入。");
    }
    flushText();
    if (record.type === "tool_result" && record.toolCallResult) {
      const result = object(record.toolCallResult);
      add("assistant", tool(result.name ?? result.displayName, result.result, warnings), when, "tool");
    }
  }
  if (!messages.length) { messages.dispose?.(); messages = null; return null; }
  const absolute = path.resolve(file);
  const id = createHash("sha256").update(process.platform === "win32" ? absolute.toLowerCase() : absolute).update("\0").update(sourceId.slice(0, 200)).digest("hex");
  return {
    source: "qoder", sourceId: id, origin: file,
    title: label(indexTitle || metadata.title, label(firstUser, "Qoder 会话")),
    workspacePath: workspace, createdAt: created, updatedAt: updated,
    archived: metadata.archived === true, messages, warnings: [...warnings],
    ...(requiresReview ? { requiresReview: true } : {}),
    _messageBytes: messageBytes,
  };
  } catch (error) {
    messages?.dispose?.();
    throw error;
  } finally { chain?.dispose?.(); records.dispose(); }
}

function readIndex(db) {
  const table = db.prepare("SELECT type, CASE WHEN length(CAST(sql AS BLOB))<=131072 THEN sql END AS sql FROM sqlite_schema WHERE name = ? COLLATE BINARY").get("chat_sessions");
  if (!table || table.type !== "table" || typeof table.sql !== "string" || !/^\s*CREATE\s+TABLE\b/i.test(table.sql)) throw new Error("Invalid Qoder index");
  const columns = db.prepare("PRAGMA table_xinfo('chat_sessions')").all();
  if (!["session_id", "title"].every((name) => columns.some((column) => column.name === name && column.hidden === 0))) throw new Error("Invalid Qoder index");
  const rows = db.prepare("SELECT CASE WHEN typeof(session_id)='text' AND length(CAST(session_id AS BLOB))<=1024 THEN session_id END AS session_id, CASE WHEN typeof(title)='text' AND length(CAST(title AS BLOB))<=4096 THEN title END AS title FROM chat_sessions LIMIT 100001");
  const index = new Map();
  let bytes = 0;
  let count = 0;
  for (const row of rows.iterate()) {
    count++;
    if (typeof row.session_id !== "string") throw new Error("Invalid Qoder index");
    bytes += Buffer.byteLength(row.session_id) + Buffer.byteLength(row.title || "");
    if (count > MAX_SESSIONS || bytes > 64 * 1024 * 1024) throw new Error("Qoder index budget");
    if (row.title) index.set(row.session_id, row.title);
  }
  return index;
}

async function readMetadata(file, io) {
  const metaFile = `${file.slice(0, -6)}-session.json`;
  if (!(await io.exists(metaFile))) return {};
  const value = JSON.parse(await io.readText(metaFile));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Qoder metadata");
  return value;
}

async function collectSource(source, context, customPath, io) {
  if (source !== "qoder") return { sessions: [], status: "unsupported", warnings: [] };
  const warnings = new Set([UNKNOWN_STATE, "默认不导入子代理会话；分支和附件可能不完整。"]);
  const env = object(context.env);
  const root = (key, fallback) => validPath(env[key]) ? env[key] : path.join(context.home, fallback);
  const specs = customPath ? [{ location: customPath, custom: true }] : [
    { location: path.join(root("QODER_CONFIG_DIR", ".qoder"), "projects"), app: "com.qoder.app.stable" },
    { location: path.join(root("QODERCN_CONFIG_DIR", ".qoder-cn"), "projects"), app: "com.qodercn.app.stable" },
    ...(validPath(env.QODER_PROJECTS_DIR) ? [{ location: env.QODER_PROJECTS_DIR }] : []),
  ];
  const sessions = [];
  const seen = new Set();
  let messageCount = 0;
  let bytes = 2;
  let errors = 0;
  let filesFound = 0;
  let emitted = 0;
  const limits = typeof io.limits === "function" ? io.limits() : {};
  const sessionLimit = Number.isSafeInteger(limits.sessions) ? Math.min(limits.sessions, MAX_SESSIONS) : MAX_SESSIONS;
  const messageLimit = Number.isSafeInteger(limits.messages) ? Math.min(limits.messages, MAX_MESSAGES) : MAX_MESSAGES;
  const outputLimit = Number.isSafeInteger(limits.outputBytes) ? Math.min(limits.outputBytes, MAX_BYTES) : MAX_BYTES;
  const onSkipped = () => {
    errors++;
    warnings.add("部分 Qoder 文件或目录项无法安全扫描，已跳过；请检查大小、权限及链接。");
  };
  for (const spec of specs) {
    let files;
    try {
      const kind = await io.statPath(spec.location);
      if (!kind) { if (spec.custom) errors++; continue; }
      files = kind === "file" ? [spec.location] : await io.listFiles(spec.location, { depth: 2, extensions: [".jsonl"], onSkipped });
      files = files.filter((file) => {
        if (!/\.jsonl$/i.test(file) || /^agent-/i.test(path.basename(file)) || /(?:^|[\\/])subagents(?:[\\/]|$)/i.test(file)) return false;
        if (!spec.custom && spec.app) {
          const parts = path.relative(spec.location, file).split(path.sep);
          if (parts.length !== 2 && !(parts.length === 3 && parts[1].toLowerCase() === "transcript")) return false;
        }
        const absolute = path.resolve(file);
        const key = process.platform === "win32" ? absolute.toLowerCase() : absolute;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort();
      if (files.length + filesFound > MAX_SESSIONS) {
        errors++;
        warnings.add("Qoder 历史超过单次候选文件上限，仅扫描一部分；请缩小所选目录后重试。");
        files = files.slice(0, Math.max(0, MAX_SESSIONS - filesFound));
      }
      filesFound += files.length;
      let index = new Map();
      const needsIndex = spec.app && files.some((file) => path.basename(path.dirname(file)).toLowerCase() === "transcript");
      if (needsIndex && context.appData && validPath(context.appData)) {
        const indexFile = path.join(context.appData, spec.app, "main.sqlite");
        if (await io.exists(indexFile)) {
          const readDatabase = io.readDatabaseSnapshot || io.readDatabase;
          index = await readDatabase.call(io, indexFile, readIndex);
        }
      }
      for (const file of files) {
        if (emitted >= sessionLimit || messageCount >= messageLimit || bytes >= outputLimit) {
          errors++;
          warnings.add("Qoder 历史达到单次会话、消息或输出大小预算，仅显示已读取的部分，请缩小目录后重试。");
          break;
        }
        let candidate;
        try {
          const metadata = await readMetadata(file, io);
          if (metadata.deleted === true || metadata.is_deleted === true || metadata.deleted_at) continue;
          const title = index.get(path.basename(file, ".jsonl"));
          const parsed = await parseSession(io, file, metadata, title);
          if (!parsed) { warnings.add("部分文件没有可识别的可见对话，已跳过。"); continue; }
          const { _messageBytes, ...session } = parsed;
          const size = _messageBytes + Buffer.byteLength(JSON.stringify({ ...session, messages: [] })) + 1;
          if (messageCount + session.messages.length > messageLimit || bytes + size > outputLimit) {
            session.messages.dispose?.();
            errors++;
            warnings.add("Qoder 历史达到单次消息或输出大小预算，仅显示已读取的部分，请缩小目录后重试。");
            break;
          }
          messageCount += session.messages.length;
          bytes += size;
          candidate = session;
        } catch (error) {
          if (error?.message === BUDGET || error?.code === "HISTORY_STAGING_FAILED") throw error;
          if (error?.message === MIXED_SESSIONS) {
            warnings.add("Qoder 历史文件包含不同会话标识，已跳过该文件，避免串联内容或误绑定工作目录。");
          } else {
            errors++;
            warnings.add("部分 Qoder 会话或其元信息无法安全读取，已跳过该会话。");
          }
          continue;
        }
        if (typeof io.stageSession === "function") {
          try { io.stageSession(candidate); }
          catch (error) { error.historyStageFailure = true; throw error; }
        } else sessions.push(candidate);
        emitted++;
      }
    } catch (error) {
      if (error?.message === BUDGET || error?.code === "HISTORY_STAGING_FAILED" || error?.historyStageFailure) throw error;
      errors++;
      warnings.add("Qoder 路径、索引或会话无法安全读取，请关闭原软件后重试。");
    }
  }
  return { sessions, count: emitted, status: emitted ? "found" : errors ? "error" : filesFound ? "unsupported" : "not_found", warnings: [...warnings] };
}

module.exports = { collectSource };
