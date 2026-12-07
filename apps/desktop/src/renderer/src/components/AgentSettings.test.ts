import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentProfileSaveInput,
  AgentProfileView,
  InputModality,
  ModelConfig,
  ProviderView,
} from "../../../shared/domain";

const hooks = vi.hoisted(() => {
  type Effect = {
    deps: readonly unknown[] | undefined;
    cleanup: (() => void) | undefined;
  };
  const slots: unknown[] = [];
  const effects: Effect[] = [];
  let cursor = 0;
  let pending: Array<() => void> = [];
  const unchanged = (left?: readonly unknown[], right?: readonly unknown[]) =>
    Boolean(
      left &&
        right &&
        left.length === right.length &&
        left.every((item, index) => Object.is(item, right[index])),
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
    useEffect(callback: () => undefined | (() => void), deps?: readonly unknown[]) {
      const index = cursor++;
      const previous = effects[index];
      if (previous && unchanged(previous.deps, deps)) return;
      pending.push(() => {
        previous?.cleanup?.();
        const cleanup = callback();
        effects[index] = {
          deps,
          cleanup: typeof cleanup === "function" ? cleanup : undefined,
        };
      });
    },
  };
});

const dialogs = vi.hoisted(() => ({ confirm: vi.fn(async () => true) }));
const pickerStub = vi.hoisted(() => ({ ModelPicker: null as unknown }));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useEffect: hooks.useEffect,
  useRef: hooks.useRef,
  useState: hooks.useState,
}));
vi.mock("../i18n/index", () => ({
  tr: (source: string, values: unknown[] = []) =>
    source.replace(/\{(\d+)\}/g, (_match, index: string) => String(values[Number(index)] ?? "")),
  getLocale: () => "zh-CN",
  useLocale: () => "zh-CN",
}));
vi.mock("./DialogProvider", () => ({ useDialog: () => dialogs }));
vi.mock("./ModelPicker", () => ({
  ModelPicker: Object.assign(
    (props: Record<string, unknown>) => ({
      type: pickerStub.ModelPicker,
      props,
    }),
    { __agentSettingsTestKind: "ModelPicker" },
  ),
}));

import { AgentSettings } from "./AgentSettings";

type Element = { type: unknown; props: Record<string, unknown> };

function elements(value: unknown): Element[] {
  if (Array.isArray(value) || value instanceof Set) return [...value].flatMap(elements);
  if (!value || typeof value !== "object" || !("props" in value)) return [];
  const node = value as Element;
  return [node, ...elements(node.props.children)];
}

function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).join("");
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (!value || typeof value !== "object" || !("props" in value)) return "";
  return text((value as Element).props.children);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function model(
  id: string,
  displayName: string,
  modalities: { input: InputModality[]; output: InputModality[] },
): ModelConfig {
  return {
    id,
    providerId: "provider-1",
    modelId: id,
    displayName,
    contextWindow: 128_000,
    maxOutputTokens: 8_192,
    inputModalities: modalities.input,
    outputModalities: modalities.output,
    toolCalls: true,
    parallelToolCalls: true,
    reasoningLevels: [],
    anthropicNoneBehavior: "disabled",
    enabled: true,
  };
}

function provider(): ProviderView {
  return {
    id: "provider-1",
    name: "Fixture",
    baseUrl: "https://example.invalid/v1",
    protocol: "openai_chat_completions",
    authMode: "bearer",
    customHeaderName: null,
    activeKeyId: null,
    keys: [],
    models: [
      model("text", "Text model", {
        input: ["text"],
        output: ["text"],
      }),
      model("image-in", "Vision model", {
        input: ["text", "image"],
        output: ["text"],
      }),
      model("image-out", "Image model", {
        input: ["text"],
        output: ["image"],
      }),
      {
        ...model("disabled", "Disabled text", { input: ["text"], output: ["text"] }),
        enabled: false,
      },
    ],
    createdAt: "2026-12-06T00:00:00Z",
    updatedAt: "2026-12-06T00:00:00Z",
  };
}

function profile(): AgentProfileView {
  const now = "2026-12-06T00:00:00Z";
  return {
    id: "general",
    name: "General",
    description: "",
    role: "subagent",
    instructions: "",
    modelId: null,
    readOnly: false,
    builtin: true,
    enabled: true,
    hidden: false,
    sourcePath: null,
    permissions: {},
    toolAllowlist: [],
    temperature: null,
    topP: null,
    maxSteps: null,
    color: null,
    createdAt: now,
    updatedAt: now,
  };
}

function fixture() {
  const api = {
    getSubagentModelOverride: vi.fn(
      async (): Promise<{ enabled: boolean; modelId: string | null }> => ({
        enabled: false,
        modelId: null,
      }),
    ),
    setSubagentModelOverride: vi.fn(
      async (input: { enabled: boolean; modelId: string | null }) => input,
    ),
    saveAgentProfile: vi.fn(async (input: AgentProfileSaveInput) => input),
    removeAgentProfile: vi.fn(async () => undefined),
  };
  vi.stubGlobal("window", { mingshen: api });
  const onChanged = vi.fn(async () => undefined);
  const render = () =>
    elements(
      hooks.render(() =>
        AgentSettings({
          profiles: [profile()],
          providers: [provider()],
          onChanged,
        }),
      ),
    );
  const saveButton = () => {
    const button = render().find(
      (element) =>
        element.type === "button" && element.props["data-testid"] === "subagent-global-model-save",
    );
    if (!button) throw new Error("Missing global model save button");
    return button;
  };
  const toggle = () => {
    const toggle = render().find(
      (element) => element.type === "input" && element.props.type === "checkbox",
    );
    if (!toggle) throw new Error("Missing global model toggle");
    return toggle;
  };
  const picker = () => {
    const element = render().find(
      (node) =>
        typeof node.type === "function" &&
        (node.type as unknown as Record<string, unknown>).__agentSettingsTestKind === "ModelPicker",
    );
    if (!element)
      throw new Error(
        `Missing global model picker; types=${render()
          .map((node) => String(node.type))
          .join(",")}`,
      );
    return element;
  };
  const retryButton = () =>
    render().find((element) => element.type === "button" && text(element) === "重试");
  const clickRetry = () => {
    const button = retryButton();
    if (!button) throw new Error("Missing global model retry button");
    (button.props.onClick as () => void)();
  };
  return { api, onChanged, render, saveButton, toggle, picker, retryButton, clickRetry };
}

beforeEach(() => {
  hooks.reset();
  pickerStub.ModelPicker = Symbol("ModelPicker");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("global SubAgent model settings", () => {
  it("keeps editing and saving locked until the initial read succeeds", async () => {
    const f = fixture();
    const load = deferred<{ enabled: boolean; modelId: string | null }>();
    f.api.getSubagentModelOverride.mockReturnValueOnce(load.promise);
    f.render();
    await vi.waitFor(() => expect(f.api.getSubagentModelOverride).toHaveBeenCalledTimes(1));

    expect(f.toggle().props.disabled).toBe(true);
    expect(f.picker().props.disabled).toBe(true);
    expect(f.saveButton().props.disabled).toBe(true);
    expect(f.render().some((node) => node.props.role === "status")).toBe(true);
    (f.saveButton().props.onClick as () => void)();
    expect(f.api.setSubagentModelOverride).not.toHaveBeenCalled();

    load.resolve({ enabled: true, modelId: "image-in" });
    await vi.waitFor(() => expect(f.toggle().props.disabled).toBe(false));
    expect(f.toggle().props.checked).toBe(true);
    expect(f.picker().props.disabled).toBe(false);
    expect(f.picker().props.value).toEqual({ providerId: "provider-1", configId: "image-in" });
    expect(f.saveButton().props.disabled).toBe(false);
    expect(f.api.setSubagentModelOverride).not.toHaveBeenCalled();
  });

  it("keeps failed reads locked until a retry loads the persisted value", async () => {
    const f = fixture();
    const initial = deferred<{ enabled: boolean; modelId: string | null }>();
    const retry = deferred<{ enabled: boolean; modelId: string | null }>();
    const retryAgain = deferred<{ enabled: boolean; modelId: string | null }>();
    f.api.getSubagentModelOverride
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(retry.promise)
      .mockReturnValueOnce(retryAgain.promise);
    f.render();
    await vi.waitFor(() => expect(f.api.getSubagentModelOverride).toHaveBeenCalledTimes(1));
    initial.reject(new Error("fixture load failed"));
    await vi.waitFor(() => expect(f.retryButton()).toBeDefined());

    expect(f.toggle().props.disabled).toBe(true);
    expect(f.picker().props.disabled).toBe(true);
    expect(f.saveButton().props.disabled).toBe(true);
    expect(
      f.render().some((node) => node.props.role === "alert" && text(node).includes("load failed")),
    ).toBe(true);
    (f.saveButton().props.onClick as () => void)();
    expect(f.api.setSubagentModelOverride).not.toHaveBeenCalled();

    f.clickRetry();
    expect(f.toggle().props.disabled).toBe(true);
    expect(f.saveButton().props.disabled).toBe(true);
    expect(f.retryButton()).toBeUndefined();
    await vi.waitFor(() => expect(f.api.getSubagentModelOverride).toHaveBeenCalledTimes(2));
    retry.reject(new Error("fixture retry failed"));
    await vi.waitFor(() => expect(f.retryButton()).toBeDefined());
    expect(f.saveButton().props.disabled).toBe(true);

    f.clickRetry();
    expect(f.saveButton().props.disabled).toBe(true);
    await vi.waitFor(() => expect(f.api.getSubagentModelOverride).toHaveBeenCalledTimes(3));
    retryAgain.resolve({ enabled: true, modelId: "text" });
    await vi.waitFor(() => expect(f.toggle().props.disabled).toBe(false));
    expect(f.toggle().props.checked).toBe(true);
    expect(f.picker().props.value).toEqual({ providerId: "provider-1", configId: "text" });
    expect(f.saveButton().props.disabled).toBe(false);
    expect(f.api.setSubagentModelOverride).not.toHaveBeenCalled();
  });

  it("loads the persisted switch and offers only enabled text models", async () => {
    const f = fixture();
    f.render();
    await vi.waitFor(() => expect(f.saveButton().props.disabled).toBe(false));
    const providers = f.picker().props.providers as ProviderView[];
    expect(providers).toHaveLength(1);
    expect(providers[0]?.models.map((item) => item.id)).toEqual(["text", "image-in"]);
    expect(f.picker().props.disabled).toBe(true);
  });

  it("saves the reviewed global value and disables the picker when the switch is off", async () => {
    const f = fixture();
    f.render();
    await vi.waitFor(() => expect(f.saveButton().props.disabled).toBe(false));
    const toggle = f.toggle();
    (toggle.props.onChange as (event: { target: { checked: boolean } }) => void)({
      target: { checked: true },
    });
    expect(f.picker().props.disabled).toBe(false);
    const selectModel = f.picker().props.onChange as unknown as (
      selection: { providerId: string; configId: string },
      model: ModelConfig,
    ) => void;
    selectModel(
      { providerId: "provider-1", configId: "text" },
      model("text", "Text model", { input: ["text"], output: ["text"] }),
    );
    (f.saveButton().props.onClick as unknown as () => void)();
    await vi.waitFor(() =>
      expect(f.api.setSubagentModelOverride).toHaveBeenCalledWith({
        enabled: true,
        modelId: "text",
      }),
    );
    expect(f.saveButton().props.disabled).toBe(false);
  });

  it("restores the persisted value when save fails", async () => {
    const f = fixture();
    const load = deferred<{ enabled: boolean; modelId: string | null }>();
    f.api.getSubagentModelOverride.mockReturnValueOnce(load.promise);
    f.render();
    expect(f.saveButton().props.disabled).toBe(true);
    load.resolve({ enabled: false, modelId: null });
    await vi.waitFor(() => expect(f.saveButton().props.disabled).toBe(false));

    (f.toggle().props.onChange as (event: { target: { checked: boolean } }) => void)({
      target: { checked: true },
    });
    const selectModel = f.picker().props.onChange as unknown as (
      selection: { providerId: string; configId: string },
      model: ModelConfig,
    ) => void;
    selectModel(
      { providerId: "provider-1", configId: "text" },
      model("text", "Text model", { input: ["text"], output: ["text"] }),
    );
    f.api.setSubagentModelOverride.mockRejectedValueOnce(new Error("fixture save failed"));
    f.api.getSubagentModelOverride.mockResolvedValueOnce({ enabled: false, modelId: null });
    (f.saveButton().props.onClick as unknown as () => void)();
    await vi.waitFor(() =>
      expect(
        f
          .render()
          .some(
            (node) =>
              node.props.role === "alert" &&
              text(node.props.children).includes("fixture save failed"),
          ),
      ).toBe(true),
    );
    expect(f.picker().props.value).toBeNull();
    expect(f.saveButton().props.disabled).toBe(false);
  });
});
