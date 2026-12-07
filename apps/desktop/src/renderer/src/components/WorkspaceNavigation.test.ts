import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { commandPaletteCommandAvailable } from "../lib/command-palette-policy";
import { dockMagnification, WorkspaceNavigation } from "./WorkspaceNavigation";

vi.mock("../i18n", () => ({ useLocale: () => "zh" }));

describe("workspace navigation", () => {
  it.each([false, true])("renders one set of real destinations with Orbit %s", (optical) => {
    const markup = renderToStaticMarkup(
      createElement(WorkspaceNavigation, {
        optical,
        motion: true,
        mode: "code",
        surface: "dashboard",
        running: false,
        managingSessions: false,
        onMode: vi.fn(),
        onSurface: vi.fn(),
      }),
    );
    expect(markup.includes('class="workspace-dock"')).toBe(optical);
    for (const id of ["dashboard", "conversation", "workstation", "image-studio"]) {
      expect(markup.split(`data-surface-action="${id}"`)).toHaveLength(2);
    }
    expect(markup).toMatch(/data-surface-action="dashboard"[^>]*aria-pressed="true"/);
    expect(markup).toMatch(/data-surface-action="conversation"[^>]*aria-pressed="false"/);
    expect(markup).toContain('aria-label="Harness 首页"');
    expect(markup.match(/data-testid="agent-mode-(code|work|chat)"/g)).toHaveLength(3);
  });

  it("limits magnification to the pointer's immediate neighbours", () => {
    expect(dockMagnification(0)).toBeCloseTo(1.32);
    expect(dockMagnification(-42)).toBeCloseTo(dockMagnification(42));
    expect(dockMagnification(42)).toBeGreaterThan(1);
    expect(dockMagnification(84)).toBe(1);
    expect(dockMagnification(8192)).toBe(1);
  });

  it.each([false, true])("keeps Agent navigation available during a run in Orbit %s", (optical) => {
    const markup = renderToStaticMarkup(
      createElement(WorkspaceNavigation, {
        optical,
        motion: true,
        mode: "code",
        surface: "conversation",
        running: true,
        managingSessions: false,
        onMode: vi.fn(),
        onSurface: vi.fn(),
      }),
    );
    expect(markup.match(/data-testid="agent-mode-(code|work|chat)"/g)).toHaveLength(3);
    expect(markup).not.toContain("disabled=");
    expect(markup).not.toContain("Stop the current task");
  });

  it("makes the dashboard and release history available before creating a session", () => {
    expect(commandPaletteCommandAvailable("dashboard", null)).toBe(true);
    expect(commandPaletteCommandAvailable("changelog", null)).toBe(true);
    expect(commandPaletteCommandAvailable("terminal", null)).toBe(false);
  });
});
