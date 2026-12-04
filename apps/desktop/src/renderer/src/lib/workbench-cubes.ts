// The radius-based rotateX/rotateY response and wandering attractor are adapted from
// React Bits Cubes, c83b5e7e026f003af33ff9ebc3d93afb5c86ad22, (c) 2025 David Haz.
// See THIRD_PARTY_NOTICES.md. The projected atlas and bounded scheduler are local.
import { Euler } from "three/src/math/Euler.js";
import { Vector3 } from "three/src/math/Vector3.js";
import type { ScenePowerSource } from "../../../shared/scene-power";
import type { FlowState } from "./orbit-flow-lifecycle";
import { createOrbitRenderPressure, subscribeOrbitFrames } from "./orbit-frame-clock";

const angles = 48;
const tileSize = 96;
const cubePitch = 62;
const radius = 3.6;
const unit = [-1, 1];
const vertices = unit.flatMap((z) => unit.flatMap((y) => unit.map((x) => new Vector3(x, y, z))));
const faces = [
  { points: [4, 5, 7, 6], normal: new Vector3(0, 0, 1), tone: 0 },
  { points: [0, 4, 6, 2], normal: new Vector3(-1, 0, 0), tone: 1 },
  { points: [0, 1, 5, 4], normal: new Vector3(0, -1, 0), tone: 2 },
];

function paintAtlas(day: boolean) {
  const atlas = document.createElement("canvas");
  atlas.width = tileSize * angles;
  atlas.height = tileSize;
  const ctx = atlas.getContext("2d");
  if (!ctx) return null;
  const tones = day ? ["#f4f4f4", "#bbbbbb", "#d7d7d7"] : ["#212121", "#474747", "#343434"];
  ctx.strokeStyle = day ? "#a5a5a5" : "#575757";
  ctx.lineWidth = 1.35;
  ctx.lineJoin = "round";
  for (let i = 0; i < angles; i++) {
    const angle = 0.055 + (0.72 * i) / (angles - 1);
    const rotation = new Euler(-angle, angle, 0, "XYZ");
    const points = vertices.map((v) => v.clone().applyEuler(rotation));
    const center = i * tileSize + tileSize / 2;
    for (const face of faces) {
      if (face.normal.clone().applyEuler(rotation).z <= 0) continue;
      ctx.beginPath();
      for (const [k, index] of face.points.entries()) {
        const point = points[index];
        if (!point) continue;
        const x = center + point.x * 25.5;
        const y = tileSize / 2 - point.y * 25.5;
        if (k === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = tones[face.tone] ?? tones[0] ?? "#808080";
      ctx.fill();
      ctx.stroke();
    }
  }
  return atlas;
}

export function cubeTilt(column: number, row: number, x: number, y: number) {
  const dx = column - x;
  const dy = row - y;
  const squared = dx * dx + dy * dy;
  return squared < radius * radius ? 1 - Math.sqrt(squared) / radius : 0;
}

export function cubeLayout(width: number, height: number) {
  return {
    pitch: cubePitch,
    columns: Math.ceil(width / cubePitch),
    rows: Math.ceil(height / cubePitch),
  };
}

export function mountWorkbenchCubes(canvas: HTMLCanvasElement, _history: boolean) {
  const surface = canvas.parentElement?.parentElement;
  const ctx = canvas.getContext("2d");
  let state: FlowState = "paused";
  let source: ScenePowerSource = "unknown";
  let atlas: HTMLCanvasElement | null = null;
  let basePattern: CanvasPattern | null = null;
  let baseDirty = true;
  let disposed = false;
  let rect: DOMRect | undefined;
  let activeTime = 0;
  let lastTime: number | undefined;
  let day: boolean | undefined;
  let size = cubeLayout(1, 1);
  let previous = new Map<number, number>();
  let cursor: { x: number; y: number; at: number } | undefined;
  let ripple: typeof cursor;
  let hotspot: { x: number; y: number } | undefined;
  let pressureReduced = false;
  let paintedFrames = 0;
  let changedFrames = 0;
  let basePaints = 0;
  let dirtyTiles = 0;
  let maxTilesPerFrame = 0;
  let maxCandidateCells = 0;
  let lastElapsedMs = 0;
  let maxElapsedMs = 0;
  let maxDrawMs = 0;
  const canMove = () => state !== "paused";
  const rate = () => (state === "running" && source === "ac" ? 60 : 30);
  const reducedDetail = () => rate() < 60 || pressureReduced;
  const animationCellLimit = () => (reducedDetail() ? 14 * 10 : 19 * 14);
  const pressure = createOrbitRenderPressure();
  const frames = subscribeOrbitFrames(() => draw());

  function measure() {
    const oldRect = rect;
    rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const scale = Math.min(window.devicePixelRatio || 1, 1.5, 1440 / rect.width, 960 / rect.height);
    const width = Math.max(1, Math.round(rect.width * scale));
    const height = Math.max(1, Math.round(rect.height * scale));
    const nextSize = cubeLayout(rect.width, rect.height);
    if (
      width === canvas.width &&
      height === canvas.height &&
      oldRect?.width === rect.width &&
      oldRect.height === rect.height &&
      size.pitch === nextSize.pitch
    )
      return;
    size = nextSize;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    previous.clear();
    baseDirty = true;
  }

  function draw(force = false) {
    if (!ctx || disposed || (state === "paused" && !force) || !rect?.width || !rect.height) return;
    const now = performance.now();
    const elapsed = state === "paused" || lastTime === undefined ? 0 : Math.max(0, now - lastTime);
    activeTime += elapsed;
    lastTime = state === "paused" ? undefined : now;
    lastElapsedMs = elapsed;
    maxElapsedMs = Math.max(maxElapsedMs, elapsed);
    const nextDay = document.documentElement.dataset.theme === "day";
    if (!atlas || day !== nextDay) {
      day = nextDay;
      atlas = paintAtlas(day);
      basePattern = null;
      if (atlas) {
        const base = document.createElement("canvas");
        base.width = tileSize;
        base.height = tileSize;
        const context = base.getContext("2d");
        if (context) {
          context.drawImage(atlas, 0, 0, tileSize, tileSize, 0, 0, tileSize, tileSize);
          basePattern = ctx.createPattern(base, "repeat");
        }
      }
      previous.clear();
      baseDirty = true;
    }
    if (!atlas || !basePattern) return;
    const projection = atlas;
    paintedFrames++;
    const { columns, rows, pitch } = size;
    const t = activeTime / 1000;
    const reading = surface?.dataset.simpleReading === "true";
    const leftY = reading ? (0.5 + 0.44 * Math.sin(t * 0.76)) * (rows - 1) : 0;
    const rightY = reading ? (0.5 + 0.44 * Math.cos(t * 0.69)) * (rows - 1) : 0;
    const pointer = cursor && now - cursor.at < 1800 ? cursor : undefined;
    const targetX = pointer?.x ?? (0.5 + 0.41 * Math.sin(t * 0.57 - 1.1)) * (columns - 1);
    const targetY = pointer?.y ?? (0.5 + 0.38 * Math.sin(t * 0.87 + 0.8)) * (rows - 1);
    hotspot ??= { x: targetX, y: targetY };
    const blend = 1 - Math.exp(-elapsed / 36);
    hotspot.x += (targetX - hotspot.x) * blend;
    hotspot.y += (targetY - hotspot.y) * blend;
    const ring = ripple && now - ripple.at < 850 ? ripple : undefined;
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    let changed = baseDirty;
    if (baseDirty) {
      basePattern.setTransform({ a: (pitch * scaleX) / tileSize, d: (pitch * scaleY) / tileSize });
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = basePattern;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      basePaints++;
      baseDirty = false;
    }
    const candidates = new Set<number>();
    const addRegion = (x: number, y: number, reach: number) => {
      const left = Math.max(0, Math.ceil(x - reach));
      const right = Math.min(columns - 1, Math.floor(x + reach));
      const top = Math.max(0, Math.ceil(y - reach));
      const bottom = Math.min(rows - 1, Math.floor(y + reach));
      for (let row = top; row <= bottom; row++) {
        for (let col = left; col <= right; col++) candidates.add(row * columns + col);
      }
    };
    addRegion(hotspot.x, hotspot.y, radius);
    if (ring) addRegion(ring.x, ring.y, (now - ring.at) / 100 + 1);
    if (reading) {
      addRegion(0, leftY, radius);
      addRegion(columns - 1, rightY, radius);
    }
    maxCandidateCells = Math.max(maxCandidateCells, candidates.size);
    const active: { index: number; frame: number }[] = [];
    for (const index of candidates) {
      const col = index % columns;
      const row = Math.floor(index / columns);
      const distance = ring ? Math.hypot(col - ring.x, row - ring.y) : 0;
      const impulse = ring
        ? Math.max(0, 1 - Math.abs(distance - (now - ring.at) / 100)) * (1 - (now - ring.at) / 850)
        : 0;
      const edge = Math.min(col, columns - 1 - col);
      const edgeTilt = reading
        ? 0.78 * cubeTilt(edge, row, 0, col < columns / 2 ? leftY : rightY)
        : 0;
      const frame = Math.round(
        (angles - 1) * Math.max(cubeTilt(col, row, hotspot.x, hotspot.y), impulse, edgeTilt),
      );
      if (frame) active.push({ index, frame });
    }
    active.sort((first, second) => second.frame - first.frame);
    const next = new Map<number, number>();
    let tiles = 0;
    const paintTile = (index: number, frame: number) => {
      const col = index % columns;
      const row = Math.floor(index / columns);
      const left = col * pitch * scaleX;
      const top = row * pitch * scaleY;
      const width = pitch * scaleX;
      const height = pitch * scaleY;
      ctx.clearRect(left, top, width, height);
      ctx.drawImage(projection, frame * tileSize, 0, tileSize, tileSize, left, top, width, height);
      tiles++;
    };
    for (const { index, frame } of active.slice(0, animationCellLimit())) {
      next.set(index, frame);
      if (previous.get(index) !== frame) paintTile(index, frame);
    }
    for (const index of previous.keys()) {
      if (!next.has(index)) paintTile(index, 0);
    }
    previous = next;
    dirtyTiles += tiles;
    maxTilesPerFrame = Math.max(maxTilesPerFrame, tiles);
    changed ||= tiles > 0;
    if (changed) changedFrames++;
    const drawMs = Math.max(0, performance.now() - now);
    maxDrawMs = Math.max(maxDrawMs, drawMs);
    if (state !== "paused") pressureReduced = pressure.sample(elapsed, drawMs, rate());
  }

  function track(event: PointerEvent) {
    if (!rect || !canMove() || event.pointerType !== "mouse" || event.buttons > 1) return;
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return;
    cursor = { x: x / size.pitch - 0.5, y: y / size.pitch - 0.5, at: performance.now() };
    if (event.type === "pointerup" && event.button === 0) ripple = cursor;
  }
  const leave = () => {
    cursor = undefined;
  };
  const resize = new ResizeObserver(() => {
    if (disposed) return;
    measure();
    if (state === "paused" && baseDirty) draw(true);
  });
  resize.observe(canvas);
  function setState(next: FlowState, power: ScenePowerSource) {
    if (disposed) return;
    if (next === state && source === power) {
      if (next === "paused" && !atlas) {
        measure();
        draw(true);
      }
      return;
    }
    const wasPaused = state === "paused";
    state = next;
    source = power;
    frames.setRate(next === "paused" ? 0 : rate());
    if (next === "paused") {
      lastTime = undefined;
      cursor = undefined;
      ripple = undefined;
      hotspot = undefined;
      pressure.reset();
      pressureReduced = false;
      if (!atlas) {
        measure();
        draw(true);
      }
      return;
    }
    measure();
    if (wasPaused) draw();
  }
  surface?.addEventListener("pointermove", track, { passive: true });
  surface?.addEventListener("pointerup", track, { passive: true });
  surface?.addEventListener("pointerleave", leave, { passive: true });
  function getMetrics() {
    return {
      paintedFrames,
      changedFrames,
      basePaints,
      dirtyTiles,
      maxTilesPerFrame,
      maxCandidateCells,
      activeTimeMs: activeTime,
      lastElapsedMs,
      maxElapsedMs,
      maxDrawMs,
      targetRate: state === "paused" ? 0 : rate(),
      pitch: size.pitch,
      columns: size.columns,
      rows: size.rows,
      rasterWidth: canvas.width,
      rasterHeight: canvas.height,
      rasterScale: rect?.width ? canvas.width / rect.width : 0,
      rasterScaleY: rect?.height ? canvas.height / rect.height : 0,
      cells: size.columns * size.rows,
      animatedCells: previous.size,
      animationCellLimit: animationCellLimit(),
      reducedDetail: reducedDetail(),
      reducedGeometry: false,
      disposed,
    } as const;
  }
  Object.defineProperty(canvas, "__mingshenCubesMetrics", {
    value: getMetrics,
    configurable: true,
  });
  return {
    setState,
    getMetrics,
    dispose() {
      if (disposed) return;
      setState("paused", "unknown");
      disposed = true;
      frames.dispose();
      resize.disconnect();
      surface?.removeEventListener("pointermove", track);
      surface?.removeEventListener("pointerup", track);
      surface?.removeEventListener("pointerleave", leave);
      if (Object.getOwnPropertyDescriptor(canvas, "__mingshenCubesMetrics")?.value === getMetrics)
        Reflect.deleteProperty(canvas, "__mingshenCubesMetrics");
      atlas = null;
      basePattern = null;
      previous.clear();
    },
  };
}
