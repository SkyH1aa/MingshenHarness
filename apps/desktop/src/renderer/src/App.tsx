import {
  Code2,
  FileDiff,
  Folder,
  MailCheck,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  PanelsTopLeft,
  Settings,
  ShieldCheck,
  Sun,
  Terminal,
} from "lucide-react";
import {
  type CSSProperties,
  lazy,
  type SetStateAction,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal, flushSync } from "react-dom";
import type { CompletionNotificationState } from "../../shared/desktop";
import type {
  ActivityEvent,
  AgentMode,
  AgentProfileView,
  ApprovalDecision,
  ApprovalRequest,
  ApprovalState,
  BootstrapData,
  ChatAttachmentInput,
  ChatGroupView,
  ChatStreamEvent,
  ChatTurnOptions,
  ContextUsageView,
  ExtensionImportResult,
  ExtensionView,
  McpServerView,
  ProviderView,
  QuestionRequest,
  QuestionState,
  ScheduledTaskView,
  SessionBuiltinCapabilityView,
  SessionMessage,
  SessionRunState,
  SessionUpdateInput,
  SessionView,
} from "../../shared/domain";
import type { CompanionSessionNavigationFailure } from "../../shared/ipc";
import type { QueuedPromptContinueResult, QueuedPromptView } from "../../shared/queued-prompt";
import { APP_VERSION } from "../../shared/release";
import type {
  SessionMessagePage,
  SessionMessagePageInput,
  SessionQuestionMarker,
} from "../../shared/session-catalog";
import type { WorkbenchLayout } from "../../shared/ui-preferences";
import { AgentGuide } from "./components/AgentGuide";
import { BrandMark } from "./components/BrandMark";
import { ChatSidebar } from "./components/ChatSidebar";
import { ChatView } from "./components/ChatView";
import { CommandPaletteTrigger } from "./components/CommandPalette";
import { CreativeWorkstation } from "./components/CreativeWorkstation";
import { useDialog, useDialogOpen } from "./components/DialogProvider";
import { ImageStudio } from "./components/ImageStudio";
import { LayoutPicker } from "./components/LayoutPicker";
import { NewSessionDialog } from "./components/NewSessionDialog";
import { PanelResizeHandle } from "./components/PanelResizeHandle";
import { ProviderSetup } from "./components/ProviderSetup";
import { SessionSidebar } from "./components/SessionSidebar";
import { SettingsDrawer } from "./components/SettingsDrawer";
import { StartupLoader } from "./components/StartupLoader";
import { TaskWorkbench, type TaskWorkbenchViewRequest } from "./components/TaskWorkbench";
import { useProjectLayout } from "./components/UiPreferences";
import { OrbitBackdrop } from "./components/WorkbenchField";
import { type AppSurface, WorkspaceNavigation } from "./components/WorkspaceNavigation";
import {
  type WorkspaceFileRequest,
  WorkspacePanel,
  type WorkspaceTabRequest,
} from "./components/WorkspacePanel";
import { useLocale } from "./i18n";
import { tr } from "./i18n/index";
import { runtimeText } from "./i18n/runtime";
import {
  mergeActivityEvents,
  removeActivitySession,
  resetActivitySession,
} from "./lib/activity-batch";
import { ActivityEventBatcher } from "./lib/activity-event-batcher";
import { findAgentModeSession } from "./lib/agent-mode-session-selection";
import { profileSupportsAgentMode, updateSessionLockSet } from "./lib/agent-mode-ui";
import {
  approvalsFromSnapshot,
  newerPendingState,
  questionsFromSnapshot,
} from "./lib/approval-state";
import type { SessionUsage } from "./lib/chat-types";
import { createCoalescedRefresh } from "./lib/coalesced-refresh";
import {
  respondToCompanionNavigation,
  SessionSelectionSequence,
} from "./lib/companion-session-navigation";
import { ComposerDraftHandoff } from "./lib/composer-draft-handoff";
import { latestContextUsage } from "./lib/context-usage";
import { isActiveRuntimeRunStatus } from "./lib/format";
import { appendHistoryEvent, mergeHistoryReceipt } from "./lib/history-page-merge";
import { LivePreviewStore } from "./lib/live-preview-store";
import { openAppChangelog } from "./lib/open-app-changelog";
import { PendingSubmissionKeys } from "./lib/pending-submission-keys";
import {
  hasBusyWorkbenchSession,
  mergeRunStateReceipt,
  mergeSelectedSessionRunReceipt,
} from "./lib/run-state-snapshot";
import {
  applyChatBatchResult,
  loadChatSessionSnapshot,
  loadSessionCatalogRefresh,
  replaceActiveChatSessions,
  replaceWorkspaceCatalogPreservingChat,
} from "./lib/session-catalog-sync";
import type { SessionBatchAction, SessionBatchResult } from "./lib/session-management";
import { sessionNavigationBlock } from "./lib/session-navigation-guard";
import { initialStartupProgress, loadStartupTasks } from "./lib/startup-progress";
import { composerDrafts } from "./lib/use-composer-draft";
import { useStopRequests } from "./lib/use-stop-requests";
import { revealThemeChange } from "./lib/v139-effects";
import {
  forgetVerificationSession,
  mergeVerificationActivity,
  type VerificationActivitiesByRun,
  verificationActivitiesForRun,
} from "./lib/verification-activity";
import { visualRunState as getVisualRunState } from "./lib/visual-run-state";

type Theme = "day" | "night";
const HarnessDashboard = lazy(() => import("./components/HarnessDashboard"));
interface BrowserRequest {
  sessionId: string;
  provider: "chrome" | "edge";
  url: string;
  requestKey: number;
}

const MIN_READABLE_CHAT_WIDTH = 480;
const ORBIT_RAIL_WIDTH = 48;
const ORBIT_OUTER_INSET = 24;
const ORBIT_SPLITTER_WIDTH = 8;
const ORBIT_SIDEBAR_SHELL_WIDTH = ORBIT_RAIL_WIDTH + ORBIT_OUTER_INSET + ORBIT_SPLITTER_WIDTH * 2;
const ORBIT_INSPECTOR_SHELL_WIDTH = ORBIT_RAIL_WIDTH + ORBIT_OUTER_INSET + ORBIT_SPLITTER_WIDTH * 3;

function readTheme(): Theme {
  return localStorage.getItem("mingshen.theme") === "day" ? "day" : "night";
}

function readAgentMode(): AgentMode {
  const stored = localStorage.getItem("mingshen.agent-mode");
  return stored === "work" || stored === "chat" ? stored : "code";
}

function sessionAgentMode(session: SessionView | null | undefined): AgentMode {
  return session?.agentMode === "work" || session?.agentMode === "chat"
    ? session.agentMode
    : "code";
}

const emptyMessages: SessionMessage[] = [];

function errorMessage(error: unknown): string {
  return runtimeText(error instanceof Error ? error.message : String(error));
}

export function App() {
  const [attempt, setAttempt] = useState(0);
  return <WorkspaceApp key={attempt} onRetryStartup={() => setAttempt((current) => current + 1)} />;
}

function WorkspaceApp({ onRetryStartup }: { onRetryStartup: () => void }) {
  const {
    requestStop,
    beginSubmission,
    endSubmission,
    observeRun,
    isStopping,
    stoppingRunId,
    hasPendingSubmission,
  } = useStopRequests();
  const locale = useLocale();
  const { confirm } = useDialog();
  const confirmOpen = useDialogOpen();
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  useEffect(() => {
    let frame: number | null = null;
    const resize = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        const width = window.innerWidth;
        setViewportWidth((current) => (current === width ? current : width));
      });
    };
    window.addEventListener("resize", resize);
    window.visualViewport?.addEventListener("resize", resize);
    const observer = new ResizeObserver(resize);
    observer.observe(document.documentElement);
    resize();
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      window.visualViewport?.removeEventListener("resize", resize);
      observer.disconnect();
    };
  }, []);
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [browsingWorkspace, setBrowsingWorkspace] = useState(
    () => sessionStorage.getItem("mingshen.browse-workspace") === "true",
  );
  const [sessions, setSessions] = useState<SessionView[]>([]);
  const workspaceSessions = useMemo(
    () => sessions.filter((session) => session.agentMode !== "chat"),
    [sessions],
  );
  const [chatCatalogReady, setChatCatalogReady] = useState(false);
  const [chatCatalogError, setChatCatalogError] = useState("");
  const chatCatalogRequest = useRef(0);
  const [sessionGroups, setSessionGroups] = useState<
    import("../../shared/session-catalog").SessionWorkspaceGroup[]
  >([]);
  const sessionRevision = useRef(0);
  const sessionsRef = useRef<SessionView[]>([]);
  sessionsRef.current = sessions;
  const mergeSessions = useCallback(
    (items: SessionView[]) =>
      setSessions((current) => {
        const next = new Map(current.map((item) => [item.id, item]));
        for (const item of items) next.set(item.id, item);
        return [...next.values()];
      }),
    [],
  );
  const [agentProfiles, setAgentProfiles] = useState<AgentProfileView[]>([]);
  const startupProfileSyncs = useRef(new Map<string, Promise<AgentProfileView[]>>());
  const [extensions, setExtensions] = useState<ExtensionView[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerView[]>([]);
  const [scheduledTasks, setScheduledTasks] = useState<ScheduledTaskView[]>([]);
  const [sessionExtensionsBySession, setSessionExtensionsBySession] = useState<
    Record<string, string[]>
  >({});
  const [sessionBuiltinCapabilitiesBySession, setSessionBuiltinCapabilitiesBySession] = useState<
    Record<string, SessionBuiltinCapabilityView[]>
  >({});
  const [queuedPromptsBySession, setQueuedPromptsBySession] = useState<
    Record<string, QueuedPromptView[]>
  >({});
  const queuedPromptLoadVersionsRef = useRef(new Map<string, number>());
  const queuedPromptRefreshTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );
  const [agentMode, setAgentMode] = useState<AgentMode>(readAgentMode);
  const [surface, setSurface] = useState<AppSurface>("conversation");
  const [dashboardEntry, setDashboardEntry] = useState<"usage" | "scheduler">("usage");
  const [imageStudioVisited, setImageStudioVisited] = useState(false);
  const [surfaceError, setSurfaceError] = useState("");
  const draftHandoff = useRef(new ComposerDraftHandoff(composerDrafts));
  const [workbenchSessionId, setWorkbenchSessionId] = useState<string | null>(null);
  const [chatSessionId, setChatSessionId] = useState<string | null>(null);
  const modeSessionIds = useRef<Partial<Record<AgentMode, string>>>({});
  const [chatDesktopSidebarOpen, setChatDesktopSidebarOpen] = useState(
    () => localStorage.getItem("mingshen.chat-sidebar.desktop") !== "closed",
  );
  const [chatCompactSidebarOpen, setChatCompactSidebarOpen] = useState(false);
  const chatSidebarDrawer = viewportWidth <= 900;
  const chatSidebarOpen = chatSidebarDrawer ? chatCompactSidebarOpen : chatDesktopSidebarOpen;
  const setChatSidebarOpen = (value: boolean | ((previous: boolean) => boolean)) => {
    if (chatSidebarDrawer) {
      setChatCompactSidebarOpen(value);
      return;
    }
    setChatDesktopSidebarOpen(value);
  };
  const selectedSessionId = agentMode === "chat" ? chatSessionId : workbenchSessionId;
  const creativeContextRef = useRef({ selectedSessionId, workbenchSessionId });
  creativeContextRef.current = { selectedSessionId, workbenchSessionId };
  const [chatGroups, setChatGroups] = useState<ChatGroupView[]>([]);
  const [completionNotifications, setCompletionNotifications] =
    useState<CompletionNotificationState | null>(null);
  const unreadCompletionCount = completionNotifications?.unread.length ?? 0;
  const [historyPage, setHistoryPage] = useState<SessionMessagePage | null>(null);
  const [historyOwner, setHistoryOwner] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const historyPageRef = useRef<SessionMessagePage | null>(null);
  const historyRequestGeneration = useRef(0);
  const historyEventGeneration = useRef(0);
  const historyQuestionGeneration = useRef(0);
  const historyTarget = useRef<"latest" | "history">("latest");
  const historyQuestions = useRef<{
    questions: SessionQuestionMarker[];
    totalQuestions?: number;
  } | null>(null);
  const visibleHistoryPage = historyOwner === selectedSessionId ? historyPage : null;
  const messages = visibleHistoryPage?.messages ?? emptyMessages;
  const [liveStore] = useState(() => new LivePreviewStore());
  const liveBySession = useSyncExternalStore(liveStore.subscribeHeaders, liveStore.getHeaders);
  const [runsBySession, setRunsBySession] = useState<Record<string, SessionRunState>>({});
  const runsBySessionRef = useRef<Record<string, SessionRunState>>({});
  const updateRunsBySession = useCallback(
    (update: (current: Record<string, SessionRunState>) => Record<string, SessionRunState>) => {
      const next = update(runsBySessionRef.current);
      runsBySessionRef.current = next;
      setRunsBySession(next);
    },
    [],
  );
  const [modeStartLockSessionIds, setModeStartLockSessionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [modePreparationSessionIds, setModePreparationSessionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [activitiesBySession, setActivitiesBySession] = useState<Record<string, ActivityEvent[]>>(
    {},
  );
  const activitiesBySessionRef = useRef<Record<string, ActivityEvent[]>>({});
  const commitActivities = useCallback((next: Record<string, ActivityEvent[]>) => {
    activitiesBySessionRef.current = next;
    setActivitiesBySession(next);
  }, []);
  const activityBatcher = useMemo(
    () =>
      new ActivityEventBatcher({
        host: {
          isDocumentHidden: () => document.visibilityState === "hidden",
          requestFrame: (callback) => window.requestAnimationFrame(callback),
          cancelFrame: (handle) => window.cancelAnimationFrame(handle),
          setTimer: (callback, delayMs) => window.setTimeout(callback, delayMs),
          clearTimer: (handle) => window.clearTimeout(handle),
        },
        flush: (pending) => {
          commitActivities(mergeActivityEvents(activitiesBySessionRef.current, pending));
        },
      }),
    [commitActivities],
  );
  const receiveActivity = useCallback(
    (activity: ActivityEvent) => {
      activityBatcher.enqueue(activity);
    },
    [activityBatcher],
  );
  const clearSessionActivities = useCallback(
    (sessionId: string) => {
      activityBatcher.discardSession(sessionId);
      commitActivities(resetActivitySession(activitiesBySessionRef.current, sessionId));
    },
    [activityBatcher, commitActivities],
  );
  const forgetSessionActivities = useCallback(
    (sessionId: string) => {
      activityBatcher.discardSession(sessionId);
      commitActivities(removeActivitySession(activitiesBySessionRef.current, sessionId));
    },
    [activityBatcher, commitActivities],
  );
  useEffect(() => {
    const visibilityChanged = () => activityBatcher.visibilityChanged();
    document.addEventListener("visibilitychange", visibilityChanged);
    activityBatcher.start();
    return () => {
      document.removeEventListener("visibilitychange", visibilityChanged);
      activityBatcher.stop();
    };
  }, [activityBatcher]);
  const [verificationActivitiesByRun, setVerificationActivitiesByRun] =
    useState<VerificationActivitiesByRun>({});
  const [usageBySession, setUsageBySession] = useState<Record<string, SessionUsage>>({});
  const [contextsBySession, setContextsBySession] = useState<Record<string, ContextUsageView>>({});
  const contextRequestGenerations = useRef(new Map<string, number>());
  const [approvalsBySession, setApprovalsBySession] = useState<Record<string, ApprovalRequest>>({});
  const [questionsBySession, setQuestionsBySession] = useState<Record<string, QuestionRequest>>({});
  const [search, setSearch] = useState("");
  const currentWorkspace =
    sessions.find((session) => session.id === selectedSessionId)?.workspacePath ?? null;
  const {
    layout,
    activeStyle,
    preferences,
    ready: layoutReady,
    setLayout,
    error: layoutError,
    retry: retryLayout,
  } = useProjectLayout(currentWorkspace);
  const optical = activeStyle === "orbit";
  const sidebarOpen = layout.sidebarOpen;
  const setSidebarOpen = (value: boolean | ((previous: boolean) => boolean)) => {
    const open = typeof value === "function" ? value(sidebarOpen) : value;
    setLayout({ sidebarOpen: open, ...(open && sidebarDrawer ? { inspectorOpen: false } : {}) });
  };
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsNavigationRequestId, setSettingsNavigationRequestId] = useState(0);
  const sessionManagementBusyRef = useRef(false);
  const chatBatchBusyRef = useRef(false);
  const [chatBatchBusy, setChatBatchBusy] = useState(false);
  const onSessionManagementBusyChange = useCallback((busy: boolean) => {
    sessionManagementBusyRef.current = busy;
  }, []);
  const [settingsSection, setSettingsSection] = useState<
    | "appearance"
    | "desktop"
    | "providers"
    | "permissions"
    | "context"
    | "extensions"
    | "mcp"
    | "project"
  >("appearance");
  const workspaceOpen = layout.inspectorOpen;
  const shellWidth = optical ? ORBIT_INSPECTOR_SHELL_WIDTH : 12;
  const inspectorDrawer =
    viewportWidth <
    MIN_READABLE_CHAT_WIDTH +
      (sidebarOpen ? layout.sidebarWidth : 0) +
      layout.inspectorWidth +
      shellWidth;
  const sidebarDrawer =
    viewportWidth <
    MIN_READABLE_CHAT_WIDTH + layout.sidebarWidth + (optical ? ORBIT_SIDEBAR_SHELL_WIDTH : 6);
  const layoutRef = useRef({ layout, setLayout, sidebarDrawer });
  layoutRef.current = { layout, setLayout, sidebarDrawer };
  const setWorkspaceOpen = useCallback((value: boolean | ((previous: boolean) => boolean)) => {
    const current = layoutRef.current;
    const open = typeof value === "function" ? value(current.layout.inspectorOpen) : value;
    current.setLayout({
      inspectorOpen: open,
      ...(open && current.sidebarDrawer ? { sidebarOpen: false } : {}),
    });
  }, []);
  const [browserRequest, setBrowserRequest] = useState<BrowserRequest | null>(null);
  const [fileRequest, setFileRequest] = useState<WorkspaceFileRequest | null>(null);
  const [workspaceTabRequest, setWorkspaceTabRequest] = useState<WorkspaceTabRequest | null>(null);
  const [activeWorkspaceTab, setActiveWorkspaceTab] =
    useState<WorkspaceTabRequest["tab"]>("review");
  const [taskViewRequest, setTaskViewRequest] = useState<TaskWorkbenchViewRequest | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Changing workspaces reapplies that workspace's saved layout.
  useEffect(() => {
    if (layoutReady && layout.mode === "agents") {
      setWorkspaceTabRequest((current) => ({
        tab: "tasks",
        requestKey: (current?.requestKey ?? 0) + 1,
      }));
    }
  }, [layoutReady, layout.mode, currentWorkspace]);
  const [planEditing, setPlanEditing] = useState(false);
  useEffect(() => {
    setTaskViewRequest((current) => (current?.sessionId === selectedSessionId ? current : null));
  }, [selectedSessionId]);
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [newSessionWorkspace, setNewSessionWorkspace] = useState<string | null>(null);
  const newSessionSelection = useRef<(() => boolean) | null>(null);
  const [creatingChatSession, setCreatingChatSession] = useState(false);
  const [chatSessionError, setChatSessionError] = useState("");
  const creatingChatSessionRef = useRef(false);
  const [creatingWorkspaceSession, setCreatingWorkspaceSession] = useState(false);
  const [workspaceSessionError, setWorkspaceSessionError] = useState("");
  const creatingWorkspaceSessionRef = useRef(false);
  const pendingSubmissionKeys = useRef(new PendingSubmissionKeys());
  const [loading, setLoading] = useState(true);
  const [startupProgress, setStartupProgress] = useState(initialStartupProgress);
  const [bootError, setBootError] = useState<string | null>(null);
  const updateModeStartLock = useCallback((sessionId: string, locked: boolean) => {
    setModeStartLockSessionIds((current) => updateSessionLockSet(current, sessionId, locked));
  }, []);
  const updateModePreparationLock = useCallback((sessionId: string, preparing: boolean) => {
    setModePreparationSessionIds((current) => updateSessionLockSet(current, sessionId, preparing));
  }, []);
  const planNavigationBlock = useCallback((nextSessionId: string | null) => {
    if (chatBatchBusyRef.current) return { reason: "busy" as const, sessionId: null };
    const editor = document.querySelector<HTMLElement>('.task-workbench[data-unsaved="true"]');
    if (!editor || editor.dataset.taskSession === nextSessionId) return null;
    return { reason: "unsaved_plan" as const, sessionId: editor.dataset.taskSession ?? null };
  }, []);
  const allowPlanNavigation = useCallback(
    (nextSessionId: string | null) => {
      const block = planNavigationBlock(nextSessionId);
      if (!block) return true;
      if (block.reason === "busy") return false;
      setWorkspaceOpen(true);
      setWorkspaceTabRequest((current) => ({
        tab: "tasks",
        requestKey: (current?.requestKey ?? 0) + 1,
      }));
      setTaskViewRequest({
        sessionId: block.sessionId,
        tab: "plan",
        requestKey: performance.now(),
        notice: tr("请先保存或取消计划编辑，再切换会话或 ChatAgent。"),
      });
      return false;
    },
    [planNavigationBlock, setWorkspaceOpen],
  );
  const selectionNavigationBlock = useCallback(
    (
      nextSessionId: string | null,
      nextSession: SessionView | null | undefined,
      leavingStudio: boolean,
    ) => {
      const currentId = creativeContextRef.current.selectedSessionId;
      const currentSession = sessionsRef.current.find((session) => session.id === currentId);
      return sessionNavigationBlock({
        document,
        selectedSessionId: currentId,
        currentRoot: currentSession?.workspacePath ?? null,
        targetSessionId: nextSessionId,
        targetRoot: nextSession === undefined ? undefined : (nextSession?.workspacePath ?? null),
        busy: chatBatchBusyRef.current,
        leavingStudio,
      });
    },
    [],
  );
  const allowSessionNavigation = useCallback(
    (
      nextSessionId: string | null,
      nextSession: SessionView | null | undefined,
      leavingStudio: boolean,
    ) => {
      const block = selectionNavigationBlock(nextSessionId, nextSession, leavingStudio);
      if (!block) return true;
      if (block.reason === "unsaved_plan") return allowPlanNavigation(nextSessionId);
      if (block.reason === "unsaved_edits") {
        setSurfaceError(
          locale === "en"
            ? "Save, apply, export or cancel unfinished edits before switching sessions."
            : "请先保存、应用、导出或取消尚未完成的编辑，再切换会话。",
        );
      } else if (!chatBatchBusyRef.current) {
        setSurfaceError(
          locale === "en"
            ? "Wait for the current studio operation to finish before switching sessions."
            : "请等待当前工作台操作完成后再切换会话。",
        );
      }
      return false;
    },
    [allowPlanNavigation, locale, selectionNavigationBlock],
  );
  const sessionSelectionSequence = useRef(new SessionSelectionSequence());
  const applySessionSelection = useCallback(
    (session: SessionView) => {
      if (!allowSessionNavigation(session.id, session, true)) return false;
      sessionSelectionSequence.current.begin();
      setNewSessionOpen(false);
      setNewSessionWorkspace(null);
      setSurface("conversation");
      modeSessionIds.current[sessionAgentMode(session)] = session.id;
      if (session.agentMode === "chat") {
        setChatSessionId(session.id);
        setAgentMode("chat");
        return true;
      }
      setWorkbenchSessionId(session.id);
      setAgentMode(session.agentMode === "work" ? "work" : "code");
      return true;
    },
    [allowSessionNavigation],
  );
  const selectSession = useCallback(
    async (
      sessionId: string | null,
      onDenied?: (reason: CompanionSessionNavigationFailure) => void,
    ) => {
      const isCurrentSelection = sessionSelectionSequence.current.begin();
      const known = sessionId
        ? sessionsRef.current.find((session) => session.id === sessionId)
        : null;
      const deniedNavigation = (session: SessionView | null | undefined) =>
        onDenied?.(
          selectionNavigationBlock(sessionId, session, Boolean(sessionId))?.reason ?? "failed",
        );
      if (!allowSessionNavigation(sessionId, known, Boolean(sessionId))) {
        deniedNavigation(known);
        return false;
      }
      if (!sessionId) {
        if (agentMode === "chat") setChatSessionId(null);
        else setWorkbenchSessionId(null);
        return true;
      }
      if (known) {
        if (known.archived) {
          onDenied?.("unavailable");
          return false;
        }
        const selected = applySessionSelection(known);
        if (!selected) deniedNavigation(known);
        return selected;
      }
      try {
        const session = await window.mingshen.getSession(sessionId);
        if (!isCurrentSelection()) {
          onDenied?.("failed");
          return false;
        }
        if (!session || session.archived) {
          setSurfaceError(tr("会话不存在。"));
          onDenied?.("unavailable");
          return false;
        }
        mergeSessions([session]);
        const selected = applySessionSelection(session);
        if (!selected) deniedNavigation(session);
        return selected;
      } catch (error) {
        if (isCurrentSelection()) setSurfaceError(errorMessage(error));
        onDenied?.("failed");
        return false;
      }
    },
    [
      agentMode,
      allowSessionNavigation,
      applySessionSelection,
      mergeSessions,
      selectionNavigationBlock,
    ],
  );
  const setSelectedSessionId = useCallback(
    (next: SetStateAction<string | null>) => {
      const current = agentMode === "chat" ? chatSessionId : workbenchSessionId;
      const value = typeof next === "function" ? next(current) : next;
      if (agentMode === "chat") setChatSessionId(value);
      else setWorkbenchSessionId(value);
    },
    [agentMode, chatSessionId, workbenchSessionId],
  );
  const selectedSessionRef = useRef<string | null>(null);
  const commitHistoryPage = useCallback((next: SessionMessagePage | null) => {
    historyPageRef.current = next;
    setHistoryOwner(next ? selectedSessionRef.current : null);
    setHistoryPage(next);
  }, []);
  const loadHistoryForSession = useCallback(
    async (
      sessionId: string,
      query: Omit<SessionMessagePageInput, "sessionId" | "limit" | "includeQuestions">,
    ): Promise<boolean> => {
      const request = ++historyRequestGeneration.current;
      const questionRequest = historyQuestionGeneration.current;
      const eventGeneration = historyEventGeneration.current;
      const target =
        query.beforeSeq !== undefined ||
        query.afterSeq !== undefined ||
        query.aroundMessageId !== undefined
          ? "history"
          : "latest";
      historyTarget.current = target;
      setHistoryLoading(true);
      setHistoryError(null);
      try {
        const page = await window.mingshen.getSessionMessagePage({
          sessionId,
          ...query,
          ...((query.beforeSeq !== undefined || query.afterSeq !== undefined) &&
          historyPageRef.current
            ? { totalHint: historyPageRef.current.total }
            : {}),
          includeQuestions: historyQuestions.current === null,
        });
        if (
          selectedSessionRef.current !== sessionId ||
          historyRequestGeneration.current !== request
        )
          return false;
        if (page.questions && historyQuestionGeneration.current === questionRequest) {
          historyQuestions.current = {
            questions: page.questions,
            ...(page.totalQuestions === undefined ? {} : { totalQuestions: page.totalQuestions }),
          };
        }
        const merged = mergeHistoryReceipt(
          historyPageRef.current,
          page,
          query,
          historyEventGeneration.current !== eventGeneration,
        );
        const hasLater =
          merged.hasLater ||
          (target === "history" && historyEventGeneration.current !== eventGeneration);
        historyTarget.current = hasLater ? "history" : "latest";
        commitHistoryPage({ ...merged, ...(historyQuestions.current ?? {}), hasLater });
        return true;
      } catch (error) {
        if (
          selectedSessionRef.current === sessionId &&
          historyRequestGeneration.current === request
        ) {
          historyTarget.current = historyPageRef.current?.hasLater ? "history" : "latest";
          setHistoryError(errorMessage(error));
        }
        return false;
      } finally {
        if (
          selectedSessionRef.current === sessionId &&
          historyRequestGeneration.current === request
        )
          setHistoryLoading(false);
      }
    },
    [commitHistoryPage],
  );
  const refreshHistoryQuestions = useCallback(
    async (sessionId: string) => {
      const request = ++historyQuestionGeneration.current;
      try {
        const page = await window.mingshen.getSessionMessagePage({
          sessionId,
          limit: 1,
          includeQuestions: true,
        });
        if (
          selectedSessionRef.current !== sessionId ||
          historyQuestionGeneration.current !== request ||
          !page.questions
        )
          return;
        historyQuestions.current = {
          questions: page.questions,
          ...(page.totalQuestions === undefined ? {} : { totalQuestions: page.totalQuestions }),
        };
        if (historyPageRef.current)
          commitHistoryPage({ ...historyPageRef.current, ...historyQuestions.current });
      } catch {
        if (
          selectedSessionRef.current === sessionId &&
          historyQuestionGeneration.current === request
        )
          historyQuestions.current = null;
      }
    },
    [commitHistoryPage],
  );
  const loadHistory = useCallback(
    async (
      sessionId: string,
      query: Omit<SessionMessagePageInput, "sessionId" | "limit" | "includeQuestions">,
    ) => {
      if (
        selectedSessionRef.current !== sessionId ||
        !(await loadHistoryForSession(sessionId, query))
      )
        throw new Error("History request was not applied.");
    },
    [loadHistoryForSession],
  );
  const cancelHistoryLoad = useCallback((sessionId: string) => {
    if (selectedSessionRef.current !== sessionId) return;
    historyRequestGeneration.current += 1;
    historyTarget.current = historyPageRef.current?.hasLater ? "history" : "latest";
    setHistoryLoading(false);
  }, []);
  const restoredNotificationDraftRef = useRef<string | null>(null);
  const approvalSnapshotRef = useRef<ApprovalState>({ revision: -1, requests: [] });
  const questionSnapshotRef = useRef<QuestionState>({ revision: -1, requests: [] });
  const receiveApprovals = useCallback((state: ApprovalState) => {
    const next = newerPendingState(approvalSnapshotRef.current, state);
    if (next === approvalSnapshotRef.current) return;
    approvalSnapshotRef.current = next;
    setApprovalsBySession(approvalsFromSnapshot(state));
  }, []);
  const receiveQuestions = useCallback((state: QuestionState) => {
    const next = newerPendingState(questionSnapshotRef.current, state);
    if (next === questionSnapshotRef.current) return;
    questionSnapshotRef.current = next;
    setQuestionsBySession(questionsFromSnapshot(state));
  }, []);
  const syncPendingRequests = useCallback(async () => {
    await Promise.all([
      window.mingshen.getApprovalState().then(receiveApprovals),
      window.mingshen.getQuestionState().then(receiveQuestions),
    ]);
  }, [receiveApprovals, receiveQuestions]);
  const selectedSession = sessions.find((session) => session.id === selectedSessionId) ?? null;
  const selectedSessionAgentMode = selectedSession ? sessionAgentMode(selectedSession) : null;
  const selectedSessionExists = Boolean(
    selectedSessionId && sessions.some((session) => session.id === selectedSessionId),
  );
  const loadQueuedPrompts = useCallback(async (sessionId: string): Promise<QueuedPromptView[]> => {
    const version = (queuedPromptLoadVersionsRef.current.get(sessionId) ?? 0) + 1;
    queuedPromptLoadVersionsRef.current.set(sessionId, version);
    const items = await window.mingshen.listQueuedPrompts(sessionId);
    if (queuedPromptLoadVersionsRef.current.get(sessionId) === version)
      setQueuedPromptsBySession((current) => ({ ...current, [sessionId]: items }));
    return items;
  }, []);
  const scheduleQueuedPromptsRefresh = useCallback(
    (sessionId: string) => {
      const existing = queuedPromptRefreshTimersRef.current.get(sessionId);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        queuedPromptRefreshTimersRef.current.delete(sessionId);
        void loadQueuedPrompts(sessionId).catch((error: unknown) => {
          setBootError(errorMessage(error));
        });
      }, 0);
      queuedPromptRefreshTimersRef.current.set(sessionId, timer);
    },
    [loadQueuedPrompts],
  );

  useEffect(() => {
    if (!selectedSessionId || !selectedSessionExists) return;
    let cancelled = false;
    void loadQueuedPrompts(selectedSessionId).catch((error: unknown) => {
      if (!cancelled) setBootError(errorMessage(error));
    });
    return () => {
      cancelled = true;
    };
  }, [loadQueuedPrompts, selectedSessionExists, selectedSessionId]);

  useEffect(
    () => () => {
      for (const timer of queuedPromptRefreshTimersRef.current.values()) clearTimeout(timer);
      queuedPromptRefreshTimersRef.current.clear();
    },
    [],
  );

  const toggleThemeWithReveal = (event: { clientX: number; clientY: number }) => {
    const next = theme === "day" ? "night" : "day";
    revealThemeChange(
      () => {
        document.documentElement.dataset.theme = next;
        flushSync(() => setTheme(next));
      },
      event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined,
    );
  };

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("mingshen.theme", theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem("mingshen.agent-mode", agentMode);
  }, [agentMode]);

  useEffect(() => {
    localStorage.setItem(
      "mingshen.chat-sidebar.desktop",
      chatDesktopSidebarOpen ? "open" : "closed",
    );
  }, [chatDesktopSidebarOpen]);

  useEffect(() => {
    if (agentMode === "chat" && chatSessionId && chatSidebarDrawer) {
      setChatCompactSidebarOpen(false);
    }
  }, [agentMode, chatSessionId, chatSidebarDrawer]);

  useEffect(() => {
    localStorage.setItem("mingshen.sidebar", sidebarOpen ? "open" : "closed");
  }, [sidebarOpen]);

  useEffect(() => {
    const previous = selectedSessionRef.current;
    if (previous) liveStore.flush(previous);
    if (selectedSessionId) liveStore.flush(selectedSessionId);
    selectedSessionRef.current = selectedSessionId;
  }, [selectedSessionId, liveStore]);
  useEffect(() => () => liveStore.clear(), [liveStore]);
  useEffect(() => {
    const visibleSessionId = surface === "conversation" ? selectedSessionId : null;
    void window.mingshen.setActiveNotificationSession(visibleSessionId).catch(() => undefined);
    if (visibleSessionId)
      void window.mingshen.markSessionOpened(visibleSessionId).catch(() => undefined);
  }, [selectedSessionId, surface]);
  useEffect(() => {
    let cancelled = false;
    const receive = (state: CompletionNotificationState) => {
      if (cancelled) return;
      setCompletionNotifications(state);
      if (
        !planEditing &&
        state.replyDraft &&
        restoredNotificationDraftRef.current !== state.replyDraft.id
      ) {
        const draft = state.replyDraft;
        void selectSession(draft.sessionId).then((selected) => {
          if (!cancelled && selected) restoredNotificationDraftRef.current = draft.id;
        });
      }
    };
    const unsubscribe = window.mingshen.onCompletionNotifications(receive);
    void window.mingshen
      .getCompletionNotifications()
      .then(receive)
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [selectSession, planEditing]);
  useEffect(
    () =>
      window.mingshen.onDesktopEvent((event) => {
        if (event.type === "open-provider-settings") {
          setSettingsSection("providers");
          setSettingsNavigationRequestId((value) => value + 1);
          setSettingsOpen(true);
        }
        if (event.type === "open-desktop-settings") {
          setSettingsSection("desktop");
          setSettingsNavigationRequestId((value) => value + 1);
          setSettingsOpen(true);
        }
        if (
          (event.type === "select-session" || event.type === "notification-reply-failed") &&
          event.sessionId
        ) {
          if (event.type === "select-session" && event.requestId) {
            void respondToCompanionNavigation({
              requestId: event.requestId,
              sessionId: event.sessionId,
              sequence: sessionSelectionSequence.current,
              knownSession: (sessionId) =>
                sessionsRef.current.find((session) => session.id === sessionId),
              loadSession: window.mingshen.getSession,
              navigationFailure: (sessionId, session) =>
                selectionNavigationBlock(sessionId, session, true)?.reason ?? null,
              preflight: window.mingshen.preflightCompanionSessionNavigation,
              claim: window.mingshen.claimCompanionSessionNavigation,
              commit: (session, loaded) => {
                if (loaded) mergeSessions([session]);
                applySessionSelection(session);
              },
              report: window.mingshen.reportCompanionSessionNavigation,
            }).catch(() => undefined);
          } else {
            void selectSession(event.sessionId);
          }
        }
      }),
    [applySessionSelection, mergeSessions, selectionNavigationBlock, selectSession],
  );

  const loadChatGroups = useCallback(async () => {
    const groups = await window.mingshen.listChatGroups();
    setChatGroups(groups);
  }, []);

  const loadAllChatSessions = useCallback(
    async (replaceActive = false) => {
      const request = ++chatCatalogRequest.current;
      setChatCatalogReady(false);
      setChatCatalogError("");
      try {
        const rows = await loadChatSessionSnapshot(
          (input) => window.mingshen.listSessionPage(input),
          false,
        );
        if (request !== chatCatalogRequest.current) return;
        if (replaceActive) setSessions((current) => replaceActiveChatSessions(current, rows));
        else mergeSessions(rows);
        setChatCatalogReady(true);
      } catch (cause) {
        if (request !== chatCatalogRequest.current) return;
        setChatCatalogError(errorMessage(cause));
        throw cause;
      }
    },
    [mergeSessions],
  );

  const refreshTaskRef = useRef<(() => Promise<BootstrapData>) | null>(null);
  const refreshAll = useMemo(
    () =>
      createCoalescedRefresh(async () => {
        const refreshTask = refreshTaskRef.current;
        if (!refreshTask) throw new Error("Refresh task is not initialized");
        return refreshTask();
      }),
    [],
  );

  const refreshCatalog = useCallback(async (): Promise<BootstrapData> => {
    const priorRevision = sessionRevision.current;
    const loadedIds = sessionsRef.current.map((item) => item.id);
    const requestedRuns = runsBySessionRef.current;
    const { data, delta, appliedRevision } = await loadSessionCatalogRefresh({
      priorRevision,
      loadedIds,
      bootstrap: () =>
        window.mingshen.bootstrap({
          paged: true,
          selectedId: selectedSessionRef.current,
        }),
      getDelta: (after, ids) => window.mingshen.getSessionDelta(after, [...ids]),
    });
    setProviders(data.providers);
    mergeSessions(data.sessions);
    if (data.sessionCatalog) {
      if (delta) {
        if (delta.reset) {
          setSessions((current) => replaceWorkspaceCatalogPreservingChat(current, data.sessions));
          await loadAllChatSessions(true);
        } else {
          mergeSessions(delta.sessions);
          setSessions((items) => items.filter((item) => !delta.removed.includes(item.id)));
        }
      }
      if (appliedRevision !== null) sessionRevision.current = appliedRevision;
      setSessionGroups(data.sessionCatalog.groups);
    }
    if (data.chatGroups) setChatGroups(data.chatGroups);
    setAgentProfiles(data.agentProfiles);
    setExtensions(data.extensions);
    setMcpServers(data.mcpServers);
    setScheduledTasks(data.scheduledTasks);
    setContextsBySession((current) => {
      const next = { ...current };
      for (const state of data.contextStates)
        if (
          !next[state.sessionId] ||
          Date.parse(state.updatedAt) >= Date.parse(next[state.sessionId]?.updatedAt ?? "")
        )
          next[state.sessionId] = state;
      return next;
    });
    receiveApprovals(data.approvalState);
    receiveQuestions(data.questionState);
    updateRunsBySession((current) => {
      const ids = new Set([...loadedIds, ...data.sessions.map((session) => session.id)]);
      return mergeRunStateReceipt(current, requestedRuns, ids, data.sessionRuns);
    });
    return data;
  }, [receiveApprovals, receiveQuestions, loadAllChatSessions, mergeSessions, updateRunsBySession]);
  refreshTaskRef.current = refreshCatalog;

  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const refreshSettings = useCallback(async () => {
    await refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    let inFlight = false;
    const sync = async () => {
      if (inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const delta = await window.mingshen.getSessionDelta(
          sessionRevision.current,
          sessionsRef.current.map((item) => item.id),
        );
        if (delta.reset) {
          await refreshAll();
          return;
        }
        if (delta.revision !== sessionRevision.current) {
          sessionRevision.current = delta.revision;
          mergeSessions(delta.sessions);
          setSessions((items) => items.filter((item) => !delta.removed.includes(item.id)));
          setSessionGroups(await window.mingshen.listSessionGroups());
        }
      } catch {
        /* Focus refresh remains available when synchronization fails. */
      } finally {
        inFlight = false;
      }
    };
    const timer = setInterval(() => void sync(), 3000);
    const syncOnFocus = () => void sync();
    const syncWhenVisible = () => {
      if (document.visibilityState === "visible") void sync();
    };
    window.addEventListener("focus", syncOnFocus);
    document.addEventListener("visibilitychange", syncWhenVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", syncOnFocus);
      document.removeEventListener("visibilitychange", syncWhenVisible);
    };
  }, [refreshAll, mergeSessions]);
  useEffect(() => {
    let alive = true;
    if (selectedSessionId && !selectedSessionExists)
      void window.mingshen
        .getSession(selectedSessionId)
        .then(async (item) => {
          if (!alive) return;
          if (item && !item.archived) {
            const rows = [item];
            const seen = new Set([item.id]);
            let parentId = item.parentSessionId;
            while (parentId && !seen.has(parentId)) {
              seen.add(parentId);
              const parent = await window.mingshen.getSession(parentId);
              if (!parent || parent.archived) break;
              rows.push(parent);
              parentId = parent.parentSessionId;
            }
            if (alive) mergeSessions(rows);
          } else setSelectedSessionId(null);
        })
        .catch((error) => {
          if (alive) setBootError(errorMessage(error));
        });
    return () => {
      alive = false;
    };
  }, [mergeSessions, selectedSessionExists, selectedSessionId, setSelectedSessionId]);
  useEffect(() => {
    let inFlight = false;
    const sync = () => {
      if (inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      void syncPendingRequests()
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
        });
    };
    window.addEventListener("focus", sync);
    const timer = window.setInterval(sync, 3000);
    const syncWhenVisible = () => {
      if (document.visibilityState === "visible") sync();
    };
    document.addEventListener("visibilitychange", syncWhenVisible);
    return () => {
      window.removeEventListener("focus", sync);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", syncWhenVisible);
    };
  }, [syncPendingRequests]);

  useEffect(() => {
    if (selectedSessionId) void syncPendingRequests().catch(() => undefined);
  }, [selectedSessionId, syncPendingRequests]);

  useEffect(() => {
    let cancelled = false;
    void loadStartupTasks(
      { workspace: refreshAll, chats: loadAllChatSessions, groups: loadChatGroups },
      (step, state) => {
        if (!cancelled) setStartupProgress((current) => ({ ...current, [step]: state }));
      },
    )
      .catch((error: unknown) => {
        if (!cancelled) {
          setBootError(errorMessage(error));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [loadAllChatSessions, loadChatGroups, refreshAll]);

  useEffect(() => {
    if (loading || !selectedSessionId) return;
    let cancelled = false;
    let session = sessionsRef.current.find((item) => item.id === selectedSessionId) ?? null;
    void (async () => {
      try {
        session ??= await window.mingshen.getSession(selectedSessionId);
        if (!session || session.agentMode === "chat" || !session.workspacePath) return;
        const syncKey = session.id;
        let pending = startupProfileSyncs.current.get(syncKey);
        if (!pending) {
          pending = window.mingshen.syncAgentProfiles(session.id);
          startupProfileSyncs.current.set(syncKey, pending);
        }
        try {
          const profiles = await pending;
          if (!cancelled && selectedSessionId === session.id) setAgentProfiles(profiles);
        } finally {
          if (startupProfileSyncs.current.get(syncKey) === pending)
            startupProfileSyncs.current.delete(syncKey);
        }
      } catch {
        // Workspace profile discovery is optional and must not block the interface.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loading, selectedSessionId]);

  useEffect(() => {
    const workspaceSessions = sessions.filter(
      (session) => session.agentMode !== "chat" && !session.archived,
    );
    const currentWorkspaceSession = workspaceSessions.find(
      (session) => session.id === workbenchSessionId,
    );
    if (currentWorkspaceSession) {
      const mode = sessionAgentMode(currentWorkspaceSession);
      modeSessionIds.current[mode] = currentWorkspaceSession.id;
      if (agentMode === "chat" || mode === agentMode) return;
    }
    const next =
      agentMode === "chat"
        ? (workspaceSessions.find((session) => !session.parentSessionId) ?? null)
        : findAgentModeSession(sessions, agentMode, modeSessionIds.current[agentMode], null);
    setWorkbenchSessionId(next?.id ?? null);
  }, [agentMode, sessions, workbenchSessionId]);

  useEffect(() => {
    const activeChats = sessions.filter(
      (session) => session.agentMode === "chat" && !session.archived,
    );
    if (activeChats.some((session) => session.id === chatSessionId)) {
      if (chatSessionId) modeSessionIds.current.chat = chatSessionId;
      return;
    }
    const next = activeChats[0] ?? null;
    setChatSessionId(next?.id ?? null);
  }, [chatSessionId, sessions]);

  useEffect(() => {
    let cancelled = false;
    historyRequestGeneration.current += 1;
    historyQuestionGeneration.current += 1;
    historyQuestions.current = null;
    historyTarget.current = "latest";
    commitHistoryPage(null);
    setHistoryError(null);
    if (!selectedSessionId || !selectedSessionExists) {
      setHistoryLoading(false);
      return;
    }
    if (agentMode !== "chat" && selectedSessionAgentMode !== agentMode) {
      setHistoryLoading(false);
      return;
    }

    void loadHistoryForSession(selectedSessionId, {});
    const contextRequestGeneration = contextRequestGenerations.current.get(selectedSessionId) ?? 0;
    void Promise.all([
      window.mingshen.listSessionExtensions(selectedSessionId),
      window.mingshen.getContextUsage(selectedSessionId),
      agentMode === "chat"
        ? Promise.resolve([])
        : window.mingshen.listSessionBuiltinCapabilities(selectedSessionId),
    ])
      .then(([extensionIds, context, builtinCapabilities]) => {
        if (!cancelled) {
          setBootError(null);
          if (context && context.sessionId === selectedSessionId)
            setContextsBySession((current) => {
              if (
                (contextRequestGenerations.current.get(selectedSessionId) ?? 0) !==
                contextRequestGeneration
              )
                return current;
              const existing = current[context.sessionId];
              const next = latestContextUsage(existing, context);
              return next === existing ? current : { ...current, [context.sessionId]: next };
            });
          setSessionExtensionsBySession((current) => ({
            ...current,
            [selectedSessionId]: extensionIds,
          }));
          setSessionBuiltinCapabilitiesBySession((current) => ({
            ...current,
            [selectedSessionId]: builtinCapabilities,
          }));
        }
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        const message = errorMessage(error);
        if (message.includes("会话不存在")) {
          void refreshAll().then((data) => {
            if (!cancelled) {
              const next =
                data.sessions.find(
                  (session) =>
                    !session.archived &&
                    (agentMode === "chat"
                      ? session.agentMode === "chat"
                      : session.agentMode !== "chat"),
                )?.id ?? null;
              void selectSession(next);
              commitHistoryPage(null);
              setBootError(null);
            }
          });
          return;
        }
        setBootError(message);
      });

    return () => {
      cancelled = true;
      historyRequestGeneration.current += 1;
      historyQuestionGeneration.current += 1;
    };
  }, [
    agentMode,
    commitHistoryPage,
    loadHistoryForSession,
    refreshAll,
    selectSession,
    selectedSessionAgentMode,
    selectedSessionExists,
    selectedSessionId,
  ]);

  useEffect(() => {
    const unsubscribe = window.mingshen.onRuntimeEvent((event: ChatStreamEvent) => {
      if (event.type === "composer_draft_consumed") {
        void composerDrafts.accepted(event.sessionId, event.revision).catch(() => undefined);
        return;
      }
      if (event.type === "queued_prompts_updated") {
        scheduleQueuedPromptsRefresh(event.sessionId);
        return;
      }
      if (event.type === "context_updated") {
        setContextsBySession((current) => {
          const existing = current[event.context.sessionId];
          const next = latestContextUsage(existing, event.context);
          return next === existing ? current : { ...current, [event.context.sessionId]: next };
        });
        return;
      }
      if (event.type === "session_updated") {
        setSessions((current) =>
          current.some((session) => session.id === event.session.id)
            ? current.map((session) => (session.id === event.session.id ? event.session : session))
            : [event.session, ...current],
        );
        scheduleQueuedPromptsRefresh(event.session.id);
        return;
      }
      if (event.type === "runtime_run_updated") {
        const previous = runsBySessionRef.current[event.sessionId];
        const active = isActiveRuntimeRunStatus(event.run.status);
        const sameRun = previous?.runId === event.run.runId;
        if (sameRun && previous && !isActiveRuntimeRunStatus(previous.status)) return;
        const startedAt = event.run.startedAt ?? event.run.createdAt;
        if (previous && !sameRun && Date.parse(startedAt) < Date.parse(previous.startedAt)) return;
        observeRun(event.sessionId, event.run.runId, active);
        updateRunsBySession((current) => ({
          ...current,
          [event.sessionId]: {
            sessionId: event.sessionId,
            runId: event.run.runId,
            startedAt,
            completedAt: event.run.completedAt,
            status: event.run.status,
          },
        }));
        updateModeStartLock(event.sessionId, active);
        updateModePreparationLock(
          event.sessionId,
          event.run.status === "accepted" || event.run.status === "preparing",
        );
        if (!active) {
          liveStore.finish(event.sessionId, event.run.runId);
          void syncPendingRequests().catch(() => undefined);
          scheduleQueuedPromptsRefresh(event.sessionId);
        }
        return;
      }

      if (event.type === "verification_updated") {
        setVerificationActivitiesByRun((current) =>
          mergeVerificationActivity(current, event.sessionId, event.runId, event.verification),
        );
        return;
      }

      if (event.type === "session_removed") {
        liveStore.forget(event.sessionId);
        pendingSubmissionKeys.current.forgetSession(event.sessionId);
        queuedPromptLoadVersionsRef.current.set(
          event.sessionId,
          (queuedPromptLoadVersionsRef.current.get(event.sessionId) ?? 0) + 1,
        );
        composerDrafts.forget([event.sessionId]);
        const queuedRefreshTimer = queuedPromptRefreshTimersRef.current.get(event.sessionId);
        if (queuedRefreshTimer) {
          clearTimeout(queuedRefreshTimer);
          queuedPromptRefreshTimersRef.current.delete(event.sessionId);
        }
        updateModeStartLock(event.sessionId, false);
        updateModePreparationLock(event.sessionId, false);
        setWorkbenchSessionId((current) => (current === event.sessionId ? null : current));
        setChatSessionId((current) => (current === event.sessionId ? null : current));
        setContextsBySession((current) => {
          const next = { ...current };
          delete next[event.sessionId];
          return next;
        });
        setQueuedPromptsBySession((current) => {
          const next = { ...current };
          delete next[event.sessionId];
          return next;
        });
        setSessions((current) => current.filter((session) => session.id !== event.sessionId));
        updateRunsBySession((current) => {
          const next = { ...current };
          delete next[event.sessionId];
          return next;
        });
        forgetSessionActivities(event.sessionId);
        setVerificationActivitiesByRun((current) =>
          forgetVerificationSession(current, event.sessionId),
        );
        return;
      }

      if (event.type === "usage") {
        setUsageBySession((current) => ({
          ...current,
          [event.sessionId]: {
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            totalTokens: event.totalTokens,
          },
        }));
        return;
      }

      if (event.type === "run_started") {
        const previous = runsBySessionRef.current[event.sessionId];
        if (previous && previous.runId !== event.runId && isActiveRuntimeRunStatus(previous.status))
          return;
        if (previous?.runId === event.runId && !isActiveRuntimeRunStatus(previous.status)) return;
        updateModeStartLock(event.sessionId, true);
        updateModePreparationLock(event.sessionId, false);
        scheduleQueuedPromptsRefresh(event.sessionId);
        updateRunsBySession((current) => ({
          ...current,
          [event.sessionId]: {
            sessionId: event.sessionId,
            runId: event.runId,
            startedAt: new Date().toISOString(),
            completedAt: null,
            status: "running",
          },
        }));
        clearSessionActivities(event.sessionId);
        if (event.kind === "compaction") return;
        liveStore.start(event.sessionId, event.runId);
        return;
      }

      if (event.type === "activity") {
        receiveActivity(event.activity);
        return;
      }

      if (event.type === "conversation_rewound") {
        contextRequestGenerations.current.set(
          event.sessionId,
          (contextRequestGenerations.current.get(event.sessionId) ?? 0) + 1,
        );
        setContextsBySession((current) => {
          const next = { ...current };
          delete next[event.sessionId];
          return next;
        });
        setSessions((current) =>
          current.map((session) => (session.id === event.session.id ? event.session : session)),
        );
        if (event.sessionId === selectedSessionRef.current) {
          historyRequestGeneration.current += 1;
          historyQuestionGeneration.current += 1;
          historyQuestions.current = null;
          commitHistoryPage(null);
          void loadHistoryForSession(event.sessionId, {});
        }
        updateRunsBySession((current) => {
          const next = { ...current };
          delete next[event.sessionId];
          return next;
        });
        liveStore.forget(event.sessionId);
        forgetSessionActivities(event.sessionId);
        setVerificationActivitiesByRun((current) =>
          forgetVerificationSession(current, event.sessionId),
        );
        void syncPendingRequests().catch(() => undefined);
        return;
      }

      if (event.type === "browser_open_requested") {
        setBrowserRequest({
          sessionId: event.sessionId,
          provider: event.provider,
          url: event.url,
          requestKey: Date.now(),
        });
        setWorkspaceOpen(true);
        return;
      }

      if (event.type === "approval_required") {
        void syncPendingRequests().catch(() => undefined);
        return;
      }

      if (event.type === "approval_state") {
        receiveApprovals(event.state);
        return;
      }

      if (event.type === "question_resolved") {
        void syncPendingRequests().catch(() => undefined);
        return;
      }

      if (event.type === "question_state") {
        receiveQuestions(event.state);
        return;
      }

      if (event.type === "question_required") {
        void syncPendingRequests().catch(() => undefined);
        return;
      }

      if (event.type === "user_message" || event.type === "assistant_message") {
        if (event.sessionId === selectedSessionRef.current) {
          historyEventGeneration.current += 1;
          if (event.type === "user_message") void refreshHistoryQuestions(event.sessionId);
          const page = historyPageRef.current;
          if (!page || (page.lastSeq != null && event.message.seq <= page.lastSeq)) {
            void loadHistoryForSession(event.sessionId, {});
          } else if (historyTarget.current === "latest") {
            if (page.hasLater) void loadHistoryForSession(event.sessionId, {});
            else if (page.lastSeq !== null && event.message.seq > page.lastSeq + 1)
              void loadHistoryForSession(event.sessionId, { afterSeq: page.lastSeq });
            else commitHistoryPage(appendHistoryEvent(page, event.message));
          } else if (page && !page.hasLater) {
            commitHistoryPage({ ...page, hasLater: true });
          }
        }
        if (event.type === "assistant_message") {
          liveStore.reset(event.sessionId, event.runId);
        }
        return;
      }

      if (event.type === "model_attempt_reset") {
        liveStore.reset(event.sessionId, event.runId);
        return;
      }

      if (event.type === "assistant_delta" || event.type === "reasoning_delta") {
        const run = runsBySessionRef.current[event.sessionId];
        if (run?.runId !== event.runId || !isActiveRuntimeRunStatus(run.status)) return;
        liveStore.start(event.sessionId, event.runId);
        liveStore.append(
          event.sessionId,
          event.runId,
          event.type === "assistant_delta" ? "text" : "reasoning",
          event.text,
        );
        return;
      }

      if (
        event.type === "run_interrupted" ||
        event.type === "run_completed" ||
        event.type === "run_failed"
      ) {
        observeRun(event.sessionId, event.runId, false);
        const previous = runsBySessionRef.current[event.sessionId];
        if (!previous || previous.runId !== event.runId) return;
        updateModeStartLock(event.sessionId, false);
        updateModePreparationLock(event.sessionId, false);
        updateRunsBySession((current) => ({
          ...current,
          [event.sessionId]: {
            ...previous,
            completedAt: new Date().toISOString(),
            status:
              event.type === "run_completed"
                ? "completed"
                : event.type === "run_failed"
                  ? "failed"
                  : "interrupted",
          },
        }));
        liveStore.finish(event.sessionId, event.runId);
        void syncPendingRequests().catch(() => undefined);
        scheduleQueuedPromptsRefresh(event.sessionId);
      }
    });

    return unsubscribe;
  }, [
    clearSessionActivities,
    forgetSessionActivities,
    liveStore,
    observeRun,
    receiveActivity,
    receiveApprovals,
    receiveQuestions,
    commitHistoryPage,
    loadHistoryForSession,
    refreshHistoryQuestions,
    scheduleQueuedPromptsRefresh,
    syncPendingRequests,
    setWorkspaceOpen,
    updateModePreparationLock,
    updateModeStartLock,
    updateRunsBySession,
  ]);

  const selectedRunState = selectedSessionId ? (runsBySession[selectedSessionId] ?? null) : null;
  const selectedLiveRun = selectedSessionId ? (liveBySession[selectedSessionId] ?? null) : null;
  const selectedVerificationActivities = verificationActivitiesForRun(
    verificationActivitiesByRun,
    selectedSessionId,
    selectedRunState?.runId ?? selectedLiveRun?.runId ?? null,
  );
  useEffect(() => {
    if (!selectedSessionId || selectedRunState) return;
    const sessionId = selectedSessionId;
    const requestedRuns = runsBySessionRef.current;
    let active = true;
    void window.mingshen
      .getSessionRunState(sessionId)
      .then((run) => {
        if (
          !active ||
          selectedSessionRef.current !== sessionId ||
          !run ||
          run.sessionId !== sessionId
        )
          return;
        updateRunsBySession((current) =>
          mergeSelectedSessionRunReceipt(current, requestedRuns, sessionId, run),
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [selectedRunState, selectedSessionId, updateRunsBySession]);
  const selectedRuntimeActive =
    isActiveRuntimeRunStatus(selectedRunState?.status) || Boolean(selectedLiveRun);
  const backdropIdle = useMemo(
    () =>
      !settingsOpen &&
      !newSessionOpen &&
      !confirmOpen &&
      !modePreparationSessionIds.size &&
      !modeStartLockSessionIds.size &&
      !Object.values(liveBySession).some(Boolean) &&
      !Object.values(approvalsBySession).some(Boolean) &&
      !Object.values(questionsBySession).some(Boolean) &&
      !hasBusyWorkbenchSession(sessions, runsBySession),
    [
      settingsOpen,
      newSessionOpen,
      confirmOpen,
      modePreparationSessionIds,
      modeStartLockSessionIds,
      liveBySession,
      approvalsBySession,
      questionsBySession,
      runsBySession,
      sessions,
    ],
  );
  const ambientStyle =
    (activeStyle === "simple" || activeStyle === "orbit") &&
    backdropIdle &&
    layoutReady &&
    preferences.motion !== "off" &&
    !(optical && preferences.orbitStaticBackground)
      ? activeStyle
      : undefined;
  const visualRunState = getVisualRunState({
    question: Boolean(selectedSessionId && questionsBySession[selectedSessionId]),
    active: selectedRuntimeActive,
    runStatus: selectedRunState?.status,
    sessionStatus: selectedSession?.status,
  });
  const visualRunLabel =
    visualRunState === "question"
      ? tr("等待回答")
      : visualRunState === "approval"
        ? tr("等待批准")
        : visualRunState === "running"
          ? tr("运行中")
          : visualRunState === "error"
            ? tr("失败")
            : visualRunState === "blocked"
              ? tr("策略阻止")
              : visualRunState === "interrupted"
                ? tr("已中断")
                : visualRunState === "completed"
                  ? tr("已完成")
                  : tr("就绪");
  const selectedProvider = providers.find(
    (provider) => provider.id === selectedSession?.providerId,
  );
  const workspaceSession = sessions.find((session) => session.id === workbenchSessionId) ?? null;
  const sessionTaskRunning = (session: SessionView | null): boolean =>
    Boolean(
      session &&
        (session.status === "running" ||
          session.status === "waiting_approval" ||
          approvalsBySession[session.id] ||
          questionsBySession[session.id] ||
          liveBySession[session.id] ||
          isActiveRuntimeRunStatus(runsBySession[session.id]?.status) ||
          modeStartLockSessionIds.has(session.id) ||
          modePreparationSessionIds.has(session.id)),
    );
  const activeTaskRunning = sessionTaskRunning(selectedSession);
  const hasConfiguredModel = providers.some((provider) => provider.models.length > 0);
  const openProviderSettings = () => {
    setSettingsSection("providers");
    setSettingsOpen(true);
  };
  const connectionCount = providers.filter((provider) => provider.keys.length > 0).length;

  useEffect(() => {
    if (browserRequest && browserRequest.sessionId !== selectedSessionId) {
      setBrowserRequest(null);
    }
    setFileRequest(null);
  }, [browserRequest, selectedSessionId]);

  const createSessionFromDialog = (session: SessionView, select = true) => {
    mergeSessions([session]);
    if (!select) return;
    if (applySessionSelection(session)) commitHistoryPage(null);
    setNewSessionOpen(false);
    setNewSessionWorkspace(null);
  };

  const appendComposerDraft = async (text: string, sessionId = selectedSessionId) => {
    if (!sessionId) throw new Error(tr("请先选择会话。"));
    await draftHandoff.current.append(sessionId, text);
    if (selectedSessionRef.current !== sessionId) return;
    setSurface("conversation");
    requestAnimationFrame(() =>
      document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus(),
    );
  };

  const applyCreativeTemplate = async (prompt: string) => {
    const workstation = document.querySelector<HTMLElement>(".creative-workstation");
    const initialContext = creativeContextRef.current;
    let target = workspaceSession;
    const isCurrent = () => {
      const current = creativeContextRef.current;
      return (
        workstation?.isConnected &&
        (current.selectedSessionId === initialContext.selectedSessionId ||
          (initialContext.selectedSessionId === null &&
            current.selectedSessionId === target?.id)) &&
        (current.workbenchSessionId === initialContext.workbenchSessionId ||
          (initialContext.workbenchSessionId === null && current.workbenchSessionId === target?.id))
      );
    };
    const navigationError = () =>
      new Error(
        locale === "en"
          ? "Save or cancel the edited plan before opening this conversation."
          : "请先保存或取消正在编辑的计划，再打开此会话。",
      );
    const changedContextError = () =>
      new Error(
        locale === "en"
          ? "The workspace or view changed before the work request could be saved."
          : "工作区或页面已变化，工作请求尚未保存。",
      );
    try {
      if (!allowPlanNavigation(target?.id ?? null)) throw navigationError();
      if (target && sessionAgentMode(target) !== "work") {
        if (sessionTaskRunning(target))
          throw new Error(
            locale === "en"
              ? "Wait for this task to finish before switching to WorkAgent."
              : "请等待当前任务结束，再切换到 WorkAgent 使用模板。",
          );
        const profile = agentProfiles.find(
          (profile) =>
            profile.enabled &&
            profile.id === target?.agentProfileId &&
            profileSupportsAgentMode(profile, "work"),
        );
        if (!profile)
          throw new Error(
            locale === "en"
              ? "The current Agent profile does not support WorkAgent. Choose an appropriate profile in the conversation before handing off the template."
              : "当前 Agent 配置不适用于 WorkAgent。请先在对话中选择适用配置，再交接模板。",
          );
        target = await window.mingshen.updateSession({
          sessionId: target.id,
          agentMode: "work",
          agentProfileId: profile.id,
        });
        mergeSessions([target]);
        if (!isCurrent()) throw changedContextError();
      }
      if (!target) {
        const path = await window.mingshen.chooseWorkspace();
        if (!isCurrent()) throw changedContextError();
        if (!path)
          throw new Error(
            locale === "en" ? "Workspace selection was cancelled." : "已取消选择工作目录。",
          );
        target = await window.mingshen.createSessionInWorkspace(path, "work");
        mergeSessions([target]);
        if (!isCurrent()) throw changedContextError();
      }
      if (!allowPlanNavigation(target.id)) throw navigationError();
      await draftHandoff.current.append(target.id, prompt);
      let verifiedTarget: SessionView | null;
      try {
        verifiedTarget = await window.mingshen.getSession(target.id);
      } catch (cause) {
        draftHandoff.current.rememberUnconfirmed(target.id, prompt);
        throw new Error(
          locale === "en"
            ? `Could not verify the target session. The request may already be saved; check its composer before retrying. ${errorMessage(cause)}`
            : `无法确认目标会话。工作请求可能已保存，请先检查输入框再重试。${errorMessage(cause)}`,
        );
      }
      if (!verifiedTarget)
        throw new Error(
          locale === "en"
            ? "The target session was removed before the handoff could be confirmed."
            : "目标会话已被删除，无法确认交接。",
        );
      if (
        !isCurrent() ||
        verifiedTarget.archived ||
        sessionAgentMode(verifiedTarget) !== "work" ||
        verifiedTarget.workspacePath !== target.workspacePath ||
        !applySessionSelection(verifiedTarget)
      ) {
        setSurfaceError(
          locale === "en"
            ? "The work request was saved in the target session's composer; the current view was not changed."
            : "工作请求已保存到目标会话的输入框，当前页面未切换。",
        );
        return;
      }
      requestAnimationFrame(() =>
        document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus(),
      );
    } catch (cause) {
      if (!workstation?.isConnected)
        setSurfaceError(
          locale === "en"
            ? `Could not hand off the work request: ${errorMessage(cause)}`
            : `无法交给 WorkAgent：${errorMessage(cause)}`,
        );
      throw cause;
    }
  };

  const openSurface = (next: AppSurface, dashboardView: "usage" | "scheduler" = "usage") => {
    if (next !== "conversation" && !allowPlanNavigation(null)) return;
    sessionSelectionSequence.current.begin();
    setSurfaceError("");
    if (next === "image-studio") setImageStudioVisited(true);
    if (next === "dashboard") setDashboardEntry(dashboardView);
    setSurface(next);
  };

  const paletteCommand = (commandId: string) => {
    if (commandId === "workstation") return openSurface("workstation");
    if (commandId === "image-studio") return openSurface("image-studio");
    if (commandId === "dashboard") return openSurface("dashboard");
    if (commandId === "changelog") return openAppChangelog();
    if (commandId === "settings") return setSettingsOpen(true);
    if (commandId === "new-session") {
      if (agentMode === "chat") void createChatSession(selectedSession?.chatGroupId ?? null);
      else openNewSession(currentWorkspace);
      return;
    }
    if (commandId === "terminal" || commandId === "files" || commandId === "review") {
      setSurface("conversation");
      openWorkspaceTab(commandId);
      return;
    }
    const text = commandId.startsWith("custom:") ? `/${commandId.slice(7)} ` : `/${commandId} `;
    void appendComposerDraft(text).catch((cause) => setSurfaceError(errorMessage(cause)));
  };

  const openNewSession = (workspacePath: string | null) => {
    if (!allowPlanNavigation(null)) return;
    if (!hasConfiguredModel) return openProviderSettings();
    newSessionSelection.current = sessionSelectionSequence.current.begin();
    setNewSessionWorkspace(workspacePath);
    setNewSessionOpen(true);
  };

  const changeAgentMode = (next: AgentMode) => {
    if (next === agentMode || chatBatchBusyRef.current) return;
    const target = findAgentModeSession(
      sessionsRef.current,
      next,
      next === "chat"
        ? (chatSessionId ?? modeSessionIds.current.chat)
        : modeSessionIds.current[next],
      currentWorkspace,
    );
    if (!allowSessionNavigation(target?.id ?? null, target, surface !== "conversation")) return;
    sessionSelectionSequence.current.begin();
    if (selectedSession)
      modeSessionIds.current[sessionAgentMode(selectedSession)] = selectedSession.id;
    setNewSessionOpen(false);
    setNewSessionWorkspace(null);
    setSurface("conversation");
    if (next === "chat") {
      setChatSessionId(target?.id ?? null);
      if (!target) void loadAllChatSessions().catch(() => undefined);
    } else {
      setWorkbenchSessionId(target?.id ?? null);
    }
    setAgentMode(next);
  };

  const createWorkspaceSession = async (workspacePath: string | null) => {
    if (!allowPlanNavigation(null)) return;
    if (creatingWorkspaceSessionRef.current) return;
    const isCurrentSelection = sessionSelectionSequence.current.begin();
    creatingWorkspaceSessionRef.current = true;
    setCreatingWorkspaceSession(true);
    setWorkspaceSessionError("");
    try {
      const session = await window.mingshen.createSessionInWorkspace(
        workspacePath,
        agentMode === "work" ? "work" : "code",
      );
      const select = isCurrentSelection();
      if (select) setSearch("");
      createSessionFromDialog(session, select);
    } catch (error) {
      setWorkspaceSessionError(errorMessage(error));
    } finally {
      creatingWorkspaceSessionRef.current = false;
      setCreatingWorkspaceSession(false);
    }
  };

  const patchSession = async (input: SessionUpdateInput): Promise<SessionView> => {
    if (input.archived) {
      const ancestors = new Set<string>();
      let ancestorId = workbenchSessionId;
      while (ancestorId && !ancestors.has(ancestorId)) {
        ancestors.add(ancestorId);
        ancestorId =
          sessionsRef.current.find((session) => session.id === ancestorId)?.parentSessionId ?? null;
      }
      if (ancestors.has(input.sessionId) && !allowPlanNavigation(null)) {
        throw new Error(tr("请先保存或取消计划编辑，再切换会话或 ChatAgent。"));
      }
    }
    const updated = await window.mingshen.updateSession(input);
    setSessions((current) =>
      current.map((session) => (session.id === updated.id ? updated : session)),
    );
    if (input.archived !== undefined) await refreshAll();
    return updated;
  };

  const removeSessionCascade = async (sessionId: string) => {
    await window.mingshen.removeSession(sessionId);
    const removed = new Set([sessionId]);
    let previousSize = 0;
    while (previousSize !== removed.size) {
      previousSize = removed.size;
      for (const item of sessionsRef.current) {
        if (item.parentSessionId && removed.has(item.parentSessionId)) removed.add(item.id);
      }
    }
    composerDrafts.forget([...removed]);
    draftHandoff.current.forget([...removed]);
    setSessions((current) => current.filter((item) => !removed.has(item.id)));
    if (workbenchSessionId && removed.has(workbenchSessionId)) setWorkbenchSessionId(null);
    if (chatSessionId && removed.has(chatSessionId)) setChatSessionId(null);
    await refreshAll();
  };

  const finishChatBatch = async (action: SessionBatchAction, result: SessionBatchResult) => {
    const removed = new Set(result.removedIds);
    if (removed.size) {
      composerDrafts.forget([...removed]);
      draftHandoff.current.forget([...removed]);
      for (const id of removed) {
        pendingSubmissionKeys.current.forgetSession(id);
        queuedPromptLoadVersionsRef.current.set(
          id,
          (queuedPromptLoadVersionsRef.current.get(id) ?? 0) + 1,
        );
        const timer = queuedPromptRefreshTimersRef.current.get(id);
        if (timer) clearTimeout(timer);
        queuedPromptRefreshTimersRef.current.delete(id);
        updateModeStartLock(id, false);
        updateModePreparationLock(id, false);
      }
      const withoutRemoved = <T,>(current: Record<string, T>): Record<string, T> =>
        Object.fromEntries(Object.entries(current).filter(([id]) => !removed.has(id)));
      setContextsBySession(withoutRemoved);
      setQueuedPromptsBySession(withoutRemoved);
      updateRunsBySession(withoutRemoved);
      commitActivities(withoutRemoved(activitiesBySessionRef.current));
      setWorkbenchSessionId((current) => (current && removed.has(current) ? null : current));
    }
    const archived = action === "archive" ? new Set(result.succeeded) : new Set<string>();
    setChatSessionId((current) =>
      current && (removed.has(current) || archived.has(current)) ? null : current,
    );
    setSessions((current) => applyChatBatchResult(current, action, result));
    try {
      await refreshAll();
    } finally {
      await loadAllChatSessions(true);
    }
  };

  const createChatGroup = async (name: string) => {
    await window.mingshen.createChatGroup(name);
    await loadChatGroups();
  };

  const renameChatGroup = async (groupId: string, name: string) => {
    await window.mingshen.renameChatGroup(groupId, name);
    await loadChatGroups();
  };

  const removeChatGroup = async (groupId: string) => {
    await window.mingshen.removeChatGroup(groupId);
    setChatGroups((current) => current.filter((group) => group.id !== groupId));
    setSessions((current) =>
      current.map((session) =>
        session.chatGroupId === groupId ? { ...session, chatGroupId: null } : session,
      ),
    );
  };

  const createChatSession = async (groupId: string | null = null) => {
    if (!allowPlanNavigation(null) || creatingChatSessionRef.current) return;
    if (!hasConfiguredModel) return openProviderSettings();
    const isCurrentSelection = sessionSelectionSequence.current.begin();
    creatingChatSessionRef.current = true;
    setCreatingChatSession(true);
    setChatSessionError("");
    try {
      const session = await window.mingshen.createChatSessionInGroup(groupId);
      const select = isCurrentSelection();
      createSessionFromDialog(session, select);
      if (select && chatSidebarDrawer) setChatSidebarOpen(false);
    } catch (error) {
      setChatSessionError(errorMessage(error));
      setChatSidebarOpen(true);
    } finally {
      creatingChatSessionRef.current = false;
      setCreatingChatSession(false);
    }
  };

  const sendMessage = async (
    text: string,
    attachments: ChatAttachmentInput[],
    draftRevision: string,
    turnOptions?: ChatTurnOptions,
    goalId?: string,
  ) => {
    const sessionId = selectedSessionId;
    if (!sessionId) {
      throw new Error(tr("\u8BF7\u5148\u9009\u62E9\u4F1A\u8BDD\u3002"));
    }
    const identity = {
      sessionId,
      draftRevision,
      temporaryInstruction: turnOptions?.temporaryInstruction,
      goalId,
    };
    const idempotencyKey = pendingSubmissionKeys.current.acquire(identity);
    beginSubmission(sessionId, idempotencyKey);
    updateModeStartLock(sessionId, true);
    let admittedRunId: string | undefined;
    try {
      const result = await window.mingshen.sendChat({
        sessionId,
        text,
        attachments,
        draftRevision,
        idempotencyKey,
        ...(turnOptions?.temporaryInstruction
          ? { temporaryInstruction: turnOptions.temporaryInstruction }
          : {}),
        ...(goalId ? { goalId } : {}),
      });
      admittedRunId = result.runId;
      pendingSubmissionKeys.current.release(identity);
    } catch (error) {
      updateModeStartLock(sessionId, false);
      throw error;
    } finally {
      endSubmission(sessionId, idempotencyKey, admittedRunId);
    }
  };

  const forkSession = async (sessionId: string) => {
    const forked = await window.mingshen.forkSession(sessionId);
    await refreshAll();
    setSearch("");
    await selectSession(forked.id);
  };

  const stopRun = requestStop;

  const compactSession = async (sessionId: string) => {
    updateModeStartLock(sessionId, true);
    try {
      return await window.mingshen.compactChat(sessionId);
    } catch (error) {
      updateModeStartLock(sessionId, false);
      throw error;
    }
  };

  const rewriteMessage = useCallback(
    async (messageId: string, text: string) => {
      if (!selectedSessionId) {
        throw new Error(tr("\u8BF7\u5148\u9009\u62E9\u4F1A\u8BDD\u3002"));
      }
      if (historyPageRef.current?.truncatedMessageIds.includes(messageId)) {
        throw new Error(tr("这条消息仅显示部分内容，不能编辑或重新发送。"));
      }
      updateModeStartLock(selectedSessionId, true);
      const identity = {
        sessionId: selectedSessionId,
        draftRevision: `rewrite:${messageId}`,
        rewriteMessageId: messageId,
        rewriteText: text,
      };
      const requestedRuns = runsBySessionRef.current;
      const idempotencyKey = pendingSubmissionKeys.current.acquire(identity);
      beginSubmission(selectedSessionId, idempotencyKey);
      let admittedRunId: string | undefined;
      try {
        const result = await window.mingshen.rewriteAndSendChat({
          sessionId: selectedSessionId,
          messageId,
          text,
          idempotencyKey,
        });
        admittedRunId = result.runId;
        pendingSubmissionKeys.current.release(identity);
        const receipt = await window.mingshen
          .getSessionRunState(selectedSessionId)
          .catch(() => null);
        if (receipt && selectedSessionRef.current === selectedSessionId) {
          const merged = mergeSelectedSessionRunReceipt(
            runsBySessionRef.current,
            requestedRuns,
            selectedSessionId,
            receipt,
          );
          updateRunsBySession(() => merged);
          updateModeStartLock(
            selectedSessionId,
            Boolean(
              merged[selectedSessionId] &&
                isActiveRuntimeRunStatus(merged[selectedSessionId].status),
            ),
          );
        }
      } catch (error) {
        updateModeStartLock(selectedSessionId, false);
        throw error;
      } finally {
        endSubmission(selectedSessionId, idempotencyKey, admittedRunId);
      }
    },
    [selectedSessionId, updateModeStartLock, beginSubmission, endSubmission, updateRunsBySession],
  );

  const openWorkspaceFromConversation = useCallback(() => {
    setWorkspaceTabRequest((current) => ({
      tab: "review",
      requestKey: (current?.requestKey ?? 0) + 1,
    }));
    setWorkspaceOpen(true);
  }, [setWorkspaceOpen]);
  const openPlanFromConversation = useCallback(() => {
    if (!selectedSessionId) return;
    setWorkspaceTabRequest((current) => ({
      tab: "tasks",
      requestKey: (current?.requestKey ?? 0) + 1,
    }));
    setTaskViewRequest((current) => ({
      sessionId: selectedSessionId,
      tab: "plan",
      requestKey: (current?.requestKey ?? 0) + 1,
    }));
    setWorkspaceOpen(true);
  }, [selectedSessionId, setWorkspaceOpen]);
  const openFileFromConversation = useCallback(
    (path: string) => {
      setFileRequest({ path, requestKey: Date.now() });
      setWorkspaceOpen(true);
    },
    [setWorkspaceOpen],
  );

  const changeLayout = (mode: WorkbenchLayout) => {
    setLayout({
      mode,
      inspectorOpen: mode !== "chat",
      ...(mode !== "chat" && sidebarDrawer ? { sidebarOpen: false } : {}),
    });
    if (mode === "agents") {
      setWorkspaceTabRequest((current) => ({
        tab: "tasks",
        requestKey: (current?.requestKey ?? 0) + 1,
      }));
      setTaskViewRequest((current) => ({
        sessionId: selectedSessionId,
        tab: "agents",
        requestKey: (current?.requestKey ?? 0) + 1,
      }));
    }
  };
  const openWorkspaceTab = (tab: WorkspaceTabRequest["tab"]) => {
    setWorkspaceTabRequest((current) => ({
      tab,
      requestKey: (current?.requestKey ?? 0) + 1,
    }));
    setLayout({
      mode: "code",
      inspectorOpen: true,
      ...(sidebarDrawer ? { sidebarOpen: false } : {}),
    });
  };
  const workspaceName =
    currentWorkspace?.split(/[\\/]/).filter(Boolean).at(-1) ??
    (locale === "en" ? "No workspace" : "未选择工作目录");

  const toggleSessionExtension = async (extensionId: string, enabled: boolean) => {
    if (!selectedSessionId) {
      throw new Error(tr("\u8BF7\u5148\u9009\u62E9\u4F1A\u8BDD\u3002"));
    }
    await window.mingshen.setSessionExtension(selectedSessionId, extensionId, enabled);
    setSessionExtensionsBySession((current) => {
      const existing = new Set(current[selectedSessionId] ?? []);
      if (enabled) {
        existing.add(extensionId);
      } else {
        existing.delete(extensionId);
      }
      return { ...current, [selectedSessionId]: [...existing] };
    });
  };

  const toggleSessionBuiltinCapability = async (capabilityId: string, selected: boolean) => {
    if (!selectedSessionId) {
      throw new Error(tr("\u8BF7\u5148\u9009\u62E9\u4F1A\u8BDD\u3002"));
    }
    await window.mingshen.setSessionBuiltinCapability(selectedSessionId, capabilityId, selected);
    setSessionBuiltinCapabilitiesBySession((current) => ({
      ...current,
      [selectedSessionId]: (current[selectedSessionId] ?? []).map((capability) =>
        capability.id === capabilityId ? { ...capability, selected } : capability,
      ),
    }));
  };

  const requireSelectedWorkspaceSession = (): string => {
    if (!selectedSessionId) throw new Error(tr("请先选择会话。"));
    if (selectedSession?.parentSessionId) {
      throw new Error(tr("SubAgent 不支持运行队列。"));
    }
    return selectedSessionId;
  };

  const addQueuedPromptForCurrentSession = async (
    text: string,
    attachments: ChatAttachmentInput[],
    turnOptions?: ChatTurnOptions,
  ): Promise<QueuedPromptView> => {
    const sessionId = requireSelectedWorkspaceSession();
    const item = await window.mingshen.addQueuedPrompt({
      sessionId,
      text,
      attachments,
      ...(turnOptions?.temporaryInstruction
        ? { temporaryInstruction: turnOptions.temporaryInstruction }
        : {}),
    });
    await loadQueuedPrompts(sessionId);
    return item;
  };

  const updateQueuedPromptForCurrentSession = async (
    itemId: string,
    text: string,
  ): Promise<QueuedPromptView> => {
    const sessionId = requireSelectedWorkspaceSession();
    const item = await window.mingshen.updateQueuedPrompt({ sessionId, itemId, text });
    await loadQueuedPrompts(sessionId);
    return item;
  };

  const replaceQueuedPromptAttachmentsForCurrentSession = async (
    itemId: string,
    text: string,
    attachments: ChatAttachmentInput[],
  ): Promise<QueuedPromptView> => {
    const sessionId = requireSelectedWorkspaceSession();
    const item = await window.mingshen.updateQueuedPrompt({
      sessionId,
      itemId,
      text,
      attachments,
    });
    await loadQueuedPrompts(sessionId);
    return item;
  };

  const beginQueuedPromptEditForCurrentSession = async (itemId: string): Promise<string> => {
    const sessionId = requireSelectedWorkspaceSession();
    return await window.mingshen.beginQueuedPromptEdit(sessionId, itemId);
  };

  const endQueuedPromptEditForCurrentSession = async (
    editId: string,
    abandon?: boolean,
  ): Promise<void> => {
    const sessionId = requireSelectedWorkspaceSession();
    await window.mingshen.endQueuedPromptEdit(sessionId, editId, abandon);
    scheduleQueuedPromptsRefresh(sessionId);
  };

  const removeQueuedPromptForCurrentSession = async (itemId: string): Promise<void> => {
    const sessionId = requireSelectedWorkspaceSession();
    await window.mingshen.removeQueuedPrompt(sessionId, itemId);
    await loadQueuedPrompts(sessionId);
  };

  const resumeQueuedPromptForCurrentSession = async (
    itemId: string,
  ): Promise<QueuedPromptContinueResult> => {
    const sessionId = requireSelectedWorkspaceSession();
    const result = await window.mingshen.continueQueuedPrompt(sessionId, itemId);
    await loadQueuedPrompts(sessionId);
    return result;
  };

  const importExtensions = async (): Promise<ExtensionImportResult | null> => {
    const directory = await window.mingshen.chooseExtensionDirectory();
    if (!directory) {
      return null;
    }
    const result = await window.mingshen.importExtensions(directory);
    await refreshAll();
    return result;
  };

  if (loading) {
    return <StartupLoader progress={startupProgress} />;
  }

  if (bootError && providers.length === 0) {
    return (
      <div className="app-loading app-loading--error">
        <h1>{tr("\u65E0\u6CD5\u542F\u52A8\u5DE5\u4F5C\u533A")}</h1>
        <p>{bootError}</p>
        <button className="btn btn--secondary" type="button" onClick={onRetryStartup}>
          {tr("\u91CD\u65B0\u52A0\u8F7D")}
        </button>
      </div>
    );
  }

  if (!hasConfiguredModel && !browsingWorkspace) {
    return (
      <div className="setup-shell">
        {optical ? <OrbitBackdrop sceneKey="workbench" /> : null}
        <header className="setup-topbar">
          <Brand />
          <button
            type="button"
            className="btn btn--secondary setup-workbench-entry"
            data-testid="enter-local-workbench"
            onClick={() => {
              sessionStorage.setItem("mingshen.browse-workspace", "true");
              setBrowsingWorkspace(true);
            }}
          >
            <PanelsTopLeft aria-hidden="true" size={16} />
            {tr("先看工作台")}
          </button>
          <button
            className="icon-button"
            type="button"
            aria-label={
              theme === "day"
                ? tr("\u5207\u6362\u5230\u591C\u95F4\u4E3B\u9898")
                : tr("\u5207\u6362\u5230\u65E5\u95F4\u4E3B\u9898")
            }
            title={
              theme === "day"
                ? tr("\u5207\u6362\u5230\u591C\u95F4\u4E3B\u9898")
                : tr("\u5207\u6362\u5230\u65E5\u95F4\u4E3B\u9898")
            }
            onClick={(event) => toggleThemeWithReveal(event)}
          >
            {theme === "day" ? (
              <Moon aria-hidden="true" size={17} />
            ) : (
              <Sun aria-hidden="true" size={17} />
            )}
          </button>
        </header>
        <main className="setup-content">
          <ProviderSetup
            providers={providers}
            onChanged={async () => {
              await refreshAll();
            }}
          />
          <AgentGuide profiles={agentProfiles} />
        </main>
      </div>
    );
  }

  const sessionDialogSelection = newSessionSelection.current;

  return (
    <>
      <div
        className={`app-shell${optical ? " app-shell--orbit" : ""}${agentMode === "chat" ? " app-shell--chat" : ""}`}
        data-agent-mode={agentMode}
        data-layout={layout.mode}
        data-run-state={visualRunState}
        data-settings-open={settingsOpen || undefined}
      >
        {optical ? <OrbitBackdrop sceneKey={selectedSessionId ?? "workbench"} /> : null}
        {createPortal(
          <header
            className={`app-topbar${optical ? " app-topbar--orbit" : ""}${agentMode === "chat" ? " app-topbar--chat" : ""}`}
            data-agent-mode={agentMode}
            data-run-state={visualRunState}
            data-app-surface={surface}
          >
            {surface === "conversation" && (!optical || agentMode === "chat") ? (
              <button
                className="icon-button sidebar-toggle"
                type="button"
                aria-label={
                  agentMode === "chat"
                    ? chatSidebarOpen
                      ? tr("收起对话栏")
                      : tr("展开对话栏")
                    : sidebarOpen
                      ? tr("\u6536\u8D77\u4F1A\u8BDD\u680F")
                      : tr("\u5C55\u5F00\u4F1A\u8BDD\u680F")
                }
                title={
                  agentMode === "chat"
                    ? chatSidebarOpen
                      ? tr("收起对话栏")
                      : tr("展开对话栏")
                    : sidebarOpen
                      ? tr("\u6536\u8D77\u4F1A\u8BDD\u680F")
                      : tr("\u5C55\u5F00\u4F1A\u8BDD\u680F")
                }
                onClick={() => {
                  if (agentMode === "chat") setChatSidebarOpen((value) => !value);
                  else setSidebarOpen((value) => !value);
                }}
              >
                {(agentMode === "chat" ? chatSidebarOpen : sidebarOpen) ? (
                  <PanelLeftClose aria-hidden="true" size={17} />
                ) : (
                  <PanelLeftOpen aria-hidden="true" size={17} />
                )}
              </button>
            ) : null}
            <Brand optical={optical} />
            <WorkspaceNavigation
              mode={agentMode}
              optical={optical}
              motion={Boolean(ambientStyle)}
              surface={surface}
              running={activeTaskRunning}
              managingSessions={chatBatchBusy}
              onMode={changeAgentMode}
              onSurface={openSurface}
            />
            {!optical ? (
              <div className="topbar-session">
                <strong>{selectedSession?.title ?? tr("\u672A\u9009\u62E9\u4F1A\u8BDD")}</strong>
                <span title={agentMode === "chat" ? "ChatAgent" : (currentWorkspace ?? "")}>
                  {agentMode === "chat"
                    ? tr("独立对话")
                    : (currentWorkspace?.split(/[\\/]/).filter(Boolean).at(-1) ??
                      selectedProvider?.name)}
                </span>
              </div>
            ) : null}
            <div className="topbar-actions">
              <button
                className={`icon-button notification-read-all${unreadCompletionCount ? " notification-read-all--active" : ""}`}
                type="button"
                title={tr("一键已读")}
                aria-label={
                  unreadCompletionCount
                    ? tr("一键已读，共 {0} 个未读会话", [unreadCompletionCount])
                    : tr("没有未读会话")
                }
                disabled={unreadCompletionCount === 0}
                onClick={() => {
                  void window.mingshen
                    .markAllCompletionNotificationsRead()
                    .then(setCompletionNotifications)
                    .catch((cause) => setSurfaceError(errorMessage(cause)));
                }}
              >
                <MailCheck size={16} aria-hidden="true" />
                {unreadCompletionCount ? (
                  <span className="notification-read-all__count" aria-hidden="true">
                    {unreadCompletionCount > 99 ? "99+" : unreadCompletionCount}
                  </span>
                ) : null}
              </button>
              <CommandPaletteTrigger
                sessionId={selectedSessionId}
                selectedSession={selectedSession}
                onOpenFile={(path) => {
                  setSurface("conversation");
                  openFileFromConversation(path);
                }}
                onSelectSession={(id) => void selectSession(id)}
                onCommand={paletteCommand}
              />
              {optical && agentMode !== "chat" ? (
                <span className="orbit-topbar-state" title={visualRunLabel}>
                  <i aria-hidden="true" />
                  <span>{visualRunLabel}</span>
                </span>
              ) : null}
              {!optical && agentMode !== "chat" && surface === "conversation" ? (
                <LayoutPicker value={layout.mode} onChange={changeLayout} />
              ) : null}
              {agentMode !== "chat" ? (
                <span className="connection-state">
                  <span
                    className={
                      connectionCount > 0
                        ? "connection-state__dot"
                        : "connection-state__dot connection-state__dot--empty"
                    }
                    aria-hidden="true"
                  />
                  {tr("{0} 个连接", [connectionCount])}
                </span>
              ) : null}
              {!optical && agentMode !== "chat" && surface === "conversation" ? (
                <button
                  className="icon-button"
                  type="button"
                  aria-label={tr("\u6253\u5F00\u5DE5\u4F5C\u533A")}
                  title={tr("\u5DE5\u4F5C\u533A")}
                  onClick={() => {
                    setWorkspaceOpen((value) => !value);
                  }}
                >
                  <PanelRight aria-hidden="true" size={17} />
                </button>
              ) : null}
              <button
                className="icon-button"
                type="button"
                aria-label={
                  theme === "day"
                    ? tr("\u5207\u6362\u5230\u591C\u95F4\u4E3B\u9898")
                    : tr("\u5207\u6362\u5230\u65E5\u95F4\u4E3B\u9898")
                }
                title={
                  theme === "day"
                    ? tr("\u5207\u6362\u5230\u591C\u95F4\u4E3B\u9898")
                    : tr("\u5207\u6362\u5230\u65E5\u95F4\u4E3B\u9898")
                }
                onClick={(event) => toggleThemeWithReveal(event)}
              >
                {theme === "day" ? (
                  <Moon aria-hidden="true" size={17} />
                ) : (
                  <Sun aria-hidden="true" size={17} />
                )}
              </button>
              {!optical || agentMode === "chat" || surface !== "conversation" ? (
                <button
                  className="icon-button"
                  type="button"
                  aria-label={tr("\u6253\u5F00\u8BBE\u7F6E")}
                  title={tr("\u8BBE\u7F6E")}
                  onClick={() => setSettingsOpen(true)}
                >
                  <Settings aria-hidden="true" size={17} />
                </button>
              ) : null}
            </div>
          </header>,
          document.getElementById("workbench-titlebar") as HTMLElement,
        )}

        {layoutError ? (
          <div className="layout-save-error" role="alert">
            {layoutError}
            <button type="button" onClick={retryLayout}>
              {tr("重试")}
            </button>
          </div>
        ) : null}

        {surfaceError ? (
          <div className="surface-error" role="alert">
            <span>{surfaceError}</span>
            <button type="button" className="link-button" onClick={() => setSurfaceError("")}>
              {tr("关闭")}
            </button>
          </div>
        ) : null}

        {surface === "dashboard" ? (
          <div className="app-studio-host" data-app-surface="dashboard">
            <Suspense
              fallback={
                <span className="dashboard-loading" role="status">
                  {locale === "en" ? "Loading dashboard…" : "正在载入首页…"}
                </span>
              }
            >
              <HarnessDashboard
                key={dashboardEntry}
                initialView={dashboardEntry}
                onOpenConversation={selectSession}
                onOpenChangelog={openAppChangelog}
                motionAllowed={Boolean(ambientStyle) && preferences.orbit3dEnabled}
              />
            </Suspense>
          </div>
        ) : null}
        {surface === "workstation" ? (
          <div className="app-studio-host" data-app-surface="workstation">
            <CreativeWorkstation
              ambientStyle={ambientStyle}
              workspacePath={workspaceSession?.workspacePath ?? null}
              onUseTemplate={applyCreativeTemplate}
            />
          </div>
        ) : null}
        {imageStudioVisited ? (
          <div
            className="app-studio-host"
            data-app-surface="image-studio"
            hidden={surface !== "image-studio"}
            aria-hidden={surface !== "image-studio"}
            inert={surface !== "image-studio"}
          >
            <ImageStudio
              ambientStyle={
                surface === "image-studio" &&
                layoutReady &&
                preferences.motion !== "off" &&
                !(optical && preferences.orbitStaticBackground) &&
                (activeStyle === "simple" || optical)
                  ? activeStyle
                  : undefined
              }
              decorativeBackgrounds={activeStyle === "simple" || optical}
              webglEnabled={preferences.orbit3dEnabled}
              active={surface === "image-studio"}
              providers={providers}
              onOpenProviderSettings={openProviderSettings}
            />
          </div>
        ) : null}

        <div
          hidden={surface !== "conversation"}
          className={[
            "app-body",
            optical ? "app-body--orbit" : "",
            agentMode === "chat" ? "app-body--chat" : "",
            agentMode !== "chat" && workspaceOpen ? "app-body--workspace" : "",
            agentMode !== "chat" && !sidebarOpen ? "app-body--sidebar-collapsed" : "",
            agentMode !== "chat" && sidebarOpen ? "app-body--sidebar-open" : "",
            agentMode === "chat" && !chatSidebarOpen ? "app-body--chat-sidebar-closed" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          style={
            {
              "--sidebar-width": `${layout.sidebarWidth}px`,
              "--inspector-width": `${layout.inspectorWidth}px`,
            } as CSSProperties
          }
          data-inspector-drawer={inspectorDrawer}
          data-sidebar-drawer={sidebarDrawer}
          data-chat-sidebar-open={chatSidebarOpen}
        >
          {optical && agentMode !== "chat" ? (
            <>
              <nav
                className="orbit-tool-rail"
                aria-label={locale === "en" ? "Workspace tools" : "工作区工具"}
              >
                <div className="orbit-tool-rail__main">
                  <button
                    type="button"
                    className="icon-button"
                    data-orbit-action="files"
                    aria-label={tr("文件")}
                    title={tr("文件")}
                    aria-pressed={
                      workspaceOpen && layout.mode === "code" && activeWorkspaceTab === "files"
                    }
                    onClick={() => openWorkspaceTab("files")}
                  >
                    <Code2 size={19} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    data-orbit-action="terminal"
                    aria-label={tr("终端")}
                    title={tr("终端")}
                    aria-pressed={
                      workspaceOpen && layout.mode === "code" && activeWorkspaceTab === "terminal"
                    }
                    onClick={() => openWorkspaceTab("terminal")}
                  >
                    <Terminal size={19} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    data-orbit-action="review"
                    aria-label={tr("审查")}
                    title={tr("审查")}
                    aria-pressed={
                      workspaceOpen && layout.mode === "code" && activeWorkspaceTab === "review"
                    }
                    onClick={() => openWorkspaceTab("review")}
                  >
                    <FileDiff size={19} aria-hidden="true" />
                  </button>
                </div>
                <div className="orbit-tool-rail__bottom">
                  <button
                    type="button"
                    className="icon-button"
                    data-orbit-action="settings"
                    aria-label={tr("打开设置")}
                    title={tr("设置")}
                    onClick={() => setSettingsOpen(true)}
                  >
                    <Settings size={19} aria-hidden="true" />
                  </button>
                </div>
              </nav>
              <header className="orbit-workspace-header">
                <button
                  className="icon-button"
                  type="button"
                  aria-label={sidebarOpen ? tr("收起会话栏") : tr("展开会话栏")}
                  title={sidebarOpen ? tr("收起会话栏") : tr("展开会话栏")}
                  aria-expanded={sidebarOpen}
                  onClick={() => setSidebarOpen((open) => !open)}
                >
                  {sidebarOpen ? (
                    <PanelLeftClose size={16} aria-hidden="true" />
                  ) : (
                    <PanelLeftOpen size={16} aria-hidden="true" />
                  )}
                </button>
                <div className="orbit-workspace-header__path">
                  <Folder size={16} aria-hidden="true" />
                  <span title={currentWorkspace ?? undefined}>{workspaceName}</span>
                  <span className="orbit-workspace-header__slash" aria-hidden="true">
                    /
                  </span>
                  <h1 title={selectedSession?.title}>
                    {selectedSession?.title ?? tr("未选择会话")}
                  </h1>
                </div>
                <LayoutPicker value={layout.mode} onChange={changeLayout} labels />
                <button
                  className="icon-button"
                  type="button"
                  data-orbit-action="panels"
                  aria-label={workspaceOpen ? tr("关闭面板") : tr("打开工作区")}
                  title={workspaceOpen ? tr("关闭面板") : tr("打开工作区")}
                  aria-expanded={workspaceOpen}
                  onClick={() => setWorkspaceOpen((open) => !open)}
                >
                  <PanelRight size={17} aria-hidden="true" />
                </button>
              </header>
              <footer className="orbit-status-bar">
                <span className="orbit-status-bar__workspace" title={currentWorkspace ?? undefined}>
                  <i aria-hidden="true" />
                  <Folder size={12} aria-hidden="true" />
                  {workspaceName}
                </span>
                <span className="orbit-status-bar__state" data-state={visualRunState}>
                  {visualRunLabel}
                </span>
                <span className="orbit-status-bar__local">
                  <ShieldCheck size={12} aria-hidden="true" />
                  {tr("本地运行")}
                  <span>{APP_VERSION}</span>
                </span>
              </footer>
            </>
          ) : null}
          {agentMode === "chat" && chatSidebarOpen && chatSidebarDrawer ? (
            <button
              className="workbench-drawer-scrim chat-sidebar-scrim"
              type="button"
              aria-label={tr("关闭对话栏")}
              onClick={() => setChatSidebarOpen(false)}
            />
          ) : null}
          {agentMode !== "chat" &&
          ((workspaceOpen && inspectorDrawer) || (sidebarOpen && sidebarDrawer)) ? (
            <button
              className="workbench-drawer-scrim"
              type="button"
              aria-label={tr("关闭面板")}
              onClick={() =>
                workspaceOpen && inspectorDrawer ? setWorkspaceOpen(false) : setSidebarOpen(false)
              }
            />
          ) : null}
          {agentMode === "chat" ? (
            <div className="chat-sidebar-host" hidden={!chatSidebarOpen}>
              <ChatSidebar
                sessions={sessions}
                groups={chatGroups}
                selectedSessionId={chatSessionId}
                onSelect={(sessionId) => {
                  if (chatSidebarDrawer) setChatSidebarOpen(false);
                  void selectSession(sessionId);
                }}
                onNewChat={(groupId) => void createChatSession(groupId)}
                creatingChatSession={creatingChatSession}
                chatSessionError={chatSessionError}
                catalogReady={chatCatalogReady}
                catalogError={chatCatalogError}
                onRetryCatalog={() => void loadAllChatSessions(true).catch(() => undefined)}
                onLoadSessions={mergeSessions}
                onPatch={patchSession}
                onRemove={removeSessionCascade}
                onBatchChanged={finishChatBatch}
                onBatchBusyChange={(busy) => {
                  chatBatchBusyRef.current = busy;
                  setChatBatchBusy(busy);
                }}
                onCreateGroup={createChatGroup}
                onRenameGroup={renameChatGroup}
                onRemoveGroup={removeChatGroup}
              />
            </div>
          ) : (
            <div className="sidebar-host" hidden={!sidebarOpen}>
              <SessionSidebar
                sessions={workspaceSessions}
                catalogGroups={sessionGroups}
                onLoadSessions={mergeSessions}
                unreadCompletions={completionNotifications?.unread || []}
                selectedSessionId={workbenchSessionId}
                search={search}
                onSearchChange={setSearch}
                onSelect={(sessionId) => void selectSession(sessionId)}
                runs={runsBySession}
                pendingQuestionSessionIds={Object.keys(questionsBySession)}
                onPatch={patchSession}
                onFork={forkSession}
                onRemove={removeSessionCascade}
                onNewSession={openNewSession}
                onNewWorkspaceSession={(path) => void createWorkspaceSession(path)}
                creatingWorkspaceSession={creatingWorkspaceSession}
                workspaceSessionError={workspaceSessionError}
                onCollapse={() => setSidebarOpen(false)}
              />
            </div>
          )}
          {agentMode !== "chat" && sidebarOpen ? (
            <PanelResizeHandle
              side="left"
              value={layout.sidebarWidth}
              min={220}
              max={320}
              onChange={(sidebarWidth) => setLayout({ sidebarWidth })}
            />
          ) : null}
          <ChatView
            key={selectedSessionId}
            backdropIdle={surface === "conversation" && backdropIdle}
            notificationDraft={completionNotifications?.replyDraft ?? null}
            managingSessions={chatBatchBusy}
            agentMode={agentMode}
            session={selectedSession}
            providers={providers}
            agentProfiles={agentProfiles}
            extensions={extensions}
            activities={selectedSessionId ? (activitiesBySession[selectedSessionId] ?? []) : []}
            verificationActivities={selectedVerificationActivities}
            selectedExtensionIds={
              selectedSessionId ? (sessionExtensionsBySession[selectedSessionId] ?? []) : []
            }
            builtinCapabilities={
              selectedSessionId
                ? (sessionBuiltinCapabilitiesBySession[selectedSessionId] ?? [])
                : []
            }
            queuedPrompts={
              selectedSessionId ? (queuedPromptsBySession[selectedSessionId] ?? []) : []
            }
            messages={messages}
            historyPage={visibleHistoryPage}
            historyLoading={historyLoading || selectedSessionRef.current !== selectedSessionId}
            historyError={historyError}
            onLoadHistory={loadHistory}
            onCancelHistoryLoad={cancelHistoryLoad}
            live={selectedSessionId ? (liveBySession[selectedSessionId] ?? null) : null}
            liveStore={liveStore}
            runState={selectedSessionId ? (runsBySession[selectedSessionId] ?? null) : null}
            usage={selectedSessionId ? (usageBySession[selectedSessionId] ?? null) : null}
            context={selectedSessionId ? (contextsBySession[selectedSessionId] ?? null) : null}
            sessions={sessions}
            allActivities={activitiesBySession}
            approval={selectedSessionId ? (approvalsBySession[selectedSessionId] ?? null) : null}
            question={selectedSessionId ? (questionsBySession[selectedSessionId] ?? null) : null}
            creatingSession={agentMode === "chat" && creatingChatSession}
            onNewSession={() => {
              if (agentMode === "chat") void createChatSession(null);
              else openNewSession(selectedSession?.workspacePath ?? null);
            }}
            onSelectSession={(sessionId) => void selectSession(sessionId)}
            onSend={sendMessage}
            onRewriteMessage={rewriteMessage}
            onModePreparationChange={updateModePreparationLock}
            onStop={stopRun}
            stopping={Boolean(
              selectedSessionId &&
                (isStopping(
                  selectedSessionId,
                  selectedRuntimeActive
                    ? (selectedRunState?.runId ?? selectedLiveRun?.runId)
                    : undefined,
                ) ||
                  isStopping(selectedSessionId, stoppingRunId(selectedSessionId))),
            )}
            pendingSubmission={Boolean(
              selectedSessionId && hasPendingSubmission(selectedSessionId),
            )}
            onFork={forkSession}
            onCompact={compactSession}
            onPatch={patchSession}
            onToggleExtension={toggleSessionExtension}
            onToggleBuiltinCapability={toggleSessionBuiltinCapability}
            {...(selectedSession && !selectedSession.parentSessionId
              ? {
                  onAddQueuedPrompt: addQueuedPromptForCurrentSession,
                  onUpdateQueuedPrompt: updateQueuedPromptForCurrentSession,
                  onBeginQueuedPromptEdit: beginQueuedPromptEditForCurrentSession,
                  onEndQueuedPromptEdit: endQueuedPromptEditForCurrentSession,
                  onRemoveQueuedPrompt: removeQueuedPromptForCurrentSession,
                  onReplaceQueuedPromptAttachments: replaceQueuedPromptAttachmentsForCurrentSession,
                  onResumeQueuedPrompt: resumeQueuedPromptForCurrentSession,
                }
              : {})}
            onImportExtensions={importExtensions}
            onOpenSettings={(section) => {
              setSettingsSection(section ?? "appearance");
              setSettingsOpen(true);
            }}
            onOpenWorkspace={openWorkspaceFromConversation}
            onOpenScheduler={() => openSurface("dashboard", "scheduler")}
            {...(agentMode !== "chat" ? { onOpenPlan: openPlanFromConversation } : {})}
            onOpenFile={openFileFromConversation}
            onSyncPending={syncPendingRequests}
            onApprovalDecision={async (decision: ApprovalDecision) => {
              try {
                await window.mingshen.decideApproval(decision);
              } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                if (!message.includes("已经处理")) {
                  throw error;
                }
              }
              await syncPendingRequests();
            }}
            onQuestionAnswer={async (answer) => {
              if (!selectedSessionId) {
                return;
              }
              await window.mingshen.answerQuestion(answer);
              await syncPendingRequests();
            }}
          />

          {agentMode !== "chat" && workspaceOpen ? (
            <PanelResizeHandle
              side="right"
              value={layout.inspectorWidth}
              min={360}
              max={720}
              onChange={(inspectorWidth) => setLayout({ inspectorWidth })}
            />
          ) : null}
          <div className="inspector-host" hidden={agentMode === "chat" || !workspaceOpen}>
            <div className="inspector-workspace">
              <WorkspacePanel
                sessionId={selectedSessionId}
                messages={messages}
                historyPartial={Boolean(
                  visibleHistoryPage?.hasEarlier || visibleHistoryPage?.hasLater,
                )}
                runState={selectedSessionId ? (runsBySession[selectedSessionId] ?? null) : null}
                activities={selectedSessionId ? (activitiesBySession[selectedSessionId] ?? []) : []}
                root={selectedSession?.workspacePath ?? null}
                browserRequest={browserRequest}
                fileRequest={fileRequest}
                tabRequest={workspaceTabRequest}
                active={agentMode !== "chat" && workspaceOpen && surface === "conversation"}
                onReviewComment={(text) => appendComposerDraft(text)}
                onTabChange={setActiveWorkspaceTab}
                taskContent={
                  agentMode !== "chat" && selectedSession ? (
                    <TaskWorkbench
                      key={selectedSession.id}
                      docked
                      active={
                        workspaceOpen &&
                        surface === "conversation" &&
                        activeWorkspaceTab === "tasks"
                      }
                      viewRequest={taskViewRequest}
                      onEditingChange={setPlanEditing}
                      pendingDecision={
                        questionsBySession[selectedSession.id]
                          ? {
                              label: "等待回答",
                              detail: questionsBySession[selectedSession.id]?.question ?? "",
                            }
                          : approvalsBySession[selectedSession.id]
                            ? {
                                label: "等待批准",
                                detail: approvalsBySession[selectedSession.id]?.summary ?? "",
                              }
                            : null
                      }
                      onReviewDecision={() => {
                        if (inspectorDrawer) setWorkspaceOpen(false);
                        requestAnimationFrame(() => {
                          const panel = document.querySelector<HTMLElement>(
                            ".chat-view .question-panel, .chat-view .approval-panel",
                          );
                          if (!panel) return;
                          panel.scrollIntoView({ block: "nearest" });
                          panel
                            .querySelector<HTMLElement>(
                              "input:not(:disabled),button:not(:disabled),textarea:not(:disabled)",
                            )
                            ?.focus({ preventScroll: true });
                        });
                      }}
                      session={selectedSession}
                      onDraft={(text) => appendComposerDraft(text)}
                      sessions={workspaceSessions}
                      activities={activitiesBySession}
                      liveStore={liveStore}
                      onSelect={(sessionId) => void selectSession(sessionId)}
                      onOpenFile={openFileFromConversation}
                    />
                  ) : (
                    <div className="orbit-task-empty">
                      <strong>{tr("任务计划")}</strong>
                      <p>
                        {locale === "en"
                          ? "Select a conversation to view its tasks."
                          : "选择会话以查看任务进度"}
                      </p>
                    </div>
                  )
                }
                onChooseRoot={async () => {
                  const path = await window.mingshen.chooseWorkspace();
                  if (path && selectedSession) {
                    if (!(await window.mingshen.getProjectTrust(path))) {
                      const trusted = await confirm({
                        title: tr("\u662F\u5426\u4FE1\u4EFB\u6B64\u5DE5\u4F5C\u76EE\u5F55"),
                        description: tr(
                          "\u4FE1\u4EFB\u540E\u5141\u8BB8\u9879\u76EE\u7EA7 AGENTS.md\u3001\u63D2\u4EF6 MCP \u548C\u663E\u5F0F\u542F\u7528\u7684 Shell Hook \u5728\u6B64\u76EE\u5F55\u8FD0\u884C\u3002",
                        ),

                        confirmLabel: tr("\u4FE1\u4EFB\u9879\u76EE"),
                        cancelLabel: tr("\u6682\u4E0D\u4FE1\u4EFB"),
                      });
                      if (trusted) {
                        await window.mingshen.setProjectTrust(path, true);
                      }
                    }
                    await patchSession({ sessionId: selectedSession.id, workspacePath: path });
                  }
                }}
                onClose={() => setWorkspaceOpen(false)}
              />
            </div>
          </div>
        </div>
      </div>

      {settingsOpen ? (
        <SettingsDrawer
          initialSection={settingsSection}
          navigationRequestId={settingsNavigationRequestId}
          providers={providers}
          agentProfiles={agentProfiles}
          extensions={extensions}
          mcpServers={mcpServers}
          scheduledTasks={scheduledTasks}
          sessions={sessions}
          activeSessionId={selectedSessionId}
          theme={theme}
          onThemeChange={setTheme}
          onChanged={refreshSettings}
          onClose={closeSettings}
          onSessionManagementBusyChange={onSessionManagementBusyChange}
        />
      ) : null}

      {newSessionOpen && agentMode !== "chat" ? (
        <NewSessionDialog
          providers={providers}
          agentProfiles={agentProfiles}
          initialAgentMode={agentMode}
          initialWorkspacePath={newSessionWorkspace}
          onClose={() => {
            if (sessionDialogSelection?.()) sessionSelectionSequence.current.begin();
            setNewSessionOpen(false);
            setNewSessionWorkspace(null);
          }}
          onCreated={(session) =>
            createSessionFromDialog(session, sessionDialogSelection?.() ?? false)
          }
        />
      ) : null}
    </>
  );
}

function Brand({ optical = false }: { optical?: boolean }) {
  return (
    <div className="brand">
      <BrandMark size={30} />
      <span className="brand__copy">
        <strong>{optical ? "MINGSHEN" : "Mingshen"}</strong>
        <small>
          {optical ? (
            <>
              INTELLIGENCE HARNESS <span>{APP_VERSION}</span>
            </>
          ) : (
            "Harness"
          )}
        </small>
      </span>
    </div>
  );
}
