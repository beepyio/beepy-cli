import { execFile, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { fstatSync, realpathSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { CliError } from "./errors.js";
import { queryBackground } from "./terminal-query.js";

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
  /** Runs a program without a shell. Rejects (code `ENOENT`) when the program does not exist. */
  exec(file: string, args: readonly string[], input?: string): Promise<ExecResult>;
  /** Opens a URL in the default browser; false when no opener could be started. */
  openUrl(url: string): Promise<boolean>;
  /** Reads stdin to its end; with `maxBytes`, stops and fails with `input_too_large` past that size. */
  readStdin(maxBytes?: number): Promise<string>;
  now(): number;
  /** Resolves after `ms`, or at once when `signal` aborts (its timer is cleared, so it never keeps the process alive). */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** Runs `handler` on the first Ctrl-C (a second one ends the process as usual); the returned function removes it. */
  onInterrupt(handler: () => void): () => void;
  /** A terminal is attached to stdin, stdout or stderr: Ctrl-C there reaches every program in the foreground. */
  readonly hasTerminal: boolean;
  /**
   * Starts a command the user wrapped, with stdin, stdout and stderr inherited. With `onOutput`, stdout and stderr go
   * through a pipe instead: every byte is passed on unchanged and also handed to `onOutput`.
   */
  spawn(argv: readonly [string, ...string[]], onOutput?: (chunk: Uint8Array) => void): Child;
  /** Runs `handler` on every one of these signals until the returned function removes it. */
  onSignals(
    signals: readonly NodeJS.Signals[],
    handler: (signal: NodeJS.Signals) => void,
  ): () => void;
  /** Ends this process with `signal` once stdout and stderr are written, as the wrapped command ended. */
  raise(signal: NodeJS.Signals): void;
}

const EXEC_TIMEOUT_MS = 60_000;

function exec(file: string, args: readonly string[], input?: string): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { timeout: EXEC_TIMEOUT_MS, windowsHide: true, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (error !== null && typeof error.code !== "number") {
          reject(Object.assign(new Error(error.message), { code: error.code }));
          return;
        }
        resolve({ code: error === null ? 0 : Number(error.code), stdout, stderr });
      },
    );
    child.stdin?.end(input ?? "");
  });
}

/** The opener per platform. The URL is the CLI's own short local address, so it never holds `&` or quotes. */
function opener(platform: NodeJS.Platform, url: string): [string, string[]] {
  if (platform === "darwin") return ["open", [url]];
  if (platform === "win32") return ["cmd", ["/c", "start", '""', url]];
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

/** cmd.exe metacharacters: an argument holding one (or a space or a quote) is quoted. */
const CMD_SPECIAL = /[\s"&|<>^()%!]/;

/**
 * The command line for `cmd.exe /d /s /c` on Windows, so `npm`, `npx` and other `.cmd` shims run as typed. Plain
 * arguments pass through as they are; one with a space, a quote or a cmd metacharacter is put in double quotes, with
 * quotes and the backslashes before them escaped as programs built on the C runtime read them.
 */
export function windowsCommandLine(argv: readonly string[]): string {
  return argv
    .map((arg) => {
      if (arg !== "" && !CMD_SPECIAL.test(arg)) return arg;
      const escaped = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1");
      return `"${escaped}"`;
    })
    .join(" ");
}

function spawnChild(
  argv: readonly [string, ...string[]],
  onOutput?: (chunk: Uint8Array) => void,
): Child {
  const [file, ...args] = argv;
  const options: SpawnOptions = {
    stdio: onOutput === undefined ? "inherit" : ["inherit", "pipe", "pipe"],
  };
  const child: ChildProcess =
    process.platform === "win32"
      ? spawn(windowsCommandLine(argv), { ...options, shell: true })
      : spawn(file, args, options);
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
  return {
    env: process.env,
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.versions.node,
    homedir: homedir(),
    hostname: hostname(),
    execPath: realpath(process.execPath),
    scriptPath: compiled ? "" : realpath(process.argv[1]),
    compiled,
    stdinIsTTY: process.stdin.isTTY,
    queryBackground,
    stdinIsPiped: stdinIsPiped(),
    fetch: (request) => fetch(request),
    exec,
    openUrl,
    readStdin,
    now: () => Date.now(),
    sleep,
    onInterrupt: (handler) => {
      process.once("SIGINT", handler);
      return () => {
        process.off("SIGINT", handler);
      };
    },
    // isTTY is left out (undefined) on a stream that is not a terminal.
    hasTerminal: [process.stdin, process.stdout, process.stderr].some((stream) =>
      Boolean(stream.isTTY as boolean | undefined),
    ),
    spawn: spawnChild,
    onSignals,
    raise,
  };
}
