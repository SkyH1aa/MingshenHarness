const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");

const root = path.resolve(__dirname, "..");
const desktop = createRequire(path.join(root, "apps/desktop/package.json"));
const load = desktop("jiti").createJiti(path.join(root, "package.json"), { fsCache: false });
const { WorkspaceService } = load("./apps/desktop/src/main/workspace/workspace-service.ts");
const pageSize = 128;
const entryCount = Number(process.env.MSH_FILE_TREE_PERF_ENTRIES || 4097);
const positionRepetitions = Number(process.env.MSH_FILE_TREE_PERF_REPETITIONS || 5);
const traversalRepetitions = 2;
const heartbeatPeriodMs = 16;
assert.ok(Number.isInteger(entryCount) && entryCount >= 4097 && entryCount <= 32769);
assert.ok(Number.isInteger(positionRepetitions) && positionRepetitions >= 3 && positionRepetitions <= 20);

const ms = (value) => Number(value.toFixed(3));
const sleep = (time) => new Promise((resolve) => setTimeout(resolve, time));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
function distribution(values) {
  if (!values.length) return { count: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    minMs: ms(sorted[0]),
    medianMs: ms(sorted[Math.floor((sorted.length - 1) / 2)]),
    p95Ms: ms(sorted[Math.ceil(sorted.length * 0.95) - 1]),
    maxMs: ms(sorted.at(-1)),
  };
}
function sourceObservation(relativePath) {
  const source = fs.readFileSync(path.join(root, relativePath));
  return { path: relativePath, bytes: source.length, sha256: sha256(source) };
}
function errorText(cause) {
  return cause instanceof Error ? cause.stack || cause.message : String(cause);
}

async function main() {
  const temporaryParent = fs.realpathSync(os.tmpdir());
  const temporary = await fsp.mkdtemp(path.join(temporaryParent, "msh-v1391-file-tree-perf-"));
  const receipt = path.join(root, ".impeccable", "review", `v1391-file-tree-${Date.now()}.json`);
  const cpus = os.cpus();
  const capacity = fs.statfsSync(temporaryParent);
  const report = {
    version: desktop("./package.json").version,
    startedAt: new Date().toISOString(),
    command: "node scripts/v1391-file-tree-performance.cjs",
    environment: {
      node: process.version,
      executable: process.execPath,
      platform: process.platform,
      architecture: process.arch,
      osType: os.type(),
      osRelease: os.release(),
      cpuModel: cpus[0]?.model || "unknown",
      logicalCpuCount: cpus.length,
      availableParallelism: os.availableParallelism(),
      cpuSpeedsMhz: [...new Set(cpus.map((cpu) => cpu.speed))],
      totalMemoryBytes: os.totalmem(),
      freeMemoryAtStartBytes: os.freemem(),
      temporaryFilesystem: { type: capacity.type, blockBytes: capacity.bsize, availableBytes: capacity.bavail * capacity.bsize },
      storageHardware: "Not surveyed; filesystem type and capacity do not establish SSD/HDD or antivirus behavior.",
    },
    source: [
      sourceObservation("apps/desktop/src/main/workspace/workspace-service.ts"),
      sourceObservation("scripts/v1391-file-tree-performance.cjs"),
    ],
    workload: {
      entryCount,
      pageSize,
      positionRepetitions,
      traversalRepetitions,
      creationConcurrency: 32,
      description: "One stable flat synthetic folder; every sixteenth entry is an empty directory, all others are small UTF-8 files. No symlinks, shell commands, network, real user files or GUI are used.",
    },
    correctnessGate: { maximumEntriesPerResponse: pageSize, exactExpectedEntrySet: true, noDuplicatePaths: true, unchangedFileSizesAndKinds: true },
    performanceGate: { evaluated: false, note: "No numeric response-time SLO is invented or relaxed. Measurements are source-service observations on this machine, not a renderer/IPC or arbitrary-repository acceptance result." },
    requests: [],
    heartbeat: { intervalMs: heartbeatPeriodMs, samples: [] },
    traversals: [],
    functionalPassed: false,
  };
  const expected = new Map();
  const requests = report.requests;
  let heartbeat;
  try {
    const createStarted = performance.now();
    for (let offset = 0; offset < entryCount; offset += 32) {
      await Promise.all(Array.from({ length: Math.min(32, entryCount - offset) }, async (_, next) => {
        const index = offset + next;
        const directory = index % 16 === 0;
        const name = `item-${String(index).padStart(6, "0")}${directory ? "-directory" : ".txt"}`;
        const content = `Synthetic file tree benchmark item ${index}.\n`;
        expected.set(name, { directory, size: directory ? 0 : Buffer.byteLength(content) });
        if (directory) await fsp.mkdir(path.join(temporary, name));
        else await fsp.writeFile(path.join(temporary, name), content, "utf8");
      }));
    }
    report.fixture = {
      creationMs: ms(performance.now() - createStarted),
      files: [...expected.values()].filter((item) => !item.directory).length,
      directories: [...expected.values()].filter((item) => item.directory).length,
      fileContentBytes: [...expected.values()].reduce((sum, item) => sum + item.size, 0),
      expectedNamesSha256: sha256([...expected.keys()].sort().join("\n")),
    };
    console.log(`Measuring actual WorkspaceService.listPage across ${entryCount} synthetic entries`);
    const service = new WorkspaceService();
    const measurementStarted = performance.now();
    let previousTick = measurementStarted;
    heartbeat = setInterval(() => {
      const current = performance.now();
      report.heartbeat.samples.push({
        atMs: ms(current - measurementStarted),
        latenessMs: ms(Math.max(0, current - previousTick - heartbeatPeriodMs)),
      });
      previousTick = current;
    }, heartbeatPeriodMs);
    const request = async (phase, offset, repetition) => {
      const started = performance.now();
      const page = await service.listPage(temporary, ".", offset);
      const elapsedMs = performance.now() - started;
      const expectedCount = Math.min(pageSize, Math.max(0, entryCount - offset));
      const expectedNext = offset + pageSize < entryCount ? offset + pageSize : null;
      assert.equal(page.entries.length, expectedCount, `${phase} offset ${offset} entry count`);
      assert.ok(page.entries.length <= pageSize, "The production page size exceeded 128 entries");
      assert.equal(page.nextOffset, expectedNext, `${phase} offset ${offset} next cursor`);
      const names = new Set();
      for (const entry of page.entries) {
        const fixture = expected.get(entry.name);
        assert.ok(fixture, `Unexpected directory entry ${entry.name}`);
        assert.equal(entry.path, path.join(temporary, entry.name));
        assert.equal(entry.relativePath, entry.name);
        assert.equal(entry.directory, fixture.directory);
        assert.equal(entry.size, fixture.size);
        assert.ok(!names.has(entry.name), "Duplicate within one response");
        names.add(entry.name);
      }
      requests.push({
        phase, repetition, offset,
        startedAtMs: ms(started - measurementStarted),
        elapsedMs: ms(elapsedMs),
        entryCount: page.entries.length,
        nextOffset: page.nextOffset,
        serializedBytes: Buffer.byteLength(JSON.stringify(page)),
        firstName: page.entries[0]?.name || null,
        lastName: page.entries.at(-1)?.name || null,
      });
      return page;
    };
    const finalOffset = Math.floor((entryCount - 1) / pageSize) * pageSize;
    const middleOffset = Math.floor(finalOffset / pageSize / 2) * pageSize;
    for (let repetition = 0; repetition < positionRepetitions; repetition++) {
      for (const [phase, offset] of [["first", 0], ["middle", middleOffset], ["last", finalOffset]])
        await request(phase, offset, repetition);
    }
    for (let repetition = 0; repetition < traversalRepetitions; repetition++) {
      const seen = new Set();
      let offset = 0;
      let pages = 0;
      const started = performance.now();
      for (;;) {
        const page = await request("traversal", offset, repetition);
        pages += 1;
        for (const entry of page.entries) {
          assert.ok(!seen.has(entry.path), `Duplicate across pages: ${entry.name}`);
          seen.add(entry.path);
        }
        if (page.nextOffset === null) break;
        assert.ok(page.nextOffset > offset, "Pagination cursor did not advance");
        offset = page.nextOffset;
        assert.ok(pages <= Math.ceil(entryCount / pageSize), "Pagination exceeded the exact expected page count");
      }
      assert.equal(seen.size, entryCount);
      const names = [...seen].map((item) => path.basename(item)).sort();
      assert.deepEqual(names, [...expected.keys()].sort());
      const actualNamesSha256 = sha256(names.join("\n"));
      assert.equal(actualNamesSha256, report.fixture.expectedNamesSha256);
      report.traversals.push({ repetition, pages, uniqueEntries: seen.size, duplicates: 0, missing: 0, actualNamesSha256, wallMs: ms(performance.now() - started) });
    }
    const emptyDirectory = [...expected].find(([, item]) => item.directory)[0];
    assert.deepEqual(await service.listPage(temporary, emptyDirectory), { entries: [], nextOffset: null });
    assert.deepEqual(await service.listPage(temporary, ".", entryCount), { entries: [], nextOffset: null });
    report.emptyAndExhaustedDirectories = "Both returned zero entries and null nextOffset";
    await sleep(heartbeatPeriodMs + 4);
    clearInterval(heartbeat);
    heartbeat = undefined;
    assert.ok(report.heartbeat.samples.length > 0);
    report.measurementMs = ms(performance.now() - measurementStarted);
    report.responseTime = Object.fromEntries(["first", "middle", "last", "traversal", "all"].map((phase) => [
      phase,
      distribution(requests.filter((sample) => phase === "all" || sample.phase === phase).map((sample) => sample.elapsedMs)),
    ]));
    report.heartbeat.lateness = distribution(report.heartbeat.samples.map((sample) => sample.latenessMs));
    report.maxSerializedResponseBytes = Math.max(...requests.map((sample) => sample.serializedBytes));
    report.memoryAtEnd = process.memoryUsage();
    report.functionalPassed = true;
  } catch (cause) {
    report.error = errorText(cause);
    process.exitCode = 1;
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    try {
      const absolute = fs.realpathSync(temporary);
      assert.equal(path.dirname(absolute), temporaryParent, "Cleanup target left the temporary parent");
      assert.match(path.basename(absolute), /^msh-v1391-file-tree-perf-[A-Za-z0-9]+$/, "Cleanup target is not an owned benchmark directory");
      await fsp.rm(absolute, { recursive: true, maxRetries: 3, retryDelay: 100 });
      report.cleaned = !fs.existsSync(absolute);
    } catch (cause) {
      report.cleaned = false;
      report.cleanupError = errorText(cause);
      process.exitCode = 1;
    }
    report.finishedAt = new Date().toISOString();
    await fsp.mkdir(path.dirname(receipt), { recursive: true });
    await fsp.writeFile(receipt, JSON.stringify(report, null, 2));
    console.log(`Evidence ${receipt}`);
    console.log(JSON.stringify({ functionalPassed: report.functionalPassed, cleaned: report.cleaned, responseTime: report.responseTime, heartbeatLateness: report.heartbeat.lateness, error: report.error, cleanupError: report.cleanupError }, null, 2));
  }
}

main().catch((cause) => { console.error(errorText(cause)); process.exitCode = 1; });
