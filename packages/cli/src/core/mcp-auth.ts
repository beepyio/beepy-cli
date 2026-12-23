// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { networkReason, toApiError, USER_AGENT } from "./api.js";
import { checkedUrl } from "./api-url.js";
import { NetworkError, SignInError } from "./errors.js";
import type { McpHolder, McpTokens } from "./mcp-store.js";
import type { Runtime } from "./runtime.js";
import { createPkce, newState, postOAuthForm, type Pkce } from "./sign-in.js";

/** The one scope of the hosted MCP server. */
export const MCP_SCOPE = "mcp:use";
/** A token this close to its end is refreshed before it is used. */
export const REFRESH_MARGIN_MS = 60_000;

/** Where `beepy mcp` signs in for an MCP address (RFC 9728 → RFC 8414). */
export interface McpAuthServer {
  readonly resource: string;
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly registrationEndpoint: string | null;
  readonly revocationEndpoint: string | null;
}

/** Discovery could not tell where to sign in; `reason` is safe to show (no secret in it). */
export class McpSetupError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = "McpSetupError";
    this.reason = reason;
  }
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null;

async function getJson(rt: Runtime, url: string): Promise<Json> {
  let response: Response;
  try {
    response = await rt.fetch(
      new Request(url, {
        headers: { Accept: "application/json", "User-Agent": USER_AGENT },
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      }),
    );
  } catch (error) {
    throw new NetworkError(new URL(url).origin, networkReason(error));
  }
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    body = text;
  }
  if (!response.ok) throw toApiError(response, body);
  if (!isObject(body)) throw new McpSetupError(`${url} did not answer with JSON`);
  return body;
}

/** `https://host/path` → `https://host/.well-known/<name>/path` (RFC 9728 §3.1, RFC 8414 §3.1). */
function wellKnown(address: string, name: string): string {
  const url = new URL(address);
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}/.well-known/${name}${path}`;
}

function address(value: unknown, what: string): string {
  if (typeof value !== "string") throw new McpSetupError(`no ${what} in the server's metadata`);
  try {
    return checkedUrl(value);
  } catch {
    throw new McpSetupError(`the ${what} ${value} is not an https address`);
  }
}

/** An address the connection works without: a missing or unusable one is left out, never a reason to stop. */
function optionalAddress(value: unknown): string | null {
  try {
    return address(value, "");
  } catch {
    return null;
  }
}

/** Two resource addresses name the same thing: equal once parsed, a trailing slash aside. */
function sameResource(a: string, b: string): boolean {
  const norm = (value: string) => {
    try {
      const url = new URL(value);
      return `${url.origin}${url.pathname.replace(/\/+$/, "")}${url.search}`;
    } catch {
      return null;
    }
  };
  const left = norm(a);
  return left !== null && left === norm(b);
}

/**
 * Reads the MCP address's protected-resource metadata, then its authorisation server's metadata. Metadata that names
 * another resource than the MCP address, or none (the field is required), is refused (RFC 9728 §2, §3.3): tokens would
 * be asked for, and sent to, the wrong one.
 */
export async function discover(rt: Runtime, mcpUrl: string): Promise<McpAuthServer> {
  const resource = await getJson(rt, wellKnown(mcpUrl, "oauth-protected-resource"));
  if (typeof resource.resource !== "string") {
    throw new McpSetupError("no resource in the server's metadata");
  }
  if (!sameResource(resource.resource, mcpUrl)) {
    throw new McpSetupError(`the server's metadata is for another address (${resource.resource})`);
  }
  const servers = resource.authorization_servers;
  const issuer = address(Array.isArray(servers) ? servers[0] : undefined, "authorization server");
  const meta = await getJson(rt, wellKnown(issuer, "oauth-authorization-server"));
  if (meta.issuer !== issuer) throw new McpSetupError(`the authorization server is not ${issuer}`);
  const registration = meta.registration_endpoint;
  return {
    resource: resource.resource,
    issuer,
    authorizationEndpoint: address(meta.authorization_endpoint, "authorization endpoint"),
    tokenEndpoint: address(meta.token_endpoint, "token endpoint"),
    registrationEndpoint:
      registration === undefined ? null : address(registration, "registration endpoint"),
    revocationEndpoint: optionalAddress(meta.revocation_endpoint),
  };
}

/** The name the consent page shows: the agent's own name and where it runs through. Never "Beepy" alone. */
export function clientName(agent: string | null): string {
  const own = (agent ?? "")
    .replace(/[\p{Cc}\p{Cf}]+/gu, "")
    .trim()
    .slice(0, 60);
  return `${own === "" ? "AI agent" : own} (beepy mcp)`;
}

/** Registers this run's loopback address as a public client (RFC 7591); returns its `client_id`. */
export async function registerClient(
  rt: Runtime,
  server: McpAuthServer,
  redirectUri: string,
  name: string,
): Promise<string> {
  if (server.registrationEndpoint === null)
    throw new McpSetupError("the server does not let a client register (no registration endpoint)");
  let response: Response;
  try {
    response = await rt.fetch(
      new Request(server.registrationEndpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": USER_AGENT,
        },
        body: JSON.stringify({
          client_name: name,
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
        signal: AbortSignal.timeout(30_000),
      }),
    );
  } catch (error) {
    throw new NetworkError(new URL(server.registrationEndpoint).origin, networkReason(error));
  }
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    body = text;
  }
  if (response.ok && isObject(body) && typeof body.client_id === "string") return body.client_id;
  if (isObject(body) && typeof body.error === "string") {
    const retry = Number(response.headers.get("Retry-After"));
    throw new SignInError(
      body.error as SignInError["error"],
      typeof body.error_description === "string" ? body.error_description : null,
      Number.isFinite(retry) && retry > 0 ? retry : null,
    );
  }
  throw toApiError(response, body);
}

export interface Consent {
  readonly pkce: Pkce;
  readonly state: string;
}

export const newConsent = (): Consent => ({ pkce: createPkce(), state: newState() });

/** The consent address (OAuth 2.1 authorisation code with PKCE S256, RFC 8707 resource). */
export function mcpAuthorizeUrl(
  server: McpAuthServer,
  p: { readonly clientId: string; readonly redirectUri: string; readonly consent: Consent },
): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    code_challenge: p.consent.pkce.challenge,
    code_challenge_method: "S256",
    state: p.consent.state,
    resource: server.resource,
    scope: MCP_SCOPE,
  });
  return `${server.authorizationEndpoint}?${query.toString()}`;
}

function tokensFrom(rt: Runtime, body: unknown): McpTokens {
  if (
    !isObject(body) ||
    typeof body.access_token !== "string" ||
    typeof body.refresh_token !== "string"
  )
    throw new McpSetupError("the token answer has no access and refresh token");
  const seconds =
    typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600;
  return {
    access_token: body.access_token,
    refresh_token: body.refresh_token,
    expires_at: rt.now() + seconds * 1000,
  };
}

/** A token answer: the pair, and whom it acts for when the server says. */
export interface McpGrant {
  readonly tokens: McpTokens;
  readonly holder: McpHolder | null;
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

/** The token answer's `account` {id, name, email} and `workspace` {id, name}; null when it names neither. */
function holderFrom(body: unknown): McpHolder | null {
  if (!isObject(body)) return null;
  const account = isObject(body.account) ? body.account : {};
  const workspace = isObject(body.workspace) ? body.workspace : {};
  const holder = {
    account_id: text(account.id),
    email: text(account.email),
    name: text(account.name),
    workspace_id: text(workspace.id),
    workspace: text(workspace.name),
  };
  return holder.email === null && holder.name === null && holder.workspace === null ? null : holder;
}

/**
 * Trades the consent's code for a token pair, with who approved it. Never retried: a code used twice revokes what it
 * gave.
 */
export async function exchangeMcpCode(
  rt: Runtime,
  p: {
    readonly tokenEndpoint: string;
    readonly resource: string;
    readonly clientId: string;
    readonly code: string;
    readonly redirectUri: string;
    readonly verifier: string;
  },
): Promise<McpGrant> {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: p.clientId,
    code: p.code,
    redirect_uri: p.redirectUri,
    code_verifier: p.verifier,
    resource: p.resource,
  });
  const body = await postOAuthForm(rt, p.tokenEndpoint, form);
  return { tokens: tokensFrom(rt, body), holder: holderFrom(body) };
}

/** A new pair for the refresh token; the old refresh token is retired by the server (rotation). */
export async function refreshMcpTokens(
  rt: Runtime,
  p: {
    readonly tokenEndpoint: string;
    readonly resource: string;
    readonly clientId: string;
    readonly refreshToken: string;
  },
): Promise<McpGrant> {
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: p.clientId,
    refresh_token: p.refreshToken,
    resource: p.resource,
  });
  const body = await postOAuthForm(rt, p.tokenEndpoint, form);
  return { tokens: tokensFrom(rt, body), holder: holderFrom(body) };
}

/**
 * Ends the connection on the server (RFC 7009): the refresh token goes, and with it every token of this connection.
 * Throws when the server could not be reached or did not take it.
 */
export async function revokeMcpTokens(
  rt: Runtime,
  p: { readonly endpoint: string; readonly clientId: string; readonly refreshToken: string },
): Promise<void> {
  let response: Response;
  try {
    response = await rt.fetch(
      new Request(p.endpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": USER_AGENT,
        },
        body: new URLSearchParams({
          token: p.refreshToken,
          token_type_hint: "refresh_token",
          client_id: p.clientId,
        }).toString(),
        signal: AbortSignal.timeout(15_000),
      }),
    );
  } catch (error) {
    throw new NetworkError(new URL(p.endpoint).origin, networkReason(error));
  }
  // The API answers 200 with nothing in it. A page or JSON came from something in front of it, which ended nothing.
  const text = await response.text().catch(() => "unread");
  if (response.status !== 200 || text !== "") throw toApiError(response, null);
}

/** The token is near its end (or past it) and is refreshed before use. */
export const needsRefresh = (rt: Runtime, tokens: McpTokens): boolean =>
  tokens.expires_at - REFRESH_MARGIN_MS <= rt.now();
