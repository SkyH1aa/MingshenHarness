import type { FileDiff } from "../../../shared/domain";
import { prepareReviewDiff } from "../lib/review-diff";

self.onmessage = ({ data }: MessageEvent<FileDiff>) => {
  self.postMessage(prepareReviewDiff(data));
};
