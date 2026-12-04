import { useEffect, useRef, useState } from "react";

export interface SessionChoiceValue {
  level: string | null;
  revision: string;
}

interface ChoiceScope {
  key: string;
  confirmed: SessionChoiceValue;
  level: string | null;
  latest: number;
  pending: number;
  changingModel: boolean;
}

type CommitChoice = () => Promise<SessionChoiceValue>;
type RecoverChoice = () => Promise<SessionChoiceValue | null>;

/** Keep native input immediate while ordered IPC receipts catch up. */
export class SessionChoiceQueue {
  private scope: ChoiceScope | null = null;
  private sequence = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  configure(key: string, value: SessionChoiceValue) {
    if (this.scope?.key !== key) {
      this.scope = {
        key,
        confirmed: value,
        level: value.level,
        latest: 0,
        pending: 0,
        changingModel: false,
      };
    } else if (this.scope.pending === 0 && value.revision >= this.scope.confirmed.revision) {
      this.scope.confirmed = value;
      this.scope.level = value.level;
    }
  }

  snapshot() {
    if (!this.scope) throw new Error("Session choice scope is unavailable");
    return { level: this.scope.level, changingModel: this.scope.changingModel };
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  cancel() {
    if (!this.scope) return;
    const { key, confirmed } = this.scope;
    this.scope = {
      key,
      confirmed,
      level: confirmed.level,
      latest: 0,
      pending: 0,
      changingModel: false,
    };
  }

  choose(
    level: string | null,
    commit: CommitChoice,
    failure: (error: unknown) => void,
    recover?: RecoverChoice,
  ) {
    if (!this.scope || this.scope.changingModel) return Promise.resolve(false);
    this.scope.level = level;
    return this.enqueue(this.scope, commit, failure, recover);
  }

  replaceModel(commit: CommitChoice, failure: (error: unknown) => void, recover?: RecoverChoice) {
    if (!this.scope) return Promise.resolve(false);
    this.cancel();
    const scope = this.scope;
    if (!scope) return Promise.resolve(false);
    scope.changingModel = true;
    return this.enqueue(scope, commit, failure, recover);
  }

  private publish() {
    for (const listener of this.listeners) listener();
  }

  private enqueue(
    scope: ChoiceScope,
    commit: CommitChoice,
    failure: (error: unknown) => void,
    recover?: RecoverChoice,
  ) {
    const sequence = ++this.sequence;
    scope.latest = sequence;
    scope.pending++;
    this.publish();
    const request = this.tail.then(async () => {
      if (this.scope !== scope) return false;
      try {
        const confirmed = await commit();
        if (this.scope === scope) {
          if (confirmed.revision >= scope.confirmed.revision) scope.confirmed = confirmed;
          if (scope.latest === sequence) scope.level = scope.confirmed.level;
        }
        return true;
      } catch (error) {
        if (this.scope === scope && recover) {
          try {
            const confirmed = await recover();
            if (this.scope === scope && confirmed && confirmed.revision >= scope.confirmed.revision)
              scope.confirmed = confirmed;
          } catch {
            /* Preserve the last confirmed value if local recovery also fails. */
          }
        }
        if (this.scope === scope) {
          if (scope.latest === sequence) scope.level = scope.confirmed.level;
          failure(error);
        }
        throw error;
      } finally {
        scope.pending--;
        if (this.scope === scope) {
          if (scope.latest === sequence) scope.changingModel = false;
          this.publish();
        }
      }
    });
    this.tail = request.catch(() => undefined);
    return request;
  }
}

export function useSessionChoice(key: string, value: SessionChoiceValue) {
  const queueRef = useRef<SessionChoiceQueue | null>(null);
  if (!queueRef.current) queueRef.current = new SessionChoiceQueue();
  const queue = queueRef.current;
  queue.configure(key, value);
  const [, render] = useState(0);
  useEffect(() => {
    const unsubscribe = queue.subscribe(() => render((version) => version + 1));
    return () => {
      unsubscribe();
      queue.cancel();
    };
  }, [queue]);
  return { queue, ...queue.snapshot() };
}
