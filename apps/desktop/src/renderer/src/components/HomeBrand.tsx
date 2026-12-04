import { Eye, EyeOff, RotateCcw } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useLocale } from "../i18n/index";
import { homeBrandCopy } from "../lib/home-hero-copy";
import { shouldShowHomeSignature } from "../lib/home-signature-decision";
import { mountOrbitFlow } from "../lib/orbit-flow-lifecycle";
import { BrandMark } from "./BrandMark";
import "../v139/home-brand.css";

/** Original pen paths; NXUI Signature is the reference for finite SVG stroke reveal. */
function HaimingSignature({ enabled }: { enabled: boolean }) {
  const host = useRef<HTMLSpanElement>(null);
  const allowed = useRef(enabled);
  const refresh = useRef<() => void>(() => undefined);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    let finished = false;
    let drawing = false;
    let flow = "paused";
    let source = "unknown";
    let timer: number | undefined;
    const settle = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      element.dataset.signatureState = "static";
      drawing = false;
    };
    const flat = window.matchMedia(
      "(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
    );
    const update = () => {
      const root = document.documentElement;
      const eligible =
        allowed.current &&
        !flat.matches &&
        root.dataset.motion !== "off" &&
        root.dataset.pageVisible !== "false" &&
        !document.hidden &&
        (flow === "running" || (flow === "economy" && source === "ac"));
      if (!eligible) {
        if (drawing) finished = true;
        settle();
        return;
      }
      if (finished || drawing) return;
      drawing = true;
      element.dataset.signatureState = "drawing";
      timer = window.setTimeout(() => {
        finished = true;
        settle();
      }, 1900);
    };
    refresh.current = update;
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-motion", "data-page-visible"],
    });
    document.addEventListener("visibilitychange", update);
    flat.addEventListener("change", update);
    const disposeFlow = mountOrbitFlow(element, (state, power) => {
      flow = state;
      source = power;
      update();
    });
    update();
    return () => {
      finished = true;
      settle();
      refresh.current = () => undefined;
      disposeFlow();
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
      flat.removeEventListener("change", update);
    };
  }, []);
  useLayoutEffect(() => {
    allowed.current = enabled;
    refresh.current();
  }, [enabled]);
  return (
    <span
      ref={host}
      className="home-hand-signature"
      data-signature-state="static"
      role="img"
      aria-label="Haiming"
      data-testid="home-haiming-signature"
    >
      <svg
        viewBox="0 0 164 54"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path
          pathLength="1"
          d="M9 37C14 26 20 8 17 8C13 8 11 28 10 37M10 28C19 26 27 23 33 20M35 8C29 17 23 38 26 39C28 40 34 33 38 29"
        />
        <path pathLength="1" d="M49 29C45 22 36 32 39 37C42 42 49 30 50 27C47 37 49 40 55 33" />
        <path pathLength="1" d="M60 26C56 34 55 42 65 32M63 18L63 18.3" />
        <path
          pathLength="1"
          d="M68 29L64 40C73 23 79 23 73 39C84 22 89 25 84 36C82 42 89 37 92 32"
        />
        <path pathLength="1" d="M97 27C92 37 94 43 102 33M100 19L100 19.3" />
        <path pathLength="1" d="M105 29L101 40C112 22 117 25 112 36C110 42 118 37 122 31" />
        <path
          pathLength="1"
          d="M135 28C130 22 121 31 123 36C126 42 135 28 135 27C132 38 126 54 120 51C113 46 134 40 146 32M18 46C60 40 108 44 153 37"
        />
      </svg>
    </span>
  );
}

export function HomeBrand({
  sessionIdentity,
  enabled,
}: {
  sessionIdentity?: string | undefined;
  enabled: boolean;
}) {
  const copy = homeBrandCopy(useLocale());
  const [visible, setVisible] = useState(() =>
    sessionIdentity ? shouldShowHomeSignature(sessionIdentity) : false,
  );
  const [open, setOpen] = useState(false);
  const [play, setPlay] = useState(0);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useLayoutEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const outside = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    const outsideFocus = (event: FocusEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outsideFocus);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outsideFocus);
    };
  }, [open]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <div className="home-brand" ref={container}>
      <button
        ref={trigger}
        type="button"
        className="conversation-empty__identity home-brand__trigger"
        aria-label={copy.menu}
        title={copy.menu}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-testid="home-brand-menu-trigger"
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="conversation-empty__orbit" aria-hidden="true" />
        <BrandMark className="conversation-empty__mark" size={32} />
      </button>
      {visible && <HaimingSignature key={play} enabled={enabled} />}
      {open && (
        <div
          ref={menu}
          id={menuId}
          className="home-brand__menu"
          role="menu"
          aria-label={copy.menu}
          data-home-brand-menu="open"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              close();
            }
            if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
              event.preventDefault();
              const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
              const index = items.indexOf(document.activeElement as HTMLButtonElement);
              const next =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? items.length - 1
                    : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
              items[next]?.focus();
            }
          }}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setVisible(true);
              setPlay((value) => value + 1);
              close();
            }}
          >
            {visible ? (
              <RotateCcw size={15} aria-hidden="true" />
            ) : (
              <Eye size={15} aria-hidden="true" />
            )}
            {visible ? copy.replay : copy.show}
          </button>
          {visible && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setVisible(false);
                close();
              }}
            >
              <EyeOff size={15} aria-hidden="true" />
              {copy.hide}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
