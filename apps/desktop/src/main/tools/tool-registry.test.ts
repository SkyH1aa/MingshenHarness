import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionView } from "../../shared/domain";
import { PermissionStore } from "../permissions/permission-store";
import { isDangerousCommand, ToolRegistry } from "./tool-registry";

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("ToolRegistry document reading", () => {
  it("skips per-request web approval only for an enabled ChatAgent and hard-blocks disabled access", async () => {
    const registry = new ToolRegistry();
    const requestApproval = vi.fn(async () => ({
      approvalId: "approval",
      decision: "allow_once" as const,
    }));
    const context = {
      session: {
        id: "chat-session",
        agentMode: "chat",
        chatNetworkEnabled: true,
        workspacePath: null,
        permissionMode: "request_approval",
        executionMode: "host",
      } as SessionView,
      runId: "run",
      toolCallId: "call",
      toolName: "web_fetch",
      signal: new AbortController().signal,
      permissions: new PermissionStore(),
      requestApproval,
    };

    const enabled = await registry.execute("web_fetch", { url: "https://localhost/" }, context);
    expect(enabled.isError).toBe(true);
    expect(enabled.output).toContain("Private network targets are blocked");
    expect(requestApproval).not.toHaveBeenCalled();

    const disabled = await registry.execute(
      "web_fetch",
      { url: "https://localhost/" },
      { ...context, session: { ...context.session, chatNetworkEnabled: false } },
    );
    expect(disabled).toMatchObject({
      isError: true,
      output: expect.stringContaining("CHAT_NETWORK_DISABLED"),
    });
    expect(requestApproval).not.toHaveBeenCalled();

    const coding = await registry.execute(
      "web_fetch",
      { url: "https://localhost/" },
      {
        ...context,
        session: { ...context.session, agentMode: "code", chatNetworkEnabled: true },
      },
    );
    expect(coding.isError).toBe(true);
    expect(requestApproval).toHaveBeenCalledOnce();
  });

  it("hard-blocks a forged ChatAgent web_search call when internet access is disabled", async () => {
    const requestApproval = vi.fn();
    const registry = new ToolRegistry();
    const result = await registry.execute(
      "web_search",
      { query: "must not run" },
      {
        session: {
          id: "offline-chat",
          agentMode: "chat",
          chatNetworkEnabled: false,
          workspacePath: null,
          permissionMode: "request_approval",
          executionMode: "host",
        } as SessionView,
        runId: "run",
        toolCallId: "call",
        toolName: "web_search",
        signal: new AbortController().signal,
        permissions: new PermissionStore(),
        requestApproval,
      },
    );

    expect(result).toMatchObject({
      isError: true,
      output: expect.stringContaining("CHAT_NETWORK_DISABLED"),
    });
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it("permits project format commands while blocking disk formatting", () => {
    expect(isDangerousCommand("pnpm format")).toBeNull();
    expect(isDangerousCommand("ruff format src")).toBeNull();
    expect(isDangerousCommand("format.com C: /q")).toBeTruthy();
    expect(isDangerousCommand("Format-Volume -DriveLetter D")).toBeTruthy();
    expect(isDangerousCommand("shutdown /s /t 0")).toBeTruthy();
  });
  it("exposes a non-recursive subagent tool contract", () => {
    const descriptor = new ToolRegistry()
      .descriptors()
      .find((tool) => tool.name === "spawn_subagent");

    expect(descriptor?.description).toContain("cannot create another subagent");
    expect(descriptor?.parameters).toMatchObject({
      required: ["task"],
      properties: {
        write_scope: {
          type: "array",
          maxItems: 32,
          items: { type: "string", minLength: 1, maxLength: 1024 },
        },
      },
    });
    expect(descriptor?.description).toContain("not operating-system isolation");
  });

  it("exposes bounded parent subagent coordination tools with an optional wait contract", () => {
    const tools = new ToolRegistry().descriptors();
    const wait = tools.find((tool) => tool.name === "wait_subagents");
    const status = tools.find((tool) => tool.name === "subagents_status");
    const message = tools.find((tool) => tool.name === "send_subagent_message");
    expect(wait?.parameters).toMatchObject({
      type: "object",
      properties: {
        task_ids: { type: "array", maxItems: 32, items: { type: "string", minLength: 1 } },
        mode: { type: "string", enum: ["any", "all"] },
        timeout_ms: { type: "integer", minimum: 0, maximum: 300000 },
      },
      additionalProperties: false,
    });
    expect(wait?.parameters).not.toHaveProperty("required");
    expect(status?.parameters).toMatchObject({
      type: "object",
      properties: {
        task_ids: { type: "array", maxItems: 32, items: { type: "string", minLength: 1 } },
      },
      additionalProperties: false,
    });
    expect(message?.parameters).toMatchObject({
      type: "object",
      properties: {
        task_id: { type: "string", minLength: 1 },
        message: { type: "string", minLength: 1, maxLength: 8000 },
      },
      required: ["task_id", "message"],
      additionalProperties: false,
    });
    expect(message?.description).toContain("next model request");
    expect(message?.description).toContain("does not interrupt");
  });

  it("exposes the built-in GitHub plugin tools without a GitHub browser shortcut", () => {
    const names = new ToolRegistry().descriptors().map((tool) => tool.name);
    expect(names).toContain("github_search_repositories");
    expect(names).toContain("github_list_pull_requests");
    expect(names).toContain("github_list_issues");
    expect(names).toContain("github_list_workflow_runs");
    expect(names).not.toContain("browser_github_search");
  });

  it("extracts DOCX through read_file without a shell command", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-tool-test-"));
    tempDirectories.push(root);
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:r><w:t>DOCX through read_file</w:t></w:r></w:p>
        </w:body>
      </w:document>`;
    const docx = zipSync({
      "[Content_Types].xml": strToU8(`<?xml version="1.0"?>
        <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
          <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
          <Default Extension="xml" ContentType="application/xml"/>
          <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
        </Types>`),
      "_rels/.rels": strToU8(`<?xml version="1.0"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
        </Relationships>`),
      "word/document.xml": strToU8(documentXml),
    });
    await writeFile(join(root, "sample.docx"), docx);

    const session: SessionView = {
      id: "019ae23e-37d1-7e1f-8ed4-4dc56f380001",
      title: "Test",
      parentSessionId: null,
      providerId: "provider",
      modelId: "model",
      agentProfileId: "primary",
      workspacePath: root,
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "full_access",
      executionMode: "host",
      patchOnly: false,
      status: "idle",
      archived: false,
      pinned: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastOpenedAt: new Date().toISOString(),
    };

    const result = await new ToolRegistry().execute(
      "read_file",
      { path: "sample.docx" },
      {
        session,
        runId: "run",
        toolCallId: "call",
        toolName: "read_file",
        signal: new AbortController().signal,
        permissions: new PermissionStore(),
        requestApproval: async () => {
          throw new Error("approval should not be requested in full access mode");
        },
      },
    );

    expect(result.isError).toBe(false);
    expect(result.output).toContain("DOCX through read_file");
  });

  it("reports created and modified file changes from editing tools", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-tool-test-"));
    tempDirectories.push(root);
    const session: SessionView = {
      id: "019ae23e-37d1-7e1f-8ed4-4dc56f380003",
      title: "Test",
      parentSessionId: null,
      providerId: "provider",
      modelId: "model",
      agentProfileId: "primary",
      workspacePath: root,
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "full_access",
      executionMode: "host",
      patchOnly: false,
      status: "idle",
      archived: false,
      pinned: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastOpenedAt: new Date().toISOString(),
    };
    const context = {
      session,
      runId: "run",
      toolCallId: "call",
      toolName: "write_file",
      signal: new AbortController().signal,
      permissions: new PermissionStore(),
      requestApproval: async () => {
        throw new Error("approval should not be requested in full access mode");
      },
    };
    const registry = new ToolRegistry();

    const created = await registry.execute(
      "write_file",
      { path: "sample.ts", content: "line one\nline two" },
      context,
    );
    expect(created.fileChange).toMatchObject({
      changeType: "created",
      additions: 2,
      deletions: 0,
    });

    const modified = await registry.execute(
      "replace_in_file",
      { path: "sample.ts", old_text: "line two", new_text: "line two changed" },
      context,
    );
    expect(modified.fileChange).toMatchObject({
      changeType: "modified",
      additions: 1,
      deletions: 1,
    });

    const deleted = await registry.execute("delete_file", { path: "sample.ts" }, context);
    expect(deleted.fileChange).toMatchObject({
      changeType: "deleted",
      additions: 0,
      deletions: 2,
    });
  });

  it("applies Codex-style patches across add and update blocks", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-patch-test-"));
    tempDirectories.push(root);
    const session: SessionView = {
      id: "019ae23e-37d1-7e1f-8ed4-4dc56f380004",
      title: "Patch",
      parentSessionId: null,
      providerId: "provider",
      modelId: "model",
      agentProfileId: "primary",
      workspacePath: root,
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "full_access",
      executionMode: "host",
      patchOnly: true,
      status: "idle",
      archived: false,
      pinned: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastOpenedAt: new Date().toISOString(),
    };
    const result = await new ToolRegistry().execute(
      "apply_patch",
      {
        patch: [
          "*** Begin Patch",
          "*** Add File: sample.ts",
          "+const value = 1;",
          "*** Update File: sample.ts",
          "@@",
          "-const value = 1;",
          "+const value = 2;",
          "*** End Patch",
        ].join("\n"),
      },
      {
        session,
        runId: "run",
        toolCallId: "call",
        toolName: "apply_patch",
        signal: new AbortController().signal,
        permissions: new PermissionStore(),
        requestApproval: async () => {
          throw new Error("approval should not be requested in full access mode");
        },
      },
    );

    expect(result.isError).toBe(false);
    expect(result.fileChanges).toHaveLength(2);
    await expect(readFile(join(root, "sample.ts"), "utf8")).resolves.toBe("const value = 2;");
  });

  it("redirects document workaround commands to the built-in reader", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-tool-test-"));
    tempDirectories.push(root);
    const session: SessionView = {
      id: "019ae23e-37d1-7e1f-8ed4-4dc56f380002",
      title: "Test",
      parentSessionId: null,
      providerId: "provider",
      modelId: "model",
      agentProfileId: "primary",
      workspacePath: root,
      systemPrompt: "",
      reasoningLevel: null,
      permissionMode: "full_access",
      executionMode: "host",
      patchOnly: false,
      status: "idle",
      archived: false,
      pinned: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastOpenedAt: new Date().toISOString(),
    };

    const result = await new ToolRegistry().execute(
      "run_command",
      {
        command: "$zip=[System.IO.Compression.ZipFile]::OpenRead('sample.docx'); $zip.Dispose()",
      },
      {
        session,
        runId: "run",
        toolCallId: "call",
        toolName: "run_command",
        signal: new AbortController().signal,
        permissions: new PermissionStore(),
        requestApproval: async () => {
          throw new Error("approval should not be requested for a blocked workaround");
        },
      },
    );

    expect(result.isError).toBe(true);
    expect(result.output).toContain("read_document");
  });
});
