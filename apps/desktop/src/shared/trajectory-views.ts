import type {
  TrajectoryEvent,
  TrajectoryHeaderCursor,
  TrajectoryHeaderPage,
  TrajectoryView,
} from "./domain";

// Fold each page into the same runs so a repeated summary at a page boundary stays deduplicated.
function appendEvents(groups: Map<string, TrajectoryView>, events: TrajectoryEvent[]) {
  for (const event of events) {
    let run = groups.get(event.runId);
    if (!run) {
      run = {
        runId: event.runId,
        sessionId: event.sessionId,
        startedAt: event.createdAt,
        stepSummaries: [],
        events: [],
      };
      groups.set(event.runId, run);
    }
    run.events.push(event);
    if (
      event.type !== "assistant_delta" &&
      event.type !== "reasoning_delta" &&
      event.type !== "usage" &&
      !event.type.startsWith("dsh/") &&
      event.summary !== (run.stepSummaries.at(-1) ?? "")
    )
      run.stepSummaries.push(event.summary);
  }
}

function newestFirst(groups: Map<string, TrajectoryView>) {
  return Array.from(groups.values()).sort((left, right) =>
    right.startedAt.localeCompare(left.startedAt),
  );
}

export function buildTrajectoryViews(events: TrajectoryEvent[]): TrajectoryView[] {
  const groups = new Map<string, TrajectoryView>();
  appendEvents(groups, events);
  return newestFirst(groups);
}

export async function loadTrajectoryHeaders(
  read: (cursor: TrajectoryHeaderCursor | null) => Promise<TrajectoryHeaderPage>,
  isCurrent: () => boolean,
): Promise<TrajectoryView[]> {
  const groups = new Map<string, TrajectoryView>();
  let cursor: TrajectoryHeaderCursor | null = null;
  do {
    const page = await read(cursor);
    if (!isCurrent()) return [];
    appendEvents(groups, page.events);
    cursor = page.nextCursor;
  } while (cursor);
  return newestFirst(groups);
}
