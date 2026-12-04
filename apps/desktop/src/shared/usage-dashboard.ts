export interface UsageDashboardInput {
  /** Inclusive local calendar dates, not UTC instants. */
  from?: string;
  to?: string;
  timeZone?: string;
}

export interface UsageDashboardTotals {
  inputTokens: number | null;
  outputTokens: number | null;
  /** Cache reads are already a subset of inputTokens. */
  cachedInputTokens: number | null;
  cacheCreationInputTokens: number | null;
  totalTokens: number | null;
  requestCount: number;
  reportedCount: number;
  unknownCount: number;
  partialCount: number;
  failedCount: number;
}

export interface UsageDashboardDay extends UsageDashboardTotals {
  date: string;
  coverage: "complete" | "partial" | "unavailable";
}

export interface UsageDashboardView {
  range: { from: string; to: string; timeZone: string; maxDays: 366 };
  totals: UsageDashboardTotals;
  allTimeTotals: UsageDashboardTotals;
  daily: UsageDashboardDay[];
  peakDay: UsageDashboardDay | null;
  latestAt: string | null;
  allTimeLatestAt: string | null;
  coverage: {
    ledgerStartedAt: string;
    legacyUndatedRequestCount: number;
    legacyUndatedSessionCount: number;
    legacyInvalidSessionCount: number;
    legacyIncludedInAllTime: boolean;
    retainedSessionsOnly: true;
  };
}
