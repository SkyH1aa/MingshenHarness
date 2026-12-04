import { DOMImplementation } from "@xmldom/xmldom";
import { act, type ComponentProps, createElement } from "react";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceEntry } from "../../../shared/domain";
import type { LocalReviewFile } from "../../../shared/local-review";
import { fileTreeKeyAction } from "./FileTreeNavigation";
import { flattenReviewTree, makeReviewTree, ReviewFileTree } from "./ReviewFileTree";
import {
  flattenWorkspaceTree,
  mergeWorkspaceTreeEntries,
  WorkspaceFileTree,
  type WorkspaceTreeDirectory,
} from "./WorkspacePanel";

vi.mock("../i18n", () => ({ useLocale: () => "en" }));
vi.mock("../i18n/index", () => ({
  useLocale: () => "en",
  getLocale: () => "en",
  tr: (text: string) => text,
}));

const rootPath = "C:/owned-tree";
const entry = (path: string, directory = false): WorkspaceEntry => ({
  path: `${rootPath}/${path}`,
  relativePath: path,
  name: path.split("/").at(-1) ?? path,
  directory,
  size: directory ? 0 : 20,
});
const reviewFile = (path: string): LocalReviewFile => ({
  path,
  absolutePath: `${rootPath}/${path}`,
  changeType: "modified",
  additions: 2,
  deletions: 1,
  diff: null,
  version: path,
});
const loadedDirectory = (
  entries: WorkspaceEntry[],
  nextOffset: number | null = null,
): WorkspaceTreeDirectory => ({
  entries,
  nextOffset,
  loading: false,
  loaded: true,
  error: null,
});

describe("file tree data and navigation", () => {
  it("merges real pages by path, replacing metadata and retaining directory-first ordering", () => {
    const previous = [entry("z.ts"), entry("b", true)];
    const duplicate = { ...entry("z.ts"), size: 31 };
    expect(
      mergeWorkspaceTreeEntries(previous, [entry("a.ts"), duplicate, entry("a", true)]),
    ).toEqual([entry("a", true), entry("b", true), entry("a.ts"), duplicate]);
    expect(previous[0]?.size).toBe(20);
  });

  it("preserves every large-tree entry and exposes independent root and nested continuation rows", () => {
    const folder = entry("src", true);
    const children = Array.from({ length: 4096 }, (_, index) => entry(`src/file-${index}.ts`));
    const state = new Map([[folder.path, loadedDirectory(children, 4096)]]);
    const rows = flattenWorkspaceTree([folder, entry("README.md")], new Set([folder.path]), state, {
      nextOffset: 128,
      loading: false,
      error: null,
    });
    expect(rows.filter((row) => row.entry)).toHaveLength(4098);
    expect(rows.filter((row) => row.pagePath).map((row) => row.pagePath)).toEqual([
      folder.path,
      ".",
    ]);
    expect(flattenWorkspaceTree([folder], new Set(), state)).toHaveLength(1);
    expect(state.get(folder.path)?.entries).toHaveLength(4096);
  });

  it("keeps compact Diff hierarchy, current-page file identities and collapse state", () => {
    const files = [
      reviewFile("src/nested/deep/a.ts"),
      reviewFile("src/nested/deep/b.ts"),
      reviewFile("README.md"),
    ];
    const tree = makeReviewTree(files);
    const expanded = flattenReviewTree(tree, new Set());
    expect(expanded[0]).toMatchObject({ label: "src/nested/deep", count: 2, directory: true });
    expect(expanded.filter((row) => row.file).map((row) => row.file)).toEqual(files);
    const collapsed = flattenReviewTree(tree, new Set(["src/nested/deep"]));
    expect(collapsed.map((row) => row.path)).toEqual(["src/nested/deep", "README.md"]);
    expect(
      flattenReviewTree(makeReviewTree([reviewFile("other/file.ts")]), new Set())[0]?.path,
    ).toBe("other");
  });

  it("uses visible order for Home/End, arrows, disclosure and activation without wrapping", () => {
    const rows = [
      { id: "src", parentId: null, directory: true, expanded: true },
      { id: "src/a", parentId: "src", directory: false },
      { id: "last", parentId: null, directory: false },
    ];
    expect(fileTreeKeyAction(rows, 0, "ArrowRight")).toEqual({ type: "focus", id: "src/a" });
    expect(fileTreeKeyAction(rows, 1, "ArrowLeft")).toEqual({ type: "focus", id: "src" });
    expect(fileTreeKeyAction(rows, 0, "ArrowLeft")).toEqual({ type: "collapse", id: "src" });
    expect(
      fileTreeKeyAction(
        [{ id: "src", parentId: null, directory: true, expanded: false }],
        0,
        "ArrowRight",
      ),
    ).toEqual({ type: "expand", id: "src" });
    expect(fileTreeKeyAction(rows, 1, "Home")).toEqual({ type: "focus", id: "src" });
    expect(fileTreeKeyAction(rows, 0, "End")).toEqual({ type: "focus", id: "last" });
    expect(fileTreeKeyAction(rows, 0, "ArrowUp")).toEqual({ type: "focus", id: "src" });
    expect(fileTreeKeyAction(rows, 2, "ArrowDown")).toEqual({ type: "focus", id: "last" });
    expect(fileTreeKeyAction(rows, 1, "Enter")).toEqual({ type: "activate", id: "src/a" });
    expect(fileTreeKeyAction(rows, 1, " ")).toEqual({ type: "activate", id: "src/a" });
    expect(fileTreeKeyAction(rows, 1, "Tab")).toBeNull();
    expect(fileTreeKeyAction([], 0, "End")).toBeNull();
  });

  it("keeps existing Diff selection, open-file action and accessible hierarchy markup", () => {
    const file = reviewFile("src/index.ts");
    const markup = renderToStaticMarkup(
      createElement(ReviewFileTree, {
        files: [file],
        renderFile: (value) =>
          createElement(
            "div",
            { className: "local-review__file is-selected", "data-review-file": value.path },
            createElement(
              "button",
              { className: "local-review__file-main", type: "button" },
              value.path,
            ),
            createElement(
              "button",
              { className: "local-review__open-file", type: "button" },
              "Open file",
            ),
          ),
      }),
    );
    expect(markup).toContain('role="tree"');
    expect(markup).toContain('aria-expanded="true"');
    expect(markup).toContain('data-folder-open="true"');
    expect(markup).toContain('aria-level="2"');
    expect(markup).toContain('aria-selected="true"');
    expect(markup).toContain('data-review-file="src/index.ts"');
    expect(markup).toContain('class="local-review__open-file"');
  });
});

describe("committed file trees", () => {
  let root: Root;
  let container: HTMLDivElement;
  let active: Element | null;
  const listPage = vi.fn();
  const folderGlyph = (row: Element) =>
    Array.from(row.getElementsByTagName("span")).find((span) =>
      span.hasAttribute("data-folder-glyph"),
    );

  beforeEach(async () => {
    active = null;
    listPage.mockReset();
    const document = new DOMImplementation().createDocument(
      "http://www.w3.org/1999/xhtml",
      "html",
      null,
    );
    const createElementNS = document.createElementNS.bind(document);
    const window = {
      document,
      HTMLIFrameElement: class {},
      setTimeout,
      clearTimeout,
      requestAnimationFrame: (callback: FrameRequestCallback) =>
        setTimeout(() => callback(performance.now()), 0),
      cancelAnimationFrame: clearTimeout,
      mingshen: { listWorkspacePage: listPage },
    };
    const prepare = <T extends Element>(element: T): T => {
      const listeners = new Map<string, Set<() => void>>();
      let scrollTop = 0;
      Object.defineProperties(element, {
        addEventListener: {
          value: (name: string, listener: () => void) => {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name)?.add(listener);
          },
        },
        removeEventListener: {
          value: (name: string, listener: () => void) => listeners.get(name)?.delete(listener),
        },
        style: { value: {} },
        offsetWidth: { value: 320 },
        offsetHeight: { value: 300 },
        scrollHeight: {
          get: () => {
            const height = Reflect.get(element.firstChild ?? {}, "style")?.height;
            return Number.parseFloat(String(height ?? "300"));
          },
        },
        scrollTop: { get: () => scrollTop },
        scrollTo: {
          value: ({ top = 0 }: { top?: number }) => {
            scrollTop = top;
            for (const listener of listeners.get("scroll") ?? []) listener();
          },
        },
        focus: {
          value: () => {
            active = element;
            props(element).onFocus?.({ currentTarget: element } as never);
          },
        },
        click: {
          value: () => props(element).onClick?.({ currentTarget: element } as never),
        },
      });
      return element;
    };
    Object.defineProperties(document, {
      createElement: {
        value: (tag: string) => prepare(createElementNS("http://www.w3.org/1999/xhtml", tag)),
      },
      createElementNS: {
        value: (namespace: string | null, tag: string) => prepare(createElementNS(namespace, tag)),
      },
      defaultView: { value: window },
      activeElement: { get: () => active ?? document.documentElement },
      addEventListener: { value: () => {} },
      removeEventListener: { value: () => {} },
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

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  function props(element: Element): Record<string, ((event: never) => void) | undefined> {
    const key = Object.keys(element).find((name) => name.startsWith("__reactProps$"));
    if (!key) throw new Error("Tree element has no committed React props");
    return Reflect.get(element, key);
  }
  function buttons() {
    return Array.from(container.getElementsByTagName("button"));
  }
  function button(id: string) {
    const result = buttons().find((node) => node.getAttribute("data-tree-id") === id);
    if (!result) throw new Error(`Tree row is not mounted: ${id}`);
    return result;
  }
  async function key(id: string, value: string) {
    const currentTarget = button(id);
    await act(async () => {
      props(currentTarget).onKeyDown?.({ key: value, preventDefault() {}, currentTarget } as never);
    });
  }
  async function click(id: string) {
    await act(async () => props(button(id)).onClick?.({} as never));
  }
  async function render(override: Partial<ComponentProps<typeof WorkspaceFileTree>> = {}) {
    const value = {
      root: rootPath,
      entries: [entry("src", true), entry("README.md")],
      nextOffset: null,
      loading: false,
      error: null,
      selectedPath: null,
      onLoadMore: vi.fn(),
      onRetry: vi.fn(),
      onOpenFile: vi.fn(async () => {}),
      en: true,
      ...override,
    };
    await act(async () => root.render(createElement(WorkspaceFileTree, value)));
    return value;
  }

  it("loads only expanded directories, caches empty results and keeps selection separate from focus", async () => {
    listPage.mockResolvedValue({ entries: [], nextOffset: null });
    await render({ selectedPath: entry("README.md").path });
    expect(button(entry("README.md").path).getAttribute("aria-selected")).toBe("true");
    expect(listPage).not.toHaveBeenCalled();
    await key(entry("src").path, "ArrowRight");
    expect(listPage).toHaveBeenCalledExactlyOnceWith(rootPath, "src", 0);
    expect(button(entry("src").path).getAttribute("aria-expanded")).toBe("true");
    expect(folderGlyph(button(entry("src").path))?.getAttribute("data-folder-open")).toBe("true");
    await key(entry("src").path, "ArrowLeft");
    expect(folderGlyph(button(entry("src").path))?.getAttribute("data-folder-open")).toBe("false");
    await key(entry("src").path, "ArrowRight");
    expect(listPage).toHaveBeenCalledTimes(1);
    expect(button(entry("README.md").path).getAttribute("aria-selected")).toBe("true");
  });

  it("makes root and child next pages naturally reachable without dropping previous files", async () => {
    listPage
      .mockResolvedValueOnce({ entries: [entry("src/first.ts")], nextOffset: 128 })
      .mockResolvedValueOnce({ entries: [entry("src/last.ts")], nextOffset: null });
    const value = await render({ nextOffset: 128 });
    await click(entry("src").path);
    await click(`page:${entry("src").path}`);
    expect(listPage.mock.calls).toEqual([
      [rootPath, "src", 0],
      [rootPath, "src", 128],
    ]);
    expect(button(entry("src/first.ts").path)).toBeDefined();
    expect(button(entry("src/last.ts").path)).toBeDefined();
    expect(
      buttons().some((node) => node.getAttribute("data-tree-page") === entry("src").path),
    ).toBe(false);
    await click("page:.");
    expect(value.onLoadMore).toHaveBeenCalledOnce();
  });

  it("inherits focus and the only Tab stop when a final root page continuation disappears", async () => {
    const firstPage = Array.from({ length: 128 }, (_, index) =>
      entry(`file-${String(index).padStart(4, "0")}.ts`),
    );
    const value = await render({ entries: firstPage, nextOffset: 128 });
    await key(firstPage[0]?.path ?? "", "End");
    expect(active?.getAttribute("data-tree-id")).toBe("page:.");
    await key("page:.", "Enter");
    expect(value.onLoadMore).toHaveBeenCalledOnce();
    const finalFiles = Array.from({ length: 14 }, (_, index) =>
      entry(`file-${String(index + 128).padStart(4, "0")}.ts`),
    );
    await render({ ...value, entries: [...firstPage, ...finalFiles], nextOffset: null });
    expect(active?.getAttribute("data-tree-id")).toBe(finalFiles[0]?.path);
    expect(buttons().filter((node) => node.getAttribute("tabindex") === "0")).toEqual([active]);
    await key(finalFiles[0]?.path ?? "", "End");
    expect(active?.getAttribute("data-tree-id")).toBe(finalFiles.at(-1)?.path);
    await key(finalFiles.at(-1)?.path ?? "", "Enter");
    expect(value.onOpenFile).toHaveBeenCalledExactlyOnceWith(finalFiles.at(-1));
  });

  it("inherits focus from a removed child continuation without returning to the tree start", async () => {
    listPage
      .mockResolvedValueOnce({ entries: [entry("src/first.ts")], nextOffset: 128 })
      .mockResolvedValueOnce({ entries: [entry("src/last.ts")], nextOffset: null });
    await render();
    await key(entry("src").path, "ArrowRight");
    await key(entry("src").path, "ArrowRight");
    await key(entry("src/first.ts").path, "ArrowDown");
    expect(active?.getAttribute("data-tree-id")).toBe(`page:${entry("src").path}`);
    await key(`page:${entry("src").path}`, "Enter");
    expect(active?.getAttribute("data-tree-id")).toBe(entry("src/last.ts").path);
    expect(buttons().filter((node) => node.getAttribute("tabindex") === "0")).toEqual([active]);
    await key(entry("src/last.ts").path, "ArrowLeft");
    expect(active?.getAttribute("data-tree-id")).toBe(entry("src").path);
  });

  it("does not reclaim focus if the user leaves the tree while the root page loads", async () => {
    const value = await render({ entries: [entry("first.ts")], nextOffset: 128 });
    await key(entry("first.ts").path, "End");
    await key("page:.", "Enter");
    await key("page:.", "End");
    const tree = container.firstChild as Element;
    props(tree).onBlur?.({
      currentTarget: { contains: () => false },
      relatedTarget: null,
    } as never);
    active = document.documentElement;
    await render({
      ...value,
      entries: [...value.entries, entry("last.ts")],
      nextOffset: null,
    });
    expect(active).toBe(document.documentElement);
    expect(buttons().filter((node) => node.getAttribute("tabindex") === "0")).toEqual([
      button(entry("last.ts").path),
    ]);
  });

  it("exposes failed child page retry and preserves the loaded page on recovery", async () => {
    listPage
      .mockResolvedValueOnce({ entries: [entry("src/first.ts")], nextOffset: 128 })
      .mockRejectedValueOnce(new Error("Synthetic page failure"))
      .mockResolvedValueOnce({ entries: [entry("src/last.ts")], nextOffset: null });
    await render();
    await click(entry("src").path);
    await click(`page:${entry("src").path}`);
    expect(button(`page:${entry("src").path}`).textContent).toContain("Retry loading files");
    expect(button(entry("src/first.ts").path)).toBeDefined();
    await key(`page:${entry("src").path}`, "Enter");
    expect(listPage.mock.calls[2]).toEqual([rootPath, "src", 128]);
    expect(button(entry("src/last.ts").path)).toBeDefined();
  });

  it("bounds large directory DOM and focuses/open files beyond the initial virtual window", async () => {
    const entries = Array.from({ length: 4096 }, (_, index) =>
      entry(`file-${String(index).padStart(4, "0")}.ts`),
    );
    const value = await render({ entries });
    expect(buttons().length).toBeLessThan(40);
    expect(
      buttons().some((node) => node.getAttribute("data-tree-id") === entries.at(-1)?.path),
    ).toBe(false);
    await key(entries[0]?.path ?? "", "End");
    expect(active?.getAttribute("data-tree-id")).toBe(entries.at(-1)?.path);
    expect(buttons().length).toBeLessThan(40);
    await key(entries.at(-1)?.path ?? "", "Enter");
    expect(value.onOpenFile).toHaveBeenCalledExactlyOnceWith(entries.at(-1));
    await key(entries.at(-1)?.path ?? "", "Home");
    expect(active?.getAttribute("data-tree-id")).toBe(entries[0]?.path);
    expect(buttons().length).toBeLessThan(40);
  });

  it("returns from children to the parent and preserves disclosure when root pages refresh", async () => {
    listPage.mockResolvedValue({ entries: [entry("src/first.ts")], nextOffset: null });
    const value = await render();
    await key(entry("src").path, "ArrowRight");
    await key(entry("src").path, "ArrowRight");
    expect(active?.getAttribute("data-tree-id")).toBe(entry("src/first.ts").path);
    await key(entry("src/first.ts").path, "ArrowLeft");
    expect(active?.getAttribute("data-tree-id")).toBe(entry("src").path);
    await render({ ...value, entries: [...value.entries, entry("second.ts")] });
    expect(button(entry("src").path).getAttribute("aria-expanded")).toBe("true");
    expect(button(entry("src/first.ts").path)).toBeDefined();
  });

  it("keeps Diff folder keyboard disclosure and the existing file/open actions", async () => {
    const select = vi.fn();
    const open = vi.fn();
    const file = reviewFile("src/index.ts");
    await act(async () =>
      root.render(
        createElement(ReviewFileTree, {
          files: [file],
          renderFile: (value) =>
            createElement(
              "div",
              { className: "local-review__file is-selected" },
              createElement(
                "button",
                { className: "local-review__file-main", type: "button", onClick: select },
                value.path,
              ),
              createElement(
                "button",
                { className: "local-review__open-file", type: "button", onClick: open },
                "Open file",
              ),
            ),
        }),
      ),
    );
    await key("file:src/index.ts", "Home");
    expect(active?.getAttribute("data-tree-id")).toBe("folder:src");
    await key("folder:src", "ArrowLeft");
    expect(button("folder:src").getAttribute("aria-expanded")).toBe("false");
    const glyph = folderGlyph(button("folder:src"));
    expect(glyph?.getAttribute("data-folder-open")).toBe("false");
    expect(glyph?.getAttribute("aria-hidden")).toBe("true");
    expect(glyph?.hasAttribute("tabindex")).toBe(false);
    expect(buttons()).toHaveLength(1);
    await key("folder:src", "ArrowRight");
    expect(glyph?.getAttribute("data-folder-open")).toBe("true");
    await key("folder:src", "ArrowRight");
    expect(active?.getAttribute("data-tree-id")).toBe("file:src/index.ts");
    await key("file:src/index.ts", "Enter");
    expect(select).toHaveBeenCalledOnce();
    const openControl = buttons().find(
      (node) => node.getAttribute("class") === "local-review__open-file",
    );
    await act(async () => props(openControl as Element).onClick?.({} as never));
    expect(open).toHaveBeenCalledOnce();
    expect(button("file:src/index.ts").getAttribute("aria-selected")).toBe("true");
  });
});
