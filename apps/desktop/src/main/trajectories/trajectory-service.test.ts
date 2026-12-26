import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalRequest } from "../../shared/domain";
import { loadTrajectoryHeaders } from "../../shared/trajectory-views";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { TrajectoryService } from "./trajectory-service";

describe("TrajectoryService metadata reads", () => {
  let database: ReturnType<typeof openDatabase>;
  let repository: Repository;
  let service: TrajectoryService;

  function createSession(title: string) {
    return repository.insertSession({
      title,
      providerId: null,
      modelId: null,
      agentProfileId: "primary",
      workspacePath: `C:\\Synthetic\\${title}`,
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "request_approval",
      executionMode: "host",
      patchOnly: false,
    }).id;
  }

  function insertEvent(input: {
    id: string;
    sessionId: string;
    runId: string;
    sequence: number;
    type: string;
    summary: string;
    payloadJson?: string;
    createdAt: string;
  }) {
    database
      .prepare(
        `insert into trajectories (
           id, session_id, run_id, sequence, type, summary, payload_json, created_at
         ) values (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.sessionId,
        input.runId,
        input.sequence,
        input.type,
        input.summary,
        input.payloadJson ?? JSON.stringify({ id: input.id }),
        input.createdAt,
      );
  }

  beforeEach(() => {
    database = openDatabase(":memory:");
    repository = new Repository(database);
    service = new TrajectoryService(repository);
  });

  afterEach(() => database.close());

  it("matches the legacy view while returning metadata without payloads", async () => {
    const sessionId = createSession("metadata");
    insertEvent({
      id: "old-1",
      sessionId,
      runId: "run-old",
      sequence: 1,
      type: "run_started",
      summary: "Agent 开始执行",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    insertEvent({
      id: "new-1",
      sessionId,
      runId: "run-new",
      sequence: 1,
      type: "run_started",
      summary: "Agent 开始执行",
      createdAt: "2026-01-01T00:00:01.000Z",
    });
    insertEvent({
      id: "new-2",
      sessionId,
      runId: "run-new",
      sequence: 2,
      type: "activity",
      summary: "读取文件",
      createdAt: "2026-01-01T00:00:02.000Z",
    });
    insertEvent({
      id: "new-3",
      sessionId,
      runId: "run-new",
      sequence: 3,
      type: "activity",
      summary: "读取文件",
      createdAt: "2026-01-01T00:00:03.000Z",
    });
    insertEvent({
      id: "new-4",
      sessionId,
      runId: "run-new",
      sequence: 4,
      type: "assistant_delta",
      summary: "模型输出文本",
      createdAt: "2026-01-01T00:00:04.000Z",
    });
    insertEvent({
      id: "new-5",
      sessionId,
      runId: "run-new",
      sequence: 5,
      type: "usage",
      summary: "更新 token 用量",
      createdAt: "2026-01-01T00:00:05.000Z",
    });
    insertEvent({
      id: "new-6",
      sessionId,
      runId: "run-new",
      sequence: 6,
      type: "run_completed",
      summary: "Agent 执行完成",
      createdAt: "2026-01-01T00:00:06.000Z",
    });

    const legacy = service.list(sessionId);
    const headers = await loadTrajectoryHeaders(
      async (cursor) => service.listHeaders(sessionId, cursor),
      () => true,
    );
    expect(headers).toEqual(
      legacy.map((trajectory) => ({
        ...trajectory,
        events: trajectory.events.map((event) => ({ ...event, payload: null })),
      })),
    );
    expect(headers.map((trajectory) => trajectory.runId)).toEqual(["run-new", "run-old"]);
    expect(headers[0]?.startedAt).toBe("2026-01-01T00:00:01.000Z");
    expect(headers[0]?.stepSummaries).toEqual(["Agent 开始执行", "读取文件", "Agent 执行完成"]);
    expect(
      headers.flatMap((trajectory) => trajectory.events).every((event) => event.payload === null),
    ).toBe(true);
  });

  it("preserves ordering and summaries across multiple metadata pages", async () => {
    const sessionId = createSession("paged");
    database.exec("begin");
    try {
      for (let index = 0; index < 520; index++) {
        insertEvent({
          id: `a-${index}`,
          sessionId,
          runId: "run-a",
          sequence: index + 1,
          type: "activity",
          summary: `A ${index}`,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index * 2)).toISOString(),
        });
        insertEvent({
          id: `b-${index}`,
          sessionId,
          runId: "run-b",
          sequence: index + 1,
          type: "activity",
          summary: `B ${index}`,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index * 2 + 1)).toISOString(),
        });
      }
      database.exec("commit");
    } catch (cause) {
      database.exec("rollback");
      throw cause;
    }

    let pages = 0;
    const headers = await loadTrajectoryHeaders(
      async (cursor) => {
        const page = service.listHeaders(sessionId, cursor);
        expect(page.events.length).toBeLessThanOrEqual(512);
        if (++pages === 1)
          insertEvent({
            id: "live",
            sessionId,
            runId: "run-b",
            sequence: 521,
            type: "activity",
            summary: "live",
            createdAt: "2026-01-02T00:00:00.000Z",
          });
        return page;
      },
      () => true,
    );
    expect(pages).toBe(3);
    expect(headers.map((trajectory) => trajectory.runId)).toEqual(["run-b", "run-a"]);
    expect(headers.map((trajectory) => trajectory.events.length)).toEqual([520, 520]);
    for (const trajectory of headers) {
      expect(trajectory.events.map((event) => event.sequence)).toEqual(
        Array.from({ length: 520 }, (_, index) => index + 1),
      );
      expect(trajectory.stepSummaries).toHaveLength(520);
    }
    expect(
      new Set(headers.flatMap((trajectory) => trajectory.events.map((event) => event.id))).size,
    ).toBe(1_040);
    expect(service.getRun(sessionId, "run-b")?.events.at(-1)?.id).toBe("live");
    let cancelledPages = 0;
    expect(
      await loadTrajectoryHeaders(
        async (cursor) => {
          cancelledPages++;
          return service.listHeaders(sessionId, cursor);
        },
        () => false,
      ),
    ).toEqual([]);
    expect(cancelledPages).toBe(1);
  });

  it("returns bounded fragments without cutting Unicode code points or the full export", () => {
    const sessionId = createSession("large");
    const value = `${"文".repeat(32766)}\u{20000}${"\u{20001}".repeat(41500)}`;
    insertEvent({
      id: "large",
      sessionId,
      runId: "r",
      sequence: 1,
      type: "activity",
      summary: "text",
      createdAt: "2026-01-01",
      payloadJson: JSON.stringify(value),
    });
    const pages = [0, 1, 2].map((page) => service.getPayload(sessionId, "r", "large", page));
    expect(pages.map((item) => item.hasMore)).toEqual([true, true, false]);
    expect(pages[0]?.text.endsWith("\u{20000}")).toBe(true);
    expect(pages.every((item) => Array.from(item.text).length <= 32768)).toBe(true);
    expect(JSON.parse(pages.map((item) => item.text).join(""))).toBe(value);
    expect(service.getRun(sessionId, "r")?.events[0]?.payload).toBe(value);
    expect(() => service.getPayload(sessionId, "r", "large", -1)).toThrow();
  });

  it("loads one payload only after exact session, run and event ownership match", () => {
    const firstSession = createSession("first");
    const secondSession = createSession("second");
    insertEvent({
      id: "event-first",
      sessionId: firstSession,
      runId: "run-first",
      sequence: 1,
      type: "run_started",
      summary: "start",
      payloadJson: JSON.stringify({ owner: "first", value: 1 }),
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    insertEvent({
      id: "event-second",
      sessionId: secondSession,
      runId: "run-second",
      sequence: 1,
      type: "run_started",
      summary: "start",
      payloadJson: JSON.stringify({ owner: "second" }),
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    insertEvent({
      id: "event-malformed",
      sessionId: firstSession,
      runId: "run-first",
      sequence: 2,
      type: "activity",
      summary: "malformed",
      payloadJson: "{",
      createdAt: "2026-01-01T00:00:01.000Z",
    });

    const legacyPayloads = new Map(
      service
        .list(firstSession, "run-first")
        .flatMap((trajectory) => trajectory.events)
        .map((event) => [event.id, event.payload]),
    );
    const payload = JSON.parse(
      service.getPayload(firstSession, "run-first", "event-first", 0).text,
    );
    expect(payload).toEqual({
      owner: "first",
      value: 1,
    });
    expect(payload).toEqual(legacyPayloads.get("event-first"));
    const malformedPayload = service.getPayload(firstSession, "run-first", "event-malformed", 0);
    expect(malformedPayload).toEqual({ text: "{", hasMore: false });
    expect(legacyPayloads.get("event-malformed")).toBeNull();
    expect(() => service.getPayload(firstSession, "run-first", "event-second", 0)).toThrow(
      /轨迹事件不存在/,
    );
    expect(() => service.getPayload(firstSession, "run-second", "event-first", 0)).toThrow(
      /轨迹事件不存在/,
    );
    expect(() => service.getPayload(firstSession, "run-first", "missing", 0)).toThrow(
      /轨迹事件不存在/,
    );
  });

  it("keeps approval trajectory payloads free of reviewInput", () => {
    const sessionId = createSession("approval");
    const runId = "run-approval";
    const approval: ApprovalRequest = {
      id: "approval-1",
      sessionId,
      runId,
      toolCallId: "call-1",
      toolName: "write_file",
      summary: "Write notes.txt",
      detail: "PRIVATE_APPROVAL_DETAIL",
      pathScope: "C:\\Synthetic\\notes.txt",
      commandPrefix: null,
      risk: "elevated",
      manualOnly: true,
      review: { state: "manual", reason: "Fixture reviewer" },
      similarScope: "workspace:C:\\Synthetic",
      reviewInput: '{"path":"notes.txt","content":"PRIVATE_FILE_CONTENT"}',
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    service.record({
      type: "approval_required",
      sessionId,
      runId,
      approval,
    });
    insertEvent({
      id: "legacy-approval",
      sessionId,
      runId,
      sequence: 2,
      type: "approval_required",
      summary: "等待批准：Write notes.txt",
      payloadJson: JSON.stringify({
        type: "approval_required",
        sessionId,
        runId,
        approval,
      }),
      createdAt: "2026-01-01T00:00:01.000Z",
    });
    const events = service.list(sessionId, runId).flatMap((trajectory) => trajectory.events);
    expect(events).toHaveLength(2);
    for (const event of events) {
      const payload = event.payload as { approval: ApprovalRequest };
      expect("reviewInput" in payload.approval).toBe(false);
      expect(payload.approval).toMatchObject({
        detail: "PRIVATE_APPROVAL_DETAIL",
        risk: "elevated",
        manualOnly: true,
        review: { state: "manual", reason: "Fixture reviewer" },
        similarScope: "workspace:C:\\Synthetic",
      });
      expect(JSON.stringify(event.payload)).not.toContain("PRIVATE_FILE_CONTENT");
    }
    expect(repository.listTrajectory(sessionId, runId)[0]?.payload).not.toMatchObject({
      approval: { reviewInput: expect.anything() },
    });
  });
});
