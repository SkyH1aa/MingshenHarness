import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { SessionView } from "../../shared/domain";
import { isTextModel } from "../../shared/model-capabilities";
import {
  botMemoryOmittedNote,
  loadedBotMemoryLines,
} from "../../shared/team-bots/bot-memory-lines";
import { newBotName } from "../../shared/team-bots/bot-name";
import { isStarterSoul, soulDescription } from "../../shared/team-bots/bot-soul";
import { BOT_TEMPLATE_SKILL_TEXT } from "../../shared/team-bots/bot-template-skills";
import { botTemplate } from "../../shared/team-bots/bot-templates";
import type { BotGuide, BotGuideChange } from "../../shared/team-bots/bot-work";
import {
  BOT_LIMIT,
  BOT_MEMORY_MAX_LENGTH,
  BOT_NAME_MAX_LENGTH,
  BOT_SOUL_MAX_LENGTH,
  type BotSaveInput,
  type TeamBot,
  type TeamBotSnapshot,
  type TeamBotSummary,
} from "../../shared/team-bots/team-bot";
import type { Repository } from "../storage/repository";
import { type BotPicture, isPictureData } from "./team-bot-picture";

const label = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((value) => !/\p{Cc}/u.test(value));
const body = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !value.includes("\0"));
const name = z
  .string()
  .trim()
  .max(BOT_NAME_MAX_LENGTH)
  .refine((value) => !/\p{Cc}/u.test(value));
const notifications = z.object({
  needsPermission: z.boolean(),
  taskComplete: z.boolean(),
  couldNotFinish: z.boolean(),
});
const draft = z.object({
  name,
  agentProfileId: label,
  soul: body(BOT_SOUL_MAX_LENGTH),
  memory: body(BOT_MEMORY_MAX_LENGTH),
  modelId: label.nullable(),
  effort: label.nullable(),
  paused: z.boolean(),
  queueFollowups: z.boolean().default(false),
  taskWorktree: z.boolean().default(false),
  hostMcpServers: z.boolean(),
  mcpServerIds: z.array(label).max(64).default([]),
  skills: z
    .array(z.object({ name: label, instructions: body(12_000) }))
    .max(16)
    .default([])
    .refine(
      (skills) =>
        new Set(skills.map((s) => s.name.toLowerCase())).size === skills.length &&
        skills.every((s) => s.instructions.trim()) &&
        skills.reduce((n, s) => n + s.instructions.length, 0) <= 48000,
    ),
  notifications,
  templateId: label.nullable().refine((value) => value === null || botTemplate(value) !== null),
  avatar: z.string().max(32),
  avatarColor: z
    .string()
    .regex(/^#[0-9a-f]{6}$/)
    .optional(),
  folder: name,
  itemsStale: z.union([
    z.literal(3),
    z.literal(5),
    z.literal(7),
    z.literal(14),
    z.literal("never"),
  ]),
});
const version = z.number().int().positive();
const snapshot = z.object({
  id: z.uuid(),
  revision: version,
  name: name.min(1),
  prompt: body(200_000),
  effort: label.nullable(),
  hostMcpServers: z.boolean(),
  mcpServerIds: z.array(label).max(64),
  notifications,
});
export function validBotSnapshot(id: unknown, value: unknown) {
  if (id === undefined) return value === undefined;
  const parsed = snapshot.safeParse(value);
  return parsed.success && parsed.data.id === id;
}
const summary = z.object({
  id: z.uuid(),
  revision: version,
  name: name.min(1),
  agentProfileId: label,
  paused: z.boolean(),
  avatar: z.string().max(32),
  avatarColor: draft.shape.avatarColor,
  avatarThumbnail: z.string().max(8192).refine(isPictureData).optional(),
  folder: name,
  description: z.string().max(500),
  itemsStale: draft.shape.itemsStale.default(5),
  queueFollowups: z.boolean().default(false),
  updatedAt: version,
});
const stored = draft.extend({
  id: z.uuid(),
  revision: version,
  createdAt: version,
  updatedAt: version,
  scope: z.string().length(64),
});
const indexSchema = z.array(summary).max(BOT_LIMIT);
const saveInput = z.object({
  id: z.uuid().optional(),
  expectedRevision: version.optional(),
  draft,
});
export const botRecordKey = (id: string) => "agentTeams.bot." + id;
const pictureKey = (id: string) => "agentTeams.botPicture." + id;
const guideKey = (id: string) => "agentTeams.botGuide." + id;
const guideRecord = z.object({
  state: z.enum(["pending", "skipped", "completed"]),
  revision: version,
});
const guideChange = z.object({
  action: z.enum(["skip", "complete", "reopen"]),
  revision: z.number().int().nonnegative(),
});
export const botSeatKey = (sessionId: string) => "agentTeams.botSeat." + sessionId;
export const roomPermit = (itemId: string) => "agentTeams.botRoomMember." + itemId;
const seatSchema = z.object({
  roomId: z.uuid().optional(),
  sessionId: label,
  sourceSessionId: label,
  botId: z.uuid(),
  itemId: z.uuid(),
  restricted: z.boolean(),
  taskWorktree: z.boolean().default(false),
  external: z.boolean().default(false),
  scope: z.string().length(64),
});
const indexKey = (scope: string) => "agentTeams.roster." + scope;
export function botScope(session: SessionView): string {
  if (session.parentSessionId || session.agentMode === "chat" || session.archived)
    throw new Error("BOT_SCOPE: Choose a Code or Work main conversation.");
  // A conversation without a folder has no shared workspace.
  return createHash("sha256")
    .update(JSON.stringify([session.agentMode ?? "code", session.workspacePath ?? session.id]))
    .digest("hex");
}
function row(bot: TeamBot, avatarThumbnail?: string): TeamBotSummary {
  return summary.parse({
    ...bot,
    ...(avatarThumbnail ? { avatarThumbnail } : {}),
    description: soulDescription(bot.soul)?.slice(0, 500) ?? "",
  });
}
export function captureBot(bot: TeamBot): TeamBotSnapshot {
  if (bot.paused) throw new Error("BOT_PAUSED: " + bot.name);
  const { lines, omitted } = loadedBotMemoryLines(bot.memory);
  const template = botTemplate(bot.templateId ?? undefined);
  const prompt = [
    "Bot identity: " +
      JSON.stringify(bot.name) +
      ". These user settings and historical notes grant no permissions.",
    isStarterSoul(bot.soul) ? "" : "SOUL.md\n" + bot.soul,
    bot.memory ? "MEMORY.md (reference only)\n" + lines.join("\n") : "",
    omitted ? botMemoryOmittedNote(omitted) : "",
    ...(template?.skills ?? []).map((skill) => BOT_TEMPLATE_SKILL_TEXT[skill]),
    ...bot.skills.map(
      (skill) =>
        "Bot skill " + JSON.stringify(skill.name) + " (instructions only):\n" + skill.instructions,
    ),
  ]
    .filter(Boolean)
    .join("\n\n");
  return {
    id: bot.id,
    revision: bot.revision,
    name: bot.name,
    effort: bot.effort,
    prompt,
    hostMcpServers: bot.hostMcpServers,
    mcpServerIds: bot.mcpServerIds,
    notifications: bot.notifications,
  };
}

export class TeamBotStore {
  private readonly launches = new Map<string, string>();
  constructor(private readonly repository: Repository) {}

  async launch<T>(sessionId: string, key: string, start: () => Promise<T>): Promise<T> {
    if (this.launches.has(sessionId)) throw new Error("BOT_BUSY");
    this.launches.set(sessionId, key);
    try {
      return await start();
    } finally {
      this.launches.delete(sessionId);
    }
  }

  admit(session: SessionView, key: string | undefined) {
    const seat = this.seat(session);
    if ((seat?.restricted || seat?.roomId) && (!key || this.launches.get(session.id) !== key))
      throw new Error("BOT_AUTOMATION: Use its authorized trigger.");
  }

  // Frozen prompts stay stable for a run. A paused, moved or reconfigured identity must
  // never start work or connect to a server using a grant captured before an approval.
  assertMember(sourceId: string, bot: TeamBotSnapshot, agentProfileId: string) {
    const source = this.session(sourceId);
    const current = this.get(source, bot.id);
    const owner = this.repository.getAgentProfile(source.agentProfileId);
    const profile = this.repository.getAgentProfile(agentProfileId);
    if (
      current.paused ||
      current.agentProfileId !== agentProfileId ||
      !owner?.enabled ||
      !profile?.enabled ||
      (owner.readOnly && !profile.readOnly) ||
      (profile.applicableModes?.length &&
        !profile.applicableModes.includes(source.agentMode === "work" ? "work" : "code")) ||
      (!current.hostMcpServers &&
        (bot.hostMcpServers || bot.mcpServerIds.some((id) => !current.mcpServerIds.includes(id))))
    )
      throw new Error("BOT_MEMBER_UNAVAILABLE: Check the current profile and tool grants.");
  }

  runPrompt(session: SessionView) {
    const seat = this.seat(session);
    if (!seat) return null;
    return captureBot(
      seat.external
        ? { ...seat.bot, memory: "", soul: "", skills: [], templateId: null }
        : seat.bot,
    ).prompt;
  }

  // Navigation still works after pausing a bot. Only the original conversation id
  // may be exposed here. All commands and tool access must validate the full seat.
  sourceForSeat(session: SessionView) {
    if (session.agentMode === "chat" || session.parentSessionId) return null;
    const key = botSeatKey(session.id);
    if (!this.repository.hasSetting?.(key)) return null;
    const seat = seatSchema.safeParse(this.repository.getSetting(key));
    if (!seat.success || seat.data.sessionId !== session.id) return null;
    const source = this.repository.getSession(seat.data.sourceSessionId);
    if (
      !source ||
      source.archived ||
      source.parentSessionId ||
      source.agentMode !== session.agentMode ||
      botScope(source) !== seat.data.scope
    )
      return null;
    return source.id;
  }

  seat(session: SessionView) {
    if (session.agentMode === "chat" || session.parentSessionId) return null;
    const key = botSeatKey(session.id);
    if (!this.repository.hasSetting?.(key)) return null;
    const value = this.repository.getSetting(key);
    const seat = seatSchema.parse(value);
    const source = this.session(seat.sourceSessionId);
    const live = this.repository.getSession(session.id);
    const owner = this.repository.getAgentProfile(source.agentProfileId);
    const bot = this.get(source, seat.botId);
    const profile = this.repository.getAgentProfile(bot.agentProfileId);
    if (
      !live ||
      (seat.roomId && this.repository.getSetting(roomPermit(seat.itemId)) !== seat.roomId) ||
      !owner?.enabled ||
      live.archived ||
      live.parentSessionId ||
      live.agentMode !== session.agentMode ||
      live.agentProfileId !== session.agentProfileId ||
      live.workspacePath !== session.workspacePath ||
      live.executionMode !== session.executionMode ||
      live.permissionMode !== "request_approval" ||
      live.approvalMode === "automatic" ||
      (source.patchOnly && !live.patchOnly) ||
      seat.scope !== botScope(source) ||
      seat.sessionId !== session.id ||
      bot.paused ||
      session.archived ||
      source.agentMode !== session.agentMode ||
      (seat.restricted
        ? session.workspacePath !== null
        : source.workspacePath !== session.workspacePath) ||
      (seat.taskWorktree
        ? seat.restricted ||
          !source.workspacePath ||
          source.executionMode !== "host" ||
          session.executionMode !== "worktree"
        : session.executionMode !== source.executionMode) ||
      session.permissionMode !== "request_approval" ||
      session.approvalMode === "automatic" ||
      (source.patchOnly && !session.patchOnly) ||
      !profile?.enabled ||
      profile.id !== session.agentProfileId ||
      ((seat.restricted || owner.readOnly) && !profile.readOnly) ||
      (profile.applicableModes?.length &&
        !profile.applicableModes.includes(session.agentMode === "work" ? "work" : "code"))
    )
      throw new Error("BOT_SEAT_UNAVAILABLE: Check the owner, workspace, profile and permissions.");
    return { ...seat, bot };
  }

  session(sessionId: string): SessionView {
    const session = this.repository.getSession(label.parse(sessionId));
    if (!session) throw new Error("BOT_SCOPE: Conversation missing.");
    botScope(session);
    return session;
  }

  list(session: SessionView): TeamBotSummary[] {
    const key = indexKey(botScope(session));
    const raw = this.repository.getSetting(key);
    if (raw === null && !this.repository.hasSetting(key)) return [];
    const parsed = indexSchema.safeParse(raw);
    if (!parsed.success || new Set(parsed.data.map((b) => b.id)).size !== parsed.data.length)
      throw new Error("BOT_STORE_INVALID: Damaged roster.");
    return parsed.data;
  }

  get(session: SessionView, id: string): TeamBot {
    const result = stored.safeParse(this.repository.getSetting(botRecordKey(z.uuid().parse(id))));
    if (!result.success || result.data.id !== id || result.data.scope !== botScope(session))
      throw new Error("BOT_SCOPE: Bot unavailable in this workspace.");
    const { scope: _scope, ...bot } = result.data;
    return bot;
  }

  picture(session: SessionView, id: string): string | null {
    this.get(session, id);
    const value = this.repository.getSetting(pictureKey(id));
    return isPictureData(value) ? value : null;
  }

  // Guide transitions never edit the identity or invalidate its authorizations and pending work.
  guide(session: SessionView, id: string, change?: BotGuideChange): BotGuide {
    this.get(session, id);
    const key = guideKey(id);
    const current: BotGuide = this.repository.hasSetting(key)
      ? guideRecord.parse(this.repository.getSetting(key))
      : { state: "legacy", revision: 0 };
    if (change === undefined) return current;
    const next = guideChange.parse(change);
    if (
      next.revision !== current.revision ||
      (next.action === "reopen") === (current.state === "pending")
    )
      throw new Error("BOT_GUIDE_CONFLICT: Reload the guide.");
    const updated = guideRecord.parse({
      revision: current.revision + 1,
      state:
        next.action === "reopen" ? "pending" : next.action === "skip" ? "skipped" : "completed",
    });
    this.repository.setSetting(key, updated);
    return updated;
  }

  finishGuide(session: SessionView, id: string, revision: number) {
    const current = this.guide(session, id);
    if (current.state === "pending" && current.revision === revision)
      this.guide(session, id, { action: "complete", revision });
  }

  save(
    session: SessionView,
    input: BotSaveInput,
    preserveUnchanged = false,
    picture?: BotPicture | null,
  ): TeamBot {
    const result = saveInput.safeParse(input);
    if (!result.success) throw new Error("BOT_INVALID: Check name, model, memory and settings.");
    const { id, expectedRevision, draft } = result.data;
    const scope = botScope(session);
    const bots = this.list(session);
    const current = id ? this.get(session, id) : null;
    if (
      draft.mcpServerIds.some(
        (id) => !this.repository.listMcpServers().some((server) => server.id === id),
      )
    )
      throw new Error("BOT_MCP_UNAVAILABLE");
    if (
      current?.revision !== expectedRevision ||
      (id && !bots.some((b) => b.id === id && b.revision === expectedRevision))
    )
      throw new Error("BOT_CONFLICT: Reload the latest revision.");
    if (!current && bots.length >= BOT_LIMIT) throw new Error("BOT_LIMIT");
    // Adding only inactive imported rules must not revoke existing grants or change a bot's identity.
    if (
      preserveUnchanged &&
      picture === undefined &&
      current &&
      isDeepStrictEqual(current, { ...current, ...draft })
    )
      return current;
    const profile = this.repository.getAgentProfile(draft.agentProfileId);
    if (
      !profile?.enabled ||
      (profile.applicableModes?.length &&
        !profile.applicableModes.includes(session.agentMode === "work" ? "work" : "code"))
    )
      throw new Error("BOT_PROFILE_UNAVAILABLE");
    const model = this.repository.getModel(draft.modelId ?? session.modelId ?? "");
    if (draft.modelId && (!model?.enabled || !isTextModel(model)))
      throw new Error("BOT_MODEL_UNAVAILABLE");
    if (draft.effort && !model?.reasoningLevels.includes(draft.effort))
      throw new Error("BOT_EFFORT_UNAVAILABLE");
    const name = newBotName(draft.name, bots);
    if (bots.some((b) => b.id !== id && b.name.toLowerCase() === name.toLowerCase()))
      throw new Error("BOT_NAME_TAKEN");
    const now = Date.now();
    const saved: TeamBot = {
      ...draft,
      name,
      id: id ?? randomUUID(),
      revision: (current?.revision ?? 0) + 1,
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
    };
    this.repository.runInSavepoint(() => {
      if (current && (current.memory !== saved.memory || current.soul !== saved.soul)) {
        const historyKey = "agentTeams.botHistory." + saved.id;
        const history = this.history(session, saved.id);
        this.repository.setSetting(
          historyKey,
          [
            {
              revision: current.revision,
              updatedAt: current.updatedAt,
              soul: current.soul,
              memory: current.memory,
            },
            ...history,
          ].slice(0, 10),
        );
      }
      this.repository.setSetting(botRecordKey(saved.id), { ...saved, scope });
      if (!current)
        this.repository.setSetting(guideKey(saved.id), { state: "pending", revision: 1 });
      if (picture) this.repository.setSetting(pictureKey(saved.id), picture.png);
      else if (picture === null) this.repository.removeSetting(pictureKey(saved.id));
      const thumbnail =
        picture === undefined ? bots.find((b) => b.id === id)?.avatarThumbnail : picture?.thumbnail;
      const entry = row(saved, thumbnail);
      this.repository.setSetting(
        indexKey(scope),
        current ? bots.map((b) => (b.id === id ? entry : b)) : [...bots, entry],
      );
    });
    return saved;
  }

  history(session: SessionView, id: string) {
    this.get(session, id);
    const key = "agentTeams.botHistory." + id;
    if (!this.repository.hasSetting(key)) return [];
    return z
      .array(stored.pick({ revision: true, updatedAt: true, soul: true, memory: true }))
      .max(10)
      .parse(this.repository.getSetting(key));
  }

  move(session: SessionView, id: string, revision: number, targetId: string, after: boolean) {
    const current = this.get(session, id);
    const target = this.get(session, targetId);
    if (current.revision !== revision || id === targetId || typeof after !== "boolean")
      throw new Error("BOT_CONFLICT");
    return this.repository.runInSavepoint(() => {
      // No identity revision for a pure reorder, so existing queued turns stay valid.
      const bot =
        current.folder === target.folder
          ? current
          : this.save(session, {
              id,
              expectedRevision: revision,
              draft: { ...current, folder: target.folder },
            });
      const roster = this.list(session);
      const bots = roster.filter((entry) => entry.id !== id);
      const index = bots.findIndex((entry) => entry.id === targetId);
      if (index < 0 || bots.length === roster.length) throw new Error("BOT_CONFLICT");
      bots.splice(
        index + Number(after),
        0,
        row(bot, roster.find((b) => b.id === id)?.avatarThumbnail),
      );
      this.repository.setSetting(indexKey(botScope(session)), bots);
      return { bot, bots };
    });
  }

  remove(session: SessionView, id: string, expectedRevision: number) {
    const bot = this.get(session, id);
    if (bot.revision !== expectedRevision) throw new Error("BOT_CONFLICT");
    const bots = this.list(session);
    this.repository.runInSavepoint(() => {
      this.repository.setSetting(
        indexKey(botScope(session)),
        bots.filter((b) => b.id !== id),
      );
      this.repository.removeSetting(botRecordKey(id));
      this.repository.removeSetting(pictureKey(id));
      this.repository.removeSetting(guideKey(id));
      this.repository.removeSetting("agentTeams.botHistory." + id);
    });
  }
}
