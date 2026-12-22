// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Messages written in one go the moment the program starts, as an agent does: `initialize` and seven more. */
export const MESSAGES = 8;

/** A run that got no answer by then never will: its stdin is closed, and a program that still runs is stopped. */
const GIVE_UP_MS = 15_000;
const KILL_MS = 25_000;
/** Made up: only the mock server below takes it. */
const TOKEN = "smoke-access-token";

export interface McpCase {
  readonly name: string;
  /** A connection is kept on this computer; without one (and without a browser) every request gets an error. */
  readonly connected: boolean;
  /** stdin closes right after the messages; otherwise it stays open until every one is answered. */
  readonly closeAtOnce: boolean;
}

export const MCP_CASES: readonly McpCase[] = [
  { name: "a kept connection, stdin stays open", connected: true, closeAtOnce: false },
  { name: "a kept connection, stdin closes at once", connected: true, closeAtOnce: true },
  { name: "no connection, stdin stays open", connected: false, closeAtOnce: false },
  { name: "no connection, stdin closes at once", connected: false, closeAtOnce: true },
];

export interface McpResult {
  readonly code: number | null;
  /** The ids answered as the case expects: a result with a connection, a "not connected" error without one. */
  readonly answered: readonly number[];
  /** The messages the mock server got, by method. */
  readonly posted: readonly string[];
  readonly stderr: string;
}

interface Rpc {
  readonly id?: number;
  readonly method?: string;
  readonly result?: unknown;
  readonly error?: { readonly code?: number };
}

/** A stand-in for the hosted MCP server on this computer: answers every request that carries the token. */
async function mockServer(posted: string[]): Promise<Server> {
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      if (request.headers.authorization !== `Bearer ${TOKEN}`) {
        response.writeHead(401).end();
        return;
      }
      const { id, method } = JSON.parse(body) as Rpc;
      posted.push(method ?? "");
      const result = method === "initialize" ? { protocolVersion: "2025-06-18" } : {};
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

/** The files `beepy mcp` keeps after a consent, with the token in the owner-only file instead of the OS keychain. */
async function keepConnection(dir: string, mcpUrl: string): Promise<void> {
  const ref = `${mcpUrl}#mcp:default`;
  const connection = {
    client_id: "smoke",
    token_endpoint: `${mcpUrl}/token`,
    resource: mcpUrl,
    revocation_endpoint: null,
    holder: { email: "smoke@example.com", workspace: "Smoke" },
    profile_identity: null,
    secret_ref: ref,
    storage: "file",
    saved_at: new Date().toISOString(),
  };
  const tokens = {
    access_token: TOKEN,
    refresh_token: "smoke-refresh-token",
    expires_at: Date.now() + 3_600_000,
  };
  const secret = Buffer.from(JSON.stringify(tokens)).toString("base64url");
  await writeFile(
    join(dir, "mcp.json"),
    JSON.stringify({ version: 1, connections: { [mcpUrl]: { default: connection } } }),
    { mode: 0o600 },
  );
  await writeFile(join(dir, "credentials.json"), JSON.stringify({ [ref]: secret }), {
    mode: 0o600,
  });
}

const messages = Array.from({ length: MESSAGES }, (_, i) =>
  JSON.stringify(
    i === 0
      ? {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "smoke", version: "1" },
          },
        }
      : { jsonrpc: "2.0", id: i + 1, method: "tools/list" },
  ),
);

/** The ids on stdout that got the answer the case expects; a line that is not JSON-RPC counts for nothing. */
function answeredIds(stdout: string, connected: boolean): number[] {
  return stdout.split("\n").flatMap((line) => {
    try {
      const { id, result, error } = JSON.parse(line) as Rpc;
      const expected = connected ? result !== undefined : error?.code === -32001;
      return id !== undefined && expected ? [id] : [];
    } catch {
      return [];
    }
  });
}

/**
 * Starts `<command> <args> mcp` as an agent does, writes every message to its real stdin at once and collects the
 * answers. `shell` is for npm's `.cmd` shims on Windows; the command must not contain spaces then.
 */
export async function runMcp(
  command: string,
  args: readonly string[],
  c: McpCase,
  shell = false,
): Promise<McpResult> {
  const posted: string[] = [];
  const server = await mockServer(posted);
  const dir = await mkdtemp(join(tmpdir(), "beepy-mcp-smoke-"));
  try {
    const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    const mcpUrl = `${origin}/mcp`;
    if (c.connected) await keepConnection(dir, mcpUrl);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      BEEPY_CONFIG_DIR: dir,
      BEEPY_API_URL: origin,
      BEEPY_MCP_URL: mcpUrl,
      BEEPY_NO_UPDATE_CHECK: "1",
      NO_COLOR: "1",
      // No browser opens for a consent: a missing connection is an error at once.
      CI: "true",
    };
    delete env.BEEPY_API_KEY;
    delete env.BEEPY_PROFILE;
    const child = spawn(command, [...args, "mcp"], { cwd: dir, env, shell });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      if (!c.closeAtOnce && answeredIds(stdout, c.connected).length >= MESSAGES) child.stdin.end();
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    // A program that ends early closes its stdin; its exit code and answers say so.
    child.stdin.on("error", () => undefined);
    child.stdin.write(`${messages.join("\n")}\n`);
    if (c.closeAtOnce) child.stdin.end();
    const giveUp = setTimeout(() => child.stdin.end(), GIVE_UP_MS);
    const kill = setTimeout(() => child.kill(), KILL_MS);
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    }).finally(() => {
      clearTimeout(giveUp);
      clearTimeout(kill);
    });
    return { code, answered: answeredIds(stdout, c.connected), posted, stderr };
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** Runs every case, side by side (each has its own server and folder); each line says how many messages were answered. */
export async function smokeMcp(
  command: string,
  args: readonly string[],
  check: (ok: boolean, what: string) => void,
  shell = false,
): Promise<void> {
  const results = await Promise.all(
    MCP_CASES.map(async (c) => ({ c, ...(await runMcp(command, args, c, shell)) })),
  );
  for (const { c, code, answered, stderr } of results) {
    const count = new Set(answered).size;
    const ok = code === 0 && count === MESSAGES && answered.length === MESSAGES;
    check(
      ok,
      `beepy mcp answers messages sent at its start: ${String(count)} of ${String(MESSAGES)} (${c.name})`,
    );
    if (!ok) console.log(`exit code ${String(code)}\n${stderr}`);
  }
}
