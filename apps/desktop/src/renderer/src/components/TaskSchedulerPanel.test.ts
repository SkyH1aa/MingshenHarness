import { DOMImplementation } from "@xmldom/xmldom";
import { act, createElement, type ReactElement, StrictMode } from "react";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent } from "../../../shared/domain";
import type {
  SchedulerEvent,
  SchedulerPage,
  SchedulerQuery,
  SchedulerTask,
  SchedulerTaskDetail,
} from "../../../shared/scheduler";
import { SCHEDULER_VIEWS, type SchedulerView } from "../lib/task-scheduler";
import HarnessDashboard from "./HarnessDashboard";
import TaskSchedulerPanel, { SchedulerTaskDetailView } from "./TaskSchedulerPanel";

vi.mock("../i18n", () => ({ useLocale: () => "en" }));

const at = "2026-12-04T10:00:00Z";
const task = (patch: Partial<SchedulerTask> = {}): SchedulerTask => ({
  runId: "run-1",
  sessionId: "session-1",
  title: "Inspect the actual workspace",
  agentMode: "code",
  mode: "single",
  status: "running",
  runtimeStatus: "running",
  completionDecision: null,
  source: "user",
  agentProfileId: "lead",
  agentName: "Lead Agent",
  parentSessionId: null,
  parentRunId: null,
  workspacePath: "C:/SchedulerFixture",
  createdAt: at,
  startedAt: at,
  updatedAt: "2026-12-04T10:00:30Z",
  completedAt: null,
  durationMs: 30_000,
  terminalReason: null,
  childCount: 0,
  team: null,
  ...patch,
});
const event = (id: number, patch: Partial<SchedulerEvent> = {}): SchedulerEvent => ({
  id,
  type: "activity",
  createdAt: at,
  title: `Event ${id}`,
  summary: `Actual retained event ${id}`,
  status: "info",
  ...patch,
});
const page = (tasks = [task()], patch: Partial<SchedulerPage> = {}): SchedulerPage => ({
  tasks,
  nextCursor: null,
  hasMore: false,
  counts: {
    total: tasks.length,
    active: tasks.length,
    waiting: 0,
    completed: 0,
    partial: 0,
    failed: 0,
    interrupted: 0,
    single: tasks.length,
    subagent: 0,
    team: 0,
  },
  generatedAt: at,
  ...patch,
});
const detail = (patch: Partial<SchedulerTaskDetail> = {}): SchedulerTaskDetail => ({
  task: task(),
  events: [
    event(1),
    event(2, { type: "tool_finished", toolName: "read_file", durationMs: 1_000 }),
    event(3, { type: "subagent_handoff", childSessionId: "session-child" }),
  ],
  steps: [
    {
      id: "read",
      content: "Read the project",
      priority: "high",
      status: "completed",
      updatedAt: at,
    },
    {
      id: "verify",
      content: "Verify the change",
      priority: "medium",
      status: "in_progress",
      dependsOn: ["read"],
      updatedAt: at,
    },
  ],
  claims: [],
  children: [
    task({
      runId: "child-1",
      sessionId: "session-child",
      agentProfileId: "reader",
      agentName: "Reader",
      parentRunId: "run-1",
      parentSessionId: "session-1",
      mode: "subagent",
      durationMs: 15_000,
    }),
  ],
  team: null,
  truncated: { events: false, children: false, steps: false, claims: false },
  ...patch,
});
const teamDetail = (): SchedulerTaskDetail =>
  detail({
    task: task({
      mode: "team",
      childCount: 1,
      team: { id: "team-1", name: "Research crew", memberCount: 1 },
    }),
    team: {
      snapshot: {
        runId: "run-1",
        sessionId: "session-1",
        teamId: "team-1",
        teamName: "Research crew",
        teamRevision: 2,
        rules: "Check the cited evidence",
        startedAt: at,
        members: [
          {
            id: "member-1",
            agentProfileId: "reader",
            profileName: "Reader",
            profileRole: "subagent",
            role: "Research",
            rules: "Read only",
            modelId: null,
            readOnly: true,
          },
        ],
      },
      members: [
        {
          memberId: "member-1",
          taskId: "task-1",
          agentProfileId: "reader",
          childSessionId: "session-child",
          childRunId: "child-1",
          status: "running",
          startedAt: at,
          completedAt: null,
          error: null,
        },
      ],
      dispatchedAt: at,
    },
  });
const deferred = <Value>() => {
  let resolve!: (value: Value) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Value>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const renderDetail = (data = detail(), view: SchedulerView = "inbox") =>
  renderToStaticMarkup(
    createElement(SchedulerTaskDetailView, {
      data,
      tasks: [data.task, ...data.children],
      view,
      locale: "en",
      onSelectRun: vi.fn(),
    }),
  );

describe("scheduler rendered data surfaces", () => {
  it("starts with an honest loading state and exposes eleven separate views", () => {
    const html = renderToStaticMarkup(createElement(TaskSchedulerPanel, { onBack: vi.fn() }));
    expect(html).toContain('data-testid="task-scheduler"');
    expect(html).toContain('data-testid="scheduler-loading"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Search task titles, Agents or run IDs");
    expect(html).not.toContain("Search tasks, Agents or workspaces");
    for (const view of SCHEDULER_VIEWS)
      expect(html).toContain(`data-testid="scheduler-view-${view}"`);
    expect(html).not.toContain('data-testid="scheduler-task-');
    expect(html).not.toContain("<canvas");
    expect(html).not.toContain("<video");
  });

  it.each(SCHEDULER_VIEWS)(
    "renders %s from actual detail fields without invalid numbers",
    (view) => {
      const html = renderDetail(teamDetail(), view);
      expect(html).toContain(`data-scheduler-visual="${view}"`);
      expect(html).toContain("Inspect the actual workspace");
      expect(html).toContain("Lead Agent");
      expect(html).toContain("Open conversation");
      expect(html).not.toMatch(/(?:NaN|Infinity|undefined)/);
    },
  );

  it("shows true dependencies, retained event counts and team snapshot rules", () => {
    expect(renderDetail(detail(), "flowchart")).toContain('data-reference="beautifului-flowchart"');
    expect(renderDetail(detail(), "flowchart")).toContain("Read the project");
    expect(renderDetail(detail(), "flowchart")).toContain("Verify the change");
    expect(renderDetail(detail(), "graph")).toContain("read_file");
    expect(renderDetail(detail(), "graph")).toContain("not deduplicated calls");
    const crew = renderDetail(teamDetail(), "crew");
    expect(crew).toContain("Research crew");
    expect(crew).toContain("Check the cited evidence");
    expect(crew).toContain("Research");
    expect(renderDetail(detail(), "workloads")).toContain(
      'data-reference="cult-fluid-ai-workloads"',
    );
  });

  it("shows decision-backed partial delivery without using a success badge", () => {
    const partial = task({
      status: "partial",
      runtimeStatus: "completed",
      completedAt: at,
      completionDecision: {
        id: "decision-run-1",
        deliveryStatus: "partial",
        reasonCode: "TEAM_FAILED",
        createdAt: at,
      },
    });
    const html = renderDetail(detail({ task: partial }));
    expect(html).toContain("Partially delivered");
    expect(html).toContain('data-tone="warning"');
    expect(html).toContain("TEAM_FAILED");
  });

  it("does not invent child Agents, timings or handoffs when none exist", () => {
    const data = detail({
      children: [],
      events: [],
      steps: [],
      task: task({ createdAt: "invalid", startedAt: null, updatedAt: "invalid" }),
    });
    expect(renderDetail(data, "branches")).toContain("No child Agents were spawned");
    expect(renderDetail(data, "crew")).toContain("no enabled Agent Team or child Agents");
    expect(renderDetail(data, "handoff")).toContain("No handoff or delegation events are retained");
    const lanes = renderDetail(data, "lanes");
    expect(lanes).toContain('class="scheduler-lanes__scale"><span>—</span><span>—</span>');
    expect(lanes).not.toContain("1970");
    expect(lanes).not.toMatch(/(?:NaN|Infinity|undefined)/);
  });

  it("bounds diagrams and the event ledger independently for large histories", () => {
    const data = detail({
      events: Array.from({ length: 1_000 }, (_, i) => event(i + 1)),
      children: Array.from({ length: 1_000 }, (_, i) =>
        task({ runId: `child-${i}`, agentName: `Reader ${i}` }),
      ),
      steps: Array.from({ length: 1_000 }, (_, i) => ({
        id: `step-${i}`,
        content: `Step ${i}`,
        priority: "medium",
        status: "pending",
        updatedAt: at,
      })),
      truncated: { events: true, children: true, steps: true, claims: false },
    });
    const flow = renderDetail(data, "flowchart");
    expect(flow.match(/class="scheduler-flow__node"/g)).toHaveLength(24);
    expect(flow.match(/data-testid="scheduler-event-/g)).toHaveLength(24);
    expect(flow).toContain('data-testid="scheduler-detail-truncated"');
    expect(flow).not.toContain("Step 24");
    expect(renderDetail(data, "branches").match(/class="scheduler-branches__fork"/g)).toHaveLength(
      12,
    );
    expect(renderDetail(data, "lanes").match(/class="scheduler-lanes__label"/g)).toHaveLength(24);
  });

  it("escapes runtime content instead of treating it as markup", () => {
    const html = renderDetail(
      detail({
        task: task({ title: '<img src=x onerror="window.fail()">' }),
        events: [event(1, { summary: "<script>window.fail()</script>" })],
      }),
    );
    expect(html).toContain("&lt;img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });
});

describe("scheduler interaction and async lifecycle", () => {
  let root: Root;
  let body: HTMLBodyElement;
  let active: globalThis.Element | null;
  let runtimeListeners: Set<(event: ChatStreamEvent) => void>;
  let bridge: {
    listSchedulerTasks: ReturnType<
      typeof vi.fn<(query?: SchedulerQuery) => Promise<SchedulerPage>>
    >;
    getSchedulerTaskDetail: ReturnType<typeof vi.fn<(id: string) => Promise<SchedulerTaskDetail>>>;
    getUsageDashboard: ReturnType<typeof vi.fn>;
  };
  const all = () => Array.from(body.getElementsByTagName("*"));
  const find = (testId: string) =>
    all().find((element) => element.getAttribute("data-testid") === testId) as
      | HTMLElement
      | undefined;
  const required = (testId: string) => {
    const element = find(testId);
    if (!element) throw new Error(`Missing ${testId}`);
    return element;
  };
  const classElement = (name: string) => {
    const element = all().find((value) => value.getAttribute("class")?.split(" ").includes(name));
    if (!element) throw new Error(`Missing .${name}`);
    return element as HTMLElement;
  };
  const reactProps = (element: globalThis.Element) => {
    const key = Object.keys(element).find((name) => name.startsWith("__reactProps"));
    if (!key) throw new Error("Missing React event props");
    return (element as unknown as Record<string, Record<string, (event?: unknown) => void>>)[
      key
    ] as Record<string, (event?: unknown) => void>;
  };
  const click = async (testId: string) => act(async () => reactProps(required(testId)).onClick?.());
  const render = async (element: ReactElement) => act(async () => root.render(element));
  const panel = () => createElement(TaskSchedulerPanel, { onBack: vi.fn() });
  const emit = async (type: string) =>
    act(async () => {
      for (const listener of runtimeListeners) listener({ type } as ChatStreamEvent);
    });

  beforeEach(async () => {
    active = null;
    runtimeListeners = new Set();
    bridge = {
      listSchedulerTasks: vi.fn(async () => page()),
      getSchedulerTaskDetail: vi.fn(async (id) => detail({ task: task({ runId: id }) })),
      getUsageDashboard: vi.fn(() => new Promise(() => {})),
    };
    const document = new DOMImplementation().createDocument("http://www.w3.org/1999/xhtml", "html");
    const create = document.createElementNS.bind(document);
    const browser = Object.assign(new EventTarget(), {
      document,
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
      const events = new EventTarget();
      Object.defineProperties(element, {
        addEventListener: { value: events.addEventListener.bind(events) },
        removeEventListener: { value: events.removeEventListener.bind(events) },
        style: { value: { setProperty: vi.fn(), removeProperty: vi.fn() } },
        options: { get: () => element.getElementsByTagName("option") },
        isConnected: { get: () => true },
        getClientRects: { value: () => [{}] },
        focus: {
          value: () => {
            active = element;
          },
        },
        scrollTop: { value: 0, writable: true },
      });
      return element;
    };
    Object.defineProperties(document, {
      createElement: {
        value: (tag: string) => prepare(create("http://www.w3.org/1999/xhtml", tag)),
      },
      createElementNS: {
        value: (namespace: string | null, tag: string) => prepare(create(namespace, tag)),
      },
      defaultView: { value: browser },
      addEventListener: { value: vi.fn() },
      removeEventListener: { value: vi.fn() },
      hidden: { value: false },
      activeElement: { get: () => active ?? document.documentElement },
    });
    body = document.createElement("body");
    Object.defineProperty(document, "body", { value: body });
    document.documentElement.appendChild(body);
    const container = document.createElement("div");
    body.appendChild(container);
    vi.stubGlobal("window", browser);
    vi.stubGlobal("document", document);
    vi.stubGlobal("HTMLElement", container.constructor);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const { createRoot } = await import("react-dom/client");
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("queries a bounded page and fetches only the selected run details", async () => {
    await render(panel());
    expect(bridge.listSchedulerTasks).toHaveBeenCalledWith({
      mode: "all",
      status: "all",
      search: "",
      cursor: null,
      limit: 40,
    });
    expect(bridge.getSchedulerTaskDetail).toHaveBeenCalledOnce();
    expect(bridge.getSchedulerTaskDetail).toHaveBeenCalledWith("run-1");
    expect(find("scheduler-task-run-1")).toBeDefined();
    expect(find("scheduler-detail")).toBeDefined();
    expect(runtimeListeners.size).toBe(1);
  });

  it("lets manual ledger pagination leave an event selected in a diagram", async () => {
    const data = detail({ events: Array.from({ length: 50 }, (_, index) => event(index + 1)) });
    await render(
      createElement(SchedulerTaskDetailView, {
        data,
        tasks: [data.task],
        view: "inbox",
        locale: "en",
        onSelectRun: vi.fn(),
      }),
    );
    const latest = all().find(
      (element) => element.tagName === "button" && element.textContent?.startsWith("Event 50"),
    );
    if (!latest) throw new Error("Missing recent event button");
    await act(async () => reactProps(latest).onClick?.());
    expect(find("scheduler-event-50")).toBeDefined();
    expect(find("scheduler-event-1")).toBeUndefined();
    await click("scheduler-events-previous");
    expect(find("scheduler-event-25")).toBeDefined();
    expect(find("scheduler-event-50")).toBeUndefined();
    await click("scheduler-events-previous");
    expect(find("scheduler-event-1")).toBeDefined();
    expect(find("scheduler-event-25")).toBeUndefined();
  });

  it("reports failed conversation navigation after StrictMode effect replay", async () => {
    const onOpenConversation = vi.fn(async () => false);
    const data = detail();
    await render(
      createElement(
        StrictMode,
        {},
        createElement(SchedulerTaskDetailView, {
          data,
          tasks: [data.task],
          view: "inbox",
          locale: "en",
          onSelectRun: vi.fn(),
          onOpenConversation,
        }),
      ),
    );
    await click("scheduler-open-conversation");
    expect(onOpenConversation).toHaveBeenCalledWith("session-1");
    expect(find("scheduler-navigation-error")).toBeDefined();
    expect(required("scheduler-open-conversation").hasAttribute("disabled")).toBe(false);
  });

  it("uses keyset next and previous pages without keeping the former detail selected", async () => {
    bridge.listSchedulerTasks.mockImplementation(async (query) =>
      query?.cursor
        ? page([task({ runId: "run-2" })])
        : page([task()], { nextCursor: "cursor-2", hasMore: true }),
    );
    await render(panel());
    await click("scheduler-next");
    expect(bridge.listSchedulerTasks).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: "cursor-2" }),
    );
    expect(find("scheduler-task-run-2")).toBeDefined();
    expect(find("scheduler-task-run-1")).toBeUndefined();
    expect(bridge.getSchedulerTaskDetail).toHaveBeenLastCalledWith("run-2");
    await click("scheduler-previous");
    expect(bridge.listSchedulerTasks).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: null }),
    );
    expect(find("scheduler-task-run-1")).toBeDefined();
  });

  it("does not display stale rows under a failed new filter and permits retry", async () => {
    await render(panel());
    bridge.listSchedulerTasks.mockRejectedValueOnce(new Error("Busy database"));
    await click("scheduler-mode-team");
    expect(find("scheduler-error")).toBeDefined();
    expect(find("scheduler-task-run-1")).toBeUndefined();
    expect(find("scheduler-detail")).toBeUndefined();
    await click("scheduler-refresh");
    expect(bridge.listSchedulerTasks).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: "team", cursor: null }),
    );
    expect(find("scheduler-error")).toBeUndefined();
  });

  it("keeps the previous successful data on a failed manual refresh", async () => {
    await render(panel());
    bridge.listSchedulerTasks.mockRejectedValueOnce(new Error("Busy database"));
    await click("scheduler-refresh");
    expect(required("scheduler-error").textContent).toContain("last successfully loaded");
    expect(find("scheduler-task-run-1")).toBeDefined();
  });

  it.each(["list-first", "detail-first"] as const)(
    "keeps selected task and detail DOM, controls, focus and scroll across %s runtime refreshes",
    async (responseOrder) => {
      const firstTask = task({ mode: "subagent" });
      const selectedTask = task({ runId: "run-2", title: "Selected run", mode: "subagent" });
      const tasks = [firstTask, selectedTask];
      bridge.listSchedulerTasks.mockResolvedValue(page(tasks));
      bridge.getSchedulerTaskDetail.mockImplementation(async (id) =>
        detail({ task: tasks.find((value) => value.runId === id) ?? firstTask }),
      );
      await render(panel());
      await click("scheduler-mode-subagent");
      await act(async () =>
        reactProps(required("scheduler-status-filter")).onChange?.({
          target: { value: "running" },
        }),
      );
      await act(async () =>
        reactProps(required("scheduler-search")).onChange?.({
          target: { value: "run" },
        }),
      );
      const searchForm = all().find((element) => element.tagName === "form");
      if (!searchForm) throw new Error("Missing search form");
      await act(async () => reactProps(searchForm).onSubmit?.({ preventDefault: vi.fn() }));
      await click("scheduler-task-run-2");
      await click("scheduler-view-graph");
      const toolFilter = all().find(
        (element) =>
          element.tagName === "input" && element.getAttribute("placeholder") === "Tool name",
      ) as HTMLInputElement | undefined;
      if (!toolFilter) throw new Error("Missing graph tool filter");
      await act(async () => reactProps(toolFilter).onChange?.({ target: { value: "read" } }));
      const surface = required("task-scheduler");
      const bodyNode = classElement("task-scheduler__body");
      const list = classElement("task-scheduler__task-list");
      const listRows = list.getElementsByTagName("ol")[0] as HTMLOListElement;
      const row = required("scheduler-task-run-2");
      const detailNode = required("scheduler-detail");
      const visual = classElement("scheduler-graph");
      const expandedEvent = required("scheduler-event-2");
      // The DOM fixture models native disclosure state, not browser layout or default events.
      expandedEvent.setAttribute("open", "");
      surface.scrollTop = 240;
      listRows.scrollTop = 70;
      toolFilter.focus();
      const assertRetained = () => {
        expect(required("task-scheduler")).toBe(surface);
        expect(classElement("task-scheduler__body")).toBe(bodyNode);
        expect(classElement("task-scheduler__task-list")).toBe(list);
        expect(required("scheduler-task-run-2")).toBe(row);
        expect(required("scheduler-detail")).toBe(detailNode);
        expect(classElement("scheduler-graph")).toBe(visual);
        expect(required("scheduler-event-2")).toBe(expandedEvent);
        expect(expandedEvent.hasAttribute("open")).toBe(true);
        expect(row.getAttribute("aria-pressed")).toBe("true");
        expect(required("scheduler-view-graph").getAttribute("aria-pressed")).toBe("true");
        expect(required("scheduler-mode-subagent").getAttribute("aria-pressed")).toBe("true");
        expect(reactProps(required("scheduler-status-filter")).value).toBe("running");
        expect(reactProps(required("scheduler-search")).value).toBe("run");
        expect(reactProps(toolFilter).value).toBe("read");
        expect(document.activeElement).toBe(toolFilter);
        expect(all().some((element) => element === toolFilter)).toBe(true);
        expect(surface.scrollTop).toBe(240);
        expect(listRows.scrollTop).toBe(70);
        expect(find("scheduler-empty")).toBeUndefined();
        expect(find("scheduler-loading")).toBeUndefined();
        expect(find("scheduler-detail-loading")).toBeUndefined();
      };
      const listUpdate = deferred<SchedulerPage>();
      const detailUpdate = deferred<SchedulerTaskDetail>();
      bridge.listSchedulerTasks.mockReturnValueOnce(listUpdate.promise);
      bridge.getSchedulerTaskDetail.mockReturnValueOnce(detailUpdate.promise);
      vi.useFakeTimers();
      await emit("activity");
      await act(async () => vi.advanceTimersByTimeAsync(1_200));
      expect(surface.getAttribute("aria-busy")).toBe("true");
      expect(bridge.listSchedulerTasks).toHaveBeenLastCalledWith(
        expect.objectContaining({
          mode: "subagent",
          status: "running",
          search: "run",
          cursor: null,
        }),
      );
      assertRetained();
      const nextTask = { ...selectedTask, title: "Updated selected run", durationMs: 42_000 };
      const resolveList = async () =>
        act(async () => listUpdate.resolve(page([firstTask, nextTask])));
      const resolveDetail = async () =>
        act(async () =>
          detailUpdate.resolve(
            detail({
              task: nextTask,
              events: [
                event(1),
                event(2, { toolName: "read_file", summary: "New retained result" }),
                event(3),
              ],
            }),
          ),
        );
      if (responseOrder === "list-first") {
        await resolveList();
        expect(row.textContent).toContain("Updated selected run");
        expect(detailNode.textContent).toContain("Selected run");
        assertRetained();
        await resolveDetail();
      } else {
        await resolveDetail();
        expect(detailNode.textContent).toContain("Updated selected run");
        expect(row.textContent).toContain("Selected run");
        assertRetained();
        await resolveList();
      }
      expect(detailNode.textContent).toContain("Updated selected run");
      expect(expandedEvent.textContent).toContain("New retained result");
      assertRetained();
    },
  );

  it("retains successful surfaces and expanded member state when delayed refreshes fail", async () => {
    const data = teamDetail();
    bridge.listSchedulerTasks.mockResolvedValue(page([data.task]));
    bridge.getSchedulerTaskDetail.mockResolvedValue(data);
    await render(panel());
    await click("scheduler-view-crew");
    const member = all().find(
      (element) =>
        element.tagName === "button" &&
        element.getAttribute("aria-controls") === "scheduler-member-member-1",
    );
    if (!member) throw new Error("Missing team member");
    await act(async () => reactProps(member).onClick?.());
    const row = required("scheduler-task-run-1");
    const detailNode = required("scheduler-detail");
    const memberRules = all().find(
      (element) => element.getAttribute("id") === "scheduler-member-member-1",
    );
    expect(memberRules).toBeDefined();
    const listUpdate = deferred<SchedulerPage>();
    const detailUpdate = deferred<SchedulerTaskDetail>();
    bridge.listSchedulerTasks.mockReturnValueOnce(listUpdate.promise);
    bridge.getSchedulerTaskDetail.mockReturnValueOnce(detailUpdate.promise);
    await click("scheduler-refresh");
    expect(required("scheduler-task-run-1")).toBe(row);
    expect(required("scheduler-detail")).toBe(detailNode);
    expect(find("scheduler-empty")).toBeUndefined();
    expect(find("scheduler-loading")).toBeUndefined();
    expect(find("scheduler-detail-loading")).toBeUndefined();
    await act(async () => detailUpdate.reject(new Error("Detail refresh unavailable")));
    expect(required("scheduler-detail-error")).toBeDefined();
    expect(required("scheduler-detail")).toBe(detailNode);
    await act(async () => listUpdate.reject(new Error("List refresh unavailable")));
    expect(required("scheduler-error").textContent).toContain("last successfully loaded");
    expect(required("scheduler-task-run-1")).toBe(row);
    expect(required("scheduler-detail")).toBe(detailNode);
    expect(
      all().find((element) => element.getAttribute("id") === "scheduler-member-member-1"),
    ).toBe(memberRules);
    expect(member.getAttribute("aria-expanded")).toBe("true");
    expect(required("scheduler-view-crew").getAttribute("aria-pressed")).toBe("true");
    expect(find("scheduler-empty")).toBeUndefined();
  });

  it("does not replace a newly selected run with the previous run's delayed refresh", async () => {
    const firstTask = task();
    const tasks = [firstTask, task({ runId: "run-2", title: "Second selected run" })];
    bridge.listSchedulerTasks.mockResolvedValue(page(tasks));
    bridge.getSchedulerTaskDetail.mockImplementation(async (id) =>
      detail({ task: tasks.find((value) => value.runId === id) ?? firstTask }),
    );
    await render(panel());
    const listUpdate = deferred<SchedulerPage>();
    const oldDetail = deferred<SchedulerTaskDetail>();
    bridge.listSchedulerTasks.mockReturnValueOnce(listUpdate.promise);
    bridge.getSchedulerTaskDetail.mockReturnValueOnce(oldDetail.promise);
    await click("scheduler-refresh");
    await click("scheduler-task-run-2");
    const selectedDetail = required("scheduler-detail");
    expect(selectedDetail.textContent).toContain("Second selected run");
    await act(async () =>
      oldDetail.resolve(detail({ task: task({ title: "Old delayed detail" }) })),
    );
    expect(required("scheduler-detail")).toBe(selectedDetail);
    expect(selectedDetail.textContent).not.toContain("Old delayed detail");
    await act(async () => listUpdate.resolve(page(tasks)));
    expect(required("scheduler-detail")).toBe(selectedDetail);
    expect(required("scheduler-task-run-2").getAttribute("aria-pressed")).toBe("true");
    expect(find("scheduler-empty")).toBeUndefined();
  });

  it("does not relabel retained rows as the next page while that page is loading", async () => {
    bridge.listSchedulerTasks.mockResolvedValueOnce(
      page([task()], {
        nextCursor: "cursor-2",
        hasMore: true,
      }),
    );
    await render(panel());
    const nextPage = deferred<SchedulerPage>();
    bridge.listSchedulerTasks.mockReturnValueOnce(nextPage.promise);
    await click("scheduler-next");
    expect(bridge.listSchedulerTasks).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cursor: "cursor-2",
      }),
    );
    expect(required("task-scheduler").getAttribute("aria-busy")).toBe("true");
    expect(find("scheduler-task-run-1")).toBeUndefined();
    expect(find("scheduler-detail")).toBeUndefined();
    expect(find("scheduler-empty")).toBeUndefined();
    await act(async () => nextPage.resolve(page([task({ runId: "run-page-2" })])));
    expect(find("scheduler-task-run-page-2")).toBeDefined();
    expect(find("scheduler-task-run-1")).toBeUndefined();
    expect(bridge.getSchedulerTaskDetail).toHaveBeenLastCalledWith("run-page-2");
    expect(find("scheduler-empty")).toBeUndefined();
  });

  it("does not expose the former query or a false empty state while a new filter supersedes refresh", async () => {
    await render(panel());
    const oldList = deferred<SchedulerPage>();
    const oldDetail = deferred<SchedulerTaskDetail>();
    const teamList = deferred<SchedulerPage>();
    bridge.listSchedulerTasks
      .mockReturnValueOnce(oldList.promise)
      .mockReturnValueOnce(teamList.promise);
    bridge.getSchedulerTaskDetail.mockReturnValueOnce(oldDetail.promise);
    await click("scheduler-refresh");
    await click("scheduler-mode-team");
    expect(find("scheduler-task-run-1")).toBeUndefined();
    expect(find("scheduler-detail")).toBeUndefined();
    expect(find("scheduler-empty")).toBeUndefined();
    await act(async () => {
      oldList.resolve(page([task({ runId: "stale-refresh", title: "Former query result" })]));
      oldDetail.resolve(detail({ task: task({ title: "Former query detail" }) }));
    });
    expect(find("scheduler-task-stale-refresh")).toBeUndefined();
    expect(find("scheduler-detail")).toBeUndefined();
    expect(find("scheduler-empty")).toBeUndefined();
    expect(required("task-scheduler").getAttribute("aria-busy")).toBe("true");
    const teamTask = task({ runId: "run-team", title: "Current team result", mode: "team" });
    await act(async () => teamList.resolve(page([teamTask])));
    expect(find("scheduler-task-run-team")).toBeDefined();
    expect(required("scheduler-detail").textContent).not.toContain("Former query");
    expect(required("scheduler-mode-team").getAttribute("aria-pressed")).toBe("true");
    expect(find("scheduler-error")).toBeUndefined();
    expect(find("scheduler-empty")).toBeUndefined();
  });

  it("ignores a stale list response from the previous filter", async () => {
    const old = deferred<SchedulerPage>();
    bridge.listSchedulerTasks.mockReturnValueOnce(old.promise);
    await render(panel());
    bridge.listSchedulerTasks.mockResolvedValueOnce(
      page([task({ runId: "run-team", mode: "team" })]),
    );
    await click("scheduler-mode-team");
    await act(async () => old.resolve(page([task({ runId: "stale-run" })])));
    expect(find("scheduler-task-run-team")).toBeDefined();
    expect(find("scheduler-task-stale-run")).toBeUndefined();
  });

  it("ignores a stale detail response from a previously selected run", async () => {
    const old = deferred<SchedulerTaskDetail>();
    bridge.listSchedulerTasks.mockResolvedValue(page([task(), task({ runId: "run-2" })]));
    bridge.getSchedulerTaskDetail.mockReturnValueOnce(old.promise);
    await render(panel());
    await click("scheduler-task-run-2");
    await act(async () => old.resolve(detail({ task: task({ title: "Stale detail" }) })));
    expect(required("scheduler-detail").textContent).not.toContain("Stale detail");
    expect(bridge.getSchedulerTaskDetail).toHaveBeenLastCalledWith("run-2");
  });

  it("coalesces runtime changes while a query is in flight instead of losing the refresh", async () => {
    vi.useFakeTimers();
    const first = deferred<SchedulerPage>();
    bridge.listSchedulerTasks.mockReturnValueOnce(first.promise);
    await render(panel());
    await emit("activity");
    await act(async () => vi.advanceTimersByTimeAsync(1_200));
    expect(bridge.listSchedulerTasks).toHaveBeenCalledOnce();
    await act(async () => first.resolve(page()));
    await act(async () => vi.advanceTimersByTimeAsync(1_200));
    expect(bridge.listSchedulerTasks).toHaveBeenCalledTimes(2);
    await emit("assistant_delta");
    await emit("reasoning_delta");
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(bridge.listSchedulerTasks).toHaveBeenCalledTimes(2);
  });

  it("does not query usage when entering the scheduler directly, then queries on returning", async () => {
    await render(createElement(HarnessDashboard, { initialView: "scheduler" }));
    await act(async () => {
      await import("./TaskSchedulerPanel");
    });
    expect(bridge.getUsageDashboard).not.toHaveBeenCalled();
    expect(find("task-scheduler")).toBeDefined();
    await click("scheduler-back");
    expect(bridge.getUsageDashboard).toHaveBeenCalledOnce();
    expect(find("harness-dashboard")).toBeDefined();
    expect(find("dashboard-open-scheduler")).toBeDefined();
  });

  it("opens the actual plan node inspector and selects recorded Agent branches", async () => {
    const data = detail();
    const onSelectRun = vi.fn();
    const show = async (view: SchedulerView) =>
      render(
        createElement(SchedulerTaskDetailView, {
          data,
          tasks: [data.task, ...data.children],
          view,
          locale: "en",
          onSelectRun,
        }),
      );
    await show("flowchart");
    const node = all().find(
      (element) =>
        element.getAttribute("class") === "scheduler-flow__node" &&
        element.textContent?.includes("Verify the change"),
    );
    if (!node) throw new Error("Missing plan node");
    await act(async () => reactProps(node).onClick?.());
    expect(required("scheduler-visual-inspector").textContent).toContain("Dependencies: read");
    for (const view of ["fleet", "branches"] as const) {
      await show(view);
      const child = all().find(
        (element) =>
          element.tagName === "button" &&
          element.getAttribute("class") === "scheduler-run-node" &&
          element.textContent?.startsWith("Reader"),
      );
      if (!child) throw new Error(`Missing ${view} child`);
      await act(async () => reactProps(child).onClick?.());
      expect(onSelectRun).toHaveBeenLastCalledWith("child-1");
    }
  });

  it("expands a snapshot member and navigates only to its recorded child run", async () => {
    const data = teamDetail();
    const onSelectRun = vi.fn();
    await render(
      createElement(SchedulerTaskDetailView, {
        data,
        tasks: [data.task],
        view: "crew",
        locale: "en",
        onSelectRun,
      }),
    );
    const member = all().find(
      (element) =>
        element.tagName === "button" &&
        element.getAttribute("aria-controls") === "scheduler-member-member-1",
    );
    if (!member) throw new Error("Missing member control");
    await act(async () => reactProps(member).onClick?.());
    expect(member.getAttribute("aria-expanded")).toBe("true");
    const content = all().find(
      (element) => element.getAttribute("id") === "scheduler-member-member-1",
    );
    expect(content?.textContent).toContain("Read only");
    expect(content?.textContent).toContain("Inherits lead model");
    const jump = all().find(
      (element) =>
        element.tagName === "button" && element.textContent?.includes("Inspect member run"),
    );
    if (!jump) throw new Error("Missing member run navigation");
    await act(async () => reactProps(jump).onClick?.());
    expect(onSelectRun).toHaveBeenCalledWith("child-1");
  });

  it("zooms real duration rows then restores the whole run", async () => {
    const data = detail();
    await render(
      createElement(SchedulerTaskDetailView, {
        data,
        tasks: [data.task],
        view: "flame",
        locale: "en",
        onSelectRun: vi.fn(),
      }),
    );
    const blocks = () =>
      all().filter((element) => element.getAttribute("class") === "scheduler-flame__row");
    expect(blocks()).toHaveLength(2);
    const child = all().find(
      (element) =>
        element.getAttribute("class") === "scheduler-flame__block" &&
        element.textContent?.startsWith("Reader"),
    );
    if (!child) throw new Error("Missing child duration");
    await act(async () => reactProps(child).onClick?.());
    expect(blocks()).toHaveLength(1);
    const reset = all().find(
      (element) => element.tagName === "button" && element.textContent === "Whole run",
    );
    if (!reset) throw new Error("Missing zoom reset");
    await act(async () => reactProps(reset).onClick?.());
    expect(blocks()).toHaveLength(2);
  });

  it("filters actual tools while keeping linked child Agents in the graph", async () => {
    const data = detail();
    const onSelectRun = vi.fn();
    await render(
      createElement(SchedulerTaskDetailView, {
        data,
        tasks: [data.task],
        view: "graph",
        locale: "en",
        onSelectRun,
      }),
    );
    const tool = all().find((element) => element.getAttribute("data-node-kind") === "tool");
    if (!tool) throw new Error("Missing tool node");
    await act(async () => reactProps(tool).onClick?.());
    expect(required("scheduler-event-2").hasAttribute("open")).toBe(true);
    const input = all().find(
      (element) =>
        element.tagName === "input" && element.getAttribute("placeholder") === "Tool name",
    );
    if (!input) throw new Error("Missing tool filter");
    await act(async () => reactProps(input).onChange?.({ target: { value: "missing-tool" } }));
    expect(
      all().filter((element) => element.getAttribute("data-node-kind") === "tool"),
    ).toHaveLength(0);
    const child = all().find((element) => element.getAttribute("data-node-kind") === "agent");
    if (!child) throw new Error("Missing linked child Agent");
    await act(async () => reactProps(child).onClick?.());
    expect(onSelectRun).toHaveBeenLastCalledWith("child-1");
  });

  it("follows persisted handoff and execution lane targets", async () => {
    const data = detail();
    const onSelectRun = vi.fn();
    await render(
      createElement(SchedulerTaskDetailView, {
        data,
        tasks: [data.task],
        view: "handoff",
        locale: "en",
        onSelectRun,
      }),
    );
    const handoff = all().find(
      (element) => element.tagName === "button" && element.textContent?.startsWith("Event 3"),
    );
    if (!handoff) throw new Error("Missing handoff");
    await act(async () => reactProps(handoff).onClick?.());
    expect(required("scheduler-event-3").hasAttribute("open")).toBe(true);
    const child = all().find(
      (element) => element.tagName === "button" && element.textContent === "Reader",
    );
    if (!child) throw new Error("Missing handoff child");
    await act(async () => reactProps(child).onClick?.());
    expect(onSelectRun).toHaveBeenLastCalledWith("child-1");
    await render(
      createElement(SchedulerTaskDetailView, {
        data,
        tasks: [data.task],
        view: "lanes",
        locale: "en",
        onSelectRun,
      }),
    );
    const lane = all().find(
      (element) =>
        element.tagName === "button" &&
        (element.parentNode as globalThis.Element | null)?.getAttribute("class") ===
          "scheduler-lanes__track",
    );
    if (!lane) throw new Error("Missing duration lane");
    await act(async () => reactProps(lane).onClick?.());
    expect(onSelectRun).toHaveBeenLastCalledWith("run-1");
  });

  it("switches event routes and workload categories without inventing records", async () => {
    const data = detail();
    await render(
      createElement(SchedulerTaskDetailView, {
        data,
        tasks: [data.task],
        view: "metro",
        locale: "en",
        onSelectRun: vi.fn(),
      }),
    );
    const route = all().find(
      (element) => element.tagName === "button" && element.getAttribute("data-route") === "tool",
    );
    if (!route) throw new Error("Missing tool route");
    await act(async () => reactProps(route).onClick?.());
    expect(route.getAttribute("aria-pressed")).toBe("true");
    expect(
      all().filter((element) => element.getAttribute("class") === "scheduler-metro__line"),
    ).toHaveLength(1);
    await render(
      createElement(SchedulerTaskDetailView, {
        data,
        tasks: [data.task],
        view: "workloads",
        locale: "en",
        onSelectRun: vi.fn(),
      }),
    );
    const attention = all().find(
      (element) =>
        element.tagName === "button" && element.getAttribute("data-route") === "attention",
    );
    if (!attention) throw new Error("Missing attention category");
    await act(async () => reactProps(attention).onClick?.());
    expect(attention.getAttribute("aria-pressed")).toBe("true");
    expect(required("scheduler-detail").textContent).toContain(
      "No retained events in this category",
    );
    await act(async () => reactProps(attention).onClick?.());
    expect(attention.getAttribute("aria-pressed")).toBe("false");
  });

  it("queries all task modes, status and submitted search with exact server keys", async () => {
    await render(panel());
    for (const mode of ["single", "subagent", "team", "all"] as const) {
      await click(`scheduler-mode-${mode}`);
      expect(bridge.listSchedulerTasks).toHaveBeenLastCalledWith(
        expect.objectContaining({ mode, cursor: null, limit: 40 }),
      );
    }
    await act(async () =>
      reactProps(required("scheduler-status-filter")).onChange?.({
        target: { value: "waiting_approval" },
      }),
    );
    expect(bridge.listSchedulerTasks).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "waiting_approval" }),
    );
    await act(async () =>
      reactProps(required("scheduler-status-filter")).onChange?.({
        target: { value: "partial" },
      }),
    );
    expect(bridge.listSchedulerTasks).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "partial" }),
    );
    await act(async () =>
      reactProps(required("scheduler-search")).onChange?.({ target: { value: " run-42 " } }),
    );
    const form = all().find((element) => element.tagName === "form");
    if (!form) throw new Error("Missing search form");
    await act(async () => reactProps(form).onSubmit?.({ preventDefault: vi.fn() }));
    expect(bridge.listSchedulerTasks).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "run-42", cursor: null }),
    );
  });

  it("shows an honest empty state and a retryable first-load failure", async () => {
    bridge.listSchedulerTasks.mockResolvedValueOnce(page([]));
    await render(panel());
    expect(find("scheduler-empty")).toBeDefined();
    expect(find("scheduler-detail")).toBeUndefined();
    expect(bridge.getSchedulerTaskDetail).not.toHaveBeenCalled();
    bridge.listSchedulerTasks.mockRejectedValueOnce(new Error("Unavailable"));
    await click("scheduler-refresh");
    expect(find("scheduler-error")).toBeDefined();
    expect(find("scheduler-empty")).toBeUndefined();
    await click("scheduler-refresh");
    expect(find("scheduler-error")).toBeUndefined();
    expect(find("scheduler-task-run-1")).toBeDefined();
  });

  it("renders partial delivery as its own count instead of completed", async () => {
    const partial = task({
      status: "partial",
      runtimeStatus: "completed",
      completedAt: at,
      completionDecision: {
        id: "decision-run-1",
        deliveryStatus: "partial",
        reasonCode: "TEAM_FAILED",
        createdAt: at,
      },
    });
    bridge.listSchedulerTasks.mockResolvedValueOnce(
      page([partial], {
        counts: {
          total: 1,
          active: 0,
          waiting: 0,
          completed: 0,
          partial: 1,
          failed: 0,
          interrupted: 0,
          single: 1,
          subagent: 0,
          team: 0,
        },
      }),
    );
    await render(panel());
    const count = (key: string) =>
      all().find(
        (element) =>
          element.hasAttribute("data-count") && element.getAttribute("data-count") === key,
      );
    expect(count("completed")?.textContent).toContain("0");
    expect(count("partial")?.textContent).toContain("1");
    expect(required("scheduler-task-run-1").textContent).toContain("Partially delivered");
  });
});
