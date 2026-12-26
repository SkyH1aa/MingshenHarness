import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { FileChange } from "../../../shared/domain";
import { fileChangeCountSummary, formatByteSize } from "../../../shared/file-change-counts";
import { combineFileChangeCounts, fileChangeActivityDetail } from "../lib/file-change-counts";

vi.mock("../i18n/index", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../i18n/index")>();
  return { ...actual, useLocale: actual.getLocale };
});

vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined });
vi.stubGlobal("document", { documentElement: { lang: "zh-CN" } });
const { FileChangeCounts } = await import("./FileChangeCounts");
const { setLocale } = await import("../i18n/index");

afterAll(() => vi.unstubAllGlobals());

describe("file change counts", () => {
  it("keeps incomplete counts when the same file receives later complete changes", () => {
    const first = { additions: 0, deletions: 0, countsIncomplete: true };
    const later = { additions: 3, deletions: 2 };
    expect(combineFileChangeCounts(first, later)).toEqual({
      additions: 3,
      deletions: 2,
      countsIncomplete: true,
    });
    expect(combineFileChangeCounts(later, first)).toEqual({
      additions: 3,
      deletions: 2,
      countsIncomplete: true,
    });
    expect(combineFileChangeCounts(undefined, later)).toEqual(later);
  });

  it("shows complete numbers and never presents incomplete counts as exact", () => {
    for (const classPrefix of ["activity-row", "activity-diff", "run-summary"] as const) {
      setLocale("zh-CN");
      const incomplete = renderToStaticMarkup(
        createElement(FileChangeCounts, {
          additions: 0,
          deletions: 0,
          countsIncomplete: true,
          classPrefix,
        }),
      );
      expect(incomplete).toContain("行数未完整统计");
      expect(incomplete).not.toMatch(/\+0|-0/);
      const complete = renderToStaticMarkup(
        createElement(FileChangeCounts, { additions: 1234, deletions: 2, classPrefix }),
      );
      expect(complete).toContain("+1,234");
      expect(complete).toContain("-2");
    }
    setLocale("en");
    expect(
      renderToStaticMarkup(
        createElement(FileChangeCounts, {
          additions: 0,
          deletions: 0,
          countsIncomplete: true,
          classPrefix: "run-summary",
        }),
      ),
    ).toContain("Line counts incomplete");
    setLocale("zh-CN");
  });

  it("removes an inaccurate leading count from incomplete activity details", () => {
    const change: FileChange = {
      path: "large.txt",
      changeType: "modified",
      additions: 0,
      deletions: 0,
      countsIncomplete: true,
    };
    expect(fileChangeActivityDetail("+0 -0 · large.txt", change)).toBe("large.txt");
    expect(
      fileChangeActivityDetail("+1 -2 · file.txt", { ...change, countsIncomplete: false }),
    ).toBe("+1 -2 · file.txt");
    expect(fileChangeActivityDetail("A normal detail", change)).toBe("A normal detail");
  });

  it("does not present document changes without line statistics as +0 -0", () => {
    const document: FileChange = {
      path: "雅思写作_竞争与合作_专项练习与答案.docx",
      changeType: "created",
      additions: 0,
      deletions: 0,
    };
    for (const classPrefix of ["activity-row", "activity-diff", "run-summary"] as const) {
      setLocale("zh-CN");
      const markup = renderToStaticMarkup(
        createElement(FileChangeCounts, { ...document, classPrefix }),
      );
      expect(markup).toContain("无行数统计");
      expect(markup).not.toMatch(/\+0|-0/);
    }
    setLocale("en");
    expect(
      renderToStaticMarkup(
        createElement(FileChangeCounts, { ...document, classPrefix: "activity-row" }),
      ),
    ).toContain("Line counts unavailable");
    setLocale("zh-CN");
    expect(fileChangeCountSummary(document)).toBe("");
    expect(fileChangeActivityDetail("+0 -0", document)).toBe("");
    expect(fileChangeActivityDetail("+0 -0 · report.docx", document)).toBe("report.docx");
    expect(fileChangeCountSummary({ additions: 12, deletions: 3 })).toBe("+12 -3");

    const emptyDiff = {
      ...document,
      diff: { lines: [], truncated: false },
    };
    expect(fileChangeCountSummary(emptyDiff)).toBe("");
    expect(fileChangeActivityDetail("+0 -0 · report.docx", emptyDiff)).toBe("report.docx");
    expect(
      renderToStaticMarkup(
        createElement(FileChangeCounts, {
          ...emptyDiff,
          classPrefix: "activity-row",
        }),
      ),
    ).toContain("无行数统计");

    const sizedDocument = { ...document, sizeBytes: 1536 };
    expect(
      renderToStaticMarkup(
        createElement(FileChangeCounts, {
          ...sizedDocument,
          classPrefix: "activity-row",
        }),
      ),
    ).toContain("1.5 KiB");
    expect(fileChangeCountSummary(sizedDocument)).toBe("1.5 KiB");
    expect(formatByteSize(5 * 1024 * 1024)).toBe("5.0 MiB");
  });
});
