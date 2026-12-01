import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  HISTORY_IMPORT_BYTE_BUDGET,
  HISTORY_IMPORT_SOURCES,
  type HistoryCandidateView,
  type HistoryImportProgress,
  type HistoryImportResult,
} from "../../../shared/history-import";
import {
  bulkSelectableHistoryCandidates,
  formatHistoryBytes,
  HISTORY_SOURCE_NAMES,
  HistoryImportProgressView,
  historyErrorText,
  historyImportProgressValue,
  historyImportResultText,
  historyScanExpired,
  historyScanInput,
  historySelectionAfterImport,
  historyWarningText,
  initialHistorySelection,
  isCurrentHistoryImportProgress,
  isHistoryScanCancelled,
  isPartialHistoryImport,
  matchingHistoryCandidates,
  selectedHistoryCandidateIds,
  selectedHistoryReviewCount,
  updateHistorySelection,
} from "./HistoryImport";

vi.mock("../i18n", () => ({
  useLocale: () => "zh-CN",
  getLocale: () => "zh-CN",
  tr: (value: string) => value,
}));

const candidate = (overrides: Partial<HistoryCandidateView> = {}): HistoryCandidateView => ({
  id: "one",
  source: "codex",
  title: "Plan release",
  workspacePath: "C:/work/project-a",
  createdAt: null,
  updatedAt: null,
  messageCount: 2,
  excerpt: "Review packaging",
  alreadyImported: false,
  warnings: [],
  ...overrides,
});

describe("history import selection", () => {
  const candidates: [HistoryCandidateView, HistoryCandidateView, HistoryCandidateView] = [
    candidate(),
    candidate({ id: "two", source: "zcode", title: "Write guide", workspacePath: null }),
    candidate({ id: "three", alreadyImported: true, title: "Imported history" }),
  ];

  it("provides a display name for every supported source", () => {
    expect(Object.keys(HISTORY_SOURCE_NAMES).sort()).toEqual([...HISTORY_IMPORT_SOURCES].sort());
    expect(HISTORY_SOURCE_NAMES).toMatchObject({
      commandcode: "CommandCode",
      deepseek_harness: "DeepSeek Harness",
      opencode: "OpenCode",
      qoder: "Qoder",
    });
  });

  it("limits a single-source rescan to that source and its own custom path", () => {
    const sources = ["codex", "qoder"] as const;
    const paths = { codex: "C:/history/codex", qoder: "C:/history/qoder" };
    expect(historyScanInput([...sources], paths, "qoder")).toEqual({
      sources: ["qoder"],
      customPaths: [{ source: "qoder", path: "C:/history/qoder" }],
    });
    expect(historyScanInput([...sources], paths)).toEqual({
      sources: ["codex", "qoder"],
      customPaths: [
        { source: "codex", path: "C:/history/codex" },
        { source: "qoder", path: "C:/history/qoder" },
      ],
    });
    expect(historyScanInput([...sources], paths, "workbuddy")).toEqual({
      sources: [],
      customPaths: [],
    });
    expect(historyScanInput([...sources], { codex: paths.codex }, "qoder")).toEqual({
      sources: ["qoder"],
      customPaths: [],
    });
    expect(paths).toEqual({ codex: "C:/history/codex", qoder: "C:/history/qoder" });
  });

  it("selects all new histories and excludes already imported histories", () => {
    expect([...initialHistorySelection(candidates)]).toEqual(["one", "two"]);
    expect(selectedHistoryCandidateIds(candidates, new Set(["one", "three", "unknown"]))).toEqual([
      "one",
    ]);
  });

  it("requires individual selection of incomplete history and counts it for confirmation", () => {
    const complete = candidate({ id: "complete" });
    const incomplete = candidate({ id: "incomplete", requiresReview: true });
    const imported = candidate({ id: "imported", requiresReview: true, alreadyImported: true });
    const all = [complete, incomplete, imported];
    expect([...initialHistorySelection(all)]).toEqual(["complete"]);
    expect(bulkSelectableHistoryCandidates(all)).toEqual([complete]);
    expect(bulkSelectableHistoryCandidates(all, true)).toEqual([complete, incomplete]);
    expect([
      ...updateHistorySelection(new Set(), bulkSelectableHistoryCandidates(all, true), true),
    ]).toEqual(["complete", "incomplete"]);
    const selected = updateHistorySelection(new Set(["complete"]), [incomplete], true);
    expect(selectedHistoryCandidateIds(all, selected)).toEqual(["complete", "incomplete"]);
    expect(selectedHistoryReviewCount(all, new Set([...selected, "imported", "unknown"]))).toBe(1);
    expect(selectedHistoryReviewCount(all, new Set(["complete"]))).toBe(0);
  });

  it("filters across title, project and excerpt and combines source and project filters", () => {
    expect(matchingHistoryCandidates(candidates, "PLAN PROJECT-A packaging", "codex", "")).toEqual([
      candidates[0],
    ]);
    expect(matchingHistoryCandidates(candidates, "guide", "zcode", "__none__")).toEqual([
      candidates[1],
    ]);
    expect(matchingHistoryCandidates(candidates, "guide", "codex", "")).toEqual([]);
    expect(matchingHistoryCandidates(candidates, "", "", "c:/work/project-a")).toEqual([
      candidates[0],
      candidates[2],
    ]);
  });

  it("filters the same project across sources despite path case and separators", () => {
    const sameProject = [
      candidate({ id: "codex", source: "codex", workspacePath: "C:\\Work\\App\\" }),
      candidate({ id: "opencode", source: "opencode", workspacePath: "c:/work/app" }),
      candidate({ id: "other", source: "qoder", workspacePath: "C:\\Work\\Other" }),
    ];
    expect(matchingHistoryCandidates(sameProject, "", "", "c:/work/app")).toEqual([
      sameProject[0],
      sameProject[1],
    ]);
    expect(matchingHistoryCandidates(sameProject, "", "opencode", "c:/work/app")).toEqual([
      sameProject[1],
    ]);
  });

  it("updates only matching eligible rows and preserves hidden selections", () => {
    const selected = new Set(["one", "two"]);
    const next = updateHistorySelection(selected, [candidates[0], candidates[2]], false);
    expect([...next]).toEqual(["two"]);
    expect([...updateHistorySelection(next, [candidates[0], candidates[2]], true)]).toEqual([
      "two",
      "one",
    ]);
    expect([...selected]).toEqual(["one", "two"]);
  });

  it("rejects invalid and expired scan timestamps", () => {
    const now = Date.parse("2026-11-28T00:00:00Z");
    expect(historyScanExpired("2026-11-28T00:00:01Z", now)).toBe(false);
    expect(historyScanExpired("2026-11-28T00:00:00Z", now)).toBe(true);
    expect(historyScanExpired("invalid", now)).toBe(true);
  });

  it("localizes common source notices and import errors without hiding unknown details", () => {
    expect(historyWarningText("来源会话已归档。", true)).toBe(
      "The source conversation is archived.",
    );
    expect(historyWarningText("会话超过 100 条消息，后续消息未导入。", true)).toContain(
      "100 messages",
    );
    expect(
      historyWarningText(
        "CommandCode v2 历史未记录可靠的工作目录，已留空；请在导入后手动核对。",
        true,
      ),
    ).toContain("does not record a reliable working directory");
    expect(historyWarningText("部分旧版历史记录格式不受支持，未导入。", true)).toContain(
      "legacy history records",
    );
    expect(historyWarningText("部分旧版工具记录格式不受支持，未导入。", true)).toContain(
      "legacy tool records",
    );
    expect(
      historyWarningText(
        "独立文件无法验证归档状态、是否存在更新版本或是否已迁入 SQLite 后端。",
        true,
      ),
    ).toContain("SQLite backend");
    expect(
      historyWarningText("Qoder 历史的删除及归档状态无法完整验证，请在导入前核对。", true),
    ).toContain("cannot be fully verified");
    expect(historyWarningText("工具截图和附件未导入，请在原应用查看。", true)).toContain(
      "screenshots and attachments",
    );
    expect(
      historyWarningText(
        "WorkBuddy 索引仍有活动数据库日志，该目录未导入；请关闭来源应用后重试。",
        true,
      ),
    ).toContain("active database journal");
    expect(
      historyWarningText(
        "未扫描的项目可能是会话的新版本；为避免导入旧快照，该目录未导入，请缩小范围后重试。",
        true,
      ),
    ).toContain("newer versions");
    expect(historyWarningText("unknown source notice", true)).toBe(
      "Source notice (original): unknown source notice",
    );
    expect(historyWarningText("来源会话已归档。", false)).toBe("来源会话已归档。");
    expect(historyErrorText(new Error("IPC error: 历史会话导入失败，所有更改已回滚。"), true)).toBe(
      "Conversation import failed. Check imported conversations before retrying.",
    );
    expect(historyErrorText(new Error("历史会话导入失败，所有更改已回滚。"), false)).toContain(
      "请核对已导入的会话",
    );
    expect(historyErrorText(new Error("unknown diagnostic"), true)).toBe("unknown diagnostic");
  });

  it("recognizes only the explicit scan cancellation message in both supported languages", () => {
    expect(isHistoryScanCancelled(new Error("IPC: 历史会话扫描已取消。"))).toBe(true);
    expect(isHistoryScanCancelled(new Error("IPC: The conversation scan was canceled."))).toBe(
      true,
    );
    expect(
      isHistoryScanCancelled(new Error("IPC: scan failed after requesting cancellation")),
    ).toBe(false);
  });
});

describe("history import progress", () => {
  const scanning: HistoryImportProgress = {
    operationId: "operation-a",
    phase: "scan",
    stage: "copy",
    source: "codex",
    bytesProcessed: 1024 ** 2,
    byteBudget: HISTORY_IMPORT_BYTE_BUDGET,
    copiedBytes: 2 * 1024 ** 2,
    sessions: 3,
    messages: 50,
    completed: 0,
    total: null,
  };

  it("ignores progress from a different operation or phase", () => {
    expect(isCurrentHistoryImportProgress({ id: "operation-a", phase: "scan" }, scanning)).toBe(
      true,
    );
    expect(isCurrentHistoryImportProgress({ id: "operation-b", phase: "scan" }, scanning)).toBe(
      false,
    );
    expect(isCurrentHistoryImportProgress({ id: "operation-a", phase: "import" }, scanning)).toBe(
      false,
    );
    expect(isCurrentHistoryImportProgress(null, scanning)).toBe(false);
  });

  it("shows an indeterminate scan and names the 10 GiB value as a budget", () => {
    expect(formatHistoryBytes(HISTORY_IMPORT_BYTE_BUDGET)).toBe("10 GiB");
    expect(formatHistoryBytes(0)).toBe("0 B");
    expect(historyImportProgressValue({ ...scanning, total: 10, completed: 5 })).toBeNull();
    const markup = renderToStaticMarkup(
      createElement(HistoryImportProgressView, {
        phase: "scan",
        progress: scanning,
        cancelling: false,
        onCancel: () => undefined,
        en: false,
      }),
    ).replace(/<!--.*?-->/g, "");
    expect(markup).toContain("正在复制数据库快照 · Codex");
    expect(markup).toContain("已读取（预算） 1 MiB / 10 GiB");
    expect(markup).toContain("快照累计复制 2 MiB");
    expect(markup).toContain("取消扫描");
    expect(markup).toMatch(/<progress[^>]*>/);
    expect(markup).not.toMatch(/<progress[^>]*\svalue=/);
  });

  it("shows actual processed, saved and message counts for a determinate import", () => {
    const importing: HistoryImportProgress = {
      ...scanning,
      phase: "import",
      stage: "write",
      sessions: 2,
      messages: 7,
      completed: 3,
      total: 10,
    };
    expect(historyImportProgressValue(importing)).toBe(3);
    expect(historyImportProgressValue({ ...importing, total: null })).toBeNull();
    expect(historyImportProgressValue({ ...importing, total: 0 })).toBeNull();
    const markup = renderToStaticMarkup(
      createElement(HistoryImportProgressView, {
        phase: "import",
        progress: importing,
        cancelling: true,
        onCancel: () => undefined,
        en: true,
      }),
    ).replace(/<!--.*?-->/g, "");
    expect(markup).toMatch(/<progress[^>]*\svalue="3"[^>]*\smax="10"/);
    expect(markup).toContain("3 / 10 conversations processed");
    expect(markup).toContain("Saved conversations 2");
    expect(markup).toContain("Saved messages 7");
    expect(markup).toContain("Stopping");
  });

  it("retains failed and unprocessed selections after a partial receipt", () => {
    const candidates = [candidate(), candidate({ id: "two" }), candidate({ id: "three" })];
    const selected = new Set(["one", "two", "three"]);
    const result = historySelectionAfterImport(candidates, selected, ["one", "three"]);
    expect(result.candidates.map((item) => item.alreadyImported)).toEqual([true, false, true]);
    expect([...result.selected]).toEqual(["two"]);
    expect([...selected]).toEqual(["one", "two", "three"]);
    expect(candidates.every((item) => !item.alreadyImported)).toBe(true);
    expect([...historySelectionAfterImport(candidates, selected, undefined).selected]).toEqual([
      "one",
      "two",
      "three",
    ]);
  });

  it("preserves and explains a policy stop even when there were no per-session failures", () => {
    const result: HistoryImportResult = {
      imported: 2,
      skipped: 1,
      failed: 0,
      messageCount: 7,
      sessionIds: ["saved-a", "saved-b"],
      completedCandidateIds: ["one", "two", "three"],
      defaultModel: {
        providerId: "provider",
        providerName: "Provider",
        modelId: "model",
        modelName: "Model",
      },
      stoppedReason: "管理策略已阻止继续导入，剩余会话未导入。",
    };
    expect(isPartialHistoryImport(result)).toBe(true);
    expect(historyImportResultText(result, false)).toContain(
      "已导入 2 个会话、7 条消息，跳过 1 个",
    );
    expect(historyImportResultText(result, false)).toContain("管理策略已阻止继续导入");
    expect(historyImportResultText(result, true)).toContain("management policy stopped the import");
    const storageFailure = {
      ...result,
      stoppedReason:
        "本地数据库或暂存文件读写失败，已停止导入；请检查磁盘空间、文件权限和占用后重试。",
    };
    expect(isPartialHistoryImport(storageFailure)).toBe(true);
    expect(historyImportResultText(storageFailure, true)).toContain(
      "local database or staging files could not be read or written",
    );
    expect(historyImportResultText(storageFailure, true)).toContain(
      "Check disk space, file permissions and whether files are in use",
    );
    const complete = { ...result };
    delete complete.stoppedReason;
    expect(historyImportResultText(complete, true)).not.toContain("remaining selection");
  });
});
