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
      "当前版本：1.4.00 实验候选 · 2026-12-06。本轮只交付源码实验候选；不生成或发布安装器、更新 ZIP、独立 Magpie 插件 ZIP 或发布 SQL。",
    );
    expect(english.introduction).toBe(
      "Current version: 1.4.00 experimental candidate · 2026-12-06. This round delivers source only and does not generate or publish an installer, update ZIP, standalone Magpie connector ZIP or release SQL.",
    );
    expect(chinese.entries[0]?.preview).toBe(
      "本版在源码中接通目标、验收标准、证据关联、完成判定、持久验证运行与崩溃恢复设置页的界面、IPC 和服务链路，并同步 schema 13 与随包接口身份；目标绑定运行的 commandexit／testresult 工具结果证据生产 writer 也已接通。该接线仍需通过根目录实验入口完成真实事件流、桌面故障注入和性能验收，当前不宣布正式发布。",
    );
    expect(english.entries[0]?.preview).toBe(
      "This version connects the source path for goals, acceptance criteria, evidence links, completion decisions, durable verification and crash-recoverable settlement through the Settings interface, IPC and services, alongside schema 13 and matching bundled identities. A production writer for goal-bound commandexit / testresult tool-outcome evidence is also connected. Real-event-flow, desktop fault-injection and performance acceptance through the root experimental launcher remain required; this is not declared a GA release.",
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

  it("matches the wired production path for goal-bound tool outcome evidence", () => {
    const chinesePreview = parseChangelogDocument(zh).entries[0]?.preview ?? "";
    const englishPreview = parseChangelogDocument(en).entries[0]?.preview ?? "";

    expect(chinesePreview).toContain("工具结果证据生产 writer 也已接通");
    expect(englishPreview).toContain(
      "A production writer for goal-bound commandexit / testresult tool-outcome evidence is also connected.",
    );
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
