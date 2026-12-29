// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import {
  baseName,
  isFileTool,
  isKnownProgram,
  isOwnScript,
  isSecretName,
  PLAIN_SHELLS,
  SCRIPT_RUNNERS,
} from "./known-programs.js";
import { isSecretOption } from "./secret-mask.js";
import { readShellLine, type Word } from "./shell-line.js";
import { handsOn, HIDDEN } from "./shell-walk.js";

/*
 * Tells whether every hidden part of a line stands where a secret goes. A part that stands anywhere else could be a
 * folder, a file or a program, so the ask is refused then. It counts: the places that it knows, and all hidden parts.
 */

/** Stands in a word for what a shell fills in. */
const FILLED = "\0";
const MAX_NESTING = 4;

/** Options behind which a program takes data, a header or `NAME=value`, by the name of the program. */
const VALUE_OPTIONS: readonly { readonly program: RegExp; readonly option: RegExp }[] = [
  { program: /^(?:docker|podman)$/, option: /^(?:-e|--env|--build-arg)$/ },
  { program: /^kubectl$/, option: /^--(?:from-literal|env)$/ },
  { program: /^helm$/, option: /^--set(?:-string|-json)?$/ },
  { program: /^(?:terraform|tofu)$/, option: /^--?var$/ },
  {
    program: /^(?:curl|wget)$/,
    option:
      /^(?:-H|--header|-d|--data(?:-raw|-binary|-urlencode|-ascii)?|--json|-F|--form(?:-string)?|--post-data|--body-data|-b|--cookie)$/,
  },
  { program: /^gh$/, option: /^(?:-H|--header|-f|--raw-field|-F|--field)$/ },
  { program: /^(?:psql|mysql|mariadb)$/, option: /^(?:-c|-e|--command|--execute)$/ },
];
/** In an address: what stands in front of the `@`, or behind the `?`, and the path of a webhook that is its own secret. */
const IN_ADDRESS =
  /[A-Za-z][\w+.-]*:\/\/(?:[^\s'"/?@]*(?=@)|[^\s'"?…]*\?[^\s'"]*|hooks\.slack\.com\/[^\s'"]*)/g;
const CURL_USER = /^(?:-[A-Za-z]{0,10}?u|--(?:proxy-)?user)$/;
const CURL_USER_WORD = /^(?:-[A-Za-z]{0,10}?u|--(?:proxy-)?user=)[^:]*:[^:]*$/;
const MYSQL = /^(?:mysql[a-z]*|mariadb(?:-[a-z]+)?)$/;
const RUNS_ELSEWHERE = /^(?:docker|podman|kubectl)$/;

const countOf = (text: string): number => text.split(HIDDEN).length - 1;

const textOf = ({ parts }: Word): string =>
  parts.map((part) => (part.kind === "text" ? part.text : FILLED)).join("");

/** `NAME=…` with a name that says it is a secret, or with one that says it is an address. */
function countInSet(text: string): number {
  const name = /^(?:\0:)?([A-Za-z_]\w*)=/.exec(text)?.[1];
  if (name === undefined) return 0;
  if (isSecretName(name)) return countOf(text);
  return /(?:^|_)(?:URL|URI|DSN|PROXY)$/i.test(name) ? countInAddress(text) : 0;
}

function countInAddress(text: string): number {
  return [...text.matchAll(IN_ADDRESS)].reduce((sum, [address]) => sum + countOf(address), 0);
}

const isSet = (text: string): boolean => /^(?:\0:)?[A-Za-z_]\w*=/.test(text);

/** Where the program stands behind those that only start it; -1 when that is not clear. */
function programAt(texts: readonly string[], from: number): number {
  let at = from;
  for (;;) {
    const name = baseName(texts[at] ?? "");
    if (name === "sudo") {
      at += 1;
      for (; /^-[nEu]$/.test(texts[at] ?? ""); at += 1) if (texts[at] === "-u") at += 1;
    } else if (name === "xargs") {
      at += 1;
      for (; /^-(?:[0rt]|[nPLI]\S*)$/.test(texts[at] ?? ""); at += 1)
        if (/^-[nPLI]$/.test(texts[at] ?? "")) at += 1;
      // What comes to it may be an option, or a line for a shell.
      return handsOn(texts[at] ?? "") ? -1 : at;
    } else if (name === "timeout") at += 2;
    else if (/^(?:env|nohup|time|exec|command)$/.test(name)) at += 1;
    else return /^[-+]/.test(texts[at] ?? "") ? -1 : at;
    while (isSet(texts[at] ?? "")) at += 1;
  }
}

/** Does this program do its own work with these words, as far as one can say? */
function isTrusted(program: string, args: readonly string[]): boolean {
  const name = baseName(program);
  if (name === "" || program.includes(HIDDEN) || name.includes(FILLED)) return false;
  if (isOwnScript(program) && !program.includes(FILLED)) return true;
  if (PLAIN_SHELLS.has(name) || SCRIPT_RUNNERS.has(name)) {
    const [script = "-"] = args;
    return !/^-|^$|[\0…]|^\/+(?:dev|proc)\//.test(script);
  }
  if (isKnownProgram(name)) return !isFileTool(name);
  // A program that nobody here knows: at least it is given nothing that reads like a line, or like a part of one.
  return (
    /^[a-z][a-z0-9._-]*$/.test(name) && !handsOn(name) && !args.some((arg) => /[\s$\0]/.test(arg))
  );
}

/** How many hidden parts of the word at `at` stand in a place of a secret. */
function countInWord(name: string, args: readonly string[], at: number, nesting: number): number {
  const text = args[at] ?? "";
  const previous = args[at - 1] ?? "";
  const all = countOf(text);
  if (isSecretOption(previous) && !text.startsWith("-")) return all;
  if (/^--?[^=…]*=/.test(text)) {
    const option = text.slice(0, text.indexOf("="));
    if (isSecretOption(option)) return all;
    // `--from-literal=password=…`
    if (VALUE_OPTIONS.some((one) => one.program.test(name) && one.option.test(option))) return all;
  }
  if (VALUE_OPTIONS.some((one) => one.program.test(name) && one.option.test(previous))) return all;
  if (MYSQL.test(name) && /^-p[^\s]/.test(text)) return all;
  if (name === "curl" && (CURL_USER.test(previous) ? /^[^…]*:/ : CURL_USER_WORD).test(text))
    return all;
  const isLast = at === args.length - 1;
  const isRemoteLine = name === "ssh" && at > 0 && isLast;
  const isInnerLine =
    RUNS_ELSEWHERE.test(name) &&
    isLast &&
    /^-[le]{0,2}c$/.test(previous) &&
    PLAIN_SHELLS.has(args[at - 2] ?? "");
  if (isRemoteLine || isInnerLine) return countPlaces(text, nesting + 1);
  // Behind an option for a folder, it is none.
  return /^-(?:C|-?[\w-]*(?:dir|directory|cwd|prefix|root))$/.test(previous)
    ? 0
    : countInAddress(text);
}

/** How many hidden parts of a line stand in a place of a secret. */
function countPlaces(line: string, nesting: number): number {
  if (nesting > MAX_NESTING) return 0;
  let count = 0;
  /** Files that the line has written into. */
  const written = new Set<string>();
  const { steps, namesCommands } = readShellLine(line);
  if (namesCommands) return 0;
  for (const step of steps) {
    if (step.kind !== "command") continue;
    const texts = step.words.map(textOf);
    if (texts[0] === "alias") return 0;
    let start = 0;
    while (isSet(texts[start] ?? "")) start += 1;
    // `$NAME = "…"` in PowerShell, whose variables are no program.
    const isAssignment =
      texts[1] === "=" && texts.length === 3 && /^\0(?::\w+)?$/.test(texts[0] ?? "");
    const isExport = /^(?:export|declare|typeset|local|readonly)$/.test(texts[start] ?? "");
    const at = isExport || isAssignment ? texts.length : programAt(texts, start);
    // Whatever cannot be told adds nothing to the count.
    const end = at === -1 ? start : at;
    for (const text of texts.slice(0, end)) count += countInSet(text);
    if (isAssignment) count += countOf(texts[2] ?? "");
    const program = texts[end] ?? "";
    if (at !== -1 && program !== "") {
      const args = texts.slice(end + 1);
      const name = baseName(program);
      if (written.has(name) || (PLAIN_SHELLS.has(name) && written.has(baseName(args[0] ?? ""))))
        return 0;
      const isLine =
        PLAIN_SHELLS.has(name) && /^-[le]{0,2}c$/.test(args[0] ?? "") && args.length === 2;
      if (isLine) count += countPlaces(args[1] ?? "", nesting + 1);
      else if (isTrusted(program, args))
        for (const [i, text] of args.entries()) {
          if (!text.includes(HIDDEN)) continue;
          // Behind a shell of its own, the word may be a part of what that shell runs.
          const isHandedOn = args.slice(0, i - 2).some((arg) => PLAIN_SHELLS.has(baseName(arg)));
          if (!isHandedOn) count += countInWord(name, args, i, nesting);
        }
    } else if (at === -1) return 0;
    for (const { kind, writes, word } of step.redirects)
      if (kind === "file" && writes) written.add(baseName(textOf(word)));
  }
  return count;
}

/** Whether every hidden part of a line, as the ask would show it, stands in a known place of a secret. */
export const showsOnlySecretsHidden = (masked: string): boolean =>
  countPlaces(masked, 0) === countOf(masked);
