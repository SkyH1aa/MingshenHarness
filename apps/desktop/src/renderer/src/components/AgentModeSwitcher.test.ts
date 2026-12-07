import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMode } from "../../../shared/domain";
import { AgentModeSwitcher } from "./AgentModeSwitcher";

const { locale } = vi.hoisted(() => ({ locale: { value: "en" } }));
vi.mock("../i18n", () => ({ useLocale: () => locale.value }));

type Element = ReactElement<Record<string, unknown>>;
function elements(value: unknown): Element[] {
  if (Array.isArray(value)) return value.flatMap(elements);
  if (!value || typeof value !== "object" || !("props" in value)) return [];
  const node = value as Element;
  return [node, ...elements(node.props.children)];
}

function switcher(overrides: Partial<Parameters<typeof AgentModeSwitcher>[0]> = {}) {
  const onChange = vi.fn();
  const tree = AgentModeSwitcher({ value: "code", onChange, ...overrides });
  const buttons = elements(tree).filter((node) => node.type === "button");
  return { tree, buttons, onChange, markup: renderToStaticMarkup(tree) };
}

beforeEach(() => {
  locale.value = "en";
});

describe("agent mode GooeyNav", () => {
  it.each([
    ["code", 0],
    ["work", 1],
    ["chat", 2],
  ] as const)("moves one shared capsule to the controlled %s slot", (value, index) => {
    const { tree, buttons, markup } = switcher({ value });
    expect(tree.props["data-gooey-active"]).toBe(value);
    expect(tree.props.style).toEqual({ "--agent-gooey-index": index });
    expect(buttons).toHaveLength(3);
    expect(buttons.filter((node) => node.props["aria-pressed"])).toHaveLength(1);
    expect(buttons.find((node) => node.props["aria-pressed"])?.props["data-agent-mode"]).toBe(
      value,
    );
    expect(markup.match(/class="agent-mode-switcher__effect"/g)).toHaveLength(1);
    expect(markup).toContain('data-gooey-nav="react-bits"');
    expect(markup.match(/class="agent-mode-switcher__particle"/g)).toHaveLength(10);
    expect(markup).toContain("feGaussianBlur");
    expect(markup).not.toContain("face-alt");
  });

  it("keeps native keyboard buttons and existing selected/no-op callback behavior", () => {
    const { buttons, onChange } = switcher();
    expect(buttons.map((node) => node.props["data-testid"])).toEqual([
      "agent-mode-code",
      "agent-mode-work",
      "agent-mode-chat",
    ]);
    for (const button of buttons) {
      expect(button.props.type).toBe("button");
      expect(button.props.tabIndex).toBeUndefined();
      expect(button.props.onKeyDown).toBeUndefined();
      expect(button.props.disabled).toBe(false);
      (button.props.onClick as () => void)();
    }
    expect(onChange.mock.calls).toEqual([["work"], ["chat"]]);
  });

  it("reopens the current agent's conversation from another work surface", () => {
    const onReselect = vi.fn();
    const { buttons, onChange } = switcher({ onReselect });
    const selected = buttons.find((button) => button.props["aria-pressed"]);
    expect.assert(selected);
    (selected.props.onClick as () => void)();
    expect(onReselect).toHaveBeenCalledOnce();
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([{ managingSessions: true }, { running: true, managingSessions: true }])(
    "retains conversation-management locks when %o",
    (locks) => {
      const { buttons, onChange } = switcher({ value: "work", ...locks });
      expect(buttons.map((node) => node.props.disabled)).toEqual([true, false, true]);
      for (const button of buttons) (button.props.onClick as () => void)();
      expect(onChange).not.toHaveBeenCalled();
      expect(String(buttons[0]?.props.title)).toContain("conversation management");
    },
  );

  it.each([
    ["en", "Agent mode", "Code", "Work", "Chat"],
    ["zh", "Agent 模式", "CodeAgent", "WorkAgent", "ChatAgent"],
  ])(
    "keeps %s labels with one accessible name and a decorative visual face",
    (language, label, ...names) => {
      locale.value = language;
      const { tree, buttons } = switcher();
      expect(tree.props["aria-label"]).toBe(label);
      expect(buttons.map((button) => button.props["aria-label"])).toEqual([
        "CodeAgent",
        "WorkAgent",
        "ChatAgent",
      ]);
      buttons.forEach((button, index) => {
        const faces = elements(button).filter((node) =>
          ["agent-mode-switcher__face", "agent-mode-switcher__face-alt"].includes(
            String(node.props.className),
          ),
        );
        expect(faces).toHaveLength(1);
        expect(faces.every((face) => face.props["aria-hidden"] === "true")).toBe(true);
        expect(renderToStaticMarkup(button)).toContain(names[index] as string);
      });
    },
  );

  it("keeps every destination enabled during a background task", () => {
    const values: AgentMode[] = ["code", "work", "chat"];
    for (const value of values) {
      const { buttons, onChange } = switcher({ value, running: true });
      expect(buttons.every((button) => button.props.disabled === false)).toBe(true);
      for (const button of buttons) (button.props.onClick as () => void)();
      expect(onChange.mock.calls.flat()).toEqual(values.filter((mode) => mode !== value));
      expect(
        buttons.some((button) => String(button.props.title).includes("Stop the current task")),
      ).toBe(false);
    }
  });
});
