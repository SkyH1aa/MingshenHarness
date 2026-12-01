import { describe, expect, it } from "vitest";
import { appendLivePreview } from "./chat-types";

describe("bounded live preview", () => {
  it("retains ordinary deltas and freezes once the visible budget is exhausted", () => {
    expect(appendLivePreview("first", " second")).toEqual({
      text: "first second",
      truncated: false,
    });
    const full = "x".repeat(32 * 1024);
    expect(appendLivePreview(full, "z")).toEqual({ text: full, truncated: true });
    expect(appendLivePreview("visible", "more", true)).toEqual({
      text: "visible",
      truncated: true,
    });
  });

  it("does not leave half of an emoji at a truncation boundary", () => {
    const prefix = "x".repeat(32 * 1024 - 1);
    expect(appendLivePreview(prefix, "😀next")).toEqual({ text: prefix, truncated: true });
    expect(appendLivePreview(`${prefix}\ud83d`, "\ude00next")).toEqual({
      text: prefix,
      truncated: true,
    });
  });
});
