import { createHash, randomUUID } from "node:crypto";
import { lstat, open } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import {
  type AcceptanceCriterion,
  canonicalAcceptanceContract,
  canonicalGoalJson,
  type GoalAcceptanceVerifierKind,
  type GoalJsonObject,
} from "../../shared/goal";
import type { OfficeDeliveryReceipt } from "../../shared/office-delivery";
import type { OfficeDeliveryService } from "../documents/office-delivery-service";
import type { WorkspaceChangeSnapshot } from "../workspace/change-tracker";
import { safeFilePath } from "../workspace/safe-file-path";

const SUPPORTED_ARTIFACT_VERIFIERS = new Set<GoalAcceptanceVerifierKind>([
  "artifact_exists",
  "artifact_hash",
  "artifact_content",
  "office_receipt",
  "visual_render",
]);
const SHA_256_PATTERN = /^[a-f0-9]{64}$/i;
const MAX_RUN_ID_CHARS = 160;
const MAX_ARTIFACT_REVISION_CHARS = 512;
const MAX_ARTIFACT_PATH_CHARS = 4_096;
const MAX_EXPECTED_CONTENT_CHARS = 16_384;
const MAX_CONTENT_BYTES = 8 * 1024 * 1024;
const MAX_HASH_BYTES = 512 * 1024 * 1024;
const MAX_SUMMARY_CHARS = 32_768;
const MAX_OFFICE_DELIVERY_LIST = 100;
const VISUAL_RENDER_SPEC_KEYS = new Set(["deliveryId", "page"]);

export const FINAL_ARTIFACT_REVISION_SETTING_PREFIX = "runtime.finalArtifactRevision.";

type ArtifactEvidenceVerdict = "passed" | "failed" | "blocked" | "not_covered" | "unknown";

interface ImmutableEvidenceContext {
  goalId: string;
  sessionId: string;
  runId: string;
  goalRevision: number;
  acceptanceContractSha256: string;
  criteria: AcceptanceCriterion[];
}

interface ArtifactEvidenceRecord {
  goalId: string;
  criterionId: string;
  criterionRevision: number;
  sessionId: string;
  runId: string;
  goalRevision: number;
  acceptanceContractSha256: string;
  sourceKind: "eval" | "office_receipt";
  sourceRef: string;
  artifactRevision: string | null;
  verdict: ArtifactEvidenceVerdict;
  summary: string;
}

export interface ArtifactEvidenceStore {
  readContext(input: { sessionId: string; runId: string }): ImmutableEvidenceContext | null;
  persist(records: readonly ArtifactEvidenceRecord[]): void;
  recordFinalArtifactRevision(runId: string, revision: string | null, recordedAt: Date): void;
}

export interface ArtifactEvidenceResult {
  criterionId: string;
  criterionRevision: number;
  verifierKind: GoalAcceptanceVerifierKind;
  sourceKind: "eval" | "office_receipt";
  sourceRef: string;
  verdict: ArtifactEvidenceVerdict;
  summary: string;
}

export interface ProduceArtifactEvidenceInput {
  sessionId: string;
  runId: string;
  workspacePath: string;
  artifactRevision: string | null;
  signal?: AbortSignal;
}

type OfficeDeliveryReader = Pick<OfficeDeliveryService, "get" | "list">;

interface EvidenceEvaluation {
  verdict: ArtifactEvidenceVerdict;
  summary: string;
  sourceRef: string;
}

class EvidenceEvaluationError extends Error {
  constructor(
    readonly verdict: Exclude<ArtifactEvidenceVerdict, "passed" | "not_covered">,
    message: string,
  ) {
    super(message);
    this.name = "EvidenceEvaluationError";
  }
}

function boundedText(value: string, maximum = MAX_SUMMARY_CHARS): string {
  return value.length <= maximum ? value : `${value.slice(0, maximum - 3)}...`;
}

function stableDigest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function assertRunId(runId: string): string {
  if (
    typeof runId !== "string" ||
    runId.length === 0 ||
    runId.length > MAX_RUN_ID_CHARS ||
    runId.includes("\u0000")
  )
    throw new Error("A valid runtime run ID is required.");
  return runId;
}

export function finalArtifactRevisionSettingKey(runId: string): string {
  return `${FINAL_ARTIFACT_REVISION_SETTING_PREFIX}${assertRunId(runId)}`;
}

export function persistFinalArtifactRevision(
  database: DatabaseSync,
  runId: string,
  revision: string | null,
  recordedAt = new Date(),
): void {
  if (
    revision !== null &&
    (typeof revision !== "string" ||
      revision.length === 0 ||
      revision.length > MAX_ARTIFACT_REVISION_CHARS ||
      revision.includes("\u0000"))
  )
    throw new Error("The final artifact revision is invalid.");
  const timestamp = recordedAt.toISOString();
  database
    .prepare(
      `insert into app_settings(key, value_json, updated_at)
       values (?, ?, ?)
       on conflict(key) do update set value_json = excluded.value_json,
         updated_at = excluded.updated_at`,
    )
    .run(
      finalArtifactRevisionSettingKey(runId),
      JSON.stringify({ schemaVersion: 1, revision, recordedAt: timestamp }),
      timestamp,
    );
}

export function readPersistedFinalArtifactRevision(
  database: DatabaseSync,
  runId: string,
): string | null {
  const row = database
    .prepare("select value_json from app_settings where key = ?")
    .get(finalArtifactRevisionSettingKey(runId)) as { value_json?: unknown } | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(String(row.value_json)) as {
      schemaVersion?: unknown;
      revision?: unknown;
    };
    if (parsed.schemaVersion !== 1) return null;
    if (parsed.revision === null) return null;
    return typeof parsed.revision === "string" && parsed.revision
      ? parsed.revision.slice(0, MAX_ARTIFACT_REVISION_CHARS)
      : null;
  } catch {
    return null;
  }
}

export function workspaceArtifactRevision(
  snapshot: WorkspaceChangeSnapshot | undefined,
): string | null {
  if (!snapshot?.complete || !snapshot.pathsComplete) return null;
  return createHash("sha256")
    .update(
      JSON.stringify(
        [...snapshot.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([path, change]) => [path, change.status, change.fingerprint ?? null]),
      ),
    )
    .digest("hex");
}

export function finalArtifactRevisionForRun(
  snapshot: WorkspaceChangeSnapshot | undefined,
  runId: string,
): string {
  return workspaceArtifactRevision(snapshot) ?? `unavailable:${assertRunId(runId)}`;
}

function parseCriteria(contractJson: string, goalId: string): AcceptanceCriterion[] {
  const parsed = JSON.parse(contractJson) as {
    goalId?: unknown;
    acceptanceCriteria?: unknown;
  };
  if (parsed.goalId !== goalId || !Array.isArray(parsed.acceptanceCriteria))
    throw new Error("The frozen acceptance contract identity is invalid.");
  const criteria: AcceptanceCriterion[] = [];
  for (const [ordinal, raw] of parsed.acceptanceCriteria.entries()) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new Error("The frozen acceptance contract contains an invalid criterion.");
    const row = raw as Record<string, unknown>;
    if (
      typeof row.id !== "string" ||
      !row.id ||
      typeof row.statement !== "string" ||
      !row.statement ||
      typeof row.verifierKind !== "string" ||
      !row.specJson ||
      typeof row.specJson !== "object" ||
      Array.isArray(row.specJson) ||
      typeof row.mandatory !== "boolean" ||
      !Number.isSafeInteger(row.revision) ||
      Number(row.revision) < 1
    )
      throw new Error("The frozen acceptance contract contains an invalid criterion.");
    criteria.push({
      id: row.id,
      goalId,
      statement: row.statement,
      verifierKind: row.verifierKind as GoalAcceptanceVerifierKind,
      specJson: structuredClone(row.specJson) as GoalJsonObject,
      mandatory: row.mandatory,
      ordinal:
        Number.isSafeInteger(row.ordinal) && Number(row.ordinal) >= 0
          ? Number(row.ordinal)
          : ordinal,
      revision: Number(row.revision),
    });
  }
  return criteria.sort((left, right) => left.ordinal - right.ordinal);
}

export class SqliteArtifactEvidenceStore implements ArtifactEvidenceStore {
  constructor(private readonly database: DatabaseSync) {}

  recordFinalArtifactRevision(runId: string, revision: string | null, recordedAt: Date): void {
    persistFinalArtifactRevision(this.database, runId, revision, recordedAt);
  }

  readContext(input: { sessionId: string; runId: string }): ImmutableEvidenceContext | null {
    const row = this.database
      .prepare(
        `select links.goal_id, links.goal_revision,
                links.acceptance_contract_sha256,
                runs.session_id as runtime_session_id,
                frozen.contract_json
         from goal_run_links links
         join runtime_runs runs on runs.id = links.runtime_run_id
         join acceptance_contracts frozen
           on frozen.goal_id = links.goal_id
          and frozen.goal_revision = links.goal_revision
         where links.runtime_run_id = ?`,
      )
      .get(assertRunId(input.runId)) as
      | {
          goal_id: string;
          goal_revision: number;
          acceptance_contract_sha256: string;
          runtime_session_id: string;
          contract_json: string;
        }
      | undefined;
    if (!row || row.runtime_session_id !== input.sessionId) return null;
    const criteria = parseCriteria(row.contract_json, row.goal_id);
    const canonical = canonicalAcceptanceContract(row.goal_id, Number(row.goal_revision), criteria);
    if (
      stableDigest(canonical) !== row.acceptance_contract_sha256 ||
      canonical !== row.contract_json
    )
      throw new Error("The frozen acceptance contract digest is invalid.");
    return {
      goalId: row.goal_id,
      sessionId: input.sessionId,
      runId: input.runId,
      goalRevision: Number(row.goal_revision),
      acceptanceContractSha256: row.acceptance_contract_sha256,
      criteria,
    };
  }

  persist(records: readonly ArtifactEvidenceRecord[]): void {
    if (!records.length) return;
    this.database.exec("begin immediate");
    try {
      for (const record of records) {
        const existing = this.database
          .prepare(
            `select criterion_revision, goal_revision,
                    acceptance_contract_sha256, artifact_revision, verdict, summary
             from evidence_links
             where goal_id = ? and criterion_id = ? and runtime_run_id = ?
               and source_kind = ? and source_ref = ?`,
          )
          .get(
            record.goalId,
            record.criterionId,
            record.runId,
            record.sourceKind,
            record.sourceRef,
          ) as
          | {
              criterion_revision: number;
              goal_revision: number;
              acceptance_contract_sha256: string;
              artifact_revision: string | null;
              verdict: string;
              summary: string;
            }
          | undefined;
        if (existing) {
          if (
            Number(existing.criterion_revision) !== record.criterionRevision ||
            Number(existing.goal_revision) !== record.goalRevision ||
            existing.acceptance_contract_sha256 !== record.acceptanceContractSha256 ||
            existing.artifact_revision !== record.artifactRevision ||
            existing.verdict !== record.verdict ||
            existing.summary !== record.summary
          )
            throw new Error("Existing artifact evidence conflicts with the new evaluation.");
          continue;
        }
        this.database
          .prepare(
            `insert into evidence_links (
               id, goal_id, criterion_id, criterion_revision, runtime_run_id,
               goal_revision, acceptance_contract_sha256, source_kind, source_ref,
               artifact_revision, verdict, summary, created_at
             ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            record.goalId,
            record.criterionId,
            record.criterionRevision,
            record.runId,
            record.goalRevision,
            record.acceptanceContractSha256,
            record.sourceKind,
            record.sourceRef,
            record.artifactRevision,
            record.verdict,
            record.summary,
            new Date().toISOString(),
          );
      }
      this.database.exec("commit");
    } catch (error) {
      try {
        this.database.exec("rollback");
      } catch {
        // Preserve the original write failure.
      }
      throw error;
    }
  }
}

function specText(spec: GoalJsonObject, field: string, maximum: number): string {
  const value = spec[field];
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maximum ||
    value.includes("\u0000")
  )
    throw new EvidenceEvaluationError("blocked", `${field} is missing or invalid.`);
  return value;
}

function sourceReference(
  verifierKind: GoalAcceptanceVerifierKind,
  spec: GoalJsonObject,
  artifactRevision: string | null,
): string {
  const specification = stableDigest(`${verifierKind}\u0000${canonicalGoalJson(spec)}`);
  return `artifact-eval:${specification}:${artifactRevision ?? "unstable"}`;
}

async function openArtifactFile(
  workspacePath: string,
  relativePath: string,
  maximumBytes: number,
): Promise<Awaited<ReturnType<typeof open>>> {
  let target: string;
  try {
    target = await safeFilePath(workspacePath, relativePath);
  } catch (error) {
    throw new EvidenceEvaluationError(
      "blocked",
      `Artifact path was rejected: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(target, "r");
    const metadata = await handle.stat();
    if (!metadata.isFile())
      throw new EvidenceEvaluationError("failed", `${relativePath} is not a regular file.`);
    if (metadata.size > maximumBytes)
      throw new EvidenceEvaluationError(
        "blocked",
        `${relativePath} exceeds the ${maximumBytes}-byte verification limit.`,
      );
    return handle;
  } catch (error) {
    await handle?.close().catch(() => undefined);
    if (error instanceof EvidenceEvaluationError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new EvidenceEvaluationError("failed", `${relativePath} does not exist.`);
    if ((error as NodeJS.ErrnoException).code === "EACCES")
      throw new EvidenceEvaluationError("blocked", `${relativePath} is not readable.`);
    throw new EvidenceEvaluationError(
      "unknown",
      `Unable to open ${relativePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function fileBytes(
  workspacePath: string,
  relativePath: string,
  maximumBytes: number,
): Promise<Buffer> {
  const handle = await openArtifactFile(workspacePath, relativePath, maximumBytes);
  try {
    return await handle.readFile();
  } catch (error) {
    throw new EvidenceEvaluationError(
      "unknown",
      `Unable to read ${relativePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function artifactExists(workspacePath: string, spec: GoalJsonObject): Promise<string> {
  const relativePath = specText(spec, "path", MAX_ARTIFACT_PATH_CHARS);
  let target: string;
  try {
    target = await safeFilePath(workspacePath, relativePath);
  } catch (error) {
    throw new EvidenceEvaluationError(
      "blocked",
      `Artifact path was rejected: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    const metadata = await lstat(target);
    if (!metadata.isFile() || metadata.isSymbolicLink())
      throw new EvidenceEvaluationError("failed", `${relativePath} is not a regular file.`);
    return `Artifact exists: ${relativePath}; bytes=${metadata.size}.`;
  } catch (error) {
    if (error instanceof EvidenceEvaluationError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new EvidenceEvaluationError("failed", `${relativePath} does not exist.`);
    if ((error as NodeJS.ErrnoException).code === "EACCES")
      throw new EvidenceEvaluationError("blocked", `${relativePath} is not readable.`);
    throw new EvidenceEvaluationError(
      "unknown",
      `Unable to inspect ${relativePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function artifactHash(workspacePath: string, spec: GoalJsonObject): Promise<string> {
  const relativePath = specText(spec, "path", MAX_ARTIFACT_PATH_CHARS);
  const expected = specText(spec, "sha256", 128);
  if (!SHA_256_PATTERN.test(expected))
    throw new EvidenceEvaluationError("blocked", "sha256 must be a 64-character digest.");
  const handle = await openArtifactFile(workspacePath, relativePath, MAX_HASH_BYTES);
  const digest = createHash("sha256");
  try {
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
  } catch (error) {
    throw new EvidenceEvaluationError(
      "unknown",
      `Unable to hash ${relativePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    await handle.close().catch(() => undefined);
  }
  const actual = digest.digest("hex");
  if (actual !== expected.toLowerCase())
    throw new EvidenceEvaluationError(
      "failed",
      `Artifact hash mismatch for ${relativePath}; actual=${actual}; expected=${expected.toLowerCase()}.`,
    );
  return `Artifact hash matched: ${relativePath}; sha256=${actual}.`;
}

async function artifactContent(workspacePath: string, spec: GoalJsonObject): Promise<string> {
  const relativePath = specText(spec, "path", MAX_ARTIFACT_PATH_CHARS);
  const expected = specText(spec, "expected", MAX_EXPECTED_CONTENT_CHARS);
  const bytes = await fileBytes(workspacePath, relativePath, MAX_CONTENT_BYTES);
  const actual = bytes.toString("utf8");
  if (actual !== expected)
    throw new EvidenceEvaluationError(
      "failed",
      `Artifact content mismatch for ${relativePath}; exact UTF-8 comparison failed.`,
    );
  return `Artifact content matched exactly: ${relativePath}; utf8Bytes=${bytes.length}.`;
}

function receiptSummary(receipt: OfficeDeliveryReceipt): string {
  return [
    `delivery=${receipt.id}`,
    `status=${receipt.status}`,
    `revision=${receipt.revision}`,
    `sha256=${receipt.sha256}`,
    `stages=${Object.entries(receipt.stages)
      .map(([name, status]) => `${name}:${status}`)
      .join(",")}`,
    `visual=${receipt.visual.inspectedPages}/${receipt.visual.totalPages ?? "unknown"}`,
  ].join("; ");
}

async function currentOfficeReceipt(
  officeDelivery: OfficeDeliveryReader | undefined,
  input: ProduceArtifactEvidenceInput,
  deliveryId: string,
): Promise<OfficeDeliveryReceipt> {
  if (!officeDelivery)
    throw new EvidenceEvaluationError(
      "blocked",
      "Office delivery verification is unavailable in this execution context.",
    );
  let receipt: OfficeDeliveryReceipt;
  try {
    receipt = await officeDelivery.get(deliveryId);
  } catch (error) {
    throw new EvidenceEvaluationError(
      "blocked",
      `Office delivery receipt was not found: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (receipt.sessionId !== input.sessionId)
    throw new EvidenceEvaluationError(
      "failed",
      "Office delivery receipt belongs to a different conversation.",
    );
  if (receipt.runId !== input.runId)
    throw new EvidenceEvaluationError(
      "failed",
      "Office delivery receipt is not bound to the current runtime run.",
    );
  if (receipt.status === "stale")
    throw new EvidenceEvaluationError(
      "blocked",
      "Office delivery receipt is stale; rerun delivery verification.",
    );
  return receipt;
}

async function officeReceiptEvidence(
  officeDelivery: OfficeDeliveryReader | undefined,
  input: ProduceArtifactEvidenceInput,
  spec: GoalJsonObject,
): Promise<EvidenceEvaluation> {
  const deliveryId = specText(spec, "deliveryId", 240);
  const receipt = await currentOfficeReceipt(officeDelivery, input, deliveryId);
  if (receipt.status !== "verified")
    throw new EvidenceEvaluationError(
      "failed",
      `Office delivery is ${receipt.status}, not verified. ${receiptSummary(receipt)}`,
    );
  return {
    verdict: "passed",
    summary: `Office delivery receipt is current and verified. ${receiptSummary(receipt)}`,
    sourceRef: `office-receipt:${receipt.id}:revision:${receipt.revision}`,
  };
}

async function visualRenderEvidence(
  officeDelivery: OfficeDeliveryReader | undefined,
  input: ProduceArtifactEvidenceInput,
  spec: GoalJsonObject,
): Promise<EvidenceEvaluation> {
  const unsupportedFields = Object.keys(spec).filter(
    (field) => !VISUAL_RENDER_SPEC_KEYS.has(field),
  );
  if (unsupportedFields.length)
    throw new EvidenceEvaluationError(
      "blocked",
      `visual_render only supports Office delivery page evidence; unsupported fields: ${unsupportedFields.join(", ")}.`,
    );
  const page = spec.page;
  if (!Number.isSafeInteger(page) || Number(page) < 1 || Number(page) > 10_000)
    throw new EvidenceEvaluationError("blocked", "page must be an integer from 1 to 10000.");
  let deliveryId: string;
  if (Object.hasOwn(spec, "deliveryId")) {
    deliveryId = specText(spec, "deliveryId", 240);
  } else {
    if (!officeDelivery)
      throw new EvidenceEvaluationError(
        "blocked",
        "Office delivery verification is unavailable in this execution context.",
      );
    let receipts: Awaited<ReturnType<OfficeDeliveryReader["list"]>>;
    try {
      receipts = await officeDelivery.list(input.sessionId, MAX_OFFICE_DELIVERY_LIST);
    } catch (error) {
      throw new EvidenceEvaluationError(
        "blocked",
        `Office delivery receipts could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const currentReceipts = receipts.filter(
      (receipt) => receipt.runId === input.runId && receipt.status === "verified",
    );
    const [currentReceipt] = currentReceipts;
    if (!currentReceipt)
      throw new EvidenceEvaluationError(
        "failed",
        "No current verified Office delivery receipt exists for this run.",
      );
    if (currentReceipts.length > 1 || receipts.length >= MAX_OFFICE_DELIVERY_LIST)
      throw new EvidenceEvaluationError(
        "blocked",
        "Office visual evidence is ambiguous; set deliveryId to the intended verified Office delivery.",
      );
    deliveryId = currentReceipt.id;
  }
  const receipt = await currentOfficeReceipt(officeDelivery, input, deliveryId);
  const pageNumber = Number(page);
  const visual = receipt.visual;
  if (
    !Number.isSafeInteger(visual.totalPages) ||
    Number(visual.totalPages) < 1 ||
    !Number.isSafeInteger(visual.inspectedPages) ||
    !Array.isArray(visual.pageNumbers)
  )
    throw new EvidenceEvaluationError(
      "blocked",
      `Office visual receipt ${receipt.id} has malformed page coverage. ${receiptSummary(receipt)}`,
    );
  const totalPages = Number(visual.totalPages);
  if (
    !visual.complete ||
    Number(visual.inspectedPages) !== totalPages ||
    visual.pageNumbers.length !== totalPages
  )
    throw new EvidenceEvaluationError(
      "failed",
      `Office visual receipt ${receipt.id} does not cover every page. ${receiptSummary(receipt)}`,
    );
  const uniquePages = new Set(visual.pageNumbers);
  if (
    uniquePages.size !== totalPages ||
    visual.pageNumbers.some(
      (candidate) =>
        !Number.isSafeInteger(candidate) || Number(candidate) < 1 || Number(candidate) > totalPages,
    )
  )
    throw new EvidenceEvaluationError(
      "blocked",
      `Office visual receipt ${receipt.id} has inconsistent page coverage. ${receiptSummary(receipt)}`,
    );
  if (!uniquePages.has(pageNumber))
    throw new EvidenceEvaluationError(
      "failed",
      `Office visual receipt ${receipt.id} does not cover requested page ${pageNumber}. ${receiptSummary(receipt)}`,
    );
  if (
    receipt.engine === "none" ||
    typeof visual.modelId !== "string" ||
    !visual.modelId.trim() ||
    !receipt.checkedAt ||
    !SHA_256_PATTERN.test(receipt.evidence.pdfSha256 ?? "") ||
    !Number.isSafeInteger(receipt.evidence.pdfBytes) ||
    receipt.evidence.pdfBytes < 1
  )
    throw new EvidenceEvaluationError(
      "blocked",
      `Office visual receipt ${receipt.id} lacks complete renderer, model, or PDF evidence. ${receiptSummary(receipt)}`,
    );
  const pass =
    receipt.status === "verified" &&
    receipt.stages.render === "verified" &&
    receipt.stages.visual === "verified" &&
    visual.complete;
  if (!pass)
    throw new EvidenceEvaluationError(
      "failed",
      `Visual render evidence does not verify page ${pageNumber}. ${receiptSummary(receipt)}`,
    );
  return {
    verdict: "passed",
    summary: `Office delivery page render verified page ${pageNumber}. ${receiptSummary(receipt)}`,
    sourceRef: `office-receipt:${receipt.id}:page:${pageNumber}:revision:${receipt.revision}`,
  };
}

async function evaluateCriterion(
  criterion: AcceptanceCriterion,
  input: ProduceArtifactEvidenceInput,
  officeDelivery: OfficeDeliveryReader | undefined,
): Promise<EvidenceEvaluation> {
  if (!SUPPORTED_ARTIFACT_VERIFIERS.has(criterion.verifierKind))
    return {
      verdict: "not_covered",
      summary: `No artifact evidence producer covers ${criterion.verifierKind}.`,
      sourceRef: sourceReference(
        criterion.verifierKind,
        criterion.specJson,
        input.artifactRevision,
      ),
    };
  if (!input.artifactRevision)
    throw new EvidenceEvaluationError(
      "blocked",
      "Final artifact revision is unavailable; evidence cannot be bound to the completed workspace.",
    );
  try {
    let summary: string;
    let sourceRef = sourceReference(
      criterion.verifierKind,
      criterion.specJson,
      input.artifactRevision,
    );
    switch (criterion.verifierKind) {
      case "artifact_exists":
        summary = await artifactExists(input.workspacePath, criterion.specJson);
        break;
      case "artifact_hash":
        summary = await artifactHash(input.workspacePath, criterion.specJson);
        break;
      case "artifact_content":
        summary = await artifactContent(input.workspacePath, criterion.specJson);
        break;
      case "office_receipt": {
        const result = await officeReceiptEvidence(officeDelivery, input, criterion.specJson);
        summary = result.summary;
        sourceRef = result.sourceRef;
        break;
      }
      case "visual_render": {
        const result = await visualRenderEvidence(officeDelivery, input, criterion.specJson);
        summary = result.summary;
        sourceRef = result.sourceRef;
        break;
      }
      default:
        return {
          verdict: "not_covered",
          summary: `No artifact evidence producer covers ${criterion.verifierKind}.`,
          sourceRef,
        };
    }
    return { verdict: "passed", summary: boundedText(summary), sourceRef };
  } catch (error) {
    if (error instanceof EvidenceEvaluationError)
      return {
        verdict: error.verdict,
        summary: boundedText(error.message),
        sourceRef: sourceReference(
          criterion.verifierKind,
          criterion.specJson,
          input.artifactRevision,
        ),
      };
    return {
      verdict: "unknown",
      summary: boundedText(
        `Artifact evidence probe failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
      sourceRef: sourceReference(
        criterion.verifierKind,
        criterion.specJson,
        input.artifactRevision,
      ),
    };
  }
}

export class ArtifactEvidenceService {
  constructor(
    private readonly store: ArtifactEvidenceStore,
    private readonly officeDelivery?: OfficeDeliveryReader,
  ) {}

  recordFinalArtifactRevision(
    runId: string,
    revision: string | null,
    recordedAt = new Date(),
  ): void {
    this.store.recordFinalArtifactRevision(runId, revision, recordedAt);
  }

  async produce(input: ProduceArtifactEvidenceInput): Promise<ArtifactEvidenceResult[]> {
    const context = this.store.readContext({
      sessionId: input.sessionId,
      runId: input.runId,
    });
    if (!context) return [];
    const criteria = context.criteria.filter((criterion) =>
      SUPPORTED_ARTIFACT_VERIFIERS.has(criterion.verifierKind),
    );
    const evaluations: ArtifactEvidenceRecord[] = [];
    const results: ArtifactEvidenceResult[] = [];
    for (const criterion of criteria) {
      input.signal?.throwIfAborted();
      const evaluation = await evaluateCriterion(criterion, input, this.officeDelivery);
      const sourceKind =
        criterion.verifierKind === "office_receipt" || criterion.verifierKind === "visual_render"
          ? "office_receipt"
          : "eval";
      const record: ArtifactEvidenceRecord = {
        goalId: context.goalId,
        criterionId: criterion.id,
        criterionRevision: criterion.revision,
        sessionId: context.sessionId,
        runId: context.runId,
        goalRevision: context.goalRevision,
        acceptanceContractSha256: context.acceptanceContractSha256,
        sourceKind,
        sourceRef: evaluation.sourceRef,
        artifactRevision: input.artifactRevision,
        verdict: evaluation.verdict,
        summary: evaluation.summary,
      };
      evaluations.push(record);
      results.push({
        criterionId: criterion.id,
        criterionRevision: criterion.revision,
        verifierKind: criterion.verifierKind,
        sourceKind,
        sourceRef: evaluation.sourceRef,
        verdict: evaluation.verdict,
        summary: evaluation.summary,
      });
    }
    this.store.persist(evaluations);
    return results;
  }
}
