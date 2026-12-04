import { describe, expect, it, vi } from "vitest";
import type { WorkspaceFileSearchResult } from "../../../shared/project-navigation";
import {
  mergeWorkspaceFileSearchItems,
  WorkspaceFileSearchPages,
} from "./workspace-file-search-pages";

function page(cursor: string | null): WorkspaceFileSearchResult {
  return {
    root: "C:\\workspace",
    items: [],
    nextCursor: cursor,
    hasMore: Boolean(cursor),
    truncated: Boolean(cursor),
    skipped: 0,
  };
}

describe("workspace file search pages", () => {
  it("retains empty-page continuations and retries without advancing a failed cursor", async () => {
    const search = vi
      .fn()
      .mockResolvedValueOnce(page("one"))
      .mockRejectedValueOnce(new Error("temporary"))
      .mockResolvedValueOnce(page(null));
    const pages = new WorkspaceFileSearchPages({ sessionId: "session", query: "query" }, search);
    expect((await pages.load())?.hasMore).toBe(true);
    await expect(pages.load()).rejects.toThrow("temporary");
    expect((await pages.load())?.hasMore).toBe(false);
    expect(search.mock.calls.slice(1).map(([input]) => input.cursor)).toEqual(["one", "one"]);
    expect(await pages.load()).toBeNull();
    expect(search).toHaveBeenCalledTimes(3);
  });

  it("shares the in-flight page and releases a cursor returned after cancellation", async () => {
    let finish: (result: WorkspaceFileSearchResult) => void = () => {};
    const search = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<WorkspaceFileSearchResult>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(page(null));
    const pages = new WorkspaceFileSearchPages({ sessionId: "session", query: "query" }, search);
    const first = pages.load();
    expect(pages.load()).toBe(first);
    const requestId = search.mock.calls[0]?.[0].requestId;
    expect(requestId).toEqual(expect.any(String));
    pages.cancel();
    expect(search).toHaveBeenLastCalledWith({
      sessionId: "session",
      query: "query",
      cursor: requestId,
      cancel: true,
    });
    finish(page("late-cursor"));
    expect(await first).toBeNull();
    expect(search).toHaveBeenLastCalledWith({
      sessionId: "session",
      query: "query",
      cursor: "late-cursor",
      cancel: true,
    });
    expect(await pages.load()).toBeNull();
  });

  it("cancels an active cursor and deduplicates repeated paths without reordering history", async () => {
    const search = vi.fn().mockResolvedValueOnce(page("cursor")).mockResolvedValue(page(null));
    const pages = new WorkspaceFileSearchPages({ sessionId: "session", query: "query" }, search);
    await pages.load();
    pages.cancel();
    expect(search).toHaveBeenLastCalledWith({
      sessionId: "session",
      query: "query",
      cursor: "cursor",
      cancel: true,
    });
    const item = (name: string) => ({ name, path: `C:\\workspace\\${name}`, relativePath: name });
    expect(
      mergeWorkspaceFileSearchItems([item("b")], [item("a"), item("b"), item("a")]).map(
        (entry) => entry.name,
      ),
    ).toEqual(["b", "a"]);
  });
});
