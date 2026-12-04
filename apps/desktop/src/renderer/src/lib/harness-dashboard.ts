import type { UsageDashboardDay } from "../../../shared/usage-dashboard";

const DAY = 86_400_000;
export const DASHBOARD_PAGE_SIZE = 14;

export function dashboardLocalDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function dashboardPresetRange(days: 7 | 30, now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() - days + 1);
  return { from: dashboardLocalDate(start), to: dashboardLocalDate(now) };
}

function calendarTime(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const time = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? time : null;
}

export function dashboardRangeProblem(from: string, to: string): "date" | "order" | "limit" | null {
  const start = calendarTime(from);
  const end = calendarTime(to);
  if (start === null || end === null) return "date";
  if (start > end) return "order";
  return (end - start) / DAY >= 366 ? "limit" : null;
}

export function dashboardTokenLabel(value: number | null, locale: string, compact = false): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat(
    locale,
    compact ? { notation: "compact", maximumFractionDigits: 1 } : { maximumFractionDigits: 0 },
  ).format(value);
}

export function dashboardAxisMaximum(values: readonly (number | null)[]): number {
  const maximum = values.reduce<number>(
    (value, item) => (item === null || !Number.isFinite(item) ? value : Math.max(value, item)),
    0,
  );
  if (!maximum) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(maximum));
  const scaled = maximum / magnitude;
  const rounded = [1, 2, 2.5, 5, 10].find((step) => step >= scaled) ?? 10;
  return rounded * magnitude;
}

/** Missing days split the line; they are never interpolated into measured zeros. */
export function dashboardAreaSegments(
  days: readonly UsageDashboardDay[],
  width: number,
  height: number,
  maximum: number,
): string[] {
  const segments: string[] = [];
  let points: string[] = [];
  const flush = () => {
    if (points.length) segments.push(points.join(" "));
    points = [];
  };
  days.forEach((day, index) => {
    if (day.totalTokens === null || !Number.isFinite(day.totalTokens)) {
      flush();
      return;
    }
    const x = days.length < 2 ? width / 2 : (index / (days.length - 1)) * width;
    points.push(
      `${x.toFixed(2)},${(height - (Math.min(maximum, Math.max(0, day.totalTokens)) / maximum) * height).toFixed(2)}`,
    );
  });
  flush();
  return segments;
}

export function dashboardDateTickIndices(length: number): number[] {
  if (length <= 1) return length ? [0] : [];
  return [
    ...new Set([0, Math.round((length - 1) / 3), Math.round(((length - 1) * 2) / 3), length - 1]),
  ];
}
