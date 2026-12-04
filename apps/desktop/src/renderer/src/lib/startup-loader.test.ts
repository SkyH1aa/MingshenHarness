import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { StartupLoader } from "../components/StartupLoader";
import { StartupStepList } from "../components/StartupStepList";
import { initialStartupProgress } from "./startup-progress";

const preference = vi.hoisted(() => ({ locale: "en" }));
vi.mock("../i18n", () => ({ useLocale: () => preference.locale }));

describe("startup loader presentation", () => {
  it("keeps a single live status and exposes only actual outstanding requests", () => {
    preference.locale = "en";
    const html = renderToStaticMarkup(
      createElement(StartupLoader, { progress: initialStartupProgress() }),
    );
    expect(html.match(/role="status"/g)).toHaveLength(1);
    expect(html).toContain('aria-live="polite" aria-atomic="true"');
    expect(html).toContain('data-startup-progress="0/3"');
    expect(html.match(/data-step-state="active"/g)).toHaveLength(3);
    expect(html).not.toContain(">Loaded</small>");
    expect(html).toContain('data-startup-step-list="" aria-hidden="true"');
  });

  it("renders completed after-text without marking pending or failed work successful", () => {
    const html = renderToStaticMarkup(
      createElement(StartupStepList, {
        steps: [
          {
            id: "done",
            label: "Finished task",
            afterText: "Confirmed complete",
            state: "complete",
          },
          { id: "waiting", label: "Waiting task", afterText: "Not yet complete", state: "pending" },
          { id: "failed", label: "Failed task", afterText: "Not successful", state: "error" },
        ],
      }),
    );
    expect(html).toContain("<small>Confirmed complete</small>");
    expect(html).not.toContain("Not yet complete");
    expect(html).not.toContain("Not successful");
    expect(html).not.toContain('role="status"');
    expect(html).toContain('data-startup-step="waiting" data-step-state="pending"');
    expect(html).toContain('data-startup-step="failed" data-step-state="error"');
  });

  it("localizes the announcement while counting only completed real requests", () => {
    preference.locale = "zh-CN";
    const html = renderToStaticMarkup(
      createElement(StartupLoader, {
        progress: { workspace: "complete", chats: "loading", groups: "error" },
      }),
    );
    expect(html).toContain('data-startup-progress="1/3"');
    expect(html).toContain("本地初始化：3 项中已完成 1 项。");
    expect(html).toContain("正在加载本地数据");
    expect(html.match(/data-step-state="complete"/g)).toHaveLength(1);
  });
});
