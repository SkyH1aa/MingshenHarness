import { describe, expect, it } from "vitest";
import { getHomeHeroTitles, homeBrandCopy, homeHeroCopy } from "./home-hero-copy";

describe("bilingual home Hero copy", () => {
  it("ships eleven paired, distinct and bounded natural phrases", () => {
    expect(homeHeroCopy).toHaveLength(11);
    for (const locale of ["zh-CN", "en"] as const) {
      const values = getHomeHeroTitles(locale);
      expect(new Set(values).size).toBe(11);
      expect(
        values.every((value) => value.trim() === value && value.length > 0 && value.length < 40),
      ).toBe(true);
      expect(homeBrandCopy(locale).replay).toContain("Haiming");
    }
    expect(getHomeHeroTitles("zh-CN")[0]).toBe("从一句目标开始");
    expect(getHomeHeroTitles("en")[0]).toBe("Start with a goal");
  });
});
