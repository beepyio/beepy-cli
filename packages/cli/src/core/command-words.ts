// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { CliError } from "./errors.js";
import { maskWords } from "./secret-mask.js";
import { checkShown } from "./what-runs.js";

/** A command as its words: the program and its arguments. */
export type Words = readonly [string, ...string[]];

/** Needs no quotes in a shell. */
const BARE = /^[\p{L}\p{N}_.,:/@%+=~…-]+$/u;
/** A shell would read more into it: a home folder (`~/x`, `--dir=~/x`), a program's path (`=x`). */
const EXPANDS = /^[~=]|[=:]~/;

/**
 * Characters that one cannot see, that look like others, or that move what stands beside them: controls, every space but
 * a single one between two other characters, blank fillers, marks without a letter to stand on or drawn across it, and
 * right-to-left letters, whose order on the screen is not the order of the words.
 */
const UNCLEAR =
  // eslint-disable-next-line no-misleading-character-class -- each is looked for by itself
  /[\p{C}\p{Zl}\p{Zp}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2800\u3164\uffa0\ufe00-\ufe0f\u{e0100}-\u{e01ef}\u0334-\u0338\u20d0-\u20ff\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]|(?<![\p{L}\p{M}])\p{M}|(?! )\p{Zs}|^ | $| (?= )|(?<= ) /gu;

/** All that may have to be written out: always, or only as an own `…` or as a letter outside ASCII. */
const WRITTEN_OUT = new RegExp(
  // eslint-disable-next-line no-misleading-character-class -- as in UNCLEAR
  String.raw`[\\']|${UNCLEAR.source}|(?<dots>…)|(?<letter>\P{ASCII})`,
  "gu",
);

const SHORT: Readonly<Record<string, string>> = {
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
  " ": "\\x20",
  "'": "\\'",
  "\\": "\\\\",
};

function written(character: string): string {
  const short = SHORT[character];
  if (short !== undefined) return short;
  const hex = (character.codePointAt(0) ?? 0).toString(16);
  return hex.length > 4 ? `\\U${hex.padStart(8, "0")}` : `\\u${hex.padStart(4, "0")}`;
}

/**
 * One word as a shell would take it: as it is, in `'…'`, or in `$'…'` with what is unclear written out (`\n`, `\u202e`).
 * There is one way back from it, so two different lists of words never read the same. `hidden`: its `…` stand for
 * secrets; a `…` of its own is written out.
 */
export function quoteWord(word: string, hidden = false): string {
  if (word === "") return "''";
  // The same letters can be stored in two ways that look the same: only the usual one is shown as it is.
  const isUsual = word.normalize("NFC") === word;
  const out = word.replace(WRITTEN_OUT, (character, dots?: string, letter?: string) => {
    const stays = (dots !== undefined && hidden) || (letter !== undefined && isUsual);
    return stays ? character : written(character);
  });
  if (out !== word.replaceAll("\\", "\\\\")) return `$'${out}'`;
  return BARE.test(word) && !EXPANDS.test(word) ? word : `'${word}'`;
}

/** The command as the person sees it, one word after the other, and how many secrets are hidden in it. */
export function shownWords(words: Words): { readonly text: string; readonly hidden: number } {
  const masked = maskWords(words);
  if (masked === null) throw new CliError("command_secret_not_plain");
  const shown = masked.map(({ text, hidden }, i) => {
    const quoted = quoteWord(text, hidden > 0);
    // `A=b x` would read as the program `x` with a variable; here it is the program `A=b`.
    return i === 0 && quoted === text && text.includes("=") ? `'${text}'` : quoted;
  });
  const text = shown.join(" ");
  const hidden = masked.reduce((sum, word) => sum + word.hidden, 0);
  if (hidden > 0) checkShown(text);
  return { text, hidden };
}

/** What stands after the question of `beepy ask`: its text, or the command to start. */
export interface AskWords {
  readonly title: string | undefined;
  readonly text: string | undefined;
  /** With `--confirm`, the words after `--` behind a question; else null. */
  readonly command: readonly string[] | null;
  /** More words than the question and its text. */
  readonly isTooMany: boolean;
}

/**
 * Tells the question from the command. `operands` is what the parser left without the `--`, `args` all that was typed:
 * the `--` that counts is the first whose words the operands end with (`--ref --` is the value of an option). Without a
 * question in front of it, or without `--confirm`, `--` only says that the question or its text may start with a dash.
 */
export function splitAskWords(
  operands: readonly string[],
  args: readonly string[],
  confirm: boolean,
): AskWords {
  let command: readonly string[] | null = null;
  let own = operands;
  for (let at = confirm ? args.indexOf("--") : -1; at !== -1; at = args.indexOf("--", at + 1)) {
    const after = args.slice(at + 1);
    const rest = operands.length - after.length;
    if (rest < 0 || !after.every((word, i) => word === operands[rest + i])) continue;
    if (rest > 0) {
      command = after;
      own = operands.slice(0, rest);
    }
    break;
  }
  const [title, text] = own;
  return { title, text, command, isTooMany: own.length > 2 };
}
