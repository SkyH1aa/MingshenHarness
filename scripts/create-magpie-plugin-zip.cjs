const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { checkReleaseVersion } = require('./check-release-version.cjs');

const root = path.resolve(__dirname, '..');
const directory = path.join(root, 'integrations/magpie-agent-mingshen-harness');
const requireDesktop = createRequire(path.join(root, 'apps/desktop/package.json'));
const { zipSync, unzipSync } = requireDesktop('fflate');
const members = ['package.json', 'agent.js', 'README.md'];

function createPluginArchive() {
  const source = Object.fromEntries(members.map(file => [file, fs.readFileSync(path.join(directory, file))]));
  const archive = Buffer.from(zipSync(source, { level: 9, mtime: new Date('2026-01-01T00:00:00Z') }));
  const unpacked = unzipSync(archive);
  assert.deepEqual(Object.keys(unpacked).sort(), [...members].sort(), 'Unexpected Magpie archive entries');
  for (const file of members) assert.deepEqual(Buffer.from(unpacked[file]), source[file], `Incorrect Magpie archive member: ${file}`);
  return archive;
}

function writePluginArchive(outputDirectory) {
  const version = checkReleaseVersion(root);
  const archive = createPluginArchive();
  const output = path.join(path.resolve(outputDirectory), `MingshenHarness-Magpie-Agent-${version}.zip`);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  let reused = false;
  try {
    fs.writeFileSync(output, archive, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!fs.lstatSync(output).isFile() || !fs.readFileSync(output).equals(archive))
      throw new Error(`Existing plugin archive differs; retain or explicitly relocate it before rebuilding: ${output}`);
    reused = true;
  }
  return { file: output, bytes: archive.length, sha256: createHash('sha256').update(archive).digest('hex'), reused };
}

if (require.main === module) {
  try {
    const { values } = parseArgs({ options: { 'output-dir': { type: 'string' } } });
    console.log(JSON.stringify(writePluginArchive(values['output-dir'] || path.join(root, 'apps/desktop/release-artifacts')), null, 2));
  } catch (error) {
    console.error(`Magpie package failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { createPluginArchive, writePluginArchive };
