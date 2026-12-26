import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import {
  Command as CommandIcon,
  FileCode2,
  Files,
  History,
  Image,
  LayoutDashboard,
  LoaderCircle,
  MessageSquareText,
  MonitorCog,
  PanelTop,
  RotateCcw,
  Search,
  Settings,
  SquareTerminal,
  Workflow,
  Wrench,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CustomCommandView, SessionView } from "../../../shared/domain";
import type {
  SessionProjectContexts,
  WorkspaceFileSearchItem,
} from "../../../shared/project-navigation";
import { useLocale } from "../i18n";
import { tr } from "../i18n/index";
import {
  commandPaletteCommandAvailable,
  currentPaletteSession,
  paletteSearchScopeMatches,
} from "../lib/command-palette-policy";
import { formatRelativeTime } from "../lib/format";
import { beginLatestRequest, invalidateLatestRequests } from "../lib/latest-request";
import {
  mergeWorkspaceFileSearchItems,
  WorkspaceFileSearchPages,
} from "../lib/workspace-file-search-pages";
import { SearchMatch } from "./SearchMatch";
import "./CommandPalette.css";

export interface CommandPaletteProps {
  onClose: () => void;
  sessionId?: string | null;
  selectedSession: SessionView | null;
  onOpenFile: (absolutePath: string) => void;
  onSelectSession: (sessionId: string) => void;
  onCommand: (commandId: string) => void;
}

interface CommandEntry {
  id: string;
  label: string;
  description: string;
  englishLabel?: string;
  englishDescription?: string;
  keywords?: string;
}

interface PaletteItem {
  key: string;
  kind: "command" | "file" | "session";
  label: string;
  description: string;
  meta?: string;
  commandId?: string;
  path?: string;
  sessionId?: string;
}

type PaletteRow =
  | { kind: "heading"; key: string; label: string }
  | { kind: "item"; key: string; item: PaletteItem; itemIndex: number };

const APP_COMMANDS: readonly CommandEntry[] = [
  {
    id: "settings",
    label: "打开设置",
    description: "应用、模型、扩展与工作区设置",
    englishLabel: "Open settings",
    englishDescription: "Application, model, extension and workspace settings",
  },
  {
    id: "new-session",
    label: "新建会话",
    description: "在当前工作面创建新对话",
    englishLabel: "New conversation",
    englishDescription: "Create a conversation in the current work surface",
  },
  {
    id: "terminal",
    label: "打开终端",
    description: "切换到终端面板",
    englishLabel: "Open terminal",
    englishDescription: "Switch to the terminal panel",
  },
  {
    id: "files",
    label: "打开文件",
    description: "浏览当前工作目录",
    englishLabel: "Open files",
    englishDescription: "Browse the current workspace",
  },
  {
    id: "review",
    label: "查看代码审查",
    description: "查看改动、diff 与检查结果",
    englishLabel: "Open code review",
    englishDescription: "Review changes, diffs and checks",
  },
  {
    id: "workstation",
    label: "打开 Mingshen 工作站",
    description: "模板、方案与办公工作流",
    englishLabel: "Open Mingshen workstation",
    englishDescription: "Templates, proposals and office workflows",
  },
  {
    id: "image-studio",
    label: "打开生图工作台",
    description: "提示词、画布与图片生成",
    englishLabel: "Open image studio",
    englishDescription: "Prompting, canvas and image generation",
  },
  {
    id: "dashboard",
    label: "打开 Harness 首页",
    description: "查看 Token 用量与每日记录",
    englishLabel: "Open dashboard",
    englishDescription: "Token usage and daily activity",
    keywords: "usage tokens 统计 用量",
  },
  {
    id: "changelog",
    label: "查看更新日志",
    description: "浏览各版本的改动",
    englishLabel: "Open changelog",
    englishDescription: "Browse release history",
  },
];

const SLASH_COMMANDS: readonly CommandEntry[] = [
  {
    id: "rename",
    label: "/rename",
    description: "重命名当前聊天",
    englishDescription: "Rename the current conversation",
  },
  {
    id: "compact",
    label: "/compact",
    description: "生成摘要，释放上下文空间",
    englishDescription: "Summarize history to free context",
  },
  {
    id: "archive",
    label: "/archive",
    description: "归档当前聊天",
    englishDescription: "Archive the current conversation",
  },
  {
    id: "fork",
    label: "/fork",
    description: "复制完整上下文并新建分支聊天",
    englishDescription: "Fork the full context into a new conversation",
  },
  {
    id: "skills",
    label: "/skills",
    description: "引用已安装技能",
    englishDescription: "Reference an installed skill",
  },
  {
    id: "plugins",
    label: "/plugins",
    description: "引用已安装插件",
    englishDescription: "Reference an installed plugin",
  },
  {
    id: "status",
    label: "/status",
    description: "查看上下文、模型与运行信息",
    englishDescription: "Inspect context, model and runtime status",
  },
  {
    id: "plan",
    label: "/plan",
    description: "切换到只读计划 Agent",
    englishDescription: "Switch to the read-only planning agent",
  },
  {
    id: "mcp",
    label: "/mcp",
    description: "管理 MCP 连接",
    englishDescription: "Manage MCP connections",
  },
  {
    id: "remember",
    label: "/remember",
    description: "保存一条精简的长期信息",
    englishDescription: "Save concise long-term information",
  },
  {
    id: "forget",
    label: "/forget",
    description: "删除指定记忆",
    englishDescription: "Remove a specific memory",
  },
  {
    id: "memory",
    label: "/memory",
    description: "查看、搜索或管理项目记忆",
    englishDescription: "Inspect, search or manage project memory",
  },
];
function commandIcon(id: string) {
  if (id === "settings") return <Settings aria-hidden="true" size={16} />;
  if (id === "new-session") return <PanelTop aria-hidden="true" size={16} />;
  if (id === "terminal") return <SquareTerminal aria-hidden="true" size={16} />;
  if (id === "files") return <Files aria-hidden="true" size={16} />;
  if (id === "review") return <FileCode2 aria-hidden="true" size={16} />;
  if (id === "workstation") return <Workflow aria-hidden="true" size={16} />;
  if (id === "dashboard") return <LayoutDashboard aria-hidden="true" size={16} />;
  if (id === "changelog") return <History aria-hidden="true" size={16} />;
  if (id === "image-studio") return <Image aria-hidden="true" size={16} />;
  return <CommandIcon aria-hidden="true" size={16} />;
}

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase("zh-CN");
}

function matchesCommand(command: CommandEntry, query: string): boolean {
  if (!query) return true;
  return normalized(
    `${command.id} ${command.label} ${command.description} ${command.englishLabel ?? ""} ${command.englishDescription ?? ""} ${command.keywords ?? ""}`,
  ).includes(query);
}

function workspaceLabel(path: string | null): string {
  if (!path) return tr("聊天");
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) || path
  );
}

function mergeSessions(primary: SessionView[], chat: SessionView[]): SessionView[] {
  const now = Date.now();
  return [...primary, ...chat]
    .sort((left, right) => {
      const leftTime = Date.parse(left.lastOpenedAt ?? left.updatedAt);
      const rightTime = Date.parse(right.lastOpenedAt ?? right.updatedAt);
      const leftFuture = !Number.isFinite(leftTime) || leftTime > now + 5 * 60_000;
      const rightFuture = !Number.isFinite(rightTime) || rightTime > now + 5 * 60_000;
      if (leftFuture !== rightFuture) return leftFuture ? 1 : -1;
      return Number(right.pinned) - Number(left.pinned) || rightTime - leftTime;
    })
    .slice(0, 12);
}

async function settle<T>(promise: Promise<T>): Promise<{ value: T | null; error: string | null }> {
  try {
    return { value: await promise, error: null };
  } catch (cause) {
    return {
      value: null,
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
}

// Keep the modal's visibility local so opening it does not rerender the workbench
// or restart its background and title effects while the dialog takes focus.
export function CommandPaletteTrigger(props: Omit<CommandPaletteProps, "onClose">) {
  const en = useLocale() === "en";
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const togglePalette = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.code === "KeyP") {
        if (event.isComposing || event.repeat) return;
        event.preventDefault();
        setOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", togglePalette);
    return () => window.removeEventListener("keydown", togglePalette);
  }, []);
  return (
    <>
      <button
        className="icon-button"
        type="button"
        title={en ? "Command palette (Ctrl+Shift+P)" : "命令面板（Ctrl+Shift+P）"}
        aria-label={en ? "Command palette" : "命令面板"}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <CommandIcon size={16} aria-hidden="true" />
      </button>
      {open ? <CommandPalette {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

export function CommandPalette({
  onClose,
  sessionId,
  selectedSession,
  onOpenFile,
  onSelectSession,
  onCommand,
}: CommandPaletteProps) {
  const en = useLocale() === "en";
  const inputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDialogElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const filePagerRef = useRef<WorkspaceFileSearchPages | null>(null);
  const requestRef = useRef(0);
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [session, setSession] = useState<SessionView | null>(null);
  const [customCommands, setCustomCommands] = useState<{
    sessionId: string;
    commands: CustomCommandView[];
  } | null>(null);
  const [fileResults, setFileResults] = useState<{
    sessionId: string | null | undefined;
    query: string;
    items: WorkspaceFileSearchItem[];
    root: string;
    hasMore: boolean;
    skipped: number;
  } | null>(null);
  const [sessions, setSessions] = useState<SessionView[]>([]);
  const [contexts, setContexts] = useState<SessionProjectContexts["contexts"]>({});
  const [loading, setLoading] = useState(true);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState("");
  const [error, setError] = useState("");
  const knownSession = currentPaletteSession(selectedSession, sessionId);
  const currentSession = knownSession ?? currentPaletteSession(session, sessionId);
  const agentMode = currentSession?.agentMode;
  const commandWorkspace =
    currentSession?.parentSessionId || agentMode === "chat" ? null : currentSession?.workspacePath;
  const currentFileResults =
    currentSession && fileResults && paletteSearchScopeMatches(fileResults, sessionId, query)
      ? fileResults
      : null;
  const loadFilePage = useCallback(async (pager: WorkspaceFileSearchPages) => {
    if (filePagerRef.current !== pager) return;
    setFileLoading(true);
    setFileError("");
    try {
      const page = await pager.load();
      if (filePagerRef.current !== pager || !page) return;
      setFileResults((previous) =>
        previous
          ? {
              ...previous,
              root: page.root,
              items: mergeWorkspaceFileSearchItems(previous.items, page.items),
              hasMore: page.hasMore,
              skipped: page.skipped,
            }
          : previous,
      );
    } catch (cause) {
      if (filePagerRef.current === pager)
        setFileError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (filePagerRef.current === pager) setFileLoading(false);
    }
  }, []);

  useLayoutEffect(() => {
    const modal = modalRef.current;
    const previous = document.activeElement;
    try {
      if (modal && !modal.open) modal.showModal();
    } catch {
      // Closing or replacing the portal can race with the browser modal lifecycle.
    }
    inputRef.current?.focus({ preventScroll: true });
    return () => {
      if (modal?.open) modal.close();
      if (
        document.activeElement === document.body &&
        previous instanceof HTMLElement &&
        previous.isConnected
      )
        previous.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    setSession(null);
    if (knownSession || !sessionId) return;
    let alive = true;
    void window.mingshen
      .getSession(sessionId)
      .then((current) => {
        if (alive) setSession(current);
      })
      .catch((cause) => {
        if (alive) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      alive = false;
    };
  }, [knownSession, sessionId]);

  useEffect(() => {
    setCustomCommands(null);
    if (!sessionId || !commandWorkspace) return;
    let alive = true;
    void window.mingshen
      .listCustomCommands(commandWorkspace)
      .then((commands) => {
        if (!alive || !commands.length) return;
        setCustomCommands({
          sessionId,
          commands: commands.filter(
            (command) =>
              !command.agent ||
              command.agent === agentMode ||
              (command.agent === "code" && agentMode === "work"),
          ),
        });
      })
      .catch((cause) => {
        if (alive) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      alive = false;
    };
  }, [sessionId, commandWorkspace, agentMode]);

  useEffect(() => {
    const request = beginLatestRequest(requestRef);
    const search = query.trim();
    setLoading(true);
    setError("");
    const timer = window.setTimeout(() => {
      void Promise.all([
        settle(window.mingshen.listSessionPage({ query: search, limit: 8 })),
        settle(window.mingshen.listSessionPage({ query: search, agentMode: "chat", limit: 8 })),
      ])
        .then(async ([workspaceResult, chatResult]) => {
          if (!request.isCurrent()) return;
          const merged = mergeSessions(
            workspaceResult.value?.sessions ?? [],
            chatResult.value?.sessions ?? [],
          );
          const projectContexts = merged.length
            ? await window.mingshen
                .getProjectContexts(merged.map((item) => item.id))
                .catch(() => ({ contexts: {} }))
            : { contexts: {} };
          if (!request.isCurrent()) return;
          setSessions(merged);
          setSelectedIndex(0);
          setContexts(projectContexts.contexts);
          setError(
            [workspaceResult.error, chatResult.error]
              .filter((message): message is string => Boolean(message))
              .join("\n"),
          );
        })
        .finally(() => {
          if (request.isCurrent()) setLoading(false);
        });
    }, 140);
    return () => {
      window.clearTimeout(timer);
      invalidateLatestRequests(requestRef);
    };
  }, [query]);

  useEffect(() => {
    const search = query.trim();
    setSelectedIndex(0);
    setFileError("");
    setFileLoading(false);
    setFileResults(null);
    if (
      !sessionId ||
      !search ||
      !currentSession?.workspacePath ||
      currentSession.agentMode === "chat"
    )
      return;
    const pager = new WorkspaceFileSearchPages({ sessionId, query: search }, (input) =>
      window.mingshen.searchWorkspaceFiles(input),
    );
    filePagerRef.current = pager;
    setFileResults({
      sessionId,
      query: search,
      root: currentSession.workspacePath,
      items: [],
      hasMore: true,
      skipped: 0,
    });
    setFileLoading(true);
    const timer = window.setTimeout(() => void loadFilePage(pager), 140);
    return () => {
      window.clearTimeout(timer);
      if (filePagerRef.current === pager) filePagerRef.current = null;
      pager.cancel();
    };
  }, [query, sessionId, currentSession?.agentMode, currentSession?.workspacePath, loadFilePage]);

  const loadMoreFiles = useCallback(() => {
    const pager = filePagerRef.current;
    if (pager && !fileLoading && !fileError) void loadFilePage(pager);
  }, [fileLoading, fileError, loadFilePage]);

  useEffect(() => {
    if (fileLoading || fileError || !currentFileResults?.hasMore) return;
    const results = resultsRef.current;
    if (
      !currentFileResults.items.length ||
      (results && results.scrollHeight - results.scrollTop - results.clientHeight < 160)
    ) {
      const timer = window.setTimeout(loadMoreFiles, 40);
      return () => window.clearTimeout(timer);
    }
  }, [currentFileResults, fileLoading, fileError, loadMoreFiles]);

  const commandItems = useMemo(() => {
    const sourceQuery = normalized(query);
    return [
      ...[...APP_COMMANDS, ...SLASH_COMMANDS]
        .filter(
          (command) =>
            matchesCommand(command, sourceQuery) &&
            commandPaletteCommandAvailable(command.id, currentSession),
        )
        .map<PaletteItem>((command) => ({
          key: `command:${command.id}`,
          kind: "command",
          label: en ? (command.englishLabel ?? command.label) : command.label,
          description: en
            ? (command.englishDescription ?? command.description)
            : command.description,
          meta: tr("命令"),
          commandId: command.id,
        })),
      ...(customCommands && currentSession && customCommands.sessionId === currentSession.id
        ? customCommands.commands
        : []
      )
        .filter(
          (command) =>
            normalized(`${command.name} ${command.description}`).includes(sourceQuery) &&
            commandPaletteCommandAvailable(`custom:${command.name}`, currentSession),
        )
        .map<PaletteItem>((command) => ({
          key: `custom:${command.id}`,
          kind: "command",
          label: `/${command.name}`,
          description: command.description || tr("自定义命令"),
          meta: tr("自定义"),
          commandId: `custom:${command.name}`,
        })),
    ];
  }, [customCommands, currentSession, en, query]);

  const sessionItems = useMemo<PaletteItem[]>(
    () =>
      sessions.map((item) => ({
        key: `session:${item.id}`,
        kind: "session",
        label: item.title,
        description: item.agentMode === "chat" ? tr("聊天") : workspaceLabel(item.workspacePath),
        meta: formatRelativeTime(item.lastOpenedAt ?? item.updatedAt),
        sessionId: item.id,
      })),
    [sessions],
  );

  const fileItems = useMemo<PaletteItem[]>(
    () =>
      (currentFileResults?.items ?? []).map((file) => ({
        key: `file:${file.path}`,
        kind: "file",
        label: file.name,
        description: file.relativePath,
        meta: tr("文件"),
        path: file.path,
      })),
    [currentFileResults],
  );

  const sections = useMemo(
    () =>
      [
        { id: "commands", label: tr("命令"), items: commandItems },
        { id: "sessions", label: tr("历史会话"), items: sessionItems },
        { id: "files", label: tr("工作区文件"), items: fileItems },
      ].filter((section) => section.items.length),
    [commandItems, fileItems, sessionItems],
  );
  const flatItems = useMemo(() => sections.flatMap((section) => section.items), [sections]);
  const activeIndex = Math.min(selectedIndex, flatItems.length - 1);
  const activeItem = flatItems[activeIndex];
  const rows = useMemo<PaletteRow[]>(() => {
    let itemIndex = 0;
    return sections.flatMap((section) => [
      { kind: "heading" as const, key: `heading:${section.id}`, label: section.label },
      ...section.items.map((item) => ({
        kind: "item" as const,
        key: item.key,
        item,
        itemIndex: itemIndex++,
      })),
    ]);
  }, [sections]);
  const selectedRow = useMemo(() => {
    if (activeIndex < 0) return -1;
    let index = activeIndex;
    let headings = 0;
    for (const section of sections) {
      headings++;
      if (index < section.items.length) return activeIndex + headings;
      index -= section.items.length;
    }
    return -1;
  }, [activeIndex, sections]);
  const getItemKey = useCallback((index: number) => rows[index]?.key ?? index, [rows]);
  const estimateSize = useCallback(
    (index: number) => (rows[index]?.kind === "heading" ? 30 : 48),
    [rows],
  );
  const rangeExtractor = useCallback(
    (range: Parameters<typeof defaultRangeExtractor>[0]) => {
      const indexes = defaultRangeExtractor(range);
      if (selectedRow < 0) return indexes;
      if (selectedRow < (indexes[0] ?? Infinity)) indexes.unshift(selectedRow);
      else if (selectedRow > (indexes.at(-1) ?? -1)) indexes.push(selectedRow);
      return indexes;
    },
    [selectedRow],
  );
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => resultsRef.current,
    getItemKey,
    estimateSize,
    rangeExtractor,
    overscan: 3,
  });

  useEffect(() => {
    if (selectedRow >= 0) virtualizer.scrollToIndex(selectedRow, { align: "auto" });
  }, [selectedRow, virtualizer]);

  const activate = (item: PaletteItem) => {
    if (item.kind === "file" && item.path) {
      onOpenFile(item.path);
      onClose();
      return;
    }
    if (item.kind === "session" && item.sessionId) {
      onSelectSession(item.sessionId);
      onClose();
      return;
    }
    if (item.commandId) {
      onCommand(item.commandId);
      onClose();
    }
  };

  const moveSelection = (next: number) => {
    if (!flatItems.length) return;
    setSelectedIndex(((next % flatItems.length) + flatItems.length) % flatItems.length);
  };

  return createPortal(
    <dialog
      ref={modalRef}
      className="command-palette__backdrop"
      data-testid="command-palette"
      aria-modal="true"
      aria-label={en ? "Search files, commands and sessions" : "搜索文件、命令和历史会话"}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
          return;
        }
        if (
          event.target instanceof Element &&
          event.target.closest("button:not([data-palette-key])")
        )
          return;
        if (event.key === "ArrowDown") {
          event.preventDefault();
          moveSelection(selectedIndex + 1);
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          moveSelection(selectedIndex - 1);
          return;
        }
        if (event.key === "Home" && flatItems.length) {
          event.preventDefault();
          setSelectedIndex(0);
          return;
        }
        if (event.key === "End" && flatItems.length) {
          event.preventDefault();
          setSelectedIndex(flatItems.length - 1);
          return;
        }
        if (event.key === "Enter" && activeItem) {
          event.preventDefault();
          activate(activeItem);
        }
      }}
    >
      <div className="command-palette" ref={dialogRef}>
        <div className="command-palette__search">
          <Search aria-hidden="true" size={18} />
          <input
            ref={inputRef}
            type="text"
            data-testid="command-palette-input"
            value={query}
            maxLength={120}
            spellCheck={false}
            autoComplete="off"
            aria-label={en ? "Search" : "搜索"}
            aria-controls="command-palette-results"
            aria-activedescendant={
              activeItem ? `command-palette-${activeItem.key.replaceAll(":", "-")}` : undefined
            }
            placeholder={
              en ? "Search files, commands and conversations" : "搜索文件、命令或历史会话"
            }
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedIndex(0);
            }}
          />
          {loading || fileLoading ? (
            <LoaderCircle className="spin" aria-label={tr("搜索中")} size={16} />
          ) : (
            <kbd>Esc</kbd>
          )}
        </div>

        <div className="command-palette__scope">
          <span>
            <MonitorCog aria-hidden="true" size={13} />
            {currentSession
              ? `${currentSession.title} · ${workspaceLabel(currentSession.workspacePath)}`
              : en
                ? "All projects"
                : "全部项目"}
          </span>
          {currentFileResults?.root ? (
            <code title={currentFileResults.root}>{workspaceLabel(currentFileResults.root)}</code>
          ) : null}
        </div>

        <div
          ref={resultsRef}
          className="command-palette__results"
          id="command-palette-results"
          data-testid="command-palette-results"
          role="listbox"
          onScroll={() => {
            const results = resultsRef.current;
            if (
              currentFileResults?.hasMore &&
              results &&
              results.scrollHeight - results.scrollTop - results.clientHeight < 160
            )
              loadMoreFiles();
          }}
        >
          <div className="command-palette__virtual" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((virtual) => {
              const row = rows[virtual.index];
              if (!row) return null;
              if (row.kind === "heading")
                return (
                  <h3
                    className="command-palette__heading"
                    key={row.key}
                    style={{ height: virtual.size, transform: `translateY(${virtual.start}px)` }}
                  >
                    {row.label}
                  </h3>
                );
              const { item, itemIndex: index } = row;
              const selected = index === activeIndex;
              return (
                <button
                  className="command-palette__item"
                  style={{ height: virtual.size, transform: `translateY(${virtual.start}px)` }}
                  data-testid={`command-palette-${item.kind}`}
                  data-palette-key={item.key}
                  data-selected={selected ? "true" : "false"}
                  data-command-id={item.commandId}
                  data-session-id={item.sessionId}
                  data-path={item.path}
                  id={`command-palette-${item.key.replaceAll(":", "-")}`}
                  key={item.key}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setSelectedIndex(index)}
                  onClick={() => activate(item)}
                >
                  <span className="command-palette__icon">
                    {item.kind === "file" ? (
                      <FileCode2 aria-hidden="true" size={16} />
                    ) : item.kind === "session" ? (
                      item.description === tr("聊天") ? (
                        <MessageSquareText aria-hidden="true" size={16} />
                      ) : (
                        <History aria-hidden="true" size={16} />
                      )
                    ) : (
                      commandIcon(item.commandId ?? "")
                    )}
                  </span>
                  <span className="command-palette__copy">
                    <strong>
                      <SearchMatch text={item.label} query={query} />
                    </strong>
                    <small>
                      <SearchMatch text={item.description} query={query} />
                    </small>
                  </span>
                  {item.kind === "session" && item.sessionId && contexts[item.sessionId]?.branch ? (
                    <span className="command-palette__branch">
                      {contexts[item.sessionId]?.worktree ? <Wrench size={11} /> : null}
                      {contexts[item.sessionId]?.branch}
                    </span>
                  ) : null}
                  <span className="command-palette__meta">{item.meta}</span>
                </button>
              );
            })}
          </div>
          {currentFileResults?.hasMore || fileLoading || fileError ? (
            <div className="command-palette__continuation" role="status" aria-live="polite">
              {fileError ? (
                <>
                  <span>{fileError}</span>
                  <button
                    type="button"
                    onClick={() => {
                      const pager = filePagerRef.current;
                      if (pager) void loadFilePage(pager);
                    }}
                  >
                    <RotateCcw aria-hidden="true" size={13} />
                    {en ? "Retry search" : "重试搜索"}
                  </button>
                </>
              ) : (
                <>
                  {fileLoading ? (
                    <LoaderCircle className="spin" aria-hidden="true" size={13} />
                  ) : null}
                  <span>
                    {fileLoading
                      ? en
                        ? "Searching workspace…"
                        : "正在搜索工作区…"
                      : en
                        ? "More files appear as you scroll"
                        : "继续滚动以显示更多文件"}
                  </span>
                </>
              )}
            </div>
          ) : null}
          {currentFileResults?.items.length ? (
            <div className="command-palette__search-note">
              {en
                ? "Matches are ranked within each page. Refresh the query after workspace changes."
                : "结果按每批匹配度排序；工作区变更后请重新搜索。"}
              {currentFileResults.skipped
                ? ` · ${en ? "Unavailable entries skipped" : "已跳过不可访问项目"}: ${currentFileResults.skipped}`
                : ""}
            </div>
          ) : null}
          {!flatItems.length && !loading && !fileLoading && !currentFileResults?.hasMore ? (
            <div className="command-palette__empty">
              <Search aria-hidden="true" size={20} />
              <strong>{en ? "No matches" : "没有匹配结果"}</strong>
              <span>
                {en ? "Try a file name, command or title." : "试试文件名、命令名或会话标题。"}
              </span>
            </div>
          ) : null}
        </div>

        <footer className="command-palette__footer">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd>
            {en ? "Navigate" : "选择"}
          </span>
          <span>
            <kbd>Enter</kbd>
            {en ? "Open" : "打开"}
          </span>
          <span>
            <kbd>Esc</kbd>
            {en ? "Close" : "关闭"}
          </span>
          {error ? <strong role="alert">{error}</strong> : null}
        </footer>
      </div>
    </dialog>,
    document.body,
  );
}
