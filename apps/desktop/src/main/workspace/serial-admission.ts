/** Queue cancellation only applies before admission. Once admitted, the owner
 * must finish (including native process shutdown and recovery) before release. */
export class SerialAdmission {
  private readonly waiting = new Set<() => void>();
  private running = false;
  private draining: Array<() => void> = [];

  run<T>(execute: () => Promise<T>, signal?: AbortSignal, timeoutMs?: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        this.waiting.delete(start);
      };
      const cancel = () => {
        cleanup();
        reject(Object.assign(new Error("受保护文件操作已取消。"), { name: "AbortError" }));
      };
      const start = () => {
        cleanup();
        this.running = true;
        void Promise.resolve()
          .then(execute)
          .then(resolve, reject)
          .finally(() => {
            this.running = false;
            const next = this.waiting.values().next().value;
            if (next) next();
            else for (const done of this.draining.splice(0)) done();
          });
      };
      if (signal?.aborted) return cancel();
      if (!this.running) return start();
      this.waiting.add(start);
      signal?.addEventListener("abort", cancel, { once: true });
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          cleanup();
          reject(new Error("受保护文件操作排队超过整体期限，未执行。"));
        }, timeoutMs);
      }
    });
  }

  drain(): Promise<void> {
    if (!this.running) return Promise.resolve();
    return new Promise<void>((resolve) => this.draining.push(resolve));
  }
}
