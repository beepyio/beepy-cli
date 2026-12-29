// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import {
  baseName,
  holdsSecret,
  isFileTool,
  isKnownProgram,
  isOwnScript,
  isPasswordSwitch,
  isSecretName,
  namesThings,
  PLAIN_SHELLS,
  SCRIPT_RUNNERS,
} from "./known-programs.js";
import { isSecretOption } from "./secret-mask.js";
import { endsAsSecret, saysWhichSecret } from "./secret-names.js";
import { readShellLine, type Word } from "./shell-line.js";
import { handsOn, HIDDEN } from "./shell-walk.js";

/*
 * Tells whether every hidden part of a line stands where a secret goes. A part that stands anywhere else could be a
 * folder, a file or a program, so the ask is refused then. It counts: the places that it knows, and all hidden parts.
 * Some places only look like one of a secret: `--rotate-token x` may name what is hit. There the ask has to say so.
 */

/** How many hidden parts stand surely in the place of a secret, and how many only seem to. */
interface Count {
  readonly sure: number;
  readonly likely: number;
}

const NONE: Count = { sure: 0, likely: 0 };
const sure = (count: number): Count => ({ sure: count, likely: 0 });
const likely = (count: number): Count => ({ sure: 0, likely: count });
const sum = (a: Count, b: Count): Count => ({
  sure: a.sure + b.sure,
  likely: a.likely + b.likely,
});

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
const TAKES_ORDERS = /^(?:psql|mysql|mariadb)$/;
const MYSQL = /^(?:mysql[a-z]*|mariadb(?:-[a-z]+)?)$/;
/** `\cd`, `\i`, `\!` of psql, `\.` and `source` of mysql: what follows is a folder, a file or a program. */
const HAS_ORDERS = /\\[A-Za-z!.]|(?:^|[\s;])(?:source|system)\s/;
/** `NAME=…` as a word, in a list (`A=b,NAME=…`), behind an option or in `{…}`. */
const NAMED = /(?:^|[,{=:])([A-Za-z_]\w*)=(?:[a-z]{2,6}_)?…(?=$|[,}])/g;
/** Behind these stands a folder or a file, whatever it is called. */
const PLACE_OPTION = /^-(?:[Cf]|-?[\w-]*(?:dir|directory|cwd|prefix|root|file|filename|config))$/;
const RUNS_ELSEWHERE = /^(?:docker|podman|kubectl)$/;

const countOf = (text: string): number => text.split(HIDDEN).length - 1;

/** `NAME=…`, `"name": "…"`, `Name: …`, but not `name:…@host`. */
const BEHIND_NAME = /([A-Za-z_][\w.-]*)(?:[\\`]*["'])*\s{0,9}[:=]\s{0,9}(?:[\\`]*["'])*…(?!@)/g;
/** Of `all` hidden parts: one behind a name that does not end as a secret's does may be something else. */
function judged(text: string, all: number): Count {
  const names = [...text.matchAll(BEHIND_NAME)].filter(([, name = ""]) => !endsAsSecret(name));
  const some = Math.min(all, names.length);
  return { sure: all - some, likely: some };
}

const textOf = ({ parts }: Word): string =>
  parts.map((part) => (part.kind === "text" ? part.text : FILLED)).join("");

/** `NAME=…` with a name that says it is a secret, or with one that says it is an address. */
function countInSet(text: string): number {
  const name = /^(?:\0:)?([A-Za-z_]\w*)=/.exec(text)?.[1];
  if (name === undefined) return 0;
  if (isSecretName(name) || saysWhichSecret(name)) return countOf(text);
  return /(?:^|_)(?:URL|URI|DSN|PROXY)$/i.test(name) ? countInAddress(text) : 0;
}

function countInAddress(text: string): number {
  return [...text.matchAll(IN_ADDRESS)].reduce((all, [address]) => all + countOf(address), 0);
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
function countInWord(name: string, args: readonly string[], at: number, nesting: number): Count {
  const text = args[at] ?? "";
  const previous = args[at - 1] ?? "";
  const all = countOf(text);
  if (isPasswordSwitch(name, previous) || /^-C./.test(text)) return NONE;
  if (holdsSecret(name, args, at)) return sure(all);
  if (isSecretOption(previous) && !text.startsWith("-")) return likely(all);
  const option = /^--?[^=…]*(?==)/.exec(text)?.[0] ?? "";
  if (isSecretOption(option) || endsAsSecret(option) || saysWhichSecret(option)) return likely(all);
  // `--from-literal=password=…`
  if (
    VALUE_OPTIONS.some(
      (one) => one.program.test(name) && (one.option.test(option) || one.option.test(previous)),
    )
  )
    return TAKES_ORDERS.test(name) && HAS_ORDERS.test(text) ? NONE : judged(text, all);
  if (MYSQL.test(name) && /^-p[^\s]/.test(text)) return sure(all);
  if (name === "curl" && (CURL_USER.test(previous) ? /^[^…]*:/ : CURL_USER_WORD).test(text))
    return sure(all);
  const isLast = at === args.length - 1;
  const isRemoteLine = name === "ssh" && at > 0 && isLast;
  const isInnerLine =
    RUNS_ELSEWHERE.test(name) &&
    isLast &&
    /^-[le]{0,2}c$/.test(previous) &&
    PLAIN_SHELLS.has(args[at - 2] ?? "");
  if (isRemoteLine || isInnerLine) return countPlaces(text, nesting + 1);
  if (PLACE_OPTION.test(previous)) return NONE;
  const inAddress = countInAddress(text);
  return inAddress > 0 || /\s/.test(text) || namesThings(name)
    ? judged(text, inAddress)
    : likely(
        [...text.matchAll(NAMED)].filter(
          ([, word = ""]) => isSecretName(word) || saysWhichSecret(word),
        ).length,
      );
}

/** How many hidden parts of a line stand in a place of a secret. */
function countPlaces(line: string, nesting: number): Count {
  if (nesting > MAX_NESTING) return NONE;
  let count = NONE;
  /** Files that the line has written into. */
  const written = new Set<string>();
  const { steps, namesCommands } = readShellLine(line);
  if (namesCommands) return NONE;
  for (const step of steps) {
    if (step.kind !== "command") continue;
    const texts = step.words.map(textOf);
    if (texts[0] === "alias") return NONE;
    let start = 0;
    while (isSet(texts[start] ?? "")) start += 1;
    // `$NAME = "…"` in PowerShell, whose variables are no program.
    const isAssignment =
      texts[1] === "=" && texts.length === 3 && /^\0(?::\w+)?$/.test(texts[0] ?? "");
    const isExport = /^(?:export|declare|typeset|local|readonly)$/.test(texts[start] ?? "");
    const at = isExport || isAssignment ? texts.length : programAt(texts, start);
    // Whatever cannot be told adds nothing to the count.
    const end = at === -1 ? start : at;
    for (const text of texts.slice(0, end)) count = sum(count, judged(text, countInSet(text)));
    if (isAssignment) count = sum(count, sure(countOf(texts[2] ?? "")));
    const program = texts[end] ?? "";
    if (at !== -1 && program !== "") {
      const args = texts.slice(end + 1);
      const name = baseName(program);
      if (written.has(name) || (PLAIN_SHELLS.has(name) && written.has(baseName(args[0] ?? ""))))
        return NONE;
      const isLine =
        PLAIN_SHELLS.has(name) && /^-[le]{0,2}c$/.test(args[0] ?? "") && args.length === 2;
      if (isLine) count = sum(count, countPlaces(args[1] ?? "", nesting + 1));
      else if (isTrusted(program, args))
        for (const [i, text] of args.entries()) {
          if (!text.includes(HIDDEN)) continue;
          // Behind a shell of its own, the word may be a part of what that shell runs.
          const isHandedOn = args.slice(0, i - 2).some((arg) => PLAIN_SHELLS.has(baseName(arg)));
          if (!isHandedOn) count = sum(count, countInWord(name, args, i, nesting));
        }
    } else if (at === -1) return NONE;
    for (const { kind, writes, word } of step.redirects)
      if (kind === "file" && writes) written.add(baseName(textOf(word)));
  }
  return count;
}

/**
 * Where the hidden parts of a line stand, as the ask would show it: each in a known place of a secret, some only in one
 * that is named like it, or some in another.
 */
export function hiddenPlaces(masked: string): "sure" | "likely" | "other" {
  const count = countPlaces(masked, 0);
  if (count.sure + count.likely !== countOf(masked)) return "other";
  return count.likely === 0 ? "sure" : "likely";
}
