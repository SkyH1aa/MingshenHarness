import { Bot, Plus, Save, Trash2, UsersRound, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { AgentProfileView } from "../../../shared/domain";
import { botImportFile } from "../../../shared/team-bots/bot-import-files";
import {
  addBotMemoryFact,
  type BotMemoryFact,
  botMemoryDate,
  dropBotMemoryFact,
  editBotMemoryFact,
  parseBotMemoryFacts,
} from "../../../shared/team-bots/bot-memory-lines";
import { botMemoryFactHasWords } from "../../../shared/team-bots/bot-memory-quick-add";
import { BOT_TEMPLATES, botTemplate } from "../../../shared/team-bots/bot-templates";
import { planBotUpdate } from "../../../shared/team-bots/bot-update";
import type { BotCommand, BotResponse, ImportedRule } from "../../../shared/team-bots/bot-work";
import {
  BOT_MEMORY_MAX_LENGTH,
  BOT_SOUL_MAX_LENGTH,
  newTeamBot,
  type TeamBot,
  type TeamBotDraft,
  type TeamBotSummary,
} from "../../../shared/team-bots/team-bot";
import { useLocale } from "../i18n/index";
import { agentLabel } from "../lib/agent-labels";
import { availableTeamProfiles, type TeamWorkspaceMode } from "../lib/agent-team-controls";
import { useDialog } from "./DialogProvider";
import { readBotPicture, TeamBotAvatar, TeamBotAvatarPicker } from "./TeamBotAvatar";
import { TeamBotGroups } from "./TeamBotGroups";
import { type BotImportPlan, TeamBotImportReview } from "./TeamBotImportReview";
import { TeamBotPackageExport } from "./TeamBotPackageExport";
import { TeamBotTriggers } from "./TeamBotTriggers";
import { TeamBotWork } from "./TeamBotWork";
import "./TeamBotPanel.css";

interface Props {
  sessionId: string;
  profiles: AgentProfileView[];
  mode: TeamWorkspaceMode;
  onClose: () => void;
  onTeams: () => void;
  onSelectSession: (id: string) => void;
}
export type BotRequest = (command: BotCommand) => Promise<BotResponse>;
export type BotTranslate = (cn: string, en: string) => string;
export default function TeamBotPanel({
  sessionId,
  profiles,
  mode,
  onClose,
  onTeams,
  onSelectSession,
}: Props) {
  const english = useLocale() === "en";
  const t: BotTranslate = (zh, en) => (english ? en : zh);
  const { confirm } = useDialog();
  const available = availableTeamProfiles(profiles, mode);
  const [bots, setBots] = useState<TeamBotSummary[]>([]);
  const [models, setModels] = useState<BotResponse["models"]>([]);
  const [servers, setServers] = useState<BotResponse["servers"]>([]);
  const [exported, setExported] = useState("");
  const [includeMemory, setIncludeMemory] = useState(false);
  const [imports, setImports] = useState<Array<ImportedRule & { draftId: string }>>([]);
  const [selected, setSelected] = useState<TeamBot | null>(null);
  const [savedPicture, setSavedPicture] = useState<string | null>(null);
  // An omitted picture leaves the stored image intact. Only explicit removal sends null.
  const [picture, setPicture] = useState<string | null | undefined>();
  const blank = () => newTeamBot(available[0]?.id ?? "");
  const [draft, setDraft] = useState<TeamBotDraft>(blank);
  const [history, setHistory] = useState<BotResponse["history"]>([]);
  const [tab, setTab] = useState<"identity" | "memory" | "work" | "triggers" | "groups">(
    "identity",
  );
  const [query, setQuery] = useState("");
  const [fact, setFact] = useState("");
  const [factQuery, setFactQuery] = useState("");
  const [factPage, setFactPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState("");
  const dialog = useRef<HTMLDivElement>(null);
  const moving = useRef<TeamBotSummary | null>(null);
  const seq = useRef(0);
  const request: BotRequest = (command) => window.mingshen.teamBot(sessionId, command);
  const edit = (change: Partial<TeamBotDraft>) => {
    setDraft({ ...draft, ...change });
    setDirty(true);
    setMessage("");
  };
  const commitFact = (entry: BotMemoryFact, field: HTMLInputElement) => {
    const text = field.value.trim();
    if (!botMemoryFactHasWords(text)) field.value = entry.text;
    else if (text !== entry.text) edit({ memory: editBotMemoryFact(draft.memory, entry, text) });
  };
  const discard = async () =>
    !dirty ||
    (await confirm({
      title: t("放弃未保存的更改？", "Discard unsaved changes?"),
      description: t(
        "已保存的身份和记忆不会被改动。",
        "The saved identity and memory will stay unchanged.",
      ),
      confirmLabel: t("放弃", "Discard"),
      tone: "danger",
    }));
  const close = async () => {
    if (!busy && (await discard())) onClose();
  };
  const opened = (response: BotResponse) => {
    setImports([]);
    setIncludeMemory(false);
    setExported("");
    if (response.bots) setBots(response.bots);
    if (response.models) setModels(response.models);
    const bot = response.bot ?? null;
    setPicture(undefined);
    setSavedPicture(
      response.picture === undefined && bot && bot.id === selected?.id
        ? savedPicture
        : (response.picture ?? null),
    );
    setSelected(bot);
    setDraft(bot ?? blank());
    setHistory(response.history ?? []);
    setDirty(false);
    setFact("");
    setFactQuery("");
    setFactPage(0);
    setMessage("");
    setError("");
  };
  const perform = async (operation: () => Promise<void>) => {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await operation();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const choose = async (id?: string) => {
    if (!(await discard())) return;
    await perform(async () => {
      opened(id ? await request({ kind: "get", id }) : {});
      setTab(id ? "work" : "identity");
    });
  };
  const move = (bot: TeamBotSummary, target: TeamBotSummary, after: boolean) => {
    if (busy || dirty || bot.id === target.id) return;
    void perform(async () => {
      const result = await request({
        kind: "move",
        id: bot.id,
        revision: bot.revision,
        targetId: target.id,
        after,
      });
      if (result.bots) setBots(result.bots);
      if (result.bot && selected?.id === bot.id) {
        setSelected(result.bot);
        setDraft(result.bot);
      }
    });
  };
  useEffect(() => {
    const previous = document.activeElement;
    const generation = ++seq.current;
    dialog.current?.focus();
    setBusy(true);
    void window.mingshen
      .teamBot(sessionId, { kind: "list" })
      .then(async (result) => {
        const id = result.bots?.[0]?.id;
        const detail = id ? await window.mingshen.teamBot(sessionId, { kind: "get", id }) : {};
        if (generation !== seq.current) return;
        setModels(result.models ?? []);
        setBots(result.bots ?? []);
        setServers(result.servers ?? []);
        if (detail.bot) {
          setSelected(detail.bot);
          setSavedPicture(detail.picture ?? null);
          setDraft(detail.bot);
          setHistory(detail.history);
          setTab("work");
        }
      })
      .catch((e) => {
        if (generation === seq.current) setError(String(e));
      })
      .finally(() => {
        if (generation === seq.current) setBusy(false);
      });
    return () => {
      seq.current++;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [sessionId]);
  const save = () =>
    perform(async () => {
      const result = await request({
        kind: "save",
        ...(picture === undefined ? {} : { picture }),
        ...(imports.length
          ? { importedRules: imports.map(({ draftId: _, ...rule }) => rule) }
          : {}),
        input: {
          ...(selected ? { id: selected.id, expectedRevision: selected.revision } : {}),
          draft,
        },
      });
      opened(result);
      if (!selected) setTab("work");
      setMessage(t("已保存，后续运行将采用此配置。", "Saved for future runs."));
    });
  const [review, setReview] = useState<BotImportPlan | null>(null);
  const previewImport = async (result: BotResponse) => {
    if (!result.imported) return;
    const existing = selected
      ? ((await request({ kind: "triggers", botId: selected.id })).triggers ?? [])
      : [];
    setReview({
      rows: planBotUpdate(draft, selected, result, [...existing, ...imports]),
      excluded: result.excludedConnections ?? 0,
      skipped: result.skippedJobs ?? 0,
    });
  };
  const importFiles = (files: File[], folder = false) =>
    perform(async () => {
      if (!files.length) return;
      const archive = folder
        ? undefined
        : files.find((file) => /[.](?:tgz|tar[.]gz)$/i.test(file.name));
      if (archive || folder) {
        if (archive && (files.length !== 1 || archive.size > 1024 * 1024))
          throw new Error(
            t(
              "请单独选择一个不超过 1 MB 的 Bot 文本包。",
              "Choose one bot text package up to 1 MB.",
            ),
          );
        const picked = folder
          ? files
              .map((file) => ({
                file,
                name: file.webkitRelativePath.split("/").slice(1).join("/"),
              }))
              .filter((row) => botImportFile(row.name))
          : [];
        if (
          folder &&
          (!picked.length ||
            picked.length > 20 ||
            picked.reduce((n, row) => n + row.file.size, 0) > 512000)
        )
          throw new Error(
            t(
              "请选择含 1 至 20 个可导入文件、合计不超过 500 KB 的单个 Bot 文件夹。",
              "Select one bot folder with 1 to 20 supported files totaling up to 500 KB.",
            ),
          );
        if (
          folder &&
          !(await confirm({
            title: t("只读取以下文件？", "Read these files only?"),
            description: picked.map((row) => row.name).join("\n"),
            confirmLabel: t("预览", "Preview"),
          }))
        )
          return;
        const result = archive
          ? await request({
              kind: "importPackage",
              archive: new Uint8Array(await archive.arrayBuffer()),
            })
          : await request({
              kind: "importFolder",
              files: await Promise.all(
                picked.map(async ({ file, name }) => ({ name, content: await file.text() })),
              ),
            });
        await previewImport(result);
        return;
      }
      if (files.length > 20 || files.reduce((n, f) => n + f.size, 0) > 512000)
        throw new Error(t("请选择总计不超过 500 KB 的文本文件。", "Choose up to 500 KB of text."));
      const result = await request({
        kind: "import",
        files: await Promise.all(
          files.map(async (file) => ({ name: file.name, content: await file.text() })),
        ),
      });
      await previewImport(result);
    });
  const remove = async () => {
    if (
      !selected ||
      !(await confirm({
        title: t("删除 Bot", "Delete bot"),
        description: t(
          "将删除身份、记忆和自动化。已有会话和任务记录仍会保留，团队中的引用将失效。",
          "This deletes the identity, memory and automations. Existing chats and items stay. Linked teams will need updating.",
        ),
        confirmLabel: t("删除", "Delete"),
        tone: "danger",
      }))
    )
      return;
    void perform(async () => {
      opened(await request({ kind: "delete", id: selected.id, revision: selected.revision }));
      setTab("identity");
    });
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (review) setReview(null);
      else void close();
    }
    if (e.key !== "Tab") return;
    const targets = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>(
        "button:enabled,input:enabled,textarea:enabled,select:enabled,summary",
      ),
    ).filter((el) => el.getClientRects().length);
    if (e.shiftKey && document.activeElement === targets[0]) {
      e.preventDefault();
      targets.at(-1)?.focus();
    } else if (!e.shiftKey && document.activeElement === targets.at(-1)) {
      e.preventDefault();
      targets[0]?.focus();
    }
  };
  if (review)
    return (
      <div className="agent-team-editor-backdrop">
        <div
          className="agent-team-editor team-bots"
          role="dialog"
          aria-modal="true"
          aria-label={t("更新资料前核对变更", "Review profile updates")}
          data-testid="team-bot-panel"
          ref={dialog}
          tabIndex={-1}
          onKeyDown={keys}
        >
          <TeamBotImportReview
            plan={review}
            draft={draft}
            t={t}
            cancel={() => setReview(null)}
            apply={(next, rules) => {
              edit(next);
              setImports((previous) => [
                ...previous,
                ...rules.map((rule) => ({ ...rule, draftId: crypto.randomUUID() })),
              ]);
              setReview(null);
              setMessage(
                t(
                  "已载入所选更改，保存后生效。新增自动化保持停用。",
                  "Selected changes are in the draft. Save to apply them with new rules disabled.",
                ),
              );
            }}
          />
        </div>
      </div>
    );
  const visible = bots.filter((b) =>
    (b.name + " " + b.folder + " " + b.description).toLowerCase().includes(query.toLowerCase()),
  );
  const template = botTemplate(draft.templateId ?? undefined);
  const efforts = models?.find((m) => m.id === draft.modelId)?.efforts ?? [];
  const facts =
    tab === "memory"
      ? parseBotMemoryFacts(draft.memory).filter((entry) =>
          [entry.text, entry.date, entry.source].some((part) =>
            part?.toLowerCase().includes(factQuery.trim().toLowerCase()),
          ),
        )
      : [];
  const page = Math.min(factPage, Math.max(0, Math.ceil(facts.length / 50) - 1));
  return (
    <div className="agent-team-editor-backdrop">
      <div
        className="agent-team-editor team-bots"
        role="dialog"
        aria-modal="true"
        aria-label={t("团队 Bot", "Team bots")}
        data-testid="team-bot-panel"
        ref={dialog}
        tabIndex={-1}
        onKeyDown={keys}
      >
        <header className="agent-team-editor__header">
          <Bot size={19} />
          <h2>{t("团队 Bot", "Team bots")}</h2>
          <span>
            {mode === "code" ? "CodeAgent" : "WorkAgent"} · {t("当前工作区", "Current workspace")}
          </span>
          <button
            type="button"
            className="btn btn--secondary"
            disabled={busy || dirty || !bots.length}
            onClick={onTeams}
          >
            <UsersRound size={15} />
            {t("配置团队", "Configure team")}
          </button>
          <button
            type="button"
            className="icon-button"
            disabled={busy}
            onClick={() => void close()}
            aria-label={t("关闭", "Close")}
          >
            <X size={18} />
          </button>
        </header>
        <div className="team-bots__body">
          <aside className="team-bots__roster">
            <button
              type="button"
              data-testid="bot-new"
              className="btn btn--secondary"
              disabled={busy}
              onClick={() => void choose()}
            >
              <Plus size={15} />
              {t("新建 Bot", "New bot")}
            </button>
            <input
              type="search"
              aria-label={t("搜索 Bot", "Search bots")}
              placeholder={t("搜索名称或文件夹", "Search bots or folders")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {[...new Set(visible.map((b) => b.folder))].sort().map((folder) => (
              <details open key={folder}>
                <summary>{folder || t("我的 Bot", "My bots")}</summary>
                {visible
                  .filter((b) => b.folder === folder)
                  .map((b, index, group) => (
                    <button
                      type="button"
                      className="team-bots__row"
                      key={b.id}
                      title={t(
                        "拖放排序或移至其他文件夹，Alt + 上下键调整顺序",
                        "Drag to reorder or move across folders. Alt + arrows to reorder.",
                      )}
                      draggable={!busy && !dirty}
                      onDragStart={(event) => {
                        moving.current = b;
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("application/x-team-bot-id", b.id);
                      }}
                      onDragEnd={() => {
                        moving.current = null;
                      }}
                      onDragOver={(event) => {
                        if (moving.current) event.preventDefault();
                      }}
                      onDrop={(event) => {
                        const bot = moving.current;
                        if (!bot) return;
                        event.preventDefault();
                        moving.current = null;
                        const rect = event.currentTarget.getBoundingClientRect();
                        move(bot, b, event.clientY > rect.top + rect.height / 2);
                      }}
                      onKeyDown={(event) => {
                        if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
                        event.preventDefault();
                        const down = event.key === "ArrowDown";
                        const target = group[index + (down ? 1 : -1)];
                        if (target) move(b, target, down);
                      }}
                      disabled={busy}
                      aria-pressed={selected?.id === b.id}
                      onClick={() => void choose(b.id)}
                    >
                      <strong>
                        <TeamBotAvatar bot={b} picture={b.avatarThumbnail} /> {b.name}
                      </strong>
                      <small>
                        {b.paused
                          ? t("已暂停", "Paused")
                          : b.description || available.find((p) => p.id === b.agentProfileId)?.name}
                      </small>
                    </button>
                  ))}
              </details>
            ))}
            {!visible.length ? (
              <small>
                {t(
                  "从空白或模板开始。保存后可直接提问，或在团队配置中添加 Bot。",
                  "Start from scratch or a template. Save to chat or add the bot to a team.",
                )}
              </small>
            ) : null}
          </aside>
          <section className="team-bots__main">
            <nav>
              {(["work", "groups", "identity", "memory", "triggers"] as const).map((key) => (
                <button
                  type="button"
                  data-testid={"bot-tab-" + key}
                  key={key}
                  aria-pressed={tab === key}
                  disabled={
                    busy ||
                    ((!selected || dirty) &&
                      (key === "work" || key === "groups" || key === "triggers"))
                  }
                  onClick={() => {
                    setTab(key);
                    setError("");
                  }}
                >
                  {
                    {
                      work: t("对话与任务", "Chats & items"),
                      groups: t("群聊", "Groups"),
                      identity: t("身份与权限", "Identity"),
                      memory: t("记忆", "Memory"),
                      triggers: t("自动化与连接", "Automations"),
                    }[key]
                  }
                </button>
              ))}
            </nav>
            {error ? (
              <p className="form-error" role="alert">
                {error}
              </p>
            ) : null}
            {message ? <small role="status">{message}</small> : null}
            <div className="team-bots__scroll">
              {tab === "identity" ? (
                <fieldset disabled={busy} className="team-bots__form">
                  {!selected ? (
                    <label>
                      {t("从模板创建", "Create from template")}
                      <select
                        data-testid="bot-template"
                        value={draft.templateId ?? ""}
                        onChange={(e) => {
                          const picked = botTemplate(e.target.value);
                          edit(
                            picked
                              ? {
                                  templateId: picked.id,
                                  name: picked.name,
                                  soul: [
                                    "# " + picked.name,
                                    picked.line,
                                    picked.watches,
                                    picked.does,
                                    picked.reports,
                                  ].join("\n\n"),
                                }
                              : { templateId: null },
                          );
                        }}
                      >
                        <option value="">{t("从空白开始", "Start from scratch")}</option>
                        {BOT_TEMPLATES.map((entry) => (
                          <option key={entry.id} value={entry.id}>
                            {entry.category} · {entry.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  {template ? (
                    <details>
                      <summary>
                        {template.name} · {template.skills.length} {t("项专属技能", "bot skills")}
                      </summary>
                      <p>{template.firstChat}</p>
                      <small>{template.skills.join(" · ")}</small>
                      <p>
                        {t(
                          "模板计划默认关闭，连接服务需要单独授权。",
                          "Schedules start disabled. Connections require separate authorization.",
                        )}
                      </p>
                    </details>
                  ) : null}
                  <TeamBotAvatarPicker
                    bot={draft}
                    picture={picture === undefined ? savedPicture : picture}
                    t={t}
                    edit={edit}
                    pick={(avatar) => {
                      setPicture(savedPicture ? null : undefined);
                      edit({ avatar });
                    }}
                    upload={(file) =>
                      void perform(async () => {
                        setPicture(await readBotPicture(file, t));
                        setDirty(true);
                        setMessage("");
                      })
                    }
                  />
                  <div className="team-bots__line">
                    <label>
                      {t("名称", "Name")}
                      <input
                        data-testid="bot-name"
                        maxLength={64}
                        value={draft.name}
                        placeholder="New bot"
                        onChange={(e) => edit({ name: e.target.value })}
                      />
                    </label>
                    <label>
                      {t("文件夹", "Folder")}
                      <input
                        maxLength={64}
                        value={draft.folder}
                        onChange={(e) => edit({ folder: e.target.value })}
                      />
                    </label>
                  </div>
                  <label>
                    SOUL.md · {t("身份、职责和边界", "Purpose and boundaries")}
                    <textarea
                      data-testid="bot-soul"
                      rows={5}
                      maxLength={BOT_SOUL_MAX_LENGTH}
                      value={draft.soul}
                      onChange={(e) => edit({ soul: e.target.value })}
                    />
                  </label>
                  <div className="team-bots__line">
                    <label>
                      {t("智能体配置", "Agent profile")}
                      <select
                        value={draft.agentProfileId}
                        data-testid="bot-profile"
                        onChange={(e) => edit({ agentProfileId: e.target.value })}
                      >
                        {available.map((p) => (
                          <option key={p.id} value={p.id}>
                            {agentLabel(p)}
                            {p.readOnly ? t(" · 只读", " · Read only") : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {t("模型", "Model")}
                      <select
                        value={draft.modelId ?? ""}
                        onChange={(e) => edit({ modelId: e.target.value || null, effort: null })}
                      >
                        <option value="">
                          {t("沿用会话或团队配置", "Use conversation or team model")}
                        </option>
                        {models?.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {efforts.length ? (
                      <label>
                        {t("思考等级", "Reasoning")}
                        <select
                          value={draft.effort ?? ""}
                          onChange={(e) => edit({ effort: e.target.value || null })}
                        >
                          <option value="">{t("默认", "Default")}</option>
                          {efforts.map((level) => (
                            <option key={level}>{level}</option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </div>
                  <small>
                    {t(
                      "独立对话使用请求批准。团队成员沿用父会话权限上限，自动化限只读配置且不能调用宿主工具。",
                      "Standalone chats request approval. Members inherit the parent limits. Automations require read-only profiles and cannot invoke host tools.",
                    )}
                  </small>
                  <label className="team-bots__check">
                    <input
                      type="checkbox"
                      checked={draft.taskWorktree}
                      onChange={(event) => edit({ taskWorktree: event.target.checked })}
                    />
                    {t(
                      "在独立 Git 工作树中启动新的本机任务（需 Git 工作区）",
                      "Start new host tasks in separate Git worktrees (requires a Git workspace)",
                    )}
                  </label>
                  <label className="team-bots__check">
                    <input
                      type="checkbox"
                      checked={draft.queueFollowups}
                      onChange={(event) => edit({ queueFollowups: event.target.checked })}
                    />
                    {t(
                      "运行时默认将跟进消息排到下一轮",
                      "Queue follow-ups by default while working",
                    )}
                  </label>
                  <div className="team-bots__line">
                    {(["paused", "hostMcpServers"] as const).map((key) => (
                      <label className="team-bots__check" key={key}>
                        <input
                          type="checkbox"
                          checked={draft[key]}
                          onChange={(e) => edit({ [key]: e.target.checked })}
                        />
                        {key === "paused"
                          ? t("暂停 Bot", "Pause bot")
                          : t("允许使用宿主 MCP", "Allow host MCP")}
                      </label>
                    ))}
                  </div>
                  {!draft.hostMcpServers && (servers?.length || draft.mcpServerIds.length) ? (
                    <details>
                      <summary>
                        {t("仅授权勾选的 MCP 服务", "Allow selected MCP servers only")} ·{" "}
                        {draft.mcpServerIds.length}
                      </summary>
                      {[
                        ...new Set([...(servers ?? []).map((s) => s.id), ...draft.mcpServerIds]),
                      ].map((id) => (
                        <label className="team-bots__check" key={id}>
                          <input
                            type="checkbox"
                            checked={draft.mcpServerIds.includes(id)}
                            onChange={(e) =>
                              edit({
                                mcpServerIds: e.target.checked
                                  ? [...draft.mcpServerIds, id]
                                  : draft.mcpServerIds.filter((server) => server !== id),
                              })
                            }
                          />
                          {servers?.find((s) => s.id === id)?.name ?? id}
                        </label>
                      ))}
                    </details>
                  ) : null}
                  <details>
                    <summary>
                      {t("此 Bot 的私有技能", "Private bot skills")} · {draft.skills.length}
                    </summary>
                    <small>
                      {t(
                        "仅作为本 Bot 的指令，不导入脚本，也不会更改内置技能。",
                        "Only this bot receives these instructions. No scripts are imported or built-in skills changed.",
                      )}
                    </small>
                    {draft.skills.map((skill, i) => (
                      <div className="team-bots__card" key={String(i)}>
                        <input
                          aria-label={t("技能名称", "Skill name")}
                          value={skill.name}
                          maxLength={160}
                          onChange={(e) =>
                            edit({
                              skills: draft.skills.map((s, j) =>
                                j === i ? { ...s, name: e.target.value } : s,
                              ),
                            })
                          }
                        />
                        <textarea
                          aria-label={t("技能指令", "Skill instructions")}
                          maxLength={12000}
                          value={skill.instructions}
                          onChange={(e) =>
                            edit({
                              skills: draft.skills.map((s, j) =>
                                j === i ? { ...s, instructions: e.target.value } : s,
                              ),
                            })
                          }
                        />
                        <button
                          type="button"
                          className="btn btn--secondary"
                          onClick={() => edit({ skills: draft.skills.filter((_, j) => i !== j) })}
                        >
                          {t("移除", "Remove")}
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      disabled={draft.skills.length >= 16}
                      className="btn btn--secondary"
                      onClick={() =>
                        edit({ skills: [...draft.skills, { name: "", instructions: "" }] })
                      }
                    >
                      {t("添加技能", "Add skill")}
                    </button>
                  </details>
                  <details>
                    <summary data-testid="bot-import-export">
                      {t("导入与本地导出", "Import and local export")}
                    </summary>
                    {selected && !dirty ? (
                      <TeamBotPackageExport
                        key={selected.id + ":" + selected.revision}
                        bot={selected}
                        request={request}
                        t={t}
                      />
                    ) : null}
                    <p>
                      {t(
                        "选择 SOUL.md、MEMORY.md、IDENTITY.md、SKILL.md、Orca bot.json（名称和用途）或本产品导出的 JSON。预览差异后，选择要载入的资料。",
                        "Choose SOUL.md, MEMORY.md, IDENTITY.md, SKILL.md, Orca bot.json (name and purpose) or an exported JSON. Review the changes and choose what to include.",
                      )}
                    </p>
                    <input
                      type="file"
                      data-testid="bot-import-files"
                      aria-label={t("载入草稿文件", "Import draft files")}
                      accept=".json,.md,.tgz,.tar.gz"
                      multiple
                      onChange={(e) => {
                        void importFiles(Array.from(e.target.files ?? []));
                        e.target.value = "";
                      }}
                    />
                    <label>
                      {t(
                        "选择一个 OpenClaw 工作区、Hermes 配置文件夹或 OpenBot 导出文件夹。先确认文件列表，只读取支持的 Markdown 与 cron/jobs.json 中的对话计划。",
                        "Choose one OpenClaw workspace, Hermes profile or OpenBot export folder. Review the file list first. Only supported Markdown and chat schedules from cron/jobs.json are read.",
                      )}
                      <input
                        type="file"
                        multiple
                        ref={(node) => {
                          node?.setAttribute("webkitdirectory", "");
                        }}
                        onChange={(event) => {
                          void importFiles(Array.from(event.target.files ?? []), true);
                          event.target.value = "";
                        }}
                      />
                    </label>
                    <small>
                      {t(
                        "也可单独选择 Orca v1 纯文本包 (.tar.gz / .tgz)。拒绝脚本、二进制与未声明文件。导入前核对文件来源。",
                        "You may also select an Orca v1 text-only .tar.gz or .tgz. Scripts, binaries and undeclared files are rejected. Check the origin before importing.",
                      )}
                    </small>
                    {imports.map((rule) => (
                      <article className="team-bots__card" key={rule.draftId}>
                        <strong>
                          {rule.name} · {rule.source}
                        </strong>
                        <small>
                          {rule.schedule || rule.event} {rule.timezone}
                        </small>
                        <p>{rule.prompt}</p>
                        <button
                          className="btn btn--secondary"
                          type="button"
                          onClick={() =>
                            setImports(imports.filter((row) => row.draftId !== rule.draftId))
                          }
                        >
                          {t("排除此项", "Exclude")}
                        </button>
                      </article>
                    ))}
                    {selected ? (
                      <>
                        <label className="team-bots__check">
                          <input
                            type="checkbox"
                            checked={includeMemory}
                            onChange={(e) => {
                              setIncludeMemory(e.target.checked);
                              setExported("");
                            }}
                          />
                          {t("导出中包含私人记忆", "Include private memory")}
                        </label>
                        <button
                          className="btn btn--secondary"
                          type="button"
                          disabled={dirty}
                          onClick={() =>
                            void perform(async () =>
                              setExported(
                                (await request({ kind: "export", id: selected.id, includeMemory }))
                                  .exported ?? "",
                              ),
                            )
                          }
                        >
                          {t("预览已保存的文本", "Preview saved text")}
                        </button>
                      </>
                    ) : null}
                    {exported ? (
                      <label>
                        {t(
                          "请自行检查敏感信息后复制 JSON。授权和连接信息不在其中。",
                          "Check sensitive information before copying JSON. Permissions and connections are excluded.",
                        )}
                        <textarea
                          readOnly
                          rows={6}
                          value={exported}
                          onFocus={(e) => e.target.select()}
                        />
                      </label>
                    ) : null}
                  </details>
                  <div className="team-bots__line">
                    {(["needsPermission", "taskComplete", "couldNotFinish"] as const).map((key) => (
                      <label className="team-bots__check" key={key}>
                        <input
                          type="checkbox"
                          checked={draft.notifications[key]}
                          onChange={(e) =>
                            edit({
                              notifications: { ...draft.notifications, [key]: e.target.checked },
                            })
                          }
                        />
                        {
                          {
                            needsPermission: t("需要批准", "Needs permission"),
                            taskComplete: t("任务完成", "Completed"),
                            couldNotFinish: t("失败未读提醒", "Unread on failure"),
                          }[key]
                        }
                      </label>
                    ))}
                  </div>
                  <label>
                    {t("任务转为搁置的天数", "Days before an item goes stale")}
                    <select
                      value={draft.itemsStale}
                      onChange={(e) =>
                        edit({
                          itemsStale:
                            e.target.value === "never"
                              ? "never"
                              : (Number(e.target.value) as 3 | 5 | 7 | 14),
                        })
                      }
                    >
                      {[3, 5, 7, 14].map((n) => (
                        <option key={n}>{n}</option>
                      ))}
                      <option value="never">{t("从不", "Never")}</option>
                    </select>
                  </label>
                </fieldset>
              ) : null}
              {tab === "memory" ? (
                <fieldset disabled={busy} className="team-bots__form">
                  <label>
                    MEMORY.md · {t("运行时载入前 200 行", "The first 200 lines are loaded per run")}
                    <textarea
                      data-testid="bot-memory"
                      rows={8}
                      maxLength={BOT_MEMORY_MAX_LENGTH}
                      value={draft.memory}
                      onChange={(e) => edit({ memory: e.target.value })}
                    />
                  </label>
                  <div className="team-bots__line">
                    <input
                      data-testid="bot-quick-fact"
                      aria-label={t("快速添加", "Quick add")}
                      placeholder={t("输入需要记住的事实", "Add a fact")}
                      value={fact}
                      maxLength={2000}
                      onChange={(e) => setFact(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn--secondary"
                      disabled={!botMemoryFactHasWords(fact)}
                      onClick={() => {
                        edit({
                          memory: addBotMemoryFact(draft.memory, fact, botMemoryDate(new Date())),
                        });
                        setFact("");
                      }}
                    >
                      {t("快速添加", "Quick add")}
                    </button>
                  </div>
                  <div className="team-bots__line">
                    <input
                      type="search"
                      aria-label={t("搜索记忆", "Search memory")}
                      placeholder={t("搜索事实、日期或来源", "Search facts, dates or sources")}
                      value={factQuery}
                      onChange={(e) => {
                        setFactQuery(e.target.value);
                        setFactPage(0);
                      }}
                    />
                    <small>{facts.length}</small>
                    {facts.length > 50 ? (
                      <>
                        <button
                          type="button"
                          className="btn btn--secondary"
                          disabled={page === 0}
                          onClick={() => setFactPage(page - 1)}
                        >
                          {t("上一页", "Previous")}
                        </button>
                        <button
                          type="button"
                          className="btn btn--secondary"
                          disabled={(page + 1) * 50 >= facts.length}
                          onClick={() => setFactPage(page + 1)}
                        >
                          {t("下一页", "Next")}
                        </button>
                      </>
                    ) : null}
                  </div>
                  {facts.slice(page * 50, (page + 1) * 50).map((entry) => (
                    <div key={entry.line} className="team-bots__line">
                      <label>
                        <small>{[entry.date, entry.source].filter(Boolean).join(" · ")}</small>
                        <input
                          key={entry.text}
                          data-testid={"bot-fact-" + entry.line}
                          aria-label={t("编辑事实", "Edit fact") + " " + (entry.line + 1)}
                          defaultValue={entry.text}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                              e.preventDefault();
                              commitFact(entry, e.currentTarget);
                            }
                          }}
                          onBlur={(e) => commitFact(entry, e.currentTarget)}
                        />
                      </label>
                      <button
                        type="button"
                        className="btn btn--secondary"
                        onClick={() =>
                          edit({ memory: dropBotMemoryFact(draft.memory, entry.text).text })
                        }
                      >
                        {t("忘记", "Forget")}
                      </button>
                    </div>
                  ))}
                  {history?.length ? (
                    <details>
                      <summary>
                        {t("最近的身份与记忆版本", "Recent identity and memory versions")}
                      </summary>
                      {history.map((row) => (
                        <button
                          type="button"
                          className="team-bots__row"
                          key={row.revision}
                          onClick={() => edit({ memory: row.memory, soul: row.soul })}
                        >
                          {t("载入草稿", "Load draft")} · v{row.revision} ·{" "}
                          {new Date(row.updatedAt).toLocaleString()}
                        </button>
                      ))}
                    </details>
                  ) : null}
                </fieldset>
              ) : null}
              {tab === "groups" ? (
                <TeamBotGroups
                  t={t}
                  bots={bots}
                  sessionId={sessionId}
                  onSelectSession={onSelectSession}
                />
              ) : null}
              {selected && tab === "work" ? (
                <TeamBotWork
                  key={selected.id}
                  t={t}
                  bot={selected}
                  bots={bots}
                  sessionId={sessionId}
                  onSelectSession={onSelectSession}
                  onUpdate={(result) => {
                    if (result.bots) setBots(result.bots);
                    if (result.bot?.id === selected.id) opened(result);
                  }}
                />
              ) : null}
              {selected && tab === "triggers" ? (
                <TeamBotTriggers key={selected.id} t={t} bot={selected} sessionId={sessionId} />
              ) : null}
            </div>
            {tab === "identity" || tab === "memory" ? (
              <footer className="team-bots__footer">
                <small>
                  {dirty ? t("尚未保存", "Unsaved") : selected ? "v" + selected.revision : ""}
                </small>
                {selected ? (
                  <button
                    type="button"
                    className="btn btn--secondary"
                    disabled={busy}
                    onClick={() => void remove()}
                  >
                    <Trash2 size={14} />
                    {t("删除", "Delete")}
                  </button>
                ) : null}
                <button
                  data-testid="bot-save"
                  type="button"
                  className="btn btn--primary"
                  disabled={
                    busy || !draft.agentProfileId || draft.memory.length > BOT_MEMORY_MAX_LENGTH
                  }
                  onClick={() => void save()}
                >
                  <Save size={14} />
                  {selected ? t("保存", "Save") : t("创建 Bot", "Create bot")}
                </button>
              </footer>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
