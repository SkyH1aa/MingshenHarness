import type { AgentMode, SessionMessage, SessionView } from "./domain";

export type SessionBatchTarget = Pick<
  SessionView,
  "id" | "parentSessionId" | "workspacePath" | "archived"
>;

export interface SessionPageInput {
  query?: string;
  agentMode?: AgentMode | "workspace";
  chatGroupId?: string | null;
  workspacePath?: string | null;
  parentId?: string | null;
  limit?: number;
  cursor?: string | null;
  archived?: boolean;
}
export interface SessionPage {
  sessions: SessionView[];
  nextCursor: string | null;
  total: number;
  revision: number;
}
export interface SessionCatalogDelta {
  revision: number;
  /** When true, reload the visible page and active Chat list before accepting this revision. */
  reset: boolean;
  sessions: SessionView[];
  removed: string[];
}
export interface SessionWorkspaceGroup {
  path: string | null;
  displayName?: string | null;
  total: number;
  latest: string;
  children: number;
}

export interface SessionProjectNameInput {
  workspacePath: string;
  /** null restores the directory name; the directory itself is never renamed. */
  displayName: string | null;
}

export interface SessionMessagePageInput {
  sessionId: string;
  beforeSeq?: number;
  afterSeq?: number;
  aroundMessageId?: string;
  limit?: number;
  includeQuestions?: boolean;
  /** Reuse a previous count for cursor pagination; it may be stale. */
  totalHint?: number;
}

export interface SessionQuestionMarker {
  id: string;
  seq: number;
  ordinal: number;
  title: string;
}

export interface SessionMessagePage {
  messages: SessionMessage[];
  hasEarlier: boolean;
  hasLater: boolean;
  firstSeq: number | null;
  lastSeq: number | null;
  total: number;
  /** True when total was supplied by the caller instead of counted for this page. */
  totalIsEstimate?: boolean;
  questions?: SessionQuestionMarker[];
  totalQuestions?: number;
  truncatedMessageIds: string[];
}

export interface SessionMessageTextInput {
  sessionId: string;
  messageId: string;
  /** Unicode character offset in the bounded, payload-free message text. */
  offset?: number;
}

export interface SessionMessageTextPage {
  text: string;
  offset: number;
  nextOffset: number | null;
  totalCharacters: number;
}

export interface SessionMessageAttachmentInput {
  sessionId: string;
  messageId: string;
  /** Zero-based index in the persisted message parts array. */
  partIndex: number;
}

export interface SessionMessageAttachmentResult {
  dataUrl: string;
}
