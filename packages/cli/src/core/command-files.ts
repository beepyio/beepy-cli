// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, open, realpath, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Words } from "./command-words.js";
import { CliError } from "./errors.js";
import {
  findWindowsProgram,
  isFileOrUnknown,
  LINE_BREAK_REFUSED,
  windowsSpawn,
  type Program,
  type Runtime,
} from "./runtime.js";
import { shellWords } from "./shell-words.js";
import { windowsSystemDir } from "./windows-store.js";

/** Where a shell looks for programs when `PATH` is not set. */
const DEFAULT_PATH = "/usr/bin:/bin";

async function isRunnable(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The file that `word` starts, as the system finds it: the place it names, else the first match on the `PATH`. */
async function findProgram(rt: Runtime, word: string): Promise<Program | null> {
  if (word === "") return null;
  if (rt.platform === "win32")
    return findWindowsProgram(word, {
      cwd: rt.cwd,
      path: rt.env.PATH,
      pathext: rt.env.PATHEXT,
      isFile: isFileOrUnknown,
    });
  // A script sees the path it is started by, so a place stays as it was typed.
  if (word.includes("/"))
    return (await isRunnable(resolve(rt.cwd, word))) ? { kind: "file", path: word } : null;
  // An empty entry is the current folder.
  for (const folder of (rt.env.PATH ?? DEFAULT_PATH).split(":")) {
    const path = resolve(rt.cwd, folder, word);
    if (await isRunnable(path)) return { kind: "file", path };
  }
  return null;
}

/** What may stand around a file name inside a word: `--config=a.yml`, `@data.json`, `a:b`, `sh -c "./a.sh && ./b.sh"`. */
const AROUND = /[\s'"`=,:;@|&()<>{}$]+/;

/** An address is no file here. A part of it could read as a network folder on Windows, and looking there is a call. */
const ADDRESS = /[a-z][a-z0-9+.-]*:\/\/[^\s'"`]*/gi;

/** Every part of a word that may name a file. */
function placesIn(word: string): string[] {
  const places = [word, ...word.replace(ADDRESS, " ").split(AROUND)];
  // A name may hold one of those characters itself.
  for (const lead of [/^@/, /^[^=]*=@?/, /^-[A-Za-z][=@]?/]) places.push(word.replace(lead, ""));
  if (/^file:\/\//i.test(word)) {
    try {
      places.push(fileURLToPath(word));
    } catch {
      // No address of a file on this computer.
    }
  }
  return places.filter((place) => place !== "" && !place.includes("\0"));
}

/** Devices and the system's own views: they have no content to compare, and reading one may take the command's input. */
const isDevice = (path: string): boolean => /^\/(?:dev|proc|sys)(?:\/|$)/.test(path);

async function hashOf(path: string, check?: () => void): Promise<string> {
  const file = await open(path, "r");
  try {
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      check?.();
      hash.update(chunk as Buffer);
    }
    return hash.digest("hex");
  } finally {
    await file.close();
  }
}

const NOT_THERE: ReadonlySet<unknown> = new Set(["ENOENT", "ENOTDIR", "ENAMETOOLONG", "EINVAL"]);

/** What stands at a path: a file by its real place and its content, else only what kind of thing it is. */
async function stateOf(path: string, check?: () => void): Promise<string> {
  if (isDevice(path)) return "device";
  let real: string;
  try {
    real = await realpath(path);
  } catch (error) {
    if (NOT_THERE.has((error as NodeJS.ErrnoException).code)) return "nothing";
    throw error;
  }
  if (isDevice(real)) return "device";
  const info = await stat(real);
  if (info.isDirectory()) return "folder";
  return info.isFile() ? `file ${await hashOf(real, check)} ${real}` : "other";
}

/** By path: what stood there at one moment. */
export type FileStates = ReadonlyMap<string, string>;

/** The program and the files that a command names, as they were at one moment. */
export interface CommandFiles {
  readonly program: Program;
  readonly states: FileStates;
}

/** What stands at each of these paths now. Fails when one cannot be read: it could change unseen. */
async function statesOf(
  paths: Iterable<string>,
  check: () => void = () => undefined,
): Promise<FileStates> {
  const states = new Map<string, string>();
  for (const path of paths) {
    check();
    try {
      states.set(path, await stateOf(path, check));
    } catch (error) {
      if (error instanceof CliError) throw error;
      throw new CliError("command_file_unreadable", basename(path));
    }
  }
  return states;
}

/**
 * Finds the program and reads every file that the words name: SHA-256 of the content, and the real place behind links.
 * Fails when there is no such program, or when one of the files cannot be read: it could change unseen.
 */
export async function readCommandFiles(rt: Runtime, words: Words): Promise<CommandFiles> {
  const program = await findProgram(rt, words[0]);
  if (program === null) throw new CliError("command_not_found", words[0]);
  if (rt.platform === "win32") checkForCmd(rt, words, program);
  const paths = new Set(program.kind === "file" ? [resolve(rt.cwd, program.path)] : []);
  for (const word of words) for (const place of placesIn(word)) paths.add(resolve(rt.cwd, place));
  return { program, states: await statesOf(paths) };
}

/** Commands and options behind which a shell line, or a program in it (`git -C`), goes on in another folder. */
const MOVES = /^(?:-C|[cC][dD]|pushd|chdir|[sS]et-[lL]ocation)$/;

/** A word with its home folder and its variables filled in, as far as they are known here. */
function filledIn(rt: Runtime, word: string): string {
  return word
    .replace(/^~(?=$|[/\\])/, () => rt.homedir)
    .replace(
      /\$(?:env:)?(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/gi,
      (all: string, bare: string | undefined, braced: string | undefined) => {
        const name = bare ?? braced ?? "";
        return rt.env[name] ?? (name.toUpperCase() === "HOME" ? rt.homedir : all);
      },
    );
}

/** Every file is looked for in every folder that a shell line moves to; no real one moves this often. */
const MAX_FOLDERS = 40;
/** How long the files of a shell line may take to read. */
const SHELL_FILES_MS = 30_000;

/**
 * Reads every file that a line for a shell names, as {@link readCommandFiles} does for the words of a command: from the
 * folder it starts in, from each folder it moves to with `cd`, and the programs it finds on the `PATH`. What only the
 * running shell knows (a pattern, the output of a command) is not seen.
 */
export async function readShellFiles(
  rt: Runtime,
  line: string,
  shell: "posix" | "powershell",
): Promise<FileStates> {
  const until = rt.now() + SHELL_FILES_MS;
  const check = () => {
    if (rt.now() > until) throw new CliError("command_files_too_slow");
  };
  const words = shellWords(line, shell).map((word) => ({
    ...word,
    text: filledIn(rt, word.text),
  }));
  const folders = new Set([rt.cwd]);
  let folder = rt.cwd;
  for (const [i, { text }] of words.entries()) {
    if (!MOVES.test(words[i - 1]?.text ?? "")) continue;
    // `cd a; cd b` goes to a/b, `(cd a); cd b` to b.
    folders.add(resolve(rt.cwd, text));
    folder = resolve(folder, text);
    folders.add(folder);
    if (folders.size > MAX_FOLDERS) throw new CliError("command_files_too_slow");
  }
  const paths = new Set<string>();
  for (const { text, startsProgram } of words) {
    check();
    for (const place of placesIn(text)) for (const from of folders) paths.add(resolve(from, place));
    if (!startsProgram || /[/\\]/.test(text)) continue;
    const program = await findProgram(rt, text);
    if (program?.kind === "file") paths.add(resolve(rt.cwd, program.path));
  }
  return statesOf(paths, check);
}

/** cmd.exe ends a command at a line break, so such a word cannot be passed on: said before anybody is asked. */
function checkForCmd(rt: Runtime, words: Words, program: Program): void {
  try {
    windowsSpawn(words, program, windowsSystemDir(rt.env));
  } catch (error) {
    if ((error as { code?: unknown }).code !== LINE_BREAK_REFUSED) throw error;
    throw new CliError("command_line_break");
  }
}

/** What is no longer as it was. */
export interface FileChange {
  readonly name: string;
  /** The file is no longer there, so there is nothing to ask about again. */
  readonly isGone: boolean;
}

/** The first file that is not as it was; null when all are. One that is gone counts before one that has changed. */
export function firstChange(before: FileStates, now: FileStates): FileChange | null {
  let change: FileChange | null = null;
  for (const path of new Set([...before.keys(), ...now.keys()])) {
    const was = before.get(path) ?? "nothing";
    const is = now.get(path) ?? "nothing";
    if (was === is) continue;
    // Another program may stand first on the PATH now; the old file need not be gone then.
    const isGone = is === "nothing" && now.has(path);
    if (change === null || isGone) change = { name: basename(path), isGone };
  }
  return change;
}

/** The first file that is not as it was before the ask; null when all are. Fails when one cannot be read anymore. */
export async function changeSince(
  rt: Runtime,
  words: Words,
  before: CommandFiles,
): Promise<{ readonly now: CommandFiles; readonly change: FileChange | null }> {
  let now: CommandFiles;
  try {
    now = await readCommandFiles(rt, words);
  } catch (error) {
    if (!(error instanceof CliError) || error.code !== "command_not_found") throw error;
    return { now: before, change: { name: basename(words[0]), isGone: true } };
  }
  return { now, change: firstChange(before.states, now.states) };
}
