import assert from "node:assert/strict";
import { createServer } from "node:http";

// Three 25 MiB references need about 100 MiB when sent as Base64 JSON.
export const MAX_PROTOCOL_FIXTURE_REQUEST_BYTES = 128 * 1024 * 1024;

function readBoundedRequest(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      request.resume();
      reject(error);
    };
    request.once("aborted", () => fail(new Error("Protocol fixture request aborted")));
    request.on("error", fail);
    const length = request.headers["content-length"];
    if (length !== undefined && /^\d+$/.test(length) && Number(length) > MAX_PROTOCOL_FIXTURE_REQUEST_BYTES) {
      fail(new Error("Protocol fixture request exceeds the 128 MiB limit"));
      return;
    }
    request.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_PROTOCOL_FIXTURE_REQUEST_BYTES) {
        fail(new Error("Protocol fixture request exceeds the 128 MiB limit"));
        return;
      }
      chunks.push(chunk);
    });
    request.once("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, size));
    });
  });
}

async function parseRequest(raw, contentType) {
  if (!raw.length) return null;
  if (contentType.toLowerCase().startsWith("multipart/form-data")) {
    const form = await new Response(raw, { headers: { "content-type": contentType } }).formData();
    const result = Object.create(null);
    for (const [key, value] of form.entries()) {
      const parsed = typeof value === "string"
        ? value
        : { name: value.name, type: value.type, base64: Buffer.from(await value.arrayBuffer()).toString("base64") };
      if (Object.hasOwn(result, key)) {
        if (!Array.isArray(result[key])) result[key] = [result[key]];
        result[key].push(parsed);
      } else {
        result[key] = key === "image[]" ? [parsed] : parsed;
      }
    }
    return result;
  }
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw new Error("Protocol fixture received an invalid JSON request body");
  }
}

const routes = {
  V138_UI_IMAGES: ["/v1/images/generations", "v138-chat-image"],
  V138_UI_REFERENCE: ["/v1/images/edits", "v138-chat-image"],
  V138_IMAGES_STANDARD: ["/v1/images/generations", "v138-protocol-image"],
  V138_IMAGES_MINIMAL: ["/v1/images/generations", "v138-protocol-image"],
  V138_REFERENCE_SINGLE: ["/v1/images/edits", "v138-protocol-image"],
  V138_REFERENCE_MANY: ["/v1/images/edits", "v138-protocol-image"],
  V138_LEGACY_MISSING_CHAT: ["/v1/images/edits", "v138-chat-image"],
  V138_LEGACY_MISSING_RESPONSES: ["/v1/images/generations", "v138-responses-image"],
  V138_LEGACY_PROVIDER_CHAT: ["/v1/images/generations", "v138-chat-image"],
  V138_LEGACY_PROVIDER_RESPONSES: ["/v1/images/edits", "v138-responses-image"],
  V138_CHAT_MIXED: ["/v1/chat/completions", "v138-chat-image"],
  V138_CHAT_IMAGES: ["/v1/chat/completions", "v138-chat-image"],
  V138_RESPONSES: ["/v1/responses", "v138-responses-image"],
  V138_ERROR_SIZE: ["/v1/images/generations", "v138-protocol-image"],
  V138_ERROR_FORMAT: ["/v1/images/generations", "v138-protocol-image"],
  V138_TEXT_ONLY: ["/v1/chat/completions", "v138-chat-image"],
  V138_COMPAT_RETRY: ["/v1/images/generations", "v138-chat-image"],
  V138_COMPAT_REFERENCE: ["/v1/images/edits", "v138-protocol-image"],
  V138_COMPAT_1K: ["/v1/images/generations", "v138-protocol-image"],
  V138_COMPAT_RATIO: ["/v1/images/generations", "v138-protocol-image"],
  V138_COMPAT_PIXELS: ["/v1/images/generations", "v138-protocol-image"],
  V138_COMPAT_MAX: ["/v1/images/generations", "v138-protocol-image"],
};

const compatibleSizes = new Set(["auto", "1024x1024", "1536x1024", "1:1", "16:9", "1K", "2K", "4K"]);
const compatibleScenarios = {
  V138_COMPAT_REFERENCE: { size: "auto", referenceCount: 3 },
  V138_COMPAT_1K: { size: "1K" },
  V138_COMPAT_RATIO: { size: "16:9" },
  V138_COMPAT_PIXELS: { size: "1024x1024" },
  V138_COMPAT_MAX: { size: "auto", count: 4 },
};

function assertCompatibleRequest(record, marker, { size, count = 1, referenceCount = 0 }, referenceBase64) {
  const multipart = referenceCount > 0;
  const fileField = referenceCount === 1 ? "image" : "image[]";
  assert.deepEqual(Object.keys(record.body).sort(), ["model", "n", "prompt", "size", ...(multipart ? [fileField] : [])].sort());
  assert.equal(record.body.prompt, `${marker}${multipart ? "\r\n\r\n" : "\n\n"}Avoid these elements: ${marker}_NEGATIVE`);
  assert.equal(record.body.n, multipart ? String(count) : count);
  assert.ok(compatibleSizes.has(record.body.size));
  assert.equal(record.body.size, size);
  if (multipart) {
    const files = referenceCount === 1 ? [record.body.image] : record.body["image[]"];
    assert.equal(files.length, referenceCount);
    for (let index = 0; index < files.length; index++) {
      assert.equal(files[index].name, `reference-${index + 1}.png`);
      assert.equal(files[index].type, "image/png");
      assert.equal(files[index].base64, referenceBase64[index]);
    }
  }
}

function promptFor(record) {
  if (record.path === "/v1/images/generations" || record.path === "/v1/images/edits")
    return record.body?.prompt;
  if (record.path === "/v1/chat/completions") return record.body?.messages?.[0]?.content?.[0]?.text;
  if (record.path === "/v1/responses") return record.body?.input?.[0]?.content?.[0]?.text;
  return undefined;
}

export function createProtocolFixture({ imageBase64, referenceBase64 = [] }) {
  if (typeof imageBase64 !== "string" || !imageBase64) {
    throw new TypeError("imageBase64 must be a nonempty PNG Base64 string");
  }
  const requests = [];
  const fixtureErrors = [];
  const seenMarkers = new Set();
  let compatibleRetryCount = 0;
  const dataUrl = `data:image/png;base64,${imageBase64}`;

  const server = createServer(async (request, response) => {
    const record = {
      method: request.method,
      path: null,
      contentType: String(request.headers["content-type"] ?? ""),
      body: null,
    };
    requests.push(record);
    try {
      record.path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      record.body = await parseRequest(await readBoundedRequest(request), record.contentType);
      const prompt = promptFor(record);
      const marker = typeof prompt === "string" ? prompt.split(/\s/, 1)[0] : "";
      record.marker = marker;
      const route = routes[marker];
      const expectedType = record.path === "/v1/images/edits" ? "multipart/form-data" : "application/json";
      if (!route || request.method !== "POST" || record.path !== route[0] || record.body?.model !== route[1] ||
          !record.contentType.toLowerCase().startsWith(expectedType) ||
          (marker === "V138_COMPAT_RETRY" ? compatibleRetryCount >= 2 : seenMarkers.has(marker)))
        throw new Error(`Unexpected protocol fixture request: ${request.method} ${record.path}, model ${String(record.body?.model)}, marker ${marker || "<missing>"}, type ${record.contentType.split(";")[0]}`);
      if (marker !== "V138_COMPAT_RETRY") seenMarkers.add(marker);
      let status = 200;
      let payload;
      if (marker === "V138_COMPAT_RETRY") {
        compatibleRetryCount++;
        if (compatibleRetryCount === 1) {
          assert.deepEqual(Object.keys(record.body).sort(), ["model", "n", "prompt", "quality", "size"]);
          assert.equal(record.body.prompt, `${marker}\n\nAvoid these elements: ${marker}_NEGATIVE`);
          assert.equal(record.body.n, 1);
          assert.equal(record.body.size, "auto");
          assert.equal(record.body.quality, "auto");
          status = 400;
          payload = { error: { type: "invalid_request_error", message: "Unsupported image request" } };
        } else {
          assertCompatibleRequest(record, marker, { size: "auto" }, referenceBase64);
          payload = { data: [{ b64_json: imageBase64, revised_prompt: "V138 fixture revised" }] };
        }
      } else if (Object.hasOwn(compatibleScenarios, marker)) {
        assertCompatibleRequest(record, marker, compatibleScenarios[marker], referenceBase64);
        const images = marker === "V138_COMPAT_MAX" ? [imageBase64, ...referenceBase64.slice(0, 3)] : [imageBase64];
        assert.equal(images.length, compatibleScenarios[marker].count ?? 1);
        payload = { data: images.map((base64) => ({ b64_json: base64, revised_prompt: "V138 fixture revised" })) };
      } else if (marker === "V138_ERROR_SIZE") {
        status = 400;
        payload = { error: { type: "invalid_request_error", param: "size", code: "invalid_size", message: "Unsupported image size" } };
      } else if (marker === "V138_ERROR_FORMAT") {
        status = 400;
        payload = { error: { type: "invalid_request_error", param: "response_format", code: "invalid_response_format", message: "Unsupported response format" } };
      } else if (marker === "V138_TEXT_ONLY") {
        payload = { choices: [{ index: 0, message: { role: "assistant", content: "V138 fixture returned text only." }, finish_reason: "stop" }] };
      } else if (marker === "V138_CHAT_MIXED") {
        payload = { choices: [{ index: 0, message: { role: "assistant", content: `V138 generated image:\n\n![fixture](${dataUrl})` }, finish_reason: "stop" }] };
      } else if (marker === "V138_CHAT_IMAGES") {
        payload = { choices: [{ index: 0, message: { role: "assistant", content: null, images: [{ type: "image_url", image_url: { url: dataUrl } }] }, finish_reason: "stop" }] };
      } else if (marker === "V138_RESPONSES") {
        payload = { status: "completed", output: [
          { type: "message", role: "assistant", content: [{ type: "output_text", text: "V138 generated image." }] },
          { type: "image_generation_call", status: "completed", result: imageBase64, revised_prompt: "V138 fixture revised" },
        ] };
      } else {
        payload = { data: [{ b64_json: imageBase64, revised_prompt: "V138 fixture revised" }] };
      }
      record.status = status;
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
    } catch (error) {
      fixtureErrors.push(error instanceof Error ? error.stack ?? error.message : String(error));
      if (!response.headersSent) response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "Protocol fixture failed" } }));
    }
  });
  return { server, requests, fixtureErrors };
}
