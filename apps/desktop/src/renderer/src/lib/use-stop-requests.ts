import { useEffect, useState } from "react";

const preparations = new Map<string, { cancelled: boolean }>();
const preparationListeners = new Set<() => void>();

function notifyPreparations(): void {
  for (const listener of preparationListeners) listener();
}

export function useLocalSendPreparation(sessionId: string | null) {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const update = () => setVersion((version) => version + 1);
    preparationListeners.add(update);
    return () => {
      preparationListeners.delete(update);
    };
  }, []);
  return {
    current: sessionId ? preparations.get(sessionId) : undefined,
    begin(id: string) {
      if (preparations.has(id)) return null;
      const token = { cancelled: false };
      preparations.set(id, token);
      notifyPreparations();
      return token;
    },
    finish(id: string, token: { cancelled: boolean }) {
      if (preparations.get(id) === token) {
        preparations.delete(id);
        notifyPreparations();
      }
    },
    cancel(id: string) {
      const token = preparations.get(id);
      if (token) {
        token.cancelled = true;
        notifyPreparations();
        return true;
      }
      return false;
    },
  };
}

export class StopRequestTracker {
  private readonly requests = new Map<string, Set<string>>();

  has(sessionId: string, runId: string): boolean {
    return this.requests.get(sessionId)?.has(runId) ?? false;
  }

  begin(sessionId: string, runId: string): boolean {
    if (this.has(sessionId, runId)) return false;
    const runs = this.requests.get(sessionId) ?? new Set<string>();
    runs.add(runId);
    this.requests.set(sessionId, runs);
    return true;
  }

  finish(sessionId: string, runId: string): boolean {
    const runs = this.requests.get(sessionId);
    if (!runs?.delete(runId)) return false;
    if (runs.size === 0) this.requests.delete(sessionId);
    return true;
  }
}

interface StopTransport {
  stopChatRequest(sessionId: string, key: string): Promise<boolean>;
  stopChat(sessionId: string, runId: string): Promise<boolean>;
}

export class StopRequestsController {
  private readonly tracker = new StopRequestTracker();
  private readonly transferredRuns = new Map<string, string>();
  private readonly terminalRuns = new Map<string, Set<string>>();
  private readonly submissions = new Map<
    string,
    { key: string; runId: string | null; terminal: boolean; terminalRunIds: Set<string> }
  >();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly transport: StopTransport) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private update() {
    for (const listener of this.listeners) listener();
  }

  beginSubmission = (sessionId: string, key: string) => {
    this.submissions.set(sessionId, {
      key,
      runId: null,
      terminal: false,
      terminalRunIds: new Set(),
    });
    this.update();
  };

  endSubmission = (sessionId: string, key: string, runId?: string) => {
    const submission = this.submissions.get(sessionId);
    if (!submission || submission.key !== key) return;
    if (runId) submission.runId = runId;
    const keyTarget = `key:${key}`;
    if (
      this.tracker.finish(sessionId, keyTarget) &&
      runId &&
      !submission.terminal &&
      !submission.terminalRunIds.has(runId) &&
      !this.terminalRuns.get(sessionId)?.has(runId)
    ) {
      this.tracker.begin(sessionId, `run:${runId}`);
      this.transferredRuns.set(sessionId, runId);
    }
    this.submissions.delete(sessionId);
    this.update();
  };

  observeRun = (sessionId: string, runId: string, active: boolean) => {
    const submission = this.submissions.get(sessionId);
    if (!active) {
      if (!this.terminalRuns.has(sessionId) && this.terminalRuns.size >= 256)
        this.terminalRuns.delete(this.terminalRuns.keys().next().value as string);
      const completed = this.terminalRuns.get(sessionId) ?? new Set<string>();
      if (completed.size >= 32) completed.delete(completed.values().next().value as string);
      completed.add(runId);
      this.terminalRuns.set(sessionId, completed);
      if (submission) {
        if (submission.terminalRunIds.size >= 16) submission.terminalRunIds.clear();
        submission.terminalRunIds.add(runId);
      }
      this.tracker.finish(sessionId, `run:${runId}`);
      if (this.transferredRuns.get(sessionId) === runId) this.transferredRuns.delete(sessionId);
      if (submission?.runId === runId) {
        submission.terminal = true;
        this.tracker.finish(sessionId, `key:${submission.key}`);
      }
      this.update();
    }
  };

  requestStop = async (sessionId: string, runId?: string) => {
    const submission = this.submissions.get(sessionId);
    // While an invocation is unresolved, its key is the authoritative identity.
    // A still-visible run snapshot may belong to the preceding invocation.
    const key = submission?.key;
    if (!runId && !key) throw new Error("No active run or pending request to stop.");
    if (submission && this.tracker.has(sessionId, `key:${submission.key}`)) return;
    const target = key ? `key:${key}` : `run:${runId}`;
    if (!this.tracker.begin(sessionId, target)) return;
    this.update();
    try {
      if (key) {
        if (!(await this.transport.stopChatRequest(sessionId, key)))
          throw new Error("The request has already finished or could not be found.");
      } else if (runId) {
        if (!(await this.transport.stopChat(sessionId, runId)))
          throw new Error("The request has already finished or could not be found.");
      } else throw new Error("The request has already finished or could not be found.");
    } catch (error) {
      let changed = this.tracker.finish(sessionId, target);
      if (key && submission?.runId) {
        changed = this.tracker.finish(sessionId, `run:${submission.runId}`) || changed;
        if (this.transferredRuns.get(sessionId) === submission.runId)
          this.transferredRuns.delete(sessionId);
      }
      if (changed) this.update();
      if (changed) throw error;
    }
  };

  isStopping = (sessionId: string, runId?: string) => {
    const submission = this.submissions.get(sessionId);
    return Boolean(
      (runId && this.tracker.has(sessionId, `run:${runId}`)) ||
        (submission && this.tracker.has(sessionId, `key:${submission.key}`)),
    );
  };

  stoppingRunId = (sessionId: string) => {
    const candidate = this.transferredRuns.get(sessionId);
    return candidate && this.tracker.has(sessionId, `run:${candidate}`) ? candidate : undefined;
  };

  hasPendingSubmission = (sessionId: string) => this.submissions.has(sessionId);
}

const stopController = new StopRequestsController({
  stopChatRequest: (sessionId, key) => window.mingshen.stopChatRequest(sessionId, key),
  stopChat: (sessionId, runId) => window.mingshen.stopChat(sessionId, runId),
});

export function useStopRequests() {
  const [, setVersion] = useState(0);
  useEffect(() => stopController.subscribe(() => setVersion((version) => version + 1)), []);
  return stopController;
}
