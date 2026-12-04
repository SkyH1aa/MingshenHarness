export const IMAGE_STUDIO_BACKGROUNDS = [
  "drift-wall",
  "infinite-spiral",
  "dither",
  "orbit-images",
  "spiral-3d",
] as const;
export type ImageStudioBackground = (typeof IMAGE_STUDIO_BACKGROUNDS)[number];
export const STUDIO_GALLERY_ITEMS = 15;
export const STUDIO_BACKGROUND_DURATION = 36_000;
export const STUDIO_BACKGROUND_FPS = 30;

export interface StudioBackgroundEntry {
  entered: boolean;
  selections: number;
  mode: ImageStudioBackground;
  remaining: ImageStudioBackground[];
}

export function createStudioBackgroundEntry(): StudioBackgroundEntry {
  return { entered: false, selections: 0, mode: "drift-wall", remaining: [] };
}

/** A committed entry changes the bag once, including during StrictMode effect replay. */
export function enterStudioBackground(
  entry: StudioBackgroundEntry,
  eligible: boolean,
  random: () => number = Math.random,
): ImageStudioBackground {
  if (!eligible) {
    entry.entered = false;
    return entry.mode;
  }
  if (entry.entered) return entry.mode;
  entry.entered = true;
  if (!entry.remaining.length) {
    entry.remaining = [...IMAGE_STUDIO_BACKGROUNDS];
    for (let index = entry.remaining.length - 1; index > 0; index--) {
      const sample = random();
      const target = Math.min(
        index,
        Math.max(0, Math.floor((Number.isFinite(sample) ? sample : 0) * (index + 1))),
      );
      const current = entry.remaining[index];
      const replacement = entry.remaining[target];
      if (current && replacement)
        [entry.remaining[index], entry.remaining[target]] = [replacement, current];
    }
    const first = entry.remaining[0];
    const last = entry.remaining.at(-1);
    if (entry.selections && last === entry.mode && first) {
      [entry.remaining[0], entry.remaining[entry.remaining.length - 1]] = [last, first];
    }
  }
  entry.mode = entry.remaining.pop() ?? entry.mode;
  entry.selections++;
  return entry.mode;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const wrap = (value: number, count: number) => ((value % count) + count) % count;

/** NxUI/React Bits InfiniteSpiral and OrbitImages (Dominik Koch): bounded geometry adaptation. */
export function studioGalleryPose(
  mode: "infinite-spiral" | "orbit-images" | "spiral-3d",
  progress: number,
  width: number,
  height: number,
) {
  const fit = clamp(Math.min(width / 800, height / 560), 0.4, 1.4);
  if (mode === "orbit-images") {
    const angle = progress * Math.PI * 2;
    const depth = (Math.sin(angle) + 1) / 2;
    return {
      x: Math.cos(angle) * width * 0.37,
      y: Math.sin(angle) * height * 0.29,
      scale: (0.66 + depth * 0.43) * fit,
      opacity: 0.45 + depth * 0.5,
      rotate: -6 + depth * 12,
    };
  }
  const offset = wrap(progress, 1) * STUDIO_GALLERY_ITEMS - STUDIO_GALLERY_ITEMS / 2;
  const angle = offset * (mode === "spiral-3d" ? 0.78 : (Math.PI * 2) / 7);
  const radius = Math.min(235 * fit, width * 0.29);
  const z = Math.cos(angle) * radius;
  const depth = clamp(1000 / (1000 - z), 0.72, 1.45);
  const edge = Math.abs(offset) / (STUDIO_GALLERY_ITEMS / 2);
  const fade = clamp((1 - edge) / 0.2, 0, 1);
  return {
    x: Math.sin(angle) * radius,
    y: offset * 68 * fit,
    scale: depth * fit,
    opacity: fade * (0.63 + ((Math.cos(angle) + 1) / 2) * 0.35),
    rotate: mode === "spiral-3d" ? Math.sin(angle) * -10 : 0,
  };
}

export function studioGalleryKeyframes(
  mode: "infinite-spiral" | "orbit-images" | "spiral-3d",
  width: number,
  height: number,
): Keyframe[] {
  return Array.from({ length: 121 }, (_, index) => {
    const pose = studioGalleryPose(mode, index / 120, width, height);
    return {
      offset: index / 120,
      transform: `translate(-50%, -50%) translate3d(${pose.x.toFixed(2)}px, ${pose.y.toFixed(2)}px, 0) rotate(${pose.rotate.toFixed(2)}deg) scale(${pose.scale.toFixed(4)})`,
      opacity: pose.opacity,
    };
  });
}

// React Bits Dither's ordered Bayer threshold/level quantization, bounded to a CPU field.
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5] as const;
export function studioDitherLevel(value: number, x: number, y: number): number {
  const threshold = ((BAYER4[(y & 3) * 4 + (x & 3)] ?? 0) + 0.5) / 16 - 0.5;
  return Math.round(clamp(value + threshold / 3, 0, 1) * 3) / 3;
}

export function fillStudioDither(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  time: number,
  night: boolean,
): void {
  const base = night ? [17, 19, 31] : [226, 235, 247];
  const wave = night ? [128, 128, 243] : [91, 128, 197];
  const aspect = width / Math.max(height, 1);
  for (let y = 0; y < height; y++) {
    const ny = y / height - 0.5;
    for (let x = 0; x < width; x++) {
      const nx = (x / width - 0.5) * aspect;
      const field =
        0.5 +
        Math.sin(nx * 4.8 + Math.sin(ny * 4.2 - time * 0.5) * 1.7 + time * 0.24) * 0.28 +
        Math.cos(ny * 7.4 + nx * 1.6 + time * 0.43) * 0.2;
      const level = studioDitherLevel(field, x, y);
      const offset = (y * width + x) * 4;
      for (let channel = 0; channel < 3; channel++)
        pixels[offset + channel] =
          (base[channel] ?? 0) + ((wave[channel] ?? 0) - (base[channel] ?? 0)) * level;
      pixels[offset + 3] = 255;
    }
  }
}
