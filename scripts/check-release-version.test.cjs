const assert = require('node:assert/strict');
const test = require('node:test');
const {
  CURRENT_RELEASE,
  STABLE_RELEASE,
  EXPERIMENTAL_RELEASE,
  auditReleaseFiles,
  collectReleaseFiles,
} = require('./check-release-version.cjs');

const source = collectReleaseFiles();
const change = (file, find, replacement) => {
  assert.ok(source[file].includes(find), `Fixture marker missing: ${file}: ${find}`);
  return { ...source, [file]: source[file].replace(find, replacement) };
};

test('current source identity agrees while historical downloads, screenshots and design comments remain permitted', () => {
  assert.equal(EXPERIMENTAL_RELEASE, true);
  assert.equal(auditReleaseFiles(source), CURRENT_RELEASE);
});

for (const [name, file, before, after] of [
  ['workspace package', 'package.json', `"version": "${CURRENT_RELEASE}"`, '"version": "1.3.90"'],
  ['desktop package', 'apps/desktop/package.json', `"version": "${CURRENT_RELEASE}"`, '"version": "1.3.90"'],
  ['shared application version', 'apps/desktop/src/shared/release.ts', `APP_VERSION = "${CURRENT_RELEASE}"`, 'APP_VERSION = "1.3.90"'],
  ['Magpie metadata', 'integrations/magpie-agent-mingshen-harness/package.json', `"displayVersion": "${CURRENT_RELEASE}"`, '"displayVersion": "1.3.8_2"'],
  ['Magpie runtime', 'integrations/magpie-agent-mingshen-harness/agent.js', `pluginVersion = "${CURRENT_RELEASE}"`, 'pluginVersion = "1.3.8_2"'],
  ['ACP fallback', 'apps/desktop/resources/sdk/mingshen-acp.mjs', `MINGSHEN_VERSION || "${CURRENT_RELEASE}"`, 'MINGSHEN_VERSION || "1.3.90"'],
  ['installer naming', 'apps/desktop/electron-builder.yml', 'MingshenHarness-${version}-${arch}.${ext}', 'MingshenHarness-1.3.90-${arch}.${ext}'],
  ['startup message', 'run-experimental.cmd', `Starting Mingshen Harness ${CURRENT_RELEASE}`, 'Starting Mingshen Harness 1.3.90'],
  ['update response source', 'apps/desktop/src/main/desktop/update-service.ts', 'currentVersion: APP_VERSION', 'currentVersion: "1.3.90"'],
  ['about page source', 'apps/desktop/src/renderer/src/components/SettingsDrawer.tsx', 'appInfo?.version ?? APP_VERSION', '"1.3.90"'],
  ['current release note', `docs/RELEASE_${CURRENT_RELEASE}.md`, `# Mingshen Harness ${CURRENT_RELEASE}`, '# Mingshen Harness 1.3.90'],
  ['release connector notice', 'integrations/magpie-agent-mingshen-harness/README.md', `Connector version: **${CURRENT_RELEASE} local trial experimental candidate**.`, 'The matching connector ZIP is not included.'],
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
  for (const document of ['DESIGN.md', 'docs/USER_GUIDE.md', 'docs/USER_GUIDE.en.md', 'docs/CHANGELOG.md', 'docs/CHANGELOG.en.md']) {
    assert.throws(() => auditReleaseFiles(change(document, CURRENT_RELEASE, '1.3.90')), /version header/);
  }
  assert.throws(
    () => auditReleaseFiles(change('AGENT.md', `适用工作区版本：${CURRENT_RELEASE}`, '适用工作区版本：1.3.8')),
    /AGENT\.md/,
  );
  assert.throws(
    () => auditReleaseFiles({ ...source, 'AGENT.md': source['AGENT.md'].replace(CURRENT_RELEASE, STABLE_RELEASE) }),
    /AGENT\.md/,
  );
  assert.throws(
    () => auditReleaseFiles({ ...source, 'AGENTS.md': `${source['AGENTS.md']}\n当前版本保持 1.3.8。` }),
    /AGENTS\.md/,
  );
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
  assert.equal(auditReleaseFiles({ ...source, [file]: `${source[file]}\nbuildVersion: ${CURRENT_RELEASE}\nextraMetadata:\n  version: ${CURRENT_RELEASE}\n` }), CURRENT_RELEASE);
  assert.throws(() => auditReleaseFiles({ ...source, [file]: `${source[file]}\nextraMetadata:\n  releaseLabel: COMPANION_ANIMATIONS_1.3.5.md\n` }), /Stale first-party version/);
});

test('allows only the exact permanent GitHub update threshold outside current release surfaces', () => {
  const file = 'apps/desktop/src/main/desktop/update-service.ts';
  const threshold = 'return isVersionAtLeast(version, "1.4.00");';
  assert.equal(auditReleaseFiles(source), CURRENT_RELEASE);
  assert.throws(
    () => auditReleaseFiles({ ...source, [file]: source[file].replace(threshold, 'return isVersionAtLeast(version, "1.4.00"); // 1.4.00') }),
    /Stale first-party version/,
  );
  assert.throws(
    () => auditReleaseFiles({ ...source, [file]: `${source[file]}\nconst stale = "1.3.90";\n` }),
    /Stale first-party version/,
  );
});

test('a design-history exception does not allow another version on the same line', () => {
  const file = 'apps/desktop/src/renderer/src/workbench.css';
  assert.throws(() => auditReleaseFiles(change(file, '1.2.8 workbench:', '1.2.8 workbench: 1.3.90')), /Stale first-party version/);
});

test('the previous stable identity is confined to marked public history and its exact validation link', () => {
  const file = 'README.md';
  assert.throws(() => auditReleaseFiles({ ...source, [file]: `${source[file]}\nCurrent label: ${STABLE_RELEASE}\n` }), /Stale first-party version/);
  assert.throws(() => auditReleaseFiles(change(file, '<!-- stable-downloads:end -->', '')), /stable downloads end/);
  assert.throws(() => auditReleaseFiles(change(file, 'product-1.3.91/simple-conversation.webp', 'product-1.3.90/simple-conversation.webp')), /Stale first-party version/);
  assert.throws(() => auditReleaseFiles({ ...source, [file]: `${source[file]}\n[old](docs/VALIDATION_1.3.90.md)\n` }), /Stale first-party version/);
});

test('the release README identifies the source candidate and keeps marked historical assets', () => {
  const file = 'README.md';
  assert.throws(
    () =>
      auditReleaseFiles(
        change(
          file,
          `**${CURRENT_RELEASE} 已生成本地试用安装器、更新 ZIP 和独立 Magpie 连接插件 ZIP，供实验验收；尚未上传、发布或执行 SQL。**`,
          'This source candidate also publishes release artifacts.',
        ),
      ),
    /missing/,
  );
  for (const name of [
    `MingshenHarness-${STABLE_RELEASE}-x64.exe`,
    `MingshenHarness-${STABLE_RELEASE}-x64.zip`,
    `MingshenHarness-Magpie-Agent-${STABLE_RELEASE}.zip`,
  ]) {
    assert.throws(
      () => auditReleaseFiles({ ...source, [file]: source[file].replaceAll(name, 'missing-stable-asset') }),
      /missing/,
    );
  }
});

test('embedded policy and runtime guide headers remain current without changing policy revision', () => {
  for (const file of [
    'docs/TERMS_OF_SERVICE.md',
    'docs/PRIVACY_POLICY.en.md',
    'docs/RUNTIME_GOVERNANCE.md',
    `docs/VALIDATION_${CURRENT_RELEASE}.md`,
    'docs/DEVELOPER_API.md',
    'docs/DOCUMENT_TOOLS.md',
    'docs/GITHUB_OAUTH_SETUP.md',
    'docs/PROVIDER_CACHING.md',
    'docs/SUPABASE_DEPLOY.md',
    'docs/SYSTEM_PROMPTS.md',
    'docs/WORKSTATION_TEMPLATES.md',
  ])
    assert.throws(() => auditReleaseFiles(change(file, CURRENT_RELEASE, STABLE_RELEASE)), /version header/);
  assert.match(source['docs/TERMS_OF_SERVICE.md'], /协议修订号：2026-11-04\.3/);
});

test('current examples and Magpie claims are checked outside document headers', () => {
  for (const [file, before, after, message] of [
    [
      'docs/DEVELOPER_API.md',
      `"version": "${CURRENT_RELEASE}"`,
      '"version": "1.3.90"',
      /stale capability response version/,
    ],
    [
      'docs/LOCAL_MODEL_IMPORT.md',
      `当前 **${CURRENT_RELEASE} 源码实验候选**将 Magpie 连接插件源码同步为`,
      '当前 **1.3.91 源码实验候选**将 Magpie 连接插件源码同步为',
      /stale current Magpie source-candidate version/,
    ],
    [
      'docs/USER_GUIDE.md',
      `当前 ${CURRENT_RELEASE} 源码实验候选的 Magpie 连接插件源码同步为`,
      '当前 1.3.81 源码实验候选的 Magpie 连接插件源码同步为',
      /stale current Magpie guide version/,
    ],
    [
      'docs/USER_GUIDE.en.md',
      `The current ${CURRENT_RELEASE} source experimental candidate synchronizes its Magpie connector source`,
      'The current 1.3.81 source experimental candidate synchronizes its Magpie connector source',
      /stale current Magpie guide version/,
    ],
    [
      'docs/LOCAL_MODEL_IMPORT.md',
      `[${CURRENT_RELEASE} 验证记录]`,
      '[1.3.91 验证记录]',
      /stale current validation checklist/,
    ],
    [
      'docs/SYSTEM_PROMPTS.md',
      `"app_version": "${CURRENT_RELEASE}"`,
      '"app_version": "1.2.1"',
      /stale runtime context example version/,
    ],
  ]) {
    assert.throws(() => auditReleaseFiles(change(file, before, after)), message);
  }
});

test('rejects a missing release input', () => {
  const files = { ...source };
  delete files['docs/LOCAL_MODEL_IMPORT.md'];
  assert.throws(() => auditReleaseFiles(files), /Missing current-release input/);
});
