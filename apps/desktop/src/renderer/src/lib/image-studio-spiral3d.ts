import * as THREE from "three";
import { STUDIO_BACKGROUND_FPS } from "./image-studio-backgrounds";
import type { FlowState } from "./orbit-flow-lifecycle";

/** NxUI / Harsh Jadhav Componentry (MIT): bounded helical planes, wrapped travel and curved cards. */
export function createStudioSpiral3d(
  layer: HTMLElement,
  initialState: FlowState,
  present: (visible: boolean) => void,
) {
  const canvas = document.createElement("canvas");
  canvas.className = "image-studio-scene__canvas";
  layer.appendChild(canvas);
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: false,
      powerPreference: "low-power",
    });
  } catch {
    canvas.remove();
    present(false);
    return undefined;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(44, 1, 0.1, 100);
  camera.position.z = 10;
  const geometry = new THREE.PlaneGeometry(1, 1, 12, 1);
  const positions = geometry.getAttribute("position");
  for (let index = 0; index < positions.count; index++) {
    const x = positions.getX(index);
    positions.setZ(index, -x * x * 0.45);
  }
  geometry.computeVertexNormals();
  const images = Array.from(layer.querySelectorAll<HTMLImageElement>("img"));
  const unique = [...new Set(images.map((image) => image.currentSrc || image.src))].slice(0, 3);
  const loader = new THREE.TextureLoader();
  let disposed = false;
  let state: FlowState = initialState;
  let frame = 0;
  let last = 0;
  let progress = 0;
  let paints = 0;
  let readyTextures = 0;
  let contextLost = false;
  const textures = unique.map((src) =>
    loader.load(src, (texture) => {
      if (disposed) {
        texture.dispose();
        return;
      }
      texture.colorSpace = THREE.SRGBColorSpace;
      readyTextures++;
      draw();
    }),
  );
  const materials = textures.map(
    (map) => new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide, transparent: true }),
  );
  const planes = Array.from({ length: 15 }, (_, index) => {
    const material = materials[index % materials.length];
    const plane = new THREE.Mesh(geometry, material);
    scene.add(plane);
    return plane;
  });
  let presented = false;
  function setPresented(visible: boolean) {
    if (presented === visible) return;
    presented = visible;
    present(visible);
  }
  function draw() {
    if (disposed || contextLost || state === "paused" || !readyTextures) return;
    const aspect = Math.max(layer.clientWidth, 1) / Math.max(layer.clientHeight, 1);
    const worldHeight = 2 * Math.tan((44 * Math.PI) / 180 / 2) * 10;
    const worldWidth = worldHeight * aspect;
    planes.forEach((plane, index) => {
      const position = ((((index - progress + 7.5) % 15) + 15) % 15) - 7.5;
      const angle = position * 0.78;
      const depth = (Math.cos(angle) + 1) / 2;
      const scale = 0.74 + depth * 0.26;
      const cardWidth = Math.min(2.3, worldWidth * 0.22);
      plane.position.set(
        Math.sin(angle) * Math.min(2.35, worldWidth * 0.245),
        -position * Math.min(0.64, worldHeight * 0.082),
        Math.cos(angle) * 2.55,
      );
      plane.rotation.y = Math.sin(angle) * -1.12;
      plane.scale.set(cardWidth * scale, (cardWidth / 1.5) * scale, 1);
    });
    renderer.render(scene, camera);
    layer.dataset.backgroundPaints = String(++paints);
    setPresented(true);
  }
  const resize = () => {
    if (disposed) return;
    const width = Math.max(1, layer.clientWidth);
    const height = Math.max(1, layer.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    draw();
  };
  const tick = (now: number) => {
    frame = 0;
    if (disposed || contextLost || state === "paused") return;
    const interval = 1000 / (state === "economy" ? 12 : STUDIO_BACKGROUND_FPS);
    if (!last || now - last >= interval - 0.2) {
      progress += (last ? Math.min((now - last) / 1000, 0.1) : 1 / 30) * 0.3;
      last = now;
      draw();
    }
    frame = window.requestAnimationFrame(tick);
  };
  const loseContext = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    last = 0;
    setPresented(false);
  };
  const restoreContext = () => {
    if (disposed) return;
    contextLost = false;
    resize();
    if (state !== "paused" && !frame) frame = window.requestAnimationFrame(tick);
  };
  canvas.addEventListener("webglcontextlost", loseContext);
  canvas.addEventListener("webglcontextrestored", restoreContext);
  const observer = new ResizeObserver(resize);
  observer.observe(layer);
  resize();
  return {
    update(next: FlowState) {
      state = next;
      if (next === "paused") {
        setPresented(false);
        if (frame) window.cancelAnimationFrame(frame);
        frame = 0;
        last = 0;
      } else if (!contextLost && !frame) frame = window.requestAnimationFrame(tick);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (frame) window.cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener("webglcontextlost", loseContext);
      canvas.removeEventListener("webglcontextrestored", restoreContext);
      for (const texture of textures) texture.dispose();
      for (const material of materials) material.dispose();
      geometry.dispose();
      scene.clear();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
