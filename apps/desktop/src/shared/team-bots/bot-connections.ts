export const DIRECT_PROVIDERS = [
  "telegram",
  "slack",
  "discord",
  "github",
  "linear",
  "feishu",
  "lark",
  "google",
  "calendar",
] as const;
export type DirectProvider = (typeof DIRECT_PROVIDERS)[number];
export interface BotConnection {
  id: string;
  botId: string;
  provider: DirectProvider;
  label: string;
  revision: number;
  state: "ready" | "paused" | "reauthorize";
  lastError: string | null;
  oauth: boolean;
  triggerId: string | null;
  target: string;
  pending: number;
  workspace: string;
  user: string;
  autoReply: boolean;
  uncertain: boolean;
  lastPoll: number | null;
}
export type ConnectionAction =
  | { op: "list"; botId: string }
  | { op: "link"; botId: string; provider: DirectProvider; token: string; appId?: string }
  | {
      op: "oauth";
      botId: string;
      provider: "google" | "calendar" | "github";
      clientId: string;
      clientSecret: string;
    }
  | { op: "cancelOAuth"; botId: string }
  | {
      op: "pause" | "resume" | "disconnect" | "check" | "poll";
      botId: string;
      id: string;
      revision: number;
    }
  | {
      op: "bind";
      botId: string;
      id: string;
      revision: number;
      triggerId: string | null;
      target: string;
      autoReply: boolean;
    }
  | { op: "acknowledge"; botId: string; id: string; revision: number }
  | {
      op: "post";
      botId: string;
      id: string;
      revision: number;
      target: string;
      text: string;
      requestId: string;
    };
export interface ConnectionResult {
  connections: BotConnection[];
  authorizationUrl?: string;
  oauthPending?: boolean;
  notice?: string;
}
