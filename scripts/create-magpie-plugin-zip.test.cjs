const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createPluginArchive, writePluginArchive } = require('./create-magpie-plugin-zip.cjs');

test('Magpie release ZIP is repeatable and internally verifies its exact source members', () => {
  const first = createPluginArchive();
  assert.ok(first.length > 0);
  assert.deepEqual(first, createPluginArchive());
});

test('plugin packaging reuses identical output and preserves different existing output', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mingshen-plugin-test-'));
  try {
    const first = writePluginArchive(directory);
    assert.equal(first.reused, false);
    assert.equal(writePluginArchive(directory).reused, true);
    fs.writeFileSync(first.file, 'independent-existing-file');
    assert.throws(() => writePluginArchive(directory), /Existing plugin archive differs/);
    assert.equal(fs.readFileSync(first.file, 'utf8'), 'independent-existing-file');
  } finally {
    const resolved = path.resolve(directory);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('mingshen-plugin-test-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});
