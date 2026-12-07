import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { EmptySessionHome, SessionStarterActions, WorkspaceLaunchpad } from "./WorkspaceHome";

vi.mock("../i18n/index", () => ({ tr: (text: string) => text, useLocale: () => "zh-CN" }));
vi.mock("../lib/home-signature-decision", () => ({ shouldShowHomeSignature: () => false }));
vi.mock("./OrbitScene", () => ({ OrbitScene: () => null }));

const session = { id: "one", title: "新会话", workspacePath: "C:\\work\\harness" };

function emptyHome(override: Partial<ComponentProps<typeof EmptySessionHome>> = {}) {
  return renderToStaticMarkup(
    createElement(EmptySessionHome, {
      mode: "code",
      compact: false,
      session,
      model: "Local model",
      sceneEnabled: true,
      disabled: false,
      onStarter: vi.fn(),
      ...override,
    }),
  );
}

function launchpad(override: Partial<ComponentProps<typeof WorkspaceLaunchpad>> = {}) {
  return renderToStaticMarkup(
    createElement(WorkspaceLaunchpad, {
      sceneEnabled: true,
      mode: "code",
      compact: false,
      creating: false,
      locked: false,
      hasModels: false,
      onNew: vi.fn(),
      onModels: vi.fn(),
      ...override,
    }),
  );
}

function starterActions(override: Partial<ComponentProps<typeof SessionStarterActions>> = {}) {
  return renderToStaticMarkup(
    createElement(SessionStarterActions, {
      mode: "code",
      compact: false,
      disabled: false,
      onStarter: vi.fn(),
      ...override,
    }),
  );
}

describe("desktop workspace home", () => {
  it.each(["liangyi", "meizi"] as const)(
    "keeps real %s entry actions semantic and free of Orbit effect children",
    (interfaceStyle) => {
      const html = launchpad({ interfaceStyle });
      expect(html.match(/solid-action-button--interactive/g)).toHaveLength(2);
      expect(html.match(/class="workspace-launch-action"/g)).toBeNull();
      expect(html).not.toContain("data-orbit-action=");
      expect(html).not.toContain("data-video-text=");
      expect(html).toContain("新建会话");
      expect(html).toContain("连接模型供应商");
      const starters = starterActions({ interfaceStyle, disabled: true });
      expect(starters.match(/solid-action-button--interactive/g)).toHaveLength(3);
      expect(starters).not.toContain("data-prism-glass=");
      expect(starters).toMatch(/<fieldset[^>]*disabled/);
    },
  );
  it("opens the scheduler from either desktop home without exposing it in Quick Chat", () => {
    const onOpenScheduler = vi.fn();
    for (const home of [emptyHome, launchpad]) {
      expect(home({ onOpenScheduler })).toContain('data-testid="home-open-scheduler"');
      expect(home({ onOpenScheduler, compact: true })).not.toContain(
        'data-testid="home-open-scheduler"',
      );
    }
    expect(onOpenScheduler).not.toHaveBeenCalled();
  });

  it("offers initial provider setup and switches to management once a model exists", () => {
    expect(launchpad()).toContain("连接模型供应商");
    expect(launchpad({ hasModels: true })).toContain("配置模型");
    expect(launchpad({ creating: true }).match(/<button[^>]*disabled/g)).toHaveLength(2);
  });

  it.each([
    ["code", "分析当前项目"],
    ["work", "起草 Word 文档"],
    ["chat", "梳理问题"],
  ] as const)("uses %s starter actions in the shared layout", (mode, label) => {
    const html = starterActions({ mode, disabled: true });
    expect(html.match(/<button /g)).toHaveLength(3);
    expect(html).toContain(label);
    expect(html).toMatch(/<fieldset[^>]*disabled/);
    expect(html).toContain("conversation-empty__starters workspace-home__starters");
    expect(html).not.toContain("tabindex");
  });

  it("keeps desktop heading separate from actions so their DOM order can follow the composer", () => {
    const html = emptyHome();
    expect(html).toContain("Local model");
    expect(html).not.toContain("<fieldset");
    expect(html.match(/<button /g)).toHaveLength(1);
    expect(html).toContain('data-testid="home-brand-menu-trigger"');
  });

  it.each([
    ["code", false],
    ["work", false],
    ["chat", false],
    ["code", true],
    ["work", true],
    ["chat", true],
  ] as const)("keeps the fixed %s home heading when compact=%s", (mode, compact) => {
    const homes = [
      launchpad({ mode, compact }),
      ...["新会话", "新对话", "", "Design review"].map((title) =>
        emptyHome({ mode, compact, session: { ...session, title } }),
      ),
    ];
    for (const html of homes) {
      const headings = html.match(/<h1\b[^>]*>[\s\S]*?<\/h1>/g) ?? [];
      expect(headings).toHaveLength(1);
      const heading = headings[0] ?? "";
      expect(heading).toContain("从一句目标开始");
      if (!compact) {
        expect(heading).toContain('data-hero-copy-count="11"');
        expect(heading).toContain("workspace-home__title-reserve");
      }
      expect(html).not.toContain("Design review");
    }
  });

  it("keeps custom session names outside the home heading and shows projects only in workspace modes", () => {
    const custom = { ...session, title: "Design review" };
    const html = emptyHome({ session: custom });
    expect(html).toContain(
      '<h1 class="workspace-home__title" title="从一句目标开始" aria-live="off" data-hero-copy-count="11">',
    );
    expect(html).toContain('<span class="visually-hidden">从一句目标开始</span>');
    expect(html).toContain('class="workspace-home__title-typewriter" aria-hidden="true"');
    expect(html).toContain('<span class="workspace-home__title-size">从一句目标开始</span>');
    expect(html).not.toContain(custom.title);
    expect(html).toContain(">harness</bdi>");
    expect(emptyHome({ session: custom, mode: "work" })).toContain(">harness</bdi>");
    expect(emptyHome({ session: custom, mode: "chat" })).not.toContain(session.workspacePath);
  });

  it("keeps both Quick Chat entry states outside the desktop pointer effect", () => {
    const quickStart = launchpad({ mode: "chat", compact: true });
    expect(quickStart.match(/<button /g)).toHaveLength(1);
    expect(quickStart).not.toContain("data-prism-glass");
    const quickHome = emptyHome({ mode: "chat", compact: true });
    expect(quickHome.match(/<button /g)).toHaveLength(3);
    expect(quickHome).toContain("conversation-empty__starters");
    expect(quickHome).not.toContain("workspace-home__starters");
    expect(quickHome).not.toContain("data-prism-glass");
    expect(quickHome).not.toContain("data-video-text");
    expect(quickStart).not.toContain("data-video-text");
  });

  it.each(["code", "work", "chat"] as const)(
    "preserves the real %s title under an initially static decorative video layer",
    (mode) => {
      const html = emptyHome({ mode });
      expect(html).toContain('class="home-video-text"');
      expect(html).toContain('data-video-text-state="static"');
      expect(html).toContain('data-flow-state="paused"');
      expect(html).not.toContain("<video");
      expect(html).not.toContain(".webm");
    },
  );
});
