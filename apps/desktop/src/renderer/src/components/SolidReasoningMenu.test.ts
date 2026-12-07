import { DOMImplementation } from "@xmldom/xmldom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SolidReasoningMenu } from "./SolidReasoningMenu";

vi.mock("../i18n/index", () => ({ tr: (source: string) => source }));
vi.mock("../lib/use-floating-panel", () => ({
  useFloatingPanel: () => ({ position: "fixed", left: 12, top: 12 }),
}));

const defaults = {
  levels: ["minimal", "standard", "extended"],
  value: 1,
  valueLabel: "standard",
  onChange: vi.fn(),
};

describe("solid-theme reasoning disclosure", () => {
  it("uses an accessible native button, never a native range, drag surface or hidden menu", () => {
    const html = renderToStaticMarkup(createElement(SolidReasoningMenu, defaults));
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-label="思考强度：standard"');
    expect(html).not.toMatch(/<input|<details|role="slider"|role="menu"/);
    const empty = renderToStaticMarkup(
      createElement(SolidReasoningMenu, { ...defaults, levels: [] }),
    );
    expect(empty).toContain('disabled=""');
  });
});

describe("solid reasoning menu lifecycle", () => {
  let root: Root;
  let container: HTMLDivElement;
  let active: globalThis.Element | null;
  let listeners: Map<string, Set<EventListener>>;
  let changed: ReturnType<typeof vi.fn<(index: number) => void>>;
  const props = (element: globalThis.Element) => {
    const key = Object.keys(element).find((key) => key.startsWith("__reactProps"));
    if (!key) throw new Error("Missing React event handlers");
    return (element as unknown as Record<string, Record<string, (event?: unknown) => void>>)[
      key
    ] as Record<string, (event?: unknown) => void>;
  };
  const find = (testId: string) =>
    Array.from(document.getElementsByTagName("*")).find(
      (element) => element.getAttribute("data-testid") === testId,
    ) as HTMLElement | undefined;
  const trigger = () => {
    const result = find("reasoning-menu-trigger");
    if (!result) throw new Error("Missing reasoning trigger");
    return result;
  };

  beforeEach(async () => {
    changed = vi.fn();
    listeners = new Map();
    active = null;
    const page = new DOMImplementation().createDocument("http://www.w3.org/1999/xhtml", "html");
    const create = page.createElementNS.bind(page);
    const browser = Object.assign(new EventTarget(), {
      document: page,
      HTMLIFrameElement: class {},
    });
    const prepare = <Target extends globalThis.Element>(element: Target) => {
      Object.defineProperties(element, {
        addEventListener: { value: vi.fn() },
        removeEventListener: { value: vi.fn() },
        style: { value: { setProperty: vi.fn(), removeProperty: vi.fn() } },
        focus: {
          value: () => {
            active = element;
          },
        },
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
    const body = prepare(create("http://www.w3.org/1999/xhtml", "body"));
    page.documentElement.appendChild(body);
    Object.defineProperties(page, {
      createElement: {
        value: (tag: string) => prepare(create("http://www.w3.org/1999/xhtml", tag)),
      },
      createElementNS: {
        value: (namespace: string | null, tag: string) => prepare(create(namespace, tag)),
      },
      body: { value: body },
      activeElement: { get: () => active ?? body },
      defaultView: { value: browser },
      addEventListener: {
        value: (type: string, handler: EventListener) => {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)?.add(handler);
        },
      },
      removeEventListener: {
        value: (type: string, handler: EventListener) => listeners.get(type)?.delete(handler),
      },
    });
    vi.stubGlobal("window", browser);
    vi.stubGlobal("document", page);
    vi.stubGlobal("Node", {
      [Symbol.hasInstance](value: unknown) {
        return Boolean(value && typeof value === "object" && "nodeType" in value);
      },
    });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = page.createElement("div");
    body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const render = async (extra: Partial<Parameters<typeof SolidReasoningMenu>[0]> = {}) =>
    act(async () =>
      root.render(createElement(SolidReasoningMenu, { ...defaults, onChange: changed, ...extra })),
    );
  const open = async () => act(async () => props(trigger()).onClick?.());
  const key = async (value: string) => {
    const menu = find("reasoning-menu-panel");
    if (!menu) throw new Error("Missing reasoning menu");
    await act(async () =>
      props(menu).onKeyDown?.({ key: value, preventDefault: vi.fn(), stopPropagation: vi.fn() }),
    );
  };

  it("mounts only on demand, focuses the saved option, and keeps keyboard navigation separate from persistence", async () => {
    await render();
    expect(find("reasoning-menu-panel")).toBeUndefined();
    await open();
    expect(active).toBe(find("reasoning-menu-option-1"));
    await key("End");
    expect(active).toBe(find("reasoning-menu-option-2"));
    await key("ArrowDown");
    expect(active).toBe(find("reasoning-menu-option-0"));
    expect(changed).not.toHaveBeenCalled();
    await act(async () => props(find("reasoning-menu-option-0") as HTMLElement).onClick?.());
    expect(changed).toHaveBeenCalledExactlyOnceWith(0);
    expect(find("reasoning-menu-panel")).toBeUndefined();
    expect(active).toBe(trigger());
    expect(listeners.get("pointerdown")?.size).toBe(0);
  });

  it("does not write the same choice and releases the portal on Escape, outside click, or a disabled model", async () => {
    await render();
    await open();
    await act(async () => props(find("reasoning-menu-option-1") as HTMLElement).onClick?.());
    expect(changed).not.toHaveBeenCalled();
    await open();
    await key("Escape");
    expect(active).toBe(trigger());
    expect(find("reasoning-menu-panel")).toBeUndefined();
    await open();
    await act(async () => {
      for (const listener of listeners.get("pointerdown") ?? [])
        listener({ target: container } as unknown as Event);
    });
    expect(find("reasoning-menu-panel")).toBeUndefined();
    await open();
    await render({ disabled: true });
    expect(trigger().hasAttribute("disabled")).toBe(true);
    expect(find("reasoning-menu-panel")).toBeUndefined();
    expect(listeners.get("pointerdown")?.size).toBe(0);
    expect(changed).not.toHaveBeenCalled();
  });
});
