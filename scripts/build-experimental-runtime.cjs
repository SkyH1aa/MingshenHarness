const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const RECEIPT_SCHEMA = 1;
const RECEIPT_SOURCE = 'post-build-artifact-manifest';
const ARTIFACT_ROOT = 'apps/desktop/out';
const rendererEntries = ['companion.html', 'index.html', 'startup.html'];
const requiredArtifacts = [
  'main/index.js',
  'main/task-scheduler-worker.js',
  'preload/companion.js',
  'preload/index.js',
  'preload/startup.js',
  ...rendererEntries.map(entry => `renderer/${entry}`),
];

const attemptDirectory = root => path.join(path.resolve(root), '.impeccable/review/experimental-build-attempts');
const artifactDirectory = root => path.join(path.resolve(root), ARTIFACT_ROOT);
const rendererDirectory = root => path.join(root, ARTIFACT_ROOT, 'renderer');
const versionAt = root => JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const stagePathFor = receiptPath => `${receiptPath}.renderer-stage.json`;

function writeAtomically(target, contents) {
  if (fs.existsSync(target)) throw new Error(`Refusing to overwrite an existing completion file: ${target}`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx');
    fs.writeFileSync(descriptor, contents);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, target);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function createBuildAttempt(root, { now = Date.now, uuid = randomUUID } = {}) {
  const id = uuid();
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid experimental build attempt identifier.');
  const resolved = path.resolve(root);
  const receiptPath = path.join(attemptDirectory(resolved), `${id}.json`);
  if (fs.existsSync(receiptPath)) throw new Error('Experimental build identifier was already used.');
  return {
    id,
    root: resolved,
    receiptPath,
    stagePath: stagePathFor(receiptPath),
    startedAt: new Date(now()).toISOString(),
    version: versionAt(resolved),
  };
}

function inventoryBuildArtifacts(root) {
  const directory = artifactDirectory(root);
  if (!fs.existsSync(directory)) throw new Error(`Experimental build output is missing: ${directory}`);
  if (!fs.statSync(directory).isDirectory()) throw new Error(`Experimental build output is not a directory: ${directory}`);
  const artifacts = [];
  const visit = (current, base = '') => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name, 'en'))) {
      const absolute = path.join(current, entry.name);
      const relative = base ? path.posix.join(base, entry.name) : entry.name;
      if (entry.isSymbolicLink()) throw new Error(`Experimental build output contains a symbolic link: ${relative}`);
      if (entry.isDirectory()) {
        visit(absolute, relative);
        continue;
      }
      if (!entry.isFile()) throw new Error(`Experimental build output contains a non-file entry: ${relative}`);
      const bytes = fs.readFileSync(absolute);
      artifacts.push({ file: relative, bytes: bytes.length, sha256: hash(bytes) });
    }
  };
  visit(directory);
  artifacts.sort((left, right) => left.file.localeCompare(right.file, 'en'));
  if (artifacts.length === 0) throw new Error('Experimental build did not write any output artifacts.');
  const byFile = new Map(artifacts.map(artifact => [artifact.file, artifact]));
  for (const required of requiredArtifacts) {
    const artifact = byFile.get(required);
    if (!artifact?.bytes) throw new Error(`Experimental build did not write required artifact: ${required}`);
  }
  if (!artifacts.some(artifact =>
    artifact.file.startsWith('renderer/assets/') && artifact.file.endsWith('.js') && artifact.bytes > 0))
    throw new Error('Experimental build did not write a nonempty renderer JavaScript asset.');
  return artifacts;
}

function manifestHash(version, artifacts) {
  return hash(JSON.stringify({ version, artifacts }));
}

function buildSelection(receipt) {
  const rendererIndex = receipt.artifacts.find(artifact => artifact.file === 'renderer/index.html');
  if (!/^[a-f0-9]{64}$/i.test(rendererIndex?.sha256 ?? ''))
    throw new Error('The completed build receipt has no renderer/index.html hash.');
  return {
    schemaVersion: 1,
    source: 'experimental-build-selection',
    version: receipt.version,
    root: receipt.root,
    buildId: receipt.id,
    receiptPath: path.join(attemptDirectory(receipt.root), `${receipt.id}.json`),
    completedAt: receipt.completedAt,
    artifactCount: receipt.artifactCount,
    totalBytes: receipt.totalBytes,
    manifestHash: receipt.manifestHash,
    rendererIndexSha256: rendererIndex.sha256,
  };
}

function writeBuildSelection(selectionPath, receipt) {
  if (!path.isAbsolute(selectionPath))
    throw new Error('The experimental build selection path must be absolute.');
  const selection = buildSelection(receipt);
  writeAtomically(selectionPath, `${JSON.stringify(selection)}\n`);
  return selection;
}

function sameArtifacts(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function validateAttempt(root, attempt) {
  const resolved = path.resolve(root);
  const receiptPath = path.join(attemptDirectory(resolved), `${attempt.id}.json`);
  if (path.resolve(attempt.root) !== resolved || path.resolve(attempt.receiptPath) !== receiptPath)
    throw new Error('Experimental build attempt belongs to a different workspace.');
}

function readRendererStage(attempt) {
  let stage;
  try { stage = JSON.parse(fs.readFileSync(attempt.stagePath, 'utf8')); }
  catch (cause) { throw new Error('The current build did not record a renderer stage; refusing old output.', { cause }); }
  if (stage.id !== attempt.id || path.resolve(stage.root) !== attempt.root || stage.version !== attempt.version ||
      stage.source !== 'renderer-write-bundle' ||
      !Number.isFinite(Date.parse(stage.completedAt)) ||
      Date.parse(stage.completedAt) < Date.parse(attempt.startedAt) ||
      !Array.isArray(stage.entries) || stage.entries.join('|') !== rendererEntries.join('|') ||
      !Number.isInteger(stage.chunks) || stage.chunks < 1)
    throw new Error('Experimental renderer stage does not match the current attempt.');
  return stage;
}

function completeBuildAttempt(root, attempt, { now = Date.now } = {}) {
  validateAttempt(root, attempt);
  if (fs.existsSync(attempt.receiptPath)) throw new Error('Experimental build completion was already recorded.');
  const stage = readRendererStage(attempt);
  const artifacts = inventoryBuildArtifacts(root);
  const repeated = inventoryBuildArtifacts(root);
  if (!sameArtifacts(artifacts, repeated))
    throw new Error('Experimental build output changed while the completion manifest was captured.');
  if (attempt.version !== versionAt(root)) throw new Error('The package version changed during the experimental build.');
  const receipt = {
    id: attempt.id,
    root: attempt.root,
    version: attempt.version,
    startedAt: attempt.startedAt,
    completedAt: new Date(Math.max(now(), Date.parse(stage.completedAt))).toISOString(),
    source: RECEIPT_SOURCE,
    receiptSchema: RECEIPT_SCHEMA,
    artifactRoot: ARTIFACT_ROOT,
    requiredArtifacts: [...requiredArtifacts],
    artifacts,
    artifactCount: artifacts.length,
    totalBytes: artifacts.reduce((total, artifact) => total + artifact.bytes, 0),
    manifestHash: manifestHash(attempt.version, artifacts),
  };
  writeAtomically(attempt.receiptPath, `${JSON.stringify(receipt)}\n`);
  return receipt;
}

function verifyBuildAttempt(root, attempt) {
  validateAttempt(root, attempt);
  let receipt;
  try { receipt = JSON.parse(fs.readFileSync(attempt.receiptPath, 'utf8')); }
  catch (cause) { throw new Error('The current build did not record successful completion; refusing old output.', { cause }); }
  if (receipt.id !== attempt.id || path.resolve(receipt.root) !== attempt.root ||
      receipt.version !== attempt.version || receipt.version !== versionAt(root) ||
      !Number.isFinite(Date.parse(receipt.completedAt)) ||
      Date.parse(receipt.completedAt) < Date.parse(attempt.startedAt) ||
      receipt.source !== RECEIPT_SOURCE || receipt.receiptSchema !== RECEIPT_SCHEMA ||
      receipt.artifactRoot !== ARTIFACT_ROOT ||
      !Array.isArray(receipt.requiredArtifacts) ||
      receipt.requiredArtifacts.join('|') !== requiredArtifacts.join('|') ||
      !Array.isArray(receipt.artifacts))
    throw new Error('Experimental build completion does not match the current attempt.');
  const artifacts = inventoryBuildArtifacts(root);
  if (!sameArtifacts(artifacts, receipt.artifacts) ||
      receipt.artifactCount !== artifacts.length ||
      receipt.totalBytes !== artifacts.reduce((total, artifact) => total + artifact.bytes, 0) ||
      receipt.manifestHash !== manifestHash(receipt.version, artifacts))
    throw new Error('Experimental build output differs from the completed artifact manifest.');
  return receipt;
}

function experimentalBuildStagePlugin(root, env = process.env, { now = Date.now } = {}) {
  if (!env.MSH_EXPERIMENTAL_BUILD_ID && !env.MSH_EXPERIMENTAL_BUILD_PATH) return null;
  let completed = false;
  return {
    name: 'msh-experimental-build-stage',
    apply: 'build',
    writeBundle(outputOptions, bundle) {
      if (completed) return;
      const id = env.MSH_EXPERIMENTAL_BUILD_ID;
      const receiptPath = env.MSH_EXPERIMENTAL_BUILD_PATH;
      const resolved = path.resolve(root);
      if (!id || !receiptPath || !/^[a-f0-9-]{36}$/i.test(id) ||
          path.resolve(receiptPath) !== path.join(attemptDirectory(resolved), `${id}.json`))
        throw new Error('A renderer stage requires the current isolated build identifier and path.');
      if (!outputOptions?.dir || path.resolve(outputOptions.dir) !== rendererDirectory(resolved))
        throw new Error('Experimental renderer staging must come from the actual desktop renderer output.');
      for (const entry of rendererEntries) {
        const asset = bundle?.[entry];
        if (asset?.type !== 'asset' || !asset.source?.length)
          throw new Error(`The renderer did not write its required ${entry} entry.`);
      }
      const chunks = Object.values(bundle).filter(item => item.type === 'chunk' && item.code?.length).length;
      if (chunks === 0) throw new Error('The renderer did not write any JavaScript chunks.');
      const stage = {
        id,
        root: resolved,
        version: versionAt(resolved),
        completedAt: new Date(now()).toISOString(),
        source: 'renderer-write-bundle',
        entries: [...rendererEntries],
        chunks,
      };
      writeAtomically(stagePathFor(path.resolve(receiptPath)), `${JSON.stringify(stage)}\n`);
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
    env: {
      ...env,
      MSH_EXPERIMENTAL_BUILD_ID: attempt.id,
      MSH_EXPERIMENTAL_BUILD_PATH: attempt.receiptPath,
    },
  });
  const outcome = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  // IF ERRORLEVEL 1 misses signed Windows interruption codes such as Ctrl+C.
  if (outcome.code !== 0 || outcome.signal !== null)
    throw new Error(`Experimental build failed (exit ${outcome.code}, signal ${outcome.signal}); refusing old output.`);
  completeBuildAttempt(attempt.root, attempt, { now });
  const receipt = verifyBuildAttempt(attempt.root, attempt);
  const selectionPath = env.MSH_1400_ROOT_BUILD_SELECTION;
  const selection = selectionPath ? writeBuildSelection(selectionPath, receipt) : null;
  return { attempt, receipt, selection };
}

module.exports = {
  RECEIPT_SCHEMA,
  RECEIPT_SOURCE,
  ARTIFACT_ROOT,
  requiredArtifacts,
  createBuildAttempt,
  inventoryBuildArtifacts,
  manifestHash,
  buildSelection,
  writeBuildSelection,
  completeBuildAttempt,
  verifyBuildAttempt,
  experimentalBuildStagePlugin,
  buildCommand,
  runBuild,
};
if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  runBuild(process.argv[2], { root, corepack: process.argv[3] === '1' }).then(({ attempt }) => {
    console.log(`Experimental build confirmed: ${attempt.id}`);
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
