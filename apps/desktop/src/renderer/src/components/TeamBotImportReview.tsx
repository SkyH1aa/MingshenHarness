import { useEffect, useRef, useState } from "react";
import { applyBotUpdate, type UpdateRow } from "../../../shared/team-bots/bot-update";
import type { ImportedRule } from "../../../shared/team-bots/bot-work";
import { BOT_MEMORY_MAX_LENGTH, type TeamBotDraft } from "../../../shared/team-bots/team-bot";
import type { BotTranslate } from "./TeamBotPanel";

export type BotImportPlan = { rows: UpdateRow[]; excluded: number; skipped: number };
export function TeamBotImportReview({
  plan,
  draft,
  t,
  cancel,
  apply,
}: {
  plan: BotImportPlan;
  draft: TeamBotDraft;
  t: BotTranslate;
  cancel: () => void;
  apply: (next: TeamBotDraft, rules: ImportedRule[]) => void;
}) {
  const [chosen, setChosen] = useState(
    () =>
      new Set(plan.rows.filter((row) => row.kind === "add" && !row.conflict).map((row) => row.id)),
  );
  const [append, setAppend] = useState(true);
  const cancelButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelButton.current?.focus({ preventScroll: true });
  }, []);
  const labels = {
    name: t("名称", "Name"),
    avatar: t("文字头像", "Text avatar"),
    soul: t("身份说明", "Identity"),
    memory: t("记忆", "Memory"),
    skill: t("技能", "Skill"),
    rule: t("自动化", "Automation"),
  };
  const operations = {
    add: t("新增", "Add"),
    remove: t("可删除", "Optional removal"),
    change: t("修改", "Change"),
    keep: t("保留", "Keep"),
  };
  const next = applyBotUpdate(draft, plan.rows, chosen, append);
  const invalid =
    next.draft.memory.length > BOT_MEMORY_MAX_LENGTH ||
    next.draft.skills.length > 16 ||
    next.draft.skills.reduce((total, s) => total + s.instructions.length, 0) > 48000;
  const kept = plan.rows.filter((row) => row.kind === "keep");
  return (
    <section className="team-bots__main team-bots__review" data-testid="bot-update-review">
      <div className="team-bots__scroll team-bots__form">
        <strong>{t("更新资料前核对变更", "Review profile updates")}</strong>
        <p>
          {t(
            "只把勾选项载入草稿。修改和删除默认不选，保存后才写入。现有自动化保留，同名冲突可另建停用副本。",
            "Only checked changes enter the draft. Changes and removals are off by default. Nothing is written until Save. Existing rules stay intact. A conflicting rule can be added as a disabled copy.",
          )}
        </p>
        <small>
          {t(
            "不会导入或替换模型、权限、连接和工作区。保存身份修改会暂停原直连并停用配对。",
            "Models, permissions, connections and workspaces are never imported. Saving identity changes pauses direct connections and invalidates pairings.",
          )}
        </small>
        <small>
          {t("排除的工具或连接", "Excluded tools or connections")} · {plan.excluded}　
          {t("跳过的任务", "Skipped jobs")} · {plan.skipped}
        </small>
        {plan.rows
          .filter((row) => row.kind !== "keep")
          .map((row) => (
            <article key={row.id} className="team-bots__card">
              <label className="team-bots__check">
                <input
                  type="checkbox"
                  data-testid={"bot-update-" + row.id}
                  checked={chosen.has(row.id)}
                  onChange={(e) => {
                    const values = new Set(chosen);
                    if (e.target.checked) values.add(row.id);
                    else values.delete(row.id);
                    setChosen(values);
                  }}
                />
                <strong>
                  {operations[row.kind]} · {labels[row.field]} {row.label}
                </strong>
                {row.conflict ? <span>{t("冲突", "Conflict")}</span> : null}
                {!chosen.has(row.id) ? (
                  <small>{row.kind === "add" ? t("跳过", "Skip") : operations.keep}</small>
                ) : null}
              </label>
              {row.conflict && row.field === "rule" ? (
                <small>
                  {t(
                    "以新名称创建停用副本，原规则不变。",
                    "Create a disabled copy with a new name. The original stays unchanged.",
                  )}
                </small>
              ) : null}
              {row.kind === "remove" && row.field === "skill" ? (
                <small>
                  {t(
                    "这项本机技能未出现在导入列表中。勾选会移除它。",
                    "This local skill is missing from the incoming list. Check to remove it.",
                  )}
                </small>
              ) : null}
              <div className="team-bots__line">
                <label>
                  {t("当前草稿", "Current draft")}
                  <textarea readOnly rows={3} value={row.before || "—"} />
                </label>
                <label>
                  {t("导入内容", "Incoming")}
                  <textarea readOnly rows={3} value={row.after || "—"} />
                </label>
              </div>
              {row.field === "memory" && row.kind === "change" ? (
                <label>
                  {t("记忆处理方式", "Memory update")}
                  <select
                    value={append ? "append" : "replace"}
                    onChange={(e) => setAppend(e.target.value === "append")}
                  >
                    <option value="append">
                      {t("追加到当前记忆", "Append to current memory")}
                    </option>
                    <option value="replace">{t("替换全部记忆", "Replace all memory")}</option>
                  </select>
                </label>
              ) : null}
            </article>
          ))}
        <details>
          <summary>
            {operations.keep} · {kept.length}
          </summary>
          {kept.map((row) => (
            <p key={row.id}>
              {labels[row.field]} {row.label}
            </p>
          ))}
        </details>
      </div>
      <footer className="team-bots__footer">
        <small role="status">
          {invalid
            ? t(
                "所选记忆或技能超出容量，请减少选择。",
                "Selected memory or skills exceed the limit.",
              )
            : t("已选", "Selected") + " · " + chosen.size}
        </small>
        <button
          type="button"
          className="btn btn--secondary"
          data-testid="bot-update-cancel"
          ref={cancelButton}
          onClick={cancel}
        >
          {t("取消", "Cancel")}
        </button>
        <button
          type="button"
          className="btn btn--primary"
          data-testid="bot-update-apply"
          disabled={!chosen.size || invalid}
          onClick={() => apply(next.draft, next.rules)}
        >
          {t("确认载入草稿", "Apply to draft")}
        </button>
      </footer>
    </section>
  );
}
