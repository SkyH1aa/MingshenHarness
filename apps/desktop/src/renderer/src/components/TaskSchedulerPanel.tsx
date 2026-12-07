import {
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  Bot,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  GitBranch,
  Inbox,
  LayoutGrid,
  ListFilter,
  Network,
  PanelsTopLeft,
  RefreshCw,
  Route,
  Search,
  Users,
  Workflow,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  SchedulerEvent,
  SchedulerMode,
  SchedulerPage,
  SchedulerQuery,
  SchedulerTask,
  SchedulerTaskDetail,
  SchedulerTaskStatus,
} from "../../../shared/scheduler";
import { useLocale } from "../i18n";
import {
  SCHEDULER_DIAGRAM_LIMIT,
  SCHEDULER_EVENT_PAGE,
  SCHEDULER_PAGE_SIZE,
  SCHEDULER_VIEWS,
  type SchedulerLocale,
  type SchedulerView,
  schedulerDeliveryStatusLabel,
  schedulerDuration,
  schedulerEventInvalidates,
  schedulerStatusLabel,
  schedulerTaskName,
  schedulerTime,
} from "../lib/task-scheduler";
import { SchedulerStatus, SchedulerVisuals } from "./TaskSchedulerVisuals";
import "./TaskSchedulerPanel.css";

const strings = {
  "zh-CN": {
    title: "任务调度",
    subtitle: "查看单 Agent、子 Agent 与智能体团队的真实运行。",
    back: "返回用量总览",
    refresh: "刷新任务",
    all: "全部任务",
    single: "单 Agent",
    subagent: "有子 Agent",
    team: "智能体团队",
    total: "保留运行",
    active: "执行中",
    waiting: "等待处理",
    completed: "已完成",
    partial: "部分交付",
    failed: "失败 / 阻止",
    interrupted: "已中断",
    states: "执行状态",
    allStates: "全部状态",
    search: "搜索任务标题、Agent 或运行 ID",
    searchShort: "搜索任务",
    searchSubmit: "搜索",
    clear: "清空搜索",
    loading: "正在读取本地运行记录…",
    error: "无法读取调度任务。请重试。",
    stale: "刷新失败，保留上次成功读取的任务。",
    retry: "重试",
    empty: "当前筛选没有运行记录。",
    firstRun: "发送一条对话任务后，实际运行会出现在这里。",
    retention: "仅显示本机保留的运行记录；早期版本和导入的纯聊天历史不生成调度任务。",
    countScope: "计数对应搜索范围，包含全部类型和状态，最多延迟 5 秒；列表状态实时读取。",
    loaded: "本页",
    tasks: "项运行",
    page: "页",
    previous: "上一页",
    next: "下一页",
    fresh: "更新于",
    select: "选择一项运行查看详情。",
    detail: "运行详情",
    detailLoading: "正在读取运行详情…",
    detailError: "无法读取这项运行。它可能已被删除，请刷新列表后重试。",
    detailStale: "刷新详情失败，保留上次成功读取的运行详情。",
    open: "打开对话",
    opening: "正在定位…",
    openError: "未能打开对话。它可能已被删除，或当前编辑尚未确认。",
    openUnsupported: "当前窗口没有提供会话跳转入口。",
    metadata: "运行信息",
    created: "创建",
    updated: "最近更新",
    duration: "耗时",
    runtimeState: "Runtime 状态",
    deliveryState: "交付状态",
    completionReason: "完成原因",
    decided: "判定时间",
    workspace: "工作目录",
    noWorkspace: "无工作目录",
    children: "子运行",
    profile: "Agent",
    id: "运行 ID",
    source: "来源",
    parent: "父运行",
    events: "执行事件",
    eventEmpty: "没有保留的执行事件。",
    eventDetail: "事件详情",
    truncated: "为保持长任务流畅，此处只读取有界的事件与关联记录；完整上下文可打开对话查看。",
    diagramBound: "图表最多显示 24 项记录，其余可在事件列表或原对话查看。",
    selectedRun: "选中运行",
    modeLabel: "任务类型",
    viewLabel: "调度视图",
    moreViews: "更多视图",
    counts: "状态统计",
    inbox: "任务收件箱",
    fleet: "Agent 舰队",
    flowchart: "计划流程图",
    branches: "并行分支",
    crew: "团队成员",
    flame: "耗时火焰",
    graph: "工具网络",
    handoff: "交接记录",
    lanes: "执行泳道",
    metro: "事件线路",
    workloads: "工作负载",
  },
  en: {
    title: "Task scheduler",
    subtitle: "Inspect actual single Agent, SubAgent and Agent Team runs.",
    back: "Back to usage overview",
    refresh: "Refresh tasks",
    all: "All tasks",
    single: "Single Agent",
    subagent: "With SubAgents",
    team: "Agent Teams",
    total: "Retained runs",
    active: "Active",
    waiting: "Needs attention",
    completed: "Completed",
    partial: "Partially delivered",
    failed: "Failed / blocked",
    interrupted: "Interrupted",
    states: "Run status",
    allStates: "All states",
    search: "Search task titles, Agents or run IDs",
    searchShort: "Search tasks",
    searchSubmit: "Search",
    clear: "Clear search",
    loading: "Reading local run records…",
    error: "Could not load scheduling tasks. Please retry.",
    stale: "Refresh failed; showing the last successfully loaded tasks.",
    retry: "Retry",
    empty: "No runs match these filters.",
    firstRun: "Send a conversation task to see its actual run here.",
    retention:
      "Only retained local run records are shown. Early versions and imported chat-only history do not create scheduler tasks.",
    countScope:
      "Counts match the search across all modes and statuses and may lag by 5 seconds. List statuses are read live.",
    loaded: "On this page",
    tasks: "runs",
    page: "page",
    previous: "Previous page",
    next: "Next page",
    fresh: "Updated",
    select: "Choose a run to inspect its details.",
    detail: "Run detail",
    detailLoading: "Reading run details…",
    detailError: "Could not load this run. It may have been deleted. Refresh the list and retry.",
    detailStale: "Detail refresh failed; showing the last successfully loaded run details.",
    open: "Open conversation",
    opening: "Locating…",
    openError:
      "Could not open the conversation. It may have been deleted or an unsaved edit may still need confirmation.",
    openUnsupported: "Conversation navigation is unavailable in this window.",
    metadata: "Run information",
    created: "Created",
    updated: "Last update",
    duration: "Duration",
    runtimeState: "Runtime status",
    deliveryState: "Delivery outcome",
    completionReason: "Completion reason",
    decided: "Decided",
    workspace: "Workspace",
    noWorkspace: "No workspace",
    children: "Child runs",
    profile: "Agent",
    id: "Run ID",
    source: "Source",
    parent: "Parent run",
    events: "Execution events",
    eventEmpty: "No execution events are retained.",
    eventDetail: "Event details",
    truncated:
      "Events and related records are bounded to keep long tasks responsive. Open the conversation for full context.",
    diagramBound:
      "Diagrams show up to 24 records. Inspect other records in the event list or the original conversation.",
    selectedRun: "Selected run",
    modeLabel: "Task mode",
    viewLabel: "Scheduler views",
    moreViews: "More views",
    counts: "Status counts",
    inbox: "Task inbox",
    fleet: "Agent fleet",
    flowchart: "Plan flowchart",
    branches: "Parallel branches",
    crew: "Team members",
    flame: "Duration flame",
    graph: "Tool network",
    handoff: "Handoffs",
    lanes: "Execution lanes",
    metro: "Event routes",
    workloads: "Workloads",
  },
} as const;
type Copy = (typeof strings)[keyof typeof strings];
const viewIcons = {
  inbox: Inbox,
  fleet: LayoutGrid,
  flowchart: Workflow,
  branches: GitBranch,
  crew: Users,
  flame: BarChart3,
  graph: Network,
  handoff: ArrowUpRight,
  lanes: ListFilter,
  metro: Route,
  workloads: Bot,
};
const primaryViews: readonly SchedulerView[] = ["inbox", "flowchart", "lanes"];

function ViewControls({
  view,
  setView,
  c,
}: {
  view: SchedulerView;
  setView: (view: SchedulerView) => void;
  c: Copy;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    if (!menuOpen) return;
    const dismiss = (event: PointerEvent | FocusEvent) => {
      if (menu.current && event.target instanceof Node && !menu.current.contains(event.target))
        menu.current.open = false;
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [menuOpen]);
  const button = (key: SchedulerView, secondary: boolean) => {
    const Icon = viewIcons[key];
    return (
      <button
        type="button"
        key={key}
        data-testid={`scheduler-view-${key}`}
        aria-pressed={view === key}
        onClick={() => {
          setView(key);
          if (secondary && menu.current) {
            menu.current.open = false;
            trigger.current?.focus({ preventScroll: true });
          }
        }}
      >
        <Icon size={15} aria-hidden="true" />
        <span>{c[key]}</span>
      </button>
    );
  };
  const moreActive = !primaryViews.includes(view);
  return (
    <fieldset className="task-scheduler__views" aria-label={c.viewLabel}>
      {primaryViews.map((key) => button(key, false))}
      <details
        className="scheduler-view-menu"
        ref={menu}
        onToggle={(event) => setMenuOpen(event.currentTarget.open)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && menu.current?.open) {
            event.preventDefault();
            event.stopPropagation();
            menu.current.open = false;
            trigger.current?.focus();
          }
        }}
      >
        <summary
          ref={trigger}
          data-active={moreActive}
          data-testid="scheduler-more-views"
          aria-label={moreActive ? `${c.moreViews} · ${c[view]}` : c.moreViews}
        >
          <PanelsTopLeft size={15} aria-hidden="true" />
          <span>{moreActive ? c[view] : c.moreViews}</span>
          <ChevronDown size={13} aria-hidden="true" />
        </summary>
        <div className="scheduler-view-menu__options">
          {SCHEDULER_VIEWS.filter((key) => !primaryViews.includes(key)).map((key) =>
            button(key, true),
          )}
        </div>
      </details>
    </fieldset>
  );
}
const statuses: SchedulerTaskStatus[] = [
  "accepted",
  "preparing",
  "running",
  "waiting_approval",
  "waiting_user",
  "completed",
  "partial",
  "failed",
  "interrupted",
  "blocked_policy",
];

function EventLedger({
  events,
  highlighted,
  onClearHighlight,
  locale,
  c,
}: {
  events: readonly SchedulerEvent[];
  highlighted: number | null;
  onClearHighlight: () => void;
  locale: SchedulerLocale;
  c: Copy;
}) {
  const [pickedPage, setPage] = useState(0);
  const highlightIndex = events.findIndex((event) => event.id === highlighted);
  const pages = Math.max(1, Math.ceil(events.length / SCHEDULER_EVENT_PAGE));
  const highlightPage =
    highlightIndex >= 0 ? Math.floor(highlightIndex / SCHEDULER_EVENT_PAGE) : null;
  const page = Math.min(highlightPage ?? pickedPage, pages - 1);
  const visible = events.slice(page * SCHEDULER_EVENT_PAGE, (page + 1) * SCHEDULER_EVENT_PAGE);
  return (
    <section className="scheduler-events" aria-label={c.events}>
      <header>
        <h3>
          <Clock3 size={15} />
          {c.events}
          <span>{events.length}</span>
        </h3>
        <nav aria-label={c.events}>
          <button
            type="button"
            data-testid="scheduler-events-previous"
            className="scheduler-icon-button"
            aria-label={c.previous}
            title={c.previous}
            disabled={page === 0}
            onClick={() => {
              onClearHighlight();
              setPage(page - 1);
            }}
          >
            <ChevronLeft size={14} />
          </button>
          <span>
            {page + 1} / {pages}
          </span>
          <button
            type="button"
            data-testid="scheduler-events-next"
            className="scheduler-icon-button"
            aria-label={c.next}
            title={c.next}
            disabled={page >= pages - 1}
            onClick={() => {
              onClearHighlight();
              setPage(page + 1);
            }}
          >
            <ChevronRight size={14} />
          </button>
        </nav>
      </header>
      {visible.length ? (
        <ol>
          {visible.map((event) => (
            <li
              key={event.id}
              data-tone={event.status}
              data-highlighted={event.id === highlighted || undefined}
            >
              <details
                open={event.id === highlighted || undefined}
                data-testid={`scheduler-event-${event.id}`}
              >
                <summary>
                  <i aria-hidden="true" />
                  <span>{event.title}</span>
                  <ChevronRight size={13} />
                </summary>
                <div className="scheduler-events__content">
                  <time dateTime={event.createdAt}>{schedulerTime(event.createdAt, locale)}</time>
                  <code>{event.type}</code>
                  {event.toolName ? <strong>{event.toolName}</strong> : null}
                  <p>{event.summary || "—"}</p>
                  {event.durationMs !== undefined ? (
                    <span>
                      {c.duration}: {schedulerDuration(event.durationMs, locale)}
                    </span>
                  ) : null}
                </div>
              </details>
            </li>
          ))}
        </ol>
      ) : (
        <p className="scheduler-empty">{c.eventEmpty}</p>
      )}
    </section>
  );
}

export function SchedulerTaskDetailView({
  data,
  tasks,
  view,
  locale,
  onSelectRun,
  onOpenConversation,
}: {
  data: SchedulerTaskDetail;
  tasks: readonly SchedulerTask[];
  view: SchedulerView;
  locale: SchedulerLocale;
  onSelectRun: (id: string) => void;
  onOpenConversation?: ((sessionId: string) => Promise<boolean>) | undefined;
}) {
  const c = strings[locale];
  const [highlighted, setHighlighted] = useState<number | null>(null);
  const ledgerRef = useRef<HTMLDetailsElement>(null);
  const [opening, setOpening] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const task = data.task;
  const inspectEvent = (id: number) => {
    if (ledgerRef.current) ledgerRef.current.open = true;
    setHighlighted((old) => (old === id ? null : id));
  };
  const hasTruncated = Object.values(data.truncated).some(Boolean);
  return (
    <article className="scheduler-detail" data-testid="scheduler-detail" aria-label={c.detail}>
      <header className="scheduler-detail__header">
        <div>
          <span className="scheduler-detail__agent">
            <Bot size={15} />
            {schedulerTaskName(task)}
            <span>{task.agentMode}</span>
          </span>
          <h2>{task.title}</h2>
          <SchedulerStatus task={task} locale={locale} />
        </div>
        <button
          type="button"
          data-testid="scheduler-open-conversation"
          disabled={opening || !onOpenConversation}
          title={!onOpenConversation ? c.openUnsupported : undefined}
          onClick={() => {
            if (!onOpenConversation || opening) return;
            setOpening(true);
            setOpenFailed(false);
            void Promise.resolve()
              .then(() => onOpenConversation(task.sessionId))
              .then(
                (opened) => {
                  if (mounted.current && !opened) setOpenFailed(true);
                },
                () => {
                  if (mounted.current) setOpenFailed(true);
                },
              )
              .finally(() => {
                if (mounted.current) setOpening(false);
              });
          }}
        >
          {opening ? c.opening : c.open}
          <ArrowUpRight size={15} />
        </button>
      </header>
      {openFailed ? (
        <p className="scheduler-error" role="alert" data-testid="scheduler-navigation-error">
          {c.openError}
        </p>
      ) : null}
      <SchedulerVisuals
        view={view}
        detail={data}
        tasks={tasks}
        locale={locale}
        onSelectRun={onSelectRun}
        onInspectEvent={inspectEvent}
      />
      {hasTruncated ? (
        <p className="scheduler-notice" data-testid="scheduler-detail-truncated">
          {c.truncated}
        </p>
      ) : null}
      {data.children.length > SCHEDULER_DIAGRAM_LIMIT ||
      data.steps.length > SCHEDULER_DIAGRAM_LIMIT ||
      data.events.length > SCHEDULER_DIAGRAM_LIMIT ? (
        <p className="scheduler-visual-note">{c.diagramBound}</p>
      ) : null}
      <details className="scheduler-metadata">
        <summary>
          {c.metadata}
          <ChevronRight size={14} />
        </summary>
        <dl>
          <div>
            <dt>{c.updated}</dt>
            <dd>{schedulerTime(task.updatedAt, locale)}</dd>
          </div>
          {task.completionDecision ? (
            <>
              <div>
                <dt>{c.runtimeState}</dt>
                <dd>{schedulerStatusLabel(task.runtimeStatus, locale)}</dd>
              </div>
              <div>
                <dt>{c.deliveryState}</dt>
                <dd>
                  {schedulerDeliveryStatusLabel(task.completionDecision.deliveryStatus, locale)}
                </dd>
              </div>
              <div>
                <dt>{c.completionReason}</dt>
                <dd>
                  <code>{task.completionDecision.reasonCode}</code>
                </dd>
              </div>
              <div>
                <dt>{c.decided}</dt>
                <dd>{schedulerTime(task.completionDecision.createdAt, locale)}</dd>
              </div>
            </>
          ) : null}
          <div>
            <dt>{c.modeLabel}</dt>
            <dd>{c[task.mode]}</dd>
          </div>
          <div>
            <dt>{c.children}</dt>
            <dd>{task.childCount}</dd>
          </div>
          <div>
            <dt>{c.id}</dt>
            <dd>
              <code>{task.runId}</code>
            </dd>
          </div>
          <div>
            <dt>{c.profile}</dt>
            <dd>{schedulerTaskName(task)}</dd>
          </div>
          <div>
            <dt>{c.workspace}</dt>
            <dd>{task.workspacePath || c.noWorkspace}</dd>
          </div>
          <div>
            <dt>{c.source}</dt>
            <dd>{task.source}</dd>
          </div>
          <div>
            <dt>{c.created}</dt>
            <dd>{schedulerTime(task.createdAt, locale)}</dd>
          </div>
          {task.parentRunId ? (
            <div>
              <dt>{c.parent}</dt>
              <dd>
                <button type="button" onClick={() => onSelectRun(task.parentRunId ?? "")}>
                  <code>{task.parentRunId}</code>
                  <ArrowUpRight size={13} />
                </button>
              </dd>
            </div>
          ) : null}
        </dl>
      </details>
      <details ref={ledgerRef} className="scheduler-event-disclosure">
        <summary>
          {c.events} <span>{data.events.length}</span>
          <ChevronRight size={14} />
        </summary>
        <EventLedger
          key={`${task.runId}:${view}`}
          events={data.events}
          highlighted={highlighted}
          onClearHighlight={() => setHighlighted(null)}
          locale={locale}
          c={c}
        />
      </details>
    </article>
  );
}

export default function TaskSchedulerPanel({
  onBack,
  onOpenConversation,
}: {
  onBack: () => void;
  onOpenConversation?: ((sessionId: string) => Promise<boolean>) | undefined;
}) {
  const locale = useLocale();
  const c = strings[locale];
  const [view, setView] = useState<SchedulerView>("inbox");
  const [mode, setMode] = useState<SchedulerMode | "all">("all");
  const [status, setStatus] = useState<SchedulerTaskStatus | "all">("all");
  const [search, setSearch] = useState("");
  const [searchDraft, setSearchDraft] = useState("");
  const [cursors, setCursors] = useState<Array<string | null>>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [pageReceipt, setPageReceipt] = useState<{
    query: SchedulerQuery;
    value: SchedulerPage;
  } | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [pageErrorQuery, setPageErrorQuery] = useState<SchedulerQuery | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<SchedulerTaskDetail | null>(null);
  const [detailPending, setDetailPending] = useState(false);
  const [detailErrorRun, setDetailErrorRun] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const cursor = cursors[pageIndex] ?? null;
  const listEpoch = useRef(0);
  const detailEpoch = useRef(0);
  const listBusy = useRef(false);
  const resetPage = () => {
    setCursors([null]);
    setPageIndex(0);
    setSelected(null);
    setPageReceipt(null);
    setDetail(null);
    setListLoading(true);
    setPageErrorQuery(null);
    setRefresh((old) => old + 1);
  };
  const query = useMemo(
    () => ({ mode, status, search, cursor, limit: SCHEDULER_PAGE_SIZE }),
    [mode, status, search, cursor],
  );
  const page = pageReceipt?.query === query ? pageReceipt.value : null;
  const pageError = pageErrorQuery === query;
  const loading = listLoading || (!page && !pageError);
  const currentDetail = detail?.task.runId === selected ? detail : null;
  const detailError = detailErrorRun === selected && selected !== null;
  const detailLoading = detailPending || Boolean(selected && !currentDetail && !detailError);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh explicitly revalidates the same persisted query.
  useEffect(() => {
    const epoch = ++listEpoch.current;
    listBusy.current = true;
    setListLoading(true);
    setPageErrorQuery(null);
    void Promise.resolve()
      .then(() => window.mingshen.listSchedulerTasks(query))
      .then(
        (value) => {
          if (epoch !== listEpoch.current) return;
          setPageReceipt({ query, value });
          setSelected((old) => old ?? value.tasks[0]?.runId ?? null);
        },
        () => {
          if (epoch === listEpoch.current) setPageErrorQuery(query);
        },
      )
      .finally(() => {
        if (epoch === listEpoch.current) {
          setListLoading(false);
          listBusy.current = false;
        }
      });
    return () => {
      listEpoch.current += 1;
    };
  }, [query, refresh]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh explicitly revalidates the selected run.
  useEffect(() => {
    if (!selected) {
      setDetail(null);
      setDetailPending(false);
      setDetailErrorRun(null);
      return;
    }
    const epoch = ++detailEpoch.current;
    setDetailPending(true);
    setDetailErrorRun(null);
    void Promise.resolve()
      .then(() => window.mingshen.getSchedulerTaskDetail(selected))
      .then(
        (value) => {
          if (epoch !== detailEpoch.current) return;
          if (value?.task.runId === selected) setDetail(value);
          else setDetailErrorRun(selected);
        },
        () => {
          if (epoch === detailEpoch.current) setDetailErrorRun(selected);
        },
      )
      .finally(() => {
        if (epoch === detailEpoch.current) setDetailPending(false);
      });
    return () => {
      detailEpoch.current += 1;
    };
  }, [selected, refresh]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let dirty = false;
    const flush = () => {
      timer = null;
      if (document.hidden) {
        dirty = true;
        return;
      }
      if (listBusy.current) {
        dirty = true;
        timer = setTimeout(flush, 1_200);
        return;
      }
      dirty = false;
      setRefresh((old) => old + 1);
    };
    const schedule = () => {
      if (timer === null) timer = setTimeout(flush, 1_200);
    };
    const off = window.mingshen.onRuntimeEvent((event) => {
      if (!schedulerEventInvalidates(event)) return;
      dirty = true;
      if (!document.hidden) schedule();
    });
    const visible = () => {
      if (!document.hidden && dirty) schedule();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      off();
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);
  const tasks = page?.tasks ?? [];
  return (
    <main className="task-scheduler" data-testid="task-scheduler" aria-busy={loading}>
      <header className="task-scheduler__header">
        <div>
          <button
            type="button"
            className="task-scheduler__back"
            data-testid="scheduler-back"
            onClick={onBack}
          >
            <ArrowLeft size={15} />
            {c.back}
          </button>
          <h1>{c.title}</h1>
        </div>
        <button
          type="button"
          data-testid="scheduler-refresh"
          disabled={loading}
          onClick={() => setRefresh((old) => old + 1)}
        >
          <RefreshCw size={15} />
          {c.refresh}
        </button>
      </header>
      <div className="task-scheduler__summary">
        <dl className="task-scheduler__counts" title={c.countScope}>
          {(["active", "waiting"] as const).map((key) => (
            <div key={key} data-count={key}>
              <dt>{c[key]}</dt>
              <dd>{page ? page.counts[key].toLocaleString(locale) : "—"}</dd>
            </div>
          ))}
        </dl>
        <details className="scheduler-count-details">
          <summary>
            {c.counts}
            <ChevronDown size={13} />
          </summary>
          <dl className="task-scheduler__counts">
            {(["total", "completed", "partial", "failed", "interrupted"] as const).map((key) => (
              <div key={key} data-count={key}>
                <dt>{c[key]}</dt>
                <dd>{page ? page.counts[key].toLocaleString(locale) : "—"}</dd>
              </div>
            ))}
          </dl>
        </details>
      </div>
      <div className="task-scheduler__filters">
        <fieldset
          className="task-scheduler__modes"
          aria-label={c.modeLabel}
          data-testid="scheduler-mode-filter"
        >
          {(["all", "single", "subagent", "team"] as const).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={mode === key}
              data-testid={`scheduler-mode-${key}`}
              onClick={() => {
                setMode(key);
                resetPage();
              }}
            >
              <span>{c[key]}</span>
              {page ? <small>{key === "all" ? page.counts.total : page.counts[key]}</small> : null}
            </button>
          ))}
        </fieldset>
        <div className="task-scheduler__filter-row">
          <label>
            {c.states}
            <select
              data-testid="scheduler-status-filter"
              value={status}
              onChange={(event) => {
                setStatus(event.target.value as SchedulerTaskStatus | "all");
                resetPage();
              }}
            >
              <option value="all">{c.allStates}</option>
              {statuses.map((value) => (
                <option value={value} key={value}>
                  {schedulerStatusLabel(value, locale)}
                </option>
              ))}
            </select>
          </label>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setSearch(searchDraft.trim());
              resetPage();
            }}
          >
            <label className="task-scheduler__search">
              <Search size={15} />
              <span className="visually-hidden">{c.search}</span>
              <input
                data-testid="scheduler-search"
                type="search"
                value={searchDraft}
                maxLength={200}
                placeholder={c.searchShort}
                onChange={(event) => setSearchDraft(event.target.value)}
              />
            </label>
            <button type="submit" title={c.searchSubmit} aria-label={c.searchSubmit}>
              <Search size={15} />
            </button>
            {search ? (
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setSearchDraft("");
                  resetPage();
                }}
              >
                {c.clear}
              </button>
            ) : null}
          </form>
        </div>
      </div>
      <ViewControls view={view} setView={setView} c={c} />
      {pageError && !page ? (
        <div className="scheduler-error" role="alert" data-testid="scheduler-error">
          <p>{c.error}</p>
          <button type="button" onClick={() => setRefresh((old) => old + 1)}>
            {c.retry}
          </button>
        </div>
      ) : null}
      {loading && !page ? (
        <p className="scheduler-loading" data-testid="scheduler-loading" role="status">
          {c.loading}
        </p>
      ) : null}
      {!loading && !tasks.length && !pageError ? (
        <div className="scheduler-empty scheduler-empty--initial" data-testid="scheduler-empty">
          <Inbox size={24} />
          <strong>{c.empty}</strong>
          <p>{c.firstRun}</p>
        </div>
      ) : null}
      {tasks.length || currentDetail ? (
        <div className="task-scheduler__body">
          <section className="task-scheduler__task-list" aria-label={c.all}>
            <header>
              <span>
                {c.loaded} {tasks.length} {c.tasks}
              </span>
              <span>
                {pageIndex + 1} {c.page}
              </span>
            </header>
            <ol>
              {tasks.map((task) => (
                <li key={task.runId}>
                  <button
                    type="button"
                    data-testid={`scheduler-task-${task.runId}`}
                    aria-pressed={selected === task.runId}
                    onClick={() => {
                      setSelected(task.runId);
                      setDetailErrorRun(null);
                    }}
                  >
                    <span className="scheduler-task-row__head">
                      <strong title={task.title}>{task.title}</strong>
                      <SchedulerStatus task={task} locale={locale} />
                    </span>
                    <span className="scheduler-task-row__agent">
                      {task.team?.name || schedulerTaskName(task)}
                      <small>{c[task.mode]}</small>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
            <footer>
              <button
                type="button"
                className="scheduler-icon-button"
                data-testid="scheduler-previous"
                aria-label={c.previous}
                title={c.previous}
                disabled={pageIndex === 0 || loading}
                onClick={() => {
                  setPageIndex((old) => Math.max(0, old - 1));
                  setSelected(null);
                }}
              >
                <ChevronLeft size={16} />
              </button>
              <span>{pageIndex + 1}</span>
              <button
                type="button"
                className="scheduler-icon-button"
                data-testid="scheduler-next"
                aria-label={c.next}
                title={c.next}
                disabled={!page?.hasMore || !page.nextCursor || loading}
                onClick={() => {
                  if (!page?.nextCursor) return;
                  setCursors((old) => [...old.slice(0, pageIndex + 1), page.nextCursor]);
                  setPageIndex((old) => old + 1);
                  setSelected(null);
                }}
              >
                <ChevronRight size={16} />
              </button>
            </footer>
          </section>
          <div className="task-scheduler__detail-slot" aria-busy={detailLoading}>
            {detailLoading && !currentDetail ? (
              <p className="scheduler-loading" data-testid="scheduler-detail-loading" role="status">
                {c.detailLoading}
              </p>
            ) : null}
            {currentDetail ? (
              <SchedulerTaskDetailView
                key={currentDetail.task.runId}
                data={currentDetail}
                tasks={tasks}
                view={view}
                locale={locale}
                onSelectRun={setSelected}
                onOpenConversation={onOpenConversation}
              />
            ) : !detailLoading && !detailError ? (
              <p className="scheduler-empty">{c.select}</p>
            ) : null}
            {detailError ? (
              <div className="scheduler-error" data-testid="scheduler-detail-error" role="alert">
                <p>{currentDetail ? c.detailStale : c.detailError}</p>
                <button type="button" onClick={() => setRefresh((old) => old + 1)}>
                  {c.retry}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {pageError && page ? (
        <div className="scheduler-error" role="alert" data-testid="scheduler-error">
          <p>{c.stale}</p>
          <button type="button" onClick={() => setRefresh((old) => old + 1)}>
            {c.retry}
          </button>
        </div>
      ) : null}
      <footer className="task-scheduler__footer">
        <p>{c.retention}</p>
        <p>{c.countScope}</p>
        {page ? (
          <time>
            {c.fresh} {schedulerTime(page.generatedAt, locale)}
          </time>
        ) : null}
      </footer>
    </main>
  );
}
