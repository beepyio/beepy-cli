// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import {
  BeepyApiError,
  createBeepy,
  networkReason,
  SDK_VERSION,
  withRetries as sdkWithRetries,
  type Ask,
  type AskCreate,
  type AskPoll,
  type Beepy,
  type ChannelPage,
  type KeyInfo,
  type Post,
  type PostCreate,
  type PostWriteResult,
  type Run,
  type RunEnd,
  type RunStart,
  type Written,
} from "@beepyio/sdk";
import type { Runtime } from "./runtime.js";
import { CLI_VERSION } from "./version.js";

export { MAX_TRIES, networkReason, retryDelayS, toBeepyApiError as toApiError } from "@beepyio/sdk";
export type { Written } from "@beepyio/sdk";

/** Product token in front of the SDK's own. */
export const USER_AGENT = `beepy-cli/${CLI_VERSION}`;

/** What the SDK adds behind its own token: ` node/22.24`, or ` bun/1.3` in the single-file program. */
const RUNTIME = process.versions.bun === undefined ? "node" : "bun";
const RUNTIME_VERSION = /^\d+\.\d+/.exec(process.versions[RUNTIME] ?? "")?.[0] ?? "";

/** The whole User-Agent the client sends: this token, then the SDK's (`--dry-run` shows it). */
export const CLIENT_USER_AGENT = `${USER_AGENT} beepy-sdk-ts/${SDK_VERSION} ${RUNTIME}/${RUNTIME_VERSION}`;

const TIMEOUT_MS = 15_000;

/** One answer of the wait call: the ask now, and while it is pending, when to call again. */
export type WaitAnswer = AskPoll;

export interface Api {
  getKey(): Promise<KeyInfo>;
  revokeKey(): Promise<void>;
  createPost(post: PostCreate, idempotencyKey: string): Promise<Written<PostWriteResult>>;
  resolvePost(postId: string): Promise<Written<Post>>;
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
  /** The server's clock in the last answer (its `Date`), in milliseconds to the second; null when it sent none. */
  serverTime(): number | null;
  /** The SDK client underneath (its `asks.waitForAnswer` is the CLI's wait loop). */
  readonly beepy: Beepy;
}

/**
 * The API calls of this CLI, signed with one key. The only place that builds the SDK client. Each call is tried once:
 * the commands retry through {@link withRetries}, so they can show a notice before each wait.
 */
export function createApi(rt: Runtime, baseUrl: string, apiKey: string): Api {
  let serverTime = NaN;
  const beepy = createBeepy({
    apiKey,
    baseUrl,
    userAgent: USER_AGENT,
    fetch: async (request) => {
      const response = await rt.fetch(request);
      serverTime = Date.parse(response.headers.get("Date") ?? "");
      return response;
    },
    timeoutMs: TIMEOUT_MS,
    maxTries: 1,
    sleep: (ms, signal) => rt.sleep(ms, signal),
    now: () => rt.now(),
  });
  return {
    beepy,
    serverTime: () => (Number.isNaN(serverTime) ? null : serverTime),
    async getKey() {
      const info: Partial<KeyInfo> = await beepy.key.get();
      // JSON with 200 that names no key came from something in front of the API.
      if ((info.id ?? "") === "") throw new BeepyApiError(200, null, null);
      return info as KeyInfo;
    },
    revokeKey: () => beepy.key.revoke(),
    createPost: (post, idempotencyKey) => beepy.posts.create(post, { idempotencyKey }),
    resolvePost: (postId) => beepy.posts.resolve(postId),
    async listChannels(cursor) {
      const page: Partial<ChannelPage> = await beepy.channels.list(cursor);
      if (!Array.isArray(page.data)) throw new BeepyApiError(200, null, null);
      return { data: page.data, next_cursor: page.next_cursor ?? null };
    },
    createAsk: (ask, idempotencyKey) => beepy.asks.create(ask, { idempotencyKey }),
    waitForAsk: (askId, signal) => beepy.asks.wait(askId, { signal }),
    getAsk: (askId) => beepy.asks.get(askId),
    startRun: (run, idempotencyKey) => beepy.runs.start(run, { idempotencyKey }),
    heartbeatRun: (runId) => beepy.runs.heartbeat(runId),
    endRun: (runId, end, idempotencyKey) => beepy.runs.end(runId, end, { idempotencyKey }),
  };
}

/**
 * Runs one action up to `MAX_TRIES` times (the SDK's retry rule). The action must be safe to repeat: a read, or a
 * write with the same idempotency key on every try. `onRetry` hears about each wait before it starts.
 */
export function withRetries<T>(
  rt: Runtime,
  action: () => Promise<T>,
  onRetry: (error: unknown, waitS: number, nextTry: number) => void = () => undefined,
): Promise<T> {
  return sdkWithRetries(action, { sleep: (ms) => rt.sleep(ms), onRetry });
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
        redirect: "error",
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
