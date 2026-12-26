// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { WaitResult } from "./beepy.js";
import type { Ask, AskAnswer, AskDetails } from "./generated/public-v1.js";

/** Which question and option mean "approved". */
export interface ApprovedOptions {
  /** The question's key; `confirm` when left out. */
  readonly question?: string;
  /** The option's key; `approve` when left out. */
  readonly option?: string;
}

/** What an answer or a caller without types may hold in place of the real thing. */
type Loose<T> = { readonly [K in keyof T]?: unknown } | null | undefined;

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

/** What is about to start, to compare with what the person saw. */
export interface AboutToStart {
  /** The command, commit, query or payment as you sent it in `details.runs`, with `…` where you hid a secret. */
  readonly runs: string;
  /** As in `details.where`; left out or null when the ask named no place. */
  readonly where?: string | null;
}

/** The ask of a result, or the ask itself; null when it is neither, or the wait did not end with an answer. */
function answeredAsk(askOrResult: unknown): Loose<Ask> {
  if (!isObject(askOrResult)) return null;
  // Told apart by `status`, which only an ask has: the API may give an ask new fields, `end` and `ask` among them.
  if ("status" in askOrResult) return askOrResult;
  const result = askOrResult as Loose<WaitResult>;
  return result?.end === "answered" && isObject(result.ask) ? result.ask : null;
}

/**
 * True only when the ask was answered and the person chose Approve (or the option you name), and nothing else, on that
 * question. Every other state is false: still pending, a wait that ended with the ask open, expired, cancelled, aborted,
 * Deny, a multi-select answer that also chose another option (Approve and Deny), a text answer, or no ask at all. Pass
 * the ask or the result of `waitForAnswer` / `createAndWait`.
 *
 * A test key's ask answered by Beepy (`answer.source` is `test`) and a stand-in's answer (`answer.answered_as` is
 * `stand_in`) count as answers; check those fields when they must not.
 */
export function approved(
  askOrResult: Ask | WaitResult | null | undefined,
  o: ApprovedOptions = {},
): boolean {
  const ask = answeredAsk(askOrResult);
  if (ask?.status !== "answered") return false;
  const answers = (ask.answer as Loose<AskAnswer>)?.answers;
  if (!isObject(answers)) return false;
  const question = o.question ?? "confirm";
  const answer = (answers as Record<string, Loose<{ options: unknown }>>)[question];
  const chosen = answer?.options;
  return Array.isArray(chosen) && chosen.length === 1 && chosen[0] === (o.option ?? "approve");
}

/**
 * True only when {@link approved} is, and the ask showed exactly what is about to start: `runs` and `where`, letter for
 * letter. Check it right before you start, with what you start then and not with what the ask holds. Every doubt is
 * false: an ask without `details`, a place that only one side names, an ask that a newer one has replaced.
 *
 * It does not know whether a yes was used before: start once for each yes.
 */
export function approvedFor(
  askOrResult: Ask | WaitResult | null | undefined,
  start: AboutToStart,
  o: ApprovedOptions = {},
): boolean {
  if (!approved(askOrResult, o)) return false;
  const ask = answeredAsk(askOrResult);
  const shown = (ask?.details ?? null) as Loose<AskDetails>;
  const about = start as Loose<AboutToStart>;
  return (
    (ask?.changed ?? null) === null &&
    typeof about?.runs === "string" &&
    about.runs !== "" &&
    about.runs === shown?.runs &&
    (about.where ?? null) === (shown.where ?? null)
  );
}
