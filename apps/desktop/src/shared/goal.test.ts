import { describe, expect, it } from "vitest";
import {
  type GoalAcceptanceVerifierKind,
  type GoalJsonObject,
  MAX_GOAL_ARTIFACT_PATH_CHARS,
  MAX_GOAL_DELIVERY_ID_CHARS,
  MAX_GOAL_VERIFICATION_COMMAND_CHARS,
  normalizeGoalVerifierSpec,
} from "./goal";

const VALID_SPECS: ReadonlyArray<{
  kind: GoalAcceptanceVerifierKind;
  spec: GoalJsonObject;
}> = [
  { kind: "command_exit", spec: { command: "pnpm test" } },
  { kind: "test_result", spec: { command: "npm test" } },
  { kind: "artifact_exists", spec: { path: "dist/result.txt" } },
  { kind: "artifact_hash", spec: { path: "dist/result.txt", sha256: "a".repeat(64) } },
  { kind: "artifact_content", spec: { path: "dist/result.txt", expected: "  exact\n" } },
  { kind: "office_receipt", spec: { deliveryId: "delivery-1" } },
  { kind: "visual_render", spec: { deliveryId: "delivery-1", page: 1 } },
  { kind: "manual_confirmation", spec: {} },
  { kind: "response_only", spec: {} },
];

describe("Goal verifier parameters", () => {
  it.each(VALID_SPECS)("accepts the exact fields for $kind", ({ kind, spec }) => {
    expect(normalizeGoalVerifierSpec(kind, spec)).toEqual(spec);
  });

  it.each(VALID_SPECS)("rejects missing and extra fields for $kind", ({ kind, spec }) => {
    for (const field of Object.keys(spec)) {
      const missing = Object.fromEntries(Object.entries(spec).filter(([key]) => key !== field));
      expect(() => normalizeGoalVerifierSpec(kind, missing)).toThrow("字段必须严格");
    }
    expect(() => normalizeGoalVerifierSpec(kind, { ...spec, extra: true })).toThrow("字段必须严格");
  });

  it("normalizes ordinary text while preserving exact expected file content", () => {
    expect(normalizeGoalVerifierSpec("command_exit", { command: "  pnpm test  " })).toEqual({
      command: "pnpm test",
    });
    expect(
      normalizeGoalVerifierSpec("artifact_content", { path: " dist/out.txt ", expected: "  a\n" }),
    ).toEqual({ path: "dist/out.txt", expected: "  a\n" });
  });

  it("rejects unknown kinds, malformed objects and invalid or excessive text", () => {
    expect(() => normalizeGoalVerifierSpec("unknown", {})).toThrow("未知验收方式");
    for (const spec of [null, [], "{}", 1])
      expect(() => normalizeGoalVerifierSpec("response_only", spec)).toThrow("JSON 对象");
    for (const command of ["", "   ", "a\0b", "x".repeat(MAX_GOAL_VERIFICATION_COMMAND_CHARS + 1)])
      expect(() => normalizeGoalVerifierSpec("command_exit", { command })).toThrow();
    for (const deliveryId of ["", " ", "a\0b", "x".repeat(MAX_GOAL_DELIVERY_ID_CHARS + 1)])
      expect(() => normalizeGoalVerifierSpec("office_receipt", { deliveryId })).toThrow();
    expect(() =>
      normalizeGoalVerifierSpec("artifact_exists", {
        path: "x".repeat(MAX_GOAL_ARTIFACT_PATH_CHARS + 1),
      }),
    ).toThrow();
    expect(() =>
      normalizeGoalVerifierSpec("artifact_content", { path: "out.txt", expected: "" }),
    ).toThrow();
  });

  it.each([
    "/tmp/result.txt",
    "\\\\server\\share\\result.txt",
    "C:\\result.txt",
    "../result.txt",
    "dist/../result.txt",
    ".git/config",
    "dist/CON.txt",
    "dist/result.txt:stream",
    "dist/invalid. ",
    ".",
  ])("rejects unsafe artifact path %s", (path) => {
    expect(() => normalizeGoalVerifierSpec("artifact_exists", { path })).toThrow();
  });

  it("requires lowercase SHA-256 and bounded integer visual pages", () => {
    for (const sha256 of ["A".repeat(64), "g".repeat(64), "a".repeat(63), "a".repeat(65)])
      expect(() =>
        normalizeGoalVerifierSpec("artifact_hash", { path: "out.txt", sha256 }),
      ).toThrow();
    for (const page of [0, -1, 1.5, 10_001, "1", null])
      expect(() =>
        normalizeGoalVerifierSpec("visual_render", { deliveryId: "delivery-1", page }),
      ).toThrow();
    expect(
      normalizeGoalVerifierSpec("visual_render", { deliveryId: "delivery-1", page: 10_000 }),
    ).toEqual({ deliveryId: "delivery-1", page: 10_000 });
  });
});
