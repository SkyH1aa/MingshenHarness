import type { AgentTeamSaveInput, SessionAgentTeamSelectionInput } from "../../shared/agent-team";
import type { ChatStreamEvent, SessionView } from "../../shared/domain";
import { IPC_CHANNELS } from "../../shared/ipc";
import type { SchedulerQuery } from "../../shared/scheduler";
import type { AgentTeamService } from "../agents/agent-team-service";
import type { Repository } from "../storage/repository";
import type { SchedulerReadService } from "./task-scheduler-reader";

export interface TeamSchedulerIpcServices {
  teamBotService: import("../agents/team-bot-service").TeamBotService;
  agentTeamService: AgentTeamService;
  taskSchedulerService: Pick<SchedulerReadService, "list" | "detail">;
  repository: Repository;
  emitEvent(event: ChatStreamEvent): void;
}

type Handler = (event: unknown, ...args: unknown[]) => unknown;

/** Registration must use the host's trusted-sender and consent-wrapped handler. */
export function registerTeamSchedulerIpc(
  handle: (channel: string, handler: Handler) => void,
  services: () => TeamSchedulerIpcServices,
): void {
  const context = (sessionId: unknown): SessionView | null => {
    if (sessionId === undefined) return null;
    if (
      typeof sessionId !== "string" ||
      !sessionId ||
      sessionId.length > 160 ||
      sessionId.includes("\0")
    )
      throw new Error("Invalid team conversation id.");
    const session = services().repository.getSession(sessionId);
    if (!session) throw new Error("Team conversation was not found.");
    return session;
  };
  const notify = (session: SessionView | null, teamId?: string): void => {
    if (!session) return;
    const current = services();
    const selection = current.agentTeamService.getSessionSelection(session.id);
    if (teamId !== undefined && selection.teamId !== teamId) return;
    current.emitEvent({ type: "queued_prompts_updated", sessionId: session.id });
    current.emitEvent({ type: "session_updated", session });
  };
  handle(IPC_CHANNELS.agentTeamsList, (_event, sessionId) =>
    services().agentTeamService.list(context(sessionId)),
  );
  handle(IPC_CHANNELS.teamBot, (_event, sessionId, command) =>
    services().teamBotService.command(
      sessionId as string,
      command as import("../../shared/team-bots/bot-work").BotCommand,
    ),
  );
  handle(IPC_CHANNELS.agentTeamSave, (_event, input, sessionId) => {
    const session = context(sessionId);
    const saved = services().agentTeamService.save(input as AgentTeamSaveInput, session);
    notify(session, saved.id);
    return saved;
  });
  handle(IPC_CHANNELS.agentTeamRemove, (_event, teamId, sessionId) => {
    const session = context(sessionId);
    services().agentTeamService.remove(teamId as string, session);
    notify(session, teamId as string);
  });
  handle(IPC_CHANNELS.sessionAgentTeamGet, (_event, sessionId) =>
    services().agentTeamService.getSessionSelection(sessionId as string),
  );
  handle(IPC_CHANNELS.sessionAgentTeamSet, (_event, input) => {
    const selection = services().agentTeamService.setSessionSelection(
      input as SessionAgentTeamSelectionInput,
    );
    notify(services().repository.getSession(selection.sessionId));
    return selection;
  });
  handle(IPC_CHANNELS.schedulerTasksList, (_event, input) =>
    services().taskSchedulerService.list(input as SchedulerQuery | undefined),
  );
  handle(IPC_CHANNELS.schedulerTaskDetail, (_event, runId) =>
    services().taskSchedulerService.detail(runId as string),
  );
}
