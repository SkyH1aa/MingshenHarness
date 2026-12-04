import { type RefObject, useLayoutEffect, useRef } from "react";
import inkVideo from "../assets/home-title-ink.webm?url";
import { mountHomeVideoText } from "../lib/home-video-text";
import "../v139/home-video-text.css";

/** Decorative only: the adjacent real heading owns layout, selection and its accessible name. */
export function HomeVideoText({
  title,
  textElement,
  enabled,
}: {
  title: string;
  textElement: RefObject<HTMLSpanElement | null>;
  enabled: boolean;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const enabledRef = useRef(enabled);
  const lifecycle = useRef<ReturnType<typeof mountHomeVideoText> | null>(null);
  useLayoutEffect(() => {
    if (!host.current || !textElement.current) return;
    const mounted = mountHomeVideoText(host.current, textElement.current, {
      title,
      source: inkVideo,
      enabled: () => enabledRef.current,
    });
    lifecycle.current = mounted;
    return () => {
      mounted.dispose();
      lifecycle.current = null;
    };
  }, [title, textElement]);
  useLayoutEffect(() => {
    enabledRef.current = enabled;
    lifecycle.current?.refresh();
  }, [enabled]);
  return (
    <span
      ref={host}
      className="home-video-text"
      data-video-text=""
      data-video-text-state="static"
      data-flow-state="paused"
      aria-hidden="true"
    />
  );
}
