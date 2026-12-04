import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { ApprovalRequest } from "../../shared/domain";
import { SessionWorkbenchService } from "../chat/session-workbench-service";
import { ApprovalBroker } from "../permissions/approval-broker";
import { RuntimeService } from "../runtime/runtime-service";
import { ProjectDisplayService } from "../sessions/project-display-service";
import { TrajectoryService } from "../trajectories/trajectory-service";
import { SnapshotService } from "../workspace/snapshot-service";
import {
  DATABASE_MIGRATIONS,
  DATABASE_SCHEMA_VERSION,
  openDatabase,
  PRE_V12_BACKUP_MARKER,
} from "./database";
import { Repository } from "./repository";

const runId = "synthetic-recovery-run";
const title = "Synthetic recovery title";
const projectName = "Synthetic project display name";
const messageParts = [{ type: "text" as const, text: "Preserved synthetic conversation" }];

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function assertPersistedData(
  database: DatabaseSync,
  sessionId: string,
  childSessionId: string,
  workspace: string,
  approval: ApprovalRequest,
  hasRecordedDecision: boolean,
): void {
  const repository = new Repository(database);
  expect(repository.getSession(sessionId)).toMatchObject({ title, workspacePath: workspace });
  expect(repository.getSession(childSessionId)).toMatchObject({ parentSessionId: sessionId });
  expect(repository.getMessages(sessionId)).toMatchObject([{ role: "user", parts: messageParts }]);
  const trajectory = repository.listTrajectory(sessionId, runId);
  expect(trajectory.filter((event) => event.type === "approval_required")).toMatchObject([
    { payload: { type: "approval_required", approval } },
  ]);
  const decisions = trajectory.filter((event) => event.type === "approval_decided");
  if (hasRecordedDecision) {
    const decision = {
      approvalId: approval.id,
      toolCallId: approval.toolCallId,
      toolName: approval.toolName,
      decision: "allow_once",
      requestedDecision: "allow_once",
      source: "local_control",
      recordedAt: expect.any(String),
      stage: "decision_recorded",
    };
    expect(decisions).toMatchObject([{ payload: { type: "approval_decided", record: decision } }]);
    expect(
      new RuntimeService(database, repository).listEvents({ sessionId, runId }).events,
    ).toContainEqual(
      expect.objectContaining({
        type: "approval_decided",
        event: expect.objectContaining({ record: expect.objectContaining(decision) }),
      }),
    );
  } else {
    expect(decisions).toEqual([]);
  }
  expect(new ApprovalBroker().state().requests).toEqual([]);
  expect(repository.getSetting(`collaboration.inbox.v1.${sessionId}`)).toEqual([
    {
      id: "synthetic-mail",
      text: "Pending synthetic collaboration message",
      createdAt: "2026-01-01T00:00:00.000Z",
      targetRunId: runId,
    },
  ]);
  expect(new ProjectDisplayService(repository).groups()).toContainEqual(
    expect.objectContaining({ path: workspace, displayName: projectName }),
  );
  expect(new SessionWorkbenchService(repository, () => {}).state(sessionId).plan).toMatchObject({
    revision: 1,
    paused: true,
    steps: [
      { id: "done", content: "Completed synthetic task", status: "completed" },
      {
        id: "pending",
        content: "Pending synthetic task",
        status: "pending",
        dependsOn: ["done"],
      },
    ],
  });
  expect(
    database
      .prepare("select rowid from session_title_search where session_title_search match ?")
      .all('"Synthetic recovery"'),
  ).toHaveLength(1);
  expect(database.prepare("pragma integrity_check").get()?.integrity_check).toBe("ok");
  expect(database.prepare("pragma foreign_key_check").all()).toEqual([]);
}

describe("database migration and recovery integration", () => {
  it.each([10, 11])(
    "preserves real persisted records and restores an FTS backup from schema %i",
    async (version) => {
      const root = await mkdtemp(join(tmpdir(), "mingshen-recovery-integration-"));
      const workspace = join(root, "workspace");
      const snapshotRoot = join(root, "snapshots");
      const databasePath = join(root, "database.sqlite");
      const recoveryPath = join(root, "recovery.sqlite");
      const file = join(workspace, "synthetic.txt");
      let database: DatabaseSync | null = null;
      try {
        await mkdir(workspace);
        await writeFile(file, "Before checkpoint", "utf8");
        database = new DatabaseSync(databasePath);
        for (const migration of DATABASE_MIGRATIONS.slice(0, version)) database.exec(migration);
        database.exec(`pragma user_version=${version}; pragma foreign_keys=on;`);
        const repository = new Repository(database);
        const sessionInput = {
          title,
          providerId: null,
          modelId: null,
          agentProfileId: "primary",
          workspacePath: workspace,
          systemPrompt: "",
          reasoningLevel: null,
          permissionMode: "request_approval" as const,
          executionMode: "host" as const,
          patchOnly: false,
        };
        const session = repository.insertSession(sessionInput);
        const child = repository.insertSession({
          ...sessionInput,
          title: "Synthetic child",
          parentSessionId: session.id,
        });
        repository.appendMessage({ sessionId: session.id, role: "user", parts: messageParts });
        const approval: ApprovalRequest = {
          id: "synthetic-approval",
          sessionId: session.id,
          runId,
          toolCallId: "synthetic-tool-call",
          toolName: "write_file",
          summary: "Approve synthetic write",
          detail: "Synthetic approval request",
          pathScope: null,
          commandPrefix: null,
          risk: "normal",
          createdAt: "2026-01-01T00:00:00.000Z",
        };
        new TrajectoryService(repository).record({
          type: "approval_required",
          sessionId: session.id,
          runId,
          approval,
        });
        if (version === 11) {
          const trajectory = new TrajectoryService(repository);
          const runtime = new RuntimeService(database, repository);
          const broker = new ApprovalBroker(undefined, (request, record) => {
            const event = {
              type: "approval_decided" as const,
              sessionId: request.sessionId,
              runId: request.runId,
              record,
            };
            runtime.recordEvent(event);
            trajectory.record(event);
          });
          const decision = broker.request(approval, new AbortController().signal);
          broker.decide(
            { approvalId: approval.id, decision: "allow_once" },
            { source: "local_control" },
          );
          await expect(decision).resolves.toMatchObject({ decision: "allow_once" });
        }
        repository.setSetting(`collaboration.inbox.v1.${session.id}`, [
          {
            id: "synthetic-mail",
            text: "Pending synthetic collaboration message",
            createdAt: "2026-01-01T00:00:00.000Z",
            targetRunId: runId,
          },
        ]);
        new ProjectDisplayService(repository).rename({
          workspacePath: workspace,
          displayName: projectName,
        });
        new SessionWorkbenchService(repository, () => {}).update({
          sessionId: session.id,
          revision: 0,
          paused: true,
          steps: [
            {
              id: "done",
              content: "Completed synthetic task",
              status: "completed",
              priority: "medium",
              updatedAt: "",
            },
            {
              id: "pending",
              content: "Pending synthetic task",
              status: "pending",
              priority: "high",
              updatedAt: "",
              dependsOn: ["done"],
            },
          ],
        });
        const snapshot = await new SnapshotService(snapshotRoot).createFileCheckpoint({
          sessionId: session.id,
          runId,
          workspacePath: workspace,
          paths: [file],
        });
        assertPersistedData(database, session.id, child.id, workspace, approval, version === 11);
        database.close();
        database = null;

        for (let launch = 0; launch < 2; launch += 1) {
          database = openDatabase(databasePath);
          expect(database.prepare("pragma user_version").get()?.user_version).toBe(
            DATABASE_SCHEMA_VERSION,
          );
          assertPersistedData(database, session.id, child.id, workspace, approval, version === 11);
          expect(await new SnapshotService(snapshotRoot).list(session.id)).toContainEqual(
            expect.objectContaining({ id: snapshot.id, runId }),
          );
          database.close();
          database = null;
        }
        const migrationBackups = (await readdir(root)).filter((name) =>
          name.includes(PRE_V12_BACKUP_MARKER),
        );
        expect(migrationBackups).toHaveLength(1);
        if (!migrationBackups[0]) throw new Error("Expected a standalone recovery backup.");
        const backupPath = join(root, migrationBackups[0]);

        const backupBytes = await readFile(backupPath);
        const scriptPath = resolve(process.cwd(), "../../scripts/restore-database-backup.cjs");
        const output = execFileSync(
          process.execPath,
          [scriptPath, "--backup", backupPath, "--output", recoveryPath],
          { encoding: "utf8" },
        );
        const receipt = JSON.parse(output) as {
          schema: number;
          sha256: string;
          activated: boolean;
        };
        expect(receipt).toMatchObject({
          schema: version,
          sha256: sha256(backupBytes),
          activated: false,
        });
        expect(await readFile(backupPath)).toEqual(backupBytes);
        expect(await readFile(recoveryPath)).toEqual(backupBytes);
        database = openDatabase(recoveryPath);
        assertPersistedData(database, session.id, child.id, workspace, approval, version === 11);
        database.close();
        database = null;

        await writeFile(file, "Changed after checkpoint", "utf8");
        const snapshotService = new SnapshotService(snapshotRoot);
        await expect(snapshotService.restore(snapshot.id, workspace)).resolves.toMatchObject({
          restored: 1,
          removed: 0,
        });
        await expect(readFile(file, "utf8")).resolves.toBe("Before checkpoint");
      } finally {
        database?.close();
        await rm(root, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
