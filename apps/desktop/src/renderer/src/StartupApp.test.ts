import { describe, expect, it } from "vitest";
import { presentationStepList } from "./StartupApp";

describe("native startup presentation", () => {
  it("shows current progress even when the main process advanced before subscription", () => {
    const rows = presentationStepList("window", "zh-CN");
    expect(rows.map((row) => row.state)).toEqual(["complete", "complete", "active"]);
    expect(rows[2]?.label).toBe("打开工作区");
  });

  it("keeps the initial step readable and marks completion on native readiness", () => {
    const initial = presentationStepList("preparing", "en");
    expect(initial.map((row) => row.state)).toEqual(["active", "pending", "pending"]);
    expect(initial[0]?.label).toBe("Load preferences");
    expect(presentationStepList("ready", "en").every((row) => row.state === "complete")).toBe(true);
  });
});
