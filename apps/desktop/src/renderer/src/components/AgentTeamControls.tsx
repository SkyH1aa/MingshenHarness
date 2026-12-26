import { Bot, Pencil, RefreshCw, UsersRound } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  AgentTeamSaveInput,
  AgentTeamView,
  SessionAgentTeamSelection,
} from "../../../shared/agent-team";
import type { AgentProfileView } from "../../../shared/domain";
import type { InterfaceStyle } from "../../../shared/ui-preferences";
import { useLocale } from "../i18n/index";
import { runtimeText } from "../i18n/runtime";
import { agentTeamChoiceIssue, type TeamWorkspaceMode } from "../lib/agent-team-controls";
import { AgentTeamEditor, teamDraftIssueText } from "./AgentTeamEditor";
import "./AgentTeamControls.css";

const TeamBotPanel = lazy(() => import("./TeamBotPanel"));

interface AgentTeamControlsProps {
  onSelectSession: (id: string) => void;
  sessionId: string;
  profiles: AgentProfileView[];
  mode: TeamWorkspaceMode;
  running: boolean;
  queuedPromptCount: number;
  interfaceStyle?: InterfaceStyle;
  disabled?: boolean;
}

interface TeamControlsState {
  sessionId: string;
  teams: AgentTeamView[];
  selection: SessionAgentTeamSelection | null;
  loaded: boolean;
  error: string;
}

function initialState(sessionId: string): TeamControlsState {
  return { sessionId, teams: [], selection: null, loaded: false, error: "" };
}

export function AgentTeamControls({
  onSelectSession,
  sessionId,
  profiles,
  mode,
  running,
  queuedPromptCount,
  interfaceStyle = "simple",
  disabled = false,
}: AgentTeamControlsProps) {
  const english = useLocale() === "en";
  const [state, setState] = useState<TeamControlsState>(() => initialState(sessionId));
  const [editorOpen, setEditorOpen] = useState(false);
  const [botsOpen, setBotsOpen] = useState(false);
  const [changing, setChanging] = useState(false);
  const currentSession = useRef(sessionId);
  currentSession.current = sessionId;
  const request = useRef(0);
  const operation = useRef(false);
  const mounted = useRef(true);
  const current = state.sessionId === sessionId ? state : initialState(sessionId);
  const selected = current.teams.find((team) => team.id === current.selection?.teamId);
  const enabled = current.selection?.enabled === true;
  const unavailable = agentTeamChoiceIssue(selected, profiles, mode);
  const controlDisabled = disabled || changing || !current.loaded;

  const refresh = useCallback(async () => {
    if (operation.current) return false;
    const target = sessionId;
    const revision = ++request.current;
    try {
      const [teams, selection] = await Promise.all([
        window.mingshen.listAgentTeams(target),
        window.mingshen.getSessionAgentTeam(target),
      ]);
      if (!mounted.current || currentSession.current !== target || request.current !== revision)
        return false;
      setState({ sessionId: target, teams, selection, loaded: true, error: "" });
      return true;
    } catch (cause) {
      if (!mounted.current || currentSession.current !== target || request.current !== revision)
        return false;
      setState((previous) => ({
        ...(previous.sessionId === target ? previous : initialState(target)),
        error: runtimeText(cause instanceof Error ? cause.message : String(cause)),
      }));
      return false;
    }
  }, [sessionId]);

  useEffect(() => {
    mounted.current = true;
    setEditorOpen(false);
    setBotsOpen(false);
    setChanging(false);
    operation.current = false;
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    const unsubscribe = window.mingshen.onRuntimeEvent((event) => {
      if (event.type === "session_updated" && event.session.id === sessionId) void refresh();
    });
    return () => {
      mounted.current = false;
      request.current += 1;
      window.removeEventListener("focus", onFocus);
      unsubscribe();
    };
  }, [refresh, sessionId]);

  useEffect(() => {
    if (disabled) setEditorOpen(false);
  }, [disabled]);

  const selectTeam = async (teamId: string | null, nextEnabled: boolean) => {
    if (operation.current || disabled) return;
    const target = sessionId;
    const revision = ++request.current;
    operation.current = true;
    setChanging(true);
    setState((previous) => ({ ...previous, error: "" }));
    try {
      const selection = await window.mingshen.setSessionAgentTeam({
        sessionId: target,
        teamId,
        enabled: nextEnabled,
      });
      if (mounted.current && currentSession.current === target && request.current === revision)
        setState((previous) => ({ ...previous, selection, error: "" }));
    } catch (cause) {
      if (mounted.current && currentSession.current === target && request.current === revision)
        setState((previous) => ({
          ...previous,
          error: runtimeText(cause instanceof Error ? cause.message : String(cause)),
        }));
      throw cause;
    } finally {
      if (currentSession.current === target && request.current === revision) {
        operation.current = false;
        if (mounted.current) setChanging(false);
      }
    }
  };

  const saveDefinition = async (input: AgentTeamSaveInput) => {
    if (operation.current)
      throw new Error(
        english ? "A team update is still pending." : "团队配置正在更新，请稍后重试。",
      );
    const target = sessionId;
    const revision = ++request.current;
    operation.current = true;
    setChanging(true);
    try {
      const saved = await window.mingshen.saveAgentTeam(input, target);
      if (mounted.current && currentSession.current === target && request.current === revision)
        setState((previous) => ({
          ...previous,
          teams: previous.teams.some((team) => team.id === saved.id)
            ? previous.teams.map((team) => (team.id === saved.id ? saved : team))
            : [...previous.teams, saved],
        }));
      return saved;
    } finally {
      if (currentSession.current === target && request.current === revision) {
        operation.current = false;
        if (mounted.current) setChanging(false);
      }
    }
  };
  const removeDefinition = async (teamId: string) => {
    if (operation.current)
      throw new Error(
        english ? "A team update is still pending." : "团队配置正在更新，请稍后重试。",
      );
    const target = sessionId;
    const revision = ++request.current;
    operation.current = true;
    setChanging(true);
    try {
      await window.mingshen.removeAgentTeam(teamId, target);
      if (mounted.current && currentSession.current === target && request.current === revision)
        setState((previous) => ({
          ...previous,
          teams: previous.teams.filter((team) => team.id !== teamId),
        }));
    } finally {
      if (currentSession.current === target && request.current === revision) {
        operation.current = false;
        if (mounted.current) setChanging(false);
      }
    }
  };
  const openEditor = () => {
    const target = sessionId;
    void refresh().then((loaded) => {
      if (loaded && mounted.current && currentSession.current === target) setEditorOpen(true);
    });
  };
  const sourceId = current.selection?.botSourceId;
  if (sourceId)
    return (
      <div className="agent-team-controls">
        <button
          type="button"
          className="btn btn--secondary"
          disabled={disabled}
          onClick={() => onSelectSession(sourceId)}
        >
          <Bot size={15} aria-hidden="true" />
          {english ? "Return to bot workspace" : "返回 Bot 所在工作区"}
        </button>
      </div>
    );
  const showError =
    current.error ||
    (enabled && unavailable
      ? selected
        ? teamDraftIssueText(unavailable, english)
        : english
          ? "The selected team was deleted. Choose another team or turn team mode off."
          : "已选团队被删除，请重选团队或关闭团队模式。"
      : "");

  return (
    <div
      className="agent-team-controls"
      data-testid="agent-team-controls"
      data-enabled={enabled}
      data-running={running}
      aria-busy={changing || (!current.loaded && !current.error)}
    >
      <label className="agent-team-controls__toggle">
        <input
          type="checkbox"
          role="switch"
          aria-checked={enabled}
          checked={enabled}
          disabled={controlDisabled}
          data-testid="agent-team-toggle"
          onChange={(event) => {
            if (event.target.checked && (!selected || unavailable)) {
              openEditor();
              return;
            }
            void selectTeam(current.selection?.teamId ?? null, event.target.checked).catch(
              () => undefined,
            );
          }}
        />
        <UsersRound size={15} aria-hidden="true" />
        <span>{english ? "Agent team" : "智能体团队"}</span>
      </label>
      {current.loaded && current.teams.length ? (
        <select
          className="agent-team-controls__select"
          aria-label={english ? "Team for this conversation" : "当前对话团队"}
          value={current.selection?.teamId ?? ""}
          disabled={controlDisabled}
          data-testid="agent-team-select"
          onChange={(event) =>
            void selectTeam(event.target.value || null, enabled).catch(() => undefined)
          }
        >
          <option value="" disabled={enabled}>
            {english ? "Select team" : "选择团队"}
          </option>
          {current.selection?.teamId && !selected ? (
            <option value={current.selection.teamId}>
              {english ? "Deleted team" : "已删除的团队"}
            </option>
          ) : null}
          {current.teams.map((team) => (
            <option value={team.id} key={team.id}>
              {team.name}
            </option>
          ))}
        </select>
      ) : (
        <span className="agent-team-controls__empty">
          {current.loaded
            ? english
              ? "No saved teams"
              : "未配置团队"
            : english
              ? "Loading teams…"
              : "正在读取团队…"}
        </span>
      )}
      {selected ? (
        <span
          className="agent-team-controls__count"
          title={selected.members.map((member) => member.role).join("、")}
        >
          {english ? `${selected.members.length} members` : `${selected.members.length} 名成员`}
        </span>
      ) : null}
      <button
        className="agent-team-controls__configure"
        type="button"
        data-testid="agent-team-open"
        aria-haspopup="dialog"
        aria-expanded={editorOpen}
        disabled={controlDisabled}
        onClick={openEditor}
      >
        <Pencil size={14} aria-hidden="true" />
        {english ? "Configure" : "配置"}
      </button>
      <button
        type="button"
        className="agent-team-controls__configure"
        data-testid="team-bots-open"
        aria-haspopup="dialog"
        aria-expanded={botsOpen}
        disabled={controlDisabled}
        onClick={() => setBotsOpen(true)}
      >
        <Bot size={14} aria-hidden="true" />
        {english ? "Bots" : "团队 Bot"}
      </button>
      {botsOpen && !disabled
        ? createPortal(
            <Suspense fallback={null}>
              <TeamBotPanel
                key={sessionId}
                sessionId={sessionId}
                profiles={profiles}
                mode={mode}
                onSelectSession={(id) => {
                  setBotsOpen(false);
                  onSelectSession(id);
                }}
                onClose={() => setBotsOpen(false)}
                onTeams={() => {
                  setBotsOpen(false);
                  openEditor();
                }}
              />
            </Suspense>,
            document.body,
          )
        : null}
      {current.error ? (
        <button
          className="icon-button"
          type="button"
          data-testid="agent-team-retry"
          disabled={changing || disabled}
          aria-label={english ? "Reload teams" : "重新读取团队"}
          title={english ? "Reload teams" : "重新读取团队"}
          onClick={() => void refresh()}
        >
          <RefreshCw size={14} aria-hidden="true" />
        </button>
      ) : null}
      {running || queuedPromptCount ? (
        <span className="agent-team-controls__notice" data-testid="agent-team-next-run">
          {running
            ? english
              ? "Changes apply to the next turn"
              : "更改用于下一轮"
            : english
              ? "Team changes require queued messages to be reconfirmed"
              : "团队更改后需重新确认队列"}
        </span>
      ) : null}
      {showError ? (
        <p className="agent-team-controls__error" role="alert" data-testid="agent-team-error">
          {showError}
        </p>
      ) : null}
      {editorOpen && current.loaded && !disabled
        ? createPortal(
            <AgentTeamEditor
              key={sessionId}
              sessionId={sessionId}
              teams={current.teams}
              profiles={profiles}
              mode={mode}
              selectedTeamId={current.selection?.teamId ?? null}
              enabled={enabled}
              running={running}
              queuedPromptCount={queuedPromptCount}
              interfaceStyle={interfaceStyle}
              onSave={saveDefinition}
              onUse={(team) => selectTeam(team.id, true)}
              onRemove={removeDefinition}
              onClose={() => setEditorOpen(false)}
            />,
            document.body,
          )
        : null}
    </div>
  );
}
