const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const desktopRequire = createRequire(path.resolve(__dirname, '../apps/desktop/package.json'));
const { parse: parseYaml } = desktopRequire('yaml');

// Historical release notes, migration fixtures and third-party dependencies have
// their own versions. This checks current release surfaces and first-party runtime.
const CURRENT_RELEASE = '1.3.91';
const releaseVersions = text => text.match(/(?<![\d.])1\.[0-3]\.\d+(?:[_-]\d+)?(?!\d)/g) || [];
const currentHeaderFiles = [
  'README.md', 'docs/LOCAL_MODEL_IMPORT.md', 'docs/LOCAL_PLUGINS.md',
  'docs/RELEASE_1.3.91.md', 'docs/VALIDATION_1.3.91.md', 'docs/RELEASE_CHECKLIST_1.3.91.md',
  'docs/USER_GUIDE.md', 'docs/USER_GUIDE.en.md', 'docs/CHANGELOG.md', 'docs/CHANGELOG.en.md',
  'apps/desktop/resources/sdk/plugin-dev/README.md', 'integrations/magpie-agent-mingshen-harness/README.md',
];
const fixedFiles = [
  ...currentHeaderFiles,
  'AGENT.md',
  'AGENTS.md',
  'package.json',
  'apps/desktop/package.json',
  'apps/desktop/electron-builder.yml',
  'apps/desktop/src/shared/release.ts',
  'apps/desktop/src/main/index.ts',
  'apps/desktop/src/main/desktop/update-service.ts',
  'apps/desktop/src/main/server/headless-server-service.ts',
  'apps/desktop/src/renderer/src/App.tsx',
  'apps/desktop/src/renderer/src/components/SettingsDrawer.tsx',
  'apps/desktop/resources/sdk/mingshen-acp.mjs',
  'integrations/magpie-agent-mingshen-harness/package.json',
  'integrations/magpie-agent-mingshen-harness/agent.js',
  'package-win.cmd',
  'run-experimental.cmd',
  'scripts/package-windows.cjs',
];

// These are design-history comments, not product versions or visible labels.
const historicComments = new Map([
  ['apps/desktop/src/renderer/src/workbench.css', ['1.2.8', /^\s*\/\* 1\.2\.8 workbench:/]],
  ['apps/desktop/src/renderer/src/orbit-workbench.css', ['1.3.3', /^\s*\/\* 1\.3\.3 Orbit enterprise workbench:/]],
  ['apps/desktop/src/renderer/src/components/InteractiveTerminal.tsx', ['1.3.9', /^\s*\/\/ 1\.3\.9 Lattice Signal terminal surfaces:/]],
  ['apps/desktop/src/renderer/src/lib/v139-effects.ts', ['1.3.9', /^\s*\* 1\.3\.9 Lattice Signal runtime effects\./]],
  ...['tokens', 'shell', 'sidebar', 'overlays', 'studio', 'chat'].map(name => [
    `apps/desktop/src/renderer/src/v139/${name}.css`,
    ['1.3.9', /^\s*(?:\/\*)?\s*MingshenHarness 1\.3\.9 (?:· )?Lattice Signal/],
  ]),
]);
const historicPackagedDocuments = new Set([
  'COMPANION_ANIMATIONS_1.3.5.md',
  'COMPANION_ANIMATION_ASSET_GUIDE_1.3.5.md',
  'COMPANION_VIDEO_PROMPTS_1.3.5.md',
]);

function walk(root, directory) {
  const base = path.join(root, directory);
  return fs.readdirSync(base, { withFileTypes: true }).flatMap(entry => {
    const relative = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return walk(root, relative);
    if (!entry.isFile() || /(?:^|\/)(?:__tests__|fixtures)\//.test(relative) ||
        /\.(?:test|spec)\.[^.]+$/.test(relative) ||
        !/\.(?:[cm]?[jt]sx?|css|html|md|json)$/.test(relative)) return [];
    return [relative];
  });
}

function collectReleaseFiles(root = path.resolve(__dirname, '..')) {
  const files = new Set([...fixedFiles, ...walk(root, 'apps/desktop/src'), ...walk(root, 'apps/desktop/resources/sdk')]);
  return Object.fromEntries([...files].sort().map(file => [file, fs.readFileSync(path.join(root, file), 'utf8')]));
}

function auditReleaseFiles(files) {
  function read(file) {
    assert.equal(typeof files[file], 'string', `Missing current-release input: ${file}`);
    return files[file];
  }
  function includes(file, text, detail) {
    assert.ok(read(file).includes(text), `${file}: ${detail || `missing ${text}`}`);
  }
  function firstLinesContain(file, text) {
    const header = read(file).split(/\r?\n/).slice(0, 5).join('\n');
    assert.ok(header.includes(text), `${file}: incorrect current version header`);
    for (const version of releaseVersions(header))
      assert.equal(version, CURRENT_RELEASE, `${file}: stale current version header`);
  }
  const rootPackage = JSON.parse(read('package.json'));
  const desktopPackage = JSON.parse(read('apps/desktop/package.json'));
  const plugin = JSON.parse(read('integrations/magpie-agent-mingshen-harness/package.json'));
  const builder = parseYaml(read('apps/desktop/electron-builder.yml'));
  assert.equal(rootPackage.version, CURRENT_RELEASE, 'Workspace version mismatch');
  assert.equal(desktopPackage.version, CURRENT_RELEASE, 'Desktop version mismatch');
  assert.equal(plugin.version, CURRENT_RELEASE, 'Magpie package version mismatch');
  assert.equal(plugin.displayVersion, CURRENT_RELEASE, 'Magpie display version mismatch');
  if (builder.buildVersion !== undefined)
    assert.equal(String(builder.buildVersion), CURRENT_RELEASE, 'Installer build version mismatch');
  if (builder.extraMetadata?.version !== undefined)
    assert.equal(String(builder.extraMetadata.version), CURRENT_RELEASE, 'Packaged application version override mismatch');
  function checkBuilderValues(value, location = 'electron-builder.yml') {
    if (typeof value === 'string') {
      // Only these exact documentation-manifest leaves refer to old releases.
      if (/^electron-builder\.yml\.extraResources\.\d+\.filter\.\d+$/.test(location) && historicPackagedDocuments.has(value)) return;
      for (const found of releaseVersions(value))
        assert.equal(found, CURRENT_RELEASE, `Stale first-party version at ${location}`);
    } else if (value && typeof value === 'object') {
      for (const [key, nested] of Object.entries(value)) checkBuilderValues(nested, `${location}.${key}`);
    }
  }
  checkBuilderValues(builder);
  includes('apps/desktop/src/shared/release.ts', `export const APP_VERSION = "${CURRENT_RELEASE}";`);
  includes('apps/desktop/resources/sdk/mingshen-acp.mjs', `process.env.MINGSHEN_VERSION || "${CURRENT_RELEASE}"`);
  includes('integrations/magpie-agent-mingshen-harness/agent.js', `export const pluginVersion = "${CURRENT_RELEASE}";`);
  includes('integrations/magpie-agent-mingshen-harness/agent.js', `连接插件 ${CURRENT_RELEASE}`);
  includes('integrations/magpie-agent-mingshen-harness/README.md', `MingshenHarness-Magpie-Agent-${CURRENT_RELEASE}.zip`);
  includes('README.md', `MingshenHarness-Magpie-Agent-${CURRENT_RELEASE}.zip`);
  includes('README.md', `MingshenHarness-${CURRENT_RELEASE}-x64.exe`);
  for (const file of currentHeaderFiles) firstLinesContain(file, CURRENT_RELEASE);
  const handoffVersion = /^.*适用工作区版本：([^。\s]+)。/m.exec(read('AGENT.md'))?.[1];
  assert.equal(handoffVersion, CURRENT_RELEASE, 'Stale current version in AGENT.md');
  includes('package-win.cmd', `Building Mingshen Harness ${CURRENT_RELEASE} Windows installer`);
  includes('run-experimental.cmd', `Starting Mingshen Harness ${CURRENT_RELEASE} experimental build`);
  includes('apps/desktop/electron-builder.yml', 'artifactName: MingshenHarness-${version}-${arch}.${ext}');
  includes('scripts/package-windows.cjs', "const applicationVersion = require(path.join(desktop, 'package.json')).version;");
  includes('scripts/package-windows.cjs', '`MingshenHarness-${applicationVersion}-x64.exe`');
  includes('apps/desktop/src/main/index.ts', 'version: app.getVersion()');
  includes('apps/desktop/src/main/desktop/update-service.ts', 'currentVersion: APP_VERSION');
  includes('apps/desktop/src/main/server/headless-server-service.ts', 'healthy: true, version: APP_VERSION');
  includes('apps/desktop/src/renderer/src/components/SettingsDrawer.tsx', 'appInfo?.version ?? APP_VERSION');
  includes('apps/desktop/src/renderer/src/App.tsx', '<span>{APP_VERSION}</span>');

  // Scan current runtime and the public README, with narrow exceptions for
  // non-user-facing design comments. Tests and historical documents stay intact.
  for (const [file, content] of Object.entries(files)) {
    if (!(file === 'README.md' || file === 'AGENTS.md' || file === 'package-win.cmd' || file === 'run-experimental.cmd' ||
        file === 'integrations/magpie-agent-mingshen-harness/agent.js' ||
        file.startsWith('apps/desktop/src/') || file.startsWith('apps/desktop/resources/sdk/'))) continue;
    for (const [index, line] of content.split(/\r?\n/).entries()) {
      const matches = releaseVersions(line);
      for (const version of matches) {
        const history = historicComments.get(file);
        if (version !== CURRENT_RELEASE && !(history?.[0] === version && history[1].test(line)))
          throw new Error(`Stale first-party version ${version}: ${file}:${index + 1}`);
      }
    }
  }
  return CURRENT_RELEASE;
}

function checkReleaseVersion(root) {
  return auditReleaseFiles(collectReleaseFiles(root));
}

if (require.main === module) {
  try {
    console.log(`Current release version audit passed: ${checkReleaseVersion()}`);
  } catch (error) {
    console.error(`Current release version audit failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { CURRENT_RELEASE, auditReleaseFiles, checkReleaseVersion, collectReleaseFiles };
