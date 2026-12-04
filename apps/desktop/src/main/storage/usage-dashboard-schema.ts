export const USAGE_SUM_COLUMNS = [
  "request_count",
  "reported_count",
  "unknown_count",
  "partial_count",
  "failed_count",
  "input_tokens",
  "input_reports",
  "output_tokens",
  "output_reports",
  "total_tokens",
  "total_reports",
  "cached_tokens",
  "cached_reports",
  "creation_tokens",
  "creation_reports",
] as const;

const measured =
  "(input_tokens is not null or output_tokens is not null or total_tokens is not null)";
export const USAGE_REQUEST_EXPRESSIONS = {
  request_count: "1",
  reported_count: `case when ${measured} then 1 else 0 end`,
  unknown_count: `case when ${measured} then 0 else 1 end`,
  partial_count: `case when ${measured} and (input_tokens is null or output_tokens is null) then 1 else 0 end`,
  failed_count: "1-completed",
  input_tokens: "coalesce(input_tokens,0)",
  input_reports: "input_tokens is not null",
  output_tokens: "coalesce(output_tokens,0)",
  output_reports: "output_tokens is not null",
  total_tokens: "coalesce(total_tokens,input_tokens+output_tokens,input_tokens,output_tokens,0)",
  total_reports: `case when ${measured} then 1 else 0 end`,
  cached_tokens: "coalesce(cached_tokens,0)",
  cached_reports: "cached_tokens is not null",
  creation_tokens: "coalesce(creation_tokens,0)",
  creation_reports: "creation_tokens is not null",
} satisfies Record<(typeof USAGE_SUM_COLUMNS)[number], string>;

function requestExpression(column: (typeof USAGE_SUM_COLUMNS)[number], prefix = ""): string {
  return USAGE_REQUEST_EXPRESSIONS[column].replace(
    /\b(input_tokens|output_tokens|total_tokens|cached_tokens|creation_tokens|completed)\b/g,
    `${prefix}$1`,
  );
}

export function usageAggregateSql(alias = ""): string {
  return USAGE_SUM_COLUMNS.map(
    (column) =>
      `coalesce(sum(${alias ? `case when ${alias}request_id is null then 0 else (${requestExpression(column, alias)}) end` : requestExpression(column)}),0) as ${column}`,
  ).join(",\n");
}

const rollupColumns = [
  ...USAGE_SUM_COLUMNS,
  "legacy_requests",
  "legacy_sessions",
  "legacy_invalid_sessions",
];
const definitions = USAGE_SUM_COLUMNS.map((column) => `${column} real not null default 0`).join(
  ",\n",
);
const legacyNumber = (name: string) => `case when json_type(item,'$.${name}') in ('integer','real')
  and json_extract(item,'$.${name}') between 0 and 9007199254740991
  then json_extract(item,'$.${name}') else 0 end`;

function rollupTriggers(table: string, legacy: boolean): string {
  return (["insert", "delete"] as const)
    .map((operation) => {
      const row = operation === "insert" ? "new" : "old";
      const sign = operation === "insert" ? "+" : "-";
      const expressions: Record<string, string> = Object.fromEntries(
        USAGE_SUM_COLUMNS.map((column) => [
          column,
          legacy ? `${row}.${column}` : requestExpression(column, `${row}.`),
        ]),
      );
      expressions.legacy_requests = legacy ? `${row}.request_count` : "0";
      expressions.legacy_sessions = legacy ? "1" : "0";
      expressions.legacy_invalid_sessions = legacy ? `${row}.invalid` : "0";
      return `create trigger ${table}_${operation}_totals after ${operation} on ${table} begin
      update usage_dashboard_totals set ${rollupColumns
        .map((column) => `${column}=${column}${sign}(${expressions[column]})`)
        .join(",")} where id=1; end;`;
    })
    .join("\n");
}

export const MIGRATION_USAGE_DASHBOARD = `
  create table usage_dashboard_meta (id integer primary key check(id=1), started_at text not null);
  insert into usage_dashboard_meta values(1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  create table usage_dashboard_totals (
    id integer primary key check(id=1), ${definitions},
    legacy_requests real not null default 0, legacy_sessions integer not null default 0,
    legacy_invalid_sessions integer not null default 0
  );
  insert into usage_dashboard_totals(id) values(1);
  create table usage_requests (
    request_id text primary key, session_id text not null references sessions(id) on delete cascade,
    kind text not null check(kind in ('agent','compaction','approval','memory','title')),
    started_at text not null, completed integer not null check(completed in (0,1)),
    input_tokens real check(input_tokens>=0), output_tokens real check(output_tokens>=0),
    total_tokens real check(total_tokens>=0), cached_tokens real check(cached_tokens>=0),
    creation_tokens real check(creation_tokens>=0)
  );
  create index usage_requests_started_idx on usage_requests(started_at);
  create index usage_requests_session_idx on usage_requests(session_id);
  create table usage_legacy_totals (
    session_id text primary key references sessions(id) on delete cascade,
    ${definitions}, invalid integer not null default 0
  );
  ${rollupTriggers("usage_requests", false)}
  ${rollupTriggers("usage_legacy_totals", true)}
  insert into usage_legacy_totals(session_id,${USAGE_SUM_COLUMNS.join(",")},invalid)
  with sources as (
    select s.id, case when json_valid(a.value_json) then
      case when json_type(a.value_json)='object' then a.value_json else '{}' end
      else '{}' end payload,
      case when json_valid(a.value_json) then json_type(a.value_json)!='object' else 1 end invalid
    from app_settings a join sessions s on a.key='tokenSaver.usage.'||s.id
  ), kinds as (
    select s.id,j.value item from sources s,json_each(s.payload) j
    where j.key in ('agent','compaction','approval','memory','title') and j.type='object'
  ), normalized as (
    select id, ${[
      "requests",
      "unmeasuredRequests",
      "partialRequests",
      "failedRequests",
      "inputTokens",
      "outputTokens",
      "totalTokens",
      "cachedInputTokens",
      "cacheCreationInputTokens",
      "cacheMeasuredRequests",
      "cacheCreationMeasuredRequests",
    ]
      .map((name) => `${legacyNumber(name)} as ${name}`)
      .join(",")} from kinds
  ), totals as (
    select id, sum(requests) request_count,
      sum(max(0,requests-min(requests,unmeasuredRequests))) reported_count,
      sum(min(requests,unmeasuredRequests)) unknown_count,
      sum(min(max(0,requests-unmeasuredRequests),partialRequests)) partial_count,
      sum(min(requests,failedRequests)) failed_count,
      sum(inputTokens) input_tokens,
      sum(inputTokens>0 or requests>unmeasuredRequests+partialRequests) input_reports,
      sum(outputTokens) output_tokens,
      sum(outputTokens>0 or requests>unmeasuredRequests+partialRequests) output_reports,
      sum(totalTokens) total_tokens,sum(requests>unmeasuredRequests) total_reports,
      sum(cachedInputTokens) cached_tokens,sum(cacheMeasuredRequests>0 or cachedInputTokens>0) cached_reports,
      sum(cacheCreationInputTokens) creation_tokens,
      sum(cacheCreationMeasuredRequests>0 or cacheCreationInputTokens>0) creation_reports
    from normalized group by id
  ) select s.id,${USAGE_SUM_COLUMNS.map((column) => `coalesce(t.${column},0)`).join(",")},s.invalid
    from sources s left join totals t on s.id=t.id;
`;
