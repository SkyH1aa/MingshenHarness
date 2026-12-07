import { describe, expect, it } from "vitest";
import {
  buildSubagentSpawnModelSnapshot,
  readSubagentSpawnModelSnapshot,
  resolveSubagentModel,
  resolveSubagentModelId,
  supportsSubagentModel,
} from "./agent-profile-model";

describe("subagent model configuration", () => {
  it.each([
    ["primary", false],
    ["plan", false],
    ["subagent", true],
    ["all", true],
  ] as const)("recognizes %s profiles as subagent-capable: %s", (role, expected) => {
    expect(supportsSubagentModel(role)).toBe(expected);
  });

  it.each(["subagent", "all"] as const)("lets %s profiles override the parent model", (role) => {
    expect(resolveSubagentModelId(role, "dedicated-model", "main-model")).toBe("dedicated-model");
  });

  it.each(["subagent", "all"] as const)("lets %s profiles inherit the parent model", (role) => {
    expect(resolveSubagentModelId(role, null, "main-model")).toBe("main-model");
  });

  it.each(["primary", "plan"] as const)(
    "does not use a %s profile's model as a child override",
    (role) => {
      expect(resolveSubagentModelId(role, "unrelated-model", "main-model")).toBe("main-model");
    },
  );

  it.each(["subagent", "all"] as const)(
    "uses an enabled global model for a %s profile with highest priority",
    (role) => {
      expect(
        resolveSubagentModelId(role, "dedicated-model", "main-model", {
          enabled: true,
          modelId: "global-model",
        }),
      ).toBe("global-model");
    },
  );

  it("keeps profile and parent fallback behavior when the global override is disabled", () => {
    expect(
      resolveSubagentModelId("subagent", "dedicated-model", "main-model", {
        enabled: false,
        modelId: "global-model",
      }),
    ).toBe("dedicated-model");
    expect(
      resolveSubagentModelId("subagent", null, "main-model", {
        enabled: false,
        modelId: "global-model",
      }),
    ).toBe("main-model");
  });

  it("does not apply a global subagent model to primary or plan profiles", () => {
    expect(
      resolveSubagentModelId("primary", "dedicated-model", "main-model", {
        enabled: true,
        modelId: "global-model",
      }),
    ).toBe("main-model");
    expect(
      resolveSubagentModelId("plan", null, "main-model", {
        enabled: true,
        modelId: "global-model",
      }),
    ).toBe("main-model");
  });

  it("reports which configuration supplied the resolved model", () => {
    expect(
      resolveSubagentModel("subagent", "profile-model", "parent-model", {
        enabled: true,
        modelId: "global-model",
      }),
    ).toEqual({ modelId: "global-model", source: "global" });
    expect(resolveSubagentModel("subagent", "profile-model", "parent-model")).toEqual({
      modelId: "profile-model",
      source: "profile",
    });
    expect(resolveSubagentModel("subagent", null, "parent-model")).toEqual({
      modelId: "parent-model",
      source: "parent",
    });
    expect(resolveSubagentModel("primary", "profile-model", "parent-model")).toEqual({
      modelId: "parent-model",
      source: "parent",
    });
  });

  it("surfaces an enabled but incomplete global override instead of silently inheriting", () => {
    expect(
      resolveSubagentModel("subagent", "profile-model", "parent-model", {
        enabled: true,
        modelId: "   ",
      }),
    ).toEqual({ modelId: null, source: "global" });
    expect(() =>
      resolveSubagentModelId("subagent", "profile-model", "parent-model", {
        enabled: true,
        modelId: null,
      }),
    ).toThrow("全局子 Agent 模型不可用");
  });

  it("records the parent model at spawn so a later global switch can restore inheritance", () => {
    const snapshot = buildSubagentSpawnModelSnapshot("subagent", null, "parent-model");
    expect(snapshot).toEqual({ profileModelId: null, inheritedModelId: "parent-model" });
    expect(readSubagentSpawnModelSnapshot(snapshot)).toEqual(snapshot);
    expect(
      resolveSubagentModel("subagent", null, snapshot.inheritedModelId, {
        enabled: false,
        modelId: "global-model",
      }),
    ).toEqual({ modelId: "parent-model", source: "parent" });
  });

  it("does not retain a profile model in a primary or plan spawn snapshot", () => {
    expect(buildSubagentSpawnModelSnapshot("primary", "ignored-model", "parent-model")).toEqual({
      profileModelId: null,
      inheritedModelId: "parent-model",
    });
    expect(readSubagentSpawnModelSnapshot({ profileModelId: 3 })).toBeNull();
  });
});
