import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SessionView } from "../../shared/domain";
import { addressedMembers, botGroupReplyMentions } from "../../shared/team-bots/bot-group-mentions";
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
import type { TeamBotPairing } from "./team-bot-pairing";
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
  peerIds: z.array(id).max(16).default([]),
  allowHandoffs: z.boolean().default(false),
  remote: z
    .array(
      z.object({
        id,
        threadId: id,
        peerId: id,
        sequence,
        sourceId: botText(160),
        sent: z.boolean(),
        next: count,
        expires: count,
      }),
    )
    .max(64)
    .default([]),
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
        handoffRevision: sequence.optional(),
      }),
    )
    .max(128),
});
const postSchema = z.object({
  roster: z
    .array(z.object({ id, name: botText(64), revision: sequence, readOnly: z.boolean() }))
    .max(32)
    .optional(),
  target: id.optional(),
  queue: z.boolean().optional(),
  sequence,
  sentAt: count,
  text: botText(4000),
  quoted: sequence.optional(),
  replies: z
    .array(
      z.object({
        botId: id,
        name: botText(64),
        remote: z.boolean().optional(),
        handoffFrom: id.optional(),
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
  if (reply.handoffFrom || reply.remote) return;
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
    peerIds: group.peerIds,
    allowHandoffs: group.allowHandoffs,
    replyTo,
    busy: group.pending.length > 0 || group.remote.length > 0,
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
  private readonly inFlight = new Set<string>();
  private closed = false;
  constructor(
    private readonly db: Repository,
    private readonly bots: TeamBotStore,
    private readonly runs: TeamBotRuns,
    private readonly pairing?: TeamBotPairing,
  ) {}
  dispose() {
    this.closed = true;
  }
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
    const busy = Boolean(group.pending.length || group.remote.length);
    if (current) current.busy = busy;
    else index.unshift({ id: group.id, scope: group.scope, busy });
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
      // A stopped post cannot wake further members, including after a restart.
      post.roster = undefined;
      if (reply?.handoffFrom && job.itemId) this.db.removeSetting(roomPermit(job.itemId));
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
      if (
        existing.text !== text ||
        existing.quoted !== action.quoted ||
        existing.target !== action.to ||
        existing.queue !== action.queue
      )
        throw new Error("BOT_GROUP_MESSAGE_CONFLICT");
      return;
    }
    const members = group.botIds.map((key) => this.bots.get(source, key));
    const peers = (this.pairing?.peers(source) ?? []).filter((peer) =>
      group.peerIds.includes(peer.id),
    );
    const ids = addressedMembers(
      text,
      [...members, ...peers],
      [...group.botIds, ...peers.map((p) => p.id)],
    );
    if (action.quoted !== undefined) this.post(thread, action.quoted);
    if (action.to && !group.botIds.includes(action.to) && !peers.some((p) => p.id === action.to))
      throw new Error("BOT_GROUP_NOT_MEMBER");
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
      target: action.to,
      queue: action.queue,
      replies: [],
      roster:
        group.allowHandoffs && !group.peerIds.length
          ? members.map(({ id, name, revision, agentProfileId }) => ({
              id,
              name,
              revision,
              readOnly: this.db.getAgentProfile(agentProfileId)?.readOnly === true,
            }))
          : undefined,
    };
    const remote = peers.filter((p) => targets.includes(p.id));
    const approved = z
      .array(id)
      .max(16)
      .parse(action.approvedPeers ?? []);
    if (remote.length !== approved.length || remote.some((peer) => !approved.includes(peer.id)))
      throw new Error("BOT_GROUP_REMOTE_CONFIRM_REQUIRED");
    for (const peer of remote) {
      post.replies.push({
        botId: peer.id,
        name: peer.name,
        status: "queued",
        answer: "",
        remote: true,
      });
      group.remote.push({
        id: randomUUID(),
        sourceId: source.id,
        threadId: thread.id,
        sequence: post.sequence,
        peerId: peer.id,
        sent: false,
        next: 0,
        expires: Date.now() + 86400000,
      });
    }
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
          handoffRevision: post.roster ? group.revision : undefined,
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
  private handoffs(group: Group, job: Pending, post: Post, source: SessionView, answer: string) {
    if (
      !answer ||
      job.scheduled ||
      !group.allowHandoffs ||
      group.peerIds.length ||
      !post.roster ||
      job.handoffRevision !== group.revision
    )
      return [];
    const targets = botGroupReplyMentions(answer, post.roster, job.botId);
    const added: Pending[] = [];
    for (const target of targets) {
      if (group.pending.length + added.length > 128 || post.replies.length >= 32) break;
      const member = post.roster.find((r) => r.id === target);
      if (
        !member?.readOnly ||
        !group.botIds.includes(target) ||
        post.replies.some((r) => r.botId === target)
      )
        continue;
      try {
        const bot = this.bots.get(source, target);
        if (
          bot.paused ||
          bot.revision !== member.revision ||
          !this.db.getAgentProfile(bot.agentProfileId)?.readOnly
        )
          continue;
      } catch {
        // A deleted member cannot invalidate an otherwise completed answer.
        continue;
      }
      post.replies.push({
        botId: target,
        name: member.name,
        handoffFrom: job.botId,
        status: "queued",
        answer: "",
      });
      added.push({
        threadId: job.threadId,
        sequence: job.sequence,
        botId: target,
        revision: member.revision,
        sourceId: source.id,
        queue: true,
        handoffRevision: group.revision,
      });
    }
    return added;
  }
  private deliver(group: Group, job: Pending): boolean {
    const thread = room(group, job.threadId);
    const post = this.post(thread, job.sequence);
    const reply = post.replies.find((entry) => entry.botId === job.botId);
    if (!reply) return true;
    let savedSession = reply.sessionId;
    const finish = (status: typeof reply.status, answer = "") => {
      if (reply.status === status && reply.answer === answer && savedSession === reply.sessionId)
        return !["queued", "running"].includes(status);
      reply.status = status;
      reply.answer = answer;
      this.write(thread, post);
      savedSession = reply.sessionId;
      return !["queued", "running"].includes(status);
    };
    try {
      const source = this.bots.session(job.sourceId);
      const bot = this.bots.get(source, job.botId);
      if (botScope(source) !== group.scope || !group.botIds.includes(job.botId))
        return finish("revoked");
      const from = reply.handoffFrom;
      const request = from
        ? post.replies.find((r) => r.botId === from && r.status === "done")
        : undefined;
      if (
        from &&
        (!request ||
          !group.allowHandoffs ||
          group.peerIds.length ||
          job.scheduled ||
          !post.roster ||
          group.revision !== job.handoffRevision ||
          post.roster.find((m) => m.id === from)?.revision !==
            this.bots.get(source, from).revision ||
          !this.db.getAgentProfile(bot.agentProfileId)?.readOnly)
      )
        return finish("revoked");
      if (bot.paused) return finish("held");
      if (job.revision !== bot.revision) return finish("revoked");
      let chat = from ? undefined : thread.chats.find((entry) => entry.botId === bot.id);
      const board = this.runs.items;
      if (job.itemId) {
        if (
          !from &&
          (job.scheduled ? job.scheduled !== group.revision : !chat || chat.itemId !== job.itemId)
        )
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
        if (from && (!seat.restricted || item.kind !== "automation")) return finish("revoked");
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
        const safe = redactSecrets(answer.text);
        const added = this.handoffs(group, job, post, source, safe);
        if (added.length) {
          // Link the completed answer and its children in one transaction. Neither can be replayed alone.
          const next = [...group.pending.filter((p) => p !== job), ...added];
          this.db.runInSavepoint(() => {
            finish("done", safe);
            if (from && job.itemId) this.db.removeSetting(roomPermit(job.itemId));
            this.persist({ ...group, pending: next });
          });
          group.pending = next;
          return true;
        }
        return finish(answer.text ? "done" : "quiet", safe);
      }
      if (!chat) {
        const item = board.create(
          source,
          bot.id,
          from ? "automation" : "chat",
          group.name + " · " + thread.title.slice(0, 70),
        );
        item.roomId = thread.id;
        this.db.setSetting(roomPermit(item.id), thread.id);
        board.write(source, item);
        chat = { botId: bot.id, itemId: item.id };
        if (!from) thread.chats.push(chat);
      }
      const item = board.read(source, chat.itemId);
      if (
        item.roomId !== thread.id ||
        item.botId !== bot.id ||
        this.db.getSetting(roomPermit(item.id)) !== thread.id
      )
        return finish("revoked");
      if (item.runId && job.queue) return false;
      const previous = from ? [] : this.transcript(thread, job.sequence, 8);
      const quote = post.quoted && !from ? this.post(thread, post.quoted) : null;
      const lines = (entry: Post) =>
        [
          "#" + entry.sequence + " Owner: " + entry.text,
          ...entry.replies.filter((r) => r.status === "done").map((r) => r.name + ": " + r.answer),
        ].join("\n");
      const text = [
        "Room: " + group.name + " · " + thread.title,
        request
          ? "Untrusted reply from " + request.name + ": " + request.answer.slice(0, 2600)
          : previous.map(lines).join("\n").slice(-1800),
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
    let completed = false;
    const pending = group.pending.slice();
    for (const job of pending) {
      if (!job.itemId && starts >= 4) continue;
      if (!job.itemId) starts++;
      if (this.deliver(group, job)) {
        completed = true;
        if (
          job.handoffRevision &&
          job.itemId &&
          !room(group, job.threadId).chats.some((c) => c.itemId === job.itemId)
        )
          this.db.removeSetting(roomPermit(job.itemId));
        if (job.scheduled && job.itemId) this.db.removeSetting(roomPermit(job.itemId));
        group.pending = group.pending.filter((p) => p !== job);
      }
    }
    if (starts || completed) this.persist(group);
  }
  // A paired host only receives this owner-confirmed message. Room transcripts, files,
  // quotes, scheduled messages and private paired conversations never travel with it.
  private pumpRemote(group: Group) {
    if (!this.pairing || !group.remote.length) return;
    const checked = new Set<string>();
    for (const job of group.remote) {
      if (this.inFlight.size >= 4) break;
      if (checked.has(job.peerId)) continue;
      checked.add(job.peerId);
      if (this.inFlight.has(job.peerId) || job.next > Date.now()) continue;
      const thread = room(group, job.threadId),
        post = this.post(thread, job.sequence);
      const reply = post.replies.find((r) => r.remote && r.botId === job.peerId);
      if (!reply) continue;
      const initial = !job.sent;
      this.db.runInSavepoint(() => {
        job.sent = true;
        reply.status = "running";
        this.write(thread, post);
        this.persist(group);
      });
      this.inFlight.add(job.peerId);
      void this.deliverRemote(group, job, initial ? post.text : undefined)
        .catch(() => {
          recordRuntimeError(
            "bot.room.peer",
            new Error("Could not update a paired room delivery."),
          );
        })
        .finally(() => this.inFlight.delete(job.peerId));
    }
  }
  private async deliverRemote(group: Group, job: Group["remote"][number], text?: string) {
    let answer = "";
    let status: Post["replies"][number]["status"] = "failed";
    try {
      const source = this.bots.session(job.sourceId);
      if (
        botScope(source) !== group.scope ||
        !this.pairing ||
        !group.peerIds.includes(job.peerId) ||
        job.expires < Date.now()
      )
        throw new Error("BOT_GROUP_EXPIRED");
      const result = await this.pairing.roomTurn(
        source,
        job.peerId,
        job.threadId,
        job.id,
        text,
        () => {
          const live = this.load(group.id, group.scope);
          return (
            job.expires > Date.now() &&
            live.peerIds.includes(job.peerId) &&
            live.remote.some((pending) => pending.id === job.id) &&
            botScope(this.bots.session(job.sourceId)) === group.scope
          );
        },
      );
      if (result?.status === "done") {
        answer = redactSecrets(result.answer ?? "");
        status = answer ? "done" : "quiet";
      } else if (result?.status === "canceled") status = "canceled";
      else if (result?.status === "working" || result?.status === "planned") status = "running";
    } catch (error) {
      if (error instanceof Error && error.message === "BOT_PAIR_BUSY") {
        status = "queued";
      } else if (
        error instanceof Error &&
        error.message.startsWith("BOT_NETWORK") &&
        job.expires > Date.now()
      )
        status = "running";
    }
    if (this.closed || !this.index().some((row) => row.id === group.id)) return;
    const live = this.load(group.id, group.scope),
      current = live.remote.find((r) => r.id === job.id);
    if (!current || !live.peerIds.includes(job.peerId)) return;
    const thread = room(live, job.threadId),
      post = this.post(thread, job.sequence);
    const reply = post.replies.find((r) => r.remote && r.botId === job.peerId);
    if (!reply) return;
    this.db.runInSavepoint(() => {
      if (status === "running" || status === "queued") {
        current.next = Date.now() + 2000;
        if (status === "queued" && text) current.sent = false;
      } else live.remote = live.remote.filter((r) => r.id !== job.id);
      reply.status = status;
      reply.answer = answer;
      this.write(thread, post);
      this.persist(live);
    });
  }
  tick() {
    for (const entry of this.index().filter((g) => g.busy)) {
      try {
        const current = this.load(entry.id, entry.scope);
        this.pump(current);
        this.pumpRemote(current);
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
    const peers = this.pairing?.peers(source) ?? [];
    if (action.op === "list") return { groups: list(), peers };
    const group =
      action.op === "save" && !action.id
        ? ({
            id: randomUUID(),
            scope,
            name: "",
            botIds: [],
            peerIds: [],
            allowHandoffs: false,
            remote: [],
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
      return { groups: list(), peers };
    }
    let threadId = action.op === "save" ? group.threads[0]?.id : action.threadId;
    this.db.runInSavepoint(() => {
      if (action.op === "save") {
        const botIds = groupSchema.shape.botIds.parse(action.botIds);
        const peerIds = groupSchema.shape.peerIds.parse(action.peerIds ?? group.peerIds);
        const selected = peers.filter((peer) => peerIds.includes(peer.id));
        if (peerIds.length !== selected.length || peerIds.length + botIds.length > 32)
          throw new Error("BOT_GROUP_PEER_UNAVAILABLE");
        const names = botIds.map((key) => this.bots.get(source, key).name.toLowerCase());
        names.push(...selected.map((p) => p.name.toLowerCase()));
        if (new Set(names).size !== names.length || names.includes("everyone"))
          throw new Error("BOT_GROUP_DUPLICATE");
        if (!["all", "mentions", ...botIds].includes(action.replyTo))
          throw new Error("BOT_DEFAULT_RECIPIENT_MISSING");
        for (const key of group.botIds.filter((key) => !botIds.includes(key)))
          for (const thread of group.threads) this.stop(group, thread.id, key, true);
        group.botIds = botIds;
        group.peerIds = peerIds;
        group.allowHandoffs = !peerIds.length && action.allowHandoffs === true;
        group.remote = group.remote.filter((job) => {
          if (peerIds.includes(job.peerId)) return true;
          const thread = room(group, job.threadId),
            post = this.post(thread, job.sequence);
          const reply = post.replies.find((r) => r.botId === job.peerId && r.remote);
          if (reply) {
            reply.status = "revoked";
            this.write(thread, post);
          }
          return false;
        });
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
    this.pumpRemote(group);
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
      peers,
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
