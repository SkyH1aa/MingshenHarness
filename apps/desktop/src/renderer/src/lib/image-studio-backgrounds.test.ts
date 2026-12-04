import { describe, expect, it } from "vitest";
import {
  createStudioBackgroundEntry,
  enterStudioBackground,
  fillStudioDither,
  IMAGE_STUDIO_BACKGROUNDS,
  STUDIO_GALLERY_ITEMS,
  studioDitherLevel,
  studioGalleryKeyframes,
  studioGalleryPose,
} from "./image-studio-backgrounds";

describe("empty studio background selection", () => {
  it("covers all five modes once per bag without adjacent repeats", () => {
    const entry = createStudioBackgroundEntry();
    const selections: string[] = [];
    for (let index = 0; index < 20; index++) {
      enterStudioBackground(entry, false);
      selections.push(enterStudioBackground(entry, true, () => 0.4));
    }
    for (let start = 0; start < selections.length; start += 5)
      expect(new Set(selections.slice(start, start + 5))).toEqual(
        new Set(IMAGE_STUDIO_BACKGROUNDS),
      );
    for (let index = 1; index < selections.length; index++)
      expect(selections[index]).not.toBe(selections[index - 1]);
  });

  it("does not reselect for history refreshes, renders or StrictMode setup replay", () => {
    const entry = createStudioBackgroundEntry();
    let samples = 0;
    const random = () => {
      samples++;
      return 0.6;
    };
    const mode = enterStudioBackground(entry, true, random);
    const remaining = [...entry.remaining];
    for (let index = 0; index < 100; index++)
      expect(enterStudioBackground(entry, true, random)).toBe(mode);
    expect(samples).toBe(4);
    expect(entry.remaining).toEqual(remaining);
    enterStudioBackground(entry, false, random);
    expect(enterStudioBackground(entry, true, random)).not.toBe(mode);
    expect(entry.remaining).toHaveLength(3);
  });

  it("is bounded even if the random source returns an edge or invalid sample", () => {
    for (const sample of [0, 1, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const entry = createStudioBackgroundEntry();
      expect(IMAGE_STUDIO_BACKGROUNDS).toContain(enterStudioBackground(entry, true, () => sample));
    }
  });
});

describe("bounded gallery geometry and dithering", () => {
  it("retains the ellipse-depth and wrapped spiral geometry without growing with history", () => {
    expect(STUDIO_GALLERY_ITEMS).toBe(15);
    for (const mode of ["infinite-spiral", "orbit-images", "spiral-3d"] as const) {
      const frames = studioGalleryKeyframes(mode, 800, 560);
      expect(frames).toHaveLength(121);
      expect(frames[0]?.offset).toBe(0);
      expect(frames.at(-1)?.offset).toBe(1);
      expect(frames[0]?.transform).not.toBe(frames[30]?.transform);
      for (const progress of [0, 0.2, 0.5, 0.8, 1, -5]) {
        const pose = studioGalleryPose(mode, progress, 800, 560);
        expect(Object.values(pose).every(Number.isFinite)).toBe(true);
        expect(pose.opacity).toBeGreaterThanOrEqual(0);
        expect(pose.opacity).toBeLessThanOrEqual(1);
      }
    }
  });

  it("actually ordered-dithers a flat luminance field rather than painting a gradient", () => {
    const levels = Array.from({ length: 16 }, (_, index) =>
      studioDitherLevel(0.5, index % 4, Math.floor(index / 4)),
    );
    expect(new Set(levels)).toEqual(new Set([1 / 3, 2 / 3]));
    expect(levels.filter((level) => level === 1 / 3)).toHaveLength(8);
    const first = new Uint8ClampedArray(160 * 96 * 4);
    const second = new Uint8ClampedArray(first.length);
    fillStudioDither(first, 160, 96, 0, false);
    fillStudioDither(second, 160, 96, 2, false);
    expect(first).not.toEqual(second);
    const colors = new Set(
      Array.from({ length: 160 * 96 }, (_, index) =>
        first.slice(index * 4, index * 4 + 3).join(","),
      ),
    );
    expect(colors.size).toBe(4);
    expect(first.every((value, index) => index % 4 !== 3 || value === 255)).toBe(true);
  });
});
