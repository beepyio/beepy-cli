// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { execFile, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { fstatSync, realpathSync, statSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { win32 } from "node:path";
import { createInterface } from "node:readline";
import { CliError } from "./errors.js";
import { ExitCode } from "./exit-codes.js";
import { directFetchOptions, followEnvProxy } from "./proxy.js";
import { queryBackground } from "./terminal-query.js";
import { windowsSystemDir } from "./windows-store.js";

export interface ExecResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** How a wrapped command ended: its exit code, or the signal that killed it (never both). */
export interface ChildExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

/** A wrapped command while it runs. */
export interface Child {
  /** Resolves when the command ends; rejects (code `ENOENT`, `EACCES` …) when it could not start. */
  readonly exited: Promise<ChildExit>;
  /** Sends a signal to the command; nothing when it has already ended. */
  kill(signal: NodeJS.Signals): void;
}

/** Everything the commands need from the machine. bin/ uses {@link processRuntime}; tests pass their own. */
export interface Runtime {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly nodeVersion: string;
  readonly homedir: string;
  /** The folder the command was started in (`beepy agent setup` looks there for a project's agent files). */
  readonly cwd: string;
  readonly hostname: string;
  /** The running program (Node, or the single-file beepy program), symlinks resolved. */
  readonly execPath: string;
  /** The script Node runs (symlinks resolved); "" for the single-file program. */
  readonly scriptPath: string;
  /** True in the single-file program built with Bun, false under Node. */
  readonly compiled: boolean;
  readonly stdinIsTTY: boolean;
  /**
   * Asks the terminal for its background colour (OSC 11); its raw answer, "" when none came in `timeoutMs`, null when
   * there is no terminal. The answer never reaches the screen or the next program's input.
   */
  queryBackground(timeoutMs: number): Promise<string | null>;
  /** stdin is a pipe, a file or a socket: something was handed in. False for a terminal, `/dev/null` and a closed stdin. */
  readonly stdinIsPiped: boolean;
  /** The only way to the network: calls to the Beepy API the user points at, and the daily "new version" check. */
  fetch(request: Request): Promise<Response>;
  /**
   * Runs a program without a shell. Rejects (code `ENOENT`) when the program does not exist, and when it is still
   * running after `timeoutMs` (default 60 s; the program is stopped).
   */
  exec(
    file: string,
    args: readonly string[],
    input?: string,
    timeoutMs?: number,
  ): Promise<ExecResult>;
  /** Opens a URL in the default browser; false when no opener could be started. */
  openUrl(url: string): Promise<boolean>;
  /** Reads stdin to its end; with `maxBytes`, stops and fails with `input_too_large` past that size. */
  readStdin(maxBytes?: number): Promise<string>;
  /**
   * stdin line by line as it comes (`beepy mcp`); ends when stdin closes. stdin is left unread until the first line is
   * asked for, so a caller may do other work first: what was sent meanwhile waits there.
   */
  stdinLines(): AsyncIterable<string>;
  now(): number;
  /** Resolves after `ms`, or at once when `signal` aborts (its timer is cleared, so it never keeps the process alive). */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /**
   * Runs `handler` on the first Ctrl-C; the returned function removes it. A second one ends the process as usual, and
   * so does the time: what still holds the process 4 seconds after the first is not waited for.
   */
  onInterrupt(handler: () => void): () => void;
  /** A terminal is attached to stdin, stdout or stderr: Ctrl-C there reaches every program in the foreground. */
  readonly hasTerminal: boolean;
  /**
   * Starts a command the user wrapped, with stdin, stdout and stderr inherited. With `onOutput`, stdout and stderr go
   * through a pipe instead: every byte is passed on unchanged and also handed to `onOutput`. `program` is what the first
   * word stands for, when the caller has looked it up: that is started, and nothing is looked up again.
   */
  spawn(
    argv: readonly [string, ...string[]],
    onOutput?: (chunk: Uint8Array) => void,
    program?: Program,
  ): Child;
  /** Runs `handler` on every one of these signals until the returned function removes it. */
  onSignals(
    signals: readonly NodeJS.Signals[],
    handler: (signal: NodeJS.Signals) => void,
  ): () => void;
  /** Ends this process with `signal` once stdout and stderr are written, as the wrapped command ended. */
  raise(signal: NodeJS.Signals): void;
}

const EXEC_TIMEOUT_MS = 60_000;

function exec(
  file: string,
  args: readonly string[],
  input?: string,
  timeoutMs = EXEC_TIMEOUT_MS,
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { timeout: timeoutMs, windowsHide: true, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (error !== null && typeof error.code !== "number") {
          reject(Object.assign(new Error(error.message), { code: error.code }));
          return;
        }
        resolve({ code: error === null ? 0 : Number(error.code), stdout, stderr });
      },
    );
    // A program may exit before it reads its input; the write then fails (EPIPE) on a stream nobody else listens to,
    // which would end this process. The exit code above already tells the caller how the program ended.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input ?? "");
  });
}

/**
 * The opener per platform. The URL is the CLI's own short local address, so it never holds `&` or quotes. On Windows
 * cmd.exe starts from Windows' own folder by its full path: a bare `cmd` may be found in the current folder first.
 */
export function opener(
  platform: NodeJS.Platform,
  url: string,
  env: NodeJS.ProcessEnv = process.env,
): [string, string[]] {
  if (platform === "darwin") return ["open", [url]];
  if (platform === "win32")
    return [win32.join(windowsSystemDir(env), "cmd.exe"), ["/c", "start", '""', url]];
  return ["xdg-open", [url]];
}

function openUrl(url: string): Promise<boolean> {
  const [file, args] = opener(process.platform, url);
  return new Promise((resolve) => {
    const child = spawn(file, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.once("error", () => {
      resolve(false);
    });
    child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}

async function readStdin(maxBytes = Number.POSITIVE_INFINITY): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > maxBytes) {
      process.stdin.destroy();
      throw new CliError("input_too_large", String(maxBytes));
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * A readline interface reads stdin from the moment it is made and drops the lines nobody listens for yet. A generator's
 * body runs at the first `next()`, so the interface is made only when its lines are taken.
 */
async function* stdinLines(): AsyncGenerator<string, void, undefined> {
  yield* createInterface({ input: process.stdin, crlfDelay: Infinity });
}

/** A pipe, a file or a socket on fd 0; never a terminal or `/dev/null` (`NUL`), so a script without input never waits. */
function stdinIsPiped(): boolean {
  if (process.stdin.isTTY) return false;
  try {
    const stat = fstatSync(0);
    return stat.isFIFO() || stat.isFile() || stat.isSocket();
  } catch {
    return false;
  }
}

/** After the command ends, how long its pipes may still bring output. */
const PIPE_GRACE_MS = 500;

/** Line breaks: cmd.exe ends a command at one. */
const LINE_BREAK = /[\r\n]/;

/**
 * The error code `beepy run` gets when an argument holds a line break and the command must go through cmd.exe: cmd.exe
 * ends the command at a line break, so the rest would be dropped or run as a command of its own.
 */
export const LINE_BREAK_REFUSED = "ERR_BEEPY_LINE_BREAK";

/** Characters a batch-file argument may hold without quotes (besides letters, digits and every non-ASCII letter). */
const BATCH_PLAIN = /^[\p{L}\p{N}#$*+\-./:?@\\_]+$/u;

/**
 * One argument for a command line cmd.exe reads and then hands to a `.cmd` / `.bat` file, as Rust's standard library
 * builds it since the 2024 batch-file fix. Anything but plain characters is quoted; a quote inside is doubled (`""`),
 * so cmd.exe's in-quotes state never flips, not even when the batch file passes `%*` on and cmd.exe reads it again,
 * and the C runtime still reads `""` inside quotes as one quote. Backslashes are doubled only before a quote. Every
 * `%` becomes `%%cd:~,%` (an empty slice of `%cd%` after it), so no `%VAR%` is ever expanded.
 */
export function batchArgument(arg: string): string {
  if (arg !== "" && BATCH_PLAIN.test(arg) && !arg.endsWith("\\")) return arg;
  const escaped = arg
    .replace(/(\\*)"/g, '$1$1""')
    .replace(/(\\+)$/, "$1$1")
    .replace(/%/g, "%%cd:~,%");
  return `"${escaped}"`;
}

/** Commands built into cmd.exe: they are not files, so they are never looked up. */
const CMD_BUILTINS: ReadonlySet<string> = new Set(
  (
    "assoc break call cd chdir cls color copy date del dir dpath echo endlocal erase exit for ftype goto if keys md " +
    "mkdir mklink move path pause popd prompt pushd rd rem ren rename rmdir set setlocal shift start time title type " +
    "ver verify vol"
  ).split(" "),
);
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC";

/** Where Windows looks for a program: the place the command names (from the current folder), else every `PATH` folder. */
export interface WindowsLookup {
  readonly cwd: string;
  readonly path: string | undefined;
  readonly pathext: string | undefined;
  /** False only when the path surely holds no file; a path that cannot be checked counts as a file. */
  readonly isFile: (path: string) => boolean;
}

/** What a command starts: a file, or one of the commands built into cmd.exe. */
export type Program =
  | { readonly kind: "builtin"; readonly name: string }
  | { readonly kind: "file"; readonly path: string };

/**
 * Finds `file` as cmd.exe does, except for the current folder: a built-in command, a file in the place it names
 * (`.\deploy`, `bin\job.ps1`, from the current folder), or for a bare name a file in a `PATH` folder only. cmd.exe
 * would look in the current folder first, so `beepy run -- npm test` in a cloned repository could start that
 * repository's `npm.cmd` (CWE-427); PowerShell and macOS / Linux shells do not, and neither does beepy (as with
 * `NoDefaultCurrentDirectoryInExePath` set). A name with an ending of its own (`job.ps1`) is tried as typed first; one
 * without (`npm`) only with a `PATHEXT` ending, so `npm` finds `npm.cmd` and never the `npm` shell script beside it.
 * Null when nothing is found: cmd.exe ends with exit code 1 then, so `beepy run` checks first to report "not found" (127).
 */
export function findWindowsProgram(file: string, lookup: WindowsLookup): Program | null {
  if (CMD_BUILTINS.has(file.toLowerCase())) return { kind: "builtin", name: file.toLowerCase() };
  const pathext = (lookup.pathext ?? DEFAULT_PATHEXT)
    .split(";")
    .map((ending) => ending.trim())
    .filter((ending) => ending.startsWith("."));
  const endings = win32.extname(file) === "" ? pathext : ["", ...pathext];
  const named = (base: string) =>
    endings.map((ending) => `${base}${ending}`).find((path) => lookup.isFile(path));
  const folders = /[\\/:]/.test(file)
    ? [lookup.cwd]
    : (lookup.path ?? "")
        .split(";")
        .map((folder) => folder.trim().replace(/^"(.*)"$/, "$1"))
        // A relative PATH entry (".", "bin") would bring the current folder back in.
        .filter((folder) => folder !== "" && win32.isAbsolute(folder));
  for (const folder of folders) {
    const path = named(win32.resolve(folder, file));
    if (path !== undefined) return { kind: "file", path };
  }
  return null;
}

/** How to start a command on Windows: the program, its arguments, and whether they are passed on exactly as given. */
export interface WindowsSpawn {
  readonly file: string;
  readonly args: readonly string[];
  /** True for cmd.exe: its command line is built here, so Node must not quote it again. */
  readonly verbatim: boolean;
}

/**
 * How `beepy run` starts `argv` on Windows without a second shell parse. A program (`.exe`, `.com`) starts directly
 * from its full path with the arguments as they are; Node quotes them as the C runtime reads them, and cmd.exe never
 * sees them. Only what needs cmd.exe (`.cmd` / `.bat` shims such as `npm`, built-in commands, files opened by type)
 * goes through it: `cmd.exe /e:ON /v:OFF /d /s /c "…"` from Windows' own folder, every argument made safe by
 * {@link batchArgument}, `!VAR!` off. Throws ({@link LINE_BREAK_REFUSED}) for an argument with a line break there.
 */
export function windowsSpawn(
  argv: readonly [string, ...string[]],
  program: Program,
  systemDir: string,
): WindowsSpawn {
  const args = argv.slice(1);
  if (program.kind === "file" && /\.(?:exe|com)$/i.test(program.path)) {
    return { file: program.path, args, verbatim: false };
  }
  if (args.some((arg) => LINE_BREAK.test(arg))) {
    throw Object.assign(new Error("an argument holds a line break"), { code: LINE_BREAK_REFUSED });
  }
  // A file name never holds a quote; a `%` in it is made safe like one in an argument.
  const name =
    program.kind === "builtin" ? program.name : `"${program.path.replace(/%/g, "%%cd:~,%")}"`;
  const line = [name, ...args.map(batchArgument)].join(" ");
  return {
    file: win32.join(systemDir, "cmd.exe"),
    args: ["/e:ON", "/v:OFF", "/d", "/s", "/c", `"${line}"`],
    verbatim: true,
  };
}

export function isFileOrUnknown(path: string): boolean {
  try {
    return !statSync(path).isDirectory();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
}

/** A command that never started: `exited` rejects with `error`, as it does when `spawn` cannot start a program. */
function notStarted(error: Error): Child {
  const exited = Promise.reject<ChildExit>(error);
  exited.catch(() => undefined);
  return { exited, kill: () => undefined };
}

/** The error `spawn` gives for a program that does not exist, for a command cmd.exe would not find. */
function notFoundError(file: string): Error {
  return Object.assign(new Error(`spawn ${file} ENOENT`), {
    code: "ENOENT",
    syscall: `spawn ${file}`,
    path: file,
  });
}

/** Starts `argv` on Windows by {@link windowsSpawn}, or a command that never started. */
function spawnWindows(
  argv: readonly [string, ...string[]],
  options: SpawnOptions,
  found?: Program,
): ChildProcess | Child {
  const [file] = argv;
  const program =
    found ??
    findWindowsProgram(file, {
      cwd: process.cwd(),
      path: process.env.PATH,
      pathext: process.env.PATHEXT,
      isFile: isFileOrUnknown,
    });
  if (program === null) return notStarted(notFoundError(file));
  try {
    const plan = windowsSpawn(argv, program, windowsSystemDir(process.env));
    return spawn(plan.file, plan.args, { ...options, windowsVerbatimArguments: plan.verbatim });
  } catch (error) {
    return notStarted(error as Error);
  }
}

function spawnChild(
  argv: readonly [string, ...string[]],
  onOutput?: (chunk: Uint8Array) => void,
  program?: Program,
): Child {
  const [file, ...args] = argv;
  const options: SpawnOptions = {
    stdio: onOutput === undefined ? "inherit" : ["inherit", "pipe", "pipe"],
  };
  const started =
    process.platform === "win32"
      ? spawnWindows(argv, options, program)
      : program?.kind === "file"
        ? // The program still sees its own name as it was typed.
          spawn(program.path, args, { ...options, argv0: file })
        : spawn(file, args, options);
  if ("exited" in started) return started;
  const child = started;
  if (onOutput !== undefined) {
    for (const [from, to] of [
      [child.stdout, process.stdout],
      [child.stderr, process.stderr],
    ] as const) {
      from?.on("data", (chunk: Buffer) => {
        onOutput(chunk);
      });
      from?.pipe(to, { end: false });
      // The reader went away (`| head -1`): close the command's pipe too, so it gets EPIPE / SIGPIPE as in a shell.
      to.on("error", () => {
        from?.unpipe(to);
        from?.destroy();
      });
    }
  }
  const exited = new Promise<ChildExit>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code: number | null, signal: NodeJS.Signals | null) => {
      if (onOutput === undefined) {
        resolve({ code, signal });
        return;
      }
      // The last output may still be in the pipes; a program left running in the background may hold them open.
      const timer = setTimeout(() => {
        resolve({ code, signal });
      }, PIPE_GRACE_MS);
      child.once("close", () => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
  });
  return {
    exited,
    kill: (signal) => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    },
  };
}

function onSignals(
  signals: readonly NodeJS.Signals[],
  handler: (signal: NodeJS.Signals) => void,
): () => void {
  for (const signal of signals) process.on(signal, handler);
  return () => {
    for (const signal of signals) process.off(signal, handler);
  };
}

/**
 * `npm run` and `npx` pass on the Ctrl-C that the terminal has already sent to every program in the foreground, so one
 * press comes twice, milliseconds apart. A SIGINT this soon after the first is that copy, not a second press.
 */
const SAME_PRESS_MS = 300;

/** After Ctrl-C, how long an open connection or a name lookup may still hold the process. */
const INTERRUPT_END_MS = 4_000;

function onInterrupt(handler: () => void): () => void {
  const pressed = () => {
    const copy = () => undefined;
    process.on("SIGINT", copy);
    setTimeout(() => process.off("SIGINT", copy), SAME_PRESS_MS).unref();
    setTimeout(() => process.exit(ExitCode.Interrupted), INTERRUPT_END_MS).unref();
    handler();
  };
  process.once("SIGINT", pressed);
  return () => {
    process.off("SIGINT", pressed);
  };
}

/**
 * The shells' way to pass a signal death on: once stderr is written, stop listening for the signal and send it to this
 * process. Only stderr is flushed: `beepy run` writes nothing to stdout, which may be a pipe whose reader went away.
 */
function raise(signal: NodeJS.Signals): void {
  if (process.platform === "win32") return;
  const kill = () => {
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  };
  process.stderr.on("error", kill);
  process.stderr.write("", kill);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });
}

function realpath(path: string | undefined): string {
  if (path === undefined || path === "") return "";
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The Bun single-file program runs its bundled code from a virtual folder (`/$bunfs/…`, `B:/~BUN/…` on Windows). */
function isCompiled(): boolean {
  const script = process.argv[1] ?? "";
  return "bun" in process.versions && (script.startsWith("/$bunfs/") || script.includes("~BUN"));
}

export function processRuntime(): Runtime {
  const compiled = isCompiled();
  followEnvProxy(process.env, compiled);
  return {
    env: process.env,
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.versions.node,
    homedir: homedir(),
    cwd: process.cwd(),
    hostname: hostname(),
    execPath: realpath(process.execPath),
    scriptPath: compiled ? "" : realpath(process.argv[1]),
    compiled,
    stdinIsTTY: process.stdin.isTTY,
    queryBackground,
    stdinIsPiped: stdinIsPiped(),
    fetch: (request) =>
      fetch(
        request,
        compiled ? (directFetchOptions(new URL(request.url)) as RequestInit) : undefined,
      ),
    exec,
    openUrl,
    readStdin,
    stdinLines,
    now: () => Date.now(),
    sleep,
    onInterrupt,
    // isTTY is left out (undefined) on a stream that is not a terminal.
    hasTerminal: [process.stdin, process.stdout, process.stderr].some((stream) =>
      Boolean(stream.isTTY as boolean | undefined),
    ),
    spawn: spawnChild,
    onSignals,
    raise,
  };
}
