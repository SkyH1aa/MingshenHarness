import { describe, expect, it } from "vitest";
import { terminalSurface } from "./terminal-surface";

describe("terminal canvas material", () => {
  it.each([
    [true, "#ffffff", "#202020", "33"],
    [false, "#000000", "#efefef", "40"],
    [true, "#fff0f6", "#8f255b", "33"],
    [false, "#160e1e", "#dd9aff", "40"],
    [true, "#F5F3F1", "#C34525", "33"],
    [false, "#101115", "#4DDBE8", "40"],
  ] as const)("uses current ground and focus (%s, %s, %s)", (day, ground, focus, alpha) => {
    const variables: Record<string, string> = { "--bg": ground, "--focus": focus };
    expect(terminalSurface((name) => variables[name] ?? "", day)).toEqual({
      background: ground,
      cursor: focus,
      cursorAccent: ground,
      selectionBackground: focus + alpha,
    });
  });

  it("does not append hex alpha to forced-color keywords", () => {
    const variables: Record<string, string> = {
      "--bg": "Canvas",
      "--focus": "Highlight",
      "--brand-soft": "Highlight",
    };
    expect(terminalSurface((name) => variables[name] ?? "", true).selectionBackground).toBe(
      "Highlight",
    );
  });
});
