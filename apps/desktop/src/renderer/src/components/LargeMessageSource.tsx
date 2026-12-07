import { useState } from "react";
import type { SessionMessageTextPage } from "../../../shared/session-catalog";
import { tr } from "../i18n/index";
import { runtimeText } from "../i18n/runtime";

/** Displays message text in bounded, read-only pages without attachment payloads. */
export function LargeMessageSource({
  sessionId,
  messageId,
}: {
  sessionId: string;
  messageId: string;
}) {
  const [page, setPage] = useState<SessionMessageTextPage | null>(null);
  const [offsets, setOffsets] = useState<number[]>([0]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = async (offset: number, previousOffsets: number[]) => {
    setLoading(true);
    setError("");
    try {
      const next = await window.mingshen.getSessionMessageText({ sessionId, messageId, offset });
      setOffsets(previousOffsets);
      setPage(next);
    } catch (cause) {
      setError(runtimeText(cause instanceof Error ? cause.message : String(cause)));
    } finally {
      setLoading(false);
    }
  };

  return (
    <details
      className="large-message-source"
      onToggle={(event) => {
        if (event.currentTarget.open && !page && !loading) void load(0, [0]);
      }}
    >
      <summary>{tr("查看完整文本（分段）")}</summary>
      <p>{tr("显示消息文本；附件保持独立，不展开内部数据。")}</p>
      {error ? <p role="alert">{error}</p> : null}
      {page ? (
        <>
          <p>
            {tr("字符 {0}–{1} / {2}", [
              page.offset + 1,
              page.nextOffset ?? page.totalCharacters,
              page.totalCharacters,
            ])}
          </p>
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: The scrollable source can be read with a keyboard. */}
          <pre tabIndex={0}>{page.text}</pre>
          <div className="large-message-source__controls">
            <button
              className="btn btn--secondary"
              type="button"
              disabled={loading || offsets.length < 2}
              onClick={() => {
                const previous = offsets.slice(0, -1);
                void load(previous.at(-1) ?? 0, previous);
              }}
            >
              {tr("上一段")}
            </button>
            <button
              className="btn btn--secondary"
              type="button"
              disabled={loading || page.nextOffset === null}
              onClick={() => {
                if (page.nextOffset !== null)
                  void load(page.nextOffset, [...offsets, page.nextOffset]);
              }}
            >
              {tr("下一段")}
            </button>
          </div>
        </>
      ) : null}
      {loading ? <p role="status">{tr("正在加载原文…")}</p> : null}
      {error && !page ? (
        <button className="btn btn--secondary" type="button" onClick={() => void load(0, [0])}>
          {tr("重试")}
        </button>
      ) : null}
    </details>
  );
}
