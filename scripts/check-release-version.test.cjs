const assert = require('node:assert/strict');
const test = require('node:test');
const { auditReleaseFiles, collectReleaseFiles } = require('./check-release-version.cjs');

const source = collectReleaseFiles();
const change = (file, find, replacement) => {
  assert.ok(source[file].includes(find), `Fixture marker missing: ${file}: ${find}`);
  return { ...source, [file]: source[file].replace(find, replacement) };
};

test('current release surfaces agree while historical design comments remain permitted', () => {
  assert.equal(auditReleaseFiles(source), '1.3.91');
});

for (const [name, file, before, after] of [
  ['workspace package', 'package.json', '"version": "1.3.91"', '"version": "1.3.90"'],
  ['desktop package', 'apps/desktop/package.json', '"version": "1.3.91"', '"version": "1.3.90"'],
  ['shared application version', 'apps/desktop/src/shared/release.ts', 'APP_VERSION = "1.3.91"', 'APP_VERSION = "1.3.90"'],
  ['Magpie metadata', 'integrations/magpie-agent-mingshen-harness/package.json', '"displayVersion": "1.3.91"', '"displayVersion": "1.3.8_2"'],
  ['Magpie runtime', 'integrations/magpie-agent-mingshen-harness/agent.js', 'pluginVersion = "1.3.91"', 'pluginVersion = "1.3.8_2"'],
  ['ACP fallback', 'apps/desktop/resources/sdk/mingshen-acp.mjs', 'MINGSHEN_VERSION || "1.3.91"', 'MINGSHEN_VERSION || "1.3.90"'],
  ['installer naming', 'apps/desktop/electron-builder.yml', 'MingshenHarness-${version}-${arch}.${ext}', 'MingshenHarness-1.3.90-${arch}.${ext}'],
  ['startup message', 'run-experimental.cmd', 'Starting Mingshen Harness 1.3.91', 'Starting Mingshen Harness 1.3.90'],
  ['update response source', 'apps/desktop/src/main/desktop/update-service.ts', 'currentVersion: APP_VERSION', 'currentVersion: "1.3.90"'],
  ['about page source', 'apps/desktop/src/renderer/src/components/SettingsDrawer.tsx', 'appInfo?.version ?? APP_VERSION', '"1.3.90"'],
  ['current release note', 'docs/RELEASE_1.3.91.md', '# Mingshen Harness 1.3.91', '# Mingshen Harness 1.3.90'],
  ['current plugin documentation', 'README.md', 'MingshenHarness-Magpie-Agent-1.3.91.zip', 'MingshenHarness-Magpie-Agent-1.3.8_2.zip'],
]) {
  test(`rejects stale ${name}`, () => {
    assert.throws(() => auditReleaseFiles(change(file, before, after)));
  });
}

test('rejects a new stale user-visible runtime version outside the exception list', () => {
  const file = 'apps/desktop/src/renderer/src/App.tsx';
  for (const version of ['1.2.8', '1.3.90'])
    assert.throws(() => auditReleaseFiles({ ...source, [file]: `${source[file]}\nconst label = "${version}";\n` }), /Stale first-party version/);
});

test('rejects stale guide, changelog and handoff versions without rewriting their history', () => {
  for (const document of ['docs/USER_GUIDE.md', 'docs/USER_GUIDE.en.md', 'docs/CHANGELOG.md', 'docs/CHANGELOG.en.md']) {
    assert.throws(() => auditReleaseFiles(change(document, '1.3.91', '1.3.90')), /version header/);
  }
  assert.throws(() => auditReleaseFiles(change('AGENT.md', '适用工作区版本：1.3.91', '适用工作区版本：1.3.8')), /AGENT\.md/);
  assert.throws(() => auditReleaseFiles({ ...source, 'AGENTS.md': `${source['AGENTS.md']}\n当前版本保持 1.3.8。` }), /AGENTS\.md/);
});

test('rejects stale translated JSON labels as current runtime surfaces', () => {
  const file = 'apps/desktop/src/renderer/src/i18n/en.json';
  assert.equal(typeof source[file], 'string');
  const labels = JSON.parse(source[file]);
  labels['release label'] = 'MingshenHarness 1.3.90';
  assert.throws(() => auditReleaseFiles({ ...source, [file]: JSON.stringify(labels) }), /Stale first-party version/);
});

for (const [name, file, suffix] of [
  ['plugin secondary label', 'integrations/magpie-agent-mingshen-harness/agent.js', '\nexport const secondaryLabel = "1.3.90";\n'],
  ['installer build version', 'apps/desktop/electron-builder.yml', '\nbuildVersion: 1.3.90\n'],
  ['packaged metadata override', 'apps/desktop/electron-builder.yml', '\nextraMetadata:\n  version: 1.3.90\n'],
  ['installer secondary label', 'apps/desktop/electron-builder.yml', '\nextraMetadata:\n  releaseLabel: Mingshen 1.3.90\n'],
  ['launcher secondary label', 'run-experimental.cmd', '\necho Mingshen 1.3.90\n'],
]) {
  test(`rejects an added stale ${name}`, () => {
    assert.throws(() => auditReleaseFiles({ ...source, [file]: source[file] + suffix }));
  });
}

test('allows current installer overrides but does not exempt historical names outside document filters', () => {
  const file = 'apps/desktop/electron-builder.yml';
  assert.equal(auditReleaseFiles({ ...source, [file]: `${source[file]}\nbuildVersion: 1.3.91\nextraMetadata:\n  version: 1.3.91\n` }), '1.3.91');
  assert.throws(() => auditReleaseFiles({ ...source, [file]: `${source[file]}\nextraMetadata:\n  releaseLabel: COMPANION_ANIMATIONS_1.3.5.md\n` }), /Stale first-party version/);
});

test('a design-history exception does not allow another version on the same line', () => {
  const file = 'apps/desktop/src/renderer/src/workbench.css';
  assert.throws(() => auditReleaseFiles(change(file, '1.2.8 workbench:', '1.2.8 workbench: 1.3.90')), /Stale first-party version/);
});

test('rejects a missing release input', () => {
  const files = { ...source };
  delete files['docs/LOCAL_MODEL_IMPORT.md'];
  assert.throws(() => auditReleaseFiles(files), /Missing current-release input/);
});
