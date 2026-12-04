import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ImageStudioDriftWall } from "./ImageStudioDriftWall";

describe("ImageStudioDriftWall", () => {
  it("renders a bounded decorative wall from only the existing offline art pool", () => {
    const markup = renderToStaticMarkup(createElement(ImageStudioDriftWall, { enabled: true }));
    expect(markup).toContain('data-reactbits-drift-wall="empty-studio"');
    expect(markup).toContain('data-drift-state="paused"');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup.match(/data-drift-column=/g)).toHaveLength(5);
    expect(markup.match(/data-drift-copy=/g)).toHaveLength(25);
    expect(markup.match(/<img /g)).toHaveLength(75);
    expect(
      new Set([...markup.matchAll(/<img[^>]*src="([^"]+)"/g)].map((match) => match[1])).size,
    ).toBe(3);
    expect(markup).not.toMatch(/https?:|<button|<a |tabindex|<canvas|<video/);
  });

  it("keeps artwork visible in the disabled initial state instead of deleting the background", () => {
    const markup = renderToStaticMarkup(createElement(ImageStudioDriftWall, { enabled: false }));
    expect(markup.match(/<img /g)).toHaveLength(75);
    expect(markup).not.toMatch(/<div[^>]*\shidden(?:=|\s|>)/);
  });
});
