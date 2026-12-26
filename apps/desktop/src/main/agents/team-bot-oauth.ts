import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { z } from "zod";
import {
  type BotNetwork,
  botRequest,
  type ConnectionSecret,
  credential,
  field,
  formPost,
  ProviderError,
} from "./team-bot-network";

type OAuthProvider = "google" | "calendar" | "github";
const configs = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scope: "https://www.googleapis.com/auth/gmail.readonly",
  },
  calendar: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scope: "https://www.googleapis.com/auth/calendar.events.readonly",
  },
  github: {
    authorize: "https://github.com/login/oauth/authorize",
    token: "https://github.com/login/oauth/access_token",
    scope: "public_repo",
  },
};
function tokens(
  result: Record<string, unknown>,
  client: { clientId: string; clientSecret?: string | undefined; refresh?: string | undefined },
  provider: OAuthProvider,
) {
  if (result.error || typeof result.access_token !== "string")
    throw new ProviderError(401, "BOT_OAUTH_DENIED");
  if (
    typeof result.scope === "string" &&
    !result.scope.split(/[ ,]+/).includes(configs[provider].scope)
  )
    throw new ProviderError(403, "BOT_OAUTH_SCOPE_MISSING");
  return credential({
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    token: result.access_token,
    refresh: result.refresh_token ?? client.refresh,
    expiresAt:
      typeof result.expires_in === "number" ? Date.now() + 1000 * result.expires_in : undefined,
  });
}
export async function refreshOAuth(
  net: BotNetwork,
  provider: OAuthProvider,
  current: ConnectionSecret,
  signal: AbortSignal,
) {
  if (!current.clientId || !current.refresh) throw new ProviderError(401, "BOT_SIGN_IN_AGAIN");
  const result = await botRequest(
    net,
    configs[provider].token,
    formPost({
      client_id: current.clientId,
      ...(current.clientSecret ? { client_secret: current.clientSecret } : {}),
      grant_type: "refresh_token",
      refresh_token: current.refresh,
    }),
    signal,
  );
  return tokens(result, { ...current, clientId: current.clientId }, provider);
}
export async function revokeOAuth(
  net: BotNetwork,
  provider: OAuthProvider,
  current: ConnectionSecret,
) {
  if (provider === "github") {
    if (!current.clientId || !current.clientSecret) throw new Error("BOT_REVOKE_AT_PROVIDER");
    await botRequest(
      net,
      "https://api.github.com/applications/" + encodeURIComponent(current.clientId) + "/grant",
      {
        method: "DELETE",
        headers: {
          Authorization:
            "Basic " +
            Buffer.from(current.clientId + ":" + current.clientSecret).toString("base64"),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ access_token: current.token }),
      },
    );
  } else
    await botRequest(
      net,
      "https://oauth2.googleapis.com/revoke",
      formPost({ token: current.refresh ?? current.token }),
    );
}

// Only a trusted desktop action starts a one-shot loopback listener. Neither the
// authorization code nor a token is sent to the renderer or the diagnostics log.
export class BotOAuth {
  private readonly sessions = new Map<string, () => void>();
  constructor(private readonly net: BotNetwork) {}
  has(botId: string) {
    return this.sessions.has(botId);
  }
  cancel(botId: string) {
    this.sessions.get(botId)?.();
  }
  dispose() {
    for (const cancel of this.sessions.values()) cancel();
  }
  async start(
    botId: string,
    provider: OAuthProvider,
    clientId: string,
    clientSecret: string,
    accept: (credentials: ConnectionSecret, signal: AbortSignal) => Promise<void>,
    fail: () => void,
  ) {
    this.net.authorize();
    if (
      !Object.hasOwn(configs, provider) ||
      !field.safeParse(clientId).success ||
      !z.string().max(4096).safeParse(clientSecret).success ||
      this.has(botId)
    )
      throw new Error("BOT_OAUTH_CLIENT_OR_BUSY");
    const controller = new AbortController();
    const state = randomBytes(32).toString("base64url"),
      verifier = randomBytes(48).toString("base64url");
    const server = createServer();
    server.maxConnections = 6;
    server.requestTimeout = 15000;
    let used = false;
    const cancel = () => {
      controller.abort();
      close();
      server.closeAllConnections();
    };
    const close = () => {
      clearTimeout(timeout);
      server.close();
      if (this.sessions.get(botId) === cancel) this.sessions.delete(botId);
    };
    const timeout = setTimeout(() => {
      cancel();
      fail();
    }, 300000);
    timeout.unref();
    this.sessions.set(botId, cancel);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      controller.signal.throwIfAborted();
      const address = server.address();
      if (!address || typeof address === "string") throw new Error();
      const origin = "http://127.0.0.1:" + address.port;
      const redirect = origin + "/bot/oauth/callback";
      const url = new URL(configs[provider].authorize);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirect,
        state,
        scope: configs[provider].scope,
        code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        ...(provider !== "github" ? { access_type: "offline", prompt: "consent" } : {}),
      }).toString();
      server.on("request", (request, response) => {
        response.setHeader("Cache-Control", "no-store");
        response.setHeader("Content-Type", "text/plain; charset=utf-8");
        response.setHeader("Referrer-Policy", "no-referrer");
        let target: URL;
        try {
          target = new URL(request.url ?? "/", origin);
        } catch {
          response.writeHead(400).end();
          return;
        }
        if (
          used ||
          request.method !== "GET" ||
          request.headers.host !== new URL(origin).host ||
          target.origin !== origin ||
          target.pathname !== "/bot/oauth/callback" ||
          target.searchParams.get("state") !== state
        ) {
          response.writeHead(403).end("Invalid or expired sign-in.");
          return;
        }
        used = true;
        void (async () => {
          try {
            const code = field.parse(target.searchParams.get("code"));
            const result = await botRequest(
              this.net,
              configs[provider].token,
              formPost({
                client_id: clientId,
                ...(clientSecret ? { client_secret: clientSecret } : {}),
                code,
                code_verifier: verifier,
                redirect_uri: redirect,
                grant_type: "authorization_code",
              }),
              controller.signal,
            );
            controller.signal.throwIfAborted();
            await accept(
              tokens(result, { clientId, ...(clientSecret ? { clientSecret } : {}) }, provider),
              controller.signal,
            );
            response.writeHead(200).end("Connected. Return to Mingshen Harness.");
          } catch {
            if (!controller.signal.aborted) fail();
            response
              .writeHead(400)
              .end("Sign-in failed. Return to Mingshen Harness and try again.");
          } finally {
            close();
          }
        })();
      });
      return url.href;
    } catch {
      cancel();
      throw new Error("BOT_OAUTH_LISTENER_FAILED");
    }
  }
}
