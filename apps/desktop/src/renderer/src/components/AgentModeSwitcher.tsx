import { Braces, BriefcaseBusiness, MessageCircle } from "lucide-react";
import type { CSSProperties } from "react";
import type { AgentMode } from "../../../shared/domain";
import { useLocale } from "../i18n";
import { AgentModeGooeyEffect } from "./AgentModeGooeyEffect";
import "./AgentModeSwitcher.css";

interface AgentModeSwitcherProps {
  value: AgentMode;
  running?: boolean;
  managingSessions?: boolean;
  onChange: (mode: AgentMode) => void;
  onReselect?: (() => void) | undefined;
}

const MODES = [
  {
    value: "code",
    short: "Code",
    zh: "CodeAgent",
    en: "CodeAgent",
    icon: Braces,
  },
  {
    value: "work",
    short: "Work",
    zh: "WorkAgent",
    en: "WorkAgent",
    icon: BriefcaseBusiness,
  },
  {
    value: "chat",
    short: "Chat",
    zh: "ChatAgent",
    en: "ChatAgent",
    icon: MessageCircle,
  },
] as const;

export function AgentModeSwitcher({
  value,
  running = false,
  managingSessions = false,
  onChange,
  onReselect,
}: AgentModeSwitcherProps) {
  const en = useLocale() === "en";
  return (
    <nav
      className="agent-mode-switcher"
      aria-label={en ? "Agent mode" : "Agent 模式"}
      data-testid="agent-mode-switcher"
      data-gooey-nav="react-bits"
      data-gooey-active={value}
      data-gooey-locked={running || managingSessions ? "true" : undefined}
      style={
        {
          "--agent-gooey-index": Math.max(
            0,
            MODES.findIndex((mode) => mode.value === value),
          ),
        } as CSSProperties
      }
    >
      <AgentModeGooeyEffect value={value} locked={running || managingSessions} />
      {MODES.map((mode) => {
        const Icon = mode.icon;
        const selected = value === mode.value;
        const locked = (running || managingSessions) && !selected;
        return (
          <button
            type="button"
            key={mode.value}
            className="agent-mode-switcher__mode"
            data-prism-shell=""
            aria-pressed={selected}
            aria-label={en ? mode.en : mode.zh}
            title={
              locked && managingSessions
                ? en
                  ? "Wait for conversation management to finish before switching modes."
                  : "请等待会话管理完成后再切换模式。"
                : locked
                  ? en
                    ? "Stop the current task before switching Agent modes."
                    : "请先停止当前任务，再切换 Agent 模式。"
                  : en
                    ? mode.en
                    : mode.zh
            }
            data-agent-mode={mode.value}
            data-testid={`agent-mode-${mode.value}`}
            disabled={locked}
            onClick={() => {
              if (locked) return;
              if (selected) onReselect?.();
              else onChange(mode.value);
            }}
          >
            <span className="agent-mode-switcher__face" aria-hidden="true">
              <Icon size={15} />
              <span className="agent-mode-switcher__label">{en ? mode.short : mode.zh}</span>
            </span>
          </button>
        );
      })}
    </nav>
  );
}
