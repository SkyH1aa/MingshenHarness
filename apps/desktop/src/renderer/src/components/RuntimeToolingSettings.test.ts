import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => {
  type Effect = { deps: readonly unknown[] | undefined; cleanup: (() => void) | undefined };
  const slots: unknown[] = [];
  const effects: Effect[] = [];
  let cursor = 0;
  let pending: (() => void)[] = [];
  const unchanged = (left?: readonly unknown[], right?: readonly unknown[]) =>
    Boolean(
      left &&
        right &&
        left.length === right.length &&
        left.every((item, i) => Object.is(item, right[i])),
    );
  return {
    reset() {
      slots.length = 0;
      effects.length = 0;
      cursor = 0;
      pending = [];
    },
    render<T>(component: () => T): T {
      cursor = 0;
      const tree = component();
      const callbacks = pending;
      pending = [];
      for (const callback of callbacks) callback();
      return tree;
    },
    useState<T>(initial: T | (() => T)) {
      const index = cursor++;
      if (!(index in slots))
        slots[index] = typeof initial === "function" ? (initial as () => T)() : initial;
      return [
        slots[index] as T,
        (next: T | ((value: T) => T)) => {
          slots[index] =
            typeof next === "function" ? (next as (value: T) => T)(slots[index] as T) : next;
        },
      ] as const;
    },
    useRef<T>(initial: T) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index] as { current: T };
    },
    useCallback<T>(callback: T, deps: readonly unknown[]) {
      const index = cursor++;
      const previous = slots[index] as { callback: T; deps: readonly unknown[] } | undefined;
      if (!previous || !unchanged(previous.deps, deps)) slots[index] = { callback, deps };
      return (slots[index] as { callback: T }).callback;
    },
    useEffect(callback: () => undefined | (() => void), deps?: readonly unknown[]) {
      const index = cursor++;
      const previous = effects[index];
      if (previous && unchanged(previous.deps, deps)) return;
      pending.push(() => {
        previous?.cleanup?.();
        const cleanup = callback();
        effects[index] = { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined };
      });
    },
  };
});

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: hooks.useState,
  useRef: hooks.useRef,
  useCallback: hooks.useCallback,
  useEffect: hooks.useEffect,
}));
vi.mock("../i18n/index", () => ({ tr: (text: string) => text, getLocale: () => "zh-CN" }));
vi.mock("./DialogProvider", () => ({ useDialog: () => ({ confirm: vi.fn() }) }));

import { RuntimeToolingSettings } from "./RuntimeToolingSettings";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type Element = { type: unknown; props: Record<string, unknown> };
function elements(value: unknown): Element[] {
  if (Array.isArray(value)) return value.flatMap(elements);
  if (!value || typeof value !== "object" || !("props" in value)) return [];
  const node = value as Element;
  return [node, ...elements(node.props.children)];
}

function fixture(initial: Promise<{ maxConcurrentSubagents: number }>) {
  const getAgentRuntimeSettings = vi.fn().mockReturnValueOnce(initial);
  const setAgentRuntimeSettings = vi.fn(
    async (settings: { maxConcurrentSubagents: number }) => settings,
  );
  vi.stubGlobal("window", {
    mingshen: {
      getAgentRuntimeSettings,
      setAgentRuntimeSettings,
      getModelRetrySettings: vi.fn(async () => ({ maxRetries: 5 })),
      getDockerSettings: vi.fn(async () => ({
        image: "fixture",
        dockerfile: "",
        buildContext: ".",
      })),
      getHeadlessServerStatus: vi.fn(async () => ({ running: false })),
      listCustomTools: vi.fn(async () => []),
    },
  });
  const render = () =>
    elements(
      hooks.render(() =>
        RuntimeToolingSettings({
          session: null,
          onOpenExternal: async () => {},
        }),
      ),
    );
  const input = () => {
    const node = render().find(
      (element) =>
        element.type === "input" && element.props.type === "number" && element.props.max === 8,
    );
    if (!node) throw new Error("Missing subagent concurrency input");
    return node;
  };
  const change = (value: string) => {
    (input().props.onChange as (event: { target: { value: string } }) => void)({
      target: { value },
    });
  };
  const save = () => {
    const button = render().find(
      (element) => element.type === "button" && element.props.children === "保存 Agent 配置",
    );
    if (!button) throw new Error("Missing subagent settings save button");
    (button.props.onClick as () => void)();
  };
  return { getAgentRuntimeSettings, setAgentRuntimeSettings, render, input, change, save };
}

beforeEach(() => hooks.reset());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("subagent settings refresh ordering", () => {
  it("loads the current saved limit on initial refresh", async () => {
    const f = fixture(Promise.resolve({ maxConcurrentSubagents: 0 }));
    f.render();
    await vi.waitFor(() => expect(f.input().props.value).toBe("0"));
  });

  it("does not let a delayed old refresh overwrite an edited and saved value", async () => {
    const old = deferred<{ maxConcurrentSubagents: number }>();
    const f = fixture(old.promise);
    f.render();
    f.change("3");
    f.save();
    await vi.waitFor(() =>
      expect(f.setAgentRuntimeSettings).toHaveBeenCalledWith({ maxConcurrentSubagents: 3 }),
    );
    await vi.waitFor(() => expect(f.input().props.disabled).toBe(false));
    old.resolve({ maxConcurrentSubagents: 0 });
    await old.promise;
    await new Promise((done) => setTimeout(done, 0));
    expect(f.input().props.value).toBe("3");
    expect(f.render().some((node) => node.props.role === "status")).toBe(true);
  });

  it("preserves an unsaved edit when the initial refresh arrives late", async () => {
    const old = deferred<{ maxConcurrentSubagents: number }>();
    const f = fixture(old.promise);
    f.render();
    f.change("6");
    old.resolve({ maxConcurrentSubagents: 0 });
    await old.promise;
    await new Promise((done) => setTimeout(done, 0));
    expect(f.input().props.value).toBe("6");
    expect(f.setAgentRuntimeSettings).not.toHaveBeenCalled();
  });

  it("restores the authoritative value after a rejected save", async () => {
    const f = fixture(Promise.resolve({ maxConcurrentSubagents: 3 }));
    f.getAgentRuntimeSettings.mockResolvedValueOnce({ maxConcurrentSubagents: 2 });
    f.setAgentRuntimeSettings.mockRejectedValueOnce(new Error("SUBAGENTS_BUSY"));
    f.render();
    await vi.waitFor(() => expect(f.getAgentRuntimeSettings).toHaveBeenCalledTimes(1));
    await new Promise((done) => setTimeout(done, 0));
    f.change("0");
    f.save();
    await vi.waitFor(() => expect(f.getAgentRuntimeSettings).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(f.input().props.value).toBe("2"));
    expect(f.render().some((node) => node.props.role === "alert")).toBe(true);
  });
});
