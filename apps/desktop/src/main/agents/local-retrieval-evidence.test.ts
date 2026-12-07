import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TENCENT_MEMORY_DIRECTORY } from "./project-memory-config";
import { ProjectMemoryService } from "./project-memory-service";
import { TencentMemoryService } from "./tencent-memory-service";

const QUERY_COUNT = 100;
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

interface RetrievalLabel {
  query: string;
  id: string;
}

function labels(): RetrievalLabel[] {
  return Array.from({ length: QUERY_COUNT }, (_, index) => {
    const suffix = index.toString().padStart(3, "0");
    return {
      query: `ledgerneedle${suffix}`,
      id: `m_case_${suffix}`,
    };
  });
}

function metrics(
  service: "native" | "tencentdb",
  results: Array<{ query: string; ranked: Array<{ id: string }>; expected: string }>,
) {
  let hits = 0;
  let reciprocalRank = 0;
  for (const result of results) {
    const rank = result.ranked.slice(0, 10).findIndex((item) => item.id === result.expected);
    if (rank >= 0) {
      hits++;
      reciprocalRank += 1 / (rank + 1);
    }
  }
  return {
    service,
    queries: results.length,
    recallAt10: hits / results.length,
    mrrAt10: reciprocalRank / results.length,
  };
}

async function rootFixture(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

describe("deterministic local memory retrieval evidence", () => {
  it("measures Recall@10 and MRR@10 over 100 labeled native and TencentDB queries", async () => {
    const labeled = labels();
    const nativeRoot = await rootFixture("mingshen-native-retrieval-");
    const native = new ProjectMemoryService();
    const nativeIds: string[] = [];
    for (const [index, label] of labeled.entries()) {
      nativeIds.push(
        await native.add(
          nativeRoot,
          "memory",
          `Deterministic retrieval probe ${label.query} records durable architecture decision ${index}.`,
          "evidence",
        ),
      );
    }

    const tencentRoot = await rootFixture("mingshen-tencent-retrieval-");
    const tencentDirectory = join(tencentRoot, TENCENT_MEMORY_DIRECTORY);
    await mkdir(tencentDirectory, { recursive: true });
    const timestamp = "2026-12-05T00:00:00.000Z";
    await writeFile(
      join(tencentDirectory, "records.jsonl"),
      `${labeled
        .map((label, index) =>
          JSON.stringify({
            id: label.id,
            content: `Deterministic retrieval probe ${label.query} records durable architecture decision ${index}.`,
            type: "episodic",
            priority: 80,
            scene_name: "Local retrieval evidence",
            source_message_ids: [`fixture-${index}`],
            metadata: {},
            timestamps: [timestamp],
            createdAt: timestamp,
            updatedAt: timestamp,
            version: 0,
          }),
        )
        .join("\n")}\n`,
      "utf8",
    );
    const tencent = new TencentMemoryService();

    const nativeResults = [];
    const tencentResults = [];
    for (const [index, label] of labeled.entries()) {
      nativeResults.push({
        query: label.query,
        ranked: await native.search(nativeRoot, label.query),
        expected: nativeIds[index] ?? "",
      });
      tencentResults.push({
        query: label.query,
        ranked: await tencent.search(tencentRoot, label.query),
        expected: label.id,
      });
    }

    const nativeMetric = metrics("native", nativeResults);
    const tencentMetric = metrics("tencentdb", tencentResults);
    console.info(JSON.stringify({ retrievalEvidence: [nativeMetric, tencentMetric] }));
    expect(nativeMetric).toMatchObject({
      queries: QUERY_COUNT,
      recallAt10: 1,
      mrrAt10: 1,
    });
    expect(tencentMetric).toMatchObject({
      queries: QUERY_COUNT,
      recallAt10: 1,
      mrrAt10: 1,
    });
  }, 60_000);
});
