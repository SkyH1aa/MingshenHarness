// Command and audience semantics adapted from stablyai/orca@d0ea8932dcc6 (MIT).
export interface BotGroupInfo {
  id: string;
  name: string;
  revision: number;
  botIds: string[];
  peerIds?: string[];
  allowHandoffs?: boolean;
  replyTo: string;
  threads: Array<{ id: string; title: string; count: number }>;
  busy: boolean;
}
export type DeliveryStatus =
  | "queued"
  | "running"
  | "held"
  | "done"
  | "quiet"
  | "canceled"
  | "failed"
  | "revoked"
  | "steered";
export interface GroupDelivery {
  remote?: boolean | undefined;
  handoffFrom?: string | undefined;
  botId: string;
  name: string;
  status: DeliveryStatus;
  retry?: "group" | "source" | undefined;
  answer: string;
  itemId?: string | undefined;
  sessionId?: string | undefined;
}
export interface GroupPost {
  sequence: number;
  sentAt: number;
  text: string;
  replies: GroupDelivery[];
  quoted?: number | undefined;
}
export interface GroupResult {
  peers?: Array<{ id: string; name: string }>;
  groups: BotGroupInfo[];
  group?: BotGroupInfo;
  threadId?: string;
  posts?: GroupPost[];
  before?: number | null;
}
type Address = { id: string; threadId: string };
export type GroupAction =
  | { op: "list" }
  | {
      op: "save";
      id?: string;
      revision?: number;
      name: string;
      botIds: string[];
      peerIds?: string[];
      allowHandoffs?: boolean;
      replyTo: string;
    }
  | { op: "delete"; id: string; revision: number }
  | { op: "thread"; id: string; revision: number; threadId?: string; title: string }
  | (Address & { op: "read"; before?: number })
  | (Address & {
      op: "post";
      revision: number;
      messageId: string;
      approvedPeers?: string[];
      text: string;
      quoted?: number;
      to?: string;
      queue?: boolean;
    })
  | (Address & { op: "stop"; botId?: string })
  | (Address & { op: "retry"; revision: number; sequence: number; botId: string });
