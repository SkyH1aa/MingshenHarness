import { describe, expect, it } from "vitest";
import { INTERFACE_STYLES } from "../../../shared/ui-preferences";
import { interfaceStyleCopy } from "./interface-style-copy";

describe("appearance labels", () => {
  it("gives every persisted style distinct bilingual day and night descriptions", () => {
    expect(INTERFACE_STYLES.map((style) => interfaceStyleCopy(style, false).name)).toEqual([
      "简约",
      "光轨",
      "两仪",
      "魅紫",
    ]);
    for (const style of INTERFACE_STYLES) {
      for (const english of [false, true]) {
        const copy = interfaceStyleCopy(style, english);
        expect(copy.name.length).toBeGreaterThan(0);
        expect(copy.day).not.toBe(copy.night);
        expect(copy.dayDetail).not.toBe(copy.nightDetail);
      }
    }
  });

  it("describes Orbit's actual vermilion and cyber materials rather than the obsolete glass palette", () => {
    expect(interfaceStyleCopy("orbit", false)).toMatchObject({
      day: "日间 · 朱红",
      night: "夜间 · 赛博",
    });
    const english = Object.values(interfaceStyleCopy("orbit", true)).join(" ");
    expect(english).toContain("Vermilion");
    expect(english).toContain("Cyber");
    expect(english).not.toMatch(/ice blue|neon violet|glass/i);
  });
});
