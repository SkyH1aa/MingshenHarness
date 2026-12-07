// Animata Menu Animation's arrow-and-label entrance, adapted to real model options.
import { ArrowRight, BrainCircuit, Check, ChevronDown } from "lucide-react";
import { type CSSProperties, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { tr } from "../i18n/index";
import { reasoningMenuIndex, reasoningMenuNextIndex } from "../lib/solid-reasoning-menu";
import { useFloatingPanel } from "../lib/use-floating-panel";
import "./SolidReasoningMenu.css";

export interface SolidReasoningMenuProps {
  levels: readonly string[];
  value: number;
  valueLabel: string;
  disabled?: boolean;
  collapsible?: boolean;
  onChange: (index: number) => void;
}

export function SolidReasoningMenu({
  levels,
  value,
  valueLabel,
  disabled = false,
  collapsible = true,
  onChange,
}: SolidReasoningMenuProps) {
  const id = useId();
  const index = reasoningMenuIndex(value, levels.length);
  const unavailable = disabled || levels.length === 0;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const options = useRef<(HTMLButtonElement | null)[]>([]);
  const expanded = open && !unavailable;
  const position = useFloatingPanel(expanded, trigger, panel, {
    width: 224,
    maxHeight: 296,
    preferAbove: true,
  });
  const levelsKey = JSON.stringify(levels);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Focus only on menu entry or option identity changes.
  useLayoutEffect(() => {
    if (!expanded) return;
    options.current[index]?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !panel.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      )
        setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [expanded, levelsKey]);
  useLayoutEffect(() => {
    if (unavailable) setOpen(false);
  }, [unavailable]);
  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="solid-reasoning-trigger"
        data-testid="reasoning-menu-trigger"
        data-collapsible={collapsible}
        aria-label={`${tr("思考强度")}：${valueLabel}`}
        title={`${tr("思考强度")}：${valueLabel}`}
        aria-haspopup="menu"
        aria-expanded={expanded}
        aria-controls={expanded ? `${id}-panel` : undefined}
        disabled={unavailable}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        <BrainCircuit size={15} aria-hidden="true" />
        <span className="solid-reasoning-trigger__copy">
          <small>{tr("思考")}</small>
          <strong title={valueLabel}>
            <span>{valueLabel}</span>
            {levels.map((level) => (
              <span key={level} aria-hidden="true">
                {level}
              </span>
            ))}
          </strong>
        </span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {expanded
        ? createPortal(
            <div
              ref={panel}
              id={`${id}-panel`}
              className="solid-reasoning-panel"
              data-testid="reasoning-menu-panel"
              style={position}
              role="menu"
              aria-label={tr("思考强度")}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  close(true);
                  return;
                }
                if (event.key === "Tab") {
                  close(true);
                  return;
                }
                const current = options.current.indexOf(
                  document.activeElement as HTMLButtonElement | null,
                );
                const next = reasoningMenuNextIndex(
                  event.key,
                  current < 0 ? index : current,
                  levels.length,
                );
                if (next === null) return;
                event.preventDefault();
                options.current[next]?.focus({ preventScroll: true });
              }}
              onBlur={(event) => {
                if (
                  !event.currentTarget.contains(event.relatedTarget as Node | null) &&
                  event.relatedTarget !== trigger.current
                )
                  close(false);
              }}
            >
              <div className="solid-reasoning-panel__heading" aria-hidden="true">
                <BrainCircuit size={14} />
                <span>{tr("思考强度")}</span>
              </div>
              {levels.map((level, optionIndex) => (
                <button
                  ref={(element) => {
                    options.current[optionIndex] = element;
                  }}
                  key={level}
                  type="button"
                  role="menuitemradio"
                  aria-checked={optionIndex === index}
                  tabIndex={-1}
                  className="solid-reasoning-option"
                  data-testid={`reasoning-menu-option-${optionIndex}`}
                  style={
                    { "--menu-item-delay": `${Math.min(optionIndex, 8) * 18}ms` } as CSSProperties
                  }
                  title={level}
                  onClick={() => {
                    if (!unavailable && optionIndex !== index) onChange(optionIndex);
                    close(true);
                  }}
                >
                  <ArrowRight
                    className="solid-reasoning-option__arrow"
                    size={15}
                    aria-hidden="true"
                  />
                  <span>{level}</span>
                  {optionIndex === index ? (
                    <Check size={14} aria-hidden="true" />
                  ) : (
                    <span aria-hidden="true" />
                  )}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
