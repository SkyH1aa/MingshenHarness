import type { DatabaseSync } from "node:sqlite";
import { SqliteExecutionEvidenceStore } from "../workbench/sqlite-execution-evidence-store";
import type {
  RunSettlementEffectDomain,
  RunSettlementEffectObservation,
  RunSettlementEffectObserver,
} from "./run-settlement-service";

type Row = Record<string, unknown>;

export type ToolCleanupState = "clear" | "active" | "uncertain";

interface RuntimeAnchor {
  runId: string;
  sessionId: string;
  refs: string[];
  maxEventId: number;
  incompleteSettlement: boolean;
  firstEventRetained: boolean;
}

interface ToolCallEvidence {
  callId: string;
  name: string;
  argumentsText: string | null;
  refs: Set<string>;
  callEvents: number;
  results: ToolResultEvidence[];
}

interface ToolResultEvidence {
  ref: string;
  effect: string | null;
  status: string | null;
  outcome: Record<string, unknown> | null;
}

interface ActivityEvidence {
  activityId: string;
  refs: string[];
  runId: string;
  toolName: string;
  status: string;
  completedAt: string | null;
  filePath: string | null;
  receipts: ActivityReceiptEvidence[];
}

interface ActivityReceiptEvidence {
  id: unknown;
  kind: string | null;
  title: string | null;
  detail: string | null;
  status: string | null;
  startedAt: string | null;
  completedAt: unknown;
  durationMs: unknown;
  fileChange: unknown;
  childSessionId: unknown;
  hasCompletedAt: boolean;
  hasFileChange: boolean;
}

interface ToolEvidence {
  calls: Map<string, ToolCallEvidence>;
  activities: ActivityEvidence[];
  ignoredActivityRefs: string[];
  blocker: string | null;
}

interface RecoveryEvidence {
  calls: Map<string, string[]>;
}

interface RecoveryCallBinding {
  runId: string;
  callId: string;
}

interface DurableRunToolCall {
  name: string;
  callEvents: number;
  resultEvents: number;
  successfulResults: number;
  readOnlySuccessfulResults: number;
}

interface ParsedTermination {
  kind: "exit" | "signal" | "timeout" | "cancelled" | "unknown";
  exitCode?: number;
  signal?: string;
  timeoutMs?: number;
  reason?: string;
}

const PROCESS_TOOL_NAMES = new Set(["run_command", "exec_command", "write_stdin"]);
const TEAM_DISPATCH_TOOL_NAMES = new Set(["spawn_subagent", "coordinate_agents"]);
const FILE_MUTATION_TOOL_NAMES = new Set([
  "write_file",
  "replace_in_file",
  "apply_patch",
  "delete_file",
  "create_document",
  "web_download",
]);
const OFFICE_TOOL_NAMES = new Set(["office_document", "create_document"]);
const OFFICE_PATH_TOOL_NAMES = new Set([
  "write_file",
  "replace_in_file",
  "delete_file",
  "apply_patch",
  "run_command",
  "exec_command",
]);
const OFFICE_ARTIFACT_PATTERN = /\.(?:docx|xlsx|pptx|pdf)(?:\b|$)/i;
const TERMINAL_TOOL_EFFECTS = new Set(["none", "confirmed"]);
const TOOL_RESULT_STATUSES = new Set([
  "success",
  "partial",
  "failed",
  "denied",
  "cancelled",
  "unverified",
]);
const TERMINAL_OFFICE_STATUSES = new Set(["verified", "partial", "unverified", "blocked", "stale"]);
const TERMINAL_VERIFICATION_JOB_STATUSES = new Set([
  "passed",
  "failed",
  "blocked",
  "cancelled",
  "unknown",
]);
const TERMINAL_VERIFICATION_EXIT_STATUSES = new Set([
  "exited",
  "signalled",
  "timed_out",
  "cancelled",
  "unknown",
]);
const TERMINAL_VERIFICATION_RECEIPT_STATUSES = new Set(["passed", "failed", "blocked"]);
const VERIFICATION_COVERAGES = new Set(["covered", "not-covered", "unsupported"]);
const TERMINAL_TEAM_STATES = new Set(["settled", "failed", "cancelled"]);
const TERMINAL_CLAIM_STATUSES = new Set(["completed", "released"]);
const COMPLETION_DECISION_DETAIL_PATTERN =
  /^Receipt ([^;\r\n]+); status=(delivered|partial|failed|blocked|unknown); reason=([^;\r\n]+); acceptance=(\d+)\/(\d+); team_members=(\d+); unresolved_risks=(\d+)$/;
const COMPLETION_DELIVERY_TITLES = new Map([
  ["delivered", "交付判定：已验收"],
  ["partial", "交付判定：部分完成"],
  ["failed", "交付判定：失败"],
  ["blocked", "交付判定：阻塞／证据不足"],
  ["unknown", "交付判定：未知"],
]);
const COMPLETION_DECISION_FAILURE_ID_SUFFIX = "completion-decision-error";
const COMPLETION_DECISION_FAILURE_TITLE = "交付判定未能保存";
const COMPLETION_DECISION_FAILURE_DETAIL =
  "判定服务发生错误。运行结果不会被标记为已交付，请检查本地运行日志。";
const NATIVE_DIARY_RECEIPT =
  /^\[来自记忆#(?:m-[a-f0-9-]+|manual-memory)\] \.harness-memory\/memory\.md$/u;
const TENCENT_DIARY_SAVED = [
  /^TencentDB 记忆分析：写入 [1-9]\d* 条，现有 \d+ 条。 \.harness-tencent-memory\/records\.jsonl$/u,
  /^TencentDB Agent Memory: [1-9]\d* written, \d+ stored\. \.harness-tencent-memory\/records\.jsonl$/u,
];
const TENCENT_DIARY_UNCHANGED = [
  /^TencentDB 记忆分析：写入 0 条，现有 \d+ 条。没有值得保存的新记忆，或内容已存在。 \.harness-tencent-memory\/records\.jsonl$/u,
  /^TencentDB Agent Memory: 0 written, \d+ stored\. No eligible new memories or content already stored\. \.harness-tencent-memory\/records\.jsonl$/u,
];
const CONTEXT_COMPACTION_RUNNING_DETAIL_PATTERNS = [
  /^正在分段压缩较长历史，已处理至序号 (\d+)；每段会调用模型并产生用量，可以随时停止，原始记录和已完成的检查点会保留。$/,
  /^Summarizing long history in stages, completed through sequence (\d+)\. Each stage uses model tokens; you can stop at any time\. Original history and completed checkpoints are retained\.$/,
] as const;
const CONTEXT_COMPACTION_COMPLETED_DETAIL_PATTERNS = [
  /^已保存到历史序号 (\d+)，正在处理后续记录；累计压缩请求 (\d+)\/128。$/,
  /^Saved through sequence (\d+); continuing with later history\. Compaction requests: (\d+)\/128\.$/,
] as const;
const CONTEXT_COMPACTION_RUNNING_TITLES = new Set(["正在自动压缩上下文", "正在手动压缩上下文"]);
const CONTEXT_COMPACTION_STAGED_COMPLETED_TITLES = new Set([
  "历史压缩阶段完成",
  "History compaction stage completed",
]);
const CONTEXT_COMPACTION_FAILED_TITLE = "上下文压缩未完成";
const RECENT_COMPACTION_ACTIVITY_ID = "recent";
const RECENT_COMPACTION_RUNNING_TITLES = new Set([
  "正在整理导入会话的最近历史",
  "Summarizing recent imported history",
]);
const RECENT_COMPACTION_COMPLETED_TITLES = new Set([
  "最近历史摘要完成",
  "Recent history summary completed",
]);
const RECENT_COMPACTION_FAILED_TITLES = new Set([
  "最近历史摘要未完成",
  "Recent history summary failed",
]);
const RECENT_COMPACTION_INITIAL_DETAILS = new Map([
  [
    "正在整理导入会话的最近历史",
    new Set([
      "正在对导入会话的最近历史生成一次有界摘要；部分更早记录可能不会进入模型上下文，原文仍保留在本地。",
      "正在对导入会话的最近历史生成一次有界摘要；部分更早记录可能不会进入模型上下文，原文仍保留在本地。超长导入文本仅摘录首尾，中间省略部分未参与摘要。",
    ]),
  ],
  [
    "Summarizing recent imported history",
    new Set([
      "Preparing one bounded summary of recent imported history. Earlier records may be omitted from the model context but remain local.",
      "Preparing one bounded summary of recent imported history. Earlier records may be omitted from the model context but remain local. Oversized imported text uses labeled beginning/end excerpts; omitted middle text is not summarized.",
    ]),
  ],
]);
const RECENT_COMPACTION_RETRY_DETAIL_PATTERNS = new Map([
  ["正在整理导入会话的最近历史", /^正在重试最近历史摘要（\d+\/\d+）。\r?\n[\s\S]*$/u],
  [
    "Summarizing recent imported history",
    /^Retrying the recent history summary \(\d+\/\d+\)\.\r?\n[\s\S]*$/u,
  ],
]);
const RECENT_COMPACTION_COMPLETED_DETAILS = new Set([
  "部分更早历史未纳入摘要，原始记录仍保留在本地；请勿推断未提供的内容。",
  "原始记录仍保留在本地。",
  "完整工具历史已序列化并分段摘要，原始记录和最新用户请求保持不变。",
  "Complete tool history was serialized and summarized in bounded fragments. Original records and the latest request remain unchanged.",
  "超长导入文本已按标注的首尾摘录生成摘要，中间省略部分未参与摘要，完整原文仍保留在本地。",
  "超长导入文本未装入本次摘要请求，未参与摘要或模型上下文，完整原文仍保留在本地。",
  "Oversized imported text was summarized from labeled beginning/end excerpts; omitted middle text was not summarized. Complete originals remain local.",
  "Oversized imported text did not fit this summary request and was omitted from the model context. Its complete original remains local.",
]);
const CONTEXT_COMPACTION_NORMAL_INITIAL_DETAILS = new Set([
  "正在手动压缩上下文，可能需要几分钟。原始聊天记录将保留。",
  "正在自动压缩上下文，可能需要几分钟。完成后将自动继续当前对话。",
]);
const CONTEXT_COMPACTION_FOLLOWUP_RUNNING_DETAIL_PATTERNS = [
  /^主压缩模型失败，正在使用备用压缩模型。\r?\n[\s\S]*$/u,
  /^摘要已达到模型输出上限，正在要求更简短摘要并缩小历史片段后重试（[1-4]\/4）。$/u,
  /^The summary reached the output limit\. Requesting a shorter summary and a smaller history fragment \(([1-4])\/4\)\.$/u,
  /^正在重试压缩模型（\d+\/\d+）\r?\n[\s\S]*$/u,
  /^Retrying compaction model \(\d+\/\d+\)\r?\n[\s\S]*$/u,
  /^压缩模型不支持前缀复用参数，正在改用兼容的分段摘要方式。$/u,
  /^The compaction model rejected prefix reuse parameters\. Continuing with compatible segmented summarization\.$/u,
] as const;
const RECOVERY_INSPECTION_TOOL_NAMES = new Set([
  "read_file",
  "read_document",
  "view_image",
  "list_files",
  "search_files",
  "glob_files",
  "code_index",
  "read_tool_output",
  "recall_context",
  "wait_subagents",
  "subagents_status",
]);

function objectValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function stringArrayValue(value: unknown, allowEmpty = false): string[] | null {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) return null;
  if (
    value.some(
      (item) =>
        typeof item !== "string" || !item.trim() || item !== item.trim() || item.length > 2_000,
    )
  )
    return null;
  const unique = [...new Set(value as string[])];
  return unique.length === value.length ? unique : null;
}

function recoveryCallBindings(value: unknown): RecoveryCallBinding[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const bindings: RecoveryCallBinding[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const record = objectValue(item);
    if (!record || Object.keys(record).some((key) => key !== "runId" && key !== "callId"))
      return null;
    const rawRunId = record.runId;
    const rawCallId = record.callId;
    if (
      typeof rawRunId !== "string" ||
      rawRunId !== rawRunId.trim() ||
      !rawRunId ||
      rawRunId.length > 2_000 ||
      typeof rawCallId !== "string" ||
      rawCallId !== rawCallId.trim() ||
      !rawCallId ||
      rawCallId.length > 2_000
    )
      return null;
    const key = `${rawRunId}\u0000${rawCallId}`;
    if (seen.has(key)) return null;
    seen.add(key);
    bindings.push({ runId: rawRunId, callId: rawCallId });
  }
  return bindings;
}

function isNonToolRecoveryEffectId(callId: string): boolean {
  return (
    callId === "command-cleanup-unconfirmed" ||
    callId === "unrecognized-checkpoint-tools" ||
    callId.startsWith("custom-tool-discovery:") ||
    callId.startsWith("hook:") ||
    callId.startsWith("plan-claim:") ||
    callId.startsWith("workspace-external-operation:")
  );
}

function activityReceipt(activity: Record<string, unknown>): ActivityReceiptEvidence {
  return {
    id: activity.id,
    kind: textValue(activity.kind),
    title: typeof activity.title === "string" ? activity.title : null,
    detail: typeof activity.detail === "string" ? activity.detail : null,
    status: textValue(activity.status),
    startedAt: typeof activity.startedAt === "string" ? activity.startedAt : null,
    completedAt: activity.completedAt,
    durationMs: activity.durationMs,
    fileChange: activity.fileChange,
    childSessionId: activity.childSessionId,
    hasCompletedAt: Object.hasOwn(activity, "completedAt"),
    hasFileChange: Object.hasOwn(activity, "fileChange"),
  };
}

function arrayValue(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null;
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function timestampValue(value: unknown): string | null {
  const normalized = textValue(value);
  if (!normalized || !Number.isFinite(Date.parse(normalized))) return null;
  return normalized;
}

function sequenceValue(value: string | undefined, allowZero = false): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= (allowZero ? 0 : 1) && String(parsed) === value
    ? parsed
    : null;
}

function compactionRunningProgress(detail: string | null): number | null {
  if (!detail) return null;
  for (const pattern of CONTEXT_COMPACTION_RUNNING_DETAIL_PATTERNS) {
    const match = pattern.exec(detail);
    const sequence = sequenceValue(match?.[1], true);
    if (sequence !== null) return sequence;
  }
  return null;
}

function compactionCompletedProgress(
  detail: string | null,
): { throughSeq: number; requestCount: number } | null {
  if (!detail) return null;
  for (const pattern of CONTEXT_COMPACTION_COMPLETED_DETAIL_PATTERNS) {
    const matches = detail
      .split(/\r?\n/)
      .map((line) => pattern.exec(line))
      .filter((match): match is RegExpExecArray => match !== null);
    if (matches.length !== 1) continue;
    const throughSeq = sequenceValue(matches[0]?.[1]);
    const requestCount = sequenceValue(matches[0]?.[2]);
    if (throughSeq !== null && requestCount !== null && requestCount <= 128)
      return { throughSeq, requestCount };
  }
  return null;
}

function validCompactionReceiptEnvelope(
  receipt: ActivityReceiptEvidence,
  activityId: string,
): boolean {
  return (
    receipt.id === activityId &&
    receipt.kind === "tool" &&
    receipt.childSessionId == null &&
    receipt.hasFileChange &&
    receipt.fileChange === null &&
    !!receipt.startedAt &&
    receipt.startedAt === receipt.startedAt.trim() &&
    Number.isFinite(Date.parse(receipt.startedAt))
  );
}

function validCompactionRunningReceipt(
  receipt: ActivityReceiptEvidence,
  activityId: string,
): boolean {
  return (
    validCompactionReceiptEnvelope(receipt, activityId) &&
    receipt.status === "running" &&
    !!receipt.title &&
    receipt.hasCompletedAt &&
    receipt.completedAt === null &&
    receipt.durationMs === null
  );
}

function validCompactionTerminalReceipt(
  receipt: ActivityReceiptEvidence,
  activityId: string,
  start: number,
): boolean {
  return (
    validCompactionReceiptEnvelope(receipt, activityId) &&
    (receipt.status === "completed" || receipt.status === "failed") &&
    !!receipt.title &&
    receipt.hasCompletedAt &&
    typeof receipt.completedAt === "string" &&
    receipt.completedAt === receipt.completedAt.trim() &&
    Number.isFinite(Date.parse(receipt.completedAt)) &&
    Date.parse(receipt.completedAt) >= start &&
    Number.isSafeInteger(receipt.durationMs) &&
    Number(receipt.durationMs) >= 0 &&
    Number(receipt.durationMs) === Date.parse(receipt.completedAt) - start &&
    receipt.detail !== null
  );
}

function isSyntheticModelRetryActivity(
  activity: Record<string, unknown>,
  runId: string,
  activityId: string,
): boolean {
  if (
    activity.toolName !== "model_retry" ||
    activity.kind !== "tool" ||
    activity.fileChange !== null ||
    activity.id !== activityId ||
    !activityId.startsWith(`${runId}:retry:`)
  )
    return false;

  const retryIndex = activityId.slice(`${runId}:retry:`.length);
  if (
    !/^\d+$/.test(retryIndex) ||
    !Number.isSafeInteger(Number(retryIndex)) ||
    String(Number(retryIndex)) !== retryIndex
  )
    return false;

  const title = typeof activity.title === "string" ? activity.title : null;
  const status = activity.status;
  if (activity.durationMs !== null) return false;

  if (status === "running")
    return (
      activity.completedAt === null &&
      (/^Reconnecting \(\d+\/\d+\)$/.test(title ?? "") ||
        /^正在自动尝试重连（\d+\/\d+）$/.test(title ?? ""))
    );

  if (
    typeof activity.completedAt !== "string" ||
    activity.completedAt !== activity.completedAt.trim() ||
    !Number.isFinite(Date.parse(activity.completedAt))
  )
    return false;

  if (status === "completed") return title === "Connection recovered" || title === "连接已恢复";
  if (status === "failed")
    return (
      title === "Retry cancelled" ||
      title === "重试已取消" ||
      title === "Automatic retry stopped" ||
      title === "自动重试已停止"
    );
  return false;
}

function isSyntheticProjectMemoryActivity(
  activity: Record<string, unknown>,
  anchor: RuntimeAnchor,
): boolean {
  const { detail, title, startedAt, completedAt } = activity;
  if (
    activity.toolName !== "project_memory" ||
    activity.runId !== anchor.runId ||
    activity.sessionId !== anchor.sessionId ||
    activity.kind !== "tool" ||
    activity.childSessionId != null ||
    activity.fileChange !== null ||
    typeof detail !== "string" ||
    !detail.trim() ||
    typeof startedAt !== "string" ||
    timestampValue(startedAt) !== startedAt ||
    typeof completedAt !== "string" ||
    timestampValue(completedAt) !== completedAt ||
    Date.parse(completedAt) < Date.parse(startedAt)
  )
    return false;
  if (activity.id === `${anchor.runId}:memory`)
    return (
      activity.status === "failed" &&
      title === "项目记忆暂不可用" &&
      startedAt === completedAt &&
      activity.durationMs === 0
    );
  if (activity.id !== `${anchor.runId}:diary` || activity.durationMs !== null) return false;
  if (activity.status === "failed")
    return title === "项目记忆未保存" || title === "项目记忆摘要未保存";
  if (activity.status !== "completed") return false;
  if (title === "已保存项目记忆")
    return (
      NATIVE_DIARY_RECEIPT.test(detail) ||
      TENCENT_DIARY_SAVED.some((pattern) => pattern.test(detail))
    );
  return (
    title === "项目记忆无新增" && TENCENT_DIARY_UNCHANGED.some((pattern) => pattern.test(detail))
  );
}

function isSyntheticDiscardedFileActivity(
  activity: ActivityEvidence,
  runId: string,
  calls: ReadonlyMap<string, ToolCallEvidence>,
): boolean {
  const prefix = `${runId}:`;
  if (!activity.activityId.startsWith(prefix)) return false;
  const callId = activity.activityId.slice(prefix.length);
  if (
    !callId ||
    callId !== callId.trim() ||
    activity.receipts.some((receipt) => receipt.id !== activity.activityId) ||
    calls.has(callId) ||
    !FILE_MUTATION_TOOL_NAMES.has(activity.toolName)
  )
    return false;

  const receipts = activity.receipts;
  const final = receipts.at(-1);
  if (final?.status !== "failed" || final.kind !== "tool") return false;
  const deleteTool = activity.toolName === "delete_file";
  const validFinalTitle =
    final.title === "Incomplete tool request discarded" || final.title === "已丢弃未完成的工具请求";
  const validFinalDetail =
    final.detail === "Not executed; the model request did not complete." ||
    final.detail === "模型请求未完成，该工具尚未执行。";
  if (
    !validFinalTitle ||
    !validFinalDetail ||
    !final.hasCompletedAt ||
    typeof final.completedAt !== "string" ||
    !Number.isFinite(Date.parse(final.completedAt)) ||
    !final.hasFileChange ||
    final.fileChange !== null ||
    final.durationMs !== null ||
    !final.startedAt ||
    final.startedAt !== final.startedAt.trim() ||
    !Number.isFinite(Date.parse(final.startedAt))
  )
    return false;

  const preparationReceipts = receipts.slice(0, -1);
  if (preparationReceipts.length === 0) return false;
  const expectedKind = deleteTool ? "delete" : "edit";
  const expectedPrefix = deleteTool ? "准备删除 " : "准备编辑 ";
  const startedAt = final.startedAt;
  if (final.childSessionId != null) return false;

  return preparationReceipts.every((receipt) => {
    if (
      receipt.kind !== expectedKind ||
      receipt.status !== "running" ||
      !receipt.title?.startsWith(expectedPrefix) ||
      !receipt.title.slice(expectedPrefix.length).trim() ||
      !receipt.detail ||
      !receipt.hasCompletedAt ||
      receipt.completedAt !== null ||
      !receipt.hasFileChange ||
      receipt.durationMs !== null ||
      receipt.startedAt !== startedAt
    )
      return false;

    if (receipt.fileChange === null) return true;
    const fileChange = objectValue(receipt.fileChange);
    return (
      fileChange !== null &&
      Boolean(textValue(fileChange.path)) &&
      fileChange.changeType === (deleteTool ? "deleted" : "modified") &&
      Number.isSafeInteger(fileChange.additions) &&
      Number(fileChange.additions) >= 0 &&
      Number.isSafeInteger(fileChange.deletions) &&
      Number(fileChange.deletions) >= 0
    );
  });
}

function parseTermination(value: unknown): ParsedTermination | null {
  const termination = objectValue(value);
  const kind = textValue(termination?.kind);
  if (!termination || !kind) return null;
  switch (kind) {
    case "exit": {
      const exitCode = termination.exitCode;
      return Number.isSafeInteger(exitCode) && Number(exitCode) >= 0
        ? { kind, exitCode: Number(exitCode) }
        : null;
    }
    case "signal": {
      const signal = textValue(termination.signal);
      return signal ? { kind, signal } : null;
    }
    case "timeout": {
      const timeoutMs = termination.timeoutMs;
      return Number.isSafeInteger(timeoutMs) && Number(timeoutMs) > 0
        ? { kind, timeoutMs: Number(timeoutMs) }
        : null;
    }
    case "cancelled":
    case "unknown": {
      const reason = textValue(termination.reason);
      return reason ? { kind, reason } : null;
    }
    default:
      return null;
  }
}

function processTerminationEvidence(outcome: Record<string, unknown> | null): {
  terminations: ParsedTermination[];
  issue: string | null;
} {
  if (!outcome) return { terminations: [], issue: "the normalized outcome is missing" };
  const evidence = arrayValue(outcome.evidence);
  if (!evidence) return { terminations: [], issue: "the normalized evidence list is missing" };
  const terminations: ParsedTermination[] = [];
  for (const value of evidence) {
    const entry = objectValue(value);
    if (!entry || !textValue(entry.kind))
      return { terminations: [], issue: "the normalized evidence contains an invalid entry" };
    if (entry.kind !== "process-termination") continue;
    const termination = parseTermination(entry.commandTermination);
    if (!termination)
      return { terminations: [], issue: "the process termination evidence is malformed" };
    terminations.push(termination);
  }
  if (outcome.commandTermination !== undefined) {
    const termination = parseTermination(outcome.commandTermination);
    if (!termination)
      return { terminations: [], issue: "the top-level process termination is malformed" };
    terminations.push(termination);
  }
  const unique = new Map(terminations.map((entry) => [JSON.stringify(entry), entry]));
  if (unique.size > 1)
    return { terminations: [], issue: "the process has conflicting termination evidence" };
  return { terminations: [...unique.values()], issue: null };
}

function processSessionEvidence(outcome: Record<string, unknown> | null): {
  session: { id: string; running: boolean } | null;
  issue: string | null;
} {
  if (!outcome) return { session: null, issue: "the normalized outcome is missing" };
  const evidence = arrayValue(outcome.evidence);
  if (!evidence) return { session: null, issue: "the normalized evidence list is missing" };
  let session: { id: string; running: boolean } | null = null;
  for (const value of evidence) {
    const entry = objectValue(value);
    if (entry?.kind !== "process-session") continue;
    if (session) return { session: null, issue: "multiple process-session receipts were found" };
    const receipt = objectValue(entry.processSession);
    const id = textValue(receipt?.id);
    if (!id || typeof receipt?.running !== "boolean")
      return { session: null, issue: "the process-session receipt is malformed" };
    session = { id, running: receipt.running };
  }
  return { session, issue: null };
}

function callArgumentValues(call: ToolCallEvidence): unknown {
  const normalized = call.argumentsText?.trim();
  if (!normalized) return null;
  return parseJson(normalized);
}

function containsOfficeArtifactPath(value: unknown): boolean {
  if (typeof value === "string") {
    if (OFFICE_ARTIFACT_PATTERN.test(value)) return true;
    const parsed = parseJson(value);
    return parsed === null ? false : containsOfficeArtifactPath(parsed);
  }
  if (Array.isArray(value)) return value.some(containsOfficeArtifactPath);
  const object = objectValue(value);
  return object ? Object.values(object).some(containsOfficeArtifactPath) : false;
}

function callMayEnterOffice(call: ToolCallEvidence): boolean {
  if (OFFICE_TOOL_NAMES.has(call.name)) return true;
  return (
    OFFICE_PATH_TOOL_NAMES.has(call.name) && containsOfficeArtifactPath(callArgumentValues(call))
  );
}

function toolResultIssue(result: ToolResultEvidence, recovered = false): string | null {
  if (!result.outcome) return "the normalized outcome is missing";
  if (!result.status || !TOOL_RESULT_STATUSES.has(result.status))
    return `the outcome status is ${result.status ?? "missing"}`;
  if (result.effect === "uncertain" && recovered) return null;
  if (!result.effect || !TERMINAL_TOOL_EFFECTS.has(result.effect))
    return `the effect is ${result.effect ?? "missing"}`;
  return null;
}

function blocked(blocker: string, refs: readonly string[] = []): RunSettlementEffectObservation {
  return { state: "blocked", blocker, refs };
}

/**
 * Reads the durable effect receipts written by the production chat, Office,
 * verification, team and plan-claim paths. A run row plus its event boundary is
 * the positive proof used for a genuinely untouched domain.
 */
export class ProductionRunSettlementEffectObserver implements RunSettlementEffectObserver {
  constructor(
    private readonly database: DatabaseSync,
    private readonly dependencies: {
      runCleanupState: (runId: string) => ToolCleanupState;
    },
  ) {}

  observe(runId: string, domain: RunSettlementEffectDomain): RunSettlementEffectObservation {
    try {
      const anchor = this.runtimeAnchor(runId);
      if (!anchor) return blocked(`Runtime run ${runId} has no durable settlement anchor.`);
      if (anchor.incompleteSettlement && !anchor.firstEventRetained)
        return blocked(
          `Runtime run ${runId} has an incomplete settlement but its first event is no longer retained.`,
          anchor.refs,
        );
      const oversized = this.oversizedEventOmission(anchor.runId);
      if (oversized) return blocked(oversized, anchor.refs);
      switch (domain) {
        case "tools":
          return this.observeTools(anchor);
        case "processes":
          return this.observeProcesses(anchor);
        case "office":
          return this.observeOffice(anchor);
        case "verification":
          return this.observeVerification(anchor);
        case "team":
          return this.observeTeam(anchor);
        case "claims":
          return this.observeClaims(anchor);
      }
    } catch (error) {
      return blocked(
        `Durable ${domain} settlement evidence could not be inspected: ${
          error instanceof Error ? error.message : String(error)
        }`,
        [`runtime-run:${runId}`],
      );
    }
  }

  private runtimeAnchor(runId: string): RuntimeAnchor | null {
    const run = this.database
      .prepare(
        `select id, session_id, updated_at
         from runtime_runs where id = ?`,
      )
      .get(runId) as Row | undefined;
    if (!run) return null;
    const accepted = this.database
      .prepare("select id from accepted_turns where run_id = ? limit 1")
      .get(runId) as Row | undefined;
    const hasSettlements = Boolean(
      this.database
        .prepare(
          "select 1 as found from sqlite_master where type = 'table' and name = 'run_settlements'",
        )
        .get(),
    );
    const settlement = hasSettlements
      ? (this.database
          .prepare(
            `select phase, reconciliation_state
             from run_settlements where run_id = ?`,
          )
          .get(runId) as Row | undefined)
      : undefined;
    const firstEvent = this.database
      .prepare(
        `select event_id, seq, type
         from runtime_events where run_id = ? order by event_id limit 1`,
      )
      .get(runId) as Row | undefined;
    const lastEvent = this.database
      .prepare("select coalesce(max(event_id), 0) as event_id from runtime_events where run_id = ?")
      .get(runId) as Row;
    const refs = [`runtime-run:${runId}:${String(run.updated_at)}`];
    if (accepted) refs.push(`accepted-turn:${String(accepted.id)}`);
    if (firstEvent)
      refs.push(`runtime-event-start:${String(firstEvent.event_id)}:${String(firstEvent.type)}`);
    const maxEventId = Number(lastEvent.event_id ?? 0);
    refs.push(`runtime-event-boundary:${runId}:${maxEventId}`);
    return {
      runId,
      sessionId: String(run.session_id),
      refs,
      maxEventId,
      incompleteSettlement: Boolean(
        settlement &&
          (textValue(settlement.phase) !== "queue_settled" ||
            textValue(settlement.reconciliation_state) !== "settled"),
      ),
      firstEventRetained: Boolean(firstEvent && Number(firstEvent.seq) === 1),
    };
  }

  private oversizedEventOmission(runId: string): string | null {
    const row = this.database
      .prepare(
        `select event_id
         from runtime_events
         where run_id = ?
           and type = 'runtime.status'
           and instr(payload_json, 'OVERSIZED_EVENT_OMITTED:') > 0
         order by event_id
         limit 1`,
      )
      .get(runId) as Row | undefined;
    return row
      ? `OVERSIZED_EVENT_OMITTED: runtime event ${String(row.event_id)} omits content that may contain a tool call; settlement cannot infer that no process or file effect was present.`
      : null;
  }

  private recoveryEvidence(
    anchor: RuntimeAnchor,
    durableCallIds: ReadonlySet<string>,
  ): RecoveryEvidence {
    const calls = new Map<string, string[]>();
    const runToolCallIndexes = new Map<string, Map<string, DurableRunToolCall> | null>();
    const toolCallIndexForRun = (sessionId: string, runId: string) => {
      const key = `${sessionId}\u0000${runId}`;
      const cached = runToolCallIndexes.get(key);
      if (cached !== undefined || runToolCallIndexes.has(key)) return cached ?? null;
      const index = this.durableToolCallIndex(sessionId, runId);
      runToolCallIndexes.set(key, index);
      return index;
    };
    const rows = this.database
      .prepare(
        `select id, session_id, run_id, payload_json
         from trajectories
         where type = 'recovery_decision'
           and (
             session_id = ?
             or case
               when json_valid(payload_json)
                 and json_type(payload_json, '$.affectedRunIds') = 'array'
               then exists (
                 select 1
                 from json_each(payload_json, '$.affectedRunIds') affected_run
                 where affected_run.type = 'text' and affected_run.value = ?
               )
               else 0
             end
           )
         order by created_at, session_id, run_id, sequence, id`,
      )
      .all(anchor.sessionId, anchor.runId) as Row[];
    for (const row of rows) {
      const trajectorySessionId = textValue(row.session_id);
      const trajectoryRunId = textValue(row.run_id);
      if (!trajectorySessionId || !trajectoryRunId) continue;
      const payload = objectValue(parseJson(row.payload_json));
      if (!payload) continue;
      const recoveryCallId =
        typeof payload.callId === "string" && payload.callId === payload.callId.trim()
          ? payload.callId
          : null;
      const resolverRunId = Object.hasOwn(payload, "resolverRunId")
        ? typeof payload.resolverRunId === "string" &&
          payload.resolverRunId === payload.resolverRunId.trim()
          ? payload.resolverRunId
          : null
        : trajectoryRunId;
      const resolverSessionId = Object.hasOwn(payload, "resolverSessionId")
        ? typeof payload.resolverSessionId === "string" &&
          payload.resolverSessionId === payload.resolverSessionId.trim()
          ? payload.resolverSessionId
          : null
        : trajectoryRunId === resolverRunId
          ? trajectorySessionId
          : null;
      const rowBoundToResolverOrTarget =
        (trajectoryRunId === resolverRunId && trajectorySessionId === resolverSessionId) ||
        (trajectoryRunId === anchor.runId && trajectorySessionId === anchor.sessionId);
      const evidenceCallIds = stringArrayValue(payload.evidenceCallIds);
      if (
        !recoveryCallId ||
        !resolverRunId ||
        !resolverSessionId ||
        !rowBoundToResolverOrTarget ||
        !textValue(payload.questionId) ||
        !timestampValue(payload.answeredAt) ||
        !["desktop", "api", "unattributed"].includes(String(payload.source)) ||
        payload.choice !== "continue" ||
        payload.result !== "released" ||
        !evidenceCallIds
      )
        continue;
      const resolverToolCalls = toolCallIndexForRun(resolverSessionId, resolverRunId);
      if (!resolverToolCalls) continue;
      const resolverCall = resolverToolCalls.get(recoveryCallId);
      if (
        resolverCall?.name !== "resolve_interrupted" ||
        resolverCall.callEvents !== 1 ||
        resolverCall.resultEvents !== 1 ||
        resolverCall.successfulResults !== 1
      )
        continue;
      const verifiedEvidence = evidenceCallIds.every((callId) => {
        const evidenceCall = resolverToolCalls.get(callId);
        return (
          evidenceCall !== undefined &&
          RECOVERY_INSPECTION_TOOL_NAMES.has(evidenceCall.name) &&
          evidenceCall.callEvents === 1 &&
          evidenceCall.resultEvents === 1 &&
          evidenceCall.readOnlySuccessfulResults === 1
        );
      });
      if (!verifiedEvidence) continue;

      let affectedCallIds: string[];
      if (Object.hasOwn(payload, "affectedCalls")) {
        const bindings = recoveryCallBindings(payload.affectedCalls);
        const affectedRunIds = stringArrayValue(payload.affectedRunIds);
        if (
          !bindings ||
          !affectedRunIds ||
          affectedRunIds.length > 128 ||
          !affectedRunIds.includes(anchor.runId) ||
          (trajectoryRunId === resolverRunId && !affectedRunIds.includes(resolverRunId)) ||
          bindings.some((binding) => !affectedRunIds.includes(binding.runId))
        )
          continue;
        const duplicateCallOwners = new Set<string>();
        const bindingOwners = new Map<string, Set<string>>();
        let invalidBinding = false;
        for (const binding of bindings) {
          const owners = bindingOwners.get(binding.callId) ?? new Set<string>();
          owners.add(binding.runId);
          bindingOwners.set(binding.callId, owners);
          const run = this.database
            .prepare("select session_id from runtime_runs where id = ?")
            .get(binding.runId) as Row | undefined;
          const runSessionId = textValue(run?.session_id);
          if (!runSessionId) {
            invalidBinding = true;
            break;
          }
          if (!isNonToolRecoveryEffectId(binding.callId)) {
            const runToolCalls = toolCallIndexForRun(runSessionId, binding.runId);
            const toolCall = runToolCalls?.get(binding.callId);
            if (toolCall?.callEvents !== 1 || toolCall.resultEvents !== 1) {
              invalidBinding = true;
              break;
            }
          }
        }
        if (invalidBinding) continue;
        for (const [callId, owners] of bindingOwners)
          if (owners.size > 1) duplicateCallOwners.add(callId);
        const targetBindings = bindings.filter((binding) => binding.runId === anchor.runId);
        const targetCallIds = targetBindings
          .filter((binding) => durableCallIds.has(binding.callId))
          .map((binding) => binding.callId);
        const unknownTargetCallIds = targetBindings
          .filter(
            (binding) =>
              !durableCallIds.has(binding.callId) && !isNonToolRecoveryEffectId(binding.callId),
          )
          .map((binding) => binding.callId);
        if (
          targetCallIds.length === 0 ||
          unknownTargetCallIds.length > 0 ||
          targetCallIds.some((callId) => duplicateCallOwners.has(callId))
        )
          continue;
        if (
          resolverSessionId !== anchor.sessionId &&
          !this.hasMirroredRecoveryReceipt(
            anchor,
            resolverSessionId,
            resolverRunId,
            payload,
            bindings,
          )
        )
          continue;
        affectedCallIds = [...new Set(targetCallIds)];
      } else {
        const legacyCallIds = stringArrayValue(payload.affectedCallIds);
        const affectedRunIds = stringArrayValue(payload.affectedRunIds);
        if (
          !legacyCallIds ||
          !affectedRunIds ||
          affectedRunIds.length > 128 ||
          !affectedRunIds.includes(resolverRunId) ||
          !affectedRunIds.includes(anchor.runId) ||
          trajectoryRunId !== resolverRunId ||
          resolverSessionId !== trajectorySessionId
        )
          continue;
        const affectedRunSessions = new Map<string, string>();
        let invalidLegacyBinding = false;
        for (const affectedRunId of affectedRunIds) {
          const run = this.database
            .prepare("select session_id from runtime_runs where id = ?")
            .get(affectedRunId) as Row | undefined;
          const affectedSessionId = textValue(run?.session_id);
          if (
            !affectedSessionId ||
            !this.recoverySessionsRelated(resolverSessionId, affectedSessionId)
          ) {
            invalidLegacyBinding = true;
            break;
          }
          affectedRunSessions.set(affectedRunId, affectedSessionId);
        }
        if (
          invalidLegacyBinding ||
          affectedRunSessions.get(anchor.runId) !== anchor.sessionId ||
          affectedRunSessions.get(resolverRunId) !== resolverSessionId
        )
          continue;
        const targetCallIds = new Set<string>();
        for (const callId of legacyCallIds) {
          if (isNonToolRecoveryEffectId(callId)) continue;
          const owners: string[] = [];
          for (const affectedRunId of affectedRunIds) {
            const affectedSessionId = affectedRunSessions.get(affectedRunId);
            if (!affectedSessionId) {
              invalidLegacyBinding = true;
              break;
            }
            const runToolCalls = toolCallIndexForRun(affectedSessionId, affectedRunId);
            if (!runToolCalls) {
              invalidLegacyBinding = true;
              break;
            }
            const toolCall = runToolCalls.get(callId);
            if (!toolCall) continue;
            if (toolCall.callEvents !== 1 || toolCall.resultEvents !== 1) {
              invalidLegacyBinding = true;
              break;
            }
            owners.push(affectedRunId);
          }
          if (invalidLegacyBinding || owners.length > 1) {
            invalidLegacyBinding = true;
            break;
          }
          if (owners.length === 0) {
            invalidLegacyBinding = true;
            break;
          }
          if (owners[0] === anchor.runId) targetCallIds.add(callId);
        }
        if (invalidLegacyBinding || targetCallIds.size === 0) continue;
        affectedCallIds = [...targetCallIds];
      }
      const eventId = textValue(row.id);
      if (!eventId) continue;
      for (const callId of affectedCallIds) {
        const refs = calls.get(callId) ?? [];
        refs.push(`trajectory-recovery:${eventId}:${callId}`);
        calls.set(callId, refs);
      }
    }
    return { calls };
  }

  private hasMirroredRecoveryReceipt(
    anchor: RuntimeAnchor,
    resolverSessionId: string,
    resolverRunId: string,
    currentPayload: Record<string, unknown>,
    bindings: RecoveryCallBinding[],
  ): boolean {
    const resolverRows = this.database
      .prepare(
        `select session_id, run_id, payload_json
         from trajectories
         where type = 'recovery_decision' and session_id = ? and run_id = ?`,
      )
      .all(resolverSessionId, resolverRunId) as Row[];
    const targetRows = this.database
      .prepare(
        `select session_id, run_id, payload_json
         from trajectories
         where type = 'recovery_decision' and session_id = ? and run_id = ?`,
      )
      .all(anchor.sessionId, anchor.runId) as Row[];
    const targetCallIds = bindings
      .filter((binding) => binding.runId === anchor.runId)
      .map((binding) => binding.callId)
      .sort();
    if (!targetCallIds.length) return false;

    const matches = (left: Record<string, unknown>, right: Record<string, unknown>) => {
      const sharedFields = [
        "callId",
        "resolverRunId",
        "resolverSessionId",
        "questionId",
        "source",
        "answeredAt",
        "inspectionSummary",
        "evidenceCallIds",
        "choice",
        "result",
      ];
      return (
        sharedFields.every((key) => JSON.stringify(left[key]) === JSON.stringify(right[key])) &&
        left.resolverRunId === resolverRunId &&
        left.resolverSessionId === resolverSessionId
      );
    };
    const exactTargetBindings = (value: unknown) => {
      const values = recoveryCallBindings(value);
      if (!values || values.some((binding) => binding.runId !== anchor.runId)) return false;
      return (
        JSON.stringify(values.map((binding) => binding.callId).sort()) ===
        JSON.stringify(targetCallIds)
      );
    };

    const resolverPayloads = resolverRows
      .filter(
        (row) =>
          textValue(row.session_id) === resolverSessionId &&
          textValue(row.run_id) === resolverRunId,
      )
      .map((row) => objectValue(parseJson(row.payload_json)))
      .filter((payload): payload is Record<string, unknown> => payload !== null);
    const targetPayloads = targetRows
      .filter(
        (row) =>
          textValue(row.session_id) === anchor.sessionId && textValue(row.run_id) === anchor.runId,
      )
      .map((row) => objectValue(parseJson(row.payload_json)))
      .filter((payload): payload is Record<string, unknown> => payload !== null);

    return resolverPayloads.some((resolverPayload) => {
      const resolverAffectedRuns = stringArrayValue(resolverPayload.affectedRunIds);
      const resolverBindings = recoveryCallBindings(resolverPayload.affectedCalls);
      if (
        !resolverAffectedRuns?.includes(anchor.runId) ||
        !resolverAffectedRuns.includes(resolverRunId) ||
        !resolverBindings ||
        JSON.stringify(
          resolverBindings
            .filter((binding) => binding.runId === anchor.runId)
            .map((binding) => binding.callId)
            .sort(),
        ) !== JSON.stringify(targetCallIds)
      )
        return false;
      return targetPayloads.some((targetPayload) => {
        const targetAffectedRuns = stringArrayValue(targetPayload.affectedRunIds);
        return (
          !!targetAffectedRuns?.includes(anchor.runId) &&
          exactTargetBindings(targetPayload.affectedCalls) &&
          matches(resolverPayload, targetPayload) &&
          (currentPayload === resolverPayload ||
            currentPayload === targetPayload ||
            matches(currentPayload, resolverPayload))
        );
      });
    });
  }

  private recoverySessionsRelated(resolverSessionId: string, affectedSessionId: string): boolean {
    if (resolverSessionId === affectedSessionId) return true;
    const session = this.database.prepare(
      "select id, parent_session_id, workspace_path from sessions where id = ?",
    );
    const resolver = session.get(resolverSessionId) as Row | undefined;
    const affected = session.get(affectedSessionId) as Row | undefined;
    if (!resolver || !affected) return false;
    const resolverParent = textValue(resolver.parent_session_id);
    const affectedParent = textValue(affected.parent_session_id);
    if (resolverParent === affectedSessionId || affectedParent === resolverSessionId) return true;
    return false;
  }

  private durableToolCallIndex(
    sessionId: string,
    runId: string,
  ): Map<string, DurableRunToolCall> | null {
    const runtimeRun = this.database
      .prepare("select session_id from runtime_runs where id = ?")
      .get(runId) as Row | undefined;
    if (!runtimeRun) return null;
    if (textValue(runtimeRun.session_id) !== sessionId) return null;
    const rows = this.database
      .prepare(
        `select payload_json
         from runtime_events
         where session_id = ? and run_id = ? and type = 'assistant_message'
         order by event_id`,
      )
      .all(sessionId, runId) as Row[];
    const calls = new Map<string, DurableRunToolCall>();
    for (const row of rows) {
      const payload = objectValue(parseJson(row.payload_json));
      const message = objectValue(payload?.message);
      const role = textValue(message?.role);
      const parts = arrayValue(message?.parts);
      if (
        !payload ||
        textValue(payload.runId) !== runId ||
        textValue(payload.sessionId) !== sessionId ||
        !message ||
        (role !== "assistant" && role !== "tool") ||
        !parts ||
        parts.length === 0
      )
        return null;
      for (const value of parts) {
        const part = objectValue(value);
        if (!part) return null;
        if (part.type === "tool_call") {
          if (role !== "assistant") return null;
          const callId = textValue(part.callId);
          const name = textValue(part.name);
          const argumentsText = textValue(part.arguments);
          const status = textValue(part.status);
          if (
            !callId ||
            !name ||
            !argumentsText ||
            !status ||
            !["pending", "running", "completed", "failed", "denied"].includes(status)
          )
            return null;
          const existing = calls.get(callId);
          if (existing && existing.name !== name) return null;
          calls.set(callId, {
            name,
            callEvents: (existing?.callEvents ?? 0) + 1,
            resultEvents: existing?.resultEvents ?? 0,
            successfulResults: existing?.successfulResults ?? 0,
            readOnlySuccessfulResults: existing?.readOnlySuccessfulResults ?? 0,
          });
        } else if (part.type === "tool_result") {
          if (role !== "tool") return null;
          const callId = textValue(part.callId);
          if (!callId || typeof part.isError !== "boolean") return null;
          const existing = calls.get(callId);
          const outcome = objectValue(part.outcome);
          const isSuccessful =
            part.isError === false &&
            textValue(outcome?.status) === "success" &&
            ["none", "confirmed"].includes(String(textValue(outcome?.effect)));
          const isReadOnlySuccessful = isSuccessful && textValue(outcome?.effect) === "none";
          if (existing) {
            calls.set(callId, {
              ...existing,
              resultEvents: existing.resultEvents + 1,
              successfulResults: existing.successfulResults + Number(isSuccessful),
              readOnlySuccessfulResults:
                existing.readOnlySuccessfulResults + Number(isReadOnlySuccessful),
            });
          } else {
            calls.set(callId, {
              name: "",
              callEvents: 0,
              resultEvents: 1,
              successfulResults: Number(isSuccessful),
              readOnlySuccessfulResults: Number(isReadOnlySuccessful),
            });
          }
        } else if (role === "tool") {
          return null;
        }
      }
    }
    return calls;
  }

  private isDurableCompletionDecisionReceipt(
    activity: Record<string, unknown>,
    anchor: RuntimeAnchor,
    activityId: string,
  ): boolean {
    const expectedActivityId = `${anchor.runId}:completion-decision`;
    if (
      activityId !== expectedActivityId ||
      activity.id !== expectedActivityId ||
      activity.toolName !== "completion_decision" ||
      activity.kind !== "tool" ||
      activity.status !== "completed" ||
      activity.fileChange !== null ||
      activity.durationMs !== 0
    )
      return false;

    const receipt = activityReceipt(activity);
    if (
      receipt.id !== expectedActivityId ||
      receipt.kind !== "tool" ||
      receipt.status !== "completed" ||
      receipt.childSessionId != null ||
      !receipt.hasCompletedAt ||
      !receipt.hasFileChange ||
      receipt.fileChange !== null ||
      receipt.durationMs !== 0 ||
      !receipt.startedAt ||
      receipt.startedAt !== receipt.startedAt.trim() ||
      !Number.isFinite(Date.parse(receipt.startedAt)) ||
      typeof receipt.completedAt !== "string" ||
      receipt.completedAt !== receipt.completedAt.trim() ||
      receipt.completedAt !== receipt.startedAt ||
      typeof activity.completedAt !== "string" ||
      activity.completedAt !== receipt.completedAt ||
      !receipt.detail
    )
      return false;

    const match = COMPLETION_DECISION_DETAIL_PATTERN.exec(receipt.detail);
    const decisionId = match?.[1]?.trim();
    const deliveryStatus = match?.[2];
    const reasonCode = match?.[3];
    if (!decisionId || !deliveryStatus || !reasonCode) return false;
    const row = this.database
      .prepare(
        `select id, runtime_run_id, session_id, delivery_status, reason_code,
                evidence_snapshot_json, unresolved_risks_json, created_at
         from completion_decisions
         where id = ? and runtime_run_id = ? and session_id = ? and created_at = ?`,
      )
      .get(decisionId, anchor.runId, anchor.sessionId, receipt.startedAt) as Row | undefined;
    if (
      !row ||
      textValue(row.id) !== decisionId ||
      textValue(row.runtime_run_id) !== anchor.runId ||
      textValue(row.session_id) !== anchor.sessionId ||
      textValue(row.delivery_status) !== deliveryStatus ||
      textValue(row.reason_code) !== reasonCode ||
      textValue(row.created_at) !== receipt.startedAt
    )
      return false;

    const evidence = objectValue(parseJson(row.evidence_snapshot_json));
    const criteria = arrayValue(evidence?.criteria);
    const teams = arrayValue(evidence?.teams);
    const unresolvedRisks = arrayValue(parseJson(row.unresolved_risks_json));
    if (
      evidence?.schemaVersion !== 1 ||
      !criteria ||
      !teams ||
      !unresolvedRisks ||
      teams.some((team) => !objectValue(team)) ||
      unresolvedRisks.some((risk) => !objectValue(risk))
    )
      return false;
    let mandatoryCount = 0;
    let passedMandatoryCount = 0;
    for (const criterionValue of criteria) {
      const criterion = objectValue(criterionValue);
      if (
        !criterion ||
        typeof criterion.mandatory !== "boolean" ||
        typeof criterion.covered !== "boolean"
      )
        return false;
      if (criterion.mandatory) {
        mandatoryCount++;
        passedMandatoryCount += Number(criterion.covered);
      }
    }
    const expectedDetail = [
      `Receipt ${decisionId}`,
      `status=${deliveryStatus}`,
      `reason=${reasonCode}`,
      `acceptance=${passedMandatoryCount}/${mandatoryCount}`,
      `team_members=${teams.length}`,
      `unresolved_risks=${unresolvedRisks.length}`,
    ].join("; ");
    return (
      COMPLETION_DELIVERY_TITLES.get(deliveryStatus) === receipt.title &&
      receipt.detail === expectedDetail
    );
  }

  private isSyntheticCompletionDecisionFailureReceipt(
    activity: Record<string, unknown>,
    anchor: RuntimeAnchor,
    activityId: string,
  ): boolean {
    const expectedActivityId = `${anchor.runId}:${COMPLETION_DECISION_FAILURE_ID_SUFFIX}`;
    if (
      activityId !== expectedActivityId ||
      activity.id !== expectedActivityId ||
      activity.toolName !== "completion_decision" ||
      activity.kind !== "tool" ||
      activity.status !== "failed" ||
      activity.fileChange !== null ||
      activity.durationMs !== 0
    )
      return false;

    const receipt = activityReceipt(activity);
    if (
      receipt.id !== expectedActivityId ||
      receipt.kind !== "tool" ||
      receipt.status !== "failed" ||
      receipt.title !== COMPLETION_DECISION_FAILURE_TITLE ||
      receipt.detail !== COMPLETION_DECISION_FAILURE_DETAIL ||
      receipt.childSessionId != null ||
      !receipt.hasCompletedAt ||
      !receipt.hasFileChange ||
      receipt.fileChange !== null ||
      receipt.durationMs !== 0 ||
      !receipt.startedAt ||
      receipt.startedAt !== receipt.startedAt.trim() ||
      !Number.isFinite(Date.parse(receipt.startedAt)) ||
      typeof receipt.completedAt !== "string" ||
      receipt.completedAt !== receipt.completedAt.trim() ||
      receipt.completedAt !== receipt.startedAt ||
      typeof activity.completedAt !== "string" ||
      activity.completedAt !== receipt.completedAt
    )
      return false;

    return !this.database
      .prepare("select 1 as found from completion_decisions where runtime_run_id = ?")
      .get(anchor.runId);
  }

  private validContextCompactionActivityIds(
    anchor: RuntimeAnchor,
    activities: readonly ActivityEvidence[],
    realToolCallActivityIds: ReadonlySet<string>,
  ): Set<string> {
    const valid = new Set<string>();
    const candidates = activities.filter(
      (activity) =>
        activity.toolName === "context_compaction" &&
        !realToolCallActivityIds.has(activity.activityId),
    );
    if (candidates.length === 0) return valid;

    const checkpointRow = this.database
      .prepare("select value_json, updated_at from app_settings where key = ?")
      .get(`context.checkpoint.${anchor.sessionId}`) as Row | undefined;
    const checkpointValue = objectValue(parseJson(checkpointRow?.value_json));
    const checkpointCreatedAtValue = checkpointValue?.createdAt;
    const checkpointCreatedAt =
      typeof checkpointCreatedAtValue === "string" &&
      checkpointCreatedAtValue === checkpointCreatedAtValue.trim()
        ? timestampValue(checkpointCreatedAtValue)
        : null;
    const settingUpdatedAtValue = checkpointRow?.updated_at;
    const settingUpdatedAt =
      typeof settingUpdatedAtValue === "string" &&
      settingUpdatedAtValue === settingUpdatedAtValue.trim()
        ? timestampValue(settingUpdatedAtValue)
        : null;
    const checkpointThroughId = textValue(checkpointValue?.throughId);
    const checkpointThroughSeq =
      Number.isSafeInteger(checkpointValue?.throughSeq) && Number(checkpointValue?.throughSeq) > 0
        ? Number(checkpointValue?.throughSeq)
        : null;
    const checkpointMessage =
      checkpointThroughId && checkpointThroughSeq
        ? (this.database
            .prepare("select seq from messages where session_id = ? and id = ?")
            .get(anchor.sessionId, checkpointThroughId) as Row | undefined)
        : undefined;
    const checkpoint =
      checkpointValue &&
      textValue(checkpointValue.id) &&
      typeof checkpointValue.summary === "string" &&
      checkpointCreatedAt &&
      settingUpdatedAt &&
      checkpointThroughId &&
      checkpointThroughSeq &&
      checkpointMessage &&
      Number(checkpointMessage.seq) === checkpointThroughSeq &&
      Date.parse(settingUpdatedAt) >= Date.parse(checkpointCreatedAt)
        ? {
            throughId: checkpointThroughId,
            throughSeq: checkpointThroughSeq,
            createdAt: Date.parse(checkpointCreatedAt),
            settingUpdatedAt: Date.parse(settingUpdatedAt),
          }
        : null;
    const checkpointWasCreatedDuring = (startedAt: number, completedAt: number) =>
      !!checkpoint &&
      checkpoint.createdAt >= startedAt &&
      checkpoint.createdAt <= completedAt &&
      checkpoint.settingUpdatedAt <= completedAt;
    const checkpointProvesCompaction = (
      throughId: string,
      throughSeq: number,
      startedAt: number,
      completedAt: number,
    ) => {
      if (!checkpoint) return false;
      if (
        checkpoint.throughId === throughId &&
        checkpoint.throughSeq === throughSeq &&
        checkpointWasCreatedDuring(startedAt, completedAt)
      )
        return true;
      return (
        checkpoint.createdAt > completedAt &&
        (checkpoint.throughSeq > throughSeq || checkpoint.throughSeq === throughSeq)
      );
    };

    for (const activity of candidates) {
      const prefix = `${anchor.runId}:compaction:`;
      const throughId = activity.activityId.startsWith(prefix)
        ? activity.activityId.slice(prefix.length)
        : "";
      if (
        !throughId ||
        throughId !== throughId.trim() ||
        throughId.length > 2_000 ||
        activity.receipts.length < 2
      )
        continue;

      const terminal = activity.receipts.at(-1);
      const running = activity.receipts.slice(0, -1);
      const startedAtValue = running[0]?.startedAt;
      const startedAt = startedAtValue ? Date.parse(startedAtValue) : Number.NaN;
      if (
        !terminal ||
        !Number.isFinite(startedAt) ||
        running.some(
          (receipt) =>
            !validCompactionRunningReceipt(receipt, activity.activityId) ||
            receipt.startedAt !== startedAtValue,
        ) ||
        terminal.startedAt !== startedAtValue ||
        !validCompactionTerminalReceipt(terminal, activity.activityId, startedAt) ||
        typeof terminal.completedAt !== "string" ||
        activity.status !== terminal.status ||
        activity.completedAt !== terminal.completedAt
      )
        continue;

      const completedAt = Date.parse(terminal.completedAt);
      const runningTitles = new Set(running.map((receipt) => receipt.title));
      if (runningTitles.size !== 1) continue;
      const runningTitle = running[0]?.title ?? "";

      if (throughId === RECENT_COMPACTION_ACTIVITY_ID) {
        if (!RECENT_COMPACTION_RUNNING_TITLES.has(runningTitle)) continue;
        const initialDetails = RECENT_COMPACTION_INITIAL_DETAILS.get(runningTitle);
        const retryPattern = RECENT_COMPACTION_RETRY_DETAIL_PATTERNS.get(runningTitle);
        if (
          !initialDetails ||
          !retryPattern ||
          !initialDetails.has(running[0]?.detail ?? "") ||
          running.slice(1).some((receipt) => !retryPattern.test(receipt.detail ?? ""))
        )
          continue;

        if (terminal.status === "completed") {
          if (
            !RECENT_COMPACTION_COMPLETED_TITLES.has(terminal.title ?? "") ||
            !RECENT_COMPACTION_COMPLETED_DETAILS.has(terminal.detail ?? "")
          )
            continue;
          if (
            !checkpoint ||
            (!checkpointWasCreatedDuring(startedAt, completedAt) &&
              checkpoint.createdAt <= completedAt)
          )
            continue;
        } else {
          if (!RECENT_COMPACTION_FAILED_TITLES.has(terminal.title ?? "")) continue;
          if (checkpoint && checkpointWasCreatedDuring(startedAt, completedAt)) continue;
        }
        valid.add(activity.activityId);
        continue;
      }

      if (!CONTEXT_COMPACTION_RUNNING_TITLES.has(runningTitle)) continue;
      const initialProgress = compactionRunningProgress(running[0]?.detail ?? null);
      const initialDetail = running[0]?.detail ?? "";
      if (initialProgress === null && !CONTEXT_COMPACTION_NORMAL_INITIAL_DETAILS.has(initialDetail))
        continue;
      if (
        initialDetail === "正在手动压缩上下文，可能需要几分钟。原始聊天记录将保留。" &&
        runningTitle !== "正在手动压缩上下文"
      )
        continue;
      if (
        initialDetail === "正在自动压缩上下文，可能需要几分钟。完成后将自动继续当前对话。" &&
        runningTitle !== "正在自动压缩上下文"
      )
        continue;
      if (
        running
          .slice(1)
          .some(
            (receipt) =>
              !CONTEXT_COMPACTION_FOLLOWUP_RUNNING_DETAIL_PATTERNS.some((pattern) =>
                pattern.test(receipt.detail ?? ""),
              ),
          )
      )
        continue;

      const message = this.database
        .prepare("select seq from messages where session_id = ? and id = ?")
        .get(anchor.sessionId, throughId) as Row | undefined;
      if (!message || !Number.isSafeInteger(message.seq) || Number(message.seq) <= 0) continue;
      const messageSeq = Number(message.seq);

      if (terminal.status === "completed") {
        const staged = CONTEXT_COMPACTION_STAGED_COMPLETED_TITLES.has(terminal.title ?? "");
        const normal = terminal.title === "上下文压缩完成";
        if (!staged && !normal) continue;
        const completion = compactionCompletedProgress(terminal.detail);
        if (staged && !completion) continue;
        if (!staged && completion) continue;
        if (staged && (!completion || completion.throughSeq !== messageSeq)) continue;
        if (!staged) {
          const providerLine = terminal.detail?.split(/\r?\n/, 1)[0] ?? "";
          if (!/^.+ \/ .+$/u.test(providerLine)) continue;
        }
        if (initialProgress !== null && initialProgress > messageSeq) continue;
        if (!checkpointProvesCompaction(throughId, messageSeq, startedAt, completedAt)) continue;
      } else {
        if (terminal.title !== CONTEXT_COMPACTION_FAILED_TITLE) continue;
        if (initialProgress !== null && initialProgress > messageSeq) continue;
        if (
          checkpoint &&
          checkpoint.throughId === throughId &&
          checkpoint.throughSeq === messageSeq &&
          checkpointWasCreatedDuring(startedAt, completedAt)
        )
          continue;
      }
      valid.add(activity.activityId);
    }
    return valid;
  }

  private toolEvidence(anchor: RuntimeAnchor): ToolEvidence {
    const calls = new Map<string, ToolCallEvidence>();
    const activities = new Map<string, ActivityEvidence>();
    const durableCompletionDecisionReceiptCounts = new Map<string, number>();
    const completionDecisionFailureReceiptCounts = new Map<string, number>();
    let projectMemoryActivityId: string | null = null;
    let blocker: string | null = null;
    const rows = this.database
      .prepare(
        `select event_id, type, payload_json
         from runtime_events
         where run_id = ? and type in ('assistant_message', 'activity')
         order by event_id`,
      )
      .all(anchor.runId) as Row[];
    for (const row of rows) {
      const payload = objectValue(parseJson(row.payload_json));
      if (!payload) {
        blocker ??= `Runtime event ${String(row.event_id)} contains unreadable tool evidence.`;
        continue;
      }
      if (row.type === "activity") {
        const activity = objectValue(payload.activity);
        const activityId = textValue(activity?.id);
        const activitySessionId = textValue(activity?.sessionId);
        const toolName = textValue(activity?.toolName);
        const runId = textValue(activity?.runId);
        const status = textValue(activity?.status);
        const completedAt = activity?.completedAt == null ? null : textValue(activity.completedAt);
        const fileChange = objectValue(activity?.fileChange);
        const filePath = textValue(fileChange?.path);
        const envelopeRunId = textValue(payload.runId);
        const envelopeSessionId = textValue(payload.sessionId);
        if (
          !activity ||
          !activityId ||
          !toolName ||
          activitySessionId !== anchor.sessionId ||
          runId !== anchor.runId ||
          (envelopeRunId !== null && envelopeRunId !== anchor.runId) ||
          (envelopeSessionId !== null && envelopeSessionId !== anchor.sessionId) ||
          !status ||
          !["running", "completed", "failed"].includes(status) ||
          (activity.completedAt != null && !completedAt) ||
          (activity.fileChange != null && (!fileChange || !filePath))
        ) {
          blocker ??= `Runtime event ${String(row.event_id)} contains an invalid activity receipt.`;
          continue;
        }
        if (isSyntheticModelRetryActivity(activity, anchor.runId, activityId)) continue;
        // Preparation failure disables the diary for this run. Either path
        // produces exactly one terminal host receipt, never a model tool call.
        if (toolName === "project_memory") {
          if (projectMemoryActivityId || !isSyntheticProjectMemoryActivity(activity, anchor))
            blocker ??= `Invalid or duplicate project memory receipt ${activityId}.`;
          else projectMemoryActivityId = activityId;
        }
        if (this.isDurableCompletionDecisionReceipt(activity, anchor, activityId))
          durableCompletionDecisionReceiptCounts.set(
            activityId,
            (durableCompletionDecisionReceiptCounts.get(activityId) ?? 0) + 1,
          );
        if (this.isSyntheticCompletionDecisionFailureReceipt(activity, anchor, activityId))
          completionDecisionFailureReceiptCounts.set(
            activityId,
            (completionDecisionFailureReceiptCounts.get(activityId) ?? 0) + 1,
          );
        const receipt = activityReceipt(activity);
        const ref = `runtime-event:${String(row.event_id)}:activity:${toolName}`;
        const existing = activities.get(activityId);
        if (existing) {
          if (existing.runId !== runId || existing.toolName !== toolName) {
            blocker ??= `Activity ${activityId} changed its run or tool identity.`;
            continue;
          }
          if (
            existing.status !== "running" &&
            (status === "running" || status !== existing.status)
          ) {
            blocker ??= `Activity ${activityId} changed terminal state from ${existing.status} to ${status}.`;
            continue;
          }
          existing.refs.push(ref);
          existing.status = status;
          existing.completedAt = completedAt;
          existing.filePath = filePath ?? existing.filePath;
          existing.receipts.push(receipt);
          continue;
        }
        activities.set(activityId, {
          activityId,
          refs: [ref],
          runId,
          toolName,
          status,
          completedAt,
          filePath,
          receipts: [receipt],
        });
        continue;
      }

      const message = objectValue(payload.message);
      const parts = arrayValue(message?.parts);
      const messageRole = textValue(message?.role);
      const validToolResultMessage =
        messageRole === "tool" &&
        parts !== null &&
        parts.length > 0 &&
        parts.every((part) => objectValue(part)?.type === "tool_result");
      if (
        !message ||
        !parts ||
        textValue(payload.runId) !== anchor.runId ||
        textValue(payload.sessionId) !== anchor.sessionId ||
        textValue(message.sessionId) !== anchor.sessionId ||
        (messageRole !== "assistant" && !validToolResultMessage)
      ) {
        blocker ??= `Runtime event ${String(row.event_id)} contains an invalid assistant message.`;
        continue;
      }
      for (const value of parts) {
        const part = objectValue(value);
        if (!part) {
          blocker ??= `Runtime event ${String(row.event_id)} contains an invalid message part.`;
          continue;
        }
        if (part.type === "tool_call") {
          if (messageRole !== "assistant") {
            blocker ??= `Runtime event ${String(row.event_id)} contains a tool call outside an assistant message.`;
            continue;
          }
          const callId = textValue(part.callId);
          const name = textValue(part.name);
          const argumentsText = textValue(part.arguments);
          const status = textValue(part.status);
          if (
            !callId ||
            !name ||
            !argumentsText ||
            !status ||
            !["pending", "running", "completed", "failed", "denied"].includes(status)
          ) {
            blocker ??= `Runtime event ${String(row.event_id)} contains an invalid tool call.`;
            continue;
          }
          const call = calls.get(callId) ?? {
            callId,
            name,
            argumentsText,
            refs: new Set<string>(),
            callEvents: 0,
            results: [],
          };
          if (call.name !== name) {
            blocker ??= `Tool call ${callId} changed names in durable evidence.`;
            continue;
          }
          if (call.argumentsText !== null && call.argumentsText !== argumentsText) {
            blocker ??= `Tool call ${callId} changed arguments in durable evidence.`;
            continue;
          }
          call.argumentsText = argumentsText;
          call.callEvents += 1;
          call.refs.add(`runtime-event:${String(row.event_id)}:tool-call:${callId}`);
          calls.set(callId, call);
        } else if (part.type === "tool_result") {
          if (messageRole !== "tool") {
            blocker ??= `Runtime event ${String(row.event_id)} contains a tool result outside a tool message.`;
            continue;
          }
          const callId = textValue(part.callId);
          if (!callId) {
            blocker ??= `Runtime event ${String(row.event_id)} contains an invalid tool result.`;
            continue;
          }
          const call = calls.get(callId) ?? {
            callId,
            name: "",
            argumentsText: null,
            refs: new Set<string>(),
            callEvents: 0,
            results: [],
          };
          const outcome = objectValue(part.outcome);
          const effect = textValue(outcome?.effect);
          const status = textValue(outcome?.status);
          if (typeof part.isError !== "boolean") {
            blocker ??= `Tool result ${callId} has no durable error state.`;
          }
          call.results.push({
            ref: `runtime-event:${String(row.event_id)}:tool-result:${callId}`,
            effect,
            status,
            outcome,
          });
          calls.set(callId, call);
        }
      }
    }
    const realToolCallActivityIds = new Set(
      [...calls.values()].map((call) => `${anchor.runId}:${call.callId}`),
    );
    const validContextCompactionActivityIds = this.validContextCompactionActivityIds(
      anchor,
      [...activities.values()],
      realToolCallActivityIds,
    );
    if (projectMemoryActivityId && realToolCallActivityIds.has(projectMemoryActivityId))
      blocker ??= `Project memory receipt ${projectMemoryActivityId} conflicts with a real tool call.`;
    for (const activity of activities.values()) {
      if (
        activity.toolName === "context_compaction" &&
        !realToolCallActivityIds.has(activity.activityId) &&
        !validContextCompactionActivityIds.has(activity.activityId)
      ) {
        blocker ??= `Context compaction activity ${activity.activityId} is not backed by a complete host compaction progress sequence and matching durable checkpoint.`;
      }
      if (
        completionDecisionFailureReceiptCounts.has(activity.activityId) &&
        realToolCallActivityIds.has(activity.activityId)
      ) {
        blocker ??= `Synthetic completion decision failure ${activity.activityId} conflicts with a real tool call.`;
      }
    }
    return {
      calls,
      activities: [...activities.values()].filter(
        (activity) =>
          !isSyntheticDiscardedFileActivity(activity, anchor.runId, calls) &&
          projectMemoryActivityId !== activity.activityId &&
          !validContextCompactionActivityIds.has(activity.activityId) &&
          !(
            durableCompletionDecisionReceiptCounts.get(activity.activityId) === 1 &&
            activity.receipts.length === 1 &&
            !realToolCallActivityIds.has(activity.activityId)
          ) &&
          !(
            completionDecisionFailureReceiptCounts.get(activity.activityId) === 1 &&
            activity.receipts.length === 1 &&
            !realToolCallActivityIds.has(activity.activityId)
          ),
      ),
      ignoredActivityRefs: projectMemoryActivityId
        ? (activities.get(projectMemoryActivityId)?.refs ?? [])
        : [],
      blocker,
    };
  }

  private observeTools(anchor: RuntimeAnchor): RunSettlementEffectObservation {
    const evidence = this.toolEvidence(anchor);
    if (evidence.blocker) return blocked(evidence.blocker, anchor.refs);
    const hasOutbox = this.database
      .prepare(
        "select 1 as found from sqlite_master where type = 'table' and name = 'chat_tool_dispatch_v1'",
      )
      .get() as Row | undefined;
    const outbox = hasOutbox
      ? (this.database
          .prepare(
            "select call_id, phase from chat_tool_dispatch_v1 where run_id = ? order by call_id",
          )
          .all(anchor.runId) as Row[])
      : [];
    if (outbox.length > 0)
      return blocked(
        `Tool dispatch receipts remain unsettled: ${outbox
          .map((row) => `${String(row.call_id)}=${String(row.phase)}`)
          .join(", ")}`,
        anchor.refs,
      );

    const refs = new Set(anchor.refs);
    if (evidence.calls.size === 0) {
      if (evidence.activities.length > 0)
        return blocked(
          `Tool activity exists without durable call and result evidence: ${evidence.activities
            .map((activity) => activity.toolName)
            .join(", ")}`,
          evidence.activities.flatMap((activity) => activity.refs),
        );
      return {
        state: "unused",
        refs: [...refs, ...evidence.ignoredActivityRefs, `domain-scan:tools:${anchor.maxEventId}`],
      };
    }

    for (const ref of evidence.ignoredActivityRefs) refs.add(ref);
    let recovery: RecoveryEvidence | undefined;
    for (const call of evidence.calls.values()) {
      if (!call.name)
        return blocked(`Tool result ${call.callId} has no durable tool call.`, anchor.refs);
      for (const ref of call.refs) refs.add(ref);
      if (call.callEvents !== 1)
        return blocked(
          `Tool call ${call.callId} has ${call.callEvents} durable call events; exactly one is required.`,
          [...call.refs],
        );
      if (call.results.length !== 1)
        return blocked(
          `Tool call ${call.callId} has ${call.results.length} durable results; exactly one is required.`,
          [...call.refs],
        );
      const result = call.results[0];
      if (!result)
        return blocked(`Tool call ${call.callId} has no durable result.`, [...call.refs]);
      refs.add(result.ref);
      // Only uncertain results can use a recovery decision. Looking up even
      // an empty recovery set scans trajectories across all conversations.
      if (result.effect === "uncertain")
        recovery ??= this.recoveryEvidence(anchor, new Set(evidence.calls.keys()));
      const recoveryRefs = recovery?.calls.get(call.callId) ?? [];
      for (const ref of recoveryRefs) refs.add(ref);
      const issue = toolResultIssue(result, recoveryRefs.length > 0);
      if (issue)
        return blocked(`Tool call ${call.callId} has invalid settlement evidence: ${issue}.`, [
          result.ref,
        ]);
    }
    for (const activity of evidence.activities) {
      if (activity.status === "running" || !activity.completedAt)
        return blocked(
          `Tool activity ${activity.toolName} has no terminal completion evidence.`,
          activity.refs,
        );
      for (const ref of activity.refs) refs.add(ref);
    }
    return { state: "settled", refs: [...refs] };
  }

  private observeProcesses(anchor: RuntimeAnchor): RunSettlementEffectObservation {
    const evidence = this.toolEvidence(anchor);
    if (evidence.blocker) return blocked(evidence.blocker, anchor.refs);
    let cleanup: ToolCleanupState;
    try {
      cleanup = this.dependencies.runCleanupState(anchor.runId);
    } catch (error) {
      return blocked(
        `Process cleanup state is unavailable: ${error instanceof Error ? error.message : String(error)}`,
        anchor.refs,
      );
    }
    if (cleanup !== "clear")
      return blocked(`Process cleanup state is ${cleanup}.`, [
        ...anchor.refs,
        `process-cleanup:${anchor.runId}:${cleanup}`,
      ]);

    const processCalls = [...evidence.calls.values()].filter((call) =>
      PROCESS_TOOL_NAMES.has(call.name),
    );
    const refs = new Set(anchor.refs);
    const sessions = new Map<string, { terminalObservations: number; resultRefs: string[] }>();
    let recovery: RecoveryEvidence | undefined;
    for (const call of processCalls) {
      if (!call.name)
        return blocked(`Process result ${call.callId} has no durable process call.`, anchor.refs);
      for (const ref of call.refs) refs.add(ref);
      if (call.callEvents !== 1)
        return blocked(
          `Process call ${call.callId} has ${call.callEvents} durable call events; exactly one is required.`,
          [...call.refs],
        );
      if (call.results.length !== 1)
        return blocked(
          `Process call ${call.callId} has ${call.results.length} durable results; exactly one is required.`,
          [...call.refs],
        );
      const result = call.results[0];
      if (!result) return blocked(`Process call ${call.callId} has no durable result.`);
      refs.add(result.ref);
      if (result.effect === "uncertain")
        recovery ??= this.recoveryEvidence(anchor, new Set(evidence.calls.keys()));
      const recoveryRefs = recovery?.calls.get(call.callId) ?? [];
      for (const ref of recoveryRefs) refs.add(ref);
      const recovered = recoveryRefs.length > 0;
      const issue = toolResultIssue(result, recovered);
      if (issue)
        return blocked(`Process call ${call.callId} has invalid settlement evidence: ${issue}.`, [
          result.ref,
        ]);
      if (recovered && result.effect === "uncertain") {
        refs.add(`process-call:${call.callId}:released-by-recovery`);
        continue;
      }
      const validation = objectValue(result.outcome?.validation);
      if (
        textValue(validation?.status) !== "validated" ||
        textValue(validation?.source) !== "builtin"
      )
        return blocked(`Process call ${call.callId} lacks trusted built-in validation.`, [
          result.ref,
        ]);
      const terminalStatus = result.status === "success" || result.status === "failed";
      const safeNoEffect =
        result.effect === "none" && (result.status === "denied" || result.status === "cancelled");
      if (!terminalStatus && !safeNoEffect && result.status !== "partial")
        return blocked(
          `Process call ${call.callId} ended with nonterminal status ${result.status ?? "missing"}.`,
          [result.ref],
        );
      const sessionEvidence = processSessionEvidence(result.outcome);
      if (sessionEvidence.issue)
        return blocked(
          `Process call ${call.callId} has invalid session evidence: ${sessionEvidence.issue}.`,
          [result.ref],
        );
      const terminationEvidence = processTerminationEvidence(result.outcome);
      if (terminationEvidence.issue)
        return blocked(
          `Process call ${call.callId} has invalid termination evidence: ${terminationEvidence.issue}.`,
          [result.ref],
        );
      const session = sessionEvidence.session;
      if (!session) {
        if (result.effect === "none") {
          if (!terminalStatus && !safeNoEffect)
            return blocked(`Process call ${call.callId} has no durable session identity.`, [
              result.ref,
            ]);
          continue;
        }
        if (call.name !== "run_command")
          return blocked(
            `Process call ${call.callId} has no durable session identity for correlated polling.`,
            [result.ref],
          );
        if (
          !terminalStatus ||
          result.effect !== "confirmed" ||
          terminationEvidence.terminations.length !== 1
        )
          return blocked(
            `Direct process call ${call.callId} has no single structured termination receipt.`,
            [result.ref],
          );
        const termination = terminationEvidence.terminations[0];
        if (!termination || termination.kind === "unknown")
          return blocked(
            `Direct process call ${call.callId} termination is ${termination?.kind ?? "missing"}.`,
            [result.ref],
          );
        refs.add(`process-call:${call.callId}:terminal`);
        continue;
      }

      refs.add(`process-session:${session.id}:${session.running ? "running" : "terminal"}`);
      const sessionState = sessions.get(session.id) ?? {
        terminalObservations: 0,
        resultRefs: [],
      };
      sessionState.resultRefs.push(result.ref);
      if (sessionState.terminalObservations > 0)
        return blocked(
          `Process session ${session.id} has evidence after its terminal observation.`,
          [result.ref],
        );
      if (session.running) {
        if (
          result.status !== "partial" ||
          result.effect !== "confirmed" ||
          terminationEvidence.terminations.length !== 0
        )
          return blocked(
            `Running process session ${session.id} has contradictory terminal evidence.`,
            [result.ref],
          );
        sessions.set(session.id, sessionState);
        continue;
      }
      if (
        !terminalStatus ||
        result.effect !== "confirmed" ||
        terminationEvidence.terminations.length !== 1
      )
        return blocked(
          `Process session ${session.id} has no single durable terminal observation.`,
          [result.ref],
        );
      const termination = terminationEvidence.terminations[0];
      if (!termination || termination.kind === "unknown")
        return blocked(
          `Process session ${session.id} termination is ${termination?.kind ?? "missing"}.`,
          [result.ref],
        );
      sessionState.terminalObservations += 1;
      sessions.set(session.id, sessionState);
    }
    for (const [sessionId, session] of sessions) {
      if (session.terminalObservations !== 1)
        return blocked(
          `Process session ${sessionId} has ${session.terminalObservations} durable terminal observations; exactly one is required.`,
          session.resultRefs,
        );
    }
    return {
      state: processCalls.length > 0 ? "settled" : "unused",
      refs: [
        ...refs,
        `process-cleanup:${anchor.runId}:clear`,
        `domain-scan:processes:${anchor.maxEventId}`,
      ],
    };
  }

  private observeOffice(anchor: RuntimeAnchor): RunSettlementEffectObservation {
    const toolEvidence = this.toolEvidence(anchor);
    if (toolEvidence.blocker) return blocked(toolEvidence.blocker, anchor.refs);
    const rows = this.database
      .prepare(
        `select id, receipt_json, pending_batch_json
         from office_deliveries where run_id = ? order by created_at, id`,
      )
      .all(anchor.runId) as Row[];
    const events = this.database
      .prepare(
        `select event_id from runtime_events
         where run_id = ? and type = 'office_delivery_updated' order by event_id`,
      )
      .all(anchor.runId) as Row[];
    const officeCalls = [...toolEvidence.calls.values()].filter(callMayEnterOffice);
    const officeActivities = toolEvidence.activities.filter(
      (activity) => activity.filePath !== null && OFFICE_ARTIFACT_PATTERN.test(activity.filePath),
    );
    const evidenceRefs = new Set<string>(anchor.refs);
    for (const call of officeCalls) {
      for (const ref of call.refs) evidenceRefs.add(ref);
      for (const result of call.results) evidenceRefs.add(result.ref);
    }
    for (const activity of officeActivities) for (const ref of activity.refs) evidenceRefs.add(ref);
    for (const event of events) evidenceRefs.add(`runtime-event:${String(event.event_id)}`);

    if (rows.length === 0) {
      if (events.length > 0)
        return blocked("Office delivery events exist without a durable delivery receipt.", [
          ...evidenceRefs,
        ]);
      const runningOfficeActivity = officeActivities.find(
        (activity) => activity.status === "running" || !activity.completedAt,
      );
      if (runningOfficeActivity)
        return blocked(
          `Office activity ${runningOfficeActivity.toolName} has no terminal completion evidence.`,
          runningOfficeActivity.refs,
        );
      for (const call of officeCalls) {
        if (call.callEvents !== 1 || call.results.length !== 1)
          return blocked(
            `Office-capable tool call ${call.callId} lacks exactly one durable call and result.`,
            [...call.refs, ...call.results.map((result) => result.ref)],
          );
        const result = call.results[0];
        if (!result) return blocked(`Office-capable tool call ${call.callId} has no result.`);
        const issue = toolResultIssue(result);
        if (issue)
          return blocked(
            `Office-capable tool call ${call.callId} has invalid settlement evidence: ${issue}.`,
            [result.ref],
          );
        if (result.effect === "confirmed")
          return blocked(
            `Office-capable tool call ${call.callId} has a confirmed effect without a delivery receipt.`,
            [result.ref],
          );
      }
      const hadOfficeAttempt = officeCalls.length > 0 || officeActivities.length > 0;
      return {
        state: hadOfficeAttempt ? "settled" : "unused",
        refs: [...evidenceRefs, `domain-scan:office:${anchor.maxEventId}`],
      };
    }

    const refs = [...evidenceRefs];
    for (const row of rows) {
      const receipt = objectValue(parseJson(row.receipt_json));
      const status = textValue(receipt?.status);
      const ref = `office-delivery:${String(row.id)}`;
      refs.push(ref);
      if (!receipt || textValue(receipt.id) !== String(row.id))
        return blocked(`Office delivery ${String(row.id)} has an unreadable receipt.`, [ref]);
      if (
        textValue(receipt.sessionId) !== anchor.sessionId ||
        textValue(receipt.runId) !== anchor.runId
      )
        return blocked(`Office delivery ${String(row.id)} belongs to another run.`, [ref]);
      if (!status || !TERMINAL_OFFICE_STATUSES.has(status))
        return blocked(`Office delivery ${String(row.id)} has an invalid status.`, [ref]);
      if (!timestampValue(receipt.checkedAt))
        return blocked(`Office delivery ${String(row.id)} has not completed a check.`, [ref]);
      if (!objectValue(receipt.stages) || !objectValue(receipt.visual))
        return blocked(`Office delivery ${String(row.id)} has incomplete stage evidence.`, [ref]);
      if (row.pending_batch_json != null) {
        const pending = parseJson(row.pending_batch_json);
        if (pending === null && String(row.pending_batch_json).trim() !== "null")
          return blocked(`Office delivery ${String(row.id)} has unreadable pending work.`, [ref]);
        if (pending !== null)
          return blocked(`Office delivery ${String(row.id)} still has a pending visual batch.`, [
            ref,
          ]);
      }
      if (status === "verified") {
        const stages = objectValue(receipt.stages);
        if (
          ["package", "structure", "render", "visual"].some(
            (stage) => textValue(stages?.[stage]) !== "verified",
          )
        )
          return blocked(`Verified Office delivery ${String(row.id)} has incomplete stages.`, [
            ref,
          ]);
      }
    }
    return { state: "settled", refs };
  }

  private observeVerification(anchor: RuntimeAnchor): RunSettlementEffectObservation {
    const jobs = this.database
      .prepare(
        `select id, status from verification_jobs
         where parent_run_id = ? order by created_at, id`,
      )
      .all(anchor.runId) as Row[];
    if (jobs.length === 0) {
      const events = this.database
        .prepare(
          `select event_id from runtime_events
           where run_id = ? and type = 'verification_updated' order by event_id`,
        )
        .all(anchor.runId) as Row[];
      const goalLinks = this.database
        .prepare(
          `select id, goal_id from goal_run_links
           where runtime_run_id = ? order by created_at, id`,
        )
        .all(anchor.runId) as Row[];
      if (events.length > 0)
        return blocked("Verification events exist without a durable verification job.", [
          ...anchor.refs,
          ...events.map((row) => `runtime-event:${String(row.event_id)}`),
        ]);
      return {
        state: "unused",
        refs: [
          ...anchor.refs,
          ...goalLinks.map((row) => `goal-run-link:${String(row.id)}`),
          `domain-scan:verification:${anchor.maxEventId}`,
        ],
      };
    }

    const refs = [...anchor.refs];
    const jobStatus = new Map<string, string>();
    for (const job of jobs) {
      const status = textValue(job.status);
      const jobId = String(job.id);
      const ref = `verification-job:${jobId}`;
      refs.push(ref);
      if (!status || !TERMINAL_VERIFICATION_JOB_STATUSES.has(status))
        return blocked(`Verification job ${jobId} is ${status ?? "invalid"}.`, [ref]);
      jobStatus.set(jobId, status);
    }

    const commands = this.database
      .prepare(
        `select c.id, c.job_id, c.dispatch_phase, c.exit_status, c.exit_code,
                c.output_summary, c.tool_call_id, c.outcome_message_id,
                c.artifact_revision,
                r.id as receipt_id, r.status as receipt_status,
                r.exit_status as receipt_exit_status, r.exit_code as receipt_exit_code,
                r.tool_call_id as receipt_tool_call_id,
                r.outcome_message_id as receipt_outcome_message_id,
                r.artifact_revision as receipt_artifact_revision
         from verification_commands c
         join verification_jobs j on j.id = c.job_id
         left join verification_receipts r on r.command_id = c.id
         where j.parent_run_id = ?
         order by c.job_id, c.ordinal, r.created_at, r.id`,
      )
      .all(anchor.runId) as Row[];
    const receipts = new Map<string, Row[]>();
    const commandsByJob = new Map<string, string[]>();
    for (const row of commands) {
      const id = String(row.id);
      const entries = receipts.get(id) ?? [];
      entries.push(row);
      receipts.set(id, entries);
      const jobId = String(row.job_id);
      const commandIds = commandsByJob.get(jobId) ?? [];
      if (!commandIds.includes(id)) commandIds.push(id);
      commandsByJob.set(jobId, commandIds);
    }
    for (const [commandId, entries] of receipts) {
      const command = entries[0];
      if (!command) return blocked(`Verification command ${commandId} is missing.`);
      const ref = `verification-command:${commandId}`;
      refs.push(ref);
      const dispatchPhase = textValue(command.dispatch_phase);
      if (!dispatchPhase || !["settled", "unknown"].includes(dispatchPhase))
        return blocked(
          `Verification command ${commandId} dispatch is ${dispatchPhase ?? "missing"}.`,
          [ref],
        );
      const metadata = objectValue(parseJson(command.output_summary));
      const coverage = textValue(metadata?.coverage);
      const commandStatus = textValue(metadata?.status);
      const resultReference = textValue(metadata?.resultReference);
      if (
        metadata?.version !== 1 ||
        !coverage ||
        !VERIFICATION_COVERAGES.has(coverage) ||
        !commandStatus ||
        !["passed", "failed", "blocked", "cancelled", "unknown"].includes(commandStatus) ||
        resultReference !== textValue(command.outcome_message_id)
      )
        return blocked(`Verification command ${commandId} has incomplete command metadata.`, [ref]);
      if (
        !textValue(command.tool_call_id) ||
        !textValue(command.outcome_message_id) ||
        !textValue(command.artifact_revision)
      )
        return blocked(`Verification command ${commandId} has incomplete identity.`, [ref]);
      const durableReceipts = entries.filter((entry) => textValue(entry.receipt_id));
      if (durableReceipts.length !== 1)
        return blocked(
          `Verification command ${commandId} has ${durableReceipts.length} durable receipts; exactly one is required.`,
          [ref],
        );
      const receipt = durableReceipts[0];
      if (!receipt) return blocked(`Verification command ${commandId} has no receipt.`, [ref]);
      const receiptId = textValue(receipt.receipt_id);
      const receiptRef = `verification-receipt:${receiptId ?? "missing"}`;
      refs.push(receiptRef);
      const receiptStatus = textValue(receipt.receipt_status);
      const receiptExitStatus = textValue(receipt.receipt_exit_status);
      const commandExitStatus = textValue(command.exit_status);
      if (
        textValue(receipt.receipt_tool_call_id) !== textValue(command.tool_call_id) ||
        textValue(receipt.receipt_outcome_message_id) !== textValue(command.outcome_message_id) ||
        textValue(receipt.receipt_artifact_revision) !== textValue(command.artifact_revision)
      )
        return blocked(`Verification receipt ${receiptId ?? "missing"} has mismatched identity.`, [
          ref,
          receiptRef,
        ]);

      if (commandStatus === "blocked") {
        if (
          dispatchPhase !== "unknown" ||
          coverage === "covered" ||
          receiptStatus !== "blocked" ||
          receiptExitStatus !== "unknown" ||
          commandExitStatus !== null
        )
          return blocked(`Blocked verification command ${commandId} has nonterminal effects.`, [
            ref,
            receiptRef,
          ]);
        continue;
      }
      if (commandStatus === "unknown") {
        if (
          dispatchPhase !== "unknown" ||
          coverage !== "covered" ||
          receiptStatus !== "unknown" ||
          receiptExitStatus !== "unknown" ||
          commandExitStatus !== "unknown"
        )
          return blocked(`Unknown verification command ${commandId} has contradictory evidence.`, [
            ref,
            receiptRef,
          ]);
        continue;
      }
      if (commandStatus === "cancelled") {
        if (
          (dispatchPhase !== "settled" && dispatchPhase !== "unknown") ||
          coverage !== "covered" ||
          receiptStatus !== "unknown" ||
          receiptExitStatus !== "cancelled" ||
          commandExitStatus !== "cancelled"
        )
          return blocked(`Cancelled verification command ${commandId} has invalid evidence.`, [
            ref,
            receiptRef,
          ]);
        continue;
      }
      if (
        dispatchPhase !== "settled" ||
        coverage !== "covered" ||
        receiptStatus !== commandStatus ||
        !TERMINAL_VERIFICATION_RECEIPT_STATUSES.has(receiptStatus) ||
        !commandExitStatus ||
        !TERMINAL_VERIFICATION_EXIT_STATUSES.has(commandExitStatus) ||
        !receiptExitStatus ||
        !TERMINAL_VERIFICATION_EXIT_STATUSES.has(receiptExitStatus)
      )
        return blocked(`Verification command ${commandId} has invalid terminal evidence.`, [
          ref,
          receiptRef,
        ]);
      if (
        commandStatus === "passed" &&
        (commandExitStatus !== "exited" ||
          receiptExitStatus !== "exited" ||
          Number(command.exit_code) !== 0 ||
          Number(receipt.receipt_exit_code) !== 0)
      )
        return blocked(`Passed verification command ${commandId} lacks exit code 0.`, [
          ref,
          receiptRef,
        ]);
      if (
        commandStatus === "failed" &&
        ((commandExitStatus === "exited" && Number(command.exit_code) === 0) ||
          (receiptExitStatus === "exited" && Number(receipt.receipt_exit_code) === 0))
      )
        return blocked(`Failed verification command ${commandId} exited successfully.`, [
          ref,
          receiptRef,
        ]);
    }

    for (const [jobId, status] of jobStatus) {
      const commandIds = commandsByJob.get(jobId) ?? [];
      if (commandIds.length === 0) {
        if (status === "cancelled") continue;
        return blocked(`Verification job ${jobId} has no durable commands.`, [
          `verification-job:${jobId}`,
        ]);
      }
      const statuses = commandIds.map((commandId) => {
        const command = receipts.get(commandId)?.[0];
        return textValue(objectValue(parseJson(command?.output_summary))?.status);
      });
      const derived = statuses.some((entry) => entry === "failed")
        ? "failed"
        : statuses.some((entry) => entry === "blocked")
          ? "blocked"
          : statuses.some((entry) => entry === "unknown")
            ? "unknown"
            : statuses.some((entry) => entry === "cancelled")
              ? "cancelled"
              : statuses.every((entry) => entry === "passed")
                ? "passed"
                : "unknown";
      if (derived !== status)
        return blocked(
          `Verification job ${jobId} status ${status} does not match commands ${derived}.`,
          [`verification-job:${jobId}`],
        );
    }
    return { state: "settled", refs };
  }

  private observeTeam(anchor: RuntimeAnchor): RunSettlementEffectObservation {
    const evidence = this.toolEvidence(anchor);
    if (evidence.blocker) return blocked(evidence.blocker, anchor.refs);
    const teamRun = this.database
      .prepare("select 1 as found from app_settings where key = ?")
      .get(`agentTeams.run.${anchor.runId}`);
    const dispatchCalls = [...evidence.calls.values()].filter((call) =>
      TEAM_DISPATCH_TOOL_NAMES.has(call.name),
    );
    const rows = this.database
      .prepare(
        `select id, state, result_message_id, child_session_id, child_run_id, result_json
         from team_member_bindings
         where parent_run_id = ? order by wave, created_at, id`,
      )
      .all(anchor.runId) as Row[];
    if (rows.length === 0) {
      const refs = new Set<string>(anchor.refs);
      if (!teamRun)
        return {
          state: "unused",
          refs: [...refs, `domain-scan:team:${anchor.maxEventId}`],
        };
      for (const call of dispatchCalls) {
        for (const ref of call.refs) refs.add(ref);
        for (const result of call.results) refs.add(result.ref);
        if (call.callEvents !== 1 || call.results.length !== 1)
          return blocked(
            `Team dispatch call ${call.callId} lacks exactly one durable call and result.`,
            [...call.refs, ...call.results.map((result) => result.ref)],
          );
        const result = call.results[0];
        if (!result) return blocked(`Team dispatch call ${call.callId} has no result.`);
        const issue = toolResultIssue(result);
        if (issue)
          return blocked(
            `Team dispatch call ${call.callId} has invalid settlement evidence: ${issue}.`,
            [result.ref],
          );
        if (result.effect === "confirmed")
          return blocked(
            `Team dispatch call ${call.callId} has a confirmed effect without a durable binding.`,
            [result.ref],
          );
      }
      return {
        state: dispatchCalls.length > 0 ? "settled" : "unused",
        refs: [...refs, `domain-scan:team:${anchor.maxEventId}`],
      };
    }
    const refs = [...anchor.refs];
    for (const call of dispatchCalls) {
      for (const ref of call.refs) refs.push(ref);
      for (const result of call.results) refs.push(result.ref);
    }
    for (const row of rows) {
      const state = textValue(row.state);
      const ref = `team-binding:${String(row.id)}`;
      refs.push(ref);
      if (!state || !TERMINAL_TEAM_STATES.has(state))
        return blocked(`Team binding ${String(row.id)} is ${state ?? "invalid"}.`, [ref]);
      const result = objectValue(parseJson(row.result_json));
      const expectedOutcome =
        state === "settled" ? "completed" : state === "failed" ? "failed" : "cancelled";
      if (!result || textValue(result.outcome) !== expectedOutcome)
        return blocked(`Team binding ${String(row.id)} has no valid ${state} result.`, [ref]);
      const childSessionId = textValue(row.child_session_id);
      const childRunId = textValue(row.child_run_id);
      if ((childSessionId === null) !== (childRunId === null))
        return blocked(`Team binding ${String(row.id)} has a partial child identity.`, [ref]);
      if (state === "settled") {
        if (!childSessionId || !childRunId || !textValue(row.result_message_id))
          return blocked(`Settled team binding ${String(row.id)} has no durable result.`, [ref]);
        if (textValue(result.resultRef) !== `child-run:${childRunId}`)
          return blocked(`Settled team binding ${String(row.id)} has a result mismatch.`, [ref]);
        const resultMessage = this.database
          .prepare("select session_id, role, parts_json from messages where id = ?")
          .get(String(row.result_message_id)) as Row | undefined;
        if (
          !resultMessage ||
          textValue(resultMessage.session_id) !== childSessionId ||
          resultMessage.role !== "assistant" ||
          !arrayValue(parseJson(resultMessage.parts_json))
        )
          return blocked(`Settled team binding ${String(row.id)} lacks its result message.`, [
            ref,
            `message:${String(row.result_message_id)}`,
          ]);
        refs.push(`message:${String(row.result_message_id)}`);
      }
      if (childRunId) {
        const child = this.database
          .prepare("select session_id, status from runtime_runs where id = ?")
          .get(childRunId) as Row | undefined;
        const childStatus = textValue(child?.status);
        if (
          !childStatus ||
          textValue(child?.session_id) !== childSessionId ||
          !["completed", "failed", "interrupted", "blocked_policy"].includes(childStatus) ||
          (state === "settled" && childStatus !== "completed")
        )
          return blocked(
            `Team binding ${String(row.id)} child run is ${childStatus ?? "missing"}.`,
            [ref, `runtime-run:${childRunId}`],
          );
      }
    }
    return { state: "settled", refs };
  }

  private observeClaims(anchor: RuntimeAnchor): RunSettlementEffectObservation {
    const rows = this.database
      .prepare(
        `select id, status, completed_at from plan_step_claims
         where owner_run_id = ? order by created_at, id`,
      )
      .all(anchor.runId) as Row[];
    if (rows.length === 0) {
      const planBindings = this.database
        .prepare(
          `select rpb.id, rpb.snapshot_id, ps.canonical_plan_json
           from run_plan_bindings rpb
           left join plan_snapshots ps on ps.id = rpb.snapshot_id
           where rpb.run_id = ? order by rpb.binding_seq, rpb.id`,
        )
        .all(anchor.runId) as Row[];
      const bindingRefs = planBindings.map((row) => `run-plan-binding:${String(row.id)}`);
      let hasPendingSteps = false;
      for (const row of planBindings) {
        const bindingRef = `run-plan-binding:${String(row.id)}`;
        const canonicalPlan = textValue(row.canonical_plan_json);
        if (!textValue(row.snapshot_id) || !canonicalPlan)
          return blocked(
            `Plan binding ${String(row.id)} does not resolve to its immutable snapshot.`,
            [bindingRef],
          );
        let parsed: unknown;
        try {
          parsed = JSON.parse(canonicalPlan);
        } catch {
          return blocked(`Plan binding ${String(row.id)} has an unreadable plan snapshot.`, [
            bindingRef,
          ]);
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
          return blocked(`Plan binding ${String(row.id)} has a malformed plan snapshot.`, [
            bindingRef,
          ]);
        const steps = (parsed as { steps?: unknown }).steps;
        if (!Array.isArray(steps))
          return blocked(`Plan binding ${String(row.id)} has no inspectable plan steps.`, [
            bindingRef,
          ]);
        for (const step of steps) {
          const status = objectValue(step)?.status;
          if (status === "pending") hasPendingSteps = true;
          else if (status !== "completed" && status !== "cancelled")
            return blocked(`Run ${anchor.runId} is plan-bound but has no terminal claims.`, [
              ...anchor.refs,
              ...bindingRefs,
            ]);
        }
      }
      // Saving pending todos is not a claim. Verify the frozen bindings before
      // treating an unstarted plan as unused, including during startup recovery.
      if (hasPendingSteps) {
        const store = new SqliteExecutionEvidenceStore(this.database);
        for (const row of planBindings) {
          const binding = store.getRunPlanBinding(String(row.id))?.binding;
          if (binding?.runId !== anchor.runId || binding.ownerSessionId !== anchor.sessionId)
            return blocked("Unstarted plan binding does not belong to this run.", bindingRefs);
        }
        bindingRefs.push(`unstarted-plan:${anchor.runId}`);
      }
      return {
        state: "unused",
        refs: [...anchor.refs, ...bindingRefs, `domain-scan:claims:${anchor.maxEventId}`],
      };
    }
    const refs = [...anchor.refs];
    for (const row of rows) {
      const status = textValue(row.status);
      const ref = `plan-step-claim:${String(row.id)}`;
      refs.push(ref);
      if (!status || !TERMINAL_CLAIM_STATUSES.has(status))
        return blocked(`Plan step claim ${String(row.id)} is ${status ?? "invalid"}.`, [ref]);
      if (!timestampValue(row.completed_at))
        return blocked(`Plan step claim ${String(row.id)} has no durable completion time.`, [ref]);
    }
    return { state: "settled", refs };
  }
}
