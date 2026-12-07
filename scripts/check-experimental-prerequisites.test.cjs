const assert = require("node:assert/strict");
const test = require("node:test");
const { checkPrerequisites, majorOf } = require("./check-experimental-prerequisites.cjs");

function quietLogger() {
  const messages = [];
  return {
    messages,
    logger: {
      error(message) {
        messages.push(["error", message]);
      },
      log(message) {
        messages.push(["log", message]);
      },
    },
  };
}

test("majorOf accepts stable and prerelease semver versions", () => {
  assert.equal(majorOf("v24.19.0"), 24);
  assert.equal(majorOf("11.25.0-rc.1"), 11);
  assert.equal(majorOf("not-a-version"), null);
});

test("checkPrerequisites rejects an unsupported Node.js version", () => {
  const { logger, messages } = quietLogger();
  assert.equal(checkPrerequisites({ pnpmCommand: "", nodeVersion: "22.20.0", logger }), false);
  assert.match(messages[0][1], /Node\.js 24 or newer/);
  assert.match(messages[1][1], /pnpm was not found/);
});

test("checkPrerequisites verifies the real pnpm shim used by the current host", (t) => {
  const pnpmCommand = process.env.MSH_TEST_PNPM_CMD;
  if (!pnpmCommand) {
    t.skip("MSH_TEST_PNPM_CMD is not set");
    return;
  }

  const { logger, messages } = quietLogger();
  assert.equal(
    checkPrerequisites({
      pnpmCommand,
      corepack: false,
      nodeVersion: process.versions.node,
      logger,
    }),
    true,
  );
  assert.match(messages[0][1], /^Node\.js: 24\./);
  assert.match(messages[1][1], /^pnpm: 11\./);
});
