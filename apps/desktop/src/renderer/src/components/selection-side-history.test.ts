import { describe, expect, it } from "vitest";
import type { SessionMessagePage } from "../../../shared/session-catalog";
import { sideHistoryAction } from "./selection-side-history";

function page(hasLater: boolean): SessionMessagePage {
  return {
    messages: [],
    firstSeq: 101,
    lastSeq: 200,
    hasEarlier: true,
    hasLater,
    total: 400,
    truncatedMessageIds: [],
  };
}

describe("side chat history", () => {
  it("refreshes the latest page after persisted events", () => {
    expect(sideHistoryAction(null, { seq: 1 })).toBe("refresh");
    expect(sideHistoryAction(page(false), { seq: 201 })).toBe("refresh");
  });

  it("keeps an older page still when new messages arrive", () => {
    expect(sideHistoryAction(page(true), { seq: 201 })).toBe("none");
  });

  it("refreshes an old page when a rewrite changes its sequence range", () => {
    expect(sideHistoryAction(page(true), { seq: 200 })).toBe("rewind");
    expect(sideHistoryAction(page(true), { seq: 15 })).toBe("rewind");
  });
});
