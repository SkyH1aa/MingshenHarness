import { afterEach, describe, expect, it, vi } from "vitest";
import { openAppChangelog } from "./open-app-changelog";

describe("shared changelog entry", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("uses the existing document event and never creates a second modal route", () => {
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    const listener = vi.fn();
    target.addEventListener("mingshen:document", listener);
    openAppChangelog();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0]?.[0]).toMatchObject({
      type: "mingshen:document",
      detail: "changelog",
    });
  });
});
