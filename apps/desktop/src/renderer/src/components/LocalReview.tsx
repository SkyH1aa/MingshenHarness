import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  History,
  MessageSquarePlus,
  RefreshCw,
  Send,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { FileDiff, FileDiffLine } from "../../../shared/domain";
import type {
  LocalReviewCommentDraft,
  LocalReviewCommentsInput,
  LocalReviewFile,
  LocalReviewRequest,
  LocalReviewScope,
  LocalReviewSnapshot,
} from "../../../shared/local-review";
import { useLocale } from "../i18n";
import { formatCount } from "../lib/format";
import type { DiffPresentation } from "../lib/review-diff";
import { presentReviewDiff, ReviewPresentationCache } from "../lib/review-presentation";
import { CopyButton } from "./CopyButton";
import { GitBranchedMenu } from "./GitBranchedMenu";
import { ReviewDiffLines } from "./ReviewDiffLines";
import { ReviewFileTree } from "./ReviewFileTree";
import "../local-review.css";

interface LocalReviewProps {
  sessionId: string | null;
  root: string | null;
  active?: boolean;
  branchMenuRequest?: number;
  onOpenFile: (path: string) => void;
  onComment: (text: string) => Promise<void> | void;
}

interface LineSelection {
  version: string;
  anchor: number;
  focus: number;
  side: "old" | "new";
}

interface SelectionInfo {
  side: "old" | "new";
  startLine: number;
  endLine: number;
  indexes: number[];
  preview: string;
}

interface PendingComment {
  scopeKey: string;
  key: string;
  label: string;
  preview: string;
  draft: LocalReviewCommentDraft;
}

const MAX_PENDING_COMMENT_CHARACTERS = 20_000;

interface ReviewDetailStatus {
  error: string | null;
  failedPath: string | null;
  attempt: number;
}

type ReviewDetailAction =
  | { type: "failed"; path: string; error: string }
  | { type: "selected"; path: string }
  | { type: "retry" }
  | { type: "clear" };

export function reviewDetailStatusReducer(
  state: ReviewDetailStatus,
  action: ReviewDetailAction,
): ReviewDetailStatus {
  switch (action.type) {
    case "failed":
      return { ...state, error: action.error, failedPath: action.path };
    case "selected":
      return action.path === state.failedPath || !state.error
        ? state
        : { ...state, error: null, failedPath: null };
    case "retry":
      return state.error ? { error: null, failedPath: null, attempt: state.attempt + 1 } : state;
    case "clear":
      return state.error ? { ...state, error: null, failedPath: null } : state;
  }
}

export function ReviewDetailError({
  message,
  en,
  onRetry,
}: {
  message: string;
  en: boolean;
  onRetry: () => void;
}) {
  return (
    <div className="local-review__error" role="alert">
      <AlertTriangle aria-hidden="true" size={14} />
      <span>{message}</span>
      <button className="btn btn--secondary" type="button" onClick={onRetry}>
        <RefreshCw aria-hidden="true" size={14} />
        {en ? "Retry" : "重试"}
      </button>
    </div>
  );
}

export function ReviewPageNav({
  en,
  kind,
  offset,
  size,
  total,
  nextOffset,
  onChange,
}: {
  en: boolean;
  kind: "files" | "diff";
  offset: number;
  size: number;
  total: number;
  nextOffset: number | null;
  onChange: (offset: number) => void;
}) {
  if (total <= size && offset === 0) return null;
  const label = kind === "files" ? (en ? "Files" : "文件") : en ? "Diff lines" : "差异行";
  const previous = en ? `Previous ${label} page` : `${label}上一页`;
  const next = en ? `Next ${label} page` : `${label}下一页`;
  return (
    <nav className="local-review__pagination" aria-label={label} data-review-pagination={kind}>
      <button
        className="local-review__icon-button"
        type="button"
        aria-label={previous}
        title={previous}
        disabled={offset === 0}
        onClick={() => onChange(Math.max(0, offset - size))}
      >
        <ChevronLeft aria-hidden="true" size={14} />
      </button>
      <span>
        {label} {Math.min(offset + 1, total)}–{Math.min(offset + size, total)} / {total}
      </span>
      <button
        className="local-review__icon-button"
        type="button"
        aria-label={next}
        title={next}
        disabled={nextOffset === null}
        onClick={() => {
          if (nextOffset !== null) onChange(nextOffset);
        }}
      >
        <ChevronRight aria-hidden="true" size={14} />
      </button>
    </nav>
  );
}

export function retainSelectedReviewDetail(
  files: LocalReviewFile[],
  selectedPath: string | null,
): LocalReviewFile[] {
  return files.map((file) =>
    file.path === selectedPath || !file.diff ? file : { ...file, diff: null, detailPending: true },
  );
}

export function reviewCountsUnavailable(
  file: Pick<LocalReviewFile, "diff" | "additions" | "deletions" | "countsAvailable">,
  warnings: readonly string[],
): boolean {
  return (
    file.countsAvailable === false ||
    (file.countsAvailable === undefined &&
      !file.diff &&
      file.additions === 0 &&
      file.deletions === 0 &&
      warnings.length > 0)
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function lineNumber(line: FileDiffLine, side: "old" | "new"): number | null {
  return side === "old" ? line.oldLine : line.newLine;
}

function resolveSelection(diff: FileDiff, selection: LineSelection): SelectionInfo | null {
  const anchor = Math.min(selection.anchor, selection.focus);
  const focus = Math.max(selection.anchor, selection.focus);
  const indexes: number[] = [];
  const numbers: number[] = [];
  const quote: string[] = [];
  for (let index = anchor; index <= focus; index += 1) {
    const line = diff.lines[index];
    const number = line ? lineNumber(line, selection.side) : null;
    if (line === undefined || number === null) continue;
    indexes.push(index);
    if (indexes.length > 500) return null;
    numbers.push(number);
    quote.push(line.text);
  }
  if (!numbers.length) return null;
  const startLine = numbers[0] as number;
  const endLine = numbers.at(-1) as number;
  if (
    numbers.length !== endLine - startLine + 1 ||
    numbers.some((number, index) => number !== startLine + index)
  ) {
    return null;
  }
  return {
    side: selection.side,
    startLine,
    endLine,
    indexes,
    preview: quote.join("\n").slice(0, 600),
  };
}

function scopeOptions(en: boolean): Array<{
  id: LocalReviewScope;
  label: string;
  icon: typeof GitBranch;
}> {
  return [
    { id: "git", label: en ? "Git" : "Git", icon: GitBranch },
    { id: "branch", label: en ? "Branch" : "分支", icon: GitCommitHorizontal },
    { id: "session", label: en ? "Session" : "会话", icon: History },
    { id: "previous", label: en ? "Previous" : "上一轮", icon: History },
  ];
}

export function LocalReview({
  sessionId,
  root,
  active = true,
  branchMenuRequest = 0,
  onOpenFile,
  onComment,
}: LocalReviewProps) {
  const en = useLocale() === "en";
  const scopes = useMemo(() => scopeOptions(en), [en]);
  const [scope, setScope] = useState<LocalReviewScope>("git");
  const [baseRef, setBaseRef] = useState<string | null>(null);
  const scopeKey = JSON.stringify([sessionId, root, scope, scope === "branch" ? baseRef : null]);
  const [snapshotState, setSnapshot] = useState<LocalReviewSnapshot | null>(null);
  const snapshotScope = useRef(scopeKey);
  const snapshot = snapshotScope.current === scopeKey ? snapshotState : null;
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [filePageState, setFilePageState] = useState({ scopeKey, offset: 0 });
  const fileOffset = filePageState.scopeKey === scopeKey ? filePageState.offset : 0;
  const [diffOffset, setDiffOffset] = useState(0);
  const [selection, setSelection] = useState<LineSelection | null>(null);
  const [commentText, setCommentText] = useState("");
  const [pendingBranchMenuRequest, setPendingBranchMenuRequest] = useState(0);
  const handledBranchMenuRequest = useRef(0);
  useEffect(() => {
    if (!branchMenuRequest || branchMenuRequest === handledBranchMenuRequest.current) return;
    handledBranchMenuRequest.current = branchMenuRequest;
    setPendingBranchMenuRequest(branchMenuRequest);
    setScope("branch");
    setSelection(null);
    setCommentText("");
  }, [branchMenuRequest]);
  const [allPending, setPending] = useState<PendingComment[]>([]);
  const pending = useMemo(
    () => allPending.filter((item) => item.scopeKey === scopeKey),
    [allPending, scopeKey],
  );
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const currentScope = useRef(scopeKey);
  const scopeEpoch = useRef(0);
  if (currentScope.current !== scopeKey) {
    currentScope.current = scopeKey;
    scopeEpoch.current += 1;
  }
  const selectedPathRef = useRef(selectedPath);
  selectedPathRef.current = selectedPath;
  const [staleFiles, setStaleFiles] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [indexChanged, setIndexChanged] = useState(false);
  const comparison = useRef<{ scopeKey: string; revision: string | undefined } | null>(null);
  const [detailStatus, dispatchDetailStatus] = useReducer(reviewDetailStatusReducer, {
    error: null,
    failedPath: null,
    attempt: 0,
  });
  const detailError = detailStatus.error;
  const [presentation, setPresentation] = useState<{
    version: string;
    value: DiffPresentation;
  } | null>(null);
  const viewCache = useRef(new ReviewPresentationCache());
  const loadVersion = useRef(0);
  const loadRequest = useRef<string | null>(null);
  const mounted = useRef(false);
  const submitInFlight = useRef<object | null>(null);
  const isActive = useRef(active);
  isActive.current = active;
  const currentSession = useRef({ sessionId, root });
  currentSession.current = { sessionId, root };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      loadVersion.current += 1;
      if (loadRequest.current)
        void window.mingshen.cancelLocalReview(loadRequest.current).catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    submitInFlight.current = null;
    setSubmitting(false);
    setFilePageState({ scopeKey, offset: 0 });
    setDiffOffset(0);
    setSelectedPath(null);
    setSelection(null);
    setCommentText("");
    setIndexChanged(false);
  }, [scopeKey]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: A different session or root owns separate review state.
  useEffect(() => {
    submitInFlight.current = null;
    setSubmitting(false);
    setPending([]);
    setStaleFiles([]);
    setSelection(null);
    setDiffOffset(0);
    setCommentText("");
    setSnapshot(null);
    viewCache.current = new ReviewPresentationCache();
  }, [sessionId, root]);

  const load = useCallback(async () => {
    if (loadRequest.current)
      void window.mingshen.cancelLocalReview(loadRequest.current).catch(() => undefined);
    loadRequest.current = null;
    const requestVersion = ++loadVersion.current;
    const isCurrentLoad = () =>
      mounted.current &&
      isActive.current &&
      currentScope.current === scopeKey &&
      requestVersion === loadVersion.current &&
      currentSession.current.sessionId === sessionId &&
      currentSession.current.root === root;
    if (!sessionId || !root) {
      setSnapshot(null);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    dispatchDetailStatus({ type: "clear" });
    setSnapshot(null);
    setSelection(null);
    setDiffOffset(0);
    const requestId = crypto.randomUUID();
    loadRequest.current = requestId;
    try {
      const request: LocalReviewRequest = {
        sessionId,
        scope,
        baseRef: scope === "branch" ? baseRef : null,
        detailPaths: [...new Set(pendingRef.current.map((item) => item.draft.path))],
        fileOffset,
        diffOffset: 0,
        requestId,
      };
      const next = await window.mingshen.getLocalReview(request);
      if (isCurrentLoad()) {
        const previousComparison = comparison.current;
        comparison.current = { scopeKey, revision: next.comparisonRevision };
        if (
          fileOffset > 0 &&
          previousComparison?.scopeKey === scopeKey &&
          previousComparison.revision !== next.comparisonRevision
        ) {
          setIndexChanged(true);
          setSelectedPath(null);
          setFilePageState({ scopeKey, offset: 0 });
          return;
        }
        if (next.filePage && fileOffset >= next.filePage.total && fileOffset > 0) {
          setFilePageState({
            scopeKey,
            offset:
              Math.max(0, Math.ceil(next.filePage.total / next.filePage.size) - 1) *
              next.filePage.size,
          });
          return;
        }
        const keep = next.files.some((file) => file.path === selectedPathRef.current)
          ? selectedPathRef.current
          : (next.files[0]?.path ?? null);
        snapshotScope.current = scopeKey;
        setSnapshot({ ...next, files: retainSelectedReviewDetail(next.files, keep) });
      }
    } catch (cause) {
      if (isCurrentLoad()) {
        setError(errorText(cause));
        setSnapshot(null);
      }
    } finally {
      if (loadRequest.current === requestId) loadRequest.current = null;
      if (isCurrentLoad()) setLoading(false);
    }
  }, [baseRef, fileOffset, root, scope, scopeKey, sessionId]);

  useEffect(() => {
    if (active) {
      void load();
    } else {
      loadVersion.current += 1;
      if (loadRequest.current)
        void window.mingshen.cancelLocalReview(loadRequest.current).catch(() => undefined);
      loadRequest.current = null;
      setLoading(false);
    }
  }, [active, load]);

  useEffect(() => {
    if (!snapshot) return;
    const current = snapshot.files.find((file) => file.path === selectedPath);
    if (!current) {
      setSelectedPath(snapshot.files[0]?.path ?? null);
      setDiffOffset(0);
      setSelection(null);
      setCommentText("");
    }
  }, [selectedPath, snapshot]);

  useEffect(() => {
    if (!snapshot) return;
    const versions = new Map(
      snapshot.files.filter((file) => !file.detailPending).map((file) => [file.path, file.version]),
    );
    setStaleFiles((previous) => [
      ...new Set([
        ...previous.filter(
          (path) => !versions.has(path) && pending.some((item) => item.draft.path === path),
        ),
        ...pending
          .filter(
            (item) =>
              versions.has(item.draft.path) && versions.get(item.draft.path) !== item.draft.version,
          )
          .map((item) => item.draft.path),
      ]),
    ]);
  }, [pending, snapshot]);

  const selectedFile =
    snapshot?.files.find((file) => file.path === selectedPath) ?? snapshot?.files[0] ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: An explicit retry restarts the same file request.
  useEffect(() => {
    if (
      !active ||
      loading ||
      !sessionId ||
      !snapshot ||
      !selectedFile ||
      (!selectedFile.detailPending && (selectedFile.diffPage?.offset ?? 0) === diffOffset)
    )
      return;
    let current = true;
    const revision = loadVersion.current;
    const path = selectedFile.path;
    const requestId = crypto.randomUUID();
    const valid = () =>
      current &&
      isActive.current &&
      currentScope.current === scopeKey &&
      loadVersion.current === revision;
    dispatchDetailStatus({ type: "clear" });
    void window.mingshen
      .getLocalReview({
        sessionId,
        scope,
        baseRef,
        detailPaths: [path],
        fileOffset,
        diffOffset,
        requestId,
      })
      .then((next) => {
        if (!valid()) return;
        if (
          next.comparisonRevision !== snapshot.comparisonRevision ||
          next.files.length !== snapshot.files.length ||
          next.files.some(
            (file, i) =>
              file.path !== snapshot.files[i]?.path ||
              file.changeType !== snapshot.files[i]?.changeType,
          )
        ) {
          setSnapshot({ ...next, files: retainSelectedReviewDetail(next.files, path) });
          return;
        }
        const file = next.files.find((item) => item.path === path);
        if (!file || file.detailPending)
          throw new Error(en ? "File detail is unavailable." : "文件详情不可用。");
        if (diffOffset > 0 && (!file.diffPage || diffOffset >= file.diffPage.totalLines)) {
          setDiffOffset(
            file.diffPage
              ? Math.max(0, Math.ceil(file.diffPage.totalLines / 1_000) - 1) * 1_000
              : 0,
          );
          setSelection(null);
          setCommentText("");
          return;
        }
        setSnapshot((previous) =>
          previous !== snapshot
            ? previous
            : {
                ...previous,
                files: retainSelectedReviewDetail(
                  previous.files.map((item) => (item.path === path ? file : item)),
                  path,
                ),
                warnings: [...new Set([...previous.warnings, ...next.warnings])],
              },
        );
      })
      .catch((cause) => {
        if (valid()) dispatchDetailStatus({ type: "failed", path, error: errorText(cause) });
      });
    return () => {
      current = false;
      void window.mingshen.cancelLocalReview(requestId).catch(() => undefined);
    };
  }, [
    active,
    baseRef,
    detailStatus.attempt,
    diffOffset,
    en,
    fileOffset,
    loading,
    scope,
    scopeKey,
    selectedFile,
    sessionId,
    snapshot,
  ]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: A retry also restarts failed diff preparation.
  useEffect(() => {
    setPresentation(null);
    if (!active || !selectedFile?.diff || (selectedFile.diffPage?.offset ?? 0) !== diffOffset)
      return;
    const { diff } = selectedFile;
    const version = `${selectedFile.version}:${diffOffset}`;
    const cache = viewCache.current;
    const cached = cache.get(version);
    if (cached) {
      setPresentation({ version, value: cached });
      return;
    }
    const controller = new AbortController();
    void presentReviewDiff(diff, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        cache.add(version, value);
        setPresentation({ version, value });
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          dispatchDetailStatus({
            type: "failed",
            path: selectedFile.path,
            error: errorText(cause),
          });
      });
    return () => controller.abort();
  }, [active, detailStatus.attempt, diffOffset, selectedFile]);
  const prepared =
    presentation?.version === `${selectedFile?.version}:${diffOffset}`
      ? presentation?.value
      : undefined;
  const counts = useMemo(() => {
    const files = snapshot?.files ?? [];
    return {
      added:
        snapshot?.filePage?.counts.created ??
        files.filter((f) => f.changeType === "created").length,
      modified:
        snapshot?.filePage?.counts.modified ??
        files.filter((f) => f.changeType === "modified").length,
      deleted:
        snapshot?.filePage?.counts.deleted ??
        files.filter((f) => f.changeType === "deleted").length,
    };
  }, [snapshot]);
  const { fileWarnings, generalWarnings } = useMemo(() => {
    const byPath = new Map<string, string[]>();
    const general: string[] = [];
    const paths = (snapshot?.files ?? [])
      .map((file) => file.path)
      .sort((a, b) => b.length - a.length);
    for (const warning of snapshot?.warnings ?? []) {
      const path = paths.find((candidate) => warning.startsWith(`${candidate} `));
      if (path) byPath.set(path, [...(byPath.get(path) ?? []), warning]);
      else general.push(warning);
    }
    return { fileWarnings: byPath, generalWarnings: general };
  }, [snapshot]);
  const selectedWarnings = selectedFile ? (fileWarnings.get(selectedFile.path) ?? []) : [];
  const selectionInfo = useMemo(
    () =>
      selectedFile?.diff &&
      (selectedFile.diffPage?.offset ?? 0) === diffOffset &&
      selection?.version === `${selectedFile.version}:${diffOffset}`
        ? resolveSelection(selectedFile.diff, selection)
        : null,
    [diffOffset, selectedFile, selection],
  );
  const selectedIndexes = useMemo(
    () => new Set(selectionInfo?.indexes ?? []),
    [selectionInfo?.indexes],
  );
  const selectedFileIsStale = Boolean(
    selectedFile && staleFiles.some((path) => path === selectedFile.path),
  );
  const canAdd =
    Boolean(selectedFile && selectionInfo && commentText.trim()) &&
    !selectedFileIsStale &&
    pending.length < 20 &&
    pending.reduce((total, item) => total + item.draft.text.length, 0) + commentText.length <=
      MAX_PENDING_COMMENT_CHARACTERS;
  const canSend =
    pending.length > 0 &&
    !staleFiles.length &&
    !loading &&
    !submitting &&
    snapshot?.sessionId === sessionId &&
    snapshot.scope === scope &&
    pending.every((item) => item.draft.text.trim());

  const chooseLine = (
    event: React.MouseEvent<HTMLButtonElement>,
    index: number,
    line: FileDiffLine,
  ) => {
    if (!selectedFile) return;
    const lineSide = line.type === "removed" ? "old" : "new";
    const version = `${selectedFile.version}:${diffOffset}`;
    if (!event.shiftKey || selection?.version !== version) {
      setSelection({ version, anchor: index, focus: index, side: lineSide });
      return;
    }
    setSelection({ ...selection, focus: index });
  };

  const addComment = () => {
    if (!canAdd || !selectedFile || !selectionInfo || !commentText.trim()) return;
    const label = `${
      selectionInfo.side === "old" ? (en ? "Old" : "旧") : en ? "New" : "新"
    } ${selectionInfo.startLine}-${selectionInfo.endLine}`;
    setPending((current) => [
      ...current,
      {
        key: crypto.randomUUID(),
        scopeKey,
        label,
        preview: selectionInfo.preview,
        draft: {
          path: selectedFile.path,
          version: selectedFile.version,
          side: selectionInfo.side,
          startLine: selectionInfo.startLine,
          endLine: selectionInfo.endLine,
          text: commentText.trim(),
          diffOffset,
        },
      },
    ]);
    setCommentText("");
    setSelection(null);
    setError(null);
  };

  const sendComments = async () => {
    if (!sessionId || !root || !snapshot || !canSend || submitInFlight.current) return;
    const attempt = {};
    const attemptEpoch = scopeEpoch.current;
    const isCurrentSession = () =>
      mounted.current &&
      submitInFlight.current === attempt &&
      scopeEpoch.current === attemptEpoch &&
      currentScope.current === scopeKey &&
      currentSession.current.sessionId === sessionId &&
      currentSession.current.root === root;
    const sentKeys = new Set(pending.map((item) => item.key));
    const stale = pending
      .filter((item) =>
        (() => {
          const file = snapshot.files.find((candidate) => candidate.path === item.draft.path);
          return Boolean(file && !file.detailPending && file.version !== item.draft.version);
        })(),
      )
      .map((item) => item.draft.path);
    if (stale.length) {
      setStaleFiles([...new Set(stale)]);
      setError(
        en
          ? "Some commented files changed. Refresh and create the comments again."
          : "部分评论对应的文件或 diff 已变化，请刷新后重新添加意见。",
      );
      return;
    }

    const input: LocalReviewCommentsInput = {
      request: {
        sessionId,
        scope,
        baseRef: scope === "branch" ? baseRef : null,
      },
      comments: pending.map((item) => item.draft),
    };
    submitInFlight.current = attempt;
    setSubmitting(true);
    setError(null);
    try {
      const result = await window.mingshen.submitLocalReviewComments(input);
      if (!isCurrentSession()) return;
      if (!result.ok || !result.formattedText) {
        setStaleFiles(result.staleFiles);
        setError(
          en
            ? "The file or diff changed after selection. Refresh before sending."
            : "选中后文件或 diff 已变化，请刷新后重新添加意见。",
        );
        return;
      }
      await onComment(result.formattedText);
      if (!isCurrentSession()) return;
      setPending((current) => current.filter((item) => !sentKeys.has(item.key)));
    } catch (cause) {
      if (isCurrentSession()) setError(errorText(cause));
    } finally {
      if (submitInFlight.current === attempt) {
        submitInFlight.current = null;
        if (mounted.current) setSubmitting(false);
      }
    }
  };

  if (!sessionId || !root) {
    return (
      <div className="local-review__empty">
        <GitBranch aria-hidden="true" size={20} />
        <p>{en ? "Open a workspace to review changes." : "打开工作目录后可审阅代码变更。"}</p>
      </div>
    );
  }

  return (
    <section
      className="local-review"
      aria-label={en ? "Local review" : "本地代码审阅"}
      data-testid="local-review"
      data-review-scope={scope}
    >
      <div className="local-review__toolbar">
        <div className="local-review__scopes" role="tablist">
          {scopes.map((option) => {
            const Icon = option.icon;
            return (
              <button
                key={option.id}
                type="button"
                role="tab"
                aria-selected={scope === option.id}
                data-review-scope={option.id}
                className={scope === option.id ? "is-active" : undefined}
                onClick={() => {
                  setScope(option.id);
                  setBaseRef(null);
                  setSelection(null);
                  setCommentText("");
                }}
              >
                <Icon aria-hidden="true" size={13} />
                {option.label}
              </button>
            );
          })}
        </div>
        <button
          className="local-review__icon-button"
          type="button"
          aria-label={en ? "Refresh review" : "刷新审阅"}
          title={en ? "Refresh review" : "刷新审阅"}
          onClick={() => {
            setIndexChanged(false);
            void load();
          }}
          disabled={loading}
        >
          <RefreshCw className={loading ? "spin" : undefined} aria-hidden="true" size={14} />
        </button>
      </div>

      {scope === "branch" ? (
        <div className="local-review__base">
          <span>{en ? "Compare with" : "比较基准"}</span>
          <GitBranchedMenu
            focusContextKey={JSON.stringify([sessionId, root, active])}
            value={baseRef ?? snapshot?.baseRef ?? ""}
            branches={snapshot?.branches ?? []}
            en={en}
            openRequest={pendingBranchMenuRequest}
            onOpenRequestHandled={() => setPendingBranchMenuRequest(0)}
            onChange={setBaseRef}
            disabled={!active || loading || !snapshot?.branches.length}
          />
        </div>
      ) : null}

      {error ? (
        <div className="local-review__error" role="alert">
          <AlertTriangle aria-hidden="true" size={14} />
          <span>{error}</span>
        </div>
      ) : null}
      {indexChanged ? (
        <p className="local-review__warnings" role="status">
          {en
            ? "The comparison changed while paging. The file list restarted; pending comments are preserved and will be rechecked before sending."
            : "翻页期间比较内容已变化，已返回文件首页；待发送意见仍保留，发送前会重新校验。"}
        </p>
      ) : null}
      {detailError ? (
        <ReviewDetailError
          message={detailError}
          en={en}
          onRetry={() => dispatchDetailStatus({ type: "retry" })}
        />
      ) : null}
      {generalWarnings.length ? (
        <div className="local-review__warnings">
          {generalWarnings.slice(0, 2).map((warning) => (
            <p key={warning}>
              <AlertTriangle aria-hidden="true" size={12} />
              {warning}
            </p>
          ))}
          {generalWarnings.length > 2 ? (
            <details>
              <summary>
                {en
                  ? `More warnings (${generalWarnings.length - 2})`
                  : `更多警告（${generalWarnings.length - 2}）`}
              </summary>
              {generalWarnings.slice(2).map((warning) => (
                <p key={warning}>{warning}</p>
              ))}
            </details>
          ) : null}
        </div>
      ) : null}

      {snapshot ? (
        <div className="local-review__meta">
          <span>
            {snapshot?.currentBranch
              ? `${en ? "Branch" : "分支"} ${snapshot.currentBranch}`
              : snapshot?.isRepository
                ? en
                  ? "Detached HEAD"
                  : "游离 HEAD"
                : en
                  ? "No Git repository"
                  : "非 Git 仓库"}
          </span>
          <span>
            {snapshot.filePage?.total ?? snapshot.files.length}{" "}
            {en
              ? (snapshot.filePage?.total ?? snapshot.files.length) === 1
                ? "file"
                : "files"
              : "个文件"}
          </span>
          {snapshot?.runId ? <code>{snapshot.runId.slice(0, 8)}</code> : null}
        </div>
      ) : null}

      {loading && !snapshot ? (
        <div className="local-review__empty">
          <RefreshCw className="spin" aria-hidden="true" size={18} />
          <p>{en ? "Loading changes..." : "正在加载变更…"}</p>
        </div>
      ) : snapshot && snapshot.files.length === 0 ? (
        <div className="local-review__empty">
          <GitCommitHorizontal aria-hidden="true" size={20} />
          <p>{en ? "No changes in this scope." : "此范围没有可审阅的变更。"}</p>
        </div>
      ) : snapshot ? (
        <div className="local-review__workspace">
          <section
            className="local-review__counts"
            aria-label={en ? "File changes" : "文件变更统计"}
          >
            <span className="is-added">
              {en ? "Added" : "新增"} <b>{counts.added}</b>
            </span>
            <span>
              {en ? "Modified" : "修改"} <b>{counts.modified}</b>
            </span>
            <span className="is-deleted">
              {en ? "Deleted" : "删除"} <b>{counts.deleted}</b>
            </span>
          </section>
          <fieldset className="local-review__files" aria-label={en ? "Changed files" : "变更文件"}>
            <ReviewFileTree
              key={scopeKey}
              files={snapshot.files}
              renderFile={(file) => {
                const stale = staleFiles.includes(file.path);
                const warnings = fileWarnings.get(file.path) ?? [];
                const countUnavailable = reviewCountsUnavailable(file, warnings);
                return (
                  <div
                    key={file.path}
                    className={[
                      "local-review__file",
                      file.path === selectedFile?.path ? "is-selected" : "",
                      stale ? "is-stale" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    data-review-file={file.path}
                    data-review-stale={stale ? "true" : "false"}
                  >
                    <button
                      className="local-review__file-main"
                      type="button"
                      title={file.path}
                      onClick={() => {
                        setSelectedPath(file.path);
                        setDiffOffset(0);
                        dispatchDetailStatus({ type: "selected", path: file.path });
                        setSelection(null);
                        setCommentText("");
                      }}
                    >
                      <span
                        className={`local-review__status local-review__status--${file.changeType}`}
                      >
                        {file.changeType === "created"
                          ? "A"
                          : file.changeType === "deleted"
                            ? "D"
                            : "M"}
                      </span>
                      <span>{file.path.split("/").at(-1)}</span>
                      <small
                        title={
                          warnings.join("\n") ||
                          (countUnavailable
                            ? en
                              ? "Line counts unavailable"
                              : "行数统计不可用"
                            : undefined)
                        }
                      >
                        {warnings.length || (countUnavailable && !file.detailPending) ? (
                          <AlertTriangle
                            aria-label={en ? "File has review warnings" : "文件有审阅警告"}
                            size={12}
                          />
                        ) : null}
                        {file.detailPending && countUnavailable
                          ? ""
                          : countUnavailable
                            ? "—"
                            : `+${formatCount(file.additions)} -${formatCount(file.deletions)}`}
                      </small>
                    </button>
                    {file.changeType !== "deleted" ? (
                      <button
                        className="local-review__open-file"
                        type="button"
                        title={en ? "Open file" : "打开文件"}
                        aria-label={en ? `Open ${file.path}` : `打开 ${file.path}`}
                        onClick={() => onOpenFile(file.absolutePath)}
                      >
                        <ExternalLink aria-hidden="true" size={13} />
                      </button>
                    ) : null}
                  </div>
                );
              }}
            />
          </fieldset>
          {snapshot.filePage ? (
            <ReviewPageNav
              en={en}
              kind="files"
              {...snapshot.filePage}
              onChange={(offset) => {
                setSnapshot(null);
                setLoading(true);
                setSelectedPath(null);
                setSelection(null);
                setCommentText("");
                setDiffOffset(0);
                setFilePageState({ scopeKey, offset });
              }}
            />
          ) : null}

          {selectedFile ? (
            <section className="local-review__diff">
              <header>
                <div>
                  <code title={selectedFile.path}>{selectedFile.path}</code>
                  <span>
                    {selectedFile.detailPending
                      ? ""
                      : reviewCountsUnavailable(selectedFile, selectedWarnings)
                        ? en
                          ? "Line counts unavailable"
                          : "行数统计不可用"
                        : `+${selectedFile.additions} -${selectedFile.deletions}`}
                  </span>
                </div>
                {prepared ? (
                  <CopyButton
                    className="local-review__icon-button"
                    text={prepared.copyText}
                    label={en ? "Copy diff" : "复制 diff"}
                  />
                ) : null}
              </header>

              {selectedWarnings.length ? (
                <div className="local-review__warnings local-review__file-warnings">
                  {selectedWarnings.map((warning) => (
                    <p key={warning}>
                      <AlertTriangle aria-hidden="true" size={12} />
                      <span>{warning}</span>
                    </p>
                  ))}
                </div>
              ) : null}

              {selectedFile.diff && prepared ? (
                <>
                  <ReviewDiffLines
                    key={`${selectedFile.version}:${diffOffset}`}
                    diff={selectedFile.diff}
                    presentation={prepared}
                    selected={selectedIndexes}
                    onChoose={chooseLine}
                    en={en}
                  />
                  {selectedFile.diffPage ? (
                    <ReviewPageNav
                      en={en}
                      kind="diff"
                      offset={selectedFile.diffPage.offset}
                      size={1_000}
                      total={selectedFile.diffPage.totalLines}
                      nextOffset={selectedFile.diffPage.nextOffset}
                      onChange={(offset) => {
                        setDiffOffset(offset);
                        setSelection(null);
                        setCommentText("");
                      }}
                    />
                  ) : null}
                  {selectedFile.diff.truncated ? (
                    <p className="local-review__truncated">
                      {en ? "Large diff truncated." : "变更较大，diff 已截断。"}
                    </p>
                  ) : null}
                  <div className="local-review__comment-editor">
                    <div className="local-review__selection">
                      {selectionInfo ? (
                        <>
                          <strong>
                            {selectionInfo.side === "old" ? (en ? "Old" : "旧") : en ? "New" : "新"}
                            {en ? " " : ""}
                            {selectionInfo.startLine}-{selectionInfo.endLine}
                          </strong>
                          <code>{selectionInfo.preview || (en ? "(blank line)" : "（空行）")}</code>
                        </>
                      ) : (
                        <span>
                          {en
                            ? "Select one or more lines on the same side."
                            : "请选择同一侧的一行或多行代码。"}
                        </span>
                      )}
                    </div>
                    <textarea
                      data-testid="local-review-comment-input"
                      value={commentText}
                      onChange={(event) => setCommentText(event.target.value)}
                      placeholder={en ? "Add a review comment" : "添加代码审查意见"}
                      rows={3}
                      maxLength={4_000}
                      disabled={!selectionInfo}
                    />
                    <button
                      className="btn btn--secondary"
                      type="button"
                      data-testid="local-review-add-comment"
                      onClick={addComment}
                      disabled={!canAdd}
                    >
                      <MessageSquarePlus aria-hidden="true" size={14} />
                      {en ? "Add comment" : "添加意见"}
                    </button>
                  </div>
                </>
              ) : detailError ? null : selectedFile.detailPending || selectedFile.diff ? (
                <p className="local-review__no-diff" role="status">
                  {en ? "Loading diff…" : "正在加载差异…"}
                </p>
              ) : (
                <p className="local-review__no-diff">
                  {en
                    ? "No line diff is available for this file."
                    : "此文件没有可选择的逐行 diff。"}
                </p>
              )}
            </section>
          ) : null}
        </div>
      ) : null}

      {pending.length ? (
        <section className="local-review__pending" data-testid="local-review-pending">
          <header>
            <strong>
              {en ? "Pending comments" : "待送入意见"} · {pending.length}{" "}
              <small>
                {en
                  ? `${new Set(pending.map((item) => item.draft.path)).size} file(s)`
                  : `${new Set(pending.map((item) => item.draft.path)).size} 个文件`}
              </small>
            </strong>
            <button
              className="btn btn--secondary"
              type="button"
              data-testid="local-review-submit"
              disabled={!canSend}
              onClick={() => void sendComments()}
            >
              <Send aria-hidden="true" size={14} />
              {submitting
                ? en
                  ? "Checking..."
                  : "正在校验…"
                : en
                  ? "Put in composer"
                  : "送入输入框"}
            </button>
          </header>
          {staleFiles.length ? (
            <p className="local-review__stale-note" role="alert">
              <AlertTriangle aria-hidden="true" size={13} />
              {en
                ? "Changed files are marked stale and cannot be sent."
                : "已变化的文件会被标记为过期，不能送入旧行号意见。"}
            </p>
          ) : null}
          <div className="local-review__pending-list">
            {pending.map((item) => (
              <article
                key={item.key}
                className={staleFiles.includes(item.draft.path) ? "is-stale" : undefined}
                data-review-pending-path={item.draft.path}
              >
                <div>
                  <strong>{item.draft.path}</strong>
                  <span>{item.label}</span>
                </div>
                <p>{item.draft.text}</p>
                <button
                  className="local-review__icon-button"
                  type="button"
                  aria-label={en ? "Remove comment" : "移除意见"}
                  title={en ? "Remove comment" : "移除意见"}
                  onClick={() =>
                    setPending((current) =>
                      current.filter((candidate) => candidate.key !== item.key),
                    )
                  }
                >
                  <Trash2 aria-hidden="true" size={13} />
                </button>
              </article>
            ))}
          </div>
        </section>
      ) : null}
    </section>
  );
}
