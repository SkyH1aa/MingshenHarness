import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TOKEN_SAVER_SETTINGS } from "../../shared/token-saver";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { historySummaryCut, recentTurnBoundary } from "../token-saver/input-compressor";
import { HostContextService, hostContextKey } from "./host-context";

const databases: ReturnType<typeof openDatabase>[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

function fixture(agentMode: "code" | "work" = "code") {
  const database = openDatabase(":memory:");
  databases.push(database);
  const repository = new Repository(database);
  const session = repository.insertSession({
    title: "Host facts",
    agentMode,
    providerId: null,
    modelId: null,
    workspacePath: null,
    agentProfileId: "mingshen",
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: false,
  });
  const host = new HostContextService(repository);
  const add = (role: "user" | "assistant", text: string) =>
    repository.appendMessage({
      sessionId: session.id,
      role,
      parts: [{ type: "text", text }],
    });
  const merged = (through = 0) =>
    host.merge(session.id, repository.getMessages(session.id), through);
  return { database, repository, session, host, add, merged };
}

describe("chronological host context", () => {
  it.each(["code", "work"] as const)(
    "tracks appended tool boundaries and invalidates old evidence after a rewrite in %s mode",
    async (agentMode) => {
      const f = fixture(agentMode);
      const original = f.add("user", "Start.");
      await f.host.append(f.session.id, { plan: "first" });
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "assistant",
        parts: [
          {
            type: "tool_call",
            callId: "current",
            name: "read_file",
            arguments: "{}",
            status: "pending",
          },
        ],
      });
      await expect(f.host.append(f.session.id, { plan: "waiting" })).rejects.toThrow(
        "completed tool boundary",
      );
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "tool",
        parts: [{ type: "tool_result", callId: "current", output: "ok", isError: false }],
      });
      await expect(f.host.append(f.session.id, { plan: "settled" })).resolves.toBeUndefined();

      f.database.prepare("update messages set parts_json = ? where id = ?").run(
        JSON.stringify([
          {
            type: "tool_call",
            callId: "rewritten",
            name: "write_file",
            arguments: "{}",
            status: "pending",
          },
        ]),
        original.id,
      );
      await expect(f.host.append(f.session.id, { plan: "unsafe" })).rejects.toThrow(
        "completed tool boundary",
      );
      expect(JSON.stringify(f.repository.getSetting(hostContextKey(f.session.id)))).not.toContain(
        '"unsafe"',
      );
    },
  );

  it("reuses identical facts and only appends changed plan/memory facts after the old prefix", async () => {
    const f = fixture();
    f.add("user", "Start.");
    await f.host.append(f.session.id, { plan: "revision=1 pending", memory: "Use TypeScript." });
    const first = f.merged();
    await f.host.append(f.session.id, { plan: "revision=1 pending", memory: "Use TypeScript." });
    expect(f.merged()).toEqual(first);
    f.add("assistant", "Working.");
    f.add("user", "Continue.");
    await f.host.append(f.session.id, { plan: "revision=2 complete", memory: "Use TypeScript." });
    const next = f.merged();
    expect(next.slice(0, first.length)).toEqual(first);
    expect(next.at(-1)?.parts[0]).toMatchObject({
      text: expect.stringContaining("revision=2 complete"),
    });
    expect(next.filter((item) => item.seq === 0)).toHaveLength(3);
    expect(
      new HostContextService(f.repository).merge(
        f.session.id,
        f.repository.getMessages(f.session.id),
      ),
    ).toEqual(next);
  });

  it("does not insert host data between tool calls and results", async () => {
    const f = fixture();
    f.add("user", "Read.");
    const call = f.repository.appendMessage({
      sessionId: f.session.id,
      role: "assistant",
      parts: [
        {
          type: "tool_call",
          callId: "read",
          name: "read_file",
          arguments: '{"path":"a.ts"}',
          status: "completed",
        },
      ],
    });
    await expect(f.host.append(f.session.id, { plan: "unsafe boundary" })).rejects.toThrow(
      "completed tool boundary",
    );
    expect(f.repository.getSetting(hostContextKey(f.session.id))).toBeNull();
    const result = f.repository.appendMessage({
      sessionId: f.session.id,
      role: "tool",
      parts: [{ type: "tool_result", callId: "read", output: "evidence", isError: false }],
    });
    await f.host.append(f.session.id, { plan: "safe boundary" });
    const merged = f.merged();
    expect(merged.map((item) => item.id).slice(1, 3)).toEqual([call.id, result.id]);
    expect(merged.at(-1)?.seq).toBe(0);
  });

  it("preserves ordered tool-boundary semantics across older and repeated call IDs", async () => {
    const f = fixture();
    const result = (callId: string) =>
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "tool",
        parts: [{ type: "tool_result", callId, output: "result", isError: false }],
      });
    const call = (callId: string) =>
      f.repository.appendMessage({
        sessionId: f.session.id,
        role: "assistant",
        parts: [
          { type: "tool_call", callId, name: "read_file", arguments: "{}", status: "pending" },
        ],
      });

    result("older");
    call("older");
    f.add("user", "A later message does not settle an older call.");
    await expect(f.host.append(f.session.id, { plan: "unsafe" })).rejects.toThrow(
      "completed tool boundary",
    );
    expect(f.repository.getSetting(hostContextKey(f.session.id))).toBeNull();
    result("older");
    call("duplicate");
    call("duplicate");
    result("duplicate");
    await f.host.append(f.session.id, { plan: "settled in order" });
    expect(JSON.stringify(f.merged())).toContain("settled in order");
  });

  it("fails closed when the history changes during the boundary scan", async () => {
    const f = fixture();
    const initial = f.add("user", "Start.");
    vi.spyOn(f.repository, "getLastMessageIdentity")
      .mockReturnValueOnce({ id: initial.id, seq: initial.seq })
      .mockReturnValueOnce({ id: initial.id, seq: initial.seq })
      .mockReturnValueOnce({ id: "different-message", seq: initial.seq + 1 });
    await expect(f.host.append(f.session.id, { plan: "unsafe" })).rejects.toThrow(
      /会话数据发生变化|会话末尾发生变化|Conversation changed/,
    );
    expect(f.repository.getSetting(hostContextKey(f.session.id))).toBeNull();
  });

  it("accepts unrelated settings and other sessions written during a long boundary scan", async () => {
    const f = fixture();
    for (let index = 0; index < 33; index++) f.add("user", `History ${index}`);
    const other = f.repository.insertSession({
      title: "Other session",
      providerId: null,
      modelId: null,
      workspacePath: null,
      agentProfileId: "mingshen",
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "request_approval",
      executionMode: "host",
      patchOnly: false,
    });
    const checking = f.host.append(f.session.id, { plan: "continue" });
    f.repository.setSetting("test.unrelated", { progress: 1 });
    f.repository.appendMessage({
      sessionId: other.id,
      role: "user",
      parts: [{ type: "text", text: "other" }],
    });
    await expect(checking).resolves.toBeUndefined();
    expect(JSON.stringify(f.repository.getSetting(hostContextKey(f.session.id)))).toContain(
      "continue",
    );
  });

  it("rejects a same-session rewrite even if its tail id and sequence are unchanged", async () => {
    const f = fixture();
    const first = f.add("user", "First.");
    for (let index = 0; index < 33; index++) f.add("user", `History ${index}`);
    const checking = f.host.append(f.session.id, { plan: "must not commit" });
    f.database
      .prepare("update messages set parts_json = ? where id = ?")
      .run(JSON.stringify([{ type: "text", text: "changed" }]), first.id);
    await expect(checking).rejects.toThrow(/会话数据发生变化|Conversation changed/);
    expect(f.repository.getSetting(hostContextKey(f.session.id))).toBeNull();
  });

  it("restates only the latest authoritative snapshots after a compaction boundary", async () => {
    const f = fixture();
    const first = f.add("user", "Original task.");
    await f.host.append(f.session.id, { plan: "revision=1 pending", memory: "Prefer TypeScript." });
    const second = f.add("assistant", "Finished first step.");
    await f.host.append(f.session.id, { plan: "revision=2 complete", permissions: "approval" });
    f.add("user", "New task.");
    await f.host.append(f.session.id, { plan: "", permissions: "full_access" });
    const beforePrune = f.merged(second.seq);
    const facts = beforePrune.filter((item) => item.seq === 0);
    expect(facts).toHaveLength(5);
    expect(JSON.stringify(facts)).not.toContain("revision=1 pending");
    expect(JSON.stringify(facts)).toContain("revision=2 complete");
    expect(JSON.stringify(facts)).toContain("Prefer TypeScript.");
    expect(JSON.stringify(facts)).toContain("No active information");
    f.host.prune(f.session.id, second.seq);
    expect(f.merged(second.seq)).toEqual(beforePrune);
    const ledger = f.repository.getSetting(hostContextKey(f.session.id)) as { anchorId: string }[];
    expect(ledger.filter((item) => item.anchorId === first.id)).toHaveLength(1);
  });

  it("keeps pre-checkpoint facts with a tail-only history and excludes invalid anchors", async () => {
    const f = fixture();
    const first = f.add("user", "Original task.");
    await f.host.append(f.session.id, { plan: "old plan", memory: "Keep context." });
    const second = f.add("assistant", "Completed first step.");
    await f.host.append(f.session.id, { plan: "current plan" });
    const third = f.add("user", "Continue.");
    await f.host.append(f.session.id, { permissions: "request approval" });
    const expected = f.merged(second.seq);
    const fork = f.repository.forkSession(f.session.id, first.id);
    const foreignId = f.repository.getMessages(fork.id)[0]?.id;
    expect(foreignId).toBeTruthy();
    const ledger = f.repository.getSetting(hostContextKey(f.session.id)) as object[];
    const forgedFact = (id: string, anchorId: string) => ({
      id,
      anchorId,
      section: "coding",
      text: `Invalid ${id}`,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    f.repository.setSetting(hostContextKey(f.session.id), [
      ...ledger,
      forgedFact("missing", "not-a-message"),
      forgedFact("foreign", foreignId ?? ""),
    ]);
    const fullRead = vi.spyOn(f.repository, "getMessages").mockImplementation(() => {
      throw new Error("Whole-history reads are not allowed here");
    });
    expect(f.host.merge(f.session.id, [third], second.seq)).toEqual(expected);
    f.host.prune(f.session.id, second.seq);
    expect(f.host.merge(f.session.id, [third], second.seq)).toEqual(expected);
    await f.host.append(f.session.id, { diagnostics: "No errors." });
    expect(fullRead).not.toHaveBeenCalled();
    const retained = JSON.stringify(f.repository.getSetting(hostContextKey(f.session.id)));
    expect(retained).toContain("current plan");
    expect(retained).toContain("Keep context.");
    expect(retained).toContain("No errors.");
    expect(retained).not.toContain("old plan");
    expect(retained).not.toContain("Invalid missing");
    expect(retained).not.toContain("Invalid foreign");
  });

  it("remaps fork anchors, excludes future facts in truncated forks and clears rewind state", async () => {
    const f = fixture();
    const first = f.add("user", "First task.");
    await f.host.append(f.session.id, { plan: "first plan" });
    const second = f.add("assistant", "First result.");
    await f.host.append(f.session.id, { plan: "second plan" });
    f.add("user", "Later task.");
    await f.host.append(f.session.id, { memory: "future memory" });
    const fork = f.repository.forkSession(f.session.id, second.id);
    const forkHistory = f.repository.getMessages(fork.id);
    const forkMessages = new HostContextService(f.repository).merge(fork.id, forkHistory);
    expect(JSON.stringify(forkMessages)).toContain("first plan");
    expect(JSON.stringify(forkMessages)).toContain("second plan");
    expect(JSON.stringify(forkMessages)).not.toContain("future memory");
    const ledger = f.repository.getSetting(hostContextKey(fork.id)) as {
      anchorId: string;
    }[];
    expect(ledger.every((fact) => forkHistory.some((item) => item.id === fact.anchorId))).toBe(
      true,
    );
    expect(ledger.some((fact) => fact.anchorId === first.id)).toBe(false);
    f.repository.removeSession(f.session.id);
    expect(new HostContextService(f.repository).merge(fork.id, forkHistory)).toEqual(forkMessages);
    f.repository.deleteMessagesFromSeq(fork.id, 2);
    expect(f.repository.getSetting(hostContextKey(fork.id))).toBeNull();
    f.repository.removeSession(fork.id);
    expect(f.repository.getSetting(hostContextKey(fork.id))).toBeNull();
  });

  it("does not count state snapshots as real user turns or trigger premature summaries", async () => {
    const f = fixture();
    for (let index = 0; index < 5; index += 1) {
      f.add("user", `Task ${index}`);
      for (let update = 0; update < 4; update += 1)
        await f.host.append(f.session.id, { plan: `Task ${index} state ${update}` });
      f.add("assistant", "Result.");
    }
    const merged = f.merged();
    expect(merged.filter((item) => item.seq === 0)).toHaveLength(20);
    expect(recentTurnBoundary(merged, 5)).toBe(0);
    expect(historySummaryCut(merged, DEFAULT_TOKEN_SAVER_SETTINGS)).toBe(0);
  });
});
