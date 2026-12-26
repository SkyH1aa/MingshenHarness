import { describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, SessionView } from "../../shared/domain";
import { IPC_CHANNELS } from "../../shared/ipc";
import { registerTeamSchedulerIpc, type TeamSchedulerIpcServices } from "./team-scheduler-ipc";

function createFixture() {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const events: ChatStreamEvent[] = [];
  const session = { id: "session-1", title: "Current" } as SessionView;
  const team = { id: "team-1", name: "Engineering" };
  let selectedTeamId: string | null = team.id;
  const services = {
    agentTeamService: {
      list: vi.fn(() => [team]),
      save: vi.fn(() => team),
      remove: vi.fn(),
      getSessionSelection: vi.fn(() => ({
        sessionId: session.id,
        teamId: selectedTeamId,
        enabled: true,
      })),
      setSessionSelection: vi.fn(
        (input: { sessionId: string; teamId: string | null; enabled: boolean }) => input,
      ),
    },
    repository: { getSession: vi.fn((id: string) => (id === session.id ? session : null)) },
    taskSchedulerService: {
      list: vi.fn(async () => ({ tasks: [] })),
      detail: vi.fn(async (runId) => ({ runId })),
    },
    emitEvent: (event: ChatStreamEvent) => events.push(event),
  };
  registerTeamSchedulerIpc(
    (channel, handler) => handlers.set(channel, handler),
    () => services as unknown as TeamSchedulerIpcServices,
  );
  return {
    services,
    events,
    handlers,
    setSelected: (id: string | null) => {
      selectedTeamId = id;
    },
    invoke: (channel: string, ...args: unknown[]) => {
      const handler = handlers.get(channel);
      if (!handler) throw new Error("Unregistered IPC");
      return handler({}, ...args);
    },
  };
}

describe("team and scheduler IPC", () => {
  it("registers the Bot bridge and forwards bounded asynchronous scheduler reads", async () => {
    const current = createFixture();
    expect(current.handlers.size).toBe(8);
    expect(current.handlers.has(IPC_CHANNELS.teamBot)).toBe(true);
    const query = { limit: 40, mode: "team", status: "running" };
    await expect(current.invoke(IPC_CHANNELS.schedulerTasksList, query)).resolves.toEqual({
      tasks: [],
    });
    await expect(current.invoke(IPC_CHANNELS.schedulerTaskDetail, "run-1")).resolves.toEqual({
      runId: "run-1",
    });
    expect(current.services.taskSchedulerService.list).toHaveBeenCalledWith(query);
    expect(current.services.taskSchedulerService.detail).toHaveBeenCalledWith("run-1");
    expect(current.invoke(IPC_CHANNELS.agentTeamsList)).toMatchObject([{ id: "team-1" }]);
  });

  it("updates only the supplied conversation and keeps unrelated queues untouched", () => {
    const current = createFixture();
    current.invoke(IPC_CHANNELS.agentTeamSave, { name: "Engineering" }, "session-1");
    expect(current.events).toEqual([
      { type: "queued_prompts_updated", sessionId: "session-1" },
      { type: "session_updated", session: { id: "session-1", title: "Current" } },
    ]);
    current.events.length = 0;
    current.setSelected("other-team");
    current.invoke(IPC_CHANNELS.agentTeamRemove, "team-1", "session-1");
    expect(current.events).toEqual([]);
    current.invoke(IPC_CHANNELS.agentTeamSave, { name: "Engineering" });
    expect(current.events).toEqual([]);
  });

  it("validates optional session context before mutating a team", () => {
    const current = createFixture();
    expect(() => current.invoke(IPC_CHANNELS.agentTeamSave, {}, "missing")).toThrow("not found");
    expect(() => current.invoke(IPC_CHANNELS.agentTeamRemove, "team-1", "\0")).toThrow("Invalid");
    expect(current.services.agentTeamService.save).not.toHaveBeenCalled();
    expect(current.services.agentTeamService.remove).not.toHaveBeenCalled();
  });

  it("notifies the selected conversation after its team enable switch changes", () => {
    const current = createFixture();
    const input = { sessionId: "session-1", teamId: "team-1", enabled: false };
    expect(current.invoke(IPC_CHANNELS.sessionAgentTeamSet, input)).toEqual(input);
    expect(current.events).toHaveLength(2);
    expect(current.services.agentTeamService.setSessionSelection).toHaveBeenCalledWith(input);
  });
});
