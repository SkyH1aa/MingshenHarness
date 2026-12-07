import type { AgentProfileRole } from "./domain";

export interface SubagentModelOverride {
  enabled: boolean;
  modelId: string | null;
}

export type SubagentModelSource = "global" | "profile" | "parent";

export interface ResolvedSubagentModel {
  modelId: string | null;
  source: SubagentModelSource;
}

export interface SubagentSpawnModelSnapshot {
  profileModelId: string | null;
  inheritedModelId: string;
}

export const SUBAGENT_MODEL_OVERRIDE_SETTING = "subagents.modelOverride";

export function readSubagentModelOverride(value: unknown): SubagentModelOverride {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { enabled: false, modelId: null };
  }
  const settings = value as Record<string, unknown>;
  return {
    enabled: settings.enabled === true,
    modelId: typeof settings.modelId === "string" ? settings.modelId.trim() || null : null,
  };
}

export function supportsSubagentModel(role: AgentProfileRole): boolean {
  return role === "subagent" || role === "all";
}

export function resolveSubagentModelId(
  role: AgentProfileRole,
  profileModelId: string | null | undefined,
  parentModelId: string,
  override?: SubagentModelOverride | null,
): string {
  const resolved = resolveSubagentModel(role, profileModelId, parentModelId, override);
  if (!resolved.modelId) throw new Error("全局子 Agent 模型不可用，请重新选择模型。");
  return resolved.modelId;
}

export function resolveSubagentModel(
  role: AgentProfileRole,
  profileModelId: string | null | undefined,
  parentModelId: string | null | undefined,
  override?: SubagentModelOverride | null,
): ResolvedSubagentModel {
  const normalizedProfileModelId = profileModelId?.trim() || null;
  const normalizedParentModelId = parentModelId?.trim() || null;
  if (supportsSubagentModel(role) && override?.enabled) {
    return { modelId: override.modelId?.trim() || null, source: "global" };
  }
  if (supportsSubagentModel(role) && normalizedProfileModelId) {
    return { modelId: normalizedProfileModelId, source: "profile" };
  }
  return { modelId: normalizedParentModelId, source: "parent" };
}

export function buildSubagentSpawnModelSnapshot(
  role: AgentProfileRole,
  profileModelId: string | null | undefined,
  parentModelId: string,
): SubagentSpawnModelSnapshot {
  return {
    profileModelId: supportsSubagentModel(role) ? profileModelId?.trim() || null : null,
    inheritedModelId: parentModelId,
  };
}

export function readSubagentSpawnModelSnapshot(value: unknown): SubagentSpawnModelSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const snapshot = value as Record<string, unknown>;
  if (
    !(snapshot.profileModelId === null || typeof snapshot.profileModelId === "string") ||
    typeof snapshot.inheritedModelId !== "string" ||
    !snapshot.inheritedModelId.trim()
  )
    return null;
  return {
    profileModelId:
      typeof snapshot.profileModelId === "string" ? snapshot.profileModelId.trim() || null : null,
    inheritedModelId: snapshot.inheritedModelId.trim(),
  };
}
