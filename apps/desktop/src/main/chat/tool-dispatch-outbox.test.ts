import { describe, expect, it } from "vitest";
import type { SessionMessage } from "../../shared/domain";
import type { ToolOutcome } from "../../shared/tool-outcome";
import type { ExecutionCheckpoint } from "../../shared/workbench";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { closeInterruptedTurn, repairInterruptedStep, saveAgentPosition } from "./dsh/session";

function fixture() {
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  const session = repository.insertSession({
    title: "Dispatch fixture",
    providerId: null,
    modelId: null,
    agentProfileId: "primary",
    workspacePath: null,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "full_access",
    executionMode: "host",
    patchOnly: false,
  });
  const call = (callId: string, name = "write_file"): SessionMessage =>
    repository.runInSavepoint(() => {
      const message = repository.appendMessage({
        sessionId: session.id,
        role: "assistant",
        parts: [{ type: "tool_call", callId, name, arguments: "{}", status: "pending" }],
      });
      repository.toolDispatch.enqueue(message, "run");
      return message;
    });
  return { database, repository, session, call };
}

const confirmed: ToolOutcome = {
  output: "written",
  isError: false,
  status: "success",
  effect: "confirmed",
  retryable: false,
  codes: [],
  validation: { status: "validated", source: "builtin" },
  evidence: [],
};

describe("durable tool dispatch", () => {
  it("closes missing pairs in order without replaying a started write or clearing its inspection barrier", () => {
    const f = fixture();
    try {
      f.call("started");
      f.call("queued");
      f.repository.toolDispatch.dispatch(f.session.id, "run", "started", false);
      const checkpoint = {
        runId: "run",
        uncertainTools: [
          { callId: "started", name: "write_file", state: "executing" },
          { callId: "queued", name: "write_file", state: "pending" },
        ],
      } as ExecutionCheckpoint;
      repairInterruptedStep(f.repository, f.session.id, checkpoint);
      repairInterruptedStep(f.repository, f.session.id, checkpoint);
      const results = f.repository
        .getMessages(f.session.id)
        .filter((message) => message.role === "tool");
      expect(results).toHaveLength(2);
      expect(results[0]?.parts[0]).toMatchObject({
        callId: "started",
        outcome: { effect: "uncertain", retryable: false, codes: ["INTERRUPTED_OUTCOME_UNKNOWN"] },
      });
      expect(results[1]?.parts[0]).toMatchObject({
        callId: "queued",
        outcome: { effect: "none", codes: ["TOOL_NOT_DISPATCHED"] },
      });
      expect(checkpoint.uncertainTools.map((tool) => tool.callId)).toEqual(["started"]);
    } finally {
      f.database.close();
    }
  });
  it("atomically closes a crashed turn once and skips protected live owners", () => {
    const f = fixture();
    const sessionId = f.session.id;
    const key = `workbench.checkpoint.${sessionId}`;
    const checkpoint: ExecutionCheckpoint = {
      runId: "run",
      state: "running",
      updatedAt: new Date().toISOString(),
      lastSafeTool: null,
      lastSafeCallId: null,
      completedTools: 0,
      uncertainTools: [],
    };
    try {
      const position = {
        engine: "dsh",
        modelId: "m",
        step: 1,
        attempt: 1,
        phase: "request",
      } as const;
      saveAgentPosition(f.repository, sessionId, checkpoint, position);
      f.call("unknown");
      f.call("never-started");
      f.repository.toolDispatch.dispatch(sessionId, "run", "unknown", false);
      f.repository.recoverInterruptedRuns(new Set([sessionId]));
      expect(f.repository.getSetting(key)).toMatchObject({ state: "running", agentLoop: position });
      expect(f.repository.getMessages(sessionId)).toHaveLength(2);
      f.repository.recoverInterruptedRuns();
      f.repository.recoverInterruptedRuns();
      expect(f.repository.getSetting(key)).toMatchObject({
        state: "interrupted",
        agentLoop: { phase: "turn/end", reason: "interrupted" },
        uncertainTools: [{ callId: "unknown", state: "executing" }],
      });
      expect(f.repository.getMessages(sessionId)).toHaveLength(4);
      expect(f.repository.listTrajectory(sessionId, "run").map((e) => e.type)).toEqual([
        "dsh/request",
        "dsh/tool/result",
        "dsh/tool/result",
        "dsh/step/end",
        "dsh/turn/end",
      ]);
    } finally {
      f.database.close();
    }
  });
  it("rolls the entire recovery back on a journal failure, then preserves a hook barrier on retry", () => {
    const f = fixture();
    try {
      const checkpoint: ExecutionCheckpoint = {
        runId: "run",
        state: "running",
        updatedAt: new Date().toISOString(),
        lastSafeTool: null,
        lastSafeCallId: null,
        completedTools: 0,
        uncertainTools: [{ callId: "hook", name: "read_file", state: "pending" }],
        agentLoop: { engine: "dsh", modelId: "m", step: 1, attempt: 1, phase: "tools" },
      };
      f.call("hook", "read_file");
      f.repository.toolDispatch.hookStarted(f.session.id, "run", "hook");
      const append = f.repository.appendTrajectoryEvent.bind(f.repository);
      f.repository.appendTrajectoryEvent = (event) => {
        if (event.type === "dsh/turn/end") throw new Error("journal full");
        return append(event);
      };
      expect(() => closeInterruptedTurn(f.repository, f.session.id, checkpoint)).toThrow(
        "journal full",
      );
      expect(checkpoint.agentLoop?.phase).toBe("tools");
      expect(checkpoint.state).toBe("running");
      expect(f.repository.getMessages(f.session.id)).toHaveLength(1);
      expect(f.repository.listTrajectory(f.session.id, "run")).toHaveLength(0);
      f.repository.appendTrajectoryEvent = append;
      closeInterruptedTurn(f.repository, f.session.id, checkpoint);
      closeInterruptedTurn(f.repository, f.session.id, checkpoint);
      expect(checkpoint).toMatchObject({
        state: "interrupted",
        uncertainTools: [{ callId: "hook", state: "executing" }],
      });
      expect(f.repository.getMessages(f.session.id).at(-1)?.parts[0]).toMatchObject({
        outcome: { effect: "uncertain", codes: ["HOOK_OUTCOME_UNKNOWN"] },
      });
      expect(f.repository.getMessages(f.session.id)).toHaveLength(2);
    } finally {
      f.database.close();
    }
  });
  it("distinguishes queued, read-only, uncertain and confirmed effects without replay", () => {
    const f = fixture();
    try {
      const queued = f.call("queued");
      const read = f.call("read", "read_file");
      const pending = f.call("pending");
      const done = f.call("done");
      const unfinished = f.call("unfinished");
      const hook = f.call("hook", "read_file");
      f.repository.toolDispatch.dispatch(f.session.id, "run", "read", true);
      f.repository.toolDispatch.dispatch(f.session.id, "run", "pending", false);
      f.repository.toolDispatch.dispatch(f.session.id, "run", "done", false);
      f.repository.toolDispatch.settle(f.session.id, "run", "done", confirmed, false);
      f.repository.toolDispatch.dispatch(f.session.id, "run", "unfinished", false);
      f.repository.toolDispatch.settle(f.session.id, "run", "unfinished", confirmed, true);
      f.repository.toolDispatch.hookStarted(f.session.id, "run", "hook");
      f.repository.toolDispatch.dispatch(f.session.id, "run", "hook", true);
      f.repository.toolDispatch.settle(f.session.id, "run", "hook", confirmed, false);
      const recover = (message: SessionMessage, callId: string) =>
        f.repository.toolDispatch.recover(f.session.id, message.seq, callId, "fixture");
      expect(recover(queued, "queued").outcome).toMatchObject({
        effect: "none",
        retryable: true,
        codes: ["TOOL_NOT_DISPATCHED"],
      });
      expect(recover(read, "read").outcome).toMatchObject({
        effect: "none",
        retryable: true,
        codes: ["READ_RESULT_UNAVAILABLE"],
      });
      expect(recover(pending, "pending").outcome).toMatchObject({
        effect: "uncertain",
        retryable: false,
        codes: ["INTERRUPTED_OUTCOME_UNKNOWN"],
      });
      expect(recover(done, "done").outcome).toMatchObject({
        effect: "confirmed",
        retryable: false,
        codes: ["TOOL_SETTLED_OUTPUT_UNAVAILABLE"],
      });
      expect(recover(unfinished, "unfinished").outcome).toMatchObject({
        effect: "uncertain",
        retryable: false,
      });
      expect(recover(hook, "hook").outcome).toMatchObject({
        effect: "uncertain",
        retryable: false,
        codes: ["HOOK_OUTCOME_UNKNOWN"],
      });
      expect(recover(done, "done").output).toContain("Do not repeat");
      expect(
        f.repository.toolDispatch.recover(f.session.id, done.seq, "missing", "legacy").outcome,
      ).toMatchObject({ effect: "uncertain", retryable: false });
    } finally {
      f.database.close();
    }
  });

  it("scopes reused identifiers to their message and rolls back duplicate enqueues", () => {
    const f = fixture();
    try {
      const first = f.call("same");
      const before = f.repository.getMessages(f.session.id).length;
      expect(() => f.call("same")).toThrow();
      expect(f.repository.getMessages(f.session.id)).toHaveLength(before);
      f.repository.toolDispatch.dispatch(f.session.id, "run", "same", false);
      f.repository.toolDispatch.consume(f.session.id, "run", "same");
      const second = f.call("same", "read_file");
      f.repository.toolDispatch.dispatch(f.session.id, "run", "same", true);
      expect(
        f.repository.toolDispatch.recover(f.session.id, first.seq, "same", "old").outcome,
      ).toMatchObject({ effect: "uncertain", retryable: false });
      f.repository.toolDispatch.consumeRecovered(f.session.id, first.seq, "same");
      expect(
        f.repository.toolDispatch.recover(f.session.id, second.seq, "same", "new").outcome,
      ).toMatchObject({ effect: "none", codes: ["READ_RESULT_UNAVAILABLE"] });
      f.database.prepare("delete from messages where id = ?").run(second.id);
      expect(
        f.database.prepare("select count(*) as count from chat_tool_dispatch_v1").get(),
      ).toEqual({ count: 0 });
    } finally {
      f.database.close();
    }
  });
});
