import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FileUp,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  HISTORY_IMPORT_SOURCES,
  type HistoryCandidateView,
  type HistoryImportProgress,
  type HistoryImportResult,
  type HistoryImportSource,
  type HistoryScanInput,
  type HistoryScanResult,
} from "../../../shared/history-import";
import { useLocale } from "../i18n";
import { workspaceKey } from "../lib/session-navigation";
import { useDialog } from "./DialogProvider";
import "./HistoryImport.css";

const PAGE_SIZE = 50;
export const HISTORY_SOURCE_NAMES: Record<HistoryImportSource, string> = {
  workbuddy: "Workbuddy",
  zcode: "Zcode",
  codex: "Codex",
  claude_code: "Claude Code",
  commandcode: "CommandCode",
  deepseek_harness: "DeepSeek Harness",
  opencode: "OpenCode",
  qoder: "Qoder",
};

const EN_WARNINGS: Record<string, string> = {
  "会话超过本次消息数量上限，后续内容未导入。":
    "The conversation exceeded this scan's message limit; later content was not imported.",
  "历史文件未完整读取或含超长记录，请在原应用核对。":
    "The history file was not read in full or contains oversized records. Verify it in the source app.",
  "部分 CommandCode 历史文件或目录项无法安全扫描，已跳过；请检查大小、权限及链接。":
    "Some CommandCode history files or directory entries could not be scanned safely and were skipped. Check their size, permissions and links.",
  "CommandCode 历史达到本次会话、消息或输出预算，仅显示已读取的部分。":
    "CommandCode history reached the conversation, message or output budget; only the portion read is shown.",
  "部分 DeepSeek Harness 历史文件或目录项无法安全扫描，已跳过；请检查大小、权限及链接。":
    "Some DeepSeek Harness history files or directory entries could not be scanned safely and were skipped. Check their size, permissions and links.",
  "未扫描的项目可能是会话的新版本；为避免导入旧快照，该目录未导入，请缩小范围后重试。":
    "Unscanned items may contain newer versions of conversations. To avoid importing outdated snapshots, this folder was not imported. Narrow the scope and retry.",
  "DeepSeek Harness 历史达到本次扫描预算，仅显示已读取的部分。":
    "DeepSeek Harness history reached this scan's budget; only the portion read is shown.",
  "部分 Qoder 文件或目录项无法安全扫描，已跳过；请检查大小、权限及链接。":
    "Some Qoder files or directory entries could not be scanned safely and were skipped. Check their size, permissions and links.",
  "Qoder 历史超过单次候选文件上限，仅扫描一部分；请缩小所选目录后重试。":
    "Qoder history exceeded the candidate-file limit, so only part was scanned. Choose a smaller folder and retry.",
  "Qoder 历史达到单次会话、消息或输出大小预算，仅显示已读取的部分，请缩小目录后重试。":
    "Qoder history reached the conversation, message or output budget. Only the portion read is shown; choose a smaller folder and retry.",
  "Qoder 历史达到单次消息或输出大小预算，仅显示已读取的部分，请缩小目录后重试。":
    "Qoder history reached the message or output budget. Only the portion read is shown; choose a smaller folder and retry.",
  "部分 Qoder 会话或其元信息无法安全读取，已跳过该会话。":
    "Some Qoder conversations or their metadata could not be read safely and were skipped.",
  "历史内容达到本次输出大小上限，部分内容未导入。":
    "The history reached this scan's output size limit; some content was not imported.",
  "历史文件未完整读取，部分内容未导入；可单独选择该来源或缩小范围后重试。":
    "The history file was not read in full; some content was not imported. Scan this source separately or narrow the scope and retry.",
  "部分 WorkBuddy 历史文件或目录项无法安全扫描，已跳过；请检查大小、权限及链接。":
    "Some WorkBuddy history files or directory entries could not be scanned safely and were skipped. Check their size, permissions and links.",
  "部分 WorkBuddy 历史文件无法安全读取，已跳过。":
    "Some WorkBuddy history files could not be read safely and were skipped.",
  "WorkBuddy 候选文件超过本次扫描上限，仅扫描最近修改的部分；可缩小目录后重试。":
    "WorkBuddy candidate files exceeded this scan's limit; only some recently modified files were scanned. Choose a smaller folder and retry.",
  "WorkBuddy 索引仍有活动数据库日志，该目录未导入；请关闭来源应用后重试。":
    "The WorkBuddy index has an active database journal, so this folder was not imported. Close the source app and retry.",
  "WorkBuddy 会话索引不可安全读取，该目录未导入；请关闭来源应用并检查大小、权限及链接后重试。":
    "The WorkBuddy conversation index could not be read safely, so this folder was not imported. Close the source app, check its size, permissions and links, then retry.",
  "WorkBuddy 达到本次读取预算，仅显示部分结果；请单独选择该来源或缩小范围后重试。":
    "WorkBuddy reached this scan's reading budget, so only partial results are shown. Scan this source separately or narrow the scope and retry.",
  "WorkBuddy 达到本次会话、消息或输出预算，仅显示部分结果；请单独选择该来源或缩小范围后重试。":
    "WorkBuddy reached the conversation, message or output budget, so only partial results are shown. Scan this source separately or narrow the scope and retry.",
  "部分 WorkBuddy 会话超过本次输出预算，未导入；请单独选择该来源或缩小范围后重试。":
    "Some WorkBuddy conversations exceeded the output budget and were not imported. Scan this source separately or narrow the scope and retry.",
  "Zcode 历史达到本次安全预算，仅显示已扫描的部分内容。":
    "Zcode history reached this scan's safety budget; only the scanned portion is shown.",
  "单条消息包含过多内容，未导入该条消息，请在原应用核对。":
    "One message contained too much content and was not imported. Verify it in the source app.",
  "存在格式无效的消息内容，已跳过。": "Messages with invalid content formats were skipped.",
  "附件、隐藏推理、内部指令和不可识别的事件不会作为可执行状态导入。":
    "Attachments, hidden reasoning, internal instructions and unrecognized events are not imported as executable state.",
  "部分附件数据、长编码内容或无效字符已省略。":
    "Some attachment data, long encoded content or invalid characters were omitted.",
  "部分消息或工具输出超过长度限制，内容已截断。":
    "Some messages or tool output exceeded the length limit and were truncated.",
  "部分图片、音频或文档附件未导入。":
    "Some image, audio or document attachments were not imported.",
  "部分未知的消息内容未导入。": "Some unrecognized message content was not imported.",
  "部分历史记录无法解析，已跳过。源文件可能仍在写入或格式发生变化。":
    "Some history records could not be parsed and were skipped. The source may still be in use or its format may have changed.",
  "相邻的不同格式重复记录已合并；同一内容的非相邻记录会保留。":
    "Adjacent duplicate records in different formats were merged; non-adjacent repeated content remains.",
  "会话包含多种历史记录格式；无法确认的重复记录已保留，请核对。":
    "This conversation contains multiple history formats. Possible duplicates were retained for review.",
  "包含上下文压缩记录；仅显示可识别的原始可见历史，未恢复模型上下文。":
    "This history includes compaction records. Only recognized visible history is shown; model context was not restored.",
  "此会话包含分支或子代理关系；外部父会话及继承历史未自动合并。":
    "This conversation has branches or subagent relationships. Parent and inherited history were not merged automatically.",
  "该历史来自压缩 JSONL 文件。": "This history came from a compressed JSONL file.",
  "所选文件的归档状态无法确认，导入后默认未归档。":
    "The selected file's archive status cannot be verified; it defaults to unarchived after import.",
  "压缩摘要和内部上下文未导入；压缩边界之前的部分历史可能未恢复。":
    "Compaction summaries and internal context were not imported; some history before the compaction boundary may not be restored.",
  "未找到会话元数据，标题和工作目录可能不完整。":
    "Conversation metadata was not found; the title and project path may be incomplete.",
  "无法确定 Claude 会话主分支，未按文件顺序猜测。":
    "The main Claude conversation branch could not be determined; file order was not used to guess it.",
  "会话包含缺失的父记录，历史可能不完整。":
    "A parent record is missing; this history may be incomplete.",
  "会话父记录存在循环，已停止回溯。": "A cycle was found in the parent records; traversal stopped.",
  "此会话包含多个分支；已按主链选择，其余分支未合并。":
    "This conversation has multiple branches. The main chain was selected; other branches were not merged.",
  "部分并行工具结果不在已选主链上，未自动合并。":
    "Some parallel tool results are outside the selected chain and were not merged.",
  "此文件是子代理历史；未自动还原父子关联或其他子代理文件。":
    "This file contains subagent history; parent links and other subagent files were not restored.",
  "Codex 会话标题索引不可读取，使用对话内容生成标题。":
    "The Codex title index could not be read; titles were derived from conversation content.",
  "Codex 会话标题索引未完整读取，使用对话内容生成标题。":
    "The Codex title index was not read in full; titles were derived from conversation content.",
  "检测到 Codex 同一会话存在多个历史文件，无法确认现行版本；已跳过整组，请在原应用确认后单独选择文件。":
    "Multiple history files were found for the same Codex conversation, and the current version could not be confirmed. The group was skipped; verify it in the source app and select a file individually.",
  "手动选择的 Codex 历史文件可能是已撤回或过期的旧稿，无法核实现行版本，请在原应用确认。":
    "The selected Codex history file may be a reverted or outdated version. The current version cannot be verified; check it in the source app.",
  "检测到 Codex 同一会话存在不同历史文件，无法确认现行版本；作为独立候选保留，可能包含已撤回的旧稿，请核对后选择。":
    "Different history files were found for the same Codex conversation, and the current version could not be confirmed. They are retained as separate candidates and may contain reverted drafts; review them before selecting.",
  "检测到 Claude Code 同一会话存在不同历史文件，无法确认现行版本；作为独立候选保留，可能包含已撤回的旧稿，请核对后选择。":
    "Different history files were found for the same Claude Code conversation, and the current version could not be confirmed. They are retained as separate candidates and may contain reverted drafts; review them before selecting.",
  "检测到 Claude Code 同一会话存在不同历史文件，无法确认现行版本；已跳过整组，请在原应用确认后单独选择文件。":
    "Different history files were found for the same Claude Code conversation, and the current version could not be confirmed. The group was skipped; verify it in the source app and select a file individually.",
  "手动选择的 Claude Code 历史文件可能是过期的旧稿，无法核实现行版本，请在原应用确认。":
    "The selected Claude Code history file may be an outdated version. The current version cannot be verified; check it in the source app.",
  "部分历史文件超过 100000 行的安全预算，未导入该文件。":
    "Some history files exceeded the 100,000-line safety limit and were not imported.",
  "部分历史文件或目录项无法安全扫描，已跳过；请检查大小、权限及链接。":
    "Some history files or directory entries could not be scanned safely and were skipped. Check their size, permissions and links.",
  "发现同名压缩副本，按来源应用规则优先普通文件；可单独选择压缩文件并在原应用核对。":
    "A compressed copy with the same name was found. Following the source app's rules, the uncompressed file was preferred; you can select the compressed file separately and verify it in the source app.",
  "历史超过本次候选文件预算，仅优先扫描最近修改的部分；请单独选择来源或缩小目录后重试。":
    "The history exceeded this scan's candidate-file budget. Only some recently modified files were scanned; select the source individually or choose a smaller folder and retry.",
  "已达到本次历史文件读取预算，后续文件未扫描。":
    "This scan's history file reading budget was reached; later files were not scanned.",
  "该来源达到历史记录行数预算；部分文件未读完，请在原应用核对后导入。":
    "This source reached the history record line budget; some files were not read in full. Verify them in the source app before importing.",
  "该来源达到历史记录数量预算；部分文件未读完，请在原应用核对后导入。":
    "This source reached the history record count budget; some files were not read in full. Verify them in the source app before importing.",
  "该来源达到10 GiB读取或记录数量预算；仅显示已读取的部分，请核对来源状态后导入。":
    "This source reached the 10 GiB reading budget or the record count budget. Only the part already read is shown; verify the source before importing.",
  "历史达到本次会话、消息或 10 GiB 读取预算，部分内容未导入。":
    "The conversation, message or 10 GiB reading budget was reached; some history was not imported.",
  "来源达到本次10 GiB读取额度，后续历史未读取，请核对已读取范围。":
    "The source reached the 10 GiB reading budget; later history was not read. Review the portion that was read.",
  "历史达到本次10 GiB内容、100000会话或5000000消息预算，未保留该来源的未完成结果。":
    "The 10 GiB content, 100,000 conversation or 5,000,000 message budget was reached; incomplete results for this source were not retained.",
  "来源路径无法读取，请检查文件权限及文件是否仍然存在。":
    "The source path could not be read. Check file permissions and whether the file still exists.",
  "来源路径含符号链接或硬链接，未跟随链接；请选择原始本地目录或文件。":
    "The source path contains a symbolic or hard link, which was not followed. Select the original local folder or file.",
  "所选文件超出该读取方式的容量，请选择会话文件或使用原应用的导出功能。":
    "The selected file exceeds the limit for this reading method. Select a conversation file or use the source app's export feature.",
  "数据库及日志的临时快照达到10 GiB占用预算，请关闭来源应用或使用原应用导出。":
    "Temporary snapshots of databases and logs reached the 10 GiB space budget. Close the source app or use its export feature.",
  "数据库及日志达到本次10 GiB累计复制预算，请关闭来源应用或使用原应用导出。":
    "Database and log copies reached the 10 GiB cumulative copy budget. Close the source app or use its export feature.",
  "数据库及日志达到本次10 GiB累计复制预算，请单独重扫该来源或使用原应用导出。":
    "Database and log copies reached the 10 GiB cumulative copy budget. Rescan this source separately or use the source app's export feature.",
  "数据库快照数量达到本次上限，请选择更小的目录或使用原应用导出。":
    "The database snapshot count limit was reached. Choose a smaller folder or use the source app's export feature.",
  "数据库存在非空回滚日志，暂不能创建一致快照；请关闭原应用后重试。":
    "The database has a non-empty rollback journal, so a consistent snapshot cannot be created. Close the source app and retry.",
  "原应用在读取期间修改了历史或数据库，请暂停相关任务或关闭原应用后重试。":
    "The source app changed its history or database during reading. Pause the related tasks or close the source app and retry.",
  "所选历史文件已不存在，请重新选择来源。":
    "The selected history file no longer exists. Select the source again.",
  "临时快照所在磁盘空间不足，请释放空间后重试。":
    "There is not enough space on the disk used for temporary snapshots. Free space and retry.",
  "该来源的历史格式不受支持、文件损坏或无法读取。请单独重扫或手动选择原应用导出的会话文件。":
    "This source's history format is unsupported, corrupt or unreadable. Rescan it separately or manually select a conversation file exported by the source app.",
  "数据库快照达到本次每来源64次上限，请选择更小的目录或使用原应用导出。":
    "The limit of 64 database snapshots per source was reached. Choose a smaller folder or export from the source app.",
  "部分历史仅扫描了文件前段，或跳过了超长记录；请在原应用核对后再导入。":
    "Some history files were only partially scanned or had oversized records skipped. Verify them in the source app before importing.",
  "此会话仅扫描了文件前段，或跳过了超长记录；后续分支或回退可能未读取，内容可能包含已撤回的旧稿，请在原应用核对。":
    "This conversation was only partially scanned or had oversized records skipped. Later branches or reverts may not have been read, so the content may include a reverted draft. Verify it in the source app.",
  "相同内容的历史副本已合并。": "History copies with identical content were merged.",
  "此会话达到本次消息预算，仅导入前面的部分消息。":
    "This conversation reached the message budget; only its earlier messages were imported.",
  "部分历史未能完整导入；请检查文件大小、权限并关闭来源应用后重试。":
    "Some history could not be imported in full. Check file sizes and permissions, close the source app and retry.",
  "未读取的文件可能包含同一会话的较新版本或重复记录，无法核实现行版本；导入前请在原应用核对。":
    "Unread files may contain newer versions or duplicates of the same conversation, so the current version cannot be verified. Check it in the source app before importing.",
  "所选历史路径不存在或不可读取。": "The selected history path does not exist or cannot be read.",
  "所选历史路径无法安全读取。": "The selected history path could not be read safely.",
  "默认扫描主会话；子代理历史可手动选择对应 JSONL 文件导入。":
    "The default scan covers main conversations. Select a subagent's JSONL file to import its history.",
  "部分文件没有可识别的可见对话，已跳过。":
    "Some files contained no recognizable visible conversation and were skipped.",
  "部分文件属于同一会话或历史分支，重复会话未自动合并。":
    "Some files belong to the same conversation or branch; duplicates were not merged automatically.",
  "部分历史文件无法安全读取、解压或解析，请关闭来源应用后重试。":
    "Some history files could not be safely read, decompressed or parsed. Close the source app and retry.",
  "历史消息达到本次扫描数量上限，部分内容未导入。":
    "The message limit was reached; some content was not imported.",
  "部分历史记录超过单行大小限制，未导入。":
    "Some history records exceeded the line-size limit and were not imported.",
  "部分历史记录格式无效，未导入。":
    "Some history records had invalid formats and were not imported.",
  "部分历史记录格式不受支持，未导入。":
    "Some history record formats are unsupported and were not imported.",
  "内部上下文和隐藏记录未导入。": "Internal context and hidden records were not imported.",
  "部分历史消息包含无效字符，已替换。": "Invalid characters in some messages were replaced.",
  "部分历史消息超过长度限制，已截断。":
    "Some messages exceeded the length limit and were truncated.",
  "内部上下文和压缩摘要未导入。": "Internal context and compaction summaries were not imported.",
  "部分用户记录的内部包装不明确，已跳过以免误导。":
    "Some user records had ambiguous internal wrappers and were skipped.",
  "来源附带的内部上下文已过滤。": "Internal context attached to the source was filtered out.",
  "历史附件或非文本消息未导入。": "Historical attachments and non-text messages were not imported.",
  "历史附件或非文本内容未导入。": "Historical attachments and non-text content were not imported.",
  "历史中的隐藏推理、内部指令和压缩摘要未导入。":
    "Hidden reasoning, internal instructions and compaction summaries were not imported.",
  "检测到其他历史分支；仅导入最后记录所在分支。":
    "Other history branches were detected; only the branch containing the last record was imported.",
  "CommandCode 会话元信息未找到，标题可能不完整。":
    "CommandCode conversation metadata was not found; the title may be incomplete.",
  "CommandCode 会话元信息不可安全读取，该会话未导入。":
    "CommandCode conversation metadata could not be read safely; the conversation was not imported.",
  "CommandCode 会话的归档状态无法验证，默认未归档。":
    "The CommandCode conversation's archive status is unverified; it defaults to unarchived.",
  "CommandCode v2 历史未记录可靠的工作目录，已留空；请在导入后手动核对。":
    "CommandCode v2 history does not record a reliable working directory. It was left blank; review it after import.",
  "部分旧版历史记录格式不受支持，未导入。":
    "Some legacy history records use an unsupported format and were not imported.",
  "部分旧版工具记录格式不受支持，未导入。":
    "Some legacy tool records use an unsupported format and were not imported.",
  "部分 CommandCode 历史文件无法安全读取或格式不受支持。":
    "Some CommandCode history files could not be read safely or have an unsupported format.",
  "部分用户记录包含内部指令或不明确的包装，未导入。":
    "Some user records contained internal instructions or ambiguous wrappers and were not imported.",
  "会话超过 10000 条消息，后续内容未导入。":
    "The conversation exceeded 10,000 messages; later content was not imported.",
  "部分未知消息内容未导入。": "Some unrecognized message content was not imported.",
  "部分历史记录无法解析，所选分支可能不完整。":
    "Some history records could not be parsed; the selected branch may be incomplete.",
  "来源会话含分支关系，未还原父子会话关联或其他分支。":
    "The source conversation has branches; parent links and other branches were not restored.",
  "所选 CommandCode 历史路径不存在或不可读取。":
    "The selected CommandCode history path does not exist or cannot be read.",
  "CommandCode 历史目录无法安全读取。": "The CommandCode history folder could not be read safely.",
  "部分 CommandCode 历史没有可识别的可见消息。":
    "Some CommandCode history had no recognizable visible messages.",
  "部分 OpenCode 文件无法安全读取或格式不受支持，请关闭原软件后重试。":
    "Some OpenCode files could not be read safely or have an unsupported format. Close the source app and retry.",
  "部分 OpenCode 文件或目录项超出安全上限、不可读取或为链接，已跳过；大型数据库可通过 OpenCode 官方 export 导出 JSON 后选择导入。":
    "Some OpenCode files or directory entries exceeded safety limits, could not be read or were links and were skipped. For large databases, export JSON using OpenCode's official export feature and select it for import.",
  "OpenCode 文件超过单文件上限或存在不支持的链接；可通过 OpenCode 官方 export 导出 JSON 后选择导入。":
    "An OpenCode file exceeds the per-file limit or contains an unsupported link. You can export JSON using OpenCode's official export feature and select it for import.",
  "OpenCode 文件超过单文件上限或存在不支持的链接；可使用官方 export 导出 JSON 后选择导入。":
    "An OpenCode file exceeds the per-file limit or contains an unsupported link. You can export JSON using the official export feature and select it for import.",
  "OpenCode 路径无法安全读取，请检查文件大小、权限及链接。":
    "The OpenCode path could not be read safely. Check file sizes, permissions and links.",
  "OpenCode 数据库仍有活动日志（回滚日志），请关闭来源应用后重试，或使用官方 export 导出 JSON 后选择导入。":
    "The OpenCode database has an active rollback journal. Close the source app and retry, or export JSON using the official export feature and select it for import.",
  "该会话达到本次扫描预算，仅保留部分记录；其余记录未读取或未保留，请在原应用核对。":
    "This conversation reached the scan budget and only some records were retained. The remaining records were not read or retained; verify it in the source app.",
  "OpenCode 历史达到本次扫描预算，仅显示已读取的部分；不完整会话须核对后手动选择，可单独扫描该来源重试。":
    "OpenCode history reached the scan budget; only the part already read is shown. Verify and manually select incomplete conversations, or retry by scanning this source separately.",
  "OpenCode 旧版 JSON 历史未能完整扫描，仅显示已读取的部分；请在原应用核对后手动选择，必要时单独扫描该来源重试。":
    "Legacy OpenCode JSON history could not be scanned in full; only the part already read is shown. Verify it in the source app before selecting manually, and retry by scanning this source separately if needed.",
  "旧版 JSON 存储不是事务快照，删除、归档及扫描期间的变化无法完整核实，请在原应用核对。":
    "Legacy JSON storage is not a transactional snapshot. Deletions, archive status and changes during scanning cannot be fully verified; check them in the source app.",
  "旧版 JSON 历史不是事务快照，请在原应用核对完整性及当前状态。":
    "Legacy JSON history is not a transactional snapshot. Verify its completeness and current state in the source app.",
  "部分旧版会话路径无效，已跳过。": "Some legacy conversation paths were invalid and were skipped.",
  "部分旧版会话标识或项目归属不匹配，已跳过。":
    "Some legacy conversation IDs or project associations did not match and were skipped.",
  "部分消息标识或会话归属不匹配，已跳过。":
    "Some message IDs or conversation associations did not match and were skipped.",
  "部分消息内容的标识或归属不匹配，已跳过。":
    "Some message content IDs or associations did not match and were skipped.",
  "部分旧版会话或目录无法完整读取，已跳过对应会话。":
    "Some legacy conversations or folders could not be read in full; the corresponding conversations were skipped.",
  "旧版 JSON 历史达到本次读取预算，请单独选择来源或缩小范围后重试。":
    "Legacy JSON history reached the reading budget. Select this source individually or narrow the scope and retry.",
  "旧版 JSON 历史无法安全读取，请检查路径和权限。":
    "Legacy JSON history could not be read safely. Check the path and permissions.",
  "OpenCode 数据库在创建快照期间发生变化，请稍后重试或先关闭来源应用。":
    "The OpenCode database changed while the snapshot was being created. Retry later or close the source app first.",
  "OpenCode 数据库及日志超过快照空间预算，请使用官方 export 导出 JSON 后选择导入。":
    "The OpenCode database and logs exceeded the snapshot space budget. Export JSON using the official export feature and select it for import.",
  "数据库及日志的临时快照达到4 GiB磁盘占用预算，请单独重扫该来源或使用原应用导出。":
    "Database snapshots reached the 4 GiB disk space budget. Rescan this source separately or export from the source app.",
  "数据库及日志达到本次8 GiB累计复制预算，请单独重扫该来源或使用原应用导出。":
    "Database snapshots reached the 8 GiB cumulative copy budget. Rescan this source separately or export from the source app.",
  "检测到新版历史表，已跳过保留的旧版历史以避免恢复已删除会话；缺失的会话请在 OpenCode 中完成迁移后重试。":
    "A newer history table was found. Retained older history was skipped to avoid restoring deleted conversations; complete migration in OpenCode and retry for missing conversations.",
  "工具调用仅作为历史记录导入，不会重新执行。":
    "Tool calls are imported as historical records only and will not be run again.",
  "子 Agent 会话未自动导入。": "Subagent conversations were not imported automatically.",
  "包含未完成回退状态的会话未导入，请在原应用确认后重试。":
    "Conversations with an incomplete revert state were not imported. Review them in the source app and retry.",
  "此会话包含分支关系；父会话未自动合并。":
    "This conversation has a branch relationship; the parent conversation was not merged automatically.",
  "手动导出的文件无法核实来源中的删除或归档变化。":
    "Deletion or archive changes in the source cannot be verified from a manually exported file.",
  "OpenCode 使用内存数据库，无法从本地文件导入。":
    "OpenCode is using an in-memory database, which cannot be imported from a local file.",
  "OpenCode 数据库配置路径不受支持。": "The OpenCode database configuration path is unsupported.",
  "OpenCode 路径无法安全读取。": "The OpenCode path could not be read safely.",
  "部分文件不是受支持的 OpenCode 官方导出，已跳过。":
    "Some files were not supported official OpenCode exports and were skipped.",
  "部分消息内容无法解析，已跳过。": "Some message content could not be parsed and was skipped.",
  "部分消息无法解析，已跳过。": "Some messages could not be parsed and were skipped.",
  "压缩摘要和内部上下文未导入，历史可能不完整。":
    "Compaction summaries and internal context were not imported; the history may be incomplete.",
  "部分内部指令或上下文已过滤。": "Some internal instructions or context were filtered out.",
  "此文件包含子 Agent 或分支关系；父会话未自动合并。":
    "This file has subagent or branch relationships; the parent conversation was not merged automatically.",
  "部分工具结果包含非文本内容，未导入。":
    "Some tool results contain non-text content and were not imported.",
  "部分非文本工具结果未导入。": "Some non-text tool results were not imported.",
  "结构化工具结果仅导入可识别的文本字段。":
    "Only recognized text fields from structured tool results were imported.",
  "源文件记录过多，后续记录未导入。":
    "The source contains too many records; later records were not imported.",
  "部分历史记录无法解析，已跳过。": "Some history records could not be parsed and were skipped.",
  "来源包含同一消息的多个快照，已使用最后一个。":
    "The source contains multiple snapshots of a message; the latest was used.",
  "部分可见消息没有分支标识，无法安全归入主链，未导入。":
    "Some visible messages had no branch identifier and could not be safely assigned to the main chain, so they were not imported.",
  "无法确定 Qoder 会话主分支，已跳过。":
    "The Qoder conversation's main branch could not be determined; it was skipped.",
  "会话包含多个分支；只导入最后的可见主链，未合并其他分支。":
    "The conversation contains multiple branches. Only the last visible main chain was imported; other branches were not merged.",
  "会话父记录缺失，历史可能不完整。": "A parent record is missing; the history may be incomplete.",
  "来源包含分支关系，父会话未自动合并。":
    "The source contains branch relationships; the parent conversation was not merged automatically.",
  "Qoder 路径、索引或会话无法安全读取，请关闭原软件后重试。":
    "The Qoder path, index or conversation could not be read safely. Close the source app and retry.",
  "默认不导入子代理会话；分支和附件可能不完整。":
    "Subagent conversations are not imported by default; branches and attachments may be incomplete.",
  "Qoder 历史的删除及归档状态无法完整验证，请在导入前核对。":
    "The deletion and archive status of Qoder history cannot be fully verified. Review it before import.",
  "Qoder 历史文件包含不同会话标识，已跳过该文件，避免串联内容或误绑定工作目录。":
    "A Qoder history file contains different session IDs and was skipped to avoid mixing conversations or associating the wrong workspace.",
  "历史记录末尾不完整，仅导入完整记录。":
    "The history ends with an incomplete record; only complete records were imported.",
  "所选文件是子 Agent 会话，已作为独立历史导入。":
    "The selected file is a subagent conversation and was imported as standalone history.",
  "历史记录单行过长，仅导入此前完整内容。":
    "A history record exceeded the line-size limit; only earlier complete records were imported.",
  "历史记录损坏，仅导入此前完整内容。":
    "A history record was corrupt; only earlier complete records were imported.",
  "部分记录格式不受支持，未导入。": "Some record formats are unsupported and were not imported.",
  "系统和开发者上下文未导入。": "System and developer context were not imported.",
  "模型上下文替换记录未导入，保留用户可见的原始对话。":
    "Model context replacement records were not imported; the original user-visible conversation was retained.",
  "内部上下文未导入。": "Internal context was not imported.",
  "工具调用和结果仅作为历史文本，不会重新执行。":
    "Tool calls and results are historical text only and will not be run again.",
  "DeepSeek Harness 历史路径无法安全读取。":
    "The DeepSeek Harness history path could not be read safely.",
  "请选择受支持的 DeepSeek Harness JSONL 会话文件。":
    "Choose a supported DeepSeek Harness JSONL conversation file.",
  "独立文件无法验证归档状态或是否存在更新的会话版本。":
    "A standalone file cannot verify archive status or whether a newer conversation version exists.",
  "独立文件无法验证归档状态、是否存在更新版本或是否已迁入 SQLite 后端。":
    "A standalone file cannot verify archive status, whether a newer version exists or whether the conversation was migrated to the SQLite backend.",
  "检测到 SQLite 会话后端，JSONL 可能只是旧快照；当前暂不支持该后端，请勿将旧快照作为完整历史导入。":
    "A SQLite conversation backend was detected. JSONL may be an outdated snapshot; this backend is not yet supported, so do not treat the snapshot as complete history.",
  "未找到会话归档索引，归档状态未验证。":
    "The archive index was not found; archive status is unverified.",
  "DeepSeek Harness 历史或归档索引无法安全读取，请关闭来源应用并检查文件。":
    "DeepSeek Harness history or the archive index could not be read safely. Close the source app and inspect the files.",
  "发现同一会话同时存在压缩和未压缩版本，无法确定最新状态，已跳过。":
    "Both compressed and uncompressed versions exist for a conversation; it was skipped because the latest state could not be determined.",
  "部分会话版本不受支持，已跳过。": "Some unsupported conversation versions were skipped.",
  "部分 DeepSeek Harness 会话无法安全读取或格式不受支持。":
    "Some DeepSeek Harness conversations could not be read safely or have an unsupported format.",
  "部分未知角色的历史消息未导入。": "Some messages with unknown roles were not imported.",
  "部分工具结果是外部文件或非文本内容，未导入。":
    "Some tool results were external files or non-text content and were not imported.",
  "内部推理内容未导入。": "Internal reasoning was not imported.",
  "未确认是否对用户可见的摘要未导入。":
    "Summaries whose visibility could not be confirmed were not imported.",
  "历史文件快照未导入，也不会恢复工作区文件。":
    "Historical file snapshots were not imported; workspace files will not be restored.",
  "部分历史记录类型未识别，未导入。": "Some unrecognized history record types were not imported.",
  "文件内存在不属于本会话的记录，已跳过。":
    "Records belonging to another conversation were skipped.",
  "不支持的历史来源。": "This history source is not supported.",
  "WorkBuddy 历史目录无法读取。": "The WorkBuddy history folder could not be read.",
  "部分 WorkBuddy 历史目录无法读取。": "Some WorkBuddy history folders could not be read.",
  "历史会话达到本次扫描数量上限，部分会话未导入。":
    "The conversation scan limit was reached; some conversations were not imported.",
  "未找到 WorkBuddy 会话索引，删除状态未验证。":
    "The WorkBuddy conversation index was not found; deletion status is unverified.",
  "WorkBuddy 会话索引不可安全读取，删除状态未验证；请关闭来源应用后重试。":
    "The WorkBuddy index could not be read safely; deletion status is unverified. Close the source app and retry.",
  "WorkBuddy 会话索引不可安全读取，该目录未导入；请关闭来源应用后重试。":
    "The WorkBuddy conversation index could not be read safely, so this folder was not imported. Close the source app and retry.",
  "历史消息达到本次扫描数量上限，部分会话未导入。":
    "The message scan limit was reached; some conversations were not imported.",
  "部分历史文件路径过长或无效，未导入。":
    "Some history file paths were invalid or too long and were not imported.",
  "部分 WorkBuddy 对话正文无法读取。": "Some WorkBuddy conversation content could not be read.",
  "未找到对应的会话索引，归档和删除状态未验证。":
    "No matching conversation index was found; archive and deletion status are unverified.",
  "来源会话的删除状态未验证。": "The source conversation's deletion status is unverified.",
  "来源会话的归档状态未验证。": "The source conversation's archive status is unverified.",
  "不同目录中存在同 ID 的会话，请核对后选择。":
    "Conversations with the same ID exist in different folders. Review before selecting.",
  "来源会话已归档。": "The source conversation is archived.",
  "来源工作目录无效或不受支持，已忽略。":
    "The source project path is invalid or unsupported and was ignored.",
  "历史超过单次500个会话、30000条消息或64 MiB预算，请选择更小的来源目录后重试。":
    "The scan exceeded 500 conversations, 30,000 messages or 64 MiB. Choose a smaller source folder and retry.",
  "历史超过单次 500 个会话、30000 条消息或 64 MiB 预算，请选择更小的来源目录后重试。":
    "The scan exceeded 500 conversations, 30,000 messages or 64 MiB. Choose a smaller source folder and retry.",
  "无法安全读取该来源。请关闭原软件后重试，并检查路径、格式、文件大小及权限；链接路径和活动数据库不受支持。":
    "This source could not be read safely. Close the source app and check the path, format, file size and permissions. Links and active databases are unsupported.",
  "来源版本没有可识别的会话删除标记，请核对历史。":
    "The source version has no recognizable deletion marker. Review the history.",
  "来源版本缺少会话类型，无法完全识别旧版内部会话。":
    "The source version lacks conversation types; older internal conversations may not be fully identified.",
  "Zcode 会话数超过 500，上限以外的会话未扫描。":
    "Zcode has more than 500 conversations; those beyond the limit were not scanned.",
  "子 Agent、内部工作流或未知类型会话未导入。":
    "Subagent, internal workflow and unknown conversation types were not imported.",
  "来源版本无法识别类型，带父会话的记录已跳过。":
    "The source type could not be identified; records with parent conversations were skipped.",
  "原工作目录无效或不受支持，未导入目录。":
    "The original project path was invalid or unsupported and was not imported.",
  "桌面任务索引不可用，删除状态未验证，归档状态可能不完整。":
    "The desktop task index is unavailable; deletion status is unverified and archive status may be incomplete.",
  "未能唯一匹配桌面任务索引，删除状态未验证，归档状态可能不完整。":
    "No unique desktop task index matched; deletion status is unverified and archive status may be incomplete.",
  "来源版本缺少删除记录，删除状态未验证。":
    "The source version lacks deletion records; deletion status is unverified.",
  "来源版本缺少归档记录，归档状态未验证。":
    "The source version lacks archive records; archive status is unverified.",
  "原会话标题为空、过长或包含控制字符，显示标题已调整。":
    "The original title was empty, too long or contained control characters; its display title was adjusted.",
  "存在过大或格式无效的消息，已跳过。": "Oversized or invalid messages were skipped.",
  "存在无法解析的消息，已跳过。": "Messages that could not be parsed were skipped.",
  "存在过大或格式无效的消息内容，已跳过。": "Oversized or invalid message content was skipped.",
  "存在无法解析的消息内容，已跳过。": "Message content that could not be parsed was skipped.",
  "系统或其他非对话消息未导入。": "System and other non-conversation messages were not imported.",
  "包含无效字符的消息内容未导入。": "Message content with invalid characters was not imported.",
  "部分工具历史超过展示上限，已截断。":
    "Some tool history exceeded the display limit and was truncated.",
  "部分工具历史包含无效字符，已调整。": "Invalid characters in some tool history were adjusted.",
  "附件引用未导入，请在原应用查看。":
    "Attachment references were not imported; view them in the source app.",
  "工具截图和附件未导入，请在原应用查看。":
    "Tool screenshots and attachments were not imported; view them in the source app.",
  "部分非文本或未知类型的消息内容未导入。":
    "Some non-text or unknown message content was not imported.",
  "会话历史达到安全预算，部分内容未扫描。":
    "The history reached its safety budget; some content was not scanned.",
  "Zcode 历史达到安全预算，部分内容未扫描。":
    "Zcode history reached its safety budget; some content was not scanned.",
  "Zcode 桌面任务索引读取失败，无法确认全部删除与归档状态。":
    "The Zcode desktop task index could not be read; deletion and archive status may be incomplete.",
  "Zcode 桌面任务索引不可安全读取，请关闭 Zcode 后重试。":
    "The Zcode desktop task index could not be read safely. Close Zcode and retry.",
  "未找到 Zcode 桌面任务索引，无法确认全部删除与归档状态。":
    "The Zcode desktop task index was not found; deletion and archive status may be incomplete.",
  "Zcode 会话数据库不可读取，若仍在使用请关闭 Zcode 后重试。":
    "The Zcode conversation database could not be read. Close Zcode if it is running and retry.",
  "Zcode 会话数据库路径过长或包含不支持的字符。":
    "The Zcode conversation database path is too long or contains unsupported characters.",
  "原工作目录不符合当前系统的本地绝对路径格式，导入后未绑定工作目录。":
    "The original project path does not match the local absolute path format for this system and will not be linked.",
};

export function historyWarningText(warning: string, en: boolean): string {
  if (!en) return warning;
  const text = warning.trim();
  const recordLimit = /^源文件超过 (\d+) 条记录，后续记录未导入。$/.exec(text);
  if (recordLimit)
    return `The source exceeded ${recordLimit[1]} records; later records were not imported.`;
  const messageLimit = /^会话超过 (\d+) 条消息，后续消息未导入。$/.exec(text);
  if (messageLimit)
    return `The conversation exceeded ${messageLimit[1]} messages; later messages were not imported.`;
  const fileLimit = /^发现超过 (\d+) 个历史文件，本次仅扫描前 (\d+) 个。$/.exec(text);
  if (fileLimit)
    return `More than ${fileLimit[1]} history files were found; only the first ${fileLimit[2]} were scanned.`;
  return EN_WARNINGS[text] ?? `Source notice (original): ${warning}`;
}

const EN_ERRORS: Record<string, string> = {
  "会话导入组件缺失，请重新安装应用。":
    "The conversation import component is missing. Reinstall the app.",
  "会话导入组件缺失，请重新构建应用。":
    "The conversation import component is missing. Rebuild the app.",
  "历史会话扫描已取消。": "The conversation scan was canceled.",
  "历史会话扫描来源无效。": "The conversation scan sources are invalid.",
  "历史会话扫描路径无效。": "The conversation scan path is invalid.",
  "历史会话扫描路径无效，请选择本地绝对路径。": "Choose a valid absolute local path for the scan.",
  "每个历史会话来源只能选择一个自定义扫描路径。":
    "Only one custom path can be selected for each source.",
  "历史会话扫描或导入正在进行，请稍候。":
    "A conversation scan or import is already in progress. Please wait.",
  "历史会话扫描已失效，请重新扫描。": "The conversation scan is no longer valid. Scan again.",
  "历史会话扫描失败，请检查来源和访问权限。":
    "The conversation scan failed. Check the source and access permissions.",
  "历史会话扫描结果无效或超出数量、大小限制，未导入任何内容。":
    "The scan results were invalid or exceeded count or size limits. Nothing was imported.",
  "历史会话导入选择无效。": "The conversation import selection is invalid.",
  "历史会话扫描已过期或失效，请重新扫描。":
    "The conversation scan expired or is no longer valid. Scan again.",
  "所选历史会话不属于当前扫描结果。": "A selected conversation is not part of the current scan.",
  "默认文本供应商或模型已变化或不可用，请配置后重新扫描历史会话。":
    "The default text provider or model changed or is unavailable. Configure it and scan again.",
  "历史会话导入失败，所有更改已回滚。":
    "Conversation import failed. Check imported conversations before retrying.",
  "默认文本供应商或模型已变化，剩余会话未导入；请重新扫描。":
    "The default text provider or model changed. The remaining conversations were not imported; scan again.",
  "管理策略已阻止继续导入，剩余会话未导入。":
    "A management policy stopped the import. The remaining conversations were not imported.",
  "本地数据库或暂存文件读写失败，已停止导入；请检查磁盘空间、文件权限和占用后重试。":
    "The import stopped because the local database or staging files could not be read or written. Check disk space, file permissions and whether files are in use, then retry.",
  "历史会话导入服务已关闭。": "The conversation import service has stopped.",
};

export function historyErrorText(cause: unknown, en: boolean): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (!en && message.includes("历史会话导入失败，所有更改已回滚。"))
    return "历史会话导入失败，请核对已导入的会话后重试。";
  if (!en) return message;
  const match = Object.entries(EN_ERRORS).find(([source]) => message.includes(source));
  return match?.[1] ?? message;
}

export function isHistoryScanCancelled(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause);
  return (
    message.includes("历史会话扫描已取消。") ||
    message.includes("The conversation scan was canceled.")
  );
}

export function initialHistorySelection(candidates: HistoryCandidateView[]): Set<string> {
  return new Set(
    candidates
      .filter((candidate) => !candidate.alreadyImported && !candidate.requiresReview)
      .map((item) => item.id),
  );
}

export function bulkSelectableHistoryCandidates(
  candidates: HistoryCandidateView[],
  includeReview = false,
): HistoryCandidateView[] {
  return candidates.filter(
    (candidate) => !candidate.alreadyImported && (includeReview || !candidate.requiresReview),
  );
}

export function selectedHistoryReviewCount(
  candidates: HistoryCandidateView[],
  selected: Set<string>,
): number {
  return candidates.filter(
    (candidate) =>
      !candidate.alreadyImported && candidate.requiresReview && selected.has(candidate.id),
  ).length;
}

export function historyScanExpired(expiresAt: string, now = Date.now()): boolean {
  const expiry = Date.parse(expiresAt);
  return !Number.isFinite(expiry) || expiry <= now;
}

export function matchingHistoryCandidates(
  candidates: HistoryCandidateView[],
  query: string,
  source: HistoryImportSource | "",
  project: string,
): HistoryCandidateView[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return candidates.filter((candidate) => {
    if (source && candidate.source !== source) return false;
    if (project && workspaceKey(candidate.workspacePath) !== project) return false;
    const text =
      `${candidate.title} ${candidate.workspacePath ?? ""} ${candidate.excerpt}`.toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export function updateHistorySelection(
  current: Set<string>,
  candidates: HistoryCandidateView[],
  checked: boolean,
): Set<string> {
  const next = new Set(current);
  for (const candidate of candidates) {
    if (candidate.alreadyImported) continue;
    if (checked) next.add(candidate.id);
    else next.delete(candidate.id);
  }
  return next;
}

export function selectedHistoryCandidateIds(
  candidates: HistoryCandidateView[],
  selected: Set<string>,
): string[] {
  return candidates
    .filter((candidate) => !candidate.alreadyImported && selected.has(candidate.id))
    .map((candidate) => candidate.id);
}

type HistoryOperation = { id: string; phase: "scan" | "import" };

export function isCurrentHistoryImportProgress(
  operation: HistoryOperation | null,
  progress: HistoryImportProgress,
): boolean {
  return operation?.id === progress.operationId && operation.phase === progress.phase;
}

export function historyImportProgressValue(progress: HistoryImportProgress | null): number | null {
  if (progress?.phase !== "import" || progress.total === null || progress.total <= 0) return null;
  return progress.completed;
}

export function formatHistoryBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2).replace(/\.00$/, "")} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2).replace(/\.00$/, "")} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(2).replace(/\.00$/, "")} KiB`;
  return `${bytes} B`;
}

export function historySelectionAfterImport(
  candidates: HistoryCandidateView[],
  selected: Set<string>,
  completedCandidateIds: string[] | undefined,
): { candidates: HistoryCandidateView[]; selected: Set<string> } {
  const completed = new Set(completedCandidateIds ?? []);
  return {
    candidates: candidates.map((candidate) =>
      completed.has(candidate.id) ? { ...candidate, alreadyImported: true } : candidate,
    ),
    selected: new Set([...selected].filter((id) => !completed.has(id))),
  };
}

export function isPartialHistoryImport(result: HistoryImportResult): boolean {
  return !!result.cancelled || (result.failed ?? 0) > 0 || !!result.stoppedReason;
}

export function historyImportResultText(result: HistoryImportResult, en: boolean): string {
  const partial = isPartialHistoryImport(result);
  const needsRescan =
    partial && !result.completedCandidateIds && result.imported + result.skipped > 0;
  const model = `${result.defaultModel.providerName} / ${result.defaultModel.modelName}`;
  const reason = result.stoppedReason ? historyErrorText(result.stoppedReason, en) : "";
  if (en) {
    return `${result.cancelled ? "Import canceled. " : ""}Imported ${result.imported} conversations and ${result.messageCount} messages; ${result.skipped} skipped${result.failed ? `, ${result.failed} failed` : ""}. Actual default model: ${model}.${reason ? ` ${reason}` : ""}${partial ? " Completed conversations remain saved; review the remaining selection before retrying." : ""}${needsRescan ? " Scan again to refresh imported status." : ""}`;
  }
  return `${result.cancelled ? "导入已取消。" : ""}已导入 ${result.imported} 个会话、${result.messageCount} 条消息，跳过 ${result.skipped} 个${result.failed ? `，失败 ${result.failed} 个` : ""}。实际默认模型：${model}。${reason}${partial ? "已完成的会话已保留，请核对剩余选择后重试。" : ""}${needsRescan ? "请重新扫描以刷新已导入状态。" : ""}`;
}

export function HistoryImportProgressView({
  phase,
  progress,
  cancelling,
  onCancel,
  en,
}: {
  phase: HistoryOperation["phase"];
  progress: HistoryImportProgress | null;
  cancelling: boolean;
  onCancel: () => void;
  en: boolean;
}) {
  const stage = progress?.stage;
  const stageLabels = en
    ? {
        discover: "Discovering history",
        copy: "Copying a database snapshot",
        parse: "Reading history",
        write: "Importing conversations",
        complete: "Finishing",
        cancelled: "Stopping",
        error: "Finishing after an error",
      }
    : {
        discover: "正在查找历史",
        copy: "正在复制数据库快照",
        parse: "正在读取历史",
        write: "正在导入会话",
        complete: "正在完成",
        cancelled: "正在停止",
        error: "正在处理错误",
      };
  const label = stage
    ? stageLabels[stage]
    : phase === "scan"
      ? en
        ? "Preparing to scan"
        : "正在准备扫描"
      : en
        ? "Preparing to import"
        : "正在准备导入";
  const currentValue = historyImportProgressValue(progress);
  return (
    <div className="history-import__progress" data-testid="history-progress">
      <div className="history-import__progress-heading">
        <span role="status" aria-live="polite">
          {label}
          {progress?.source ? ` · ${HISTORY_SOURCE_NAMES[progress.source]}` : ""}
        </span>
        <button
          className="btn btn--secondary btn--compact"
          type="button"
          data-testid="history-cancel"
          disabled={cancelling}
          onClick={onCancel}
        >
          <X aria-hidden="true" size={14} />
          {cancelling
            ? en
              ? "Stopping…"
              : "正在停止…"
            : phase === "scan"
              ? en
                ? "Cancel scan"
                : "取消扫描"
              : en
                ? "Cancel import"
                : "取消导入"}
        </button>
      </div>
      <progress
        className="history-import__progress-bar"
        aria-label={
          phase === "scan"
            ? en
              ? "Scanning history"
              : "扫描历史"
            : en
              ? "Importing conversations"
              : "导入会话"
        }
        {...(currentValue !== null && progress?.total
          ? { value: currentValue, max: progress.total }
          : {})}
      />
      {progress ? (
        <div className="history-import__progress-metrics">
          {phase === "scan" ? (
            <>
              <span>
                {en ? "Read (budget)" : "已读取（预算）"}{" "}
                {formatHistoryBytes(progress.bytesProcessed)} /{" "}
                {formatHistoryBytes(progress.byteBudget)}
              </span>
              <span>
                {en ? "Snapshot copies, cumulative" : "快照累计复制"}{" "}
                {formatHistoryBytes(progress.copiedBytes)}
              </span>
              <span>
                {en ? "Conversations" : "会话"}{" "}
                {progress.sessions.toLocaleString(en ? "en-US" : "zh-CN")}
              </span>
              <span>
                {en ? "Messages" : "消息"}{" "}
                {progress.messages.toLocaleString(en ? "en-US" : "zh-CN")}
              </span>
            </>
          ) : (
            <>
              <span>
                {progress.total === null
                  ? en
                    ? `${progress.completed.toLocaleString("en-US")} conversations processed`
                    : `已处理 ${progress.completed.toLocaleString("zh-CN")} 个会话`
                  : en
                    ? `${progress.completed.toLocaleString("en-US")} / ${progress.total.toLocaleString("en-US")} conversations processed`
                    : `已处理 ${progress.completed.toLocaleString("zh-CN")} / ${progress.total.toLocaleString("zh-CN")} 个会话`}
              </span>
              <span>
                {en ? "Saved conversations" : "已保存会话"}{" "}
                {progress.sessions.toLocaleString(en ? "en-US" : "zh-CN")}
              </span>
              <span>
                {en ? "Saved messages" : "已保存消息"}{" "}
                {progress.messages.toLocaleString(en ? "en-US" : "zh-CN")}
              </span>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function historyScanInput(
  sources: HistoryImportSource[],
  customPaths: Partial<Record<HistoryImportSource, string>>,
  onlySource?: HistoryImportSource,
): HistoryScanInput {
  const selectedSources = onlySource ? sources.filter((source) => source === onlySource) : sources;
  return {
    sources: [...selectedSources],
    customPaths: selectedSources.flatMap((source) =>
      customPaths[source] ? [{ source, path: customPaths[source] as string }] : [],
    ),
  };
}

export function HistoryImport({
  disabled,
  onChanged,
  onBusyChange,
}: {
  disabled: boolean;
  onChanged: () => Promise<void>;
  onBusyChange: (busy: boolean) => void;
}) {
  const en = useLocale() === "en";
  const { confirm } = useDialog();
  const [open, setOpen] = useState(false);
  const [sources, setSources] = useState<HistoryImportSource[]>([...HISTORY_IMPORT_SOURCES]);
  const [customPaths, setCustomPaths] = useState<Partial<Record<HistoryImportSource, string>>>({});
  const [busy, setBusy] = useState<"path" | "scan" | "import" | null>(null);
  const [scannedSource, setScannedSource] = useState<HistoryImportSource | null>(null);
  const [scan, setScan] = useState<HistoryScanResult | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [includeReview, setIncludeReview] = useState(false);
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<HistoryImportSource | "">("");
  const [projectFilter, setProjectFilter] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [notice, setNotice] = useState<HistoryImportResult | null>(null);
  const [activeOperation, setActiveOperation] = useState<HistoryOperation | null>(null);
  const [progress, setProgress] = useState<HistoryImportProgress | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const generation = useRef(0);
  const busyRef = useRef(false);
  const operationRef = useRef<HistoryOperation | null>(null);
  const cancellingRef = useRef(false);
  const selectAllRef = useRef<HTMLInputElement>(null);

  useEffect(
    () =>
      window.mingshen.onHistoryImportProgress((update) => {
        if (isCurrentHistoryImportProgress(operationRef.current, update)) setProgress(update);
      }),
    [],
  );
  useEffect(
    () => () => {
      generation.current += 1;
      const operation = operationRef.current;
      operationRef.current = null;
      if (operation) void window.mingshen.cancelLocalHistory(operation.id).catch(() => undefined);
      if (busyRef.current) {
        busyRef.current = false;
        onBusyChange(false);
      }
    },
    [onBusyChange],
  );
  useEffect(() => {
    if (!scan) return;
    setClock(Date.now());
    const remaining = Date.parse(scan.expiresAt) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) return;
    const timer = window.setTimeout(
      () => setClock(Date.now()),
      Math.min(remaining + 1, 2147483647),
    );
    return () => window.clearTimeout(timer);
  }, [scan]);

  const projects = useMemo(() => {
    const paths = new Map<string, string | null>();
    for (const candidate of scan?.candidates ?? []) {
      const key = workspaceKey(candidate.workspacePath);
      if (!paths.has(key)) paths.set(key, candidate.workspacePath);
    }
    return [...paths].sort((left, right) => (left[1] ?? "").localeCompare(right[1] ?? ""));
  }, [scan]);
  const filtered = useMemo(
    () => matchingHistoryCandidates(scan?.candidates ?? [], query, sourceFilter, projectFilter),
    [scan, query, sourceFilter, projectFilter],
  );
  const selectable = useMemo(
    () => bulkSelectableHistoryCandidates(filtered, includeReview),
    [filtered, includeReview],
  );
  const selectedIds = useMemo(
    () => selectedHistoryCandidateIds(scan?.candidates ?? [], selected),
    [scan, selected],
  );
  const matchingSelected = useMemo(
    () => selectable.filter((candidate) => selected.has(candidate.id)).length,
    [selectable, selected],
  );
  const hasReviewCandidates = useMemo(
    () => filtered.some((candidate) => candidate.requiresReview && !candidate.alreadyImported),
    [filtered],
  );
  const hasAnyReviewCandidates = useMemo(
    () =>
      scan?.candidates.some((candidate) => candidate.requiresReview && !candidate.alreadyImported),
    [scan],
  );
  const allMatchingSelected = selectable.length > 0 && matchingSelected === selectable.length;
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const rows = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const expired = scan ? historyScanExpired(scan.expiresAt, clock) : false;
  const locked = disabled || busy !== null;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = matchingSelected > 0 && !allMatchingSelected;
    }
  }, [allMatchingSelected, matchingSelected]);

  function clearScan(preserveFilters = false) {
    setScan(null);
    setScannedSource(null);
    setSelected(new Set());
    setIncludeReview(false);
    if (!preserveFilters) {
      setQuery("");
      setSourceFilter("");
      setProjectFilter("");
    }
    setPage(1);
    setError("");
    setStatusMessage("");
    setNotice(null);
  }

  function begin(action: "path" | "scan" | "import"): number | null {
    if (busyRef.current || disabled) return null;
    busyRef.current = true;
    setBusy(action);
    onBusyChange(true);
    return ++generation.current;
  }

  function finish(ticket: number) {
    if (ticket !== generation.current) return;
    endOperation();
    busyRef.current = false;
    setBusy(null);
    onBusyChange(false);
  }

  function endOperation() {
    operationRef.current = null;
    cancellingRef.current = false;
    setActiveOperation(null);
    setProgress(null);
    setCancelling(false);
  }

  function startOperation(phase: HistoryOperation["phase"]): HistoryOperation {
    const operation = { id: crypto.randomUUID(), phase };
    operationRef.current = operation;
    cancellingRef.current = false;
    setActiveOperation(operation);
    setProgress(null);
    setCancelling(false);
    return operation;
  }

  async function cancelOperation() {
    const operation = operationRef.current;
    if (!operation || cancellingRef.current) return;
    cancellingRef.current = true;
    setCancelling(true);
    try {
      const result = await window.mingshen.cancelLocalHistory(operation.id);
      if (operationRef.current !== operation || result.cancelled) return;
      cancellingRef.current = false;
      setCancelling(false);
      setError(
        en
          ? "The operation could not be stopped. It may have already finished."
          : "无法停止当前操作，操作可能已经结束。",
      );
    } catch (cause) {
      if (operationRef.current !== operation) return;
      cancellingRef.current = false;
      setCancelling(false);
      setError(historyErrorText(cause, en));
    }
  }

  async function choosePath(source: HistoryImportSource, kind: "directory" | "file") {
    const ticket = begin("path");
    if (ticket === null) return;
    setError("");
    try {
      const path = await window.mingshen.chooseLocalHistoryPath(source, kind);
      if (ticket !== generation.current) return;
      if (path) {
        clearScan();
        setCustomPaths((current) => ({ ...current, [source]: path }));
      }
    } catch (cause) {
      if (ticket === generation.current) setError(historyErrorText(cause, en));
    } finally {
      finish(ticket);
    }
  }

  async function runScan(onlySource?: HistoryImportSource) {
    const input = historyScanInput(sources, customPaths, onlySource);
    if (!input.sources.length) return;
    const ticket = begin("scan");
    if (ticket === null) return;
    clearScan(Boolean(onlySource));
    setScannedSource(onlySource ?? null);
    const operation = startOperation("scan");
    try {
      const result = await window.mingshen.scanLocalHistory({
        ...input,
        operationId: operation.id,
      });
      if (ticket !== generation.current) return;
      setScan(result);
      setClock(Date.now());
      setSelected(initialHistorySelection(result.candidates));
    } catch (cause) {
      if (ticket === generation.current) {
        if (isHistoryScanCancelled(cause)) {
          setStatusMessage(
            en ? "Scan canceled. No conversations were imported." : "扫描已取消，未导入任何会话。",
          );
        } else {
          setError(historyErrorText(cause, en));
        }
      }
    } finally {
      finish(ticket);
    }
  }

  async function runImport() {
    if (!scan?.defaultModel || !selectedIds.length || historyScanExpired(scan.expiresAt)) return;
    const ticket = begin("import");
    if (ticket === null) return;
    setError("");
    setStatusMessage("");
    setNotice(null);
    try {
      const model = `${scan.defaultModel.providerName} / ${scan.defaultModel.modelName}`;
      const reviewCount = selectedHistoryReviewCount(scan.candidates, selected);
      const accepted = await confirm({
        title: en ? "Import selected conversations?" : "导入所选会话？",
        description: en
          ? `Import ${selectedIds.length} conversations using ${model}.${reviewCount ? ` ${reviewCount} selected ${reviewCount === 1 ? "conversation requires" : "conversations require"} review; history may be incomplete, contain outdated drafts or lack attachments.` : ""} Continuing a conversation can send its history, including plain-text tool records, to that provider. If the default model changes, scan again before importing.`
          : `将导入 ${selectedIds.length} 个会话，默认模型为 ${model}。${reviewCount ? `其中 ${reviewCount} 个需要核对，历史可能不完整、包含旧稿或缺少附件。` : ""}继续对话时，包括纯文本工具记录在内的历史可能发送给该供应商。若默认模型变化，请重新扫描后导入。`,
        confirmLabel: en ? "Import" : "导入",
        cancelLabel: en ? "Cancel" : "取消",
      });
      if (!accepted || ticket !== generation.current) return;
      if (historyScanExpired(scan.expiresAt)) {
        setError(
          en
            ? "The scan expired. Scan again before importing."
            : "扫描结果已过期，请重新扫描后导入。",
        );
        setClock(Date.now());
        return;
      }
      const operation = startOperation("import");
      const result = await window.mingshen.importLocalHistory({
        scanId: scan.scanId,
        candidateIds: selectedIds,
        operationId: operation.id,
      });
      if (ticket !== generation.current) return;
      endOperation();
      if (isPartialHistoryImport(result)) {
        const remaining = historySelectionAfterImport(
          scan.candidates,
          selected,
          result.completedCandidateIds,
        );
        setScan({
          ...scan,
          expiresAt: result.expiresAt ?? scan.expiresAt,
          candidates: remaining.candidates,
        });
        setClock(Date.now());
        setSelected(remaining.selected);
      } else {
        setScan(null);
        setSelected(new Set());
      }
      setNotice(result);
      try {
        await onChanged();
      } catch {
        if (ticket === generation.current) {
          setError(
            en
              ? "The conversation list could not refresh. Reopen settings to refresh it."
              : "会话列表刷新失败，请重新打开设置刷新列表。",
          );
        }
      }
    } catch (cause) {
      if (ticket === generation.current) {
        setError(historyErrorText(cause, en));
        if (operationRef.current?.phase === "import") {
          endOperation();
          try {
            await onChanged();
          } catch {
            // The import error remains visible; the list can be refreshed later.
          }
        }
      }
    } finally {
      finish(ticket);
    }
  }

  return (
    <section className="settings-block history-import" aria-busy={busy !== null}>
      <div className="settings-block__heading">
        <div>
          <h3>{en ? "Import conversations from other agents" : "导入其他 Agent 的会话"}</h3>
          <p>
            {en
              ? "Review local conversations before importing them into Mingshen Harness."
              : "扫描本地历史，确认后导入 Mingshen Harness。"}
          </p>
        </div>
        <button
          className="icon-button"
          type="button"
          data-testid="history-import-toggle"
          disabled={locked}
          aria-expanded={open}
          aria-label={
            en ? (open ? "Collapse import" : "Expand import") : open ? "收起导入" : "展开导入"
          }
          title={en ? (open ? "Collapse import" : "Expand import") : open ? "收起导入" : "展开导入"}
          onClick={() => setOpen(!open)}
        >
          {open ? (
            <ChevronDown aria-hidden="true" size={17} />
          ) : (
            <ChevronRight aria-hidden="true" size={17} />
          )}
        </button>
      </div>
      {open ? (
        <div className="history-import__body" data-testid="history-import-panel">
          <p className="form-note">
            {en
              ? "Titles, times, project links, user and assistant messages, and plain-text tool history are kept. Project files, attachments, permissions, and execution state are not transferred; imported history does not start a task."
              : "保留标题、时间、项目目录关联、用户和助手消息及纯文本工具历史；不搬运项目文件、附件、权限和执行状态，导入后不会自动开始任务。"}
          </p>
          <fieldset className="field-group history-import__sources" disabled={locked}>
            <legend>{en ? "Sources" : "来源"}</legend>
            {HISTORY_IMPORT_SOURCES.map((source) => (
              <div className="history-import__source" key={source}>
                <label className="check-row" title={HISTORY_SOURCE_NAMES[source]}>
                  <input
                    type="checkbox"
                    data-testid={`history-source-${source}`}
                    checked={sources.includes(source)}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      clearScan();
                      setSources((current) =>
                        checked ? [...current, source] : current.filter((item) => item !== source),
                      );
                    }}
                  />
                  <span>{HISTORY_SOURCE_NAMES[source]}</span>
                </label>
                <button
                  className="icon-button"
                  type="button"
                  data-testid={`history-path-${source}`}
                  disabled={!sources.includes(source)}
                  title={
                    en
                      ? `Choose ${HISTORY_SOURCE_NAMES[source]} folder`
                      : `选择 ${HISTORY_SOURCE_NAMES[source]} 文件夹`
                  }
                  aria-label={
                    en
                      ? `Choose ${HISTORY_SOURCE_NAMES[source]} folder`
                      : `选择 ${HISTORY_SOURCE_NAMES[source]} 文件夹`
                  }
                  onClick={() => void choosePath(source, "directory")}
                >
                  <FolderOpen aria-hidden="true" size={15} />
                </button>
                <button
                  className="icon-button"
                  type="button"
                  data-testid={`history-file-${source}`}
                  disabled={!sources.includes(source)}
                  title={
                    en
                      ? `Choose ${HISTORY_SOURCE_NAMES[source]} file`
                      : `选择 ${HISTORY_SOURCE_NAMES[source]} 文件`
                  }
                  aria-label={
                    en
                      ? `Choose ${HISTORY_SOURCE_NAMES[source]} file`
                      : `选择 ${HISTORY_SOURCE_NAMES[source]} 文件`
                  }
                  onClick={() => void choosePath(source, "file")}
                >
                  <FileUp aria-hidden="true" size={15} />
                </button>
                {customPaths[source] ? (
                  <>
                    <span
                      className="history-import__path"
                      title={customPaths[source]}
                      data-testid={`history-path-value-${source}`}
                    >
                      {customPaths[source]}
                    </span>
                    <button
                      className="icon-button"
                      type="button"
                      data-testid={`history-path-clear-${source}`}
                      title={
                        en
                          ? `Clear ${HISTORY_SOURCE_NAMES[source]} path`
                          : `清除 ${HISTORY_SOURCE_NAMES[source]} 路径`
                      }
                      aria-label={
                        en
                          ? `Clear ${HISTORY_SOURCE_NAMES[source]} path`
                          : `清除 ${HISTORY_SOURCE_NAMES[source]} 路径`
                      }
                      onClick={() => {
                        clearScan();
                        setCustomPaths((current) => {
                          const next = { ...current };
                          delete next[source];
                          return next;
                        });
                      }}
                    >
                      <X aria-hidden="true" size={14} />
                    </button>
                  </>
                ) : null}
              </div>
            ))}
          </fieldset>
          <div className="history-import__actions">
            <button
              className="btn btn--secondary"
              type="button"
              data-testid="history-scan"
              disabled={locked || !sources.length}
              onClick={() => void runScan()}
            >
              {busy === "scan" ? (
                <LoaderCircle className="spin" aria-hidden="true" size={15} />
              ) : (
                <RefreshCw aria-hidden="true" size={15} />
              )}
              {en ? "Scan" : "扫描"}
            </button>
            {busy === "scan" && scannedSource ? (
              <span role="status" data-testid="history-rescan-progress">
                {en
                  ? `Scanning ${HISTORY_SOURCE_NAMES[scannedSource]} only…`
                  : `正在单独扫描 ${HISTORY_SOURCE_NAMES[scannedSource]}…`}
              </span>
            ) : null}
          </div>
          {activeOperation ? (
            <HistoryImportProgressView
              phase={activeOperation.phase}
              progress={progress}
              cancelling={cancelling}
              onCancel={() => void cancelOperation()}
              en={en}
            />
          ) : null}
          {error ? (
            <p className="form-error" role="alert" data-testid="history-error">
              {error}
            </p>
          ) : null}
          {statusMessage ? (
            <p
              className="history-import__notice"
              role="status"
              data-testid="history-status-message"
            >
              {statusMessage}
            </p>
          ) : null}
          {notice ? (
            <p
              className={`history-import__notice${isPartialHistoryImport(notice) ? " history-import__notice--partial" : ""}`}
              role="status"
              data-testid="history-result"
            >
              {historyImportResultText(notice, en)}
            </p>
          ) : null}
          {scan ? (
            <div className="history-import__results">
              {scannedSource ? (
                <p className="form-note" data-testid="history-rescan-scope">
                  {en
                    ? `Results are from ${HISTORY_SOURCE_NAMES[scannedSource]} only. Other sources are not included; previous filters remain active.`
                    : `本次仅显示 ${HISTORY_SOURCE_NAMES[scannedSource]} 的扫描结果，不包含其他来源；此前的筛选条件仍然生效。`}
                </p>
              ) : null}
              <section
                className="history-import__statuses"
                aria-label={en ? "Source results" : "来源结果"}
              >
                {scan.sources.map((status) => (
                  <div
                    className="history-import__status"
                    key={status.source}
                    data-testid={`history-status-${status.source}`}
                  >
                    <strong>{HISTORY_SOURCE_NAMES[status.source]}</strong>
                    <span>
                      {status.status === "found"
                        ? en
                          ? "Found"
                          : "已发现"
                        : status.status === "not_found"
                          ? en
                            ? "Not found"
                            : "未找到"
                          : status.status === "unsupported"
                            ? en
                              ? "Not supported"
                              : "暂不支持"
                            : en
                              ? "Scan incomplete"
                              : "扫描未完整"}
                      {en
                        ? ` · ${status.count} conversations identified`
                        : ` · 已识别 ${status.count} 个会话`}
                    </span>
                    <button
                      className="icon-button history-import__rescan"
                      type="button"
                      data-testid={`history-rescan-${status.source}`}
                      disabled={locked}
                      title={
                        en
                          ? `Scan ${HISTORY_SOURCE_NAMES[status.source]} only`
                          : `单独重扫 ${HISTORY_SOURCE_NAMES[status.source]}`
                      }
                      aria-label={
                        en
                          ? `Scan ${HISTORY_SOURCE_NAMES[status.source]} only`
                          : `单独重扫 ${HISTORY_SOURCE_NAMES[status.source]}`
                      }
                      onClick={() => void runScan(status.source)}
                    >
                      <RefreshCw aria-hidden="true" size={15} />
                    </button>
                    {status.warnings.map((warning) => (
                      <small key={warning}>{historyWarningText(warning, en)}</small>
                    ))}
                  </div>
                ))}
              </section>
              <p className="history-import__model" data-testid="history-default-model">
                {scan.defaultModel
                  ? en
                    ? `Default model: ${scan.defaultModel.providerName} / ${scan.defaultModel.modelName}`
                    : `默认模型：${scan.defaultModel.providerName} / ${scan.defaultModel.modelName}`
                  : en
                    ? "Configure a default model in Providers & Models before importing."
                    : "请先在“供应商与模型”中配置默认模型，再导入会话。"}
              </p>
              {expired ? (
                <p className="form-error" role="alert">
                  {en
                    ? "The scan expired. Scan again before importing."
                    : "扫描结果已过期，请重新扫描后导入。"}
                </p>
              ) : null}
              {scan.candidates.length ? (
                <>
                  <div className="history-import__filters">
                    <label className="field history-import__search">
                      <span>
                        {en ? "Search title, project or excerpt" : "搜索标题、项目或摘要"}
                      </span>
                      <input
                        type="search"
                        data-testid="history-search"
                        value={query}
                        disabled={locked}
                        onChange={(event) => {
                          setQuery(event.target.value);
                          setPage(1);
                        }}
                      />
                    </label>
                    <label className="field">
                      <span>{en ? "Source" : "来源"}</span>
                      <select
                        data-testid="history-source-filter"
                        value={sourceFilter}
                        disabled={locked}
                        onChange={(event) => {
                          setSourceFilter(event.target.value as HistoryImportSource | "");
                          setPage(1);
                        }}
                      >
                        <option value="">{en ? "All sources" : "全部来源"}</option>
                        {HISTORY_IMPORT_SOURCES.map((source) => (
                          <option key={source} value={source}>
                            {HISTORY_SOURCE_NAMES[source]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>{en ? "Project" : "项目"}</span>
                      <select
                        data-testid="history-project-filter"
                        value={projectFilter}
                        disabled={locked}
                        onChange={(event) => {
                          setProjectFilter(event.target.value);
                          setPage(1);
                        }}
                      >
                        <option value="">{en ? "All projects" : "全部项目"}</option>
                        {projectFilter && !projects.some(([key]) => key === projectFilter) ? (
                          <option value={projectFilter}>
                            {en
                              ? `Previous project (not in these results): ${projectFilter}`
                              : `此前的项目（不在本次结果中）：${projectFilter}`}
                          </option>
                        ) : null}
                        {projects.map(([key, path]) => (
                          <option key={key} value={key}>
                            {path ?? (en ? "No project" : "未关联项目")}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="history-import__toolbar">
                    <label className="check-row">
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        data-testid="history-select-all"
                        checked={allMatchingSelected}
                        disabled={locked || !selectable.length}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setSelected((current) =>
                            updateHistorySelection(current, selectable, checked),
                          );
                        }}
                      />
                      <span>
                        {includeReview
                          ? en
                            ? `Select all matching unimported conversations (${selectable.length})`
                            : `全选匹配的未导入会话（${selectable.length}）`
                          : en
                            ? `Select all eligible matches (${selectable.length})`
                            : `全选可直接选择的匹配会话（${selectable.length}）`}
                      </span>
                    </label>
                    <span role="status">
                      {en ? `${selectedIds.length} selected` : `已选 ${selectedIds.length} 个`}
                    </span>
                  </div>
                  {hasAnyReviewCandidates ? (
                    <label className="check-row history-import__review-opt-in">
                      <input
                        type="checkbox"
                        data-testid="history-include-review"
                        checked={includeReview}
                        disabled={locked}
                        onChange={(event) => setIncludeReview(event.target.checked)}
                      />
                      <span>
                        {en
                          ? "I reviewed the source; include histories requiring review in select all."
                          : "我已核对来源，批量纳入需核对的历史"}
                      </span>
                    </label>
                  ) : null}
                  {hasReviewCandidates ? (
                    <p className="form-note" data-testid="history-review-selection-note">
                      {includeReview
                        ? en
                          ? "Select all includes histories requiring review in the current results."
                          : "当前结果中需核对的历史已纳入全选范围。"
                        : en
                          ? "Review incomplete histories before selecting them. Select all excludes them by default."
                          : "需核对的历史默认不包含在全选中，也可逐条勾选。"}
                    </p>
                  ) : null}
                  <div className="history-import__list" data-testid="history-candidates">
                    {rows.length ? (
                      rows.map((candidate) => (
                        <label
                          className="history-import__row"
                          key={candidate.id}
                          data-testid="history-candidate"
                          data-candidate-id={candidate.id}
                          data-source={candidate.source}
                          data-selected={selected.has(candidate.id)}
                        >
                          <input
                            type="checkbox"
                            data-testid="history-candidate-select"
                            aria-label={
                              en
                                ? `Select conversation: ${candidate.title}`
                                : `选择会话：${candidate.title}`
                            }
                            aria-describedby={
                              candidate.requiresReview
                                ? `history-candidate-${candidate.id}-review`
                                : undefined
                            }
                            checked={!candidate.alreadyImported && selected.has(candidate.id)}
                            disabled={locked || candidate.alreadyImported}
                            onChange={(event) => {
                              const checked = event.target.checked;
                              setSelected((current) =>
                                updateHistorySelection(current, [candidate], checked),
                              );
                            }}
                          />
                          <span className="history-import__row-copy">
                            <strong title={candidate.title}>{candidate.title}</strong>
                            <small>
                              <span>{HISTORY_SOURCE_NAMES[candidate.source]}</span>
                              <span>
                                {en
                                  ? `${candidate.messageCount} messages`
                                  : `${candidate.messageCount} 条消息`}
                              </span>
                              {candidate.archived ? (
                                <span>{en ? "Archived" : "已归档"}</span>
                              ) : null}
                              {candidate.alreadyImported ? (
                                <span>{en ? "Already imported" : "已导入"}</span>
                              ) : null}
                            </small>
                            <span
                              className="history-import__row-path"
                              title={candidate.workspacePath ?? ""}
                            >
                              {candidate.workspacePath ?? (en ? "No project" : "未关联项目")}
                            </span>
                            {candidate.excerpt ? (
                              <span className="history-import__excerpt">{candidate.excerpt}</span>
                            ) : null}
                            {candidate.requiresReview ? (
                              <span
                                className="history-import__warning"
                                data-testid="history-candidate-requires-review"
                                id={`history-candidate-${candidate.id}-review`}
                              >
                                {en
                                  ? "Review the source and current version before selecting."
                                  : "请核对来源及当前版本后再选择。"}
                              </span>
                            ) : null}
                            {candidate.warnings.map((warning) => (
                              <span className="history-import__warning" key={warning}>
                                {historyWarningText(warning, en)}
                              </span>
                            ))}
                          </span>
                          {Number.isFinite(
                            Date.parse(candidate.updatedAt ?? candidate.createdAt ?? ""),
                          ) ? (
                            <time
                              dateTime={candidate.updatedAt ?? candidate.createdAt ?? undefined}
                            >
                              {new Date(
                                candidate.updatedAt ?? candidate.createdAt ?? "",
                              ).toLocaleDateString(en ? "en-US" : "zh-CN")}
                            </time>
                          ) : null}
                        </label>
                      ))
                    ) : (
                      <p className="quiet-copy">
                        {en ? "No conversations match these filters." : "没有匹配的会话。"}
                        {scannedSource && (query || sourceFilter || projectFilter) ? (
                          <>
                            {" "}
                            <button
                              className="btn btn--ghost btn--compact"
                              type="button"
                              data-testid="history-clear-filters"
                              disabled={locked}
                              onClick={() => {
                                setQuery("");
                                setSourceFilter("");
                                setProjectFilter("");
                                setPage(1);
                              }}
                            >
                              {en ? "Clear filters" : "清除筛选"}
                            </button>
                          </>
                        ) : null}
                      </p>
                    )}
                  </div>
                  {pageCount > 1 ? (
                    <div className="history-import__pagination">
                      <span>
                        {en
                          ? `Page ${currentPage} / ${pageCount}, ${filtered.length} conversations`
                          : `第 ${currentPage} / ${pageCount} 页，共 ${filtered.length} 个会话`}
                      </span>
                      <button
                        className="icon-button"
                        type="button"
                        data-testid="history-page-previous"
                        disabled={locked || currentPage <= 1}
                        title={en ? "Previous page" : "上一页"}
                        aria-label={en ? "Previous page" : "上一页"}
                        onClick={() => setPage(currentPage - 1)}
                      >
                        <ChevronLeft aria-hidden="true" size={16} />
                      </button>
                      <button
                        className="icon-button"
                        type="button"
                        data-testid="history-page-next"
                        disabled={locked || currentPage >= pageCount}
                        title={en ? "Next page" : "下一页"}
                        aria-label={en ? "Next page" : "下一页"}
                        onClick={() => setPage(currentPage + 1)}
                      >
                        <ChevronRight aria-hidden="true" size={16} />
                      </button>
                    </div>
                  ) : null}
                  <div className="history-import__actions history-import__submit">
                    <span>
                      {en
                        ? `${selectedIds.length} conversations selected`
                        : `已选择 ${selectedIds.length} 个会话`}
                    </span>
                    <button
                      className="btn btn--primary"
                      type="button"
                      data-testid="history-import"
                      disabled={locked || expired || !selectedIds.length || !scan.defaultModel}
                      onClick={() => void runImport()}
                    >
                      {busy === "import" ? (
                        <LoaderCircle className="spin" aria-hidden="true" size={15} />
                      ) : (
                        <Download aria-hidden="true" size={15} />
                      )}
                      {en ? "Import selected" : "导入所选会话"}
                    </button>
                  </div>
                </>
              ) : (
                <p className="form-note">
                  {en
                    ? "No importable conversations were identified in this scan. Check the source status and warnings; an incomplete scan does not mean the source has no history."
                    : "本次扫描未识别到可导入的会话。请查看来源状态及警告；扫描未完整并不代表来源没有历史。"}
                </p>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
