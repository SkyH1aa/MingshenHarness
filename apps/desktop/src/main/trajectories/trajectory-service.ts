import type {
  ApprovalRequest,
  ChatStreamEvent,
  TrajectoryEvent,
  TrajectoryHeaderCursor,
  TrajectoryHeaderPage,
  TrajectoryPayloadPage,
  TrajectoryView,
} from "../../shared/domain";
import { buildTrajectoryViews } from "../../shared/trajectory-views";
import type { Repository } from "../storage/repository";

const TRAJECTORY_HEADER_PAGE_SIZE = 512;

function withoutReviewInput(request: ApprovalRequest): ApprovalRequest {
  if (request.reviewInput === undefined) return request;
  const { reviewInput: _reviewInput, ...approval } = request;
  return approval;
}

function sanitizeTrajectoryEvent(event: TrajectoryEvent): TrajectoryEvent {
  if (event.type !== "approval_required" || !event.payload || typeof event.payload !== "object")
    return event;
  const payload = event.payload as {
    type?: string;
    approval?: ApprovalRequest;
  };
  if (payload.type !== "approval_required" || !payload.approval) return event;
  const approval = withoutReviewInput(payload.approval);
  return approval === payload.approval ? event : { ...event, payload: { ...payload, approval } };
}

function assertNever(value: never): never {
  const type = (value as ChatStreamEvent).type;
  throw new Error(`Unhandled chat stream event type: ${type}`);
}

function summarize(event: ChatStreamEvent): string {
  switch (event.type) {
    case "model_attempt_reset":
      return "网络请求重试，清理未完成的模型输出";
    case "workbench_updated":
      return "更新任务计划与恢复点";
    case "approval_state":
      return "同步待审批操作";
    case "question_resolved":
      return "用户问题已处理";
    case "question_state":
      return "同步待回答问题";
    case "context_updated":
      return "更新上下文状态";
    case "composer_draft_consumed":
      return "已发送草稿";
    case "queued_prompts_updated":
      return "更新下一轮队列";
    case "run_steering_updated":
      return "更新运行中引导";
    case "runtime_run_updated":
      return `运行状态：${event.run.status}`;
    case "office_delivery_updated":
      return `办公交付检查：${event.receipt.fileName} · ${event.receipt.status}`;
    case "verification_updated":
      return `验收命令：${event.verification.label} · ${event.verification.status}`;
    case "goal_updated":
      return `更新目标合同：${event.goalId} · ${event.reason}`;
    case "run_started":
      return event.kind === "compaction" ? "开始手动压缩上下文" : "Agent 开始执行";
    case "user_message":
      return "收到用户消息";
    case "assistant_delta":
      return "模型输出文本";
    case "reasoning_delta":
      return "模型思考";
    case "assistant_message":
      return "写入助手回复";
    case "usage":
      return "更新 token 用量";
    case "activity":
      return `${event.activity.title} · ${event.activity.status}`;
    case "approval_required":
      return `等待批准：${event.approval.summary}`;
    case "approval_decided":
      return `审批决定：${event.record.decision} · ${event.record.toolName}`;
    case "question_required":
      return `询问用户：${event.question.question}`;
    case "browser_open_requested":
      return `打开内置浏览器：${event.url}`;
    case "conversation_rewound":
      return "回退会话";
    case "session_todos_updated":
      return `更新待办：${event.todos.length} 项`;
    case "run_completed":
      return event.kind === "compaction" ? "上下文压缩完成" : "Agent 执行完成";
    case "run_interrupted":
      return "Agent 执行已中断";
    case "run_failed":
      return `Agent 执行失败：${event.error}`;
    case "session_updated":
      return `会话状态：${event.session.status}`;
    case "session_removed":
      return "删除会话";
    default:
      return assertNever(event);
  }
}

export class TrajectoryService {
  constructor(private readonly repository: Repository) {}

  record(event: ChatStreamEvent): void {
    if (
      event.type === "assistant_delta" ||
      event.type === "reasoning_delta" ||
      event.type === "session_updated" ||
      event.type === "workbench_updated" ||
      event.type === "browser_open_requested" ||
      event.type === "conversation_rewound" ||
      event.type === "session_todos_updated" ||
      event.type === "session_removed" ||
      event.type === "approval_state" ||
      event.type === "question_resolved" ||
      event.type === "question_state" ||
      event.type === "context_updated" ||
      event.type === "composer_draft_consumed" ||
      event.type === "queued_prompts_updated" ||
      event.type === "run_steering_updated" ||
      event.type === "goal_updated"
    ) {
      return;
    }
    const sessionId = event.type === "activity" ? event.activity.sessionId : event.sessionId;
    const runId = event.type === "activity" ? event.activity.runId : event.runId;
    this.repository.appendTrajectoryEvent({
      sessionId,
      runId,
      type: event.type,
      summary: summarize(event),
      payload:
        event.type === "approval_required"
          ? { ...event, approval: withoutReviewInput(event.approval) }
          : event,
    });
  }

  list(sessionId: string, runId?: string): TrajectoryView[] {
    return buildTrajectoryViews(
      this.repository.listTrajectory(sessionId, runId).map(sanitizeTrajectoryEvent),
    );
  }

  listHeaders(sessionId: string, cursor: TrajectoryHeaderCursor | null): TrajectoryHeaderPage {
    return this.repository.listTrajectoryHeaderPage(sessionId, cursor, TRAJECTORY_HEADER_PAGE_SIZE);
  }

  getPayload(
    sessionId: string,
    runId: string,
    eventId: string,
    page: number,
  ): TrajectoryPayloadPage {
    return this.repository.getTrajectoryPayload(sessionId, runId, eventId, page);
  }

  getRun(sessionId: string, runId: string): TrajectoryView | null {
    return this.list(sessionId, runId)[0] ?? null;
  }
}
