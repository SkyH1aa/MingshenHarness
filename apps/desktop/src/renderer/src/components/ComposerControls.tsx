// Adapted from Inspira UI BalanceSlider and FileUpload (MIT, rahulv.dev),
// revision cc384ec9d240bbbadb6b8e7375d20d3657f071a7. See THIRD_PARTY_NOTICES.md.
import { BrainCircuit, ChevronDown, Plus, Upload } from "lucide-react";
import { type CSSProperties, useId, useLayoutEffect, useRef, useState } from "react";
import { tr } from "../i18n/index";
import { balanceTrackStyle, mountBalanceSlider } from "../lib/balance-slider";
import "./ComposerControls.css";

interface BalanceSliderProps {
  levels: readonly string[];
  value: number;
  valueLabel: string;
  disabled?: boolean;
  collapsible?: boolean;
  onChange: (index: number) => void;
}

export function BalanceSlider({
  levels,
  value,
  valueLabel,
  disabled = false,
  collapsible = false,
  onChange,
}: BalanceSliderProps) {
  const id = useId();
  const maximum = Math.max(0, levels.length - 1);
  const index = Number.isFinite(value) ? Math.min(maximum, Math.max(0, Math.round(value))) : 0;
  const unavailable = disabled || levels.length === 0;
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLFieldSetElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const change = useRef(onChange);
  change.current = onChange;
  const labels = useRef(levels);
  labels.current = levels;
  const controller = useRef<ReturnType<typeof mountBalanceSlider> | null>(null);
  const expanded = open && !unavailable;
  const mounted = !collapsible || expanded;
  const levelsKey = JSON.stringify(levels);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Option identity owns the pointer controller; live values configure it below.
  useLayoutEffect(() => {
    if (!mounted || !field.current) return;
    const instance = mountBalanceSlider(field.current, (next) => {
      field.current?.setAttribute("aria-valuetext", labels.current[next] ?? "");
      change.current(next);
    });
    controller.current = instance;
    return () => {
      instance.dispose();
      controller.current = null;
    };
  }, [mounted, levelsKey, collapsible]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Configure newly mounted controls and recoveries without replacing the active pointer target.
  useLayoutEffect(() => {
    controller.current?.configure(index, levels.length, unavailable);
  }, [index, levelsKey, unavailable, mounted, collapsible]);
  useLayoutEffect(() => {
    if (!collapsible || !expanded) return;
    field.current?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node | null)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [collapsible, expanded]);
  useLayoutEffect(() => {
    if (unavailable || !collapsible) setOpen(false);
  }, [unavailable, collapsible]);
  const slider = (
    <div
      className="effort-control balance-slider"
      data-testid="reasoning-balance-slider"
      data-disabled={unavailable ? "true" : undefined}
    >
      <span className="balance-slider__heading">
        <span>{tr("思考")}</span>
        <strong title={valueLabel}>{valueLabel}</strong>
      </span>
      <div
        ref={field}
        className="balance-slider__rail"
        role="slider"
        tabIndex={unavailable ? -1 : 0}
        draggable={false}
        aria-label={tr("思考强度")}
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={maximum}
        aria-valuenow={index}
        aria-valuetext={valueLabel}
        aria-disabled={unavailable}
        data-testid="reasoning-balance-input"
        style={balanceTrackStyle(index, levels.length) as CSSProperties}
      >
        <span className="balance-slider__track" aria-hidden="true">
          {levels.map((level, stop) => (
            <span
              key={level}
              className="balance-slider__stop"
              style={
                {
                  "--balance-stop": `${maximum > 0 ? (stop / maximum) * 100 : 0}%`,
                } as CSSProperties
              }
              data-selected={stop === index ? "true" : undefined}
            />
          ))}
          <span className="balance-slider__indicator" />
        </span>
      </div>
    </div>
  );
  if (!collapsible) return slider;
  return (
    <fieldset
      ref={menu}
      className="balance-slider-menu"
      aria-label={tr("思考强度")}
      data-testid="reasoning-balance-menu"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !expanded) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        className="balance-slider-trigger"
        type="button"
        data-testid="reasoning-balance-trigger"
        title={tr("思考强度")}
        aria-label={`${tr("思考强度")}：${valueLabel}`}
        aria-expanded={expanded}
        aria-controls={expanded ? `${id}-panel` : undefined}
        disabled={unavailable}
        onClick={() => setOpen((current) => !current)}
      >
        <BrainCircuit size={15} aria-hidden="true" />
        <span>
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
      {mounted ? (
        <div id={`${id}-panel`} className="balance-slider-panel">
          {slider}
        </div>
      ) : null}
    </fieldset>
  );
}

export function ComposerUploadGlyph() {
  return (
    <span className="composer-upload-glyph" aria-hidden="true">
      <span className="composer-upload-glyph__slot" />
      <span className="composer-upload-glyph__paper">
        <Upload size={20} aria-hidden="true" />
      </span>
    </span>
  );
}

export function ComposerFileUpload({
  disabled = false,
  compact = false,
  testId = "composer-file-upload",
  onPick,
}: {
  disabled?: boolean;
  compact?: boolean;
  testId?: string;
  onPick: () => void;
}) {
  return (
    <button
      className={
        compact
          ? "extension-attachment-action composer-file-upload composer-file-upload--compact composer-upload-trigger"
          : "extension-attachment-action composer-file-upload"
      }
      type="button"
      disabled={disabled}
      data-testid={testId}
      aria-label={tr("上传附件")}
      title={compact ? tr("上传附件") : tr("图片、音频、视频、文档或代码文件，单文件不超过 25 MiB")}
      onClick={() => {
        if (!disabled) onPick();
      }}
    >
      <ComposerUploadGlyph />
      <span className="composer-file-upload__copy">
        <strong>{tr("上传附件")}</strong>
        <small>{tr("图片、音频、视频、文档或代码文件，单文件不超过 25 MiB")}</small>
      </span>
      {!compact ? <Plus size={16} aria-hidden="true" /> : null}
    </button>
  );
}
