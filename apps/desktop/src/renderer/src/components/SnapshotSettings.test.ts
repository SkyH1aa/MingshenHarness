import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SnapshotView } from "../../../shared/domain";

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
        left.every((value, index) => Object.is(value, right[index])),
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
    useMemo<T>(factory: () => T, deps: readonly unknown[]) {
      const index = cursor++;
      const previous = slots[index] as { value: T; deps: readonly unknown[] } | undefined;
      if (!previous || !unchanged(previous.deps, deps)) slots[index] = { value: factory(), deps };
      return (slots[index] as { value: T }).value;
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

const dialogs = vi.hoisted(() => ({ confirm: vi.fn() }));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: hooks.useState,
  useRef: hooks.useRef,
  useMemo: hooks.useMemo,
  useCallback: hooks.useCallback,
  useEffect: hooks.useEffect,
}));
vi.mock("../i18n/index", () => ({
  tr: (text: string, values: unknown[] = []) =>
    text.replace(/\{(\d+)\}/g, (_match, index: string) => String(values[Number(index)] ?? "")),
  getLocale: () => "zh-CN",
  useLocale: () => "zh-CN",
}));
vi.mock("./DialogProvider", () => ({ useDialog: () => dialogs }));

import { SnapshotSettings } from "./SnapshotSettings";

const WORKSPACE_A = "C:\\fixture\\first";
const WORKSPACE_B = "C:\\fixture\\second";

function snapshot(id: string, workspacePath = WORKSPACE_A): SnapshotView {
  return {
    id,
    sessionId: `session-${id}`,
    runId: id,
    workspacePath,
    fileCount: 2,
    createdAt: "2026-11-30T00:00:00.000Z",
  };
}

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

function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).join("");
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (!value || typeof value !== "object" || !("props" in value)) return "";
  return text((value as Element).props.children);
}

function fixture() {
  const api = {
    listSnapshotWorkspaces: vi.fn(async () => [
      { workspacePath: WORKSPACE_A, snapshotCount: 1 },
      { workspacePath: WORKSPACE_B, snapshotCount: 1 },
    ]),
    listWorkspaceSnapshots: vi.fn(async (workspacePath: string) => [
      snapshot(workspacePath === WORKSPACE_A ? "arun0001" : "brun0001", workspacePath),
    ]),
    getSnapshotRetention: vi.fn(async () => ({ retentionDays: null as number | null })),
    setSnapshotRetention: vi.fn(async (settings: { retentionDays: number | null }) => settings),
    getSnapshotPreferences: vi.fn(async () => ({ autoCreate: true })),
    setSnapshotPreferences: vi.fn(async (settings: { autoCreate: boolean }) => settings),
    deleteSnapshot: vi.fn(async (_id: string, _workspacePath: string) => {}),
    restoreSnapshot: vi.fn(async (_id: string, _workspacePath: string) => ({
      restored: 2,
      removed: 0,
      safetySnapshotId: "safety01",
    })),
  };
  vi.stubGlobal("window", { mingshen: api });
  const render = () => elements(hooks.render(() => SnapshotSettings()));
  const control = (label: string) => {
    const node = render().find((element) => element.props["aria-label"] === label);
    if (!node) throw new Error(`Missing control: ${label}`);
    return node;
  };
  const change = (label: string, value: string) => {
    const node = control(label);
    expect(node.props.disabled).not.toBe(true);
    (node.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value },
    });
  };
  const button = (label: string) => {
    const node = render().find(
      (element) =>
        element.type === "button" &&
        (element.props["aria-label"] === label || text(element.props.children).includes(label)),
    );
    if (!node) throw new Error(`Missing button: ${label}`);
    return node;
  };
  const click = (label: string) => {
    const node = button(label);
    expect(node.props.disabled).not.toBe(true);
    (node.props.onClick as () => void)();
  };
  return { api, render, control, change, button, click };
}

beforeEach(() => {
  hooks.reset();
  dialogs.confirm.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("snapshot settings", () => {
  it("saves automatic capture independently and retains the old choice on failure", async () => {
    const f = fixture();
    f.render();
    await vi.waitFor(() => expect(f.control("自动创建完整工作区快照").props.disabled).toBe(false));
    expect(f.control("自动创建完整工作区快照").props.checked).toBe(true);
    const toggle = (checked: boolean) =>
      (
        f.control("自动创建完整工作区快照").props.onChange as (e: {
          target: { checked: boolean };
        }) => void
      )({ target: { checked } });
    toggle(false);
    await vi.waitFor(() => expect(f.control("自动创建完整工作区快照").props.checked).toBe(false));
    expect(f.api.setSnapshotPreferences).toHaveBeenCalledWith({ autoCreate: false });
    expect(f.api.setSnapshotRetention).not.toHaveBeenCalled();
    f.api.setSnapshotPreferences.mockRejectedValueOnce(new Error("fixture save failed"));
    toggle(true);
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
    expect(f.control("自动创建完整工作区快照").props.checked).toBe(false);
    expect(f.control("自动创建完整工作区快照").props.disabled).toBe(false);
  });

  it("prevents duplicate saves while an automatic capture change is in flight", async () => {
    const f = fixture();
    const pending = deferred<{ autoCreate: boolean }>();
    f.api.setSnapshotPreferences.mockReturnValueOnce(pending.promise);
    f.render();
    await vi.waitFor(() => expect(f.control("自动创建完整工作区快照").props.disabled).toBe(false));
    const handler = f.control("自动创建完整工作区快照").props.onChange as (e: {
      target: { checked: boolean };
    }) => void;
    handler({ target: { checked: false } });
    handler({ target: { checked: false } });
    expect(f.api.setSnapshotPreferences).toHaveBeenCalledOnce();
    expect(f.control("自动创建完整工作区快照").props.disabled).toBe(true);
    pending.resolve({ autoCreate: false });
    await vi.waitFor(() => expect(f.control("自动创建完整工作区快照").props.disabled).toBe(false));
  });

  it("keeps the selected workspace when an older list response arrives late", async () => {
    const f = fixture();
    const old = deferred<SnapshotView[]>();
    f.api.listWorkspaceSnapshots.mockImplementation((workspacePath) =>
      workspacePath === WORKSPACE_A
        ? old.promise
        : Promise.resolve([snapshot("brun0001", WORKSPACE_B)]),
    );
    f.render();
    await vi.waitFor(() => {
      f.render();
      expect(f.api.listWorkspaceSnapshots).toHaveBeenCalledWith(WORKSPACE_A);
    });
    f.change("快照工作目录", WORKSPACE_B);
    await vi.waitFor(() => {
      f.render();
      expect(f.api.listWorkspaceSnapshots).toHaveBeenCalledWith(WORKSPACE_B);
      expect(f.render().some((node) => text(node.props.children).includes("brun0001"))).toBe(true);
    });
    old.resolve([snapshot("arun0001")]);
    await old.promise;
    await new Promise((done) => setTimeout(done, 0));
    expect(f.control("快照工作目录").props.value).toBe(WORKSPACE_B);
    expect(f.render().some((node) => text(node.props.children).includes("brun0001"))).toBe(true);
    expect(f.render().some((node) => text(node.props.children).includes("arun0001"))).toBe(false);
  });

  it("does not delete when canceled and keeps the snapshot when deletion fails", async () => {
    const f = fixture();
    f.render();
    await vi.waitFor(() => expect(f.button("删除快照")).toBeTruthy());
    dialogs.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    f.click("删除快照");
    await vi.waitFor(() => expect(dialogs.confirm).toHaveBeenCalledTimes(1));
    await new Promise((done) => setTimeout(done, 0));
    expect(f.api.deleteSnapshot).not.toHaveBeenCalled();
    f.api.deleteSnapshot.mockRejectedValueOnce(new Error("fixture deletion failed"));
    f.click("删除快照");
    await vi.waitFor(() =>
      expect(f.api.deleteSnapshot).toHaveBeenCalledWith("arun0001", WORKSPACE_A),
    );
    await vi.waitFor(() =>
      expect(f.render().some((node) => node.props.role === "alert")).toBe(true),
    );
    expect(f.button("删除快照")).toBeTruthy();
  });

  it("deletes using the selected workspace even when the snapshot path differs in case", async () => {
    const f = fixture();
    f.api.listWorkspaceSnapshots.mockResolvedValue([
      snapshot("arun0001", WORKSPACE_A.toUpperCase()),
    ]);
    dialogs.confirm.mockResolvedValue(true);
    f.render();
    await vi.waitFor(() => expect(f.button("删除快照")).toBeTruthy());
    expect(f.control("快照工作目录").props.value).toBe(WORKSPACE_A);
    f.click("删除快照");
    await vi.waitFor(() =>
      expect(f.api.deleteSnapshot).toHaveBeenCalledWith("arun0001", WORKSPACE_A),
    );
    await vi.waitFor(() => expect(f.button("删除快照").props.disabled).toBe(false));
    expect(f.api.listWorkspaceSnapshots).toHaveBeenLastCalledWith(WORKSPACE_A);
  });

  it("confirms a retention change before saving and preserves input on failure", async () => {
    const f = fixture();
    f.render();
    await vi.waitFor(() => expect(f.control("快照保留方式").props.value).toBe("forever"));
    f.change("快照保留方式", "days");
    f.change("快照保留天数", "30");
    dialogs.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    f.click("保存保留设置");
    await vi.waitFor(() => expect(dialogs.confirm).toHaveBeenCalledTimes(1));
    await new Promise((done) => setTimeout(done, 0));
    expect(f.api.setSnapshotRetention).not.toHaveBeenCalled();
    f.api.setSnapshotRetention.mockRejectedValueOnce(new Error("fixture retention failed"));
    f.click("保存保留设置");
    await vi.waitFor(() =>
      expect(f.api.setSnapshotRetention).toHaveBeenCalledWith({ retentionDays: 30 }),
    );
    await vi.waitFor(() =>
      expect(f.render().some((node) => node.props.role === "alert")).toBe(true),
    );
    expect(f.control("快照保留方式").props.value).toBe("days");
    expect(String(f.control("快照保留天数").props.value)).toBe("30");
  });

  it("explains that retention is global and the list can be refreshed after cleanup", async () => {
    const f = fixture();
    f.render();
    await vi.waitFor(() => expect(f.control("快照保留方式").props.value).toBe("forever"));
    expect(
      f.render().some((node) => text(node.props.children).includes("保留设置适用于所有工作目录")),
    ).toBe(true);
    f.change("快照保留方式", "days");
    f.change("快照保留天数", "30");
    dialogs.confirm.mockResolvedValueOnce(true);
    f.click("保存保留设置");
    await vi.waitFor(() =>
      expect(f.api.setSnapshotRetention).toHaveBeenCalledWith({ retentionDays: 30 }),
    );
    await vi.waitFor(() =>
      expect(
        f.render().some((node) => text(node.props.children).includes("清理完成后可刷新快照列表")),
      ).toBe(true),
    );
  });

  it("rejects invalid retention days before confirming or saving", async () => {
    const f = fixture();
    f.render();
    await vi.waitFor(() => expect(f.control("快照保留方式").props.disabled).not.toBe(true));
    f.change("快照保留方式", "days");
    for (const value of ["", "0", "3651", "1.5"]) {
      f.change("快照保留天数", value);
      f.click("保存保留设置");
      expect(f.render().some((node) => node.props.role === "alert")).toBe(true);
    }
    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(f.api.setSnapshotRetention).not.toHaveBeenCalled();
  });

  it("saves permanent retention without enabling cleanup", async () => {
    const f = fixture();
    f.api.getSnapshotRetention.mockResolvedValueOnce({ retentionDays: 45 });
    f.render();
    await vi.waitFor(() => expect(f.control("快照保留方式").props.value).toBe("days"));
    f.change("快照保留方式", "forever");
    f.click("保存保留设置");
    await vi.waitFor(() =>
      expect(f.api.setSnapshotRetention).toHaveBeenCalledWith({ retentionDays: null }),
    );
    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(f.control("快照保留方式").props.value).toBe("forever");
  });

  it("does not restore a snapshot when confirmation is canceled", async () => {
    const f = fixture();
    const decision = deferred<boolean>();
    dialogs.confirm.mockReturnValueOnce(decision.promise);
    f.render();
    await vi.waitFor(() => expect(f.button("恢复")).toBeTruthy());
    f.click("恢复");
    await vi.waitFor(() => expect(dialogs.confirm).toHaveBeenCalledTimes(1));
    expect(f.control("快照工作目录").props.disabled).toBe(true);
    decision.resolve(false);
    await decision.promise;
    await new Promise((done) => setTimeout(done, 0));
    expect(f.api.restoreSnapshot).not.toHaveBeenCalled();
    expect(f.control("快照工作目录").props.disabled).toBe(false);
  });

  it("can undo a restore using the safety snapshot returned by the host", async () => {
    const f = fixture();
    f.api.listWorkspaceSnapshots
      .mockResolvedValueOnce([snapshot("arun0001")])
      .mockResolvedValue([snapshot("arun0001"), snapshot("safety01")]);
    dialogs.confirm.mockResolvedValue(true);
    f.render();
    await vi.waitFor(() => expect(f.button("恢复")).toBeTruthy());
    f.click("恢复");
    await vi.waitFor(() =>
      expect(f.api.restoreSnapshot).toHaveBeenCalledWith("arun0001", WORKSPACE_A),
    );
    await vi.waitFor(() => expect(f.button("撤销本次恢复")).toBeTruthy());
    f.click("撤销本次恢复");
    await vi.waitFor(() =>
      expect(f.api.restoreSnapshot).toHaveBeenCalledWith("safety01", WORKSPACE_A),
    );
  });

  it("restores and offers undo using the selected workspace when the snapshot path differs in case", async () => {
    const f = fixture();
    f.api.listWorkspaceSnapshots.mockResolvedValue([
      snapshot("arun0001", WORKSPACE_A.toUpperCase()),
    ]);
    dialogs.confirm.mockResolvedValue(true);
    f.render();
    await vi.waitFor(() => expect(f.button("恢复")).toBeTruthy());
    expect(f.control("快照工作目录").props.value).toBe(WORKSPACE_A);
    f.click("恢复");
    await vi.waitFor(() =>
      expect(f.api.restoreSnapshot).toHaveBeenCalledWith("arun0001", WORKSPACE_A),
    );
    await vi.waitFor(() => expect(f.button("撤销本次恢复").props.disabled).toBe(false));
    expect(f.api.listWorkspaceSnapshots).toHaveBeenLastCalledWith(WORKSPACE_A);
    f.click("撤销本次恢复");
    await vi.waitFor(() =>
      expect(f.api.restoreSnapshot).toHaveBeenCalledWith("safety01", WORKSPACE_A),
    );
  });
});
