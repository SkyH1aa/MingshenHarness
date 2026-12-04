import { describe, expect, it } from "vitest";
import { GIT_REFERENCE_PAGE_SIZE, gitReferencePage, gitReferencePaths } from "./git-branched-menu";

describe("bounded read-only Git references", () => {
  const branches = Array.from(
    { length: 250 },
    (_, index) => `feature/${String(index).padStart(3, "0")}`,
  );
  it("pages every backend reference without mutating order, names or input", () => {
    const seen: string[] = [];
    for (let page = 0; page < 7; page++) {
      const result = gitReferencePage(branches, "", page);
      expect(result.rows.length).toBeLessThanOrEqual(GIT_REFERENCE_PAGE_SIZE);
      seen.push(...result.rows);
    }
    expect(seen).toEqual(branches);
    expect(new Set(seen).size).toBe(250);
    expect(gitReferencePage(branches, "", 999).page).toBe(6);
    expect(gitReferencePage(branches, "", -4).page).toBe(0);
  });
  it("searches across all pages, preserves literal branch names and handles empty matches", () => {
    expect(gitReferencePage(branches, "FEATURE/249", 0).rows).toEqual(["feature/249"]);
    expect(gitReferencePage(branches, "missing", 20)).toEqual({
      rows: [],
      total: 0,
      page: 0,
      pages: 1,
      offset: 0,
    });
    expect(gitReferencePage(["功能/修复", "origin/main", "fix/x<y"], " 功能 ", 0).rows).toEqual([
      "功能/修复",
    ]);
  });
  it("uses the fixed upstream curved trunk/reach geometry", () => {
    expect(gitReferencePaths(0)).toEqual({
      branch: "M 14 14 A 10 10 0 0 0 24 24 H 32",
      reach: "M 14 0 V 14 A 10 10 0 0 0 24 24 H 32",
    });
    expect(gitReferencePaths(1).reach).toContain("V 50 A 10 10");
  });
});
