import { type CSSProperties, useEffect, useRef } from "react";
import cypresses from "../assets/image-studio-art/cypresses.webp";
import irises from "../assets/image-studio-art/irises.webp";
import venice from "../assets/image-studio-art/venice.webp";
import { mountStudioBackground } from "../lib/image-studio-background-runtime";
import { type ImageStudioBackground, STUDIO_GALLERY_ITEMS } from "../lib/image-studio-backgrounds";
import { ImageStudioDriftWall } from "./ImageStudioDriftWall";
import "./ImageStudioEmptyBackground.css";

const art = [cypresses, irises, venice];
const items = Array.from({ length: STUDIO_GALLERY_ITEMS }, (_, index) => index);

export function ImageStudioEmptyBackground({
  mode,
  enabled,
  webglEnabled = true,
}: {
  mode: ImageStudioBackground;
  enabled: boolean;
  webglEnabled?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const running = enabled && (mode !== "spiral-3d" || webglEnabled);
  useEffect(() => {
    if (!host.current || mode === "drift-wall") return;
    const dispose = mountStudioBackground(host.current, mode, running);
    if (mode === "spiral-3d" && !webglEnabled)
      host.current.dataset.backgroundReason = "three-d-off";
    return dispose;
  }, [running, mode, webglEnabled]);
  if (mode === "drift-wall") return <ImageStudioDriftWall enabled={enabled} />;
  return (
    <div
      ref={host}
      className={`image-studio-scene image-studio-scene--${mode}`}
      data-image-studio-background={mode}
      data-background-state="paused"
      data-background-reason="initializing"
      data-background-renderer="static"
      aria-hidden="true"
    >
      {mode === "dither" ? (
        <canvas key={`${mode}-${running}`} className="image-studio-scene__canvas" />
      ) : null}
      {mode !== "dither" ? (
        <div className="image-studio-scene__gallery">
          {items.map((index) => (
            <div
              key={index}
              className="image-studio-scene__art"
              data-studio-art-index={index}
              style={{ "--studio-art-index": index } as CSSProperties}
            >
              <img
                src={art[index % art.length]}
                width={320}
                height={240}
                alt=""
                draggable={false}
                decoding="async"
              />
            </div>
          ))}
        </div>
      ) : null}
      <div className="image-studio-scene__veil" />
    </div>
  );
}
