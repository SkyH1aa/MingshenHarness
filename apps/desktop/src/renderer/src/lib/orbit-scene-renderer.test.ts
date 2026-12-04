import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const resources = vi.hoisted(() => ({
  createRenderer: vi.fn(),
  pixelRatio: vi.fn(),
  size: vi.fn(),
  draw: vi.fn(),
  disposeRenderer: vi.fn(),
  loseContext: vi.fn(),
  disposeGeometry: vi.fn(),
  disposeMaterial: vi.fn(),
}));

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>();
  return {
    ...actual,
    WebGLRenderer: class {
      constructor(options: unknown) {
        resources.createRenderer(options);
      }
      domElement = {};
      setPixelRatio = resources.pixelRatio;
      setSize = resources.size;
      setClearColor() {}
      render = resources.draw;
      dispose = resources.disposeRenderer;
      forceContextLoss = resources.loseContext;
    },
  };
});

describe("Light Trails renderer resources", () => {
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  let canvas: HTMLCanvasElement;
  let snapshot: { clearRect: ReturnType<typeof vi.fn>; drawImage: ReturnType<typeof vi.fn> };
  let root: { dataset: { theme: string } };

  const sceneResources = () => {
    const scene = resources.draw.mock.calls[0]?.[0] as THREE.Scene | undefined;
    if (!scene) throw new Error("Scene has not rendered");
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh || object instanceof THREE.LineSegments)) return;
      geometries.add(object.geometry);
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        materials.add(material);
      }
    });
    return { scene, geometries, materials };
  };

  const expectReleased = () => {
    const owned = sceneResources();
    expect(owned.geometries.size).toBeGreaterThan(0);
    expect(resources.disposeGeometry).toHaveBeenCalledTimes(owned.geometries.size);
    expect(resources.disposeMaterial).toHaveBeenCalledTimes(owned.materials.size);
    expect(resources.disposeRenderer).toHaveBeenCalledTimes(1);
    expect(resources.loseContext).toHaveBeenCalledTimes(1);
  };

  const step = (time: number) => {
    const entry = frames.entries().next().value;
    if (!entry) throw new Error("No frame scheduled");
    frames.delete(entry[0]);
    entry[1](time);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(THREE.BufferGeometry.prototype, "dispose").mockImplementation(
      resources.disposeGeometry,
    );
    vi.spyOn(THREE.Material.prototype, "dispose").mockImplementation(resources.disposeMaterial);
    frames.clear();
    nextFrame = 0;
    snapshot = { clearRect: vi.fn(), drawImage: vi.fn() };
    canvas = {
      width: 640,
      height: 360,
      getContext: () => snapshot,
    } as unknown as HTMLCanvasElement;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const id = ++nextFrame;
      frames.set(id, callback);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    root = { dataset: { theme: "night" } };
    vi.stubGlobal("document", { documentElement: root });
    vi.stubGlobal("getComputedStyle", () => ({
      getPropertyValue: (property: string) => (property === "--v9-signal" ? "#7be5d0" : "#8ac9f7"),
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("stops after the entrance and releases its WebGL scene", async () => {
    const { startOrbitScene } = await import("./orbit-scene-renderer");
    const done = vi.fn();
    const dispose = startOrbitScene(canvas, done);
    step(0);
    step(40);
    step(1200);
    expect(snapshot.drawImage).toHaveBeenCalledTimes(3);
    expectReleased();
    expect(resources.createRenderer).toHaveBeenCalledWith({
      alpha: true,
      antialias: true,
      powerPreference: "low-power",
    });
    expect(resources.pixelRatio).toHaveBeenCalledWith(1);
    expect(resources.size).toHaveBeenCalledWith(640, 360, false);
    expect(done).toHaveBeenCalledWith(true);
    expect(frames.size).toBe(0);
    dispose();
    expect(resources.disposeRenderer).toHaveBeenCalledTimes(1);
  });

  it("cleans up and reports an unavailable scene if drawing fails", async () => {
    const { startOrbitScene } = await import("./orbit-scene-renderer");
    const done = vi.fn();
    resources.draw.mockImplementationOnce(() => {
      throw new Error("WebGL unavailable");
    });
    startOrbitScene(canvas, done);
    step(0);
    expect(done).toHaveBeenCalledWith(false);
    expectReleased();
    expect(frames.size).toBe(0);
  });

  it("cancels a running entrance without reporting a completed frame", async () => {
    const { startOrbitScene } = await import("./orbit-scene-renderer");
    const done = vi.fn();
    const dispose = startOrbitScene(canvas, done);
    step(0);
    dispose();
    expectReleased();
    expect(done).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
  });

  it("renders a history backdrop in exactly one frame and releases WebGL", async () => {
    const { startOrbitScene } = await import("./orbit-scene-renderer");
    const done = vi.fn();
    startOrbitScene(canvas, done, false);
    step(0);
    expect(resources.draw).toHaveBeenCalledTimes(1);
    expect(snapshot.drawImage).toHaveBeenCalledTimes(1);
    expect(resources.disposeRenderer).toHaveBeenCalledTimes(1);
    expect(resources.loseContext).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(true);
    expect(frames.size).toBe(0);
  });

  it("builds three solid bevelled bands with short caustics and a small faceted nucleus", async () => {
    const { startOrbitScene } = await import("./orbit-scene-renderer");
    const dispose = startOrbitScene(canvas, vi.fn());
    step(0);
    const { scene } = sceneResources();
    const bands: THREE.Mesh[] = [];
    scene.traverse((object) => {
      if (object instanceof THREE.Mesh && object.name === "prismatic-orbit") bands.push(object);
    });
    expect(bands).toHaveLength(3);
    for (const band of bands) {
      const positions = band.geometry.getAttribute("position");
      const colors = band.geometry.getAttribute("color");
      expect(positions.count).toBe(96 * 6 * 6);
      expect(colors.count).toBe(positions.count);
      expect(band.geometry.getAttribute("normal").count).toBe(positions.count);
      expect(new Set(colors.array).size).toBeGreaterThan(20);
      expect(band.material).toMatchObject({
        type: "MeshPhysicalMaterial",
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        flatShading: true,
      });
    }
    const nucleus = scene.getObjectByName("faceted-nucleus") as THREE.Mesh;
    expect(nucleus.geometry).toBeInstanceOf(THREE.IcosahedronGeometry);
    expect((nucleus.geometry as THREE.IcosahedronGeometry).parameters.radius).toBe(0.255);
    const arcs: THREE.TorusGeometry[] = [];
    scene.traverse((object) => {
      if (object instanceof THREE.Mesh && object.geometry instanceof THREE.TorusGeometry) {
        arcs.push(object.geometry);
      }
    });
    expect(arcs).toHaveLength(6);
    expect(arcs.every((arc) => arc.parameters.arc < Math.PI)).toBe(true);
    dispose();
    expectReleased();
  });

  it("uses darker glass and a restrained nucleus for the day palette", async () => {
    const { startOrbitScene } = await import("./orbit-scene-renderer");
    root.dataset.theme = "day";
    startOrbitScene(canvas, vi.fn(), false);
    step(0);
    const { scene } = sceneResources();
    const band = scene.getObjectByName("prismatic-orbit") as THREE.Mesh;
    const nucleus = scene.getObjectByName("faceted-nucleus") as THREE.Mesh;
    expect(band.material).toMatchObject({ opacity: 0.76 });
    expect(nucleus.material).toMatchObject({ emissiveIntensity: 0.16 });
    expectReleased();
  });

  it("throttles the finite entrance to 25fps without starting a permanent render loop", async () => {
    const { startOrbitScene } = await import("./orbit-scene-renderer");
    const done = vi.fn();
    startOrbitScene(canvas, done);
    step(0);
    step(16);
    step(39);
    expect(resources.draw).toHaveBeenCalledTimes(1);
    step(40);
    expect(resources.draw).toHaveBeenCalledTimes(2);
    step(1200);
    expect(resources.draw).toHaveBeenCalledTimes(3);
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
    expect(frames.size).toBe(0);
    expectReleased();
  });

  it("does not create WebGL when a 2D snapshot is unavailable", async () => {
    const { startOrbitScene } = await import("./orbit-scene-renderer");
    canvas.getContext = (() => null) as HTMLCanvasElement["getContext"];
    const done = vi.fn();
    const dispose = startOrbitScene(canvas, done);
    await Promise.resolve();
    dispose();
    expect(done).toHaveBeenCalledExactlyOnceWith(false);
    expect(resources.createRenderer).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
  });
});
