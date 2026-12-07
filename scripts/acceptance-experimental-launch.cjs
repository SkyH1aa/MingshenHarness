const { execFileSync, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const buildArtifacts = require('./build-experimental-runtime.cjs');
const { verifyPreparedExperimentalRuntime } = require('./prepare-experimental-runtime.cjs');

const SOURCE = 'run-experimental-acceptance';
const SCHEMA_VERSION = 1;
const VERSION = '1.4.00';
const ENVIRONMENT_NAMES = new Set([
  'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ALLUSERSPROFILE',
  'TEMP', 'TMP', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'WORKBUDDY_CONFIG_DIR', 'ZCODE_HOME',
  'CODEX_PLUS_STATE_DIR', 'DSH_HOME', 'QODER_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
  'MSH_EXPERIMENTAL', 'MSH_USER_DATA_DIR', 'MSH_DISABLE_AUTO_DEPENDENCIES', 'MSH_NOTIFICATION_FIXTURE',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_USE_ENV_PROXY',
]);

function readJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (cause) {
    throw new Error(`Cannot read the ${label}: ${file}`, { cause });
  }
}

function writeJsonOnce(file, value) {
  if (!path.isAbsolute(file)) throw new Error(`The ${path.basename(file)} path must be absolute.`);
  if (fs.existsSync(file)) throw new Error(`Refusing to overwrite an existing acceptance receipt: ${file}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx');
    fs.writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, file);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function samePath(left, right) {
  return path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
}

function absolutePath(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value))
    throw new Error(`The acceptance ${label} path must be absolute.`);
  return path.resolve(value);
}

function validatePort(value, label) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 65535)
    throw new Error(`The acceptance ${label} port is invalid.`);
  return value;
}

function validateEnvironment(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('The acceptance launch environment is missing.');
  const environment = {};
  for (const [name, entry] of Object.entries(value)) {
    if (!ENVIRONMENT_NAMES.has(name) || typeof entry !== 'string' || /[\0\r\n]/.test(entry))
      throw new Error(`The acceptance launch environment contains a disallowed value: ${name}`);
    environment[name] = entry;
  }
  return environment;
}

function validateLaunchRequest(request, paths, root) {
  if (!request || typeof request !== 'object' || request.schemaVersion !== SCHEMA_VERSION)
    throw new Error('The acceptance launch request schema is invalid.');
  if (request.version !== VERSION || request.source !== `${SOURCE}-request`)
    throw new Error('The acceptance launch request identity is invalid.');
  if (!samePath(request.root, root))
    throw new Error('The acceptance launch request belongs to a different workspace.');
  const appPath = absolutePath(request.appPath, 'application');
  if (!samePath(appPath, path.join(root, 'apps/desktop')))
    throw new Error('The acceptance launch request application path is invalid.');
  const profile = absolutePath(request.profile, 'profile');
  const evidence = absolutePath(request.evidence, 'evidence');
  if (!samePath(request.buildSelectionPath, paths.buildSelectionPath) ||
      !samePath(request.launchManifestPath, paths.launchManifestPath) ||
      !samePath(request.launchExitPath, paths.launchExitPath))
    throw new Error('The acceptance launch request does not match the root receipt paths.');
  const mainPort = validatePort(request.mainPort, 'main debugger');
  const rendererPort = validatePort(request.rendererPort, 'renderer debugger');
  if (mainPort === rendererPort)
    throw new Error('The acceptance debugger ports must be distinct.');
  if (!Number.isFinite(Date.parse(request.requestedAt)))
    throw new Error('The acceptance launch request timestamp is invalid.');
  return {
    ...request,
    appPath,
    profile,
    evidence,
    mainPort,
    rendererPort,
    environment: validateEnvironment(request.environment),
  };
}

function validateBuildSelection(selectionPath, root, request) {
  const selection = readJson(selectionPath, 'experimental build selection');
  if (
    selection.schemaVersion !== SCHEMA_VERSION ||
    selection.source !== 'experimental-build-selection' ||
    selection.version !== VERSION ||
    !samePath(selection.root, root) ||
    !/^[a-f0-9-]{36}$/i.test(selection.buildId ?? '') ||
    !/^[a-f0-9]{64}$/i.test(selection.manifestHash ?? '') ||
    !/^[a-f0-9]{64}$/i.test(selection.rendererIndexSha256 ?? '')
  )
    throw new Error('The experimental build selection is incomplete.');
  const receiptPath = path.join(
    root,
    '.impeccable',
    'review',
    'experimental-build-attempts',
    `${selection.buildId}.json`,
  );
  if (!samePath(selection.receiptPath, receiptPath))
    throw new Error('The experimental build selection receipt path is invalid.');
  const claimedReceipt = readJson(receiptPath, 'experimental build receipt');
  const attempt = {
    id: selection.buildId,
    root,
    receiptPath,
    startedAt: claimedReceipt.startedAt,
    version: VERSION,
  };
  const receipt = buildArtifacts.verifyBuildAttempt(root, attempt);
  const rendererIndex = receipt.artifacts.find(artifact => artifact.file === 'renderer/index.html');
  if (
    selection.manifestHash !== receipt.manifestHash ||
    selection.rendererIndexSha256 !== rendererIndex?.sha256 ||
    selection.completedAt !== receipt.completedAt ||
    selection.artifactCount !== receipt.artifactCount ||
    selection.totalBytes !== receipt.totalBytes
  )
    throw new Error('The experimental build selection does not match its verified receipt.');
  return { selection, receipt, attempt };
}

function terminateProcessTree(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  try {
    execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
  } catch {}
}

async function launchAcceptance({
  root = path.resolve(__dirname, '..'),
  env = process.env,
  now = Date.now,
  spawnImpl = spawn,
  runtimeVerifier = verifyPreparedExperimentalRuntime,
} = {}) {
  const paths = {
    launchRequestPath: absolutePath(env.MSH_1400_ROOT_LAUNCH_REQUEST, 'launch request'),
    buildSelectionPath: absolutePath(env.MSH_1400_ROOT_BUILD_SELECTION, 'build selection'),
    launchManifestPath: absolutePath(env.MSH_1400_ROOT_LAUNCH_MANIFEST, 'launch manifest'),
    launchExitPath: absolutePath(env.MSH_1400_ROOT_LAUNCH_EXIT, 'launch exit'),
  };
  const request = validateLaunchRequest(
    readJson(paths.launchRequestPath, 'acceptance launch request'),
    paths,
    root,
  );
  const { selection, receipt, attempt } = validateBuildSelection(
    paths.buildSelectionPath,
    root,
    request,
  );
  const runtime = runtimeVerifier({ desktop: request.appPath });
  const environment = { ...env };
  for (const [name, value] of Object.entries(request.environment)) {
    for (const key of Object.keys(environment)) {
      if (key.toUpperCase() === name.toUpperCase()) delete environment[key];
    }
    environment[name] = value;
  }
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.MSH_EXPERIMENTAL_BUILD_ID;
  delete environment.MSH_EXPERIMENTAL_BUILD_PATH;

  const args = [
    `--inspect-brk=${request.mainPort}`,
    request.appPath,
    `--remote-debugging-port=${request.rendererPort}`,
    `--mingshen-user-data=${request.profile}`,
    `--user-data-dir=${request.profile}`,
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--proxy-server=http://127.0.0.1:1',
    '--proxy-bypass-list=127.0.0.1',
    '--disable-background-networking',
  ];
  const logPath = path.join(request.evidence, 'root-launch.log');
  if (fs.existsSync(logPath)) throw new Error(`Refusing to overwrite the root launch log: ${logPath}`);
  fs.mkdirSync(request.evidence, { recursive: true });
  const log = fs.openSync(logPath, 'wx');
  const launchStartedAt = new Date(now()).toISOString();
  let child;
  try {
    child = spawnImpl(runtime.target, args, {
      cwd: request.appPath,
      env: environment,
      windowsHide: true,
      stdio: ['ignore', log, log],
    });
  } catch (cause) {
    fs.closeSync(log);
    writeJsonOnce(paths.launchExitPath, {
      schemaVersion: SCHEMA_VERSION,
      source: `${SOURCE}-exit`,
      success: false,
      natural: false,
      pid: null,
      launchManifestPath: paths.launchManifestPath,
      buildSelectionPath: paths.buildSelectionPath,
      outcome: { code: null, signal: null, natural: false, error: String(cause.message ?? cause) },
      completedAt: new Date(now()).toISOString(),
    });
    throw cause;
  }
  fs.closeSync(log);
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  try {
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
  } catch (cause) {
    writeJsonOnce(paths.launchExitPath, {
      schemaVersion: SCHEMA_VERSION,
      source: `${SOURCE}-exit`,
      success: false,
      natural: false,
      pid: child.pid ?? null,
      launchManifestPath: paths.launchManifestPath,
      buildSelectionPath: paths.buildSelectionPath,
      outcome: { code: null, signal: null, natural: false, error: String(cause.message ?? cause) },
      completedAt: new Date(now()).toISOString(),
    });
    throw cause;
  }
  const manifest = {
    schemaVersion: SCHEMA_VERSION,
    source: `${SOURCE}-manifest`,
    success: true,
    version: VERSION,
    root,
    pid: child.pid,
    executable: runtime.target,
    appPath: request.appPath,
    profile: request.profile,
    evidence: request.evidence,
    launchRequestPath: paths.launchRequestPath,
    buildSelectionPath: paths.buildSelectionPath,
    launchManifestPath: paths.launchManifestPath,
    launchExitPath: paths.launchExitPath,
    mainPort: request.mainPort,
    rendererPort: request.rendererPort,
    args,
    startedAt: launchStartedAt,
    spawnedAt: new Date(now()).toISOString(),
    build: {
      id: selection.buildId,
      receiptPath: selection.receiptPath,
      manifestHash: selection.manifestHash,
      rendererIndexSha256: selection.rendererIndexSha256,
      artifactCount: receipt.artifactCount,
      totalBytes: receipt.totalBytes,
      completedAt: receipt.completedAt,
    },
    runtime: {
      target: runtime.target,
      marker: runtime.marker,
      version: runtime.version,
      fingerprint: runtime.fingerprint,
      executableHash: runtime.executableHash,
      bytes: runtime.bytes,
    },
    logPath,
  };
  try {
    writeJsonOnce(paths.launchManifestPath, manifest);
    const outcome = await exitPromise;
    const natural = outcome.code === 0 && outcome.signal === null;
    const exit = {
      schemaVersion: SCHEMA_VERSION,
      source: `${SOURCE}-exit`,
      success: natural,
      natural,
      pid: child.pid,
      launchManifestPath: paths.launchManifestPath,
      buildSelectionPath: paths.buildSelectionPath,
      buildId: selection.buildId,
      outcome: { ...outcome, natural },
      completedAt: new Date(now()).toISOString(),
    };
    writeJsonOnce(paths.launchExitPath, exit);
    if (!natural)
      throw new Error(`Acceptance application exited with code ${outcome.code} and signal ${outcome.signal}.`);
    return { manifest, exit, receipt, attempt };
  } catch (cause) {
    if (child.exitCode === null && child.signalCode === null) terminateProcessTree(child.pid);
    throw cause;
  }
}

module.exports = {
  SCHEMA_VERSION,
  SOURCE,
  ENVIRONMENT_NAMES,
  validateLaunchRequest,
  validateBuildSelection,
  launchAcceptance,
};
