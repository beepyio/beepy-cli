// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import type { Ask } from "@beepyio/sdk";
import { withRetries, type Api } from "./api.js";
import { APPROVE, CONFIRM_KEY } from "./ask-input.js";
import { ApiError, NetworkError } from "./errors.js";
import { ExitCode } from "./exit-codes.js";
import type { Runtime } from "./runtime.js";

/** How a wait ended: the ask's own end, the wait's deadline with the ask still open, or Ctrl-C. */
export type WaitEnd = "answered" | "expired" | "cancelled" | "open" | "interrupted";

export interface WaitResult {
  /** The ask as the API last sent it. */
  readonly ask: Ask;
  readonly end: WaitEnd;
}

export interface WaitOptions {
  readonly waitMs: number;
  /** Aborted on Ctrl-C: the CLI stops waiting; the ask stays open in Beepy. */
  readonly stop: AbortSignal;
  /** Once a minute of waiting, with the time left (the plain progress line that keeps a CI log alive). */
  readonly onMinute?: (leftMs: number) => void;
  /** Before each new try of the final read. */
  readonly onRetry?: (error: unknown, waitS: number, nextTry: number) => void;
}

/** The API's advice for a full wait capacity (429 / 503) and for a network error: treat it as pending, 5 s pause. */
const BUSY_PAUSE_MS = 5_000;
/** A pending answer without `retry_after_s` (the contract always sends one): never call again at once. */
const FALLBACK_PAUSE_MS = 1_000;
const MINUTE_MS = 60_000;

function endOf(ask: Ask): WaitEnd | null {
  return ask.status === "pending" ? null : ask.status;
}

function busy(error: unknown): boolean {
  if (error instanceof NetworkError) return true;
  return error instanceof ApiError && (error.status === 429 || error.status >= 500);
}

/**
 * Waits for the answer, paced by the server: call the wait, and while the ask is pending sleep the `retry_after_s` it
 * sends, then call again. At the deadline one plain read gives the final state (an answer that came in the last
 * second still counts). A refused call (401, 403, 404 …) ends the wait with that error.
 */
export async function waitForAnswer(
  rt: Runtime,
  api: Api,
  ask: Ask,
  o: WaitOptions,
): Promise<WaitResult> {
  const started = rt.now();
  const deadline = started + o.waitMs;
  let minutesShown = 0;
  let current = ask;
  const stopped = () => o.stop.aborted;

  const tick = () => {
    const now = rt.now();
    const minutes = Math.floor((now - started) / MINUTE_MS);
    if (minutes > minutesShown && now < deadline) {
      minutesShown = minutes;
      o.onMinute?.(deadline - now);
    }
  };

  /** Sleeps in pieces that end on each whole minute, never past the deadline, and wakes at once on Ctrl-C. */
  const pause = async (ms: number) => {
    let left = ms;
    while (left > 0 && !stopped()) {
      const now = rt.now();
      const toMinute = MINUTE_MS - ((now - started) % MINUTE_MS);
      const step = Math.min(left, toMinute, deadline - now);
      if (step <= 0) return;
      await rt.sleep(step, o.stop);
      left -= step;
      tick();
    }
  };

  for (;;) {
    if (stopped()) return { ask: current, end: "interrupted" };
    const end = endOf(current);
    if (end !== null) return { ask: current, end };
    const left = deadline - rt.now();
    if (left <= 0) break;
    const deadlineSignal = AbortSignal.timeout(left);
    let pauseMs: number;
    try {
      const answer = await api.waitForAsk(current.id, AbortSignal.any([o.stop, deadlineSignal]));
      current = answer.ask;
      pauseMs = answer.retryAfterS === null ? FALLBACK_PAUSE_MS : answer.retryAfterS * 1000;
    } catch (error) {
      if (stopped()) return { ask: current, end: "interrupted" };
      if (deadlineSignal.aborted) break;
      if (!busy(error)) throw error;
      pauseMs = BUSY_PAUSE_MS;
    }
    tick();
    if (endOf(current) === null) await pause(pauseMs);
  }
  const final = await withRetries(rt, () => api.getAsk(current.id), o.onRetry);
  return { ask: final, end: endOf(final) ?? "open" };
}

/** The option keys chosen for one question; empty when it was not answered with options. */
export function chosenOptions(ask: Ask, questionKey: string): readonly string[] {
  return ask.answer?.answers[questionKey]?.options ?? [];
}

/**
 * The exit code of a wait. `--confirm` exits 0 only on Approve: any other answer counts as Deny (5), so
 * `beepy ask --confirm … --wait && deploy` never deploys on anything else.
 */
export function askExitCode(result: WaitResult, confirm: boolean): ExitCode {
  switch (result.end) {
    case "answered":
      return !confirm || chosenOptions(result.ask, CONFIRM_KEY).includes(APPROVE)
        ? ExitCode.Ok
        : ExitCode.AskDenied;
    case "expired":
      return ExitCode.AskExpired;
    case "cancelled":
      return ExitCode.AskCancelled;
    case "open":
      return ExitCode.AskOpen;
    case "interrupted":
      return ExitCode.Interrupted;
  }
}
