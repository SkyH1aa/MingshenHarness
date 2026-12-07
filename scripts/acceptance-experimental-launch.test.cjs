const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const buildArtifacts = require('./build-experimental-runtime.cjs');
const { launchAcceptance } = require('./acceptance-experimental-launch.cjs');

const buildId = '33333333-3333-4333-8333-333333333333';
const startedAt = Date.parse('2026-12-06T00:00:00.000Z');

function outputs() {
  return {
    'main/index.js': 'main process',
    'main/task-scheduler-worker.js': 'scheduler worker',
    'preload/companion.js': 'companion preload',
    'preload/index.js': 'main preload',
    'preload/startup.js': 'startup preload',
    'renderer/companion.html': '<!doctype html><title>Companion</title>',
    'renderer/index.html': '<!doctype html><title>Main</title>',
    'renderer/startup.html': '<!doctype html><title>Startup</title>',
    'renderer/assets/index.js': 'export const built = true;',
  };
}

function rendererBundle() {
  return {
    'companion.html': { type: 'asset', source: '<!doctype html><title>Companion</title>' },
    'index.html': { type: 'asset', source: '<!doctype html><title>Main</title>' },
    'startup.html': { type: 'asset', source: '<!doctype html><title>Startup</title>' },
    'assets/index.js': { type: 'chunk', code: 'export const built = true;' },
  };
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mingshen-acceptance-launch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'apps/desktop'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '1.4.00' }));
  for (const [file, contents] of Object.entries(outputs())) {
    const target = path.join(root, 'apps/desktop/out', file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }
  const attempt = buildArtifacts.createBuildAttempt(root, {
    now: () => startedAt,
    uuid: () => buildId,
  });
  const env = {
    MSH_EXPERIMENTAL_BUILD_ID: attempt.id,
    MSH_EXPERIMENTAL_BUILD_PATH: attempt.receiptPath,
  };
  const plugin = buildArtifacts.experimentalBuildStagePlugin(root, env, {
    now: () => startedAt + 10,
  });
  plugin.writeBundle(
    { dir: path.join(root, 'apps/desktop/out/renderer') },
    rendererBundle(),
  );
  const receipt = buildArtifacts.completeBuildAttempt(root, attempt, {
    now: () => startedAt + 20,
  });
  const evidence = path.join(root, 'evidence');
  const paths = {
    buildSelectionPath: path.join(evidence, 'build-selection.json'),
    launchRequestPath: path.join(evidence, 'launch-request.json'),
    launchManifestPath: path.join(evidence, 'launch-manifest.json'),
    launchExitPath: path.join(evidence, 'launch-exit.json'),
  };
  fs.mkdirSync(evidence, { recursive: true });
  buildArtifacts.writeBuildSelection(paths.buildSelectionPath, receipt);
  const appPath = path.join(root, 'apps/desktop');
  const request = {
    schemaVersion: 1,
    source: 'run-experimental-acceptance-request',
    version: '1.4.00',
    root,
    appPath,
    profile: path.join(root, 'profile'),
    evidence,
    localOrigin: 'http://127.0.0.1:4567',
    mainPort: 4568,
    rendererPort: 4569,
    requestedAt: new Date(startedAt).toISOString(),
    requestPath: paths.launchRequestPath,
    buildSelectionPath: paths.buildSelectionPath,
    launchManifestPath: paths.launchManifestPath,
    launchExitPath: paths.launchExitPath,
    environment: {
      HOME: path.join(root, 'profile-home'),
      MSH_EXPERIMENTAL: '1',
      NO_PROXY: '127.0.0.1,localhost',
    },
  };
  fs.writeFileSync(paths.launchRequestPath, `${JSON.stringify(request, null, 2)}\n`);
  return { root, paths, request, receipt };
}

function fakeChild({ code = 0, signal = null, spawnImpl, invocation } = {}) {
  return (file, args, options) => {
    if (invocation) Object.assign(invocation, { file, args, options });
    const child = new EventEmitter();
    child.pid = 4242;
    child.exitCode = null;
    child.signalCode = null;
    queueMicrotask(() => {
      child.emit('spawn');
      setTimeout(() => {
        child.exitCode = code;
        child.signalCode = signal;
        child.emit('exit', code, signal);
      }, 5);
    });
    return child;
  };
}

function runtimeVerifier(root) {
  return () => ({
    target: path.join(root, 'apps/desktop/resources/MingshenHarnessExperimental.exe'),
    marker: path.join(root, 'apps/desktop/resources/MingshenHarnessExperimental.exe.json'),
    version: '1.4.00',
    fingerprint: 'a'.repeat(64),
    executableHash: 'b'.repeat(64),
    bytes: 1024,
  });
}

function launchOptions(fixture, spawnImpl) {
  const env = {
    MSH_1400_ROOT_BUILD_SELECTION: fixture.paths.buildSelectionPath,
    MSH_1400_ROOT_LAUNCH_REQUEST: fixture.paths.launchRequestPath,
    MSH_1400_ROOT_LAUNCH_MANIFEST: fixture.paths.launchManifestPath,
    MSH_1400_ROOT_LAUNCH_EXIT: fixture.paths.launchExitPath,
  };
  return {
    root: fixture.root,
    env,
    spawnImpl,
    now: () => Date.parse('2026-12-06T00:01:00.000Z'),
    runtimeVerifier: runtimeVerifier(fixture.root),
  };
}

test('root acceptance launcher adopts the exact build and records a natural exit', async t => {
  const local = fixture(t);
  const invocation = {};
  const result = await launchAcceptance({
    ...launchOptions(local, fakeChild({ invocation })),
  });
  assert.equal(result.manifest.build.id, local.receipt.id);
  assert.equal(result.manifest.build.manifestHash, local.receipt.manifestHash);
  assert.equal(result.manifest.pid, 4242);
  assert.equal(invocation.file, path.join(local.root, 'apps/desktop/resources/MingshenHarnessExperimental.exe'));
  assert.equal(invocation.options.cwd, local.request.appPath);
  assert.equal(invocation.options.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(invocation.options.env.HOME, local.request.environment.HOME);
  assert.match(invocation.args[0], /^--inspect-brk=/);
  assert.match(invocation.args[2], /^--remote-debugging-port=/);
  assert.ok(invocation.args.includes(`--user-data-dir=${local.request.profile}`));
  const manifest = JSON.parse(fs.readFileSync(local.paths.launchManifestPath, 'utf8'));
  const exit = JSON.parse(fs.readFileSync(local.paths.launchExitPath, 'utf8'));
  assert.equal(manifest.source, 'run-experimental-acceptance-manifest');
  assert.equal(exit.source, 'run-experimental-acceptance-exit');
  assert.equal(exit.success, true);
  assert.equal(exit.natural, true);
  assert.deepEqual(exit.outcome, { code: 0, signal: null, natural: true });
});

test('a nonzero adopted application exit is recorded as a failed non-natural receipt', async t => {
  const local = fixture(t);
  await assert.rejects(
    launchAcceptance({
      ...launchOptions(local, fakeChild({ code: 1 })),
    }),
    /exited with code 1/,
  );
  const exit = JSON.parse(fs.readFileSync(local.paths.launchExitPath, 'utf8'));
  assert.equal(exit.success, false);
  assert.equal(exit.natural, false);
  assert.deepEqual(exit.outcome, { code: 1, signal: null, natural: false });
});

test('a tampered build selection is rejected before spawning Electron', async t => {
  const local = fixture(t);
  const selection = JSON.parse(fs.readFileSync(local.paths.buildSelectionPath, 'utf8'));
  fs.writeFileSync(
    local.paths.buildSelectionPath,
    JSON.stringify({ ...selection, manifestHash: '0'.repeat(64) }),
  );
  let spawned = false;
  const fakeSpawn = fakeChild();
  await assert.rejects(
    launchAcceptance({
      ...launchOptions(local, (...args) => {
        spawned = true;
        return fakeSpawn(...args);
      }),
    }),
    /does not match its verified receipt/,
  );
  assert.equal(spawned, false);
});
