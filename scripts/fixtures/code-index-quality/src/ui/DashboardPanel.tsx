import type { TaskRecord, TaskStatus } from "../core/task-registry";

export interface DashboardStats {
  total: number;
  running: number;
}

export function buildDashboardStats(tasks: TaskRecord[]): DashboardStats {
  return {
    total: tasks.length,
    running: tasks.filter((task) => task.status === "running").length,
  };
}

export function filterRunningTasks(tasks: TaskRecord[]): TaskRecord[] {
  const runningStatus: TaskStatus = "running";
  return tasks.filter((task) => task.status === runningStatus);
}

export const TaskSummaryCard = ({ task }: { task: TaskRecord }) => (
  <article className="task-summary-card">{task.title}</article>
);

export const DashboardPanel = ({ tasks }: { tasks: TaskRecord[] }) => {
  const stats = buildDashboardStats(tasks);
  return (
    <section className="dashboard-panel">
      <header>{stats.running} running</header>
      {tasks.map((task) => (
        <TaskSummaryCard key={task.id} task={task} />
      ))}
    </section>
  );
};
