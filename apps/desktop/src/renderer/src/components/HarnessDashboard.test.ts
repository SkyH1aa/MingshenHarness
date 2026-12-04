import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  UsageDashboardDay,
  UsageDashboardTotals,
  UsageDashboardView,
} from "../../../shared/usage-dashboard";
import HarnessDashboard, { DashboardData } from "./HarnessDashboard";

vi.mock("../i18n", () => ({ useLocale: () => "zh-CN" }));

const totals: UsageDashboardTotals = {
  inputTokens: 100,
  outputTokens: 20,
  cachedInputTokens: 60,
  cacheCreationInputTokens: null,
  totalTokens: 120,
  requestCount: 1,
  reportedCount: 1,
  unknownCount: 0,
  partialCount: 0,
  failedCount: 0,
};
const reported: UsageDashboardDay = { ...totals, date: "2026-12-03", coverage: "complete" };
function fixture(): UsageDashboardView {
  return {
    range: { from: "2026-12-01", to: "2026-12-03", timeZone: "Europe/Paris", maxDays: 366 },
    totals: { ...totals },
    allTimeTotals: { ...totals, totalTokens: 1200 },
    daily: [
      {
        ...totals,
        date: "2026-12-01",
        inputTokens: null,
        outputTokens: null,
        cachedInputTokens: null,
        totalTokens: null,
        requestCount: 0,
        reportedCount: 0,
        coverage: "unavailable",
      },
      {
        ...totals,
        date: "2026-12-02",
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationInputTokens: 0,
        totalTokens: 0,
        requestCount: 0,
        reportedCount: 0,
        coverage: "complete",
      },
      reported,
    ],
    peakDay: reported,
    latestAt: "2026-12-03T10:11:12Z",
    allTimeLatestAt: "2026-12-03T10:11:12Z",
    coverage: {
      ledgerStartedAt: "2026-12-02T00:00:00Z",
      legacyUndatedRequestCount: 2,
      legacyUndatedSessionCount: 1,
      legacyInvalidSessionCount: 1,
      legacyIncludedInAllTime: true,
      retainedSessionsOnly: true,
    },
  };
}
function render(data = fixture(), locale: "zh-CN" | "en" = "en") {
  return renderToStaticMarkup(createElement(DashboardData, { data, locale }));
}

describe("Harness dashboard output", () => {
  it("exposes the natural data surface with an honest initial loading state", () => {
    const html = renderToStaticMarkup(
      createElement(HarnessDashboard, { onOpenChangelog: vi.fn() }),
    );
    expect(html).toContain('data-testid="harness-dashboard"');
    expect(html).toContain('data-testid="usage-loading"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('data-dashboard-range="7"');
    expect(html).toContain('data-dashboard-range="30"');
    expect(html).toContain('data-dashboard-range="custom"');
    expect(html).toContain("版本说明");
    expect(html).not.toContain("<canvas");
    expect(html).not.toContain("<video");
    expect(html).not.toContain("usage-all-time");
  });

  it("keeps all-time and range values separate and does not add cached input again", () => {
    const html = render();
    expect(html).toContain('data-testid="usage-all-time">1,200<');
    expect(html).toContain('data-testid="usage-range-total">120<');
    expect(html).toContain("Cache tokens are an input subset and are not added again.");
    expect(html).not.toContain(">180<");
    expect(html).toContain('data-testid="usage-peak">12/3<');
    expect(html).toContain('data-testid="usage-latest">12/3, 11:11 AM<');
  });

  it("renders null and actual zero distinctly in the exact daily table", () => {
    const html = render();
    const table = html.slice(html.indexOf('<table data-testid="usage-daily-table"'));
    expect(table).toContain("<td>100</td><td>20</td><td>60</td><td>—</td><td>120</td>");
    expect(table).toContain("<td>0</td><td>0</td><td>0</td><td>0</td><td>0</td>");
    expect(table).toContain("<td>—</td><td>—</td><td>—</td><td>—</td><td>—</td>");
    expect(html).toContain("Not covered");
    expect(html).toContain("Undated legacy records contribute only to all-time totals");
    expect(html).toContain("1 legacy session accumulators could not be read");
    expect(html).not.toMatch(/(?:NaN|Infinity|undefined)/);
  });

  it("adds the third range visualization from reported components without counting cache twice", () => {
    const html = render();
    const chart = html.slice(
      html.indexOf('<figure class="harness-dashboard__composition"'),
      html.indexOf("</figure>"),
    );
    expect(chart).toContain('data-testid="usage-composition-chart"');
    expect(chart).toContain('role="img"');
    expect(chart).toContain("Input 100 (83.3%); Output 20 (16.7%)");
    expect(chart).toContain("<dd>100 (83.3%)</dd>");
    expect(chart).toContain("<dd>20 (16.7%)</dd>");
    expect(chart).toContain("without adding cache again");
    expect(chart).not.toContain("60");
    expect(chart).not.toContain("1,200");
    expect(chart).toContain('data-series="input" width="83.33333333333334"');
  });

  it("leaves composition shares unfilled when either dimension is unreported", () => {
    for (const values of [
      { inputTokens: null, outputTokens: 20 },
      { inputTokens: 100, outputTokens: null },
      { inputTokens: null, outputTokens: null },
    ]) {
      const data = fixture();
      data.totals = { ...totals, ...values, partialCount: 1 };
      const html = render(data);
      const chart = html.slice(
        html.indexOf('<figure class="harness-dashboard__composition"'),
        html.indexOf("</figure>"),
      );
      expect(chart).toContain("no shares are estimated");
      expect(chart).toContain("—");
      expect(chart).not.toContain("%");
      expect(chart).not.toContain("<rect data-series=");
      expect(chart).not.toMatch(/(?:NaN|Infinity|undefined)/);
    }
  });

  it("keeps confirmed zero composition empty and localizes exact values", () => {
    const data = fixture();
    data.totals = { ...totals, inputTokens: 0, outputTokens: 0, totalTokens: 0 };
    const html = render(data, "zh-CN");
    const chart = html.slice(
      html.indexOf('<figure class="harness-dashboard__composition"'),
      html.indexOf("</figure>"),
    );
    expect(chart).toContain("区间输入 / 输出构成");
    expect(chart.match(/<dd>0<\/dd>/g)).toHaveLength(2);
    expect(chart).not.toContain("%");
    expect(chart).not.toContain("<rect data-series=");
    expect(chart).not.toMatch(/(?:NaN|Infinity|undefined)/);
  });

  it("draws every reported day while paging only the detail rows", () => {
    const data = fixture();
    data.daily = Array.from({ length: 366 }, (_, index) => {
      const date = new Date(Date.UTC(2024, 0, index + 1)).toISOString().slice(0, 10);
      return { ...reported, date };
    });
    const html = render(data);
    expect(
      html.match(/class="harness-dashboard__bar harness-dashboard__bar--input"/g),
    ).toHaveLength(366);
    expect(
      html.match(/class="harness-dashboard__bar harness-dashboard__bar--output"/g),
    ).toHaveLength(366);
    const table = html.slice(
      html.indexOf('<table data-testid="usage-daily-table"'),
      html.indexOf("</table>"),
    );
    expect(table.match(/<th scope="row">/g)).toHaveLength(14);
    expect(html).toContain("1 / 27");
    expect(html).not.toMatch(/(?:NaN|Infinity|undefined)/);
  });

  it("exposes partial coverage and failed requests without hiding unknowns", () => {
    const data = fixture();
    data.totals = { ...totals, partialCount: 1, unknownCount: 2, failedCount: 1 };
    data.daily = [
      { ...reported, coverage: "partial", partialCount: 1, unknownCount: 2, failedCount: 1 },
    ];
    const html = render(data);
    expect(html).toContain("2 unreported");
    expect(html).toContain("1 partial");
    expect(html).toContain("1 failed");
    expect(html).toContain("<td>partial</td>");
    expect(html).toContain("harness-dashboard__missing-mark");
  });

  it("renders the empty range without inventing a peak or request time", () => {
    const data = fixture();
    data.totals = {
      ...totals,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      requestCount: 0,
      reportedCount: 0,
    };
    data.daily = [];
    data.peakDay = null;
    data.latestAt = null;
    const html = render(data, "zh-CN");
    expect(html).toContain('data-testid="usage-empty"');
    expect(html).toContain('data-testid="usage-range-total">0<');
    expect(html).toContain('data-testid="usage-peak">—<');
    expect(html).toContain('data-testid="usage-latest">—<');
    expect(html).toContain("没有日期明细");
    expect(html).not.toMatch(/(?:NaN|Infinity|undefined)/);
  });
});
