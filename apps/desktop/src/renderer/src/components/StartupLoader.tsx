/*
 * Step/icon and completed after-text presentation adapted from Inspira UI
 * MultiStepLoader.vue, revision cc384ec9d240bbbadb6b8e7375d20d3657f071a7.
 * MIT License, Copyright (c) 2024-2026 rahulv.dev.
 * https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/multi-step-loader/MultiStepLoader.vue
 * Local promises replace upstream duration-based step progression and overlay.
 * See THIRD_PARTY_NOTICES.md for the retained license.
 */

import brandIcon from "../assets/brand-icon.png";
import { useLocale } from "../i18n";
import { STARTUP_STEPS, type StartupProgress, type StartupStep } from "../lib/startup-progress";
import { ElectricLogo } from "./ElectricLogo";
import { StartupStepList } from "./StartupStepList";
import "./StartupLoader.css";

const labels: Record<StartupStep, { zh: string; en: string; doneZh: string; doneEn: string }> = {
  workspace: { zh: "工作区数据", en: "Workspace data", doneZh: "已加载", doneEn: "Loaded" },
  chats: { zh: "对话目录", en: "Conversation catalog", doneZh: "已读取", doneEn: "Read" },
  groups: { zh: "对话分组", en: "Conversation groups", doneZh: "已读取", doneEn: "Read" },
};

export function StartupLoader({ progress }: { progress: StartupProgress }) {
  const en = useLocale() === "en";
  const complete = STARTUP_STEPS.filter((step) => progress[step] === "complete").length;
  return (
    <div
      className="app-loading startup-loader"
      data-startup-loader=""
      data-startup-progress={`${complete}/${STARTUP_STEPS.length}`}
    >
      <div className="startup-loader__content">
        <ElectricLogo src={brandIcon} className="startup-loader__brand" />
        <h1>{en ? "Loading local data" : "正在加载本地数据"}</h1>
        <p className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
          {en
            ? `Local initialization: ${complete} of ${STARTUP_STEPS.length} tasks completed.`
            : `本地初始化：${STARTUP_STEPS.length} 项中已完成 ${complete} 项。`}
        </p>
        <StartupStepList
          steps={STARTUP_STEPS.map((step) => {
            const state = progress[step];
            const text = labels[step];
            return {
              id: step,
              state: state === "loading" ? "active" : state,
              label: en ? text.en : text.zh,
              afterText: en ? text.doneEn : text.doneZh,
            };
          })}
        />
      </div>
    </div>
  );
}
