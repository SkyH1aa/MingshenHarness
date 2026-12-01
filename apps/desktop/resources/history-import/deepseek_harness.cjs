"use strict";

const { createHash } = require("node:crypto");
const path = require("node:path");
const { validPath } = require("./safe-io.cjs");

const MAX_SESSIONS = 100_000;
const MAX_MESSAGES = 5_000_000;
const MAX_SESSION_MESSAGES = 5_000_000;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024 * 1024;
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const MAX_MESSAGE_BYTES = MAX_LINE_BYTES - 128;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cleanTitle(value) {
  return typeof value === "string" ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim().slice(0, 256) : "";
}

function date(value) {
  if (!Number.isSafeInteger(value) || value < 0 || Object.is(value, -0)) return null;
  const result = new Date(value);
  return Number.isNaN(result.getTime()) ? null : result.toISOString();
}

function generation(file) {
  const match = /^session(?:\.v([1-9][0-9]*))?\.jsonl(\.zstd)?$/.exec(path.basename(file));
  if (!match) return null;
  const version = match[1] === undefined ? 0 : Number(match[1]);
  return Number.isSafeInteger(version) ? { version, compressed: Boolean(match[2]) } : null;
}

function identifier(directory, id) {
  const resolved = path.resolve(directory);
  return createHash("sha256").update(process.platform === "win32" ? resolved.toLowerCase() : resolved).update("\0").update(id).digest("hex");
}

function textBlocks(content, warnings) {
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "reasoning") warnings.add("内部推理内容未导入。 ".trim());
    else if (block.type !== "tool-call") warnings.add("历史附件或非文本内容未导入。 ".trim());
  }
  return parts.join("\n");
}

function toolResultText(content, warnings) {
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "tool-result" && Array.isArray(block.content)) parts.push(textBlocks(block.content, warnings));
    else warnings.add("部分工具结果包含非文本内容，未导入。 ".trim());
  }
  return parts.filter(Boolean).join("\n");
}

async function parseTranscript(io, file, expectedVersion, singleFile, compressed) {
  const warnings = new Set();
  let header = null;
  const messages = typeof io.createMessages === "function" ? io.createMessages() : [];
  let title = "";
  let lastTime = null;
  let firstUser = "";
  let hasTool = false;
  let messageBytes = 0;
  let excluded = false;
  let requiresReview = false;
  function add(role, kind, value, createdAt) {
    if (!value) return;
    if (messages.length >= MAX_SESSION_MESSAGES) throw new Error("HISTORY_SOURCE_BUDGET_EXCEEDED");
    let text = value.replace(/\0/g, "\ufffd");
    const encoded = Buffer.from(text, "utf8");
    if (encoded.length > MAX_MESSAGE_BYTES) {
      text = encoded.subarray(0, MAX_MESSAGE_BYTES).toString("utf8").replace(/\ufffd$/, "");
      warnings.add("部分历史消息超过长度限制，已截断。 ".trim());
      requiresReview = true;
    }
    const item = { role, kind, text, ...(createdAt ? { createdAt } : {}) };
    messageBytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (messageBytes > MAX_OUTPUT_BYTES) throw new Error("HISTORY_SOURCE_BUDGET_EXCEEDED");
    if (!firstUser && role === "user" && kind === "text") firstUser = text;
    if (kind === "tool") hasTool = true;
    messages.push(item);
  }
  const consume = (line, _number, framing = { terminated: true }) => {
    if (!framing.terminated) { warnings.add("历史记录末尾不完整，仅导入完整记录。 ".trim()); requiresReview = true; return false; }
    if (!header) {
      try { header = JSON.parse(line); } catch { throw new Error("Invalid history header."); }
      if (!isRecord(header) || header.type !== "session" || ![2, 3, 4].includes(header.version) ||
          header.version !== expectedVersion || typeof header.id !== "string" || !header.id || header.id.length > 256 ||
          /[\x00-\x1f\x7f-\x9f]/.test(header.id)) throw new Error("Unsupported history format.");
      const subagent = header.origin === "subagent" || (typeof header.delegationDepth === "number" && header.delegationDepth > 0) || header.parentSession;
      if (!singleFile && subagent) { excluded = true; return false; }
      if (singleFile && subagent) warnings.add("所选文件是子 Agent 会话，已作为独立历史导入。 ".trim());
      return true;
    }
    if (!line.trim()) return true;
    let event;
    try { event = JSON.parse(line); } catch { warnings.add("历史记录损坏，仅导入此前完整内容。 ".trim()); requiresReview = true; return false; }
    if (!isRecord(event) || !isRecord(event.data) || typeof event.type !== "string") { warnings.add("部分记录格式不受支持，未导入。 ".trim()); requiresReview = true; return true; }
    const data = event.data;
    const eventTime = date(event.time);
    if (eventTime) lastTime = eventTime;
    if (event.type === "session/title") { title = cleanTitle(data.title) || title; return true; }
    if (event.type === "system/message" || event.type === "developer/message") { warnings.add("系统和开发者上下文未导入。 ".trim()); return true; }
    if (["user/message", "assistant/message", "tool/result"].includes(event.type) && event.surfaceOp !== "append") {
      warnings.add("模型上下文替换记录未导入，保留用户可见的原始对话。 ".trim());
      return true;
    }
    if (event.type === "user/message") {
      if (data.role === "user" && data.source?.kind === "user") add("user", "text", textBlocks(data.content, warnings), eventTime);
      else warnings.add("内部上下文未导入。 ".trim());
    } else if (event.type === "assistant/message") {
      const message = data.message;
      if (isRecord(message) && message.role === "assistant" && message.source?.kind === "model") add("assistant", "text", textBlocks(message.content, warnings), eventTime);
    } else if (event.type === "tool/call") {
      const name = cleanTitle(data.name) || "unknown";
      const args = typeof data.arguments === "string" ? data.arguments : "";
      add("assistant", "tool", `[历史工具调用：${name}]${args ? `\n${args}` : ""}`, eventTime);
    } else if (event.type === "tool/result") {
      const message = data.message;
      if (isRecord(message) && (message.role === "tool" || message.role === "user")) {
        const blocks = message.role === "user" && Array.isArray(message.content)
          ? message.content.filter((block) => isRecord(block) && block.type === "tool-result")
          : message.content;
        const text = toolResultText(blocks, warnings);
        if (text) add("assistant", "tool", `[历史工具结果]\n${text}`, eventTime);
      }
    }
    return true;
  };
  try {
    let result;
    if (compressed && typeof io.readZstdLines === "function") result = await io.readZstdLines(file, consume, { maxLineBytes: MAX_LINE_BYTES });
    else if (!compressed && typeof io.readJsonLines === "function") result = await io.readJsonLines(file, consume, { maxLineBytes: MAX_LINE_BYTES });
    else {
      const raw = compressed ? await io.readZstdText(file) : await io.readText(file);
      let start = 0, number = 0;
      while (start < raw.length) {
        const end = raw.indexOf("\n", start);
        const line = raw.slice(start, end < 0 ? raw.length : end).replace(/\r$/, "");
        if (Buffer.byteLength(line) > MAX_LINE_BYTES) { result = { skippedLines: 1, truncated: true }; break; }
        number++;
        if (consume(line, number, { terminated: end >= 0 }) === false) break;
        start = end < 0 ? raw.length : end + 1;
      }
    }
    if (excluded) { messages.dispose?.(); return null; }
    if (!header) throw new Error("Invalid history header.");
    if (result?.skippedLines || result?.truncated) {
      warnings.add("历史文件未完整读取或含超长记录，请在原应用核对。 ".trim());
      requiresReview = true;
    }
    if (hasTool) warnings.add("工具调用和结果仅作为历史文本，不会重新执行。 ".trim());
    return { header, messages, messageBytes, firstUser, title, lastTime, requiresReview, warnings: [...warnings] };
  } catch (error) {
    messages.dispose?.();
    throw error;
  }
}

async function archiveIndex(home, io) {
  if (!home) return null;
  const file = path.join(home, "storages", "workspace.json");
  if (!await io.exists(file)) return null;
  const value = JSON.parse(await io.readText(file));
  if (!isRecord(value) || !isRecord(value.unit) || value.unit.name !== "workspace" || value.unit.version !== 2 ||
      !isRecord(value.tables) || !isRecord(value.global) || typeof value.global.initialized !== "boolean" ||
      !Array.isArray(value.global.workspaceIds) || !value.global.workspaceIds.every((id) => typeof id === "string") ||
      (value.global.archivedSessionIds !== undefined && (!Array.isArray(value.global.archivedSessionIds) ||
        !value.global.archivedSessionIds.every((id) => typeof id === "string" && id.length <= 256)))) throw new Error("Invalid workspace index.");
  return new Set(value.global.archivedSessionIds || []);
}

function homeValue(context) {
  const value = typeof context.env?.DSH_HOME === "string" ? context.env.DSH_HOME : "";
  if (!value.trim()) return path.join(context.home, ".dsh");
  if (value === "~") return context.home;
  if (/^~[\\/]/.test(value)) return path.join(context.home, value.slice(2));
  return path.resolve(value);
}

async function roots(context, customPath, io) {
  if (!customPath) {
    const home = homeValue(context);
    return { root: path.join(home, "sessions"), home };
  }
  const type = await io.statPath(customPath);
  if (type === "file") return { file: customPath, home: null };
  if (type !== "directory") return { root: customPath, home: null };
  if (await io.statPath(path.join(customPath, "sessions")) === "directory") return { root: path.join(customPath, "sessions"), home: customPath };
  if (path.basename(path.resolve(customPath)).toLowerCase() === "sessions") return { root: customPath, home: path.dirname(customPath) };
  return { root: customPath, home: null };
}

async function collectSource(source, context, customPath, io) {
  if (source !== "deepseek_harness") return { sessions: [], status: "unsupported", warnings: ["不支持的历史来源。"] };
  const sessions = [];
  const warnings = new Set();
  let failed = false;
  let descriptor;
  try { descriptor = await roots(context, customPath, io); }
  catch { return { sessions, status: "error", warnings: ["DeepSeek Harness 历史路径无法安全读取。"] }; }
  let files;
  let archived;
  try {
    if (descriptor.file) {
      if (!generation(descriptor.file)) return { sessions, status: "unsupported", warnings: ["请选择受支持的 DeepSeek Harness JSONL 会话文件。"] };
      files = [descriptor.file];
      warnings.add("独立文件无法验证归档状态、是否存在更新版本或是否已迁入 SQLite 后端。 ".trim());
    } else {
      const kind = await io.statPath(descriptor.root);
      if (!kind) return { sessions, status: "not_found", warnings: [] };
      if (kind !== "directory") throw new Error("Invalid source directory.");
      if (await io.exists(path.join(descriptor.root, ".segments", "sessions.sqlite"))) {
        return { sessions, status: "unsupported", warnings: ["检测到 SQLite 会话后端，JSONL 可能只是旧快照；当前暂不支持该后端，请勿将旧快照作为完整历史导入。"] };
      }
      files = (await io.listFiles(descriptor.root, {
        depth: 2,
        extensions: [".jsonl", ".jsonl.zstd"],
        onSkipped: () => {
          failed = true;
          warnings.add("部分 DeepSeek Harness 历史文件或目录项无法安全扫描，已跳过；请检查大小、权限及链接。");
        },
      })).filter(generation);
      if (failed) {
        warnings.add("未扫描的项目可能是会话的新版本；为避免导入旧快照，该目录未导入，请缩小范围后重试。");
        return { sessions, status: "error", warnings: [...warnings] };
      }
      archived = await archiveIndex(descriptor.home, io);
      if (!archived) warnings.add("未找到会话归档索引，归档状态未验证。 ".trim());
    }
  } catch {
    return { sessions, status: "error", warnings: ["DeepSeek Harness 历史或归档索引无法安全读取，请关闭来源应用并检查文件。"] };
  }
  const groups = new Map();
  for (const file of files) {
    const dir = path.dirname(file);
    const items = groups.get(dir) || [];
    items.push(file);
    groups.set(dir, items);
  }
  if (groups.size > MAX_SESSIONS) throw new Error("HISTORY_SOURCE_BUDGET_EXCEEDED");
  let messageCount = 0;
  let outputBytes = 0;
  let emitted = 0;
  const limits = typeof io.limits === "function" ? io.limits() : {};
  const sessionLimit = Number.isSafeInteger(limits.sessions) ? Math.min(limits.sessions, MAX_SESSIONS) : MAX_SESSIONS;
  const messageLimit = Number.isSafeInteger(limits.messages) ? Math.min(limits.messages, MAX_MESSAGES) : MAX_MESSAGES;
  const outputLimit = Number.isSafeInteger(limits.outputBytes) ? Math.min(limits.outputBytes, MAX_OUTPUT_BYTES) : MAX_OUTPUT_BYTES;
  for (const [dir, candidates] of groups) {
    if (emitted >= sessionLimit || messageCount >= messageLimit || outputBytes >= outputLimit) {
      failed = true;
      warnings.add("DeepSeek Harness 历史达到本次扫描预算，仅显示已读取的部分。 ".trim());
      break;
    }
    const encodings = new Set(candidates.map((file) => generation(file).compressed));
    if (encodings.size > 1) { warnings.add("发现同一会话同时存在压缩和未压缩版本，无法确定最新状态，已跳过。 ".trim()); continue; }
    candidates.sort((a, b) => generation(b).version - generation(a).version);
    const file = candidates[0];
    const version = generation(file);
    if (![2, 3, 4].includes(version.version)) { warnings.add("部分会话版本不受支持，已跳过。 ".trim()); continue; }
    let parsed;
    try {
      parsed = await parseTranscript(io, file, version.version, Boolean(descriptor.file), version.compressed);
    } catch (error) {
      if (error?.message === "HISTORY_SOURCE_BUDGET_EXCEEDED" || error?.code === "HISTORY_STAGING_FAILED") throw error;
      failed = true;
      warnings.add("部分 DeepSeek Harness 会话无法安全读取或格式不受支持。 ".trim());
      continue;
    }
    if (!parsed) continue;
    if (!parsed.messages.length) { parsed.messages.dispose?.(); continue; }
    const cwd = typeof parsed.header.cwd === "string" && validPath(parsed.header.cwd) ? parsed.header.cwd : null;
    if (parsed.header.cwd && !cwd) parsed.warnings.push("来源工作目录无效或不受支持，已忽略。 ".trim());
    if (!archived) parsed.warnings.push("来源会话的归档状态未验证。 ".trim());
    const session = {
      source,
      sourceId: identifier(dir, parsed.header.id),
      origin: path.resolve(file),
      title: parsed.title || cleanTitle(parsed.firstUser) || `DeepSeek Harness ${parsed.header.id}`,
      workspacePath: cwd,
      createdAt: date(parsed.header.createdAt),
      updatedAt: parsed.lastTime,
      archived: archived?.has(parsed.header.id) || false,
      messages: parsed.messages,
      warnings: parsed.warnings,
      ...(parsed.requiresReview ? { requiresReview: true } : {}),
    };
    const size = parsed.messageBytes + Buffer.byteLength(JSON.stringify({ ...session, messages: [] }));
    if (messageCount + session.messages.length > messageLimit || outputBytes + size > outputLimit) {
      parsed.messages.dispose?.();
      failed = true;
      warnings.add("DeepSeek Harness 历史达到本次扫描预算，仅显示已读取的部分。 ".trim());
      break;
    }
    messageCount += session.messages.length;
    outputBytes += size;
    if (typeof io.stageSession === "function") io.stageSession(session);
    else sessions.push(session);
    emitted++;
  }
  return { sessions, count: emitted, status: emitted ? "found" : failed ? "error" : "unsupported", warnings: [...warnings] };
}

module.exports = { collectSource };
