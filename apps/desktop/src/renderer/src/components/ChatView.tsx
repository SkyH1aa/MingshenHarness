import DOMPurify from "dompurify";
import {
  Archive,
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  Code2,
  Copy,
  Ellipsis,
  Eye,
  File,
  FilePenLine,
  FileSearch2,
  FolderOpen,
  GitBranch,
  GitPullRequestArrow,
  Globe2,
  HardDrive,
  Image,
  ImageOff,
  ListPlus,
  LoaderCircle,
  Music2,
  Puzzle,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Slash,
  Sparkles,
  Square,
  SquarePen,
  Terminal,
  Trash2,
  UserRound,
  Video,
  X,
  XCircle,
} from "lucide-react";
import {
  Fragment,
  type KeyboardEvent,
  memo,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { acceptsFullAccess } from "../../../shared/approval-policy";
import { canExtractAttachment, validateChatAttachmentBatch } from "../../../shared/attachments";
import type {
  ActivityEvent,
  AgentMode,
  AgentProfileView,
  ApprovalDecision,
  ApprovalRequest,
  AttachmentKind,
  ChatAttachmentInput,
  ChatTurnOptions,
  ContextUsageView,
  CustomCommandView,
  ExtensionImportResult,
  ExtensionView,
  FileChange,
  FileDiff,
  ModelConfig,
  ProviderView,
  QuestionAnswer,
  QuestionRequest,
  RunSummary,
  SessionBuiltinCapabilityView,
  SessionMessage,
  SessionRunState,
  SessionUpdateInput,
  SessionView,
} from "../../../shared/domain";
import {
  MAX_QUEUED_PROMPTS,
  type QueuedPromptContinueResult,
  type QueuedPromptView,
} from "../../../shared/queued-prompt";
import {
  MAX_PENDING_RUN_STEERING,
  MAX_RUN_STEERING_TEXT_CHARS,
  MAX_RUN_STEERING_TOTAL_CHARS,
  type RunSteeringMessage,
} from "../../../shared/run-steering";
import type { SessionMessagePage, SessionQuestionMarker } from "../../../shared/session-catalog";
import { streamedTextContent } from "../../../shared/streamed-text";
import { isSolidInterfaceStyle } from "../../../shared/ui-preferences";
import type { VerificationActivityView } from "../../../shared/verification-activity";
import { getLocale, tr, useLocale } from "../i18n/index";
import { runtimeText } from "../i18n/runtime";
import {
  activityDetailsText,
  collectActiveToolDetails,
  collectToolDetails,
  toolDetailsForActivity,
  toolDetailsForMessage,
} from "../lib/activity-details";
import { agentLabel } from "../lib/agent-labels";
import { isAllowedChatAttachment, profileSupportsAgentMode } from "../lib/agent-mode-ui";
import {
  APPROVAL_FEEDBACK_MAX_LENGTH,
  approvalDetailText,
  approvalDisplayText,
  approvalReviewReason,
  approvalToolName,
} from "../lib/approval-panel";
import { waitingForPendingRequest } from "../lib/approval-state";
import type { LiveRun, SessionUsage } from "../lib/chat-types";
import { clipboardImages, namedClipboardImage } from "../lib/clipboard-images";
import type { DraftAttachment } from "../lib/composer-drafts";
import { composerMarkdown } from "../lib/composer-markdown";
import type { ComposerPromptEffectsHandle } from "../lib/composer-prompt-effects";
import {
  composerInputSizing,
  resetComposerInputHeight,
  resizeComposerInput,
} from "../lib/composer-sizing";
import { combineFileChangeCounts, fileChangeActivityDetail } from "../lib/file-change-counts";
import { revealPanelItem } from "../lib/floating-panel";
import {
  failedRuntimeRunStatus,
  formatCount,
  formatDuration,
  formatPath,
  isActiveRuntimeRunStatus,
  runtimeRunStatusLabel,
  toolOutcomeDetailLines,
  toolOutcomeForActivity,
  toolOutcomeForToolCall,
  toolOutcomeHasRisk,
  toolOutcomeInlineLabel,
} from "../lib/format";
import { HistorySendIntent } from "../lib/history-send-intent";
import { type LivePreviewStore, useLivePreview } from "../lib/live-preview-store";
import {
  createTranscriptSelector,
  latestTranscriptTurnIds,
  orderedExecutionParts,
} from "../lib/orbit-transcript";
import { elapsedSecondsBetween } from "../lib/run-elapsed";
import {
  type BuiltinCommand,
  parseBuiltinCommand,
  type SlashItem,
  slashItems,
} from "../lib/slash-commands";
import { allowsModelThought } from "../lib/thought-line";
import { composerDrafts, useComposerDraft } from "../lib/use-composer-draft";
import { useFloatingPanel } from "../lib/use-floating-panel";
import { useRunSteering } from "../lib/use-run-steering";
import { useSessionChoice } from "../lib/use-session-choice";
import { useLocalSendPreparation } from "../lib/use-stop-requests";
import { visualRunState } from "../lib/visual-run-state";
import { summarizeWorkflowFailures, workflowPreview } from "../lib/workflow-summary";
import { AgentQuestionPanel } from "./AgentQuestionPanel";
import { AgentTeamControls } from "./AgentTeamControls";
import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtHeader,
  Reasoning,
  ReasoningContent,
  ReasoningHeader,
  Subagent,
  SubagentContent,
  SubagentHeader,
  TerminalContent,
  TerminalHeader,
  Terminal as WorkflowTerminal,
} from "./ai-elements";
import { BrandMark } from "./BrandMark";
import { ComposerAssistControls } from "./ComposerAssistControls";
import { BalanceSlider, ComposerUploadGlyph } from "./ComposerControls";
import { ComposerEditMenu } from "./ComposerEditMenu";
import { ComposerPromptEffects } from "./ComposerPromptEffects";
import "./ComposerSizing.css";
import { ContextMeter } from "./ContextMeter";
import { ConversationSelectionTools } from "./ConversationSelectionTools";
import { CopyButton } from "./CopyButton";
import { useDialog } from "./DialogProvider";
import { ExpandableText } from "./ExpandableText";
import { ExtensionPicker } from "./ExtensionPicker";
import { FileChangeCounts } from "./FileChangeCounts";
import { GoalControl } from "./GoalControl";
import { LargeMessageSource } from "./LargeMessageSource";
import { LiveStreamOverflow } from "./LiveStreamOverflow";
import { MarkdownLite } from "./MarkdownLite";
import { ModelPicker } from "./ModelPicker";
import { OrbitComposerEffects } from "./OrbitComposerEffects";
import { OrbitScene } from "./OrbitScene";
import { PanelErrorBoundary } from "./PanelErrorBoundary";
import { QuestionNavigator } from "./QuestionNavigator";
import { QueuedPromptTray } from "./QueuedPromptTray";
import { ReasoningOptionWheel } from "./ReasoningOptionWheel";
import { RenameSessionDialog } from "./RenameSessionDialog";
import { RunSteeringTray } from "./RunSteeringTray";
import { SolidReasoningMenu } from "./SolidReasoningMenu";
import { LiveThoughtStatus, ThoughtLine } from "./ThoughtLine";
import { ToolCallDetails } from "./ToolCallDetails";
import { useUiPreferences } from "./UiPreferences";
import { VerificationActivityTrail } from "./VerificationActivityTrail";
import { VirtualConversation, type VirtualConversationHandle } from "./VirtualConversation";
import { WorkbenchField } from "./WorkbenchField";
import { WorkflowLinkedText } from "./WorkflowLinkedText";
import { WorkflowRecords } from "./WorkflowRecords";
import { WorkflowRunMilestones } from "./WorkflowRunMilestones";
import { EmptySessionHome, SessionStarterActions, WorkspaceLaunchpad } from "./WorkspaceHome";

interface ChatViewProps {
  notificationDraft?: { sessionId: string; text: string; error: string; id: string } | null;
  compact?: boolean;
  backdropIdle?: boolean;
  agentMode: AgentMode;
  session: SessionView | null;
  providers: ProviderView[];
  agentProfiles: AgentProfileView[];
  extensions: ExtensionView[];
  selectedExtensionIds: string[];
  builtinCapabilities?: SessionBuiltinCapabilityView[];
  queuedPrompts?: QueuedPromptView[];
  messages: SessionMessage[];
  historyPage?: SessionMessagePage | null;
  historyLoading?: boolean;
  historyError?: string | null;
  onLoadHistory?: (
    sessionId: string,
    query: {
      beforeSeq?: number;
      afterSeq?: number;
      aroundMessageId?: string;
    },
  ) => Promise<void>;
  onCancelHistoryLoad?: (sessionId: string) => void;
  live: LiveRun | null;
  liveStore: LivePreviewStore;
  runState: SessionRunState | null;
  usage: SessionUsage | null;
  context: ContextUsageView | null;
  sessions: SessionView[];
  allActivities: Record<string, ActivityEvent[]>;
  activities: ActivityEvent[];
  verificationActivities?: VerificationActivityView[];
  approval: ApprovalRequest | null;
  question: QuestionRequest | null;
  creatingSession?: boolean;
  managingSessions?: boolean;
  interactionLocked?: boolean;
  onNewSession: () => void;
  onSelectSession: (sessionId: string) => void;
  onSend: (
    text: string,
    attachments: ChatAttachmentInput[],
    draftRevision: string,
    options?: ChatTurnOptions,
    goalId?: string,
  ) => Promise<void>;
  onRewriteMessage: (messageId: string, text: string) => Promise<void>;
  onModePreparationChange: (sessionId: string, preparing: boolean) => void;
  onStop: (sessionId: string, runId?: string) => Promise<void>;
  stopping?: boolean;
  pendingSubmission?: boolean;
  onFork: (sessionId: string) => Promise<void>;
  onCompact: (sessionId: string) => Promise<unknown>;
  onPatch: (input: SessionUpdateInput) => Promise<SessionView>;
  onToggleExtension: (extensionId: string, enabled: boolean) => Promise<void>;
  onToggleBuiltinCapability?: (capabilityId: string, selected: boolean) => Promise<void>;
  onAddQueuedPrompt?: (
    text: string,
    attachments: ChatAttachmentInput[],
    options?: ChatTurnOptions,
  ) => Promise<QueuedPromptView>;
  onUpdateQueuedPrompt?: (itemId: string, text: string) => Promise<QueuedPromptView>;
  onBeginQueuedPromptEdit?: (itemId: string) => Promise<string>;
  onEndQueuedPromptEdit?: (editId: string, abandon?: boolean) => Promise<void>;
  onRemoveQueuedPrompt?: (itemId: string) => Promise<void>;
  onReplaceQueuedPromptAttachments?: (
    itemId: string,
    text: string,
    attachments: ChatAttachmentInput[],
  ) => Promise<QueuedPromptView>;
  onResumeQueuedPrompt?: (itemId: string) => Promise<QueuedPromptContinueResult>;
  onImportExtensions: () => Promise<ExtensionImportResult | null>;
  onOpenSettings: (
    section?: "permissions" | "context" | "extensions" | "mcp" | "project" | "providers",
  ) => void;
  onOpenWorkspace: () => void;
  onOpenScheduler?: (() => void) | undefined;
  onOpenPlan?: () => void;
  onOpenFile: (path: string) => void;
  onSyncPending: () => Promise<void>;
  onApprovalDecision: (decision: ApprovalDecision) => Promise<void>;
  onQuestionAnswer: (input: QuestionAnswer) => Promise<void>;
}

interface RunElapsedDurationProps {
  startedAt: number | null;
  endedAt: number | null;
  showRunningLabel?: boolean;
}

export function RunElapsedDuration({
  startedAt,
  endedAt,
  showRunningLabel = false,
}: RunElapsedDurationProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (startedAt === null || endedAt !== null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [endedAt, startedAt]);

  if (startedAt === null) return null;
  const duration = formatDuration(elapsedSecondsBetween(startedAt, endedAt ?? now));
  return <>{showRunningLabel ? tr("已运行 {0}", [duration]) : duration}</>;
}

type ToolDetail = NonNullable<ReturnType<typeof toolDetailsForMessage>>;
const noActiveToolDetails: ReadonlySet<ToolDetail> = new Set();
const steeringRequests = new Map<string, string>();

function findHistoryAnchor(scroll: HTMLElement): { id: string; offset: number } | null {
  const viewport = scroll.getBoundingClientRect();
  for (const selector of ["[data-message-id]", "[data-virtual-conversation-key]"]) {
    for (const element of scroll.querySelectorAll<HTMLElement>(selector)) {
      const bounds = element.getBoundingClientRect();
      if (bounds.height > 0 && bounds.bottom > viewport.top && bounds.top < viewport.bottom) {
        const id = element.dataset.messageId ?? element.dataset.virtualConversationKey;
        if (id) return { id, offset: bounds.top - viewport.top };
      }
    }
  }
  return null;
}

function historyAnchorElement(scroll: HTMLElement, id: string | null): HTMLElement | undefined {
  if (!id) return undefined;
  return (
    [...scroll.querySelectorAll<HTMLElement>("[data-message-id]")].find(
      (element) => element.dataset.messageId === id,
    ) ??
    [...scroll.querySelectorAll<HTMLElement>("[data-virtual-conversation-key]")].find(
      (element) => element.dataset.virtualConversationKey === id,
    )
  );
}

function steeringDraftBlocker(
  text: string,
  attachmentCount: number,
  instruction: string,
  messages: RunSteeringMessage[],
): string | null {
  const trimmed = text.trim();
  if (attachmentCount || instruction.trim())
    return tr("运行中补充仅支持纯文本，请先移除附件和临时指令。");
  if (!trimmed) return tr("请输入补充内容。");
  if (trimmed.length > MAX_RUN_STEERING_TEXT_CHARS)
    return tr("补充内容不能超过 {0} 个字符。", [MAX_RUN_STEERING_TEXT_CHARS]);
  const pending = messages.filter((message) => message.status === "pending");
  const total = messages
    .filter((message) => message.status !== "unapplied")
    .reduce((sum, message) => sum + message.text.length, 0);
  if (pending.length >= MAX_PENDING_RUN_STEERING)
    return tr("待接入的补充内容已达上限，请稍后再试。");
  if (total + trimmed.length > MAX_RUN_STEERING_TOTAL_CHARS)
    return tr("本次运行的补充内容已达上限，请等待运行结束。");
  return null;
}

function attachmentKindFromFile(file: File): AttachmentKind {
  if (file.type.startsWith("image/")) {
    return "image";
  }
  if (file.type.startsWith("audio/")) {
    return "audio";
  }
  if (file.type.startsWith("video/")) {
    return "video";
  }
  return "file";
}

function attachmentKindModality(kind: AttachmentKind): "image" | "audio" | "video" | "file" {
  return kind;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () =>
      reject(reader.error ?? new Error(tr("\u65E0\u6CD5\u8BFB\u53D6 {0}", [file.name])));
    reader.readAsDataURL(file);
  });
}

async function prepareChatAttachment(
  file: File,
  kind: AttachmentKind,
  allowLocalPath: boolean,
  dataUrl?: string,
  path?: string,
): Promise<ChatAttachmentInput> {
  const resolvedDataUrl = dataUrl ?? (await readFileAsDataUrl(file));
  const fileWithPath = file as File & { path?: string };
  const localPath = allowLocalPath ? (path ?? fileWithPath.path) : undefined;
  return {
    name: file.name,
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    kind,
    dataUrl: resolvedDataUrl,
    ...(localPath ? { path: localPath } : {}),
  };
}

function validateDraftAttachmentBatch(
  attachments: DraftAttachment[],
  additions: File[] = [],
): void {
  validateChatAttachmentBatch(
    attachments
      .map(({ file }) => ({ name: file.name, size: file.size }))
      .concat(additions.map((file) => ({ name: file.name, size: file.size }))),
  );
}

function attachmentValidationMessage(cause: unknown): string {
  return runtimeText(cause instanceof Error ? cause.message : String(cause));
}

function formatBytes(size: number): string {
  if (size < 1024) {
    return `${size} B`;
  }
  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KiB`;
  }
  return `${(size / (1024 * 1024)).toFixed(1)} MiB`;
}

const OrbitMessageMeta = memo(function OrbitMessageMeta({
  user = false,
  child,
  createdAt,
  generating = false,
}: {
  user?: boolean;
  child: boolean;
  createdAt?: string | number;
  generating?: boolean;
}) {
  const locale = useLocale();
  const time = useMemo(() => {
    const timestamp = createdAt === undefined ? Number.NaN : new Date(createdAt).getTime();
    if (!Number.isFinite(timestamp)) return null;
    const date = new Date(timestamp);
    return {
      iso: date.toISOString(),
      title: date.toLocaleString(locale),
      label: date.toLocaleTimeString(locale, {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }),
    };
  }, [createdAt, locale]);
  return (
    <div className="message__meta orbit-message-meta">
      {user ? (
        <span className="orbit-user-avatar" aria-hidden="true">
          <UserRound size={14} />
        </span>
      ) : (
        <BrandMark className="orbit-message-mark" size={24} />
      )}
      <span className="orbit-message-author">{user ? tr("你") : "Mingshen"}</span>
      {!user ? (
        <span className="orbit-agent-role">{tr(child ? "子 Agent" : "主 Agent")}</span>
      ) : null}
      {generating ? <span className="orbit-message-generating">{tr("生成中")}</span> : null}
      {time ? (
        <time dateTime={time.iso} title={time.title}>
          {time.label}
        </time>
      ) : null}
    </div>
  );
});

const StreamingTail = memo(function StreamingTail({
  store,
  session,
  orbit,
  chatMode,
  modelThoughtAllowed,
  onOpenError,
  onOpenFile,
}: {
  store: LivePreviewStore;
  session: SessionView;
  orbit: boolean;
  chatMode: boolean;
  modelThoughtAllowed: boolean;
  onOpenError: (message: string) => void;
  onOpenFile: (path: string) => void;
}) {
  useLocale();
  const live = useLivePreview(store, session.id);
  if (!live || (!live.text && !live.reasoning)) return null;
  const markdownText = streamedTextContent(live.text, live.textChunks);
  return (
    <article className="message message--assistant message--streaming">
      {orbit ? (
        <OrbitMessageMeta
          child={Boolean(session.parentSessionId)}
          createdAt={live.startedAt}
          generating
        />
      ) : (
        <div className="message__meta">
          <span>MINGSHEN</span>
          <span>{tr("生成中")}</span>
        </div>
      )}
      {live.reasoning ? (
        <Reasoning className="reasoning-block" isStreaming={!live.text}>
          <ReasoningHeader>
            <ThoughtLine label={tr("思考摘要")} working={modelThoughtAllowed && !live.text} />
          </ReasoningHeader>
          <ReasoningContent>
            <p>
              <WorkflowLinkedText text={live.reasoning} />
            </p>
            {live.reasoningChunks ? (
              <LiveStreamOverflow chunks={live.reasoningChunks} tail={live.reasoningTail} />
            ) : null}
          </ReasoningContent>
        </Reasoning>
      ) : null}
      {live.text ? (
        <div className="message__content">
          <MarkdownLite
            streaming
            text={markdownText}
            streamingTail={live.textTail}
            workspacePath={session.workspacePath}
            onOpenError={onOpenError}
            onOpenFile={onOpenFile}
            allowLocalFiles={!chatMode}
          />
          <span className="stream-caret" aria-hidden="true" />
        </div>
      ) : null}
    </article>
  );
});

export function ChatView({
  notificationDraft,
  compact = false,
  backdropIdle = false,
  agentMode,
  session,
  providers,
  agentProfiles,
  extensions,
  selectedExtensionIds,
  builtinCapabilities = [],
  queuedPrompts = [],
  messages,
  historyPage,
  historyLoading = false,
  historyError = null,
  onLoadHistory,
  onCancelHistoryLoad,
  live,
  liveStore,
  runState,
  usage,
  context,
  activities,
  verificationActivities = [],
  approval,
  question,
  creatingSession = false,
  managingSessions = false,
  interactionLocked = false,
  onNewSession,
  onSelectSession,
  onSend,
  onRewriteMessage,
  onModePreparationChange,
  onStop,
  stopping = false,
  pendingSubmission = false,
  onFork,
  onCompact,
  onPatch,
  onToggleExtension,
  onToggleBuiltinCapability = async () => undefined,
  onAddQueuedPrompt,
  onUpdateQueuedPrompt,
  onBeginQueuedPromptEdit,
  onEndQueuedPromptEdit,
  onRemoveQueuedPrompt,
  onReplaceQueuedPromptAttachments,
  onResumeQueuedPrompt,
  onImportExtensions,
  onOpenSettings,
  onOpenWorkspace,
  onOpenScheduler,
  onOpenPlan,
  onOpenFile,
  onSyncPending,
  onApprovalDecision,
  onQuestionAnswer,
}: ChatViewProps) {
  const { confirm } = useDialog();
  const { activeStyle, preferences, ready: appearanceReady } = useUiPreferences();
  const orbit = activeStyle === "orbit";
  const sessionId = session?.id ?? null;
  const localPreparation = useLocalSendPreparation(sessionId);
  const selectedSessionIdRef = useRef(sessionId);
  selectedSessionIdRef.current = sessionId;
  const interactionBlocked = managingSessions || interactionLocked;
  const interactionBlockedRef = useRef(interactionBlocked);
  interactionBlockedRef.current = interactionBlocked;
  const preparationCounts = useRef(new Map<string, number>());
  const updateModePreparation = useCallback(
    (id: string, preparing: boolean) => {
      const count = preparationCounts.current.get(id) ?? 0;
      if (preparing) {
        preparationCounts.current.set(id, count + 1);
        if (count === 0) onModePreparationChange(id, true);
      } else if (count > 0) {
        if (count === 1) {
          preparationCounts.current.delete(id);
          onModePreparationChange(id, false);
        } else preparationCounts.current.set(id, count - 1);
      }
    },
    [onModePreparationChange],
  );
  const chatMode = agentMode === "chat" || session?.agentMode === "chat";
  const chatNetworkEnabled = session?.chatNetworkEnabled !== false;
  const homeMode = chatMode ? "chat" : agentMode;
  const draftState = useComposerDraft(sessionId);
  const steeringState = useRunSteering(sessionId);
  const draft = draftState.value.text;
  const attachments = draftState.value.attachments;
  const formattedDraft = draftState.value.formatted ? draft : null;
  const previewFocusRequested = useRef(false);
  const setDraft = useCallback(
    (next: SetStateAction<string>) => {
      previewFocusRequested.current = false;
      if (interactionBlockedRef.current || !sessionId) return;
      composerDrafts.update(sessionId, (current) => ({
        ...current,
        text: typeof next === "function" ? next(current.text) : next,
        formatted: false,
      }));
    },
    [sessionId],
  );
  const setFormattedDraft = useCallback(
    (text: string | null) => {
      if (interactionBlockedRef.current || !sessionId) return;
      composerDrafts.update(sessionId, (current) =>
        current.formatted === (text !== null && text === current.text)
          ? current
          : { ...current, formatted: text !== null && text === current.text },
      );
    },
    [sessionId],
  );
  const setAttachments = useCallback(
    (next: SetStateAction<DraftAttachment[]>) => {
      if (interactionBlockedRef.current || !sessionId) return;
      composerDrafts.update(sessionId, (current) => ({
        ...current,
        attachments: typeof next === "function" ? next(current.attachments) : next,
      }));
    },
    [sessionId],
  );
  const previewRef = useRef<HTMLElement>(null);
  const previewRequested =
    preferences.composerRichPaste && Boolean(draft) && formattedDraft === draft;
  const previewHtml = useMemo(() => {
    if (!previewRequested) return null;
    const html = composerMarkdown(draft);
    return html === null
      ? null
      : DOMPurify.sanitize(html, {
          USE_PROFILES: { html: true },
          FORBID_TAGS: ["img", "style", "audio", "video", "source", "iframe", "form"],
          FORBID_ATTR: ["href", "src", "srcset", "autofocus", "tabindex"],
        });
  }, [draft, previewRequested]);
  const formatted = previewHtml !== null;
  const [editMenu, setEditMenu] = useState<{ x: number; y: number } | null>(null);
  const closeEditMenu = useCallback(() => setEditMenu(null), []);
  const [dragActive, setDragActive] = useState(false);
  const [sending, setSending] = useState(false);
  const [queueing, setQueueing] = useState(false);
  const [steering, setSteering] = useState(false);
  const [recoveringDraft, setRecoveringDraft] = useState(false);
  const draftRecoveryRef = useRef(false);
  const composerActionRef = useRef(false);
  const [temporaryInstruction, setTemporaryInstruction] = useState("");
  const temporaryInstructionRef = useRef("");
  const [selectedGoalId, setSelectedGoalId] = useState<string | null>(null);
  const selectGoal = useCallback((goalId: string | null) => {
    setSelectedGoalId(goalId);
  }, []);
  useEffect(() => {
    if (session?.id) setSelectedGoalId(null);
  }, [session?.id]);
  const updateTemporaryInstruction = (value: string) => {
    temporaryInstructionRef.current = value;
    setTemporaryInstruction(value);
  };
  const [sendingStartedAt, setSendingStartedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [memoryResult, setMemoryResult] = useState<string | null>(null);
  const [snapshotNotice, setSnapshotNotice] = useState<{ sessionId: string; text: string } | null>(
    null,
  );
  const [approvalFeedback, setApprovalFeedback] = useState("");
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [dismissedApprovalId, setDismissedApprovalId] = useState<string | null>(null);
  const questionId = question?.id ?? null;
  const [commands, setCommands] = useState<CustomCommandView[]>([]);
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [contextOpenRequest, setContextOpenRequest] = useState(0);
  const [renameOpen, setRenameOpen] = useState(false);
  const slashMenuRef = useRef<HTMLDivElement>(null);
  const choices =
    interactionBlocked || chatMode || formatted || slashDismissed === draft
      ? null
      : slashItems(draft, commands, extensions);
  const scrollRef = useRef<HTMLElement>(null);
  const virtualConversationRef = useRef<VirtualConversationHandle>(null);
  const followOutputRef = useRef(true);
  const scrollFrameRef = useRef<number | null>(null);
  const scrollActionsRef = useRef<{ jumpTo: (top: number, follow: boolean) => void } | null>(null);
  const historyHasLaterRef = useRef(Boolean(historyPage?.hasLater));
  historyHasLaterRef.current = Boolean(historyPage?.hasLater);
  const edgeLoadRef = useRef<(direction: number) => void>(() => undefined);
  const historyRestoreGenerationRef = useRef(0);
  const lastHistoryRequestRef = useRef<{
    beforeSeq?: number;
    afterSeq?: number;
    aroundMessageId?: string;
  }>({});
  const historyDestinationRef = useRef<
    | {
        kind: "earlier" | "later";
        sessionId: string;
        anchorId: string | null;
        offset: number;
        height: number;
        top: number;
      }
    | { kind: "latest"; sessionId: string; automatic?: boolean }
    | { kind: "question"; sessionId: string; messageId: string }
    | null
  >(null);
  const sendHistoryIntent = useRef(new HistorySendIntent());
  useLayoutEffect(() => {
    sendHistoryIntent.current.mount(sessionId);
    return () => {
      sendHistoryIntent.current.unmount();
      historyDestinationRef.current = null;
    };
  }, [sessionId]);
  const markHistoryNavigation = useCallback(() => {
    sendHistoryIntent.current.navigate();
    historyRestoreGenerationRef.current += 1;
    const destination = historyDestinationRef.current;
    if (destination && destination.kind !== "earlier" && destination.kind !== "later") {
      historyDestinationRef.current = null;
      onCancelHistoryLoad?.(destination.sessionId);
    }
  }, [onCancelHistoryLoad]);
  const markHistoryNavigationRef = useRef(markHistoryNavigation);
  markHistoryNavigationRef.current = markHistoryNavigation;
  const [followingOutput, setFollowingOutput] = useState(true);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [composerSizing] = useState(composerInputSizing);
  const composerPromptEffects = useRef<ComposerPromptEffectsHandle | null>(null);
  const mentionMenuRef = useRef<HTMLDivElement>(null);
  const composerWrapRef = useRef<HTMLDivElement>(null);
  const [composerOptionsFor, setComposerOptionsFor] = useState<string | null>(null);
  const composerOptionsButton = useRef<HTMLButtonElement>(null);
  const [inlineEffort, setInlineEffort] = useState(false);
  useLayoutEffect(() => {
    const composer = composerWrapRef.current?.querySelector<HTMLElement>(".composer");
    if (!sessionId || !composer) return;
    const update = (width: number) => {
      if (width > 0) setInlineEffort(width >= 760);
    };
    update(composer.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) update(entry.contentRect.width);
    });
    observer.observe(composer);
    return () => observer.disconnect();
  }, [sessionId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Temporary guidance belongs only to the selected conversation.
  useEffect(() => {
    updateTemporaryInstruction("");
  }, [sessionId]);
  useEffect(() => {
    if (!interactionBlocked) return;
    setEditMenu(null);
    setRenameOpen(false);
    setDragActive(false);
  }, [interactionBlocked]);
  useLayoutEffect(() => {
    if (!draftState.ready) return;
    const field = textareaRef.current;
    if (formatted && previewFocusRequested.current) {
      previewRef.current?.focus({ preventScroll: true });
    } else if (!formatted && field && document.activeElement === document.body) {
      field.focus({ preventScroll: true });
    }
    previewFocusRequested.current = false;
    if (!formatted && field) {
      resizeComposerInput(field);
    }
  }, [formatted, draftState.ready]);
  const submittedApprovalRef = useRef<{ id: string } | null>(null);
  const approvalId = approval?.id ?? null;
  const approvalIdRef = useRef(approvalId);
  approvalIdRef.current = approvalId;
  const approvalDetailView = useMemo(
    () => approvalDetailText(approval?.detail),
    [approval?.detail],
  );
  const approvalTool = approvalToolName(approval?.toolName);
  const runtimeStatus = runState?.status ?? null;
  const waitingForRequest = waitingForPendingRequest(
    runtimeStatus,
    session?.status,
    approval,
    question,
  );
  const selectedModel = providers
    .find((provider) => provider.id === session?.providerId)
    ?.models.find((model) => model.id === session?.modelId);
  const reasoningLevels = selectedModel?.reasoningLevels ?? [];
  const reasoningChoice = useSessionChoice(
    JSON.stringify([session?.id, session?.providerId, session?.modelId, reasoningLevels]),
    { level: session?.reasoningLevel ?? null, revision: session?.updatedAt ?? "" },
  );
  const toolDetails = useMemo(() => collectToolDetails(messages), [messages]);
  const truncatedMessageIds = useMemo(
    () => new Set(historyPage?.truncatedMessageIds ?? []),
    [historyPage?.truncatedMessageIds],
  );
  const [selectTranscript] = useState(createTranscriptSelector);
  const transcript = useMemo(
    () => selectTranscript(messages, truncatedMessageIds),
    [messages, truncatedMessageIds, selectTranscript],
  );
  const fallbackQuestions = useMemo<SessionQuestionMarker[]>(
    () =>
      messages
        .filter((message) => message.role === "user")
        .map((message, index) => ({
          id: message.id,
          seq: message.seq,
          ordinal: index + 1,
          title:
            message.parts
              .filter((part) => part.type === "text")
              .map((part) => part.text.split(/\r?\n/, 1)[0]?.trim() ?? "")
              .find(Boolean)
              ?.slice(0, 120) ?? "",
        })),
    [messages],
  );
  const incompatibleAttachments = attachments.filter(
    (attachment) =>
      !selectedModel?.inputModalities.includes(attachmentKindModality(attachment.kind)) &&
      !(
        attachment.kind === "file" &&
        canExtractAttachment(attachment.file.name, attachment.file.type)
      ),
  );
  const effectiveSessionAgentMode =
    session?.agentMode === "work" || agentMode === "work" ? "work" : "code";
  const availableAgentProfiles = agentProfiles.filter(
    (profile) => profile.enabled && profileSupportsAgentMode(profile, effectiveSessionAgentMode),
  );
  const selectedExtensions = selectedExtensionIds
    .map((id) => extensions.find((extension) => extension.id === id))
    .filter((extension): extension is ExtensionView => Boolean(extension?.enabled) && !chatMode);
  const selectedBuiltinCapabilities = chatMode
    ? []
    : builtinCapabilities.filter((capability) => capability.selected);
  const queuedPromptActionsAvailable = Boolean(
    session &&
      !session.parentSessionId &&
      onUpdateQueuedPrompt &&
      onBeginQueuedPromptEdit &&
      onEndQueuedPromptEdit &&
      onRemoveQueuedPrompt &&
      onReplaceQueuedPromptAttachments &&
      onResumeQueuedPrompt,
  );
  const mentionMatch = interactionBlocked || chatMode ? null : /(?:^|\s)@([^\s]*)$/.exec(draft);
  const mentionQuery = formatted ? null : (mentionMatch?.[1]?.toLocaleLowerCase("zh-CN") ?? null);
  const commandPosition = useFloatingPanel(Boolean(choices), textareaRef, slashMenuRef, {
    maxHeight: 360,
    preferAbove: true,
    anchorComposer: true,
  });
  const mentionPosition = useFloatingPanel(mentionQuery !== null, textareaRef, mentionMenuRef, {
    maxHeight: 300,
    preferAbove: true,
    anchorComposer: true,
  });
  const running =
    Boolean(live) ||
    (runtimeStatus
      ? isActiveRuntimeRunStatus(runtimeStatus)
      : session?.status === "running" || session?.status === "waiting_approval");
  const stopRunId = isActiveRuntimeRunStatus(runState?.status) ? runState?.runId : live?.runId;
  const stopPending = stopping || Boolean(localPreparation.current?.cancelled);
  const stopAvailable = Boolean(stopRunId || pendingSubmission || localPreparation.current);
  const requestStop = () => {
    if (!session || stopPending) return;
    if (localPreparation.current) {
      if (localPreparation.cancel(session.id)) return;
    }
    const targetSession = session.id;
    void onStop(targetSession, stopRunId).catch((cause) => {
      if (selectedSessionIdRef.current === targetSession)
        setError(runtimeText(cause instanceof Error ? cause.message : String(cause)));
    });
  };
  const canSteerRun = Boolean(
    session &&
      !session.parentSessionId &&
      running &&
      runtimeStatus === "running" &&
      steeringState?.accepting &&
      steeringState.runId === runState?.runId,
  );
  const steeringBlocker = steeringDraftBlocker(
    draft,
    attachments.length,
    temporaryInstruction,
    steeringState?.messages ?? [],
  );
  const activeToolDetails = useMemo(() => {
    if (!(running || live) || historyPage?.hasLater || activities.length === 0)
      return noActiveToolDetails;
    return collectActiveToolDetails(activities, toolDetails, true);
  }, [running, live, historyPage?.hasLater, activities, toolDetails]);
  const settledDiagnostics = useMemo(() => {
    if (running || live) return [];
    return activities.filter(
      (activity) =>
        activity.toolName === "model_retry" ||
        (activity.status === "failed" && !toolDetailsForActivity(activity, toolDetails)),
    );
  }, [running, live, activities, toolDetails]);
  const displayedActivities = running || live ? activities : settledDiagnostics;
  const reconnectingActivity = useMemo(
    () =>
      [...activities]
        .reverse()
        .find((activity) => activity.toolName === "model_retry" && activity.status === "running"),
    [activities],
  );
  const modelThoughtAllowed = allowsModelThought({
    active: running,
    status: runtimeStatus,
    preparing:
      (sending && !live) ||
      Boolean(localPreparation.current && !localPreparation.current.cancelled),
    stopping: stopPending,
    waitingForRequest,
    compacting: context?.state === "compacting",
    executingTool: activities.some((activity) => activity.status === "running"),
  });
  const activeRunLabel = question
    ? tr("等待回答")
    : approval
      ? tr("等待批准")
      : context?.state === "compacting" && running
        ? tr("正在压缩上下文")
        : reconnectingActivity
          ? runtimeText(reconnectingActivity.title)
          : runtimeStatus && running
            ? runtimeRunStatusLabel(runtimeStatus)
            : activities.some((activity) => activity.status === "running")
              ? tr("正在执行")
              : tr("运行中");

  useEffect(() => {
    const panel = slashMenuRef.current;
    const item = panel?.querySelector<HTMLElement>(`[data-index="${slashIndex}"]`);
    if (panel && item) revealPanelItem(panel, item);
  }, [slashIndex]);

  const restoredNotificationDraftRef = useRef<string | null>(null);
  useEffect(() => {
    setFollowingOutput(true);
    if (!session?.id) return;
    const element = scrollRef.current;
    const content = element?.firstElementChild;
    if (!element || !content) return;
    let previousTop = element.scrollTop;
    let touchY: number | null = null;
    let scrollbarDragging = false;
    let awaitingUserScroll = false;
    followOutputRef.current = true;
    const updatePosition = () => {
      setFollowingOutput(followOutputRef.current);
    };
    const cancelScroll = () => {
      if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
      scrollFrameRef.current = null;
    };
    const pauseFollowing = () => {
      if (element.scrollHeight - element.clientHeight <= 8) return;
      followOutputRef.current = false;
      cancelScroll();
      updatePosition();
    };
    const follow = () => {
      if (!followOutputRef.current || scrollFrameRef.current !== null) return;
      scrollFrameRef.current = requestAnimationFrame(() => {
        scrollFrameRef.current = null;
        if (!followOutputRef.current) return;
        if (content.querySelector(".conversation-empty")) return;
        // Read the bottom once, after layout has settled for this frame. The
        // previous guard read scrollHeight synchronously and then read it again
        // in this callback for every streamed delta.
        const bottom = Math.max(0, element.scrollHeight - element.clientHeight);
        if (bottom - element.scrollTop <= 0) {
          updatePosition();
          return;
        }
        previousTop = bottom;
        element.scrollTop = previousTop;
        updatePosition();
      });
    };
    scrollActionsRef.current = {
      jumpTo: (top, following) => {
        cancelScroll();
        followOutputRef.current = following;
        element.scrollTo({ top: Math.max(0, top), behavior: "instant" });
        // History navigation must retain its explicitly paused follow state.
        previousTop = element.scrollTop;
        updatePosition();
      },
    };
    const onScroll = () => {
      const top = element.scrollTop;
      const direction = Math.sign(top - previousTop);
      const bottom = Math.max(0, element.scrollHeight - element.clientHeight);
      const atBottom = bottom - top <= 8;
      // Content shrinking can clamp scrollTop without any upward reading gesture.
      if (top < previousTop - 1 && previousTop <= bottom + 1) pauseFollowing();
      else if (
        atBottom &&
        !historyHasLaterRef.current &&
        !historyDestinationRef.current &&
        (followOutputRef.current || top > previousTop + 1)
      ) {
        followOutputRef.current = true;
        follow();
      }
      previousTop = top;
      updatePosition();
      const destination = historyDestinationRef.current;
      if (
        (awaitingUserScroll || scrollbarDragging) &&
        destination &&
        (destination.kind === "earlier" || destination.kind === "later")
      ) {
        const anchor = findHistoryAnchor(element);
        destination.anchorId = anchor?.id ?? null;
        destination.offset = anchor?.offset ?? 0;
        destination.height = element.scrollHeight;
        destination.top = top;
      }
      awaitingUserScroll = false;
      if (scrollbarDragging && direction) checkHistoryEdge(direction);
    };
    let edgeFrame: number | null = null;
    const checkHistoryEdge = (direction: number) => {
      if (edgeFrame !== null) cancelAnimationFrame(edgeFrame);
      edgeFrame = requestAnimationFrame(() => {
        edgeFrame = null;
        edgeLoadRef.current(direction);
        awaitingUserScroll = false;
      });
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY !== 0) awaitingUserScroll = true;
      if (event.deltaY !== 0 || event.deltaX !== 0) markHistoryNavigationRef.current();
      if (event.deltaY < 0) pauseFollowing();
      if (event.deltaY !== 0) checkHistoryEdge(Math.sign(event.deltaY));
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input,textarea,select,[contenteditable=true]")) return;
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key))
        markHistoryNavigationRef.current();
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key))
        awaitingUserScroll = true;
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key))
        checkHistoryEdge(
          ["ArrowUp", "PageUp", "Home"].includes(event.key) || (event.key === " " && event.shiftKey)
            ? -1
            : 1,
        );
      if (target === element && ["Home", "End", "PageUp", "PageDown"].includes(event.key)) {
        event.preventDefault();
        const bottom = Math.max(0, element.scrollHeight - element.clientHeight);
        const top =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? bottom
              : element.scrollTop + element.clientHeight * (event.key === "PageUp" ? -0.9 : 0.9);
        scrollActionsRef.current?.jumpTo(top, event.key === "End");
        return;
      }
      if (
        ["ArrowUp", "PageUp", "Home"].includes(event.key) ||
        (event.shiftKey && event.key === " ")
      )
        pauseFollowing();
    };
    const onDisclosure = (event: MouseEvent) => {
      if (
        (event.target as HTMLElement | null)?.closest(
          "summary, .activity-trail__current-main, .activity-trail__current-toggle, .activity-row__diff-toggle",
        )
      ) {
        followOutputRef.current = false;
        cancelScroll();
        updatePosition();
      }
    };
    const onTouchStart = (event: TouchEvent) => {
      touchY = event.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (event: TouchEvent) => {
      const next = event.touches[0]?.clientY ?? null;
      if (next !== null && touchY !== null && next !== touchY) awaitingUserScroll = true;
      if (next !== null && touchY !== null && next !== touchY) markHistoryNavigationRef.current();
      if (next !== null && touchY !== null && next > touchY) pauseFollowing();
      if (next !== null && touchY !== null && next !== touchY)
        checkHistoryEdge(next > touchY ? -1 : 1);
      touchY = next;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target === element && event.pointerType !== "touch") {
        scrollbarDragging = true;
        markHistoryNavigationRef.current();
      }
    };
    const onPointerUp = () => {
      scrollbarDragging = false;
    };
    const resetTouch = () => {
      touchY = null;
    };
    // Observe actual layout growth, including streaming, tool records and loaded images.
    // Follow already coalesces to one scroll frame; paused reads also coalesce so a
    // streamed layout cannot synchronously clone the same follow state each resize.
    let resizeStateFrame: number | null = null;
    const observer = new ResizeObserver(() => {
      if (followOutputRef.current) {
        follow();
        return;
      }
      if (resizeStateFrame !== null) return;
      resizeStateFrame = requestAnimationFrame(() => {
        resizeStateFrame = null;
        if (!followOutputRef.current) updatePosition();
      });
    });
    observer.observe(content);
    observer.observe(element);
    element.addEventListener("scroll", onScroll, { passive: true });
    element.addEventListener("wheel", onWheel, { passive: true });
    element.addEventListener("keydown", onKey);
    element.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    element.addEventListener("click", onDisclosure, true);
    element.addEventListener("touchstart", onTouchStart, { passive: true });
    element.addEventListener("touchmove", onTouchMove, { passive: true });
    element.addEventListener("touchend", resetTouch, { passive: true });
    element.addEventListener("touchcancel", resetTouch, { passive: true });
    follow();
    return () => {
      scrollActionsRef.current = null;
      cancelScroll();
      if (edgeFrame !== null) cancelAnimationFrame(edgeFrame);
      if (resizeStateFrame !== null) cancelAnimationFrame(resizeStateFrame);
      observer.disconnect();
      element.removeEventListener("scroll", onScroll);
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("keydown", onKey);
      element.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      element.removeEventListener("click", onDisclosure, true);
      element.removeEventListener("touchstart", onTouchStart);
      element.removeEventListener("touchmove", onTouchMove);
      element.removeEventListener("touchend", resetTouch);
      element.removeEventListener("touchcancel", resetTouch);
    };
  }, [session?.id]);

  useEffect(() => {
    if (!session?.id) {
      return;
    }
    setError(null);
    restoredNotificationDraftRef.current = null;
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  }, [session?.id]);
  useEffect(() => {
    if (
      interactionBlocked ||
      !draftState.ready ||
      notificationDraft?.sessionId !== sessionId ||
      !notificationDraft
    )
      return;
    if (restoredNotificationDraftRef.current === notificationDraft.id) return;
    restoredNotificationDraftRef.current = notificationDraft.id;
    composerDrafts.update(sessionId, (current) =>
      current.notificationDraftIds.includes(notificationDraft.id)
        ? current
        : {
            ...current,
            text: current.text
              ? `${current.text}\n${notificationDraft.text}`
              : notificationDraft.text,
            formatted: false,
            notificationDraftIds: [...current.notificationDraftIds, notificationDraft.id].slice(
              -128,
            ),
          },
    );
    void composerDrafts
      .flush(sessionId)
      .then(() => window.mingshen.acknowledgeNotificationDraft(notificationDraft.id))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
    setError(notificationDraft.error);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [interactionBlocked, notificationDraft, sessionId, draftState.ready]);
  useEffect(
    () =>
      window.mingshen.onDesktopEvent((event) => {
        if (event.type === "composer-draft-error") setError(event.error ?? tr("草稿保存失败。"));
      }),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    if (!session?.id || chatMode) {
      setCommands([]);
      return;
    }
    void window.mingshen
      .listCustomCommands(session.workspacePath)
      .then((items) => {
        if (!cancelled) {
          setCommands(items);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCommands([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [chatMode, session?.id, session?.workspacePath]);

  useEffect(() => {
    if (approvalId) {
      setApprovalFeedback("");
      setApprovalError(null);
    }
    submittedApprovalRef.current = null;
    setDismissedApprovalId(null);
    setApprovalBusy(false);
  }, [approvalId]);

  useEffect(() => {
    if (approvalId || questionId || waitingForRequest) {
      if (composerWrapRef.current) composerWrapRef.current.scrollTop = 0;
    }
  }, [approvalId, questionId, waitingForRequest]);

  useEffect(() => {
    if (!dismissedApprovalId || dismissedApprovalId !== approvalId) return;
    const timer = window.setTimeout(() => {
      submittedApprovalRef.current = null;
      setDismissedApprovalId(null);
      setApprovalBusy(false);
      setApprovalError(tr("审批提交尚未确认，可重试或刷新请求。"));
      void onSyncPending().catch(() => undefined);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [approvalId, dismissedApprovalId, onSyncPending]);

  useEffect(() => {
    if (waitingForRequest) void onSyncPending().catch(() => undefined);
  }, [waitingForRequest, onSyncPending]);

  const addFiles = useCallback(
    (files: File[]) => {
      if (
        interactionBlockedRef.current ||
        !sessionId ||
        !composerDrafts.state(sessionId).ready ||
        files.length === 0
      ) {
        return;
      }
      if (chatMode) {
        const unsupported = files.filter((file) => !isAllowedChatAttachment(file));
        if (unsupported.length > 0) {
          setError(
            tr(
              "ChatAgent 仅支持 PNG/JPEG/WebP/GIF/BMP/TIFF/AVIF 图片，以及 PDF、DOC/DOCX、XLS/XLSX、PPTX：{0}",
              [unsupported.map((file) => file.name).join("、")],
            ),
          );
          return;
        }
      }
      setError(null);
      void composerDrafts
        .load(sessionId)
        .then(() => {
          if (interactionBlockedRef.current) return;
          const current = composerDrafts.state(sessionId).value.attachments;
          const keys = new Set(current.map((item) => `${item.file.name}:${item.file.size}`));
          const additions = files.filter((file) => {
            const key = `${file.name}:${file.size}`;
            if (keys.has(key)) return false;
            keys.add(key);
            return true;
          });
          if (additions.length === 0) return;
          try {
            validateDraftAttachmentBatch(current, additions);
          } catch (cause) {
            setError(attachmentValidationMessage(cause));
            return;
          }
          setAttachments((current) => {
            const existing = new Set(current.map((item) => `${item.file.name}:${item.file.size}`));
            const next = additions
              .filter((file) => !existing.has(`${file.name}:${file.size}`))
              .map((file) => ({
                id: crypto.randomUUID(),
                file,
                kind: attachmentKindFromFile(file),
              }));
            return [...current, ...next];
          });
        })
        .catch((cause: unknown) =>
          setError(cause instanceof Error ? cause.message : String(cause)),
        );
    },
    [chatMode, sessionId, setAttachments],
  );

  useEffect(() => {
    let dragDepth = 0;
    const hasFiles = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes("Files");
    const onDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) {
        return;
      }
      event.preventDefault();
      if (interactionBlockedRef.current) return;
      dragDepth += 1;
      setDragActive(true);
    };
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) {
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = interactionBlockedRef.current ? "none" : "copy";
      }
    };
    const onDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) {
        return;
      }
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        setDragActive(false);
      }
    };
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) {
        return;
      }
      event.preventDefault();
      dragDepth = 0;
      setDragActive(false);
      addFiles(Array.from(event.dataTransfer?.files ?? []));
    };
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [addFiles]);

  const jumpToMessage = useCallback(
    (messageId: string): boolean => {
      const scroll = scrollRef.current;
      const target = [
        ...(scroll?.querySelectorAll<HTMLElement>(".message--user[data-message-id]") ?? []),
      ].find((element) => element.dataset.messageId === messageId);
      if (!scroll) return false;
      if (!target) {
        const index = transcript.findIndex((entry) =>
          entry.messages.some((message) => message.id === messageId),
        );
        if (index < 0) return false;
        const generation = historyRestoreGenerationRef.current;
        virtualConversationRef.current?.scrollToIndex(index);
        requestAnimationFrame(() => {
          if (
            selectedSessionIdRef.current !== sessionId ||
            historyRestoreGenerationRef.current !== generation
          )
            return;
          const current = scrollRef.current;
          const mounted = [
            ...(current?.querySelectorAll<HTMLElement>("[data-message-id]") ?? []),
          ].find((element) => element.dataset.messageId === messageId);
          if (!current || !mounted) return;
          scrollActionsRef.current?.jumpTo(
            current.scrollTop +
              mounted.getBoundingClientRect().top -
              current.getBoundingClientRect().top -
              20,
            false,
          );
        });
        return true;
      }
      const top =
        scroll.scrollTop +
        target.getBoundingClientRect().top -
        scroll.getBoundingClientRect().top -
        20;
      scrollActionsRef.current?.jumpTo(top, false);
      return true;
    },
    [transcript, sessionId],
  );

  useLayoutEffect(() => {
    const destination = historyDestinationRef.current;
    if (!destination || historyLoading || destination.sessionId !== sessionId) return;
    if (destination.kind === "latest" && destination.automatic) {
      if (historyError) {
        historyDestinationRef.current = null;
        return;
      }
      if (!historyPage || historyPage.hasLater) return;
    }
    const scroll = scrollRef.current;
    if (!scroll) return;
    historyDestinationRef.current = null;
    if (historyError) return;
    if (destination.kind === "question") {
      jumpToMessage(destination.messageId);
    } else if (destination.kind === "latest") {
      scrollActionsRef.current?.jumpTo(scroll.scrollHeight, true);
    } else {
      const restoreGeneration = historyRestoreGenerationRef.current;
      const refineAnchor = () => {
        if (
          selectedSessionIdRef.current !== destination.sessionId ||
          historyRestoreGenerationRef.current !== restoreGeneration
        )
          return;
        const current = scrollRef.current;
        const mounted = current ? historyAnchorElement(current, destination.anchorId) : undefined;
        if (current && mounted)
          scrollActionsRef.current?.jumpTo(
            current.scrollTop +
              mounted.getBoundingClientRect().top -
              current.getBoundingClientRect().top -
              destination.offset,
            false,
          );
      };
      const anchor = historyAnchorElement(scroll, destination.anchorId);
      const index = destination.anchorId
        ? transcript.findIndex((entry) =>
            entry.messages.some((message) => message.id === destination.anchorId),
          )
        : -1;
      if (!anchor && index >= 0 && virtualConversationRef.current) {
        virtualConversationRef.current.scrollToIndex(index);
        requestAnimationFrame(() => {
          refineAnchor();
          requestAnimationFrame(refineAnchor);
        });
        return;
      }
      const top = anchor
        ? scroll.scrollTop +
          anchor.getBoundingClientRect().top -
          scroll.getBoundingClientRect().top -
          destination.offset
        : destination.top +
          (destination.kind === "earlier" ? scroll.scrollHeight - destination.height : 0);
      scrollActionsRef.current?.jumpTo(top, false);
      requestAnimationFrame(() => {
        refineAnchor();
        requestAnimationFrame(refineAnchor);
      });
    }
  }, [historyPage, historyLoading, historyError, jumpToMessage, sessionId, transcript]);

  const loadHistory = (
    query: { beforeSeq?: number; afterSeq?: number; aroundMessageId?: string },
    destination: "earlier" | "later" | "latest" | Pick<SessionQuestionMarker, "id">,
  ) => {
    if (!onLoadHistory || !sessionId) return;
    const edgeRequest = destination === "earlier" || destination === "later";
    if (edgeRequest && (historyLoading || historyDestinationRef.current)) return;
    if (!edgeRequest && (historyLoading || historyDestinationRef.current)) {
      onCancelHistoryLoad?.(sessionId);
      historyDestinationRef.current = null;
    }
    markHistoryNavigation();
    if (scrollRef.current) scrollActionsRef.current?.jumpTo(scrollRef.current.scrollTop, false);
    const scroll = scrollRef.current;
    const anchor = scroll ? findHistoryAnchor(scroll) : null;
    const nextDestination =
      typeof destination === "string"
        ? destination === "latest"
          ? ({ kind: destination, sessionId } as const)
          : ({
              kind: destination,
              sessionId,
              anchorId: anchor?.id ?? null,
              offset: anchor?.offset ?? 0,
              height: scroll?.scrollHeight ?? 0,
              top: scroll?.scrollTop ?? 0,
            } as const)
        : ({ kind: "question", sessionId, messageId: destination.id } as const);
    historyDestinationRef.current = nextDestination;
    lastHistoryRequestRef.current = query;
    void onLoadHistory(sessionId, query).catch(() => {
      if (historyDestinationRef.current === nextDestination) historyDestinationRef.current = null;
    });
  };

  edgeLoadRef.current = (direction) => {
    const scroll = scrollRef.current;
    if (!scroll || historyLoading || historyError || historyDestinationRef.current) return;
    const threshold = Math.max(160, scroll.clientHeight / 2);
    if (
      direction < 0 &&
      scroll.scrollTop <= threshold &&
      historyPage?.hasEarlier &&
      historyPage.firstSeq !== null
    ) {
      loadHistory({ beforeSeq: historyPage.firstSeq }, "earlier");
    } else if (
      direction > 0 &&
      scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= threshold &&
      historyPage?.hasLater &&
      historyPage.lastSeq !== null
    ) {
      loadHistory({ afterSeq: historyPage.lastSeq }, "later");
    }
  };

  const jumpToQuestion = (marker: SessionQuestionMarker) => {
    markHistoryNavigation();
    if (historyDestinationRef.current && sessionId) {
      onCancelHistoryLoad?.(sessionId);
      historyDestinationRef.current = null;
    }
    if (jumpToMessage(marker.id)) return;
    loadHistory({ aroundMessageId: marker.id }, marker);
  };

  const simpleBackdropEligible =
    appearanceReady && !compact && activeStyle === "simple" && preferences.motion !== "off";
  const flowEligible =
    backdropIdle &&
    appearanceReady &&
    !compact &&
    preferences.motion !== "off" &&
    !(orbit && preferences.orbitStaticBackground) &&
    !interactionBlocked &&
    !running &&
    !sending &&
    !stopping &&
    !pendingSubmission &&
    !localPreparation.current &&
    !approval &&
    !question &&
    !historyLoading &&
    !historyError &&
    !creatingSession &&
    !renameOpen &&
    !dragActive;

  if (!session) {
    return (
      <main
        className={`chat-view chat-view--empty${chatMode ? " chat-view--conversation" : ""}${compact ? " chat-view--quick" : ""}`}
        data-agent-mode={agentMode}
        data-workspace-home={!compact ? "true" : undefined}
      >
        {simpleBackdropEligible ? <WorkbenchField kind="simple" /> : null}
        <WorkspaceLaunchpad
          mode={homeMode}
          interfaceStyle={activeStyle}
          compact={compact}
          sceneEnabled={flowEligible}
          creating={creatingSession}
          locked={interactionBlocked}
          hasModels={providers.some((provider) => provider.models.length > 0)}
          onNew={onNewSession}
          onModels={() => onOpenSettings("providers")}
          onOpenScheduler={onOpenScheduler}
        />
      </main>
    );
  }

  const send = async () => {
    if (interactionBlockedRef.current || !draftState.ready) return;
    if (draftState.error) {
      setError(tr("请先处理草稿同步错误。"));
      return;
    }
    const submitted = composerDrafts.state(session.id).value;
    const text = submitted.text.trim();
    if (
      (!text && submitted.attachments.length === 0) ||
      sending ||
      running ||
      pendingSubmission ||
      localPreparation.current ||
      composerActionRef.current
    ) {
      return;
    }
    const builtin = chatMode ? null : parseBuiltinCommand(text);
    if (builtin) {
      if (attachments.length) {
        setError(tr("请先移除附件，再执行聊天命令。"));
        return;
      }
      await executeBuiltin(builtin.command, builtin.argument);
      return;
    }
    if (!selectedModel) {
      setError(tr("\u8BF7\u5148\u4E3A\u5F53\u524D\u4F1A\u8BDD\u9009\u62E9\u6A21\u578B\u3002"));
      return;
    }
    if (incompatibleAttachments.length > 0) {
      setError(
        tr(
          "\u5F53\u524D\u6A21\u578B\u4E0D\u652F\u6301\u4EE5\u4E0B\u9644\u4EF6\u7C7B\u578B\uFF1A{0}",
          [incompatibleAttachments.map((attachment) => attachment.file.name).join("、")],
        ),
      );
      return;
    }
    try {
      validateDraftAttachmentBatch(submitted.attachments);
    } catch (cause) {
      setError(attachmentValidationMessage(cause));
      return;
    }

    composerActionRef.current = true;
    const preparation = localPreparation.begin(session.id);
    if (!preparation) {
      composerActionRef.current = false;
      return;
    }
    const historyIntent = sendHistoryIntent.current.capture(session.id);
    setSending(true);
    setSendingStartedAt(Date.now());
    setError(null);
    updateModePreparation(session.id, true);
    let submittedToRun = false;
    try {
      await composerDrafts.flush(session.id);
      if (preparation.cancelled) return;
      if (composerDrafts.state(session.id).value.revision !== submitted.revision)
        throw new Error(tr("草稿已更改，请检查后重新发送。"));
      const submittedInstruction = temporaryInstruction.trim();
      const preparedAttachments = await Promise.all(
        submitted.attachments.map((attachment) =>
          prepareChatAttachment(
            attachment.file,
            attachment.kind,
            !chatMode,
            attachment.dataUrl,
            attachment.path,
          ),
        ),
      );
      if (preparation.cancelled) return;
      localPreparation.finish(session.id, preparation);
      await onSend(
        text,
        preparedAttachments,
        submitted.revision,
        submittedInstruction ? { temporaryInstruction: submittedInstruction } : undefined,
        selectedGoalId ?? undefined,
      );
      submittedToRun = true;
      if (
        onLoadHistory &&
        selectedSessionIdRef.current === session.id &&
        sendHistoryIntent.current.accept(historyIntent, session.id)
      ) {
        historyDestinationRef.current = { kind: "latest", sessionId: session.id, automatic: true };
        void onLoadHistory(session.id, {}).catch(() => undefined);
      }
      updateTemporaryInstruction("");
      await composerDrafts.accepted(session.id, submitted.revision);
      if (selectedSessionIdRef.current === session.id) {
        const acceptedDraft = composerDrafts.state(session.id).value;
        if (!acceptedDraft.text && acceptedDraft.attachments.length === 0)
          composerPromptEffects.current?.accepted(text);
      }
      resetComposerInputHeight(textareaRef.current);
    } catch (cause) {
      setError(
        submittedToRun
          ? tr("内容已提交，但草稿同步失败。请先重试草稿同步，避免重复发送。")
          : runtimeText(cause instanceof Error ? cause.message : String(cause)),
      );
    } finally {
      localPreparation.finish(session.id, preparation);
      updateModePreparation(session.id, false);
      composerActionRef.current = false;
      setSending(false);
      setSendingStartedAt(null);
    }
  };

  const queueCurrentDraft = async () => {
    if (
      interactionBlockedRef.current ||
      !onAddQueuedPrompt ||
      session.parentSessionId ||
      !draftState.ready ||
      draftState.error ||
      composerActionRef.current ||
      queueing ||
      sending ||
      !running ||
      queuedPrompts.length >= MAX_QUEUED_PROMPTS
    ) {
      return;
    }
    const submitted = composerDrafts.state(session.id).value;
    const text = submitted.text.trim();
    if (!text && submitted.attachments.length === 0) return;
    if (!selectedModel) {
      setError(tr("请先为当前会话选择模型。"));
      return;
    }
    if (incompatibleAttachments.length > 0) {
      setError(
        tr("当前模型不支持以下附件类型：{0}", [
          incompatibleAttachments.map((attachment) => attachment.file.name).join("、"),
        ]),
      );
      return;
    }
    if (!chatMode && parseBuiltinCommand(text)) {
      setError(tr("聊天命令不能加入下一轮队列。"));
      return;
    }
    try {
      validateDraftAttachmentBatch(submitted.attachments);
    } catch (cause) {
      setError(attachmentValidationMessage(cause));
      return;
    }

    composerActionRef.current = true;
    setQueueing(true);
    setError(null);
    updateModePreparation(session.id, true);
    let submittedToQueue = false;
    try {
      await composerDrafts.flush(session.id);
      if (composerDrafts.state(session.id).value.revision !== submitted.revision)
        throw new Error(tr("草稿已更改，请检查后重新发送。"));
      const submittedInstruction = temporaryInstruction.trim();
      const preparedAttachments = await Promise.all(
        submitted.attachments.map((attachment) =>
          prepareChatAttachment(
            attachment.file,
            attachment.kind,
            !chatMode,
            attachment.dataUrl,
            attachment.path,
          ),
        ),
      );
      await onAddQueuedPrompt(
        text,
        preparedAttachments,
        submittedInstruction ? { temporaryInstruction: submittedInstruction } : undefined,
      );
      submittedToQueue = true;
      updateTemporaryInstruction("");
      await composerDrafts.clearIfCurrent(session.id, submitted.revision);
      resetComposerInputHeight(textareaRef.current);
      textareaRef.current?.focus();
    } catch (cause) {
      setError(
        submittedToQueue
          ? tr("内容已加入队列，但草稿同步失败。请先重试草稿同步，避免重复发送。")
          : runtimeText(cause instanceof Error ? cause.message : String(cause)),
      );
    } finally {
      updateModePreparation(session.id, false);
      composerActionRef.current = false;
      setQueueing(false);
    }
  };

  const steerCurrentDraft = async () => {
    if (
      interactionBlockedRef.current ||
      composerActionRef.current ||
      steering ||
      sending ||
      queueing ||
      !draftState.ready
    )
      return;
    if (draftState.error) {
      setError(tr("请先处理草稿同步错误。"));
      return;
    }
    if (!canSteerRun || !steeringState) {
      setError(tr("当前运行暂不接受补充内容，草稿已保留。"));
      return;
    }
    const submitted = composerDrafts.state(session.id).value;
    const text = submitted.text.trim();
    const blocker = steeringDraftBlocker(
      submitted.text,
      submitted.attachments.length,
      temporaryInstructionRef.current,
      steeringState.messages,
    );
    if (blocker) {
      setError(blocker);
      return;
    }
    const key = JSON.stringify([session.id, steeringState.runId, submitted.revision, text]);
    let requestId = steeringRequests.get(key);
    if (!requestId) {
      requestId = crypto.randomUUID();
      steeringRequests.set(key, requestId);
      if (steeringRequests.size > 128) {
        const oldest = steeringRequests.keys().next().value;
        if (oldest !== undefined) steeringRequests.delete(oldest);
      }
    }
    composerActionRef.current = true;
    setSteering(true);
    setError(null);
    updateModePreparation(session.id, true);
    let submittedToRun = false;
    try {
      await composerDrafts.flush(session.id);
      if (composerDrafts.state(session.id).value.revision !== submitted.revision)
        throw new Error(tr("草稿已更改，请检查后重新发送补充内容。"));
      await window.mingshen.steerRun({
        sessionId: session.id,
        runId: steeringState.runId,
        requestId,
        text,
        draftRevision: submitted.revision,
      });
      submittedToRun = true;
      await composerDrafts.accepted(session.id, submitted.revision);
      steeringRequests.delete(key);
      if (selectedSessionIdRef.current === session.id) textareaRef.current?.focus();
    } catch (cause) {
      if (selectedSessionIdRef.current === session.id)
        setError(
          submittedToRun
            ? tr("内容已提交，但草稿同步失败。请先重试草稿同步，避免重复发送。")
            : runtimeText(cause instanceof Error ? cause.message : String(cause)),
        );
    } finally {
      updateModePreparation(session.id, false);
      composerActionRef.current = false;
      setSteering(false);
    }
  };

  const applyPolishedDraft = (input: {
    originalText: string;
    originalRevision: string;
    polishedText: string;
  }) => {
    if (interactionBlockedRef.current || !sessionId) return;
    composerDrafts.update(sessionId, (current) =>
      current.revision === input.originalRevision && current.text === input.originalText
        ? { ...current, text: input.polishedText, formatted: false }
        : current,
    );
  };

  const recoverDraft = async (resolution?: "overwrite" | "reload") => {
    if (interactionBlockedRef.current || draftRecoveryRef.current) return;
    draftRecoveryRef.current = true;
    setRecoveringDraft(true);
    updateModePreparation(session.id, true);
    try {
      if (resolution) await composerDrafts.resolveConflict(session.id, resolution);
      else {
        await composerDrafts.flush(session.id);
        if (selectedSessionIdRef.current === session.id) setError(null);
      }
    } catch {
      // The draft store retains the recovery error for the existing UI.
    } finally {
      updateModePreparation(session.id, false);
      draftRecoveryRef.current = false;
      setRecoveringDraft(false);
    }
  };

  const replaceQueuedAttachments = async (itemId: string, text: string, files: File[]) => {
    if (!onReplaceQueuedPromptAttachments || !files.length) return;
    if (!selectedModel) {
      throw new Error(tr("请先为当前会话选择模型。"));
    }
    try {
      validateChatAttachmentBatch(files);
    } catch (cause) {
      throw new Error(attachmentValidationMessage(cause));
    }
    if (chatMode) {
      const unsupported = files.find(
        (file) => !isAllowedChatAttachment({ name: file.name, type: file.type }),
      );
      if (unsupported) {
        throw new Error(tr("ChatAgent 不支持附件「{0}」。", [unsupported.name]));
      }
    }
    const unsupported = files.find((file) => {
      const kind = attachmentKindFromFile(file);
      return (
        !selectedModel.inputModalities.includes(attachmentKindModality(kind)) &&
        !(kind === "file" && canExtractAttachment(file.name, file.type))
      );
    });
    if (unsupported) {
      throw new Error(tr("当前模型不支持以下附件类型：{0}", [unsupported.name]));
    }
    const prepared = await Promise.all(
      files.map((file) => prepareChatAttachment(file, attachmentKindFromFile(file), !chatMode)),
    );
    await onReplaceQueuedPromptAttachments(itemId, text, prepared);
  };

  const executeBuiltin = async (command: BuiltinCommand, argument = "") => {
    if (interactionBlockedRef.current || !draftState.ready) return;
    const submittedRevision = composerDrafts.state(session.id).value.revision;
    setSlashIndex(0);
    if (sending) return;
    if (running && !["status", "skills", "plugins", "mcp"].includes(command)) {
      setError(tr("请等待当前任务完成或停止后再执行此命令。"));
      return;
    }
    if (attachments.length) {
      setError(tr("请先移除附件，再执行聊天命令。"));
      return;
    }
    setSending(true);
    setError(null);
    try {
      switch (command) {
        case "snapshot": {
          setSnapshotNotice(null);
          if (!session.workspacePath)
            throw new Error(tr("当前对话没有工作目录，无法创建文件快照。"));
          const snapshot = await window.mingshen.createSnapshot(session.id);
          if (selectedSessionIdRef.current === session.id) {
            setSnapshotNotice({
              sessionId: session.id,
              text: tr("已创建完整文件快照，包含 {0} 个文件。可在设置的文件快照中查看或恢复。", [
                snapshot.fileCount,
              ]),
            });
          }
          break;
        }
        case "remember":
        case "forget":
        case "memory":
          if (command === "memory" && !argument) {
            onOpenSettings("project");
            break;
          }
          if (!argument) {
            setDraft(`/${command} `);
            textareaRef.current?.focus();
            return;
          }
          if (
            command === "forget" &&
            !(await confirm({
              title: tr("删除项目记忆？"),
              description: argument,
              confirmLabel: tr("删除"),
              tone: "danger",
            }))
          )
            return;
          setMemoryResult(
            await window.mingshen.projectMemoryCommand(session.id, `/${command} ${argument}`),
          );
          break;
        case "compact":
          await onCompact(session.id);
          break;
        case "fork":
          await onFork(session.id);
          break;
        case "rename":
          if (argument) await onPatch({ sessionId: session.id, title: argument });
          else setRenameOpen(true);
          break;
        case "archive":
          if (
            !(await confirm({
              title: tr("归档当前聊天？"),
              description: tr("聊天将从侧栏隐藏，可随时从设置中的已归档会话恢复。"),
              confirmLabel: tr("归档"),
            }))
          )
            return;
          await onPatch({ sessionId: session.id, archived: true });
          break;
        case "status":
          setContextOpenRequest((value) => value + 1);
          break;
        case "skills":
        case "plugins":
          setDraft(`/${command} `);
          return;
        case "mcp":
          onOpenSettings("mcp");
          break;
        case "plan": {
          const plan = agentProfiles.find((profile) => profile.enabled && profile.role === "plan");
          if (!plan) throw new Error(tr("没有已启用的计划 Agent，请在设置中启用。"));
          await onPatch({ sessionId: session.id, agentProfileId: plan.id });
          break;
        }
      }
      await composerDrafts.clearIfCurrent(session.id, submittedRevision);
      resetComposerInputHeight(textareaRef.current);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(false);
    }
  };

  const selectSlashItem = async (item: SlashItem) => {
    if (interactionBlockedRef.current) return;
    setSlashIndex(0);
    if (item.kind === "builtin" && item.command) {
      await executeBuiltin(item.command);
      return;
    }
    if (item.kind === "custom") {
      setDraft(`${item.name} `);
      textareaRef.current?.focus();
      return;
    }
    if (item.kind === "manage") {
      setDraft("");
      onOpenSettings("extensions");
      return;
    }
    if (item.extension) {
      const submittedRevision = composerDrafts.state(session.id).value.revision;
      setSending(true);
      setError(null);
      try {
        await onToggleExtension(
          item.extension.id,
          !selectedExtensionIds.includes(item.extension.id),
        );
        await composerDrafts.clearIfCurrent(session.id, submittedRevision);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setSending(false);
        textareaRef.current?.focus();
      }
    }
  };

  const decideApproval = async (decision: ApprovalDecision["decision"], rememberForMs?: number) => {
    if (!approval) {
      return;
    }
    if (submittedApprovalRef.current?.id === approval.id) {
      return;
    }
    if (
      decision === "full_access" &&
      !(await confirm({
        title: tr("将此项目切换为完全访问？"),
        description: tr(
          "主 Agent、子 Agent 和团队成员将直接执行允许的命令和文件操作，包括正在等待你批准的操作。同一工作目录内的现有和新会话都会继承。机器策略、禁用规则和致命命令保护仍然生效。",
        ),
        confirmLabel: tr("切换为完全访问"),
        tone: "danger",
      }))
    )
      return;
    if (approvalIdRef.current !== approval.id || submittedApprovalRef.current?.id === approval.id)
      return;
    const submission = { id: approval.id };
    submittedApprovalRef.current = submission;
    setDismissedApprovalId(approval.id);
    setApprovalBusy(true);
    setApprovalError(null);
    try {
      await onApprovalDecision({
        approvalId: approval.id,
        decision,
        ...(decision === "deny" && approvalFeedback.trim()
          ? {
              feedback: approvalFeedback.trim().slice(0, APPROVAL_FEEDBACK_MAX_LENGTH),
            }
          : {}),
        ...(rememberForMs ? { rememberForMs } : {}),
      });
      if (submittedApprovalRef.current === submission) setApprovalFeedback("");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (
        submittedApprovalRef.current === submission &&
        approvalIdRef.current === approval.id &&
        !message.includes("已经处理")
      ) {
        submittedApprovalRef.current = null;
        setDismissedApprovalId(null);
        setApprovalBusy(false);
        setApprovalError(message);
      }
    } finally {
      if (submittedApprovalRef.current === submission) setApprovalBusy(false);
    }
  };

  const automaticApproval = async () => {
    const requestId = approvalId;
    setApprovalBusy(true);
    setApprovalError(null);
    try {
      await window.mingshen.startAutomaticApproval(session.id);
    } catch (cause) {
      if (approvalIdRef.current !== requestId) return;
      const message = cause instanceof Error ? cause.message : String(cause);
      if (message.includes("APPROVAL_MODEL_REQUIRED")) {
        const open = await confirm({
          title: tr("请先配置审批模型"),
          description: tr(
            "自动审批需要一个可用的供应商和模型。请在设置的权限与安全中选择并保存审批模型。",
          ),
          confirmLabel: tr("打开设置"),
        });
        if (open) onOpenSettings("permissions");
      } else setApprovalError(message);
    } finally {
      if (approvalIdRef.current === requestId) setApprovalBusy(false);
    }
  };

  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (interactionBlockedRef.current) return;
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (running && event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void steerCurrentDraft();
      return;
    }
    if (choices) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setSlashDismissed(draft);
        return;
      }
      if (["ArrowDown", "ArrowUp"].includes(event.key) && choices.length) {
        event.preventDefault();
        setSlashIndex(
          (index) =>
            (index + (event.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length,
        );
        return;
      }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        const item = choices[slashIndex] ?? choices[0];
        if (item) void selectSlashItem(item);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (running) void steerCurrentDraft();
      else void send();
    }
  };

  const editDraft = () => {
    if (interactionBlockedRef.current) return;
    flushSync(() => setFormattedDraft(null));
    textareaRef.current?.focus({ preventScroll: true });
  };
  const onPreviewKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (interactionBlockedRef.current || sending) return;
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if ((event.ctrlKey || event.metaKey) && ["a", "x"].includes(event.key.toLowerCase())) {
      event.preventDefault();
      editDraft();
      if (event.key.toLowerCase() === "a") textareaRef.current?.select();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (running) void steerCurrentDraft();
      else void send();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      editDraft();
      return;
    }
    // Focus the mounted native editor before the browser handles text/IME/undo.
    if (
      event.key.length === 1 ||
      ["Backspace", "Delete", "Enter", "Process", "Unidentified"].includes(event.key) ||
      event.keyCode === 229
    ) {
      if (
        (event.ctrlKey || event.metaKey) &&
        !["z", "y", "x", "v"].includes(event.key.toLowerCase())
      )
        return;
      editDraft();
    }
  };

  const choiceValue = (value: SessionView) => ({
    level: value.reasoningLevel,
    revision: value.updatedAt,
  });
  const choiceFailure = (cause: unknown) =>
    setError(cause instanceof Error ? cause.message : String(cause));
  const recoverReasoningChoice = async () => {
    const current = await window.mingshen.getSession(session.id);
    return current &&
      current.providerId === session.providerId &&
      current.modelId === session.modelId
      ? choiceValue(current)
      : null;
  };

  const changeModel = async (
    selection: { providerId: string; configId: string },
    next: ModelConfig,
  ) => {
    if (reasoningChoice.queue.snapshot().changingModel) return;
    const nextReasoning =
      next.reasoningLevels.find((level) => level === reasoningChoice.level && level !== "none") ??
      next.reasoningLevels.find((level) => level !== "none") ??
      next.reasoningLevels[0] ??
      null;
    await reasoningChoice.queue
      .replaceModel(
        async () =>
          choiceValue(
            await onPatch({
              sessionId: session.id,
              providerId: selection.providerId,
              modelId: selection.configId,
              reasoningLevel: nextReasoning,
            }),
          ),
        choiceFailure,
        recoverReasoningChoice,
      )
      .catch(() => undefined);
  };

  const changeReasoningIndex = async (index: number) => {
    const level = reasoningLevels[index];
    if (running || level === undefined) return;
    await reasoningChoice.queue
      .choose(
        level,
        async () => choiceValue(await onPatch({ sessionId: session.id, reasoningLevel: level })),
        choiceFailure,
        recoverReasoningChoice,
      )
      .catch(() => undefined);
  };

  const chooseWorkspace = async () => {
    const path = await window.mingshen.chooseWorkspace();
    if (!path) {
      return;
    }
    try {
      if (!(await window.mingshen.getProjectTrust(path))) {
        const trusted = await confirm({
          title: tr("\u662F\u5426\u4FE1\u4EFB\u6B64\u5DE5\u4F5C\u76EE\u5F55"),
          description: tr(
            "\u4FE1\u4EFB\u540E\u5141\u8BB8\u9879\u76EE\u7EA7 AGENTS.md\u3001\u63D2\u4EF6 MCP \u548C\u663E\u5F0F\u542F\u7528\u7684 Shell Hook \u5728\u6B64\u76EE\u5F55\u8FD0\u884C\u3002\u6587\u4EF6\u64CD\u4F5C\u4ECD\u9075\u5B88\u5F53\u524D\u6743\u9650\u6A21\u5F0F\u3002",
          ),

          confirmLabel: tr("\u4FE1\u4EFB\u9879\u76EE"),
          cancelLabel: tr("\u6682\u4E0D\u4FE1\u4EFB"),
        });
        if (trusted) {
          await window.mingshen.setProjectTrust(path, true);
        }
      }
      await onPatch({ sessionId: session.id, workspacePath: path });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const reasoningIndex = Math.max(
    0,
    reasoningLevels.indexOf(reasoningChoice.level ?? reasoningLevels[0] ?? ""),
  );
  const elapsedStartedAt =
    sending && !running
      ? sendingStartedAt
      : runState
        ? Date.parse(runState.startedAt)
        : (live?.startedAt ?? sendingStartedAt);
  const elapsedEndedAt =
    running || sending
      ? null
      : Date.parse(runState?.completedAt ?? session.updatedAt ?? "") || Date.now();
  const liveFileChanges = new Map<string, FileChange>();
  for (const change of activities
    .map((activity) => activity.fileChange)
    .filter((value): value is FileChange => Boolean(value))) {
    const previous = liveFileChanges.get(change.path);
    liveFileChanges.set(change.path, {
      ...change,
      changeType:
        previous?.changeType === "created" && change.changeType === "modified"
          ? "created"
          : change.changeType,
      ...combineFileChangeCounts(previous, change),
    });
  }
  const liveChangeCount = liveFileChanges.size;
  const liveAdditions = [...liveFileChanges.values()].reduce(
    (total, change) => total + change.additions,
    0,
  );
  const liveDeletions = [...liveFileChanges.values()].reduce(
    (total, change) => total + change.deletions,
    0,
  );
  const liveCountsIncomplete = [...liveFileChanges.values()].some(
    (change) => change.countsIncomplete,
  );
  const presentedRunState = visualRunState({
    question: Boolean(question),
    active: running || sending,
    runStatus: approval ? "waiting_approval" : (runtimeStatus ?? undefined),
    sessionStatus: session.status,
  });
  const statusLabel = question
    ? tr("等待回答")
    : approval || runtimeStatus === "waiting_approval"
      ? tr("\u7B49\u5F85\u6279\u51C6")
      : runtimeStatus
        ? runtimeRunStatusLabel(runtimeStatus)
        : session.status === "running"
          ? tr("\u6B63\u5728\u6267\u884C")
          : session.status === "error"
            ? tr("\u6267\u884C\u5931\u8D25")
            : session.status === "interrupted"
              ? tr("\u5DF2\u4E2D\u65AD")
              : tr("\u5C31\u7EEA");

  const applyStarterPrompt = (text: string) => {
    if (interactionBlockedRef.current || !draftState.ready) return;
    setDraft((current) => (current ? `${current}\n\n${text}` : text));
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      resizeComposerInput(textareaRef.current);
    });
  };
  const permissionControls = (
    <>
      <label className={`compact-control${orbit ? " orbit-permission-mode" : ""}`}>
        {orbit ? <ShieldCheck size={14} aria-hidden="true" /> : null}
        <span className={orbit ? "visually-hidden" : undefined}>{tr("\u6743\u9650")}</span>
        <select
          value={
            session.permissionMode === "request_approval" && session.approvalMode === "automatic"
              ? "automatic"
              : session.permissionMode
          }
          onChange={(event) =>
            event.target.value === "automatic"
              ? void automaticApproval()
              : void onPatch({
                  sessionId: session.id,
                  permissionMode: event.target.value as SessionView["permissionMode"],
                  approvalMode: "manual",
                }).catch((cause) => setError(String(cause)))
          }
        >
          <option value="request_approval">{tr("\u8BF7\u6C42\u6279\u51C6")}</option>
          <option value="automatic">{tr("自动审批")}</option>
          <option value="full_access">{tr("\u5B8C\u5168\u8BBF\u95EE")}</option>
        </select>
      </label>
      <details className="permission-details">
        <summary title={tr("隔离与安全")}>
          {session.executionMode === "docker"
            ? "Docker"
            : session.executionMode === "worktree"
              ? "Worktree"
              : tr("隔离")}
          <ChevronDown size={12} />
        </summary>
        <div>
          <label className="compact-control">
            <span>{tr("\u9694\u79BB")}</span>
            <select
              value={session.executionMode}
              disabled={running}
              onChange={(event) =>
                void onPatch({
                  sessionId: session.id,
                  executionMode: event.target.value as SessionView["executionMode"],
                })
              }
            >
              <option value="host">
                {tr(
                  session.permissionMode === "request_approval" ? "Windows 原生沙箱" : "当前工作区",
                )}
              </option>
              <option value="worktree">Git worktree</option>
              <option value="docker">Docker</option>
            </select>
          </label>
          <label className="compact-check">
            <input
              type="checkbox"
              checked={session.patchOnly}
              disabled={running}
              onChange={(event) =>
                void onPatch({ sessionId: session.id, patchOnly: event.target.checked })
              }
            />
            <span>{tr("\u4EC5\u8865\u4E01")}</span>
          </label>
        </div>
      </details>
    </>
  );

  const optionsOpen = composerOptionsFor === session.id;
  const hasConversationContent = messages.length > 0 || (historyPage?.total ?? 0) > 0;
  const showHome =
    !hasConversationContent &&
    !live &&
    !running &&
    !sending &&
    !approval &&
    !question &&
    !historyLoading &&
    !historyError;
  const optionsLabel = getLocale() === "en" ? "More composer options" : "更多输入选项";
  const effortControl = isSolidInterfaceStyle(activeStyle) ? (
    <SolidReasoningMenu
      key={`${session.id}:${session.providerId}:${session.modelId}`}
      levels={reasoningLevels}
      value={reasoningIndex}
      valueLabel={reasoningChoice.level ?? tr("不设置")}
      disabled={running || sending || reasoningChoice.changingModel}
      collapsible={!inlineEffort && !compact}
      onChange={(index) => void changeReasoningIndex(index)}
    />
  ) : orbit && !compact ? (
    <ReasoningOptionWheel
      key={`${session.id}:${session.providerId}:${session.modelId}`}
      levels={reasoningLevels}
      value={reasoningIndex}
      valueLabel={reasoningChoice.level ?? tr("不设置")}
      disabled={running || sending || reasoningChoice.changingModel}
      collapsible={!inlineEffort}
      onChange={(index) => void changeReasoningIndex(index)}
    />
  ) : (
    <BalanceSlider
      key={`${session.id}:${session.providerId}:${session.modelId}`}
      levels={reasoningLevels}
      value={reasoningIndex}
      valueLabel={reasoningChoice.level ?? tr("不设置")}
      disabled={running || reasoningChoice.changingModel}
      collapsible={!inlineEffort && !compact}
      onChange={(index) => void changeReasoningIndex(index)}
    />
  );
  const sessionHome = showHome ? (
    <EmptySessionHome
      mode={homeMode}
      interfaceStyle={activeStyle}
      compact={compact}
      session={session}
      model={selectedModel?.displayName}
      sceneEnabled={flowEligible}
      onOpenScheduler={onOpenScheduler}
      disabled={interactionBlocked || !draftState.ready}
      onStarter={applyStarterPrompt}
    />
  ) : null;

  return (
    <main
      className={`chat-view${compact ? " chat-view--quick" : ""}${dragActive ? " chat-view--drag-active" : ""}${question ? " chat-view--question" : ""}${canSteerRun ? " chat-view--steer-available" : ""}`}
      data-testid="chat-view"
      data-agent-mode={agentMode}
      data-compact={compact ? "true" : "false"}
      data-run-state={presentedRunState}
      data-workspace-home={showHome && !compact ? "true" : undefined}
      data-simple-reading={
        !compact && !orbit && (hasConversationContent || (historyLoading && !historyPage))
          ? "true"
          : undefined
      }
    >
      {simpleBackdropEligible ? <WorkbenchField kind="simple" /> : null}
      {dragActive ? (
        <div className="drag-drop-overlay" aria-hidden="true">
          <span className="drag-drop-overlay__icon">
            <ComposerUploadGlyph />
          </span>
          <strong>{tr("\u91CA\u653E\u4EE5\u4E0A\u4F20\u9644\u4EF6")}</strong>
          <small>{tr("\u5355\u4E2A\u6587\u4EF6\u4E0D\u8D85\u8FC7 25 MiB")}</small>
        </div>
      ) : null}
      {session.parentSessionId ? (
        <button
          className="parent-session-link"
          type="button"
          onClick={() => onSelectSession(session.parentSessionId as string)}
        >
          <ArrowLeft size={14} />
          {tr("返回父会话")}
        </button>
      ) : null}
      <div className="conversation-viewport conversation-viewport--tasks">
        {messages.length > 0 ? (
          <OrbitScene enabled={!compact} backdrop suspended={!flowEligible} />
        ) : null}
        <section
          className="conversation-scroll"
          ref={scrollRef}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Scrollable history needs keyboard focus for Page Up/Down.
          tabIndex={0}
          aria-label={tr("会话记录")}
        >
          <div className="conversation">
            {compact ? sessionHome : null}
            {onLoadHistory && (historyLoading || historyError) ? (
              <div className="conversation-history-controls" role="status">
                {historyLoading ? <span>{tr("正在加载会话记录…")}</span> : null}
                {historyError ? (
                  <>
                    <span role="alert">{historyError}</span>
                    <button
                      className="btn btn--secondary"
                      type="button"
                      disabled={historyLoading}
                      onClick={() => {
                        const query = lastHistoryRequestRef.current;
                        const destination =
                          query.beforeSeq !== undefined
                            ? "earlier"
                            : query.afterSeq !== undefined
                              ? "later"
                              : query.aroundMessageId
                                ? { id: query.aroundMessageId }
                                : "latest";
                        loadHistory(query, destination);
                      }}
                    >
                      {tr("重试")}
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
            <ConversationHistory
              key={`history:${session.id}`}
              items={transcript}
              scrollRef={scrollRef}
              virtualRef={virtualConversationRef}
              sessionId={session.id}
              child={Boolean(session.parentSessionId)}
              workspacePath={session.workspacePath}
              orbit={orbit}
              messages={messages}
              toolDetails={toolDetails}
              activeToolDetails={activeToolDetails}
              truncatedMessageIds={truncatedMessageIds}
              onOpenWorkspace={onOpenWorkspace}
              onRewriteMessage={onRewriteMessage}
              onModePreparationChange={updateModePreparation}
              rewriteDisabled={
                running || sending || queueing || steering || recoveringDraft || interactionBlocked
              }
              editingLocked={interactionBlocked}
              onOpenError={setError}
              onOpenFile={onOpenFile}
              allowLocalFiles={!chatMode}
            />

            {!historyPage?.hasLater && live ? (
              <StreamingTail
                store={liveStore}
                session={session}
                orbit={orbit}
                chatMode={chatMode}
                modelThoughtAllowed={modelThoughtAllowed}
                onOpenError={setError}
                onOpenFile={onOpenFile}
              />
            ) : null}
            {!historyPage?.hasLater &&
            (displayedActivities.length > 0 || verificationActivities.length > 0) ? (
              <>
                <ActivityTrail
                  key={
                    live?.runId ??
                    displayedActivities[0]?.runId ??
                    verificationActivities[0]?.commandId
                  }
                  orbit={orbit}
                  activities={displayedActivities}
                  verifications={verificationActivities}
                  toolDetails={toolDetails}
                  messages={messages}
                  onOpenFile={onOpenFile}
                  settled={!running && !live}
                />
                {running && liveChangeCount > 0 ? (
                  <button className="live-change-summary" type="button" onClick={onOpenWorkspace}>
                    <FilePenLine aria-hidden="true" size={15} />
                    <strong>
                      {liveChangeCount}
                      {tr("\u4E2A\u6587\u4EF6\u5DF2\u66F4\u6539")}
                    </strong>
                    <FileChangeCounts
                      additions={liveAdditions}
                      deletions={liveDeletions}
                      countsIncomplete={liveCountsIncomplete}
                      classPrefix="run-summary"
                    />
                  </button>
                ) : null}
              </>
            ) : null}

            {!historyPage?.hasLater && !compact ? (
              <WorkflowRunMilestones
                key={`milestones:${session.id}`}
                sessionId={session.id}
                runState={runState}
                context={context}
                queuedPrompts={queuedPrompts}
                {...(onOpenPlan ? { onOpenWorkbench: onOpenPlan } : {})}
              />
            ) : null}
            {!historyPage?.hasLater && (running || sending || runState) ? (
              <div
                className={running || sending ? "run-status run-status--active" : "run-status"}
                role="status"
              >
                {running || sending ? (
                  <LiveThoughtStatus
                    store={liveStore}
                    sessionId={session.id}
                    runId={live?.runId ?? runState?.runId}
                    enabled={modelThoughtAllowed}
                    fallbackLabel={activeRunLabel}
                  />
                ) : failedRuntimeRunStatus(runtimeStatus) ||
                  runtimeStatus === "interrupted" ||
                  session.status === "error" ||
                  session.status === "interrupted" ? (
                  <XCircle aria-hidden="true" size={14} />
                ) : (
                  <Check aria-hidden="true" size={14} />
                )}
                {!running && !sending ? (
                  <span>{runtimeStatus ? runtimeRunStatusLabel(runtimeStatus) : tr("已完成")}</span>
                ) : null}
                {elapsedStartedAt !== null && elapsedStartedAt !== undefined ? (
                  <span>
                    <RunElapsedDuration
                      startedAt={elapsedStartedAt}
                      endedAt={elapsedEndedAt}
                      showRunningLabel
                    />
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>
        <QuestionNavigator
          key={session.id}
          markers={historyPage?.questions ?? fallbackQuestions}
          totalQuestions={historyPage?.totalQuestions ?? fallbackQuestions.length}
          visibleMessages={messages}
          scrollRef={scrollRef}
          onJump={jumpToQuestion}
        />
        {!followingOutput ? (
          <div className="chat-scroll-controls">
            <button
              className="chat-scroll-controls__latest"
              type="button"
              aria-label={tr("回到底部并恢复自动跟随")}
              title={tr("回到底部并恢复自动跟随")}
              onClick={(event) => {
                if (document.activeElement === event.currentTarget)
                  scrollRef.current?.focus({ preventScroll: true });
                if (historyPage?.hasLater && onLoadHistory) loadHistory({}, "latest");
                else scrollActionsRef.current?.jumpTo(scrollRef.current?.scrollHeight ?? 0, true);
              }}
            >
              <ArrowDown size={16} aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </div>

      {!compact ? sessionHome : null}
      {!compact && showHome && !orbit ? (
        <SessionStarterActions
          mode={homeMode}
          interfaceStyle={activeStyle}
          compact={false}
          disabled={interactionBlocked || !draftState.ready}
          onStarter={applyStarterPrompt}
        />
      ) : null}
      <div className="composer-wrap" ref={composerWrapRef}>
        {managingSessions ? (
          <p
            className="composer-management-status"
            data-testid="chat-batch-composer-status"
            role="status"
          >
            {tr("正在批量管理会话，输入暂时锁定，草稿会保留。")}
            {running || sending || localPreparation.current || pendingSubmission ? (
              <button
                className="btn btn--secondary"
                type="button"
                data-testid="chat-batch-stop"
                onClick={requestStop}
                disabled={stopPending || !stopAvailable}
                aria-busy={stopPending}
              >
                <Square aria-hidden="true" size={13} />
                {tr(stopPending ? "正在停止…" : "停止当前任务")}
              </button>
            ) : null}
          </p>
        ) : null}
        {!managingSessions && interactionLocked ? (
          <p className="composer-management-status" role="status">
            {tr("正在切换对话，草稿会保留。")}
            {running || sending || localPreparation.current || pendingSubmission ? (
              <button
                className="btn btn--secondary"
                type="button"
                onClick={requestStop}
                disabled={stopPending || !stopAvailable}
                aria-busy={stopPending}
              >
                <Square aria-hidden="true" size={13} />
                {tr(stopPending ? "正在停止…" : "停止当前任务")}
              </button>
            ) : null}
          </p>
        ) : null}
        {waitingForRequest || (approval && approval.id === dismissedApprovalId) ? (
          <div className="approval-submission" role="status">
            <LoaderCircle size={15} className="spin" aria-hidden="true" />
            <span>{tr(waitingForRequest ? "正在恢复待处理请求…" : "正在提交审批…")}</span>
            <button
              className="btn btn--ghost"
              type="button"
              onClick={() => void onSyncPending().catch((cause) => setError(String(cause)))}
            >
              {tr("刷新请求")}
            </button>
          </div>
        ) : null}
        {context?.state === "compacting" && running ? (
          <div className="context-notice" role="status">
            <LoaderCircle size={15} className="spin" aria-hidden="true" />
            <div>
              <strong>{tr("正在压缩上下文")}</strong>
              <span>{tr("可能需要几分钟。原始记录会保留；运行中的任务将在压缩后继续。")}</span>
              {context.notice ? <span>{runtimeText(context.notice)}</span> : null}
            </div>
          </div>
        ) : null}
        {context?.state === "failed" ? (
          <ExpandableText
            className="context-notice context-notice--error"
            label={tr("上下文压缩未完成，原始记录已保留")}
            text={runtimeText(context.error ?? "")}
            tone="error"
          />
        ) : null}
        {!compact ? (
          <GoalControl
            sessionId={session.id}
            selectedGoalId={selectedGoalId}
            runId={runState?.runId ?? null}
            runStatus={runState?.status ?? null}
            onSelectedGoalIdChange={selectGoal}
            allowRunningTargetEdit={Boolean(
              runState?.runId &&
                isActiveRuntimeRunStatus(runState.status) &&
                !interactionBlocked &&
                !sending &&
                !localPreparation.current &&
                !pendingSubmission,
            )}
            disabled={
              interactionBlocked ||
              running ||
              sending ||
              Boolean(localPreparation.current) ||
              pendingSubmission
            }
          />
        ) : null}
        {question ? (
          <AgentQuestionPanel
            key={question.id}
            request={question}
            onAnswer={onQuestionAnswer}
            onSyncPending={onSyncPending}
          />
        ) : null}
        {approval && approval.id !== dismissedApprovalId ? (
          <PanelErrorBoundary
            resetKey={approval.id}
            fallback={
              <section className="approval-panel" role="alert">
                <div className="approval-panel__heading">
                  <ShieldAlert aria-hidden="true" size={16} />
                  <div>
                    <strong>{tr("审批请求无法完整显示")}</strong>
                    <span>{tr("请求内容可能过长或已损坏，可刷新或直接拒绝。")}</span>
                  </div>
                </div>
                <div className="approval-panel__actions">
                  <button
                    className="btn btn--secondary"
                    type="button"
                    onClick={() => void onSyncPending().catch(() => undefined)}
                  >
                    {tr("刷新请求")}
                  </button>
                  <button
                    className="btn btn--danger"
                    type="button"
                    disabled={approvalBusy}
                    onClick={() => void decideApproval("deny")}
                  >
                    {tr("拒绝")}
                  </button>
                </div>
              </section>
            }
          >
            <section className="approval-panel" aria-label={tr("\u64CD\u4F5C\u5BA1\u6279")}>
              <div className="approval-panel__heading">
                <ShieldAlert aria-hidden="true" size={16} />
                <div>
                  <strong>
                    {runtimeText(approvalDisplayText(approval.summary, tr("操作审批")))}
                  </strong>
                  <span>{approvalTool}</span>
                </div>
              </div>
              {approvalDetailView.text ? (
                <ExpandableText
                  className="approval-panel__expandable"
                  label={tr("操作详情")}
                  text={approvalDetailView.text}
                  preview={approvalDetailView.preview}
                />
              ) : null}
              {approval.review ? (
                <p className="approval-review-status" role="status">
                  {approval.review.state === "reviewing" ? (
                    <>
                      <LoaderCircle size={14} className="spin" />
                      {runtimeText(
                        approvalReviewReason(
                          approval.review.reason,
                          tr("审批模型正在审核，可随时手动处理。"),
                        ),
                      )}
                    </>
                  ) : (
                    runtimeText(
                      approvalReviewReason(
                        approval.review.reason,
                        tr("自动审批未完成，请手动处理。"),
                      ),
                    )
                  )}
                </p>
              ) : null}
              <input
                className="approval-panel__feedback"
                value={approvalFeedback}
                onChange={(event) => setApprovalFeedback(event.target.value)}
                placeholder={tr("\u62D2\u7EDD\u539F\u56E0\uFF08\u53EF\u9009\uFF09")}
                maxLength={APPROVAL_FEEDBACK_MAX_LENGTH}
                disabled={approvalBusy}
              />

              {approvalError ? <p className="form-error">{approvalError}</p> : null}
              <div className="approval-panel__actions">
                <button
                  className="btn btn--primary"
                  type="button"
                  onClick={() => void decideApproval("allow_once")}
                  disabled={approvalBusy}
                >
                  {approvalBusy ? (
                    <LoaderCircle className="spin" aria-hidden="true" size={15} />
                  ) : null}
                  {tr("\u4EC5\u672C\u6B21")}
                </button>
                <button
                  className="btn btn--danger"
                  type="button"
                  onClick={() => void decideApproval("deny")}
                  disabled={approvalBusy}
                >
                  {tr("拒绝")}
                </button>
                <details className="approval-advanced">
                  <summary>
                    {tr("更多授权选项")}
                    <ChevronDown size={13} />
                  </summary>
                  <div>
                    <button
                      className="btn btn--secondary"
                      type="button"
                      onClick={() => void decideApproval("allow_session", 300_000)}
                      disabled={approvalBusy || approval.manualOnly}
                    >
                      {tr("5 \u5206\u949F\u5185\u5141\u8BB8")}
                    </button>
                    <button
                      className="btn btn--ghost"
                      type="button"
                      onClick={() => void decideApproval("allow_session")}
                      disabled={approvalBusy || approval.manualOnly}
                    >
                      {tr("\u672C\u4F1A\u8BDD\u5141\u8BB8")}
                    </button>
                    {approval.similarScope ? (
                      <button
                        type="button"
                        className="btn btn--secondary"
                        disabled={approvalBusy}
                        title={approvalDisplayText(approval.similarScope).slice(0, 4_000)}
                        onClick={() => void decideApproval("allow_similar")}
                      >
                        {tr("本会话同类批量批准")}
                      </button>
                    ) : null}
                    <button
                      className="btn btn--secondary"
                      type="button"
                      onClick={() => void automaticApproval()}
                      disabled={
                        approvalBusy ||
                        approval.manualOnly ||
                        approvalTool.startsWith("hook:") ||
                        approval.review?.state === "reviewing"
                      }
                    >
                      {tr("自动审批")}
                    </button>
                    <button
                      className="btn btn--secondary"
                      type="button"
                      onClick={() => void decideApproval("full_access")}
                      disabled={approvalBusy || !acceptsFullAccess(approval)}
                    >
                      {tr("此项目完全访问")}
                    </button>
                  </div>
                </details>
              </div>
            </section>
          </PanelErrorBoundary>
        ) : null}
        <div
          className={`composer${orbit ? " composer--orbit" : ""}`}
          data-prism-glass={!compact ? "" : undefined}
          data-testid="chat-composer"
          data-management-locked={managingSessions ? "true" : "false"}
          data-interaction-locked={interactionBlocked ? "true" : "false"}
          inert={interactionBlocked}
          data-busy={running || sending ? "true" : "false"}
        >
          {orbit && !compact ? (
            <OrbitComposerEffects
              sessionId={session.id}
              enabled={
                appearanceReady &&
                preferences.motion !== "off" &&
                !preferences.orbitStaticBackground &&
                !interactionBlocked
              }
            />
          ) : null}
          <div className={`composer__context${orbit ? " orbit-composer-top" : ""}`}>
            <span
              className="composer-run-state"
              role="status"
              data-attention={["question", "approval", "error", "blocked", "interrupted"].includes(
                presentedRunState,
              )}
            >
              {statusLabel}
            </span>
            <ModelPicker
              className="chat-model-picker"
              inlineProvider
              providers={providers}
              value={
                session.providerId && session.modelId
                  ? { providerId: session.providerId, configId: session.modelId }
                  : null
              }
              onChange={(selection, model) => void changeModel(selection, model)}
              disabled={running || interactionBlocked || reasoningChoice.changingModel}
            />
            {chatMode ? (
              <fieldset className="chat-network-control">
                <legend className="visually-hidden">{tr("联网权限")}</legend>
                <button
                  type="button"
                  data-testid="chat-network-allow"
                  data-network-action="allow"
                  aria-pressed={chatNetworkEnabled}
                  disabled={running || sending || interactionBlocked}
                  onClick={() =>
                    void onPatch({ sessionId: session.id, chatNetworkEnabled: true }).catch(
                      (cause) => setError(cause instanceof Error ? cause.message : String(cause)),
                    )
                  }
                >
                  <Globe2 size={14} aria-hidden="true" />
                  {tr("允许联网")}
                </button>
                <button
                  type="button"
                  data-testid="chat-network-deny"
                  data-network-action="deny"
                  aria-pressed={!chatNetworkEnabled}
                  disabled={running || sending || interactionBlocked}
                  onClick={() =>
                    void onPatch({ sessionId: session.id, chatNetworkEnabled: false }).catch(
                      (cause) => setError(cause instanceof Error ? cause.message : String(cause)),
                    )
                  }
                >
                  <ShieldAlert size={14} aria-hidden="true" />
                  {tr("禁止联网")}
                </button>
              </fieldset>
            ) : null}
            {!compact ? (
              <button
                ref={composerOptionsButton}
                type="button"
                className="icon-button composer-options-toggle"
                data-testid="composer-options-toggle"
                aria-label={optionsLabel}
                title={optionsLabel}
                aria-controls={`composer-options-${session.id}`}
                aria-expanded={optionsOpen}
                onClick={() => setComposerOptionsFor(optionsOpen ? null : session.id)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && optionsOpen) {
                    event.preventDefault();
                    event.stopPropagation();
                    setComposerOptionsFor(null);
                  }
                }}
              >
                <Ellipsis size={16} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          {!compact && !chatMode && !session.parentSessionId ? (
            <AgentTeamControls
              key={session.id}
              onSelectSession={onSelectSession}
              sessionId={session.id}
              profiles={agentProfiles}
              mode={effectiveSessionAgentMode}
              running={running}
              queuedPromptCount={queuedPrompts.length}
              interfaceStyle={activeStyle}
              disabled={
                interactionBlocked ||
                sending ||
                Boolean(localPreparation.current) ||
                pendingSubmission
              }
            />
          ) : null}
          {!compact ? (
            <fieldset
              className="composer-options"
              id={`composer-options-${session.id}`}
              hidden={!optionsOpen}
              onKeyDown={(event) => {
                if (
                  event.key !== "Escape" ||
                  event.defaultPrevented ||
                  !event.currentTarget.contains(event.target as Node)
                )
                  return;
                event.preventDefault();
                event.stopPropagation();
                setComposerOptionsFor(null);
                composerOptionsButton.current?.focus();
              }}
            >
              <legend className="visually-hidden">{optionsLabel}</legend>
              {!chatMode ? (
                <>
                  <label className="composer-agent">
                    <Bot size={14} aria-hidden="true" />
                    <select
                      aria-label={tr("当前 Agent")}
                      value={session.agentProfileId}
                      disabled={running}
                      onChange={(event) =>
                        void onPatch({ sessionId: session.id, agentProfileId: event.target.value })
                      }
                    >
                      {availableAgentProfiles.map((profile) => (
                        <option key={profile.id} value={profile.id}>
                          {agentLabel(profile)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    className="workspace-button"
                    type="button"
                    onClick={() => void chooseWorkspace()}
                    title={formatPath(session.workspacePath)}
                  >
                    <FolderOpen aria-hidden="true" size={14} />
                    <span>
                      {session.workspacePath?.split(/[\\/]/).filter(Boolean).at(-1) ??
                        formatPath(null)}
                    </span>
                  </button>
                </>
              ) : null}

              {!chatMode ? permissionControls : null}
              <ComposerAssistControls
                session={session}
                draftText={draft}
                draftRevision={draftState.value.revision}
                formatted={formatted}
                disabled={interactionBlocked || sending || !draftState.ready}
                temporaryInstruction={temporaryInstruction}
                onTemporaryInstructionChange={(value) => {
                  if (!interactionBlockedRef.current) updateTemporaryInstruction(value);
                }}
                onApplyPolished={applyPolishedDraft}
              />
            </fieldset>
          ) : null}

          {!compact && queuedPromptActionsAvailable ? (
            <QueuedPromptTray
              items={queuedPrompts}
              onResume={async (itemId) => {
                if (!onResumeQueuedPrompt) throw new Error(tr("队列操作不可用。"));
                return await onResumeQueuedPrompt(itemId);
              }}
              onUpdate={async (itemId, text) => {
                await onUpdateQueuedPrompt?.(itemId, text);
              }}
              onBeginEdit={async (itemId) => {
                if (!onBeginQueuedPromptEdit) throw new Error(tr("队列操作不可用。"));
                return await onBeginQueuedPromptEdit(itemId);
              }}
              onEndEdit={async (editId, abandon) => {
                if (!onEndQueuedPromptEdit) throw new Error(tr("队列操作不可用。"));
                await onEndQueuedPromptEdit(editId, abandon);
              }}
              onRemove={async (itemId) => {
                if (!onRemoveQueuedPrompt) throw new Error(tr("队列操作不可用。"));
                await onRemoveQueuedPrompt(itemId);
              }}
              onReplaceAttachments={replaceQueuedAttachments}
            />
          ) : null}

          <RunSteeringTray key={steeringState?.runId} state={steeringState} />

          {attachments.length > 0 ? (
            <fieldset
              className="draft-attachments"
              aria-label={tr("\u5F85\u53D1\u9001\u9644\u4EF6")}
            >
              {attachments.map((attachment) => {
                const incompatible = incompatibleAttachments.some(
                  (item) => item.id === attachment.id,
                );
                const Icon = attachmentIcon(attachment.kind);
                return (
                  <div
                    className={
                      incompatible
                        ? "draft-attachment draft-attachment--incompatible"
                        : "draft-attachment"
                    }
                    key={attachment.id}
                  >
                    <span className="draft-attachment__icon" aria-hidden="true">
                      <Icon size={14} />
                    </span>
                    <span className="draft-attachment__copy">
                      <strong title={attachment.file.name}>{attachment.file.name}</strong>
                      <small>
                        {formatBytes(attachment.file.size)}
                        {incompatible ? tr(" \xB7 \u5F53\u524D\u6A21\u578B\u4E0D\u652F\u6301") : ""}
                      </small>
                    </span>
                    <button
                      className="icon-button icon-button--small"
                      type="button"
                      aria-label={tr("\u79FB\u9664 {0}", [attachment.file.name])}
                      onClick={() =>
                        setAttachments((current) =>
                          current.filter((item) => item.id !== attachment.id),
                        )
                      }
                    >
                      <XCircle aria-hidden="true" size={14} />
                    </button>
                  </div>
                );
              })}
            </fieldset>
          ) : null}

          <textarea
            ref={textareaRef}
            data-testid="chat-composer-input"
            data-composer-autosize={composerSizing}
            hidden={formatted}
            value={draft}
            rows={3}
            aria-label={tr("消息输入框")}
            aria-controls={choices ? "composer-slash-menu" : undefined}
            aria-autocomplete="list"
            aria-activedescendant={
              choices?.length ? `slash-item-${Math.min(slashIndex, choices.length - 1)}` : undefined
            }
            placeholder={
              draftState.ready
                ? tr(
                    chatMode
                      ? "输入问题，或上传图片、PDF、Word、Excel、PPTX 做只读问答"
                      : "\u63CF\u8FF0\u76EE\u6807\u3001\u7EA6\u675F\u548C\u5B8C\u6210\u6807\u51C6",
                  )
                : tr("正在恢复草稿…")
            }
            onChange={(event) => {
              const text = event.target.value;
              setDraft(text);
              setSlashIndex(0);
              setSlashDismissed(null);
              resizeComposerInput(event.currentTarget);
            }}
            onKeyDown={(event) => {
              onComposerKeyDown(event);
            }}
            onPaste={(event) => {
              const images = clipboardImages(event.clipboardData);
              if (images.length) {
                event.preventDefault();
                addFiles(images.map(namedClipboardImage));
              }
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              const bounds = event.currentTarget.getBoundingClientRect();
              setEditMenu({
                x: event.clientX || bounds.left + 12,
                y: event.clientY || bounds.top + 12,
              });
            }}
            disabled={
              interactionBlocked ||
              sending ||
              Boolean(localPreparation.current) ||
              pendingSubmission ||
              !draftState.ready
            }
          />
          {!compact ? (
            <ComposerPromptEffects
              field={textareaRef}
              effectsRef={composerPromptEffects}
              sessionId={session.id}
              draftRevision={draftState.value.revision}
              mode={homeMode}
              idle={
                draftState.ready &&
                !draftState.error &&
                !draft &&
                attachments.length === 0 &&
                !formatted &&
                !running &&
                !sending &&
                !stopping &&
                !queueing &&
                !steering &&
                !pendingSubmission &&
                !localPreparation.current &&
                !interactionBlocked &&
                !approval &&
                !question &&
                !dragActive
              }
            />
          ) : null}
          {formatted ? (
            <section
              ref={previewRef}
              className="composer-preview"
              aria-label={tr("消息格式预览")}
              aria-disabled={interactionBlocked || sending}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: The scrollable draft accepts send, edit and native undo shortcuts.
              tabIndex={0}
              onKeyDown={onPreviewKeyDown}
              onPaste={(event) => {
                if (interactionBlockedRef.current || sending) return;
                const images = clipboardImages(event.clipboardData);
                if (images.length) {
                  event.preventDefault();
                  addFiles(images.map(namedClipboardImage));
                } else {
                  editDraft();
                }
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                const bounds = event.currentTarget.getBoundingClientRect();
                const point = {
                  x: event.clientX || bounds.left + 12,
                  y: event.clientY || bounds.top + 12,
                };
                editDraft();
                const field = textareaRef.current;
                if (field) field.setSelectionRange(field.selectionEnd, field.selectionEnd);
                setEditMenu(point);
              }}
            >
              <div
                className="rich-text markdown-body"
                // biome-ignore lint/security/noDangerouslySetInnerHtml: Draft Markdown is escaped and sanitized before insertion.
                dangerouslySetInnerHTML={{ __html: previewHtml }}
              />
            </section>
          ) : null}
          {previewRequested && !formatted ? (
            <p className="composer-preview-status" role="status">
              {tr("内容较长或格式复杂，已保留原文编辑。")}
            </p>
          ) : null}
          {canSteerRun && (attachments.length > 0 || Boolean(temporaryInstruction.trim())) ? (
            <p className="run-steering__blocker" role="status">
              {tr("运行中补充仅支持纯文本，请先移除附件和临时指令。")}
            </p>
          ) : null}
          {editMenu && !interactionBlocked ? (
            <ComposerEditMenu
              position={editMenu}
              textarea={textareaRef}
              onClose={closeEditMenu}
              onError={setError}
            />
          ) : null}

          {choices
            ? createPortal(
                <div
                  ref={slashMenuRef}
                  id="composer-slash-menu"
                  className="slash-command-menu composer-slash-menu"
                  role="listbox"
                  aria-label={tr("聊天命令")}
                  style={commandPosition}
                >
                  {choices.map((item, index) => {
                    const Icon =
                      item.command === "fork"
                        ? GitBranch
                        : item.command === "compact"
                          ? ArrowDownToLine
                          : item.command === "rename"
                            ? SquarePen
                            : item.command === "archive"
                              ? Archive
                              : item.kind === "extension" ||
                                  item.command === "plugins" ||
                                  item.command === "skills"
                                ? Puzzle
                                : Slash;
                    return (
                      <button
                        type="button"
                        role="option"
                        id={`slash-item-${index}`}
                        data-index={index}
                        aria-selected={index === slashIndex}
                        key={item.id}
                        disabled={
                          sending ||
                          (running &&
                            item.kind === "builtin" &&
                            !["status", "skills", "plugins", "mcp"].includes(item.command ?? ""))
                        }
                        onMouseEnter={() => setSlashIndex(index)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => void selectSlashItem(item)}
                      >
                        <Icon size={15} aria-hidden="true" />
                        <span>
                          <strong>{item.name}</strong>
                          <small>{item.description}</small>
                        </span>
                        {item.extension && selectedExtensionIds.includes(item.extension.id) ? (
                          <Check size={14} />
                        ) : null}
                      </button>
                    );
                  })}
                  {!choices.length ? (
                    <p className="slash-command-menu__empty">{tr("没有匹配的命令或扩展")}</p>
                  ) : null}
                </div>,
                document.body,
              )
            : null}

          {mentionQuery !== null
            ? createPortal(
                <div
                  ref={mentionMenuRef}
                  className="mention-menu"
                  role="listbox"
                  aria-label={tr("\u8C03\u7528 Agent")}
                  style={mentionPosition}
                >
                  {agentProfiles
                    .filter(
                      (profile) =>
                        profile.enabled &&
                        profile.role === "subagent" &&
                        !profile.hidden &&
                        `${profile.name} ${profile.id}`
                          .toLocaleLowerCase("zh-CN")
                          .includes(mentionQuery),
                    )
                    .map((profile) => (
                      <button
                        type="button"
                        role="option"
                        key={profile.id}
                        onClick={() => {
                          setDraft((current) => current.replace(/@([^\s]*)$/, `@${profile.name} `));
                          textareaRef.current?.focus();
                        }}
                      >
                        <Bot aria-hidden="true" size={14} />
                        <strong>{profile.name}</strong>
                        <span>{profile.description || tr("\u5B50 Agent")}</span>
                      </button>
                    ))}
                </div>,
                document.body,
              )
            : null}

          {selectedBuiltinCapabilities.length + selectedExtensions.length > 0 ? (
            <fieldset
              className="composer__references"
              aria-label={tr("\u5F53\u524D\u4F1A\u8BDD\u5F15\u7528\u7684\u80FD\u529B")}
            >
              {selectedBuiltinCapabilities.map((capability) => (
                <button
                  className="reference-chip reference-chip--builtin"
                  type="button"
                  key={capability.id}
                  data-testid="capability-chip"
                  data-capability-id={capability.id}
                  data-capability-type={capability.type}
                  data-capability-source="builtin"
                  disabled={sending || running}
                  title={tr("\u53D6\u6D88\u5F15\u7528 {0}", [capability.name])}
                  onClick={() => void onToggleBuiltinCapability(capability.id, false)}
                >
                  {capability.type === "plugin" ? (
                    <Puzzle className="reference-chip__type-icon" aria-hidden="true" size={12} />
                  ) : (
                    <Sparkles className="reference-chip__type-icon" aria-hidden="true" size={12} />
                  )}
                  <span>{capability.type === "skill" ? "SKILL" : "PLUGIN"}</span>
                  <strong>{capability.name}</strong>
                  <XCircle aria-hidden="true" size={12} />
                </button>
              ))}
              {selectedExtensions.map((extension) => (
                <button
                  className="reference-chip"
                  type="button"
                  key={extension.id}
                  data-testid="capability-chip"
                  data-capability-id={extension.id}
                  data-capability-type={extension.type}
                  data-capability-source="installed"
                  disabled={sending || running}
                  title={tr("\u53D6\u6D88\u5F15\u7528 {0}", [extension.name])}
                  onClick={() => void onToggleExtension(extension.id, false)}
                >
                  {extension.type === "plugin" ? (
                    <Puzzle className="reference-chip__type-icon" aria-hidden="true" size={12} />
                  ) : (
                    <Sparkles className="reference-chip__type-icon" aria-hidden="true" size={12} />
                  )}
                  <span>{extension.type === "skill" ? "SKILL" : "PLUGIN"}</span>
                  <strong>{extension.name}</strong>
                  <XCircle aria-hidden="true" size={12} />
                </button>
              ))}
            </fieldset>
          ) : null}

          <div className="composer__footer">
            <div className="composer__footer-left">
              {preferences.composerRichPaste && draft ? (
                <fieldset className="composer-format-switch" aria-label={tr("消息格式")}>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={tr("编辑原文")}
                    title={tr("编辑原文")}
                    aria-pressed={!formatted}
                    disabled={sending}
                    onClick={editDraft}
                  >
                    <Code2 size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={tr("格式预览")}
                    title={tr("格式预览")}
                    aria-pressed={formatted}
                    disabled={sending}
                    onClick={() => {
                      previewFocusRequested.current = true;
                      setFormattedDraft(draft);
                    }}
                  >
                    <Eye size={16} aria-hidden="true" />
                  </button>
                </fieldset>
              ) : null}
              <ExtensionPicker
                builtinCapabilities={builtinCapabilities}
                extensions={extensions}
                selectedIds={selectedExtensionIds}
                disabled={interactionBlocked || sending || running}
                attachmentsOnly={chatMode}
                onToggle={onToggleExtension}
                onToggleBuiltin={onToggleBuiltinCapability}
                onImport={onImportExtensions}
                onAttachFiles={addFiles}
              />
              {!compact && !session.parentSessionId && running && !sending && onAddQueuedPrompt ? (
                <button
                  className="btn btn--secondary queue-next-button"
                  type="button"
                  title={tr("加入下一轮队列")}
                  aria-label={tr("加入下一轮队列")}
                  data-testid="chat-queue-add"
                  onClick={() => void queueCurrentDraft()}
                  disabled={
                    queueing ||
                    steering ||
                    !draftState.ready ||
                    Boolean(draftState.error) ||
                    (!draft.trim() && attachments.length === 0) ||
                    !selectedModel ||
                    incompatibleAttachments.length > 0 ||
                    queuedPrompts.length >= MAX_QUEUED_PROMPTS ||
                    Boolean(!chatMode && draft.trim() && parseBuiltinCommand(draft.trim()))
                  }
                >
                  {queueing ? (
                    <LoaderCircle className="spin" aria-hidden="true" size={14} />
                  ) : (
                    <ListPlus aria-hidden="true" size={14} />
                  )}
                  {tr("加入下一轮")}
                </button>
              ) : null}

              <div className="metric-strip">
                <span>TOK {formatCount(usage?.totalTokens)}</span>
                <ContextMeter
                  sessionId={session.id}
                  context={context}
                  model={selectedModel}
                  provider={providers.find((provider) => provider.id === session.providerId)}
                  running={running || sending}
                  canCompact={messages.length >= 2}
                  openRequest={contextOpenRequest}
                  disabled={interactionBlocked}
                  onSettings={() => onOpenSettings("context")}
                  onCompact={() => void executeBuiltin("compact")}
                />
                {elapsedStartedAt !== null && elapsedStartedAt !== undefined ? (
                  <span>
                    <RunElapsedDuration startedAt={elapsedStartedAt} endedAt={elapsedEndedAt} />
                  </span>
                ) : null}
              </div>
            </div>
            <div className="composer__footer-right">
              {effortControl}

              <div className="composer__actions">
                {canSteerRun ? (
                  <button
                    className="send-button steering-send-button"
                    type="button"
                    aria-label={tr("发送运行中补充")}
                    data-testid="chat-steering-send"
                    title={
                      draftState.error
                        ? tr("请先处理草稿同步错误。")
                        : (steeringBlocker ?? tr("发送补充：将在当前回复或工具批次结束后接入。"))
                    }
                    onClick={() => void steerCurrentDraft()}
                    disabled={
                      Boolean(steeringBlocker) ||
                      steering ||
                      queueing ||
                      sending ||
                      Boolean(draftState.error) ||
                      !draftState.ready
                    }
                  >
                    {steering ? (
                      <LoaderCircle className="spin" aria-hidden="true" size={17} />
                    ) : (
                      <GitPullRequestArrow aria-hidden="true" size={17} />
                    )}
                  </button>
                ) : null}
                {running || sending || localPreparation.current || pendingSubmission ? (
                  <button
                    className="btn btn--secondary"
                    type="button"
                    aria-label={tr(stopPending ? "正在停止…" : "停止")}
                    title={tr(
                      !stopAvailable
                        ? "正在准备，等待运行开始后可停止"
                        : stopPending
                          ? "正在停止…"
                          : "停止",
                    )}
                    aria-busy={stopPending}
                    disabled={stopPending || !stopAvailable}
                    data-testid="chat-composer-stop"
                    onClick={requestStop}
                  >
                    <Square aria-hidden="true" size={14} />
                    {tr(stopPending ? "正在停止…" : "停止")}
                  </button>
                ) : (
                  <button
                    className="send-button"
                    type="button"
                    aria-label={tr("\u53D1\u9001\u6D88\u606F")}
                    data-testid="chat-composer-send"
                    title={tr("\u53D1\u9001\u6D88\u606F")}
                    onClick={() => void send()}
                    disabled={
                      (!draft.trim() && attachments.length === 0) ||
                      !draftState.ready ||
                      Boolean(draftState.error) ||
                      sending ||
                      !selectedModel ||
                      incompatibleAttachments.length > 0
                    }
                  >
                    {sending ? (
                      <LoaderCircle className="spin" aria-hidden="true" size={18} />
                    ) : (
                      <ArrowUp aria-hidden="true" size={18} />
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
        {memoryResult ? (
          <div className="memory-command-result" role="status">
            <pre>{memoryResult}</pre>
            <button
              type="button"
              className="icon-button"
              aria-label={tr("关闭")}
              title={tr("关闭")}
              onClick={() => setMemoryResult(null)}
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        ) : null}
        {draftState.error ? (
          <div
            className={
              draftState.conflict
                ? "composer-error composer-error--draft-conflict"
                : "composer-error"
            }
            role="alert"
          >
            {draftState.conflict ? (
              <p className="composer-draft-conflict__message">
                {tr("另一个窗口已更新此草稿。当前窗口的内容已保留，请选择如何处理。")}
              </p>
            ) : (
              <ExpandableText
                text={tr("草稿保存或恢复失败：{0}", [runtimeText(draftState.error)])}
                tone="error"
              />
            )}
            {draftState.conflict ? (
              <>
                <button
                  className="btn btn--secondary"
                  type="button"
                  disabled={interactionBlocked || draftState.saving || recoveringDraft}
                  onClick={() => void recoverDraft("overwrite")}
                >
                  {tr("用本地内容覆盖")}
                </button>
                <button
                  className="btn btn--secondary"
                  type="button"
                  disabled={interactionBlocked || draftState.saving || recoveringDraft}
                  onClick={() => void recoverDraft("reload")}
                >
                  <RotateCcw size={14} aria-hidden="true" />
                  {tr("载入最新草稿")}
                </button>
              </>
            ) : (
              <button
                className="btn btn--secondary"
                type="button"
                disabled={interactionBlocked || recoveringDraft}
                onClick={() => void recoverDraft()}
              >
                <RotateCcw size={14} aria-hidden="true" />
                {tr("重试")}
              </button>
            )}
          </div>
        ) : null}
        {snapshotNotice?.sessionId === session.id ? (
          <p className="quiet-copy" role="status">
            {snapshotNotice.text}
          </p>
        ) : null}
        {error ? <ExpandableText className="composer-error" text={error} tone="error" /> : null}
      </div>
      {!compact && showHome && orbit ? (
        <SessionStarterActions
          mode={homeMode}
          interfaceStyle={activeStyle}
          compact={false}
          disabled={interactionBlocked || !draftState.ready}
          onStarter={applyStarterPrompt}
        />
      ) : null}
      {renameOpen ? (
        <RenameSessionDialog
          title={session.title}
          onClose={() => setRenameOpen(false)}
          onSave={(title) => onPatch({ sessionId: session.id, title })}
        />
      ) : null}
      {!compact ? (
        <ConversationSelectionTools
          scrollRef={scrollRef}
          session={session}
          providers={providers}
          disabled={interactionBlocked || !draftState.ready}
          onAppendQuote={(markdown) => {
            setDraft((current) => (current ? `${current}\n\n${markdown}\n\n` : `${markdown}\n\n`));
            requestAnimationFrame(() => textareaRef.current?.focus());
          }}
        />
      ) : null}
    </main>
  );
}

interface ConversationHistoryProps {
  items: ReturnType<ReturnType<typeof createTranscriptSelector>>;
  scrollRef: RefObject<HTMLElement | null>;
  virtualRef: RefObject<VirtualConversationHandle | null>;
  sessionId: string;
  child: boolean;
  workspacePath: SessionView["workspacePath"];
  orbit: boolean;
  messages: SessionMessage[];
  toolDetails: ReturnType<typeof collectToolDetails>;
  activeToolDetails: ReadonlySet<ToolDetail>;
  truncatedMessageIds: ReadonlySet<string>;
  onOpenWorkspace: ChatViewProps["onOpenWorkspace"];
  onRewriteMessage: ChatViewProps["onRewriteMessage"];
  onModePreparationChange: ChatViewProps["onModePreparationChange"];
  rewriteDisabled: boolean;
  editingLocked: boolean;
  onOpenError: (error: string | null) => void;
  onOpenFile: ChatViewProps["onOpenFile"];
  allowLocalFiles: boolean;
}

// Draft updates must not reconcile the stable history or its virtualized rows.
export const ConversationHistory = memo(function ConversationHistory({
  items,
  scrollRef,
  virtualRef,
  sessionId,
  child,
  workspacePath,
  orbit,
  messages,
  toolDetails,
  activeToolDetails,
  truncatedMessageIds,
  onOpenWorkspace,
  onRewriteMessage,
  onModePreparationChange,
  rewriteDisabled,
  editingLocked,
  onOpenError,
  onOpenFile,
  allowLocalFiles,
}: ConversationHistoryProps) {
  const latestTurnIds = useMemo(() => latestTranscriptTurnIds(messages), [messages]);
  const onRewritePreparationChange = useCallback(
    (preparing: boolean) => onModePreparationChange(sessionId, preparing),
    [onModePreparationChange, sessionId],
  );
  return (
    <VirtualConversation
      items={items}
      scrollRef={scrollRef}
      virtualRef={virtualRef}
      getKey={(entry) => entry.messages[0]?.id ?? "empty"}
      renderItem={(entry) => {
        const first = entry.messages[0];
        if (!first) return null;
        const revealWorkflow = entry.messages.some((message) => latestTurnIds.has(message.id));
        const rows = entry.messages.map((message) => (
          <MessageRow
            key={message.id}
            message={message}
            orbit={orbit}
            child={child}
            executionGroup={entry.execution}
            revealWorkflow={revealWorkflow}
            toolDetails={toolDetails}
            messages={messages}
            activeToolDetails={activeToolDetails}
            onOpenWorkspace={onOpenWorkspace}
            onRewriteMessage={onRewriteMessage}
            onRewritePreparationChange={onRewritePreparationChange}
            rewriteDisabled={rewriteDisabled || truncatedMessageIds.has(message.id)}
            truncated={truncatedMessageIds.has(message.id)}
            editingLocked={editingLocked}
            workspacePath={workspacePath}
            onOpenError={onOpenError}
            onOpenFile={onOpenFile}
            allowLocalFiles={allowLocalFiles}
            showAssistantHeader={entry.execution ? false : entry.showAssistantHeader}
          />
        ));
        if (!entry.execution) return rows;
        const calls = entry.messages.flatMap((message) =>
          message.parts.flatMap((part) => {
            if (part.type !== "tool_call") return [];
            const detail = toolDetailsForMessage(toolDetails, message.id, part.callId);
            return !detail || !activeToolDetails.has(detail) ? [part] : [];
          }),
        );
        const hasReasoning = entry.messages.some((message) =>
          message.parts.some((part) => part.type === "reasoning" && part.text.trim()),
        );
        const visibleCalls = new Set(calls);
        const failures = summarizeWorkflowFailures(
          entry.messages.flatMap((message) =>
            message.parts.flatMap((part) =>
              part.type === "tool_call" && visibleCalls.has(part)
                ? [
                    {
                      call: part,
                      details: toolDetailsForMessage(toolDetails, message.id, part.callId),
                    },
                  ]
                : [],
            ),
          ),
        );
        return (
          <div
            className="workflow-transcript-group orbit-transcript-group"
            key={first.id}
            hidden={calls.length === 0 && !hasReasoning}
          >
            {entry.showAssistantHeader && orbit ? (
              <OrbitMessageMeta child={child} createdAt={first.createdAt} />
            ) : entry.showAssistantHeader ? (
              <div className="message__meta">
                <span>MINGSHEN</span>
              </div>
            ) : null}
            <WorkflowRecords
              calls={calls}
              hasReasoning={hasReasoning}
              failedCount={failures.count}
              latestFailure={failures.latest}
              expandedByDefault={revealWorkflow}
              orbit={orbit}
            >
              {rows}
            </WorkflowRecords>
          </div>
        );
      }}
    />
  );
});

export const ActivityTrail = memo(function ActivityTrail({
  orbit,
  activities,
  verifications,
  toolDetails,
  messages,
  onOpenFile,
  settled = false,
}: {
  orbit: boolean;
  activities: ActivityEvent[];
  verifications: readonly VerificationActivityView[];
  toolDetails: ReturnType<typeof collectToolDetails>;
  messages: SessionMessage[];
  onOpenFile: (path: string) => void;
  settled?: boolean;
}) {
  const en = useLocale() === "en";
  const [visibleCount, setVisibleCount] = useState(8);
  const [expandedDiffId, setExpandedDiffId] = useState<string | null>(null);
  const runningActivities = activities.filter((activity) => activity.status === "running");
  const current = runningActivities.at(-1) ?? activities.at(-1);
  const visible = activities.filter(
    (activity, index) => index >= activities.length - visibleCount || activity.status === "running",
  );
  const hiddenCount = activities.length - visible.length;
  const label = settled ? tr("运行轨迹") : en ? "Current workflow" : "本轮工作流";
  return (
    <ChainOfThought
      defaultOpen
      className={`activity-trail workflow-live${orbit ? " orbit-execution-records orbit-execution-records--live" : ""}`}
      aria-label={label}
      data-workflow-phase={settled ? "settled" : "live"}
    >
      <ChainOfThoughtHeader className="activity-trail__current activity-trail__current-main">
        <strong>{label}</strong>
        <span className="workflow-live__count">{activities.length}</span>
        {current ? (
          <span className="workflow-live__latest">
            {runtimeText(current.title) || currentActivityLabel(current.kind)}
          </span>
        ) : null}
      </ChainOfThoughtHeader>
      <ChainOfThoughtContent className="workflow-live__steps">
        <VerificationActivityTrail activities={verifications} />
        {hiddenCount ? (
          <button
            type="button"
            className="workflow-show-earlier"
            onClick={() => setVisibleCount((count) => count + 24)}
          >
            {en ? `Show earlier steps (${hiddenCount})` : `显示更早的步骤（${hiddenCount}）`}
          </button>
        ) : null}
        {visible.map((activity) => {
          const Icon = activityIcon(activity.kind);
          const receipt = toolDetailsForActivity(activity, toolDetails);
          const change = activity.fileChange;
          const diffExpanded = expandedDiffId === activity.id;
          const toolOutcome = toolOutcomeForActivity(activity, messages);
          const outcomeLabel = toolOutcome ? toolOutcomeInlineLabel(toolOutcome) : "";
          const outcomeDetails = toolOutcome ? toolOutcomeDetailLines(toolOutcome).join("\n") : "";
          const details = () =>
            [activityDetailsText(activity, toolDetails), outcomeDetails]
              .filter(Boolean)
              .join("\n\n");
          const detailPreview = [fileChangeActivityDetail(activity.detail, change), outcomeLabel]
            .filter(Boolean)
            .join(" \u00B7 ");
          const failed =
            activity.status === "failed" || Boolean(toolOutcome && toolOutcomeHasRisk(toolOutcome));
          return (
            <div
              className={`activity-file-group${orbit ? " orbit-execution-step" : ""}`}
              key={activity.id}
              data-activity-id={activity.id}
              data-running-activity={activity.status === "running" ? activity.id : undefined}
              data-status={activity.status}
            >
              <div
                className={`activity-row activity-row--${activity.status}${
                  change ? " activity-row--file" : " activity-row--disclosure"
                }`}
              >
                <span
                  className={`activity-row__icon${orbit ? " orbit-execution-node" : ""}`}
                  aria-hidden="true"
                >
                  {orbit && activity.status === "completed" ? (
                    <Check size={13} />
                  ) : orbit && activity.status === "failed" ? (
                    <XCircle size={13} />
                  ) : orbit && activity.status === "running" ? (
                    <LoaderCircle className="spin" size={13} />
                  ) : (
                    <Icon size={13} />
                  )}
                </span>
                {change ? (
                  <button
                    className="activity-row__file-link"
                    type="button"
                    title={tr("\u5728\u53F3\u4FA7\u6253\u5F00\u6587\u4EF6")}
                    onClick={() => onOpenFile(change.path)}
                  >
                    <span className="activity-row__title">{runtimeText(activity.title)}</span>
                    <FileChangeCounts {...change} classPrefix="activity-row" />
                  </button>
                ) : receipt?.call ? (
                  <span className="activity-row__title" title={runtimeText(activity.title)}>
                    {runtimeText(activity.title)}
                  </span>
                ) : (
                  <ExpandableText
                    className="activity-disclosure"
                    linkify
                    label={runtimeText(activity.title)}
                    preview={workflowPreview(detailPreview)}
                    text={details}
                    tone={failed ? "error" : undefined}
                  />
                )}
                <span className="activity-row__meta">
                  {activity.durationMs !== null ? (
                    <span className="activity-row__duration">
                      {activity.durationMs < 1000
                        ? `${Math.max(0, Math.round(activity.durationMs))} ms`
                        : formatDuration(activity.durationMs / 1000)}
                    </span>
                  ) : null}
                  <span
                    className={`activity-row__outcome${orbit ? " orbit-execution-state" : ""}`}
                    title={toolOutcome ? outcomeDetails : undefined}
                    data-outcome-status={toolOutcome?.status}
                  >
                    {toolOutcome
                      ? outcomeLabel
                      : tr(
                          activity.status === "completed"
                            ? "完成"
                            : activity.status === "failed"
                              ? "失败"
                              : "运行中",
                        )}
                  </span>
                  {change?.diff ? (
                    <button
                      className={
                        diffExpanded
                          ? "activity-row__diff-toggle activity-row__diff-toggle--open"
                          : "activity-row__diff-toggle"
                      }
                      type="button"
                      aria-label={
                        diffExpanded
                          ? tr("\u6536\u8D77\u4FEE\u6539\u9884\u89C8")
                          : tr("\u5C55\u5F00\u4FEE\u6539\u9884\u89C8")
                      }
                      aria-expanded={diffExpanded}
                      onClick={() =>
                        setExpandedDiffId((currentId) =>
                          currentId === activity.id ? null : activity.id,
                        )
                      }
                    >
                      <ChevronDown aria-hidden="true" size={13} />
                    </button>
                  ) : null}
                </span>
              </div>
              {receipt?.call ? (
                <ToolCallDetails
                  toolCall={receipt.call}
                  activityStatus={
                    activity.diagnosticStatus === "denied" ? "denied" : activity.status
                  }
                  output={receipt.output}
                  isError={receipt.isError}
                  orbit={orbit}
                />
              ) : activity.kind === "command" ? (
                <WorkflowTerminal defaultOpen className="workflow-terminal">
                  <TerminalHeader>{en ? "Terminal" : "终端"}</TerminalHeader>
                  <TerminalContent>
                    <WorkflowLinkedText text={activity.detail || ""} maxLength={520} />
                  </TerminalContent>
                </WorkflowTerminal>
              ) : activity.kind === "subagent" ? (
                <Subagent defaultOpen>
                  <SubagentHeader>{runtimeText(activity.title)}</SubagentHeader>
                  <SubagentContent>
                    <WorkflowLinkedText text={activity.detail || ""} maxLength={360} />
                  </SubagentContent>
                </Subagent>
              ) : null}
              {change ? (
                <ExpandableText
                  className="activity-file-details"
                  linkify
                  label={tr("详情")}
                  preview={detailPreview || change.path}
                  text={details}
                  tone={failed ? "error" : undefined}
                />
              ) : null}
              {change?.diff && diffExpanded ? (
                <DiffPreview
                  path={change.path}
                  additions={change.additions}
                  deletions={change.deletions}
                  countsIncomplete={change.countsIncomplete}
                  diff={change.diff}
                  onOpenFile={onOpenFile}
                />
              ) : null}
            </div>
          );
        })}
      </ChainOfThoughtContent>
    </ChainOfThought>
  );
});

export function DiffPreview({
  path,
  additions,
  deletions,
  countsIncomplete,
  diff,
  onOpenFile,
}: {
  path: string;
  additions: number;
  deletions: number;
  countsIncomplete?: boolean | undefined;
  diff: FileDiff;
  onOpenFile: (path: string) => void;
}) {
  return (
    <section className="activity-diff" aria-label={tr("{0} \u4FEE\u6539\u9884\u89C8", [path])}>
      <header className="activity-diff__header">
        <button
          type="button"
          onClick={() => onOpenFile(path)}
          title={tr("\u5728\u53F3\u4FA7\u6253\u5F00\u6587\u4EF6")}
        >
          <FilePenLine aria-hidden="true" size={14} />
          <code>{path}</code>
        </button>
        <FileChangeCounts
          additions={additions}
          deletions={deletions}
          countsIncomplete={countsIncomplete}
          classPrefix="activity-diff"
        />
      </header>
      <div className="activity-diff__code">
        {diff.lines.map((line) => (
          <div
            className={`activity-diff__line activity-diff__line--${line.type}`}
            key={`${line.type}:${line.oldLine ?? "x"}:${line.newLine ?? "x"}:${line.text}`}
          >
            <span aria-hidden="true">{line.oldLine ?? ""}</span>
            <span aria-hidden="true">{line.newLine ?? ""}</span>
            <code>
              {line.type === "added" ? "+" : line.type === "removed" ? "-" : " "}
              {line.text}
            </code>
          </div>
        ))}
        {diff.truncated ? (
          <div className="activity-diff__truncated">
            {tr("\u4FEE\u6539\u5185\u5BB9\u8F83\u957F\uFF0C\u9884\u89C8\u5DF2\u622A\u65AD\u3002")}
          </div>
        ) : null}
      </div>
    </section>
  );
}

function currentActivityLabel(kind: ActivityEvent["kind"]): string {
  if (kind === "edit") {
    return tr("\u6B63\u5728\u7F16\u8F91\u6587\u4EF6");
  }
  if (kind === "delete") {
    return tr("\u6B63\u5728\u5220\u9664\u6587\u4EF6");
  }
  if (kind === "read") {
    return tr("\u6B63\u5728\u8BFB\u53D6\u6587\u4EF6");
  }
  if (kind === "command") {
    return tr("\u6B63\u5728\u8FD0\u884C\u547D\u4EE4");
  }
  if (kind === "browser") {
    return tr("\u6B63\u5728\u4F7F\u7528\u6D4F\u89C8\u5668");
  }
  if (kind === "github") {
    return tr("\u6B63\u5728\u67E5\u8BE2 GitHub");
  }
  if (kind === "subagent") {
    return tr("\u6B63\u5728\u7B49\u5F85\u5B50 Agent");
  }
  if (kind === "search") {
    return tr("\u6B63\u5728\u641C\u7D22\u5185\u5BB9");
  }
  return tr("\u6B63\u5728\u5904\u7406");
}

function RunSummaryCard({
  summary,
  onOpenWorkspace,
  onOpenFile,
}: {
  summary: RunSummary;
  onOpenWorkspace: () => void;
  onOpenFile: (path: string) => void;
}) {
  const [expandedDiffPath, setExpandedDiffPath] = useState<string | null>(null);
  const visible = summary.fileChanges.slice(0, 3);
  const remaining = summary.fileChanges.slice(3);
  const renderChange = (change: FileChange) => (
    <div className="run-summary__change" key={change.path}>
      <div className="run-summary__file">
        <button
          className="run-summary__file-open"
          type="button"
          title={tr("\u5728\u53F3\u4FA7\u6253\u5F00\u6587\u4EF6")}
          onClick={() => onOpenFile(change.path)}
        >
          <code>{change.path}</code>
          <FileChangeCounts {...change} classPrefix="run-summary" />
        </button>
        {change.diff ? (
          <button
            className={
              expandedDiffPath === change.path
                ? "run-summary__diff-toggle run-summary__diff-toggle--open"
                : "run-summary__diff-toggle"
            }
            type="button"
            aria-expanded={expandedDiffPath === change.path}
            aria-label={
              expandedDiffPath === change.path
                ? tr("\u6536\u8D77\u4FEE\u6539\u9884\u89C8")
                : tr("\u5C55\u5F00\u4FEE\u6539\u9884\u89C8")
            }
            onClick={() =>
              setExpandedDiffPath((current) => (current === change.path ? null : change.path))
            }
          >
            <ChevronDown aria-hidden="true" size={13} />
          </button>
        ) : null}
      </div>
      {change.diff && expandedDiffPath === change.path ? (
        <DiffPreview
          path={change.path}
          additions={change.additions}
          deletions={change.deletions}
          countsIncomplete={change.countsIncomplete}
          diff={change.diff}
          onOpenFile={onOpenFile}
        />
      ) : null}
    </div>
  );

  return (
    <section className="run-summary" aria-label={tr("\u672C\u8F6E\u6587\u4EF6\u53D8\u66F4")}>
      <header className="run-summary__header">
        <span className="run-summary__icon" aria-hidden="true">
          <FilePenLine size={18} />
        </span>
        <div>
          <strong>{tr("已编辑 {0} 个文件", [summary.fileChanges.length])}</strong>
          <span>
            {tr("{0} 次工具调用 · 用时 {1}", [
              summary.toolCount,
              formatDuration(summary.durationMs / 1000),
            ])}
          </span>
        </div>
        <button className="btn btn--secondary" type="button" onClick={onOpenWorkspace}>
          {tr("\u67E5\u770B\u53D8\u66F4")}
        </button>
      </header>
      <div className="run-summary__files">{visible.map(renderChange)}</div>
      {remaining.length > 0 ? (
        <details className="run-summary__more">
          <summary>
            {tr("另外 {0} 个文件", [remaining.length])}
            <ChevronDown aria-hidden="true" size={13} />
          </summary>
          <div className="run-summary__files">{remaining.map(renderChange)}</div>
        </details>
      ) : null}
    </section>
  );
}

function activityIcon(kind: ActivityEvent["kind"]) {
  if (kind === "edit") {
    return FilePenLine;
  }
  if (kind === "delete") {
    return Trash2;
  }
  if (kind === "command") {
    return Terminal;
  }
  if (kind === "browser") {
    return Globe2;
  }
  if (kind === "subagent") {
    return Bot;
  }
  if (kind === "github") {
    return GitBranch;
  }
  if (kind === "search") {
    return Search;
  }
  if (kind === "read") {
    return FileSearch2;
  }
  return HardDrive;
}

function attachmentIcon(kind: AttachmentKind) {
  if (kind === "image") {
    return Image;
  }
  if (kind === "audio") {
    return Music2;
  }
  if (kind === "video") {
    return Video;
  }
  return File;
}

function MessageAttachments({
  attachments,
  sessionId,
  messageId,
  onOpenFile,
  allowLocalFiles,
}: {
  attachments: Array<{ attachment: ChatAttachmentInput; storedPartIndex?: number }>;
  sessionId: string;
  messageId: string;
  onOpenFile: (path: string) => void;
  allowLocalFiles: boolean;
}) {
  return (
    <fieldset className="message-attachments" aria-label={tr("\u6D88\u606F\u9644\u4EF6")}>
      {attachments.map(({ attachment, storedPartIndex }, index) => {
        const Icon = attachmentIcon(attachment.kind);
        const content = (
          <>
            {attachment.kind === "image" ? (
              <MessageAttachmentImage
                attachment={attachment}
                sessionId={sessionId}
                messageId={messageId}
                {...(storedPartIndex === undefined ? {} : { storedPartIndex })}
              />
            ) : (
              <span className="message-attachment__icon" aria-hidden="true">
                <Icon size={15} />
              </span>
            )}
            <span className="message-attachment__copy">
              <strong>{attachment.name}</strong>
              <small>{formatBytes(attachment.size)}</small>
            </span>
          </>
        );

        return attachment.path && allowLocalFiles ? (
          <button
            className="message-attachment"
            type="button"
            title={tr("\u6253\u5F00\u6587\u4EF6")}
            key={`${attachment.name}:${attachment.size}:${storedPartIndex ?? index}`}
            onClick={() => {
              if (!attachment.path) {
                return;
              }
              onOpenFile(attachment.path);
            }}
          >
            {content}
          </button>
        ) : (
          <div
            className="message-attachment"
            key={`${attachment.name}:${attachment.size}:${storedPartIndex ?? index}`}
          >
            {content}
          </div>
        );
      })}
    </fieldset>
  );
}

function MessageAttachmentImage({
  attachment,
  sessionId,
  messageId,
  storedPartIndex,
}: {
  attachment: ChatAttachmentInput;
  sessionId: string;
  messageId: string;
  storedPartIndex?: number;
}) {
  const [dataUrl, setDataUrl] = useState(attachment.dataUrl);
  const [loadFailed, setLoadFailed] = useState(false);
  const previewRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (dataUrl || storedPartIndex === undefined) return;
    let cancelled = false;
    let requested = false;
    const load = () => {
      if (requested || cancelled) return;
      requested = true;
      setLoadFailed(false);
      void window.mingshen
        .getSessionMessageAttachment({ sessionId, messageId, partIndex: storedPartIndex })
        .then((stored) => {
          if (!cancelled) setDataUrl(stored.dataUrl);
        })
        .catch(() => {
          if (!cancelled) setLoadFailed(true);
        });
    };
    const element = previewRef.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      load();
      return () => {
        cancelled = true;
      };
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          load();
          observer.disconnect();
        }
      },
      { rootMargin: "160px" },
    );
    observer.observe(element);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [dataUrl, messageId, sessionId, storedPartIndex]);

  return (
    <span
      className="message-attachment__preview"
      ref={previewRef}
      data-load-state={loadFailed ? "error" : dataUrl ? "loaded" : "loading"}
      title={loadFailed ? tr("附件预览加载失败") : undefined}
    >
      {loadFailed ? (
        <ImageOff aria-hidden="true" size={15} />
      ) : dataUrl ? (
        <img src={dataUrl} alt="" onError={() => setLoadFailed(true)} />
      ) : (
        <Image aria-hidden="true" size={15} />
      )}
    </span>
  );
}

const MessageRow = memo(function MessageRow({
  message,
  orbit,
  child,
  executionGroup,
  revealWorkflow,
  toolDetails,
  messages,
  activeToolDetails,
  onOpenWorkspace,
  onRewriteMessage,
  onRewritePreparationChange,
  rewriteDisabled,
  truncated,
  editingLocked,
  workspacePath,
  onOpenError,
  onOpenFile,
  allowLocalFiles,
  showAssistantHeader,
}: {
  message: SessionMessage;
  orbit: boolean;
  child: boolean;
  executionGroup: boolean;
  revealWorkflow: boolean;
  toolDetails: ReturnType<typeof collectToolDetails>;
  messages: SessionMessage[];
  activeToolDetails: ReadonlySet<NonNullable<ReturnType<typeof toolDetailsForMessage>>>;
  onOpenWorkspace: () => void;
  onRewriteMessage: (messageId: string, text: string) => Promise<void>;
  onRewritePreparationChange: (preparing: boolean) => void;
  rewriteDisabled: boolean;
  truncated: boolean;
  editingLocked: boolean;
  workspacePath: string | null;
  onOpenError: (message: string) => void;
  onOpenFile: (path: string) => void;
  allowLocalFiles: boolean;
  showAssistantHeader: boolean;
}) {
  useLocale();
  const { confirm } = useDialog();
  const text = message.parts
    .filter((part): part is Extract<(typeof message.parts)[number], { type: "text" }> => {
      return part.type === "text";
    })
    .map((part) => part.text)
    .join("\n\n");
  const reasoning = message.parts
    .filter((part): part is Extract<(typeof message.parts)[number], { type: "reasoning" }> => {
      return part.type === "reasoning";
    })
    .map((part) => part.text)
    .join("\n\n");
  const error = message.parts.find((part) => part.type === "error");
  const attachments = message.parts.flatMap((part) =>
    part.type === "attachment"
      ? [
          {
            attachment: part.attachment,
            ...(part.storedPartIndex === undefined
              ? {}
              : { storedPartIndex: part.storedPartIndex }),
          },
        ]
      : [],
  );
  const toolCalls = message.parts.filter(
    (part): part is Extract<(typeof message.parts)[number], { type: "tool_call" }> =>
      part.type === "tool_call",
  );
  const visibleToolCalls = toolCalls.filter((call) => {
    const detail = toolDetailsForMessage(toolDetails, message.id, call.callId);
    return !detail || !activeToolDetails.has(detail);
  });
  const workflowFailures = summarizeWorkflowFailures(
    visibleToolCalls.map((call) => ({
      call,
      details: toolDetailsForMessage(toolDetails, message.id, call.callId),
    })),
  );
  const runSummaryPart = message.parts.find(
    (part): part is Extract<(typeof message.parts)[number], { type: "run_summary" }> =>
      part.type === "run_summary",
  );
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(text);
  const [actionBusy, setActionBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const rewriteDisabledRef = useRef(rewriteDisabled);
  rewriteDisabledRef.current = rewriteDisabled;
  const editingLockedRef = useRef(editingLocked);
  editingLockedRef.current = editingLocked;

  useEffect(() => {
    setEditDraft(text);
  }, [text]);

  useEffect(() => {
    if (editing) {
      editRef.current?.focus();
    }
  }, [editing]);

  if (runSummaryPart) {
    return (
      <RunSummaryCard
        summary={runSummaryPart.summary}
        onOpenWorkspace={onOpenWorkspace}
        onOpenFile={onOpenFile}
      />
    );
  }

  if (message.role === "user") {
    const submitRewrite = async () => {
      if ((!editDraft.trim() && attachments.length === 0) || rewriteDisabled || actionBusy) {
        return;
      }
      setActionBusy(true);
      setActionError(null);
      onRewritePreparationChange(true);
      try {
        await onRewriteMessage(message.id, editDraft);
        flushSync(() => setEditing(false));
      } catch (cause) {
        setActionError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        onRewritePreparationChange(false);
        setActionBusy(false);
      }
    };
    const retry = async () => {
      if (rewriteDisabled || actionBusy) {
        return;
      }
      const confirmed = await confirm({
        title: tr("\u91CD\u65B0\u53D1\u9001\u6D88\u606F"),
        description: tr(
          "\u8FD9\u4F1A\u5220\u9664\u5F53\u524D\u6D88\u606F\u4EE5\u53CA\u5B83\u4E4B\u540E\u7684\u6240\u6709\u5BF9\u8BDD\u5185\u5BB9\uFF0C\u7136\u540E\u91CD\u65B0\u53D1\u9001\u539F\u59CB\u6D88\u606F\u548C\u9644\u4EF6\u3002",
        ),
        confirmLabel: tr("\u8986\u76D6\u5E76\u91CD\u8BD5"),
        tone: "danger",
      });
      if (!confirmed || rewriteDisabledRef.current) {
        return;
      }
      setActionBusy(true);
      setActionError(null);
      try {
        await onRewriteMessage(message.id, text);
      } catch (cause) {
        setActionError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setActionBusy(false);
      }
    };
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1400);
      } catch (cause) {
        setActionError(cause instanceof Error ? cause.message : String(cause));
      }
    };
    return (
      <article
        className="message message--user"
        id={`message-${message.id}`}
        data-message-id={message.id}
        data-message-seq={message.seq}
        data-unsaved={editing && editDraft !== text}
      >
        {orbit ? (
          <OrbitMessageMeta user child={child} createdAt={message.createdAt} />
        ) : (
          <div className="message__meta">
            <span>{tr("\u4F60")}</span>
          </div>
        )}
        {editing ? (
          <div className="user-message-editor">
            {attachments.length > 0 ? (
              <>
                <MessageAttachments
                  attachments={attachments}
                  sessionId={message.sessionId}
                  messageId={message.id}
                  onOpenFile={onOpenFile}
                  allowLocalFiles={allowLocalFiles}
                />
                <p>{tr("原附件会保留并随本次重发。")}</p>
              </>
            ) : null}
            <textarea
              ref={editRef}
              value={editDraft}
              disabled={editingLocked}
              onChange={(event) => {
                if (!editingLockedRef.current) setEditDraft(event.target.value);
              }}
              rows={4}
              aria-label={tr("\u4FEE\u6539\u6D88\u606F")}
            />

            <p>
              {tr(
                "\u53D1\u9001\u540E\u4F1A\u5220\u9664\u8FD9\u6761\u6D88\u606F\u4E4B\u540E\u7684\u6240\u6709\u5BF9\u8BDD\u5185\u5BB9\u3002",
              )}
            </p>
            <div className="user-message-editor__actions">
              <button
                className="btn btn--ghost"
                type="button"
                onClick={() => {
                  setEditDraft(text);
                  setEditing(false);
                  setActionError(null);
                }}
                disabled={actionBusy || editingLocked}
              >
                {tr("\u53D6\u6D88")}
              </button>
              <button
                className="btn btn--primary"
                type="button"
                onClick={() => void submitRewrite()}
                disabled={
                  (!editDraft.trim() && attachments.length === 0) || rewriteDisabled || actionBusy
                }
              >
                {actionBusy ? <LoaderCircle className="spin" aria-hidden="true" size={14} /> : null}
                {tr("\u4FDD\u5B58\u5E76\u53D1\u9001")}
              </button>
            </div>
          </div>
        ) : (
          <>
            {text && !truncated ? (
              <div className="message__content">
                <MarkdownLite
                  text={text}
                  workspacePath={workspacePath}
                  onOpenError={onOpenError}
                  onOpenFile={onOpenFile}
                  allowLocalFiles={allowLocalFiles}
                />
              </div>
            ) : null}
            {attachments.length > 0 ? (
              <MessageAttachments
                attachments={attachments}
                sessionId={message.sessionId}
                messageId={message.id}
                onOpenFile={onOpenFile}
                allowLocalFiles={allowLocalFiles}
              />
            ) : null}
            {truncated ? (
              <>
                <p className="conversation-history-note">
                  {tr("这条消息仅显示部分内容，不能编辑或重新发送。")}
                </p>
                <LargeMessageSource sessionId={message.sessionId} messageId={message.id} />
              </>
            ) : null}
            <fieldset className="message-actions" aria-label={tr("\u6D88\u606F\u64CD\u4F5C")}>
              <button
                className="message-action"
                type="button"
                title={tr("\u590D\u5236\u6D88\u606F")}
                aria-label={tr("\u590D\u5236\u6D88\u606F")}
                disabled={truncated}
                onClick={() => void copy()}
              >
                {copied ? (
                  <Check aria-hidden="true" size={14} />
                ) : (
                  <Copy aria-hidden="true" size={14} />
                )}
              </button>
              <button
                className="message-action"
                type="button"
                title={tr("\u4FEE\u6539\u6D88\u606F\u5E76\u8986\u76D6\u540E\u7EED\u5BF9\u8BDD")}
                aria-label={tr("\u4FEE\u6539\u6D88\u606F")}
                disabled={rewriteDisabled}
                onClick={() => setEditing(true)}
              >
                <SquarePen aria-hidden="true" size={14} />
              </button>
              <button
                className="message-action"
                type="button"
                title={tr("\u91CD\u65B0\u53D1\u9001\u5E76\u8986\u76D6\u540E\u7EED\u5BF9\u8BDD")}
                aria-label={tr("\u91CD\u8BD5\u6D88\u606F")}
                disabled={rewriteDisabled}
                onClick={() => void retry()}
              >
                {actionBusy ? (
                  <LoaderCircle className="spin" aria-hidden="true" size={14} />
                ) : (
                  <RotateCcw aria-hidden="true" size={14} />
                )}
              </button>
            </fieldset>
          </>
        )}
        {actionError ? <p className="message-action-error">{actionError}</p> : null}
      </article>
    );
  }

  if (!text && !reasoning && !error && toolCalls.length > 0 && visibleToolCalls.length === 0) {
    return null;
  }

  if (message.role === "tool") {
    return truncated ? (
      <article className="message message--assistant" data-message-id={message.id}>
        <p className="conversation-history-note">{tr("工具消息仅显示部分内容。")}</p>
        <LargeMessageSource sessionId={message.sessionId} messageId={message.id} />
      </article>
    ) : null;
  }

  const renderToolCall = (toolCall: (typeof visibleToolCalls)[number]) => {
    const detail = toolDetailsForMessage(toolDetails, message.id, toolCall.callId);
    const outcome = toolOutcomeForToolCall(messages, message, toolCall.callId);
    return (
      <Fragment key={toolCall.callId}>
        <ToolCallDetails
          toolCall={toolCall}
          output={detail?.output}
          isError={detail?.isError}
          orbit={orbit}
        />
        {outcome ? (
          <ExpandableText
            className="activity-file-details"
            label={tr("工具结果校验")}
            preview={toolOutcomeInlineLabel(outcome)}
            text={toolOutcomeDetailLines(outcome).join("\n")}
            tone={toolOutcomeHasRisk(outcome) ? "error" : undefined}
          />
        ) : null}
      </Fragment>
    );
  };

  if (executionGroup) {
    const visibleCalls = new Set(visibleToolCalls);
    return (
      <article
        className="message message--assistant message--execution"
        data-message-id={message.id}
      >
        {orderedExecutionParts(message, visibleCalls).map(({ part, index }) =>
          part.type === "reasoning" ? (
            <Reasoning className="reasoning-block" key={`reasoning:${index}`}>
              <ReasoningHeader>{tr("思考摘要")}</ReasoningHeader>
              <ReasoningContent>
                <p>
                  <WorkflowLinkedText text={part.text} />
                </p>
              </ReasoningContent>
            </Reasoning>
          ) : (
            renderToolCall(part)
          ),
        )}
      </article>
    );
  }

  return (
    <article className="message message--assistant" data-message-id={message.id}>
      {showAssistantHeader ? (
        orbit ? (
          <OrbitMessageMeta child={child} createdAt={message.createdAt} />
        ) : (
          <div className="message__meta">
            <span>MINGSHEN</span>
          </div>
        )
      ) : null}
      {reasoning ? (
        <Reasoning className="reasoning-block">
          <ReasoningHeader>{tr("思考摘要")}</ReasoningHeader>
          <ReasoningContent>
            <p>
              <WorkflowLinkedText text={reasoning} />
            </p>
          </ReasoningContent>
        </Reasoning>
      ) : null}
      {text && !truncated ? (
        <div className="message__content">
          <MarkdownLite
            text={text}
            workspacePath={workspacePath}
            onOpenError={onOpenError}
            onOpenFile={onOpenFile}
            allowLocalFiles={allowLocalFiles}
          />
        </div>
      ) : null}
      {truncated ? (
        <>
          <p className="conversation-history-note">{tr("这条消息仅显示部分内容。")}</p>
          <LargeMessageSource sessionId={message.sessionId} messageId={message.id} markdown />
        </>
      ) : null}
      <WorkflowRecords
        calls={visibleToolCalls}
        hasReasoning={false}
        failedCount={workflowFailures.count}
        latestFailure={workflowFailures.latest}
        expandedByDefault={revealWorkflow}
        orbit={orbit}
      >
        {visibleToolCalls.map(renderToolCall)}
      </WorkflowRecords>
      {error?.type === "error" ? (
        <ExpandableText className="message-error" text={error.message} tone="error" />
      ) : null}
      {text && toolCalls.length === 0 && !truncated ? (
        <fieldset
          className="message-actions message-actions--assistant"
          aria-label={tr("消息操作")}
        >
          <CopyButton text={text} label={tr("复制回复")} />
        </fieldset>
      ) : null}
    </article>
  );
});
