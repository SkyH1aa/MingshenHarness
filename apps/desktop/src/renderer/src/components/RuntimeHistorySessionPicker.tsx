import { ChevronLeft, ChevronRight } from "lucide-react";
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { SessionView } from "../../../shared/domain";
import type { SessionPage } from "../../../shared/session-catalog";
import { tr, useLocale } from "../i18n/index";
import {
  HISTORY_SESSION_PAGE_SIZE,
  type HistorySessionOption,
  type HistorySessionRepositorySource,
  type HistorySessionSource,
  isCurrentHistorySessionPage,
  loadHistorySessionPage,
  mergeHistorySessionOptions,
  readExtraHistorySessionPage,
} from "../lib/history-session-picker";

interface RuntimeHistorySessionPickerProps {
  sessions: SessionView[];
  value: string;
  onChange: (id: string) => void;
}

interface PagingState {
  source: HistorySessionSource;
  query: string;
  archived: boolean;
  cursors: (string | null)[];
  index: number;
}

const SEARCH_DELAY_MS = 200;
const labelStyle = { color: "var(--muted)", fontSize: 12 } as const;
const pagingStyle = {
  display: "flex",
  alignItems: "center",
  flexWrap: "wrap",
  gap: 8,
} as const;

function optionLabel(option: HistorySessionOption): string {
  const marks: string[] = [];
  if (option.synthetic) marks.push(tr("当前会话"));
  if (option.agentMode === "chat") marks.push("Chat");
  if (option.archived) marks.push(tr("已归档"));
  if (option.child) marks.push(tr("子 Agent"));
  return marks.length ? `${option.title} · ${marks.join(" · ")}` : option.title;
}

export const RuntimeHistorySessionPicker = memo(function RuntimeHistorySessionPicker({
  sessions,
  value,
  onChange,
}: RuntimeHistorySessionPickerProps) {
  useLocale();
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [archived, setArchived] = useState(false);
  const [source, setSource] = useState<HistorySessionSource>("workspace");
  const [paging, setPaging] = useState<PagingState>({
    source: "workspace",
    query: "",
    archived: false,
    cursors: [null],
    index: 0,
  });
  const [loaded, setLoaded] = useState<{
    scope: string;
    index: number;
    page: SessionPage;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);
  const selectId = useId();
  const searchId = useId();
  const sourceId = useId();
  const scopeId = useId();

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const activePaging =
    paging.source === source && paging.query === debouncedQuery && paging.archived === archived
      ? paging
      : {
          source,
          query: debouncedQuery,
          archived,
          cursors: [null] as (string | null)[],
          index: 0,
        };
  const cursor = activePaging.cursors[activePaging.index] ?? null;
  const scope = `${source}\u0000${archived ? "archived" : "active"}\u0000${debouncedQuery}`;
  const extraPage = useMemo(
    () =>
      source === "extra"
        ? readExtraHistorySessionPage(sessions, {
            query: debouncedQuery,
            archived,
            cursor,
          })
        : null,
    [archived, cursor, debouncedQuery, sessions, source],
  );
  const currentRepositoryPage = isCurrentHistorySessionPage(loaded, scope, activePaging.index);
  const visiblePage = source === "extra" ? extraPage : currentRepositoryPage ? loaded.page : null;

  const fetchPage = useCallback(
    (
      requestScope: string,
      requestIndex: number,
      requestCursor: string | null,
      requestQuery: string,
      requestArchived: boolean,
      requestSource: HistorySessionRepositorySource,
    ) => {
      const request = ++requestId.current;
      setLoading(true);
      setError(null);
      void loadHistorySessionPage(window.mingshen, {
        query: requestQuery,
        archived: requestArchived,
        source: requestSource,
        cursor: requestCursor,
      })
        .then((page) => {
          if (request !== requestId.current) return;
          setLoaded({ scope: requestScope, index: requestIndex, page });
        })
        .catch((cause) => {
          if (request !== requestId.current) return;
          setError(cause instanceof Error ? cause.message : String(cause));
        })
        .finally(() => {
          if (request === requestId.current) setLoading(false);
        });
    },
    [],
  );

  useEffect(() => {
    if (source === "extra") {
      setLoading(false);
      setError(null);
      return;
    }
    fetchPage(scope, activePaging.index, cursor, debouncedQuery, archived, source);
    return () => {
      requestId.current += 1;
    };
  }, [activePaging.index, archived, cursor, debouncedQuery, fetchPage, scope, source]);

  const options = useMemo(
    () => mergeHistorySessionOptions(sessions, visiblePage?.sessions ?? [], value),
    [sessions, value, visiblePage],
  );
  const pageStart = activePaging.index * HISTORY_SESSION_PAGE_SIZE;
  const pageEnd = pageStart + (visiblePage?.sessions.length ?? 0);
  const previous = () => {
    if (activePaging.index === 0) return;
    setPaging({ ...activePaging, index: activePaging.index - 1 });
  };
  const next = () => {
    const nextCursor = visiblePage?.nextCursor;
    if ((source !== "extra" && !currentRepositoryPage) || !nextCursor) return;
    const cursors = activePaging.cursors.slice(0, activePaging.index + 1);
    cursors.push(nextCursor);
    setPaging({ ...activePaging, cursors, index: activePaging.index + 1 });
  };

  return (
    <div className="field runtime-history-session">
      <label htmlFor={selectId} style={labelStyle}>
        {tr("选择会话")}
      </label>
      <select
        id={selectId}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={options.length === 0}
      >
        {value ? null : <option value="">{tr("未选择会话")}</option>}
        {options.map((option) => (
          <option value={option.id} key={option.id}>
            {optionLabel(option)}
          </option>
        ))}
      </select>
      <label htmlFor={searchId} style={labelStyle}>
        {tr("搜索会话")}
      </label>
      <input
        id={searchId}
        type="search"
        value={query}
        placeholder={tr("搜索会话")}
        onChange={(event) => setQuery(event.target.value)}
      />
      <label htmlFor={sourceId} style={labelStyle}>
        {tr("来源")}
      </label>
      <select
        id={sourceId}
        value={source}
        onChange={(event) => {
          const nextSource = event.target.value;
          if (nextSource === "workspace" || nextSource === "chat" || nextSource === "extra")
            setSource(nextSource);
        }}
      >
        <option value="workspace">Code / Work</option>
        <option value="chat">Chat</option>
        <option value="extra">{`${tr("本地会话")} · Chat / ${tr("子 Agent")}`}</option>
      </select>
      <label htmlFor={scopeId} style={labelStyle}>
        {tr("会话范围")}
      </label>
      <select
        id={scopeId}
        value={archived ? "archived" : "active"}
        onChange={(event) => setArchived(event.target.value === "archived")}
      >
        <option value="active">{tr("未归档")}</option>
        <option value="archived">{tr("已归档")}</option>
      </select>
      <div style={pagingStyle}>
        <button
          className="btn btn--ghost"
          type="button"
          title={tr("上一页")}
          aria-label={tr("上一页")}
          disabled={activePaging.index === 0 || loading}
          onClick={previous}
        >
          <ChevronLeft aria-hidden="true" size={14} />
        </button>
        <span className="quiet-copy" role="status" aria-live="polite">
          {loading
            ? tr("正在加载记录")
            : visiblePage && visiblePage.sessions.length > 0
              ? `${pageStart + 1}–${pageEnd} / ${visiblePage.total}`
              : debouncedQuery
                ? tr("没有匹配的会话。")
                : tr("暂无会话。")}
        </span>
        <button
          className="btn btn--ghost"
          type="button"
          title={tr("下一页")}
          aria-label={tr("下一页")}
          disabled={!visiblePage?.nextCursor || loading}
          onClick={next}
        >
          <ChevronRight aria-hidden="true" size={14} />
        </button>
        {error ? (
          <button
            className="btn btn--ghost"
            type="button"
            onClick={() => {
              if (source === "extra") return;
              fetchPage(scope, activePaging.index, cursor, debouncedQuery, archived, source);
            }}
          >
            {tr("重试")}
          </button>
        ) : null}
      </div>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
});
