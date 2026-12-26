import type { AgentMode, SessionView } from "../../../shared/domain";
import type { MingshenDesktopApi } from "../../../shared/ipc";
import type { SessionPage } from "../../../shared/session-catalog";

export type HistorySessionPickerApi = Pick<MingshenDesktopApi, "listSessionPage">;
export type HistorySessionRepositorySource = "workspace" | "chat";
export type HistorySessionSource = HistorySessionRepositorySource | "extra";

/** The repository caps pages at 200; 100 keeps the settings dialog responsive. */
export const HISTORY_SESSION_PAGE_SIZE = 100;

export interface HistorySessionOption {
  id: string;
  title: string;
  archived: boolean;
  agentMode?: AgentMode;
  child: boolean;
  /** True when the selected id was not part of either source and is kept as-is. */
  synthetic: boolean;
}

export interface HistorySessionPageInput {
  query: string;
  archived: boolean;
  source: HistorySessionRepositorySource;
  cursor: string | null;
}

export interface LoadedHistorySessionPage {
  scope: string;
  index: number;
  page: SessionPage;
}

/**
 * A page response belongs to both the filter scope and the requested page index.
 * Keeping the index check prevents a failed next-page request from reusing the
 * previous page's cursor or displaying its rows under the new page number.
 */
export function isCurrentHistorySessionPage(
  loaded: LoadedHistorySessionPage | null,
  scope: string,
  index: number,
): loaded is LoadedHistorySessionPage {
  return loaded !== null && loaded.scope === scope && loaded.index === index;
}

function optionFor(session: SessionView): HistorySessionOption {
  return {
    id: session.id,
    title: session.title,
    archived: session.archived,
    ...(session.agentMode ? { agentMode: session.agentMode } : {}),
    child: session.parentSessionId !== null,
    synthetic: false,
  };
}

export async function loadHistorySessionPage(
  api: HistorySessionPickerApi,
  input: HistorySessionPageInput,
): Promise<SessionPage> {
  const query = input.query.trim();
  return api.listSessionPage({
    ...(query ? { query } : {}),
    archived: input.archived,
    agentMode: input.source === "chat" ? "chat" : "workspace",
    limit: HISTORY_SESSION_PAGE_SIZE,
    ...(input.cursor ? { cursor: input.cursor } : {}),
  });
}

function cursorOffset(cursor: string | null): number {
  if (cursor === null) return 0;
  const offset = Number(cursor);
  if (!/^\d+$/.test(cursor) || !Number.isSafeInteger(offset) || offset < 0)
    throw new Error("Invalid history session cursor.");
  return offset;
}

/**
 * Locally pages the Chat and child sessions already loaded in the renderer.
 * Matching stays in sync with the repository's title search, but this path
 * keeps loaded records reachable even when the repository page would only
 * return roots.
 */
export function readExtraHistorySessionPage(
  sessions: readonly SessionView[],
  input: { query: string; archived: boolean; cursor: string | null },
): SessionPage {
  const query = input.query.trim().toLocaleLowerCase();
  const seen = new Set<string>();
  const matching: SessionView[] = [];
  for (const session of sessions) {
    if (session.archived !== input.archived) continue;
    if (session.agentMode !== "chat" && session.parentSessionId === null) continue;
    if (query && !`${session.title} ${session.id}`.toLocaleLowerCase().includes(query)) continue;
    if (seen.has(session.id)) continue;
    seen.add(session.id);
    matching.push(session);
  }
  const offset = cursorOffset(input.cursor);
  const rows = matching.slice(offset, offset + HISTORY_SESSION_PAGE_SIZE);
  const nextOffset = offset + rows.length;
  return {
    sessions: rows,
    nextCursor: nextOffset < matching.length ? String(nextOffset) : null,
    total: matching.length,
    revision: 0,
  };
}

/**
 * Visible options are the current page plus the current selection only.
 * `known` is consulted solely to label the selected session when it is not on
 * the page; unselected known sessions are never added to the DOM.
 */
export function mergeHistorySessionOptions(
  known: readonly SessionView[],
  page: readonly SessionView[],
  selectedId: string,
): HistorySessionOption[] {
  const seen = new Set<string>();
  const options: HistorySessionOption[] = [];
  for (const session of page) {
    if (seen.has(session.id)) continue;
    seen.add(session.id);
    options.push(optionFor(session));
  }
  const id = selectedId.trim();
  if (id && !seen.has(id)) {
    const selected = known.find((session) => session.id === id);
    options.unshift(
      selected
        ? optionFor(selected)
        : {
            id,
            title: id,
            archived: false,
            child: false,
            synthetic: true,
          },
    );
  }
  return options;
}
