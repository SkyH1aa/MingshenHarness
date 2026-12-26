import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SessionView } from "../../shared/domain";
import { addressedMembers } from "../../shared/team-bots/bot-group-mentions";
import type {
  BotGroupInfo,
  GroupAction,
  GroupDelivery,
  GroupResult,
} from "../../shared/team-bots/bot-groups";
import type { BotItem, BotTriggerInput } from "../../shared/team-bots/bot-work";
import { recordRuntimeError } from "../diagnostics/runtime-log";
import { redactSecrets } from "../security/redact";
import type { Repository } from "../storage/repository";
import { botText } from "./team-bot-items";
import type { TeamBotRuns } from "./team-bot-runs";
import { botScope, roomPermit, type TeamBotStore } from "./team-bot-store";

const id = z.uuid();
const count = z.number().int().nonnegative();
const sequence = count.positive();
const prefix = "agentTeams.botGroup.";
const catalogKey = prefix + "index";
const catalog = z.array(z.object({ id, scope: z.string().length(64), busy: z.boolean() })).max(100);
const threadSchema = z.object({
  id,
  title: botText(100),
  count,
  chats: z.array(z.object({ botId: id, itemId: id })).max(32),
});
const groupSchema = z.object({
  id,
  name: botText(64),
  scope: z.string().length(64),
  revision: sequence,
  botIds: z.array(id).min(1).max(32),
  replyTo: z.union([id, z.literal("all"), z.literal("mentions")]),
  threads: z.array(threadSchema).min(1).max(100),
  pending: z
    .array(
      z.object({
        sourceId: botText(160),
        threadId: id,
        sequence,
        botId: id,
        revision: sequence,
        queue: z.boolean(),
        itemId: id.optional(),
        before: count.optional(),
        scheduled: sequence.optional(),
      }),
    )
    .max(128),
});
const postSchema = z.object({
  sequence,
  sentAt: count,
  text: botText(4000),
  quoted: sequence.optional(),
  replies: z
    .array(
      z.object({
        botId: id,
        name: botText(64),
        answer: z.string().max(12000),
        itemId: id.optional(),
        sessionId: id.optional(),
        status: z.enum([
          "queued",
          "running",
          "held",
          "done",
          "quiet",
          "canceled",
          "failed",
          "revoked",
          "steered",
        ]),
      }),
    )
    .max(32),
});
type Group = z.infer<typeof groupSchema>;
type Thread = z.infer<typeof threadSchema>;
type Post = z.infer<typeof postSchema>;
type Pending = Group["pending"][number];
function room(group: Group, threadId: string) {
  const thread = group.threads.find((t) => t.id === threadId);
  if (!thread) throw new Error("BOT_GROUP_ROOM_MISSING");
  return thread;
}
function retryRoute(
  group: Group,
  thread: Thread,
  reply: Post["replies"][number],
): GroupDelivery["retry"] {
  if (!group.botIds.includes(reply.botId) || !["failed", "held", "canceled"].includes(reply.status))
    return;
  // Only an unsent post or its original room chat may use workspace permissions.
  // Scheduled results have a one-shot item, never an entry in thread.chats.
  if (
    reply.itemId &&
    !thread.chats.some((chat) => chat.botId === reply.botId && chat.itemId === reply.itemId)
  )
    return "source";
  return "group";
}
function info(group: Group): BotGroupInfo {
  const { id, name, revision, botIds, replyTo } = group;
  return {
    id,
    name,
    revision,
    botIds,
    replyTo,
    busy: group.pending.length > 0,
    threads: group.threads.map(({ id, title, count }) => ({ id, title, count })),
  };
}
const postKey = (thread: Thread, n: number) => prefix + thread.id + "." + sequence.parse(n);
const newThread = (title: string): Thread => ({
  id: randomUUID(),
  title: botText(100).parse(title),
  count: 0,
  chats: [],
});

// The catalog is bounded. Each message is its own row. The durable pending list contains
// references only, so opening a room never loads the whole transcript or its sessions.
export class TeamBotGroups {
  constructor(
    private readonly db: Repository,
    private readonly bots: TeamBotStore,
    private readonly runs: TeamBotRuns,
  ) {}
  private index() {
    return this.db.hasSetting(catalogKey) ? catalog.parse(this.db.getSetting(catalogKey)) : [];
  }
  private load(groupId: string, scope: string) {
    const group = groupSchema.parse(this.db.getSetting(prefix + id.parse(groupId)));
    if (group.scope !== scope || group.id !== groupId) throw new Error("BOT_GROUP_SCOPE");
    return group;
  }
  private persist(group: Group) {
    const index = this.index();
    const current = index.find((row) => row.id === group.id);
    if (current) current.busy = Boolean(group.pending.length);
    else index.unshift({ id: group.id, scope: group.scope, busy: Boolean(group.pending.length) });
    this.db.setSetting(catalogKey, catalog.parse(index));
    this.db.setSetting(prefix + group.id, groupSchema.parse(group));
  }
  private post(thread: Thread, n: number) {
    if (n > thread.count) throw new Error("BOT_GROUP_MESSAGE_MISSING");
    const post = postSchema.parse(this.db.getSetting(postKey(thread, n)));
    if (post.sequence !== n) throw new Error("BOT_GROUP_MESSAGE_MISSING");
    return post;
  }
  private write(thread: Thread, post: Post) {
    this.db.setSetting(postKey(thread, post.sequence), postSchema.parse(post));
  }
  private transcript(thread: Thread, before: number, limit: number) {
    const posts: Post[] = [];
    let size = 0;
    for (let n = Math.min(before - 1, thread.count); n > 0 && posts.length < limit; n--) {
      const post = this.post(thread, n);
      size += post.text.length + post.replies.reduce((len, r) => len + r.answer.length, 0);
      if (size > 400000 && posts.length) break;
      posts.unshift(post);
    }
    return posts;
  }
  private stop(group: Group, threadId: string, botId?: string, revoke = false) {
    const target = room(group, threadId);
    const stopping = group.pending.filter(
      (p) => p.threadId === threadId && (!botId || p.botId === botId),
    );
    for (const job of stopping) {
      if (job.scheduled && job.itemId) this.db.removeSetting(roomPermit(job.itemId));
      const post = this.post(target, job.sequence);
      const reply = post.replies.find((r) => r.botId === job.botId);
      if (reply) reply.status = revoke ? "revoked" : "canceled";
      this.write(target, post);
      if (job.itemId) {
        try {
          const source = this.bots.session(job.sourceId);
          if (botScope(source) === group.scope) {
            const item = this.runs.items.read(source, job.itemId);
            if (item.runId) this.runs.stop(source, item);
          }
        } catch {
          /* Already settled. Discard any late answer. */
        }
      }
    }
    group.pending = group.pending.filter((p) => !stopping.includes(p));
    if (revoke) {
      target.chats = target.chats.filter((chat) => {
        if (botId && chat.botId !== botId) return true;
        this.db.removeSetting(roomPermit(chat.itemId));
        return false;
      });
    }
  }
  private reserve(
    group: Group,
    thread: Thread,
    source: SessionView,
    action: Extract<GroupAction, { op: "post" }>,
  ) {
    const receipt = prefix + thread.id + ".receipt." + id.parse(action.messageId);
    const text = botText(4000).parse(action.text);
    if (this.db.hasSetting(receipt)) {
      const existing = this.post(thread, sequence.parse(this.db.getSetting(receipt)));
      if (existing.text !== text || existing.quoted !== action.quoted)
        throw new Error("BOT_GROUP_MESSAGE_CONFLICT");
      return;
    }
    const members = group.botIds.map((key) => this.bots.get(source, key));
    const ids = addressedMembers(text, members, group.botIds);
    if (action.quoted !== undefined) this.post(thread, action.quoted);
    if (action.to && !group.botIds.includes(action.to)) throw new Error("BOT_GROUP_NOT_MEMBER");
    const targets = ids.length
      ? ids
      : action.to
        ? [action.to]
        : group.replyTo === "all"
          ? group.botIds
          : group.replyTo === "mentions"
            ? []
            : [group.replyTo];
    const post: Post = {
      sequence: ++thread.count,
      sentAt: Date.now(),
      text,
      quoted: action.quoted,
      replies: [],
    };
    for (const bot of members.filter((b) => targets.includes(b.id))) {
      post.replies.push({
        botId: bot.id,
        name: bot.name,
        status: bot.paused ? "held" : "queued",
        answer: "",
      });
      if (!bot.paused)
        group.pending.push({
          threadId: thread.id,
          sequence: post.sequence,
          botId: bot.id,
          revision: bot.revision,
          sourceId: source.id,
          queue: action.queue ?? bot.queueFollowups,
        });
    }
    this.write(thread, post);
    this.db.setSetting(receipt, post.sequence);
  }
  checkTarget(source: SessionView, target: NonNullable<BotTriggerInput["room"]>, botId: string) {
    const group = this.load(target.groupId, botScope(source));
    if (group.revision !== target.revision || !group.botIds.includes(botId))
      throw new Error("BOT_GROUP_CONFLICT: Review the group membership before running.");
    return { group, thread: room(group, target.threadId) };
  }
  schedule(source: SessionView, target: NonNullable<BotTriggerInput["room"]>, item: BotItem) {
    const bot = this.bots.get(source, item.botId ?? "");
    const { group, thread } = this.checkTarget(source, target, bot.id);
    const post: Post = {
      text: item.title,
      sequence: ++thread.count,
      sentAt: Date.now(),
      replies: [{ botId: bot.id, name: bot.name, status: "queued", answer: "", itemId: item.id }],
    };
    item.roomId = thread.id;
    this.db.setSetting(roomPermit(item.id), thread.id);
    const saved = this.runs.items.write(source, item);
    group.pending.push({
      sourceId: source.id,
      threadId: thread.id,
      sequence: post.sequence,
      botId: bot.id,
      revision: bot.revision,
      queue: true,
      itemId: item.id,
      before: saved.revision,
      scheduled: target.revision,
    });
    this.write(thread, post);
    this.persist(group);
    return saved;
  }
  private deliver(group: Group, job: Pending): boolean {
    const thread = room(group, job.threadId);
    const post = this.post(thread, job.sequence);
    const reply = post.replies.find((entry) => entry.botId === job.botId);
    if (!reply) return true;
    const finish = (status: typeof reply.status, answer = "") => {
      if (reply.status === status && reply.answer === answer)
        return !["queued", "running"].includes(status);
      reply.status = status;
      reply.answer = answer;
      this.write(thread, post);
      return !["queued", "running"].includes(status);
    };
    try {
      const source = this.bots.session(job.sourceId);
      const bot = this.bots.get(source, job.botId);
      if (botScope(source) !== group.scope || !group.botIds.includes(job.botId))
        return finish("revoked");
      if (bot.paused) return finish("held");
      if (job.revision !== bot.revision) return finish("revoked");
      let chat = thread.chats.find((entry) => entry.botId === bot.id);
      const board = this.runs.items;
      if (job.itemId) {
        if (job.scheduled ? job.scheduled !== group.revision : !chat || chat.itemId !== job.itemId)
          return finish("revoked");
        let item = board.read(source, job.itemId);
        if (item.runId && item.sessionId) {
          this.runs.reconcile(item.sessionId);
          item = board.read(source, job.itemId);
        }
        if (item.roomId !== thread.id || item.botId !== bot.id || !item.sessionId)
          return finish("failed");
        const seat = this.bots.seat(this.bots.session(item.sessionId));
        if (seat?.roomId !== thread.id || seat.itemId !== job.itemId) return finish("revoked");
        reply.sessionId = item.sessionId;
        if (item.runId) return finish("running");
        const answer = item.activity.findLast((e) => e.kind === "reply");
        const start = item.activity.findLast((e) => e.kind === "started");
        if (item.status === "canceled") return finish("canceled");
        if (
          !answer ||
          !start?.runId ||
          (!job.scheduled && !start.text.includes("Current post #" + job.sequence + ": ")) ||
          start.runId !== answer.runId ||
          item.revision <= (job.before ?? 0) ||
          item.status !== "done"
        )
          return finish("failed");
        return finish(answer.text ? "done" : "quiet", redactSecrets(answer.text));
      }
      if (!chat) {
        const item = board.create(
          source,
          bot.id,
          "chat",
          group.name + " · " + thread.title.slice(0, 70),
        );
        item.roomId = thread.id;
        this.db.setSetting(roomPermit(item.id), thread.id);
        board.write(source, item);
        chat = { botId: bot.id, itemId: item.id };
        thread.chats.push(chat);
      }
      const item = board.read(source, chat.itemId);
      if (
        item.roomId !== thread.id ||
        item.botId !== bot.id ||
        this.db.getSetting(roomPermit(item.id)) !== thread.id
      )
        return finish("revoked");
      if (item.runId && job.queue) return false;
      const previous = this.transcript(thread, job.sequence, 8);
      const quote = post.quoted ? this.post(thread, post.quoted) : null;
      const lines = (entry: Post) =>
        [
          "#" + entry.sequence + " Owner: " + entry.text,
          ...entry.replies.filter((r) => r.status === "done").map((r) => r.name + ": " + r.answer),
        ].join("\n");
      const text = [
        "Room: " + group.name + " · " + thread.title,
        previous.map(lines).join("\n").slice(-1800),
        quote ? "Quoted: " + lines(quote).slice(0, 1100) : "",
        "Current post #" + job.sequence + ": " + post.text,
      ]
        .filter(Boolean)
        .join("\n\n");
      if (item.runId) {
        if (!group.pending.some((other) => other.itemId === item.id)) return false;
        // Record intent first. A lost steering acknowledgement needs explicit review.
        this.db.runInSavepoint(() => {
          finish("steered");
          this.persist({ ...group, pending: group.pending.filter((p) => p !== job) });
        });
        const pending = this.runs.dispatch(source, item, post.text, false);
        void pending.catch(() => this.failedSteer(group.id, group.scope, job));
        return finish("steered");
      }
      // Dispatch synchronously reserves a starting receipt before the first await.
      // A crash with a missing receipt cannot replay a previously accepted message.
      job.itemId = reply.itemId = item.id;
      job.before = item.revision;
      this.db.runInSavepoint(() => {
        finish("running");
        this.persist(group);
      });
      void this.runs.dispatch(source, item, text).catch(() => {});
      const started = board.read(source, item.id);
      if (!started.runId || !started.sessionId) return finish("failed");
      reply.sessionId = started.sessionId;
      return finish("running");
    } catch {
      return finish("failed");
    }
  }
  private failedSteer(groupId: string, scope: string, job: Pending) {
    try {
      const thread = room(this.load(groupId, scope), job.threadId);
      const post = this.post(thread, job.sequence);
      const reply = post.replies.find((entry) => entry.botId === job.botId);
      if (reply?.status === "steered") {
        reply.status = "failed";
        this.write(thread, post);
      }
    } catch {
      /* Deleted group. */
    }
  }
  private pump(group: Group) {
    let starts = 0;
    const pending = group.pending.slice();
    for (const job of pending) {
      if (!job.itemId && starts >= 4) continue;
      if (!job.itemId) starts++;
      if (this.deliver(group, job)) {
        if (job.scheduled && job.itemId) this.db.removeSetting(roomPermit(job.itemId));
        group.pending = group.pending.filter((p) => p !== job);
      }
    }
    if (starts || group.pending.length !== pending.length) this.persist(group);
  }
  tick() {
    for (const entry of this.index().filter((g) => g.busy)) {
      try {
        this.pump(this.load(entry.id, entry.scope));
      } catch {
        recordRuntimeError("bot.room", new Error("Group unavailable. Other groups will continue."));
      }
    }
  }
  command(source: SessionView, action: GroupAction): GroupResult {
    const scope = botScope(source);
    const list = () =>
      this.index()
        .filter((row) => row.scope === scope)
        .map((row) => info(this.load(row.id, scope)));
    if (action.op === "list") return { groups: list() };
    const group =
      action.op === "save" && !action.id
        ? ({
            id: randomUUID(),
            scope,
            name: "",
            botIds: [],
            replyTo: "all",
            revision: 0,
            threads: [newThread("Main")],
            pending: [],
          } as Group)
        : this.load(action.id ?? "", scope);
    if (action.op !== "read" && action.op !== "stop" && group.revision !== (action.revision ?? 0))
      throw new Error("BOT_GROUP_CONFLICT");
    if (action.op === "delete") {
      this.db.runInSavepoint(() => {
        for (const thread of group.threads) this.stop(group, thread.id, undefined, true);
        this.db.setSetting(
          catalogKey,
          this.index().filter((row) => row.id !== group.id),
        );
        this.db.removeSetting(prefix + group.id);
      });
      return { groups: list() };
    }
    let threadId = action.op === "save" ? group.threads[0]?.id : action.threadId;
    this.db.runInSavepoint(() => {
      if (action.op === "save") {
        const botIds = groupSchema.shape.botIds.parse(action.botIds);
        const names = botIds.map((key) => this.bots.get(source, key).name.toLowerCase());
        if (new Set(names).size !== botIds.length || names.includes("everyone"))
          throw new Error("BOT_GROUP_DUPLICATE");
        if (!["all", "mentions", ...botIds].includes(action.replyTo))
          throw new Error("BOT_DEFAULT_RECIPIENT_MISSING");
        for (const key of group.botIds.filter((key) => !botIds.includes(key)))
          for (const thread of group.threads) this.stop(group, thread.id, key, true);
        group.botIds = botIds;
        group.name = botText(64).parse(action.name);
        group.replyTo = action.replyTo;
        group.revision++;
      } else if (action.op === "thread") {
        if (action.threadId) room(group, action.threadId).title = botText(100).parse(action.title);
        else {
          const next = newThread(action.title);
          group.threads.push(next);
          threadId = next.id;
        }
        group.revision++;
      } else if (action.op === "stop") this.stop(group, action.threadId, action.botId);
      else if (action.op === "post")
        this.reserve(group, room(group, action.threadId), source, action);
      else if (action.op === "retry") {
        const thread = room(group, action.threadId);
        const post = this.post(thread, action.sequence);
        const reply = post.replies.find((r) => r.botId === action.botId);
        if (!reply || retryRoute(group, thread, reply) !== "group")
          throw new Error("BOT_GROUP_RETRY_UNAVAILABLE");
        const bot = this.bots.get(source, action.botId);
        if (bot.paused) throw new Error("BOT_PAUSED");
        reply.status = "queued";
        reply.answer = "";
        this.write(thread, post);
        group.pending.push({
          threadId: thread.id,
          sequence: post.sequence,
          botId: bot.id,
          revision: bot.revision,
          sourceId: source.id,
          queue: true,
        });
      } else if (action.op !== "read") throw new Error("BOT_GROUP_COMMAND");
      if (action.op !== "read") this.persist(group);
    });
    if (group.pending.length) this.pump(group);
    const thread = room(group, threadId ?? "");
    const posts = this.transcript(
      thread,
      action.op === "read" && action.before !== undefined
        ? sequence.parse(action.before)
        : thread.count + 1,
      20,
    );
    return {
      groups: list(),
      group: info(group),
      threadId: thread.id,
      posts: posts.map((post) => ({
        ...post,
        replies: post.replies.map((reply) => ({
          ...reply,
          retry: retryRoute(group, thread, reply),
        })),
      })),
      before: (posts[0]?.sequence ?? 0) > 1 ? (posts[0]?.sequence ?? null) : null,
    };
  }
}
