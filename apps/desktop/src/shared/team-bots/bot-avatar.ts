// Adapted from stablyai/orca@d0ea8932dcc6, shared/bot-avatar.ts and bots/bot-avatar-color.ts (MIT).
export const BOT_AVATAR_SIZE = 512;
export const MAX_BOT_AVATAR_BYTES = 2 * 1024 * 1024;
export const BOT_AVATAR_SOURCE_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
]);
export const MAX_BOT_AVATAR_SOURCE_BYTES = 10 * 1024 * 1024;
export const MIN_BOT_AVATAR_SOURCE_SIDE = 128;
export const DEFAULT_BOT_AVATAR_COLOR = "#b3dbf4";
export const BOT_AVATAR_COLORS = [
  DEFAULT_BOT_AVATAR_COLOR,
  "#ffffff",
  "#c9b8e8",
  "#f4c4cf",
  "#f8cfa8",
  "#f6e3a1",
  "#c5dfb5",
  "#b5e3d8",
  "#8fa3b8",
  "#3a3f4b",
  "#1f2126",
] as const;
function channel(hex: string): number {
  const c = Number.parseInt(hex, 16) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
export function isDarkBotAvatarColor(color: string): boolean {
  const r = channel(color.slice(1, 3)),
    g = channel(color.slice(3, 5)),
    b = channel(color.slice(5, 7));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.18;
}
export const BOT_PNG_PREFIX = "data:image/png;base64,";
