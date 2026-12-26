// Adapted from stablyai/orca@d0ea8932dcc6 (MIT, Lovecast Inc.). See THIRD_PARTY_NOTICES.md.
import type { BotTrigger } from "./bot-work";
// Orca's BotPackageV1 excludes webhook and all destination and subscription data.
export const PACKAGE_EVENT_KINDS = {
  slack: ["mentioned", "message", "reaction"],
  github: [
    "issue_opened",
    "pr_opened",
    "pr_pushed",
    "pr_merged",
    "comment",
    "review_comment",
    "review",
    "mentioned",
    "review_requested",
    "assigned",
    "ci_failed",
    "ci_passed",
    "ci_finished",
    "pr_conflicted",
    "pr_closed",
    "pr_ready",
    "labeled",
    "issue_closed",
    "deploy_finished",
    "security_alert",
    "workflow_finished",
  ],
  linear: ["assigned", "mentioned", "issue_created", "issue_moved"],
  gmail: ["new_email"],
  calendar: ["starting_soon"],
} as const;
export interface PackageSelection {
  agentHint: "claude" | "codex";
  includeSoul: boolean;
  includeMemory: boolean;
  skills: string[];
  rules: Array<{ id: string; revision: number }>;
}
export interface BotPackagePreview {
  archive: Uint8Array;
  files: Array<{ path: string; text: string }>;
  dropped: string[];
}
export function packageEvent(rule: BotTrigger) {
  const source = rule.source === "google" ? "gmail" : rule.source;
  if (!Object.hasOwn(PACKAGE_EVENT_KINDS, source)) return null;
  const key = source as keyof typeof PACKAGE_EVENT_KINDS;
  const event =
    key === "gmail" && rule.event === "new_mail"
      ? "new_email"
      : key === "github" && rule.event === "issue_comment"
        ? "comment"
        : rule.event;
  const allowed: readonly string[] = PACKAGE_EVENT_KINDS[key];
  return allowed.includes(event) ? { source: key, event } : null;
}
export function portableRule(rule: BotTrigger) {
  if (rule.room) return false;
  if (rule.source === "schedule")
    return (
      !rule.schedule.startsWith("once:") &&
      rule.schedule.length <= 512 &&
      rule.timezone.length <= 64
    );
  return Boolean(packageEvent(rule));
}
export function portableSkill(name: string) {
  return (
    /^[a-z0-9][a-z0-9-]{0,63}$/.test(name) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)
  );
}
