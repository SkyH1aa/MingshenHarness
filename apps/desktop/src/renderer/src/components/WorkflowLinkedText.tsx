import { Fragment, memo, useRef, useState } from "react";
import { localLinkMetadata } from "../lib/workflow-evidence";
import { useLocalLinkPreview } from "./SafeLinkPreview";

const linkPattern = /https?:\/\/[^\s<>"'`\u3000-\u303f\uff00-\uffef]+/gi;

function trimProsePunctuation(candidate: string) {
  let parentheses = 0;
  let brackets = 0;
  for (const char of candidate) {
    if (char === "(") parentheses++;
    if (char === ")") parentheses--;
    if (char === "[") brackets++;
    if (char === "]") brackets--;
  }
  let end = candidate.length;
  while (end > 0) {
    const char = candidate.charAt(end - 1);
    if (char === ")" && parentheses < 0) parentheses++;
    else if (char === "]" && brackets < 0) brackets++;
    else if (!",.;!?".includes(char)) break;
    end--;
  }
  return candidate.slice(0, end);
}

function linkRanges(text: string, visibleLength: number) {
  const limit = Math.min(32 * 1024, visibleLength);
  // One-character lookahead distinguishes a complete link from a clipped hostname or path.
  const sample = text.slice(0, limit + 1);
  const ranges: Array<{ start: number; end: number; href: string }> = [];
  for (const match of sample.matchAll(linkPattern)) {
    const start = match.index;
    if (start + match[0].length > limit) break;
    const url = trimProsePunctuation(match[0]);
    const metadata = localLinkMetadata(url);
    if (metadata) ranges.push({ start, end: start + url.length, href: metadata.href });
    if (ranges.length === 32) break;
  }
  return ranges;
}

function LinkedText({ text, ranges }: { text: string; ranges: ReturnType<typeof linkRanges> }) {
  const ref = useRef<HTMLSpanElement>(null);
  const preview = useLocalLinkPreview(ref);
  const [error, setError] = useState("");
  return (
    <span ref={ref} className="workflow-linked-text">
      {ranges.map(({ start, end, href }, index) => (
        <Fragment key={start}>
          {text.slice(ranges[index - 1]?.end ?? 0, start)}
          <a
            href={href}
            onClick={(event) => {
              event.preventDefault();
              setError("");
              void window.mingshen
                .openExternalUrl(href)
                .catch((cause: unknown) => setError(String(cause)));
            }}
          >
            {text.slice(start, end)}
          </a>
        </Fragment>
      ))}
      {text.slice(ranges.at(-1)?.end)}
      {error ? <span role="alert">{error}</span> : null}
      {preview}
    </span>
  );
}

/** Linkify only a bounded excerpt while preserving every character of the returned output. */
export const WorkflowLinkedText = memo(function WorkflowLinkedText({
  text,
  maxLength = text.length,
}: {
  text: string;
  maxLength?: number;
}) {
  const ranges = linkRanges(text, maxLength);
  const excerpt = text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
  return ranges.length ? <LinkedText text={excerpt} ranges={ranges} /> : excerpt;
});
