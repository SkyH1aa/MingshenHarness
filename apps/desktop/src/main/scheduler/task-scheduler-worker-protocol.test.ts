import { describe, expect, it } from "vitest";
import { schedulerWorkerQuery, schedulerWorkerRunId } from "./task-scheduler-worker-protocol";

describe("scheduler worker protocol", () => {
  it("only forwards bounded public query fields", () => {
    expect(schedulerWorkerQuery(undefined)).toBeUndefined();
    expect(
      schedulerWorkerQuery({
        mode: "team",
        status: "running",
        search: "review",
        cursor: null,
        limit: 999,
        databasePath: "C:\\private.sqlite",
        providerKey: "must-not-cross",
      }),
    ).toEqual({ mode: "team", status: "running", search: "review", cursor: null, limit: 80 });
  });

  it.each([
    null,
    [],
    "all",
    4,
    { search: "x".repeat(201) },
    { cursor: "x".repeat(2049) },
    { search: "a\0b" },
    { limit: 0 },
    { limit: 1.5 },
    { mode: false },
  ])("rejects malformed query %j before transport", (input) =>
    expect(() => schedulerWorkerQuery(input)).toThrow("Invalid scheduler"),
  );

  it("validates run identifiers without accepting arbitrary payloads", () => {
    expect(schedulerWorkerRunId("run-1")).toBe("run-1");
    for (const input of [undefined, null, {}, "", "a\0b", "x".repeat(241)])
      expect(() => schedulerWorkerRunId(input)).toThrow("Invalid scheduler run id");
  });
});
