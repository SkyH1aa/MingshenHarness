import { describe, expect, it } from "vitest";
import type { ContextUsageView } from "../../../shared/domain";
import { contextUsageFromSnapshot, latestContextUsage } from "./context-usage";

const current: ContextUsageView = {
  sessionId: "session-a",
  runId: "run-a",
  state: "compacting",
  providerId: "provider-a",
  modelId: "model-a",
  usedTokens: 100,
  contextWindow: 1000,
  source: "estimate",
  lastCompactedAt: null,
  error: null,
  updatedAt: "2026-11-30T01:00:01.000Z",
};

describe("context usage ordering", () => {
  it("rejects older events and accepts later progress for the same session", () => {
    const older = { ...current, state: "ready" as const, updatedAt: "2026-11-30T01:00:00.000Z" };
    const newer = { ...current, state: "ready" as const, updatedAt: "2026-11-30T01:00:02.000Z" };
    expect(latestContextUsage(current, older)).toBe(current);
    expect(latestContextUsage(current, newer)).toBe(newer);
  });

  it("accepts same-time updates that carry additional progress", () => {
    const next = { ...current, lastCompactedAt: "2026-11-30T01:00:00.500Z" };
    expect(latestContextUsage(current, next)).toBe(next);
  });

  it("does not compare timestamps across sessions", () => {
    const other = { ...current, sessionId: "session-b", updatedAt: "2026-11-29T00:00:00.000Z" };
    expect(latestContextUsage(current, other)).toBe(other);
    expect(latestContextUsage(null, other)).toBe(other);
  });

  it("does not discard a valid timestamp for an invalid one", () => {
    const invalid = { ...current, updatedAt: "invalid" };
    expect(latestContextUsage(current, invalid)).toBe(current);
    expect(latestContextUsage(invalid, current)).toBe(current);
    expect(latestContextUsage(invalid, { ...invalid, state: "failed" })).toMatchObject({
      state: "failed",
    });
  });

  it("retains a same-session context on an empty snapshot but clears it on session change", () => {
    expect(contextUsageFromSnapshot(current, null, false)).toBe(current);
    expect(contextUsageFromSnapshot(current, null, true)).toBeNull();
    const other = { ...current, sessionId: "session-b" };
    expect(contextUsageFromSnapshot(current, other, true)).toBe(other);
  });
});
