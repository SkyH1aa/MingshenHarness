import { Check, Circle, CirclePause, Layers, ListOrdered } from "lucide-react";
import { memo, useEffect, useState } from "react";
import type { ContextUsageView, SessionRunState } from "../../../shared/domain";
import type { QueuedPromptView } from "../../../shared/queued-prompt";
import type { SessionPlan, WorkbenchState } from "../../../shared/workbench";
import { useLocale } from "../i18n";
import {
  type MilestoneLocale,
  milestonePlanStepLabel,
  milestoneQueueLabel,
  milestoneRunLabel,
  milestoneRunTone,
  observeSessionWorkbench,
  sessionMilestoneSources,
  type WorkbenchObservation,
} from "../lib/workflow-run-milestones";
import {
  Checkpoint,
  CheckpointContent,
  CheckpointIcon,
  Plan,
  PlanContent,
  PlanHeader,
  Queue,
  QueueItem,
  QueueSection,
  QueueSectionContent,
  QueueSectionHeader,
  Task,
  TaskContent,
  TaskHeader,
} from "./ai-elements";
import "./WorkflowRunMilestones.css";

export interface WorkflowRunMilestonesProps {
  sessionId: string;
  runState: SessionRunState | null;
  context: ContextUsageView | null;
  queuedPrompts: readonly QueuedPromptView[];
  onOpenWorkbench?: () => void;
}

function MilestonePlan({
  plan,
  run,
  locale,
  onOpenWorkbench,
}: {
  plan: SessionPlan;
  run: SessionRunState | null;
  locale: MilestoneLocale;
  onOpenWorkbench?: (() => void) | undefined;
}) {
  const [page, setPage] = useState(0);
  const pageSize = 8;
  const pages = Math.max(1, Math.ceil(plan.steps.length / pageSize));
  const currentPage = Math.min(page, pages - 1);
  const completed = plan.steps.filter((step) => step.status === "completed").length;
  const text = (zh: string, en: string) => (locale === "en" ? en : zh);
  return (
    <Plan
      defaultOpen
      data-plan-revision={plan.revision}
      data-plan-paused={plan.paused || undefined}
      data-plan-review-required={plan.reviewRequired || undefined}
    >
      <PlanHeader status={plan.paused || plan.reviewRequired ? "pending" : undefined}>
        {text("会话计划", "Session plan")} {completed}/{plan.steps.length}
        {plan.reviewRequired
          ? text(" · 待确认沿用", " · Reuse needs confirmation")
          : plan.paused
            ? text(" · 已暂停", " · Paused")
            : null}
      </PlanHeader>
      <PlanContent>
        <ol className="workflow-milestones__steps" start={currentPage * pageSize + 1}>
          {plan.steps.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map((step) => (
            <li key={step.id} data-plan-step-id={step.id} data-step-state={step.status}>
              <span className="workflow-milestones__step-icon" aria-hidden="true">
                {step.status === "completed" ? (
                  <Check size={13} />
                ) : step.status === "cancelled" ? (
                  <CirclePause size={13} />
                ) : (
                  <Circle size={13} />
                )}
              </span>
              <span className="workflow-milestones__step-copy">{step.content}</span>
              <span className="workflow-milestones__state">
                {milestonePlanStepLabel(step, plan, run, locale)}
              </span>
            </li>
          ))}
        </ol>
        <div className="workflow-milestones__plan-footer">
          <span>
            {text("修订", "Revision")} {plan.revision}
          </span>
          {pages > 1 ? (
            <nav aria-label={text("计划步骤分页", "Plan step pages")}>
              <button
                type="button"
                disabled={currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                {text("上一页", "Previous")}
              </button>
              <span aria-live="polite">
                {currentPage + 1} / {pages}
              </span>
              <button
                type="button"
                disabled={currentPage + 1 >= pages}
                onClick={() => setPage(currentPage + 1)}
              >
                {text("下一页", "Next")}
              </button>
            </nav>
          ) : null}
          {onOpenWorkbench ? (
            <button type="button" onClick={onOpenWorkbench}>
              {text("管理计划", "Manage plan")}
            </button>
          ) : null}
        </div>
      </PlanContent>
    </Plan>
  );
}

export function WorkflowRunMilestoneData({
  sessionId,
  runState,
  context,
  queuedPrompts,
  onOpenWorkbench,
  locale,
  workbench,
}: WorkflowRunMilestonesProps & { locale: MilestoneLocale; workbench: WorkbenchState | null }) {
  const { run, queue, compactedAt } = sessionMilestoneSources({
    sessionId,
    runState,
    context,
    queuedPrompts,
  });
  const plan = workbench?.plan;
  const hasPlan = plan && (plan.steps.length > 0 || plan.paused || plan.reviewRequired);
  const text = (zh: string, en: string) => (locale === "en" ? en : zh);
  if (!run && !hasPlan && !queue.length && !compactedAt) return null;
  return (
    <section
      className="workflow-milestones"
      data-testid="workflow-run-milestones"
      data-session-id={sessionId}
      aria-label={text("任务与计划记录", "Task and plan records")}
    >
      {run ? (
        <Task data-run-id={run.runId} data-run-state={run.status}>
          <TaskHeader status={milestoneRunTone(run.status)}>
            {text("本轮任务", "Current task")} · {milestoneRunLabel(run.status, locale)}
          </TaskHeader>
          <TaskContent>
            <dl className="workflow-milestones__receipt">
              <div>
                <dt>{text("运行标识", "Run ID")}</dt>
                <dd>{run.runId}</dd>
              </div>
              <div>
                <dt>{text("开始", "Started")}</dt>
                <dd>
                  <time dateTime={run.startedAt}>{run.startedAt}</time>
                </dd>
              </div>
              {run.completedAt ? (
                <div>
                  <dt>{text("结算", "Settled")}</dt>
                  <dd>
                    <time dateTime={run.completedAt}>{run.completedAt}</time>
                  </dd>
                </div>
              ) : null}
            </dl>
          </TaskContent>
        </Task>
      ) : null}
      {hasPlan ? (
        <MilestonePlan
          key={sessionId}
          plan={plan}
          run={run}
          locale={locale}
          onOpenWorkbench={onOpenWorkbench}
        />
      ) : null}
      {queue.length ? (
        <Queue>
          <QueueSection>
            <QueueSectionHeader icon={<ListOrdered size={14} />}>
              {text("下一轮队列", "Next-turn queue")} · {queue.length}
            </QueueSectionHeader>
            <QueueSectionContent>
              <p className="workflow-milestones__queue-note">
                {text(
                  "此处为队列摘要；编辑、移除和继续发送请使用输入栏的队列。",
                  "Queue summary. Use the composer queue to edit, remove, or continue sending.",
                )}
              </p>
              {queue.map((item, index) => (
                <QueueItem
                  key={item.id}
                  className="workflow-milestones__queue-item"
                  data-queued-prompt-id={item.id}
                  status={item.automaticError ? "error" : "pending"}
                >
                  <span>
                    {index + 1}. {item.text.slice(0, 200)}
                    {item.text.length > 200 ? "…" : ""}
                  </span>
                  <span className="workflow-milestones__state">
                    {milestoneQueueLabel(item, locale)}
                    {item.attachments.length
                      ? ` · ${item.attachments.length} ${text("个附件", "attachments")}`
                      : ""}
                  </span>
                </QueueItem>
              ))}
            </QueueSectionContent>
          </QueueSection>
        </Queue>
      ) : null}
      {compactedAt ? (
        <Checkpoint data-checkpoint-scope="context-compaction">
          <CheckpointIcon>
            <Layers size={13} />
          </CheckpointIcon>
          <CheckpointContent>
            {text("上下文已压缩", "Context compacted")} ·{" "}
            <time dateTime={compactedAt}>{compactedAt}</time>
            <span className="workflow-milestones__checkpoint-scope">
              {text(
                "会话上下文记录，不是文件检查点恢复",
                "Conversation context record, not a file checkpoint restore",
              )}
            </span>
          </CheckpointContent>
        </Checkpoint>
      ) : null}
    </section>
  );
}

function WorkflowRunMilestonesView(props: WorkflowRunMilestonesProps) {
  const locale = useLocale();
  const [retry, setRetry] = useState(0);
  const [observation, setObservation] = useState<WorkbenchObservation>({
    state: "loading",
    sessionId: props.sessionId,
  });
  useEffect(() => {
    void retry;
    return observeSessionWorkbench(window.mingshen, props.sessionId, setObservation);
  }, [props.sessionId, retry]);
  const current = observation.sessionId === props.sessionId ? observation : null;
  return (
    <>
      <WorkflowRunMilestoneData
        {...props}
        locale={locale}
        workbench={current?.state === "ready" ? current.workbench : null}
      />
      {current?.state === "failed" ? (
        <div
          className="workflow-milestones__load-error"
          data-testid="workflow-plan-load-error"
          role="status"
        >
          <span>{locale === "en" ? "Could not load the session plan." : "会话计划读取失败。"}</span>
          <span>{current.error}</span>
          <button type="button" onClick={() => setRetry((value) => value + 1)}>
            {locale === "en" ? "Retry" : "重试"}
          </button>
        </div>
      ) : null}
    </>
  );
}

export function sameMilestoneProps(
  previous: WorkflowRunMilestonesProps,
  next: WorkflowRunMilestonesProps,
) {
  return (
    previous.sessionId === next.sessionId &&
    previous.runState === next.runState &&
    previous.queuedPrompts === next.queuedPrompts &&
    previous.onOpenWorkbench === next.onOpenWorkbench &&
    previous.context?.sessionId === next.context?.sessionId &&
    previous.context?.lastCompactedAt === next.context?.lastCompactedAt
  );
}

export const WorkflowRunMilestones = memo(WorkflowRunMilestonesView, sameMilestoneProps);

export default WorkflowRunMilestones;
