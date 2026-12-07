import { link, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderService } from "../providers/provider-service";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import {
  DraftAssistService,
  discoverGoalContractProjectFacts,
  parseGoalContractDraftResponse,
  projectToneSettingKey,
  resolveDraftTurnContext,
} from "./draft-assist-service";

const stream = vi.hoisted(() => vi.fn());
vi.mock("../providers/model-stream", () => ({ streamModelTurn: stream }));

afterEach(() => {
  vi.clearAllMocks();
});

async function removeGoalFixture(root: string): Promise<void> {
  const resolvedRoot = await realpath(root);
  const resolvedTemp = await realpath(tmpdir());
  if (
    dirname(resolvedRoot).toLowerCase() !== resolvedTemp.toLowerCase() ||
    !basename(resolvedRoot).startsWith("mingshen-goal-")
  )
    throw new Error("Refusing to remove an unexpected Goal test directory.");
  await rm(resolvedRoot, { recursive: true, force: true });
}

function fixture(workspacePath = "C:\\fixture\\project") {
  const database = openDatabase(":memory:");
  const repository = new Repository(database);
  const provider = repository.insertProvider({
    name: "Draft provider",
    baseUrl: "https://example.com/v1",
    protocol: "openai_chat_completions",
    authMode: "bearer",
    customHeaderName: null,
  });
  repository.insertModel({
    providerId: provider.id,
    modelId: "draft-editor",
    displayName: "Draft editor",
    contextWindow: 128_000,
    maxOutputTokens: 8_192,
    inputModalities: ["text"],
    outputModalities: ["text"],
    toolCalls: false,
    parallelToolCalls: false,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  repository.insertModel({
    providerId: provider.id,
    modelId: "image-only",
    displayName: "Image only",
    contextWindow: 32_000,
    maxOutputTokens: 4_096,
    inputModalities: ["text"],
    outputModalities: ["image"],
    toolCalls: false,
    parallelToolCalls: false,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
  });
  const model = repository
    .getProvider(provider.id)
    ?.models.find((candidate) => candidate.modelId === "draft-editor");
  const image = repository
    .getProvider(provider.id)
    ?.models.find((candidate) => candidate.modelId === "image-only");
  const session = repository.insertSession({
    title: "Draft fixture",
    agentMode: "work",
    providerId: provider.id,
    modelId: model?.id as string,
    agentProfileId: "primary",
    workspacePath,
    systemPrompt: "",
    reasoningLevel: null,
    permissionMode: "request_approval",
    executionMode: "host",
    patchOnly: false,
  });
  const service = new DraftAssistService(repository, {
    getActiveApiKey: () => "sk-local-draft-fixture",
  } as unknown as ProviderService);
  return {
    database,
    repository,
    service,
    providerId: provider.id,
    modelId: model?.id as string,
    imageModelId: image?.id as string,
    session,
  };
}

describe("draft assist", () => {
  it("parses a strict reviewable Goal contract and preserves exact artifact content", () => {
    expect(
      parseGoalContractDraftResponse(
        JSON.stringify({
          objective: "  Ship the verified report.  ",
          constraints: ["Keep the workspace clean"],
          acceptanceCriteria: [
            {
              statement: "The report matches the approved bytes",
              verifierKind: "artifact_content",
              specJson: { path: "dist/report.txt", expected: "  exact\nbytes\n" },
              mandatory: true,
            },
            {
              statement: "A person confirms the report is readable",
              verifierKind: "manual_confirmation",
              specJson: {},
              mandatory: false,
            },
          ],
        }),
      ),
    ).toEqual({
      objective: "Ship the verified report.",
      constraints: ["Keep the workspace clean"],
      acceptanceCriteria: [
        {
          statement: "The report matches the approved bytes",
          verifierKind: "artifact_content",
          specJson: { path: "dist/report.txt", expected: "  exact\nbytes\n" },
          mandatory: true,
        },
        {
          statement: "A person confirms the report is readable",
          verifierKind: "manual_confirmation",
          specJson: {},
          mandatory: false,
        },
      ],
    });
  });

  it.each([
    ["invalid JSON", "not-json", "有效的 JSON"],
    [
      "unknown root field",
      JSON.stringify({
        objective: "Goal",
        constraints: [],
        acceptanceCriteria: [
          {
            statement: "Pass",
            verifierKind: "manual_confirmation",
            specJson: {},
            mandatory: true,
          },
        ],
        budget: {},
      }),
      "字段必须严格",
    ],
    [
      "unsupported command fields",
      JSON.stringify({
        objective: "Goal",
        constraints: [],
        acceptanceCriteria: [
          {
            statement: "Pass",
            verifierKind: "command_exit",
            specJson: { command: "pnpm test", cwd: "packages/app" },
            mandatory: true,
          },
        ],
      }),
      "字段必须严格",
    ],
    [
      "response-only mixed with deterministic verification",
      JSON.stringify({
        objective: "Goal",
        constraints: [],
        acceptanceCriteria: [
          {
            statement: "Answer",
            verifierKind: "response_only",
            specJson: {},
            mandatory: true,
          },
          {
            statement: "File",
            verifierKind: "artifact_exists",
            specJson: { path: "dist/report.txt" },
            mandatory: true,
          },
        ],
      }),
      "不能与其他验收方式混用",
    ],
  ])("rejects %s in Goal contract drafts", (_label, text, message) => {
    expect(() => parseGoalContractDraftResponse(text)).toThrow(message);
  });

  it("returns a tool-free Goal contract draft without messages or Goal writes", async () => {
    const f = fixture();
    try {
      stream.mockImplementation(async function* () {
        yield {
          type: "text_delta",
          text: JSON.stringify({
            objective: "Deliver the tested report",
            constraints: ["Do not change unrelated files"],
            acceptanceCriteria: [
              {
                statement: "A reviewer confirms the report",
                verifierKind: "manual_confirmation",
                specJson: {},
                mandatory: true,
              },
            ],
          }),
        };
      });
      const beforeMessages = f.repository.getMessages(f.session.id);
      await expect(
        f.service.draftGoalContract({
          requestId: "goal-draft-request",
          sessionId: f.session.id,
          objective: "Deliver the report",
        }),
      ).resolves.toMatchObject({
        objective: "Deliver the tested report",
        constraints: ["Do not change unrelated files"],
        acceptanceCriteria: [
          {
            statement: "A reviewer confirms the report",
            verifierKind: "manual_confirmation",
            specJson: {},
            mandatory: true,
          },
        ],
        model: { providerId: f.providerId, modelId: f.modelId },
      });
      expect(f.repository.getMessages(f.session.id)).toEqual(beforeMessages);
      expect(stream.mock.calls.at(-1)?.[0]).toMatchObject({
        tools: [],
        toolChoice: "none",
        temperature: 0.2,
      });
      const prompt = stream.mock.calls.at(-1)?.[0].systemPrompt;
      expect(prompt).toContain("a zero exit code is necessary but not sufficient");
      expect(prompt).toContain("The command must actually execute");
      expect(prompt).toContain("current-run evidence must cover it");
      expect(prompt).toContain("artifact revision and stability must also be verified");
    } finally {
      f.database.close();
    }
  });

  it("rejects invented test commands when the bound workspace does not exist", async () => {
    const f = fixture();
    try {
      stream.mockImplementation(async function* () {
        yield {
          type: "text_delta",
          text: JSON.stringify({
            objective: "Goal",
            constraints: [],
            acceptanceCriteria: [
              {
                statement: "Tests pass",
                verifierKind: "test_result",
                specJson: { command: "pnpm test" },
                mandatory: true,
              },
            ],
          }),
        };
      });
      await expect(
        f.service.draftGoalContract({ sessionId: f.session.id, objective: "Goal" }),
      ).rejects.toThrow("候选命令");
      const message = stream.mock.calls.at(-1)?.[0].messages[0].parts[0].text;
      expect(JSON.parse(message).projectFacts).toEqual({
        projectType: "workspace-bound",
        workspaceBound: true,
        candidateCommands: [],
      });
    } finally {
      f.database.close();
    }
  });

  it.skipIf(process.platform !== "win32")(
    "discovers bounded manifest facts and admits only declared candidate scripts",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "mingshen-goal-draft-"));
      const f = fixture(root);
      try {
        await writeFile(
          join(root, "package.json"),
          JSON.stringify({
            scripts: {
              test: "vitest run --real-script-body",
              build: "tsc",
              "test:unit": "vitest",
              lint: "",
              check: { invalid: true },
              publish: "never suggest this",
              "test;inject": "never suggest this",
            },
          }),
        );
        const facts = await discoverGoalContractProjectFacts(root);
        expect(facts).toMatchObject({ projectType: "node", workspaceBound: true });
        expect(facts.candidateCommands).toEqual(
          expect.arrayContaining(["pnpm test", "npm test", "pnpm build", "pnpm run test:unit"]),
        );
        expect(facts.candidateCommands).not.toContain("npm run lint");
        expect(facts.candidateCommands).not.toContain("npm run check");
        expect(facts.candidateCommands).not.toContain("npm run publish");
        expect(facts.candidateCommands).not.toContain("npm run test;inject");
        stream.mockImplementation(async function* () {
          yield {
            type: "text_delta",
            text: JSON.stringify({
              objective: "Goal",
              constraints: [],
              acceptanceCriteria: [
                {
                  statement: "Tests pass",
                  verifierKind: "test_result",
                  specJson: { command: "pnpm test" },
                  mandatory: true,
                },
              ],
            }),
          };
        });
        await expect(
          f.service.draftGoalContract({ sessionId: f.session.id, objective: "Goal" }),
        ).resolves.toMatchObject({
          acceptanceCriteria: [{ verifierKind: "test_result", specJson: { command: "pnpm test" } }],
        });
        const request = stream.mock.calls.at(-1)?.[0];
        expect(JSON.parse(request.messages[0].parts[0].text).projectFacts).toEqual(facts);
        expect(request.messages[0].parts[0].text).not.toContain("real-script-body");
      } finally {
        f.database.close();
        await removeGoalFixture(root);
      }
    },
    90_000,
  );

  it.skipIf(process.platform !== "win32")(
    "uses configured Python or Go project markers without claiming they were executed",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "mingshen-goal-facts-"));
      try {
        const python = join(root, "python");
        const go = join(root, "go");
        await mkdir(join(python, "tests"), { recursive: true });
        await mkdir(go);
        await writeFile(join(python, "pytest.ini"), "[pytest]\n");
        await writeFile(join(go, "go.mod"), "module example.test/project\n");
        expect((await discoverGoalContractProjectFacts(python)).candidateCommands).toEqual([
          "pytest tests/",
        ]);
        expect((await discoverGoalContractProjectFacts(go)).candidateCommands).toEqual([
          "go test ./...",
        ]);
        expect((await discoverGoalContractProjectFacts(root)).candidateCommands).toEqual([]);
      } finally {
        await removeGoalFixture(root);
      }
    },
    90_000,
  );

  it.skipIf(process.platform !== "win32")(
    "ignores malformed, invalid UTF-8, and oversized package manifests",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "mingshen-goal-invalid-manifest-"));
      try {
        for (const [name, content] of [
          ["malformed", "{invalid"],
          ["invalid-utf8", Buffer.from([0xff, 0xfe])],
          ["oversized", JSON.stringify({ scripts: { test: "x".repeat(512 * 1024) } })],
        ] as const) {
          const project = join(root, name);
          await mkdir(project);
          await writeFile(join(project, "package.json"), content);
          expect(await discoverGoalContractProjectFacts(project)).toEqual({
            projectType: "workspace-bound",
            workspaceBound: true,
            candidateCommands: [],
          });
        }
      } finally {
        await removeGoalFixture(root);
      }
    },
    90_000,
  );

  it.skipIf(process.platform !== "win32")(
    "does not derive candidate commands from a hard-linked external manifest",
    async (context) => {
      const root = await mkdtemp(join(tmpdir(), "mingshen-goal-linked-manifest-"));
      try {
        const workspace = join(root, "workspace");
        const outsideManifest = join(root, "outside-package.json");
        await mkdir(workspace);
        await writeFile(outsideManifest, JSON.stringify({ scripts: { test: "outside" } }));
        try {
          await link(outsideManifest, join(workspace, "package.json"));
        } catch (cause) {
          if (
            ["EPERM", "EACCES", "ENOTSUP", "ENOSYS"].includes(
              (cause as NodeJS.ErrnoException).code ?? "",
            )
          ) {
            context.skip("This filesystem does not permit hard-link fixtures.");
            return;
          }
          throw cause;
        }
        expect(await discoverGoalContractProjectFacts(workspace)).toEqual({
          projectType: "workspace-bound",
          workspaceBound: true,
          candidateCommands: [],
        });
      } finally {
        await removeGoalFixture(root);
      }
    },
    90_000,
  );

  it.skipIf(process.platform !== "win32")(
    "does not borrow command facts from the source workspace for a worktree session",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "mingshen-goal-worktree-"));
      const f = fixture(root);
      try {
        await writeFile(
          join(root, "package.json"),
          JSON.stringify({ scripts: { test: "vitest" } }),
        );
        expect((await discoverGoalContractProjectFacts(root)).candidateCommands).toContain(
          "pnpm test",
        );
        f.repository.updateSession(f.session.id, { executionMode: "worktree" });
        stream.mockImplementation(async function* () {
          yield {
            type: "text_delta",
            text: JSON.stringify({
              objective: "Goal",
              constraints: [],
              acceptanceCriteria: [
                {
                  statement: "Tests pass",
                  verifierKind: "test_result",
                  specJson: { command: "pnpm test" },
                  mandatory: true,
                },
              ],
            }),
          };
        });
        await expect(
          f.service.draftGoalContract({ sessionId: f.session.id, objective: "Goal" }),
        ).rejects.toThrow("候选命令");
        const message = stream.mock.calls.at(-1)?.[0].messages[0].parts[0].text;
        expect(JSON.parse(message).projectFacts).toEqual({
          projectType: "unknown",
          workspaceBound: false,
          candidateCommands: [],
        });
      } finally {
        f.database.close();
        await removeGoalFixture(root);
      }
    },
    90_000,
  );

  it("rejects Goal draft tool calls and isolates concurrent Goal draft requests", async () => {
    const f = fixture();
    let release: (() => void) | undefined;
    try {
      stream.mockImplementation(async function* () {
        yield { type: "tool_call_started", index: 0, callId: "call", name: "write_file" };
      });
      await expect(
        f.service.draftGoalContract({
          sessionId: f.session.id,
          objective: "Draft a Goal",
        }),
      ).rejects.toThrow("尝试调用工具");
      stream.mockImplementation(async function* () {
        await new Promise<void>((done) => {
          release = done;
        });
        yield {
          type: "text_delta",
          text: JSON.stringify({
            objective: "Goal",
            constraints: [],
            acceptanceCriteria: [
              {
                statement: "Manual review",
                verifierKind: "manual_confirmation",
                specJson: {},
                mandatory: true,
              },
            ],
          }),
        };
      });
      const pending = f.service.draftGoalContract({
        requestId: "goal-draft-pending",
        sessionId: f.session.id,
        objective: "Goal",
      });
      await expect(
        f.service.draftGoalContract({
          requestId: "goal-draft-second",
          sessionId: f.session.id,
          objective: "Second Goal",
        }),
      ).rejects.toThrow("当前会话正在自动拟定合同");
      await vi.waitFor(() => expect(release).toBeTypeOf("function"));
      release?.();
      await expect(pending).resolves.toMatchObject({ objective: "Goal" });
    } finally {
      release?.();
      await f.service.dispose();
      f.database.close();
    }
  });

  it("persists a text-only polish model and rejects image-only models", () => {
    const f = fixture();
    try {
      expect(() =>
        f.service.configure({ providerId: f.providerId, modelId: f.imageModelId }),
      ).toThrow("配置损坏");
      expect(f.service.configure({ providerId: f.providerId, modelId: f.modelId })).toEqual({
        providerId: f.providerId,
        modelId: f.modelId,
      });
      expect(f.service.settings()).toEqual({
        providerId: f.providerId,
        modelId: f.modelId,
      });
      expect(f.service.configure({ providerId: null, modelId: null })).toEqual({
        providerId: null,
        modelId: null,
      });
    } finally {
      f.database.close();
    }
  });

  it("stores project tone by workspace and renders it only with explicit transient context", () => {
    const f = fixture();
    try {
      expect(f.service.getProjectTone(f.session.id)).toMatchObject({
        preset: "default",
        configured: false,
      });
      expect(
        f.service.setProjectTone({
          sessionId: f.session.id,
          preset: "professional",
        }),
      ).toMatchObject({
        preset: "professional",
        customInstruction: null,
        configured: true,
      });
      expect(f.repository.getSetting(projectToneSettingKey("C:\\fixture\\project"))).toMatchObject({
        preset: "professional",
      });
      expect(resolveDraftTurnContext(f.repository, f.session, "这一轮只做风险分析")).toContain(
        '"temporaryInstruction":"这一轮只做风险分析"',
      );
      expect(resolveDraftTurnContext(f.repository, f.session)).toContain("专业、准确、克制");
      expect(
        resolveDraftTurnContext(
          { getSetting: () => null },
          { agentMode: "work", workspacePath: "C:\\fixture\\none" },
          "只分析",
        ),
      ).not.toContain("专业、准确、克制");
      expect(() =>
        f.service.setProjectTone({
          sessionId: f.session.id,
          preset: "custom",
          customInstruction: "",
        }),
      ).toThrow("请填写语气说明");
    } finally {
      f.database.close();
    }
  });

  it("returns a preview without writing messages or drafts and never enables tools", async () => {
    const f = fixture();
    try {
      f.service.configure({ providerId: f.providerId, modelId: f.modelId });
      stream.mockImplementation(async function* () {
        yield { type: "text_delta", text: "已润色的草稿" };
        yield { type: "usage", inputTokens: 12, outputTokens: 5 };
      });
      const beforeMessages = f.repository.getMessages(f.session.id);
      await expect(
        f.service.polish({
          sessionId: f.session.id,
          text: "需要润色的草稿",
          draftRevision: "revision-1",
        }),
      ).resolves.toMatchObject({
        text: "已润色的草稿",
        draftRevision: "revision-1",
        model: { providerId: f.providerId, modelId: f.modelId },
      });
      expect(f.repository.getMessages(f.session.id)).toEqual(beforeMessages);
      expect(stream.mock.calls[0]?.[0]).toMatchObject({
        tools: [],
        toolChoice: "none",
        maxOutputTokens: 8_192,
      });
      expect(stream.mock.calls[0]?.[0].messages).toHaveLength(1);
    } finally {
      f.database.close();
    }
  });

  it("rejects tool calls and empty output while preserving the original draft", async () => {
    const f = fixture();
    try {
      stream.mockImplementation(async function* () {
        yield { type: "tool_call_started", name: "write_file" };
      });
      await expect(
        f.service.polish({
          sessionId: f.session.id,
          text: "原稿",
          draftRevision: "revision-2",
        }),
      ).rejects.toThrow("尝试调用工具");
      stream.mockImplementation(async function* () {
        yield { type: "text_delta", text: "   " };
      });
      await expect(
        f.service.polish({
          sessionId: f.session.id,
          text: "原稿",
          draftRevision: "revision-3",
        }),
      ).rejects.toThrow("空结果");
    } finally {
      f.database.close();
    }
  });

  it("preserves whitespace in the supplied draft and rejects duplicate session requests", async () => {
    const f = fixture();
    let release: (() => void) | undefined;
    try {
      stream.mockImplementation(async function* () {
        await new Promise<void>((done) => {
          release = done;
        });
        yield { type: "text_delta", text: "Rewritten" };
      });
      const pending = f.service.polish({
        requestId: "request-a",
        sessionId: f.session.id,
        text: "  draft\n\n",
        draftRevision: "revision-a",
      });
      expect(stream.mock.calls.at(-1)?.[0].messages[0].parts[0].text).toBe(
        "Rewrite this draft only:\n  draft\n\n",
      );
      await expect(
        f.service.polish({
          requestId: "request-b",
          sessionId: f.session.id,
          text: "new draft",
          draftRevision: "revision-b",
        }),
      ).rejects.toThrow("当前会话正在润色");
      release?.();
      await expect(pending).resolves.toMatchObject({ text: "Rewritten" });
    } finally {
      release?.();
      await f.service.dispose();
      f.database.close();
    }
  });

  it.each(["cancel", "session", "shutdown"])(
    "rejects late output after %s and settles cleanup",
    async (mode) => {
      const f = fixture();
      let release: (() => void) | undefined;
      try {
        stream.mockImplementation(async function* () {
          await new Promise<void>((done) => {
            release = done;
          });
          yield { type: "text_delta", text: "Late result must not apply" };
        });
        const pending = f.service.polish({
          requestId: "request-cancel",
          sessionId: f.session.id,
          text: "Original draft",
          draftRevision: "revision-cancel",
        });
        const rejected = expect(pending).rejects.toThrow();
        const cleanup =
          mode === "session"
            ? f.service.disposeSession(f.session.id)
            : mode === "shutdown"
              ? f.service.dispose()
              : Promise.resolve(f.service.cancelRequest("request-cancel"));
        expect(stream.mock.calls.at(-1)?.[0].signal.aborted).toBe(true);
        release?.();
        await rejected;
        await cleanup;
        expect(f.repository.getMessages(f.session.id)).toEqual([]);
        if (mode === "shutdown")
          await expect(
            f.service.polish({ sessionId: f.session.id, text: "New", draftRevision: "next" }),
          ).rejects.toThrow("正在退出");
      } finally {
        release?.();
        await f.service.dispose();
        f.database.close();
      }
    },
  );
});
