import { ChevronLeft, ChevronRight, RefreshCw, Workflow } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  UsageDashboardDay,
  UsageDashboardInput,
  UsageDashboardView,
} from "../../../shared/usage-dashboard";
import deskDark from "../assets/dashboard-desk-dark.webp";
import deskLight from "../assets/dashboard-desk-light.webp";
import { useLocale } from "../i18n";
import {
  DASHBOARD_PAGE_SIZE,
  dashboardAreaSegments,
  dashboardAxisMaximum,
  dashboardDateTickIndices,
  dashboardPresetRange,
  dashboardRangeProblem,
  dashboardTokenLabel,
} from "../lib/harness-dashboard";
import {
  DashboardUsageRefreshController,
  dashboardUsageRefreshEvent,
} from "../lib/harness-dashboard-refresh";
import "./HarnessDashboard.css";

const TaskSchedulerPanel = lazy(() => import("./TaskSchedulerPanel"));

const copy = {
  "zh-CN": {
    title: "用量总览",
    subtitle: "查看这台设备上保留会话的真实模型用量。",
    refresh: "刷新用量",
    scheduler: "调度面板",
    schedulerLoading: "正在打开任务调度…",
    changelog: "版本说明",
    allTime: "累计 Token",
    range: "区间 Token",
    peak: "峰值日",
    latest: "最近请求",
    noRequest: "尚无请求",
    noPeak: "尚无已报告用量",
    requests: "次请求",
    reported: "已报告",
    unknown: "未报告",
    partial: "部分报告",
    failed: "失败",
    days7: "7 天",
    days30: "30 天",
    custom: "自定义",
    from: "开始日期",
    to: "结束日期",
    apply: "应用范围",
    invalidDate: "请选择有效的开始和结束日期。",
    invalidOrder: "结束日期不能早于开始日期。",
    invalidLimit: "每次最多查看 366 天。",
    loading: "正在读取本地用量…",
    error: "无法读取用量，请重试。",
    refreshFailedOld: "刷新失败，仍显示上次成功读取的范围与数据。",
    retry: "重试",
    empty: "此范围没有已记录的请求。",
    stacked: "输入与输出",
    area: "每日 Token 趋势",
    detail: "每日明细",
    composition: "区间输入 / 输出构成",
    compositionNote: "比例仅比较已报告的输入与输出，不重复加入缓存；未报告用量不作估算。",
    compositionUnknown: "输入或输出尚未报告，暂不计算比例。",
    input: "输入",
    output: "输出",
    cacheRead: "缓存读取",
    cacheWrite: "缓存写入",
    total: "合计",
    date: "日期",
    coverage: "报告情况",
    complete: "完整",
    unavailable: "未覆盖",
    inspected: "查看日期",
    tokens: "Token",
    selected: "所选日期",
    previous: "上一页",
    next: "下一页",
    page: "页",
    missing: "— 表示没有报告，0 表示已确认没有用量。",
    subset: "缓存属于输入子集，不重复加入合计。",
    local: "本地统计",
    retention: "仅包含当前保留的会话；已删除会话不计入。",
    ledger: "逐次请求记录始于",
    legacy: "旧版无日期记录仅计入累计，不放入每日图表、峰值日或最近请求。",
    invalidLegacy: "个旧会话的累加记录无法读取，累计不包含这些未知用量。",
    captured: "区间中的已报告用量",
    allTimeNote: "保留会话的已报告累计",
    barsDescription: "按日堆叠已报告输入和输出。缺失维度不补零；完整数据见每日明细。",
    areaDescription: "每日已报告合计，未覆盖日期保留断点。完整数据见每日明细。",
    measuredDays: "个日期",
    fresh: "已刷新",
    loadingOld: "正在刷新，保留上次成功读取的范围与数据。",
    selectDay: "选择日期查看精确用量",
    requestHeading: "请求",
    legend: "图例",
    unknownPeak: "仅比较有合计报告的日期",
    rangeInclusive: "含首尾日期",
    emptyTable: "没有日期明细。",
    refreshHint: "刷新不会调用模型。",
  },
  en: {
    title: "Usage overview",
    subtitle: "Actual model usage from retained sessions on this device.",
    refresh: "Refresh usage",
    scheduler: "Task scheduler",
    schedulerLoading: "Opening task scheduler…",
    changelog: "Release notes",
    allTime: "All-time tokens",
    range: "Range tokens",
    peak: "Peak day",
    latest: "Latest request",
    noRequest: "No requests yet",
    noPeak: "No reported usage",
    requests: "requests",
    reported: "reported",
    unknown: "unreported",
    partial: "partial",
    failed: "failed",
    days7: "7 days",
    days30: "30 days",
    custom: "Custom",
    from: "Start date",
    to: "End date",
    apply: "Apply range",
    invalidDate: "Choose valid start and end dates.",
    invalidOrder: "End date cannot precede start date.",
    invalidLimit: "View up to 366 days at a time.",
    loading: "Reading local usage…",
    error: "Could not read usage. Please retry.",
    refreshFailedOld: "Refresh failed; showing the last successfully loaded range and values.",
    retry: "Retry",
    empty: "No recorded requests in this range.",
    stacked: "Input and output",
    area: "Daily token trend",
    detail: "Daily detail",
    composition: "Range input / output mix",
    compositionNote:
      "Shares compare reported input and output only, without adding cache again or estimating unreported usage.",
    compositionUnknown: "Input or output is unreported; no shares are estimated.",
    input: "Input",
    output: "Output",
    cacheRead: "Cache read",
    cacheWrite: "Cache write",
    total: "Total",
    date: "Date",
    coverage: "Reporting",
    complete: "Complete",
    unavailable: "Not covered",
    inspected: "Inspect date",
    tokens: "tokens",
    selected: "Selected date",
    previous: "Previous page",
    next: "Next page",
    page: "page",
    missing: "— means unreported; 0 means confirmed zero usage.",
    subset: "Cache tokens are an input subset and are not added again.",
    local: "Local usage",
    retention: "Only retained sessions are included; deleted sessions are excluded.",
    ledger: "Per-request records begin",
    legacy:
      "Undated legacy records contribute only to all-time totals, not daily charts, peak days or latest requests.",
    invalidLegacy:
      "legacy session accumulators could not be read; their unknown usage is excluded.",
    captured: "Reported usage in the selected range",
    allTimeNote: "Reported total from retained sessions",
    barsDescription:
      "Reported input and output stacked by day. Missing fields are not zero-filled. Full values are available in Daily detail.",
    areaDescription:
      "Reported daily totals, with gaps for uncovered dates. Full values are available in Daily detail.",
    measuredDays: "dates",
    fresh: "Updated",
    loadingOld: "Refreshing; showing the last successfully loaded range and values.",
    selectDay: "Choose a date to inspect exact usage",
    requestHeading: "Requests",
    legend: "Legend",
    unknownPeak: "Compares dates with reported totals only",
    rangeInclusive: "Inclusive dates",
    emptyTable: "No daily detail.",
    refreshHint: "Refreshing does not call a model.",
  },
} as const;
type Copy = (typeof copy)[keyof typeof copy];
type Preset = 7 | 30 | "custom";
type Range = { from: string; to: string };
const CHART = { width: 720, height: 164, left: 54, top: 16, right: 16, bottom: 32 };

function dateLabel(date: string, locale: string, full = false): string {
  const value = new Date(`${date}T12:00:00`);
  return Number.isNaN(value.getTime())
    ? date
    : new Intl.DateTimeFormat(
        locale,
        full
          ? { year: "numeric", month: "short", day: "numeric" }
          : { month: "numeric", day: "numeric" },
      ).format(value);
}
function timeLabel(value: string | null, locale: string, timeZone?: string): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat(locale, {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZone,
      }).format(date);
}
function coverageLabel(day: UsageDashboardDay, c: Copy): string {
  return day.coverage === "complete"
    ? c.complete
    : day.coverage === "partial"
      ? c.partial
      : c.unavailable;
}
function ReportCount({ data, c }: { data: UsageDashboardView["totals"]; c: Copy }) {
  return (
    <span>
      {data.requestCount} {c.requests} · {data.reportedCount} {c.reported}
      {data.unknownCount > 0 ? ` · ${data.unknownCount} ${c.unknown}` : ""}
      {data.partialCount > 0 ? ` · ${data.partialCount} ${c.partial}` : ""}
    </span>
  );
}

function ChartAxis({
  days,
  maximum,
  locale,
}: {
  days: UsageDashboardDay[];
  maximum: number;
  locale: string;
}) {
  return (
    <g className="harness-dashboard__axis">
      {[0, 0.5, 1].map((ratio) => (
        <g key={ratio}>
          <line x1={0} x2={CHART.width} y1={CHART.height * ratio} y2={CHART.height * ratio} />
          <text x={-10} y={CHART.height * ratio + 4} textAnchor="end">
            {dashboardTokenLabel(maximum * (1 - ratio), locale, true)}
          </text>
        </g>
      ))}
      {dashboardDateTickIndices(days.length)
        .map((index) => days[index])
        .filter((day) => day !== undefined)
        .map((day) => (
          <text
            key={day.date}
            x={
              days.length < 2
                ? CHART.width / 2
                : (days.indexOf(day) / (days.length - 1)) * CHART.width
            }
            y={CHART.height + 23}
            textAnchor={
              days.length < 2
                ? "middle"
                : day === days[0]
                  ? "start"
                  : day === days.at(-1)
                    ? "end"
                    : "middle"
            }
          >
            {dateLabel(day.date, locale)}
          </text>
        ))}
    </g>
  );
}

export function DashboardStackedChart({
  days,
  selectedDate,
  locale,
  c,
}: {
  days: UsageDashboardDay[];
  selectedDate: string;
  locale: string;
  c: Copy;
}) {
  const id = useId();
  const maximum = dashboardAxisMaximum(
    days.map((day) =>
      day.inputTokens === null && day.outputTokens === null
        ? null
        : (day.inputTokens ?? 0) + (day.outputTokens ?? 0),
    ),
  );
  const step = CHART.width / Math.max(1, days.length);
  const barWidth = Math.min(30, step * 0.62);
  const depth = Math.min(5, barWidth * 0.2);
  return (
    <svg
      data-testid="usage-stacked-chart"
      role="img"
      aria-labelledby={id}
      viewBox={`0 0 ${CHART.width + CHART.left + CHART.right} ${CHART.height + CHART.top + CHART.bottom}`}
    >
      <title id={id}>{`${c.stacked}. ${c.barsDescription}`}</title>
      <g transform={`translate(${CHART.left} ${CHART.top})`}>
        <ChartAxis days={days} maximum={maximum} locale={locale} />
        {days.map((day, index) => {
          const x = (index + 0.5) * step - barWidth / 2;
          let offset = 0;
          return (
            <g key={day.date} opacity={selectedDate && selectedDate !== day.date ? 0.64 : 1}>
              <title>{`${day.date}: ${c.input} ${dashboardTokenLabel(day.inputTokens, locale)}, ${c.output} ${dashboardTokenLabel(day.outputTokens, locale)}, ${coverageLabel(day, c)}`}</title>
              {(
                [
                  ["input", day.inputTokens],
                  ["output", day.outputTokens],
                ] as const
              ).map(([kind, value]) => {
                if (value === null || value <= 0) return null;
                const height = (value / maximum) * (CHART.height - depth);
                const y = CHART.height - offset - height;
                offset += height;
                return (
                  <g
                    key={kind}
                    className={`harness-dashboard__bar harness-dashboard__bar--${kind}`}
                  >
                    <rect x={x} y={y} width={barWidth} height={height} />
                    <path
                      className="harness-dashboard__bar-side"
                      d={`M${x + barWidth},${y}l${depth},${-depth}v${height}l${-depth},${depth}Z`}
                    />
                    <path
                      className="harness-dashboard__bar-top"
                      d={`M${x},${y}l${depth},${-depth}h${barWidth}l${-depth},${depth}Z`}
                    />
                  </g>
                );
              })}
              {day.coverage !== "complete" ? (
                <line
                  className="harness-dashboard__missing-mark"
                  x1={x + barWidth / 2}
                  x2={x + barWidth / 2}
                  y1={CHART.height - offset - 8}
                  y2={CHART.height - offset - 2}
                />
              ) : null}
            </g>
          );
        })}
      </g>
    </svg>
  );
}

export function DashboardAreaChart({
  days,
  selectedDate,
  locale,
  c,
}: {
  days: UsageDashboardDay[];
  selectedDate: string;
  locale: string;
  c: Copy;
}) {
  const id = useId();
  const maximum = dashboardAxisMaximum(days.map((day) => day.totalTokens));
  const segments = dashboardAreaSegments(days, CHART.width, CHART.height, maximum);
  const selectedIndex = days.findIndex((day) => day.date === selectedDate);
  const selected = days[selectedIndex];
  const selectedX =
    days.length < 2 ? CHART.width / 2 : (selectedIndex / (days.length - 1)) * CHART.width;
  return (
    <svg
      data-testid="usage-area-chart"
      role="img"
      aria-labelledby={id}
      viewBox={`0 0 ${CHART.width + CHART.left + CHART.right} ${CHART.height + CHART.top + CHART.bottom}`}
    >
      <title id={id}>{`${c.area}. ${c.areaDescription}`}</title>
      <g transform={`translate(${CHART.left} ${CHART.top})`}>
        <ChartAxis days={days} maximum={maximum} locale={locale} />
        {segments.map((points) => {
          const first = points.split(" ")[0]?.split(",")[0];
          const last = points.split(" ").at(-1)?.split(",")[0];
          if (first === undefined || last === undefined) return null;
          return (
            <g key={points}>
              <polygon
                className="harness-dashboard__area-fill"
                points={`${first},${CHART.height} ${points} ${last},${CHART.height}`}
              />
              <polyline className="harness-dashboard__area-line" points={points} />
              {!points.includes(" ") ? (
                <circle
                  className="harness-dashboard__area-point"
                  cx={first}
                  cy={points.split(",")[1]}
                  r={2.5}
                />
              ) : null}
            </g>
          );
        })}
        {selected && selected.totalTokens !== null ? (
          <g>
            <line
              className="harness-dashboard__crosshair"
              x1={selectedX}
              x2={selectedX}
              y1={0}
              y2={CHART.height}
            />
            <circle
              className="harness-dashboard__area-point"
              cx={selectedX}
              cy={CHART.height - (selected.totalTokens / maximum) * CHART.height}
              r={3.5}
            />
          </g>
        ) : null}
      </g>
    </svg>
  );
}

function DashboardUsageComposition({
  totals,
  locale,
  c,
}: {
  totals: UsageDashboardView["totals"];
  locale: "zh-CN" | "en";
  c: Copy;
}) {
  const id = useId();
  const { inputTokens, outputTokens } = totals;
  const reported = inputTokens !== null && outputTokens !== null;
  const sum = reported ? inputTokens + outputTokens : 0;
  const inputShare = reported && sum > 0 ? inputTokens / sum : null;
  const outputShare = reported && sum > 0 ? outputTokens / sum : null;
  const percentage = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const label = (value: number | null, share: number | null) =>
    `${dashboardTokenLabel(value, locale)}${share === null ? "" : ` (${percentage.format(share)})`}`;
  const inputLabel = label(inputTokens, inputShare);
  const outputLabel = label(outputTokens, outputShare);
  return (
    <figure className="harness-dashboard__composition">
      <figcaption>{c.composition}</figcaption>
      <dl>
        <div>
          <dt>
            <i data-series="input" aria-hidden="true" />
            {c.input}
          </dt>
          <dd>{inputLabel}</dd>
        </div>
        <div>
          <dt>
            <i data-series="output" aria-hidden="true" />
            {c.output}
          </dt>
          <dd>{outputLabel}</dd>
        </div>
      </dl>
      <svg
        data-testid="usage-composition-chart"
        viewBox="0 0 100 8"
        preserveAspectRatio="none"
        role="img"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-note`}
      >
        <title
          id={`${id}-title`}
        >{`${c.composition}: ${c.input} ${inputLabel}; ${c.output} ${outputLabel}`}</title>
        <rect className="harness-dashboard__composition-track" width={100} height={8} />
        {inputShare !== null && inputShare > 0 ? (
          <rect data-series="input" width={inputShare * 100} height={8} />
        ) : null}
        {outputShare !== null && outputShare > 0 ? (
          <rect
            data-series="output"
            x={(inputShare ?? 0) * 100}
            width={outputShare * 100}
            height={8}
          />
        ) : null}
      </svg>
      <p id={`${id}-note`}>{reported ? c.compositionNote : c.compositionUnknown}</p>
    </figure>
  );
}

export function DashboardData({
  data,
  locale,
}: {
  data: UsageDashboardView;
  locale: "zh-CN" | "en";
}) {
  const c = copy[locale];
  const [pickedDate, setPickedDate] = useState("");
  const [page, setPage] = useState(0);
  const selected = data.daily.find((day) => day.date === pickedDate) ?? data.daily.at(-1);
  const selectedDate = selected?.date ?? "";
  const pages = Math.max(1, Math.ceil(data.daily.length / DASHBOARD_PAGE_SIZE));
  const actualPage = Math.min(page, pages - 1);
  const rows = data.daily
    .slice()
    .reverse()
    .slice(actualPage * DASHBOARD_PAGE_SIZE, (actualPage + 1) * DASHBOARD_PAGE_SIZE);
  const number = (value: number | null) => dashboardTokenLabel(value, locale);
  return (
    <>
      <dl className="harness-dashboard__metrics">
        <div>
          <dt>{c.allTime}</dt>
          <dd data-testid="usage-all-time">{number(data.allTimeTotals.totalTokens)}</dd>
          <small>{c.allTimeNote}</small>
        </div>
        <div>
          <dt>{c.range}</dt>
          <dd data-testid="usage-range-total">{number(data.totals.totalTokens)}</dd>
          <small>
            <ReportCount data={data.totals} c={c} />
          </small>
        </div>
        <div>
          <dt>{c.peak}</dt>
          <dd className="harness-dashboard__metric-date" data-testid="usage-peak">
            {data.peakDay ? dateLabel(data.peakDay.date, locale) : "—"}
          </dd>
          <small>
            {data.peakDay ? `${number(data.peakDay.totalTokens)} ${c.tokens}` : c.noPeak}
          </small>
        </div>
        <div>
          <dt>{c.latest}</dt>
          <dd className="harness-dashboard__metric-date" data-testid="usage-latest">
            {timeLabel(data.latestAt, locale, data.range.timeZone)}
          </dd>
          <small>{data.latestAt ? data.range.timeZone : c.noRequest}</small>
        </div>
      </dl>
      <div className="harness-dashboard__range-caption">
        <span>
          {dateLabel(data.range.from, locale, true)} – {dateLabel(data.range.to, locale, true)}
        </span>
        <span>
          {data.range.timeZone} · {c.rangeInclusive}
        </span>
      </div>
      {data.totals.requestCount === 0 ? (
        <p className="harness-dashboard__notice" data-testid="usage-empty">
          {c.empty}
        </p>
      ) : null}
      <div className="harness-dashboard__charts">
        <section className="harness-dashboard__chart" aria-label={c.stacked}>
          <header>
            <h2>{c.stacked}</h2>
            <div className="harness-dashboard__legend">
              <span>
                <i data-series="input" />
                {c.input}
              </span>
              <span>
                <i data-series="output" />
                {c.output}
              </span>
            </div>
          </header>
          <DashboardStackedChart
            days={data.daily}
            selectedDate={selectedDate}
            locale={locale}
            c={c}
          />
        </section>
        <section className="harness-dashboard__chart" aria-label={c.area}>
          <header>
            <h2>{c.area}</h2>
            <span>{c.tokens}</span>
          </header>
          <DashboardAreaChart days={data.daily} selectedDate={selectedDate} locale={locale} c={c} />
        </section>
      </div>
      <div className="harness-dashboard__inspector">
        <label>
          {c.inspected}
          <select
            aria-label={c.selectDay}
            value={selectedDate}
            onChange={(event) => setPickedDate(event.target.value)}
            disabled={!data.daily.length}
          >
            {data.daily.map((day) => (
              <option key={day.date} value={day.date}>
                {dateLabel(day.date, locale, true)}
              </option>
            ))}
          </select>
        </label>
        {selected ? (
          <p>
            <strong>
              {c.total} {number(selected.totalTokens)}
            </strong>
            <span>
              {c.input} {number(selected.inputTokens)}
            </span>
            <span>
              {c.output} {number(selected.outputTokens)}
            </span>
            <span>{coverageLabel(selected, c)}</span>
          </p>
        ) : null}
      </div>
      <section className="harness-dashboard__details" aria-labelledby="usage-daily-heading">
        <header>
          <h2 id="usage-daily-heading">{c.detail}</h2>
          <span>
            {data.daily.length} {c.measuredDays}
          </span>
        </header>
        <DashboardUsageComposition totals={data.totals} locale={locale} c={c} />
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to scroll the full-width data table. */}
        <section className="harness-dashboard__table-scroll" tabIndex={0} aria-label={c.detail}>
          <table data-testid="usage-daily-table">
            <caption className="visually-hidden">
              {c.detail}. {c.subset} {c.missing}
            </caption>
            <thead>
              <tr>
                {[
                  c.date,
                  c.input,
                  c.output,
                  c.cacheRead,
                  c.cacheWrite,
                  c.total,
                  c.requestHeading,
                  c.coverage,
                ].map((label) => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((day) => (
                <tr key={day.date} data-selected={day.date === selectedDate || undefined}>
                  <th scope="row">
                    <button
                      type="button"
                      onClick={() => setPickedDate(day.date)}
                      aria-pressed={day.date === selectedDate}
                    >
                      {dateLabel(day.date, locale)}
                    </button>
                  </th>
                  <td>{number(day.inputTokens)}</td>
                  <td>{number(day.outputTokens)}</td>
                  <td>{number(day.cachedInputTokens)}</td>
                  <td>{number(day.cacheCreationInputTokens)}</td>
                  <td>{number(day.totalTokens)}</td>
                  <td
                    title={`${day.reportedCount} ${c.reported}; ${day.unknownCount} ${c.unknown}; ${day.partialCount} ${c.partial}; ${day.failedCount} ${c.failed}`}
                  >
                    {day.requestCount}
                  </td>
                  <td>{coverageLabel(day, c)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length ? <p className="harness-dashboard__notice">{c.emptyTable}</p> : null}
        </section>
        <footer>
          <span>{c.missing}</span>
          <nav aria-label={c.detail}>
            <button
              type="button"
              disabled={actualPage === 0}
              aria-label={c.previous}
              title={c.previous}
              onClick={() => setPage(actualPage - 1)}
            >
              <ChevronLeft size={16} />
            </button>
            <span>
              {actualPage + 1} / {pages}
            </span>
            <button
              type="button"
              disabled={actualPage >= pages - 1}
              aria-label={c.next}
              title={c.next}
              onClick={() => setPage(actualPage + 1)}
            >
              <ChevronRight size={16} />
            </button>
          </nav>
        </footer>
      </section>
      <aside className="harness-dashboard__coverage" aria-label={c.coverage}>
        <p>
          {c.subset} {c.retention}
        </p>
        <p>
          {c.ledger} {timeLabel(data.coverage.ledgerStartedAt, locale, data.range.timeZone)}.
        </p>
        {data.coverage.legacyUndatedRequestCount > 0 ||
        data.coverage.legacyUndatedSessionCount > 0 ? (
          <p>
            {c.legacy} ({data.coverage.legacyUndatedSessionCount} /{" "}
            {data.coverage.legacyUndatedRequestCount} {c.requests})
          </p>
        ) : null}
        {data.coverage.legacyInvalidSessionCount > 0 ? (
          <p className="harness-dashboard__coverage-warning">
            {data.coverage.legacyInvalidSessionCount} {c.invalidLegacy}
          </p>
        ) : null}
      </aside>
    </>
  );
}

export default function HarnessDashboard({
  onOpenChangelog,
  motionAllowed = false,
  initialView = "usage",
  onOpenConversation,
}: {
  onOpenChangelog?: () => void;
  motionAllowed?: boolean;
  initialView?: "usage" | "scheduler";
  onOpenConversation?: (sessionId: string) => Promise<boolean>;
}) {
  const locale = useLocale();
  const c = copy[locale];
  const initial = useMemo(() => dashboardPresetRange(7), []);
  const [range, setRange] = useState<Range>(initial);
  const [custom, setCustom] = useState<Range>(initial);
  const [preset, setPreset] = useState<Preset>(7);
  const [data, setData] = useState<UsageDashboardView | null>(null);
  const [loading, setLoading] = useState(initialView === "usage");
  const [error, setError] = useState(false);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [view, setView] = useState(initialView);
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const controllerRef = useRef<DashboardUsageRefreshController<
    UsageDashboardInput,
    UsageDashboardView
  > | null>(null);
  const ensureController = useCallback(() => {
    controllerRef.current ??= new DashboardUsageRefreshController({
      load: (input) => window.mingshen.getUsageDashboard(input),
      onStart: (request) => {
        if (!request.silent) {
          setLoading(true);
          setError(false);
        }
      },
      onSuccess: (value) => {
        setData(value);
        setError(false);
        setUpdatedAt(new Date().toISOString());
      },
      onError: () => setError(true),
      onIdle: () => setLoading(false),
      isHidden: () => document.hidden,
    });
    return controllerRef.current;
  }, []);
  const inputForRange = useCallback(
    (value: Range): UsageDashboardInput => ({
      ...value,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
    [],
  );
  const loadUsage = useCallback(
    (value: Range, silent: boolean) => {
      ensureController().load(inputForRange(value), { silent });
    },
    [ensureController, inputForRange],
  );
  useEffect(() => setView(initialView), [initialView]);
  useEffect(() => {
    if (view !== "usage") return;
    const controller = ensureController();
    const refreshAfterTerminalRun = (event: Parameters<typeof dashboardUsageRefreshEvent>[0]) => {
      if (dashboardUsageRefreshEvent(event))
        controller.schedule(() => inputForRange(rangeRef.current));
    };
    const handleVisibility = () => controller.visibilityChanged();
    const unsubscribe = window.mingshen.onRuntimeEvent(refreshAfterTerminalRun);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", handleVisibility);
      controller.cancelScheduled();
    };
  }, [ensureController, inputForRange, view]);
  useEffect(() => {
    if (view !== "usage") {
      setLoading(false);
      return;
    }
    loadUsage(range, false);
  }, [loadUsage, range, view]);
  useEffect(
    () => () => {
      controllerRef.current?.dispose();
      controllerRef.current = null;
    },
    [],
  );
  const choosePreset = (value: Preset) => {
    setPreset(value);
    setRangeError(null);
    if (value !== "custom") {
      const next = dashboardPresetRange(value);
      setRange(next);
      setCustom(next);
    }
  };
  if (view === "scheduler") {
    return (
      <Suspense
        fallback={
          <p className="scheduler-loading" role="status" data-testid="dashboard-scheduler-loading">
            {c.schedulerLoading}
          </p>
        }
      >
        <TaskSchedulerPanel
          onBack={() => setView("usage")}
          onOpenConversation={onOpenConversation}
        />
      </Suspense>
    );
  }
  return (
    <main
      className="harness-dashboard"
      data-testid="harness-dashboard"
      data-motion={motionAllowed ? "allowed" : "off"}
      aria-busy={loading}
    >
      <header className="harness-dashboard__header">
        <div>
          <h1>
            Mingshen <span>{c.title}</span>
          </h1>
          <p>{c.subtitle}</p>
        </div>
        <div className="harness-dashboard__header-actions">
          <button
            type="button"
            data-testid="dashboard-open-scheduler"
            onClick={() => setView("scheduler")}
          >
            <Workflow size={15} />
            <span>{c.scheduler}</span>
          </button>
          {onOpenChangelog ? (
            <button type="button" onClick={onOpenChangelog}>
              {c.changelog}
            </button>
          ) : null}
          <button
            type="button"
            title={c.refreshHint}
            aria-label={c.refresh}
            disabled={loading}
            onClick={() => loadUsage(rangeRef.current, false)}
          >
            <RefreshCw size={15} />
            <span>{c.refresh}</span>
          </button>
        </div>
        <div className="harness-dashboard__desk" aria-hidden="true">
          <img
            className="harness-dashboard__desk-day"
            src={deskLight}
            alt=""
            width={680}
            height={517}
            decoding="async"
          />
          <img
            className="harness-dashboard__desk-night"
            src={deskDark}
            alt=""
            width={680}
            height={517}
            decoding="async"
          />
        </div>
      </header>
      <div className="harness-dashboard__toolbar">
        <fieldset className="harness-dashboard__presets" aria-label={c.range}>
          {([7, 30, "custom"] as const).map((value) => (
            <button
              key={value}
              type="button"
              data-dashboard-range={value}
              aria-pressed={preset === value}
              onClick={() => choosePreset(value)}
            >
              {value === 7 ? c.days7 : value === 30 ? c.days30 : c.custom}
            </button>
          ))}
        </fieldset>
        {updatedAt ? (
          <small>
            {c.fresh} {timeLabel(updatedAt, locale)}
          </small>
        ) : null}
      </div>
      {preset === "custom" ? (
        <form
          className="harness-dashboard__custom"
          onSubmit={(event) => {
            event.preventDefault();
            const problem = dashboardRangeProblem(custom.from, custom.to);
            if (problem) {
              setRangeError(
                problem === "date"
                  ? c.invalidDate
                  : problem === "order"
                    ? c.invalidOrder
                    : c.invalidLimit,
              );
              return;
            }
            setRangeError(null);
            setRange({ ...custom });
          }}
        >
          <label>
            {c.from}
            <input
              type="date"
              required
              value={custom.from}
              max={custom.to || undefined}
              onChange={(event) => setCustom((value) => ({ ...value, from: event.target.value }))}
            />
          </label>
          <label>
            {c.to}
            <input
              type="date"
              required
              value={custom.to}
              min={custom.from || undefined}
              onChange={(event) => setCustom((value) => ({ ...value, to: event.target.value }))}
            />
          </label>
          <button type="submit">{c.apply}</button>
          {rangeError ? <p role="alert">{rangeError}</p> : null}
        </form>
      ) : null}
      {error ? (
        <div className="harness-dashboard__error" data-testid="usage-error" role="alert">
          <p>{data ? c.refreshFailedOld : c.error}</p>
          <button type="button" onClick={() => loadUsage(rangeRef.current, false)}>
            {c.retry}
          </button>
        </div>
      ) : null}
      {loading ? (
        <p className="harness-dashboard__loading" data-testid="usage-loading" role="status">
          {data ? c.loadingOld : c.loading}
        </p>
      ) : null}
      {data ? (
        <DashboardData
          data={data}
          locale={locale}
          key={`${data.range.from}:${data.range.to}:${data.range.timeZone}`}
        />
      ) : !error ? (
        <div className="harness-dashboard__skeleton" aria-hidden="true">
          <div />
          <div />
          <div />
        </div>
      ) : null}
    </main>
  );
}
