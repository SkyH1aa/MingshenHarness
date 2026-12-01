import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { scanToolHistory } from "./tool-history";

describe("bounded tool history scans", () => {
  let db: ReturnType<typeof openDatabase>;
  let repository: Repository;
  let sessionId: string;

  beforeEach(() => {
    db = openDatabase(":memory:");
    repository = new Repository(db);
    sessionId = repository.insertSession({
      title: "Synthetic scan",
      providerId: null,
      modelId: null,
      agentProfileId: "primary",
      workspacePath: null,
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "request_approval",
      executionMode: "host",
      patchOnly: false,
    }).id;
  });
  afterEach(() => db.close());

  it("retains old and duplicate call/result events in sequence while caching later appends", async () => {
    repository.appendMessage({
      sessionId,
      role: "assistant",
      parts: [
        {
          type: "tool_call",
          callId: "duplicate",
          name: "first",
          arguments: "{}",
          status: "completed",
        },
      ],
    });
    repository.appendMessage({
      sessionId,
      role: "tool",
      parts: [
        {
          type: "tool_result",
          callId: "duplicate",
          output: "ok",
          isError: false,
        },
      ],
    });
    repository.appendMessage({
      sessionId,
      role: "assistant",
      parts: [
        {
          type: "tool_call",
          callId: "duplicate",
          name: "last",
          arguments: "{}",
          status: "completed",
        },
      ],
    });
    const fullRead = vi.spyOn(repository, "getMessages");
    const batches = vi.spyOn(repository, "toolHistoryBatchAsync");
    const found: string[] = [];
    await scanToolHistory(repository, sessionId, (event) =>
      found.push(`${event.type}:${event.name ?? "result"}`),
    );
    expect(found).toEqual(["tool_call:first", "tool_result:result", "tool_call:last"]);
    repository.appendMessage({
      sessionId,
      role: "user",
      parts: [{ type: "text", text: "continue" }],
    });
    batches.mockClear();
    await scanToolHistory(repository, sessionId, () => {});
    expect(batches.mock.calls[0]?.[1]).toBe(3);
    expect(fullRead).not.toHaveBeenCalled();
  });

  it("visits only appended events after a caller's validated message boundary", async () => {
    for (let index = 0; index < 2_000; index++) {
      repository.appendMessage({
        sessionId,
        role: "assistant",
        parts: [
          {
            type: "tool_call",
            callId: `old-${index}`,
            name: "read_file",
            arguments: "{}",
            status: "completed",
          },
        ],
      });
    }
    await scanToolHistory(repository, sessionId, () => {});
    repository.appendMessage({
      sessionId,
      role: "tool",
      parts: [{ type: "tool_result", callId: "old-0", output: "ok", isError: false }],
    });
    const visited: string[] = [];
    await scanToolHistory(
      repository,
      sessionId,
      (event) => visited.push(event.callId),
      undefined,
      2_000,
    );
    expect(visited).toEqual(["old-0"]);
  });

  it("invalidates cached evidence when an old message is rewritten on the same connection", async () => {
    const message = repository.appendMessage({
      sessionId,
      role: "user",
      parts: [{ type: "text", text: "before" }],
    });
    repository.appendMessage({ sessionId, role: "user", parts: [{ type: "text", text: "later" }] });
    await scanToolHistory(repository, sessionId, () => {});
    db.prepare("update messages set parts_json = ? where id = ?").run(
      JSON.stringify([
        {
          type: "tool_call",
          callId: "newly-visible",
          name: "write_file",
          arguments: "{}",
          status: "pending",
        },
      ]),
      message.id,
    );
    const found: string[] = [];
    await scanToolHistory(repository, sessionId, (event) => found.push(event.callId));
    expect(found).toEqual(["newly-visible"]);
  });

  it("rejects corrupt history rather than assuming a tool completed", async () => {
    const message = repository.appendMessage({
      sessionId,
      role: "user",
      parts: [{ type: "text", text: "before" }],
    });
    db.prepare("update messages set parts_json = ? where id = ?").run("bad-json", message.id);
    await expect(scanToolHistory(repository, sessionId, () => {})).rejects.toThrow("损坏");
  });

  it("yields and cancels while replaying cached events", async () => {
    repository.appendMessage({
      sessionId,
      role: "assistant",
      parts: Array.from({ length: 1_500 }, (_, index) => ({
        type: "tool_call" as const,
        callId: `call-${index}`,
        name: "read_file",
        arguments: "{}",
        status: "completed" as const,
      })),
    });
    await scanToolHistory(repository, sessionId, () => {});
    const controller = new AbortController();
    let visited = 0;
    let anotherTaskRan = false;
    await expect(
      scanToolHistory(
        repository,
        sessionId,
        () => {
          visited += 1;
          if (visited === 1)
            setImmediate(() => {
              anotherTaskRan = true;
              controller.abort();
            });
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(anotherTaskRan).toBe(true);
    expect(visited).toBeGreaterThan(0);
    expect(visited).toBeLessThan(1_500);
    let replayed = 0;
    await scanToolHistory(repository, sessionId, () => {
      replayed += 1;
    });
    expect(replayed).toBe(1_500);
  });

  it("rejects a same-session change that occurs while replay yields", async () => {
    repository.appendMessage({
      sessionId,
      role: "assistant",
      parts: Array.from({ length: 1_500 }, (_, index) => ({
        type: "tool_call" as const,
        callId: `call-${index}`,
        name: "read_file",
        arguments: "{}",
        status: "completed" as const,
      })),
    });
    await scanToolHistory(repository, sessionId, () => {});
    let scheduled = false;
    await expect(
      scanToolHistory(repository, sessionId, () => {
        if (scheduled) return;
        scheduled = true;
        setImmediate(() =>
          repository.appendMessage({
            sessionId,
            role: "user",
            parts: [{ type: "text", text: "Concurrent change" }],
          }),
        );
      }),
    ).rejects.toThrow("回放工具历史期间会话数据发生变化");
  });

  it("trusts only a prefix created by this repository and invalidates it after a rewrite", () => {
    const saved = repository.insertImportedSession({
      title: "import",
      agentMode: "work",
      providerId: "provider",
      modelId: "model",
      workspacePath: null,
      createdAt: null,
      updatedAt: null,
      messages: [
        { role: "user", text: "one" },
        { role: "assistant", text: "two" },
      ],
      provenance: {
        source: "codex",
        sourceId: "fixture",
        digest: "a".repeat(64),
        origin: "fixture",
        warnings: [],
      },
    });
    expect(repository.verifiedPlainTextPrefix(saved.id)).toBe(2);
    expect(new Repository(db).verifiedPlainTextPrefix(saved.id)).toBe(0);
    db.prepare("update messages set parts_json = ? where session_id = ? and seq = 1").run(
      JSON.stringify([{ type: "text", text: "rewritten" }]),
      saved.id,
    );
    expect(repository.verifiedPlainTextPrefix(saved.id)).toBe(0);
  });
});
