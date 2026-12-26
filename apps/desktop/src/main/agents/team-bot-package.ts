// Text subset adapted from stablyai/orca@d0ea8932dcc6 (MIT, Lovecast Inc.), bot-package-transport,
// skill-package-tar and skill-package-identity. See THIRD_PARTY_NOTICES.md.
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { z } from "zod";
import { BOT_SOURCES, type ImportedRule } from "../../shared/team-bots/bot-work";
import {
  BOT_MEMORY_MAX_LENGTH,
  BOT_NAME_MAX_LENGTH,
  BOT_SOUL_MAX_LENGTH,
} from "../../shared/team-bots/team-bot";
import { redactSecrets } from "../security/redact";

const decompress = promisify(gunzip);
export const PROFILE_MEMORY_TOPIC = "profile-notes";
const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const partName = z.string().regex(/^[a-z0-9-]{1,64}$/);
const file = z.object({
  path: z.string().min(1).max(160),
  size: z.number().int().min(0).max(262144),
  role: z.string().max(72),
  sha256: hash,
  identitySha256: hash,
  classification: z.literal("text"),
  executable: z.literal(false),
});
const transport = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal("bot"),
  displayName: z.string().min(1).max(BOT_NAME_MAX_LENGTH),
  botDigest: hash,
  files: z.array(file).min(2).max(82),
});
const clean = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .transform((value) => redactSecrets(value));
const task = z.object({ name: clean(120), prompt: clean(4000) });
const manifest = z.object({
  schemaVersion: z.literal(1),
  name: clean(BOT_NAME_MAX_LENGTH),
  purpose: z.string().max(200),
  memory: z.array(z.object({ topic: partName })).max(64),
  skills: z.array(z.object({ name: partName })).max(16),
  schedules: z.array(task.extend({ rrule: clean(512), timezone: clean(64).optional() })).max(32),
  eventSuggestions: z
    .array(
      task.extend({
        source: z.enum([...BOT_SOURCES, "gmail"]),
        event: clean(160),
        textContains: clean(200).optional(),
      }),
    )
    .max(32),
  tools: z.array(z.unknown()).max(32).default([]),
  connectors: z.array(z.unknown()).max(8).default([]),
});
export const ruleSchema = task.extend({
  source: z.enum(["schedule", ...BOT_SOURCES]),
  event: z.string().max(160),
  schedule: z.string().max(512),
  timezone: z.string().max(100),
  filters: z.string().max(200),
});
export function importedRules(raw: unknown): ImportedRule[] {
  return z.array(ruleSchema).max(64).parse(raw);
}
export function packageDigest(files: z.infer<typeof file>[]) {
  return sha(
    JSON.stringify(
      files.map(({ path, role, executable, classification, identitySha256 }) => ({
        path,
        role,
        executable,
        classification,
        identitySha256,
      })),
    ),
  );
}
function invalid(): never {
  throw new Error("BOT_PACKAGE_INVALID");
}
function readString(header: Buffer, start: number, size: number) {
  const end = header.indexOf(0, start);
  return header
    .subarray(start, end < 0 ? start + size : Math.min(end, start + size))
    .toString("utf8");
}
function octal(header: Buffer, start: number, size: number) {
  const value = readString(header, start, size).trim();
  if (!/^[0-7]+$/.test(value)) invalid();
  return Number.parseInt(value, 8);
}
// No extraction or path resolution. PAX, links, scripts, executable files and avatar binaries
// are outside this importer's accepted subset. Limit decompression before parsing anything.
function unpack(bytes: Buffer) {
  let cursor = 0;
  const next = (expected: string) => {
    const header = bytes.subarray(cursor, cursor + 512);
    cursor += 512;
    if (
      header.length !== 512 ||
      readString(header, 257, 6) !== "ustar" ||
      readString(header, 263, 2) !== "00" ||
      !(header[156] === 0 || header[156] === 48) ||
      (octal(header, 100, 8) & 0o111) !== 0
    )
      invalid();
    const checksum = octal(header, 148, 8),
      copy = Buffer.from(header);
    copy.fill(32, 148, 156);
    if (copy.reduce((n, b) => n + b, 0) !== checksum) invalid();
    const prefix = readString(header, 345, 155),
      name = readString(header, 0, 100);
    if ((prefix ? prefix + "/" + name : name) !== expected) invalid();
    const size = octal(header, 124, 12);
    if (size > 262144 || cursor + size > bytes.length) invalid();
    const data = bytes.subarray(cursor, cursor + size);
    cursor += Math.ceil(size / 512) * 512;
    if (data.includes(0)) invalid();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    return { data, text };
  };
  const index = transport.parse(JSON.parse(next("dev.orca.bot-sharing/manifest.json").text));
  if (packageDigest(index.files) !== index.botDigest) invalid();
  const parts = new Map<string, string>();
  let previous = "";
  for (const entry of index.files) {
    const skill = /^skills\/([a-z0-9-]{1,64})\/SKILL[.]md$/.exec(entry.path)?.[1];
    const role =
      entry.path === "SOUL.md"
        ? "soul"
        : entry.path === "dev.orca.bot-sharing/bot.json"
          ? "manifest"
          : /^memory\/[a-z0-9-]{1,64}[.]md$/.test(entry.path)
            ? "memory"
            : skill
              ? "skill:" + skill
              : null;
    if (role !== entry.role || previous >= entry.path) invalid();
    previous = entry.path;
    const { data, text } = next(entry.path);
    if (
      data.length !== entry.size ||
      sha(data) !== entry.sha256 ||
      sha(text.replace(/\r\n?/g, "\n")) !== entry.identitySha256
    )
      invalid();
    parts.set(entry.path, text);
  }
  if (
    bytes.length - cursor < 1024 ||
    bytes.length % 512 !== 0 ||
    bytes.subarray(cursor).some((b) => b !== 0)
  )
    invalid();
  const take = (path: string) => {
    const text = parts.get(path);
    if (text === undefined) invalid();
    parts.delete(path);
    return text;
  };
  const bot = manifest.parse(JSON.parse(take("dev.orca.bot-sharing/bot.json")));
  if (bot.name !== index.displayName) invalid();
  const soul = redactSecrets(take("SOUL.md"));
  const memory = bot.memory
    .map(
      ({ topic }) =>
        (topic === PROFILE_MEMORY_TOPIC && bot.memory.length === 1 ? "" : "## " + topic + "\n") +
        redactSecrets(take("memory/" + topic + ".md")),
    )
    .join("\n\n");
  const skills = bot.skills.map(({ name }) => {
    const content = take("skills/" + name + "/SKILL.md");
    const lines = content.replace(/\r\n?/g, "\n").split("\n"),
      end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
    const names = lines.slice(1, end).filter((line) => /^name:/.test(line));
    if (
      lines[0]?.trimEnd() !== "---" ||
      end < 1 ||
      names.length !== 1 ||
      names[0]
        ?.slice(5)
        .trim()
        .replace(/^["']|["']$/g, "") !== name
    )
      invalid();
    return { name, instructions: clean(12000).parse(content) };
  });
  if (
    parts.size ||
    memory.length > BOT_MEMORY_MAX_LENGTH ||
    soul.length > BOT_SOUL_MAX_LENGTH ||
    skills.reduce((n, s) => n + s.instructions.length, 0) > 48000
  )
    invalid();
  const rules = importedRules([
    ...bot.schedules.map((row) => ({
      name: row.name,
      prompt: row.prompt,
      schedule: row.rrule,
      timezone: row.timezone ?? "",
      source: "schedule",
      event: "",
      filters: "",
    })),
    ...bot.eventSuggestions.map((row) => ({
      name: row.name,
      prompt: row.prompt,
      source: row.source === "gmail" ? "google" : row.source,
      event:
        row.source === "gmail" && row.event === "new_email"
          ? "new_mail"
          : row.source === "github" && row.event === "comment"
            ? "issue_comment"
            : row.event,
      filters: row.textContains ?? "",
      schedule: "",
      timezone: "",
    })),
  ]);
  return {
    imported: {
      name: bot.name,
      soul,
      ...(memory ? { memory } : {}),
      ...(skills.length ? { skills } : {}),
    },
    importedRules: rules,
    excludedConnections: bot.tools.length + bot.connectors.length,
  };
}
export async function importBotPackage(raw: unknown) {
  if (!(raw instanceof Uint8Array) || raw.length < 20 || raw.length > 1024 * 1024)
    throw new Error("BOT_PACKAGE_LIMIT");
  try {
    return unpack(await decompress(raw, { maxOutputLength: 2 * 1024 * 1024 }));
  } catch {
    throw new Error(
      "BOT_PACKAGE_INVALID: Choose an intact Orca v1 text-only tar.gz package without executables, extra files or binary assets.",
    );
  }
}
