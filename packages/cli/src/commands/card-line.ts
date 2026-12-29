// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { AskDetailsInput } from "@beepyio/sdk";
import { messages } from "../i18n/index.js";
import { cutTo, hidesMore, length, MAX_LINE } from "../core/ask-details.js";
import { realPlace, type FileStates } from "../core/command-files.js";
import type { Runtime } from "../core/runtime.js";
import { maskCommand } from "../core/secret-mask.js";
import { holdsSql } from "../core/sql.js";

const t = messages.ask;

/** A name that one can read, and that ends where it seems to end. */
const READABLE = /^[\w./\\:~@+-]+$/;
/** The room that the names have at least, however much the sender says. */
const ROOM_FOR_NAMES = 40;

/** A place as a person knows it: from the folder of the ask, or from the home folder. */
function placeName(rt: Runtime, path: string): string {
  const from = (folder: string) => {
    const way = relative(folder, path);
    return way === "" || way.startsWith("..") || way === path ? null : way;
  };
  const here = from(rt.cwd);
  // A folder that is called `~` is not the home folder.
  if (here !== null) return here.startsWith("~") ? `.${sep}${here}` : here;
  const inHome = from(rt.homedir);
  return inHome === null ? path : `~${sep}${inHome}`;
}

/**
 * The files that were read and are compared again: how many, and the names of those that the ask may show. Programs that
 * the `PATH` leads to are compared too, but they are not among them.
 */
export interface Compared {
  readonly count: number;
  readonly names: readonly string[];
}

/**
 * All files in `states`, so none that was not read. `shown` is the command as the ask shows it: a name that does not
 * stand there may hold what is hidden in it, so it is only counted.
 */
export function comparedFiles(rt: Runtime, states: FileStates, shown: string): Compared {
  const places = new Set<string>();
  for (const [path, state] of states) {
    const real = realPlace(state);
    // Behind a link, `..` leads elsewhere than the path says.
    if (real !== null) places.add(resolve(path) === path ? path : real);
  }
  const all = [...places].map((place) => placeName(rt, place));
  const isFar = (name: string) => name.startsWith("~") || isAbsolute(name);
  // Those in the folder of the ask first: the last ones are lost when there is no room.
  const names = [...all.filter((name) => !isFar(name)), ...all.filter(isFar)].filter(
    (name) =>
      READABLE.test(name) &&
      shown.includes(name.replace(/^.*[/\\]/s, "")) &&
      maskCommand(name)?.text === name,
  );
  return { count: places.size, names };
}

/** Beepy's sentence about these files, with the names that fit into `room`; the others are counted. */
function sentence({ count, names }: Compared, room: number): string {
  if (count === 0) return t.comparedNone;
  const kept: string[] = [];
  let text = t.comparedCount(count);
  for (const name of names) {
    const longer = t.compared([...kept, name].join(", "), count - kept.length - 1);
    if (length(longer) > room) continue;
    kept.push(name);
    text = longer;
  }
  return text;
}

/** What the line under a command says. */
export interface CardLine {
  /** The command as the ask shows it. */
  readonly details: AskDetailsInput;
  /** False when a part of the command cannot be checked. */
  readonly isKnown: boolean;
  readonly compared: Compared;
  /** For the second ask: how it says what has changed, from the longest way to the shortest. */
  readonly changed?: readonly string[] | undefined;
  /** What Beepy says beside it. */
  readonly more?: readonly string[];
  /** What somebody else says about the command, its secrets hidden, and the words that mark it as theirs. */
  readonly said?: { readonly text: string | undefined; readonly by: (text: string) => string };
}

/**
 * The line under a command. Beepy's own words stand first and are never cut; then come the names, as far as there is
 * room, and at the end, in quotes, what somebody else says.
 */
export function cardLine({
  details,
  isKnown,
  compared,
  changed = [],
  more = [],
  said,
}: CardLine): string {
  const isAll = isKnown && !hidesMore(details) && !holdsSql(details.runs);
  const note = isAll ? [] : [t.notAllKnown];
  const line = (lead: string | undefined, files: string, last: readonly string[]) =>
    [...(lead === undefined ? [] : [lead]), ...note, files, ...more, ...last].join(" ");
  const shortest = sentence(compared, 0);
  const lead = changed.find((one) => length(line(one, shortest, [])) <= MAX_LINE) ?? changed.at(-1);
  /** What the files and the words of somebody else share. */
  const room = MAX_LINE - length(line(lead, "", []));
  const least = sentence(compared, Math.min(room, length(t.compared("", 0)) + ROOM_FOR_NAMES));
  const own = cutTo(said?.text ?? "", room - length(least) - length(said?.by("") ?? "") - 1);
  const last = said === undefined || own === undefined ? [] : [said.by(own)];
  const taken = last.reduce((sum, text) => sum + length(text) + 1, 0);
  return line(lead, sentence(compared, room - taken), last);
}
