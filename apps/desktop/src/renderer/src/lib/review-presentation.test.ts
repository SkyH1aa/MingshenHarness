import { afterEach, describe, expect, it, vi } from "vitest";
import type { FileDiff } from "../../../shared/domain";
import { prepareReviewDiff } from "./review-diff";
import { presentReviewDiff, ReviewPresentationCache } from "./review-presentation";

const diff: FileDiff = {
  truncated: false,
  lines: [
    { type: "context", oldLine: 1, newLine: 1, text: "alpha" },
    { type: "removed", oldLine: 2, newLine: null, text: "before" },
    { type: "added", oldLine: null, newLine: 2, text: "after" },
    { type: "context", oldLine: 99, newLine: 99, text: "last" },
  ],
};

describe("review diff presentation", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("indexes separated hunks and preserves the exact copy and line selection data", async () => {
    const view = await presentReviewDiff(diff, new AbortController().signal);
    expect(view.hunks.map((h) => h.index)).toEqual([0, 3]);
    expect(view.copyText).toBe(" alpha\n-before\n+after\n last");
    expect(view.columns).toBe(6);
  });
  it("bounds cached entries by both size and recency", () => {
    const cache = new ReviewPresentationCache();
    const view = prepareReviewDiff(diff);
    for (let index = 0; index < 12; index++) cache.add(String(index), view);
    cache.get("0");
    cache.add("next", view);
    expect(cache.get("1")).toBeUndefined();
    expect(cache.get("0")).toBe(view);
    cache.add("giant", { ...view, copyText: "x".repeat(2_000_001) });
    expect(cache.get("giant")).toBeUndefined();
    cache.add("large", { ...view, copyText: "x".repeat(2_000_000) });
    expect(cache.get("0")).toBeUndefined();
  });
  it("moves long diffs to a worker and discards late results after selection changes", async () => {
    let instance: Worker | undefined;
    const terminate = vi.fn();
    const postMessage = vi.fn();
    class TestWorker {
      postMessage = postMessage;
      terminate = terminate;
      constructor() {
        instance = this as unknown as Worker;
      }
    }
    vi.stubGlobal("Worker", TestWorker);
    const controller = new AbortController();
    const large = { ...diff, lines: Array.from({ length: 1000 }, () => diff.lines).flat() };
    const result = presentReviewDiff(large, controller.signal);
    expect(postMessage).toHaveBeenCalledWith(large);
    controller.abort();
    instance?.onmessage?.call(
      instance,
      new MessageEvent("message", { data: prepareReviewDiff(diff) }),
    );
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(terminate).toHaveBeenCalled();
  });
});
