// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { approved, type Ask } from "@beepyio/sdk";
import { MAX_TRIES, type Api } from "./api.js";
import { APPROVE, CONFIRM_KEY } from "./ask-input.js";
import { ExitCode } from "./exit-codes.js";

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

/**
 * Waits for the answer with the SDK's wait loop (`asks.waitForAnswer`): paced by the server, a minute line while it
 * waits, one plain read at the deadline. A refused call (401, 403, 404 …) ends the wait with that error.
 */
export async function waitForAnswer(api: Api, ask: Ask, o: WaitOptions): Promise<WaitResult> {
  const result = await api.beepy.asks.waitForAnswer(ask, {
    timeoutMs: o.waitMs,
    signal: o.stop,
    maxTries: MAX_TRIES,
    ...(o.onMinute === undefined ? {} : { onProgress: o.onMinute }),
    ...(o.onRetry === undefined ? {} : { onRetry: o.onRetry }),
  });
  return { ask: result.ask, end: result.end === "aborted" ? "interrupted" : result.end };
}

/** The option keys chosen for one question; empty when it was not answered with options. */
export function chosenOptions(ask: Ask, questionKey: string): readonly string[] {
  return ask.answer?.answers[questionKey]?.options ?? [];
}

/**
 * The exit code of a wait. `--confirm` exits 0 only on Approve (the SDK's `approved`): any other answer counts as
 * Deny (5), and every other end is non-zero, so `beepy ask --confirm … && deploy` never deploys on anything else.
 */
export function askExitCode(result: WaitResult, confirm: boolean): ExitCode {
  switch (result.end) {
    case "answered":
      return !confirm || approved(result.ask, { question: CONFIRM_KEY, option: APPROVE })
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
