import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SessionView } from "../../shared/domain";
import {
  type ConnectionAction,
  type ConnectionResult,
  DIRECT_PROVIDERS,
  type DirectProvider,
} from "../../shared/team-bots/bot-connections";
import type { Repository } from "../storage/repository";
import type { TeamBotAutomations } from "./team-bot-automations";
import {
  type BotNetwork,
  type ConnectionSecret,
  credential,
  errorLabel,
  ProviderError,
} from "./team-bot-network";
import { BotOAuth, refreshOAuth, revokeOAuth } from "./team-bot-oauth";
import { BotProvider, validateDestination } from "./team-bot-provider";
import { botScope, type TeamBotStore } from "./team-bot-store";

const key = "agentTeams.botConnections";
const field = z.string().min(1).max(160);
const version = z.number().int().positive();
const connection = z.object({
  id: z.uuid(),
  revision: version,
  sourceId: field,
  scope: z.string().length(64),
  botId: z.uuid(),
  botRevision: version,
  provider: z.enum(DIRECT_PROVIDERS),
  label: field,
  workspace: field,
  user: field,
  secretRef: field,
  oauth: z.boolean(),
  state: z.enum(["ready", "paused", "reauthorize"]),
  lastError: z.string().max(250).nullable(),
  triggerId: z.uuid().nullable(),
  triggerRevision: version.nullable(),
  target: z.string().max(160),
  autoReply: z.boolean(),
  pending: z.array(z.object({ item: z.uuid(), replyTo: field })).max(100),
  // Persist intent before submitting a post. An uncertain delivery is never resent on restart.
  uncertain: z.boolean(),
  receipts: z.array(z.uuid()).max(256),
  since: z.number().int(),
  offset: z.number().int(),
  lastPoll: z.number().int().nullable(),
  nextPoll: z.number().int(),
  failures: z.number().int(),
});
type Link = z.infer<typeof connection>;
const links = z.array(connection).max(128);
const oauthProvider = (p: DirectProvider) => {
  if (p !== "google" && p !== "calendar" && p !== "github") throw new Error("BOT_OAUTH_PROVIDER");
  return p;
};
const authChanged = () =>
  new ProviderError(409, "BOT_CONNECTION_CHANGED: Check permissions and bind again.");
export class TeamBotConnections {
  private readonly oauth: BotOAuth;
  private readonly active = new Map<string, AbortController>();
  private readonly notices = new Map<string, string>();
  private closed = false;
  constructor(
    private readonly repository: Repository,
    private readonly bots: TeamBotStore,
    private readonly automations: TeamBotAutomations,
    private readonly net: BotNetwork,
  ) {
    this.oauth = new BotOAuth(net);
  }
  private all() {
    return this.repository.hasSetting(key) ? links.parse(this.repository.getSetting(key)) : [];
  }
  private put(row: Link) {
    const list = this.all();
    const existing = list.find((entry) => entry.id === row.id);
    if (!existing || existing.revision !== row.revision) throw authChanged();
    this.repository.setSetting(
      key,
      links.parse(list.map((entry) => (entry.id === row.id ? row : entry))),
    );
  }
  private update(row: Link) {
    const list = this.all();
    if (!list.some((entry) => entry.id === row.id && entry.revision === row.revision))
      throw authChanged();
    row.revision++;
    this.repository.setSetting(
      key,
      links.parse(list.map((entry) => (entry.id === row.id ? row : entry))),
    );
  }
  private inspect(session: SessionView, botId: string): ConnectionResult {
    const scope = botScope(session);
    const connections = this.all()
      .filter((row) => row.scope === scope && row.botId === botId)
      .map(
        ({
          id,
          botId,
          label,
          user,
          workspace,
          revision,
          provider,
          oauth,
          state,
          lastError,
          triggerId,
          target,
          autoReply,
          pending,
          uncertain,
          lastPoll,
        }) => ({
          id,
          botId,
          label,
          user,
          workspace,
          revision,
          provider,
          oauth,
          state,
          lastError,
          triggerId,
          target,
          autoReply,
          pending: pending.length,
          uncertain,
          lastPoll,
        }),
      );
    const notice = this.notices.get(botId);
    return { connections, oauthPending: this.oauth.has(botId), ...(notice ? { notice } : {}) };
  }
  private access(
    sessionId: string,
    botId: string,
    scope: string,
    revision: number,
    readOnly = false,
  ) {
    if (this.closed) throw authChanged();
    const source = this.bots.session(sessionId),
      bot = this.bots.get(source, botId);
    const profile = this.repository.getAgentProfile(bot.agentProfileId),
      owner = this.repository.getAgentProfile(source.agentProfileId);
    if (
      botScope(source) !== scope ||
      bot.revision !== revision ||
      bot.paused ||
      !profile?.enabled ||
      !owner?.enabled ||
      ((readOnly || owner.readOnly) && !profile.readOnly)
    )
      throw authChanged();
    return source;
  }
  private verify(row: Link) {
    const source = this.access(
      row.sourceId,
      row.botId,
      row.scope,
      row.botRevision,
      !!row.triggerId,
    );
    const live = this.all().find((entry) => entry.id === row.id);
    if (!live || live.revision !== row.revision || live.state !== "ready") throw authChanged();
    if (row.triggerId) {
      const rule = this.automations.list(source, row.botId).find((r) => r.id === row.triggerId);
      if (
        !rule?.enabled ||
        rule.revision !== row.triggerRevision ||
        rule.source !== row.provider ||
        rule.workspace !== row.workspace
      )
        throw authChanged();
      return rule;
    }
  }
  private async exclusive<T>(id: string, run: (signal: AbortSignal) => Promise<T>) {
    if (this.closed || this.active.has(id)) throw new Error("BOT_CONNECTION_BUSY");
    const controller = new AbortController();
    this.active.set(id, controller);
    try {
      return await run(controller.signal);
    } finally {
      if (this.active.get(id) === controller) this.active.delete(id);
    }
  }
  private async add(
    session: SessionView,
    botId: string,
    botRevision: number,
    provider: DirectProvider,
    secret: ConnectionSecret,
    oauth: boolean,
    signal: AbortSignal,
  ) {
    const scope = botScope(session);
    this.access(session.id, botId, scope, botRevision);
    const info = await new BotProvider(this.net, provider, secret, signal).identify();
    signal.throwIfAborted();
    this.access(session.id, botId, scope, botRevision);
    this.repository.runInSavepoint(() => {
      const all = this.all();
      if (
        all.some(
          (row) =>
            row.botId === botId &&
            row.provider === provider &&
            row.workspace === info.workspace &&
            row.user === info.user,
        )
      )
        throw new ProviderError(409, "BOT_ALREADY_CONNECTED");
      if (all.length >= 128 || all.filter((r) => r.botId === botId).length >= 16)
        throw new ProviderError(409, "BOT_CONNECTION_LIMIT");
      const secretRef = this.net.store.store(JSON.stringify(secret)).secretRef;
      const row = connection.parse({
        ...info,
        id: randomUUID(),
        provider,
        oauth,
        botId,
        botRevision,
        scope,
        sourceId: session.id,
        revision: 1,
        secretRef,
        state: "ready",
        lastError: null,
        triggerId: null,
        triggerRevision: null,
        target: "",
        autoReply: false,
        pending: [],
        receipts: [],
        uncertain: false,
        since: Date.now(),
        offset: 0,
        lastPoll: null,
        nextPoll: 0,
        failures: 0,
      });
      this.repository.setSetting(key, [...all, row]);
    });
  }
  private read(row: Link) {
    return credential(JSON.parse(this.net.store.read(row.secretRef)));
  }
  private async client(row: Link, signal: AbortSignal) {
    let secret = this.read(row);
    if (row.oauth && secret.expiresAt && secret.expiresAt <= Date.now() + 60000) {
      secret = await refreshOAuth(this.net, oauthProvider(row.provider), secret, signal);
      signal.throwIfAborted();
      this.repository.runInSavepoint(() => {
        const old = row.secretRef;
        row.secretRef = this.net.store.store(JSON.stringify(secret)).secretRef;
        this.put(row);
        this.net.store.remove(old);
      });
    }
    return new BotProvider(this.net, row.provider, secret, signal);
  }
  private async post(
    row: Link,
    client: BotProvider,
    requestId: string,
    target: string,
    text: string,
    replyTo = "",
  ) {
    if (row.uncertain) throw new ProviderError(409, "BOT_CONFIRM_PREVIOUS_DELIVERY");
    this.verify(row);
    validateDestination(row.provider, target);
    if (row.provider === "google" || row.provider === "calendar")
      throw new ProviderError(403, "BOT_CONNECTOR_READ_ONLY");
    if (
      !z.uuid().safeParse(requestId).success ||
      !z.string().trim().min(1).max(2000).safeParse(text).success
    )
      throw new ProviderError(400, "BOT_INVALID_MESSAGE");
    if (row.receipts.includes(requestId)) throw new ProviderError(409, "BOT_POST_ALREADY_CLAIMED");
    row.receipts = [...row.receipts, requestId].slice(-256);
    row.uncertain = true;
    this.put(row);
    await client.post(target, text, requestId, replyTo);
    row.uncertain = false;
    this.put(row);
  }
  private async sync(row: Link, signal: AbortSignal) {
    const rule = this.verify(row);
    if (!rule || row.uncertain) throw authChanged();
    const client = await this.client(row, signal);
    for (const queued of row.pending.slice(0, 8)) {
      signal.throwIfAborted();
      this.verify(row);
      const result = this.automations.reply(rule.id, queued.item);
      if (result.status === "working" || result.status === "planned" || result.status === "waiting")
        continue;
      if (result.status === "done" && result.text && !row.receipts.includes(queued.item)) {
        await this.post(row, client, queued.item, row.target, result.text, queued.replyTo);
      }
      row.pending = row.pending.filter((entry) => entry.item !== queued.item);
      this.put(row);
    }
    this.verify(row);
    const batch = await client.poll(row.target, row, row.since, row.offset);
    for (const event of batch.events) {
      signal.throwIfAborted();
      this.verify(row);
      if (row.pending.length >= 100) throw new ProviderError(409, "BOT_REPLY_BACKLOG");
      let receipt: { itemId: string; duplicate: boolean };
      try {
        receipt = await this.automations.event(rule.id, {
          source: row.provider,
          workspace: row.workspace,
          event: rule.event,
          sender: event.sender,
          thread: row.id + ":" + event.thread,
          eventId: row.id + ":" + event.key,
          text: event.text,
          wake: event.direct ? "direct" : "mention",
        });
      } catch (error) {
        if (
          error instanceof Error &&
          ["BOT_EVENT_DENIED", "BOT_FILTER_MISMATCH", "BOT_LEFT_THREAD"].includes(error.message)
        )
          continue;
        throw error;
      }
      signal.throwIfAborted();
      this.verify(row);
      if (
        row.autoReply &&
        !row.pending.some((e) => e.item === receipt.itemId) &&
        !row.receipts.includes(receipt.itemId)
      ) {
        row.pending.push({ item: receipt.itemId, replyTo: event.replyTo });
        this.put(row);
      }
    }
    row.offset = batch.offset;
    row.since = batch.since;
    row.lastPoll = Date.now();
    row.nextPoll = row.lastPoll + (row.provider === "slack" ? 65000 : 30000);
    row.lastError = null;
    row.failures = 0;
    this.put(row);
  }
  private failed(row: Link, error: unknown) {
    if (this.closed) return;
    const live = this.all().find((entry) => entry.id === row.id && entry.revision === row.revision);
    if (!live) return;
    live.lastError = errorLabel(error);
    live.failures++;
    live.nextPoll = Date.now() + Math.min(900000, 30000 * 2 ** Math.min(live.failures, 5));
    if (error instanceof ProviderError && error.status === 401) live.state = "reauthorize";
    else if (
      live.uncertain ||
      (error instanceof ProviderError && error.status === 409) ||
      live.failures >= 5
    )
      live.state = "paused";
    this.update(live);
  }
  tick() {
    if (this.closed) return;
    const due = this.all()
      .filter(
        (row) =>
          row.state === "ready" &&
          row.triggerId &&
          row.nextPoll <= Date.now() &&
          !this.active.has(row.id),
      )
      .sort((a, b) => a.nextPoll - b.nextPoll);
    for (const row of due.slice(0, Math.max(0, 4 - this.active.size)))
      void this.exclusive(row.id, (signal) => this.sync(row, signal)).catch((error) =>
        this.failed(row, error),
      );
  }
  invalidateRule(triggerId: string) {
    const row = this.all().find((entry) => entry.triggerId === triggerId);
    if (!row) return;
    this.active.get(row.id)?.abort();
    row.state = "paused";
    row.lastError = "BOT_TRIGGER_CHANGED";
    row.pending = [];
    this.update(row);
  }
  invalidate(botId: string, remove = false) {
    this.oauth.cancel(botId);
    this.notices.delete(botId);
    this.active.get(botId)?.abort();
    const list = this.all();
    let changed = false;
    for (const row of list)
      if (row.botId === botId) {
        changed = true;
        this.active.get(row.id)?.abort();
        if (remove) this.net.store.remove(row.secretRef);
        else {
          row.revision++;
          row.state = "paused";
          row.lastError = "BOT_CONNECTION_CHANGED";
        }
      }
    if (changed)
      this.repository.setSetting(key, remove ? list.filter((row) => row.botId !== botId) : list);
  }
  dispose() {
    this.closed = true;
    this.oauth.dispose();
    for (const controller of this.active.values()) controller.abort();
  }
  async command(session: SessionView, action: ConnectionAction): Promise<ConnectionResult> {
    const bot = this.bots.get(session, action.botId),
      scope = botScope(session),
      read = () => this.inspect(session, bot.id);
    if (action.op === "list") return read();
    this.notices.delete(bot.id);
    if (action.op === "cancelOAuth") {
      this.oauth.cancel(bot.id);
      return read();
    }
    if (action.op === "link" || action.op === "oauth") {
      const provider = z.enum(DIRECT_PROVIDERS).parse(action.provider);
      this.access(session.id, bot.id, scope, bot.revision);
      if (action.op === "oauth") {
        const authorizationUrl = await this.oauth.start(
          bot.id,
          oauthProvider(provider),
          action.clientId,
          action.clientSecret,
          (secret, signal) =>
            this.add(session, bot.id, bot.revision, provider, secret, true, signal),
          () => this.notices.set(bot.id, "BOT_OAUTH_FAILED"),
        );
        return { ...read(), authorizationUrl };
      }
      try {
        const secret = credential({ token: action.token, appId: action.appId });
        await this.exclusive(bot.id, (signal) =>
          this.add(session, bot.id, bot.revision, provider, secret, false, signal),
        );
      } catch (error) {
        throw new Error(errorLabel(error));
      }
      return read();
    }
    const row = this.all().find(
      (entry) =>
        entry.scope === scope &&
        entry.botId === bot.id &&
        entry.id === action.id &&
        entry.revision === action.revision,
    );
    if (!row) throw authChanged();
    if (action.op === "disconnect") {
      this.active.get(row.id)?.abort();
      let secret: ConnectionSecret | undefined;
      if (row.oauth)
        try {
          secret = this.read(row);
        } catch {
          /* Local removal must work even without a decryption key. */
        }
      this.repository.runInSavepoint(() => {
        this.repository.setSetting(
          key,
          this.all().filter((entry) => entry.id !== row.id),
        );
        this.net.store.remove(row.secretRef);
      });
      if (row.oauth)
        try {
          if (!secret) throw new Error();
          await revokeOAuth(this.net, oauthProvider(row.provider), secret);
        } catch {
          this.notices.set(bot.id, "BOT_REVOKE_AT_PROVIDER");
        }
      return read();
    }
    if (action.op === "pause") {
      this.active.get(row.id)?.abort();
      row.state = "paused";
      this.update(row);
      return read();
    }
    if (action.op === "acknowledge") {
      if (this.active.has(row.id) || !row.uncertain) throw authChanged();
      row.uncertain = false;
      row.state = "paused";
      this.update(row);
      return read();
    }
    if (action.op === "bind" && !action.triggerId) {
      this.active.get(row.id)?.abort();
      row.triggerId = null;
      row.triggerRevision = null;
      row.pending = [];
      row.autoReply = false;
      row.target = "";
      this.update(row);
      return read();
    }
    this.access(session.id, bot.id, scope, bot.revision);
    await this.exclusive(row.id, async (signal) => {
      try {
        if (action.op === "poll") {
          await this.sync(row, signal);
          return;
        }
        if (action.op === "post" && !row.uncertain) this.verify(row);
        const client = await this.client(row, signal);
        if (action.op === "post") {
          await this.post(row, client, action.requestId, action.target, action.text);
          return;
        }
        if (!["check", "resume", "bind"].includes(action.op))
          throw new Error("BOT_COMMAND_UNSUPPORTED");
        const info = await client.identify();
        if (row.user !== info.user || row.workspace !== info.workspace) throw authChanged();
        if (action.op === "bind" || action.op === "resume") {
          if (row.uncertain) throw authChanged();
          if (action.op === "bind") {
            await client.checkBinding();
            const rule = this.automations
              .list(session, bot.id)
              .find((entry) => entry.id === action.triggerId);
            if (!rule?.enabled || rule.source !== row.provider || rule.workspace !== row.workspace)
              throw authChanged();
            if (
              this.all().some(
                (other) =>
                  other.id !== row.id &&
                  (other.triggerId === rule.id ||
                    (row.provider === "telegram" &&
                      other.provider === "telegram" &&
                      other.user === row.user &&
                      other.triggerId)),
              )
            )
              throw new ProviderError(409, "BOT_SOURCE_ALREADY_BOUND");
            row.target = validateDestination(row.provider, action.target);
            row.autoReply =
              action.autoReply === true && row.provider !== "google" && row.provider !== "calendar";
            row.triggerId = rule.id;
            row.triggerRevision = rule.revision;
            row.pending = [];
            row.since = Date.now();
            row.offset = 0;
          } else if (row.triggerId) {
            const rule = this.automations
              .list(session, bot.id)
              .find((entry) => entry.id === row.triggerId);
            if (
              !rule?.enabled ||
              rule.revision !== row.triggerRevision ||
              row.botRevision !== bot.revision
            )
              throw authChanged();
          }
          row.sourceId = session.id;
          row.botRevision = bot.revision;
          row.state = "ready";
          row.nextPoll = 0;
        }
        this.access(session.id, bot.id, scope, bot.revision, !!row.triggerId);
        signal.throwIfAborted();
        row.label = info.label;
        row.lastError = null;
        row.failures = 0;
        this.update(row);
      } catch (error) {
        if (!signal.aborted) this.failed(row, error);
        throw new Error(errorLabel(error));
      }
    });
    return read();
  }
}
