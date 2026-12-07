import type { ActivityEvent } from "../../../shared/domain";

/**
 * Prefer the newest running activity, otherwise the newest retained activity.
 * Scans backward without allocating a reversed copy for each rendered agent.
 */
export function latestAgentActivity(
  activities: readonly ActivityEvent[] | undefined,
  restored?: ActivityEvent,
): ActivityEvent | undefined {
  if (!activities?.length) return restored;
  let latest = activities.at(-1);
  for (let index = activities.length - 2; index >= 0; index -= 1) {
    const candidate = activities[index];
    if (candidate?.status === "running") {
      latest = candidate;
      break;
    }
  }
  return latest ?? restored;
}
