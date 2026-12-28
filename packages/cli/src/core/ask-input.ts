// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { AskOption, AskQuestion, TestOutcome } from "@beepyio/sdk";
import { CliError } from "./errors.js";
import { parseDuration } from "./post-input.js";

/** The one question of `--confirm`: the same keys as the API's own example, so every client reads the answer alike. */
export const CONFIRM_KEY = "confirm";
export const APPROVE = "approve";
export const DENY = "deny";
/** The key of the one question an `--option` / `--allow-text` ask has. */
export const QUESTION_KEY = "answer";

/** `--wait` without a value. */
export const DEFAULT_WAIT_S = 600;
const MAX_WAIT_S = 604_800;
/** The shortest `expires_in` the API takes. */
const MIN_EXPIRES_IN_S = 60;
/** The API's own default for `expires_in`. */
const DEFAULT_EXPIRES_IN_S = 3_600;
const KEY = /^[a-z0-9_-]{1,32}$/;
const MAX_LABEL = 40;
const MAX_TEXT_ANSWER = 280;

/** Length as the API counts it: Unicode code points. */
const codePoints = (text: string) => Array.from(text).length;

export interface QuestionFlags {
  readonly confirm: boolean;
  /** `--option key=Label`, as given. */
  readonly options: readonly string[];
  readonly allowText: boolean;
}

/** Seconds after which Beepy answers a test key's ask (the API's default). */
const TEST_ANSWER_AFTER_S = 2;

/** The labels of the two `--confirm` options, in the CLI's language. */
export interface ConfirmLabels {
  readonly approve: string;
  readonly deny: string;
}

/** `key=Label`: the key the answer reports, the label the person sees. */
export function parseOption(value: string): AskOption {
  const at = value.indexOf("=");
  const key = at === -1 ? "" : value.slice(0, at).trim();
  const label = at === -1 ? "" : value.slice(at + 1).trim();
  if (!KEY.test(key) || label === "" || codePoints(label) > MAX_LABEL) {
    throw new CliError("option_invalid", value);
  }
  return { key, label, recommended: false };
}

/**
 * The ask's one question. `--confirm` is Approve / Deny and nothing else, so its exit code always means one thing;
 * otherwise 2–4 `--option`s, `--allow-text`, or both.
 */
export function buildQuestion(flags: QuestionFlags, labels: ConfirmLabels): AskQuestion {
  if (flags.confirm) {
    if (flags.options.length > 0 || flags.allowText) throw new CliError("ask_confirm_mixed");
    return {
      key: CONFIRM_KEY,
      options: [
        { key: APPROVE, label: labels.approve, recommended: true },
        { key: DENY, label: labels.deny, recommended: false },
      ],
      multi: false,
      allow_text: false,
    };
  }
  if (flags.options.length === 0) {
    if (!flags.allowText) throw new CliError("ask_question_missing");
    return { key: QUESTION_KEY, multi: false, allow_text: true };
  }
  const options = flags.options.map(parseOption);
  if (options.length < 2 || options.length > 4) {
    throw new CliError("option_count", String(options.length));
  }
  const seen = new Set<string>();
  for (const option of options) {
    if (seen.has(option.key)) throw new CliError("option_duplicate", option.key);
    seen.add(option.key);
  }
  return { key: QUESTION_KEY, options, multi: false, allow_text: flags.allowText };
}

/** `--wait` alone is 10 minutes; with a value, 1 second to 7 days. */
export function waitSeconds(value: true | string): number {
  if (value === true) return DEFAULT_WAIT_S;
  const seconds = parseDuration(value);
  if (seconds === null || seconds < 1 || seconds > MAX_WAIT_S) {
    throw new CliError("wait_invalid", value);
  }
  return seconds;
}

/**
 * How long the ask stays open without `--expires-in`: as long as the command waits (`waitS`; null for no wait), so nobody
 * approves something that no longer runs. A longer wait than the API's default does not keep it open longer than that.
 */
export function defaultExpiresIn(waitS: number | null): number {
  if (waitS === null) return DEFAULT_EXPIRES_IN_S;
  return Math.min(DEFAULT_EXPIRES_IN_S, Math.max(MIN_EXPIRES_IN_S, waitS));
}

/** `--kind`: a short word such as deploy, delete, spend, access. */
export function checkKind(value: string): string {
  if (!/^[a-z0-9_]{1,32}$/.test(value)) throw new CliError("kind_invalid", value);
  return value;
}

/** `--ref`: the caller's own id, echoed back in every read. */
export function checkRef(value: string): string {
  if (value === "" || value.length > 128) throw new CliError("ref_invalid");
  return value;
}

/**
 * `--test-answer`: how Beepy answers a test key's ask instead of a person. An option key chooses that option; on a
 * question that takes text, any other value is the text.
 */
export function testOutcome(question: AskQuestion, value: string): TestOutcome {
  const options = question.options ?? [];
  const answer = (part: { options?: string[]; text?: string }): TestOutcome => ({
    status: "answered",
    answers: { [question.key]: part },
    after_s: TEST_ANSWER_AFTER_S,
  });
  if (options.some((option) => option.key === value)) return answer({ options: [value] });
  if (question.allow_text && value.trim() !== "" && codePoints(value) <= MAX_TEXT_ANSWER) {
    return answer({ text: value });
  }
  throw new CliError(
    "test_answer_invalid",
    value,
    options.map((option) => option.key),
  );
}
