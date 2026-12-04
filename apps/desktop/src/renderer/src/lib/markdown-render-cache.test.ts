import { describe, expect, it, vi } from "vitest";
import { MarkdownRenderCache } from "./markdown-render-cache";

describe("bounded Markdown rendering cache", () => {
  it("reuses sanitized output without parsing and separates document navigation", () => {
    const cache = new MarkdownRenderCache();
    const generate = vi.fn(() => "<p>safe</p>");
    expect(cache.render("text", "message", generate)).toBe("<p>safe</p>");
    expect(cache.render("text", "message", generate)).toBe("<p>safe</p>");
    cache.render("text", "document", generate);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(cache.snapshot()).toMatchObject({ hits: 1, misses: 2, entries: 2, hitRate: 1 / 3 });
    expect(JSON.stringify(cache.snapshot())).not.toContain("<p>safe</p>");
  });

  it("evicts the least recently used entry at the count limit", () => {
    const cache = new MarkdownRenderCache(1_000, 2);
    const generate = vi.fn(() => "html");
    for (const source of ["a", "b", "a", "c", "b"]) cache.render(source, "message", generate);
    expect(generate).toHaveBeenCalledTimes(4);
    expect(cache.snapshot()).toMatchObject({ hits: 1, misses: 4, entries: 2, evictions: 2 });
  });

  it("bounds UTF-16 source plus output bytes and bypasses oversized entries", () => {
    const cache = new MarkdownRenderCache(100, 100, 60);
    for (let index = 0; index < 50; index++) {
      cache.render(String(index), "m", () => "x".repeat(20));
      expect(cache.snapshot().retainedTextBytes).toBeLessThanOrEqual(100);
    }
    const before = cache.snapshot();
    cache.render("long source", "m", () => "x".repeat(100));
    expect(cache.snapshot()).toMatchObject({
      retainedTextBytes: before.retainedTextBytes,
      entries: before.entries,
      oversized: 1,
    });
  });

  it("does not cache rendering failures", () => {
    const cache = new MarkdownRenderCache();
    expect(() =>
      cache.render("text", "m", () => {
        throw new Error("parse failed");
      }),
    ).toThrow();
    expect(cache.render("text", "m", () => "clean")).toBe("clean");
    expect(cache.snapshot()).toMatchObject({ hits: 0, misses: 2, entries: 1 });
  });
});
