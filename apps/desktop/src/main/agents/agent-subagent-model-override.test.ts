import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { AgentProfileService } from "./agent-profile-service";

function addModel(
  repository: Repository,
  providerId: string,
  modelId: string,
  inputModalities: ("text" | "image")[] = ["text"],
  outputModalities: ("text" | "image")[] = ["text"],
): string {
  repository.insertModel({
    providerId,
    modelId,
    displayName: modelId,
    contextWindow: 10000,
    maxOutputTokens: 1000,
    inputModalities,
    outputModalities,
    toolCalls: true,
    parallelToolCalls: true,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  const model = repository.getProvider(providerId)?.models.find((item) => item.modelId === modelId);
  if (!model) throw new Error(`Missing fixture model: ${modelId}`);
  return model.id;
}

function addProvider(repository: Repository): string {
  return repository.insertProvider({
    name: "Fixture",
    baseUrl: "https://example.com/v1",
    protocol: "openai_responses",
    authMode: "bearer",
    customHeaderName: null,
  }).id;
}

describe("global SubAgent model settings", () => {
  it("persists the selected model and its enabled state across database reopen", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-subagent-model-"));
    const path = join(root, "fixture.db");
    try {
      const firstDatabase = openDatabase(path);
      let modelId: string;
      try {
        const repository = new Repository(firstDatabase);
        const service = new AgentProfileService(repository);
        modelId = addModel(repository, addProvider(repository), "text-model");
        expect(service.getSubagentModelOverride()).toEqual({ enabled: false, modelId: null });
        expect(
          service.setSubagentModelOverride({ enabled: true, modelId: ` ${modelId} ` }),
        ).toEqual({ enabled: true, modelId });
      } finally {
        firstDatabase.close();
      }

      const secondDatabase = openDatabase(path);
      try {
        const service = new AgentProfileService(new Repository(secondDatabase));
        expect(service.getSubagentModelOverride()).toEqual({ enabled: true, modelId });
        expect(service.setSubagentModelOverride({ enabled: false, modelId })).toEqual({
          enabled: false,
          modelId,
        });
      } finally {
        secondDatabase.close();
      }

      const thirdDatabase = openDatabase(path);
      try {
        const service = new AgentProfileService(new Repository(thirdDatabase));
        expect(service.getSubagentModelOverride()).toEqual({ enabled: false, modelId });
      } finally {
        thirdDatabase.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects invalid, missing, disabled and non-text selections without replacing saved settings", () => {
    const database = openDatabase(":memory:");
    try {
      const repository = new Repository(database);
      const providerId = addProvider(repository);
      const text = addModel(repository, providerId, "text-model");
      const disabled = addModel(repository, providerId, "disabled-model");
      const imageOutput = addModel(repository, providerId, "image-output", ["text"], ["image"]);
      const imageInput = addModel(repository, providerId, "image-input", ["image"], ["text"]);
      database.prepare("update models set enabled = 0 where id = ?").run(disabled);
      const service = new AgentProfileService(repository);
      const saved = { enabled: true, modelId: text };
      service.setSubagentModelOverride(saved);

      for (const input of [
        null,
        [],
        {},
        { enabled: "true", modelId: text },
        { enabled: true },
        { enabled: true, modelId: 123 },
        { enabled: true, modelId: null },
        { enabled: true, modelId: "missing-model" },
        { enabled: true, modelId: disabled },
        { enabled: true, modelId: imageOutput },
        { enabled: true, modelId: imageInput },
      ]) {
        expect(() => service.setSubagentModelOverride(input)).toThrow();
        expect(service.getSubagentModelOverride()).toEqual(saved);
      }
    } finally {
      database.close();
    }
  });
});
