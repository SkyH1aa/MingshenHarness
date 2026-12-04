import { describe, expect, it } from "vitest";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { ExecutionSafetyService } from "./execution-safety-service";

describe("execution recovery enforcement", () => {
  it("keeps inspection evidence for the same uncertain effect, but clears it for a new effect", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const guard = new ExecutionSafetyService(repo);
    try {
      guard.begin("s", "run");
      guard.markUncertain("run", "workspace-external-operation");
      guard.completed(
        "s",
        "run",
        "failed",
        "read_file",
        {},
        { output: "failed", isError: true },
        false,
      );
      guard.completed(
        "s",
        "run",
        "not-read",
        "write_file",
        {},
        { output: "ok", isError: false },
        false,
      );
      guard.completed(
        "s",
        "run",
        "write-with-no-effect",
        "office_document",
        {},
        { output: "no modification", isError: false },
        false,
        false,
      );
      guard.completed(
        "s",
        "run",
        "writable-custom-tool",
        "mcp__custom",
        {},
        { output: "no modification", isError: false },
        false,
        false,
      );
      expect(guard.inspectionEvidence("run")).toEqual([]);
      guard.completed(
        "s",
        "run",
        "read-1",
        "read_file",
        { path: "file.txt" },
        { output: "inspected", isError: false },
        false,
      );
      const evidence = guard.inspectionEvidence("run");
      expect(evidence).toEqual(["read-1"]);
      evidence.push("invented");
      expect(guard.inspectionEvidence("run")).toEqual(["read-1"]);
      guard.markUncertain("run", "workspace-external-operation");
      expect(guard.canResolve("run", ["read-1"])).toBe(true);
      expect(guard.canResolve("run", ["read-1", "read-1"])).toBe(false);
      expect(guard.canResolve("run", ["read-1", "invented"])).toBe(false);
      expect(guard.canResolve("other-run", ["read-1"])).toBe(false);
      guard.markUncertain("run", "different-effect");
      expect(guard.inspectionEvidence("run")).toEqual([]);
      expect(guard.canResolve("run", ["read-1"])).toBe(false);
      expect(repo.getSetting("workbench.recovery.s")).toEqual({
        uncertain: ["workspace-external-operation", "different-effect"],
      });
      guard.completed(
        "s",
        "run",
        "read-2",
        "list_files",
        {},
        { output: "inspected again", isError: false },
        false,
      );
      expect(guard.canResolve("run", ["read-2"])).toBe(true);
      guard.resolve("run");
      expect(guard.inspectionEvidence("run")).toEqual([]);
      expect(guard.canResolve("run", ["read-2"])).toBe(false);
      guard.markUncertain("run", "workspace-external-operation");
      expect(guard.inspectionEvidence("run")).toEqual([]);
      expect(guard.inspect("run")?.resolved).toBe(false);
    } finally {
      db.close();
    }
  });

  it("ignores only empty legacy barriers while preserving actual or unrecognized uncertainty", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const guard = new ExecutionSafetyService(repo);
    try {
      for (const [sessionId, barrier] of [
        ["empty", {}],
        ["empty-list", { uncertain: [] }],
      ] as const) {
        repo.setSetting(`workbench.recovery.${sessionId}`, barrier);
        guard.begin(sessionId, sessionId);
        expect(guard.inspect(sessionId)?.resolved).toBe(true);
        expect(guard.before(sessionId, "write_file", {}, true)).toBeNull();
        expect(repo.getSetting(`workbench.recovery.${sessionId}`)).toEqual(barrier);
      }
      repo.setSetting("workbench.recovery.real", { uncertain: ["possibly-written"] });
      guard.begin("real", "real");
      expect(guard.inspect("real")).toMatchObject({
        resolved: false,
        uncertain: ["possibly-written"],
      });
      repo.setSetting("workbench.recovery.unknown", { uncertain: [], futureField: true });
      guard.begin("unknown", "unknown");
      expect(guard.inspect("unknown")?.resolved).toBe(false);
      expect(repo.getSetting("workbench.recovery.unknown")).toEqual({
        uncertain: [],
        futureField: true,
      });
      repo.setSetting("workbench.recovery.checkpoint", { uncertain: [] });
      repo.setSetting("workbench.checkpoint.checkpoint", {
        state: "interrupted",
        uncertainTools: [{ callId: "executing-write", state: "executing" }],
      });
      guard.begin("checkpoint", "checkpoint");
      expect(guard.inspect("checkpoint")).toMatchObject({
        resolved: false,
        uncertain: ["executing-write"],
      });
    } finally {
      db.close();
    }
  });

  it("does not demand recovery for a settled failed or interrupted run", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const guard = new ExecutionSafetyService(repo);
    try {
      for (const state of ["failed", "interrupted"] as const) {
        repo.setSetting(`workbench.checkpoint.${state}`, {
          state,
          uncertainTools: [{ callId: "never-started", state: "pending" }],
        });
        guard.begin(state, state);
        expect(guard.inspect(state)).toMatchObject({ resolved: true, uncertain: [] });
        expect(guard.before(state, "write_file", {}, true)).toBeNull();
        expect(repo.hasSetting(`workbench.recovery.${state}`)).toBe(false);
      }
    } finally {
      db.close();
    }
  });

  it.each(["failed", "interrupted"])(
    "does not suppress a new run's verification command after a settled %s run",
    (state) => {
      const db = openDatabase(":memory:");
      const repo = new Repository(db);
      const guard = new ExecutionSafetyService(repo);
      const args = { command: "npm test" };
      try {
        guard.begin("s", "run");
        guard.completed(
          "s",
          "run",
          "old-verification",
          "run_command",
          args,
          { output: "passed", isError: false },
          true,
        );
        repo.setSetting("workbench.checkpoint.s", { state, uncertainTools: [] });
        guard.finish("run");
        guard.begin("s", "new-run");
        expect(guard.inspect("new-run")?.resolved).toBe(true);
        expect(guard.before("new-run", "run_command", args, true)).toBeNull();
        expect(repo.getSetting("workbench.ledger.s")).toEqual([]);
      } finally {
        db.close();
      }
    },
  );

  it("deduplicates confirmed effects for an explicit resume, while a new turn may repeat them", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const guard = new ExecutionSafetyService(repo);
    const args = { path: "note.md", content: "saved" };
    try {
      guard.begin("s", "old");
      guard.completed(
        "s",
        "old",
        "written",
        "write_file",
        args,
        { output: "ok", isError: false },
        true,
      );
      repo.setSetting("workbench.checkpoint.s", { state: "interrupted", uncertainTools: [] });
      guard.finish("old");
      guard.begin("s", "resume", true);
      expect(guard.inspect("resume")?.resolved).toBe(true);
      expect(guard.before("resume", "write_file", args, true)?.output).toContain("NOT replayed");
      guard.finish("resume");
      guard.begin("s", "new-turn");
      expect(guard.before("new-turn", "write_file", args, true)).toBeNull();
    } finally {
      db.close();
    }
  });

  it("retains protection for malformed recovery records and checkpoints", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const guard = new ExecutionSafetyService(repo);
    try {
      const malformed = [false, 0, "", [], null, { uncertain: [null] }];
      for (const [index, barrier] of malformed.entries()) {
        const sessionId = `malformed-${index}`;
        repo.setSetting(`workbench.recovery.${sessionId}`, barrier);
        guard.begin(sessionId, sessionId);
        expect(guard.inspect(sessionId)?.resolved).toBe(false);
        expect(guard.before(sessionId, "write_file", {}, true)?.isError).toBe(true);
        expect(repo.getSetting(`workbench.recovery.${sessionId}`)).toEqual(barrier);
      }
      db.prepare("insert into app_settings (key, value_json, updated_at) values (?, ?, ?)").run(
        "workbench.recovery.corrupt",
        "{bad json",
        new Date().toISOString(),
      );
      guard.begin("corrupt", "corrupt");
      expect(guard.inspect("corrupt")?.resolved).toBe(false);

      repo.setSetting("workbench.checkpoint.bad-checkpoint", {
        state: "interrupted",
        uncertainTools: [{ callId: "unknown-state", state: "unknown" }],
      });
      guard.begin("bad-checkpoint", "bad-checkpoint");
      expect(guard.inspect("bad-checkpoint")).toMatchObject({
        resolved: false,
        uncertain: ["unrecognized-checkpoint-tools"],
      });
      expect(guard.before("bad-checkpoint", "write_file", {}, true)?.isError).toBe(true);

      guard.markUncertain("malformed-0", "new-uncertain-effect");
      expect(repo.getSetting("workbench.recovery.malformed-0")).toEqual({
        uncertain: ["new-uncertain-effect"],
        unrecognizedPreviousRecord: false,
      });
    } finally {
      db.close();
    }
  });

  it("keeps only distinct bounded successful inspections from the current unresolved run", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const guard = new ExecutionSafetyService(repo);
    const read = (runId: string, callId: string, isError = false) =>
      guard.completed("s", runId, callId, "read_file", {}, { output: "read", isError }, false);
    try {
      guard.begin("s", "run");
      read("run", "before-uncertainty");
      guard.markUncertain("run", "effect");
      expect(guard.inspectionEvidence("run")).toEqual([]);
      read("run", "failed-read", true);
      read("run", " ");
      read("run", "x".repeat(513));
      read("run", "duplicate");
      read("run", "duplicate");
      expect(guard.inspectionEvidence("run")).toEqual(["duplicate"]);
      for (let index = 0; index < 100; index++) read("run", `read-${index}`);
      const evidence = guard.inspectionEvidence("run");
      expect(evidence).toHaveLength(100);
      expect(evidence[0]).toBe("read-0");
      expect(guard.canResolve("run", ["duplicate"])).toBe(false);
      expect(guard.canResolve("run", ["read-99"])).toBe(true);
      expect(guard.canResolve("other-run", ["read-99"])).toBe(false);
    } finally {
      db.close();
    }
  });

  it("deduplicates a confirmed failed command across recovery without calling it a success", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const guard = new ExecutionSafetyService(repo);
    const partialWrite = { command: "write partial.txt; exit 1" };
    const unknownWrite = { command: "write unknown.txt; exit 1" };
    try {
      guard.begin("s", "run");
      guard.completed(
        "s",
        "run",
        "confirmed-failure",
        "run_command",
        partialWrite,
        { output: "partial write, exit code 1", isError: true },
        true,
        false,
      );
      expect(guard.before("run", "run_command", partialWrite, true)).toBeNull();
      guard.completed(
        "s",
        "run",
        "unknown-failure",
        "run_command",
        unknownWrite,
        { output: "command state unknown", isError: true },
        false,
        false,
      );
      expect(repo.getSetting("workbench.ledger.s")).toEqual([
        expect.objectContaining({ callId: "confirmed-failure", isError: true }),
      ]);
      guard.markUncertain("run", "unknown-failure");
      guard.finish("run");
      guard.begin("s", "retry");
      expect(guard.before("retry", "run_command", partialWrite, true)).toMatchObject({
        output: expect.stringContaining("ended with an error. It was NOT replayed"),
        isError: true,
      });
      expect(guard.before("retry", "run_command", unknownWrite, true)).toMatchObject({
        output: expect.stringContaining("RECOVERY_INSPECTION_REQUIRED"),
        isError: true,
      });
    } finally {
      db.close();
    }
  });

  it("uses the latest confirmed result when a command was intentionally retried within a run", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const guard = new ExecutionSafetyService(repo);
    const args = { command: "build" };
    try {
      guard.begin("s", "run");
      guard.completed(
        "s",
        "run",
        "failed",
        "run_command",
        args,
        { output: "fail", isError: true },
        true,
      );
      expect(guard.before("run", "run_command", args, true)).toBeNull();
      guard.completed(
        "s",
        "run",
        "succeeded",
        "run_command",
        args,
        { output: "ok", isError: false },
        true,
      );
      repo.setSetting("workbench.checkpoint.s", {
        state: "interrupted",
        uncertainTools: [{ callId: "other-effect", state: "executing" }],
      });
      guard.finish("run");
      guard.begin("s", "retry");
      expect(guard.before("retry", "run_command", args, true)).toMatchObject({
        output: expect.stringContaining("succeeded was already completed. It was NOT replayed"),
        isError: false,
      });
    } finally {
      db.close();
    }
  });

  it("deduplicates confirmed recovery operations and blocks mutations until real inspection and explicit resolution", () => {
    const db = openDatabase(":memory:"),
      repo = new Repository(db),
      guard = new ExecutionSafetyService(repo);
    try {
      guard.begin("s", "a");
      guard.completed(
        "s",
        "a",
        "confirmed",
        "write_file",
        { path: "x", content: "one" },
        { output: "written", isError: false },
        true,
      );
      expect(guard.before("a", "write_file", { path: "x", content: "one" }, true)).toBeNull();
      repo.setSetting("workbench.checkpoint.s", {
        state: "interrupted",
        uncertainTools: [{ callId: "maybe", state: "executing" }],
      });
      guard.begin("s", "b");
      expect(
        guard.before("b", "write_file", { content: "one", path: "x" }, true)?.output,
      ).toContain("NOT replayed");
      expect(guard.before("b", "run_command", { command: "npm install" }, true)?.output).toContain(
        "RECOVERY_INSPECTION_REQUIRED",
      );
      expect(guard.canResolve("b", ["invented"])).toBe(false);
      guard.completed(
        "s",
        "b",
        "inspection",
        "read_file",
        { path: "x" },
        { output: "one", isError: false },
        false,
      );
      expect(guard.canResolve("b", ["inspection"])).toBe(true);
      repo.setSetting("workbench.checkpoint.s", { state: "running", uncertainTools: [] });
      guard.finish("b");
      guard.begin("s", "retry");
      expect(guard.inspect("retry")?.uncertain).toContain("maybe");
      expect(
        guard.before("retry", "write_file", { path: "x", content: "one" }, true)?.output,
      ).toContain("NOT replayed");
      expect(
        guard.before("retry", "run_command", { command: "npm install" }, true)?.output,
      ).toContain("RECOVERY_INSPECTION_REQUIRED");
      guard.completed(
        "s",
        "retry",
        "inspection-2",
        "list_files",
        {},
        { output: "x", isError: false },
        false,
      );
      expect(guard.canResolve("retry", ["inspection-2"])).toBe(true);
      guard.resolve("retry");
      expect(guard.before("retry", "write_file", { path: "x", content: "two" }, true)).toBeNull();
      guard.resolve("b");
      expect(guard.before("b", "write_file", { path: "x", content: "two" }, true)).toBeNull();
    } finally {
      db.close();
    }
  });
});
