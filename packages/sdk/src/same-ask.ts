// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { isObject } from "./shapes.js";

/**
 * What the API may take out of a title: control and bidi characters, and spaces at its ends. Every kind of space is
 * passed over, wherever it stands.
 */
const NOT_COMPARED =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0020\u007f-\u00a0\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\ufeff]/g;

const titleOf = (ask: Record<string, unknown>): string | null =>
  typeof ask.title === "string" ? ask.title.replace(NOT_COMPARED, "") : null;

/** The keys of a list in its order, each with what `more` adds; null when it is no list of objects with a key. */
function keysOf(list: unknown, more?: (entry: Record<string, unknown>) => unknown): unknown {
  if (!Array.isArray(list)) return null;
  const keys: unknown[] = [];
  for (const entry of list as unknown[]) {
    if (!isObject(entry) || typeof entry.key !== "string") return null;
    keys.push([entry.key, more?.(entry)]);
  }
  return keys;
}

/** No options and an empty list of them are the same. */
const questionsOf = (ask: Record<string, unknown>): unknown =>
  keysOf(ask.questions, (question) => keysOf(question.options ?? []));

/**
 * Is the ask that came back the one that was sent? The same title, the same question keys and the same option keys, in
 * the same order; else the yes to another ask could read as the yes to this one. Its status is not looked at (with a
 * test key it may be answered at once), nor are texts and labels.
 */
export function isSameAsk(sent: unknown, back: unknown): boolean {
  if (!isObject(sent) || !isObject(back)) return false;
  const title = titleOf(sent);
  const questions = questionsOf(sent);
  return (
    title !== null &&
    title === titleOf(back) &&
    questions !== null &&
    JSON.stringify(questions) === JSON.stringify(questionsOf(back))
  );
}
