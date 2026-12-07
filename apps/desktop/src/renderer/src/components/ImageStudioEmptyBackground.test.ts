import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import appSource from "../App.tsx?raw";
import { IMAGE_STUDIO_BACKGROUNDS } from "../lib/image-studio-backgrounds";
import studioSource from "./ImageStudio.tsx?raw";
import { ImageStudioEmptyBackground } from "./ImageStudioEmptyBackground";

describe("ImageStudioEmptyBackground", () => {
  it.each(IMAGE_STUDIO_BACKGROUNDS)(
    "renders bounded offline decorative %s without stealing focus",
    (mode) => {
      const markup = renderToStaticMarkup(
        createElement(ImageStudioEmptyBackground, { mode, enabled: true }),
      );
      expect(markup).toContain(`data-image-studio-background="${mode}"`);
      expect(markup).toContain('aria-hidden="true"');
      expect(markup).toContain('data-background-state="paused"');
      expect(markup.match(/<img /g)?.length ?? 0).toBe(
        mode === "drift-wall" ? 75 : mode === "dither" ? 0 : 15,
      );
      expect(markup.match(/<canvas/g)?.length ?? 0).toBe(mode === "dither" ? 1 : 0);
      expect(markup).not.toMatch(/https?:|<button|<a |tabindex|<video/);
    },
  );

  it("uses actual studio entries and removes all background renderers for real canvases", () => {
    expect(studioSource).toContain(
      "const emptyStudioEntry = decorativeBackgrounds && active && loaded && !currentDocument",
    );
    expect(studioSource).toContain(
      "enterStudioBackground(backgroundEntry.current, emptyStudioEntry)",
    );
    expect(studioSource).toMatch(
      /decorativeBackgrounds && !currentDocument\s*\?\s*\(\s*<ImageStudioEmptyBackground\s+mode=\{emptyBackground\}\s+enabled=\{emptyEffectsActive\}\s+webglEnabled=\{webglEnabled\}/,
    );
    expect(studioSource).toContain("emptyEffectsActive ? <ImageStudioTrail");
    expect(studioSource).toContain('data-testid="image-canvas-new"');
    expect(studioSource).toContain('data-testid="image-canvas-import"');
    expect(appSource).toContain("webglEnabled={preferences.orbit3dEnabled}");
    expect(appSource).toContain('decorativeBackgrounds={activeStyle === "simple" || optical}');
  });

  it("retains the selected static spiral without a canvas when 3D is off", () => {
    const markup = renderToStaticMarkup(
      createElement(ImageStudioEmptyBackground, {
        mode: "spiral-3d",
        enabled: true,
        webglEnabled: false,
      }),
    );
    expect(markup).toContain('data-image-studio-background="spiral-3d"');
    expect(markup.match(/<img /g)).toHaveLength(15);
    expect(markup).not.toContain("<canvas");
  });
});
