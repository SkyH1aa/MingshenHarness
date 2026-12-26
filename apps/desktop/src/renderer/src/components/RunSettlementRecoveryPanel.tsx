import { AlertTriangle, CheckCircle2, Clock3, RefreshCw, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  RunSettlementQueueRecoveryState,
  RunSettlementRecoveryView,
} from "../../../shared/run-settlement-recovery";
import { tr } from "../i18n/index";
import { runtimeText } from "../i18n/runtime";
import "./run-settlement-recovery-panel.css";

interface RecoveryDraft {
  reason: string;
  confirmed: boolean;
  notSentConfirmed: boolean;
}

const EMPTY_DRAFT: RecoveryDraft = {
  reason: "",
  confirmed: false,
  notSentConfirmed: false,
};
const PAGE_SIZE = 100;

const QUEUE_STATE_LABELS: Record<RunSettlementQueueRecoveryState, string> = {
  none: "没有待恢复的队列派发",
  ready: "队列可安全继续",
  dispatch_accepted: "派发已绑定运行，可安全清理",
  dispatch_unknown: "派发结果未知，必须独立确认未发送",
};

const PHASE_LABELS: Record<string, string> = {
  pending_effects: "待核对工具与进程副作用",
  tools_settled: "工具副作用已结算",
  processes_settled: "进程已结算",
  office_settled: "Office 交付已结算",
  verification_settled: "验证证据已结算",
  team_settled: "智能体团队已结算",
  claims_settled: "任务认领已结算",
  checkpoint_settled: "检查点已结算",
  runtime_settled: "运行已结算",
  completion_settled: "完成判定已结算",
  session_settled: "会话已结算",
  queue_settled: "队列已结算",
};

function errorMessage(cause: unknown): string {
  return runtimeText(cause instanceof Error ? cause.message : String(cause));
}

function displayTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function requiresNotSentConfirmation(item: RunSettlementRecoveryView): boolean {
  return item.requiresNotSentConfirmation || item.queue.state === "dispatch_unknown";
}

export function RunSettlementRecoveryPanel() {
  const [items, setItems] = useState<RunSettlementRecoveryView[]>([]);
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submittingRunId, setSubmittingRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, RecoveryDraft>>({});
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [expandedRuns, setExpandedRuns] = useState<Set<string>>(new Set());
  const requestId = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++requestId.current;
    setRefreshing(true);
    try {
      const page = await window.mingshen.listRunSettlementRecoveries({
        limit: PAGE_SIZE,
        offset,
      });
      if (request !== requestId.current) return;
      const lastOffset =
        page.total > 0 ? Math.floor((page.total - 1) / page.limit) * page.limit : 0;
      if (offset > lastOffset) {
        setTotal(page.total);
        setOffset(lastOffset);
        return;
      }
      setItems(page.items);
      setTotal(page.total);
      setExpandedRuns((current) => {
        const visible = new Set(page.items.map((item) => item.runId));
        const retained = new Set([...current].filter((runId) => visible.has(runId)));
        if (retained.size === 0 && page.items[0]) retained.add(page.items[0].runId);
        return retained;
      });
      setDrafts((current) => {
        const retained: Record<string, RecoveryDraft> = {};
        for (const item of page.items) {
          const draft = current[item.runId];
          if (draft) retained[item.runId] = draft;
        }
        return retained;
      });
      setFormErrors((current) => {
        const retained: Record<string, string> = {};
        for (const item of page.items) {
          const formError = current[item.runId];
          if (formError) retained[item.runId] = formError;
        }
        return retained;
      });
      setError(null);
    } catch (cause) {
      if (request === requestId.current) setError(errorMessage(cause));
    } finally {
      if (request === requestId.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [offset]);

  useEffect(() => {
    void refresh();
    return () => {
      requestId.current += 1;
    };
  }, [refresh]);

  const updateDraft = (runId: string, patch: Partial<RecoveryDraft>) => {
    setDrafts((current) => ({
      ...current,
      [runId]: { ...(current[runId] ?? EMPTY_DRAFT), ...patch },
    }));
    setFormErrors((current) => {
      if (!current[runId]) return current;
      const next = { ...current };
      delete next[runId];
      return next;
    });
  };

  const resolve = async (item: RunSettlementRecoveryView) => {
    const draft = drafts[item.runId] ?? EMPTY_DRAFT;
    const reason = draft.reason.trim();
    const needsNotSent = requiresNotSentConfirmation(item);
    if (reason.length < 8) {
      setFormErrors((current) => ({
        ...current,
        [item.runId]: tr("请填写至少 8 个字符的核对依据。"),
      }));
      return;
    }
    if (!draft.confirmed) {
      setFormErrors((current) => ({
        ...current,
        [item.runId]: tr("请先确认已核对当前运行和持久化状态。"),
      }));
      return;
    }
    if (needsNotSent && !draft.notSentConfirmed) {
      setFormErrors((current) => ({
        ...current,
        [item.runId]: tr("请独立确认队列中的消息未发送。"),
      }));
      return;
    }
    if (
      needsNotSent &&
      (!item.queue.itemId || !item.queue.requestId || item.queue.state !== "dispatch_unknown")
    ) {
      setFormErrors((current) => ({
        ...current,
        [item.runId]: tr("队列派发证据不完整，已拒绝恢复；请保留现场并刷新。"),
      }));
      return;
    }

    setSubmittingRunId(item.runId);
    setError(null);
    setNotice(null);
    try {
      const result = await window.mingshen.resolveRunSettlementRecovery({
        runId: item.runId,
        expectedRevision: item.revision,
        observedPhase: item.phase,
        reason,
        confirmed: true,
        ...(needsNotSent && item.queue.itemId && item.queue.requestId
          ? {
              queueDispatchNotSent: {
                itemId: item.queue.itemId,
                requestId: item.queue.requestId,
                confirmed: true,
              },
            }
          : {}),
      });
      setNotice(
        result.outcome === "settled"
          ? tr("运行结算已恢复并完成。队列消息未被自动重发。")
          : result.outcome === "active"
            ? tr("阻断已解除，结算正在继续；如仍失败会重新出现在此处。")
            : tr("本次恢复后仍需处理，已重新读取最新结算状态。"),
      );
      setDrafts((current) => {
        const next = { ...current };
        delete next[item.runId];
        return next;
      });
      await refresh();
    } catch (cause) {
      setFormErrors((current) => ({
        ...current,
        [item.runId]: errorMessage(cause),
      }));
    } finally {
      setSubmittingRunId(null);
    }
  };

  const retryAutomatic = async (item: RunSettlementRecoveryView) => {
    setSubmittingRunId(item.runId);
    setError(null);
    setNotice(null);
    try {
      const result = await window.mingshen.retryRunSettlementRecovery({
        runId: item.runId,
        expectedRevision: item.revision,
      });
      setNotice(
        result.outcome === "settled"
          ? tr("自动结算已重新核验持久证据并完成。未知工具副作用和队列消息均未被自动重发。")
          : result.outcome === "needs_reconciliation"
            ? tr("自动重试已定位需要人工核对的精确证据，现已转为恢复项。")
            : tr("自动重试已继续推进，但结算仍未完成；请稍后刷新并查看最新阻断原因。"),
      );
      await refresh();
    } catch (cause) {
      setFormErrors((current) => ({
        ...current,
        [item.runId]: errorMessage(cause),
      }));
    } finally {
      setSubmittingRunId(null);
    }
  };

  return (
    <div className="settings-page run-settlement-recovery">
      <section className="settings-block">
        <div className="settings-block__heading">
          <div>
            <h3>
              <ShieldAlert aria-hidden="true" size={15} />
              {tr("中断结算与安全恢复")}
            </h3>
            <p>
              {tr(
                "这里列出所有仍会阻止发送的持久结算。正常结算可安全重试，人工恢复必须填写观察依据；未知队列派发只能确认未发送，不能重放消息。",
              )}
            </p>
          </div>
          <button
            className="btn btn--secondary"
            type="button"
            disabled={refreshing || submittingRunId !== null}
            onClick={() => void refresh()}
          >
            <RefreshCw aria-hidden="true" className={refreshing ? "is-spinning" : ""} size={14} />
            {refreshing ? tr("正在刷新") : tr("刷新待恢复项")}
          </button>
        </div>

        {notice ? (
          <div className="run-settlement-recovery__notice" role="status">
            <CheckCircle2 aria-hidden="true" size={15} />
            <span>{notice}</span>
          </div>
        ) : null}
        {error ? (
          <div className="run-settlement-recovery__notice run-settlement-recovery__notice--error">
            <AlertTriangle aria-hidden="true" size={15} />
            <div>
              <strong>{tr("无法读取恢复队列")}</strong>
              <p>{error}</p>
            </div>
          </div>
        ) : null}
        {loading && items.length === 0 ? (
          <div className="run-settlement-recovery__loading" role="status">
            <Clock3 aria-hidden="true" size={15} />
            <span>{tr("正在读取持久化结算状态…")}</span>
          </div>
        ) : null}
        {!loading && !error && total === 0 ? (
          <div className="run-settlement-recovery__empty" role="status">
            <CheckCircle2 aria-hidden="true" size={16} />
            <div>
              <strong>{tr("没有未完成的持久结算")}</strong>
              <span>{tr("完全结算的运行不会显示在这里；启动恢复后续出现的记录会重新显示。")}</span>
            </div>
          </div>
        ) : null}

        {items.length > 0 ? (
          <div className="run-settlement-recovery__list">
            {items.map((item) => {
              const draft = drafts[item.runId] ?? EMPTY_DRAFT;
              const needsNotSent = requiresNotSentConfirmation(item);
              const diagnosticOnly = item.reconciliationState === "active";
              const busy = submittingRunId === item.runId;
              const anotherBusy = submittingRunId !== null && !busy;
              return (
                <details
                  className="run-settlement-recovery__item"
                  key={item.runId}
                  open={expandedRuns.has(item.runId)}
                  onToggle={(event) => {
                    if (event.target !== event.currentTarget) return;
                    const open = event.currentTarget.open;
                    setExpandedRuns((current) => {
                      const next = new Set(current);
                      if (open) next.add(item.runId);
                      else next.delete(item.runId);
                      return next;
                    });
                  }}
                >
                  <summary>
                    <span className="run-settlement-recovery__item-icon">
                      <ShieldAlert aria-hidden="true" size={14} />
                    </span>
                    <span className="run-settlement-recovery__item-title">
                      <strong>{item.sessionTitle || item.sessionId}</strong>
                      <code>{item.runId}</code>
                    </span>
                    <span className="run-settlement-recovery__item-state">
                      <strong>{tr(PHASE_LABELS[item.phase] ?? item.phase)}</strong>
                      <small>
                        {item.runtimeStatus ?? tr("运行状态未知")} · {displayTime(item.updatedAt)}
                      </small>
                    </span>
                  </summary>

                  <div className="run-settlement-recovery__body">
                    <dl className="run-settlement-recovery__metadata">
                      <div>
                        <dt>{tr("工作区")}</dt>
                        <dd>{item.workspacePath ?? tr("无工作区")}</dd>
                      </div>
                      <div>
                        <dt>{tr("持久阶段")}</dt>
                        <dd>{tr(PHASE_LABELS[item.phase] ?? item.phase)}</dd>
                      </div>
                      <div>
                        <dt>{tr("终态意图")}</dt>
                        <dd>
                          {item.intendedTerminalStatus} →{" "}
                          {item.resolvedTerminalIntent ?? tr("尚未观察")}
                        </dd>
                      </div>
                      <div>
                        <dt>{tr("账本修订")}</dt>
                        <dd>
                          <code>{item.revision}</code>
                        </dd>
                      </div>
                    </dl>

                    <div className="run-settlement-recovery__explanation">
                      <strong>{tr(diagnosticOnly ? "持久结算诊断" : "为什么需要人工核对")}</strong>
                      <p>{runtimeText(item.reconciliationReason)}</p>
                      {item.blocker ? <small>{runtimeText(item.blocker)}</small> : null}
                    </div>

                    <div className="run-settlement-recovery__queue-state">
                      <strong>{tr("队列证据")}</strong>
                      <span>{tr(QUEUE_STATE_LABELS[item.queue.state])}</span>
                    </div>

                    {needsNotSent ? (
                      <div className="run-settlement-recovery__queue-warning">
                        <AlertTriangle aria-hidden="true" size={16} />
                        <div>
                          <strong>{tr("禁止自动重发这条排队消息")}</strong>
                          <p>
                            {tr(
                              "队列已写入派发标记，但没有找到已接纳的运行。请在应用外核实供应商确实未收到消息；本操作只清除派发标记，正文、附件和配置快照都会保留，自动队列仍保持暂停。",
                            )}
                          </p>
                          <div className="run-settlement-recovery__queue-evidence">
                            <code>item {item.queue.itemId ?? "—"}</code>
                            <code>request {item.queue.requestId ?? "—"}</code>
                            <span>
                              {tr("开始于 {0}", [displayTime(item.queue.startedAt)])} ·{" "}
                              {tr("接纳于 {0}", [displayTime(item.queue.acceptedAt)])}
                            </span>
                            <small>run {item.queue.runId ?? "—"}</small>
                          </div>
                          <small>
                            {tr(
                              "如果无法确认未发送，请不要提交恢复；保留当前记录并检查实际供应商请求。",
                            )}
                          </small>
                        </div>
                      </div>
                    ) : null}

                    {diagnosticOnly && item.canRetryAutomaticRecovery ? (
                      <div
                        className="run-settlement-recovery__diagnostic"
                        data-testid="run-settlement-recovery-automatic"
                        role="status"
                      >
                        <RefreshCw
                          aria-hidden="true"
                          className={busy ? "is-spinning" : ""}
                          size={16}
                        />
                        <div>
                          <strong>{tr("可安全重试自动结算")}</strong>
                          <p>
                            {tr(
                              "Runtime 已进入终态。宿主会先补完成判定所需的持久证据，再重新核验全部工具、进程、交付、认领、完成、会话和队列边界；任何不确定副作用仍会被转为人工恢复，绝不会自动确认成功。",
                            )}
                          </p>
                          {formErrors[item.runId] ? (
                            <p className="form-error" role="alert">
                              {formErrors[item.runId]}
                            </p>
                          ) : null}
                          <div className="run-settlement-recovery__actions">
                            <span>
                              {tr("操作会校验当前账本修订；若记录已变化，请刷新后重新查看。")}
                            </span>
                            <button
                              className="btn btn--secondary"
                              type="button"
                              disabled={busy || anotherBusy}
                              onClick={() => void retryAutomatic(item)}
                            >
                              <RefreshCw
                                aria-hidden="true"
                                className={busy ? "is-spinning" : ""}
                                size={14}
                              />
                              {busy ? tr("正在重试自动结算…") : tr("重试自动结算")}
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : !item.canResume ? (
                      <div
                        className="run-settlement-recovery__diagnostic"
                        data-testid="run-settlement-recovery-diagnostic"
                        role="status"
                      >
                        <Clock3 aria-hidden="true" size={16} />
                        <div>
                          <strong>
                            {tr(diagnosticOnly ? "该运行尚未进入人工恢复" : "当前不能提交恢复")}
                          </strong>
                          <p>
                            {tr(
                              diagnosticOnly
                                ? "账本仍处于正常结算流程。本页仅展示持久化证据，不会强制改写；宿主会继续核对 Runtime、完成判定、会话与队列边界。"
                                : "请先处理上方阻断原因，再刷新本页。本次没有修改结算账本或跳到下一步。",
                            )}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <div
                        className="run-settlement-recovery__form"
                        data-testid="run-settlement-recovery-form"
                      >
                        <label className="field">
                          <span>{tr("核对依据")}</span>
                          <textarea
                            value={draft.reason}
                            maxLength={1024}
                            disabled={busy}
                            aria-label={tr("填写结算恢复核对依据")}
                            placeholder={tr(
                              "例如：检查持久化工具结果和进程退出记录后，确认写盘已完成。",
                            )}
                            onChange={(event) =>
                              updateDraft(item.runId, { reason: event.target.value })
                            }
                          />
                          <small>{draft.reason.length} / 1024</small>
                        </label>
                        <label className="run-settlement-recovery__confirmation">
                          <input
                            type="checkbox"
                            checked={draft.confirmed}
                            disabled={busy}
                            onChange={(event) =>
                              updateDraft(item.runId, { confirmed: event.target.checked })
                            }
                          />
                          <span>
                            {tr(
                              "我已核对当前运行、持久阶段和上述依据；理解恢复可能采用受限终态降级，而不是继续执行未完成的工具。",
                            )}
                          </span>
                        </label>
                        {needsNotSent ? (
                          <label className="run-settlement-recovery__confirmation run-settlement-recovery__confirmation--danger">
                            <input
                              type="checkbox"
                              checked={draft.notSentConfirmed}
                              disabled={busy}
                              onChange={(event) =>
                                updateDraft(item.runId, {
                                  notSentConfirmed: event.target.checked,
                                })
                              }
                            />
                            <span>
                              {tr(
                                "我已单独核实这条精确的队列项和请求 ID 未发送。我理解本次恢复不会重发消息，只会解除未知派发标记。",
                              )}
                            </span>
                          </label>
                        ) : null}
                        {formErrors[item.runId] ? (
                          <p className="form-error" role="alert">
                            {formErrors[item.runId]}
                          </p>
                        ) : null}
                        <div className="run-settlement-recovery__actions">
                          <span>
                            {tr(
                              "提交时会校验账本修订和当前队列头；任何变化都会被拒绝并要求重新核对。",
                            )}
                          </span>
                          <button
                            className="btn btn--danger"
                            type="button"
                            disabled={
                              busy ||
                              anotherBusy ||
                              draft.reason.trim().length < 8 ||
                              !draft.confirmed ||
                              (needsNotSent && !draft.notSentConfirmed)
                            }
                            onClick={() => void resolve(item)}
                          >
                            {busy ? tr("正在恢复…") : tr("确认并恢复结算")}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </details>
              );
            })}
          </div>
        ) : null}

        {total > 0 ? (
          <nav
            className="run-settlement-recovery__pagination"
            data-testid="run-settlement-recovery-pagination"
            aria-label={tr("恢复记录分页")}
          >
            <span>
              {tr("第 {0}–{1} 项，共 {2} 项", [
                String(offset + 1),
                String(Math.min(offset + items.length, total)),
                String(total),
              ])}
            </span>
            <div>
              <button
                className="btn btn--secondary"
                type="button"
                disabled={refreshing || submittingRunId !== null || offset === 0}
                onClick={() => setOffset((current) => Math.max(0, current - PAGE_SIZE))}
              >
                {tr("上一页")}
              </button>
              <button
                className="btn btn--secondary"
                type="button"
                disabled={refreshing || submittingRunId !== null || offset + items.length >= total}
                onClick={() => setOffset((current) => current + PAGE_SIZE)}
              >
                {tr("下一页")}
              </button>
            </div>
          </nav>
        ) : null}
      </section>
    </div>
  );
}
