import {
  ArrowUpRight,
  Cable,
  Code2,
  Cpu,
  FileSearch2,
  FileText,
  Folder,
  FolderPlus,
  Globe2,
  LoaderCircle,
  type LucideIcon,
  MessageSquarePlus,
  Network,
  Presentation,
  Search,
  Table2,
  Workflow,
} from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import type { AgentMode, SessionView } from "../../../shared/domain";
import { type InterfaceStyle, isSolidInterfaceStyle } from "../../../shared/ui-preferences";
import { tr, useLocale } from "../i18n/index";
import { getHomeHeroTitles } from "../lib/home-hero-copy";
import { mountHomeTitleRotation } from "../lib/home-title-rotation";
import { BrandMark } from "./BrandMark";
import { HomeBrand } from "./HomeBrand";
import { HomeVideoText } from "./HomeVideoText";
import { OrbitActionEffects } from "./OrbitActionEffects";
import { OrbitScene } from "./OrbitScene";
import { SolidActionButton } from "./SolidActionButton";
import "../v139/home-title.css";
import "../v139/home-title-visuals.css";
import "../v139/home-solid-title-visuals.css";

type Starter = { label: string; prompt: string; icon: LucideIcon; kind?: string };

const starters: Record<AgentMode, readonly Starter[]> = {
  code: [
    {
      label: "分析当前项目",
      prompt: "分析当前项目的结构、风险和最值得优先处理的问题。",
      icon: Code2,
    },
    {
      label: "定位并修复问题",
      prompt: "检查当前工作区中的错误，定位原因并完成修复。",
      icon: FileSearch2,
    },
    {
      label: "计划并执行任务",
      prompt: "梳理这次需求的实现范围，给出计划后开始执行。",
      icon: Workflow,
    },
  ],
  work: [
    {
      kind: "document",
      label: "起草 Word 文档",
      prompt:
        "请根据我提供的材料和目标，梳理受众、提纲和关键信息，起草结构清晰、排版得体的 Word 文档。",
      icon: FileText,
    },
    {
      kind: "spreadsheet",
      label: "分析 Excel 表格",
      prompt: "请根据我提供的数据，整理 Excel 表格结构，检查关键公式，并清晰呈现分析结果。",
      icon: Table2,
    },
    {
      kind: "presentation",
      label: "制作 PPT 演示",
      prompt:
        "请根据我提供的主题和材料，先规划叙事与页面结构，再制作重点清晰、版式统一的 PPT 演示文稿。",
      icon: Presentation,
    },
  ],
  chat: [
    {
      label: "梳理问题",
      prompt: "帮我梳理一下这个问题，先给出清晰结论，再说明依据。",
      icon: Search,
    },
    {
      label: "联网研究",
      prompt: "搜索并概括这个主题的最新公开信息，注明来源和发布时间。",
      icon: Globe2,
    },
    { label: "整理内容", prompt: "把这个想法整理成结构清楚、可以直接使用的说明。", icon: FileText },
  ],
};

const workspaceModes: Record<AgentMode, string> = { code: "Code", work: "Work", chat: "Chat" };

function HomeHeading({
  title,
  mode,
  compact,
  videoEnabled,
  videoIdentity,
  sessionIdentity,
  onOpenScheduler,
  interfaceStyle = "simple",
  foregroundEnabled = true,
}: {
  title: string;
  mode: AgentMode;
  compact: boolean;
  videoEnabled: boolean;
  videoIdentity: string;
  sessionIdentity?: string;
  onOpenScheduler?: (() => void) | undefined;
  interfaceStyle?: InterfaceStyle;
  foregroundEnabled?: boolean;
}) {
  const locale = useLocale();
  const titles = getHomeHeroTitles(locale);
  const heading = useRef<HTMLHeadingElement>(null);
  const semanticCopy = useRef<HTMLSpanElement>(null);
  const titleCopy = useRef<HTMLSpanElement>(null);
  const titleSize = useRef<HTMLSpanElement>(null);
  const titleEnabled = isSolidInterfaceStyle(interfaceStyle) ? foregroundEnabled : videoEnabled;
  const active = useRef(titleEnabled);
  useLayoutEffect(() => {
    if (compact || !titleCopy.current) return;
    return mountHomeTitleRotation(titleCopy.current, title, true, {
      titles: getHomeHeroTitles(locale),
      active: () =>
        active.current && document.documentElement.dataset.interfaceStyle === interfaceStyle,
      onTitleChange: (next, index) => {
        if (titleSize.current) titleSize.current.textContent = next;
        if (semanticCopy.current) semanticCopy.current.textContent = next;
        if (heading.current) {
          heading.current.title = next;
          heading.current.dataset.heroCopyIndex = String(index);
        }
      },
    });
  }, [compact, title, locale, interfaceStyle]);
  useLayoutEffect(() => {
    active.current = titleEnabled;
    titleCopy.current?.dispatchEvent(new Event("home-title-refresh"));
  }, [titleEnabled]);
  const modeLetters = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(workspaceModes[mode]),
  );

  return (
    <header className="workspace-home__header">
      <div className="workspace-home__signature">
        {compact ? (
          <span className="conversation-empty__identity" aria-hidden="true">
            <span className="conversation-empty__orbit" />
            <BrandMark className="conversation-empty__mark" size={32} />
          </span>
        ) : (
          <HomeBrand key={sessionIdentity ?? videoIdentity} sessionIdentity={sessionIdentity} />
        )}
        {!compact && (
          <span className="workspace-home__wordmark">
            <span className="workspace-home__wordmark-text">Mingshen Harness</span>
            <span className="workspace-home__mode">
              <span className="visually-hidden">{workspaceModes[mode]}</span>
              <span className="workspace-home__mode-word" aria-hidden="true">
                {modeLetters.map((letter) => (
                  <span
                    className="workspace-home__mode-letter"
                    key={`${mode}-${letter.index}`}
                    style={{ animationDelay: `${Math.min(letter.index, 8) * 24}ms` }}
                  >
                    {letter.segment}
                  </span>
                ))}
              </span>
            </span>
          </span>
        )}
        {!compact && onOpenScheduler ? (
          <button
            className="workspace-home__scheduler-link"
            type="button"
            data-testid="home-open-scheduler"
            onClick={onOpenScheduler}
          >
            <Network size={14} aria-hidden="true" />
            {locale === "en" ? "Task scheduler" : "调度面板"}
          </button>
        ) : null}
      </div>
      <h1
        ref={heading}
        className="workspace-home__title"
        title={title}
        aria-live="off"
        data-hero-copy-count={compact ? 1 : titles.length}
      >
        <span className="visually-hidden" ref={semanticCopy}>
          {title}
        </span>
        <span className="workspace-home__title-typewriter" aria-hidden="true">
          {!compact && (
            <span className="workspace-home__title-reserve">
              {titles.map((phrase) => (
                <span key={phrase}>{phrase}</span>
              ))}
            </span>
          )}
          <span className="workspace-home__title-size" ref={titleSize}>
            {title}
          </span>
          <span className="workspace-home__title-gradient" ref={titleCopy}>
            {title}
          </span>
          {!compact && !isSolidInterfaceStyle(interfaceStyle) && (
            <HomeVideoText
              key={videoIdentity}
              title={title}
              textElement={titleSize}
              enabled={videoEnabled}
            />
          )}
        </span>
      </h1>
    </header>
  );
}

export function WorkspaceLaunchpad({
  mode,
  compact,
  sceneEnabled,
  creating,
  locked,
  hasModels,
  onNew,
  onModels,
  onOpenScheduler,
  interfaceStyle = "simple",
}: {
  mode: AgentMode;
  compact: boolean;
  sceneEnabled: boolean;
  creating: boolean;
  locked: boolean;
  hasModels: boolean;
  onNew: () => void;
  onModels: () => void;
  onOpenScheduler?: (() => void) | undefined;
  interfaceStyle?: InterfaceStyle;
}) {
  const chat = mode === "chat";
  const NewIcon = creating ? LoaderCircle : chat ? MessageSquarePlus : FolderPlus;
  if (compact) {
    return (
      <div className="empty-work">
        <h1>{tr("从一句目标开始")}</h1>
        <p>
          {tr("选择已有对话，或新建一段独立对话。可以上传资料做只读问答，也可以联网搜索公开信息。")}
        </p>
        <button
          className="btn btn--primary"
          type="button"
          onClick={onNew}
          disabled={creating || locked}
          aria-busy={creating}
        >
          <NewIcon size={16} aria-hidden="true" className={creating ? "spin" : undefined} />
          {tr("新建对话")}
        </button>
      </div>
    );
  }
  return (
    <div className="empty-work workspace-launchpad">
      <OrbitScene enabled={sceneEnabled && !creating && !locked} />
      <HomeHeading
        key={`workspace:${mode}`}
        compact={compact}
        videoEnabled={sceneEnabled && !creating && !locked}
        foregroundEnabled={!creating && !locked}
        videoIdentity={`workspace:${mode}`}
        onOpenScheduler={onOpenScheduler}
        interfaceStyle={interfaceStyle}
        mode={mode}
        title={tr("从一句目标开始")}
      />
      <div className="workspace-launchpad__actions">
        {isSolidInterfaceStyle(interfaceStyle) ? (
          <>
            <SolidActionButton
              className="workspace-launch-action"
              label={tr(chat ? "新建对话" : "新建会话")}
              icon={
                <NewIcon className={creating ? "spin" : undefined} size={19} aria-hidden="true" />
              }
              onClick={onNew}
              disabled={creating || locked}
              aria-busy={creating}
            />
            <SolidActionButton
              className="workspace-launch-action"
              label={tr(hasModels ? "配置模型" : "连接模型供应商")}
              icon={<Cable size={19} aria-hidden="true" />}
              onClick={onModels}
              disabled={creating || locked}
            />
          </>
        ) : (
          <>
            <button
              className="workspace-launch-action"
              data-prism-glass=""
              data-orbit-action="gradient"
              type="button"
              onClick={onNew}
              disabled={creating || locked}
              aria-busy={creating}
            >
              <OrbitActionEffects variant="gradient" />
              <span className="workspace-launch-action__icon" aria-hidden="true">
                <NewIcon className={creating ? "spin" : undefined} size={22} />
              </span>
              <strong>{tr(chat ? "新建对话" : "新建会话")}</strong>
              <ArrowUpRight className="orbit-starter-arrow" size={16} aria-hidden="true" />
            </button>
            <button
              className="workspace-launch-action"
              data-prism-glass=""
              data-orbit-action="interactive"
              type="button"
              disabled={creating || locked}
              onClick={onModels}
            >
              <OrbitActionEffects variant="interactive" />
              <span className="workspace-launch-action__icon" aria-hidden="true">
                <Cable size={22} />
              </span>
              <strong>{tr(hasModels ? "配置模型" : "连接模型供应商")}</strong>
              <span className="orbit-action__replacement" aria-hidden="true">
                <span>{tr(hasModels ? "配置模型" : "连接模型供应商")}</span>
                <ArrowUpRight size={16} />
              </span>
              <ArrowUpRight className="orbit-starter-arrow" size={16} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function SessionStarterActions({
  mode,
  compact,
  disabled,
  onStarter,
  interfaceStyle = "simple",
}: {
  mode: AgentMode;
  compact: boolean;
  disabled: boolean;
  onStarter: (text: string) => void;
  interfaceStyle?: InterfaceStyle;
}) {
  return (
    <fieldset
      className={`conversation-empty__starters${compact ? "" : " workspace-home__starters"}`}
      data-testid="chat-empty-starters"
      disabled={disabled}
      aria-label={tr("常用起始任务")}
    >
      {starters[mode].map(({ icon: Icon, label, prompt, kind }, index) =>
        isSolidInterfaceStyle(interfaceStyle) ? (
          <SolidActionButton
            key={label}
            label={tr(label)}
            icon={<Icon size={19} aria-hidden="true" />}
            data-starter-kind={kind}
            disabled={disabled}
            onClick={() => onStarter(tr(prompt))}
          />
        ) : (
          <button
            type="button"
            key={label}
            data-prism-glass={compact ? undefined : ""}
            data-orbit-action={!compact && index === 0 ? "shimmer" : undefined}
            data-starter-kind={kind}
            onClick={() => onStarter(tr(prompt))}
          >
            {!compact && index === 0 ? <OrbitActionEffects variant="shimmer" /> : null}
            <span className="conversation-empty__starter-icon" aria-hidden="true">
              <Icon size={21} />
            </span>
            <span className="conversation-empty__starter-label">{tr(label)}</span>
            <ArrowUpRight className="orbit-starter-arrow" size={16} aria-hidden="true" />
          </button>
        ),
      )}
    </fieldset>
  );
}

export function EmptySessionHome({
  mode,
  compact,
  session,
  model,
  sceneEnabled,
  disabled,
  onStarter,
  onOpenScheduler,
  interfaceStyle = "simple",
}: {
  mode: AgentMode;
  compact: boolean;
  session: Pick<SessionView, "id" | "title" | "workspacePath">;
  model: string | undefined;
  sceneEnabled: boolean;
  disabled: boolean;
  onStarter: (text: string) => void;
  onOpenScheduler?: (() => void) | undefined;
  interfaceStyle?: InterfaceStyle;
}) {
  const title = tr("从一句目标开始");
  const folder =
    session.workspacePath?.split(/[\\/]/).filter(Boolean).at(-1) ?? session.workspacePath;
  return (
    <div
      className={`conversation-empty workspace-home${mode === "chat" ? " conversation-empty--chat" : ""}`}
    >
      <OrbitScene key={session.id} enabled={sceneEnabled} />
      <HomeHeading
        key={session.id}
        title={title}
        mode={mode}
        compact={compact}
        videoEnabled={sceneEnabled && !disabled}
        foregroundEnabled={!disabled}
        videoIdentity={session.id}
        sessionIdentity={session.id}
        onOpenScheduler={onOpenScheduler}
        interfaceStyle={interfaceStyle}
      />
      {compact ? (
        <p>{tr("可以回答问题、分析资料，也可以联网查找最新信息。")}</p>
      ) : (
        <div className="workspace-home__context">
          {folder && mode !== "chat" && (
            <span title={session.workspacePath ?? undefined}>
              <Folder size={14} aria-hidden="true" />
              <bdi>{folder}</bdi>
            </span>
          )}
          <span title={tr("模型")}>
            <Cpu size={14} aria-hidden="true" />
            <bdi>{model ?? tr("未选择模型")}</bdi>
          </span>
        </div>
      )}
      {compact ? (
        <SessionStarterActions
          mode={mode}
          compact
          disabled={disabled}
          onStarter={onStarter}
          interfaceStyle={interfaceStyle}
        />
      ) : null}
    </div>
  );
}
