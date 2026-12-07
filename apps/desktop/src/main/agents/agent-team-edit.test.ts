import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentTeamSaveInput } from "../../shared/agent-team";
import { openDatabase } from "../storage/database";
import { Repository } from "../storage/repository";
import { AgentTeamService } from "./agent-team-service";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});

function fixture() {
  const database = openDatabase(":memory:");
  cleanup.push(() => database.close());
  const repository = new Repository(database);
  const teams = new AgentTeamService(repository);
  const created = teams.save({
    name: "Review",
    description: "",
    rules: "Return findings",
    members: [{ agentProfileId: "explore", role: "Reader", rules: "Inspect docs" }],
  });
  const draft: AgentTeamSaveInput = { ...created, expectedRevision: created.revision };
  return { repository, teams, created, draft };
}

describe("shared team edits", () => {
  it("keeps the same revision when selecting an unchanged definition", () => {
    const { repository, teams, created, draft } = fixture();
    const writes = vi.spyOn(repository, "setSetting");
    expect(teams.save({ ...draft, name: " Review " })).toEqual(created);
    expect(writes).not.toHaveBeenCalled();
  });

  it("refuses a stale editor without overwriting the newer member rules", () => {
    const { teams, created, draft } = fixture();
    const updated = teams.save({
      ...draft,
      members: draft.members.map((m) => ({ ...m, rules: "Check release notes" })),
    });
    expect(updated.revision).toBe(created.revision + 1);
    expect(() => teams.save({ ...draft, name: "Stale title" })).toThrow(
      /AGENT_TEAM_REVISION_CONFLICT/,
    );
    expect(teams.list()).toEqual([updated]);
  });
});
