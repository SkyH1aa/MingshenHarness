export const HISTORY_IMPORT_SOURCES = [
  "workbuddy",
  "zcode",
  "codex",
  "claude_code",
  "commandcode",
  "deepseek_harness",
  "opencode",
  "qoder",
] as const;

export type HistoryImportSource = (typeof HISTORY_IMPORT_SOURCES)[number];

export const HISTORY_IMPORT_BYTE_BUDGET = 10 * 1024 * 1024 * 1024;
export const HISTORY_IMPORT_MAX_SESSIONS = 100_000;

export interface HistoryImportProgress {
  operationId: string;
  phase: "scan" | "import";
  stage: "discover" | "copy" | "parse" | "write" | "complete" | "cancelled" | "error";
  source: HistoryImportSource | null;
  bytesProcessed: number;
  byteBudget: number;
  copiedBytes: number;
  sessions: number;
  messages: number;
  recordsProcessed?: number;
  completed: number;
  total: number | null;
}

export interface HistoryScanInput {
  sources: HistoryImportSource[];
  customPaths?: Array<{ source: HistoryImportSource; path: string }>;
  operationId?: string;
}

export interface HistorySourceStatus {
  source: HistoryImportSource;
  status: "found" | "not_found" | "unsupported" | "error";
  count: number;
  warnings: string[];
}

export interface HistoryCandidateView {
  id: string;
  source: HistoryImportSource;
  title: string;
  workspacePath: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  messageCount: number;
  archived?: boolean;
  excerpt: string;
  alreadyImported: boolean;
  warnings: string[];
  requiresReview?: boolean;
}

export interface HistoryDefaultModel {
  providerId: string;
  providerName: string;
  modelId: string;
  modelName: string;
}

export interface HistoryScanResult {
  scanId: string;
  expiresAt: string;
  sources: HistorySourceStatus[];
  candidates: HistoryCandidateView[];
  defaultModel: HistoryDefaultModel | null;
}

export interface HistoryImportInput {
  scanId: string;
  candidateIds: string[];
  operationId?: string;
}

export interface HistoryImportResult {
  imported: number;
  skipped: number;
  messageCount: number;
  sessionIds: string[];
  defaultModel: HistoryDefaultModel;
  cancelled?: boolean;
  failed?: number;
  completedCandidateIds?: string[];
  stoppedReason?: string;
  expiresAt?: string;
}

/** Historical content is plain text and cannot restore executable tool state. */
export interface ParsedHistoryMessage {
  role: "user" | "assistant";
  text: string;
  createdAt?: string | null;
  kind?: "text" | "tool" | "note";
}

export interface ParsedHistorySession {
  source: HistoryImportSource;
  sourceId: string;
  origin: string;
  title: string;
  workspacePath: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  archived?: boolean;
  messages: ParsedHistoryMessage[];
  warnings: string[];
  requiresReview?: boolean;
}

export interface HistoryCollection {
  sessions: ParsedHistorySession[];
  sources: HistorySourceStatus[];
  /** Private, host-owned staging database. Never sent to the renderer. */
  staging?: { directory: string; database: string };
}
