import {
  BOT_AVATAR_SIZE,
  BOT_PNG_PREFIX,
  MAX_BOT_AVATAR_BYTES,
} from "../../shared/team-bots/bot-avatar";

export interface BotPicture {
  png: string;
  thumbnail: string;
}
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export function isPictureData(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith(BOT_PNG_PREFIX) &&
    value.length <= BOT_PNG_PREFIX.length + 4 * Math.ceil(MAX_BOT_AVATAR_BYTES / 3) &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(value.slice(BOT_PNG_PREFIX.length))
  );
}
// A renderer supplies only its square canvas. Do not accept a URL, file path or original metadata.
export async function prepareBotPicture(data: unknown): Promise<BotPicture | null> {
  if (data === null) return null;
  if (!isPictureData(data)) throw new Error("BOT_INVALID_PICTURE");
  const body = data.slice(BOT_PNG_PREFIX.length);
  const png = Buffer.from(body, "base64");
  if (
    png.length < 33 ||
    png.length > MAX_BOT_AVATAR_BYTES ||
    !png.subarray(0, 8).equals(signature) ||
    png.readUInt32BE(16) !== BOT_AVATAR_SIZE ||
    png.readUInt32BE(20) !== BOT_AVATAR_SIZE ||
    png.toString("base64") !== body
  )
    throw new Error("BOT_INVALID_PICTURE");
  const { default: sharp } = await import("sharp");
  try {
    const picture = sharp(png, { limitInputPixels: BOT_AVATAR_SIZE ** 2, failOn: "warning" });
    const clean = await picture.png().toBuffer();
    if (clean.length > MAX_BOT_AVATAR_BYTES) throw new Error("BOT_PICTURE_TOO_LARGE");
    const thumb = await sharp(clean)
      .resize(32, 32)
      .png({ palette: true, colours: 64, effort: 1 })
      .toBuffer();
    return {
      png: BOT_PNG_PREFIX + clean.toString("base64"),
      thumbnail: BOT_PNG_PREFIX + thumb.toString("base64"),
    };
  } catch {
    throw new Error("BOT_INVALID_PICTURE");
  }
}
