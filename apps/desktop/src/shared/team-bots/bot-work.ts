import type { ConnectionAction, ConnectionResult } from "./bot-connections";
import type { GroupAction, GroupResult } from "./bot-groups";
import type { BotPackagePreview, PackageSelection } from "./bot-package";
import type { PairingAction, PairingView } from "./bot-pairing";
import type { BotSuggestion } from "./bot-proposals";
import type { BotSaveInput, TeamBot, TeamBotDraft, TeamBotSummary } from "./team-bot";

// Orca@d0ea8932dcc6, src/shared/bots/bot-items.ts. See THIRD_PARTY_NOTICES.md.
export const BOT_ITEM_STATUSES = [
  "planned",
  "working",
  "waiting",
  "needs_you",
  "done",
  "canceled",
] as const;
export type BotItemStatus = (typeof BOT_ITEM_STATUSES)[number];
export const BOT_SOURCES = [
  "webhook",
  "github",
  "slack",
  "linear",
  "discord",
  "telegram",
  "feishu",
  "lark",
  "imessage",
  "google",
  "calendar",
  "composio",
] as const;
export type BotSource = (typeof BOT_SOURCES)[number] | "remote";
export interface BotActivity {
  id: string;
  at: number;
  kind:
    | "made"
    | "edited"
    | "commented"
    | "linked"
    | "reassigned"
    | "asked"
    | "answered"
    | "started"
    | "reply"
    | "failed"
    | "stopped"
    | "permission"
    | "snoozed"
    | "status";
  text: string;
  runId?: string;
  sessionId?: string;
}
export interface BotItemSummary {
  id: string;
  number: number;
  title: string;
  preview?: string | undefined;
  originLabel?: string | undefined;
  botId: string | null;
  status: BotItemStatus;
  revision: number;
  updatedAt: number;
  seen: boolean;
  snoozedUntil: number | null;
  closed: boolean;
  kind: "home" | "chat" | "task" | "automation" | "thread";
  sessionId: string | null;
  runId: string | null;
}
export interface BotItem extends BotItemSummary {
  roomId?: string | undefined;
  homeStarted?: boolean | undefined;
  awaitingPeer?: string | undefined;
  replyToItem?:
    | {
        id: string;
        botId: string;
        revision: number;
        recipientId: string;
        recipientRevision: number;
      }
    | undefined;
  description: string;
  doneMeans: string;
  links: string[];
  activity: BotActivity[];
  question: { text: string; options: string[]; recommended?: number | undefined } | null;
  suggestions: BotSuggestion[];
  pending: string[];
  pendingRevision?: number | undefined;
  leftThread?: boolean | undefined;
  origin?: {
    source: BotSource;
    workspace: string;
    thread: string;
    sender: string;
    eventId: string;
    triggerId: string;
    revision: number;
    botRevision?: number | undefined;
  };
}
export interface BotTriggerInput {
  room?: { groupId: string; threadId: string; revision: number } | undefined;
  botId: string;
  name: string;
  prompt: string;
  enabled: boolean;
  schedule: string;
  timezone: string;
  source: "schedule" | "look" | "tidy" | BotSource;
  workspace: string;
  event: string;
  owner: string;
  members: string[];
  sharedAccountIds?: string[] | undefined;
  filters?: string;
}
export interface BotTrigger extends BotTriggerInput {
  id: string;
  revision: number;
  nextAt: number | null;
  lastAt: number | null;
  lastError: string | null;
}
export type BotItemChange =
  | { action: "edit"; title: string; description: string; doneMeans: string }
  | { action: "assign"; botId: string | null }
  | { action: "status"; status: BotItemStatus; note: string }
  | { action: "comment" | "link" | "answer"; text: string }
  | { action: "ask"; text: string; options: string[] }
  | { action: "snooze"; until: number | null }
  | { action: "seen" | "close"; value: boolean }
  | { action: "stop" }
  | { action: "consult"; botId: string; text: string }
  | { action: "withdraw" }
  | { action: "review"; id: string; accept: boolean }
  | { action: "dequeue"; index: number }
  | { action: "send"; text: string; queue?: boolean };
export interface ImportedRule {
  name: string;
  prompt: string;
  source: "schedule" | (typeof BOT_SOURCES)[number];
  schedule: string;
  event: string;
  timezone: string;
  filters: string;
}
export interface BotGuide {
  state: "legacy" | "pending" | "skipped" | "completed";
  revision: number;
}
export interface BotGuideChange {
  action: "skip" | "complete" | "reopen";
  revision: number;
}
export type BotCommand =
  | { kind: "guide"; id: string; change?: BotGuideChange }
  | { kind: "exportPackage"; id: string; revision: number; selection: PackageSelection }
  | { kind: "importPackage"; archive: Uint8Array }
  | { kind: "pair"; action: PairingAction }
  | { kind: "connection"; action: ConnectionAction }
  | { kind: "group"; action: GroupAction }
  | { kind: "list" }
  | { kind: "import"; files: Array<{ name: string; content: string }> }
  | { kind: "importFolder"; files: Array<{ name: string; content: string }> }
  | { kind: "export"; id: string; includeMemory: boolean }
  | { kind: "get"; id: string }
  | { kind: "save"; input: BotSaveInput; importedRules?: ImportedRule[]; picture?: string | null }
  | { kind: "move"; id: string; revision: number; targetId: string; after: boolean }
  | { kind: "delete"; id: string; revision: number }
  | { kind: "items"; botId?: string; query?: string; offset?: number; filter?: string }
  | { kind: "archive"; id: string; before?: number }
  | {
      kind: "batch";
      items: Array<{ id: string; revision: number }>;
      action: "seen" | "close";
      value: boolean;
    }
  | { kind: "open"; id: string }
  | {
      kind: "create";
      botId: string;
      title: string;
      description: string;
      doneMeans: string;
      type: "home" | "chat" | "task";
    }
  | { kind: "change"; id: string; revision: number; change: BotItemChange }
  | { kind: "triggers"; botId: string }
  | { kind: "triggerSave"; id?: string; revision?: number; input: BotTriggerInput }
  | { kind: "triggerRemove" | "triggerRun"; id: string; revision: number };
export interface BotResponse {
  guide?: BotGuide;
  picture?: string | null;
  packagePreview?: BotPackagePreview;
  skippedJobs?: number;
  importedRules?: ImportedRule[];
  excludedConnections?: number;
  pairing?: PairingView;
  connection?: ConnectionResult;
  groupResult?: GroupResult;
  imported?: Partial<TeamBotDraft>;
  exported?: string;
  bots?: TeamBotSummary[];
  bot?: TeamBot;
  models?: Array<{ id: string; name: string; efforts: string[] }>;
  servers?: Array<{ id: string; name: string }>;
  history?: Array<Pick<TeamBot, "updatedAt" | "revision" | "memory" | "soul">>;
  items?: BotItemSummary[];
  total?: number;
  item?: BotItem;
  older?: BotActivity[];
  before?: number | null;
  triggers?: BotTrigger[];
}

export function botItemGroup(item: BotItemSummary, stale: TeamBot["itemsStale"], now: number) {
  if (item.status === "done" || item.status === "canceled") return "closed";
  if (item.snoozedUntil && item.snoozedUntil > now) return "snoozed";
  if (
    !item.runId &&
    item.status !== "needs_you" &&
    stale !== "never" &&
    now - Math.max(item.updatedAt, item.snoozedUntil ?? 0) >= stale * 86_400_000
  )
    return "stale";
  return item.status;
}
