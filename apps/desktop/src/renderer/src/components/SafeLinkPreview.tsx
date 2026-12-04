import { Globe2, Link2, ShieldCheck } from "lucide-react";
import { type RefObject, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { useLocale } from "../i18n";
import {
  type LocalLinkPreviewTarget,
  registerLocalLinkPreview,
} from "../lib/local-link-preview-controller";
import "./SafeLinkPreview.css";

export type { LocalLinkPreviewTarget } from "../lib/local-link-preview-controller";

/** A local metadata tooltip, deliberately not a remote screenshot or embedded page. */
export function LocalLinkPreviewCard({
  target,
  id,
}: {
  target: LocalLinkPreviewTarget;
  id?: string;
}) {
  const en = useLocale() === "en";
  return (
    <aside
      id={id}
      className="safe-link-preview"
      role="tooltip"
      data-preview-policy="local-metadata-only"
      style={{ left: target.left, top: target.top }}
    >
      <header>
        <span className="safe-link-preview__icon">
          <Globe2 size={18} aria-hidden="true" />
        </span>
        <span>
          <strong>{target.metadata.title}</strong>
          <small>{target.metadata.host}</small>
        </span>
        <Link2 size={14} aria-hidden="true" />
      </header>
      <p className="safe-link-preview__path">{target.metadata.path}</p>
      <footer>
        <ShieldCheck size={12} aria-hidden="true" />
        {en ? "Local link metadata · no network preview" : "本地链接信息 · 未联网预览"}
      </footer>
    </aside>
  );
}

export function useLocalLinkPreview(container: RefObject<HTMLElement | null>, enabled = true) {
  const id = useId();
  const [target, setTarget] = useState<LocalLinkPreviewTarget | null>(null);
  useEffect(() => {
    const node = container.current;
    if (!node || !enabled) return;
    return registerLocalLinkPreview(node, id, setTarget);
  }, [container, enabled, id]);
  return enabled && target && typeof document !== "undefined"
    ? createPortal(<LocalLinkPreviewCard target={target} id={id} />, document.body)
    : null;
}
