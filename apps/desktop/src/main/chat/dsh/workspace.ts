/** DSH workspace and user-approval lifecycle adapted to desktop sessions.
 * Copyright (c) 2026 DeepSeek. MIT. See THIRD_PARTY_NOTICES.md.
 * Bind each turn to one workspace. Do not open a second workspace or issue a
 * replacement grant after cancellation, removal or a session switch. */
import { randomUUID } from "node:crypto";
import type { ApprovalRequest, SessionView } from "../../../shared/domain";
import type { ProjectConfigService } from "../../agents/project-config-service";
import type { ResolvedApproval } from "../../permissions/approval-broker";
import type { Repository } from "../../storage/repository";
import type { DockerService } from "../../workspace/docker-service";
import type { SnapshotService } from "../../workspace/snapshot-service";
import type { WorktreeService } from "../../workspace/worktree-service";

interface Host {
  repository: Repository;
  projectConfigService: ProjectConfigService;
  worktreeService: WorktreeService;
  snapshotService: SnapshotService;
  dockerService: DockerService;
}

export class WorkspaceSession {
  private readonly pending = new Set<string>();
  private state: "created" | "opening" | "active" | "closed" = "created";
  constructor(
    private readonly original: SessionView,
    readonly runId: string,
    private readonly signal: AbortSignal,
    private readonly host: Host,
  ) {
    if (original.agentMode === "chat")
      throw new Error("ChatAgent cannot acquire a workspace session.");
  }
  current(): boolean {
    const { original } = this;
    const live = this.host.repository.getSession(original.id);
    return (
      this.state !== "closed" &&
      !this.signal.aborted &&
      !!live &&
      !live.archived &&
      live.id === original.id &&
      live.agentMode === original.agentMode &&
      live.agentProfileId === original.agentProfileId &&
      live.parentSessionId === original.parentSessionId &&
      live.workspacePath === original.workspacePath &&
      live.executionMode === original.executionMode
    );
  }

  assertCurrent(): void {
    this.signal.throwIfAborted();
    if (!this.current())
      throw new Error("WORKSPACE_CHANGED: 会话、智能体或隔离目录已变化，请重新提交操作。");
  }

  accepts(request: ApprovalRequest): boolean {
    return (
      request.sessionId === this.original.id &&
      request.runId === this.runId &&
      this.pending.has(request.id) &&
      this.current()
    );
  }

  private checkWorkspace(path: string): void {
    if (
      this.host.snapshotService?.isWorkspaceRestoring?.(path) ||
      this.host.snapshotService?.isWorkspaceSnapshotting?.(path)
    )
      throw new Error("该工作目录正在创建或恢复快照，请等待完成后再运行。");
  }
  async open(
    approval: (request: ApprovalRequest, signal: AbortSignal) => Promise<ResolvedApproval>,
  ): Promise<SessionView> {
    if (this.state !== "created") throw new Error("工作区已准备或关闭。");
    this.assertCurrent();
    this.state = "opening";
    const { original, host, signal, runId } = this;
    let session = original;
    if (original.workspacePath) {
      this.checkWorkspace(original.workspacePath);
      if (original.executionMode === "worktree") {
        const workspacePath = await host.worktreeService.ensure(
          original.id,
          original.workspacePath,
          signal,
        );
        signal.throwIfAborted();
        this.checkWorkspace(workspacePath);
        session = { ...original, workspacePath };
      } else if (original.executionMode === "docker") {
        const config = await host.projectConfigService.load(original.workspacePath);
        signal.throwIfAborted();
        const override = host.repository.getSetting("docker.settings");
        const setting = (key: "image" | "dockerfile" | "buildContext") => {
          const value =
            override && typeof override === "object" && !Array.isArray(override)
              ? (override as Record<string, unknown>)[key]
              : null;
          return typeof value === "string" ? value : config.docker[key];
        };
        const dockerSettings = {
          image: setting("image"),
          dockerfile: setting("dockerfile"),
          buildContext: setting("buildContext"),
        };
        if (dockerSettings.dockerfile && original.permissionMode === "request_approval") {
          const result = await approval(
            {
              id: randomUUID(),
              sessionId: original.id,
              runId,
              toolCallId: randomUUID(),
              toolName: "docker_build",
              summary: "构建 Docker 隔离环境",
              detail: `docker build -f ${dockerSettings.dockerfile} ${dockerSettings.buildContext}`,
              pathScope: `docker:${original.workspacePath}`,
              commandPrefix: "docker build",
              risk: "elevated",
              createdAt: new Date().toISOString(),
            },
            signal,
          );
          if (result.decision === "deny") throw new Error("用户拒绝了 Docker 环境构建。");
        }
        signal.throwIfAborted();
        await host.dockerService.prepare(
          original.id,
          original.workspacePath,
          dockerSettings,
          signal,
        );
      }
    }
    this.assertCurrent();
    this.state = "active";
    return session;
  }

  async approve(
    request: ApprovalRequest,
    signal: AbortSignal,
    answer: () => Promise<ResolvedApproval>,
  ): Promise<ResolvedApproval> {
    this.signal.throwIfAborted();
    signal.throwIfAborted();
    const deny = (feedback: string): ResolvedApproval => ({
      approvalId: request.id,
      decision: "deny",
      feedback,
    });
    if (
      !this.current() ||
      request.sessionId !== this.original.id ||
      request.runId !== this.runId ||
      !request.id ||
      this.pending.has(request.id)
    )
      return deny("审批不属于当前运行或请求已失效。");
    this.pending.add(request.id);
    try {
      const response = await answer();
      this.signal.throwIfAborted();
      signal.throwIfAborted();
      if (
        !this.accepts(request) ||
        response?.approvalId !== request.id ||
        !["allow_once", "allow_session", "allow_similar", "full_access", "deny"].includes(
          response.decision,
        )
      )
        return deny("审批或工作区已变化，请重新提交当前操作。");
      return response;
    } finally {
      this.pending.delete(request.id);
    }
  }
  close(): void {
    this.state = "closed";
    this.pending.clear();
  }
}
