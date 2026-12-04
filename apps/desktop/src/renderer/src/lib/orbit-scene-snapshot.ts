const MAX_PIXELS = 640 * 360;

/** At most one bounded RGBA frame per palette; never stores conversation data. */
export function createOrbitSceneSnapshotCache() {
  const snapshots = new Map<string, ImageData>();
  const key = () => (document.documentElement.dataset.theme === "day" ? "day" : "night");
  return {
    save(canvas: HTMLCanvasElement): void {
      if (canvas.width * canvas.height > MAX_PIXELS) return;
      try {
        const context = canvas.getContext("2d");
        if (context) snapshots.set(key(), context.getImageData(0, 0, canvas.width, canvas.height));
      } catch {
        // A missing or lost drawing context must not affect the conversation.
      }
    },
    restore(canvas: HTMLCanvasElement): boolean {
      const snapshot = snapshots.get(key());
      if (!snapshot || snapshot.width !== canvas.width || snapshot.height !== canvas.height)
        return false;
      try {
        const context = canvas.getContext("2d");
        if (!context) return false;
        context.putImageData(snapshot, 0, 0);
        return true;
      } catch {
        return false;
      }
    },
  };
}

export const orbitSceneSnapshots = createOrbitSceneSnapshotCache();
