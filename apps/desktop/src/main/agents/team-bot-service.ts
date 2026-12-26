import type { ChatStreamEvent, SessionView } from "../../shared/domain";
import { isTextModel } from "../../shared/model-capabilities";
import {
  addBotMemoryFact,
  botMemoryDate,
  tagBotMemoryChanges,
} from "../../shared/team-bots/bot-memory-lines";
import { sameRule } from "../../shared/team-bots/bot-update";
import type { BotItem } from "../../shared/team-bots/bot-work";
import { type BotCommand, type BotResponse, botItemGroup } from "../../shared/team-bots/bot-work";
import { newTeamBot } from "../../shared/team-bots/team-bot";
import type { ChatService } from "../chat/chat-service";
import { recordRuntimeError } from "../diagnostics/runtime-log";
import type { RuntimeService } from "../runtime/runtime-service";
import type { Repository } from "../storage/repository";
import { TeamBotAutomations } from "./team-bot-automations";
import { TeamBotConnections } from "./team-bot-connections";
import { TeamBotGroups } from "./team-bot-groups";
import { botEvent } from "./team-bot-items";
import type { BotNetwork } from "./team-bot-network";
import { importBotPackage, importedRules } from "./team-bot-package";
import { exportBotPackage } from "./team-bot-package-export";
import { TeamBotPairing } from "./team-bot-pairing";
import { prepareBotPicture } from "./team-bot-picture";
import { TeamBotRuns } from "./team-bot-runs";
import type { TeamBotStore } from "./team-bot-store";
import { exportBotText, importBotFolder, importBotText } from "./team-bot-transfer";

export class TeamBotService {
  readonly runs: TeamBotRuns;
  readonly automations: TeamBotAutomations;
  readonly groups: TeamBotGroups;
  readonly connections?: TeamBotConnections;
  readonly pairing?: TeamBotPairing;
  private timer: ReturnType<typeof setInterval> | null = null;
  private scanning: Promise<void> | null = null;
  constructor(
    private readonly repository: Repository,
    private readonly bots: TeamBotStore,
    runtime: Pick<RuntimeService, "getRun" | "findAcceptedRunId" | "listRunsPage">,
    chat: Pick<ChatService, "send" | "steerRun" | "stopRequest" | "stopRun" | "isSessionBusy">,
    private readonly emit: (event: ChatStreamEvent) => void,
    network?: BotNetwork,
  ) {
    this.runs = new TeamBotRuns(repository, bots, runtime, chat, emit);
    if (network) this.pairing = new TeamBotPairing(repository, bots, this.runs, network);
    this.groups = new TeamBotGroups(repository, bots, this.runs, this.pairing);
    this.automations = new TeamBotAutomations(repository, bots, this.runs, this.groups);
    if (network) {
      this.connections = new TeamBotConnections(repository, bots, this.automations, network);
    }
  }
  start() {
    if (this.timer) return;
    const tick = () => {
      if (this.scanning) return;
      this.scanning = Promise.resolve()
        .then(async () => {
          this.runs.reconcile();
          this.groups.tick();
          this.connections?.tick();
          await this.automations.tick();
        })
        .catch((error) => recordRuntimeError("bot.automation", error))
        .finally(() => {
          this.scanning = null;
        });
    };
    this.timer = setInterval(tick, 15_000);
    this.timer.unref();
    tick();
  }
  async dispose() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.connections?.dispose();
    this.groups.dispose();
    this.pairing?.dispose();
    await this.scanning;
  }
  private review(session: SessionView, item: BotItem, id: string, accept: boolean): BotResponse {
    const suggestion = item.suggestions.find((entry) => entry.id === id);
    if (
      !suggestion ||
      item.closed ||
      item.origin ||
      item.runId ||
      suggestion.botId !== item.botId ||
      typeof accept !== "boolean"
    )
      throw new Error("BOT_SUGGESTION_UNAVAILABLE");
    return this.repository.runInSavepoint(() => {
      const result: BotResponse = {};
      const proposal = suggestion.proposal;
      let label = proposal.kind as string;
      if (accept) {
        const bot = this.bots.get(session, suggestion.botId);
        if (bot.paused || bot.revision !== suggestion.revision)
          throw new Error("BOT_CONFLICT: Configuration changed. Reconsider the suggestion.");
        if (proposal.kind === "memory") {
          const added = addBotMemoryFact(bot.memory, proposal.fact, botMemoryDate(new Date()));
          const memory = tagBotMemoryChanges(bot.memory, added, "#" + item.number);
          result.bot = this.bots.save(session, {
            id: bot.id,
            expectedRevision: bot.revision,
            draft: { ...bot, memory },
          });
          this.connections?.invalidate(bot.id);
          this.pairing?.invalidate(bot.id);
          for (const other of item.suggestions)
            if (other.revision === bot.revision) other.revision = result.bot.revision;
          result.history = this.bots.history(session, bot.id);
        } else if (proposal.kind === "bot") {
          const newBot = this.bots.save(session, {
            draft: {
              ...newTeamBot(bot.agentProfileId),
              name: proposal.name,
              soul: proposal.soul,
              paused: true,
            },
          });
          label = newBot.name;
        } else if (proposal.kind === "task") {
          const assignee = proposal.assignee
            ? this.bots.list(session).find((row) => row.name === proposal.assignee)
            : bot;
          if (!assignee || assignee.paused) throw new Error("BOT_PROFILE_UNAVAILABLE");
          const task = this.runs.items.create(
            session,
            assignee.id,
            "task",
            proposal.title,
            proposal.ask,
          );
          if (proposal.link)
            this.runs.items.edit(session, task, { action: "link", text: proposal.link });
          label = "#" + task.number + " " + task.title;
        } else {
          this.automations.save(session, {
            name: proposal.name,
            botId: bot.id,
            prompt: proposal.prompt,
            schedule: proposal.schedule,
            enabled: false,
            source: "schedule",
            timezone: "",
            event: "",
            workspace: "",
            owner: "",
            members: [],
          });
          label = proposal.name;
        }
        result.bots = this.bots.list(session);
      }
      item.suggestions = item.suggestions.filter((entry) => entry.id !== id);
      if (!item.suggestions.length && !item.question && !item.doneMeans) item.status = "done";
      botEvent(item, "status", (accept ? "Accepted " : "Dismissed ") + label);
      result.item = this.runs.items.write(session, item);
      return result;
    });
  }
  async command(sessionId: string, action: BotCommand): Promise<BotResponse> {
    const session = this.bots.session(sessionId);
    if (this.bots.seat(session))
      throw new Error("BOT_HOME_REQUIRED: Open the original workspace conversation.");
    const board = this.runs.items;
    switch (action.kind) {
      case "guide":
        return { guide: this.bots.guide(session, action.id, action.change) };
      case "pair":
        if (!this.pairing) throw new Error("BOT_NETWORK_UNAVAILABLE");
        return { pairing: await this.pairing.command(session, action.action) };
      case "connection":
        if (!this.connections) throw new Error("BOT_NETWORK_UNAVAILABLE");
        return { connection: await this.connections.command(session, action.action) };
      case "group":
        return { groupResult: this.groups.command(session, action.action) };
      case "import":
        return { imported: importBotText(action.files) };
      case "importFolder":
        return importBotFolder(action.files);
      case "importPackage":
        return importBotPackage(action.archive);
      case "exportPackage": {
        const bot = this.bots.get(session, action.id);
        if (bot.revision !== action.revision) throw new Error("BOT_CONFLICT");
        return {
          packagePreview: await exportBotPackage(
            bot,
            this.automations.list(session, bot.id),
            action.selection,
          ),
        };
      }
      case "export":
        return {
          exported: exportBotText(this.bots.get(session, action.id), action.includeMemory === true),
        };
      case "list":
        return {
          bots: this.bots.list(session),
          servers: this.repository
            .listMcpServers()
            .filter((server) => server.enabled && server.configured)
            .map(({ id, name }) => ({ id, name })),
          models: this.repository.listProviders().flatMap((provider) =>
            provider.models
              .filter((m) => m.enabled && isTextModel(m))
              .map((m) => ({
                id: m.id,
                name: provider.name + " / " + m.displayName,
                efforts: m.reasoningLevels,
              })),
          ),
        };
      case "get":
        return {
          bot: this.bots.get(session, action.id),
          picture: this.bots.picture(session, action.id),
          history: this.bots.history(session, action.id),
        };
      case "move": {
        const result = this.bots.move(
          session,
          action.id,
          action.revision,
          action.targetId,
          action.after,
        );
        this.emit({ type: "queued_prompts_updated", sessionId });
        return result;
      }
      case "save": {
        const picture =
          action.picture === undefined ? undefined : await prepareBotPicture(action.picture);
        if (picture) {
          const live = this.bots.session(sessionId);
          if (
            live.agentMode !== session.agentMode ||
            live.workspacePath !== session.workspacePath ||
            this.bots.seat(live)
          )
            throw new Error("BOT_SCOPE");
        }
        const bot = this.repository.runInSavepoint(() => {
          const saved = this.bots.save(
            session,
            action.input,
            Boolean(action.importedRules?.length),
            picture,
          );
          if (!action.input.id) this.automations.seed(session, saved);
          if (action.importedRules?.length) {
            const existing = this.automations.list(session, saved.id);
            for (const rule of importedRules(action.importedRules)) {
              if (existing.some((r) => sameRule(r, rule))) continue;
              if (existing.some((r) => r.name.toLowerCase() === rule.name.toLowerCase()))
                throw new Error("BOT_TRIGGER_CONFLICT: Reload the import preview.");
              existing.push(
                this.automations.save(session, {
                  ...rule,
                  botId: saved.id,
                  workspace: "",
                  owner: "",
                  members: [],
                  enabled: false,
                }),
              );
            }
          }
          if (action.input.id && saved.revision !== action.input.expectedRevision) {
            this.connections?.invalidate(saved.id);
            this.pairing?.invalidate(saved.id);
          }
          return saved;
        });
        this.emit({ type: "queued_prompts_updated", sessionId });
        return {
          bot,
          picture: this.bots.picture(session, bot.id),
          bots: this.bots.list(session),
          history: this.bots.history(session, bot.id),
        };
      }
      case "delete": {
        if (board.list(session).some((item) => item.botId === action.id && item.runId))
          throw new Error("BOT_BUSY");
        this.repository.runInSavepoint(() => {
          for (const rule of this.automations.list(session, action.id))
            this.automations.remove(session, rule.id, rule.revision);
          this.bots.remove(session, action.id, action.revision);
          this.connections?.invalidate(action.id, true);
          this.pairing?.invalidate(action.id, true);
        });
        this.emit({ type: "queued_prompts_updated", sessionId });
        return { bots: this.bots.list(session) };
      }
      case "items": {
        this.runs.reconcile(undefined, session);
        const offset = action.offset ?? 0;
        if (
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          typeof (action.query ?? "") !== "string" ||
          (action.query?.length ?? 0) > 160
        )
          throw new Error("BOT_PAGE_INVALID");
        const query = action.query?.trim().toLowerCase();
        const stale = new Map(this.bots.list(session).map((bot) => [bot.id, bot.itemsStale ?? 5]));
        if (action.botId && !stale.has(action.botId)) throw new Error("BOT_SCOPE");
        const now = Date.now();
        const rows = board.list(session).filter((item) => {
          if (action.botId && item.botId !== action.botId) return false;
          if (
            query &&
            ![item.title, item.preview, item.originLabel].some((value) =>
              value?.toLowerCase().includes(query),
            ) &&
            String(item.number) !== query.replace(/^#/u, "")
          )
            return false;
          if (!action.filter) return true;
          if (action.filter === "archived") return item.closed;
          if (item.closed) return false;
          if (action.filter === "open") return item.status !== "done" && item.status !== "canceled";
          if (action.filter === "all") return true;
          if (action.filter === "unread") return !item.seen;
          return (
            item.kind === action.filter ||
            (item.status === action.filter && ["done", "canceled"].includes(action.filter)) ||
            botItemGroup(item, stale.get(item.botId ?? "") ?? 5, now) === action.filter
          );
        });
        // Orca bot-item-groups: soonest wake first, otherwise unread and most recently active first.
        const activity = (row: (typeof rows)[number]) =>
          Math.max(
            row.updatedAt,
            row.snoozedUntil && row.snoozedUntil <= now ? row.snoozedUntil : 0,
          );
        rows.sort(
          action.filter === "snoozed"
            ? (a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0) || b.number - a.number
            : (a, b) =>
                Number(a.seen) - Number(b.seen) || activity(b) - activity(a) || b.number - a.number,
        );
        return { items: rows.slice(offset, offset + 50), total: rows.length };
      }
      case "archive":
        return board.archive(session, action.id, action.before);
      case "batch":
        board.batch(session, action.items, action.action, action.value);
        return {};
      case "open": {
        const item = board.read(session, action.id);
        if (item.awaitingPeer) {
          const peer = board.read(session, item.awaitingPeer);
          if (peer.runId && peer.sessionId) this.runs.reconcile(peer.sessionId);
          else this.runs.returnPeerAnswer(session, peer);
        }
        if (item.runId && item.sessionId) this.runs.reconcile(item.sessionId);
        return { item: board.read(session, action.id) };
      }
      case "create": {
        const bot = this.bots.get(session, action.botId);
        if (!["home", "chat", "task"].includes(action.type)) throw new Error("BOT_KIND_INVALID");
        return {
          item: board.create(
            session,
            bot.id,
            action.type,
            action.title,
            action.description,
            action.doneMeans,
          ),
        };
      }
      case "change": {
        const item = board.read(session, action.id);
        if (item.revision !== action.revision)
          throw new Error("BOT_ITEM_CONFLICT: Reload this item.");
        const change = action.change;
        if (item.roomId && !["stop", "seen"].includes(change.action))
          throw new Error("BOT_BOUND_GROUP");
        if (change.action === "consult")
          return { item: await this.runs.consult(session, item, change.botId, change.text) };
        if (change.action === "review") return this.review(session, item, change.id, change.accept);
        if (item.origin && ["send", "ask", "answer", "edit", "assign"].includes(change.action))
          throw new Error("BOT_BOUND_THREAD");
        if (change.action === "stop") return { item: this.runs.stop(session, item) };
        if (change.action === "send")
          return { item: await this.runs.dispatch(session, item, change.text, change.queue) };
        if (change.action === "assign" && change.botId) this.bots.get(session, change.botId);
        const saved = board.edit(session, item, change);
        if (
          saved.botId &&
          !saved.closed &&
          !saved.question &&
          (change.action === "assign" || change.action === "answer")
        ) {
          return {
            item: await this.runs.dispatch(
              session,
              saved,
              change.action === "answer" ? change.text : saved.description || saved.title,
            ),
          };
        }
        return { item: saved };
      }
      case "triggers":
        return { triggers: this.automations.list(session, action.botId) };
      case "triggerSave": {
        this.repository.runInSavepoint(() => {
          this.automations.save(session, action.input, action.id, action.revision);
          if (action.id) this.connections?.invalidateRule(action.id);
        });
        return { triggers: this.automations.list(session, action.input.botId) };
      }
      case "triggerRemove":
        this.repository.runInSavepoint(() => {
          this.automations.remove(session, action.id, action.revision);
          this.connections?.invalidateRule(action.id);
        });
        return {};
      case "triggerRun": {
        const item = await this.automations.run(session, action.id, action.revision);
        return item ? { item } : {};
      }
      default:
        throw new Error("BOT_COMMAND_UNSUPPORTED");
    }
  }
}
