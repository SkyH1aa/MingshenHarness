import { z } from "zod";
import { botImportFile } from "../../shared/team-bots/bot-import-files";
import type { ImportedRule } from "../../shared/team-bots/bot-work";
import {
  BOT_MEMORY_MAX_LENGTH,
  BOT_NAME_MAX_LENGTH,
  BOT_SOUL_MAX_LENGTH,
  type TeamBotDraft,
} from "../../shared/team-bots/team-bot";
import { redactSecrets } from "../security/redact";

// Compatible with the safe text subset of Orca bot-package v1 and OpenClaw / Hermes exports.
// Only owner-selected text is examined. Never follow paths or import credential stores / grants.
const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine((v) => !v.includes("\0"))
    .transform((value) => redactSecrets(value));
const exported = z.object({
  type: z.literal("mingshen.team-bot/v1"),
  name: text(BOT_NAME_MAX_LENGTH),
  avatar: text(32),
  soul: text(BOT_SOUL_MAX_LENGTH),
  memory: text(BOT_MEMORY_MAX_LENGTH).optional(),
  skills: z
    .array(z.object({ name: text(160), instructions: text(12000) }))
    .max(16)
    .default([]),
});
const filesSchema = z
  .array(z.object({ name: z.string().max(180), content: z.string().max(128000) }))
  .min(1)
  .max(20)
  .refine((files) => files.reduce((n, f) => n + f.content.length, 0) <= 256000);
export function exportBotText(bot: TeamBotDraft, includeMemory: boolean) {
  const safe = exported.parse({
    type: "mingshen.team-bot/v1",
    name: bot.name,
    avatar: bot.avatar,
    soul: bot.soul,
    skills: bot.skills,
    ...(includeMemory ? { memory: bot.memory } : {}),
  });
  return JSON.stringify(safe, null, 2);
}
export function importBotText(input: unknown) {
  const files = filesSchema.parse(input);
  const patch: Partial<Pick<TeamBotDraft, "name" | "avatar" | "soul" | "memory" | "skills">> = {};
  const seen = new Set<string>();
  for (const file of files) {
    const key = file.name.toLowerCase();
    if (seen.has(key)) throw new Error("BOT_IMPORT_DUPLICATE");
    seen.add(key);
    if (key === "soul.md") patch.soul = text(BOT_SOUL_MAX_LENGTH).parse(file.content);
    else if (key === "memory.md") patch.memory = text(BOT_MEMORY_MAX_LENGTH).parse(file.content);
    else if (key === "identity.md") {
      const name = file.content
        .match(/^[ \t*-]*\**name\**[ \t]*:[ \t]*\**[ \t]*(.+?)[ \t]*$/im)?.[1]
        ?.replace(/\*+$/, "")
        .trim();
      if (name && !name.startsWith("(")) patch.name = text(BOT_NAME_MAX_LENGTH).parse(name);
    } else if (key === "skill.md") {
      const name = file.content.match(/^name:[ \t]*(.+)$/im)?.[1]?.trim();
      if (!name) throw new Error("BOT_SKILL_NAME_REQUIRED");
      patch.skills = [
        { name: text(160).parse(name), instructions: text(12000).parse(file.content) },
      ];
    } else if (key.endsWith(".json")) {
      const parsed: unknown = JSON.parse(file.content);
      if (
        key === "bot.json" &&
        z.object({ schemaVersion: z.literal(1) }).safeParse(parsed).success
      ) {
        const manifest = z
          .object({ name: text(BOT_NAME_MAX_LENGTH), purpose: text(200) })
          .parse(parsed);
        patch.name = manifest.name;
        patch.soul ??= manifest.purpose;
      } else {
        const { type: _format, ...fields } = exported.parse(parsed);
        Object.assign(patch, fields);
      }
    } else throw new Error("BOT_IMPORT_TEXT_ONLY");
  }
  if (!Object.keys(patch).length) throw new Error("BOT_IMPORT_EMPTY");
  return patch;
}

// Read only one exported workspace at a time. Jobs that run scripts or target
// another account are never translated into executable actions.
export function importBotFolder(input: unknown) {
  const files = filesSchema.parse(input);
  const names = new Set<string>();
  const imported: Partial<Pick<TeamBotDraft, "name" | "soul" | "memory" | "skills">> = {};
  const memory: string[] = [],
    skills: TeamBotDraft["skills"] = [],
    rules: ImportedRule[] = [];
  let skipped = 0;
  for (const file of files) {
    const key = file.name.toLowerCase();
    if (!botImportFile(file.name) || names.has(key)) throw new Error("BOT_IMPORT_UNSAFE_FILE");
    names.add(key);
    if (key === "cron/jobs.json") {
      const { jobs } = z
        .object({ jobs: z.array(z.unknown()).max(128) })
        .parse(JSON.parse(file.content));
      for (const job of jobs) {
        const result = z
          .object({
            name: text(120),
            schedule: z.object({
              kind: z.literal("cron"),
              expr: text(512),
              tz: text(64).optional(),
            }),
            payload: z.object({ kind: z.literal("agentTurn"), message: text(4000) }),
          })
          .safeParse(job);
        if (!result.success || rules.length >= 32) {
          skipped++;
          continue;
        }
        const row = result.data;
        if (!row.name.trim() || !row.schedule.expr.trim() || !row.payload.message.trim()) {
          skipped++;
          continue;
        }
        rules.push({
          name: row.name,
          source: "schedule",
          prompt: row.payload.message,
          schedule: row.schedule.expr,
          timezone: row.schedule.tz ?? "",
          filters: "",
          event: "",
        });
      }
    } else if (
      key.startsWith("memory/") ||
      key.startsWith("memories/") ||
      key === "user.md" ||
      key === "memory.md"
    ) {
      const note = text(BOT_MEMORY_MAX_LENGTH).parse(file.content);
      if (note.trim()) memory.push(key === "memory.md" ? note : "## " + file.name + "\n" + note);
    } else if (key.startsWith("skills/") || key === "skill.md") {
      const skill = importBotText([{ name: "SKILL.md", content: file.content }]).skills?.[0];
      if (!skill || skills.some((item) => item.name.toLowerCase() === skill.name.toLowerCase()))
        throw new Error("BOT_IMPORT_DUPLICATE");
      skills.push(skill);
    } else Object.assign(imported, importBotText([file]));
  }
  if (memory.length) imported.memory = text(BOT_MEMORY_MAX_LENGTH).parse(memory.join("\n\n"));
  if (skills.length > 16 || skills.reduce((n, s) => n + s.instructions.length, 0) > 48000)
    throw new Error("BOT_IMPORT_LIMIT");
  if (skills.length) imported.skills = skills;
  if (!Object.keys(imported).length && !rules.length) throw new Error("BOT_IMPORT_EMPTY");
  return { imported, importedRules: rules, skippedJobs: skipped };
}
