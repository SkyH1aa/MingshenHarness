const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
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

test('only opted-in experimental renderer builds register the receipt plugin', () => {
  const config = fs.readFileSync(path.join(root, 'apps/desktop/electron.vite.config.ts'), 'utf8');
  assert.match(config, /import\s+\{\s*createRequire\s*\}\s+from\s+["']node:module["']/);
  assert.match(config, /const\s+experimentalReceiptPlugins\s*=\s*process\.env\.MSH_EXPERIMENTAL_BUILD_ID\s*\|\|\s*process\.env\.MSH_EXPERIMENTAL_BUILD_PATH\s*\?\s*\[/);
  assert.match(config, /createRequire\(import\.meta\.url\)\([\s\S]*?resolve\(__dirname,\s*["']\.\.\/\.\.\/scripts\/build-experimental-runtime\.cjs["']\),?\s*\)\.experimentalBuildReceiptPlugin\(resolve\(__dirname,\s*["']\.\.\/\.\.["']\)\)/);
  assert.match(config, /renderer:\s*\{[\s\S]*?plugins:\s*\[react\(\),\s*\.\.\.experimentalReceiptPlugins\]/);
});

const buildId = '11111111-1111-4111-8111-111111111111';
const otherBuildId = '22222222-2222-4222-8222-222222222222';
const helper = () => require('./build-experimental-runtime.cjs');
const fixture = t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mingshen-experimental-build-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.mkdirSync(path.join(directory, 'apps/desktop'), { recursive: true });
  const metadata = `${JSON.stringify({ version: '1.3.91' })}\n`;
  fs.writeFileSync(path.join(directory, 'package.json'), metadata);
  fs.writeFileSync(path.join(directory, 'apps/desktop/package.json'), metadata);
  return directory;
};
const completionEnvironment = attempt => ({
  MSH_EXPERIMENTAL_BUILD_ID: attempt.id,
  MSH_EXPERIMENTAL_BUILD_PATH: attempt.receiptPath,
});
const rendererBundle = () => ({
  'index.html': { type: 'asset', fileName: 'index.html', source: '<!doctype html><title>Main</title>' },
  'startup.html': { type: 'asset', fileName: 'startup.html', source: '<!doctype html><title>Startup</title>' },
  'companion.html': { type: 'asset', fileName: 'companion.html', source: '<!doctype html><title>Companion</title>' },
  'assets/index.js': { type: 'chunk', fileName: 'assets/index.js', code: 'export const built = true;' },
});
const completeFromRenderer = (directory, env, bundle = rendererBundle()) => {
  const plugin = helper().experimentalBuildReceiptPlugin(directory, env);
  assert.equal(plugin.name, 'msh-experimental-build-receipt');
  assert.equal(plugin.apply, 'build');
  return plugin.writeBundle({ dir: path.join(directory, 'apps/desktop/out/renderer') }, bundle);
};

test('normal builds do not enable the experimental receipt plugin', t => {
  const directory = fixture(t);
  assert.equal(helper().experimentalBuildReceiptPlugin(directory, {}), null);
});

for (const missing of ['MSH_EXPERIMENTAL_BUILD_ID', 'MSH_EXPERIMENTAL_BUILD_PATH']) {
  test(`an incomplete receipt environment rejects the renderer write (${missing})`, t => {
    const directory = fixture(t);
    const attempt = helper().createBuildAttempt(directory, { now: () => 1234, uuid: () => buildId });
    const env = completionEnvironment(attempt);
    delete env[missing];
    assert.throws(() => completeFromRenderer(directory, env), /current isolated build identifier and path/);
    assert.equal(fs.existsSync(attempt.receiptPath), false);
  });
}

for (const entry of ['companion.html', 'index.html', 'startup.html']) {
  for (const empty of [false, true]) {
    test(`a renderer receipt requires ${empty ? 'nonempty' : 'present'} ${entry}`, t => {
      const directory = fixture(t);
      const attempt = helper().createBuildAttempt(directory, { now: () => 1234, uuid: () => buildId });
      const bundle = rendererBundle();
      if (empty) bundle[entry].source = '';
      else delete bundle[entry];
      assert.throws(() => completeFromRenderer(directory, completionEnvironment(attempt), bundle), /required .* entry/);
      assert.equal(fs.existsSync(attempt.receiptPath), false);
    });
  }
}

for (const empty of [false, true]) {
  test(`a renderer receipt requires a ${empty ? 'nonempty' : 'present'} JavaScript chunk`, t => {
    const directory = fixture(t);
    const attempt = helper().createBuildAttempt(directory, { now: () => 1234, uuid: () => buildId });
    const bundle = rendererBundle();
    if (empty) bundle['assets/index.js'].code = '';
    else delete bundle['assets/index.js'];
    assert.throws(() => completeFromRenderer(directory, completionEnvironment(attempt), bundle), /did not write any JavaScript chunks/);
    assert.equal(fs.existsSync(attempt.receiptPath), false);
  });
}

test('a non-renderer output cannot record renderer completion', t => {
  const directory = fixture(t);
  const attempt = helper().createBuildAttempt(directory, { now: () => 1234, uuid: () => buildId });
  const plugin = helper().experimentalBuildReceiptPlugin(directory, completionEnvironment(attempt));
  assert.throws(() => plugin.writeBundle({ dir: path.join(directory, 'apps/desktop/out/main') }, rendererBundle()), /actual desktop renderer output/);
  assert.equal(fs.existsSync(attempt.receiptPath), false);
});

test('a successful renderer write records completion only once', t => {
  const directory = fixture(t);
  const attempt = helper().createBuildAttempt(directory, { now: () => 1234, uuid: () => buildId });
  const plugin = helper().experimentalBuildReceiptPlugin(directory, completionEnvironment(attempt));
  const output = { dir: path.join(directory, 'apps/desktop/out/renderer') };
  plugin.writeBundle(output, rendererBundle());
  const receipt = fs.readFileSync(attempt.receiptPath, 'utf8');
  assert.doesNotThrow(() => plugin.writeBundle(output, rendererBundle()));
  assert.equal(fs.readFileSync(attempt.receiptPath, 'utf8'), receipt);
});

test('a new experimental build attempt does not inherit an old completion receipt', t => {
  const directory = fixture(t);
  const { createBuildAttempt, verifyBuildAttempt } = helper();
  const attempt = createBuildAttempt(directory, { now: () => 1234, uuid: () => buildId });
  assert.equal(attempt.id, buildId);
  assert.equal(attempt.root, directory);
  assert.equal(attempt.version, '1.3.91');
  assert.equal(attempt.receiptPath, path.join(directory, '.impeccable/review/experimental-build-attempts', `${buildId}.json`));
  assert.equal(fs.existsSync(attempt.receiptPath), false);
  assert.throws(() => verifyBuildAttempt(directory, attempt));
});

test('the matching current-attempt completion is accepted', t => {
  const directory = fixture(t);
  const { createBuildAttempt, verifyBuildAttempt } = helper();
  const attempt = createBuildAttempt(directory, { now: () => 1234, uuid: () => buildId });
  completeFromRenderer(directory, completionEnvironment(attempt));
  const receipt = JSON.parse(fs.readFileSync(attempt.receiptPath, 'utf8'));
  assert.equal(receipt.id, buildId);
  assert.equal(receipt.root, directory);
  assert.equal(receipt.version, '1.3.91');
  assert.equal(receipt.source, 'renderer-write-bundle');
  assert.equal(receipt.outputDirectory, path.join(directory, 'apps/desktop/out/renderer'));
  assert.deepEqual(receipt.entries, ['companion.html', 'index.html', 'startup.html']);
  assert.equal(receipt.chunks, 1);
  assert.doesNotThrow(() => verifyBuildAttempt(directory, attempt));
});

test('a completion from another token cannot make stale out look successful', t => {
  const directory = fixture(t);
  const { createBuildAttempt, verifyBuildAttempt } = helper();
  const attempt = createBuildAttempt(directory, { now: () => 1234, uuid: () => buildId });
  completeFromRenderer(directory, completionEnvironment(attempt));
  const receipt = JSON.parse(fs.readFileSync(attempt.receiptPath, 'utf8'));
  receipt.id = otherBuildId;
  fs.writeFileSync(attempt.receiptPath, JSON.stringify(receipt));
  assert.throws(() => verifyBuildAttempt(directory, attempt));
});

test('completion cannot write a credential-selected path outside the attempt directory', t => {
  const directory = fixture(t);
  const outside = path.join(directory, 'outside.json');
  assert.throws(() => completeFromRenderer(directory, {
    MSH_EXPERIMENTAL_BUILD_ID: buildId,
    MSH_EXPERIMENTAL_BUILD_PATH: outside,
  }));
  assert.equal(fs.existsSync(outside), false);
});

test('another valid token cannot use this attempt receipt path', t => {
  const directory = fixture(t);
  const { createBuildAttempt } = helper();
  const attempt = createBuildAttempt(directory, { now: () => 1234, uuid: () => buildId });
  assert.throws(() => completeFromRenderer(directory, {
    ...completionEnvironment(attempt), MSH_EXPERIMENTAL_BUILD_ID: otherBuildId,
  }));
  assert.equal(fs.existsSync(attempt.receiptPath), false);
});

test('a used build token cannot be reused to authorize a new attempt', t => {
  const directory = fixture(t);
  const { createBuildAttempt } = helper();
  const attempt = createBuildAttempt(directory, { now: () => 1234, uuid: () => buildId });
  completeFromRenderer(directory, completionEnvironment(attempt));
  assert.throws(() => createBuildAttempt(directory, { now: () => Date.now(), uuid: () => buildId }));
});

test('completion must match the current root, version and build start time', t => {
  const directory = fixture(t);
  const { createBuildAttempt, verifyBuildAttempt } = helper();
  const attempt = createBuildAttempt(directory, { now: () => 1234, uuid: () => buildId });
  completeFromRenderer(directory, completionEnvironment(attempt));
  const receipt = JSON.parse(fs.readFileSync(attempt.receiptPath, 'utf8'));
  for (const patch of [
    { root: path.join(directory, 'other-root') },
    { version: '0.0.0' },
    { completedAt: typeof receipt.completedAt === 'number' ? 0 : new Date(0).toISOString() },
    { source: 'shell-exit' },
    { outputDirectory: path.join(directory, 'apps/desktop/out/main') },
    { entries: ['index.html'] },
    { chunks: 0 },
  ]) {
    fs.writeFileSync(attempt.receiptPath, JSON.stringify({ ...receipt, ...patch }));
    assert.throws(() => verifyBuildAttempt(directory, attempt));
  }
});

const fakeSpawn = (directory, { code = 0, signal = null, complete = false } = {}) => (file, args, options) => {
  const child = new EventEmitter();
  queueMicrotask(() => {
    if (complete) completeFromRenderer(directory, options.env);
    child.emit('exit', code, signal);
    child.emit('close', code, signal);
  });
  return child;
};

test('an exact zero child exit still fails without this attempt completion', async t => {
  const directory = fixture(t);
  const { runBuild } = helper();
  await assert.rejects(runBuild(path.join(directory, 'pnpm.cmd'), {
    root: directory, now: () => 1234, uuid: () => buildId,
    spawnImpl: fakeSpawn(directory), env: {},
  }), /did not record successful completion/);
});

test('a real Windows no-op build cannot authorize stale renderer output', { skip: process.platform !== 'win32' }, async t => {
  const directory = fixture(t);
  const manager = path.join(directory, 'pnpm.cmd');
  const staleEntry = path.join(directory, 'apps/desktop/out/renderer/index.html');
  const staleHtml = '<!doctype html><title>Previous renderer build</title>';
  fs.mkdirSync(path.dirname(staleEntry), { recursive: true });
  fs.writeFileSync(staleEntry, staleHtml);
  fs.writeFileSync(manager, '@echo off\r\nexit /b 0\r\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(?:comspec|systemroot|windir|path)$/i.test(name)));
  await assert.rejects(helper().runBuild(manager, {
    root: directory, now: () => 1234, uuid: () => buildId, env,
  }), /did not record successful completion/);
  assert.equal(fs.readFileSync(staleEntry, 'utf8'), staleHtml);
  assert.equal(fs.existsSync(path.join(directory, '.impeccable/review/experimental-build-attempts', `${buildId}.json`)), false);
});

for (const corepack of [false, true]) {
  test(`the wrapper accepts zero only with matching completion credentials (corepack=${corepack})`, async t => {
    const directory = fixture(t);
    const { runBuild } = helper();
    let invocation;
    const spawnImpl = (file, args, options) => {
      invocation = { file, args, options };
      return fakeSpawn(directory, { complete: true })(file, args, options);
    };
    const manager = path.join(directory, corepack ? 'corepack.cmd' : 'pnpm.cmd');
    await assert.doesNotReject(runBuild(manager, {
      root: directory, corepack, now: () => 1234, uuid: () => buildId,
      spawnImpl, env: { COMSPEC: 'fixture-cmd.exe' },
    }));
    assert.equal(invocation.file, 'fixture-cmd.exe');
    assert.deepEqual(invocation.args.slice(0, 3), ['/d', '/s', '/c']);
    assert.equal(invocation.args[3], `"call "${manager}" ${corepack ? 'pnpm ' : ''}build"`);
    assert.doesNotMatch(invocation.args[3], /--complete|&&/);
    assert.equal(invocation.options.cwd, directory);
    assert.equal(invocation.options.env.MSH_EXPERIMENTAL_BUILD_ID, buildId);
    assert.equal(invocation.options.env.MSH_EXPERIMENTAL_BUILD_PATH, path.join(directory, '.impeccable/review/experimental-build-attempts', `${buildId}.json`));
    assert.equal(invocation.options.windowsVerbatimArguments, true);
  });
}

for (const result of [
  { code: 1 },
  { code: -1073741510 },
  { code: 3221225786 },
  { code: null, signal: 'SIGINT' },
]) {
  test(`the wrapper rejects interrupted or failed child ${JSON.stringify(result)}`, async t => {
    const directory = fixture(t);
    const { runBuild } = helper();
    await assert.rejects(runBuild(path.join(directory, 'pnpm.cmd'), {
      root: directory, now: () => 1234, uuid: () => buildId,
      spawnImpl: fakeSpawn(directory, { ...result, complete: true }), env: {},
    }), /Experimental build failed/);
  });
}

test('the build command cannot manufacture a completion receipt from shell success', () => {
  const { buildCommand } = helper();
  const manager = path.join(root, 'tools with spaces', 'pnpm.cmd');
  const command = buildCommand(manager, false);
  assert.equal(command, `call "${manager}" build`);
  assert.doesNotMatch(command, /--complete|&&/);
  assert.throws(() => buildCommand('pnpm.cmd', false));
  assert.throws(() => buildCommand(`${manager}"`, false));
  assert.throws(() => buildCommand(`${manager}%PATH%`, false));
});
