import { describe, expect, it, vi } from "vitest";
import type { ActivityEvent, SessionMessage } from "../../../shared/domain";
import type { ToolOutcome } from "../../../shared/tool-outcome";
import { toolOutcomeForActivity, toolOutcomeForToolCall } from "./format";

vi.mock("../i18n/index", () => ({ getLocale: () => "en", tr: (value: string) => value }));

type Outcome = Omit<ToolOutcome, "output" | "isError">;

const epoch = Date.parse("2026-01-01T00:00:00.000Z");
const time = (offset: number) => new Date(epoch + offset).toISOString();
const date = (value: number | string) => (typeof value === "number" ? time(value) : value);

function outcome(label: string): Outcome {
  return {
    status: "success",
    effect: "none",
    retryable: false,
    codes: [label],
    validation: { status: "validated", source: "builtin" },
    evidence: [],
  };
}

function message(
  seq: number,
  at: number | string,
  options: Partial<SessionMessage> = {},
): SessionMessage {
  return {
    id: `message-${seq}`,
    sessionId: "session",
    seq,
    role: "assistant",
    parts: [],
    createdAt: date(at),
    ...options,
  };
}

function result(
  seq: number,
  at: number | string,
  value: Outcome,
  callId = "call",
  sessionId = "session",
): SessionMessage {
  return message(seq, at, {
    sessionId,
    role: "tool",
    parts: [{ type: "tool_result", callId, output: "", isError: false, outcome: value }],
  });
}

function activity(at: number | string, options: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    id: "run:call",
    sessionId: "session",
    runId: "run",
    toolName: "test",
    kind: "tool",
    title: "Test",
    detail: "",
    status: "completed",
    startedAt: date(at),
    completedAt: null,
    durationMs: null,
    fileChange: null,
    ...options,
  };
}

// Keep this direct, pre-index implementation as an attribution oracle. In
// particular, its timestamp sort and sole-candidate fallback are intentional.
function referenceOutcome(
  messages: SessionMessage[],
  sessionId: string,
  callId: string,
  startedAt: number,
  nextUserAt: number,
  minimumSeq = Number.NEGATIVE_INFINITY,
): Outcome | undefined {
  const candidates = [...messages]
    .filter((item) => item.sessionId === sessionId)
    .sort((left, right) => left.seq - right.seq)
    .flatMap((item) =>
      item.parts.flatMap((part) =>
        part.type === "tool_result" && part.callId === callId && part.outcome
          ? [{ createdAt: Date.parse(item.createdAt), seq: item.seq, outcome: part.outcome }]
          : [],
      ),
    )
    .filter((candidate) => candidate.seq >= minimumSeq);
  if (!candidates.length) return undefined;
  const bounded = candidates.filter(
    (candidate) =>
      !Number.isFinite(startedAt) ||
      (candidate.createdAt >= startedAt - 5_000 && candidate.createdAt < nextUserAt),
  );
  if (bounded.length) {
    return bounded
      .sort((left, right) => left.createdAt - right.createdAt || left.seq - right.seq)
      .at(-1)?.outcome;
  }
  return candidates.length === 1 ? candidates[0]?.outcome : undefined;
}

function referenceActivity(event: ActivityEvent, messages: SessionMessage[]) {
  const prefix = `${event.runId}:`;
  const callId = event.id.startsWith(prefix) ? event.id.slice(prefix.length) : event.id;
  const ordered = [...messages]
    .filter((item) => item.sessionId === event.sessionId)
    .sort((left, right) => left.seq - right.seq);
  const startedAt = Date.parse(event.startedAt);
  const nextUser = Number.isFinite(startedAt)
    ? ordered.find((item) => item.role === "user" && Date.parse(item.createdAt) > startedAt)
    : undefined;
  return referenceOutcome(
    messages,
    event.sessionId,
    callId,
    startedAt,
    nextUser ? Date.parse(nextUser.createdAt) : Number.POSITIVE_INFINITY,
  );
}

function referenceToolCall(
  messages: SessionMessage[],
  callMessage: SessionMessage,
  callId: string,
) {
  const ordered = [...messages]
    .filter((item) => item.sessionId === callMessage.sessionId)
    .sort((left, right) => left.seq - right.seq);
  const nextUser = ordered.find((item) => item.role === "user" && item.seq > callMessage.seq);
  return referenceOutcome(
    messages,
    callMessage.sessionId,
    callId,
    Date.parse(callMessage.createdAt),
    nextUser ? Date.parse(nextUser.createdAt) : Number.POSITIVE_INFINITY,
    callMessage.seq,
  );
}

describe("tool outcome attribution", () => {
  it("isolates sessions and repeated call IDs in sequence-shuffled history", () => {
    const old = outcome("old");
    const current = outcome("current");
    const foreign = outcome("foreign");
    const messages = [
      result(8, 21_000, foreign, "call", "other"),
      message(7, 20_000, { role: "user" }),
      result(3, 1_000, old),
      result(6, 11_000, current),
      message(4, 10_000, { role: "user" }),
      message(2, 500, { role: "user", sessionId: "other" }),
    ];
    expect(toolOutcomeForActivity(activity(10_000), messages)).toBe(current);
    expect(toolOutcomeForToolCall(messages, message(5, 10_000), "call")).toBe(current);
    expect(toolOutcomeForActivity(activity(0), messages)).toBe(old);
    expect(toolOutcomeForActivity(activity(0, { sessionId: "absent" }), messages)).toBeUndefined();
  });

  it("strips only the exact activity run prefix", () => {
    const prefixed = outcome("prefixed");
    const literal = outcome("literal");
    const messages = [result(1, 1, prefixed), result(2, 2, literal, "other:call")];
    expect(toolOutcomeForActivity(activity(0), messages)).toBe(prefixed);
    expect(toolOutcomeForActivity(activity(0, { id: "other:call" }), messages)).toBe(literal);
    expect(toolOutcomeForActivity(activity(0, { id: "run:other:call" }), messages)).toBe(literal);
  });

  it("finds the first sequence-ordered activity boundary despite clock skew", () => {
    const included = outcome("included");
    const excluded = outcome("excluded");
    const messages = [
      message(7, 20_000, { role: "user" }),
      result(5, 25_000, included),
      message(1, "invalid", { role: "user" }),
      message(3, 10_000, { role: "user" }),
      message(4, 30_000, { role: "user" }),
      result(6, 31_000, excluded),
      message(2, 9_000, { role: "user" }),
    ];
    expect(toolOutcomeForActivity(activity(10_000), messages)).toBe(included);
    expect(toolOutcomeForActivity(activity(10_000), messages)).toBe(
      referenceActivity(activity(10_000), messages),
    );
  });

  it("uses the next user sequence, not its timestamp, for a tool-call boundary", () => {
    const excluded = outcome("excluded");
    const alsoExcluded = outcome("also-excluded");
    const messages = [
      message(5, 10_000, { role: "user" }),
      result(4, 10_000, excluded),
      result(6, 11_000, alsoExcluded),
      message(2, 50_000, { role: "user" }),
    ];
    expect(toolOutcomeForToolCall(messages, message(3, 10_000), "call")).toBeUndefined();
  });

  it("keeps the five-second lookbehind inclusive and next-user boundary exclusive", () => {
    const before = outcome("before");
    const inclusive = outcome("inclusive");
    const exclusive = outcome("exclusive");
    const messages = [
      result(1, 4_999, before),
      result(2, 5_000, inclusive),
      message(4, 20_000, { role: "user" }),
      result(5, 20_000, exclusive),
    ];
    expect(toolOutcomeForActivity(activity(10_000), messages)).toBe(inclusive);
    expect(toolOutcomeForToolCall(messages, message(0, 10_000), "call")).toBe(inclusive);
  });

  it("retains sole-candidate fallback but does not guess between out-of-window results", () => {
    const sole = outcome("sole");
    const another = outcome("another");
    const messages = [result(1, -30_000, sole)];
    expect(toolOutcomeForActivity(activity(10_000), messages)).toBe(sole);
    expect(toolOutcomeForToolCall(messages, message(0, 10_000), "call")).toBe(sole);
    const multiple = [...messages, result(2, -20_000, another)];
    expect(toolOutcomeForActivity(activity(10_000), multiple)).toBeUndefined();
    expect(toolOutcomeForToolCall(multiple, message(0, 10_000), "call")).toBeUndefined();
  });

  it("applies the call sequence floor before single-candidate fallback", () => {
    const earlier = outcome("earlier");
    const later = outcome("later");
    const messages = [result(1, 11_000, earlier), result(4, -20_000, later)];
    expect(toolOutcomeForToolCall(messages, message(3, 10_000), "call")).toBe(later);
    expect(toolOutcomeForToolCall(messages, message(5, 10_000), "call")).toBeUndefined();
  });

  it("preserves invalid-date fallback and invalid-start ordering", () => {
    const invalid = outcome("invalid");
    const earlier = outcome("earlier");
    const later = outcome("later");
    const onlyInvalid = [result(1, "invalid", invalid)];
    expect(toolOutcomeForActivity(activity(0), onlyInvalid)).toBe(invalid);
    const messages = [
      result(1, 1_000, earlier),
      result(2, "invalid", invalid),
      result(3, 2_000, later),
      message(4, 1_500, { role: "user" }),
    ];
    expect(toolOutcomeForActivity(activity("invalid"), messages)).toBe(later);
    expect(toolOutcomeForToolCall(messages, message(0, "invalid"), "call")).toBe(later);
    expect(toolOutcomeForActivity(activity(0), messages)).toBe(earlier);
  });

  it("does not reinterpret an invalid next-user date for tool-call windows", () => {
    const first = outcome("first");
    const second = outcome("second");
    const boundary = message(2, "invalid", { role: "user" });
    expect(toolOutcomeForToolCall([result(1, 1_000, first), boundary], message(0, 0), "call")).toBe(
      first,
    );
    expect(
      toolOutcomeForToolCall(
        [result(1, 1_000, first), boundary, result(3, 2_000, second)],
        message(0, 0),
        "call",
      ),
    ).toBeUndefined();
  });

  it("keeps stable original part order when both timestamp and sequence tie", () => {
    const first = outcome("first");
    const second = outcome("second");
    const third = outcome("third");
    const messages = [
      result(1, 1_000, first),
      message(1, 1_000, {
        role: "tool",
        parts: [
          { type: "tool_result", callId: "call", output: "", isError: false, outcome: second },
          { type: "tool_result", callId: "call", output: "", isError: false, outcome: third },
          { type: "tool_result", callId: "call", output: "", isError: false },
        ],
      }),
    ];
    expect(toolOutcomeForActivity(activity(0), messages)).toBe(third);
    expect(toolOutcomeForToolCall(messages, message(0, 0), "call")).toBe(third);
  });

  it("observes replacement arrays with reused IDs, appended results and changed boundaries", () => {
    const original = outcome("original");
    const replacement = outcome("replacement");
    const appended = outcome("appended");
    const initial = [result(1, 1_000, original), message(5, 5_000, { role: "user" })];
    const changed = [result(1, 1_000, replacement), initial[1] as SessionMessage];
    const extended = [...changed, result(4, 4_000, appended)];
    const bounded = [
      extended[0] as SessionMessage,
      message(2, 2_000, { role: "user" }),
      extended[2] as SessionMessage,
    ];
    for (const [messages, expected] of [
      [initial, original],
      [changed, replacement],
      [extended, appended],
      [bounded, replacement],
      [initial, original],
    ] as const) {
      expect(toolOutcomeForActivity(activity(0), messages)).toBe(expected);
      expect(toolOutcomeForToolCall(messages, message(0, 0), "call")).toBe(expected);
    }
  });

  it("matches the direct oracle across shuffled, reused and malformed-date fixtures", () => {
    const fixtures = [
      result(3, 1_000, outcome("a")),
      message(1, "invalid", { role: "user" }),
      result(8, "invalid", outcome("b")),
      result(4, 20_000, outcome("foreign"), "call", "other"),
      message(5, 30_000, { role: "user" }),
      result(8, 20_000, outcome("c")),
      message(9, 15_000, { role: "user" }),
      result(6, 29_999, outcome("d"), "other:call"),
      message(2, 0, { role: "user" }),
      result(8, 20_000, outcome("e")),
    ];
    const arrangements = [
      fixtures,
      [...fixtures].reverse(),
      [...fixtures.slice(4), ...fixtures.slice(0, 4)],
      fixtures.filter((_, index) => index % 2 === 0),
      [],
    ];
    for (const messages of arrangements) {
      for (const sessionId of ["session", "other", "missing"]) {
        for (const startedAt of [-10_000, 0, 10_000, 20_000, 30_000, "invalid"]) {
          for (const id of ["run:call", "other:call", "run:other:call", "missing"]) {
            const event = activity(startedAt, { sessionId, id });
            expect(toolOutcomeForActivity(event, messages)).toBe(
              referenceActivity(event, messages),
            );
          }
          for (const seq of [0, 3, 5, 8, 10]) {
            const call = message(seq, startedAt, { sessionId });
            for (const callId of ["call", "other:call", "missing"]) {
              expect(toolOutcomeForToolCall(messages, call, callId)).toBe(
                referenceToolCall(messages, call, callId),
              );
            }
          }
        }
      }
    }
  });

  it("does not traverse committed history again for repeated activity and tool lookups", () => {
    const reads = { parts: 0, metadata: 0 };
    const messages = Array.from({ length: 1_000 }, (_, index) => {
      const item = result(index, index, outcome(`result-${index}`), `call-${index % 25}`);
      const parts = item.parts;
      const sessionId = item.sessionId;
      const seq = item.seq;
      Object.defineProperties(item, {
        parts: {
          enumerable: true,
          get: () => {
            reads.parts += 1;
            return parts;
          },
        },
        sessionId: {
          enumerable: true,
          get: () => {
            reads.metadata += 1;
            return sessionId;
          },
        },
        seq: {
          enumerable: true,
          get: () => {
            reads.metadata += 1;
            return seq;
          },
        },
      });
      return item;
    });
    const call = message(0, 0);
    expect(toolOutcomeForActivity(activity(0, { id: "run:call-0" }), messages)).toBeDefined();
    const primedReads = { ...reads };
    expect(primedReads.parts).toBe(1_000);
    for (let index = 0; index < 100; index += 1) {
      const callId = `call-${index % 25}`;
      expect(toolOutcomeForActivity(activity(0, { id: `run:${callId}` }), messages)).toBeDefined();
      expect(toolOutcomeForToolCall(messages, call, callId)).toBeDefined();
    }
    expect(reads).toEqual(primedReads);
  });
});
