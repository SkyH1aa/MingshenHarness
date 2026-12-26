// Adapted from stablyai/orca@d0ea8932dcc6 (MIT, Lovecast Inc.). See THIRD_PARTY_NOTICES.md.
type AutomationEventSource = string;
type BotMascotId = string;
type BotPackageConnector = "github" | "slack" | "linear" | "google" | "composio";
export const BOT_TEMPLATE_CATEGORIES = [
  "coding",
  "releases",
  "support",
  "planning",
  "ops",
  "personal",
] as const;
export type BotTemplateCategory = (typeof BOT_TEMPLATE_CATEGORIES)[number];

/** Our own small skills, shared across templates; the host writes each into the new bot's home. */
export const BOT_TEMPLATE_SKILLS = [
  "pr-review-checklist",
  "bug-reproduction",
  "ci-failure-triage",
  "release-readiness",
  "release-notes-style",
  "dependency-upgrade",
  "security-checklist",
  "issue-triage",
  "feedback-themes",
  "status-brief",
  "spec-format",
  "incident-timeline",
  "workspace-hygiene",
] as const;
export type BotTemplateSkill = (typeof BOT_TEMPLATE_SKILLS)[number];

/** A schedule made with the bot, turned off. `rrule` is any schedule the scheduler parses (cron here). */
export type BotTemplateSchedule = {
  id: string;
  /** When it runs, as the template page says it ("Mondays at 9 AM"). */
  when: string;
  /** What it posts ("New advisories and major versions"). */
  what: string;
  rrule: string;
  prompt: string;
};

/** An event automation the bot offers in its first chat: it needs a repo or channel only the owner knows. */
export type BotTemplateEvent = {
  id: string;
  /** "When you’re asked to review a pull request: review it and post here". */
  name: string;
  source: AutomationEventSource;
  event: string;
  prompt: string;
};

export type BotTemplate = {
  id: string;
  category: BotTemplateCategory;
  name: string;
  /** One line: what a bot made from it does. */
  line: string;
  /** What it does in its first chat. */
  firstChat: string;
  /** The picture a new bot from it starts with. */
  mascot: BotMascotId;
  watches: string;
  does: string;
  reports: string;
  connectors: readonly BotPackageConnector[];
  schedules: readonly BotTemplateSchedule[];
  events: readonly BotTemplateEvent[];
  skills: readonly BotTemplateSkill[];
  /** What Orca can't do for it yet, in plain words; the bot explains the manual step. */
  needsSetup?: string;
  /** Two lines of what such a bot posts. */
  example: readonly [string, string];
};

/** Connector names as product names; never translated. */

const BOT_TEMPLATES_CODING: readonly BotTemplate[] = [
  {
    id: "pr-review",
    category: "coding",
    name: "Pull request review",
    line: "Reviews pull requests you’re asked to review and lists risky changes.",
    firstChat:
      "Asks which repos to cover, then reviews the open pull requests waiting on your review and posts its findings here, with file and line. It doesn’t comment on GitHub until you say it can.",
    mascot: "B1",
    watches: "Pull requests waiting on your review, in the repos you pick",
    does: "Reviews each one and lists risky changes and missing tests, with file and line.",
    reports: "Here, when a review is requested",
    connectors: ["github"],
    schedules: [],
    events: [
      {
        id: "review-requested",
        name: "When you’re asked to review a pull request: review it and post here",
        source: "github",
        event: "review_requested",
        prompt:
          "A pull request is waiting on my owner’s review. Review it with the pr-review-checklist skill and post the findings here, with file and line. Don’t comment on GitHub unless my owner said I can.",
      },
    ],
    skills: ["pr-review-checklist"],
    example: [
      "#4121: the retry counter is never reset, so a second outage stops retries.",
      "No test covers the new timeout path.",
    ],
  },
  {
    id: "bug-investigation",
    category: "coding",
    name: "Bug investigation",
    line: "Reproduces a reported bug and finds where it starts.",
    firstChat:
      "Give it a bug report or an issue link. It starts an agent in a new workspace that writes down how to reproduce it, then reports the cause. It writes a fix only after you agree.",
    mascot: "H1",
    watches: "Bug reports you hand it, and Linear issues assigned to you",
    does: "Reproduces the bug in a new workspace, finds where it starts, and proposes a fix.",
    reports: "Here, when it has a repro and a cause",
    connectors: ["github", "linear"],
    schedules: [],
    events: [
      {
        id: "linear-assigned",
        name: "When a Linear issue is assigned to you: investigate it",
        source: "linear",
        event: "assigned",
        prompt:
          "A Linear issue was assigned to my owner. If it is a bug, reproduce it with the bug-reproduction skill in a new workspace and report the steps and the cause here. Don’t start a fix until my owner agrees.",
      },
    ],
    skills: ["bug-reproduction"],
    example: [
      "Reproduced ORC-640 on Windows: paste drops the last line when it has no newline.",
      "Cause: the paste end marker goes out before the final chunk. Start a fix?",
    ],
  },
  {
    id: "dependency-updates",
    category: "coding",
    name: "Dependency updates",
    line: "Checks for outdated and vulnerable packages and proposes upgrades.",
    firstChat:
      "Lists outdated and vulnerable packages in a repo you pick, most urgent first. After you agree, an agent opens one pull request per group.",
    mascot: "M1",
    watches: "Packages in the repos you pick",
    does: "Lists advisories and outdated packages, most urgent first; upgrades one group per pull request once agreed.",
    reports: "Here, Mondays at 9 AM",
    connectors: ["github"],
    schedules: [
      {
        id: "weekly-check",
        when: "Mondays at 9 AM",
        what: "New advisories and major versions",
        rrule: "0 9 * * 1",
        prompt:
          "Check the repos my owner picked for new security advisories and new major versions since last week. List them here, most urgent first, grouped the way the dependency-upgrade skill says.",
      },
    ],
    events: [],
    skills: ["dependency-upgrade"],
    example: [
      "1 advisory: http-client 6.19 has a high-severity fix in 6.21.",
      "4 minor upgrades can go in one pull request.",
    ],
  },
  {
    id: "unreviewed-work",
    category: "coding",
    name: "Unreviewed agent work",
    line: "A daily list of finished agent work nobody has looked at yet.",
    firstChat:
      "Lists workspaces whose agent finished with changes you haven’t reviewed or turned into a pull request. Orca already tells you when an agent is waiting on you; this covers what’s done.",
    mascot: "K2",
    watches: "Your Orca workspaces",
    does: "Lists workspaces whose agent finished with changes nobody reviewed or opened a pull request for.",
    reports: "Here, weekdays at 9 AM",
    connectors: [],
    schedules: [
      {
        id: "daily-list",
        when: "Weekdays at 9 AM",
        what: "Finished work waiting for review",
        rrule: "0 9 * * 1-5",
        prompt:
          "List my owner’s workspaces whose agent finished with changes that have no pull request and no review yet, with the size of each diff and when it finished. Judge folder workspaces by activity only.",
      },
    ],
    events: [],
    skills: [],
    example: [
      "mobile-pairing finished yesterday with a 340-line diff, no pull request.",
      "2 more finished this week.",
    ],
  },
  {
    id: "workspace-cleanup",
    category: "coding",
    name: "Workspace cleanup",
    line: "Finds finished or abandoned workspaces and offers to remove them.",
    firstChat:
      "Lists workspaces whose pull request merged or that haven’t changed in two weeks, with any uncommitted changes. It removes only the ones you pick.",
    mascot: "J1",
    watches: "Your Orca workspaces and their pull requests",
    does: "Lists workspaces that are done or abandoned, with uncommitted changes; removes only the ones you pick.",
    reports: "Here, Fridays at 4 PM",
    connectors: ["github"],
    schedules: [
      {
        id: "weekly-list",
        when: "Fridays at 4 PM",
        what: "Workspaces ready to remove",
        rrule: "0 16 * * 5",
        prompt:
          "List my owner’s workspaces that look done or abandoned, using the workspace-hygiene skill, with anything uncommitted or unpushed. Remove nothing until my owner picks.",
      },
    ],
    events: [],
    skills: ["workspace-hygiene"],
    example: [
      "6 workspaces are done: their pull requests merged this week.",
      "2 folders haven’t changed since Oct 20.",
    ],
  },
  {
    id: "security-check",
    category: "coding",
    name: "Security check",
    line: "Looks at merged changes for leaked secrets and risky code.",
    firstChat:
      "Reviews last week’s merged pull requests in a repo you pick and lists anything that needs a second look, with file and line.",
    mascot: "N1",
    watches: "Merged pull requests in the repos you pick",
    does: "Checks them for leaked secrets, injection, missing auth and unsafe defaults.",
    reports: "Here, Mondays at 9 AM and when a pull request merges",
    connectors: ["github"],
    schedules: [
      {
        id: "weekly-review",
        when: "Mondays at 9 AM",
        what: "The week’s merged changes",
        rrule: "0 9 * * 1",
        prompt:
          "Review last week’s merged pull requests in the repos my owner picked with the security-checklist skill. List anything that needs a second look, with file and line, or say nothing was found.",
      },
    ],
    events: [
      {
        id: "pr-merged",
        name: "When a pull request merges: check it",
        source: "github",
        event: "pr_merged",
        prompt:
          "A pull request merged. Check it with the security-checklist skill and post anything that needs a second look here, with file and line. Stay quiet if nothing does.",
      },
    ],
    skills: ["security-checklist"],
    example: [
      "#4133 logs the full request headers, including the auth token.",
      "Nothing else this week.",
    ],
  },
];

const BOT_TEMPLATES_RELEASES: readonly BotTemplate[] = [
  {
    id: "release",
    category: "releases",
    name: "Release readiness",
    line: "Tracks what’s blocking the next release.",
    firstChat:
      "Keeps a short readiness list: failing checks, pull requests waiting for review, open blockers.",
    mascot: "D1",
    watches: "Pull requests, checks and workspaces",
    does: "Keeps a short readiness list: failing checks, pull requests waiting for review, open blockers.",
    reports: "Here, weekday mornings",
    connectors: ["github"],
    schedules: [
      {
        id: "readiness-list",
        when: "Weekdays at 9 AM",
        what: "Readiness list",
        rrule: "0 9 * * 1-5",
        prompt:
          "Update the release readiness list with the release-readiness skill: failing checks, pull requests waiting for review, open blockers. Lead with blocked or ready.",
      },
    ],
    events: [],
    skills: ["release-readiness"],
    example: [
      "1.5 is blocked by one failing check: typecheck on #4121.",
      "Two pull requests still need a review: #4108, #4130.",
    ],
  },
  {
    id: "release-notes",
    category: "releases",
    name: "Release notes",
    line: "Drafts the next release’s notes from merged pull requests.",
    firstChat:
      "Finds the last release tag and drafts notes in three groups: new, fixed, changed. You edit them here.",
    mascot: "E1",
    watches: "Pull requests merged since the last release",
    does: "Drafts release notes for users in three groups: new, fixed, changed.",
    reports: "Here, when you ask",
    connectors: ["github"],
    schedules: [],
    events: [],
    skills: ["release-notes-style"],
    example: [
      "Draft for 1.5: 4 new, 9 fixed, 2 changed.",
      "Biggest change: bots can share skills.",
    ],
  },
  {
    id: "ci-failures",
    category: "releases",
    name: "CI failures",
    line: "Explains failed checks and keeps a list of flaky ones.",
    firstChat:
      "Reads the last two weeks of check runs and lists the flaky ones, then explains each failing check on your open pull requests. It starts a fix only after you agree.",
    mascot: "G1",
    watches: "Check runs in the repos you pick",
    does: "Tells flaky checks from real failures, explains each failure, and keeps a list of flaky checks.",
    reports: "Here, Mondays at 9 AM and when a check fails",
    connectors: ["github"],
    schedules: [
      {
        id: "flaky-list",
        when: "Mondays at 9 AM",
        what: "Flaky checks",
        rrule: "0 9 * * 1",
        prompt:
          "Read the last week of check runs in the repos my owner picked and update the list of flaky checks with the ci-failure-triage skill, worst first.",
      },
    ],
    events: [
      {
        id: "check-failed",
        name: "When a check fails: say whether it’s flaky or real",
        source: "github",
        event: "ci_failed",
        prompt:
          "A check failed. If it isn’t on a branch my owner cares about, stop without posting. Otherwise sort it with the ci-failure-triage skill and post whether it is real, flaky or infrastructure, with the cause.",
      },
    ],
    skills: ["ci-failure-triage"],
    needsSetup:
      "GitHub can’t filter failures by branch yet, so the bot looks at every failure in the repo and skips the ones that don’t matter. Each one costs a turn.",
    example: [
      "#4130 typecheck: a renamed export, two call sites missed. Fix is one commit.",
      "Flakiest this week: terminal-resize test, 4 of 30 runs.",
    ],
  },
  {
    id: "deploy-watch",
    category: "releases",
    name: "Deploy watch",
    line: "Posts what changed in each deploy and flags failed ones.",
    firstChat:
      "Gives you an automation address for your deploy tool to call, then summarizes each deploy from the pull requests it shipped.",
    mascot: "I1",
    watches: "Calls from your deploy tool",
    does: "Summarizes each deploy from the pull requests it shipped, and flags failed ones.",
    reports: "Here, after each deploy",
    connectors: ["github"],
    schedules: [],
    events: [
      {
        id: "deploy-called",
        name: "When your deploy tool calls: summarize the deploy",
        source: "webhook",
        event: "call",
        prompt:
          "The deploy tool called. Read what it sent, find the pull requests this deploy shipped, and post a short summary here. Lead with a failure if it failed.",
      },
    ],
    skills: [],
    needsSetup:
      "No deploy-tool connector: you add the automation’s address to your deploy tool by hand.",
    example: [
      "Production deploy 14:02: 5 pull requests, including the relay retry fix.",
      "Staging deploy failed at migrate: column already exists.",
    ],
  },
];

const BOT_TEMPLATES_SUPPORT: readonly BotTemplate[] = [
  {
    id: "support",
    category: "support",
    name: "Support triage",
    line: "Keeps a list of questions nobody has answered.",
    firstChat:
      "Lists unanswered questions in the Slack channels you pick, with links, and notes which already have an issue.",
    mascot: "A1",
    watches: "Slack channels you pick",
    does: "Lists unanswered questions with links, and notes which already have a Linear issue.",
    reports: "Here, every 2 hours on weekdays",
    connectors: ["slack", "linear"],
    schedules: [
      {
        id: "unanswered",
        when: "Weekdays, every 2 hours from 9 AM to 5 PM",
        what: "Unanswered questions",
        rrule: "0 9-17/2 * * 1-5",
        prompt:
          "List new questions nobody has answered in the Slack channels my owner picked, oldest first, with links. Note which already have an issue.",
      },
    ],
    events: [],
    skills: ["issue-triage"],
    example: [
      "3 new questions in #help since 11 AM. Oldest: SSH remote keeps disconnecting, 2 hours.",
      "“Can I export a bot?” already has SUP-212.",
    ],
  },
  {
    id: "feedback",
    category: "support",
    name: "Feedback digest",
    line: "Turns feedback into a weekly list of themes.",
    firstChat:
      "Groups the last month of feedback in the channels you pick into themes, with counts and quotes.",
    mascot: "F1",
    watches: "Slack feedback channels",
    does: "Groups feedback into themes with quotes and counts, and links existing Linear issues.",
    reports: "Here, Mondays at 9 AM",
    connectors: ["slack", "linear"],
    schedules: [
      {
        id: "weekly-themes",
        when: "Mondays at 9 AM",
        what: "Themes of the week",
        rrule: "0 9 * * 1",
        prompt:
          "Group last week’s feedback in the channels my owner picked into themes with the feedback-themes skill, biggest first.",
      },
    ],
    events: [],
    skills: ["feedback-themes"],
    example: [
      "Top theme: pasting in the Windows terminal, 7 people, linked ORC-640.",
      "New this week: 3 people asked to export a bot.",
    ],
  },
  {
    id: "bug-intake",
    category: "support",
    name: "Bug report intake",
    line: "Turns bug reports in Slack into tracked issues with repro steps.",
    firstChat:
      "Reads the channel you pick and drafts an issue for each new bug report. It files them only after you approve.",
    mascot: "Q1",
    watches: "The Slack channel where bugs are reported",
    does: "Drafts a Linear issue with repro steps for each bug report; files it once approved.",
    reports: "Here, when a bug is reported",
    connectors: ["slack", "linear"],
    schedules: [],
    events: [
      {
        id: "bug-posted",
        name: "When someone posts in your bugs channel: draft an issue",
        source: "slack",
        event: "message",
        prompt:
          "Someone posted in the bugs channel. If it reports a bug, draft an issue with the issue-triage skill: title, steps, expected and actual result, and any likely duplicate. Post the draft here; file it only after my owner approves.",
      },
    ],
    skills: ["issue-triage"],
    example: [
      "Drafted: “Terminal freezes after sleep on macOS 27”, steps from the thread.",
      "Possible duplicate of ORC-702.",
    ],
  },
  {
    id: "issue-triage",
    category: "support",
    name: "GitHub issue triage",
    line: "Labels new issues, finds duplicates and asks for missing details.",
    firstChat:
      "Goes through the last week of new issues in a repo you pick and proposes labels and duplicates here.",
    mascot: "R3",
    watches: "New issues in the repos you pick",
    does: "Proposes labels and duplicates, and lists missing details, for each new issue.",
    reports: "Here, when an issue is opened",
    connectors: ["github"],
    schedules: [],
    events: [
      {
        id: "issue-opened",
        name: "When an issue is opened: propose labels and duplicates",
        source: "github",
        event: "issue_opened",
        prompt:
          "An issue was opened. Triage it with the issue-triage skill and post the proposed labels, likely duplicate and missing details here. Change nothing on GitHub unless my owner said I can.",
      },
    ],
    skills: ["issue-triage"],
    example: [
      "#2210: bug, windows, duplicate of #2188.",
      "#2214 has no version or steps. Ask for them?",
    ],
  },
];

const BOT_TEMPLATES_PLANNING: readonly BotTemplate[] = [
  {
    id: "briefing",
    category: "planning",
    name: "Project briefing",
    line: "A weekly brief on the projects you pick.",
    firstChat:
      "Writes what changed, what’s blocked and what needs a decision for the projects you pick.",
    mascot: "G1",
    watches: "Linear projects and GitHub repos",
    does: "Writes what changed, what’s blocked and what needs a decision.",
    reports: "Here, Fridays at 3 PM",
    connectors: ["github", "linear"],
    schedules: [
      {
        id: "weekly-brief",
        when: "Fridays at 3 PM",
        what: "The brief",
        rrule: "0 15 * * 5",
        prompt:
          "Write this week’s brief on the projects my owner picked with the status-brief skill: changed, blocked, needs a decision.",
      },
    ],
    events: [],
    skills: ["status-brief"],
    example: [
      "Mobile v2: 6 issues closed, 2 waiting on design.",
      "Needs a decision: ORC-902, push permission copy.",
    ],
  },
  {
    id: "docs-upkeep",
    category: "planning",
    name: "Docs upkeep",
    line: "Flags docs that no longer match merged code.",
    firstChat:
      "Reads last week’s merged pull requests and lists docs pages that now say something wrong.",
    mascot: "L2",
    watches: "Merged pull requests and the docs in the repos you pick",
    does: "Lists docs pages that no longer match what merged, with the line that is now wrong.",
    reports: "Here, Wednesdays at 10 AM",
    connectors: ["github"],
    schedules: [
      {
        id: "weekly-docs",
        when: "Wednesdays at 10 AM",
        what: "Docs to update",
        rrule: "0 10 * * 3",
        prompt:
          "Read last week’s merged pull requests in the repos my owner picked and list docs pages that now say something wrong, with the page, the line and what changed.",
      },
    ],
    events: [],
    skills: [],
    example: [
      "docs/remote.md still says SSH needs a restart; #4108 removed that.",
      "1 more page mentions the old setting name.",
    ],
  },
  {
    id: "spec-drafts",
    category: "planning",
    name: "Spec drafting",
    line: "Turns a discussion into a short spec you can share.",
    firstChat:
      "Give it a Slack thread or a doc. It drafts a one-page spec and asks about anything left open.",
    mascot: "T1",
    watches: "Slack threads and docs you hand it",
    does: "Drafts a one-page spec: problem, decision, scope, open questions.",
    reports: "Here, when you ask",
    connectors: ["slack", "google"],
    schedules: [],
    events: [],
    skills: ["spec-format"],
    example: [
      "Draft: “Bot sharing v2”. 3 decisions, 2 open questions.",
      "Saved to your Drive as a doc.",
    ],
  },
  {
    id: "backlog-cleanup",
    category: "planning",
    name: "Backlog cleanup",
    line: "Finds stale, duplicate and unowned issues.",
    firstChat:
      "Lists issues untouched for 60 days, likely duplicates and issues with no owner, for a team you pick.",
    mascot: "P3",
    watches: "Linear issues for the team you pick",
    does: "Lists stale issues, likely duplicates and issues with no owner.",
    reports: "Here, on the 1st of each month",
    connectors: ["linear"],
    schedules: [
      {
        id: "monthly-list",
        when: "1st of each month at 9 AM",
        what: "Cleanup list",
        rrule: "0 9 1 * *",
        prompt:
          "List the team’s Linear issues untouched for 60 days, likely duplicates (using the issue-triage skill) and issues with no owner. Change nothing until my owner says so.",
      },
    ],
    events: [],
    skills: ["issue-triage"],
    example: ["14 issues untouched since August.", "ORC-511 and ORC-688 look like the same bug."],
  },
];

const BOT_TEMPLATES_OPS: readonly BotTemplate[] = [
  {
    id: "incident-notes",
    category: "ops",
    name: "Incident notes",
    line: "Keeps a timeline in an incident channel and drafts the write-up.",
    firstChat:
      "Follows the incident channel you pick and its threads, keeps a timestamped timeline, and drafts a blameless write-up when it’s over.",
    mascot: "H2",
    watches: "The incident channel you pick, and its threads",
    does: "Keeps a timestamped timeline, then drafts a blameless write-up.",
    reports: "Here, during and after an incident",
    connectors: ["slack"],
    schedules: [],
    events: [
      {
        id: "incident-posted",
        name: "When someone posts in an incident channel: add it to the timeline",
        source: "slack",
        event: "message",
        prompt:
          "Someone posted in the incident channel. Add what matters to the timeline with the incident-timeline skill, and read the thread it starts too. Post only when the timeline changes.",
      },
    ],
    skills: ["incident-timeline"],
    example: [
      "14:02 alert fired; 14:09 rollback started; 14:21 errors back to normal.",
      "Write-up draft ready.",
    ],
  },
  {
    id: "oncall-handoff",
    category: "ops",
    name: "On-call handoff",
    line: "A weekly summary of alerts, incidents and open follow-ups.",
    firstChat:
      "Reads your alert channel and incident issues from the past week and writes the handoff.",
    mascot: "B1",
    watches: "Your alert channel and incident issues",
    does: "Summarizes the week’s alerts and incidents, and lists open follow-ups.",
    reports: "Here, Fridays at 4 PM",
    connectors: ["slack", "linear"],
    schedules: [
      {
        id: "weekly-handoff",
        when: "Fridays at 4 PM",
        what: "Handoff",
        rrule: "0 16 * * 5",
        prompt:
          "Write the on-call handoff for the past week: alerts by count, incidents with a one-line summary each, and open follow-ups with owners.",
      },
    ],
    events: [],
    skills: ["incident-timeline"],
    needsSetup: "No paging-tool connector: it reads alerts only where they’re posted in Slack.",
    example: [
      "12 alerts, 2 incidents. Disk alert on cell-3 fired 5 times.",
      "3 follow-ups still open.",
    ],
  },
];

const BOT_TEMPLATES_PERSONAL: readonly BotTemplate[] = [
  {
    id: "followup",
    category: "personal",
    name: "Replies you owe",
    line: "Reminds you of replies you still owe.",
    firstChat:
      "Finds questions to you with no reply, and things you said you’d do, in Slack threads and issue comments.",
    mascot: "E1",
    watches: "Slack threads and Linear comments",
    does: "Finds questions to you with no reply, and things you said you’d do.",
    reports: "Here, daily at 4 PM",
    connectors: ["slack", "linear"],
    schedules: [
      {
        id: "daily-owed",
        when: "Daily at 4 PM",
        what: "What you still owe",
        rrule: "0 16 * * *",
        prompt:
          "Find questions to my owner with no reply, and things my owner said they’d do, in Slack threads and Linear comments. Oldest first, with links.",
      },
    ],
    events: [],
    skills: [],
    example: [
      "You told a teammate “I’ll check tomorrow” in #design, 2 days ago.",
      "ORC-881 has a question for you from yesterday.",
    ],
  },
  {
    id: "standup",
    category: "personal",
    name: "Daily standup notes",
    line: "What you and your agents did yesterday, and what’s next.",
    firstChat:
      "Writes yesterday’s notes from your workspaces, merged pull requests and moved issues. You copy them where your team reads them.",
    mascot: "O1",
    watches: "Your workspaces, pull requests and issues",
    does: "Writes yesterday’s notes and today’s plan.",
    reports: "Here, weekdays at 9 AM",
    connectors: ["github", "linear"],
    schedules: [
      {
        id: "daily-notes",
        when: "Weekdays at 9 AM",
        what: "Standup notes",
        rrule: "0 9 * * 1-5",
        prompt:
          "Write my owner’s standup notes with the status-brief skill: what they and their agents did yesterday (workspaces, merged pull requests, moved issues) and what is next.",
      },
    ],
    events: [],
    skills: ["status-brief"],
    example: [
      "Yesterday: merged #4121, relay retry. Agents finished 2 workspaces.",
      "Today: ORC-702, review #4130.",
    ],
  },
  {
    id: "email-digest",
    category: "personal",
    name: "Email digest",
    line: "Twice a day, the emails that need a reply from you.",
    firstChat:
      "Reads today’s inbox and lists emails that need your reply, newest first. It never sends email.",
    mascot: "I1",
    watches: "Your inbox",
    does: "Lists emails that need a reply from you, newest first. Never sends email.",
    reports: "Here, weekdays at 9 AM and 2 PM",
    connectors: ["google"],
    schedules: [
      {
        id: "morning",
        when: "Weekdays at 9 AM",
        what: "Emails that need you",
        rrule: "0 9 * * 1-5",
        prompt:
          "List emails since yesterday afternoon that need a reply from my owner, newest first, one line each. Skip newsletters and notifications. Never send email.",
      },
      {
        id: "afternoon",
        when: "Weekdays at 2 PM",
        what: "Emails that need you",
        rrule: "0 14 * * 1-5",
        prompt:
          "List emails since this morning that need a reply from my owner, newest first, one line each. Skip newsletters and notifications. Never send email.",
      },
    ],
    events: [],
    skills: [],
    example: [
      "2 need a reply: the security review date, and an invoice question.",
      "14 newsletters skipped.",
    ],
  },
  {
    id: "meeting-prep",
    category: "personal",
    name: "Meeting prep",
    line: "Before each meeting, the issues, pull requests and docs it’s about.",
    firstChat: "Looks at today’s calendar and writes a short prep note for each meeting.",
    mascot: "S2",
    watches: "Your calendar",
    does: "Before each meeting, lists the issues, pull requests and docs it is about.",
    reports: "Here, before each meeting",
    connectors: ["google", "github", "linear"],
    schedules: [],
    events: [
      {
        id: "meeting-soon",
        name: "15 minutes before a meeting: prep note",
        source: "calendar",
        event: "starting_soon",
        prompt:
          "A meeting starts in 15 minutes. Write a short prep note: who is in it, and the issues, pull requests and docs it is about, with links.",
      },
    ],
    skills: [],
    example: [
      "Mobile sync at 11: ORC-902 needs a decision; #4130 is waiting on you.",
      "Doc: “Push permission copy”.",
    ],
  },
];
export const BOT_TEMPLATES: readonly BotTemplate[] = [
  ...BOT_TEMPLATES_CODING,
  ...BOT_TEMPLATES_RELEASES,
  ...BOT_TEMPLATES_SUPPORT,
  ...BOT_TEMPLATES_PLANNING,
  ...BOT_TEMPLATES_OPS,
  ...BOT_TEMPLATES_PERSONAL,
];

export function botTemplate(id: string | undefined): BotTemplate | null {
  return BOT_TEMPLATES.find((entry) => entry.id === id) ?? null;
}
