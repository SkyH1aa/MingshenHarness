export type TaskStatus = "queued" | "running" | "complete";

export interface TaskRecord {
  id: string;
  title: string;
  status: TaskStatus;
}

export class TaskRegistry {
  private readonly tasks = new Map<string, TaskRecord>();

  addTask(record: TaskRecord): void {
    this.tasks.set(record.id, record);
    this.notifyTaskAdded(record.id);
  }

  findTask(id: string): TaskRecord | undefined {
    return this.tasks.get(id);
  }

  removeTask(id: string): boolean {
    return this.tasks.delete(id);
  }

  notifyTaskAdded(id: string): void {
    this.publishTaskEvent(id);
  }

  publishTaskEvent(id: string): string {
    return `task:${id}`;
  }
}

export function createTaskRegistry(): TaskRegistry {
  return new TaskRegistry();
}

export function registerTask(record: TaskRecord): TaskRecord {
  const registry = createTaskRegistry();
  registry.addTask(record);
  return record;
}

export function archiveTask(record: TaskRecord): TaskRecord {
  return { ...record, status: "complete" };
}
