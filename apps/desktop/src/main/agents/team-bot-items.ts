import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SessionView } from "../../shared/domain";
import { BOT_ITEM_SNOOZE_MAX_MS } from "../../shared/team-bots/bot-item-snooze";
import { botQuestion, botSuggestion } from "../../shared/team-bots/bot-proposals";
import {
  BOT_ITEM_STATUSES,
  BOT_SOURCES,
  type BotActivity,
  type BotItem,
  type BotItemChange,
  type BotItemSummary,
} from "../../shared/team-bots/bot-work";
import type { Repository } from "../storage/repository";
import { botScope } from "./team-bot-store";

export const botText = (length: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(length)
    .refine((s) => !s.includes("\0"));
const timestamp = z.number().int().nonnegative();
const summarySchema = z.object({
  id: z.uuid(),
  number: z.number().int().positive(),
  botId: z.uuid().nullable(),
  title: botText(160),
  preview: z.string().max(180).optional(),
  originLabel: z.string().max(240).optional(),
  revision: z.number().int().positive(),
  status: z.enum(BOT_ITEM_STATUSES),
  updatedAt: timestamp,
  seen: z.boolean(),
  snoozedUntil: timestamp.nullable(),
  closed: z.boolean(),
  kind: z.enum(["home", "chat", "task", "automation", "thread"]),
  sessionId: botText(160).nullable(),
  runId: botText(160).nullable(),
});
const itemSchema = summarySchema.extend({
  roomId: z.uuid().optional(),
  homeStarted: z.boolean().optional(),
  awaitingPeer: z.uuid().optional(),
  replyToItem: z
    .object({
      id: z.uuid(),
      botId: z.uuid(),
      revision: z.number().int().positive(),
      recipientId: z.uuid(),
      recipientRevision: z.number().int().positive(),
    })
    .optional(),
  description: z.string().max(8000),
  doneMeans: z.string().max(2000),
  links: z.array(botText(2000)).max(40),
  activity: z
    .array(
      z.object({
        id: z.uuid(),
        at: timestamp,
        kind: z.enum([
          "made",
          "edited",
          "commented",
          "linked",
          "reassigned",
          "asked",
          "answered",
          "started",
          "reply",
          "failed",
          "stopped",
          "permission",
          "snoozed",
          "status",
        ]),
        text: z.string().max(12000),
        runId: botText(160).optional(),
        sessionId: botText(160).optional(),
      }),
    )
    .max(100),
  question: botQuestion.nullable(),
  suggestions: z.array(botSuggestion).max(25).default([]),
  pending: z.array(botText(8000)).max(10),
  pendingRevision: z.number().int().positive().optional(),
  leftThread: z.boolean().optional(),
  origin: z
    .object({
      source: z.enum([...BOT_SOURCES, "remote"]),
      workspace: botText(160),
      thread: botText(320),
      sender: botText(160),
      eventId: botText(320),
      triggerId: z.uuid(),
      revision: z.number().int().positive(),
      botRevision: z.number().int().positive().optional(),
    })
    .optional(),
});
const indexKey = (scope: string) => "agentTeams.botItems." + scope;
const itemKey = (scope: string, id: string) =>
  "agentTeams.botItem." + scope + "." + z.uuid().parse(id);
export function botEvent(item: BotItem, kind: BotActivity["kind"], text: string, seen = true) {
  item.activity.push({
    id: randomUUID(),
    at: Date.now(),
    kind,
    text: text.slice(0, 12000),
    ...(item.runId ? { runId: item.runId } : {}),
    ...(item.sessionId ? { sessionId: item.sessionId } : {}),
  });
  item.seen = seen;
  item.updatedAt = Date.now();
}

// Keep the catalog small. Activity is read only when an item is opened.
export class TeamBotItems {
  constructor(private readonly repository: Repository) {}

  list(session: SessionView): BotItemSummary[] {
    return this.catalog(botScope(session));
  }

  private catalog(scope: string): BotItemSummary[] {
    const key = indexKey(scope);
    if (!this.repository.hasSetting(key)) return [];
    const result = z.array(summarySchema).max(2000).safeParse(this.repository.getSetting(key));
    if (!result.success) throw new Error("BOT_CATALOG_INVALID");
    return result.data;
  }

  read(session: SessionView, id: string): BotItem {
    return this.load(botScope(session), id);
  }

  private load(scope: string, id: string): BotItem {
    const parsed = itemSchema.safeParse(this.repository.getSetting(itemKey(scope, id)));
    if (!parsed.success || parsed.data.id !== id) throw new Error("BOT_ITEM_UNAVAILABLE");
    return parsed.data as BotItem;
  }

  archive(session: SessionView, id: string, before = Number.MAX_SAFE_INTEGER) {
    this.read(session, id);
    const key = itemKey(botScope(session), id);
    const pages = z
      .array(z.number().int().positive())
      .parse(this.repository.getSetting(key + ".pages") ?? []);
    const version = pages.findLast((page) => page < before);
    if (!version) return { older: [], before: null };
    const older = itemSchema.shape.activity.parse(
      this.repository.getSetting(key + ".activity." + version),
    ) as BotActivity[];
    return { older, before: pages[0] === version ? null : version };
  }

  batch(
    session: SessionView,
    rows: Array<{ id: string; revision: number }>,
    action: "seen" | "close",
    value: boolean,
  ) {
    const updates = z
      .array(summarySchema.pick({ id: true, revision: true }))
      .min(1)
      .max(50)
      .parse(rows);
    const field = z.enum(["seen", "close"]).parse(action) === "seen" ? "seen" : "closed";
    z.boolean().parse(value);
    const scope = botScope(session);
    const catalog = this.list(session);
    const revisions = new Map(updates.map((row) => [row.id, row.revision]));
    if (revisions.size !== updates.length) throw new Error("BOT_ITEM_CONFLICT");
    this.repository.runInSavepoint(() => {
      for (const row of catalog) {
        if (!revisions.has(row.id)) continue;
        if (row.revision !== revisions.get(row.id) || (field === "closed" && row.runId))
          throw new Error("BOT_ITEM_CONFLICT");
        const item = this.read(session, row.id);
        if (
          item.revision !== row.revision ||
          (field === "closed" && (item.awaitingPeer || item.roomId))
        )
          throw new Error("BOT_ITEM_CONFLICT");
        item[field] = row[field] = value;
        item.revision = ++row.revision;
        this.repository.setSetting(itemKey(scope, row.id), item);
        revisions.delete(row.id);
      }
      if (revisions.size) throw new Error("BOT_ITEM_CONFLICT");
      this.repository.setSetting(indexKey(scope), catalog);
    });
  }

  write(session: SessionView, item: BotItem): BotItem {
    return this.persist(botScope(session), item);
  }

  // Only a durable job may settle its own old scope after the source conversation moves.
  // Never open the old item in the new workspace or replay an unconfirmed follow-up.
  detachJob(job: { scope: string; itemId: string; sessionId: string }) {
    const item = this.load(job.scope, job.itemId);
    if (item.sessionId !== job.sessionId || !item.runId) return;
    botEvent(
      item,
      "failed",
      "Source conversation unavailable. Review the last run before continuing.",
      false,
    );
    item.status = "needs_you";
    item.runId = null;
    delete item.pendingRevision;
    this.persist(job.scope, item);
  }

  private persist(scope: string, item: BotItem): BotItem {
    const items = this.catalog(scope);
    const previous = items.find((row) => row.id === item.id);
    if (item.revision !== (previous?.revision ?? 0)) throw new Error("BOT_ITEM_CONFLICT");
    if (!previous && items.length >= 2000) throw new Error("BOT_ITEM_LIMIT");
    return this.repository.runInSavepoint(() => {
      const key = itemKey(scope, item.id);
      if (item.activity.length > 100) {
        const archiveKey = key + ".activity." + (item.revision + 1);
        this.repository.setSetting(archiveKey, item.activity.splice(0, 50));
        const pagesKey = key + ".pages";
        const pages = z.array(z.number().int()).parse(this.repository.getSetting(pagesKey) ?? []);
        this.repository.setSetting(pagesKey, [...pages, item.revision + 1]);
      }
      if (!item.pending.length) delete item.pendingRevision;
      const message = item.activity.findLast(
        (entry) =>
          entry.text && ["reply", "asked", "answered", "commented", "started"].includes(entry.kind),
      );
      item.preview = (message?.text || item.description).slice(0, 180).replace(/\s+/g, " ").trim();
      if (item.origin)
        item.originLabel = [item.origin.source, item.origin.workspace, item.origin.thread]
          .join(" · ")
          .slice(0, 240);
      const saved = itemSchema.safeParse({ ...item, revision: item.revision + 1 });
      if (!saved.success) throw new Error("BOT_ITEM_INVALID: Check task fields and limits.");
      this.repository.setSetting(key, saved.data);
      this.repository.setSetting(indexKey(scope), [
        summarySchema.parse(saved.data),
        ...items.filter((row) => row.id !== item.id),
      ]);
      return saved.data as BotItem;
    });
  }

  create(
    session: SessionView,
    botId: string,
    kind: BotItem["kind"],
    title: string,
    description = "",
    doneMeans = "",
    origin?: BotItem["origin"],
  ): BotItem {
    const items = this.list(session);
    const home =
      kind === "home" && items.find((item) => item.kind === "home" && item.botId === botId);
    if (home) return this.read(session, home.id);
    const item: BotItem = {
      id: randomUUID(),
      number: items.reduce((n, row) => Math.max(n, row.number), 0) + 1,
      botId,
      kind,
      title,
      description,
      doneMeans,
      links: [],
      status: "planned",
      activity: [],
      pending: [],
      question: null,
      suggestions: [],
      updatedAt: Date.now(),
      seen: true,
      snoozedUntil: null,
      closed: false,
      revision: 0,
      sessionId: null,
      runId: null,
      ...(origin ? { origin } : {}),
    };
    botEvent(item, "made", title);
    return this.write(session, item);
  }

  edit(session: SessionView, item: BotItem, change: BotItemChange): BotItem {
    if (item.awaitingPeer && !["seen", "comment", "link", "withdraw"].includes(change.action))
      throw new Error("BOT_AWAITING_PEER");
    if (item.runId && !["seen", "comment", "link", "dequeue"].includes(change.action))
      throw new Error("BOT_BUSY");
    switch (change.action) {
      case "withdraw":
        if (!item.awaitingPeer) throw new Error("BOT_NO_PEER_REQUEST");
        delete item.awaitingPeer;
        item.status = "needs_you";
        botEvent(item, "status", "Stopped waiting for a peer reply.");
        break;
      case "dequeue": {
        const index = z
          .number()
          .int()
          .nonnegative()
          .max(item.pending.length - 1)
          .parse(change.index);
        item.pending.splice(index, 1);
        break;
      }
      case "edit":
        item.title = change.title;
        item.description = change.description;
        item.doneMeans = change.doneMeans;
        botEvent(item, "edited", item.title);
        break;
      case "ask":
        item.question = { text: change.text, options: change.options };
        item.status = "needs_you";
        botEvent(item, "asked", change.text, false);
        break;
      case "answer":
        if (!item.question) throw new Error("BOT_QUESTION_CLOSED");
        botEvent(item, "answered", botText(8000).parse(change.text));
        item.question = null;
        item.status = "planned";
        break;
      case "assign":
        if (
          item.origin ||
          item.kind === "home" ||
          item.kind === "automation" ||
          item.suggestions.length
        )
          throw new Error("BOT_BOUND_THREAD");
        item.botId = change.botId;
        item.sessionId = null;
        item.pending = [];
        botEvent(item, "reassigned", item.botId ?? "owner");
        break;
      case "link": {
        const link = botText(2000).parse(change.text);
        if (!item.links.includes(link)) item.links.push(link);
        botEvent(item, "linked", link);
        break;
      }
      case "comment":
        botEvent(item, "commented", botText(8000).parse(change.text));
        break;
      case "status":
        if (change.status !== "canceled" && item.question) throw new Error("BOT_QUESTION_PENDING");
        if (change.status === "working") throw new Error("BOT_START_REQUIRED");
        if (change.status === "canceled" || change.status === "done") {
          item.pending = [];
          item.question = null;
        }
        item.status = change.status;
        botEvent(item, "status", change.status + " " + change.note);
        break;
      case "close":
        item.closed = change.value;
        break;
      case "snooze":
        if (
          change.until !== null &&
          (change.until <= Date.now() || change.until > Date.now() + BOT_ITEM_SNOOZE_MAX_MS)
        )
          throw new Error("BOT_SNOOZE_INVALID");
        item.snoozedUntil = change.until;
        botEvent(item, "snoozed", change.until ? new Date(change.until).toISOString() : "");
        break;
      case "seen":
        item.seen = change.value;
        break;
      default:
        throw new Error("BOT_ACTION_UNSUPPORTED");
    }
    return this.write(session, item);
  }
}
