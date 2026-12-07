import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessagePart, ModelConfig, SessionMessage } from "../../shared/domain";
import type { ProviderService } from "../providers/provider-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { ContextCompactionService } from "./context-compaction-service";
import { hostContextKey } from "./host-context";

vi.mock("../diagnostics/runtime-log", () => ({ recordRuntimeError: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

interface Checkpoint {
  id: string;
  throughSeq: number;
  throughId: string;
  summary: string;
  createdAt: string;
  omittedEarlierHistory?: boolean;
  segments?: Array<{ id: string; summary: string; createdAt: string }>;
}

function fixture() {
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  repository.setSetting("models.retry", { maxRetries: 0 });
  const provider = repository.insertProvider({
    name: "Fixture",
    baseUrl: "https://fixture.invalid/v1",
    protocol: "openai_responses",
    authMode: "bearer",
    customHeaderName: null,
  });
  repository.insertModel({
    providerId: provider.id,
    modelId: "summary-model",
    displayName: "Summary model",
    contextWindow: 32000,
    maxOutputTokens: 2048,
    inputModalities: ["text"],
    outputModalities: ["text"],
    toolCalls: true,
    parallelToolCalls: false,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  const model = repository.getProvider(provider.id)?.models[0] as ModelConfig;
  const session = repository.insertSession({
    title: "Long history",
    providerId: provider.id,
    modelId: model.id,
    agentProfileId: "primary",
    workspacePath: null,
    systemPrompt: "Preserve the task and its constraints.",
    reasoningLevel: null,
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: false,
  });
  const providers = { getActiveApiKey: () => "fixture-key" } as unknown as ProviderService;
  const service = new ContextCompactionService(
    repository,
    providers,
    `${process.cwd()}/resources/prompts`,
    vi.fn(),
  );
  const insert = database.prepare(
    "insert into messages (id, session_id, seq, role, parts_json, created_at) values (?, ?, ?, ?, ?, ?)",
  );
  let sequence = 0;
  const append = (role: SessionMessage["role"], parts: MessagePart[]) => {
    const seq = ++sequence;
    const id = `history-${seq}`;
    insert.run(id, session.id, seq, role, JSON.stringify(parts), "2026-01-01T00:00:00.000Z");
    return { id, seq };
  };
  const appendText = (index: number, role: SessionMessage["role"] = "assistant") =>
    append(role, [
      {
        type: "text",
        text: `HISTORY_ENTRY_${String(index).padStart(4, "0")}: ${"Verified facts and task evidence. ".repeat(3)}`,
      },
    ]);
  const checkpointKey = `context.checkpoint.${session.id}`;
  const readCheckpoint = () => repository.getSetting(checkpointKey) as Checkpoint | null;
  const seedCheckpoint = (through: { id: string; seq: number }): Checkpoint => {
    const saved = {
      id: "prior-checkpoint",
      throughSeq: through.seq,
      throughId: through.id,
      summary: "Earlier verified constraints and facts.",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    repository.setSetting(checkpointKey, saved);
    return saved;
  };
  const input = {
    session,
    provider,
    model,
    systemPrompt: "Test system",
    tools: [],
    runId: "bounded-run",
    signal: new AbortController().signal,
  };
  return {
    database,
    repository,
    session,
    service,
    input,
    append,
    appendText,
    checkpointKey,
    readCheckpoint,
    seedCheckpoint,
  };
}

function response(text = "Verified history, original constraints and unfinished work."): Response {
  return new Response(
    [
      { type: "response.output_text.delta", delta: text },
      {
        type: "response.completed",
        response: { usage: { input_tokens: 100, output_tokens: 30 } },
      },
    ]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

function countMessages(f: ReturnType<typeof fixture>): number {
  const row = f.database
    .prepare("select count(*) as count from messages where session_id = ?")
    .get(f.session.id) as { count: number };
  return row.count;
}

describe("bounded progressive context compaction", () => {
  it("summarizes multiple windows in order without loading or deleting the full history", async () => {
    const f = fixture();
    for (let index = 1; index <= 1100; index++) f.appendText(index);
    f.append("user", [{ type: "text", text: "LATEST_USER_REQUEST" }]);
    const page = vi.spyOn(f.repository, "compactionHistoryPage");
    const allMessages = vi.spyOn(f.repository, "getMessages");
    const bodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, options: RequestInit) => {
        bodies.push(String(options.body));
        return response();
      }),
    );
    try {
      const result = await f.service.prepare(f.input);
      expect(bodies.length).toBeGreaterThanOrEqual(2);
      const requests = bodies.join("\n");
      for (const index of [1, 256, 257, 512])
        expect(requests).toContain(`HISTORY_ENTRY_${String(index).padStart(4, "0")}`);
      expect(requests).toContain("Previous summary:");
      expect(page.mock.calls[0]?.[1]).toBe(0);
      expect(page.mock.calls.some((call) => call[1] >= 256)).toBe(true);
      for (const call of page.mock.calls) {
        expect(call[2]).toBeLessThanOrEqual(256);
        expect(call[3]).toBeLessThanOrEqual(8 * 1024 * 1024);
      }
      expect(allMessages).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).toContain("LATEST_USER_REQUEST");
      expect(f.readCheckpoint()?.throughSeq).toBeGreaterThanOrEqual(512);
      expect(countMessages(f)).toBe(1101);
    } finally {
      f.database.close();
    }
  });

  it("batches a normal 5000-message history without omitting its original constraints", async () => {
    const f = fixture();
    for (let index = 1; index <= 5000; index++) f.appendText(index);
    f.append("user", [{ type: "text", text: "LATEST_NORMAL_CONSTRAINT" }]);
    const requests: string[] = [];
    const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
      requests.push(String(options.body));
      return response("Prior verified constraints and completed work.");
    });
    vi.stubGlobal("fetch", fetcher);
    const fullHistory = vi.spyOn(f.repository, "getMessages");
    try {
      const result = await f.service.prepare(f.input);
      expect(fetcher.mock.calls.length).toBeLessThan(20);
      const inputAndTail = `${requests.join("\n")}\n${JSON.stringify(result)}`;
      for (const index of [1, 1000, 2000, 3000, 4000, 5000])
        expect(inputAndTail).toContain(`HISTORY_ENTRY_${String(index).padStart(4, "0")}`);
      expect(inputAndTail).toContain("LATEST_NORMAL_CONSTRAINT");
      expect(f.readCheckpoint()?.omittedEarlierHistory).toBeUndefined();
      expect(countMessages(f)).toBe(5001);
      expect(fullHistory).not.toHaveBeenCalled();
    } finally {
      f.database.close();
    }
  });

  it("emits strictly ordered imported-history context states even within one clock tick", async () => {
    const f = fixture();
    f.repository.setSetting(`history.import.${f.session.id}`, { source: "fixture" });
    for (let index = 1; index <= 1600; index++) f.appendText(index);
    f.append("user", [{ type: "text", text: "ORDERED_CONTEXT_STATES" }]);
    const events: Array<{ state: string; updatedAt: string }> = [];
    const service = new ContextCompactionService(
      f.repository,
      { getActiveApiKey: () => "fixture-key" } as unknown as ProviderService,
      `${process.cwd()}/resources/prompts`,
      (event) => {
        if (event.type === "context_updated") events.push(event.context);
      },
    );
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response()),
    );
    try {
      await service.prepare(f.input);
      const states = events.map((event) => event.state);
      expect(states).toContain("ready");
      expect(states).toContain("compacting");
      expect(states.at(-1)).toBe("ready");
      const times = events.map((event) => Date.parse(event.updatedAt));
      expect(times.every((time, index) => index === 0 || time > (times[index - 1] ?? 0))).toBe(
        true,
      );
      expect(service.state(f.session.id)?.updatedAt).toBe(events.at(-1)?.updatedAt);
    } finally {
      f.database.close();
    }
  });

  it("honors cancellation while collecting ordinary-history pages before sending a summary", async () => {
    const f = fixture();
    for (let index = 1; index <= 2000; index++) f.appendText(index);
    f.append("user", [{ type: "text", text: "STOP_BEFORE_SUMMARY" }]);
    const controller = new AbortController();
    const readPage = f.repository.compactionHistoryPage.bind(f.repository);
    let reads = 0;
    vi.spyOn(f.repository, "compactionHistoryPage").mockImplementation((...args) => {
      const page = readPage(...args);
      if (++reads === 2) controller.abort(new Error("Stopped during page collection"));
      return page;
    });
    const fetcher = vi.fn(async () => response());
    vi.stubGlobal("fetch", fetcher);
    try {
      await expect(f.service.prepare({ ...f.input, signal: controller.signal })).rejects.toThrow(
        "Stopped during page collection",
      );
      expect(fetcher).not.toHaveBeenCalled();
      expect(f.readCheckpoint()).toBeNull();
      expect(countMessages(f)).toBe(2001);
    } finally {
      f.database.close();
    }
  });

  it("limits actual summary requests across windows and retries, retains checkpoints, and resumes on a new run", async () => {
    const f = fixture();
    const pageSize = 256;
    const historyCount = 40 * pageSize;
    f.repository.setSetting("models.retry", { maxRetries: 1 });
    for (let index = 1; index <= historyCount; index++)
      f.append("assistant", [
        { type: "text", text: `Verified evidence ${index}. ${"relevant information ".repeat(35)}` },
      ]);
    f.append("user", [{ type: "text", text: "CONTINUE_AFTER_REQUEST_BUDGET" }]);
    const messagesDigest = () => {
      const hash = createHash("sha256");
      for (const row of f.database
        .prepare(
          "select id, session_id, seq, role, parts_json, created_at from messages where session_id = ? order by seq",
        )
        .iterate(f.session.id))
        hash.update(JSON.stringify(row));
      return hash.digest("hex");
    };
    const originalDigest = messagesDigest();
    const commit = vi.spyOn(f.repository, "commitCompactionCheckpoint");
    let attempts = 0;
    const fetcher = vi.fn(async () => {
      attempts++;
      return attempts % 2 === 1
        ? new Response("Temporary fixture failure", {
            status: 503,
            headers: { "retry-after-ms": "0" },
          })
        : response();
    });
    vi.stubGlobal("fetch", fetcher);
    try {
      await expect(f.service.prepare(f.input)).rejects.toThrow(/达到 128 次模型请求预算/);
      expect(fetcher).toHaveBeenCalledTimes(128);
      const positions = commit.mock.calls.map((call) => (call[3] as Checkpoint).throughSeq);
      expect(positions.length).toBeGreaterThan(0);
      expect(positions.every((seq, index) => seq > (positions[index - 1] ?? 0))).toBe(true);
      const saved = f.readCheckpoint();
      expect(saved?.throughSeq).toBe(positions.at(-1));
      expect(saved?.throughSeq).toBeLessThan(historyCount);
      expect(countMessages(f)).toBe(historyCount + 1);
      expect(messagesDigest()).toBe(originalDigest);

      fetcher.mockImplementation(async () => response("Resumed after the request budget."));
      const resumed = await f.service.prepare({ ...f.input, runId: "resume-after-budget" });
      expect(fetcher.mock.calls.length).toBeGreaterThan(128);
      expect(commit.mock.calls.length).toBeGreaterThan(positions.length);
      const lastCommit = commit.mock.calls.at(-1);
      if (!lastCommit) throw new Error("Missing resumed checkpoint commit");
      expect((lastCommit[3] as Checkpoint).throughSeq).toBeGreaterThan(saved?.throughSeq ?? 0);
      expect(f.readCheckpoint()?.throughSeq).toBe((lastCommit[3] as Checkpoint).throughSeq);
      expect(JSON.stringify(resumed)).toContain("CONTINUE_AFTER_REQUEST_BUDGET");
      expect(countMessages(f)).toBe(historyCount + 1);
      expect(messagesDigest()).toBe(originalDigest);
    } finally {
      f.database.close();
    }
  }, 120_000);

  it("reuses an existing checkpoint, its latest user and the valid host baseline without rereading the prefix", async () => {
    const f = fixture();
    const rows = Array.from({ length: 1120 }, (_, index) =>
      f.appendText(index + 1, index === 1049 ? "user" : "assistant"),
    );
    const through = rows[1079];
    if (!through) throw new Error("Missing checkpoint anchor");
    f.seedCheckpoint(through);
    const fact = (id: string, anchorId: string | null, section: string, text: string) => ({
      id,
      anchorId,
      section,
      text,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    f.repository.setSetting(hostContextKey(f.session.id), [
      fact("memory", null, "memory", "MEMORY_BASELINE"),
      fact("old-plan", rows[59]?.id ?? null, "plan", "SUPERSEDED_PLAN"),
      fact("new-plan", rows[1039]?.id ?? null, "plan", "LATEST_PLAN"),
      fact("missing", "deleted-anchor", "plan", "MISSING_PLAN"),
      fact("later", rows[1099]?.id ?? null, "coding", "TAIL_HOST_FACT"),
    ]);
    const page = vi.spyOn(f.repository, "compactionHistoryPage");
    const allMessages = vi.spyOn(f.repository, "getMessages");
    const fetcher = vi.fn(async () => response());
    vi.stubGlobal("fetch", fetcher);
    try {
      const result = await f.service.prepare(f.input);
      const text = JSON.stringify(result);
      expect(text).toContain("Earlier verified constraints and facts.");
      expect(text).toContain("HISTORY_ENTRY_1050");
      expect(text).toContain("HISTORY_ENTRY_1081");
      expect(text).toContain("MEMORY_BASELINE");
      expect(text).toContain("LATEST_PLAN");
      expect(text).toContain("TAIL_HOST_FACT");
      expect(text).not.toContain("SUPERSEDED_PLAN");
      expect(text).not.toContain("MISSING_PLAN");
      expect(text).not.toContain("HISTORY_ENTRY_0001");
      expect(page.mock.calls.length).toBeGreaterThan(0);
      expect(page.mock.calls.every((call) => call[1] >= through.seq)).toBe(true);
      expect(allMessages).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();
      expect(countMessages(f)).toBe(1120);
    } finally {
      f.database.close();
    }
  });

  it("does not reread a small checkpointed history when publishing request usage", async () => {
    const f = fixture();
    const rows = Array.from({ length: 300 }, (_, index) => f.appendText(index + 1));
    const through = rows[279];
    if (!through) throw new Error("Missing checkpoint anchor");
    f.seedCheckpoint(through);
    f.append("user", [{ type: "text", text: "SMALL_HISTORY_TAIL" }]);
    const allMessages = vi.spyOn(f.repository, "getMessages");
    const page = vi.spyOn(f.repository, "compactionHistoryPage");
    const fetcher = vi.fn(async () => response());
    vi.stubGlobal("fetch", fetcher);
    try {
      const result = await f.service.prepare(f.input);
      expect(JSON.stringify(result)).toContain("SMALL_HISTORY_TAIL");
      expect(page.mock.calls.every((call) => call[1] >= through.seq)).toBe(true);
      expect(allMessages).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();
      expect(countMessages(f)).toBe(301);
    } finally {
      f.database.close();
    }
  });

  it.each(["failure", "cancellation"] as const)(
    "retains the last committed checkpoint after a later window ends in %s and resumes there",
    async (outcome) => {
      const f = fixture();
      for (let index = 1; index <= 1600; index++) f.appendText(index);
      f.append("user", [{ type: "text", text: "CONTINUE_AFTER_FAILURE" }]);
      const controller = new AbortController();
      let savedBeforeFailure: Checkpoint | null = null;
      const fetcher = vi.fn(async () => {
        const checkpoint = f.readCheckpoint();
        if (!checkpoint) return response();
        savedBeforeFailure = structuredClone(checkpoint);
        if (outcome === "cancellation") controller.abort(new Error("Fixture cancellation"));
        return new Response("Fixture summary unavailable", { status: 503 });
      });
      vi.stubGlobal("fetch", fetcher);
      const page = vi.spyOn(f.repository, "compactionHistoryPage");
      try {
        await expect(
          f.service.prepare({ ...f.input, signal: controller.signal, manual: true }),
        ).rejects.toThrow();
        expect(savedBeforeFailure).not.toBeNull();
        const saved = savedBeforeFailure as unknown as Checkpoint;
        expect(saved.throughSeq).toBeGreaterThan(0);
        expect(saved.throughSeq).toBeLessThan(1600);
        expect(f.readCheckpoint()).toEqual(saved);
        expect(countMessages(f)).toBe(1601);

        fetcher.mockImplementation(async () => response("Resumed verified summary."));
        page.mockClear();
        const resumed = await f.service.prepare({
          ...f.input,
          runId: "resumed-run",
          signal: new AbortController().signal,
        });
        expect(page.mock.calls[0]?.[1]).toBe(saved.throughSeq);
        expect(JSON.stringify(resumed)).toContain("CONTINUE_AFTER_FAILURE");
        expect(f.readCheckpoint()?.throughSeq).toBeGreaterThan(saved.throughSeq);
        expect(countMessages(f)).toBe(1601);
      } finally {
        f.database.close();
      }
    },
  );

  it.each(["old message", "newer checkpoint", "host context"] as const)(
    "rejects a stale summary when a concurrent request changes the %s",
    async (change) => {
      const f = fixture();
      const original = f.appendText(1, "user");
      const prior = f.seedCheckpoint(original);
      for (let index = 2; index <= 560; index++) f.appendText(index);
      f.append("user", [{ type: "text", text: "CURRENT_REQUEST" }]);
      const hostKey = hostContextKey(f.session.id);
      const host = [
        {
          id: "host-fact",
          anchorId: original.id,
          section: "plan",
          text: "Original host state.",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ];
      f.repository.setSetting(hostKey, host);
      let requestStarted!: () => void;
      let releaseRequest!: () => void;
      const started = new Promise<void>((resolve) => {
        requestStarted = resolve;
      });
      const release = new Promise<void>((resolve) => {
        releaseRequest = resolve;
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          requestStarted();
          await release;
          return response("STALE_SUMMARY_MUST_NOT_COMMIT");
        }),
      );
      try {
        const pending = f.service.prepare({ ...f.input, manual: true });
        const failed = expect(pending).rejects.toThrow(/变化|过期/);
        await started;
        const replacement = { ...prior, id: "newer-checkpoint", summary: "Newer valid summary." };
        const updatedHost = [{ ...host[0], text: "New host state." }];
        if (change === "old message") {
          f.database
            .prepare("update messages set parts_json = ? where session_id = ? and id = ?")
            .run(
              JSON.stringify([{ type: "text", text: "Changed old message." }]),
              f.session.id,
              original.id,
            );
        } else if (change === "newer checkpoint") {
          f.repository.setSetting(f.checkpointKey, replacement);
        } else {
          f.repository.setSetting(hostKey, updatedHost);
        }
        releaseRequest();
        await failed;
        expect(f.readCheckpoint()).toEqual(change === "newer checkpoint" ? replacement : prior);
        expect(f.repository.getSetting(hostKey)).toEqual(
          change === "host context" ? updatedHost : host,
        );
        expect(JSON.stringify(f.readCheckpoint())).not.toContain("STALE_SUMMARY_MUST_NOT_COMMIT");
        expect(countMessages(f)).toBe(561);
      } finally {
        releaseRequest();
        f.database.close();
      }
    },
  );

  it("does not return stale history when the checkpoint transaction itself fails", async () => {
    const f = fixture();
    f.repository.setSetting("plugins.tokenSaver", {
      enabled: true,
      historySummaries: true,
      minimumSummaryTokens: 1024,
      deduplicate: false,
    });
    for (let index = 0; index < 10; index++) {
      f.append("assistant", [{ type: "text", text: `Old explanation ${index}. `.repeat(100) }]);
      f.append("user", [{ type: "text", text: `New turn ${index}` }]);
    }
    const commit = vi.spyOn(f.repository, "commitCompactionCheckpoint").mockImplementation(() => {
      throw new Error("SQLITE_BUSY_SNAPSHOT");
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response()),
    );
    try {
      await expect(f.service.prepare({ ...f.input, manual: true })).rejects.toThrow(/无法安全提交/);
      expect(commit).toHaveBeenCalledOnce();
      expect(f.readCheckpoint()).toBeNull();
      expect(countMessages(f)).toBe(20);
    } finally {
      f.database.close();
    }
  });

  it("never commits a checkpoint between calls and their results when a tool group crosses a page", async () => {
    const f = fixture();
    for (let index = 1; index <= 254; index++) f.appendText(index);
    for (const callId of ["cross-page-a", "cross-page-b"])
      f.append("assistant", [
        { type: "tool_call", name: "read_file", callId, arguments: "{}", status: "completed" },
      ]);
    for (const callId of ["cross-page-a", "cross-page-b"])
      f.append("tool", [
        { type: "tool_result", callId, output: "Verified evidence", isError: false },
      ]);
    for (let index = 259; index <= 558; index++) f.appendText(index);
    f.append("user", [{ type: "text", text: "AFTER_TOOLS" }]);
    const commit = vi.spyOn(f.repository, "commitCompactionCheckpoint");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response()),
    );
    try {
      const result = await f.service.prepare(f.input);
      const positions = commit.mock.calls.map((call) => (call[3] as Checkpoint).throughSeq);
      expect(positions.some((seq) => seq >= 258)).toBe(true);
      expect(positions.every((seq) => seq < 255 || seq >= 258)).toBe(true);
      expect(JSON.stringify(result)).toContain("AFTER_TOOLS");
      expect(countMessages(f)).toBe(559);
    } finally {
      f.database.close();
    }
  });

  it("allows a completed tool call ID to be reused in a later checkpoint window", async () => {
    const f = fixture();
    const appendGroup = () => {
      f.append("assistant", [
        {
          type: "tool_call",
          name: "read_file",
          callId: "reused-call-id",
          arguments: "{}",
          status: "completed",
        },
      ]);
      f.append("tool", [
        {
          type: "tool_result",
          callId: "reused-call-id",
          output: "Completed evidence",
          isError: false,
        },
      ]);
    };
    appendGroup();
    for (let index = 3; index <= 256; index++) f.appendText(index);
    appendGroup();
    for (let index = 259; index <= 558; index++) f.appendText(index);
    f.append("user", [{ type: "text", text: "CONTINUE_AFTER_REUSED_CALL" }]);
    const fetcher = vi.fn(async () => response());
    vi.stubGlobal("fetch", fetcher);
    try {
      const result = await f.service.prepare(f.input);
      expect(fetcher).toHaveBeenCalled();
      expect(f.readCheckpoint()?.throughSeq).toBeGreaterThanOrEqual(256);
      expect(JSON.stringify(result)).toContain("reused-call-id");
      expect(JSON.stringify(result)).toContain("CONTINUE_AFTER_REUSED_CALL");
      expect(countMessages(f)).toBe(559);
    } finally {
      f.database.close();
    }
  });

  it("stops explicitly for a cross-page tool group that reaches the end without a result", async () => {
    const f = fixture();
    f.append("assistant", [
      {
        type: "tool_call",
        name: "read_file",
        callId: "never-completed",
        arguments: "{}",
        status: "pending",
      },
    ]);
    for (let index = 2; index <= 320; index++) f.appendText(index);
    f.append("user", [{ type: "text", text: "DO_NOT_SEND_INCOMPLETE_TOOLS" }]);
    const fetcher = vi.fn(async () => response());
    vi.stubGlobal("fetch", fetcher);
    try {
      await expect(f.service.prepare(f.input)).rejects.toThrow(/工具调用|闭合|完成/);
      expect(fetcher).not.toHaveBeenCalled();
      expect(f.readCheckpoint()).toBeNull();
      expect(countMessages(f)).toBe(321);
    } finally {
      f.database.close();
    }
  });

  it("rejects a single history message above the reading budget without discarding it", async () => {
    const f = fixture();
    const oversized = f.append("assistant", [{ type: "text", text: "x".repeat(8 * 1024 * 1024) }]);
    f.append("user", [{ type: "text", text: "CURRENT_SHORT_REQUEST" }]);
    const fetcher = vi.fn(async () => response());
    vi.stubGlobal("fetch", fetcher);
    try {
      await expect(f.service.prepare(f.input)).rejects.toThrow(/单条历史消息|读取预算/);
      expect(fetcher).not.toHaveBeenCalled();
      expect(f.readCheckpoint()).toBeNull();
      expect(countMessages(f)).toBe(2);
      const stored = f.database
        .prepare("select octet_length(parts_json) as bytes from messages where id = ?")
        .get(oversized.id) as { bytes: number };
      expect(stored.bytes).toBeGreaterThan(8 * 1024 * 1024);
    } finally {
      f.database.close();
    }
  });

  it("summarizes a bounded recent fragment of imported history once and persists the omitted range", async () => {
    const f = fixture();
    f.repository.setSetting(`history.import.${f.session.id}`, { source: "fixture" });
    for (let index = 1; index <= 3000; index++) f.appendText(index);
    f.append("user", [{ type: "text", text: "LATEST_IMPORTED_USER" }]);
    const page = vi.spyOn(f.repository, "compactionRecentHistoryPage");
    const allMessages = vi.spyOn(f.repository, "getMessages");
    const bodies: string[] = [];
    const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
      bodies.push(String(options.body));
      return response("Recent verified summary.");
    });
    vi.stubGlobal("fetch", fetcher);
    try {
      const result = await f.service.prepare(f.input);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(bodies[0]).toContain("History fragment 1:");
      expect(bodies[0]).not.toContain("LATEST_IMPORTED_USER");
      expect(bodies[0]).not.toContain("HISTORY_ENTRY_0001");
      expect(JSON.stringify(result)).toContain("LATEST_IMPORTED_USER");
      expect(JSON.stringify(result)).toContain("部分更早历史未纳入摘要");
      expect(f.readCheckpoint()?.omittedEarlierHistory).toBe(true);
      expect(f.readCheckpoint()?.throughSeq).toBeLessThan(3001);
      expect(page.mock.calls.every((call) => call[2] <= 256 && call[3] <= 8 * 1024 * 1024)).toBe(
        true,
      );
      expect(allMessages).not.toHaveBeenCalled();
      expect(countMessages(f)).toBe(3001);

      const resumed = await f.service.prepare({ ...f.input, runId: "after-imported-summary" });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(JSON.stringify(resumed)).toContain("部分更早历史未纳入摘要");
    } finally {
      f.database.close();
    }
  });

  it("keeps an earlier checkpoint and the current host baseline with a smaller summary model", async () => {
    const f = fixture();
    f.repository.setSetting(`history.import.${f.session.id}`, { source: "fixture" });
    const first = f.appendText(1, "user");
    const prior = f.seedCheckpoint(first);
    let hostAnchor = first;
    for (let index = 2; index <= 3000; index++) {
      const row = f.appendText(index);
      if (index === 1400) hostAnchor = row;
    }
    f.repository.setSetting(hostContextKey(f.session.id), [
      {
        id: "host-plan",
        anchorId: hostAnchor.id,
        section: "plan",
        text: "LATEST_HOST_PLAN",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    f.append("user", [{ type: "text", text: "LATEST_USER_AFTER_CHECKPOINT" }]);
    f.repository.insertModel({
      providerId: f.input.provider.id,
      modelId: "small-summary-model",
      displayName: "Small summary",
      contextWindow: 8192,
      maxOutputTokens: 1024,
      inputModalities: ["text"],
      outputModalities: ["text"],
      toolCalls: true,
      parallelToolCalls: false,
      reasoningLevels: [],
      anthropicNoneBehavior: "disabled",
    });
    const small = f.repository
      .getProvider(f.input.provider.id)
      ?.models.find((model) => model.modelId === "small-summary-model");
    if (!small) throw new Error("Missing small summary model");
    f.service.setGlobalModel({ providerId: f.input.provider.id, modelId: small.id });
    const bodies: string[] = [];
    const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
      bodies.push(String(options.body));
      return response("Recent summary from smaller model.");
    });
    vi.stubGlobal("fetch", fetcher);
    try {
      const result = await f.service.prepare(f.input);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(bodies[0]).toContain("LATEST_HOST_PLAN");
      expect(bodies[0]).toContain(prior.summary);
      expect(bodies[0]).not.toContain("LATEST_USER_AFTER_CHECKPOINT");
      expect(f.readCheckpoint()?.segments?.[0]?.summary).toBe(prior.summary);
      expect(f.readCheckpoint()?.omittedEarlierHistory).toBe(true);
      expect(JSON.stringify(result)).toContain("LATEST_HOST_PLAN");
      expect(JSON.stringify(result)).toContain("LATEST_USER_AFTER_CHECKPOINT");
      expect(countMessages(f)).toBe(3001);
    } finally {
      f.database.close();
    }
  });

  it("skips an oversized old boundary only when there is actual recent history to summarize", async () => {
    const f = fixture();
    f.repository.setSetting(`history.import.${f.session.id}`, { source: "fixture" });
    f.append("assistant", [{ type: "text", text: "x".repeat(8 * 1024 * 1024) }]);
    for (let index = 1; index <= 200; index++)
      f.append("assistant", [{ type: "text", text: `RECENT_${index}: ${"a".repeat(2000)}` }]);
    f.append("user", [{ type: "text", text: "CURRENT_USER" }]);
    const fetcher = vi.fn(async () => response("Actual recent history summary."));
    vi.stubGlobal("fetch", fetcher);
    try {
      const result = await f.service.prepare(f.input);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(f.readCheckpoint()?.omittedEarlierHistory).toBe(true);
      expect(JSON.stringify(result)).toContain("CURRENT_USER");
      expect(countMessages(f)).toBe(202);
    } finally {
      f.database.close();
    }
  });

  it("does not claim success when an oversized old message leaves only the current user", async () => {
    const f = fixture();
    f.repository.setSetting(`history.import.${f.session.id}`, { source: "fixture" });
    f.append("assistant", [{ type: "text", text: "x".repeat(8 * 1024 * 1024) }]);
    f.append("user", [{ type: "text", text: "CURRENT_USER_ONLY" }]);
    const fetcher = vi.fn(async () => response());
    vi.stubGlobal("fetch", fetcher);
    try {
      await expect(f.service.prepare(f.input)).rejects.toThrow(/无法安全摘要|无法完整纳入/);
      expect(fetcher).not.toHaveBeenCalled();
      expect(f.readCheckpoint()).toBeNull();
      expect(countMessages(f)).toBe(2);
    } finally {
      f.database.close();
    }
  });

  it("summarizes completed work after the latest user without changing its original request", async () => {
    const f = fixture();
    f.repository.setSetting(`history.import.${f.session.id}`, { source: "fixture" });
    const request = "LATEST_UNCHANGED_REQUEST: preserve the workspace and require approval.";
    const user = f.append("user", [{ type: "text", text: request }]);
    f.append("assistant", [
      {
        type: "tool_call",
        name: "read_file",
        callId: "large-complete",
        arguments: "{}",
        status: "completed",
      },
    ]);
    f.append("tool", [
      {
        type: "tool_result",
        callId: "large-complete",
        output: "COMPLETED_EVIDENCE ".repeat(5000),
        isError: false,
      },
    ]);
    const fetcher = vi.fn(async () =>
      response("The completed read provided evidence, no write was authorized."),
    );
    vi.stubGlobal("fetch", fetcher);
    try {
      const result = await f.service.prepare({
        ...f.input,
        systemPrompt: 'FIXED_PERMISSION "'.repeat(900),
      });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(result.find((message) => message.id === user.id)?.parts).toEqual([
        { type: "text", text: request },
      ]);
      expect(
        result
          .flatMap((message) => message.parts)
          .some((part) => part.type === "tool_call" || part.type === "tool_result"),
      ).toBe(false);
      expect(f.readCheckpoint()?.throughSeq).toBe(3);
      expect(countMessages(f)).toBe(3);
    } finally {
      f.database.close();
    }
  });

  it("shrinks the optional summary allowance instead of rejecting a fitting protected input", async () => {
    const f = fixture();
    f.repository.setSetting(`history.import.${f.session.id}`, { source: "fixture" });
    for (let index = 0; index < 10; index++)
      f.append("assistant", [{ type: "text", text: "h".repeat(2000) }]);
    const text = "CURRENT".repeat(6000);
    const latest = f.append("user", [{ type: "text", text }]);
    const requests: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, options: RequestInit) => {
        requests.push(JSON.parse(String(options.body)) as Record<string, unknown>);
        return response("Verified historical constraints; latest request is retained in full.");
      }),
    );
    try {
      const result = await f.service.prepare({ ...f.input, systemPrompt: "FIXED".repeat(10000) });
      expect(requests).toHaveLength(1);
      expect(requests[0]?.max_output_tokens).toBeGreaterThanOrEqual(64);
      expect(requests[0]?.max_output_tokens).toBeLessThan(2048);
      expect(JSON.stringify(requests[0])).toContain("20%");
      expect(result.find((message) => message.id === latest.id)?.parts).toEqual([
        { type: "text", text },
      ]);
      expect(f.service.state(f.session.id)?.usedTokens).toBeLessThanOrEqual(27200);
      expect(countMessages(f)).toBe(11);
    } finally {
      f.database.close();
    }
  });

  it("segments a fully observed closed tool group for a smaller compactor without forwarding partial tools", async () => {
    const f = fixture();
    f.repository.setSetting(`history.import.${f.session.id}`, { source: "fixture" });
    f.repository.insertModel({
      providerId: f.input.provider.id,
      modelId: "small-independent-compactor",
      displayName: "Small independent compactor",
      contextWindow: 4096,
      maxOutputTokens: 512,
      inputModalities: ["text"],
      outputModalities: ["text"],
      toolCalls: false,
      parallelToolCalls: false,
      reasoningLevels: [],
      anthropicNoneBehavior: "disabled",
    });
    const small = f.repository
      .getProvider(f.input.provider.id)
      ?.models.find((entry) => entry.modelId === "small-independent-compactor") as ModelConfig;
    f.service.setGlobalModel({ providerId: f.input.provider.id, modelId: small.id });
    const text = "LATEST_TOOL_REQUEST: approval is required before any write.";
    const latest = f.append("user", [{ type: "text", text }]);
    f.append("assistant", [
      {
        type: "tool_call",
        name: "read_file",
        callId: "complete-large",
        arguments: "{}",
        status: "completed",
      },
    ]);
    f.append("tool", [
      {
        type: "tool_result",
        callId: "complete-large",
        output: `TOOL_HEAD ${"completed evidence ".repeat(6000)} TOOL_TAIL`,
        isError: false,
      },
    ]);
    const bodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, options: RequestInit) => {
        bodies.push(String(options.body));
        return response("Verified completed read-only evidence; write approval is still required.");
      }),
    );
    try {
      const result = await f.service.prepare({
        ...f.input,
        systemPrompt: "FIXED_PERMISSION ".repeat(900),
      });
      expect(bodies.length).toBeGreaterThan(1);
      expect(bodies.length).toBeLessThan(128);
      expect(bodies.join("\n")).toContain("TOOL_HEAD");
      expect(bodies.join("\n")).toContain("TOOL_TAIL");
      expect(result.find((message) => message.id === latest.id)?.parts).toEqual([
        { type: "text", text },
      ]);
      expect(
        result
          .flatMap((message) => message.parts)
          .some((part) => part.type === "tool_call" || part.type === "tool_result"),
      ).toBe(false);
      expect(f.readCheckpoint()?.throughSeq).toBe(3);
      expect(f.readCheckpoint()?.omittedEarlierHistory).toBeUndefined();
      expect(countMessages(f)).toBe(3);
    } finally {
      f.database.close();
    }
  });

  it("rebaselines eight saved segments before continuing a large imported tail", async () => {
    const f = fixture();
    f.repository.setSetting(`history.import.${f.session.id}`, { source: "fixture" });
    const through = f.appendText(1);
    const segments = Array.from({ length: 8 }, (_, index) => ({
      id: `segment-${index}`,
      summary: `OLD_CONSTRAINT_${index}`,
      createdAt: "2026-01-01T00:00:00.000Z",
    }));
    f.repository.setSetting(f.checkpointKey, {
      ...segments[7],
      segments,
      summary: segments.map((segment) => segment.summary).join("\n\n"),
      throughSeq: through.seq,
      throughId: through.id,
      omittedEarlierHistory: true,
    });
    for (let index = 2; index <= 2500; index++) f.appendText(index);
    const latest = f.append("user", [{ type: "text", text: "KEEP_CURRENT_REQUEST" }]);
    const bodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, options: RequestInit) => {
        bodies.push(String(options.body));
        return response("All eight earlier constraints and verified recent work.");
      }),
    );
    try {
      const result = await f.service.prepare(f.input);
      expect(bodies.length).toBeGreaterThan(0);
      for (let index = 0; index < 8; index++)
        expect(bodies.join("\n")).toContain(`OLD_CONSTRAINT_${index}`);
      expect(f.readCheckpoint()?.segments).toHaveLength(1);
      expect(f.readCheckpoint()?.omittedEarlierHistory).toBe(true);
      expect(result.find((message) => message.id === latest.id)?.parts).toEqual([
        { type: "text", text: "KEEP_CURRENT_REQUEST" },
      ]);
      expect(countMessages(f)).toBe(2501);
    } finally {
      f.database.close();
    }
  });

  it("uses an independent compactor's larger input window instead of the main-model ceiling", async () => {
    const f = fixture();
    f.repository.setSetting(`history.import.${f.session.id}`, { source: "fixture" });
    f.repository.insertModel({
      providerId: f.input.provider.id,
      modelId: "large-independent-compactor",
      displayName: "Large independent compactor",
      contextWindow: 128_000,
      maxOutputTokens: 2048,
      inputModalities: ["text"],
      outputModalities: ["text"],
      toolCalls: false,
      parallelToolCalls: false,
      reasoningLevels: [],
      anthropicNoneBehavior: "disabled",
    });
    const large = f.repository
      .getProvider(f.input.provider.id)
      ?.models.find((entry) => entry.modelId === "large-independent-compactor") as ModelConfig;
    f.service.setGlobalModel({ providerId: f.input.provider.id, modelId: large.id });
    const text = `LARGE_IMPORT_BEGIN ${"h".repeat(150_000)} LARGE_IMPORT_END`;
    f.append("assistant", [{ type: "text", text }]);
    const latest = f.append("user", [{ type: "text", text: "PRESERVE_LATEST" }]);
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, options: RequestInit) => {
        requests.push(String(options.body));
        return response("Verified large imported history and current constraints.");
      }),
    );
    try {
      const result = await f.service.prepare(f.input);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toContain("large-independent-compactor");
      expect(requests[0]).toContain("LARGE_IMPORT_BEGIN");
      expect(requests[0]).toContain("LARGE_IMPORT_END");
      expect(f.readCheckpoint()?.omittedEarlierHistory).toBe(false);
      expect(result.find((message) => message.id === latest.id)?.parts).toEqual([
        { type: "text", text: "PRESERVE_LATEST" },
      ]);
      expect(countMessages(f)).toBe(2);
    } finally {
      f.database.close();
    }
  });

  it("advances a full summary baseline through an oversized imported excerpt before returning it", async () => {
    const f = fixture();
    const through = f.appendText(1);
    const segments = Array.from({ length: 8 }, (_, index) => ({
      id: `segment-${index}`,
      summary: `OLD_CONSTRAINT_${index}`,
      createdAt: "2026-01-01T00:00:00.000Z",
    }));
    f.repository.setSetting(f.checkpointKey, {
      ...segments[7],
      segments,
      summary: segments.map((segment) => segment.summary).join("\n\n"),
      throughSeq: through.seq,
      throughId: through.id,
    });
    const giant = f.append("assistant", [
      { type: "text", text: `EXCERPT_HEAD ${"x".repeat(1024 * 1024)} EXCERPT_TAIL` },
    ]);
    f.repository.setSetting(`history.import.${f.session.id}`, {
      source: "fixture",
      throughSeq: giant.seq,
      throughId: giant.id,
    });
    const latest = f.append("user", [{ type: "text", text: "LATEST_AFTER_LARGE_IMPORT" }]);
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, options: RequestInit) => {
        requests.push(String(options.body));
        return response(
          "Old verified constraints plus labeled head and tail; middle text was omitted.",
        );
      }),
    );
    try {
      const result = await f.service.prepare(f.input);
      expect(requests.length).toBeGreaterThan(0);
      expect(requests.join("\n")).toContain("EXCERPT_HEAD");
      expect(requests.join("\n")).toContain("EXCERPT_TAIL");
      expect(f.readCheckpoint()?.throughSeq).toBeGreaterThanOrEqual(giant.seq);
      expect(f.readCheckpoint()?.omittedEarlierHistory).toBe(true);
      expect(result.some((message) => message.id === giant.id)).toBe(false);
      expect(result.find((message) => message.id === latest.id)?.parts).toEqual([
        { type: "text", text: "LATEST_AFTER_LARGE_IMPORT" },
      ]);
      const firstRequests = requests.length;
      f.service.finishRun(f.session.id);
      await f.service.prepare({ ...f.input, runId: "after-rebase" });
      expect(requests).toHaveLength(firstRequests);
      expect(countMessages(f)).toBe(3);
    } finally {
      f.database.close();
    }
  });

  it("cancels a stalled summary hook without committing or sending a request", async () => {
    const f = fixture();
    f.repository.setSetting(`history.import.${f.session.id}`, { source: "fixture" });
    for (let index = 1; index <= 1600; index++) f.appendText(index);
    f.append("user", [{ type: "text", text: "STOP_SUMMARY" }]);
    const controller = new AbortController();
    let started!: () => void;
    const hookStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const fetcher = vi.fn(async () => response());
    vi.stubGlobal("fetch", fetcher);
    try {
      const pending = f.service.prepare({
        ...f.input,
        signal: controller.signal,
        beforeEachRequest: async () => {
          started();
          return await new Promise<string>(() => undefined);
        },
      });
      const rejected = expect(pending).rejects.toThrow("Stop hook");
      await hookStarted;
      controller.abort(new Error("Stop hook"));
      await rejected;
      expect(fetcher).not.toHaveBeenCalled();
      expect(f.readCheckpoint()).toBeNull();
      expect(countMessages(f)).toBe(1601);
    } finally {
      f.database.close();
    }
  });

  it("rejects a retry whose changed hook context exceeds the recent summary budget", async () => {
    const f = fixture();
    f.repository.setSetting(`history.import.${f.session.id}`, { source: "fixture" });
    f.repository.setSetting("models.retry", { maxRetries: 1 });
    for (let index = 1; index <= 1600; index++) f.appendText(index);
    f.append("user", [{ type: "text", text: "NO_OVERSIZED_RETRY" }]);
    let hooks = 0;
    const fetcher = vi.fn(
      async () =>
        new Response("Temporary fixture failure", {
          status: 503,
          headers: { "retry-after-ms": "0" },
        }),
    );
    vi.stubGlobal("fetch", fetcher);
    try {
      await expect(
        f.service.prepare({
          ...f.input,
          beforeEachRequest: async () => (++hooks === 1 ? "" : "x".repeat(120_000)),
        }),
      ).rejects.toThrow(/插件注入内容超过摘要请求预算/);
      expect(hooks).toBe(2);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(f.readCheckpoint()).toBeNull();
      expect(countMessages(f)).toBe(1601);
    } finally {
      f.database.close();
    }
  });
});
