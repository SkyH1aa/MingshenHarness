import type { QuestionAnswer, QuestionRequest, QuestionState } from "../../shared/domain";
import { normalizeQuestionAnswer } from "../../shared/questions";

export type QuestionAnswerSource = "desktop" | "api" | "unattributed";
export type ResolvedQuestionAnswer = QuestionAnswer & {
  source: QuestionAnswerSource;
  answeredAt: string;
};

interface PendingQuestion {
  request: QuestionRequest;
  resolve: (answer: ResolvedQuestionAnswer) => void;
  reject: (error: Error) => void;
  signal: AbortSignal;
  abortHandler: () => void;
  settling: boolean;
  settled: boolean;
}

export class QuestionBroker {
  private readonly pending = new Map<string, PendingQuestion>();
  private readonly answered = new Map<string, number>();
  private revision = 0;

  constructor(
    private readonly onResolved?: (request: QuestionRequest) => void,
    private readonly onChange?: (state: QuestionState) => void,
  ) {}

  state(): QuestionState {
    return { revision: this.revision, requests: this.list() };
  }

  private changed(): void {
    this.revision++;
    this.onChange?.(this.state());
  }

  private detach(id: string, pending: PendingQuestion): void {
    if (this.pending.get(id) === pending) this.pending.delete(id);
    pending.signal.removeEventListener("abort", pending.abortHandler);
  }

  private callbackFailure(cause: unknown, fallback: string): Error {
    return cause instanceof Error ? cause : new Error(fallback, { cause });
  }

  private settlementCallbackFailure(request: QuestionRequest): Error | null {
    let failure: unknown;
    let failed = false;
    try {
      this.changed();
    } catch (cause) {
      failure = cause;
      failed = true;
    }
    try {
      this.onResolved?.(request);
    } catch (cause) {
      if (!failed) failure = cause;
      failed = true;
    }
    return failed ? this.callbackFailure(failure, "问题结算通知失败。") : null;
  }

  list(): QuestionRequest[] {
    return [...this.pending.values()].map(({ request }) => request);
  }

  get(id: string): QuestionRequest | null {
    return this.pending.get(id)?.request ?? null;
  }

  ask(request: QuestionRequest, signal: AbortSignal): Promise<ResolvedQuestionAnswer> {
    if (signal.aborted) {
      return Promise.reject(new Error("问题已取消。"));
    }
    if (this.pending.has(request.id)) {
      return Promise.reject(new Error("问题请求已存在。"));
    }
    return new Promise((resolve, reject) => {
      let pending: PendingQuestion;
      const abortHandler = () => {
        if (pending.settled) return;
        pending.settled = true;
        this.detach(request.id, pending);
        const callbackError = this.settlementCallbackFailure(request);
        reject(callbackError ?? new Error("问题已取消。"));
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
        if (pending.settled) return;
        pending.settled = true;
        this.detach(request.id, pending);
        reject(this.callbackFailure(cause, "问题请求状态通知失败。"));
      }
    });
  }

  answer(answer: QuestionAnswer, source: QuestionAnswerSource = "unattributed"): void {
    if (!answer || typeof answer.questionId !== "string") throw new Error("Invalid question id.");
    const pending = this.pending.get(answer.questionId);
    if (!pending) {
      if ((this.answered.get(answer.questionId) ?? 0) > Date.now()) return;
      throw new Error("问题不存在或已经回答。");
    }
    if (pending.settling) throw new Error("问题正在处理。");
    const normalized = normalizeQuestionAnswer(pending.request, answer);
    pending.settling = true;
    pending.settled = true;
    this.detach(answer.questionId, pending);
    for (const [id, expiresAt] of this.answered)
      if (expiresAt <= Date.now()) this.answered.delete(id);
    this.answered.set(answer.questionId, Date.now() + 60_000);
    const callbackError = this.settlementCallbackFailure(pending.request);
    if (!callbackError) {
      pending.resolve({ ...normalized, source, answeredAt: new Date().toISOString() });
    } else {
      pending.reject(callbackError);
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
      const callbackError = this.settlementCallbackFailure(pending.request);
      pending.reject(callbackError ?? new Error("问题已取消。"));
    }
  }
}
