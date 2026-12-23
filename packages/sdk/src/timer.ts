// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd

/** The longest a timer can run (24.8 days); a longer one fires at once. */
export const MAX_TIMER_MS = 2_147_483_647;

/** A time limit that runs until `end()`, which takes its timer and its listeners away. */
export interface Limit {
  /** Aborts at the limit (a `TimeoutError`), or with the first of the signals it follows. */
  readonly signal: AbortSignal;
  end(): void;
}

/**
 * Starts a limit of `ms`; parts of a millisecond are rounded up, and more than a timer can hold is cut. It has its own
 * timer and listeners: a signal of `AbortSignal.any` or of a `Request` may be collected as garbage before it aborts.
 */
export function startLimit(ms: number, ...follows: readonly (AbortSignal | undefined)[]): Limit {
  const controller = new AbortController();
  const stop = (reason: unknown) => {
    controller.abort(reason);
  };
  const timer = setTimeout(
    () => {
      stop(new DOMException("The time limit is over", "TimeoutError"));
    },
    Math.min(Math.max(Math.ceil(ms), 0), MAX_TIMER_MS),
  );
  const undo = follows
    .filter((signal) => signal !== undefined)
    .map((signal) => {
      const heard = () => {
        stop(signal.reason);
      };
      if (signal.aborted) heard();
      signal.addEventListener("abort", heard);
      return () => {
        signal.removeEventListener("abort", heard);
      };
    });
  return {
    signal: controller.signal,
    end() {
      clearTimeout(timer);
      for (const remove of undo) remove();
    },
  };
}

/** What `work` gives, or the signal's reason once it aborts, also when `work` does not hear the signal. */
export function untilAbort<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  const aborted = new Promise<never>((_done, fail) => {
    const heard = () => {
      fail(signal.reason as Error);
    };
    if (signal.aborted) heard();
    else signal.addEventListener("abort", heard, { once: true });
  });
  return Promise.race([work, aborted]);
}
