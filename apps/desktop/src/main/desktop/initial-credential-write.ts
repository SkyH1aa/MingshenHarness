import { stat } from "node:fs/promises";
import { join } from "node:path";
import { IPC_CHANNELS } from "../../shared/ipc";
import type { BotCommand } from "../../shared/team-bots/bot-work";
import { settleWithin } from "./bounded-cleanup";

const credentialWrites = new Set<string>([
  IPC_CHANNELS.providerCreate,
  IPC_CHANNELS.providerAddKey,
  IPC_CHANNELS.providerUpdateKey,
  IPC_CHANNELS.localModelsImport,
  IPC_CHANNELS.mcpSave,
  IPC_CHANNELS.mcpOAuthStart,
  IPC_CHANNELS.githubSetToken,
  IPC_CHANNELS.githubDevicePoll,
]);

function savesCredential(channel: string, args: unknown[]): boolean {
  if (channel !== IPC_CHANNELS.teamBot) return credentialWrites.has(channel);
  const command = args[1] as BotCommand | undefined;
  if (command?.kind === "pair") return command.action?.op === "pair";
  return command?.kind === "connection" && ["link", "oauth"].includes(command.action?.op);
}

// On a new Windows profile safeStorage can already encrypt while Chromium still
// has its first Local State write queued. A crash then strands the SQLite entry.
// Observe only file metadata, leaving the OS credential material to Electron.
async function waitForProfile(path: string): Promise<void> {
  let observing = true;
  let ready = false;
  async function observe() {
    while (observing) {
      try {
        const file = await stat(path);
        if (file.isFile() && file.size > 0) {
          ready = true;
          return;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  // Bound even a delayed filesystem operation and let a later save try again.
  await settleWithin([observe()], 15_000);
  observing = false;
  if (!ready) throw new Error("系统凭据存储尚未就绪，请稍后重试保存。");
}

export function initialCredentialWrite(userData: string, platform = process.platform) {
  let ready = platform !== "win32";
  let pending: Promise<void> | undefined;
  return (channel: string, args: unknown[]) => {
    if (ready || !savesCredential(channel, args)) return;
    pending ??= waitForProfile(join(userData, "Local State"))
      .then(() => {
        ready = true;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}
