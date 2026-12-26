import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import appSource from "../App.tsx?raw";
import studioSource from "../components/ImageStudio.tsx?raw";
import {
  createDriftWallColumns,
  DRIFT_WALL_COLUMNS,
  DRIFT_WALL_COPIES,
  mountImageStudioDriftWall,
} from "./image-studio-drift-wall";

const flow = vi.hoisted(() => ({
  state: "running" as "running" | "economy" | "paused",
  source: "ac" as "ac" | "battery" | "unknown",
  update: undefined as
    | ((state: "running" | "economy" | "paused", source: "ac" | "battery" | "unknown") => void)
    | undefined,
  mounts: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock("./orbit-flow-lifecycle", () => ({
  mountOrbitFlow: (_layer: HTMLElement, listener: NonNullable<typeof flow.update>) => {
    flow.mounts();
    flow.update = listener;
    listener(flow.state, flow.source);
    return flow.dispose;
  },
}));

class TestMutation {
  static observers: TestMutation[] = [];
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(readonly update: () => void) {
    TestMutation.observers.push(this);
  }
}

describe("image studio Drift Wall", () => {
  let root: { dataset: Record<string, string> };
  let layer: { dataset: Record<string, string> };
  let page: EventTarget & { hidden: boolean };
  let cleanup: (() => void) | undefined;
  const frame = vi.fn();
  const timer = vi.fn();

  beforeEach(() => {
    root = { dataset: { interfaceStyle: "orbit", motion: "full", pageVisible: "true" } };
    layer = { dataset: {} };
    page = Object.assign(new EventTarget(), { hidden: false, documentElement: root });
    flow.state = "running";
    flow.source = "ac";
    flow.update = undefined;
    flow.mounts.mockClear();
    flow.dispose.mockClear();
    frame.mockClear();
    timer.mockClear();
    TestMutation.observers = [];
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", { requestAnimationFrame: frame, setTimeout: timer });
    vi.stubGlobal("MutationObserver", TestMutation);
  });

  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
    vi.unstubAllGlobals();
  });

  const mount = (enabled = true) => {
    cleanup = mountImageStudioDriftWall(layer as unknown as HTMLElement, enabled);
  };
  const mutate = () => {
    for (const observer of TestMutation.observers) observer.update();
  };

  it("retains source round-robin distribution, alternating drift, speed variance and phase", () => {
    const items = Array.from({ length: 15 }, (_, index) => index);
    const columns = createDriftWallColumns(items);
    expect(columns).toHaveLength(DRIFT_WALL_COLUMNS);
    expect(columns[0]?.items).toEqual([0, 5, 10]);
    expect(columns[4]?.items).toEqual([4, 9, 14]);
    expect(columns.map((column) => column.direction)).toEqual([
      "normal",
      "reverse",
      "normal",
      "reverse",
      "normal",
    ]);
    expect(columns[0]?.duration).toBeCloseTo(450 / (42 * 0.865));
    expect(new Set(columns.map((column) => column.duration)).size).toBe(5);
    expect(columns[2]?.phase).toBeCloseTo(0.74);
    expect(columns.flatMap((column) => column.items).sort((a, b) => a - b)).toEqual(items);
    expect(
      columns.reduce((count, column) => count + column.items.length * DRIFT_WALL_COPIES, 0),
    ).toBe(75);
    expect(createDriftWallColumns([]).every((column) => Number.isFinite(column.duration))).toBe(
      true,
    );
  });

  it("keeps an explicitly disabled layer static without subscribing or scheduling", () => {
    mount(false);
    expect(layer.dataset).toMatchObject({ driftState: "paused", driftReason: "workbench-active" });
    expect(flow.mounts).not.toHaveBeenCalled();
    expect(TestMutation.observers).toHaveLength(0);
    expect(frame).not.toHaveBeenCalled();
    expect(timer).not.toHaveBeenCalled();
  });

  it("runs only an eligible CSS layer and pauses immediately on hidden or runtime lifecycle changes", () => {
    mount();
    expect(layer.dataset).toMatchObject({
      driftState: "running",
      driftReason: "idle",
      driftStarted: "true",
    });
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(layer.dataset.driftReason).toBe("hidden");
    expect(layer.dataset.driftState).toBe("paused");
    page.hidden = false;
    flow.update?.("paused", "ac");
    expect(layer.dataset.driftReason).toBe("lifecycle");
    flow.update?.("running", "ac");
    expect(layer.dataset.driftState).toBe("running");
    expect(frame).not.toHaveBeenCalled();
    expect(timer).not.toHaveBeenCalled();
  });

  it("observes motion and style-specific static preferences in both themes", () => {
    mount();
    root.dataset.motion = "off";
    mutate();
    expect(layer.dataset.driftReason).toBe("motion-off");
    root.dataset.motion = "full";
    root.dataset.orbitBackground = "static";
    mutate();
    expect(layer.dataset.driftReason).toBe("static-background");
    root.dataset.interfaceStyle = "simple";
    mutate();
    expect(layer.dataset.driftState).toBe("running");
    root.dataset.pageVisible = "false";
    mutate();
    expect(layer.dataset.driftReason).toBe("hidden");
  });

  it("permits slow confirmed-AC economy but keeps battery and unknown power static", () => {
    flow.state = "economy";
    mount();
    expect(layer.dataset.driftState).toBe("economy");
    for (const source of ["battery", "unknown"] as const) {
      flow.update?.("economy", source);
      expect(layer.dataset).toMatchObject({ driftState: "paused", driftReason: "power-limited" });
      flow.update?.("running", source);
      expect(layer.dataset).toMatchObject({ driftState: "paused", driftReason: "power-limited" });
    }
  });

  it("cleans subscriptions and ignores stale native callbacks after canvas creation", () => {
    mount();
    const observer = TestMutation.observers[0];
    cleanup?.();
    cleanup?.();
    expect(observer?.disconnect).toHaveBeenCalledTimes(1);
    expect(flow.dispose).toHaveBeenCalledTimes(1);
    flow.update?.("running", "ac");
    expect(layer.dataset).toMatchObject({ driftState: "paused", driftReason: "unmounted" });
  });

  it("keeps the wall behind original create and trail entries and removes it for real canvases", () => {
    const source = studioSource;
    expect(source).toMatch(
      /decorativeBackgrounds && !currentDocument\s*\?\s*\(\s*<ImageStudioEmptyBackground\s+mode=\{emptyBackground\}\s+enabled=\{emptyEffectsActive\}/,
    );
    expect(source).toContain("emptyEffectsActive ? <ImageStudioTrail host={viewportRef} /> : null");
    expect(source).toContain('data-testid="image-canvas-new"');
    expect(source).toContain('data-testid="image-canvas-import"');
  });

  it("does not turn background conversations or generation jobs into a studio ambient lock", () => {
    const gate = studioSource.split("const emptyEffectsActive = Boolean(")[1]?.split(");")[0];
    expect(gate).toContain("ambientStyle");
    expect(gate).toContain("active");
    expect(gate).toContain("!currentDocument");
    expect(gate).not.toMatch(/busy|Generation|effectsIdle|backdropIdle/);
    const studio = appSource.split(/<ImageStudio\r?\n/)[1]?.split("/>")[0];
    expect(studio).toContain('surface === "image-studio"');
    expect(studio).not.toContain('surface === "image-studio" ? ambientStyle');
    expect(studio).toContain('preferences.motion !== "off"');
  });
});
