import { z } from "zod";
import type { DirectProvider } from "../../shared/team-bots/bot-connections";
import {
  type BotNetwork,
  botRequest,
  type ConnectionSecret,
  jsonPost,
  ProviderError,
} from "./team-bot-network";

// Fixed provider origins. A model, trigger or inbound message never chooses an endpoint.
const graph = "https://api.linear.app/graphql";
const slack = "https://slack.com/api/";
const discord = "https://discord.com/api/v10/";
const github = "https://api.github.com/";
const gmail = "https://gmail.googleapis.com/gmail/v1/users/me/";
const calendar = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const record = z.record(z.string(), z.unknown());
type Row = z.infer<typeof record>;
const rows = (raw: unknown) =>
  z
    .array(record)
    .max(500)
    .parse(raw ?? []);
const val = (raw: unknown) => record.parse(raw);
const id = (raw: unknown) =>
  z
    .union([z.string().min(1).max(160), z.number().int()])
    .transform(String)
    .parse(raw);
const content = (raw: unknown) => (typeof raw === "string" ? raw.trim().slice(0, 3800) : "");
const serviceError = () => new ProviderError(400, "BOT_PROVIDER_REJECTED");
export interface ProviderAccount {
  user: string;
  workspace: string;
  label: string;
}
export interface ProviderEvent {
  key: string;
  sender: string;
  thread: string;
  replyTo: string;
  text: string;
  direct: boolean;
}
export function validateDestination(source: DirectProvider, target: string) {
  const pattern: Record<DirectProvider, RegExp> = {
    telegram: /^-?[1-9]\d{0,18}$/,
    slack: /^[CDG][A-Z0-9]{2,31}$/,
    discord: /^\d{6,22}$/,
    github: /^[a-z\d][a-z\d-]{0,38}\/[a-z\d_-][a-z\d._-]{0,99}#[1-9]\d{0,11}$/i,
    linear: /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i,
    feishu: /^oc_[\w-]{3,100}$/,
    lark: /^oc_[\w-]{3,100}$/,
    google: /^INBOX$/,
    calendar: /^primary$/,
  };
  if (typeof target !== "string" || !pattern[source].test(target))
    throw new Error("BOT_DESTINATION_INVALID");
  return target;
}
const comments = (target: string) =>
  github + "repos/" + target.replace("#", "/issues/") + "/comments";
export class BotProvider {
  private tenant = "";
  constructor(
    private readonly net: BotNetwork,
    private readonly provider: DirectProvider,
    private readonly secret: ConnectionSecret,
    private readonly signal: AbortSignal,
  ) {}
  private async request(url: string, opts: RequestInit = {}) {
    this.signal.throwIfAborted();
    const result = await botRequest(this.net, url, opts, this.signal);
    this.signal.throwIfAborted();
    if (
      result.ok === false ||
      result.errors ||
      (typeof result.code === "number" && result.code !== 0)
    ) {
      if (
        ["invalid_auth", "token_revoked", "not_authed", "account_inactive"].includes(
          String(result.error),
        )
      )
        throw new ProviderError(401, "BOT_SIGN_IN_AGAIN");
      throw serviceError();
    }
    return result;
  }
  private get auth() {
    const prefix =
      this.provider === "discord" ? "Bot " : this.provider === "linear" ? "" : "Bearer ";
    return { Authorization: prefix + this.secret.token };
  }
  private async telegram(method: string, body: unknown = {}) {
    if (!/^\d+:[\w-]+$/.test(this.secret.token)) throw serviceError();
    return (
      await this.request(
        "https://api.telegram.org/bot" + this.secret.token + "/" + method,
        jsonPost(body),
      )
    ).result;
  }
  private async feishu(path: string, body?: unknown) {
    const api =
      this.provider === "feishu"
        ? "https://open.feishu.cn/open-apis/"
        : "https://open.larksuite.com/open-apis/";
    if (!this.secret.appId) throw serviceError();
    if (!this.tenant) {
      const response = await this.request(
        api + "auth/v3/tenant_access_token/internal",
        jsonPost({ app_id: this.secret.appId, app_secret: this.secret.token }),
      );
      this.tenant = z.string().min(1).parse(response.tenant_access_token);
    }
    const headers = { Authorization: "Bearer " + this.tenant };
    return this.request(api + path, body ? jsonPost(body, headers) : { headers });
  }
  private async linear(query: string, variables: Row = {}) {
    return val((await this.request(graph, jsonPost({ query, variables }, this.auth))).data);
  }
  async identify(): Promise<ProviderAccount> {
    const account = (user: unknown, workspace: unknown, label: unknown) => ({
      user: id(user),
      workspace: id(workspace),
      label: id(label),
    });
    const get = (url: string) => this.request(url, { headers: this.auth });
    switch (this.provider) {
      case "telegram": {
        const user = val(await this.telegram("getMe"));
        if (!user.is_bot) throw serviceError();
        return account(user.id, user.id, user.username);
      }
      case "slack": {
        const user = await this.request(slack + "auth.test", {
          method: "POST",
          headers: this.auth,
        });
        return account(user.user_id, user.team_id, user.user);
      }
      case "github": {
        const user = await get(github + "user");
        return account(user.id, user.id, user.login);
      }
      case "discord": {
        const user = await get(discord + "users/@me");
        if (!user.bot) throw serviceError();
        return account(user.id, user.id, user.username);
      }
      case "linear": {
        const user = val((await this.linear("query {viewer {id name organization {id}}}")).viewer);
        return account(user.id, val(user.organization).id, user.name);
      }
      case "lark":
      case "feishu": {
        const info = val((await this.feishu("bot/v3/info")).bot);
        return account(info.open_id, this.secret.appId, info.app_name);
      }
      case "google": {
        const me = await get(gmail + "profile");
        return account(me.emailAddress, me.emailAddress, me.emailAddress);
      }
      case "calendar": {
        const info = await get(calendar + "?maxResults=1&fields=summary,accessRole");
        if (info.accessRole !== "owner") throw serviceError();
        return account("primary", "primary", info.summary ?? "primary");
      }
    }
  }
  async checkBinding() {
    if (this.provider === "telegram" && val(await this.telegram("getWebhookInfo")).url)
      throw new ProviderError(409, "BOT_TELEGRAM_WEBHOOK_ACTIVE");
  }
  async post(target: string, raw: string, requestId: string, replyTo = "") {
    validateDestination(this.provider, target);
    const text = z.string().trim().min(1).max(2000).parse(raw);
    switch (this.provider) {
      case "telegram":
        return void (await this.telegram("sendMessage", {
          chat_id: target,
          text,
          ...(replyTo ? { reply_parameters: { message_id: Number(replyTo) } } : {}),
        }));
      case "slack":
        return void (await this.request(
          slack + "chat.postMessage",
          jsonPost(
            {
              channel: target,
              text,
              mrkdwn: false,
              unfurl_links: false,
              unfurl_media: false,
              client_msg_id: requestId,
              ...(replyTo ? { thread_ts: replyTo } : {}),
            },
            this.auth,
          ),
        ));
      case "discord":
        return void (await this.request(
          discord + "channels/" + target + "/messages",
          jsonPost(
            {
              content: text,
              allowed_mentions: { parse: [], replied_user: false },
              ...(replyTo ? { message_reference: { message_id: replyTo } } : {}),
            },
            this.auth,
          ),
        ));
      case "github":
        return void (await this.request(comments(target), jsonPost({ body: text }, this.auth)));
      case "linear": {
        const result = await this.linear(
          "mutation($input:CommentCreateInput!){commentCreate(input:$input){success}}",
          { input: { issueId: target, body: text, ...(replyTo ? { parentId: replyTo } : {}) } },
        );
        if (!val(result.commentCreate).success) throw serviceError();
        return;
      }
      case "lark":
      case "feishu":
        return void (await this.feishu(
          replyTo
            ? "im/v1/messages/" + encodeURIComponent(replyTo) + "/reply"
            : "im/v1/messages?receive_id_type=chat_id",
          {
            ...(replyTo ? {} : { receive_id: target }),
            msg_type: "text",
            uuid: requestId,
            content: JSON.stringify({ text }),
          },
        ));
      default:
        throw new Error("BOT_CONNECTOR_READ_ONLY");
    }
  }
  async poll(target: string, account: ProviderAccount, since: number, offset: number) {
    validateDestination(this.provider, target);
    const events: ProviderEvent[] = [];
    const add = (
      key: unknown,
      sender: unknown,
      text: unknown,
      thread: unknown,
      replyTo: unknown,
      direct = false,
    ) => {
      if (!content(text) || !sender || !key) return;
      if (String(sender) === account.user && !["calendar", "google"].includes(this.provider))
        return;
      events.push({
        key: id(key),
        sender: id(sender),
        text: content(text),
        thread: id(thread),
        replyTo: id(replyTo),
        direct,
      });
    };
    const get = (url: string) => this.request(url, { headers: this.auth });
    const until = Date.now();
    let next = until;
    const oldest = new Date(since).toISOString();
    switch (this.provider) {
      case "telegram": {
        const updates = rows(
          await this.telegram("getUpdates", {
            limit: 25,
            offset,
            timeout: 0,
            allowed_updates: ["message"],
          }),
        );
        for (const update of updates) {
          offset = Math.max(offset, z.number().int().parse(update.update_id) + 1);
          if (!update.message) continue;
          const m = val(update.message),
            chat = val(m.chat);
          if (
            String(chat.id) !== target ||
            !m.from ||
            val(m.from).is_bot ||
            Number(m.date) * 1000 < since - 999
          )
            continue;
          const direct = chat.type === "private";
          const mention = content(m.text)
            .toLowerCase()
            .split(/[^@\w]+/)
            .includes("@" + account.label.toLowerCase());
          const reply = m.reply_to_message ? val(m.reply_to_message) : {};
          if (!direct && !mention && !(reply.from && String(val(reply.from).id) === account.user))
            continue;
          add(
            update.update_id,
            val(m.from).id,
            m.text,
            m.message_thread_id ?? chat.id,
            m.message_id,
            direct,
          );
        }
        next = since;
        break;
      }
      case "slack": {
        const page = await get(
          slack +
            "conversations.history?" +
            new URLSearchParams({
              channel: target,
              oldest: String(since / 1000),
              latest: String(until / 1000),
              limit: "100",
            }),
        );
        if (page.has_more) throw new ProviderError(409, "BOT_BACKLOG_EXCEEDED");
        for (const m of rows(page.messages).reverse())
          if (
            !m.bot_id &&
            !m.subtype &&
            (target.startsWith("D") || content(m.text).includes("<@" + account.user + ">"))
          )
            add(
              m.ts,
              m.user,
              m.text,
              m.thread_ts ?? m.ts,
              m.thread_ts ?? m.ts,
              target.startsWith("D"),
            );
        break;
      }
      case "github": {
        const page = await get(
          comments(target) + "?per_page=100&since=" + encodeURIComponent(oldest),
        );
        for (const m of rows(page.entries)) {
          const user = val(m.user);
          if (
            user.type === "User" &&
            content(m.body)
              .toLowerCase()
              .split(/[^@\w-]+/)
              .includes("@" + account.label.toLowerCase())
          )
            add(m.id, user.id, m.body, target, m.id);
        }
        if (rows(page.entries).length >= 100) throw new ProviderError(409, "BOT_BACKLOG_EXCEEDED");
        break;
      }
      case "discord": {
        const after = (BigInt(Math.max(0, since - 1420070400000)) << 22n).toString();
        const page = await get(
          discord + "channels/" + target + "/messages?limit=100&after=" + after,
        );
        for (const m of rows(page.entries).reverse()) {
          const user = val(m.author);
          if (
            !user.bot &&
            (content(m.content).includes("<@" + account.user + ">") ||
              content(m.content).includes("<@!" + account.user + ">"))
          )
            add(m.id, user.id, m.content, m.id, m.id);
        }
        if (rows(page.entries).length >= 100) throw new ProviderError(409, "BOT_BACKLOG_EXCEEDED");
        break;
      }
      case "linear": {
        const issue = val(
          (
            await this.linear(
              "query($id:String!){issue(id:$id){comments(last:50){nodes{id body createdAt user{id} parent{id}} pageInfo{hasPreviousPage}}}}",
              { id: target },
            )
          ).issue,
        );
        const page = val(issue.comments),
          list = rows(page.nodes);
        if (
          val(page.pageInfo).hasPreviousPage &&
          list.every((m) => Date.parse(String(m.createdAt)) >= since)
        )
          throw new ProviderError(409, "BOT_BACKLOG_EXCEEDED");
        for (const m of list)
          if (m.user && Date.parse(String(m.createdAt)) >= since)
            add(
              m.id,
              val(m.user).id,
              m.body,
              m.parent ? val(m.parent).id : m.id,
              m.parent ? val(m.parent).id : m.id,
            );
        break;
      }
      case "lark":
      case "feishu": {
        const page = val(
          (
            await this.feishu(
              "im/v1/messages?" +
                new URLSearchParams({
                  container_id_type: "chat",
                  container_id: target,
                  start_time: String(Math.floor(since / 1000)),
                  end_time: String(Math.ceil(until / 1000)),
                  page_size: "50",
                  sort_type: "ByCreateTimeAsc",
                  user_id_type: "open_id",
                }),
            )
          ).data,
        );
        if (page.has_more) throw new ProviderError(409, "BOT_BACKLOG_EXCEEDED");
        for (const m of rows(page.items)) {
          const sender = val(m.sender);
          if (m.deleted || m.msg_type !== "text" || sender.sender_type !== "user") continue;
          const raw = val(m.body).content;
          if (typeof raw !== "string") continue;
          add(
            m.message_id,
            sender.id,
            val(JSON.parse(raw)).text,
            m.root_id || m.message_id,
            m.message_id,
          );
        }
        break;
      }
      case "google": {
        const page = await get(
          gmail +
            "messages?" +
            new URLSearchParams({
              maxResults: "10",
              labelIds: "INBOX",
              q: "after:" + Math.floor(since / 1000),
            }),
        );
        if (page.nextPageToken) throw new ProviderError(409, "BOT_BACKLOG_EXCEEDED");
        for (const m of rows(page.messages).reverse()) {
          const message = await get(
            gmail +
              "messages/" +
              encodeURIComponent(id(m.id)) +
              "?format=metadata&metadataHeaders=Subject&fields=id,internalDate,threadId,payload(headers)",
          );
          if (Number(message.internalDate) < since) continue;
          const subject = rows(val(message.payload).headers).find(
            (h) => h.name === "Subject",
          )?.value;
          add(
            message.id,
            account.user,
            content(subject) || "(No subject)",
            message.threadId,
            message.id,
            true,
          );
        }
        break;
      }
      case "calendar": {
        const page = await get(
          calendar +
            "?" +
            new URLSearchParams({
              singleEvents: "true",
              orderBy: "startTime",
              timeMin: new Date(until).toISOString(),
              timeMax: new Date(until + 3600000).toISOString(),
              maxResults: "50",
              fields: "nextPageToken,items(id,summary,start,status)",
            }),
        );
        if (page.nextPageToken) throw new ProviderError(409, "BOT_BACKLOG_EXCEEDED");
        for (const m of rows(page.items))
          if (m.status !== "cancelled")
            add(
              m.id,
              account.user,
              JSON.stringify({ title: m.summary, start: m.start }),
              m.id,
              m.id,
              true,
            );
        break;
      }
    }
    return { events, offset, since: next };
  }
}
