import { describe, expect, it } from "vitest";
import {
  alignImageStudioDimension,
  DEFAULT_IMAGE_STUDIO_GENERATION_SETTINGS,
  IMAGE_STUDIO_COMPATIBLE_SIZES,
  IMAGE_STUDIO_MAX_COMPATIBLE_COUNT,
  IMAGE_STUDIO_MAX_EXPORT_BYTES,
  IMAGE_STUDIO_MAX_GENERATION_BYTES,
  IMAGE_STUDIO_MAX_IMPORT_BYTES,
  type ImageStudioAsset,
  imageStudioApiParameters,
  imageStudioAssetPromptMetadata,
  imageStudioAssetPromptRestore,
  imageStudioPresetDimensions,
  imageStudioRequestedDimensions,
  normalizeImageStudioAssetPromptMetadata,
  normalizeImageStudioGenerationSettings,
  resolveImageStudioApiProtocol,
  selectImageStudioReferenceIds,
  validateImageStudioGenerationSettings,
  withinImageStudioByteBudget,
} from "./image-studio";

function settings(patch: Partial<typeof DEFAULT_IMAGE_STUDIO_GENERATION_SETTINGS> = {}) {
  return { ...DEFAULT_IMAGE_STUDIO_GENERATION_SETTINGS, ...patch };
}

describe("Image Studio resource budgets", () => {
  it("keeps image import and ZIP export at 500 MiB without widening provider generation", () => {
    expect(IMAGE_STUDIO_MAX_IMPORT_BYTES).toBe(500 * 1024 * 1024);
    expect(IMAGE_STUDIO_MAX_EXPORT_BYTES).toBe(500 * 1024 * 1024);
    expect(IMAGE_STUDIO_MAX_GENERATION_BYTES).toBe(100 * 1024 * 1024);
    expect(
      withinImageStudioByteBudget(IMAGE_STUDIO_MAX_IMPORT_BYTES, IMAGE_STUDIO_MAX_IMPORT_BYTES),
    ).toBe(true);
    expect(
      withinImageStudioByteBudget(IMAGE_STUDIO_MAX_IMPORT_BYTES + 1, IMAGE_STUDIO_MAX_IMPORT_BYTES),
    ).toBe(false);
    expect(
      withinImageStudioByteBudget(IMAGE_STUDIO_MAX_EXPORT_BYTES, IMAGE_STUDIO_MAX_EXPORT_BYTES),
    ).toBe(true);
    expect(
      withinImageStudioByteBudget(IMAGE_STUDIO_MAX_EXPORT_BYTES + 1, IMAGE_STUDIO_MAX_EXPORT_BYTES),
    ).toBe(false);
  });
});

describe("Image Studio generation settings", () => {
  it("uses supported quality values and maps resolution, count and transparency to the API", () => {
    expect(
      imageStudioApiParameters(
        settings({
          quality: "xhigh",
          width: 1_024,
          height: 1_536,
          resolution: "custom",
          aspectRatio: "2:3",
          imageCount: 3,
          transparentBackground: true,
        }),
      ),
    ).toEqual({
      n: 3,
      size: "1024x1536",
      quality: "xhigh",
      background: "transparent",
      output_format: "png",
    });
  });

  it("preserves legacy Images automatic size and quality while omitting default response format", () => {
    expect(
      imageStudioApiParameters(
        settings({ resolution: "auto", aspectRatio: "auto", imageCount: 2 }),
      ),
    ).toEqual({ n: 2, size: "auto", quality: "auto" });
  });

  it("omits optional image parameters only when minimal mode is explicitly selected", () => {
    const input = settings({
      parameterMode: "minimal",
      quality: "max",
      transparentBackground: true,
      responseFormat: "b64_json",
      imageCount: 3,
    });
    expect(imageStudioApiParameters(input)).toEqual({ n: 3 });
    expect(input).toMatchObject({ quality: "max", transparentBackground: true });
    expect(imageStudioApiParameters({ ...input, parameterMode: "standard" })).toMatchObject({
      n: 3,
      quality: "max",
      size: "1024x1024",
      response_format: "b64_json",
      background: "transparent",
      output_format: "png",
    });
  });

  it("normalizes missing protocol fields to the legacy Images route", () => {
    expect(normalizeImageStudioGenerationSettings({})).toMatchObject({
      apiProtocol: "openai_images",
      parameterMode: "standard",
      compatibleSize: "auto",
      responseFormat: "default",
    });
    const { apiProtocol, parameterMode, compatibleSize, responseFormat, ...legacy } = settings();
    expect(validateImageStudioGenerationSettings(legacy)).toMatchObject({
      apiProtocol,
      parameterMode,
      compatibleSize,
      responseFormat,
    });
  });

  it.each(IMAGE_STUDIO_COMPATIBLE_SIZES)(
    "sends only whitelisted options for compatible size %s while retaining other preferences",
    (compatibleSize) => {
      const input = settings({
        parameterMode: "compatible",
        compatibleSize,
        imageCount: 4,
        quality: "max",
        responseFormat: "b64_json",
        transparentBackground: true,
      });
      expect(imageStudioApiParameters(input)).toEqual({ n: 4, size: compatibleSize });
      expect(normalizeImageStudioGenerationSettings(input)).toEqual(input);
      expect(imageStudioApiParameters({ ...input, parameterMode: "standard" })).toEqual({
        n: 4,
        size: "1024x1024",
        quality: "max",
        response_format: "b64_json",
        background: "transparent",
        output_format: "png",
      });
    },
  );

  it("does not silently truncate a compatible count or accept it on another API", () => {
    expect(IMAGE_STUDIO_MAX_COMPATIBLE_COUNT).toBe(4);
    const oversized = settings({ parameterMode: "compatible", imageCount: 5 });
    expect(normalizeImageStudioGenerationSettings(oversized).imageCount).toBe(5);
    expect(() => validateImageStudioGenerationSettings(oversized)).toThrow("最多生成 4 张");
    for (const apiProtocol of ["openai_chat_completions", "openai_responses"] as const) {
      expect(() =>
        validateImageStudioGenerationSettings(
          settings({ parameterMode: "compatible", apiProtocol }),
        ),
      ).toThrow("仅适用于 Images");
    }
    expect(() =>
      validateImageStudioGenerationSettings(
        settings({ parameterMode: "compatible", compatibleSize: "1.5K" as never }),
      ),
    ).toThrow("超出允许范围");
  });

  it("derives dimension warnings from the transmitted size rather than retained preferences", () => {
    for (const compatibleSize of IMAGE_STUDIO_COMPATIBLE_SIZES) {
      expect(
        imageStudioRequestedDimensions(settings({ parameterMode: "compatible", compatibleSize })),
      ).toEqual(
        compatibleSize === "1024x1024"
          ? { width: 1024, height: 1024 }
          : compatibleSize === "1536x1024"
            ? { width: 1536, height: 1024 }
            : null,
      );
    }
    expect(imageStudioRequestedDimensions(settings({ parameterMode: "minimal" }))).toBeNull();
    expect(imageStudioRequestedDimensions(settings())).toEqual({ width: 1024, height: 1024 });
  });

  it("migrates the briefly persisted provider alias without changing explicit protocols", () => {
    expect(normalizeImageStudioGenerationSettings(settings({ apiProtocol: "provider" }))).toEqual(
      settings({ apiProtocol: "openai_images" }),
    );
    for (const apiProtocol of ["openai_chat_completions", "openai_responses"] as const) {
      expect(normalizeImageStudioGenerationSettings(settings({ apiProtocol }))).toEqual(
        settings({ apiProtocol }),
      );
    }
  });

  it.each(["openai_images", "openai_chat_completions", "openai_responses"] as const)(
    "retains Images as the default for a %s provider",
    (providerProtocol) => {
      expect(resolveImageStudioApiProtocol(undefined, providerProtocol)).toBe("openai_images");
      expect(resolveImageStudioApiProtocol("provider", providerProtocol)).toBe("openai_images");
      expect(resolveImageStudioApiProtocol("openai_images", providerProtocol)).toBe(
        "openai_images",
      );
      expect(resolveImageStudioApiProtocol("openai_chat_completions", providerProtocol)).toBe(
        "openai_chat_completions",
      );
      expect(resolveImageStudioApiProtocol("openai_responses", providerProtocol)).toBe(
        "openai_responses",
      );
    },
  );

  it("rejects unsupported provider protocols even with an explicit image selection", () => {
    expect(resolveImageStudioApiProtocol("openai_images", "anthropic_messages")).toBeNull();
    expect(resolveImageStudioApiProtocol(undefined, "gemini_generate_content")).toBeNull();
    expect(resolveImageStudioApiProtocol("invalid" as never)).toBeNull();
  });

  it("keeps aligned preset dimensions within the supported UHD edge", () => {
    expect(imageStudioPresetDimensions("1k", "2:3", true)).toEqual({
      width: 688,
      height: 1_024,
    });
    expect(imageStudioPresetDimensions("4k", "16:9", true)).toEqual({
      width: 3_840,
      height: 2_160,
    });
    expect(imageStudioPresetDimensions("4k", "21:9", true)).toEqual({
      width: 3_840,
      height: 1_648,
    });
    expect(alignImageStudioDimension(3_839)).toBe(3_840);
  });

  it("normalizes older workspace settings and clamps image count and dimensions", () => {
    expect(normalizeImageStudioGenerationSettings({ imageCount: 15, width: 9_000 })).toMatchObject({
      imageCount: 10,
      width: 3_840,
      height: 1_024,
      quality: "auto",
      alignTo16: true,
      referenceEnabled: false,
    });
  });

  it("keeps reference-image mode opt-in while accepting explicit enablement", () => {
    expect(DEFAULT_IMAGE_STUDIO_GENERATION_SETTINGS.referenceEnabled).toBe(false);
    expect(normalizeImageStudioGenerationSettings({}).referenceEnabled).toBe(false);
    expect(
      normalizeImageStudioGenerationSettings({
        ...DEFAULT_IMAGE_STUDIO_GENERATION_SETTINGS,
        referenceEnabled: true,
      }).referenceEnabled,
    ).toBe(true);
  });

  it("deduplicates reference ids and keeps only the first three in selection order", () => {
    expect(selectImageStudioReferenceIds(undefined)).toEqual([]);
    expect(
      selectImageStudioReferenceIds(["asset-a", "asset-b", "asset-a", "asset-c", "asset-d"]),
    ).toEqual(["asset-a", "asset-b", "asset-c"]);
  });

  it.each([
    ["a malformed id", ["asset-a", "../outside"]],
    ["a non-array value", "asset-a"],
    [
      "more than the asset-library limit",
      Array.from({ length: 201 }, (_, index) => `asset-${index}`),
    ],
  ])("rejects %s before provider submission", (_name, value) => {
    expect(() => selectImageStudioReferenceIds(value)).toThrow("参考图素材标识无效");
  });

  it("accepts a 200-item library selection and still sends only the first three references", () => {
    const ids = Array.from({ length: 200 }, (_, index) => `asset-${index}`);
    expect(selectImageStudioReferenceIds(ids)).toEqual(ids.slice(0, 3));
  });

  it.each([
    ["legacy quality", settings({ quality: "very_high" as never })],
    ["unpaired auto ratio", settings({ resolution: "auto", aspectRatio: "1:1" })],
    ["mismatched preset ratio", settings({ width: 1_024, height: 1_536 })],
    ["out-of-range dimension", settings({ width: 4_096 })],
    ["unaligned dimensions", settings({ width: 1_030 })],
    ["non-boolean reference mode", settings({ referenceEnabled: "yes" as never })],
    ["unknown image API", settings({ apiProtocol: "guess" as never })],
    ["unknown parameter mode", settings({ parameterMode: "retry" as never })],
    ["unknown response format", settings({ responseFormat: "text" as never })],
    [
      "unsupported aspect",
      settings({ width: 256, height: 1_024, resolution: "custom", aspectRatio: "custom" }),
    ],
  ])("rejects %s", (_name, value) => {
    expect(() => validateImageStudioGenerationSettings(value)).toThrow();
  });
});

function generatedAsset(patch: Partial<ImageStudioAsset> = {}): ImageStudioAsset {
  return {
    id: "prompt-fixture",
    name: "prompt-fixture.png",
    mimeType: "image/png",
    size: 100,
    width: 1,
    height: 1,
    source: "generated",
    createdAt: "2026-11-24T00:00:00.000Z",
    prompt: "Original positive prompt",
    negativePrompt: "Original negative prompt",
    revisedPrompt: "Provider revised prompt",
    promptOrigin: "mingshen_generated",
    promptMetadataVersion: 1,
    model: null,
    ...patch,
  };
}

describe("Image Studio saved prompts", () => {
  it("restores the original positive and negative prompts, not provider revisions", () => {
    expect(imageStudioAssetPromptRestore(generatedAsset())).toEqual({
      prompt: "Original positive prompt",
      negativePrompt: "Original negative prompt",
      replacesNegativePrompt: true,
    });
  });

  it("distinguishes a known empty negative prompt from an unknown legacy value", () => {
    expect(imageStudioAssetPromptRestore(generatedAsset({ negativePrompt: "" }))).toEqual({
      prompt: "Original positive prompt",
      negativePrompt: "",
      replacesNegativePrompt: true,
    });
    expect(imageStudioAssetPromptRestore(generatedAsset({ negativePrompt: null }))).toEqual({
      prompt: "Original positive prompt",
      negativePrompt: null,
      replacesNegativePrompt: false,
    });
  });

  it("does not restore unverifiable legacy prompt text, including provider revisions", () => {
    expect(
      imageStudioAssetPromptRestore(
        generatedAsset({
          negativePrompt: null,
          promptOrigin: null,
          promptMetadataVersion: null,
        }),
      ),
    ).toBeNull();
  });

  it.each(["imported", "paste"] as const)(
    "never restores %s asset prompts even with claimed generated metadata",
    (source) => {
      const asset = generatedAsset({ source });
      expect(imageStudioAssetPromptMetadata(asset)).toBeNull();
      expect(imageStudioAssetPromptRestore(asset)).toBeNull();
    },
  );

  it.each([
    null,
    "",
    "   ",
    "x".repeat(4_001),
    "Old combined prompt\n\nAvoid these elements: old negative",
  ])("does not guess missing or ambiguous legacy prompts (%s)", (prompt) => {
    expect(
      imageStudioAssetPromptRestore(
        generatedAsset({ prompt, promptOrigin: null, promptMetadataVersion: null }),
      ),
    ).toBeNull();
  });

  it("accepts bounded, versioned prompt data and trims fields without losing empty negatives", () => {
    expect(
      normalizeImageStudioAssetPromptMetadata({
        version: 1,
        origin: "mingshen_generated",
        prompt: "  Original prompt  ",
        negativePrompt: "  ",
      }),
    ).toEqual({
      version: 1,
      origin: "mingshen_generated",
      prompt: "Original prompt",
      negativePrompt: "",
    });
    expect(
      imageStudioAssetPromptMetadata(
        generatedAsset({ prompt: "x".repeat(4_000), negativePrompt: "y".repeat(2_000) }),
      ),
    ).not.toBeNull();
  });

  it.each([
    { version: 2 },
    { origin: "external" },
    { prompt: "" },
    { prompt: "x".repeat(4_001) },
    { negativePrompt: "x".repeat(2_001) },
    { negativePrompt: undefined },
    { negativePrompt: false },
  ])("rejects invalid metadata %j", (patch) => {
    expect(
      normalizeImageStudioAssetPromptMetadata({
        version: 1,
        origin: "mingshen_generated",
        prompt: "Original prompt",
        negativePrompt: "negative prompt",
        ...patch,
      }),
    ).toBeNull();
  });
});
