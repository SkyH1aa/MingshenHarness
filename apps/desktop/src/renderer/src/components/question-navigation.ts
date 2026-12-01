import type { SessionQuestionMarker } from "../../../shared/session-catalog";

export function closestQuestionMarker(
  markers: readonly SessionQuestionMarker[],
  current: { id?: string | undefined; seq?: number | undefined },
): SessionQuestionMarker | undefined {
  const exact = markers.find((marker) => marker.id === current.id);
  if (exact) return exact;
  if (current.seq === undefined || !Number.isSafeInteger(current.seq)) return undefined;

  const seq = current.seq;
  let nearest: SessionQuestionMarker | undefined;
  for (const marker of markers) {
    if (!Number.isSafeInteger(marker.seq)) continue;
    if (
      !nearest ||
      Math.abs(marker.seq - seq) < Math.abs(nearest.seq - seq) ||
      (Math.abs(marker.seq - seq) === Math.abs(nearest.seq - seq) && marker.seq < nearest.seq)
    ) {
      nearest = marker;
    }
  }
  return nearest;
}

export function questionMarkerAtReadingPosition(
  markers: readonly SessionQuestionMarker[],
  nodes: ArrayLike<{
    dataset: { [name: string]: string | undefined };
    getBoundingClientRect: () => { top: number };
  }>,
  readingLine: number,
  atBottom: boolean,
): SessionQuestionMarker | undefined {
  if (!nodes.length) return undefined;
  // Message rows follow transcript order. Only probe the rows needed to find the reading line.
  let lo = 0;
  let hi = nodes.length;
  if (!atBottom) {
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if ((nodes[mid]?.getBoundingClientRect().top ?? Infinity) <= readingLine) lo = mid + 1;
      else hi = mid;
    }
  }
  const current = nodes[atBottom ? nodes.length - 1 : Math.max(0, lo - 1)];
  const seq = current?.dataset.messageSeq;
  return closestQuestionMarker(markers, {
    id: current?.dataset.messageId,
    seq: seq === undefined || seq === "" ? undefined : Number(seq),
  });
}
