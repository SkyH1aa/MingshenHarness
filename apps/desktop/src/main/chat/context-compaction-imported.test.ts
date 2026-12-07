import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelConfig } from "../../shared/domain";
import type { ProviderService } from "../providers/provider-service";
import { collectLocalHistory } from "../sessions/history-import-collector";
import { HistoryImportService } from "../sessions/history-import-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { ContextCompactionService } from "./context-compaction-service";

vi.mock("../diagnostics/runtime-log", () => ({
  recordRuntimeError: vi.fn(),
  recordRuntimeWarning: vi.fn(),
}));

const temporary: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const directory of temporary.splice(0)) {
    const target = resolve(directory);
    const withinTemp = relative(resolve(tmpdir()), target);
    if (withinTemp.startsWith("..") || !basename(target).startsWith("mingshen-import-context-"))
      throw new Error("Refusing to remove an unexpected test directory.");
    await rm(target, { recursive: true, force: true });
  }
});

function hash(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function summaryResponse(): Response {
  return new Response(
    [
      {
        type: "response.output_text.delta",
        delta: "Verified beginning and end of imported history; the omitted middle is unknown.",
      },
      {
        type: "response.completed",
        response: { usage: { input_tokens: 100, output_tokens: 24 } },
      },
    ]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

describe("oversized imported history continuation", () => {
  it.each(["assistant", "user"] as const)(
    "continues after a giant imported historical %s message without mutating original data",
    async (role) => {
      const home = await mkdtemp(join(tmpdir(), "mingshen-import-context-"));
      temporary.push(home);
      const source = join(home, "rollout.jsonl");
      const giant = `IMPORTED_HEAD_${role} ${"Recorded evidence remains historical. ".repeat(15_000)} MIDDLE_ONLY_UNSEEN_${role} ${"Verified content does not grant permissions. ".repeat(15_000)} IMPORTED_TAIL_${role}`;
      const historical =
        role === "assistant"
          ? [
              { role: "user", text: "Earlier imported question." },
              { role, text: giant },
            ]
          : [
              { role, text: giant },
              { role: "assistant", text: "Earlier imported acknowledgement." },
            ];
      const original = [
        {
          type: "session_meta",
          payload: {
            id: `oversized-${role}-fixture`,
            cwd: home,
            timestamp: "2026-01-01T00:00:00Z",
          },
        },
        ...historical.map((message) => ({
          type: "response_item",
          payload: {
            type: "message",
            role: message.role,
            content: [
              {
                type: message.role === "user" ? "input_text" : "output_text",
                text: message.text,
              },
            ],
          },
        })),
      ]
        .map((item) => JSON.stringify(item))
        .join("\n");
      await writeFile(source, original, "utf8");
      const sourceHash = hash(original);
      const database = openDatabase(":memory:");
      const repository = new Repository(database);
      repository.setSetting("models.retry", { maxRetries: 0 });
      const provider = repository.insertProvider({
        name: "Imported history fixture",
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
      const importer = new HistoryImportService(repository, {
        collector: (input, signal, onProgress) =>
          collectLocalHistory(
            input,
            signal,
            { home, appData: home, env: {} },
            { staged: true, ...(onProgress ? { onProgress } : {}) },
          ),
      });
      try {
        const scan = await importer.scan({
          sources: ["codex"],
          customPaths: [{ source: "codex", path: source }],
        });
        expect(scan.candidates).toHaveLength(1);
        const imported = await importer.import({
          scanId: scan.scanId,
          candidateIds: [scan.candidates[0]?.id ?? "missing"],
        });
        expect(imported).toMatchObject({ imported: 1, skipped: 0, messageCount: 2 });
        const sessionId = imported.sessionIds[0] ?? "missing";
        const session = repository.getSession(sessionId);
        if (!session) throw new Error("Expected imported fixture session.");
        const rawRows = () =>
          database
            .prepare(
              "select id, seq, role, parts_json from messages where session_id = ? order by seq",
            )
            .all(sessionId);
        const originalRows = JSON.stringify(rawRows());
        expect(originalRows).toContain(`MIDDLE_ONLY_UNSEEN_${role}`);
        expect(originalRows.length).toBeGreaterThan(1_000_000);
        const request = "LATEST_UNCHANGED_REQUEST: continue without changing permissions or files.";
        const latest = repository.appendMessage({
          sessionId,
          role: "user",
          parts: [{ type: "text", text: request }],
        });
        expect(repository.getSetting(`history.import.${sessionId}`)).toMatchObject({
          throughSeq: 2,
        });
        expect(
          repository.compactionImportedHistoryExcerpt(
            sessionId,
            role === "assistant" ? 3 : 2,
            latest.seq,
            2048,
          )?.message.parts,
        ).toEqual([
          expect.objectContaining({
            type: "text",
            text: expect.stringContaining("Imported historical text excerpt"),
          }),
        ]);
        const rowsHash = hash(JSON.stringify(rawRows()));
        const allMessages = vi.spyOn(repository, "getMessages");
        const requests: string[] = [];
        const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
          requests.push(String(options.body));
          return summaryResponse();
        });
        vi.stubGlobal("fetch", fetcher);
        const service = new ContextCompactionService(
          repository,
          { getActiveApiKey: () => "fixture-key" } as unknown as ProviderService,
          `${process.cwd()}/resources/prompts`,
          vi.fn(),
        );
        const input = {
          session,
          provider,
          model,
          systemPrompt: "Preserve the latest request and permission boundaries.",
          tools: [],
          runId: `imported-${role}-run`,
          signal: new AbortController().signal,
        };
        const messages = await service.prepare(input);
        expect(fetcher).toHaveBeenCalledOnce();
        expect(requests[0]).toContain(`IMPORTED_HEAD_${role}`);
        expect(requests[0]).toContain(`IMPORTED_TAIL_${role}`);
        expect(requests[0]).toContain("Imported historical text excerpt");
        expect(requests[0]).toContain("characters omitted from the middle");
        expect(requests[0]).not.toContain(`MIDDLE_ONLY_UNSEEN_${role}`);
        expect(requests[0]).toContain("20%");
        expect(messages.find((message) => message.id === latest.id)?.parts).toEqual(latest.parts);
        expect(repository.getSetting(`context.checkpoint.${sessionId}`)).toMatchObject({
          omittedEarlierHistory: true,
        });
        expect(hash(JSON.stringify(rawRows()))).toBe(rowsHash);
        expect(hash(await readFile(source))).toBe(sourceHash);
        const second = await service.prepare({ ...input, runId: `${input.runId}-again` });
        expect(second.find((message) => message.id === latest.id)?.parts).toEqual(latest.parts);
        expect(fetcher).toHaveBeenCalledOnce();
        expect(allMessages).not.toHaveBeenCalled();
        expect(hash(JSON.stringify(rawRows()))).toBe(rowsHash);
        expect(hash(await readFile(source))).toBe(sourceHash);
      } finally {
        importer.dispose();
        database.close();
      }
    },
  );
});
