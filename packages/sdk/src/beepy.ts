// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import {
  createBeepyClient,
  checkedBaseUrl,
  type BeepyClient,
  type BeepyClientOptions,
} from "./client.js";
import { BeepyApiError, BeepyNetworkError, networkReason, toBeepyApiError } from "./errors.js";
import type {
  Ask,
  AskCreate,
  ChannelPage,
  KeyInfo,
  Post,
  PostCreate,
  PostWriteResult,
  Run,
  RunEnd,
  RunStart,
} from "./generated/public-v1.js";
import { defaultSleep, withRetries, type OnRetry, type Sleep } from "./retry.js";

/** Time limit of one call (the wait call has its own, longer one). */
const DEFAULT_TIMEOUT_MS = 15_000;
/** The server holds a wait call up to 20 s; this leaves room for a slow network on top. */
const WAIT_TIMEOUT_MS = 35_000;
/** How long {@link Asks.waitForAnswer} waits when no `timeoutMs` is given. */
const DEFAULT_ANSWER_TIMEOUT_MS = 10 * 60_000;
/** The API's advice for a full wait capacity (429 / 5xx) and for a network error: treat it as pending, 5 s pause. */
const BUSY_PAUSE_MS = 5_000;
/** A pending answer without `retry_after_s` (the contract always sends one): never call again at once. */
const FALLBACK_PAUSE_MS = 1_000;
const PROGRESS_EVERY_MS = 60_000;

export interface BeepyOptions extends BeepyClientOptions {
  /** Time limit of one call in milliseconds; 15 000 when left out. */
  readonly timeoutMs?: number;
  /** Tries of one call in all (retries on network errors, 5xx, `429 rate_limited`); 3 when left out, 1 for none. */
  readonly maxTries?: number;
  /** Hears about each retry before its wait starts. */
  readonly onRetry?: OnRetry;
  /** Own sleep (tests); a `setTimeout` sleep when left out. */
  readonly sleep?: Sleep;
  /** Own clock in milliseconds (tests); `Date.now` when left out. */
  readonly now?: () => number;
  /** Makes the idempotency key of a write that was given none; `crypto.randomUUID()` when left out. */
  readonly newIdempotencyKey?: () => string;
}

/** Options of a read. */
export interface CallOptions {
  /** Ends the call early. */
  readonly signal?: AbortSignal;
}

/** Options of a write: the same key on a second call returns the stored answer of the first, so nothing is made twice. */
export interface WriteOptions extends CallOptions {
  readonly idempotencyKey?: string;
}

/** The answer to a write: the object, and whether it is the stored answer of an earlier call with the same key. */
export interface Written<T> {
  readonly data: T;
  /**
   * True when an earlier call with your own `idempotencyKey` already did this. Always false with the key the SDK makes:
   * a second try of the same call is not an earlier call. With your own key, a first try whose answer was lost cannot be
   * told from an earlier call, so it reads as true too. For `runs.start` it is also true when the run was already running.
   */
  readonly replayed: boolean;
}

/** One answer of the wait call: the ask now, and while it is pending, when to call again. */
export interface AskPoll {
  readonly ask: Ask;
  readonly retryAfterS: number | null;
}

/** How a wait ended: the ask's own end, the wait's deadline with the ask still open, or the caller's signal. */
export type WaitEnd = "answered" | "expired" | "cancelled" | "open" | "aborted";

export interface WaitResult {
  /** The ask as the API last sent it. */
  readonly ask: Ask;
  readonly end: WaitEnd;
}

export interface WaitForAnswerOptions extends CallOptions {
  /** How long to wait in milliseconds; 10 minutes when left out. The ask stays open in Beepy after it. */
  readonly timeoutMs?: number;
  /** Called every `progressEveryMs` of waiting with the time left (a progress line that keeps a CI log alive). */
  readonly onProgress?: (leftMs: number) => void;
  /** 60 000 when left out. */
  readonly progressEveryMs?: number;
  /** Tries of the final read at the deadline; the client's `maxTries` when left out. */
  readonly maxTries?: number;
  /** Hears about each retry of the final read; the client's `onRetry` when left out. */
  readonly onRetry?: OnRetry;
}

export interface KeyResource {
  /** The key this client signs with: its workspace, channels and scopes. */
  get(o?: CallOptions): Promise<KeyInfo>;
  /**
   * Revokes the key this client signs with. Every later call with it fails with `401`. It is done only when the API says
   * so (`204`), or when a second try finds the key gone because the answer to the first was lost.
   */
  revoke(o?: CallOptions): Promise<void>;
}

export interface PostsResource {
  create(post: PostCreate, o?: WriteOptions): Promise<Written<PostWriteResult>>;
  /** Marks a post as resolved (the problem it reported is over). Safe to repeat, so it takes no idempotency key. */
  resolve(postId: string, o?: CallOptions): Promise<Written<Post>>;
}

export interface ChannelsResource {
  /** One page of the API channels the key reaches; pass the page's `next_cursor` for the next. */
  list(cursor?: string | null, o?: CallOptions): Promise<ChannelPage>;
}

export interface AsksResource {
  create(ask: AskCreate, o?: WriteOptions): Promise<Written<Ask>>;
  /** An answer that is not this ask (another `id`, or no `id` or `status`) throws, here and in every wait. */
  get(askId: string, o?: CallOptions): Promise<Ask>;
  /** One wait call: held by the server while the ask is young, then the ask and when to call again. Not retried. */
  wait(askId: string, o?: CallOptions): Promise<AskPoll>;
  /**
   * Waits for the answer, paced by the server: call the wait, and while the ask is pending sleep the `retry_after_s` it
   * sends, then call again. A busy API (429, 5xx, no answer) counts as pending with a 5 s pause. At the deadline one
   * plain read gives the final state (an answer that came in the last second still counts). A refused call (401, 403,
   * 404 …) throws.
   */
  waitForAnswer(ask: Ask | string, o?: WaitForAnswerOptions): Promise<WaitResult>;
  /** {@link create} and then {@link waitForAnswer}. */
  createAndWait(
    ask: AskCreate,
    o?: WriteOptions & WaitForAnswerOptions,
  ): Promise<WaitResult & { readonly replayed: boolean }>;
}

export interface RunsResource {
  /** Starts a run; an answer for a run already running with this key counts as `replayed`. */
  start(run: RunStart, o?: WriteOptions): Promise<Written<Run>>;
  /** Keeps a run from going stale (an empty update). */
  heartbeat(runId: string, o?: CallOptions): Promise<void>;
  end(runId: string, end: RunEnd, o?: WriteOptions): Promise<Run>;
}

/** The Beepy API with resource methods, idempotency keys, retries and waiting for answers. */
export interface Beepy {
  readonly key: KeyResource;
  readonly posts: PostsResource;
  readonly channels: ChannelsResource;
  readonly asks: AsksResource;
  readonly runs: RunsResource;
  /** The typed HTTP client underneath, for calls without a resource method. */
  readonly client: BeepyClient;
}

type Result<T> = Promise<{ data?: T; error?: unknown; response: Response }>;

function isReplayed(response: Response): boolean {
  return response.headers.get("Idempotent-Replayed") === "true";
}

/**
 * The ask of an answer. A final `http_<status>` error when the body is not an ask with an `id` and a `status`, or not
 * the ask asked about (`askId`, null for a new ask; upper and lower case do not matter): else a wrong answer could read
 * as an approval.
 */
function checkedAsk(body: unknown, response: Response, askId: string | null): Ask {
  const { id, status } = (typeof body === "object" && body !== null ? body : {}) as {
    readonly id?: unknown;
    readonly status?: unknown;
  };
  const isAsk = typeof id === "string" && id !== "" && typeof status === "string" && status !== "";
  if (!isAsk || (askId !== null && id.toLowerCase() !== askId.toLowerCase()))
    throw toBeepyApiError(response, null);
  return body as Ask;
}

function endOf(ask: Ask): WaitEnd | null {
  return ask.status === "pending" ? null : ask.status;
}

function busy(error: unknown): boolean {
  if (error instanceof BeepyNetworkError) return true;
  return error instanceof BeepyApiError && (error.status === 429 || error.status >= 500);
}

/** Creates the Beepy API client with resource methods. */
export function createBeepy(options: BeepyOptions): Beepy {
  const client = createBeepyClient(options);
  const origin = checkedBaseUrl(options.baseUrl);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => Date.now());
  const newKey = options.newIdempotencyKey ?? (() => crypto.randomUUID());
  const retry = { maxTries: options.maxTries, sleep, onRetry: options.onRetry };

  const signalOf = (o: CallOptions | undefined, ms = timeoutMs) =>
    o?.signal === undefined
      ? AbortSignal.timeout(ms)
      : AbortSignal.any([AbortSignal.timeout(ms), o.signal]);

  /** One HTTP call: a network failure becomes a {@link BeepyNetworkError}, a non-2xx a `BeepyApiError`. */
  async function once<T>(request: () => Result<T>): Promise<{ data: T; response: Response }> {
    let result: Awaited<Result<T>>;
    try {
      result = await request();
    } catch (error) {
      throw new BeepyNetworkError(origin, networkReason(error));
    }
    if (!result.response.ok) throw toBeepyApiError(result.response, result.error);
    if (result.data === undefined) throw toBeepyApiError(result.response, null);
    return { data: result.data, response: result.response };
  }

  /**
   * One HTTP call that gives nothing back: done only on the status of the contract. Any other 2xx (a sign-in page, a
   * gateway's own JSON) did not come from the API. Call it with `parseAs: "text"`, so its body is never the reason.
   */
  async function nothing(done: 202 | 204, request: () => Result<unknown>): Promise<void> {
    let result: Awaited<Result<unknown>>;
    try {
      result = await request();
    } catch (error) {
      throw new BeepyNetworkError(origin, networkReason(error));
    }
    if (result.response.status !== done) throw toBeepyApiError(result.response, result.error);
  }

  const read = <T>(request: () => Result<T>) =>
    withRetries(async () => (await once(request)).data, retry);

  /** `callersKey`: only then can the stored answer be that of an earlier call, not of this call's own first try. */
  const write = <T>(
    callersKey: boolean,
    request: () => Result<T>,
    check: (data: T, response: Response) => T = (data) => data,
  ) =>
    withRetries(async () => {
      const { data, response } = await once(request);
      return { data: check(data, response), replayed: callersKey && isReplayed(response) };
    }, retry);

  const key: KeyResource = {
    get: (o) => read(() => client.GET("/v1/key", { signal: signalOf(o) })),
    revoke(o) {
      let tries = 0;
      return withRetries(async () => {
        tries += 1;
        try {
          await nothing(204, () =>
            client.POST("/v1/key/revoke", { parseAs: "text", signal: signalOf(o) }),
          );
        } catch (error) {
          // The first try did it and its answer was lost.
          const gone = error instanceof BeepyApiError && error.code === "invalid_api_key";
          if (!(gone && error.status === 401 && tries > 1)) throw error;
        }
      }, retry);
    },
  };

  const posts: PostsResource = {
    create(post, o) {
      const idem = o?.idempotencyKey ?? newKey();
      return write(o?.idempotencyKey !== undefined, () =>
        client.POST("/v1/posts", {
          body: post,
          params: { header: { "Idempotency-Key": idem } },
          signal: signalOf(o),
        }),
      );
    },
    resolve(postId, o) {
      return write(false, () =>
        client.POST("/v1/posts/{post_id}/resolve", {
          params: { path: { post_id: postId } },
          signal: signalOf(o),
        }),
      );
    },
  };

  const channels: ChannelsResource = {
    list: (cursor, o) =>
      read(() =>
        client.GET("/v1/channels", {
          params: {
            query: {
              type: "api",
              limit: 100,
              ...(cursor === null || cursor === undefined ? {} : { cursor }),
            },
          },
          signal: signalOf(o),
        }),
      ),
  };

  async function waitOnce(askId: string, o?: CallOptions): Promise<AskPoll> {
    const { data, response } = await once(() =>
      client.GET("/v1/asks/{ask_id}/wait", {
        params: { path: { ask_id: askId } },
        signal: signalOf(o, WAIT_TIMEOUT_MS),
      }),
    );
    const ask = checkedAsk(data, response, askId);
    const header = Number(response.headers.get("Retry-After") ?? "");
    const retryAfterS =
      ask.retry_after_s ?? (Number.isInteger(header) && header > 0 ? header : null);
    return { ask, retryAfterS };
  }

  const getAsk = (askId: string, o?: CallOptions) =>
    once(() =>
      client.GET("/v1/asks/{ask_id}", { params: { path: { ask_id: askId } }, signal: signalOf(o) }),
    ).then(({ data, response }) => checkedAsk(data, response, askId));

  async function waitForAnswer(
    start: Ask | string,
    o: WaitForAnswerOptions = {},
  ): Promise<WaitResult> {
    const startedAt = now();
    const deadline = startedAt + (o.timeoutMs ?? DEFAULT_ANSWER_TIMEOUT_MS);
    const every = o.progressEveryMs ?? PROGRESS_EVERY_MS;
    const stop = o.signal;
    const stopped = () => stop?.aborted === true;
    const askId = typeof start === "string" ? start : start.id;
    let current: Ask | null = typeof start === "string" ? null : start;
    let shown = 0;

    const tick = () => {
      const at = now();
      const steps = Math.floor((at - startedAt) / every);
      if (steps > shown && at < deadline) {
        shown = steps;
        o.onProgress?.(deadline - at);
      }
    };

    /** Sleeps in pieces that end on each progress step, never past the deadline, and wakes at once on abort. */
    const pause = async (ms: number) => {
      let left = ms;
      while (left > 0 && !stopped()) {
        const at = now();
        const toStep = every - ((at - startedAt) % every);
        const step = Math.min(left, toStep, deadline - at);
        if (step <= 0) return;
        await sleep(step, stop);
        left -= step;
        tick();
      }
    };

    for (;;) {
      if (stopped() && current !== null) return { ask: current, end: "aborted" };
      if (current !== null) {
        const end = endOf(current);
        if (end !== null) return { ask: current, end };
      }
      const left = deadline - now();
      if (left <= 0 || stopped()) break;
      const deadlineSignal = AbortSignal.timeout(left);
      const signal = stop === undefined ? deadlineSignal : AbortSignal.any([stop, deadlineSignal]);
      let pauseMs: number;
      try {
        const answer = await waitOnce(askId, { signal });
        current = answer.ask;
        pauseMs = answer.retryAfterS === null ? FALLBACK_PAUSE_MS : answer.retryAfterS * 1000;
      } catch (error) {
        if (stopped() && current !== null) return { ask: current, end: "aborted" };
        if (deadlineSignal.aborted || stopped()) break;
        if (!busy(error)) throw error;
        pauseMs = BUSY_PAUSE_MS;
      }
      tick();
      if (current === null || endOf(current) === null) await pause(pauseMs);
    }
    const final = await withRetries(() => getAsk(askId), {
      maxTries: o.maxTries ?? options.maxTries,
      sleep,
      onRetry: o.onRetry ?? options.onRetry,
    });
    return { ask: final, end: endOf(final) ?? (stopped() ? "aborted" : "open") };
  }

  const asks: AsksResource = {
    create(ask, o) {
      const idem = o?.idempotencyKey ?? newKey();
      return write(
        o?.idempotencyKey !== undefined,
        () =>
          client.POST("/v1/asks", {
            body: ask,
            params: { header: { "Idempotency-Key": idem } },
            signal: signalOf(o),
          }),
        (data, response) => checkedAsk(data, response, null),
      );
    },
    get: (askId, o) => withRetries(() => getAsk(askId, o), retry),
    wait: waitOnce,
    waitForAnswer,
    async createAndWait(ask, o = {}) {
      const created = await asks.create(ask, o);
      const result = await waitForAnswer(created.data, o);
      return { ...result, replayed: created.replayed };
    },
  };

  const runs: RunsResource = {
    start(run, o) {
      const idem = o?.idempotencyKey ?? newKey();
      return withRetries(async () => {
        const { data, response } = await once(() =>
          client.POST("/v1/runs", {
            body: run,
            params: { header: { "Idempotency-Key": idem } },
            signal: signalOf(o),
          }),
        );
        const replayed =
          response.status === 200 || (o?.idempotencyKey !== undefined && isReplayed(response));
        return { data, replayed };
      }, retry);
    },
    heartbeat: (runId, o) =>
      withRetries(
        () =>
          nothing(202, () =>
            client.PATCH("/v1/runs/{run}", {
              params: { path: { run: runId } },
              body: {},
              parseAs: "text",
              signal: signalOf(o),
            }),
          ),
        retry,
      ),
    end(runId, end, o) {
      const idem = o?.idempotencyKey ?? newKey();
      return read(() =>
        client.POST("/v1/runs/{run}/end", {
          body: end,
          params: { path: { run: runId }, header: { "Idempotency-Key": idem } },
          signal: signalOf(o),
        }),
      );
    },
  };

  return { key, posts, channels, asks, runs, client };
}
