import { describe, expect, it } from "vitest";
import {
  MAX_GOAL_CONSTRAINTS,
  MAX_GOAL_CRITERIA,
  MAX_GOAL_OBJECTIVE_CHARS,
} from "../../shared/goal";
import {
  type GoalContractProjectFacts,
  parseGoalContractDraftResponse,
} from "./draft-assist-service";

const projectFacts: GoalContractProjectFacts = {
  projectType: "node",
  workspaceBound: true,
  candidateCommands: [
    "npm test",
    "npm run build",
    "pnpm test",
    "pnpm build",
    "pnpm run test:unit",
    "pnpm run typecheck",
    "pytest tests/",
    "go test ./...",
  ],
};

function contract(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    objective: "Deliver the verified report.",
    constraints: ["Do not edit unrelated files."],
    acceptanceCriteria: [
      {
        statement: "The test command exits successfully.",
        verifierKind: "test_result",
        specJson: { command: "pnpm test" },
        mandatory: true,
      },
    ],
    ...overrides,
  };
}

function criterion(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    statement: "Manual review confirms the result.",
    verifierKind: "manual_confirmation",
    specJson: {},
    mandatory: true,
    ...overrides,
  };
}

function rejects(value: unknown, message: string): void {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  expect(() => parseGoalContractDraftResponse(text, projectFacts)).toThrow(message);
}

describe("Goal contract draft response parser", () => {
  it("rejects empty, prefaced and oversized responses before parsing", () => {
    rejects("", "空结果");
    rejects(`Here is the contract:\n${JSON.stringify(contract())}`, "单一、有效的 JSON");
    rejects(JSON.stringify(contract({ objective: "x".repeat(120_001) })), "返回内容过长");
  });

  it("requires an exact root shape and rejects budget fields", () => {
    rejects(
      contract({
        budget: { maxTokens: 1 },
      }),
      "字段必须严格",
    );
    rejects(
      contract({
        id: "invented-goal-id",
      }),
      "字段必须严格",
    );
    rejects(
      {
        ...contract(),
        acceptanceCriteria: undefined,
      },
      "响应 的字段必须严格",
    );
  });

  it("enforces objective and collection limits", () => {
    rejects(contract({ objective: "" }), "目标 必须非空");
    rejects(
      contract({ objective: "x".repeat(MAX_GOAL_OBJECTIVE_CHARS + 1) }),
      "目标 必须非空且不超过",
    );
    rejects(
      contract({
        constraints: Array.from({ length: MAX_GOAL_CONSTRAINTS + 1 }, (_, index) => `C${index}`),
      }),
      "约束最多",
    );
    rejects(
      contract({
        constraints: ["Duplicate", "Duplicate"],
      }),
      "约束不能重复",
    );
    rejects(contract({ acceptanceCriteria: [] }), "验收标准必须包含");
    rejects(
      contract({
        acceptanceCriteria: Array.from({ length: MAX_GOAL_CRITERIA + 1 }, (_, index) =>
          criterion({ statement: `Criterion ${index}` }),
        ),
      }),
      "验收标准必须包含",
    );
  });

  it("requires at least one mandatory criterion and prevents response-only mixing", () => {
    rejects(
      contract({
        acceptanceCriteria: [criterion({ mandatory: false })],
      }),
      "至少需要一条必须满足",
    );
    rejects(
      contract({
        acceptanceCriteria: [
          criterion({ verifierKind: "response_only" }),
          criterion({
            statement: "Also inspect a file",
            verifierKind: "artifact_exists",
            specJson: { path: "out.txt" },
          }),
        ],
      }),
      "不能与其他验收方式混用",
    );
  });

  it("rejects unknown fields, verifier kinds and non-boolean mandatory flags", () => {
    rejects(
      contract({
        acceptanceCriteria: [
          criterion({
            unexpected: true,
          }),
        ],
      }),
      "字段必须严格",
    );
    rejects(
      contract({
        acceptanceCriteria: [
          criterion({
            verifierKind: "network_probe",
          }),
        ],
      }),
      "未知验收方式",
    );
    rejects(
      contract({
        acceptanceCriteria: [
          criterion({
            mandatory: "yes",
          }),
        ],
      }),
      "mandatory 必须是布尔值",
    );
  });

  it("accepts command and test specs only with one bounded command", () => {
    for (const verifierKind of ["command_exit", "test_result"]) {
      expect(
        parseGoalContractDraftResponse(
          JSON.stringify(
            contract({
              acceptanceCriteria: [
                criterion({
                  verifierKind,
                  specJson: {
                    command: `  ${verifierKind === "test_result" ? "pnpm test" : "pnpm build"}  `,
                  },
                }),
              ],
            }),
          ),
          projectFacts,
        ).acceptanceCriteria[0]?.specJson,
      ).toEqual({
        command: verifierKind === "test_result" ? "pnpm test" : "pnpm build",
      });
      for (const unsupported of [
        { command: "pnpm test", cwd: "packages/app" },
        { command: "pnpm test", expectExit: 1 },
        { command: "pnpm test", timeoutMs: 120_000 },
      ]) {
        rejects(
          contract({
            acceptanceCriteria: [
              criterion({
                verifierKind,
                specJson: unsupported,
              }),
            ],
          }),
          "字段必须严格",
        );
      }
      rejects(
        contract({
          acceptanceCriteria: [
            criterion({
              verifierKind,
              specJson: { command: "" },
            }),
          ],
        }),
        "命令 必须非空",
      );
      rejects(
        contract({
          acceptanceCriteria: [
            criterion({
              verifierKind,
              specJson: { command: "x".repeat(2_001) },
            }),
          ],
        }),
        "命令 必须非空且不超过",
      );
      for (const command of [
        "cd apps/desktop && pnpm test",
        "pnpm test > output.txt",
        "npm run",
        "npm run missing-script -- --watch",
        "npm run lint",
        "pnpm test -- --runInBand",
        "/usr/bin/npm test",
      ]) {
        rejects(
          contract({
            acceptanceCriteria: [
              criterion({
                verifierKind,
                specJson: { command },
              }),
            ],
          }),
          "命令不在工作区清单支持的候选命令中",
        );
      }
      for (const command of [
        "npm test",
        "npm run build",
        "pnpm test",
        "pnpm run test:unit",
        "pnpm run typecheck",
        "pytest tests/",
        "go test ./...",
      ]) {
        expect(
          parseGoalContractDraftResponse(
            JSON.stringify(
              contract({
                acceptanceCriteria: [
                  criterion({
                    verifierKind,
                    specJson: { command },
                  }),
                ],
              }),
            ),
            projectFacts,
          ).acceptanceCriteria[0]?.specJson,
        ).toEqual({ command });
      }
    }
  });

  it("rejects even familiar commands when workspace facts do not evidence them", () => {
    const text = JSON.stringify(contract());
    expect(() => parseGoalContractDraftResponse(text)).toThrow("候选命令");
    expect(() =>
      parseGoalContractDraftResponse(text, {
        projectType: "workspace-bound",
        workspaceBound: true,
        candidateCommands: [],
      }),
    ).toThrow("候选命令");
    expect(() =>
      parseGoalContractDraftResponse(text, {
        projectType: "unknown",
        workspaceBound: false,
        candidateCommands: ["pnpm test"],
      }),
    ).toThrow("候选命令");
  });

  it("requires workspace-relative safe artifact paths", () => {
    for (const path of [
      "/tmp/report.txt",
      "\\tmp\\report.txt",
      "C:\\report.txt",
      "../report.txt",
    ]) {
      rejects(
        contract({
          acceptanceCriteria: [
            criterion({
              verifierKind: "artifact_exists",
              specJson: { path },
            }),
          ],
        }),
        "必须是工作区内的相对路径",
      );
    }
    expect(
      parseGoalContractDraftResponse(
        JSON.stringify(
          contract({
            acceptanceCriteria: [
              criterion({
                verifierKind: "artifact_exists",
                specJson: { path: "dist/report.txt" },
              }),
            ],
          }),
        ),
      ).acceptanceCriteria[0]?.specJson,
    ).toEqual({ path: "dist/report.txt" });
  });

  it("validates artifact hashes and exact content deterministically", () => {
    const sha256 = "a".repeat(64);
    expect(
      parseGoalContractDraftResponse(
        JSON.stringify(
          contract({
            acceptanceCriteria: [
              criterion({
                verifierKind: "artifact_hash",
                specJson: { path: "dist/report.zip", sha256 },
              }),
            ],
          }),
        ),
      ).acceptanceCriteria[0]?.specJson,
    ).toEqual({ path: "dist/report.zip", sha256 });
    for (const invalid of ["A".repeat(64), "a".repeat(63), "g".repeat(64)]) {
      rejects(
        contract({
          acceptanceCriteria: [
            criterion({
              verifierKind: "artifact_hash",
              specJson: { path: "dist/report.zip", sha256: invalid },
            }),
          ],
        }),
        "SHA-256 必须是 64 位小写十六进制",
      );
    }
    expect(
      parseGoalContractDraftResponse(
        JSON.stringify(
          contract({
            acceptanceCriteria: [
              criterion({
                verifierKind: "artifact_content",
                specJson: { path: "dist/report.txt", expected: "  exact\ncontent\n" },
              }),
            ],
          }),
        ),
      ).acceptanceCriteria[0]?.specJson,
    ).toEqual({ path: "dist/report.txt", expected: "  exact\ncontent\n" });
  });

  it("validates positive visual page numbers and rejects parameter-bearing no-op specs", () => {
    for (const page of [0, -1, 1.5]) {
      rejects(
        contract({
          acceptanceCriteria: [
            criterion({
              verifierKind: "visual_render",
              specJson: { deliveryId: "delivery-1", page },
            }),
          ],
        }),
        "页码必须是正整数",
      );
    }
    for (const verifierKind of ["manual_confirmation", "response_only"]) {
      rejects(
        contract({
          acceptanceCriteria: [
            criterion({
              verifierKind,
              specJson: { command: "pnpm test" },
            }),
          ],
        }),
        "字段必须严格为 空",
      );
    }
  });

  it("rejects malformed criterion structures without coercing values", () => {
    rejects(contract({ acceptanceCriteria: [null] }), "第 1 条验收标准 必须是 JSON 对象");
    rejects(
      contract({
        acceptanceCriteria: [
          criterion({
            specJson: [],
          }),
        ],
      }),
      "specJson 必须是 JSON 对象",
    );
    rejects(
      contract({
        acceptanceCriteria: [
          criterion({
            statement: "x".repeat(2_001),
          }),
        ],
      }),
      "说明 必须非空且不超过",
    );
  });
});
