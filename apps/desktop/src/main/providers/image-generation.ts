import { createHash } from "node:crypto";
import {
  IMAGE_STUDIO_MAX_GENERATED_COUNT,
  IMAGE_STUDIO_MAX_GENERATION_BYTES,
  IMAGE_STUDIO_MAX_SINGLE_BYTES,
  type ImageStudioAsset,
} from "../../shared/image-studio";
import type { ImageGenerationRemotePayload } from "./image-result-download";
import { detectImage } from "./image-validation";

const MAX_BASE64_CHARACTERS = Math.ceil((IMAGE_STUDIO_MAX_SINGLE_BYTES * 4) / 3) + 8;
const MAX_BASE64_RAW_CHARACTERS = MAX_BASE64_CHARACTERS * 2;
const MAX_RESPONSE_ENTRIES = 10_000;
const MAX_MARKDOWN_ALT_LENGTH = 1_024;
const MAX_MARKDOWN_TITLE_LENGTH = 8_192;
const MAX_INSPECTED_IMAGE_CHARACTERS =
  IMAGE_STUDIO_MAX_GENERATED_COUNT * MAX_BASE64_CHARACTERS + 1024 * 1024;

export type { ImageGenerationRemotePayload } from "./image-result-download";

export interface ImageGenerationPayload {
  base64: string;
  mimeType: ImageStudioAsset["mimeType"];
  byteLength: number;
  revisedPrompt: string | null;
  width: number;
  height: number;
  extension: string;
}

export type ImageGenerationCandidateWarningCode =
  | "invalid_result"
  | "invalid_base64"
  | "invalid_image"
  | "url_too_long"
  | "base64_budget_exceeded";

export interface ImageGenerationCandidateWarning {
  imageIndex: number;
  code: ImageGenerationCandidateWarningCode;
  message: string;
}

export interface ImageGenerationCandidateParseResult {
  resultCount: number;
  candidates: Array<ImageGenerationPayload | ImageGenerationRemotePayload>;
  warnings: ImageGenerationCandidateWarning[];
}

export type ImageGenerationResponseErrorCode =
  | "provider_error"
  | "provider_refused"
  | "text_only"
  | "empty_response"
  | "response_too_complex";

export class ImageGenerationResponseError extends Error {
  constructor(
    readonly code: ImageGenerationResponseErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ImageGenerationResponseError";
  }
}

const MAX_GENERATION_BYTES = IMAGE_STUDIO_MAX_GENERATION_BYTES;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function decodeStrictBase64Image(value: string): Buffer {
  if (value.length > MAX_BASE64_RAW_CHARACTERS)
    throw new Error("供应商返回的 Base64 图片为空或超过 25 MiB。");
  const encoded = value.replace(/\s+/g, "");
  if (!encoded || encoded.length > MAX_BASE64_CHARACTERS) {
    throw new Error("供应商返回的 Base64 图片为空或超过 25 MiB。");
  }
  const unpadded = encoded.replace(/=+$/, "");
  if (
    !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) ||
    !/^[A-Za-z0-9+/]*$/.test(unpadded) ||
    unpadded.length % 4 === 1 ||
    (encoded.includes("=") &&
      (encoded.length % 4 !== 0 ||
        encoded.length - unpadded.length !== (4 - (unpadded.length % 4)) % 4))
  ) {
    throw new Error("供应商返回的 Base64 图片格式无效。");
  }
  const canonicalInput = unpadded.padEnd(Math.ceil(unpadded.length / 4) * 4, "=");
  const bytes = Buffer.from(canonicalInput, "base64");
  if (
    !bytes.length ||
    bytes.length > IMAGE_STUDIO_MAX_SINGLE_BYTES ||
    bytes.toString("base64").replace(/=+$/, "") !== unpadded
  ) {
    throw new Error("供应商返回的 Base64 图片为空、格式无效或超过 25 MiB。");
  }
  return bytes;
}

export async function parseImageGenerationResponse(
  payload: unknown,
): Promise<ImageGenerationPayload> {
  const images = await parseImageGenerationResponses(payload);
  const first = images[0];
  if (!first) throw new Error("图片供应商没有返回图片。");
  return first;
}

export async function parseImageGenerationResponses(
  payload: unknown,
): Promise<ImageGenerationPayload[]> {
  const record = asRecord(payload);
  if (!Array.isArray(record?.data) || record.data.length === 0) {
    throw new Error(
      "供应商没有返回 Base64 图片。为避免主进程访问任意远程地址，不接受仅返回 URL 的响应。",
    );
  }
  if (record.data.length > IMAGE_STUDIO_MAX_GENERATED_COUNT)
    throw new Error(`供应商返回的图片数量超过 ${IMAGE_STUDIO_MAX_GENERATED_COUNT} 张上限。`);

  const results: ImageGenerationPayload[] = [];
  let totalBytes = 0;
  for (const value of record.data) {
    const item = asRecord(value);
    if (typeof item?.b64_json !== "string" || !item.b64_json.trim()) {
      throw new Error(
        "供应商返回的图片中包含非 Base64 结果。为避免主进程访问任意远程地址，不接受仅返回 URL 的响应。",
      );
    }
    const bytes = decodeStrictBase64Image(item.b64_json);
    totalBytes += bytes.length;
    if (totalBytes > MAX_GENERATION_BYTES)
      throw new Error("供应商返回图片的合计大小超过 100 MiB 安全上限。");
    const image = await detectImage(bytes);
    results.push({
      base64: bytes.toString("base64"),
      mimeType: image.mimeType,
      width: image.width,
      height: image.height,
      extension: image.extension,
      byteLength: bytes.length,
      revisedPrompt:
        typeof item.revised_prompt === "string" ? item.revised_prompt.slice(0, 8_000) : null,
    });
  }
  return results;
}

export async function parseImageGenerationCandidates(
  payload: unknown,
): Promise<Array<ImageGenerationPayload | ImageGenerationRemotePayload>> {
  return (await parseImageGenerationCandidatesDetailed(payload)).candidates;
}

interface ExtractedImageResults {
  items: unknown[];
  hasText: boolean;
  refused: boolean;
  providerError: boolean;
}

function parseMarkdownImageDestination(
  text: string,
  start: number,
  visit: () => void,
): { link: string; end: number } | null {
  let cursor = start;
  while (cursor < text.length && /[\t \r\n]/.test(text[cursor] ?? "")) cursor++;
  const angled = text[cursor] === "<";
  if (angled) cursor++;
  const linkStart = cursor;
  const isData = /^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(
    text.slice(cursor, cursor + 40),
  );
  if (!isData && !/^https:\/\//i.test(text.slice(cursor, cursor + 8))) return null;
  const maxLength = isData ? MAX_BASE64_CHARACTERS + 40 : 8_192;
  const limit = Math.min(text.length, linkStart + maxLength + 1);
  let linkEnd = -1;
  if (angled) {
    const end = text.indexOf(">", cursor);
    if (end < 0 || end >= limit || /[\s<>]/.test(text.slice(cursor, end))) return null;
    linkEnd = end;
    cursor = end + 1;
  } else {
    const delimiters = /[\\()\s]/g;
    delimiters.lastIndex = cursor;
    let depth = 0;
    for (
      let match = delimiters.exec(text);
      match && match.index < limit;
      match = delimiters.exec(text)
    ) {
      visit();
      const value = match[0];
      if (value === "\\") {
        if (delimiters.lastIndex >= limit) return null;
        delimiters.lastIndex++;
      } else if (value === "(") {
        if (++depth > 32) return null;
      } else if (value === ")" && depth > 0) {
        depth--;
      } else if (value === ")" || /\s/.test(value)) {
        if (depth !== 0) return null;
        linkEnd = match.index;
        cursor = match.index;
        break;
      }
    }
    if (linkEnd < 0) return null;
  }
  while (cursor < text.length && /[\t \r\n]/.test(text[cursor] ?? "")) cursor++;
  if (text[cursor] !== ")") {
    const opening = text[cursor];
    if (opening !== '"' && opening !== "'" && opening !== "(") return null;
    const closing = opening === "(" ? ")" : opening;
    const titleLimit = Math.min(text.length, cursor + MAX_MARKDOWN_TITLE_LENGTH + 1);
    cursor++;
    while (cursor < titleLimit && text[cursor] !== closing) {
      if (text[cursor] === "\\") cursor++;
      cursor++;
    }
    if (cursor >= titleLimit || text[cursor] !== closing) return null;
    cursor++;
    while (cursor < text.length && /[\t \r\n]/.test(text[cursor] ?? "")) cursor++;
    if (text[cursor] !== ")") return null;
  }
  const raw = text.slice(linkStart, linkEnd);
  return { link: raw.includes("\\") ? raw.replace(/\\([\\()])/g, "$1") : raw, end: cursor };
}

function extractImageResults(payload: unknown): ExtractedImageResults {
  const record = asRecord(payload);
  const extracted: ExtractedImageResults = {
    items: [],
    hasText: false,
    refused: false,
    providerError: Boolean(record?.error),
  };
  let visitedEntries = 0;
  let inspectedImageCharacters = 0;
  const seenResults = new Set<string>();

  const visit = () => {
    visitedEntries += 1;
    if (visitedEntries > MAX_RESPONSE_ENTRIES)
      throw new ImageGenerationResponseError(
        "response_too_complex",
        "供应商返回的结果过于复杂，无法安全解析。",
      );
  };
  const append = (item: unknown, preserveDuplicate = false) => {
    const candidate = asRecord(item);
    const keyValue =
      typeof candidate?.b64_json === "string" && candidate.b64_json.trim()
        ? candidate.b64_json
        : typeof candidate?.url === "string" && candidate.url.trim()
          ? candidate.url
          : null;
    if (keyValue !== null) {
      const kind = keyValue === candidate?.b64_json ? "base64" : "url";
      const maxKeyLength = kind === "base64" ? MAX_BASE64_RAW_CHARACTERS : 8_192;
      if (keyValue.length <= maxKeyLength) {
        inspectedImageCharacters += keyValue.length;
        if (inspectedImageCharacters > MAX_INSPECTED_IMAGE_CHARACTERS)
          throw new ImageGenerationResponseError(
            "response_too_complex",
            "供应商返回的图片结果超过安全解析预算。",
          );
        const key = `${kind}:${createHash("sha256").update(keyValue).digest("hex")}`;
        if (!preserveDuplicate && seenResults.has(key)) return;
        seenResults.add(key);
      }
    }
    extracted.items.push(item);
    if (extracted.items.length > IMAGE_STUDIO_MAX_GENERATED_COUNT)
      throw new Error(`供应商返回的图片数量超过 ${IMAGE_STUDIO_MAX_GENERATED_COUNT} 张上限。`);
  };
  const appendImage = (value: unknown, revisedPrompt: unknown, allowRawBase64 = false) => {
    const item = asRecord(value);
    const imageUrl = item?.image_url ?? item?.image;
    const urlRecord = asRecord(imageUrl);
    const raw =
      typeof value === "string"
        ? value
        : typeof imageUrl === "string"
          ? imageUrl
          : typeof urlRecord?.url === "string"
            ? urlRecord.url
            : typeof item?.url === "string"
              ? item.url
              : typeof item?.b64_json === "string"
                ? item.b64_json
                : typeof item?.base64 === "string"
                  ? item.base64
                  : typeof item?.data === "string"
                    ? item.data
                    : null;
    const prompt = typeof item?.revised_prompt === "string" ? item.revised_prompt : revisedPrompt;
    const prefix =
      typeof raw === "string" ? /^data:image\/(?:png|jpe?g|webp|gif);base64,/i.exec(raw) : null;
    if (prefix && typeof raw === "string") {
      append({ b64_json: raw.slice(prefix[0].length), revised_prompt: prompt });
    } else if (typeof raw === "string" && /^https:\/\//i.test(raw)) {
      // The existing preview/download path validates the URL and obtains consent before fetching.
      append({ url: raw, revised_prompt: prompt });
    } else if (
      typeof raw === "string" &&
      (allowRawBase64 ||
        typeof item?.b64_json === "string" ||
        typeof item?.base64 === "string" ||
        typeof item?.data === "string")
    ) {
      append({ b64_json: raw, revised_prompt: prompt });
    } else {
      append({ revised_prompt: prompt });
    }
  };
  const inspectText = (text: unknown) => {
    if (typeof text !== "string" || !text.trim()) return;
    extracted.hasText = true;
    const markdownTokens = /\\[\s\S]|`+|~+/g;
    let tokenOffset = 0;
    let inlineTicks = 0;
    let fence: { marker: string; length: number } | null = null;
    const advanceMarkdownState = (target: number): boolean => {
      markdownTokens.lastIndex = tokenOffset;
      let escaped = false;
      for (
        let token = markdownTokens.exec(text);
        token && token.index < target;
        token = markdownTokens.exec(text)
      ) {
        visit();
        const value = token[0];
        if (value.startsWith("\\")) {
          if (!fence && token.index + value.length > target) escaped = true;
          continue;
        }
        const marker = value[0];
        let previous = token.index - 1;
        while (previous >= 0 && token.index - previous <= 3 && text[previous] === " ") previous--;
        const fencePosition = value.length >= 3 && (previous < 0 || text[previous] === "\n");
        if (fence) {
          if (marker === fence.marker && value.length >= fence.length && fencePosition) {
            const lineEnd = text.indexOf("\n", markdownTokens.lastIndex);
            const suffix = text.slice(
              markdownTokens.lastIndex,
              lineEnd < 0 ? text.length : lineEnd,
            );
            if (/^[\t \r]*$/.test(suffix)) fence = null;
          }
        } else if (inlineTicks) {
          if (marker === "`" && value.length === inlineTicks) inlineTicks = 0;
        } else if (fencePosition) {
          fence = { marker: marker ?? "", length: value.length };
        } else if (marker === "`") {
          inlineTicks = value.length;
        }
      }
      tokenOffset = target;
      return escaped || Boolean(fence) || inlineTicks > 0;
    };
    let offset = 0;
    while (offset < text.length) {
      const start = text.indexOf("![", offset);
      if (start < 0) break;
      visit();
      if (advanceMarkdownState(start)) {
        offset = start + 2;
        continue;
      }
      const altOffset = text
        .slice(start + 2, start + 2 + MAX_MARKDOWN_ALT_LENGTH + 2)
        .indexOf("](");
      if (altOffset < 0) {
        offset = start + 2;
        continue;
      }
      const altEnd = start + 2 + altOffset;
      const destination = parseMarkdownImageDestination(text, altEnd + 2, visit);
      if (!destination) {
        offset = start + 2;
        continue;
      }
      appendImage(destination.link, null);
      offset = destination.end + 1;
      tokenOffset = offset;
    }
  };
  const inspectContent = (content: unknown) => {
    if (typeof content === "string") {
      inspectText(content);
      return;
    }
    if (!Array.isArray(content)) return;
    for (const value of content) {
      visit();
      const item = asRecord(value);
      if (!item) continue;
      if (item.type === "image_url" || item.type === "output_image")
        appendImage(item, item.revised_prompt);
      else if (item.type === "text" || item.type === "output_text") inspectText(item.text);
      else if (item.type === "refusal" && typeof item.refusal === "string" && item.refusal.trim())
        extracted.refused = true;
    }
  };

  if (Array.isArray(record?.data)) {
    if (record.data.length > IMAGE_STUDIO_MAX_GENERATED_COUNT)
      throw new Error(`供应商返回的图片数量超过 ${IMAGE_STUDIO_MAX_GENERATED_COUNT} 张上限。`);
    for (const value of record.data) {
      visit();
      const item = asRecord(value);
      const encoded =
        typeof item?.b64_json === "string" && item.b64_json.trim() ? item.b64_json : null;
      const dataUrl = encoded ?? (typeof item?.url === "string" ? item.url : null);
      const prefix =
        typeof dataUrl === "string"
          ? /^data:image\/(?:png|jpe?g|webp|gif);base64,/i.exec(dataUrl)
          : null;
      if (prefix && dataUrl && item) {
        append(
          {
            ...item,
            b64_json: dataUrl.slice(prefix[0].length),
            ...(encoded === null ? { url: undefined } : {}),
          },
          true,
        );
      } else append(value, true);
    }
  }
  if (Array.isArray(record?.choices)) {
    for (const value of record.choices) {
      visit();
      const choice = asRecord(value);
      const message = asRecord(choice?.message);
      if (choice?.finish_reason === "content_filter") extracted.refused = true;
      if (typeof message?.refusal === "string" && message.refusal.trim()) extracted.refused = true;
      if (Array.isArray(message?.images)) {
        for (const image of message.images) {
          visit();
          appendImage(image, null);
        }
      }
      inspectContent(message?.content);
    }
  }
  if (Array.isArray(record?.output)) {
    for (const value of record.output) {
      visit();
      const item = asRecord(value);
      if (!item) continue;
      if (item.type === "image_generation_call")
        appendImage(item.result, item.revised_prompt, true);
      else if (item.type === "output_image") appendImage(item, item.revised_prompt);
      else if (item.type === "message") inspectContent(item.content);
      else if (item.type === "output_text") inspectText(item.text);
      else if (item.type === "refusal" && typeof item.refusal === "string" && item.refusal.trim())
        extracted.refused = true;
    }
  }
  return extracted;
}

export async function parseImageGenerationCandidatesDetailed(
  payload: unknown,
): Promise<ImageGenerationCandidateParseResult> {
  const extracted = extractImageResults(payload);
  if (extracted.items.length === 0) {
    if (extracted.providerError)
      throw new ImageGenerationResponseError(
        "provider_error",
        "图片供应商返回了错误，请检查模型和生图接口配置。",
      );
    if (extracted.refused)
      throw new ImageGenerationResponseError(
        "provider_refused",
        "图片供应商拒绝了本次生成请求，请检查内容及模型权限。",
      );
    if (extracted.hasText)
      throw new ImageGenerationResponseError(
        "text_only",
        "图片供应商只返回了文字，没有返回图片，请检查模型和生图接口配置。",
      );
    throw new ImageGenerationResponseError("empty_response", "供应商没有返回图片结果。");
  }

  const candidates: Array<ImageGenerationPayload | ImageGenerationRemotePayload> = [];
  const warnings: ImageGenerationCandidateWarning[] = [];
  let totalBase64Bytes = 0;
  for (const [index, value] of extracted.items.entries()) {
    const imageIndex = index + 1;
    const item = asRecord(value);
    if (!item) {
      warnings.push({
        imageIndex,
        code: "invalid_result",
        message: `第 ${imageIndex} 个图片结果格式无效，已跳过。`,
      });
      continue;
    }
    const revisedPrompt =
      typeof item.revised_prompt === "string" ? item.revised_prompt.slice(0, 8_000) : null;
    let base64Failure: ImageGenerationCandidateWarning | null = null;
    if (typeof item.b64_json === "string" && item.b64_json.trim()) {
      let bytes: Buffer | null = null;
      try {
        bytes = decodeStrictBase64Image(item.b64_json);
      } catch {
        base64Failure = {
          imageIndex,
          code: "invalid_base64",
          message: `第 ${imageIndex} 个图片结果的 Base64 格式无效，已跳过该结果。`,
        };
      }
      if (bytes) {
        if (totalBase64Bytes + bytes.length <= MAX_GENERATION_BYTES) {
          try {
            const image = await detectImage(bytes);
            totalBase64Bytes += bytes.length;
            candidates.push({
              base64: bytes.toString("base64"),
              mimeType: image.mimeType,
              width: image.width,
              height: image.height,
              extension: image.extension,
              byteLength: bytes.length,
              revisedPrompt,
            });
            continue;
          } catch {
            base64Failure = {
              imageIndex,
              code: "invalid_image",
              message: `第 ${imageIndex} 个图片结果的图片内容无效，已跳过该结果。`,
            };
          }
        } else {
          base64Failure = {
            imageIndex,
            code: "base64_budget_exceeded",
            message: `第 ${imageIndex} 个图片结果会使 Base64 合计大小超过 100 MiB，已跳过。`,
          };
        }
      }
    }

    if (typeof item.url === "string" && item.url.trim()) {
      if (item.url.length <= 8_192) {
        if (base64Failure) warnings.push(base64Failure);
        candidates.push({
          url: item.url,
          revisedPrompt,
        });
        continue;
      }
      if (base64Failure) warnings.push(base64Failure);
      warnings.push({
        imageIndex,
        code: "url_too_long",
        message: `第 ${imageIndex} 个图片结果的 URL 过长，无法安全预览，已跳过。`,
      });
      continue;
    }

    warnings.push(
      base64Failure ?? {
        imageIndex,
        code: "invalid_result",
        message: `第 ${imageIndex} 个图片结果既没有有效 Base64，也没有可预览的 URL，已跳过。`,
      },
    );
  }
  return {
    resultCount: extracted.items.length,
    candidates,
    warnings,
  };
}
