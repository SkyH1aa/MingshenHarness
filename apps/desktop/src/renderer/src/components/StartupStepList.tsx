/*
 * Step/icon and completion-text presentation adapted from Inspira UI
 * MultiStepLoader.vue, revision cc384ec9d240bbbadb6b8e7375d20d3657f071a7.
 * MIT License, Copyright (c) 2024-2026 rahulv.dev.
 * https://github.com/unovue/inspira-ui/blob/cc384ec9d240bbbadb6b8e7375d20d3657f071a7/app/components/inspira/ui/multi-step-loader/MultiStepLoader.vue
 * Real host state replaces upstream duration-based progression and overlay.
 * Upstream documentation credits M Atif and Aceternity UI Multi Step Loader.
 * See THIRD_PARTY_NOTICES.md for the retained license.
 */
import { CheckCircle2, Circle, CircleAlert, LoaderCircle } from "lucide-react";
import "./StartupStepList.css";

export interface StartupLoaderStep {
  id: string;
  label: string;
  afterText?: string;
  state: "active" | "complete" | "pending" | "error";
}

/** Visual-only list: its host owns the single live status and actual progress. */
export function StartupStepList({ steps }: { steps: readonly StartupLoaderStep[] }) {
  return (
    <ol className="startup-steps" data-startup-step-list="" aria-hidden="true">
      {steps.map(({ id, label, afterText, state }) => {
        const Icon =
          state === "complete"
            ? CheckCircle2
            : state === "error"
              ? CircleAlert
              : state === "active"
                ? LoaderCircle
                : Circle;
        return (
          <li
            key={id}
            data-startup-step={id}
            data-step-state={state}
            data-has-aftertext={afterText ? "true" : undefined}
          >
            <Icon size={18} className={state === "active" ? "startup-steps__spinner" : undefined} />
            <span className="startup-steps__copy">
              <span>{label}</span>
              {state === "complete" && afterText ? <small>{afterText}</small> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
