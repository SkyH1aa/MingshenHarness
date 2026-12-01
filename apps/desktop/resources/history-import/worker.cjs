"use strict";

const path = require("node:path");
const { parentPort, workerData } = require("node:worker_threads");
const { createSafeIo } = require("./safe-io.cjs");
const { createStaging, BYTE_BUDGET, MAX_SESSIONS, MAX_MESSAGES } = require("./staging.cjs");

async function collect() {
  const sources = [];
  let remainingReadBytes = BYTE_BUDGET;
  let remainingEntries = 1_000_000;
  let readBytes = 0;
  let copiedBytes = 0;
  let localUsage = { bytesRead: 0, copiedBytes: 0 };
  let currentSource = null;
  let lastProgress = 0;
  let lastStage = "";
  const snapshotBudget = { remainingBytes: BYTE_BUDGET, remainingCopyBytes: BYTE_BUDGET };
  const progress = (stage, force = false, currentTotals) => {
    const now = Date.now();
    if (!force && now - lastProgress < 100 && stage === lastStage) return;
    lastProgress = now;
    lastStage = stage;
    const usage = currentTotals ?? staging.usage();
    parentPort.postMessage({ type: "progress", progress: {
      operationId: workerData.input.operationId,
      phase: "scan", stage, source: currentSource,
      bytesProcessed: readBytes + localUsage.bytesRead,
      copiedBytes: copiedBytes + localUsage.copiedBytes,
      byteBudget: BYTE_BUDGET, sessions: usage.sessions, messages: usage.messages,
      recordsProcessed: usage.recordsProcessed,
      completed: 0, total: null,
    } });
  };
  const staging = createStaging(path.join(workerData.snapshotRoot, "history-stage.sqlite"), (usage) => progress("parse", false, usage));
  try {
    for (const source of workerData.input.sources) {
      currentSource = source;
      localUsage = { bytesRead: 0, copiedBytes: 0 };
      const start = staging.usage();
      staging.beginSource();
      let settledSource = false;
      const io = createSafeIo({
        readLimit: remainingReadBytes,
        entryLimit: remainingEntries,
        sessions: MAX_SESSIONS - start.sessions,
        messages: MAX_MESSAGES - start.messages,
        outputBytes: BYTE_BUDGET - start.bytes,
        snapshotRoot: workerData.snapshotRoot,
        snapshotBudget,
        onProgress(value) { localUsage = value; progress(value.stage); },
      });
      Object.assign(io, {
        createMessages: staging.createMessages,
        createScratchStore: staging.createScratchStore,
        stageSession(session) {
          if (session.source !== source) throw new Error("Invalid history source.");
          return staging.stageSession(session);
        },
        removeStagedSession: staging.removeStagedSession,
        markStagedSessionsForReview: staging.markStagedSessionsForReview,
      });
      progress("discover", true);
      try {
        if (!["workbuddy", "zcode", "codex", "claude_code", "commandcode", "deepseek_harness", "opencode", "qoder"].includes(source)) throw new Error("Invalid source.");
        const adapter = source === "codex" || source === "claude_code" ? require("./codex-claude.cjs") : require(`./${source}.cjs`);
        const customPath = workerData.input.customPaths?.find(item => item.source === source)?.path;
        const result = await adapter.collectSource(source, workerData.context, customPath, io);
        io.verifySnapshots();
        if (!Array.isArray(result.sessions)) throw new Error("Invalid reader result.");
        for (const session of result.sessions) io.stageSession(session);
        if (result.status === "error") staging.rollbackSource();
        else staging.commitSource();
        settledSource = true;
        const count = staging.usage().sessions - start.sessions;
        const usage = io.usage();
        const limited = usage.byteLimitReached || usage.entryLimitReached || usage.lineLimitReached;
        const warnings = Array.isArray(result.warnings) ? [...result.warnings] : [];
        if (limited) warnings.push("该来源达到10 GiB读取或记录数量预算；仅显示已读取的部分，请核对来源状态后导入。");
        sources.push({ source, status: result.status === "error" ? "error" : count ? "found" : limited ? "error" : result.status, count, warnings: [...new Set(warnings)].slice(0, 32) });
      } catch (error) {
        if (!settledSource) { staging.rollbackSource(); settledSource = true; }
        const explanations = {
          HISTORY_PATH_UNREADABLE: "来源路径无法读取，请检查文件权限及文件是否仍然存在。",
          HISTORY_PATH_LINKED: "来源路径含符号链接或硬链接，未跟随链接；请选择原始本地目录或文件。",
          HISTORY_FILE_TOO_LARGE: "所选文件超出该读取方式的容量，请选择会话文件或使用原应用的导出功能。",
          HISTORY_READ_BUDGET: "来源达到本次10 GiB读取额度，后续历史未读取，请核对已读取范围。",
          HISTORY_LINE_BUDGET: "该来源达到历史记录数量预算；部分文件未读完，请在原应用核对后导入。",
          HISTORY_SNAPSHOT_BUDGET: "数据库及日志的临时快照达到10 GiB占用预算，请关闭来源应用或使用原应用导出。",
          HISTORY_SNAPSHOT_COPY_BUDGET: "数据库及日志达到本次10 GiB累计复制预算，请关闭来源应用或使用原应用导出。",
          HISTORY_SNAPSHOT_COUNT: "数据库快照数量达到本次上限，请选择更小的目录或使用原应用导出。",
          HISTORY_DATABASE_JOURNAL: "数据库存在非空回滚日志，暂不能创建一致快照；请关闭原应用后重试。",
          HISTORY_SOURCE_CHANGED: "原应用在读取期间修改了历史或数据库，请暂停相关任务或关闭原应用后重试。",
          HISTORY_FILE_MISSING: "所选历史文件已不存在，请重新选择来源。",
          ENOSPC: "临时快照所在磁盘空间不足，请释放空间后重试。",
        };
        sources.push({ source, status: "error", count: 0, warnings: [error?.message === "HISTORY_SOURCE_BUDGET_EXCEEDED"
          ? "历史达到本次10 GiB内容、100000会话或5000000消息预算，未保留该来源的未完成结果。"
          : explanations[error?.historyCode ?? error?.code] ?? "该来源的历史格式不受支持、文件损坏或无法读取。请单独重扫或手动选择原应用导出的会话文件。"] });
      } finally {
        if (!settledSource) staging.rollbackSource();
        const usage = io.usage();
        remainingReadBytes -= usage.bytesRead;
        remainingEntries -= usage.entriesRead;
        readBytes += usage.bytesRead;
        copiedBytes += usage.copiedBytes ?? localUsage.copiedBytes;
        localUsage = { bytesRead: 0, copiedBytes: 0 };
        progress("parse", true);
      }
    }
    currentSource = null;
    progress("complete", true);
    return { sessions: [], sources };
  } finally { staging.close(); }
}

collect().then(result => parentPort.postMessage({ type: "result", ok: true, result }), () => parentPort.postMessage({ type: "result", ok: false }));
