import type { AgentTeamSaveInput, AgentTeamView } from "../../../shared/agent-team";
import {
  MAX_AGENT_TEAM_DESCRIPTION_CHARS,
  MAX_AGENT_TEAM_MEMBER_ROLE_CHARS,
  MAX_AGENT_TEAM_MEMBER_RULES_CHARS,
  MAX_AGENT_TEAM_MEMBERS,
  MAX_AGENT_TEAM_NAME_CHARS,
  MAX_AGENT_TEAM_RULES_CHARS,
} from "../../../shared/agent-team";
import type { AgentMode, AgentProfileView } from "../../../shared/domain";
import { profileSupportsAgentMode } from "./agent-mode-ui";

export type TeamWorkspaceMode = Exclude<AgentMode, "chat">;
export type AgentTeamDraft = Omit<AgentTeamSaveInput, "members"> & {
  members: Array<{
    id: string;
    botId?: string;
    agentProfileId: string;
    role: string;
    rules: string;
  }>;
};

export type AgentTeamDraftIssue =
  | "name"
  | "description"
  | "rules"
  | "members"
  | "duplicate-profile"
  | "profile-unavailable"
  | "member-role"
  | "member-rules";

export function availableTeamProfiles(
  profiles: AgentProfileView[],
  mode: TeamWorkspaceMode,
): AgentProfileView[] {
  return profiles.filter((profile) => profile.enabled && profileSupportsAgentMode(profile, mode));
}

export function agentTeamDraft(team?: AgentTeamView): AgentTeamDraft {
  return team
    ? {
        id: team.id,
        expectedRevision: team.revision,
        ...(team.replyTo ? { replyTo: team.replyTo } : {}),
        name: team.name,
        description: team.description,
        rules: team.rules,
        members: team.members.map((member) => ({ ...member })),
      }
    : { name: "", description: "", rules: "", members: [] };
}

export function agentTeamDraftIssue(
  draft: AgentTeamDraft,
  profiles: AgentProfileView[],
  mode: TeamWorkspaceMode,
): AgentTeamDraftIssue | null {
  if (!draft.name.trim() || draft.name.trim().length > MAX_AGENT_TEAM_NAME_CHARS) return "name";
  if (draft.description.length > MAX_AGENT_TEAM_DESCRIPTION_CHARS) return "description";
  if (draft.rules.length > MAX_AGENT_TEAM_RULES_CHARS) return "rules";
  if (!draft.members.length || draft.members.length > MAX_AGENT_TEAM_MEMBERS) return "members";
  const allowed = new Set(availableTeamProfiles(profiles, mode).map((profile) => profile.id));
  const selected = new Set<string>();
  for (const member of draft.members) {
    const identity = member.botId ? "bot:" + member.botId : "profile:" + member.agentProfileId;
    if (selected.has(identity)) return "duplicate-profile";
    selected.add(identity);
    if (!allowed.has(member.agentProfileId)) return "profile-unavailable";
    if (!member.role.trim() || member.role.trim().length > MAX_AGENT_TEAM_MEMBER_ROLE_CHARS)
      return "member-role";
    if (member.rules.length > MAX_AGENT_TEAM_MEMBER_RULES_CHARS) return "member-rules";
  }
  return null;
}

export function agentTeamSaveInput(draft: AgentTeamDraft): AgentTeamSaveInput {
  return {
    ...(draft.id ? { id: draft.id } : {}),
    ...(draft.expectedRevision !== undefined ? { expectedRevision: draft.expectedRevision } : {}),
    name: draft.name.trim(),
    description: draft.description.trim(),
    rules: draft.rules.trim(),
    ...(draft.members.some((m) => m.botId) &&
    draft.replyTo &&
    (draft.replyTo === "mentions" || draft.members.some((m) => m.botId === draft.replyTo))
      ? { replyTo: draft.replyTo }
      : {}),
    members: draft.members.map((member) => ({
      ...member,
      role: member.role.trim(),
      rules: member.rules.trim(),
    })),
  };
}

export function agentTeamChoiceIssue(
  team: AgentTeamView | undefined,
  profiles: AgentProfileView[],
  mode: TeamWorkspaceMode,
): AgentTeamDraftIssue | null {
  return team ? agentTeamDraftIssue(agentTeamDraft(team), profiles, mode) : "members";
}
