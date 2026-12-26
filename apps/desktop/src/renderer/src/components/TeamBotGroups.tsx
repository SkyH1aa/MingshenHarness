import { useCallback, useEffect, useRef, useState } from "react";
import { addressedMembers } from "../../../shared/team-bots/bot-group-mentions";
import type { BotGroupInfo, GroupAction, GroupResult } from "../../../shared/team-bots/bot-groups";
import type { TeamBotSummary } from "../../../shared/team-bots/team-bot";
import { useDialog } from "./DialogProvider";
import type { BotTranslate } from "./TeamBotPanel";

interface Props {
  sessionId: string;
  bots: TeamBotSummary[];
  t: BotTranslate;
  onSelectSession: (id: string) => void;
}
type Draft = Pick<BotGroupInfo, "name" | "botIds" | "replyTo" | "peerIds" | "allowHandoffs"> &
  Partial<Pick<BotGroupInfo, "id" | "revision">>;
export function TeamBotGroups({ sessionId, bots, t, onSelectSession }: Props) {
  const { confirm } = useDialog();
  const [data, setData] = useState<GroupResult>({ groups: [] });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [quote, setQuote] = useState<{ sequence: number; botId?: string } | null>(null);
  const [mode, setMode] = useState("default");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const seq = useRef(0);
  const retry = useRef<{ payload: string; id: string } | null>(null);
  const { group, threadId } = data;
  const thread = group?.threads.find((row) => row.id === threadId);
  const address = group && threadId ? { id: group.id, threadId } : null;
  const call = useCallback(
    async (action: GroupAction, poll = false) => {
      const version = ++seq.current;
      if (!poll) setBusy(true);
      try {
        const response = (await window.mingshen.teamBot(sessionId, { kind: "group", action }))
          .groupResult;
        if (!response || version !== seq.current) return;
        setError("");
        setData(response);
        if (!poll) {
          setDraft(null);
          if (action.op !== "retry" && action.op !== "stop") {
            setText("");
            setTitle("");
            setQuote(null);
            retry.current = null;
          }
        }
      } catch (e) {
        if (version === seq.current) setError(String(e));
      } finally {
        if (version === seq.current) setBusy(false);
      }
    },
    [sessionId],
  );
  useEffect(() => {
    void call({ op: "list" });
    return () => {
      seq.current++;
    };
  }, [call]);
  const latest = !data.posts?.length || data.posts.at(-1)?.sequence === thread?.count;
  useEffect(() => {
    if (busy || draft || !group?.busy || !threadId || !latest) return;
    let pending = false;
    const timer = setInterval(() => {
      if (document.hidden || pending) return;
      pending = true;
      void call({ op: "read", id: group.id, threadId }, true).finally(() => {
        pending = false;
      });
    }, 1600);
    return () => clearInterval(timer);
  }, [busy, call, group?.id, group?.busy, threadId, draft, latest]);
  const paired = (data.peers ?? []).filter((p) => group?.peerIds?.includes(p.id));
  const send = async () => {
    if (!address || !group || !text.trim()) return;
    let approvedPeers: string[] = [];
    if (paired.length) {
      try {
        const recipients = addressedMembers(
          text,
          [...bots.filter((b) => group.botIds.includes(b.id)), ...paired],
          [...group.botIds, ...paired.map((p) => p.id)],
        );
        const remote = paired.filter((peer) =>
          recipients.length ? recipients.includes(peer.id) : quote?.botId === peer.id,
        );
        if (remote.length) {
          if (
            !(await confirm({
              title: t("向配对主机发送群消息？", "Send this group message to paired hosts?"),
              description:
                remote.map((p) => p.name).join(", ") +
                "\n" +
                text +
                "\n" +
                t(
                  "只发送本条文字。远端回复对群内成员可见，停止话题不会取消远端工作。",
                  "Only this text is sent. Replies are visible in the group. Stopping the thread does not cancel remote work.",
                ),
              confirmLabel: t("发送", "Send"),
            }))
          )
            return;
          approvedPeers = remote.map((p) => p.id);
        }
      } catch (e) {
        setError(String(e));
        return;
      }
    }
    const payload = JSON.stringify([address, text, quote, mode, group.revision]);
    if (retry.current?.payload !== payload) retry.current = { payload, id: crypto.randomUUID() };
    void call({
      op: "post",
      ...address,
      messageId: retry.current.id,
      approvedPeers,
      revision: group.revision,
      text,
      ...(quote ? { quoted: quote.sequence } : {}),
      ...(quote?.botId ? { to: quote.botId } : {}),
      ...(mode !== "default" ? { queue: mode === "queue" } : {}),
    });
  };
  const read = (g: BotGroupInfo, tid?: string) => {
    const room = tid ?? g.threads[0]?.id;
    if (room) void call({ op: "read", id: g.id, threadId: room });
  };
  const status = {
    queued: t("已排队", "Queued"),
    running: t("运行中", "Working"),
    done: t("已回复", "Answered"),
    quiet: t("静默", "Quiet"),
    failed: t("未完成", "Incomplete"),
    held: t("暂停待投", "Held"),
    canceled: t("已停止", "Stopped"),
    steered: t("已补充至当前轮", "Sent to current turn"),
    revoked: t("授权已变更", "Grant changed"),
  };
  return (
    <fieldset className="team-bots__form" disabled={busy}>
      {error ? (
        <p role="alert" className="form-error">
          {error}
        </p>
      ) : null}
      {draft ? (
        <>
          <label>
            {t("群聊名称", "Group name")}
            <input
              data-testid="bot-group-name"
              maxLength={64}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <small>
            {t(
              "同一话题的成员可看到群消息和答复。移除成员时撤销其群聊会话，保留历史记录。",
              "Members see posts and replies in the same thread. Removing a member revokes its room session and keeps history.",
            )}
          </small>
          {bots.map((bot) => (
            <label className="team-bots__check" key={bot.id}>
              <input
                type="checkbox"
                data-testid="bot-group-member"
                checked={draft.botIds.includes(bot.id)}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    botIds: e.target.checked
                      ? [...draft.botIds, bot.id]
                      : draft.botIds.filter((id) => id !== bot.id),
                    replyTo:
                      !e.target.checked && draft.replyTo === bot.id ? "mentions" : draft.replyTo,
                  })
                }
              />
              {bot.name}
              {bot.paused ? t(" · 已暂停", " · paused") : ""}
            </label>
          ))}
          {(data.peers ?? []).map((peer) => (
            <label key={peer.id} className="team-bots__check">
              <input
                type="checkbox"
                checked={!!draft.peerIds?.includes(peer.id)}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    peerIds: e.target.checked
                      ? [...(draft.peerIds ?? []), peer.id]
                      : (draft.peerIds ?? []).filter((id) => id !== peer.id),
                  })
                }
              />
              {peer.name} · {t("远端，仅点名时发送", "Remote, mentions only")}
            </label>
          ))}
          <label>
            {t("未点名时", "When nobody is addressed")}
            <select
              value={draft.replyTo}
              onChange={(e) => setDraft({ ...draft, replyTo: e.target.value })}
            >
              <option value="all">{t("所有成员回复", "Everyone replies")}</option>
              <option value="mentions">{t("仅点名时回复", "Mentions only")}</option>
              {bots
                .filter((b) => draft.botIds.includes(b.id))
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              data-testid="bot-group-handoffs"
              checked={!draft.peerIds?.length && Boolean(draft.allowHandoffs)}
              disabled={Boolean(draft.peerIds?.length)}
              onChange={(event) => setDraft({ ...draft, allowHandoffs: event.target.checked })}
            />
            {t(
              "允许回复中点名接力（仅本机群，每帖每位只读成员最多一次，会额外调用模型）",
              "Allow reply mentions in local groups. Each read-only recipient may run once per post, using extra model calls.",
            )}
          </label>
          <div className="team-bots__line">
            <button
              type="button"
              className="btn btn--primary"
              data-testid="bot-group-save"
              disabled={
                !draft.name.trim() ||
                !draft.botIds.length ||
                draft.botIds.length + (draft.peerIds?.length ?? 0) > 32
              }
              onClick={() => void call({ ...draft, op: "save" })}
            >
              {t("保存群聊", "Save group")}
            </button>
            <button type="button" className="btn btn--secondary" onClick={() => setDraft(null)}>
              {t("取消", "Cancel")}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="team-bots__line">
            <button
              type="button"
              className="btn btn--secondary"
              data-testid="bot-group-new"
              onClick={() => setDraft({ name: "", botIds: [], replyTo: "all" })}
            >
              {t("新建群聊", "New group")}
            </button>
            {data.groups.map((g) => (
              <button
                type="button"
                className={g.id === group?.id ? "btn btn--primary" : "btn btn--secondary"}
                key={g.id}
                onClick={() => read(g)}
              >
                {g.name} · {g.botIds.length + (g.peerIds?.length ?? 0)}
                {g.busy ? " …" : ""}
              </button>
            ))}
          </div>
          {group && address && thread ? (
            <>
              <div className="team-bots__line">
                <strong>{group.name}</strong>
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() =>
                    setDraft({
                      id: group.id,
                      revision: group.revision,
                      name: group.name,
                      allowHandoffs: Boolean(group.allowHandoffs),
                      botIds: group.botIds.filter((id) => bots.some((b) => b.id === id)),
                      peerIds: paired.map((p) => p.id),
                      replyTo:
                        bots.some((b) => b.id === group.replyTo) || group.replyTo === "all"
                          ? group.replyTo
                          : "mentions",
                    })
                  }
                >
                  {t("成员与默认回复", "Members & replies")}
                </button>
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={async () => {
                    if (
                      await confirm({
                        title: t("删除群聊？", "Delete group?"),
                        description: t(
                          "成员会话将被停用，已生成的会话记录保留。",
                          "Member sessions will be disabled. Existing conversation records remain.",
                        ),
                        tone: "danger",
                        confirmLabel: t("删除", "Delete"),
                      })
                    )
                      void call({ op: "delete", id: group.id, revision: group.revision });
                  }}
                >
                  {t("删除群聊", "Delete group")}
                </button>
              </div>
              <div className="team-bots__line">
                <select
                  aria-label={t("话题", "Thread")}
                  value={thread.id}
                  onChange={(e) => read(group, e.target.value)}
                >
                  {group.threads.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.title} · {row.count}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={t("话题名称", "Thread title")}
                  placeholder={t("新话题名称", "Thread title")}
                  value={title}
                  maxLength={100}
                  onChange={(e) => setTitle(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn--secondary"
                  disabled={!title.trim()}
                  onClick={() =>
                    void call({ op: "thread", id: group.id, revision: group.revision, title })
                  }
                >
                  {t("新话题", "New thread")}
                </button>
                <button
                  type="button"
                  className="btn btn--secondary"
                  disabled={!title.trim()}
                  onClick={() =>
                    void call({ op: "thread", ...address, revision: group.revision, title })
                  }
                >
                  {t("重命名", "Rename")}
                </button>
              </div>
              <div className="team-bots__line">
                {bots
                  .filter((b) => group.botIds.includes(b.id))
                  .map((b) => (
                    <button
                      type="button"
                      key={b.id}
                      className="btn btn--secondary"
                      onClick={() => setText((prev) => "@" + b.name + " " + prev)}
                    >
                      @{b.name}
                    </button>
                  ))}
                {paired.map((peer) => (
                  <button
                    type="button"
                    className="btn btn--secondary"
                    key={peer.id}
                    onClick={() => setText((prev) => "@" + peer.name + " " + prev)}
                  >
                    @{peer.name} · {t("远端", "Remote")}
                  </button>
                ))}
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => setText((prev) => "@everyone " + prev)}
                >
                  @everyone
                </button>
              </div>
              {data.before ? (
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => void call({ op: "read", ...address, before: data.before ?? 1 })}
                >
                  {t("较早消息", "Earlier posts")}
                </button>
              ) : null}
              <div className="team-bots__timeline" data-testid="bot-group-log">
                {data.posts?.map((post) => (
                  <article key={post.sequence}>
                    <small>
                      #{post.sequence} · {new Date(post.sentAt).toLocaleString()}{" "}
                      {post.quoted ? " ↩ #" + post.quoted : ""}
                    </small>
                    <p>{post.text}</p>
                    <button
                      type="button"
                      className="btn btn--secondary"
                      onClick={() => setQuote({ sequence: post.sequence })}
                    >
                      {t("引用", "Quote")}
                    </button>
                    {post.replies.map((r) => (
                      <article data-kind="reply" key={r.botId}>
                        <strong>
                          {r.name}
                          {r.remote ? t(" · 远端", " · Remote") : ""}
                          {r.handoffFrom
                            ? t(" · 接力自 ", " · Mentioned by ") +
                              (post.replies.find((p) => p.botId === r.handoffFrom)?.name ?? "—")
                            : ""}
                        </strong>{" "}
                        · {status[r.status]}
                        <p>{r.answer}</p>
                        <div className="team-bots__line">
                          {group.botIds.includes(r.botId) ||
                          paired.some((p) => p.id === r.botId) ? (
                            <button
                              type="button"
                              className="btn btn--secondary"
                              onClick={() => setQuote({ sequence: post.sequence, botId: r.botId })}
                            >
                              {t("回复", "Reply")}
                            </button>
                          ) : null}
                          {r.sessionId && !r.handoffFrom ? (
                            <button
                              type="button"
                              className="btn btn--secondary"
                              onClick={() => {
                                if (r.sessionId) onSelectSession(r.sessionId);
                              }}
                            >
                              {t("会话与审批", "Chat & approvals")}
                            </button>
                          ) : null}
                          {r.retry === "source" ? (
                            <small>
                              {t(
                                "此回执无法在群里重投。定时任务请在“自动化与连接”中重新运行。",
                                "This delivery cannot be retried here. Rerun scheduled tasks from Automations.",
                              )}
                            </small>
                          ) : null}
                          {!r.handoffFrom && r.retry === "group" ? (
                            <button
                              type="button"
                              className="btn btn--secondary"
                              onClick={() =>
                                void call({
                                  op: "retry",
                                  ...address,
                                  revision: group.revision,
                                  sequence: post.sequence,
                                  botId: r.botId,
                                })
                              }
                            >
                              {t("重新派发", "Retry")}
                            </button>
                          ) : null}
                          {!r.remote && ["queued", "running"].includes(r.status) ? (
                            <button
                              type="button"
                              className="btn btn--secondary"
                              onClick={() => void call({ op: "stop", ...address, botId: r.botId })}
                            >
                              {t("停止此成员", "Stop member")}
                            </button>
                          ) : null}
                        </div>
                      </article>
                    ))}
                  </article>
                ))}
              </div>
              <div className="team-bots__line">
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => read(group, thread.id)}
                >
                  {t("最新消息", "Latest posts")}
                </button>
                {group.busy ? (
                  <button
                    type="button"
                    className="btn btn--secondary"
                    onClick={() => void call({ op: "stop", ...address })}
                  >
                    {t("停止本话题", "Stop thread")}
                  </button>
                ) : null}
              </div>
              {quote ? (
                <button type="button" className="btn btn--secondary" onClick={() => setQuote(null)}>
                  ↩ #{quote.sequence} {bots.find((b) => b.id === quote.botId)?.name} ×
                </button>
              ) : null}
              <textarea
                rows={3}
                data-testid="bot-group-message"
                placeholder={t("输入群消息，可 @点名成员", "Post to group or @mention members")}
                value={text}
                maxLength={4000}
                onChange={(e) => setText(e.target.value)}
              />
              <div className="team-bots__line">
                <select
                  aria-label={t("忙碌时", "While busy")}
                  value={mode}
                  onChange={(e) => setMode(e.target.value)}
                >
                  <option value="default">{t("跟随成员设置", "Member defaults")}</option>
                  <option value="queue">{t("排队", "Queue")}</option>
                  <option value="steer">{t("补充到当前轮", "Steer")}</option>
                </select>
                <button
                  type="button"
                  className="btn btn--primary"
                  data-testid="bot-group-send"
                  disabled={!text.trim()}
                  onClick={send}
                >
                  {t("发送", "Send")}
                </button>
              </div>
            </>
          ) : null}
        </>
      )}
    </fieldset>
  );
}
