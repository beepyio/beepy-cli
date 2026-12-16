// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import type { CliTokenAnswer, OAuthError } from "@beepyio/sdk";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { networkReason, toApiError, USER_AGENT } from "./api.js";
import { CliError, NetworkError, SignInError } from "./errors.js";
import type { Runtime } from "./runtime.js";

/** The fixed, public id of the first-party OAuth client "Beepy CLI". */
export const CLI_CLIENT_ID = "0193e7c1-be14-7c11-8000-00000000c11a";
/** RFC 8707 resource: the public API. */
export const API_RESOURCE = "https://api.beepy.io/v1";
/** A consent waits 10 minutes on the server; the CLI waits as long. */
export const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

const MATCH_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";

const base64url = (bytes: Buffer) => bytes.toString("base64url");

export interface Pkce {
  readonly verifier: string;
  readonly challenge: string;
}

/** PKCE (RFC 7636, S256): a verifier of 32 random bytes and its challenge. */
export function createPkce(): Pkce {
  const verifier = base64url(randomBytes(32));
  return { verifier, challenge: base64url(createHash("sha256").update(verifier).digest()) };
}

/** A random `state` for the round trip through the browser. */
export function newState(): string {
  return base64url(randomBytes(24));
}

/** The matching code shown in the terminal and on the consent page (`XXX-XXX`). */
export function matchCode(challenge: string): string {
  const digest = createHash("sha256").update(`beepy-cli-match-v1\n${challenge}`).digest();
  const letters = [...digest.subarray(0, 6)].map((byte) => MATCH_ALPHABET.charAt(byte % 20));
  return `${letters.slice(0, 3).join("")}-${letters.slice(3).join("")}`;
}

/** The computer's name as the consent shows it: the host name without its domain, at most 64 characters. */
export function machineName(hostname: string): string {
  const short = hostname.split(".")[0]?.trim() ?? "";
  return short.slice(0, 64);
}

export interface AuthorizeParams {
  readonly redirectUri: string;
  readonly challenge: string;
  readonly state: string;
  readonly machineName: string;
  readonly channelName?: string | undefined;
  /** The key this computer holds for the profile being signed in again: the consent preselects its channels. */
  readonly previousKeyId?: string | undefined;
  /** A profile already exists on this API address: the consent offers "use another account" first. */
  readonly selectAccount?: boolean;
}

export function authorizeUrl(apiUrl: string, p: AuthorizeParams): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: CLI_CLIENT_ID,
    redirect_uri: p.redirectUri,
    code_challenge: p.challenge,
    code_challenge_method: "S256",
    state: p.state,
    resource: API_RESOURCE,
  });
  if (p.machineName !== "") query.set("machine_name", p.machineName);
  if (p.channelName !== undefined) query.set("channel_name", p.channelName);
  if (p.previousKeyId !== undefined) query.set("previous_key_id", p.previousKeyId);
  if (p.selectAccount === true) query.set("prompt", "select_account");
  return `${apiUrl}/oauth/authorize?${query.toString()}`;
}

/** The pages the browser shows (built by ui/, so this file holds no text). */
export interface LoopbackPages {
  readonly done: string;
  readonly failed: string;
  /** The sign-in link was opened a second time: it forwards only once, and the sign-in stops. */
  readonly used: string;
}

export interface Loopback {
  /** `http://127.0.0.1:<port>/callback` (or `[::1]`): the `redirect_uri`. */
  readonly redirectUri: string;
  /**
   * `http://127.0.0.1:<port>/s/<secret>`: forwards to the consent once. It holds a per-login secret: print it and open it
   * for the user only, never hand it to another program.
   */
  readonly localUrl: string;
  /**
   * Resolves with the code; rejects with {@link SignInError} (browser error), `login_timeout`, or `login_link_reused`
   * (the link was opened twice: another program may hold the consent address, so no code from it is taken).
   */
  wait(timeoutMs: number): Promise<string>;
  close(): Promise<void>;
}

function listen(server: Server, host: string): Promise<AddressInfo> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      server.off("error", reject);
      resolve(server.address() as AddressInfo);
    });
  });
}

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
};

/** The shortest `state` the listener takes: 128 bits as base64url. */
const MIN_STATE_LENGTH = 22;

/**
 * A one-shot listener on the loopback address (RFC 8252 §7.3). It answers only GET for its own Host header (no DNS
 * rebinding) and takes the first `/callback` whose `state` matches. Only its secret path forwards to the consent, and
 * only once: any other local program that finds the port learns nothing (no `state`, no PKCE challenge). A second
 * request for the secret path (one side read it from a process list and opened it too) stops the sign-in, so a consent
 * approved by whoever came first is never taken.
 */
export async function startLoopback(options: {
  readonly state: string;
  /** The consent address for the listener's redirect URI; may first register it (`beepy mcp`). */
  readonly authorizeUrl: (redirectUri: string) => string | Promise<string>;
  readonly pages: LoopbackPages;
}): Promise<Loopback> {
  if (options.state.length < MIN_STATE_LENGTH) throw new Error("startLoopback: state too short");
  const secretPath = `/s/${base64url(randomBytes(24))}`;
  let forwarded = false;
  let settle: ((outcome: { code: string } | { error: CliError | SignInError }) => void) | null =
    null;
  const outcome = new Promise<{ code: string } | { error: CliError | SignInError }>((resolve) => {
    settle = resolve;
  });
  let host = "";
  let target = "";

  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, page: string | null, extra: Record<string, string> = {}) => {
      res.writeHead(status, { ...PAGE_HEADERS, ...extra });
      res.end(page ?? "");
    };
    if (req.method !== "GET") {
      send(405, null, { Allow: "GET" });
      return;
    }
    if (req.headers.host !== host) {
      send(400, null);
      return;
    }
    const url = new URL(req.url ?? "/", `http://${host}`);
    if (target !== "" && sameSecret(url.pathname, secretPath)) {
      if (forwarded) {
        const done = settle;
        settle = null;
        done?.({ error: new CliError("login_link_reused") });
        send(410, options.pages.used);
        return;
      }
      forwarded = true;
      send(302, null, { Location: target });
      return;
    }
    if (url.pathname !== "/callback") {
      send(404, null);
      return;
    }
    const state = url.searchParams.get("state") ?? "";
    if (settle === null || !sameSecret(state, options.state)) {
      send(400, options.pages.failed);
      return;
    }
    const code = url.searchParams.get("code");
    const error = url.searchParams.get("error");
    const done = settle;
    settle = null;
    if (error === null && code !== null && code !== "") {
      done({ code });
      send(200, options.pages.done);
      return;
    }
    const reason = (error ?? "invalid_request") as OAuthError["error"];
    done({ error: new SignInError(reason, url.searchParams.get("error_description")) });
    send(400, options.pages.failed);
  };

  const server = createServer(handle);
  let address: AddressInfo;
  try {
    address = await listen(server, "127.0.0.1");
    host = `127.0.0.1:${String(address.port)}`;
  } catch {
    try {
      address = await listen(server, "::1");
      host = `[::1]:${String(address.port)}`;
    } catch (error) {
      throw new CliError("login_listener_failed", networkReason(error));
    }
  }
  const redirectUri = `http://${host}/callback`;
  const close = () =>
    new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
      server.closeAllConnections();
    });
  try {
    target = await options.authorizeUrl(redirectUri);
  } catch (error) {
    await close();
    throw error;
  }

  return {
    redirectUri,
    localUrl: `http://${host}${secretPath}`,
    async wait(timeoutMs) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new CliError("login_timeout"));
        }, timeoutMs);
      });
      try {
        const result = await Promise.race([outcome, timeout]);
        if ("error" in result) throw result.error;
        return result.code;
      } finally {
        clearTimeout(timer);
      }
    },
    close,
  };
}

function isOAuthError(body: unknown): body is OAuthError {
  return (
    typeof body === "object" && body !== null && typeof (body as OAuthError).error === "string"
  );
}

/**
 * Posts a form to an OAuth endpoint (`/oauth/token`, never retried). An OAuth error answer becomes a {@link SignInError},
 * any other failure an {@link ApiError} or a {@link NetworkError}.
 */
export async function postOAuthForm(
  rt: Runtime,
  url: string,
  form: URLSearchParams,
): Promise<unknown> {
  let response: Response;
  try {
    response = await rt.fetch(
      new Request(url, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": USER_AGENT,
        },
        body: form.toString(),
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      }),
    );
  } catch (error) {
    throw new NetworkError(new URL(url).origin, networkReason(error));
  }
  const text = await response.text();
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    json = text;
  }
  if (response.ok && typeof json === "object" && json !== null && "access_token" in json) {
    return json;
  }
  if (isOAuthError(json)) {
    const retry = Number(response.headers.get("Retry-After"));
    throw new SignInError(
      json.error,
      json.error_description ?? null,
      Number.isFinite(retry) && retry > 0 ? retry : null,
    );
  }
  throw toApiError(response, json);
}

/** Trades the code for an API key (`exchangeCliCode`). Never retried: a second use of a code revokes the key. */
export async function exchangeCode(
  rt: Runtime,
  apiUrl: string,
  p: { readonly code: string; readonly redirectUri: string; readonly verifier: string },
): Promise<CliTokenAnswer> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: CLI_CLIENT_ID,
    code: p.code,
    redirect_uri: p.redirectUri,
    code_verifier: p.verifier,
  });
  return (await postOAuthForm(rt, `${apiUrl}/oauth/token`, body)) as CliTokenAnswer;
}
