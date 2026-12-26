import { ChevronLeft, ChevronRight, History, Pause, Play } from "lucide-react";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type {
  SessionView,
  TrajectoryEvent,
  TrajectoryPayloadPage,
  TrajectoryView,
} from "../../../shared/domain";
import { loadTrajectoryHeaders } from "../../../shared/trajectory-views";
import { tr } from "../i18n/index";
import { runtimeText } from "../i18n/runtime";
import { RuntimeHistorySessionPicker } from "./RuntimeHistorySessionPicker";
import { SnapshotSettings } from "./SnapshotSettings";

const RUN_PAGE = 40;
const SnapshotPanel = memo(SnapshotSettings);

function EventDetails({ event }: { event: TrajectoryEvent }) {
  const { sessionId, runId, id } = event;
  const [detail, setDetail] = useState<TrajectoryPayloadPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);
  const [page, setPage] = useState(0);
  const load = useCallback(() => {
    const request = ++requestId.current;
    setError(null);
    setDetail(null);
    void window.mingshen
      .getTrajectoryPayload(sessionId, runId, id, page)
      .then((payload) => {
        if (request !== requestId.current) return;
        if (page === 0 && !payload.hasMore) {
          try {
            const pretty = JSON.stringify(JSON.parse(payload.text), null, 2);
            if (pretty.length <= 64 * 1024) return setDetail({ text: pretty, hasMore: false });
          } catch {
            // Keep damaged legacy data inspectable as raw text.
          }
        }
        setDetail(payload);
      })
      .catch((cause) => {
        if (request === requestId.current)
          setError(cause instanceof Error ? cause.message : String(cause));
      });
  }, [sessionId, runId, id, page]);
  useEffect(() => {
    load();
    return () => {
      requestId.current += 1;
    };
  }, [load]);
  if (error !== null)
    return (
      <div className="form-error">
        {error}
        <button className="btn btn--ghost" type="button" onClick={load}>
          {tr("重试")}
        </button>
      </div>
    );
  if (detail === null) return <span role="status">{tr("正在加载记录")}</span>;
  return (
    <>
      <pre>{detail.text}</pre>
      {page > 0 || detail.hasMore ? (
        <div className="trajectory-playback">
          <button
            className="btn btn--ghost"
            type="button"
            title={tr("上一页")}
            aria-label={tr("上一页")}
            disabled={!page}
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft aria-hidden="true" size={14} />
          </button>
          <code>{page + 1}</code>
          <button
            className="btn btn--ghost"
            type="button"
            title={tr("下一页")}
            aria-label={tr("下一页")}
            disabled={!detail.hasMore}
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight aria-hidden="true" size={14} />
          </button>
        </div>
      ) : null}
    </>
  );
}

const EventRow = memo(function EventRow({ event }: { event: TrajectoryEvent }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>
          <span>{runtimeText(event.summary)}</span>
          <time>{new Date(event.createdAt).toLocaleTimeString()}</time>
        </summary>
        {open ? <EventDetails event={event} /> : null}
      </details>
    </li>
  );
});

function summaryEntries(summaries: string[]) {
  const occurrences = new Map<string, number>();
  return summaries.map((text) => {
    const occurrence = (occurrences.get(text) ?? 0) + 1;
    occurrences.set(text, occurrence);
    return { id: `${text}:${occurrence}`, text };
  });
}

export function RuntimeHistorySettings({
  sessions,
  activeSessionId,
}: {
  sessions: SessionView[];
  activeSessionId: string | null;
}) {
  const [sessionId, setSessionId] = useState(activeSessionId ?? sessions[0]?.id ?? "");
  const [trajectories, setTrajectories] = useState<TrajectoryView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [playbackRunId, setPlaybackRunId] = useState<string | null>(null);
  const [playbackIndex, setPlaybackIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [runLimit, setRunLimit] = useState(RUN_PAGE);
  const search = useDeferredValue(query.trim().toLocaleLowerCase());
  const filtered = useMemo(() => {
    if (!search) return trajectories;
    return trajectories.filter((run) =>
      `${run.runId} ${run.startedAt} ${run.stepSummaries.join(" ")}`
        .toLocaleLowerCase()
        .includes(search),
    );
  }, [trajectories, search]);
  const [expandedRuns, setExpandedRuns] = useState<Set<string>>(new Set());
  const [expandedSummaries, setExpandedSummaries] = useState<Set<string>>(new Set());
  const [eventLimits, setEventLimits] = useState<Record<string, number>>({});
  const requestId = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++requestId.current;
    setError(null);
    if (!sessionId) {
      setTrajectories([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const nextTrajectories = await loadTrajectoryHeaders(
        (cursor) => window.mingshen.listTrajectoryHeaders(sessionId, cursor),
        () => request === requestId.current,
      );
      if (request !== requestId.current) return;
      setTrajectories(nextTrajectories);
    } catch (cause) {
      if (request !== requestId.current) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    setTrajectories([]);
    setRunLimit(RUN_PAGE);
    setPlaybackRunId(null);
    setPlaybackIndex(0);
    setExpandedRuns(new Set());
    setExpandedSummaries(new Set());
    setEventLimits({});
    void refresh();
    return () => {
      requestId.current += 1;
    };
  }, [refresh]);

  useEffect(() => {
    if (!playbackRunId) {
      return;
    }
    const run = trajectories.find((item) => item.runId === playbackRunId);
    if (!run || playbackIndex >= run.events.length - 1) {
      return;
    }
    const timer = window.setTimeout(() => setPlaybackIndex((current) => current + 1), 700);
    return () => window.clearTimeout(timer);
  }, [playbackIndex, playbackRunId, trajectories]);

  const exportRun = async (runId: string, format: "markdown" | "json") => {
    const request = requestId.current;
    try {
      await window.mingshen.exportTrajectory(sessionId, runId, format);
    } catch (cause) {
      if (request === requestId.current) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    }
  };

  return (
    <div className="settings-page runtime-history-settings">
      <section className="settings-block">
        <div className="settings-block__heading">
          <div>
            <h3>{tr("\u8FD0\u884C\u8F68\u8FF9\u4E0E\u6587\u4EF6\u5FEB\u7167")}</h3>
            <p>
              {tr(
                "每轮 Agent 运行记录真实事件；可设置首次修改前的自动快照，或用 /snapshot 手动创建。",
              )}
            </p>
          </div>
        </div>
        <div className="runtime-history-split">
          <SnapshotPanel />
          <div>
            <h4>
              <History aria-hidden="true" size={14} />
              {tr("\u8FD0\u884C\u8F68\u8FF9")}
            </h4>
            <RuntimeHistorySessionPicker
              sessions={sessions}
              value={sessionId}
              onChange={setSessionId}
            />
            {loading ? (
              <p className="quiet-copy" role="status">
                {tr("正在加载记录")}
              </p>
            ) : null}
            {error ? (
              <div className="form-error">
                {error}
                {!trajectories.length ? (
                  <button className="btn btn--ghost" type="button" onClick={() => void refresh()}>
                    {tr("重试")}
                  </button>
                ) : null}
              </div>
            ) : null}
            <label className="field catalog-search">
              <span>{tr("筛选记录")}</span>
              <input
                type="search"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setRunLimit(RUN_PAGE);
                }}
              />
            </label>
            <div className="runtime-history-list">
              {filtered.slice(0, runLimit).map((trajectory) => (
                <details
                  className="trajectory-row"
                  key={trajectory.runId}
                  open={expandedRuns.has(trajectory.runId)}
                  onToggle={(event) => {
                    if (event.target !== event.currentTarget) return;
                    const open = event.currentTarget.open;
                    if (!open && playbackRunId === trajectory.runId) setPlaybackRunId(null);
                    setExpandedRuns((current) => {
                      const next = new Set(current);
                      if (open) next.add(trajectory.runId);
                      else next.delete(trajectory.runId);
                      return next;
                    });
                  }}
                >
                  <summary>
                    <span>{new Date(trajectory.startedAt).toLocaleString()}</span>
                    <small>
                      {trajectory.events.length}
                      {tr("\u4E2A\u6B65\u9AA4")}
                    </small>
                  </summary>
                  {expandedRuns.has(trajectory.runId) ? (
                    <>
                      <div className="trajectory-playback">
                        <button
                          className="btn btn--secondary"
                          type="button"
                          onClick={() => {
                            if (playbackRunId === trajectory.runId) {
                              setPlaybackRunId(null);
                            } else {
                              setPlaybackRunId(trajectory.runId);
                              setPlaybackIndex(0);
                            }
                          }}
                        >
                          {playbackRunId === trajectory.runId ? (
                            <Pause aria-hidden="true" size={13} />
                          ) : (
                            <Play aria-hidden="true" size={13} />
                          )}
                          {playbackRunId === trajectory.runId
                            ? tr("\u6682\u505C\u56DE\u653E")
                            : tr("\u56DE\u653E")}
                        </button>
                        {playbackRunId === trajectory.runId ? (
                          <code>
                            {Math.min(playbackIndex + 1, trajectory.events.length)} /{" "}
                            {trajectory.events.length}
                          </code>
                        ) : null}
                        <button
                          className="btn btn--ghost"
                          type="button"
                          onClick={() => void exportRun(trajectory.runId, "markdown")}
                        >
                          {tr("\u5BFC\u51FA Markdown")}
                        </button>
                        <button
                          className="btn btn--ghost"
                          type="button"
                          onClick={() => void exportRun(trajectory.runId, "json")}
                        >
                          {tr("\u5BFC\u51FA JSON")}
                        </button>
                      </div>
                      {trajectory.stepSummaries.length > 0 ? (
                        <details
                          className="trajectory-summary"
                          open={expandedSummaries.has(trajectory.runId)}
                          onToggle={(event) => {
                            event.stopPropagation();
                            const open = event.currentTarget.open;
                            setExpandedSummaries((current) => {
                              const next = new Set(current);
                              if (open) next.add(trajectory.runId);
                              else next.delete(trajectory.runId);
                              return next;
                            });
                          }}
                        >
                          <summary>
                            {tr("步骤摘要（{0}）", [trajectory.stepSummaries.length])}
                          </summary>
                          {expandedSummaries.has(trajectory.runId) ? (
                            <div className="trajectory-steps">
                              {summaryEntries(
                                trajectory.stepSummaries.slice(
                                  0,
                                  eventLimits[trajectory.runId] ?? 100,
                                ),
                              ).map((summary) => (
                                <span key={summary.id}>{runtimeText(summary.text)}</span>
                              ))}
                            </div>
                          ) : null}
                        </details>
                      ) : null}
                      <ol>
                        {trajectory.events
                          .slice(
                            0,
                            playbackRunId === trajectory.runId
                              ? playbackIndex + 1
                              : (eventLimits[trajectory.runId] ?? 100),
                          )
                          .map((event) => (
                            <EventRow key={event.id} event={event} />
                          ))}
                      </ol>
                      {playbackRunId !== trajectory.runId &&
                      (eventLimits[trajectory.runId] ?? 100) < trajectory.events.length ? (
                        <button
                          className="btn btn--ghost"
                          type="button"
                          onClick={() =>
                            setEventLimits((current) => ({
                              ...current,
                              [trajectory.runId]: (current[trajectory.runId] ?? 100) + 100,
                            }))
                          }
                        >
                          {tr("显示更多步骤")}
                        </button>
                      ) : null}
                    </>
                  ) : null}
                </details>
              ))}
              {filtered.length > runLimit ? (
                <button
                  className="btn btn--ghost"
                  type="button"
                  onClick={() => setRunLimit((n) => n + RUN_PAGE)}
                >
                  {tr("显示更多（还有 {0} 个）", [filtered.length - runLimit])}
                </button>
              ) : null}
              {!loading && !error && filtered.length === 0 ? (
                <p className="quiet-copy">
                  {tr(trajectories.length ? "没有匹配的记录" : "还没有运行轨迹。")}
                </p>
              ) : null}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
