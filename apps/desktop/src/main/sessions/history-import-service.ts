import { createHash, randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, resolve, win32 } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  HISTORY_IMPORT_BYTE_BUDGET,
  HISTORY_IMPORT_MAX_SESSIONS,
  HISTORY_IMPORT_SOURCES,
  type HistoryCandidateView,
  type HistoryCollection,
  type HistoryDefaultModel,
  type HistoryImportInput,
  type HistoryImportProgress,
  type HistoryImportResult,
  type HistoryImportSource,
  type HistoryScanInput,
  type HistoryScanResult,
  type HistorySourceStatus,
  type ParsedHistoryMessage,
} from "../../shared/history-import";
import { isTextModel } from "../../shared/model-capabilities";
import {
  MODEL_CATALOG_PREFERENCES_KEY,
  normalizeModelCatalogPreferences,
} from "../../shared/model-catalog";
import { recordRuntimeWarning } from "../diagnostics/runtime-log";
import { ManagedPolicyError, type ManagedPolicyService } from "../policy/managed-policy-service";
import { isLocalModelPath } from "../providers/local-model-path";
import type { Repository } from "../storage/repository";

const TTL = 60 * 60_000;
const MAX_MESSAGES = 5_000_000;
const MAX_MESSAGE_BYTES = 8 * 1024 * 1024;
const MAX_PREVIEW_METADATA_BYTES = 128 * 1024 * 1024;
const MAX_SERIALIZED_MESSAGE_BYTES = MAX_MESSAGE_BYTES * 6 + 4096;
const MAX_SESSION_METADATA_BYTES = 64 * 1024;
const PROVENANCE_PREFIX = "history.import.";

type HistoricalMessage = { role: "user" | "assistant"; text: string; createdAt: string | null };
type Provenance = {
  source: HistoryImportSource;
  sourceId: string;
  digest: string;
  origin: string;
  warnings: string[];
};
interface SnapshotItem {
  view: HistoryCandidateView;
  provenance: Provenance;
  originalWorkspace: string | null;
  byteCount: number;
  messages?: HistoricalMessage[] | undefined;
  stageSeq?: number | undefined;
}
interface Staging {
  directory: string;
  dev: number;
  ino: number;
  database: DatabaseSync;
}
interface Snapshot {
  id: string;
  expiresAt: number;
  items: Map<string, SnapshotItem>;
  defaultModel: HistoryDefaultModel | null;
  staging?: Staging | undefined;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function source(value: unknown): value is HistoryImportSource {
  return typeof value === "string" && (HISTORY_IMPORT_SOURCES as readonly string[]).includes(value);
}

function safeLabel(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const result = value.trim();
  if (!result || result.length > max) return null;
  for (const character of result) {
    const code = character.charCodeAt(0);
    if (code < 32 || (code >= 127 && code <= 159)) return null;
  }
  return result;
}

function timestamp(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || value.length > 80) throw new Error("invalid timestamp");
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error("invalid timestamp");
  return new Date(parsed).toISOString();
}

function localPath(value: unknown): value is string {
  return (
    isLocalModelPath(value) &&
    isAbsolute(value) &&
    (process.platform !== "win32" || /^[A-Za-z]:[\\/]/.test(value))
  );
}

function normalizedWorkspace(value: string): string {
  const paths = /^[A-Za-z]:[\\/]/.test(value) ? win32 : posix;
  const normalized = paths.normalize(value);
  return normalized.length > paths.parse(normalized).root.length
    ? normalized.replace(/[\\/]+$/, "")
    : normalized;
}

function workspaceAliases(repository: Repository): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const value of repository.sessionWorkspacePaths()) {
    if (!localPath(value)) continue;
    const key = normalizedWorkspace(value).toLowerCase();
    if (!aliases.has(key)) aliases.set(key, value);
  }
  return aliases;
}

function groupedWorkspace(value: string | null, aliases: Map<string, string>): string | null {
  if (!value) return null;
  const normalized = normalizedWorkspace(value);
  const key = normalized.toLowerCase();
  const preferred = aliases.get(key) ?? normalized;
  aliases.set(key, preferred);
  return preferred;
}

function warnings(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 32) throw new Error("invalid warnings");
  return value.map((item) => {
    const text = safeLabel(item, 500);
    if (!text) throw new Error("invalid warning");
    return text;
  });
}

function validateInput(input: HistoryScanInput): HistoryScanInput {
  if (
    !record(input) ||
    Object.keys(input).some(
      (key) => key !== "sources" && key !== "customPaths" && key !== "operationId",
    ) ||
    !Array.isArray(input.sources) ||
    input.sources.length === 0 ||
    input.sources.length > HISTORY_IMPORT_SOURCES.length ||
    input.sources.some((item) => !source(item)) ||
    new Set(input.sources).size !== input.sources.length ||
    (input.operationId !== undefined && !validOperationId(input.operationId))
  )
    throw new Error("历史会话扫描来源无效。");
  let customPaths: HistoryScanInput["customPaths"];
  if (input.customPaths !== undefined) {
    if (!Array.isArray(input.customPaths) || input.customPaths.length > 32)
      throw new Error("历史会话扫描路径无效。");
    customPaths = input.customPaths.map((item) => {
      if (
        !record(item) ||
        Object.keys(item).some((key) => key !== "source" && key !== "path") ||
        !source(item.source) ||
        !input.sources.includes(item.source) ||
        !localPath(item.path)
      )
        throw new Error("历史会话扫描路径无效，请选择本地绝对路径。");
      return { source: item.source, path: item.path };
    });
    if (new Set(customPaths.map((item) => item.source)).size !== customPaths.length)
      throw new Error("每个历史会话来源只能选择一个自定义扫描路径。");
  }
  return {
    sources: [...input.sources],
    ...(customPaths ? { customPaths } : {}),
    ...(input.operationId ? { operationId: input.operationId } : {}),
  };
}

function validOperationId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

function defaultModel(repository: Repository): HistoryDefaultModel | null {
  const providers = repository.listProviders();
  const order = normalizeModelCatalogPreferences(
    repository.getSetting(MODEL_CATALOG_PREFERENCES_KEY),
    providers,
  ).providerOrder;
  const byId = new Map(providers.map((provider) => [provider.id, provider]));
  for (const id of order) {
    const provider = byId.get(id);
    if (!provider) continue;
    if (provider.protocol === "openai_images") continue;
    const model = provider.models.find(
      (item) => item.enabled && item.providerId === provider.id && isTextModel(item),
    );
    if (model)
      return {
        providerId: provider.id,
        providerName: provider.name,
        modelId: model.id,
        modelName: model.displayName,
      };
  }
  return null;
}

function importedIndex(repository: Repository): Set<string> {
  const result = new Set<string>();
  for (const { value } of repository.listSettings(PROVENANCE_PREFIX)) {
    if (
      !record(value) ||
      !source(value.source) ||
      typeof value.sourceId !== "string" ||
      typeof value.digest !== "string" ||
      !/^[0-9a-f]{64}$/.test(value.digest) ||
      typeof value.sessionId !== "string"
    )
      continue;
    if (repository.getSession(value.sessionId))
      result.add(JSON.stringify([value.source, value.sourceId, value.digest]));
  }
  return result;
}

function identity(item: Provenance): string {
  return JSON.stringify([item.source, item.sourceId, item.digest]);
}

function parseMessage(message: ParsedHistoryMessage): {
  raw: { role: "user" | "assistant"; text: string; createdAt: string | null; kind: string };
  stored: HistoricalMessage;
  bytes: number;
} {
  if (
    !record(message) ||
    (message.role !== "user" && message.role !== "assistant") ||
    typeof message.text !== "string" ||
    !message.text ||
    message.text.includes("\0") ||
    (message.kind !== undefined &&
      message.kind !== "text" &&
      message.kind !== "tool" &&
      message.kind !== "note")
  )
    throw new Error("invalid message");
  const kind = message.kind ?? "text";
  const createdAt = timestamp(message.createdAt);
  const prefix =
    kind === "tool"
      ? "[历史工具记录，仅供阅读]\n"
      : kind === "note"
        ? "[历史备注，仅供阅读]\n"
        : "";
  const text = prefix + message.text;
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > MAX_MESSAGE_BYTES) throw new Error("message exceeds budget");
  return {
    raw: { role: message.role, text: message.text, createdAt, kind },
    stored: { role: message.role, text, createdAt },
    bytes,
  };
}

function digestStart(
  sourceName: HistoryImportSource,
  sourceId: string,
  originalWorkspace: string | null,
  title: string,
  createdAt: string | null,
  updatedAt: string | null,
  archived: boolean,
) {
  return createHash("sha256").update(
    `${JSON.stringify([sourceName, sourceId, originalWorkspace, title, createdAt, updatedAt, archived]).slice(0, -1)},[`,
  );
}

function samePath(left: string, right: string): boolean {
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function stageDirectory(directory: string): { dev: number; ino: number } {
  if (
    !isAbsolute(directory) ||
    !basename(directory).startsWith("mingshen-history-import-snapshots-") ||
    !samePath(realpathSync(dirname(directory)), realpathSync(tmpdir()))
  )
    throw new Error("invalid staging directory");
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("invalid staging directory");
  return { dev: info.dev, ino: info.ino };
}

function removeStage(directory: string, identity: { dev: number; ino: number }): void {
  try {
    const current = stageDirectory(directory);
    if (current.dev !== identity.dev || current.ino !== identity.ino)
      throw new Error("changed staging directory");
    void rm(directory, { recursive: true, force: true, maxRetries: 0 }).catch(() => {
      recordRuntimeWarning("history-import", new Error("HISTORY_SNAPSHOT_CLEANUP_FAILED"), {
        operation: "staging-cleanup",
      });
    });
  } catch {
    recordRuntimeWarning("history-import", new Error("HISTORY_SNAPSHOT_CLEANUP_FAILED"), {
      operation: "staging-cleanup",
    });
  }
}

function openStage(staging: NonNullable<HistoryCollection["staging"]>): Staging {
  if (
    !record(staging) ||
    typeof staging.directory !== "string" ||
    typeof staging.database !== "string"
  )
    throw new Error("invalid staging location");
  const identity = stageDirectory(staging.directory);
  try {
    if (!samePath(staging.database, join(staging.directory, "history-stage.sqlite")))
      throw new Error("invalid staging file");
    const info = lstatSync(staging.database);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink > 1)
      throw new Error("invalid staging file");
    const database = new DatabaseSync(staging.database, { readOnly: true, allowExtension: false });
    try {
      database.exec(
        "PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA cache_size=-4096; PRAGMA mmap_size=0;",
      );
      return { directory: staging.directory, ...identity, database };
    } catch (error) {
      database.close();
      throw error;
    }
  } catch (error) {
    removeStage(staging.directory, identity);
    throw error;
  }
}

function closeStage(staging: Staging | undefined): void {
  if (!staging) return;
  try {
    staging.database.close();
  } finally {
    removeStage(staging.directory, staging);
  }
}

function* readStagedMessages(staging: Staging, item: SnapshotItem): Generator<HistoricalMessage> {
  if (item.stageSeq === undefined) throw new Error("invalid staging session");
  const digest = digestStart(
    item.provenance.source,
    item.provenance.sourceId,
    item.originalWorkspace,
    item.view.title,
    item.view.createdAt,
    item.view.updatedAt,
    item.view.archived === true,
  );
  let count = 0;
  let bytes = 0;
  const rows = staging.database.prepare(
    `SELECT ordinal, CASE WHEN length(CAST(data AS BLOB)) <= ${MAX_SERIALIZED_MESSAGE_BYTES} THEN data END AS data
     FROM messages WHERE session_seq = ? ORDER BY ordinal`,
  );
  for (const row of rows.iterate(item.stageSeq)) {
    if (row.ordinal !== count || typeof row.data !== "string" || count >= item.view.messageCount)
      throw new Error("invalid staged message");
    const parsed = parseMessage(JSON.parse(row.data) as ParsedHistoryMessage);
    if (count) digest.update(",");
    digest.update(JSON.stringify(parsed.raw));
    count++;
    bytes += parsed.bytes;
    if (bytes > item.byteCount) throw new Error("invalid staged message budget");
    yield parsed.stored;
  }
  if (
    count !== item.view.messageCount ||
    bytes !== item.byteCount ||
    digest.update("]]").digest("hex") !== item.provenance.digest
  )
    throw new Error("staged history changed");
}

function sendProgress(
  listener: ((progress: HistoryImportProgress) => void) | undefined,
  progress: HistoryImportProgress,
): void {
  try {
    listener?.(progress);
  } catch {
    // A closed window must not change the import transaction.
  }
}

function isStorageFailure(error: unknown): boolean {
  if (!record(error) || typeof error.code !== "string") return false;
  return (
    error.code === "ERR_SQLITE_ERROR" ||
    error.code.startsWith("SQLITE_") ||
    [
      "ENOSPC",
      "EDQUOT",
      "EIO",
      "EROFS",
      "EACCES",
      "EPERM",
      "EBUSY",
      "EMFILE",
      "ENFILE",
      "ENOMEM",
    ].includes(error.code)
  );
}

export class HistoryImportService {
  private current: Snapshot | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private scanning = false;
  private importing = false;
  private disposed = false;
  private generation = 0;
  private active: { id: string; controller: AbortController } | null = null;
  private readonly pendingCleanup: Promise<void>;

  constructor(
    private readonly repository: Repository,
    private readonly options: {
      collector: (
        input: HistoryScanInput,
        signal?: AbortSignal,
        onProgress?: (progress: HistoryImportProgress) => void,
      ) => Promise<HistoryCollection>;
      managedPolicy?: ManagedPolicyService;
      now?: () => number;
    },
  ) {
    this.pendingCleanup = this.repository.cleanupPendingHistoryImports();
    // Attach a rejection handler immediately; import awaits the original promise.
    void this.pendingCleanup.catch(() => {
      recordRuntimeWarning("history-import", new Error("HISTORY_PENDING_CLEANUP_FAILED"), {
        operation: "staging-cleanup",
      });
    });
  }

  async scan(
    input: HistoryScanInput,
    onProgress?: (progress: HistoryImportProgress) => void,
  ): Promise<HistoryScanResult> {
    this.assertPolicy();
    if (this.scanning || this.importing) throw new Error("历史会话扫描或导入正在进行，请稍候。");
    const request = validateInput(input);
    const operationId = request.operationId ?? randomUUID();
    this.clear();
    const generation = ++this.generation;
    this.scanning = true;
    const controller = new AbortController();
    this.active = { id: operationId, controller };
    let staging: Staging | undefined;
    let transferred = false;
    let lastProgress: HistoryImportProgress = {
      operationId,
      phase: "scan",
      stage: "discover",
      source: null,
      bytesProcessed: 0,
      byteBudget: HISTORY_IMPORT_BYTE_BUDGET,
      copiedBytes: 0,
      sessions: 0,
      messages: 0,
      completed: 0,
      total: null,
    };
    sendProgress(onProgress, lastProgress);
    try {
      let collection: HistoryCollection;
      try {
        collection = await this.options.collector(
          { ...request, operationId },
          controller.signal,
          (progress) => {
            if (this.active?.controller !== controller || controller.signal.aborted) return;
            lastProgress = { ...progress, operationId, phase: "scan" };
            sendProgress(onProgress, lastProgress);
          },
        );
      } catch (error) {
        if (error instanceof ManagedPolicyError) throw error;
        if (controller.signal.aborted || this.disposed) throw new Error("历史会话扫描已取消。");
        recordRuntimeWarning("history-import", new Error("HISTORY_SCAN_FAILED"), {
          operation: "scan",
        });
        throw new Error("历史会话扫描失败，请检查来源和访问权限。");
      }
      if (collection?.staging) {
        try {
          staging = openStage(collection.staging);
        } catch {
          recordRuntimeWarning("history-import", new Error("HISTORY_STAGING_OPEN_FAILED"), {
            operation: "scan-result",
          });
          throw new Error("历史暂存文件不可用，请重新扫描。");
        }
      }
      if (this.disposed || controller.signal.aborted || generation !== this.generation)
        throw new Error("历史会话扫描已取消。");
      this.assertPolicy();
      let items: Map<string, SnapshotItem>;
      let statuses: HistorySourceStatus[];
      try {
        ({ items, statuses } = await this.buildSnapshot(
          collection,
          request,
          staging,
          controller,
          generation,
        ));
      } catch (error) {
        if (controller.signal.aborted || this.disposed || generation !== this.generation)
          throw new Error("历史会话扫描已取消。");
        recordRuntimeWarning("history-import", new Error("HISTORY_SCAN_RESULT_INVALID"), {
          operation: "scan-result",
        });
        if (error instanceof Error && error.message === "preview metadata budget")
          throw new Error("会话预览摘要超过 128 MiB，请分来源或缩小范围扫描。");
        throw new Error("历史会话扫描结果无效或超出数量、大小限制，未导入任何内容。");
      }
      if (this.disposed || controller.signal.aborted || generation !== this.generation)
        throw new Error("历史会话扫描已取消。");
      this.assertPolicy();
      const id = randomUUID();
      const expiresAt = (this.options.now?.() ?? Date.now()) + TTL;
      const model = defaultModel(this.repository);
      this.current = { id, expiresAt, items, defaultModel: model, staging };
      transferred = true;
      this.scheduleExpiry(id);
      sendProgress(onProgress, {
        ...lastProgress,
        stage: "complete",
        source: null,
        sessions: items.size,
        completed: items.size,
      });
      return structuredClone({
        scanId: id,
        expiresAt: new Date(expiresAt).toISOString(),
        sources: statuses,
        candidates: [...items.values()].map((item) => item.view),
        defaultModel: model,
      });
    } catch (error) {
      sendProgress(onProgress, {
        ...lastProgress,
        stage: controller.signal.aborted ? "cancelled" : "error",
      });
      throw error;
    } finally {
      if (!transferred) closeStage(staging);
      if (this.active?.controller === controller) this.active = null;
      this.scanning = false;
    }
  }

  private async buildSnapshot(
    collection: HistoryCollection,
    request: HistoryScanInput,
    staging: Staging | undefined,
    controller: AbortController,
    generation: number,
  ): Promise<{ items: Map<string, SnapshotItem>; statuses: HistorySourceStatus[] }> {
    if (
      !record(collection) ||
      !Array.isArray(collection.sessions) ||
      collection.sessions.length > HISTORY_IMPORT_MAX_SESSIONS ||
      !Array.isArray(collection.sources) ||
      collection.sources.length > request.sources.length ||
      (staging && collection.sessions.length !== 0)
    )
      throw new Error("invalid collection");
    const statusBySource = new Map<HistoryImportSource, HistorySourceStatus>();
    for (const entry of collection.sources) {
      if (
        !record(entry) ||
        !source(entry.source) ||
        !request.sources.includes(entry.source) ||
        statusBySource.has(entry.source) ||
        !["found", "not_found", "unsupported", "error"].includes(entry.status) ||
        !Number.isSafeInteger(entry.count) ||
        entry.count < 0
      )
        throw new Error("invalid source status");
      statusBySource.set(entry.source, {
        source: entry.source,
        status: entry.status,
        count: 0,
        warnings: warnings(entry.warnings),
      });
    }
    const items = new Map<string, SnapshotItem>();
    let totalMessages = 0;
    let totalBytes = 0;
    let metadataBytes = 0;
    const imported = importedIndex(this.repository);
    const workspaces = workspaceAliases(this.repository);
    const counts = new Map<HistoryImportSource, number>();
    function* stagedRows(stage: Staging): Generator<{ stageSeq: number; session: unknown }> {
      const query = stage.database.prepare(
        `SELECT seq, CASE WHEN length(CAST(data AS BLOB)) <= ${MAX_SESSION_METADATA_BYTES} THEN data END AS data FROM sessions ORDER BY seq`,
      );
      for (const row of query.iterate()) {
        if (!Number.isSafeInteger(row.seq) || typeof row.data !== "string")
          throw new Error("invalid stage row");
        yield { stageSeq: row.seq as number, session: JSON.parse(row.data) as unknown };
      }
    }
    const rows: Iterable<{ stageSeq?: number; session: unknown }> = staging
      ? stagedRows(staging)
      : collection.sessions.map((session) => ({ session }));
    for (const row of rows) {
      if (this.disposed || controller.signal.aborted || generation !== this.generation)
        throw new Error("scan cancelled");
      if (items.size >= HISTORY_IMPORT_MAX_SESSIONS || !record(row.session))
        throw new Error("session budget");
      const session = row.session;
      if (
        !source(session.source) ||
        !request.sources.includes(session.source) ||
        (session.archived !== undefined && typeof session.archived !== "boolean") ||
        (session.requiresReview !== undefined && typeof session.requiresReview !== "boolean")
      )
        throw new Error("invalid session");
      const sourceName = session.source;
      const sourceId = safeLabel(session.sourceId, 2048);
      const title = safeLabel(session.title, 256);
      const origin = safeLabel(session.origin, 4096);
      if (
        !sourceId ||
        !title ||
        !origin ||
        (session.workspacePath !== null && typeof session.workspacePath !== "string")
      )
        throw new Error("invalid metadata");
      const originalWorkspace = session.workspacePath as string | null;
      const workspacePath = localPath(originalWorkspace)
        ? groupedWorkspace(originalWorkspace, workspaces)
        : null;
      const createdAt = timestamp(session.createdAt);
      const updatedAt = timestamp(session.updatedAt);
      const archived = session.archived === true;
      const sessionWarnings = warnings(session.warnings);
      if (originalWorkspace !== null && !workspacePath)
        sessionWarnings.push("原工作目录不符合当前系统的本地绝对路径格式，导入后未绑定工作目录。");
      let messageCount: number;
      let byteCount: number;
      let digest: string;
      let excerpt: string;
      let messages: HistoricalMessage[] | undefined;
      if (staging) {
        if (
          !Number.isSafeInteger(session.messageCount) ||
          (session.messageCount as number) < 1 ||
          !Number.isSafeInteger(session.byteCount) ||
          (session.byteCount as number) < 0 ||
          typeof session.digest !== "string" ||
          !/^[0-9a-f]{64}$/.test(session.digest) ||
          typeof session.excerpt !== "string" ||
          session.excerpt.length > 400 ||
          session.excerpt.includes("\0")
        )
          throw new Error("invalid staged session metadata");
        messageCount = session.messageCount as number;
        byteCount = session.byteCount as number;
        digest = session.digest;
        excerpt = session.excerpt;
      } else {
        if (
          !Array.isArray(session.messages) ||
          !session.messages.length ||
          session.messages.length > MAX_MESSAGES - totalMessages
        )
          throw new Error("invalid messages");
        messageCount = session.messages.length;
        const hash = digestStart(
          sourceName,
          sourceId,
          originalWorkspace,
          title,
          createdAt,
          updatedAt,
          archived,
        );
        messages = [];
        byteCount = 0;
        let userExcerpt = "";
        let textExcerpt = "";
        for (const value of session.messages) {
          const parsed = parseMessage(value as ParsedHistoryMessage);
          if (messages.length) hash.update(",");
          hash.update(JSON.stringify(parsed.raw));
          messages.push(parsed.stored);
          byteCount += parsed.bytes;
          if (byteCount > HISTORY_IMPORT_BYTE_BUDGET - totalBytes) throw new Error("text budget");
          if (!textExcerpt && parsed.raw.kind === "text") textExcerpt = parsed.raw.text;
          if (!userExcerpt && parsed.raw.kind === "text" && parsed.raw.role === "user")
            userExcerpt = parsed.raw.text;
        }
        digest = hash.update("]]").digest("hex");
        excerpt = Array.from((userExcerpt || textExcerpt).slice(0, 400))
          .slice(0, 200)
          .join("");
      }
      totalMessages += messageCount;
      totalBytes += byteCount;
      if (totalMessages > MAX_MESSAGES || totalBytes > HISTORY_IMPORT_BYTE_BUDGET)
        throw new Error("history budget");
      const provenance: Provenance = {
        source: sourceName,
        sourceId,
        digest,
        origin,
        warnings: sessionWarnings,
      };
      const id = randomUUID();
      const view: HistoryCandidateView = {
        id,
        source: sourceName,
        title,
        workspacePath,
        createdAt,
        updatedAt,
        archived,
        messageCount,
        excerpt,
        alreadyImported: imported.has(identity(provenance)),
        warnings: sessionWarnings,
        ...(session.requiresReview ? { requiresReview: true } : {}),
      };
      metadataBytes += Buffer.byteLength(JSON.stringify([view, provenance]), "utf8");
      if (metadataBytes > MAX_PREVIEW_METADATA_BYTES) throw new Error("preview metadata budget");
      items.set(id, {
        view,
        provenance,
        originalWorkspace,
        byteCount,
        messages,
        stageSeq: row.stageSeq,
      });
      counts.set(sourceName, (counts.get(sourceName) ?? 0) + 1);
      if (items.size % 256 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const statuses = request.sources.map<HistorySourceStatus>((entry) => {
      const supplied = statusBySource.get(entry) ?? {
        source: entry,
        status: "not_found" as const,
        count: 0,
        warnings: [],
      };
      const count = counts.get(entry) ?? 0;
      return {
        ...supplied,
        count,
        status:
          supplied.status === "error"
            ? "error"
            : count
              ? "found"
              : supplied.status === "found"
                ? "unsupported"
                : supplied.status,
      };
    });
    return { items, statuses };
  }

  async import(
    input: HistoryImportInput,
    onProgress?: (progress: HistoryImportProgress) => void,
  ): Promise<HistoryImportResult> {
    this.assertPolicy();
    if (this.scanning || this.importing) throw new Error("历史会话扫描或导入正在进行，请稍候。");
    if (
      !record(input) ||
      Object.keys(input).some(
        (key) => key !== "scanId" && key !== "candidateIds" && key !== "operationId",
      ) ||
      typeof input.scanId !== "string" ||
      !Array.isArray(input.candidateIds) ||
      !input.candidateIds.length ||
      input.candidateIds.length > HISTORY_IMPORT_MAX_SESSIONS ||
      input.candidateIds.some((id) => typeof id !== "string") ||
      new Set(input.candidateIds).size !== input.candidateIds.length ||
      (input.operationId !== undefined && !validOperationId(input.operationId))
    )
      throw new Error("历史会话导入选择无效。");
    const current = this.current;
    if (
      !current ||
      current.id !== input.scanId ||
      current.expiresAt <= (this.options.now?.() ?? Date.now())
    ) {
      if (current && current.expiresAt <= (this.options.now?.() ?? Date.now())) this.clear();
      throw new Error("历史会话扫描已过期或失效，请重新扫描。");
    }
    const items = input.candidateIds.map((id) => {
      const item = current.items.get(id);
      if (!item) throw new Error("所选历史会话不属于当前扫描结果。");
      return item;
    });
    const model = defaultModel(this.repository);
    if (
      !model ||
      !current.defaultModel ||
      model.providerId !== current.defaultModel.providerId ||
      model.modelId !== current.defaultModel.modelId
    )
      throw new Error("默认文本供应商或模型已变化或不可用，请配置后重新扫描历史会话。");
    const imported = importedIndex(this.repository);
    const workspaces = workspaceAliases(this.repository);
    const operationId = input.operationId ?? randomUUID();
    const controller = new AbortController();
    this.active = { id: operationId, controller };
    this.importing = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    let count = 0;
    let skipped = 0;
    let failed = 0;
    let messageCount = 0;
    let processedBytes = 0;
    let processed = 0;
    let stoppedReason: string | undefined;
    const sessionIds: string[] = [];
    const completedCandidateIds: string[] = [];
    const report = (stage: HistoryImportProgress["stage"], item?: SnapshotItem) =>
      sendProgress(onProgress, {
        operationId,
        phase: "import",
        stage,
        source: item?.view.source ?? null,
        bytesProcessed: processedBytes,
        byteBudget: HISTORY_IMPORT_BYTE_BUDGET,
        copiedBytes: 0,
        sessions: count,
        messages: messageCount,
        completed: processed,
        total: items.length,
      });
    report("write");
    try {
      await this.pendingCleanup;
      for (const item of items) {
        if (controller.signal.aborted || this.disposed) break;
        try {
          this.assertPolicy();
          const latest = defaultModel(this.repository);
          if (
            !latest ||
            latest.providerId !== model.providerId ||
            latest.modelId !== model.modelId
          ) {
            stoppedReason = "默认文本供应商或模型已变化，剩余会话未导入；请重新扫描。";
            recordRuntimeWarning("history-import", new Error("HISTORY_IMPORT_MODEL_CHANGED"), {
              operation: "import-stop",
              attempt: processed,
              status: `total:${items.length}`,
            });
            break;
          }
          const key = identity(item.provenance);
          if (imported.has(key)) {
            skipped++;
          } else {
            this.assertPolicy();
            const stream = current.staging
              ? readStagedMessages(current.staging, item)
              : (item.messages ?? []);
            const saved = await this.repository.insertImportedSessionBatched(
              {
                title: item.view.title,
                agentMode: item.view.source === "workbuddy" ? "work" : "code",
                providerId: model.providerId,
                modelId: model.modelId,
                workspacePath: groupedWorkspace(item.view.workspacePath, workspaces),
                createdAt: item.view.createdAt,
                updatedAt: item.view.updatedAt,
                archived: item.view.archived === true,
                messages: [],
                provenance: item.provenance,
              },
              stream,
              {
                signal: controller.signal,
                check: () => {
                  this.assertPolicy();
                  const latestModel = defaultModel(this.repository);
                  if (
                    !latestModel ||
                    latestModel.providerId !== model.providerId ||
                    latestModel.modelId !== model.modelId
                  )
                    throw new Error("HISTORY_IMPORT_MODEL_CHANGED");
                },
              },
            );
            imported.add(key);
            sessionIds.push(saved.id);
            count++;
            messageCount += item.view.messageCount;
          }
          item.view.alreadyImported = true;
          completedCandidateIds.push(item.view.id);
        } catch (error) {
          if (controller.signal.aborted || this.disposed) break;
          if (error instanceof Error && error.message === "HISTORY_IMPORT_MODEL_CHANGED") {
            stoppedReason = "默认文本供应商或模型已变化，剩余会话未导入；请重新扫描。";
            break;
          }
          if (error instanceof ManagedPolicyError) {
            if (processed === 0) throw error;
            stoppedReason = "管理策略已阻止继续导入，剩余会话未导入。";
            recordRuntimeWarning("history-import", new Error("HISTORY_IMPORT_POLICY_STOPPED"), {
              operation: "import-stop",
              attempt: processed,
              status: `total:${items.length}`,
            });
            break;
          }
          if (isStorageFailure(error)) {
            failed++;
            processed++;
            stoppedReason =
              "本地数据库或暂存文件读写失败，已停止导入；请检查磁盘空间、文件权限和占用后重试。";
            recordRuntimeWarning("history-import", new Error("HISTORY_IMPORT_STORAGE_STOPPED"), {
              operation: "import-stop",
              attempt: processed,
              status: `total:${items.length}`,
            });
            break;
          }
          failed++;
          recordRuntimeWarning("history-import", new Error("HISTORY_SESSION_IMPORT_FAILED"), {
            operation: "import-session",
            attempt: processed + 1,
            status: `total:${items.length}`,
          });
        }
        processed++;
        processedBytes += item.byteCount;
        report("write", item);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      const cancelled = controller.signal.aborted || this.disposed;
      report(cancelled ? "cancelled" : stoppedReason ? "error" : "complete");
      if (this.current === current) current.expiresAt = (this.options.now?.() ?? Date.now()) + TTL;
      return {
        imported: count,
        skipped,
        messageCount,
        sessionIds,
        defaultModel: model,
        completedCandidateIds,
        ...(this.current === current
          ? { expiresAt: new Date(current.expiresAt).toISOString() }
          : {}),
        ...(failed ? { failed } : {}),
        ...(cancelled ? { cancelled: true } : {}),
        ...(stoppedReason ? { stoppedReason } : {}),
      };
    } catch (error) {
      report("error");
      throw error;
    } finally {
      if (this.active?.controller === controller) this.active = null;
      this.importing = false;
      if (this.current?.id === current.id) this.scheduleExpiry(current.id);
    }
  }

  cancel(operationId: string): { cancelled: boolean } {
    if (!validOperationId(operationId) || this.active?.id !== operationId)
      return { cancelled: false };
    this.active.controller.abort();
    return { cancelled: true };
  }

  dispose(): void {
    this.disposed = true;
    this.generation++;
    this.active?.controller.abort();
    this.clear();
  }

  private assertPolicy(): void {
    if (this.disposed) throw new Error("历史会话导入服务已关闭。");
    this.options.managedPolicy?.assertOperational("history-import");
    this.options.managedPolicy?.assertCapability("file.read", { approved: true });
  }

  private scheduleExpiry(id: string): void {
    if (this.timer) clearTimeout(this.timer);
    const current = this.current;
    if (!current || current.id !== id) return;
    const delay = current.expiresAt - (this.options.now?.() ?? Date.now());
    if (delay <= 0) {
      this.clear();
      return;
    }
    this.timer = setTimeout(() => {
      if (this.current?.id === id && !this.importing) this.clear();
    }, delay);
    this.timer.unref?.();
  }

  private clear(): void {
    const previous = this.current;
    this.current = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    closeStage(previous?.staging);
  }
}
