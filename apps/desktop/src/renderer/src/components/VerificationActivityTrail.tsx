import {
  CircleHelp,
  LoaderCircle,
  type LucideIcon,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import type { VerificationCommandStatus } from "../../../shared/verification";
import type { VerificationActivityView } from "../../../shared/verification-activity";
import { getLocale, tr, useLocale } from "../i18n/index";
import "./VerificationActivityTrail.css";

function statusPresentation(
  status: VerificationCommandStatus,
  english: boolean,
): { label: string; Icon: LucideIcon; active: boolean } {
  switch (status) {
    case "queued":
      return { label: english ? "Queued" : "排队", Icon: LoaderCircle, active: true };
    case "running":
      return { label: english ? "Running" : "运行", Icon: LoaderCircle, active: true };
    case "passed":
      return { label: english ? "Passed" : "通过", Icon: ShieldCheck, active: false };
    case "failed":
      return { label: english ? "Failed" : "失败", Icon: XCircle, active: false };
    case "cancelled":
      return { label: english ? "Cancelled" : "已取消", Icon: XCircle, active: false };
    case "blocked":
      return { label: english ? "Blocked" : "阻塞", Icon: ShieldAlert, active: false };
    case "unknown":
      return { label: english ? "Unknown" : "未知", Icon: CircleHelp, active: false };
  }
}

export function VerificationActivityTrail({
  activities,
}: {
  activities: readonly VerificationActivityView[];
}) {
  useLocale();
  const english = getLocale() === "en";
  if (activities.length === 0) return null;
  return (
    <section
      className="workflow-verification"
      data-testid="workflow-verification"
      aria-label={tr("验收活动")}
    >
      <header className="workflow-verification__heading">
        <ShieldCheck size={13} aria-hidden="true" />
        <strong>{tr("验收活动")}</strong>
        <span>{activities.length}</span>
      </header>
      <div className="workflow-verification__list">
        {activities.map((activity) => {
          const status = activity.receipt?.status ?? activity.status;
          const presentation = statusPresentation(status, english);
          const title = activity.label || activity.commandPreview || activity.commandId;
          return (
            <div
              className="workflow-verification__row"
              data-status={status}
              data-testid="workflow-verification-row"
              key={activity.commandId}
            >
              <span className="workflow-verification__icon" aria-hidden="true">
                <presentation.Icon className={presentation.active ? "spin" : undefined} size={13} />
              </span>
              <div className="workflow-verification__body">
                <strong title={title}>{title}</strong>
                <code title={activity.commandPreview}>{activity.commandPreview}</code>
                {activity.receipt?.summary ? (
                  <small title={activity.receipt.summary}>
                    {activity.receipt.summary}
                    {activity.receipt.summaryTruncated ? "..." : ""}
                  </small>
                ) : null}
              </div>
              <span className="workflow-verification__status">{presentation.label}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
