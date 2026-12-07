import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { VerificationActivityView } from "../../../shared/verification-activity";
import { VerificationActivityTrail } from "./VerificationActivityTrail";

vi.mock("../i18n/index", () => ({
  getLocale: () => "en",
  tr: (source: string) => source,
  useLocale: () => "en",
}));

function activity(
  status: VerificationActivityView["status"],
  commandId: string,
): VerificationActivityView {
  return {
    commandId,
    jobId: "job-1",
    label: `Check ${commandId}`,
    commandPreview: `pnpm check ${commandId}`,
    mandatory: true,
    coverage: "covered",
    dispatchPhase: status === "queued" ? "queued" : status === "running" ? "dispatched" : "settled",
    status,
    revision: 1,
    updatedAt: "2026-12-06T00:00:00.000Z",
    receipt: null,
  };
}

describe("verification activity trail", () => {
  it("renders explicit queued, running, passed, failed, blocked and unknown states", () => {
    const activities = [
      activity("queued", "queued"),
      activity("running", "running"),
      activity("passed", "passed"),
      activity("failed", "failed"),
      activity("blocked", "blocked"),
      activity("unknown", "unknown"),
    ];
    const html = renderToStaticMarkup(createElement(VerificationActivityTrail, { activities }));

    expect(html.match(/data-testid="workflow-verification-row"/g)).toHaveLength(6);
    for (const status of ["queued", "running", "passed", "failed", "blocked", "unknown"])
      expect(html).toContain(`data-status="${status}"`);
    for (const label of ["Queued", "Running", "Passed", "Failed", "Blocked", "Unknown"])
      expect(html).toContain(`>${label}<`);
  });

  it("renders nothing when no verification update is available", () => {
    expect(renderToStaticMarkup(createElement(VerificationActivityTrail, { activities: [] }))).toBe(
      "",
    );
  });
});
