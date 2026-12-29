// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KeyInfo } from "@beepyio/sdk";
import { keyHint } from "../src/core/key-mask.js";
import type { Identity, Storage } from "../src/core/key-store.js";
import { saveProfile } from "../src/core/profiles.js";
import type { ExecResult, Runtime } from "../src/core/runtime.js";
import { CREDENTIAL_NOT_FOUND, decodeCredentialArgs } from "../src/core/windows-store.js";
import type { Io } from "../src/ui/io.js";

export function recordingIo(tty = false): Io & { stdout: () => string; stderr: () => string } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out: (text) => {
      out.push(text);
    },
    err: (text) => {
      err.push(text);
    },
    outIsTTY: tty,
    errIsTTY: tty,
    columns: 80,
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": status >= 400 ? "application/problem+json" : "application/json",
      ...headers,
    },
  });

export const problem = (status: number, code: string, title: string) =>
  json(
    status,
    { type: `https://api.beepy.io/problems/${code}`, title, status, code, request_id: "req-1" },
    { "X-Request-Id": "req-1" },
  );

export const LIVE_KEY = "bpy_live_exampleexamplex7Qd";
export const OTHER_KEY = "bpy_live_exampleexample9fK2";

export function keyInfo(over: Partial<KeyInfo> = {}): KeyInfo {
  return {
    id: "0193e000-0000-7000-8000-00000000c101",
    kind: "api",
    mode: "live",
    name: "Beepy CLI on dana-mbp",
    prefix: "bpy_live_",
    last4: "x7Qd",
    scopes: ["posts:write", "asks:write", "own:read"],
    workspace: { id: "0193d000-0000-7000-8000-00000000a001", name: "Hugsy" },
    channel_access: "custom",
    channels: [
      { id: "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99", name: "Payments" },
      { id: "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a98", name: "Deploys" },
    ],
    origin: "beepy_login",
    usage: [
      { limit_key: "posts_month", limit: 10000, used: 1204 },
      { limit_key: "asks_month", limit: 1000, used: 37 },
    ],
    ...over,
  };
}

/** stdin lines as `beepy mcp` reads them. */
export async function* linesOf(lines: readonly string[]): AsyncIterable<string> {
  for (const line of lines) yield await Promise.resolve(line);
}

export type Handler = (request: Request) => Response | Promise<Response>;

/** A machine for tests: own config folder, fake macOS keychain, mocked API, no real browser. */
export function fakeRuntime(
  over: Partial<Runtime> & { api?: Handler; env?: Record<string, string> } = {},
) {
  const requests: Request[] = [];
  const keychain = new Map<string, string>();
  const dir = mkdtempSync(join(tmpdir(), "beepy-cli-test-"));
  const api: Handler = over.api ?? (() => problem(404, "not_found", "Not found."));
  const exec = (file: string, args: readonly string[], input?: string): Promise<ExecResult> => {
    const ok = (stdout = ""): ExecResult => ({ code: 0, stdout, stderr: "" });
    const missing: ExecResult = { code: 44, stdout: "", stderr: "not found" };
    if (file !== "/usr/bin/security")
      return Promise.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
    const account = args[args.indexOf("-a") + 1] ?? "";
    if (args[0] === "-i") {
      const m = /-a "([^"]*)" .*-w "([^"]*)"/.exec(input ?? "");
      if (m?.[1] !== undefined && m[2] !== undefined) keychain.set(m[1], m[2]);
      return Promise.resolve(ok());
    }
    if (args[0] === "find-generic-password") {
      const key = keychain.get(account);
      return Promise.resolve(key === undefined ? missing : ok(`${key}\n`));
    }
    if (args[0] === "delete-generic-password") {
      return Promise.resolve(keychain.delete(account) ? ok() : missing);
    }
    return Promise.resolve(missing);
  };
  let clock = 1_000;
  const rt: Runtime = {
    platform: "darwin",
    arch: "arm64",
    nodeVersion: "22.12.0",
    homedir: dir,
    cwd: dir,
    hostname: "dana-mbp.local",
    execPath: "/usr/local/bin/node",
    scriptPath: "/usr/local/lib/node_modules/@beepyio/cli/dist/bin/beepy.js",
    compiled: false,
    stdinIsTTY: true,
    queryBackground: () => Promise.resolve(null),
    stdinIsPiped: false,
    fetch: async (request) => {
      requests.push(request.clone());
      return api(request);
    },
    exec,
    openUrl: () => Promise.resolve(true),
    readStdin: () => Promise.resolve(""),
    stdinLines: () => linesOf([]),
    now: () => (clock += 42),
    sleep: () => Promise.resolve(),
    onInterrupt: () => () => Promise.resolve(),
    hasTerminal: false,
    spawn: () => ({ exited: Promise.resolve({ code: 0, signal: null }), kill: () => undefined }),
    onSignals: () => () => Promise.resolve(),
    raise: () => undefined,
    ...over,
    env: { BEEPY_CONFIG_DIR: dir, LANG: "en_US.UTF-8", ...over.env },
  };
  return { rt, requests, keychain, dir };
}

/** Plays the browser: follows the CLI's short local address, then comes back to the callback like an approval. */
export async function approveInBrowser(
  localUrl: string,
  answer: Record<string, string> | ((authorize: URL) => Record<string, string>) = {
    code: "bpo_ac_test",
  },
) {
  // The address forwards once, as a real browser opens it once.
  const forward = await fetch(localUrl, { redirect: "manual" });
  const authorize = new URL(forward.headers.get("Location") ?? "");
  const outcome = typeof answer === "function" ? answer(authorize) : answer;
  const redirectUri = authorize.searchParams.get("redirect_uri") ?? "";
  const back = new URL(redirectUri);
  back.searchParams.set("state", authorize.searchParams.get("state") ?? "");
  for (const [k, v] of Object.entries(outcome)) back.searchParams.set(k, v);
  const page = await fetch(back);
  return { authorize, page, html: await page.text() };
}

export const HUGSY: Identity = {
  account_id: null,
  email: null,
  workspace_id: "0193d000-0000-7000-8000-00000000a001",
  workspace_slug: null,
  workspace_name: "Hugsy",
};

/** Stores a key as a profile (`default` unless named), as `beepy login` would; becomes active. */
export async function storeKey(
  rt: Runtime,
  apiUrl: string,
  key: string,
  meta: { readonly key_id: string; readonly made_by_login: boolean },
  name = "default",
  identity: Identity = HUGSY,
): Promise<Storage> {
  const saved = await saveProfile(
    rt,
    apiUrl,
    name,
    { key, key_id: meta.key_id, made_by_login: meta.made_by_login, hint: keyHint(key), identity },
    { activate: true },
  );
  return saved.storage;
}

export interface WindowsCall {
  readonly file: string;
  readonly args: readonly string[];
  readonly input: string;
  /** The `credentials.json` temp file's text when `icacls` ran on it. */
  readonly fileText?: string;
}

/**
 * Plays Windows for `rt.exec`: `powershell.exe` runs the Credential Manager script (read back from `-EncodedCommand`,
 * name and key from stdin) against a Map, and `icacls.exe` records what it was asked. `credentialManager: false` acts
 * like a PowerShell that cannot load the calls (exit 1); `icacls: false` like an `icacls` that fails.
 */
export function fakeWindows(o: { credentialManager?: boolean; icacls?: boolean } = {}) {
  const credentials = new Map<string, string>();
  const calls: WindowsCall[] = [];
  const state = { credentialManager: o.credentialManager ?? true, icacls: o.icacls ?? true };
  const exec = (file: string, args: readonly string[], input = ""): Promise<ExecResult> => {
    const call: WindowsCall = file.endsWith("icacls.exe")
      ? { file, args, input, fileText: readFileSync(args[0] ?? "", "utf8") }
      : { file, args, input };
    calls.push(call);
    const result = (code: number, stdout = ""): Promise<ExecResult> =>
      Promise.resolve({ code, stdout, stderr: "" });
    if (file.endsWith("icacls.exe")) return result(state.icacls ? 0 : 5);
    if (!file.endsWith("powershell.exe") || !state.credentialManager) return result(1);
    const script = decodeCredentialArgs(args) ?? "";
    const [target = "", key = ""] = input.split("\n");
    if (script.includes("[BeepyCredentials]::Write(")) {
      credentials.set(target, key);
      return result(0);
    }
    if (script.includes("[BeepyCredentials]::Read(")) {
      const found = credentials.get(target);
      return found === undefined ? result(CREDENTIAL_NOT_FOUND) : result(0, found);
    }
    if (script.includes("[BeepyCredentials]::Delete(")) {
      credentials.delete(target);
      return result(0);
    }
    return result(1);
  };
  return { exec, credentials, calls, state };
}

/** The API's answer to a new ask: `answer`, with the title and the questions of the ask that was sent. */
export async function asSent(request: Request, answer: Response): Promise<Response> {
  if (!answer.ok) return answer;
  const { title, questions } = (await request.clone().json()) as Record<string, unknown>;
  const ask = (await answer.json()) as Record<string, unknown>;
  return new Response(JSON.stringify({ ...ask, title, questions }), answer);
}
