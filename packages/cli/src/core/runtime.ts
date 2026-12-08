import { execFile, spawn } from "node:child_process";
import { fstatSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { CliError } from "./errors.js";

export interface ExecResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Everything the commands need from the machine. bin/ uses {@link processRuntime}; tests pass their own. */
export interface Runtime {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly nodeVersion: string;
  readonly homedir: string;
  readonly hostname: string;
  readonly stdinIsTTY: boolean;
  /** stdin is a pipe, a file or a socket: something was handed in. False for a terminal, `/dev/null` and a closed stdin. */
  readonly stdinIsPiped: boolean;
  /** The only way to the network: calls to the Beepy API the user points at. */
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

export function processRuntime(): Runtime {
  return {
    env: process.env,
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.versions.node,
    homedir: homedir(),
    hostname: hostname(),
    stdinIsTTY: process.stdin.isTTY,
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
  };
}
