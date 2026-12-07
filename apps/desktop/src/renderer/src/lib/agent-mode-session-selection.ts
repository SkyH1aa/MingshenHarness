import type { AgentMode, SessionView } from "../../../shared/domain";

type ModeSession = Pick<
  SessionView,
  "id" | "agentMode" | "archived" | "parentSessionId" | "workspacePath"
>;

export function modeForSession(session: ModeSession): AgentMode {
  return session.agentMode === "work" || session.agentMode === "chat" ? session.agentMode : "code";
}

export function findAgentModeSession<T extends ModeSession>(
  sessions: readonly T[],
  mode: AgentMode,
  rememberedId: string | undefined,
  workspacePath: string | null,
): T | null {
  let firstRoot: T | null = null;
  let workspaceRoot: T | null = null;
  for (const session of sessions) {
    if (session.archived || modeForSession(session) !== mode) continue;
    if (session.id === rememberedId) return session;
    if (session.parentSessionId) continue;
    firstRoot ??= session;
    if (session.workspacePath === workspacePath) workspaceRoot ??= session;
  }
  return workspaceRoot ?? firstRoot;
}
