interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function defer<T>(): Deferred<T> {
  let resolve!: Deferred<T>["resolve"];
  let reject!: Deferred<T>["reject"];
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

/**
 * Runs at most one refresh immediately and one coalesced refresh afterward.
 * Callers that arrive during a run wait for the trailing run so they observe
 * changes made after the active snapshot started.
 */
export function createCoalescedRefresh<T>(run: () => Promise<T>): () => Promise<T> {
  let active: Promise<T> | null = null;
  let trailing: Deferred<T> | null = null;

  const launch = (): Promise<T> => {
    let current: Promise<T>;
    try {
      current = Promise.resolve(run());
    } catch (error) {
      current = Promise.reject(error);
    }
    active = current;
    void current.then(finish, finish);
    return current;
  };

  const finish = (): void => {
    active = null;
    const queued = trailing;
    if (!queued) return;
    trailing = null;
    void launch().then(queued.resolve, queued.reject);
  };

  return () => {
    if (!active) return launch();
    if (!trailing) trailing = defer<T>();
    return trailing.promise;
  };
}
