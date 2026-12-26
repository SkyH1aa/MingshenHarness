import { DOMImplementation } from "@xmldom/xmldom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentTeamView, SessionAgentTeamSelection } from "../../../shared/agent-team";
import type { AgentProfileView, ChatStreamEvent } from "../../../shared/domain";
import type { BotCommand, BotResponse } from "../../../shared/team-bots/bot-work";
import { newTeamBot } from "../../../shared/team-bots/team-bot";
import { AgentTeamControls } from "./AgentTeamControls";
import { AgentTeamEditor } from "./AgentTeamEditor";
import TeamBotPanel from "./TeamBotPanel";

const dialogs = vi.hoisted(() => ({ confirm: vi.fn(async () => true) }));
vi.mock("../i18n/index", () => ({ useLocale: () => "en", tr: (source: string) => source }));
vi.mock("../i18n/runtime", () => ({ runtimeText: (source: string) => source }));
vi.mock("./DialogProvider", () => ({ useDialog: () => dialogs }));

const profile: AgentProfileView = {
  id: "reader",
  name: "Researcher",
  description: "",
  role: "subagent",
  instructions: "",
  modelId: null,
  readOnly: true,
  builtin: false,
  enabled: true,
  hidden: false,
  sourcePath: null,
  permissions: {},
  toolAllowlist: [],
  temperature: null,
  topP: null,
  maxSteps: null,
  color: null,
  createdAt: "2026-12-04T00:00:00Z",
  updatedAt: "2026-12-04T00:00:00Z",
};
const team: AgentTeamView = {
  id: "team-1",
  name: "Research team",
  description: "Existing team",
  rules: "Review sources",
  members: [{ id: "member-1", agentProfileId: "reader", role: "Research", rules: "Read only" }],
  revision: 3,
  createdAt: "2026-12-04T00:00:00Z",
  updatedAt: "2026-12-04T00:00:00Z",
};
const selection = (patch: Partial<SessionAgentTeamSelection> = {}): SessionAgentTeamSelection => ({
  sessionId: "session-1",
  enabled: false,
  teamId: team.id,
  updatedAt: null,
  ...patch,
});
const deferred = <Value>() => {
  let resolve!: (value: Value) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<Value>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
};

describe("conversation team control lifecycle", () => {
  let root: Root;
  let body: HTMLBodyElement;
  let container: HTMLDivElement;
  let active: globalThis.Element | null;
  let runtimeListeners: Set<(event: ChatStreamEvent) => void>;
  let bridge: {
    teamBot: ReturnType<typeof vi.fn<(id: string, command: BotCommand) => Promise<BotResponse>>>;
    listAgentTeams: ReturnType<typeof vi.fn<() => Promise<AgentTeamView[]>>>;
    getSessionAgentTeam: ReturnType<
      typeof vi.fn<(id: string) => Promise<SessionAgentTeamSelection>>
    >;
    setSessionAgentTeam: ReturnType<
      typeof vi.fn<(input: SessionAgentTeamSelection) => Promise<SessionAgentTeamSelection>>
    >;
    saveAgentTeam: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<AgentTeamView>>>;
    removeAgentTeam: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<void>>>;
  };

  const reactProps = (element: globalThis.Element) => {
    const property = Object.keys(element).find((key) => key.startsWith("__reactProps"));
    if (!property) throw new Error("Element has no React event props");
    return (element as unknown as Record<string, Record<string, (event?: unknown) => void>>)[
      property
    ] as Record<string, (event?: unknown) => void>;
  };
  const find = (testId: string) =>
    Array.from(body.getElementsByTagName("*")).find(
      (element) => element.getAttribute("data-testid") === testId,
    ) as HTMLElement | undefined;
  const required = (testId: string) => {
    const element = find(testId);
    if (!element) throw new Error(`Missing ${testId}`);
    return element;
  };
  const click = async (testId: string) => act(async () => reactProps(required(testId)).onClick?.());
  const change = async (testId: string, patch: Record<string, unknown>) =>
    act(async () => reactProps(required(testId)).onChange?.({ target: patch }));
  const submit = async () =>
    act(async () =>
      reactProps(required("agent-team-editor")).onSubmit?.({
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      }),
    );
  const render = async (element: ReactElement) => act(async () => root.render(element));
  const controls = (patch: Partial<Parameters<typeof AgentTeamControls>[0]> = {}) =>
    createElement(AgentTeamControls, {
      onSelectSession: vi.fn(),
      sessionId: "session-1",
      profiles: [profile],
      mode: "code",
      running: false,
      queuedPromptCount: 0,
      ...patch,
    });
  const editor = (patch: Partial<Parameters<typeof AgentTeamEditor>[0]> = {}) =>
    createElement(AgentTeamEditor, {
      teams: [team],
      profiles: [profile],
      mode: "code",
      selectedTeamId: team.id,
      enabled: false,
      running: false,
      queuedPromptCount: 0,
      onSave: bridge.saveAgentTeam,
      onUse: vi.fn(async () => undefined),
      onRemove: bridge.removeAgentTeam,
      onClose: vi.fn(),
      ...patch,
    });

  beforeEach(async () => {
    active = null;
    runtimeListeners = new Set();
    dialogs.confirm.mockReset().mockResolvedValue(true);
    bridge = {
      teamBot: vi.fn(async () => ({ bots: [], models: [] })),
      listAgentTeams: vi.fn(async () => [team]),
      getSessionAgentTeam: vi.fn(async (id) => selection({ sessionId: id })),
      setSessionAgentTeam: vi.fn(async (input) => selection(input)),
      saveAgentTeam: vi.fn(async () => ({ ...team, revision: 4 })),
      removeAgentTeam: vi.fn(async () => undefined),
    };
    const page = new DOMImplementation().createDocument("http://www.w3.org/1999/xhtml", "html");
    const create = page.createElementNS.bind(page);
    const browser = Object.assign(new EventTarget(), {
      document: page,
      HTMLIFrameElement: class {},
      mingshen: {
        ...bridge,
        onRuntimeEvent: (listener: (event: ChatStreamEvent) => void) => {
          runtimeListeners.add(listener);
          return () => runtimeListeners.delete(listener);
        },
      },
    });
    const prepare = <Target extends globalThis.Element>(element: Target): Target => {
      const target = new EventTarget();
      Object.defineProperties(element, {
        addEventListener: { value: target.addEventListener.bind(target) },
        removeEventListener: { value: target.removeEventListener.bind(target) },
        style: { value: { setProperty: vi.fn(), removeProperty: vi.fn() } },
        options: { get: () => element.getElementsByTagName("option") },
        isConnected: { get: () => true },
        getClientRects: { value: () => [{}] },
        focus: { value: () => (active = element) },
        contains: {
          value: (candidate: Node | null) => {
            for (let ancestor = candidate; ancestor; ancestor = ancestor.parentNode)
              if (ancestor === element) return true;
            return false;
          },
        },
      });
      return element;
    };
    Object.defineProperties(page, {
      createElement: {
        value: (tag: string) => prepare(create("http://www.w3.org/1999/xhtml", tag)),
      },
      createElementNS: {
        value: (namespace: string | null, tag: string) => prepare(create(namespace, tag)),
      },
      defaultView: { value: browser },
      activeElement: { get: () => active ?? page.documentElement },
      addEventListener: { value: vi.fn() },
      removeEventListener: { value: vi.fn() },
    });
    body = page.createElement("body");
    Object.defineProperty(page, "body", { value: body });
    page.documentElement.appendChild(body);
    container = page.createElement("div");
    body.appendChild(container);
    vi.stubGlobal("window", browser);
    vi.stubGlobal("document", page);
    vi.stubGlobal("HTMLElement", container.constructor);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const { createRoot } = await import("react-dom/client");
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("creates a Bot from a template, saves private memory and opens the history and trigger views", async () => {
    const bot = {
      ...newTeamBot(profile.id),
      id: "bot",
      name: "Ada",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    };
    bridge.teamBot.mockImplementation(async (_id, action) => {
      if (action.kind === "save")
        return { bot: { ...bot, ...action.input.draft }, bots: [{ ...bot, description: "" }] };
      if (action.kind === "triggers") return { triggers: [] };
      return { bots: [], models: [] };
    });
    await render(
      createElement(TeamBotPanel, {
        sessionId: "session-1",
        profiles: [profile],
        mode: "code",
        onClose: vi.fn(),
        onTeams: vi.fn(),
        onSelectSession: vi.fn(),
      }),
    );
    await change("bot-template", { value: "issue-triage" });
    await change("bot-name", { value: "Ada" });
    await click("bot-tab-memory");
    await change("bot-memory", { value: "Only Ada" });
    await click("bot-save");
    expect(bridge.teamBot).toHaveBeenCalledWith("session-1", {
      kind: "save",
      input: {
        draft: expect.objectContaining({
          name: "Ada",
          memory: "Only Ada",
          templateId: "issue-triage",
        }),
      },
    });
    await click("bot-tab-work");
    expect(required("bot-home").textContent).toContain("Home");
    await click("bot-tab-triggers");
    await click("bot-trigger-new");
    await change("bot-trigger-name", { value: "Review" });
    await change("bot-trigger-prompt", { value: "Find new items" });
    await click("bot-trigger-save");
    expect(bridge.teamBot).toHaveBeenCalledWith("session-1", {
      kind: "triggerSave",
      input: expect.objectContaining({
        name: "Review",
        prompt: "Find new items",
        enabled: false,
        botId: "bot",
      }),
    });
  });

  it("binds enable and disable to this conversation without disabling controls during an active run", async () => {
    await render(controls({ running: true, queuedPromptCount: 2 }));
    expect(required("agent-team-toggle").hasAttribute("disabled")).toBe(false);
    expect(required("agent-team-next-run").textContent).toContain("next turn");
    await change("agent-team-toggle", { checked: true });
    expect(bridge.setSessionAgentTeam).toHaveBeenLastCalledWith({
      sessionId: "session-1",
      teamId: "team-1",
      enabled: true,
    });
    expect(required("agent-team-toggle").getAttribute("aria-checked")).toBe("true");
    await change("agent-team-toggle", { checked: false });
    expect(bridge.setSessionAgentTeam).toHaveBeenLastCalledWith({
      sessionId: "session-1",
      teamId: "team-1",
      enabled: false,
    });
  });

  it("opening and cancelling configuration never saves or enables a team", async () => {
    await render(controls());
    const trigger = required("agent-team-open");
    trigger.focus();
    await click("agent-team-open");
    expect(find("agent-team-editor")).toBeDefined();
    expect(active).toBe(required("agent-team-name"));
    await change("agent-team-name", { value: "Unsaved change" });
    await click("agent-team-cancel");
    expect(find("agent-team-editor")).toBeUndefined();
    expect(active).toBe(trigger);
    expect(bridge.saveAgentTeam).not.toHaveBeenCalled();
    expect(bridge.setSessionAgentTeam).not.toHaveBeenCalled();
  });

  it("saves definitions with their revision and uses a separate explicit conversation activation", async () => {
    await render(controls({ queuedPromptCount: 1 }));
    expect(required("agent-team-next-run").textContent).toContain("reconfirmed");
    await click("agent-team-open");
    await click("agent-team-save-only");
    expect(bridge.saveAgentTeam).toHaveBeenCalledWith(
      expect.objectContaining({ id: "team-1", expectedRevision: 3 }),
      "session-1",
    );
    expect(bridge.setSessionAgentTeam).not.toHaveBeenCalled();
    expect(find("agent-team-editor")).toBeUndefined();
    await click("agent-team-open");
    await submit();
    expect(bridge.setSessionAgentTeam).toHaveBeenCalledWith({
      sessionId: "session-1",
      teamId: "team-1",
      enabled: true,
    });
  });

  it("keeps a deleted selected team visible and lets the user disable instead of silently falling back", async () => {
    bridge.listAgentTeams.mockResolvedValue([]);
    bridge.getSessionAgentTeam.mockResolvedValue(selection({ enabled: true, teamId: "removed" }));
    await render(controls());
    expect(required("agent-team-toggle").getAttribute("aria-checked")).toBe("true");
    expect(required("agent-team-error").textContent).toContain("deleted");
    expect(bridge.setSessionAgentTeam).not.toHaveBeenCalled();
    await change("agent-team-toggle", { checked: false });
    expect(bridge.setSessionAgentTeam).toHaveBeenCalledWith({
      sessionId: "session-1",
      teamId: "removed",
      enabled: false,
    });
  });

  it("drops stale reads from the old session and refreshes only current-session events", async () => {
    const old = deferred<SessionAgentTeamSelection>();
    bridge.getSessionAgentTeam.mockImplementation((id) =>
      id === "session-1"
        ? old.promise
        : Promise.resolve(selection({ sessionId: id, enabled: true })),
    );
    await render(controls());
    await render(controls({ sessionId: "session-2" }));
    await act(async () => old.resolve(selection({ enabled: false })));
    expect(required("agent-team-toggle").getAttribute("aria-checked")).toBe("true");
    const before = bridge.listAgentTeams.mock.calls.length;
    await act(async () => {
      for (const listener of runtimeListeners)
        listener({ type: "session_updated", session: { id: "session-1" } } as ChatStreamEvent);
    });
    expect(bridge.listAgentTeams).toHaveBeenCalledTimes(before);
    await act(async () => {
      for (const listener of runtimeListeners)
        listener({ type: "session_updated", session: { id: "session-2" } } as ChatStreamEvent);
    });
    expect(bridge.listAgentTeams).toHaveBeenCalledTimes(before + 1);
  });

  it("invalidates an older focus refresh when a conversation binding write starts", async () => {
    await render(controls());
    const stale = deferred<SessionAgentTeamSelection>();
    bridge.getSessionAgentTeam.mockReturnValueOnce(stale.promise);
    await act(async () => window.dispatchEvent(new Event("focus")));
    await change("agent-team-toggle", { checked: true });
    await act(async () => stale.resolve(selection({ enabled: false })));
    expect(required("agent-team-toggle").getAttribute("aria-checked")).toBe("true");
  });

  it("offers retry after a load failure without writing a fallback binding", async () => {
    bridge.listAgentTeams.mockRejectedValueOnce(new Error("Disk unavailable"));
    await render(controls());
    expect(required("agent-team-error").textContent).toBe("Disk unavailable");
    expect(required("agent-team-toggle").hasAttribute("disabled")).toBe(true);
    await click("agent-team-retry");
    expect(find("agent-team-error")).toBeUndefined();
    expect(required("agent-team-toggle").hasAttribute("disabled")).toBe(false);
    expect(bridge.setSessionAgentTeam).not.toHaveBeenCalled();
  });

  it("keeps a newly saved identity when activation fails so a retry updates that team", async () => {
    const onUse = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("Activation failed"))
      .mockResolvedValue(undefined);
    const onClose = vi.fn();
    await render(editor({ teams: [], selectedTeamId: null, onUse, onClose }));
    await change("agent-team-name", { value: "New team" });
    await click("agent-team-add-member");
    await submit();
    expect(required("agent-team-editor-error").textContent).toBe("Activation failed");
    expect(onClose).not.toHaveBeenCalled();
    expect(bridge.saveAgentTeam.mock.calls[0]?.[0]).not.toHaveProperty("id");
    await submit();
    expect(bridge.saveAgentTeam.mock.calls[1]?.[0]).toMatchObject({
      id: "team-1",
      expectedRevision: 4,
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("preserves edited rules on revision conflicts and does not activate a stale definition", async () => {
    const onUse = vi.fn(async () => undefined);
    bridge.saveAgentTeam.mockRejectedValueOnce(new Error("AGENT_TEAM_REVISION_CONFLICT"));
    await render(editor({ onUse }));
    await change("agent-team-rules", { value: "Keep my edited rules" });
    await submit();
    expect(required("agent-team-editor-error").textContent).toContain("Your input is preserved");
    expect(reactProps(required("agent-team-rules")).value).toBe("Keep my edited rules");
    expect(onUse).not.toHaveBeenCalled();
  });

  it("saves custom member responsibilities and rules without replacing the existing profile", async () => {
    await render(editor());
    await click("agent-team-member-expand");
    await change("agent-team-member-role", { value: "  Verify evidence  " });
    await change("agent-team-member-rules", { value: "  Cite primary sources  " });
    await submit();
    expect(bridge.saveAgentTeam).toHaveBeenCalledWith(
      expect.objectContaining({
        members: [
          {
            id: "member-1",
            agentProfileId: "reader",
            role: "Verify evidence",
            rules: "Cite primary sources",
          },
        ],
      }),
    );
    expect(profile.readOnly).toBe(true);
  });

  it.each(["liangyi", "meizi"] as const)(
    "reuses interactive command buttons in the %s editor",
    async (interfaceStyle) => {
      await render(editor({ interfaceStyle }));
      for (const id of ["agent-team-add-member", "agent-team-save-only", "agent-team-save"])
        expect(required(id).getAttribute("class")).toContain("solid-action-button--interactive");
      expect(required("agent-team-delete").getAttribute("class")).toBe("icon-button");
      await submit();
      expect(bridge.saveAgentTeam).toHaveBeenCalledOnce();
    },
  );

  it("blocks duplicate submissions and cancelling while a definition save is pending", async () => {
    const pending = deferred<AgentTeamView>();
    const onUse = vi.fn(async () => undefined);
    const onClose = vi.fn();
    bridge.saveAgentTeam.mockReturnValue(pending.promise);
    await render(editor({ onUse, onClose }));
    await submit();
    await submit();
    await click("agent-team-cancel");
    expect(bridge.saveAgentTeam).toHaveBeenCalledOnce();
    expect(onUse).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => pending.resolve({ ...team, revision: 4 }));
    expect(onUse).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("requires confirmation before deletion and keeps active-run and queue notices explicit", async () => {
    dialogs.confirm.mockResolvedValueOnce(false);
    await render(editor({ running: true, queuedPromptCount: 2 }));
    expect(required("agent-team-editor").textContent).toContain(
      "active run keeps its team snapshot",
    );
    expect(required("agent-team-editor").textContent).toContain("Reconfirm queued messages");
    await click("agent-team-delete");
    expect(dialogs.confirm).toHaveBeenCalledWith(expect.objectContaining({ tone: "danger" }));
    expect(bridge.removeAgentTeam).not.toHaveBeenCalled();
    await click("agent-team-delete");
    expect(bridge.removeAgentTeam).toHaveBeenCalledWith("team-1");
  });
});
