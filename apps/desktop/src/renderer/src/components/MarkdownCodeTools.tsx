import { ListOrdered } from "lucide-react";
import { tr } from "../i18n/index";
import { CopyButton } from "./CopyButton";

export function MarkdownCodeTools({
  text,
  lineNumbers,
  onToggleLineNumbers,
}: {
  text: string;
  lineNumbers: boolean;
  onToggleLineNumbers: () => void;
}) {
  const lineLabel = lineNumbers ? tr("隐藏行号") : tr("显示行号");
  return (
    <span className="markdown-code-actions">
      <button
        className="markdown-code-action markdown-code-action--lines"
        type="button"
        aria-label={lineLabel}
        title={lineLabel}
        aria-pressed={lineNumbers}
        onClick={onToggleLineNumbers}
      >
        <ListOrdered size={14} aria-hidden="true" />
      </button>
      <CopyButton text={text} label={tr("复制代码")} className="markdown-code-action" />
    </span>
  );
}
