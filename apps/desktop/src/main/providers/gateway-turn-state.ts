import { createHash } from "node:crypto";
import type { ProviderAuthMode, ProviderProtocol } from "../../shared/domain";

export const GATEWAY_TURN_STATE_HEADER = "x-codex-turn-state";

const MAX_GATEWAY_TURN_STATE_LENGTH = 8_192;
const SAFE_GATEWAY_TURN_STATE = /^[\x20-\x7e]+$/u;

export interface GatewayTurnStateScope {
  providerId: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  modelConfigId: string;
  modelId: string;
  authMode: ProviderAuthMode;
  customHeaderName: string | null;
  apiKey: string;
  sessionId: string;
  cacheScope: string;
}

function canonicalEndpoint(baseUrl: string): string {
  const endpoint = baseUrl.trim();
  try {
    const url = new URL(endpoint);
    url.search = "";
    url.hash = "";
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return endpoint.replace(/\/+$/, "");
  }
}

function scopeKey(scope: GatewayTurnStateScope): string {
  return JSON.stringify([
    "mingshen-harness-gateway-turn-state",
    1,
    scope.providerId.trim(),
    scope.protocol,
    canonicalEndpoint(scope.baseUrl),
    scope.modelConfigId.trim(),
    scope.modelId.trim(),
    scope.authMode,
    scope.customHeaderName?.trim().toLowerCase() ?? "",
    createHash("sha256").update(scope.apiKey).digest("hex"),
    scope.sessionId.trim(),
    scope.cacheScope.trim(),
  ]);
}

function validTurnState(candidate: string | null | undefined): string | null {
  const value = candidate?.trim();
  if (
    !value ||
    value.length > MAX_GATEWAY_TURN_STATE_LENGTH ||
    !SAFE_GATEWAY_TURN_STATE.test(value)
  )
    return null;
  return value;
}

/**
 * Holds the first opaque turn-state value returned for the active transport
 * scope. A scope change permanently discards the previous value.
 */
export class GatewayTurnState {
  #scopeKey: string | null = null;
  #value: string | null = null;

  read(scope: GatewayTurnStateScope): string | null {
    this.activate(scope);
    return this.#value;
  }

  observe(scope: GatewayTurnStateScope, candidate: string | null | undefined): string | null {
    this.activate(scope);
    if (this.#value) return this.#value;
    const value = validTurnState(candidate);
    if (!value) return null;
    this.#value = value;
    return value;
  }

  clear(): void {
    this.#scopeKey = null;
    this.#value = null;
  }

  private activate(scope: GatewayTurnStateScope): void {
    const nextScopeKey = scopeKey(scope);
    if (this.#scopeKey === nextScopeKey) return;
    this.#scopeKey = nextScopeKey;
    this.#value = null;
  }
}
