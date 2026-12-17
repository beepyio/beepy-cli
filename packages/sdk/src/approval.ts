// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { WaitResult } from "./beepy.js";
import type { Ask } from "./generated/public-v1.js";

/** Which question and option mean "approved". */
export interface ApprovedOptions {
  /** The question's key; `confirm` when left out. */
  readonly question?: string;
  /** The option's key; `approve` when left out. */
  readonly option?: string;
}

function isWaitResult(value: Ask | WaitResult): value is WaitResult {
  return "end" in value;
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
  if (askOrResult === null || askOrResult === undefined) return false;
  if (isWaitResult(askOrResult) && askOrResult.end !== "answered") return false;
  const ask = isWaitResult(askOrResult) ? askOrResult.ask : askOrResult;
  if (ask.status !== "answered") return false;
  const chosen = ask.answer?.answers[o.question ?? "confirm"]?.options;
  return Array.isArray(chosen) && chosen.length === 1 && chosen[0] === (o.option ?? "approve");
}
