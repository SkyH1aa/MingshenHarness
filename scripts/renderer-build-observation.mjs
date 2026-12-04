import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const rendererRoot = resolve("apps/desktop/out/renderer");
const fileKey = (file) => process.platform === "win32" ? file.toLowerCase() : file;

async function inventory(directory = rendererRoot) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    assert.equal(entry.isSymbolicLink(), false, "A frozen renderer must not contain symbolic links");
    if (entry.isDirectory()) files.push(...await inventory(path));
    else {
      assert.ok(entry.isFile(), "A frozen renderer must contain only regular files");
      const bytes = await readFile(path);
      files.push({ file: relative(rendererRoot, path).replaceAll(sep, "/"), bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex") });
    }
  }
  return files.sort((left, right) => left.file < right.file ? -1 : left.file > right.file ? 1 : 0);
}

async function observe(client, { isVerified, verify }) {
  assert.equal(isVerified(), true, "Build observations require an owned source renderer");
  await verify();
  const document = await client.evaluate(`(()=>({rendererUrl:location.href,
    modules:[...document.querySelectorAll('script[type=module][src]')].map(element=>element.src),
    styles:[...document.querySelectorAll('link[rel=stylesheet][href]')].map(element=>element.href)}))()`);
  const url = new URL(document.rendererUrl);
  assert.equal(url.protocol, "file:", "This binding only accepts source-build file renderers");
  assert.equal(resolve(fileURLToPath(url)).toLowerCase(), resolve(rendererRoot, "index.html").toLowerCase(),
    "The current renderer URL does not identify the experimental out entry");
  assert.equal(document.modules.length, 1, "The source renderer must expose one module entry");
  assert.ok(document.styles.length > 0, "The source renderer must expose its compiled styles");
  const files = await inventory();
  const knownFiles = new Map(files.map(file => [fileKey(file.file), file]));
  const fingerprint = async (raw, kind) => {
    const asset = new URL(raw);
    assert.equal(asset.protocol, "file:");
    const path = resolve(fileURLToPath(asset));
    const local = relative(rendererRoot, path);
    assert.ok(local && !local.startsWith(`..${sep}`) && local !== ".." && !isAbsolute(local),
      "A compiled renderer asset escaped the source out tree");
    if (kind === "module") assert.ok(local.startsWith(`assets${sep}`) && local.endsWith(".js"));
    if (kind === "style") assert.ok(local.startsWith(`assets${sep}`) && local.endsWith(".css"));
    const bytes = await readFile(path);
    const file = local.replaceAll(sep, "/");
    const content = { file, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    assert.deepEqual(content, knownFiles.get(fileKey(file)), "A linked renderer file changed during observation");
    return { kind, url: raw, path, ...content };
  };
  const styles = await Promise.all(document.styles.map(raw => fingerprint(raw, "style")));
  assert.equal(new Set(styles.map(style => fileKey(style.file))).size, styles.length,
    "The source renderer must not duplicate linked styles");
  return { observedAt: new Date().toISOString(), rendererUrl: document.rendererUrl, files,
    index: await fingerprint(document.rendererUrl, "index"),
    modules: await Promise.all(document.modules.map(raw => fingerprint(raw, "module"))),
    styles,
    boundary: "Frozen renderer file inventory and SHA-256 hashes, exact out HTML and module entry, fixed initial CSS. Additional DOM styles are accepted only from the unchanged initial disk inventory; this does not claim runtime code coverage of every lazy chunk." };
}

export async function captureRendererBuild(client, ownership) {
  return observe(client, ownership);
}

export async function verifyRendererBuild(client, before, ownership) {
  assert.ok(before, "The initial renderer build observation is required");
  assert.ok(Array.isArray(before.files) && before.files.length > 0, "The initial frozen renderer file inventory is required");
  const after = await observe(client, ownership);
  assert.deepEqual(after.files, before.files, "The frozen renderer disk inventory or file hashes changed during the experimental smoke");
  const entry = value => ({ rendererUrl: value.rendererUrl, index: value.index, modules: value.modules });
  assert.deepEqual(entry(after), entry(before), "Compiled renderer entry changed during the experimental smoke");
  const entryStyles = before.entryStyles ?? before.styles;
  assert.ok(Array.isArray(entryStyles) && entryStyles.length > 0, "The initial renderer CSS entries are required");
  const initialFiles = new Map(before.files.map(file => [fileKey(file.file), file]));
  for (const style of after.styles) {
    assert.deepEqual({ file: style.file, bytes: style.bytes, sha256: style.sha256 }, initialFiles.get(fileKey(style.file)),
      "A DOM stylesheet was not present with the same hash in the initial renderer inventory");
  }
  for (const style of entryStyles) {
    assert.ok(after.styles.some(candidate => candidate.url === style.url && candidate.sha256 === style.sha256),
      "An initial compiled renderer CSS entry disappeared or changed");
  }
  return { ...after, entryStyles, unchanged: true };
}
