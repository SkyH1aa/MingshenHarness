import type { AgentTeamRunRecord } from "./agent-team";
import type { CompletionDeliveryStatus, CompletionReasonCode } from "./completion-decision";
import type { AgentMode, SessionTodo } from "./domain";
import type { RuntimeRunStatus } from "./runtime";
import type { PlanStepClaimView } from "./workbench";

export type SchedulerMode = "single" | "subagent" | "team";
export type SchedulerTaskStatus = RuntimeRunStatus | "partial";

export interface SchedulerCompletionDecision {
  id: string;
  deliveryStatus: CompletionDeliveryStatus;
  reasonCode: CompletionReasonCode;
  createdAt: string;
}

export interface SchedulerQuery {
  mode?: SchedulerMode | "all";
  status?: SchedulerTaskStatus | "all";
  search?: string;
  cursor?: string | null;
  limit?: number;
}

export interface SchedulerTask {
  runId: string;
  sessionId: string;
  title: string;
  agentMode: AgentMode;
  mode: SchedulerMode;
  status: SchedulerTaskStatus;
  runtimeStatus: RuntimeRunStatus;
  completionDecision: SchedulerCompletionDecision | null;
  source: string;
  agentProfileId: string;
  agentName: string;
  parentSessionId: string | null;
  parentRunId: string | null;
  workspacePath: string | null;
  createdAt: string;
  startedAt: string | null;
  updatedAt: string;
  completedAt: string | null;
  durationMs: number;
  terminalReason: string | null;
  childCount: number;
  team: { id: string; name: string; memberCount: number } | null;
}

export interface SchedulerCounts {
  total: number;
  active: number;
  waiting: number;
  completed: number;
  partial: number;
  failed: number;
  interrupted: number;
  single: number;
  subagent: number;
  team: number;
}

export interface SchedulerPage {
  tasks: SchedulerTask[];
  nextCursor: string | null;
  hasMore: boolean;
  counts: SchedulerCounts;
  generatedAt: string;
}

export interface SchedulerEvent {
  id: number;
  type: string;
  createdAt: string;
  title: string;
  summary: string;
  status: "info" | "running" | "success" | "warning" | "error";
  toolName?: string;
  childSessionId?: string;
  durationMs?: number;
}

export interface SchedulerTaskDetail {
  task: SchedulerTask;
  events: SchedulerEvent[];
  steps: SessionTodo[];
  claims: PlanStepClaimView[];
  children: SchedulerTask[];
  team: AgentTeamRunRecord | null;
  truncated: { events: boolean; children: boolean; steps: boolean; claims: boolean };
}
