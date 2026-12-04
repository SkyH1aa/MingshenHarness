import type { MessagePart } from "../../../shared/domain";

type ToolCall = Extract<MessagePart, { type: "tool_call" }>;
export type WorkflowToolState = "requested" | "running" | "completed" | "failed" | "denied";
export interface LocalLinkMetadata {
  href: string;
  title: string;
  host: string;
  path: string;
}
export interface ReportedTests {
  passed: number;
  failed: number;
  skipped: number | null;
  total: number;
  format: "json" | "tap" | "runner-summary";
}
export interface WorkflowEvidenceModel {
  sources: LocalLinkMetadata[];
  sourceCount: number;
  tests: ReportedTests | null;
  testsRequested: boolean;
  frames: string[];
  frameCount: number;
  enhancedLimitReached: boolean;
}

const MAX_EVIDENCE_CHARS = 256 * 1024;
const MAX_SOURCES = 12;
const MAX_FRAMES = 24;
// biome-ignore lint/suspicious/noControlCharactersInRegex: Untrusted metadata must not retain control characters.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: Reject whitespace and controls before URL parsing.
const UNSAFE_URL_CHARACTERS = /[\u0000-\u0020\u007f]/;
const plain = (value: string, limit: number) =>
  value.replace(CONTROL_CHARACTERS, " ").trim().slice(0, limit);

/** Only metadata already present locally; never requests or embeds the destination. */
export function localLinkMetadata(href: string, title = ""): LocalLinkMetadata | null {
  if (!href || href.length > 8192 || UNSAFE_URL_CHARACTERS.test(href)) return null;
  try {
    const url = new URL(href);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    let path = url.pathname;
    try {
      path = decodeURIComponent(path);
    } catch {
      /* Keep the URL-encoded local path. */
    }
    return {
      href: url.href,
      title: plain(title, 240) || url.hostname,
      host: url.host,
      path: plain(path, 240) || "/",
    };
  } catch {
    return null;
  }
}

export function workflowToolState(
  call: ToolCall,
  output: string | undefined,
  isError?: boolean,
): WorkflowToolState {
  if (call.status === "denied") return "denied";
  if (isError || call.status === "failed") return "failed";
  if (output !== undefined || call.status === "completed") return "completed";
  return call.status === "running" ? "running" : "requested";
}

export function workflowToolKind(name: string): "terminal" | "source" | "subagent" | "tool" {
  if (["run_command", "exec_command", "write_stdin"].includes(name)) return "terminal";
  if (["web_search", "web_fetch", "web_download"].includes(name)) return "source";
  if (
    [
      "spawn_subagent",
      "wait_subagents",
      "subagents_status",
      "send_subagent_message",
      "stop_subagent",
      "coordinate_agents",
    ].includes(name)
  )
    return "subagent";
  return "tool";
}

function jsonObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function reportedTests(text: string, parsed: unknown): ReportedTests | null {
  const object = jsonObject(parsed);
  if (object) {
    const passed = count(object.numPassedTests);
    const failed = count(object.numFailedTests);
    const skipped = count(object.numPendingTests);
    const total = count(object.numTotalTests);
    if (
      passed !== null &&
      failed !== null &&
      total !== null &&
      passed + failed + (skipped ?? 0) === total
    ) {
      return { passed, failed, skipped, total, format: "json" };
    }
  }
  const tapTotal = /^# tests (\d+)\s*$/m.exec(text);
  const tapPassed = /^# pass (\d+)\s*$/m.exec(text);
  const tapFailed = /^# fail (\d+)\s*$/m.exec(text);
  const tapSkipped = /^# skipped (\d+)\s*$/m.exec(text);
  if (tapTotal && tapPassed && tapFailed) {
    const passed = count(Number(tapPassed[1])),
      failed = count(Number(tapFailed[1])),
      total = count(Number(tapTotal[1]));
    const skipped = tapSkipped ? count(Number(tapSkipped[1])) : null;
    if (
      passed !== null &&
      failed !== null &&
      total !== null &&
      (!tapSkipped || skipped !== null) &&
      count(passed + failed + (skipped ?? 0)) !== null &&
      passed + failed + (skipped ?? 0) <= total
    )
      return { passed, failed, skipped, total, format: "tap" };
  }
  // Only a runner's explicit summary line, never a command exit code or prose claim.
  const summary = /^\s*Tests\s+([^\r\n]+)$/m.exec(text)?.[1];
  if (!summary) return null;
  const passed = /(?:^|[| ])(\d+) passed\b/.exec(summary);
  const failed = /(?:^|[| ])(\d+) failed\b/.exec(summary);
  const skipped = /(?:^|[| ])(\d+) skipped\b/.exec(summary);
  const total = /\((\d+)\)\s*$/.exec(summary);
  if ((!passed && !failed) || !/^[\d\s|()a-z]+$/i.test(summary)) return null;
  const values = {
    passed: Number(passed?.[1] ?? 0),
    failed: Number(failed?.[1] ?? 0),
    skipped: skipped ? Number(skipped[1]) : null,
  };
  const sum = values.passed + values.failed + (values.skipped ?? 0);
  if (
    count(values.passed) === null ||
    count(values.failed) === null ||
    (values.skipped !== null && count(values.skipped) === null) ||
    count(sum) === null
  )
    return null;
  if (total && Number(total[1]) !== sum) return null;
  return { ...values, total: total ? Number(total[1]) : sum, format: "runner-summary" };
}

export function collectWorkflowEvidence(
  call: ToolCall,
  output: string,
  isError = false,
): WorkflowEvidenceModel {
  const prefix = output.slice(0, MAX_EVIDENCE_CHARS);
  let enhancedLimitReached = output.length > MAX_EVIDENCE_CHARS;
  // Never turn a partial URL or stack frame at the boundary into returned evidence.
  const bounded = enhancedLimitReached ? prefix.slice(0, prefix.lastIndexOf("\n") + 1) : prefix;
  let parsed: unknown = null;
  if (!enhancedLimitReached) {
    try {
      parsed = JSON.parse(bounded);
    } catch {
      /* Plain runtime output remains authoritative. */
    }
  }
  const sources = new Map<string, LocalLinkMetadata>();
  const add = (href: unknown, title?: unknown) => {
    if (typeof href !== "string") return;
    const metadata = localLinkMetadata(href, typeof title === "string" ? title : "");
    if (metadata && !sources.has(metadata.href)) sources.set(metadata.href, metadata);
  };
  if (workflowToolKind(call.name) === "source") {
    const object = jsonObject(parsed);
    const rows = Array.isArray(parsed) ? parsed : (object?.sources ?? object?.results);
    if (Array.isArray(rows)) {
      if (rows.length > 100) enhancedLimitReached = true;
      for (const value of rows.slice(0, 100)) {
        const row = jsonObject(value);
        if (row) add(row.url ?? row.href, row.title);
      }
    }
    if (call.name === "web_search") {
      const result = /^\d+\. ([^\r\n]+)\r?\n(https?:\/\/[^\s]+)\s*$/gm;
      for (const match of bounded.matchAll(result)) add(match[2], match[1]);
    } else {
      const returned = /^URL:\s*(https?:\/\/[^\s]+)\s*$/m.exec(bounded);
      if (returned) add(returned[1]);
    }
  }
  let args: Record<string, unknown> | null = null;
  if (call.arguments.length <= MAX_EVIDENCE_CHARS) {
    try {
      args = jsonObject(JSON.parse(call.arguments));
    } catch {
      /* Preserve malformed original arguments in the raw view. */
    }
  }
  const command = typeof args?.command === "string" ? args.command : "";
  const terminal = workflowToolKind(call.name) === "terminal";
  const tests = terminal && !enhancedLimitReached ? reportedTests(bounded, parsed) : null;
  const testsRequested =
    terminal &&
    /\b(?:vitest|jest|pytest)\b|\b(?:pnpm|npm|yarn|bun|cargo|go)\s+(?:run\s+)?test\b|\bnode\s+--test\b/i.test(
      command,
    );
  const frames =
    isError || ["failed", "denied"].includes(call.status)
      ? bounded.split(/\r?\n/).filter((line) => /^\s*at\s+\S|^\s*File ".+", line \d+/.test(line))
      : [];
  return {
    sources: [...sources.values()].slice(0, MAX_SOURCES),
    sourceCount: sources.size,
    tests,
    testsRequested,
    frames: frames.slice(0, MAX_FRAMES),
    frameCount: frames.length,
    enhancedLimitReached,
  };
}
