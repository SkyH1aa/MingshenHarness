import { DOMImplementation } from "@xmldom/xmldom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunSteeringMessage, RunSteeringState } from "../../../shared/run-steering";
import { RunSteeringTray } from "./RunSteeringTray";

vi.mock("../i18n/index", () => ({
  tr: (source: string, values: unknown[] = []) =>
    source.replace(/\{(\d+)\}/g, (_match, index: string) => String(values[Number(index)] ?? "")),
  useLocale: () => "zh-CN",
  getLocale: () => "zh-CN",
}));
vi.mock("../i18n/runtime", () => ({ runtimeText: (source: string) => source }));

const message = (patch: Partial<RunSteeringMessage> = {}): RunSteeringMessage => ({
  id: "steer-1",
  text: "Keep the public API stable",
  status: "pending",
  createdAt: "2026-12-10T00:00:00.000Z",
  deliveredAt: null,
  reason: null,
  revision: 4,
  ...patch,
});

const state = (
  messages: RunSteeringMessage[],
  patch: Partial<RunSteeringState> = {},
): RunSteeringState => ({
  sessionId: "session-1",
  runId: "run-1",
  accepting: true,
  messages,
  ...patch,
});

function deferred() {
  let resolve!: () => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<void>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

describe("RunSteeringTray", () => {
  let root: Root;
  let body: HTMLBodyElement;
  let container: HTMLDivElement;
  let active: globalThis.Element | null;
  let updateRunSteering: ReturnType<
    typeof vi.fn<(input: Record<string, unknown>) => Promise<void>>
  >;
  let withdrawRunSteering: ReturnType<
    typeof vi.fn<(input: Record<string, unknown>) => Promise<void>>
  >;

  const reactProps = (element: globalThis.Element) => {
    const property = Object.keys(element).find((key) => key.startsWith("__reactProps"));
    if (!property) throw new Error("Element has no React event props");
    return (element as unknown as Record<string, Record<string, unknown>>)[property] as Record<
      string,
      unknown
    >;
  };
  const all = (testId: string) =>
    Array.from(body.getElementsByTagName("*")).filter(
      (element) => element.getAttribute("data-testid") === testId,
    ) as HTMLElement[];
  const find = (testId: string) => all(testId)[0];
  const required = (testId: string) => {
    const element = find(testId);
    if (!element) throw new Error(`Missing ${testId}`);
    return element;
  };
  const inside = (scope: globalThis.Element, testId: string) =>
    Array.from(scope.getElementsByTagName("*")).find(
      (candidate) => candidate.getAttribute("data-testid") === testId,
    ) as HTMLElement | undefined;
  const within = (scope: globalThis.Element, testId: string) => {
    const element = inside(scope, testId);
    if (!element) throw new Error(`Missing ${testId} inside message`);
    return element;
  };
  const render = async (element: ReactElement) => {
    await act(async () => root.render(element));
  };
  const tray = (steering: RunSteeringState | null) =>
    createElement(RunSteeringTray, { state: steering });
  const click = async (element: globalThis.Element) => {
    await act(async () => {
      const handler = reactProps(element).onClick as (() => void) | undefined;
      handler?.();
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  const change = async (element: globalThis.Element, value: string) => {
    await act(async () => {
      const handler = reactProps(element).onChange as ((event: unknown) => void) | undefined;
      handler?.({ target: { value } });
    });
  };
  const keyDown = async (
    element: globalThis.Element,
    key: string,
    patch: Record<string, unknown> = {},
  ) => {
    await act(async () => {
      const handler = reactProps(element).onKeyDown as ((event: unknown) => void) | undefined;
      handler?.({
        key,
        ctrlKey: false,
        metaKey: false,
        preventDefault: vi.fn(),
        nativeEvent: { isComposing: false },
        ...patch,
      });
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  beforeEach(async () => {
    active = null;
    updateRunSteering = vi.fn(async () => undefined);
    withdrawRunSteering = vi.fn(async () => undefined);
    const page = new DOMImplementation().createDocument("http://www.w3.org/1999/xhtml", "html");
    const create = page.createElementNS.bind(page);
    const browser = Object.assign(new EventTarget(), {
      document: page,
      HTMLIFrameElement: class {},
      mingshen: {
        updateRunSteering,
        withdrawRunSteering,
      },
    });
    const prepare = <Target extends globalThis.Element>(element: Target): Target => {
      const target = new EventTarget();
      const properties: PropertyDescriptorMap = {
        addEventListener: { value: target.addEventListener.bind(target) },
        removeEventListener: { value: target.removeEventListener.bind(target) },
        style: { value: { setProperty: vi.fn(), removeProperty: vi.fn() } },
        isConnected: { get: () => true },
        getClientRects: { value: () => [{}] },
        focus: { value: () => (active = element) },
        setSelectionRange: { value: vi.fn() },
        contains: {
          value: (candidate: Node | null) => {
            for (let ancestor = candidate; ancestor; ancestor = ancestor.parentNode)
              if (ancestor === element) return true;
            return false;
          },
        },
      };
      if (element.tagName.toLowerCase() === "textarea") {
        let value = "";
        properties.value = {
          get: () => value,
          set: (next: unknown) => {
            value = String(next ?? "");
          },
          configurable: true,
        };
      }
      Object.defineProperties(element, properties);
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

  it("renders only with retained guidance and exposes actions for operable pending items", async () => {
    await render(tray(null));
    expect(find("chat-steering-tray")).toBeUndefined();
    await render(tray(state([])));
    expect(find("chat-steering-tray")).toBeUndefined();

    await render(tray(state([message()])));
    expect(required("chat-steering-tray").textContent).toContain(
      "将在当前回复或工具批次结束后接入。",
    );
    const item = required("chat-steering-message");
    expect(item.getAttribute("data-status")).toBe("pending");
    expect(within(item, "chat-steering-edit")).toBeDefined();
    expect(within(item, "chat-steering-withdraw")).toBeDefined();
    expect(inside(item, "chat-steering-editor")).toBeUndefined();
  });

  it("hides the waiting hint once nothing is pending and omits actions for terminal or read-only items", async () => {
    await render(
      tray(state([message({ status: "delivered", deliveredAt: "2026-12-10T00:01:00.000Z" })])),
    );
    expect(required("chat-steering-tray").textContent).not.toContain(
      "将在当前回复或工具批次结束后接入。",
    );
    expect(all("chat-steering-message")).toHaveLength(1);
    expect(required("chat-steering-message").getAttribute("data-status")).toBe("delivered");
    expect(all("chat-steering-edit")).toHaveLength(0);
    expect(all("chat-steering-withdraw")).toHaveLength(0);

    await render(
      tray(state([message({ status: "unapplied", reason: "运行已结束，引导未接入模型请求。" })])),
    );
    expect(required("chat-steering-tray").textContent).not.toContain(
      "将在当前回复或工具批次结束后接入。",
    );
    expect(required("chat-steering-tray").textContent).toContain(
      "运行已结束，引导未接入模型请求。",
    );
    expect(all("chat-steering-edit")).toHaveLength(0);
    expect(all("chat-steering-withdraw")).toHaveLength(0);

    await render(tray(state([message({ readOnly: true })])));
    expect(required("chat-steering-tray").textContent).toContain(
      "将在当前回复或工具批次结束后接入。",
    );
    expect(all("chat-steering-edit")).toHaveLength(0);
    expect(all("chat-steering-withdraw")).toHaveLength(0);

    await render(tray(state([message()], { accepting: false })));
    expect(required("chat-steering-tray").textContent).not.toContain(
      "将在当前回复或工具批次结束后接入。",
    );
    expect(all("chat-steering-edit")).toHaveLength(0);
    expect(all("chat-steering-withdraw")).toHaveLength(0);
  });

  it("edits pending guidance with the captured revision and ignores duplicate saves", async () => {
    const first = deferred();
    updateRunSteering.mockReturnValueOnce(first.promise);
    await render(tray(state([message()])));

    await click(required("chat-steering-edit"));
    const editor = required("chat-steering-editor");
    expect(reactProps(editor).value).toBe("Keep the public API stable");
    expect(find("chat-steering-edit")).toBeUndefined();
    expect(find("chat-steering-withdraw")).toBeUndefined();
    expect(active).toBe(editor);
    expect(
      (editor as unknown as { setSelectionRange: ReturnType<typeof vi.fn> }).setSelectionRange,
    ).toHaveBeenCalled();

    await change(required("chat-steering-editor"), "  Updated guidance  ");
    await click(required("chat-steering-save"));
    expect(updateRunSteering).toHaveBeenCalledTimes(1);
    expect(updateRunSteering).toHaveBeenLastCalledWith({
      sessionId: "session-1",
      runId: "run-1",
      messageId: "steer-1",
      expectedRevision: 4,
      text: "Updated guidance",
    });
    expect(reactProps(required("chat-steering-save")).disabled).toBe(true);
    expect(reactProps(required("chat-steering-cancel")).disabled).toBe(true);
    expect(reactProps(required("chat-steering-editor")).readOnly).toBe(true);

    await click(required("chat-steering-save"));
    expect(updateRunSteering).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve();
      await first.promise;
    });
    expect(find("chat-steering-editor")).toBeUndefined();
    expect(required("chat-steering-message").textContent).toContain("Keep the public API stable");

    await render(tray(state([message({ text: "Updated guidance", revision: 5 })])));
    expect(required("chat-steering-message").textContent).toContain("Updated guidance");
    await click(required("chat-steering-edit"));
    await change(required("chat-steering-editor"), "Updated guidance v2");
    await click(required("chat-steering-save"));
    expect(updateRunSteering).toHaveBeenLastCalledWith({
      sessionId: "session-1",
      runId: "run-1",
      messageId: "steer-1",
      expectedRevision: 5,
      text: "Updated guidance v2",
    });
    expect(find("chat-steering-editor")).toBeUndefined();
  });

  it("keeps the revision captured when editing began even if the message refresh changes it", async () => {
    updateRunSteering.mockRejectedValueOnce(new Error("补充内容已发生变化，请刷新后重试。"));
    await render(tray(state([message({ revision: 4 })])));
    await click(required("chat-steering-edit"));
    await change(required("chat-steering-editor"), "My draft");
    await render(tray(state([message({ text: "External update", revision: 9 })])));
    expect(reactProps(required("chat-steering-editor")).value).toBe("My draft");
    await click(required("chat-steering-save"));
    expect(updateRunSteering).toHaveBeenCalledWith({
      sessionId: "session-1",
      runId: "run-1",
      messageId: "steer-1",
      expectedRevision: 4,
      text: "My draft",
    });
  });

  it("validates edits, cancels with Escape, and saves with Ctrl+Enter", async () => {
    await render(tray(state([message()])));
    await click(required("chat-steering-edit"));
    await change(required("chat-steering-editor"), "   ");
    await click(required("chat-steering-save"));
    expect(updateRunSteering).not.toHaveBeenCalled();
    expect(required("chat-steering-message").textContent).toContain("请输入补充内容。");

    await change(required("chat-steering-editor"), "Keep the public API stable");
    await click(required("chat-steering-save"));
    expect(updateRunSteering).not.toHaveBeenCalled();
    expect(find("chat-steering-editor")).toBeUndefined();

    await click(required("chat-steering-edit"));
    await change(required("chat-steering-editor"), "Draft to discard");
    await keyDown(required("chat-steering-editor"), "Escape");
    expect(find("chat-steering-editor")).toBeUndefined();
    expect(required("chat-steering-message").textContent).toContain("Keep the public API stable");
    expect(updateRunSteering).not.toHaveBeenCalled();

    await click(required("chat-steering-edit"));
    await change(required("chat-steering-editor"), "Saved by shortcut");
    await keyDown(required("chat-steering-editor"), "Enter", { ctrlKey: true });
    expect(updateRunSteering).toHaveBeenCalledTimes(1);
    expect(updateRunSteering).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "Saved by shortcut" }),
    );
    expect(find("chat-steering-editor")).toBeUndefined();
  });

  it("keeps the draft and surfaces the host error when saving fails", async () => {
    updateRunSteering.mockRejectedValueOnce(new Error("补充内容已发生变化，请刷新后重试。"));
    await render(tray(state([message()])));
    await click(required("chat-steering-edit"));
    await change(required("chat-steering-editor"), "Keep this draft");
    await click(required("chat-steering-save"));
    const editor = required("chat-steering-editor");
    expect(reactProps(editor).value).toBe("Keep this draft");
    expect(reactProps(editor).readOnly).toBe(false);
    expect(reactProps(required("chat-steering-save")).disabled).toBe(false);
    expect(required("chat-steering-message").textContent).toContain(
      "补充内容已发生变化，请刷新后重试。",
    );

    await click(required("chat-steering-save"));
    expect(updateRunSteering).toHaveBeenCalledTimes(2);
    expect(find("chat-steering-editor")).toBeUndefined();
  });

  it("ignores a stale save failure after the item settles and another draft is opened", async () => {
    const first = deferred();
    updateRunSteering.mockReturnValueOnce(first.promise);
    const a = message({ id: "steer-a", text: "First pending", revision: 2 });
    const b = message({ id: "steer-b", text: "Second pending", revision: 7 });
    await render(tray(state([a, b])));
    let items = all("chat-steering-message");
    await click(within(items[0] as HTMLElement, "chat-steering-edit"));
    await change(required("chat-steering-editor"), "First edit");
    await click(required("chat-steering-save"));
    expect(updateRunSteering).toHaveBeenCalledTimes(1);

    await render(
      tray(
        state([
          message({
            ...a,
            status: "delivered",
            deliveredAt: "2026-12-10T00:01:00.000Z",
          }),
          b,
        ]),
      ),
    );
    expect(find("chat-steering-editor")).toBeUndefined();
    items = all("chat-steering-message");
    await click(within(items[1] as HTMLElement, "chat-steering-edit"));
    await change(required("chat-steering-editor"), "Fresh draft for B");

    await act(async () => {
      first.reject(new Error("补充内容已发生变化，请刷新后重试。"));
      await first.promise.catch(() => undefined);
    });
    expect(reactProps(required("chat-steering-editor")).value).toBe("Fresh draft for B");
    expect(required("chat-steering-tray").textContent).not.toContain(
      "补充内容已发生变化，请刷新后重试。",
    );
    expect(reactProps(required("chat-steering-save")).disabled).toBe(false);
  });

  it("withdraws pending guidance with its captured revision and reports failures without losing it", async () => {
    const attempt = deferred();
    withdrawRunSteering.mockReturnValueOnce(attempt.promise);
    await render(tray(state([message({ revision: 6 })])));

    await click(required("chat-steering-withdraw"));
    expect(withdrawRunSteering).toHaveBeenCalledWith({
      sessionId: "session-1",
      runId: "run-1",
      messageId: "steer-1",
      expectedRevision: 6,
    });
    expect(reactProps(required("chat-steering-withdraw")).disabled).toBe(true);
    expect(reactProps(required("chat-steering-edit")).disabled).toBe(true);

    await act(async () => {
      attempt.reject(new Error("当前运行已结束，不能修改或撤销补充内容。"));
      await attempt.promise.catch(() => undefined);
    });
    expect(required("chat-steering-message").textContent).toContain(
      "当前运行已结束，不能修改或撤销补充内容。",
    );
    expect(required("chat-steering-tray").textContent).toContain("Keep the public API stable");
    expect(reactProps(required("chat-steering-withdraw")).disabled).toBe(false);

    await click(required("chat-steering-withdraw"));
    expect(withdrawRunSteering).toHaveBeenCalledTimes(2);
    await render(tray(state([])));
    expect(find("chat-steering-tray")).toBeUndefined();
  });
});
