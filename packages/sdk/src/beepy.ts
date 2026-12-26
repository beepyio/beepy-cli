// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { drop, readAnswer } from "./answer.js";
import {
  checkDetailLines,
  checkId,
  checkIdempotencyKey,
  checkSignal,
  checkTimeLimit,
  checkWaitLimit,
  jsonBody,
  jsonText,
} from "./arguments.js";
import {
  createBeepyClient,
  checkedBaseUrl,
  type BeepyClient,
  type BeepyClientOptions,
} from "./client.js";
import {
  BeepyApiError,
  BeepyDetailsError,
  BeepyNetworkError,
  reasonOf,
  retryAfterHeader,
  toBeepyApiError,
  UNCLEAR,
} from "./errors.js";
import type {
  Ask,
  AskCreate,
  AskPage,
  AskStatus,
  Channel,
  ChannelPage,
  ChannelType,
  KeyInfo,
  Post,
  PostCreate,
  PostPage,
  PostStatus,
  PostWriteResult,
  Run,
  RunEnd,
  RunStart,
  RunUpdate,
  Tone,
} from "./generated/public-v1.js";
import {
  checkMethod,
  checkPath,
  checkRequest,
  queryText,
  rawResponse,
  type RawRequest,
  type RawResponse,
} from "./raw-request.js";
import { defaultSleep, MAX_TRIES, withRetries, type OnRetry, type Sleep } from "./retry.js";
import {
  isAsk,
  isAskPage,
  isChannel,
  isChannelPage,
  isKeyInfo,
  isObject,
  isPost,
  isPostPage,
  isPostWriteResult,
  isRun,
  type Guard,
} from "./shapes.js";
import { isSameAsk, showsSentDetails } from "./same-ask.js";
import { startLimit, untilAbort } from "./timer.js";

/** Time limit of one try of a call (the wait call has its own, longer one). */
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
/** The read at the end of a wait, all its tries together: a wait ends at most this long after its time limit. */
const LAST_READ_MS = 10_000;
/** The cancel of an ask that does not show what was sent, all its tries together. */
const TAKE_BACK_MS = 10_000;

export interface BeepyOptions extends BeepyClientOptions {
  /** Time limit of one try of a call in milliseconds; 15 000 when left out. Each try has the whole limit. */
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
  /** Ends the call at once, without another try: it throws a `BeepyNetworkError` with the reason `aborted`. */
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

/** Filters of {@link ChannelsResource.list}. */
export interface ChannelListParams {
  readonly type?: ChannelType;
  /** Channels per page. */
  readonly limit?: number;
  /** `next_cursor` of the page before. */
  readonly cursor?: string | null;
}

/** Filters of {@link PostsResource.list}. Only those given are sent. */
export interface PostListParams {
  readonly channel_id?: string;
  readonly status?: PostStatus;
  /** `self`: only what this key sent. */
  readonly sender?: "self" | "any";
  readonly collapse_key?: string;
  /** Only posts that carry every one of these tags. */
  readonly tag?: readonly string[];
  readonly tone?: Tone;
  /** Posts per page. */
  readonly limit?: number;
  /** `next_cursor` of the page before. */
  readonly cursor?: string | null;
}

/** Filters of {@link AsksResource.list}. Only those given are sent. */
export interface AskListParams {
  /** The `ref` you gave the ask. */
  readonly ref?: string;
  readonly status?: AskStatus;
  readonly channel_id?: string;
  /** Asks per page. */
  readonly limit?: number;
  /** `next_cursor` of the page before. */
  readonly cursor?: string | null;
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
  /**
   * How long to wait in milliseconds; 10 minutes when left out. The ask stays open in Beepy after it. With 0 or less the
   * ask is read once; `Infinity` waits until the ask ends.
   */
  readonly timeoutMs?: number;
  /** Called every `progressEveryMs` of waiting with the time left (a progress line that keeps a CI log alive). */
  readonly onProgress?: (leftMs: number) => void;
  /** 60 000 when left out. */
  readonly progressEveryMs?: number;
  /** Tries of the final read at the deadline, all within 10 s; 1 when left out. */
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
  get(postId: string, o?: CallOptions): Promise<Post>;
  /** One page of posts; pass the page's `next_cursor` as `cursor` for the next. */
  list(query?: PostListParams, o?: CallOptions): Promise<PostPage>;
  /** Marks a post as resolved (the problem it reported is over). Safe to repeat, so it takes no idempotency key. */
  resolve(postId: string, o?: CallOptions): Promise<Written<Post>>;
  /**
   * Takes back a post this key sent: it leaves every list, and a pending ask on it is cancelled. On the Free plan its
   * content is gone for good. Safe to repeat. It is done only when the API says so (`204`).
   */
  retract(postId: string, o?: CallOptions): Promise<void>;
}

export interface ChannelsResource {
  get(channelId: string, o?: CallOptions): Promise<Channel>;
  /**
   * One page of the API channels the key reaches; pass the page's `next_cursor` for the next. With an object, exactly
   * the filters it holds are sent: `list({})` lists channels of every type.
   */
  list(query?: ChannelListParams | string | null, o?: CallOptions): Promise<ChannelPage>;
}

export interface AsksResource {
  /**
   * Makes the ask. With `details`, the ask that comes back must show exactly what was sent; else it is canceled, and the
   * call throws a `BeepyDetailsError` with that ask.
   */
  create(ask: AskCreate, o?: WriteOptions): Promise<Written<Ask>>;
  /** An answer that is not this ask (another `id`, or no `id` or `status`) throws, here and in every wait. */
  get(askId: string, o?: CallOptions): Promise<Ask>;
  /** One page of asks; pass the page's `next_cursor` as `cursor` for the next. */
  list(query?: AskListParams, o?: CallOptions): Promise<AskPage>;
  /**
   * Cancels a pending ask this key made, and returns it. Safe to repeat. An ask that has ended is a `BeepyApiError` with
   * the code `ask_already_answered` or `ask_expired`, and the ask in `problem.ask`.
   */
  cancel(askId: string, o?: CallOptions): Promise<Ask>;
  /** One wait call: held by the server while the ask is young, then the ask and when to call again. Not retried. */
  wait(askId: string, o?: CallOptions): Promise<AskPoll>;
  /**
   * Waits for the answer, paced by the server: call the wait, and while the ask is pending sleep the `retry_after_s` it
   * sends, then call again. A busy API (429, 5xx, no answer) counts as pending with a 5 s pause. At the deadline one
   * plain read of at most 10 s gives the final state (an answer that came in the last second still counts); its error is
   * thrown. A refused call (401, 403, 404 …) or a redirect throws at once.
   */
  waitForAnswer(ask: Ask | string, o?: WaitForAnswerOptions): Promise<WaitResult>;
  /**
   * {@link create} and then {@link waitForAnswer}. When it throws, the ask may have been made and still be open in
   * Beepy, and the error does not name it. To keep its ID, call `create` and then `waitForAnswer`.
   */
  createAndWait(
    ask: AskCreate,
    o?: WriteOptions & WaitForAnswerOptions,
  ): Promise<WaitResult & { readonly replayed: boolean }>;
}

export interface RunsResource {
  /** Starts a run; an answer for a run already running with this key counts as `replayed`. */
  start(run: RunStart, o?: WriteOptions): Promise<Written<Run>>;
  /** `run` is the run's ID or its `run_key`, here and below; a key that reaches several channels needs the ID. */
  get(run: string, o?: CallOptions): Promise<Run>;
  /** Reports a step or the progress. Only the fields given are sent. */
  update(run: string, update: RunUpdate, o?: CallOptions): Promise<void>;
  /** Keeps a run from going stale (an empty update). */
  heartbeat(runId: string, o?: CallOptions): Promise<void>;
  /** The ended run, with `replayed` as in {@link Written}. */
  end(runId: string, end: RunEnd, o?: WriteOptions): Promise<Run & { readonly replayed: boolean }>;
}

/** The Beepy API with resource methods, idempotency keys, retries and waiting for answers. */
export interface Beepy {
  readonly key: KeyResource;
  readonly posts: PostsResource;
  readonly channels: ChannelsResource;
  readonly asks: AsksResource;
  readonly runs: RunsResource;
  /**
   * Calls any operation of the API, also one without a method here, with the same key, time limit and errors. `path`
   * starts with `/v1/`, its parts percent-encoded. A `GET` and a `DELETE` are tried again like every other call, any
   * other method only with an `idempotencyKey`. What the answer holds is not checked.
   */
  request(method: string, path: string, o?: RawRequest): Promise<RawResponse>;
  /** The typed HTTP client underneath. Unlike {@link Beepy.request} it does not try again or throw for an HTTP error. */
  readonly client: BeepyClient;
}

type Result<T> = Promise<{ data?: T; error?: unknown; response: Response }>;

/** The limits of one try of a call: its own time, a limit around it, and the status that alone tells its end. */
interface CallLimits {
  readonly ms?: number;
  readonly within?: AbortSignal | undefined;
  readonly done?: number | null;
}

/** What each call hands to the client: its signal, and the `fetch` that reads the answer. */
interface Via {
  readonly signal: AbortSignal;
  readonly fetch: (request: Request) => Promise<Response>;
}

/** The client underneath, for a path and a method the contract's types need not know. */
interface AnyClient {
  request(method: string, path: string, init: object): Result<unknown>;
}

function isReplayed(response: Response): boolean {
  return response.headers.get("Idempotent-Replayed") === "true";
}

/** The body of an answer when it is what the call returns; else a final `http_<status>` error: Beepy did not send it. */
function checked<T>(isType: Guard<T>, body: unknown, response: Response): T {
  if (!isType(body)) throw toBeepyApiError(response, null);
  return body;
}

const isFilled = (value: unknown) => typeof value === "string" && value !== "";

/** An answer about one thing names it: without an `id` a gateway's own JSON would read as done. */
function checkedWithId<T extends { readonly id: string }>(
  isType: Guard<T>,
  body: unknown,
  response: Response,
): T {
  const data = checked(isType, body, response);
  if (!isFilled(data.id)) throw toBeepyApiError(response, null);
  return data;
}

/**
 * The ask of an answer. It needs a `status`, and must be the ask asked about (`askId`, null for a new ask; upper and
 * lower case do not matter): else a wrong answer could read as an approval.
 */
function checkedAsk(body: unknown, response: Response, askId: string | null): Ask {
  const ask = checkedWithId(isAsk, body, response);
  const other = askId !== null && ask.id.toLowerCase() !== askId.toLowerCase();
  if (other || !isFilled(ask.status)) throw toBeepyApiError(response, null);
  return ask;
}

function endOf(ask: Ask): WaitEnd | null {
  return ask.status === "pending" ? null : ask.status;
}

function busy(error: unknown): boolean {
  // A redirect answers the same every time.
  if (error instanceof BeepyNetworkError) return error.reason !== "redirect";
  return error instanceof BeepyApiError && (error.status === 429 || error.status >= 500);
}

/** The client's options that have no other check, each a `TypeError` before any request. */
function checkOptions(options: BeepyOptions): void {
  if (options.timeoutMs !== undefined) checkTimeLimit("timeoutMs", options.timeoutMs);
}

/** Creates the Beepy API client with resource methods. */
export function createBeepy(options: BeepyOptions): Beepy {
  checkOptions(options);
  const client = createBeepyClient(options);
  const origin = checkedBaseUrl(options.baseUrl);
  const apiKey = options.apiKey.trim();
  const plainFetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => Date.now());
  const newKey = options.newIdempotencyKey ?? (() => crypto.randomUUID());

  const retrying = <T>(action: () => Promise<T>, o: CallOptions | undefined) =>
    withRetries(action, {
      maxTries: options.maxTries,
      sleep,
      onRetry: options.onRetry,
      signal: o?.signal,
    });

  /** The key of one write: the caller's own, or a new one, the same on every try. */
  const keyOf = (o: WriteOptions | undefined): string => {
    const idempotencyKey = o?.idempotencyKey ?? newKey();
    checkIdempotencyKey(idempotencyKey);
    return idempotencyKey;
  };

  /**
   * One HTTP call: no answer becomes a {@link BeepyNetworkError}. `done` is the status that alone tells the end of a call
   * that gives nothing back; its body is not read, but let go of at the end. `within` is the signal of a limit around
   * several calls.
   */
  async function send<T>(
    request: (via: Via) => Result<T>,
    o: CallOptions | undefined,
    { ms = timeoutMs, within, done = null }: CallLimits = {},
  ): Promise<{ data?: T; error?: unknown; response: Response }> {
    checkSignal(o?.signal);
    const stopped = () => o?.signal?.aborted === true;
    if (stopped()) throw new BeepyNetworkError(origin, "aborted");
    const seen: { answer?: Response; step: keyof typeof UNCLEAR } = { step: "building" };
    const limit = startLimit(ms, o?.signal, within);
    try {
      const call = request({
        signal: limit.signal,
        fetch: async (r) => {
          seen.step = "sending";
          const response = await plainFetch(r);
          seen.step = "reading";
          return (seen.answer = await readAnswer(response, origin, done, limit.signal));
        },
      });
      const result = await untilAbort(limit.signal, call);
      // A middleware may have put a clone, with a body of its own, in its place.
      if (result.response.status === done) drop(result.response.body);
      return result;
    } catch (error) {
      if (error instanceof BeepyApiError || error instanceof BeepyNetworkError) throw error;
      // The answer is there, but it is no JSON: a sign-in page, or a gateway's text.
      if (seen.answer !== undefined && error instanceof SyntaxError)
        throw toBeepyApiError(seen.answer, null);
      // An own `fetch` may quote the header it was given.
      const reason = stopped()
        ? "aborted"
        : reasonOf(error, UNCLEAR[seen.step]).replaceAll(apiKey, "<key>");
      throw new BeepyNetworkError(origin, reason);
    } finally {
      if (seen.answer?.status === done) drop(seen.answer.body);
      limit.end();
    }
  }

  /** One HTTP call that gives an object back: anything but a 2xx with one is a `BeepyApiError`. */
  async function once(
    request: (via: Via) => Result<unknown>,
    o: CallOptions | undefined,
    limits?: CallLimits,
  ): Promise<{ data: unknown; response: Response }> {
    const { data, error, response } = await send(request, o, limits);
    if (!response.ok) throw toBeepyApiError(response, error);
    if (!isObject(data)) throw toBeepyApiError(response, null);
    return { data, response };
  }

  /**
   * One HTTP call that gives nothing back: done only on the status of the contract. Any other 2xx (a sign-in page, a
   * gateway's own JSON) did not come from the API. Call it with `parseAs: "stream"`, so its body is never read.
   */
  async function nothing(
    done: 202 | 204,
    request: (via: Via) => Result<unknown>,
    o: CallOptions | undefined,
  ): Promise<void> {
    const { error, response } = await send(request, o, { done });
    if (response.status !== done) throw toBeepyApiError(response, error);
  }

  const read = <T>(
    request: (via: Via) => Result<unknown>,
    check: (data: unknown, response: Response) => T,
    o: CallOptions | undefined,
  ) =>
    retrying(async () => {
      const { data, response } = await once(request, o);
      return check(data, response);
    }, o);

  /** Only with the caller's own key can the stored answer be that of an earlier call, not of this call's first try. */
  const write = <T>(
    request: (via: Via) => Result<unknown>,
    check: (data: unknown, response: Response) => T,
    o: WriteOptions | undefined,
  ) =>
    read(
      request,
      (data, response) => ({
        data: check(data, response),
        replayed: o?.idempotencyKey !== undefined && isReplayed(response),
      }),
      o,
    );

  /** A page of what the filters let through. */
  const page = <T>(
    path: "/v1/posts" | "/v1/asks",
    isPage: Guard<T>,
    query: object = {},
    o: CallOptions | undefined,
  ) => {
    const search = queryText(query);
    return read(
      (via) => client.GET(path, { ...via, params: { query }, querySerializer: () => search }),
      (data, response) => checked(isPage, data, response),
      o,
    );
  };

  async function request(
    method: string,
    path: string,
    options: RawRequest = {},
  ): Promise<RawResponse> {
    checkRequest(options);
    const { query, json, idempotencyKey, signal } = options;
    checkMethod(method);
    checkPath(path);
    const search = queryText(query);
    if (idempotencyKey !== undefined) checkIdempotencyKey(idempotencyKey);
    const body = json === undefined || json === null ? undefined : jsonText(json);
    if (body !== undefined && (method === "GET" || method === "HEAD")) {
      throw new TypeError(`a ${method} cannot carry a body: use the option query`);
    }
    const o = signal === undefined ? {} : { signal };
    const call = async () => {
      const { data, error, response } = await send(
        (via) =>
          (client as unknown as AnyClient).request(method, path, {
            ...via,
            params: {
              query,
              header: idempotencyKey === undefined ? {} : { "Idempotency-Key": idempotencyKey },
            },
            querySerializer: () => search,
            ...(body === undefined ? {} : { body: json, bodySerializer: () => body }),
            parseAs: "text",
          }),
        o,
      );
      if (!response.ok) throw toBeepyApiError(response, error);
      return rawResponse(response, data);
    };
    // Without a key, a second try of a write could do it twice.
    const repeatable = method === "GET" || method === "DELETE" || idempotencyKey !== undefined;
    return repeatable ? retrying(call, o) : call();
  }

  const key: KeyResource = {
    get: (o) =>
      read(
        (via) => client.GET("/v1/key", { ...via }),
        (data, response) => checked(isKeyInfo, data, response),
        o,
      ),
    revoke(o) {
      let tries = 0;
      return retrying(async () => {
        tries += 1;
        try {
          await nothing(
            204,
            (via) => client.POST("/v1/key/revoke", { ...via, parseAs: "stream" }),
            o,
          );
        } catch (error) {
          // The first try did it and its answer was lost.
          const gone = error instanceof BeepyApiError && error.code === "invalid_api_key";
          if (!(gone && error.status === 401 && tries > 1)) throw error;
        }
      }, o);
    },
  };

  const posts: PostsResource = {
    async create(post, o) {
      const idempotencyKey = keyOf(o);
      const json = jsonBody("post", post);
      return write(
        (via) =>
          client.POST("/v1/posts", {
            ...via,
            body: post,
            bodySerializer: () => json,
            params: { header: { "Idempotency-Key": idempotencyKey } },
          }),
        (data, response) => checkedWithId(isPostWriteResult, data, response),
        o,
      );
    },
    async get(postId, o) {
      checkId("postId", postId);
      return read(
        (via) =>
          client.GET("/v1/posts/{post_id}", { ...via, params: { path: { post_id: postId } } }),
        (data, response) => checked(isPost, data, response),
        o,
      );
    },
    list: async (query, o) => page("/v1/posts", isPostPage, query, o),
    async retract(postId, o) {
      checkId("postId", postId);
      await retrying(
        () =>
          nothing(
            204,
            (via) =>
              client.DELETE("/v1/posts/{post_id}", {
                ...via,
                params: { path: { post_id: postId } },
                parseAs: "stream",
              }),
            o,
          ),
        o,
      );
    },
    async resolve(postId, o) {
      checkId("postId", postId);
      // It takes no key, so its answer is never that of an earlier call.
      return write(
        (via) =>
          client.POST("/v1/posts/{post_id}/resolve", {
            ...via,
            params: { path: { post_id: postId } },
          }),
        (data, response) => checkedWithId(isPost, data, response),
        o?.signal === undefined ? {} : { signal: o.signal },
      );
    },
  };

  const channels: ChannelsResource = {
    async get(channelId, o) {
      checkId("channelId", channelId);
      return read(
        (via) =>
          client.GET("/v1/channels/{channel_id}", {
            ...via,
            params: { path: { channel_id: channelId } },
          }),
        (data, response) => checked(isChannel, data, response),
        o,
      );
    },
    list(query, o) {
      const { cursor, ...filters }: ChannelListParams =
        typeof query === "object" && query !== null
          ? query
          : { type: "api", limit: 100, cursor: query ?? null };
      return read(
        (via) =>
          client.GET("/v1/channels", {
            ...via,
            params: {
              query: { ...filters, ...(cursor === null || cursor === undefined ? {} : { cursor }) },
            },
          }),
        (data, response) => checked(isChannelPage, data, response),
        o,
      );
    },
  };

  async function waitOnce(askId: string, o?: CallOptions, within?: AbortSignal): Promise<AskPoll> {
    checkId("askId", askId);
    const { data, response } = await once(
      (via) =>
        client.GET("/v1/asks/{ask_id}/wait", { ...via, params: { path: { ask_id: askId } } }),
      o,
      { ms: WAIT_TIMEOUT_MS, within },
    );
    const ask = checkedAsk(data, response, askId);
    const header = retryAfterHeader(response.headers);
    const retryAfterS = ask.retry_after_s ?? (header !== null && header > 0 ? header : null);
    return { ask, retryAfterS };
  }

  const getAsk = async (askId: string, o?: CallOptions, within?: AbortSignal): Promise<Ask> => {
    checkId("askId", askId);
    const { data, response } = await once(
      (via) => client.GET("/v1/asks/{ask_id}", { ...via, params: { path: { ask_id: askId } } }),
      o,
      { within },
    );
    return checkedAsk(data, response, askId);
  };

  /** The read at the end of a wait: one try unless the caller asks for more, all of them within one time limit. */
  async function lastRead(
    askId: string,
    o: WaitForAnswerOptions,
    current: Ask | null,
  ): Promise<WaitResult> {
    // Stopped before any answer came: this read is what gives the caller the ask, so the signal does not end it.
    const stop = o.signal?.aborted === true ? undefined : o.signal;
    const limit = startLimit(Math.min(timeoutMs, LAST_READ_MS), stop);
    try {
      const ask = await withRetries(
        () => getAsk(askId, stop === undefined ? {} : { signal: stop }, limit.signal),
        {
          maxTries: o.maxTries ?? 1,
          sleep,
          onRetry: o.onRetry ?? options.onRetry,
          signal: limit.signal,
        },
      );
      return { ask, end: endOf(ask) ?? (o.signal?.aborted === true ? "aborted" : "open") };
    } catch (error) {
      if (stop?.aborted === true && current !== null) return { ask: current, end: "aborted" };
      throw error;
    } finally {
      limit.end();
    }
  }

  async function waitForAnswer(
    start: Ask | string,
    o: WaitForAnswerOptions = {},
  ): Promise<WaitResult> {
    const limitMs = o.timeoutMs ?? DEFAULT_ANSWER_TIMEOUT_MS;
    checkWaitLimit("timeoutMs", limitMs);
    const startedAt = now();
    const deadline = startedAt + limitMs;
    const wanted = o.progressEveryMs ?? PROGRESS_EVERY_MS;
    const every = wanted > 0 ? wanted : PROGRESS_EVERY_MS;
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
      if (left <= 0 || stopped()) return lastRead(askId, o, current);
      const limit = startLimit(left);
      let pauseMs: number;
      try {
        const own = stop === undefined ? {} : { signal: stop };
        const answer = await waitOnce(askId, own, limit.signal);
        current = answer.ask;
        const { retryAfterS } = answer;
        // 0 or less would call again without a pause.
        pauseMs = retryAfterS !== null && retryAfterS > 0 ? retryAfterS * 1000 : FALLBACK_PAUSE_MS;
      } catch (error) {
        if (stopped() && current !== null) return { ask: current, end: "aborted" };
        if (error instanceof TypeError) throw error;
        if (limit.signal.aborted || stopped()) return await lastRead(askId, o, current);
        if (!busy(error)) throw error;
        pauseMs = BUSY_PAUSE_MS;
      } finally {
        limit.end();
      }
      tick();
      if (current === null || endOf(current) === null) await pause(pauseMs);
    }
  }

  const cancelAsk = async (askId: string, o?: CallOptions): Promise<Ask> => {
    const { data, response } = await once(
      (via) => client.DELETE("/v1/asks/{ask_id}", { ...via, params: { path: { ask_id: askId } } }),
      o,
    );
    return checkedAsk(data, response, askId);
  };

  /** Cancels a pending ask nobody may say yes to, and returns it as it is then. Never throws. */
  async function takeBack(ask: Ask): Promise<Ask> {
    if (ask.status !== "pending") return ask;
    const limit = startLimit(TAKE_BACK_MS);
    const { signal } = limit;
    try {
      // The caller's own signal does not end it, nor does a client that makes one try only: it is safe to repeat.
      return await withRetries(() => cancelAsk(ask.id, { signal }), {
        maxTries: MAX_TRIES,
        sleep,
        signal,
      });
    } catch (error) {
      const ended = error instanceof BeepyApiError ? error.problem?.ask : null;
      return ended?.id === ask.id && isFilled(ended.status) ? ended : ask;
    } finally {
      limit.end();
    }
  }

  const asks: AsksResource = {
    async create(ask, o) {
      const idempotencyKey = keyOf(o);
      const json = jsonBody("ask", ask);
      const sent: unknown = JSON.parse(json);
      checkDetailLines(sent);
      const written = await write(
        (via) =>
          client.POST("/v1/asks", {
            ...via,
            body: ask,
            bodySerializer: () => json,
            params: { header: { "Idempotency-Key": idempotencyKey } },
          }),
        (data, response) => {
          const created = checkedAsk(data, response, null);
          if (!isSameAsk(sent, created)) throw toBeepyApiError(response, null);
          return { created, response };
        },
        o,
      );
      const { created, response } = written.data;
      if (!showsSentDetails(sent, created)) {
        const requestId = response.headers.get("X-Request-Id");
        throw new BeepyDetailsError(response.status, requestId, await takeBack(created));
      }
      return { data: created, replayed: written.replayed };
    },
    get: (askId, o) => retrying(() => getAsk(askId, o), o),
    list: async (query, o) => page("/v1/asks", isAskPage, query, o),
    async cancel(askId, o) {
      checkId("askId", askId);
      return retrying(() => cancelAsk(askId, o), o);
    },
    wait: (askId, o) => waitOnce(askId, o),
    waitForAnswer,
    async createAndWait(ask, o = {}) {
      // Before the ask is made: a wait that cannot start would leave it open on a phone.
      if (o.timeoutMs !== undefined) checkWaitLimit("timeoutMs", o.timeoutMs);
      const created = await asks.create(ask, o);
      const result = await waitForAnswer(created.data, o);
      return { ...result, replayed: created.replayed };
    },
  };

  /** Done only on `202`. `name` is what the caller knows the ID as. */
  async function updateRun(name: string, run: string, update: RunUpdate, o?: CallOptions) {
    checkId(name, run);
    const json = jsonBody("update", update);
    await retrying(
      () =>
        nothing(
          202,
          (via) =>
            client.PATCH("/v1/runs/{run}", {
              ...via,
              params: { path: { run } },
              body: update,
              bodySerializer: () => json,
              parseAs: "stream",
            }),
          o,
        ),
      o,
    );
  }

  const runs: RunsResource = {
    async start(run, o) {
      const idempotencyKey = keyOf(o);
      const json = jsonBody("run", run);
      return read(
        (via) =>
          client.POST("/v1/runs", {
            ...via,
            body: run,
            bodySerializer: () => json,
            params: { header: { "Idempotency-Key": idempotencyKey } },
          }),
        (body, response) => {
          const data = checkedWithId(isRun, body, response);
          const replayed =
            response.status === 200 || (o?.idempotencyKey !== undefined && isReplayed(response));
          return { data, replayed };
        },
        o,
      );
    },
    async get(run, o) {
      checkId("run", run);
      return read(
        (via) => client.GET("/v1/runs/{run}", { ...via, params: { path: { run } } }),
        (data, response) => checked(isRun, data, response),
        o,
      );
    },
    update: async (run, update, o) => updateRun("run", run, update, o),
    heartbeat: async (runId, o) => updateRun("runId", runId, {}, o),
    async end(runId, end, o) {
      checkId("runId", runId);
      const idempotencyKey = keyOf(o);
      const json = jsonBody("end", end);
      const { data, replayed } = await write(
        (via) =>
          client.POST("/v1/runs/{run}/end", {
            ...via,
            body: end,
            bodySerializer: () => json,
            params: { path: { run: runId }, header: { "Idempotency-Key": idempotencyKey } },
          }),
        (body, response) => checkedWithId(isRun, body, response),
        o,
      );
      return { ...data, replayed };
    },
  };

  return { key, posts, channels, asks, runs, request, client };
}
