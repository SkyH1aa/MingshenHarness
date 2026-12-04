const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const attemptDirectory = root => path.join(path.resolve(root), '.impeccable/review/experimental-build-attempts');
const versionAt = root => JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const rendererDirectory = root => path.join(path.resolve(root), 'apps/desktop/out/renderer');
const rendererEntries = ['companion.html', 'index.html', 'startup.html'];

function createBuildAttempt(root, { now = Date.now, uuid = randomUUID } = {}) {
  const id = uuid();
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid experimental build attempt identifier.');
  const resolved = path.resolve(root);
  const receiptPath = path.join(attemptDirectory(resolved), `${id}.json`);
  if (fs.existsSync(receiptPath)) throw new Error('Experimental build identifier was already used.');
  return { id, root: resolved, receiptPath, startedAt: new Date(now()).toISOString(), version: versionAt(resolved) };
}

function completeBuildAttempt(root, env, outputOptions, bundle) {
  const id = env.MSH_EXPERIMENTAL_BUILD_ID;
  const receiptPath = env.MSH_EXPERIMENTAL_BUILD_PATH;
  if (!id || !receiptPath || !/^[a-f0-9-]{36}$/i.test(id) ||
      path.resolve(receiptPath) !== path.join(attemptDirectory(root), `${id}.json`))
    throw new Error('A completion receipt requires the current isolated build identifier and path.');
  if (!outputOptions?.dir || path.resolve(outputOptions.dir) !== rendererDirectory(root))
    throw new Error('Experimental completion must come from the actual desktop renderer output.');
  for (const entry of rendererEntries) {
    const asset = bundle?.[entry];
    if (asset?.type !== 'asset' || !asset.source?.length)
      throw new Error(`The renderer did not write its required ${entry} entry.`);
  }
  const chunks = Object.values(bundle).filter(item => item.type === 'chunk' && item.code?.length).length;
  if (chunks === 0) throw new Error('The renderer did not write any JavaScript chunks.');
  const receipt = { id, root: path.resolve(root), version: versionAt(root), completedAt: new Date().toISOString(),
    source: 'renderer-write-bundle', outputDirectory: rendererDirectory(root), entries: [...rendererEntries], chunks };
  fs.mkdirSync(attemptDirectory(root), { recursive: true });
  fs.writeFileSync(receiptPath, `${JSON.stringify(receipt)}\n`, { flag: 'wx' });
  return receipt;
}

function verifyBuildAttempt(root, attempt) {
  const expectedPath = path.join(attemptDirectory(root), `${attempt.id}.json`);
  if (path.resolve(root) !== attempt.root || path.resolve(attempt.receiptPath) !== expectedPath)
    throw new Error('Experimental build attempt belongs to a different workspace.');
  let receipt;
  try { receipt = JSON.parse(fs.readFileSync(expectedPath, 'utf8')); }
  catch (cause) { throw new Error('The current build did not record successful completion; refusing old output.', { cause }); }
  if (receipt.id !== attempt.id || receipt.root !== attempt.root || receipt.version !== attempt.version ||
      receipt.version !== versionAt(root) || !Number.isFinite(Date.parse(receipt.completedAt)) ||
      Date.parse(receipt.completedAt) < Date.parse(attempt.startedAt) ||
      receipt.source !== 'renderer-write-bundle' || receipt.outputDirectory !== rendererDirectory(root) ||
      !Array.isArray(receipt.entries) || receipt.entries.join('|') !== rendererEntries.join('|') ||
      !Number.isInteger(receipt.chunks) || receipt.chunks < 1)
    throw new Error('Experimental build completion does not match the current attempt.');
  return receipt;
}

function experimentalBuildReceiptPlugin(root, env = process.env) {
  if (!env.MSH_EXPERIMENTAL_BUILD_ID && !env.MSH_EXPERIMENTAL_BUILD_PATH) return null;
  let completed = false;
  return {
    name: 'msh-experimental-build-receipt',
    apply: 'build',
    writeBundle(outputOptions, bundle) {
      if (completed) return;
      completeBuildAttempt(root, env, outputOptions, bundle);
      completed = true;
    },
  };
}

function buildCommand(manager, corepack) {
  if (!path.isAbsolute(manager) || /["\r\n%]/.test(manager)) throw new Error('Invalid build tool path.');
  return `call "${manager}" ${corepack ? 'pnpm ' : ''}build`;
}

async function runBuild(manager, { root = path.resolve(__dirname, '..'), corepack = false,
  spawnImpl = spawn, env = process.env, now = Date.now, uuid = randomUUID } = {}) {
  const attempt = createBuildAttempt(root, { now, uuid });
  const command = buildCommand(manager, corepack);
  const child = spawnImpl(env.ComSpec || env.COMSPEC || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
    cwd: attempt.root, stdio: 'inherit', windowsHide: false, windowsVerbatimArguments: true,
    env: { ...env, MSH_EXPERIMENTAL_BUILD_ID: attempt.id, MSH_EXPERIMENTAL_BUILD_PATH: attempt.receiptPath },
  });
  const outcome = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  // IF ERRORLEVEL 1 misses signed Windows interruption codes such as Ctrl+C.
  if (outcome.code !== 0 || outcome.signal !== null)
    throw new Error(`Experimental build failed (exit ${outcome.code}, signal ${outcome.signal}); refusing old output.`);
  return { attempt, receipt: verifyBuildAttempt(root, attempt) };
}

module.exports = { createBuildAttempt, completeBuildAttempt, verifyBuildAttempt, experimentalBuildReceiptPlugin, buildCommand, runBuild };
if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  runBuild(process.argv[2], { root, corepack: process.argv[3] === '1' }).then(({ attempt }) => {
    console.log(`Experimental build confirmed: ${attempt.id}`);
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
