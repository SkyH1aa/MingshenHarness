import { DOMImplementation } from "@xmldom/xmldom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  RunSettlementRecoveryPage,
  RunSettlementRecoveryView,
} from "../../../shared/run-settlement-recovery";
import { RunSettlementRecoveryPanel } from "./RunSettlementRecoveryPanel";

vi.mock("../i18n/index", () => ({
  tr: (source: string, parameters?: unknown[]) =>
    parameters
      ? parameters.reduce<string>(
          (result, value, index) => result.replace(`{${index}}`, String(value)),
          source,
        )
      : source,
}));
vi.mock("../i18n/runtime", () => ({ runtimeText: (source: string) => source }));

const view = (patch: Partial<RunSettlementRecoveryView> = {}): RunSettlementRecoveryView => ({
  runId: "run-active",
  sessionId: "session-1",
  sessionTitle: "Recovery fixture",
  workspacePath: "C:\\workspace",
  phase: "pending_effects",
  intendedTerminalStatus: "failed",
  reconciliationState: "active",
  reconciliationReason: "Settlement requires explicit recovery.",
  revision: 2,
  updatedAt: "2026-12-09T03:34:27.000Z",
  runtimeStatus: "failed",
  runtimeTerminalReason: "Timed out",
  resolvedTerminalIntent: "failed",
  queue: {
    state: "none",
    itemId: null,
    requestId: null,
    startedAt: null,
    acceptedAt: null,
    runId: null,
  },
  requiresNotSentConfirmation: false,
  canResume: false,
  canRetryAutomaticRecovery: false,
  blocker:
    "Automatic settlement has not completed. Retry safe automatic recovery to finish it or expose the exact evidence that requires manual review.",
  ...patch,
});

describe("RunSettlementRecoveryPanel", () => {
  let root: Root;
  let body: HTMLBodyElement;
  let container: HTMLDivElement;
  let active: globalThis.Element | null;
  let listRunSettlementRecoveries: ReturnType<
    typeof vi.fn<
      (input?: { limit?: number; offset?: number }) => Promise<RunSettlementRecoveryPage>
    >
  >;

  const findByTestId = (testId: string) =>
    Array.from(body.getElementsByTagName("*")).find(
      (element) => element.getAttribute("data-testid") === testId,
    ) as HTMLElement | undefined;

  const reactProps = (element: globalThis.Element) => {
    const property = Object.keys(element).find((key) => key.startsWith("__reactProps"));
    if (!property) throw new Error("Element has no React event props");
    return (element as unknown as Record<string, Record<string, (event?: unknown) => void>>)[
      property
    ];
  };

  const render = async (items: RunSettlementRecoveryView[], total = items.length) => {
    listRunSettlementRecoveries.mockResolvedValueOnce({ items, offset: 0, limit: 100, total });
    await act(async () => {
      root.render(createElement(RunSettlementRecoveryPanel));
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(listRunSettlementRecoveries).toHaveBeenCalled());
  };

  beforeEach(async () => {
    active = null;
    listRunSettlementRecoveries = vi.fn(async () => ({
      items: [view()],
      offset: 0,
      limit: 100,
      total: 1,
    }));
    const page = new DOMImplementation().createDocument("http://www.w3.org/1999/xhtml", "html");
    const create = page.createElementNS.bind(page);
    const browser = Object.assign(new EventTarget(), {
      document: page,
      HTMLIFrameElement: class {},
      mingshen: {
        listRunSettlementRecoveries,
        resolveRunSettlementRecovery: vi.fn(),
        retryRunSettlementRecovery: vi.fn(),
      },
    });
    const prepare = <Target extends globalThis.Element>(element: Target): Target => {
      const target = new EventTarget();
      Object.defineProperties(element, {
        addEventListener: { value: target.addEventListener.bind(target) },
        removeEventListener: { value: target.removeEventListener.bind(target) },
        style: { value: { setProperty: vi.fn(), removeProperty: vi.fn() } },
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

  it("renders an active persistent settlement as read-only diagnostics", async () => {
    await render([view()]);

    const diagnostic = findByTestId("run-settlement-recovery-diagnostic");
    expect(diagnostic).toBeDefined();
    expect(diagnostic?.textContent).toContain("该运行尚未进入人工恢复");
    expect(findByTestId("run-settlement-recovery-form")).toBeUndefined();
    expect(container.getElementsByTagName("textarea")).toHaveLength(0);
    expect(listRunSettlementRecoveries).toHaveBeenCalledWith({ limit: 100, offset: 0 });
  });

  it("offers safe automatic retry for a terminal active settlement", async () => {
    await render([
      view({
        runtimeStatus: "failed",
        resolvedTerminalIntent: "failed",
        canRetryAutomaticRecovery: true,
      }),
    ]);

    const automatic = findByTestId("run-settlement-recovery-automatic");
    expect(automatic).toBeDefined();
    expect(automatic?.textContent).toContain("可安全重试自动结算");
    expect(automatic?.textContent).toContain("重试自动结算");
    expect(findByTestId("run-settlement-recovery-diagnostic")).toBeUndefined();
    expect(findByTestId("run-settlement-recovery-form")).toBeUndefined();
  });

  it("keeps the confirmation form for an actionable reconciliation", async () => {
    await render([
      view({
        runId: "run-actionable",
        reconciliationState: "needs_reconciliation",
        canResume: true,
        blocker: null,
      }),
    ]);

    expect(findByTestId("run-settlement-recovery-diagnostic")).toBeUndefined();
    expect(findByTestId("run-settlement-recovery-form")).toBeDefined();
    expect(container.getElementsByTagName("textarea")).toHaveLength(1);
  });

  it("shows the total and requests the next recovery page", async () => {
    await render([view()], 101);
    expect(findByTestId("run-settlement-recovery-pagination")?.textContent).toContain(
      "第 1–1 项，共 101 项",
    );
    listRunSettlementRecoveries.mockResolvedValueOnce({
      items: [view({ runId: "run-page-2" })],
      offset: 100,
      limit: 100,
      total: 101,
    });
    const pagination = findByTestId("run-settlement-recovery-pagination");
    const next = Array.from(pagination?.getElementsByTagName("button") ?? []).find((button) =>
      button.textContent?.includes("下一页"),
    );
    if (!next) throw new Error("Expected a next-page button.");
    await act(async () => {
      reactProps(next)?.onClick?.();
    });
    await vi.waitFor(() =>
      expect(listRunSettlementRecoveries).toHaveBeenLastCalledWith({ limit: 100, offset: 100 }),
    );
    expect(findByTestId("run-settlement-recovery-pagination")?.textContent).toContain(
      "第 101–101 项，共 101 项",
    );
  });
});
