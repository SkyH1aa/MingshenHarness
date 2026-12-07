import { afterEach, describe, expect, it } from "vitest";
import { RuntimeService } from "../runtime/runtime-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { SqliteExecutionEvidenceStore } from "../workbench/sqlite-execution-evidence-store";
import {
  AGENT_TEAMS_SETTING_KEY,
  AgentTeamService,
  agentTeamConfigurationSignature,
  agentTeamRunKey,
  agentTeamSessionKey,
  recoverTeamMemberBindings,
} from "./agent-team-service";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
});

function fixture() {
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  cleanups.push(() => database.close());
  const provider = repository.insertProvider({
    name: "Fixture",
    baseUrl: "https://fixture.invalid/v1",
    protocol: "openai_responses",
    authMode: "bearer",
    customHeaderName: null,
  });
  repository.insertModel({
    providerId: provider.id,
    modelId: "fixture",
    displayName: "Fixture",
    contextWindow: 128_000,
    maxOutputTokens: 2_048,
    inputModalities: ["text"],
    outputModalities: ["text"],
    toolCalls: true,
    parallelToolCalls: true,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  const model = repository.getProvider(provider.id)?.models[0];
  if (!model) throw new Error("Missing fixture model.");
  for (const [id, role, readOnly] of [
    ["team-leader", "primary", false],
    ["team-worker", "subagent", false],
    ["team-review", "plan", true],
  ] as const)
    repository.saveAgentProfile({
      id,
      name: id,
      description: "Fixture",
      instructions: "",
      role,
      enabled: true,
      readOnly,
      modelId: null,
    });
  const session = repository.insertSession({
    title: "Team fixture",
    agentProfileId: "team-leader",
    agentMode: "code",
    providerId: provider.id,
    modelId: model.id,
    workspacePath: null,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: true,
  });
  const teams = new AgentTeamService(repository);
  const input = {
    name: "Delivery team",
    description: "Fixture",
    rules: "Preserve existing work.",
    members: [
      { agentProfileId: "team-worker", role: "Implementation", rules: "Own the implementation." },
      { agentProfileId: "team-review", role: "Review", rules: "Read only; verify evidence." },
    ],
  };
  const team = teams.save(input);
  return { database, repository, session, teams, team, input };
}

function insertBinding(
  store: SqliteExecutionEvidenceStore,
  parentRunId: string,
  parentSessionId: string,
  memberId: string,
) {
  return store.insertTeamMemberBinding({
    id: `binding-${memberId}`,
    parentRunId,
    parentSessionId,
    teamId: "recovery-team",
    teamRevision: 1,
    memberId,
    wave: 0,
    dispatchAttemptId: `dispatch-${memberId}`,
    callId: `call-${memberId}`,
    spawnInputSha256: "a".repeat(64),
    createdAt: new Date().toISOString(),
  });
}

function setRecoveryTeamSnapshot(
  repository: Repository,
  parentRunId: string,
  parentSessionId: string,
  memberIds: readonly string[],
) {
  const startedAt = new Date(0).toISOString();
  repository.setSetting(agentTeamRunKey(parentRunId), {
    snapshot: {
      runId: parentRunId,
      sessionId: parentSessionId,
      teamId: "recovery-team",
      teamName: "Recovery team",
      teamRevision: 1,
      rules: "Recovery fixture",
      startedAt,
      members: memberIds.map((memberId) => ({
        id: memberId,
        agentProfileId: `recovery-profile-${memberId}`,
        role: memberId,
        rules: `Recovery rules for ${memberId}`,
        profileName: memberId,
        profileRole: "subagent",
        modelId: null,
        readOnly: false,
      })),
    },
    members: memberIds.map((memberId) => ({
      memberId,
      taskId: `recovery-task-${memberId}`,
      agentProfileId: `recovery-profile-${memberId}`,
      childSessionId: null,
      childRunId: null,
      status: "queued",
      startedAt: null,
      completedAt: null,
      error: null,
    })),
    dispatchedAt: null,
  });
}

function setDelegatedParentLink(
  repository: Repository,
  input: {
    parentRunId: string;
    parentSessionId: string;
    childSessionId: string;
    childRunId: string;
  },
) {
  repository.setSetting(`scheduler.parentRun.${input.childRunId}`, {
    parentRunId: input.parentRunId,
    parentSessionId: input.parentSessionId,
    childSessionId: input.childSessionId,
    kind: "team",
    createdAt: new Date(0).toISOString(),
  });
}

function advanceBinding(
  store: SqliteExecutionEvidenceStore,
  binding: ReturnType<typeof insertBinding>,
  input: {
    childSessionId?: string;
    childRunId?: string;
  } = {},
) {
  const dispatched = store.transitionTeamMemberBinding({
    id: binding.id,
    expectedVersion: binding.stateVersion,
    state: "dispatched",
    updatedAt: new Date().toISOString(),
  });
  return store.transitionTeamMemberBinding({
    id: dispatched.id,
    expectedVersion: dispatched.stateVersion,
    state: "child_started",
    updatedAt: new Date().toISOString(),
    ...input,
  });
}

function admitRuntimeRun(runtime: RuntimeService, sessionId: string, key: string) {
  return runtime.admitTurn({
    sessionId,
    idempotencyKey: key,
    requestHash: "b".repeat(64),
    source: "test",
  });
}

describe("persistent Agent Teams", () => {
  it("keeps independent selection and immutable run rules when the definition is edited or removed", () => {
    const f = fixture();
    expect(agentTeamConfigurationSignature(f.repository, f.session.id)).toBe("");
    f.teams.setSessionSelection({ sessionId: f.session.id, teamId: f.team.id, enabled: true });
    const before = agentTeamConfigurationSignature(f.repository, f.session.id);
    const run = f.teams.prepareRun(f.session, "run-one");
    expect(run?.snapshot.members.map((member) => member.profileRole)).toEqual(["subagent", "plan"]);
    const saved = f.teams.save({ ...f.team, rules: "New rules for the next turn." });
    expect(saved.revision).toBe(f.team.revision + 1);
    expect(agentTeamConfigurationSignature(f.repository, f.session.id)).not.toBe(before);
    expect(f.teams.getRunRecord("run-one")?.snapshot.rules).toBe("Preserve existing work.");
    f.teams.remove(f.team.id);
    expect(f.teams.getRunRecord("run-one")).toEqual(run);
    expect(() => f.teams.prepareRun(f.session, "run-two")).toThrow("AGENT_TEAM_NOT_FOUND");
    f.teams.setSessionSelection({ sessionId: f.session.id, teamId: null, enabled: false });
    expect(agentTeamConfigurationSignature(f.repository, f.session.id)).toBe("");
  });

  it("captures configuration before asynchronous preparation and preserves a disabled turn", () => {
    const f = fixture();
    const disabled = f.teams.captureSessionConfiguration(f.session.id);
    f.teams.setSessionSelection({ sessionId: f.session.id, teamId: f.team.id, enabled: true });
    expect(f.teams.prepareRun(f.session, "disabled-turn", disabled)).toBeNull();
    const captured = f.teams.captureSessionConfiguration(f.session.id);
    f.teams.save({ ...f.team, rules: "Later revision." });
    const run = f.teams.prepareRun(f.session, "frozen-turn", captured);
    expect(run?.snapshot.teamRevision).toBe(1);
    expect(run?.snapshot.rules).toBe(f.team.rules);
  });

  it("rejects detached team captures instead of reading mutable configuration", () => {
    const f = fixture();
    f.teams.setSessionSelection({ sessionId: f.session.id, teamId: f.team.id, enabled: true });
    const captured = f.teams.captureSessionConfiguration(f.session.id);
    if (!captured) throw new Error("Missing team capture.");
    expect(() => f.teams.prepareRun(f.session, "detached", structuredClone(captured))).toThrow(
      "AGENT_TEAM_CAPTURE_INVALID",
    );
    expect(f.repository.hasSetting(agentTeamRunKey("detached"))).toBe(false);
    expect(f.teams.prepareRun(f.session, "captured", captured)?.snapshot.teamId).toBe(f.team.id);
  });

  it("resolves a team member through the enabled global SubAgent model", () => {
    const f = fixture();
    const provider = f.repository.insertProvider({
      name: "Global",
      baseUrl: "https://global.invalid/v1",
      protocol: "openai_responses",
      authMode: "bearer",
      customHeaderName: null,
    });
    f.repository.insertModel({
      providerId: provider.id,
      modelId: "global",
      displayName: "Global",
      contextWindow: 128_000,
      maxOutputTokens: 2_048,
      inputModalities: ["text"],
      outputModalities: ["text"],
      toolCalls: true,
      parallelToolCalls: true,
      reasoningLevels: [],
      anthropicNoneBehavior: "disabled",
    });
    const globalModel = f.repository.getProvider(provider.id)?.models[0];
    if (!globalModel) throw new Error("Missing global fixture model.");
    const profile = f.repository.getAgentProfile("team-worker");
    if (!profile) throw new Error("Missing team worker.");
    f.repository.saveAgentProfile({ ...profile, modelId: "missing-profile-model" });
    f.repository.setSetting("subagents.modelOverride", {
      enabled: true,
      modelId: globalModel.id,
    });
    f.teams.setSessionSelection({ sessionId: f.session.id, teamId: f.team.id, enabled: true });

    const run = f.teams.prepareRun(f.session, "global-model-run");
    expect(run?.snapshot.members[0]).toMatchObject({
      agentProfileId: "team-worker",
      modelId: globalModel.id,
    });
  });

  it("claims each wave once and retains identity with bounded member state", () => {
    const f = fixture();
    f.teams.setSessionSelection({ sessionId: f.session.id, teamId: f.team.id, enabled: true });
    const run = f.teams.prepareRun(f.session, "run-once");
    if (!run?.members[0]) throw new Error("Missing team member.");
    f.teams.claimDispatch("run-once");
    expect(() => f.teams.claimDispatch("run-once")).toThrow("AGENT_TEAM_DISPATCH_ALREADY_CLAIMED");
    f.teams.updateMember("run-once", run.members[0].memberId, {
      status: "running",
      childSessionId: "child-session",
      childRunId: "child-run",
    });
    const restored = new AgentTeamService(f.repository).getRunRecords([
      "run-once",
      "not-found",
      "run-once",
    ]);
    expect(restored).toHaveLength(1);
    expect(restored[0]?.members[0]).toMatchObject({
      status: "running",
      childSessionId: "child-session",
      childRunId: "child-run",
    });
    expect(restored[0]?.snapshot).toEqual(run.snapshot);
  });

  it("normalizes run IDs for durable keys, task identities and later updates", () => {
    const f = fixture();
    f.teams.setSessionSelection({ sessionId: f.session.id, teamId: f.team.id, enabled: true });
    const run = f.teams.prepareRun(f.session, "  durable-run  ");
    if (!run?.members[0]) throw new Error("Missing team member.");
    expect(run.snapshot.runId).toBe("durable-run");
    expect(run.members[0].taskId).toBe(`team:durable-run:${run.members[0].memberId}`);
    expect(f.repository.hasSetting("agentTeams.run.durable-run")).toBe(true);
    expect(f.repository.hasSetting("agentTeams.run.  durable-run  ")).toBe(false);
    expect(f.teams.getRunRecord(" durable-run ")).toEqual(run);
    expect(f.teams.prepareRun(f.session, "durable-run")).toEqual(run);
    f.teams.claimDispatch(" durable-run ");
    expect(f.teams.getRunRecord("durable-run")?.dispatchedAt).not.toBeNull();
  });

  it("rejects malformed or identity-changing member updates before persisting them", () => {
    const f = fixture();
    f.teams.setSessionSelection({ sessionId: f.session.id, teamId: f.team.id, enabled: true });
    const run = f.teams.prepareRun(f.session, "bounded-update");
    if (!run?.members[0]) throw new Error("Missing team member.");
    const updates = [
      { memberId: "replacement-member" },
      { taskId: "replacement-task" },
      { agentProfileId: "replacement-profile" },
      { status: "finished" },
      { childSessionId: "bad\0session" },
      { completedAt: "x".repeat(81) },
      { error: "x".repeat(4_001) },
    ];
    for (const update of updates)
      expect(() =>
        f.teams.updateMember(
          "bounded-update",
          run.members[0]?.memberId ?? "",
          update as unknown as Parameters<AgentTeamService["updateMember"]>[2],
        ),
      ).toThrow("AGENT_TEAM_MEMBER_UPDATE_INVALID");
    expect(f.teams.getRunRecord("bounded-update")).toEqual(run);
    f.teams.updateMember("bounded-update", run.members[0].memberId, {
      childSessionId: "child-session",
      status: "running",
      startedAt: "2026-12-05T00:00:00.000Z",
    });
    expect(f.teams.getRunRecord("bounded-update")?.members[0]).toMatchObject({
      childSessionId: "child-session",
      status: "running",
      startedAt: "2026-12-05T00:00:00.000Z",
    });
  });

  it("rejects malformed, duplicate or missing members without overwriting existing teams", () => {
    const f = fixture();
    for (const members of [
      [],
      [f.input.members[0], f.input.members[0]],
      [{ agentProfileId: "missing", role: "Missing", rules: "" }],
    ])
      expect(() =>
        f.teams.save({ ...f.input, members: members as typeof f.input.members }),
      ).toThrow();
    expect(f.teams.list()).toEqual([f.team]);
    expect(() => f.teams.save({ ...f.input, rules: "x".repeat(8_001) })).toThrow(
      "AGENT_TEAM_INVALID",
    );
  });

  it("rejects disabled concurrency and unavailable profile/model at enable and execution", () => {
    const f = fixture();
    f.repository.setSetting("subagents.maxConcurrent", 0);
    expect(() =>
      f.teams.setSessionSelection({ sessionId: f.session.id, teamId: f.team.id, enabled: true }),
    ).toThrow("SUBAGENTS_DISABLED");
    f.repository.setSetting("subagents.maxConcurrent", 1);
    f.teams.setSessionSelection({ sessionId: f.session.id, teamId: f.team.id, enabled: true });
    const profile = f.repository.getAgentProfile("team-worker");
    if (!profile) throw new Error("Missing profile.");
    f.repository.saveAgentProfile({ ...profile, enabled: false });
    expect(() => f.teams.prepareRun(f.session, "unavailable-profile")).toThrow(
      "AGENT_TEAM_PROFILE_UNAVAILABLE",
    );
    f.repository.saveAgentProfile({ ...profile, modelId: "missing-model" });
    expect(() => f.teams.prepareRun(f.session, "unavailable-model")).toThrow(
      "AGENT_TEAM_MODEL_UNAVAILABLE",
    );
  });

  it("does not enable teams in ChatAgent, child or archived conversations", () => {
    const f = fixture();
    for (const updates of [{ agentMode: "chat" as const }, { archived: true }]) {
      const session = f.repository.updateSession(f.session.id, updates);
      expect(() =>
        f.teams.setSessionSelection({ sessionId: session.id, teamId: f.team.id, enabled: true }),
      ).toThrow();
      f.repository.updateSession(f.session.id, { agentMode: "code", archived: false });
    }
    const child = f.repository.insertSession({
      ...f.session,
      parentSessionId: f.session.id,
      forkedFromMessageId: null,
    });
    expect(() =>
      f.teams.setSessionSelection({ sessionId: child.id, teamId: f.team.id, enabled: true }),
    ).toThrow("AGENT_TEAM_MODE_UNSUPPORTED");
    expect(f.teams.prepareRun(child, "child-run")).toBeNull();
  });

  it("fails closed on damaged saved selections and run metadata", () => {
    const f = fixture();
    f.repository.setSetting(agentTeamSessionKey(f.session.id), { enabled: true });
    expect(() => f.teams.captureSessionConfiguration(f.session.id)).toThrow(
      "AGENT_TEAM_SELECTION_INVALID",
    );
    expect(agentTeamConfigurationSignature(f.repository, f.session.id)).not.toBe("");
    f.repository.setSetting(agentTeamRunKey("bad-run"), { snapshot: {} });
    expect(() => f.teams.getRunRecord("bad-run")).toThrow("AGENT_TEAM_RUN_INVALID");
  });

  it("does not replace invalid JSON team definitions or selections with empty defaults", () => {
    const f = fixture();
    f.database
      .prepare("update app_settings set value_json = ? where key = ?")
      .run("{bad-json", AGENT_TEAMS_SETTING_KEY);
    expect(() => f.teams.save(f.input)).toThrow("AGENT_TEAM_STORE_INVALID");
    expect(
      f.database
        .prepare("select value_json from app_settings where key = ?")
        .get(AGENT_TEAMS_SETTING_KEY),
    ).toMatchObject({ value_json: "{bad-json" });
    f.database
      .prepare("insert into app_settings(key,value_json,updated_at) values(?,?,?)")
      .run(agentTeamSessionKey(f.session.id), "{bad-json", new Date().toISOString());
    expect(() => f.teams.captureSessionConfiguration(f.session.id)).toThrow(
      "AGENT_TEAM_SELECTION_INVALID",
    );
    expect(agentTeamConfigurationSignature(f.repository, f.session.id)).toBe(
      "invalid-team-selection",
    );
  });

  it("fails closed on oversized saved rules and inconsistent durable member identities", () => {
    const f = fixture();
    f.repository.setSetting(AGENT_TEAMS_SETTING_KEY, [{ ...f.team, rules: "x".repeat(8_001) }]);
    expect(() => f.teams.list()).toThrow("AGENT_TEAM_STORE_INVALID");
    f.repository.setSetting(AGENT_TEAMS_SETTING_KEY, [f.team, f.team]);
    expect(() => f.teams.save(f.input)).toThrow("AGENT_TEAM_STORE_INVALID");
    f.repository.setSetting(AGENT_TEAMS_SETTING_KEY, [f.team]);
    f.teams.setSessionSelection({ sessionId: f.session.id, teamId: f.team.id, enabled: true });
    const run = f.teams.prepareRun(f.session, "bound-identities");
    if (!run?.members[0]) throw new Error("Missing member.");
    run.members[0].agentProfileId = "different-profile";
    f.repository.setSetting(agentTeamRunKey("bound-identities"), run);
    expect(() => f.teams.claimDispatch("bound-identities")).toThrow("AGENT_TEAM_RUN_INVALID");
  });

  it("reconciles crash-interrupted exact runs without restarting members or showing them as active", () => {
    const f = fixture();
    const runtime = new RuntimeService(f.database, f.repository);
    const teams = new AgentTeamService(f.repository, runtime);
    teams.setSessionSelection({ sessionId: f.session.id, teamId: f.team.id, enabled: true });
    const admitted = runtime.admitTurn({
      sessionId: f.session.id,
      idempotencyKey: "crash-parent",
      requestHash: "a".repeat(64),
      source: "chat",
    });
    const run = teams.prepareRun(f.session, admitted.runId);
    if (!run?.members[0]) throw new Error("Missing member.");
    teams.claimDispatch(admitted.runId);
    const child = f.repository.insertSession({ ...f.session, parentSessionId: f.session.id });
    const childRun = runtime.admitTurn({
      sessionId: child.id,
      idempotencyKey: "crash-child",
      requestHash: "b".repeat(64),
      source: "chat",
    });
    teams.updateMember(admitted.runId, run.members[0].memberId, {
      childSessionId: child.id,
      childRunId: childRun.runId,
      status: "running",
    });
    runtime.recoverInterruptedRuns();
    const recovered = teams.getRunRecord(admitted.runId);
    expect(recovered?.members.map((member) => member.status)).toEqual(["cancelled", "cancelled"]);
    expect(recovered?.members[0]?.childRunId).toBe(childRun.runId);
    expect(() => teams.claimDispatch(admitted.runId)).toThrow(
      "AGENT_TEAM_DISPATCH_ALREADY_CLAIMED",
    );
    expect(f.repository.listChildSessions(f.session.id)).toHaveLength(1);
    expect(teams.getRunRecord(admitted.runId)).toEqual(recovered);
  });

  it("reconciles startup bindings conservatively, idempotently and never re-dispatches unknown", () => {
    const f = fixture();
    const runtime = new RuntimeService(f.database, f.repository);
    const parent = admitRuntimeRun(runtime, f.session.id, "binding-parent");
    runtime.transitionRun(
      parent.runId,
      "interrupted",
      "Application restarted before the run settled.",
    );
    const store = new SqliteExecutionEvidenceStore(f.database);

    setRecoveryTeamSnapshot(f.repository, parent.runId, f.session.id, [
      "intent",
      "dispatched",
      "completed",
      "no-output",
      "mismatched",
      "terminal-unknown",
      "terminal-failed",
    ]);
    const intent = insertBinding(store, parent.runId, f.session.id, "intent");
    const dispatched = insertBinding(store, parent.runId, f.session.id, "dispatched");
    store.transitionTeamMemberBinding({
      id: dispatched.id,
      expectedVersion: dispatched.stateVersion,
      state: "dispatched",
      updatedAt: new Date().toISOString(),
    });

    const createChild = (memberId: string) => {
      const child = f.repository.insertSession({
        ...f.session,
        title: memberId,
        parentSessionId: f.session.id,
        agentProfileId: "team-worker",
      });
      const childRun = admitRuntimeRun(runtime, child.id, `${memberId}-run`);
      return { child, childRun };
    };

    const completed = createChild("completed");
    runtime.transitionRun(completed.childRun.runId, "completed", null);
    const completedResult = f.repository.appendMessage({
      sessionId: completed.child.id,
      role: "assistant",
      parts: [{ type: "text", text: "Durable child result." }],
    });
    setDelegatedParentLink(f.repository, {
      parentRunId: parent.runId,
      parentSessionId: f.session.id,
      childSessionId: completed.child.id,
      childRunId: completed.childRun.runId,
    });
    const completedBinding = advanceBinding(
      store,
      insertBinding(store, parent.runId, f.session.id, "completed"),
      {
        childSessionId: completed.child.id,
        childRunId: completed.childRun.runId,
      },
    );

    const noOutput = createChild("no-output");
    runtime.transitionRun(noOutput.childRun.runId, "completed", null);
    advanceBinding(store, insertBinding(store, parent.runId, f.session.id, "no-output"), {
      childSessionId: noOutput.child.id,
      childRunId: noOutput.childRun.runId,
    });

    const mismatched = createChild("mismatched");
    const unrelated = f.repository.insertSession({
      ...f.session,
      title: "Unrelated runtime",
      parentSessionId: null,
    });
    const unrelatedRun = admitRuntimeRun(runtime, unrelated.id, "unrelated-run");
    const mismatchedBinding = advanceBinding(
      store,
      insertBinding(store, parent.runId, f.session.id, "mismatched"),
      {
        childSessionId: mismatched.child.id,
        childRunId: unrelatedRun.runId,
      },
    );

    const terminalUnknown = store.markTeamMemberBindingUnknown({
      id: insertBinding(store, parent.runId, f.session.id, "terminal-unknown").id,
      expectedVersion: 1,
      updatedAt: new Date().toISOString(),
      reason: "Terminal evidence must remain unchanged.",
    });
    const terminalFailed = store.transitionTeamMemberBinding({
      id: insertBinding(store, parent.runId, f.session.id, "terminal-failed").id,
      expectedVersion: 1,
      state: "failed",
      updatedAt: new Date().toISOString(),
      result: { outcome: "failed", resultRef: null, error: "Terminal fixture." },
    });

    const first = recoverTeamMemberBindings({
      store,
      getRun: (runId) => runtime.getRun(runId),
      getPersistedResult: (binding) => {
        if (!binding.childSessionId) return null;
        const output = f.repository.getAssistantFinalOutput(binding.childSessionId, 40_000);
        if (!output.messageId || output.truncated || output.scanLimited || !output.output.trim())
          return null;
        return { resultMessageId: output.messageId, output: output.output };
      },
      reason: "Startup reconciliation.",
    });

    expect(first).toMatchObject({
      examined: 5,
      changed: 5,
      failed: 1,
      unknown: 3,
      settled: 1,
      cancelled: 0,
      failures: [],
    });
    expect(store.getTeamMemberBinding(intent.id)).toMatchObject({
      state: "failed",
      childSessionId: null,
      childRunId: null,
      result: { outcome: "failed", resultRef: null },
    });
    expect(store.getTeamMemberBinding(dispatched.id)).toMatchObject({ state: "unknown" });
    expect(store.getTeamMemberBinding(completedBinding.id)).toMatchObject({
      state: "settled",
      resultMessageId: completedResult.id,
      result: {
        outcome: "completed",
        resultRef: `child-run:${completed.childRun.runId}`,
      },
    });
    expect(store.getTeamMemberBinding(mismatchedBinding.id)?.state).toBe("unknown");
    expect(store.getTeamMemberBinding("binding-no-output")?.state).toBe("unknown");
    expect(store.getTeamMemberBinding(terminalUnknown.id)).toEqual(terminalUnknown);
    expect(store.getTeamMemberBinding(terminalFailed.id)).toEqual(terminalFailed);
    expect(store.canStartTeamMemberDispatch(parent.runId, "dispatched", 0)).toBe(false);
    expect(() => insertBinding(store, parent.runId, f.session.id, "dispatched")).toThrow(
      /already exists|already bound/i,
    );

    const beforeSecondRecovery = store.listTeamMemberBindings(parent.runId);
    expect(
      recoverTeamMemberBindings({
        store,
        getRun: (runId) => runtime.getRun(runId),
      }),
    ).toMatchObject({ examined: 0, changed: 0, failures: [] });
    expect(store.listTeamMemberBindings(parent.runId)).toEqual(beforeSecondRecovery);
  });

  it("cancels every unsettled parent binding before terminal reconciliation", () => {
    const f = fixture();
    const runtime = new RuntimeService(f.database, f.repository);
    const parent = admitRuntimeRun(runtime, f.session.id, "cancelled-parent");
    runtime.transitionRun(parent.runId, "interrupted", null);
    const child = f.repository.insertSession({
      ...f.session,
      title: "Cancelled child",
      parentSessionId: f.session.id,
      agentProfileId: "team-worker",
    });
    const childRun = admitRuntimeRun(runtime, child.id, "cancelled-child");
    runtime.transitionRun(childRun.runId, "completed", null);
    f.repository.appendMessage({
      sessionId: child.id,
      role: "assistant",
      parts: [
        { type: "text", text: "This completed result must not outrank parent cancellation." },
      ],
    });
    const store = new SqliteExecutionEvidenceStore(f.database);
    setRecoveryTeamSnapshot(f.repository, parent.runId, f.session.id, ["cancel-child"]);
    const started = advanceBinding(
      store,
      insertBinding(store, parent.runId, f.session.id, "cancel-child"),
      { childSessionId: child.id, childRunId: childRun.runId },
    );

    const recovered = recoverTeamMemberBindings({
      store,
      getRun: (runId) => runtime.getRun(runId),
      cancellationRequested: true,
      reason: "Parent run was cancelled.",
    });

    expect(recovered).toMatchObject({
      examined: 1,
      changed: 1,
      cancelled: 1,
      settled: 0,
      failures: [],
    });
    expect(store.getTeamMemberBinding(started.id)).toMatchObject({
      state: "cancelled",
      childSessionId: child.id,
      childRunId: childRun.runId,
      result: {
        outcome: "cancelled",
        resultRef: `child-run:${childRun.runId}`,
      },
    });
  });
});
