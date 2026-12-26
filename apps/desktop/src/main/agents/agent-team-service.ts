import { randomUUID } from "node:crypto";
import {
  readSubagentModelOverride,
  resolveSubagentModel,
  SUBAGENT_MODEL_OVERRIDE_SETTING,
  supportsSubagentModel,
} from "../../shared/agent-profile-model";
import {
  type AgentTeamMember,
  type AgentTeamMemberRun,
  type AgentTeamMemberSnapshot,
  type AgentTeamRunRecord,
  type AgentTeamRunSnapshot,
  type AgentTeamSaveInput,
  type AgentTeamView,
  MAX_AGENT_TEAM_DESCRIPTION_CHARS,
  MAX_AGENT_TEAM_MEMBER_ROLE_CHARS,
  MAX_AGENT_TEAM_MEMBER_RULES_CHARS,
  MAX_AGENT_TEAM_MEMBERS,
  MAX_AGENT_TEAM_NAME_CHARS,
  MAX_AGENT_TEAM_RULES_CHARS,
  MAX_AGENT_TEAMS,
  type SessionAgentTeamSelection,
  type SessionAgentTeamSelectionInput,
} from "../../shared/agent-team";
import type { SessionView } from "../../shared/domain";
import { isTextModel } from "../../shared/model-capabilities";
import { RUNTIME_TERMINAL_STATUSES, type RuntimeRunView } from "../../shared/runtime";
import { addressedMembers } from "../../shared/team-bots/bot-group-mentions";
import type { RuntimeService } from "../runtime/runtime-service";
import type { Repository } from "../storage/repository";
import type {
  SqliteExecutionEvidenceStore,
  StoredTeamMemberBinding,
} from "../workbench/sqlite-execution-evidence-store";
import {
  botRecordKey,
  botScope,
  captureBot,
  TeamBotStore,
  validBotSnapshot,
} from "./team-bot-store";

export const AGENT_TEAMS_SETTING_KEY = "agentTeams.definitions";
export const agentTeamSessionKey = (sessionId: string) => `agentTeams.session.${sessionId}`;
export const agentTeamRunKey = (runId: string) => `agentTeams.run.${runId}`;
const AGENT_TEAM_MEMBER_STATUSES = new Set([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
]);
const AGENT_TEAM_MEMBER_UPDATE_KEYS = new Set([
  "childSessionId",
  "childRunId",
  "status",
  "startedAt",
  "completedAt",
  "error",
]);
const UNSETTLED_TEAM_MEMBER_BINDING_STATES = new Set(["intent", "dispatched", "child_started"]);

export interface RecoverTeamMemberBindingsInput {
  store: Pick<
    SqliteExecutionEvidenceStore,
    | "getTeamMemberBinding"
    | "listTeamMemberBindings"
    | "listUnsettledTeamMemberBindings"
    | "markTeamMemberBindingUnknown"
    | "transitionTeamMemberBinding"
  >;
  getRun: (runId: string) => RuntimeRunView | null;
  parentRunId?: string;
  cancellationRequested?: boolean;
  getPersistedResult?: (
    binding: StoredTeamMemberBinding,
  ) => { resultMessageId: string; output: string } | null;
  reason?: string;
  now?: () => Date;
}

export interface RecoverTeamMemberBindingsResult {
  examined: number;
  changed: number;
  settled: number;
  failed: number;
  cancelled: number;
  unknown: number;
  failures: Array<{ bindingId: string; message: string }>;
}

function resultRef(binding: StoredTeamMemberBinding): string | null {
  return binding.childRunId
    ? `child-run:${binding.childRunId}`
    : binding.childSessionId
      ? `child-session:${binding.childSessionId}`
      : null;
}

function readRuntime(
  getRun: RecoverTeamMemberBindingsInput["getRun"],
  runId: string | null,
): RuntimeRunView | null {
  if (!runId) return null;
  try {
    return getRun(runId);
  } catch {
    return null;
  }
}

/**
 * Reconciles durable team dispatch bindings without replay. An unresolved
 * dispatch remains terminal unknown and therefore cannot be dispatched again.
 */
export function recoverTeamMemberBindings(
  input: RecoverTeamMemberBindingsInput,
): RecoverTeamMemberBindingsResult {
  const bindings = input.parentRunId
    ? input.store.listTeamMemberBindings(input.parentRunId)
    : input.store.listUnsettledTeamMemberBindings();
  const now = (input.now ?? (() => new Date()))();
  const updatedAt = now.toISOString();
  const reason = (
    input.reason?.trim() ||
    "Application restarted before the team member binding reached a durable terminal result."
  ).slice(0, 4_000);
  const result: RecoverTeamMemberBindingsResult = {
    examined: 0,
    changed: 0,
    settled: 0,
    failed: 0,
    cancelled: 0,
    unknown: 0,
    failures: [],
  };

  for (const binding of bindings) {
    if (!UNSETTLED_TEAM_MEMBER_BINDING_STATES.has(binding.state)) continue;
    result.examined += 1;
    try {
      if (input.cancellationRequested) {
        input.store.transitionTeamMemberBinding({
          id: binding.id,
          expectedVersion: binding.stateVersion,
          state: "cancelled",
          updatedAt,
          result: {
            outcome: "cancelled",
            resultRef: resultRef(binding),
            reason,
          },
        });
        result.changed += 1;
        result.cancelled += 1;
        continue;
      }

      if (binding.state === "intent") {
        input.store.transitionTeamMemberBinding({
          id: binding.id,
          expectedVersion: binding.stateVersion,
          state: "failed",
          updatedAt,
          result: {
            outcome: "failed",
            resultRef: null,
            error: reason,
          },
        });
        result.changed += 1;
        result.failed += 1;
        continue;
      }

      if (binding.state === "dispatched") {
        input.store.markTeamMemberBindingUnknown({
          id: binding.id,
          expectedVersion: binding.stateVersion,
          updatedAt,
          reason,
        });
        result.changed += 1;
        result.unknown += 1;
        continue;
      }

      const child = readRuntime(input.getRun, binding.childRunId);
      const childMatches =
        child !== null &&
        child.runId === binding.childRunId &&
        child.sessionId === binding.childSessionId;
      let persistedResult: { resultMessageId: string; output: string } | null = null;
      if (childMatches && child.status === "completed" && input.getPersistedResult) {
        try {
          persistedResult = input.getPersistedResult(binding);
        } catch {
          persistedResult = null;
        }
      }
      if (childMatches && child.status === "completed" && persistedResult) {
        input.store.transitionTeamMemberBinding({
          id: binding.id,
          expectedVersion: binding.stateVersion,
          state: "settled",
          updatedAt,
          resultMessageId: persistedResult.resultMessageId,
          result: {
            outcome: "completed",
            resultRef: resultRef(binding),
          },
        });
        result.changed += 1;
        result.settled += 1;
        continue;
      }
      if (childMatches && (child.status === "failed" || child.status === "blocked_policy")) {
        input.store.transitionTeamMemberBinding({
          id: binding.id,
          expectedVersion: binding.stateVersion,
          state: "failed",
          updatedAt,
          result: {
            outcome: "failed",
            resultRef: resultRef(binding),
            error: (child.terminalReason ?? reason).slice(0, 4_000),
          },
        });
        result.changed += 1;
        result.failed += 1;
        continue;
      }

      input.store.markTeamMemberBindingUnknown({
        id: binding.id,
        expectedVersion: binding.stateVersion,
        updatedAt,
        reason: !childMatches
          ? `${reason} The child runtime identity is missing or does not match.`
          : child.status === "completed"
            ? `${reason} The child runtime completed without a durable final result.`
            : `${reason} The child runtime ended as ${child.status} without a conclusive result.`,
      });
      result.changed += 1;
      result.unknown += 1;
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        ["version_conflict", "transition_invalid"].includes(String(error.code))
      ) {
        const current = input.store.getTeamMemberBinding(binding.id);
        if (current && UNSETTLED_TEAM_MEMBER_BINDING_STATES.has(current.state))
          result.failures.push({
            bindingId: binding.id,
            message: error instanceof Error ? error.message : String(error),
          });
        continue;
      }
      result.failures.push({
        bindingId: binding.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return result;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function boundedText(value: unknown, name: string, maximum: number, required = false): string {
  if (typeof value !== "string" || value.includes("\0"))
    throw new Error(`AGENT_TEAM_INVALID: ${name} must be text without null characters.`);
  const text = value.trim();
  if ((required && !text) || text.length > maximum)
    throw new Error(
      `AGENT_TEAM_INVALID: ${name} must contain ${required ? "1" : "0"}-${maximum} characters.`,
    );
  return text;
}

function id(value: unknown): string {
  return boundedText(value, "ID", 160, true);
}

function validStoredText(value: unknown, maximum: number, required = false): value is string {
  return (
    typeof value === "string" &&
    !value.includes("\0") &&
    value.length <= maximum &&
    (!required || value.trim().length > 0)
  );
}

function validMemberUpdate(
  update: unknown,
): Partial<Omit<AgentTeamMemberRun, "memberId" | "taskId" | "agentProfileId">> {
  const source = record(update);
  if (!source || Object.keys(source).some((key) => !AGENT_TEAM_MEMBER_UPDATE_KEYS.has(key)))
    throw new Error(
      "AGENT_TEAM_MEMBER_UPDATE_INVALID: Team member updates cannot change durable identities.",
    );
  const normalized: Partial<Omit<AgentTeamMemberRun, "memberId" | "taskId" | "agentProfileId">> =
    {};
  if (Object.hasOwn(source, "status")) {
    if (typeof source.status !== "string" || !AGENT_TEAM_MEMBER_STATUSES.has(source.status))
      throw new Error("AGENT_TEAM_MEMBER_UPDATE_INVALID: Team member status is invalid.");
    normalized.status = source.status as AgentTeamMemberRun["status"];
  }
  for (const [key, maximum, required] of [
    ["childSessionId", 160, true],
    ["childRunId", 160, true],
    ["startedAt", 80, true],
    ["completedAt", 80, true],
    ["error", 4_000, false],
  ] as const) {
    if (!Object.hasOwn(source, key)) continue;
    const value = source[key];
    if (value !== null && !validStoredText(value, maximum, required))
      throw new Error(`AGENT_TEAM_MEMBER_UPDATE_INVALID: Team member ${key} is invalid.`);
    normalized[key] = value as string | null;
  }
  return normalized;
}

function storedTeams(repository: Pick<Repository, "getSetting">): AgentTeamView[] {
  const value = repository.getSetting(AGENT_TEAMS_SETTING_KEY);
  if (value === null || value === undefined) {
    if ((repository as Partial<Repository>).hasSetting?.(AGENT_TEAMS_SETTING_KEY))
      throw new Error(
        "AGENT_TEAM_STORE_INVALID: Team settings are damaged; existing data was not changed.",
      );
    return [];
  }
  if (!Array.isArray(value) || value.length > MAX_AGENT_TEAMS)
    throw new Error(
      "AGENT_TEAM_STORE_INVALID: Team settings are damaged; existing data was not changed.",
    );
  const teamIds = new Set<string>();
  return value.map((entry) => {
    const item = record(entry);
    if (
      !item ||
      !validStoredText(item.id, 160, true) ||
      !validStoredText(item.name, MAX_AGENT_TEAM_NAME_CHARS, true) ||
      !validStoredText(item.description, MAX_AGENT_TEAM_DESCRIPTION_CHARS) ||
      !validStoredText(item.rules, MAX_AGENT_TEAM_RULES_CHARS) ||
      teamIds.has(item.id) ||
      !Number.isSafeInteger(item.revision) ||
      Number(item.revision) < 1 ||
      typeof item.createdAt !== "string" ||
      typeof item.updatedAt !== "string" ||
      !Array.isArray(item.members) ||
      item.members.length < 1 ||
      item.members.length > MAX_AGENT_TEAM_MEMBERS ||
      item.members.some((member) => {
        const source = record(member);
        return (
          !source ||
          !validStoredText(source.id, 160, true) ||
          (source.botId !== undefined && !validStoredText(source.botId, 160, true)) ||
          !validStoredText(source.agentProfileId, 160, true) ||
          !validStoredText(source.role, MAX_AGENT_TEAM_MEMBER_ROLE_CHARS, true) ||
          !validStoredText(source.rules, MAX_AGENT_TEAM_MEMBER_RULES_CHARS)
        );
      })
    )
      throw new Error(
        "AGENT_TEAM_STORE_INVALID: Team settings are damaged; existing data was not changed.",
      );
    const members = item.members.map((member) => record(member) as Record<string, unknown>);
    if (
      item.botScope !== undefined &&
      (typeof item.botScope !== "string" || !/^[0-9a-f]{64}$/.test(item.botScope))
    )
      throw new Error("AGENT_TEAM_STORE_INVALID: Invalid bot workspace.");
    if (
      item.replyTo !== undefined &&
      (!members.some((member) => member.botId) ||
        typeof item.replyTo !== "string" ||
        (item.replyTo !== "mentions" && !members.some((member) => member.botId === item.replyTo)))
    )
      throw new Error("AGENT_TEAM_STORE_INVALID: Reply target missing.");
    const memberIds = new Set(members.map((member) => member.id as string));
    const profileIds = new Set(
      members.map((member) =>
        member.botId ? "bot:" + member.botId : "profile:" + member.agentProfileId,
      ),
    );
    if (memberIds.size !== members.length || profileIds.size !== members.length)
      throw new Error(
        "AGENT_TEAM_STORE_INVALID: Team settings are damaged; existing data was not changed.",
      );
    teamIds.add(item.id);
    return structuredClone(entry) as AgentTeamView;
  });
}

/** A queue binds the selected definition revision, not a mutable team name. */
export function agentTeamConfigurationSignature(
  repository: Pick<Repository, "getSetting">,
  sessionId: string,
): string {
  const selection = record(repository.getSetting(agentTeamSessionKey(sessionId)));
  if (
    !selection &&
    (repository as Partial<Repository>).hasSetting?.(agentTeamSessionKey(sessionId))
  )
    return "invalid-team-selection";
  if (selection?.enabled !== true) return "";
  if (typeof selection.teamId !== "string" || !selection.teamId) return "invalid-enabled-team";
  try {
    const team = storedTeams(repository).find((item) => item.id === selection.teamId);
    const bots = team?.members.flatMap((member) =>
      member.botId
        ? [
            [
              member.botId,
              record(repository.getSetting(botRecordKey(member.botId)))?.revision ?? "missing",
            ],
          ]
        : [],
    );
    return JSON.stringify({
      teamId: selection.teamId,
      revision: team?.revision ?? "missing",
      ...(bots?.length ? { bots } : {}),
    });
  } catch {
    return JSON.stringify({ teamId: selection.teamId, revision: "invalid" });
  }
}

interface CapturedTeamConfiguration {
  sessionId: string;
  team: AgentTeamView;
  members: Array<{ snapshot: AgentTeamMemberSnapshot; providerId: string }>;
}

export class AgentTeamService {
  readonly bots: TeamBotStore;
  private readonly capturedConfigurations = new WeakMap<AgentTeamView, CapturedTeamConfiguration>();
  private readonly addressed = new WeakSet<AgentTeamView>();

  hasBotAddress(team: AgentTeamView) {
    return this.addressed.has(team);
  }

  constructor(
    private readonly repository: Repository,
    private readonly runtime?: Pick<RuntimeService, "getRun">,
  ) {
    this.bots = new TeamBotStore(repository);
  }

  list(context?: SessionView | null): AgentTeamView[] {
    const teams = storedTeams(this.repository);
    return context === undefined ? teams : teams.filter((team) => this.visible(team, context));
  }

  private visible(team: AgentTeamView, context: SessionView | null) {
    if (!team.members.some((member) => member.botId)) return true;
    if (!context || context.agentMode === "chat" || context.archived || context.parentSessionId)
      return false;
    if (team.botScope) return team.botScope === botScope(context);
    // Older bot drafts can be opened only where every referenced identity is owned.
    const owned = new Set(this.bots.list(context).map((bot) => bot.id));
    return team.members.every((member) => !member.botId || owned.has(member.botId));
  }

  save(input: AgentTeamSaveInput, context?: SessionView | null): AgentTeamView {
    const teams = this.list();
    const teamId = input.id === undefined ? randomUUID() : id(input.id);
    const current = teams.find((team) => team.id === teamId);
    if (current && !this.visible(current, context ?? null)) throw new Error("BOT_SCOPE");
    if (input.id && !current) throw new Error("AGENT_TEAM_NOT_FOUND: The team no longer exists.");
    if (
      input.expectedRevision !== undefined &&
      (!Number.isSafeInteger(input.expectedRevision) ||
        !current ||
        current.revision !== input.expectedRevision)
    )
      throw new Error(
        "AGENT_TEAM_REVISION_CONFLICT: The team has changed. Reopen the editor before saving.",
      );
    if (!current && teams.length >= MAX_AGENT_TEAMS)
      throw new Error(`AGENT_TEAM_LIMIT: At most ${MAX_AGENT_TEAMS} teams can be saved.`);
    const name = boundedText(input.name, "Team name", MAX_AGENT_TEAM_NAME_CHARS, true);
    const description = boundedText(
      input.description,
      "Description",
      MAX_AGENT_TEAM_DESCRIPTION_CHARS,
    );
    const rules = boundedText(input.rules, "Team rules", MAX_AGENT_TEAM_RULES_CHARS);
    if (
      !Array.isArray(input.members) ||
      input.members.length < 1 ||
      input.members.length > MAX_AGENT_TEAM_MEMBERS
    )
      throw new Error(`AGENT_TEAM_INVALID: A team needs 1-${MAX_AGENT_TEAM_MEMBERS} members.`);
    const memberIds = new Set<string>();
    const profileIds = new Set<string>();
    const members: AgentTeamMember[] = input.members.map((member) => {
      const memberId = member.id === undefined ? randomUUID() : id(member.id);
      const agentProfileId = id(member.agentProfileId);
      const botId = member.botId === undefined ? undefined : id(member.botId);
      if (botId && (!context || this.bots.get(context, botId).agentProfileId !== agentProfileId))
        throw new Error("BOT_PROFILE_UNAVAILABLE: Check the workspace and the linked profile.");
      const identity = botId ? "bot:" + botId : "profile:" + agentProfileId;
      if (memberIds.has(memberId) || profileIds.has(identity))
        throw new Error("AGENT_TEAM_INVALID: Team members and Agent profiles must be distinct.");
      memberIds.add(memberId);
      profileIds.add(identity);
      const profile = this.repository.getAgentProfile(agentProfileId);
      if (!profile?.enabled)
        throw new Error(
          `AGENT_TEAM_PROFILE_UNAVAILABLE: Agent ${agentProfileId} is disabled or missing.`,
        );
      return {
        id: memberId,
        ...(botId ? { botId } : {}),
        agentProfileId,
        role: boundedText(member.role, "Member role", MAX_AGENT_TEAM_MEMBER_ROLE_CHARS, true),
        rules: boundedText(member.rules, "Member rules", MAX_AGENT_TEAM_MEMBER_RULES_CHARS),
      };
    });
    if (
      input.replyTo !== undefined &&
      (!members.some((member) => member.botId) ||
        (input.replyTo !== "mentions" && !members.some((member) => member.botId === input.replyTo)))
    )
      throw new Error("BOT_DEFAULT_RECIPIENT_MISSING");
    if (
      current &&
      current.replyTo === input.replyTo &&
      current.name === name &&
      current.description === description &&
      current.rules === rules &&
      current.members.length === members.length &&
      members.every((member, index) => {
        const previous = current.members[index];
        return (
          previous?.id === member.id &&
          previous.botId === member.botId &&
          previous.agentProfileId === member.agentProfileId &&
          previous.role === member.role &&
          previous.rules === member.rules
        );
      })
    )
      return current;
    const now = new Date().toISOString();
    const saved: AgentTeamView = {
      id: teamId,
      ...(context && members.some((member) => member.botId) ? { botScope: botScope(context) } : {}),
      ...(input.replyTo ? { replyTo: input.replyTo } : {}),
      name,
      description,
      rules,
      members,
      revision: (current?.revision ?? 0) + 1,
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
    };
    this.repository.setSetting(
      AGENT_TEAMS_SETTING_KEY,
      current ? teams.map((team) => (team.id === teamId ? saved : team)) : [...teams, saved],
    );
    return structuredClone(saved);
  }

  remove(teamId: string, context?: SessionView | null): void {
    const normalized = id(teamId);
    const teams = this.list();
    const current = teams.find((team) => team.id === normalized);
    if (current && !this.visible(current, context ?? null)) throw new Error("BOT_SCOPE");
    if (!teams.some((team) => team.id === normalized))
      throw new Error("AGENT_TEAM_NOT_FOUND: The team no longer exists.");
    this.repository.setSetting(
      AGENT_TEAMS_SETTING_KEY,
      teams.filter((team) => team.id !== normalized),
    );
  }

  getSessionSelection(sessionId: string): SessionAgentTeamSelection {
    const normalizedSessionId = id(sessionId);
    const session = this.repository.getSession(normalizedSessionId);
    if (!session) throw new Error("AGENT_TEAM_SESSION_MISSING: Session was not found.");
    const botSourceId = this.bots.sourceForSeat(session);
    if (botSourceId)
      return {
        sessionId: normalizedSessionId,
        enabled: false,
        teamId: null,
        updatedAt: null,
        botSourceId,
      };
    const stored = this.repository.getSetting(agentTeamSessionKey(normalizedSessionId));
    if (stored === null || stored === undefined) {
      if (this.repository.hasSetting?.(agentTeamSessionKey(normalizedSessionId)))
        throw new Error(
          "AGENT_TEAM_SELECTION_INVALID: Team selection is damaged; no team was started.",
        );
      return { sessionId: normalizedSessionId, enabled: false, teamId: null, updatedAt: null };
    }
    const value = record(stored);
    if (
      !value ||
      typeof value.enabled !== "boolean" ||
      !(value.teamId === null || validStoredText(value.teamId, 160, true)) ||
      !validStoredText(value.updatedAt, 80, true)
    )
      throw new Error(
        "AGENT_TEAM_SELECTION_INVALID: Team selection is damaged; no team was started.",
      );
    return {
      sessionId: normalizedSessionId,
      enabled: value.enabled,
      teamId: value.teamId as string | null,
      updatedAt: value.updatedAt,
    };
  }

  captureSessionConfiguration(sessionId: string, text = ""): AgentTeamView | null {
    const session = this.repository.getSession(sessionId);
    if (!session) throw new Error("AGENT_TEAM_SESSION_MISSING: Session was not found.");
    if (session.parentSessionId || session.agentMode === "chat") return null;
    const selection = this.getSessionSelection(sessionId);
    if (!selection.enabled) return null;
    this.assertSession(session);
    const team = this.list().find((item) => item.id === selection.teamId);
    if (!team)
      throw new Error(
        "AGENT_TEAM_NOT_FOUND: The selected team was removed. Select another team or disable teams.",
      );
    if (team.members.some((member) => member.botId)) {
      const names = team.members.flatMap((member) =>
        member.botId ? [{ id: member.id, name: this.bots.get(session, member.botId).name }] : [],
      );
      const ids = text.includes("@")
        ? addressedMembers(
            text,
            names,
            team.members.map((m) => m.id),
            (name) =>
              this.repository
                .listAgentProfiles()
                .some(
                  (profile) =>
                    profile.enabled &&
                    (!profile.applicableModes?.length ||
                      profile.applicableModes.includes(
                        session.agentMode === "work" ? "work" : "code",
                      )) &&
                    [profile.id, profile.name].some(
                      (key) => key.toLowerCase() === name.toLowerCase(),
                    ),
                ),
          )
        : [];
      if (ids.length) {
        this.addressed.add(team);
        team.members = team.members.filter((m) => ids.includes(m.id));
      } else if (team.replyTo === "mentions") return null;
      else if (team.replyTo) team.members = team.members.filter((m) => m.botId === team.replyTo);
    }
    const resolved = this.resolveMembers(team, session);
    this.capturedConfigurations.set(team, {
      sessionId: session.id,
      team: structuredClone(team),
      members: team.members.map((member, index) => {
        const resolvedMember = resolved[index];
        if (!resolvedMember)
          throw new Error("AGENT_TEAM_PROFILE_UNAVAILABLE: Team profile disappeared.");
        const { profile, modelId, providerId, bot } = resolvedMember;
        return {
          snapshot: {
            ...member,
            ...(bot ? { bot: captureBot(bot) } : {}),
            profileName: profile.name,
            profileRole: profile.role,
            modelId,
            readOnly: profile.readOnly,
          },
          providerId,
        };
      }),
    });
    return team;
  }

  setSessionSelection(input: SessionAgentTeamSelectionInput): SessionAgentTeamSelection {
    const sessionId = id(input.sessionId);
    const session = this.repository.getSession(sessionId);
    if (!session) throw new Error("AGENT_TEAM_SESSION_MISSING: Session was not found.");
    if (typeof input.enabled !== "boolean")
      throw new Error("AGENT_TEAM_INVALID: enabled must be boolean.");
    const teamId = input.teamId === null ? null : id(input.teamId);
    if (input.enabled) {
      this.assertSession(session);
      const team = this.list().find((item) => item.id === teamId);
      if (!team)
        throw new Error("AGENT_TEAM_NOT_FOUND: Choose an existing team before enabling it.");
      this.resolveMembers(team, session);
    }
    const selection = {
      sessionId,
      enabled: input.enabled,
      teamId,
      updatedAt: new Date().toISOString(),
    };
    this.repository.setSetting(agentTeamSessionKey(sessionId), selection);
    return selection;
  }

  prepareRun(
    session: SessionView,
    runId: string,
    capturedTeam?: AgentTeamView | null,
  ): AgentTeamRunRecord | null {
    if (session.parentSessionId || session.agentMode === "chat") return null;
    const normalizedRunId = id(runId);
    const team =
      capturedTeam === undefined ? this.captureSessionConfiguration(session.id) : capturedTeam;
    if (!team) return null;
    const captured = this.capturedConfigurations.get(team);
    if (!captured || captured.sessionId !== session.id)
      throw new Error(
        "AGENT_TEAM_CAPTURE_INVALID: Team configuration was not captured for this session.",
      );
    const existing = this.getRunRecord(normalizedRunId);
    if (existing) {
      if (existing.snapshot.sessionId !== session.id)
        throw new Error("AGENT_TEAM_RUN_CONFLICT: This run is already bound to another session.");
      return existing;
    }
    this.assertSession(session);
    for (const member of captured.members) {
      if (member.snapshot.bot)
        this.bots.assertMember(session.id, member.snapshot.bot, member.snapshot.agentProfileId);
      const model = member.snapshot.modelId
        ? this.repository.getModel(member.snapshot.modelId)
        : null;
      if (
        !model?.enabled ||
        !isTextModel(model) ||
        model.providerId !== member.providerId ||
        !this.repository.getProvider(member.providerId)
      )
        throw new Error(
          `AGENT_TEAM_MODEL_UNAVAILABLE: The captured model for ${member.snapshot.role} is no longer available. Start a new turn after choosing an enabled text model.`,
        );
    }
    const snapshot: AgentTeamRunSnapshot = {
      runId: normalizedRunId,
      sessionId: session.id,
      teamId: captured.team.id,
      teamName: captured.team.name,
      teamRevision: captured.team.revision,
      rules: captured.team.rules,
      startedAt: new Date().toISOString(),
      members: captured.members.map((member) => ({ ...member.snapshot })),
    };
    const run: AgentTeamRunRecord = {
      snapshot,
      dispatchedAt: null,
      members: snapshot.members.map((member) => ({
        memberId: member.id,
        taskId: `team:${normalizedRunId}:${member.id}`,
        agentProfileId: member.agentProfileId,
        childSessionId: null,
        childRunId: null,
        status: "queued",
        startedAt: null,
        completedAt: null,
        error: null,
      })),
    };
    this.repository.setSetting(agentTeamRunKey(normalizedRunId), run);
    return structuredClone(run);
  }

  getRunRecord(runId: string): AgentTeamRunRecord | null {
    const normalizedRunId = id(runId);
    const stored = this.repository.getSetting(agentTeamRunKey(normalizedRunId));
    if (stored === null || stored === undefined) {
      if (this.repository.hasSetting?.(agentTeamRunKey(normalizedRunId)))
        throw new Error(
          "AGENT_TEAM_RUN_INVALID: Team run metadata is damaged; it will not be replayed.",
        );
      return null;
    }
    const value = record(stored);
    const snapshot = record(value?.snapshot);
    if (
      !value ||
      !snapshot ||
      snapshot.runId !== normalizedRunId ||
      !validStoredText(snapshot.sessionId, 160, true) ||
      !Array.isArray(snapshot.members) ||
      snapshot.members.length < 1 ||
      snapshot.members.length > MAX_AGENT_TEAM_MEMBERS ||
      !validStoredText(snapshot.teamId, 160, true) ||
      !validStoredText(snapshot.teamName, MAX_AGENT_TEAM_NAME_CHARS, true) ||
      !validStoredText(snapshot.rules, MAX_AGENT_TEAM_RULES_CHARS) ||
      !Number.isSafeInteger(snapshot.teamRevision) ||
      Number(snapshot.teamRevision) < 1 ||
      !validStoredText(snapshot.startedAt, 80, true) ||
      !(value.dispatchedAt === null || validStoredText(value.dispatchedAt, 80, true)) ||
      !Array.isArray(value.members) ||
      value.members.length !== snapshot.members.length ||
      snapshot.members.some((member) => {
        const entry = record(member);
        return (
          !entry ||
          !validStoredText(entry.id, 160, true) ||
          !validBotSnapshot(entry.botId, entry.bot) ||
          !validStoredText(entry.agentProfileId, 160, true) ||
          !validStoredText(entry.role, MAX_AGENT_TEAM_MEMBER_ROLE_CHARS, true) ||
          !validStoredText(entry.rules, MAX_AGENT_TEAM_MEMBER_RULES_CHARS) ||
          typeof entry.profileName !== "string" ||
          !["primary", "plan", "subagent", "all"].includes(String(entry.profileRole)) ||
          typeof entry.readOnly !== "boolean" ||
          !(entry.modelId === null || typeof entry.modelId === "string")
        );
      }) ||
      value.members.some((member) => {
        const entry = record(member);
        return (
          !entry ||
          !validStoredText(entry.memberId, 160, true) ||
          !validStoredText(entry.taskId, 400, true) ||
          !validStoredText(entry.agentProfileId, 160, true) ||
          !["queued", "running", "completed", "failed", "cancelled"].includes(
            String(entry.status),
          ) ||
          ["childSessionId", "childRunId", "startedAt", "completedAt", "error"].some(
            (key) => entry[key] !== null && typeof entry[key] !== "string",
          )
        );
      })
    )
      throw new Error(
        "AGENT_TEAM_RUN_INVALID: Team run metadata is damaged; it will not be replayed.",
      );
    const run = structuredClone(stored) as AgentTeamRunRecord;
    const snapshotIds = new Set(run.snapshot.members.map((member) => member.id));
    const profileIds = new Set(
      run.snapshot.members.map((member) =>
        member.botId ? "bot:" + member.botId : "profile:" + member.agentProfileId,
      ),
    );
    const memberIds = new Set(run.members.map((member) => member.memberId));
    const taskIds = new Set(run.members.map((member) => member.taskId));
    if (
      snapshotIds.size !== run.members.length ||
      profileIds.size !== run.members.length ||
      memberIds.size !== run.members.length ||
      taskIds.size !== run.members.length ||
      run.members.some(
        (member) =>
          !run.snapshot.members.some(
            (snapshotMember) =>
              snapshotMember.id === member.memberId &&
              snapshotMember.agentProfileId === member.agentProfileId,
          ),
      )
    )
      throw new Error(
        "AGENT_TEAM_RUN_INVALID: Team member identities are damaged; they will not be replayed.",
      );
    if (this.runtime) {
      let changed = false;
      const actual = (id: string) => {
        try {
          return this.runtime?.getRun(id) ?? null;
        } catch {
          return null;
        }
      };
      const parent = actual(normalizedRunId);
      for (const member of run.members) {
        if (member.status !== "running" && member.status !== "queued") continue;
        const child = member.childRunId ? actual(member.childRunId) : null;
        const terminal =
          child && RUNTIME_TERMINAL_STATUSES.has(child.status)
            ? child
            : parent && RUNTIME_TERMINAL_STATUSES.has(parent.status)
              ? parent
              : null;
        if (!terminal) continue;
        member.status =
          terminal.status === "interrupted"
            ? "cancelled"
            : child === terminal && terminal.status === "completed"
              ? "completed"
              : "failed";
        member.completedAt = terminal.completedAt ?? terminal.updatedAt;
        member.error =
          member.status === "completed"
            ? null
            : (terminal.terminalReason ??
              "The saved runtime ended before this member completed. Team dispatch was not replayed.");
        changed = true;
      }
      if (changed) this.repository.setSetting(agentTeamRunKey(normalizedRunId), run);
    }
    return run;
  }

  getRunRecords(runIds: readonly string[]): AgentTeamRunRecord[] {
    if (runIds.length > 200)
      throw new Error("AGENT_TEAM_QUERY_LIMIT: At most 200 runs can be queried.");
    return [...new Set(runIds.map((runId) => id(runId)))].flatMap((runId) => {
      const run = this.getRunRecord(runId);
      return run ? [run] : [];
    });
  }

  claimDispatch(runId: string): void {
    const normalizedRunId = id(runId);
    const run = this.getRunRecord(normalizedRunId);
    if (!run) throw new Error("AGENT_TEAM_RUN_MISSING: The team run was not prepared.");
    if (
      run.dispatchedAt ||
      run.members.some(
        (member) => member.status !== "queued" || member.childSessionId || member.childRunId,
      )
    )
      throw new Error(
        "AGENT_TEAM_DISPATCH_ALREADY_CLAIMED: Team dispatch is never replayed. Inspect the saved run and start a new turn if needed.",
      );
    run.dispatchedAt = new Date().toISOString();
    this.repository.setSetting(agentTeamRunKey(normalizedRunId), run);
  }

  updateMember(
    runId: string,
    memberId: string,
    update: Partial<Omit<AgentTeamMemberRun, "memberId" | "taskId" | "agentProfileId">>,
  ): void {
    const normalizedRunId = id(runId);
    const normalizedMemberId = id(memberId);
    const normalizedUpdate = validMemberUpdate(update);
    const run = this.getRunRecord(normalizedRunId);
    const member = run?.members.find((entry) => entry.memberId === normalizedMemberId);
    if (!run || !member)
      throw new Error("AGENT_TEAM_MEMBER_MISSING: Team run member was not found.");
    Object.assign(member, normalizedUpdate);
    this.repository.setSetting(agentTeamRunKey(normalizedRunId), run);
  }

  private assertSession(session: SessionView): void {
    if (this.bots.seat(session))
      throw new Error("BOT_SEAT: A bot conversation cannot launch another team.");
    if (session.archived)
      throw new Error(
        "AGENT_TEAM_SESSION_ARCHIVED: Restore the conversation before enabling a team.",
      );
    if (session.parentSessionId || session.agentMode === "chat")
      throw new Error(
        "AGENT_TEAM_MODE_UNSUPPORTED: Teams are available in Code/Work primary conversations only.",
      );
    if (this.repository.getSetting("subagents.maxConcurrent") === 0)
      throw new Error("SUBAGENTS_DISABLED: Enable Agent concurrency before starting a team.");
  }

  private resolveMembers(team: AgentTeamView, session: SessionView) {
    const mode = session.agentMode === "work" ? "work" : "code";
    const override = readSubagentModelOverride(
      this.repository.getSetting(SUBAGENT_MODEL_OVERRIDE_SETTING),
    );
    return team.members.map((member) => {
      const bot = member.botId ? this.bots.get(session, member.botId) : null;
      if (bot && bot.agentProfileId !== member.agentProfileId)
        throw new Error("BOT_PROFILE_CHANGED: Update the team member.");
      const profile = this.repository.getAgentProfile(member.agentProfileId);
      if (
        !profile?.enabled ||
        (profile.applicableModes?.length && !profile.applicableModes.includes(mode))
      )
        throw new Error(
          `AGENT_TEAM_PROFILE_UNAVAILABLE: ${member.role} is disabled, missing, or incompatible with ${mode}.`,
        );
      const resolved = supportsSubagentModel(profile.role)
        ? resolveSubagentModel(profile.role, profile.modelId, session.modelId, override)
        : { modelId: profile.modelId ?? session.modelId, source: "profile" as const };
      const modelId = bot?.modelId ?? resolved.modelId;
      const model = modelId ? this.repository.getModel(modelId) : null;
      if (bot?.effort && !model?.reasoningLevels.includes(bot.effort))
        throw new Error("BOT_EFFORT_UNAVAILABLE");
      if (!model?.enabled || !isTextModel(model) || !this.repository.getProvider(model.providerId))
        throw new Error(
          resolved.source === "global"
            ? "AGENT_TEAM_MODEL_UNAVAILABLE: The global SubAgent model is unavailable. Choose an enabled text model in settings."
            : `AGENT_TEAM_MODEL_UNAVAILABLE: ${member.role} needs an enabled text model.`,
        );
      return { profile, modelId: model.id, providerId: model.providerId, bot };
    });
  }
}
