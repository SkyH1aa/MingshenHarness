import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SessionView } from "../../shared/domain";
import { AgentProfileService } from "../agents/agent-profile-service";
import { ApprovalBroker } from "../permissions/approval-broker";
import { PermissionStore } from "../permissions/permission-store";
import { QuestionBroker } from "../permissions/question-broker";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { type ToolExecutionResult, ToolRegistry } from "../tools/tool-registry";
import { PlanClaimError, PlanClaimService } from "../workbench/plan-claim-service";
import { ChatService } from "./chat-service";

type ToolInput = {
  session: SessionView;
  runId: string;
  signal: AbortSignal;
  toolCall: { index: number; callId: string; name: string; arguments: string };
};

async function fixture(withClaims: boolean) {
  const root = await mkdtemp(join(tmpdir(), "mingshen-review-gate-"));
  const db = openDatabase(":memory:");
  const repository = new Repository(db);
  new AgentProfileService(repository);
  const session = repository.insertSession({
    title: "Review gate fixture",
    providerId: null,
    modelId: null,
    agentProfileId: "primary",
    workspacePath: root,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "full_access",
    executionMode: "host",
    patchOnly: false,
  });
  await writeFile(join(root, "sample.txt"), "original fixture content\n");
  const claims = withClaims ? new PlanClaimService(db, repository) : undefined;
  const registry = new ToolRegistry();
  const execute = vi.spyOn(registry, "execute");
  const chat = new ChatService({
    repository,
    planClaims: claims,
    permissions: new PermissionStore(),
    approvalBroker: new ApprovalBroker(),
    questionBroker: new QuestionBroker(),
    customToolService: { has: async () => false },
    dockerService: { getImage: () => null },
    providerService: {},
    toolRegistry: registry,
    emit: () => undefined,
  } as unknown as ConstructorParameters<typeof ChatService>[0]);
  const internal = chat as unknown as {
    executeToolCall(input: ToolInput): Promise<ToolExecutionResult>;
    checkManagedToolPolicy(input: ToolInput): Promise<ToolExecutionResult | null>;
    clearPlanStepClaimHeartbeat(runId: string): void;
    acceptedRunIds: Map<string, string>;
    activeRuns: Map<string, AbortController>;
    runPromises: Map<string, Promise<unknown>>;
  };
  let callSequence = 0;
  const call = (name: string, args: Record<string, unknown>) =>
    internal.executeToolCall({
      session,
      runId: "review-gate-fixture-run",
      signal: new AbortController().signal,
      toolCall: {
        index: 0,
        callId: `${name}-${++callSequence}`,
        name,
        arguments: JSON.stringify(args),
      },
    });
  const createPlan = () =>
    chat.workbench.update({
      sessionId: session.id,
      revision: 0,
      steps: [
        {
          id: "old-plan",
          content: "Previously requested work",
          status: "pending",
          priority: "medium",
          updatedAt: "",
        },
      ],
    });
  const dispose = async () => {
    internal.clearPlanStepClaimHeartbeat("review-gate-fixture-run");
    internal.acceptedRunIds.delete(session.id);
    internal.activeRuns.delete(session.id);
    internal.runPromises.delete("review-gate-fixture-run");
    db.close();
    const temp = resolve(await realpath(tmpdir()));
    const target = resolve(await realpath(root));
    if (!target.toLowerCase().startsWith(`${temp}${sep}`.toLowerCase()))
      throw new Error(`Fixture path escaped the temporary directory: ${target}`);
    await rm(target, { recursive: true, force: true });
  };
  return {
    db,
    repository,
    session,
    claims,
    registry,
    execute,
    chat,
    internal,
    call,
    createPlan,
    dispose,
    root,
  };
}

describe("plan review gate uses bounded runtime state", () => {
  it.each([false, true])(
    "reads a real file without loading full plan state (claims=%s)",
    async (withClaims) => {
      const f = await fixture(withClaims);
      try {
        f.createPlan();
        f.repository.setSetting(`workbench.checkpoint.${f.session.id}`, {
          payload: "large checkpoint ".repeat(20_000),
        });
        f.repository.setSetting(`workbench.queued.${f.session.id}`, true);
        const listTodos = vi.spyOn(f.repository, "listSessionTodos");
        const settings = vi.spyOn(f.repository, "getSetting");
        const claimPlan = f.claims ? vi.spyOn(f.claims, "plan") : undefined;
        const listClaims = f.claims ? vi.spyOn(f.claims, "listClaims") : undefined;

        const result = await f.call("read_file", { path: "sample.txt" });

        expect(result.isError, result.output).toBe(false);
        expect(result.output).toContain("original fixture content");
        expect(f.execute).toHaveBeenCalledOnce();
        expect(f.execute).toHaveBeenCalledWith(
          "read_file",
          { path: "sample.txt" },
          expect.anything(),
        );
        expect(listTodos).not.toHaveBeenCalled();
        if (claimPlan && listClaims) {
          expect(claimPlan).not.toHaveBeenCalled();
          expect(listClaims).not.toHaveBeenCalled();
        }
        const settingKeys = settings.mock.calls.map(([key]) => key);
        expect(settingKeys).toContain(`workbench.plan.${f.session.id}`);
        expect(settingKeys).not.toContain(`workbench.checkpoint.${f.session.id}`);
        expect(settingKeys).not.toContain(`workbench.queued.${f.session.id}`);
      } finally {
        await f.dispose();
      }
    },
  );

  it.each([false, true])(
    "reads current revision and enforces review before writing (claims=%s)",
    async (withClaims) => {
      const f = await fixture(withClaims);
      try {
        expect(f.chat.workbench.reviewGateState(f.session.id)).toEqual({
          revision: 0,
          reviewRequired: false,
        });
        const plan = f.createPlan();
        expect(f.chat.workbench.reviewGateState(f.session.id)).toEqual({
          revision: plan.revision,
          reviewRequired: false,
        });
        const changed = f.chat.workbench.prepareTurn(f.session.id);
        expect(changed.reviewRequired).toBe(true);
        expect(f.chat.workbench.reviewGateState(f.session.id)).toEqual({
          revision: changed.revision,
          reviewRequired: true,
        });
        const result = await f.call("write_file", {
          path: "sample.txt",
          content: "must not be written\n",
        });
        expect(result.isError).toBe(true);
        expect(result.output).toContain("PLAN_REVIEW_REQUIRED");
        expect(result.output).toContain(`revision ${changed.revision}`);
        expect(f.execute).not.toHaveBeenCalled();
        await expect(readFile(join(f.root, "sample.txt"), "utf8")).resolves.toBe(
          "original fixture content\n",
        );
      } finally {
        await f.dispose();
      }
    },
  );

  it.each([false, true])("retains the missing-session error (claims=%s)", async (withClaims) => {
    const f = await fixture(withClaims);
    try {
      if (withClaims) {
        expect(() => f.chat.workbench.reviewGateState("missing")).toThrowError(PlanClaimError);
        expect(() => f.chat.workbench.reviewGateState("missing")).toThrowError(
          "Session not found.",
        );
        try {
          f.chat.workbench.reviewGateState("missing");
          throw new Error("Expected missing-session failure");
        } catch (error) {
          expect(error).toMatchObject({ code: "session_not_found" });
        }
      } else {
        expect(() => f.chat.workbench.reviewGateState("missing")).toThrowError("会话不存在。");
      }
    } finally {
      await f.dispose();
    }
  });

  it.each([false, true])(
    "rechecks a newly required review after an asynchronous policy check (claims=%s)",
    async (withClaims) => {
      const f = await fixture(withClaims);
      let release!: () => void;
      const paused = new Promise<void>((resolve) => {
        release = resolve;
      });
      let entered!: () => void;
      const waiting = new Promise<void>((resolve) => {
        entered = resolve;
      });
      try {
        f.createPlan();
        const originalPolicy = f.internal.checkManagedToolPolicy.bind(f.internal);
        vi.spyOn(f.internal, "checkManagedToolPolicy").mockImplementationOnce(async (input) => {
          entered();
          await paused;
          return originalPolicy(input);
        });
        const pending = f.call("write_file", {
          path: "sample.txt",
          content: "must not be written",
        });
        await waiting;
        const changed = f.chat.workbench.prepareTurn(f.session.id);
        expect(changed.reviewRequired).toBe(true);
        release();
        const result = await pending;
        expect(result.isError).toBe(true);
        expect(result.output).toContain("PLAN_REVIEW_REQUIRED");
        expect(f.execute).not.toHaveBeenCalled();
        await expect(readFile(join(f.root, "sample.txt"), "utf8")).resolves.toBe(
          "original fixture content\n",
        );
      } finally {
        release();
        await f.dispose();
      }
    },
  );
});

describe("explicit plan approval at the runtime boundary", () => {
  it.each([false, true])(
    "keeps an agent-authored plan gated against review_plan and real writes (claims=%s)",
    async (withClaims) => {
      const f = await fixture(withClaims);
      try {
        f.chat.planApprovals.setMode({ sessionId: f.session.id, mode: "plan" });
        const proposed = await f.call("update_todos", {
          revision: 0,
          todos: [
            {
              id: "reviewed-step",
              content: "Update the sample file",
              status: "pending",
              priority: "medium",
            },
          ],
        });
        expect(proposed.isError, proposed.output).toBe(false);
        const plan = f.chat.workbench.state(f.session.id).plan;
        expect(plan.reviewRequired).toBe(true);
        expect(plan.steps.map((step) => step.id)).toEqual(["reviewed-step"]);
        expect(f.chat.planApprovals.gate(f.session.id)).toMatchObject({
          allowed: false,
          status: "missing",
        });

        for (const action of ["keep", "discard"]) {
          const current = f.chat.workbench.state(f.session.id).plan;
          await f.call("review_plan", {
            revision: current.revision,
            action,
            reason: "The agent cannot approve its own plan.",
          });
          expect(f.chat.planApprovals.gate(f.session.id).allowed).toBe(false);
        }
        const write = await f.call("write_file", {
          path: "sample.txt",
          content: "must not be written\n",
        });
        expect(write.isError, write.output).toBe(true);
        expect(f.execute).not.toHaveBeenCalled();
        await expect(readFile(join(f.root, "sample.txt"), "utf8")).resolves.toBe(
          "original fixture content\n",
        );
      } finally {
        await f.dispose();
      }
    },
  );

  it.each([false, true])(
    "starts the approved step only after leaving Plan mode and blocks effects after revocation (claims=%s)",
    async (withClaims) => {
      const f = await fixture(withClaims);
      let release: () => void = () => undefined;
      try {
        f.internal.acceptedRunIds.set(f.session.id, "review-gate-fixture-run");
        f.internal.activeRuns.set(f.session.id, new AbortController());
        f.internal.runPromises.set("review-gate-fixture-run", Promise.resolve("fixture"));
        f.chat.planApprovals.setMode({ sessionId: f.session.id, mode: "plan" });
        const proposed = await f.call("update_todos", {
          revision: 0,
          todos: [
            {
              id: "approved-step",
              content: "Update the sample file",
              status: "pending",
              priority: "medium",
            },
          ],
        });
        expect(proposed.isError, proposed.output).toBe(false);
        const plan = f.chat.workbench.state(f.session.id).plan;
        const digest = f.chat.planApprovals.gate(f.session.id).definitionSha256;
        expect(digest).toMatch(/^[a-f0-9]{64}$/);
        if (!digest) throw new Error("The proposed plan has no approval digest.");
        f.chat.planApprovals.approve({
          sessionId: f.session.id,
          expectedGeneration: plan.generation,
          expectedRevision: plan.revision,
          expectedDefinitionSha256: digest,
        });

        const premature = await f.call("begin_plan_step", {
          revision: plan.revision,
          step_id: "approved-step",
        });
        expect(premature.isError, premature.output).toBe(true);
        expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("pending");
        const planModeWrite = await f.call("write_file", {
          path: "sample.txt",
          content: "must not be written while planning\n",
        });
        expect(planModeWrite.isError, planModeWrite.output).toBe(true);
        await expect(readFile(join(f.root, "sample.txt"), "utf8")).resolves.toBe(
          "original fixture content\n",
        );

        f.chat.planApprovals.setMode({ sessionId: f.session.id, mode: "autonomous" });
        const begun = await f.call("begin_plan_step", {
          revision: plan.revision,
          step_id: "approved-step",
        });
        expect(begun.isError, begun.output).toBe(false);
        expect(f.chat.workbench.state(f.session.id).plan.steps[0]?.status).toBe("in_progress");
        if (f.claims)
          expect(f.claims.listOwnerRunClaims("review-gate-fixture-run")).toEqual([
            expect.objectContaining({
              sessionId: f.session.id,
              stepId: "approved-step",
              ownerSessionId: f.session.id,
              ownerRunId: "review-gate-fixture-run",
              status: "active",
            }),
          ]);
        expect(f.chat.planApprovals.gate(f.session.id)).toMatchObject({
          allowed: true,
          status: "approved",
        });

        const allowed = await f.call("write_file", {
          path: "sample.txt",
          content: "approved change\n",
        });
        if (!withClaims) {
          expect(allowed.isError, allowed.output).toBe(true);
          expect(allowed.output).toContain("PLAN_CLAIM_RECOVERY_REQUIRED");
          await expect(readFile(join(f.root, "sample.txt"), "utf8")).resolves.toBe(
            "original fixture content\n",
          );
          const approval = f.chat.planApprovals.get(f.session.id);
          if (!approval) throw new Error("The approved plan record is missing.");
          f.chat.planApprovals.revoke({
            sessionId: f.session.id,
            expectedApprovalKey: approval.approvalKey,
          });
          expect(f.chat.planApprovals.gate(f.session.id)).toMatchObject({
            allowed: false,
            status: "revoked",
          });
          return;
        }
        expect(allowed.isError, allowed.output).toBe(false);
        await expect(readFile(join(f.root, "sample.txt"), "utf8")).resolves.toBe(
          "approved change\n",
        );

        const approval = f.chat.planApprovals.get(f.session.id);
        if (!approval) throw new Error("The approved plan record is missing.");
        const originalPolicy = f.internal.checkManagedToolPolicy.bind(f.internal);
        let entered!: () => void;
        const waiting = new Promise<void>((resolve) => {
          entered = resolve;
        });
        const paused = new Promise<void>((resolve) => {
          release = resolve;
        });
        vi.spyOn(f.internal, "checkManagedToolPolicy").mockImplementationOnce(async (input) => {
          entered();
          await paused;
          return originalPolicy(input);
        });
        const pending = f.call("write_file", {
          path: "sample.txt",
          content: "must not follow revocation\n",
        });
        await waiting;
        f.chat.planApprovals.revoke({
          sessionId: f.session.id,
          expectedApprovalKey: approval.approvalKey,
        });
        release();
        const blocked = await pending;
        expect(blocked.isError, blocked.output).toBe(true);
        await expect(readFile(join(f.root, "sample.txt"), "utf8")).resolves.toBe(
          "approved change\n",
        );
      } finally {
        release();
        await f.dispose();
      }
    },
    30_000,
  );
});
