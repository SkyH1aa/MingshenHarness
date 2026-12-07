import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const runtime = require("./prepare-experimental-runtime.cjs");

export function experimentalExecutable() {
  return verifyExperimentalExecutable().executable;
}

export function verifyExperimentalExecutable() {
  const receipt = runtime.verifyPreparedExperimentalRuntime({ desktop: resolve("apps/desktop") });
  return { ...receipt, executable: receipt.target };
}
