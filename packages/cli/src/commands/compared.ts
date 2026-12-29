// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { relative, sep } from "node:path";
import type { AskDetailsInput } from "@beepyio/sdk";
import { messages } from "../i18n/index.js";
import { hidesMore } from "../core/ask-details.js";
import type { FileStates, Followed } from "../core/command-files.js";
import type { Runtime } from "../core/runtime.js";
import { maskCommand } from "../core/secret-mask.js";

/** How long the line with the names may be: another part has to fit beside it. */
const MAX_NAMES = 100;
/** A name that one can read, and that ends where it seems to end. */
const READABLE = /^[\w./\\:~@+-]+$/;

/** A place as a person knows it: from the folder of the ask, or from the home folder. */
function placeName(rt: Runtime, path: string): string {
  const from = (folder: string) => {
    const way = relative(folder, path);
    return way === "" || way.startsWith("..") || way === path ? null : way;
  };
  const inHome = from(rt.homedir);
  return from(rt.cwd) ?? (inHome === null ? path : `~${sep}${inHome}`);
}

/**
 * The line that names the files a command starts or reads, of those that were compared; undefined when there is none.
 * `shown` is the command as the ask shows it: a name that does not stand there may hold what is hidden in it.
 */
export function comparedLine(
  rt: Runtime,
  paths: ReadonlySet<string>,
  states: FileStates,
  shown: string,
): string | undefined {
  const files = [...paths].filter((path) => states.get(path)?.startsWith("file ") === true);
  const names = files
    .map((path) => placeName(rt, path))
    .filter(
      (name) =>
        READABLE.test(name) &&
        shown.includes(name.replace(/^.*[/\\]/s, "")) &&
        maskCommand(name)?.text === name,
    );
  for (let count = names.length; count > 0; count -= 1) {
    const line = messages.ask.compared(names.slice(0, count).join(", "), files.length - count);
    if (line.length <= MAX_NAMES) return line;
  }
  return undefined;
}

/** What the ask says of a command that starts after a yes: what was compared, and whether that may not be all. */
export function checkedLines(
  rt: Runtime,
  { compared, isKnown }: Followed,
  states: FileStates,
  details: AskDetailsInput,
): readonly string[] {
  const names = comparedLine(rt, compared, states, details.runs);
  const isAll = isKnown && !hidesMore(details);
  return [...(names === undefined ? [] : [names]), ...(isAll ? [] : [messages.ask.notAllKnown])];
}
