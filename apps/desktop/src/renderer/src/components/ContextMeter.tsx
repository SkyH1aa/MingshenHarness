import { ArrowDownToLine, Settings2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ContextUsageView, ModelConfig, ProviderView } from "../../../shared/domain";
import { tr } from "../i18n/index";
import { contextMeterValue } from "../lib/context-meter";
import { useFloatingPanel } from "../lib/use-floating-panel";
import { useTokenSaver } from "../lib/use-token-saver";
import { ContextCountUp } from "./ContextCountUp";
import { ContextUsageGauge } from "./ContextUsageGauge";
import { TokenSaverStats } from "./TokenSaverStats";

export function ContextMeter({
  context,
  model,
  provider,
  running,
  disabled = false,
  canCompact,
  openRequest = 0,
  onCompact,
  onSettings,
  sessionId,
}: {
  sessionId: string;
  context: ContextUsageView | null;
  model: ModelConfig | undefined;
  provider: ProviderView | undefined;
  running: boolean;
  disabled?: boolean;
  canCompact: boolean;
  openRequest?: number;
  onCompact: () => void;
  onSettings: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { snapshot, error } = useTokenSaver(sessionId);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const position = useFloatingPanel(open, trigger, panel, {
    width: 340,
    maxHeight: 560,
    preferAbove: true,
  });
  const valid =
    context && model && context.modelId === model.id && context.providerId === provider?.id;
  const { used, percent, source } = contextMeterValue(context, model, provider);
  const estimated = source === "local" || source === "request";
  const countIdentity = JSON.stringify([sessionId, provider?.id, model?.id, source]);
  const formatK = (count: number) =>
    `${(count / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })}K`;
  useEffect(() => {
    if (openRequest) setOpen(true);
  }, [openRequest]);
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const outside = (event: PointerEvent) => {
      if (
        !panel.current?.contains(event.target as Node) &&
        !trigger.current?.contains(event.target as Node)
      )
        setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  return (
    <>
      <button
        ref={trigger}
        className="context-meter"
        type="button"
        title={tr("查看上下文详情")}
        aria-label={tr("查看上下文详情")}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        CTX{" "}
        <ContextCountUp
          identity={countIdentity}
          value={percent}
          format="percent"
          minimum={percent === 0 && Boolean(used)}
          running={running}
        />
        {source ? ` · ${tr(estimated ? "估算" : "供应商校准")}` : ""}
      </button>
      {open
        ? createPortal(
            <div
              ref={panel}
              className="context-details"
              role="dialog"
              aria-label={tr("上下文详情")}
              style={position}
              onKeyDown={(event) => {
                if (event.key !== "Tab") return;
                const items = [
                  ...(panel.current?.querySelectorAll<HTMLElement>(
                    "button:not(:disabled), summary, [tabindex='0']",
                  ) ?? []),
                ].filter((item) => item.getClientRects().length > 0);
                if (event.shiftKey && document.activeElement === items[0]) {
                  event.preventDefault();
                  items.at(-1)?.focus();
                } else if (!event.shiftKey && document.activeElement === items.at(-1)) {
                  event.preventDefault();
                  items[0]?.focus();
                }
              }}
            >
              <header>
                <strong>{tr("上下文窗口")}</strong>
                <button
                  type="button"
                  className="icon-button icon-button--small"
                  aria-label={tr("关闭")}
                  onClick={() => {
                    setOpen(false);
                    trigger.current?.focus();
                  }}
                >
                  <X size={14} />
                </button>
              </header>
              <div className="context-details__usage">
                {percent !== null && (
                  <ContextUsageGauge percent={percent} label={tr("上下文占用")} motion={!running} />
                )}
                <strong>
                  <ContextCountUp
                    identity={countIdentity}
                    value={used}
                    format="tokens"
                    running={running}
                  />
                </strong>
                <span>/ {model ? formatK(model.contextWindow) : "—"} tokens</span>
              </div>
              <dl>
                <div>
                  <dt>{tr(estimated ? "估算占用" : "已使用")}</dt>
                  <dd>{percent === null ? tr("尚未测量") : `${percent}%`}</dd>
                </div>
                <div>
                  <dt>{tr("计数来源")}</dt>
                  <dd>
                    {source === "provider"
                      ? tr("供应商用量校准")
                      : source === "local"
                        ? tr("本地上下文估算")
                        : source === "request"
                          ? tr("请求估算")
                          : tr("尚未测量")}
                  </dd>
                </div>
                {valid && context.restored ? (
                  <div>
                    <dt>{tr("恢复状态")}</dt>
                    <dd>{tr("已从本地记录恢复")}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>{tr("自动压缩阈值")}</dt>
                  <dd>85%</dd>
                </div>
                {valid && typeof context.summaryTokens === "number" ? (
                  <div>
                    <dt>{tr("其中：历史摘要（估算）")}</dt>
                    <dd>
                      {context.summaryTokens.toLocaleString()} tokens ·{" "}
                      {((context.summaryTokens / model.contextWindow) * 100).toLocaleString(
                        undefined,
                        { maximumFractionDigits: 1 },
                      )}
                      %
                    </dd>
                  </div>
                ) : null}
                <div>
                  <dt>{tr("当前模型")}</dt>
                  <dd>
                    {provider?.name} / {model?.displayName ?? "—"}
                  </dd>
                </div>
                {context?.lastCompactedAt ? (
                  <div>
                    <dt>{tr("上次压缩")}</dt>
                    <dd>{new Date(context.lastCompactedAt).toLocaleString()}</dd>
                  </div>
                ) : null}
              </dl>
              {percent !== null && percent > 100 ? (
                <p role="status">
                  {tr(
                    estimated
                      ? "估算已超过模型窗口；这不是供应商实测用量，实际请求会重新计算。"
                      : "供应商校准用量已超过配置的模型窗口，请检查模型窗口设置。",
                  )}
                </p>
              ) : null}
              {valid && context.notice ? <p>{tr(context.notice)}</p> : null}
              {valid && context.estimateScope === "local" && !context.notice ? (
                <p>
                  {tr(
                    "基于已保存历史和内置提示估算，尚未加载的项目指令与扩展内容可能有差异；下次请求时重新校准。",
                  )}
                </p>
              ) : null}
              {used === null ? (
                <p>{tr("当前模型配置无效时无法计算上下文，请重新选择可用模型。")}</p>
              ) : null}
              <details className="token-saver-context">
                <summary>
                  Token Saver
                  {snapshot?.report ? ` · ${tr("估算减少")} ${snapshot.report.savedPercent}%` : ""}
                </summary>
                {error ? (
                  <p role="alert" className="form-error">
                    {error}
                  </p>
                ) : null}
                {snapshot ? (
                  <TokenSaverStats key={sessionId} snapshot={snapshot} sessionId={sessionId} />
                ) : null}
              </details>
              <footer>
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => {
                    setOpen(false);
                    onSettings();
                  }}
                >
                  <Settings2 size={14} />
                  {tr("压缩设置")}
                </button>
                <button
                  type="button"
                  className="btn btn--secondary"
                  disabled={running || !canCompact}
                  onClick={() => {
                    setOpen(false);
                    onCompact();
                  }}
                >
                  <ArrowDownToLine size={14} />
                  {tr("立即压缩")}
                </button>
              </footer>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
