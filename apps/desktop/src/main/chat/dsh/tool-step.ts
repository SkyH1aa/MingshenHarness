/** DeepSeek Harness packages/core/tools/src/step.ts and pipeline.ts.
 * Copyright (c) 2026 DeepSeek. MIT. See THIRD_PARTY_NOTICES.md.
 * Bind declarations to a model step, separately from live permission checks. */
import type { SessionView } from "../../../shared/domain";
import type { StreamToolDefinition } from "../../providers/model-stream";

export class ToolStep {
  private readonly entries = new Map<string, StreamToolDefinition>();
  private readonly workspace: Pick<
    SessionView,
    "id" | "agentMode" | "workspacePath" | "executionMode" | "parentSessionId"
  >;

  constructor(session: SessionView, definitions: readonly StreamToolDefinition[]) {
    const { id, agentMode, workspacePath, executionMode, parentSessionId } = session;
    if (agentMode === "chat")
      throw new Error("ChatAgent cannot enter the workspace tool pipeline.");
    this.workspace = {
      id,
      ...(agentMode ? { agentMode } : {}),
      workspacePath,
      executionMode,
      parentSessionId,
    };
    for (const definition of definitions) {
      if (!definition.name || this.entries.has(definition.name)) {
        throw new Error(`存在同名或无名的工具声明，本步未发送。${definition.name}`);
      }
      this.entries.set(definition.name, definition);
    }
  }

  get declarations(): StreamToolDefinition[] {
    return [...this.entries.values()];
  }
  entry(name: string): StreamToolDefinition | undefined {
    return this.entries.get(name);
  }

  matchesMcp(
    current: StreamToolDefinition & { serverId: string; toolName: string; readOnly: boolean },
  ): boolean {
    const declared = this.entries.get(current.name) as typeof current | undefined;
    return (
      !!declared &&
      declared.serverId === current.serverId &&
      declared.toolName === current.toolName &&
      declared.readOnly === current.readOnly &&
      JSON.stringify(declared.parameters) === JSON.stringify(current.parameters)
    );
  }

  rejection(session: SessionView, name: string): string | null {
    const bound = this.workspace;
    if (
      bound.id !== session.id ||
      bound.agentMode !== session.agentMode ||
      bound.workspacePath !== session.workspacePath ||
      bound.executionMode !== session.executionMode ||
      bound.parentSessionId !== session.parentSessionId
    )
      return "WORKSPACE_CHANGED: the session or isolated workspace changed. No tool was executed.";
    const definition = this.entries.get(name);
    return definition?.name === name
      ? null
      : "UNKNOWN_TOOL: " +
          name +
          " was not declared for this step. Choose a currently available tool.";
  }
}
