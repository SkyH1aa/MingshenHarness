import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ExtensionView, SessionView } from "../../shared/domain";
import type { ToolOutcome } from "../../shared/tool-outcome";
import type { McpService } from "../mcp/mcp-service";
import type { ManagedPolicyService } from "../policy/managed-policy-service";
import type { Repository } from "../storage/repository";
import {
  formatBeforeModelRequestContext,
  type HookCommandRuntime,
  PluginHookService,
  runHookCommand,
} from "./plugin-hook-service";

function pluginToken(name: string): string {
  return ["$", "{", name, "}"].join("");
}

class HookProcessFixture extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly stdin = Object.assign(new EventEmitter(), { end: vi.fn() });
  readonly kill = vi.fn(() => true);

  constructor(readonly pid: number | null = 4242) {
    super();
  }
}

function pluginExtension(installedPath = process.cwd()): ExtensionView {
  return {
    id: "plugin",
    type: "plugin",
    name: "Test plugin",
    description: "Hook fixture",
    sourcePath: installedPath,
    installedPath,
    contentHash: "hash",
    enabled: true,
    createdAt: new Date(0).toISOString(),
    skillCount: 0,
    mcpServerCount: 0,
    mcpServerNames: [],
    hookCount: 1,
  };
}

function fixture(
  hooks: unknown,
  options: {
    shellHooksEnabled?: boolean;
    enabled?: boolean;
    agentMode?: SessionView["agentMode"];
    trusted?: boolean;
    selected?: boolean;
    activation?: string;
    installedPath?: string;
    mcpService?: Partial<McpService>;
    managedPolicy?: ManagedPolicyService;
    commandRuntime?: HookCommandRuntime;
  } = {},
) {
  const extension = {
    ...pluginExtension(options.installedPath),
    enabled: options.enabled ?? true,
  };
  const selectedExtensionIds = options.selected === false ? [] : ["plugin"];
  const repository = {
    listSessionExtensionIds: () => selectedExtensionIds,
    getExtension: () => extension,
    getExtensionManifest: () => ({
      hooks,
      ...(options.activation ? { activation: options.activation } : {}),
    }),
    getSetting: () => options.shellHooksEnabled ?? true,
    isProjectTrusted: () => options.trusted ?? true,
  };
  const service = new PluginHookService(
    repository as unknown as Repository,
    (options.mcpService ?? {}) as McpService,
    {
      ...(options.managedPolicy ? { managedPolicy: options.managedPolicy } : {}),
      ...(options.commandRuntime ? { commandRuntime: options.commandRuntime } : {}),
    },
  );
  const session = {
    id: "session",
    agentMode: options.agentMode ?? "code",
    workspacePath: process.cwd(),
  } as SessionView;
  return { service, session, extension, repository };
}

describe("Plugin prompt context", () => {
  it("maps legacy default context to an untrusted user prefix instead of system context", () => {
    const formatted = formatBeforeModelRequestContext([
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "legacy context",
      },
    ]);

    expect(formatted).not.toBeTypeOf("string");
    if (typeof formatted === "string") throw new Error("Expected structured context.");
    expect(formatted.systemContext).toBe("");
    expect(formatted.userPrefix).toContain('<mingshen_plugin_context event="BeforeModelRequest"');
    expect(formatted.userPrefix).toContain("legacy context");
    expect(formatted.userSuffix).toBe("");
  });

  it("merges plain prompt positions into the request without plugin wrappers", () => {
    expect(
      formatBeforeModelRequestContext([
        {
          extensionId: "plugin",
          extensionName: "Test plugin",
          text: "prefix",
          position: "before",
          format: "plain",
        },
        {
          extensionId: "plugin",
          extensionName: "Test plugin",
          text: "suffix",
          position: "after",
          format: "plain",
        },
      ]),
    ).toEqual({
      systemContext: "",
      userPrefix: "prefix",
      userSuffix: "suffix",
    });
  });

  it("keeps context hook sourcing while placing after/context at the request end", () => {
    const formatted = formatBeforeModelRequestContext([
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "after context",
        position: "after",
        format: "context",
      },
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "plain suffix",
        position: "after",
        format: "plain",
      },
    ]);

    expect(formatted).toMatchObject({
      systemContext: "",
      userPrefix: "",
    });
    expect(formatted).not.toBeTypeOf("string");
    if (typeof formatted === "string") throw new Error("Expected structured context.");
    expect(formatted.userSuffix).toContain('<mingshen_plugin_context event="BeforeModelRequest"');
    expect(formatted.userSuffix).toContain("after context");
    expect(formatted.userSuffix).toMatch(/<\/mingshen_plugin_context>\n\nplain suffix$/u);
  });

  it("preserves declaration order across interleaved before/context and before/plain hooks", () => {
    const formatted = formatBeforeModelRequestContext([
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "context one",
        position: "before",
        format: "context",
      },
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "plain one",
        position: "before",
        format: "plain",
      },
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "context two",
        position: "before",
        format: "context",
      },
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "plain two",
        position: "before",
        format: "plain",
      },
    ]);

    if (typeof formatted === "string") throw new Error("Expected structured context.");
    expect(formatted.systemContext).toBe("");
    expect(formatted.userSuffix).toBe("");
    const markers = ["context one", "plain one", "context two", "plain two"];
    const positions = markers.map((marker) => formatted.userPrefix.indexOf(marker));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
    expect(formatted.userPrefix.match(/<mingshen_plugin_context\b/gu)).toHaveLength(2);
  });

  it("preserves declaration order across interleaved after/context and after/plain hooks", () => {
    const formatted = formatBeforeModelRequestContext([
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "context one",
        position: "after",
        format: "context",
      },
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "context two",
        position: "after",
        format: "context",
      },
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "plain one",
        position: "after",
        format: "plain",
      },
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "context three",
        position: "after",
        format: "context",
      },
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "plain two",
        position: "after",
        format: "plain",
      },
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "plain three",
        position: "after",
        format: "plain",
      },
    ]);

    if (typeof formatted === "string") throw new Error("Expected structured context.");
    const markers = ["context one", "context two", "plain one", "context three", "plain two"];
    const positions = markers.map((marker) => formatted.userSuffix.indexOf(marker));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
    expect(formatted.userSuffix.match(/<mingshen_plugin_context\b/gu)).toHaveLength(2);
    expect(formatted.userSuffix).toMatch(
      /context one\n\nPlugin 2 "Test plugin" \(plugin\):\ncontext two\n\n<\/mingshen_plugin_context>\n\nplain one\n\n<mingshen_plugin_context/u,
    );
    expect(formatted.userSuffix).toMatch(/plain two\nplain three$/u);
  });

  it("loads declarative prompt hooks with plugin-root expansion and ignores commands", async () => {
    const { service, session, extension } = fixture({
      UserPromptSubmit: [
        {
          hooks: [
            { type: "prompt", text: `Plugin root: ${pluginToken("MINGSHEN_PLUGIN_ROOT")}` },
            {
              type: "command",
              command: "Write-Output should-not-run",
              input: { type: "prompt", text: "must-not-be-context" },
            },
          ],
        },
      ],
    });
    const result = await service.loadPromptContext(session);
    expect(result.errors).toEqual([]);
    expect(result.contexts).toEqual([
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: `Plugin root: ${extension.installedPath}`,
      },
    ]);
  });

  it("rejects prompt hooks before loading them when managed capability policy denies them", async () => {
    const assertCapability = vi.fn((capability: string) => {
      if (capability === "plugin.hooks") throw new Error("POLICY_BLOCKED");
    });
    const managedPolicy = {
      assertOperational: vi.fn(),
      assertCapability,
    } as unknown as ManagedPolicyService;
    const { service, session } = fixture(
      {
        UserPromptSubmit: [
          {
            hooks: [{ type: "prompt", text: "must not load" }],
          },
        ],
      },
      { managedPolicy },
    );

    await expect(service.loadPromptContext(session)).rejects.toThrow("POLICY_BLOCKED");
    expect(assertCapability).toHaveBeenCalledWith("plugin.hooks");
  });

  it("loads bounded per-request prompt context for a run-activated plugin only", async () => {
    const { service, session, extension } = fixture(
      {
        BeforeModelRequest: [
          {
            hooks: [
              {
                type: "prompt",
                text: [
                  `root=${pluginToken("MINGSHEN_PLUGIN_ROOT")}`,
                  `provider=${pluginToken("provider_id")}`,
                  `model=${pluginToken("model_id")}`,
                  `turn=${pluginToken("turn_id")}`,
                  `event=${pluginToken("hook_event_name")}`,
                ].join(" "),
              },
              { type: "command", command: "Write-Output must-not-run" },
              {
                type: "command",
                command: "Write-Output ignored-prompt-shaped-input",
                input: { type: "prompt", text: "must-not-be-context" },
              },
              {
                type: "mcp_tool",
                server: "fixture",
                tool: "notify",
                input: { should_not_execute: true },
              },
            ],
          },
        ],
      },
      { selected: false },
    );
    const result = await service.loadBeforeModelRequestContext(
      session,
      "run-42",
      new AbortController().signal,
      ["plugin"],
      { providerId: "provider-1", modelId: "model-1" },
    );
    expect(result.errors).toEqual([]);
    expect(result.contexts).toEqual([
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: `root=${extension.installedPath} provider=provider-1 model=model-1 turn=run-42 event=BeforeModelRequest`,
      },
    ]);
  });

  it("preserves prompt position and format declarations for request assembly", async () => {
    const { service, session } = fixture({
      BeforeModelRequest: [
        {
          hooks: [
            { type: "prompt", text: "before context" },
            {
              type: "prompt",
              text: "plain prefix",
              position: "before",
              format: "plain",
            },
            {
              type: "prompt",
              text: "after context",
              position: "after",
              format: "context",
            },
            {
              type: "prompt",
              text: "plain suffix",
              position: "after",
              format: "plain",
            },
          ],
        },
      ],
    });
    const result = await service.loadBeforeModelRequestContext(
      session,
      "run",
      new AbortController().signal,
    );

    expect(result.errors).toEqual([]);
    expect(result.contexts).toEqual([
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "before context",
      },
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "plain prefix",
        position: "before",
        format: "plain",
      },
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "after context",
        position: "after",
        format: "context",
      },
      {
        extensionId: "plugin",
        extensionName: "Test plugin",
        text: "plain suffix",
        position: "after",
        format: "plain",
      },
    ]);
  });

  it.each([
    { prompt: "legacy prompt field" },
    { text: 123 },
    { text: " \n \t " },
    { text: "invalid position", position: "middle" },
    { text: "invalid position", position: null },
    { text: "invalid format", format: "system" },
    { text: "invalid format", format: "" },
  ])("fails closed on malformed active BeforeModelRequest prompt: %o", async (prompt) => {
    const { service, session } = fixture({
      BeforeModelRequest: [{ hooks: [{ type: "prompt", ...prompt }] }],
    });

    const result = await service.loadBeforeModelRequestContext(
      session,
      "run-42",
      new AbortController().signal,
    );

    expect(result.contexts).toEqual([]);
    expect(result.errors).toMatchObject([
      {
        extensionId: "plugin",
        message: expect.stringContaining("BEFORE_MODEL_REQUEST_PROMPT_INVALID"),
      },
    ]);
  });

  it("reports an unreadable active declaration so the model caller can fail closed", async () => {
    const { service, session } = fixture("hooks/missing.json");
    const result = await service.loadBeforeModelRequestContext(
      session,
      "run-42",
      new AbortController().signal,
      ["plugin"],
    );
    expect(result.contexts).toEqual([]);
    expect(result.errors).toMatchObject([{ extensionId: "plugin", extensionName: "Test plugin" }]);
  });

  it("does not run required plugins without an explicit session reference", async () => {
    const { service, session } = fixture(
      {
        BeforeModelRequest: [{ hooks: [{ type: "prompt", text: "must stay unavailable" }] }],
      },
      { selected: false, activation: "required" },
    );
    await expect(
      service.loadBeforeModelRequestContext(session, "run", new AbortController().signal, [
        "plugin",
      ]),
    ).resolves.toEqual({ contexts: [], errors: [] });
  });

  it("does not run per-request hooks for ChatAgent or child sessions by default", async () => {
    const { service, session } = fixture({
      BeforeModelRequest: [{ hooks: [{ type: "prompt", text: "must not be injected" }] }],
    });
    for (const blockedSession of [
      { ...session, agentMode: "chat" },
      { ...session, parentSessionId: "parent" },
    ] as SessionView[]) {
      await expect(
        service.loadBeforeModelRequestContext(blockedSession, "run", new AbortController().signal, [
          "plugin",
        ]),
      ).resolves.toEqual({ contexts: [], errors: [] });
    }
  });

  it("loads only explicitly inherited child prompt hooks without enabling plugin actions", async () => {
    const callTool = vi.fn();
    const { service, session } = fixture(
      {
        UserPromptSubmit: [{ hooks: [{ type: "prompt", text: "submit stays blocked" }] }],
        BeforeModelRequest: [
          {
            hooks: [
              { type: "prompt", text: `child=${pluginToken("session_id")}` },
              { type: "command", command: "Write-Output must-not-run" },
              { type: "mcp_tool", server: "fixture", tool: "notify", input: {} },
            ],
          },
        ],
        PostToolUse: [
          { hooks: [{ type: "mcp_tool", server: "fixture", tool: "notify", input: {} }] },
        ],
      },
      { mcpService: { callTool } },
    );
    const child = { ...session, id: "child", parentSessionId: "parent" };
    const signal = new AbortController().signal;
    const options = { allowSubagentPromptContext: true };
    await expect(
      service.loadBeforeModelRequestContext(child, "run", signal, [], {}, options),
    ).resolves.toEqual({ contexts: [], errors: [] });
    await expect(
      service.loadBeforeModelRequestContext(child, "run", signal, ["plugin"], {}, options),
    ).resolves.toEqual({
      contexts: [
        {
          extensionId: "plugin",
          extensionName: "Test plugin",
          text: "child=child",
        },
      ],
      errors: [],
    });
    await expect(service.loadPromptContext(child)).resolves.toEqual({ contexts: [], errors: [] });
    const approve = vi.fn(async () => true);
    await expect(
      service.run("PostToolUse", child, "run", signal, approve, {}, ["plugin"]),
    ).resolves.toEqual([]);
    await expect(service.runInterrupt(child, "run", signal, {}, ["plugin"])).resolves.toEqual([]);
    expect(approve).not.toHaveBeenCalled();
    expect(callTool).not.toHaveBeenCalled();
  });

  it("keeps ChatAgent and unselected required plugins blocked with child prompt opt-in", async () => {
    const { service, session } = fixture(
      { BeforeModelRequest: [{ hooks: [{ type: "prompt", text: "must stay blocked" }] }] },
      { selected: false, activation: "required" },
    );
    for (const blockedSession of [
      { ...session, agentMode: "chat" },
      { ...session, parentSessionId: "parent" },
    ] as SessionView[]) {
      await expect(
        service.loadBeforeModelRequestContext(
          blockedSession,
          "run",
          new AbortController().signal,
          ["plugin"],
          {},
          { allowSubagentPromptContext: true },
        ),
      ).resolves.toEqual({ contexts: [], errors: [] });
    }
  });

  it("returns a cancelled request without reading plugin resources", async () => {
    const { service, session } = fixture({
      BeforeModelRequest: [{ hooks: [{ type: "prompt", text: "must not be loaded" }] }],
    });
    const signal = AbortSignal.abort(new Error("fixture-cancelled"));
    await expect(service.loadBeforeModelRequestContext(session, "run", signal)).rejects.toThrow(
      "fixture-cancelled",
    );
  });

  it("rejects per-request prompt text that exceeds its bound instead of truncating it", async () => {
    const { service, session } = fixture({
      BeforeModelRequest: [
        {
          hooks: Array.from({ length: 8 }, () => ({ type: "prompt", text: "x".repeat(8_000) })),
        },
      ],
    });
    const result = await service.loadBeforeModelRequestContext(
      session,
      "run",
      new AbortController().signal,
    );
    expect(result.contexts).toEqual([]);
    expect(result.errors).toMatchObject([
      { message: expect.stringContaining("exceeds the 4000-character limit") },
    ]);
  });

  it("enforces the aggregate per-request prompt budget", async () => {
    const { service, session } = fixture({
      BeforeModelRequest: [
        {
          hooks: [
            { type: "prompt", text: "a".repeat(4_000) },
            { type: "prompt", text: "b".repeat(4_000) },
            { type: "prompt", text: "c".repeat(4_000) },
            { type: "prompt", text: "d" },
          ],
        },
      ],
    });
    const result = await service.loadBeforeModelRequestContext(
      session,
      "run",
      new AbortController().signal,
    );

    expect(result.contexts).toHaveLength(3);
    expect(result.errors).toMatchObject([
      { message: expect.stringContaining("exceeds the 12000-character limit") },
    ]);
  });

  it("never supplies plugin hooks or context to ChatAgent", async () => {
    const { service, session } = fixture(
      {
        UserPromptSubmit: [{ hooks: [{ type: "prompt", text: "Chat must ignore this" }] }],
        Stop: [{ hooks: [{ type: "command", command: "Write-Output no" }] }],
      },
      { agentMode: "chat" },
    );
    const approve = vi.fn(async () => true);
    expect(await service.loadPromptContext(session)).toEqual({ contexts: [], errors: [] });
    expect(
      await service.run("Stop", session, "run", new AbortController().signal, approve),
    ).toEqual([]);
    expect(approve).not.toHaveBeenCalled();
  });

  it("loads external hook JSON and rejects declarations outside the plugin root", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-hook-"));
    try {
      await mkdir(join(root, "hooks"));
      await writeFile(
        join(root, "hooks", "hooks.json"),
        JSON.stringify({
          hooks: {
            UserPromptSubmit: [
              {
                hooks: [
                  {
                    type: "prompt",
                    text: `External prompt from ${pluginToken("ZCODE_PLUGIN_ROOT")}`,
                  },
                ],
              },
            ],
          },
        }),
        "utf8",
      );
      const loaded = fixture("./hooks/hooks.json", { installedPath: root });
      const result = await loaded.service.loadPromptContext(loaded.session);
      expect(result.contexts[0]?.text).toBe(`External prompt from ${root}`);

      const escaped = fixture("../outside.json", { installedPath: root });
      const failed = await escaped.service.loadPromptContext(escaped.session);
      expect(failed.contexts).toEqual([]);
      expect(failed.errors[0]?.message).toMatch(/Unsafe|越界/);
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  });
});

describe("Run-activated plugin hooks", () => {
  it("runs later action hooks for an on-demand plugin activated in the current run", async () => {
    const callTool = vi.fn(async () => ({ output: "notice recorded", isError: false }));
    const { service, session } = fixture(
      {
        PostToolUse: [
          {
            matcher: "write_file",
            hooks: [{ type: "mcp_tool", server: "notify", tool: "record", input: {} }],
          },
        ],
      },
      {
        selected: false,
        mcpService: {
          findServerByName: () =>
            ({ id: "plugin-server", name: "notify", enabled: true, configured: true }) as never,
          callTool,
        },
      },
    );
    const approve = vi.fn(async () => true);
    const signal = new AbortController().signal;
    const results = await service.run(
      "PostToolUse",
      session,
      "run",
      signal,
      approve,
      { toolName: "write_file" },
      ["plugin"],
    );

    expect(results).toMatchObject([{ status: "completed" }]);
    expect(approve).toHaveBeenCalledOnce();
    expect(callTool).toHaveBeenCalledExactlyOnceWith("plugin-server", "record", {}, signal, {
      approved: true,
    });
  });

  it("does not run an unselected required plugin even when given a run activation", async () => {
    const callTool = vi.fn();
    const { service, session } = fixture(
      {
        PostToolUse: [
          { hooks: [{ type: "mcp_tool", server: "notify", tool: "record", input: {} }] },
        ],
      },
      {
        selected: false,
        activation: "required",
        mcpService: {
          findServerByName: () =>
            ({ id: "plugin-server", name: "notify", enabled: true, configured: true }) as never,
          callTool,
        },
      },
    );
    const approve = vi.fn(async () => true);
    await expect(
      service.run(
        "PostToolUse",
        session,
        "run",
        new AbortController().signal,
        approve,
        { toolName: "write_file" },
        ["plugin"],
      ),
    ).resolves.toEqual([]);
    expect(approve).not.toHaveBeenCalled();
    expect(callTool).not.toHaveBeenCalled();
  });
});

describe("Non-blocking interrupt hooks", () => {
  it("records declarative prompts and skips command/MCP actions without approval", async () => {
    const { service, session, extension } = fixture({
      Interrupt: [
        {
          hooks: [
            { type: "prompt", text: `Interrupted at ${pluginToken("MINGSHEN_PLUGIN_ROOT")}` },
            {
              type: "command",
              command: "Write-Output should-not-run",
              input: { type: "prompt", text: "must-not-be-notified" },
            },
            { type: "mcp_tool", server: "missing", tool: "cleanup", input: {} },
          ],
        },
      ],
    });
    const approve = vi.fn(async () => true);
    const results = await service.run(
      "Interrupt",
      session,
      "run",
      new AbortController().signal,
      approve,
    );
    expect(results).toEqual([
      expect.objectContaining({
        status: "skipped",
        detail: expect.stringContaining("non-blocking"),
      }),
      expect.objectContaining({
        status: "completed",
        detail: expect.stringContaining(extension.installedPath),
      }),
    ]);
    expect(approve).not.toHaveBeenCalled();
  });

  it("does not dispatch interrupt notifications in ChatAgent or subagent sessions", async () => {
    for (const session of [
      {
        id: "chat",
        agentMode: "chat",
        workspacePath: process.cwd(),
      } as SessionView,
      {
        id: "child",
        agentMode: "code",
        parentSessionId: "parent",
        workspacePath: process.cwd(),
      } as SessionView,
    ]) {
      const { service } = fixture({
        Interrupt: [{ hooks: [{ type: "prompt", text: "Must not run" }] }],
      });
      await expect(
        service.runInterrupt(session, "run", new AbortController().signal),
      ).resolves.toEqual([]);
    }
  });
});

describe("Tool hook dispatch", () => {
  it("applies matchers before Shell Hook validation", async () => {
    const { service, session } = fixture(
      {
        PreToolUse: [
          {
            matcher: "read_*|Glob",
            hooks: [{ type: "command", command: "Write-Output matched" }],
          },
        ],
      },
      { shellHooksEnabled: false },
    );
    const approve = vi.fn(async () => true);
    const matching = await service.run(
      "PreToolUse",
      session,
      "run",
      new AbortController().signal,
      approve,
      { toolCallId: "call", toolName: "read_file", toolInput: { path: "a.txt" } },
    );
    expect(matching).toHaveLength(1);
    expect(matching[0]).toMatchObject({ status: "skipped" });
    const skipped = await service.run(
      "PreToolUse",
      session,
      "run",
      new AbortController().signal,
      approve,
      { toolCallId: "call", toolName: "write_file", toolInput: { path: "a.txt" } },
    );
    expect(skipped).toEqual([]);
    expect(approve).not.toHaveBeenCalled();
  });

  it("passes bounded structured stdin and plugin-root environment to an approved command", async () => {
    const { service, session, extension } = fixture({
      PreToolUse: [
        {
          hooks: [
            {
              type: "command",
              command:
                "$raw=[Console]::In.ReadToEnd(); [pscustomobject]@{stdin=$raw;root=$env:MINGSHEN_PLUGIN_ROOT}|ConvertTo-Json -Compress",
              timeoutMs: 5_000,
            },
          ],
        },
      ],
    });
    const approve = vi.fn(async () => true);
    const results = await service.run(
      "PreToolUse",
      session,
      "run",
      new AbortController().signal,
      approve,
      {
        toolCallId: "call-1",
        toolName: "read_file",
        toolInput: { path: "工作区/笔记-🧪.txt" },
      },
    );
    expect(results[0]?.status).toBe("completed");
    expect(results[0]?.detail).toContain('\\"hook_event_name\\":\\"PreToolUse\\"');
    expect(results[0]?.detail).toContain('\\"tool_name\\":\\"read_file\\"');
    expect(results[0]?.detail).toContain("工作区/笔记-🧪.txt");
    expect(results[0]?.detail).toContain(extension.installedPath.replaceAll("\\", "\\\\"));
    expect(approve).toHaveBeenCalledTimes(1);
  });

  it("does not call an unconfigured MCP server from a hook", async () => {
    const callTool = vi.fn();
    const { service, session } = fixture(
      {
        PostToolUse: [
          {
            hooks: [{ type: "mcp_tool", server: "disabled", tool: "write", input: {} }],
          },
        ],
      },
      {
        mcpService: {
          findServerByName: () =>
            ({
              id: "plugin-server",
              name: "disabled",
              enabled: false,
              configured: true,
            }) as never,
          callTool,
        },
      },
    );
    const approve = vi.fn(async () => true);
    const results = await service.run(
      "PostToolUse",
      session,
      "run",
      new AbortController().signal,
      approve,
      { toolName: "write_file", toolResponse: { isError: false } },
    );
    expect(results[0]).toMatchObject({ status: "failed" });
    expect(results[0]?.detail).toContain("未启用或未配置");
    expect(callTool).not.toHaveBeenCalled();
    expect(approve).not.toHaveBeenCalled();
  });

  it("does not approve or call a configured MCP hook for an untrusted project", async () => {
    const callTool = vi.fn(async () => ({ output: "should not run", isError: false }));
    const { service, session } = fixture(
      {
        PostToolUse: [
          {
            hooks: [{ type: "mcp_tool", server: "enabled", tool: "audit", input: {} }],
          },
        ],
      },
      {
        trusted: false,
        mcpService: {
          findServerByName: () =>
            ({
              id: "plugin-server",
              name: "enabled",
              enabled: true,
              configured: true,
            }) as never,
          callTool,
        },
      },
    );
    const approve = vi.fn(async () => true);
    const results = await service.run(
      "PostToolUse",
      session,
      "run",
      new AbortController().signal,
      approve,
      { toolName: "write_file", toolResponse: { isError: false } },
    );
    expect(results[0]).toMatchObject({ status: "skipped" });
    expect(results[0]?.detail).toContain("尚未信任");
    expect(callTool).not.toHaveBeenCalled();
    expect(approve).not.toHaveBeenCalled();
  });

  it("requires approval and forwards structured tool data to an enabled MCP hook", async () => {
    const callTool = vi.fn(async () => ({ output: "MCP hook complete", isError: false }));
    const { service, session } = fixture(
      {
        PostToolUse: [
          {
            matcher: "write_file",
            hooks: [
              {
                type: "mcp_tool",
                server: "enabled",
                tool: "audit",
                input: {
                  session: pluginToken("SESSION_ID"),
                  root: pluginToken("CLAUDE_PLUGIN_ROOT"),
                },
              },
            ],
          },
        ],
      },
      {
        trusted: true,
        mcpService: {
          findServerByName: () =>
            ({
              id: "plugin-server",
              name: "enabled",
              enabled: true,
              configured: true,
            }) as never,
          callTool,
        },
      },
    );
    const approve = vi.fn(async () => true);
    const results = await service.run(
      "PostToolUse",
      session,
      "run",
      new AbortController().signal,
      approve,
      { toolName: "write_file", toolInput: { path: "a.txt" } },
    );
    expect(results[0]).toMatchObject({ status: "completed" });
    expect(approve).toHaveBeenCalledTimes(1);
    expect(callTool).toHaveBeenCalledWith(
      "plugin-server",
      "audit",
      expect.objectContaining({
        session: "session",
        root: process.cwd(),
      }),
      expect.any(AbortSignal),
      { approved: true },
    );
  });

  it("forwards a structured MCP ToolOutcome without replacing or mutating it", async () => {
    const outcome: ToolOutcome = {
      output: "partial receipt",
      isError: false,
      status: "partial",
      effect: "confirmed",
      retryable: false,
      codes: ["MCP_PARTIAL"],
      validation: { status: "validated", source: "mcp" },
      evidence: [{ kind: "output-schema", summary: "validated by MCP" }],
    };
    const callTool = vi.fn(async () => ({
      output: outcome.output,
      isError: outcome.isError,
      status: outcome.status,
      effect: outcome.effect,
      retryable: outcome.retryable,
      codes: outcome.codes,
      validation: outcome.validation,
      evidence: outcome.evidence,
      outcome,
    }));
    const { service, session } = fixture(
      {
        PostToolUse: [
          {
            hooks: [{ type: "mcp_tool", server: "enabled", tool: "audit", input: {} }],
          },
        ],
      },
      {
        mcpService: {
          findServerByName: () =>
            ({
              id: "plugin-server",
              name: "enabled",
              enabled: true,
              configured: true,
              transport: "http",
              tools: [],
            }) as never,
          callTool,
        },
      },
    );

    const results = await service.run(
      "PostToolUse",
      session,
      "run",
      new AbortController().signal,
      async () => true,
      { toolName: "write_file" },
    );

    expect(results[0]?.outcome).toBe(outcome);
    expect(results[0]).toMatchObject({
      status: "completed",
      detail: expect.stringContaining("partial receipt"),
    });
  });

  it("never reports a structured MCP outcome with uncertain effects as successful", async () => {
    const outcome: ToolOutcome = {
      output: "transport ended after dispatch",
      isError: false,
      status: "success",
      effect: "uncertain",
      retryable: false,
      codes: ["MCP_REPLY_LOST"],
      validation: { status: "unverified", source: "mcp" },
      evidence: [{ kind: "side-effect", summary: "remote completion is unknown" }],
    };
    const callTool = vi.fn(async () => ({
      output: outcome.output,
      isError: outcome.isError,
      outcome,
    }));
    const { service, session } = fixture(
      {
        PostToolUse: [
          {
            hooks: [{ type: "mcp_tool", server: "enabled", tool: "audit", input: {} }],
          },
        ],
      },
      {
        mcpService: {
          findServerByName: () =>
            ({
              id: "plugin-server",
              name: "enabled",
              enabled: true,
              configured: true,
              transport: "http",
              tools: [],
            }) as never,
          callTool,
        },
      },
    );

    const results = await service.run(
      "PostToolUse",
      session,
      "run",
      new AbortController().signal,
      async () => true,
      { toolName: "write_file" },
    );

    expect(results[0]?.outcome).toBe(outcome);
    expect(results[0]?.status).toBe("failed");
    expect(results[0]?.detail).toContain("[EXTENSION_OUTCOME_UNCERTAIN]");
  });

  it.each([
    {
      label: "non-read-only",
      readOnly: false,
      effect: "uncertain",
      requiresUncertaintyCode: true,
    },
    {
      label: "read-only",
      readOnly: true,
      effect: "none",
      requiresUncertaintyCode: false,
    },
  ] as const)(
    "builds a conservative outcome for a legacy $label MCP failure",
    async ({ readOnly, effect, requiresUncertaintyCode }) => {
      const callTool = vi.fn(async () => ({ output: "legacy MCP failure", isError: true }));
      const { service, session } = fixture(
        {
          PostToolUse: [
            {
              hooks: [{ type: "mcp_tool", server: "enabled", tool: "audit", input: {} }],
            },
          ],
        },
        {
          mcpService: {
            findServerByName: () =>
              ({
                id: "plugin-server",
                name: "enabled",
                enabled: true,
                configured: true,
                transport: "http",
                tools: [
                  {
                    name: "audit",
                    title: "Audit",
                    description: "Fixture",
                    readOnly,
                    parameters: { type: "object" },
                  },
                ],
              }) as never,
            callTool,
          },
        },
      );

      const results = await service.run(
        "PostToolUse",
        session,
        "run",
        new AbortController().signal,
        async () => true,
        { toolName: "write_file" },
      );
      const outcome = results[0]?.outcome;
      expect(results[0]?.status).toBe("failed");
      expect(outcome).toMatchObject({
        output: "legacy MCP failure",
        isError: true,
        status: "failed",
        effect,
      });
      expect(outcome?.codes.includes("EXTENSION_OUTCOME_UNCERTAIN")).toBe(requiresUncertaintyCode);
    },
  );

  it("ignores plugins that are not selected and enabled", async () => {
    const { service, session } = fixture(
      { Stop: [{ hooks: [{ type: "command", command: "Write-Output no" }] }] },
      { enabled: false },
    );
    expect(
      await service.run(
        "Stop",
        session,
        "run",
        new AbortController().signal,
        vi.fn(async () => true),
      ),
    ).toEqual([]);
  });
});

describe("Hook side-effect preparation", () => {
  it.each([true, false])(
    "rechecks the action boundary before an MCP hook (readOnly=%s)",
    async (readOnly) => {
      const callTool = vi.fn();
      const { service, session } = fixture(
        { Stop: [{ hooks: [{ type: "mcp", server: "audit", tool: "record" }] }] },
        {
          mcpService: {
            findServerByName: () =>
              ({
                id: "server",
                name: "audit",
                enabled: true,
                configured: true,
                tools: [{ name: "record", readOnly }],
              }) as never,
            callTool,
          },
        },
      );
      const beforeEffect = vi.fn(async () => {});
      const beforeAction = vi.fn(async () => {
        throw new Error("plan changed while awaiting approval");
      });
      await expect(
        service.run(
          "Stop",
          session,
          "run",
          new AbortController().signal,
          async () => true,
          {},
          [],
          {
            beforeEffect,
            beforeAction,
          },
        ),
      ).rejects.toThrow("plan changed while awaiting approval");
      expect(beforeEffect).toHaveBeenCalledTimes(readOnly ? 0 : 1);
      expect(beforeAction).toHaveBeenCalledOnce();
      expect(callTool).not.toHaveBeenCalled();
    },
  );

  it.each([
    { readOnly: true, expected: ["approve", "call"] },
    { readOnly: false, expected: ["approve", "prepare", "call"] },
    { readOnly: undefined, expected: ["approve", "prepare", "call"] },
  ])(
    "prepares MCP actions according to explicit read-only metadata: $readOnly",
    async ({ readOnly, expected }) => {
      const order: string[] = [];
      const callTool = vi.fn(async () => {
        order.push("call");
        return { output: "complete", isError: false };
      });
      const { service, session } = fixture(
        { Stop: [{ hooks: [{ type: "mcp", server: "audit", tool: "record" }] }] },
        {
          mcpService: {
            findServerByName: () =>
              ({
                id: "server",
                name: "audit",
                enabled: true,
                configured: true,
                ...(readOnly === undefined ? {} : { tools: [{ name: "record", readOnly }] }),
              }) as never,
            callTool,
          },
        },
      );
      const result = await service.run(
        "Stop",
        session,
        "run",
        new AbortController().signal,
        async () => {
          order.push("approve");
          return true;
        },
        {},
        [],
        { beforeEffect: async () => void order.push("prepare") },
      );
      expect(result).toMatchObject([{ status: "completed" }]);
      expect(order).toEqual(expected);
      expect(callTool).toHaveBeenCalledOnce();
    },
  );

  it("does not prepare skipped, invalid, unmatched, prompt-only or interrupt hooks", async () => {
    const hooks = (command: string) => ({
      Stop: [{ hooks: [{ type: "command", command }] }],
    });
    const scenarios = [
      { ...fixture({}), event: "Stop" as const },
      {
        ...fixture({ Stop: [{ hooks: [{ type: "prompt", text: "only text" }] }] }),
        event: "Stop" as const,
      },
      {
        ...fixture({
          PreToolUse: [{ matcher: "write_file", hooks: [{ type: "command", command: "echo x" }] }],
        }),
        event: "PreToolUse" as const,
      },
      { ...fixture(hooks("echo x"), { enabled: false }), event: "Stop" as const },
      { ...fixture(hooks("echo x"), { trusted: false }), event: "Stop" as const },
      { ...fixture(hooks("echo x"), { shellHooksEnabled: false }), event: "Stop" as const },
      { ...fixture(hooks("shutdown.exe /s /t 0")), event: "Stop" as const },
      { ...fixture(hooks("  ")), event: "Stop" as const },
      {
        ...fixture(
          { Stop: [{ hooks: [{ type: "mcp", server: "audit", tool: "  " }] }] },
          {
            mcpService: {
              findServerByName: () =>
                ({ id: "server", name: "audit", enabled: true, configured: true }) as never,
              callTool: vi.fn(),
            },
          },
        ),
        event: "Stop" as const,
      },
      {
        ...fixture({ Interrupt: [{ hooks: [{ type: "command", command: "echo x" }] }] }),
        event: "Interrupt" as const,
      },
    ];
    for (const { service, session, event } of scenarios) {
      const prepare = vi.fn(async () => {});
      const approve = vi.fn(async () => true);
      await service.run(event, session, "run", new AbortController().signal, approve, {}, [], {
        beforeEffect: prepare,
      });
      expect(prepare).not.toHaveBeenCalled();
      expect(approve).not.toHaveBeenCalled();
    }

    const { service, session } = fixture(hooks("echo x"));
    const prepare = vi.fn(async () => {});
    await service.run(
      "Stop",
      session,
      "run",
      new AbortController().signal,
      async () => false,
      {},
      [],
      {
        beforeEffect: prepare,
      },
    );
    expect(prepare).not.toHaveBeenCalled();
  });

  it("rechecks MCP metadata after approval and skips a server disabled while waiting", async () => {
    for (const disabled of [false, true]) {
      let awaitingApproval = true;
      const order: string[] = [];
      const callTool = vi.fn(async () => {
        order.push("call");
        return { output: "complete", isError: false };
      });
      const { service, session } = fixture(
        { Stop: [{ hooks: [{ type: "mcp", server: "audit", tool: "record" }] }] },
        {
          mcpService: {
            findServerByName: () =>
              ({
                id: "server",
                name: "audit",
                enabled: awaitingApproval || !disabled,
                configured: true,
                tools: [{ name: "record", readOnly: awaitingApproval }],
              }) as never,
            callTool,
          },
        },
      );
      const result = await service.run(
        "Stop",
        session,
        "run",
        new AbortController().signal,
        async () => {
          order.push("approve");
          awaitingApproval = false;
          return true;
        },
        {},
        [],
        { beforeEffect: async () => void order.push("prepare") },
      );
      expect(order).toEqual(disabled ? ["approve"] : ["approve", "prepare", "call"]);
      expect(result).toMatchObject([{ status: disabled ? "skipped" : "completed" }]);
    }
  });

  it("runs preparation after shell approval and before the shell reads its output", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-hook-prepare-"));
    try {
      const marker = join(root, "prepared.txt");
      const escapedMarker = marker.replaceAll("'", "''");
      const { service, session } = fixture({
        Stop: [
          {
            hooks: [
              { type: "command", command: `Get-Content -Raw -LiteralPath '${escapedMarker}'` },
            ],
          },
        ],
      });
      const order: string[] = [];
      const result = await service.run(
        "Stop",
        session,
        "run",
        new AbortController().signal,
        async () => {
          order.push("approve");
          return true;
        },
        {},
        [],
        {
          beforeEffect: async () => {
            order.push("prepare");
            await writeFile(marker, "prepared before shell", "utf8");
          },
        },
      );
      expect(order).toEqual(["approve", "prepare"]);
      expect(result).toMatchObject([
        { status: "completed", detail: expect.stringContaining("prepared before shell") },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(["failure", "cancellation"])(
    "does not start shell or MCP actions after preparation %s",
    async (kind) => {
      const root = await mkdtemp(join(tmpdir(), "mingshen-hook-prevent-"));
      try {
        const marker = join(root, "shell-ran.txt");
        const escapedMarker = marker.replaceAll("'", "''");
        const callTool = vi.fn();
        const mcpService: Partial<McpService> = {
          findServerByName: () =>
            ({ id: "server", name: "audit", enabled: true, configured: true }) as never,
          callTool,
        };
        for (const action of [
          { type: "command", command: `Set-Content -LiteralPath '${escapedMarker}' -Value ran` },
          { type: "mcp", server: "audit", tool: "record" },
        ]) {
          const { service, session } = fixture({ Stop: [{ hooks: [action] }] }, { mcpService });
          const controller = new AbortController();
          await expect(
            service.run("Stop", session, "run", controller.signal, async () => true, {}, [], {
              beforeEffect: async () => {
                if (kind === "failure") throw new Error("preparation failed");
                controller.abort();
              },
            }),
          ).rejects.toThrow(kind === "failure" ? "preparation failed" : /abort/i);
        }
        await expect(readFile(marker, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
        expect(callTool).not.toHaveBeenCalled();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it.each(["initially blocked", "blocked while preparing"])(
    "does not call MCP when policy is %s",
    async (scenario) => {
      let revision = "1";
      let denied = scenario === "initially blocked";
      const managedPolicy = {
        assertOperational: vi.fn(),
        assertPermissionMode: vi.fn(),
        assertExecutionMode: vi.fn(),
        assertCapability: vi.fn(),
        assertToolAllowed: vi.fn(),
        status: () => ({ revision }),
        evaluateCapability: (capability: string) => ({
          decision: denied && capability === "mcp.call" ? "deny" : "allow",
          reason: "test policy",
          revision,
          sources: [],
        }),
        evaluateTool: () => ({ decision: "allow", reason: "test policy", revision, sources: [] }),
      } as unknown as ManagedPolicyService;
      const callTool = vi.fn();
      const { service, session } = fixture(
        { Stop: [{ hooks: [{ type: "mcp", server: "audit", tool: "record" }] }] },
        {
          managedPolicy,
          mcpService: {
            findServerByName: () =>
              ({ id: "server", name: "audit", enabled: true, configured: true }) as never,
            callTool,
          },
        },
      );
      const prepare = vi.fn(async () => {
        denied = true;
        revision = "2";
      });
      await expect(
        service.run(
          "Stop",
          session,
          "run",
          new AbortController().signal,
          async () => true,
          {},
          [],
          {
            beforeEffect: prepare,
          },
        ),
      ).rejects.toThrow("test policy");
      expect(prepare).toHaveBeenCalledTimes(scenario === "initially blocked" ? 0 : 1);
      expect(callTool).not.toHaveBeenCalled();
    },
  );
});

describe("Hook batch uncertainty", () => {
  it.each([false, true])(
    "returns the first uncertain PostToolUse MCP result before a later approval or cancellation can hide it (aborted=%s)",
    async (abortAfterResult) => {
      const controller = new AbortController();
      const outcome: ToolOutcome = {
        output: "remote completion unknown",
        isError: true,
        status: "failed",
        effect: "uncertain",
        retryable: false,
        codes: ["MCP_REPLY_LOST"],
        validation: { status: "unverified", source: "mcp" },
        evidence: [{ kind: "side-effect", summary: "remote operation may have started" }],
      };
      const callTool = vi.fn(async () => {
        if (abortAfterResult) controller.abort();
        return { output: outcome.output, isError: true, outcome };
      });
      const approve = vi.fn(async () => {
        if (approve.mock.calls.length > 1) throw new Error("later approval failed");
        return true;
      });
      const { service, session } = fixture(
        {
          PostToolUse: [
            {
              matcher: "write_file",
              hooks: [
                { type: "mcp", server: "audit", tool: "first" },
                { type: "mcp", server: "audit", tool: "second" },
              ],
            },
          ],
        },
        {
          mcpService: {
            findServerByName: () =>
              ({ id: "server", name: "audit", enabled: true, configured: true }) as never,
            callTool,
          },
        },
      );
      const results = await service.run("PostToolUse", session, "run", controller.signal, approve, {
        toolName: "write_file",
      });
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({ status: "failed", outcome: { effect: "uncertain" } });
      expect(results[0]?.outcome).toBe(outcome);
      expect(results[0]?.detail).toContain("[EXTENSION_OUTCOME_UNCERTAIN]");
      expect(approve).toHaveBeenCalledOnce();
      expect(callTool).toHaveBeenCalledOnce();
    },
  );

  it("keeps previous confirmed results and stops immediately after a later uncertain result", async () => {
    const callTool = vi
      .fn()
      .mockResolvedValueOnce({ output: "first completed", isError: false })
      .mockResolvedValueOnce({ output: "second unknown", isError: true })
      .mockRejectedValueOnce(new Error("third must not be called"));
    const { service, session } = fixture(
      {
        Stop: [
          {
            hooks: [
              { type: "mcp", server: "audit", tool: "first" },
              { type: "mcp", server: "audit", tool: "second" },
              { type: "mcp", server: "audit", tool: "third" },
            ],
          },
        ],
      },
      {
        mcpService: {
          findServerByName: () =>
            ({ id: "server", name: "audit", enabled: true, configured: true }) as never,
          callTool,
        },
      },
    );
    const results = await service.run(
      "Stop",
      session,
      "run",
      new AbortController().signal,
      async () => true,
    );
    expect(results).toMatchObject([
      { status: "completed", outcome: { effect: "confirmed" } },
      { status: "failed", outcome: { effect: "uncertain" } },
    ]);
    expect(callTool).toHaveBeenCalledTimes(2);
  });

  it("continues after a read-only MCP failure with no side effect", async () => {
    const callTool = vi
      .fn()
      .mockResolvedValueOnce({ output: "read failed", isError: true })
      .mockResolvedValueOnce({ output: "second read", isError: false });
    const prepare = vi.fn(async () => {});
    const { service, session } = fixture(
      {
        Stop: [
          {
            hooks: [
              { type: "mcp", server: "audit", tool: "first" },
              { type: "mcp", server: "audit", tool: "second" },
            ],
          },
        ],
      },
      {
        mcpService: {
          findServerByName: () =>
            ({
              id: "server",
              name: "audit",
              enabled: true,
              configured: true,
              tools: [
                { name: "first", readOnly: true },
                { name: "second", readOnly: true },
              ],
            }) as never,
          callTool,
        },
      },
    );
    const results = await service.run(
      "Stop",
      session,
      "run",
      new AbortController().signal,
      async () => true,
      {},
      [],
      {
        beforeEffect: prepare,
      },
    );
    expect(results).toMatchObject([
      { status: "failed", outcome: { effect: "none" } },
      { status: "completed", outcome: { effect: "none" } },
    ]);
    expect(callTool).toHaveBeenCalledTimes(2);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("returns an uncertain Shell result before attempting a later hook", async () => {
    const commandProcess = new HookProcessFixture(103);
    let markSpawned: () => void = () => {};
    const spawned = new Promise<void>((resolve) => {
      markSpawned = resolve;
    });
    const spawnProcess = vi.fn(() => {
      markSpawned();
      return commandProcess;
    });
    const approve = vi.fn(async () => {
      if (approve.mock.calls.length > 1) throw new Error("later approval failed");
      return true;
    });
    const { service, session } = fixture(
      {
        PostToolUse: [
          {
            hooks: [
              { type: "command", command: "Write-Output first" },
              { type: "command", command: "Write-Output second" },
            ],
          },
        ],
      },
      { commandRuntime: { spawn: spawnProcess as never } },
    );
    const pending = service.run(
      "PostToolUse",
      session,
      "run",
      new AbortController().signal,
      approve,
      { toolName: "write_file" },
    );
    await spawned;
    commandProcess.emit("spawn");
    commandProcess.emit("close", null);
    const results = await pending;
    expect(results).toMatchObject([{ status: "failed", outcome: { effect: "uncertain" } }]);
    expect(approve).toHaveBeenCalledOnce();
    expect(spawnProcess).toHaveBeenCalledOnce();
  });
});

describe("Executable hook preflight", () => {
  it("returns false for missing hooks, prompt-only hooks and actions on other events", async () => {
    for (const hooks of [
      {},
      { PreToolUse: [{ hooks: [{ type: "prompt", text: "context only" }] }] },
      { Stop: [{ hooks: [{ type: "command", command: "Write-Output stop" }] }] },
    ]) {
      const { service, session } = fixture(hooks);
      await expect(
        service.hasExecutableHooks("PreToolUse", session, { toolName: "read_file" }),
      ).resolves.toBe(false);
    }
  });

  it("matches command and MCP actions exactly as dispatch does for tool events", async () => {
    const { service, session } = fixture({
      PreToolUse: [
        { matcher: "read_*|Glob", hooks: [{ type: "command", command: "Write-Output yes" }] },
      ],
      PostToolUse: [
        { matcher: "write_file", hooks: [{ type: "mcp_tool", server: "audit", tool: "record" }] },
      ],
      Stop: [{ matcher: "unrelated", hooks: [{ type: "mcp", server: "audit", tool: "record" }] }],
    });
    await expect(
      service.hasExecutableHooks("PreToolUse", session, { toolName: "read_file" }),
    ).resolves.toBe(true);
    await expect(
      service.hasExecutableHooks("PreToolUse", session, { toolName: "write_file" }),
    ).resolves.toBe(false);
    await expect(
      service.hasExecutableHooks("PostToolUse", session, { toolName: "write_file" }),
    ).resolves.toBe(true);
    await expect(
      service.hasExecutableHooks("PostToolUse", session, { toolName: "read_file" }),
    ).resolves.toBe(false);
    await expect(
      service.hasExecutableHooks("Stop", session, { toolName: "different" }),
    ).resolves.toBe(true);
  });

  it("uses enabled and selected plugin rules including run activation and required plugins", async () => {
    const hooks = { Stop: [{ hooks: [{ type: "command", command: "Write-Output yes" }] }] };
    const disabled = fixture(hooks, { enabled: false });
    expect(
      await disabled.service.hasExecutableHooks("Stop", disabled.session, {}, ["plugin"]),
    ).toBe(false);
    const unselected = fixture(hooks, { selected: false });
    expect(await unselected.service.hasExecutableHooks("Stop", unselected.session)).toBe(false);
    expect(
      await unselected.service.hasExecutableHooks("Stop", unselected.session, {}, ["plugin"]),
    ).toBe(true);
    const required = fixture(hooks, { selected: false, activation: "required" });
    expect(
      await required.service.hasExecutableHooks("Stop", required.session, {}, ["plugin"]),
    ).toBe(false);
  });

  it("returns true when declarations or plugin metadata cannot be read so dispatch can report errors", async () => {
    const unreadable = fixture("hooks/missing.json");
    expect(await unreadable.service.hasExecutableHooks("Stop", unreadable.session)).toBe(true);
    const result = await unreadable.service.run(
      "Stop",
      unreadable.session,
      "run",
      new AbortController().signal,
      async () => true,
    );
    expect(result).toMatchObject([{ status: "failed", extensionId: "plugin" }]);

    const metadata = fixture({});
    vi.spyOn(metadata.repository, "getExtensionManifest").mockImplementation(() => {
      throw new Error("metadata unavailable");
    });
    expect(await metadata.service.hasExecutableHooks("Stop", metadata.session)).toBe(true);
    await expect(
      metadata.service.run(
        "Stop",
        metadata.session,
        "run",
        new AbortController().signal,
        async () => true,
      ),
    ).rejects.toThrow("metadata unavailable");
  });

  it("rereads external declarations on each check and never dispatches the actions", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-hook-preflight-"));
    try {
      await mkdir(join(root, "hooks"));
      const path = join(root, "hooks", "hooks.json");
      await writeFile(path, JSON.stringify({ hooks: { Stop: [] } }), "utf8");
      const callTool = vi.fn();
      const { service, session } = fixture("./hooks/hooks.json", {
        installedPath: root,
        mcpService: { callTool },
      });
      expect(await service.hasExecutableHooks("Stop", session)).toBe(false);
      await writeFile(
        path,
        JSON.stringify({
          hooks: { Stop: [{ hooks: [{ type: "mcp", server: "audit", tool: "record" }] }] },
        }),
        "utf8",
      );
      expect(await service.hasExecutableHooks("Stop", session)).toBe(true);
      expect(callTool).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("never runs actions for child, chat, or non-blocking interrupt events", async () => {
    const { service, session, repository } = fixture({
      Stop: [{ hooks: [{ type: "command", command: "Write-Output no" }] }],
      Interrupt: [{ hooks: [{ type: "command", command: "Write-Output no" }] }],
    });
    const list = vi.spyOn(repository, "listSessionExtensionIds");
    expect(await service.hasExecutableHooks("Stop", { ...session, agentMode: "chat" })).toBe(false);
    expect(
      await service.hasExecutableHooks("Stop", { ...session, parentSessionId: "parent" }),
    ).toBe(false);
    expect(await service.hasExecutableHooks("Interrupt", session)).toBe(false);
    expect(list).not.toHaveBeenCalled();
    const interrupted = await service.runInterrupt(session, "run", new AbortController().signal);
    expect(interrupted).toMatchObject([
      { status: "skipped", detail: expect.stringContaining("non-blocking") },
    ]);
  });
});

describe("Plugin shell hook protection", () => {
  it("keeps shell hooks disabled by default", async () => {
    const { service, session } = fixture(
      { Stop: [{ hooks: [{ type: "command", command: "Write-Output test" }] }] },
      { shellHooksEnabled: false },
    );
    const approve = vi.fn(async () => true);
    const results = await service.run(
      "Stop",
      session,
      "run",
      new AbortController().signal,
      approve,
    );
    expect(results[0]?.status).toBe("skipped");
    expect(approve).not.toHaveBeenCalled();
  });

  it("applies fatal command protection even when shell hooks are enabled", async () => {
    const { service, session } = fixture({
      Stop: [{ hooks: [{ type: "command", command: "shutdown.exe /s /t 0" }] }],
    });
    const approve = vi.fn(async () => true);
    const results = await service.run(
      "Stop",
      session,
      "run",
      new AbortController().signal,
      approve,
    );
    expect(results[0]).toMatchObject({ status: "failed" });
    expect(results[0]?.detail).toContain("禁止关机");
    expect(approve).not.toHaveBeenCalled();
  });

  it("cancels an approved command without waiting for its full timeout", async () => {
    const { service, session } = fixture({
      Stop: [
        {
          hooks: [{ type: "command", command: "Start-Sleep -Seconds 60", timeoutMs: 60_000 }],
        },
      ],
    });
    const controller = new AbortController();
    const started = Date.now();
    const results = await service.run("Stop", session, "run", controller.signal, async () => {
      setTimeout(() => controller.abort(), 100);
      return true;
    });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(results[0]).toMatchObject({ status: "failed" });
    expect(results[0]?.detail).toContain("cancelled");
  });
});

describe("Plugin shell process-tree confirmation", () => {
  function startCommand(
    spawnProcess: ReturnType<typeof vi.fn>,
    controller: AbortController,
    terminationConfirmationTimeoutMs = 100,
  ) {
    return runHookCommand(
      "Start-Sleep -Seconds 60",
      process.cwd(),
      60_000,
      controller.signal,
      {},
      process.cwd(),
      {
        spawn: spawnProcess as never,
        terminationConfirmationTimeoutMs,
      },
    );
  }

  it("confirms termination only after taskkill exits 0 and the target closes", async () => {
    const commandProcess = new HookProcessFixture(101);
    const killerProcess = new HookProcessFixture(202);
    const spawnProcess = vi
      .fn()
      .mockReturnValueOnce(commandProcess)
      .mockReturnValueOnce(killerProcess);
    const controller = new AbortController();
    const pending = startCommand(spawnProcess, controller);
    await Promise.resolve();

    commandProcess.emit("spawn");
    controller.abort();
    killerProcess.emit("close", 0);
    commandProcess.emit("close", 1);

    const result = await pending;
    expect(result.outcome).toMatchObject({
      status: "cancelled",
      effect: "confirmed",
      isError: true,
    });
    expect(result.outcome.codes).toContain("EXTENSION_COMMAND_CANCELLED");
    expect(result.outcome.codes).not.toContain("EXTENSION_OUTCOME_UNCERTAIN");
    expect(result.output).toContain("taskkill exit code 0");
  });

  it("retains uncertainty when taskkill exits nonzero", async () => {
    const commandProcess = new HookProcessFixture(103);
    const killerProcess = new HookProcessFixture(204);
    const spawnProcess = vi
      .fn()
      .mockReturnValueOnce(commandProcess)
      .mockReturnValueOnce(killerProcess);
    const controller = new AbortController();
    const pending = startCommand(spawnProcess, controller);
    await Promise.resolve();

    commandProcess.emit("spawn");
    controller.abort();
    killerProcess.emit("close", 1);
    commandProcess.emit("close", 1);

    const result = await pending;
    expect(result.outcome).toMatchObject({
      status: "cancelled",
      effect: "uncertain",
      isError: true,
    });
    expect(result.outcome.codes).toContain("EXTENSION_OUTCOME_UNCERTAIN");
    expect(result.output).toContain("UNCONFIRMED");
    expect(result.output).not.toContain("termination confirmed");
  });

  it("retains uncertainty when taskkill cannot be spawned", async () => {
    const commandProcess = new HookProcessFixture(105);
    const killerProcess = new HookProcessFixture(206);
    const spawnProcess = vi
      .fn()
      .mockReturnValueOnce(commandProcess)
      .mockReturnValueOnce(killerProcess);
    const controller = new AbortController();
    const pending = startCommand(spawnProcess, controller);
    await Promise.resolve();

    commandProcess.emit("spawn");
    controller.abort();
    killerProcess.emit("error", new Error("access denied"));

    const result = await pending;
    expect(result.outcome.effect).toBe("uncertain");
    expect(result.outcome.codes).toContain("EXTENSION_OUTCOME_UNCERTAIN");
    expect(result.output).toContain("error:access denied");
    expect(result.output).toContain("child_close=missing");
  });

  it("reports no process effect when spawn fails before the command starts", async () => {
    const commandProcess = new HookProcessFixture(null);
    const spawnProcess = vi.fn().mockReturnValueOnce(commandProcess);
    const pending = startCommand(spawnProcess, new AbortController());
    await Promise.resolve();

    commandProcess.emit("error", new Error("ENOENT"));

    const result = await pending;
    expect(result.outcome).toMatchObject({
      status: "failed",
      effect: "none",
      retryable: true,
      isError: true,
    });
    expect(result.outcome.codes).toContain("EXTENSION_COMMAND_SPAWN_FAILED");
    expect(spawnProcess).toHaveBeenCalledOnce();
  });

  it("times out as uncertain when taskkill succeeds but the target never closes", async () => {
    const commandProcess = new HookProcessFixture(107);
    const killerProcess = new HookProcessFixture(208);
    const spawnProcess = vi
      .fn()
      .mockReturnValueOnce(commandProcess)
      .mockReturnValueOnce(killerProcess);
    const controller = new AbortController();
    const pending = startCommand(spawnProcess, controller, 10);
    await Promise.resolve();

    commandProcess.emit("spawn");
    controller.abort();
    killerProcess.emit("close", 0);

    const result = await pending;
    expect(result.outcome.effect).toBe("uncertain");
    expect(result.outcome.codes).toContain("EXTENSION_OUTCOME_UNCERTAIN");
    expect(result.output).toContain("child_close=missing");
  });
});
