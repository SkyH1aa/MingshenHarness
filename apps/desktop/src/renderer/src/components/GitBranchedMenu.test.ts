import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GitBranchedMenu, GitBranchedReferenceTree } from "./GitBranchedMenu";

describe("Git comparison BranchedMenu", () => {
  it("keeps a native disabled trigger and does not expose checkout or create actions", () => {
    const onChange = vi.fn();
    const markup = renderToStaticMarkup(
      createElement(GitBranchedMenu, {
        branches: ["main"],
        value: "main",
        disabled: true,
        en: false,
        focusContextKey: "review-session",
        onChange,
      }),
    );
    expect(markup).toContain('data-git-branched-menu="nxui"');
    expect(markup).toContain('data-testid="git-compare-branch-trigger"');
    expect(markup).toContain('aria-label="选择比较分支"');
    expect(markup).toContain('disabled=""');
    expect(markup).not.toMatch(/checkout|createBranch|switchBranch/);
    expect(onChange).not.toHaveBeenCalled();
  });
  it("renders actual escaped refs with selected state and SVG branch/reach paths", () => {
    const markup = renderToStaticMarkup(
      createElement(GitBranchedReferenceTree, {
        rows: ["main", "fix/a<b"],
        value: "fix/a<b",
        highlighted: -1,
        onHighlight: () => undefined,
        onSelect: () => undefined,
      }),
    );
    expect(markup).toContain("height:84px");
    expect(markup).toContain('data-git-reference="fix/a&lt;b"');
    expect(markup.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(markup.match(/class="git-branched-menu__reach"/g)).toHaveLength(2);
    expect(markup.match(/data-active="true"/g)).toHaveLength(1);
    expect(markup).toContain('d="M 14 0 V 50 A 10 10 0 0 0 24 60 H 32"');
  });
});
