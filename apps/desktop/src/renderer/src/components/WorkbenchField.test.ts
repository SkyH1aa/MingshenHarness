import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OrbitBackdrop, WorkbenchField } from "./WorkbenchField";

describe("shared decorative workbench field", () => {
  it.each(["liangyi", "meizi"] as const)(
    "never creates a background canvas for solid %s",
    (kind) => {
      expect(renderToStaticMarkup(createElement(WorkbenchField, { kind, waves: true }))).toBe("");
    },
  );
  it("mounts the interactive cube field in Simple without enabling Orbit waves", () => {
    const html = renderToStaticMarkup(
      createElement(WorkbenchField, { kind: "simple", waves: true }),
    );
    expect(html).toContain('class="workbench-field__cubes"');
    expect(html).toContain('data-backdrop="cubes"');
    expect(html).toContain('data-flow-state="paused"');
    expect(html).toContain('data-flow-power-source="unknown"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('width="640" height="384"');
    expect(html).not.toContain("orbit-flow__waves");
  });

  it("keeps source-adapted scene and particle bitmap resolutions fixed on history surfaces", () => {
    const html = renderToStaticMarkup(
      createElement(WorkbenchField, { kind: "orbit", history: true, waves: true }),
    );
    expect(html).toContain('data-inspira-field="particles"');
    expect(html).toContain('data-history="true"');
    expect(html).toContain('data-backdrop="orbit-scenes"');
    expect(html).toContain('data-orbit-scene="pending"');
    expect(html).toContain(
      'class="orbit-scene__canvas" width="768" height="432" data-frame-budget="60"',
    );
    expect(html).not.toContain("orbit-flow__waves");
    expect(html).not.toContain("orbit-flow__filaments");
    expect(html).not.toContain("workbench-field__lattice");
    expect(html).not.toContain("tabindex");
  });

  it("exports a pointer-transparent shell layer independent of conversation activity", () => {
    const html = renderToStaticMarkup(createElement(OrbitBackdrop, { sceneKey: "shell" }));
    expect(html).toContain('data-backdrop="orbit-scenes"');
    expect(html).toContain('data-backdrop-scope="shell"');
    expect(html).toContain('data-history="false"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("tabindex");
  });
});
