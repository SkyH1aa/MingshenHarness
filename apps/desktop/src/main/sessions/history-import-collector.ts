import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import type {
  HistoryCollection,
  HistoryImportProgress,
  HistoryScanInput,
  ParsedHistorySession,
} from "../../shared/history-import";
import { recordRuntimeWarning } from "../diagnostics/runtime-log";

export interface HistoryCollectorContext {
  home: string;
  appData: string;
  env: Record<string, string | undefined>;
}

function workerFile(): string {
  const packaged = join(process.resourcesPath ?? "", "history-import", "worker.cjs");
  if (process.resourcesPath && existsSync(join(process.resourcesPath, "app.asar"))) {
    if (existsSync(packaged)) return packaged;
    throw new Error("会话导入组件缺失，请重新安装应用。");
  }
  const candidate = [
    join(__dirname, "../../resources/history-import/worker.cjs"),
    join(__dirname, "../../../resources/history-import/worker.cjs"),
  ].find(existsSync);
  if (!candidate) throw new Error("会话导入组件缺失，请重新构建应用。");
  return candidate;
}

async function removeSnapshotRoot(snapshotRoot: string): Promise<void> {
  const scope = relative(resolve(tmpdir()), snapshotRoot);
  if (
    !scope ||
    scope.startsWith("..") ||
    isAbsolute(scope) ||
    !basename(snapshotRoot).startsWith("mingshen-history-import-snapshots-")
  )
    throw new Error("历史快照清理路径无效。");
  await rm(snapshotRoot, { recursive: true, force: true, maxRetries: 0 });
}

export async function collectLocalHistory(
  input: HistoryScanInput,
  signal?: AbortSignal,
  context: HistoryCollectorContext = {
    home: homedir(),
    appData: process.env.APPDATA ?? "",
    env: {
      CODEX_HOME: process.env.CODEX_HOME,
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
      WORKBUDDY_CONFIG_DIR: process.env.WORKBUDDY_CONFIG_DIR,
      ZCODE_DATA_BASE_DIR: process.env.ZCODE_DATA_BASE_DIR,
      XDG_DATA_HOME: process.env.XDG_DATA_HOME,
      OPENCODE_DB: process.env.OPENCODE_DB,
      QODER_CONFIG_DIR: process.env.QODER_CONFIG_DIR,
      QODERCN_CONFIG_DIR: process.env.QODERCN_CONFIG_DIR,
      QODER_PROJECTS_DIR: process.env.QODER_PROJECTS_DIR,
      DSH_HOME: process.env.DSH_HOME,
    },
  },
  options: { staged?: boolean; onProgress?: (progress: HistoryImportProgress) => void } = {},
): Promise<HistoryCollection> {
  if (signal?.aborted) throw new Error("历史会话扫描已取消。");
  const snapshotRoot = await mkdtemp(join(tmpdir(), "mingshen-history-import-snapshots-"));
  let worker: Worker | undefined;
  let retained = false;
  try {
    if (signal?.aborted) throw new Error("历史会话扫描已取消。");
    worker = new Worker(workerFile(), {
      workerData: {
        input: { ...input, operationId: input.operationId ?? randomUUID() },
        context,
        snapshotRoot,
      },
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    const running = worker;
    const result = await new Promise<HistoryCollection>((resolve, reject) => {
      let settled = false;
      const finish = (value?: HistoryCollection, message?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        if (value) resolve(value);
        else
          reject(
            new Error(
              message ?? "会话历史扫描失败，或连续15分钟没有进度，请检查来源和磁盘后重试。",
            ),
          );
      };
      const abort = () => finish(undefined, "历史会话扫描已取消。");
      const timer = setTimeout(() => finish(), 15 * 60_000);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) return abort();
      let lastAdvancement = "";
      running.on("message", (value: unknown) => {
        if (!value || typeof value !== "object") return finish();
        const response = value as {
          type?: string;
          ok?: unknown;
          result?: HistoryCollection;
          progress?: HistoryImportProgress;
        };
        if (response.type === "progress" && response.progress) {
          const progress = response.progress;
          const advancement = JSON.stringify([
            progress.stage,
            progress.source,
            progress.bytesProcessed,
            progress.copiedBytes,
            progress.sessions,
            progress.messages,
            progress.recordsProcessed,
          ]);
          if (advancement !== lastAdvancement) {
            lastAdvancement = advancement;
            timer.refresh();
          }
          options.onProgress?.(progress);
          return;
        }
        if (response.ok !== true || !response.result) return finish();
        finish(response.result);
      });
      running.once("error", () => finish());
      running.once("exit", () => finish());
    });
    // The worker sends only bounded metadata; historical bodies stay on disk.
    await running.terminate();
    worker = undefined;
    if (signal?.aborted) throw new Error("历史会话扫描已取消。");
    const database = join(snapshotRoot, "history-stage.sqlite");
    if (options.staged) {
      retained = true;
      return { ...result, staging: { directory: snapshotRoot, database } };
    }
    // Small, direct collector callers retain the original API. Production always
    // uses staging and never materializes the full result in the main process.
    const staged = new DatabaseSync(database, { readOnly: true, allowExtension: false });
    try {
      staged.exec(
        "PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA cache_size=-8192; PRAGMA mmap_size=0;",
      );
      const messages = staged.prepare(
        "SELECT data FROM messages WHERE session_seq=? ORDER BY ordinal",
      );
      let bytes = 0;
      const sessions: ParsedHistorySession[] = [];
      for (const row of staged.prepare("SELECT seq,data FROM sessions ORDER BY seq").iterate()) {
        if (typeof row.seq !== "number" || !Number.isSafeInteger(row.seq))
          throw new Error("历史暂存会话标识无效。");
        const session = JSON.parse(String(row.data));
        const body: ParsedHistorySession["messages"] = [];
        for (const message of messages.iterate(row.seq)) {
          bytes += Buffer.byteLength(String(message.data));
          if (bytes > 64 * 1024 * 1024) throw new Error("大型历史必须使用磁盘暂存导入。");
          body.push(JSON.parse(String(message.data)));
        }
        const {
          messageCount: _count,
          byteCount: _bytes,
          excerpt: _excerpt,
          digest: _digest,
          ...metadata
        } = session;
        sessions.push({ ...metadata, messages: body });
      }
      return { sources: result.sources, sessions };
    } finally {
      staged.close();
    }
  } finally {
    await worker?.terminate().catch(() => undefined);
    if (!retained)
      await removeSnapshotRoot(snapshotRoot).catch(() => {
        recordRuntimeWarning("history-import", new Error("HISTORY_SNAPSHOT_CLEANUP_FAILED"), {
          operation: "snapshot-cleanup",
        });
      });
  }
}
