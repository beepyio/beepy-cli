// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import { randomBytes } from "node:crypto";
import { CliError } from "./errors.js";
import { keyHint } from "./key-mask.js";
import { isUuid, MAX_INPUT_BYTES } from "./post-input.js";

/* eslint-disable no-control-regex -- escape codes and control characters are what these remove */
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]*[0-~]/g;
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
/* eslint-enable no-control-regex */

/** The longest title a run takes (RunStart.title). */
const MAX_TITLE = 200;
/** `--tail` takes 1 to this many lines. */
export const MAX_TAIL_LINES = 1_000;
/** A word after the program that may go into the default title: lowercase letters, `.`, `_`, `-`, `/`; no digits. */
const PLAIN_WORD = /^[a-z][a-z._/-]{0,63}$/;
/** Words after the program the default title keeps at most. */
const TITLE_WORDS = 2;

const cut = (text: string, max: number) => Array.from(text).slice(0, max).join("");
/** One line of plain text: line breaks and tabs become spaces, other control characters go. */
const oneLine = (text: string) =>
  text
    .replace(/[\t\n\r]+/g, " ")
    .replace(CONTROLS, "")
    .trim();

/**
 * The title a run gets without `--title`: the program and up to two plain subcommand words, such as `npm run deploy` or
 * `terraform apply`. It stops at the first option, value or anything with a digit or a capital, because arguments often
 * hold tokens and the title goes to people's phones.
 */
export function defaultTitle(argv: readonly [string, ...string[]]): string {
  const [program, ...rest] = argv;
  const words = [oneLine(program) || "command"];
  for (const word of rest.slice(0, TITLE_WORDS)) {
    if (!PLAIN_WORD.test(word)) break;
    words.push(word);
  }
  return cut(words.join(" "), MAX_TITLE);
}

export function checkRunTitle(value: string): string {
  const title = oneLine(value);
  if (title === "" || Array.from(title).length > MAX_TITLE) throw new CliError("run_title_invalid");
  return title;
}

/** `--run-key`, as RunStart takes it: 1–128 of `A-Z a-z 0-9 . _ : / -`, never shaped like a UUID. */
export function checkRunKey(value: string): string {
  if (!/^[A-Za-z0-9._:/-]{1,128}$/.test(value) || isUuid(value)) {
    throw new CliError("run_key_invalid", value);
  }
  return value;
}

/** A new run key per run: one card per call of `beepy run`, never shared by two jobs by chance. */
export function newRunKey(): string {
  return `cli-${randomBytes(12).toString("hex")}`;
}

export function tailLines(value: string): number {
  const n = /^\d{1,4}$/.test(value) ? Number(value) : 0;
  if (n < 1 || n > MAX_TAIL_LINES) throw new CliError("tail_invalid", value);
  return n;
}

/** One line of output as text in a post: escape codes and control characters removed; after a `\r`, only what came last. */
function logLine(raw: string): string {
  const shown = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
  const lastReturn = shown.lastIndexOf("\r");
  return (lastReturn === -1 ? shown : shown.slice(lastReturn + 1))
    .replace(ESCAPES, "")
    .replace(CONTROLS, "");
}

export interface Tail {
  push(chunk: Uint8Array): void;
  /** The last lines as one text for the end post, the key masked, at most 256 KB. */
  text(): string;
}

/**
 * Keeps the last `max` lines of a command's output (stdout and stderr in the order they came). `apiKey` gives the key in
 * use when the text is made (it may be read after the command started), so it never reaches a post.
 */
export function createTail(max: number, apiKey: () => string | null): Tail {
  const decoder = new TextDecoder("utf-8");
  const lines: string[] = [];
  let partial = "";
  const keep = (line: string) => {
    lines.push(line);
    if (lines.length > max) lines.shift();
  };
  return {
    push(chunk) {
      const parts = (partial + decoder.decode(chunk, { stream: true })).split("\n");
      partial = (parts.pop() ?? "").slice(-MAX_INPUT_BYTES);
      for (const part of parts) keep(part);
    },
    text() {
      const last = partial + decoder.decode();
      const all = last === "" ? lines : [...lines, last].slice(-max);
      let text = all.map(logLine).join("\n");
      const key = apiKey();
      if (key !== null && key !== "") {
        const { prefix, last4 } = keyHint(key);
        text = text.split(key).join(`${prefix}…${last4}`);
      }
      if (text.length <= MAX_INPUT_BYTES) return text;
      const end = text.slice(-MAX_INPUT_BYTES);
      const firstBreak = end.indexOf("\n");
      return firstBreak === -1 ? end : end.slice(firstBreak + 1);
    },
  };
}
