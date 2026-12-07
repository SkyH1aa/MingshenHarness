import type { SessionView, SnapshotView } from "../../shared/domain";
import type { SnapshotService } from "./snapshot-service";
import type { WorktreeService } from "./worktree-service";

export async function createSessionSnapshot(
  repository: { getSession(id: string): SessionView | null },
  snapshots: Pick<SnapshotService, "createManual">,
  sessionId: unknown,
  worktrees?: Pick<WorktreeService, "get">,
): Promise<SnapshotView> {
  if (typeof sessionId !== "string" || !sessionId || sessionId.length > 200)
    throw new Error("会话 ID 无效。");
  const session = repository.getSession(sessionId);
  if (!session) throw new Error("会话不存在。");
  if (!session.workspacePath) throw new Error("当前对话没有工作目录，无法创建文件快照。");
  const workspacePath =
    session.executionMode === "worktree" ? worktrees?.get(session.id) : session.workspacePath;
  if (!workspacePath)
    throw new Error("当前对话的隔离工作目录尚未建立，请先运行一次任务，再创建文件快照。");
  return snapshots.createManual({ sessionId: session.id, workspacePath });
}
