// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Ask, AskDetailsInput } from "@beepyio/sdk";
import { shownWords, type Words } from "./command-words.js";
import { CliError } from "./errors.js";
import { maskCommand, maskWords, type Hidden } from "./secret-mask.js";
import { hidesOnlySecrets, showsWhatRuns } from "./what-runs.js";

/** Limits of public.v1 (AskDetailsInput), checked here so a wrong value exits 64 before any call. */
const MAX_RUNS = 4_000;
export const MAX_LINE = 200;
const MAX_HIDDEN = 50;

/**
 * Characters a reader does not see, or that change what is seen: controls, right-to-left marks, zero-width characters,
 * blank fillers. Beepy refuses them in a command. A line break, a tab, and a variation selector after a symbol (an
 * emoji) may stay.
 */
const UNSEEN =
  // eslint-disable-next-line no-misleading-character-class -- each is looked for by itself
  /\r(?!\n)|[^\P{Cc}\t\n\r]|\u034f|[\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2065\u2800\u3164\uffa0\ufff0-\ufff8]|[\u{e0000}-\u{e0fff}]|(?<!\p{So})[\ufe00-\ufe0f]/u;

/** Looks like a space and is none: a shell takes it for a letter, so another file could be named than one reads. */
const NO_SPACE = /(?! )\p{Zs}/u;

const length = (text: string) => Array.from(text).length;

/** The first unseen character, written visibly (`\u202e`); null when there is none. */
function unseenIn(text: string, more?: RegExp): string | null {
  const code = (UNSEEN.exec(text) ?? more?.exec(text))?.[0].codePointAt(0);
  if (code === undefined) return null;
  const hex = code.toString(16);
  return code > 0xffff ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
}

/** The flags of `beepy ask` that show what a yes starts. */
export interface DetailFlags {
  readonly runs?: string | undefined;
  readonly about?: string | undefined;
  readonly where?: string | undefined;
  readonly changes?: string | undefined;
  readonly checks?: string | undefined;
  readonly permanent?: boolean | undefined;
}

const LINES = ["about", "where", "changes", "checks"] as const;

/** The command as the person will see it, letter for letter but for its secrets, and how many of them are hidden. */
function shownCommand(runs: string): { readonly text: string; readonly hidden: number } {
  if (runs.trim() === "") throw new CliError("runs_empty");
  const unseen = unseenIn(runs, NO_SPACE);
  if (unseen !== null) throw new CliError("runs_unseen_character", unseen);
  const masked = maskCommand(runs);
  if (masked === null || masked.hidden > MAX_HIDDEN)
    throw new CliError("secret_not_plain", "--runs");
  const count = length(masked.text);
  if (count > MAX_RUNS) throw new CliError("runs_too_long", String(count));
  if (masked.hidden > 0 && !showsWhatRuns(masked.text)) throw new CliError("secret_may_run");
  return masked;
}

/** One line beside the command. Spaces and line breaks at its ends go, as `$(…)` may leave some there. */
function shownLine(flag: string, value: string): string {
  const line = value.trim();
  const blank = flag === "--where" ? NO_SPACE : undefined;
  if (line === "" || /[\t\n\r]/.test(line) || unseenIn(line, blank) !== null)
    throw new CliError("detail_line_invalid", flag);
  const masked = maskCommand(line);
  if (masked === null) throw new CliError("secret_not_plain", flag);
  if (length(masked.text) > MAX_LINE) throw new CliError("detail_line_too_long", flag);
  return masked.text;
}

/** The words that beepy starts itself, as the person will see them. */
function shownStart(words: Words): { readonly text: string; readonly hidden: number } {
  const shown = shownWords(words);
  if (shown.hidden > MAX_HIDDEN) throw new CliError("command_secret_not_plain");
  // Every one of these is written out already; Beepy refuses what is left, so nothing goes out unseen.
  const unseen = unseenIn(shown.text);
  if (unseen !== null) throw new CliError("runs_unseen_character", unseen);
  const count = length(shown.text);
  if (count > MAX_RUNS) throw new CliError("runs_too_long", String(count));
  return shown;
}

/**
 * What the ask shows of what a yes starts; undefined without these flags and without a command. Every other one needs
 * `--runs`, or `words`: the command that beepy starts itself after a yes.
 */
export function askDetails(flags: DetailFlags, words: Words | null): AskDetailsInput | undefined {
  const given = LINES.filter((name) => flags[name] !== undefined);
  if (flags.runs === undefined && words === null) {
    const [first] = [...given, ...(flags.permanent === true ? ["permanent"] : [])];
    if (first !== undefined) throw new CliError("runs_missing", `--${first}`);
    return undefined;
  }
  const { text, hidden } = words === null ? shownCommand(flags.runs ?? "") : shownStart(words);
  return {
    runs: text,
    runs_kind: "command",
    ...Object.fromEntries(given.map((name) => [name, shownLine(`--${name}`, flags[name] ?? "")])),
    permanent: flags.permanent === true,
    // A command that comes after `&&` is the shell's: nothing here ties it to what the ask shows.
    tied: words !== null,
    hidden_parts: hidden,
  };
}

/** Whether something is hidden that is only named like a secret, so that it may be what the command is about. */
export const hidesMore = ({ runs, hidden_parts }: AskDetailsInput): boolean =>
  hidden_parts > 0 && !hidesOnlySecrets(runs);

/** What is hidden in a line or in a list of words, as it was: to look whether it names something that can be run. */
export function hiddenIn(command: string | Words): readonly Hidden[] {
  const found: Hidden[] = [];
  if (typeof command === "string") maskCommand(command, found);
  else maskWords(command, found);
  return found;
}

/** The same with another line about the command, or without one. */
export function withAbout(details: AskDetailsInput, about: string | undefined): AskDetailsInput {
  const rest = { ...details };
  delete rest.about;
  return about === undefined ? rest : { ...rest, about };
}

/** Two parts of one line. The second is cut when both do not fit. */
export function joinedLine(first: string, second: string | undefined): string {
  const both = `${first} ${second ?? ""}`.trim();
  return length(both) <= MAX_LINE
    ? both
    : `${Array.from(both)
        .slice(0, MAX_LINE - 1)
        .join("")}…`;
}

/** How much of what an agent says about its command stands on the card. */
const MAX_SAID = 150;
const MIN_SAID = 12;

/**
 * What an agent says about its command, as one line of up to `room` characters; undefined when there is nothing that
 * may be shown.
 */
export function saidLine(description: string | undefined, room: number): string | undefined {
  const max = Math.min(room, MAX_SAID);
  // A few letters say nothing.
  if (max < MIN_SAID) return undefined;
  const line = (description ?? "").replace(/\s+/g, " ").trim();
  if (line === "" || unseenIn(line) !== null) return undefined;
  const masked = maskCommand(line)?.text;
  if (masked === undefined || length(masked) <= max) return masked;
  return `${Array.from(masked)
    .slice(0, max - 1)
    .join("")}…`;
}

/** The longest command that is looked into, with the secrets that the card hides. */
const MAX_COMMAND = 16_000;

/** What the ask shows of a command that somebody else runs in `folder`, but only after this caller's yes. */
export function shellDetails(command: string, folder: string): AskDetailsInput {
  // Hidden secrets make a command shorter on the card than it is.
  if (command.length > MAX_COMMAND) throw new CliError("hook_command_too_long");
  let details: AskDetailsInput | undefined;
  try {
    details = askDetails({ runs: command, where: folder }, null);
  } catch (error) {
    // Nobody has typed `--runs` here.
    if (error instanceof CliError && error.code === "secret_not_plain" && error.detail === "--runs")
      throw new CliError("command_secret_not_plain");
    throw error;
  }
  // A place that does not read as it is would name another folder.
  if (details?.where !== folder) throw new CliError("hook_folder_unclear");
  return { ...details, tied: true };
}

/** Does the ask still show the command and the place that were sent, and has no newer ask taken its place? */
export function stillShows(ask: Ask, sent: AskDetailsInput): boolean {
  const { details, changed } = ask as { details?: Ask["details"] | null; changed?: unknown };
  return (
    (changed ?? null) === null &&
    details?.runs === sent.runs &&
    ((details.where as string | null | undefined) ?? null) === (sent.where ?? null)
  );
}
