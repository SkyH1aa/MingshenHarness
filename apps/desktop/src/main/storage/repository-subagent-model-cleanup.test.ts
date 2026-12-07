import { describe, expect, it } from "vitest";
import { SUBAGENT_MODEL_OVERRIDE_SETTING } from "../../shared/agent-profile-model";
import { openDatabase } from "./database";
import { Repository } from "./repository";

describe("session-owned SubAgent model snapshots", () => {
  it("removes only the deleted child session's snapshot", () => {
    const database = openDatabase(":memory:");
    try {
      const repository = new Repository(database);
      const createSession = (title: string, parentSessionId?: string) =>
        repository.insertSession({
          title,
          ...(parentSessionId ? { parentSessionId } : {}),
          providerId: null,
          modelId: null,
          agentProfileId: "primary",
          workspacePath: null,
          systemPrompt: "",
          reasoningLevel: null,
          permissionMode: "request_approval",
          executionMode: "host",
          patchOnly: false,
        });
      const parent = createSession("parent");
      const deleted = createSession("deleted child", parent.id);
      const sibling = createSession("retained child", parent.id);
      const snapshot = { profileModelId: null, inheritedModelId: "parent-model" };
      const deletedKey = `subagents.spawnModel.${deleted.id}`;
      const siblingKey = `subagents.spawnModel.${sibling.id}`;
      const similarKey = `${deletedKey}.other`;
      const global = { enabled: true, modelId: "global-model" };
      repository.setSetting(deletedKey, snapshot);
      repository.setSetting(siblingKey, snapshot);
      repository.setSetting(similarKey, snapshot);
      repository.setSetting(SUBAGENT_MODEL_OVERRIDE_SETTING, global);

      repository.removeSession(deleted.id);

      expect(repository.getSession(deleted.id)).toBeNull();
      expect(repository.hasSetting(deletedKey)).toBe(false);
      expect(repository.getSetting(siblingKey)).toEqual(snapshot);
      expect(repository.getSetting(similarKey)).toEqual(snapshot);
      expect(repository.getSetting(SUBAGENT_MODEL_OVERRIDE_SETTING)).toEqual(global);
      expect(repository.getSession(sibling.id)?.parentSessionId).toBe(parent.id);
    } finally {
      database.close();
    }
  });
});
