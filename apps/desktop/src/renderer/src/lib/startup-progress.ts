export const STARTUP_STEPS = ["workspace", "chats", "groups"] as const;
export type StartupStep = (typeof STARTUP_STEPS)[number];
export type StartupStepState = "loading" | "complete" | "error";
export type StartupProgress = Record<StartupStep, StartupStepState>;

export function initialStartupProgress(): StartupProgress {
  return { workspace: "loading", chats: "loading", groups: "loading" };
}

/** Observes the existing parallel requests; it adds no duration or retry policy. */
export async function loadStartupTasks(
  tasks: Record<StartupStep, () => Promise<unknown>>,
  onStep: (step: StartupStep, state: StartupStepState) => void,
): Promise<void> {
  await Promise.all(
    STARTUP_STEPS.map(async (step) => {
      try {
        await tasks[step]();
        onStep(step, "complete");
      } catch (error) {
        onStep(step, "error");
        throw error;
      }
    }),
  );
}
