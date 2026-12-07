#!/usr/bin/env node

import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(scriptDirectory, "..");
const fixtureRoot = join(scriptDirectory, "fixtures", "code-index-quality");
const sourceRoot = join(fixtureRoot, "src");
const queryFile = join(fixtureRoot, "queries.json");
const desktopRoot = join(repositoryRoot, "apps", "desktop");
const validOperations = new Set(["symbols", "references", "callers", "callees"]);
const coldRuns = 3;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function toPosix(value) {
  return value.split("\\").join("/");
}

function percentile(values, fraction) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1));
  return Number(sorted[index].toFixed(3));
}

function rounded(value) {
  return Number(value.toFixed(3));
}

async function walkFiles(directory) {
  const output = [];
  const pending = [directory];
  while (pending.length > 0) {
    const current = pending.pop();
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) pending.push(absolute);
      else if (entry.isFile()) output.push(absolute);
    }
  }
  return output.sort((left, right) => left.localeCompare(right));
}

async function readFixtureFiles() {
  const files = new Map();
  for (const absolute of await walkFiles(sourceRoot)) {
    const path = toPosix(relative(fixtureRoot, absolute));
    files.set(path, await fs.readFile(absolute, "utf8"));
  }
  return files;
}

function validateDataset(queries, files) {
  if (!Array.isArray(queries) || queries.length < 100) {
    throw new Error(`Expected at least 100 static queries, received ${queries?.length ?? 0}.`);
  }
  const ids = new Set();
  const categories = new Set();
  const languages = new Set();
  const extensions = new Set();
  for (const file of files.keys()) {
    const match = /\.([^.]+)$/.exec(file);
    if (match?.[1]) extensions.add(match[1].toLowerCase());
  }
  for (const entry of queries) {
    if (!entry || typeof entry !== "object") throw new Error("Every query must be an object.");
    if (typeof entry.id !== "string" || !entry.id) throw new Error("Every query needs an id.");
    if (ids.has(entry.id)) throw new Error(`Duplicate query id: ${entry.id}`);
    ids.add(entry.id);
    if (typeof entry.query !== "string" || !entry.query.trim()) {
      throw new Error(`${entry.id}: query must be non-empty.`);
    }
    if (!validOperations.has(entry.operation)) {
      throw new Error(`${entry.id}: unsupported operation ${String(entry.operation)}.`);
    }
    if (typeof entry.category !== "string" || !entry.category) {
      throw new Error(`${entry.id}: category must be non-empty.`);
    }
    if (typeof entry.language !== "string" || !entry.language) {
      throw new Error(`${entry.id}: language must be non-empty.`);
    }
    if (!Array.isArray(entry.expected)) {
      throw new Error(`${entry.id}: expected must be an array.`);
    }
    if (entry.category === "negative" && entry.expected.length !== 0) {
      throw new Error(`${entry.id}: negative queries must have an empty expected set.`);
    }
    if (entry.category !== "negative" && entry.expected.length === 0) {
      throw new Error(`${entry.id}: positive queries require at least one label.`);
    }
    for (const expected of entry.expected) {
      if (!files.has(expected.path)) {
        throw new Error(`${entry.id}: expected path does not exist: ${String(expected.path)}`);
      }
      if (typeof expected.name !== "string" || !expected.name) {
        throw new Error(`${entry.id}: every expected item needs a symbol/reference name.`);
      }
    }
    categories.add(entry.category);
    languages.add(entry.language);
  }
  const requiredCategories = [
    "exact-symbol",
    "partial-identifier",
    "reference",
    "caller-graph",
    "callee-graph",
    "ambiguous-name",
    "negative",
  ];
  for (const category of requiredCategories) {
    if (!categories.has(category)) throw new Error(`Missing query category: ${category}`);
  }
  for (const extension of ["ts", "tsx", "py", "go", "rs", "java", "c", "cpp", "cs"]) {
    if (!extensions.has(extension)) throw new Error(`Missing fixture language extension: ${extension}`);
  }
  return {
    queryCount: queries.length,
    positiveQueryCount: queries.filter((entry) => entry.category !== "negative").length,
    negativeQueryCount: queries.filter((entry) => entry.category === "negative").length,
    categories: [...categories].sort(),
    labeledLanguages: [...languages].sort(),
    fixtureExtensions: [...extensions].sort(),
    uniqueIdCount: ids.size,
  };
}

function createRepository(files, initialFingerprints) {
  const contents = new Map(files);
  const fingerprints = new Map(initialFingerprints);
  let revision = 1;
  let readCount = 0;
  let peakRss = process.memoryUsage.rss();
  const sampleMemory = () => {
    peakRss = Math.max(peakRss, process.memoryUsage.rss());
  };
  const list = async () => {
    sampleMemory();
    return [...contents.keys()]
      .sort((left, right) => left.localeCompare(right))
      .map((path) => ({ path, fingerprint: fingerprints.get(path) ?? "1" }));
  };
  const read = async (path) => {
    readCount += 1;
    sampleMemory();
    const value = contents.get(path);
    if (value === undefined) throw new Error(`Missing fixture file: ${path}`);
    sampleMemory();
    return value;
  };
  const mutate = (path, suffix) => {
    const current = contents.get(path);
    if (current === undefined) throw new Error(`Cannot mutate missing fixture file: ${path}`);
    revision += 1;
    contents.set(path, `${current}${suffix}`);
    fingerprints.set(path, `revision-${revision}`);
  };
  return {
    contents,
    list,
    read,
    mutate,
    sampleMemory,
    resetReadCount() {
      readCount = 0;
    },
    get readCount() {
      return readCount;
    },
    get peakRss() {
      return peakRss;
    },
  };
}

function createIo(repository, snapshotStore) {
  return {
    list: repository.list,
    read: repository.read,
    load: () => snapshotStore.value,
    save: (snapshot) => {
      snapshotStore.value = snapshot;
      repository.sampleMemory();
    },
  };
}

function resultItems(result, operation) {
  if (operation === "symbols") return Array.isArray(result.symbols) ? result.symbols : [];
  return Array.isArray(result.references) ? result.references : [];
}

function matchingRank(items, expected) {
  return (
    items.findIndex((item) =>
      expected.some(
        (label) =>
          item.path === label.path && String(item.name).toLowerCase() === label.name.toLowerCase(),
      ),
    ) + 1
  );
}

async function runBenchmark() {
  const files = await readFixtureFiles();
  const queryDocument = JSON.parse(await fs.readFile(queryFile, "utf8"));
  if (queryDocument.schemaVersion !== 1) {
    throw new Error(`Unsupported query schema: ${String(queryDocument.schemaVersion)}`);
  }
  const dataset = validateDataset(queryDocument.queries, files);
  const fixtureEntries = [...files.entries()].sort(([left], [right]) => left.localeCompare(right));
  const fixtureHash = sha256(
    fixtureEntries.map(([path, content]) => `${path}\0${content}`).join("\0"),
  );
  const queryHash = sha256(JSON.stringify(queryDocument.queries));
  const datasetHash = sha256(`${fixtureHash}\0${queryHash}`);
  const fixtureBytes = Buffer.byteLength(
    fixtureEntries.map(([path, content]) => `${path}\0${content}`).join("\0"),
  );
  const repository = createRepository(
    files,
    new Map(fixtureEntries.map(([path]) => [path, "fixture-v1"])),
  );

  const vite = await createServer({
    root: desktopRoot,
    configFile: false,
    appType: "custom",
    logLevel: "silent",
    server: { middlewareMode: true },
  });
  try {
    const { CodeIndexService } = await vite.ssrLoadModule(
      "/src/main/agents/code-index-service.ts",
    );
    if (typeof CodeIndexService !== "function") {
      throw new Error("The production CodeIndexService export was not loaded.");
    }
    const signal = new AbortController().signal;
    const memoryStart = process.memoryUsage.rss();
    const coldDurations = [];
    let activeService = null;
    let activeIo = null;
    let activeSnapshot = null;
    let coldResult = null;
    for (let index = 0; index < coldRuns; index += 1) {
      const snapshotStore = { value: null };
      const io = createIo(repository, snapshotStore);
      const service = new CodeIndexService();
      repository.sampleMemory();
      const started = performance.now();
      const result = JSON.parse(
        await service.query("fixture", { limit: 200 }, io, signal),
      );
      coldDurations.push(performance.now() - started);
      repository.sampleMemory();
      activeService = service;
      activeIo = io;
      activeSnapshot = snapshotStore.value;
      coldResult = result;
    }
    if (!activeService || !activeIo || !activeSnapshot || !coldResult) {
      throw new Error("Cold indexing did not produce an active index.");
    }
    if (coldResult.files !== files.size || coldResult.reparsed !== files.size) {
      throw new Error(
        `Cold index mismatch: files=${String(coldResult.files)}, reparsed=${String(coldResult.reparsed)}, expected=${files.size}.`,
      );
    }

    const failures = [];
    const perQueryLatency = [];
    const perCategory = new Map();
    const records = [];
    let positiveCount = 0;
    let positiveHits = 0;
    let negativeCount = 0;
    let negativeHits = 0;
    let reciprocalRankSum = 0;
    let returnedPathCount = 0;
    let errorPathCount = 0;

    for (const entry of queryDocument.queries) {
      const started = performance.now();
      const result = JSON.parse(
        await activeService.query(
          "fixture",
          { query: entry.query, operation: entry.operation, limit: 10 },
          activeIo,
          signal,
        ),
      );
      const elapsed = performance.now() - started;
      perQueryLatency.push(elapsed);
      repository.sampleMemory();
      const items = resultItems(result, entry.operation).slice(0, 10);
      const negative = entry.category === "negative";
      const rank = negative ? 0 : matchingRank(items, entry.expected);
      const matched = negative ? items.length === 0 : rank > 0;
      const expectedPaths = new Set(entry.expected.map((label) => label.path));
      const returnedErrors = items.filter((item) => !expectedPaths.has(item.path)).length;
      returnedPathCount += items.length;
      errorPathCount += returnedErrors;
      if (negative) {
        negativeCount += 1;
        if (matched) negativeHits += 1;
      } else {
        positiveCount += 1;
        if (matched) positiveHits += 1;
        if (rank > 0) reciprocalRankSum += 1 / rank;
      }
      const category = perCategory.get(entry.category) ?? {
        queryCount: 0,
        hitCount: 0,
        returnedPathCount: 0,
        errorPathCount: 0,
      };
      category.queryCount += 1;
      category.hitCount += matched ? 1 : 0;
      category.returnedPathCount += items.length;
      category.errorPathCount += returnedErrors;
      perCategory.set(entry.category, category);
      const record = {
        id: entry.id,
        query: entry.query,
        operation: entry.operation,
        category: entry.category,
        matched,
        rank: rank > 0 ? rank : null,
        returnedPaths: items.map((item) => item.path),
      };
      records.push(record);
      if (!matched) failures.push(record);
    }

    const snapshotBytes = Buffer.byteLength(JSON.stringify(activeSnapshot));
    const incrementalPaths = [
      "src/core/task-registry.ts",
      "src/services/pipeline.py",
    ];
    repository.mutate(
      incrementalPaths[0],
      "\nexport const incrementalTraceSignal = \"typescript\";\n",
    );
    repository.mutate(incrementalPaths[1], "\ndef incremental_python_signal():\n    return \"python\"\n");
    repository.resetReadCount();
    const incrementalStarted = performance.now();
    const incrementalResult = JSON.parse(
      await activeService.query(
        "fixture",
        { query: "incremental", operation: "symbols", limit: 10 },
        activeIo,
        signal,
      ),
    );
    const incrementalElapsed = performance.now() - incrementalStarted;
    repository.sampleMemory();
    if (incrementalResult.reparsed !== incrementalPaths.length) {
      throw new Error(
        `Incremental index reparsed ${String(incrementalResult.reparsed)} files; expected ${incrementalPaths.length}.`,
      );
    }
    if (repository.readCount !== incrementalPaths.length) {
      throw new Error(
        `Incremental index read ${repository.readCount} files; expected ${incrementalPaths.length}.`,
      );
    }
    const incrementalNames = new Set(
      resultItems(incrementalResult, "symbols").map((item) => item.name),
    );
    for (const expectedName of ["incrementalTraceSignal", "incremental_python_signal"]) {
      if (!incrementalNames.has(expectedName)) {
        throw new Error(`Incremental index did not expose ${expectedName}.`);
      }
    }

    const memoryEnd = process.memoryUsage.rss();
    const categoryMetrics = Object.fromEntries(
      [...perCategory.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([category, value]) => [
          category,
          {
            queryCount: value.queryCount,
            hitCount: value.hitCount,
            hitRate: rounded(value.hitCount / value.queryCount),
            errorPathRate:
              value.returnedPathCount === 0
                ? 0
                : rounded(value.errorPathCount / value.returnedPathCount),
          },
        ]),
    );
    return {
      benchmark: "fixture-code-index-quality-v1",
      synthetic: true,
      caveat:
        "Synthetic, manually labeled fixture benchmark for syntax-level local indexing. It is not evidence of production repository or semantic-model quality.",
      dataset: {
        hash: datasetHash,
        fixtureHash,
        queryHash,
        ...dataset,
        fileCount: files.size,
        fixtureBytes,
      },
      environment: {
        node: process.version,
        platform: process.platform,
        architecture: process.arch,
      },
      metrics: {
        recallAt10: rounded(positiveHits / positiveCount),
        mrr: rounded(reciprocalRankSum / positiveCount),
        negativePassRate: rounded(negativeHits / negativeCount),
        overallPassRate: rounded((positiveHits + negativeHits) / (positiveCount + negativeCount)),
        errorPathRate:
          returnedPathCount === 0 ? 0 : rounded(errorPathCount / returnedPathCount),
        positiveQueries: positiveCount,
        positiveHits,
        negativeQueries: negativeCount,
        negativeHits,
        returnedPathsInTop10: returnedPathCount,
        errorPathsInTop10: errorPathCount,
        perCategory: categoryMetrics,
      },
      performance: {
        coldIndexMs: {
          runs: coldDurations.map(rounded),
          median: rounded(percentile(coldDurations, 0.5) ?? 0),
          mean: rounded(coldDurations.reduce((sum, value) => sum + value, 0) / coldDurations.length),
          min: rounded(Math.min(...coldDurations)),
          max: rounded(Math.max(...coldDurations)),
        },
        warmQueryMs: {
          mean: rounded(
            perQueryLatency.reduce((sum, value) => sum + value, 0) / perQueryLatency.length,
          ),
          p50: percentile(perQueryLatency, 0.5),
          p95: percentile(perQueryLatency, 0.95),
          max: rounded(Math.max(...perQueryLatency)),
        },
        incrementalIndexMs: rounded(incrementalElapsed),
        incrementalChangedFiles: incrementalPaths,
        incrementalReadFiles: repository.readCount,
        incrementalReparsedFiles: incrementalResult.reparsed,
      },
      memory: {
        rssStartBytes: memoryStart,
        rssEndBytes: memoryEnd,
        rssPeakBytes: repository.peakRss,
        rssDeltaBytes: memoryEnd - memoryStart,
      },
      disk: {
        fixtureBytes,
        serializedSnapshotBytes: snapshotBytes,
        note:
          "serializedSnapshotBytes is the JSON persistence payload size, not a measurement of the user's SQLite or settings store.",
      },
      coverage: {
        extensions: dataset.fixtureExtensions,
        operationCounts: Object.fromEntries(
          [...validOperations].sort().map((operation) => [
            operation,
            queryDocument.queries.filter((entry) => entry.operation === operation).length,
          ]),
        ),
      },
      failures: failures.slice(0, 25),
      failureCount: failures.length,
    };
  } finally {
    await vite.close();
  }
}

function outputArgument() {
  const index = process.argv.indexOf("--output");
  if (index === -1) return null;
  const value = process.argv[index + 1];
  if (!value) throw new Error("--output requires a path.");
  return resolve(process.cwd(), value);
}

try {
  const report = await runBenchmark();
  const output = outputArgument();
  if (output) {
    await fs.mkdir(dirname(output), { recursive: true });
    await fs.writeFile(output, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
}
