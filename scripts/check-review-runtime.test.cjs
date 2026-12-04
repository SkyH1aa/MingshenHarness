const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { checkReviewDiffRuntime } = require('./check-package.cjs');
const desktop = path.resolve(__dirname, '../apps/desktop');

test('review diff dependency has the actual patch API', () => {
  checkReviewDiffRuntime(name => require.resolve(name, { paths: [desktop] }));
});

test('packaged verification rejects resolution outside its unpacked dependency', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mingshen-review-package-'));
  try {
    fs.mkdirSync(path.join(directory, 'node_modules/diff'), { recursive: true });
    assert.throws(() => checkReviewDiffRuntime(
      name => require.resolve(name, { paths: [desktop] }), directory,
    ), /must resolve the unpacked diff/);
  } finally {
    const resolved = fs.realpathSync(directory);
    assert.equal(path.dirname(resolved), fs.realpathSync(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('mingshen-review-package-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});
