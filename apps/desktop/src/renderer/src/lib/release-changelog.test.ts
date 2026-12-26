import { describe, expect, it, vi } from "vitest";
import en from "../../../../../../docs/CHANGELOG.en.md?raw";
import zh from "../../../../../../docs/CHANGELOG.md?raw";
import appServicesSource from "../../../main/app-services.ts?raw";
import chatServiceSource from "../../../main/chat/chat-service.ts?raw";
import toolOutcomeEvidenceServiceSource from "../../../main/verification/tool-outcome-evidence-service.ts?raw";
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
      "当前版本：1.4.01 源码实验候选 · 2026-12-10。已生成本地试用安装器、更新 ZIP 和独立 Magpie ZIP，尚未上传或发布 GitHub Release；本版没有发布 SQL，此前的历史 SQL 保持原样且未执行。",
    );
    expect(english.introduction).toBe(
      "Current version: 1.4.01 source and experimental candidate · 2026-12-10. A local-trial installer, update ZIP and standalone Magpie ZIP have been generated, but nothing has been uploaded or published as a GitHub Release. There is no 1.4.01 release SQL; historical SQL remains unchanged and unexecuted.",
    );
    // Keep the complete preview anchored to the checked-in validation text.
    // The desktop checks in these paragraphs can change between internal builds.
    for (const [source, entry, link] of [
      [zh, chinese.entries[0], "验证记录"],
      [en, english.entries[0], "validation record"],
    ] as const) {
      const paragraph = source.split(/^## /m)[1]?.split(/\r?\n\r?\n/)[1] ?? "";
      expect(paragraph).toContain("`write_file`");
      expect(paragraph).toContain(`[${link}](VALIDATION_${APP_VERSION}.md)`);
      expect(entry?.preview).toBe(
        paragraph
          .replace("`write_file`", "writefile")
          .replace(`[${link}](VALIDATION_${APP_VERSION}.md)`, link),
      );
    }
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

  it("matches the wired production path for goal-bound tool outcome evidence", () => {
    const chinese = parseChangelogDocument(zh);
    const english = parseChangelogDocument(en);
    const chinesePreview =
      chinese.entries.find((entry) => entry.version === "1.4.00")?.preview ?? "";
    const englishPreview =
      english.entries.find((entry) => entry.version === "1.4.00")?.preview ?? "";

    expect(chinesePreview).toContain("工具结果证据生产 writer 也已接通");
    expect(englishPreview).toContain("A production writer for goal-bound");
    expect(englishPreview).toContain("tool-outcome evidence is also connected");
    expect(`${chinesePreview}\n${englishPreview}`).not.toMatch(
      /no production writer|without a production writer|没有生产 writer|生产 writer 尚未接通/i,
    );

    expect(appServicesSource).toContain(
      "const toolOutcomeEvidenceService = new ToolOutcomeEvidenceService(",
    );
    expect(appServicesSource).toContain("new SqliteToolOutcomeEvidenceStore(database)");
    expect(appServicesSource).toMatch(/toolOutcomeEvidenceService,\s+executionEvidenceStore,/);
    expect(chatServiceSource).toContain("this.options.toolOutcomeEvidenceService?.produce({");
    expect(toolOutcomeEvidenceServiceSource).toContain("this.store.persist(records);");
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
