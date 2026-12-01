import type { InputModality, ProviderAuthMode, ProviderProtocol } from "./domain";

export const LOCAL_MODEL_SOURCES = [
  "zcode",
  "trae",
  "workbuddy",
  "codex",
  "claude_code",
  "codexplusplus",
  "ccswitch",
  "magpie",
  "commandcode",
  "deepseek_harness",
  "opencode",
  "qoder",
] as const;

export type LocalModelSource = (typeof LOCAL_MODEL_SOURCES)[number];

export interface LocalModelPreview {
  modelId: string;
  displayName: string;
  contextWindow: number;
  contextWindowDeclared?: boolean;
  maxOutputTokens: number;
  inputModalities: InputModality[];
  outputModalities: InputModality[];
  toolCalls: boolean;
  parallelToolCalls: boolean;
  reasoningLevels: string[];
}

export interface LocalProviderCandidate {
  id: string;
  source: LocalModelSource;
  name: string;
  baseUrl: string;
  protocol: ProviderProtocol;
  authMode: ProviderAuthMode;
  customHeaderName?: string;
  origin: string;
  credentialAvailable: boolean;
  connectionRequired?: boolean;
  models: LocalModelPreview[];
  warnings: string[];
}

export interface LocalModelSourceStatus {
  source: LocalModelSource;
  status: "found" | "not_found" | "empty" | "unsupported" | "error";
  candidates: number;
  message: string;
}

export interface LocalModelScanInput {
  sources: LocalModelSource[];
  customFiles?: { source: LocalModelSource; path: string }[];
  magpieGateway?: { baseUrl: string; apiKey?: string };
}

export interface LocalModelScanResult {
  scanId: string;
  expiresAt: string;
  candidates: LocalProviderCandidate[];
  sources: LocalModelSourceStatus[];
}

export interface LocalModelImportInput {
  scanId: string;
  selections: {
    candidateId: string;
    modelIds: string[];
    name?: string;
    apiKey?: string;
    baseUrl?: string;
    protocol?: ProviderProtocol;
  }[];
}

export interface LocalModelImportResult {
  createdProviders: number;
  createdModels: number;
  skippedModels: number;
  updatedModels?: number;
  providerIds: string[];
}
