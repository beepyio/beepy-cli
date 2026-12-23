// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { revokeMcpTokens } from "../src/core/mcp-auth.js";
import { directFetchOptions, followEnvProxy } from "../src/core/proxy.js";
import { run } from "../src/program.js";
import {
  approveInBrowser,
  asSent,
  fakeRuntime,
  json,
  keyInfo,
  LIVE_KEY,
  OTHER_KEY,
  problem,
  recordingIo,
  storeKey,
  type Handler,
} from "./helpers.js";

const API = "https://api.beepy.io";
const CHANNEL = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99";
const ASK_ID = "0193f0a9-1111-7aaa-8bbb-00000000000a";
const PENDING = { id: ASK_ID, status: "pending", channel_id: CHANNEL, title: "Ship it?" };

const cli = async (args: readonly string[], api: Handler) => {
  const io = recordingIo();
  const { rt, requests } = fakeRuntime({ env: { BEEPY_API_KEY: LIVE_KEY }, api });
  const code = await run(args, io, rt);
  return { code, stdout: io.stdout(), stderr: io.stderr(), requests };
};
const oneChannel = () => keyInfo({ channels: [{ id: CHANNEL, name: "Deploys" }] });
const pathOf = (request: Request) => new URL(request.url).pathname;

describe("beepy ask, when the wait fails after the ask was made", () => {
  const refused: Handler = (request) => {
    if (pathOf(request) === "/v1/key") return json(200, oneChannel());
    return request.method === "POST"
      ? asSent(request, json(201, PENDING))
      : problem(403, "insufficient_scope", "The key lacks a scope.");
  };

  it("names the ask and says that it may still be open", async () => {
    const { code, stderr } = await cli(["ask", "Ship it?", "--confirm"], refused);
    expect(code).toBe(1);
    expect(stderr).toContain("The key lacks a scope.");
    expect(stderr).toContain(`The ask was sent and may still be open in Beepy: ${ASK_ID}\n`);
  });

  it("adds ask_id to the problem with --json; every other field stays", async () => {
    const { code, stdout } = await cli(["ask", "Ship it?", "--confirm", "--json"], refused);
    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toEqual({
      type: "https://api.beepy.io/problems/insufficient_scope",
      title: "The key lacks a scope.",
      status: 403,
      code: "insufficient_scope",
      request_id: "req-1",
      ask_id: ASK_ID,
    });
  });

  it("says nothing of an ask when none was made", async () => {
    const { stdout, stderr } = await cli(["ask", "Ship it?", "--confirm", "--json"], () =>
      problem(403, "insufficient_scope", "The key lacks a scope."),
    );
    expect(stdout + stderr).not.toMatch(/ask_id|still be open/);
  });
});

describe("a gateway that answers 200 with its own JSON", () => {
  const COMMANDS = [
    ["send", "Backup done"],
    ["send", "Backup done", "--json"],
    ["ask", "Ship it?", "--confirm"],
    ["ask", "Ship it?", "--confirm", "--json"],
    ["run", "--strict", "--", "true"],
    ["run", "--strict", "--json", "--", "true"],
    ["resolve", ASK_ID],
    ["channels"],
    ["whoami"],
    ["whoami", "--json"],
  ];
  it.each(COMMANDS)("exits 1 and says so: %s %s %s %s", async (...args) => {
    for (const body of [{ message: "Service is starting" }, {}, { id: null }]) {
      for (const keyAnswers of [true, false]) {
        if (keyAnswers && (args[0] === "whoami" || args[0] === "channels")) continue;
        const { code, stdout, stderr } = await cli(
          args.filter((x) => typeof x === "string"),
          (request) => json(200, keyAnswers && pathOf(request) === "/v1/key" ? oneChannel() : body),
        );
        expect(code, `${stdout}${stderr}`).toBe(1);
        expect(stdout + stderr).toMatch(/http_200/);
        expect(stdout + stderr).not.toMatch(/undefined|not iterable|internal_error/);
      }
    }
  });

  it("an answer with its ID and little else is still an answer", async () => {
    for (const args of [
      ["send", "Backup done"],
      ["ask", "Ship it?", "--confirm", "--no-wait"],
      ["run", "--strict", "--", "true"],
      ["resolve", ASK_ID],
    ]) {
      const { stdout, stderr } = await cli(args, (request) =>
        json(200, pathOf(request) === "/v1/key" ? oneChannel() : { id: ASK_ID, status: "pending" }),
      );
      expect(stdout + stderr).not.toMatch(/undefined|Cannot read|not iterable/);
    }
  });

  it("an error with an empty code is shown with its status", async () => {
    const { stderr } = await cli(["send", "x"], (request) =>
      pathOf(request) === "/v1/key"
        ? json(200, oneChannel())
        : json(422, { code: "", title: "t", status: 422 }),
    );
    expect(stderr).toContain("(422 http_422)");
  });

  it("a redirect is named in plain words", async () => {
    const { stderr } = await cli(["whoami"], () => new Response(null, { status: 302 }));
    expect(stderr).toContain("(the address answered with a redirect, which beepy does not follow)");
  });
});

describe("beepy login, when the new key is not kept", () => {
  const OTHER = { id: "0193d000-0000-7000-8000-00000000b002", name: "Acme" };
  /** Signs in to a profile that belongs to another workspace; `revoked` is what the API answers to the revoke. */
  const mismatch = async (revoked: () => Response) => {
    let fixture: ReturnType<typeof fakeRuntime> | null = null;
    const machine = fakeRuntime({
      api: (request) => {
        const path = pathOf(request);
        if (path === "/oauth/token")
          return json(200, { access_token: OTHER_KEY, token_type: "bearer", api_key_id: "k2" });
        if (path === "/v1/key/revoke") return revoked();
        const mine = request.headers.get("Authorization") === `Bearer ${LIVE_KEY}`;
        return json(200, keyInfo(mine ? {} : { id: "k2", last4: "9fK2", workspace: OTHER }));
      },
      openUrl: async (url) => {
        if (fixture !== null) await approveInBrowser(url);
        return true;
      },
    });
    fixture = machine;
    await storeKey(machine.rt, API, LIVE_KEY, { key_id: "k1", made_by_login: true }, "acme");
    const io = recordingIo();
    const code = await run(["login", "--profile", "acme", "--new"], io, machine.rt);
    return { code, stderr: io.stderr() };
  };

  it("says that the new key was revoked only when it was", async () => {
    const done = await mismatch(() => new Response(null, { status: 204 }));
    expect(done.code).toBe(1);
    expect(done.stderr).toContain("Nothing changed; the new key was revoked.");
    const failed = await mismatch(() => json(200, { message: "Sign in" }));
    expect(failed.code).toBe(1);
    expect(failed.stderr).not.toContain("the new key was revoked");
    expect(failed.stderr).toContain(
      "  The new key could not be revoked; revoke it in the web dashboard.\n" +
        "  Nothing changed on this computer. Use another --profile name.\n",
    );
  });
});

describe("beepy profiles --check", () => {
  it("says revoked only when the API does, not on a proxy's bare 401", async () => {
    for (const [answer, state] of [
      [() => problem(401, "invalid_api_key", "The API key is not valid."), "revoked"],
      [() => new Response("Sign in", { status: 401 }), "unreachable"],
    ] as const) {
      const { rt } = fakeRuntime({ api: answer });
      await storeKey(rt, API, LIVE_KEY, { key_id: "k1", made_by_login: true });
      const io = recordingIo();
      expect(await run(["profiles", "--check", "--json"], io, rt)).toBe(0);
      expect(io.stdout()).toContain(`"state":"${state}"`);
    }
  });
});

describe("the sign-out of a beepy mcp connection", () => {
  it("counts only on the answer of the contract: 200 without a body", async () => {
    const end = (answer: Response) =>
      revokeMcpTokens(fakeRuntime({ api: () => answer }).rt, {
        endpoint: `${API}/oauth/revoke`,
        clientId: "c",
        refreshToken: "r",
      });
    await expect(end(new Response("", { status: 200 }))).resolves.toBeUndefined();
    for (const other of [
      new Response("<html>Sign in</html>", { status: 200 }),
      json(200, { message: "Service is starting" }),
      new Response(null, { status: 204 }),
      new Response("", { status: 202 }),
    ])
      await expect(end(other)).rejects.toMatchObject({ code: `http_${String(other.status)}` });
  });
});

describe("a call to this computer", () => {
  const hooks = http as { setGlobalProxyFromEnv?: (env: NodeJS.ProcessEnv) => () => void };

  it.skipIf(typeof hooks.setGlobalProxyFromEnv !== "function")(
    "never goes through a proxy, with NODE_USE_ENV_PROXY=1 too",
    async () => {
      const seen: string[] = [];
      const listen = async (name: string) => {
        const server = http.createServer((_req, res) => {
          seen.push(name);
          res.end("{}");
        });
        server.on("connect", (_req, socket) => {
          seen.push(name);
          socket.destroy();
        });
        await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
        return { server, port: String((server.address() as AddressInfo).port) };
      };
      const proxy = await listen("proxy");
      const api = await listen("api");
      try {
        for (const extra of [{}, { NODE_USE_ENV_PROXY: "1" }, { no_proxy: "a.example" }]) {
          let restore: (() => void) | undefined;
          const env = { HTTP_PROXY: `http://127.0.0.1:${proxy.port}`, ...extra };
          const hook = (given?: NodeJS.ProcessEnv) => {
            restore = hooks.setGlobalProxyFromEnv?.(given ?? env);
          };
          expect(followEnvProxy(env, false, { setGlobalProxyFromEnv: hook })).toBe("followed");
          for (const host of ["127.0.0.1", "localhost"])
            await fetch(`http://${host}:${api.port}/`).catch(() => undefined);
          restore?.();
        }
        expect(seen).toEqual(Array(6).fill("api"));
      } finally {
        followEnvProxy({}, false, {});
        proxy.server.close();
        api.server.close();
      }
    },
  );

  it("is marked for the single-file program, whose fetch reads the proxy variables by itself", () => {
    for (const url of ["http://127.0.0.1:8000/", "http://localhost/", "https://[::1]:8443/"])
      expect(directFetchOptions(new URL(url))).toEqual({ proxy: false });
    for (const url of ["https://api.beepy.io/", "https://localhost.example.com/"])
      expect(directFetchOptions(new URL(url))).toBeUndefined();
  });
});
