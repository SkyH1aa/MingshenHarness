import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import type {
  WorkspaceFileSearchInput,
  WorkspaceFileSearchItem,
  WorkspaceFileSearchResult,
} from "../../shared/project-navigation";
import type { Repository } from "../storage/repository";
import {
  type GuardedDirectoryEntry,
  listGuardedDirectoryPage,
  statGuardedPath,
} from "./guarded-workspace-io";

const SKIPPED_DIRECTORIES = new Set([
  ".git",
  ".hg",
  ".svn",
  ".cache",
  ".next",
  ".nuxt",
  ".turbo",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "out",
  "target",
]);
const DEFAULT_LIMIT = 40;
const MAX_LIMIT = 100;
const DIRECTORY_PAGE_SIZE = 128;
const MAX_ENTRIES_PER_TURN = 512;
const MAX_DEPTH = 512;
const SEARCH_BUDGET_MS = 1_500;
const GUARD_STARTUP_ALLOWANCE_MS = 20_000;
const SEARCH_TTL_MS = 5 * 60_000;
const MAX_SEARCHES = 8;

interface DirectoryFrame {
  path: string;
  offset: number;
  entries: GuardedDirectoryEntry[];
  index: number;
  hasMore: boolean;
  loaded: boolean;
}

interface SearchState {
  id: string;
  sessionId: string;
  root: string;
  query: string;
  frames: DirectoryFrame[];
  skipped: number;
  lastUsed: number;
  busy: boolean;
  cancelled: boolean;
  controller: AbortController;
}

function frame(path: string): DirectoryFrame {
  return { path, offset: 0, entries: [], index: 0, hasMore: false, loaded: false };
}

function score(relativePath: string, name: string, query: string): number {
  const normalizedPath = relativePath.replaceAll("\\", "/").toLocaleLowerCase();
  const normalizedName = name.toLocaleLowerCase();
  if (normalizedName === query) return 0;
  if (normalizedName.startsWith(query)) return 1;
  if (normalizedName.includes(query)) return 2;
  if (normalizedPath.startsWith(query)) return 3;
  return 4;
}

function isGuardServiceFailure(error: unknown): boolean {
  return error instanceof Error && /超过整体期限|守护进程|超时|已停止|正在关闭/.test(error.message);
}

export class WorkspaceSearchService {
  private readonly searches = new Map<string, SearchState>();
  private activeRequests = 0;

  constructor(private readonly resolveWorktreeRoot?: (sessionId: string) => string | null) {}

  async findSessionFiles(
    repository: Pick<Repository, "getSession">,
    input: WorkspaceFileSearchInput,
  ): Promise<WorkspaceFileSearchResult> {
    const session = repository.getSession(input.sessionId);
    if (!session) throw new Error("会话不存在。");
    if (session.agentMode === "chat") throw new Error("ChatAgent 不开放工作区文件搜索。");
    if (!session.workspacePath) throw new Error("当前会话没有工作目录。");
    const root =
      session.executionMode === "worktree"
        ? this.resolveWorktreeRoot?.(session.id)
        : session.workspacePath;
    if (!root) throw new Error("当前会话的工作树尚未建立，无法搜索文件。");
    return this.findFiles(root, input);
  }

  async findFiles(
    rootInput: string,
    input: WorkspaceFileSearchInput,
  ): Promise<WorkspaceFileSearchResult> {
    const root = resolve(rootInput);
    const query =
      typeof input.query === "string" ? input.query.trim().toLocaleLowerCase("zh-CN") : "";
    if (!query || query.length > 120) throw new Error("文件搜索词需要 1–120 个字符。");
    if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1))
      throw new Error("文件搜索页大小无效。");
    if (
      input.cursor !== undefined &&
      (typeof input.cursor !== "string" || input.cursor.length < 1 || input.cursor.length > 80)
    )
      throw new Error("文件搜索游标无效，请重新搜索。");
    if (
      input.requestId !== undefined &&
      (typeof input.requestId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(input.requestId))
    )
      throw new Error("文件搜索请求标识无效。");
    if (input.cursor && input.requestId) throw new Error("文件搜索请求标识与游标不能同时设置。");
    const limit = Math.min(MAX_LIMIT, input.limit ?? DEFAULT_LIMIT);
    this.expireSearches();
    let search = input.cursor ? this.searches.get(input.cursor) : undefined;
    if (input.requestId && this.searches.has(input.requestId))
      throw new Error("文件搜索请求已接纳，请使用其游标继续。");
    if (
      input.cursor &&
      (!search ||
        search.root !== root ||
        search.query !== query ||
        search.sessionId !== input.sessionId)
    )
      throw new Error("文件搜索已过期或工作区已改变，请重新搜索。");
    if (input.cancel) {
      if (search) {
        search.cancelled = true;
        search.controller.abort();
        this.searches.delete(search.id);
      }
      return { root, items: [], truncated: false, nextCursor: null, hasMore: false, skipped: 0 };
    }
    if (this.activeRequests >= MAX_SEARCHES) throw new Error("工作区搜索繁忙，请稍后重试。");
    const firstPage = !search;
    if (!search) {
      if (this.searches.size >= MAX_SEARCHES) {
        const oldest = [...this.searches.values()]
          .filter((entry) => !entry.busy)
          .sort((left, right) => left.lastUsed - right.lastUsed)[0];
        if (!oldest) throw new Error("工作区搜索繁忙，请稍后重试。");
        oldest.cancelled = true;
        oldest.controller.abort();
        this.searches.delete(oldest.id);
      }
      search = {
        id: input.requestId ?? randomUUID(),
        sessionId: input.sessionId,
        root,
        query,
        frames: [frame("")],
        skipped: 0,
        lastUsed: Date.now(),
        busy: false,
        cancelled: false,
        controller: new AbortController(),
      };
      this.searches.set(search.id, search);
    }
    if (search.busy) throw new Error("上一页搜索仍在进行，请稍后重试。");
    search.busy = true;
    search.lastUsed = Date.now();
    this.activeRequests += 1;
    try {
      const result = await this.scanPage(search, limit, firstPage);
      search.lastUsed = Date.now();
      if (!result.hasMore && this.searches.get(search.id) === search)
        this.searches.delete(search.id);
      return result;
    } catch (error) {
      if ((firstPage || search.cancelled) && this.searches.get(search.id) === search)
        this.searches.delete(search.id);
      throw error;
    } finally {
      search.busy = false;
      this.activeRequests -= 1;
    }
  }

  private expireSearches(): void {
    const now = Date.now();
    for (const search of this.searches.values()) {
      if (!search.busy && now - search.lastUsed >= SEARCH_TTL_MS) {
        search.cancelled = true;
        search.controller.abort();
        this.searches.delete(search.id);
      }
    }
  }

  private async scanPage(
    search: SearchState,
    limit: number,
    firstPage: boolean,
  ): Promise<WorkspaceFileSearchResult> {
    // Work on a private copy so a failed page can be retried without advancing the cursor.
    const frames = search.frames.map((entry) => ({ ...entry, entries: [...entry.entries] }));
    let skipped = search.skipped;
    let visited = 0;
    let started = Date.now();
    let startupPending = firstPage;
    const matches: Array<WorkspaceFileSearchItem & { rank: number }> = [];
    while (frames.length && visited < MAX_ENTRIES_PER_TURN && matches.length < limit) {
      if (search.cancelled) throw new Error("文件搜索已取消。");
      if (!startupPending && Date.now() - started >= SEARCH_BUDGET_MS) break;
      const current = frames.at(-1);
      if (!current) break;
      if (current.index >= current.entries.length) {
        if (current.loaded && !current.hasMore) {
          frames.pop();
          continue;
        }
        try {
          const page = await listGuardedDirectoryPage(
            search.root,
            current.path,
            { offset: current.offset, limit: DIRECTORY_PAGE_SIZE },
            {
              signal: search.controller.signal,
              timeoutMs: startupPending
                ? GUARD_STARTUP_ALLOWANCE_MS + SEARCH_BUDGET_MS
                : SEARCH_BUDGET_MS,
            },
          );
          if (search.cancelled) throw new Error("文件搜索已取消。");
          if (startupPending) started = Date.now();
          startupPending = false;
          current.entries = page.entries;
          current.index = 0;
          current.offset = page.nextOffset;
          current.hasMore = page.hasMore;
          current.loaded = true;
        } catch (error) {
          if (!current.path || search.cancelled || isGuardServiceFailure(error)) throw error;
          skipped += 1;
          frames.pop();
        }
        continue;
      }
      const entry = current.entries[current.index];
      current.index += 1;
      visited += 1;
      if (!entry || entry.reparse) continue;
      const relativePath = join(current.path, entry.name);
      if (entry.directory) {
        if (!SKIPPED_DIRECTORIES.has(entry.name.toLocaleLowerCase())) {
          if (frames.length >= MAX_DEPTH) throw new Error("目录嵌套过深，无法安全继续搜索。");
          frames.push(frame(relativePath));
        }
        continue;
      }
      if (!relativePath.toLocaleLowerCase("zh-CN").includes(search.query)) continue;
      try {
        const stat = await statGuardedPath(search.root, relativePath, {
          signal: search.controller.signal,
          timeoutMs: SEARCH_BUDGET_MS,
        });
        if (search.cancelled) throw new Error("文件搜索已取消。");
        if (stat.state !== "file" || stat.directory) continue;
      } catch (error) {
        if (search.cancelled || isGuardServiceFailure(error)) throw error;
        skipped += 1;
        continue;
      }
      matches.push({
        name: entry.name,
        path: join(search.root, relativePath),
        relativePath,
        rank: score(relativePath, entry.name, search.query),
      });
    }
    while (frames.length) {
      const last = frames.at(-1);
      if (!last?.loaded || last.index < last.entries.length || last.hasMore) break;
      frames.pop();
    }
    if (search.cancelled || this.searches.get(search.id) !== search)
      throw new Error("文件搜索已取消。");
    search.frames = frames;
    search.skipped = skipped;
    const hasMore = frames.length > 0;
    matches.sort(
      (left, right) =>
        left.rank - right.rank ||
        left.relativePath.length - right.relativePath.length ||
        left.relativePath.localeCompare(right.relativePath, "zh-CN"),
    );
    return {
      root: search.root,
      items: matches.map(({ rank: _rank, ...item }) => item),
      truncated: hasMore,
      nextCursor: hasMore ? search.id : null,
      hasMore,
      skipped,
    };
  }
}
