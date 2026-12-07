import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionMessage } from "../../shared/domain";
import { openDatabase } from "./database";
import { Repository } from "./repository";

describe("bounded history reads", () => {
  let database: ReturnType<typeof openDatabase>;
  let repository: Repository;
  let sessionId: string;

  function createSession(title = "Synthetic history") {
    return repository.insertSession({
      title,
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

  function insertMessage(
    seq: number,
    role: SessionMessage["role"],
    text: string,
    session = sessionId,
  ) {
    const id = `${session}-${seq}`;
    const partsJson = JSON.stringify([{ type: "text", text }]);
    database
      .prepare(
        "insert into messages (id, session_id, seq, role, parts_json, created_at) values (?, ?, ?, ?, ?, ?)",
      )
      .run(id, session, seq, role, partsJson, "2026-01-01T00:00:00.000Z");
    return { id, partsJson };
  }

  beforeEach(() => {
    database = openDatabase(":memory:");
    repository = new Repository(database);
    sessionId = createSession().id;
  });
  afterEach(() => database.close());

  it("keeps the first user and last 19 answers when selecting the recent memory dialogue", () => {
    insertMessage(1, "user", "earlier question");
    insertMessage(2, "assistant", "earlier answer");
    insertMessage(3, "user", "current question");
    for (let index = 0; index < 25; index++)
      insertMessage(index + 4, "assistant", `answer ${index}`);
    const dialogue = repository.getLatestDialogueForMemory(sessionId);
    expect(dialogue).toHaveLength(20);
    expect(dialogue[0]?.parts).toEqual([{ type: "text", text: "current question" }]);
    expect(dialogue.at(1)?.parts).toEqual([{ type: "text", text: "answer 6" }]);
    expect(dialogue.at(-1)?.parts).toEqual([{ type: "text", text: "answer 24" }]);
  });

  it("returns the globally trimmed assistant output prefix at UTF-16 boundaries", () => {
    repository.appendMessage({
      sessionId,
      role: "assistant",
      parts: [
        { type: "text", text: "  " },
        { type: "text", text: "😀a  " },
      ],
    });
    repository.appendMessage({
      sessionId,
      role: "assistant",
      parts: [{ type: "error", message: "  end  " }],
    });
    const expected = "  \n\n😀a  \n\n  end  ".trim();
    for (let size = 1; size <= expected.length + 2; size++)
      expect(repository.getAssistantOutputPrefix(sessionId, size)).toBe(expected.slice(0, size));
  });

  it("returns the last nonempty assistant answer without earlier progress or tool-only messages", () => {
    insertMessage(1, "assistant", `Progress: ${"x".repeat(100_000)}`);
    const final = insertMessage(2, "assistant", '  {"verdict":"passed","summary":"done"}  ');
    insertMessage(3, "assistant", "   \n\t ");
    database
      .prepare(
        "insert into messages (id, session_id, seq, role, parts_json, created_at) values (?, ?, ?, ?, ?, ?)",
      )
      .run(
        `${sessionId}-4`,
        sessionId,
        4,
        "assistant",
        JSON.stringify([{ type: "tool_call", name: "read_file" }]),
        "2026-01-01T00:00:00.000Z",
      );
    expect(repository.getAssistantFinalOutput(sessionId, 40_000)).toEqual({
      output: '{"verdict":"passed","summary":"done"}',
      messageId: final.id,
      seq: 2,
      truncated: false,
      scanLimited: false,
      unscannedSeq: null,
    });
  });

  it("preserves a final error instead of returning earlier progress", () => {
    insertMessage(1, "assistant", "Earlier progress");
    const error = repository.appendMessage({
      sessionId,
      role: "assistant",
      parts: [{ type: "error", message: "The subagent failed." }],
    });
    expect(repository.getAssistantFinalOutput(sessionId, 40_000)).toEqual({
      output: "The subagent failed.",
      messageId: error.id,
      seq: error.seq,
      truncated: false,
      scanLimited: false,
      unscannedSeq: null,
    });
  });

  it("reports a truncated final answer without breaking a Unicode character", () => {
    const message = insertMessage(1, "assistant", "ab😀cd");
    expect(repository.getAssistantFinalOutput(sessionId, 3)).toEqual({
      output: "ab",
      messageId: message.id,
      seq: 1,
      truncated: true,
      scanLimited: false,
      unscannedSeq: null,
    });
    expect(repository.getAssistantFinalOutput(sessionId, 6)).toMatchObject({
      output: "ab😀cd",
      truncated: false,
    });
    expect(() => repository.getAssistantFinalOutput(sessionId, 0)).toThrow("Invalid output limit");
    expect(() => repository.getAssistantFinalOutput(sessionId, 1_000_001)).toThrow(
      "Invalid output limit",
    );
  });

  it("does not report text containing a NUL as a complete answer", () => {
    insertMessage(1, "assistant", "answer\0hidden content");
    expect(repository.getAssistantFinalOutput(sessionId, 40_000)).toMatchObject({
      output: "answer",
      truncated: true,
      scanLimited: false,
    });
  });

  it("reports an exhausted message scan instead of returning an older answer", () => {
    insertMessage(1, "assistant", "Old answer");
    for (let seq = 2; seq <= 514; seq++) insertMessage(seq, "assistant", " ");
    expect(repository.getAssistantFinalOutput(sessionId, 40_000)).toEqual({
      output: "",
      messageId: null,
      seq: null,
      truncated: true,
      scanLimited: true,
      unscannedSeq: 2,
    });
  });

  it("reports an oversized recent message without loading older output", () => {
    insertMessage(1, "assistant", "Old answer");
    insertMessage(2, "assistant", "x".repeat(8 * 1024 * 1024));
    expect(repository.getAssistantFinalOutput(sessionId, 40_000)).toEqual({
      output: "",
      messageId: null,
      seq: null,
      truncated: true,
      scanLimited: true,
      unscannedSeq: 2,
    });
  });

  it("reports incomplete content when the final answer has too many parts", () => {
    insertMessage(1, "assistant", "Old answer");
    const message = repository.appendMessage({
      sessionId,
      role: "assistant",
      parts: [
        ...Array.from({ length: 1_024 }, () => ({ type: "text" as const, text: "" })),
        { type: "text", text: "Actual final answer" },
      ],
    });
    expect(repository.getAssistantFinalOutput(sessionId, 40_000)).toEqual({
      output: "",
      messageId: message.id,
      seq: message.seq,
      truncated: true,
      scanLimited: false,
      unscannedSeq: null,
    });
  });

  it("returns empty history and rejects invalid or cross-session cursors", () => {
    expect(repository.messagePage({ sessionId, includeQuestions: true })).toEqual({
      messages: [],
      hasEarlier: false,
      hasLater: false,
      firstSeq: null,
      lastSeq: null,
      total: 0,
      questions: [],
      totalQuestions: 0,
      truncatedMessageIds: [],
    });
    const other = createSession("Other");
    const foreign = insertMessage(1, "user", "foreign", other.id);
    expect(() => repository.messagePage({ sessionId, aroundMessageId: foreign.id })).toThrow();
    expect(() => repository.messageTextPage({ sessionId, messageId: foreign.id })).toThrow();
    expect(() => repository.messagePage({ sessionId, beforeSeq: 1, afterSeq: 2 })).toThrow();
    expect(() => repository.messagePage({ sessionId, beforeSeq: -1 })).toThrow();
    expect(() => repository.messagePage({ sessionId, limit: 0 })).toThrow();
    expect(() => repository.messagePage({ sessionId: "missing" })).toThrow();
    expect(() => repository.messagePage({ sessionId: "a".repeat(201) })).toThrow();
    expect(() =>
      repository.messageTextPage({ sessionId, messageId: foreign.id, offset: -1 }),
    ).toThrow();
    expect(() => repository.messageTextPage({ sessionId, messageId: "a".repeat(201) })).toThrow();
  });

  it("traverses the complete sequence in either direction without overlap, including gaps", () => {
    for (let index = 0; index < 257; index++)
      insertMessage(index * 2 + 1, index % 2 ? "assistant" : "user", `Message ${index}`);
    const allSeq = repository.getMessages(sessionId).map((message) => message.seq);
    const latest = repository.messagePage({ sessionId });
    expect(latest.messages).toHaveLength(60);
    expect(latest.messages.map((message) => message.seq)).toEqual(allSeq.slice(-60));
    expect(latest).toMatchObject({ hasEarlier: true, hasLater: false, total: 257 });
    expect(repository.messagePage({ sessionId, limit: 500 }).messages).toHaveLength(100);

    const forward: number[] = [];
    let after = 0;
    for (;;) {
      const page = repository.messagePage({ sessionId, afterSeq: after, limit: 37 });
      forward.push(...page.messages.map((message) => message.seq));
      if (!page.hasLater) break;
      if (page.lastSeq === null) throw new Error("Missing forward cursor");
      after = page.lastSeq;
    }
    expect(forward).toEqual(allSeq);

    const backward: number[] = [];
    let before = Number.MAX_SAFE_INTEGER;
    for (;;) {
      const page = repository.messagePage({ sessionId, beforeSeq: before, limit: 41 });
      backward.unshift(...page.messages.map((message) => message.seq));
      if (!page.hasEarlier) break;
      if (page.firstSeq === null) throw new Error("Missing backward cursor");
      before = page.firstSeq;
    }
    expect(backward).toEqual(allSeq);
  });

  it("reuses an explicitly supplied count only for cursor pages and marks it as an estimate", () => {
    insertMessage(1, "user", "one");
    insertMessage(2, "assistant", "two");
    const initial = repository.messagePage({ sessionId, limit: 1 });
    expect(initial.total).toBe(2);
    expect(initial.totalIsEstimate).toBeUndefined();
    insertMessage(3, "user", "three");
    const previous = repository.messagePage({
      sessionId,
      beforeSeq: initial.firstSeq ?? 0,
      totalHint: initial.total,
    });
    expect(previous.messages.map((message) => message.seq)).toEqual([1]);
    expect(previous).toMatchObject({ total: 2, totalIsEstimate: true });
    expect(repository.messagePage({ sessionId, beforeSeq: 2 }).total).toBe(3);
    expect(() => repository.messagePage({ sessionId, totalHint: 2 })).toThrow();
    expect(() => repository.messagePage({ sessionId, afterSeq: 0, totalHint: -1 })).toThrow();
  });

  it("includes the requested anchor and keeps pages contiguous at either end", () => {
    const ids = Array.from({ length: 13 }, (_, index) =>
      insertMessage(index + 1, "user", `Question ${index + 1}`),
    );
    for (const index of [0, 6, 12]) {
      const anchor = ids[index];
      if (!anchor) throw new Error("Missing fixture anchor");
      const page = repository.messagePage({ sessionId, aroundMessageId: anchor.id, limit: 5 });
      const seqs = page.messages.map((message) => message.seq);
      expect(seqs).toContain(index + 1);
      expect(seqs).toHaveLength(5);
      expect(seqs).toEqual(Array.from({ length: 5 }, (_, offset) => (seqs[0] ?? 0) + offset));
      expect(page.hasEarlier).toBe((seqs[0] ?? 0) > 1);
      expect(page.hasLater).toBe((seqs.at(-1) ?? 0) < 13);
    }
  });

  it("honors the byte budget without skipping adjacent messages or changing their originals", () => {
    const small = insertMessage(1, "user", "start");
    const huge = insertMessage(2, "assistant", "x".repeat(2 * 1024 * 1024));
    insertMessage(3, "user", "a".repeat(1_200_000));
    insertMessage(4, "assistant", "b".repeat(1_200_000));
    insertMessage(5, "user", "end");

    const latest = repository.messagePage({ sessionId });
    expect(latest.messages.map((message) => message.seq)).toEqual([4, 5]);
    expect(latest.hasEarlier).toBe(true);
    const previous = repository.messagePage({ sessionId, beforeSeq: latest.firstSeq ?? 0 });
    expect(previous.messages.map((message) => message.seq)).toEqual([1, 2, 3]);
    expect(previous.truncatedMessageIds).toEqual([huge.id]);
    expect(previous.messages[1]?.parts).not.toEqual(JSON.parse(huge.partsJson));
    expect(repository.getMessage(sessionId, huge.id)?.parts).toEqual(JSON.parse(huge.partsJson));
    expect(repository.getMessage(sessionId, small.id)?.parts).toEqual(JSON.parse(small.partsJson));

    const around = repository.messagePage({ sessionId, aroundMessageId: huge.id });
    expect(around.messages.map((message) => message.seq)).toEqual([1, 2, 3]);
    expect(around.hasLater).toBe(true);
  });

  it("reads exact-budget messages and marks messages just over the budget", () => {
    const overhead = Buffer.byteLength(JSON.stringify([{ type: "text", text: "" }]));
    const exact = insertMessage(1, "user", "x".repeat(2 * 1024 * 1024 - overhead));
    const over = insertMessage(2, "assistant", "x".repeat(2 * 1024 * 1024 - overhead + 1));
    const page = repository.messagePage({ sessionId, afterSeq: 0 });
    expect(page.messages.map((message) => message.id)).toEqual([exact.id, over.id]);
    expect(page.truncatedMessageIds).toEqual([over.id]);
    expect(page.messages[0]?.parts).toEqual(JSON.parse(exact.partsJson));
  });

  it("reassembles Unicode message text from bounded character pages without cutting emoji", () => {
    const message = insertMessage(1, "user", `${"a".repeat(65_520)}${"中😀".repeat(80_000)}`);
    const originalText = JSON.parse(message.partsJson)[0].text as string;
    let offset = 0;
    let reconstructed = "";
    let pages = 0;
    for (;;) {
      const part = repository.messageTextPage({ sessionId, messageId: message.id, offset });
      expect(part.offset).toBe(offset);
      expect(part.totalCharacters).toBe(Array.from(originalText).length);
      expect(Array.from(part.text).length).toBeLessThanOrEqual(65_536);
      reconstructed += part.text;
      pages++;
      if (part.nextOffset === null) break;
      expect(part.nextOffset).toBe(offset + 65_536);
      offset = part.nextOffset;
    }
    expect(pages).toBeGreaterThan(1);
    expect(reconstructed).toBe(originalText);
    const pastEnd = repository.messageTextPage({
      sessionId,
      messageId: message.id,
      offset: Array.from(originalText).length + 1,
    });
    expect(pastEnd).toMatchObject({ text: "", nextOffset: null });
  });

  it("keeps large attachment messages editable and loads each attachment only on demand", () => {
    const imageBytes = Buffer.alloc(2 * 1024 * 1024, 0x5a);
    const imageData = `data:image/png;base64,${imageBytes.toString("base64")}`;
    const message = repository.appendMessage({
      sessionId,
      role: "user",
      parts: [
        { type: "text", text: "Please inspect these screenshots." },
        {
          type: "attachment",
          attachment: {
            name: "screen.png",
            mimeType: "image/png",
            size: 2 * 1024 * 1024,
            kind: "image",
            dataUrl: imageData,
          },
        },
        {
          type: "attachment",
          attachment: {
            name: "notes.txt",
            mimeType: "text/plain",
            size: 4,
            kind: "file",
            dataUrl: "data:text/plain;base64,dGVzdA==",
          },
        },
      ],
    });

    const page = repository.messagePage({ sessionId });
    expect(page.truncatedMessageIds).toEqual([]);
    const rendered = page.messages.find((item) => item.id === message.id);
    expect(rendered?.parts).toEqual([
      { type: "text", text: "Please inspect these screenshots." },
      {
        type: "attachment",
        storedPartIndex: 1,
        attachment: {
          name: "screen.png",
          mimeType: "image/png",
          size: 2 * 1024 * 1024,
          kind: "image",
          dataUrl: "",
        },
      },
      {
        type: "attachment",
        storedPartIndex: 2,
        attachment: {
          name: "notes.txt",
          mimeType: "text/plain",
          size: 4,
          kind: "file",
          dataUrl: "",
        },
      },
    ]);
    expect(JSON.stringify(page)).not.toContain(imageData);
    expect(
      repository.getSessionMessageAttachment({ sessionId, messageId: message.id, partIndex: 1 }),
    ).toEqual({ dataUrl: imageData });
    expect(() =>
      repository.getSessionMessageAttachment({ sessionId, messageId: message.id, partIndex: 0 }),
    ).toThrow("Message attachment not found.");
    expect(() =>
      repository.getSessionMessageAttachment({ sessionId, messageId: "missing", partIndex: 1 }),
    ).toThrow("Message not found in this session.");
    expect(() =>
      repository.getSessionMessageAttachment({ sessionId, messageId: message.id, partIndex: 2 }),
    ).toThrow("Message attachment payload is invalid.");

    const safeText = repository.messageTextPage({ sessionId, messageId: message.id, offset: 0 });
    expect(safeText.text).toBe(
      "Please inspect these screenshots.\n\n[附件] screen.png（2097152 bytes）\n\n[附件] notes.txt（4 bytes）",
    );
    expect(safeText.text).not.toContain("base64");
  });

  it("separates attachments from legacy messages serialized inside a text part", () => {
    const imageBytes = Buffer.alloc(2 * 1024 * 1024, 0x5a);
    const imageData = `data:image/png;base64,${imageBytes.toString("base64")}`;
    const legacyParts = JSON.stringify([
      { type: "text", text: "Please inspect this screenshot." },
      {
        type: "attachment",
        attachment: {
          kind: "image",
          size: 1,
          dataUrl: imageData,
        },
      },
    ]);
    const storedParts = JSON.stringify([{ type: "text", text: legacyParts }]);
    const id = `${sessionId}-serialized-attachment`;
    database
      .prepare(
        "insert into messages (id, session_id, seq, role, parts_json, created_at) values (?, ?, ?, ?, ?, ?)",
      )
      .run(id, sessionId, 1, "user", storedParts, "2026-01-01T00:00:00.000Z");

    const page = repository.messagePage({ sessionId });
    expect(page.truncatedMessageIds).toEqual([]);
    expect(page.messages.find((message) => message.id === id)?.parts).toEqual([
      { type: "text", text: "Please inspect this screenshot." },
      {
        type: "attachment",
        storedPartIndex: 1,
        attachment: {
          name: "attachment-2.png",
          mimeType: "image/png",
          size: imageBytes.length,
          kind: "image",
          dataUrl: "",
        },
      },
    ]);
    expect(JSON.stringify(page)).not.toContain(imageData);
    expect(repository.getMessage(sessionId, id)?.parts).toEqual([
      { type: "text", text: "Please inspect this screenshot." },
      {
        type: "attachment",
        attachment: {
          name: "attachment-2.png",
          mimeType: "image/png",
          size: imageBytes.length,
          kind: "image",
          dataUrl: imageData,
        },
      },
    ]);
    expect(
      repository.getSessionMessageAttachment({ sessionId, messageId: id, partIndex: 1 }),
    ).toEqual({
      dataUrl: imageData,
    });
    expect(repository.messageTextPage({ sessionId, messageId: id, offset: 0 }).text).toBe(
      `Please inspect this screenshot.\n\n[附件] attachment-2.png（${imageBytes.length} bytes）`,
    );
    expect(database.prepare("select parts_json from messages where id=?").get(id)).toEqual({
      parts_json: storedParts,
    });
  });

  it("preserves document content and local paths for model requests while paging only metadata", () => {
    const attachment = {
      name: "notes.txt",
      mimeType: "text/plain",
      size: 999_999,
      kind: "file" as const,
      dataUrl: "data:text/plain;base64,dGVzdA==",
      path: "C:/synthetic-fixture/notes.txt",
      extractedContent: {
        text: "test",
        format: "text",
        warnings: [],
        truncated: false,
        parserVersion: 1,
      },
    };
    const message = repository.appendMessage({
      sessionId,
      role: "user",
      parts: [{ type: "attachment", attachment }],
    });
    expect(repository.getMessage(sessionId, message.id)?.parts).toEqual([
      { type: "attachment", attachment: { ...attachment, size: 4 } },
    ]);
    const page = repository.messagePage({ sessionId });
    expect(page.messages.find((item) => item.id === message.id)?.parts).toEqual([
      {
        type: "attachment",
        storedPartIndex: 0,
        attachment: {
          name: attachment.name,
          mimeType: attachment.mimeType,
          size: 4,
          kind: attachment.kind,
          path: attachment.path,
          dataUrl: "",
        },
      },
    ]);
    expect(page.truncatedMessageIds).toEqual([]);
    expect(JSON.stringify(page)).not.toContain(attachment.dataUrl);
    expect(JSON.stringify(page)).not.toContain("extractedContent");
  });

  it("normalizes legacy direct attachment parts while preserving JSON message text", () => {
    const legacyPayload = "image/png;base64,YWJj";
    const legacyId = `${sessionId}-legacy-attachment`;
    const storedParts = [
      { type: "text", text: "Legacy screenshot request" },
      {
        type: "attachment",
        attachment: { size: 999_999, kind: "image", dataUrl: "", data: legacyPayload },
      },
    ];
    const storedJson = JSON.stringify(storedParts);
    database
      .prepare(
        "insert into messages (id, session_id, seq, role, parts_json, created_at) values (?, ?, ?, ?, ?, ?)",
      )
      .run(legacyId, sessionId, 1, "user", storedJson, "2026-01-01T00:00:00.000Z");

    const ordinaryJson = JSON.stringify([
      {
        type: "attachment",
        attachment: { size: 999_999, kind: "image", dataUrl: legacyPayload },
      },
    ]);
    const jsonTextId = `${sessionId}-json-text`;
    database
      .prepare(
        "insert into messages (id, session_id, seq, role, parts_json, created_at) values (?, ?, ?, ?, ?, ?)",
      )
      .run(
        jsonTextId,
        sessionId,
        2,
        "user",
        JSON.stringify([{ type: "text", text: ordinaryJson }]),
        "2026-01-01T00:00:00.000Z",
      );

    const page = repository.messagePage({ sessionId });
    expect(page.truncatedMessageIds).toEqual([]);
    expect(page.messages.find((item) => item.id === legacyId)?.parts).toEqual([
      { type: "text", text: "Legacy screenshot request" },
      {
        type: "attachment",
        storedPartIndex: 1,
        attachment: {
          name: "attachment-2.png",
          mimeType: "image/png",
          size: 3,
          kind: "image",
          dataUrl: "",
        },
      },
    ]);
    expect(JSON.stringify(page.messages.find((item) => item.id === legacyId)?.parts)).not.toContain(
      legacyPayload,
    );
    expect(repository.getMessage(sessionId, legacyId)?.parts).toEqual([
      { type: "text", text: "Legacy screenshot request" },
      {
        type: "attachment",
        attachment: {
          name: "attachment-2.png",
          mimeType: "image/png",
          size: 3,
          kind: "image",
          dataUrl: "data:image/png;base64,YWJj",
        },
      },
    ]);
    expect(
      repository.getSessionMessageAttachment({ sessionId, messageId: legacyId, partIndex: 1 }),
    ).toEqual({ dataUrl: "data:image/png;base64,YWJj" });
    expect(repository.messageTextPage({ sessionId, messageId: legacyId, offset: 0 }).text).toBe(
      "Legacy screenshot request\n\n[附件] attachment-2.png（3 bytes）",
    );
    expect(page.messages.find((item) => item.id === jsonTextId)?.parts).toEqual([
      { type: "text", text: ordinaryJson },
    ]);
    expect(database.prepare("select parts_json from messages where id=?").get(legacyId)).toEqual({
      parts_json: storedJson,
    });
  });

  it("samples questions by ordinal without returning oversized titles", () => {
    for (let index = 0; index < 43; index++) {
      insertMessage(
        index * 2 + 1,
        "user",
        index === 0 ? "Q".repeat(20_000) : `Question ${index + 1}`,
      );
      insertMessage(index * 2 + 2, "assistant", `Answer ${index + 1}`);
    }
    const page = repository.messagePage({ sessionId, includeQuestions: true });
    expect(page.totalQuestions).toBe(43);
    expect(page.questions).toHaveLength(20);
    expect(page.questions?.[0]).toMatchObject({ ordinal: 1, title: "问题 1" });
    expect(page.questions?.at(-1)).toMatchObject({ ordinal: 43, title: "Question 43" });
    const ordinals = page.questions?.map((item) => item.ordinal) ?? [];
    expect(new Set(ordinals).size).toBe(20);
    expect([...ordinals].sort((left, right) => left - right)).toEqual(ordinals);
    expect(repository.messagePage({ sessionId }).questions).toBeUndefined();
  });

  it("retains exact evenly spaced question markers across different history sizes", () => {
    for (let count = 1; count <= 100; count++) {
      insertMessage(count * 2, "user", `Question ${count}`);
      const page = repository.messagePage({ sessionId, includeQuestions: true });
      const sampleCount = Math.min(count, 20);
      const expected = Array.from({ length: sampleCount }, (_, index) =>
        sampleCount === 1 ? 1 : 1 + Math.round((index * (count - 1)) / (sampleCount - 1)),
      );
      expect(page.totalQuestions).toBe(count);
      expect(page.questions?.map((item) => item.ordinal)).toEqual(expected);
    }
  });

  it("provides indexed message facts and an invalidation stamp without changing the history", () => {
    expect(repository.getLastMessageSeq(sessionId)).toBe(0);
    expect(repository.hasAtLeastMessages(sessionId, 0)).toBe(true);
    expect(repository.getLatestUserMessageStorageStats(sessionId)).toBeNull();
    const first = insertMessage(3, "user", "first");
    insertMessage(9, "assistant", "answer");
    const latest = insertMessage(12, "user", "latest 😀");
    const last = insertMessage(20, "assistant", "done");
    expect(repository.getLastMessageSeq(sessionId)).toBe(20);
    expect(repository.getFirstMessageByRole(sessionId, "user")?.id).toBe(first.id);
    expect(repository.getLatestMessageByRole(sessionId, "user")?.id).toBe(latest.id);
    expect(repository.getLatestMessageByRole(sessionId, "assistant")?.id).toBe(last.id);
    expect(repository.getFirstMessageByRole(sessionId, "tool")).toBeNull();
    expect(repository.hasAtLeastMessages(sessionId, 4)).toBe(true);
    expect(repository.hasAtLeastMessages(sessionId, 5)).toBe(false);
    expect(() => repository.hasAtLeastMessages(sessionId, -1)).toThrow();
    expect(repository.hasMessageAtSeq(sessionId, 12, latest.id)).toBe(true);
    expect(repository.hasMessageAtSeq(sessionId, 9, latest.id)).toBe(false);
    expect(repository.getMessageStorageStats(sessionId, 9)).toEqual({
      count: 2,
      bytes: Buffer.byteLength(latest.partsJson) + Buffer.byteLength(last.partsJson),
    });
    expect(repository.getLastUserMessageStorageBytes(sessionId, 9)).toBe(
      Buffer.byteLength(first.partsJson),
    );
    expect(repository.getLatestUserMessageStorageStats(sessionId)).toEqual({
      seq: 12,
      bytes: Buffer.byteLength(latest.partsJson),
    });
    const stamp = repository.messageMutationStamp();
    database
      .prepare("update messages set parts_json = ? where session_id = ? and id = ?")
      .run(latest.partsJson.replace("latest", "LATEST"), sessionId, latest.id);
    expect(repository.messageMutationStamp()).not.toBe(stamp);
    expect(repository.getMessageStorageStats(sessionId, 9).bytes).toBe(
      Buffer.byteLength(latest.partsJson) + Buffer.byteLength(last.partsJson),
    );
  });

  it("bounds history sampling and recent-user lookups while flagging estimates", () => {
    const first = insertMessage(1, "user", "first");
    for (let seq = 2; seq <= 999; seq++) insertMessage(seq, "assistant", `Message ${seq}`);
    expect(repository.getMessageStorageSample(sessionId)).toEqual({
      ...repository.getMessageStorageStats(sessionId),
      sampled: false,
    });
    expect(repository.getRecentUserMessageStorageStats(sessionId)).toEqual({
      seq: 1,
      bytes: Buffer.byteLength(first.partsJson),
    });
    insertMessage(1000, "assistant", "last before limit");
    expect(repository.getMessageStorageSample(sessionId)).toMatchObject({
      count: 1000,
      sampled: true,
    });
    insertMessage(1200, "assistant", "sequence gap");
    expect(repository.getRecentUserMessageStorageStats(sessionId)).toBeNull();
    expect(repository.getLatestUserMessageStorageStats(sessionId)?.seq).toBe(1);
    expect(repository.getMessageStorageSample(sessionId)).toMatchObject({
      count: 1200,
      sampled: true,
    });
    expect(repository.getMessageStorageSample(sessionId, 999)).toEqual({
      ...repository.getMessageStorageStats(sessionId, 999),
      sampled: false,
    });
    expect(() => repository.getMessageStorageSample(sessionId, -1)).toThrow();
  });

  it("scans review summaries backward in bounded batches without skipping a message", () => {
    const old = insertMessage(1, "assistant", "placeholder");
    const middle = insertMessage(2, "assistant", "placeholder");
    insertMessage(3, "user", "recent ordinary message");
    const makePart = (runId: string) => ({
      type: "run_summary",
      summary: {
        runId,
        durationMs: 1,
        toolCount: 1,
        fileChanges: [{ path: `${runId}.txt`, changeType: "modified", additions: 1, deletions: 0 }],
      },
    });
    const update = database.prepare("update messages set parts_json = ? where id = ?");
    update.run(JSON.stringify([makePart("old")]), old.id);
    update.run(JSON.stringify([makePart("earlier-part"), makePart("latest-part")]), middle.id);
    const options = {
      beforeSeq: null,
      maxMessages: 1,
      maxSourceBytes: 4 * 1024 * 1024,
      maxSummaryCount: 10,
      maxSummaryBytes: 2 * 1024 * 1024,
      latestOnly: false,
    };
    const first = repository.getReviewSummaryBatch(sessionId, options);
    expect(first).toMatchObject({
      summaries: [],
      nextBeforeSeq: 3,
      exhausted: false,
      truncated: false,
      scannedMessages: 1,
    });
    const second = repository.getReviewSummaryBatch(sessionId, {
      ...options,
      beforeSeq: first.nextBeforeSeq,
    });
    expect(second.summaries.map((summary) => summary.runId)).toEqual([
      "latest-part",
      "earlier-part",
    ]);
    expect(second.summaryBytes).toBe(
      second.summaries.reduce(
        (total, summary) => total + Buffer.byteLength(JSON.stringify(summary)),
        0,
      ),
    );
    expect(second.nextBeforeSeq).toBe(2);
    const third = repository.getReviewSummaryBatch(sessionId, {
      ...options,
      beforeSeq: second.nextBeforeSeq,
    });
    expect(third.summaries.map((summary) => summary.runId)).toEqual(["old"]);
    expect(third.exhausted).toBe(true);
    expect(third.nextBeforeSeq).toBeNull();

    const latest = repository.getReviewSummaryBatch(sessionId, {
      ...options,
      beforeSeq: first.nextBeforeSeq,
      latestOnly: true,
    });
    expect(latest.summaries.map((summary) => summary.runId)).toEqual(["latest-part"]);
    expect(latest.exhausted).toBe(false);
    expect(latest.nextBeforeSeq).toBeNull();
    const bounded = repository.getReviewSummaryBatch(sessionId, {
      ...options,
      beforeSeq: first.nextBeforeSeq,
      maxSummaryCount: 1,
    });
    expect(bounded.summaries.map((summary) => summary.runId)).toEqual(["latest-part"]);
    expect(bounded.truncated).toBe(true);
    expect(bounded.nextBeforeSeq).toBeNull();
    const probe = repository.getReviewSummaryBatch(sessionId, {
      ...options,
      beforeSeq: first.nextBeforeSeq,
      maxSummaryCount: 0,
      maxSummaryBytes: 0,
    });
    expect(probe).toMatchObject({ summaries: [], truncated: true, nextBeforeSeq: null });
  });

  it("reports incomplete review scans for oversized or malformed messages before older summaries", () => {
    const oldest = insertMessage(1, "assistant", "placeholder");
    const large = insertMessage(2, "assistant", "x".repeat(400));
    insertMessage(3, "user", "small");
    database
      .prepare("update messages set parts_json = ? where id = ?")
      .run(
        JSON.stringify([{ type: "run_summary", summary: { runId: "old", fileChanges: [] } }]),
        oldest.id,
      );
    const options = {
      beforeSeq: null,
      maxMessages: 64,
      maxSourceBytes: 100,
      maxSummaryCount: 20,
      maxSummaryBytes: 1000,
      latestOnly: true,
    };
    const first = repository.getReviewSummaryBatch(sessionId, options);
    expect(first).toMatchObject({
      summaries: [],
      nextBeforeSeq: 3,
      exhausted: false,
      truncated: false,
    });
    const oversized = repository.getReviewSummaryBatch(sessionId, {
      ...options,
      beforeSeq: first.nextBeforeSeq,
    });
    expect(oversized).toMatchObject({ summaries: [], truncated: true, nextBeforeSeq: null });
    database.prepare("update messages set parts_json = ? where id = ?").run("not-json", large.id);
    const malformed = repository.getReviewSummaryBatch(sessionId, {
      ...options,
      beforeSeq: first.nextBeforeSeq,
    });
    expect(malformed).toMatchObject({ summaries: [], truncated: true, nextBeforeSeq: null });
  });

  it("limits both a single review summary and cumulative returned summary bytes", () => {
    const row = insertMessage(1, "assistant", "placeholder");
    const part = (runId: string) => ({
      type: "run_summary",
      summary: {
        runId,
        fileChanges: [
          { path: `${"x".repeat(200)}.txt`, changeType: "modified", additions: 1, deletions: 0 },
        ],
      },
    });
    const older = part("older");
    const latest = part("latest");
    database
      .prepare("update messages set parts_json = ? where id = ?")
      .run(JSON.stringify([older, latest]), row.id);
    const options = {
      beforeSeq: null,
      maxMessages: 64,
      maxSourceBytes: 1024 * 1024,
      maxSummaryCount: 20,
      maxSummaryBytes: Buffer.byteLength(JSON.stringify(latest)) - 1,
      latestOnly: false,
    };
    const tooLarge = repository.getReviewSummaryBatch(sessionId, options);
    expect(tooLarge).toMatchObject({ summaries: [], truncated: true, summaryBytes: 0 });
    const latestProjectionBytes = Buffer.byteLength(
      JSON.stringify({ runId: latest.summary.runId, fileChanges: latest.summary.fileChanges }),
    );
    const cumulative = repository.getReviewSummaryBatch(sessionId, {
      ...options,
      maxSummaryBytes: latestProjectionBytes + Buffer.byteLength(JSON.stringify(older)) - 1,
    });
    expect(cumulative.summaries.map((summary) => summary.runId)).toEqual(["latest"]);
    expect(cumulative.summaryBytes).toBe(latestProjectionBytes);
    expect(cumulative.truncated).toBe(true);
  });

  it("iterates lightweight session metadata in the original ordering", () => {
    const parent = createSession("Parent");
    const child = repository.insertSession({
      title: "Child",
      parentSessionId: parent.id,
      providerId: null,
      modelId: null,
      agentProfileId: "primary",
      workspacePath: null,
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "request_approval",
      executionMode: "host",
      patchOnly: false,
    });
    repository.updateSession(parent.id, { pinned: true });
    repository.updateSession(child.id, { status: "running", archived: true });
    const expected = repository.listSessions().map((session) => ({
      id: session.id,
      workspacePath: session.workspacePath,
      parentSessionId: session.parentSessionId,
      status: session.status,
    }));
    expect([...repository.iterateSessionMemoryMetadata()]).toEqual(expected);
    expect(repository.getSessionMemoryMetadata(child.id)).toEqual(
      expected.find((session) => session.id === child.id),
    );
    expect(repository.getSessionMemoryMetadata("missing")).toBeNull();
  });
});
