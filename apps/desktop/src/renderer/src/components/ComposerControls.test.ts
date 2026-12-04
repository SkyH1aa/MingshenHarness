import { DOMImplementation } from "@xmldom/xmldom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BalanceSlider, ComposerFileUpload } from "./ComposerControls";

vi.mock("../i18n/index", () => ({ tr: (source: string) => source }));

type Element = { type: unknown; props: Record<string, unknown> };
function elements(value: unknown): Element[] {
  if (Array.isArray(value)) return value.flatMap(elements);
  if (!value || typeof value !== "object" || !("props" in value)) return [];
  const node = value as Element;
  return [node, ...elements(node.props.children)];
}
const sliderProps = {
  levels: ["minimal", "standard", "extended"],
  value: 1,
  valueLabel: "standard",
  onChange: vi.fn(),
};
function sliderMarkup(overrides: Partial<Parameters<typeof BalanceSlider>[0]> = {}) {
  return renderToStaticMarkup(createElement(BalanceSlider, { ...sliderProps, ...overrides }));
}

describe("composer model reasoning balance slider", () => {
  it("keeps one accessible discrete slider without a native range or draggable thumb", () => {
    const html = sliderMarkup();
    expect(html.match(/role="slider"/g)).toHaveLength(1);
    for (const attribute of [
      'aria-valuemin="0"',
      'aria-valuemax="2"',
      'aria-valuenow="1"',
      'aria-valuetext="standard"',
      'aria-label="思考强度"',
      'aria-orientation="horizontal"',
      'draggable="false"',
      'tabindex="0"',
    ])
      expect(html).toContain(attribute);
    expect(html).toContain('title="standard"');
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<details");
  });

  it("handles unavailable and single-level models without manufacturing levels", () => {
    const empty = sliderMarkup({ levels: [], valueLabel: "不设置" });
    expect(empty).toContain('aria-disabled="true"');
    expect(empty).toContain('aria-valuemax="0"');
    expect(empty).toContain('aria-valuenow="0"');
    expect(empty).toContain('tabindex="-1"');
    const single = sliderMarkup({ levels: ["custom"], value: 12, valueLabel: "custom" });
    expect(single).toContain('aria-disabled="false"');
    expect(single).toContain('aria-valuemax="0"');
    expect(single).toContain('aria-valuenow="0"');
    expect(single).toContain('title="custom"');
    expect(sliderMarkup({ disabled: true })).toContain('aria-disabled="true"');
  });

  it.each([
    [0, -4.5],
    [1, 0],
    [2, 4.5],
  ])("paints the saved level %i with its initial beam angle", (value, tilt) => {
    expect(sliderMarkup({ value })).toContain(`--balance-tilt:${tilt}deg`);
  });

  it.each([
    [Number.NaN, 0],
    [-10, 0],
    [0.6, 1],
    [10, 2],
  ])("bounds the displayed index %s to %s", (value, expected) => {
    expect(sliderMarkup({ value })).toContain(`aria-valuenow="${expected}"`);
  });

  it("offers an explicit compact disclosure without mounting a hidden native control", () => {
    const html = sliderMarkup({ collapsible: true });
    expect(html).toContain('data-testid="reasoning-balance-trigger"');
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-label="思考强度：standard"');
    expect(html).toContain('<strong title="standard"><span>standard</span>');
    for (const label of sliderProps.levels)
      expect(html).toContain(`<span aria-hidden="true">${label}</span>`);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("<small>思考</small>");
    expect(html).not.toContain("aria-controls=");
    expect(html).not.toContain('role="slider"');
    expect(html).not.toContain("<details");
    expect(html).not.toContain("<input");
    expect(sliderMarkup({ collapsible: true, disabled: true })).toContain('disabled=""');
  });
});

describe("compact reasoning disclosure lifecycle", () => {
  let root: Root;
  let container: HTMLDivElement;
  let active: globalThis.Element | null;
  let documentListeners: Map<string, Set<EventListener>>;
  let elementListeners: Map<globalThis.Element, Map<string, Set<EventListener>>>;
  let captured: Map<globalThis.Element, Set<number>>;
  let changed: ReturnType<typeof vi.fn<(index: number) => void>>;

  const record = (listeners: Map<string, Set<EventListener>>) => ({
    addEventListener: (type: string, listener: EventListener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(listener);
    },
    removeEventListener: (type: string, listener: EventListener) => {
      listeners.get(type)?.delete(listener);
    },
  });
  const reactProps = (element: globalThis.Element) => {
    const property = Object.keys(element).find((key) => key.startsWith("__reactProps"));
    if (!property) throw new Error("Element has no React event props");
    return (element as unknown as Record<string, Record<string, (event?: unknown) => void>>)[
      property
    ] as Record<string, (event?: unknown) => void>;
  };
  const find = (testId: string) =>
    Array.from(container.getElementsByTagName("*")).find(
      (element) => element.getAttribute("data-testid") === testId,
    ) as HTMLElement | undefined;
  const trigger = () => {
    const result = find("reasoning-balance-trigger");
    if (!result) throw new Error("Missing disclosure trigger");
    return result;
  };
  const control = () => {
    const result = find("reasoning-balance-input");
    if (!result) throw new Error("Missing expanded slider");
    return result;
  };
  const native = (
    element: globalThis.Element,
    type: string,
    properties: Record<string, unknown> = {},
  ) => {
    const event = Object.assign(new Event(type, { cancelable: true }), properties);
    Object.defineProperty(event, "target", { value: element });
    for (const listener of elementListeners.get(element)?.get(type) ?? []) listener(event);
    return event;
  };

  beforeEach(async () => {
    documentListeners = new Map();
    elementListeners = new Map();
    captured = new Map();
    changed = vi.fn();
    active = null;
    const page = new DOMImplementation().createDocument("http://www.w3.org/1999/xhtml", "html");
    const create = page.createElementNS.bind(page);
    const browser = Object.assign(new EventTarget(), {
      document: page,
      HTMLIFrameElement: class {},
    });
    const prepare = <Target extends globalThis.Element>(element: Target): Target => {
      const listeners = new Map<string, Set<EventListener>>();
      const pointers = new Set<number>();
      elementListeners.set(element, listeners);
      captured.set(element, pointers);
      Object.defineProperties(element, {
        addEventListener: { value: record(listeners).addEventListener },
        removeEventListener: { value: record(listeners).removeEventListener },
        dataset: { value: {} },
        style: { value: { setProperty: vi.fn(), removeProperty: vi.fn() } },
        isConnected: { get: () => true },
        getBoundingClientRect: { value: () => ({ left: 40, top: 20, width: 200, height: 16 }) },
        focus: { value: () => (active = element) },
        contains: {
          value: (candidate: Node | null) => {
            for (let ancestor = candidate; ancestor; ancestor = ancestor.parentNode) {
              if (ancestor === element) return true;
            }
            return false;
          },
        },
        setPointerCapture: { value: (pointerId: number) => pointers.add(pointerId) },
        hasPointerCapture: { value: (pointerId: number) => pointers.has(pointerId) },
        releasePointerCapture: { value: (pointerId: number) => pointers.delete(pointerId) },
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
      addEventListener: { value: record(documentListeners).addEventListener },
      removeEventListener: { value: record(documentListeners).removeEventListener },
    });
    vi.stubGlobal("window", browser);
    vi.stubGlobal("document", page);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = page.createElement("div");
    page.documentElement.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const render = async (overrides: Partial<Parameters<typeof BalanceSlider>[0]> = {}) => {
    await act(async () =>
      root.render(
        createElement(BalanceSlider, {
          ...sliderProps,
          collapsible: true,
          onChange: changed,
          ...overrides,
        }),
      ),
    );
  };
  const open = async () => act(async () => reactProps(trigger()).onClick?.());

  it("mounts one slider, binds the expanded panel and restores trigger focus on Escape", async () => {
    await render();
    expect(find("reasoning-balance-input")).toBeUndefined();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    await open();
    const field = control();
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(trigger().getAttribute("aria-controls")).toBe(
      (field.parentNode?.parentNode as HTMLElement | undefined)?.getAttribute("id"),
    );
    expect(active).toBe(field);
    const down = native(field, "pointerdown", {
      pointerId: 7,
      button: 0,
      isPrimary: true,
      clientX: 140,
    });
    expect(down.defaultPrevented).toBe(true);
    expect(captured.get(field)?.has(7)).toBe(true);
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    await act(async () =>
      reactProps(find("reasoning-balance-menu") as HTMLElement).onKeyDown?.({
        key: "Escape",
        preventDefault,
        stopPropagation,
      }),
    );
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(trigger().hasAttribute("aria-controls")).toBe(false);
    expect(find("reasoning-balance-input")).toBeUndefined();
    expect(captured.get(field)?.size).toBe(0);
    expect(active).toBe(trigger());
    native(field, "pointermove", { pointerId: 7, clientX: 240 });
    expect(changed).not.toHaveBeenCalled();
  });

  it("keeps focus movement inside the disclosure open and closes for outside focus or pointer", async () => {
    await render();
    await open();
    const menu = find("reasoning-balance-menu") as HTMLElement;
    await act(async () =>
      reactProps(menu).onBlur?.({ currentTarget: menu, relatedTarget: control() }),
    );
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      for (const listener of documentListeners.get("pointerdown") ?? [])
        listener({ target: container } as unknown as Event);
    });
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    await open();
    await act(async () => reactProps(menu).onBlur?.({ currentTarget: menu, relatedTarget: null }));
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("cancels a held pointer when unavailable or when the layout replaces the compact control", async () => {
    await render();
    await open();
    const previous = control();
    native(previous, "pointerdown", { pointerId: 7, button: 0, isPrimary: true, clientX: 140 });
    await render({ disabled: true });
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(trigger().hasAttribute("disabled")).toBe(true);
    expect(captured.get(previous)?.size).toBe(0);
    expect(find("reasoning-balance-input")).toBeUndefined();
    await render({ collapsible: false });
    expect(find("reasoning-balance-trigger")).toBeUndefined();
    expect(control().getAttribute("role")).toBe("slider");
    await render();
    expect(find("reasoning-balance-input")).toBeUndefined();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(changed).not.toHaveBeenCalled();
  });

  it("updates real option value text during rapid input while persistence is pending", async () => {
    await render({ collapsible: false });
    const field = control();
    native(field, "keydown", { key: "Home" });
    native(field, "keydown", { key: "ArrowRight" });
    native(field, "keydown", { key: "End" });
    expect(changed.mock.calls.flat()).toEqual([0, 1, 2]);
    expect(field.getAttribute("aria-valuenow")).toBe("2");
    expect(field.getAttribute("aria-valuetext")).toBe("extended");
    await render({ collapsible: false, value: 0, valueLabel: "minimal" });
    expect(control()).toBe(field);
    expect(field.getAttribute("aria-valuenow")).toBe("0");
    expect(field.getAttribute("aria-valuetext")).toBe("minimal");
    expect(changed.mock.calls.flat()).toEqual([0, 1, 2]);
  });

  it("releases a held compact slider and binds the replacement when widening the composer", async () => {
    await render();
    await open();
    const previous = control();
    native(previous, "pointerdown", { pointerId: 7, button: 0, isPrimary: true, clientX: 140 });
    await render({ collapsible: false });
    const replacement = control();
    expect(replacement).not.toBe(previous);
    expect(captured.get(previous)?.size).toBe(0);
    native(previous, "pointermove", { pointerId: 7, clientX: 240 });
    expect(changed).not.toHaveBeenCalled();
    native(replacement, "keydown", { key: "End" });
    expect(changed).toHaveBeenCalledExactlyOnceWith(2);
    expect(replacement.getAttribute("aria-valuetext")).toBe("extended");
    await render();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(find("reasoning-balance-input")).toBeUndefined();
  });
});

describe("composer file-upload entry", () => {
  it("calls the existing native picker once without adding an input, reader or drop queue", () => {
    const onPick = vi.fn();
    const tree = ComposerFileUpload({ onPick });
    expect(tree.props).toMatchObject({ type: "button", disabled: false });
    tree.props.onClick();
    expect(onPick).toHaveBeenCalledOnce();
    const html = renderToStaticMarkup(createElement(ComposerFileUpload, { onPick }));
    expect(html).toContain('data-testid="composer-file-upload"');
    expect(html).toContain('aria-label="上传附件"');
    expect(html).not.toContain("<input");
    expect(elements(tree).some((item) => item.props.onDrop || item.props.onDragOver)).toBe(false);
  });

  it("does not open a picker while disabled", () => {
    const onPick = vi.fn();
    const tree = ComposerFileUpload({ disabled: true, onPick });
    expect((tree as ReactElement<{ disabled: boolean }>).props.disabled).toBe(true);
    tree.props.onClick();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("provides the same real picker action and visible label in the compact composer entry", () => {
    const onPick = vi.fn();
    const tree = ComposerFileUpload({ compact: true, testId: "chat-attachments", onPick });
    expect(tree.props.className).toContain("composer-file-upload--compact");
    expect(tree.props["data-testid"]).toBe("chat-attachments");
    expect(tree.props["aria-label"]).toBe("上传附件");
    tree.props.onClick();
    expect(onPick).toHaveBeenCalledOnce();
    expect(renderToStaticMarkup(tree)).toContain("<strong>上传附件</strong>");
    expect(elements(tree).filter((node) => node.type === "button")).toHaveLength(1);
    expect(elements(tree).filter((node) => node.type === "input")).toHaveLength(0);
  });
});
