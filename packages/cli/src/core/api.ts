// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import {
  createBeepyClient,
  SDK_VERSION,
  type Ask,
  type AskCreate,
  type ChannelPage,
  type KeyInfo,
  type Post,
  type PostCreate,
  type PostWriteResult,
  type Problem,
  type Run,
  type RunEnd,
  type RunStart,
} from "@beepyio/sdk";
import { ApiError, NetworkError } from "./errors.js";
import type { Runtime } from "./runtime.js";
import { CLI_VERSION } from "./version.js";

/** Product token in front of the SDK's own. */
export const USER_AGENT = `beepy-cli/${CLI_VERSION}`;

/** The whole User-Agent the client sends: this token, then the SDK's (`--dry-run` shows it). */
export const CLIENT_USER_AGENT = `${USER_AGENT} beepy-sdk-ts/${SDK_VERSION}`;

const TIMEOUT_MS = 15_000;

/** One answer of the wait call: the ask now, and while it is pending, when to call again. */
export interface WaitAnswer {
  readonly ask: Ask;
  readonly retryAfterS: number | null;
}

/** An answer to a write: the object, and whether it is the stored answer of an earlier call with the same idempotency key. */
export interface Written<T> {
  readonly data: T;
  readonly replayed: boolean;
}

export interface Api {
  getKey(): Promise<KeyInfo>;
  revokeKey(): Promise<void>;
  createPost(post: PostCreate, idempotencyKey: string): Promise<Written<PostWriteResult>>;
  resolvePost(postId: string, idempotencyKey: string): Promise<Written<Post>>;
  listChannels(cursor: string | null): Promise<ChannelPage>;
  createAsk(ask: AskCreate, idempotencyKey: string): Promise<Written<Ask>>;
  /** Held by the server while the ask is young; `signal` ends it early (the wait's deadline, Ctrl-C). */
  waitForAsk(askId: string, signal: AbortSignal): Promise<WaitAnswer>;
  getAsk(askId: string): Promise<Ask>;
  /** `200` (a running run with this key) counts as `replayed`. */
  startRun(run: RunStart, idempotencyKey: string): Promise<Written<Run>>;
  /** An empty body is a heartbeat: it keeps the run from going stale. */
  heartbeatRun(runId: string): Promise<void>;
  endRun(runId: string, end: RunEnd, idempotencyKey: string): Promise<Run>;
}

function isProblem(body: unknown): body is Problem {
  if (typeof body !== "object" || body === null) return false;
  const p = body as Record<string, unknown>;
  return typeof p.code === "string" && typeof p.title === "string";
}

/** Turns a non-2xx answer into an {@link ApiError}; the body is the parsed JSON (or text) of the answer. */
export function toApiError(response: Response, body: unknown): ApiError {
  const problem = isProblem(body) ? body : null;
  const requestId = response.headers.get("X-Request-Id") ?? problem?.request_id ?? null;
  const header = Number(response.headers.get("Retry-After") ?? "");
  const retryAfterS =
    response.headers.has("Retry-After") && Number.isInteger(header) && header >= 0
      ? header
      : (problem?.retry_after_s ?? null);
  return new ApiError(response.status, problem, requestId, retryAfterS);
}

/** A short reason for a failed request: the system error code (ECONNREFUSED, ENOTFOUND …) or the message. */
export function networkReason(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return "timeout";
    const cause = (error as Error & { cause?: unknown }).cause;
    if (typeof cause === "object" && cause !== null && "code" in cause) return String(cause.code);
    return error.message;
  }
  return String(error);
}

async function call<T>(
  baseUrl: string,
  request: () => Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<{ data: T | undefined; response: Response }> {
  let result: { data?: T; error?: unknown; response: Response };
  try {
    result = await request();
  } catch (error) {
    throw new NetworkError(baseUrl, networkReason(error));
  }
  if (!result.response.ok) throw toApiError(result.response, result.error);
  return { data: result.data, response: result.response };
}

/** The API calls of this CLI, signed with one key. The only place that builds the SDK client. */
export function createApi(rt: Runtime, baseUrl: string, apiKey: string): Api {
  const client = createBeepyClient({
    apiKey,
    baseUrl,
    userAgent: USER_AGENT,
    fetch: (request) => rt.fetch(request),
  });
  const signal = () => AbortSignal.timeout(TIMEOUT_MS);
  return {
    async getKey() {
      const { data, response } = await call(baseUrl, () =>
        client.GET("/v1/key", { signal: signal() }),
      );
      if (data === undefined) throw toApiError(response, null);
      return data;
    },
    async revokeKey() {
      await call(baseUrl, () => client.POST("/v1/key/revoke", { signal: signal() }));
    },
    async createPost(post, idempotencyKey) {
      const { data, response } = await call(baseUrl, () =>
        client.POST("/v1/posts", {
          body: post,
          params: { header: { "Idempotency-Key": idempotencyKey } },
          signal: signal(),
        }),
      );
      if (data === undefined) throw toApiError(response, null);
      return { data, replayed: isReplayed(response) };
    },
    async resolvePost(postId, idempotencyKey) {
      const { data, response } = await call(baseUrl, () =>
        client.POST("/v1/posts/{post_id}/resolve", {
          params: { path: { post_id: postId }, header: { "Idempotency-Key": idempotencyKey } },
          signal: signal(),
        }),
      );
      if (data === undefined) throw toApiError(response, null);
      return { data, replayed: isReplayed(response) };
    },
    async listChannels(cursor) {
      const { data, response } = await call(baseUrl, () =>
        client.GET("/v1/channels", {
          params: { query: { type: "api", limit: 100, ...(cursor === null ? {} : { cursor }) } },
          signal: signal(),
        }),
      );
      if (data === undefined) throw toApiError(response, null);
      return data;
    },
    async createAsk(ask, idempotencyKey) {
      const { data, response } = await call(baseUrl, () =>
        client.POST("/v1/asks", {
          body: ask,
          params: { header: { "Idempotency-Key": idempotencyKey } },
          signal: signal(),
        }),
      );
      if (data === undefined) throw toApiError(response, null);
      return { data, replayed: isReplayed(response) };
    },
    async waitForAsk(askId, stop) {
      const { data, response } = await call(baseUrl, () =>
        client.GET("/v1/asks/{ask_id}/wait", {
          params: { path: { ask_id: askId } },
          signal: AbortSignal.any([AbortSignal.timeout(WAIT_TIMEOUT_MS), stop]),
        }),
      );
      if (data === undefined) throw toApiError(response, null);
      const header = Number(response.headers.get("Retry-After") ?? "");
      const retryAfterS =
        data.retry_after_s ?? (Number.isInteger(header) && header > 0 ? header : null);
      return { ask: data, retryAfterS };
    },
    async getAsk(askId) {
      const { data, response } = await call(baseUrl, () =>
        client.GET("/v1/asks/{ask_id}", {
          params: { path: { ask_id: askId } },
          signal: signal(),
        }),
      );
      if (data === undefined) throw toApiError(response, null);
      return data;
    },
    async startRun(run, idempotencyKey) {
      const { data, response } = await call(baseUrl, () =>
        client.POST("/v1/runs", {
          body: run,
          params: { header: { "Idempotency-Key": idempotencyKey } },
          signal: signal(),
        }),
      );
      if (data === undefined) throw toApiError(response, null);
      return { data, replayed: response.status === 200 || isReplayed(response) };
    },
    async heartbeatRun(runId) {
      await call(baseUrl, () =>
        client.PATCH("/v1/runs/{run}", {
          params: { path: { run: runId } },
          body: {},
          signal: signal(),
        }),
      );
    },
    async endRun(runId, end, idempotencyKey) {
      const { data, response } = await call(baseUrl, () =>
        client.POST("/v1/runs/{run}/end", {
          body: end,
          params: { path: { run: runId }, header: { "Idempotency-Key": idempotencyKey } },
          signal: signal(),
        }),
      );
      if (data === undefined) throw toApiError(response, null);
      return data;
    },
  };
}

/** The server holds a wait call up to 20 s; this leaves room for a slow network on top. */
const WAIT_TIMEOUT_MS = 35_000;

function isReplayed(response: Response): boolean {
  return response.headers.get("Idempotent-Replayed") === "true";
}

/** At most this many calls of one action, all with the same idempotency key. */
export const MAX_TRIES = 3;
/** A `Retry-After` longer than this is not waited for: the error is shown instead. */
const MAX_WAIT_S = 10;
const BACKOFF_S = [1, 2];

/**
 * Seconds to wait before calling again, or null when the error is final. Only failures a second call can fix: the API
 * not reachable, a 5xx (never `feature_paused`: that is a pause, exit 75), `rate_limited` and `idempotency_in_progress`.
 * A quota (`limit_exceeded`) or any other 4xx is final.
 */
export function retryDelayS(error: unknown, attempt: number): number | null {
  const fallback = BACKOFF_S[Math.min(attempt - 1, BACKOFF_S.length - 1)] ?? 1;
  if (error instanceof NetworkError) return fallback;
  if (!(error instanceof ApiError)) return null;
  const code = error.problem?.code;
  if (code === "feature_paused") return null;
  const transient =
    error.status >= 500 ||
    (error.status === 429 && code === "rate_limited") ||
    (error.status === 409 && code === "idempotency_in_progress");
  if (!transient) return null;
  const wait = error.retryAfterS ?? fallback;
  return wait <= MAX_WAIT_S ? wait : null;
}

/**
 * Runs one action up to {@link MAX_TRIES} times. The action must be safe to repeat: a read, or a write with the same
 * idempotency key on every try. `onRetry` hears about each wait before it starts.
 */
export async function withRetries<T>(
  rt: Runtime,
  action: () => Promise<T>,
  onRetry: (error: unknown, waitS: number, nextTry: number) => void = () => undefined,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await action();
    } catch (error) {
      const wait = attempt < MAX_TRIES ? retryDelayS(error, attempt) : null;
      if (wait === null) throw error;
      onRetry(error, wait, attempt + 1);
      await rt.sleep(wait * 1000);
    }
  }
}

export interface Reachability {
  readonly reachable: boolean;
  readonly status: number | null;
  readonly latencyMs: number | null;
  readonly reason: string | null;
}

/** Calls the API without a key: any HTTP answer (a 401 too) means the API is there. */
export async function probeApi(rt: Runtime, baseUrl: string): Promise<Reachability> {
  const started = rt.now();
  try {
    const response = await rt.fetch(
      new Request(`${baseUrl}/v1/key`, {
        headers: { Accept: "application/json", "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
    );
    await response.body?.cancel();
    const reachable = response.status < 500;
    return {
      reachable,
      status: response.status,
      latencyMs: rt.now() - started,
      reason: reachable ? null : `HTTP ${String(response.status)}`,
    };
  } catch (error) {
    return { reachable: false, status: null, latencyMs: null, reason: networkReason(error) };
  }
}
