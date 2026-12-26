export const APPROVAL_FEEDBACK_MAX_LENGTH = 2_000;
export const APPROVAL_DETAIL_PREVIEW_LENGTH = 4_000;
export const APPROVAL_DETAIL_MAX_LENGTH = 24_000;
export const APPROVAL_REVIEW_MAX_LENGTH = 2_000;

const TRUNCATED_NOTE = "[详情过长，已截断显示]";
const REVIEW_TRUNCATED_NOTE = "…";

export function approvalDisplayText(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return fallback;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint")
    return String(value);
  try {
    return JSON.stringify(value) ?? fallback;
  } catch {
    return fallback;
  }
}

export function approvalDetailText(value: unknown): {
  text: string;
  preview: string;
  truncated: boolean;
} {
  const full = approvalDisplayText(value, "");
  const truncated = full.length > APPROVAL_DETAIL_MAX_LENGTH;
  const text = truncated
    ? `${full.slice(0, APPROVAL_DETAIL_MAX_LENGTH).trimEnd()}\n\n${TRUNCATED_NOTE}`
    : full;
  const preview =
    full.length > APPROVAL_DETAIL_PREVIEW_LENGTH
      ? `${full.slice(0, APPROVAL_DETAIL_PREVIEW_LENGTH).trimEnd()}\n…`
      : full;
  return { text, preview, truncated };
}

export function approvalReviewReason(value: unknown, fallback: string): string {
  const reason = approvalDisplayText(value, fallback);
  return reason.length > APPROVAL_REVIEW_MAX_LENGTH
    ? `${reason.slice(0, APPROVAL_REVIEW_MAX_LENGTH).trimEnd()}${REVIEW_TRUNCATED_NOTE}`
    : reason;
}

export function approvalToolName(value: unknown): string {
  return approvalDisplayText(value, "unknown").slice(0, 200);
}
