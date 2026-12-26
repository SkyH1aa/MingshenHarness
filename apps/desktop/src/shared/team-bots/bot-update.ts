import type { BotResponse, BotTrigger, ImportedRule } from "./bot-work";
import type { TeamBotDraft } from "./team-bot";

type Skill = TeamBotDraft["skills"][number];
type Rule = BotTrigger | ImportedRule;
export type UpdateField = "name" | "avatar" | "soul" | "memory" | "skill" | "rule";
export interface UpdateRow {
  id: string;
  field: UpdateField;
  label: string;
  before: string;
  after: string;
  kind: "add" | "remove" | "change" | "keep";
  conflict: boolean;
  skill?: Skill;
  rule?: ImportedRule;
}
export function sameRule(a: Rule, b: Rule) {
  return (
    a.name === b.name &&
    a.source === b.source &&
    a.event === b.event &&
    a.schedule === b.schedule &&
    a.timezone === b.timezone &&
    a.prompt === b.prompt &&
    (a.filters ?? "") === (b.filters ?? "")
  );
}
const ruleText = (r: Rule) =>
  [r.name, r.source, r.event || r.schedule, r.timezone, r.filters, r.prompt]
    .filter(Boolean)
    .join("\n");
const lower = (name: string) => name.trim().toLowerCase();
function kind(before: string, after: string): UpdateRow["kind"] {
  return before === after ? "keep" : !before ? "add" : !after ? "remove" : "change";
}
// Only these fields can enter a draft. An absent field always means "keep". Omitted skills
// are optional removals only when the input actually contained a skill list.
export function planBotUpdate(
  current: TeamBotDraft,
  saved: TeamBotDraft | null,
  input: BotResponse,
  existing: Rule[],
) {
  const rows: UpdateRow[] = [];
  const incoming = input.imported ?? {};
  for (const field of ["name", "avatar", "soul", "memory"] as const) {
    const before = current[field];
    // An empty name would be silently replaced with a generated name when saving.
    const after = field === "name" ? incoming.name?.trim() || before : (incoming[field] ?? before);
    rows.push({
      id: field,
      field,
      label: "",
      before,
      after,
      kind: kind(before, after),
      conflict:
        after !== before &&
        Boolean(before) &&
        (saved === null || saved[field] !== before || field === "memory"),
    });
  }
  const original = new Map(current.skills.map((s) => [lower(s.name), s]));
  const updates = new Map((incoming.skills ?? current.skills).map((s) => [lower(s.name), s]));
  if (incoming.skills && updates.size !== incoming.skills.length)
    throw Error("BOT_IMPORT_DUPLICATE");
  for (const key of new Set([...original.keys(), ...updates.keys()])) {
    const old = original.get(key),
      skill = updates.get(key);
    const before = old?.instructions ?? "",
      after = skill?.instructions ?? "";
    rows.push({
      id: "skill:" + key,
      field: "skill",
      label: old?.name ?? skill?.name ?? key,
      before,
      after,
      kind: kind(before, after),
      conflict: Boolean(old && skill && before !== after),
      ...(skill ? { skill } : {}),
    });
  }
  const rules = existing.slice();
  const allNames = new Set([...rules, ...(input.importedRules ?? [])].map((r) => lower(r.name)));
  for (const rule of input.importedRules ?? []) {
    if (rules.some((r) => sameRule(r, rule))) continue;
    const old = rules.find((r) => lower(r.name) === lower(rule.name));
    let name = rule.name;
    // Matching an existing rule never changes its permissions, schedule or destination.
    if (old) {
      let copy = 2;
      do {
        name = rule.name.slice(0, 106) + " (" + copy++ + ")";
      } while (allNames.has(lower(name)));
      allNames.add(lower(name));
    }
    const next = { ...rule, name };
    if (
      old &&
      rules.some(
        (r) =>
          sameRule({ ...r, name: rule.name }, rule) &&
          r.name.startsWith(rule.name.slice(0, 106) + " ("),
      )
    )
      continue;
    rows.push({
      id: "rule:" + rows.length,
      field: "rule",
      label: name,
      before: old ? ruleText(old) : "",
      after: ruleText(next),
      kind: "add",
      conflict: Boolean(old),
      rule: next,
    });
    rules.push(next);
  }
  for (const r of existing)
    rows.push({
      id: "existing:" + rows.length,
      field: "rule",
      label: r.name,
      before: ruleText(r),
      after: ruleText(r),
      kind: "keep",
      conflict: false,
    });
  return rows;
}
export function applyBotUpdate(
  current: TeamBotDraft,
  rows: UpdateRow[],
  chosen: ReadonlySet<string>,
  appendMemory: boolean,
) {
  const draft = { ...current, skills: current.skills.slice() };
  const rules: ImportedRule[] = [];
  for (const row of rows) {
    if (row.kind === "keep" || !chosen.has(row.id)) continue;
    if (row.field === "rule") {
      if (row.rule) rules.push(row.rule);
      continue;
    }
    if (row.field === "skill") {
      const pos = draft.skills.findIndex((s) => lower(s.name) === lower(row.label));
      if (pos !== -1) draft.skills.splice(pos, 1, ...(row.skill ? [row.skill] : []));
      else if (row.skill) draft.skills.push(row.skill);
    } else if (row.field === "memory" && appendMemory && row.before && row.after)
      draft.memory = row.before + "\n\n" + row.after;
    else draft[row.field] = row.after;
  }
  return { draft, rules };
}
