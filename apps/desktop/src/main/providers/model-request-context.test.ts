import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatAttachmentInput, ProviderProtocol, SessionMessage } from "../../shared/domain";
import {
  formatBeforeModelRequestContext,
  type PluginPromptContextEntry,
} from "../extensions/plugin-hook-service";
import { messageAtoms } from "./cache-diagnostics";
import { ModelInputBudgetError } from "./model-request-error";
import {
  estimateModelInputTokens,
  type ModelRequestContext,
  ModelWireContextLedger,
  mergeModelRequestContexts,
  modelCredentialCacheId,
  modelWireContextScopeKey,
  type PreparedModelRequest,
  type StreamTurnInput,
  streamModelTurn,
  withModelRequestContext,
} from "./model-stream";
import { responsesEndpointKey } from "./responses-state";

type JsonObject = Record<string, unknown>;

const protocols: ProviderProtocol[] = [
  "openai_chat_completions",
  "openai_responses",
  "anthropic_messages",
  "gemini_generate_content",
];

afterEach(() => {
  vi.unstubAllGlobals();
});

function streamInput(protocol: ProviderProtocol): StreamTurnInput {
  return {
    provider: {
      id: "provider",
      customHeaderName: null,
      activeKeyId: null,
      keys: [],
      models: [],
      createdAt: "",
      updatedAt: "",
      name: "Fixture",
      baseUrl: `https://fixture.invalid/${protocol}`,
      protocol,
      authMode: "bearer",
    },
    model: {
      id: "model",
      providerId: "provider",
      displayName: "Fixture",
      contextWindow: 20_000,
      outputModalities: ["text"],
      reasoningLevels: ["none"],
      enabled: true,
      modelId: "fixture",
      maxOutputTokens: 256,
      toolCalls: true,
      parallelToolCalls: false,
      inputModalities: ["text"],
      anthropicNoneBehavior: "disabled",
    },
    apiKey: "fixture-key",
    systemPrompt: "BASE_SYSTEM",
    messages: [message("user", [{ type: "text", text: "xxxx" }], 1)],
    tools: [],
    reasoningLevel: null,
    signal: new AbortController().signal,
  };
}

function message(
  role: SessionMessage["role"],
  parts: SessionMessage["parts"],
  seq: number,
): SessionMessage {
  return {
    id: `message-${seq}`,
    sessionId: "session",
    seq,
    role,
    parts,
    createdAt: "2026-11-23T00:00:00.000Z",
  };
}

function responseFor(protocol: ProviderProtocol): Response {
  const payload =
    protocol === "openai_responses"
      ? { type: "response.completed", response: { output: [] } }
      : protocol === "anthropic_messages"
        ? { type: "message_stop" }
        : protocol === "gemini_generate_content"
          ? {
              candidates: [
                {
                  content: { role: "model", parts: [{ text: "OK" }] },
                  finishReason: "STOP",
                },
              ],
            }
          : { choices: [{ delta: {}, finish_reason: "stop" }] };
  return new Response(`data: ${JSON.stringify(payload)}\n\n`, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

function requestFetcher(protocol: ProviderProtocol) {
  return vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => responseFor(protocol));
}

async function collect(input: StreamTurnInput): Promise<void> {
  for await (const _event of streamModelTurn(input)) {
    // The assertions inspect the prepared wire request.
  }
}

function requestBody(fetcher: ReturnType<typeof requestFetcher>, index = 0) {
  return JSON.parse(String(fetcher.mock.calls[index]?.[1]?.body ?? "{}")) as JsonObject;
}

function record(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : null;
}

function records(value: unknown): JsonObject[] {
  if (!Array.isArray(value)) return [];
  const result: JsonObject[] = [];
  for (const item of value) {
    const parsed = record(item);
    if (parsed) result.push(parsed);
  }
  return result;
}

function systemText(body: JsonObject, protocol: ProviderProtocol): string {
  if (protocol === "openai_responses") return String(body.instructions ?? "");
  if (protocol === "anthropic_messages") return String(body.system ?? "");
  if (protocol === "gemini_generate_content")
    return String(records(record(body.systemInstruction)?.parts)[0]?.text ?? "");
  return String(records(body.messages)[0]?.content ?? "");
}

function requestItems(body: JsonObject, protocol: ProviderProtocol): JsonObject[] {
  if (protocol === "openai_responses") return records(body.input);
  if (protocol === "gemini_generate_content") return records(body.contents);
  return records(body.messages);
}

function conversationItems(body: JsonObject, protocol: ProviderProtocol): JsonObject[] {
  return requestItems(body, protocol).filter(
    (item) => !["system", "developer"].includes(String(item.role)),
  );
}

function conversationAtoms(body: JsonObject, protocol: ProviderProtocol): unknown[] {
  return conversationItems(body, protocol).flatMap(messageAtoms);
}

function itemBlocks(item: JsonObject | undefined, protocol: ProviderProtocol): JsonObject[] {
  const content = item?.content ?? item?.parts;
  if (typeof content === "string") {
    return [{ type: protocol === "openai_responses" ? "input_text" : "text", text: content }];
  }
  return records(content);
}

function userBlocks(body: JsonObject, protocol: ProviderProtocol): JsonObject[] {
  const last = requestItems(body, protocol)
    .filter((item) => item.role === "user")
    .at(-1);
  return itemBlocks(last, protocol);
}

function allUserBlocks(body: JsonObject, protocol: ProviderProtocol): JsonObject[] {
  return requestItems(body, protocol)
    .filter((item) => item.role === "user")
    .flatMap((item) => itemBlocks(item, protocol));
}

function userText(body: JsonObject, protocol: ProviderProtocol): string {
  return userBlocks(body, protocol)
    .filter((block) => typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

function firstUserText(body: JsonObject, protocol: ProviderProtocol): string {
  const first = requestItems(body, protocol).find((item) => item.role === "user");
  return itemBlocks(first, protocol)
    .filter((block) => typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

function allUserText(body: JsonObject, protocol: ProviderProtocol): string {
  return allUserBlocks(body, protocol)
    .filter((block) => typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

function contextEntry(
  text: string,
  position?: "before" | "after",
  format?: "context" | "plain",
): PluginPromptContextEntry {
  return {
    extensionId: "route-marker",
    extensionName: "Route marker",
    text,
    ...(position ? { position } : {}),
    ...(format ? { format } : {}),
  };
}

function effectiveInput(protocol: ProviderProtocol, context: ModelRequestContext): StreamTurnInput {
  const effective = withModelRequestContext(streamInput(protocol), context);
  return {
    ...effective,
    baseSystemPrompt: "BASE_SYSTEM",
  };
}

describe("BeforeModelRequest wire composition", () => {
  const cases: Array<{
    name: string;
    entry: PluginPromptContextEntry;
    expectedTail: string;
  }> = [
    {
      name: "legacy before/context",
      entry: contextEntry("LEGACY_CONTEXT"),
      expectedTail: "",
    },
    {
      name: "before/plain",
      entry: contextEntry("PREFIX_ONLY", "before", "plain"),
      expectedTail: "PREFIX_ONLY",
    },
    {
      name: "after/context",
      entry: contextEntry("AFTER_CONTEXT", "after", "context"),
      expectedTail: "",
    },
    {
      name: "after/plain",
      entry: contextEntry("AFTER_PLAIN", "after", "plain"),
      expectedTail: "AFTER_PLAIN",
    },
  ];

  for (const protocol of protocols) {
    for (const testCase of cases) {
      it(`${protocol} applies ${testCase.name} without changing protocol shape`, async () => {
        const fetcher = requestFetcher(protocol);
        vi.stubGlobal("fetch", fetcher);
        const context = formatBeforeModelRequestContext([testCase.entry]);
        await collect(effectiveInput(protocol, context));

        const body = requestBody(fetcher);
        const actualUserText = userText(body, protocol);
        const format = testCase.entry.format ?? "context";
        expect(firstUserText(body, protocol)).toContain("xxxx");
        expect(systemText(body, protocol)).toBe("BASE_SYSTEM");
        if (format === "context") {
          expect(actualUserText).toContain("<mingshen_plugin_context");
          expect(actualUserText).toContain("route-marker");
        } else {
          expect(actualUserText).toContain(testCase.expectedTail);
        }
        if (format === "plain") {
          const serialized = JSON.stringify(body);
          expect(serialized).not.toContain("<mingshen_plugin_context");
          expect(serialized).not.toContain("route-marker");
          expect(serialized).not.toContain("Plugin 1");
        }
      });
    }
  }

  it.each(protocols)(
    "%s appends a plain suffix after image, text and PDF attachment material",
    async (protocol) => {
      const fetcher = requestFetcher(protocol);
      vi.stubGlobal("fetch", fetcher);
      const value = effectiveInput(protocol, { userSuffix: "ATTACHMENT_TAIL" });
      value.messages[0]?.parts.push(
        {
          type: "attachment",
          attachment: attachment({
            kind: "image",
            name: "image.png",
            mimeType: "image/png",
          }),
        },
        {
          type: "attachment",
          attachment: attachment({
            kind: "file",
            name: "notes.txt",
            mimeType: "text/plain",
            extractedContent: extracted("TEXT_ATTACHMENT_MARKER", "TEXT"),
          }),
        },
        {
          type: "attachment",
          attachment: attachment({
            kind: "file",
            name: "report.pdf",
            mimeType: "application/pdf",
            extractedContent: extracted("PDF_ATTACHMENT_MARKER", "PDF"),
          }),
        },
      );

      await collect(value);

      const body = requestBody(fetcher);
      const text = allUserText(body, protocol);
      expect(text).toContain("TEXT_ATTACHMENT_MARKER");
      expect(text).toContain("PDF_ATTACHMENT_MARKER");
      expect(text.endsWith("ATTACHMENT_TAIL")).toBe(true);
      expect(userBlocks(body, protocol).at(-1)?.text).toBe("ATTACHMENT_TAIL");
    },
  );

  it.each(protocols)(
    "%s keeps tool calls and tool results intact while adding an ordinary user tail",
    async (protocol) => {
      const fetcher = requestFetcher(protocol);
      vi.stubGlobal("fetch", fetcher);
      const value = effectiveInput(protocol, { userSuffix: "TOOL_TAIL" });
      value.messages = [
        message("user", [{ type: "text", text: "Run the lookup" }], 1),
        message(
          "assistant",
          [
            {
              type: "tool_call",
              callId: "call_1",
              name: "lookup",
              arguments: '{"query":"fixture"}',
              status: "completed",
            },
          ],
          2,
        ),
        message(
          "tool",
          [
            {
              type: "tool_result",
              callId: "call_1",
              output: '{"exact":"tool-output"}',
              isError: false,
            },
          ],
          3,
        ),
      ];
      const original = structuredClone(value.messages);

      await collect(value);

      const body = requestBody(fetcher);
      expect(userText(body, protocol)).toContain("TOOL_TAIL");
      if (protocol === "openai_chat_completions") {
        const history = records(body.messages);
        expect(records(history[2]?.tool_calls)[0]).toMatchObject({
          id: "call_1",
          function: { name: "lookup", arguments: '{"query":"fixture"}' },
        });
        expect(history[3]).toMatchObject({
          role: "tool",
          tool_call_id: "call_1",
          content: '{"exact":"tool-output"}',
        });
      } else if (protocol === "openai_responses") {
        const inputItems = records(body.input);
        expect(inputItems).toContainEqual(
          expect.objectContaining({
            type: "function_call",
            call_id: "call_1",
            arguments: '{"query":"fixture"}',
          }),
        );
        expect(inputItems).toContainEqual({
          type: "function_call_output",
          call_id: "call_1",
          output: '{"exact":"tool-output"}',
        });
      } else if (protocol === "anthropic_messages") {
        const history = records(body.messages);
        expect(records(history[1]?.content)).toContainEqual({
          type: "tool_use",
          id: "call_1",
          name: "lookup",
          input: { query: "fixture" },
        });
        expect(records(history[2]?.content)[0]).toMatchObject({
          type: "tool_result",
          tool_use_id: "call_1",
          content: '{"exact":"tool-output"}',
        });
      } else {
        const contents = records(body.contents);
        expect(records(contents[1]?.parts)).toContainEqual({
          functionCall: { name: "lookup", args: { query: "fixture" } },
        });
        expect(records(contents[2]?.parts)[0]).toMatchObject({
          functionResponse: {
            name: "lookup",
            response: { output: '{"exact":"tool-output"}' },
          },
        });
      }
      expect(value.messages).toEqual(original);
    },
  );

  it.each(protocols)(
    "%s keeps the complete wire prefix append-only across changing request context",
    async (protocol) => {
      const fetcher = requestFetcher(protocol);
      vi.stubGlobal("fetch", fetcher);
      const ledger = new ModelWireContextLedger();
      const durableMessages = [
        message("user", [{ type: "text", text: "TURN_ONE_USER" }], 1),
        message("assistant", [{ type: "text", text: "TURN_ONE_ASSISTANT" }], 2),
      ];
      const first = effectiveInput(protocol, { userSuffix: "EPHEMERAL_ONE" });
      first.messages = durableMessages;
      await collect({ ...first, wireContextLedger: ledger });

      const second = effectiveInput(protocol, { userSuffix: "EPHEMERAL_TWO" });
      second.messages = [
        ...durableMessages,
        message("user", [{ type: "text", text: "TURN_TWO_USER" }], 3),
      ];
      await collect({ ...second, wireContextLedger: ledger });

      const firstAtoms = conversationAtoms(requestBody(fetcher, 0), protocol);
      const secondAtoms = conversationAtoms(requestBody(fetcher, 1), protocol);
      expect(firstAtoms.length).toBeLessThan(secondAtoms.length);
      expect(secondAtoms.slice(0, firstAtoms.length)).toEqual(firstAtoms);
      const firstItems = conversationItems(requestBody(fetcher, 0), protocol);
      const secondItems = conversationItems(requestBody(fetcher, 1), protocol);
      expect(JSON.stringify(firstItems)).toContain("EPHEMERAL_ONE");
      expect(JSON.stringify(secondItems)).toContain("EPHEMERAL_ONE");
      expect(JSON.stringify(secondItems)).toContain("EPHEMERAL_TWO");
    },
  );

  it.each(protocols)(
    "%s places a new suffix after a terminal assistant message",
    async (protocol) => {
      const fetcher = requestFetcher(protocol);
      vi.stubGlobal("fetch", fetcher);
      const value = effectiveInput(protocol, { userSuffix: "TERMINAL_SUFFIX" });
      value.messages = [
        message("user", [{ type: "text", text: "EARLIER_USER" }], 1),
        message("assistant", [{ type: "text", text: "TERMINAL_ASSISTANT" }], 2),
      ];

      await collect(value);

      const items = conversationItems(requestBody(fetcher), protocol);
      const assistantIndex = items.findIndex((item) =>
        protocol === "gemini_generate_content" ? item.role === "model" : item.role === "assistant",
      );
      const suffixIndex = items.findIndex((item) =>
        JSON.stringify(item).includes("TERMINAL_SUFFIX"),
      );
      expect(assistantIndex).toBeGreaterThanOrEqual(0);
      expect(suffixIndex).toBeGreaterThan(assistantIndex);
    },
  );

  it.each(protocols)(
    "%s keeps a changed pre-user prefix append-only across a retry of the same user turn",
    async (protocol) => {
      const bodies: JsonObject[] = [];
      const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body ?? "{}")) as JsonObject);
        return bodies.length === 1
          ? new Response("temporary", {
              status: 503,
              headers: { "retry-after-ms": "0" },
            })
          : responseFor(protocol);
      });
      vi.stubGlobal("fetch", fetcher);
      const value = effectiveInput(protocol, {});
      value.messages = [message("user", [{ type: "text", text: "CURRENT_USER" }], 1)];
      value.retry = { maxRetries: 1, onRetry: vi.fn() };
      value.firstRequestContext = { userPrefix: "SNAPSHOT_ONE" };
      value.beforeEachRequest = vi.fn(async () => ({ userPrefix: "SNAPSHOT_TWO" }));

      await collect(value);

      expect(bodies).toHaveLength(2);
      const firstAtoms = conversationAtoms(bodies[0] ?? {}, protocol);
      const secondAtoms = conversationAtoms(bodies[1] ?? {}, protocol);
      expect(firstAtoms.length).toBeLessThan(secondAtoms.length);
      expect(secondAtoms.slice(0, firstAtoms.length)).toEqual(firstAtoms);
      const firstItems = conversationItems(bodies[0] ?? {}, protocol);
      const secondItems = conversationItems(bodies[1] ?? {}, protocol);
      const firstJson = JSON.stringify(firstItems);
      const secondJson = JSON.stringify(secondItems);
      expect(firstJson).toContain("SNAPSHOT_ONE");
      expect(secondJson).toContain("SNAPSHOT_ONE");
      expect(secondJson).toContain("SNAPSHOT_TWO");
    },
  );

  it.each(protocols)(
    "%s replays changing ephemeral context append-only across a tool round",
    async (protocol) => {
      const fetcher = requestFetcher(protocol);
      vi.stubGlobal("fetch", fetcher);
      const ledger = new ModelWireContextLedger();
      const durable = [message("user", [{ type: "text", text: "TURN_ONE_USER" }], 1)];
      const first = effectiveInput(protocol, { userSuffix: "EPHEMERAL_ONE" });
      first.messages = durable;
      const firstSource = structuredClone(first.messages);
      await collect({ ...first, wireContextLedger: ledger });

      const second = effectiveInput(protocol, { userSuffix: "EPHEMERAL_TWO" });
      second.messages = [
        ...durable,
        message(
          "assistant",
          [
            {
              type: "tool_call",
              callId: "call_1",
              name: "lookup",
              arguments: "{}",
              status: "completed",
            },
          ],
          2,
        ),
        message(
          "tool",
          [
            {
              type: "tool_result",
              callId: "call_1",
              output: "TOOL_RESULT",
              isError: false,
            },
          ],
          3,
        ),
      ];
      const secondSource = structuredClone(second.messages);
      await collect({ ...second, wireContextLedger: ledger });

      const firstItems = conversationItems(requestBody(fetcher, 0), protocol);
      const secondItems = conversationItems(requestBody(fetcher, 1), protocol);
      expect(secondItems.slice(0, firstItems.length)).toEqual(firstItems);
      expect(JSON.stringify(firstItems)).toContain("EPHEMERAL_ONE");
      expect(JSON.stringify(secondItems)).toContain("EPHEMERAL_ONE");
      expect(JSON.stringify(secondItems)).toContain("EPHEMERAL_TWO");
      expect(first.messages).toEqual(firstSource);
      expect(second.messages).toEqual(secondSource);
    },
  );

  it.each(protocols)(
    "%s preserves a newly arriving prefix context after a completed tool round",
    async (protocol) => {
      const fetcher = requestFetcher(protocol);
      vi.stubGlobal("fetch", fetcher);
      const ledger = new ModelWireContextLedger();
      const durable = [message("user", [{ type: "text", text: "TURN_ONE_USER" }], 1)];
      const first = effectiveInput(protocol, { userPrefix: "PINNED_PREFIX" });
      first.messages = durable;
      await collect({ ...first, wireContextLedger: ledger });

      const second = effectiveInput(protocol, { userPrefix: "LATE_TOOL_PREFIX" });
      second.messages = [
        ...durable,
        message(
          "assistant",
          [
            {
              type: "tool_call",
              callId: "call_1",
              name: "lookup",
              arguments: "{}",
              status: "completed",
            },
          ],
          2,
        ),
        message(
          "tool",
          [
            {
              type: "tool_result",
              callId: "call_1",
              output: "TOOL_RESULT",
              isError: false,
            },
          ],
          3,
        ),
      ];
      await collect({ ...second, wireContextLedger: ledger });

      const firstItems = conversationItems(requestBody(fetcher, 0), protocol);
      const secondItems = conversationItems(requestBody(fetcher, 1), protocol);
      expect(secondItems.slice(0, firstItems.length)).toEqual(firstItems);
      const serialized = JSON.stringify(secondItems);
      expect(serialized.match(/PINNED_PREFIX/g)).toHaveLength(1);
      expect(serialized.match(/LATE_TOOL_PREFIX/g)).toHaveLength(1);
      expect(serialized).toContain("TOOL_RESULT");
    },
  );

  it.each(protocols)(
    "%s replays committed context when a later tool round has no new context",
    async (protocol) => {
      const fetcher = requestFetcher(protocol);
      vi.stubGlobal("fetch", fetcher);
      const ledger = new ModelWireContextLedger();
      const durable = [message("user", [{ type: "text", text: "TURN_ONE_USER" }], 1)];
      const first = effectiveInput(protocol, {
        userPrefix: "PINNED_PREFIX",
        userSuffix: "EPHEMERAL_ONE",
      });
      first.messages = durable;
      await collect({ ...first, wireContextLedger: ledger });

      const second = effectiveInput(protocol, {});
      second.messages = [
        ...durable,
        message(
          "assistant",
          [
            {
              type: "tool_call",
              callId: "call_1",
              name: "lookup",
              arguments: "{}",
              status: "completed",
            },
          ],
          2,
        ),
        message(
          "tool",
          [
            {
              type: "tool_result",
              callId: "call_1",
              output: "TOOL_RESULT",
              isError: false,
            },
          ],
          3,
        ),
      ];
      await collect({ ...second, wireContextLedger: ledger });

      const firstItems = conversationItems(requestBody(fetcher, 0), protocol);
      const secondItems = conversationItems(requestBody(fetcher, 1), protocol);
      const serialized = JSON.stringify(secondItems);
      expect(secondItems.slice(0, firstItems.length)).toEqual(firstItems);
      expect(serialized.match(/PINNED_PREFIX/g)).toHaveLength(1);
      expect(serialized.match(/EPHEMERAL_ONE/g)).toHaveLength(1);
    },
  );

  it.each(protocols)(
    "%s resends a changed snapshot in full instead of appending an unlabelled delta",
    async (protocol) => {
      const fetcher = requestFetcher(protocol);
      vi.stubGlobal("fetch", fetcher);
      const ledger = new ModelWireContextLedger();
      const durable = [message("user", [{ type: "text", text: "TURN_ONE_USER" }], 1)];
      const first = effectiveInput(protocol, {
        userSuffix: "## Current user delivery target (live)\n\nGOAL_A",
      });
      first.messages = durable;
      await collect({ ...first, wireContextLedger: ledger });

      const second = effectiveInput(protocol, {
        userSuffix: "## Current user delivery target (live)\n\nGOAL_A\n\nGOAL_B",
      });
      second.messages = [
        ...durable,
        message("assistant", [{ type: "text", text: "TURN_ONE_ASSISTANT" }], 2),
        message("user", [{ type: "text", text: "TURN_TWO_USER" }], 3),
      ];
      await collect({ ...second, wireContextLedger: ledger });

      const firstItems = conversationItems(requestBody(fetcher, 0), protocol);
      const secondItems = conversationItems(requestBody(fetcher, 1), protocol);
      expect(secondItems.slice(0, firstItems.length)).toEqual(firstItems);
      expect(userText(requestBody(fetcher, 1), protocol)).toContain(
        "## Current user delivery target (live)\n\nGOAL_A\n\nGOAL_B",
      );
      expect(
        allUserText(requestBody(fetcher, 1), protocol).match(/Current user delivery target/g),
      ).toHaveLength(2);
    },
  );

  it.each(protocols)(
    "%s appends the current context when a changing snapshot returns to an earlier value",
    async (protocol) => {
      const fetcher = requestFetcher(protocol);
      vi.stubGlobal("fetch", fetcher);
      const ledger = new ModelWireContextLedger();
      const durable = [message("user", [{ type: "text", text: "TURN_ONE_USER" }], 1)];
      const first = effectiveInput(protocol, { userSuffix: "GOAL_A" });
      first.messages = durable;
      await collect({ ...first, wireContextLedger: ledger });

      const second = effectiveInput(protocol, { userSuffix: "GOAL_B" });
      second.messages = [
        ...durable,
        message("assistant", [{ type: "text", text: "TURN_ONE_ASSISTANT" }], 2),
        message("user", [{ type: "text", text: "TURN_TWO_USER" }], 3),
      ];
      await collect({ ...second, wireContextLedger: ledger });

      const third = effectiveInput(protocol, { userSuffix: "GOAL_A" });
      third.messages = [
        ...second.messages,
        message("assistant", [{ type: "text", text: "TURN_TWO_ASSISTANT" }], 4),
        message("user", [{ type: "text", text: "TURN_THREE_USER" }], 5),
      ];
      await collect({ ...third, wireContextLedger: ledger });

      const serialized = JSON.stringify(conversationItems(requestBody(fetcher, 2), protocol));
      expect(serialized.match(/GOAL_A/g)).toHaveLength(2);
      expect(serialized.match(/GOAL_B/g)).toHaveLength(1);
    },
  );

  it.each(protocols)(
    "%s restores the full snapshot when a longer context is shortened back to its prefix",
    async (protocol) => {
      const fetcher = requestFetcher(protocol);
      vi.stubGlobal("fetch", fetcher);
      const ledger = new ModelWireContextLedger();
      const durable = [message("user", [{ type: "text", text: "TURN_ONE_USER" }], 1)];
      const first = effectiveInput(protocol, { userSuffix: "GOAL_A" });
      first.messages = durable;
      await collect({ ...first, wireContextLedger: ledger });

      const extended = effectiveInput(protocol, { userSuffix: "GOAL_A\n\nGOAL_B" });
      extended.messages = [
        ...durable,
        message("assistant", [{ type: "text", text: "TURN_ONE_ASSISTANT" }], 2),
        message("user", [{ type: "text", text: "TURN_TWO_USER" }], 3),
      ];
      await collect({ ...extended, wireContextLedger: ledger });

      const reverted = effectiveInput(protocol, { userSuffix: "GOAL_A" });
      reverted.messages = [
        ...extended.messages,
        message("assistant", [{ type: "text", text: "TURN_TWO_ASSISTANT" }], 4),
        message("user", [{ type: "text", text: "TURN_THREE_USER" }], 5),
      ];
      await collect({ ...reverted, wireContextLedger: ledger });

      const serialized = JSON.stringify(conversationItems(requestBody(fetcher, 2), protocol));
      expect(serialized.match(/GOAL_A/g)).toHaveLength(3);
      expect(serialized.match(/GOAL_B/g)).toHaveLength(1);
    },
  );

  it("rejects reusing a wire context ledger across session boundaries", () => {
    const ledger = new ModelWireContextLedger();
    const first = message("user", [{ type: "text", text: "SESSION_ONE" }], 1);
    ledger.stage([first], { userSuffix: "ONE" }).commit();

    expect(() =>
      ledger.stage(
        [{ ...message("user", [{ type: "text", text: "SESSION_TWO" }], 2), sessionId: "other" }],
        { userSuffix: "TWO" },
      ),
    ).toThrow("session scope changed");
  });

  it("commits wire context only at the request boundary and resets explicitly", () => {
    const userMessage = message("user", [{ type: "text", text: "USER_TURN" }], 1);
    const messages = [userMessage];
    const ledger = new ModelWireContextLedger("session");
    const staged = ledger.stage(messages, { userSuffix: "PENDING_CONTEXT" });
    expect(JSON.stringify(staged.messages)).toContain("PENDING_CONTEXT");
    expect(JSON.stringify(ledger.stage(messages, {}).messages)).not.toContain("PENDING_CONTEXT");

    staged.commit();
    expect(JSON.stringify(ledger.stage(messages, {}).messages)).toContain("PENDING_CONTEXT");

    ledger.reset("other");
    expect(() => ledger.stage(messages, { userSuffix: "WRONG_SESSION" })).toThrow(
      "session scope changed",
    );
    expect(() =>
      ledger.stage([{ ...userMessage, sessionId: "other" }], { userSuffix: "RESET_CONTEXT" }),
    ).not.toThrow();
  });

  it("keeps a shared ledger append-only when a subset estimate projects new context", () => {
    const ledger = new ModelWireContextLedger("session");
    const firstUser = message("user", [{ type: "text", text: "FIRST_USER" }], 1);
    const firstAssistant = message("assistant", [{ type: "text", text: "FIRST_ASSISTANT" }], 2);
    const secondUser = message("user", [{ type: "text", text: "SECOND_USER" }], 3);
    ledger.stage([firstUser], { userSuffix: "COMMITTED_ONE" }).commit();

    const value = effectiveInput("openai_responses", { userSuffix: "FULL_TWO" });
    estimateModelInputTokens({
      ...value,
      messages: [secondUser],
      requestContext: { userSuffix: "ESTIMATE_ONLY" },
      wireContextLedger: ledger,
    });

    const originalProjection = ledger.stage([firstUser], {});
    expect(JSON.stringify(originalProjection.messages)).toContain("COMMITTED_ONE");
    expect(JSON.stringify(originalProjection.messages)).not.toContain("ESTIMATE_ONLY");

    const fullProjection = ledger.stage([firstUser, firstAssistant, secondUser], {
      userSuffix: "FULL_TWO",
    });
    const projectedIds = fullProjection.messages.map((projected) => projected.id);
    const serialized = JSON.stringify(fullProjection.messages);
    expect(serialized).toContain("COMMITTED_ONE");
    expect(serialized).toContain("FULL_TWO");
    expect(serialized).not.toContain("ESTIMATE_ONLY");
    expect(projectedIds).toEqual(
      expect.arrayContaining(["__mingshen_wire_context_1", "__mingshen_wire_context_2"]),
    );
  });

  it("isolates model wire context by every cache-affecting configuration", () => {
    const scope = {
      sessionId: "session",
      providerId: "provider",
      baseUrl: "https://Fixture.invalid/v1///?ignored=1",
      protocol: "openai_responses" as const,
      apiKeyId: "key-id",
      modelConfigId: "model-config",
      modelId: "model-id",
      cacheScope: "agent",
      promptCaching: {
        mode: "openai" as const,
        ttl: "5m" as const,
        modelFamily: "openai" as const,
        gatewaySessionAffinity: false,
      },
    };
    const key = modelWireContextScopeKey(scope);

    expect(key).toBe(modelWireContextScopeKey({ ...scope, baseUrl: "https://fixture.invalid/v1" }));
    for (const changed of [
      { sessionId: "other" },
      { providerId: "other" },
      { baseUrl: "https://fixture.invalid/v2" },
      { protocol: "anthropic_messages" as const },
      { apiKeyId: "other" },
      { modelConfigId: "other" },
      { modelId: "other" },
      { cacheScope: "title" },
      { promptCaching: { ...scope.promptCaching, ttl: "1h" as const } },
      { promptCaching: { ...scope.promptCaching, gatewaySessionAffinity: true } },
      { promptCaching: { ...scope.promptCaching, mode: "off" as const } },
    ]) {
      expect(modelWireContextScopeKey({ ...scope, ...changed })).not.toBe(key);
    }
  });

  it.each(protocols)(
    "%s places before/plain before the complete trailing steering sequence",
    async (protocol) => {
      const fetcher = requestFetcher(protocol);
      vi.stubGlobal("fetch", fetcher);
      const value = effectiveInput(protocol, {
        userPrefix: "STEERING_PREFIX",
        userSuffix: "STEERING_SUFFIX",
      });
      value.model.inputModalities = ["text", "image"];
      value.messages = [
        message("user", [{ type: "text", text: "Run lookup" }], 1),
        message(
          "assistant",
          [
            {
              type: "tool_call",
              callId: "call_1",
              name: "lookup",
              arguments: "{}",
              status: "completed",
            },
          ],
          2,
        ),
        message(
          "tool",
          [
            {
              type: "tool_result",
              callId: "call_1",
              output: "lookup complete",
              isError: false,
              images: [
                {
                  mimeType: "image/png",
                  dataUrl:
                    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
                  alt: "TOOL_IMAGE_ALT",
                },
              ],
            },
          ],
          3,
        ),
        message(
          "user",
          [
            { type: "text", text: "STEERING_ONE" },
            {
              type: "attachment",
              attachment: attachment({
                kind: "file",
                name: "steering-notes.txt",
                mimeType: "text/plain",
                extractedContent: extracted("STEERING_ATTACHMENT", "TEXT"),
              }),
            },
          ],
          4,
        ),
        message("user", [{ type: "text", text: "STEERING_TWO" }], 5),
      ];

      await collect(value);

      const body = requestBody(fetcher);
      const blocks = allUserBlocks(body, protocol);
      const userWireText = blocks
        .filter((block): block is JsonObject & { text: string } => typeof block.text === "string")
        .map((block) => block.text)
        .join("\n");
      const prefixIndex = userWireText.indexOf("STEERING_PREFIX");
      const firstSteeringIndex = userWireText.indexOf("STEERING_ONE");
      const lastSteeringIndex = userWireText.indexOf("STEERING_TWO");
      const suffixIndex = userWireText.indexOf("STEERING_SUFFIX");
      expect(firstSteeringIndex).toBeLessThan(lastSteeringIndex);
      expect(prefixIndex).toBeLessThan(firstSteeringIndex);
      expect(lastSteeringIndex).toBeLessThan(suffixIndex);
      expect(prefixIndex).toBeLessThan(suffixIndex);
    },
  );

  it("does not alter signed Responses continuation items when appending a suffix", async () => {
    const protocol: ProviderProtocol = "openai_responses";
    const fetcher = requestFetcher(protocol);
    vi.stubGlobal("fetch", fetcher);
    const value = effectiveInput(protocol, { userSuffix: "SIGNED_TAIL" });
    const endpointKey = responsesEndpointKey(value.provider.baseUrl);
    value.messages = [
      message(
        "assistant",
        [
          {
            type: "tool_call",
            callId: "call_1",
            name: "lookup",
            arguments: '{"query":"fixture"}',
            status: "completed",
          },
          {
            type: "responses_state",
            providerId: "provider",
            modelId: "fixture",
            endpointKey,
            items: [
              {
                type: "reasoning",
                id: "reasoning-1",
                encrypted_content: "SIGNED_OPAQUE_STATE",
                summary: [],
              },
              {
                type: "function_call",
                call_id: "call_1",
                name: "lookup",
                arguments: '{"query":"fixture"}',
              },
            ],
          },
        ],
        1,
      ),
      message(
        "tool",
        [
          {
            type: "tool_result",
            callId: "call_1",
            output: "signed-result",
            isError: false,
          },
        ],
        2,
      ),
    ];
    const original = structuredClone(value.messages);

    await collect(value);

    const body = requestBody(fetcher);
    const inputItems = records(body.input);
    expect(inputItems).toContainEqual({
      type: "reasoning",
      id: "reasoning-1",
      encrypted_content: "SIGNED_OPAQUE_STATE",
      summary: [],
    });
    expect(inputItems).toContainEqual({
      type: "function_call",
      call_id: "call_1",
      name: "lookup",
      arguments: '{"query":"fixture"}',
    });
    expect(inputItems.at(-1)).toEqual({
      role: "user",
      content: "SIGNED_TAIL",
    });
    expect(value.messages).toEqual(original);
  });

  it("moves legacy system context into ordinary user tail context", () => {
    const source = streamInput("openai_chat_completions");
    source.requestContext = {
      userPrefix: "STALE_PREFIX",
      userSuffix: "STALE_SUFFIX",
    };

    const replaced = withModelRequestContext(source, { userSuffix: "FRESH_SUFFIX" });
    expect(replaced.requestContext).toEqual({ userSuffix: "FRESH_SUFFIX" });
    expect(replaced.systemPrompt).toBe("BASE_SYSTEM");

    const legacyObject = withModelRequestContext(source, {
      systemContext: "LEGACY_OBJECT",
      userSuffix: "EXPLICIT_SUFFIX",
    });
    expect(legacyObject.requestContext).toEqual({
      userSuffix: "LEGACY_OBJECT\n\nEXPLICIT_SUFFIX",
    });
    expect(legacyObject.systemPrompt).toBe("BASE_SYSTEM");

    const legacyString = withModelRequestContext(source, "LEGACY_STRING");
    expect(legacyString.requestContext).toEqual({ userSuffix: "LEGACY_STRING" });
    expect(legacyString.systemPrompt).toBe("BASE_SYSTEM");
  });

  it("merges legacy and ordinary hook values without allowing a system-prefix rewrite", () => {
    const merged = mergeModelRequestContexts(
      "LEGACY_STRING",
      { systemContext: "LEGACY_SYSTEM", userPrefix: "PREFIX" },
      { userSuffix: "SUFFIX" },
    );

    expect(merged).toEqual({
      userPrefix: "PREFIX",
      userSuffix: "LEGACY_STRING\n\nLEGACY_SYSTEM\n\nSUFFIX",
    });
  });

  it.each(protocols)(
    "%s keeps the System Prompt byte-identical when a retry hook changes legacy context",
    async (protocol) => {
      const bodies: string[] = [];
      const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(String(init?.body ?? ""));
        return bodies.length === 1
          ? new Response("temporary", {
              status: 503,
              headers: { "retry-after-ms": "0" },
            })
          : responseFor(protocol);
      });
      vi.stubGlobal("fetch", fetcher);
      const value = streamInput(protocol);
      value.retry = { maxRetries: 1, onRetry: vi.fn() };
      value.beforeEachRequest = vi
        .fn<() => Promise<ModelRequestContext>>()
        .mockResolvedValueOnce("LEGACY_HOOK_ONE")
        .mockResolvedValueOnce({ systemContext: "LEGACY_HOOK_TWO" });

      await collect(value);

      expect(bodies).toHaveLength(2);
      const firstBody = JSON.parse(bodies[0] ?? "{}") as JsonObject;
      const secondBody = JSON.parse(bodies[1] ?? "{}") as JsonObject;
      expect(systemText(firstBody, protocol)).toBe("BASE_SYSTEM");
      expect(systemText(secondBody, protocol)).toBe("BASE_SYSTEM");
      expect(allUserText(firstBody, protocol)).toContain("LEGACY_HOOK_ONE");
      expect(allUserText(secondBody, protocol)).toContain("LEGACY_HOOK_ONE");
      expect(allUserText(secondBody, protocol)).toContain("LEGACY_HOOK_TWO");
    },
  );

  it("never carries stale system context into a later request", () => {
    const source = streamInput("openai_chat_completions");
    source.requestContext = { userSuffix: "STALE_SUFFIX" };

    const cleared = withModelRequestContext(source, { systemContext: "   " });
    expect(cleared.requestContext).toBeUndefined();
    expect(cleared.systemPrompt).toBe("BASE_SYSTEM");
  });

  it("replays the first suffix and appends the retry suffix without touching history", async () => {
    const protocol: ProviderProtocol = "openai_responses";
    const requestBodies: string[] = [];
    const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      requestBodies.push(String(init?.body ?? ""));
      return requestBodies.length === 1
        ? new Response("temporary", {
            status: 503,
            headers: { "retry-after-ms": "0" },
          })
        : responseFor(protocol);
    });
    vi.stubGlobal("fetch", fetcher);
    const value = effectiveInput(protocol, { userSuffix: "FIRST_SUFFIX" });
    const original = structuredClone(value.messages);
    const prepared: PreparedModelRequest[] = [];
    value.retry = { maxRetries: 1, onRetry: vi.fn() };
    value.firstRequestContext = { userSuffix: "FIRST_SUFFIX" };
    value.beforeEachRequest = vi.fn(async () => ({ userSuffix: "SECOND_SUFFIX" }));
    value.onRequestPrepared = (request) => prepared.push(request);

    await collect(value);

    expect(requestBodies).toHaveLength(2);
    expect(requestBodies[0]).toContain("FIRST_SUFFIX");
    expect(requestBodies[0]).not.toContain("SECOND_SUFFIX");
    expect(requestBodies[1]).toContain("SECOND_SUFFIX");
    expect(requestBodies[1]).toContain("FIRST_SUFFIX");
    expect(value.beforeEachRequest).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: value.provider.id,
        activeKeyId: expect.stringMatching(/^active:sha256:[a-f0-9]{32}$/u),
      }),
      value.model,
    );
    expect(value.messages).toEqual(original);
    expect(prepared).toHaveLength(2);
    expect(prepared[0]?.requestContext).toEqual({ userSuffix: "FIRST_SUFFIX" });
    expect(prepared[0]?.messages).toEqual(original);
    expect(prepared[1]?.requestContext).toEqual({ userSuffix: "SECOND_SUFFIX" });
    expect(prepared[1]?.messages).toEqual(original);
  });

  it("reuses firstRequestContext on retries when no per-request hook is configured", async () => {
    const protocol: ProviderProtocol = "openai_responses";
    const bodies: string[] = [];
    const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ""));
      return bodies.length === 1
        ? new Response("temporary", {
            status: 503,
            headers: { "retry-after-ms": "0" },
          })
        : responseFor(protocol);
    });
    vi.stubGlobal("fetch", fetcher);
    const value = streamInput(protocol);
    value.firstRequestContext = { userPrefix: "STABLE_PREFIX", userSuffix: "STABLE_SUFFIX" };
    value.retry = { maxRetries: 1, onRetry: vi.fn() };
    const prepared: PreparedModelRequest[] = [];
    value.onRequestPrepared = (request) => prepared.push(request);

    await collect(value);

    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body).toContain("STABLE_PREFIX");
      expect(body).toContain("STABLE_SUFFIX");
      expect(body.match(/STABLE_PREFIX/g)).toHaveLength(1);
      expect(body.match(/STABLE_SUFFIX/g)).toHaveLength(1);
    }
    expect(value.beforeEachRequest).toBeUndefined();
    expect(prepared).toHaveLength(2);
    expect(
      prepared.every(
        (request) => JSON.stringify(request.messages) === JSON.stringify(value.messages),
      ),
    ).toBe(true);
  });

  it("counts a dynamic suffix in output clamping and rejects an over-window suffix before fetch", async () => {
    const protocol: ProviderProtocol = "openai_responses";
    const fetcher = requestFetcher(protocol);
    vi.stubGlobal("fetch", fetcher);
    const suffix = `BUDGET_${"x".repeat(2400)}`;
    const requestContext = { userSuffix: suffix };
    const value = effectiveInput(protocol, requestContext);
    const ledger = new ModelWireContextLedger();
    value.maxOutputTokens = 100;
    const estimate = estimateModelInputTokens({
      ...value,
      requestContext,
      wireContextLedger: ledger,
    });
    value.model.contextWindow = estimate + 256 + 37;

    await collect({ ...value, wireContextLedger: ledger });

    expect(requestBody(fetcher).max_output_tokens).toBe(37);

    const rejected = effectiveInput(protocol, requestContext);
    rejected.model.contextWindow = estimate - 1;
    const unexpectedFetch = vi.fn(async () => responseFor(protocol));
    vi.stubGlobal("fetch", unexpectedFetch);
    await expect(collect(rejected)).rejects.toBeInstanceOf(ModelInputBudgetError);
    expect(unexpectedFetch).not.toHaveBeenCalled();
  });

  it("uses the provider 128624 anchor for a 200K request instead of rejecting a larger local estimate", async () => {
    const protocol: ProviderProtocol = "openai_responses";
    const fetcher = requestFetcher(protocol);
    vi.stubGlobal("fetch", fetcher);
    const value = streamInput(protocol);
    value.messages = [
      message("assistant", [{ type: "text", text: "x".repeat(760_000) }], 1),
      message("user", [{ type: "text", text: "Continue." }], 2),
    ];
    value.model.contextWindow = 200_000;
    value.maxOutputTokens = 8_192;
    const baselineEstimate = estimateModelInputTokens(value);
    expect(baselineEstimate).toBeGreaterThan(170_000);
    value.inputBudgetCalibration = {
      providerTokens: 128_624,
      baselineEstimate,
      providerId: value.provider.id,
      protocol,
      baseUrl: value.provider.baseUrl,
      modelId: value.model.modelId,
      modelConfigId: value.model.id,
      credential: modelCredentialCacheId(value.provider.activeKeyId, value.apiKey),
      systemPrompt: createHash("sha256").update(value.systemPrompt).digest("hex"),
      tools: createHash("sha256").update(JSON.stringify(value.tools)).digest("hex"),
      anchor: { id: "message-2", seq: 2 },
    };

    await collect(value);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(requestBody(fetcher).max_output_tokens).toBe(8_192);
  });
});

function attachment(
  overrides: Partial<ChatAttachmentInput> & Pick<ChatAttachmentInput, "kind" | "name" | "mimeType">,
): ChatAttachmentInput {
  const text = overrides.name.endsWith(".txt");
  const data = text
    ? Buffer.from("plain attachment")
    : Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      );
  return {
    ...overrides,
    size: data.length,
    dataUrl: `data:${overrides.mimeType};base64,${data.toString("base64")}`,
  };
}

function extracted(text: string, format: string) {
  return {
    text,
    format,
    warnings: [],
    truncated: false,
    parserVersion: 2,
    pdfMode: "ocr" as const,
    ...(format === "PDF" ? { pdf: { totalPages: 1, inspectedPages: 1, ocrPages: 0 } } : {}),
  };
}
