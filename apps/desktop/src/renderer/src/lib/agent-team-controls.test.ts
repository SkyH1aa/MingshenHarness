import { describe, expect, it } from "vitest";
import {
  type AgentTeamView,
  MAX_AGENT_TEAM_DESCRIPTION_CHARS,
  MAX_AGENT_TEAM_MEMBER_ROLE_CHARS,
  MAX_AGENT_TEAM_MEMBER_RULES_CHARS,
  MAX_AGENT_TEAM_MEMBERS,
  MAX_AGENT_TEAM_NAME_CHARS,
  MAX_AGENT_TEAM_RULES_CHARS,
} from "../../../shared/agent-team";
import type { AgentProfileView } from "../../../shared/domain";
import {
  type AgentTeamDraft,
  type AgentTeamDraftIssue,
  agentTeamChoiceIssue,
  agentTeamDraft,
  agentTeamDraftIssue,
  agentTeamSaveInput,
  availableTeamProfiles,
} from "./agent-team-controls";

const profile = (id: string, patch: Partial<AgentProfileView> = {}): AgentProfileView => ({
  id,
  name: id,
  description: "",
  role: "subagent",
  instructions: "",
  modelId: null,
  readOnly: false,
  builtin: false,
  enabled: true,
  hidden: false,
  sourcePath: null,
  permissions: {},
  toolAllowlist: [],
  temperature: null,
  topP: null,
  maxSteps: null,
  color: null,
  createdAt: "2026-12-04T00:00:00Z",
  updatedAt: "2026-12-04T00:00:00Z",
  ...patch,
});

const profiles = [
  profile("primary", { role: "primary" }),
  profile("reader", { readOnly: true, role: "plan" }),
  profile("worker", { applicableModes: ["work"] }),
  profile("disabled", { enabled: false }),
];
const member = { id: "member-1", agentProfileId: "reader", role: "Research", rules: "Read only" };
const draft = (patch: Partial<AgentTeamDraft> = {}): AgentTeamDraft => ({
  name: "Research team",
  description: "",
  rules: "Work together",
  members: [{ ...member }],
  ...patch,
});

describe("conversation team configuration", () => {
  it("offers enabled existing Agent and SubAgent profiles compatible with this workspace mode", () => {
    expect(availableTeamProfiles(profiles, "code").map((item) => item.id)).toEqual([
      "primary",
      "reader",
    ]);
    expect(availableTeamProfiles(profiles, "work").map((item) => item.id)).toEqual([
      "primary",
      "reader",
      "worker",
    ]);
    expect(profiles.find((item) => item.id === "reader")?.readOnly).toBe(true);
  });

  it("preserves member identity and expected revision without sharing saved rule objects", () => {
    const saved: AgentTeamView = {
      ...agentTeamSaveInput(draft()),
      id: "team-1",
      members: draft().members,
      revision: 7,
      createdAt: "2026-12-04T00:00:00Z",
      updatedAt: "2026-12-04T01:00:00Z",
    };
    const edited = agentTeamDraft(saved);
    expect(edited.expectedRevision).toBe(7);
    const editedMember = edited.members[0];
    if (!editedMember) throw new Error("Missing member");
    editedMember.rules = "Updated instruction";
    expect(saved.members[0]?.rules).toBe("Read only");
    expect(agentTeamSaveInput(edited)).toMatchObject({
      id: "team-1",
      expectedRevision: 7,
      members: [{ id: "member-1", agentProfileId: "reader", rules: "Updated instruction" }],
    });
    expect(agentTeamSaveInput(agentTeamDraft())).not.toHaveProperty("expectedRevision");
    expect(agentTeamSaveInput(agentTeamDraft())).not.toHaveProperty("id");
  });

  it("normalizes editable text without changing configured member order or profiles", () => {
    expect(
      agentTeamSaveInput(
        draft({
          name: "  Team  ",
          description: "  Summary  ",
          rules: "  Rules\n  ",
          members: [
            { id: "m2", agentProfileId: "primary", role: "  Execute  ", rules: "  Plan first  " },
            { id: "m1", agentProfileId: "reader", role: "  Review  ", rules: "" },
          ],
        }),
      ),
    ).toEqual({
      name: "Team",
      description: "Summary",
      rules: "Rules",
      members: [
        { id: "m2", agentProfileId: "primary", role: "Execute", rules: "Plan first" },
        { id: "m1", agentProfileId: "reader", role: "Review", rules: "" },
      ],
    });
  });

  it.each<[AgentTeamDraftIssue, Partial<AgentTeamDraft>]>([
    ["name", { name: " " }],
    ["name", { name: "x".repeat(MAX_AGENT_TEAM_NAME_CHARS + 1) }],
    ["description", { description: "x".repeat(MAX_AGENT_TEAM_DESCRIPTION_CHARS + 1) }],
    ["rules", { rules: "x".repeat(MAX_AGENT_TEAM_RULES_CHARS + 1) }],
    ["members", { members: [] }],
    [
      "members",
      { members: Array.from({ length: MAX_AGENT_TEAM_MEMBERS + 1 }, () => ({ ...member })) },
    ],
    ["member-role", { members: [{ ...member, role: " " }] }],
    [
      "member-role",
      {
        members: [{ ...member, role: "x".repeat(MAX_AGENT_TEAM_MEMBER_ROLE_CHARS + 1) }],
      },
    ],
    [
      "member-rules",
      {
        members: [{ ...member, rules: "x".repeat(MAX_AGENT_TEAM_MEMBER_RULES_CHARS + 1) }],
      },
    ],
  ])("reports invalid %s before an IPC save", (expected, patch) => {
    expect(agentTeamDraftIssue(draft(patch), profiles, "code")).toBe(expected);
  });

  it("rejects duplicated, removed, disabled and incompatible members instead of dropping them", () => {
    const first = { ...member };
    expect(
      agentTeamDraftIssue(draft({ members: [first, { ...first, id: "m2" }] }), profiles, "code"),
    ).toBe("duplicate-profile");
    for (const agentProfileId of ["removed", "disabled", "worker"])
      expect(
        agentTeamDraftIssue(draft({ members: [{ ...first, agentProfileId }] }), profiles, "code"),
      ).toBe("profile-unavailable");
    expect(agentTeamDraftIssue(draft(), profiles, "code")).toBeNull();
    expect(agentTeamChoiceIssue(undefined, profiles, "code")).toBe("members");
  });
});
