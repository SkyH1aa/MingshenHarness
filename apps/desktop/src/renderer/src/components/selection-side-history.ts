import type { SessionMessage } from "../../../shared/domain";
import type { SessionMessagePage } from "../../../shared/session-catalog";

/** Decide whether a persisted event can affect the currently displayed page. */
export function sideHistoryAction(
  page: SessionMessagePage | null,
  message: Pick<SessionMessage, "seq">,
): "refresh" | "rewind" | "none" {
  if (!page?.hasLater) return "refresh";
  if (page.lastSeq !== null && message.seq <= page.lastSeq) return "rewind";
  return "none";
}
