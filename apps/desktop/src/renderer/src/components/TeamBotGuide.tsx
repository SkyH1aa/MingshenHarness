import { useCallback, useEffect, useState } from "react";
import { botTemplate } from "../../../shared/team-bots/bot-templates";
import type { BotGuide, BotGuideChange } from "../../../shared/team-bots/bot-work";
import type { TeamBot } from "../../../shared/team-bots/team-bot";
import { TeamBotAvatar } from "./TeamBotAvatar";
import type { BotRequest, BotTranslate } from "./TeamBotPanel";

export function TeamBotGuide({
  bot,
  picture,
  t,
  request,
  home,
  inHome,
}: {
  bot: TeamBot;
  picture: string | undefined;
  t: BotTranslate;
  request: BotRequest;
  home: () => void;
  inHome: boolean;
}) {
  const [guide, setGuide] = useState<BotGuide>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const template = botTemplate(bot.templateId ?? undefined);
  const reload = useCallback(async () => {
    try {
      setGuide((await request({ kind: "guide", id: bot.id })).guide);
    } catch (e) {
      setError(String(e));
    }
  }, [bot.id, request]);
  useEffect(() => {
    void reload();
  }, [reload]);
  const update = async (action: BotGuideChange["action"]) => {
    if (!guide || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await request({
        kind: "guide",
        id: bot.id,
        change: { action, revision: guide.revision },
      });
      setGuide(result.guide);
    } catch (e) {
      setError(String(e));
      setGuide(undefined);
      await reload();
    } finally {
      setBusy(false);
    }
  };
  if (!guide && !error) return null;
  return (
    <section data-testid="bot-guide" data-state={guide?.state} aria-live="polite">
      {error ? (
        <p role="alert" className="form-error">
          {error}
        </p>
      ) : null}
      {!guide ? (
        <button
          type="button"
          className="btn btn--secondary"
          onClick={() => {
            setError("");
            void reload();
          }}
        >
          {t("重试", "Retry")}
        </button>
      ) : guide.state === "pending" ? (
        <div className="team-bots__card">
          <strong>
            <TeamBotAvatar bot={bot} picture={picture} />
            {t("开始使用 ", "Get started with ")}
            {bot.name}
          </strong>
          <p>
            {template?.firstChat ??
              t(
                "在主对话里告诉 Bot 你希望它做什么、需要考虑哪些资料，以及怎样才算完成。",
                "Tell the bot in Home chat what to do, which context matters and what a good result looks like.",
              )}
          </p>
          {template?.needsSetup ? <p>{template.needsSetup}</p> : null}
          <small>
            {t(
              "主对话首次成功回复后自动完成引导。你也可以手动完成或跳过。此操作不会开启计划或授权连接。",
              "Setup ends after the first successful Home reply. You may also finish or skip it. This does not enable schedules or grant access.",
            )}
          </small>
          <div className="team-bots__line">
            {!inHome ? (
              <button
                type="button"
                className="btn btn--primary"
                data-testid="bot-guide-home"
                disabled={busy || bot.paused}
                onClick={home}
              >
                {t("进入主对话", "Open Home chat")}
              </button>
            ) : null}
            <button
              type="button"
              data-testid="bot-guide-complete"
              className="btn btn--secondary"
              disabled={busy}
              onClick={() => void update("complete")}
            >
              {t("完成引导", "Finish setup")}
            </button>
            <button
              type="button"
              data-testid="bot-guide-skip"
              className="btn btn--secondary"
              disabled={busy}
              onClick={() => void update("skip")}
            >
              {t("跳过", "Skip")}
            </button>
          </div>
        </div>
      ) : (
        <div className="team-bots__line">
          <strong>
            <TeamBotAvatar bot={bot} picture={picture} />
            {bot.name}
          </strong>
          {guide.state !== "legacy" ? (
            <small>
              {guide.state === "skipped"
                ? t("已跳过引导", "Setup skipped")
                : t("引导已完成", "Setup complete")}
            </small>
          ) : null}
          <button
            type="button"
            data-testid="bot-guide-reopen"
            className="btn btn--secondary"
            disabled={busy}
            onClick={() => void update("reopen")}
          >
            {guide.state === "legacy"
              ? t("查看引导", "View setup")
              : t("重新打开引导", "Reopen setup")}
          </button>
        </div>
      )}
    </section>
  );
}
