import { describe, expect, it } from "vitest";
import { applyBotUpdate, planBotUpdate } from "./bot-update";
import type { ImportedRule } from "./bot-work";
import { newTeamBot } from "./team-bot";

const saved = {
  ...newTeamBot("owner"),
  name: "Mina",
  soul: "Original",
  memory: "Local fact",
  skills: [
    { name: "check", instructions: "local version" },
    { name: "mine", instructions: "keep" },
  ],
  mcpServerIds: ["local-only"],
};
const current = { ...saved, soul: "Edited in the draft" };
const incoming = {
  imported: {
    name: "Ada",
    soul: "Incoming",
    memory: "New fact",
    agentProfileId: "not-allowed",
    mcpServerIds: [],
    skills: [
      { name: "CHECK", instructions: "remote version" },
      { name: "new", instructions: "new skill" },
    ],
  },
};
const schedule: ImportedRule = {
  name: "Daily",
  source: "schedule",
  schedule: "0 9 * * *",
  timezone: "UTC",
  event: "",
  prompt: "Old",
  filters: "",
};
describe("Bot profile update preview", () => {
  it("preserves the actual name when an input has no usable name", () => {
    const rows = planBotUpdate(current, saved, { imported: { name: "  ", soul: "Changed" } }, []);
    expect(rows.find((row) => row.id === "name")).toMatchObject({
      kind: "keep",
      after: current.name,
    });
    expect(applyBotUpdate(current, rows, new Set(["name", "soul"]), false).draft).toEqual({
      ...current,
      soul: "Changed",
    });
  });
  it("distinguishes conflicts, additions, edits, omissions and removals without writing the draft", () => {
    const copy = structuredClone(current);
    const rows = planBotUpdate(current, saved, incoming, []);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "name", kind: "change", conflict: false }),
        expect.objectContaining({ id: "avatar", kind: "keep" }),
        expect.objectContaining({ id: "soul", kind: "change", conflict: true }),
        expect.objectContaining({ id: "skill:mine", kind: "remove" }),
        expect.objectContaining({ id: "skill:check", kind: "change", conflict: true }),
        expect.objectContaining({ id: "skill:new", kind: "add" }),
      ]),
    );
    expect(applyBotUpdate(current, rows, new Set(), true).draft).toEqual(current);
    const result = applyBotUpdate(
      current,
      rows,
      new Set(["name", "skill:mine", "skill:new", "memory"]),
      true,
    );
    expect(result.draft).toEqual({
      ...current,
      name: "Ada",
      memory: "Local fact\n\nNew fact",
      skills: [current.skills[0], incoming.imported.skills[1]],
    });
    expect(current).toEqual(copy);
  });
  it("keeps unmentioned fields and rules, offers inactive copies and distinguishes explicit empty text", () => {
    const input = {
      imported: { soul: "" },
      importedRules: [schedule, { ...schedule, prompt: "New" }],
    };
    const rows = planBotUpdate(current, saved, input, [schedule]);
    expect(rows.find((row) => row.id === "soul")?.kind).toBe("remove");
    expect(rows.find((row) => row.id === "skill:mine")?.kind).toBe("keep");
    const copy = rows.find((row) => row.rule);
    expect(copy).toMatchObject({ kind: "add", conflict: true, label: "Daily (2)" });
    const result = applyBotUpdate(current, rows, new Set([copy?.id ?? ""]), true);
    expect(result.draft).toEqual(current);
    expect(result.rules).toEqual([{ ...schedule, name: "Daily (2)", prompt: "New" }]);
    expect(
      planBotUpdate(current, saved, input, [schedule, ...result.rules]).some((row) => row.rule),
    ).toBe(false);
  });
  it("never treats an ambiguous skill list as a deletion plan", () => {
    expect(() =>
      planBotUpdate(
        current,
        saved,
        {
          imported: {
            skills: [
              { name: "a", instructions: "1" },
              { name: "A", instructions: "2" },
            ],
          },
        },
        [],
      ),
    ).toThrow("DUPLICATE");
  });
});
