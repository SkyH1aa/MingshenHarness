import { useEffect, useState } from "react";
import {
  type BotConnection,
  type ConnectionAction,
  type ConnectionResult,
  DIRECT_EVENTS,
  DIRECT_PROVIDERS,
  type DirectProvider,
  matchesDirectTrigger,
} from "../../../shared/team-bots/bot-connections";
import type { BotTrigger } from "../../../shared/team-bots/bot-work";
import { useDialog } from "./DialogProvider";
import type { BotTranslate } from "./TeamBotPanel";

const targets: Record<DirectProvider, string> = {
  telegram: "Chat ID",
  slack: "Channel ID",
  discord: "Channel ID",
  github: "owner/repo#123",
  linear: "Issue UUID",
  feishu: "oc_…",
  lark: "oc_…",
  google: "INBOX",
  calendar: "primary",
};
const isGoogle = (provider: DirectProvider) => provider === "google" || provider === "calendar";
type Props = { botId: string; sessionId: string; rules: BotTrigger[]; t: BotTranslate };
export function TeamBotConnections({ botId, sessionId, rules, t }: Props) {
  const [opened, setOpened] = useState(false);
  const [state, setState] = useState<ConnectionResult>({ connections: [] });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [provider, setProvider] = useState<DirectProvider>("telegram"),
    [token, setToken] = useState(""),
    [app, setApp] = useState(""),
    [useOAuth, setOAuth] = useState(false);
  const oauth = useOAuth && (isGoogle(provider) || provider === "github");
  const load = async (action: ConnectionAction) => {
    const { connection } = await window.mingshen.teamBot(sessionId, { kind: "connection", action });
    if (!connection) throw new Error("BOT_CONNECTION_MISSING");
    setState(connection);
    if (connection.authorizationUrl)
      await window.mingshen.openExternalUrl(connection.authorizationUrl);
  };
  const act = async (action: ConnectionAction) => {
    if (busy) return false;
    setBusy(true);
    setError("");
    try {
      await load(action);
      return true;
    } catch (err) {
      setError(String(err));
      await load({ op: "list", botId }).catch(() => {});
      return false;
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!opened || busy || !state.oauthPending) return;
    let live = true;
    const timer = setInterval(() => {
      void window.mingshen
        .teamBot(sessionId, { kind: "connection", action: { op: "list", botId } })
        .then(({ connection }) => {
          if (live && connection) setState(connection);
        })
        .catch(() => {
          if (live) setError("BOT_OAUTH_FAILED");
        });
    }, 2000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [botId, sessionId, opened, state.oauthPending, busy]);
  const connect = () => {
    if (oauth && (provider === "github" || provider === "google" || provider === "calendar"))
      void act({ op: "oauth", botId, provider, clientId: app.trim(), clientSecret: token });
    else
      void act({
        op: "link",
        provider,
        botId,
        token,
        ...(app.trim() ? { appId: app.trim() } : {}),
      });
    setToken("");
  };
  return (
    <details
      className="team-bots__card"
      onToggle={(e) => {
        const open = e.currentTarget.open;
        setOpened(open);
        if (open) void act({ op: "list", botId });
        else setToken("");
      }}
    >
      <summary>{t("直连账号与授权", "Direct connections & authorization")}</summary>
      <small>
        {t(
          "使用自己的应用或凭据直连供应商。凭据在本机加密。验证后单独绑定触发器，默认不回传。",
          "Connect using your own app or credential. Secrets are encrypted locally. Bind a trigger separately. Automatic replies start disabled.",
        )}
      </small>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {state.notice ? (
        <p role="status">
          {state.notice === "BOT_REVOKE_AT_PROVIDER"
            ? t(
                "已在本机移除，请到供应商撤销授权。",
                "Removed locally. Revoke the grant at the provider.",
              )
            : t(
                "授权未完成，请检查应用配置后重试。",
                "Authorization failed. Check your app configuration and try again.",
              )}
        </p>
      ) : null}
      <fieldset className="team-bots__form" disabled={busy}>
        <select
          aria-label={t("供应商", "Provider")}
          value={provider}
          onChange={(e) => {
            setProvider(e.target.value as DirectProvider);
            setToken("");
            setApp("");
            setOAuth(false);
          }}
        >
          {DIRECT_PROVIDERS.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        {isGoogle(provider) || provider === "github" ? (
          <label className="team-bots__check">
            <input
              type="checkbox"
              checked={oauth}
              onChange={(e) => {
                setOAuth(e.target.checked);
                setToken("");
                setApp("");
              }}
            />
            OAuth 2.0 ·{" "}
            {provider === "github"
              ? "public_repo"
              : provider === "google"
                ? "gmail.readonly"
                : "calendar.events.readonly"}
          </label>
        ) : null}
        {oauth ? (
          <small>
            {t(
              "使用已注册的桌面应用，回调为 http://127.0.0.1:动态端口/bot/oauth/callback。仅在系统浏览器内登录。",
              "Register a desktop app with http://127.0.0.1:<port>/bot/oauth/callback. Sign in only in your system browser.",
            )}
          </small>
        ) : null}
        {oauth || provider === "feishu" || provider === "lark" ? (
          <label>
            {oauth ? "Client ID" : "App ID"}
            <input autoComplete="off" value={app} onChange={(e) => setApp(e.target.value)} />
          </label>
        ) : null}
        <label>
          {oauth
            ? "Client secret"
            : provider === "feishu" || provider === "lark"
              ? "App secret"
              : provider === "linear"
                ? "API key"
                : "Token"}
          <input
            type="password"
            autoComplete="new-password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        <div className="team-bots__line">
          {state.oauthPending ? (
            <button
              className="btn btn--secondary"
              type="button"
              onClick={() => void act({ op: "cancelOAuth", botId })}
            >
              {t("取消登录", "Cancel sign-in")}
            </button>
          ) : (
            <button
              className="btn btn--primary"
              type="button"
              disabled={oauth ? !app.trim() : !token.trim()}
              onClick={connect}
            >
              {oauth
                ? t("在浏览器授权", "Authorize in browser")
                : t("验证并连接", "Verify and connect")}
            </button>
          )}
          <button
            className="btn btn--secondary"
            type="button"
            onClick={() => void act({ op: "list", botId })}
          >
            {t("刷新", "Refresh")}
          </button>
        </div>
      </fieldset>
      {state.connections.map((row) => (
        <Account
          key={row.id + "-" + row.revision}
          row={row}
          rules={rules}
          t={t}
          act={act}
          busy={busy}
        />
      ))}
    </details>
  );
}
function Account({
  row,
  rules,
  t,
  act,
  busy,
}: {
  row: BotConnection;
  rules: BotTrigger[];
  t: BotTranslate;
  act: (action: ConnectionAction) => Promise<boolean>;
  busy: boolean;
}) {
  const { confirm } = useDialog();
  const { id, revision, botId, provider } = row;
  const ref = { id, revision, botId };
  const [target, setTarget] = useState(row.target || (isGoogle(provider) ? targets[provider] : "")),
    [text, setText] = useState("");
  const matches = rules.filter((rule) => matchesDirectTrigger(row, rule));
  const [triggerId, setRule] = useState(matches.find((r) => r.id === row.triggerId)?.id ?? ""),
    [autoReply, setReply] = useState(row.autoReply);
  const ask = async (title: string, description: string, action: ConnectionAction) => {
    if (await confirm({ title, description, confirmLabel: t("确认", "Confirm"), tone: "danger" }))
      return act(action);
    return false;
  };
  const send = async () => {
    if (
      await ask(
        t("确认发送外部消息？", "Send this external message?"),
        row.label + " → " + target + "\n" + text,
        { op: "post", ...ref, target, text, requestId: crypto.randomUUID() },
      )
    )
      setText("");
  };
  return (
    <fieldset className="team-bots__form" disabled={busy}>
      <strong>
        {provider} · {row.label} · {row.state}
      </strong>
      <small>
        {t("空间 ID", "Workspace ID")} {row.workspace} · {t("账号 ID", "Account ID")} {row.user} ·{" "}
        {t("待回传", "Queued replies")} {row.pending}
      </small>
      {row.lastPoll ? (
        <small>
          {t("上次读取", "Last poll")} {new Date(row.lastPoll).toLocaleString()}
        </small>
      ) : null}
      {row.lastError ? <p className="form-error">{row.lastError}</p> : null}
      {row.uncertain ? (
        <button
          type="button"
          className="btn btn--secondary"
          onClick={() =>
            void ask(
              t("已核查上次投递？", "Checked the previous delivery?"),
              t(
                "请先到目标会话核查，本机不会重发这条消息。",
                "Check the destination. This message will not be sent again.",
              ),
              { op: "acknowledge", ...ref },
            )
          }
        >
          {t("投递结果不明，核查并解除阻止", "Delivery uncertain. Review and unblock")}
        </button>
      ) : null}
      <div className="team-bots__line">
        <button
          type="button"
          className="btn btn--secondary"
          onClick={() => void act({ op: "check", ...ref })}
        >
          {t("验证", "Check")}
        </button>
        <button
          type="button"
          className="btn btn--secondary"
          onClick={() => void act({ op: row.state === "ready" ? "pause" : "resume", ...ref })}
        >
          {row.state === "ready" ? t("暂停", "Pause") : t("恢复", "Resume")}
        </button>
        <button
          type="button"
          className="btn btn--secondary"
          onClick={() =>
            void ask(
              t("断开并清除本机凭据？", "Disconnect and erase the local credential?"),
              row.oauth
                ? t(
                    "会尝试撤销供应商应用授权，可能影响其他连接。",
                    "Revoking the app grant may affect other connections.",
                  )
                : t(
                    "如需吊销令牌，请同时在供应商处撤销。",
                    "Revoke the token at the provider as well if needed.",
                  ),
              { op: "disconnect", ...ref },
            )
          }
        >
          {t("断开", "Disconnect")}
        </button>
      </div>
      <label>
        {t("目标", "Destination")} · {targets[provider]}
        <input
          value={target}
          readOnly={isGoogle(provider)}
          onChange={(e) => setTarget(e.target.value.trim())}
        />
      </label>
      <label>
        {t("启用且空间 ID 相同的触发器", "Enabled trigger with matching workspace ID")} ·{" "}
        {DIRECT_EVENTS[provider]}
        <select value={triggerId} onChange={(e) => setRule(e.target.value)}>
          <option value="">—</option>
          {matches.map((rule) => (
            <option value={rule.id} key={rule.id}>
              {rule.name} · {rule.event}
            </option>
          ))}
        </select>
      </label>
      {provider === "telegram" ? (
        <small>
          {t(
            "仅绑定专用 Telegram Bot。轮询会消费该账号的更新，包括其他会话。已有 Webhook 时禁止绑定。",
            "Use a dedicated Telegram bot. Polling consumes account updates, including other chats. Existing webhooks block binding.",
          )}
        </small>
      ) : null}
      {!isGoogle(provider) ? (
        <label className="team-bots__check">
          <input type="checkbox" checked={autoReply} onChange={(e) => setReply(e.target.checked)} />
          {t(
            "自动向原目标回传纯文本",
            "Automatically send plain text replies to the original destination",
          )}
        </label>
      ) : null}
      <div className="team-bots__line">
        <button
          className="btn btn--secondary"
          type="button"
          disabled={!triggerId || !target || row.uncertain}
          onClick={() =>
            void ask(
              t("开始读取新事件？", "Start reading new events?"),
              provider +
                " · " +
                target +
                " · " +
                (autoReply ? t("自动回传", "Automatic replies") : t("仅接收", "Receive only")) +
                "\n" +
                t("重新绑定将清空待回传队列。", "Rebinding clears the pending reply queue."),
              { op: "bind", ...ref, target, triggerId, autoReply },
            )
          }
        >
          {t("绑定并启用", "Bind and enable")}
        </button>
        {row.triggerId ? (
          <>
            <button
              className="btn btn--secondary"
              type="button"
              disabled={row.state !== "ready"}
              onClick={() => void act({ op: "poll", ...ref })}
            >
              {t("立即同步", "Sync now")}
            </button>
            <button
              className="btn btn--secondary"
              type="button"
              onClick={() =>
                void act({ op: "bind", ...ref, triggerId: null, target: "", autoReply: false })
              }
            >
              {t("解除绑定", "Unbind")}
            </button>
          </>
        ) : null}
      </div>
      {!isGoogle(provider) && row.state === "ready" ? (
        <>
          <textarea
            aria-label={t("外发消息", "Outgoing message")}
            maxLength={2000}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button
            type="button"
            className="btn btn--secondary"
            disabled={!target || !text.trim() || row.uncertain}
            onClick={() => void send()}
          >
            {t("预览并发送", "Review and send")}
          </button>
        </>
      ) : null}
    </fieldset>
  );
}
