import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WorkflowLinkedText } from "./WorkflowLinkedText";

vi.mock("../i18n/index", () => ({ useLocale: () => "zh-CN" }));

const render = (text: string, maxLength?: number) =>
  renderToStaticMarkup(
    createElement(WorkflowLinkedText, { text, ...(maxLength == null ? {} : { maxLength }) }),
  );

describe("workflow links in displayed output", () => {
  it("preserves every character around sources, balanced URL parentheses and CJK punctuation", () => {
    const text = "来源（https://example.org/A_(B)），再读 [https://[::1]/a].";
    const html = render(text);
    expect(html).toContain('href="https://example.org/A_(B)"');
    expect(html).toContain('href="https://[::1]/a"');
    expect(html.replace(/<[^>]+>/g, "")).toBe(text);
  });

  it("does not create an actionable destination from a URL cut off in a terminal excerpt", () => {
    const url = "https://example.org/a";
    expect(render(`${url} longer output`, url.length)).toContain(`href="${url}"`);
    expect(render(`${url}-section/result`, url.length)).toBe(`${url}…`);
    expect(render(`(${url})!`)).toContain(`href="${url}"`);
    expect(render("https://someone@example.org/test")).not.toContain("<a");
  });

  it("bounds large-output linkification without dropping any raw text", () => {
    const text = `${"x".repeat(32760)} https://example.org/long`;
    expect(render(text)).toBe(text);
    const many = "https://example.org/a ".repeat(40);
    const html = render(many);
    expect(html.match(/<a /g)).toHaveLength(32);
    expect(html.replace(/<[^>]+>/g, "")).toBe(many);
  });
});
