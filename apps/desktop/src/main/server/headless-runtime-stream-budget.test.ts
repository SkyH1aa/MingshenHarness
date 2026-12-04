import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest, type IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent } from "../../shared/domain";
import type { RuntimeEventEnvelope } from "../../shared/runtime";
import type { AgentProfileService } from "../agents/agent-profile-service";
import type { CustomCommandService } from "../agents/custom-command-service";
import type { ProjectToolingService } from "../agents/project-tooling-service";
import type { ChatService } from "../chat/chat-service";
import type { McpService } from "../mcp/mcp-service";
import { ApprovalBroker } from "../permissions/approval-broker";
import { QuestionBroker } from "../permissions/question-broker";
import { MIGRATION_RUNTIME_V11, RuntimeService } from "../runtime/runtime-service";
import { SessionService } from "../sessions/session-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { TrajectoryService } from "../trajectories/trajectory-service";
import { HeadlessServerService } from "./headless-server-service";

const MAX_PENDING_EVENTS = 4_096;
const MAX_PENDING_BYTES = 4 * 1024 * 1024;
const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of temporaryDirectories.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

function createService(repository: Repository, runtime: RuntimeService): HeadlessServerService {
  const service = new HeadlessServerService(
    repository,
    new SessionService(repository),
    {} as ChatService,
    {} as AgentProfileService,
    {} as CustomCommandService,
    {} as ProjectToolingService,
    {} as McpService,
    new TrajectoryService(repository),
    new ApprovalBroker(),
    new QuestionBroker(),
  );
  service.setRuntimeService(runtime);
  return service;
}

async function createFixture() {
  const root = await mkdtemp(join(tmpdir(), "mingshen-stream-budget-"));
  temporaryDirectories.push(root);
  const databasePath = join(root, "test.db");
  const database = openDatabase(databasePath);
  if (!database.prepare("select 1 from sqlite_master where name = 'runtime_runs'").get()) {
    database.exec(MIGRATION_RUNTIME_V11);
  }
  const repository = new Repository(database);
  const session = repository.insertSession({
    title: "Bounded runtime stream",
    providerId: "provider",
    modelId: "model",
    agentProfileId: "primary",
    workspacePath: root,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: false,
  });
  const runtime = new RuntimeService(database, repository);
  return { databasePath, database, session, runtime, service: createService(repository, runtime) };
}

async function waitUntil(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

async function openProbe(url: string, token: string, maxBytes = 64 * 1024) {
  let text = "";
  let closed = false;
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const request = httpRequest(url, { headers: { Authorization: `Bearer ${token}` } }, resolve);
    request.setTimeout(3_000, () => request.destroy(new Error("SSE probe timed out.")));
    request.once("error", reject);
    request.end();
  });
  response.setEncoding("utf8");
  response.on("data", (chunk: string) => {
    text += chunk;
    if (Buffer.byteLength(text) > maxBytes)
      response.destroy(new Error("Probe byte budget exceeded."));
  });
  // An overflow intentionally destroys this response; close is the receipt.
  response.on("error", () => undefined);
  response.once("close", () => {
    closed = true;
  });
  return {
    response,
    text: () => text,
    closed: () => closed,
    ids: () =>
      [...text.slice(0, text.lastIndexOf("\n\n")).matchAll(/^id: (\d+)$/gm)].map((match) =>
        Number(match[1]),
      ),
  };
}

function observeWrites(controlledBackpressure = false) {
  const originalWrite = ServerResponse.prototype.write;
  let held: ServerResponse | null = null;
  let heldWrites = 0;
  let naturalReturn: boolean | null = null;
  const spy = vi.spyOn(ServerResponse.prototype, "write").mockImplementation(function (
    this: ServerResponse,
    chunk: unknown,
    ...args: unknown[]
  ) {
    const result = Reflect.apply(originalWrite, this, [chunk, ...args]) as boolean;
    if (this === held) heldWrites += 1;
    if (String(chunk).includes('"error":"budget-gate')) {
      held = this;
      heldWrites = 1;
      naturalReturn = result;
      // Only the small dequeue test controls acknowledgement; overflow uses native I/O.
      if (controlledBackpressure) return false;
    }
    return result;
  });
  return {
    spy,
    response: () => held,
    writes: () => heldWrites,
    naturalReturn: () => naturalReturn,
  };
}

function frameBytes(envelope: RuntimeEventEnvelope): number {
  return Buffer.byteLength(
    `id: ${envelope.eventId}\nevent: runtime\ndata: ${JSON.stringify(envelope)}\n\n`,
  );
}

async function boundedResponseText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing replay body.");
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > 8 * 1024 * 1024) throw new Error("Replay exceeded the fixed 8MiB test budget.");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
}

describe("Headless runtime SSE queue budgets", () => {
  it("keeps the production pending-event and byte limits unchanged", () => {
    const source = readFileSync(new URL("./headless-server-service.ts", import.meta.url), "utf8");
    expect(source).toMatch(/const MAX_PENDING_RUNTIME_STREAM_EVENTS = 4_096;/);
    expect(source).toMatch(/const MAX_PENDING_RUNTIME_STREAM_BYTES = 4 \* 1024 \* 1024;/);
  });

  it("stops dequeueing at backpressure and drains queued events once in order", async () => {
    const fixture = await createFixture();
    const { database, runtime, session, service } = fixture;
    const held = observeWrites(true);
    let probe: Awaited<ReturnType<typeof openProbe>> | null = null;
    try {
      const status = await service.start("127.0.0.1", 0);
      probe = await openProbe(
        `${status.url}/v1/events?sessionId=${session.id}`,
        status.token ?? "",
      );
      await waitUntil(
        () => probe?.text().includes('"type":"server.connected"') ?? false,
        "connect",
      );
      const first = runtime.recordEvent({
        type: "run_failed",
        sessionId: session.id,
        runId: "budget-run",
        error: "budget-gate",
      });
      await waitUntil(() => probe?.ids().includes(first.eventId ?? -1) ?? false, "first frame");
      const queued: number[] = [];
      for (let index = 0; index < 3; index += 1) {
        queued.push(
          runtime.recordEvent({
            type: "usage",
            sessionId: session.id,
            runId: "budget-run",
            inputTokens: index,
            outputTokens: 0,
            totalTokens: index,
          }).eventId ?? -1,
        );
      }
      const response = held.response();
      if (!response) throw new Error("Missing controlled response.");
      expect(held.naturalReturn()).toBe(true);
      expect(response.listenerCount("drain")).toBe(1);
      expect(held.writes()).toBe(1);
      expect(probe.ids()).toEqual([first.eventId]);
      const health = await fetch(`${status.url}/global/health`, {
        signal: AbortSignal.timeout(3_000),
      });
      expect(health.status).toBe(200);
      expect(held.writes()).toBe(1);
      response.emit("drain");
      await waitUntil(() => probe?.ids().length === 4, "bounded queue drain");
      expect(probe.ids()).toEqual([first.eventId, ...queued]);
      expect(held.writes()).toBe(4);
      expect(response.listenerCount("drain")).toBe(0);
      expect(probe.closed()).toBe(false);
    } finally {
      probe?.response.destroy();
      held.spy.mockRestore();
      await service.stop();
      database.close();
    }
  }, 15_000);

  it.each(["events", "bytes"] as const)(
    "disconnects at the default %s budget and resumes durable events after database reopen",
    async (budget) => {
      const fixture = await createFixture();
      let database: DatabaseSync | null = fixture.database;
      let service = fixture.service;
      const { runtime, session } = fixture;
      const held = observeWrites();
      let unsubscribed = 0;
      const originalSubscribe = runtime.subscribe.bind(runtime);
      vi.spyOn(runtime, "subscribe").mockImplementation((listener) => {
        const unsubscribe = originalSubscribe(listener);
        return () => {
          unsubscribed += 1;
          unsubscribe();
        };
      });
      let probe: Awaited<ReturnType<typeof openProbe>> | null = null;
      try {
        const status = await service.start("127.0.0.1", 0);
        probe = await openProbe(
          `${status.url}/v1/events?sessionId=${session.id}`,
          status.token ?? "",
          2 * 1024 * 1024,
        );
        await waitUntil(
          () => probe?.text().includes('"type":"server.connected"') ?? false,
          "connect",
        );
        const first = runtime.recordEvent({
          type: "usage",
          sessionId: session.id,
          runId: "budget-run",
          inputTokens: 1,
          outputTokens: 0,
          totalTokens: 1,
        });
        await waitUntil(
          () => probe?.ids().includes(first.eventId ?? -1) ?? false,
          "delivered cursor",
        );
        probe.response.pause();
        const gate = runtime.recordEvent({
          type: "run_failed",
          sessionId: session.id,
          runId: "budget-run",
          error: `budget-gate${"x".repeat(512 * 1024)}`,
        });
        const response = held.response();
        if (!response) throw new Error("Missing controlled response.");
        expect(held.naturalReturn()).toBe(false);
        expect(response.writableNeedDrain).toBe(true);
        expect(response.listenerCount("drain")).toBe(1);
        const pendingCount = budget === "events" ? MAX_PENDING_EVENTS : 7;
        const createEvent = (index: number): ChatStreamEvent =>
          budget === "events"
            ? {
                type: "usage",
                sessionId: session.id,
                runId: "budget-run",
                inputTokens: index,
                outputTokens: 0,
                totalTokens: index,
              }
            : {
                type: "run_failed",
                sessionId: session.id,
                runId: "budget-run",
                error: `${index}:${"x".repeat(512 * 1024)}`,
              };
        const expected: RuntimeEventEnvelope[] = [gate];
        let pendingBytes = 0;
        database.exec("begin");
        try {
          for (let index = 0; index < pendingCount; index += 1) {
            const envelope = runtime.recordEvent(createEvent(index));
            expected.push(envelope);
            pendingBytes += frameBytes(envelope);
          }
          expect(response.destroyed).toBe(false);
          expect(unsubscribed).toBe(0);
          expect(held.writes()).toBe(1);
          expect(pendingBytes).toBeLessThanOrEqual(MAX_PENDING_BYTES);
          const overflow = runtime.recordEvent(createEvent(pendingCount));
          expected.push(overflow);
          if (budget === "events") {
            expect(pendingCount).toBe(MAX_PENDING_EVENTS);
            expect(pendingBytes + frameBytes(overflow)).toBeLessThan(MAX_PENDING_BYTES);
          } else {
            expect(pendingCount + 1).toBeLessThan(MAX_PENDING_EVENTS);
            expect(pendingBytes + frameBytes(overflow)).toBeGreaterThan(MAX_PENDING_BYTES);
          }
          expect(response.destroyed).toBe(true);
          expect(unsubscribed).toBe(1);
          database.exec("commit");
        } catch (error) {
          database.exec("rollback");
          throw error;
        }
        probe.response.resume();
        await waitUntil(() => probe?.closed() ?? false, "overflow disconnect");
        await waitUntil(() => response.listenerCount("drain") === 0, "drain listener cleanup");
        const deliveredIds = probe.ids();
        expect(deliveredIds[0]).toBe(first.eventId);
        expect(deliveredIds.length).toBeLessThanOrEqual(2);
        if (deliveredIds.length === 2) expect(deliveredIds[1]).toBe(gate.eventId);
        const deliveredCursor = deliveredIds.at(-1) ?? first.eventId;
        expect(held.writes()).toBe(1);
        const health = await fetch(`${status.url}/global/health`, {
          signal: AbortSignal.timeout(3_000),
        });
        expect(health.status).toBe(200);

        await service.stop();
        database.close();
        database = null;
        database = openDatabase(fixture.databasePath);
        const reopenedRepository = new Repository(database);
        service = createService(
          reopenedRepository,
          new RuntimeService(database, reopenedRepository),
        );
        const restarted = await service.start("127.0.0.1", 0);
        const replay = await fetch(
          `${restarted.url}/v1/events?sessionId=${session.id}&follow=false`,
          {
            headers: {
              Authorization: `Bearer ${restarted.token}`,
              "Last-Event-ID": String(deliveredCursor),
            },
            signal: AbortSignal.timeout(5_000),
          },
        );
        expect(replay.status).toBe(200);
        const text = await boundedResponseText(replay);
        const envelopes = [...text.matchAll(/^data: (.+)$/gm)]
          .map((match) => {
            const payload = match[1];
            if (payload === undefined) throw new Error("Missing runtime SSE frame data.");
            return JSON.parse(payload) as RuntimeEventEnvelope;
          })
          .filter((entry) => typeof entry.eventId === "number");
        const expectedReplay = expected.filter(
          (entry) => (entry.eventId ?? 0) > (deliveredCursor ?? 0),
        );
        expect(envelopes).toEqual(expectedReplay);
        expect(new Set(envelopes.map((entry) => entry.eventId)).size).toBe(expectedReplay.length);
        expect(text).toContain(`"cursor":${expected.at(-1)?.eventId}`);
        expect(response.listenerCount("drain")).toBe(0);
        expect(unsubscribed).toBe(1);
      } finally {
        probe?.response.destroy();
        held.spy.mockRestore();
        await service.stop();
        database?.close();
      }
    },
    20_000,
  );
});
