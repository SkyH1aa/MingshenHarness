import * as THREE from "three";

const DURATION_MS = 1200;
const FRAME_INTERVAL_MS = 40;

/** Renders a short entrance to a 2D snapshot, then disposes all WebGL resources. */
export function startOrbitScene(
  canvas: HTMLCanvasElement,
  done: (rendered: boolean) => void,
  animate = true,
): () => void {
  const snapshot = canvas.getContext("2d");
  if (!snapshot) {
    queueMicrotask(() => done(false));
    return () => undefined;
  }
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      powerPreference: "low-power",
    });
  } catch {
    queueMicrotask(() => done(false));
    return () => undefined;
  }
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  let frame = 0;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (frame) cancelAnimationFrame(frame);
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  };
  try {
    renderer.setPixelRatio(1);
    renderer.setSize(canvas.width, canvas.height, false);
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-3.15, 3.15, 1.772, -1.772, 0.1, 30);
    camera.position.z = 10;
    const instrument = new THREE.Group();
    instrument.position.set(0, 0, 0);
    scene.add(instrument);
    const palette = getComputedStyle(document.documentElement);
    const primary = palette.getPropertyValue("--v9-signal").trim() || "#75a9ff";
    const secondary = palette.getPropertyValue("--v9-signal-2").trim() || "#aa8bff";
    const day = document.documentElement.dataset.theme === "day";
    const clear = new THREE.Color(day ? "#daeaff" : "#eae5ff");
    const tint = new THREE.Color(primary);
    const refraction = new THREE.Color(secondary);

    scene.add(new THREE.AmbientLight(0xffffff, day ? 1.6 : 1.9));
    const key = new THREE.DirectionalLight(0xffffff, 3.4);
    key.position.set(-3, 5, 6);
    const rim = new THREE.DirectionalLight(secondary, 2.5);
    rim.position.set(4, -2, 3);
    scene.add(key, rim);

    const addCaustic = (
      orbit: THREE.Group,
      radius: number,
      arc: number,
      phase: number,
      color: THREE.Color,
    ) => {
      const geometry = new THREE.TorusGeometry(radius, 0.012, 3, 48, arc);
      const material = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: day ? 0.87 : 0.96,
        depthWrite: false,
      });
      geometries.push(geometry);
      materials.push(material);
      const crest = new THREE.Mesh(geometry, material);
      crest.rotation.z = phase;
      crest.position.z = 0.039;
      orbit.add(crest);
    };

    const addOrbit = (radius: number, tilt: number, phase: number) => {
      const orbit = new THREE.Group();
      orbit.rotation.set(1.11, 0, tilt, "ZXY");
      instrument.add(orbit);
      const profile = [
        [-0.088, 0],
        [-0.057, -0.036],
        [0.057, -0.036],
        [0.088, 0],
        [0.057, 0.036],
        [-0.057, 0.036],
      ] as const;
      const positions: number[] = [];
      const colors: number[] = [];
      const segments = 96;
      for (let segment = 0; segment < segments; segment += 1) {
        const angle = (segment / segments) * Math.PI * 2;
        const nextAngle = ((segment + 1) / segments) * Math.PI * 2;
        for (const [facet, point] of profile.entries()) {
          const nextPoint = profile[(facet + 1) % profile.length] ?? profile[0];
          const shade = (facet === 1 || facet === 4 ? tint : refraction)
            .clone()
            .lerp(clear, facet === 4 ? 0.78 : facet === 2 || facet === 5 ? 0.48 : 0.12);
          const glint = Math.max(0, Math.cos(angle - phase)) ** 14;
          shade.lerp(clear, glint * 0.86);
          for (const [pointAngle, profilePoint] of [
            [angle, point],
            [nextAngle, point],
            [nextAngle, nextPoint],
            [angle, point],
            [nextAngle, nextPoint],
            [angle, nextPoint],
          ] as const) {
            const [radial, depth] = profilePoint;
            positions.push(
              Math.cos(pointAngle) * (radius + radial),
              Math.sin(pointAngle) * (radius + radial),
              depth,
            );
            colors.push(shade.r, shade.g, shade.b);
          }
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometries.push(geometry);
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
      geometry.computeVertexNormals();
      const material = new THREE.MeshPhysicalMaterial({
        vertexColors: true,
        transparent: true,
        opacity: day ? 0.76 : 0.68,
        roughness: 0.16,
        metalness: 0.12,
        clearcoat: 1,
        clearcoatRoughness: 0.1,
        side: THREE.DoubleSide,
        depthWrite: false,
        flatShading: true,
      });
      materials.push(material);
      const band = new THREE.Mesh(geometry, material);
      band.name = "prismatic-orbit";
      orbit.add(band);
      addCaustic(
        orbit,
        radius + 0.058,
        Math.PI * 0.76,
        phase,
        (day ? refraction : clear).clone().lerp(tint, 0.18),
      );
      addCaustic(
        orbit,
        radius - 0.059,
        Math.PI * 0.43,
        phase + Math.PI,
        refraction.clone().lerp(clear, day ? 0.16 : 0.54),
      );
    };
    addOrbit(1.7, -0.08, 0.32);
    addOrbit(1.68, Math.PI / 3, 2.4);
    addOrbit(1.66, -Math.PI / 3, 4.2);

    const nucleusGeometry = new THREE.IcosahedronGeometry(0.255, 0);
    geometries.push(nucleusGeometry);
    const nucleusMaterial = new THREE.MeshPhysicalMaterial({
      color: clear,
      emissive: tint,
      emissiveIntensity: day ? 0.16 : 0.48,
      metalness: 0.22,
      roughness: 0.18,
      clearcoat: 1,
      flatShading: true,
    });
    materials.push(nucleusMaterial);
    const nucleus = new THREE.Mesh(nucleusGeometry, nucleusMaterial);
    nucleus.name = "faceted-nucleus";
    nucleus.rotation.set(0.3, 0.55, 0.18);
    instrument.add(nucleus);
    const edges = new THREE.EdgesGeometry(nucleusGeometry);
    const edgeMaterial = new THREE.LineBasicMaterial({
      color: day ? primary : "#f3f1ff",
      transparent: true,
      opacity: day ? 0.52 : 0.68,
    });
    geometries.push(edges);
    materials.push(edgeMaterial);
    nucleus.add(new THREE.LineSegments(edges, edgeMaterial));

    let start: number | undefined;
    let lastDraw = -FRAME_INTERVAL_MS;
    const duration = animate ? DURATION_MS : 0;
    const draw = (time: number) => {
      if (disposed) return;
      start ??= time;
      const elapsed = time - start;
      try {
        if (time - lastDraw >= FRAME_INTERVAL_MS || elapsed >= duration) {
          lastDraw = time;
          const progress = duration === 0 ? 1 : Math.min(1, elapsed / duration);
          instrument.rotation.y = -0.18 + (1 - (1 - progress) ** 3) * 0.24;
          renderer.render(scene, camera);
          snapshot.clearRect(0, 0, canvas.width, canvas.height);
          snapshot.drawImage(renderer.domElement, 0, 0);
        }
        if (elapsed < duration) frame = requestAnimationFrame(draw);
        else {
          dispose();
          done(true);
        }
      } catch {
        dispose();
        done(false);
      }
    };
    frame = requestAnimationFrame(draw);
    return dispose;
  } catch {
    dispose();
    queueMicrotask(() => done(false));
    return () => undefined;
  }
}
