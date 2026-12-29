// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { createHash } from "node:crypto";
import { constants, readdirSync, realpathSync, statSync } from "node:fs";
import { access, open, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Words } from "./command-words.js";
import type { Hidden } from "./secret-mask.js";
import { CliError } from "./errors.js";
import {
  findWindowsProgram,
  isFileOrUnknown,
  LINE_BREAK_REFUSED,
  windowsSpawn,
  type Program,
  type Runtime,
} from "./runtime.js";
import { isPlainCommand, isPlainLine, type PlainWorld } from "./plain-line.js";
import { MAX_FOLDERS, walkShellLine, walkWords, type Walk } from "./shell-walk.js";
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
  // Behind a link that takes its place, the same names are other files.
  if (info.isDirectory()) return `folder ${real}`;
  return info.isFile() ? `file ${await hashOf(real, check)} ${real}` : "other";
}

/** A program that only the `PATH` leads to: read as any file, but the command does not name it as one. */
const PROGRAM = "program ";

/** The real place of a file that was read, but for such a program; null when there was none to read. */
export const realPlace = (state: string): string | null =>
  /^file \S+ (.+)$/s.exec(state)?.[1] ?? null;

/** By path: what stood there at one moment. */
export type FileStates = ReadonlyMap<string, string>;

/** The program and the files that a command names, as they were at one moment. */
export interface CommandFiles {
  readonly program: Program;
  readonly states: FileStates;
}

/** What is to be read: files that the command names, and programs that the `PATH` leads to. */
interface Paths {
  readonly files: ReadonlySet<string>;
  readonly programs: ReadonlySet<string>;
}

/** What stands at each of these paths now. Fails when one cannot be read: it could change unseen. */
async function statesOf(
  { files, programs }: Paths,
  check: () => void = () => undefined,
): Promise<FileStates> {
  const states = new Map<string, string>();
  for (const path of new Set([...files, ...programs])) {
    check();
    try {
      const state = await stateOf(path, check);
      states.set(path, files.has(path) ? state : state.replace(/^file /, PROGRAM));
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
  const paths = await pathsOf(rt, followCommand(rt, words), () => undefined);
  const files = new Set(paths.files);
  const programs = new Set(paths.programs);
  if (program.kind === "file") programs.add(resolve(rt.cwd, program.path));
  for (const word of words) for (const place of placesIn(word)) files.add(resolve(rt.cwd, place));
  return { program, states: await statesOf({ files, programs }) };
}

/** Commands and options behind which a PowerShell line goes on in another folder. */
const MOVES = /^(?:-C|cd|sl|pushd|chdir|(?:set|push)-location)$/i;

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

/** How long the files of a shell line may take to read. */
const SHELL_FILES_MS = 30_000;

type Places = Pick<Walk, "texts" | "programs" | "scripts" | "searchPaths" | "folders">;

export type Followed = Places & {
  /** False when the ask has to say that a part of the line cannot be checked. */
  readonly isKnown: boolean;
};

/** As {@link walkShellLine}, by the words alone: for PowerShell, whose lines are not read any closer. */
function followWords(rt: Runtime, line: string): Places & Pick<Walk, "isKnown"> {
  const words = shellWords(line, "powershell").map((word) => ({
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
    if (folders.size > MAX_FOLDERS) break;
  }
  return {
    texts: new Set(words.map(({ text }) => text)),
    programs: new Set(words.filter((word) => word.startsProgram).map(({ text }) => text)),
    scripts: new Set(),
    searchPaths: new Set(),
    folders,
    isKnown: true,
  };
}

const worldOf = ({ cwd, homedir, env }: Runtime) => ({ cwd, homedir, env });

function isRealFolder(from: string, to: string): boolean {
  try {
    const path = resolve(realpathSync(from), to);
    // Behind a link, `..` leads a shell elsewhere than a program.
    if (to.includes("..") && realpathSync(from) !== resolve(from)) return false;
    return realpathSync(path) === path && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function kindOf(from: string, name: string): "file" | "folder" | null {
  try {
    const info = statSync(resolve(from, name));
    return info.isFile() ? "file" : info.isDirectory() ? "folder" : null;
  } catch {
    return null;
  }
}

/** Looks for a name with an ending; it reads each folder once, however many words name something in it. */
function longerNames(): PlainWorld["hasLonger"] {
  const entries = new Map<string, readonly string[]>();
  const entriesOf = (folder: string) => {
    const known = entries.get(folder);
    if (known !== undefined) return known;
    let found: readonly string[] = [];
    try {
      found = readdirSync(folder);
    } catch {
      // No folder, or none that may be read: then nothing in it is started either.
    }
    entries.set(folder, found);
    return found;
  };
  return (from, name) => {
    const path = resolve(from, name);
    const start = `${basename(path)}.`;
    return entriesOf(dirname(path)).some((entry) => entry.startsWith(start));
  };
}

const plainWorldOf = (rt: Runtime): PlainWorld => ({
  ...worldOf(rt),
  isRealFolder,
  kindOf,
  hasLonger: longerNames(),
});

/**
 * What a line for a shell names and where it goes, as far as one can tell without running it. `isKnown` needs two yeses:
 * the line is understood whole, and nothing in it was found to be known only while it runs.
 */
export function followLine(rt: Runtime, line: string, shell: "posix" | "powershell"): Followed {
  const walk = shell === "posix" ? walkShellLine(line, worldOf(rt)) : followWords(rt, line);
  const { texts, programs, scripts, searchPaths, folders } = walk;
  const isKnown = walk.isKnown && isPlainLine(line, plainWorldOf(rt), shell);
  return { texts, programs, scripts, searchPaths, folders, isKnown };
}

/** The same for the words of a command that starts without a shell of its own, such as `sh -c '…'`. */
export function followCommand(rt: Runtime, words: Words): Followed {
  const walk = walkWords(words, worldOf(rt));
  const { texts, programs, scripts, searchPaths, folders } = walk;
  const isKnown = walk.isKnown && isPlainCommand(words, plainWorldOf(rt));
  return { texts, programs, scripts, searchPaths, folders, isKnown };
}

/** Behind a link, `..` leads the system to another place than the names alone say. */
const throughLink = (from: string, place: string): readonly string[] =>
  /[^/\\.][/\\]+(?:\.[/\\]+)*\.\./.test(isAbsolute(place) ? place : `x/${place}`)
    ? [isAbsolute(place) ? place : `${from}/${place}`]
    : [];

/** Every path that may be meant: each name from each folder, and the programs that the `PATH` leads to. */
async function pathsOf(
  rt: Runtime,
  { texts, programs, scripts, searchPaths, folders }: Places,
  check: () => void,
): Promise<Paths> {
  if (folders.size > MAX_FOLDERS) throw new CliError("command_files_too_slow");
  const paths = new Set<string>();
  const onPath = new Set<string>();
  for (const text of texts) {
    check();
    for (const place of placesIn(text))
      for (const from of folders)
        for (const path of [resolve(from, place), ...throughLink(from, place)]) paths.add(path);
  }
  const searched = [rt.env.PATH, ...searchPaths];
  for (const text of scripts) {
    if (text === "" || /[/\\\0]/.test(text)) continue;
    for (const PATH of searched)
      for (const entry of (PATH ?? DEFAULT_PATH).split(rt.platform === "win32" ? ";" : ":"))
        for (const folder of entry.startsWith("/") ? [rt.cwd] : folders) {
          check();
          paths.add(resolve(folder, entry, text));
        }
  }
  for (const text of programs) {
    if (/[/\\]/.test(text)) continue;
    for (const PATH of searched) {
      // A place such as `./bin` on the PATH counts from where the line is.
      const isFixed = (PATH ?? DEFAULT_PATH).split(":").every((entry) => entry.startsWith("/"));
      for (const cwd of rt.platform === "win32" || isFixed ? [rt.cwd] : folders) {
        check();
        const program = await findProgram({ ...rt, cwd, env: { ...rt.env, PATH } }, text);
        if (program?.kind === "file") onPath.add(resolve(cwd, program.path));
      }
    }
  }
  return { files: paths, programs: onPath };
}

/**
 * Reads every file that a line for a shell names, as {@link readCommandFiles} does for the words of a command: from each
 * folder that the line may be in, and the programs it finds on the `PATH`. What only the running shell knows (a pattern,
 * the output of a command) is not seen: {@link followLine} says whether there is any.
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
  return statesOf(await pathsOf(rt, followLine(rt, line, shell), check), check);
}

/** Fails when a hidden value is the name of a file or a program: the person would not see what the command names. */
export async function checkHidden(
  rt: Runtime,
  hidden: readonly Hidden[],
  known?: FileStates,
): Promise<void> {
  const states =
    known ??
    (await statesOf({
      files: new Set(hidden.map(({ text }) => resolve(rt.cwd, text)).filter((p) => !isDevice(p))),
      programs: new Set(),
    }));
  for (const { text, isShape } of hidden) {
    for (const [path, state] of states)
      if (
        (state.startsWith("file ") || state.startsWith(PROGRAM)) &&
        path === resolve(path, "..", text)
      )
        throw new CliError("secret_may_run");
    // `PASSWORD=test` is no program because there is one of this name.
    if (isShape && (await findProgram(rt, text)) !== null) throw new CliError("secret_may_run");
  }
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
