import { describe, expect, it } from "vitest";
import {
  INTERFACE_STYLES,
  isInterfaceStyle,
  isSolidInterfaceStyle,
  normalizeUiPreferences,
  projectLayoutKey,
  resolveProjectLayout,
} from "./ui-preferences";

describe("workspace layout preferences", () => {
  it("starts new focused projects with the navigation and conversation; other layouts open the inspector", () => {
    for (const style of INTERFACE_STYLES) {
      const key = projectLayoutKey("C:/Work/One", style);
      for (const mode of ["chat", "code", "agents"]) {
        const preferences = normalizeUiPreferences({ defaultLayout: mode });
        expect(resolveProjectLayout(preferences, key, style)).toMatchObject({
          mode,
          sidebarOpen: true,
          inspectorOpen: mode !== "chat",
        });
      }
      const saved = normalizeUiPreferences({
        projects: { [key]: { mode: "chat", inspectorOpen: true, inspectorWidth: 523 } },
      });
      expect(resolveProjectLayout(saved, key, style)).toBe(saved.projects[key]);
      expect(saved.projects[key]?.inspectorOpen).toBe(true);
    }
  });
  it("defaults safely and clamps persisted dimensions", () => {
    expect(normalizeUiPreferences(null)).toMatchObject({
      interfaceStyle: "simple",
      defaultLayout: "chat",
      motion: "system",
      orbitStaticBackground: false,
      orbit3dEnabled: true,
      composerRichPaste: true,
      projects: {},
    });
    const result = normalizeUiPreferences({
      defaultLayout: "agents",
      motion: "off",
      projects: {
        project: {
          mode: "code",
          sidebarWidth: -1,
          inspectorWidth: 9999,
          sidebarOpen: false,
          inspectorOpen: true,
        },
        bad: null,
      },
    });
    expect(result.projects.project).toEqual({
      mode: "code",
      sidebarWidth: 220,
      inspectorWidth: 720,
      sidebarOpen: false,
      inspectorOpen: true,
    });
    expect(result.projects.bad).toBeUndefined();
    expect(result.motion).toBe("off");
  });
  it("preserves Light Trails background choices in old saves and round trips", () => {
    const persisted = normalizeUiPreferences({
      interfaceStyle: "orbit",
      orbitStaticBackground: true,
      orbit3dEnabled: false,
    });
    const saved = normalizeUiPreferences(
      { defaultLayout: "code", projects: {} },
      persisted.interfaceStyle,
      persisted.composerRichPaste,
      persisted,
    );
    expect(saved).toMatchObject({ orbitStaticBackground: true, orbit3dEnabled: false });
    expect(normalizeUiPreferences(JSON.parse(JSON.stringify(saved)))).toMatchObject({
      orbitStaticBackground: true,
      orbit3dEnabled: false,
    });
    expect(
      normalizeUiPreferences(
        { orbitStaticBackground: false, orbit3dEnabled: true },
        "orbit",
        true,
        persisted,
      ),
    ).toMatchObject({ orbitStaticBackground: false, orbit3dEnabled: true });
  });
  it("enables formatted paste for old preferences and preserves an explicit opt-out", () => {
    expect(normalizeUiPreferences({}).composerRichPaste).toBe(true);
    expect(normalizeUiPreferences({ composerRichPaste: true }).composerRichPaste).toBe(true);
    const disabled = normalizeUiPreferences({ composerRichPaste: false });
    expect(disabled.composerRichPaste).toBe(false);
    expect(normalizeUiPreferences({ ...disabled, motion: "off" }).composerRichPaste).toBe(false);
    expect(normalizeUiPreferences(JSON.parse(JSON.stringify(disabled))).composerRichPaste).toBe(
      false,
    );
    for (const composerRichPaste of ["false", 0, null, {}, []]) {
      expect(normalizeUiPreferences({ composerRichPaste }).composerRichPaste).toBe(true);
    }
  });
  it("retains disabled formatted paste in legacy saves without overriding explicit changes", () => {
    const persisted = normalizeUiPreferences({
      interfaceStyle: "orbit",
      composerRichPaste: false,
    });
    const legacy = { defaultLayout: "code", motion: "off", projects: {} };
    expect(
      normalizeUiPreferences(legacy, persisted.interfaceStyle, persisted.composerRichPaste),
    ).toMatchObject({
      interfaceStyle: "orbit",
      composerRichPaste: false,
      defaultLayout: "code",
      motion: "off",
    });
    expect(
      normalizeUiPreferences({ ...legacy, composerRichPaste: true }, "orbit", false)
        .composerRichPaste,
    ).toBe(true);
    expect(
      normalizeUiPreferences({ ...legacy, composerRichPaste: false }, "orbit", true)
        .composerRichPaste,
    ).toBe(false);
    expect(
      normalizeUiPreferences({ ...legacy, composerRichPaste: "false" }, "orbit", false)
        .composerRichPaste,
    ).toBe(true);
  });
  it("accepts all four styles and defaults old or invalid saved styles to simple", () => {
    expect(normalizeUiPreferences({}).interfaceStyle).toBe("simple");
    for (const style of INTERFACE_STYLES) {
      expect(normalizeUiPreferences({ interfaceStyle: style }).interfaceStyle).toBe(style);
      expect(isInterfaceStyle(style)).toBe(true);
      const saved = normalizeUiPreferences({ interfaceStyle: style });
      expect(normalizeUiPreferences(JSON.parse(JSON.stringify(saved))).interfaceStyle).toBe(style);
      expect(normalizeUiPreferences({}, style).interfaceStyle).toBe(style);
      expect(isSolidInterfaceStyle(style)).toBe(style === "liangyi" || style === "meizi");
    }
    for (const interfaceStyle of ["unknown", null, false, 2, {}, ["orbit"]]) {
      expect(normalizeUiPreferences({ interfaceStyle }).interfaceStyle).toBe("simple");
      expect(isInterfaceStyle(interfaceStyle)).toBe(false);
      expect(isSolidInterfaceStyle(interfaceStyle)).toBe(false);
    }
  });
  it("keeps new solid-theme layouts independent without changing legacy project keys", () => {
    expect(projectLayoutKey("C:/Work/A", "simple")).toBe("c:\\work\\a");
    const keys = INTERFACE_STYLES.map((style) => projectLayoutKey("C:/Work/A", style));
    expect(new Set(keys).size).toBe(INTERFACE_STYLES.length);
    for (const style of ["liangyi", "meizi"] as const) {
      expect(projectLayoutKey(null, style)).toBe(`@${style}:@unassigned`);
      expect(projectLayoutKey("C:/Work/A", style)).toBe(projectLayoutKey("c:\\work\\a\\", style));
      const preferences = normalizeUiPreferences({
        interfaceStyle: style,
        projects: { [projectLayoutKey("C:/Work/A", style)]: { sidebarWidth: 289 } },
      });
      expect(
        resolveProjectLayout(preferences, projectLayoutKey("C:/Work/A", style), style).sidebarWidth,
      ).toBe(289);
      expect(
        resolveProjectLayout(preferences, projectLayoutKey("C:/Work/B", style), style).sidebarWidth,
      ).toBe(260);
    }
  });
  it("preserves the persisted style for legacy saves without overriding explicit choices", () => {
    const persisted = normalizeUiPreferences({ interfaceStyle: "orbit" });
    const legacy = { defaultLayout: "code", motion: "off", projects: {} };
    const updated = normalizeUiPreferences(legacy, persisted.interfaceStyle);
    expect(updated).toMatchObject({
      interfaceStyle: "orbit",
      defaultLayout: "code",
      motion: "off",
    });
    expect(
      normalizeUiPreferences({ ...legacy, interfaceStyle: "simple" }, "orbit").interfaceStyle,
    ).toBe("simple");
    expect(
      normalizeUiPreferences({ ...legacy, interfaceStyle: "invalid" }, "orbit").interfaceStyle,
    ).toBe("simple");
  });
  it("bounds stored projects and rejects non-finite dimensions", () => {
    const projects = Object.fromEntries(
      Array.from({ length: 300 }, (_, i) => [
        `p${i}`,
        { mode: "invalid", sidebarWidth: Number.NaN, inspectorWidth: Number.POSITIVE_INFINITY },
      ]),
    );
    const result = normalizeUiPreferences({ projects });
    expect(Object.keys(result.projects)).toHaveLength(250);
    expect(result.projects.p299).toMatchObject({
      mode: "chat",
      sidebarWidth: 260,
      inspectorWidth: 460,
    });
  });
  it("keeps legacy layouts unchanged when task panel preferences are absent", () => {
    const legacy = {
      mode: "code",
      sidebarWidth: 228,
      inspectorWidth: 360,
      sidebarOpen: true,
      inspectorOpen: true,
    };
    const saved = normalizeUiPreferences({ projects: { "@orbit:c:\\work": legacy } });
    expect(saved.projects["@orbit:c:\\work"]).toEqual(legacy);
    expect(saved.projects["@orbit:c:\\work"]).not.toHaveProperty("taskPanelHeight");
    expect(saved.projects["@orbit:c:\\work"]).not.toHaveProperty("taskPanelCollapsed");
  });
  it("clamps and rounds valid task panel heights and ignores invalid values", () => {
    const projects = Object.fromEntries(
      [
        ["low", -1],
        ["minimum", 160],
        ["fractional", 255.5],
        ["maximum", 640],
        ["high", 9999],
        ["nan", Number.NaN],
        ["positiveInfinity", Number.POSITIVE_INFINITY],
        ["negativeInfinity", Number.NEGATIVE_INFINITY],
        ["string", "240"],
        ["null", null],
        ["array", [240]],
      ].map(([key, taskPanelHeight]) => [key, { taskPanelHeight }]),
    );
    const normalized = normalizeUiPreferences({ projects }).projects;
    expect(normalized.low?.taskPanelHeight).toBe(160);
    expect(normalized.minimum?.taskPanelHeight).toBe(160);
    expect(normalized.fractional?.taskPanelHeight).toBe(256);
    expect(normalized.maximum?.taskPanelHeight).toBe(640);
    expect(normalized.high?.taskPanelHeight).toBe(640);
    for (const key of ["nan", "positiveInfinity", "negativeInfinity", "string", "null", "array"]) {
      expect(normalized[key]).not.toHaveProperty("taskPanelHeight");
    }
  });
  it("retains only explicit boolean task panel visibility preferences", () => {
    const projects = Object.fromEntries(
      [true, false, "true", 1, null, {}, []].map((taskPanelCollapsed, index) => [
        `p${index}`,
        { taskPanelCollapsed },
      ]),
    );
    const normalized = normalizeUiPreferences({ projects }).projects;
    expect(normalized.p0?.taskPanelCollapsed).toBe(true);
    expect(normalized.p1?.taskPanelCollapsed).toBe(false);
    for (let index = 2; index < 7; index += 1) {
      expect(normalized[`p${index}`]).not.toHaveProperty("taskPanelCollapsed");
    }
  });
  it("maps Windows project spelling consistently without conflating projects", () => {
    expect(projectLayoutKey("C:/Work/MyProject/")).toBe(projectLayoutKey("c:\\work\\myproject"));
    expect(projectLayoutKey(null)).toBe("@unassigned");
    expect(projectLayoutKey("C:/Work/A")).not.toBe(projectLayoutKey("C:/Work/B"));
  });
  it("keeps Light Trails layout choices separate from the original layout", () => {
    expect(projectLayoutKey("C:/Work/A", "orbit")).toBe(projectLayoutKey("c:\\work\\a\\", "orbit"));
    expect(projectLayoutKey("C:/Work/A", "orbit")).not.toBe(projectLayoutKey("C:/Work/A"));
    expect(projectLayoutKey(null, "orbit")).toBe("@orbit:@unassigned");
    const simple = {
      ...normalizeUiPreferences(null),
      projects: {
        [projectLayoutKey("C:/Work/A")]: {
          mode: "chat",
          sidebarWidth: 300,
          inspectorWidth: 600,
          sidebarOpen: false,
          inspectorOpen: false,
        },
        [projectLayoutKey("C:/Work/A", "orbit")]: {
          mode: "code",
          sidebarWidth: 228,
          inspectorWidth: 360,
          sidebarOpen: true,
          inspectorOpen: true,
        },
      },
    };
    const saved = normalizeUiPreferences(simple);
    expect(saved.projects[projectLayoutKey("C:/Work/A")]?.sidebarWidth).toBe(300);
    expect(saved.projects[projectLayoutKey("C:/Work/A", "orbit")]?.sidebarWidth).toBe(228);
  });
  it("round-trips task panel preferences independently for each project and style", () => {
    const simpleKey = projectLayoutKey("C:/Work/A");
    const orbitKey = projectLayoutKey("C:/Work/A", "orbit");
    const otherOrbitKey = projectLayoutKey("C:/Work/B", "orbit");
    const saved = normalizeUiPreferences({
      projects: {
        [simpleKey]: { sidebarWidth: 300 },
        [orbitKey]: { taskPanelHeight: 320.8, taskPanelCollapsed: true },
        [otherOrbitKey]: { taskPanelHeight: 200, taskPanelCollapsed: false },
      },
    });
    const restored = normalizeUiPreferences(JSON.parse(JSON.stringify(saved)));
    expect(restored.projects[simpleKey]).not.toHaveProperty("taskPanelHeight");
    expect(restored.projects[simpleKey]).not.toHaveProperty("taskPanelCollapsed");
    expect(restored.projects[orbitKey]).toMatchObject({
      taskPanelHeight: 321,
      taskPanelCollapsed: true,
    });
    expect(restored.projects[otherOrbitKey]).toMatchObject({
      taskPanelHeight: 200,
      taskPanelCollapsed: false,
    });
  });
});
