// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { CliError } from "./errors.js";
import { baseName, isPasswordSwitch } from "./known-programs.js";
import { standsAsSecret } from "./secret-mask.js";
import { hiddenPlaces } from "./secret-places.js";
import { HIDDEN, walkShellLine } from "./shell-walk.js";

/** Stands in for a hidden value where the line uses it. It has the shape of no secret itself. */
const MARK = "x9".repeat(12);
/** `NAME=…`, `$NAME = "…"`, `NAME=(a …)`: a name that the line gives a hidden value. */
const GIVEN =
  /(?<![\w.$?&-])(?:\$(?:env:)?)?([A-Za-z_]\w{0,99})[ \t]{0,200}\+?=[ \t]{0,200}(?:\([^)…]*|"[^"…]*|'[^'…]*|[^\s"';&|…]*)…/gi;
/** `for NAME in a … b` */
const EACH = /\bfor\s{1,9}([A-Za-z_]\w{0,99})\s{1,9}in\b[^;\n…]*…/g;
/** No real line passes a secret on more often. */
const MAX_ROUNDS = 8;

const usesOf = (name: string) =>
  new RegExp(
    String.raw`\$(?:env:)?${name}(?!\w)|\$\{(?:env:)?[!#]?${name}(?:[^\w}][^}]{0,200})?\}|%${name}%|!${name}!`,
    "g",
  );

/**
 * The variables that the line gives a hidden value; null when it uses one where no secret goes, as in
 * `NAME=…; sh $NAME`.
 */
function secretNames(line: string): ReadonlySet<string> | null {
  let text = line;
  const names = new Set<string>();
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    // A use hands the hidden value on: `A=…; B=$A; sh $B`.
    const passed = text.replaceAll(MARK, HIDDEN);
    const before = names.size;
    for (const pattern of [GIVEN, EACH])
      for (const [, name] of passed.matchAll(pattern)) if (name !== undefined) names.add(name);
    if (names.size === before) break;
    if (round === MAX_ROUNDS - 1 || names.size > 50) return null;
    for (const name of names) text = text.replace(usesOf(name), MARK);
  }
  if (names.size === 0) return names;
  // `${!NAME}` reads a variable whose name is made while the line runs.
  if (line.includes("${!")) return null;
  const others = text.replace(
    new RegExp(String.raw`(?<!\w)(\w+)(\+?=["']?)${MARK}`, "g"),
    (all: string, name: string, sign: string) => (names.has(name) ? name + sign : all),
  );
  return standsAsSecret(others, MARK) ? names : null;
}

/**
 * Whether a line with hidden secrets still shows all that it runs. This is the one place that decides it: every hidden
 * value has to stand in a known place of a secret, behind a program that does nothing else with it. Such a value may be
 * neither a program, nor a script, nor a part of a line that is run, and when the line makes itself what it runs
 * (`$(…)`, a pipe into `sh`), nobody can say that no hidden value is in it.
 */
export function showsWhatRuns(masked: string): boolean {
  const names = secretNames(masked);
  if (names === null || hiddenPlaces(masked) === "other") return false;
  const { hidesWhatRuns, makesWhatRuns, codes } = walkShellLine(masked, {
    cwd: "/",
    homedir: "~",
    env: null,
  });
  // `python -c "…environ['NAME']…"` may run it.
  const isInCode = codes.some((code) =>
    [...names].some((name) => new RegExp(String.raw`(?<!\w)${name}(?!\w)`).test(code)),
  );
  return !hidesWhatRuns && !makesWhatRuns && !isInCode;
}

/** Is the value behind a `--password` hidden that takes none? What stands there is the name of the database then. */
function hidesDatabase(masked: string): boolean {
  const words = masked.split(/[\s"']+/);
  const at = words.findIndex((word, i) => word === "--password" && words[i + 1] === HIDDEN);
  return (
    at !== -1 && words.slice(0, at).some((word) => isPasswordSwitch(baseName(word), "--password"))
  );
}

/** Fails when the line, with its secrets hidden, does not show all that it runs. */
export function checkShown(masked: string): void {
  if (showsWhatRuns(masked)) return;
  throw new CliError(hidesDatabase(masked) ? "password_takes_no_value" : "secret_may_run");
}

/** Whether all that is hidden in such a line is surely a secret, and not only named like one. */
export const hidesOnlySecrets = (masked: string): boolean => hiddenPlaces(masked) === "sure";
