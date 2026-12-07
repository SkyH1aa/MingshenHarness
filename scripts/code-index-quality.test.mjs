import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const fixtureRoot = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "code-index-quality");
const sourceRoot = join(fixtureRoot, "src");

async function collectFiles(directory) {
  const output = [];
  const pending = [directory];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) pending.push(absolute);
      else if (entry.isFile()) output.push(absolute);
    }
  }
  return output;
}

test("code-index quality dataset is static, labeled and multilingual", async () => {
  const document = JSON.parse(await fs.readFile(join(fixtureRoot, "queries.json"), "utf8"));
  const fixtureFiles = await collectFiles(sourceRoot);
  const fixturePaths = new Set(
    fixtureFiles.map((path) => relative(fixtureRoot, path).split("\\").join("/")),
  );
  const extensions = new Set(fixtureFiles.map((path) => extname(path).slice(1).toLowerCase()));
  assert.equal(document.schemaVersion, 1);
  assert.ok(Array.isArray(document.queries));
  assert.ok(document.queries.length >= 100, "dataset must contain at least 100 queries");
  assert.equal(new Set(document.queries.map((entry) => entry.id)).size, document.queries.length);
  assert.deepEqual(
    new Set(document.queries.map((entry) => entry.category)),
    new Set([
      "exact-symbol",
      "partial-identifier",
      "reference",
      "caller-graph",
      "callee-graph",
      "ambiguous-name",
      "negative",
    ]),
  );
  for (const extension of ["ts", "tsx", "py", "go", "rs", "java", "c", "cpp", "cs"]) {
    assert.ok(extensions.has(extension), `missing .${extension} fixture`);
  }
  for (const entry of document.queries) {
    assert.ok(["symbols", "references", "callers", "callees"].includes(entry.operation));
    assert.ok(entry.query.trim().length > 0);
    if (entry.category === "negative") assert.deepEqual(entry.expected, []);
    else assert.ok(entry.expected.length > 0);
    for (const expected of entry.expected) {
      assert.ok(fixturePaths.has(expected.path), `${entry.id} has an unknown gold path`);
      assert.ok(expected.name.length > 0);
    }
  }
});

test("benchmark labels are not generated from the current index implementation", async () => {
  const source = await fs.readFile(resolve(fixtureRoot, "queries.json"), "utf8");
  assert.doesNotMatch(source, /candidate|discovered|generatedAt/i);
  assert.match(source, /"description": "Static, manually reviewed labels/);
});
