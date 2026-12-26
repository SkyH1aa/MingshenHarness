import type { AgentProfileRole } from "./domain";
import type { TeamBotSnapshot } from "./team-bots/team-bot";

export const MAX_AGENT_TEAMS = 40;
export const MAX_AGENT_TEAM_MEMBERS = 8;
export const MAX_AGENT_TEAM_NAME_CHARS = 80;
export const MAX_AGENT_TEAM_DESCRIPTION_CHARS = 500;
export const MAX_AGENT_TEAM_RULES_CHARS = 8_000;
export const MAX_AGENT_TEAM_MEMBER_ROLE_CHARS = 80;
export const MAX_AGENT_TEAM_MEMBER_RULES_CHARS = 4_000;

export interface AgentTeamMember {
  id: string;
  botId?: string;
  agentProfileId: string;
  role: string;
  rules: string;
}

export interface AgentTeamView {
  id: string;
  /** Present only on teams with workspace-owned bot identities. */
  botScope?: string;
  replyTo?: string;
  name: string;
  description: string;
  rules: string;
  members: AgentTeamMember[];
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface AgentTeamSaveInput {
  id?: string;
  replyTo?: string;
  expectedRevision?: number;
  name: string;
  description: string;
  rules: string;
  members: Array<Omit<AgentTeamMember, "id"> & { id?: string }>;
}

export interface SessionAgentTeamSelection {
  botSourceId?: string;
  sessionId: string;
  enabled: boolean;
  teamId: string | null;
  updatedAt: string | null;
}

export interface SessionAgentTeamSelectionInput {
  sessionId: string;
  enabled: boolean;
  teamId: string | null;
}

export interface AgentTeamMemberSnapshot extends AgentTeamMember {
  bot?: TeamBotSnapshot;
  profileName: string;
  profileRole: AgentProfileRole;
  modelId: string | null;
  readOnly: boolean;
}

export interface AgentTeamRunSnapshot {
  runId: string;
  sessionId: string;
  teamId: string;
  teamName: string;
  teamRevision: number;
  rules: string;
  members: AgentTeamMemberSnapshot[];
  startedAt: string;
}

export type AgentTeamMemberRunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface AgentTeamMemberRun {
  memberId: string;
  taskId: string;
  agentProfileId: string;
  childSessionId: string | null;
  childRunId: string | null;
  status: AgentTeamMemberRunStatus;
  startedAt: string | null;
  completedAt: string | null;
  error: string | null;
}

export interface AgentTeamRunRecord {
  snapshot: AgentTeamRunSnapshot;
  members: AgentTeamMemberRun[];
  dispatchedAt: string | null;
}
