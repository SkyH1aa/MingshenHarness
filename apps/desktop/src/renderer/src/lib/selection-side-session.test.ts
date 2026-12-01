import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionView } from "../../../shared/domain";
import {
  createSideSessionOnce,
  pendingSideSession,
  readSideSession,
  writeSideSession,
} from "./selection-side-session";

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

describe("side chat session restoration", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("sessionStorage", memoryStorage());
  });

  afterEach(() => vi.unstubAllGlobals());

  it("lets a remounted parent await the same creation and persist its session", async () => {
    let finish!: (session: SessionView) => void;
    const deferred = new Promise<SessionView>((resolve) => {
      finish = resolve;
    });
    const create = vi.fn(() => deferred);
    const first = createSideSessionOnce("shared-parent", create);
    const restored = pendingSideSession("shared-parent");
    const duplicate = createSideSessionOnce("shared-parent", create);

    expect(restored).toBe(first);
    expect(duplicate).toBe(first);
    expect(readSideSession("shared-parent")).toBeNull();
    await Promise.resolve();
    expect(create).toHaveBeenCalledTimes(1);

    const session = { id: "created-chat", agentMode: "chat" } as SessionView;
    finish(session);
    await expect(Promise.all([first, restored, duplicate])).resolves.toEqual([
      session,
      session,
      session,
    ]);
    expect(pendingSideSession("shared-parent")).toBeUndefined();
    expect(readSideSession("shared-parent")).toBe("created-chat");
  });

  it("cleans a failed creation and permits an explicit retry", async () => {
    const failed = createSideSessionOnce("retry-parent", () => Promise.reject(new Error("failed")));
    expect(pendingSideSession("retry-parent")).toBe(failed);
    await expect(failed).rejects.toThrow("failed");
    expect(pendingSideSession("retry-parent")).toBeUndefined();
    expect(readSideSession("retry-parent")).toBeNull();

    const session = { id: "retry-chat", agentMode: "chat" } as SessionView;
    await expect(createSideSessionOnce("retry-parent", async () => session)).resolves.toBe(session);
    expect(readSideSession("retry-parent")).toBe("retry-chat");
  });

  it("restores from session storage when a local storage write fails", () => {
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    writeSideSession("quota-parent", "fallback-chat");
    expect(localStorage.getItem("mingshen.selection-side.session.quota-parent")).toBeNull();
    expect(readSideSession("quota-parent")).toBe("fallback-chat");
  });

  it("prefers the durable mapping and falls back when reading it throws", () => {
    writeSideSession("storage-parent", "durable-chat");
    sessionStorage.setItem("mingshen.selection-side.session.storage-parent", "fallback-chat");
    expect(readSideSession("storage-parent")).toBe("durable-chat");
    vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("unavailable");
    });
    expect(readSideSession("storage-parent")).toBe("fallback-chat");
  });
});
