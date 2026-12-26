import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import english from "../i18n/en.json";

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

function textContent(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(textContent).join("");
  if (!value || typeof value !== "object" || !("props" in value)) return "";
  return textContent((value as Element).props.children);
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

describe("consecutive retry settings copy", () => {
  const title = "模型请求连续重试";
  const description =
    "模型请求断连后按连续失败次数自动重试。默认最多连续重试 5 次，可调整为 0–20 次；0 表示关闭。收到有效输出即结束重连提示，新增有效推进重置计数。";
  const label = "最大连续重试次数";
  const hint =
    "次数只在连续失败时累计，不是每次模型回复的总预算，也不是整段对话上限。重连后收到非空正文、思考或工具参数即结束提示；只有超过断线前最高进度的新增输出才将连续失败计数清零。重复或更短前缀、心跳和仅用量事件不会刷新计数。等待期间可以停止，已完成的工具不会重放。";

  it("renders the consecutive-failure wording instead of the old per-reply budget copy", () => {
    const f = fixture(Promise.resolve({ maxConcurrentSubagents: 3 }));
    const rendered = f.render();
    const heading = rendered.find((node) => node.props.id === "model-retry-heading");
    expect(textContent(heading)).toBe(title);
    const visibleText = rendered.map(textContent);
    expect(visibleText).toContain(description);
    expect(visibleText).toContain(label);
    expect(visibleText).toContain(hint);
    expect(visibleText).not.toContain("模型请求自动重试");
    expect(visibleText).not.toContain("每次模型回复的最大重试次数");
    expect(visibleText).not.toContain(
      "次数是一次模型流调用的总预算，不是每次断连分别计算，也不是整段对话总额。文本、思考或工具参数的部分输出不会重置次数；等待期间可以停止，已完成的工具不会重放。",
    );
  });

  it("keeps the English copy aligned and removes the retired long-output notice", () => {
    expect(english[title]).toBe("Consecutive retries for model requests");
    expect(english[description]).toBe(
      "Automatically retries a disconnected model request based on consecutive failures. The default is up to 5 consecutive retries, adjustable from 0 to 20; set 0 to disable. Receiving meaningful output clears the reconnect notice, and new progress resets the count.",
    );
    expect(english[label]).toBe("Maximum consecutive retries");
    expect(english[hint]).toBe(
      "The count accumulates only across consecutive failures; it is not a per-reply budget or a whole-conversation limit. After reconnecting, any non-empty text, reasoning, or tool-argument output clears the reconnect notice immediately; the consecutive-failure count resets only when an output channel advances beyond its highest pre-disconnect progress. Replayed or shorter prefixes, heartbeats, and usage-only events do not refresh it. You can stop while waiting, and completed tools are not replayed.",
    );
    expect(english).not.toHaveProperty("模型请求自动重试");
    expect(english).not.toHaveProperty(
      "超长输出继续按原文显示，所有内容均可滚动查看；完成后恢复完整记录格式。",
    );
  });
});
