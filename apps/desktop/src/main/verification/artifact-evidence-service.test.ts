import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AcceptanceCriterionInput,
  GoalAggregate,
  GoalCreateInput,
  GoalJsonObject,
} from "../../shared/goal";
import type { OfficeDeliveryReceipt } from "../../shared/office-delivery";
import {
  CompletionDecisionService,
  SqliteCompletionDecisionStore,
} from "../completion/completion-decision-service";
import type { OfficeDeliveryService } from "../documents/office-delivery-service";
import { GoalService, MemoryGoalStore } from "../goals/goal-service";
import { SqliteGoalStore } from "../goals/sqlite-goal-store";
import {
  type RunSettlementEffectObserver,
  RunSettlementService,
} from "../settlement/run-settlement-service";
import { SqliteRunSettlementStore } from "../settlement/sqlite-run-settlement-store";
import { openDatabase } from "../storage/database";
import {
  ArtifactEvidenceService,
  finalArtifactRevisionSettingKey,
  persistFinalArtifactRevision,
  readPersistedFinalArtifactRevision,
  SqliteArtifactEvidenceStore,
} from "./artifact-evidence-service";

const NOW = "2026-12-05T12:00:00.000Z";
const RUN_ID = "run-artifact-evidence";
const SESSION_ID = "session-artifact-evidence";
const roots: string[] = [];
const databases = new Set<ReturnType<typeof openDatabase>>();
const settledEffects: RunSettlementEffectObserver = {
  observe: (_runId, domain) => ({
    state: "settled",
    refs: [`fixture:${domain}`],
  }),
};

function officeReceipt(overrides: Partial<OfficeDeliveryReceipt> = {}): OfficeDeliveryReceipt {
  return {
    id: "delivery-1",
    sessionId: SESSION_ID,
    runId: RUN_ID,
    fileName: "report.docx",
    format: "DOCX",
    size: 42,
    sha256: "b".repeat(64),
    source: null,
    status: "verified",
    stages: {
      package: "verified",
      structure: "verified",
      content: "verified",
      formula: "not_requested",
      recalculation: "not_requested",
      render: "verified",
      visual: "verified",
    },
    engine: "source_pdf",
    structuralSummary: "One page.",
    formulaCoverage: null,
    issues: [],
    unverified: [],
    repairSuggestions: [],
    visual: {
      totalPages: 1,
      inspectedPages: 1,
      complete: true,
      batchCount: 1,
      pageNumbers: [1],
      modelId: "vision-model",
    },
    evidence: {
      pdfSha256: "c".repeat(64),
      pdfBytes: 100,
      cachedUntil: null,
    },
    checkedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    revision: 3,
    ...overrides,
  };
}

async function fixture(
  criteria?: AcceptanceCriterionInput[],
  office = officeReceipt(),
  legacySpecOverrides: Record<number, GoalJsonObject> = {},
) {
  const root = await mkdtemp(join(tmpdir(), "mingshen-artifact-evidence-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  await mkdir(join(workspace, "dist"), { recursive: true });
  const content = "verified artifact\n";
  await writeFile(join(workspace, "dist", "result.txt"), content, "utf8");
  const database = openDatabase(join(root, "evidence.db"));
  databases.add(database);
  database
    .prepare(
      `insert into sessions (
         id, title, permission_mode, created_at, updated_at, last_opened_at
       ) values (?, ?, 'request_approval', ?, ?, ?)`,
    )
    .run(SESSION_ID, "artifact evidence", NOW, NOW, NOW);
  database
    .prepare(
      `insert into runtime_runs(id, session_id, status, source, created_at, updated_at)
       values (?, ?, 'completed', 'chat', ?, ?)`,
    )
    .run(RUN_ID, SESSION_ID, NOW, NOW);
  const settlements = new RunSettlementService(
    new SqliteRunSettlementStore(database),
    () => new Date(NOW),
    settledEffects,
  );
  settlements.begin({ runId: RUN_ID, sessionId: SESSION_ID, intendedTerminalStatus: "completed" });
  settlements.advanceThrough(RUN_ID, "queue_settled", {
    intendedTerminalStatus: "completed",
  });
  const store = new SqliteGoalStore(database);
  const goals = new GoalService(store, {
    clock: () => new Date(NOW),
  });
  const input: GoalCreateInput = {
    sessionId: SESSION_ID,
    objective: "Deliver a verified artifact.",
    constraints: [],
    acceptanceCriteria: criteria ?? [
      {
        statement: "The artifact exists.",
        verifierKind: "artifact_exists",
        specJson: { path: "dist/result.txt" },
        mandatory: true,
      },
      {
        statement: "The artifact hash matches.",
        verifierKind: "artifact_hash",
        specJson: {
          path: "dist/result.txt",
          sha256: createHash("sha256").update(content, "utf8").digest("hex"),
        },
        mandatory: true,
      },
      {
        statement: "The artifact content matches.",
        verifierKind: "artifact_content",
        specJson: { path: "dist/result.txt", expected: content },
        mandatory: true,
      },
      {
        statement: "The Office delivery receipt is verified.",
        verifierKind: "office_receipt",
        specJson: { deliveryId: office.id },
        mandatory: true,
      },
      {
        statement: "The first rendered page is verified.",
        verifierKind: "visual_render",
        specJson: { deliveryId: office.id, page: 1 },
        mandatory: true,
      },
    ],
    budget: {},
  };
  let goal: GoalAggregate;
  if (Object.keys(legacySpecOverrides).length) {
    // Insert a pre-existing contract before linking, without updating immutable rows.
    const legacy = new GoalService(new MemoryGoalStore(), {
      clock: () => new Date(NOW),
    }).createUserGoal(input);
    for (const [index, spec] of Object.entries(legacySpecOverrides)) {
      const criterion = legacy.acceptanceCriteria[Number(index)];
      if (!criterion) throw new Error(`Missing legacy fixture criterion ${index}.`);
      criterion.specJson = spec;
    }
    expect(store.save(legacy, null)).toBe(true);
    goal = goals.get(legacy.goal.id);
  } else goal = goals.createUserGoal(input);
  goals.linkRun({
    goalId: goal.goal.id,
    runtimeRunId: RUN_ID,
    relation: "primary",
  });
  const get = vi.fn(async (deliveryId: string) => {
    if (deliveryId !== office.id) throw new Error("not found");
    return office;
  });
  const list = vi.fn(async () => [office]);
  const officeDelivery = { get, list } as unknown as Pick<OfficeDeliveryService, "get" | "list">;
  const service = new ArtifactEvidenceService(
    new SqliteArtifactEvidenceStore(database),
    officeDelivery,
  );
  return {
    root,
    workspace,
    database,
    goals,
    goal,
    office,
    officeDelivery,
    service,
    close() {
      if (databases.delete(database)) database.close();
    },
  };
}

afterEach(async () => {
  for (const database of databases) {
    try {
      database.close();
    } catch {
      // A test may have already closed the database through its fixture.
    }
  }
  databases.clear();
  while (roots.length) {
    const root = roots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("ArtifactEvidenceService", () => {
  it("persists all five artifact verifiers and feeds a delivered completion decision", async () => {
    const f = await fixture();
    try {
      const artifactRevision = "a".repeat(64);
      const results = await f.service.produce({
        sessionId: SESSION_ID,
        runId: RUN_ID,
        workspacePath: f.workspace,
        artifactRevision,
      });
      expect(results).toHaveLength(5);
      expect(results.map((result) => result.verifierKind)).toEqual([
        "artifact_exists",
        "artifact_hash",
        "artifact_content",
        "office_receipt",
        "visual_render",
      ]);
      expect(results.every((result) => result.verdict === "passed")).toBe(true);

      const evidence = f.database
        .prepare(
          `select source_kind, source_ref, artifact_revision, verdict
           from evidence_links where runtime_run_id = ? order by criterion_id`,
        )
        .all(RUN_ID) as Array<{
        source_kind: string;
        source_ref: string;
        artifact_revision: string;
        verdict: string;
      }>;
      expect(evidence).toHaveLength(5);
      expect(evidence.filter((row) => row.source_kind === "eval")).toHaveLength(3);
      expect(evidence.filter((row) => row.source_kind === "office_receipt")).toHaveLength(2);
      expect(evidence.every((row) => row.artifact_revision === artifactRevision)).toBe(true);
      expect(evidence.every((row) => row.verdict === "passed")).toBe(true);

      const decisions = new CompletionDecisionService(
        new SqliteCompletionDecisionStore(f.database),
      );
      const decision = decisions.decide({
        runtimeRunId: RUN_ID,
        artifactRevision,
      });
      expect(decision).toMatchObject({
        deliveryStatus: "delivered",
        reasonCode: "VERIFIED",
        artifactRevision,
      });
      expect(decision.evidenceSnapshot.criteria).toHaveLength(5);
      expect(decision.evidenceSnapshot.criteria.every((criterion) => criterion.covered)).toBe(true);
    } finally {
      f.close();
    }
  });

  it("persists failed and blocked evidence instead of returning diagnostics only", async () => {
    const staleOffice = officeReceipt({ status: "stale" });
    const f = await fixture(
      [
        {
          statement: "The missing artifact exists.",
          verifierKind: "artifact_exists",
          specJson: { path: "dist/missing.txt" },
          mandatory: true,
        },
        {
          statement: "The unsafe path is rejected.",
          verifierKind: "artifact_exists",
          specJson: { path: "dist/safe.txt" },
          mandatory: true,
        },
        {
          statement: "The stale Office receipt blocks delivery.",
          verifierKind: "office_receipt",
          specJson: { deliveryId: staleOffice.id },
          mandatory: true,
        },
      ],
      staleOffice,
      { 1: { path: "../outside.txt" } },
    );
    try {
      const results = await f.service.produce({
        sessionId: SESSION_ID,
        runId: RUN_ID,
        workspacePath: f.workspace,
        artifactRevision: "d".repeat(64),
      });
      expect(results.map((result) => result.verdict)).toEqual(["failed", "blocked", "blocked"]);
      const persisted = f.database
        .prepare(
          `select verdict, summary from evidence_links
           where runtime_run_id = ? order by criterion_id`,
        )
        .all(RUN_ID) as Array<{ verdict: string; summary: string }>;
      expect(persisted).toHaveLength(3);
      expect(persisted.some((row) => row.verdict === "failed")).toBe(true);
      expect(persisted.some((row) => row.verdict === "blocked")).toBe(true);
      expect(persisted.every((row) => row.summary.length > 0)).toBe(true);
    } finally {
      f.close();
    }
  });

  it("persists the final artifact revision for startup recovery", async () => {
    const f = await fixture();
    try {
      const revision = "e".repeat(64);
      expect(readPersistedFinalArtifactRevision(f.database, RUN_ID)).toBeNull();
      persistFinalArtifactRevision(f.database, RUN_ID, revision, new Date(NOW));
      expect(readPersistedFinalArtifactRevision(f.database, RUN_ID)).toBe(revision);
      expect(finalArtifactRevisionSettingKey(RUN_ID)).toBe(
        `runtime.finalArtifactRevision.${RUN_ID}`,
      );
    } finally {
      f.close();
    }
  });

  it("accepts an explicitly bound Office page and rejects unsupported visual selectors", async () => {
    const office = officeReceipt();
    const f = await fixture(
      [
        {
          statement: "The first Office page has complete visual evidence.",
          verifierKind: "visual_render",
          specJson: { deliveryId: office.id, page: 1 },
          mandatory: true,
        },
      ],
      office,
    );
    try {
      const results = await f.service.produce({
        sessionId: SESSION_ID,
        runId: RUN_ID,
        workspacePath: f.workspace,
        artifactRevision: "f".repeat(64),
      });
      expect(results).toEqual([
        expect.objectContaining({
          verifierKind: "visual_render",
          verdict: "passed",
          sourceRef: expect.stringContaining(`office-receipt:${office.id}:page:1`),
        }),
      ]);
    } finally {
      f.close();
    }

    const unsupported = await fixture(
      [
        {
          statement: "A generic HTML screenshot is not Office evidence.",
          verifierKind: "visual_render",
          specJson: { deliveryId: office.id, page: 1 },
          mandatory: true,
        },
      ],
      office,
      { 0: { deliveryId: office.id, page: 1, url: "https://example.test" } },
    );
    try {
      const [result] = await unsupported.service.produce({
        sessionId: SESSION_ID,
        runId: RUN_ID,
        workspacePath: unsupported.workspace,
        artifactRevision: "f".repeat(64),
      });
      expect(result).toMatchObject({
        verifierKind: "visual_render",
        verdict: "blocked",
      });
      expect(result?.summary).toContain("unsupported fields: url");
    } finally {
      unsupported.close();
    }
  });

  it("requires unambiguous and internally complete Office page coverage", async () => {
    const office = officeReceipt();
    const ambiguous = await fixture(
      [
        {
          statement: "The first Office page is visually verified.",
          verifierKind: "visual_render",
          specJson: { deliveryId: office.id, page: 1 },
          mandatory: true,
        },
      ],
      office,
      { 0: { page: 1 } },
    );
    try {
      vi.mocked(ambiguous.officeDelivery.list).mockResolvedValueOnce([
        office,
        officeReceipt({ id: "delivery-2", revision: 4 }),
      ]);
      const [result] = await ambiguous.service.produce({
        sessionId: SESSION_ID,
        runId: RUN_ID,
        workspacePath: ambiguous.workspace,
        artifactRevision: "1".repeat(64),
      });
      expect(result).toMatchObject({ verifierKind: "visual_render", verdict: "blocked" });
      expect(result?.summary).toContain("ambiguous");
    } finally {
      ambiguous.close();
    }

    const malformed = officeReceipt({
      visual: {
        ...officeReceipt().visual,
        inspectedPages: 0,
      },
    });
    const incomplete = await fixture(
      [
        {
          statement: "The Office page has complete visual evidence.",
          verifierKind: "visual_render",
          specJson: { deliveryId: malformed.id, page: 1 },
          mandatory: true,
        },
      ],
      malformed,
    );
    try {
      const [result] = await incomplete.service.produce({
        sessionId: SESSION_ID,
        runId: RUN_ID,
        workspacePath: incomplete.workspace,
        artifactRevision: "2".repeat(64),
      });
      expect(result).toMatchObject({ verifierKind: "visual_render", verdict: "failed" });
      expect(result?.summary).toContain("does not cover every page");
    } finally {
      incomplete.close();
    }
  });
});
