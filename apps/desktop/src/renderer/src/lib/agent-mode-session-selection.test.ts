import { describe, expect, it, vi } from "vitest";
import type { AgentMode, SessionView } from "../../../shared/domain";
import appSource from "../App.tsx?raw";
import { findAgentModeSession, modeForSession } from "./agent-mode-session-selection";
import {
  respondToCompanionNavigation,
  SessionSelectionSequence,
} from "./companion-session-navigation";

function session(id: string, mode: AgentMode, options: Partial<SessionView> = {}): SessionView {
  return {
    id,
    agentMode: mode,
    archived: false,
    parentSessionId: null,
    workspacePath: "C:\\project",
    ...options,
  } as SessionView;
}

describe("independent Agent mode session selection", () => {
  it("restores each mode's own session while three sessions overlap", () => {
    const sessions = [
      session("code", "code", { status: "running" }),
      session("work", "work", { status: "waiting_approval" }),
      session("chat", "chat", { status: "running" }),
      session("older-code", "code"),
    ];
    const remembered: Record<AgentMode, string> = { code: "code", work: "work", chat: "chat" };
    const originals = structuredClone(sessions);
    for (const mode of ["code", "work", "chat", "work", "code"] as const) {
      const selected = findAgentModeSession(sessions, mode, remembered[mode], null);
      expect(selected?.id).toBe(remembered[mode]);
      expect(selected?.agentMode).toBe(mode);
    }
    expect(sessions).toEqual(originals);
  });

  it("prefers a remembered conversation over a different workspace or a newer root", () => {
    const remembered = session("old", "work", { workspacePath: "D:\\other" });
    const root = session("new", "work");
    expect(
      findAgentModeSession([root, remembered], "work", remembered.id, root.workspacePath),
    ).toBe(remembered);
  });

  it("finds only a compatible root when the mode has no valid remembered selection", () => {
    const code = session("code", "code");
    const archived = session("archived", "work", { archived: true });
    const child = session("child", "work", { parentSessionId: "root" });
    const elsewhere = session("elsewhere", "work", { workspacePath: "D:\\other" });
    const local = session("local", "work");
    const sessions = [code, archived, child, elsewhere, local];
    for (const remembered of [undefined, code.id, archived.id, "deleted"]) {
      expect(findAgentModeSession(sessions, "work", remembered, local.workspacePath)).toBe(local);
    }
    expect(findAgentModeSession([code, child], "work", undefined, null)).toBeNull();
    expect(findAgentModeSession(sessions, "chat", undefined, null)).toBeNull();
    expect(findAgentModeSession(sessions, "work", child.id, null)).toBe(child);
  });

  it("does not convert an existing conversation when the requested mode is empty", () => {
    const code = session("code", "code", { status: "running" });
    const before = structuredClone(code);
    expect(findAgentModeSession([code], "work", undefined, code.workspacePath)).toBeNull();
    expect(code).toEqual(before);
    expect(
      modeForSession({ id: "legacy", archived: false, parentSessionId: null, workspacePath: null }),
    ).toBe("code");
  });

  it.each(["code", "work", "chat"] as const)(
    "invalidates an old asynchronous lookup before navigating to %s",
    async (mode) => {
      const sequence = new SessionSelectionSequence();
      let finish!: (value: SessionView | null) => void;
      const oldLookup = new Promise<SessionView | null>((resolve) => {
        finish = resolve;
      });
      const commit = vi.fn();
      const claim = vi.fn(() => true);
      const report = vi.fn(async () => undefined);
      const pending = respondToCompanionNavigation({
        requestId: "old-request",
        sessionId: "old-session",
        sequence,
        knownSession: () => undefined,
        loadSession: () => oldLookup,
        navigationFailure: () => null,
        preflight: () => true,
        claim,
        commit,
        report,
      });
      const target = session("current", mode, { status: "running" });
      const targetSelection = sequence.begin();
      expect(findAgentModeSession([target], mode, target.id, null)).toBe(target);
      finish(session("old-session", "chat"));
      await pending;
      expect(targetSelection()).toBe(true);
      expect(claim).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
      expect(report).toHaveBeenCalledWith({
        requestId: "old-request",
        accepted: false,
        reason: "failed",
      });
    },
  );

  it("wires mode changes to synchronous navigation rather than a global busy or session mutation", () => {
    const changeMode = appSource
      .split("const changeAgentMode =")[1]
      ?.split("const createWorkspaceSession")[0];
    expect(changeMode).toBeDefined();
    expect(changeMode).toContain("findAgentModeSession(");
    expect(changeMode).toContain("chatBatchBusyRef.current");
    expect(changeMode).toContain(
      'allowSessionNavigation(target?.id ?? null, target, surface !== "conversation")',
    );
    expect(changeMode).toContain("sessionSelectionSequence.current.begin()");
    expect(changeMode).not.toContain("activeTaskRunning");
    expect(changeMode).not.toContain("updateSession(");
    expect(changeMode).not.toContain("await");
    expect(appSource).toContain("onMode={changeAgentMode}");
    expect(appSource).toContain("key={selectedSessionId}");
  });
});
