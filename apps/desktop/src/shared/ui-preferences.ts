export type WorkbenchLayout = "chat" | "code" | "agents";
export const INTERFACE_STYLES = ["simple", "orbit", "liangyi", "meizi"] as const;
export type InterfaceStyle = (typeof INTERFACE_STYLES)[number];
export function isInterfaceStyle(value: unknown): value is InterfaceStyle {
  return INTERFACE_STYLES.some((style) => style === value);
}
export function isSolidInterfaceStyle(value: unknown): value is "liangyi" | "meizi" {
  return value === "liangyi" || value === "meizi";
}
export interface ProjectLayout {
  mode: WorkbenchLayout;
  sidebarWidth: number;
  inspectorWidth: number;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  taskPanelHeight?: number | undefined;
  taskPanelCollapsed?: boolean;
}
export interface UiPreferences {
  interfaceStyle: InterfaceStyle;
  defaultLayout: WorkbenchLayout;
  motion: "system" | "off";
  orbitStaticBackground: boolean;
  orbit3dEnabled: boolean;
  composerRichPaste: boolean;
  projects: Record<string, ProjectLayout>;
}
export const DEFAULT_PROJECT_LAYOUT: ProjectLayout = {
  mode: "chat",
  sidebarWidth: 260,
  inspectorWidth: 460,
  sidebarOpen: true,
  inspectorOpen: false,
};
export function normalizeUiPreferences(
  input: unknown,
  fallbackInterfaceStyle: InterfaceStyle = "simple",
  fallbackComposerRichPaste = true,
  fallbackOrbit: Pick<UiPreferences, "orbitStaticBackground" | "orbit3dEnabled"> = {
    orbitStaticBackground: false,
    orbit3dEnabled: true,
  },
): UiPreferences {
  const value = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const mode = (item: unknown): WorkbenchLayout =>
    item === "code" || item === "agents" ? item : "chat";
  const dimension = (item: unknown, fallback: number, min: number, max: number) =>
    typeof item === "number" && Number.isFinite(item)
      ? Math.round(Math.max(min, Math.min(max, item)))
      : fallback;
  const projects: Record<string, ProjectLayout> = Object.create(null);
  if (value.projects && typeof value.projects === "object") {
    for (const [key, item] of Object.entries(value.projects).slice(-250)) {
      if (!key || key.length > 4096 || !item || typeof item !== "object") continue;
      const project = item as Record<string, unknown>;
      projects[key] = {
        mode: mode(project.mode),
        sidebarWidth: dimension(project.sidebarWidth, 260, 220, 320),
        inspectorWidth: dimension(project.inspectorWidth, 460, 360, 720),
        sidebarOpen: project.sidebarOpen !== false,
        inspectorOpen: project.inspectorOpen === true,
        ...(typeof project.taskPanelHeight === "number" && Number.isFinite(project.taskPanelHeight)
          ? { taskPanelHeight: dimension(project.taskPanelHeight, 160, 160, 640) }
          : {}),
        ...(typeof project.taskPanelCollapsed === "boolean"
          ? { taskPanelCollapsed: project.taskPanelCollapsed }
          : {}),
      };
    }
  }
  return {
    interfaceStyle:
      value.interfaceStyle === undefined
        ? fallbackInterfaceStyle
        : isInterfaceStyle(value.interfaceStyle)
          ? value.interfaceStyle
          : "simple",
    defaultLayout: mode(value.defaultLayout),
    motion: value.motion === "off" ? "off" : "system",
    orbitStaticBackground:
      typeof value.orbitStaticBackground === "boolean"
        ? value.orbitStaticBackground
        : fallbackOrbit.orbitStaticBackground,
    orbit3dEnabled:
      typeof value.orbit3dEnabled === "boolean"
        ? value.orbit3dEnabled
        : fallbackOrbit.orbit3dEnabled,
    composerRichPaste:
      value.composerRichPaste === undefined
        ? fallbackComposerRichPaste
        : value.composerRichPaste !== false,
    projects,
  };
}
export function projectLayoutKey(
  workspace: string | null,
  style: InterfaceStyle = "simple",
): string {
  const project =
    workspace?.replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase() || "@unassigned";
  return style === "simple" ? project : `@${style}:${project}`;
}

export function resolveProjectLayout(
  preferences: UiPreferences,
  key: string,
  style: InterfaceStyle,
): ProjectLayout {
  return (
    preferences.projects[key] ?? {
      ...DEFAULT_PROJECT_LAYOUT,
      ...(style === "orbit" ? { sidebarWidth: 228, inspectorWidth: 360 } : {}),
      mode: preferences.defaultLayout,
      inspectorOpen: preferences.defaultLayout !== "chat",
    }
  );
}
