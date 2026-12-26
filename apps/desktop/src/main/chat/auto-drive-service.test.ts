import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelConfig, ProviderView, SessionView } from "../../shared/domain";
import type { SessionPlan } from "../../shared/workbench";
import { streamModelTurn } from "../providers/model-stream";
import type { AutoDriveHistory } from "../storage/repository";
import type { RequestUsage } from "../token-saver/usage";
import { listGuardedWorkspaceFiles, readGuardedFile } from "../workspace/guarded-workspace-io";
import { AutoDriveService } from "./auto-drive-service";

vi.mock("../providers/model-stream", () => ({ streamModelTurn: vi.fn() }));
vi.mock("../workspace/guarded-workspace-io", () => ({
  listGuardedWorkspaceFiles: vi.fn(),
  readGuardedFile: vi.fn(),
}));

const session = {
  id: "session",
  title: "Feature",
  parentSessionId: null,
  agentMode: "code",
  providerId: "provider",
  modelId: "model-config",
  workspacePath: "C:\\workspace",
  status: "idle",
  archived: false,
  systemPrompt: "",
  reasoningLevel: null,
  permissionMode: "request_approval",
  executionMode: "host",
  patchOnly: false,
  agentProfileId: "primary",
  createdAt: "",
  updatedAt: "",
  lastOpenedAt: "",
  pinned: false,
} as SessionView;

const provider = {
  id: "provider",
  name: "Provider",
  baseUrl: "https://example.test",
  protocol: "openai_chat_completions",
  authMode: "bearer",
  customHeaderName: null,
  activeKeyId: "key",
  keys: [],
  models: [],
  createdAt: "",
  updatedAt: "",
} as ProviderView;

const model = {
  id: "model-config",
  providerId: "provider",
  modelId: "model",
  displayName: "Model",
  contextWindow: 100_000,
  maxOutputTokens: 8_000,
  inputModalities: ["text"],
  outputModalities: ["text"],
  toolCalls: true,
  parallelToolCalls: true,
  reasoningLevels: [],
  anthropicNoneBehavior: "disabled",
  enabled: true,
} as ModelConfig;

const plan = {
  revision: 2,
  generation: 1,
  paused: false,
  updatedAt: "",
  breakpoints: [],
  steps: [
    {
      id: "step",
      content: "Ship the feature",
      status: "completed",
      priority: "medium",
      updatedAt: "",
    },
  ],
} as SessionPlan;

const proposals = {
  suggestions: [1, 2, 3].map((index) => ({
    title: `Direction ${index}`,
    summary: `A distinct and supported next direction number ${index}.`,
    rationale: `The persisted evidence supports direction number ${index}.`,
    steps: ["Inspect the relevant files", "Implement and verify the change"],
    risks: ["The implementation may overlap existing behavior."],
    verification: ["Run the relevant focused checks and inspect the output."],
  })),
};

type Options = NonNullable<ConstructorParameters<typeof AutoDriveService>[3]>;

function fixture(
  overrides: Partial<SessionView> = {},
  options: {
    useDefaultContext?: boolean;
    useDefaultRunner?: boolean;
    emptyPlan?: boolean;
    canReadPath?: NonNullable<Options["canReadPath"]>;
  } = {},
) {
  const settings = new Map<string, unknown>([["desktop.locale", "en"]]);
  const repository = {
    getSession: vi.fn((id: string) =>
      id === session.id ? ({ ...session, ...overrides } as SessionView) : null,
    ),
    getAutoDriveHistory: vi.fn(
      (): AutoDriveHistory => ({
        messages: [{ role: "user", text: "Continue the project" }],
        hasEarlier: false,
      }),
    ),
    hasAtLeastMessages: vi.fn(() => true),
    getModel: vi.fn((id: string) => (id === model.id ? model : null)),
    getProvider: vi.fn((id: string) => (id === provider.id ? provider : null)),
    getSetting: vi.fn((key: string) => settings.get(key)),
    setSetting: vi.fn((key: string, value: unknown) => settings.set(key, value)),
  };
  const runner = vi.fn(
    async (input: { userPrompt: string; onRequestUsage?: (usage: RequestUsage) => void }) => {
      input.onRequestUsage?.({
        inputTokens: 100,
        outputTokens: 50,
        totalTokens: 150,
        cachedInputTokens: null,
        cacheCreationInputTokens: null,
        completed: true,
      });
      return JSON.stringify(proposals);
    },
  );
  const service = new AutoDriveService(
    repository,
    { getActiveApiKey: () => "secret" },
    {
      state: () => ({ plan: options.emptyPlan ? { ...plan, steps: [] } : plan, checkpoint: null }),
    },
    {
      ...(options.useDefaultRunner ? {} : { modelRunner: runner }),
      ...(options.useDefaultContext
        ? {}
        : {
            contextLoader: async (_session: SessionView, currentPlan: SessionPlan) => ({
              history: "USER: Continue",
              plan: currentPlan,
              fileTree: ["src/index.ts"],
              snippets: [{ path: "src/index.ts", content: "export const ready = true;" }],
            }),
          }),
      ...(options.canReadPath ? { canReadPath: options.canReadPath } : {}),
      now: () => new Date("2026-11-20T00:00:00.000Z"),
    },
  );
  return { service, repository, runner };
}

describe("AutoDriveService", () => {
  beforeEach(() => vi.resetAllMocks());

  it("returns validated proposals without writing session messages", async () => {
    const f = fixture();
    const result = await f.service.suggest("session", new AbortController().signal);
    expect(result.suggestions).toHaveLength(3);
    expect(result.generatedAt).toBe("2026-11-20T00:00:00.000Z");
    expect(f.repository.setSetting).toHaveBeenCalledWith(
      "tokenSaver.usage.session",
      expect.objectContaining({
        agent: expect.objectContaining({ requests: 1, totalTokens: 150 }),
      }),
    );
    expect(f.runner).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session",
        provider,
        model,
        apiKey: "secret",
      }),
    );
  });

  it("rejects ChatAgent and workspace-free sessions before loading files", async () => {
    await expect(
      fixture({ agentMode: "chat" }).service.suggest("session", new AbortController().signal),
    ).rejects.toThrow("CodeAgent and WorkAgent");
    await expect(
      fixture({ workspacePath: null }).service.suggest("session", new AbortController().signal),
    ).rejects.toThrow("Select a project workspace");
  });

  it("uses only the message existence index when checking an empty plan", async () => {
    const f = fixture({}, { emptyPlan: true });
    f.repository.hasAtLeastMessages.mockReturnValue(false);
    await expect(f.service.suggest("session", new AbortController().signal)).rejects.toThrow(
      "needs an existing plan or project history",
    );
    expect(f.repository.hasAtLeastMessages).toHaveBeenCalledWith("session", 1);
    expect(f.repository.getAutoDriveHistory).not.toHaveBeenCalled();
    expect(f.runner).not.toHaveBeenCalled();
  });

  it("marks omitted and truncated history without sending placeholders or secrets", async () => {
    const f = fixture({}, { emptyPlan: true, useDefaultContext: true });
    f.repository.getAutoDriveHistory.mockReturnValue({
      messages: [
        { role: "user", text: null },
        { role: "user", text: `password=synthetic-secret ${"x".repeat(3_100)}` },
        { role: "assistant", text: "Latest answer" },
      ],
      hasEarlier: true,
    });
    await f.service.suggest("session", new AbortController().signal);
    expect(f.repository.hasAtLeastMessages).toHaveBeenCalledWith("session", 1);
    expect(f.repository.getAutoDriveHistory).toHaveBeenCalledWith("session");
    expect(listGuardedWorkspaceFiles).not.toHaveBeenCalled();
    const prompt = f.runner.mock.calls[0]?.[0].userPrompt ?? "";
    expect(prompt).toContain("Earlier conversation content omitted");
    expect(prompt).toContain("Message omitted: too large or unreadable");
    expect(prompt).toContain("Message excerpt truncated");
    expect(prompt).toContain("Latest answer");
    expect(prompt).toContain("password=[REDACTED]");
    expect(prompt).not.toContain("synthetic-secret");
    expect(prompt).not.toContain("此消息超过显示预算");
  });

  it("does not read or expose paths rejected by the supplied profile policy", async () => {
    vi.mocked(listGuardedWorkspaceFiles).mockResolvedValue({
      files: [
        { path: "public.ts", size: 12 },
        { path: "private\\secrets.ts", size: 12 },
      ],
      totalBytes: 24,
    });
    vi.mocked(readGuardedFile).mockResolvedValue({
      buffer: Buffer.from("public text"),
      size: 11,
      sha256: "a".repeat(64),
    });
    const f = fixture(
      {},
      {
        useDefaultContext: true,
        canReadPath: (_session, path) => !path.startsWith("private"),
      },
    );
    await f.service.suggest("session", new AbortController().signal);
    expect(readGuardedFile).toHaveBeenCalledTimes(1);
    expect(readGuardedFile).toHaveBeenCalledWith(
      session.workspacePath,
      "public.ts",
      12,
      expect.any(Object),
    );
    expect(f.runner.mock.calls[0]?.[0]).toMatchObject({
      userPrompt: expect.not.stringContaining("private"),
    });
  });

  it("fails closed for worktree sessions without an effective-root resolver", async () => {
    const f = fixture({ executionMode: "worktree" });
    await expect(f.service.suggest("session", new AbortController().signal)).rejects.toThrow(
      "cannot resolve the session worktree",
    );
    expect(f.runner).not.toHaveBeenCalled();
  });

  it("sends no model tools even when the selected model supports tools", async () => {
    vi.mocked(streamModelTurn).mockImplementation(async function* () {
      yield { type: "text_delta", text: JSON.stringify(proposals) };
    });
    const f = fixture({}, { useDefaultRunner: true });
    await f.service.suggest("session", new AbortController().signal);
    expect(streamModelTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        cacheScope: "auto_drive",
        tools: [],
        toolChoice: "none",
        messages: [expect.objectContaining({ sessionId: "session" })],
      }),
    );
  });

  it("rejects a model without text input", async () => {
    const f = fixture();
    f.repository.getModel.mockReturnValue({ ...model, inputModalities: ["image"] });
    await expect(f.service.suggest("session", new AbortController().signal)).rejects.toThrow(
      "unavailable for AutoDrive",
    );
    expect(f.runner).not.toHaveBeenCalled();
  });
});
