const { spawnSync } = require("node:child_process");

const MIN_NODE_MAJOR = 24;
const MIN_PNPM_MAJOR = 11;

function majorOf(version) {
  const match = String(version).match(
    /(?:^|[^0-9A-Za-z])v?(\d+)\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?(?![\dA-Za-z])/,
  );
  return match ? Number(match[1]) : null;
}

function runPnpm(command, corepack) {
  const args = corepack ? ["pnpm", "--version"] : ["--version"];
  const result =
    process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command)
      ? spawnSync(
          process.env.ComSpec || "cmd.exe",
          ["/d", "/c", "call", command, ...args],
          { encoding: "utf8", timeout: 30_000, windowsHide: true },
        )
      : spawnSync(command, args, {
          encoding: "utf8",
          timeout: 30_000,
          windowsHide: true,
        });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();
  const version = output.match(/\b\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?\b/)?.[0] ?? null;
  return { result, output, version };
}

function checkPrerequisites({
  pnpmCommand = process.argv[2],
  corepack = process.argv[3] === "1",
  nodeVersion = process.versions.node,
  logger = console,
} = {}) {
  const nodeMajor = majorOf(nodeVersion);
  let valid = true;

  if (nodeMajor === null || nodeMajor < MIN_NODE_MAJOR) {
    logger.error(`Node.js ${MIN_NODE_MAJOR} or newer is required; found ${nodeVersion}.`);
    valid = false;
  } else {
    logger.log(`Node.js: ${nodeVersion}`);
  }

  if (!pnpmCommand) {
    logger.error("pnpm was not found.");
    valid = false;
  } else {
    const pnpm = runPnpm(pnpmCommand, corepack);
    const pnpmMajor = pnpm.version === null ? null : majorOf(pnpm.version);
    if (pnpm.result.error) {
      logger.error(`pnpm version check failed: ${pnpm.result.error.message}`);
      valid = false;
    } else if (pnpm.result.status !== 0) {
      logger.error(
        `pnpm version check exited ${pnpm.result.status ?? "without a status"}: ${pnpm.output}`,
      );
      valid = false;
    } else if (pnpmMajor === null || pnpmMajor < MIN_PNPM_MAJOR) {
      logger.error(
        `pnpm ${MIN_PNPM_MAJOR} or newer is required; found ${pnpm.output || "unknown"}.`,
      );
      valid = false;
    } else {
      logger.log(`pnpm: ${pnpm.version}`);
    }
  }

  return valid;
}

if (require.main === module) {
  process.exitCode = checkPrerequisites() ? 0 : 1;
}

module.exports = { checkPrerequisites, majorOf, runPnpm };
