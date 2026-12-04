import { afterEach, describe, expect, it, vi } from "vitest";
import {
  composerInputSizing,
  resetComposerInputHeight,
  resizeComposerInput,
} from "./composer-sizing";

function field(mode: "native" | "measured", scrollHeight = 84) {
  let height = "180px";
  const writes: string[] = [];
  const readScrollHeight = vi.fn(() => scrollHeight);
  const input = {
    dataset: { composerAutosize: mode },
    value: "restored\ndraft\n正文",
    selectionStart: 4,
    selectionEnd: 9,
    style: {
      get height() {
        return height;
      },
      set height(value: string) {
        height = value;
        writes.push(value);
      },
    },
    get scrollHeight() {
      expect(height).toBe("auto");
      return readScrollHeight();
    },
  };
  return { input: input as unknown as HTMLTextAreaElement, writes, readScrollHeight };
}

afterEach(() => {
  vi.unstubAllGlobals();
});
describe("composer sizing mode", () => {
  it("selects native sizing only when the renderer advertises content sizing", () => {
    const supports = vi.fn(() => true);
    vi.stubGlobal("CSS", { supports });
    expect(composerInputSizing()).toBe("native");
    expect(supports).toHaveBeenCalledWith("field-sizing", "content");
  });

  it("retains measured sizing when the property is unsupported", () => {
    vi.stubGlobal("CSS", { supports: () => false });
    expect(composerInputSizing()).toBe("measured");
  });

  it("retains measured sizing when CSS feature detection is unavailable", () => {
    vi.stubGlobal("CSS", undefined);
    expect(composerInputSizing()).toBe("measured");
  });
});

describe("composer height updates", () => {
  it("does not measure or mutate native fields while typing or clearing", () => {
    const current = field("native");
    resizeComposerInput(current.input);
    resetComposerInputHeight(current.input);
    expect(current.writes).toEqual([]);
    expect(current.readScrollHeight).not.toHaveBeenCalled();
  });

  it.each([84, 132, 240, 600])(
    "preserves measured fallback sizing for a %ipx draft",
    (scrollHeight) => {
      const current = field("measured", scrollHeight);
      resizeComposerInput(current.input);
      expect(current.writes).toEqual(["auto", `${Math.min(240, scrollHeight)}px`]);
      expect(current.readScrollHeight).toHaveBeenCalledOnce();
    },
  );

  it("allows the measured fallback to shrink after clearing without a layout read", () => {
    const current = field("measured");
    resetComposerInputHeight(current.input);
    expect(current.writes).toEqual(["auto"]);
    expect(current.readScrollHeight).not.toHaveBeenCalled();
  });

  it.each(["native", "measured"] as const)(
    "leaves draft text and selection untouched in %s mode",
    (mode) => {
      const current = field(mode);
      resizeComposerInput(current.input);
      resetComposerInputHeight(current.input);
      expect(current.input.value).toBe("restored\ndraft\n正文");
      expect(current.input.selectionStart).toBe(4);
      expect(current.input.selectionEnd).toBe(9);
    },
  );

  it("accepts an unmounted or formatted field without scheduling work", () => {
    expect(() => resizeComposerInput(null)).not.toThrow();
    expect(() => resetComposerInputHeight(null)).not.toThrow();
  });
});
