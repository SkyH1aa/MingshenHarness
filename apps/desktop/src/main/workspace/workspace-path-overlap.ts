import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";

function ordinaryWindowsPath(path: string): string {
  if (process.platform !== "win32") return path;
  if (path.toLowerCase().startsWith("\\\\?\\unc\\")) return `\\\\${path.slice(8)}`;
  return path.startsWith("\\\\?\\") ? path.slice(4) : path;
}

/** Resolves aliases even when the final working directory has not been created yet. */
export function canonicalWorkspacePath(path: string): string {
  if (typeof path !== "string" || !isAbsolute(path)) throw new Error("工作目录必须是绝对路径。");
  let ancestor = resolve(path);
  const missing: string[] = [];
  while (true) {
    try {
      const existing = ordinaryWindowsPath(realpathSync.native(ancestor));
      if (missing.length && !statSync(ancestor).isDirectory())
        throw new Error("工作目录的现存上级不是目录。");
      const full = normalize(join(existing, ...missing));
      return process.platform === "win32" ? full.toLowerCase() : full;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      try {
        // A dangling link cannot safely be treated as an ordinary missing directory.
        lstatSync(ancestor);
        throw new Error("工作目录中存在无法解析的链接。");
      } catch (inspectionError) {
        if ((inspectionError as NodeJS.ErrnoException).code !== "ENOENT") throw inspectionError;
      }
      const parent = dirname(ancestor);
      if (parent === ancestor) throw error;
      missing.unshift(basename(ancestor));
      ancestor = parent;
    }
  }
}

function containsPath(parent: string, child: string): boolean {
  const suffix = relative(parent, child);
  return (
    suffix === "" || (!isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(`..${sep}`))
  );
}

export function workspacePathsOverlap(left: string, right: string): boolean {
  const first = canonicalWorkspacePath(left);
  const second = canonicalWorkspacePath(right);
  return containsPath(first, second) || containsPath(second, first);
}
