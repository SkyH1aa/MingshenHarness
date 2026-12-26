import { useState } from "react";
import {
  type BotPackagePreview,
  type PackageSelection,
  portableRule,
  portableSkill,
} from "../../../shared/team-bots/bot-package";
import type { BotTrigger } from "../../../shared/team-bots/bot-work";
import type { TeamBot } from "../../../shared/team-bots/team-bot";
import type { BotRequest, BotTranslate } from "./TeamBotPanel";

export function TeamBotPackageExport({
  bot,
  request,
  t,
}: {
  bot: TeamBot;
  request: BotRequest;
  t: BotTranslate;
}) {
  const [choice, setChoice] = useState<PackageSelection>({
    agentHint: "codex",
    includeSoul: true,
    includeMemory: false,
    skills: [],
    rules: [],
  });
  const [rules, setRules] = useState<BotTrigger[] | null>(null);
  const [preview, setPreview] = useState<BotPackagePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const change = (next: Partial<PackageSelection>) => {
    setChoice({ ...choice, ...next });
    setPreview(null);
    setError("");
  };
  const prepare = async (load = false) => {
    setBusy(true);
    setError("");
    setPreview(null);
    try {
      if (load) {
        const response = await request({ kind: "triggers", botId: bot.id });
        setRules(response.triggers ?? []);
        setChoice((current) => ({ ...current, rules: [] }));
      } else {
        const response = await request({
          kind: "exportPackage",
          id: bot.id,
          revision: bot.revision,
          selection: choice,
        });
        setPreview(response.packagePreview ?? null);
      }
    } catch (e) {
      setError(
        String(e).includes("BOT_PACKAGE_PRIVATE")
          ? t(
              "所选文本中检测到密钥或本机路径，请移除后重试。",
              "Remove credentials or local paths from the selected text and try again.",
            )
          : String(e),
      );
    } finally {
      setBusy(false);
    }
  };
  const download = () => {
    if (!preview) return;
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(preview.archive)], { type: "application/gzip" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "bot-v1.tar.gz";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  return (
    <details
      data-testid="bot-package-export"
      onToggle={(e) => {
        if (e.currentTarget.open && rules === null && !busy) void prepare(true);
        if (!e.currentTarget.open) setPreview(null);
      }}
    >
      <summary>{t("导出 Orca v1 文本包", "Export Orca v1 text package")}</summary>
      <fieldset className="team-bots__form" disabled={busy}>
        <small>
          {t(
            "只导出已保存的名称和勾选的文本。图像、会话、模型、授权、连接、工具和投递目标均排除。规则回导后停用。",
            "Only the saved name and selected text are shared. Images, chats, models, grants, connections, tools and destinations are excluded. Imported rules are off.",
          )}
        </small>
        <label>
          {t(
            "建议接收端使用的智能体（格式必填）",
            "Agent hint for the recipient (required by the format)",
          )}
          <select
            value={choice.agentHint}
            onChange={(e) =>
              change({ agentHint: e.target.value === "claude" ? "claude" : "codex" })
            }
          >
            <option value="codex">Codex</option>
            <option value="claude">Claude</option>
          </select>
        </label>
        <label className="team-bots__check">
          <input
            type="checkbox"
            checked={choice.includeSoul}
            onChange={(e) => change({ includeSoul: e.target.checked })}
          />
          {t("身份说明和用途", "Identity and purpose")} · SOUL.md
        </label>
        {bot.memory ? (
          <label className="team-bots__check">
            <input
              type="checkbox"
              data-testid="bot-package-memory"
              checked={choice.includeMemory}
              onChange={(e) => change({ includeMemory: e.target.checked })}
            />
            {t("包含全部私人记忆，请先检查", "Include all private memory. Review it first.")}
          </label>
        ) : null}
        {bot.skills.map(({ name }) => (
          <label className="team-bots__check" key={name}>
            <input
              type="checkbox"
              disabled={!portableSkill(name)}
              checked={choice.skills.includes(name)}
              onChange={(e) =>
                change({
                  skills: e.target.checked
                    ? [...choice.skills, name]
                    : choice.skills.filter((s) => s !== name),
                })
              }
            />
            {t("技能", "Skill")} · {name}{" "}
            {!portableSkill(name) ? t("（名称不符合格式）", "(unsupported name)") : ""}
          </label>
        ))}
        {rules?.map((rule) => (
          <label className="team-bots__check" key={rule.id}>
            <input
              type="checkbox"
              disabled={!portableRule(rule)}
              checked={choice.rules.some((r) => r.id === rule.id)}
              onChange={(e) =>
                change({
                  rules: e.target.checked
                    ? [...choice.rules, { id: rule.id, revision: rule.revision }]
                    : choice.rules.filter((r) => r.id !== rule.id),
                })
              }
            />
            {rule.source} · {rule.name}{" "}
            {!portableRule(rule)
              ? t("（不支持的类型或目的地）", "(unsupported type or destination)")
              : ""}
          </label>
        ))}
        {error ? (
          <p role="alert" className="form-error">
            {error}
          </p>
        ) : null}
        <div className="team-bots__line">
          <button type="button" className="btn btn--secondary" onClick={() => void prepare(true)}>
            {t("刷新可选规则", "Reload available rules")}
          </button>
          <button
            type="button"
            data-testid="bot-package-preview"
            className="btn btn--secondary"
            disabled={rules === null}
            onClick={() => void prepare()}
          >
            {t("生成文本包预览", "Preview package contents")}
          </button>
        </div>
        {preview ? (
          <article className="team-bots__card" data-testid="bot-package-files">
            <strong>
              {t("即将导出的内容", "Contents to export")} · {preview.files.length}{" "}
              {t("个文件", "files")}
            </strong>
            <small>
              {t(
                "技能仅保留名称、描述和正文。已移除网址查询参数。请逐项检查隐私信息，自动检查可能漏检。",
                "Only skill names, descriptions and bodies are included. URL queries are stripped. Check each file for personal data the scanner may miss.",
              )}
            </small>
            {preview.dropped.length ? (
              <small>
                {t("以下技能已移除额外的头部字段", "Removed extra frontmatter from")} ·{" "}
                {preview.dropped.join(", ")}
              </small>
            ) : null}
            {preview.files.map((file) => (
              <label key={file.path}>
                {file.path}
                <textarea rows={4} value={file.text} readOnly />
              </label>
            ))}
            <div className="team-bots__line">
              <button type="button" className="btn btn--secondary" onClick={() => setPreview(null)}>
                {t("取消", "Cancel")}
              </button>
              <button
                type="button"
                className="btn btn--primary"
                data-testid="bot-package-download"
                onClick={download}
              >
                {t("确认并保存 .tar.gz", "Confirm and save .tar.gz")}
              </button>
            </div>
          </article>
        ) : null}
      </fieldset>
    </details>
  );
}
