import { type RefObject, useLayoutEffect, useMemo, useRef } from "react";
import type { AgentMode } from "../../../shared/domain";
import { tr, useLocale } from "../i18n/index";
import {
  type ComposerPromptEffectsHandle,
  mountComposerPromptEffects,
} from "../lib/composer-prompt-effects";
import "./ComposerPromptEffects.css";

const suggestions: Record<AgentMode, readonly string[]> = {
  code: [
    "分析当前项目的结构、风险和最值得优先处理的问题。",
    "检查当前工作区中的错误，定位原因并完成修复。",
    "梳理这次需求的实现范围，给出计划后开始执行。",
    "描述目标、约束和完成标准",
  ],
  work: ["起草 Word 文档", "分析 Excel 表格", "制作 PPT 演示", "描述目标、约束和完成标准"],
  chat: [
    "帮我梳理一下这个问题，先给出清晰结论，再说明依据。",
    "搜索并概括这个主题的最新公开信息，注明来源和发布时间。",
    "把这个想法整理成结构清楚、可以直接使用的说明。",
    "输入问题，或上传图片、PDF、Word、Excel、PPTX 做只读问答",
  ],
};

export function ComposerPromptEffects({
  field,
  effectsRef,
  sessionId,
  draftRevision,
  mode,
  idle,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  effectsRef: RefObject<ComposerPromptEffectsHandle | null>;
  sessionId: string;
  draftRevision: string;
  mode: AgentMode;
  idle: boolean;
}) {
  const locale = useLocale();
  // biome-ignore lint/correctness/useExhaustiveDependencies: tr reads the subscribed locale externally; cached prompts must change with that locale.
  const copy = useMemo(() => suggestions[mode].map((text) => tr(text)), [mode, locale]);
  const placeholder = useRef<HTMLSpanElement>(null);
  const vanished = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!field.current || !placeholder.current || !vanished.current || !sessionId) return;
    const effects = mountComposerPromptEffects(
      field.current,
      placeholder.current,
      vanished.current,
      copy,
    );
    effectsRef.current = effects;
    return () => {
      effects.dispose();
      if (effectsRef.current === effects) effectsRef.current = null;
    };
  }, [copy, effectsRef, field, sessionId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reapply after controller replacement and programmatic draft updates, including while idle remains false.
  useLayoutEffect(() => {
    effectsRef.current?.setIdle(idle);
  }, [copy, effectsRef, idle, sessionId, draftRevision]);
  return (
    <>
      <span
        ref={placeholder}
        className="composer-placeholder"
        data-testid="composer-placeholder"
        aria-hidden="true"
        hidden
      />
      <span
        ref={vanished}
        className="composer-vanish"
        data-testid="composer-vanish"
        data-state="idle"
        aria-hidden="true"
        hidden
      />
    </>
  );
}
