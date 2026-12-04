import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type HomeVideoLine,
  type HomeVideoMask,
  measureHomeVideoMask,
  serializeHomeVideoMask,
} from "./home-video-mask";

const baseLine: HomeVideoLine = { text: "真实标题", x: 0, baseline: 32, width: 128 };
const base: HomeVideoMask = {
  width: 240,
  height: 80,
  fontFamily: 'Georgia, "Songti SC", serif',
  fontSize: 32,
  fontWeight: "500",
  fontStyle: "normal",
  fontStretch: "100%",
  letterSpacing: "0px",
  direction: "ltr",
  lines: [baseLine],
};

function mockLayout(title: string, perLine = 6, direction = "ltr") {
  const segments = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(title),
  );
  const boxes = new Map(
    segments.map((part, index) => {
      const left = 40 + (index % perLine) * 20;
      const top = 20 + Math.floor(index / perLine) * 40;
      return [part.index, { left, right: left + 20, top, bottom: top + 30, width: 20, height: 30 }];
    }),
  );
  let start = 0;
  const detach = vi.fn();
  const read = vi.fn(() => [boxes.get(start)]);
  const range = {
    setStart: (_node: unknown, offset: number) => {
      start = offset;
    },
    setEnd: vi.fn(),
    getClientRects: read,
    detach,
  };
  const context = {
    font: "",
    measureText: () => ({ fontBoundingBoxAscent: 24, fontBoundingBoxDescent: 6 }),
  };
  const node = { nodeType: 3 };
  const element = {
    textContent: title,
    childNodes: [node],
    firstChild: node,
    getBoundingClientRect: () => ({
      left: 40,
      top: 20,
      width: perLine * 20,
      height: Math.ceil(segments.length / perLine) * 40,
    }),
  };
  vi.stubGlobal(
    "Node",
    class TestNode {
      static TEXT_NODE = 3;
      nodeType = 3;
    },
  );
  vi.stubGlobal("document", {
    createRange: () => range,
    createElement: () => ({ getContext: () => context }),
  });
  vi.stubGlobal("getComputedStyle", () => ({
    fontFamily: base.fontFamily,
    fontSize: "32px",
    fontWeight: "500",
    fontStyle: "normal",
    fontStretch: "100%",
    letterSpacing: "0px",
    direction,
  }));
  return { element: element as unknown as HTMLElement, range, context, read, detach };
}

afterEach(() => vi.unstubAllGlobals());

describe("safe actual-layout home VideoText mask", () => {
  it("serializes measured multi-line SVG without a fixed vw font or a destructive text replacement", () => {
    const svg = serializeHomeVideoMask({
      ...base,
      lines: [baseLine, { text: "second line", x: 4, baseline: 70, width: 180 }],
    });
    expect(svg).toContain('viewBox="0 0 240 80"');
    expect(svg).toContain('font-family="Georgia, &quot;Songti SC&quot;, serif"');
    expect(svg?.match(/<text /g)).toHaveLength(2);
    expect(svg).toContain('textLength="180" lengthAdjust="spacingAndGlyphs"');
    expect(svg).not.toContain("vw");
  });

  it("escapes title and font attributes rather than injecting user markup or external references", () => {
    const svg = serializeHomeVideoMask({
      ...base,
      fontFamily: '" onload="alert(1)',
      lines: [{ text: '<script>alert(1)</script> & "标题"', x: 0, baseline: 30, width: 240 }],
    });
    expect(svg).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;标题&quot;");
    expect(svg).toContain('font-family="&quot; onload=&quot;alert(1)"');
    expect(svg).not.toContain("<script");
    expect(svg).not.toContain("<image");
  });

  it.each(["\u0000", "\ud800", "\uffff"])(
    "rejects invalid XML text %j instead of making a corrupt mask",
    (text) => {
      expect(serializeHomeVideoMask({ ...base, lines: [{ ...baseLine, text }] })).toBeNull();
    },
  );

  it("uses measured grapheme wraps for Chinese, combining marks, emoji and English", () => {
    const title = "你好👩‍💻e\u0301<>& English";
    const fixture = mockLayout(title, 4);
    const mask = measureHomeVideoMask(fixture.element, title);
    expect(mask?.lines[0]?.text).toBe("你好👩‍💻e\u0301");
    expect(mask?.lines.map((line) => line.text).join("")).toBe(title);
    expect(mask?.lines.map((line) => line.baseline)).toEqual([24, 64, 104, 144]);
    expect(mask?.fontFamily).toBe(base.fontFamily);
    expect(fixture.detach).toHaveBeenCalledOnce();
  });

  it("follows RTL direction and anchors each line at its measured right edge", () => {
    const title = "مرحبا عالم";
    const fixture = mockLayout(title, 5, "rtl");
    const mask = measureHomeVideoMask(fixture.element, title);
    expect(mask?.direction).toBe("rtl");
    expect(mask?.lines[0]?.x).toBe(100);
    expect(serializeHomeVideoMask(mask ?? base)).toContain('direction="rtl"');
  });

  it("keeps the complete DOM title as fallback for zero bounds, huge text or unknown font metrics", () => {
    const fixture = mockLayout("完整标题");
    fixture.context.measureText = () => ({
      fontBoundingBoxAscent: Number.NaN,
      fontBoundingBoxDescent: 6,
    });
    expect(measureHomeVideoMask(fixture.element, "完整标题")).toBeNull();
    expect(fixture.element.textContent).toBe("完整标题");
    fixture.element.getBoundingClientRect = () => ({ width: 0, height: 30 }) as DOMRect;
    expect(measureHomeVideoMask(fixture.element, "完整标题")).toBeNull();
    const huge = mockLayout("中".repeat(513));
    expect(measureHomeVideoMask(huge.element, "中".repeat(513))).toBeNull();
    expect(huge.read).not.toHaveBeenCalled();
  });

  it("does not measure a changing typewriter span or a different accessible title", () => {
    const fixture = mockLayout("真实完整文本");
    expect(measureHomeVideoMask(fixture.element, "真实")).toBeNull();
    expect(fixture.read).not.toHaveBeenCalled();
  });

  it("bounds geometry and line count without truncating user content", () => {
    expect(serializeHomeVideoMask({ ...base, width: 4097 })).toBeNull();
    expect(serializeHomeVideoMask({ ...base, height: Number.POSITIVE_INFINITY })).toBeNull();
    expect(serializeHomeVideoMask({ ...base, lines: Array(33).fill(baseLine) })).toBeNull();
    expect(serializeHomeVideoMask({ ...base, lines: [{ ...baseLine, width: 0 }] })).toBeNull();
  });
});
