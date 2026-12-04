import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import type {
  FileChange,
  FileDiff,
  FileDiffLine,
  RunSummary,
  SessionView,
  TrajectoryEvent,
} from "../../shared/domain";
import type {
  LocalReviewCommentDraft,
  LocalReviewCommentsInput,
  LocalReviewCommentsResult,
  LocalReviewFile,
  LocalReviewRequest,
  LocalReviewSnapshot,
} from "../../shared/local-review";
import type { Repository } from "../storage/repository";
import { inspectGuardedPaths, readGuardedFile, statGuardedPath } from "./guarded-workspace-io";
import { execFileInReviewWorker } from "./review-git-process";

const GIT_TIMEOUT_MS = 30_000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;
const MAX_REVIEW_FILES = 80;
const DIFF_PAGE_LINES = 1_000;
const MAX_FINGERPRINT_BYTES = 16 * 1024 * 1024;
const MAX_DIFF_INPUT_BYTES = 2_000_000;
const MAX_DIFF_INPUT_LINES = 100_000;
const MAX_DIFF_EDIT_LENGTH = 4_000;
const DIFF_TIMEOUT_MS = 500;
const MAX_COMMENTS = 20;
const MAX_COMMENT_CHARACTERS = 4_000;
const MAX_TOTAL_COMMENT_CHARACTERS = 20_000;
const MAX_QUOTE_CHARACTERS = 2_000;
const MAX_REVIEW_HISTORY_MESSAGES = 5_000;
const MAX_REVIEW_HISTORY_BYTES = 32 * 1024 * 1024;
const MAX_REVIEW_SUMMARIES = 200;
const MAX_REVIEW_SUMMARY_BYTES = 8 * 1024 * 1024;
const REVIEW_BATCH_MESSAGES = 64;
const REVIEW_BATCH_SOURCE_BYTES = 4 * 1024 * 1024;
const REVIEW_BATCH_SUMMARY_BYTES = 2 * 1024 * 1024;
const DIFF_PROCESSING_BATCH_LINES = 256;
const SESSION_PATH = /^[^:]+$/;

interface GitResult {
  stdout: string;
  stderr: string;
}

interface NameStatus {
  changeType: LocalReviewFile["changeType"];
  path: string;
}

interface SnapshotContext {
  workspacePath: string;
  root: string;
  gitPrefix: string;
  isRepository: boolean;
  currentBranch: string | null;
  baseRef: string | null;
  branches: string[];
  headCommit: string | null;
  baseCommit: string | null;
  warnings: string[];
  truncated: boolean;
  runId: string | null;
  scopeIsBranch: boolean;
  detailPaths: Set<string> | null;
  targetsOnly: boolean;
  legacyFiles: boolean;
  fileOffset: number;
  fileTotal: number;
  fileCounts: { created: number; modified: number; deleted: number };
  indexRevision: string | null;
  sourceRevision: string | null;
  signal?: AbortSignal;
}

interface ReviewSource {
  status: NameStatus;
  diff: FileDiff | null;
  additions: number;
  deletions: number;
  workingHash: string | null;
  headBlob?: string | null | undefined;
  baseBlob?: string | null | undefined;
  countsAvailable?: boolean;
  detailPending?: boolean;
  diffPage?: LocalReviewFile["diffPage"];
}

interface WorkingFile {
  hash: string | null;
  buffer: Buffer | null;
  warning: string | null;
}

type ReviewRepository = Pick<
  Repository,
  "getSession" | "getReviewSummaryBatch" | "listTrajectory" | "latestSessionRun"
>;

function splitNullSeparated(value: string): string[] {
  return value.split("\0").filter(Boolean);
}

function normalizeGitPath(value: string): string {
  return value.replaceAll("\\", "/");
}

function isSafeReviewPath(value: string): boolean {
  if (
    !value ||
    value.length > 1_000 ||
    isAbsolute(value) ||
    value.startsWith("/") ||
    /^[A-Za-z]:/.test(value) ||
    value.includes("\0") ||
    value.split(/[\\/]/).some((part) => part === ".." || part.toLowerCase() === ".git")
  ) {
    return false;
  }
  return SESSION_PATH.test(value);
}

function isObjectId(value: string | null): value is string {
  return value !== null && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value);
}

function isSafeRefName(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 250 &&
    !value.startsWith("-") &&
    !value.startsWith("/") &&
    !value.endsWith("/") &&
    !value.endsWith(".") &&
    !value.includes("..") &&
    !value.includes("@{") &&
    !value.includes("//") &&
    !Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 32 || code === 127 || "~^:?*[\\".includes(character);
    }) &&
    value.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"))
  );
}

function samePath(left: string, right: string): boolean {
  return process.platform === "win32"
    ? normalizeGitPath(left).toLocaleLowerCase("en-US") ===
        normalizeGitPath(right).toLocaleLowerCase("en-US")
    : normalizeGitPath(left) === normalizeGitPath(right);
}

function changeTypeForStatus(status: string): LocalReviewFile["changeType"] {
  if (status === "A") return "created";
  if (status === "D") return "deleted";
  return "modified";
}

function hashJson(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function exceedsDiffLineLimit(value: Buffer): boolean {
  let lines = value.length ? 1 : 0;
  for (let index = 0; index < value.length; index++) {
    const byte = value[index];
    if (byte !== 10 && byte !== 13) continue;
    if (byte === 13 && value[index + 1] === 10) index++;
    if (++lines > MAX_DIFF_INPUT_LINES) return true;
  }
  return false;
}

const textDiffWorker = `
const { parentPort, workerData } = require("node:worker_threads");
const { structuredPatch, formatPatch, OMIT_HEADERS } = require(workerData.modulePath);
const normal = value => Buffer.from(value).toString("utf8").replaceAll("\\r\\n", "\\n").replaceAll("\\r", "\\n");
structuredPatch("file", "file", normal(workerData.before), normal(workerData.after), undefined, undefined,
  { context: 3, timeout: workerData.timeout, maxEditLength: workerData.maxEditLength,
    callback: patch => parentPort.postMessage(patch ? formatPatch(patch, OMIT_HEADERS) : null) });
`;

async function guardedTextDiff(
  before: Buffer,
  after: Buffer,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const resolvedModule = require.resolve("diff");
  const unpackedModule = resolvedModule.replace(/\.asar([\\/])/, ".asar.unpacked$1");
  const worker = new Worker(textDiffWorker, {
    eval: true,
    workerData: {
      before,
      after,
      modulePath: existsSync(unpackedModule) ? unpackedModule : resolvedModule,
      timeout: DIFF_TIMEOUT_MS,
      maxEditLength: MAX_DIFF_EDIT_LENGTH,
    },
    resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 },
  });
  try {
    return await new Promise<string>((done, fail) => {
      const cancel = () => fail(signal?.reason ?? new Error("审阅已取消。"));
      const timer = setTimeout(() => fail(new Error("逐行 diff 超过时间限制。")), 3_000);
      const finish = (value: string | null) =>
        value === null ? fail(new Error("逐行 diff 超过时间或变更量限制。")) : done(value);
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
      worker.once("message", finish);
      worker.once("error", fail);
      worker.once("exit", (code) =>
        fail(new Error(`Diff worker exited before returning (${code}).`)),
      );
      worker.once("exit", () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
      });
    });
  } finally {
    await worker.terminate().catch(() => undefined);
  }
}

function diffPage(diff: FileDiff | null, offset: number | undefined) {
  if (!diff) return { diff: null, diffPage: undefined };
  if (offset === undefined) {
    const lines = diff.lines.slice(0, 4_000).map((line) => ({
      ...line,
      text: line.text.slice(0, 2_000),
    }));
    return {
      diff: {
        lines,
        truncated:
          diff.truncated ||
          diff.lines.length > lines.length ||
          diff.lines.some((line) => line.text.length > 2_000),
      },
      diffPage: undefined,
    };
  }
  const totalLines = diff.lines.length;
  return {
    diff: { lines: diff.lines.slice(offset, offset + DIFF_PAGE_LINES), truncated: diff.truncated },
    diffPage: {
      offset,
      nextOffset: offset + DIFF_PAGE_LINES < totalLines ? offset + DIFF_PAGE_LINES : null,
      totalLines,
    },
  };
}

async function visitDiffLines(value: string, visit: (line: string) => void, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const newline = /\r\n|[\r\n]/g;
  let start = 0;
  let batchLines = 0;
  let match = newline.exec(value);
  while (match) {
    visit(value.slice(start, match.index));
    start = newline.lastIndex;
    if (++batchLines >= DIFF_PROCESSING_BATCH_LINES) {
      await yieldToEventLoop();
      signal?.throwIfAborted();
      batchLines = 0;
    }
    match = newline.exec(value);
  }
  signal?.throwIfAborted();
  visit(value.slice(start));
}

async function visitDiffJson(
  diff: FileDiff | null,
  visit: (chunk: string) => boolean | undefined,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (!diff) {
    visit("null");
    return;
  }
  if (visit("{") === false) return;
  let first = true;
  for (const key of Object.keys(diff) as Array<keyof FileDiff>) {
    const value = diff[key];
    if (value === undefined) continue;
    if (visit(`${first ? "" : ","}${JSON.stringify(key)}:`) === false) return;
    first = false;
    if (key !== "lines") {
      if (visit(JSON.stringify(value)) === false) return;
      continue;
    }
    if (visit("[") === false) return;
    for (let index = 0; index < diff.lines.length; index += DIFF_PROCESSING_BATCH_LINES) {
      const batch = diff.lines.slice(index, index + DIFF_PROCESSING_BATCH_LINES);
      const chunk = JSON.stringify(batch).slice(1, -1);
      if (visit(`${index ? "," : ""}${chunk}`) === false) return;
      await yieldToEventLoop();
      signal?.throwIfAborted();
    }
    if (visit("]") === false) return;
  }
  visit("}");
}

async function createdFileDiff(
  value: string,
  signal?: AbortSignal,
): Promise<{
  additions: number;
  deletions: number;
  diff: FileDiff | null;
}> {
  const lines: FileDiffLine[] = [];
  await visitDiffLines(
    value,
    (text) => {
      lines.push({ type: "added", oldLine: null, newLine: lines.length + 1, text });
    },
    signal,
  );
  if (lines.at(-1)?.text === "") lines.pop();
  return {
    additions: lines.length,
    deletions: 0,
    diff: lines.length
      ? {
          lines,
          truncated: false,
        }
      : null,
  };
}

async function parseUnifiedDiff(
  value: string,
  signal?: AbortSignal,
): Promise<{ diff: FileDiff | null; truncated: boolean; additions: number; deletions: number }> {
  const lines: FileDiffLine[] = [];
  let additions = 0;
  let deletions = 0;
  let oldLine = 0;
  let newLine = 0;
  let oldRemaining = 0;
  let newRemaining = 0;
  let inHunk = false;
  const truncated = false;

  const visit = (rawLine: string) => {
    const header =
      rawLine.startsWith("@@") && /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(rawLine);
    if (header) {
      oldLine = Number(header[1]);
      oldRemaining = header[2] === undefined ? 1 : Number(header[2]);
      newLine = Number(header[3]);
      newRemaining = header[4] === undefined ? 1 : Number(header[4]);
      inHunk = true;
      return;
    }
    if (!inHunk) return;

    const marker = rawLine[0] ?? "";
    const text = rawLine.slice(1);

    if (marker === " " && oldRemaining > 0 && newRemaining > 0) {
      lines.push({ type: "context", oldLine, newLine, text });
      oldLine += 1;
      newLine += 1;
      oldRemaining -= 1;
      newRemaining -= 1;
    } else if (marker === "-" && oldRemaining > 0) {
      lines.push({ type: "removed", oldLine, newLine: null, text });
      deletions++;
      oldLine += 1;
      oldRemaining -= 1;
    } else if (marker === "+" && newRemaining > 0) {
      lines.push({ type: "added", oldLine: null, newLine, text });
      additions++;
      newLine += 1;
      newRemaining -= 1;
    } else if (marker === "\\") {
      return;
    } else {
      inHunk = false;
      return;
    }
    if (oldRemaining <= 0 && newRemaining <= 0) inHunk = false;
  };
  await visitDiffLines(value, visit, signal);

  return {
    diff: lines.length ? { lines, truncated } : null,
    truncated,
    additions,
    deletions,
  };
}

function mergeFileChanges(changes: FileChange[]): FileChange[] {
  const merged = new Map<string, FileChange>();
  for (const change of changes) {
    const key =
      process.platform === "win32"
        ? normalizeGitPath(change.path).toLocaleLowerCase("en-US")
        : normalizeGitPath(change.path);
    merged.set(key, { ...change, path: normalizeGitPath(change.path) });
  }
  return [...merged.values()];
}

function activityFileChanges(events: TrajectoryEvent[]): FileChange[] {
  const changes: FileChange[] = [];
  for (const event of events) {
    if (event.type !== "activity") continue;
    const payload = event.payload as { activity?: { fileChange?: FileChange | null } } | null;
    if (payload?.activity?.fileChange) changes.push(payload.activity.fileChange);
  }
  return changes;
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  callback: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  const output = new Array<R>(values.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, values.length || 1) }, async () => {
    while (cursor < values.length) {
      const index = cursor;
      cursor += 1;
      output[index] = await callback(values[index] as T, index);
    }
  });
  await Promise.all(workers);
  return output;
}

export class LocalReviewService {
  private readonly cache = new Map<string, { source: ReviewSource; bytes: number }>();
  private cacheBytes = 0;
  constructor(
    private readonly repository: ReviewRepository,
    private readonly worktreePath: (sessionId: string) => string | null = () => null,
  ) {}

  private async git(root: string, args: string[], signal?: AbortSignal): Promise<GitResult> {
    const result = await execFileInReviewWorker(
      "git.exe",
      ["-c", "core.hooksPath=NUL", "-c", "core.fsmonitor=false", "--literal-pathspecs", ...args],
      {
        cwd: root,
        env: { ...process.env, GIT_PAGER: "cat", GIT_TERMINAL_PROMPT: "0" },
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER,
        encoding: "utf8",
        ...(signal ? { signal } : {}),
      },
    );
    return { stdout: result.stdout, stderr: result.stderr };
  }

  private async gitBuffer(root: string, args: string[], signal?: AbortSignal): Promise<Buffer> {
    const result = await execFileInReviewWorker(
      "git.exe",
      ["-c", "core.hooksPath=NUL", "-c", "core.fsmonitor=false", "--literal-pathspecs", ...args],
      {
        cwd: root,
        env: { ...process.env, GIT_PAGER: "cat", GIT_TERMINAL_PROMPT: "0" },
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: MAX_DIFF_INPUT_BYTES,
        encoding: "buffer",
        ...(signal ? { signal } : {}),
      },
    );
    return result.stdout;
  }

  private async gitOptional(
    root: string,
    args: string[],
    signal?: AbortSignal,
  ): Promise<string | null> {
    try {
      return (await this.git(root, args, signal)).stdout.trim() || null;
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  }

  private async repositoryRoot(
    workspacePath: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const root = await this.gitOptional(workspacePath, ["rev-parse", "--show-toplevel"], signal);
    if (!root || !isAbsolute(root)) return null;
    const resolvedRoot = resolve(root);
    const local = relative(resolvedRoot, workspacePath);
    if (local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) {
      throw new Error("Git 仓库根目录与当前工作目录不匹配。");
    }
    return resolvedRoot;
  }

  private async resolveCommit(
    root: string,
    revision: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const output = await this.gitOptional(
      root,
      ["rev-parse", "--verify", "--quiet", "--end-of-options", `${revision}^{commit}`],
      signal,
    );
    return isObjectId(output) ? output.toLowerCase() : null;
  }

  private async branches(root: string, signal?: AbortSignal): Promise<string[]> {
    const output = await this.gitOptional(
      root,
      ["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"],
      signal,
    );
    return output
      ? [
          ...new Set(
            output
              .split(/\r?\n/)
              .map((value) => value.trim())
              .filter((value) => isSafeRefName(value) && !value.endsWith("/HEAD")),
          ),
        ].slice(0, 250)
      : [];
  }

  private chooseBaseRef(currentBranch: string | null, branches: string[]): string | null {
    const candidates = ["main", "master", "origin/main", "origin/master"];
    return (
      candidates.find((branch) => branch !== currentBranch && branches.includes(branch)) ??
      branches.find((branch) => branch !== currentBranch) ??
      null
    );
  }

  private async parseNameStatus(output: string): Promise<NameStatus[]> {
    const tokens = splitNullSeparated(output);
    const statuses: NameStatus[] = [];
    for (let index = 0; index + 1 < tokens.length; index += 2) {
      const status = tokens[index]?.slice(0, 1) ?? "";
      const path = tokens[index + 1] ?? "";
      if (!status || !isSafeReviewPath(path)) continue;
      statuses.push({ changeType: changeTypeForStatus(status), path: normalizeGitPath(path) });
    }
    return statuses;
  }

  private async workingStatuses(
    root: string,
    head: string | null,
    signal?: AbortSignal,
  ): Promise<NameStatus[]> {
    if (!head) {
      const indexed = (await this.git(root, ["ls-files", "-z", "--", "."], signal)).stdout;
      const untracked = (
        await this.git(
          root,
          ["ls-files", "--others", "--exclude-standard", "-z", "--", "."],
          signal,
        )
      ).stdout;
      return [...new Set([...splitNullSeparated(indexed), ...splitNullSeparated(untracked)])]
        .filter(isSafeReviewPath)
        .map((path) => ({ changeType: "created" as const, path: normalizeGitPath(path) }));
    }

    const tracked = await this.parseNameStatus(
      (
        await this.git(
          root,
          [
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--relative",
            "--no-renames",
            "--name-status",
            "-z",
            head,
            "--",
            ".",
          ],
          signal,
        )
      ).stdout,
    );
    const untrackedOutput = (
      await this.git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", "."], signal)
    ).stdout;
    const statuses = new Map<string, NameStatus>();
    for (const item of tracked) statuses.set(normalizeGitPath(item.path), item);
    for (const path of splitNullSeparated(untrackedOutput)) {
      if (isSafeReviewPath(path)) {
        statuses.set(normalizeGitPath(path), {
          changeType: "created",
          path: normalizeGitPath(path),
        });
      }
    }
    return [...statuses.values()];
  }

  private async readWorkingFile(
    root: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<WorkingFile> {
    try {
      const metadata = await statGuardedPath(root, path, signal ? { signal } : {});
      if (metadata.state === "missing") return { hash: "missing", buffer: null, warning: null };
      if (metadata.directory) {
        return { hash: null, buffer: null, warning: `${path} 不是普通文件。` };
      }
      if (metadata.size > MAX_FINGERPRINT_BYTES) {
        return { hash: null, buffer: null, warning: `${path} 超过 16 MiB，无法安全审阅。` };
      }
      const file = await readGuardedFile(
        root,
        path,
        MAX_FINGERPRINT_BYTES,
        signal ? { signal } : {},
      );
      return { hash: file.sha256, buffer: file.buffer, warning: null };
    } catch (error) {
      signal?.throwIfAborted();
      return { hash: null, buffer: null, warning: `${path} 无法安全读取：${String(error)}` };
    }
  }

  private async gitFileDiff(
    context: SnapshotContext,
    status: NameStatus,
    revisionArgs: string[],
    workingScope: boolean,
    warnings: string[],
  ): Promise<ReviewSource> {
    const root = context.root;
    const working = await this.readWorkingFile(root, status.path, context.signal);
    if (working.warning) {
      warnings.push(working.warning);
      return {
        status,
        diff: null,
        additions: 0,
        deletions: 0,
        workingHash: null,
        countsAvailable: false,
      };
    }
    const cacheKey = working.hash
      ? hashJson([
          root,
          context.gitPrefix,
          context.headCommit,
          context.baseCommit,
          status.path,
          status.changeType,
          workingScope,
          working.hash,
        ])
      : null;
    const cached = cacheKey ? this.cache.get(cacheKey) : undefined;
    if (cached) {
      this.cache.delete(cacheKey as string);
      this.cache.set(cacheKey as string, cached);
      return cached.source;
    }
    if (status.changeType === "created" && workingScope) {
      const buffer = working.buffer;
      if (
        !buffer ||
        buffer.length > MAX_DIFF_INPUT_BYTES ||
        buffer.includes(0) ||
        exceedsDiffLineLimit(buffer)
      ) {
        warnings.push(
          !buffer
            ? `${status.path} 不存在，未生成逐行 diff。`
            : buffer.includes(0)
              ? `${status.path} 是二进制文件。`
              : `${status.path} 超过逐行 diff 的大小或行数限制。`,
        );
        return {
          status,
          diff: null,
          additions: 0,
          deletions: 0,
          workingHash: working.hash,
          countsAvailable: false,
        };
      }
      const created = await createdFileDiff(
        buffer.toString("utf8").replace(/^\uFEFF/, ""),
        context.signal,
      );
      const source: ReviewSource = {
        status,
        diff: created.diff,
        additions: created.additions,
        deletions: created.deletions,
        workingHash: working.hash,
      };
      if (cacheKey) await this.cacheSource(cacheKey, source, context.signal);
      return source;
    }

    let headBlob: string | null | undefined;
    let baseBlob: string | null | undefined;
    try {
      let output: string;
      if (workingScope) {
        const gitPath = context.gitPrefix ? `${context.gitPrefix}/${status.path}` : status.path;
        headBlob = context.headCommit
          ? await this.gitBlob(root, context.headCommit, gitPath, context.signal)
          : null;
        if (!headBlob) throw new Error("固定 HEAD 中没有可读取的文件对象。");
        const before = await this.readDiffBlob(root, headBlob, context.signal);
        const after = working.buffer ?? Buffer.alloc(0);
        if (
          after.length > MAX_DIFF_INPUT_BYTES ||
          after.includes(0) ||
          exceedsDiffLineLimit(after)
        ) {
          throw new Error("文件为二进制内容或超过逐行 diff 的大小或行数限制。");
        }
        const bounded = await guardedTextDiff(before, after, context.signal);
        output = bounded;
      } else {
        // Git computes branch hunks out of process. Check the fixed commit blobs,
        // not the possibly smaller working copy, before requesting their patch.
        const gitPath = context.gitPrefix ? `${context.gitPrefix}/${status.path}` : status.path;
        baseBlob = context.baseCommit
          ? await this.gitBlob(root, context.baseCommit, gitPath, context.signal)
          : null;
        const branchHeadBlob = context.headCommit
          ? await this.gitBlob(root, context.headCommit, gitPath, context.signal)
          : null;
        headBlob = branchHeadBlob;
        if (
          (!baseBlob && status.changeType !== "created") ||
          (!branchHeadBlob && status.changeType !== "deleted")
        ) {
          throw new Error("固定分支提交中没有可读取的文件对象。");
        }
        for (const blob of [baseBlob, branchHeadBlob]) {
          if (blob) await this.readDiffBlob(root, blob, context.signal);
        }
        output = (
          await this.git(
            root,
            [
              "diff",
              "--no-ext-diff",
              "--no-textconv",
              "--no-color",
              "--no-renames",
              "--relative",
              "--unified=3",
              ...revisionArgs,
              "--",
              status.path,
            ],
            context.signal,
          )
        ).stdout;
      }
      const parsed = await parseUnifiedDiff(output, context.signal);
      if (parsed.truncated) warnings.push(`${status.path} 的 diff 已截断。`);
      const binary = !parsed.diff && /binary files|GIT binary patch/i.test(output);
      if (binary) {
        warnings.push(`${status.path} 是二进制文件，未显示逐行内容。`);
      }
      const source: ReviewSource = {
        status,
        diff: parsed.diff,
        additions: parsed.additions,
        deletions: parsed.deletions,
        workingHash: working.hash,
        headBlob,
        baseBlob,
        countsAvailable: !parsed.truncated && !binary,
      };
      if (cacheKey && !binary) await this.cacheSource(cacheKey, source, context.signal);
      return source;
    } catch (error) {
      context.signal?.throwIfAborted();
      warnings.push(`${status.path} 的 diff 无法读取或超过大小预算。${String(error)}`);
      return {
        status,
        diff: null,
        additions: 0,
        deletions: 0,
        workingHash: working.hash,
        headBlob,
        baseBlob,
        countsAvailable: false,
      };
    }
  }

  private async cacheSource(
    key: string,
    source: ReviewSource,
    signal?: AbortSignal,
  ): Promise<void> {
    let bytes = 0;
    await visitDiffJson(
      source.diff,
      (chunk) => {
        bytes += Buffer.byteLength(chunk);
        return bytes <= 2 * 1024 * 1024;
      },
      signal,
    );
    if (bytes > 2 * 1024 * 1024) return;
    const previous = this.cache.get(key);
    if (previous) this.cacheBytes -= previous.bytes;
    this.cache.delete(key);
    this.cache.set(key, { source, bytes });
    this.cacheBytes += bytes;
    while (this.cache.size > 8 || this.cacheBytes > 8 * 1024 * 1024) {
      const oldest = this.cache.entries().next().value;
      if (!oldest) break;
      this.cache.delete(oldest[0]);
      this.cacheBytes -= oldest[1].bytes;
    }
  }

  private async readDiffBlob(root: string, blob: string, signal?: AbortSignal): Promise<Buffer> {
    const kind = await this.gitOptional(root, ["cat-file", "-t", blob], signal);
    const sizeText = await this.gitOptional(root, ["cat-file", "-s", blob], signal);
    const size = sizeText && /^\d+$/.test(sizeText) ? Number(sizeText) : NaN;
    if (kind !== "blob" || !Number.isSafeInteger(size) || size > MAX_DIFF_INPUT_BYTES) {
      throw new Error("提交中的文件不是有界的普通 blob。");
    }
    const buffer = await this.gitBuffer(root, ["cat-file", "blob", blob], signal);
    if (buffer.length !== size || buffer.includes(0) || exceedsDiffLineLimit(buffer)) {
      throw new Error("文件为二进制内容或超过逐行 diff 的大小或行数限制。");
    }
    return buffer;
  }

  private async gitBlob(
    root: string,
    revision: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const output = await this.gitOptional(
      root,
      ["rev-parse", "--verify", "--quiet", "--end-of-options", `${revision}:${path}`],
      signal,
    );
    return isObjectId(output) ? output.toLowerCase() : null;
  }

  private async versionFor(
    context: SnapshotContext,
    source: ReviewSource,
    identity: string,
  ): Promise<string> {
    const gitPath = context.gitPrefix
      ? `${context.gitPrefix}/${source.status.path}`
      : source.status.path;
    const headBlob =
      source.headBlob !== undefined
        ? source.headBlob
        : context.isRepository && context.headCommit
          ? await this.gitBlob(context.root, context.headCommit, gitPath, context.signal)
          : null;
    const baseBlob =
      source.baseBlob !== undefined
        ? source.baseBlob
        : context.isRepository && context.baseCommit && context.scopeIsBranch
          ? await this.gitBlob(context.root, context.baseCommit, gitPath, context.signal)
          : null;
    const prefix = JSON.stringify({
      identity,
      path: source.status.path,
      changeType: source.status.changeType,
      additions: source.additions,
      deletions: source.deletions,
    });
    const hash = createHash("sha256").update(`${prefix.slice(0, -1)},"diff":`);
    await visitDiffJson(
      source.diff,
      (chunk) => {
        hash.update(chunk);
      },
      context.signal,
    );
    hash.update(
      JSON.stringify({
        workingHash: source.workingHash,
        headBlob,
        baseBlob,
      }).replace(/^\{/, ","),
    );
    context.signal?.throwIfAborted();
    return hash.digest("hex");
  }

  private async buildGitSources(
    context: SnapshotContext,
    scope: "git" | "branch",
  ): Promise<ReviewSource[]> {
    if (!context.isRepository) {
      context.warnings.push("当前工作目录不是 Git 仓库。");
      return [];
    }
    let statuses: NameStatus[];
    let revisionArgs: string[];
    if (scope === "branch") {
      if (!context.baseCommit || !context.headCommit) {
        context.warnings.push("没有可用于分支比较的基准或 HEAD。");
        return [];
      }
      const mergeBase = await this.gitOptional(
        context.root,
        ["merge-base", context.baseCommit, context.headCommit],
        context.signal,
      );
      if (!isObjectId(mergeBase)) {
        context.warnings.push("所选分支与当前 HEAD 没有共同祖先。");
        return [];
      }
      context.baseCommit = mergeBase.toLowerCase();
      statuses = await this.parseNameStatus(
        (
          await this.git(
            context.root,
            [
              "diff",
              "--no-ext-diff",
              "--no-textconv",
              "--no-renames",
              "--relative",
              "--name-status",
              "-z",
              mergeBase,
              context.headCommit,
              "--",
              ".",
            ],
            context.signal,
          )
        ).stdout,
      );
      revisionArgs = [mergeBase, context.headCommit];
    } else {
      statuses = await this.workingStatuses(context.root, context.headCommit, context.signal);
      revisionArgs = context.headCommit ? [context.headCommit] : [];
    }

    const sorted = statuses.sort((left, right) => left.path.localeCompare(right.path));
    const page = this.pageSources(
      sorted,
      (status) => status.path,
      (status) => status.changeType,
      context,
    );
    return mapWithConcurrency(page, 3, async (status) => {
      context.signal?.throwIfAborted();
      if (context.detailPaths && !context.detailPaths.has(status.path)) {
        return {
          status,
          diff: null,
          workingHash: null,
          additions: 0,
          deletions: 0,
          countsAvailable: false,
          detailPending: true,
        };
      }
      return this.gitFileDiff(context, status, revisionArgs, scope === "git", context.warnings);
    });
  }

  private normalizeSessionChangePath(
    workspacePath: string,
    value: string,
    warnings: string[],
  ): string | null {
    if (!isAbsolute(value)) {
      return isSafeReviewPath(value) ? normalizeGitPath(value) : null;
    }
    const local = relative(workspacePath, value);
    if (
      !local ||
      local === ".." ||
      local.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
      isAbsolute(local) ||
      !isSafeReviewPath(local)
    ) {
      warnings.push("已忽略工作区外的历史文件变更。");
      return null;
    }
    return normalizeGitPath(local);
  }

  private async reviewSummaries(
    sessionId: string,
    latestOnly: boolean,
    signal?: AbortSignal,
  ): Promise<{ summaries: Array<Pick<RunSummary, "runId" | "fileChanges">>; truncated: boolean }> {
    const summaries: Array<Pick<RunSummary, "runId" | "fileChanges">> = [];
    let beforeSeq: number | null = null;
    let remainingMessages = MAX_REVIEW_HISTORY_MESSAGES;
    let remainingSourceBytes = MAX_REVIEW_HISTORY_BYTES;
    let remainingSummaryBytes = MAX_REVIEW_SUMMARY_BYTES;
    let truncated = false;

    while (remainingMessages > 0 && remainingSourceBytes > 0) {
      signal?.throwIfAborted();
      const batch = this.repository.getReviewSummaryBatch(sessionId, {
        beforeSeq,
        maxMessages: Math.min(REVIEW_BATCH_MESSAGES, remainingMessages),
        maxSourceBytes: Math.min(REVIEW_BATCH_SOURCE_BYTES, remainingSourceBytes),
        maxSummaryCount: MAX_REVIEW_SUMMARIES - summaries.length,
        maxSummaryBytes: Math.min(REVIEW_BATCH_SUMMARY_BYTES, remainingSummaryBytes),
        latestOnly,
      });
      summaries.push(...batch.summaries);
      remainingMessages -= batch.scannedMessages;
      remainingSourceBytes -= batch.scannedBytes;
      remainingSummaryBytes -= batch.summaryBytes;
      if (batch.truncated) {
        truncated = true;
        break;
      }
      if ((latestOnly && summaries.length) || batch.exhausted) break;
      if (
        !batch.scannedMessages ||
        batch.nextBeforeSeq === null ||
        remainingMessages <= 0 ||
        remainingSourceBytes <= 0 ||
        remainingSummaryBytes <= 0 ||
        summaries.length >= MAX_REVIEW_SUMMARIES
      ) {
        truncated = true;
        break;
      }
      beforeSeq = batch.nextBeforeSeq;
      await yieldToEventLoop();
    }

    return { summaries: summaries.reverse(), truncated };
  }

  private async sessionSources(
    session: SessionView,
    scope: "session" | "previous",
    context: SnapshotContext,
  ): Promise<ReviewSource[]> {
    const result = await this.reviewSummaries(session.id, scope === "previous", context.signal);
    const summaries = result.summaries;
    if (result.truncated) {
      context.truncated = true;
      context.warnings.push(
        scope === "previous"
          ? "历史记录超过审阅预算或包含无法检查的消息，无法确定上一轮的完整变更。"
          : "历史记录超过审阅预算或包含无法检查的消息，仅显示已检查部分的变更。",
      );
    }
    const latestRun = this.repository.latestSessionRun(session.id);
    let changes: FileChange[];
    if (scope === "previous") {
      changes = summaries.at(-1)?.fileChanges ?? [];
      context.runId =
        summaries.at(-1)?.runId ?? (result.truncated ? null : (latestRun?.runId ?? null));
      if (!summaries.length && !result.truncated)
        context.warnings.push("当前会话还没有已完成的上一轮变更。");
    } else {
      changes = summaries.flatMap((summary) => summary.fileChanges);
      context.runId = latestRun?.runId ?? summaries.at(-1)?.runId ?? null;
      if (latestRun?.status === "running") {
        changes.push(
          ...activityFileChanges(this.repository.listTrajectory(session.id, latestRun.runId)),
        );
      }
      if (!summaries.length && !result.truncated && latestRun?.status !== "running") {
        context.warnings.push("当前会话还没有可审阅的文件变更。");
      }
    }

    const merged = mergeFileChanges(changes);
    context.sourceRevision = hashJson(merged);
    const sources: ReviewSource[] = [];
    for (const change of merged) {
      const path = this.normalizeSessionChangePath(
        context.workspacePath,
        change.path,
        context.warnings,
      );
      if (!path) continue;
      const detailPending = Boolean(context.detailPaths && !context.detailPaths.has(path));
      const normalized = detailPending
        ? { diff: null, truncated: false }
        : { diff: change.diff ?? null, truncated: Boolean(change.diff?.truncated) };
      if (normalized.truncated) context.warnings.push(`${path} 的 diff 已截断。`);
      sources.push({
        status: { changeType: change.changeType, path },
        diff: normalized.diff,
        additions: Math.max(0, change.additions),
        deletions: Math.max(0, change.deletions),
        workingHash: null,
        detailPending,
      });
    }
    sources.sort((left, right) => left.status.path.localeCompare(right.status.path));
    const page = this.pageSources(
      sources,
      (source) => source.status.path,
      (source) => source.status.changeType,
      context,
    );
    return mapWithConcurrency(page, 3, async (source) => {
      context.signal?.throwIfAborted();
      if (source.detailPending) return source;
      const working = await this.readWorkingFile(context.root, source.status.path, context.signal);
      if (working.warning) {
        context.warnings.push(working.warning);
        return { ...source, diff: null, workingHash: null };
      }
      return { ...source, workingHash: working.hash };
    });
  }

  private pageSources<T>(
    sorted: T[],
    path: (value: T) => string,
    changeType: (value: T) => LocalReviewFile["changeType"],
    context: SnapshotContext,
  ): T[] {
    context.fileTotal = sorted.length;
    context.indexRevision = hashJson(sorted.map((source) => [path(source), changeType(source)]));
    for (const source of sorted) context.fileCounts[changeType(source)]++;
    if (context.legacyFiles && !context.targetsOnly && sorted.length > MAX_REVIEW_FILES) {
      context.truncated = true;
      context.warnings.push(
        `变更文件超过 ${MAX_REVIEW_FILES} 个，请升级客户端以逐页查看全部文件。`,
      );
    }
    return context.targetsOnly
      ? sorted.filter((source) => context.detailPaths?.has(path(source)))
      : sorted.slice(context.fileOffset, context.fileOffset + MAX_REVIEW_FILES);
  }

  private sessionWorkspace(session: SessionView): string {
    if (!session.workspacePath) throw new Error("当前会话没有工作目录。");
    const path =
      session.executionMode === "worktree" ? this.worktreePath(session.id) : session.workspacePath;
    if (!path) throw new Error("当前会话的 worktree 不可用，无法审阅。");
    if (!isAbsolute(path)) throw new Error("当前会话的工作目录不是绝对路径。");
    return resolve(path);
  }

  async get(
    input: LocalReviewRequest,
    signal?: AbortSignal,
    targetsOnly = false,
  ): Promise<LocalReviewSnapshot> {
    this.validateRequest(input);
    signal?.throwIfAborted();
    const session = this.repository.getSession(input.sessionId);
    if (!session) throw new Error("会话不存在。");
    if (session.agentMode === "chat") throw new Error("ChatAgent 不开放本地 diff 审阅。");
    const workspacePath = this.sessionWorkspace(session);
    await inspectGuardedPaths(workspacePath, [], signal ? { signal } : {});
    const gitRoot = await this.repositoryRoot(workspacePath, signal);
    const root = workspacePath;
    const gitPrefix = gitRoot ? normalizeGitPath(relative(gitRoot, workspacePath)) : "";
    const isRepository = Boolean(gitRoot);
    // Starting an async child process can still block briefly on Windows. Avoid
    // stacking several launches in one event-loop turn before the first await.
    const branchOutput = isRepository
      ? await this.gitOptional(root, ["symbolic-ref", "--quiet", "--short", "HEAD"], signal)
      : null;
    const branches = isRepository ? await this.branches(root, signal) : [];
    const headCommit = isRepository ? await this.resolveCommit(root, "HEAD", signal) : null;
    const currentBranch = branchOutput && isSafeRefName(branchOutput) ? branchOutput : null;
    let baseRef = input.baseRef?.trim() || null;
    if (input.scope === "branch") {
      if (!baseRef) baseRef = this.chooseBaseRef(currentBranch, branches);
      if (baseRef && !branches.includes(baseRef)) throw new Error("所选基准分支不存在。");
    } else {
      baseRef = null;
    }
    const baseCommit =
      isRepository && baseRef ? await this.resolveCommit(root, baseRef, signal) : null;
    if (input.scope === "branch" && baseRef && !baseCommit) {
      throw new Error("所选基准分支没有有效提交。");
    }

    const context: SnapshotContext = {
      workspacePath,
      root,
      gitPrefix,
      isRepository,
      currentBranch,
      baseRef,
      branches,
      headCommit,
      baseCommit,
      warnings: [],
      truncated: false,
      runId: null,
      scopeIsBranch: input.scope === "branch",
      detailPaths: input.detailPaths ? new Set(input.detailPaths.map(normalizeGitPath)) : null,
      targetsOnly,
      legacyFiles: input.fileOffset === undefined,
      fileOffset: input.fileOffset ?? 0,
      fileTotal: 0,
      fileCounts: { created: 0, modified: 0, deleted: 0 },
      indexRevision: null,
      sourceRevision: null,
      ...(signal ? { signal } : {}),
    };
    const sources =
      input.scope === "session" || input.scope === "previous"
        ? await this.sessionSources(session, input.scope, context)
        : await this.buildGitSources(context, input.scope);
    const identity = [
      input.scope,
      context.root,
      context.baseRef ?? "",
      context.headCommit ?? "",
      context.runId ?? "",
    ].join(":");
    const files = await mapWithConcurrency(sources, 4, async (source) => {
      signal?.throwIfAborted();
      const page = diffPage(source.diff, input.diffOffset);
      return {
        path: source.status.path,
        absolutePath: resolve(context.root, source.status.path),
        changeType: source.status.changeType,
        additions: source.additions,
        deletions: source.deletions,
        countsAvailable: source.countsAvailable !== false,
        diff: page.diff,
        ...(page.diffPage ? { diffPage: page.diffPage } : {}),
        ...(source.detailPending ? { detailPending: true } : {}),
        version: source.detailPending ? "" : await this.versionFor(context, source, identity),
      };
    });

    const current = this.repository.getSession(input.sessionId);
    if (
      !current ||
      current.executionMode !== session.executionMode ||
      current.workspacePath !== session.workspacePath ||
      this.sessionWorkspace(current) !== workspacePath
    ) {
      throw new Error("会话工作目录已变化，请重新加载审阅。");
    }

    return {
      sessionId: session.id,
      scope: input.scope,
      workspacePath,
      root,
      isRepository,
      currentBranch: context.currentBranch,
      baseRef: context.baseRef,
      branches: context.branches,
      generatedAt: new Date().toISOString(),
      comparisonRevision: hashJson([
        identity,
        context.baseCommit,
        context.indexRevision,
        context.sourceRevision,
      ]),
      files,
      filePage: {
        offset: context.fileOffset,
        size: MAX_REVIEW_FILES,
        total: context.fileTotal,
        nextOffset:
          context.fileOffset + MAX_REVIEW_FILES < context.fileTotal
            ? context.fileOffset + MAX_REVIEW_FILES
            : null,
        counts: context.fileCounts,
      },
      warnings: [...new Set(context.warnings)].slice(0, 20),
      truncated: context.truncated,
      runId: context.runId,
    };
  }

  async submit(input: LocalReviewCommentsInput): Promise<LocalReviewCommentsResult> {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("无效的代码审查请求。");
    }
    this.validateRequest(input.request);
    if (
      !Array.isArray(input.comments) ||
      input.comments.length === 0 ||
      input.comments.length > MAX_COMMENTS
    ) {
      throw new Error(`每条消息最多包含 ${MAX_COMMENTS} 条代码审查意见。`);
    }
    if (
      input.comments.reduce(
        (total, comment) => total + (typeof comment?.text === "string" ? comment.text.length : 0),
        0,
      ) > MAX_TOTAL_COMMENT_CHARACTERS
    ) {
      throw new Error("代码审查意见总长度超过限制。");
    }
    // A comment may refer to any file page and any diff page. Fetch only its
    // authorized paths, then revalidate the exact page and file version.
    const snapshots = new Map<string, LocalReviewSnapshot>();
    for (const comment of input.comments) {
      const offset = comment?.diffOffset;
      const key = offset === undefined ? "legacy" : String(offset);
      if (offset === undefined) {
        if (snapshots.has(key)) continue;
        const detailPaths = [
          ...new Set(
            input.comments
              .filter((candidate) => candidate?.diffOffset === undefined)
              .map((candidate) => candidate?.path)
              .filter((path): path is string => typeof path === "string" && isSafeReviewPath(path)),
          ),
        ];
        if (!detailPaths.length) continue;
        const { diffOffset: _ignored, ...legacyRequest } = input.request;
        snapshots.set(key, await this.get({ ...legacyRequest, detailPaths }, undefined, true));
        continue;
      }
      if (!Number.isSafeInteger(offset) || offset < 0 || offset % DIFF_PAGE_LINES !== 0) continue;
      if (snapshots.has(key)) continue;
      const detailPaths = [
        ...new Set(
          input.comments
            .filter((candidate) => candidate?.diffOffset === offset)
            .map((candidate) => candidate?.path)
            .filter((path): path is string => typeof path === "string" && isSafeReviewPath(path)),
        ),
      ];
      if (!detailPaths.length) continue;
      snapshots.set(
        key,
        await this.get({ ...input.request, detailPaths, diffOffset: offset }, undefined, true),
      );
    }
    const stale = new Set<string>();
    const sections: string[] = [];

    for (const comment of input.comments) {
      const snapshot = snapshots.get(
        comment?.diffOffset === undefined ? "legacy" : String(comment.diffOffset),
      );
      if (!snapshot) {
        stale.add(typeof comment?.path === "string" ? comment.path : "未知文件");
        continue;
      }
      const invalidReason = this.validateComment(comment, snapshot);
      if (invalidReason) {
        stale.add(typeof comment?.path === "string" ? comment.path : "未知文件");
        continue;
      }
      const file = snapshot.files.find((candidate) => samePath(candidate.path, comment.path));
      const quote = file?.diff ? this.selectionQuote(file.diff, comment) : null;
      if (!file || !quote) {
        stale.add(comment.path);
        continue;
      }
      sections.push(
        [
          `## ${sections.length + 1}. ${file.path}`,
          "",
          `范围：${comment.side === "old" ? "旧" : "新"}行 ${comment.startLine}-${comment.endLine}`,
          `Diff 版本：${file.version}`,
          "",
          "选中内容：",
          "```text",
          quote,
          "```",
          "",
          "意见：",
          comment.text.trim(),
        ].join("\n"),
      );
    }

    if (stale.size) {
      return {
        ok: false,
        staleFiles: [...stale],
        formattedText: null,
      };
    }
    return {
      ok: true,
      staleFiles: [],
      formattedText: [
        "请处理以下代码审查意见。修改前先重新读取当前文件，以当前内容为准。",
        "",
        sections.join("\n\n"),
      ].join("\n"),
    };
  }

  private validateRequest(input: LocalReviewRequest): void {
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      typeof input.sessionId !== "string" ||
      !input.sessionId ||
      input.sessionId.length > 200 ||
      !["git", "branch", "session", "previous"].includes(input.scope) ||
      (input.detailPaths !== undefined &&
        (!Array.isArray(input.detailPaths) ||
          input.detailPaths.length > MAX_COMMENTS ||
          input.detailPaths.some((path) => typeof path !== "string" || !isSafeReviewPath(path)))) ||
      (input.fileOffset !== undefined &&
        (!Number.isSafeInteger(input.fileOffset) ||
          input.fileOffset < 0 ||
          input.fileOffset % MAX_REVIEW_FILES !== 0)) ||
      (input.diffOffset !== undefined &&
        (!Number.isSafeInteger(input.diffOffset) ||
          input.diffOffset < 0 ||
          input.diffOffset % DIFF_PAGE_LINES !== 0)) ||
      (input.requestId !== undefined &&
        (typeof input.requestId !== "string" || !/^[a-zA-Z0-9-]{1,100}$/.test(input.requestId))) ||
      (input.baseRef !== undefined &&
        input.baseRef !== null &&
        (typeof input.baseRef !== "string" || input.baseRef.length > 250))
    ) {
      throw new Error("无效的代码审查范围。");
    }
  }

  private validateComment(
    comment: LocalReviewCommentDraft,
    snapshot: LocalReviewSnapshot,
  ): string | null {
    if (
      !comment ||
      typeof comment !== "object" ||
      Array.isArray(comment) ||
      typeof comment.path !== "string" ||
      !isSafeReviewPath(comment.path) ||
      typeof comment.version !== "string" ||
      !/^[a-f0-9]{64}$/i.test(comment.version) ||
      (comment.side !== "old" && comment.side !== "new") ||
      !Number.isInteger(comment.startLine) ||
      !Number.isInteger(comment.endLine) ||
      comment.startLine < 1 ||
      comment.endLine < comment.startLine ||
      comment.endLine - comment.startLine > 499 ||
      typeof comment.text !== "string" ||
      !comment.text.trim() ||
      comment.text.length > MAX_COMMENT_CHARACTERS ||
      (comment.diffOffset !== undefined &&
        (!Number.isSafeInteger(comment.diffOffset) ||
          comment.diffOffset < 0 ||
          comment.diffOffset % DIFF_PAGE_LINES !== 0))
    ) {
      return "invalid";
    }
    const file = snapshot.files.find((candidate) => samePath(candidate.path, comment.path));
    if (!file || file.version !== comment.version) return "stale";
    return null;
  }

  private selectionQuote(diff: FileDiff, comment: LocalReviewCommentDraft): string | null {
    const selected = diff.lines.filter((line) => {
      const number = comment.side === "old" ? line.oldLine : line.newLine;
      return number !== null && number >= comment.startLine && number <= comment.endLine;
    });
    const numbers = selected
      .map((line) => (comment.side === "old" ? line.oldLine : line.newLine))
      .filter((line): line is number => line !== null);
    if (
      !numbers.length ||
      numbers.length !== comment.endLine - comment.startLine + 1 ||
      numbers[0] !== comment.startLine ||
      numbers.at(-1) !== comment.endLine
    ) {
      return null;
    }
    const text = selected
      .map((line) => line.text)
      .join("\n")
      .slice(0, MAX_QUOTE_CHARACTERS);
    return text || "（空行）";
  }
}
