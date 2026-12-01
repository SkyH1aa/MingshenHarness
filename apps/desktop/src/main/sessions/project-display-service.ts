import { createHash } from "node:crypto";
import type { SessionProjectNameInput, SessionWorkspaceGroup } from "../../shared/session-catalog";
import type { Repository } from "../storage/repository";

const SETTING_PREFIX = "project.display-name.";

function hasControlCharacters(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
}

function projectKey(path: string): string {
  if (
    typeof path !== "string" ||
    !path.trim() ||
    path.length > 32_768 ||
    hasControlCharacters(path) ||
    !/^(?:[A-Za-z]:[\\/]|[\\/]{2}|\/)/.test(path)
  )
    throw new Error("项目工作目录无效。");
  return path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

function settingKey(path: string): string {
  const identity = path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return `${SETTING_PREFIX}${createHash("sha256").update(identity).digest("hex")}`;
}

/** A display label never changes session identity, permissions or filesystem paths. */
export class ProjectDisplayService {
  constructor(private readonly repository: Repository) {}

  groups(): SessionWorkspaceGroup[] {
    const names = new Map<string, string>(
      this.repository
        .listSettings(SETTING_PREFIX)
        .flatMap(({ key, value }) =>
          typeof value === "string" && value.trim() && value.length <= 120
            ? [[key, value] as const]
            : [],
        ),
    );
    return this.repository.sessionGroups().map((group) => ({
      ...group,
      displayName: group.path ? (names.get(settingKey(group.path)) ?? null) : null,
    }));
  }

  rename(input: SessionProjectNameInput): SessionWorkspaceGroup[] {
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new Error("项目显示名称请求无效。");
    const key = projectKey(input.workspacePath);
    const name = input.displayName;
    if (
      name !== null &&
      (typeof name !== "string" ||
        !name.trim() ||
        name.trim().length > 120 ||
        hasControlCharacters(name))
    )
      throw new Error("项目显示名称须为 1 到 120 个字符，且不能包含控制字符。");
    if (
      !this.repository
        .sessionWorkspacePaths()
        .some((path) => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() === key)
    )
      throw new Error("项目不存在，请刷新项目列表后重试。");
    if (name === null) this.repository.removeSetting(settingKey(input.workspacePath));
    else this.repository.setSetting(settingKey(input.workspacePath), name.trim());
    return this.groups();
  }
}
