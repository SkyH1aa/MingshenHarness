import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ModelCatalogRows } from "./ModelCatalogRows";

vi.mock("../i18n/index", () => ({ tr: (_key: string, values: number[]) => `more ${values[0]}` }));

function renderRows(items: number[], selected?: number) {
  const render = vi.fn((item: number) => createElement("span", { key: item }, item));
  const html = renderToStaticMarkup(
    createElement(ModelCatalogRows<number>, { items, selected, render }),
  );
  return { html, render };
}

describe("large model catalogs", () => {
  it("keeps the selected model accessible without rendering a whole large catalog", () => {
    const { html, render } = renderRows(
      Array.from({ length: 5000 }, (_, id) => id),
      4999,
    );
    expect(render).toHaveBeenCalledTimes(41);
    expect(html).toContain("<span>4999</span>");
    expect(html).toContain("more 4959");
  });

  it("never duplicates the selected model or adds an item excluded by search", () => {
    expect(renderRows([1, 2], 2).html).toBe("<span>1</span><span>2</span>");
    expect(renderRows([4999], 1).html).toBe("<span>4999</span>");
  });
});
