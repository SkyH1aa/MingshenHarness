const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const helper = () => require('./build-experimental-runtime.cjs');
const buildId = '11111111-1111-4111-8111-111111111111';
const otherBuildId = '22222222-2222-4222-8222-222222222222';
const startedAt = Date.parse('2026-12-06T00:00:00.000Z');

const launcher = fs.readFileSync(path.join(root, 'run-experimental.cmd'), 'utf8');

test('experimental launcher fails closed for every nonzero external exit code', () => {
  assert.doesNotMatch(launcher, /\bif\s+errorlevel\s+1\b/i, 'Signed Windows interruption codes must not bypass failure handling');
  const lines = launcher.split(/\r?\n/);
  const executions = lines.flatMap((line, index) => /^\s*(?:call\s+)?"%(?:NODE_EXE|PNPM_CMD)%"/i.test(line) ? [index] : []);
  assert.ok(executions.length >= 4, 'Native verification, Electron verification, build and launch must remain explicit');
  for (const index of executions) {
    const following = lines.slice(index + 1).join('\n');
    const gate = following.search(/if\s+not\s+"%ERRORLEVEL%"\s*==\s*"0"\s+goto\s+:error/i);
    const phase = following.search(/^\s*:(?:build|launch|error)\s*$/im);
    assert.ok(gate >= 0 && (phase < 0 || gate < phase), `External command lacks a nonzero failure gate: ${lines[index]}`);
  }
  const launch = launcher.indexOf(':launch');
  assert.ok(launch > 0);
  assert.match(launcher.slice(0, launch), /build-experimental-runtime\.cjs/i, 'Launch must be reached only through the current-attempt build verifier');
});

test('only opted-in experimental renderer builds register the stage witness plugin', () => {
  const config = fs.readFileSync(path.join(root, 'apps/desktop/electron.vite.config.ts'), 'utf8');
  assert.match(config, /import\s+\{\s*createRequire\s*\}\s+from\s+["']node:module["']/);
  assert.match(config, /const\s+experimentalReceiptPlugins\s*=\s*process\.env\.MSH_EXPERIMENTAL_BUILD_ID\s*\|\|\s*process\.env\.MSH_EXPERIMENTAL_BUILD_PATH\s*\?\s*\[/);
  assert.match(config, /\.experimentalBuildStagePlugin\(resolve\(__dirname,\s*["']\.\.\/\.\.["']\)\)/);
  assert.match(config, /renderer:\s*\{[\s\S]*?plugins:\s*\[react\(\),\s*\.\.\.experimentalReceiptPlugins\]/);
  assert.doesNotMatch(config, /experimentalBuildReceiptPlugin/);
});

const fixture = t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mingshen-experimental-build-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.mkdirSync(path.join(directory, 'apps/desktop'), { recursive: true });
  const metadata = `${JSON.stringify({ version: '1.4.00' })}\n`;
  fs.writeFileSync(path.join(directory, 'package.json'), metadata);
  fs.writeFileSync(path.join(directory, 'apps/desktop/package.json'), metadata);
  return directory;
};

const outputFiles = () => ({
  'main/index.js': 'main process',
  'main/task-scheduler-worker.js': 'scheduler worker',
  'main/chunks/task-scheduler-worker-protocol.js': 'worker protocol',
  'preload/companion.js': 'companion preload',
  'preload/index.js': 'main preload',
  'preload/startup.js': 'startup preload',
  'renderer/companion.html': '<!doctype html><title>Companion</title>',
  'renderer/index.html': '<!doctype html><title>Main</title><script type="module" src="./assets/index.js"></script>',
  'renderer/startup.html': '<!doctype html><title>Startup</title>',
  'renderer/assets/index.js': 'export const built = true;',
  'renderer/assets/index.css': 'body{color:black}',
});

function seedOutputs(directory, { omit } = {}) {
  for (const [file, contents] of Object.entries(outputFiles())) {
    if (file === omit) continue;
    const target = path.join(directory, 'apps/desktop/out', file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }
}

const rendererBundle = () => ({
  'index.html': { type: 'asset', fileName: 'index.html', source: '<!doctype html><title>Main</title>' },
  'startup.html': { type: 'asset', fileName: 'startup.html', source: '<!doctype html><title>Startup</title>' },
  'companion.html': { type: 'asset', fileName: 'companion.html', source: '<!doctype html><title>Companion</title>' },
  'assets/index.js': { type: 'chunk', fileName: 'assets/index.js', code: 'export const built = true;' },
});

const environmentFor = attempt => ({
  MSH_EXPERIMENTAL_BUILD_ID: attempt.id,
  MSH_EXPERIMENTAL_BUILD_PATH: attempt.receiptPath,
});

const attemptFor = (directory, options = {}) => helper().createBuildAttempt(directory, {
  now: () => startedAt,
  uuid: () => buildId,
  ...options,
});

function stageRenderer(directory, env, bundle = rendererBundle()) {
  const plugin = helper().experimentalBuildStagePlugin(directory, env, { now: () => startedAt + 10 });
  assert.equal(plugin.name, 'msh-experimental-build-stage');
  assert.equal(plugin.apply, 'build');
  return plugin.writeBundle({ dir: path.join(directory, 'apps/desktop/out/renderer') }, bundle);
}

function completeFixture(directory, attempt) {
  seedOutputs(directory);
  stageRenderer(directory, environmentFor(attempt));
  return helper().completeBuildAttempt(directory, attempt, { now: () => startedAt + 20 });
}

test('normal builds do not enable the experimental stage plugin', t => {
  const directory = fixture(t);
  assert.equal(helper().experimentalBuildStagePlugin(directory, {}), null);
});

for (const missing of ['MSH_EXPERIMENTAL_BUILD_ID', 'MSH_EXPERIMENTAL_BUILD_PATH']) {
  test(`an incomplete stage environment is rejected (${missing})`, t => {
    const directory = fixture(t);
    const attempt = attemptFor(directory);
    const env = environmentFor(attempt);
    delete env[missing];
    assert.throws(() => stageRenderer(directory, env), /current isolated build identifier and path/);
    assert.equal(fs.existsSync(attempt.stagePath), false);
    assert.equal(fs.existsSync(attempt.receiptPath), false);
  });
}

for (const entry of ['companion.html', 'index.html', 'startup.html']) {
  for (const empty of [false, true]) {
    test(`a renderer stage requires ${empty ? 'nonempty' : 'present'} ${entry}`, t => {
      const directory = fixture(t);
      const attempt = attemptFor(directory);
      const bundle = rendererBundle();
      if (empty) bundle[entry].source = '';
      else delete bundle[entry];
      assert.throws(() => stageRenderer(directory, environmentFor(attempt), bundle), /required .* entry/);
      assert.equal(fs.existsSync(attempt.stagePath), false);
      assert.equal(fs.existsSync(attempt.receiptPath), false);
    });
  }
}

for (const empty of [false, true]) {
  test(`a renderer stage requires a ${empty ? 'nonempty' : 'present'} JavaScript chunk`, t => {
    const directory = fixture(t);
    const attempt = attemptFor(directory);
    const bundle = rendererBundle();
    if (empty) bundle['assets/index.js'].code = '';
    else delete bundle['assets/index.js'];
    assert.throws(() => stageRenderer(directory, environmentFor(attempt), bundle), /did not write any JavaScript chunks/);
    assert.equal(fs.existsSync(attempt.stagePath), false);
  });
}

test('a non-renderer output cannot record a renderer stage', t => {
  const directory = fixture(t);
  const attempt = attemptFor(directory);
  const plugin = helper().experimentalBuildStagePlugin(directory, environmentFor(attempt));
  assert.throws(() => plugin.writeBundle({ dir: path.join(directory, 'apps/desktop/out/main') }, rendererBundle()),
    /actual desktop renderer output/);
  assert.equal(fs.existsSync(attempt.receiptPath), false);
});

test('a renderer stage is written once and is not the final receipt', t => {
  const directory = fixture(t);
  const attempt = attemptFor(directory);
  const plugin = helper().experimentalBuildStagePlugin(directory, environmentFor(attempt), {
    now: () => startedAt + 10,
  });
  const output = { dir: path.join(directory, 'apps/desktop/out/renderer') };
  plugin.writeBundle(output, rendererBundle());
  const stage = fs.readFileSync(attempt.stagePath, 'utf8');
  assert.doesNotThrow(() => plugin.writeBundle(output, rendererBundle()));
  assert.equal(fs.readFileSync(attempt.stagePath, 'utf8'), stage);
  assert.equal(fs.existsSync(attempt.receiptPath), false);
});

test('a new attempt does not inherit an old completion receipt', t => {
  const directory = fixture(t);
  const attempt = attemptFor(directory);
  assert.equal(attempt.receiptPath, path.join(directory, '.impeccable/review/experimental-build-attempts', `${buildId}.json`));
  assert.equal(attempt.stagePath, `${attempt.receiptPath}.renderer-stage.json`);
  assert.equal(fs.existsSync(attempt.stagePath), false);
  assert.throws(() => helper().verifyBuildAttempt(directory, attempt), /did not record successful completion/);
});

test('a completed build receipt binds every output with size and SHA-256', t => {
  const directory = fixture(t);
  const attempt = attemptFor(directory);
  const receipt = completeFixture(directory, attempt);
  assert.equal(receipt.id, buildId);
  assert.equal(receipt.root, directory);
  assert.equal(receipt.version, '1.4.00');
  assert.equal(receipt.source, 'post-build-artifact-manifest');
  assert.equal(receipt.receiptSchema, 1);
  assert.equal(receipt.artifactRoot, 'apps/desktop/out');
  assert.deepEqual(receipt.requiredArtifacts, helper().requiredArtifacts);
  assert.equal(receipt.artifactCount, Object.keys(outputFiles()).length);
  assert.deepEqual(receipt.artifacts.map(artifact => artifact.file), Object.keys(outputFiles()).sort());
  const worker = receipt.artifacts.find(artifact => artifact.file === 'main/task-scheduler-worker.js');
  assert.equal(worker.bytes, Buffer.byteLength(outputFiles()['main/task-scheduler-worker.js']));
  assert.match(worker.sha256, /^[a-f0-9]{64}$/);
  assert.equal(receipt.manifestHash, helper().manifestHash(receipt.version, receipt.artifacts));
  assert.doesNotThrow(() => helper().verifyBuildAttempt(directory, attempt));
  assert.equal(fs.readdirSync(path.dirname(attempt.receiptPath)).some(name => name.endsWith('.tmp')), false);
});

test('root acceptance receives a build selection bound to the exact completion receipt', t => {
  const directory = fixture(t);
  const attempt = attemptFor(directory);
  const receipt = completeFixture(directory, attempt);
  const selectionPath = path.join(directory, '.impeccable/review/root-build-selection.json');
  const selection = helper().writeBuildSelection(selectionPath, receipt);
  assert.deepEqual(JSON.parse(fs.readFileSync(selectionPath, 'utf8')), selection);
  assert.equal(selection.source, 'experimental-build-selection');
  assert.equal(selection.buildId, receipt.id);
  assert.equal(selection.receiptPath, attempt.receiptPath);
  assert.equal(selection.manifestHash, receipt.manifestHash);
  assert.equal(
    selection.rendererIndexSha256,
    receipt.artifacts.find(artifact => artifact.file === 'renderer/index.html').sha256,
  );
});

test('completion rejects a missing scheduler worker and writes no receipt', t => {
  const directory = fixture(t);
  const attempt = attemptFor(directory);
  seedOutputs(directory, { omit: 'main/task-scheduler-worker.js' });
  stageRenderer(directory, environmentFor(attempt));
  assert.throws(() => helper().completeBuildAttempt(directory, attempt), /required artifact: main\/task-scheduler-worker\.js/);
  assert.equal(fs.existsSync(attempt.receiptPath), false);
});

test('verification rejects output mutation after completion', t => {
  const directory = fixture(t);
  const attempt = attemptFor(directory);
  completeFixture(directory, attempt);
  fs.writeFileSync(path.join(directory, 'apps/desktop/out/main/task-scheduler-worker.js'), 'tampered worker');
  assert.throws(() => helper().verifyBuildAttempt(directory, attempt), /differs from the completed artifact manifest/);
});

test('verification rejects an extra artifact after completion', t => {
  const directory = fixture(t);
  const attempt = attemptFor(directory);
  completeFixture(directory, attempt);
  fs.writeFileSync(path.join(directory, 'apps/desktop/out/renderer/assets/extra.js'), 'extra');
  assert.throws(() => helper().verifyBuildAttempt(directory, attempt), /differs from the completed artifact manifest/);
});

test('tampered receipt identity, counts and hashes are rejected', t => {
  const directory = fixture(t);
  const attempt = attemptFor(directory);
  const receipt = completeFixture(directory, attempt);
  for (const patch of [
    { root: path.join(directory, 'other-root') },
    { version: '0.0.0' },
    { completedAt: new Date(0).toISOString() },
    { source: 'renderer-write-bundle' },
    { receiptSchema: 0 },
    { artifactRoot: 'apps/desktop/out/main' },
    { requiredArtifacts: ['main/index.js'] },
    { artifactCount: receipt.artifactCount + 1 },
    { totalBytes: receipt.totalBytes + 1 },
    { manifestHash: '0'.repeat(64) },
  ]) {
    fs.writeFileSync(attempt.receiptPath, JSON.stringify({ ...receipt, ...patch }));
    assert.throws(() => helper().verifyBuildAttempt(directory, attempt), /Experimental build completion|artifact manifest/);
  }
});

test('a receipt cannot be completed twice', t => {
  const directory = fixture(t);
  const attempt = attemptFor(directory);
  completeFixture(directory, attempt);
  assert.throws(() => helper().completeBuildAttempt(directory, attempt), /already recorded/);
});

const fakeSpawn = ({ complete = false, code = 0, signal = null } = {}) => (file, args, options) => {
  const child = new EventEmitter();
  queueMicrotask(() => {
    if (complete) {
      seedOutputs(options.cwd);
      stageRenderer(options.cwd, options.env);
    }
    child.emit('exit', code, signal);
  });
  return child;
};

test('an exact zero child exit without a fresh renderer stage is rejected', async t => {
  const directory = fixture(t);
  await assert.rejects(helper().runBuild(path.join(directory, 'pnpm.cmd'), {
    root: directory, now: () => startedAt, uuid: () => buildId, spawnImpl: fakeSpawn(), env: {},
  }), /did not record a renderer stage/);
});

test('a real Windows no-op build cannot authorize stale output', { skip: process.platform !== 'win32' }, async t => {
  const directory = fixture(t);
  seedOutputs(directory);
  const manager = path.join(directory, 'pnpm.cmd');
  fs.writeFileSync(manager, '@echo off\r\nexit /b 0\r\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(?:comspec|systemroot|windir|path)$/i.test(name)));
  await assert.rejects(helper().runBuild(manager, {
    root: directory, now: () => startedAt, uuid: () => buildId, env,
  }), /did not record a renderer stage/);
  assert.equal(fs.existsSync(path.join(directory, '.impeccable/review/experimental-build-attempts', `${buildId}.json`)), false);
});

for (const corepack of [false, true]) {
  test(`the wrapper writes the final manifest only after a zero build exit (corepack=${corepack})`, async t => {
    const directory = fixture(t);
    const selectionPath = path.join(directory, '.impeccable/review/root-build-selection.json');
    let invocation;
    const spawnImpl = (file, args, options) => {
      invocation = { file, args, options };
      return fakeSpawn({ complete: true })(file, args, options);
    };
    const manager = path.join(directory, corepack ? 'corepack.cmd' : 'pnpm.cmd');
    const result = await helper().runBuild(manager, {
      root: directory, corepack, now: () => startedAt, uuid: () => buildId,
      spawnImpl, env: {
        COMSPEC: 'fixture-cmd.exe',
        MSH_1400_ROOT_BUILD_SELECTION: selectionPath,
      },
    });
    assert.equal(invocation.file, 'fixture-cmd.exe');
    assert.deepEqual(invocation.args.slice(0, 3), ['/d', '/s', '/c']);
    assert.equal(invocation.args[3], `"call "${manager}" ${corepack ? 'pnpm ' : ''}build"`);
    assert.doesNotMatch(invocation.args[3], /--complete|&&/);
    assert.equal(invocation.options.cwd, directory);
    assert.equal(invocation.options.env.MSH_EXPERIMENTAL_BUILD_ID, buildId);
    assert.equal(invocation.options.env.MSH_EXPERIMENTAL_BUILD_PATH,
      path.join(directory, '.impeccable/review/experimental-build-attempts', `${buildId}.json`));
    assert.equal(invocation.options.windowsVerbatimArguments, true);
    assert.equal(result.receipt.source, 'post-build-artifact-manifest');
    assert.ok(result.receipt.artifacts.some(artifact => artifact.file === 'main/task-scheduler-worker.js'));
    assert.equal(JSON.parse(fs.readFileSync(selectionPath, 'utf8')).buildId, buildId);
  });
}

for (const result of [
  { code: 1 },
  { code: -1073741510 },
  { code: 3221225786 },
  { code: null, signal: 'SIGINT' },
]) {
  test(`the wrapper rejects interrupted or failed child ${JSON.stringify(result)} without a receipt`, async t => {
    const directory = fixture(t);
    await assert.rejects(helper().runBuild(path.join(directory, 'pnpm.cmd'), {
      root: directory, now: () => startedAt, uuid: () => buildId,
      spawnImpl: fakeSpawn({ ...result, complete: true }), env: {},
    }), /Experimental build failed/);
    assert.equal(fs.existsSync(path.join(directory, '.impeccable/review/experimental-build-attempts', `${buildId}.json`)), false);
  });
}

test('a used token cannot be reused to authorize a new attempt', t => {
  const directory = fixture(t);
  const attempt = attemptFor(directory);
  completeFixture(directory, attempt);
  assert.throws(() => attemptFor(directory), /already used/);
});

test('completion cannot write a credential-selected path outside the attempt directory', t => {
  const directory = fixture(t);
  const outside = path.join(directory, 'outside.json');
  assert.throws(() => stageRenderer(directory, {
    MSH_EXPERIMENTAL_BUILD_ID: buildId,
    MSH_EXPERIMENTAL_BUILD_PATH: outside,
  }), /current isolated build identifier and path/);
  assert.equal(fs.existsSync(outside), false);
});

test('another valid token cannot use this attempt receipt path', t => {
  const directory = fixture(t);
  const attempt = attemptFor(directory);
  assert.throws(() => stageRenderer(directory, {
    ...environmentFor(attempt), MSH_EXPERIMENTAL_BUILD_ID: otherBuildId,
  }), /current isolated build identifier and path/);
  assert.equal(fs.existsSync(attempt.receiptPath), false);
});

test('the build command cannot manufacture a receipt from shell success', () => {
  const { buildCommand } = helper();
  const manager = path.join(root, 'tools with spaces', 'pnpm.cmd');
  const command = buildCommand(manager, false);
  assert.equal(command, `call "${manager}" build`);
  assert.doesNotMatch(command, /--complete|&&/);
  assert.throws(() => buildCommand('pnpm.cmd', false));
  assert.throws(() => buildCommand(`${manager}"`, false));
  assert.throws(() => buildCommand(`${manager}%PATH%`, false));
});
