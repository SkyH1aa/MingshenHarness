import {
  BOT_AVATAR_COLORS,
  BOT_AVATAR_SIZE,
  BOT_AVATAR_SOURCE_TYPES,
  DEFAULT_BOT_AVATAR_COLOR,
  isDarkBotAvatarColor,
  MAX_BOT_AVATAR_SOURCE_BYTES,
  MIN_BOT_AVATAR_SOURCE_SIDE,
} from "../../../shared/team-bots/bot-avatar";
import type { TeamBotDraft } from "../../../shared/team-bots/team-bot";
import type { BotTranslate } from "./TeamBotPanel";

// From stablyai/orca@d0ea8932dcc6 shared/bots/bot-avatar-square.ts, MIT.
function drawSquareBotAvatar(source: CanvasImageSource, width: number, height: number) {
  const side = Math.min(width, height);
  if (side < MIN_BOT_AVATAR_SOURCE_SIDE) throw new Error("BOT_AVATAR_TOO_SMALL");
  const canvas = document.createElement("canvas");
  canvas.width = BOT_AVATAR_SIZE;
  canvas.height = BOT_AVATAR_SIZE;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("BOT_INVALID_PICTURE");
  context.imageSmoothingQuality = "high";
  context.drawImage(
    source,
    (width - side) / 2,
    (height - side) / 2,
    side,
    side,
    0,
    0,
    BOT_AVATAR_SIZE,
    BOT_AVATAR_SIZE,
  );
  return context;
}
export async function readBotPicture(file: File, t: BotTranslate) {
  if (
    !BOT_AVATAR_SOURCE_TYPES.has(file.type) ||
    !file.size ||
    file.size > MAX_BOT_AVATAR_SOURCE_BYTES
  )
    throw new Error(
      t(
        "请选择 10 MB 以内的 PNG、JPEG、WebP、GIF 或 AVIF 图片。",
        "Choose a PNG, JPEG, WebP, GIF or AVIF image up to 10 MB.",
      ),
    );
  const image = await createImageBitmap(file).catch(() => {
    throw new Error(t("无法读取图片。", "Unable to read this image."));
  });
  try {
    if (Math.min(image.width, image.height) < MIN_BOT_AVATAR_SOURCE_SIDE)
      throw new Error(
        t("图片短边至少需要 128 像素。", "The shorter side must be at least 128 px."),
      );
    return drawSquareBotAvatar(image, image.width, image.height).canvas.toDataURL("image/png");
  } finally {
    image.close();
  }
}
interface Props {
  bot: Pick<TeamBotDraft, "avatar" | "avatarColor" | "name">;
  picture?: string | null | undefined;
}
export function TeamBotAvatar({ bot, picture }: Props) {
  const color = bot.avatarColor ?? DEFAULT_BOT_AVATAR_COLOR;
  return (
    <span
      className="team-bots__avatar"
      aria-hidden="true"
      style={{ backgroundColor: color, color: isDarkBotAvatarColor(color) ? "#fff" : "#1f2126" }}
    >
      {picture ? (
        <img alt="" draggable={false} src={picture} />
      ) : (
        bot.avatar || Array.from(bot.name.trim())[0] || "🤖"
      )}
    </span>
  );
}
const icons = ["🤖", "🐳", "🌿", "🦊", "🐙", "🧭", "🪐", "🦉"];
export function TeamBotAvatarPicker({
  bot,
  picture,
  t,
  edit,
  pick,
  upload,
}: Props & {
  t: BotTranslate;
  edit: (change: Partial<TeamBotDraft>) => void;
  pick: (avatar: string) => void;
  upload: (file: File) => void;
}) {
  const color = bot.avatarColor ?? DEFAULT_BOT_AVATAR_COLOR;
  return (
    <details className="team-bots__avatar-picker">
      <summary data-testid="bot-avatar-picker">
        <TeamBotAvatar bot={bot} picture={picture} />
        {t("选择身份图标", "Choose a bot picture")}
      </summary>
      <div className="team-bots__form">
        <div className="team-bots__line">
          {icons.map((icon) => (
            <button
              type="button"
              key={icon}
              data-testid={"bot-avatar-" + icon}
              className="team-bots__swatch"
              aria-pressed={!picture && bot.avatar === icon}
              onClick={() => pick(icon)}
            >
              {icon}
            </button>
          ))}
          <label>
            {t("自定义文字或表情", "Text or emoji")}
            <input value={bot.avatar} maxLength={32} onChange={(e) => pick(e.target.value)} />
          </label>
        </div>
        <div className="team-bots__line">
          {BOT_AVATAR_COLORS.map((value) => (
            <button
              type="button"
              key={value}
              className="team-bots__swatch"
              aria-pressed={color === value}
              aria-label={t("底色 ", "Background ") + value}
              style={{ backgroundColor: value }}
              onClick={() => edit({ avatarColor: value })}
            />
          ))}
          <input
            type="color"
            className="team-bots__swatch"
            aria-label={t("自定义底色", "Custom background")}
            value={color}
            onChange={(e) => edit({ avatarColor: e.target.value })}
          />
        </div>
        <label>
          {t("选取本机图片", "Choose a local picture")}
          <input
            type="file"
            data-testid="bot-avatar-upload"
            accept={Array.from(BOT_AVATAR_SOURCE_TYPES).join(",")}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) upload(file);
            }}
          />
        </label>
        <small>
          {t(
            "短边至少 128 像素，最大 10 MB。居中裁为 512 × 512，保存后仅本机可见，不包含在导出包中。",
            "Minimum 128 px per side, up to 10 MB. Cropped to 512 × 512 and saved locally. Pictures are excluded from exports.",
          )}
        </small>
        {picture ? (
          <button
            type="button"
            className="btn btn--secondary"
            data-testid="bot-avatar-clear"
            onClick={() => pick(bot.avatar)}
          >
            {t("移除图片", "Remove picture")}
          </button>
        ) : null}
      </div>
    </details>
  );
}
