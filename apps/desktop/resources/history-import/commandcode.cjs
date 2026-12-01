"use strict";

const { createHash } = require("node:crypto");
const path = require("node:path");
const { validPath } = require("./safe-io.cjs");

const MAX_SESSIONS = 100_000;
const MAX_RECORDS = 5_000_000;
const MAX_MESSAGES = 5_000_000;
const MAX_SOURCE_MESSAGES = 5_000_000;
const MAX_SOURCE_BYTES = 10 * 1024 * 1024 * 1024;
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const MAX_MESSAGE_CHARS = MAX_LINE_BYTES - 128;
const MAX_TOOL_CHARS = MAX_LINE_BYTES - 1024;
const ENTRY_TYPES = new Set([
  "message", "model_change", "effort_change", "compaction", "branch_summary",
  "custom", "custom_message", "label", "session_info",
]);
const OMITTED = "历史中的隐藏推理、内部指令和压缩摘要未导入。";

function object(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function scratch(io) {
  if (typeof io.createScratchStore === "function") return io.createScratchStore();
  const values = new Map();
  return { get: (key) => values.get(key), put: (key, value) => values.set(key, value), dispose: () => values.clear() };
}

function sequence(io) { return typeof io.createMessages === "function" ? io.createMessages() : []; }
function reversed(items) { return Array.isArray(items) ? items.slice().reverse() : items.values({ reverse: true }); }

function text(value, max, warnings) {
  if (typeof value !== "string") return "";
  const clean = value
    .replace(/data:[^\s,;]{1,120}(?:;[^\s,]{1,80})?;base64,[a-z0-9+/=_-]+/gi, "[附件数据已省略]")
    .replace(/\b[a-zA-Z0-9+/=_-]{1024,}\b/g, "[长编码内容已省略]")
    .replace(/\0/g, "");
  if (warnings && clean !== value) warnings.add("部分附件数据、长编码内容或无效字符已省略。");
  const encoded = Buffer.from(clean, "utf8");
  if (warnings && encoded.length > max) warnings.add("部分消息或工具输出超过长度限制，内容已截断。");
  return encoded.length > max ? encoded.subarray(0, max).toString("utf8").replace(/\ufffd$/, "") : clean;
}

function title(value) {
  return text(value, 256).replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim();
}

function date(value) {
  return typeof value === "string" && value.length <= 80 && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString() : null;
}

function safeId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 256 &&
    !/[\x00-\x1f\x7f/\\]/.test(value) && value !== "." && value !== "..";
}

function sourceId(file, id) {
  const origin = path.resolve(file);
  const stablePath = process.platform === "win32" ? origin.toLowerCase() : origin;
  return createHash("sha256").update(stablePath).update("\0").update(id).digest("hex");
}

function safeUserText(value, warnings) {
  if (typeof value !== "string") return "";
  if (/<\/?(?:system-reminder|user-prompt-submit-hook|task-notification|environment_context|user_instructions|local-command-caveat|local-command-stdout|local-command-stderr|command-name|command-message|command-args)\b/i.test(value) ||
      /^\s*(?:# AGENTS\.md instructions\b|<permissions instructions>|<app-context>)/i.test(value)) {
    warnings.add("部分用户记录包含内部指令或不明确的包装，未导入。");
    return "";
  }
  return text(value, MAX_MESSAGE_CHARS, warnings);
}

function add(messages, role, kind, content, timestamp, warnings) {
  if (!content || !content.trim()) return;
  if (messages.length >= MAX_MESSAGES) {
    warnings.add("会话超过本次消息数量上限，后续内容未导入。");
    return;
  }
  messages.push({ role, kind, text: content, createdAt: date(timestamp) });
}

function toolContent(content, warnings) {
  if (typeof content === "string") return text(content, MAX_TOOL_CHARS, warnings);
  if (!Array.isArray(content)) return "";
  const result = content.map((item) => {
    const part = object(item);
    return part.type === "text" ? text(part.text, MAX_TOOL_CHARS, warnings) : "";
  }).filter(Boolean).join("\n");
  return text(result, MAX_TOOL_CHARS, warnings);
}

function appendMessage(messages, entry, warnings) {
  const message = object(entry.message);
  const meta = object(message.meta);
  const entryMeta = object(entry.meta);
  if (!["user", "assistant"].includes(message.role) || message.hidden === true || message.isHidden === true ||
      message.isMeta === true || message.visibility === "hidden" || entry.hidden === true || entry.isHidden === true ||
      entry.isMeta === true || entry.visibility === "hidden" || entryMeta.isMeta === true || entryMeta.isSummary === true ||
      meta.hidden === true || meta.isMeta === true || meta.isCompacted === true || meta.isSummary === true || meta.isAutomated === true ||
      ["analysis", "reasoning"].includes(message.channel) || ["analysis", "reasoning"].includes(message.phase) ||
      ["analysis", "reasoning"].includes(entry.channel) || ["analysis", "reasoning"].includes(entry.phase)) {
    warnings.add(OMITTED);
    return;
  }
  const content = message.content;
  if (typeof content === "string") {
    const value = message.role === "user" ? safeUserText(content, warnings) : text(content, MAX_MESSAGE_CHARS, warnings);
    add(messages, message.role, "text", value, entry.timestamp, warnings);
    return;
  }
  if (!Array.isArray(content)) {
    warnings.add("部分未知消息内容未导入。");
    return;
  }
  const combinedUserText = message.role === "user"
    ? safeUserText(content.map((raw) => {
      const item = object(raw);
      return item.type === "text" && typeof item.text === "string" ? item.text : "";
    }).join(""), warnings)
    : "";
  let addedUserText = false;
  for (const raw of content) {
    const part = object(raw);
    if (part.type === "text") {
      const value = message.role === "user" ? (addedUserText ? "" : combinedUserText) : text(part.text, MAX_MESSAGE_CHARS, warnings);
      if (message.role === "user") addedUserText = true;
      add(messages, message.role, "text", value, entry.timestamp, warnings);
    } else if (part.type === "tool_use" && message.role === "assistant") {
      const name = title(part.name) || "工具";
      let args = "";
      if (part.input && typeof part.input === "object") args = text(JSON.stringify(part.input), MAX_TOOL_CHARS, warnings);
      add(messages, "assistant", "tool", `[历史工具调用：${name}]${args ? `\n${args}` : ""}`, entry.timestamp, warnings);
    } else if (part.type === "tool_result") {
      const output = toolContent(part.content, warnings);
      add(messages, "assistant", "tool", `[历史工具结果]${output ? `\n${output}` : "（非文本内容未导入）"}`, entry.timestamp, warnings);
    } else if (["thinking", "redacted_thinking", "reasoning"].includes(part.type)) {
      warnings.add(OMITTED);
    } else {
      warnings.add("历史附件或非文本内容未导入。");
    }
  }
}

async function parse(io, file, meta) {
  const warnings = new Set([OMITTED, "CommandCode 会话的归档状态无法验证，默认未归档。"]);
  const byId = scratch(io);
  const visited = scratch(io);
  const chain = sequence(io);
  let messages = sequence(io);
  let mode = null, header = null, last = null, name = "", sessionId = "", createdAt = null, updatedAt = null;
  let count = 0, entryCount = 0, malformed = 0, incomplete = false;
  const consume = (line) => {
    if (++count > MAX_RECORDS) throw new Error("HISTORY_SOURCE_BUDGET_EXCEEDED");
    if (!line.trim()) return true;
    let item;
    try { item = JSON.parse(line); } catch { malformed++; return true; }
    if (!item || typeof item !== "object" || Array.isArray(item)) { malformed++; return true; }
    if (!mode) {
      mode = object(object(item).metadata).version === 2 ? "v2" : "v3";
      if (mode === "v2") warnings.add("CommandCode v2 历史未记录可靠的工作目录，已留空；请在导入后手动核对。");
    }
    if (mode === "v2") {
      const metadata = object(item.metadata);
      if (metadata.version !== 2 || !safeId(item.sessionId) || !["user", "assistant", "tool"].includes(item.role) ||
          !(typeof item.content === "string" || Array.isArray(item.content)) || (item.role === "tool" && !Array.isArray(item.content))) {
        warnings.add("部分旧版历史记录格式不受支持，未导入。"); incomplete = true; return true;
      }
      if (sessionId && sessionId !== item.sessionId) throw new Error("Ambiguous history session ID.");
      sessionId = item.sessionId;
      const when = date(item.timestamp);
      if (!createdAt && when) createdAt = when;
      if (when) updatedAt = when;
      const content = Array.isArray(item.content) ? item.content.map((rawPart) => {
        const part = object(rawPart);
        if (item.role === "tool" && part.type !== "tool-result") { warnings.add("部分旧版工具记录格式不受支持，未导入。"); return null; }
        if (part.type === "tool-call") return { type: "tool_use", name: part.toolName, input: part.input };
        if (part.type !== "tool-result") return part;
        const output = part.output;
        const value = typeof output === "string" ? output : object(output).value;
        return { type: "tool_result", content: typeof value === "string" ? value : value == null ? "" : JSON.stringify(value) };
      }).filter(Boolean) : item.content;
      appendMessage(messages, { timestamp: item.timestamp, message: { role: item.role === "tool" ? "user" : item.role, content, meta: metadata } }, warnings);
      return true;
    }
    if (!header) {
      if (item.type !== "session" || item.version !== 3 || !safeId(item.id) || !date(item.timestamp) || typeof item.cwd !== "string") throw new Error("Unsupported history header.");
      header = item;
      return true;
    }
    if (!ENTRY_TYPES.has(item.type) || !safeId(item.id) || !(item.parentId === null || safeId(item.parentId)) || !date(item.timestamp)) { malformed++; return true; }
    if (byId.get(item.id)) throw new Error("Ambiguous history entry ID.");
    byId.put(item.id, item);
    entryCount++;
    last = item;
    if (item.type === "session_info") name = item.name;
    return true;
  };
  try {
    let readResult;
    if (typeof io.readJsonLines === "function") readResult = await io.readJsonLines(file, consume, { maxLineBytes: MAX_LINE_BYTES });
    else {
      const raw = await io.readText(file);
      for (const line of raw.split("\n")) {
        if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) { incomplete = true; warnings.add("历史记录超过单行大小限制，未导入。"); continue; }
        consume(line.replace(/\r$/, ""));
      }
    }
    if (readResult?.skippedLines || readResult?.truncated) { incomplete = true; warnings.add("历史文件未完整读取或含超长记录，请在原应用核对。"); }
    if (!mode || (mode === "v2" ? !sessionId : !header)) throw new Error("Unsupported history header.");
    if (malformed) { incomplete = true; warnings.add(mode === "v2" ? "部分历史记录无法解析，已跳过。" : "部分历史记录无法解析，所选分支可能不完整。"); }
    if (mode === "v3") {
      let entry = last, visitedCount = 0;
      while (entry) {
        if (visited.get(entry.id)) throw new Error("Cyclic history branch.");
        visited.put(entry.id, true);
        visitedCount++;
        chain.push(entry.id);
        if (entry.parentId !== null && !byId.get(entry.parentId)) throw new Error("Incomplete history branch.");
        entry = entry.parentId === null ? null : byId.get(entry.parentId);
      }
      if (visitedCount < entryCount) warnings.add("检测到其他历史分支；仅导入最后记录所在分支。");
      for (const id of reversed(chain)) {
        const item = byId.get(id);
        if (item.type === "message") appendMessage(messages, item, warnings);
      }
      if (header.parentSession) warnings.add("来源会话含分支关系，未还原父子会话关联或其他分支。");
    }
    if (meta.parentSessionId) warnings.add("来源会话含分支关系，未还原父子会话关联或其他分支。");
    if (!messages.length) { messages.dispose?.(); messages = null; return null; }
    let fallback = "", messageBytes = 0;
    for (const item of messages) {
      if (!fallback && item.role === "user" && item.kind === "text") fallback = item.text;
      if (item.kind === "tool") warnings.add("工具调用和结果仅作为历史文本，不会重新执行。");
      messageBytes += Buffer.byteLength(JSON.stringify(item)) + 1;
      if (messageBytes > MAX_SOURCE_BYTES) throw new Error("HISTORY_SOURCE_BUDGET_EXCEEDED");
    }
    const workspacePath = mode === "v3" && validPath(header.cwd) ? header.cwd : null;
    if (mode === "v3" && header.cwd && !workspacePath) warnings.add("来源工作目录无效或不受支持，已忽略。");
    const origin = path.resolve(file);
    if (origin.length > 1024 || /[\x00-\x1f\x7f-\x9f]/.test(origin)) throw new Error("Invalid origin.");
    return {
      source: "commandcode", sourceId: sourceId(file, mode === "v2" ? sessionId : header.id), origin,
      title: title(name) || title(meta.title) || title(fallback) || "CommandCode 会话",
      workspacePath, createdAt: mode === "v2" ? createdAt : date(header.timestamp),
      updatedAt: mode === "v2" ? updatedAt : date(last?.timestamp) || date(header.timestamp),
      archived: false, messages, warnings: [...warnings], ...(incomplete ? { requiresReview: true } : {}), _messageBytes: messageBytes,
    };
  } catch (error) { messages?.dispose?.(); throw error; }
  finally { byId.dispose(); visited.dispose(); chain.dispose?.(); }
}

async function collectSource(source, context, customPath, io) {
  if (source !== "commandcode") return { sessions: [], status: "unsupported", warnings: [] };
  const warnings = new Set();
  let files = [];
  let found = false;
  let failed = false;
  const onSkipped = () => {
    failed = true;
    warnings.add("部分 CommandCode 历史文件或目录项无法安全扫描，已跳过；请检查大小、权限及链接。");
  };
  try {
    if (customPath) {
      const kind = await io.statPath(customPath);
      if (kind === "file") {
        found = true;
        if (/\.jsonl$/i.test(customPath) && !/\.(?:checkpoints|prompts)\.jsonl$/i.test(customPath)) files = [customPath];
      } else if (kind === "directory") {
        found = true;
        const projects = path.join(customPath, "projects");
        const directory = await io.statPath(projects) === "directory" ? projects : customPath;
        files = await io.listFiles(directory, { depth: 1, extensions: [".jsonl"], onSkipped });
      } else return { sessions: [], status: "error", warnings: ["所选 CommandCode 历史路径不存在或不可读取。"] };
    } else {
      const directory = path.join(context.home, ".commandcode", "projects");
      const kind = await io.statPath(directory);
      if (kind) {
        found = true;
        if (kind !== "directory") throw new Error("Invalid history root.");
        files = await io.listFiles(directory, { depth: 1, extensions: [".jsonl"], onSkipped });
      }
    }
  } catch {
    return { sessions: [], status: "error", warnings: ["CommandCode 历史目录无法安全读取。"] };
  }
  files = [...new Set(files.filter((file) => /\.jsonl$/i.test(file) && !/\.(?:checkpoints|prompts)\.jsonl$/i.test(file)))].sort();
  if (files.length > MAX_SESSIONS) throw new Error("HISTORY_SOURCE_BUDGET_EXCEEDED");
  const sessions = [];
  let messages = 0;
  let bytes = 0;
  let emitted = 0;
  const limits = typeof io.limits === "function" ? io.limits() : {};
  const sessionLimit = Number.isSafeInteger(limits.sessions) ? Math.min(limits.sessions, MAX_SESSIONS) : MAX_SESSIONS;
  const messageLimit = Number.isSafeInteger(limits.messages) ? Math.min(limits.messages, MAX_SOURCE_MESSAGES) : MAX_SOURCE_MESSAGES;
  const outputLimit = Number.isSafeInteger(limits.outputBytes) ? Math.min(limits.outputBytes, MAX_SOURCE_BYTES) : MAX_SOURCE_BYTES;
  for (const file of files) {
    if (emitted >= sessionLimit || messages >= messageLimit || bytes >= outputLimit) {
      failed = true;
      warnings.add("CommandCode 历史达到本次会话、消息或输出预算，仅显示已读取的部分。");
      break;
    }
    let session;
    try {
      const metaPath = `${file.slice(0, -6)}.meta.json`;
      let meta = {};
      const metaExists = await io.exists(metaPath);
      if (metaExists) {
        try {
          const parsed = JSON.parse(await io.readText(metaPath));
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid meta.");
          meta = parsed;
        } catch {
          failed = true;
          warnings.add("CommandCode 会话元信息不可安全读取，该会话未导入。");
          continue;
        }
      } else warnings.add("CommandCode 会话元信息未找到，标题可能不完整。");
      session = await parse(io, file, meta);
      if (!session) { warnings.add("部分 CommandCode 历史没有可识别的可见消息。"); continue; }
      if (!metaExists) session.warnings.push("CommandCode 会话元信息未找到，标题可能不完整。");
    } catch (error) {
      if (error?.message === "HISTORY_SOURCE_BUDGET_EXCEEDED" || error?.code === "HISTORY_STAGING_FAILED") throw error;
      failed = true;
      warnings.add("部分 CommandCode 历史文件无法安全读取或格式不受支持。");
      continue;
    }
    const { _messageBytes, ...candidate } = session;
    const size = _messageBytes + Buffer.byteLength(JSON.stringify({ ...candidate, messages: [] }));
    if (messages + candidate.messages.length > messageLimit || bytes + size > outputLimit) {
      candidate.messages.dispose?.();
      failed = true;
      warnings.add("CommandCode 历史达到本次会话、消息或输出预算，仅显示已读取的部分。");
      break;
    }
    messages += candidate.messages.length;
    bytes += size;
    if (typeof io.stageSession === "function") io.stageSession(candidate);
    else sessions.push(candidate);
    emitted++;
  }
  return { sessions, count: emitted, status: emitted ? "found" : failed ? "error" : found ? "unsupported" : "not_found", warnings: [...warnings] };
}

module.exports = { collectSource };
