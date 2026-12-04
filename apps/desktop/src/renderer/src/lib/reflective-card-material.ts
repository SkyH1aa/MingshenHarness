/** ReflectiveCard PLATE lighting adapted from react-bits@5427a690 (MIT + Commons Clause).
 * Retains erf/band/strip, softbox key/top/side and room environment; no camera, video or WebGL. */
export const REFLECTIVE_ENVIRONMENT_SIZE = { width: 96, height: 64 } as const;

function erf(value: number): number {
  const square = value * value;
  return (
    Math.sign(value) *
    Math.sqrt(1 - Math.exp((-square * (1.2732395 + 0.147 * square)) / (1 + 0.147 * square)))
  );
}

function band(value: number, halfWidth: number, sigma: number): number {
  const spread = Math.SQRT2 * Math.max(sigma, 0.0001);
  return 0.5 * (erf((value + halfWidth) / spread) - erf((value - halfWidth) / spread));
}

function strip(
  x: number,
  y: number,
  centerX: number,
  centerY: number,
  halfWidth: number,
  sigmaX: number,
  sigmaY: number,
): number {
  const length = Math.hypot(0.5, 0.86);
  const normalX = -0.86 / length;
  const normalY = 0.5 / length;
  return band(
    (x - centerX) * normalX + (y - centerY) * normalY,
    halfWidth,
    Math.hypot(sigmaX * normalX, sigmaY * normalY),
  );
}

function smoothstep(low: number, high: number, value: number): number {
  const normalized = Math.max(0, Math.min(1, (value - low) / (high - low)));
  return normalized * normalized * (3 - 2 * normalized);
}

export function sampleReflectiveEnvironment(x: number, y: number) {
  const sigmaX = 0.016;
  const sigmaY = 0.035;
  const key = strip(x, y, -0.1, -0.16, 0.022, sigmaX + 0.018, sigmaY + 0.018);
  const top = band(y + 0.6, 0.12, sigmaY + 0.05);
  const side = band(x - 0.46, 0.05, sigmaX + 0.05);
  const softbox = key + top * 0.8 + side * 0.35;
  const flag = strip(x, y, 0.24, -0.02, 0.09, sigmaX + 0.08, sigmaY + 0.08);
  const room = (0.85 + (0.12 - 0.85) * smoothstep(-0.55, 0.5, y)) * (1 - 0.6 * flag);
  return { key, top, side, softbox, room };
}

export function reflectiveEnvironmentPixels(): Uint8ClampedArray {
  const { width, height } = REFLECTIVE_ENVIRONMENT_SIZE;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const sample = sampleReflectiveEnvironment(
        ((column + 0.5) / width - 0.5) * 1.6,
        ((row + 0.5) / height - 0.5) * 1.4,
      );
      const light = sample.softbox * 0.27 + (sample.room - 0.5) * 0.12;
      const index = (row * width + column) * 4;
      const tone = light >= 0 ? 255 : 0;
      pixels[index] = tone;
      pixels[index + 1] = tone;
      pixels[index + 2] = tone;
      pixels[index + 3] = Math.round(Math.min(0.3, Math.abs(light)) * 255);
    }
  }
  return pixels;
}

/** A single 24KiB source raster per Orbit window, shared by every card. */
export function installReflectiveEnvironment(): () => void {
  if (
    typeof document === "undefined" ||
    typeof document.createElement !== "function" ||
    document.documentElement.dataset.interfaceStyle !== "orbit"
  )
    return () => undefined;
  const root = document.documentElement;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = REFLECTIVE_ENVIRONMENT_SIZE.width;
    canvas.height = REFLECTIVE_ENVIRONMENT_SIZE.height;
    const context = canvas.getContext("2d");
    if (!context) return () => undefined;
    const image = context.createImageData(canvas.width, canvas.height);
    image.data.set(reflectiveEnvironmentPixels());
    context.putImageData(image, 0, 0);
    root.style.setProperty(
      "--om-reflective-environment",
      `url("${canvas.toDataURL("image/png")}")`,
    );
    canvas.width = 0;
    canvas.height = 0;
    return () => root.style.removeProperty("--om-reflective-environment");
  } catch {
    return () => undefined;
  }
}
