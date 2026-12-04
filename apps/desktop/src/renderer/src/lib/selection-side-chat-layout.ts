const DEFAULT_SIDE_CHAT_WIDTH = 420;
const MIN_SIDE_CHAT_WIDTH = 280;
const PRIMARY_WORKSPACE_RESERVE = 128;
const SIDE_CHAT_GUTTER = 8;

export function selectionSideChatMaxWidth(
  viewportWidth: number,
  primaryLeftEdges: readonly number[],
): number | undefined {
  // The existing compact-screen rule presents the side chat as a full-width sheet.
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 480) return undefined;
  const primaryLeft = Math.max(0, ...primaryLeftEdges.filter((edge) => Number.isFinite(edge)));
  return Math.floor(
    Math.min(
      DEFAULT_SIDE_CHAT_WIDTH,
      viewportWidth - SIDE_CHAT_GUTTER * 2,
      Math.max(
        MIN_SIDE_CHAT_WIDTH,
        viewportWidth - SIDE_CHAT_GUTTER - primaryLeft - PRIMARY_WORKSPACE_RESERVE,
      ),
    ),
  );
}
