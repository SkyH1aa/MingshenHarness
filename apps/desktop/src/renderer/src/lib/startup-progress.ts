export const STARTUP_STEPS = ["workspace", "chats", "groups"] as const;
export type StartupStep = (typeof STARTUP_STEPS)[number];
export type StartupStepState = "loading" | "complete" | "error";
export type StartupProgress = Record<StartupStep, StartupStepState>;
export const STARTUP_TASK_TIMEOUT_MS = 30_000;

export function initialStartupProgress(): StartupProgress {
  return { workspace: "loading", chats: "loading", groups: "loading" };
}

/** Bounds startup waits so a stalled local service cannot leave a blank loader forever. */
export async function loadStartupTasks(
  tasks: Record<StartupStep, () => Promise<unknown>>,
  onStep: (step: StartupStep, state: StartupStepState) => void,
  timeoutMs = STARTUP_TASK_TIMEOUT_MS,
): Promise<void> {
  await Promise.all(
    STARTUP_STEPS.map(async (step) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        let settled = false;
        const task = Promise.resolve(tasks[step]()).then(
          (value) => {
            settled = true;
            if (timer !== undefined) clearTimeout(timer);
            return value;
          },
          (error: unknown) => {
            settled = true;
            if (timer !== undefined) clearTimeout(timer);
            throw error;
          },
        );
        const timeout = new Promise<never>((_resolve, reject) => {
          queueMicrotask(() => {
            if (!settled)
              timer = setTimeout(
                () => reject(new Error(`Startup task timed out: ${step}`)),
                timeoutMs,
              );
          });
        });
        await Promise.race([task, timeout]);
        onStep(step, "complete");
      } catch (error) {
        onStep(step, "error");
        throw error;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }),
  );
}
