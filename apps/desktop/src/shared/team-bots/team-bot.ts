export const BOT_NAME_MAX_LENGTH = 64;
export const BOT_MEMORY_MAX_LENGTH = 64_000;
export const BOT_SOUL_MAX_LENGTH = 8_000;
export const BOT_LIMIT = 100;

export interface BotNotifications {
  needsPermission: boolean;
  taskComplete: boolean;
  couldNotFinish: boolean;
}

export interface TeamBotDraft {
  name: string;
  agentProfileId: string;
  soul: string;
  memory: string;
  modelId: string | null;
  effort: string | null;
  paused: boolean;
  queueFollowups: boolean;
  taskWorktree: boolean;
  hostMcpServers: boolean;
  mcpServerIds: string[];
  skills: Array<{ name: string; instructions: string }>;
  notifications: BotNotifications;
  templateId: string | null;
  avatar: string;
  avatarColor?: string | undefined;
  folder: string;
  itemsStale: 3 | 5 | 7 | 14 | "never";
}

export function newTeamBot(agentProfileId: string): TeamBotDraft {
  return {
    name: "",
    agentProfileId,
    soul: "",
    memory: "",
    modelId: null,
    effort: null,
    paused: false,
    queueFollowups: false,
    taskWorktree: false,
    hostMcpServers: false,
    mcpServerIds: [],
    skills: [],
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    templateId: null,
    avatar: "🤖",
    folder: "",
    itemsStale: 5,
  };
}

export interface TeamBot extends TeamBotDraft {
  id: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface TeamBotSummary
  extends Pick<
    TeamBot,
    | "id"
    | "name"
    | "revision"
    | "agentProfileId"
    | "paused"
    | "folder"
    | "avatar"
    | "avatarColor"
    | "updatedAt"
  > {
  avatarThumbnail?: string | undefined;
  description: string;
  itemsStale?: TeamBot["itemsStale"];
  queueFollowups?: boolean;
}

export interface TeamBotSnapshot {
  id: string;
  revision: number;
  name: string;
  prompt: string;
  effort: string | null;
  hostMcpServers: boolean;
  mcpServerIds: string[];
  notifications: BotNotifications;
}

export interface BotSaveInput {
  id?: string;
  expectedRevision?: number;
  draft: TeamBotDraft;
}
