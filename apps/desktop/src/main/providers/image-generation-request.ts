import type { ProviderProtocol } from "../../shared/domain";
import {
  IMAGE_STUDIO_MAX_REFERENCE_IMAGES,
  IMAGE_STUDIO_MAX_SINGLE_BYTES,
  type ImageStudioGenerationSettings,
  type ImageStudioRequestProtocol,
  imageStudioApiParameters,
  resolveImageStudioApiProtocol,
  validateImageStudioGenerationSettings,
} from "../../shared/image-studio";

export interface ImageGenerationReference {
  bytes: Uint8Array;
  mimeType: string;
}

export interface ImageGenerationRequest {
  protocol: ImageStudioRequestProtocol;
  path: string;
  body: Record<string, unknown> | FormData;
}

const REFERENCE_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

function referenceDataUrl(image: ImageGenerationReference): string {
  return `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString("base64")}`;
}

function assertReferences(images: ImageGenerationReference[]): void {
  if (images.length > IMAGE_STUDIO_MAX_REFERENCE_IMAGES)
    throw new Error(`参考图最多 ${IMAGE_STUDIO_MAX_REFERENCE_IMAGES} 张。`);
  for (const image of images) {
    if (
      !Object.hasOwn(REFERENCE_EXTENSIONS, image.mimeType) ||
      !(image.bytes instanceof Uint8Array) ||
      image.bytes.byteLength === 0 ||
      image.bytes.byteLength > IMAGE_STUDIO_MAX_SINGLE_BYTES
    )
      throw new Error("参考图必须是单张不超过 25 MiB 的 PNG、JPEG 或 WebP 图片。");
  }
}

function imageProtocol(
  configured: ImageStudioGenerationSettings["apiProtocol"],
  providerProtocol: ProviderProtocol,
): ImageStudioRequestProtocol {
  const protocol = resolveImageStudioApiProtocol(configured, providerProtocol);
  if (!protocol) throw new Error("当前供应商协议不支持生图，请选择兼容的生图接口协议。");
  return protocol;
}

function promptWithRequestedSettings(
  prompt: string,
  settings: ImageStudioGenerationSettings,
  includeVisualSettings: boolean,
): string {
  const requests: string[] = [];
  if (settings.imageCount > 1) requests.push(`Generate ${settings.imageCount} images`);
  if (includeVisualSettings && settings.resolution !== "auto")
    requests.push(`Target size: ${settings.width}x${settings.height} pixels`);
  if (includeVisualSettings && settings.quality !== "auto")
    requests.push(`Quality: ${settings.quality}`);
  if (includeVisualSettings && settings.transparentBackground)
    requests.push("Use a transparent background");
  return requests.length > 0 ? `${prompt}\n\nImage request: ${requests.join("; ")}.` : prompt;
}

export function buildImageGenerationRequest(input: {
  providerProtocol: ProviderProtocol;
  modelId: string;
  prompt: string;
  generation: ImageStudioGenerationSettings;
  referenceImages?: ImageGenerationReference[];
}): ImageGenerationRequest {
  const settings = validateImageStudioGenerationSettings(input.generation);
  const parameters = imageStudioApiParameters(settings);
  const images = input.referenceImages ?? [];
  assertReferences(images);
  const protocol = imageProtocol(settings.apiProtocol, input.providerProtocol);

  if (protocol === "openai_images") {
    const fields = { model: input.modelId, prompt: input.prompt, ...parameters };
    if (images.length === 0) return { protocol, path: "/images/generations", body: fields };

    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.append(key, String(value));
    for (const [index, image] of images.entries()) {
      const filename = `reference-${index + 1}.${REFERENCE_EXTENSIONS[image.mimeType]}`;
      form.append(
        images.length === 1 ? "image" : "image[]",
        new Blob([Uint8Array.from(image.bytes)], { type: image.mimeType }),
        filename,
      );
    }
    return { protocol, path: "/images/edits", body: form };
  }

  if (protocol === "openai_chat_completions") {
    const prompt = promptWithRequestedSettings(
      input.prompt,
      settings,
      settings.parameterMode !== "minimal",
    );
    const content = [
      { type: "text", text: prompt },
      ...images.map((image) => ({
        type: "image_url",
        image_url: { url: referenceDataUrl(image) },
      })),
    ];
    return {
      protocol,
      path: "/chat/completions",
      body: {
        model: input.modelId,
        messages: [{ role: "user", content }],
        stream: false,
        ...(settings.parameterMode === "minimal" ? {} : { modalities: ["image", "text"] }),
      },
    };
  }

  const { n: _n, response_format: _responseFormat, size, quality, ...toolParameters } = parameters;
  const prompt = promptWithRequestedSettings(input.prompt, settings, false);
  return {
    protocol,
    path: "/responses",
    body: {
      model: input.modelId,
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: prompt },
            ...images.map((image) => ({ type: "input_image", image_url: referenceDataUrl(image) })),
          ],
        },
      ],
      tools: [
        {
          type: "image_generation",
          ...toolParameters,
          ...(size && size !== "auto" ? { size } : {}),
          ...(quality && quality !== "auto" ? { quality } : {}),
        },
      ],
      tool_choice: { type: "image_generation" },
      stream: false,
    },
  };
}
