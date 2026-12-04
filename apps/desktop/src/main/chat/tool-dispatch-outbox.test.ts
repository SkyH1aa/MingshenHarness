import { describe, expect, it } from "vitest";
import type { SessionMessage } from "../../shared/domain";
import type { ToolOutcome } from "../../shared/tool-outcome";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";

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
