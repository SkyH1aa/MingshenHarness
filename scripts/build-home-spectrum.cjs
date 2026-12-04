const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFile, writeFile } = require("node:fs/promises");
const { createRequire } = require("node:module");
const path = require("node:path");

const desktopRequire = createRequire(path.join(__dirname, "../apps/desktop/package.json"));
const sharp = desktopRequire("sharp");
const { DOMParser, XMLSerializer } = desktopRequire("@xmldom/xmldom");
const assetDirectory = path.join(__dirname, "../apps/desktop/src/renderer/src/assets");
const palettes = {
  night: {
    "ground-violet": "#211b3f",
    "ground-mid": "#15192d",
    "ground-center": "#121626",
    "ground-blue": "#1a2544",
    "ground-edge": "#252848",
    blue: "#709dff",
    violet: "#9c8bff",
    lavender: "#c6baff",
    ice: "#e4f2ff",
    "deep-blue": "#355ed8",
    "deep-violet": "#6650c4",
  },
  day: {
    "ground-violet": "#eae5fb",
    "ground-mid": "#f2f4ff",
    "ground-center": "#fcfcff",
    "ground-blue": "#e3edff",
    "ground-edge": "#dce4fb",
    blue: "#5c92e1",
    violet: "#9877d9",
    lavender: "#b8a4e8",
    ice: "#f4faff",
    "deep-blue": "#316ac3",
    "deep-violet": "#7452b7",
  },
};
const compositions = [
  { source: "home-spectrum.svg", stem: "home-spectrum", width: 1800, height: 1200, alpha: false },
  { source: "home-filaments.svg", stem: "home-filaments", width: 1440, height: 960, alpha: true },
];

async function buildComposition(composition, checkOnly) {
  const template = await readFile(path.join(assetDirectory, composition.source), "utf8");
  for (const [theme, palette] of Object.entries(palettes)) {
    const document = new DOMParser({ onError: (level, message) => {
      throw new Error(`Invalid spectrum SVG (${level}): ${message}`);
    } }).parseFromString(template, "image/svg+xml");
    const elements = Array.from(document.getElementsByTagName("*"));
    for (const element of elements) {
      const tone = element.getAttribute("data-tone");
      if (tone) {
        assert.ok(Object.hasOwn(palette, tone), `Unknown spectrum tone: ${tone}`);
        element.setAttribute("stop-color", palette[tone]);
        element.removeAttribute("data-tone");
      }
      const dayOpacity = element.getAttribute("data-day-opacity");
      if (dayOpacity) {
        if (theme === "day") {
          element.setAttribute(element.tagName === "stop" ? "stop-opacity" : "opacity", dayOpacity);
        }
        element.removeAttribute("data-day-opacity");
      }
    }
    const source = new XMLSerializer().serializeToString(document);
    let image = sharp(Buffer.from(source), { density: 72 }).resize(composition.width, composition.height);
    if (!composition.alpha) image = image.removeAlpha();
    const encoded = await image
      .webp({ quality: composition.alpha ? 90 : 94, alphaQuality: 78, effort: 6, smartSubsample: true })
      .toBuffer();
    const metadata = await sharp(encoded).metadata();
    assert.equal(metadata.width, composition.width);
    assert.equal(metadata.height, composition.height);
    assert.equal(metadata.pages ?? 1, 1);
    assert.equal(metadata.hasAlpha, composition.alpha);
    assert.ok(encoded.length < 256 * 1024, `${composition.stem} ${theme} exceeded the asset budget (${encoded.length} bytes)`);
    const file = path.join(assetDirectory, `${composition.stem}-${theme}.webp`);
    if (checkOnly) assert.deepEqual(await readFile(file), encoded, `${theme} ${composition.stem} must match the template`);
    else await writeFile(file, encoded);
    console.log(JSON.stringify({
      composition: composition.stem,
      theme,
      width: metadata.width,
      height: metadata.height,
      bytes: encoded.length,
      alpha: metadata.hasAlpha,
      sha256: createHash("sha256").update(encoded).digest("hex"),
      checked: checkOnly,
    }));
  }
}

async function main() {
  const checkOnly = process.argv.includes("--check");
  assert.ok(process.argv.slice(2).every((argument) => argument === "--check"));
  for (const composition of compositions) await buildComposition(composition, checkOnly);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
