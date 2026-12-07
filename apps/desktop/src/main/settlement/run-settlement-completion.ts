export type SettledRunCompletion = {
  sessionId: string;
  runId: string;
  outcome: "completed" | "failed" | "interrupted";
};

export function completeRunSettlementBeforeQueue<QueueReceipt = void>(
  input: SettledRunCompletion,
  dependencies: {
    settlements: {
      advanceThrough(runId: string, phase: "queue_settled"): unknown;
    };
    advanceQueue(input: SettledRunCompletion): QueueReceipt;
    afterQueueCommit?(input: SettledRunCompletion, receipt: QueueReceipt): void;
    runInSavepoint?: <T>(operation: () => T) => T;
  },
): void {
  const complete = () => {
    dependencies.settlements.advanceThrough(input.runId, "queue_settled");
    return dependencies.advanceQueue(input);
  };
  const queueReceipt = dependencies.runInSavepoint
    ? dependencies.runInSavepoint(complete)
    : complete();
  dependencies.afterQueueCommit?.(input, queueReceipt);
}
