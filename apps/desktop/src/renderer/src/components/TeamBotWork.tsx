import { ArrowLeft, Check, Plus, RefreshCw, Send, Square } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { botItemSnoozePickerPresets } from "../../../shared/team-bots/bot-item-snooze";
import {
  type BotActivity,
  type BotCommand,
  type BotItem,
  type BotItemChange,
  type BotItemSummary,
  type BotResponse,
  botItemGroup,
} from "../../../shared/team-bots/bot-work";
import type { TeamBot, TeamBotSummary } from "../../../shared/team-bots/team-bot";
import { TeamBotGuide } from "./TeamBotGuide";
import type { BotTranslate } from "./TeamBotPanel";

interface Props {
  sessionId: string;
  bot: TeamBot;
  bots: TeamBotSummary[];
  t: BotTranslate;
  onSelectSession: (id: string) => void;
  onUpdate: (response: BotResponse) => void;
}
const emptyFields = { title: "", description: "", doneMeans: "" };
function ItemFields({
  value,
  onChange,
  t,
}: {
  value: typeof emptyFields;
  onChange: (fields: typeof emptyFields) => void;
  t: BotTranslate;
}) {
  return (
    <>
      <label>
        {t("标题", "Title")}
        <input
          data-testid="bot-item-title"
          maxLength={160}
          value={value.title}
          onChange={(e) => onChange({ ...value, title: e.target.value })}
        />
      </label>
      <label>
        {t("任务说明", "Description")}
        <textarea
          rows={3}
          maxLength={8000}
          value={value.description}
          onChange={(e) => onChange({ ...value, description: e.target.value })}
        />
      </label>
      <label>
        {t("验收标准 · 填写后由你确认完成", "Done means · requires your review")}
        <input
          maxLength={2000}
          value={value.doneMeans}
          onChange={(e) => onChange({ ...value, doneMeans: e.target.value })}
        />
      </label>
    </>
  );
}
export function TeamBotWork({ sessionId, bot, bots, t, onSelectSession, onUpdate }: Props) {
  const [page, setPage] = useState<BotResponse>({});
  const [item, setItem] = useState<BotItem | null>(null);
  const [before, setBefore] = useState<number | null>(Number.MAX_SAFE_INTEGER);
  const [older, setOlder] = useState<BotActivity[]>([]);
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const search = useRef<HTMLInputElement>(null);
  const [inbox, setInbox] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState(emptyFields);
  const [editing, setEditing] = useState<"chat" | "task" | "edit" | null>(null);
  const [text, setText] = useState("");
  const [options, setOptions] = useState("");
  const [target, setTarget] = useState("");
  const [peer, setPeer] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const seq = useRef(0);
  const lock = useRef(false);
  const labels: Record<string, string> = {
    all: t("全部对话与任务", "All chats and items"),
    open: t("全部进行中", "All open"),
    archived: t("已归档", "Archived"),
    snoozed: t("已稍后提醒", "Snoozed"),
    unread: t("未读", "Unread"),
    stale: t("已搁置", "Stale"),
    planned: t("计划中", "Planned"),
    working: t("运行中", "Working"),
    waiting: t("等待", "Waiting"),
    needs_you: t("需要你处理", "Needs you"),
    closed: t("已结束", "Finished"),
    done: t("完成", "Done"),
    canceled: t("已取消", "Canceled"),
    task: t("任务", "Tasks"),
    chat: t("对话", "Chats"),
    home: t("主对话", "Home"),
    automation: t("自动化", "Automations"),
    thread: t("连接器", "Connectors"),
  };
  const request = useCallback(
    (action: BotCommand) => window.mingshen.teamBot(sessionId, action),
    [sessionId],
  );
  const refresh = useCallback(async () => {
    const key = ++seq.current;
    try {
      const data = await request({
        kind: "items",
        ...(inbox ? {} : { botId: bot.id }),
        query,
        offset,
        filter,
      });
      if (key === seq.current) {
        setPage(data);
        setSelected([]);
        setError("");
      }
    } catch (e) {
      if (key === seq.current) setError(String(e));
    }
  }, [request, bot.id, inbox, query, offset, filter]);
  const itemId = item?.id;
  const running = Boolean(item?.runId);
  const waitingForPeer = Boolean(item?.awaitingPeer);
  useEffect(() => {
    if (itemId || editing) return;
    const timer = setTimeout(() => void refresh(), 150);
    return () => {
      clearTimeout(timer);
      seq.current++;
    };
  }, [refresh, itemId, editing]);
  useEffect(() => {
    if ((!running && !waitingForPeer) || !itemId) return;
    let pending = false;
    let stopped = false;
    const poll = setInterval(() => {
      if (stopped || pending || lock.current || document.hidden) return;
      pending = true;
      void request({ kind: "open", id: itemId })
        .then(({ item: current }) => {
          if (!stopped && current)
            setItem((previous) =>
              previous?.id === itemId && previous.revision < current.revision ? current : previous,
            );
        })
        .catch((e) => {
          if (!stopped) setError(String(e));
        })
        .finally(() => {
          pending = false;
        });
    }, 1500);
    return () => {
      clearInterval(poll);
      stopped = true;
    };
  }, [request, itemId, running, waitingForPeer]);
  const act = async (action: BotCommand, clear = false) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await request(action);
      if (result.bot || result.bots) onUpdate(result);
      if (action.kind === "archive") {
        setOlder((prev) => [...(result.older ?? []), ...prev]);
        setBefore(result.before ?? null);
        return;
      }
      if (result.item) {
        if (result.item.id !== itemId) {
          setText("");
          setOptions("");
          setPeer("");
          setOlder([]);
          setBefore(Number.MAX_SAFE_INTEGER);
        }
        setItem(result.item);
        setTarget(result.item.botId ?? "");
        setEditing(null);
        if (clear) {
          setText("");
          setOptions("");
        }
      } else await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const change = (change: BotItemChange, clear = false) => {
    if (item) void act({ kind: "change", id: item.id, revision: item.revision, change }, clear);
  };
  const home = () =>
    void act({
      kind: "create",
      type: "home",
      botId: bot.id,
      ...emptyFields,
      title: bot.name + " · " + t("主对话", "Home"),
    });
  const create = (kind: "chat" | "task") => {
    setEditing(kind);
    setFields(emptyFields);
  };
  const group = (row: BotItemSummary) => {
    const key = botItemGroup(
      row,
      bots.find((b) => b.id === row.botId)?.itemsStale ?? 5,
      Date.now(),
    );
    return labels[key === "closed" ? row.status : key];
  };
  const rows = page.items ?? [];
  const batch = (action: "seen" | "close", value: boolean) =>
    void act({
      kind: "batch",
      action,
      value,
      items: rows
        .filter((r) => selected.includes(r.id))
        .map(({ id, revision }) => ({ id, revision })),
    });
  const owner = bots.find((b) => b.id === item?.botId);
  const queueFollowups = owner?.queueFollowups ?? false;
  const maySend = Boolean(
    item &&
      !item.closed &&
      owner &&
      !owner.paused &&
      !item.question &&
      !item.awaitingPeer &&
      !item.replyToItem,
  );
  const peers = bots.filter((other) => other.id !== item?.botId && !other.paused);
  return (
    <fieldset
      className="team-bots__form"
      disabled={busy}
      onKeyDown={(event) => {
        if (search.current && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
          event.preventDefault();
          event.stopPropagation();
          search.current.focus();
          search.current.select();
        }
      }}
    >
      {error ? (
        <p role="alert" className="form-error">
          {error}
        </p>
      ) : null}
      {!editing && ((!item && !inbox) || (item?.kind === "home" && item.botId === bot.id)) ? (
        <TeamBotGuide
          key={(item?.id ?? "list") + String(running)}
          bot={bot}
          picture={bots.find((b) => b.id === bot.id)?.avatarThumbnail}
          t={t}
          request={request}
          home={home}
          inHome={Boolean(item)}
        />
      ) : null}
      {editing ? (
        <>
          <ItemFields t={t} value={fields} onChange={setFields} />
          <div className="team-bots__line">
            <button type="button" className="btn btn--secondary" onClick={() => setEditing(null)}>
              {t("取消", "Cancel")}
            </button>
            <button
              type="button"
              data-testid="bot-item-save"
              className="btn btn--primary"
              disabled={!fields.title.trim()}
              onClick={() =>
                editing === "edit"
                  ? change({ action: "edit", ...fields })
                  : void act({ kind: "create", type: editing, botId: bot.id, ...fields })
              }
            >
              {editing === "edit" ? t("保存", "Save") : t("创建", "Create")}
            </button>
          </div>
        </>
      ) : item ? (
        <>
          <div className="team-bots__line">
            <button
              type="button"
              className="icon-button"
              aria-label={t("返回列表", "Back to list")}
              onClick={() => setItem(null)}
            >
              <ArrowLeft size={16} />
            </button>
            <strong>
              #{item.number} {item.title}
            </strong>
            <small>
              {group(item)} · {owner?.name ?? t("未分配", "Unassigned")}
            </small>
            <button
              type="button"
              className="icon-button"
              aria-label={t("刷新", "Refresh")}
              onClick={() => void act({ kind: "open", id: item.id })}
            >
              <RefreshCw size={14} />
            </button>
          </div>
          {item.description ? <p>{item.description}</p> : null}
          {item.doneMeans ? (
            <p>
              {t("验收标准", "Done means")} · {item.doneMeans}
            </p>
          ) : null}
          {item.origin ? (
            <small>
              {item.origin.source} · {item.origin.workspace} / {item.origin.thread} ·{" "}
              {item.origin.sender}
            </small>
          ) : null}
          {item.links.map((link) => (
            <code key={link}>{link}</code>
          ))}
          <div className="team-bots__line">
            {item.sessionId ? (
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => {
                  if (item.sessionId) onSelectSession(item.sessionId);
                }}
              >
                {t("打开完整会话与审批", "Open conversation & approvals")}
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => change({ action: "seen", value: !item.seen })}
            >
              {item.seen ? t("标为未读", "Mark unread") : t("标为已读", "Mark read")}
            </button>
            {!running && !waitingForPeer && !item.roomId ? (
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => change({ action: "close", value: !item.closed })}
              >
                {item.closed ? t("重新打开", "Reopen") : t("归档", "Archive")}
              </button>
            ) : null}
          </div>
          {before !== null && (item.activity.length >= 51 || older.length) ? (
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => void act({ kind: "archive", id: item.id, before })}
            >
              {t("查看更早的记录", "Load earlier activity")}
            </button>
          ) : null}
          <div className="team-bots__timeline" data-testid="bot-activity">
            {[...older, ...item.activity].map((entry) =>
              entry.kind === "reply" && !entry.text ? null : (
                <article key={entry.id} data-kind={entry.kind}>
                  <small>
                    {entry.kind} · {new Date(entry.at).toLocaleString()}
                  </small>
                  <p>{entry.text}</p>
                </article>
              ),
            )}
          </div>
          {item.pending.length ? (
            <details>
              <summary>
                {t("排队中", "Queued")} · {item.pending.length} / 10
              </summary>
              {item.pending.map((message, index) => (
                <div className="team-bots__line" key={String(index) + "-" + message}>
                  <span>{message}</span>
                  <button
                    className="btn btn--secondary"
                    type="button"
                    onClick={() => {
                      setText(message);
                      change({ action: "dequeue", index });
                    }}
                  >
                    {t("撤回到输入框", "Move to composer")}
                  </button>
                </div>
              ))}
            </details>
          ) : null}
          {item.suggestions.map(({ id, proposal: p }) => (
            <section key={id} className="team-bots__card">
              <strong>
                {
                  {
                    task: t("建议新任务", "Suggested item"),
                    schedule: t("建议自动化 · 初始停用", "Suggested automation · starts disabled"),
                    bot: t("建议新 Bot · 初始暂停", "Suggested bot · starts paused"),
                    memory: t("建议记住", "Suggested memory"),
                  }[p.kind]
                }
              </strong>
              <p>
                {p.kind === "task"
                  ? [p.title, p.assignee, p.why, p.ask, p.link].filter(Boolean).join("\n")
                  : p.kind === "schedule"
                    ? [p.name, p.schedule, p.prompt].join("\n")
                    : p.kind === "bot"
                      ? p.name + "\n" + p.soul
                      : p.fact}
              </p>
              <div className="team-bots__line">
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={running || item.closed}
                  onClick={() => change({ action: "review", id, accept: true })}
                >
                  {t("接受", "Accept")}
                </button>
                <button
                  type="button"
                  className="btn btn--secondary"
                  disabled={running || item.closed}
                  onClick={() => change({ action: "review", id, accept: false })}
                >
                  {t("忽略", "Dismiss")}
                </button>
              </div>
            </section>
          ))}
          {item.origin && running ? (
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => change({ action: "stop" })}
            >
              {t("停止", "Stop")}
            </button>
          ) : null}
          {item.awaitingPeer ? (
            <div className="team-bots__line">
              <strong>{t("等待其他 Bot 的答复", "Waiting for another bot")}</strong>
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() =>
                  item.awaitingPeer && void act({ kind: "open", id: item.awaitingPeer })
                }
              >
                {t("查看对方会话与审批", "View chat and approvals")}
              </button>
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => change({ action: "withdraw" })}
              >
                {t("停止接收答复（保留对方任务）", "Stop awaiting reply, keep peer task")}
              </button>
            </div>
          ) : null}
          {item.roomId ? (
            <small>
              {t(
                "此会话属于群聊，请回到群聊发送消息。",
                "Send messages from the group that owns this chat.",
              )}
            </small>
          ) : null}
          {!item.closed && !item.origin && !item.roomId && !waitingForPeer ? (
            <>
              {item.question ? (
                <div className="team-bots__line">
                  <strong>{item.question.text}</strong>
                  {item.question.options.map((o, i) => (
                    <button
                      className="btn btn--secondary"
                      type="button"
                      key={o}
                      onClick={() => change({ action: "answer", text: o }, true)}
                    >
                      {o}
                      {item.question?.recommended === i ? t("（推荐）", " (recommended)") : ""}
                    </button>
                  ))}
                </div>
              ) : null}
              <textarea
                data-testid="bot-message"
                rows={3}
                maxLength={8000}
                value={text}
                placeholder={
                  item.question
                    ? t("输入你的回答", "Answer the question")
                    : t("输入新任务、跟进消息或备注", "Send a task, follow up or comment")
                }
                onChange={(e) => setText(e.target.value)}
              />
              {maySend &&
              !running &&
              item.kind !== "automation" &&
              !item.pending.length &&
              !item.suggestions.length &&
              peers.length ? (
                <details>
                  <summary>{t("向其他 Bot 提问", "Ask another bot")}</summary>
                  <small>
                    {t(
                      "只发送输入框中的问题。答复会回到这里，确认后再继续。",
                      "Only this question is shared. Review the answer here before continuing.",
                    )}
                  </small>
                  <div className="team-bots__line">
                    <select
                      aria-label={t("答复者", "Answering bot")}
                      value={peer}
                      onChange={(e) => setPeer(e.target.value)}
                    >
                      <option value="">{t("选择 Bot", "Choose bot")}</option>
                      {peers.map((other) => (
                        <option key={other.id} value={other.id}>
                          {other.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn btn--secondary"
                      disabled={
                        !peers.some((other) => other.id === peer) ||
                        !text.trim() ||
                        text.length > 4000
                      }
                      onClick={() => change({ action: "consult", botId: peer, text }, true)}
                    >
                      {t("发送问题", "Ask")}
                    </button>
                  </div>
                </details>
              ) : null}
              <div className="team-bots__line">
                {item.question ? (
                  <button
                    className="btn btn--primary"
                    type="button"
                    disabled={!text.trim()}
                    onClick={() => change({ action: "answer", text }, true)}
                  >
                    {t("回复并继续", "Answer & continue")}
                  </button>
                ) : (
                  <button
                    data-testid="bot-send"
                    className="btn btn--primary"
                    type="button"
                    disabled={!maySend || (!text.trim() && (running || !item.description))}
                    onClick={() => change({ action: "send", text }, true)}
                  >
                    <Send size={14} />
                    {running
                      ? queueFollowups
                        ? t("排队", "Queue")
                        : t("补充指令", "Steer")
                      : t("发送", "Send")}
                  </button>
                )}
                {running ? (
                  <>
                    <button
                      className="btn btn--secondary"
                      type="button"
                      disabled={!text.trim() || !maySend}
                      onClick={() => change({ action: "send", text, queue: !queueFollowups }, true)}
                    >
                      {queueFollowups ? t("补充指令", "Steer") : t("排队", "Queue")}
                    </button>
                    <button
                      className="btn btn--secondary"
                      type="button"
                      onClick={() => change({ action: "stop" })}
                    >
                      <Square size={12} />
                      {t("停止", "Stop")}
                    </button>
                  </>
                ) : null}
                <button
                  className="btn btn--secondary"
                  type="button"
                  disabled={!text.trim()}
                  onClick={() => change({ action: "comment", text }, true)}
                >
                  {t("备注", "Comment")}
                </button>
                <button
                  className="btn btn--secondary"
                  type="button"
                  disabled={!text.trim() || text.length > 2000}
                  onClick={() => change({ action: "link", text }, true)}
                >
                  {t("保存链接", "Add link")}
                </button>
              </div>
              {!running ? (
                <details>
                  <summary>{t("分派、提问与状态", "Assignment, questions & status")}</summary>
                  <div className="team-bots__form">
                    {item.kind !== "home" &&
                    item.kind !== "automation" &&
                    !item.suggestions.length ? (
                      <div className="team-bots__line">
                        <select
                          aria-label={t("负责人", "Assignee")}
                          value={target}
                          onChange={(e) => setTarget(e.target.value)}
                        >
                          <option value="">{t("由我处理", "Assign to me")}</option>
                          {bots.map((b) => (
                            <option value={b.id} key={b.id} disabled={b.paused}>
                              {b.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn btn--secondary"
                          disabled={target === (item.botId ?? "")}
                          onClick={() => change({ action: "assign", botId: target || null })}
                        >
                          {target ? t("分派并运行", "Assign & run") : t("认领", "Claim")}
                        </button>
                      </div>
                    ) : null}
                    <div className="team-bots__line">
                      <input
                        value={options}
                        maxLength={1200}
                        placeholder={t("可选答案，用 | 分隔", "Options separated by |")}
                        onChange={(e) => setOptions(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn--secondary"
                        disabled={Boolean(item.question) || !text.trim() || text.length > 2000}
                        onClick={() =>
                          change(
                            {
                              action: "ask",
                              text,
                              options: [
                                ...new Set(
                                  options
                                    .split("|")
                                    .map((s) => s.trim())
                                    .filter(Boolean),
                                ),
                              ],
                            },
                            true,
                          )
                        }
                      >
                        {t("将消息设为待回答问题", "Ask question above")}
                      </button>
                    </div>
                    <div className="team-bots__line">
                      <button
                        type="button"
                        className="btn btn--secondary"
                        onClick={() => {
                          setFields({
                            title: item.title,
                            description: item.description,
                            doneMeans: item.doneMeans,
                          });
                          setEditing("edit");
                        }}
                      >
                        {t("编辑", "Edit")}
                      </button>
                      {(["planned", "waiting", "done", "canceled"] as const).map((status) => (
                        <button
                          type="button"
                          className="btn btn--secondary"
                          key={status}
                          disabled={item.status === status}
                          onClick={() => change({ action: "status", status, note: text }, true)}
                        >
                          {status === "done" ? <Check size={14} /> : null}
                          {labels[status]}
                        </button>
                      ))}
                    </div>
                    <label>
                      {t("稍后提醒", "Snooze until")}
                      <select
                        value=""
                        onChange={(e) =>
                          change({ action: "snooze", until: Number(e.target.value) || null })
                        }
                      >
                        <option disabled value="">
                          {item.snoozedUntil
                            ? new Date(item.snoozedUntil).toLocaleString()
                            : t("选择时间", "Choose time")}
                        </option>
                        <option value="0">{t("取消稍后提醒", "Unsnooze")}</option>
                        {botItemSnoozePickerPresets(Date.now()).map((p) => (
                          <option key={p.id} value={p.at}>
                            {new Date(p.at).toLocaleString()}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </details>
              ) : null}
            </>
          ) : null}
        </>
      ) : (
        <>
          <div className="team-bots__line">
            <button
              type="button"
              data-testid="bot-home"
              className="btn btn--primary"
              onClick={home}
            >
              {t("主对话", "Home chat")}
            </button>
            <button type="button" className="btn btn--secondary" onClick={() => create("chat")}>
              <Plus size={14} />
              {t("对话", "Chat")}
            </button>
            <button
              type="button"
              data-testid="bot-new-item"
              className="btn btn--secondary"
              onClick={() => create("task")}
            >
              <Plus size={14} />
              {t("任务", "Item")}
            </button>
            <button
              type="button"
              aria-label={t("刷新", "Refresh")}
              className="icon-button"
              onClick={() => void refresh()}
            >
              <RefreshCw size={14} />
            </button>
          </div>
          <div className="team-bots__line">
            <input
              ref={search}
              type="search"
              maxLength={160}
              aria-label={t("搜索任务", "Find items")}
              placeholder={t("标题、编号、来源或最近消息", "Title, number, source or last message")}
              value={query}
              onChange={(e) => {
                setOffset(0);
                setQuery(e.target.value);
              }}
            />
            <select
              aria-label={t("筛选", "Filter")}
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setOffset(0);
              }}
            >
              {Object.entries(labels).map(([key, label]) => (
                <option value={key} key={key}>
                  {label}
                </option>
              ))}
            </select>
            <label className="team-bots__check">
              <input
                type="checkbox"
                checked={inbox}
                onChange={(e) => {
                  setInbox(e.target.checked);
                  setOffset(0);
                }}
              />
              {t("全工作区", "All bots")}
            </label>
          </div>
          {selected.length ? (
            <div className="team-bots__line">
              <strong>{selected.length}</strong>
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => batch("seen", true)}
              >
                {t("标为已读", "Mark read")}
              </button>
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => batch("close", filter !== "archived")}
              >
                {filter === "archived" ? t("重新打开", "Reopen") : t("归档", "Archive")}
              </button>
            </div>
          ) : null}
          {!rows.length ? (
            <p>{t("这里还没有匹配的对话或任务。", "No matching chats or items.")}</p>
          ) : null}
          {rows.map((row) => (
            <div key={row.id} className="team-bots__line">
              <input
                type="checkbox"
                aria-label={row.title}
                checked={selected.includes(row.id)}
                onChange={(e) =>
                  setSelected(
                    e.target.checked
                      ? [...selected, row.id]
                      : selected.filter((id) => id !== row.id),
                  )
                }
              />
              <button
                className="team-bots__row"
                type="button"
                onClick={() => void act({ kind: "open", id: row.id })}
              >
                <strong>
                  {row.seen ? "" : "● "}#{row.number} {row.title}
                </strong>
                <small>
                  {group(row)} · {labels[row.kind]} · {new Date(row.updatedAt).toLocaleString()}
                </small>
                {row.preview ? <small>{row.preview}</small> : null}
              </button>
            </div>
          ))}
          {(page.total ?? 0) > 50 || offset ? (
            <div className="team-bots__line">
              <button
                type="button"
                className="btn btn--secondary"
                disabled={!offset}
                onClick={() => setOffset(offset - 50)}
              >
                {t("上一页", "Previous")}
              </button>
              <small>
                {offset + 1}–{offset + rows.length} / {page.total}
              </small>
              <button
                type="button"
                className="btn btn--secondary"
                disabled={offset + 50 >= (page.total ?? 0)}
                onClick={() => setOffset(offset + 50)}
              >
                {t("下一页", "Next")}
              </button>
            </div>
          ) : null}
        </>
      )}
    </fieldset>
  );
}
