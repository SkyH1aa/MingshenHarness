import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  MAX_CHAT_ATTACHMENT_BYTES,
  MAX_CHAT_ATTACHMENT_TOTAL_BYTES,
  MAX_CHAT_ATTACHMENTS,
} from "../../shared/attachments";
import {
  COMPOSER_DRAFT_CONFLICT_MESSAGE,
  type ComposerDraft,
  type SaveComposerDraftInput,
  validAttachmentBytes,
  validateComposerDraftAttachment,
  validateComposerDraftId,
  validateComposerDraftInput,
} from "../../shared/composer-draft";
import type {
  AgentMode,
  AgentPermissionAction,
  AgentPermissionMap,
  AgentProfileRole,
  AgentProfileView,
  AnthropicNoneBehavior,
  ChatAttachmentInput,
  ChatGroupView,
  ExtensionType,
  ExtensionView,
  FileChange,
  InputModality,
  McpServerView,
  McpToolSummary,
  McpTransport,
  MessagePart,
  ModelConfig,
  PermissionMode,
  ProviderAuthMode,
  ProviderKeySummary,
  ProviderProtocol,
  ProviderView,
  ScheduledTaskView,
  SessionExecutionMode,
  SessionMessage,
  SessionTodo,
  SessionView,
  TrajectoryEvent,
  TrajectoryHeaderCursor,
  TrajectoryHeaderPage,
  TrajectoryPayloadPage,
} from "../../shared/domain";
import {
  MODEL_CATALOG_PREFERENCES_KEY,
  normalizeModelCatalogPreferences,
} from "../../shared/model-catalog";
import {
  normalizePromptCachingSettings,
  type PromptCachingSettings,
  providerPromptCachingKey,
} from "../../shared/prompt-caching";
import { queuedPromptSettingKey } from "../../shared/queued-prompt";
import { sessionBuiltinCapabilitiesSettingKey } from "../../shared/session-builtin-capabilities";
import type {
  SessionCatalogDelta,
  SessionMessageAttachmentInput,
  SessionMessageAttachmentResult,
  SessionMessagePage,
  SessionMessagePageInput,
  SessionMessageTextInput,
  SessionMessageTextPage,
  SessionPage,
  SessionPageInput,
  SessionQuestionMarker,
} from "../../shared/session-catalog";
import type { ExecutionCheckpoint } from "../../shared/workbench";
import { closeInterruptedTurn } from "../chat/dsh/session";
import { forkHostContext, hostContextKey } from "../chat/host-context";
import { ToolDispatchOutbox } from "../chat/tool-dispatch-outbox";
import { warmStartupIndexes } from "./startup-index-warmup";
import { parseToolHistoryParts, readToolHistoryRows } from "./tool-history-reader";

type Row = Record<string, unknown>;
type StoredComposerDraft = Omit<
  SaveComposerDraftInput,
  "sessionId" | "baseRevision" | "addedAttachments"
>;

// Match the sidebar's lexical grouping; do not resolve junctions, worktrees or real paths.
function sessionWorkspaceKey(path: string | null): string {
  return path ? path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() : "__none__";
}

const MAX_WORKSPACE_ALIAS_BYTES = 16 * 1024 * 1024;
const MESSAGE_PAGE_MAX_BYTES = 2 * 1024 * 1024;
const MESSAGE_PAGE_DEFAULT_LIMIT = 60;
const MESSAGE_PAGE_MAX_LIMIT = 100;
const MESSAGE_TEXT_PAGE_CHARACTERS = 65_536;
const MAX_MESSAGE_ATTACHMENT_STORAGE_BYTES = 80 * 1024 * 1024;
const QUESTION_TITLE_MAX_BYTES = 16 * 1024;
const TOOL_HISTORY_BATCH_BYTES = 1024 * 1024;
const TOOL_HISTORY_ROW_BYTES = 64 * 1024 * 1024;
const TOOL_HISTORY_INLINE_BYTES = 128 * 1024;
const TOOL_HISTORY_METADATA_BYTES = 2 * 1024 * 1024;
const MEMORY_DIALOGUE_MAX_BYTES = 32 * 1024 * 1024;
const SUBAGENT_FINAL_MAX_CHARS = 1_000_000;
const SUBAGENT_FINAL_SCAN_MAX_BYTES = 8 * 1024 * 1024;
const SUBAGENT_FINAL_SCAN_MAX_MESSAGES = 512;
const SUBAGENT_FINAL_SCAN_MAX_PARTS = 1_024;

export interface AssistantFinalOutput {
  output: string;
  messageId: string | null;
  seq: number | null;
  truncated: boolean;
  scanLimited: boolean;
  unscannedSeq: number | null;
}

export interface ToolHistoryEvent {
  seq: number;
  createdAt: string;
  type: "tool_call" | "tool_result";
  callId: string;
  name?: string;
  arguments?: string;
  isError?: boolean;
  effect?: string;
}

interface ToolHistoryBatch {
  events: ToolHistoryEvent[];
  lastSeq: number;
  exhausted: boolean;
}

export interface CompactionWatch {
  sessionId: string;
  token: string;
  revision: number;
  dataVersion: number;
}

export interface SessionMessageRevision {
  revision: number;
  rewriteRevision: number;
  dataVersion: number;
}

export interface SessionHistoryRevision {
  epoch: string;
  revision: number;
  rewriteRevision: number;
}

export interface CompactionHistoryPage {
  messages: SessionMessage[];
  hasMore: boolean;
  bytes: number;
}

export interface CompactionRecentHistoryPage extends CompactionHistoryPage {
  blockedBySize: boolean;
}

export type SessionMemoryMetadata = Pick<
  SessionView,
  "id" | "workspacePath" | "parentSessionId" | "status"
>;

export interface ReviewSummaryBatchInput {
  beforeSeq: number | null;
  maxMessages: number;
  maxSourceBytes: number;
  maxSummaryCount: number;
  maxSummaryBytes: number;
  latestOnly: boolean;
}

export interface ReviewSummaryBatch {
  summaries: Array<{ runId: string; fileChanges: FileChange[] }>;
  nextBeforeSeq: number | null;
  exhausted: boolean;
  truncated: boolean;
  scannedMessages: number;
  scannedBytes: number;
  summaryBytes: number;
}

export interface AutoDriveHistory {
  messages: Array<{ role: "user" | "assistant"; text: string | null }>;
  hasEarlier: boolean;
}

export interface SessionInheritanceCandidate {
  id: string;
  workspacePath: string | null;
  providerId: string | null;
  modelId: string | null;
}

const composerDraftKey = (sessionId: string) => `composer.draft.${sessionId}`;
const chatNetworkEnabledKey = (sessionId: string) => `chat.network.enabled.${sessionId}`;
const composerAttachmentPrefix = (sessionId: string) => `composer.draft-attachment.${sessionId}.`;
const composerAttachmentKey = (sessionId: string, id: string) =>
  `${composerAttachmentPrefix(sessionId)}${id}`;

interface ModelRecordInput {
  providerId: string;
  modelId: string;
  displayName: string;
  contextWindow: number;
  maxOutputTokens: number;
  inputModalities: InputModality[];
  outputModalities: InputModality[];
  toolCalls: boolean;
  parallelToolCalls: boolean;
  reasoningLevels: string[];
  anthropicNoneBehavior: AnthropicNoneBehavior;
}

interface SessionRecordInput {
  title: string;
  parentSessionId?: string | null;
  forkedFromMessageId?: string | null;
  agentMode?: AgentMode;
  chatGroupId?: string | null;
  providerId: string | null;
  modelId: string | null;
  agentProfileId: string;
  workspacePath: string | null;
  systemPrompt: string;
  reasoningLevel: string | null;
  permissionMode: PermissionMode;
  executionMode: SessionExecutionMode;
  patchOnly: boolean;
}

export interface ImportedSessionInput {
  title: string;
  agentMode: "code" | "work";
  providerId: string;
  modelId: string;
  workspacePath: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  archived?: boolean;
  messages: Array<{ role: "user" | "assistant"; text: string; createdAt?: string | null }>;
  provenance: {
    source: string;
    sourceId: string;
    digest: string;
    origin: string;
    warnings: string[];
  };
}

interface SessionRecordUpdate {
  title?: string | undefined;
  agentMode?: AgentMode | undefined;
  chatGroupId?: string | null | undefined;
  providerId?: string | undefined;
  modelId?: string | undefined;
  agentProfileId?: string | undefined;
  workspacePath?: string | null | undefined;
  systemPrompt?: string | undefined;
  reasoningLevel?: string | null | undefined;
  permissionMode?: PermissionMode | undefined;
  executionMode?: SessionExecutionMode | undefined;
  patchOnly?: boolean | undefined;
  archived?: boolean | undefined;
  pinned?: boolean | undefined;
  status?: SessionView["status"] | undefined;
}

interface McpServerRecordInput {
  id?: string | undefined;
  name: string;
  description: string;
  transport: McpTransport;
  command: string;
  args: string[];
  cwd: string;
  url: string;
  timeoutMs: number;
  enabled: boolean;
  builtin: boolean;
  headerKeys: string[];
  envKeys: string[];
  secretRef: string | null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function asAgentMode(value: unknown): AgentMode {
  return value === "work" || value === "chat" ? value : "code";
}

function asApplicableAgentModes(value: unknown): Array<Exclude<AgentMode, "chat">> {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      parsed = null;
    }
  }
  if (!Array.isArray(parsed)) return ["code", "work"];
  const modes = parsed.filter(
    (item): item is "code" | "work" => item === "code" || item === "work",
  );
  return modes.length ? [...new Set(modes)] : ["code", "work"];
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function asBoolean(value: unknown): boolean {
  return asNumber(value) === 1;
}

function parseTrajectoryPayload(value: unknown): unknown {
  try {
    return JSON.parse(asString(value));
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseStringArray(value: unknown): string[] {
  if (typeof value !== "string") {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function parseModalities(value: unknown): InputModality[] {
  return parseStringArray(value).filter(
    (item): item is InputModality =>
      item === "text" ||
      item === "image" ||
      item === "audio" ||
      item === "video" ||
      item === "file",
  );
}

function normalizeLegacyStoredAttachment(part: unknown, index: number): MessagePart | null {
  if (!part || typeof part !== "object" || Array.isArray(part)) return null;
  const source = part as Record<string, unknown>;
  if (source.type !== "attachment" || !source.attachment || typeof source.attachment !== "object")
    return null;
  const raw = source.attachment as Record<string, unknown>;
  const data =
    typeof raw.dataUrl === "string" && raw.dataUrl
      ? raw.dataUrl
      : typeof raw.data === "string"
        ? raw.data
        : "";
  const match =
    /^data:([^;,]+);base64,([a-z0-9+/]*={0,2})$/i.exec(data) ??
    /^([^;,]+);base64,([a-z0-9+/]*={0,2})$/i.exec(data);
  const payloadMimeType = match?.[1]?.trim().toLowerCase();
  const base64 = match?.[2];
  const kind = raw.kind;
  if (
    !payloadMimeType ||
    !/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(payloadMimeType) ||
    typeof base64 !== "string" ||
    base64.length === 0 ||
    base64.length % 4 !== 0 ||
    (kind !== "image" && kind !== "audio" && kind !== "video" && kind !== "file")
  )
    return null;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const size = (base64.length / 4) * 3 - padding;
  const dataUrl = `data:${payloadMimeType};base64,${base64}`;
  if (
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > MAX_CHAT_ATTACHMENT_BYTES ||
    !validAttachmentBytes(dataUrl, size)
  )
    return null;
  const extension: Record<string, string> = {
    "application/pdf": "pdf",
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
    "image/bmp": "bmp",
    "image/gif": "gif",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/tiff": "tif",
    "image/webp": "webp",
    "video/mp4": "mp4",
  };
  const existingName = typeof raw.name === "string" ? raw.name.trim() : "";
  const name = existingName || `attachment-${index + 1}.${extension[payloadMimeType] ?? "bin"}`;
  if (name.length > 255) return null;
  const { data: _legacyData, ...storedAttachment } = raw;
  return {
    type: "attachment",
    ...(Number.isSafeInteger(source.storedPartIndex) && (source.storedPartIndex as number) >= 0
      ? { storedPartIndex: source.storedPartIndex as number }
      : {}),
    attachment: {
      ...(storedAttachment as unknown as ChatAttachmentInput),
      name,
      mimeType: payloadMimeType,
      size,
      kind,
      dataUrl,
    },
  };
}

function parseSerializedAttachmentMessage(value: unknown): MessagePart[] | null {
  if (typeof value !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 1_024) return null;
  const parts: MessagePart[] = [];
  let hasAttachment = false;
  let hasTextPart = false;
  for (const [index, part] of parsed.entries()) {
    if (
      part &&
      typeof part === "object" &&
      !Array.isArray(part) &&
      (part as Record<string, unknown>).type === "text" &&
      typeof (part as Record<string, unknown>).text === "string"
    ) {
      parts.push(part as MessagePart);
      hasTextPart = true;
      continue;
    }
    const attachment = normalizeLegacyStoredAttachment(part, index);
    if (!attachment) return null;
    parts.push(attachment);
    hasAttachment = true;
  }
  return hasAttachment && hasTextPart ? parts : null;
}

function parseMessageParts(value: unknown): MessagePart[] {
  if (typeof value !== "string") {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    if (
      parsed.length === 1 &&
      parsed[0] &&
      typeof parsed[0] === "object" &&
      !Array.isArray(parsed[0]) &&
      (parsed[0] as Record<string, unknown>).type === "text"
    ) {
      const nested = parseSerializedAttachmentMessage((parsed[0] as Record<string, unknown>).text);
      if (nested) return nested;
    }
    return parsed.map(
      (part, index) => normalizeLegacyStoredAttachment(part, index) ?? (part as MessagePart),
    );
  } catch {
    return [];
  }
}

function projectMessagePageParts(parts: MessagePart[]): MessagePart[] {
  return parts.map((part, index) => {
    if (part.type !== "attachment") return part;
    const attachment = { ...part.attachment, dataUrl: "" };
    delete attachment.extractedContent;
    delete attachment.documentPageImages;
    return { type: "attachment", storedPartIndex: index, attachment };
  });
}

function mapStoredMessage(row: Row): SessionMessage {
  return {
    id: asString(row.id),
    sessionId: asString(row.session_id),
    seq: asNumber(row.seq),
    role: asString(row.role) as SessionMessage["role"],
    parts: parseMessageParts(row.parts_json),
    createdAt: asString(row.created_at),
  };
}

function mapSessionMemoryMetadata(row: Row): SessionMemoryMetadata {
  return {
    id: asString(row.id),
    workspacePath: asNullableString(row.workspace_path),
    parentSessionId: asNullableString(row.parent_session_id),
    status: asString(row.status) as SessionView["status"],
  };
}

function parseAgentPermissions(value: unknown): AgentPermissionMap {
  if (typeof value !== "string") {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        (entry): entry is [string, AgentPermissionAction] =>
          entry[1] === "allow" || entry[1] === "ask" || entry[1] === "deny",
      ),
    );
  } catch {
    return {};
  }
}

function parseMcpTools(value: unknown): McpToolSummary[] {
  if (typeof value !== "string") {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed
          .filter((item): item is Record<string, unknown> =>
            Boolean(item && typeof item === "object"),
          )
          .map((item) => ({
            name: asString(item.name),
            title: asString(item.title),
            description: asString(item.description),
            readOnly: Boolean(item.readOnly),
            parameters:
              item.parameters && typeof item.parameters === "object"
                ? (item.parameters as Record<string, unknown>)
                : { type: "object", additionalProperties: true },
            ...(item.outputSchema &&
            typeof item.outputSchema === "object" &&
            !Array.isArray(item.outputSchema)
              ? { outputSchema: item.outputSchema as Record<string, unknown> }
              : {}),
          }))
          .filter((item) => item.name)
      : [];
  } catch {
    return [];
  }
}

function settingsPrefixFilter(prefix: string): { clause: string; args: string[] } {
  // Dotted namespaces occupy one contiguous BINARY key range ('.' immediately precedes '/').
  return prefix.endsWith(".")
    ? { clause: "key >= ? and key < ?", args: [prefix, `${prefix.slice(0, -1)}/`] }
    : { clause: "instr(key, ?) = 1", args: [prefix] };
}

export class Repository {
  readonly usageDashboard: UsageDashboardStore;
  readonly toolDispatch: ToolDispatchOutbox;
  private toolHistoryCacheReady = false;
  private historyRevisionReady = false;
  private toolHistoryCacheWrites = 0;
  private readonly activeHistoryImports = new Set<string>();
  private readonly importedPlainPrefixes = new Map<
    string,
    { throughSeq: number; throughId: string; rewriteRevision: number; dataVersion: number }
  >();

  constructor(private readonly database: DatabaseSync) {
    this.usageDashboard = new UsageDashboardStore(database);
    this.toolDispatch = new ToolDispatchOutbox(database);
    // Pending imports are committed in small batches, but are invisible until finalized.
    this.database.exec(`create table if not exists history_import_pending_v1 (
      session_id text primary key references sessions(id) on delete cascade
    )`);
  }

  warmStartupIndexes(): void {
    warmStartupIndexes(this.database);
  }

  private settingsRows(prefix: string): Row[] {
    const { clause, args } = settingsPrefixFilter(prefix);
    return this.database
      .prepare(`select key, value_json from app_settings where ${clause} order by key`)
      .all(...args) as Row[];
  }

  listSettings(prefix: string): Array<{ key: string; value: unknown }> {
    return this.settingsRows(prefix).flatMap((row) => {
      try {
        return [{ key: asString(row.key), value: JSON.parse(asString(row.value_json)) as unknown }];
      } catch {
        return [];
      }
    });
  }

  /** Security-sensitive callers must see malformed rows instead of silently dropping them. */
  listSettingsIncludingInvalid(prefix: string): Array<{
    key: string;
    value: unknown;
    invalid: boolean;
  }> {
    return this.settingsRows(prefix).map((row) => {
      const key = asString(row.key);
      try {
        return { key, value: JSON.parse(asString(row.value_json)) as unknown, invalid: false };
      } catch {
        return { key, value: null, invalid: true };
      }
    });
  }

  recoverInterruptedRuns(protectedSessionIds: ReadonlySet<string> = new Set()): void {
    const interruptedSessions = this.database
      .prepare("select id from sessions where status in ('running', 'waiting_approval')")
      .all() as Row[];
    for (const row of interruptedSessions) {
      const sessionId = asString(row.id);
      if (protectedSessionIds.has(sessionId)) continue;
      this.database
        .prepare("update sessions set status = 'interrupted' where id = ?")
        .run(sessionId);
    }
    const queuedRows = this.database
      .prepare("select key from app_settings where key like 'workbench.queued.%'")
      .all() as Row[];
    for (const row of queuedRows) {
      const key = asString(row.key);
      if ([...protectedSessionIds].some((sessionId) => key.endsWith(sessionId))) continue;
      this.database.prepare("delete from app_settings where key = ?").run(key);
    }
    const rows = this.database
      .prepare("select key, value_json from app_settings where key like 'workbench.checkpoint.%'")
      .all() as Row[];
    for (const row of rows) {
      const key = asString(row.key);
      if ([...protectedSessionIds].some((sessionId) => key.endsWith(sessionId))) continue;
      try {
        const checkpoint = JSON.parse(asString(row.value_json)) as ExecutionCheckpoint;
        if (checkpoint.state !== "running") continue;
        checkpoint.state = "interrupted";
        checkpoint.updatedAt = new Date().toISOString();
        const sessionId = key.slice("workbench.checkpoint.".length);
        if (
          checkpoint.agentLoop?.engine === "dsh" &&
          checkpoint.agentLoop.phase !== "turn/end" &&
          this.getSession(sessionId)?.agentMode !== "chat"
        ) {
          closeInterruptedTurn(this, sessionId, checkpoint);
        } else this.setSetting(key, checkpoint);
      } catch {
        /* Leave invalid historical metadata available for diagnostics. */
      }
    }
  }

  listMcpServers(): McpServerView[] {
    const rows = this.database
      .prepare("select * from mcp_servers order by builtin desc, name asc")
      .all() as Row[];
    return rows.map((row) => this.mapMcpServer(row));
  }

  getMcpServer(id: string): McpServerView | null {
    const row = this.database.prepare("select * from mcp_servers where id = ?").get(id) as
      | Row
      | undefined;
    return row ? this.mapMcpServer(row) : null;
  }

  getMcpServerSecretRef(id: string): string | null {
    const row = this.database.prepare("select secret_ref from mcp_servers where id = ?").get(id) as
      | { secret_ref: string | null }
      | undefined;
    return row?.secret_ref ?? null;
  }

  updateMcpServerSecretRef(id: string, secretRef: string | null): void {
    this.database
      .prepare("update mcp_servers set secret_ref = ?, updated_at = ? where id = ?")
      .run(secretRef, new Date().toISOString(), id);
  }

  insertMcpServer(input: McpServerRecordInput): McpServerView {
    const id = input.id ?? randomUUID();
    const now = new Date().toISOString();
    this.database
      .prepare(
        `insert into mcp_servers (
          id, name, description, transport, command, args_json, url, enabled,
          cwd, timeout_ms, builtin, header_keys_json, env_keys_json, secret_ref, status, tools_json,
          last_error, last_connected_at, created_at, updated_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'disconnected', '[]', null, null, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.description,
        input.transport,
        input.command,
        JSON.stringify(input.args),
        input.url,
        input.enabled ? 1 : 0,
        input.cwd,
        input.timeoutMs,
        input.builtin ? 1 : 0,
        JSON.stringify(input.headerKeys),
        JSON.stringify(input.envKeys),
        input.secretRef,
        now,
        now,
      );
    const server = this.getMcpServer(id);
    if (!server) {
      throw new Error("MCP server insert failed.");
    }
    return server;
  }

  updateMcpServer(id: string, input: McpServerRecordInput): McpServerView {
    const now = new Date().toISOString();
    this.database
      .prepare(
        `update mcp_servers
         set name = ?, description = ?, transport = ?, command = ?, args_json = ?,
             url = ?, enabled = ?, cwd = ?, timeout_ms = ?, header_keys_json = ?, env_keys_json = ?,
             secret_ref = ?, status = 'disconnected', tools_json = '[]',
             last_error = null, updated_at = ?
         where id = ?`,
      )
      .run(
        input.name,
        input.description,
        input.transport,
        input.command,
        JSON.stringify(input.args),
        input.url,
        input.enabled ? 1 : 0,
        input.cwd,
        input.timeoutMs,
        JSON.stringify(input.headerKeys),
        JSON.stringify(input.envKeys),
        input.secretRef,
        now,
        id,
      );
    const server = this.getMcpServer(id);
    if (!server) {
      throw new Error("MCP server 不存在。");
    }
    return server;
  }

  updateMcpServerStatus(
    id: string,
    input: {
      status: McpServerView["status"];
      tools?: McpToolSummary[];
      error?: string | null;
    },
  ): void {
    const now = new Date().toISOString();
    this.database
      .prepare(
        `update mcp_servers
         set status = ?, tools_json = coalesce(?, tools_json), last_error = ?,
             last_connected_at = case when ? = 'connected' then ? else last_connected_at end,
             updated_at = ?
         where id = ?`,
      )
      .run(
        input.status,
        input.tools ? JSON.stringify(input.tools) : null,
        input.error ?? null,
        input.status,
        now,
        now,
        id,
      );
  }

  removeMcpServer(id: string): string | null {
    const server = this.getMcpServer(id);
    if (!server || server.builtin) {
      return null;
    }
    const secretRef = this.getMcpServerSecretRef(id);
    this.database.prepare("delete from mcp_servers where id = ?").run(id);
    return secretRef;
  }

  listProviders(): ProviderView[] {
    const rows = this.database
      .prepare("select * from providers order by created_at asc")
      .all() as Row[];

    return rows.map((row) => this.mapProvider(row));
  }

  getSetting(key: string): unknown | null {
    const row = this.database
      .prepare("select value_json from app_settings where key = ?")
      .get(key) as { value_json: string } | undefined;
    if (!row) {
      return null;
    }
    try {
      return JSON.parse(row.value_json) as unknown;
    } catch {
      return null;
    }
  }

  hasSetting(key: string): boolean {
    return this.database.prepare("select 1 from app_settings where key = ?").get(key) !== undefined;
  }

  setSetting(key: string, value: unknown): void {
    const statement = this.database.prepare(
      `insert into app_settings (key, value_json, updated_at)
       values (?, ?, ?)
       on conflict(key) do update set
         value_json = excluded.value_json,
         updated_at = excluded.updated_at`,
    );
    const serialized = JSON.stringify(value);
    let delayMs = 25;
    for (let attempt = 0; ; attempt += 1) {
      try {
        statement.run(key, serialized, new Date().toISOString());
        return;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const retryable =
          /database is locked|database table is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(message);
        if (!retryable || attempt >= 20) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
        delayMs = Math.min(delayMs * 2, 250);
      }
    }
  }

  removeSetting(key: string): void {
    this.database.prepare("delete from app_settings where key = ?").run(key);
  }

  ownsDatabase(database: DatabaseSync): boolean {
    return this.database === database;
  }

  runInSavepoint<T>(operation: () => T): T {
    this.database.exec("savepoint mh_atomic_operation");
    try {
      const result = operation();
      this.database.exec("release mh_atomic_operation");
      return result;
    } catch (error) {
      this.database.exec("rollback to mh_atomic_operation; release mh_atomic_operation");
      throw error;
    }
  }

  private removeSettingsWithPrefix(prefix: string): void {
    const { clause, args } = settingsPrefixFilter(prefix);
    this.database.prepare(`delete from app_settings where ${clause}`).run(...args);
  }

  private copyBuiltinCapabilitySelection(sourceSessionId: string, targetSessionId: string): void {
    const sourceKey = sessionBuiltinCapabilitiesSettingKey(sourceSessionId);
    const selected = this.getSetting(sourceKey);
    if (selected === null) return;
    this.setSetting(sessionBuiltinCapabilitiesSettingKey(targetSessionId), selected);
  }

  private composerDraftMetadata(sessionId: string): StoredComposerDraft | null {
    const stored = this.getSetting(composerDraftKey(sessionId));
    if (stored === null) {
      if (
        this.database
          .prepare("select 1 from app_settings where key = ?")
          .get(composerDraftKey(sessionId))
      )
        throw new Error("Saved composer draft could not be read.");
      return null;
    }
    const input = { ...(stored as StoredComposerDraft), sessionId };
    validateComposerDraftInput(input);
    return {
      revision: input.revision,
      text: input.text,
      formatted: input.formatted,
      attachmentIds: input.attachmentIds,
      notificationDraftIds: input.notificationDraftIds,
    };
  }

  getComposerDraft(sessionId: string): ComposerDraft | null {
    validateComposerDraftId(sessionId);
    if (!this.getSession(sessionId)) return null;
    const stored = this.composerDraftMetadata(sessionId);
    if (!stored) return null;
    return {
      sessionId,
      revision: stored.revision,
      text: stored.text,
      formatted: stored.formatted,
      notificationDraftIds: stored.notificationDraftIds,
      attachments: stored.attachmentIds.map((id) => {
        const attachment = validateComposerDraftAttachment(
          this.getSetting(
            composerAttachmentKey(sessionId, id),
          ) as ComposerDraft["attachments"][number],
        );
        if (attachment.id !== id) throw new Error("Invalid saved composer attachment.");
        return attachment;
      }),
    };
  }

  hasComposerDraft(sessionId: string): boolean {
    try {
      const stored = this.composerDraftMetadata(sessionId);
      if (stored && (stored.text.length || stored.attachmentIds.length)) return true;
      const key = "desktop.notificationReplyDraft";
      const pending = this.getSetting(key);
      if (pending === null)
        return Boolean(this.database.prepare("select 1 from app_settings where key = ?").get(key));
      for (const value of Array.isArray(pending) ? pending : [pending]) {
        if (!value || typeof value !== "object" || Array.isArray(value)) return true;
        const draft = value as Record<string, unknown>;
        if (typeof draft.sessionId !== "string" || typeof draft.text !== "string") return true;
        if (draft.sessionId === sessionId && draft.text.length) return true;
      }
      return false;
    } catch {
      // Retention must preserve damaged records for recovery rather than erase their session.
      return true;
    }
  }

  saveComposerDraft(input: SaveComposerDraftInput): void {
    validateComposerDraftInput(input);
    const additions = (input.addedAttachments ?? []).map(validateComposerDraftAttachment);
    const addedIds = new Set(additions.map((attachment) => attachment.id));
    const keptIds = new Set(input.attachmentIds);
    if (
      addedIds.size !== additions.length ||
      additions.some((attachment) => !keptIds.has(attachment.id))
    )
      throw new Error("Invalid composer draft attachment references.");
    if (input.attachmentIds.length > MAX_CHAT_ATTACHMENTS)
      throw new Error(`草稿最多保留 ${MAX_CHAT_ATTACHMENTS} 个附件。`);
    this.database.exec("savepoint save_composer_draft");
    try {
      if (!this.getSession(input.sessionId)) throw new Error("会话不存在。");
      const previous = this.composerDraftMetadata(input.sessionId);
      if (input.baseRevision !== undefined && input.baseRevision !== (previous?.revision ?? null))
        throw new Error(COMPOSER_DRAFT_CONFLICT_MESSAGE);
      const additionsById = new Map(additions.map((attachment) => [attachment.id, attachment]));
      let attachmentBytes = 0;
      for (const id of input.attachmentIds) {
        const added = additionsById.get(id);
        if (added) {
          attachmentBytes += added.size;
          continue;
        }
        const stored = this.getSetting(composerAttachmentKey(input.sessionId, id)) as {
          size?: unknown;
        } | null;
        if (!stored) throw new Error("Saved composer attachment is missing.");
        if (
          !Number.isSafeInteger(stored.size) ||
          (stored.size as number) < 0 ||
          (stored.size as number) > MAX_CHAT_ATTACHMENT_BYTES
        )
          throw new Error("Saved composer attachment size is invalid.");
        attachmentBytes += stored.size as number;
      }
      if (attachmentBytes > MAX_CHAT_ATTACHMENT_TOTAL_BYTES)
        throw new Error("草稿附件总大小不能超过 50 MiB。");
      for (const attachment of additions)
        this.setSetting(composerAttachmentKey(input.sessionId, attachment.id), attachment);
      if (input.text.length || input.attachmentIds.length || input.notificationDraftIds.length)
        this.setSetting(composerDraftKey(input.sessionId), {
          revision: input.revision,
          text: input.text,
          formatted: input.formatted,
          attachmentIds: input.attachmentIds,
          notificationDraftIds: input.notificationDraftIds,
        } satisfies StoredComposerDraft);
      else this.removeSetting(composerDraftKey(input.sessionId));
      for (const id of previous?.attachmentIds ?? [])
        if (!keptIds.has(id)) this.removeSetting(composerAttachmentKey(input.sessionId, id));
      this.database.exec("release save_composer_draft");
    } catch (error) {
      this.database.exec("rollback to save_composer_draft; release save_composer_draft");
      throw error;
    }
  }

  clearComposerDraft(sessionId: string, revision: string): boolean {
    validateComposerDraftId(sessionId);
    validateComposerDraftId(revision);
    this.database.exec("savepoint clear_composer_draft");
    try {
      const current = this.composerDraftMetadata(sessionId);
      const matches = Boolean(current?.revision === revision && this.getSession(sessionId));
      if (matches && current)
        this.saveComposerDraft({
          sessionId,
          baseRevision: revision,
          revision,
          text: "",
          formatted: false,
          attachmentIds: [],
          notificationDraftIds: current.notificationDraftIds,
        });
      this.database.exec("release clear_composer_draft");
      return matches;
    } catch (error) {
      this.database.exec("rollback to clear_composer_draft; release clear_composer_draft");
      throw error;
    }
  }

  listAgentProfiles(): AgentProfileView[] {
    const rows = this.database
      .prepare("select * from agent_profiles order by builtin desc, role asc, name asc")
      .all() as Row[];
    return rows.map((row) => this.mapAgentProfile(row));
  }

  getAgentProfile(id: string): AgentProfileView | null {
    const row = this.database.prepare("select * from agent_profiles where id = ?").get(id) as
      | Row
      | undefined;
    return row ? this.mapAgentProfile(row) : null;
  }

  saveAgentProfile(input: {
    id?: string;
    name: string;
    description: string;
    role: AgentProfileRole;
    instructions: string;
    modelId: string | null;
    readOnly: boolean;
    enabled: boolean;
    hidden?: boolean;
    sourcePath?: string | null;
    contentHash?: string | null;
    permissions?: AgentPermissionMap;
    toolAllowlist?: string[];
    temperature?: number | null;
    topP?: number | null;
    maxSteps?: number | null;
    color?: string | null;
    applicableModes?: Array<Exclude<AgentMode, "chat">>;
    builtin?: boolean;
  }): AgentProfileView {
    const now = new Date().toISOString();
    const id = input.id ?? randomUUID();
    const existing = input.id ? this.getAgentProfile(input.id) : null;
    const values = [
      input.name,
      input.description,
      input.role,
      input.instructions,
      input.modelId,
      input.readOnly ? 1 : 0,
      input.enabled ? 1 : 0,
      input.hidden ? 1 : 0,
      input.sourcePath?.trim() || null,
      input.contentHash?.trim() || null,
      JSON.stringify(input.permissions ?? {}),
      JSON.stringify(input.toolAllowlist ?? []),
      input.temperature ?? null,
      input.topP ?? null,
      input.maxSteps ?? null,
      input.color?.trim() || null,
      JSON.stringify(input.applicableModes ?? ["code", "work"]),
      now,
    ] as const;
    if (existing?.builtin) {
      this.database
        .prepare(
          `update agent_profiles set
            name = ?, description = ?, role = ?, instructions = ?, model_id = ?,
            read_only = ?, enabled = ?, hidden = ?, source_path = ?, content_hash = ?,
            permissions_json = ?, tool_allowlist_json = ?, temperature = ?, top_p = ?,
            max_steps = ?, color = ?, applicable_modes_json = ?, updated_at = ?
           where id = ?`,
        )
        .run(...values, id);
    } else {
      this.database
        .prepare(
          `insert into agent_profiles (
            id, name, description, role, instructions, model_id, read_only,
            builtin, enabled, hidden, source_path, content_hash, permissions_json,
            tool_allowlist_json, temperature, top_p, max_steps, color,
            applicable_modes_json, created_at, updated_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(id) do update set
            name = excluded.name,
            description = excluded.description,
            role = excluded.role,
            instructions = excluded.instructions,
            model_id = excluded.model_id,
            read_only = excluded.read_only,
            enabled = excluded.enabled,
            hidden = excluded.hidden,
            source_path = excluded.source_path,
            content_hash = excluded.content_hash,
            permissions_json = excluded.permissions_json,
            tool_allowlist_json = excluded.tool_allowlist_json,
            temperature = excluded.temperature,
            top_p = excluded.top_p,
            max_steps = excluded.max_steps,
            color = excluded.color,
            applicable_modes_json = excluded.applicable_modes_json,
            updated_at = excluded.updated_at`,
        )
        .run(id, ...values.slice(0, 6), input.builtin ? 1 : 0, ...values.slice(6), now);
    }
    const profile = this.getAgentProfile(id);
    if (!profile) {
      throw new Error("Agent 配置写入失败。");
    }
    return profile;
  }

  findAgentProfileBySource(sourcePath: string): AgentProfileView | null {
    const row = this.database
      .prepare("select * from agent_profiles where source_path = ?")
      .get(sourcePath) as Row | undefined;
    return row ? this.mapAgentProfile(row) : null;
  }

  removeAgentProfile(id: string): void {
    const profile = this.getAgentProfile(id);
    if (!profile) {
      return;
    }
    if (profile.builtin) {
      throw new Error("内置 Agent 配置不能删除。");
    }
    this.database.prepare("delete from agent_profiles where id = ?").run(id);
  }

  isProjectTrusted(path: string): boolean {
    const row = this.database
      .prepare("select trusted from project_trust where path = ?")
      .get(path) as { trusted: number } | undefined;
    return row ? asBoolean(row.trusted) : false;
  }

  setProjectTrusted(path: string, trusted: boolean): void {
    this.database
      .prepare(
        `insert into project_trust (path, trusted, updated_at)
         values (?, ?, ?)
         on conflict(path) do update set
           trusted = excluded.trusted,
           updated_at = excluded.updated_at`,
      )
      .run(path, trusted ? 1 : 0, new Date().toISOString());
  }

  listSessionTodos(sessionId: string): SessionTodo[] {
    const rows = this.database
      .prepare(
        `select * from session_todos
         where session_id = ?
         order by
           case priority when 'high' then 0 when 'medium' then 1 else 2 end,
           updated_at asc`,
      )
      .all(sessionId) as Row[];
    return rows.map((row) => ({
      id: asString(row.id),
      content: asString(row.content),
      status: asString(row.status) as SessionTodo["status"],
      priority: asString(row.priority) as SessionTodo["priority"],
      updatedAt: asString(row.updated_at),
    }));
  }

  replaceSessionTodos(
    sessionId: string,
    todos: SessionTodo[],
    planMetadata?: unknown,
  ): SessionTodo[] {
    this.database.exec("savepoint replace_session_todos");
    try {
      this.database.prepare("delete from session_todos where session_id = ?").run(sessionId);
      const updatedAt = new Date().toISOString();
      const insert = this.database.prepare(
        `insert into session_todos (
          session_id, id, content, status, priority, updated_at
        ) values (?, ?, ?, ?, ?, ?)`,
      );
      for (const todo of todos) {
        insert.run(
          sessionId,
          todo.id || randomUUID(),
          todo.content,
          todo.status,
          todo.priority,
          updatedAt,
        );
      }
      if (planMetadata !== undefined) this.setSetting(`workbench.plan.${sessionId}`, planMetadata);
      this.database.exec("release replace_session_todos");
    } catch (error) {
      this.database.exec("rollback to replace_session_todos; release replace_session_todos");
      throw error;
    }
    return this.listSessionTodos(sessionId);
  }

  listChildSessions(parentSessionId: string): SessionView[] {
    const rows = this.database
      .prepare("select * from sessions where parent_session_id = ? order by created_at asc")
      .all(parentSessionId) as Row[];
    return rows.map((row) => this.mapSession(row));
  }

  getProvider(providerId: string): ProviderView | null {
    const row = this.database.prepare("select * from providers where id = ?").get(providerId) as
      | Row
      | undefined;

    return row ? this.mapProvider(row) : null;
  }

  insertProvider(input: {
    name: string;
    baseUrl: string;
    protocol: ProviderProtocol;
    authMode: ProviderAuthMode;
    customHeaderName: string | null;
  }): ProviderView {
    const id = randomUUID();
    const now = new Date().toISOString();

    this.database
      .prepare(
        `insert into providers (
          id, name, base_url, protocol, auth_mode, custom_header_name,
          active_key_id, created_at, updated_at
        ) values (?, ?, ?, ?, ?, ?, null, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.baseUrl,
        input.protocol,
        input.authMode,
        input.customHeaderName,
        now,
        now,
      );

    const provider = this.getProvider(id);
    if (!provider) {
      throw new Error("Provider insert failed.");
    }

    return provider;
  }

  updateProvider(input: {
    providerId: string;
    name: string;
    baseUrl: string;
    protocol: ProviderProtocol;
    promptCaching?: PromptCachingSettings;
    authMode?: ProviderAuthMode;
    customHeaderName?: string | null;
  }): ProviderView {
    this.database.exec("savepoint update_provider_connection");
    try {
      const previous = this.database
        .prepare(
          "select base_url, protocol, auth_mode, custom_header_name from providers where id = ?",
        )
        .get(input.providerId) as
        | {
            base_url: string;
            protocol: ProviderProtocol;
            auth_mode: ProviderAuthMode;
            custom_header_name: string | null;
          }
        | undefined;
      if (!previous) throw new Error("供应商不存在。");
      const authMode = input.authMode ?? previous.auth_mode;
      const customHeaderName =
        input.customHeaderName === undefined ? previous.custom_header_name : input.customHeaderName;
      const result = this.database
        .prepare(
          "update providers set name = ?, base_url = ?, protocol = ?, auth_mode = ?, custom_header_name = ?, updated_at = ? where id = ?",
        )
        .run(
          input.name,
          input.baseUrl,
          input.protocol,
          authMode,
          customHeaderName,
          new Date().toISOString(),
          input.providerId,
        );
      if (!result.changes) throw new Error("供应商不存在。");
      if (input.promptCaching)
        this.setSetting(providerPromptCachingKey(input.providerId), input.promptCaching);
      if (
        previous.base_url !== input.baseUrl ||
        previous.protocol !== input.protocol ||
        previous.auth_mode !== authMode ||
        previous.custom_header_name !== customHeaderName
      ) {
        const sessions = this.database
          .prepare("select id from sessions where provider_id = ?")
          .all(input.providerId) as Array<{ id: string }>;
        for (const session of sessions)
          for (const name of ["observation", "view", "snapshot", "basis"])
            this.removeSetting(`context.${name}.${session.id}`);
      }
      const provider = this.getProvider(input.providerId);
      if (!provider) throw new Error("供应商不存在。");
      this.database.exec("release update_provider_connection");
      return provider;
    } catch (cause) {
      this.database.exec(
        "rollback to update_provider_connection; release update_provider_connection",
      );
      throw cause;
    }
  }

  deleteProvider(providerId: string): string[] {
    this.database.exec("savepoint delete_provider");
    try {
      const secretRows = this.database
        .prepare("select secret_ref from provider_keys where provider_id = ?")
        .all(providerId) as Array<{ secret_ref: string }>;
      const removed = this.database.prepare("delete from providers where id = ?").run(providerId);
      this.removeSetting(providerPromptCachingKey(providerId));
      if (removed.changes) this.pruneModelCatalogPreferences();
      this.database.exec("release delete_provider");
      return secretRows.map((row) => row.secret_ref);
    } catch (cause) {
      this.database.exec("rollback to delete_provider; release delete_provider");
      throw cause;
    }
  }

  private pruneModelCatalogPreferences(): void {
    const stored = this.getSetting(MODEL_CATALOG_PREFERENCES_KEY);
    if (stored === null) return;
    const preferences = normalizeModelCatalogPreferences(stored, this.listProviders());
    if (JSON.stringify(stored) !== JSON.stringify(preferences))
      this.setSetting(MODEL_CATALOG_PREFERENCES_KEY, preferences);
  }

  insertProviderKey(input: {
    providerId: string;
    label: string;
    secretRef: string;
    maskedHint: string;
    neverReveal: boolean;
    priority: number;
  }): void {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.database
      .prepare(
        `insert into provider_keys (
          id, provider_id, label, secret_ref, masked_hint, enabled,
          priority, never_reveal, cooldown_until, created_at
        ) values (?, ?, ?, ?, ?, 1, ?, ?, null, ?)`,
      )
      .run(
        id,
        input.providerId,
        input.label,
        input.secretRef,
        input.maskedHint,
        input.priority,
        input.neverReveal ? 1 : 0,
        now,
      );

    const provider = this.getProvider(input.providerId);
    if (!provider?.activeKeyId) {
      this.setActiveKey(input.providerId, id);
    }
  }

  removeProviderKey(providerId: string, keyId: string): string | null {
    const row = this.database
      .prepare("select secret_ref from provider_keys where id = ? and provider_id = ?")
      .get(keyId, providerId) as { secret_ref: string } | undefined;

    if (!row) {
      return null;
    }

    this.database.prepare("delete from provider_keys where id = ?").run(keyId);

    const provider = this.getProvider(providerId);
    if (provider?.activeKeyId === keyId) {
      const next = this.database
        .prepare(
          "select id from provider_keys where provider_id = ? order by priority asc, created_at asc limit 1",
        )
        .get(providerId) as { id: string } | undefined;
      this.database
        .prepare("update providers set active_key_id = ?, updated_at = ? where id = ?")
        .run(next?.id ?? null, new Date().toISOString(), providerId);
    }

    return row.secret_ref;
  }

  updateProviderKey(input: {
    providerId: string;
    keyId: string;
    label: string;
    neverReveal: boolean;
    secretRef?: string;
    maskedHint?: string;
  }): string | null {
    const row = this.database
      .prepare("select secret_ref from provider_keys where id = ? and provider_id = ?")
      .get(input.keyId, input.providerId) as { secret_ref: string } | undefined;
    if (!row) {
      return null;
    }

    this.database
      .prepare(
        `update provider_keys
         set label = ?, never_reveal = ?,
             secret_ref = coalesce(?, secret_ref),
             masked_hint = coalesce(?, masked_hint)
         where id = ? and provider_id = ?`,
      )
      .run(
        input.label,
        input.neverReveal ? 1 : 0,
        input.secretRef ?? null,
        input.maskedHint ?? null,
        input.keyId,
        input.providerId,
      );
    this.database
      .prepare("update providers set updated_at = ? where id = ?")
      .run(new Date().toISOString(), input.providerId);

    return row.secret_ref;
  }

  setActiveKey(providerId: string, keyId: string): void {
    const key = this.database
      .prepare("select id from provider_keys where id = ? and provider_id = ?")
      .get(keyId, providerId);

    if (!key) {
      throw new Error("API Key 不属于该供应商。");
    }

    this.database
      .prepare("update providers set active_key_id = ?, updated_at = ? where id = ?")
      .run(keyId, new Date().toISOString(), providerId);
  }

  getActiveKey(providerId: string): {
    id: string;
    secretRef: string;
    label: string;
  } | null {
    const row = this.database
      .prepare(
        `select pk.id, pk.secret_ref, pk.label
         from providers p
         join provider_keys pk on pk.id = p.active_key_id
         where p.id = ? and pk.enabled = 1`,
      )
      .get(providerId) as { id: string; secret_ref: string; label: string } | undefined;

    return row ? { id: row.id, secretRef: row.secret_ref, label: row.label } : null;
  }

  insertModel(input: ModelRecordInput): void {
    const id = randomUUID();
    const now = new Date().toISOString();

    this.database
      .prepare(
        `insert into models (
          id, provider_id, model_id, display_name, context_window, max_output_tokens,
          input_modalities, output_modalities, tool_calls, parallel_tool_calls,
          reasoning_levels, anthropic_none_behavior, enabled, created_at, updated_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        id,
        input.providerId,
        input.modelId,
        input.displayName,
        input.contextWindow,
        input.maxOutputTokens,
        JSON.stringify(input.inputModalities),
        JSON.stringify(input.outputModalities),
        input.toolCalls ? 1 : 0,
        input.parallelToolCalls ? 1 : 0,
        JSON.stringify(input.reasoningLevels),
        input.anthropicNoneBehavior,
        now,
        now,
      );
  }

  updateModel(modelId: string, input: Omit<ModelRecordInput, "providerId">): string {
    const row = this.database.prepare("select provider_id from models where id = ?").get(modelId) as
      | { provider_id: string }
      | undefined;

    if (!row) {
      throw new Error("模型配置不存在。");
    }

    this.database
      .prepare(
        `update models set
          model_id = ?, display_name = ?, context_window = ?, max_output_tokens = ?,
          input_modalities = ?, output_modalities = ?, tool_calls = ?,
          parallel_tool_calls = ?, reasoning_levels = ?, anthropic_none_behavior = ?,
          updated_at = ?
        where id = ?`,
      )
      .run(
        input.modelId,
        input.displayName,
        input.contextWindow,
        input.maxOutputTokens,
        JSON.stringify(input.inputModalities),
        JSON.stringify(input.outputModalities),
        input.toolCalls ? 1 : 0,
        input.parallelToolCalls ? 1 : 0,
        JSON.stringify(input.reasoningLevels),
        input.anthropicNoneBehavior,
        new Date().toISOString(),
        modelId,
      );

    return row.provider_id;
  }

  removeModel(modelId: string): string {
    const row = this.database.prepare("select provider_id from models where id = ?").get(modelId) as
      | { provider_id: string }
      | undefined;

    if (!row) {
      throw new Error("模型配置不存在。");
    }

    this.database.exec("savepoint remove_model");
    try {
      this.database.prepare("delete from models where id = ?").run(modelId);
      this.pruneModelCatalogPreferences();
      this.database.exec("release remove_model");
      return row.provider_id;
    } catch (cause) {
      this.database.exec("rollback to remove_model; release remove_model");
      throw cause;
    }
  }

  getModel(modelConfigId: string): ModelConfig | null {
    const row = this.database.prepare("select * from models where id = ?").get(modelConfigId) as
      | Row
      | undefined;

    return row ? this.mapModel(row) : null;
  }

  findExtensionByHash(type: ExtensionType, contentHash: string): ExtensionView | null {
    const row = this.database
      .prepare("select * from agent_extensions where type = ? and content_hash = ?")
      .get(type, contentHash) as Row | undefined;
    return row ? this.mapExtension(row) : null;
  }

  insertExtension(input: {
    id: string;
    type: ExtensionType;
    name: string;
    description: string;
    sourcePath: string;
    installedPath: string;
    manifestJson: string;
    contentHash: string;
  }): ExtensionView {
    this.database
      .prepare(
        `insert into agent_extensions (
          id, type, name, description, source_path, installed_path,
          manifest_json, content_hash, enabled, created_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(
        input.id,
        input.type,
        input.name,
        input.description,
        input.sourcePath,
        input.installedPath,
        input.manifestJson,
        input.contentHash,
        new Date().toISOString(),
      );

    const extension = this.getExtension(input.id);
    if (!extension) {
      throw new Error("扩展写入失败。");
    }
    return extension;
  }

  updateExtensionInstall(input: {
    id: string;
    name: string;
    description: string;
    sourcePath: string;
    installedPath: string;
    manifestJson: string;
    contentHash: string;
  }): ExtensionView {
    const result = this.database
      .prepare(
        `update agent_extensions
         set name = ?, description = ?, source_path = ?, installed_path = ?,
             manifest_json = ?, content_hash = ?
         where id = ? and type = 'plugin'`,
      )
      .run(
        input.name,
        input.description,
        input.sourcePath,
        input.installedPath,
        input.manifestJson,
        input.contentHash,
        input.id,
      );
    if (!result.changes) throw new Error("要更新的插件不存在。");
    const extension = this.getExtension(input.id);
    if (!extension) throw new Error("插件更新后无法读取记录。");
    return extension;
  }

  getExtension(extensionId: string): ExtensionView | null {
    const row = this.database
      .prepare("select * from agent_extensions where id = ?")
      .get(extensionId) as Row | undefined;
    return row ? this.mapExtension(row) : null;
  }

  getExtensionManifest(extensionId: string): Record<string, unknown> | null {
    const row = this.database
      .prepare("select manifest_json from agent_extensions where id = ?")
      .get(extensionId) as { manifest_json: string } | undefined;
    if (!row) {
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(row.manifest_json);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  listExtensions(): ExtensionView[] {
    const rows = this.database
      .prepare("select * from agent_extensions order by type asc, name asc")
      .all() as Row[];
    return rows.map((row) => this.mapExtension(row));
  }

  setExtensionEnabled(extensionId: string, enabled: boolean): void {
    this.database
      .prepare("update agent_extensions set enabled = ? where id = ?")
      .run(enabled ? 1 : 0, extensionId);
  }

  removeExtension(extensionId: string): string | null {
    const extension = this.getExtension(extensionId);
    if (!extension) {
      return null;
    }
    this.database.prepare("delete from agent_extensions where id = ?").run(extensionId);
    return extension.installedPath;
  }

  listSessionExtensionIds(sessionId: string): string[] {
    const rows = this.database
      .prepare(
        `select se.extension_id
         from session_extensions se
         join agent_extensions e on e.id = se.extension_id
         where se.session_id = ? and se.enabled = 1 and e.enabled = 1`,
      )
      .all(sessionId) as Array<{ extension_id: string }>;
    return rows.map((row) => row.extension_id);
  }

  setSessionExtension(sessionId: string, extensionId: string, enabled: boolean): void {
    this.database
      .prepare(
        `insert into session_extensions (session_id, extension_id, enabled)
         values (?, ?, ?)
         on conflict(session_id, extension_id)
         do update set enabled = excluded.enabled`,
      )
      .run(sessionId, extensionId, enabled ? 1 : 0);
  }

  listScheduledTasks(): ScheduledTaskView[] {
    const rows = this.database
      .prepare("select * from scheduled_tasks order by enabled desc, next_run_at asc")
      .all() as Row[];
    return rows.map((row) => this.mapScheduledTask(row));
  }

  getScheduledTask(taskId: string): ScheduledTaskView | null {
    const row = this.database.prepare("select * from scheduled_tasks where id = ?").get(taskId) as
      | Row
      | undefined;
    return row ? this.mapScheduledTask(row) : null;
  }

  insertScheduledTask(input: {
    name: string;
    prompt: string;
    sessionId: string;
    intervalMinutes: number;
    enabled: boolean;
    nextRunAt: string;
  }): ScheduledTaskView {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.database
      .prepare(
        `insert into scheduled_tasks (
          id, name, prompt, session_id, interval_minutes, enabled,
          last_run_at, next_run_at, created_at, updated_at
        ) values (?, ?, ?, ?, ?, ?, null, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.prompt,
        input.sessionId,
        input.intervalMinutes,
        input.enabled ? 1 : 0,
        input.nextRunAt,
        now,
        now,
      );

    const task = this.getScheduledTask(id);
    if (!task) {
      throw new Error("定时任务写入失败。");
    }
    return task;
  }

  setScheduledTaskEnabled(taskId: string, enabled: boolean): ScheduledTaskView {
    const current = this.getScheduledTask(taskId);
    if (!current) {
      throw new Error("定时任务不存在。");
    }
    const now = new Date();
    const nextRunAt =
      enabled && new Date(current.nextRunAt).getTime() <= now.getTime()
        ? new Date(now.getTime() + current.intervalMinutes * 60_000).toISOString()
        : current.nextRunAt;

    this.database
      .prepare(
        "update scheduled_tasks set enabled = ?, next_run_at = ?, updated_at = ? where id = ?",
      )
      .run(enabled ? 1 : 0, nextRunAt, now.toISOString(), taskId);

    const task = this.getScheduledTask(taskId);
    if (!task) {
      throw new Error("定时任务更新失败。");
    }
    return task;
  }

  markScheduledTaskRun(taskId: string, fromTime = new Date()): ScheduledTaskView {
    const current = this.getScheduledTask(taskId);
    if (!current) {
      throw new Error("定时任务不存在。");
    }
    const nextRunAt = new Date(fromTime.getTime() + current.intervalMinutes * 60_000).toISOString();
    this.database
      .prepare(
        `update scheduled_tasks
         set last_run_at = ?, next_run_at = ?, updated_at = ?
         where id = ?`,
      )
      .run(fromTime.toISOString(), nextRunAt, new Date().toISOString(), taskId);

    const task = this.getScheduledTask(taskId);
    if (!task) {
      throw new Error("定时任务更新时间失败。");
    }
    return task;
  }

  removeScheduledTask(taskId: string): void {
    this.database.prepare("delete from scheduled_tasks where id = ?").run(taskId);
  }

  listSessions(): SessionView[] {
    const rows = this.database
      .prepare(
        "select * from sessions where id not in (select session_id from history_import_pending_v1) order by pinned desc, updated_at desc",
      )
      .all() as Row[];

    return rows.map((row) => this.mapSession(row));
  }

  *iterateSessionMemoryMetadata(): Iterable<SessionMemoryMetadata> {
    const rows = this.database
      .prepare(
        "select id, workspace_path, parent_session_id, status from sessions where id not in (select session_id from history_import_pending_v1) order by pinned desc, updated_at desc",
      )
      .iterate();
    for (const row of rows) yield mapSessionMemoryMetadata(row as Row);
  }

  getSessionMemoryMetadata(sessionId: string): SessionMemoryMetadata | null {
    const row = this.database
      .prepare(
        "select id, workspace_path, parent_session_id, status from sessions where id = ? and id not in (select session_id from history_import_pending_v1)",
      )
      .get(sessionId) as Row | undefined;
    return row ? mapSessionMemoryMetadata(row) : null;
  }

  listWorkspaceSessions(): SessionView[] {
    const rows = this.database
      .prepare(
        "select * from sessions where agent_mode in ('code', 'work') and id not in (select session_id from history_import_pending_v1) order by pinned desc, updated_at desc",
      )
      .all() as Row[];
    return rows.map((row) => this.mapSession(row));
  }

  sessionRevision(): number {
    return Number(
      this.database.prepare("select coalesce(max(seq),0) as revision from session_changes").get()
        ?.revision ?? 0,
    );
  }

  sessionPage(input: SessionPageInput = {}): SessionPage {
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      (input.limit !== undefined && (!Number.isFinite(input.limit) || input.limit < 1)) ||
      (input.query !== undefined && typeof input.query !== "string") ||
      (input.cursor !== undefined &&
        input.cursor !== null &&
        (typeof input.cursor !== "string" || input.cursor.length > 8000)) ||
      (input.workspacePath !== undefined &&
        input.workspacePath !== null &&
        typeof input.workspacePath !== "string") ||
      (input.parentId !== undefined &&
        input.parentId !== null &&
        typeof input.parentId !== "string") ||
      (input.agentMode !== undefined &&
        !["code", "work", "chat", "workspace"].includes(input.agentMode)) ||
      (input.chatGroupId !== undefined &&
        input.chatGroupId !== null &&
        (typeof input.chatGroupId !== "string" || input.chatGroupId.length > 200)) ||
      (input.archived !== undefined && typeof input.archived !== "boolean")
    )
      throw new Error("Invalid session page request.");
    const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 100)));
    const query = (input.query ?? "").trim().slice(0, 500);
    const filters = [
      "s.archived = ?",
      "s.id not in (select session_id from history_import_pending_v1)",
    ];
    const values: Array<string | number | null> = [input.archived ? 1 : 0];
    if (input.agentMode === "workspace") filters.push("s.agent_mode in ('code', 'work')");
    else if (input.agentMode) {
      filters.push("s.agent_mode = ?");
      values.push(input.agentMode);
    } else filters.push("s.agent_mode <> 'chat'");
    if (input.chatGroupId !== undefined) {
      filters.push("s.chat_group_id is ?");
      values.push(input.chatGroupId);
    }
    if (input.parentId !== undefined) {
      filters.push("s.parent_session_id is ?");
      values.push(input.parentId);
    } else if (!query) filters.push("s.parent_session_id is null");
    if (input.workspacePath !== undefined) {
      if (input.agentMode === "chat") {
        filters.push("s.workspace_path is ?");
        values.push(input.workspacePath);
      } else {
        const key = sessionWorkspaceKey(input.workspacePath);
        const aliases = this.sessionWorkspaceAliases(key);
        filters.push(
          `(s.workspace_path in (select value from json_each(?))${key === "__none__" ? " or s.workspace_path is null" : ""})`,
        );
        values.push(JSON.stringify(aliases));
      }
    }
    if (query) {
      if (query.length >= 3)
        filters.push(
          "s.rowid in (select rowid from session_title_search where session_title_search match ?)",
        );
      else filters.push("s.title like ? escape '\\'");
      values.push(
        query.length >= 3
          ? `"${query.replaceAll('"', '""')}"`
          : `%${query.replace(/[\\%_]/g, (value) => `\\${value}`)}%`,
      );
    }
    const where = filters.join(" and ");
    const total = Number(
      this.database
        .prepare(`select count(*) as total from sessions s where ${where}`)
        .get(...values)?.total ?? 0,
    );
    const scope = JSON.stringify([
      input.workspacePath === undefined
        ? ["all"]
        : input.agentMode === "chat"
          ? ["exact", input.workspacePath]
          : ["workspace", sessionWorkspaceKey(input.workspacePath)],
      input.parentId === undefined ? ["all"] : ["parent", input.parentId],
      Boolean(input.archived),
      input.agentMode ?? null,
      input.chatGroupId === undefined ? ["all"] : ["group", input.chatGroupId],
    ]);
    let offset = 0;
    let anchor: { pinned: number; time: string; id: string } | null = null;
    if (input.cursor) {
      const decoded = JSON.parse(Buffer.from(input.cursor, "base64url").toString()) as {
        offset?: number;
        query?: string;
        scope?: string;
        revision?: number;
        anchor?: { pinned: number; time: string; id: string };
      };
      if (
        decoded.query !== query ||
        decoded.scope !== scope ||
        !Number.isSafeInteger(decoded.offset) ||
        Number(decoded.offset) < 0 ||
        Number(decoded.offset) > 1000000
      )
        throw new Error("Invalid session page cursor.");
      if (
        !decoded.anchor ||
        ![0, 1].includes(decoded.anchor.pinned) ||
        typeof decoded.anchor.time !== "string" ||
        typeof decoded.anchor.id !== "string"
      )
        throw new Error("Invalid session page anchor.");
      anchor = decoded.anchor;
      offset = Number(decoded.offset);
    }
    const anchorFilter = anchor
      ? " and (s.pinned < ? or (s.pinned=? and (max(s.last_opened_at,s.updated_at,s.created_at) < ? or (max(s.last_opened_at,s.updated_at,s.created_at)=? and s.id > ?))))"
      : "";
    const rows = this.database
      .prepare(
        `select s.*, (select count(*) from sessions c where c.parent_session_id=s.id and c.archived=0) as child_count from sessions s where ${where}${anchorFilter} order by s.pinned desc, max(s.last_opened_at,s.updated_at,s.created_at) desc, s.id limit ?`,
      )
      .all(
        ...values,
        ...(anchor ? [anchor.pinned, anchor.pinned, anchor.time, anchor.time, anchor.id] : []),
        limit + 1,
      ) as Row[];
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const revision = this.sessionRevision();
    return {
      sessions: rows.map((row) => this.mapSession(row)),
      total,
      revision,
      nextCursor: hasMore
        ? Buffer.from(
            JSON.stringify({
              offset: offset + rows.length,
              query,
              scope,
              revision,
              anchor: rows.length
                ? {
                    pinned: asNumber(rows.at(-1)?.pinned),
                    time: [
                      asString(rows.at(-1)?.last_opened_at),
                      asString(rows.at(-1)?.updated_at),
                      asString(rows.at(-1)?.created_at),
                    ]
                      .sort()
                      .at(-1),
                    id: asString(rows.at(-1)?.id),
                  }
                : null,
            }),
          ).toString("base64url")
        : null,
    };
  }

  sessionDelta(after: number, ids: string[]): SessionCatalogDelta {
    if (
      !Number.isSafeInteger(after) ||
      after < 0 ||
      !Array.isArray(ids) ||
      ids.length > 100000 ||
      ids.some((id) => typeof id !== "string" || id.length > 200)
    )
      throw new Error("Invalid session synchronization cursor.");
    const revision = this.sessionRevision();
    const minimum = Number(
      this.database.prepare("select coalesce(min(seq),0) as seq from session_changes").get()?.seq ??
        0,
    );
    if (after > revision || after < minimum - 1)
      return { revision, reset: true, sessions: [], removed: [] };
    const selected = new Set(ids);
    const changes = this.database
      .prepare(
        "select session_id,max(seq) as seq from session_changes where seq>? group by session_id",
      )
      .all(after) as Row[];
    const sessions: SessionView[] = [],
      removed: string[] = [];
    for (const change of changes) {
      const id = asString(change.session_id);
      const session = this.getSession(id);
      // A loaded row can be replaced in place. A new root can change catalog ordering, so the
      // client must reload its page instead of advancing past data it cannot apply.
      if (selected.has(id)) {
        if (!session || session.archived)
          return { revision, reset: true, sessions: [], removed: [] };
        sessions.push(session);
        continue;
      }
      if (!session || session.archived) continue;
      if (session.agentMode === "chat") {
        sessions.push(session);
        continue;
      }
      if (session.parentSessionId) {
        if (!selected.has(session.parentSessionId)) continue;
        const parent = this.getSession(session.parentSessionId);
        if (parent && !parent.archived && parent.agentMode !== "chat") sessions.push(session);
        continue;
      }
      return { revision, reset: true, sessions: [], removed: [] };
    }
    return { revision, reset: false, sessions, removed };
  }

  sessionWorkspacePaths(): string[] {
    return (
      this.database
        .prepare(
          "select distinct workspace_path from sessions where workspace_path is not null and agent_mode in ('code', 'work')",
        )
        .all() as Row[]
    ).map((row) => asString(row.workspace_path));
  }

  private sessionWorkspaceAliases(key: string): string[] {
    const aliases: string[] = [];
    let bytes = 2;
    const paths = this.database
      .prepare(
        "select distinct workspace_path from sessions where workspace_path is not null and agent_mode in ('code', 'work')",
      )
      .iterate() as Iterable<Row>;
    for (const row of paths) {
      const path = asString(row.workspace_path);
      if (sessionWorkspaceKey(path) !== key) continue;
      bytes += Buffer.byteLength(JSON.stringify(path), "utf8") + 1;
      if (bytes > MAX_WORKSPACE_ALIAS_BYTES)
        throw new Error("Equivalent workspace paths exceed the session catalog limit.");
      aliases.push(path);
    }
    return aliases;
  }

  sessionGroups(): import("../../shared/session-catalog").SessionWorkspaceGroup[] {
    const groups = new Map<string, import("../../shared/session-catalog").SessionWorkspaceGroup>();
    const rows = this.database
      .prepare(`select workspace_path, count(*) as total, max(max(last_opened_at,updated_at,created_at)) as latest
      from sessions roots where archived=0 and parent_session_id is null and agent_mode in ('code', 'work') group by workspace_path order by latest desc`)
      .iterate() as Iterable<Row>;
    for (const row of rows) {
      const path = asNullableString(row.workspace_path);
      const key = sessionWorkspaceKey(path);
      const group = groups.get(key);
      if (group) {
        group.total += asNumber(row.total);
      } else {
        groups.set(key, {
          path,
          total: asNumber(row.total),
          latest: asString(row.latest),
          children: 0,
        });
      }
    }
    const childCounts = this.database
      .prepare(`select parents.workspace_path, count(*) as children
      from sessions children join sessions parents on children.parent_session_id=parents.id
      where parents.archived=0 and parents.agent_mode in ('code', 'work')
        and children.archived=0 and children.agent_mode in ('code', 'work')
      group by parents.workspace_path`)
      .iterate() as Iterable<Row>;
    for (const row of childCounts) {
      const group = groups.get(sessionWorkspaceKey(asNullableString(row.workspace_path)));
      if (group) group.children += asNumber(row.children);
    }
    return [...groups.values()];
  }

  listChatGroups(): ChatGroupView[] {
    const rows = this.database
      .prepare("select * from chat_groups order by updated_at desc, name collate nocase asc")
      .all() as Row[];
    return rows.map((row) => this.mapChatGroup(row));
  }

  getChatGroup(id: string): ChatGroupView | null {
    const row = this.database.prepare("select * from chat_groups where id = ?").get(id) as
      | Row
      | undefined;
    return row ? this.mapChatGroup(row) : null;
  }

  createChatGroup(name: string): ChatGroupView {
    const normalized = this.validateChatGroupName(name);
    const id = randomUUID();
    const now = new Date().toISOString();
    this.database
      .prepare("insert into chat_groups (id, name, created_at, updated_at) values (?, ?, ?, ?)")
      .run(id, normalized, now, now);
    return this.getChatGroup(id) as ChatGroupView;
  }

  renameChatGroup(id: string, name: string): ChatGroupView {
    if (!this.getChatGroup(id)) throw new Error("聊天分组不存在。");
    const normalized = this.validateChatGroupName(name);
    this.database
      .prepare("update chat_groups set name = ?, updated_at = ? where id = ?")
      .run(normalized, new Date().toISOString(), id);
    return this.getChatGroup(id) as ChatGroupView;
  }

  removeChatGroup(id: string): void {
    if (!this.getChatGroup(id)) return;
    this.database.exec("savepoint remove_chat_group");
    try {
      this.database
        .prepare("update sessions set chat_group_id = null, updated_at = ? where chat_group_id = ?")
        .run(new Date().toISOString(), id);
      this.database.prepare("delete from chat_groups where id = ?").run(id);
      this.database.exec("release remove_chat_group");
    } catch (error) {
      this.database.exec("rollback to remove_chat_group; release remove_chat_group");
      throw error;
    }
  }

  getSession(sessionId: string): SessionView | null {
    const row = this.database
      .prepare(
        "select s.*, (select count(*) from sessions c where c.parent_session_id=s.id and c.archived=0) as child_count from sessions s where s.id = ? and s.id not in (select session_id from history_import_pending_v1)",
      )
      .get(sessionId) as Row | undefined;

    return row ? this.mapSession(row) : null;
  }

  forkSession(sessionId: string, messageId?: string | null): SessionView {
    this.database.exec("savepoint fork_conversation");
    try {
      const source = this.getSession(sessionId);
      if (!source) throw new Error("会话不存在。");
      const lastRow = this.database
        .prepare("select id, seq from messages where session_id = ? order by seq desc limit 1")
        .get(sessionId) as Row | undefined;
      const targetRow = messageId
        ? (this.database
            .prepare("select id, seq from messages where session_id = ? and id = ?")
            .get(sessionId, messageId) as Row | undefined)
        : lastRow;
      if (messageId && !targetRow) throw new Error("分支消息不存在或不属于当前会话。");
      const target = targetRow
        ? { id: asString(targetRow.id), seq: asNumber(targetRow.seq) }
        : null;
      const metadata = this.database
        .prepare(
          `select octet_length(parts_json) as bytes from messages
           where session_id = ? and seq <= ? order by seq asc limit 5001`,
        )
        .iterate(sessionId, target?.seq ?? 0);
      let count = 0;
      let bytes = 0;
      for (const item of metadata) {
        count++;
        bytes += asNumber((item as Row).bytes);
        if (count > 5000 || bytes > 32 * 1024 * 1024)
          throw new Error(
            "分支范围超过安全预算（最多 5000 条消息及 32 MiB 原始消息数据），当前无法创建此分支。",
          );
      }
      const messages = (
        this.database
          .prepare("select * from messages where session_id = ? and seq <= ? order by seq asc")
          .all(sessionId, target?.seq ?? 0) as Row[]
      ).map(mapStoredMessage);
      const pending = new Set<string>();
      for (const message of messages) {
        for (const part of message.parts) {
          if (part.type === "tool_call") pending.add(part.callId);
          if (part.type === "tool_result") pending.delete(part.callId);
        }
      }
      if (pending.size) throw new Error("当前记录包含未完成的工具调用，请选择完整步骤后再分支。");
      const fork = this.insertSession({
        ...source,
        title: `${source.title.slice(0, 110)} · ${this.getSetting("desktop.locale") === "en" ? "Fork" : "分支"}`,
        parentSessionId: null,
        forkedFromMessageId: target?.id ?? null,
      });
      const rawPlanMetadata = this.getSetting(`workbench.plan.${source.id}`);
      const sourcePlanMetadata =
        rawPlanMetadata && typeof rawPlanMetadata === "object" && !Array.isArray(rawPlanMetadata)
          ? (rawPlanMetadata as Record<string, unknown>)
          : null;
      const storedGeneration = this.database
        .prepare("select generation from plan_generations where session_id = ?")
        .get(source.id) as { generation?: number } | undefined;
      const metadataGeneration =
        typeof sourcePlanMetadata?.generation === "number" ? sourcePlanMetadata.generation : 1;
      const sourceGeneration = Math.max(
        1,
        Number(storedGeneration?.generation) || 1,
        Number.isSafeInteger(metadataGeneration) ? metadataGeneration : 1,
      );
      const forkGeneration = sourceGeneration + 1;
      this.database
        .prepare(
          `insert into plan_generations (session_id, generation, updated_at)
           values (?, ?, ?)`,
        )
        .run(fork.id, forkGeneration, new Date().toISOString());
      const mapped = new Map<string, SessionMessage>();
      const insert = this.database.prepare(
        "insert into messages (id, session_id, seq, role, parts_json, created_at) values (?, ?, ?, ?, ?, ?)",
      );
      for (const message of messages) {
        const copied = { ...message, id: randomUUID(), sessionId: fork.id };
        insert.run(
          copied.id,
          fork.id,
          copied.seq,
          copied.role,
          JSON.stringify(copied.parts),
          copied.createdAt,
        );
        mapped.set(message.id, copied);
      }
      // Copied summaries/tool receipts may cite an earlier branch's message IDs.
      // Resolve those IDs only to copies in the new conversation, never to its source.
      const recallAliases = Object.fromEntries(
        [...mapped].map(([id, message]) => [id, message.id]),
      );
      const inheritedAliases = this.getSetting(`tokenSaver.aliases.${source.id}`);
      if (inheritedAliases && typeof inheritedAliases === "object") {
        for (const [alias, id] of Object.entries(inheritedAliases)) {
          const copied = typeof id === "string" ? mapped.get(id) : null;
          if (copied) recallAliases[alias] = copied.id;
        }
      }
      if (mapped.size) this.setSetting(`tokenSaver.aliases.${fork.id}`, recallAliases);
      const hostContext = forkHostContext(this.getSetting(hostContextKey(source.id)), mapped);
      if (hostContext.length) this.setSetting(hostContextKey(fork.id), hostContext);
      for (const extensionId of this.listSessionExtensionIds(source.id))
        this.setSessionExtension(fork.id, extensionId, true);
      this.copyBuiltinCapabilitySelection(source.id, fork.id);
      // Copy durable conversation state only. Pending approvals, grants and tasks are independent.
      if (source.agentMode === "chat" && source.chatNetworkEnabled === false)
        this.setSetting(chatNetworkEnabledKey(fork.id), false);
      if (source.approvalMode === "automatic")
        this.setSetting(`permissions.approval.${fork.id}`, "automatic");
      if (source.compactionModel)
        this.setSetting(`context.model.${fork.id}`, source.compactionModel);
      const checkpoint = this.getSetting(`context.checkpoint.${source.id}`) as {
        id: string;
        throughSeq: number;
        throughId: string;
        summary: string;
        createdAt: string;
      } | null;
      const through = checkpoint ? mapped.get(checkpoint.throughId) : null;
      if (
        checkpoint &&
        through?.seq === checkpoint.throughSeq &&
        typeof checkpoint.summary === "string"
      )
        this.setSetting(`context.checkpoint.${fork.id}`, {
          ...checkpoint,
          id: randomUUID(),
          throughId: through.id,
        });
      const todoInsert = this.database.prepare(
        "insert into session_todos (session_id, id, content, status, priority, updated_at) values (?, ?, ?, ?, ?, ?)",
      );
      if (!messageId || target?.id === lastRow?.id)
        for (const todo of this.listSessionTodos(source.id))
          todoInsert.run(
            fork.id,
            todo.id,
            todo.content,
            todo.status === "in_progress" ? "pending" : todo.status,
            todo.priority,
            todo.updatedAt,
          );
      if ((!messageId || target?.id === lastRow?.id) && sourcePlanMetadata) {
        const { activeClaims: _activeClaims, ...snapshot } = sourcePlanMetadata;
        this.setSetting(`workbench.plan.${fork.id}`, {
          ...snapshot,
          generation: forkGeneration,
        });
      }
      this.database.exec("release fork_conversation");
      return this.getSession(fork.id) ?? fork;
    } catch (error) {
      this.database.exec("rollback to fork_conversation; release fork_conversation");
      throw error;
    }
  }

  insertSession(input: SessionRecordInput): SessionView {
    const parent = input.parentSessionId ? this.getSession(input.parentSessionId) : null;
    if (input.parentSessionId && !parent) throw new Error("父会话不存在。");
    if (parent?.agentMode === "chat") throw new Error("ChatAgent 不支持子 Agent。");
    const agentMode = input.agentMode ?? parent?.agentMode ?? "code";
    if (parent && agentMode !== parent.agentMode)
      throw new Error("子 Agent 必须继承父会话的 CodeAgent/WorkAgent 模式。");
    const id = randomUUID();
    const now = new Date().toISOString();

    this.database
      .prepare(
        `insert into sessions (
          id, title, parent_session_id, forked_from_message_id,
          agent_mode, chat_group_id,
          provider_id, model_id, agent_profile_id, workspace_path, system_prompt,
          reasoning_level, permission_mode, execution_mode, patch_only,
          status, archived, pinned,
          created_at, updated_at, last_opened_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', 0, 0, ?, ?, ?)`,
      )
      .run(
        id,
        input.title,
        input.parentSessionId ?? null,
        input.forkedFromMessageId ?? null,
        asAgentMode(agentMode),
        input.chatGroupId ?? null,
        input.providerId,
        input.modelId,
        input.agentProfileId,
        input.workspacePath,
        input.systemPrompt,
        input.reasoningLevel,
        input.permissionMode,
        input.executionMode,
        input.patchOnly ? 1 : 0,
        now,
        now,
        now,
      );

    const session = this.getSession(id);
    if (!session) {
      throw new Error("Session insert failed.");
    }
    if (parent) this.copyBuiltinCapabilitySelection(parent.id, session.id);

    return session;
  }

  insertImportedSession(
    input: ImportedSessionInput,
    messages: Iterable<{
      role: "user" | "assistant";
      text: string;
      createdAt?: string | null;
    }> = input.messages,
  ): SessionView {
    this.ensureToolHistoryCache();
    const saved = this.runInSavepoint(() => {
      const session = this.insertSession({
        title: input.title,
        agentMode: input.agentMode,
        providerId: input.providerId,
        modelId: input.modelId,
        agentProfileId: "primary",
        workspacePath: input.workspacePath,
        systemPrompt: "",
        reasoningLevel: null,
        permissionMode: "request_approval",
        executionMode: "host",
        patchOnly: false,
      });
      const now = new Date().toISOString();
      const validDate = (value: string | null | undefined) =>
        typeof value === "string" && Number.isFinite(Date.parse(value))
          ? new Date(value).toISOString()
          : null;
      const createdAt = validDate(input.createdAt) ?? now;
      const updatedAt = validDate(input.updatedAt) ?? createdAt;
      const append = this.database.prepare(
        "insert into messages (id, session_id, seq, role, parts_json, created_at) values (?, ?, ?, ?, ?, ?)",
      );
      const cache = this.database.prepare(
        `insert into message_tool_history_cache_v1
          (message_id, session_id, seq, source_bytes, events_json) values (?, ?, ?, ?, '[]')`,
      );
      let seq = 0;
      let lastMessageId = "";
      for (const message of messages) {
        if (
          !["user", "assistant"].includes(message.role) ||
          typeof message.text !== "string" ||
          Buffer.byteLength(message.text, "utf8") > 8 * 1024 * 1024 ||
          ++seq > 5_000_000
        )
          throw new Error("导入的历史消息超出限制。");
        lastMessageId = randomUUID();
        const partsJson = JSON.stringify([{ type: "text", text: message.text }]);
        append.run(
          lastMessageId,
          session.id,
          seq,
          message.role,
          partsJson,
          validDate(message.createdAt) ?? createdAt,
        );
        cache.run(lastMessageId, session.id, seq, Buffer.byteLength(partsJson));
      }
      this.database
        .prepare(
          "update sessions set created_at=?, updated_at=?, last_opened_at=?, archived=? where id=?",
        )
        .run(createdAt, updatedAt, now, input.archived ? 1 : 0, session.id);
      this.setSetting(`history.import.${session.id}`, {
        ...input.provenance,
        sessionId: session.id,
        importedAt: now,
        throughSeq: seq,
        throughId: lastMessageId,
      });
      const imported = this.getSession(session.id);
      if (!imported) throw new Error("历史会话保存失败。");
      return { imported, seq, lastMessageId };
    });
    if (saved.seq) {
      const revision = this.trackSessionMessageRevision(saved.imported.id);
      this.importedPlainPrefixes.set(saved.imported.id, {
        throughSeq: saved.seq,
        throughId: saved.lastMessageId,
        rewriteRevision: revision.rewriteRevision,
        dataVersion: revision.dataVersion,
      });
    }
    return saved.imported;
  }

  /** Remove only unfinished imports, yielding between bounded delete transactions. */
  async cleanupPendingHistoryImports(): Promise<void> {
    const pending = this.database.prepare("select session_id from history_import_pending_v1").all();
    for (const row of pending) {
      if (typeof row.session_id === "string" && !this.activeHistoryImports.has(row.session_id))
        await this.discardPendingHistoryImport(row.session_id);
    }
  }

  private async discardPendingHistoryImport(sessionId: string): Promise<void> {
    const removeMessage = this.database.prepare(`delete from messages where id = (
      select id from messages where session_id = ? order by seq limit 1
    )`);
    while (true) {
      const startedAt = performance.now();
      const removed = this.runInSavepoint(() => {
        if (
          !this.database
            .prepare("select 1 from history_import_pending_v1 where session_id = ?")
            .get(sessionId)
        )
          return null;
        let count = 0;
        for (
          let index = 0;
          index < 128 && (index === 0 || performance.now() - startedAt < 8);
          index++
        ) {
          if (Number(removeMessage.run(sessionId).changes) === 0) break;
          count++;
        }
        return count;
      });
      if (removed === null) return;
      if (removed === 0) break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    this.runInSavepoint(() => {
      // A finalized session must never be removed by an old cleanup task.
      if (
        this.database
          .prepare("select 1 from history_import_pending_v1 where session_id = ?")
          .get(sessionId)
      )
        this.database.prepare("delete from sessions where id = ?").run(sessionId);
    });
  }

  async insertImportedSessionBatched(
    input: ImportedSessionInput,
    messages: Iterable<{
      role: "user" | "assistant";
      text: string;
      createdAt?: string | null;
    }> = input.messages,
    options: { signal?: AbortSignal; check?: () => void } = {},
  ): Promise<SessionView> {
    this.ensureToolHistoryCache();
    const check = () => {
      if (options.signal?.aborted) throw new DOMException("History import cancelled", "AbortError");
      options.check?.();
    };
    const validDate = (value: string | null | undefined) =>
      typeof value === "string" && Number.isFinite(Date.parse(value))
        ? new Date(value).toISOString()
        : null;
    const now = new Date().toISOString();
    const createdAt = validDate(input.createdAt) ?? now;
    const updatedAt = validDate(input.updatedAt) ?? createdAt;
    check();
    const session = this.runInSavepoint(() => {
      const created = this.insertSession({
        title: input.title,
        agentMode: input.agentMode,
        providerId: null,
        modelId: null,
        agentProfileId: "primary",
        workspacePath: null,
        systemPrompt: "",
        reasoningLevel: null,
        permissionMode: "request_approval",
        executionMode: "host",
        patchOnly: false,
      });
      this.database.prepare("update sessions set archived=1 where id=?").run(created.id);
      this.database.prepare("insert into history_import_pending_v1 values (?)").run(created.id);
      return created;
    });
    this.activeHistoryImports.add(session.id);
    let seq = 0;
    let lastMessageId = "";
    let iterator:
      | Iterator<{ role: "user" | "assistant"; text: string; createdAt?: string | null }>
      | undefined;
    try {
      const append = this.database.prepare(
        "insert into messages (id, session_id, seq, role, parts_json, created_at) values (?, ?, ?, ?, ?, ?)",
      );
      const cache = this.database.prepare(
        "insert into message_tool_history_cache_v1 (message_id, session_id, seq, source_bytes, events_json) values (?, ?, ?, ?, '[]')",
      );
      iterator = messages[Symbol.iterator]();
      const source = iterator;
      let done = false;
      while (!done) {
        check();
        const start = performance.now();
        this.runInSavepoint(() => {
          for (
            let index = 0;
            index < 128 && (index === 0 || performance.now() - start < 8);
            index++
          ) {
            const next = source.next();
            if (next.done) {
              done = true;
              break;
            }
            const message = next.value;
            if (
              !["user", "assistant"].includes(message.role) ||
              typeof message.text !== "string" ||
              Buffer.byteLength(message.text, "utf8") > 8 * 1024 * 1024 ||
              ++seq > 5_000_000
            )
              throw new Error("导入的历史消息超出限制。");
            lastMessageId = randomUUID();
            const partsJson = JSON.stringify([{ type: "text", text: message.text }]);
            append.run(
              lastMessageId,
              session.id,
              seq,
              message.role,
              partsJson,
              validDate(message.createdAt) ?? createdAt,
            );
            cache.run(lastMessageId, session.id, seq, Buffer.byteLength(partsJson));
          }
        });
        if (!done) await new Promise<void>((resolve) => setImmediate(resolve));
      }
      check();
      const imported = this.runInSavepoint(() => {
        check();
        this.database
          .prepare(
            "update sessions set provider_id=?, model_id=?, workspace_path=?, created_at=?, updated_at=?, last_opened_at=?, archived=? where id=?",
          )
          .run(
            input.providerId,
            input.modelId,
            input.workspacePath,
            createdAt,
            updatedAt,
            now,
            input.archived ? 1 : 0,
            session.id,
          );
        this.setSetting(`history.import.${session.id}`, {
          ...input.provenance,
          sessionId: session.id,
          importedAt: now,
          throughSeq: seq,
          throughId: lastMessageId,
        });
        this.database
          .prepare("delete from history_import_pending_v1 where session_id=?")
          .run(session.id);
        const saved = this.getSession(session.id);
        if (!saved) throw new Error("历史会话保存失败。");
        return saved;
      });
      if (seq) {
        // This is an optional in-memory optimization, not part of committing the import.
        try {
          const revision = this.trackSessionMessageRevision(imported.id);
          this.importedPlainPrefixes.set(imported.id, {
            throughSeq: seq,
            throughId: lastMessageId,
            rewriteRevision: revision.rewriteRevision,
            dataVersion: revision.dataVersion,
          });
        } catch {
          /* The normal bounded history scan remains available. */
        }
      }
      return imported;
    } catch (error) {
      try {
        iterator?.return?.();
      } catch {
        /* Preserve the original failure. */
      }
      await this.discardPendingHistoryImport(session.id);
      throw error;
    } finally {
      this.activeHistoryImports.delete(session.id);
    }
  }

  updateSession(sessionId: string, update: SessionRecordUpdate): SessionView {
    const current = this.getSession(sessionId);
    if (!current) {
      throw new Error("会话不存在。");
    }

    const next = {
      title: update.title ?? current.title,
      agentMode: update.agentMode ?? current.agentMode ?? "code",
      chatGroupId:
        update.chatGroupId === undefined ? (current.chatGroupId ?? null) : update.chatGroupId,
      providerId: update.providerId ?? current.providerId,
      modelId: update.modelId ?? current.modelId,
      agentProfileId: update.agentProfileId ?? current.agentProfileId,
      workspacePath:
        update.workspacePath === undefined ? current.workspacePath : update.workspacePath,
      systemPrompt: update.systemPrompt ?? current.systemPrompt,
      reasoningLevel:
        update.reasoningLevel === undefined ? current.reasoningLevel : update.reasoningLevel,
      permissionMode: update.permissionMode ?? current.permissionMode,
      executionMode: update.executionMode ?? current.executionMode,
      patchOnly: update.patchOnly ?? current.patchOnly,
      status: update.status ?? current.status,
      archived: update.archived ?? current.archived,
      pinned: update.pinned ?? current.pinned,
    };

    this.database
      .prepare(
        `update sessions set
          title = ?, agent_mode = ?, chat_group_id = ?,
          provider_id = ?, model_id = ?, agent_profile_id = ?, workspace_path = ?,
          system_prompt = ?, reasoning_level = ?, permission_mode = ?,
          execution_mode = ?, patch_only = ?,
          status = ?, archived = ?, pinned = ?, updated_at = ?
        where id = ?`,
      )
      .run(
        next.title,
        next.agentMode,
        next.chatGroupId,
        next.providerId,
        next.modelId,
        next.agentProfileId,
        next.workspacePath,
        next.systemPrompt,
        next.reasoningLevel,
        next.permissionMode,
        next.executionMode,
        next.patchOnly ? 1 : 0,
        next.status,
        next.archived ? 1 : 0,
        next.pinned ? 1 : 0,
        new Date().toISOString(),
        sessionId,
      );

    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error("Session update failed.");
    }

    return session;
  }

  removeSession(sessionId: string): void {
    // The session cascade removes the run IDs needed to find their scheduler records.
    this.runInSavepoint(() => {
      this.database
        .prepare(
          `with owned(id) as (select id from runtime_runs where session_id = ?)
           delete from app_settings where key = ? or key in (
             select 'agentTeams.run.' || id from owned union all
             select 'scheduler.children.' || id from owned union all
             select 'scheduler.parentRun.' || id from owned
           )`,
        )
        .run(sessionId, `agentTeams.session.${sessionId}`);
      this.database.prepare("delete from sessions where id = ?").run(sessionId);
    });
    this.database
      .prepare("delete from app_settings where key = ?")
      .run(`permissions.approval.${sessionId}`);
    this.removeSetting(chatNetworkEnabledKey(sessionId));
    for (const name of ["model", "checkpoint", "observation", "view", "snapshot", "basis"])
      this.removeSetting(`context.${name}.${sessionId}`);
    this.removeSetting(`workbench.plan.${sessionId}`);
    this.removeSetting(`workbench.checkpoint.${sessionId}`);
    this.removeSetting(`workbench.queued.${sessionId}`);
    this.removeSetting(`workbench.ledger.${sessionId}`);
    this.removeSetting(`workbench.recovery.${sessionId}`);
    this.removeSetting(`coordination.state.${sessionId}`);
    this.removeSetting(`runSteering.v1.${sessionId}`);
    this.removeSetting(`collaboration.inbox.v1.${sessionId}`);
    this.removeSetting(`subagents.spawnModel.${sessionId}`);
    this.removeSetting(`session.project-context.${sessionId}`);
    this.removeSetting(`history.import.${sessionId}`);
    this.importedPlainPrefixes.delete(sessionId);
    this.removeSetting(`tokenSaver.report.${sessionId}`);
    this.removeSetting(`tokenSaver.usage.${sessionId}`);
    this.removeSetting(`tokenSaver.summary.${sessionId}`);
    this.removeSetting(`tokenSaver.aliases.${sessionId}`);
    this.removeSetting(`tokenSaver.input.${sessionId}`);
    this.removeSetting(`tokenSaver.cache.${sessionId}`);
    this.removeSetting(hostContextKey(sessionId));
    this.removeSetting(composerDraftKey(sessionId));
    this.removeSetting(queuedPromptSettingKey(sessionId));
    this.removeSetting(sessionBuiltinCapabilitiesSettingKey(sessionId));
    this.removeSettingsWithPrefix(composerAttachmentPrefix(sessionId));
    this.removeSettingsWithPrefix(`tool.output.${sessionId}.`);
  }

  touchSession(sessionId: string): void {
    this.database
      .prepare("update sessions set last_opened_at = ? where id = ?")
      .run(new Date().toISOString(), sessionId);
  }

  latestSessionRun(sessionId: string): import("../../shared/domain").SessionRunState | null {
    const runtime = this.database
      .prepare(
        `select id, status, created_at, started_at, completed_at, updated_at
         from runtime_runs where session_id = ?
         order by updated_at desc, rowid desc limit 1`,
      )
      .get(sessionId) as Row | undefined;
    if (runtime)
      return {
        sessionId,
        runId: asString(runtime.id),
        startedAt: asString(runtime.started_at) || asString(runtime.created_at),
        completedAt: asNullableString(runtime.completed_at),
        status: asString(runtime.status) as import("../../shared/runtime").RuntimeRunStatus,
      };
    const started = this.database
      .prepare(
        "select run_id, created_at from trajectories where session_id = ? and type = 'run_started' order by created_at desc, rowid desc limit 1",
      )
      .get(sessionId) as Row | undefined;
    if (!started) return null;
    const finished = this.database
      .prepare(
        "select type, created_at from trajectories where session_id = ? and run_id = ? and type in ('run_completed', 'run_interrupted', 'run_failed') order by sequence desc limit 1",
      )
      .get(sessionId, asString(started.run_id)) as Row | undefined;
    return {
      sessionId,
      runId: asString(started.run_id),
      startedAt: asString(started.created_at),
      completedAt: finished ? asString(finished.created_at) : null,
      status:
        finished?.type === "run_completed"
          ? "completed"
          : finished?.type === "run_failed"
            ? "failed"
            : finished
              ? "interrupted"
              : "running",
    };
  }

  getMessageAnchorSeqs(sessionId: string, ids: string[]): Map<string, number> {
    const lookup = this.database.prepare(
      "select seq from messages where session_id = ? and id = ?",
    );
    const result = new Map<string, number>();
    for (const id of new Set(ids)) {
      const row = lookup.get(sessionId, id) as Row | undefined;
      if (row) result.set(id, asNumber(row.seq));
    }
    return result;
  }

  getLastMessageIdentity(sessionId: string): { id: string; seq: number } | null {
    const row = this.database
      .prepare("select id, seq from messages where session_id = ? order by seq desc limit 1")
      .get(sessionId) as Row | undefined;
    return row ? { id: asString(row.id), seq: asNumber(row.seq) } : null;
  }

  verifiedPlainTextPrefix(sessionId: string): number {
    const marker = this.importedPlainPrefixes.get(sessionId);
    if (!marker) return 0;
    const current = this.trackSessionMessageRevision(sessionId);
    if (
      marker.rewriteRevision !== current.rewriteRevision ||
      marker.dataVersion !== current.dataVersion ||
      !this.hasMessageAtSeq(sessionId, marker.throughSeq, marker.throughId)
    ) {
      this.importedPlainPrefixes.delete(sessionId);
      return 0;
    }
    return marker.throughSeq;
  }

  private ensureToolHistoryCache(): void {
    if (this.toolHistoryCacheReady) return;
    // Rebuildable evidence only: message edits invalidate it on every connection.
    this.database.exec(`
      create table if not exists message_tool_history_cache_v1 (
        message_id text primary key references messages(id) on delete cascade,
        session_id text not null,
        seq integer not null,
        source_bytes integer not null,
        events_json text not null
      );
      create trigger if not exists message_tool_history_cache_insert_v1 after insert on messages
      begin
        delete from message_tool_history_cache_v1 where message_id = new.id;
      end;
      create trigger if not exists message_tool_history_cache_update_v1 after update on messages
      begin
        delete from message_tool_history_cache_v1 where message_id = old.id or message_id = new.id;
      end;
      create trigger if not exists message_tool_history_cache_delete_v1 after delete on messages
      begin
        delete from message_tool_history_cache_v1 where message_id = old.id;
      end;
    `);
    this.toolHistoryCacheReady = true;
  }

  private toolHistoryRows(
    sessionId: string,
    afterSeq: number,
  ): { rows: Row[]; exhausted: boolean } {
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) throw new Error("Invalid history cursor.");
    this.ensureToolHistoryCache();
    const candidates = this.database
      .prepare(
        `select m.id, m.seq, m.created_at, octet_length(m.parts_json) as bytes,
          case when c.source_bytes = octet_length(m.parts_json) and c.session_id = m.session_id
            and c.seq = m.seq then 1 else 0 end as cached_valid,
          octet_length(c.events_json) as cache_bytes
         from messages m left join message_tool_history_cache_v1 c on c.message_id = m.id
         where m.session_id = ? and m.seq > ? order by m.seq asc limit 33`,
      )
      .all(sessionId, afterSeq) as Row[];
    const rows: Row[] = [];
    let bodyBytes = 0;
    let metadataBytes = 0;
    for (const row of candidates.slice(0, 32)) {
      const cached = row.cached_valid === 1;
      const size = asNumber(row.bytes);
      const metadata = cached ? asNumber(row.cache_bytes) : 0;
      if (size > TOOL_HISTORY_ROW_BYTES || metadata > TOOL_HISTORY_METADATA_BYTES)
        throw new Error("历史消息超过工具安全检查的单条预算，无法确认工具状态。");
      if (
        rows.length &&
        ((!cached && bodyBytes + size > TOOL_HISTORY_BATCH_BYTES) ||
          metadataBytes + metadata > TOOL_HISTORY_METADATA_BYTES)
      )
        break;
      if (!cached) bodyBytes += size;
      metadataBytes += metadata;
      rows.push(row);
    }
    return { rows, exhausted: rows.length === candidates.length };
  }

  private cacheToolHistoryRow(sessionId: string, row: Row, events: ToolHistoryEvent[]): void {
    const serialized = JSON.stringify(events);
    if (Buffer.byteLength(serialized) > TOOL_HISTORY_METADATA_BYTES)
      throw new Error("历史工具元数据超过单条安全检查预算。");
    const result = this.database
      .prepare(
        `insert or replace into message_tool_history_cache_v1
          (message_id, session_id, seq, source_bytes, events_json) values (?, ?, ?, ?, ?)`,
      )
      .run(asString(row.id), sessionId, asNumber(row.seq), asNumber(row.bytes), serialized);
    this.toolHistoryCacheWrites += Number(result.changes);
  }

  private withToolHistoryCacheLock<T>(read: () => T): T {
    this.ensureToolHistoryCache();
    const timeout = this.database.prepare("pragma busy_timeout").get() as Row;
    this.database.exec("savepoint tool_history_evidence;");
    try {
      this.database.exec("pragma busy_timeout = 0;");
      // Reserve the writer before checking source revisions; never hold it across a worker await.
      this.database.exec("update message_tool_history_cache_v1 set seq = seq where 0;");
      const result = read();
      this.database.exec("release tool_history_evidence");
      return result;
    } catch (error) {
      this.database.exec("rollback to tool_history_evidence; release tool_history_evidence");
      throw error;
    } finally {
      this.database.exec(`pragma busy_timeout = ${asNumber(timeout.timeout)}`);
    }
  }

  private toolHistoryResult(
    sessionId: string,
    afterSeq: number,
    rows: Row[],
    exhausted: boolean,
    parsed: Map<string, ToolHistoryEvent[]>,
  ): ToolHistoryBatch {
    const events: ToolHistoryEvent[] = [];
    let bytes = 0;
    let lastSeq = afterSeq;
    for (const row of rows) {
      const id = asString(row.id);
      let metadata = parsed.get(id);
      if (metadata) this.cacheToolHistoryRow(sessionId, row, metadata);
      else {
        const cached = this.database
          .prepare(
            "select events_json from message_tool_history_cache_v1 where message_id = ? and octet_length(events_json) <= ?",
          )
          .get(id, TOOL_HISTORY_METADATA_BYTES) as Row | undefined;
        try {
          metadata = JSON.parse(asString(cached?.events_json)) as ToolHistoryEvent[];
        } catch {
          throw new Error("历史工具缓存损坏，无法确认工具状态。");
        }
      }
      if (
        !Array.isArray(metadata) ||
        metadata.some(
          (event) =>
            !event ||
            event.seq !== asNumber(row.seq) ||
            event.createdAt !== asString(row.created_at) ||
            !["tool_call", "tool_result"].includes(event.type) ||
            typeof event.callId !== "string" ||
            !event.callId ||
            (event.type === "tool_call" &&
              (typeof event.name !== "string" || typeof event.arguments !== "string")) ||
            (event.type === "tool_result" && typeof event.isError !== "boolean"),
        )
      )
        throw new Error("历史工具缓存无效，无法确认工具状态。");
      const metadataBytes = Buffer.byteLength(JSON.stringify(metadata));
      if (
        events.length + metadata.length > 4096 ||
        bytes + metadataBytes > TOOL_HISTORY_METADATA_BYTES
      ) {
        if (lastSeq !== afterSeq) return { events, lastSeq, exhausted: false };
        throw new Error("历史工具记录超过单批安全检查预算。");
      }
      bytes += metadataBytes;
      events.push(...metadata);
      lastSeq = asNumber(row.seq);
    }
    return { events, lastSeq, exhausted };
  }

  toolHistoryBatch(sessionId: string, afterSeq: number): ToolHistoryBatch {
    return this.withToolHistoryCacheLock(() => {
      const { rows, exhausted } = this.toolHistoryRows(sessionId, afterSeq);
      const parsed = new Map<string, ToolHistoryEvent[]>();
      const read = this.database.prepare(
        "select parts_json from messages where session_id = ? and seq = ? and id = ? and octet_length(parts_json) = ?",
      );
      for (const row of rows) {
        if (row.cached_valid === 1) continue;
        const body = read.get(
          sessionId,
          asNumber(row.seq),
          asString(row.id),
          asNumber(row.bytes),
        ) as Row | undefined;
        if (!body) throw new Error("检查工具历史期间会话数据发生变化，请重试。");
        parsed.set(
          asString(row.id),
          parseToolHistoryParts(asString(body.parts_json), {
            seq: asNumber(row.seq),
            createdAt: asString(row.created_at),
          }),
        );
      }
      return this.toolHistoryResult(sessionId, afterSeq, rows, exhausted, parsed);
    });
  }

  async toolHistoryBatchAsync(
    sessionId: string,
    afterSeq: number,
    signal?: AbortSignal,
  ): Promise<ToolHistoryBatch> {
    signal?.throwIfAborted();
    const stamp = this.trackSessionMessageRevision(sessionId);
    let { rows, exhausted } = this.toolHistoryRows(sessionId, afterSeq);
    let pending = rows.filter((row) => row.cached_valid !== 1);
    if (pending.reduce((bytes, row) => bytes + asNumber(row.bytes), 0) <= TOOL_HISTORY_INLINE_BYTES)
      return this.toolHistoryBatch(sessionId, afterSeq);
    const databasePath = this.database.location();
    // In-memory fixtures cannot be shared with a read-only worker.
    if (!databasePath) return this.toolHistoryBatch(sessionId, afterSeq);
    const readPending = () =>
      readToolHistoryRows(
        databasePath,
        pending.map((row) => ({
          id: asString(row.id),
          sessionId,
          seq: asNumber(row.seq),
          createdAt: asString(row.created_at),
          bytes: asNumber(row.bytes),
        })),
        signal,
      );
    let parsed: Awaited<ReturnType<typeof readToolHistoryRows>>;
    try {
      parsed = await readPending();
    } catch (cause) {
      signal?.throwIfAborted();
      if (
        pending.length < 2 ||
        !cause ||
        typeof cause !== "object" ||
        !("code" in cause) ||
        cause.code !== "TOOL_HISTORY_METADATA_LIMIT"
      )
        throw cause;
      // Ordinary cold rows share a worker; oversized metadata still advances one
      // complete row without increasing the safety budget or dropping evidence.
      const prefixLength = rows.findIndex((row) => row.cached_valid !== 1) + 1;
      exhausted &&= prefixLength === rows.length;
      rows = rows.slice(0, prefixLength);
      pending = rows.filter((row) => row.cached_valid !== 1);
      parsed = await readPending();
    }
    signal?.throwIfAborted();
    return this.withToolHistoryCacheLock(() => {
      signal?.throwIfAborted();
      const after = this.trackSessionMessageRevision(sessionId);
      if (stamp.revision !== after.revision || stamp.dataVersion !== after.dataVersion)
        throw new Error("检查工具历史期间会话数据发生变化，请重试。");
      if (
        parsed.length !== pending.length ||
        parsed.some(
          (value, index) => value.id !== pending[index]?.id || value.seq !== pending[index]?.seq,
        )
      )
        throw new Error("历史工具检查结果不完整，无法确认工具状态。");
      return this.toolHistoryResult(
        sessionId,
        afterSeq,
        rows,
        exhausted,
        new Map(parsed.map((value) => [value.id, value.events])),
      );
    });
  }

  getLatestDialogueForMemory(sessionId: string): SessionMessage[] {
    const user = this.database
      .prepare(
        "select seq from messages where session_id = ? and role = 'user' order by seq desc limit 1",
      )
      .get(sessionId) as Row | undefined;
    if (!user) return [];
    const userSeq = asNumber(user.seq);
    const rows = this.database
      .prepare(
        `select id, seq, octet_length(parts_json) as bytes from messages
         where session_id = ? and seq > ? and role in ('user','assistant') order by seq desc limit 19`,
      )
      .all(sessionId, userSeq) as Row[];
    const anchor = this.database
      .prepare(
        "select id, seq, octet_length(parts_json) as bytes from messages where session_id = ? and seq = ?",
      )
      .get(sessionId, userSeq) as Row;
    const selected = [anchor, ...rows.reverse()];
    if (selected.reduce((sum, row) => sum + asNumber(row.bytes), 0) > MEMORY_DIALOGUE_MAX_BYTES)
      throw new Error("最近对话超过记忆分析的读取预算。");
    const read = this.database.prepare(
      "select * from messages where session_id = ? and seq = ? and id = ?",
    );
    return selected.map((row) => {
      const saved = read.get(sessionId, asNumber(row.seq), asString(row.id)) as Row | undefined;
      if (!saved) throw new Error("记忆分析时会话历史已变化。");
      return mapStoredMessage(saved);
    });
  }

  getAssistantOutputPrefix(sessionId: string, maxChars: number): string {
    if (!Number.isSafeInteger(maxChars) || maxChars < 1) throw new Error("Invalid output limit.");
    const rows = this.database.prepare(
      `select id, seq, octet_length(parts_json) as bytes from messages
       where session_id = ? and role = 'assistant' order by seq asc`,
    );
    const validate = this.database.prepare(
      `select case when json_valid(parts_json) then json_type(parts_json) else null end as type
       from messages where session_id = ? and seq = ? and id = ?`,
    );
    const parts = this.database.prepare(
      `select case json_extract(part.value, '$.type')
        when 'text' then substr(json_extract(part.value, '$.text'), 1, ?)
        when 'error' then substr(json_extract(part.value, '$.message'), 1, ?) end as content,
        case json_extract(part.value, '$.type')
        when 'text' then length(json_extract(part.value, '$.text'))
        when 'error' then length(json_extract(part.value, '$.message')) end as content_length
       from messages, json_each(messages.parts_json) as part
       where messages.session_id = ? and messages.seq = ? and messages.id = ?
         and case when part.type = 'object' then json_extract(part.value, '$.type') end in ('text', 'error')
       order by cast(part.key as integer) asc`,
    );
    let prefix = "";
    let hasPart = false;
    let started = false;
    for (const item of rows.iterate(sessionId)) {
      const row = item as Row;
      const seq = asNumber(row.seq);
      const id = asString(row.id);
      if (asNumber(row.bytes) > TOOL_HISTORY_ROW_BYTES)
        throw new Error("子 Agent 单条输出超过读取预算。");
      const valid = validate.get(sessionId, seq, id) as Row | undefined;
      if (valid?.type !== "array") throw new Error("子 Agent 的历史消息损坏。");
      for (const itemPart of parts.iterate(maxChars + 1, maxChars + 1, sessionId, seq, id)) {
        const part = itemPart as Row;
        const content = asString(part.content);
        const clipped = asNumber(part.content_length) > Array.from(content).length;
        if (clipped && !/\S/u.test(content)) throw new Error("子 Agent 输出前导空白超过读取预算。");
        let chunk = `${hasPart ? "\n\n" : ""}${content}`;
        hasPart = true;
        if (!started) {
          chunk = chunk.trimStart();
          if (!chunk) continue;
          started = true;
        }
        const take = Math.max(0, maxChars - prefix.length);
        prefix += chunk.slice(0, take);
        if (prefix.length === maxChars && (/\S$/u.test(prefix) || /\S/u.test(chunk.slice(take))))
          return prefix;
        if (clipped) throw new Error("子 Agent 输出需要超过读取预算才能确认尾部空白。");
      }
    }
    return prefix.trimEnd();
  }

  getAssistantFinalOutput(sessionId: string, maxChars: number): AssistantFinalOutput {
    if (!Number.isSafeInteger(maxChars) || maxChars < 1 || maxChars > SUBAGENT_FINAL_MAX_CHARS)
      throw new Error("Invalid output limit.");
    const rows = this.database.prepare(
      `select id, seq, octet_length(parts_json) as bytes from messages
       where session_id = ? and role = 'assistant' order by seq desc limit ?`,
    );
    const validate = this.database.prepare(
      `select case when json_valid(parts_json) then json_type(parts_json) else null end as type
       from messages where session_id = ? and seq = ? and id = ?`,
    );
    const parts = this.database.prepare(
      `select case json_extract(part.value, '$.type')
        when 'text' then substr(json_extract(part.value, '$.text'), 1, ?)
        when 'error' then substr(json_extract(part.value, '$.message'), 1, ?) end as content,
        case json_extract(part.value, '$.type')
        when 'text' then length(json_extract(part.value, '$.text'))
        when 'error' then length(json_extract(part.value, '$.message')) end as content_length,
        case json_extract(part.value, '$.type')
        when 'text' then instr(json_extract(part.value, '$.text'), char(0))
        when 'error' then instr(json_extract(part.value, '$.message'), char(0)) end as nul_pos
       from messages, json_each(messages.parts_json) as part
       where messages.session_id = ? and messages.seq = ? and messages.id = ?
         and case when part.type = 'object' then json_extract(part.value, '$.type') end in ('text', 'error')
       order by cast(part.key as integer) asc limit ?`,
    );
    let scannedBytes = 0;
    let scannedMessages = 0;
    for (const item of rows.iterate(sessionId, SUBAGENT_FINAL_SCAN_MAX_MESSAGES + 1)) {
      const row = item as Row;
      const seq = asNumber(row.seq);
      const id = asString(row.id);
      const bytes = asNumber(row.bytes);
      if (
        scannedMessages >= SUBAGENT_FINAL_SCAN_MAX_MESSAGES ||
        bytes > SUBAGENT_FINAL_SCAN_MAX_BYTES - scannedBytes
      )
        return {
          output: "",
          messageId: null,
          seq: null,
          truncated: true,
          scanLimited: true,
          unscannedSeq: seq,
        };
      scannedMessages += 1;
      scannedBytes += bytes;
      const valid = validate.get(sessionId, seq, id) as Row | undefined;
      if (valid?.type !== "array") throw new Error("子 Agent 的历史消息损坏。");

      let output = "";
      let partCount = 0;
      let truncated = false;
      for (const itemPart of parts.iterate(
        maxChars + 1,
        maxChars + 1,
        sessionId,
        seq,
        id,
        SUBAGENT_FINAL_SCAN_MAX_PARTS + 1,
      )) {
        if (partCount >= SUBAGENT_FINAL_SCAN_MAX_PARTS) {
          truncated = true;
          break;
        }
        const part = itemPart as Row;
        const content = asString(part.content);
        const clipped =
          asNumber(part.content_length) > Array.from(content).length || asNumber(part.nul_pos) > 0;
        const chunk = `${partCount > 0 ? "\n\n" : ""}${content}`;
        partCount += 1;
        const remaining = maxChars - output.length;
        if (chunk.length > remaining) {
          let end = remaining;
          if (
            end > 0 &&
            /[\uD800-\uDBFF]/u.test(chunk[end - 1] ?? "") &&
            /[\uDC00-\uDFFF]/u.test(chunk[end] ?? "")
          )
            end -= 1;
          output += chunk.slice(0, end);
          truncated = true;
          break;
        }
        output += chunk;
        if (clipped) {
          truncated = true;
          break;
        }
      }
      output = output.trim();
      if (output || truncated)
        return { output, messageId: id, seq, truncated, scanLimited: false, unscannedSeq: null };
    }
    return {
      output: "",
      messageId: null,
      seq: null,
      truncated: false,
      scanLimited: false,
      unscannedSeq: null,
    };
  }

  getMessages(sessionId: string): SessionMessage[] {
    const rows = this.database
      .prepare("select * from messages where session_id = ? order by seq asc")
      .all(sessionId) as Row[];

    return rows.map(mapStoredMessage);
  }

  getLastMessageSeq(sessionId: string): number {
    const row = this.database
      .prepare("select seq from messages where session_id = ? order by seq desc limit 1")
      .get(sessionId) as Row | undefined;
    return row ? asNumber(row.seq) : 0;
  }

  getLastMessageAnchor(sessionId: string): { id: string; seq: number } | null {
    const row = this.database
      .prepare("select id, seq from messages where session_id = ? order by seq desc limit 1")
      .get(sessionId) as Row | undefined;
    return row ? { id: asString(row.id), seq: asNumber(row.seq) } : null;
  }

  getLatestMessageByRole(sessionId: string, role: SessionMessage["role"]): SessionMessage | null {
    const row = this.database
      .prepare("select * from messages where session_id = ? and role = ? order by seq desc limit 1")
      .get(sessionId, role) as Row | undefined;
    return row ? mapStoredMessage(row) : null;
  }

  getFirstMessageByRole(sessionId: string, role: SessionMessage["role"]): SessionMessage | null {
    const row = this.database
      .prepare("select * from messages where session_id = ? and role = ? order by seq asc limit 1")
      .get(sessionId, role) as Row | undefined;
    return row ? mapStoredMessage(row) : null;
  }

  hasAtLeastMessages(sessionId: string, count: number): boolean {
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid message count.");
    if (count === 0) return true;
    return Boolean(
      this.database
        .prepare("select 1 from messages where session_id = ? limit 1 offset ?")
        .get(sessionId, count - 1),
    );
  }

  getMessageStorageStats(sessionId: string, afterSeq = 0): { count: number; bytes: number } {
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0)
      throw new Error("Invalid message sequence.");
    const row = this.database
      .prepare(
        "select count(*) as count, coalesce(sum(octet_length(parts_json)), 0) as bytes from messages where session_id = ? and seq > ?",
      )
      .get(sessionId, afterSeq) as Row;
    return { count: asNumber(row.count), bytes: asNumber(row.bytes) };
  }

  getMessageStorageSample(
    sessionId: string,
    afterSeq = 0,
  ): { count: number; bytes: number; sampled: boolean } {
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0)
      throw new Error("Invalid message sequence.");
    const first = this.database
      .prepare(
        `select count(*) as count, coalesce(sum(bytes), 0) as bytes from (
          select octet_length(parts_json) as bytes from messages
          where session_id = ? and seq > ? order by seq asc limit 1000
        )`,
      )
      .get(sessionId, afterSeq) as Row;
    const count = asNumber(first.count);
    const bytes = asNumber(first.bytes);
    if (count < 1000) return { count, bytes, sampled: false };
    const last = this.database
      .prepare(
        `select count(*) as count, coalesce(sum(bytes), 0) as bytes, max(seq) as last_seq from (
          select seq, octet_length(parts_json) as bytes from messages
          where session_id = ? and seq > ? order by seq desc limit 64
        )`,
      )
      .get(sessionId, afterSeq) as Row;
    const estimatedCount = Math.max(count, asNumber(last.last_seq) - afterSeq);
    const estimatedBytes = Math.min(
      Number.MAX_SAFE_INTEGER,
      Math.max(
        bytes,
        asNumber(last.bytes),
        Math.round(
          ((bytes + asNumber(last.bytes)) / (count + asNumber(last.count))) * estimatedCount,
        ),
      ),
    );
    return { count: estimatedCount, bytes: estimatedBytes, sampled: true };
  }

  getLastUserMessageStorageBytes(sessionId: string, throughSeq: number): number {
    if (!Number.isSafeInteger(throughSeq) || throughSeq < 0)
      throw new Error("Invalid message sequence.");
    const row = this.database
      .prepare(
        "select octet_length(parts_json) as bytes from messages where session_id = ? and role = 'user' and seq <= ? order by seq desc limit 1",
      )
      .get(sessionId, throughSeq) as Row | undefined;
    return row ? asNumber(row.bytes) : 0;
  }

  getLatestUserMessageStorageStats(sessionId: string): { seq: number; bytes: number } | null {
    const row = this.database
      .prepare(
        "select seq, octet_length(parts_json) as bytes from messages where session_id = ? and role = 'user' order by seq desc limit 1",
      )
      .get(sessionId) as Row | undefined;
    return row ? { seq: asNumber(row.seq), bytes: asNumber(row.bytes) } : null;
  }

  getRecentUserMessageStorageStats(sessionId: string): { seq: number; bytes: number } | null {
    const row = this.database
      .prepare(
        `with recent as materialized (
          select seq, role from messages where session_id = ? order by seq desc limit 1000
        )
        select recent.seq, octet_length(messages.parts_json) as bytes
        from recent join messages on messages.session_id = ? and messages.seq = recent.seq
        where recent.role = 'user' order by recent.seq desc limit 1`,
      )
      .get(sessionId, sessionId) as Row | undefined;
    return row ? { seq: asNumber(row.seq), bytes: asNumber(row.bytes) } : null;
  }

  hasMessageAtSeq(sessionId: string, seq: number, messageId: string): boolean {
    return Boolean(
      this.database
        .prepare("select 1 from messages where session_id = ? and seq = ? and id = ?")
        .get(sessionId, seq, messageId),
    );
  }

  messageMutationStamp(): string {
    const changes = this.database.prepare("select total_changes() as value").get() as Row;
    const dataVersion = this.database.prepare("pragma data_version").get() as Row;
    // Derived evidence does not change task/claim state; authoritative and external writes still do.
    return `${asNumber(changes.value) - this.toolHistoryCacheWrites}:${asNumber(dataVersion.data_version)}`;
  }

  /** Durable, session-scoped identity; triggers also invalidate same-size external edits. */
  getSessionHistoryRevision(sessionId: string): SessionHistoryRevision {
    if (!this.historyRevisionReady) {
      this.database.exec("savepoint initialize_history_revisions");
      try {
        this.database.exec(`
        create table if not exists session_message_revisions_v1 (
          session_id text primary key,
          epoch text not null,
          revision integer not null,
          rewrite_revision integer not null default 0
        );
      `);
        const columns = this.database
          .prepare("pragma table_info(session_message_revisions_v1)")
          .all() as Row[];
        if (!columns.some((column) => column.name === "rewrite_revision"))
          this.database.exec(
            "alter table session_message_revisions_v1 add column rewrite_revision integer not null default 0",
          );
        this.database.exec(`
        drop trigger if exists session_message_revision_insert_v1;
        drop trigger if exists session_message_revision_update_v1;
        drop trigger if exists session_message_revision_delete_v1;
        create trigger if not exists session_message_revision_insert_v1 after insert on messages
        begin
          insert into session_message_revisions_v1 (session_id, epoch, revision, rewrite_revision)
            values (new.session_id, lower(hex(randomblob(16))), 1,
              case when exists (
                select 1 from messages where session_id = new.session_id and seq > new.seq
              ) then 1 else 0 end)
            on conflict(session_id) do update set revision = revision + 1,
              rewrite_revision = rewrite_revision + excluded.rewrite_revision;
        end;
        create trigger if not exists session_message_revision_update_v1 after update on messages
        begin
          insert into session_message_revisions_v1 (session_id, epoch, revision, rewrite_revision)
            values (old.session_id, lower(hex(randomblob(16))), 1, 1)
            on conflict(session_id) do update set revision = revision + 1,
              rewrite_revision = rewrite_revision + 1;
          insert into session_message_revisions_v1 (session_id, epoch, revision, rewrite_revision)
            select new.session_id, lower(hex(randomblob(16))), 1, 1
            where new.session_id != old.session_id
            on conflict(session_id) do update set revision = revision + 1,
              rewrite_revision = rewrite_revision + 1;
        end;
        create trigger if not exists session_message_revision_delete_v1 after delete on messages
        begin
          insert into session_message_revisions_v1 (session_id, epoch, revision, rewrite_revision)
            values (old.session_id, lower(hex(randomblob(16))), 1, 1)
            on conflict(session_id) do update set revision = revision + 1,
              rewrite_revision = rewrite_revision + 1;
        end;
      `);
        this.database.exec("release initialize_history_revisions");
        this.historyRevisionReady = true;
      } catch (error) {
        this.database.exec(
          "rollback to initialize_history_revisions; release initialize_history_revisions",
        );
        throw error;
      }
    }
    this.database
      .prepare(
        `insert or ignore into session_message_revisions_v1 (session_id, epoch, revision)
         values (?, lower(hex(randomblob(16))), 0)`,
      )
      .run(sessionId);
    const row = this.database
      .prepare(
        "select epoch, revision, rewrite_revision from session_message_revisions_v1 where session_id = ?",
      )
      .get(sessionId) as Row;
    return {
      epoch: asString(row.epoch),
      revision: asNumber(row.revision),
      rewriteRevision: asNumber(row.rewrite_revision),
    };
  }

  /** Track session message writes on this connection; external writes conservatively invalidate via data_version. */
  trackSessionMessageRevision(sessionId: string): SessionMessageRevision {
    this.database.exec(`
      create temp table if not exists compaction_message_watch (
        session_id text primary key, token text, revision integer not null, rewrite_revision integer not null
      );
      create temp trigger if not exists compaction_watch_insert after insert on main.messages
      begin
        update compaction_message_watch set revision = revision + 1,
          rewrite_revision = rewrite_revision + case when exists (
            select 1 from main.messages where session_id = new.session_id and seq > new.seq
          ) then 1 else 0 end
        where session_id = new.session_id;
      end;
      create temp trigger if not exists compaction_watch_update after update on main.messages
      begin
        update compaction_message_watch set revision = revision + 1, rewrite_revision = rewrite_revision + 1
        where session_id = old.session_id or session_id = new.session_id;
      end;
      create temp trigger if not exists compaction_watch_delete after delete on main.messages
      begin
        update compaction_message_watch set revision = revision + 1, rewrite_revision = rewrite_revision + 1
        where session_id = old.session_id;
      end;
    `);
    this.database
      .prepare(
        "insert or ignore into compaction_message_watch (session_id, token, revision, rewrite_revision) values (?, null, 0, 0)",
      )
      .run(sessionId);
    const tracked = this.database
      .prepare(
        "select revision, rewrite_revision from compaction_message_watch where session_id = ?",
      )
      .get(sessionId) as Row;
    const row = this.database.prepare("pragma data_version").get() as Row;
    return {
      revision: asNumber(tracked.revision),
      rewriteRevision: asNumber(tracked.rewrite_revision),
      dataVersion: asNumber(row.data_version),
    };
  }

  beginCompactionWatch(sessionId: string): CompactionWatch {
    const tracked = this.trackSessionMessageRevision(sessionId);
    const token = randomUUID();
    const result = this.database
      .prepare(
        "update compaction_message_watch set token = ? where session_id = ? and token is null",
      )
      .run(token, sessionId);
    if (!result.changes) throw new Error("此会话的上下文压缩已在进行中。");
    return { sessionId, token, revision: tracked.revision, dataVersion: tracked.dataVersion };
  }

  isCompactionWatchCurrent(watch: CompactionWatch): boolean {
    const row = this.database
      .prepare("select revision from compaction_message_watch where session_id = ? and token = ?")
      .get(watch.sessionId, watch.token) as Row | undefined;
    const dataVersion = this.database.prepare("pragma data_version").get() as Row;
    return (
      Boolean(row) &&
      asNumber(row?.revision) === watch.revision &&
      asNumber(dataVersion.data_version) === watch.dataVersion
    );
  }

  endCompactionWatch(watch: CompactionWatch): void {
    this.database
      .prepare(
        "update compaction_message_watch set token = null where session_id = ? and token = ?",
      )
      .run(watch.sessionId, watch.token);
  }

  commitCompactionCheckpoint(
    watch: CompactionWatch,
    expectedCheckpoint: unknown,
    expectedHostContext: unknown,
    checkpoint: unknown,
    afterWrite: () => void,
  ): boolean {
    this.database.exec("savepoint commit_context_checkpoint");
    try {
      const sessionId = watch.sessionId;
      if (
        !this.isCompactionWatchCurrent(watch) ||
        JSON.stringify(this.getSetting(`context.checkpoint.${sessionId}`)) !==
          JSON.stringify(expectedCheckpoint) ||
        JSON.stringify(this.getSetting(hostContextKey(sessionId))) !==
          JSON.stringify(expectedHostContext)
      ) {
        this.database.exec(
          "rollback to commit_context_checkpoint; release commit_context_checkpoint",
        );
        return false;
      }
      this.setSetting(`context.checkpoint.${sessionId}`, checkpoint);
      afterWrite();
      this.database.exec("release commit_context_checkpoint");
      return true;
    } catch (error) {
      this.database.exec(
        "rollback to commit_context_checkpoint; release commit_context_checkpoint",
      );
      throw error;
    }
  }

  compactionHistoryPage(
    sessionId: string,
    afterSeq: number,
    maxMessages: number,
    maxBytes: number,
  ): CompactionHistoryPage {
    if (
      !Number.isSafeInteger(afterSeq) ||
      afterSeq < 0 ||
      !Number.isSafeInteger(maxMessages) ||
      maxMessages < 1 ||
      maxMessages > 256 ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1 ||
      maxBytes > 8 * 1024 * 1024
    )
      throw new Error("Invalid compaction history budget.");
    const rows = this.database
      .prepare(
        `select id, session_id, seq, role, created_at, octet_length(parts_json) as bytes
         from messages where session_id = ? and seq > ? order by seq asc limit ?`,
      )
      .all(sessionId, afterSeq, maxMessages + 1) as Row[];
    const read = this.database.prepare(
      "select parts_json from messages where session_id = ? and seq = ? and id = ? and octet_length(parts_json) <= ?",
    );
    const messages: SessionMessage[] = [];
    let bytes = 0;
    for (const row of rows.slice(0, maxMessages)) {
      const size = asNumber(row.bytes);
      if (size > maxBytes && !messages.length)
        throw new Error(
          `单条历史消息超过压缩读取预算（序号 ${asNumber(row.seq)}）；原始记录已保留。`,
        );
      if (bytes + size > maxBytes) break;
      const body = read.get(sessionId, asNumber(row.seq), asString(row.id), maxBytes) as
        | Row
        | undefined;
      if (!body) throw new Error("历史消息在读取时发生变化，原始记录已保留，请重试。");
      messages.push(mapStoredMessage({ ...row, parts_json: body.parts_json }));
      bytes += size;
    }
    return { messages, hasMore: messages.length < rows.length, bytes };
  }

  compactionRecentHistoryPage(
    sessionId: string,
    beforeSeq: number,
    maxMessages: number,
    maxBytes: number,
    afterSeq = 0,
  ): CompactionRecentHistoryPage {
    if (
      !Number.isSafeInteger(beforeSeq) ||
      beforeSeq < 1 ||
      !Number.isSafeInteger(afterSeq) ||
      afterSeq < 0 ||
      !Number.isSafeInteger(maxMessages) ||
      maxMessages < 1 ||
      maxMessages > 256 ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1 ||
      maxBytes > 8 * 1024 * 1024
    )
      throw new Error("Invalid recent history budget.");
    const rows = this.database
      .prepare(
        `select id, session_id, seq, role, created_at, octet_length(parts_json) as bytes
         from messages where session_id = ? and seq < ? and seq > ? order by seq desc limit ?`,
      )
      .all(sessionId, beforeSeq, afterSeq, maxMessages + 1) as Row[];
    const read = this.database.prepare(
      "select parts_json from messages where session_id = ? and seq = ? and id = ? and octet_length(parts_json) <= ?",
    );
    const messages: SessionMessage[] = [];
    let bytes = 0;
    let blockedBySize = false;
    for (const row of rows.slice(0, maxMessages)) {
      const size = asNumber(row.bytes);
      if (bytes + size > maxBytes) {
        blockedBySize = true;
        break;
      }
      const body = read.get(sessionId, asNumber(row.seq), asString(row.id), maxBytes) as
        | Row
        | undefined;
      if (!body) throw new Error("历史消息在读取时发生变化，原始记录已保留，请重试。");
      messages.push(mapStoredMessage({ ...row, parts_json: body.parts_json }));
      bytes += size;
    }
    return {
      messages: messages.reverse(),
      bytes,
      hasMore: messages.length < rows.length,
      blockedBySize,
    };
  }

  compactionImportedHistoryExcerpt(
    sessionId: string,
    beforeSeq: number,
    latestUserSeq: number,
    maxCharacters: number,
  ): { message: SessionMessage; hasOlder: boolean } | null {
    if (
      !Number.isSafeInteger(beforeSeq) ||
      beforeSeq < 1 ||
      !Number.isSafeInteger(latestUserSeq) ||
      latestUserSeq < 1 ||
      !Number.isSafeInteger(maxCharacters) ||
      maxCharacters < 512 ||
      maxCharacters > 32_768
    )
      throw new Error("Invalid imported history excerpt budget.");
    const provenance = this.getSetting(`history.import.${sessionId}`) as {
      throughSeq?: unknown;
      throughId?: unknown;
      importedAt?: unknown;
    } | null;
    if (!provenance) return null;
    const row = this.database
      .prepare(
        `select id, session_id, seq, role, created_at from messages
         where session_id = ? and seq < ? order by seq desc limit 1`,
      )
      .get(sessionId, beforeSeq) as Row | undefined;
    // Never abbreviate a current request or a live structured tool exchange.
    if (
      !row ||
      (row.role !== "assistant" && row.role !== "user") ||
      asNumber(row.seq) >= latestUserSeq
    )
      return null;
    if (Number.isSafeInteger(provenance.throughSeq) && typeof provenance.throughId === "string") {
      if (
        asNumber(row.seq) > (provenance.throughSeq as number) ||
        !this.database
          .prepare("select 1 from messages where session_id = ? and seq = ? and id = ?")
          .get(sessionId, provenance.throughSeq as number, provenance.throughId)
      )
        return null;
    } else if (
      typeof provenance.importedAt !== "string" ||
      !Number.isFinite(Date.parse(provenance.importedAt)) ||
      !Number.isFinite(Date.parse(asString(row.created_at))) ||
      Date.parse(asString(row.created_at)) >= Date.parse(provenance.importedAt)
    ) {
      // Older import metadata has no through-anchor. Only pre-import records
      // are eligible; any ambiguous or post-import message remains untouched.
      return null;
    }
    const half = Math.floor(maxCharacters / 2);
    const excerpt = this.database
      .prepare(
        `select length(json_extract(parts_json, '$[0].text')) as characters,
                substr(json_extract(parts_json, '$[0].text'), 1, ?) as head,
                substr(json_extract(parts_json, '$[0].text'), -?) as tail,
                exists(select 1 from messages older where older.session_id = messages.session_id
                       and older.seq < messages.seq) as has_older
         from messages where session_id = ? and id = ? and seq = ?
         and json_valid(parts_json) and json_array_length(parts_json) = 1
         and json_extract(parts_json, '$[0].type') = 'text'
         and json_type(parts_json, '$[0].text') = 'text'`,
      )
      .get(half, half, sessionId, asString(row.id), asNumber(row.seq)) as Row | undefined;
    if (!excerpt || asNumber(excerpt.characters) <= maxCharacters) return null;
    const omitted = asNumber(excerpt.characters) - half * 2;
    const text = `${asString(excerpt.head)}\n\n[Imported historical text excerpt: ${omitted} characters omitted from the middle of source message ${asString(row.id)} (sequence ${asNumber(row.seq)}). The complete original remains local. Do not infer facts, results or permissions from the omitted text.]\n\n${asString(excerpt.tail)}`;
    return {
      message: {
        id: asString(row.id),
        sessionId,
        seq: asNumber(row.seq),
        role: row.role as "assistant" | "user",
        createdAt: asString(row.created_at),
        parts: [{ type: "text", text }],
      },
      hasOlder: Boolean(excerpt.has_older),
    };
  }

  compactionLatestUserPage(
    sessionId: string,
    beforeSeq: number,
  ): { message: SessionMessage | null; nextBeforeSeq: number | null } {
    const rows = this.database
      .prepare(
        `select id, session_id, seq, role, created_at, octet_length(parts_json) as bytes
         from messages where session_id = ? and seq < ? order by seq desc limit 256`,
      )
      .all(sessionId, beforeSeq) as Row[];
    const row = rows.find((entry) => entry.role === "user");
    if (!row)
      return {
        message: null,
        nextBeforeSeq: rows.length === 256 ? asNumber(rows.at(-1)?.seq) : null,
      };
    const maxBytes = 8 * 1024 * 1024;
    if (asNumber(row.bytes) > maxBytes)
      throw new Error("最新用户消息超过压缩读取预算；原始记录已保留，请缩小该输入。");
    const body = this.database
      .prepare(
        "select parts_json from messages where session_id = ? and seq = ? and id = ? and octet_length(parts_json) <= ?",
      )
      .get(sessionId, asNumber(row.seq), asString(row.id), maxBytes) as Row | undefined;
    if (!body) throw new Error("最新用户消息在读取时发生变化，原始记录已保留，请重试。");
    return {
      message: mapStoredMessage({ ...row, parts_json: body.parts_json }),
      nextBeforeSeq: null,
    };
  }

  messageExternalVersion(): number {
    const row = this.database.prepare("pragma data_version").get() as Row;
    return asNumber(row.data_version);
  }

  messagePage(input: SessionMessagePageInput): SessionMessagePage {
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      typeof input.sessionId !== "string" ||
      !input.sessionId ||
      input.sessionId.length > 200 ||
      (input.beforeSeq !== undefined &&
        (!Number.isSafeInteger(input.beforeSeq) || input.beforeSeq < 0)) ||
      (input.afterSeq !== undefined &&
        (!Number.isSafeInteger(input.afterSeq) || input.afterSeq < 0)) ||
      (input.aroundMessageId !== undefined &&
        (typeof input.aroundMessageId !== "string" ||
          !input.aroundMessageId ||
          input.aroundMessageId.length > 200)) ||
      (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1)) ||
      (input.includeQuestions !== undefined && typeof input.includeQuestions !== "boolean") ||
      (input.totalHint !== undefined &&
        (!Number.isSafeInteger(input.totalHint) ||
          input.totalHint < 0 ||
          (input.beforeSeq === undefined && input.afterSeq === undefined))) ||
      [input.beforeSeq, input.afterSeq, input.aroundMessageId].filter(
        (value) => value !== undefined,
      ).length > 1
    )
      throw new Error("Invalid message page request.");

    if (!this.database.prepare("select 1 from sessions where id = ?").get(input.sessionId))
      throw new Error("Session not found.");

    const limit = Math.min(input.limit ?? MESSAGE_PAGE_DEFAULT_LIMIT, MESSAGE_PAGE_MAX_LIMIT);
    const sessionId = input.sessionId;
    const columns =
      "id, session_id, seq, role, created_at, octet_length(parts_json) as bytes, case when json_valid(parts_json) then substr(json_extract(parts_json, '$[0].text'), 1, 2) else '' end as first_text";
    const readRows = (comparison: "<" | ">", seq: number, order: "asc" | "desc") =>
      this.database
        .prepare(
          `select ${columns} from messages where session_id = ? and seq ${comparison} ? order by seq ${order} limit ?`,
        )
        .all(sessionId, seq, limit) as Row[];

    let candidates: Row[];
    let alternateSides = false;
    if (input.aroundMessageId !== undefined) {
      const anchor = this.database
        .prepare(`select ${columns} from messages where session_id = ? and id = ?`)
        .get(sessionId, input.aroundMessageId) as Row | undefined;
      if (!anchor) throw new Error("Message not found in this session.");
      const before = readRows("<", asNumber(anchor.seq), "desc");
      const after = readRows(">", asNumber(anchor.seq), "asc");
      candidates = [anchor];
      for (let index = 0; index < Math.max(before.length, after.length); index++) {
        const earlier = before[index];
        const later = after[index];
        if (earlier) candidates.push(earlier);
        if (later) candidates.push(later);
      }
      alternateSides = true;
    } else if (input.afterSeq !== undefined) {
      candidates = readRows(">", input.afterSeq, "asc");
    } else {
      candidates =
        input.beforeSeq === undefined
          ? (this.database
              .prepare(
                `select ${columns} from messages where session_id = ? order by seq desc limit ?`,
              )
              .all(sessionId, limit) as Row[])
          : readRows("<", input.beforeSeq, "desc");
    }

    const hasAttachment = this.database.prepare(
      `select exists(
         select 1 from messages, json_each(messages.parts_json) part
         where messages.session_id = ? and messages.seq = ? and messages.id = ?
           and json_extract(part.value, '$.type') = 'attachment'
       ) as value`,
    );
    const serializedAttachmentParts = this.database.prepare(
      `select case when json_valid(parts_json) and json_array_length(parts_json) = 1
          and json_extract(parts_json, '$[0].type') = 'text'
          and substr(json_extract(parts_json, '$[0].text'), 1, 2) = '[{'
          and json_valid(json_extract(parts_json, '$[0].text'))
          and json_type(json_extract(parts_json, '$[0].text')) = 'array'
          and exists(
            select 1
            from json_each(json_extract(parts_json, '$[0].text')) nested_part
            where json_extract(nested_part.value, '$.type') = 'attachment'
          )
        then json_extract(parts_json, '$[0].text') else null end as parts_json
       from messages
       where session_id = ? and seq = ? and id = ? and role = 'user'
         and octet_length(parts_json) <= ?`,
    );
    const pageParts = this.database.prepare(
      `with source_parts as (
         select part.value as part_json, cast(part.key as integer) as part_index,
           coalesce(nullif(json_extract(part.value, '$.attachment.dataUrl'), ''),
                    json_extract(part.value, '$.attachment.data')) as attachment_data,
           nullif(trim(json_extract(part.value, '$.attachment.mimeType')), '') as declared_mime,
           nullif(trim(json_extract(part.value, '$.attachment.name')), '') as declared_name
         from messages, json_each(messages.parts_json) part
         where messages.session_id = ? and messages.seq = ? and messages.id = ?
        ), metadata as (
         select *, case
           when instr(attachment_data, ';base64,') > 0 then lower(case
             when substr(attachment_data, 1, 5) = 'data:'
               then substr(attachment_data, 6, instr(attachment_data, ';base64,') - 6)
             else substr(attachment_data, 1, instr(attachment_data, ';base64,') - 1)
           end)
           else null
          end as payload_mime,
          case when instr(attachment_data, ';base64,') > 0
            then substr(attachment_data, instr(attachment_data, ';base64,') + 8)
            else null
          end as payload_base64
         from source_parts
       ), normalized as (
          select *,
            coalesce(payload_mime, declared_mime, 'application/octet-stream') as mime_type,
            case when payload_base64 is not null and length(payload_base64) > 0
              and length(payload_base64) % 4 = 0
              then (length(payload_base64) / 4) * 3 - case
                when substr(payload_base64, -2) = '==' then 2
                when substr(payload_base64, -1) = '=' then 1
                else 0
              end
              else null
            end as payload_size
         from metadata
       )
       select json_group_array(json(part_json)) as parts_json from (
         select case when json_extract(part_json, '$.type') = 'attachment' then
           json_set(
             json_remove(
               part_json,
               '$.attachment.extractedContent',
               '$.attachment.documentPageImages',
               '$.attachment.data'
             ),
             '$.attachment.dataUrl', '',
             '$.attachment.mimeType', mime_type,
             '$.attachment.size', case
               when payload_size > 0 and payload_size <= ? then payload_size
               else coalesce(json_extract(part_json, '$.attachment.size'), 0)
             end,
             '$.attachment.name', coalesce(declared_name,
               'attachment-' || (part_index + 1) || '.' || case mime_type
                 when 'application/pdf' then 'pdf'
                 when 'audio/mpeg' then 'mp3'
                 when 'audio/wav' then 'wav'
                 when 'image/bmp' then 'bmp'
                 when 'image/gif' then 'gif'
                 when 'image/jpeg' then 'jpg'
                 when 'image/png' then 'png'
                 when 'image/tiff' then 'tif'
                 when 'image/webp' then 'webp'
                 when 'video/mp4' then 'mp4'
                 else 'bin'
               end),
             '$.storedPartIndex', part_index
           )
           else part_json
         end as part_json
         from normalized order by part_index
       )`,
    );
    const messages: SessionMessage[] = [];
    const truncatedMessageIds: string[] = [];
    let remainingBytes = MESSAGE_PAGE_MAX_BYTES;
    let beforeBlocked = false;
    let afterBlocked = false;
    const anchorSeq = alternateSides ? asNumber(candidates[0]?.seq) : 0;
    for (const candidate of candidates) {
      if (messages.length >= limit) break;
      const seq = asNumber(candidate.seq);
      const before = alternateSides && seq < anchorSeq;
      const after = alternateSides && seq > anchorSeq;
      if ((before && beforeBlocked) || (after && afterBlocked)) continue;
      const bytes = asNumber(candidate.bytes);
      const id = asString(candidate.id);
      const attachmentMessage = Boolean(hasAttachment.get(sessionId, seq, id)?.value);
      if (
        !attachmentMessage &&
        asString(candidate.role) === "user" &&
        (bytes > MESSAGE_PAGE_MAX_BYTES || asString(candidate.first_text) === "[{")
      ) {
        const serialized = serializedAttachmentParts.get(
          sessionId,
          seq,
          id,
          MAX_MESSAGE_ATTACHMENT_STORAGE_BYTES,
        ) as Row | undefined;
        const legacyParts = parseSerializedAttachmentMessage(serialized?.parts_json);
        if (legacyParts) {
          const projectedParts = projectMessagePageParts(legacyParts);
          const renderedBytes = Buffer.byteLength(JSON.stringify(projectedParts));
          if (renderedBytes > MESSAGE_PAGE_MAX_BYTES) {
            truncatedMessageIds.push(id);
            messages.push({
              ...mapStoredMessage(candidate),
              parts: [{ type: "text", text: "此消息超过显示预算，原文保留，可按需分段查看。" }],
            });
            continue;
          }
          if (renderedBytes > remainingBytes) {
            if (!alternateSides) break;
            if (before) beforeBlocked = true;
            if (after) afterBlocked = true;
            continue;
          }
          messages.push({ ...mapStoredMessage(candidate), parts: projectedParts });
          remainingBytes -= renderedBytes;
          continue;
        }
      }
      if (
        bytes > MESSAGE_PAGE_MAX_BYTES &&
        (!attachmentMessage || bytes > MAX_MESSAGE_ATTACHMENT_STORAGE_BYTES)
      ) {
        truncatedMessageIds.push(id);
        messages.push({
          ...mapStoredMessage(candidate),
          parts: [{ type: "text", text: "此消息超过显示预算，原文保留，可按需分段查看。" }],
        });
        continue;
      }
      const row = pageParts.get(sessionId, seq, id, MAX_CHAT_ATTACHMENT_BYTES) as Row | undefined;
      if (!row || typeof row.parts_json !== "string")
        throw new Error("Message changed while loading its page.");
      const renderedBytes = Buffer.byteLength(row.parts_json);
      if (renderedBytes > MESSAGE_PAGE_MAX_BYTES) {
        truncatedMessageIds.push(id);
        messages.push({
          ...mapStoredMessage(candidate),
          parts: [{ type: "text", text: "此消息超过显示预算，原文保留，可按需分段查看。" }],
        });
        continue;
      }
      if (renderedBytes > remainingBytes) {
        if (!alternateSides) break;
        if (before) beforeBlocked = true;
        if (after) afterBlocked = true;
        continue;
      }
      messages.push(mapStoredMessage({ ...candidate, parts_json: row.parts_json }));
      remainingBytes -= renderedBytes;
    }
    messages.sort((left, right) => left.seq - right.seq);
    const firstSeq = messages[0]?.seq ?? null;
    const lastSeq = messages.at(-1)?.seq ?? null;
    const hasBefore = this.database.prepare(
      "select 1 from messages where session_id = ? and seq < ? limit 1",
    );
    const hasAfter = this.database.prepare(
      "select 1 from messages where session_id = ? and seq > ? limit 1",
    );
    const total =
      input.totalHint ??
      asNumber(
        (
          this.database
            .prepare("select count(*) as count from messages where session_id = ?")
            .get(sessionId) as Row
        ).count,
      );
    const page: SessionMessagePage = {
      messages,
      hasEarlier: firstSeq !== null ? Boolean(hasBefore.get(sessionId, firstSeq)) : false,
      hasLater: lastSeq !== null ? Boolean(hasAfter.get(sessionId, lastSeq)) : false,
      firstSeq,
      lastSeq,
      total,
      truncatedMessageIds,
    };
    if (input.totalHint !== undefined) page.totalIsEstimate = true;
    if (input.includeQuestions) {
      const content = this.database.prepare(
        "select parts_json from messages where session_id = ? and seq = ? and id = ? and octet_length(parts_json) <= ?",
      );
      const selected = this.database
        .prepare(
          `with numbered as (
            select id, seq, row_number() over (order by seq) as ordinal,
              count(*) over () as total
            from messages where session_id = ? and role = 'user'
          ) select id, seq, ordinal, total from numbered
          where total <= 20 or ordinal = 1 + cast(round(
            round(1.0 * (ordinal - 1) * 19 / (total - 1)) * (total - 1) / 19.0
          ) as integer) order by seq`,
        )
        .all(sessionId) as Row[];
      const totalQuestions = asNumber(selected[0]?.total);
      const questions: SessionQuestionMarker[] = [];
      if (selected.length) {
        for (const item of selected) {
          const ordinal = asNumber(item.ordinal);
          const row = content.get(
            sessionId,
            asNumber(item.seq),
            asString(item.id),
            QUESTION_TITLE_MAX_BYTES,
          ) as Row | undefined;
          const title = row
            ? parseMessageParts(row.parts_json)
                .filter((part): part is Extract<MessagePart, { type: "text" }> =>
                  Boolean(part && part.type === "text" && typeof part.text === "string"),
                )
                .map((part) => part.text)
                .join(" ")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 120)
            : "";
          questions.push({
            id: asString(item.id),
            seq: asNumber(item.seq),
            ordinal,
            title: title || `问题 ${ordinal}`,
          });
        }
      }
      page.questions = questions;
      page.totalQuestions = totalQuestions;
    }
    return page;
  }

  messageTextPage(input: SessionMessageTextInput): SessionMessageTextPage {
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      typeof input.sessionId !== "string" ||
      !input.sessionId ||
      input.sessionId.length > 200 ||
      typeof input.messageId !== "string" ||
      !input.messageId ||
      input.messageId.length > 200 ||
      (input.offset !== undefined &&
        (!Number.isSafeInteger(input.offset) ||
          input.offset < 0 ||
          input.offset > Number.MAX_SAFE_INTEGER - MESSAGE_TEXT_PAGE_CHARACTERS))
    )
      throw new Error("Invalid message text request.");
    if (
      !this.database
        .prepare("select 1 from messages where session_id = ? and id = ?")
        .get(input.sessionId, input.messageId)
    )
      throw new Error("Message not found in this session.");
    const offset = input.offset ?? 0;
    const row = this.database
      .prepare(
        `with source_message as (
           select case when json_valid(parts_json) and json_array_length(parts_json) = 1
               and json_extract(parts_json, '$[0].type') = 'text'
               and substr(json_extract(parts_json, '$[0].text'), 1, 2) = '[{'
               and json_valid(json_extract(parts_json, '$[0].text'))
               and json_type(json_extract(parts_json, '$[0].text')) = 'array'
               and exists(
                 select 1
                 from json_each(json_extract(parts_json, '$[0].text')) nested_part
                 where json_extract(nested_part.value, '$.type') = 'attachment'
               )
             then json_extract(parts_json, '$[0].text')
             else parts_json
           end as parts_json
           from messages
           where session_id = ? and id = ?
             and octet_length(parts_json) <= ?
         ), raw_parts as (
           select cast(part.key as integer) as part_index, part.value as part_json,
             coalesce(nullif(json_extract(part.value, '$.attachment.dataUrl'), ''),
                      json_extract(part.value, '$.attachment.data'), '') as attachment_data,
             nullif(trim(json_extract(part.value, '$.attachment.mimeType')), '') as declared_mime
           from source_message, json_each(source_message.parts_json) part
           where json_extract(part.value, '$.type') in ('text', 'attachment')
         ), metadata as (
           select *, case
             when instr(attachment_data, ';base64,') > 0 then lower(case
               when substr(attachment_data, 1, 5) = 'data:'
                 then substr(attachment_data, 6, instr(attachment_data, ';base64,') - 6)
               else substr(attachment_data, 1, instr(attachment_data, ';base64,') - 1)
             end)
             else null
           end as payload_mime,
           case when instr(attachment_data, ';base64,') > 0
             then substr(attachment_data, instr(attachment_data, ';base64,') + 8)
             else null
           end as payload_base64
           from raw_parts
         ), normalized as (
           select *,
             case when payload_base64 is not null and length(payload_base64) > 0
               and length(payload_base64) % 4 = 0
               then (length(payload_base64) / 4) * 3 - case
                 when substr(payload_base64, -2) = '==' then 2
                 when substr(payload_base64, -1) = '=' then 1
                 else 0
               end
               else null
             end as payload_size
           from metadata
         ), source_parts as (
           select part_index, case
             when json_extract(part_json, '$.type') = 'text'
               then json_extract(part_json, '$.text')
             else '[附件] ' || coalesce(nullif(trim(json_extract(part_json, '$.attachment.name')), ''),
               'attachment-' || (part_index + 1) || '.' || case coalesce(payload_mime, declared_mime)
                 when 'application/pdf' then 'pdf'
                 when 'audio/mpeg' then 'mp3'
                 when 'audio/wav' then 'wav'
                 when 'image/bmp' then 'bmp'
                 when 'image/gif' then 'gif'
                 when 'image/jpeg' then 'jpg'
                 when 'image/png' then 'png'
                 when 'image/tiff' then 'tif'
                 when 'image/webp' then 'webp'
                 when 'video/mp4' then 'mp4'
                 else 'bin'
                end) || '（' || case
                  when payload_size > 0 and payload_size <= ? then payload_size
                  else coalesce(json_extract(part_json, '$.attachment.size'), 0)
                end || ' bytes）'
           end as content
           from normalized
         ), positioned_parts as (
           select part_index, content,
             coalesce(sum(length(content) + 2) over (
               order by part_index rows between unbounded preceding and 1 preceding
             ), 0) as start_at,
             row_number() over (order by part_index) as ordinal,
             count(*) over () as part_count
           from source_parts
         ), segments as (
           select part_index * 2 as segment_order, start_at, content
           from positioned_parts
           union all
           select part_index * 2 + 1, start_at + length(content), char(10) || char(10)
           from positioned_parts where ordinal < part_count
         ), bounds as (
           select coalesce(max(start_at + length(content)), 0) as total_characters from segments
         ), page as (
           select coalesce(group_concat(chunk, ''), '') as text from (
             select substr(content,
                      max(1, ? - start_at + 1),
                      min(length(content), ? + ? - start_at) - max(0, ? - start_at)
                    ) as chunk
             from segments
             where start_at < ? + ? and start_at + length(content) > ?
             order by segment_order
           )
         ) select bounds.total_characters, page.text from bounds, page`,
      )
      .get(
        input.sessionId,
        input.messageId,
        MAX_MESSAGE_ATTACHMENT_STORAGE_BYTES,
        MAX_CHAT_ATTACHMENT_BYTES,
        offset,
        offset,
        MESSAGE_TEXT_PAGE_CHARACTERS,
        offset,
        offset,
        MESSAGE_TEXT_PAGE_CHARACTERS,
        offset,
      ) as Row | undefined;
    if (!row) throw new Error("Message not found in this session.");
    const totalCharacters = asNumber(row.total_characters);
    const nextOffset = offset + MESSAGE_TEXT_PAGE_CHARACTERS;
    return {
      text: asString(row.text),
      offset,
      nextOffset: nextOffset < totalCharacters ? nextOffset : null,
      totalCharacters,
    };
  }

  getSessionMessageAttachment(
    input: SessionMessageAttachmentInput,
  ): SessionMessageAttachmentResult {
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      typeof input.sessionId !== "string" ||
      !input.sessionId ||
      input.sessionId.length > 200 ||
      typeof input.messageId !== "string" ||
      !input.messageId ||
      input.messageId.length > 200 ||
      !Number.isSafeInteger(input.partIndex) ||
      input.partIndex < 0 ||
      input.partIndex >= 1_024
    )
      throw new Error("Invalid message attachment request.");
    const row = this.database
      .prepare(
        `select octet_length(parts_json) as bytes,
                case when octet_length(parts_json) <= ? then parts_json else null end as parts_json
         from messages where session_id = ? and id = ? and role = 'user'`,
      )
      .get(MAX_MESSAGE_ATTACHMENT_STORAGE_BYTES, input.sessionId, input.messageId) as
      | Row
      | undefined;
    if (!row) throw new Error("Message not found in this session.");
    if (asNumber(row.bytes) > MAX_MESSAGE_ATTACHMENT_STORAGE_BYTES)
      throw new Error("Message attachment payload exceeds the safe loading limit.");
    const part = parseMessageParts(row.parts_json)[input.partIndex];
    if (part?.type !== "attachment") throw new Error("Message attachment not found.");
    const normalizedPart = normalizeLegacyStoredAttachment(part, input.partIndex);
    if (normalizedPart?.type !== "attachment")
      throw new Error("Message attachment payload is invalid.");
    const normalizedAttachment = normalizedPart.attachment;
    const dataUrl = normalizedAttachment.dataUrl;
    if (
      normalizedAttachment.kind !== "image" ||
      !Number.isSafeInteger(normalizedAttachment.size) ||
      normalizedAttachment.size <= 0 ||
      normalizedAttachment.size > MAX_CHAT_ATTACHMENT_BYTES ||
      !dataUrl.startsWith("data:image/") ||
      dataUrl.length > Math.ceil((MAX_CHAT_ATTACHMENT_BYTES * 4) / 3) + 1_024
    )
      throw new Error("Message attachment payload is invalid.");
    return { dataUrl };
  }

  getReviewSummaryBatch(sessionId: string, input: ReviewSummaryBatchInput): ReviewSummaryBatch {
    const validInteger = (value: number, minimum: number) =>
      Number.isSafeInteger(value) && value >= minimum;
    if (
      typeof sessionId !== "string" ||
      !sessionId ||
      sessionId.length > 200 ||
      !input ||
      typeof input !== "object" ||
      (input.beforeSeq !== null && !validInteger(input.beforeSeq, 0)) ||
      !validInteger(input.maxMessages, 1) ||
      !validInteger(input.maxSourceBytes, 1) ||
      !validInteger(input.maxSummaryCount, 0) ||
      !validInteger(input.maxSummaryBytes, 0) ||
      typeof input.latestOnly !== "boolean"
    )
      throw new Error("Invalid review summary request.");

    const maxMessages = Math.min(input.maxMessages, 64);
    const maxSourceBytes = Math.min(input.maxSourceBytes, 4 * 1024 * 1024);
    const maxSummaryCount = Math.min(input.maxSummaryCount, 200);
    const maxSummaryBytes = Math.min(input.maxSummaryBytes, 2 * 1024 * 1024);
    const result: ReviewSummaryBatch = {
      summaries: [],
      nextBeforeSeq: null,
      exhausted: false,
      truncated: false,
      scannedMessages: 0,
      scannedBytes: 0,
      summaryBytes: 0,
    };

    this.database.exec("savepoint review_summary_read");
    try {
      const rows = (
        input.beforeSeq === null
          ? this.database
              .prepare(
                `select id, seq, octet_length(parts_json) as bytes from messages
                 where session_id = ? order by seq desc limit ?`,
              )
              .all(sessionId, maxMessages + 1)
          : this.database
              .prepare(
                `select id, seq, octet_length(parts_json) as bytes from messages
                 where session_id = ? and seq < ? order by seq desc limit ?`,
              )
              .all(sessionId, input.beforeSeq, maxMessages + 1)
      ) as Row[];
      const validate = this.database.prepare(
        `select case when json_valid(parts_json) then json_type(parts_json) else null end as type
         from messages where session_id = ? and seq = ? and id = ?`,
      );
      const summaries = this.database.prepare(
        `select octet_length(part.value) as bytes,
          case when octet_length(part.value) <= ? then part.value else null end as payload
         from messages, json_each(messages.parts_json) as part
         where messages.session_id = ? and messages.seq = ? and messages.id = ?
           and case when part.type = 'object' then json_extract(part.value, '$.type') end = 'run_summary'
         order by cast(part.key as integer) desc limit ?`,
      );
      let lastScanned: number | null = null;
      let stoppedLatest = false;
      let stoppedWithinMessage = false;
      for (const row of rows.slice(0, maxMessages)) {
        const seq = asNumber(row.seq);
        const bytes = asNumber(row.bytes);
        if (bytes > maxSourceBytes - result.scannedBytes) {
          if (!result.scannedMessages) result.truncated = true;
          break;
        }
        const id = asString(row.id);
        const valid = validate.get(sessionId, seq, id) as Row | undefined;
        if (valid?.type !== "array") {
          result.truncated = true;
          break;
        }
        result.scannedMessages++;
        result.scannedBytes += bytes;
        lastScanned = seq;
        const remainingCount = maxSummaryCount - result.summaries.length;
        const remainingBytes = maxSummaryBytes - result.summaryBytes;
        const parts = summaries.iterate(remainingBytes, sessionId, seq, id, remainingCount + 1);
        let done = false;
        for (const part of parts) {
          const item = part as Row;
          const partBytes = asNumber(item.bytes);
          if (
            result.summaries.length >= maxSummaryCount ||
            partBytes > maxSummaryBytes - result.summaryBytes ||
            typeof item.payload !== "string"
          ) {
            result.truncated = true;
            done = true;
            break;
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(item.payload);
          } catch {
            result.truncated = true;
            done = true;
            break;
          }
          const summary = asRecord(asRecord(parsed).summary);
          if (
            typeof summary.runId !== "string" ||
            !Array.isArray(summary.fileChanges) ||
            summary.fileChanges.some(
              (change: unknown) =>
                !change ||
                typeof change !== "object" ||
                typeof (change as { path?: unknown }).path !== "string",
            )
          ) {
            result.truncated = true;
            done = true;
            break;
          }
          const projected = {
            runId: summary.runId,
            fileChanges: summary.fileChanges as FileChange[],
          };
          const projectedBytes = Buffer.byteLength(JSON.stringify(projected));
          if (projectedBytes > maxSummaryBytes - result.summaryBytes) {
            result.truncated = true;
            done = true;
            break;
          }
          result.summaries.push(projected);
          result.summaryBytes += projectedBytes;
          if (input.latestOnly) {
            stoppedLatest = true;
            stoppedWithinMessage = !parts.next().done;
            done = true;
            break;
          }
        }
        if (done) break;
      }
      result.exhausted =
        !result.truncated &&
        !stoppedWithinMessage &&
        result.scannedMessages === rows.length &&
        rows.length <= maxMessages;
      result.nextBeforeSeq =
        !result.exhausted && !result.truncated && !stoppedLatest ? lastScanned : null;
      this.database.exec("release review_summary_read");
      return result;
    } catch (error) {
      this.database.exec("rollback to review_summary_read; release review_summary_read");
      throw error;
    }
  }

  subagentOutput(
    parentId: string,
    sessionId: string,
  ): import("../../shared/workbench").SubagentOutputPreview {
    const child = this.getSession(sessionId);
    if (!this.getSession(parentId) || !child || child.parentSessionId !== parentId)
      throw new Error("子会话不存在或不属于当前会话。");
    // Bound the query and each extracted text; do not transfer attachments or full history.
    const rows = this.database
      .prepare(`
      select m.id, m.seq, cast(p.key as integer) part_index,
        json_extract(p.value, '$.type') kind,
        substr(coalesce(json_extract(p.value, '$.text'), json_extract(p.value, '$.message'), json_extract(p.value, '$.output'), ''), -12000) text,
        length(coalesce(json_extract(p.value, '$.text'), json_extract(p.value, '$.message'), json_extract(p.value, '$.output'), '')) text_length,
        json_extract(p.value, '$.name') tool_name, json_extract(p.value, '$.isError') is_error
      from (select id, seq, parts_json from messages where session_id=? and role in ('assistant','tool') order by seq desc limit 17) m,
        json_each(m.parts_json) p
      where json_extract(p.value, '$.type') in ('text','reasoning','tool_call','tool_result','error')
      order by m.seq desc, cast(p.key as integer) desc limit 25
    `)
      .all(sessionId) as Row[];
    const preview: import("../../shared/workbench").SubagentOutputPreview = {
      sessionId,
      truncated:
        rows.length > 24 ||
        Boolean(
          rows.length &&
            this.database
              .prepare(
                "select 1 from messages where session_id=? and role in ('assistant','tool') and seq<? limit 1",
              )
              .get(sessionId, Math.min(...rows.map((row) => asNumber(row.seq)))),
        ),
      parts: [],
    };
    let remaining = 48000;
    for (const row of rows.slice(0, 24)) {
      if (remaining <= 0) {
        preview.truncated = true;
        break;
      }
      const text = asString(row.text).slice(-remaining);
      const kind = asString(row.kind);
      remaining -= text.length;
      preview.truncated ||= asNumber(row.text_length) > text.length;
      preview.parts.push({
        id: `${asString(row.id)}:${asNumber(row.part_index)}`,
        kind:
          kind === "reasoning"
            ? "reasoning"
            : kind === "error"
              ? "error"
              : kind.startsWith("tool_")
                ? "tool"
                : "text",
        text,
        toolName: typeof row.tool_name === "string" ? row.tool_name : null,
        isError: Boolean(row.is_error) || kind === "error",
      });
    }
    preview.parts.reverse();
    return preview;
  }

  contextHistoryStamp(sessionId: string): string {
    let before = Number.MAX_SAFE_INTEGER;
    const last = this.database.prepare(
      "select id, seq, parts_json from messages where session_id = ? and seq < ? order by seq desc limit 1",
    );
    for (;;) {
      const row = last.get(sessionId, before) as Row | undefined;
      if (!row) return "empty";
      const seq = asNumber(row.seq);
      if (
        parseMessageParts(row.parts_json).some((part) =>
          ["text", "attachment", "tool_call", "tool_result"].includes(part.type),
        )
      )
        return `${asString(row.id)}:${seq}`;
      before = seq;
    }
  }

  getMessage(sessionId: string, messageId: string): SessionMessage | null {
    const row = this.database
      .prepare("select * from messages where session_id = ? and id = ?")
      .get(sessionId, messageId) as Row | undefined;
    if (!row) {
      return null;
    }
    return {
      id: asString(row.id),
      sessionId: asString(row.session_id),
      seq: asNumber(row.seq),
      role: asString(row.role) as SessionMessage["role"],
      parts: parseMessageParts(row.parts_json),
      createdAt: asString(row.created_at),
    };
  }

  hasDurableToolCall(sessionId: string, callId: string): boolean {
    return Boolean(
      this.database
        .prepare(
          `select 1 as found
           from messages messages, json_each(messages.parts_json) parts
           where messages.session_id = ?
             and messages.role = 'assistant'
             and json_extract(parts.value, '$.type') = 'tool_call'
             and json_extract(parts.value, '$.callId') = ?
           limit 1`,
        )
        .get(sessionId, callId),
    );
  }

  deleteMessagesFromSeq(sessionId: string, fromSeq: number): void {
    const plainPrefix = this.verifiedPlainTextPrefix(sessionId);
    this.importedPlainPrefixes.delete(sessionId);
    const deletedCallIds = new Set<string>();
    const outputPrefix = `tool.output.${sessionId}.`;
    const hasRetainedOutputs = Boolean(
      this.database
        .prepare("select 1 from app_settings where key >= ? and key < ? and key <> ? limit 1")
        .get(outputPrefix, `${outputPrefix}\uffff`, `${outputPrefix}index`),
    );
    if (hasRetainedOutputs) {
      const deletedRows = this.database
        .prepare("select parts_json from messages where session_id = ? and seq >= ?")
        .iterate(sessionId, Math.max(fromSeq, plainPrefix + 1));
      for (const item of deletedRows) {
        const row = item as Row;
        for (const part of parseMessageParts(row.parts_json)) {
          if ("callId" in part && typeof part.callId === "string" && part.callId) {
            deletedCallIds.add(part.callId);
          }
        }
      }
    } else this.removeSetting(`${outputPrefix}index`);
    if (deletedCallIds.size) {
      const removedOutputIds = new Set(
        [...deletedCallIds].map((callId) => createHash("sha256").update(callId).digest("hex")),
      );
      for (const outputId of removedOutputIds) this.removeSetting(`${outputPrefix}${outputId}`);
      const index = this.getSetting(`${outputPrefix}index`);
      if (Array.isArray(index)) {
        const retained = index.filter(
          (entry) =>
            !(
              entry &&
              typeof entry === "object" &&
              typeof (entry as { id?: unknown }).id === "string" &&
              removedOutputIds.has((entry as { id: string }).id)
            ),
        );
        if (retained.length) this.setSetting(`${outputPrefix}index`, retained);
        else this.removeSetting(`${outputPrefix}index`);
      }
    }
    this.removeSetting(`tokenSaver.report.${sessionId}`);
    this.removeSetting(`tokenSaver.summary.${sessionId}`);
    this.removeSetting(`tokenSaver.input.${sessionId}`);
    this.removeSetting(`tokenSaver.cache.${sessionId}`);
    this.removeSetting(hostContextKey(sessionId));
    this.removeSetting(`workbench.checkpoint.${sessionId}`);
    this.removeSetting(`workbench.ledger.${sessionId}`);
    this.removeSetting(`workbench.recovery.${sessionId}`);
    const checkpoint = this.getSetting(`context.checkpoint.${sessionId}`) as {
      throughSeq?: number;
    } | null;
    if (checkpoint && typeof checkpoint.throughSeq === "number" && fromSeq <= checkpoint.throughSeq)
      this.removeSetting(`context.checkpoint.${sessionId}`);
    this.removeSetting(`context.observation.${sessionId}`);
    this.removeSetting(`context.view.${sessionId}`);
    this.removeSetting(`context.snapshot.${sessionId}`);
    this.removeSetting(`context.basis.${sessionId}`);
    this.database
      .prepare("delete from messages where session_id = ? and seq >= ?")
      .run(sessionId, fromSeq);
  }

  replaceMessagesFromSeq(
    sessionId: string,
    fromSeq: number,
    input: {
      role: SessionMessage["role"];
      parts: MessagePart[];
      draftRevision?: string;
      draftSessionId?: string;
    },
  ): SessionMessage {
    this.database.exec("savepoint replace_conversation_tail");
    try {
      this.deleteMessagesFromSeq(sessionId, fromSeq);
      const message = this.appendMessage({ sessionId, ...input });
      this.database.exec("release replace_conversation_tail");
      return message;
    } catch (error) {
      this.database.exec(
        "rollback to replace_conversation_tail; release replace_conversation_tail",
      );
      throw error;
    }
  }

  appendMessage(input: {
    id?: string;
    sessionId: string;
    role: SessionMessage["role"];
    parts: MessagePart[];
    draftRevision?: string;
    draftSessionId?: string;
  }): SessionMessage {
    if (input.draftRevision !== undefined) {
      validateComposerDraftId(input.draftRevision);
      if (input.draftSessionId !== undefined) validateComposerDraftId(input.draftSessionId);
      if (input.role !== "user") throw new Error("Only accepted user messages consume drafts.");
      this.database.exec("savepoint append_composer_message");
    }
    try {
      const nextSeq =
        asNumber(
          (
            this.database
              .prepare("select coalesce(max(seq), 0) + 1 as seq from messages where session_id = ?")
              .get(input.sessionId) as { seq: number } | undefined
          )?.seq,
        ) || 1;
      const id = input.id?.trim() || randomUUID();
      const createdAt = new Date().toISOString();

      this.database
        .prepare(
          `insert into messages (id, session_id, seq, role, parts_json, created_at)
           values (?, ?, ?, ?, ?, ?)`,
        )
        .run(id, input.sessionId, nextSeq, input.role, JSON.stringify(input.parts), createdAt);
      this.database
        .prepare("update sessions set updated_at = ? where id = ?")
        .run(createdAt, input.sessionId);
      if (input.draftRevision !== undefined) {
        this.clearComposerDraft(input.draftSessionId ?? input.sessionId, input.draftRevision);
        this.database.exec("release append_composer_message");
      }
      return {
        id,
        sessionId: input.sessionId,
        seq: nextSeq,
        role: input.role,
        parts: input.parts,
        createdAt,
      };
    } catch (error) {
      if (input.draftRevision !== undefined)
        this.database.exec("rollback to append_composer_message; release append_composer_message");
      throw error;
    }
  }

  appendTrajectoryEvent(input: {
    sessionId: string;
    runId: string;
    type: string;
    summary: string;
    payload: unknown;
  }): TrajectoryEvent {
    const sequence =
      asNumber(
        (
          this.database
            .prepare(
              "select coalesce(max(sequence), 0) + 1 as sequence from trajectories where run_id = ?",
            )
            .get(input.runId) as { sequence: number } | undefined
        )?.sequence,
      ) || 1;
    const event: TrajectoryEvent = {
      id: randomUUID(),
      runId: input.runId,
      sessionId: input.sessionId,
      sequence,
      type: input.type,
      summary: input.summary,
      payload: input.payload,
      createdAt: new Date().toISOString(),
    };
    this.database
      .prepare(
        `insert into trajectories (
          id, session_id, run_id, sequence, type, summary, payload_json, created_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.sessionId,
        event.runId,
        event.sequence,
        event.type,
        event.summary,
        JSON.stringify(event.payload),
        event.createdAt,
      );
    return event;
  }

  listTrajectory(sessionId: string, runId?: string): TrajectoryEvent[] {
    const rows = (
      runId
        ? this.database
            .prepare(
              "select * from trajectories where session_id = ? and run_id = ? order by sequence asc",
            )
            .all(sessionId, runId)
        : this.database
            .prepare(
              "select * from trajectories where session_id = ? order by created_at asc, sequence asc",
            )
            .all(sessionId)
    ) as Row[];
    return rows.map((row) => {
      return {
        id: asString(row.id),
        runId: asString(row.run_id),
        sessionId: asString(row.session_id),
        sequence: asNumber(row.sequence),
        type: asString(row.type),
        summary: asString(row.summary),
        payload: parseTrajectoryPayload(row.payload_json),
        createdAt: asString(row.created_at),
      };
    });
  }

  listTrajectoryHeaderPage(
    sessionId: string,
    cursor: TrajectoryHeaderCursor | null,
    limit: number,
  ): TrajectoryHeaderPage {
    const pageLimit = Math.max(1, Math.min(2_000, Math.trunc(limit) || 512));
    // Bound a paged read even when more events arrive during playback or streaming.
    const snapshotRowId =
      cursor?.snapshotRowId ??
      asNumber(
        (this.database.prepare("select max(rowid) as last_id from trajectories").get() as Row)
          .last_id,
      );
    const columns =
      "rowid as trajectory_rowid, id, session_id, run_id, sequence, type, summary, created_at";
    const rows = (
      cursor
        ? this.database
            .prepare(
              `select ${columns}
               from trajectories
               where session_id = ?
                 and rowid <= ?
                 and created_at >= ?
                 and (
                   created_at > ?
                   or (created_at = ? and sequence > ?)
                   or (created_at = ? and sequence = ? and rowid > ?)
                 )
               order by created_at asc, sequence asc, rowid asc
               limit ?`,
            )
            .all(
              sessionId,
              snapshotRowId,
              cursor.createdAt,
              cursor.createdAt,
              cursor.createdAt,
              cursor.sequence,
              cursor.createdAt,
              cursor.sequence,
              cursor.rowId,
              pageLimit + 1,
            )
        : this.database
            .prepare(
              `select ${columns}
               from trajectories
               where session_id = ? and rowid <= ?
               order by created_at asc, sequence asc, rowid asc
               limit ?`,
            )
            .all(sessionId, snapshotRowId, pageLimit + 1)
    ) as Row[];
    const hasNext = rows.length > pageLimit;
    const pageRows = hasNext ? rows.slice(0, pageLimit) : rows;
    const lastRow = pageRows.at(-1);
    return {
      events: pageRows.map((row) => ({
        id: asString(row.id),
        runId: asString(row.run_id),
        sessionId: asString(row.session_id),
        sequence: asNumber(row.sequence),
        type: asString(row.type),
        summary: asString(row.summary),
        payload: null,
        createdAt: asString(row.created_at),
      })),
      nextCursor:
        hasNext && lastRow
          ? {
              createdAt: asString(lastRow.created_at),
              sequence: asNumber(lastRow.sequence),
              rowId: asNumber(lastRow.trajectory_rowid),
              snapshotRowId,
            }
          : null,
    };
  }

  getTrajectoryPayload(
    sessionId: string,
    runId: string,
    eventId: string,
    page: number,
  ): TrajectoryPayloadPage {
    const size = 32 * 1024;
    if (!Number.isSafeInteger(page) || page < 0 || !Number.isSafeInteger(page * size + 1))
      throw new Error("轨迹详情页码无效。");
    const row = this.database
      .prepare(
        `select substr(payload_json, ?, ?) as chunk
         from trajectories
         where session_id = ? and run_id = ? and id = ?
         limit 1`,
      )
      .get(page * size + 1, size + 1, sessionId, runId, eventId) as Row | undefined;
    if (!row) throw new Error("轨迹事件不存在，或不属于指定会话和运行。");
    const chunk = asString(row.chunk);
    // SQLite substr counts code points. Remove the lookahead without splitting a surrogate pair.
    const chars = chunk.length > size ? Array.from(chunk) : null;
    if (chars && chars.length > size) return { text: chars.slice(0, size).join(""), hasMore: true };
    return { text: chunk, hasMore: false };
  }

  private mapMcpServer(row: Row): McpServerView {
    const transport = asString(row.transport) as McpTransport;
    const command = asString(row.command);
    const url = asString(row.url);
    return {
      id: asString(row.id),
      name: asString(row.name),
      description: asString(row.description),
      transport,
      enabled: asBoolean(row.enabled),
      builtin: asBoolean(row.builtin),
      command,
      args: parseStringArray(row.args_json),
      cwd: asString(row.cwd),
      url,
      timeoutMs: asNumber(row.timeout_ms) || 30_000,
      headerKeys: parseStringArray(row.header_keys_json),
      envKeys: parseStringArray(row.env_keys_json),
      oauthEnabled: false,
      oauthAuthenticated: false,
      configured:
        (transport === "stdio" ? Boolean(command) : Boolean(url)) &&
        ((parseStringArray(row.header_keys_json).length === 0 &&
          parseStringArray(row.env_keys_json).length === 0) ||
          Boolean(asNullableString(row.secret_ref))),
      status: asString(row.status) as McpServerView["status"],
      tools: parseMcpTools(row.tools_json),
      lastError: asNullableString(row.last_error),
      lastConnectedAt: asNullableString(row.last_connected_at),
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at),
    };
  }

  private mapProvider(row: Row): ProviderView {
    const id = asString(row.id);
    const keyRows = this.database
      .prepare(
        "select * from provider_keys where provider_id = ? order by priority asc, created_at asc",
      )
      .all(id) as Row[];
    const modelRows = this.database
      .prepare("select * from models where provider_id = ? order by display_name asc")
      .all(id) as Row[];
    const activeKeyId = asNullableString(row.active_key_id);

    return {
      id,
      name: asString(row.name),
      baseUrl: asString(row.base_url),
      protocol: asString(row.protocol) as ProviderProtocol,
      authMode: asString(row.auth_mode) as ProviderAuthMode,
      customHeaderName: asNullableString(row.custom_header_name),
      activeKeyId,
      keys: keyRows.map(
        (key): ProviderKeySummary => ({
          id: asString(key.id),
          label: asString(key.label),
          maskedHint: asString(key.masked_hint),
          enabled: asBoolean(key.enabled),
          priority: asNumber(key.priority),
          neverReveal: asBoolean(key.never_reveal),
          isActive: asString(key.id) === activeKeyId,
          cooldownUntil: asNullableString(key.cooldown_until),
        }),
      ),
      models: modelRows.map((model) => this.mapModel(model)),
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at),
      promptCaching: normalizePromptCachingSettings(this.getSetting(providerPromptCachingKey(id))),
    };
  }

  private mapModel(row: Row): ModelConfig {
    return {
      id: asString(row.id),
      providerId: asString(row.provider_id),
      modelId: asString(row.model_id),
      displayName: asString(row.display_name),
      contextWindow: asNumber(row.context_window),
      maxOutputTokens: asNumber(row.max_output_tokens),
      inputModalities: parseModalities(row.input_modalities),
      outputModalities: parseModalities(row.output_modalities),
      toolCalls: asBoolean(row.tool_calls),
      parallelToolCalls: asBoolean(row.parallel_tool_calls),
      reasoningLevels: parseStringArray(row.reasoning_levels),
      anthropicNoneBehavior: asString(row.anthropic_none_behavior) as AnthropicNoneBehavior,
      enabled: asBoolean(row.enabled),
    };
  }

  private mapSession(row: Row): SessionView {
    return {
      id: asString(row.id),
      ...(row.child_count !== undefined ? { childCount: asNumber(row.child_count) } : {}),
      title: asString(row.title),
      parentSessionId: asNullableString(row.parent_session_id),
      agentMode: asAgentMode(row.agent_mode),
      chatGroupId: asNullableString(row.chat_group_id),
      providerId: asNullableString(row.provider_id),
      modelId: asNullableString(row.model_id),
      agentProfileId: asString(row.agent_profile_id) || "primary",
      workspacePath: asNullableString(row.workspace_path),
      systemPrompt: asString(row.system_prompt),
      reasoningLevel: asNullableString(row.reasoning_level),
      permissionMode: asString(row.permission_mode) as PermissionMode,
      chatNetworkEnabled: this.getSetting(chatNetworkEnabledKey(asString(row.id))) !== false,
      approvalMode:
        this.getSetting(`permissions.approval.${asString(row.id)}`) === "automatic"
          ? "automatic"
          : "manual",
      compactionModel: (this.getSetting(`context.model.${asString(row.id)}`) as
        | import("../../shared/domain").CompactionModelChoice
        | null) ?? { mode: "default", providerId: null, modelId: null },
      executionMode: (asString(row.execution_mode) || "host") as SessionExecutionMode,
      patchOnly: asBoolean(row.patch_only),
      status: asString(row.status) as SessionView["status"],
      archived: asBoolean(row.archived),
      pinned: asBoolean(row.pinned),
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at),
      lastOpenedAt: asString(row.last_opened_at),
    };
  }

  private mapAgentProfile(row: Row): AgentProfileView {
    return {
      id: asString(row.id),
      name: asString(row.name),
      description: asString(row.description),
      role: asString(row.role) as AgentProfileRole,
      instructions: asString(row.instructions),
      modelId: asNullableString(row.model_id),
      readOnly: asBoolean(row.read_only),
      builtin: asBoolean(row.builtin),
      enabled: asBoolean(row.enabled),
      hidden: asBoolean(row.hidden),
      sourcePath: asNullableString(row.source_path),
      permissions: parseAgentPermissions(row.permissions_json),
      toolAllowlist: parseStringArray(row.tool_allowlist_json),
      temperature: typeof row.temperature === "number" ? row.temperature : null,
      topP: typeof row.top_p === "number" ? row.top_p : null,
      maxSteps: typeof row.max_steps === "number" ? row.max_steps : null,
      color: asNullableString(row.color),
      applicableModes: asApplicableAgentModes(row.applicable_modes_json),
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at),
    };
  }

  private mapChatGroup(row: Row): ChatGroupView {
    return {
      id: asString(row.id),
      name: asString(row.name),
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at),
    };
  }

  private validateChatGroupName(name: string): string {
    const normalized = name.trim();
    if (!normalized || normalized.length > 80) {
      throw new Error("聊天分组名称长度必须为 1 到 80 个字符。");
    }
    return normalized;
  }

  private mapExtension(row: Row): ExtensionView {
    let manifest: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(asString(row.manifest_json));
      manifest = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      manifest = {};
    }

    const metadata = manifest._mingshen;
    const metadataObject =
      metadata && typeof metadata === "object" ? (metadata as Record<string, unknown>) : {};
    const skillCount =
      typeof metadataObject.skillCount === "number"
        ? metadataObject.skillCount
        : Array.isArray(manifest.skills)
          ? manifest.skills.length
          : 0;
    const manifestPaths = asRecord(manifest.paths);
    const mcpServers = manifestPaths.mcpServers ?? manifest.mcpServers;
    const hooks = manifestPaths.hooks ?? manifest.hooks;
    const mcpServerNames = Object.keys(asRecord(mcpServers));
    return {
      id: asString(row.id),
      type: asString(row.type) as ExtensionType,
      name: asString(row.name),
      description: asString(row.description),
      sourcePath: asString(row.source_path),
      installedPath: asString(row.installed_path),
      contentHash: asString(row.content_hash),
      enabled: asBoolean(row.enabled),
      createdAt: asString(row.created_at),
      skillCount,
      mcpServerCount:
        typeof metadataObject.mcpServerCount === "number"
          ? metadataObject.mcpServerCount
          : mcpServers && typeof mcpServers === "object"
            ? Object.keys(mcpServers as Record<string, unknown>).length
            : 0,
      mcpServerNames,
      hookCount:
        typeof metadataObject.hookCount === "number"
          ? metadataObject.hookCount
          : Array.isArray(hooks)
            ? hooks.length
            : hooks && typeof hooks === "object"
              ? Object.keys(hooks as Record<string, unknown>).length
              : 0,
    };
  }

  private mapScheduledTask(row: Row): ScheduledTaskView {
    return {
      id: asString(row.id),
      name: asString(row.name),
      prompt: asString(row.prompt),
      sessionId: asString(row.session_id),
      intervalMinutes: asNumber(row.interval_minutes),
      enabled: asBoolean(row.enabled),
      lastRunAt: asNullableString(row.last_run_at),
      nextRunAt: asString(row.next_run_at),
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at),
    };
  }

  getAutoDriveHistory(sessionId: string): AutoDriveHistory {
    const maxMessages = 30;
    const maxBytes = 2 * 1024 * 1024;
    this.database.exec("savepoint autodrive_history");
    try {
      const rows = this.database
        .prepare(
          `select id, seq, role, octet_length(parts_json) as bytes from messages
           where session_id = ? order by seq desc limit ?`,
        )
        .all(sessionId, maxMessages + 1) as Row[];
      const read = this.database.prepare(
        "select parts_json from messages where session_id = ? and seq = ? and id = ? and octet_length(parts_json) <= ?",
      );
      const messages: AutoDriveHistory["messages"] = [];
      let remainingBytes = maxBytes;
      for (const row of rows.slice(0, maxMessages)) {
        if (row.role !== "user" && row.role !== "assistant") continue;
        const role = row.role;
        const bytes = asNumber(row.bytes);
        if (bytes > remainingBytes) {
          messages.push({ role, text: null });
          continue;
        }
        const stored = read.get(sessionId, asNumber(row.seq), asString(row.id), remainingBytes) as
          | Row
          | undefined;
        if (!stored || typeof stored.parts_json !== "string")
          throw new Error("AutoDrive history changed while it was being read.");
        remainingBytes -= bytes;
        let text: string | null = null;
        try {
          const parts: unknown = JSON.parse(stored.parts_json);
          if (Array.isArray(parts)) {
            const textParts: string[] = [];
            let malformed = false;
            for (const part of parts) {
              if (!part || typeof part !== "object" || Array.isArray(part)) {
                malformed = true;
                break;
              }
              if (part.type === "text") {
                if (typeof part.text !== "string") {
                  malformed = true;
                  break;
                }
                textParts.push(part.text);
              }
            }
            if (!malformed) text = textParts.join("\n\n").trim();
          }
        } catch {
          // Malformed saved history is reported as omitted rather than sent as an excerpt.
        }
        messages.push({ role, text });
      }
      this.database.exec("release autodrive_history");
      return { messages: messages.reverse(), hasEarlier: rows.length > maxMessages };
    } catch (error) {
      this.database.exec("rollback to autodrive_history; release autodrive_history");
      throw error;
    }
  }

  listTrayRecentSessions(): SessionView[] {
    const rows = this.database
      .prepare(
        "select id from sessions where archived = 0 order by pinned desc, updated_at desc limit 5",
      )
      .all() as Row[];
    return rows.flatMap((row) => {
      const session = this.getSession(asString(row.id));
      return session ? [session] : [];
    });
  }

  *iterateSessionInheritanceCandidates(input: {
    agentMode: "chat" | "workspace";
    rootOnly?: boolean;
    chatGroupId?: string | null;
    order?: "recent" | "group";
  }): Iterable<SessionInheritanceCandidate> {
    const conditions = [
      "archived = 0",
      input.agentMode === "chat" ? "agent_mode = 'chat'" : "agent_mode in ('code', 'work')",
    ];
    const values: Array<string | null> = [];
    if (input.rootOnly) conditions.push("parent_session_id is null");
    if (input.chatGroupId !== undefined) {
      conditions.push("chat_group_id is ?");
      values.push(input.chatGroupId);
    }
    const ordering =
      input.order === "group"
        ? "julianday(updated_at) desc, julianday(created_at) desc, id desc"
        : "julianday(updated_at) desc, pinned desc, updated_at desc, rowid asc";
    const rows = this.database
      .prepare(
        `select id, workspace_path, provider_id, model_id from sessions
         where ${conditions.join(" and ")} order by ${ordering}`,
      )
      .iterate(...values);
    for (const value of rows) {
      const row = value as Row;
      yield {
        id: asString(row.id),
        workspacePath: asNullableString(row.workspace_path),
        providerId: asNullableString(row.provider_id),
        modelId: asNullableString(row.model_id),
      };
    }
  }
}

import { UsageDashboardStore } from "./usage-dashboard-store";
