import type { MessagePart } from "../../../shared/domain";

type ToolCall = Extract<MessagePart, { type: "tool_call" }>;

/** Labels are descriptive groups; the original tool names remain in each record. */
function toolGroup(name: string): string {
  switch (name) {
    case "run_command":
    case "exec_command":
    case "write_stdin":
      return "Shell";
    case "web_fetch":
      return "Webfetch";
    case "web_download":
      return "网页下载";
    case "web_search":
      return "联网搜索";
    case "read_file":
    case "read_document":
    case "view_image":
      return "读取";
    case "glob_files":
      return "Glob";
    case "search_files":
    case "code_index":
      return "搜索";
    default:
      return name.trim() || "工具";
  }
}

export function summarizeWorkflowTools(calls: readonly ToolCall[]): {
  count: number;
  groups: string[];
} {
  return {
    count: calls.length,
    groups: [...new Set(calls.map((call) => toolGroup(call.name)))],
  };
}

export function workflowPreview(value: string | undefined, limit = 160): string {
  if (!value) return "";
  const text = value
    .slice(0, limit * 4)
    .replace(/[\r\n\t]+/g, " ")
    .split("")
    .filter((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127)
    .join("")
    .trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function summarizeWorkflowFailures(
  calls: readonly {
    call: ToolCall;
    details: { isError?: boolean | undefined; output?: string | undefined } | undefined;
  }[],
): { count: number; latest: { name: string; reason: string } | null } {
  let count = 0;
  let latest: { name: string; reason: string } | null = null;
  for (const { call, details } of calls) {
    if (!details?.isError && call.status !== "failed" && call.status !== "denied") continue;
    count += 1;
    latest = { name: workflowPreview(call.name, 80), reason: workflowPreview(details?.output) };
  }
  return { count, latest };
}
