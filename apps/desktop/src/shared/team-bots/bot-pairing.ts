export interface BotPair {
  id: string;
  name: string;
  expiresAt: number;
  direction: "host" | "client";
  port: number;
  lastAt: number | null;
  active: boolean;
}
export interface RemoteTurn {
  id: string;
  text: string;
  status: string;
  answer: string | null;
}
export interface PairingView {
  pairs: BotPair[];
  port: number | null;
  lastPort: number | null;
  invitation?: { code: string; expiresAt: number };
  turns?: RemoteTurn[];
  notice?: string;
}
export type PairingAction =
  | { op: "list" | "stop" | "invite" | "cancelInvite"; botId: string }
  | { op: "start"; botId: string; port: number }
  | { op: "pair"; botId: string; port: number; code: string; name: string }
  | { op: "revoke" | "history"; botId: string; id: string }
  | { op: "ask"; botId: string; id: string; requestId: string; text: string }
  | { op: "cancel"; botId: string; id: string; requestId: string };
