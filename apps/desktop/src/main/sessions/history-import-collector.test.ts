import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectLocalHistory } from "./history-import-collector";

const temporary: string[] = [];
afterEach(async () => {
  for (const directory of temporary.splice(0))
    await rm(directory, { recursive: true, force: true });
});

describe("local history worker integration", () => {
  it("parses an explicit synthetic Codex file in the bounded worker without changing it", async () => {
    const home = await mkdtemp(join(tmpdir(), "mingshen-history-worker-"));
    temporary.push(home);
    const file = join(home, "rollout.jsonl");
    const text = [
      {
        type: "session_meta",
        payload: { id: "worker-fixture", cwd: home, timestamp: "2026-01-01T00:00:00Z" },
      },
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Synthetic worker question" }],
        },
      },
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Synthetic worker answer" }],
        },
      },
    ]
      .map((value) => JSON.stringify(value))
      .join("\n");
    await writeFile(file, text, "utf8");
    const result = await collectLocalHistory(
      { sources: ["codex"], customPaths: [{ source: "codex", path: file }] },
      undefined,
      { home, appData: home, env: {} },
    );
    expect(result.sources[0]).toMatchObject({ source: "codex", status: "found", count: 1 });
    expect(result.sessions[0]?.messages.map((message) => message.text)).toEqual([
      "Synthetic worker question",
      "Synthetic worker answer",
    ]);
    expect(await readFile(file, "utf8")).toBe(text);
  });

  it("does not launch a worker after cancellation and settles an in-flight cancellation", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(collectLocalHistory({ sources: ["codex"] }, controller.signal)).rejects.toThrow(
      "取消",
    );
    const home = await mkdtemp(join(tmpdir(), "mingshen-history-cancel-"));
    temporary.push(home);
    const running = new AbortController();
    const result = collectLocalHistory({ sources: ["codex"] }, running.signal, {
      home,
      appData: home,
      env: {},
    });
    running.abort();
    await expect(result).rejects.toThrow("取消");
  });

  it("keeps readable Qoder conversations and scans another source when one metadata file is damaged", async () => {
    const home = await mkdtemp(join(tmpdir(), "mingshen-history-partial-"));
    temporary.push(home);
    const qoderDirectory = join(home, "qoder");
    await mkdir(qoderDirectory);
    const qoderLine = (text: string) =>
      JSON.stringify({
        type: "user",
        uuid: "u",
        sessionId: "fixture",
        message: { role: "user", content: text },
      });
    await writeFile(join(qoderDirectory, "a.jsonl"), qoderLine("first"));
    await writeFile(join(qoderDirectory, "b.jsonl"), qoderLine("broken"));
    await writeFile(join(qoderDirectory, "b-session.json"), "{broken");
    await writeFile(join(qoderDirectory, "c.jsonl"), qoderLine("last"));
    const codexFile = join(home, "codex.jsonl");
    await writeFile(
      codexFile,
      [
        JSON.stringify({ type: "session_meta", payload: { id: "other", cwd: home } }),
        JSON.stringify({
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "other source" }],
          },
        }),
      ].join("\n"),
    );
    const result = await collectLocalHistory(
      {
        sources: ["qoder", "codex"],
        customPaths: [
          { source: "qoder", path: qoderDirectory },
          { source: "codex", path: codexFile },
        ],
      },
      undefined,
      { home, appData: home, env: {} },
    );
    expect(result.sources).toMatchObject([
      { source: "qoder", status: "found", count: 2 },
      { source: "codex", status: "found", count: 1 },
    ]);
    expect(result.sources[0]?.warnings.join(" ")).toContain("元信息无法安全读取");
    expect(result.sessions.map((session) => session.messages[0]?.text)).toEqual([
      "first",
      "last",
      "other source",
    ]);
  });

  it("does not divide a legacy 500-session quota between selected sources", async () => {
    const home = await mkdtemp(join(tmpdir(), "mingshen-history-fair-"));
    temporary.push(home);
    const qoderDirectory = join(home, "qoder");
    await mkdir(qoderDirectory);
    await Promise.all(
      Array.from({ length: 251 }, (_, index) =>
        writeFile(
          join(qoderDirectory, `${String(index).padStart(3, "0")}.jsonl`),
          JSON.stringify({
            type: "user",
            uuid: "u",
            sessionId: `fixture-${index}`,
            message: { role: "user", content: `session ${index}` },
          }),
        ),
      ),
    );
    const codexFile = join(home, "codex.jsonl");
    await writeFile(
      codexFile,
      [
        JSON.stringify({ type: "session_meta", payload: { id: "other", cwd: home } }),
        JSON.stringify({
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "other source" }],
          },
        }),
      ].join("\n"),
    );
    const result = await collectLocalHistory(
      {
        sources: ["qoder", "codex"],
        customPaths: [
          { source: "qoder", path: qoderDirectory },
          { source: "codex", path: codexFile },
        ],
      },
      undefined,
      { home, appData: home, env: {} },
    );
    expect(result.sources).toMatchObject([
      { source: "qoder", status: "found", count: 251 },
      { source: "codex", status: "found", count: 1 },
    ]);
    expect(result.sources[0]?.warnings.join(" ")).not.toContain("仅显示部分结果");
    expect(result.sessions).toHaveLength(252);
  });

  it("returns a private staged database and real progress without transmitting historical bodies", async () => {
    const home = await mkdtemp(join(tmpdir(), "mingshen-history-staged-worker-"));
    temporary.push(home);
    const file = join(home, "rollout.jsonl");
    await writeFile(
      file,
      [
        JSON.stringify({ type: "session_meta", payload: { id: "staged-fixture", cwd: home } }),
        JSON.stringify({
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "PRIVATE_SYNTHETIC_TRANSCRIPT" }],
          },
        }),
      ].join("\n"),
    );
    const progress: unknown[] = [];
    const result = await collectLocalHistory(
      {
        sources: ["codex"],
        customPaths: [{ source: "codex", path: file }],
        operationId: "00000000-0000-4000-8000-000000000001",
      },
      undefined,
      { home, appData: home, env: {} },
      { staged: true, onProgress: (value) => progress.push(value) },
    );
    if (result.staging) temporary.push(result.staging.directory);
    expect(result.sources[0]).toMatchObject({ count: 1, status: "found" });
    expect(result.sessions).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("PRIVATE_SYNTHETIC_TRANSCRIPT");
    expect(JSON.stringify(progress)).not.toContain("PRIVATE_SYNTHETIC_TRANSCRIPT");
    expect(progress).toContainEqual(
      expect.objectContaining({ stage: "complete", sessions: 1, byteBudget: 10_737_418_240 }),
    );
    expect(await readFile(result.staging?.database ?? "")).toBeInstanceOf(Buffer);
  });
});
