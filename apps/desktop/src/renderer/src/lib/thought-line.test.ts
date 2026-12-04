import { describe, expect, it } from "vitest";
import type { RuntimeRunStatus } from "../../../shared/runtime";
import { allowsModelThought, thoughtPreviewPhase } from "./thought-line";

const available = {
  active: true,
  status: "running" as RuntimeRunStatus | null,
  preparing: false,
  stopping: false,
  waitingForRequest: false,
  compacting: false,
  executingTool: false,
};

describe("model thought lifecycle", () => {
  it("enables only an active model turn, with legacy live-run support", () => {
    expect(allowsModelThought(available)).toBe(true);
    expect(allowsModelThought({ ...available, status: null })).toBe(true);
    expect(allowsModelThought({ ...available, active: false })).toBe(false);
  });

  it.each([
    "accepted",
    "preparing",
    "waiting_approval",
    "waiting_user",
    "completed",
    "failed",
    "interrupted",
    "blocked_policy",
  ] satisfies RuntimeRunStatus[])("does not describe %s as model thinking", (status) => {
    expect(allowsModelThought({ ...available, status })).toBe(false);
  });

  it.each(["preparing", "stopping", "waitingForRequest", "compacting", "executingTool"] as const)(
    "stops the effect while %s",
    (blocker) => {
      expect(allowsModelThought({ ...available, [blocker]: true })).toBe(false);
    },
  );
});

describe("thought preview phase", () => {
  const preview = { runId: "current", text: "", reasoning: "" };

  it("does not attach feedback to a different session's or stale run's preview", () => {
    expect(thoughtPreviewPhase(null, "current")).toBe("inactive");
    expect(thoughtPreviewPhase(preview, undefined)).toBe("inactive");
    expect(thoughtPreviewPhase(preview, "stale")).toBe("inactive");
  });

  it("changes phase only at the waiting, reasoning and response boundaries", () => {
    expect(thoughtPreviewPhase(preview, "current")).toBe("waiting");
    expect(thoughtPreviewPhase({ ...preview, reasoning: "first" }, "current")).toBe("reasoning");
    expect(thoughtPreviewPhase({ ...preview, reasoning: "first plus more" }, "current")).toBe(
      "reasoning",
    );
    expect(
      thoughtPreviewPhase({ ...preview, reasoning: "summary", text: "reply" }, "current"),
    ).toBe("responding");
  });
});
