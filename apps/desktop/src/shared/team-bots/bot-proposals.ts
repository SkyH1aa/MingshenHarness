import { z } from "zod";

// Limits adapted from stablyai/orca@d0ea8932dcc6 bot-item-ask.ts and bot-look-around.ts (MIT).
const line = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .refine((value) => !value.includes("\0"));
export const botQuestion = z
  .object({
    text: line(2000),
    options: z.array(line(160)).max(8),
    recommended: z.number().int().min(0).optional(),
  })
  .refine(
    (value) =>
      new Set(value.options).size === value.options.length &&
      (value.recommended === undefined || value.recommended < value.options.length),
  );
export const botProposal = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("task"),
    title: line(80),
    why: line(400),
    ask: line(2000),
    assignee: line(64).optional(),
    link: line(1000).optional(),
  }),
  z.object({ kind: z.literal("memory"), fact: line(1000) }),
  z.object({
    kind: z.literal("schedule"),
    name: line(120),
    schedule: line(512),
    prompt: line(4000),
  }),
  z.object({ kind: z.literal("bot"), name: line(64), soul: line(4000) }),
]);
export type BotProposal = z.infer<typeof botProposal>;
export const botSuggestion = z.object({
  id: z.uuid(),
  botId: z.uuid(),
  revision: z.number().int().positive(),
  proposal: botProposal,
});
export type BotSuggestion = z.infer<typeof botSuggestion>;
const answerSchema = z
  .object({
    message: line(8000),
    question: botQuestion.optional(),
    suggestions: z.array(botProposal).max(5).default([]),
  })
  .strict();
export const BOT_RESPONSE_GUIDANCE = [
  "A plain final reply is enough. If you need a decision or want to propose changes, you may instead reply with BOT_REVIEW followed by exactly one JSON object.",
  'Use {"message":"explanation","question":{"text":"decision","options":["choice"],"recommended":0},"suggestions":[]}. Omit question when unnecessary.',
  'Suggest at most five objects. Choose {"kind":"task","title":"...","why":"...","ask":"...","assignee":"optional exact bot name"}, {"kind":"memory","fact":"..."}, {"kind":"schedule","name":"...","schedule":"0 9 * * 1-5","prompt":"..."} or {"kind":"bot","name":"...","soul":"..."}.',
  "Suggestions are drafts for the owner to approve. Never claim they were applied. Never include secrets.",
].join("\n");
export function reviewReply(text: string) {
  if (!text.startsWith("BOT_REVIEW")) return null;
  try {
    const parsed = answerSchema.safeParse(JSON.parse(text.slice("BOT_REVIEW".length).trim()));
    if (!parsed.success) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

// Same de-duplication as upstream for alternative GitHub issue / PR and Linear issue links.
export function suggestionKey(proposal: BotProposal) {
  if (proposal.kind === "task" && proposal.link) {
    try {
      const url = new URL(proposal.link);
      const parts = url.pathname.toLowerCase().split("/").filter(Boolean);
      const github = parts.findIndex((part) => part === "pull" || part === "issues");
      const linear = parts.indexOf("issue");
      const kept =
        github !== -1 && /^\d+$/.test(parts[github + 1] ?? "")
          ? parts.slice(0, github + 2)
          : linear !== -1 && parts[linear + 1]
            ? parts.slice(0, linear + 2)
            : parts;
      return "link:" + url.hostname.toLowerCase().replace(/^www\./, "") + "/" + kept.join("/");
    } catch {
      return "title:" + proposal.title.toLowerCase().trim();
    }
  }
  return (
    proposal.kind +
    ":" +
    (proposal.kind === "task"
      ? proposal.title
      : proposal.kind === "memory"
        ? proposal.fact
        : proposal.name
    )
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim()
  );
}
