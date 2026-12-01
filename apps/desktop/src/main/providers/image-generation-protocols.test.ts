import { describe, expect, it, vi } from "vitest";
import {
  ImageGenerationResponseError,
  parseImageGenerationCandidatesDetailed,
} from "./image-generation";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const DATA_URL = `data:image/png;base64,${PNG}`;

describe("image generation protocol response parsing", () => {
  it("preserves the existing Images data contract and per-item warnings", async () => {
    const parsed = await parseImageGenerationCandidatesDetailed({
      data: [
        { b64_json: PNG, revised_prompt: "original prompt" },
        { url: "http://example.test/legacy-preview" },
        { b64_json: "invalid!" },
      ],
    });
    expect(parsed.resultCount).toBe(3);
    expect(parsed.candidates).toMatchObject([
      { base64: PNG, mimeType: "image/png", revisedPrompt: "original prompt" },
      { url: "http://example.test/legacy-preview", revisedPrompt: null },
    ]);
    expect(parsed.warnings).toEqual([
      expect.objectContaining({ imageIndex: 3, code: "invalid_base64" }),
    ]);
  });

  it("validates image data URLs from Images fields using the same strict decoder", async () => {
    const parsed = await parseImageGenerationCandidatesDetailed({
      data: [{ b64_json: DATA_URL }, { url: DATA_URL }, { b64_json: "data:image/png;base64,not!" }],
    });
    expect(parsed.resultCount).toBe(3);
    expect(parsed.candidates).toMatchObject([{ base64: PNG }, { base64: PNG }]);
    expect(parsed.warnings).toEqual([expect.objectContaining({ code: "invalid_base64" })]);
  });

  it("parses Chat images, structured content and Markdown without discarding images with accompanying text", async () => {
    const parsed = await parseImageGenerationCandidatesDetailed({
      choices: [
        {
          message: {
            images: [{ image_url: { url: DATA_URL } }],
            content: [
              {
                type: "text",
                text: "这是生成结果。![预览](https://example.test/picture?token=secret)",
              },
              { type: "image_url", image_url: { url: "https://example.test/another" } },
            ],
          },
        },
      ],
    });
    expect(parsed.resultCount).toBe(3);
    expect(parsed.candidates).toMatchObject([
      { base64: PNG, mimeType: "image/png" },
      { url: "https://example.test/picture?token=secret" },
      { url: "https://example.test/another" },
    ]);
    expect(parsed.warnings).toEqual([]);
  });

  it("parses Responses image calls and explicit output_image without fetching URLs", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    try {
      const parsed = await parseImageGenerationCandidatesDetailed({
        output: [
          { type: "image_generation_call", result: PNG, revised_prompt: "refined" },
          { type: "output_image", image_url: "https://example.test/result.png" },
          {
            type: "message",
            content: [
              { type: "output_text", text: "这是结果。" },
              { type: "output_image", url: "https://example.test/other.png" },
            ],
          },
        ],
      });
      expect(parsed.candidates).toMatchObject([
        { base64: PNG, revisedPrompt: "refined" },
        { url: "https://example.test/result.png" },
        { url: "https://example.test/other.png" },
      ]);
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("deduplicates repeated Chat and Responses representations before the candidate limit", async () => {
    const images = Array.from({ length: 6 }, (_, i) => `https://example.test/${i}.png`);
    const parsed = await parseImageGenerationCandidatesDetailed({
      choices: [{ message: { images: images.map((url) => ({ image_url: { url } })) } }],
      output: [
        {
          type: "message",
          content: [
            { type: "output_text", text: images.map((url) => `![image](${url})`).join("\n") },
          ],
        },
      ],
    });
    expect(parsed.resultCount).toBe(6);
    expect(parsed.candidates).toHaveLength(6);
  });

  it("parses Markdown image destinations with balanced parentheses and optional titles", async () => {
    const parsed = await parseImageGenerationCandidatesDetailed({
      choices: [
        {
          message: {
            content: [
              "![A](https://example.test/plot_(1).png)",
              '![B](https://example.test/other.png "可选标题")',
              "![C](<https://example.test/angle_(2).png> 'title')",
              "![D](https://example.test/escaped_\\(3\\).png)",
            ].join("\n"),
          },
        },
      ],
    });
    expect(parsed.candidates).toMatchObject([
      { url: "https://example.test/plot_(1).png" },
      { url: "https://example.test/other.png" },
      { url: "https://example.test/angle_(2).png" },
      { url: "https://example.test/escaped_(3).png" },
    ]);
  });

  it("preserves the original Images data count and rejects over ten distinct new candidates", async () => {
    await expect(
      parseImageGenerationCandidatesDetailed({
        data: Array.from({ length: 11 }, () => ({ b64_json: PNG })),
      }),
    ).rejects.toThrow("10 张上限");
    await expect(
      parseImageGenerationCandidatesDetailed({
        choices: [
          {
            message: {
              images: Array.from({ length: 11 }, (_, i) => ({
                image_url: { url: `https://example.test/${i}.png` },
              })),
            },
          },
        ],
      }),
    ).rejects.toThrow("10 张上限");
  });

  it("does not treat ordinary URLs, escaped Markdown, or code samples as generated images", async () => {
    const text = [
      "https://example.test/plain.png",
      "[普通链接](https://example.test/link.png)",
      "\\![转义](https://example.test/escaped.png)",
      "`![代码](https://example.test/inline.png)`",
      "```md",
      "![代码](https://example.test/fenced.png)",
      "```",
    ].join("\n");
    await expect(
      parseImageGenerationCandidatesDetailed({ choices: [{ message: { content: text } }] }),
    ).rejects.toMatchObject({ code: "text_only" });
  });

  it("accepts explicit Markdown data images but does not accept unsupported or invalid data", async () => {
    const parsed = await parseImageGenerationCandidatesDetailed({
      choices: [
        {
          message: {
            content: `![generated](${DATA_URL})`,
            images: [
              { image_url: { url: "data:image/svg+xml;base64,PHN2Zz4=" } },
              { image_url: { url: "data:image/png;base64,bm90LWltYWdl" } },
            ],
          },
        },
      ],
    });
    expect(parsed.candidates).toHaveLength(1);
    expect(parsed.candidates[0]).toMatchObject({ base64: PNG, mimeType: "image/png" });
    expect(parsed.warnings.map((warning) => warning.code)).toEqual([
      "invalid_result",
      "invalid_image",
    ]);
  });

  it.each([
    [{ error: { message: "provider-secret" } }, "provider_error"],
    [{ choices: [{ message: { refusal: "provider-secret" } }] }, "provider_refused"],
    [
      { output: [{ type: "message", content: [{ type: "refusal", refusal: "provider-secret" }] }] },
      "provider_refused",
    ],
    [
      { choices: [{ message: { content: "provider-secret https://example.test/secret" } }] },
      "text_only",
    ],
    [{ output: [] }, "empty_response"],
  ])("classifies image-free result %# without exposing provider text", async (payload, code) => {
    try {
      await parseImageGenerationCandidatesDetailed(payload);
      throw new Error("Expected the response to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(ImageGenerationResponseError);
      expect(error).toMatchObject({ code });
      expect(String(error)).not.toContain("provider-secret");
      expect(String(error)).not.toContain("example.test");
    }
  });

  it("keeps valid images even when the same response contains a refusal or error field", async () => {
    const parsed = await parseImageGenerationCandidatesDetailed({
      error: { message: "private" },
      choices: [{ message: { refusal: "private", images: [{ image_url: { url: DATA_URL } }] } }],
    });
    expect(parsed.candidates).toMatchObject([{ base64: PNG }]);
  });

  it("bounds nested response traversal and keeps warnings free of secrets", async () => {
    await expect(
      parseImageGenerationCandidatesDetailed({
        choices: Array.from({ length: 10_001 }, () => ({})),
      }),
    ).rejects.toMatchObject({ code: "response_too_complex" });
    const parsed = await parseImageGenerationCandidatesDetailed({
      choices: [{ message: { images: [{ image_url: { url: "data:image/png;base64,secret!" } }] } }],
    });
    expect(parsed.candidates).toEqual([]);
    expect(parsed.warnings).toEqual([expect.objectContaining({ code: "invalid_base64" })]);
    expect(JSON.stringify(parsed.warnings)).not.toContain("secret");
  });
});
