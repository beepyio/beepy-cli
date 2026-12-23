// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { BeepyApiError, BeepyNetworkError } from "./errors.js";
import { MAX_TIMER_MS } from "./timer.js";

/** Default number of tries of one call, all with the same idempotency key. */
export const MAX_TRIES = 3;
/** A `Retry-After` longer than this is not waited for: the error is thrown instead. */
const MAX_WAIT_S = 10;
const BACKOFF_S = [1, 2];

/** Sleeps `ms`, waking early when `signal` aborts. */
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

/** One timer; longer than {@link MAX_TIMER_MS} it would fire at once. */
const nap = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });

/** A `setTimeout` sleep of any length that ends at once when `signal` aborts. */
export const defaultSleep: Sleep = async (ms, signal) => {
  let left = ms;
  for (; left > MAX_TIMER_MS && signal?.aborted !== true; left -= MAX_TIMER_MS) {
    await nap(MAX_TIMER_MS, signal);
  }
  await nap(left, signal);
};

/** A network failure that would come again: a redirect, or the caller's own signal. */
const FINAL_REASONS = new Set(["redirect", "aborted"]);

/**
 * Seconds to wait before calling again, or null when the error is final. Only failures a second call can fix: no
 * answer (network, but not a redirect), a 5xx (never `feature_paused`: that is a pause, not an outage),
 * `429 rate_limited`, a `429` without a problem (a gateway's own: the request was not handled) and
 * `409 idempotency_in_progress`. A quota (`limit_exceeded`) or any other 4xx is final. `Retry-After` is honored when
 * the API sends it; a wait over 10 s is not waited for.
 */
export function retryDelayS(error: unknown, attempt: number): number | null {
  const fallback = BACKOFF_S[Math.min(attempt - 1, BACKOFF_S.length - 1)] ?? 1;
  if (error instanceof BeepyNetworkError) return FINAL_REASONS.has(error.reason) ? null : fallback;
  if (!(error instanceof BeepyApiError)) return null;
  const { code } = error;
  if (code === "feature_paused") return null;
  const transient =
    error.status >= 500 ||
    (error.status === 429 && (code === "rate_limited" || code === "http_429")) ||
    (error.status === 409 && code === "idempotency_in_progress");
  if (!transient) return null;
  const wait = error.retryAfterS ?? fallback;
  return wait <= MAX_WAIT_S ? wait : null;
}

/** Called before each wait: the error that caused it, the seconds it lasts, and the number of the next try. */
export type OnRetry = (error: unknown, waitS: number, nextTry: number) => void;

export interface RetryOptions {
  /** Tries in all; {@link MAX_TRIES} when left out, 1 for none. */
  readonly maxTries?: number | undefined;
  readonly sleep?: Sleep | undefined;
  readonly onRetry?: OnRetry | undefined;
  /** Once it aborts there is no further try: the last error is thrown, also out of the wait before a try. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * Runs `action` until it succeeds, the error is final ({@link retryDelayS}) or the tries are used up. The action must
 * be safe to repeat: a read, or a write that sends the same idempotency key on every try.
 */
export async function withRetries<T>(action: () => Promise<T>, o: RetryOptions = {}): Promise<T> {
  const maxTries = Math.max(1, o.maxTries ?? MAX_TRIES);
  const sleep = o.sleep ?? defaultSleep;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await action();
    } catch (error) {
      const stopped = o.signal?.aborted === true;
      const wait = attempt < maxTries && !stopped ? retryDelayS(error, attempt) : null;
      if (wait === null) throw error;
      o.onRetry?.(error, wait, attempt + 1);
      await (o.signal === undefined ? sleep(wait * 1000) : sleep(wait * 1000, o.signal));
      if (o.signal?.aborted === true) throw error;
    }
  }
}
