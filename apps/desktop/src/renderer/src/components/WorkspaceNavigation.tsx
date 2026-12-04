import { Image, LayoutDashboard, MessagesSquare, PanelsTopLeft } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef } from "react";
import type { AgentMode } from "../../../shared/domain";
import { useLocale } from "../i18n";
import { AgentModeSwitcher } from "./AgentModeSwitcher";
import "./WorkspaceNavigation.css";

export type AppSurface = "conversation" | "workstation" | "image-studio" | "dashboard";

const surfaces = [
  {
    id: "conversation",
    icon: MessagesSquare,
    zh: "对话",
    title: "对话工作台",
    en: "Conversations",
  },
  {
    id: "workstation",
    icon: PanelsTopLeft,
    zh: "工作站",
    title: "Mingshen 工作站",
    en: "Mingshen workstation",
  },
  { id: "image-studio", icon: Image, zh: "生图", title: "生图工作台", en: "Image studio" },
  { id: "dashboard", icon: LayoutDashboard, zh: "首页", title: "Harness 首页", en: "Dashboard" },
] as const;

interface Props {
  optical: boolean;
  motion: boolean;
  surface: AppSurface;
  mode: AgentMode;
  running: boolean;
  managingSessions: boolean;
  onMode: (mode: AgentMode) => void;
  onSurface: (surface: AppSurface) => void;
}

// Fixed hit targets keep neighbouring controls and the native drag region in place.
export function dockMagnification(distance: number): number {
  return 1 + 0.32 * Math.max(0, 1 - Math.abs(distance) / 84);
}

function moveFocus(event: KeyboardEvent<HTMLFieldSetElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"),
  );
  const current = buttons.indexOf(event.target as HTMLButtonElement);
  if (current < 0) return;
  let next = current;
  switch (event.key) {
    case "ArrowLeft":
      next = (current + buttons.length - 1) % buttons.length;
      break;
    case "ArrowRight":
      next = (current + 1) % buttons.length;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = buttons.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  buttons[next]?.focus();
}

export function WorkspaceNavigation({
  optical,
  motion,
  surface,
  mode,
  running,
  managingSessions,
  onMode,
  onSurface,
}: Props) {
  const english = useLocale() === "en";
  const dock = useRef<HTMLFieldSetElement>(null);

  useEffect(() => {
    const element = dock.current;
    if (!element || !optical || !motion || running) return;
    const preference = matchMedia(
      "(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)",
    );
    let buttons: Array<{ button: HTMLButtonElement; center: number }> = [];
    let frame = 0;
    let x = 0;
    const reset = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      for (const { button } of buttons) button.style.removeProperty("--dock-zoom");
      buttons = [];
    };
    const draw = () => {
      frame = 0;
      if (!buttons.length) {
        buttons = Array.from(
          element.querySelectorAll<HTMLButtonElement>("button:enabled"),
          (button) => {
            const rect = button.getBoundingClientRect();
            return { button, center: rect.left + rect.width / 2 };
          },
        );
      }
      for (const { button, center } of buttons)
        button.style.setProperty("--dock-zoom", dockMagnification(center - x).toFixed(3));
    };
    const move = (event: PointerEvent) => {
      if (!preference.matches || document.hidden || event.pointerType === "touch") return;
      x = event.clientX;
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const observer = new ResizeObserver(reset);
    observer.observe(element);
    element.addEventListener("pointermove", move, { passive: true });
    element.addEventListener("pointerleave", reset);
    preference.addEventListener("change", reset);
    document.addEventListener("visibilitychange", reset);
    return () => {
      reset();
      observer.disconnect();
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerleave", reset);
      preference.removeEventListener("change", reset);
      document.removeEventListener("visibilitychange", reset);
    };
  }, [optical, motion, running]);

  const controls = (
    <>
      <AgentModeSwitcher
        value={mode}
        running={running}
        managingSessions={managingSessions}
        onChange={onMode}
        onReselect={surface === "conversation" ? undefined : () => onSurface("conversation")}
      />
      <nav className="surface-navigation" aria-label={english ? "Workspaces" : "工作面"}>
        {surfaces.map(({ id, icon: Icon, title, zh, en }) => (
          <button
            type="button"
            key={id}
            data-surface-action={id}
            data-prism-shell=""
            aria-pressed={surface === id}
            aria-label={english ? en : title}
            title={english ? en : title}
            onClick={() => onSurface(id)}
          >
            <Icon size={16} aria-hidden="true" />
            <span>{english ? en : zh}</span>
          </button>
        ))}
      </nav>
    </>
  );
  return optical ? (
    <fieldset
      ref={dock}
      className="workspace-dock"
      aria-label={english ? "Workspace dock" : "工作台 Dock"}
      onKeyDown={moveFocus}
    >
      {controls}
    </fieldset>
  ) : (
    controls
  );
}
