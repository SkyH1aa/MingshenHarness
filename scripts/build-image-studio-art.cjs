const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { mkdir, readFile, readdir, writeFile } = require("node:fs/promises");
const { createRequire } = require("node:module");
const path = require("node:path");

const desktopRequire = createRequire(path.join(__dirname, "../apps/desktop/package.json"));
const sharp = desktopRequire("sharp");
const assetDirectory = path.join(__dirname, "../apps/desktop/src/renderer/src/assets/image-studio-art");
const manifestPath = path.join(assetDirectory, "sources.json");
const apiBase = "https://collectionapi.metmuseum.org/public/collection/v1/objects/";
const documentationUrl = "https://metmuseum.github.io/";
const licenseUrl = "https://creativecommons.org/publicdomain/zero/1.0/";
const width = 320;
const height = 240;
const maxAssetBytes = 48 * 1024;
const maxDownloadBytes = 10 * 1024 * 1024;
const maxMetadataBytes = 256 * 1024;
const maxInputPixels = 40 * 1000 * 1000;
const specifications = [
  {
    stem: "cypresses",
    objectId: 436535,
    title: "Wheat Field with Cypresses",
    artist: "Vincent van Gogh",
    originalImageUrl: "https://images.metmuseum.org/CRDImages/ep/original/DP-42549-001.jpg",
    downloadUrl: "https://images.metmuseum.org/CRDImages/ep/web-large/DP-42549-001.jpg",
  },
  {
    stem: "irises",
    objectId: 436528,
    title: "Irises",
    artist: "Vincent van Gogh",
    originalImageUrl: "https://images.metmuseum.org/CRDImages/ep/original/DP346474.jpg",
    downloadUrl: "https://images.metmuseum.org/CRDImages/ep/web-large/DP346474.jpg",
  },
  {
    stem: "venice",
    objectId: 437853,
    title: "Venice, from the Porch of Madonna della Salute",
    artist: "Joseph Mallord William Turner",
    originalImageUrl: "https://images.metmuseum.org/CRDImages/ep/original/DP169568.jpg",
    downloadUrl: "https://images.metmuseum.org/CRDImages/ep/web-large/DP169568.jpg",
  },
];

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function validateSource(record, specification) {
  assert.equal(record.objectId, specification.objectId);
  assert.equal(record.title, specification.title);
  assert.equal(record.artist, specification.artist);
  assert.equal(record.isPublicDomain, true, "Only public-domain Met objects may be bundled");
  assert.equal(record.apiUrl, `${apiBase}${specification.objectId}`);
  assert.equal(record.pageUrl, `https://www.metmuseum.org/art/collection/search/${specification.objectId}`);
  assert.equal(record.originalImageUrl, specification.originalImageUrl);
  assert.equal(record.downloadUrl, specification.downloadUrl);
  assert.equal(record.license, "CC0-1.0");
  assert.equal(record.licenseUrl, licenseUrl);
  assert.equal(record.openAccessDocumentationUrl, documentationUrl);
  assert.match(record.apiResponseSha256, /^[a-f0-9]{64}$/);
  assert.match(record.downloadSha256, /^[a-f0-9]{64}$/);
  assert.ok(Number.isInteger(record.downloadBytes) && record.downloadBytes > 0);
  assert.ok(record.downloadBytes <= maxDownloadBytes);
  assert.ok(typeof record.creditLine === "string" && record.creditLine.length > 0);
  assert.ok(typeof record.objectDate === "string" && record.objectDate.length > 0);
  assert.ok(Number.isFinite(Date.parse(record.verifiedAt)));
}

async function fetchBounded(url, maxBytes, mimeType) {
  const parsed = new URL(url);
  assert.equal(parsed.protocol, "https:");
  assert.ok(["collectionapi.metmuseum.org", "images.metmuseum.org"].includes(parsed.hostname));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error("Met request exceeded 30 seconds")), 30_000);
  let reader;
  let complete = false;
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: "error",
      headers: { Accept: mimeType, "User-Agent": "MingshenHarness-ArtAssetBuilder/1.0" },
    });
    assert.ok(response.ok, `Met request failed: ${response.status} ${url}`);
    assert.equal(response.headers.get("content-type")?.split(";")[0].trim(), mimeType);
    const contentLength = response.headers.get("content-length");
    if (contentLength !== null) {
      assert.match(contentLength, /^\d+$/);
      assert.ok(Number(contentLength) <= maxBytes, `Met response exceeds ${maxBytes} bytes`);
    }
    assert.ok(response.body, "Met response has no body");
    reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      assert.ok(bytes <= maxBytes, `Met response exceeds ${maxBytes} bytes`);
      chunks.push(next.value);
    }
    complete = true;
    assert.ok(bytes > 0, "Met response is empty");
    return Buffer.concat(chunks, bytes);
  } finally {
    if (!complete) await reader?.cancel().catch(() => undefined);
    reader?.releaseLock();
    clearTimeout(timeout);
  }
}

async function checkAsset(record, encoded) {
  assert.equal(record.file, `${record.stem}.webp`);
  assert.equal(record.width, width);
  assert.equal(record.height, height);
  assert.equal(record.bytes, encoded.length);
  assert.ok(encoded.length > 0 && encoded.length <= maxAssetBytes, `${record.file} exceeds 48 KiB`);
  assert.equal(record.sha256, sha256(encoded), `${record.file} does not match its provenance hash`);
  const metadata = await sharp(encoded, { limitInputPixels: width * height, failOn: "error" }).metadata();
  assert.equal(metadata.format, "webp");
  assert.equal(metadata.width, width);
  assert.equal(metadata.height, height);
  assert.equal(metadata.pages ?? 1, 1);
  assert.equal(metadata.hasAlpha, false);
  assert.equal(metadata.orientation, undefined);
  assert.equal(metadata.exif, undefined);
  assert.equal(metadata.xmp, undefined);
  assert.equal(metadata.icc, undefined);
  await sharp(encoded, { limitInputPixels: width * height, failOn: "error" }).raw().toBuffer();
}

async function readManifest() {
  try {
    return JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function check(manifest) {
  assert.ok(manifest, "Build the Met art assets before running --check");
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.provider, "The Metropolitan Museum of Art Open Access");
  assert.equal(manifest.assets.length, specifications.length);
  const expectedFiles = ["sources.json", ...specifications.map(({ stem }) => `${stem}.webp`)].sort();
  assert.deepEqual((await readdir(assetDirectory)).sort(), expectedFiles);
  for (const [index, specification] of specifications.entries()) {
    const record = manifest.assets[index];
    assert.equal(record.stem, specification.stem);
    validateSource(record, specification);
    await checkAsset(record, await readFile(path.join(assetDirectory, record.file)));
    console.log(JSON.stringify({ file: record.file, bytes: record.bytes, sha256: record.sha256, checked: true }));
  }
}

async function build(previousManifest) {
  const assets = [];
  const outputs = [];
  for (const specification of specifications) {
    const apiUrl = `${apiBase}${specification.objectId}`;
    const apiBytes = await fetchBounded(apiUrl, maxMetadataBytes, "application/json");
    const object = JSON.parse(apiBytes.toString("utf8"));
    const record = {
      stem: specification.stem,
      objectId: object.objectID,
      title: object.title,
      artist: object.artistDisplayName,
      objectDate: object.objectDate,
      creditLine: object.creditLine,
      isPublicDomain: object.isPublicDomain,
      apiUrl,
      pageUrl: object.objectURL,
      originalImageUrl: object.primaryImage,
      downloadUrl: object.primaryImageSmall,
      license: "CC0-1.0",
      licenseUrl,
      openAccessDocumentationUrl: documentationUrl,
      apiResponseSha256: sha256(apiBytes),
      verifiedAt: new Date().toISOString(),
    };
    assert.equal(record.isPublicDomain, true, `Met object ${specification.objectId} is not public domain`);
    assert.equal(record.downloadUrl, specification.downloadUrl, "Met image URL changed; review before updating");
    const source = await fetchBounded(record.downloadUrl, maxDownloadBytes, "image/jpeg");
    record.downloadBytes = source.length;
    record.downloadSha256 = sha256(source);
    validateSource(record, specification);
    const previous = previousManifest?.assets?.find((asset) => asset.objectId === record.objectId);
    if (previous) {
      assert.equal(record.downloadSha256, previous.downloadSha256, "Met image bytes changed; review provenance before updating");
    }
    const metadata = await sharp(source, { limitInputPixels: maxInputPixels, failOn: "error" }).metadata();
    assert.equal(metadata.format, "jpeg");
    assert.equal(metadata.pages ?? 1, 1);
    assert.ok(metadata.width > 0 && metadata.height > 0);
    assert.ok(metadata.width * metadata.height <= maxInputPixels);
    let encoded;
    for (const quality of [82, 76, 68, 60, 52]) {
      encoded = await sharp(source, { limitInputPixels: maxInputPixels, failOn: "error", sequentialRead: true })
        .rotate()
        .resize(width, height, { fit: "cover", position: "centre" })
        .toColourspace("srgb")
        .removeAlpha()
        .webp({ quality, effort: 6, smartSubsample: true })
        .toBuffer();
      record.encoding = { format: "webp", quality, effort: 6, smartSubsample: true, fit: "cover", position: "centre" };
      if (encoded.length <= maxAssetBytes) break;
    }
    Object.assign(record, { file: `${record.stem}.webp`, width, height, bytes: encoded.length, sha256: sha256(encoded) });
    await checkAsset(record, encoded);
    assets.push(record);
    outputs.push(encoded);
  }
  const manifest = {
    schemaVersion: 1,
    provider: "The Metropolitan Museum of Art Open Access",
    usage: "Local decorative artwork previews; not user-generated image history. Center-cropped and resized from official public-domain JPEGs.",
    encoder: { sharp: sharp.versions.sharp, vips: sharp.versions.vips },
    assets,
  };
  await mkdir(assetDirectory, { recursive: true });
  for (const [index, record] of assets.entries()) await writeFile(path.join(assetDirectory, record.file), outputs[index]);
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  await check(manifest);
}

async function main() {
  const arguments_ = process.argv.slice(2);
  assert.ok(arguments_.length <= 1 && arguments_.every((argument) => argument === "--check"), "Usage: node scripts/build-image-studio-art.cjs [--check]");
  const manifest = await readManifest();
  if (arguments_.includes("--check")) await check(manifest);
  else await build(manifest);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
