import { Worker } from "node:worker_threads";

// Cordis supports executable tags; this reader accepts static YAML only and
// isolates parsing so an expensive configuration cannot block Electron.
const yamlWorker = `
const { parentPort, workerData } = require("node:worker_threads");
try {
  const yaml = require(workerData.modulePath);
  const doc = yaml.parseDocument(workerData.content, {
    strict: true, uniqueKeys: true, stringKeys: true, merge: false,
    resolveKnownTags: false, logLevel: "silent"
  });
  if (doc.errors.length || doc.warnings.length) throw new Error("invalid YAML");
  let count = 0;
  yaml.visit(doc, (_key, node, path) => {
    if (++count > 20000 || path.length > 80) throw new Error("YAML limit exceeded");
    if (node && typeof node === "object" && (node.tag || node.anchor || yaml.isAlias(node))) {
      throw new Error("non-static YAML");
    }
  });
  parentPort.postMessage({ ok: true, value: doc.toJS({ maxAliasCount: 0 }) });
} catch {
  parentPort.postMessage({ ok: false });
}
`;

export async function parseStaticLocalModelYaml(content: string): Promise<unknown> {
  const worker = new Worker(yamlWorker, {
    eval: true,
    workerData: { content, modulePath: require.resolve("yaml") },
    resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 },
  });
  try {
    return await new Promise<unknown>((resolve, reject) => {
      let settled = false;
      const finish = (result?: { ok?: boolean; value?: unknown }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (result?.ok === true) resolve(result.value);
        else reject(new Error("LOCAL_MODEL_FORMAT_INVALID"));
      };
      const timer = setTimeout(() => finish(), 8_000);
      worker.once("message", (result: unknown) => {
        if (!result || typeof result !== "object" || Array.isArray(result)) return finish();
        finish(result as { ok?: boolean; value?: unknown });
      });
      worker.once("error", () => finish());
      worker.once("exit", () => finish());
    });
  } finally {
    await worker.terminate().catch(() => undefined);
  }
}
