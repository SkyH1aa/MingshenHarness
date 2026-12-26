import { describe, expect, it } from "vitest";
import {
  APPROVAL_DETAIL_MAX_LENGTH,
  APPROVAL_DETAIL_PREVIEW_LENGTH,
  APPROVAL_REVIEW_MAX_LENGTH,
  approvalDetailText,
  approvalDisplayText,
  approvalReviewReason,
  approvalToolName,
} from "./approval-panel";

describe("approval panel text guards", () => {
  it("preserves ordinary strings and safely describes malformed values", () => {
    expect(approvalDisplayText("npm test")).toBe("npm test");
    expect(approvalDisplayText(null, "fallback")).toBe("fallback");
    expect(approvalDisplayText(42)).toBe("42");
    expect(approvalDisplayText({ command: "npm test" })).toBe('{"command":"npm test"}');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(approvalDisplayText(circular, "fallback")).toBe("fallback");
  });

  it("keeps a bounded preview while leaving full detail available on demand", () => {
    const detail = approvalDetailText("x".repeat(APPROVAL_DETAIL_MAX_LENGTH + 50));
    expect(detail.truncated).toBe(true);
    expect(detail.preview).toHaveLength(APPROVAL_DETAIL_PREVIEW_LENGTH + 2);
    expect(detail.text.length).toBeLessThan(APPROVAL_DETAIL_MAX_LENGTH + 40);
    expect(detail.text).toContain("已截断");
  });

  it("bounds automatic review reasons and normalizes missing tool names", () => {
    expect(approvalReviewReason(undefined, "manual review")).toBe("manual review");
    expect(
      approvalReviewReason("r".repeat(APPROVAL_REVIEW_MAX_LENGTH + 1), "fallback").length,
    ).toBe(APPROVAL_REVIEW_MAX_LENGTH + 1);
    expect(approvalToolName(null)).toBe("unknown");
    expect(approvalToolName("write_file")).toBe("write_file");
  });
});
