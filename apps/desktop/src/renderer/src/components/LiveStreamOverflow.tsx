import { type ClipboardEvent, memo } from "react";
import "./LiveStreamOverflow.css";

const CompletedChunks = memo(function CompletedChunks({ chunks }: { chunks: readonly string[] }) {
  return chunks.map((text, index) => (
    // Completed blocks never change position or contents within a run.
    // biome-ignore lint/suspicious/noArrayIndexKey: Append-only source blocks have stable indexes.
    <div className="live-stream-source__chunk" key={index}>
      {text}
    </div>
  ));
});

function copySource(event: ClipboardEvent<HTMLDivElement>) {
  const selection = document.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!event.currentTarget.contains(range.commonAncestorContainer)) return;
  // Block layout must not inject newlines into an exact source selection.
  event.clipboardData.setData("text/plain", range.cloneContents().textContent ?? "");
  event.preventDefault();
}

/** Keep selectable source nodes; native content visibility skips offscreen work. */
export function LiveStreamOverflow({
  chunks,
  tail = "",
}: {
  chunks: readonly string[];
  tail?: string | undefined;
}) {
  return (
    <div className="live-stream-source" onCopy={copySource}>
      <CompletedChunks chunks={chunks} />
      <div className="live-stream-source__tail">{tail}</div>
    </div>
  );
}
