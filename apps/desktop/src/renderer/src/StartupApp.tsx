import { useEffect, useState } from "react";
import atomMark from "../../../build/installer-atom-mark.png";
import type {
  StartupPresentationLocale,
  StartupPresentationStage,
} from "../../shared/startup-presentation";
import { ElectricLogo } from "./components/ElectricLogo";
import { type StartupLoaderStep, StartupStepList } from "./components/StartupStepList";

const stageLabels: Record<StartupPresentationLocale, Record<StartupPresentationStage, string>> = {
  "zh-CN": {
    preparing: "正在准备工作环境",
    settings: "正在读取偏好设置",
    services: "正在启动本地服务",
    window: "正在准备工作区",
    ready: "即将进入工作区",
  },
  en: {
    preparing: "Preparing your environment",
    settings: "Loading preferences",
    services: "Starting local services",
    window: "Preparing your workspace",
    ready: "Opening your workspace",
  },
};

const presentationSteps = [
  { id: "settings", "zh-CN": "读取偏好设置", en: "Load preferences" },
  { id: "services", "zh-CN": "启动本地服务", en: "Start local services" },
  { id: "window", "zh-CN": "打开工作区", en: "Open workspace" },
] as const;
const stepIndex: Record<StartupPresentationStage, number> = {
  preparing: 0,
  settings: 0,
  services: 1,
  window: 2,
  ready: presentationSteps.length,
};

export function presentationStepList(
  stage: StartupPresentationStage,
  locale: StartupPresentationLocale,
): StartupLoaderStep[] {
  const position = stepIndex[stage];
  return presentationSteps.map((step, index) => ({
    id: step.id,
    label: step[locale],
    state: index < position ? "complete" : index === position ? "active" : "pending",
  }));
}

export function StartupApp() {
  const [stage, setStage] = useState<StartupPresentationStage>("preparing");
  const [locale, setLocale] = useState<StartupPresentationLocale>("zh-CN");

  useEffect(
    () =>
      window.startupPresentation.onStage((nextStage, nextLocale) => {
        setStage(nextStage);
        setLocale(nextLocale);
      }),
    [],
  );
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  useEffect(() => {
    let firstFrame = 0;
    let secondFrame = 0;
    firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => window.startupPresentation.reportPainted());
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
    };
  }, []);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.repeat) return;
      event.preventDefault();
      window.startupPresentation.skip();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  return (
    <main className="startup-presentation" data-stage={stage}>
      <div className="startup-presentation__composition">
        <div className="startup-presentation__identity">
          <ElectricLogo src={atomMark} className="startup-presentation__mark" />
          <div className="startup-presentation__wordmark">
            <span className="startup-presentation__name">Mingshen</span>
            <span className="startup-presentation__product">HARNESS</span>
          </div>
        </div>
        <StartupStepList steps={presentationStepList(stage, locale)} />
        <span className="startup-presentation__status" role="status" aria-live="polite">
          {stageLabels[locale][stage]}
        </span>
      </div>
      <button
        className="startup-presentation__skip"
        type="button"
        onClick={() => window.startupPresentation.skip()}
      >
        {locale === "en" ? "Skip animation" : "跳过动画"}
      </button>
    </main>
  );
}
