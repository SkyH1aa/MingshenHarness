import { describe, expect, it, vi } from "vitest";
import type { LiveRun } from "./chat-types";
import { LivePreviewStore } from "./live-preview-store";

const fullText = (value: LiveRun | null) =>
  value ? value.text + (value.textChunks ?? []).join("") + (value.textTail ?? "") : null;

function fixture() {
  const frames = new Map<number, () => void>();
  let id = 0;
  const store = new LivePreviewStore(
    (cb) => {
      frames.set(++id, cb);
      return id;
    },
    (id) => frames.delete(id),
  );
  return {
    store,
    frames,
    tick() {
      for (const [key, frame] of [...frames]) {
        frames.delete(key);
        frame();
      }
    },
  };
}

describe("live session preview subscriptions", () => {
  it("publishes a mixed burst once per affected session and leaves the shell snapshot stable", () => {
    const { store, frames, tick } = fixture();
    store.start("a", "one");
    store.start("b", "two");
    const header = store.getHeaders(),
      before = store.getSnapshot("a");
    const shell = vi.fn(),
      selected = vi.fn(),
      other = vi.fn();
    store.subscribeHeaders(shell);
    store.subscribe("a", selected);
    store.subscribe("b", other);
    for (let i = 0; i < 10_000; i++) store.append("a", "one", i % 2 ? "text" : "reasoning", "x");
    expect(store.getSnapshot("a")).toBe(before);
    expect(frames.size).toBe(1);
    tick();
    expect(selected).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    expect(shell).not.toHaveBeenCalled();
    expect(store.getHeaders()).toBe(header);
    expect(store.getSnapshot("a")).toMatchObject({
      text: "x".repeat(5000),
      reasoning: "x".repeat(5000),
    });
    expect(before?.text).toBe("");
  });

  it("flushes inactive frames on selection, commit, reset, finish and clear without reviving old runs", () => {
    const { store, frames, tick } = fixture();
    store.start("a", "one");
    store.start("b", "two");
    const record: Array<string | null> = [];
    store.subscribe("a", () => record.push(store.getSnapshot("a")?.text ?? null));
    store.append("a", "one", "text", "before retry");
    store.reset("a", "one");
    expect(record).toEqual(["before retry", ""]);
    store.append("a", "one", "text", "final");
    store.append("b", "two", "text", "background");
    store.flush("b");
    expect(store.getSnapshot("b")?.text).toBe("background");
    store.finish("a", "one");
    expect(record.slice(-2)).toEqual(["final", null]);
    store.start("a", "next");
    store.append("a", "one", "text", "late");
    store.finish("a", "one");
    tick();
    expect(store.getSnapshot("a")).toMatchObject({ runId: "next", text: "" });
    store.append("a", "next", "text", "pending");
    store.clear();
    expect(frames.size).toBe(0);
    expect(store.getHeaders()).toEqual({});
  });

  it("retains complete background text in bounded chunks when frames are suspended", () => {
    const { store, tick } = fixture();
    store.start("a", "r");
    const prefix = "x".repeat(32 * 1024 - 1);
    store.append("a", "r", "text", `${prefix}\ud83d`);
    for (let i = 0; i < 1000; i++) store.append("a", "r", "text", "\ude00extra");
    tick();
    expect(store.getSnapshot("a")).toMatchObject({ text: prefix });
    expect(fullText(store.getSnapshot("a"))).toBe(`${prefix}\ud83d${"\ude00extra".repeat(1000)}`);
    expect(store.getSnapshot("a")?.textTail?.length).toBeLessThan(16 * 1024);
  });

  it("keeps a long response intact across session selection, snapshot restoration and settlement", () => {
    const { store, tick } = fixture();
    const source = `\`\`\`ts\n${"let long = '😀';\n".repeat(20_000)}`;
    store.start("a", "one");
    for (let offset = 0; offset < source.length; offset += 73)
      store.append("a", "one", "text", source.slice(offset, offset + 73));
    store.flush("a");
    const snapshot = store.getSnapshot("a");
    expect(fullText(snapshot)).toBe(source);
    store.start("b", "two");
    store.append("b", "two", "text", "separate");
    expect(fullText(store.getSnapshot("a"))).toBe(source);
    if (!snapshot) throw new Error("Missing long snapshot");
    store.restore("a", snapshot);
    store.append("a", "one", "text", "\n```final");
    tick();
    expect(fullText(store.getSnapshot("a"))).toBe(`${source}\n\`\`\`final`);
    expect(fullText(store.getSnapshot("b"))).toBe("separate");
    store.finish("a", "one");
    store.append("a", "one", "text", "late");
    tick();
    expect(store.getSnapshot("a")).toBeNull();
  });
});
