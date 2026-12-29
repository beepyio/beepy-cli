// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import {
  approved,
  approvedFor,
  BeepyApiError,
  type Ask,
  type AskDetailsInput,
  type AskQuestion,
} from "@beepyio/sdk";
import { MAX_TRIES, type Api } from "./api.js";
import { stillShows } from "./ask-details.js";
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
  /** Aborted on Ctrl-C: the CLI stops waiting; {@link takeBack} then ends the ask in Beepy. */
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
  // Ctrl-C wins over an answer that came with it: what waited for the answer must not start.
  const stopped = result.end === "aborted" || o.stop.aborted;
  return { ask: result.ask, end: stopped ? "interrupted" : result.end };
}

/** How long the cancel after a Ctrl-C may take, with every try of it. */
const TAKE_BACK_MS = 3_000;

/** The ask that a refused cancel (`409`: it has ended) carries; null when the error holds none, or another one. */
function endedAsk(error: unknown, askId: string): Ask | null {
  if (!(error instanceof BeepyApiError)) return null;
  const ask = error.problem?.ask as Partial<Ask> | null | undefined;
  return ask?.id === askId && typeof ask.status === "string" ? (ask as Ask) : null;
}

/**
 * Cancels an ask nobody waits for anymore, and returns it as the API last sent it: canceled, or answered or expired
 * when that came first. Never throws: an ask that comes back pending may still be open in Beepy.
 */
export async function takeBack(api: Api, ask: Ask): Promise<Ask> {
  if (ask.status !== "pending") return ask;
  const limit = new AbortController();
  const timer = setTimeout(() => {
    limit.abort();
  }, TAKE_BACK_MS);
  try {
    return await api.cancelAsk(ask.id, limit.signal);
  } catch (error) {
    return endedAsk(error, ask.id) ?? ask;
  } finally {
    clearTimeout(timer);
  }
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
 * (1): nothing may fall through to 0. With `details` (what was sent), an answer to an ask that shows another command or
 * place is a failure too.
 */
export function askExitCode(
  result: WaitResult,
  question: AskQuestion,
  confirm: boolean,
  details?: AskDetailsInput,
): ExitCode {
  const yes = { question: CONFIRM_KEY, option: APPROVE };
  const { ask } = result;
  switch (result.end) {
    case "answered":
      if (answersOf(ask) === null) return ExitCode.Failure;
      if (details !== undefined && !stillShows(ask, details)) return ExitCode.Failure;
      if (confirm)
        return (details === undefined ? approved(ask, yes) : approvedFor(ask, details, yes))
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
