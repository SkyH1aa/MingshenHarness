import {
  Bot,
  Check,
  ChevronDown,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
  UsersRound,
  X,
} from "lucide-react";
import {
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  type AgentTeamSaveInput,
  type AgentTeamView,
  MAX_AGENT_TEAM_DESCRIPTION_CHARS,
  MAX_AGENT_TEAM_MEMBER_ROLE_CHARS,
  MAX_AGENT_TEAM_MEMBER_RULES_CHARS,
  MAX_AGENT_TEAM_MEMBERS,
  MAX_AGENT_TEAM_NAME_CHARS,
  MAX_AGENT_TEAM_RULES_CHARS,
  MAX_AGENT_TEAMS,
} from "../../../shared/agent-team";
import type { AgentProfileView } from "../../../shared/domain";
import type { TeamBotSummary } from "../../../shared/team-bots/team-bot";
import { type InterfaceStyle, isSolidInterfaceStyle } from "../../../shared/ui-preferences";
import { useLocale } from "../i18n/index";
import { runtimeText } from "../i18n/runtime";
import { agentLabel } from "../lib/agent-labels";
import {
  type AgentTeamDraft,
  type AgentTeamDraftIssue,
  agentTeamDraft,
  agentTeamDraftIssue,
  agentTeamSaveInput,
  availableTeamProfiles,
  type TeamWorkspaceMode,
} from "../lib/agent-team-controls";
import { useDialog } from "./DialogProvider";
import { SolidActionButton } from "./SolidActionButton";

interface TeamEditorCommandProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  solid: boolean;
  label: string;
  icon?: ReactNode;
  primary?: boolean;
}

function TeamEditorCommand({
  solid,
  label,
  icon,
  primary = false,
  className = "",
  ...props
}: TeamEditorCommandProps) {
  return solid ? (
    <SolidActionButton {...props} className={className} label={label} icon={icon} />
  ) : (
    <button
      {...props}
      className={`btn ${primary ? "btn--primary" : "btn--secondary"} ${className}`}
    >
      {icon}
      {label}
    </button>
  );
}

export function teamDraftIssueText(issue: AgentTeamDraftIssue | null, english: boolean): string {
  switch (issue) {
    case "name":
      return english
        ? "Enter a team name (up to 80 characters)."
        : "请填写团队名称，最多 80 个字符。";
    case "description":
      return english ? "Team description exceeds 500 characters." : "团队说明不能超过 500 个字符。";
    case "rules":
      return english ? "Team rules exceed 8,000 characters." : "团队规则不能超过 8,000 个字符。";
    case "members":
      return english ? "Add 1 to 8 team members." : "请添加 1 至 8 名团队成员。";
    case "duplicate-profile":
      return english
        ? "Each Agent profile can appear only once in a team."
        : "同一个 Agent 配置只能添加一次。";
    case "profile-unavailable":
      return english
        ? "A member is unavailable in this mode. Replace or remove that member."
        : "有成员不适用于当前模式、已禁用或已删除，请替换或移除。";
    case "member-role":
      return english
        ? "Each member needs a role of up to 80 characters."
        : "请填写每位成员的职责，最多 80 个字符。";
    case "member-rules":
      return english
        ? "A member's rules exceed 4,000 characters."
        : "成员规则不能超过 4,000 个字符。";
    default:
      return "";
  }
}

interface AgentTeamEditorProps {
  sessionId?: string;
  teams: AgentTeamView[];
  profiles: AgentProfileView[];
  mode: TeamWorkspaceMode;
  selectedTeamId: string | null;
  enabled: boolean;
  running: boolean;
  queuedPromptCount: number;
  interfaceStyle?: InterfaceStyle;
  onSave: (input: AgentTeamSaveInput) => Promise<AgentTeamView>;
  onUse: (team: AgentTeamView) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onClose: () => void;
}

export function AgentTeamEditor({
  sessionId,
  teams,
  profiles,
  mode,
  selectedTeamId,
  enabled,
  running,
  queuedPromptCount,
  interfaceStyle = "simple",
  onSave,
  onUse,
  onRemove,
  onClose,
}: AgentTeamEditorProps) {
  const english = useLocale() === "en";
  const solid = isSolidInterfaceStyle(interfaceStyle);
  const { confirm } = useDialog();
  const [bots, setBots] = useState<TeamBotSummary[]>([]);
  const [chosenBot, setChosenBot] = useState("");
  useEffect(() => {
    if (!sessionId) return;
    let active = true;
    void window.mingshen.teamBot(sessionId, { kind: "list" }).then(
      (result) => {
        if (active) setBots(result.bots ?? []);
      },
      () => {
        if (active) setBots([]);
      },
    );
    return () => {
      active = false;
    };
  }, [sessionId]);
  const [draft, setDraft] = useState<AgentTeamDraft>(() =>
    agentTeamDraft(teams.find((team) => team.id === selectedTeamId) ?? teams[0]),
  );
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [candidate, setCandidate] = useState("");
  const [validationShown, setValidationShown] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const titleId = useId();
  const noticeId = useId();
  const issueId = useId();
  const available = availableTeamProfiles(profiles, mode);
  const unusedProfiles = available.filter(
    (profile) =>
      !draft.members.some((member) => !member.botId && member.agentProfileId === profile.id),
  );
  const freeBots = bots.filter(
    (bot) =>
      !bot.paused &&
      available.some((profile) => profile.id === bot.agentProfileId) &&
      !draft.members.some((member) => member.botId === bot.id),
  );
  const candidateBot = freeBots.find((bot) => bot.id === chosenBot) ?? freeBots[0];
  const candidateId = unusedProfiles.some((profile) => profile.id === candidate)
    ? candidate
    : (unusedProfiles[0]?.id ?? "");
  const issue = agentTeamDraftIssue(draft, profiles, mode);
  const displayedIssue = validationShown ? teamDraftIssueText(issue, english) : "";
  const usingDraft = enabled && draft.id === selectedTeamId;

  useEffect(() => {
    mounted.current = true;
    const previous = document.activeElement;
    nameInput.current?.focus();
    return () => {
      mounted.current = false;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  const changeDraft = (next: AgentTeamDraft) => {
    if (busyRef.current) return;
    setDraft(next);
    setError("");
  };
  const chooseDraft = (team?: AgentTeamView) => {
    changeDraft(agentTeamDraft(team));
    setExpanded(null);
    setValidationShown(false);
    nameInput.current?.focus();
  };
  const close = () => {
    if (!busyRef.current) onClose();
  };
  const save = async (activate: boolean) => {
    if (busyRef.current) return;
    setValidationShown(true);
    if (issue) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const saved = await onSave(agentTeamSaveInput(draft));
      if (!mounted.current) return;
      // Retain the saved identity if the separate activation request fails.
      setDraft(agentTeamDraft(saved));
      if (activate) await onUse(saved);
      if (mounted.current) onClose();
    } catch (cause) {
      if (mounted.current) {
        const message = cause instanceof Error ? cause.message : String(cause);
        setError(
          message.includes("AGENT_TEAM_REVISION_CONFLICT")
            ? english
              ? "This team changed in another window. Your input is preserved. Close and reopen the editor to load the latest definition before saving."
              : "团队已在其他窗口中更改，当前输入已保留。请关闭并重新打开编辑器，读取最新配置后再保存。"
            : runtimeText(message),
        );
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const remove = async () => {
    if (!draft.id || busyRef.current) return;
    const id = draft.id;
    const accepted = await confirm({
      title: english ? "Delete team" : "删除团队",
      description: english
        ? `Delete “${draft.name}”? Active runs will continue. Linked conversations must select another team or turn team mode off.`
        : `删除「${draft.name}」？已开始的运行不会停止；已绑定的对话需要重新选择团队或关闭团队模式。`,
      confirmLabel: english ? "Delete team" : "删除团队",
      tone: "danger",
    });
    if (!accepted || !mounted.current || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await onRemove(id);
      if (mounted.current) {
        setDraft(agentTeamDraft(teams.find((team) => team.id !== id)));
        setExpanded(null);
        setValidationShown(false);
      }
    } catch (cause) {
      if (mounted.current)
        setError(runtimeText(cause instanceof Error ? cause.message : String(cause)));
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const trapKeys = (event: KeyboardEvent<HTMLFormElement>) => {
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    if (event.key !== "Tab") return;
    const targets = [
      ...(form.current?.querySelectorAll<HTMLElement>(
        "button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)",
      ) ?? []),
    ].filter((element) => element.getClientRects().length > 0);
    if (!targets.length) {
      event.preventDefault();
      form.current?.focus();
    } else if (event.shiftKey && document.activeElement === targets[0]) {
      event.preventDefault();
      targets.at(-1)?.focus();
    } else if (!event.shiftKey && document.activeElement === targets.at(-1)) {
      event.preventDefault();
      targets[0]?.focus();
    }
  };

  return (
    <div className="agent-team-editor-backdrop">
      <button
        className="agent-team-editor-backdrop__dismiss"
        type="button"
        aria-label={english ? "Close team editor" : "关闭团队编辑"}
        disabled={busy}
        onClick={close}
      />
      <form
        ref={form}
        className="agent-team-editor"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={noticeId}
        aria-busy={busy}
        tabIndex={-1}
        data-testid="agent-team-editor"
        onKeyDown={trapKeys}
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void save(true);
        }}
      >
        <header className="agent-team-editor__header">
          <UsersRound size={20} aria-hidden="true" />
          <h2 id={titleId}>{english ? "Agent teams" : "智能体团队"}</h2>
          <span>{mode === "code" ? "CodeAgent" : "WorkAgent"}</span>
          <button
            className="icon-button"
            type="button"
            disabled={busy}
            aria-label={english ? "Close team editor" : "关闭团队编辑"}
            onClick={close}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="agent-team-editor__body">
          <aside
            className="agent-team-editor__library"
            aria-label={english ? "Saved teams" : "已保存团队"}
          >
            <div className="agent-team-editor__library-heading">
              <h3>{english ? "Teams" : "团队"}</h3>
              <span>
                {teams.length}/{MAX_AGENT_TEAMS}
              </span>
              <button
                className="icon-button"
                type="button"
                data-testid="agent-team-new"
                disabled={busy || teams.length >= MAX_AGENT_TEAMS}
                aria-label={english ? "Create team" : "新建团队"}
                title={english ? "Create team" : "新建团队"}
                onClick={() => chooseDraft()}
              >
                <Plus size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="agent-team-editor__team-list">
              {teams.map((team) => (
                <button
                  key={team.id}
                  type="button"
                  className="agent-team-editor__team"
                  data-testid="agent-team-saved-item"
                  data-team-id={team.id}
                  aria-pressed={draft.id === team.id}
                  disabled={busy}
                  onClick={() => chooseDraft(team)}
                >
                  <UsersRound size={15} aria-hidden="true" />
                  <span>
                    <strong>{team.name}</strong>
                    <small>
                      {english ? `${team.members.length} members` : `${team.members.length} 名成员`}
                    </small>
                  </span>
                  {enabled && selectedTeamId === team.id ? (
                    <Check size={14} aria-hidden="true" />
                  ) : null}
                </button>
              ))}
              {!teams.length ? (
                <p className="agent-team-editor__empty">
                  {english ? "No saved teams" : "暂无已保存团队"}
                </p>
              ) : null}
            </div>
          </aside>
          <section
            className="agent-team-editor__fields"
            aria-label={english ? "Team configuration" : "团队配置"}
          >
            <div className="agent-team-editor__identity">
              <label className="field">
                <span>{english ? "Team name" : "团队名称"}</span>
                <input
                  ref={nameInput}
                  value={draft.name}
                  maxLength={MAX_AGENT_TEAM_NAME_CHARS}
                  disabled={busy}
                  data-testid="agent-team-name"
                  onChange={(event) => changeDraft({ ...draft, name: event.target.value })}
                />
              </label>
              <button
                className="icon-button"
                type="button"
                data-testid="agent-team-delete"
                disabled={busy || !draft.id}
                aria-label={english ? "Delete team" : "删除团队"}
                title={english ? "Delete team" : "删除团队"}
                onClick={() => void remove()}
              >
                <Trash2 size={16} aria-hidden="true" />
              </button>
            </div>
            <label className="field">
              <span>{english ? "Description" : "团队说明"}</span>
              <input
                value={draft.description}
                maxLength={MAX_AGENT_TEAM_DESCRIPTION_CHARS}
                disabled={busy}
                data-testid="agent-team-description"
                onChange={(event) => changeDraft({ ...draft, description: event.target.value })}
              />
            </label>
            <label className="field">
              <span>{english ? "Team rules" : "团队规则"}</span>
              <textarea
                value={draft.rules}
                maxLength={MAX_AGENT_TEAM_RULES_CHARS}
                rows={3}
                disabled={busy}
                data-testid="agent-team-rules"
                onChange={(event) => changeDraft({ ...draft, rules: event.target.value })}
              />
            </label>
            {draft.members.some((m) => m.botId) ? (
              <label className="field">
                <span>
                  {english
                    ? "Without an @mention · @everyone addresses the whole team"
                    : "未指定收件人时 · @everyone 可呼叫全队"}
                </span>
                <select
                  data-testid="team-default-reply"
                  disabled={busy}
                  value={draft.replyTo ?? ""}
                  onChange={(event) => changeDraft({ ...draft, replyTo: event.target.value })}
                >
                  <option value="">{english ? "All members" : "全部成员"}</option>
                  <option value="mentions">{english ? "Lead only" : "仅主智能体"}</option>
                  {draft.members
                    .filter((m) => m.botId)
                    .map((m) => (
                      <option key={m.id} value={m.botId}>
                        {bots.find((b) => b.id === m.botId)?.name ?? m.role}
                      </option>
                    ))}
                </select>
              </label>
            ) : null}
            <section
              className="agent-team-editor__members"
              aria-label={english ? "Team members" : "团队成员"}
            >
              <div className="agent-team-editor__members-heading">
                <h3>{english ? "Members" : "成员"}</h3>
                <span>
                  {draft.members.length}/{MAX_AGENT_TEAM_MEMBERS}
                </span>
              </div>
              {draft.members.map((member) => {
                const profile = profiles.find((item) => item.id === member.agentProfileId);
                const compatible = available.some((item) => item.id === member.agentProfileId);
                const bot = bots.find((item) => item.id === member.botId);
                const open = expanded === member.id;
                const update = (patch: Partial<AgentTeamDraft["members"][number]>) =>
                  changeDraft({
                    ...draft,
                    members: draft.members.map((item) =>
                      item.id === member.id ? { ...item, ...patch } : item,
                    ),
                  });
                return (
                  <div
                    className="agent-team-editor__member"
                    key={member.id}
                    data-testid="agent-team-member"
                    data-member-id={member.id}
                    data-unavailable={!compatible}
                  >
                    <div className="agent-team-editor__member-heading">
                      <button
                        type="button"
                        data-testid="agent-team-member-expand"
                        aria-expanded={open}
                        aria-controls={`${titleId}-${member.id}`}
                        disabled={busy}
                        onClick={() => setExpanded(open ? null : member.id)}
                      >
                        <Bot size={16} aria-hidden="true" />
                        <span>
                          <strong>
                            {member.botId
                              ? (bot?.name ?? (english ? "Unavailable bot" : "Bot 已不可用"))
                              : profile
                                ? agentLabel(profile)
                                : english
                                  ? "Deleted Agent"
                                  : "已删除的 Agent"}
                          </strong>
                          <small>
                            {!compatible
                              ? english
                                ? "Unavailable in this mode"
                                : "当前模式不可用"
                              : member.role}
                          </small>
                        </span>
                        {profile?.readOnly ? (
                          <ShieldCheck size={14} aria-label={english ? "Read only" : "只读"} />
                        ) : null}
                        <ChevronDown size={16} aria-hidden="true" />
                      </button>
                      <button
                        className="icon-button"
                        type="button"
                        data-testid="agent-team-member-remove"
                        aria-label={
                          english
                            ? `Remove ${profile ? agentLabel(profile) : member.role}`
                            : `移除 ${profile ? agentLabel(profile) : member.role}`
                        }
                        disabled={busy}
                        onClick={() =>
                          changeDraft({
                            ...draft,
                            members: draft.members.filter((item) => item.id !== member.id),
                          })
                        }
                      >
                        <X size={15} aria-hidden="true" />
                      </button>
                    </div>
                    {open ? (
                      <div
                        className="agent-team-editor__member-fields"
                        id={`${titleId}-${member.id}`}
                      >
                        <label className="field">
                          <span>{english ? "Agent profile" : "Agent 配置"}</span>
                          <select
                            data-testid="agent-team-member-profile"
                            value={member.agentProfileId}
                            disabled={busy || Boolean(member.botId)}
                            onChange={(event) => update({ agentProfileId: event.target.value })}
                          >
                            {!compatible ? (
                              <option value={member.agentProfileId}>
                                {profile
                                  ? agentLabel(profile)
                                  : english
                                    ? "Deleted Agent"
                                    : "已删除的 Agent"}
                              </option>
                            ) : null}
                            {available
                              .filter(
                                (item) =>
                                  item.id === member.agentProfileId ||
                                  !draft.members.some(
                                    (other) => !other.botId && other.agentProfileId === item.id,
                                  ),
                              )
                              .map((item) => (
                                <option key={item.id} value={item.id}>
                                  {agentLabel(item)}
                                  {item.role === "subagent" ? " · SubAgent" : ""}
                                  {item.readOnly ? (english ? " · Read only" : " · 只读") : ""}
                                </option>
                              ))}
                          </select>
                        </label>
                        <label className="field">
                          <span>{english ? "Role" : "成员职责"}</span>
                          <input
                            data-testid="agent-team-member-role"
                            value={member.role}
                            maxLength={MAX_AGENT_TEAM_MEMBER_ROLE_CHARS}
                            disabled={busy}
                            onChange={(event) => update({ role: event.target.value })}
                          />
                        </label>
                        <label className="field">
                          <span>{english ? "Member rules" : "成员规则"}</span>
                          <textarea
                            data-testid="agent-team-member-rules"
                            value={member.rules}
                            maxLength={MAX_AGENT_TEAM_MEMBER_RULES_CHARS}
                            rows={3}
                            disabled={busy}
                            onChange={(event) => update({ rules: event.target.value })}
                          />
                        </label>
                      </div>
                    ) : null}
                  </div>
                );
              })}
              {!draft.members.length ? (
                <p className="agent-team-editor__empty">
                  {english ? "No team members selected" : "尚未选择团队成员"}
                </p>
              ) : null}
              {bots.length > 0 ? (
                <div className="agent-team-editor__add-member">
                  <select
                    data-testid="team-bot-picker"
                    aria-label={english ? "Bot to add" : "选择团队 Bot"}
                    disabled={busy || !candidateBot}
                    value={candidateBot?.id ?? ""}
                    onChange={(event) => setChosenBot(event.target.value)}
                  >
                    {!candidateBot ? (
                      <option value="">{english ? "No available bots" : "没有可添加的 Bot"}</option>
                    ) : null}
                    {freeBots.map((bot) => (
                      <option value={bot.id} key={bot.id}>
                        {bot.avatar} {bot.name}
                      </option>
                    ))}
                  </select>
                  <TeamEditorCommand
                    type="button"
                    solid={solid}
                    data-testid="team-bot-add"
                    icon={<Bot size={15} />}
                    label={english ? "Add bot" : "添加 Bot"}
                    disabled={
                      busy || !candidateBot || draft.members.length >= MAX_AGENT_TEAM_MEMBERS
                    }
                    onClick={() => {
                      if (!candidateBot) return;
                      const id = crypto.randomUUID();
                      changeDraft({
                        ...draft,
                        members: [
                          ...draft.members,
                          {
                            id,
                            botId: candidateBot.id,
                            agentProfileId: candidateBot.agentProfileId,
                            role: candidateBot.name,
                            rules: "",
                          },
                        ],
                      });
                      setExpanded(id);
                    }}
                  />
                </div>
              ) : null}
              <div className="agent-team-editor__add-member">
                <select
                  value={candidateId}
                  disabled={
                    busy || !unusedProfiles.length || draft.members.length >= MAX_AGENT_TEAM_MEMBERS
                  }
                  aria-label={english ? "Agent or SubAgent to add" : "添加已有 Agent 或 SubAgent"}
                  data-testid="agent-team-add-profile"
                  onChange={(event) => setCandidate(event.target.value)}
                >
                  {!unusedProfiles.length ? (
                    <option value="">
                      {english ? "No available Agent profiles" : "没有可添加的 Agent 配置"}
                    </option>
                  ) : null}
                  {unusedProfiles.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {agentLabel(profile)}
                      {profile.role === "subagent" ? " · SubAgent" : ""}
                      {profile.readOnly ? (english ? " · Read only" : " · 只读") : ""}
                    </option>
                  ))}
                </select>
                <TeamEditorCommand
                  solid={solid}
                  type="button"
                  data-testid="agent-team-add-member"
                  disabled={busy || !candidateId || draft.members.length >= MAX_AGENT_TEAM_MEMBERS}
                  icon={<Plus size={15} aria-hidden="true" />}
                  label={english ? "Add member" : "添加成员"}
                  onClick={() => {
                    const profile = unusedProfiles.find((item) => item.id === candidateId);
                    if (
                      !profile ||
                      busyRef.current ||
                      draft.members.length >= MAX_AGENT_TEAM_MEMBERS
                    )
                      return;
                    const id = crypto.randomUUID();
                    changeDraft({
                      ...draft,
                      members: [
                        ...draft.members,
                        { id, agentProfileId: profile.id, role: agentLabel(profile), rules: "" },
                      ],
                    });
                    setExpanded(id);
                  }}
                />
              </div>
            </section>
            {displayedIssue ? (
              <p className="form-error" role="alert" id={issueId}>
                {displayedIssue}
              </p>
            ) : null}
            {error ? (
              <p className="form-error" role="alert" data-testid="agent-team-editor-error">
                {error}
              </p>
            ) : null}
          </section>
        </div>
        <footer className="agent-team-editor__footer">
          <p id={noticeId}>
            {running
              ? english
                ? "Changes apply to the next turn. The active run keeps its team snapshot."
                : "更改将用于下一轮，当前运行沿用启动时的团队配置。"
              : english
                ? "Members retain their existing permissions, models and read-only limits."
                : "成员保留已有权限、模型与只读限制。"}
            {queuedPromptCount
              ? english
                ? " Reconfirm queued messages after changing the team."
                : " 更改团队后，已排队的消息需要重新确认。"
              : ""}
          </p>
          <div>
            <button
              className="btn btn--secondary"
              type="button"
              data-testid="agent-team-cancel"
              disabled={busy}
              onClick={close}
            >
              {english ? "Cancel" : "取消"}
            </button>
            {!usingDraft ? (
              <TeamEditorCommand
                solid={solid}
                type="button"
                data-testid="agent-team-save-only"
                disabled={busy}
                onClick={() => void save(false)}
                label={english ? "Save only" : "仅保存"}
              />
            ) : null}
            <TeamEditorCommand
              solid={solid}
              primary
              type="submit"
              data-testid="agent-team-save"
              disabled={busy}
              aria-describedby={displayedIssue ? issueId : undefined}
              icon={<Save size={15} aria-hidden="true" />}
              label={
                busy
                  ? english
                    ? "Saving…"
                    : "正在保存…"
                  : usingDraft
                    ? english
                      ? "Save"
                      : "保存"
                    : english
                      ? "Save & enable"
                      : "保存并启用"
              }
            />
          </div>
        </footer>
      </form>
    </div>
  );
}
