export function elapsedSecondsBetween(
  startedAt: number | null | undefined,
  endedAt: number | null | undefined,
): number {
  if (
    startedAt === null ||
    startedAt === undefined ||
    endedAt === null ||
    endedAt === undefined ||
    !Number.isFinite(startedAt) ||
    !Number.isFinite(endedAt)
  ) {
    return 0;
  }

  return Math.max(0, Math.floor((endedAt - startedAt) / 1000));
}
