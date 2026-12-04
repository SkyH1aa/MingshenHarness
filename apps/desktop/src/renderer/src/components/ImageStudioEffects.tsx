import { type RefObject, useEffect, useRef } from "react";
import cypresses from "../assets/image-studio-art/cypresses.webp";
import irises from "../assets/image-studio-art/irises.webp";
import venice from "../assets/image-studio-art/venice.webp";
import { mountImageStudioCards, mountImageStudioTrail } from "../lib/image-studio-effects";
import "./ImageStudioEffects.css";

export function ImageStudioCardEffects({
  host,
  enabled,
}: {
  host: RefObject<HTMLElement | null>;
  enabled: boolean;
}) {
  useEffect(() => {
    if (!enabled || !host.current) return;
    return mountImageStudioCards(host.current);
  }, [enabled, host]);
  return null;
}

const trailArt = [
  { id: "cypresses-a", src: cypresses },
  { id: "irises-a", src: irises },
  { id: "venice-a", src: venice },
  { id: "irises-b", src: irises },
  { id: "cypresses-b", src: cypresses },
  { id: "venice-b", src: venice },
];

export function ImageStudioTrail({ host }: { host: RefObject<HTMLElement | null> }) {
  const layer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current || !layer.current) return;
    return mountImageStudioTrail(host.current, layer.current);
  }, [host]);
  return (
    <div
      ref={layer}
      className="image-studio-trail"
      data-inspira-trail="image-motion"
      data-trail-state="idle"
      aria-hidden="true"
    >
      {trailArt.map(({ id, src }) => (
        <img
          key={id}
          className="image-studio-trail__image"
          data-trail-slot={id}
          src={src}
          width={152}
          height={114}
          alt=""
          draggable={false}
          decoding="async"
        />
      ))}
    </div>
  );
}

export function ImageStudioCardGlare() {
  return (
    <>
      <span className="image-studio-card__direction" aria-hidden="true" />
      <span className="image-studio-card__glare" aria-hidden="true" />
    </>
  );
}
