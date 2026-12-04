// Original Mingshen monochrome ink field, MIT; no external footage or runtime asset service.
// Rebuild: node scripts/build-home-title-video.cjs <local ffmpeg executable>
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFile } = require("node:fs/promises");
const { createRequire } = require("node:module");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const desktopRequire = createRequire(path.join(__dirname, "../apps/desktop/package.json"));
const sharp = desktopRequire("sharp");
const width = 640;
const height = 256;
const fps = 24;
const frames = 60;
const output = path.join(__dirname, "../apps/desktop/src/renderer/src/assets/home-title-ink.webm");

async function main() {
  const encoder = process.argv[2] || process.env.FFMPEG_PATH;
  assert.ok(encoder, "Pass an already installed ffmpeg executable; this script downloads nothing.");
  const input = [];
  for (let frame = 0; frame < frames; frame++) {
    const pixels = Buffer.alloc(width * height * 3);
    const phase = frame / (frames - 1);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const u = x / width;
        const v = y / height;
        const bend = 0.1 * Math.sin(v * 5.6 + phase * 2.4) + 0.045 * Math.sin(v * 13 - phase);
        const field = Math.sin((u + bend - phase * 0.7) * 11 + v * 2.3);
        const fine = Math.sin(u * 28 + v * 4 - phase * 7);
        const value = Math.round(25 + 205 / (1 + Math.exp(-(field + fine * 0.13) * 3.4)));
        const offset = (y * width + x) * 3;
        pixels.fill(value, offset, offset + 3);
      }
    }
    input.push(await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 92 }).toBuffer());
  }
  const encoded = Buffer.concat(input);
  assert.ok(encoded.length < 16 * 1024 * 1024, "Bound the fixed sixty-frame encoder input.");
  const child = spawnSync(encoder, [
    "-hide_banner", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(fps),
    "-c:v", "mjpeg", "-i", "pipe:0", "-an", "-c:v", "libvpx", "-b:v", "240k",
    "-crf", "12", "-deadline", "good", "-cpu-used", "4", "-pix_fmt", "yuv420p",
    "-threads", "1", "-y", output,
  ], { input: encoded, encoding: "utf8", maxBuffer: 1024 * 1024, timeout: 60_000, windowsHide: true });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  const video = await readFile(output);
  assert.ok(video.length < 256 * 1024, "Keep the title-only asset below 256 KiB.");
  console.log(JSON.stringify({ output, width, height, fps, frames, seconds: frames / fps,
    codec: "VP8 / WebM, no audio", bytes: video.length,
    sha256: createHash("sha256").update(video).digest("hex") }, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
