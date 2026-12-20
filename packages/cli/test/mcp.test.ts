import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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
import { resolveApiUrl } from "../src/core/api-url.js";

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
      });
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
    env: { BEEPY_MCP_URL: MCP, ...o.env },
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

  it("removes control and bidi characters from the names, and never stores them", async () => {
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
    for (const sent of ["\u001b", "\u0007", "\u202e"]) expect(io.stderr()).not.toContain(sent);
    // Shown once: the connection record and the keychain keep the tokens only.
    expect(readFileSync(join(m.dir, "mcp.json"), "utf8")).not.toMatch(/dana|Acme/);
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

describe("beepy mcp --disconnect", () => {
  it("removes the kept connection (record and keychain tokens) and says the grant ends in the dashboard", async () => {
    const state = newState();
    const m = machine(state);
    await serve(m.rt, [initialize]);
    expect(await readConnection(m.rt, MCP, "default")).not.toBeNull();
    const io = recordingIo();
    expect(await run(["mcp", "--disconnect"], io, m.rt)).toBe(0);
    expect(io.stdout()).toContain("Disconnected beepy mcp (profile default, mcp.test)");
    expect(io.stderr()).toContain("revoke it in the web dashboard");
    expect(await readConnection(m.rt, MCP, "default")).toBeNull();
    const again = recordingIo();
    expect(await run(["mcp", "--disconnect", "--json"], again, m.rt)).toBe(0);
    expect(JSON.parse(again.stdout())).toEqual({
      status: "not_connected",
      profile: "default",
      mcp_host: "mcp.test",
    });
  });

  it("logout names a connection left for the profile it signed out", async () => {
    const m = machine(newState());
    await serve(m.rt, [initialize]);
    await storeKey(m.rt, resolveApiUrl(m.rt.env), LIVE_KEY, { key_id: "k1", made_by_login: false });
    const io = recordingIo();
    expect(await run(["logout"], io, m.rt)).toBe(0);
    expect(io.stderr()).toContain("beepy mcp --disconnect --profile default");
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
    expect(help.stdout()).toContain("beepy mcp --disconnect removes it here");
  });
});
