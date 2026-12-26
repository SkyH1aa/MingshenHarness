import type {
  ApprovalDecision,
  ApprovalDecisionRecord,
  ApprovalRequest,
  ApprovalState,
} from "../../shared/domain";

export interface ApprovalDecisionContext {
  source: ApprovalDecisionRecord["source"];
  requestedDecision?: ApprovalDecision["decision"];
}

export type ResolvedApproval = ApprovalDecision & { viaFullAccess?: true };

interface PendingApproval {
  request: ApprovalRequest;
  resolve: (decision: ResolvedApproval) => void;
  reject: (error: Error) => void;
  signal: AbortSignal;
  abortHandler: () => void;
  settling: boolean;
  settled: boolean;
}

export class ApprovalBroker {
  private readonly pending = new Map<string, PendingApproval>();
  private readonly handled = new Map<string, { decision: ApprovalDecision; expiresAt: number }>();
  private revision = 0;

  constructor(
    private readonly onChange?: (state: ApprovalState) => void,
    private readonly recordDecision?: (
      request: ApprovalRequest,
      record: ApprovalDecisionRecord,
    ) => void,
  ) {}

  state(): ApprovalState {
    return {
      revision: this.revision,
      requests: [...this.pending.values()].map(({ request }) => request),
    };
  }

  get(id: string): ApprovalRequest | null {
    return this.pending.get(id)?.request ?? null;
  }

  update(id: string, review: NonNullable<ApprovalRequest["review"]>): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    pending.request = { ...pending.request, review };
    this.changed();
  }

  private changed(): void {
    this.revision++;
    this.onChange?.(this.state());
  }

  private detach(id: string, pending: PendingApproval): void {
    if (this.pending.get(id) === pending) this.pending.delete(id);
    pending.signal.removeEventListener("abort", pending.abortHandler);
  }

  private rejectAndDetach(id: string, pending: PendingApproval, error: Error): void {
    if (pending.settled) return;
    pending.settled = true;
    this.detach(id, pending);
    pending.reject(error);
  }

  private callbackFailure(cause: unknown, fallback: string): Error {
    return cause instanceof Error ? cause : new Error(fallback, { cause });
  }

  request(request: ApprovalRequest, signal: AbortSignal): Promise<ResolvedApproval> {
    if (signal.aborted) {
      return Promise.reject(new Error("操作已取消。"));
    }
    if (this.pending.has(request.id)) {
      return Promise.reject(new Error("审批请求已存在。"));
    }

    return new Promise((resolve, reject) => {
      let pending: PendingApproval;
      const abortHandler = () => {
        if (pending.settled) return;
        pending.settled = true;
        this.detach(request.id, pending);
        try {
          this.changed();
          reject(new Error("操作已取消。"));
        } catch (cause) {
          reject(this.callbackFailure(cause, "审批取消状态通知失败。"));
        }
      };

      pending = {
        request,
        resolve,
        reject,
        signal,
        abortHandler,
        settling: false,
        settled: false,
      };
      try {
        this.pending.set(request.id, pending);
        signal.addEventListener("abort", abortHandler, { once: true });
        this.changed();
      } catch (cause) {
        this.rejectAndDetach(
          request.id,
          pending,
          this.callbackFailure(cause, "审批请求状态通知失败。"),
        );
      }
    });
  }

  decide(
    input: ApprovalDecision,
    context: ApprovalDecisionContext = { source: "unspecified" },
  ): void {
    if (!["allow_once", "allow_session", "deny"].includes(input.decision))
      throw new Error("Invalid approval decision.");
    const pending = this.pending.get(input.approvalId);
    if (!pending) {
      const handled = this.handled.get(input.approvalId);
      if (handled && handled.expiresAt > Date.now()) {
        return;
      }
      throw new Error("审批请求不存在或已经处理。");
    }
    if (pending.settling) throw new Error("审批请求正在处理。");

    // A failed durable write must not release the operation awaiting approval.
    pending.settling = true;
    try {
      this.recordDecision?.(pending.request, {
        approvalId: input.approvalId,
        toolCallId: pending.request.toolCallId,
        toolName: pending.request.toolName,
        decision: input.decision,
        requestedDecision: context.requestedDecision ?? input.decision,
        source: context.source,
        recordedAt: new Date().toISOString(),
        stage: "decision_recorded",
      });
    } catch (error) {
      pending.settling = false;
      throw error;
    }
    if (pending.settled || this.pending.get(input.approvalId) !== pending)
      throw new Error("审批请求在持久化期间已取消。");

    pending.settling = false;
    pending.settled = true;
    this.detach(input.approvalId, pending);
    for (const [id, handled] of this.handled) {
      if (handled.expiresAt <= Date.now()) {
        this.handled.delete(id);
      }
    }
    this.handled.set(input.approvalId, {
      decision: input,
      expiresAt: Date.now() + 60_000,
    });
    try {
      this.changed();
      pending.resolve(
        context.source === "permission_change" ? { ...input, viaFullAccess: true } : input,
      );
    } catch (cause) {
      pending.reject(this.callbackFailure(cause, "审批决定状态通知失败。"));
    }
  }

  cancelSession(sessionId: string): void {
    for (const [id, pending] of this.pending) {
      if (pending.request.sessionId !== sessionId) {
        continue;
      }
      if (pending.settled) continue;
      pending.settled = true;
      this.detach(id, pending);
      const cancellation = new Error("审批已取消。");
      try {
        this.changed();
        pending.reject(cancellation);
      } catch (cause) {
        const error = this.callbackFailure(cause, "批量取消审批状态通知失败。");
        pending.reject(error);
      }
    }
  }
}
