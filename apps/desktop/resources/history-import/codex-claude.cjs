"use strict";

const path = require("node:path");
const { createHash } = require("node:crypto");

const MAX_SESSIONS = 100_000;
const MAX_MESSAGES = 5_000_000;
const MAX_RECORDS = 5_000_000;
const MAX_MESSAGE_CHARS = 8 * 1024 * 1024;
const MAX_TOOL_CHARS = MAX_MESSAGE_CHARS;
const MAX_SOURCE_MESSAGES = 5_000_000;
const MAX_SOURCE_BYTES = 10 * 1024 * 1024 * 1024;
const SOURCE_BUDGET_ERROR = "历史达到本次会话、消息或 10 GiB 读取预算，部分内容未导入。";
const SENSITIVE_OMISSION = "附件、隐藏推理、内部指令和不可识别的事件不会作为可执行状态导入。";

function object(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function cleanText(value, max = MAX_MESSAGE_CHARS, warnings) {
  if (typeof value !== "string") return "";
  const cleaned = value
    .replace(/data:[^\s,;]{1,120}(?:;[^\s,]{1,80})?;base64,[a-z0-9+/=_-]+/gi, "[附件数据已省略]")
    .replace(/\b[a-zA-Z0-9+/=_-]{1024,}\b/g, "[长编码内容已省略]")
    .replace(/\u0000/g, "");
  if (warnings && cleaned !== value) warnings.add("部分附件数据、长编码内容或无效字符已省略。");
  if (warnings && cleaned.length > max) warnings.add("部分消息或工具输出超过长度限制，内容已截断。");
  return cleaned.slice(0, max);
}

function time(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

function shortTitle(value) {
  return cleanText(value, 120).replace(/\s+/g, " ").trim().slice(0, 80);
}

function titleFrom(messages, fallback) {
  return shortTitle(messages.find((message) => message.role === "user" && message.kind !== "tool")?.text) || fallback;
}

function safeId(value, fallback) {
  return typeof value === "string" && /^[a-zA-Z0-9._:-]{1,200}$/.test(value) ? value : fallback;
}

function pathId(file) {
  return createHash("sha256").update(path.resolve(file).toLowerCase()).digest("hex").slice(0, 32);
}

function isInternalInput(text) {
  return /^\s*(?:<environment_context>|<user_instructions>|<permissions instructions>|<app-context>|# AGENTS\.md instructions\b)/i.test(text);
}

function claudeUserText(value, warnings) {
  if (typeof value !== "string") return "";
  const internalTags = ["system-reminder", "task-notification", "user-prompt-submit-hook", "local-command-caveat", "local-command-stdout", "local-command-stderr", "command-name", "command-message", "command-args"];
  const hasInternalTag = (text) => internalTags.some((tag) => new RegExp(`<\\/?${tag}\\b`, "i").test(text));
  const queries = [...value.matchAll(/<user_query>([\s\S]*?)<\/user_query>/gi)];
  if (!queries.length) {
    if (hasInternalTag(value) || /<\/?user_query\b/i.test(value) || isInternalInput(value)) {
      warnings.add("部分用户记录包含内部指令或不明确的包装，未导入。");
      return "";
    }
    return cleanText(value, MAX_MESSAGE_CHARS, warnings);
  }
  const match = queries[0];
  if (queries.length !== 1 || hasInternalTag(match[1]) || /<\/?user_query\b/i.test(match[1]) || isInternalInput(match[1])) {
    warnings.add("部分用户记录包含内部指令或不明确的包装，未导入。");
    return "";
  }
  let outside = value.slice(0, match.index) + value.slice(match.index + match[0].length);
  for (const tag of internalTags) {
    outside = outside.replace(new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${tag}\\s*>`, "gi"), "");
  }
  if (outside.trim()) {
    warnings.add("部分用户记录包含内部指令或不明确的包装，未导入。");
    return "";
  }
  warnings.add("来源附带的内部上下文已过滤。");
  return cleanText(match[1], MAX_MESSAGE_CHARS, warnings);
}

function contentText(content, warnings) {
  if (typeof content === "string") return cleanText(content, MAX_MESSAGE_CHARS, warnings);
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const item of content) {
    const block = object(item);
    if (["text", "Text", "input_text", "output_text"].includes(block.type)) {
      const text = cleanText(block.text, MAX_MESSAGE_CHARS, warnings);
      if (text) parts.push(text);
    } else if (["image", "input_image", "image_url", "local_image", "audio", "input_audio", "local_audio", "document", "attachment", "file"].includes(block.type)) {
      parts.push("[附件未导入]");
      warnings.add("部分图片、音频或文档附件未导入。");
    } else {
      warnings.add("部分未知的消息内容未导入。");
    }
  }
  const combined = parts.join("\n");
  if (combined.length > MAX_MESSAGE_CHARS) warnings.add("部分消息或工具输出超过长度限制，内容已截断。");
  return combined.slice(0, MAX_MESSAGE_CHARS);
}

function toolText(name, output, warnings) {
  const label = shortTitle(typeof name === "string" ? name : "工具") || "工具";
  const result = typeof output === "string" ? cleanText(output, MAX_TOOL_CHARS, warnings) : "";
  return `[只读历史工具记录] ${label}${result ? `\n${result}` : "（参数或结果未导入）"}`;
}

function add(messages, role, text, date, kind = "text") {
  if (!text || !text.trim()) return;
  messages.push({ role, text, createdAt: time(date), kind });
}

function scratch(io) {
  if (typeof io.createScratchStore === "function") return io.createScratchStore();
  const store = new Map();
  return {
    get: (key) => store.get(key), put: (key, value) => store.set(key, value),
    delete: (key) => store.delete(key), entries: () => store.entries(), dispose: () => store.clear(),
  };
}

function messageAt(messages, index) {
  return typeof messages.get === "function" ? messages.get(index) : messages[index];
}

function setMessage(messages, index, value) {
  if (typeof messages.set === "function") messages.set(index, value);
  else messages[index] = value;
}

function truncateMessages(messages, length) {
  if (typeof messages.truncate === "function") messages.truncate(length);
  else messages.length = length;
}

function dispose(value) {
  if (typeof value?.dispose === "function") value.dispose();
}

function rollback(messages, rawCount) {
  const count = Number.isSafeInteger(rawCount) && rawCount > 0 ? rawCount : 0;
  let remaining = count;
  for (let i = messages.length - 1; i >= 0 && remaining; i--) {
    const item = messageAt(messages, i);
    if (item.role === "user" && item.kind !== "tool") {
      remaining--;
      if (!remaining) truncateMessages(messages, i);
    }
  }
  if (remaining) truncateMessages(messages, 0);
}

function hashLine(hash, line) {
  hash.update(line.endsWith("\r") ? line.slice(0, -1) : line).update("\n");
}

async function readRecords(io, file, maxBytes, compressed, warnings) {
  const backing = scratch(io);
  let count = 0;
  let malformed = 0;
  const hash = createHash("sha256");
  const append = (line) => {
    hashLine(hash, line);
    if (!line.trim()) return;
    let parsed;
    try { parsed = JSON.parse(line); }
    catch { malformed++; return; }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) backing.put(`r:${count++}`, parsed);
    else malformed++;
  };
  try {
    const settings = { maxBytes, maxLines: MAX_RECORDS, maxLineBytes: MAX_MESSAGE_CHARS };
    let result;
    if (compressed && typeof io.readZstdLines === "function") result = await io.readZstdLines(file, append, settings);
    else if (compressed) {
      const text = await io.readZstdText(file, { maxBytes });
      const lines = text.split("\n");
      if (lines.at(-1) === "") lines.pop();
      for (const line of lines) append(line);
      result = { truncated: false, skippedLines: 0 };
    } else result = await io.readJsonLines(file, append, settings);
    if (malformed) warnings.add("部分历史记录无法解析，已跳过。源文件可能仍在写入或格式发生变化。");
    const partial = result.truncated || result.skippedLines > 0;
    return {
      records: {
        get length() { return count; },
        get(index) { return backing.get(`r:${index}`); },
        *[Symbol.iterator]() { for (let index = 0; index < count; index++) yield backing.get(`r:${index}`); },
        dispose() { dispose(backing); },
      },
      digest: partial ? null : hash.digest("hex"), partial, skippedLines: result.skippedLines, malformed,
    };
  } catch (error) {
    dispose(backing);
    throw error;
  }
}

function appendCodexResponse(messages, payload, timestamp, warnings) {
  const type = payload.type;
  if (type === "message" && (payload.role === "user" || payload.role === "assistant")) {
    if (payload.role === "assistant" && ["analysis", "reasoning"].includes(payload.phase || payload.channel)) return;
    const text = contentText(payload.content, warnings);
    if (payload.role !== "user" || !isInternalInput(text)) add(messages, payload.role, text, timestamp);
  } else if (["function_call", "custom_tool_call", "local_shell_call"].includes(type)) {
    add(messages, "assistant", toolText(payload.name || type, "", warnings), timestamp, "tool");
  } else if (["function_call_output", "custom_tool_call_output"].includes(type)) {
    const output = typeof payload.output === "string" ? payload.output : contentText(payload.output, warnings);
    add(messages, "assistant", toolText("工具结果", output, warnings), timestamp, "tool");
  }
}

function appendCodexItem(messages, item, timestamp, warnings) {
  const type = String(item.type || "").toLowerCase();
  if (type === "usermessage" || type === "agentmessage") {
    const role = type === "usermessage" ? "user" : "assistant";
    if (role === "assistant" && ["analysis", "reasoning"].includes(item.phase || item.channel)) return;
    const text = contentText(item.content, warnings);
    if (role !== "user" || !isInternalInput(text)) add(messages, role, text, timestamp);
  } else if (["functioncalloutput", "commandexecution", "dynamictoolcall", "mcptoolcall", "filechange", "collabagenttoolcall", "subagentactivity", "websearch"].includes(type)) {
    const rawOutput = item.output ?? item.aggregated_output;
    const result = typeof rawOutput === "string" ? rawOutput : contentText(rawOutput, warnings);
    add(messages, "assistant", toolText(item.name || item.tool || type, result, warnings), timestamp, "tool");
  }
}

function parseCodex(records, file, indexNames, compressed, archiveState, io) {
  const warnings = new Set([SENSITIVE_OMISSION]);
  let metaRecord;
  for (const record of records) if (record.type === "session_meta") { metaRecord = record; break; }
  const meta = object(metaRecord?.payload);
  const messages = typeof io.createMessages === "function" ? io.createMessages() : [];
  const origins = scratch(io);
  const completedItems = scratch(io);
  const messageOrigins = new Set();
  let ignoredRevisions = false;
  let messageGeneration = 0;
  let firstDate = null;
  let lastDate = null;
  try {
  for (const record of records) {
    const date = time(record.timestamp);
    if (date) { if (!firstDate) firstDate = date; lastDate = date; }
    const payload = object(record.payload);
    if (typeof meta.subagent_history_start_ordinal === "number" && typeof record.ordinal === "number" && record.ordinal < meta.subagent_history_start_ordinal) continue;
    if (record.type === "event_msg" && payload.type === "thread_rolled_back") {
      rollback(messages, payload.num_turns);
      continue;
    }
    const before = messages.length;
    let origin = "";
    let key = "";
    if (record.type === "event_msg" && payload.type === "item_completed") {
      const item = object(payload.item);
      key = typeof item.id === "string" ? `${item.type}:${item.id}` : "";
      origin = "completed";
      appendCodexItem(messages, item, record.timestamp, warnings);
    } else if (record.type === "response_item") {
      origin = "response";
      appendCodexResponse(messages, payload, record.timestamp, warnings);
    } else if (record.type === "event_msg" && payload.type === "user_message") {
      origin = "event";
      const textValue = cleanText(payload.message, MAX_MESSAGE_CHARS, warnings);
      if (!isInternalInput(textValue)) add(messages, "user", textValue, record.timestamp);
    } else if (record.type === "event_msg" && payload.type === "agent_message") {
      origin = "event";
      if (!["analysis", "reasoning"].includes(payload.phase || payload.channel)) {
        add(messages, "assistant", cleanText(payload.message, MAX_MESSAGE_CHARS, warnings), record.timestamp);
      }
    }
    if (messages.length > before) {
      // An index can be reused after rollback; the generation prevents an old
      // completed-item ID from replacing an unrelated new message at that index.
      origins.put(`gen:${before}`, ++messageGeneration);
      const current = messageAt(messages, before);
      if (current.kind !== "tool") messageOrigins.add(origin);
      const previous = before ? messageAt(messages, before - 1) : null;
      const completedKey = key ? createHash("sha256").update(key).digest("hex") : "";
      const completed = completedKey ? completedItems.get(completedKey) : undefined;
      if (completed && completed.index < before && origins.get(`gen:${completed.index}`) === completed.generation) {
        setMessage(messages, completed.index, messages.pop());
      } else if (previous && origins.get(`origin:${before - 1}`) !== origin && previous.role === current.role && previous.kind === current.kind && previous.text === current.text) {
        messages.pop();
        if (completedKey) completedItems.put(completedKey, { index: before - 1, generation: origins.get(`gen:${before - 1}`) });
        warnings.add("相邻的不同格式重复记录已合并；同一内容的非相邻记录会保留。");
      } else {
        origins.put(`origin:${before}`, origin);
        if (completedKey) completedItems.put(completedKey, { index: before, generation: messageGeneration });
      }
    }
    if (record.type === "compacted") ignoredRevisions = true;
  }
  if (messageOrigins.size > 1) warnings.add("会话包含多种历史记录格式；无法确认的重复记录已保留，请核对。");
  if (ignoredRevisions) warnings.add("包含上下文压缩记录；仅显示可识别的原始可见历史，未恢复模型上下文。 ");
  const inheritedHistory = Boolean(meta.history_base || meta.forked_from_id || meta.parent_thread_id || object(meta.source).subagent);
  if (inheritedHistory) {
    warnings.add("此会话包含分支或子代理关系；外部父会话及继承历史未自动合并。");
  }
  if (compressed) warnings.add("该历史来自压缩 JSONL 文件。");
  if (archiveState === null) warnings.add("所选文件的归档状态无法确认，导入后默认未归档。");
  if (!metaRecord) warnings.add("未找到会话元数据，标题和工作目录可能不完整。");
  if (messages.length > MAX_MESSAGES) {
    truncateMessages(messages, MAX_MESSAGES);
    warnings.add(`会话超过 ${MAX_MESSAGES} 条消息，后续消息未导入。`);
  }
  const id = safeId(meta.id, pathId(file));
  return {
    source: "codex", sourceId: id, origin: file,
    title: shortTitle(indexNames.get(id)) || titleFrom(messages, "Codex 会话"),
    workspacePath: typeof meta.cwd === "string" ? meta.cwd : null, archived: archiveState === true,
    createdAt: time(meta.timestamp) || firstDate, updatedAt: lastDate,
    messages, warnings: [...warnings], ...(inheritedHistory ? { requiresReview: true } : {}),
  };
  } catch (error) {
    dispose(messages);
    throw error;
  } finally {
    dispose(origins);
    dispose(completedItems);
  }
}

function claudeChain(records, warnings, allowSidechain, io) {
  const graph = scratch(io);
  const chain = scratch(io);
  const eligible = (entry) => ["user", "assistant", "progress", "system", "attachment"].includes(entry.type) && typeof entry.uuid === "string";
  const key = (uuid) => createHash("sha256").update(uuid).digest("hex");
  let count = 0;
  try {
    for (let index = 0; index < records.length; index++) {
      const entry = records.get(index);
      if (!eligible(entry)) continue;
      count++;
      graph.put(`i:${key(entry.uuid)}`, index);
      if (typeof entry.parentUuid === "string" && entry.parentUuid) graph.put(`p:${key(entry.parentUuid)}`, true);
    }
    if (!count) return { length: 0, get: () => undefined, dispose: () => { dispose(graph); dispose(chain); } };
    let main = null;
    let fallback = null;
    let leafCount = 0;
    let traversal = 0;
    for (let index = 0; index < records.length; index++) {
      let entry = records.get(index);
      if (!eligible(entry) || graph.get(`p:${key(entry.uuid)}`)) continue;
      let recordIndex = index;
      traversal++;
      while (entry) {
        const visitKey = `v:${key(entry.uuid)}`;
        if (graph.get(visitKey) === traversal) break;
        graph.put(visitKey, traversal);
        if (entry.type === "user" || entry.type === "assistant") {
          leafCount++;
          const score = graph.get(`i:${key(entry.uuid)}`);
          const candidate = { recordIndex, score };
          if (!fallback || score > fallback.score) fallback = candidate;
          if ((allowSidechain || !entry.isSidechain) && !entry.teamName && !entry.isMeta && (!main || score > main.score)) main = candidate;
          break;
        }
        recordIndex = typeof entry.parentUuid === "string" ? graph.get(`i:${key(entry.parentUuid)}`) : undefined;
        entry = recordIndex === undefined ? null : records.get(recordIndex);
      }
    }
    const best = main || fallback;
    if (!best) {
      warnings.add("无法确定 Claude 会话主分支，未按文件顺序猜测。");
      return { length: 0, get: () => undefined, dispose: () => { dispose(graph); dispose(chain); } };
    }
    let length = 0;
    let recordIndex = best.recordIndex;
    let entry = records.get(recordIndex);
    while (entry && !graph.get(`s:${key(entry.uuid)}`)) {
      graph.put(`s:${key(entry.uuid)}`, true);
      chain.put(String(length++), recordIndex);
      const parent = typeof entry.parentUuid === "string" && entry.parentUuid ? graph.get(`i:${key(entry.parentUuid)}`) : undefined;
      if (entry.parentUuid && parent === undefined) warnings.add("会话包含缺失的父记录，历史可能不完整。");
      recordIndex = parent;
      entry = parent === undefined ? null : records.get(parent);
    }
    if (entry) warnings.add("会话父记录存在循环，已停止回溯。");
    if (leafCount > 1) warnings.add("此会话包含多个分支；已按主链选择，其余分支未合并。");
    for (const item of records) {
      if (eligible(item) && !graph.get(`s:${key(item.uuid)}`) && Array.isArray(object(item.message).content) && object(item.message).content.some((part) => object(part).type === "tool_result")) {
        warnings.add("部分并行工具结果不在已选主链上，未自动合并。");
        break;
      }
    }
    return {
      length,
      get(index) { return records.get(chain.get(String(length - 1 - index))); },
      dispose() { dispose(graph); dispose(chain); },
    };
  } catch (error) {
    dispose(graph);
    dispose(chain);
    throw error;
  }
}

function parseClaude(records, file, allowSidechain, io) {
  const warnings = new Set([SENSITIVE_OMISSION]);
  let titleRecord;
  for (const entry of records) {
    if (entry.isCompactSummary || entry.logicalParentUuid || entry.subtype === "compact_boundary") {
      warnings.add("压缩摘要和内部上下文未导入；压缩边界之前的部分历史可能未恢复。");
    }
    if (entry.type === "custom-title" && typeof entry.customTitle === "string") titleRecord = entry;
  }
  const chain = claudeChain(records, warnings, allowSidechain, io);
  const messages = typeof io.createMessages === "function" ? io.createMessages() : [];
  let first = null;
  let firstDate = null;
  let lastDate = null;
  try {
  for (let index = 0; index < chain.length; index++) {
    const entry = chain.get(index);
    if (!first && typeof entry.sessionId === "string") first = entry;
    const date = time(entry.timestamp);
    if (date) { if (!firstDate) firstDate = date; lastDate = date; }
    if (!["user", "assistant"].includes(entry.type) || entry.isMeta || entry.isCompactSummary || entry.teamName || (entry.isSidechain && !allowSidechain)) continue;
    const message = object(entry.message);
    if (message.role && message.role !== entry.type) continue;
    if (typeof message.content === "string") {
      const text = entry.type === "user" ? claudeUserText(message.content, warnings) : cleanText(message.content, MAX_MESSAGE_CHARS, warnings);
      add(messages, entry.type, text, entry.timestamp);
      continue;
    }
    if (!Array.isArray(message.content)) continue;
    const userText = entry.type === "user"
      ? claudeUserText(message.content.map((raw) => {
        const part = object(raw);
        return part.type === "text" && typeof part.text === "string" ? part.text : "";
      }).join(""), warnings)
      : "";
    let userTextAdded = false;
    for (const raw of message.content) {
      const part = object(raw);
      if (part.type === "text") {
        if (entry.type === "user") {
          if (!userTextAdded) add(messages, entry.type, userText, entry.timestamp);
          userTextAdded = true;
        } else {
          add(messages, entry.type, cleanText(part.text, MAX_MESSAGE_CHARS, warnings), entry.timestamp);
        }
      } else if (part.type === "tool_use") {
        add(messages, "assistant", toolText(part.name, "", warnings), entry.timestamp, "tool");
      } else if (part.type === "tool_result") {
        const output = typeof part.content === "string" ? part.content : contentText(part.content, warnings);
        add(messages, "assistant", toolText("工具结果", claudeUserText(output, warnings), warnings), entry.timestamp, "tool");
      } else if (["image", "document", "audio", "file"].includes(part.type)) {
        warnings.add("部分图片、音频或文档附件未导入。");
        add(messages, entry.type, "[附件未导入]", entry.timestamp, "note");
      } else if (!["thinking", "redacted_thinking"].includes(part.type)) {
        warnings.add("部分未知的消息内容未导入。");
      }
    }
  }
  if (messages.length > MAX_MESSAGES) {
    truncateMessages(messages, MAX_MESSAGES);
    warnings.add(`会话超过 ${MAX_MESSAGES} 条消息，后续消息未导入。`);
  }
  if (!messages.length) { dispose(messages); return null; }
  first ||= {};
  const isChild = /^agent-.*\.jsonl$/i.test(path.basename(file));
  if (isChild) warnings.add("此文件是子代理历史；未自动还原父子关联或其他子代理文件。");
  const base = path.basename(file).replace(/\.jsonl$/i, "");
  // Child sessions share the root sessionId; the child filename is their stable identity.
  const id = safeId(isChild ? base : first.sessionId || base, pathId(file));
  const requiresReview = warnings.has("会话包含缺失的父记录，历史可能不完整。") ||
    warnings.has("会话父记录存在循环，已停止回溯。") ||
    warnings.has("压缩摘要和内部上下文未导入；压缩边界之前的部分历史可能未恢复。");
  return {
    source: "claude_code", sourceId: id, origin: file,
    title: shortTitle(titleRecord?.customTitle) || titleFrom(messages, isChild ? "Claude Code 子代理" : "Claude Code 会话"),
    workspacePath: typeof first.cwd === "string" ? first.cwd : null,
    createdAt: firstDate, updatedAt: lastDate,
    messages, warnings: [...warnings], ...(requiresReview ? { requiresReview: true } : {}),
  };
  } catch (error) {
    dispose(messages);
    throw error;
  } finally {
    chain.dispose();
  }
}

async function readCodexIndex(root, io, warnings) {
  const names = new Map();
  const file = path.join(root, "session_index.jsonl");
  try {
    if (!(await io.exists(file))) return names;
    // An append-only index is authoritative for titles only when read to EOF.
    const readBytes = io.remaining().readBytes;
    const index = await io.readJsonLines(file, (line) => {
      if (!line.trim()) return;
      try {
        const record = JSON.parse(line);
        if (typeof record.id === "string" && shortTitle(record.thread_name) && names.size < MAX_SESSIONS) names.set(record.id, record.thread_name);
      } catch { warnings.add("Codex 会话标题索引不可读取，使用对话内容生成标题。"); }
    }, { maxBytes: Math.min(128 * 1024 * 1024, readBytes), maxLines: MAX_RECORDS, maxLineBytes: MAX_MESSAGE_CHARS });
    if (index.truncated || index.skippedLines) {
      warnings.add("Codex 会话标题索引未完整读取，使用对话内容生成标题。");
      names.clear();
    }
  } catch {
    warnings.add("Codex 会话标题索引不可读取，使用对话内容生成标题。");
  }
  return names;
}

function underDirectory(directory, file) {
  const relative = path.relative(path.resolve(directory), path.resolve(file));
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function collectSource(source, context, customPath, io) {
  if (source !== "codex" && source !== "claude_code") return { sessions: [], status: "unsupported", warnings: [] };
  const warnings = new Set();
  const env = object(context.env);
  const home = context.home;
  const root = source === "codex"
    ? (typeof env.CODEX_HOME === "string" && env.CODEX_HOME.trim() ? env.CODEX_HOME : path.join(home, ".codex"))
    : (typeof env.CLAUDE_CONFIG_DIR === "string" && env.CLAUDE_CONFIG_DIR.trim() ? env.CLAUDE_CONFIG_DIR : path.join(home, ".claude"));
  const indexNames = source === "codex" && !customPath ? await readCodexIndex(root, io, warnings) : new Map();
  let files = [];
  let errors = 0;
  let incomplete = false;
  const onSkipped = () => {
    errors++;
    incomplete = true;
    warnings.add("部分历史文件或目录项无法安全扫描，已跳过；请检查大小、权限及链接。");
  };
  let explicitFile = false;
  if (customPath) {
    try {
      const kind = await io.statPath(customPath);
      if (kind === "file") { files = [customPath]; explicitFile = true; }
      else if (kind === "directory") files = await io.listFiles(customPath, { depth: source === "codex" ? 4 : 1, extensions: source === "codex" ? [".jsonl", ".zst"] : [".jsonl"], order: "desc", onSkipped });
      else return { sessions: [], status: "error", warnings: ["所选历史路径不存在或不可读取。"] };
    } catch { return { sessions: [], status: "error", warnings: ["所选历史路径无法安全读取。"] }; }
  } else {
    const dirs = source === "codex" ? [path.join(root, "sessions"), path.join(root, "archived_sessions")] : [path.join(root, "projects")];
    for (const dir of dirs) {
      try {
        if (await io.exists(dir)) files.push(...await io.listFiles(dir, { depth: source === "codex" ? 3 : 1, extensions: source === "codex" ? [".jsonl", ".zst"] : [".jsonl"], order: "desc", onSkipped }));
      } catch { errors++; incomplete = true; }
    }
  }
  if (source === "codex") {
    files = files.filter((file) => explicitFile ? /\.jsonl(?:\.zst)?$/i.test(file) : /^rollout-.*\.jsonl(?:\.zst)?$/i.test(path.basename(file)));
  } else {
    files = files.filter((file) => /\.jsonl$/i.test(file) && (!/(?:^|[\\/])subagents(?:[\\/]|$)/i.test(file) || customPath === file));
    warnings.add("默认扫描主会话；子代理历史可手动选择对应 JSONL 文件导入。");
  }
  const pathKey = (file) => process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file);
  let unique = [...new Map(files.map((file) => [pathKey(file), file])).values()];
  if (source === "codex" && !explicitFile) {
    const names = new Set(unique.map(pathKey));
    // Codex prefers the plain rollout when both official compression siblings exist.
    const withoutSiblings = unique.filter((file) => !/\.jsonl\.zst$/i.test(file) || !names.has(pathKey(file.slice(0, -4))));
    if (withoutSiblings.length !== unique.length) warnings.add("发现同名压缩副本，按来源应用规则优先普通文件；可单独选择压缩文件并在原应用核对。");
    unique = withoutSiblings;
  }
  const candidates = [];
  for (const file of unique) {
    try {
      const info = await io.fileInfo(file);
      if (!info || !Number.isFinite(info.mtimeMs)) throw new Error("History file is missing.");
      candidates.push({ file, ...info });
    }
    catch { onSkipped(); }
  }
  candidates.sort((left, right) => right.mtimeMs - left.mtimeMs || right.file.localeCompare(left.file));
  const limits = io.limits();
  const sessionLimit = Math.min(MAX_SESSIONS, limits.sessions);
  const messageLimit = Math.min(MAX_SOURCE_MESSAGES, limits.messages);
  const outputLimit = Math.min(MAX_SOURCE_BYTES, limits.outputBytes);
  if (candidates.length > MAX_SESSIONS) {
    warnings.add("历史超过本次候选文件预算，仅优先扫描最近修改的部分；请单独选择来源或缩小目录后重试。");
    incomplete = true;
    errors++;
    candidates.length = MAX_SESSIONS;
  }
  const sessions = [];
  const staged = typeof io.stageSession === "function";
  const stagedHandles = new Set();
  const sessionIds = new Map();
  let messageCount = 0;
  let serializedBytes = 2;
  let sessionCount = 0;
  for (const candidate of candidates) {
    const { file } = candidate;
    let data;
    let parsed;
    try {
      if (sessionCount >= sessionLimit) {
        warnings.add("历史超过本次候选文件预算，仅优先扫描最近修改的部分；请单独选择来源或缩小目录后重试。");
        incomplete = true;
        errors++;
        break;
      }
      const remaining = io.remaining().readBytes;
      if (remaining <= 0) {
        warnings.add("已达到本次历史文件读取预算，后续文件未扫描。");
        incomplete = true;
        errors++;
        break;
      }
      const compressed = /\.zst$/i.test(file);
      data = await readRecords(io, file, remaining, compressed, warnings);
      const isSelectedChild = explicitFile && /^agent-.*\.jsonl$/i.test(path.basename(file));
      const archiveState = underDirectory(path.join(root, "archived_sessions"), file)
        ? true
        : underDirectory(path.join(root, "sessions"), file)
          ? false
          : customPath && path.resolve(file).split(/[\\/]+/).some((part) => part.toLowerCase() === "archived_sessions") ? true : null;
      parsed = source === "codex"
        ? parseCodex(data.records, file, indexNames, compressed, archiveState, io)
        : parseClaude(data.records, file, isSelectedChild, io);
      if (parsed && data.malformed) parsed.warnings.push("部分历史记录无法解析，已跳过。源文件可能仍在写入或格式发生变化。");
      if (data.partial) {
        warnings.add("部分历史仅扫描了文件前段，或跳过了超长记录；请在原应用核对后再导入。");
        incomplete = true;
        errors++;
        if (parsed) {
          parsed.requiresReview = true;
          parsed.warnings.push("此会话仅扫描了文件前段，或跳过了超长记录；后续分支或回退可能未读取，内容可能包含已撤回的旧稿，请在原应用核对。");
        }
      }
      if (!parsed) { warnings.add("部分文件没有可识别的可见对话，已跳过。"); continue; }
      let group = sessionIds.get(parsed.sourceId);
      if (!group) {
        group = { entries: [] };
        sessionIds.set(parsed.sourceId, group);
      } else {
        if (data.digest && group.entries.some((entry) => entry.digest === data.digest && entry.archiveState === archiveState)) {
          warnings.add("相同内容的历史副本已合并。");
          continue;
        }
        const warning = source === "codex"
          ? "检测到 Codex 同一会话存在不同历史文件，无法确认现行版本；作为独立候选保留，可能包含已撤回的旧稿，请核对后选择。"
          : "检测到 Claude Code 同一会话存在不同历史文件，无法确认现行版本；作为独立候选保留，可能包含已撤回的旧稿，请核对后选择。";
        warnings.add(warning);
        for (const entry of group.entries) {
          if (entry.session) {
            entry.session.requiresReview = true;
            if (!entry.session.warnings.includes(warning)) entry.session.warnings.push(warning);
          }
          if (entry.handle !== undefined) io.markStagedSessionsForReview([entry.handle], warning);
        }
        parsed.requiresReview = true;
        parsed.warnings.push(warning);
      }
      const seen = { digest: data.digest, archiveState, session: null, handle: undefined };
      if (!parsed.messages.length) {
        group.entries.push(seen);
        warnings.add("部分文件没有可识别的可见对话，已跳过。");
        continue;
      }
      if (explicitFile) {
        parsed.requiresReview = true;
        parsed.warnings.push(source === "codex"
          ? "手动选择的 Codex 历史文件可能是已撤回或过期的旧稿，无法核实现行版本，请在原应用确认。"
          : "手动选择的 Claude Code 历史文件可能是过期的旧稿，无法核实现行版本，请在原应用确认。");
      }
      const remainingMessages = messageLimit - messageCount;
      if (remainingMessages <= 0) {
        warnings.add(SOURCE_BUDGET_ERROR);
        incomplete = true;
        errors++;
        break;
      }
      if (parsed.messages.length > remainingMessages) {
        truncateMessages(parsed.messages, remainingMessages);
        parsed.requiresReview = true;
        parsed.warnings.push("此会话达到本次消息预算，仅导入前面的部分消息。");
        warnings.add(SOURCE_BUDGET_ERROR);
        incomplete = true;
        errors++;
      }
      const { messages, ...metadata } = parsed;
      let size = Buffer.byteLength(JSON.stringify(metadata)) + 16;
      for (const message of messages) {
        size += Buffer.byteLength(JSON.stringify(message)) + 1;
        if (size > outputLimit - serializedBytes) break;
      }
      if (serializedBytes + size > outputLimit) {
        warnings.add(SOURCE_BUDGET_ERROR);
        incomplete = true;
        errors++;
        continue;
      }
      const count = parsed.messages.length;
      if (staged) {
        seen.handle = io.stageSession(parsed);
        stagedHandles.add(seen.handle);
      } else {
        sessions.push(parsed);
        seen.session = parsed;
      }
      group.entries.push(seen);
      messageCount += count;
      serializedBytes += size;
      sessionCount++;
      parsed = null;
    } catch (error) {
      if (error?.code === "ENOSPC" || error?.code === "HISTORY_STAGING_FAILED") throw error;
      if (error?.message === "HISTORY_SOURCE_BUDGET_EXCEEDED") {
        warnings.add(SOURCE_BUDGET_ERROR);
        errors++;
        incomplete = true;
        break;
      }
      errors++;
      incomplete = true;
    } finally {
      if (parsed?.messages) dispose(parsed.messages);
      if (data?.records) data.records.dispose();
    }
  }
  if (errors) warnings.add("部分历史未能完整导入；请检查文件大小、权限并关闭来源应用后重试。");
  if (incomplete && !explicitFile) {
    const warning = "未读取的文件可能包含同一会话的较新版本或重复记录，无法核实现行版本；导入前请在原应用核对。";
    warnings.add(warning);
    for (const session of sessions) {
      session.requiresReview = true;
      session.warnings.push(warning);
    }
    if (stagedHandles.size) io.markStagedSessionsForReview([...stagedHandles], warning);
  }
  return { sessions, status: sessionCount ? "found" : errors ? "error" : candidates.length ? "unsupported" : "not_found", warnings: [...warnings] };
}

module.exports = { collectSource };
