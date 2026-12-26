import { describe, expect, it, vi } from "vitest";
import { HISTORY_IMPORT_BYTE_BUDGET, HISTORY_IMPORT_MAX_SESSIONS } from "../shared/history-import";
import { IPC_CHANNELS, type MingshenDesktopApi } from "../shared/ipc";
import { STARTUP_PRESENTATION_CHANNELS } from "../shared/startup-presentation";

const electron = vi.hoisted(() => ({
  listeners: new Map<string, (...args: unknown[]) => void>(),
  exposed: new Map<string, unknown>(),
  invoke: vi.fn(),
  send: vi.fn(),
  sendSync: vi.fn(),
}));

vi.mock("electron", () => ({
  contextBridge: {
    exposeInMainWorld: (name: string, api: unknown) => electron.exposed.set(name, api),
  },
  ipcRenderer: {
    invoke: electron.invoke,
    on: (channel: string, listener: (...args: unknown[]) => void) =>
      electron.listeners.set(channel, listener),
    removeListener: (channel: string, listener: (...args: unknown[]) => void) => {
      if (electron.listeners.get(channel) === listener) electron.listeners.delete(channel);
    },
    send: electron.send,
    sendSync: electron.sendSync,
  },
}));

import "./index";

describe("chat stop preload", () => {
  it("preserves the targeted run result and the legacy session stop", async () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    electron.invoke.mockReset().mockResolvedValueOnce(false).mockResolvedValueOnce(undefined);
    await expect(api.stopChat("session", "run")).resolves.toBe(false);
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.chatStop, "session", "run");
    await expect(api.stopChat("session")).resolves.toBeUndefined();
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.chatStop, "session", undefined);
  });
});

describe("startup paint preload", () => {
  it("uses the dedicated one-way startup paint acknowledgement", () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    electron.send.mockClear();
    api.reportStartupPainted();
    expect(electron.send).toHaveBeenLastCalledWith(STARTUP_PRESENTATION_CHANNELS.rendererPainted);
  });
});

describe("Goal bridge preload", () => {
  it("forwards only the selected conversation and revision-fenced Goal operations", async () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    electron.invoke.mockReset().mockResolvedValue([]);
    await api.listGoals("session-1");
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.goalsList, "session-1");
    await api.getGoal("session-1", "goal-1");
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.goalGet, "session-1", "goal-1");
    await api.getGoalCompletionDecision("session-1", "run-1");
    expect(electron.invoke).toHaveBeenLastCalledWith(
      IPC_CHANNELS.goalCompletionDecisionGet,
      "session-1",
      "run-1",
    );
    await api.getGoalManualEvidenceContext("session-1", "run-1");
    expect(electron.invoke).toHaveBeenLastCalledWith(
      IPC_CHANNELS.goalManualEvidenceContext,
      "session-1",
      "run-1",
    );
    const manualEvidence = {
      sessionId: "session-1",
      goalId: "goal-1",
      runId: "run-1",
      expectedGoalRevision: 2,
      expectedAcceptanceContractSha256: "a".repeat(64),
      criterionId: "criterion-1",
      expectedCriterionRevision: 1,
      verdict: "passed" as const,
      summary: "Opened the workbook and verified totals.",
    };
    await api.submitGoalManualEvidence(manualEvidence);
    expect(electron.invoke).toHaveBeenLastCalledWith(
      IPC_CHANNELS.goalManualEvidenceSubmit,
      manualEvidence,
    );
    const proposal = {
      sessionId: "session-1",
      objective: "Agent-proposed Goal",
      constraints: [],
      acceptanceCriteria: [],
      budget: {},
    };
    await api.proposeGoal(proposal);
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.goalPropose, proposal);
    const confirmation = {
      sessionId: "session-1",
      goalId: "goal-1",
      expectedRevision: 1,
    };
    await api.confirmGoalProposal(confirmation);
    expect(electron.invoke).toHaveBeenLastCalledWith(
      IPC_CHANNELS.goalConfirmProposal,
      confirmation,
    );
    const update = {
      sessionId: "session-1",
      goalId: "goal-1",
      expectedRevision: 2,
      input: {
        objective: "Ship",
        constraints: [],
        acceptanceCriteria: [],
        budget: {},
      },
    };
    await api.updateGoal(update);
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.goalUpdate, update);
    const status = {
      sessionId: "session-1",
      goalId: "goal-1",
      expectedRevision: 3,
      action: "pause" as const,
    };
    await api.setGoalStatus(status);
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.goalSetStatus, status);
  });
});

describe("plan approval preload", () => {
  it("forwards approval operations with their revision, digest and approval key", async () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    const view = { mode: { mode: "plan" }, gate: { status: "missing" }, approval: null };
    electron.invoke.mockReset().mockResolvedValue(view);

    await expect(api.getPlanApproval("session-1")).resolves.toEqual(view);
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.planApprovalGet, "session-1");
    const mode = { sessionId: "session-1", mode: "plan" as const };
    await api.setPlanMode(mode);
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.planModeSet, mode);
    const approval = {
      sessionId: "session-1",
      expectedGeneration: 3,
      expectedRevision: 7,
      expectedDefinitionSha256: "a".repeat(64),
    };
    await api.approvePlan(approval);
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.planApprovalApprove, approval);
    const revoke = { sessionId: "session-1", expectedApprovalKey: "approval-key" };
    await api.revokePlanApproval(revoke);
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.planApprovalRevoke, revoke);
    expect(electron.invoke).toHaveBeenCalledTimes(4);
  });
});

describe("Run settlement recovery preload", () => {
  it("forwards bounded list and explicit recovery inputs through dedicated channels", async () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    electron.invoke
      .mockReset()
      .mockResolvedValueOnce({
        items: [],
        offset: 40,
        limit: 20,
        total: 0,
      })
      .mockResolvedValueOnce({
        outcome: "settled",
      });
    await api.listRunSettlementRecoveries({ sessionId: "session-1", limit: 20, offset: 40 });
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.runSettlementRecoveryList, {
      sessionId: "session-1",
      limit: 20,
      offset: 40,
    });
    await api.listRunSettlementRecoveries();
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.runSettlementRecoveryList, {});

    const input = {
      runId: "run-1",
      expectedRevision: 4,
      observedPhase: "tools_settled" as const,
      reason: "Verified the persisted tool result is incomplete.",
      confirmed: true as const,
      queueDispatchNotSent: {
        itemId: "queue-1",
        requestId: "request-1",
        confirmed: true as const,
      },
    };
    await api.resolveRunSettlementRecovery(input);
    expect(electron.invoke).toHaveBeenLastCalledWith(
      IPC_CHANNELS.runSettlementRecoveryResolve,
      input,
    );
    await api.retryRunSettlementRecovery({
      runId: "run-1",
      expectedRevision: 4,
    });
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.runSettlementRecoveryRetry, {
      runId: "run-1",
      expectedRevision: 4,
    });
  });
});

describe("snapshot management preload", () => {
  it("forwards workspace selection, deletion and retention through dedicated channels", async () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    const workspace = "C:\\Synthetic\\Project";
    const id = "01234567-89ab-cdef-0123-456789abcdef";
    const retention = { retentionDays: 30 };
    electron.invoke.mockReset().mockResolvedValue(undefined);
    await api.listSnapshotWorkspaces();
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.snapshotWorkspacesList);
    await api.listWorkspaceSnapshots(workspace);
    expect(electron.invoke).toHaveBeenLastCalledWith(
      IPC_CHANNELS.workspaceSnapshotsList,
      workspace,
    );
    await api.deleteSnapshot(id, workspace);
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.snapshotDelete, id, workspace);
    await api.getSnapshotRetention();
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.snapshotRetentionGet);
    await api.setSnapshotRetention(retention);
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.snapshotRetentionSet, retention);
  });
});

describe("trajectory metadata preload", () => {
  it("forwards metadata and exact payload lookups through dedicated channels", async () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    electron.invoke.mockReset().mockResolvedValue([]);

    const cursor = { createdAt: "2026-01-01", sequence: 1, rowId: 1, snapshotRowId: 3 };
    await api.listTrajectoryHeaders("session-1", cursor);
    expect(electron.invoke).toHaveBeenLastCalledWith(
      IPC_CHANNELS.trajectoryHeaders,
      "session-1",
      cursor,
    );

    await api.getTrajectoryPayload("session-1", "run-1", "event-1", 2);
    expect(electron.invoke).toHaveBeenLastCalledWith(
      IPC_CHANNELS.trajectoryPayload,
      "session-1",
      "run-1",
      "event-1",
      2,
    );
  });
});

describe("bounded session history and project labels preload", () => {
  it("forwards page, raw text and display-name inputs without exposing storage", async () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    const page = { sessionId: "fixture", beforeSeq: 501, includeQuestions: true };
    electron.invoke.mockReset().mockResolvedValue({ messages: [] });
    await api.getSessionMessagePage(page);
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.sessionMessagePage, page);
    const text = { sessionId: "fixture", messageId: "message", offset: 65536 };
    await api.getSessionMessageText(text);
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.sessionMessageText, text);
    const attachment = { sessionId: "fixture", messageId: "message", partIndex: 1 };
    await api.getSessionMessageAttachment(attachment);
    expect(electron.invoke).toHaveBeenLastCalledWith(
      IPC_CHANNELS.sessionMessageAttachment,
      attachment,
    );
    const name = { workspacePath: "C:\\Synthetic\\Project", displayName: "Release review" };
    await api.setProjectDisplayName(name);
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.projectDisplayNameSet, name);
  });
});

describe("local model import preload", () => {
  it("forwards only the requested scan configuration", async () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    const input = { sources: ["codex", "magpie"] as const };
    const response = {
      scanId: "opaque-scan",
      expiresAt: "2099-01-01",
      candidates: [],
      sources: [],
    };
    electron.invoke.mockReset().mockResolvedValue(response);
    await expect(api.scanLocalModels({ sources: [...input.sources] })).resolves.toEqual(response);
    expect(electron.invoke).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.localModelsScan, input);
  });

  it("imports by opaque candidate identifiers and selected model ids", async () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    const input = {
      scanId: "opaque-scan",
      selections: [{ candidateId: "opaque-provider", modelIds: ["model-a"] }],
    };
    electron.invoke.mockReset().mockResolvedValue({ createdProviders: 1, createdModels: 1 });
    await api.importLocalModels(input);
    expect(electron.invoke).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.localModelsImport, input);
  });

  it("lets the main process choose a source configuration file", async () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    electron.invoke.mockReset().mockResolvedValue(null);
    await expect(api.chooseLocalModelFile("ccswitch")).resolves.toBeNull();
    expect(electron.invoke).toHaveBeenCalledExactlyOnceWith(
      IPC_CHANNELS.localModelsChooseFile,
      "ccswitch",
    );
  });
});

describe("history import preload", () => {
  it("forwards a scan and imports only opaque identifiers", async () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    const input = { sources: ["codex", "claude_code"] as const };
    electron.invoke.mockReset().mockResolvedValue({ scanId: "scan-history", candidates: [] });
    await api.scanLocalHistory({ sources: [...input.sources] });
    expect(electron.invoke).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.historyImportScan, input);
    electron.invoke.mockReset().mockResolvedValue({ imported: 1 });
    const selected = { scanId: "scan-history", candidateIds: ["opaque-history"] };
    await api.importLocalHistory(selected);
    expect(electron.invoke).toHaveBeenCalledExactlyOnceWith(
      IPC_CHANNELS.historyImportApply,
      selected,
    );
  });

  it("forwards an operation identifier with scanning, importing and cancellation", async () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    const operationId = "a1b2c3d4-1234-4abc-8def-123456789abc";
    electron.invoke.mockReset().mockResolvedValue({ cancelled: true });
    const scan = { sources: ["codex"] as const, operationId };
    await api.scanLocalHistory({ ...scan, sources: [...scan.sources] });
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.historyImportScan, scan);
    const selected = { scanId: "scan-history", candidateIds: ["candidate"], operationId };
    await api.importLocalHistory(selected);
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.historyImportApply, selected);
    await expect(api.cancelLocalHistory(operationId)).resolves.toEqual({ cancelled: true });
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.historyImportCancel, operationId);
  });

  it("forwards only validated, bounded progress and removes its listener", () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    const listener = vi.fn();
    const unsubscribe = api.onHistoryImportProgress(listener);
    const receive = electron.listeners.get(IPC_CHANNELS.historyImportProgress);
    expect(receive).toBeDefined();
    const progress = {
      operationId: "a1b2c3d4-1234-4abc-8def-123456789abc",
      phase: "scan",
      stage: "parse",
      source: "codex",
      bytesProcessed: 500,
      byteBudget: HISTORY_IMPORT_BYTE_BUDGET,
      copiedBytes: 200,
      sessions: 4,
      messages: 20,
      completed: 0,
      total: null,
    };
    receive?.({}, { ...progress, unexpected: "not forwarded" });
    expect(listener).toHaveBeenCalledExactlyOnceWith(progress);
    listener.mockClear();
    for (const invalid of [
      null,
      [],
      { ...progress, operationId: "not-a-uuid" },
      { ...progress, phase: "other" },
      { ...progress, stage: "other" },
      { ...progress, stage: "write" },
      { ...progress, phase: "import", stage: "parse" },
      { ...progress, source: "other" },
      { ...progress, source: undefined },
      { ...progress, byteBudget: 100 },
      { ...progress, bytesProcessed: -1 },
      { ...progress, bytesProcessed: Number.NaN },
      { ...progress, bytesProcessed: HISTORY_IMPORT_BYTE_BUDGET + 1 },
      { ...progress, copiedBytes: Number.POSITIVE_INFINITY },
      { ...progress, copiedBytes: 1.5 },
      { ...progress, sessions: HISTORY_IMPORT_MAX_SESSIONS + 1 },
      { ...progress, messages: 5_000_001 },
      { ...progress, recordsProcessed: -1 },
      { ...progress, recordsProcessed: 1.5 },
      { ...progress, recordsProcessed: Number.MAX_SAFE_INTEGER + 1 },
      { ...progress, recordsProcessed: Number.NaN },
      { ...progress, completed: 2, total: 1 },
      { ...progress, total: undefined },
    ])
      receive?.({}, invalid);
    expect(listener).not.toHaveBeenCalled();
    const boundary = {
      ...progress,
      phase: "import",
      stage: "write",
      source: null,
      bytesProcessed: HISTORY_IMPORT_BYTE_BUDGET,
      copiedBytes: HISTORY_IMPORT_BYTE_BUDGET,
      sessions: HISTORY_IMPORT_MAX_SESSIONS,
      messages: 5_000_000,
      recordsProcessed: Number.MAX_SAFE_INTEGER,
      completed: HISTORY_IMPORT_MAX_SESSIONS,
      total: HISTORY_IMPORT_MAX_SESSIONS,
    };
    receive?.({}, boundary);
    expect(listener).toHaveBeenCalledExactlyOnceWith(boundary);
    unsubscribe();
    expect(electron.listeners.has(IPC_CHANNELS.historyImportProgress)).toBe(false);
  });

  it("keeps file and directory selection explicit", async () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    electron.invoke.mockReset().mockResolvedValue(null);
    await expect(api.chooseLocalHistoryPath("zcode")).resolves.toBeNull();
    expect(electron.invoke).toHaveBeenLastCalledWith(
      IPC_CHANNELS.historyImportChoosePath,
      "zcode",
      "directory",
    );
    await api.chooseLocalHistoryPath("claude_code", "file");
    expect(electron.invoke).toHaveBeenLastCalledWith(
      IPC_CHANNELS.historyImportChoosePath,
      "claude_code",
      "file",
    );
  });
});

describe("companion navigation preload", () => {
  it("forwards preflight synchronously and accepts only an explicit true", () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    electron.sendSync.mockReset();
    electron.sendSync.mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValueOnce(1);
    expect(api.preflightCompanionSessionNavigation("request", "session")).toBe(true);
    expect(electron.sendSync).toHaveBeenLastCalledWith(
      IPC_CHANNELS.companionSessionNavigationPreflight,
      "request",
      "session",
    );
    expect(api.preflightCompanionSessionNavigation("request", "session")).toBe(false);
    expect(api.preflightCompanionSessionNavigation("request", "session")).toBe(false);
  });
});

describe("image asset export preload", () => {
  it("requests export by asset ID only so the main process owns the save dialog", async () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    electron.invoke.mockReset().mockResolvedValue("C:\\Users\\Test\\image.png");

    await expect(api.exportImageStudioAsset("asset-id")).resolves.toBe(
      "C:\\Users\\Test\\image.png",
    );
    expect(electron.invoke).toHaveBeenCalledWith(IPC_CHANNELS.imageStudioExportAsset, "asset-id");
    expect(electron.invoke.mock.calls[0]).toHaveLength(2);
  });

  it("opens a pending remote image by its opaque identifier without passing a URL", async () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    electron.invoke.mockReset().mockResolvedValue(undefined);
    const input = { id: "remote-image-id", requestId: "open-remote-request" };

    await api.openImageStudioRemoteImage(input);

    expect(electron.invoke).toHaveBeenCalledExactlyOnceWith(
      IPC_CHANNELS.imageStudioRemoteOpenExternal,
      input,
    );
    expect(electron.invoke.mock.calls[0]).toHaveLength(2);
  });
});

describe("composer flush preload", () => {
  it("forwards a target and preserves legacy unscoped requests", () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    const receive = electron.listeners.get(IPC_CHANNELS.composerDraftFlushRequest);
    const listener = vi.fn();
    const unsubscribe = api.onComposerDraftFlush(listener);
    receive?.({}, "target-request", "save", "target-chat");
    expect(listener).toHaveBeenLastCalledWith("target-request", "save", "target-chat");
    receive?.({}, "old-request", "shutdown");
    expect(listener).toHaveBeenLastCalledWith("old-request", "shutdown", undefined);
    unsubscribe();
  });

  it("does not broaden malformed targets into unscoped flushes", () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    const receive = electron.listeners.get(IPC_CHANNELS.composerDraftFlushRequest);
    const listener = vi.fn();
    const unsubscribe = api.onComposerDraftFlush(listener);
    for (const target of [null, "", "a".repeat(129), 7])
      receive?.({}, "bad-request", "save", target);
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("acknowledges before renderer listeners exist", () => {
    electron.send.mockClear();
    const receive = electron.listeners.get(IPC_CHANNELS.composerDraftFlushRequest);
    receive?.({}, "early-request", "save", "target-chat");
    expect(electron.send).toHaveBeenCalledWith(IPC_CHANNELS.composerDraftFlushAck, "early-request");
  });
});

describe("quick chat transition preload", () => {
  it("holds a request for a renderer that mounts after the early acknowledgement", () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    const receive = electron.listeners.get(IPC_CHANNELS.quickChatTransition);
    const listener = vi.fn();
    electron.send.mockClear();
    receive?.({}, "early-lock", true);
    expect(electron.send).toHaveBeenCalledWith(IPC_CHANNELS.quickChatTransitionAck, "early-lock");
    const unsubscribe = api.onQuickChatTransition(listener);
    expect(listener).toHaveBeenCalledWith("early-lock", true);
    receive?.({}, "early-lock", false);
    expect(listener).toHaveBeenLastCalledWith("early-lock", false);
    unsubscribe();
  });

  it("rejects malformed messages and ignores release of an older lock", () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    const receive = electron.listeners.get(IPC_CHANNELS.quickChatTransition);
    const listener = vi.fn();
    const unsubscribe = api.onQuickChatTransition(listener);
    receive?.({}, "", true);
    receive?.({}, null, true);
    receive?.({}, "malformed", "true");
    expect(listener).not.toHaveBeenCalled();
    receive?.({}, "first", true);
    receive?.({}, "second", true);
    receive?.({}, "first", false);
    expect(listener).toHaveBeenCalledTimes(2);
    receive?.({}, "second", false);
    expect(listener).toHaveBeenLastCalledWith("second", false);
    unsubscribe();
  });

  it("forwards renderer acknowledgement and error", () => {
    const api = electron.exposed.get("mingshen") as MingshenDesktopApi;
    electron.send.mockClear();
    api.acknowledgeQuickChatTransition("lock-id", "not ready");
    expect(electron.send).toHaveBeenCalledWith(
      IPC_CHANNELS.quickChatTransitionAck,
      "lock-id",
      "not ready",
    );
  });
});
