import type { Rectangle } from "electron";

export function initialMainWindowBounds(workArea: Rectangle) {
  // Electron reports both work areas and BrowserWindow bounds in logical pixels.
  const width = Math.min(1440, workArea.width);
  const height = Math.min(900, workArea.height);
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width,
    height,
    minWidth: Math.min(800, width),
    minHeight: Math.min(600, height),
  };
}
