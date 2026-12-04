import { DOMImplementation } from "@xmldom/xmldom";
import { act, type ComponentProps, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionSearch } from "./SessionSearch";

type SearchProps = ComponentProps<typeof SessionSearch>;

describe("session search commit isolation", () => {
  let root: Root;
  let container: HTMLDivElement;
  let inputWrites: string[];

  beforeEach(async () => {
    inputWrites = [];
    const document = new DOMImplementation().createDocument(
      "http://www.w3.org/1999/xhtml",
      "html",
      null,
    );
    const createElementNS = document.createElementNS.bind(document);
    // Supply only the browser host hooks used by React's client commit path.
    const prepare = <T extends object>(element: T, tagName: string): T => {
      Object.defineProperties(element, {
        addEventListener: { value: () => {} },
        removeEventListener: { value: () => {} },
        style: { value: {} },
      });
      if (tagName === "input") {
        for (const [property, initial] of [
          ["type", "text"],
          ["name", ""],
        ] as const) {
          let value: string = initial;
          Object.defineProperty(element, property, {
            get: () => value,
            set: (next: string) => {
              inputWrites.push(property);
              value = next;
            },
          });
        }
      }
      return element;
    };
    const window = { document, HTMLIFrameElement: class {} };
    Object.defineProperties(document, {
      createElement: {
        value: (tagName: string) =>
          prepare(createElementNS("http://www.w3.org/1999/xhtml", tagName), tagName),
      },
      createElementNS: {
        value: (namespace: string | null, tagName: string) =>
          prepare(createElementNS(namespace, tagName), tagName),
      },
      defaultView: { value: window },
      activeElement: { get: () => document.documentElement },
      addEventListener: { value: () => {} },
      removeEventListener: { value: () => {} },
      oninput: { value: null },
    });
    vi.stubGlobal("window", window);
    vi.stubGlobal("document", document);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    document.documentElement.appendChild(host);
    container = host;
    const { createRoot } = await import("react-dom/client");
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  function render(props: SearchProps, revision = 0) {
    act(() =>
      root.render(
        createElement(
          "section",
          null,
          createElement("span", null, revision),
          createElement(SessionSearch, props),
        ),
      ),
    );
    const input = container.getElementsByTagName("input").item(0);
    if (!input) throw new Error("Session search input was not mounted");
    return input;
  }

  it("does not recommit the input when only its parent changes", () => {
    const props = { value: "", label: "Search sessions", onChange: vi.fn() };
    const input = render(props);
    expect(input.type).toBe("search");
    expect(inputWrites).toContain("type");
    inputWrites.length = 0;
    for (let revision = 1; revision <= 3; revision += 1) {
      expect(render({ ...props }, revision)).toBe(input);
      expect(container.getElementsByTagName("span").item(0)?.textContent).toBe(String(revision));
    }
    expect(inputWrites).toEqual([]);
  });

  it("commits a changed controlled search value", () => {
    const props = { value: "", label: "Search sessions", onChange: vi.fn() };
    const input = render(props);
    inputWrites.length = 0;
    expect(render({ ...props, value: "latest session" })).toBe(input);
    expect(input.value).toBe("latest session");
    expect(inputWrites).toContain("type");
  });

  it("updates both translated accessible label and placeholder", () => {
    const props = { value: "", label: "Search sessions", onChange: vi.fn() };
    const input = render(props);
    inputWrites.length = 0;
    render({ ...props, label: "\u641c\u7d22\u4f1a\u8bdd" });
    expect(input.getAttribute("placeholder")).toBe("\u641c\u7d22\u4f1a\u8bdd");
    expect(input.getAttribute("aria-label")).toBe("\u641c\u7d22\u4f1a\u8bdd");
    expect(inputWrites).toContain("type");
  });

  it("keeps a replacement callback fresh in the committed input props", () => {
    const previous = vi.fn();
    const next = vi.fn();
    const props = { value: "", label: "Search sessions", onChange: previous };
    const input = render(props);
    inputWrites.length = 0;
    render({ ...props, onChange: next });
    const key = Object.keys(input).find((name) => name.startsWith("__reactProps$"));
    expect(key).toBeDefined();
    const committed = Reflect.get(input, key as string) as {
      onChange: (event: { target: { value: string } }) => void;
    };
    committed.onChange({ target: { value: "new query" } });
    expect(next).toHaveBeenCalledExactlyOnceWith("new query");
    expect(previous).not.toHaveBeenCalled();
    expect(inputWrites).toContain("type");
  });
});
