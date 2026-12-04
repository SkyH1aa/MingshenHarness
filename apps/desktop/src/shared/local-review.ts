import type { FileDiff } from "./domain";

export type LocalReviewScope = "git" | "branch" | "session" | "previous";

export interface LocalReviewRequest {
  sessionId: string;
  scope: LocalReviewScope;
  baseRef?: string | null;
  /** Omit for a full snapshot; an empty list requests only the changed-file index. */
  detailPaths?: string[];
  /** Zero-based file index, aligned to filePageSize. */
  fileOffset?: number;
  /** Zero-based diff line offset, returned by a previous detail page. */
  diffOffset?: number;
  /** Opaque per-window request token used for cancellation. */
  requestId?: string;
}

export interface LocalReviewFile {
  path: string;
  absolutePath: string;
  changeType: "created" | "modified" | "deleted";
  additions: number;
  deletions: number;
  countsAvailable?: boolean;
  detailPending?: boolean;
  diff: FileDiff | null;
  version: string;
  diffPage?: { offset: number; nextOffset: number | null; totalLines: number };
}

export interface LocalReviewSnapshot {
  sessionId: string;
  scope: LocalReviewScope;
  workspacePath: string;
  root: string;
  isRepository: boolean;
  currentBranch: string | null;
  baseRef: string | null;
  branches: string[];
  generatedAt: string;
  /** Identifies commits, run, full file index and recorded history content for this comparison. */
  comparisonRevision?: string;
  files: LocalReviewFile[];
  filePage?: {
    offset: number;
    size: number;
    total: number;
    nextOffset: number | null;
    counts: { created: number; modified: number; deleted: number };
  };
  warnings: string[];
  truncated: boolean;
  runId: string | null;
}

export interface LocalReviewCommentDraft {
  path: string;
  version: string;
  side: "old" | "new";
  startLine: number;
  endLine: number;
  text: string;
  /** Diff page used to select the lines; old clients implicitly select page zero. */
  diffOffset?: number;
}

export interface LocalReviewCommentsInput {
  request: LocalReviewRequest;
  comments: LocalReviewCommentDraft[];
}

export interface LocalReviewCommentsResult {
  ok: boolean;
  staleFiles: string[];
  formattedText: string | null;
}
