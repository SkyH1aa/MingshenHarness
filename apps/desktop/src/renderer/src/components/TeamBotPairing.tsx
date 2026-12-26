import { useEffect, useRef, useState } from "react";
import type { PairingAction, PairingView, RemoteTurn } from "../../../shared/team-bots/bot-pairing";
import { useDialog } from "./DialogProvider";
import type { BotTranslate } from "./TeamBotPanel";

export function TeamBotPairing({
  sessionId,
  botId,
  t,
}: {
  sessionId: string;
  botId: string;
  t: BotTranslate;
}) {
  const { confirm } = useDialog();
  const [view, setView] = useState<PairingView>({ port: null, lastPort: null, pairs: [] });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [open, setOpen] = useState(false);
  const [localPort, setLocalPort] = useState(""),
    [port, setPort] = useState(""),
    [name, setName] = useState(""),
    [code, setCode] = useState("");
  const [remote, setRemote] = useState(""),
    [turns, setTurns] = useState<RemoteTurn[]>([]),
    [text, setText] = useState("");
  const retry = useRef<{ text: string; id: string; requestId: string } | null>(null);
  const act = async (action: PairingAction) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const { pairing } = await window.mingshen.teamBot(sessionId, { kind: "pair", action });
      if (!pairing) throw new Error("BOT_PAIR_UNAVAILABLE");
      setView(pairing);
      if (pairing.notice)
        setError(
          t(
            "已在本机移除。主机不可达，请在主机端撤销授权。",
            "Removed locally. The host was unreachable. Revoke access on the host.",
          ),
        );
      if (action.op === "pair") setCode("");
      if (action.op === "ask") {
        setText("");
        retry.current = null;
      }
      if (action.op === "list" && pairing.lastPort) setLocalPort(String(pairing.lastPort));
      if (pairing.turns && "id" in action) {
        setRemote(action.id);
        setTurns(pairing.turns);
      }
      if (!pairing.pairs.some((r) => r.id === remote) && !pairing.turns) {
        setRemote("");
        setTurns([]);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!view.invitation) return;
    const timer = setTimeout(
      () => setView(({ invitation: _, ...rest }) => rest),
      Math.max(0, view.invitation.expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [view.invitation]);
  const selected = view.pairs.find((p) => p.id === remote && p.direction === "client");
  const ask = async () => {
    if (!selected || !text.trim()) return;
    if (
      !(await confirm({
        title: t("把这条问题发送到配对主机？", "Send this question to the paired host?"),
        description: selected.name + " · 127.0.0.1:" + selected.port + "\n" + text,
        confirmLabel: t("发送", "Send"),
      }))
    )
      return;
    if (retry.current?.text !== text || retry.current.id !== selected.id)
      retry.current = { id: selected.id, text, requestId: crypto.randomUUID() };
    void act({ op: "ask", botId, ...retry.current });
  };
  const current = turns.some((row) => row.status === "working" || row.status === "planned");
  return (
    <details
      className="team-bots__card"
      onToggle={(e) => {
        const active = e.currentTarget.open;
        setOpen(active);
        if (active) void act({ op: "list", botId });
        else {
          setCode("");
          if (view.invitation) void act({ op: "cancelInvite", botId });
        }
      }}
    >
      <summary>{t("主机与远端配对", "Hosts and pairing")}</summary>
      <fieldset disabled={busy || !open} className="team-bots__form">
        <small>
          {t(
            "仅供两台鸣神桌面通过可信 SSH 本地转发配对。先把客户端本机端口转发到主机的 127.0.0.1 端口。配对方只能问这个只读 Bot、查看自己的回复并取消。授权有效 7 天，修改 Bot 将停用授权。",
            "For two Mingshen desktops over trusted SSH local forwarding. Forward a client loopback port to the host's 127.0.0.1 port. Access covers questions, own replies and cancellation for this read-only bot. Grants last 7 days and stop on bot changes.",
          )}
        </small>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        {view.port ? (
          <>
            <strong>
              {t("主机已启动", "Host listening")} · 127.0.0.1:{view.port}
            </strong>
            <div className="team-bots__line">
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => void act({ op: "stop", botId })}
              >
                {t("停止监听", "Stop host")}
              </button>
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => void act({ op: view.invitation ? "cancelInvite" : "invite", botId })}
              >
                {view.invitation
                  ? t("取消邀请", "Cancel invitation")
                  : t("生成一次性配对码", "Create one-time code")}
              </button>
            </div>
            {view.invitation ? (
              <label>
                {t("保密，5 分钟内有效", "Keep private. Valid for 5 minutes")}
                <input value={view.invitation.code} readOnly onFocus={(e) => e.target.select()} />
              </label>
            ) : null}
          </>
        ) : (
          <>
            <label>
              {t("主机端口，留空自动分配", "Host port, blank for automatic")}
              <input
                type="number"
                min={1024}
                max={65535}
                value={localPort}
                onChange={(e) => setLocalPort(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => void act({ op: "start", port: Number(localPort), botId })}
            >
              {t("在本机启动只读服务", "Start read-only host on loopback")}
            </button>
          </>
        )}
        <details>
          <summary>{t("连接另一台主机", "Connect to another host")}</summary>
          <label>
            {t("本机转发端口", "Local forwarded port")}
            <input
              type="number"
              min={1024}
              max={65535}
              value={port}
              onChange={(e) => setPort(e.target.value)}
            />
          </label>
          <label>
            {t("对方可见的设备名", "Device name shown to the host")}
            <input maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            {t("一次性配对码", "One-time code")}
            <input
              type="password"
              autoComplete="off"
              value={code}
              maxLength={43}
              onChange={(e) => setCode(e.target.value.trim())}
            />
          </label>
          <button
            type="button"
            className="btn btn--secondary"
            disabled={!name.trim() || code.length !== 43 || !port}
            onClick={() => void act({ op: "pair", botId, name, port: Number(port), code })}
          >
            {t("配对", "Pair")}
          </button>
        </details>
        <button
          type="button"
          className="btn btn--secondary"
          onClick={() => void act({ op: "list", botId })}
        >
          {t("刷新设备", "Refresh devices")}
        </button>
        {view.pairs.map((p) => (
          <article className="team-bots__card" key={p.id}>
            <strong>
              {p.direction === "host"
                ? t("获授权设备", "Authorized device")
                : t("远端 Bot", "Remote bot")}{" "}
              · {p.name} · {p.port}
            </strong>
            <small>
              {p.active ? t("到期", "Expires") : t("停用或过期", "Inactive or expired")} ·{" "}
              {new Date(p.expiresAt).toLocaleString()}
            </small>
            <div className="team-bots__line">
              {p.direction === "client" ? (
                <button
                  type="button"
                  className="btn btn--secondary"
                  disabled={!p.active}
                  onClick={() => void act({ op: "history", botId, id: p.id })}
                >
                  {t("打开或刷新对话", "Open or refresh chat")}
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn--secondary"
                onClick={async () => {
                  if (
                    await confirm({
                      title: t("撤销配对？", "Revoke this pair?"),
                      description: p.name,
                      confirmLabel: t("撤销", "Revoke"),
                      tone: "danger",
                    })
                  )
                    void act({ op: "revoke", botId, id: p.id });
                }}
              >
                {t("撤销", "Revoke")}
              </button>
            </div>
          </article>
        ))}
        {selected ? (
          <>
            <strong>
              {selected.name} · {t("最近 20 轮", "Latest 20 turns")}
            </strong>
            <div className="team-bots__timeline">
              {turns.map((turn) => (
                <article key={turn.id}>
                  <p>{turn.text}</p>
                  <p>{turn.answer ?? turn.status}</p>
                  {turn.status === "working" ? (
                    <button
                      type="button"
                      className="btn btn--secondary"
                      onClick={() =>
                        void act({ op: "cancel", id: selected.id, requestId: turn.id, botId })
                      }
                    >
                      {t("停止", "Stop")}
                    </button>
                  ) : null}
                </article>
              ))}
            </div>
            <textarea
              aria-label={t("向远端提问", "Ask remote bot")}
              maxLength={4000}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <button
              className="btn btn--primary"
              type="button"
              disabled={current || !text.trim() || !selected.active}
              onClick={() => void ask()}
            >
              {t("发送到配对主机", "Send to paired host")}
            </button>
          </>
        ) : null}
      </fieldset>
    </details>
  );
}
