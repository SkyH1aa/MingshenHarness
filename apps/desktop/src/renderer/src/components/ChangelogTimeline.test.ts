import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { APP_VERSION } from "../../../shared/release";
import { ChangelogButton, ChangelogTimeline } from "./ChangelogTimeline";
import shell from "./DesktopShell.tsx?raw";
import about from "./SettingsDrawer.tsx?raw";

vi.mock("../i18n", () => ({ useLocale: () => "zh-CN" }));
vi.mock("./MarkdownLite", () => ({
  MarkdownLite: ({ text }: { text: string }) =>
    createElement("div", { className: "markdown" }, text),
}));

const documents = {
  "zh-CN": `# 更新日志\n\n正式发布未签收。\n\n## ${APP_VERSION} · 团队调度\n\n- 跨会话任务面板\n\n## 1.3.91 · 实际改进\n\n- 中文真实内容\n\n## 1.3.90\n\n- 保留历史\n`,
  en: `# Changelog\n\nFormal release acceptance is pending.\n\n## ${APP_VERSION} · Team scheduling\n\n- Cross-session task panel\n\n## 1.3.91 · Actual improvements\n\n- Actual English content\n\n## 1.3.90\n\n- Preserved history\n`,
};

describe("changelog timeline product surface", () => {
  it.each(["zh-CN", "en"] as const)("renders true records and source status in %s", (locale) => {
    const html = renderToStaticMarkup(createElement(ChangelogTimeline, { documents, locale }));
    expect(html).toContain('data-testid="app-changelog"');
    expect(html).toContain('data-testid="changelog-search"');
    expect(html).toContain('data-changelog-version="1.3.90"');
    expect(html).toContain(`data-changelog-entry="${APP_VERSION}" data-changelog-current="true"`);
    expect(html).not.toContain('data-changelog-entry="1.3.91" data-changelog-current="true"');
    expect(html).toContain('data-changelog-expand="1.3.91"');
    expect(html).toContain(locale === "en" ? "Current source" : "当前源码");
    expect(html).toContain(locale === "en" ? "Actual English content" : "中文真实内容");
    expect(html).toContain(
      locale === "en" ? "Formal release acceptance is pending" : "正式发布未签收",
    );
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain("2026-");
    expect(html).not.toContain('class="release-changelog__full"');
  });

  it("exposes a real About button and delegates to the shared open callback", () => {
    const onOpen = vi.fn();
    const button = ChangelogButton({ onOpen });
    expect(button.props["data-testid"]).toBe("about-changelog");
    button.props.onClick();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("keeps available records and an actionable partial-error state", () => {
    const html = renderToStaticMarkup(
      createElement(ChangelogTimeline, {
        documents: { "zh-CN": documents["zh-CN"] },
        locale: "zh-CN",
        errors: { en: "missing translation" },
        onRetry: vi.fn(),
      }),
    );
    expect(html).toContain("中文真实内容");
    expect(html).toContain('role="alert"');
    expect(html).toContain("missing translation");
    expect(html).toContain("重新加载");
  });

  it("distinguishes loading from no records and exposes a return action when embedded", () => {
    const loading = renderToStaticMarkup(
      createElement(ChangelogTimeline, { documents: {}, locale: "en", loading: true }),
    );
    expect(loading).toContain("Reading local changelog");
    expect(loading).not.toContain("No readable changelog records");
    const empty = renderToStaticMarkup(
      createElement(ChangelogTimeline, { documents: {}, locale: "en", onBack: vi.fn() }),
    );
    expect(empty).toContain("No readable changelog records");
    expect(empty).toContain('title="Back"');
  });

  it("connects About and the existing document viewer without a new top-level route", () => {
    expect(about).toContain("<ChangelogButton />");
    expect(shell).toContain("<ChangelogView source={{ locale, text: content }} />");
    expect(shell).toContain('window.addEventListener("mingshen:document", open)');
  });
});
