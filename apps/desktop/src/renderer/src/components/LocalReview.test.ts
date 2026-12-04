import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ReviewDetailError,
  ReviewPageNav,
  retainSelectedReviewDetail,
  reviewCountsUnavailable,
  reviewDetailStatusReducer,
} from "./LocalReview";

vi.mock("../i18n", () => ({ useLocale: () => "zh-CN" }));

describe("review pagination", () => {
  it("exposes accessible previous and next actions with full result counts", () => {
    const markup = renderToStaticMarkup(
      createElement(ReviewPageNav, {
        en: false,
        kind: "files",
        offset: 80,
        size: 80,
        total: 185,
        nextOffset: 160,
        onChange: () => undefined,
      }),
    );
    expect(markup).toContain('data-review-pagination="files"');
    expect(markup).toContain('aria-label="文件上一页"');
    expect(markup).toContain('aria-label="文件下一页"');
    expect(markup).toContain("81–160 / 185");
  });
});

describe("review detail recovery", () => {
  it("keeps an error when its file is reselected and starts a new attempt only on retry", () => {
    const initial = { error: null, failedPath: null, attempt: 0 };
    const failed = reviewDetailStatusReducer(initial, {
      type: "failed",
      path: "src/file.ts",
      error: "Detail request failed",
    });
    const sameFile = reviewDetailStatusReducer(failed, { type: "selected", path: "src/file.ts" });
    expect(sameFile).toBe(failed);
    const markup = renderToStaticMarkup(
      createElement(ReviewDetailError, {
        message: sameFile.error as string,
        en: true,
        onRetry: () => undefined,
      }),
    );
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("Detail request failed");
    expect(markup).toContain(">Retry</button>");
    expect(markup).not.toContain("Loading diff");

    const retried = reviewDetailStatusReducer(sameFile, { type: "retry" });
    expect(retried).toEqual({ error: null, failedPath: null, attempt: 1 });
    expect(reviewDetailStatusReducer(retried, { type: "retry" })).toBe(retried);
    const failedAgain = reviewDetailStatusReducer(retried, {
      type: "failed",
      path: "src/file.ts",
      error: "Worker failed",
    });
    expect(reviewDetailStatusReducer(failedAgain, { type: "retry" }).attempt).toBe(2);
    expect(reviewDetailStatusReducer(failedAgain, { type: "selected", path: "other.ts" })).toEqual({
      error: null,
      failedPath: null,
      attempt: 1,
    });
  });
});

describe("review line count availability", () => {
  it("distinguishes an unavailable diff from a legitimate zero-line change", () => {
    const empty = { diff: null, additions: 0, deletions: 0 };
    expect(reviewCountsUnavailable({ ...empty, countsAvailable: false }, [])).toBe(true);
    expect(reviewCountsUnavailable({ ...empty, countsAvailable: true }, [])).toBe(false);
    expect(reviewCountsUnavailable({ ...empty, countsAvailable: true }, ["file warning"])).toBe(
      false,
    );
    expect(reviewCountsUnavailable(empty, ["legacy warning"])).toBe(true);
    expect(reviewCountsUnavailable(empty, [])).toBe(false);
  });

  it("marks a truncated diff unavailable even when partial counts are nonzero", () => {
    expect(
      reviewCountsUnavailable(
        {
          diff: { lines: [], truncated: true },
          additions: 5,
          deletions: 2,
          countsAvailable: false,
        },
        [],
      ),
    ).toBe(true);
  });
});

describe("review detail retention", () => {
  it("retains one diff while preserving versions and counts for evicted comments", () => {
    const file = {
      path: "first.ts",
      absolutePath: "C:/project/first.ts",
      changeType: "modified" as const,
      additions: 1,
      deletions: 0,
      countsAvailable: true,
      diff: {
        lines: [{ type: "added" as const, oldLine: null, newLine: 1, text: "first" }],
        truncated: false,
      },
      version: "first-version",
    };
    const other = { ...file, path: "second.ts", version: "second-version" };
    const [evicted, selected] = retainSelectedReviewDetail([file, other], "second.ts");
    expect(evicted).toMatchObject({
      path: "first.ts",
      diff: null,
      detailPending: true,
      version: "first-version",
      additions: 1,
      countsAvailable: true,
    });
    expect(selected).toBe(other);
    expect(file.diff).not.toBeNull();
  });
});
