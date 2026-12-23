// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { WaitResult } from "./beepy.js";
import type { Ask, AskAnswer } from "./generated/public-v1.js";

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
  if (!isObject(askOrResult)) return false;
  // Told apart by `status`, which only an ask has: the API may give an ask new fields, `end` and `ask` among them.
  const result: Loose<WaitResult> = "status" in askOrResult ? null : askOrResult;
  if (result !== null && result.end !== "answered") return false;
  const ask = (result === null ? askOrResult : result.ask) as Loose<Ask>;
  if (ask?.status !== "answered") return false;
  const answers = (ask.answer as Loose<AskAnswer>)?.answers;
  if (!isObject(answers)) return false;
  const question = o.question ?? "confirm";
  const answer = (answers as Record<string, Loose<{ options: unknown }>>)[question];
  const chosen = answer?.options;
  return Array.isArray(chosen) && chosen.length === 1 && chosen[0] === (o.option ?? "approve");
}
