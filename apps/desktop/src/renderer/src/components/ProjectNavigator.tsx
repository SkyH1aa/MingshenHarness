import { Folder } from "lucide-react";
import { useLocale } from "../i18n";
import "./ProjectNavigator.css";

export interface ProjectNavigatorItem {
  workspacePath: string;
  label: string;
  unreadCount: number;
  active: boolean;
}

export interface ProjectNavigatorProps {
  projects: readonly ProjectNavigatorItem[];
  activeWorkspacePath?: string | null | undefined;
  onSelectProject: (workspacePath: string) => void;
  className?: string | undefined;
}

export function ProjectNavigator({
  projects,
  activeWorkspacePath,
  onSelectProject,
  className,
}: ProjectNavigatorProps) {
  const en = useLocale() === "en";
  if (!projects.length) return null;
  const selected = projects.find(
    (project) =>
      project.active ||
      Boolean(
        activeWorkspacePath &&
          project.workspacePath.replaceAll("\\", "/").toLocaleLowerCase() ===
            activeWorkspacePath.replaceAll("\\", "/").toLocaleLowerCase(),
      ),
  );
  return (
    <div
      className={["project-navigator", className].filter(Boolean).join(" ")}
      data-testid="project-navigator"
    >
      <Folder aria-hidden="true" size={15} />
      <select
        data-testid="project-select"
        value={selected?.workspacePath ?? ""}
        aria-label={en ? "Switch project" : "切换项目"}
        title={selected?.workspacePath ?? (en ? "Switch project" : "切换项目")}
        onChange={(event) => {
          if (event.target.value) onSelectProject(event.target.value);
        }}
      >
        {!selected ? <option value="">{en ? "Select project" : "选择项目"}</option> : null}
        {projects.map((project) => (
          <option
            key={project.workspacePath}
            value={project.workspacePath}
            data-project-path={project.workspacePath}
            data-unread-count={project.unreadCount}
            title={project.workspacePath}
            aria-label={
              project.unreadCount
                ? en
                  ? `${project.label}, ${project.unreadCount} unread`
                  : `${project.label}，${project.unreadCount} 个未读`
                : project.label
            }
          >
            {project.unreadCount
              ? en
                ? `${project.label} (${project.unreadCount} unread)`
                : `${project.label}（${project.unreadCount} 个未读）`
              : project.label}
          </option>
        ))}
      </select>
    </div>
  );
}
