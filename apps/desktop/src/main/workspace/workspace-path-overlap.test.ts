import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalWorkspacePath, workspacePathsOverlap } from "./workspace-path-overlap";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "mingshen-workspace-overlap-"));
  roots.push(root);
  const workspace = join(root, "project");
  mkdirSync(workspace);
  return { root, workspace };
}

describe("workspace path overlap", () => {
  it("checks ancestors, drive roots, missing children and adjacent names at path boundaries", () => {
    const { root, workspace } = fixture();
    const child = join(workspace, "missing", "child");
    expect(workspacePathsOverlap(workspace, workspace)).toBe(true);
    expect(workspacePathsOverlap(workspace, child)).toBe(true);
    expect(workspacePathsOverlap(child, workspace)).toBe(true);
    expect(workspacePathsOverlap(parse(root).root, workspace)).toBe(true);
    expect(workspacePathsOverlap(workspace, join(root, "project-other"))).toBe(false);
    expect(workspacePathsOverlap(join(workspace, "a"), join(workspace, "ab"))).toBe(false);
    expect(() => canonicalWorkspacePath("relative/path")).toThrow("绝对路径");
    if (process.platform === "win32") {
      expect(workspacePathsOverlap(workspace.toUpperCase(), workspace.toLowerCase())).toBe(true);
    }
  });

  it("resolves directory aliases and missing descendants through the alias", () => {
    const { root, workspace } = fixture();
    const alias = join(root, "alias");
    symlinkSync(workspace, alias, process.platform === "win32" ? "junction" : "dir");
    expect(workspacePathsOverlap(alias, workspace)).toBe(true);
    expect(workspacePathsOverlap(join(alias, "missing"), workspace)).toBe(true);
    expect(workspacePathsOverlap(alias, join(root, "project-other"))).toBe(false);
  });

  it("fails closed when a missing descendant is below a file", () => {
    const { workspace } = fixture();
    const file = join(workspace, "file.txt");
    writeFileSync(file, "fixture");
    expect(() => canonicalWorkspacePath(join(file, "child"))).toThrow();
  });
});
