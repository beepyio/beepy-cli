// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { networkReason, USER_AGENT } from "./api.js";
import { isCi } from "./ci.js";
import { NetworkError, SignInError } from "./errors.js";
import {
  clientName,
  discover,
  exchangeMcpCode,
  mcpAuthorizeUrl,
  needsRefresh,
  newConsent,
  refreshMcpTokens,
  registerClient,
  type McpGrant,
} from "./mcp-auth.js";
import {
  forgetConnection,
  hasConnection,
  readConnection,
  saveConnection,
  type McpConnection,
  type McpHolder,
  type Stored,
} from "./mcp-store.js";
import type { Identity } from "./key-store.js";
import { sameIdentity } from "./profiles.js";
import type { Runtime } from "./runtime.js";
import { SIGN_IN_TIMEOUT_MS, startLoopback, type LoopbackPages } from "./sign-in.js";

/** JSON-RPC error codes `beepy mcp` answers with when the hosted server could not answer itself. */
export const RpcCode = {
  InvalidRequest: -32600,
  Internal: -32603,
  NotConnected: -32001,
  RateLimited: -32002,
  Unreachable: -32003,
} as const;

/**
 * Messages the bridge posts to the hosted server at the same time. A message past this waits for one to be answered,
 * and stdin is read no further meanwhile, so an agent that floods stdin cannot open unbounded requests.
 */
export const MAX_IN_FLIGHT = 8;

/**
 * What happened, for the command to say on stderr (core holds no text). Never carries a token. `connected` comes after a
 * consent (`fresh`), for a kept connection as soon as it is known for whom it acts, and again when that changes.
 */
export type McpEvent =
  | { readonly kind: "consent_needed"; readonly url: string; readonly opened: boolean }
  | { readonly kind: "connected"; readonly fresh: boolean; readonly holder: McpHolder | null }
  | { readonly kind: "connection_ended" }
  | { readonly kind: "not_connected"; readonly reason: unknown }
  | { readonly kind: "call_failed"; readonly method: string | null; readonly reason: unknown };

/** Why there is no token: the consent was not given (or cannot be), shown until `beepy mcp` starts again. */
export class NotConnectedError extends Error {
  readonly reason: unknown;

  constructor(reason: unknown) {
    super("not_connected");
    this.name = "NotConnectedError";
    this.reason = reason;
  }
}

/**
 * The profile was signed in to another account or workspace since its connection was approved: the agent would go on
 * acting for people the person believes to have left.
 */
export class ProfileChangedError extends Error {
  readonly holder: McpHolder | null;
  readonly identity: Identity;

  constructor(holder: McpHolder | null, identity: Identity) {
    super("profile_changed");
    this.name = "ProfileChangedError";
    this.holder = holder;
    this.identity = identity;
  }
}

/**
 * Whether the profile belongs to someone else than at the approval. It is compared with the profile of that moment, not
 * only with the approver: a person may approve an agent for another workspace than the profile's own. A connection that
 * kept no such moment (beepy 0.1.1 or older) is compared with its approver. A profile nobody signed in to tells nothing.
 */
function changedHands(connection: McpConnection, now: Identity | null): now is Identity {
  if (now === null) return false;
  if (now.workspace_id === null) return false;
  const { profile_identity: then, holder } = connection;
  if (then === null && holder === null) return false;
  return !sameIdentity(then, now) && !sameIdentity(holder, now);
}

/** The hosted server refused or failed a message at the HTTP level (no JSON-RPC answer of its own). */
export class McpHttpError extends Error {
  readonly status: number;
  readonly retryAfterS: number | null;

  constructor(status: number, retryAfterS: number | null) {
    super(`http_${String(status)}`);
    this.name = "McpHttpError";
    this.status = status;
    this.retryAfterS = retryAfterS;
  }
}

export interface BridgeOptions {
  readonly rt: Runtime;
  readonly mcpUrl: string;
  readonly profile: string;
  /** Whom the profile belongs to now; null when nobody is signed in to it, or it was never read. */
  readonly identity: () => Promise<Identity | null>;
  /** Open the consent in the browser; false prints the address only. */
  readonly browser: boolean;
  readonly pages: LoopbackPages;
  /** One JSON-RPC message on stdout. */
  readonly write: (line: string) => void;
  readonly event: (event: McpEvent) => void;
  /** The one-line text of a failure, for a JSON-RPC error's message (no secrets). */
  readonly describe: (error: unknown) => string;
}

/**
 * The connection's tokens: read from this computer, refreshed before they end, and won with one browser consent when
 * there are none (or the connection was revoked). One consent or refresh at a time; every caller waits for it.
 */
class Tokens {
  private stored: Stored | null = null;
  private loaded = false;
  private failed: NotConnectedError | null = null;
  private busy: Promise<void> | null = null;
  /** The server was asked for whom the kept connection acts (one that does not say is asked once). */
  private asked = false;
  /** The connection was taken off this computer while this bridge ran. */
  private removed = false;
  /** Whom the person was last told the agent acts for. */
  private told: string | null = null;
  agentName: string | null = null;

  private readonly o: BridgeOptions;

  constructor(o: BridgeOptions) {
    this.o = o;
  }

  /** Before the first message: says for whom a kept connection acts, without a call. */
  async begin(): Promise<void> {
    try {
      await this.load();
    } catch {
      // The first message meets the same failure, and answers it to the agent.
    }
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    const stored = await readConnection(this.o.rt, this.o.mcpUrl, this.o.profile);
    if (stored !== null) await this.checkOwner(stored.connection);
    this.stored = stored;
    this.loaded = true;
    const holder = stored?.connection.holder ?? null;
    if (holder !== null) this.tell(holder);
  }

  private tell(holder: McpHolder | null, fresh = false): void {
    const who = JSON.stringify(holder);
    if (who === this.told && !fresh) return;
    this.told = who;
    this.o.event({ kind: "connected", fresh, holder });
  }

  /** Refuses, for the rest of this run, a connection whose profile changed hands. */
  private async checkOwner(connection: McpConnection): Promise<void> {
    const now = await this.o.identity();
    if (!changedHands(connection, now)) return;
    const reason = new ProfileChangedError(connection.holder, now);
    this.failed = new NotConnectedError(reason);
    this.o.event({ kind: "not_connected", reason });
    throw this.failed;
  }

  async access(): Promise<string> {
    for (;;) {
      if (this.busy !== null) {
        await this.busy;
        continue;
      }
      if (this.failed !== null) throw this.failed;
      if (this.removed) this.loaded = false;
      await this.load();
      const stored = this.stored;
      if (this.removed) {
        // A new connection approved meanwhile is taken; this bridge never opens a consent for one that was removed.
        if (stored === null) throw new NotConnectedError("disconnected");
        this.removed = false;
      }
      if (stored === null) {
        await this.once(() => this.consent());
        continue;
      }
      const unknown = stored.connection.holder === null && !this.asked;
      if (unknown || needsRefresh(this.o.rt, stored.tokens)) {
        await this.once(() => this.refresh(stored));
        continue;
      }
      return stored.tokens.access_token;
    }
  }

  /** The server refused `used`: refresh it, unless another call already did. */
  async refused(used: string): Promise<void> {
    if (this.busy !== null) {
      await this.busy;
      return;
    }
    const stored = this.stored;
    if (stored?.tokens.access_token !== used) return;
    await this.once(() => this.refresh(stored));
  }

  private async once(work: () => Promise<void>): Promise<void> {
    if (this.busy !== null) return this.busy;
    this.busy = work().finally(() => {
      this.busy = null;
    });
    return this.busy;
  }

  /** Keeps a refreshed pair, and whom it acts for when that was not known yet. */
  private async keep(old: Stored, grant: McpGrant): Promise<void> {
    const { holder: known, ...rest } = old.connection;
    const { tokens } = grant;
    const connection = await saveConnection(
      this.o.rt,
      this.o.mcpUrl,
      this.o.profile,
      { ...rest, holder: grant.holder ?? known },
      tokens,
    );
    this.asked = true;
    await this.checkOwner(connection);
    this.stored = { connection, tokens };
    this.tell(connection.holder);
  }

  /** Goes on with the pair another `beepy mcp` on this profile keeps. */
  private async adopt(live: Stored): Promise<void> {
    await this.checkOwner(live.connection);
    this.stored = live;
    this.asked = false;
    if (live.connection.holder !== null) this.tell(live.connection.holder);
  }

  /** `beepy mcp --disconnect` or `beepy logout` took the connection away: its tokens are not used or saved again. */
  private stop(): never {
    this.stored = null;
    this.removed = true;
    this.o.event({ kind: "not_connected", reason: "disconnected" });
    throw new NotConnectedError("disconnected");
  }

  private kept(): Promise<boolean> {
    return hasConnection(this.o.rt, this.o.mcpUrl, this.o.profile);
  }

  private async refresh(stored: Stored): Promise<void> {
    // Another `beepy mcp` on this profile may have refreshed already: its pair is the live one.
    const now = await readConnection(this.o.rt, this.o.mcpUrl, this.o.profile);
    if (now === null && !(await this.kept())) this.stop();
    if (
      now !== null &&
      now.tokens.refresh_token !== stored.tokens.refresh_token &&
      !needsRefresh(this.o.rt, now.tokens)
    ) {
      await this.adopt(now);
      return;
    }
    const current = now ?? stored;
    let grant: McpGrant;
    try {
      grant = await refreshMcpTokens(this.o.rt, {
        tokenEndpoint: current.connection.token_endpoint,
        resource: current.connection.resource,
        clientId: current.connection.client_id,
        refreshToken: current.tokens.refresh_token,
      });
    } catch (error) {
      if (!ended(error)) throw error;
      // Only the pair that failed is forgotten: another `beepy mcp` may have saved a living one meanwhile.
      const live = await readConnection(this.o.rt, this.o.mcpUrl, this.o.profile);
      if (live !== null && live.tokens.refresh_token !== current.tokens.refresh_token) {
        await this.adopt(live);
        return;
      }
      if (live === null && !(await this.kept())) this.stop();
      await forgetConnection(this.o.rt, this.o.mcpUrl, this.o.profile);
      this.stored = null;
      this.o.event({ kind: "connection_ended" });
      await this.consent();
      return;
    }
    if (!(await this.kept())) this.stop();
    await this.keep(current, grant);
  }

  private async consent(): Promise<void> {
    try {
      await this.consentOnce();
    } catch (error) {
      this.failed = new NotConnectedError(error);
      this.o.event({ kind: "not_connected", reason: error });
      throw this.failed;
    }
  }

  private async consentOnce(): Promise<void> {
    const { rt } = this.o;
    if (isCi(rt.env)) throw new NotConnectedError("needs_browser");
    const profile = await this.o.identity();
    const server = await discover(rt, this.o.mcpUrl);
    const consent = newConsent();
    let clientId = "";
    const loopback = await startLoopback({
      state: consent.state,
      authorizeUrl: async (redirectUri) => {
        clientId = await registerClient(rt, server, redirectUri, clientName(this.agentName));
        return mcpAuthorizeUrl(server, { clientId, redirectUri, consent });
      },
      pages: this.o.pages,
    });
    try {
      const opened = this.o.browser ? await rt.openUrl(loopback.localUrl) : false;
      this.o.event({ kind: "consent_needed", url: loopback.localUrl, opened });
      const code = await loopback.wait(SIGN_IN_TIMEOUT_MS);
      const { tokens, holder } = await exchangeMcpCode(rt, {
        tokenEndpoint: server.tokenEndpoint,
        resource: server.resource,
        clientId,
        code,
        redirectUri: loopback.redirectUri,
        verifier: consent.pkce.verifier,
      });
      const connection = await saveConnection(
        rt,
        this.o.mcpUrl,
        this.o.profile,
        {
          client_id: clientId,
          token_endpoint: server.tokenEndpoint,
          resource: server.resource,
          revocation_endpoint: server.revocationEndpoint,
          holder,
          profile_identity:
            typeof profile?.workspace_id === "string"
              ? { account_id: profile.account_id, workspace_id: profile.workspace_id }
              : null,
        },
        tokens,
      );
      this.asked = true;
      this.stored = { connection, tokens };
      this.tell(holder, true);
    } finally {
      await loopback.close();
    }
  }
}

/** A refresh the server will never take again: the connection was revoked, or its refresh token ended. */
function ended(error: unknown): boolean {
  return (
    error instanceof SignInError &&
    (error.error === "invalid_grant" || error.error === "invalid_client")
  );
}

type Id = string | number;

interface Message {
  readonly id: Id | undefined;
  readonly method: string | null;
  readonly clientName: string | null;
}

/** What the bridge needs from a message; the message itself is passed on as it came. */
function look(line: string): Message {
  let raw: unknown;
  try {
    raw = JSON.parse(line) as unknown;
  } catch {
    return { id: undefined, method: null, clientName: null };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { id: undefined, method: null, clientName: null };
  }
  const m = raw as Record<string, unknown>;
  const id = typeof m.id === "string" || typeof m.id === "number" ? m.id : undefined;
  const method = typeof m.method === "string" ? m.method : null;
  const params = m.params as { clientInfo?: { name?: unknown } } | undefined;
  const name = method === "initialize" ? params?.clientInfo?.name : undefined;
  return { id, method, clientName: typeof name === "string" ? name : null };
}

/** The protocol version the server chose in its `initialize` answer. */
function negotiated(text: string): string | null {
  try {
    const answer = JSON.parse(text) as { result?: { protocolVersion?: unknown } };
    const version = answer.result?.protocolVersion;
    return typeof version === "string" ? version : null;
  } catch {
    return null;
  }
}

/**
 * The stdio MCP server: each line on stdin is one JSON-RPC message, posted unchanged to the hosted server with the
 * connection's token; its answer goes to stdout unchanged. A failure without an answer of the server's own becomes a
 * JSON-RPC error for that request.
 */
export class McpBridge {
  private readonly tokens: Tokens;
  private version: string | null = null;
  private initializing: Promise<void> = Promise.resolve();
  private readonly pending = new Set<Promise<void>>();

  private readonly o: BridgeOptions;

  constructor(o: BridgeOptions) {
    this.o = o;
    this.tokens = new Tokens(o);
  }

  /** Serves until stdin ends and every message in flight is answered; at most `MAX_IN_FLIGHT` at a time. */
  async serve(lines: AsyncIterable<string>): Promise<void> {
    await this.tokens.begin();
    for await (const line of lines) {
      if (line.trim() === "") continue;
      while (this.pending.size >= MAX_IN_FLIGHT) await Promise.race(this.pending);
      const job = this.handle(line).finally(() => {
        this.pending.delete(job);
      });
      this.pending.add(job);
    }
    await Promise.all([...this.pending]);
  }

  async handle(line: string): Promise<void> {
    const message = look(line);
    if (message.clientName !== null) this.tokens.agentName = message.clientName;
    if (message.method === "initialize") {
      const done = this.answer(line, message);
      // Messages after `initialize` wait for its answer: they carry the version it settles.
      this.initializing = done.then(() => undefined);
      return done;
    }
    await this.initializing;
    return this.answer(line, message);
  }

  private async answer(line: string, message: Message): Promise<void> {
    try {
      const text = await this.post(line);
      if (text === null) return;
      if (message.method === "initialize") this.version = negotiated(text) ?? this.version;
      this.o.write(`${text.replace(/[\r\n]+/g, "")}\n`);
    } catch (error) {
      if (!(error instanceof NotConnectedError))
        this.o.event({ kind: "call_failed", method: message.method, reason: error });
      if (message.id !== undefined && message.method !== null) this.fail(message.id, error);
    }
  }

  /** Posts one message; the server's JSON answer, or null when it has none (a notification or a response). */
  private async post(body: string): Promise<string | null> {
    let token = await this.tokens.access();
    let response = await this.send(body, token);
    if (response.status === 401) {
      await response.body?.cancel();
      await this.tokens.refused(token);
      token = await this.tokens.access();
      response = await this.send(body, token);
    }
    if (response.status === 202) {
      await response.body?.cancel();
      return null;
    }
    const text = await response.text();
    const isJson = (response.headers.get("Content-Type") ?? "").includes("json");
    if ((response.status === 200 || response.status === 400) && isJson && text.trim() !== "")
      return text;
    const retry = Number(response.headers.get("Retry-After"));
    throw new McpHttpError(response.status, Number.isFinite(retry) && retry > 0 ? retry : null);
  }

  private async send(body: string, token: string): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "User-Agent": USER_AGENT,
    };
    if (this.version !== null) headers["MCP-Protocol-Version"] = this.version;
    try {
      return await this.o.rt.fetch(
        new Request(this.o.mcpUrl, {
          method: "POST",
          headers,
          body,
          redirect: "error",
          signal: AbortSignal.timeout(120_000),
        }),
      );
    } catch (error) {
      throw new NetworkError(new URL(this.o.mcpUrl).origin, networkReason(error));
    }
  }

  private fail(id: Id, error: unknown): void {
    const code =
      error instanceof NotConnectedError
        ? RpcCode.NotConnected
        : error instanceof NetworkError
          ? RpcCode.Unreachable
          : error instanceof McpHttpError
            ? httpCode(error.status)
            : RpcCode.Internal;
    const data =
      error instanceof McpHttpError
        ? {
            status: error.status,
            ...(error.retryAfterS === null ? {} : { retry_after_s: error.retryAfterS }),
          }
        : undefined;
    const answer = {
      jsonrpc: "2.0",
      id,
      error: {
        code,
        message: this.o.describe(error),
        ...(data === undefined ? {} : { data }),
      },
    };
    this.o.write(`${JSON.stringify(answer)}\n`);
  }
}

function httpCode(status: number): number {
  if (status === 401 || status === 403) return RpcCode.NotConnected;
  if (status === 429) return RpcCode.RateLimited;
  if (status === 400 || status === 413) return RpcCode.InvalidRequest;
  return RpcCode.Internal;
}
