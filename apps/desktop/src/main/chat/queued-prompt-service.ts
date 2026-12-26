import { randomUUID } from "node:crypto";
import { validateChatAttachmentBatch } from "../../shared/attachments";
import { MAX_COMPOSER_ATTACHMENT_BYTES } from "../../shared/composer-draft";
import type {
  AgentMode,
  ApprovalMode,
  ChatAttachmentInput,
  ChatSendInput,
  PermissionMode,
  SessionExecutionMode,
  SessionView,
} from "../../shared/domain";
import { normalizeTemporaryInstruction } from "../../shared/draft-assist";
import {
  MAX_QUEUED_PROMPT_ATTACHMENT_BYTES,
  MAX_QUEUED_PROMPTS,
  QUEUED_PROMPT_CONFIGURATION_CHANGED,
  QUEUED_PROMPT_CONTINUING,
  QUEUED_PROMPT_DISPATCH_PENDING,
  QUEUED_PROMPT_NOT_FOUND,
  QUEUED_PROMPT_REQUIRES_ACTIVE_RUN,
  QUEUED_PROMPT_STORAGE_CORRUPT,
  QUEUED_PROMPT_STORAGE_VERSION,
  QUEUED_PROMPT_UNSUPPORTED_SUBAGENT,
  type QueuedPromptAddInput,
  type QueuedPromptConfigurationField,
  type QueuedPromptConfigurationSnapshot,
  type QueuedPromptContinueResult,
  type QueuedPromptDispatchState,
  type QueuedPromptPauseReason,
  type QueuedPromptReorderInput,
  type QueuedPromptUpdateInput,
  type QueuedPromptView,
  queuedPromptSettingKey,
} from "../../shared/queued-prompt";
import type { RunSettlementQueueEvidence } from "../../shared/run-settlement-recovery";
import { agentTeamConfigurationSignature } from "../agents/agent-team-service";
import type {
  AcceptedQueueCleanup,
  QueueDispatchNotSentConfirmation,
  QueueDispatchNotSentResult,
} from "../settlement/run-settlement-recovery-service";
import type { Repository } from "../storage/repository";
import { validateChatAttachments } from "./attachment-validation";

interface StoredQueuedPromptItem {
  id: string;
  text: string;
  temporaryInstruction?: string;
  attachments: ChatAttachmentInput[];
  snapshot: QueuedPromptConfigurationSnapshot;
  dispatch?: {
    requestId: string;
    state: QueuedPromptDispatchState;
    startedAt: string;
    acceptedAt?: string;
    runId?: string;
  };
  createdAt: string;
  updatedAt: string;
}

interface StoredQueuedPromptQueue {
  version: typeof QUEUED_PROMPT_STORAGE_VERSION;
  items: StoredQueuedPromptItem[];
}

export interface QueuedPromptRuntime {
  isSessionBusy(sessionId: string, ignoredSettlementRunId?: string): boolean;
  send(input: ChatSendInput): Promise<{ runId: string }>;
  changed?(sessionId: string): void;
  hasRunSince?(sessionId: string, createdAt: string): boolean;
}

export interface ConfirmUnsentQueueDispatchInput {
  sessionId: string;
  itemId: string;
  requestId: string;
  ignoredSettlementRunId?: string;
  reason: string;
  confirmed: true;
}

export interface SettledQueueDispatchRecoverySummary {
  recovered: number;
  unresolved: number;
}

export interface RunSettlementQueueReceipt {
  acceptedRun: boolean;
  removedItemId: string | null;
}

interface AutomaticQueueState {
  ready: boolean;
  pauseReason: QueuedPromptPauseReason | null;
  error: string | null;
  generation: number;
  runId?: string;
  settledRunId?: string;
}

interface QueueEditHold {
  sessionId: string;
  itemId: string;
  ownerId: number;
}

const AGENT_MODES = new Set<AgentMode>(["code", "work", "chat"]);
const PERMISSION_MODES = new Set<PermissionMode>(["request_approval", "full_access"]);
const APPROVAL_MODES = new Set<ApprovalMode>(["manual", "automatic"]);
const EXECUTION_MODES = new Set<SessionExecutionMode>(["host", "worktree", "docker"]);

function invalidStorage(): Error {
  return new Error(`${QUEUED_PROMPT_STORAGE_CORRUPT}: 队列记录损坏，未读取或覆盖原数据。`);
}

function requiredString(value: unknown, maxLength = 10_000): string {
  if (typeof value !== "string" || !value || value.length > maxLength) throw invalidStorage();
  return value;
}

function nullableString(value: unknown, maxLength = 32_768): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.length > maxLength) throw invalidStorage();
  return value;
}

function normalizeText(value: unknown): string {
  if (typeof value !== "string") throw new Error("队列消息文本格式无效。");
  return value;
}

function storedTemporaryInstruction(value: unknown): string | undefined {
  try {
    return normalizeTemporaryInstruction(value);
  } catch {
    throw invalidStorage();
  }
}

function normalizeAttachments(value: ChatAttachmentInput[] | undefined): ChatAttachmentInput[] {
  return validateChatAttachments(value).map((attachment) => ({
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: attachment.size,
    kind: attachment.kind,
    dataUrl: attachment.dataUrl,
  }));
}

function attachmentBytes(attachments: ChatAttachmentInput[]): number {
  return attachments.reduce((total, attachment) => total + attachment.size, 0);
}

function queueAttachmentBytes(items: StoredQueuedPromptItem[]): number {
  return items.reduce((total, item) => total + attachmentBytes(item.attachments), 0);
}

function attachmentViews(attachments: ChatAttachmentInput[]) {
  return attachments.map(({ name, mimeType, size, kind }) => ({
    name,
    mimeType,
    size,
    kind,
  }));
}

function normalizedWorkspacePath(path: string | null): string | null {
  const trimmed = path?.trim();
  if (!trimmed) return null;
  return trimmed.replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase();
}

function sameWorkspace(left: string | null, right: string | null): boolean {
  return normalizedWorkspacePath(left) === normalizedWorkspacePath(right);
}

function snapshotForSession(session: SessionView, team: string): QueuedPromptConfigurationSnapshot {
  return {
    agentMode: session.agentMode ?? "code",
    workspacePath: session.workspacePath?.trim() || null,
    agentProfileId: session.agentProfileId,
    ...(team ? { agentTeam: team } : {}),
    providerId: session.providerId,
    modelId: session.modelId,
    permissionMode: session.permissionMode,
    approvalMode: session.approvalMode ?? "manual",
    executionMode: session.executionMode,
  };
}

function changedConfigurationFields(
  snapshot: QueuedPromptConfigurationSnapshot,
  current: QueuedPromptConfigurationSnapshot,
): QueuedPromptConfigurationField[] {
  const changed: QueuedPromptConfigurationField[] = [];
  if (snapshot.agentMode !== current.agentMode) changed.push("agentMode");
  if (!sameWorkspace(snapshot.workspacePath, current.workspacePath)) changed.push("workspacePath");
  if (snapshot.agentProfileId !== current.agentProfileId) changed.push("agentProfileId");
  if (snapshot.agentTeam !== current.agentTeam) changed.push("agentTeam");
  if (snapshot.providerId !== current.providerId) changed.push("providerId");
  if (snapshot.modelId !== current.modelId) changed.push("modelId");
  if (snapshot.permissionMode !== current.permissionMode) changed.push("permissionMode");
  if (snapshot.approvalMode !== current.approvalMode) changed.push("approvalMode");
  if (snapshot.executionMode !== current.executionMode) changed.push("executionMode");
  return changed;
}

function validateSessionId(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 200 ||
    /\s/.test(value) ||
    value.includes("\u0000")
  )
    throw new Error("会话 ID 格式无效。");
}

function validateItemId(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 200 ||
    /\s/.test(value) ||
    value.includes("\u0000")
  )
    throw new Error("队列消息 ID 格式无效。");
}

function requiredDispatchReason(value: unknown): string {
  if (typeof value !== "string") throw new Error("派发未发送确认必须填写理由。");
  const reason = value.trim();
  if (reason.length < 8 || reason.length > 1_024)
    throw new Error("派发未发送确认理由必须包含 8 至 1024 个字符。");
  return reason;
}

function assertQueueEligibleSession(session: SessionView): void {
  if (session.parentSessionId)
    throw new Error(`${QUEUED_PROMPT_UNSUPPORTED_SUBAGENT}: SubAgent 不支持运行队列。`);
}

function storedSnapshot(value: unknown): QueuedPromptConfigurationSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidStorage();
  const record = value as Record<string, unknown>;
  if (typeof record.agentMode !== "string" || !AGENT_MODES.has(record.agentMode as AgentMode))
    throw invalidStorage();
  if (
    typeof record.permissionMode !== "string" ||
    !PERMISSION_MODES.has(record.permissionMode as PermissionMode)
  )
    throw invalidStorage();
  if (
    typeof record.approvalMode !== "string" ||
    !APPROVAL_MODES.has(record.approvalMode as ApprovalMode)
  )
    throw invalidStorage();
  if (
    typeof record.executionMode !== "string" ||
    !EXECUTION_MODES.has(record.executionMode as SessionExecutionMode)
  )
    throw invalidStorage();
  return {
    agentMode: record.agentMode as AgentMode,
    workspacePath: nullableString(record.workspacePath),
    agentProfileId: requiredString(record.agentProfileId, 200),
    ...(record.agentTeam === undefined
      ? {}
      : { agentTeam: requiredString(record.agentTeam, 1024) }),
    providerId: nullableString(record.providerId, 200),
    modelId: nullableString(record.modelId, 200),
    permissionMode: record.permissionMode as PermissionMode,
    approvalMode: record.approvalMode as ApprovalMode,
    executionMode: record.executionMode as SessionExecutionMode,
  };
}

function storedAttachments(value: unknown): ChatAttachmentInput[] {
  if (!Array.isArray(value)) throw invalidStorage();
  try {
    validateChatAttachmentBatch(value);
  } catch {
    throw invalidStorage();
  }
  return value.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalidStorage();
    const attachment = raw as Record<string, unknown>;
    if (
      typeof attachment.name !== "string" ||
      !attachment.name ||
      attachment.name.length > 255 ||
      typeof attachment.mimeType !== "string" ||
      !attachment.mimeType ||
      attachment.mimeType.length > 255 ||
      !Number.isSafeInteger(attachment.size) ||
      (attachment.size as number) <= 0 ||
      (attachment.size as number) > MAX_COMPOSER_ATTACHMENT_BYTES ||
      typeof attachment.dataUrl !== "string" ||
      !attachment.dataUrl.startsWith("data:") ||
      attachment.dataUrl.length > Math.ceil((MAX_COMPOSER_ATTACHMENT_BYTES * 4) / 3) + 1024 ||
      !["image", "audio", "video", "file"].includes(String(attachment.kind))
    )
      throw invalidStorage();
    return {
      name: attachment.name,
      mimeType: attachment.mimeType,
      size: attachment.size as number,
      kind: attachment.kind as ChatAttachmentInput["kind"],
      dataUrl: attachment.dataUrl,
    };
  });
}

function storedDispatch(value: unknown): StoredQueuedPromptItem["dispatch"] | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidStorage();
  const dispatch = value as Record<string, unknown>;
  const state = dispatch.state;
  if (state !== "sending" && state !== "accepted") throw invalidStorage();
  const requestId = requiredString(dispatch.requestId, 200);
  const startedAt = requiredString(dispatch.startedAt, 100);
  const acceptedAt =
    dispatch.acceptedAt === undefined ? undefined : requiredString(dispatch.acceptedAt, 100);
  const runId = dispatch.runId === undefined ? undefined : requiredString(dispatch.runId, 200);
  if (state === "sending" && (acceptedAt !== undefined || runId !== undefined))
    throw invalidStorage();
  if (state === "accepted" && (acceptedAt === undefined || runId === undefined))
    throw invalidStorage();
  return {
    requestId,
    state,
    startedAt,
    ...(acceptedAt !== undefined ? { acceptedAt } : {}),
    ...(runId !== undefined ? { runId } : {}),
  };
}

function readStoredQueue(value: unknown): StoredQueuedPromptQueue {
  if (value === null) return { version: QUEUED_PROMPT_STORAGE_VERSION, items: [] };
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidStorage();
  const queue = value as Record<string, unknown>;
  if (
    queue.version !== QUEUED_PROMPT_STORAGE_VERSION ||
    !Array.isArray(queue.items) ||
    queue.items.length > MAX_QUEUED_PROMPTS
  )
    throw invalidStorage();
  const ids = new Set<string>();
  const items = queue.items.map((raw): StoredQueuedPromptItem => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalidStorage();
    const item = raw as Record<string, unknown>;
    const id = requiredString(item.id, 200);
    validateItemId(id);
    if (ids.has(id)) throw invalidStorage();
    ids.add(id);
    const attachments = storedAttachments(item.attachments);
    const text = normalizeText(item.text);
    const temporaryInstruction = storedTemporaryInstruction(item.temporaryInstruction);
    if (!text.trim() && attachments.length === 0) throw invalidStorage();
    const createdAt = requiredString(item.createdAt, 100);
    const updatedAt = requiredString(item.updatedAt, 100);
    const dispatch = storedDispatch(item.dispatch);
    return {
      id,
      text,
      ...(temporaryInstruction ? { temporaryInstruction } : {}),
      attachments,
      snapshot: storedSnapshot(item.snapshot),
      ...(dispatch ? { dispatch } : {}),
      createdAt,
      updatedAt,
    };
  });
  if (queueAttachmentBytes(items) > MAX_QUEUED_PROMPT_ATTACHMENT_BYTES) throw invalidStorage();
  return { version: QUEUED_PROMPT_STORAGE_VERSION, items };
}

export class QueuedPromptService {
  constructor(
    private readonly repository: Pick<
      Repository,
      "getSession" | "getSetting" | "setSetting" | "removeSetting" | "listSettings"
    >,
    private readonly runtime: QueuedPromptRuntime,
  ) {}

  list(sessionId: string): QueuedPromptView[] {
    validateSessionId(sessionId);
    const queue = this.readQueue(sessionId);
    // An accepted item is a durable receipt for the currently running queue turn.
    // Keep it out of the user-facing queue until settlement confirms it can be removed.
    const visibleItems = queue.items.filter((item) => item.dispatch?.state !== "accepted");
    if (!visibleItems.length) return [];
    const session = this.repository.getSession(sessionId);
    const snapshot = this.currentConfiguration(session);
    return visibleItems.map((item) =>
      this.toView(sessionId, item, session, queue.items[0]?.id, snapshot),
    );
  }

  inspectHeadDispatch(sessionId: string): RunSettlementQueueEvidence {
    validateSessionId(sessionId);
    const head = this.readQueue(sessionId).items[0];
    const inMemoryRunId =
      head?.dispatch?.state === "sending"
        ? this.acceptedDispatchRuns.get(this.continuingKey(sessionId, head.id))
        : undefined;
    return {
      state: !head
        ? "none"
        : !head.dispatch
          ? "ready"
          : head.dispatch.state === "accepted" || inMemoryRunId
            ? "dispatch_accepted"
            : "dispatch_unknown",
      itemId: head?.id ?? null,
      requestId: head?.dispatch?.requestId ?? null,
      startedAt: head?.dispatch?.startedAt ?? null,
      acceptedAt: head?.dispatch?.acceptedAt ?? null,
      runId: head?.dispatch?.runId ?? inMemoryRunId ?? null,
    };
  }

  cleanupAcceptedHeadDispatch(sessionId: string, expectedRunId?: string): AcceptedQueueCleanup {
    validateSessionId(sessionId);
    if (!expectedRunId || expectedRunId.length > 200) return "unresolved";
    if (this.continuingSessions.has(sessionId)) return "unresolved";
    return this.removeAcceptedHeadDispatch(sessionId, expectedRunId);
  }

  confirmHeadDispatchNotSent(input: QueueDispatchNotSentConfirmation): QueueDispatchNotSentResult {
    if (!input || typeof input !== "object") throw new Error("派发未发送确认格式无效。");
    validateSessionId(input.sessionId);
    validateItemId(input.itemId);
    if (!input.requestId || input.requestId.length > 200) throw new Error("派发请求 ID 格式无效。");
    if (input.confirmed !== true) throw new Error("必须明确确认该队列派发未发送。");
    requiredDispatchReason(input.reason);
    const key = this.continuingKey(input.sessionId, input.itemId);
    if (this.continuingSessions.has(input.sessionId) || this.continuing.has(key))
      return "unresolved";
    if (this.acceptedDispatchRuns.has(key)) return "unresolved";

    const queue = this.readQueue(input.sessionId);
    const head = queue.items[0];
    if (
      head?.id !== input.itemId ||
      head.dispatch?.state !== "sending" ||
      head.dispatch.requestId !== input.requestId
    )
      return "unresolved";
    if (this.runtime.isSessionBusy(input.sessionId, input.ignoredSettlementRunId))
      return "unresolved";
    if (!this.runtime.hasRunSince) return "unresolved";
    try {
      if (this.runtime.hasRunSince(input.sessionId, head.dispatch.startedAt) !== false)
        return "unresolved";
    } catch {
      return "unresolved";
    }

    const { dispatch: _dispatch, ...released } = head;
    queue.items[0] = {
      ...released,
      updatedAt: new Date().toISOString(),
    };
    this.writeQueue(input.sessionId, queue);
    const automatic = this.automaticState(input.sessionId);
    automatic.ready = false;
    automatic.pauseReason = "stopped";
    automatic.error = "已确认该队列派发未发送。消息正文和附件已保留，自动发送将保持暂停。";
    automatic.generation += 1;
    this.acceptedDispatchRuns.delete(key);
    return "released";
  }

  add(input: QueuedPromptAddInput): QueuedPromptView {
    if (!input || typeof input !== "object") throw new Error("队列消息格式无效。");
    validateSessionId(input.sessionId);
    const session = this.repository.getSession(input.sessionId);
    if (!session) throw new Error("会话不存在。");
    assertQueueEligibleSession(session);
    if (session.archived) throw new Error("请先从设置中恢复已归档会话，再添加队列消息。");
    if (!this.runtime.isSessionBusy(input.sessionId))
      throw new Error(
        `${QUEUED_PROMPT_REQUIRES_ACTIVE_RUN}: 仅可在当前任务运行、等待审批或准备发送时添加下一轮消息。`,
      );
    const queue = this.readQueue(input.sessionId);
    if (queue.items.length >= MAX_QUEUED_PROMPTS)
      throw new Error(`每个会话最多保留 ${MAX_QUEUED_PROMPTS} 条队列消息。`);
    const text = normalizeText(input.text);
    const temporaryInstruction = normalizeTemporaryInstruction(input.temporaryInstruction);
    const attachments = normalizeAttachments(input.attachments);
    if (!text.trim() && attachments.length === 0) throw new Error("队列消息和附件不能同时为空。");
    if (
      queueAttachmentBytes(queue.items) + attachmentBytes(attachments) >
      MAX_QUEUED_PROMPT_ATTACHMENT_BYTES
    )
      throw new Error("该会话的队列附件总量超过 50 MiB 限制。");
    const now = new Date().toISOString();
    const snapshot = this.currentConfiguration(session);
    const item: StoredQueuedPromptItem = {
      id: randomUUID(),
      text,
      ...(temporaryInstruction ? { temporaryInstruction } : {}),
      attachments,
      snapshot,
      createdAt: now,
      updatedAt: now,
    };
    queue.items.push(item);
    this.writeQueue(input.sessionId, queue);
    return this.toView(input.sessionId, item, session, queue.items[0]?.id, snapshot);
  }

  update(input: QueuedPromptUpdateInput): QueuedPromptView {
    if (!input || typeof input !== "object") throw new Error("队列消息格式无效。");
    validateSessionId(input.sessionId);
    validateItemId(input.itemId);
    this.assertNotContinuing(input.sessionId, input.itemId);
    const queue = this.readQueue(input.sessionId);
    const index = queue.items.findIndex((item) => item.id === input.itemId);
    if (index < 0) throw new Error(`${QUEUED_PROMPT_NOT_FOUND}: 队列消息不存在。`);
    const current = queue.items[index];
    if (!current) throw new Error(`${QUEUED_PROMPT_NOT_FOUND}: 队列消息不存在。`);
    this.assertNotDispatched(input.sessionId, current);
    const text = normalizeText(input.text);
    const temporaryInstruction =
      input.temporaryInstruction === undefined
        ? current.temporaryInstruction
        : normalizeTemporaryInstruction(input.temporaryInstruction);
    const attachments =
      input.attachments === undefined
        ? current.attachments
        : normalizeAttachments(input.attachments);
    if (!text.trim() && attachments.length === 0) throw new Error("队列消息和附件不能同时为空。");
    const otherBytes = queueAttachmentBytes(queue.items.filter((item) => item.id !== current.id));
    if (otherBytes + attachmentBytes(attachments) > MAX_QUEUED_PROMPT_ATTACHMENT_BYTES)
      throw new Error("该会话的队列附件总量超过 50 MiB 限制。");
    const updated: StoredQueuedPromptItem = {
      id: current.id,
      text,
      ...(temporaryInstruction ? { temporaryInstruction } : {}),
      attachments,
      snapshot: current.snapshot,
      ...(current.dispatch ? { dispatch: current.dispatch } : {}),
      createdAt: current.createdAt,
      updatedAt: new Date().toISOString(),
    };
    queue.items[index] = updated;
    this.writeQueue(input.sessionId, queue);
    return this.toView(
      input.sessionId,
      updated,
      this.repository.getSession(input.sessionId),
      queue.items[0]?.id,
    );
  }

  reorder(input: QueuedPromptReorderInput): QueuedPromptView[] {
    if (!input || typeof input !== "object") throw new Error("队列排序参数格式无效。");
    validateSessionId(input.sessionId);
    validateItemId(input.itemId);
    if (
      !Number.isSafeInteger(input.targetIndex) ||
      input.targetIndex < 0 ||
      input.targetIndex >= MAX_QUEUED_PROMPTS
    )
      throw new Error("队列目标位置无效。");
    const queue = this.readQueue(input.sessionId);
    const index = queue.items.findIndex((item) => item.id === input.itemId);
    if (index < 0) throw new Error(`${QUEUED_PROMPT_NOT_FOUND}: 队列消息不存在。`);
    if (input.targetIndex >= queue.items.length) throw new Error("队列目标位置无效。");
    const item = queue.items[index];
    if (!item) throw new Error(`${QUEUED_PROMPT_NOT_FOUND}: 队列消息不存在。`);
    this.assertNotDispatched(input.sessionId, item);
    if (index !== input.targetIndex) throw new Error("队列按加入顺序自动发送，不支持调整顺序。");
    return this.list(input.sessionId);
  }

  remove(sessionId: string, itemId: string): void {
    validateSessionId(sessionId);
    validateItemId(itemId);
    this.assertNotContinuing(sessionId, itemId);
    const queue = this.readQueue(sessionId);
    const item = queue.items.find((entry) => entry.id === itemId);
    if (!item) throw new Error(`${QUEUED_PROMPT_NOT_FOUND}: 队列消息不存在。`);
    this.assertNotDispatched(sessionId, item);
    const nextItems = queue.items.filter((item) => item.id !== itemId);
    this.writeQueue(sessionId, { ...queue, items: nextItems });
    for (const [editId, hold] of this.editHolds)
      if (hold.sessionId === sessionId && hold.itemId === itemId) this.editHolds.delete(editId);
    this.schedule(sessionId);
  }

  async continue(sessionId: string, itemId: string): Promise<QueuedPromptContinueResult> {
    validateSessionId(sessionId);
    validateItemId(itemId);
    if (this.closed) throw new Error("Application is shutting down.");
    const key = this.continuingKey(sessionId, itemId);
    if (this.continuingSessions.has(sessionId))
      throw new Error(`${QUEUED_PROMPT_CONTINUING}: 该会话已有队列消息正在发送，请稍候。`);
    if (this.continuing.has(key))
      throw new Error(`${QUEUED_PROMPT_CONTINUING}: 该队列消息正在发送，请稍候。`);
    this.continuingSessions.add(sessionId);
    this.continuing.add(key);
    try {
      const queue = this.readQueue(sessionId);
      const item = queue.items.find((entry) => entry.id === itemId);
      if (!item) throw new Error(`${QUEUED_PROMPT_NOT_FOUND}: 队列消息不存在。`);
      if (queue.items[0]?.id !== itemId)
        throw new Error("队列按加入顺序发送，请先处理第一条消息。");
      const session = this.repository.getSession(sessionId);
      if (session) assertQueueEligibleSession(session);
      const view = this.toView(sessionId, item, session);
      this.assertContinuable(view);
      const requestId = randomUUID();
      const startedAt = new Date().toISOString();
      const dispatch = { requestId, state: "sending" as const, startedAt };
      this.replaceQueueItem(queue, { ...item, dispatch });
      // Claiming before send prevents an accepted run from being retried after a later
      // persistence failure or process exit.
      this.writeQueue(sessionId, queue);
      const automatic = this.automaticState(sessionId);
      automatic.ready = false;
      automatic.pauseReason = null;
      automatic.error = null;
      const generation = automatic.generation;
      let accepted: { runId: string };
      try {
        accepted = await this.runtime.send({
          sessionId,
          text: item.text,
          attachments: item.attachments,
          ...(item.temporaryInstruction ? { temporaryInstruction: item.temporaryInstruction } : {}),
        });
      } catch (sendError) {
        if (automatic.generation === generation) {
          automatic.pauseReason = "send_failed";
          automatic.error = sendError instanceof Error ? sendError.message : String(sendError);
        }
        try {
          const latest = this.readQueue(sessionId);
          const current = latest.items.find((entry) => entry.id === itemId);
          if (current?.dispatch?.requestId === requestId) {
            const { dispatch: _dispatch, ...restored } = current;
            this.replaceQueueItem(latest, restored);
            this.writeQueue(sessionId, latest);
          }
        } catch (resetError) {
          const sendMessage = sendError instanceof Error ? sendError.message : String(sendError);
          const resetMessage =
            resetError instanceof Error ? resetError.message : String(resetError);
          throw new Error(
            `${QUEUED_PROMPT_DISPATCH_PENDING}: ${sendMessage}；派发状态无法回退，为避免重复发送已禁止重试。${resetMessage}`,
          );
        }
        throw sendError;
      }
      this.acceptedDispatchRuns.set(key, accepted.runId);
      const acceptedAt = new Date().toISOString();
      let cleanupWarning: string | undefined;
      try {
        const acceptedQueue = this.readQueue(sessionId);
        const current = acceptedQueue.items.find((entry) => entry.id === itemId);
        if (current?.dispatch?.requestId !== requestId) throw new Error("队列派发关联已变化。");
        this.replaceQueueItem(acceptedQueue, {
          ...current,
          dispatch: {
            ...current.dispatch,
            state: "accepted",
            acceptedAt,
            runId: accepted.runId,
          },
        });
        this.writeQueue(sessionId, acceptedQueue);
        // A very short run can settle before runtime.send() returns. The accepted
        // receipt is removed here in that case; otherwise runSettled() owns cleanup.
        if (this.automaticState(sessionId).settledRunId === accepted.runId) {
          this.removeAcceptedHeadDispatch(sessionId, accepted.runId);
        }
      } catch (cause) {
        cleanupWarning = `任务已启动（${accepted.runId}），但持久派发凭据未能立即写入。该项在运行结算核对完成前保持锁定，不能再次发送；结算确认后会清理，重启恢复也会先核对运行结算。${cause instanceof Error ? cause.message : String(cause)}`;
        automatic.error = cleanupWarning;
      }
      return {
        itemId,
        runId: accepted.runId,
        dispatchId: requestId,
        ...(cleanupWarning ? { cleanupWarning } : {}),
      };
    } finally {
      this.continuing.delete(key);
      this.continuingSessions.delete(sessionId);
      this.notify(sessionId);
      this.schedule(sessionId);
    }
  }

  runStarted(sessionId: string, runId: string, kind?: "compaction"): void {
    if (this.closed) return;
    if (kind === "compaction" && !this.continuingSessions.has(sessionId)) return;
    const state = this.automaticState(sessionId);
    state.ready = false;
    state.pauseReason = null;
    state.error = null;
    state.generation += 1;
    state.runId = runId;
    this.notify(sessionId);
  }

  runSettled(input: {
    sessionId: string;
    runId: string;
    outcome: "completed" | "failed" | "interrupted";
  }): void {
    const receipt = this.prepareRunSettlement(input);
    this.commitRunSettlement(input, receipt);
  }

  prepareRunSettlement(input: {
    sessionId: string;
    runId: string;
    outcome: "completed" | "failed" | "interrupted";
  }): RunSettlementQueueReceipt {
    if (this.closed) return { acceptedRun: false, removedItemId: null };
    const queue = this.readQueue(input.sessionId);
    const acceptedHead = queue.items[0];
    let acceptedRunId: string | null = null;
    if (acceptedHead?.dispatch?.state === "accepted") {
      acceptedRunId = acceptedHead.dispatch.runId ?? null;
    } else if (acceptedHead?.dispatch?.state === "sending") {
      const inMemoryRunId = this.acceptedDispatchRuns.get(
        this.continuingKey(input.sessionId, acceptedHead.id),
      );
      if (inMemoryRunId === input.runId) acceptedRunId = inMemoryRunId;
    }
    const acceptedRun = acceptedRunId === input.runId;
    if (acceptedRun && acceptedHead) {
      this.writeQueue(input.sessionId, { ...queue, items: queue.items.slice(1) }, false);
    }
    return {
      acceptedRun,
      removedItemId: acceptedRun ? (acceptedHead?.id ?? null) : null,
    };
  }

  commitRunSettlement(
    input: {
      sessionId: string;
      runId: string;
      outcome: "completed" | "failed" | "interrupted";
    },
    receipt: RunSettlementQueueReceipt,
  ): void {
    if (this.closed) return;
    if (receipt.removedItemId)
      this.acceptedDispatchRuns.delete(this.continuingKey(input.sessionId, receipt.removedItemId));
    const state = this.automaticState(input.sessionId);
    if ((state.runId !== input.runId && !receipt.acceptedRun) || state.settledRunId === input.runId)
      return;
    state.runId = input.runId;
    state.settledRunId = input.runId;
    state.generation += 1;
    if (input.outcome === "failed" && !state.error)
      state.error = "当前任务未能正常完成，请检查运行记录后恢复队列。";
    // Stop also closes the short interval between completion and automatic dispatch.
    if (state.pauseReason !== "stopped" && state.pauseReason !== "editing") {
      state.ready = input.outcome === "completed";
      state.pauseReason =
        input.outcome === "completed"
          ? null
          : input.outcome === "interrupted"
            ? "stopped"
            : "failed";
    }
    this.notify(input.sessionId);
    this.schedule(input.sessionId);
  }

  recoverSettledDispatches(
    settlement: (runId: string) => {
      reconciliationState: "active" | "needs_reconciliation" | "settled";
    } | null,
  ): SettledQueueDispatchRecoverySummary {
    const summary: SettledQueueDispatchRecoverySummary = {
      recovered: 0,
      unresolved: 0,
    };
    const prefix = "chat.queue.";
    for (const setting of this.repository.listSettings(prefix)) {
      const sessionId = setting.key.slice(prefix.length);
      try {
        validateSessionId(sessionId);
        const queue = readStoredQueue(setting.value);
        const head = queue.items[0];
        if (head?.dispatch?.state !== "accepted" || !head.dispatch.runId) continue;
        if (settlement(head.dispatch.runId)?.reconciliationState !== "settled") {
          summary.unresolved += 1;
          continue;
        }
        this.removeAcceptedHeadDispatch(sessionId, head.dispatch.runId);
        summary.recovered += 1;
      } catch {
        summary.unresolved += 1;
      }
    }
    return summary;
  }

  runFailed(sessionId: string, runId: string, error: string): void {
    if (this.closed) return;
    const state = this.automatic.get(sessionId);
    if (state?.runId === runId) state.error = error;
  }

  pause(sessionId: string, reason: QueuedPromptPauseReason = "stopped"): void {
    if (this.closed) return;
    const state = this.automaticState(sessionId);
    state.ready = false;
    state.pauseReason = reason;
    state.generation += 1;
    this.notify(sessionId);
  }

  sessionChanged(sessionId: string): void {
    this.notify(sessionId);
    this.schedule(sessionId);
  }

  beginEdit(sessionId: string, itemId: string, ownerId = 0): string {
    validateSessionId(sessionId);
    validateItemId(itemId);
    if (this.closed) throw new Error("Application is shutting down.");
    const session = this.repository.getSession(sessionId);
    if (!session) throw new Error("会话不存在。");
    assertQueueEligibleSession(session);
    this.assertNotContinuing(sessionId, itemId);
    const item = this.readQueue(sessionId).items.find((entry) => entry.id === itemId);
    if (!item) throw new Error(`${QUEUED_PROMPT_NOT_FOUND}: 队列消息不存在。`);
    this.assertNotDispatched(sessionId, item);
    const editId = randomUUID();
    this.editHolds.set(editId, { sessionId, itemId, ownerId });
    this.notify(sessionId);
    return editId;
  }

  endEdit(sessionId: string, editId: string, abandon = false, ownerId = 0): void {
    validateSessionId(sessionId);
    validateItemId(editId);
    if (typeof abandon !== "boolean") throw new Error("队列编辑状态无效。");
    const hold = this.editHolds.get(editId);
    if (!hold) return;
    if (hold.sessionId !== sessionId || hold.ownerId !== ownerId)
      throw new Error("队列编辑凭据不匹配。");
    this.editHolds.delete(editId);
    if (abandon) this.pause(sessionId, "editing");
    this.notify(sessionId);
    this.schedule(sessionId);
  }

  abandonEdits(ownerId: number): void {
    for (const [editId, hold] of this.editHolds) {
      if (hold.ownerId !== ownerId) continue;
      this.editHolds.delete(editId);
      this.pause(hold.sessionId, "editing");
    }
  }

  forgetSession(sessionId: string): void {
    this.automatic.delete(sessionId);
    for (const [editId, hold] of this.editHolds)
      if (hold.sessionId === sessionId) this.editHolds.delete(editId);
    const prefix = `${sessionId}\u0000`;
    for (const key of this.acceptedDispatchRuns.keys())
      if (key.startsWith(prefix)) this.acceptedDispatchRuns.delete(key);
  }

  dispose(): void {
    this.closed = true;
    this.editHolds.clear();
    this.automatic.clear();
    this.acceptedDispatchRuns.clear();
  }

  private readonly continuing = new Set<string>();
  private readonly continuingSessions = new Set<string>();
  // Preserve the dispatch/run association until durable settlement, even if
  // writing the acceptance receipt failed after the runtime accepted the task.
  private readonly acceptedDispatchRuns = new Map<string, string>();
  private readonly automatic = new Map<string, AutomaticQueueState>();
  private readonly editHolds = new Map<string, QueueEditHold>();
  private readonly scheduled = new Set<string>();
  private closed = false;

  private automaticState(sessionId: string): AutomaticQueueState {
    let state = this.automatic.get(sessionId);
    if (!state) {
      state = { ready: false, pauseReason: "restarted", error: null, generation: 0 };
      this.automatic.set(sessionId, state);
    }
    return state;
  }

  private hasEditHold(sessionId: string): boolean {
    return [...this.editHolds.values()].some((hold) => hold.sessionId === sessionId);
  }

  private notify(sessionId: string): void {
    if (!this.closed) this.runtime.changed?.(sessionId);
  }

  private schedule(sessionId: string): void {
    if (this.closed || this.scheduled.has(sessionId)) return;
    this.scheduled.add(sessionId);
    queueMicrotask(() => {
      this.scheduled.delete(sessionId);
      void this.dispatchNext(sessionId);
    });
  }

  private async dispatchNext(sessionId: string): Promise<void> {
    const state = this.automatic.get(sessionId);
    if (this.closed) return;
    try {
      this.reconcileSettledHead(sessionId, state);
    } catch (cause) {
      if (!this.closed && state) {
        state.ready = false;
        state.pauseReason ??= "send_failed";
        state.error = cause instanceof Error ? cause.message : String(cause);
        this.notify(sessionId);
      }
      return;
    }
    if (
      !state?.ready ||
      this.continuingSessions.has(sessionId) ||
      this.hasEditHold(sessionId) ||
      this.runtime.isSessionBusy(sessionId)
    )
      return;
    const generation = state.generation;
    try {
      const head = this.list(sessionId)[0];
      if (!head?.canContinue) return;
      await this.continue(sessionId, head.id);
    } catch (cause) {
      if (!this.closed && state.generation === generation) {
        state.ready = false;
        state.pauseReason = "send_failed";
        state.error = cause instanceof Error ? cause.message : String(cause);
        this.notify(sessionId);
      }
    }
  }

  private continuingKey(sessionId: string, itemId: string): string {
    return `${sessionId}\u0000${itemId}`;
  }

  private reconcileSettledHead(sessionId: string, state: AutomaticQueueState | undefined): void {
    if (!state?.settledRunId) return;
    const head = this.readQueue(sessionId).items[0];
    if (!head?.dispatch) return;
    const key = this.continuingKey(sessionId, head.id);
    const acceptedRunId =
      head.dispatch.state === "accepted" ? head.dispatch.runId : this.acceptedDispatchRuns.get(key);
    if (!acceptedRunId || acceptedRunId !== state.settledRunId) return;
    this.removeAcceptedHeadDispatch(sessionId, acceptedRunId);
  }

  private removeAcceptedHeadDispatch(
    sessionId: string,
    expectedRunId: string,
  ): AcceptedQueueCleanup {
    const queue = this.readQueue(sessionId);
    const head = queue.items[0];
    if (!head?.dispatch) return "none";
    const key = this.continuingKey(sessionId, head.id);
    const persistedAccepted = head.dispatch.state === "accepted";
    const inMemoryAccepted =
      head.dispatch.state === "sending" && this.acceptedDispatchRuns.get(key) === expectedRunId;
    if (!persistedAccepted && !inMemoryAccepted) return "unresolved";
    if (persistedAccepted && head.dispatch.runId !== expectedRunId) return "unresolved";
    this.writeQueue(sessionId, { ...queue, items: queue.items.slice(1) }, false);
    this.acceptedDispatchRuns.delete(key);
    this.notify(sessionId);
    return "removed";
  }

  private assertNotContinuing(sessionId: string, itemId: string): void {
    if (this.continuing.has(this.continuingKey(sessionId, itemId)))
      throw new Error(`${QUEUED_PROMPT_CONTINUING}: 该队列消息正在发送，请稍候。`);
  }

  private assertNotDispatched(sessionId: string, item: StoredQueuedPromptItem): void {
    if (item.dispatch || this.acceptedDispatchRuns.has(this.continuingKey(sessionId, item.id)))
      throw new Error(
        `${QUEUED_PROMPT_DISPATCH_PENDING}: 该队列项已开始派发或派发结果尚未确认，不能编辑或再次发送。`,
      );
  }

  private assertContinuable(view: QueuedPromptView): void {
    if (view.continuationBlocker === "session_missing") throw new Error("会话不存在。");
    if (view.continuationBlocker === "session_archived")
      throw new Error("请先从设置中恢复已归档会话，再继续队列消息。");
    if (view.continuationBlocker === "session_busy")
      throw new Error("请等待当前任务完成或手动停止后，再继续队列消息。");
    if (view.continuationBlocker === "dispatch_pending")
      throw new Error(
        `${QUEUED_PROMPT_DISPATCH_PENDING}: 该项目已派发或派发结果尚未确认，禁止重试。若确认任务未启动，可删除该队列项。`,
      );
    if (view.continuationBlocker === "configuration_changed")
      throw new Error(
        `${QUEUED_PROMPT_CONFIGURATION_CHANGED}: 会话或智能体团队配置已变化。请删除该队列消息并在下次运行中重新添加。`,
      );
    if (view.continuationBlocker === "editing") throw new Error("请先保存或取消队列编辑。");
    if (view.continuationBlocker === "waiting_turn")
      throw new Error("队列按加入顺序发送，请先处理第一条消息。");
  }

  private readQueue(sessionId: string): StoredQueuedPromptQueue {
    return readStoredQueue(this.repository.getSetting(queuedPromptSettingKey(sessionId)));
  }

  private writeQueue(sessionId: string, queue: StoredQueuedPromptQueue, notify = true): void {
    if (!queue.items.length) {
      this.repository.removeSetting(queuedPromptSettingKey(sessionId));
      if (notify) this.notify(sessionId);
      return;
    }
    this.repository.setSetting(queuedPromptSettingKey(sessionId), queue);
    if (notify) this.notify(sessionId);
  }

  private replaceQueueItem(queue: StoredQueuedPromptQueue, next: StoredQueuedPromptItem): void {
    const index = queue.items.findIndex((item) => item.id === next.id);
    if (index < 0) throw new Error(`${QUEUED_PROMPT_NOT_FOUND}: 队列消息不存在。`);
    queue.items[index] = next;
  }

  private currentConfiguration(session: SessionView): QueuedPromptConfigurationSnapshot;
  private currentConfiguration(
    session: SessionView | null,
  ): QueuedPromptConfigurationSnapshot | null;
  private currentConfiguration(
    session: SessionView | null,
  ): QueuedPromptConfigurationSnapshot | null {
    if (!session) return null;
    const team =
      session.agentMode === "chat"
        ? ""
        : agentTeamConfigurationSignature(this.repository, session.id);
    return snapshotForSession(session, team);
  }

  private toView(
    sessionId: string,
    item: StoredQueuedPromptItem,
    session: SessionView | null,
    headId = item.id,
    current = this.currentConfiguration(session),
  ): QueuedPromptView {
    const changed = current ? changedConfigurationFields(item.snapshot, current) : [];
    const continuationBlocker =
      item.dispatch || this.acceptedDispatchRuns.has(this.continuingKey(sessionId, item.id))
        ? "dispatch_pending"
        : !session
          ? "session_missing"
          : session.archived
            ? "session_archived"
            : changed.length
              ? "configuration_changed"
              : this.hasEditHold(sessionId)
                ? "editing"
                : this.runtime.isSessionBusy(sessionId)
                  ? "session_busy"
                  : headId !== item.id
                    ? "waiting_turn"
                    : null;
    const automatic = this.automaticState(sessionId);
    return {
      id: item.id,
      sessionId,
      text: item.text,
      ...(item.temporaryInstruction ? { temporaryInstruction: item.temporaryInstruction } : {}),
      attachments: attachmentViews(item.attachments),
      snapshot: item.snapshot,
      changedConfigurationFields: changed,
      dispatchState: item.dispatch?.state ?? null,
      canContinue: continuationBlocker === null,
      continuationBlocker,
      automaticPauseReason: this.hasEditHold(sessionId)
        ? "editing"
        : this.runtime.isSessionBusy(sessionId) && automatic.pauseReason === "restarted"
          ? null
          : automatic.pauseReason,
      automaticError: automatic.error,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }
}
