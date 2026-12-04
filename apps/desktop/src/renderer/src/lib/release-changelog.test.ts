import { describe, expect, it, vi } from "vitest";
import en from "../../../../../../docs/CHANGELOG.en.md?raw";
import zh from "../../../../../../docs/CHANGELOG.md?raw";
import { APP_VERSION } from "../../../shared/release";
import {
  loadChangelogDocuments,
  pairChangelogDocuments,
  parseChangelogDocument,
} from "./release-changelog";

describe("source-backed release changelog", () => {
  it("pairs the repository's actual Chinese and English versions without inventing dates", () => {
    const chinese = parseChangelogDocument(zh);
    const english = parseChangelogDocument(en);
    expect(chinese.entries.map((entry) => entry.version)).toEqual(
      english.entries.map((entry) => entry.version),
    );
    expect(chinese.entries[0]?.version).toBe(APP_VERSION);
    expect(english.entries[0]?.version).toBe(APP_VERSION);
    expect(chinese.introduction).toBe(
      "发布版本：1.3.91 · 发布文档：2026-12-04。安装包、更新 ZIP 与 Magpie 插件使用同一版本；公开下载以 Releases 实际上传的附件为准。",
    );
    expect(english.introduction).toBe(
      "Release version: 1.3.91 · Release documentation: 2026-12-04. The installer, update ZIP and Magpie connector share this version; public downloads are limited to assets actually uploaded to Releases.",
    );
    expect(chinese.entries[0]?.preview).toBe(
      "本版更新工作台、审查、协作运行时与双主题体验。实际检查结果、环境条件及尚未验证的安装路径见验证记录；源码检查和本地打包不代替 Windows 安装、升级与卸载验收。",
    );
    expect(english.entries[0]?.preview).toBe(
      "This release updates the workbench, review, collaboration runtime and both interface styles. See the validation record for actual checks, conditions and unverified installation paths. Source checks and local packaging do not replace Windows install, upgrade and uninstall acceptance.",
    );
    const paired = pairChangelogDocuments({ "zh-CN": zh, en });
    expect(paired.introductions).toEqual({
      "zh-CN": chinese.introduction,
      en: english.introduction,
    });
    expect(paired.entries).toHaveLength(chinese.entries.length);
    expect(paired.entries.length).toBeGreaterThan(15);
    for (const entry of paired.entries) {
      expect(entry.translations["zh-CN"]?.markdown).toBeTruthy();
      expect(entry.translations.en?.markdown).toBeTruthy();
      expect(entry).not.toHaveProperty("date");
      expect(entry).not.toHaveProperty("published");
    }
    expect(
      paired.entries.find((entry) => entry.version === "1.3.81")?.translations["zh-CN"]?.markdown,
    ).toContain("1.3.8_2");
  });

  it("preserves Markdown, legacy order and fenced headings", () => {
    const source =
      "# Product\n\nSource notice.\n\n## 1.3.90 · New\n\n- **Actual** change\n\n```md\n## 99.0.0\n```\n\n### Details\n\nA real paragraph.\n\n## 1.3.9\n\n- Previous change\n";
    const document = parseChangelogDocument(source);
    expect(document.introduction).toBe("Source notice.");
    expect(document.entries.map((entry) => entry.version)).toEqual(["1.3.90", "1.3.9"]);
    expect(document.entries[0]).toMatchObject({
      title: "New",
      preview: "Actual change",
      itemCount: 1,
    });
    expect(document.entries[0]?.markdown).toContain("```md\n## 99.0.0\n```");
    expect(document.entries[0]?.markdown).toContain("### Details");
  });

  it("does not substitute one translation for another or silently merge duplicate versions", () => {
    const paired = pairChangelogDocuments({
      "zh-CN": "## 1.3.91\n\n- 中文\n",
      en: "## 1.3.90\n\n- English\n",
    });
    expect(paired.entries[0]?.translations.en).toBeUndefined();
    expect(paired.entries[1]?.translations["zh-CN"]).toBeUndefined();
    expect(() => parseChangelogDocument("## 1.3.91\n\n- one\n\n## 1.3.91\n\n- two")).toThrow(
      "Duplicate",
    );
  });

  it("retains the existing document while loading only the missing translation", async () => {
    const read = vi.fn(async () => "## 1.3.91\n\n- English");
    const result = await loadChangelogDocuments(read, {
      locale: "zh-CN",
      text: "## 1.3.91\n\n- 中文",
    });
    expect(read).toHaveBeenCalledExactlyOnceWith("en");
    expect(result.documents["zh-CN"]).toContain("中文");
    expect(result.documents.en).toContain("English");
    expect(result.errors).toEqual({});
  });

  it("reports partial and complete read failures without replacing content with success", async () => {
    const partial = await loadChangelogDocuments(async (locale) => {
      if (locale === "en") throw new Error("missing English file");
      return "## 1.3.91\n\n- 实际内容";
    });
    expect(partial.documents["zh-CN"]).toContain("实际内容");
    expect(partial.documents.en).toBeUndefined();
    expect(partial.errors.en).toBe("missing English file");
    const failed = await loadChangelogDocuments(async () => "# Empty document");
    expect(failed.documents).toEqual({});
    expect(Object.keys(failed.errors)).toHaveLength(2);
  });
});
