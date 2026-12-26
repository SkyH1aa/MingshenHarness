import { z } from "zod";
import type { SecretStore } from "../storage/secret-store";

export interface BotNetwork {
  store: Pick<SecretStore, "store" | "read" | "remove">;
  authorize: () => void;
  fetch: typeof fetch;
}
export class ProviderError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const object = z.record(z.string(), z.unknown());
export async function botRequest(
  net: BotNetwork,
  url: string,
  options: RequestInit = {},
  signal?: AbortSignal,
) {
  net.authorize();
  let response: Response;
  const deadline = AbortSignal.timeout(12000);
  try {
    response = await net.fetch(url, {
      ...options,
      redirect: "error",
      credentials: "omit",
      signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
    });
  } catch {
    throw new ProviderError(
      0,
      "BOT_NETWORK: Request interrupted. Confirm delivery before retrying.",
    );
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new ProviderError(response.status, "BOT_SERVICE_HTTP_" + response.status);
  }
  const reader = response.body?.getReader();
  if (!reader) return {};
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 1024 * 1024) throw new Error();
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    const value: unknown = text.trim() ? JSON.parse(text) : {};
    return object.parse(Array.isArray(value) ? { entries: value } : value);
  } catch {
    await reader.cancel().catch(() => {});
    throw new ProviderError(0, "BOT_INVALID_SERVICE_RESPONSE");
  }
}
export function jsonPost(body: unknown, headers: Record<string, string> = {}) {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
}
export function formPost(body: Record<string, string>) {
  return {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(body),
  };
}
export const field = z
  .string()
  .trim()
  .min(1)
  .max(8192)
  .refine((value) => !/[\p{Cc}]/u.test(value));
export const secretSchema = z.object({
  token: field,
  refresh: field.optional(),
  expiresAt: z.number().optional(),
  clientId: field.optional(),
  clientSecret: field.optional(),
  appId: field.optional(),
});
export type ConnectionSecret = z.infer<typeof secretSchema>;
export function credential(raw: unknown) {
  const result = secretSchema.safeParse(raw);
  if (!result.success) throw new Error("BOT_CREDENTIAL_INVALID");
  return result.data;
}
export const errorLabel = (error: unknown) =>
  error instanceof ProviderError
    ? error.message
    : "BOT_CONNECTION_DENIED: Check the account, permissions and setup.";
