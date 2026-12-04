import { BrainCircuit, ChevronDown } from "lucide-react";
import { type CSSProperties, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { tr } from "../i18n/index";
import {
  mountReasoningOptionWheel,
  reasoningWheelIndex,
  reasoningWheelPose,
} from "../lib/reasoning-option-wheel";
import { useFloatingPanel } from "../lib/use-floating-panel";
import "./ReasoningOptionWheel.css";

interface ReasoningOptionWheelProps {
  levels: readonly string[];
  value: number;
  valueLabel: string;
  disabled?: boolean;
  collapsible?: boolean;
  onChange: (index: number) => void;
}

export function ReasoningOptionWheel({
  levels,
  value,
  valueLabel,
  disabled = false,
  collapsible = false,
  onChange,
}: ReasoningOptionWheelProps) {
  const id = useId();
  const index = reasoningWheelIndex(value, levels.length);
  const unavailable = disabled || levels.length === 0;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const wheel = useRef<HTMLDivElement>(null);
  const change = useRef(onChange);
  change.current = onChange;
  const controller = useRef<ReturnType<typeof mountReasoningOptionWheel> | null>(null);
  const mounted = !collapsible || (open && !unavailable);
  const position = useFloatingPanel(open && collapsible && !unavailable, trigger, panel, {
    width: 196,
    maxHeight: 164,
    preferAbove: true,
  });
  const levelsKey = JSON.stringify(levels);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Rebuild only for option identity, not every controlled selection or callback.
  useLayoutEffect(() => {
    if (!mounted || !wheel.current) return;
    const instance = mountReasoningOptionWheel(wheel.current, (next) => change.current(next));
    controller.current = instance;
    return () => {
      instance.dispose();
      controller.current = null;
    };
  }, [mounted, levelsKey]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Configure a fresh controller after mounting or changing option identity.
  useLayoutEffect(() => {
    controller.current?.configure(index, unavailable);
  }, [index, unavailable, mounted, levelsKey]);
  useLayoutEffect(() => {
    if (!open || !collapsible || unavailable) return;
    wheel.current?.focus({ preventScroll: true });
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
  }, [open, collapsible, unavailable]);
  useLayoutEffect(() => {
    if (unavailable || !collapsible) setOpen(false);
  }, [unavailable, collapsible]);
  const control = (
    <div
      ref={wheel}
      className="reasoning-option-wheel"
      role="listbox"
      tabIndex={unavailable ? -1 : 0}
      aria-label={tr("思考强度")}
      aria-disabled={unavailable}
      aria-activedescendant={levels.length ? `${id}-option-${index}` : undefined}
      data-testid="reasoning-option-wheel"
      data-wheel-index={index}
      data-wheel-state="settled"
      title={`${tr("思考强度")}：${valueLabel}`}
      onKeyDown={(event) => {
        if (collapsible && (event.key === "Escape" || event.key === "Enter")) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
      onBlur={(event) => {
        if (collapsible && !event.currentTarget.contains(event.relatedTarget as Node | null))
          setOpen(false);
      }}
    >
      <span className="reasoning-option-wheel__label" aria-hidden="true">
        <BrainCircuit size={13} />
        <small>{tr("思考")}</small>
      </span>
      <span className="reasoning-option-wheel__window" aria-hidden="true" />
      {levels.map((level, optionIndex) => {
        const pose = reasoningWheelPose(optionIndex - index);
        return (
          <div
            role="option"
            key={level}
            tabIndex={-1}
            id={`${id}-option-${optionIndex}`}
            data-option-index={optionIndex}
            aria-selected={optionIndex === index}
            title={level}
            className="reasoning-option-wheel__option"
            style={
              {
                transform: `translate(${pose.x}px, calc(${pose.y}px - 50%)) rotate(${pose.rotation}deg)`,
                opacity: pose.opacity,
                visibility: Math.abs(optionIndex - index) > 1.55 ? "hidden" : "visible",
              } as CSSProperties
            }
          >
            {level}
          </div>
        );
      })}
      {!levels.length ? <span className="reasoning-option-wheel__empty">{valueLabel}</span> : null}
    </div>
  );
  if (!collapsible) return control;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="reasoning-wheel-trigger"
        data-testid="reasoning-option-wheel-trigger"
        disabled={unavailable}
        aria-haspopup="listbox"
        aria-expanded={open && !unavailable}
        aria-controls={open && !unavailable ? `${id}-panel` : undefined}
        aria-label={`${tr("思考强度")}：${valueLabel}`}
        title={`${tr("思考强度")}：${valueLabel}`}
        onClick={() => setOpen((current) => !current)}
      >
        <BrainCircuit size={14} aria-hidden="true" />
        <span>{valueLabel}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {mounted
        ? createPortal(
            <div ref={panel} id={`${id}-panel`} className="reasoning-wheel-panel" style={position}>
              {control}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
