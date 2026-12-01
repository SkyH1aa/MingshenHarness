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
