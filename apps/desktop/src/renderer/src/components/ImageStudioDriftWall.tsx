import { type CSSProperties, useEffect, useRef } from "react";
import cypresses from "../assets/image-studio-art/cypresses.webp";
import irises from "../assets/image-studio-art/irises.webp";
import venice from "../assets/image-studio-art/venice.webp";
import {
  createDriftWallColumns,
  DRIFT_WALL_COPIES,
  mountImageStudioDriftWall,
} from "../lib/image-studio-drift-wall";
import "./ImageStudioDriftWall.css";

const art = [cypresses, irises, venice];
const columns = createDriftWallColumns(
  Array.from({ length: 15 }, (_, index) => ({ id: index, src: art[index % art.length] })),
);
const copies = Array.from({ length: DRIFT_WALL_COPIES }, (_, index) => index);

export function ImageStudioDriftWall({ enabled }: { enabled: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current) return;
    return mountImageStudioDriftWall(host.current, enabled);
  }, [enabled]);
  return (
    <div
      ref={host}
      className="image-studio-drift"
      data-reactbits-drift-wall="empty-studio"
      data-image-studio-background="drift-wall"
      data-background-renderer="css-transform"
      data-background-state="paused"
      data-background-reason="initializing"
      data-drift-state="paused"
      data-drift-reason="initializing"
      aria-hidden="true"
    >
      <div className="image-studio-drift__plane">
        {columns.map((column, columnIndex) => (
          <div key={column.id} className="image-studio-drift__column">
            <div
              className="image-studio-drift__track"
              data-drift-column={columnIndex}
              style={
                {
                  "--drift-duration": `${column.duration}s`,
                  "--drift-delay": `${-column.duration * column.phase}s`,
                  "--drift-direction": column.direction,
                  "--drift-phase": column.phase,
                } as CSSProperties
              }
            >
              {copies.map((copy) => (
                <div key={copy} className="image-studio-drift__copy" data-drift-copy={copy}>
                  {column.items.map((item) => (
                    <div key={item.id} className="image-studio-drift__tile">
                      <img
                        src={item.src}
                        alt=""
                        width={320}
                        height={240}
                        draggable={false}
                        decoding="async"
                      />
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="image-studio-drift__veil" />
    </div>
  );
}
