import {
  ArrowDownRight,
  ArrowRight,
  Bot,
  Check,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  Clock3,
  GitBranch,
  ListTodo,
  Network,
  Wrench,
} from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import type { SchedulerTask, SchedulerTaskDetail } from "../../../shared/scheduler";
import {
  SCHEDULER_DIAGRAM_LIMIT,
  type SchedulerLocale,
  type SchedulerView,
  schedulerDuration,
  schedulerEventRoute,
  schedulerIntervals,
  schedulerPlanGraph,
  schedulerStatusLabel,
  schedulerStatusTone,
  schedulerTaskName,
  schedulerTime,
  schedulerTools,
} from "../lib/task-scheduler";

type Props = {
  view: SchedulerView;
  detail: SchedulerTaskDetail;
  tasks: readonly SchedulerTask[];
  locale: SchedulerLocale;
  onSelectRun: (id: string) => void;
  onInspectEvent: (id: number) => void;
};
type Inspect = { title: string; text: string; status?: string } | null;
const text = (locale: SchedulerLocale, zh: string, en: string) => (locale === "en" ? en : zh);

export function SchedulerStatus({
  task,
  locale,
}: {
  task: SchedulerTask;
  locale: SchedulerLocale;
}) {
  const tone = schedulerStatusTone(task.status);
  const Icon =
    tone === "success"
      ? CircleCheck
      : tone === "error" || tone === "warning"
        ? CircleAlert
        : Circle;
  return (
    <span className="scheduler-status" data-tone={tone}>
      <Icon size={12} aria-hidden="true" />
      {schedulerStatusLabel(task.status, locale)}
    </span>
  );
}

function Empty({ children }: { children: string }) {
  return <p className="scheduler-visual-empty">{children}</p>;
}

function RunNode({
  task,
  locale,
  onClick,
  active = false,
}: {
  task: SchedulerTask;
  locale: SchedulerLocale;
  onClick: () => void;
  active?: boolean;
}) {
  return (
    <button className="scheduler-run-node" type="button" aria-pressed={active} onClick={onClick}>
      <span className="scheduler-run-node__name">
        <Bot size={15} />
        {schedulerTaskName(task)}
      </span>
      <strong title={task.title}>{task.title}</strong>
      <span>
        <SchedulerStatus task={task} locale={locale} />
      </span>
    </button>
  );
}

function InspectPanel({ value }: { value: Inspect }) {
  return value ? (
    <aside
      className="scheduler-inspect"
      data-testid="scheduler-visual-inspector"
      aria-live="polite"
    >
      <strong>{value.title}</strong>
      {value.status ? <span>{value.status}</span> : null}
      <p>{value.text}</p>
    </aside>
  ) : null;
}

function Overview({ detail, locale, onInspectEvent }: Props) {
  const steps = detail.steps.slice(0, 6);
  const events = detail.events.slice(-6).reverse();
  return (
    <div className="scheduler-inbox-detail">
      {detail.task.terminalReason ? (
        <p className="scheduler-run-reason">{detail.task.terminalReason}</p>
      ) : null}
      <section>
        <h3>
          <ListTodo size={15} />
          {text(locale, "本轮计划", "Run plan")}
          <span>{detail.steps.length}</span>
        </h3>
        {steps.length ? (
          <ol className="scheduler-plan-list">
            {steps.map((step) => (
              <li key={step.id} data-step-status={step.status}>
                {step.status === "completed" ? <Check size={14} /> : <Circle size={12} />}
                <span>{step.content}</span>
                <small>
                  {text(
                    locale,
                    step.status === "completed"
                      ? "已完成"
                      : step.status === "in_progress"
                        ? "进行中"
                        : step.status === "cancelled"
                          ? "已取消"
                          : "待开始",
                    step.status.replaceAll("_", " "),
                  )}
                </small>
              </li>
            ))}
          </ol>
        ) : (
          <Empty>
            {text(
              locale,
              "此轮尚未记录计划步骤。",
              "No plan steps have been recorded for this run.",
            )}
          </Empty>
        )}
      </section>
      <section>
        <h3>
          <Clock3 size={15} />
          {text(locale, "最近活动", "Recent activity")}
        </h3>
        {events.length ? (
          <ol className="scheduler-recent-events">
            {events.map((event) => (
              <li key={event.id} data-tone={event.status}>
                <button type="button" onClick={() => onInspectEvent(event.id)}>
                  <span>{event.title}</span>
                  <ChevronRight size={14} />
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <Empty>
            {text(
              locale,
              "此轮没有保留的执行事件。",
              "No execution events are retained for this run.",
            )}
          </Empty>
        )}
      </section>
    </div>
  );
}

function Fleet({ tasks, detail, locale, onSelectRun }: Props) {
  const visible = tasks.slice(0, SCHEDULER_DIAGRAM_LIMIT);
  return (
    <div className="scheduler-fleet">
      <div className="scheduler-fleet__list">
        {visible.map((task) => (
          <RunNode
            key={task.runId}
            task={task}
            locale={locale}
            active={task.runId === detail.task.runId}
            onClick={() => onSelectRun(task.runId)}
          />
        ))}
      </div>
      <section
        className="scheduler-fleet__tree"
        aria-label={text(locale, "选中任务的执行分支", "Selected run branches")}
      >
        <RunNode
          task={detail.task}
          locale={locale}
          onClick={() => onSelectRun(detail.task.runId)}
          active
        />
        {detail.children.length ? (
          <ul>
            {detail.children.slice(0, 12).map((child) => (
              <li key={child.runId}>
                <RunNode task={child} locale={locale} onClick={() => onSelectRun(child.runId)} />
              </li>
            ))}
          </ul>
        ) : (
          <Empty>
            {text(
              locale,
              "此轮没有关联的子 Agent 运行。",
              "No child Agent runs are linked to this run.",
            )}
          </Empty>
        )}
      </section>
    </div>
  );
}

function Flowchart({ detail, locale }: Props) {
  const [picked, setPicked] = useState<Inspect>(null);
  const graph = useMemo(() => schedulerPlanGraph(detail.steps), [detail.steps]);
  if (!graph.nodes.length)
    return (
      <Empty>
        {text(
          locale,
          "此轮没有计划依赖图。Agent 记录计划后，步骤与真实依赖会显示在这里。",
          "No plan dependency graph is recorded. Steps and their actual dependencies appear when the Agent creates a plan.",
        )}
      </Empty>
    );
  const columns = Math.max(...graph.nodes.map((node) => node.column)) + 1;
  const rows = Math.max(...graph.nodes.map((node) => node.row)) + 1;
  const width = Math.max(560, columns * 248 + 40);
  const height = Math.max(240, rows * 126 + 40);
  const positions = new Map(
    graph.nodes.map((node) => [
      node.step.id,
      { x: 20 + node.column * 248, y: 20 + node.row * 126 },
    ]),
  );
  return (
    <>
      <section
        className="scheduler-diagram-scroll"
        aria-label={text(
          locale,
          "计划依赖图，可横向滚动",
          "Plan dependency graph, horizontally scrollable",
        )}
      >
        <div
          className="scheduler-flow"
          style={{ width, height }}
          data-reference="beautifului-flowchart"
        >
          <svg width={width} height={height} aria-hidden="true">
            {graph.edges.map((edge) => {
              const from = positions.get(edge.from);
              const to = positions.get(edge.to);
              if (!from || !to) return null;
              const x1 = from.x + 212;
              const y1 = from.y + 48;
              const x2 = to.x;
              const y2 = to.y + 48;
              // BeautifulUI Flowchart's bounded cubic connector, rotated for plan columns.
              const k = Math.min(Math.max(Math.abs(x2 - x1) * 0.55, 24), 84);
              return (
                <path
                  key={`${edge.from}:${edge.to}`}
                  d={`M ${x1} ${y1} C ${x1 + k} ${y1}, ${x2 - k} ${y2}, ${x2} ${y2}`}
                />
              );
            })}
          </svg>
          {graph.nodes.map(({ step }) => {
            const point = positions.get(step.id);
            return (
              <button
                key={step.id}
                type="button"
                className="scheduler-flow__node"
                style={{ left: point?.x, top: point?.y }}
                data-step-status={step.status}
                aria-pressed={picked?.title === step.content}
                onClick={() =>
                  setPicked({
                    title: step.content,
                    status: step.status,
                    text: `${text(locale, "优先级", "Priority")}: ${step.priority}. ${text(locale, "依赖", "Dependencies")}: ${(step.dependsOn ?? []).join(", ") || text(locale, "无", "None")}`,
                  })
                }
              >
                <span>
                  <GitBranch size={13} />
                  {step.dependsOn?.length
                    ? text(locale, "依赖步骤", "Dependent step")
                    : text(locale, "起始步骤", "Entry step")}
                </span>
                <strong>{step.content}</strong>
                <small>
                  {text(
                    locale,
                    step.status === "completed"
                      ? "已完成"
                      : step.status === "in_progress"
                        ? "进行中"
                        : step.status === "cancelled"
                          ? "已取消"
                          : "待开始",
                    step.status.replaceAll("_", " "),
                  )}
                </small>
              </button>
            );
          })}
        </div>
      </section>
      <InspectPanel value={picked} />
    </>
  );
}

function Branches({ detail, locale, onSelectRun }: Props) {
  const children = detail.children.slice(0, 12);
  const intervals = schedulerIntervals([detail.task, ...children]);
  return (
    <div className="scheduler-branches">
      <div className="scheduler-branches__lead">
        <Bot size={18} />
        <strong>{schedulerTaskName(detail.task)}</strong>
        <SchedulerStatus task={detail.task} locale={locale} />
      </div>
      {children.length ? (
        <div className="scheduler-branches__forks">
          {children.map((child) => {
            const interval = intervals.intervals.find((item) => item.id === child.runId);
            return (
              <div key={child.runId} className="scheduler-branches__fork">
                <span className="scheduler-branches__wire" aria-hidden="true" />
                <RunNode task={child} locale={locale} onClick={() => onSelectRun(child.runId)} />
                <div
                  className="scheduler-branches__range"
                  title={`${schedulerTime(child.startedAt, locale)} – ${schedulerTime(child.completedAt ?? child.updatedAt, locale)}`}
                >
                  {interval ? (
                    <i style={{ left: `${interval.left}%`, width: `${interval.width}%` }} />
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <Empty>
          {text(
            locale,
            "此轮尚未派生子 Agent；分支不会由演示数据补充。",
            "No child Agents were spawned in this run. Branches are shown only from recorded runs.",
          )}
        </Empty>
      )}
      <p className="scheduler-visual-note">
        {text(
          locale,
          "分支由父运行标识关联；时间条对应记录的开始与结束，未结束时以最近更新时间为止。",
          "Branches follow parent run IDs. Time bars use recorded start and end times, or the latest update for an unfinished run.",
        )}
      </p>
    </div>
  );
}

function Crew({ detail, locale, onSelectRun }: Props) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const team = detail.team;
  if (!team)
    return (
      <div className="scheduler-crew">
        <RunNode
          task={detail.task}
          locale={locale}
          onClick={() => onSelectRun(detail.task.runId)}
          active
        />
        {detail.children.length ? (
          <div className="scheduler-crew__members">
            {detail.children.slice(0, 12).map((child) => (
              <RunNode
                key={child.runId}
                task={child}
                locale={locale}
                onClick={() => onSelectRun(child.runId)}
              />
            ))}
          </div>
        ) : (
          <Empty>
            {text(
              locale,
              "此轮未启用智能体团队，也没有子 Agent。",
              "This run has no enabled Agent Team or child Agents.",
            )}
          </Empty>
        )}
      </div>
    );
  return (
    <div className="scheduler-crew">
      <header>
        <Bot size={20} />
        <strong>{team.snapshot.teamName}</strong>
        <span>
          {team.snapshot.members.length} {text(locale, "名成员", "members")}
        </span>
      </header>
      {team.snapshot.rules ? (
        <details className="scheduler-crew__rules">
          <summary>{text(locale, "团队协作规则", "Team rules")}</summary>
          <p>{team.snapshot.rules}</p>
        </details>
      ) : null}
      <div className="scheduler-crew__members">
        {team.snapshot.members.map((member) => {
          const runs = team.members.filter((run) => run.memberId === member.id);
          const latest = runs.at(-1);
          const child = latest?.childRunId
            ? detail.children.find((item) => item.runId === latest.childRunId)
            : undefined;
          const open = expanded === member.id;
          return (
            <article className="scheduler-crew__member" key={member.id}>
              <button
                type="button"
                aria-expanded={open}
                aria-controls={`scheduler-member-${member.id}`}
                onClick={() => setExpanded(open ? null : member.id)}
              >
                <span>
                  <Bot size={16} />
                  <strong>{member.profileName}</strong>
                  <ChevronRight size={14} />
                </span>
                <span>{member.role || member.profileRole}</span>
                <small>
                  {child
                    ? schedulerStatusLabel(child.status, locale)
                    : latest
                      ? text(
                          locale,
                          latest.status === "queued"
                            ? "待调度"
                            : latest.status === "running"
                              ? "执行中"
                              : latest.status === "completed"
                                ? "已完成"
                                : latest.status === "failed"
                                  ? "失败"
                                  : "已取消",
                          latest.status,
                        )
                      : text(locale, "未被分配任务", "No assigned task")}
                </small>
              </button>
              {open ? (
                <div
                  id={`scheduler-member-${member.id}`}
                  className="scheduler-crew__member-details"
                >
                  <p>
                    {member.rules || text(locale, "沿用团队协作规则。", "Uses the team rules.")}
                  </p>
                  <dl>
                    <div>
                      <dt>{text(locale, "模型", "Model")}</dt>
                      <dd>{member.modelId || text(locale, "沿用主模型", "Inherits lead model")}</dd>
                    </div>
                    <div>
                      <dt>{text(locale, "访问", "Access")}</dt>
                      <dd>
                        {member.readOnly
                          ? text(locale, "只读", "Read only")
                          : text(locale, "遵循会话权限", "Session permissions")}
                      </dd>
                    </div>
                  </dl>
                  {latest?.error ? <p className="scheduler-error-text">{latest.error}</p> : null}
                  {latest?.childRunId ? (
                    <button type="button" onClick={() => onSelectRun(latest.childRunId ?? "")}>
                      {text(locale, "查看成员运行", "Inspect member run")}
                      <ArrowRight size={14} />
                    </button>
                  ) : null}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    </div>
  );
}

function Flame({ detail, locale, onSelectRun, onInspectEvent }: Props) {
  const [zoom, setZoom] = useState<string | null>(null);
  const tasks = [detail.task, ...detail.children].slice(0, SCHEDULER_DIAGRAM_LIMIT);
  const root = tasks.find((task) => task.runId === zoom) ?? detail.task;
  const visible = zoom && zoom !== detail.task.runId ? [root] : tasks;
  const measured = detail.events
    .filter((event) => Number.isFinite(event.durationMs) && (event.durationMs ?? 0) >= 0)
    .slice(-16);
  const max = Math.max(
    1,
    root.durationMs,
    ...visible.map((task) => task.durationMs),
    ...measured.map((event) => event.durationMs ?? 0),
  );
  return (
    <div className="scheduler-flame">
      <nav aria-label={text(locale, "耗时图缩放", "Duration graph zoom")}>
        <button type="button" onClick={() => setZoom(null)} disabled={!zoom}>
          {text(locale, "整轮执行", "Whole run")}
        </button>
        {zoom ? (
          <>
            <ChevronRight size={14} />
            <span>{schedulerTaskName(root)}</span>
          </>
        ) : null}
      </nav>
      <div className="scheduler-flame__rows">
        {visible.map((task, index) => (
          <div
            key={task.runId}
            className="scheduler-flame__row"
            data-level={index === 0 ? "lead" : "child"}
          >
            <button
              type="button"
              className="scheduler-flame__block"
              data-tone={schedulerStatusTone(task.status)}
              style={{ width: `${Math.max(1, Math.min(100, (task.durationMs / max) * 100))}%` }}
              title={`${schedulerTaskName(task)} · ${schedulerDuration(task.durationMs, locale)}`}
              onClick={() => setZoom(task.runId)}
            >
              <span>{schedulerTaskName(task)}</span>
              <time>{schedulerDuration(task.durationMs, locale)}</time>
            </button>
            <button
              type="button"
              className="scheduler-icon-button"
              title={text(locale, "查看运行", "Inspect run")}
              aria-label={`${text(locale, "查看运行", "Inspect run")}: ${schedulerTaskName(task)}`}
              onClick={() => onSelectRun(task.runId)}
            >
              <ArrowRight size={14} />
            </button>
          </div>
        ))}
      </div>
      {measured.length ? (
        <section className="scheduler-flame__tools">
          <h3>{text(locale, "已记录耗时的调用", "Calls with reported durations")}</h3>
          {measured.map((event) => (
            <button
              key={event.id}
              type="button"
              className="scheduler-flame__call"
              data-tone={event.status}
              onClick={() => onInspectEvent(event.id)}
            >
              <span
                style={{
                  width: `${Math.max(1, Math.min(100, ((event.durationMs ?? 0) / max) * 100))}%`,
                }}
              />
              <strong>{event.toolName || event.title}</strong>
              <time>{schedulerDuration(event.durationMs, locale)}</time>
            </button>
          ))}
        </section>
      ) : (
        <Empty>
          {text(
            locale,
            "此轮事件没有报告单次调用耗时。运行总耗时仍按真实记录显示。",
            "No per-call durations were reported. Run durations remain based on actual records.",
          )}
        </Empty>
      )}
      <p className="scheduler-visual-note">
        {text(
          locale,
          "条宽只表示耗时；并行任务可能重叠，不相加为总耗时。",
          "Widths represent duration. Parallel tasks may overlap and are not added to the total.",
        )}
      </p>
    </div>
  );
}

function Graph({ detail, locale, onSelectRun, onInspectEvent }: Props) {
  const [filter, setFilter] = useState("");
  const tools = schedulerTools(detail.events)
    .filter((tool) => tool.name.toLowerCase().includes(filter.toLowerCase()))
    .slice(0, 12);
  const children = detail.children.slice(0, 6);
  const nodeCount = Math.max(1, tools.length + children.length);
  const nodes = [
    ...children.map((task) => ({
      id: task.runId,
      name: schedulerTaskName(task),
      kind: "agent",
      task,
      tool: null,
    })),
    ...tools.map((tool) => ({
      id: `tool:${tool.name}`,
      name: tool.name,
      kind: "tool",
      task: null,
      tool,
    })),
  ];
  return (
    <div className="scheduler-graph">
      <label className="scheduler-inline-search">
        {text(locale, "查找工具", "Find tool")}
        <input
          type="search"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder={text(locale, "工具名称", "Tool name")}
        />
      </label>
      <section
        className="scheduler-diagram-scroll"
        aria-label={text(locale, "Agent 与工具网络", "Agent and tool network")}
      >
        <div className="scheduler-graph__canvas">
          <svg viewBox="0 0 640 370" width={640} height={370} aria-hidden="true">
            {nodes.map((node, index) => {
              const angle = (2 * Math.PI * index) / nodeCount - Math.PI / 2;
              return (
                <path
                  key={node.id}
                  d={`M320 185 L${320 + Math.cos(angle) * 230} ${185 + Math.sin(angle) * 140}`}
                />
              );
            })}
          </svg>
          <button
            className="scheduler-graph__lead"
            type="button"
            onClick={() => onSelectRun(detail.task.runId)}
          >
            <Bot size={20} />
            <strong>{schedulerTaskName(detail.task)}</strong>
            <SchedulerStatus task={detail.task} locale={locale} />
          </button>
          {nodes.map((node, index) => {
            const angle = (2 * Math.PI * index) / nodeCount - Math.PI / 2;
            return (
              <button
                className="scheduler-graph__node"
                key={node.id}
                type="button"
                data-node-kind={node.kind}
                style={{ left: 320 + Math.cos(angle) * 230, top: 185 + Math.sin(angle) * 140 }}
                onClick={() =>
                  node.task
                    ? onSelectRun(node.task.runId)
                    : node.tool && onInspectEvent(node.tool.latest.id)
                }
                title={node.name}
              >
                {node.kind === "tool" ? <Wrench size={15} /> : <Bot size={15} />}
                <strong>{node.name}</strong>
                <small>
                  {node.task
                    ? schedulerStatusLabel(node.task.status, locale)
                    : `${node.tool?.count} ${text(locale, "条事件", "events")}`}
                </small>
              </button>
            );
          })}
        </div>
      </section>
      {!nodes.length ? (
        <Empty>
          {text(
            locale,
            "此轮尚未记录关联工具或子 Agent。",
            "No linked tools or child Agents are recorded for this run.",
          )}
        </Empty>
      ) : null}
      <p className="scheduler-visual-note">
        {text(
          locale,
          "工具数字为保留事件数，非去重调用次数；子 Agent 连线来自父运行关系。",
          "Tool counts are retained events, not deduplicated calls. Child Agent links come from parent run relationships.",
        )}
      </p>
    </div>
  );
}

function Handoff({ detail, locale, onInspectEvent, onSelectRun }: Props) {
  const events = detail.events.filter((event) => schedulerEventRoute(event) === "handoff");
  return (
    <div className="scheduler-handoff">
      <div className="scheduler-handoff__origin">
        <Bot size={17} />
        <strong>{schedulerTaskName(detail.task)}</strong>
        <span>{text(locale, "主运行", "Lead run")}</span>
      </div>
      {events.length ? (
        <ol>
          {events.slice(-SCHEDULER_DIAGRAM_LIMIT).map((event) => {
            const child = detail.children.find((item) => item.sessionId === event.childSessionId);
            return (
              <li key={event.id}>
                <ArrowDownRight size={18} aria-hidden="true" />
                <article data-tone={event.status}>
                  <button type="button" onClick={() => onInspectEvent(event.id)}>
                    <strong>{event.title}</strong>
                    <time>{schedulerTime(event.createdAt, locale)}</time>
                  </button>
                  <p>{event.summary || event.type}</p>
                  {child ? (
                    <button type="button" onClick={() => onSelectRun(child.runId)}>
                      {schedulerTaskName(child)}
                      <ArrowRight size={14} />
                    </button>
                  ) : null}
                </article>
              </li>
            );
          })}
        </ol>
      ) : (
        <Empty>
          {text(
            locale,
            "此轮没有保留的交接或委派事件。团队成员和子运行不会自动当作已发生的交接。",
            "No handoff or delegation events are retained. Team membership and child runs alone do not imply a handoff.",
          )}
        </Empty>
      )}
    </div>
  );
}

function Lanes({ detail, locale, onSelectRun }: Props) {
  const tasks = [detail.task, ...detail.children].slice(0, SCHEDULER_DIAGRAM_LIMIT);
  const range = schedulerIntervals(tasks);
  return (
    <div className="scheduler-lanes">
      <div className="scheduler-lanes__scale">
        <span>
          {range.intervals.length
            ? schedulerTime(new Date(range.start).toISOString(), locale)
            : "—"}
        </span>
        <span>
          {range.intervals.length ? schedulerTime(new Date(range.end).toISOString(), locale) : "—"}
        </span>
      </div>
      <ol>
        {tasks.map((task) => {
          const bar = range.intervals.find((item) => item.id === task.runId);
          return (
            <li key={task.runId}>
              <span className="scheduler-lanes__label" title={schedulerTaskName(task)}>
                <Bot size={14} />
                {schedulerTaskName(task)}
              </span>
              <div className="scheduler-lanes__track">
                {bar ? (
                  <button
                    type="button"
                    data-tone={schedulerStatusTone(task.status)}
                    style={{ left: `${bar.left}%`, width: `${bar.width}%` }}
                    onClick={() => onSelectRun(task.runId)}
                    title={`${task.title} · ${schedulerStatusLabel(task.status, locale)} · ${schedulerDuration(task.durationMs, locale)}`}
                  >
                    <span>{task.title}</span>
                  </button>
                ) : null}
              </div>
              <span className="scheduler-lanes__time">
                {schedulerDuration(task.durationMs, locale)}
              </span>
            </li>
          );
        })}
      </ol>
      {detail.claims.length ? (
        <section>
          <h3>{text(locale, "步骤归属", "Step ownership")}</h3>
          <ul className="scheduler-claims">
            {detail.claims.slice(0, 12).map((claim) => (
              <li key={claim.id}>
                <span>
                  {detail.steps.find((step) => step.id === claim.stepId)?.content || claim.stepId}
                </span>
                <code>{claim.agentProfileId || claim.ownerSessionId}</code>
                <small>{claim.status}</small>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <p className="scheduler-visual-note">
        {text(
          locale,
          "右端停在最近的持久化时间；没有为历史任务生成实时播放进度。",
          "The right edge ends at the latest persisted timestamp; historical tasks are not replayed as live progress.",
        )}
      </p>
    </div>
  );
}

function Metro({ detail, locale, onInspectEvent }: Props) {
  const [route, setRoute] = useState("all");
  const labels = {
    agent: text(locale, "Agent", "Agent"),
    tool: text(locale, "工具", "Tools"),
    handoff: text(locale, "交接", "Handoffs"),
    attention: text(locale, "需关注", "Attention"),
  };
  const events = detail.events.slice(-SCHEDULER_DIAGRAM_LIMIT);
  const routes = Object.entries(labels).filter(([key]) =>
    events.some((event) => schedulerEventRoute(event) === key),
  );
  return (
    <div className="scheduler-metro">
      <fieldset
        className="scheduler-metro__legend"
        aria-label={text(locale, "事件线路", "Event routes")}
      >
        <button type="button" aria-pressed={route === "all"} onClick={() => setRoute("all")}>
          {text(locale, "全部线路", "All routes")}
        </button>
        {routes.map(([key, label]) => (
          <button
            type="button"
            key={key}
            data-route={key}
            aria-pressed={route === key}
            onClick={() => setRoute(key)}
          >
            <i />
            {label}
          </button>
        ))}
      </fieldset>
      {events.length ? (
        <section
          className="scheduler-diagram-scroll"
          aria-label={text(locale, "事件线路图", "Event route map")}
        >
          <div
            className="scheduler-metro__map"
            style={{ width: Math.max(560, events.length * 136 + 60) }}
          >
            {routes
              .filter(([key]) => route === "all" || key === route)
              .map(([key, label]) => (
                <div className="scheduler-metro__line" data-route={key} key={key}>
                  <strong>{label}</strong>
                  <div>
                    {events.map((event) => (
                      <span className="scheduler-metro__slot" key={event.id}>
                        {schedulerEventRoute(event) === key ? (
                          <button
                            type="button"
                            data-tone={event.status}
                            title={`${event.title} · ${schedulerTime(event.createdAt, locale)}`}
                            onClick={() => onInspectEvent(event.id)}
                          >
                            <i />
                            <span>{event.title}</span>
                            <small>{schedulerTime(event.createdAt, locale)}</small>
                          </button>
                        ) : null}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
          </div>
        </section>
      ) : (
        <Empty>
          {text(locale, "暂无事件可绘制线路。", "No events are available for the route map.")}
        </Empty>
      )}
      <p className="scheduler-visual-note">
        {text(
          locale,
          "站点按真实事件顺序排列；横向间距表示顺序，不代表耗时。",
          "Stations follow actual event order. Horizontal spacing represents sequence, not duration.",
        )}
      </p>
    </div>
  );
}

function Workloads({ detail, locale, onInspectEvent }: Props) {
  const [category, setCategory] = useState<ReturnType<typeof schedulerEventRoute> | null>(null);
  const routes = ["agent", "tool", "handoff", "attention"] as const;
  const labels = {
    agent: text(locale, "Agent 活动", "Agent activity"),
    tool: text(locale, "工具执行", "Tool execution"),
    handoff: text(locale, "委派与交接", "Delegation and handoffs"),
    attention: text(locale, "待处理 / 异常", "Attention / errors"),
  };
  const groups = routes.map((route) => ({
    route,
    events: detail.events.filter((event) => schedulerEventRoute(event) === route),
  }));
  return (
    <div className="scheduler-workloads">
      <div className="scheduler-workloads__diagram" data-reference="cult-fluid-ai-workloads">
        <div className="scheduler-workloads__source">
          <ListTodo size={20} />
          <strong>{detail.task.title}</strong>
          <span>
            {detail.steps.filter((step) => step.status === "completed").length} /{" "}
            {detail.steps.length} {text(locale, "计划完成", "steps complete")}
          </span>
        </div>
        <div className="scheduler-workloads__hub">
          <Network size={24} />
          <strong>Mingshen</strong>
          <SchedulerStatus task={detail.task} locale={locale} />
        </div>
        <div className="scheduler-workloads__routes">
          {groups.map(({ route, events }) => (
            <button
              type="button"
              key={route}
              data-route={route}
              aria-pressed={category === route}
              onClick={() => setCategory(category === route ? null : route)}
            >
              <span>{labels[route]}</span>
              <strong>{events.length}</strong>
              <ArrowRight size={14} />
            </button>
          ))}
        </div>
      </div>
      <section className="scheduler-workloads__selection">
        <h3>{category ? labels[category] : text(locale, "工作负载记录", "Workload records")}</h3>
        {(category
          ? detail.events.filter((event) => schedulerEventRoute(event) === category)
          : detail.events
        )
          .slice(-8)
          .reverse()
          .map((event) => (
            <button type="button" key={event.id} onClick={() => onInspectEvent(event.id)}>
              <span>{event.title}</span>
              <time>{schedulerTime(event.createdAt, locale)}</time>
              <ChevronRight size={14} />
            </button>
          ))}
        {category && !groups.find((group) => group.route === category)?.events.length ? (
          <Empty>
            {text(locale, "这个类别没有保留事件。", "No retained events in this category.")}
          </Empty>
        ) : null}
      </section>
      <p className="scheduler-visual-note">
        {text(
          locale,
          "数字统计当前保留的事件片段；不同类型不会补算为 Token 或模型请求数。",
          "Counts reflect retained event fragments. They are not estimated as tokens or model requests.",
        )}
      </p>
    </div>
  );
}

export function SchedulerVisuals(props: Props) {
  const views: Record<SchedulerView, (props: Props) => ReactNode> = {
    inbox: Overview,
    fleet: Fleet,
    flowchart: Flowchart,
    branches: Branches,
    crew: Crew,
    flame: Flame,
    graph: Graph,
    handoff: Handoff,
    lanes: Lanes,
    metro: Metro,
    workloads: Workloads,
  };
  const Component = views[props.view];
  return (
    <div className="scheduler-visual" data-scheduler-visual={props.view}>
      <Component {...props} />
    </div>
  );
}
