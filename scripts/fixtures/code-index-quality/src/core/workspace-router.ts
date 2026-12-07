import { type TaskRecord, TaskRegistry } from "./task-registry";

export interface RouteRequest {
  workspaceId: string;
  task: TaskRecord;
}

export interface RouteResult {
  key: string;
  accepted: boolean;
}

export function createRouteKey(request: Pick<RouteRequest, "workspaceId" | "task">): string {
  return `${request.workspaceId}:${request.task.id}`;
}

export class WorkspaceRouter {
  private readonly registry = new TaskRegistry();

  routeTask(request: RouteRequest): RouteResult {
    const key = createRouteKey(request);
    this.registry.addTask(request.task);
    return { key, accepted: true };
  }

  describeRoute(request: RouteRequest): string {
    return `workspace-route:${createRouteKey(request)}`;
  }
}

export function resolveWorkspaceRoute(request: RouteRequest): RouteResult {
  const router = new WorkspaceRouter();
  return router.routeTask(request);
}

export function previewWorkspaceRoute(request: RouteRequest): string {
  return createRouteKey(request);
}
