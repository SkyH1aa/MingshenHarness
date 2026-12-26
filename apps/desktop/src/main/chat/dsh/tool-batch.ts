/** Adapted from DeepSeek Harness packages/core/tools/src/{batch,step}.ts.
 * Copyright (c) 2026 DeepSeek. MIT. See THIRD_PARTY_NOTICES.md.
 * The desktop registry resolves policy asynchronously and a serial tool chain
 * can insert new calls. Re-read the queue after every exclusive completion. */
export type Commit = () => Promise<void>;
export interface ToolPipeline {
  length(): number;
  parallel(index: number): Promise<boolean>;
  dispatch(index: number): Promise<Commit | undefined>;
  afterBatch(): Promise<void>;
}

export async function executeToolBatch(
  pipeline: ToolPipeline,
  signal: AbortSignal,
  maxParallelToolCalls = 3,
): Promise<void> {
  if (!Number.isSafeInteger(maxParallelToolCalls) || maxParallelToolCalls < 1)
    throw new RangeError("maxParallelToolCalls must be a positive integer");
  let next = 0;
  while (next < pipeline.length()) {
    signal.throwIfAborted();
    const parallel = await pipeline.parallel(next);
    signal.throwIfAborted();
    if (!parallel) {
      const commit = await pipeline.dispatch(next++);
      await commit?.();
      continue;
    }
    const inFlight = new Map<number, Promise<number>>();
    const slots = new Map<number, Commit | undefined>();
    let committed = next;
    let failure: { error: unknown } | undefined;
    let barrier = false;
    const commitReady = async () => {
      while (slots.has(committed)) {
        const commit = slots.get(committed);
        slots.delete(committed++);
        await commit?.();
      }
    };
    const fillPool = async () => {
      while (
        !failure &&
        !barrier &&
        !signal.aborted &&
        next < pipeline.length() &&
        inFlight.size < maxParallelToolCalls
      ) {
        if (inFlight.size && !(await pipeline.parallel(next))) {
          barrier = true;
          break;
        }
        if (failure || signal.aborted) break;
        const index = next++;
        inFlight.set(
          index,
          pipeline.dispatch(index).then(
            (commit) => {
              slots.set(index, commit);
              return index;
            },
            (error: unknown) => {
              failure ??= { error };
              return index;
            },
          ),
        );
      }
    };
    try {
      await fillPool();
      while (inFlight.size) {
        const finished = await Promise.race(inFlight.values());
        inFlight.delete(finished);
        if (failure) throw failure.error;
        await commitReady();
        // Re-check the next definition even if the last reader just finished.
        if (!inFlight.size) break;
        await fillPool();
      }
    } catch (error) {
      failure ??= { error };
    } finally {
      await Promise.all(inFlight.values());
    }
    if (failure) throw failure.error;
    signal.throwIfAborted();
  }
  signal.throwIfAborted();
  await pipeline.afterBatch();
}
