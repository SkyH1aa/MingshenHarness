const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const desktopRequire = createRequire(path.resolve(__dirname, '../apps/desktop/package.json'));
const { parse: parseYaml } = desktopRequire('yaml');

// Historical release notes, migration fixtures and third-party dependencies have
// their own versions. This checks current release surfaces and first-party runtime.
const CURRENT_RELEASE = '1.4.01';
const STABLE_RELEASE = '1.3.92';
const EXPERIMENTAL_RELEASE = true;
const PUBLIC_HISTORY_RELEASES = new Set(['1.3.91', STABLE_RELEASE, '1.4.00']);
const releaseVersions = text =>
  text.match(/(?<![\d.])1\.[0-4]\.\d+(?:[_-]\d+)?(?!\d)/g) || [];
const currentHeaderFiles = [
  'README.md',
  'DESIGN.md',
  'docs/LOCAL_MODEL_IMPORT.md',
  'docs/LOCAL_PLUGINS.md',
  `docs/RELEASE_${CURRENT_RELEASE}.md`,
  `docs/RELEASE_CHECKLIST_${CURRENT_RELEASE}.md`,
  `docs/VALIDATION_${CURRENT_RELEASE}.md`,
  'docs/USER_GUIDE.md',
  'docs/USER_GUIDE.en.md',
  'docs/CHANGELOG.md',
  'docs/CHANGELOG.en.md',
  'docs/TERMS_OF_SERVICE.md',
  'docs/TERMS_OF_SERVICE.en.md',
  'docs/PRIVACY_POLICY.md',
  'docs/PRIVACY_POLICY.en.md',
  'docs/DISCLAIMER.md',
  'docs/DISCLAIMER.en.md',
  'docs/RUNTIME_GOVERNANCE.md',
  'docs/DEVELOPER_API.md',
  'docs/DOCUMENT_TOOLS.md',
  'docs/GITHUB_OAUTH_SETUP.md',
  'docs/OFFICE_DELIVERY.md',
  'docs/LOCAL_HISTORY_IMPORT.md',
  'docs/PROVIDER_CACHING.md',
  'docs/SUPABASE_DEPLOY.md',
  'docs/SYSTEM_PROMPTS.md',
  'docs/WORKSTATION_TEMPLATES.md',
  'apps/desktop/resources/sdk/plugin-dev/README.md',
  'integrations/magpie-agent-mingshen-harness/README.md',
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
  ['apps/desktop/src/renderer/src/v139/simple-material.css', ['1.3.91', /^\/\* Simple 1\.3\.91: the Folio paper and graphite materials across the workbench\./]],
  ['apps/desktop/src/renderer/src/v139/orbit-material.css', ['1.3.91', /^\/\* Orbit 1\.3\.91: vermilion enamel by day, cyan\/violet titanium by night\./]],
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
const currentBodyVersionClaims = [
  [
    'docs/DEVELOPER_API.md',
    /"version"\s*:\s*"([^"]+)"/,
    'capability response version',
  ],
  [
    'docs/LOCAL_MODEL_IMPORT.md',
    /当前 \*\*([0-9.]+) 源码实验候选\*\*将 Magpie 连接插件源码同步为/,
    'current Magpie source-candidate version',
  ],
  [
    'docs/USER_GUIDE.md',
    /当前 ([0-9.]+) 源码实验候选的 Magpie 连接插件源码同步为/,
    'current Magpie guide version',
  ],
  [
    'docs/USER_GUIDE.en.md',
    /The current ([0-9.]+) source experimental candidate synchronizes its Magpie connector source/,
    'current Magpie guide version',
  ],
  [
    'docs/LOCAL_MODEL_IMPORT.md',
    /最终检查见 \[([0-9.]+) 验证记录\]/,
    'current validation checklist',
  ],
  [
    'docs/SYSTEM_PROMPTS.md',
    /"app_version"\s*:\s*"([^"]+)"/,
    'runtime context example version',
  ],
];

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
  function bodyVersionIsCurrent(file, pattern, detail) {
    const match = pattern.exec(read(file));
    assert.ok(match, `${file}: missing ${detail}`);
    assert.equal(match[1], CURRENT_RELEASE, `${file}: stale ${detail}`);
  }
  const readme = read('README.md');
  const stableReadmeLines = new Set();
  for (const section of ['screenshots', 'downloads', 'architecture', 'magpie']) {
    const begin = `<!-- stable-${section}:start -->`;
    const end = `<!-- stable-${section}:end -->`;
    const lines = readme.split(/\r?\n/);
    const starts = lines.flatMap((line, index) => line === begin ? [index] : []);
    const ends = lines.flatMap((line, index) => line === end ? [index] : []);
    assert.equal(starts.length, 1, `README.md: missing or duplicate stable ${section} start`);
    assert.equal(ends.length, 1, `README.md: missing or duplicate stable ${section} end`);
    assert.ok(starts[0] < ends[0], `README.md: invalid stable ${section} bounds`);
    for (let index = starts[0] + 1; index < ends[0]; index++) {
      assert.ok(!stableReadmeLines.has(index), 'README.md: overlapping historical sections');
      stableReadmeLines.add(index);
    }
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
  includes(
    'integrations/magpie-agent-mingshen-harness/README.md',
    `插件版本：**${CURRENT_RELEASE} 本地试用实验候选**`,
  );
  includes(
    'integrations/magpie-agent-mingshen-harness/README.md',
    `Connector version: **${CURRENT_RELEASE} local trial experimental candidate**.`,
  );
  includes('README.md', `**${CURRENT_RELEASE} 源码实验候选 / Source experimental candidate`);
  includes('README.md', `docs/RELEASE_${CURRENT_RELEASE}.md`);
  includes(
    'README.md',
    `**${CURRENT_RELEASE} 已生成本地试用安装器、更新 ZIP 和独立 Magpie 连接插件 ZIP，供实验验收；尚未上传、发布或执行 SQL。**`,
  );
  includes('README.md', `MingshenHarness-Magpie-Agent-${STABLE_RELEASE}.zip`);
  includes('README.md', `MingshenHarness-${STABLE_RELEASE}-x64.exe`);
  includes('README.md', `MingshenHarness-${STABLE_RELEASE}-x64.zip`);
  for (const file of currentHeaderFiles) firstLinesContain(file, CURRENT_RELEASE);
  for (const [file, pattern, detail] of currentBodyVersionClaims)
    bodyVersionIsCurrent(file, pattern, detail);
  const handoffVersion = /^.*适用工作区版本：([^。\s]+)。/m.exec(read('AGENT.md'))?.[1];
  assert.equal(handoffVersion, CURRENT_RELEASE, 'AGENT.md must identify the current release');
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
      // Prior measured performance remains linked to its exact historical report.
      const scanned = file === 'README.md' ? line.replaceAll(`docs/VALIDATION_${STABLE_RELEASE}.md`, '') : line;
      const matches = releaseVersions(scanned);
      for (const version of matches) {
        const history = historicComments.get(file);
        const permanentUpdateThreshold =
          file === 'apps/desktop/src/main/desktop/update-service.ts' &&
          line.trim() === 'return isVersionAtLeast(version, "1.4.00");';
        const stableReadme =
          file === 'README.md' &&
          PUBLIC_HISTORY_RELEASES.has(version) &&
          stableReadmeLines.has(index);
        if (
          version !== CURRENT_RELEASE &&
          !stableReadme &&
          !permanentUpdateThreshold &&
          !(history?.[0] === version && history[1].test(line))
        )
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

module.exports = {
  CURRENT_RELEASE,
  STABLE_RELEASE,
  EXPERIMENTAL_RELEASE,
  PUBLIC_HISTORY_RELEASES,
  auditReleaseFiles,
  checkReleaseVersion,
  collectReleaseFiles,
};
