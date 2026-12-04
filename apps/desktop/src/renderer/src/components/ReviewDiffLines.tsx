import { useVirtualizer } from "@tanstack/react-virtual";
import { Rows3 } from "lucide-react";
import { useRef, useState } from "react";
import type { FileDiff, FileDiffLine } from "../../../shared/domain";
import type { DiffPresentation } from "../lib/review-diff";

export function ReviewDiffLines({
  diff,
  presentation,
  selected,
  onChoose,
  en,
}: {
  diff: FileDiff;
  presentation: DiffPresentation;
  selected: Set<number>;
  onChoose: (event: React.MouseEvent<HTMLButtonElement>, index: number, line: FileDiffLine) => void;
  en: boolean;
}) {
  const scroll = useRef<HTMLFieldSetElement>(null);
  const [hunk, setHunk] = useState(0);
  const virtual = useVirtualizer({
    count: diff.lines.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 23,
    overscan: 8,
  });
  const long = diff.lines.length > 80;
  const renderLine = (line: FileDiffLine, index: number, top?: number) => (
    <button
      type="button"
      key={index}
      aria-pressed={selected.has(index)}
      aria-label={`${line.oldLine ?? ""} ${line.newLine ?? ""} ${line.text}`}
      data-review-old-line={line.oldLine ?? ""}
      data-review-new-line={line.newLine ?? ""}
      title={
        en ? "Click to select a line; Shift-click to extend" : "点击选择行，Shift 点击扩展选择"
      }
      className={`local-review__line local-review__line--${line.type}${selected.has(index) ? " is-selected" : ""}`}
      style={top === undefined ? undefined : { position: "absolute", top, left: 0 }}
      onClick={(event) => onChoose(event, index, line)}
    >
      <span>{line.oldLine ?? ""}</span>
      <span>{line.newLine ?? ""}</span>
      <code>
        {line.type === "added" ? "+" : line.type === "removed" ? "-" : " "}
        {line.text || " "}
      </code>
    </button>
  );
  return (
    <>
      {presentation.hunks.length > 1 && (
        <label className="local-review__hunks">
          <Rows3 size={13} aria-hidden="true" />
          <span>{en ? "Change block" : "变更块"}</span>
          <select
            value={hunk}
            onChange={(event) => {
              const index = Number(event.target.value);
              setHunk(index);
              const start = presentation.hunks[index]?.index;
              if (start === undefined) return;
              if (long) virtual.scrollToIndex(start, { align: "start" });
              else if (scroll.current) scroll.current.scrollTop = start * 23;
            }}
          >
            {presentation.hunks.map((item, index) => (
              <option key={item.index} value={index}>
                {index + 1} / {presentation.hunks.length} · {en ? "Line" : "行"}{" "}
                {item.newLine ?? item.oldLine}
              </option>
            ))}
          </select>
        </label>
      )}
      <fieldset
        ref={scroll}
        className="local-review__code"
        aria-label={en ? "Selectable diff lines" : "可选择 diff 行"}
      >
        {long ? (
          <div
            style={{
              position: "relative",
              height: virtual.getTotalSize(),
              minWidth: `calc(90px + ${presentation.columns + 1}ch)`,
            }}
          >
            {virtual.getVirtualItems().map((item) => {
              const line = diff.lines[item.index];
              return line ? renderLine(line, item.index, item.start) : null;
            })}
          </div>
        ) : (
          diff.lines.map((line, index) => renderLine(line, index))
        )}
      </fieldset>
    </>
  );
}
