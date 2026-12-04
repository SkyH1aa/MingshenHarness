import type { FileDiff } from "../../../shared/domain";
import { type DiffPresentation, prepareReviewDiff } from "./review-diff";

const MAX_CACHE_CHARS = 2_000_000;
const MAX_CACHE_ENTRIES = 12;

export class ReviewPresentationCache {
  private readonly entries = new Map<string, DiffPresentation>();
  private characters = 0;

  get(key: string) {
    const result = this.entries.get(key);
    if (result) {
      this.entries.delete(key);
      this.entries.set(key, result);
    }
    return result;
  }

  add(key: string, value: DiffPresentation) {
    const previous = this.entries.get(key);
    if (previous) {
      this.characters -= previous.copyText.length;
      this.entries.delete(key);
    }
    if (value.copyText.length > MAX_CACHE_CHARS) return;
    this.entries.set(key, value);
    this.characters += value.copyText.length;
    while (this.characters > MAX_CACHE_CHARS || this.entries.size > MAX_CACHE_ENTRIES) {
      const oldest = this.entries.entries().next().value;
      if (!oldest) break;
      this.characters -= oldest[1].copyText.length;
      this.entries.delete(oldest[0]);
    }
  }
}

export function presentReviewDiff(diff: FileDiff, signal: AbortSignal): Promise<DiffPresentation> {
  signal.throwIfAborted();
  if (diff.lines.length <= 64 && diff.lines.every((line) => line.text.length < 512)) {
    return Promise.resolve(prepareReviewDiff(diff));
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../workers/review-diff.worker.ts", import.meta.url));
    const close = () => {
      signal.removeEventListener("abort", cancel);
      worker.terminate();
    };
    const cancel = () => {
      close();
      reject(signal.reason);
    };
    signal.addEventListener("abort", cancel, { once: true });
    worker.onmessage = ({ data }: MessageEvent<DiffPresentation>) => {
      close();
      resolve(data);
    };
    worker.onerror = (error) => {
      close();
      reject(new Error(error.message || "Diff worker failed"));
    };
    try {
      worker.postMessage(diff);
    } catch (error) {
      close();
      reject(error);
    }
  });
}
