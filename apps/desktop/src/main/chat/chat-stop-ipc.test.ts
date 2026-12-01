import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { Lang, parse } from "@ast-grep/napi";
import { transformWithOxc } from "vite";
import { describe, expect, it, vi } from "vitest";

async function stopHandler(services: unknown) {
  const source = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
  const matches = parse(Lang.TypeScript, source)
    .root()
    .findAll({ rule: { kind: "call_expression" } })
    .flatMap((call) => {
      const args = call.field("arguments")?.children() ?? [];
      return call.field("function")?.text() === "ipcMain.handle" &&
        args.some((arg) => arg.text() === "IPC_CHANNELS.chatStop")
        ? args.filter((arg) => arg.kind() === "arrow_function")
        : [];
    });
  if (matches.length !== 1 || !matches[0]) throw new Error("Cannot find chat stop handler.");
  const javascript = await transformWithOxc(`(${matches[0].text()})`, "chat-stop-handler.ts");
  return runInNewContext(javascript.code, { requireServices: () => services, Error }) as (
    event: unknown,
    sessionId: unknown,
    runId?: unknown,
  ) => boolean | undefined;
}

describe("chat stop IPC", () => {
  it("returns the targeted run outcome without falling back to stopping the session", async () => {
    const stop = vi.fn();
    const stopRun = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    const getRun = vi.fn((runId: string) => {
      if (runId === "missing") throw new Error("missing");
      return { sessionId: runId === "other" ? "other-session" : "session" };
    });
    const handler = await stopHandler({
      chatService: { stop, stopRun },
      runtimeService: { getRun },
    });

    expect(handler({}, "session", "current")).toBe(true);
    expect(handler({}, "session", "finished")).toBe(false);
    expect(handler({}, "session", "missing")).toBe(false);
    expect(() => handler({}, "session", "other")).toThrow("does not belong");
    expect(stopRun).toHaveBeenCalledTimes(2);
    expect(stop).not.toHaveBeenCalled();

    expect(handler({}, "session")).toBeUndefined();
    expect(stop).toHaveBeenCalledExactlyOnceWith("session");
    expect(() => handler({}, "session", "")).toThrow("Invalid run ID");
    expect(() => handler({}, "", "current")).toThrow("Invalid session ID");
  });
});
