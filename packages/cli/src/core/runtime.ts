import { execFile, spawn } from "node:child_process";
import { homedir, hostname } from "node:os";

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
  /** The only way to the network: calls to the Beepy API the user points at. */
  fetch(request: Request): Promise<Response>;
  /** Runs a program without a shell. Rejects (code `ENOENT`) when the program does not exist. */
  exec(file: string, args: readonly string[], input?: string): Promise<ExecResult>;
  /** Opens a URL in the default browser; false when no opener could be started. */
  openUrl(url: string): Promise<boolean>;
  readStdin(): Promise<string>;
  now(): number;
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

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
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
    fetch: (request) => fetch(request),
    exec,
    openUrl,
    readStdin,
    now: () => Date.now(),
  };
}
