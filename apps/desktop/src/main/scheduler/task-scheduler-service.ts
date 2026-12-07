import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { AgentTeamRunRecord } from "../../shared/agent-team";
import type {
  CompletionDeliveryStatus,
  CompletionReasonCode,
} from "../../shared/completion-decision";
import type { SessionTodo } from "../../shared/domain";
import { RUNTIME_TERMINAL_STATUSES, type RuntimeRunStatus } from "../../shared/runtime";
import type {
  SchedulerCounts,
  SchedulerEvent,
  SchedulerPage,
  SchedulerQuery,
  SchedulerTask,
  SchedulerTaskDetail,
  SchedulerTaskStatus,
} from "../../shared/scheduler";
import type { PlanStepClaimView } from "../../shared/workbench";
import type { Repository } from "../storage/repository";
import { ensureTaskSchedulerIndexes } from "./task-scheduler-indexes";

type Row = Record<string, unknown>;

export const SCHEDULER_PAGE_LIMIT = 80;
export const SCHEDULER_EVENT_LIMIT = 128;
export const SCHEDULER_CHILD_LIMIT = 80;
export const SCHEDULER_EVENT_BYTE_BUDGET = 2 * 1024 * 1024;
const EVENT_PAYLOAD_LIMIT = 64 * 1024;
const EVENT_SUMMARY_LIMIT = 2_000;
const STEP_LIMIT = 200;
const CLAIM_LIMIT = 128;
const PLAN_METADATA_BYTE_LIMIT = 512 * 1024;
const COUNTS_REFRESH_INTERVAL_MS = 5_000;
const STATUSES = new Set([
  "accepted",
  "preparing",
  "running",
  "waiting_approval",
  "waiting_user",
  "completed",
  "partial",
  "failed",
  "interrupted",
  "blocked_policy",
]);

const text = (value: unknown, maximum = 512): string =>
  typeof value === "string" ? value.replaceAll("\0", "").slice(0, maximum) : "";
const nullableText = (value: unknown, maximum = 512): string | null =>
  typeof value === "string" ? text(value, maximum) : null;
const integer = (value: unknown, fallback = 0): number => {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : fallback;
};
const object = (value: unknown): Row =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
const parse = (value: unknown): Row => {
  try {
    return object(typeof value === "string" ? JSON.parse(value) : value);
  } catch {
    return {};
  }
};
const json = (column: string, path: string): string =>
  `json_extract(case when json_valid(${column}) then ${column} else '{}' end, '${path}')`;

const PARENT_RUN = json("parent.value_json", "$.parentRunId");
const CHILD_COUNT = json("children.value_json", "$.total");
const TEAM_VALUE = "coalesce(team.value_json, parent_team.value_json)";
const EFFECTIVE_STATUS = `(case
  when r.status = 'completed' then case completion.delivery_status
    when 'partial' then 'partial'
    when 'failed' then 'failed'
    when 'blocked' then 'blocked_policy'
    when 'unknown' then 'partial'
    else 'completed'
  end
  else r.status
end)`;
const MODE = `case when team.key is not null or parent_team.key is not null then 'team'
  when s.parent_session_id is not null or coalesce(${CHILD_COUNT}, 0) > 0
    or r.delegated_run_id is not null
    or exists(select 1 from runtime_runs legacy where legacy.delegated_run_id = r.id)
    then 'subagent'
  else 'single' end`;
const COMPLETION_JOIN =
  "left join completion_decisions completion on completion.runtime_run_id = r.id";
const JOINS = `from runtime_runs r join sessions s on s.id = r.session_id
  left join agent_profiles profile on profile.id = s.agent_profile_id
  left join app_settings parent on parent.key = 'scheduler.parentRun.' || r.id
  left join app_settings children on children.key = 'scheduler.children.' || r.id
  left join app_settings team on team.key = 'agentTeams.run.' || r.id
  left join app_settings parent_team on parent_team.key = 'agentTeams.run.' || ${PARENT_RUN}
  ${COMPLETION_JOIN}`;
const COLUMNS = `r.id as run_id, r.session_id, ${EFFECTIVE_STATUS} as status,
  r.status as runtime_status, r.source, r.created_at,
  r.started_at, r.updated_at, r.completed_at, substr(r.terminal_reason, 1, 2000) as terminal_reason,
  substr(s.title, 1, 512) as title, s.agent_mode, s.agent_profile_id,
  substr(s.workspace_path, 1, 2048) as workspace_path, s.parent_session_id,
  substr(profile.name, 1, 240) as agent_name, ${MODE} as mode,
  coalesce(${PARENT_RUN}, (select legacy.id from runtime_runs legacy
    where legacy.delegated_run_id = r.id order by legacy.created_at desc, legacy.id desc limit 1)) as parent_run_id,
  r.delegated_run_id, max(coalesce(${CHILD_COUNT}, 0), r.delegated_run_id is not null) as child_count,
  ${json(TEAM_VALUE, "$.snapshot.teamId")} as team_id,
  substr(${json(TEAM_VALUE, "$.snapshot.teamName")}, 1, 240) as team_name,
  json_array_length(${json(TEAM_VALUE, "$.snapshot.members")}) as team_member_count,
  substr(completion.id, 1, 160) as completion_decision_id,
  completion.delivery_status as completion_delivery_status,
  substr(completion.reason_code, 1, 96) as completion_reason_code,
  substr(completion.created_at, 1, 64) as completion_decided_at`;
// CROSS JOIN keeps sparse relationship keys outermost even before SQLite has collected statistics.
const MODE_CTES = `team_ids as materialized (
  select r.id from app_settings team cross join runtime_runs r on r.id = substr(team.key, 16)
    where team.key >= 'agentTeams.run.' and team.key < 'agentTeams.run/'
  union
  select r.id from app_settings parent
    cross join runtime_runs r on r.id = substr(parent.key, 21)
    join app_settings team on team.key = 'agentTeams.run.' || ${PARENT_RUN}
    where parent.key >= 'scheduler.parentRun.' and parent.key < 'scheduler.parentRun/'
), subagent_ids as materialized (
  select r.id from sessions child indexed by sessions_scheduler_parent_idx
    cross join runtime_runs r on r.session_id = child.id
    where child.parent_session_id is not null
  union select id from runtime_runs indexed by runtime_runs_scheduler_delegated_idx
    where delegated_run_id is not null
  union select delegated_run_id as id
    from runtime_runs indexed by runtime_runs_scheduler_delegated_idx
    where delegated_run_id is not null
  union select substr(children.key, 20) as id from app_settings children
    where children.key >= 'scheduler.children.' and children.key < 'scheduler.children/'
      and coalesce(${CHILD_COUNT}, 0) > 0
)`;
const SEARCH_JOINS = `join sessions s on s.id = r.session_id
  left join agent_profiles profile on profile.id = s.agent_profile_id`;

interface Cursor {
  createdAt: string;
  runId: string;
  signature: string;
}
interface NormalizedQuery {
  mode: string;
  status: string;
  search: string;
  cursor: Cursor | null;
  limit: number;
  signature: string;
}

function normalizeQuery(input: unknown): NormalizedQuery {
  if (input !== undefined && (!input || typeof input !== "object" || Array.isArray(input)))
    throw new Error("Invalid scheduler query.");
  const raw = object(input);
  const mode = raw.mode ?? "all";
  const status = raw.status ?? "all";
  if (!["all", "single", "subagent", "team"].includes(String(mode)))
    throw new Error("Invalid scheduler mode.");
  if (status !== "all" && !STATUSES.has(String(status)))
    throw new Error("Invalid scheduler status.");
  if (raw.search !== undefined && (typeof raw.search !== "string" || raw.search.length > 200))
    throw new Error("Scheduler search is limited to 200 characters.");
  if (raw.limit !== undefined && (!Number.isSafeInteger(raw.limit) || Number(raw.limit) < 1))
    throw new Error("Invalid scheduler page limit.");
  const search = text(raw.search, 200).trim();
  const signature = JSON.stringify([mode, status, search]);
  let cursor: Cursor | null = null;
  if (raw.cursor !== undefined && raw.cursor !== null) {
    if (typeof raw.cursor !== "string" || raw.cursor.length > 2048)
      throw new Error("Invalid scheduler cursor.");
    const parsed = parse(Buffer.from(raw.cursor, "base64url").toString("utf8"));
    if (
      typeof parsed.createdAt !== "string" ||
      parsed.createdAt.length > 64 ||
      typeof parsed.runId !== "string" ||
      !parsed.runId ||
      parsed.runId.length > 240 ||
      parsed.signature !== signature ||
      !Number.isFinite(Date.parse(parsed.createdAt))
    )
      throw new Error("Invalid scheduler cursor or changed filters.");
    cursor = { createdAt: parsed.createdAt, runId: parsed.runId, signature };
  }
  return {
    mode: String(mode),
    status: String(status),
    search,
    cursor,
    signature,
    limit: Math.min(SCHEDULER_PAGE_LIMIT, Number(raw.limit ?? 40)),
  };
}

function eventPreview(row: Row, payload: Row | null): SchedulerEvent {
  const type = text(row.type, 120);
  const activity = object(payload?.activity);
  const statusValue = activity.status ?? payload?.status;
  const status: SchedulerEvent["status"] =
    statusValue === "failed" || type === "run_failed" || type === "runtime.policy_denied"
      ? "error"
      : statusValue === "completed" || type === "run_completed"
        ? "success"
        : statusValue === "running" || type === "run_started"
          ? "running"
          : type.includes("interrupted") || type.includes("approval") || type.includes("question")
            ? "warning"
            : "info";
  const titles: Record<string, string> = {
    "runtime.status": "Run status",
    "runtime.recovered": "Recovered run",
    "runtime.policy_denied": "Policy denied",
    run_started: "Run started",
    run_completed: "Run completed",
    run_failed: "Run failed",
    run_interrupted: "Run interrupted",
    approval_required: "Approval requested",
    approval_decided: "Approval decision",
    question_required: "User input requested",
    user_message: "User request",
    assistant_message: "Assistant response",
    usage: "Token usage",
    workbench_updated: "Plan updated",
  };
  const message = object(payload?.message);
  const parts = Array.isArray(message.parts) ? message.parts : [];
  const firstText = parts.find((part) => object(part).type === "text");
  const childSessionId = nullableText(activity.childSessionId ?? payload?.childSessionId, 240);
  const summary =
    payload === null
      ? "Event content exceeds the scheduler preview budget. Open the conversation for full details."
      : (activity.detail ??
        payload.error ??
        payload.reason ??
        object(payload.approval).summary ??
        object(payload.question).question ??
        object(firstText).text ??
        "");
  return {
    id: integer(row.event_id),
    type,
    createdAt: text(row.created_at, 64),
    status,
    title: text(activity.title ?? titles[type] ?? type, 240),
    summary: text(summary, EVENT_SUMMARY_LIMIT),
    ...(typeof activity.toolName === "string" ? { toolName: text(activity.toolName, 120) } : {}),
    ...(typeof activity.durationMs === "number"
      ? { durationMs: integer(activity.durationMs) }
      : {}),
    ...(childSessionId ? { childSessionId } : {}),
  };
}

export interface TaskSchedulerOptions {
  getTeamRunRecord?: (runId: string) => AgentTeamRunRecord | null;
  now?: () => Date;
  initializeIndexes?: boolean;
}

export class TaskSchedulerService {
  private readonly now: () => Date;
  private readonly countsCache = new Map<
    string,
    { at: number; dirty: boolean; value: SchedulerCounts }
  >();

  constructor(
    private readonly database: DatabaseSync,
    _repository: Repository | null = null,
    private readonly options: TaskSchedulerOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    if (options.initializeIndexes !== false) this.initializeIndexes();
  }

  initializeIndexes(): void {
    // These are derived access paths, not a change to persisted task semantics.
    ensureTaskSchedulerIndexes(this.database);
  }

  invalidate(): void {
    // Visible task rows remain live. Aggregate counters refresh at most once per five seconds.
    for (const cached of this.countsCache.values()) cached.dirty = true;
  }

  list(input?: SchedulerQuery): SchedulerPage {
    const query = normalizeQuery(input);
    const { where, values } = this.filters(query);
    if (query.cursor) {
      where.push("(r.created_at, r.id) < (?, ?)");
      values.push(query.cursor.createdAt, query.cursor.runId);
    }
    const selectionJoins = [
      query.search ? SEARCH_JOINS : "",
      query.status !== "all" ? COMPLETION_JOIN : "",
    ]
      .filter(Boolean)
      .join(" ");
    const rows = this.database
      .prepare(`with ${query.mode === "all" ? "" : `${MODE_CTES},`}
      selected_runs as materialized (
        select r.id from runtime_runs r ${selectionJoins}
        ${where.length ? `where ${where.join(" and ")}` : ""}
        order by r.created_at desc, r.id desc limit ?
      ) select ${COLUMNS} ${JOINS} where r.id in (select id from selected_runs)
      order by r.created_at desc, r.id desc`)
      .all(...values, query.limit + 1) as Row[];
    const hasMore = rows.length > query.limit;
    const tasks = rows.slice(0, query.limit).map((row) => this.mapTask(row));
    const last = tasks.at(-1);
    return {
      tasks,
      hasMore,
      counts: this.counts(query.search),
      generatedAt: this.now().toISOString(),
      nextCursor:
        hasMore && last
          ? Buffer.from(
              JSON.stringify({
                createdAt: last.createdAt,
                runId: last.runId,
                signature: query.signature,
              }),
            ).toString("base64url")
          : null,
    };
  }

  detail(runId: string): SchedulerTaskDetail {
    if (typeof runId !== "string" || !runId || runId.length > 240 || runId.includes("\0"))
      throw new Error("Invalid scheduler run id.");
    const row = this.database.prepare(`select ${COLUMNS} ${JOINS} where r.id = ?`).get(runId) as
      | Row
      | undefined;
    if (!row) throw new Error("Scheduler task was not found.");
    const task = this.mapTask(row);
    const rawEvents = this.database
      .prepare(`select event_id, type, created_at, byte_size
      from runtime_events where run_id = ? order by seq desc limit ?`)
      .all(runId, SCHEDULER_EVENT_LIMIT + 1) as Row[];
    const candidates = rawEvents.slice(0, SCHEDULER_EVENT_LIMIT);
    let remainingBytes = SCHEDULER_EVENT_BYTE_BUDGET;
    const readableIds: number[] = [];
    for (const event of candidates) {
      const bytes = integer(event.byte_size);
      if (bytes <= EVENT_PAYLOAD_LIMIT && bytes <= remainingBytes) {
        readableIds.push(integer(event.event_id));
        remainingBytes -= bytes;
      }
    }
    const payloads = new Map<number, Row>();
    if (readableIds.length) {
      const rows = this.database
        .prepare(`select event_id, payload_json from runtime_events
        where event_id in (${readableIds.map(() => "?").join(",")}) and byte_size <= ?`)
        .all(...readableIds, EVENT_PAYLOAD_LIMIT) as Row[];
      for (const event of rows) payloads.set(integer(event.event_id), parse(event.payload_json));
    }
    const events = candidates
      .map((event) => eventPreview(event, payloads.get(integer(event.event_id)) ?? null))
      .reverse();
    const childSetting = this.database
      .prepare("select substr(value_json, 1, 32768) as value_json from app_settings where key = ?")
      .get(`scheduler.children.${runId}`) as Row | undefined;
    const childLink = parse(childSetting?.value_json);
    const linkedRunIds = Array.isArray(childLink.runIds)
      ? childLink.runIds.filter((id): id is string => typeof id === "string" && id.length <= 240)
      : [];
    if (typeof row.delegated_run_id === "string") linkedRunIds.push(row.delegated_run_id);
    const uniqueChildRunIds = [...new Set(linkedRunIds)];
    const childRunIds = uniqueChildRunIds.slice(-SCHEDULER_CHILD_LIMIT);
    const children = childRunIds.length
      ? (
          this.database
            .prepare(`select ${COLUMNS} ${JOINS}
      where r.id in (${childRunIds.map(() => "?").join(",")}) order by r.created_at, r.id limit ?`)
            .all(...childRunIds, SCHEDULER_CHILD_LIMIT) as Row[]
        ).map((child) => this.mapTask(child))
      : [];
    const latest = this.database
      .prepare(
        "select id from runtime_runs where session_id = ? order by created_at desc, id desc limit 1",
      )
      .get(task.sessionId) as Row | undefined;
    // Session todos represent the current plan; never attach a newer plan to an old run.
    const stepRows =
      latest?.id === runId
        ? (this.database
            .prepare(`select id, substr(content, 1, 4000) as content,
      status, priority, updated_at from session_todos where session_id = ? order by updated_at, id limit ?`)
            .all(task.sessionId, STEP_LIMIT + 1) as Row[])
        : [];
    const metaRow = stepRows.length
      ? (this.database
          .prepare(`select case when length(cast(value_json as blob)) <= ? then value_json else null end
            as value_json from app_settings where key = ?`)
          .get(PLAN_METADATA_BYTE_LIMIT, `workbench.plan.${task.sessionId}`) as Row | undefined)
      : undefined;
    const metadata = parse(metaRow?.value_json);
    const dependencies = object(metadata.dependencies);
    const order = Array.isArray(metadata.order) ? metadata.order.slice(0, STEP_LIMIT) : [];
    const positions = new Map(order.map((id, index) => [id, index]));
    const stepIds = new Set(stepRows.slice(0, STEP_LIMIT).map((step) => text(step.id, 240)));
    const steps: SessionTodo[] = stepRows
      .slice(0, STEP_LIMIT)
      .map((step) => ({
        id: text(step.id, 240),
        content: text(step.content, 4_000),
        status: text(step.status) as SessionTodo["status"],
        priority: text(step.priority) as SessionTodo["priority"],
        updatedAt: text(step.updated_at, 64),
        dependsOn: Array.isArray(dependencies[text(step.id, 240)])
          ? [
              ...new Set(
                (dependencies[text(step.id, 240)] as unknown[]).filter(
                  (id): id is string => typeof id === "string" && stepIds.has(id),
                ),
              ),
            ].slice(0, STEP_LIMIT)
          : [],
      }))
      .sort(
        (left, right) =>
          (positions.get(left.id) ?? STEP_LIMIT) - (positions.get(right.id) ?? STEP_LIMIT),
      );
    const claimRows = this.database
      .prepare(`select id, session_id, generation, step_id,
      owner_session_id, owner_run_id, agent_profile_id, status, lease_until, heartbeat_at,
      attempt, revision, claim_version, created_at, updated_at, completed_at,
      substr(summary, 1, 2000) as summary,
      substr(evidence_json, 1, 16384) as evidence_json,
      bindings.snapshot_id as plan_snapshot_id,
      bindings.snapshot_sha256 as plan_snapshot_sha256,
      bindings.plan_generation as plan_snapshot_generation,
      bindings.plan_revision as plan_snapshot_revision
      from plan_step_claims claims
      left join plan_claim_snapshots bindings on bindings.claim_id = claims.id
      where claims.owner_run_id = ?
      order by claims.created_at desc, claims.id desc limit ?`)
      .all(runId, CLAIM_LIMIT + 1) as Row[];
    const claims = claimRows.slice(0, CLAIM_LIMIT).map((claim) => this.mapClaim(claim));
    return {
      task,
      events,
      children,
      claims,
      steps,
      team:
        this.options.getTeamRunRecord?.(runId) ??
        (task.parentRunId ? this.options.getTeamRunRecord?.(task.parentRunId) : null) ??
        null,
      truncated: {
        events: rawEvents.length > SCHEDULER_EVENT_LIMIT || readableIds.length < candidates.length,
        children: task.childCount > children.length || uniqueChildRunIds.length > children.length,
        steps: stepRows.length > STEP_LIMIT || metaRow?.value_json === null,
        claims: claimRows.length > CLAIM_LIMIT,
      },
    };
  }

  private filters(query: Pick<NormalizedQuery, "mode" | "status" | "search">): {
    where: string[];
    values: SQLInputValue[];
  } {
    const where: string[] = [],
      values: SQLInputValue[] = [];
    if (query.mode === "team") where.push("r.id in (select id from team_ids)");
    else if (query.mode === "subagent")
      where.push("r.id in (select id from subagent_ids)", "r.id not in (select id from team_ids)");
    else if (query.mode === "single")
      where.push(
        "r.id not in (select id from subagent_ids)",
        "r.id not in (select id from team_ids)",
      );
    if (query.status !== "all") {
      where.push(`${EFFECTIVE_STATUS} = ?`);
      values.push(query.status);
    }
    if (query.search) {
      where.push(
        "(instr(lower(s.title), lower(?)) > 0 or instr(lower(profile.name), lower(?)) > 0 or r.id = ?)",
      );
      values.push(query.search, query.search, query.search);
    }
    return { where, values };
  }

  private counts(search: string): SchedulerCounts {
    const now = this.now().getTime();
    const cached = this.countsCache.get(search);
    if (
      cached &&
      (now - cached.at < COUNTS_REFRESH_INTERVAL_MS || (!cached.dirty && now - cached.at < 30_000))
    )
      return { ...cached.value };
    const { where, values } = this.filters({ mode: "all", status: "all", search });
    const searchJoins = search ? SEARCH_JOINS : "";
    const searchWhere = where.length ? `where ${where.join(" and ")}` : "";
    const statusRows = this.database
      .prepare(`select ${EFFECTIVE_STATUS} as status, count(*) as total
      from runtime_runs r ${searchJoins} ${COMPLETION_JOIN} ${searchWhere}
      group by ${EFFECTIVE_STATUS}`)
      .all(...values) as Row[];
    // Count sparse relationships through their key ranges instead of joining settings to every run.
    const modeRow = this.database
      .prepare(`with ${MODE_CTES} select
      (select count(*) from team_ids t cross join runtime_runs r on r.id = t.id
        ${searchJoins} ${searchWhere}) as team,
      (select count(*) from subagent_ids sub cross join runtime_runs r on r.id = sub.id
        left join team_ids t on t.id = r.id ${searchJoins}
        where t.id is null ${where.length ? `and ${where.join(" and ")}` : ""}) as subagent`)
      .get(...values, ...values) as Row;
    const value: SchedulerCounts = {
      total: 0,
      active: 0,
      waiting: 0,
      completed: 0,
      partial: 0,
      failed: 0,
      interrupted: 0,
      team: integer(modeRow.team),
      subagent: integer(modeRow.subagent),
      single: 0,
    };
    for (const row of statusRows) {
      const count = integer(row.total);
      value.total += count;
      if (["accepted", "preparing", "running"].includes(String(row.status))) value.active += count;
      else if (["waiting_approval", "waiting_user"].includes(String(row.status)))
        value.waiting += count;
      else if (row.status === "completed") value.completed += count;
      else if (row.status === "partial") value.partial += count;
      else if (["failed", "blocked_policy"].includes(String(row.status))) value.failed += count;
      else if (row.status === "interrupted") value.interrupted += count;
    }
    value.single = Math.max(0, value.total - value.team - value.subagent);
    if (this.countsCache.size >= 16)
      this.countsCache.delete(this.countsCache.keys().next().value ?? "");
    this.countsCache.set(search, { at: now, dirty: false, value });
    return { ...value };
  }

  private mapTask(row: Row): SchedulerTask {
    const startedAt = nullableText(row.started_at, 64);
    const completedAt = nullableText(row.completed_at, 64);
    const createdAt = text(row.created_at, 64);
    const status = text(row.status) as SchedulerTaskStatus;
    const runtimeStatus = text(row.runtime_status) as RuntimeRunStatus;
    const completionId = nullableText(row.completion_decision_id, 160);
    const completionDeliveryStatus = nullableText(
      row.completion_delivery_status,
      32,
    ) as CompletionDeliveryStatus | null;
    const completionReasonCode = nullableText(
      row.completion_reason_code,
      96,
    ) as CompletionReasonCode | null;
    const completionDecidedAt = nullableText(row.completion_decided_at, 64);
    const end =
      completedAt ??
      (RUNTIME_TERMINAL_STATUSES.has(runtimeStatus)
        ? text(row.updated_at, 64)
        : this.now().toISOString());
    return {
      runId: text(row.run_id, 240),
      sessionId: text(row.session_id, 240),
      title: text(row.title),
      agentMode: row.agent_mode === "work" || row.agent_mode === "chat" ? row.agent_mode : "code",
      mode: row.mode === "team" || row.mode === "subagent" ? row.mode : "single",
      status,
      runtimeStatus,
      completionDecision:
        completionId && completionDeliveryStatus && completionReasonCode && completionDecidedAt
          ? {
              id: completionId,
              deliveryStatus: completionDeliveryStatus,
              reasonCode: completionReasonCode,
              createdAt: completionDecidedAt,
            }
          : null,
      source: text(row.source, 120),
      agentProfileId: text(row.agent_profile_id, 240),
      agentName: text(row.agent_name, 240) || text(row.agent_profile_id, 240),
      parentSessionId: nullableText(row.parent_session_id, 240),
      parentRunId: nullableText(row.parent_run_id, 240),
      workspacePath: nullableText(row.workspace_path, 2048),
      createdAt,
      startedAt,
      updatedAt: text(row.updated_at, 64),
      completedAt,
      durationMs: integer(Date.parse(end) - Date.parse(startedAt ?? createdAt)),
      terminalReason: nullableText(row.terminal_reason, 2_000),
      childCount: integer(row.child_count),
      team:
        typeof row.team_id === "string"
          ? {
              id: text(row.team_id, 240),
              name: text(row.team_name, 240),
              memberCount: integer(row.team_member_count),
            }
          : null,
    };
  }

  private mapClaim(row: Row): PlanStepClaimView {
    let evidence: string[] = [];
    try {
      const parsed: unknown = JSON.parse(text(row.evidence_json, 16384));
      if (Array.isArray(parsed)) evidence = parsed.slice(0, 12).map((item) => text(item, 800));
    } catch {
      /* Invalid persisted evidence is omitted from this bounded preview. */
    }
    return {
      id: text(row.id, 240),
      sessionId: text(row.session_id, 240),
      generation: integer(row.generation),
      planGeneration: integer(row.plan_snapshot_generation, integer(row.generation)),
      stepId: text(row.step_id, 240),
      planSnapshotId: nullableText(row.plan_snapshot_id, 240),
      planSnapshotSha256: nullableText(row.plan_snapshot_sha256, 64),
      planRevision: integer(row.plan_snapshot_revision, integer(row.revision)),
      ownerSessionId: text(row.owner_session_id, 240),
      ownerRunId: text(row.owner_run_id, 240),
      agentProfileId: nullableText(row.agent_profile_id, 240),
      status: text(row.status) as PlanStepClaimView["status"],
      leaseUntil: text(row.lease_until, 64),
      heartbeatAt: text(row.heartbeat_at, 64),
      attempt: integer(row.attempt),
      revision: integer(row.revision),
      claimVersion: integer(row.claim_version),
      summary: text(row.summary, 2_000),
      evidence,
      createdAt: text(row.created_at, 64),
      updatedAt: text(row.updated_at, 64),
      completedAt: nullableText(row.completed_at, 64),
    };
  }
}
