// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { approved, type Ask, type AskQuestion } from "@beepyio/sdk";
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

/** The most the tries of one call take: a clock that jumped in between does not make an old answer a new one. */
const MAX_TRIES_MS = 60_000;

/** The tries of `POST /v1/asks` in this run: how many, and when the first and the last began (this computer's clock). */
export interface CreateTries {
  readonly count: number;
  readonly firstAt: number;
  readonly lastAt: number;
}

/**
 * Whether the ask that `POST /v1/asks` brought back was answered before this run asked. A new ask is never answered yet,
 * so on the first try an answer is an old one. A later try may find the ask that a try before it made, whose answer got
 * lost: then only an answer given since the first try is this run's. That is decided on the server's clock, as this
 * computer's may be wrong, and what cannot be told counts as old.
 */
export function answeredBefore(ask: Ask, tries: CreateTries, serverTime: number | null): boolean {
  if (ask.status !== "answered") return false;
  if (tries.count <= 1 || serverTime === null) return true;
  // The last try began at `serverTime` or before it; `Date` leaves out up to a second.
  const between = Math.min(MAX_TRIES_MS, Math.max(0, tries.lastAt - tries.firstAt));
  const startedBy = serverTime + 1000 - between;
  const answer = ask.answer as { readonly answered_at?: unknown } | null | undefined;
  // NaN, for a time that is missing or no date, is never at or after it.
  return !(Date.parse(String(answer?.answered_at)) >= startedBy);
}

/** What the ask holds as answers, by question key; null when it holds none that can be read, whatever its status says. */
function answersOf(ask: Ask): Readonly<Record<string, unknown>> | null {
  const answers = (ask.answer as { readonly answers?: unknown } | null | undefined)?.answers;
  return typeof answers === "object" && answers !== null && !Array.isArray(answers)
    ? (answers as Record<string, unknown>)
    : null;
}

function answerTo(ask: Ask, questionKey: string): { options?: unknown; text?: unknown } {
  const answer = answersOf(ask)?.[questionKey];
  return typeof answer === "object" && answer !== null ? answer : {};
}

/** The option keys chosen for one question; empty when it was not answered with options. */
export function chosenOptions(ask: Ask, questionKey: string): readonly string[] {
  const { options } = answerTo(ask, questionKey);
  return Array.isArray(options) && options.every((o) => typeof o === "string") ? options : [];
}

/** The text one question was answered with; empty when there is none. */
export function answerText(ask: Ask, questionKey: string): string {
  const { text } = answerTo(ask, questionKey);
  return typeof text === "string" ? text : "";
}

/** A character a person can see: no space, no control character and no mark such as U+202E. */
const VISIBLE = /[^\s\p{Cc}\p{Cf}]/u;

/**
 * Whether the ask holds an answer that this question allows: options it offers, each once and only one unless it is
 * `multi`, and a text only with `allow_text`. A text with nothing to see is none. `question` is the one that was sent.
 */
function answersQuestion(ask: Ask, question: AskQuestion): boolean {
  const chosen = chosenOptions(ask, question.key);
  const text = answerText(ask, question.key);
  if (text !== "" && !question.allow_text) return false;
  if (chosen.length === 0) return VISIBLE.test(text);
  const offered = new Set((question.options ?? []).map((option) => option.key));
  return (
    chosen.every((key) => offered.has(key)) &&
    new Set(chosen).size === chosen.length &&
    (chosen.length === 1 || question.multi)
  );
}

/**
 * The exit code of a wait. `--confirm` exits 0 only on Approve (the SDK's `approved`): any other answer counts as
 * Deny (5), and every other end is non-zero, so `beepy ask --confirm … && deploy` never deploys on anything else.
 * Without it, 0 needs an answer that the question allows. An end or an answer this version does not know is a failure
 * (1): nothing may fall through to 0.
 */
export function askExitCode(result: WaitResult, question: AskQuestion, confirm: boolean): ExitCode {
  const { ask } = result;
  switch (result.end) {
    case "answered":
      if (answersOf(ask) === null) return ExitCode.Failure;
      if (confirm)
        return approved(ask, { question: CONFIRM_KEY, option: APPROVE })
          ? ExitCode.Ok
          : ExitCode.AskDenied;
      return answersQuestion(ask, question) ? ExitCode.Ok : ExitCode.Failure;
    case "expired":
      return ExitCode.AskExpired;
    case "cancelled":
      return ExitCode.AskCancelled;
    case "open":
      return ExitCode.AskOpen;
    case "interrupted":
      return ExitCode.Interrupted;
    default:
      // A status added to the API later, or no status of the API at all.
      return ExitCode.Failure;
  }
}
