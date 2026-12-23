// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeMcpError } from "../src/commands/mcp.js";
import { CliError, NetworkError, SignInError } from "../src/core/errors.js";
import { clientName, discover, McpSetupError } from "../src/core/mcp-auth.js";
import { McpHttpError, NotConnectedError } from "../src/core/mcp-proxy.js";
import { readConnection, saveConnection, tokenRef } from "../src/core/mcp-store.js";
import type { Runtime } from "../src/core/runtime.js";
import { run } from "../src/program.js";
import {
  approveInBrowser,
  fakeRuntime,
  json,
  linesOf,
  LIVE_KEY,
  recordingIo,
  storeKey,
} from "./helpers.js";
import { DEFAULT_MCP_URL, mcpGoesWithApi, resolveApiUrl } from "../src/core/api-url.js";

const MCP = "https://mcp.test/mcp";
const AUTH = "https://auth.test";

const initialize = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "claude-code", version: "2.0.0" },
  },
});
const initialized = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });
const toolsList = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" });
const call = (id: number, method: string) => JSON.stringify({ jsonrpc: "2.0", id, method });

/** The answer the fake server gives to tools/list, with key order and spacing the bridge must keep. */
const TOOLS_ANSWER =
  '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"send_post","b":1,"a":2}]}}';

interface FakeState {
  /** Access tokens `/mcp` takes. */
  live: Set<string>;
  /** Refresh tokens `/oauth/token` takes. */
  refresh: Set<string>;
  revoked: boolean;
  registered: Record<string, unknown>[];
  challenges: Map<string, string>;
  mcpCalls: Request[];
  tokenForms: URLSearchParams[];
  /** What `/oauth/revoke` got; `revocation` is how it behaves (`none`: the server names no such address). */
  revokeForms: URLSearchParams[];
  revocation: "ok" | "down" | "none";
  issued: number;
  /** Status `/mcp` answers for a method, instead of a JSON-RPC answer. */
  fail: Record<string, { status: number; headers?: Record<string, string> }>;
  /** What the token answer adds about who approved: the account and the workspace (the backend sends both). */
  holder: Record<string, unknown>;
}

/** The account and workspace the backend's token answer names: the approver of the consent. */
const HOLDER = {
  account: {
    id: "0193e000-0000-7000-8000-00000000d001",
    name: "Dana Whitfield",
    email: "dana@acme.test",
  },
  workspace: { id: "0193d000-0000-7000-8000-00000000a001", name: "Acme" },
};

/** A hosted MCP server and its OAuth server, as the backend answers them. */
function fakeHost(state: FakeState) {
  const pair = () => {
    state.issued += 1;
    const access = `bpo_at_${String(state.issued)}`;
    const refresh = `bpo_rt_${String(state.issued)}`;
    state.live.add(access);
    state.refresh.add(refresh);
    return json(200, {
      access_token: access,
      token_type: "Bearer",
      expires_in: 3600,
      refresh_token: refresh,
      scope: "mcp:use",
      ...state.holder,
    });
  };
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const at = `${url.origin}${url.pathname}`;
    if (at === "https://mcp.test/.well-known/oauth-protected-resource/mcp")
      return json(200, {
        resource: MCP,
        authorization_servers: [AUTH],
        scopes_supported: ["mcp:use"],
      });
    if (at === `${AUTH}/.well-known/oauth-authorization-server`)
      return json(200, {
        issuer: AUTH,
        authorization_endpoint: `${AUTH}/oauth/authorize`,
        token_endpoint: `${AUTH}/oauth/token`,
        registration_endpoint: `${AUTH}/oauth/register`,
        ...(state.revocation === "none" ? {} : { revocation_endpoint: `${AUTH}/oauth/revoke` }),
      });
    if (at === `${AUTH}/oauth/revoke`) {
      if (state.revocation === "down") throw new TypeError("fetch failed");
      state.revokeForms.push(new URLSearchParams(await request.text()));
      // The backend ends the whole grant of the refresh token: its chain and every access token.
      state.live.clear();
      state.refresh.clear();
      return new Response("", { status: 200 });
    }
    if (at === `${AUTH}/oauth/register`) {
      const body = (await request.json()) as Record<string, unknown>;
      state.registered.push(body);
      return json(201, { client_id: `client-${String(state.registered.length)}` });
    }
    if (at === `${AUTH}/oauth/token`) {
      const form = new URLSearchParams(await request.text());
      state.tokenForms.push(form);
      const bad = json(400, { error: "invalid_grant", error_description: "No." });
      if (form.get("grant_type") === "authorization_code") {
        const challenge = createHash("sha256")
          .update(form.get("code_verifier") ?? "")
          .digest("base64url");
        if (state.challenges.get(form.get("code") ?? "") !== challenge) return bad;
        return pair();
      }
      const old = form.get("refresh_token") ?? "";
      if (state.revoked || !state.refresh.delete(old)) return bad;
      return pair();
    }
    if (at === MCP && request.method === "POST") {
      state.mcpCalls.push(request.clone());
      const token = (request.headers.get("Authorization") ?? "").replace(/^Bearer /, "");
      if (!state.live.has(token))
        return new Response("", {
          status: 401,
          headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' },
        });
      const message = (await request.json()) as { id?: number; method?: string };
      const failing = state.fail[message.method ?? ""];
      if (failing !== undefined)
        return new Response("", { status: failing.status, headers: failing.headers ?? {} });
      if (message.id === undefined) return new Response("", { status: 202 });
      if (message.method === "initialize")
        return json(200, {
          jsonrpc: "2.0",
          id: message.id,
          result: { protocolVersion: "2025-06-18", serverInfo: { name: "Beepy", version: "1" } },
        });
      if (message.method === "tools/list")
        return new Response(`${TOOLS_ANSWER}\n`, {
          headers: { "Content-Type": "application/json" },
        });
      return json(200, {
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: "Method not found" },
      });
    }
    return json(404, { error: "not_found" });
  };
}

function newState(over: Partial<FakeState> = {}): FakeState {
  return {
    live: new Set(),
    refresh: new Set(),
    revoked: false,
    registered: [],
    challenges: new Map(),
    mcpCalls: [],
    tokenForms: [],
    revokeForms: [],
    revocation: "ok",
    issued: 0,
    fail: {},
    holder: HOLDER,
    ...over,
  };
}

/** A machine with the fake host, a browser that approves (or denies) and `beepy mcp` reading `lines`. */
function machine(state: FakeState, o: { deny?: boolean; env?: Record<string, string> } = {}) {
  const opened: string[] = [];
  const authorized: URL[] = [];
  const openUrl = async (url: string) => {
    opened.push(url);
    // The consent page knows the code's challenge; the fake token endpoint checks the verifier against it.
    await approveInBrowser(url, (authorize) => {
      authorized.push(authorize);
      const code = `bpo_ac_${String(authorized.length)}`;
      state.challenges.set(code, authorize.searchParams.get("code_challenge") ?? "");
      return o.deny === true ? { error: "access_denied" } : { code };
    });
    return true;
  };
  const made = fakeRuntime({
    api: fakeHost(state),
    openUrl,
    env: { BEEPY_API_URL: "https://api.test", BEEPY_MCP_URL: MCP, ...o.env },
  });
  return { ...made, opened, authorized };
}

async function serve(rt: Runtime, lines: readonly string[], args: readonly string[] = []) {
  const io = recordingIo();
  const code = await run(["mcp", ...args], io, { ...rt, stdinLines: () => linesOf(lines) });
  const answers = io
    .stdout()
    .split("\n")
    .filter((l) => l !== "");
  return {
    code,
    io,
    answers,
    byId: (id: number) => answers.find((a) => a.includes(`"id":${String(id)}`)),
  };
}

describe("beepy mcp: first run", () => {
  it("asks for consent in the browser, then passes messages and answers through unchanged", async () => {
    const state = newState();
    const { rt, keychain, opened, authorized, dir, requests } = machine(state);
    const { code, io, answers, byId } = await serve(rt, [initialize, initialized, toolsList]);

    expect(code).toBe(0);
    expect(opened).toHaveLength(1);
    expect(answers).toHaveLength(2);
    expect(byId(2)).toBe(TOOLS_ANSWER);
    // Discovery, registration, token and MCP calls never follow a redirect.
    expect(requests.length).toBeGreaterThan(4);
    expect(requests.every((r) => r.redirect === "error")).toBe(true);
    expect(JSON.parse(byId(1) ?? "")).toMatchObject({ result: { protocolVersion: "2025-06-18" } });

    // Registration: a public client for this run's loopback address, named after the agent.
    expect(state.registered).toEqual([
      {
        client_name: "claude-code (beepy mcp)",
        redirect_uris: [expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
    ]);
    const asked = Object.fromEntries(authorized[0]?.searchParams ?? []);
    expect(asked).toMatchObject({
      response_type: "code",
      client_id: "client-1",
      code_challenge_method: "S256",
      resource: MCP,
      scope: "mcp:use",
    });
    expect(state.tokenForms[0]?.get("resource")).toBe(MCP);

    // Every message went with the token; the version header after initialize.
    expect(state.mcpCalls.map((r) => r.headers.get("Authorization"))).toEqual([
      "Bearer bpo_at_1",
      "Bearer bpo_at_1",
      "Bearer bpo_at_1",
    ]);
    expect(state.mcpCalls.map((r) => r.headers.get("MCP-Protocol-Version"))).toEqual([
      null,
      "2025-06-18",
      "2025-06-18",
    ]);

    // The tokens are in the keychain, never in a file, never on stderr.
    expect([...keychain.keys()]).toEqual([tokenRef(MCP, "default")]);
    const config = readFileSync(join(dir, "mcp.json"), "utf8");
    expect(config).not.toContain("bpo_");
    expect(JSON.parse(config)).toMatchObject({
      version: 1,
      connections: { [MCP]: { default: { client_id: "client-1", storage: "keychain" } } },
    });
    expect(io.stderr()).not.toContain("bpo_");
    expect(io.stderr()).toContain(
      "beepy mcp: MCP server for mcp.test on stdin and stdout (profile default).",
    );
    expect(io.stderr()).toContain("approve the connection in your browser");
    // Whose consent it was, so a connection approved by someone else shows at once.
    expect(io.stderr()).toContain(
      "beepy mcp: connected as dana@acme.test · Acme. The agent can use Beepy now.",
    );
  });

  it.each([
    [
      "the name when the account has no e-mail",
      { account: { id: "a", name: "Dana Whitfield", email: null }, workspace: HOLDER.workspace },
      "beepy mcp: connected as Dana Whitfield · Acme.",
    ],
    [
      "only the workspace for a deleted account",
      { account: { id: "a", name: null, email: null }, workspace: HOLDER.workspace },
      "beepy mcp: connected to Acme.",
    ],
    ["the plain line when the answer names neither", {}, "beepy mcp: connected. The agent"],
    [
      "the plain line when the fields have the wrong shape",
      { account: "dana@acme.test", workspace: ["Acme"] },
      "beepy mcp: connected. The agent",
    ],
  ])("says who approved after the consent: %s", async (_name, holder, line) => {
    const state = newState({ holder });
    const { io } = await serve(machine(state).rt, [initialize]);
    expect(io.stderr()).toContain(line);
  });

  it("removes control and bidi characters from the names, and keeps no name beside the tokens", async () => {
    const state = newState({
      holder: {
        account: {
          id: "a",
          name: "Dana",
          email: "\u001b]8;;https://evil.test\u0007dana@acme.test\u202e",
        },
        workspace: { id: "w", name: "Ac\u001b[2Jme\nNext" },
      },
    });
    const m = machine(state);
    const { io } = await serve(m.rt, [initialize]);
    expect(io.stderr()).toContain(
      "beepy mcp: connected as ]8;;https://evil.testdana@acme.test · Ac[2Jme Next.",
    );
    // The owner-only record keeps the names for the next start, which cleans them the same way.
    const later = await serve(m.rt, [toolsList]);
    expect(later.io.stderr()).toContain(
      "beepy mcp: the agent acts for ]8;;https://evil.testdana@acme.test · Ac[2Jme Next.",
    );
    for (const sent of ["\u001b", "\u0007", "\u202e"])
      expect(io.stderr() + later.io.stderr()).not.toContain(sent);
    expect([...m.keychain.values()].join("\n")).not.toMatch(/dana|Acme/);
  });

  it("reuses the stored connection on later runs: no browser, no registration", async () => {
    const state = newState();
    const first = machine(state);
    await serve(first.rt, [initialize]);
    const later = await serve(first.rt, [initialize, toolsList]);
    expect(later.code).toBe(0);
    expect(first.opened).toHaveLength(1);
    expect(state.registered).toHaveLength(1);
    expect(later.byId(2)).toBe(TOOLS_ANSWER);
    expect(later.io.stderr()).not.toContain("approve");
  });

  it("keeps a separate connection per --profile", async () => {
    const state = newState();
    const m = machine(state);
    await serve(m.rt, [initialize]);
    const work = await serve(m.rt, [initialize], ["--profile", "work"]);
    expect(work.io.stderr()).toContain("(profile work)");
    expect(m.opened).toHaveLength(2);
    expect([...m.keychain.keys()].sort()).toEqual([
      tokenRef(MCP, "default"),
      tokenRef(MCP, "work"),
    ]);
  });

  it("prints the address without opening the browser with --no-browser", async () => {
    const state = newState();
    const m = machine(state);
    const io = recordingIo();
    let open: (() => void) | null = null;
    const lines = (async function* () {
      yield initialize;
      // The person opens the printed address themselves.
      await new Promise<void>((resolve) => {
        open = resolve;
      });
    })();
    const running = run(["mcp", "--no-browser"], io, { ...m.rt, stdinLines: () => lines });
    for (let i = 0; i < 200 && !io.stderr().includes("http://127.0.0.1"); i++)
      await new Promise((r) => setTimeout(r, 5));
    const url = /http:\/\/127\.0\.0\.1:\d+\/s\/[\w-]{32}/.exec(io.stderr())?.[0] ?? "";
    expect(io.stderr()).toContain("open this address in a browser");
    expect(m.opened).toHaveLength(0);
    await m.rt.openUrl(url);
    (open as (() => void) | null)?.();
    expect(await running).toBe(0);
    expect(JSON.parse(io.stdout())).toMatchObject({ id: 1, result: {} });
  });
});

describe("beepy mcp: tokens over time", () => {
  async function connected() {
    const state = newState();
    const m = machine(state);
    await serve(m.rt, [initialize]);
    return { state, m };
  }

  it("refreshes a token near its end before using it, and keeps the new pair", async () => {
    const { state, m } = await connected();
    const stored = await readConnection(m.rt, MCP, "default");
    if (stored === null) throw new Error("not stored");
    await saveConnection(m.rt, MCP, "default", stored.connection, {
      ...stored.tokens,
      expires_at: 0,
    });
    const later = await serve(m.rt, [toolsList]);
    expect(later.byId(2)).toBe(TOOLS_ANSWER);
    expect(state.tokenForms.at(-1)?.get("grant_type")).toBe("refresh_token");
    expect(state.tokenForms.at(-1)?.get("client_id")).toBe("client-1");
    expect(state.mcpCalls.at(-1)?.headers.get("Authorization")).toBe("Bearer bpo_at_2");
    expect((await readConnection(m.rt, MCP, "default"))?.tokens.refresh_token).toBe("bpo_rt_2");
  });

  it("refreshes once on 401 and sends the message again", async () => {
    const { state, m } = await connected();
    state.live.clear();
    const later = await serve(m.rt, [toolsList]);
    expect(later.byId(2)).toBe(TOOLS_ANSWER);
    expect(m.opened).toHaveLength(1);
  });

  it("asks for a fresh consent when the connection was revoked", async () => {
    const { state, m } = await connected();
    state.live.clear();
    state.revoked = true;
    const later = await serve(m.rt, [toolsList]);
    expect(later.io.stderr()).toContain("the connection was revoked or has expired");
    expect(m.opened).toHaveLength(2);
    expect(state.registered).toHaveLength(2);
    expect(later.byId(2)).toBe(TOOLS_ANSWER);
  });

  it("takes the pair another beepy mcp already refreshed instead of spending the old one", async () => {
    const { state, m } = await connected();
    const stored = await readConnection(m.rt, MCP, "default");
    if (stored === null) throw new Error("not stored");
    state.live.clear();
    state.live.add("bpo_at_other");
    await saveConnection(m.rt, MCP, "default", stored.connection, {
      access_token: "bpo_at_other",
      refresh_token: "bpo_rt_other",
      expires_at: Number.MAX_SAFE_INTEGER,
    });
    // This process still holds the old pair in memory: a 401 makes it read the store again.
    const io = recordingIo();
    const lines = linesOf([toolsList]);
    expect(await run(["mcp"], io, { ...m.rt, stdinLines: () => lines })).toBe(0);
    expect(io.stdout()).toBe(`${TOOLS_ANSWER}\n`);
    expect(state.tokenForms.filter((f) => f.get("grant_type") === "refresh_token")).toHaveLength(0);
  });
});

/** The profile `name` as `beepy login` leaves it, signed in to this account and workspace. */
async function signIn(rt: Runtime, account: string, workspace: string, name = "default") {
  const identity = {
    account_id: account,
    email: `${account}@acme.test`,
    workspace_id: workspace,
    workspace_slug: null,
    workspace_name: `Workspace ${workspace}`,
  };
  const meta = { key_id: `key-${account}-${workspace}`, made_by_login: false };
  await storeKey(rt, resolveApiUrl(rt.env), LIVE_KEY, meta, name, identity);
}

const approvedBy = (account: string, workspace: string) => ({
  account: { id: account, name: account, email: `${account}@acme.test` },
  workspace: { id: workspace, name: `Workspace ${workspace}` },
});

/** Makes the kept record what beepy 0.1.1 wrote: no account, no profile, no revoke address. */
function asSavedBy011(dir: string) {
  const path = join(dir, "mcp.json");
  const file = JSON.parse(readFileSync(path, "utf8")) as {
    connections: Record<string, Record<string, Record<string, unknown>>>;
  };
  const record = file.connections[MCP]?.default ?? {};
  for (const added of ["holder", "profile_identity", "revocation_endpoint"]) {
    expect(record).toHaveProperty(added);
    Reflect.deleteProperty(record, added);
  }
  writeFileSync(path, JSON.stringify(file));
}

const refreshes = (state: FakeState) =>
  state.tokenForms.filter((f) => f.get("grant_type") === "refresh_token").length;

describe("beepy mcp: for whom the agent acts", () => {
  it("names the account and the workspace on every start, without a call for it", async () => {
    const state = newState();
    const m = machine(state);
    await serve(m.rt, [initialize]);
    for (const lines of [[toolsList], []]) {
      const before = m.requests.length;
      const later = await serve(m.rt, lines);
      expect(later.io.stderr()).toContain("beepy mcp: the agent acts for dana@acme.test · Acme.");
      expect(m.requests.length - before).toBe(lines.length);
    }
    expect(refreshes(state)).toBe(0);
  });

  it("says it before the first message is posted", async () => {
    const m = machine(newState());
    await serve(m.rt, [initialize]);
    const io = recordingIo();
    const saidAtPost: string[] = [];
    const rt: Runtime = {
      ...m.rt,
      stdinLines: () => linesOf([initialize, toolsList]),
      fetch: (request) => {
        saidAtPost.push(io.stderr());
        return m.rt.fetch(request);
      },
    };
    expect(await run(["mcp"], io, rt)).toBe(0);
    expect(saidAtPost).toHaveLength(2);
    expect(saidAtPost[0]).toContain("beepy mcp: the agent acts for dana@acme.test · Acme.");
  });

  it("refuses every call once the profile belongs to another account, and says who is who on stderr only", async () => {
    const state = newState({ holder: approvedBy("dana", "w1") });
    const m = machine(state);
    await signIn(m.rt, "dana", "w1");
    await serve(m.rt, [initialize]);
    await signIn(m.rt, "lee", "w2");
    const calls = state.mcpCalls.length;
    const { code, io, answers } = await serve(m.rt, [initialize, toolsList]);
    expect(code).toBe(0);
    expect(state.mcpCalls).toHaveLength(calls);
    expect(m.opened).toHaveLength(1);
    expect(answers).toHaveLength(2);
    for (const line of answers) {
      const answer = JSON.parse(line) as { error: { code: number; message: string } };
      expect(answer.error.code).toBe(-32001);
      expect(answer.error.message).toContain("Run beepy mcp --disconnect");
      expect(answer.error.message).not.toMatch(/dana|lee|Workspace w/);
    }
    expect(io.stderr()).toContain(
      "Connection: dana@acme.test · Workspace w1. Profile: lee@acme.test · Workspace w2.",
    );
    expect(io.stderr()).not.toContain("the agent acts for");
    // The way out it names works: the old access ends, and the next start asks for a consent.
    expect(await run(["mcp", "--disconnect"], recordingIo(), m.rt)).toBe(0);
    state.holder = approvedBy("lee", "w2");
    const again = await serve(m.rt, [initialize]);
    expect(again.io.stderr()).toContain("connected as lee@acme.test · Workspace w2");
  });

  it("refuses the same person in another workspace, and goes on when the profile is theirs again", async () => {
    const state = newState({ holder: approvedBy("dana", "w1") });
    const m = machine(state);
    await signIn(m.rt, "dana", "w1");
    await serve(m.rt, [initialize]);
    await signIn(m.rt, "dana", "w2");
    expect((await serve(m.rt, [toolsList])).byId(2)).toContain("-32001");
    await signIn(m.rt, "dana", "w1");
    expect((await serve(m.rt, [toolsList])).byId(2)).toBe(TOOLS_ANSWER);
  });

  it("keeps a connection the person approved for another workspace than the profile's own", async () => {
    const state = newState({ holder: approvedBy("dana", "w9") });
    const m = machine(state);
    await signIn(m.rt, "dana", "w1");
    await serve(m.rt, [initialize]);
    const later = await serve(m.rt, [toolsList]);
    expect(later.byId(2)).toBe(TOOLS_ANSWER);
    expect(later.io.stderr()).toContain("the agent acts for dana@acme.test · Workspace w9.");
  });

  it("sees a profile that changes hands while it runs at its next refresh", async () => {
    const state = newState({ holder: approvedBy("dana", "w1") });
    const m = machine(state);
    await signIn(m.rt, "dana", "w1");
    await serve(m.rt, [initialize]);
    const lines = (async function* () {
      yield toolsList;
      await new Promise((r) => setTimeout(r, 30));
      await signIn(m.rt, "lee", "w2");
      state.live.clear();
      yield call(3, "tools/list");
    })();
    const io = recordingIo();
    expect(await run(["mcp"], io, { ...m.rt, stdinLines: () => lines })).toBe(0);
    const answers = io.stdout().trim().split("\n");
    expect(answers[0]).toBe(TOOLS_ANSWER);
    expect(answers[1]).toContain('"code":-32001');
  });
});

describe("beepy mcp: another terminal's connection", () => {
  it("says again for whom the agent acts when it goes on with a connection someone else approved", async () => {
    const state = newState();
    const m = machine(state);
    await serve(m.rt, [initialize]);
    const lines = (async function* () {
      yield toolsList;
      await new Promise((r) => setTimeout(r, 30));
      await run(["mcp", "--disconnect"], recordingIo(), m.rt);
      state.holder = approvedBy("lee", "w2");
      await serve(m.rt, [initialize]);
      yield call(3, "tools/list");
    })();
    const io = recordingIo();
    expect(await run(["mcp"], io, { ...m.rt, stdinLines: () => lines })).toBe(0);
    expect(io.stdout().trim().split("\n")).toEqual([TOOLS_ANSWER, TOOLS_ANSWER]);
    expect(io.stderr().match(/the agent acts for [^ ]+/g)).toEqual([
      "the agent acts for dana@acme.test",
      "the agent acts for lee@acme.test",
    ]);
  });
});

describe("beepy mcp: a connection saved by beepy 0.1.1", () => {
  it("is used on; one refresh tells for whom it acts, and only the first time", async () => {
    const state = newState();
    const m = machine(state);
    await serve(m.rt, [initialize]);
    asSavedBy011(m.dir);
    const first = await serve(m.rt, [initialize, toolsList]);
    expect(first.byId(2)).toBe(TOOLS_ANSWER);
    expect(first.io.stderr()).toContain("the agent acts for dana@acme.test · Acme.");
    expect(m.opened).toHaveLength(1);
    const second = await serve(m.rt, [toolsList]);
    expect(second.io.stderr()).toContain("the agent acts for dana@acme.test · Acme.");
    expect(refreshes(state)).toBe(1);
  });

  it("is refused before any call when its account is not the profile's", async () => {
    const state = newState({ holder: approvedBy("dana", "w1") });
    const m = machine(state);
    await serve(m.rt, [initialize]);
    asSavedBy011(m.dir);
    await signIn(m.rt, "lee", "w2");
    const calls = state.mcpCalls.length;
    const later = await serve(m.rt, [toolsList]);
    expect(later.byId(2)).toContain("-32001");
    expect(state.mcpCalls).toHaveLength(calls);
  });

  it("works on with a server that names nobody, asks it once per run and says so", async () => {
    const state = newState({ holder: {} });
    const m = machine(state);
    await serve(m.rt, [initialize]);
    const later = await serve(m.rt, [initialize, toolsList, call(3, "tools/list")]);
    expect(later.byId(2)).toBe(TOOLS_ANSWER);
    expect(later.io.stderr()).toContain("does not say for whom this connection acts");
    expect(refreshes(state)).toBe(1);
  });

  it("is ended on the server too: the address comes from the server's metadata", async () => {
    const state = newState();
    const m = machine(state);
    await serve(m.rt, [initialize]);
    asSavedBy011(m.dir);
    expect(await run(["mcp", "--disconnect"], recordingIo(), m.rt)).toBe(0);
    expect(state.revokeForms.map((f) => f.get("token"))).toEqual(["bpo_rt_1"]);
  });
});

describe("beepy mcp --disconnect", () => {
  it("ends the access on the server, then removes the record and the tokens", async () => {
    const state = newState();
    const m = machine(state);
    await serve(m.rt, [initialize]);
    const io = recordingIo();
    expect(await run(["mcp", "--disconnect"], io, m.rt)).toBe(0);
    expect(state.revokeForms.map((f) => Object.fromEntries(f))).toEqual([
      { token: "bpo_rt_1", token_type_hint: "refresh_token", client_id: "client-1" },
    ]);
    expect(m.requests.at(-1)?.redirect).toBe("error");
    expect(io.stdout()).toContain("its access has ended, and its sign-in is gone");
    expect(io.stdout() + io.stderr()).not.toContain("bpo_");
    expect(await readConnection(m.rt, MCP, "default")).toBeNull();
    expect(m.keychain.size).toBe(0);
  });

  it("stops a bridge that is still running: no token saved again, no consent opened by itself", async () => {
    const state = newState();
    const m = machine(state);
    await serve(m.rt, [initialize]);
    const pause = () => new Promise((r) => setTimeout(r, 30));
    const lines = (async function* () {
      yield toolsList;
      await pause();
      await run(["mcp", "--disconnect"], recordingIo(), m.rt);
      yield call(3, "tools/list");
      await pause();
      yield call(4, "tools/list");
      await pause();
      // A new consent in another terminal: this bridge takes the new connection.
      await serve(m.rt, [initialize]);
      yield call(5, "tools/list");
    })();
    const io = recordingIo();
    expect(await run(["mcp"], io, { ...m.rt, stdinLines: () => lines })).toBe(0);
    const [before, after, still, renewed] = io.stdout().trim().split("\n");
    expect(before).toBe(TOOLS_ANSWER);
    for (const line of [after, still]) {
      expect(line).toContain('"code":-32001');
      expect(line).toContain("removed from this computer");
    }
    expect(renewed).toBe(TOOLS_ANSWER);
    expect(m.opened).toHaveLength(2);
    expect(io.stderr().match(/removed from this computer/g)).toHaveLength(1);
  });

  it("never forgets a pair another beepy mcp saved while its own refresh failed", async () => {
    const state = newState();
    const m = machine(state);
    await serve(m.rt, [initialize]);
    const stored = await readConnection(m.rt, MCP, "default");
    if (stored === null) throw new Error("not stored");
    state.live.clear();
    state.refresh.clear();
    let raced = false;
    const fetch = async (request: Request) => {
      if (request.url.endsWith("/oauth/token") && !raced) {
        raced = true;
        state.live.add("bpo_at_other");
        await saveConnection(m.rt, MCP, "default", stored.connection, {
          access_token: "bpo_at_other",
          refresh_token: "bpo_rt_other",
          expires_at: Number.MAX_SAFE_INTEGER,
        });
      }
      return m.rt.fetch(request);
    };
    const later = await serve({ ...m.rt, fetch }, [toolsList]);
    expect(raced).toBe(true);
    expect(later.byId(2)).toBe(TOOLS_ANSWER);
    expect(m.opened).toHaveLength(1);
    expect((await readConnection(m.rt, MCP, "default"))?.tokens.refresh_token).toBe("bpo_rt_other");
  });

  it("removes the connection here and names the dashboard when the server cannot end it", async () => {
    const state = newState({ revocation: "down" });
    const m = machine(state);
    await serve(m.rt, [initialize]);
    expect(await readConnection(m.rt, MCP, "default")).not.toBeNull();
    const io = recordingIo();
    expect(await run(["mcp", "--disconnect"], io, m.rt)).toBe(0);
    expect(io.stdout()).toContain("Disconnected beepy mcp (profile default, mcp.test)");
    expect(io.stderr()).toContain("revoke it in the web dashboard");
    expect(await readConnection(m.rt, MCP, "default")).toBeNull();
    expect(m.keychain.size).toBe(0);
    const again = recordingIo();
    expect(await run(["mcp", "--disconnect", "--json"], again, m.rt)).toBe(0);
    expect(JSON.parse(again.stdout())).toEqual({
      status: "not_connected",
      profile: "default",
      mcp_host: "mcp.test",
    });
  });

  it("says in JSON whether the server ended it, also when it names no revoke address", async () => {
    for (const [revocation, revoked] of [
      ["ok", true],
      ["down", false],
      ["none", false],
    ] as const) {
      const m = machine(newState({ revocation }));
      await serve(m.rt, [initialize]);
      const io = recordingIo();
      expect(await run(["mcp", "--disconnect", "--json"], io, m.rt)).toBe(0);
      expect(JSON.parse(io.stdout())).toEqual({
        status: "disconnected",
        profile: "default",
        mcp_host: "mcp.test",
        revoked,
      });
      expect(await readConnection(m.rt, MCP, "default")).toBeNull();
    }
  });
});

describe("signing out ends the beepy mcp connection", () => {
  async function both(over: Partial<FakeState> = {}) {
    const state = newState({ holder: approvedBy("dana", "w1"), ...over });
    const m = machine(state);
    await signIn(m.rt, "dana", "w1");
    await serve(m.rt, [initialize]);
    return { state, m };
  }

  it("logout ends the connection of the profile it signs out, on the server and here", async () => {
    const { state, m } = await both();
    const io = recordingIo();
    expect(await run(["logout"], io, m.rt)).toBe(0);
    expect(io.stdout()).toContain("The beepy mcp connection of profile default has ended too");
    expect(state.revokeForms).toHaveLength(1);
    expect(m.keychain.size).toBe(0);
    // The next account under the same profile name starts with its own consent.
    await signIn(m.rt, "lee", "w2");
    state.holder = approvedBy("lee", "w2");
    const next = await serve(m.rt, [initialize]);
    expect(next.io.stderr()).toContain("connected as lee@acme.test · Workspace w2");
  });

  it("logout leaves the connection of another profile alone; --all ends every one", async () => {
    const { state, m } = await both();
    await signIn(m.rt, "dana", "w2", "work");
    await serve(m.rt, [initialize], ["--profile", "work"]);
    await serve(m.rt, [initialize], ["--profile", "agents-only"]);
    expect(await run(["--profile", "work", "logout"], recordingIo(), m.rt)).toBe(0);
    expect(state.revokeForms.map((f) => f.get("client_id"))).toEqual(["client-2"]);
    const all = recordingIo();
    expect(await run(["logout", "--all", "--json"], all, m.rt)).toBe(0);
    expect(JSON.parse(all.stdout())).toMatchObject({
      status: "signed_out",
      profiles: [{ profile: "default" }],
      mcp_connections: [
        { profile: "agents-only", revoked: true },
        { profile: "default", revoked: true },
      ],
    });
  });

  it("logout without a sign-in still ends the connection beepy mcp made on its own", async () => {
    const state = newState();
    const m = machine(state);
    await serve(m.rt, [initialize]);
    const io = recordingIo();
    expect(await run(["logout", "--json"], io, m.rt)).toBe(0);
    expect(JSON.parse(io.stdout())).toEqual({
      status: "not_signed_in",
      revoked: false,
      key: null,
      removed_from: null,
      mcp_connections: [{ profile: "default", revoked: true }],
    });
  });

  it("leaves the connection to the hosted server alone when only the API address is another one", async () => {
    const state = newState();
    const m = machine(state);
    await serve(m.rt, [initialize]);
    // A local API beside the MCP server in use: its profile of the same name says nothing about this connection.
    const path = join(m.dir, "mcp.json");
    const file = readFileSync(path, "utf8");
    writeFileSync(path, file.replace(`"${MCP}": {`, `"${DEFAULT_MCP_URL}": {`));
    const local = { ...m.rt, env: { ...m.rt.env, BEEPY_MCP_URL: "" } };
    expect(mcpGoesWithApi(local.env)).toBe(false);
    await signIn(local, "lee", "w2");
    const io = recordingIo();
    expect(await run(["logout"], io, local)).toBe(0);
    expect(io.stderr()).toContain("beepy mcp --disconnect --profile default ends that");
    expect(state.revokeForms).toEqual([]);
    expect(await readConnection(local, DEFAULT_MCP_URL, "default")).not.toBeNull();
    // Nor does it make the bridge refuse it.
    await signIn(local, "lee", "w2");
    const later = await serve(local, []);
    expect(later.io.stderr()).toContain("the agent acts for");
  });

  it("logout during a refresh stops the bridge; it opens no consent of its own", async () => {
    const { state, m } = await both();
    state.live.clear();
    let raced = false;
    const fetch = async (request: Request) => {
      if (request.url.endsWith("/oauth/token") && !raced) {
        raced = true;
        await run(["logout"], recordingIo(), m.rt);
      }
      return m.rt.fetch(request);
    };
    const later = await serve({ ...m.rt, fetch }, [toolsList]);
    expect(raced).toBe(true);
    expect(later.byId(2)).toContain("-32001");
    expect(m.opened).toHaveLength(1);
    expect(m.keychain.size).toBe(0);
  });

  it("profiles remove does the same, and says when the server could not be told", async () => {
    const { m } = await both({ revocation: "down" });
    const io = recordingIo();
    expect(await run(["profiles", "remove", "default"], io, m.rt)).toBe(0);
    expect(io.stderr()).toContain("Beepy could not be told: revoke it in the web dashboard");
    expect(await readConnection(m.rt, MCP, "default")).toBeNull();
  });
});

describe("beepy mcp: failures become MCP errors", () => {
  it("answers every request with a not-connected error after a denied consent, and opens one tab only", async () => {
    const state = newState();
    const m = machine(state, { deny: true });
    const { code, answers, io } = await serve(m.rt, [initialize, toolsList, initialized]);
    expect(code).toBe(0);
    expect(m.opened).toHaveLength(1);
    expect(answers).toHaveLength(2);
    for (const answer of answers) {
      expect(JSON.parse(answer)).toMatchObject({
        jsonrpc: "2.0",
        error: {
          code: -32001,
          message:
            "Not connected to Beepy: The connection was denied in the browser. Restart beepy mcp to try again.",
        },
      });
    }
    expect(io.stderr()).toContain("The connection was denied in the browser.");
  });

  it("does not open a browser in CI", async () => {
    const m = machine(newState(), { env: { CI: "true" } });
    const { answers } = await serve(m.rt, [initialize]);
    expect(m.opened).toHaveLength(0);
    const answer = JSON.parse(answers[0] ?? "") as {
      id: number;
      error: { code: number; message: string };
    };
    expect(answer.id).toBe(1);
    expect(answer.error.code).toBe(-32001);
    expect(answer.error.message).toContain("use an API key with beepy ask");
  });

  it("maps HTTP refusals to JSON-RPC errors and stays quiet for notifications", async () => {
    const state = newState({
      fail: {
        slow: { status: 429, headers: { "Retry-After": "7" } },
        broken: { status: 502 },
        big: { status: 413 },
        scope: { status: 403 },
        "notifications/oops": { status: 500 },
      },
    });
    const m = machine(state);
    await serve(m.rt, [initialize]);
    const { answers, byId, io } = await serve(m.rt, [
      call(3, "slow"),
      call(4, "broken"),
      call(5, "big"),
      call(6, "scope"),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/oops" }),
    ]);
    expect(answers).toHaveLength(4);
    expect(JSON.parse(byId(3) ?? "")).toEqual({
      jsonrpc: "2.0",
      id: 3,
      error: {
        code: -32002,
        message: "Too many calls. Try again in 7 s.",
        data: { status: 429, retry_after_s: 7 },
      },
    });
    expect(JSON.parse(byId(4) ?? "")).toMatchObject({
      error: { code: -32603, data: { status: 502 } },
    });
    expect(JSON.parse(byId(5) ?? "")).toMatchObject({ error: { code: -32600 } });
    expect(JSON.parse(byId(6) ?? "")).toMatchObject({ error: { code: -32001 } });
    expect(io.stderr()).toContain(
      "beepy mcp: notifications/oops failed: The MCP server answered HTTP 500.",
    );
  });

  it("answers -32003 when the MCP server cannot be reached", async () => {
    const state = newState();
    const m = machine(state);
    await serve(m.rt, [initialize]);
    const offline: Runtime = {
      ...m.rt,
      fetch: () =>
        Promise.reject(new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } })),
    };
    const { byId } = await serve(offline, [toolsList]);
    expect(JSON.parse(byId(2) ?? "")).toMatchObject({
      error: { code: -32003, message: "Could not reach mcp.test." },
    });
  });

  it("keeps at most 8 calls in flight when an agent floods stdin, and answers every one", async () => {
    const state = newState();
    const m = machine(state);
    await serve(m.rt, [initialize]);
    let active = 0;
    let most = 0;
    const slow: Runtime = {
      ...m.rt,
      fetch: async (request) => {
        const toMcp = request.url === MCP;
        if (toMcp) most = Math.max(most, (active += 1));
        try {
          await new Promise((resolve) => setTimeout(resolve, 2));
          return await m.rt.fetch(request);
        } finally {
          if (toMcp) active -= 1;
        }
      },
    };
    const ids = Array.from({ length: 30 }, (_, i) => i + 10);
    const { answers, byId } = await serve(
      slow,
      ids.map((id) => call(id, "tools/call")),
    );
    expect(most).toBe(8);
    expect(answers).toHaveLength(30);
    for (const id of ids) expect(JSON.parse(byId(id) ?? "")).toMatchObject({ id });
  });

  it("refuses an http MCP address that is not this computer", async () => {
    const io = recordingIo();
    const { rt } = fakeRuntime({ env: { BEEPY_MCP_URL: "http://mcp.example.com/mcp" } });
    expect(await run(["mcp"], io, rt)).toBe(1);
    expect(io.stderr()).toContain("BEEPY_MCP_URL must use https");
  });
});

describe("beepy mcp: pieces", () => {
  it("names the client after the agent, never as Beepy alone", () => {
    expect(clientName("claude-code")).toBe("claude-code (beepy mcp)");
    expect(clientName(null)).toBe("AI agent (beepy mcp)");
    expect(clientName("\u0007  ")).toBe("AI agent (beepy mcp)");
    expect(clientName("x".repeat(100))).toHaveLength(60 + " (beepy mcp)".length);
  });

  it("refuses an authorization server that names another issuer", async () => {
    const { rt } = fakeRuntime({
      api: (request) =>
        request.url.includes("oauth-protected-resource")
          ? json(200, { resource: MCP, authorization_servers: [AUTH] })
          : json(200, { issuer: "https://evil.test" }),
    });
    await expect(discover(rt, MCP)).rejects.toBeInstanceOf(McpSetupError);
  });

  it("refuses protected-resource metadata that names another address (RFC 9728 §3.3)", async () => {
    const asked: string[] = [];
    const host = (resource: string) =>
      fakeRuntime({
        api: (request) => {
          asked.push(request.url);
          return request.url.includes("oauth-protected-resource")
            ? json(200, { resource, authorization_servers: [AUTH] })
            : json(200, {
                issuer: AUTH,
                authorization_endpoint: `${AUTH}/oauth/authorize`,
                token_endpoint: `${AUTH}/oauth/token`,
              });
        },
      }).rt;
    await expect(discover(host("https://evil.test/mcp"), MCP)).rejects.toThrow(
      "another address (https://evil.test/mcp)",
    );
    expect(asked).toHaveLength(1);
    expect((await discover(host(`${MCP}/`), MCP)).resource).toBe(`${MCP}/`);
    expect((await discover(host(MCP), MCP)).resource).toBe(MCP);
  });

  it("refuses protected-resource metadata with no resource (RFC 9728 §2: required)", async () => {
    const asked: string[] = [];
    const { rt } = fakeRuntime({
      api: (request) => {
        asked.push(request.url);
        return json(200, { authorization_servers: [AUTH] });
      },
    });
    await expect(discover(rt, MCP)).rejects.toThrow("no resource in the server's metadata");
    expect(asked).toHaveLength(1);
  });

  it("says each failure in one line", () => {
    expect(describeMcpError(new NotConnectedError(new CliError("login_timeout")))).toBe(
      "Not connected to Beepy: No approval in 10 minutes. Restart beepy mcp to try again.",
    );
    expect(describeMcpError(new NotConnectedError(new CliError("login_link_reused")))).toBe(
      "Not connected to Beepy: The connection link was opened twice, so this connection stopped: another program on this computer may have read it. Restart beepy mcp to try again.",
    );
    expect(describeMcpError(new SignInError("access_denied", null))).toBe(
      "The connection was denied in the browser.",
    );
    expect(describeMcpError(new NetworkError("https://mcp.test", "ECONNREFUSED"))).toBe(
      "Could not reach mcp.test.",
    );
    expect(describeMcpError(new McpHttpError(401, null))).toContain("fresh consent");
    expect(describeMcpError(new McpSetupError("no token endpoint in the server's metadata"))).toBe(
      "Could not find where to sign in: no token endpoint in the server's metadata.",
    );
  });

  it("is listed in beepy --help and explains itself in beepy mcp --help", async () => {
    const io = recordingIo();
    await run(["--help"], io, fakeRuntime().rt);
    expect(io.stdout()).toContain("mcp [options]");
    const help = recordingIo();
    expect(await run(["mcp", "--help"], help, fakeRuntime().rt)).toBe(0);
    expect(help.stdout()).toContain("--no-browser");
    expect(help.stdout()).toContain("beepy mcp --disconnect or beepy logout ends it");
  });
});
