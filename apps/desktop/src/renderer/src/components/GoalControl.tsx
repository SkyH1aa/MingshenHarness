import {
  Bot,
  Check,
  ChevronDown,
  CirclePause,
  CirclePlay,
  LoaderCircle,
  Pencil,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Target,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CompletionDecision } from "../../../shared/completion-decision";
import {
  type AcceptanceCriterion,
  type GoalAcceptanceVerifierKind,
  type GoalAggregate,
  MAX_GOAL_CRITERIA,
  MAX_GOAL_CRITERION_SPEC_CHARS,
  MAX_GOAL_CRITERION_STATEMENT_CHARS,
} from "../../../shared/goal";
import type { ManualEvidenceContext } from "../../../shared/manual-evidence";
import type { PlanApprovalView } from "../../../shared/plan-approval";
import type { RuntimeRunStatus } from "../../../shared/runtime";
import { getLocale, tr, useLocale } from "../i18n/index";
import { runtimeText } from "../i18n/runtime";
import {
  appendGoalCriterion,
  buildGoalCreateInput,
  buildGoalEditInput,
  buildGoalProposalConfirmationInput,
  completionDeliveryStatusLabel,
  completionReasonLabel,
  defaultGoalSpec,
  emptyGoalCriterionDraft,
  emptyGoalDraft,
  GOAL_ACCEPTANCE_EXAMPLES,
  GOAL_VERIFIER_GUIDANCE,
  type GoalCriterionDraft,
  type GoalCriterionPatch,
  type GoalDraft,
  type GoalTemplateKind,
  goalDisplayStatusLabel,
  goalDraftFromAggregate,
  goalOriginLabel,
  goalSpecValue,
  goalTemplateDraft,
  isGoalPlanAwaitingApproval,
  isPendingAgentProposal,
  removeGoalCriterion,
  updateGoalCriterion,
  updateGoalSpecValue,
} from "../lib/goal-control";
import { goalPanelPlacement } from "../lib/goal-panel-placement";
import "./GoalControl.css";

interface GoalControlProps {
  sessionId: string;
  selectedGoalId: string | null;
  runId: string | null;
  runStatus: RuntimeRunStatus | null;
  onSelectedGoalIdChange: (goalId: string | null) => void;
  onPlanContractReady?: () => void | Promise<void>;
  allowRunningTargetEdit?: boolean;
  disabled?: boolean;
}

const verifierKinds: Array<[GoalAcceptanceVerifierKind, string, string]> = [
  ["command_exit", "命令退出码", "Command exit"],
  ["test_result", "测试结果", "Test result"],
  ["artifact_exists", "文件产物", "Artifact"],
  ["artifact_hash", "产物哈希", "Artifact hash"],
  ["artifact_content", "产物内容", "Artifact content"],
  ["office_receipt", "Office 回执", "Office receipt"],
  ["visual_render", "Office 页面视觉", "Office page visual"],
  ["manual_confirmation", "人工确认", "Manual confirmation"],
  ["response_only", "仅回答", "Response only"],
];

function errorText(error: unknown): string {
  return runtimeText(error instanceof Error ? error.message : String(error));
}

function isTerminalRunStatus(status: RuntimeRunStatus | null): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "interrupted" ||
    status === "blocked_policy"
  );
}

export function GoalCompletionReceipt({
  decision,
  english,
}: {
  decision: CompletionDecision;
  english: boolean;
}) {
  const criteria = decision.evidenceSnapshot.criteria;
  const mandatory = criteria.filter((criterion) => criterion.mandatory);
  const covered = mandatory.filter((criterion) => criterion.covered).length;
  const statusLabel = completionDeliveryStatusLabel(decision.deliveryStatus, english);
  const reasonLabel = completionReasonLabel(decision.reasonCode, english);
  const observedAt = new Date(decision.createdAt);
  const observedAtLabel = Number.isFinite(observedAt.getTime())
    ? observedAt.toLocaleString(english ? "en-US" : "zh-CN")
    : decision.createdAt;
  const Icon = decision.deliveryStatus === "delivered" ? ShieldCheck : ShieldAlert;

  return (
    <section
      className="goal-control__receipt"
      data-testid="goal-completion-receipt"
      data-status={decision.deliveryStatus}
      aria-label={tr("交付判定")}
    >
      <header className="goal-control__receipt-heading">
        <Icon size={15} aria-hidden="true" />
        <div>
          <strong>{statusLabel}</strong>
          <span>{reasonLabel}</span>
        </div>
        <code>{decision.reasonCode}</code>
      </header>
      <dl className="goal-control__receipt-metrics">
        <div>
          <dt>{tr("目标")}</dt>
          <dd title={decision.goalId ?? undefined}>{decision.goalId ?? tr("未绑定")}</dd>
        </div>
        <div>
          <dt>{tr("验收覆盖")}</dt>
          <dd>
            {covered}/{mandatory.length}
          </dd>
        </div>
        <div>
          <dt>{tr("团队证据")}</dt>
          <dd>{decision.evidenceSnapshot.teams.length}</dd>
        </div>
        <div>
          <dt>{tr("未决风险")}</dt>
          <dd>{decision.unresolvedRisks.length}</dd>
        </div>
        <div>
          <dt>{tr("判定时间")}</dt>
          <dd>
            <time dateTime={decision.createdAt}>{observedAtLabel}</time>
          </dd>
        </div>
      </dl>
      {decision.unresolvedRisks.length ? (
        <ul className="goal-control__receipt-risks">
          {decision.unresolvedRisks.map((risk) => (
            <li key={`${risk.code}:${risk.summary}`}>
              <code>{risk.code}</code>
              <span>{risk.summary}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <details className="goal-control__receipt-details">
        <summary>{tr("验收详情")}</summary>
        <ul>
          {criteria.map((criterion) => (
            <li key={`${criterion.criterionId}:${criterion.criterionRevision}`}>
              <span
                className="goal-control__receipt-criterion-status"
                data-covered={criterion.covered ? "true" : "false"}
              >
                {criterion.covered ? tr("已覆盖") : tr("未覆盖")}
              </span>
              <strong>{criterion.criterionId}</strong>
              <small>
                {criterion.verdict}
                {criterion.issue ? ` · ${criterion.issue}` : ""}
              </small>
              {criterion.sourceKind || criterion.sourceRef || criterion.evidenceId ? (
                <div className="goal-control__receipt-evidence">
                  {criterion.sourceKind ? (
                    <span>
                      <b>{tr("来源")}</b>
                      {criterion.sourceKind}
                    </span>
                  ) : null}
                  {criterion.sourceRef ? (
                    <span>
                      <b>{tr("引用")}</b>
                      <code title={criterion.sourceRef}>{criterion.sourceRef}</code>
                    </span>
                  ) : null}
                  {criterion.evidenceId ? (
                    <span>
                      <b>ID</b>
                      <code title={criterion.evidenceId}>{criterion.evidenceId}</code>
                    </span>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

export function GoalCompletionReceiptStatus({
  runId,
  decision,
  loading,
  error,
  english,
}: {
  runId: string | null;
  decision: CompletionDecision | null;
  loading: boolean;
  error: string | null;
  english: boolean;
}) {
  if (!runId) return null;
  return (
    <>
      {loading ? (
        <p className="goal-control__receipt-status" role="status">
          <LoaderCircle className="spin" size={14} aria-hidden="true" />
          {tr("正在读取交付判定…")}
        </p>
      ) : null}
      {decision ? <GoalCompletionReceipt decision={decision} english={english} /> : null}
      {error ? (
        <p className="goal-control__error" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

function matchingManualCriteria(
  goal: GoalAggregate,
  decision: CompletionDecision | null,
): AcceptanceCriterion[] {
  const snapshots = new Map(
    (decision?.evidenceSnapshot.criteria ?? []).map((criterion) => [
      `${criterion.criterionId}\u0000${criterion.criterionRevision}`,
      criterion,
    ]),
  );
  return goal.acceptanceCriteria.filter(
    (criterion) =>
      criterion.verifierKind === "manual_confirmation" &&
      (!decision || snapshots.has(`${criterion.id}\u0000${criterion.revision}`)) &&
      (!decision || snapshots.get(`${criterion.id}\u0000${criterion.revision}`)?.covered === false),
  );
}

export function GoalManualConfirmation({
  criteria,
  busy,
  error,
  success,
  onSubmit,
  english,
}: {
  criteria: readonly AcceptanceCriterion[];
  busy: boolean;
  error: string | null;
  success: string | null;
  onSubmit: (criterion: AcceptanceCriterion, verdict: "passed" | "failed", summary: string) => void;
  english: boolean;
}) {
  const [summaries, setSummaries] = useState<Record<string, string>>({});
  if (criteria.length === 0) return null;
  return (
    <section
      className="goal-control__manual"
      data-testid="goal-manual-confirmation"
      aria-label={tr("人工验收")}
    >
      <header>
        <ShieldCheck size={14} aria-hidden="true" />
        <strong>{tr("人工验收")}</strong>
      </header>
      {criteria.map((criterion) => {
        const summary = summaries[criterion.id] ?? "";
        const boundedSummary = summary.trim();
        return (
          <div
            className="goal-control__manual-criterion"
            data-testid="goal-manual-criterion"
            key={`${criterion.id}:${criterion.revision}`}
          >
            <strong>{criterion.statement}</strong>
            <textarea
              aria-label={tr("人工验收说明")}
              data-testid="goal-manual-summary"
              maxLength={2000}
              rows={2}
              placeholder={english ? "Observed result and evidence" : "填写实际观察结果与证据"}
              value={summary}
              onChange={(event) =>
                setSummaries((current) => ({
                  ...current,
                  [criterion.id]: event.target.value,
                }))
              }
            />
            <div className="goal-control__manual-actions">
              <button
                type="button"
                className="btn btn--primary"
                data-testid="goal-manual-pass"
                disabled={busy || !boundedSummary}
                onClick={() => onSubmit(criterion, "passed", boundedSummary)}
              >
                <ShieldCheck size={13} aria-hidden="true" />
                {english ? "Confirm pass" : "确认通过"}
              </button>
              <button
                type="button"
                className="btn btn--secondary"
                data-testid="goal-manual-fail"
                disabled={busy || !boundedSummary}
                onClick={() => onSubmit(criterion, "failed", boundedSummary)}
              >
                <ShieldAlert size={13} aria-hidden="true" />
                {english ? "Record failure" : "记录未通过"}
              </button>
            </div>
          </div>
        );
      })}
      {error ? (
        <p className="goal-control__error" role="alert">
          {error}
        </p>
      ) : null}
      {success ? (
        <p className="goal-control__manual-success" role="status">
          {success}
        </p>
      ) : null}
    </section>
  );
}

export function GoalCriteriaEditor({
  criteria,
  disabled,
  english,
  onChange,
  onAdd,
  onRemove,
}: {
  criteria: readonly GoalCriterionDraft[];
  disabled: boolean;
  english: boolean;
  onChange: (key: string, patch: GoalCriterionPatch) => void;
  onAdd: () => void;
  onRemove: (key: string) => void;
}) {
  const atLimit = criteria.length >= MAX_GOAL_CRITERIA;
  return (
    <fieldset className="goal-control__criteria" data-testid="goal-criteria">
      <legend>
        <span>{tr("验收标准")}</span>
        <small title={tr("最多可添加 32 条验收标准")} data-testid="goal-criteria-limit">
          {tr("已添加 {0} 条 · 最多 {1} 条", [criteria.length, MAX_GOAL_CRITERIA])}
        </small>
      </legend>
      <p className="goal-control__criteria-note">
        {tr(
          "验收标准为 32 条上限；这里的数量是标准条数，不是命令字数。普通字段足以完成配置，高级 JSON 可选。",
        )}
      </p>
      <div className="goal-control__examples" data-testid="goal-acceptance-examples">
        <span>{tr("验收方式示例")}</span>
        {GOAL_ACCEPTANCE_EXAMPLES.goals.map((example) => (
          <code key={example}>{example}</code>
        ))}
        {GOAL_ACCEPTANCE_EXAMPLES.builds.map((example) => (
          <code key={example}>{example}</code>
        ))}
        <code>{tr("自定义脚本：npm run <已存在的脚本名>")}</code>
      </div>
      {criteria.map((criterion, index) => (
        <div
          className="goal-control__criterion"
          data-testid="goal-criterion-row"
          key={criterion.key}
        >
          <header>
            <span>{tr("标准 {0}", [index + 1])}</span>
            <div>
              <label className="goal-control__mandatory">
                <input
                  type="checkbox"
                  data-testid="goal-criterion-mandatory"
                  checked={criterion.mandatory}
                  disabled={disabled}
                  onChange={(event) => onChange(criterion.key, { mandatory: event.target.checked })}
                />
                <span>{tr("必须满足")}</span>
              </label>
              <button
                type="button"
                className="icon-button"
                data-testid="goal-criterion-remove"
                aria-label={tr("删除验收标准 {0}", [index + 1])}
                title={tr("删除验收标准 {0}", [index + 1])}
                disabled={disabled || criteria.length <= 1}
                onClick={() => onRemove(criterion.key)}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          </header>
          <label>
            <span>{tr("验收条件")}</span>
            <input
              data-testid="goal-criterion"
              value={criterion.statement}
              maxLength={MAX_GOAL_CRITERION_STATEMENT_CHARS}
              disabled={disabled}
              onChange={(event) => onChange(criterion.key, { statement: event.target.value })}
            />
          </label>
          <div className="goal-control__form-pair">
            <label>
              <span>{tr("验证方式")}</span>
              <select
                data-testid="goal-verifier"
                value={criterion.verifierKind}
                disabled={disabled}
                onChange={(event) => {
                  const verifierKind = event.target.value as GoalAcceptanceVerifierKind;
                  onChange(criterion.key, {
                    verifierKind,
                    specJson: defaultGoalSpec(verifierKind),
                  });
                }}
              >
                {verifierKinds.map(([kind, zh, en]) => (
                  <option key={kind} value={kind}>
                    {english ? en : zh}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="goal-control__criterion-help">
            {tr(GOAL_VERIFIER_GUIDANCE[criterion.verifierKind].description)}
            <br />
            <small>
              {tr("示例")}: {tr(GOAL_VERIFIER_GUIDANCE[criterion.verifierKind].example)}
            </small>
          </p>
          <GoalVerifierFields
            criterion={criterion}
            disabled={disabled}
            onChange={(specJson, patch) => onChange(criterion.key, { specJson, ...patch })}
          />
          <p className="goal-control__criterion-help">
            {tr(
              "普通字段足够完成常用验收。当前命令验收只支持 command；cwd、expectExit 和 timeoutMs 尚不支持。高级 JSON 可选，并会直接影响最终验收参数。",
            )}
          </p>
          <details className="goal-control__advanced" data-testid="goal-advanced-json">
            <summary>{tr("高级 JSON（可选）")}</summary>
            <textarea
              data-testid="goal-spec"
              value={criterion.specJson}
              rows={4}
              maxLength={MAX_GOAL_CRITERION_SPEC_CHARS}
              spellCheck={false}
              disabled={disabled}
              onChange={(event) => onChange(criterion.key, { specJson: event.target.value })}
            />
          </details>
        </div>
      ))}
      <button
        type="button"
        className="btn btn--secondary goal-control__add-criterion"
        data-testid="goal-add-criterion"
        disabled={disabled || atLimit}
        onClick={onAdd}
      >
        <Plus size={14} aria-hidden="true" />
        {tr("添加验收标准")}
      </button>
    </fieldset>
  );
}

function GoalVerifierFields({
  criterion,
  disabled,
  onChange,
}: {
  criterion: GoalCriterionDraft;
  disabled: boolean;
  onChange: (specJson: string, patch?: GoalCriterionPatch) => void;
}) {
  const guidance = GOAL_VERIFIER_GUIDANCE[criterion.verifierKind];
  if (guidance.emptyParameters) {
    return <p className="goal-control__empty-spec">{tr("此验证方式不需要填写参数。")}</p>;
  }
  const textField = (key: string, label: string, placeholder: string, multiline = false) => {
    const value = goalSpecValue(criterion, key);
    if (multiline) {
      return (
        <label>
          <span>{label}</span>
          <textarea
            data-testid={`goal-spec-${key}`}
            value={value}
            rows={3}
            disabled={disabled}
            placeholder={tr(placeholder)}
            onChange={(event) => onChange(updateGoalSpecValue(criterion, key, event.target.value))}
          />
        </label>
      );
    }
    return (
      <label>
        <span>{label}</span>
        <input
          data-testid={`goal-spec-${key}`}
          value={value}
          disabled={disabled}
          placeholder={tr(placeholder)}
          onChange={(event) => onChange(updateGoalSpecValue(criterion, key, event.target.value))}
        />
      </label>
    );
  };
  if (criterion.verifierKind === "command_exit" || criterion.verifierKind === "test_result") {
    return (
      <label>
        <span>{tr("验证命令（必填）")}</span>
        <input
          data-testid="goal-spec-command"
          value={goalSpecValue(criterion, "command")}
          disabled={disabled}
          placeholder="pnpm test"
          onChange={(event) =>
            onChange(updateGoalSpecValue(criterion, "command", event.target.value))
          }
        />
        <small className="field__hint">
          {tr(
            "命令只支持 command。请填写项目中实际可运行的命令，例如 pnpm test；退出码 0 还需要有效验证证据，不能单独证明通过。",
          )}
        </small>
      </label>
    );
  }
  if (criterion.verifierKind === "artifact_exists") {
    return textField("path", tr("工作区相对路径（必填）"), "dist/output.zip");
  }
  if (criterion.verifierKind === "artifact_hash") {
    return (
      <>
        {textField("path", tr("工作区相对路径（必填）"), "dist/output.zip")}
        {textField("sha256", tr("SHA-256（必填，64 位小写十六进制）"), "64 位小写摘要")}
      </>
    );
  }
  if (criterion.verifierKind === "artifact_content") {
    return (
      <>
        {textField("path", tr("工作区相对路径（必填）"), "dist/result.txt")}
        {textField("expected", tr("完整预期内容（必填，UTF-8 精确匹配）"), "预期全文", true)}
      </>
    );
  }
  if (criterion.verifierKind === "office_receipt") {
    return textField("deliveryId", tr("Office 交付 ID（必填）"), "交付记录 ID");
  }
  return (
    <>
      {textField("deliveryId", tr("Office 交付 ID（必填）"), "交付记录 ID")}
      <label>
        <span>{tr("页面序号（必填）")}</span>
        <input
          data-testid="goal-spec-page"
          type="number"
          min={1}
          max={10_000}
          step={1}
          value={goalSpecValue(criterion, "page")}
          disabled={disabled}
          onChange={(event) => {
            try {
              onChange(updateGoalSpecValue(criterion, "page", event.target.value, "number"));
            } catch {
              // Invalid in-progress numeric input remains local until the user corrects it.
            }
          }}
        />
      </label>
    </>
  );
}

export function GoalProposalReview({
  aggregate,
  english,
  busy,
  disabled,
  error,
  onEdit,
  onConfirm,
}: {
  aggregate: GoalAggregate;
  english: boolean;
  busy: boolean;
  disabled: boolean;
  error: string | null;
  onEdit: () => void;
  onConfirm: () => void;
}) {
  if (!isPendingAgentProposal(aggregate)) return null;
  const criteria = [...aggregate.acceptanceCriteria].sort(
    (left, right) => left.ordinal - right.ordinal || left.id.localeCompare(right.id),
  );
  return (
    <section
      className="goal-control__proposal"
      data-testid="goal-proposal-review"
      data-goal-id={aggregate.goal.id}
      data-revision={aggregate.goal.revision}
      aria-busy={busy}
    >
      <header>
        <Bot size={15} aria-hidden="true" />
        <div>
          <strong>{goalOriginLabel(aggregate.goal.createdBy, english)}</strong>
          <span data-testid="goal-proposal-status">
            {goalDisplayStatusLabel(aggregate, english)} · r{aggregate.goal.revision}
          </span>
        </div>
      </header>
      <p data-testid="goal-proposal-objective">{aggregate.goal.objective}</p>
      {aggregate.goal.constraints.length ? (
        <ul className="goal-control__proposal-constraints">
          {aggregate.goal.constraints.map((constraint) => (
            <li key={constraint}>{constraint}</li>
          ))}
        </ul>
      ) : null}
      <div className="goal-control__proposal-criteria">
        <span>{tr("验收标准")}</span>
        <ul>
          {criteria.map((criterion) => {
            const verifier = verifierKinds.find(([kind]) => kind === criterion.verifierKind);
            return (
              <li key={`${criterion.id}:${criterion.revision}`}>
                <strong>{criterion.statement}</strong>
                <small>
                  {english ? verifier?.[2] : verifier?.[1]}
                  {criterion.mandatory ? ` · ${tr("必须满足")}` : ""}
                </small>
                <small>{tr("验证参数")}</small>
                <pre data-testid="goal-proposal-spec">
                  {JSON.stringify(criterion.specJson, null, 2)}
                </pre>
              </li>
            );
          })}
        </ul>
      </div>
      {error ? (
        <p className="goal-control__error" data-testid="goal-proposal-error" role="alert">
          {error}
        </p>
      ) : null}
      <footer>
        <button
          type="button"
          className="btn btn--secondary"
          data-testid="goal-proposal-edit"
          disabled={disabled || busy}
          onClick={onEdit}
        >
          <Pencil size={13} aria-hidden="true" />
          {tr("编辑提议")}
        </button>
        <button
          type="button"
          className="btn btn--primary"
          data-testid="goal-proposal-confirm"
          disabled={disabled || busy}
          onClick={onConfirm}
        >
          {busy ? (
            <LoaderCircle className="spin" size={14} aria-hidden="true" />
          ) : (
            <Check size={14} aria-hidden="true" />
          )}
          {busy ? tr("正在确认…") : tr("确认提议")}
        </button>
      </footer>
    </section>
  );
}

export function GoalControl({
  sessionId,
  selectedGoalId,
  runId,
  runStatus,
  onSelectedGoalIdChange,
  onPlanContractReady,
  allowRunningTargetEdit = false,
  disabled = false,
}: GoalControlProps) {
  useLocale();
  const english = getLocale() === "en";
  const [goals, setGoals] = useState<GoalAggregate[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"create" | "edit" | "running" | null>(null);
  const [draft, setDraft] = useState<GoalDraft>(emptyGoalDraft);
  const [autoContract, setAutoContract] = useState(false);
  const [autoContractBusy, setAutoContractBusy] = useState(false);
  const [autoContractError, setAutoContractError] = useState<string | null>(null);
  const [completionDecision, setCompletionDecision] = useState<CompletionDecision | null>(null);
  const [completionLoading, setCompletionLoading] = useState(false);
  const [completionError, setCompletionError] = useState<string | null>(null);
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [manualSuccess, setManualSuccess] = useState<string | null>(null);
  const [manualContext, setManualContext] = useState<ManualEvidenceContext | null>(null);
  const [proposalBusy, setProposalBusy] = useState(false);
  const [proposalError, setProposalError] = useState<string | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [planApproval, setPlanApproval] = useState<PlanApprovalView | null>(null);
  const proposalInFlightRef = useRef(false);
  const proposalRequestRef = useRef(0);
  const goalListRequestRef = useRef(0);
  const planRequestRef = useRef(0);
  const planBusyRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const sessionIdRef = useRef(sessionId);
  const selectedGoalIdRef = useRef(selectedGoalId);
  selectedGoalIdRef.current = selectedGoalId;
  if (sessionIdRef.current !== sessionId) {
    sessionIdRef.current = sessionId;
    proposalRequestRef.current += 1;
    proposalInFlightRef.current = false;
    planRequestRef.current += 1;
    planBusyRef.current = false;
  }
  const selected = goals.find((goal) => goal.goal.id === selectedGoalId) ?? null;
  const canEditRunningTarget =
    allowRunningTargetEdit && Boolean(runId && runStatus && !isTerminalRunStatus(runStatus));
  const receiptDecision =
    completionDecision?.sessionId === sessionId && completionDecision.runtimeRunId === runId
      ? completionDecision
      : null;
  const manualCriteria =
    selected &&
    manualContext?.goalId === selected.goal.id &&
    manualContext.goalRevision === selected.goal.revision
      ? matchingManualCriteria(selected, receiptDecision).filter((criterion) =>
          manualContext.criteria.some(
            (eligible) => eligible.id === criterion.id && eligible.revision === criterion.revision,
          ),
        )
      : [];
  const planAwaitingApproval = isGoalPlanAwaitingApproval(planApproval);

  useEffect(() => {
    if (!open || planBusyRef.current) return;
    const request = ++planRequestRef.current;
    let active = true;
    setPlanApproval(null);
    void window.mingshen.getPlanApproval(sessionId).then(
      (value) => {
        if (active && planRequestRef.current === request) setPlanApproval(value);
      },
      (cause) => {
        if (active && planRequestRef.current === request) setPlanError(errorText(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [open, sessionId]);

  useEffect(() => {
    const request = ++goalListRequestRef.current;
    let active = true;
    setProposalBusy(false);
    setProposalError(null);
    setPlanBusy(false);
    setPlanError(null);
    proposalInFlightRef.current = false;
    setGoals([]);
    setLoading(true);
    setError(null);
    void window.mingshen
      .listGoals(sessionId)
      .then((values) => {
        if (!active || goalListRequestRef.current !== request) return;
        setGoals(values);
        const currentSelectedGoalId = selectedGoalIdRef.current;
        if (currentSelectedGoalId && !values.some((goal) => goal.goal.id === currentSelectedGoalId))
          onSelectedGoalIdChange(null);
      })
      .catch((cause) => {
        if (active && goalListRequestRef.current === request) setError(errorText(cause));
      })
      .finally(() => {
        if (active && goalListRequestRef.current === request) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [onSelectedGoalIdChange, sessionId]);

  useEffect(() => {
    let active = true;
    const unsubscribe = window.mingshen.onRuntimeEvent((event) => {
      if (
        open &&
        event.type === "workbench_updated" &&
        event.sessionId === sessionId &&
        !planBusyRef.current
      ) {
        const request = ++planRequestRef.current;
        void window.mingshen.getPlanApproval(sessionId).then(
          (value) => {
            if (active && planRequestRef.current === request) setPlanApproval(value);
          },
          (cause) => {
            if (active && planRequestRef.current === request) setPlanError(errorText(cause));
          },
        );
      }
      if (
        event.type !== "goal_updated" ||
        event.reason !== "proposed" ||
        event.sessionId !== sessionId
      )
        return;
      const request = ++goalListRequestRef.current;
      setError(null);
      void window.mingshen
        .listGoals(sessionId)
        .then((values) => {
          if (
            !active ||
            goalListRequestRef.current !== request ||
            sessionIdRef.current !== sessionId
          )
            return;
          setGoals(values);
          setLoading(false);
          if (
            selectedGoalIdRef.current === null &&
            values.some((goal) => goal.goal.id === event.goalId)
          )
            onSelectedGoalIdChange(event.goalId);
        })
        .catch((cause) => {
          if (
            active &&
            goalListRequestRef.current === request &&
            sessionIdRef.current === sessionId
          ) {
            setError(errorText(cause));
            setLoading(false);
          }
        });
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [onSelectedGoalIdChange, open, sessionId]);

  useEffect(() => {
    let active = true;
    setCompletionDecision(null);
    setCompletionError(null);
    if (!runId || !isTerminalRunStatus(runStatus)) {
      setCompletionLoading(false);
      return () => {
        active = false;
      };
    }
    setCompletionLoading(true);
    void window.mingshen
      .getGoalCompletionDecision(sessionId, runId)
      .then((decision) => {
        if (!active) return;
        setCompletionDecision(decision);
      })
      .catch((cause) => {
        if (active) setCompletionError(errorText(cause));
      })
      .finally(() => {
        if (active) setCompletionLoading(false);
      });
    return () => {
      active = false;
    };
  }, [runId, runStatus, sessionId]);

  useEffect(() => {
    let active = true;
    setManualContext(null);
    setManualError(null);
    setManualSuccess(null);
    if (!selectedGoalId || !runId || !isTerminalRunStatus(runStatus)) return;
    void window.mingshen
      .getGoalManualEvidenceContext(sessionId, runId)
      .then((context) => {
        if (active) setManualContext(context);
      })
      .catch((cause) => {
        if (active) setManualError(errorText(cause));
      });
    return () => {
      active = false;
    };
  }, [runId, runStatus, selectedGoalId, sessionId]);

  const refresh = async (nextSelectedId?: string | null) => {
    const request = ++goalListRequestRef.current;
    const values = await window.mingshen.listGoals(sessionId);
    if (goalListRequestRef.current !== request || sessionIdRef.current !== sessionId) return;
    setGoals(values);
    if (nextSelectedId !== undefined) onSelectedGoalIdChange(nextSelectedId);
  };

  const openCreate = () => {
    setError(null);
    setProposalError(null);
    setPlanError(null);
    setAutoContract(false);
    setAutoContractError(null);
    setDraft(localizeDraft(emptyGoalDraft()));
    setMode("create");
  };

  const openEdit = () => {
    if (!selected) return;
    setError(null);
    setProposalError(null);
    setPlanError(null);
    setAutoContract(false);
    setAutoContractError(null);
    setDraft(goalDraftFromAggregate(selected));
    setMode("edit");
  };

  const openRunningEdit = () => {
    if (!selected || !runId || !runStatus || isTerminalRunStatus(runStatus)) return;
    setError(null);
    setProposalError(null);
    setPlanError(null);
    setAutoContract(false);
    setAutoContractError(null);
    setDraft(goalDraftFromAggregate(selected));
    setMode("running");
  };

  const localizeDraft = (value: GoalDraft): GoalDraft => ({
    ...value,
    objective: tr(value.objective),
    constraints: value.constraints
      .split("\n")
      .map((line) => tr(line))
      .join("\n"),
    criteria: value.criteria.map((criterion) => ({
      ...criterion,
      statement: tr(criterion.statement),
    })),
  });

  const applyTemplate = (kind: GoalTemplateKind | "custom") => {
    setAutoContract(false);
    setAutoContractError(null);
    setPlanError(null);
    setDraft(localizeDraft(kind === "custom" ? emptyGoalDraft() : goalTemplateDraft(kind)));
  };

  const startGoalMode = async () => {
    if (planBusyRef.current || disabled) return;
    const request = ++planRequestRef.current;
    planBusyRef.current = true;
    setPlanBusy(true);
    setPlanError(null);
    try {
      const current = await window.mingshen.getPlanApproval(sessionId);
      if (sessionIdRef.current !== sessionId || planRequestRef.current !== request) return;
      if (current.mode.mode === "plan")
        await window.mingshen.setPlanMode({ sessionId, mode: "autonomous" });
      const updated = await window.mingshen.getPlanApproval(sessionId);
      if (sessionIdRef.current !== sessionId || planRequestRef.current !== request) return;
      setPlanApproval(updated);
      applyTemplate("goal");
      await onPlanContractReady?.();
    } catch (cause) {
      if (sessionIdRef.current === sessionId && planRequestRef.current === request)
        setPlanError(errorText(cause));
    } finally {
      if (sessionIdRef.current === sessionId && planRequestRef.current === request) {
        planBusyRef.current = false;
        setPlanBusy(false);
      }
    }
  };

  const startPlanMode = async () => {
    if (planBusyRef.current || disabled) return;
    const request = ++planRequestRef.current;
    planBusyRef.current = true;
    setPlanBusy(true);
    setPlanError(null);
    try {
      await window.mingshen.setPlanMode({ sessionId, mode: "plan" });
      const updated = await window.mingshen.getPlanApproval(sessionId);
      if (sessionIdRef.current !== sessionId || planRequestRef.current !== request) return;
      setPlanApproval(updated);
      applyTemplate("plan");
      await onPlanContractReady?.();
    } catch (cause) {
      if (sessionIdRef.current === sessionId && planRequestRef.current === request)
        setPlanError(errorText(cause));
    } finally {
      if (sessionIdRef.current === sessionId && planRequestRef.current === request) {
        planBusyRef.current = false;
        setPlanBusy(false);
      }
    }
  };

  const prepareAutomaticContract = () => {
    setAutoContract(true);
    setAutoContractError(null);
    setDraft((current) => ({
      ...current,
      criteria: [
        {
          ...(current.criteria[0] ?? emptyGoalCriterionDraft("manual_confirmation")),
          statement: "",
          verifierKind: "manual_confirmation",
          specJson: "{}",
          mandatory: true,
        },
      ],
    }));
  };

  const generateAutomaticContract = async () => {
    if (!draft.objective.trim() || autoContractBusy) {
      setAutoContractError(tr("请先填写明确目标，再让模型拟定验收合同。"));
      return;
    }
    setAutoContractBusy(true);
    setAutoContractError(null);
    try {
      const result = await window.mingshen.generateGoalContractDraft({
        sessionId,
        objective: draft.objective.trim(),
        constraints: draft.constraints
          .split(/\r?\n/)
          .map((value) => value.trim())
          .filter(Boolean),
      });
      setDraft({
        objective: result.objective,
        constraints: result.constraints.join("\n"),
        criteria: result.acceptanceCriteria.map((criterion, index) => ({
          key: `auto-contract-${index}-${criterion.verifierKind}`,
          statement: criterion.statement,
          verifierKind: criterion.verifierKind,
          specJson: JSON.stringify(criterion.specJson, null, 2),
          mandatory: criterion.mandatory,
        })),
      });
    } catch (cause) {
      setAutoContractError(errorText(cause));
    } finally {
      setAutoContractBusy(false);
    }
  };

  const closeEditor = () => {
    if (busy) return;
    setMode(null);
    setError(null);
  };

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === "create") {
        const input = buildGoalCreateInput(sessionId, draft);
        const created = autoContract
          ? await window.mingshen.proposeGoal(input)
          : await window.mingshen.createGoal(input);
        await refresh(created.goal.id);
      } else if (mode === "running" && selected && runId) {
        const objective = draft.objective.trim();
        if (!objective) throw new Error(tr("请填写目标。"));
        const updated = await window.mingshen.updateRunningGoal({
          sessionId,
          goalId: selected.goal.id,
          expectedRevision: selected.goal.revision,
          expectedUpdatedAt: selected.goal.updatedAt,
          objective,
          constraints: draft.constraints
            .split(/\r?\n/)
            .map((value) => value.trim())
            .filter(Boolean),
        });
        setGoals((current) =>
          current.map((goal) => (goal.goal.id === updated.goal.id ? updated : goal)),
        );
      } else if (mode === "edit" && selected) {
        const updated = await window.mingshen.updateGoal({
          sessionId,
          goalId: selected.goal.id,
          expectedRevision: selected.goal.revision,
          input: buildGoalEditInput(draft),
        });
        await refresh(updated.goal.id);
      }
      setMode(null);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const setStatus = async (action: "pause" | "resume") => {
    if (!selected || busy || proposalBusy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await window.mingshen.setGoalStatus({
        sessionId,
        goalId: selected.goal.id,
        expectedRevision: selected.goal.revision,
        action,
      });
      await refresh(updated.goal.id);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const confirmProposal = async () => {
    if (!selected || disabled || busy || proposalBusy || proposalInFlightRef.current) return;
    let input: ReturnType<typeof buildGoalProposalConfirmationInput>;
    try {
      input = buildGoalProposalConfirmationInput(selected, sessionId);
    } catch (cause) {
      setProposalError(errorText(cause));
      return;
    }

    const requestSessionId = sessionId;
    const requestToken = ++proposalRequestRef.current;
    const isCurrentRequest = () =>
      sessionIdRef.current === requestSessionId && proposalRequestRef.current === requestToken;
    proposalInFlightRef.current = true;
    setProposalBusy(true);
    setProposalError(null);
    setError(null);
    try {
      const confirmed = await window.mingshen.confirmGoalProposal(input);
      if (!isCurrentRequest()) return;
      setGoals((current) =>
        current.map((goal) => (goal.goal.id === confirmed.goal.id ? confirmed : goal)),
      );
    } catch (cause) {
      if (!isCurrentRequest()) return;
      setProposalError(errorText(cause));
      try {
        const values = await window.mingshen.listGoals(requestSessionId);
        if (isCurrentRequest()) setGoals(values);
      } catch {
        // Keep the confirmation error; the next session refresh can repair stale data.
      }
    } finally {
      if (isCurrentRequest()) {
        proposalInFlightRef.current = false;
        setProposalBusy(false);
      }
    }
  };

  const submitManualEvidence = async (
    criterion: AcceptanceCriterion,
    verdict: "passed" | "failed",
    summary: string,
  ) => {
    if (!selected || !runId || !manualContext || manualBusy) return;
    setManualBusy(true);
    setManualError(null);
    setManualSuccess(null);
    try {
      const result = await window.mingshen.submitGoalManualEvidence({
        sessionId,
        goalId: selected.goal.id,
        runId,
        expectedGoalRevision: manualContext.goalRevision,
        expectedAcceptanceContractSha256: manualContext.acceptanceContractSha256,
        criterionId: criterion.id,
        expectedCriterionRevision: criterion.revision,
        verdict,
        summary,
      });
      const decision =
        result.completionDecision ??
        (await window.mingshen.getGoalCompletionDecision(sessionId, runId));
      const context = await window.mingshen.getGoalManualEvidenceContext(sessionId, runId);
      setCompletionDecision(decision && decision.goalId === selected.goal.id ? decision : null);
      setManualContext(context);
      setManualSuccess(tr("人工验收已记录"));
    } catch (cause) {
      setManualError(errorText(cause));
    } finally {
      setManualBusy(false);
    }
  };

  const patchDraft = <Key extends Exclude<keyof GoalDraft, "criteria">>(
    key: Key,
    value: GoalDraft[Key],
  ) => setDraft((current) => ({ ...current, [key]: value }));

  const patchCriterion = (key: string, patch: GoalCriterionPatch) =>
    setDraft((current) => ({
      ...current,
      criteria: updateGoalCriterion(current.criteria, key, patch),
    }));

  const addCriterion = () =>
    setDraft((current) => ({
      ...current,
      criteria: appendGoalCriterion(current.criteria).map((criterion, index) =>
        index >= current.criteria.length
          ? { ...criterion, statement: tr(criterion.statement) }
          : criterion,
      ),
    }));

  const removeCriterion = (key: string) =>
    setDraft((current) => ({ ...current, criteria: removeGoalCriterion(current.criteria, key) }));

  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !panelRef.current) return;
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (
      typeof trigger.getBoundingClientRect !== "function" ||
      typeof panel.getBoundingClientRect !== "function"
    )
      return;

    const place = () => {
      const anchor = trigger.getBoundingClientRect();
      const bounds = panel.getBoundingClientRect();
      const position = goalPanelPlacement({
        anchor,
        panelWidth: bounds.width,
        panelHeight: panel.scrollHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      });
      panel.style.left = `${position.left}px`;
      panel.style.top = `${position.top}px`;
      panel.style.right = "auto";
      panel.style.bottom = "auto";
      panel.style.maxHeight = `${position.maxHeight}px`;
    };

    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(panel);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      observer?.disconnect();
    };
  }, [open]);

  return (
    <div
      className="goal-control"
      data-open={open ? "true" : "false"}
      data-goal-origin={selected?.goal.createdBy}
      data-goal-status={selected?.goal.status}
    >
      <button
        type="button"
        className="goal-control__trigger"
        ref={triggerRef}
        data-testid="goal-control-trigger"
        aria-expanded={open}
        data-active={selected || receiptDecision ? "true" : "false"}
        disabled={disabled && !canEditRunningTarget}
        onClick={() => {
          setOpen((current) => !current);
          setMode(null);
          setError(null);
        }}
      >
        <Target size={14} aria-hidden="true" />
        <span>
          {selected?.goal.objective ?? (receiptDecision ? tr("交付回执") : tr("目标合同"))}
        </span>
        {selected?.goal.createdBy === "agent_proposal" ? (
          <em className="goal-control__origin">
            {goalOriginLabel(selected.goal.createdBy, english)}
          </em>
        ) : null}
        {selected || receiptDecision ? (
          <small data-status={receiptDecision?.deliveryStatus ?? selected?.goal.status}>
            {receiptDecision
              ? completionDeliveryStatusLabel(receiptDecision.deliveryStatus, english)
              : selected
                ? goalDisplayStatusLabel(selected, english)
                : null}
          </small>
        ) : null}
        <ChevronDown size={13} aria-hidden="true" />
      </button>

      {open
        ? createPortal(
            <section
              ref={panelRef}
              className="goal-control__panel"
              data-testid="goal-control-panel"
              aria-label={tr("目标合同")}
            >
              <header className="goal-control__header">
                <div>
                  <Target size={15} aria-hidden="true" />
                  <strong>{tr("目标合同")}</strong>
                </div>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={tr("关闭")}
                  title={tr("关闭")}
                  onClick={() => setOpen(false)}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </header>

              {loading ? (
                <p className="goal-control__status" role="status">
                  <LoaderCircle className="spin" size={14} aria-hidden="true" />
                  {tr("正在读取目标…")}
                </p>
              ) : (
                <>
                  <div className="goal-control__selector">
                    <select
                      data-testid="goal-select"
                      value={selectedGoalId ?? ""}
                      aria-label={tr("选择目标")}
                      disabled={disabled || busy || proposalBusy}
                      onChange={(event) => {
                        setMode(null);
                        onSelectedGoalIdChange(event.target.value || null);
                      }}
                    >
                      <option value="">{tr("不使用持久目标")}</option>
                      {goals.map((goal) => (
                        <option key={goal.goal.id} value={goal.goal.id}>
                          {goal.goal.objective} · {goalDisplayStatusLabel(goal, english)}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn btn--secondary"
                      data-testid="goal-create"
                      disabled={disabled || busy || proposalBusy}
                      onClick={openCreate}
                    >
                      <Plus size={14} aria-hidden="true" />
                      {tr("创建")}
                    </button>
                  </div>

                  {selected && mode === null && isPendingAgentProposal(selected) ? (
                    <GoalProposalReview
                      aggregate={selected}
                      english={english}
                      busy={proposalBusy}
                      disabled={disabled}
                      error={proposalError}
                      onEdit={openEdit}
                      onConfirm={() => void confirmProposal()}
                    />
                  ) : null}

                  {selected && mode === null && !isPendingAgentProposal(selected) ? (
                    <div className="goal-control__summary">
                      <div>
                        <span>{tr("验收")}</span>
                        <strong title={selected.acceptanceCriteria[0]?.statement}>
                          {selected.acceptanceCriteria.length
                            ? tr("{0} 条 · {1}", [
                                selected.acceptanceCriteria.length,
                                selected.acceptanceCriteria[0]?.statement ?? "",
                              ])
                            : tr("未设置")}
                        </strong>
                      </div>
                      <div>
                        <span>{tr("约束")}</span>
                        <strong>{selected.goal.constraints.length}</strong>
                      </div>
                      <div>
                        <span>{tr("版本")}</span>
                        <strong>r{selected.goal.revision}</strong>
                      </div>
                      <div className="goal-control__summary-actions">
                        <button
                          type="button"
                          className="btn btn--secondary"
                          data-testid="goal-edit"
                          disabled={busy || (disabled && !canEditRunningTarget)}
                          onClick={
                            runId && runStatus && !isTerminalRunStatus(runStatus)
                              ? openRunningEdit
                              : openEdit
                          }
                        >
                          <Pencil size={13} aria-hidden="true" />
                          {runId && runStatus && !isTerminalRunStatus(runStatus)
                            ? tr("更新目标")
                            : tr("编辑")}
                        </button>
                        {selected.goal.status === "active" ? (
                          <button
                            type="button"
                            className="btn btn--ghost"
                            data-testid="goal-pause"
                            disabled={disabled || busy}
                            onClick={() => void setStatus("pause")}
                          >
                            <CirclePause size={13} aria-hidden="true" />
                            {tr("暂停")}
                          </button>
                        ) : null}
                        {selected.goal.status === "paused" ? (
                          <button
                            type="button"
                            className="btn btn--ghost"
                            data-testid="goal-resume"
                            disabled={disabled || busy}
                            onClick={() => void setStatus("resume")}
                          >
                            <CirclePlay size={13} aria-hidden="true" />
                            {tr("继续")}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {mode === null ? (
                    <GoalCompletionReceiptStatus
                      runId={runId}
                      decision={receiptDecision}
                      loading={completionLoading}
                      error={completionError}
                      english={english}
                    />
                  ) : null}

                  {selected &&
                  mode === null &&
                  runId &&
                  manualContext &&
                  !receiptDecision &&
                  !completionLoading &&
                  !completionError &&
                  manualCriteria.length ? (
                    <GoalManualConfirmation
                      criteria={manualCriteria}
                      busy={manualBusy || disabled}
                      error={manualError}
                      success={manualSuccess}
                      onSubmit={(criterion, verdict, summary) =>
                        void submitManualEvidence(criterion, verdict, summary)
                      }
                      english={english}
                    />
                  ) : null}

                  {mode ? (
                    <form
                      className="goal-control__form"
                      data-testid="goal-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void save();
                      }}
                    >
                      {mode === "running" ? (
                        <section className="goal-control__running-goal" role="status">
                          <strong>{tr("更新目标并通知当前运行")}</strong>
                          <p>
                            {tr(
                              "运行中可调整目标与约束。保存后会通知模型，变更从下一次请求起生效；已发送的请求和已开始的操作不会改写。实质变更会产生新版本；本轮原验收绑定和证据会保留，但不能用于交付新版本。后续运行需绑定新版本并取得新证据。",
                            )}
                          </p>
                        </section>
                      ) : null}
                      {mode === "create" ? (
                        <>
                          <div className="goal-control__templates" data-testid="goal-templates">
                            <button
                              type="button"
                              className="btn btn--secondary"
                              data-testid="goal-template-goal"
                              disabled={disabled || busy || planBusy}
                              onClick={() => void startGoalMode()}
                            >
                              <Target size={14} aria-hidden="true" />
                              {tr("目标模式")}
                            </button>
                            <button
                              type="button"
                              className="btn btn--secondary"
                              data-testid="goal-template-plan"
                              disabled={disabled || busy || planBusy}
                              onClick={() => void startPlanMode()}
                            >
                              {planBusy ? (
                                <LoaderCircle className="spin" size={14} aria-hidden="true" />
                              ) : (
                                <Pencil size={14} aria-hidden="true" />
                              )}
                              {tr("计划模式")}
                            </button>
                            <button
                              type="button"
                              className="btn btn--secondary"
                              data-testid="goal-template-auto"
                              disabled={disabled || busy || planBusy}
                              onClick={prepareAutomaticContract}
                            >
                              <Bot size={14} aria-hidden="true" />
                              {tr("自动合同")}
                            </button>
                          </div>
                          {planError ? (
                            <p className="goal-control__error" role="alert">
                              {planError}
                            </p>
                          ) : null}
                          <p className="goal-control__mode-note">
                            {tr(
                              "目标模式保存目标合同。计划模式在批准前限制修改并等待计划审批，不改变当前 Agent 配置。",
                            )}
                          </p>
                        </>
                      ) : null}
                      <label>
                        <span>{tr("目标")}</span>
                        <textarea
                          data-testid="goal-objective"
                          value={draft.objective}
                          maxLength={8000}
                          rows={3}
                          onChange={(event) => patchDraft("objective", event.target.value)}
                        />
                      </label>
                      <label>
                        <span>{tr("约束（每行一条）")}</span>
                        <textarea
                          data-testid="goal-constraints"
                          value={draft.constraints}
                          rows={2}
                          onChange={(event) => patchDraft("constraints", event.target.value)}
                        />
                      </label>
                      {mode === "running" ? null : (
                        <>
                          {autoContract ? (
                            <section
                              className="goal-control__auto"
                              data-testid="goal-auto-contract"
                            >
                              <p>
                                {tr(
                                  "模型会依据项目清单推荐候选命令，请先确认命令在当前项目可运行；无法判断时使用人工确认或仅回答。这里不会执行命令或直接激活合同。",
                                )}
                              </p>
                              <button
                                type="button"
                                className="btn btn--secondary"
                                data-testid="goal-auto-draft"
                                disabled={disabled || busy || autoContractBusy}
                                onClick={() => void generateAutomaticContract()}
                              >
                                {autoContractBusy ? (
                                  <LoaderCircle className="spin" size={14} aria-hidden="true" />
                                ) : (
                                  <Bot size={14} aria-hidden="true" />
                                )}
                                {tr("让模型拟定草案")}
                              </button>
                              {autoContractError ? (
                                <p className="goal-control__error" role="alert">
                                  {autoContractError}
                                </p>
                              ) : null}
                            </section>
                          ) : null}
                          <GoalCriteriaEditor
                            criteria={draft.criteria}
                            disabled={disabled || busy}
                            english={english}
                            onChange={patchCriterion}
                            onAdd={addCriterion}
                            onRemove={removeCriterion}
                          />
                          {planAwaitingApproval ? (
                            <section
                              className="goal-control__plan-wait"
                              data-testid="goal-plan-wait"
                            >
                              <strong>{tr("计划模式正在等待审批")}</strong>
                              <p>
                                {tr(
                                  "当前运行应先交付完整计划且不执行修改。请在计划审批界面批准或拒绝；只有批准成功后才会退出 Plan 模式并开始执行。",
                                )}
                              </p>
                            </section>
                          ) : null}
                        </>
                      )}
                      {error ? (
                        <p className="goal-control__error" role="alert">
                          {error}
                        </p>
                      ) : null}
                      <footer className="goal-control__actions">
                        <button
                          type="button"
                          className="btn btn--ghost"
                          disabled={busy}
                          onClick={closeEditor}
                        >
                          {tr("取消")}
                        </button>
                        <button
                          type="submit"
                          className="btn btn--primary"
                          data-testid="goal-save"
                          disabled={
                            busy ||
                            planBusy ||
                            autoContractBusy ||
                            (disabled && !(mode === "running" && canEditRunningTarget))
                          }
                        >
                          {busy ? (
                            <LoaderCircle className="spin" size={14} aria-hidden="true" />
                          ) : (
                            <Check size={14} aria-hidden="true" />
                          )}
                          {tr(
                            mode === "create"
                              ? autoContract
                                ? "保存待确认提议"
                                : "创建目标"
                              : mode === "running"
                                ? "更新并通知当前运行"
                                : "保存目标",
                          )}
                        </button>
                      </footer>
                    </form>
                  ) : null}

                  {!mode && error ? (
                    <p className="goal-control__error" role="alert">
                      {error}
                    </p>
                  ) : null}
                </>
              )}
            </section>,
            document.body,
          )
        : null}
    </div>
  );
}
