import { z } from "zod";
import type { BotSource } from "../../shared/team-bots/bot-work";
import { validateSlackCard } from "../../shared/team-bots/connectors/slack-card";
import {
  matchesWebhookCall,
  WEBHOOK_FILTER_LIMITS,
  WEBHOOK_WHERE_OPS,
  type WebhookFilters,
  webhookBodyFits,
  webhookCallSubject,
  webhookFiltersProblem,
  webhookPicks,
  webhookRuleBytes,
} from "../../shared/team-bots/connectors/webhook-matcher";
import { redactSecrets } from "../security/redact";
import { botText } from "./team-bot-items";

const filtersSchema = z.strictObject({
  where: z
    .array(
      z.strictObject({
        path: botText(200),
        op: z.enum(WEBHOOK_WHERE_OPS),
        values: z.array(botText(200)).max(10).optional(),
      }),
    )
    .max(8)
    .optional(),
  textContains: botText(200).optional(),
  pick: z.array(botText(200)).max(12).optional(),
  subjectFrom: botText(200).optional(),
  subject: botText(200).optional(),
});
export function webhookFilters(text: string) {
  const filters = filtersSchema.parse(JSON.parse(text.trim() || "{}")) as WebhookFilters;
  const problem = webhookFiltersProblem(filters);
  if (problem) throw new Error(problem);
  if (webhookRuleBytes(filters) > WEBHOOK_FILTER_LIMITS.maxRuleBytes)
    throw new Error("BOT_FILTER_LIMIT");
  return filters;
}
export const webhookInput = z.strictObject({
  body: z.unknown(),
  headers: z.record(z.string().max(80), z.string().max(1000)).default({}),
});
export function webhookMessage(
  filtersText: string,
  webhook: z.infer<typeof webhookInput> | undefined,
  text: string,
) {
  const filters = webhookFilters(filtersText);
  if (!webhook && filtersText.trim()) throw new Error("BOT_WEBHOOK_REQUIRED");
  if (!webhook) return text;
  if (!webhookBodyFits(webhook.body) || !Object.hasOwn(webhook, "body"))
    throw new Error("BOT_WEBHOOK_LIMIT");
  // Credentials and cookies are never part of a filter or a picked field.
  const headers = Object.fromEntries(
    Object.entries(webhook.headers)
      .filter(([key]) => !/auth|token|cookie|secret|key|signature/i.test(key))
      .map(([key, value]) => [key.toLowerCase(), value]),
  );
  const call = { body: webhook.body, headers };
  if (!matchesWebhookCall(filters, call)) throw new Error("BOT_FILTER_MISMATCH");
  const picks = webhookPicks(filters, call);
  return JSON.stringify({ text, subject: webhookCallSubject(filters, call), fields: picks }).slice(
    0,
    4000,
  );
}

// The trusted adapter delivers only to the authenticated event's original destination.
// Attachments contain generated text. Never read paths supplied by an agent or a connector.
const response = z.strictObject({
  leaveThread: z.literal(true).optional(),
  text: botText(8000).optional(),
  choices: z.array(botText(75)).min(1).max(10).optional(),
  react: botText(32).optional(),
  card: z.unknown().optional(),
  notes: z
    .array(
      z.strictObject({
        path: botText(300),
        line: z.number().int().positive(),
        text: botText(2000),
      }),
    )
    .min(1)
    .max(30)
    .optional(),
  files: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[\p{L}\p{N}_ -]{1,80}\.(?:txt|md|csv|json)$/u),
        content: botText(8000),
      }),
    )
    .min(1)
    .max(10)
    .optional(),
});
export function botConnectorGuidance(source: BotSource) {
  const rules = [
    "Reply to the sender in plain text. If no reply is needed return only NO_REPLY. Never choose the destination.",
    'Only when asked to leave the current thread, reply BOT_REPLY {"leaveThread":true} alone.',
  ];
  if (source === "slack")
    rules.push(
      'For optional Slack choices, a standalone reaction or a standalone Slack card, reply BOT_REPLY followed by JSON: {"text":"...","choices":["..."]}, {"react":"👍"} or {"card":{"title":"...","blocks":[{"type":"text","text":"..."}]}}.',
    );
  if (source === "github")
    rules.push(
      'For an inline review reply BOT_REPLY followed by JSON: {"text":"review","notes":[{"path":"relative/file","line":1,"text":"note"}]}.',
    );
  if (["slack", "feishu", "lark"].includes(source))
    rules.push(
      'For generated text attachments reply BOT_REPLY followed by JSON: {"text":"summary","files":[{"name":"report.txt","content":"..."}]}.',
    );
  return rules.join("\n");
}
export function connectorReply(source: BotSource, raw: string) {
  const text = redactSecrets(raw);
  if (!text.startsWith("BOT_REPLY")) return { text: text || null };
  const data = response.parse(JSON.parse(text.slice("BOT_REPLY".length).trim()));
  if (data.leaveThread) {
    if (Object.keys(data).length !== 1) throw new Error("BOT_LEAVE_THREAD_ALONE");
    return { text: null, leaveThread: true };
  }
  if (data.card !== undefined) {
    if (source !== "slack" || Object.keys(data).length !== 1)
      throw new Error("BOT_CARD_UNAVAILABLE");
    const result = validateSlackCard(data.card);
    if (!result.ok) throw new Error("BOT_CARD_INVALID");
    return { text: null, card: result.card };
  }
  if (data.react) {
    if (
      source !== "slack" ||
      Object.keys(data).length !== 1 ||
      ["👀", "✅", "eyes", "white_check_mark"].includes(data.react)
    )
      throw new Error("BOT_REACTION_UNAVAILABLE");
    return { text: null, react: data.react };
  }
  if (!data.text && !data.files) throw new Error("BOT_REPLY_EMPTY");
  if (
    data.choices &&
    (source !== "slack" || !data.text || new Set(data.choices).size !== data.choices.length)
  )
    throw new Error("BOT_CHOICES_UNAVAILABLE");
  if (
    data.notes &&
    (source !== "github" ||
      data.notes.some((note) => /^(?:[a-z]:|[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(note.path)))
  )
    throw new Error("BOT_NOTES_UNAVAILABLE");
  if (data.files && !["slack", "feishu", "lark"].includes(source))
    throw new Error("BOT_ATTACHMENTS_UNAVAILABLE");
  return { ...data, text: data.text ?? null };
}
