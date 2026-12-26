import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../shared/ipc";
import { initialCredentialWrite } from "./initial-credential-write";

it("waits for the first Windows profile write only for credential changes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "credential-profile-"));
  const file = join(directory, "Local State");
  const before = initialCredentialWrite(directory, "win32");
  try {
    await writeFile(file, "");
    const first = before(IPC_CHANNELS.providerCreate, []);
    expect(first).toBeInstanceOf(Promise);
    const bot = (kind: string, op: string) =>
      before(IPC_CHANNELS.teamBot, ["session", { kind, action: { op } }]);
    expect(bot("pair", "pair")).toBe(first);
    expect(bot("connection", "link")).toBe(first);
    expect(bot("connection", "oauth")).toBe(first);
    expect(bot("pair", "revoke")).toBeUndefined();
    expect(bot("connection", "disconnect")).toBeUndefined();
    expect(bot("group", "post")).toBeUndefined();
    expect(before(IPC_CHANNELS.chatSend, [])).toBeUndefined();
    expect(
      initialCredentialWrite(directory, "darwin")(IPC_CHANNELS.providerCreate, []),
    ).toBeUndefined();
    const result = await Promise.race([
      first?.then(() => "premature"),
      new Promise((resolve) => setTimeout(() => resolve("pending"), 145)),
    ]);
    expect(result).toBe("pending");
    await writeFile(file, "{}");
    await first;
    expect(before(IPC_CHANNELS.providerAddKey, [])).toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("expires a missing profile after 15 seconds and lets a later save retry", async () => {
  const directory = await mkdtemp(join(tmpdir(), "missing-profile-"));
  const before = initialCredentialWrite(directory, "win32");
  try {
    vi.useFakeTimers();
    const first = before(IPC_CHANNELS.providerCreate, []);
    const failed = expect(first).rejects.toThrow("请稍后重试保存");
    await vi.advanceTimersByTimeAsync(15_000);
    await failed;
    vi.useRealTimers();
    await writeFile(join(directory, "Local State"), "{}");
    await expect(before(IPC_CHANNELS.providerCreate, [])).resolves.toBeUndefined();
  } finally {
    vi.useRealTimers();
    await rm(directory, { recursive: true, force: true });
  }
});
