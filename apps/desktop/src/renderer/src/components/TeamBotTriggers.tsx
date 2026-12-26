import { Clock, Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { DIRECT_EVENTS, type DirectProvider } from "../../../shared/team-bots/bot-connections";
import type { BotGroupInfo } from "../../../shared/team-bots/bot-groups";
import {
  BOT_SOURCES,
  type BotCommand,
  type BotTrigger,
  type BotTriggerInput,
} from "../../../shared/team-bots/bot-work";
import type { TeamBot } from "../../../shared/team-bots/team-bot";
import { useDialog } from "./DialogProvider";
import { TeamBotConnections } from "./TeamBotConnections";
import { TeamBotPairing } from "./TeamBotPairing";
import type { BotTranslate } from "./TeamBotPanel";

// Presets from stablyai/orca@d0ea8932dcc6 src/shared/bots/bot-look-around.ts (MIT).
const lookHours = ["8,12,16,20", "8,10,12,14,16,18,20", "8,13", "8"];
const time = (at: number | null) => (at ? new Date(at).toLocaleString() : "—");
const scheduled = (source: string) =>
  source === "schedule" || source === "look" || source === "tidy";
function blank(botId: string): BotTriggerInput {
  return {
    botId,
    name: "",
    prompt: "",
    source: "schedule",
    schedule: "0 9 * * 1-5",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    owner: "",
    workspace: "",
    members: [],
    event: "",
    enabled: false,
  };
}
export function TeamBotTriggers({
  bot,
  t,
  sessionId,
}: {
  bot: TeamBot;
  t: BotTranslate;
  sessionId: string;
}) {
  const [rules, setRules] = useState<BotTrigger[]>([]);
  const [groups, setGroups] = useState<BotGroupInfo[]>([]);
  const [selected, setSelected] = useState<BotTrigger | null>(null);
  const [draft, setDraft] = useState<BotTriggerInput | null>(null);
  const [members, setMembers] = useState("");
  const [accounts, setAccounts] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState("");
  const { confirm } = useDialog();
  const request = useCallback(
    (command: BotCommand) => window.mingshen.teamBot(sessionId, command),
    [sessionId],
  );
  const refresh = useCallback(async () => {
    const result = await request({ kind: "triggers", botId: bot.id });
    setRules(result.triggers ?? []);
    const rooms = await request({ kind: "group", action: { op: "list" } });
    setGroups((rooms.groupResult?.groups ?? []).filter((g) => g.botIds.includes(bot.id)));
  }, [request, bot.id]);
  useEffect(() => {
    void refresh().catch((e) => setError(String(e)));
  }, [refresh]);
  const change = async (command: BotCommand) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setReceipt("");
    try {
      const result = await request(command);
      if (result.item)
        setReceipt(
          t("已派发，见对话与任务", "Dispatched. Open Chats & items") + " #" + result.item.number,
        );
      if (result.triggers) setRules(result.triggers);
      else await refresh();
      setDraft(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const begin = (rule?: BotTrigger) => {
    setSelected(rule ?? null);
    setDraft(rule ?? blank(bot.id));
    setMembers(rule?.members.join(", ") ?? "");
    setAccounts(rule?.sharedAccountIds?.join(", ") ?? "");
    setReceipt("");
    setError("");
  };
  const edit = (fields: Partial<BotTriggerInput>) => {
    if (draft) setDraft({ ...draft, ...fields });
  };
  const remove = async (rule: BotTrigger) => {
    if (
      await confirm({
        title: t("删除触发器？", "Delete trigger?"),
        description: rule.name,
        confirmLabel: t("删除", "Delete"),
        tone: "danger",
      })
    )
      void change({ kind: "triggerRemove", id: rule.id, revision: rule.revision });
  };
  const save = () => {
    if (draft)
      void change({
        kind: "triggerSave",
        ...(selected ? { id: selected.id, revision: selected.revision } : {}),
        input: {
          ...draft,
          room: draft.source === "schedule" ? draft.room : undefined,
          sharedAccountIds: accounts
            .split(/[,，\n]/)
            .map((value) => value.trim())
            .filter(Boolean),
          members: members
            .split(/[,，\n]/)
            .map((s) => s.trim())
            .filter(Boolean),
        },
      });
  };
  return (
    <fieldset className="team-bots__form" disabled={busy}>
      <small>
        {t(
          "仅在应用运行时触发。自动化需要只读智能体，不能调用宿主工具。外部事件可绑定直连账号，或使用本机开发者 API 的受信适配器。",
          "Runs while the app is open. Automations need a read-only profile and cannot use host tools. Bind a direct connection or use a trusted adapter through the local developer API.",
        )}
      </small>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {receipt ? <p role="status">{receipt}</p> : null}
      {!draft ? (
        <TeamBotPairing
          key={`pair:${sessionId}:${bot.id}`}
          botId={bot.id}
          t={t}
          sessionId={sessionId}
        />
      ) : null}
      {!draft ? (
        <TeamBotConnections
          key={`connections:${sessionId}:${bot.id}`}
          botId={bot.id}
          t={t}
          sessionId={sessionId}
          rules={rules}
        />
      ) : null}
      {draft ? (
        <>
          {draft.source === "schedule" && (groups.length || draft.room) ? (
            <label>
              {t("结果发送到", "Send results to")}
              <select
                value={draft.room?.threadId ?? ""}
                onChange={(e) => {
                  const threadId = e.target.value;
                  const group = groups.find((g) => g.threads.some((row) => row.id === threadId));
                  edit({
                    room: group
                      ? { groupId: group.id, revision: group.revision, threadId }
                      : undefined,
                  });
                }}
              >
                <option value="">{t("仅本 Bot 的任务列表", "Bot items only")}</option>
                {groups.flatMap((group) =>
                  group.threads.map((thread) => (
                    <option key={thread.id} value={thread.id}>
                      {group.name} / {thread.title}
                    </option>
                  )),
                )}
              </select>
              {draft.room &&
              !groups.some(
                (g) => g.id === draft.room?.groupId && g.revision === draft.room.revision,
              ) ? (
                <small>
                  {t("群聊已变更，请重新选择目标。", "The group changed. Select the target again.")}
                </small>
              ) : null}
            </label>
          ) : null}
          <div className="team-bots__line">
            <label>
              {t("名称", "Name")}
              <input
                data-testid="bot-trigger-name"
                maxLength={120}
                value={draft.name}
                onChange={(e) => edit({ name: e.target.value })}
              />
            </label>
            <label>
              {t("触发方式", "Source")}
              <select
                value={draft.source}
                disabled={Boolean(selected)}
                onChange={(e) => {
                  const source = e.target.value as BotTriggerInput["source"];
                  if (source === "tidy") {
                    edit({
                      source,
                      name: t("记忆整理", "Tidy up memory"),
                      schedule: "0 3 * * *",
                      enabled: false,
                      prompt: t(
                        "仅在本机移除完全重复的事实，保留历史版本。",
                        "Remove only identical memory facts locally and keep a prior version.",
                      ),
                    });
                    return;
                  }
                  edit({
                    source,
                    enabled: false,
                    event: Object.hasOwn(DIRECT_EVENTS, source)
                      ? DIRECT_EVENTS[source as DirectProvider]
                      : "",
                    schedule:
                      source === "look"
                        ? "0 8,12,16,20 * * 1-5"
                        : source === "schedule"
                          ? "0 9 * * 1-5"
                          : "",
                    ...(source === "look"
                      ? {
                          name: draft.name || t("待办巡检", "Look around"),
                          prompt:
                            draft.prompt ||
                            t(
                              "整理当前未完成事项，建议下一步。没有需要处理的内容时仅回复 NO_REPLY。",
                              "Review open items and suggest next steps. If nothing needs attention return NO_REPLY.",
                            ),
                        }
                      : {}),
                  });
                }}
              >
                <option value="schedule">{t("按时间", "Schedule")}</option>
                <option value="look">{t("待办巡检", "Look around")}</option>
                <option value="tidy">{t("记忆整理 · 本地", "Tidy up · local")}</option>
                {BOT_SOURCES.map((source) => (
                  <option key={source} value={source}>
                    {source} · {t("本机适配器", "Local adapter")}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {scheduled(draft.source) ? (
            <>
              {draft.source === "tidy" ? (
                <div className="team-bots__line">
                  <button
                    type="button"
                    className="btn btn--secondary"
                    onClick={() => edit({ schedule: "0 3 * * *" })}
                  >
                    {t("每晚 03:00", "Nightly at 3 AM")}
                  </button>
                  <button
                    type="button"
                    className="btn btn--secondary"
                    onClick={() => edit({ schedule: "0 3 * * 1" })}
                  >
                    {t("每周一 03:00", "Mondays at 3 AM")}
                  </button>
                </div>
              ) : null}
              {draft.source === "look" ? (
                <div className="team-bots__line">
                  {lookHours.map((hours) => (
                    <button
                      key={hours}
                      type="button"
                      className="btn btn--secondary"
                      onClick={() =>
                        edit({
                          schedule:
                            "0 " + hours + " * * " + (draft.schedule.endsWith("1-5") ? "1-5" : "*"),
                        })
                      }
                    >
                      {hours.replaceAll(",", ", ")}
                    </button>
                  ))}
                  <label className="team-bots__check">
                    <input
                      type="checkbox"
                      checked={draft.schedule.endsWith("1-5")}
                      onChange={(e) =>
                        edit({
                          schedule: draft.schedule.replace(/\S+$/, e.target.checked ? "1-5" : "*"),
                        })
                      }
                    />
                    {t("仅工作日", "Weekdays")}
                  </label>
                </div>
              ) : null}
              <label>
                {t("Cron、RRULE 或一次性时间", "Cron, RRULE or one time")}
                <input
                  data-testid="bot-schedule"
                  maxLength={1024}
                  value={draft.schedule}
                  onChange={(e) => edit({ schedule: e.target.value })}
                />
              </label>
              <div className="team-bots__line">
                <label>
                  {t("时区", "Time zone")}
                  <input
                    maxLength={100}
                    value={draft.timezone}
                    placeholder="Asia/Shanghai"
                    onChange={(e) => edit({ timezone: e.target.value })}
                  />
                </label>
                <label>
                  {t("改为一次性 · 本地时间", "Run once · local time")}
                  <input
                    type="datetime-local"
                    onChange={(e) => {
                      const at = Date.parse(e.target.value);
                      if (Number.isFinite(at))
                        edit({ schedule: "once:" + new Date(at).toISOString() });
                    }}
                  />
                </label>
              </div>
            </>
          ) : (
            <>
              <div className="team-bots__line">
                <label>
                  {t("空间 ID", "Workspace ID")}
                  <input
                    value={draft.workspace}
                    maxLength={160}
                    onChange={(e) => edit({ workspace: e.target.value })}
                  />
                </label>
                <label>
                  {t("事件类型", "Event type")}
                  <input
                    value={draft.event}
                    maxLength={160}
                    onChange={(e) => edit({ event: e.target.value })}
                  />
                </label>
              </div>
              <label>
                {t("所有者 ID", "Owner ID")}
                <input
                  value={draft.owner}
                  maxLength={160}
                  onChange={(e) => edit({ owner: e.target.value })}
                />
              </label>
              <label>
                {t(
                  "允许提问的用户、&角色或 #组，用逗号分隔",
                  "Allowed users, &roles or #groups, separated by commas",
                )}
                <input
                  value={members}
                  maxLength={8000}
                  onChange={(e) => setMembers(e.target.value)}
                />
              </label>
              <label>
                {t(
                  "适配器已验证的共享账号 ID，用逗号分隔（可选）",
                  "Verified linked account IDs, separated by commas (optional)",
                )}
                <input
                  value={accounts}
                  maxLength={4000}
                  onChange={(event) => setAccounts(event.target.value)}
                />
              </label>
              <label>
                {draft.source === "webhook"
                  ? t(
                      "Webhook 筛选 JSON · where、textContains、pick、subjectFrom、subject",
                      "Webhook filter JSON · where, textContains, pick, subjectFrom, subject",
                    )
                  : t("文本必须包含（可选）", "Text must contain (optional)")}
                <input
                  value={draft.filters ?? ""}
                  maxLength={draft.source === "webhook" ? 2560 : 200}
                  placeholder={draft.source === "webhook" ? '{"pick":["body.title"]}' : ""}
                  onChange={(e) => edit({ filters: e.target.value })}
                />
              </label>
              {selected ? (
                <details>
                  <summary>{t("本机接入说明", "Local adapter contract")}</summary>
                  <code>POST /v1/bots/triggers/{selected.id}/events</code>
                  <p>
                    {t(
                      "使用本机开发者 Bearer 认证。适配器校验外部服务签名和身份后提交以下 JSON 字段。",
                      "Use developer Bearer authentication. The adapter verifies provider signatures and identities before submitting these JSON fields.",
                    )}
                  </p>
                  <code>
                    {JSON.stringify({
                      source: draft.source,
                      workspace: draft.workspace,
                      event: draft.event,
                      sender: draft.owner,
                      roles: [],
                      linkedAccountIds: [],
                      eventId: "…",
                      thread: "…",
                      text: "…",
                    })}
                  </code>
                  <code>GET /v1/bots/triggers/{selected.id}/replies/&#123;itemId&#125;</code>
                </details>
              ) : null}
            </>
          )}
          <label>
            {t("运行指令", "Instructions")}
            <textarea
              readOnly={draft.source === "tidy"}
              data-testid="bot-trigger-prompt"
              maxLength={4000}
              rows={4}
              value={draft.prompt}
              onChange={(e) => edit({ prompt: e.target.value })}
            />
          </label>
          <label className="team-bots__check">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(e) => edit({ enabled: e.target.checked })}
            />
            {t("启用自动触发", "Enable automatic runs")}
          </label>
          <div className="team-bots__line">
            <button className="btn btn--secondary" type="button" onClick={() => setDraft(null)}>
              {t("取消", "Cancel")}
            </button>
            <button
              className="btn btn--primary"
              data-testid="bot-trigger-save"
              type="button"
              disabled={!draft.name.trim() || !draft.prompt.trim()}
              onClick={save}
            >
              {t("保存", "Save")}
            </button>
          </div>
        </>
      ) : (
        <>
          <button
            className="btn btn--secondary"
            data-testid="bot-trigger-new"
            type="button"
            onClick={() => begin()}
          >
            <Plus size={14} />
            {t("新建触发器", "New trigger")}
          </button>
          {rules.map((rule) => (
            <article className="team-bots__card" key={rule.id}>
              <strong>
                <Clock size={14} /> {rule.name} ·{" "}
                {rule.enabled ? t("已启用", "Enabled") : t("已停用", "Disabled")}
              </strong>
              <p>
                {rule.source} · {rule.schedule || rule.event} {rule.timezone}
              </p>
              {!scheduled(rule.source) ? (
                <code>{"/v1/bots/triggers/" + rule.id + "/events"}</code>
              ) : null}
              <small>
                {t("上次", "Last")} {time(rule.lastAt)} · {t("下次", "Next")} {time(rule.nextAt)}
              </small>
              {rule.lastError ? <p className="form-error">{rule.lastError}</p> : null}
              <div className="team-bots__line">
                <button type="button" className="btn btn--secondary" onClick={() => begin(rule)}>
                  {t("编辑", "Edit")}
                </button>
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() =>
                    void change({
                      kind: "triggerSave",
                      id: rule.id,
                      revision: rule.revision,
                      input: { ...rule, enabled: !rule.enabled },
                    })
                  }
                >
                  {rule.enabled ? t("停用", "Disable") : t("启用", "Enable")}
                </button>
                {scheduled(rule.source) ? (
                  <button
                    type="button"
                    className="btn btn--secondary"
                    disabled={bot.paused}
                    onClick={() =>
                      void change({ kind: "triggerRun", id: rule.id, revision: rule.revision })
                    }
                  >
                    {t("立即运行", "Run now")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => void remove(rule)}
                >
                  {t("删除", "Delete")}
                </button>
              </div>
            </article>
          ))}
        </>
      )}
    </fieldset>
  );
}
