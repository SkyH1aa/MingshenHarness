import type { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import type { TokenUsageKind } from "../../shared/token-saver";
import type {
  UsageDashboardDay,
  UsageDashboardInput,
  UsageDashboardTotals,
  UsageDashboardView,
} from "../../shared/usage-dashboard";
import type { RequestUsage } from "../token-saver/usage";
import { USAGE_SUM_COLUMNS, usageAggregateSql } from "./usage-dashboard-schema";

type UsageRow = Record<(typeof USAGE_SUM_COLUMNS)[number], number>;
function validTokens(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// Self-contained so the exact same query runs in tests and a read-only Node worker.
export function createUsageDashboardQuery(columns: typeof USAGE_SUM_COLUMNS, aggregateSql: string) {
  const DAY_MS = 86_400_000;
  const boundaryCache = new Map<string, string>();

  function localDate(formatter: Intl.DateTimeFormat, instant: number | Date): string {
    const fields = Object.fromEntries(
      formatter.formatToParts(instant).map((part) => [part.type, part.value]),
    );
    return `${fields.year?.padStart(4, "0")}-${fields.month}-${fields.day}`;
  }

  function calendarDate(value: unknown): string {
    if (
      typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      value < "1000-01-01" ||
      value > "9998-12-31"
    )
      throw new Error("Usage dates must be valid YYYY-MM-DD calendar dates.");
    const parsed = Date.parse(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value)
      throw new Error("Usage dates must be valid YYYY-MM-DD calendar dates.");
    return value;
  }

  function shiftDate(date: string, days: number): string {
    return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
  }

  /** Lower-bound the local calendar date, including DST midnight gaps and skipped dates. */
  function dayBoundary(date: string, timeZone: string, formatter: Intl.DateTimeFormat): string {
    const key = `${timeZone}:${date}`;
    const cached = boundaryCache.get(key);
    if (cached) return cached;
    const utc = Date.parse(`${date}T00:00:00.000Z`);
    let lo = utc - 36 * 3_600_000;
    let hi = utc + 36 * 3_600_000;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (localDate(formatter, mid) < date) lo = mid + 1;
      else hi = mid;
    }
    const boundary = new Date(lo).toISOString();
    boundaryCache.set(key, boundary);
    if (boundaryCache.size > 1_024)
      boundaryCache.delete(boundaryCache.keys().next().value as string);
    return boundary;
  }

  function normalizeRange(input: unknown, now: Date) {
    if (
      input !== undefined &&
      (input === null || typeof input !== "object" || Array.isArray(input))
    )
      throw new Error("Usage range must be an object.");
    const source = (input ?? {}) as UsageDashboardInput;
    if (
      source.timeZone !== undefined &&
      (typeof source.timeZone !== "string" || source.timeZone.length > 128)
    )
      throw new Error("Invalid usage time zone.");
    let formatter: Intl.DateTimeFormat;
    try {
      formatter = new Intl.DateTimeFormat("en-CA", {
        timeZone: source.timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      });
    } catch {
      throw new Error("Invalid usage time zone.");
    }
    const timeZone = formatter.resolvedOptions().timeZone;
    const to = source.to === undefined ? localDate(formatter, now) : calendarDate(source.to);
    const from = source.from === undefined ? shiftDate(to, -29) : calendarDate(source.from);
    const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
    if (days < 1 || days > 366)
      throw new Error("Usage range must contain 1 through 366 inclusive days.");
    return { from, to, timeZone, formatter, days };
  }

  function publicTotals(row: UsageRow, unavailable = false): UsageDashboardTotals {
    const dimension = (tokens: keyof UsageRow, reports: keyof UsageRow) =>
      unavailable || (row.request_count > 0 && row[reports] === 0) ? null : row[tokens];
    return {
      inputTokens: dimension("input_tokens", "input_reports"),
      outputTokens: dimension("output_tokens", "output_reports"),
      cachedInputTokens: dimension("cached_tokens", "cached_reports"),
      cacheCreationInputTokens: dimension("creation_tokens", "creation_reports"),
      totalTokens: dimension("total_tokens", "total_reports"),
      requestCount: row.request_count,
      reportedCount: row.reported_count,
      unknownCount: row.unknown_count,
      partialCount: row.partial_count,
      failedCount: row.failed_count,
    };
  }

  return (database: DatabaseSync, input: unknown, now: Date): UsageDashboardView => {
    const range = normalizeRange(input, now);
    const startedAt = database
      .prepare("select started_at from usage_dashboard_meta where id=1")
      .get()?.started_at as string;
    const bounds = Array.from({ length: range.days }, (_, index) => {
      const date = shiftDate(range.from, index);
      return {
        date,
        start: dayBoundary(date, range.timeZone, range.formatter),
        end: dayBoundary(shiftDate(date, 1), range.timeZone, range.formatter),
      };
    });
    const rows = database
      .prepare(`with bounds(date,start_at,end_at) as
      (values ${bounds.map(() => "(?,?,?)").join(",")})
      select b.date,${aggregateSql} from bounds b
      left join usage_requests u indexed by usage_requests_started_idx
        on u.started_at>=b.start_at and u.started_at<b.end_at
      group by b.date order by b.date`)
      .all(...bounds.flatMap((bound) => [bound.date, bound.start, bound.end])) as Array<
      UsageRow & { date: string }
    >;
    const firstBound = bounds[0];
    const lastBound = bounds[bounds.length - 1];
    if (!firstBound || !lastBound) throw new Error("Empty usage range.");
    const sums = Object.fromEntries(columns.map((column) => [column, 0])) as UsageRow;
    const daily: UsageDashboardDay[] = rows.map((row, index) => {
      for (const column of columns) sums[column] += row[column];
      const bound = bounds[index];
      if (!bound) throw new Error("Usage range aggregation returned an unexpected day.");
      const unavailable = bound.end <= startedAt && row.request_count === 0;
      return {
        date: row.date,
        ...publicTotals(row, unavailable),
        coverage: unavailable
          ? "unavailable"
          : bound.start < startedAt || row.unknown_count > 0 || row.partial_count > 0
            ? "partial"
            : "complete",
      };
    });
    const allTime = database
      .prepare("select * from usage_dashboard_totals where id=1")
      .get() as UsageRow & {
      legacy_requests: number;
      legacy_sessions: number;
      legacy_invalid_sessions: number;
    };
    const latestAt = (database
      .prepare(
        "select max(started_at) as latest from usage_requests where started_at>=? and started_at<?",
      )
      .get(firstBound.start, lastBound.end)?.latest ?? null) as string | null;
    const allTimeLatestAt = (database
      .prepare("select max(started_at) as latest from usage_requests")
      .get()?.latest ?? null) as string | null;
    return {
      range: { from: range.from, to: range.to, timeZone: range.timeZone, maxDays: 366 },
      totals: publicTotals(sums, lastBound.end <= startedAt && sums.request_count === 0),
      allTimeTotals: publicTotals(
        allTime,
        allTime.legacy_invalid_sessions > 0 && allTime.reported_count === 0,
      ),
      daily,
      peakDay: daily.reduce<UsageDashboardDay | null>(
        (peak, day) =>
          day.totalTokens !== null &&
          day.requestCount > 0 &&
          (peak === null || day.totalTokens > (peak.totalTokens ?? -1))
            ? day
            : peak,
        null,
      ),
      latestAt,
      allTimeLatestAt,
      coverage: {
        ledgerStartedAt: startedAt,
        legacyUndatedRequestCount: allTime.legacy_requests,
        legacyUndatedSessionCount: allTime.legacy_sessions,
        legacyInvalidSessionCount: allTime.legacy_invalid_sessions,
        legacyIncludedInAllTime: allTime.legacy_sessions > 0,
        retainedSessionsOnly: true,
      },
    };
  };
}

const queryUsageDashboard = createUsageDashboardQuery(USAGE_SUM_COLUMNS, usageAggregateSql("u."));

function workerInput(input: unknown): UsageDashboardInput {
  if (input === undefined) return {};
  if (input === null || typeof input !== "object" || Array.isArray(input))
    throw new Error("Usage range must be an object.");
  const result: UsageDashboardInput = {};
  for (const key of ["from", "to", "timeZone"] as const) {
    const value = (input as UsageDashboardInput)[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.length > (key === "timeZone" ? 128 : 10))
      throw new Error("Invalid usage range field.");
    result[key] = value;
  }
  return result;
}

export class UsageDashboardStore {
  private activeQueries = 0;
  constructor(
    private readonly database: DatabaseSync,
    private readonly now = () => new Date(),
  ) {}

  record(
    sessionId: string,
    kind: TokenUsageKind,
    usage: RequestUsage,
    updateLegacy: () => void,
  ): void {
    // A plugin/input-budget rejection before fetch is not a provider request.
    if (usage.wireStarted === false) return;
    if (!usage.requestId || !usage.startedAt) {
      updateLegacy();
      return;
    }
    if (usage.requestId.length > 128 || new Date(usage.startedAt).toISOString() !== usage.startedAt)
      throw new Error("Invalid usage request identity or timestamp.");
    const input = validTokens(usage.inputTokens);
    const cached = validTokens(usage.cachedInputTokens);
    this.database.exec("savepoint record_usage_request");
    try {
      const inserted = this.database
        .prepare(`insert into usage_requests
        (request_id,session_id,kind,started_at,completed,input_tokens,output_tokens,total_tokens,cached_tokens,creation_tokens)
        values(?,?,?,?,?,?,?,?,?,?) on conflict(request_id) do nothing`)
        .run(
          usage.requestId,
          sessionId,
          kind,
          usage.startedAt,
          usage.completed ? 1 : 0,
          input,
          validTokens(usage.outputTokens),
          validTokens(usage.totalTokens),
          input !== null && cached !== null && cached <= input ? cached : null,
          validTokens(usage.cacheCreationInputTokens),
        );
      if (inserted.changes) updateLegacy();
      this.database.exec("release record_usage_request");
    } catch (error) {
      this.database.exec("rollback to record_usage_request; release record_usage_request");
      throw error;
    }
  }

  snapshot(input?: unknown): UsageDashboardView {
    return queryUsageDashboard(this.database, input, this.now());
  }

  async snapshotAsync(input?: unknown): Promise<UsageDashboardView> {
    const sanitized = workerInput(input);
    const file = this.database.prepare("pragma database_list").get()?.file;
    // In-memory databases are used only by isolated source tests.
    if (typeof file !== "string" || !file) return this.snapshot(sanitized);
    if (this.activeQueries >= 2)
      throw new Error("Usage statistics are busy. Retry after the current query finishes.");
    this.activeQueries++;
    try {
      const source = `const {parentPort,workerData}=require('node:worker_threads');
        const {DatabaseSync}=require('node:sqlite');
        const query=(${createUsageDashboardQuery.toString()})(${JSON.stringify(USAGE_SUM_COLUMNS)},${JSON.stringify(usageAggregateSql("u."))});
        let db;try {db=new DatabaseSync(workerData.file,{readOnly:true});
          db.exec('pragma query_only=on; pragma busy_timeout=5000; begin');
          const result=query(db,workerData.input,new Date(workerData.now));
          db.exec('commit');parentPort.postMessage({result});
        }catch(error){parentPort.postMessage({error:error instanceof Error?error.message:String(error)});}
        finally{if(db)db.close();parentPort.close();}`;
      return await new Promise<UsageDashboardView>((resolve, reject) => {
        const worker = new Worker(source, {
          eval: true,
          execArgv: [],
          workerData: { file, input: sanitized, now: this.now().toISOString() },
        });
        let result: UsageDashboardView | undefined;
        let failure: Error | undefined;
        const timer = setTimeout(() => {
          failure = new Error("Usage statistics query timed out. Retry with a shorter range.");
          void worker.terminate();
        }, 15_000);
        worker.once("message", (message: { result?: UsageDashboardView; error?: string }) => {
          result = message.result;
          if (message.error) failure = new Error(message.error);
        });
        worker.once("error", (error) => {
          failure = error instanceof Error ? error : new Error(String(error));
        });
        worker.once("exit", (code) => {
          clearTimeout(timer);
          if (failure) reject(failure);
          else if (code !== 0 || !result)
            reject(new Error(`Usage statistics worker exited with code ${code}.`));
          else resolve(result);
        });
      });
    } finally {
      this.activeQueries--;
    }
  }
}
