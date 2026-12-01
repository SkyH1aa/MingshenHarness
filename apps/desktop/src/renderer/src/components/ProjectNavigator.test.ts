import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ProjectNavigator, type ProjectNavigatorItem } from "./ProjectNavigator";

vi.mock("../i18n", () => ({ useLocale: () => "zh-CN" }));

const projects: ProjectNavigatorItem[] = [
  { workspacePath: "C:\\work\\alpha", label: "Alpha", unreadCount: 2, active: true },
  { workspacePath: "C:\\work\\beta", label: "Beta", unreadCount: 0, active: false },
];

describe("project selector", () => {
  it("keeps full project names, paths, unread counts and the active selection", () => {
    const markup = renderToStaticMarkup(
      createElement(ProjectNavigator, { projects, onSelectProject: () => {} }),
    );
    expect(markup).toContain('aria-label="切换项目"');
    expect(markup).toContain('data-project-path="C:\\work\\alpha"');
    expect(markup).toContain('data-unread-count="2"');
    expect(markup).toContain('aria-label="Alpha，2 个未读"');
    expect(markup).toMatch(/<option value="C:\\work\\alpha"[^>]* selected=""/);
    expect(markup).toContain(">Beta</option>");
  });

  it("shows a prompt when the selected conversation has no project", () => {
    const markup = renderToStaticMarkup(
      createElement(ProjectNavigator, {
        projects: projects.map((project) => ({ ...project, active: false })),
        onSelectProject: () => {},
      }),
    );
    expect(markup).toContain('value="" selected="">选择项目</option>');
  });

  it("does not render an empty selector", () => {
    expect(
      renderToStaticMarkup(
        createElement(ProjectNavigator, { projects: [], onSelectProject: () => {} }),
      ),
    ).toBe("");
  });
});
