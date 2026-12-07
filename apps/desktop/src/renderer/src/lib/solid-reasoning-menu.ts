export function reasoningMenuIndex(value: number, count: number): number {
  return Number.isFinite(value)
    ? Math.min(Math.max(0, count - 1), Math.max(0, Math.round(value)))
    : 0;
}

export function reasoningMenuNextIndex(key: string, value: number, count: number): number | null {
  if (count < 1) return null;
  const index = reasoningMenuIndex(value, count);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown") return (index + 1) % count;
  if (key === "ArrowUp") return (index + count - 1) % count;
  return null;
}
