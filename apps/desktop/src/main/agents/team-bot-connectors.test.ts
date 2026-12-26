import { describe, expect, it } from "vitest";
import { connectorReply, webhookFilters, webhookMessage } from "./team-bot-connectors";

describe("Bot connector compatibility", () => {
  const encode = (value: unknown) => "BOT_REPLY " + JSON.stringify(value);
  it("uses the upstream matcher and supplies only the requested fields to an incoming event", () => {
    const filters = JSON.stringify({
      where: [{ path: "body.level", op: "=", values: ["high"] }],
      pick: ["body.title", "headers.authorization"],
      subjectFrom: "body.ticket",
    });
    const input = {
      headers: { Authorization: "private" },
      body: { level: "high", ticket: 12, title: "Review", other: "private" },
    };
    expect(JSON.parse(webhookMessage(filters, input, "alert"))).toEqual({
      text: "alert",
      subject: "12",
      fields: [{ path: "body.title", value: "Review" }],
    });
    expect(() => webhookMessage(filters, { ...input, body: { level: "low" } }, "alert")).toThrow(
      "BOT_FILTER_MISMATCH",
    );
    expect(() => webhookFilters('{"pick":["body.constructor"]}')).toThrow();
  });
  it("refuses unsupported response types and reserved reactions instead of posting them as text", () => {
    const card = { title: "Review", blocks: [{ type: "text", text: "Please check" }] };
    expect(connectorReply("slack", encode({ card }))).toEqual({ text: null, card });
    expect(() => connectorReply("linear", encode({ card }))).toThrow("BOT_CARD_UNAVAILABLE");
    expect(() => connectorReply("slack", encode({ react: "✅" }))).toThrow(
      "BOT_REACTION_UNAVAILABLE",
    );
    expect(connectorReply("slack", encode({ react: "👍" }))).toEqual({ react: "👍", text: null });
    expect(() => connectorReply("github", encode({ text: "Hi", choices: ["OK"] }))).toThrow(
      "BOT_CHOICES_UNAVAILABLE",
    );
  });
  it("validates generated attachments and inline review locations without reading any path", () => {
    const note = {
      text: "Review",
      notes: [{ path: "src/index.ts", line: 7, text: "Confirm this" }],
    };
    const attachment = { text: "Read", files: [{ name: "report.md", content: "Generated" }] };
    expect(connectorReply("github", encode(note))).toEqual(note);
    expect(connectorReply("lark", encode(attachment))).toEqual(attachment);
    expect(() => connectorReply("github", encode(attachment))).toThrow(
      "BOT_ATTACHMENTS_UNAVAILABLE",
    );
    expect(() =>
      connectorReply("feishu", encode({ files: [{ name: "../report.md", content: "x" }] })),
    ).toThrow();
    expect(connectorReply("feishu", "Bearer dummy-fixture-value")).toEqual({
      text: "Bearer [REDACTED]",
    });
  });
});
