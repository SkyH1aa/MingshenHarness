import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import {
  ChevronRight,
  File,
  Files,
  FolderOpen,
  GitBranch,
  Globe2,
  ListTodo,
  LoaderCircle,
  RefreshCw,
  SquareTerminal,
  Undo2,
  X,
} from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ActivityEvent,
  BrowserProvider,
  FileChange,
  SessionMessage,
  SessionRunState,
  UserCommandResult,
  WorkspaceEntry,
  WorkspaceGitStatus,
} from "../../../shared/domain";
import {
  type WorkspaceFilePreview,
  workspacePreviewFormat,
} from "../../../shared/workspace-preview";
import { useLocale } from "../i18n";
import { tr } from "../i18n/index";
import { activityDetailsText, collectToolDetails } from "../lib/activity-details";
import { combineFileChangeCounts } from "../lib/file-change-counts";
import { formatCount } from "../lib/format";
import { BrowserDock } from "./BrowserDock";
import { CopyButton } from "./CopyButton";
import { useDialog } from "./DialogProvider";
import { ExpandableText } from "./ExpandableText";
import {
  type FileTreeNavigationRow,
  fileTreeKeyAction,
  fileTreeReplacementId,
} from "./FileTreeNavigation";
import { FolderGlyph } from "./FolderGlyph";
import { InteractiveTerminal } from "./InteractiveTerminal";
import { LocalReview } from "./LocalReview";
import { useUiPreferences } from "./UiPreferences";
import { WorkspacePreviewPane } from "./WorkspacePreviewPane";
import "./FileTree.css";

type WorkspaceTab = "files" | "git" | "terminal" | "browser" | "review" | "tasks";

export interface WorkspaceTabRequest {
  tab: WorkspaceTab;
  requestKey: number;
}

interface WorkspaceBrowserRequest {
  sessionId: string;
  provider: BrowserProvider;
  url: string;
  requestKey: number;
}

interface WorkspacePanelProps {
  sessionId: string | null;
  messages: SessionMessage[];
  historyPartial?: boolean;
  activities: ActivityEvent[];
  runState: SessionRunState | null;
  root: string | null;
  browserRequest: WorkspaceBrowserRequest | null;
  fileRequest: WorkspaceFileRequest | null;
  tabRequest?: WorkspaceTabRequest | null;
  onTabChange?: (tab: WorkspaceTab) => void;
  onReviewComment: (text: string) => Promise<void> | void;
  onChooseRoot: () => Promise<void>;
  onClose: () => void;
  taskContent: ReactNode;
  active: boolean;
}

export interface WorkspaceFileRequest {
  path: string;
  requestKey: number;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function workspaceRelativePath(root: string, target: string): string | null {
  const normalizedRoot = root.replaceAll("/", "\\").replace(/\\+$/, "");
  const normalizedTarget = target.replaceAll("/", "\\");
  const rootPrefix = `${normalizedRoot.toLowerCase()}\\`;
  if (normalizedTarget.toLowerCase().startsWith(rootPrefix)) {
    return normalizedTarget.slice(normalizedRoot.length + 1);
  }
  if (!/^[A-Za-z]:[\\/]|^\\\\/.test(target)) {
    return normalizedTarget;
  }
  return null;
}

export function WorkspacePanel({
  sessionId,
  messages,
  historyPartial = false,
  activities,
  runState,
  root,
  browserRequest,
  fileRequest,
  tabRequest,
  onTabChange,
  onReviewComment,
  onChooseRoot,
  onClose,
  taskContent,
  active,
}: WorkspacePanelProps) {
  const { confirm } = useDialog();
  const en = useLocale() === "en";
  const { activeStyle, ready: preferencesReady } = useUiPreferences();
  const orbit = activeStyle === "orbit";
  const [tab, setTab] = useState<WorkspaceTab>("files");
  const [branchReviewRequest, setBranchReviewRequest] = useState<{
    workspaceKey: string;
    requestKey: number;
  } | null>(null);
  useEffect(() => onTabChange?.(tab), [tab, onTabChange]);
  const initializedStyle = useRef(false);
  const handledTabRequest = useRef<number | null>(null);
  const [selectedFile, setSelectedFile] = useState<WorkspaceFilePreview | null>(null);
  const [fileLoadingPath, setFileLoadingPath] = useState<string | null>(null);
  const [filePreviewError, setFilePreviewError] = useState<string | null>(null);
  const filePreviewAttempt = useRef<{ path: string; absolute: boolean; page?: number } | null>(
    null,
  );
  const [editorValue, setEditorValue] = useState("");
  const [treeVersion, setTreeVersion] = useState(0);
  const [rootEntries, setRootEntries] = useState<WorkspaceEntry[]>([]);
  const [rootNextOffset, setRootNextOffset] = useState<number | null>(null);
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [externalFilePath, setExternalFilePath] = useState<string | null>(null);
  const handledFileRequestRef = useRef(0);
  const rootRequest = useRef(0);
  const fileRequestVersion = useRef(0);
  const saveRequestVersion = useRef(0);
  const [terminalMode, setTerminalMode] = useState<"shell" | "command">("shell");
  const [checksOpen, setChecksOpen] = useState(false);
  const [visitedTerminal, setVisitedTerminal] = useState<string | null>(null);
  const [visitedTasks, setVisitedTasks] = useState<string | null>(null);
  const workspaceKey = `${sessionId ?? ""}:${root ?? ""}`;
  useEffect(() => {
    if (!active) return;
    if (tab === "terminal") setVisitedTerminal(workspaceKey);
    if (tab === "tasks") setVisitedTasks(sessionId);
  }, [active, tab, workspaceKey, sessionId]);
  const [restoredActivities, setRestoredActivities] = useState<ActivityEvent[]>([]);
  const [commandLimit, setCommandLimit] = useState(100);
  const showReviewData = active && (orbit || tab === "review");
  const toolDetails = useMemo(
    () => (active && tab === "review" && checksOpen ? collectToolDetails(messages) : new Map()),
    [active, tab, checksOpen, messages],
  );
  const lastSummary = useMemo(() => {
    if (!showReviewData) return undefined;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const parts = messages[index]?.parts ?? [];
      for (let partIndex = parts.length - 1; partIndex >= 0; partIndex -= 1) {
        const part = parts[partIndex];
        if (part?.type === "run_summary") return part;
      }
    }
    return undefined;
  }, [messages, showReviewData]);
  const savedSummary = lastSummary?.type === "run_summary" ? lastSummary.summary : null;
  const reviewRunId = runState?.runId ?? savedSummary?.runId;
  const currentActivities = useMemo(
    () =>
      showReviewData
        ? [
            ...new Map(
              [...restoredActivities, ...activities]
                .filter((item) => item.runId === reviewRunId)
                .map((item) => [item.id, item]),
            ).values(),
          ]
        : [],
    [restoredActivities, activities, reviewRunId, showReviewData],
  );
  const commandActivities = useMemo(
    () => currentActivities.filter((item) => item.kind === "command" || item.status === "failed"),
    [currentActivities],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new session/turn resets only its local disclosure limits.
  useEffect(() => {
    setCommandLimit(100);
  }, [sessionId, reviewRunId]);
  useEffect(() => {
    if (!active || tab !== "review" || !checksOpen || !sessionId || !reviewRunId) return;
    let alive = true;
    void window.mingshen
      .listTrajectories(sessionId, reviewRunId)
      .then((runs) => {
        if (!alive) return;
        setRestoredActivities(
          runs.flatMap((run) =>
            run.events.flatMap((event) => {
              if (event.type !== "activity") return [];
              const activity = (event.payload as { activity?: ActivityEvent })?.activity;
              return activity?.runId === reviewRunId ? [activity] : [];
            }),
          ),
        );
      })
      .catch((cause) => {
        if (alive) setTreeError(errorText(cause));
      });
    return () => {
      alive = false;
    };
  }, [active, tab, checksOpen, sessionId, reviewRunId]);
  const reviewChanges = useMemo(
    () =>
      savedSummary && (!runState || savedSummary.runId === runState.runId)
        ? savedSummary.fileChanges
        : currentActivities.flatMap((item) => (item.fileChange ? [item.fileChange] : [])),
    [savedSummary, runState, currentActivities],
  );
  const changes = useMemo(() => {
    const result = new Map<string, FileChange>();
    for (const change of reviewChanges) {
      const previous = result.get(change.path);
      result.set(change.path, { ...change, ...combineFileChangeCounts(previous, change) });
    }
    return result;
  }, [reviewChanges]);
  useEffect(() => {
    if (!preferencesReady || initializedStyle.current) return;
    initializedStyle.current = true;
    if (orbit && !tabRequest && !browserRequest && !fileRequest) setTab("review");
  }, [preferencesReady, orbit, tabRequest, browserRequest, fileRequest]);

  useEffect(() => {
    if (!tabRequest || handledTabRequest.current === tabRequest.requestKey) return;
    handledTabRequest.current = tabRequest.requestKey;
    setTab(tabRequest.tab);
  }, [tabRequest]);

  const loadRoot = useCallback(
    async (offset = 0) => {
      const request = ++rootRequest.current;
      if (!root) {
        setRootEntries([]);
        return;
      }
      setTreeLoading(true);
      setTreeError(null);
      try {
        const page = await window.mingshen.listWorkspacePage(root, ".", offset);
        if (request === rootRequest.current) {
          setRootEntries((current) =>
            mergeWorkspaceTreeEntries(offset === 0 ? [] : current, page.entries),
          );
          setRootNextOffset(page.nextOffset);
        }
      } catch (error) {
        if (request === rootRequest.current) setTreeError(errorText(error));
      } finally {
        if (request === rootRequest.current) setTreeLoading(false);
      }
    },
    [root],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: A workspace change resets the file editor and pending requests.
  useEffect(() => {
    fileRequestVersion.current += 1;
    saveRequestVersion.current += 1;
    setSelectedFile(null);
    setFileLoadingPath(null);
    setFilePreviewError(null);
    setSaving(false);
    filePreviewAttempt.current = null;
    setEditorValue("");
    setExternalFilePath(null);
    setTreeVersion(0);
    setRootEntries([]);
    setRootNextOffset(null);
    setTreeError(null);
    return () => {
      rootRequest.current += 1;
      fileRequestVersion.current += 1;
    };
  }, [loadRoot, sessionId]);

  useEffect(() => {
    if (active && tab === "files") void loadRoot();
    return () => {
      rootRequest.current += 1;
    };
  }, [active, tab, loadRoot]);

  useEffect(() => {
    if (browserRequest) {
      setTab("browser");
    }
  }, [browserRequest]);

  const openRelativeFile = useCallback(
    async (relativePath: string, page?: number) => {
      if (!root) {
        return;
      }
      const request = ++fileRequestVersion.current;
      if (selectedFile?.editable && editorValue !== selectedFile.content) {
        const discard = await confirm({
          title: tr("\u653E\u5F03\u672A\u4FDD\u5B58\u4FEE\u6539"),
          description: tr(
            "\u5F53\u524D\u6587\u4EF6\u6709\u5C1A\u672A\u4FDD\u5B58\u7684\u4FEE\u6539\uFF0C\u5207\u6362\u6587\u4EF6\u540E\u8FD9\u4E9B\u4FEE\u6539\u4F1A\u4E22\u5931\u3002",
          ),
          confirmLabel: tr("\u7EE7\u7EED\u5207\u6362"),
          tone: "danger",
        });
        if (!discard || request !== fileRequestVersion.current) {
          return;
        }
      }

      filePreviewAttempt.current = {
        path: relativePath,
        absolute: false,
        ...(page === undefined ? {} : { page }),
      };
      setFileLoadingPath(relativePath);
      setFilePreviewError(null);
      saveRequestVersion.current += 1;
      setSaving(false);
      setExternalFilePath(null);
      setTab("files");
      if (page === undefined) {
        setSelectedFile(null);
        setEditorValue("");
      }
      try {
        const file = await window.mingshen.previewWorkspaceFile(
          root,
          relativePath,
          page === undefined ? undefined : { page },
        );
        if (request !== fileRequestVersion.current) return;
        setSelectedFile(file);
        setEditorValue(file.content);
        setExternalFilePath(null);
        setTab("files");
        setTreeError(null);
      } catch (error) {
        if (request === fileRequestVersion.current) setFilePreviewError(errorText(error));
      } finally {
        if (request === fileRequestVersion.current) setFileLoadingPath(null);
      }
    },
    [confirm, editorValue, root, selectedFile],
  );

  const openAbsoluteFile = useCallback(
    async (targetPath: string) => {
      const request = ++fileRequestVersion.current;
      if (
        selectedFile?.editable &&
        editorValue !== selectedFile.content &&
        !(await confirm({
          title: tr("放弃未保存修改"),
          description: tr("当前文件有尚未保存的修改，切换文件后这些修改会丢失。"),
          confirmLabel: tr("继续切换"),
          tone: "danger",
        }))
      )
        return;
      if (request !== fileRequestVersion.current) return;
      filePreviewAttempt.current = { path: targetPath, absolute: true };
      setFileLoadingPath(targetPath);
      setFilePreviewError(null);
      saveRequestVersion.current += 1;
      setSaving(false);
      setSelectedFile(null);
      setEditorValue("");
      setExternalFilePath(targetPath);
      setTab("files");
      try {
        const file = await window.mingshen.readAbsoluteFile(targetPath);
        if (request !== fileRequestVersion.current) return;
        const format = workspacePreviewFormat(file.relativePath);
        setSelectedFile({
          ...file,
          kind:
            format.kind === "markdown" || format.kind === "html" || format.kind === "csv"
              ? format.kind
              : "text",
          editable: true,
          warnings: [],
          format: format.extension,
        });
        setEditorValue(file.content);
        setExternalFilePath(targetPath);
        setTab("files");
        setTreeError(null);
      } catch (error) {
        if (request === fileRequestVersion.current) setFilePreviewError(errorText(error));
      } finally {
        if (request === fileRequestVersion.current) setFileLoadingPath(null);
      }
    },
    [confirm, editorValue, selectedFile],
  );

  const openFile = useCallback(
    async (entry: WorkspaceEntry) => {
      if (!root || entry.directory) return;
      await openRelativeFile(entry.relativePath);
    },
    [root, openRelativeFile],
  );

  useEffect(() => {
    if (!fileRequest || handledFileRequestRef.current === fileRequest.requestKey) {
      return;
    }
    handledFileRequestRef.current = fileRequest.requestKey;
    const relativePath = root ? workspaceRelativePath(root, fileRequest.path) : null;
    if (relativePath) {
      void openRelativeFile(relativePath);
      return;
    }
    if (/^[A-Za-z]:[\\/]|^\\\\/.test(fileRequest.path)) {
      void openAbsoluteFile(fileRequest.path);
    }
  }, [fileRequest, openAbsoluteFile, openRelativeFile, root]);

  const saveFile = async () => {
    if ((!root && !externalFilePath) || !selectedFile?.editable) {
      return;
    }
    setSaving(true);
    const saveRequest = ++saveRequestVersion.current;
    const request = fileRequestVersion.current;
    try {
      if (externalFilePath) {
        await window.mingshen.writeAbsoluteFile(externalFilePath, editorValue);
      } else if (root) {
        await window.mingshen.writeWorkspaceFile(root, selectedFile.relativePath, editorValue);
      }
      if (request !== fileRequestVersion.current) return;
      setSelectedFile({
        ...selectedFile,
        content: editorValue,
        size: new TextEncoder().encode(editorValue).length,
      });
      if (!externalFilePath) {
        setTreeVersion((value) => value + 1);
      }
    } catch (error) {
      if (request === fileRequestVersion.current) setTreeError(errorText(error));
    } finally {
      if (saveRequest === saveRequestVersion.current) setSaving(false);
    }
  };
  const previewVisible = Boolean(selectedFile || fileLoadingPath || filePreviewError);
  const previewPane = previewVisible ? (
    <WorkspacePreviewPane
      file={selectedFile}
      root={externalFilePath ? null : root}
      value={editorValue}
      loadingPath={fileLoadingPath}
      error={filePreviewError}
      saving={saving}
      en={en}
      onChange={setEditorValue}
      onSave={() => void saveFile()}
      onRetry={() => {
        const attempt = filePreviewAttempt.current;
        if (attempt?.absolute) void openAbsoluteFile(attempt.path);
        else if (attempt) void openRelativeFile(attempt.path, attempt.page);
      }}
      onPdfPage={(page) => {
        if (selectedFile && !externalFilePath)
          void openRelativeFile(selectedFile.relativePath, page);
      }}
      onOpenFile={(path) => {
        const relativePath = root ? workspaceRelativePath(root, path) : null;
        if (relativePath) void openRelativeFile(relativePath);
        else if (/^[A-Za-z]:[\\/]|^\\\\/.test(path)) void openAbsoluteFile(path);
      }}
    />
  ) : null;

  return (
    <aside
      className={`workspace-panel${orbit ? " workspace-panel--orbit" : ""}`}
      aria-label={tr("\u5DE5\u4F5C\u533A")}
      data-unsaved={Boolean(selectedFile?.editable && editorValue !== selectedFile.content)}
      data-workspace-tab={tab}
    >
      <header className="workspace-panel__header">
        <div
          className="workspace-tabs"
          role="tablist"
          aria-label={tr("\u5DE5\u4F5C\u533A\u89C6\u56FE")}
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            const buttons = [
              ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
            ];
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            if (index < 0 || buttons.length === 0) return;
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? buttons.length - 1
                  : (index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) %
                    buttons.length;
            const button = buttons[next];
            if (!button) return;
            event.preventDefault();
            button.focus();
            button.click();
          }}
        >
          <button
            className={tab === "review" ? "workspace-tab workspace-tab--active" : "workspace-tab"}
            type="button"
            role="tab"
            aria-selected={tab === "review"}
            data-workspace-tab="review"
            title={en ? "Review" : "审查"}
            onClick={() => setTab("review")}
          >
            <GitBranch size={14} aria-hidden="true" />
            {en ? "Review" : "审查"}
            {orbit && changes.size > 0 ? (
              <span className="workspace-tab__count">{changes.size}</span>
            ) : null}
          </button>
          <button
            className={tab === "files" ? "workspace-tab workspace-tab--active" : "workspace-tab"}
            type="button"
            role="tab"
            aria-selected={tab === "files"}
            data-workspace-tab="files"
            title={tr("文件")}
            onClick={() => setTab("files")}
          >
            <Files aria-hidden="true" size={14} />
            {tr("\u6587\u4EF6")}
          </button>
          <button
            className={tab === "terminal" ? "workspace-tab workspace-tab--active" : "workspace-tab"}
            type="button"
            role="tab"
            aria-selected={tab === "terminal"}
            data-workspace-tab="terminal"
            title={tr("终端")}
            onClick={() => setTab("terminal")}
          >
            <SquareTerminal aria-hidden="true" size={14} />
            {tr("\u7EC8\u7AEF")}
          </button>
          <button
            className={tab === "tasks" ? "workspace-tab workspace-tab--active" : "workspace-tab"}
            type="button"
            role="tab"
            aria-selected={tab === "tasks"}
            data-workspace-tab="tasks"
            title={en ? "Tasks" : "任务"}
            onClick={() => setTab("tasks")}
          >
            <ListTodo aria-hidden="true" size={14} />
            {en ? "Tasks" : "任务"}
          </button>
          <button
            className={`workspace-tab workspace-tab--auxiliary${tab === "git" ? " workspace-tab--active" : ""}`}
            type="button"
            role="tab"
            aria-selected={tab === "git"}
            data-workspace-tab="git"
            aria-label="Git"
            title="Git"
            onClick={() => setTab("git")}
          >
            <GitBranch aria-hidden="true" size={14} />
          </button>
          <button
            className={`workspace-tab workspace-tab--auxiliary${tab === "browser" ? " workspace-tab--active" : ""}`}
            type="button"
            role="tab"
            aria-selected={tab === "browser"}
            data-workspace-tab="browser"
            aria-label={tr("\u6D4F\u89C8\u5668")}
            title={tr("\u6D4F\u89C8\u5668")}
            onClick={() => setTab("browser")}
          >
            <Globe2 aria-hidden="true" size={14} />
          </button>
        </div>
        <button
          className="icon-button"
          type="button"
          aria-label={tr("\u5173\u95ED\u5DE5\u4F5C\u533A")}
          title={tr("\u5173\u95ED\u5DE5\u4F5C\u533A")}
          onClick={onClose}
        >
          <X aria-hidden="true" size={16} />
        </button>
      </header>

      <section className="review-panel" hidden={tab !== "review"}>
        {treeError ? (
          <p className="form-error" role="alert">
            {treeError}
          </p>
        ) : null}
        <LocalReview
          key={`${sessionId ?? "none"}:${root ?? "none"}`}
          sessionId={sessionId}
          root={root}
          active={active && tab === "review"}
          branchMenuRequest={
            branchReviewRequest?.workspaceKey === workspaceKey ? branchReviewRequest.requestKey : 0
          }
          onOpenFile={(path) => {
            const relative = root ? workspaceRelativePath(root, path) : null;
            if (relative) void openRelativeFile(relative);
            else void openAbsoluteFile(path);
          }}
          onComment={onReviewComment}
        />
        <details
          className="review-checks"
          onToggle={(event) => setChecksOpen(event.currentTarget.open)}
        >
          <summary>{en ? "Execution & verification" : "执行与验证"}</summary>
          {historyPartial ? (
            <p className="conversation-history-note">
              {tr("执行详情基于当前加载的会话记录，可能不完整。")}
            </p>
          ) : null}
          {checksOpen
            ? commandActivities
                .slice(0, commandLimit)
                .map((item) => (
                  <ExpandableText
                    key={item.id}
                    label={`${item.title} · ${tr(
                      item.status === "running"
                        ? "运行中"
                        : item.status === "failed"
                          ? "失败"
                          : "已完成",
                    )}`}
                    preview={item.detail}
                    text={activityDetailsText(item, toolDetails)}
                    tone={item.status === "failed" ? "error" : undefined}
                  />
                ))
            : null}
          {checksOpen && commandLimit < commandActivities.length ? (
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => setCommandLimit((value) => value + 100)}
            >
              {tr("显示更多步骤")}
            </button>
          ) : null}
        </details>
      </section>

      <div className="workspace-tasks" hidden={tab !== "tasks"}>
        {active && (visitedTasks === sessionId || tab === "tasks") ? taskContent : null}
      </div>

      {!root &&
      tab !== "browser" &&
      tab !== "review" &&
      tab !== "tasks" &&
      !(tab === "files" && externalFilePath && previewVisible) ? (
        <div className="workspace-empty">
          <p>{tr("\u5F53\u524D\u4F1A\u8BDD\u8FD8\u6CA1\u6709\u5DE5\u4F5C\u76EE\u5F55\u3002")}</p>
          <button className="btn btn--secondary" type="button" onClick={() => void onChooseRoot()}>
            <FolderOpen aria-hidden="true" size={15} />
            {tr("\u9009\u62E9\u76EE\u5F55")}
          </button>
        </div>
      ) : null}

      {!root && tab === "files" && externalFilePath && previewVisible ? (
        <div className="workspace-files">
          <div className="workspace-section-heading">
            <code title={externalFilePath}>{externalFilePath}</code>
          </div>
          {previewPane}
        </div>
      ) : null}

      {root && tab === "files" ? (
        <div className="workspace-files">
          <div className="workspace-section-heading">
            <code title={root}>{root}</code>
            <button
              className="icon-button"
              type="button"
              aria-label={tr("\u5237\u65B0\u6587\u4EF6\u6811")}
              title={tr("\u5237\u65B0")}
              onClick={() => {
                setTreeVersion((value) => value + 1);
                void loadRoot();
              }}
              disabled={treeLoading}
            >
              <RefreshCw
                className={treeLoading ? "spin" : undefined}
                aria-hidden="true"
                size={14}
              />
            </button>
          </div>

          <div
            className={previewVisible ? "file-browser file-browser--with-editor" : "file-browser"}
          >
            <WorkspaceFileTree
              key={`${sessionId ?? ""}:${root}:${treeVersion}`}
              root={root}
              entries={rootEntries}
              nextOffset={rootNextOffset}
              loading={treeLoading}
              error={treeError}
              selectedPath={externalFilePath ? null : (selectedFile?.path ?? null)}
              onLoadMore={() => {
                if (rootNextOffset !== null) void loadRoot(rootNextOffset);
              }}
              onRetry={() => void loadRoot(rootNextOffset ?? 0)}
              onOpenFile={openFile}
              en={en}
            />

            {previewPane}
          </div>
        </div>
      ) : null}

      {root && tab === "git" ? (
        <GitPanel
          root={root}
          onCompareBranch={
            sessionId
              ? () => {
                  setBranchReviewRequest((previous) => ({
                    workspaceKey,
                    requestKey: (previous?.requestKey ?? 0) + 1,
                  }));
                  setTab("review");
                }
              : undefined
          }
        />
      ) : null}
      {root && sessionId && (visitedTerminal === workspaceKey || (active && tab === "terminal")) ? (
        <div className="workspace-terminal" hidden={tab !== "terminal"}>
          <div className="workspace-terminal__modes">
            <button
              type="button"
              aria-pressed={terminalMode === "shell"}
              onClick={() => setTerminalMode("shell")}
            >
              {en ? "Shell" : "交互终端"}
            </button>
            <button
              type="button"
              aria-pressed={terminalMode === "command"}
              onClick={() => setTerminalMode("command")}
            >
              {en ? "Commands" : "命令"}
            </button>
          </div>
          <div className="interactive-terminal-host" hidden={terminalMode !== "shell"}>
            <InteractiveTerminal
              active={active && tab === "terminal" && terminalMode === "shell"}
              key={`${sessionId}:${root}`}
              sessionId={sessionId}
            />
          </div>
          <div className="workspace-terminal__command" hidden={terminalMode !== "command"}>
            <TerminalPanel key={root} root={root} />
          </div>
        </div>
      ) : null}
      {browserRequest ? (
        <div
          className={
            tab === "browser"
              ? "workspace-browser-host"
              : "workspace-browser-host workspace-browser-host--hidden"
          }
        >
          <BrowserDock
            key={`${browserRequest.sessionId}:${browserRequest.provider}:${browserRequest.requestKey}`}
            sessionId={browserRequest.sessionId}
            provider={browserRequest.provider}
            initialUrl={browserRequest.url}
          />
        </div>
      ) : tab === "browser" ? (
        <div className="workspace-empty">
          <Globe2 aria-hidden="true" size={22} />
          <p>
            {tr(
              "Agent \u6253\u5F00\u6D4F\u89C8\u5668\u9875\u9762\u540E\u4F1A\u5728\u8FD9\u91CC\u5B9E\u65F6\u663E\u793A\u3002",
            )}
          </p>
        </div>
      ) : null}
    </aside>
  );
}

export function mergeWorkspaceTreeEntries(
  current: readonly WorkspaceEntry[],
  incoming: readonly WorkspaceEntry[],
): WorkspaceEntry[] {
  return [...new Map([...current, ...incoming].map((entry) => [entry.path, entry])).values()].sort(
    (a, b) => (a.directory === b.directory ? a.name.localeCompare(b.name) : a.directory ? -1 : 1),
  );
}

export interface WorkspaceTreeDirectory {
  entries: WorkspaceEntry[];
  nextOffset: number | null;
  loading: boolean;
  loaded: boolean;
  error: string | null;
}

interface WorkspaceTreeRow extends FileTreeNavigationRow {
  depth: number;
  entry?: WorkspaceEntry;
  pagePath?: string;
  loading?: boolean;
  error?: string | null;
}

export function flattenWorkspaceTree(
  entries: readonly WorkspaceEntry[],
  expanded: ReadonlySet<string>,
  directories: ReadonlyMap<string, WorkspaceTreeDirectory>,
  rootPage?: { nextOffset: number | null; loading: boolean; error: string | null },
): WorkspaceTreeRow[] {
  const rows: WorkspaceTreeRow[] = [];
  const append = (children: readonly WorkspaceEntry[], parentId: string | null, depth: number) => {
    for (const entry of children) {
      const open = entry.directory && expanded.has(entry.path);
      const state = directories.get(entry.path);
      rows.push({
        id: entry.path,
        parentId,
        depth,
        directory: entry.directory,
        expanded: open,
        entry,
        loading: state?.loading ?? false,
      });
      if (open && state) {
        append(state.entries, entry.path, depth + 1);
        if (state.error || state.nextOffset !== null) {
          rows.push({
            id: `page:${entry.path}`,
            parentId: entry.path,
            depth: depth + 1,
            directory: false,
            pagePath: entry.path,
            loading: state.loading,
            error: state.error,
          });
        }
      }
    }
  };
  append(entries, null, 0);
  if (rootPage && (rootPage.error || rootPage.nextOffset !== null)) {
    rows.push({
      id: "page:.",
      parentId: null,
      depth: 0,
      directory: false,
      pagePath: ".",
      ...rootPage,
    });
  }
  return rows;
}

const EMPTY_WORKSPACE_DIRECTORY: WorkspaceTreeDirectory = {
  entries: [],
  nextOffset: null,
  loading: false,
  loaded: false,
  error: null,
};

export const WorkspaceFileTree = memo(function WorkspaceFileTree({
  root,
  entries,
  nextOffset,
  loading,
  error,
  selectedPath,
  onLoadMore,
  onRetry,
  onOpenFile,
  en,
}: {
  root: string;
  entries: WorkspaceEntry[];
  nextOffset: number | null;
  loading: boolean;
  error: string | null;
  selectedPath: string | null;
  onLoadMore: () => void;
  onRetry: () => void;
  onOpenFile: (entry: WorkspaceEntry) => Promise<void>;
  en: boolean;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [directories, setDirectories] = useState<Map<string, WorkspaceTreeDirectory>>(
    () => new Map(),
  );
  const directoryState = useRef(directories);
  const requests = useRef(new Set<string>());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const loadDirectory = async (entry: WorkspaceEntry, offset = 0) => {
    if (requests.current.has(entry.path)) return;
    requests.current.add(entry.path);
    const update = (change: (state: WorkspaceTreeDirectory) => WorkspaceTreeDirectory) => {
      const next = new Map(directoryState.current);
      next.set(entry.path, change(next.get(entry.path) ?? EMPTY_WORKSPACE_DIRECTORY));
      directoryState.current = next;
      setDirectories(next);
    };
    update((state) => ({ ...state, loading: true, error: null }));
    try {
      const page = await window.mingshen.listWorkspacePage(root, entry.relativePath, offset);
      if (!alive.current) return;
      update((state) => ({
        entries: mergeWorkspaceTreeEntries(offset === 0 ? [] : state.entries, page.entries),
        nextOffset: page.nextOffset,
        loading: false,
        loaded: true,
        error: null,
      }));
    } catch (cause) {
      if (alive.current) update((state) => ({ ...state, loading: false, error: errorText(cause) }));
    } finally {
      requests.current.delete(entry.path);
    }
  };
  const toggle = (entry: WorkspaceEntry, expand?: boolean) => {
    const open = expand ?? !expanded.has(entry.path);
    setExpanded((current) => {
      const next = new Set(current);
      if (open) next.add(entry.path);
      else next.delete(entry.path);
      return next;
    });
    if (open && !directoryState.current.get(entry.path)?.loaded) void loadDirectory(entry);
  };
  const rows = useMemo(
    () => flattenWorkspaceTree(entries, expanded, directories, { nextOffset, loading, error }),
    [entries, expanded, directories, nextOffset, loading, error],
  );
  const scroll = useRef<HTMLDivElement>(null);
  const long = rows.length > 96;
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const previousRows = useRef(rows);
  const focusWithin = useRef(false);
  const focusedRowRemoved = focusedId !== null && !rows.some((row) => row.id === focusedId);
  const activeId = focusedRowRemoved
    ? fileTreeReplacementId(previousRows.current, rows, focusedId)
    : rows.some((row) => row.id === focusedId)
      ? focusedId
      : rows.some((row) => row.id === selectedPath)
        ? selectedPath
        : rows[0]?.id;
  const activeIndex = rows.findIndex((row) => row.id === activeId);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    getItemKey: (index) => rows[index]?.id ?? index,
    estimateSize: () => 30,
    initialRect: { width: 320, height: 300 },
    overscan: 8,
    enabled: long,
    rangeExtractor: (range) => {
      const visible = defaultRangeExtractor(range);
      if (activeIndex >= 0 && !visible.includes(activeIndex)) visible.push(activeIndex);
      return visible.sort((a, b) => a - b);
    },
  });
  const items = virtual.getVirtualItems();
  const controls = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    previousRows.current = rows;
    if (focusedRowRemoved) {
      setFocusedId(activeId ?? null);
      if (focusWithin.current && activeId) {
        pendingFocus.current = activeId;
        if (long) virtual.scrollToIndex(activeIndex, { align: "auto" });
      }
    }
    if (!pendingFocus.current) return;
    const control = controls.current.get(pendingFocus.current);
    if (control) {
      control.focus({ preventScroll: true });
      pendingFocus.current = null;
    }
  });
  const focusRow = (id: string) => {
    const index = rows.findIndex((row) => row.id === id);
    if (index < 0) return;
    pendingFocus.current = id;
    setFocusedId(id);
    if (long) virtual.scrollToIndex(index, { align: "auto" });
    const control = controls.current.get(id);
    if (control) {
      pendingFocus.current = null;
      control.focus({ preventScroll: long });
    }
  };
  const activate = (row: WorkspaceTreeRow) => {
    if (row.entry) {
      if (row.entry.directory) toggle(row.entry);
      else void onOpenFile(row.entry);
    } else if (row.pagePath === ".") {
      if (!loading) (error ? onRetry : onLoadMore)();
    } else if (row.pagePath && !row.loading) {
      const parent = rows.find((item) => item.id === row.pagePath)?.entry;
      const state = directoryState.current.get(row.pagePath);
      if (parent) void loadDirectory(parent, state?.nextOffset ?? 0);
    }
  };
  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const action = fileTreeKeyAction(rows, index, event.key);
    if (!action) return;
    event.preventDefault();
    const row = rows.find((item) => item.id === action.id);
    if (!row) return;
    if (action.type === "focus") focusRow(row.id);
    else if (action.type === "activate") activate(row);
    else if (row.entry) toggle(row.entry, action.type === "expand");
  };
  const renderRow = (row: WorkspaceTreeRow, index: number, top?: number) => (
    <button
      key={row.id}
      ref={(control) => {
        if (control) controls.current.set(row.id, control);
        else controls.current.delete(row.id);
      }}
      className={`tree-row${row.pagePath ? " tree-row--page" : ""}${row.error ? " tree-row--error" : ""}`}
      type="button"
      role="treeitem"
      aria-level={row.depth + 1}
      aria-expanded={row.directory ? row.expanded : undefined}
      aria-selected={!row.directory && row.entry ? row.id === selectedPath : undefined}
      aria-busy={row.loading || undefined}
      aria-disabled={row.pagePath && row.loading ? true : undefined}
      tabIndex={row.id === activeId ? 0 : -1}
      data-tree-id={row.id}
      data-tree-page={row.pagePath}
      style={top === undefined ? undefined : { position: "absolute", top, left: 0 }}
      onFocus={() => {
        focusWithin.current = true;
        setFocusedId(row.id);
      }}
      onKeyDown={(event) => onKey(event, index)}
      onClick={() => activate(row)}
      title={row.error ?? row.entry?.relativePath}
    >
      <span
        className="file-tree__guides"
        aria-hidden="true"
        style={{ width: Math.min(row.depth, 12) * 16 }}
      />
      {row.directory ? (
        <ChevronRight
          style={row.expanded ? { transform: "rotate(90deg)" } : undefined}
          aria-hidden="true"
          size={13}
        />
      ) : (
        <span className="tree-row__spacer" />
      )}
      {row.loading ? (
        <LoaderCircle className="spin" aria-hidden="true" size={14} />
      ) : row.pagePath ? (
        <RefreshCw aria-hidden="true" size={14} />
      ) : row.directory ? (
        <FolderGlyph open={Boolean(row.expanded)} />
      ) : (
        <File aria-hidden="true" size={14} />
      )}
      <span className="file-tree__name">
        {row.entry?.name ??
          (row.loading
            ? en
              ? "Loading..."
              : "正在加载…"
            : row.error
              ? en
                ? "Retry loading files"
                : "重试加载文件"
              : en
                ? "Load more files"
                : "加载更多文件")}
      </span>
      {row.entry && !row.directory && row.entry.size > 0 ? (
        <code>{formatCount(row.entry.size)}</code>
      ) : null}
    </button>
  );
  return (
    <div
      ref={scroll}
      className="file-tree file-tree--structured"
      role="tree"
      aria-label={en ? "Workspace files" : "工作区文件"}
      aria-busy={loading || undefined}
      onBlur={(event) => {
        focusWithin.current = event.currentTarget.contains(event.relatedTarget as Node | null);
        if (!focusWithin.current) pendingFocus.current = null;
      }}
    >
      {rows.length ? (
        <div
          className="file-tree__canvas"
          style={long ? { height: virtual.getTotalSize() } : undefined}
        >
          {long
            ? items.map((item) => {
                const row = rows[item.index];
                return row ? renderRow(row, item.index, item.start) : null;
              })
            : rows.map((row, index) => renderRow(row, index))}
        </div>
      ) : (
        <p className="file-tree__empty">
          {loading
            ? en
              ? "Loading files..."
              : "正在加载文件…"
            : en
              ? "This folder is empty."
              : "此文件夹为空。"}
        </p>
      )}
      {error ? (
        <p className="tree-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
});

function GitPanel({
  root,
  onCompareBranch,
}: {
  root: string;
  onCompareBranch?: (() => void) | undefined;
}) {
  const { confirm } = useDialog();
  const en = useLocale() === "en";
  const [status, setStatus] = useState<WorkspaceGitStatus | null>(null);
  const [paths, setPaths] = useState<string[]>([]);
  const [backupId, setBackupId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await window.mingshen.getGitStatus(root);
      setStatus(next);
      setPaths(next.isRepository ? (await window.mingshen.getGitChanges(root)).paths : []);
      setBackupId(next.isRepository ? await window.mingshen.getLatestGitBackup(root) : null);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoading(false);
    }
  }, [root]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const discard = async (path?: string) => {
    if (
      !(await confirm({
        title: path
          ? tr("\u64A4\u9500\u6587\u4EF6\u53D8\u66F4")
          : tr("\u64A4\u9500\u4ED3\u5E93\u5168\u90E8\u53D8\u66F4"),
        description: tr(
          "{0} \u5C06\u6062\u590D\u5230 HEAD\uFF1B\u65B0\u5EFA\u6587\u4EF6\u5C06\u79FB\u5165\u672C\u5730\u6062\u590D\u5907\u4EFD\uFF0C\u6682\u5B58\u533A\u4E5F\u4F1A\u6062\u590D\u3002",
          [path ?? `${paths.length} 个文件`],
        ),
        confirmLabel: tr("\u5907\u4EFD\u5E76\u64A4\u9500"),
        tone: "danger",
      }))
    )
      return;
    setLoading(true);
    try {
      const result = await window.mingshen.discardGitChanges(root, path ? [path] : undefined);
      setBackupId(result.backupId);
      await refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoading(false);
    }
  };

  const restoreUndo = async () => {
    if (
      !backupId ||
      !(await confirm({
        title: tr("\u6062\u590D\u64A4\u9500\u524D\u7684\u53D8\u66F4"),
        description: tr(
          "\u6062\u590D\u5907\u4EFD\u4E2D\u7684\u6587\u4EF6\u53CA\u6682\u5B58\u533A\u3002\u7EE7\u7EED\u524D\u8BF7\u786E\u8BA4\u6CA1\u6709\u9700\u8981\u4FDD\u7559\u7684\u65B0\u4FEE\u6539\u3002",
        ),
        confirmLabel: tr("\u6062\u590D\u53D8\u66F4"),
      }))
    )
      return;
    setLoading(true);
    try {
      await window.mingshen.restoreGitUndo(root, backupId);
      setBackupId(null);
      await refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="side-panel">
      <div className="workspace-section-heading">
        <h3>{tr("Git \u72B6\u6001")}</h3>
        <button
          className="icon-button"
          type="button"
          aria-label={tr("\u5237\u65B0 Git \u72B6\u6001")}
          onClick={() => void refresh()}
          disabled={loading}
        >
          <RefreshCw className={loading ? "spin" : undefined} aria-hidden="true" size={14} />
        </button>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
      <div className="settings-actions">
        <button
          className="btn btn--secondary"
          type="button"
          disabled={loading || !paths.length}
          onClick={() => void discard()}
        >
          <Undo2 size={14} />
          {tr("\u64A4\u9500\u5168\u90E8\u53D8\u66F4")}
        </button>
        {backupId ? (
          <button
            className="btn btn--secondary"
            type="button"
            disabled={loading}
            onClick={() => void restoreUndo()}
          >
            {tr("\u6062\u590D\u64A4\u9500\u524D")}
          </button>
        ) : null}
      </div>
      {paths.map((path) => (
        <div className="workspace-section-heading" key={path}>
          <code title={path}>{path}</code>
          <button
            className="icon-button"
            type="button"
            title={tr("\u64A4\u9500\u6B64\u6587\u4EF6\u53D8\u66F4")}
            aria-label={tr("\u64A4\u9500 {0}", [path])}
            disabled={loading}
            onClick={() => void discard(path)}
          >
            <Undo2 size={14} />
          </button>
        </div>
      ))}
      {status ? (
        <div className="git-status">
          <button
            type="button"
            className="git-branch git-branch--compare"
            data-testid="git-current-branch"
            disabled={loading || !status.isRepository || !onCompareBranch}
            aria-label={
              en
                ? `Compare branches from ${status.branch ?? "HEAD"}`
                : `从 ${status.branch ?? "HEAD"} 比较分支`
            }
            title={en ? "Open read-only branch comparison" : "打开只读分支比较"}
            onClick={onCompareBranch}
          >
            <GitBranch aria-hidden="true" size={14} />
            <span>{status.branch ?? "not a repository"}</span>
            <ChevronRight aria-hidden="true" size={14} />
          </button>
          {status.error ? <p className="form-error">{status.error}</p> : null}
          {status.statusText ? (
            <pre>{status.statusText}</pre>
          ) : (
            <p className="quiet-copy">{tr("\u5DE5\u4F5C\u533A\u5E72\u51C0")}</p>
          )}
          {status.diffStat ? <pre>{status.diffStat}</pre> : null}
        </div>
      ) : null}
    </section>
  );
}

function TerminalPanel({ root }: { root: string }) {
  const [command, setCommand] = useState("");
  const [history, setHistory] = useState<
    Array<{
      id: string;
      command: string;
      result: UserCommandResult | null;
      error: string | null;
    }>
  >([]);
  const [running, setRunning] = useState(false);

  const run = async (event: FormEvent) => {
    event.preventDefault();
    const next = command.trim();
    if (!next || running) {
      return;
    }
    setCommand("");
    setRunning(true);
    try {
      const result = await window.mingshen.runUserCommand(root, next);
      setHistory((current) => [
        ...current,
        { id: crypto.randomUUID(), command: next, result, error: null },
      ]);
    } catch (error) {
      setHistory((current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          command: next,
          result: null,
          error: errorText(error),
        },
      ]);
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="terminal-panel">
      <div className="terminal-output">
        <p className="terminal-hint">PowerShell · {root}</p>
        {history.map((item) => (
          <details className="terminal-entry" key={item.id} open>
            <summary className="terminal-command">
              <ChevronRight size={14} aria-hidden="true" />
              <span>PS&gt;</span>
              <code>{item.command}</code>
            </summary>
            <div className="terminal-entry__actions">
              <CopyButton
                label={tr("复制完整内容")}
                text={[
                  item.command,
                  item.result?.stdout,
                  item.result?.stderr,
                  item.error,
                  item.result
                    ? `exit ${item.result.exitCode ?? "null"} · ${item.result.durationMs} ms`
                    : "",
                ]
                  .filter(Boolean)
                  .join("\n\n")}
              />
            </div>
            <pre className="terminal-entry__command">{item.command}</pre>
            {item.result ? (
              <>
                {item.result.stdout ? <pre>{item.result.stdout}</pre> : null}
                {item.result.stderr ? (
                  <pre className={item.result.exitCode === 0 ? undefined : "terminal-stderr"}>
                    {item.result.stderr}
                  </pre>
                ) : null}
                <div className="terminal-meta">
                  exit {item.result.exitCode ?? "null"} · {item.result.durationMs} ms
                </div>
              </>
            ) : null}
            {item.error ? <pre className="terminal-stderr">{item.error}</pre> : null}
          </details>
        ))}
      </div>
      <form className="terminal-input-row" onSubmit={run}>
        <span>PS&gt;</span>
        <input
          value={command}
          onChange={(event) => setCommand(event.target.value)}
          placeholder={tr("\u8F93\u5165 PowerShell \u547D\u4EE4")}
          disabled={running}
          autoComplete="off"
          spellCheck={false}
        />

        <button className="btn btn--secondary" type="submit" disabled={!command.trim() || running}>
          {running ? (
            <LoaderCircle className="spin" aria-hidden="true" size={14} />
          ) : (
            tr("\u8FD0\u884C")
          )}
        </button>
      </form>
    </section>
  );
}
