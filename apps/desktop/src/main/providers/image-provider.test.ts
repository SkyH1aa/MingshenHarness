import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ModelConfig,
  ModelCreateInput,
  ProviderProtocol,
  ProviderView,
} from "../../shared/domain";
import {
  DEFAULT_IMAGE_STUDIO_GENERATION_SETTINGS,
  IMAGE_STUDIO_COMPATIBLE_SIZES,
} from "../../shared/image-studio";
import { imageOutputProviders, textOutputProviders } from "../../shared/model-capabilities";
import type { ManagedPolicyService } from "../policy/managed-policy-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import type { SecretStore } from "../storage/secret-store";
import {
  parseImageGenerationCandidates,
  parseImageGenerationCandidatesDetailed,
  parseImageGenerationResponse,
  parseImageGenerationResponses,
} from "./image-generation";
import { buildImageGenerationRequest } from "./image-generation-request";
import { ProviderService } from "./provider-service";

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const databases: ReturnType<typeof openDatabase>[] = [];
type CompleteModelInput = ModelCreateInput &
  Required<Pick<ModelCreateInput, "displayName" | "outputModalities">>;

afterEach(() => {
  vi.unstubAllGlobals();
  for (const database of databases.splice(0)) database.close();
});

describe("ProviderService managed policy guard", () => {
  it("blocks network requests before reading the provider key", () => {
    const { provider, service } = setup();
    const assertProvider = vi.fn(() => {
      throw new Error("POLICY_BLOCKED");
    });
    service.setManagedPolicy({
      assertOperational: vi.fn(),
      assertProvider,
    } as unknown as ManagedPolicyService);

    expect(() => service.getActiveApiKey(provider.id)).toThrow("POLICY_BLOCKED");
    expect(assertProvider).toHaveBeenCalledWith(provider.id, undefined, {});
  });
});

function setup(protocol: ProviderProtocol = "openai_chat_completions") {
  const database = openDatabase(":memory:");
  databases.push(database);
  const repository = new Repository(database);
  const provider = repository.insertProvider({
    name: "Image gateway",
    baseUrl: "https://images.invalid/v1",
    protocol,
    authMode: "bearer",
    customHeaderName: null,
  });
  database
    .prepare("insert into secrets (id, ciphertext, created_at) values (?, ?, ?)")
    .run("image-test-secret", new Uint8Array([1, 2, 3]), "2026-11-20");
  repository.insertProviderKey({
    providerId: provider.id,
    label: "Synthetic key",
    secretRef: "image-test-secret",
    maskedHint: "***test",
    neverReveal: true,
    priority: 0,
  });
  const service = new ProviderService(repository, {
    read: vi.fn(() => "synthetic-image-key"),
    store: vi.fn(),
    remove: vi.fn(),
  } as unknown as SecretStore);
  return { database, repository, provider, service };
}

function modelInput(
  providerId: string,
  outputModalities: ModelCreateInput["outputModalities"] = ["image"],
): CompleteModelInput {
  return {
    providerId,
    modelId: "image-model",
    displayName: "Image model",
    contextWindow: 1,
    maxOutputTokens: 1,
    inputModalities: ["text"],
    outputModalities,
    toolCalls: false,
    parallelToolCalls: false,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  };
}

function model(
  id: string,
  outputModalities: ModelConfig["outputModalities"],
  enabled = true,
): ModelConfig {
  return {
    id,
    providerId: "provider",
    modelId: id,
    displayName: id,
    contextWindow: 1000,
    maxOutputTokens: 100,
    inputModalities: ["text"],
    outputModalities,
    toolCalls: false,
    parallelToolCalls: false,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
    enabled,
  };
}

function provider(models: ModelConfig[]): ProviderView {
  return {
    id: "provider",
    name: "Provider",
    baseUrl: "https://gateway.invalid/v1",
    protocol: "openai_chat_completions",
    authMode: "bearer",
    customHeaderName: null,
    activeKeyId: "key",
    keys: [],
    models,
    createdAt: "",
    updatedAt: "",
  };
}

describe("image generation request", () => {
  const autoSettings = {
    ...DEFAULT_IMAGE_STUDIO_GENERATION_SETTINGS,
    resolution: "auto" as const,
    aspectRatio: "auto" as const,
  };
  const reference = {
    bytes: Buffer.from(TINY_PNG_BASE64, "base64"),
    mimeType: "image/png",
  };

  it("preserves Images automatic fields and supports an explicit response format", () => {
    expect(
      buildImageGenerationRequest({
        providerProtocol: "openai_images",
        modelId: "image-model",
        prompt: "Draw a tree",
        generation: { ...autoSettings, responseFormat: "url" },
      }),
    ).toEqual({
      protocol: "openai_images",
      path: "/images/generations",
      body: {
        model: "image-model",
        prompt: "Draw a tree",
        n: 1,
        size: "auto",
        quality: "auto",
        response_format: "url",
      },
    });
  });

  it.each(["openai_images", "openai_chat_completions", "openai_responses"] as const)(
    "keeps legacy and persisted provider settings on Images for %s",
    (providerProtocol) => {
      const { apiProtocol: _defaultProtocol, ...legacySettings } = autoSettings;
      for (const apiProtocol of [undefined, "provider", "openai_images"] as const) {
        const result = buildImageGenerationRequest({
          providerProtocol,
          modelId: "legacy-images-only",
          prompt: "Draw a tree",
          generation: { ...legacySettings, ...(apiProtocol ? { apiProtocol } : {}) },
        });
        expect(result).toEqual({
          protocol: "openai_images",
          path: "/images/generations",
          body: {
            model: "legacy-images-only",
            prompt: "Draw a tree",
            n: 1,
            size: "auto",
            quality: "auto",
          },
        });
      }
    },
  );

  it("uses multipart edits with single and multiple validated references", async () => {
    const single = buildImageGenerationRequest({
      providerProtocol: "openai_images",
      modelId: "image-model",
      prompt: "Edit",
      generation: autoSettings,
      referenceImages: [reference],
    });
    expect(single.path).toBe("/images/edits");
    expect(single.body).toBeInstanceOf(FormData);
    const form = single.body as FormData;
    expect(form.get("model")).toBe("image-model");
    expect(form.get("n")).toBe("1");
    expect(form.get("size")).toBe("auto");
    expect(form.get("quality")).toBe("auto");
    const file = form.get("image") as File;
    expect(file.name).toBe("reference-1.png");
    expect(file.type).toBe("image/png");
    expect(Buffer.from(await file.arrayBuffer())).toEqual(reference.bytes);
    const multiple = buildImageGenerationRequest({
      providerProtocol: "openai_images",
      modelId: "image-model",
      prompt: "Edit",
      generation: autoSettings,
      referenceImages: [reference, reference],
    });
    expect((multiple.body as FormData).getAll("image[]")).toHaveLength(2);
  });

  it.each(IMAGE_STUDIO_COMPATIBLE_SIZES)(
    "preserves the strict JSON whitelist for compatible size %s",
    (compatibleSize) => {
      expect(
        buildImageGenerationRequest({
          providerProtocol: "openai_responses",
          modelId: "strict-image-model",
          prompt: "Original prompt\n\nAvoid these elements: blur",
          generation: {
            ...autoSettings,
            parameterMode: "compatible",
            compatibleSize,
            imageCount: 4,
            quality: "max",
            transparentBackground: true,
            responseFormat: "url",
          },
        }),
      ).toEqual({
        protocol: "openai_images",
        path: "/images/generations",
        body: {
          model: "strict-image-model",
          prompt: "Original prompt\n\nAvoid these elements: blur",
          n: 4,
          size: compatibleSize,
        },
      });
    },
  );

  it.each([1, 3])(
    "preserves only whitelist fields and ordered bytes for %i references",
    async (count) => {
      const references = Array.from({ length: count }, (_, index) => ({
        bytes: Uint8Array.from([index + 1, index + 2, index + 3]),
        mimeType: "image/png",
      }));
      const request = buildImageGenerationRequest({
        providerProtocol: "openai_images",
        modelId: "strict-image-model",
        prompt: "Edit the references",
        generation: {
          ...autoSettings,
          parameterMode: "compatible",
          compatibleSize: "16:9",
          imageCount: 4,
          quality: "max",
          transparentBackground: true,
          responseFormat: "b64_json",
        },
        referenceImages: references,
      });
      expect(request.path).toBe("/images/edits");
      expect(request.body).toBeInstanceOf(FormData);
      const body = request.body as FormData;
      expect([...body.keys()]).toEqual([
        "model",
        "prompt",
        "n",
        "size",
        ...Array(count).fill(count === 1 ? "image" : "image[]"),
      ]);
      expect(body.get("size")).toBe("16:9");
      expect(body.get("n")).toBe("4");
      const files = body.getAll(count === 1 ? "image" : "image[]") as File[];
      for (const [index, file] of files.entries()) {
        expect(file.name).toBe(`reference-${index + 1}.png`);
        expect(file.type).toBe("image/png");
        expect(new Uint8Array(await file.arrayBuffer())).toEqual(references[index]?.bytes);
      }
    },
  );

  it("honors an explicit Chat override without using candidate count or proprietary options", () => {
    const result = buildImageGenerationRequest({
      providerProtocol: "openai_images",
      modelId: "chat-image-model",
      prompt: "Draw a tree",
      generation: {
        ...DEFAULT_IMAGE_STUDIO_GENERATION_SETTINGS,
        apiProtocol: "openai_chat_completions",
        quality: "high",
        transparentBackground: true,
        imageCount: 2,
        responseFormat: "url",
      },
      referenceImages: [reference],
    });
    expect(result.protocol).toBe("openai_chat_completions");
    expect(result.path).toBe("/chat/completions");
    expect(result.body).toEqual({
      model: "chat-image-model",
      stream: false,
      modalities: ["image", "text"],
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Draw a tree\n\nImage request: Generate 2 images; Target size: 1024x1024 pixels; Quality: high; Use a transparent background.",
            },
            { type: "image_url", image_url: { url: `data:image/png;base64,${TINY_PNG_BASE64}` } },
          ],
        },
      ],
    });
  });

  it("omits optional Chat fields in minimal mode and preserves requested count in the prompt", () => {
    const result = buildImageGenerationRequest({
      providerProtocol: "openai_chat_completions",
      modelId: "chat-image-model",
      prompt: "Draw a tree",
      generation: {
        ...DEFAULT_IMAGE_STUDIO_GENERATION_SETTINGS,
        apiProtocol: "openai_chat_completions",
        parameterMode: "minimal",
        imageCount: 3,
      },
    });
    expect(result.body).toEqual({
      model: "chat-image-model",
      stream: false,
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "Draw a tree\n\nImage request: Generate 3 images." }],
        },
      ],
    });
  });

  it("uses the Responses image tool without Images-only count or response_format", () => {
    const result = buildImageGenerationRequest({
      providerProtocol: "openai_responses",
      modelId: "responses-image-model",
      prompt: "Draw a tree",
      generation: {
        ...DEFAULT_IMAGE_STUDIO_GENERATION_SETTINGS,
        apiProtocol: "openai_responses",
        imageCount: 2,
        quality: "high",
        transparentBackground: true,
        responseFormat: "url",
      },
      referenceImages: [reference],
    });
    expect(result.path).toBe("/responses");
    expect(result.body).toEqual({
      model: "responses-image-model",
      stream: false,
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: "Draw a tree\n\nImage request: Generate 2 images." },
            { type: "input_image", image_url: `data:image/png;base64,${TINY_PNG_BASE64}` },
          ],
        },
      ],
      tools: [
        {
          type: "image_generation",
          size: "1024x1024",
          quality: "high",
          background: "transparent",
          output_format: "png",
        },
      ],
      tool_choice: { type: "image_generation" },
    });
  });

  it("keeps the required Responses tool but omits optional parameters in minimal mode", () => {
    const result = buildImageGenerationRequest({
      providerProtocol: "openai_responses",
      modelId: "responses-image-model",
      prompt: "Draw a tree",
      generation: {
        ...DEFAULT_IMAGE_STUDIO_GENERATION_SETTINGS,
        apiProtocol: "openai_responses",
        parameterMode: "minimal",
      },
    });
    expect(result.body).toMatchObject({
      tools: [{ type: "image_generation" }],
      tool_choice: { type: "image_generation" },
    });
  });

  it("omits automatic size and quality only from the explicit Responses tool", () => {
    const result = buildImageGenerationRequest({
      providerProtocol: "openai_responses",
      modelId: "responses-image-model",
      prompt: "Draw a tree",
      generation: { ...autoSettings, apiProtocol: "openai_responses" },
    });
    expect(result.path).toBe("/responses");
    expect(result.body).toMatchObject({ tools: [{ type: "image_generation" }] });
  });

  it("rejects unsupported protocols and unsafe reference budgets", () => {
    const input = {
      providerProtocol: "openai_images" as const,
      modelId: "image-model",
      prompt: "Edit",
      generation: autoSettings,
    };
    expect(() =>
      buildImageGenerationRequest({ ...input, providerProtocol: "anthropic_messages" }),
    ).toThrow("不支持生图");
    expect(() =>
      buildImageGenerationRequest({ ...input, referenceImages: Array(4).fill(reference) }),
    ).toThrow("最多 3 张");
    expect(() =>
      buildImageGenerationRequest({
        ...input,
        referenceImages: [{ ...reference, mimeType: "image/svg+xml" }],
      }),
    ).toThrow("PNG、JPEG 或 WebP");
    expect(() =>
      buildImageGenerationRequest({
        ...input,
        referenceImages: [{ ...reference, bytes: new Uint8Array(25 * 1024 * 1024 + 1) }],
      }),
    ).toThrow("25 MiB");
  });
});

describe("image generation response", () => {
  it("accepts a validated Base64 PNG and canonicalizes it", async () => {
    await expect(
      parseImageGenerationResponse({
        data: [{ b64_json: TINY_PNG_BASE64, revised_prompt: "A test image" }],
      }),
    ).resolves.toMatchObject({
      base64: TINY_PNG_BASE64,
      mimeType: "image/png",
      byteLength: Buffer.from(TINY_PNG_BASE64, "base64").length,
      revisedPrompt: "A test image",
    });
  });

  it("parses every image in a bounded multi-image response", async () => {
    await expect(
      parseImageGenerationResponses({
        data: [
          { b64_json: TINY_PNG_BASE64, revised_prompt: "First" },
          { b64_json: TINY_PNG_BASE64, revised_prompt: "Second" },
        ],
      }),
    ).resolves.toMatchObject([
      { mimeType: "image/png", revisedPrompt: "First" },
      { mimeType: "image/png", revisedPrompt: "Second" },
    ]);
  });

  it("rejects a provider response with more than ten images", async () => {
    await expect(
      parseImageGenerationResponses({
        data: Array.from({ length: 11 }, () => ({ b64_json: TINY_PNG_BASE64 })),
      }),
    ).rejects.toThrow("10 张上限");
  });

  it("keeps mixed Base64 and remote URL candidates without fetching the URL", async () => {
    const result = await parseImageGenerationCandidates({
      data: [
        { b64_json: TINY_PNG_BASE64, revised_prompt: "Local" },
        {
          url: "https://cdn.example.test/generated.webp?token=opaque",
          revised_prompt: "Remote",
        },
      ],
    });
    expect(result).toMatchObject([
      { mimeType: "image/png", revisedPrompt: "Local" },
      {
        url: "https://cdn.example.test/generated.webp?token=opaque",
        revisedPrompt: "Remote",
      },
    ]);
  });

  it("keeps remote URL candidates lossless and leaves security checks to preview", async () => {
    await expect(
      parseImageGenerationCandidates({
        data: [{ url: "https://CDN.EXAMPLE.TEST:443/image.png#fragment" }],
      }),
    ).resolves.toEqual([
      {
        url: "https://CDN.EXAMPLE.TEST:443/image.png#fragment",
        revisedPrompt: null,
      },
    ]);
    await expect(
      parseImageGenerationCandidates({ data: [{ url: "http://cdn.example.test/image.png" }] }),
    ).resolves.toEqual([
      {
        url: "http://cdn.example.test/image.png",
        revisedPrompt: null,
      },
    ]);
    await expect(
      parseImageGenerationCandidates({
        data: [
          { b64_json: TINY_PNG_BASE64, revised_prompt: "Preserved" },
          { url: "not a URL", revised_prompt: "Preview later" },
        ],
      }),
    ).resolves.toMatchObject([
      { mimeType: "image/png", revisedPrompt: "Preserved" },
      { url: "not a URL", revisedPrompt: "Preview later" },
    ]);
    await expect(
      parseImageGenerationCandidates({
        data: [{ url: `https://cdn.example.test/${"a".repeat(8_192)}` }],
      }),
    ).resolves.toEqual([]);
  });

  it("reports per-item failures without losing valid mixed candidates or leaking source values", async () => {
    const result = await parseImageGenerationCandidatesDetailed({
      data: [
        { b64_json: TINY_PNG_BASE64, revised_prompt: "Keep" },
        {
          b64_json: "not-base64",
          url: "https://cdn.example.test/fallback.png?signature=opaque",
          revised_prompt: "Fallback",
        },
        { url: `https://cdn.example.test/${"a".repeat(8_192)}` },
        { url: "not a URL", revised_prompt: "Preview warning later" },
      ],
    });

    expect(result.resultCount).toBe(4);
    expect(result.candidates).toMatchObject([
      { mimeType: "image/png", revisedPrompt: "Keep" },
      {
        url: "https://cdn.example.test/fallback.png?signature=opaque",
        revisedPrompt: "Fallback",
      },
      { url: "not a URL", revisedPrompt: "Preview warning later" },
    ]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ imageIndex: 2, code: "invalid_base64" }),
      expect.objectContaining({ imageIndex: 3, code: "url_too_long" }),
    ]);
    expect(JSON.stringify(result.warnings)).not.toContain("not-base64");
    expect(JSON.stringify(result.warnings)).not.toContain("signature=opaque");
  });

  it("returns warnings instead of throwing when every individual candidate is invalid", async () => {
    await expect(
      parseImageGenerationCandidatesDetailed({
        data: [{ b64_json: "not-base64" }, { url: "" }, null],
      }),
    ).resolves.toMatchObject({
      resultCount: 3,
      candidates: [],
      warnings: [
        { imageIndex: 1, code: "invalid_base64" },
        { imageIndex: 2, code: "invalid_result" },
        { imageIndex: 3, code: "invalid_result" },
      ],
    });
  });

  it.each([
    [{ data: [{ url: "https://untrusted.invalid/image.png" }] }],
    [{ data: [{ b64_json: "https://untrusted.invalid/image.png" }] }],
    [{ data: [{ b64_json: Buffer.from("not an image").toString("base64") }] }],
    [{ data: [{ b64_json: Buffer.from("RIFF0000WEBP").toString("base64") }] }],
  ])("rejects an invalid or URL-only response %#", async (payload) => {
    await expect(parseImageGenerationResponse(payload)).rejects.toThrow();
  });
});

describe("image model output filtering", () => {
  it("keeps image-only models out of text selection and isolates them for image selection", () => {
    const sources = [
      provider([
        model("text", ["text"]),
        model("image", ["image"]),
        model("mixed", ["text", "image"]),
        model("disabled-image", ["image"], false),
      ]),
    ];

    expect(textOutputProviders(sources)[0]?.models.map((item) => item.id)).toEqual([
      "text",
      "mixed",
    ]);
    expect(imageOutputProviders(sources)[0]?.models.map((item) => item.id)).toEqual(["image"]);
    expect(
      textOutputProviders([
        {
          ...sources[0],
          id: "images-protocol",
          protocol: "openai_images",
          models: [model("malformed-text", ["text"])],
        } as ProviderView,
      ]),
    ).toEqual([]);
  });
});

describe("image model protocol validation", () => {
  it.each(["anthropic_messages", "gemini_generate_content"] as const)(
    "rejects image output on %s",
    (protocol) => {
      const { provider: savedProvider, service } = setup(protocol);
      expect(() => service.createModel(modelInput(savedProvider.id))).toThrow(
        "OpenAI Images、OpenAI Chat Completions 或 OpenAI Responses",
      );
      expect(service.getProvider(savedProvider.id).models).toEqual([]);
    },
  );

  it.each(["openai_chat_completions", "openai_responses", "openai_images"] as const)(
    "allows image output on %s",
    (protocol) => {
      const { provider: savedProvider, service } = setup(protocol);
      expect(service.createModel(modelInput(savedProvider.id)).models[0]).toMatchObject({
        outputModalities: ["image"],
      });
    },
  );

  it("defaults omitted output modalities to image for the OpenAI Images protocol", () => {
    const { provider: savedProvider, service } = setup("openai_images");
    const { outputModalities: _outputModalities, ...withoutOutput } = modelInput(savedProvider.id);

    const created = service.createModel(withoutOutput).models[0];
    if (!created) throw new Error("Image model missing.");
    expect(created.outputModalities).toEqual(["image"]);

    const updated = service
      .updateModel({
        id: created.id,
        modelId: created.modelId,
        displayName: "Updated image model",
        contextWindow: created.contextWindow,
        maxOutputTokens: created.maxOutputTokens,
        inputModalities: created.inputModalities,
        toolCalls: created.toolCalls,
        parallelToolCalls: created.parallelToolCalls,
        reasoningLevels: created.reasoningLevels,
        anthropicNoneBehavior: created.anthropicNoneBehavior,
      })
      .models.find((model) => model.id === created.id);
    expect(updated).toMatchObject({
      displayName: "Updated image model",
      outputModalities: ["image"],
    });
  });

  it("rejects mixed text and image output on an incompatible provider", () => {
    const { provider: savedProvider, service } = setup("anthropic_messages");
    expect(() => service.createModel(modelInput(savedProvider.id, ["text", "image"]))).toThrow(
      "OpenAI Images、OpenAI Chat Completions 或 OpenAI Responses",
    );
    expect(service.getProvider(savedProvider.id).models).toEqual([]);
  });

  it("rejects an update that would add image output to an incompatible provider", () => {
    const { repository, provider: savedProvider, service } = setup("anthropic_messages");
    repository.insertModel({
      ...modelInput(savedProvider.id),
      modelId: "text-model",
      outputModalities: ["text"],
    });
    const saved = repository.getProvider(savedProvider.id)?.models[0];
    if (!saved) throw new Error("Fixture model missing.");

    expect(() =>
      service.updateModel({
        id: saved.id,
        modelId: saved.modelId,
        displayName: saved.displayName,
        contextWindow: saved.contextWindow,
        maxOutputTokens: saved.maxOutputTokens,
        inputModalities: saved.inputModalities,
        outputModalities: ["image"],
        toolCalls: saved.toolCalls,
        parallelToolCalls: saved.parallelToolCalls,
        reasoningLevels: saved.reasoningLevels,
        anthropicNoneBehavior: saved.anthropicNoneBehavior,
      }),
    ).toThrow("OpenAI Images、OpenAI Chat Completions 或 OpenAI Responses");
    expect(repository.getModel(saved.id)?.outputModalities).toEqual(["text"]);
  });

  it("keeps the OpenAI Images protocol image-only and closes tool capabilities", () => {
    const { repository, provider: savedProvider, service } = setup("openai_images");

    expect(() =>
      service.createModel({
        ...modelInput(savedProvider.id, ["text"]),
        modelId: "text-model",
      }),
    ).toThrow("仅支持纯图片输出模型");
    expect(() =>
      service.createModel({
        ...modelInput(savedProvider.id, ["text", "image"]),
        modelId: "mixed-model",
      }),
    ).toThrow("仅支持纯图片输出模型");
    expect(() =>
      service.createModel({
        ...modelInput(savedProvider.id),
        modelId: "tool-model",
        toolCalls: true,
      }),
    ).toThrow("不支持工具调用");

    const imageModel = service.createModel(modelInput(savedProvider.id)).models[0];
    if (!imageModel) throw new Error("Image model missing.");
    expect(() =>
      service.updateModel({
        id: imageModel.id,
        modelId: imageModel.modelId,
        displayName: imageModel.displayName,
        contextWindow: imageModel.contextWindow,
        maxOutputTokens: imageModel.maxOutputTokens,
        inputModalities: imageModel.inputModalities,
        outputModalities: ["text", "image"],
        toolCalls: false,
        parallelToolCalls: false,
        reasoningLevels: [],
        anthropicNoneBehavior: "disabled",
      }),
    ).toThrow("仅支持纯图片输出模型");
    expect(repository.getModel(imageModel.id)?.outputModalities).toEqual(["image"]);
  });

  it("rejects switching a provider with text models to OpenAI Images", () => {
    const { provider: savedProvider, service } = setup("openai_responses");
    service.createModel({
      ...modelInput(savedProvider.id, ["text"]),
      modelId: "text-model",
    });

    expect(() =>
      service.updateProvider({
        providerId: savedProvider.id,
        name: savedProvider.name,
        baseUrl: savedProvider.baseUrl,
        protocol: "openai_images",
        authMode: savedProvider.authMode,
        customHeaderName: savedProvider.customHeaderName,
      }),
    ).toThrow("仅支持纯图片输出模型");
    expect(service.getProvider(savedProvider.id).protocol).toBe("openai_responses");
  });

  it("rejects switching an OpenAI Images provider to a protocol without image output", () => {
    const { provider: savedProvider, service } = setup("openai_images");
    service.createModel(modelInput(savedProvider.id));

    expect(() =>
      service.updateProvider({
        providerId: savedProvider.id,
        name: savedProvider.name,
        baseUrl: "https://images.invalid/v1",
        protocol: "anthropic_messages",
        authMode: savedProvider.authMode,
        customHeaderName: savedProvider.customHeaderName,
      }),
    ).toThrow("OpenAI Images、OpenAI Chat Completions 或 OpenAI Responses");
    expect(service.getProvider(savedProvider.id).protocol).toBe("openai_images");
  });
});

describe("image connection test", () => {
  it.each([
    { protocol: "openai_images" as const, output: ["image"] as const, timeout: 600_000 },
    {
      protocol: "openai_chat_completions" as const,
      output: ["text"] as const,
      timeout: 60_000,
    },
  ])(
    "aborts a $protocol connection test at its own timeout without retrying",
    async ({ protocol, output, timeout }) => {
      const { provider: savedProvider, service } = setup(protocol);
      const savedModel = service.createModel(modelInput(savedProvider.id, [...output])).models[0];
      if (!savedModel) throw new Error("Fixture model missing.");
      const observed: { signal?: AbortSignal } = {};
      const fetcher = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
        const requestSignal = init?.signal;
        if (!requestSignal) throw new Error("Connection test signal missing.");
        observed.signal = requestSignal;
        return new Promise<Response>((_resolve, reject) => {
          requestSignal.addEventListener("abort", () => reject(requestSignal.reason), {
            once: true,
          });
        });
      });
      vi.stubGlobal("fetch", fetcher);
      vi.useFakeTimers();
      try {
        const testing = service.testConnection(savedProvider.id, savedModel.id);
        expect(fetcher).toHaveBeenCalledTimes(1);
        if (timeout === 600_000) {
          await vi.advanceTimersByTimeAsync(60_000);
          expect(observed.signal?.aborted).toBe(false);
        }
        await vi.advanceTimersByTimeAsync(timeout === 600_000 ? 539_999 : 59_999);
        expect(observed.signal?.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(observed.signal?.aborted).toBe(true);
        await expect(testing).resolves.toMatchObject({
          ok: false,
          status: null,
          error: expect.stringContaining("timeout"),
        });
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("uses Images generations and validates b64_json", async () => {
    const { provider: savedProvider, repository, service } = setup("openai_images");
    const created = service.createModel(modelInput(savedProvider.id));
    const imageModel = created.models[0];
    if (!imageModel) throw new Error("Image model missing.");
    const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      Response.json({ data: [{ b64_json: TINY_PNG_BASE64, revised_prompt: "Generated" }] }),
    );
    vi.stubGlobal("fetch", fetcher);

    const result = await service.testConnection(savedProvider.id, imageModel.id);

    expect(result).toMatchObject({
      ok: true,
      requestUrl: "https://images.invalid/v1/images/generations",
      responseBody: expect.stringContaining("[base64 omitted"),
      error: null,
    });
    expect(result.responseBody).not.toContain(TINY_PNG_BASE64);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe("https://images.invalid/v1/images/generations");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      model: "image-model",
      prompt: "Generate one small test image.",
      n: 1,
      size: "1024x1024",
    });
    expect(repository.getModel(imageModel.id)?.outputModalities).toEqual(["image"]);
  });

  it("rejects malformed text models saved under the OpenAI Images protocol before fetching", async () => {
    const { repository, provider: savedProvider, service } = setup("openai_images");
    repository.insertModel({
      ...modelInput(savedProvider.id, ["text"]),
      modelId: "legacy-text-model",
    });
    const malformed = repository.getProvider(savedProvider.id)?.models[0];
    if (!malformed) throw new Error("Malformed model fixture missing.");
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    await expect(service.testConnection(savedProvider.id, malformed.id)).rejects.toThrow(
      "仅支持纯图片输出模型",
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("accepts URL-only output without downloading it and directs the user to Image Studio", async () => {
    const { provider: savedProvider, service } = setup();
    const imageModel = service.createModel(modelInput(savedProvider.id)).models[0];
    if (!imageModel) throw new Error("Image model missing.");
    const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      Response.json({ data: [{ url: "https://cdn.example.test/generated.png" }] }),
    );
    vi.stubGlobal("fetch", fetcher);

    const result = await service.testConnection(savedProvider.id, imageModel.id);

    expect(result).toMatchObject({
      ok: true,
      error: null,
      responseText: "已检测到远程图片结果。连接测试不会下载图片，请在生图工作台预览并确认保存。",
      responseBody: expect.stringContaining("[URL omitted]"),
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[0]).toBe("https://images.invalid/v1/images/generations");
  });

  it("rejects an unsafe URL-only result without downloading it", async () => {
    const { provider: savedProvider, service } = setup();
    const imageModel = service.createModel(modelInput(savedProvider.id)).models[0];
    if (!imageModel) throw new Error("Image model missing.");
    const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      Response.json({ data: [{ url: "https://127.0.0.1/generated.png" }] }),
    );
    vi.stubGlobal("fetch", fetcher);

    const result = await service.testConnection(savedProvider.id, imageModel.id);

    expect(result.ok).toBe(false);
    expect(result.error).toBe("连接测试未检测到可用的图片结果。");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[0]).toBe("https://images.invalid/v1/images/generations");
  });

  it.each(["openai_chat_completions", "openai_responses"] as const)(
    "keeps the legacy Images connection test for an image-only model on %s",
    async (protocol) => {
      const { provider: savedProvider, service } = setup(protocol);
      const imageModel = service.createModel(modelInput(savedProvider.id)).models[0];
      if (!imageModel) throw new Error("Image model missing.");
      const fetcher = vi.fn(async (url: string | URL | Request, _init?: RequestInit) =>
        String(url).endsWith("/images/generations")
          ? Response.json({ data: [{ b64_json: TINY_PNG_BASE64 }] })
          : Response.json({ error: { code: "wrong_endpoint" } }, { status: 400 }),
      );
      vi.stubGlobal("fetch", fetcher);

      const result = await service.testConnection(savedProvider.id, imageModel.id);

      expect(result.ok).toBe(true);
      expect(result.requestUrl).toBe("https://images.invalid/v1/images/generations");
      expect(result.responseBody).not.toContain(TINY_PNG_BASE64);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
        model: "image-model",
        prompt: "Generate one small test image.",
        n: 1,
        size: "1024x1024",
      });
    },
  );

  it("omits provider error messages and signed URLs from image diagnostics", async () => {
    const { provider: savedProvider, service } = setup("openai_images");
    const imageModel = service.createModel(modelInput(savedProvider.id)).models[0];
    if (!imageModel) throw new Error("Image model missing.");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            error: { code: "invalid_request", message: "https://example.test/image?token=secret" },
          },
          { status: 400 },
        ),
      ),
    );

    const result = await service.testConnection(savedProvider.id, imageModel.id);

    expect(result.ok).toBe(false);
    expect(result.responseBody).toContain("invalid_request");
    expect(result.responseBody).not.toContain("token=secret");
  });

  it("rejects a legacy image model saved on an incompatible protocol before fetching", async () => {
    const { repository, provider: savedProvider, service } = setup("anthropic_messages");
    repository.insertModel(modelInput(savedProvider.id));
    const imageModel = repository.getProvider(savedProvider.id)?.models[0];
    if (!imageModel) throw new Error("Image model missing.");
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    await expect(service.testConnection(savedProvider.id, imageModel.id)).rejects.toThrow(
      "OpenAI Images、OpenAI Chat Completions 或 OpenAI Responses",
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
});
