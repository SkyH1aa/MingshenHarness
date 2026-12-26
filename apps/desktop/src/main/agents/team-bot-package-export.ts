// Adapted from stablyai/orca@d0ea8932dcc6 (MIT, Lovecast Inc.). See THIRD_PARTY_NOTICES.md.
// src/main/bots/sharing/bot-package-archive.ts and bot-package-export.ts.
// Write in memory and verify the exact reviewed bytes. No home directory traversal or cloud identity.
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { z } from "zod";
import {
  type BotPackagePreview,
  packageEvent,
  portableRule,
  portableSkill,
} from "../../shared/team-bots/bot-package";
import { soulDescription } from "../../shared/team-bots/bot-soul";
import type { BotTrigger } from "../../shared/team-bots/bot-work";
import type { TeamBot } from "../../shared/team-bots/team-bot";
import { importBotPackage, PROFILE_MEMORY_TOPIC, packageDigest } from "./team-bot-package";
import { hasUnsafeText, shareText, skillMdFor } from "./team-bot-share-text";
import { buildUstarEntryHeader, USTAR_BLOCK_BYTES, ustarPaddingBytes } from "./team-bot-ustar";

const selection = z.strictObject({
  agentHint: z.enum(["claude", "codex"]),
  includeSoul: z.boolean(),
  includeMemory: z.boolean(),
  skills: z.array(z.string().refine(portableSkill)).max(16),
  rules: z.array(z.strictObject({ id: z.uuid(), revision: z.number().int().positive() })).max(64),
});
const compress = promisify(gzip);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
function entry(path: string, text: string) {
  const bytes = Buffer.from(text, "utf8");
  const header = buildUstarEntryHeader(
    { path, size: bytes.length, mode: 0o644, type: "file" },
    "BOT_PACKAGE",
  );
  return [header, bytes, Buffer.alloc(ustarPaddingBytes(bytes.length))];
}
function documentFor(name: string, instructions: string, dropped: string[]) {
  const text = instructions.replace(/\r\n?/g, "\n");
  const doc = skillMdFor(
    text.startsWith("---") ? text : "---\nname: " + JSON.stringify(name) + "\n---\n" + text,
    name,
  );
  if (!doc || doc.text.length > 12000) throw new Error("BOT_PACKAGE_SKILL_INVALID");
  if (doc.dropped.length) dropped.push(name);
  return shareText(doc.text);
}
export async function exportBotPackage(
  bot: TeamBot,
  rules: BotTrigger[],
  raw: unknown,
): Promise<BotPackagePreview> {
  const choice = selection.parse(raw);
  if (
    new Set(choice.skills).size !== choice.skills.length ||
    new Set(choice.rules.map((r) => r.id)).size !== choice.rules.length
  )
    throw new Error("BOT_PACKAGE_DUPLICATE");
  const name = shareText(bot.name);
  if (hasUnsafeText(name) || !name.trim() || name !== bot.name)
    throw new Error("BOT_PACKAGE_NAME_INVALID");
  const soul = choice.includeSoul ? shareText(bot.soul) : "";
  const purpose = (soulDescription(soul) ?? "")
    .replace(/\s+/g, " ")
    .slice(0, 200)
    .replace(/[\ud800-\udbff]$/, "")
    .trim();
  const dropped: string[] = [];
  const parts = [{ path: "SOUL.md", text: soul, role: "soul" }];
  const skills = choice.skills.map((skillName) => {
    if (shareText(skillName) !== skillName) throw new Error("BOT_PACKAGE_SKILL_INVALID");
    const skill = bot.skills.find((s) => s.name === skillName);
    if (!skill) throw new Error("BOT_CONFLICT");
    parts.push({
      path: "skills/" + skillName + "/SKILL.md",
      role: "skill:" + skillName,
      text: documentFor(skillName, skill.instructions, dropped),
    });
    return { name: skillName };
  });
  const memory = [];
  if (choice.includeMemory && bot.memory) {
    parts.push({
      path: "memory/" + PROFILE_MEMORY_TOPIC + ".md",
      role: "memory",
      text: shareText(bot.memory),
    });
    memory.push({ topic: PROFILE_MEMORY_TOPIC });
  }
  const schedules = [],
    eventSuggestions = [];
  for (const selected of choice.rules) {
    const rule = rules.find(
      (r) => r.botId === bot.id && r.id === selected.id && r.revision === selected.revision,
    );
    if (!rule || !portableRule(rule)) throw new Error("BOT_TRIGGER_CONFLICT");
    const task = { name: shareText(rule.name), prompt: shareText(rule.prompt), results: "chat" };
    if (rule.source === "schedule") {
      if (schedules.length >= 32) throw new Error("BOT_PACKAGE_LIMIT");
      schedules.push({
        ...task,
        id: "s" + (schedules.length + 1),
        rrule: shareText(rule.schedule),
        ...(rule.timezone ? { timezone: shareText(rule.timezone) } : {}),
      });
    } else {
      const event = packageEvent(rule);
      if (!event || eventSuggestions.length >= 32) throw new Error("BOT_PACKAGE_LIMIT");
      eventSuggestions.push({
        ...task,
        id: "e" + (eventSuggestions.length + 1),
        ...event,
        ...(rule.filters ? { textContains: shareText(rule.filters) } : {}),
      });
    }
  }
  const manifest = {
    schemaVersion: 1,
    name,
    purpose,
    agentHint: choice.agentHint,
    tools: [],
    connectors: [],
    skills,
    memory,
    schedules,
    eventSuggestions,
  };
  parts.push({
    path: "dev.orca.bot-sharing/bot.json",
    role: "manifest",
    text: JSON.stringify(manifest, null, 2),
  });
  parts.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const files = parts.map(({ path, role, text }) => ({
    path,
    role,
    size: Buffer.byteLength(text),
    executable: false as const,
    classification: "text" as const,
    sha256: sha(text),
    identitySha256: sha(text.replace(/\r\n?/g, "\n")),
  }));
  const packageId = randomUUID();
  const transport = {
    schemaVersion: 1,
    kind: "bot",
    packageId,
    versionId: randomUUID(),
    name: "bot-" + packageId.replaceAll("-", ""),
    displayName: name,
    description: purpose,
    createdAt: new Date().toISOString(),
    files,
    botDigest: packageDigest(files),
  };
  const archive = await compress(
    Buffer.concat([
      ...entry("dev.orca.bot-sharing/manifest.json", JSON.stringify(transport)),
      ...parts.flatMap(({ path, text }) => entry(path, text)),
      Buffer.alloc(2 * USTAR_BLOCK_BYTES),
    ]),
  );
  await importBotPackage(archive);
  return {
    archive: new Uint8Array(archive),
    files: parts.map(({ path, text }) => ({ path, text })),
    dropped,
  };
}
