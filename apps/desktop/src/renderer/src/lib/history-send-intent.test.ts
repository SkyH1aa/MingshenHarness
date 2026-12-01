import { describe, expect, it } from "vitest";
import { HistorySendIntent } from "./history-send-intent";

describe("history send intent", () => {
  it("accepts a successful send only for its mounted session", () => {
    const intent = new HistorySendIntent();
    intent.mount("first");
    const token = intent.capture("first");
    expect(intent.accept(token, "first")).toBe(true);
    expect(intent.accept(token, "other")).toBe(false);
    expect(intent.accept(intent.capture("other"), "other")).toBe(false);
  });

  it("does not override a newer user navigation", () => {
    const intent = new HistorySendIntent();
    intent.mount("first");
    const oldSend = intent.capture("first");
    intent.navigate();
    expect(intent.accept(oldSend, "first")).toBe(false);
    expect(intent.accept(intent.capture("first"), "first")).toBe(true);
  });

  it("rejects a late result after switching sessions and switching back", () => {
    const intent = new HistorySendIntent();
    intent.mount("first");
    const oldSend = intent.capture("first");
    intent.mount("second");
    expect(intent.accept(oldSend, "first")).toBe(false);
    intent.mount("first");
    expect(intent.accept(oldSend, "first")).toBe(false);
    expect(intent.accept(intent.capture("first"), "first")).toBe(true);
  });

  it("invalidates a result during unmount, including a same-session StrictMode remount", () => {
    const intent = new HistorySendIntent();
    intent.mount("first");
    const oldSend = intent.capture("first");
    intent.unmount();
    expect(intent.accept(oldSend, "first")).toBe(false);
    intent.mount("first");
    expect(intent.accept(oldSend, "first")).toBe(false);
  });

  it("does not request a new page for a rejected send, but does after acceptance even if draft sync fails", async () => {
    const intent = new HistorySendIntent();
    intent.mount("first");
    const loaded: string[] = [];
    const submit = async (send: () => Promise<void>, syncDraft: () => Promise<void>) => {
      const token = intent.capture("first");
      await send();
      if (intent.accept(token, "first")) loaded.push("latest");
      await syncDraft();
    };
    await expect(
      submit(
        () => Promise.reject(new Error("send failed")),
        () => Promise.resolve(),
      ),
    ).rejects.toThrow("send failed");
    expect(loaded).toEqual([]);
    await expect(
      submit(
        () => Promise.resolve(),
        () => Promise.reject(new Error("draft sync failed")),
      ),
    ).rejects.toThrow("draft sync failed");
    expect(loaded).toEqual(["latest"]);
  });
});
