import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionMessage } from "../../shared/domain";
import { openDatabase } from "./database";
import { Repository } from "./repository";

describe("AutoDrive bounded history", () => {
  let database: ReturnType<typeof openDatabase>;
  let repository: Repository;
  let sessionId: string;

  function createSession() {
    return repository.insertSession({
      title: "Synthetic history",
      providerId: null,
      modelId: null,
      agentProfileId: "primary",
      workspacePath: "C:\\Synthetic",
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "request_approval",
      executionMode: "host",
      patchOnly: false,
    });
  }

  function insert(seq: number, role: SessionMessage["role"], partsJson: string, id = sessionId) {
    database
      .prepare(
        "insert into messages (id, session_id, seq, role, parts_json, created_at) values (?, ?, ?, ?, ?, ?)",
      )
      .run(`${id}-${seq}`, id, seq, role, partsJson, "2026-01-01T00:00:00.000Z");
  }

  const parts = (text: string) => JSON.stringify([{ type: "text", text }]);

  beforeEach(() => {
    database = openDatabase(":memory:");
    repository = new Repository(database);
    sessionId = createSession().id;
  });
  afterEach(() => database.close());

  it("bounds the original message window, counts tools, and isolates sessions", () => {
    for (let seq = 1; seq <= 35; seq++)
      insert(seq, seq === 33 ? "tool" : "user", parts(`message ${seq}`));
    const other = createSession().id;
    insert(1, "user", parts("other session"), other);

    const result = repository.getAutoDriveHistory(sessionId);
    expect(result.hasEarlier).toBe(true);
    expect(result.messages.map((entry) => entry.text)).toEqual(
      Array.from({ length: 30 }, (_, index) => index + 6)
        .filter((seq) => seq !== 33)
        .map((seq) => `message ${seq}`),
    );
    expect(repository.getAutoDriveHistory(other)).toEqual({
      messages: [{ role: "user", text: "other session" }],
      hasEarlier: false,
    });
  });

  it("omits oversized, cumulatively over-budget, and malformed records without placeholders", () => {
    insert(1, "user", parts("small old message"));
    insert(2, "user", parts("x".repeat(2 * 1024 * 1024)));
    insert(3, "assistant", "not-json");
    insert(4, "user", parts("a".repeat(1_200_000)));
    insert(5, "assistant", parts("b".repeat(1_200_000)));

    const result = repository.getAutoDriveHistory(sessionId);
    expect(result.hasEarlier).toBe(false);
    expect(result.messages).toEqual([
      { role: "user", text: "small old message" },
      { role: "user", text: null },
      { role: "assistant", text: null },
      { role: "user", text: null },
      { role: "assistant", text: "b".repeat(1_200_000) },
    ]);
  });

  it("extracts text parts and marks malformed text as omitted", () => {
    insert(
      1,
      "user",
      JSON.stringify([
        { type: "text", text: "first" },
        { type: "reasoning", text: "not visible" },
        { type: "text", text: "second" },
      ]),
    );
    insert(2, "assistant", JSON.stringify([{ type: "text", text: 123 }]));
    expect(repository.getAutoDriveHistory(sessionId)).toEqual({
      messages: [
        { role: "user", text: "first\n\nsecond" },
        { role: "assistant", text: null },
      ],
      hasEarlier: false,
    });
  });
});
