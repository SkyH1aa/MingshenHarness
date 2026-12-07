export interface GoalPanelPlacementInput {
  anchor: Pick<DOMRect, "left" | "top" | "bottom">;
  panelWidth: number;
  panelHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
  gap?: number;
}

export interface GoalPanelPlacement {
  left: number;
  top: number;
  maxHeight: number;
  placement: "above" | "below";
}

export function goalPanelPlacement({
  anchor,
  panelWidth,
  panelHeight,
  viewportWidth,
  viewportHeight,
  margin = 12,
  gap = 8,
}: GoalPanelPlacementInput): GoalPanelPlacement {
  const width = Math.min(panelWidth, Math.max(0, viewportWidth - margin * 2));
  const left = Math.min(
    Math.max(anchor.left, margin),
    Math.max(margin, viewportWidth - width - margin),
  );
  const aboveSpace = Math.max(0, anchor.top - gap - margin);
  const belowSpace = Math.max(0, viewportHeight - anchor.bottom - gap - margin);
  const placement =
    panelHeight <= aboveSpace
      ? "above"
      : panelHeight <= belowSpace
        ? "below"
        : aboveSpace >= belowSpace
          ? "above"
          : "below";
  const maxHeight = placement === "above" ? aboveSpace : belowSpace;
  const visibleHeight = Math.min(panelHeight, maxHeight);
  const top = placement === "above" ? anchor.top - gap - visibleHeight : anchor.bottom + gap;

  return {
    left: Math.round(left),
    top: Math.round(top),
    maxHeight: Math.floor(maxHeight),
    placement,
  };
}
