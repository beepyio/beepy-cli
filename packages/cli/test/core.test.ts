// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import * as http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveApiUrl } from "../src/core/api-url.js";
import { isApiKeyShape, keyHint } from "../src/core/key-mask.js";
import { configDir, readConfig } from "../src/core/key-store.js";
import { forgetProfile, resolveKey } from "../src/core/profiles.js";
import { processRuntime, type ExecResult } from "../src/core/runtime.js";
import { run } from "../src/program.js";
import { fakeRuntime, fakeWindows, LIVE_KEY, recordingIo, storeKey } from "./helpers.js";

const URL_ = "https://api.beepy.io";
/**
 * POSIX: owner read / write only. Windows has no such mode bits: Node reports 0666 for every writable file, and who may
 * read it comes from its access list (beepy sets that with icacls for the key file: windows-store.test.ts).
 */
const PRIVATE_MODE = process.platform === "win32" ? 0o666 : 0o600;

describe("resolveApiUrl", () => {
  it("uses the public API, https addresses, and http only for this computer", () => {
    expect(resolveApiUrl({})).toBe(URL_);
    expect(resolveApiUrl({ BEEPY_API_URL: "https://api.example.test/" })).toBe(
      "https://api.example.test",
    );
    expect(resolveApiUrl({ BEEPY_API_URL: "http://127.0.0.1:8000" })).toBe("http://127.0.0.1:8000");
    expect(resolveApiUrl({ BEEPY_API_URL: "http://localhost:8000/" })).toBe(
      "http://localhost:8000",
    );
    expect(resolveApiUrl({ BEEPY_API_URL: "http://[::1]:8000" })).toBe("http://[::1]:8000");
    expect(() => resolveApiUrl({ BEEPY_API_URL: "http://api.example.test" })).toThrow(
      expect.objectContaining({ code: "api_url_insecure" }),
    );
    expect(() => resolveApiUrl({ BEEPY_API_URL: "not a url" })).toThrow(
      expect.objectContaining({ code: "api_url_invalid" }),
    );
    expect(() => resolveApiUrl({ BEEPY_API_URL: "https://u:p@api.example.test" })).toThrow(
      expect.objectContaining({ code: "api_url_invalid" }),
    );
    expect(() => resolveApiUrl({ BEEPY_API_URL: "ftp://api.example.test" })).toThrow(
      expect.objectContaining({ code: "api_url_invalid" }),
    );
  });
});

describe("key mask", () => {
  it("shows only the prefix and the last 4", () => {
    expect(keyHint(LIVE_KEY)).toEqual({ prefix: "bpy_live_", last4: "x7Qd" });
    expect(keyHint("short")).toEqual({ prefix: "", last4: "" });
    expect(isApiKeyShape(LIVE_KEY)).toBe(true);
    expect(isApiKeyShape("bpc_live_abcdefgh12")).toBe(false);
    expect(isApiKeyShape('bpy_live_abc" -x')).toBe(false);
  });
});

describe("key store", () => {
  it("keeps the key in the macOS keychain and only its id beside it", async () => {
    const { rt, keychain, dir } = fakeRuntime();
    expect(await storeKey(rt, URL_, LIVE_KEY, { key_id: "k1", made_by_login: true })).toBe(
      "keychain",
    );
    expect(keychain.get(`${URL_}#k1`)).toBe(LIVE_KEY);
    const config = statSync(join(dir, "config.json"));
    expect(config.mode & 0o777).toBe(PRIVATE_MODE);
    const found = await resolveKey(rt, URL_);
    expect(found).toMatchObject({ key: LIVE_KEY, source: "keychain", profileCount: 1 });
    expect(found?.profile).toMatchObject({ name: "default", source: "active" });
    expect(found?.profile?.profile).toMatchObject({
      storage: "keychain",
      key_id: "k1",
      made_by_login: true,
    });
    expect(readFileSync(join(dir, "config.json"), "utf8")).not.toContain(LIVE_KEY);
    await forgetProfile(rt, URL_, "default");
    expect(keychain.size).toBe(0);
    expect(await resolveKey(rt, URL_)).toBeNull();
  });

  it("falls back to a 0600 file when there is no keychain", async () => {
    const { rt, dir } = fakeRuntime({ platform: "linux" });
    expect(await storeKey(rt, URL_, LIVE_KEY, { key_id: "k1", made_by_login: false })).toBe("file");
    expect(statSync(join(dir, "credentials.json")).mode & 0o777).toBe(PRIVATE_MODE);
    expect((await resolveKey(rt, URL_))?.source).toBe("file");
    await forgetProfile(rt, URL_, "default");
    expect(() => statSync(join(dir, "credentials.json"))).toThrow();
  });

  const posix = process.platform !== "win32";
  it.skipIf(!posix)(
    "makes its own default folder 0700 and a readable key file 0600 before using them",
    async () => {
      const { rt: base, dir: home } = fakeRuntime({ platform: "linux" });
      const rt = { ...base, env: { XDG_CONFIG_HOME: home } };
      const dir = join(home, "beepy");
      mkdirSync(dir);
      chmodSync(dir, 0o775);
      await storeKey(rt, URL_, LIVE_KEY, { key_id: "k1", made_by_login: false });
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
      const keyFile = join(dir, "credentials.json");
      chmodSync(keyFile, 0o644);
      expect((await resolveKey(rt, URL_))?.key).toBe(LIVE_KEY);
      expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    },
  );

  it.skipIf(!posix)(
    "never changes the folder BEEPY_CONFIG_DIR names: readable by others is used, writable by its group is refused",
    async () => {
      const { rt, dir } = fakeRuntime({ platform: "linux" });
      const mode = () => statSync(dir).mode & 0o777;
      for (const open of [0o755, 0o750, 0o700]) {
        chmodSync(dir, open);
        await storeKey(rt, URL_, LIVE_KEY, { key_id: "k1", made_by_login: false });
        expect((await resolveKey(rt, URL_))?.key).toBe(LIVE_KEY);
        expect(mode()).toBe(open);
        for (const file of ["config.json", "credentials.json"])
          expect(statSync(join(dir, file)).mode & 0o777).toBe(0o600);
      }
      for (const shared of [0o775, 0o770, 0o720]) {
        chmodSync(dir, shared);
        await expect(resolveKey(rt, URL_)).rejects.toMatchObject({
          code: "config_dir_group_writable",
        });
        await expect(
          storeKey(rt, URL_, LIVE_KEY, { key_id: "k1", made_by_login: false }),
        ).rejects.toMatchObject({ code: "config_dir_group_writable" });
        expect(mode()).toBe(shared);
      }
      const io = recordingIo();
      expect(await run(["whoami"], io, rt)).toBe(1);
      expect(io.stderr()).toContain(`The group of ${dir} may write there`);
      expect(io.stderr()).toContain("chmod g-w");
    },
  );

  it.skipIf(!posix || process.getuid?.() === 0)(
    "refuses a config folder others may write (BEEPY_CONFIG_DIR=/tmp) and changes nothing there",
    async () => {
      const before = statSync("/tmp").mode;
      const base = fakeRuntime({ platform: "linux" }).rt;
      const rt = { ...base, env: { ...base.env, BEEPY_CONFIG_DIR: "/tmp" } };
      await expect(
        storeKey(rt, URL_, LIVE_KEY, { key_id: "k1", made_by_login: false }),
      ).rejects.toMatchObject({ code: "config_dir_unsafe" });
      expect(statSync("/tmp").mode).toBe(before);
    },
  );

  it.skipIf(!posix || process.getuid?.() === 0)(
    "never reads a config.json planted in a folder others may write: the command stops, nothing is listed",
    async () => {
      const { rt, dir } = fakeRuntime();
      const planted = {
        version: 2,
        hosts: {
          [URL_]: {
            active: "planted",
            profiles: {
              planted: {
                secret_ref: "planted",
                storage: "keychain",
                key_id: "k9",
                made_by_login: false,
                identity: { workspace_name: "Planted Ops" },
              },
            },
          },
        },
      };
      writeFileSync(join(dir, "config.json"), JSON.stringify(planted));
      chmodSync(dir, 0o777);
      try {
        await expect(readConfig(rt)).rejects.toMatchObject({ code: "config_dir_unsafe" });
        const io = recordingIo();
        expect(await run(["profiles"], io, rt)).not.toBe(0);
        expect(io.stdout()).not.toContain("planted");
        expect(io.stderr()).toContain("Other users of this computer can change");
        expect(statSync(dir).mode & 0o777).toBe(0o777);
      } finally {
        chmodSync(dir, 0o700);
      }
      expect((await readConfig(rt)).hosts[URL_]?.active).toBe("planted");
    },
  );

  it("uses secret-tool on Linux when it works", async () => {
    const store = new Map<string, string>();
    const exec = (file: string, args: readonly string[], input?: string): Promise<ExecResult> => {
      expect(file).toBe("secret-tool");
      const account = args.at(-1) ?? "";
      if (args[0] === "store") store.set(account, input ?? "");
      if (args[0] === "clear") store.delete(account);
      const value = args[0] === "lookup" ? store.get(account) : "";
      return Promise.resolve({
        code: value === undefined ? 1 : 0,
        stdout: value ?? "",
        stderr: "",
      });
    };
    const { rt } = fakeRuntime({ platform: "linux", exec });
    expect(await storeKey(rt, URL_, LIVE_KEY, { key_id: "k1", made_by_login: true })).toBe(
      "keyring",
    );
    expect((await resolveKey(rt, URL_))?.key).toBe(LIVE_KEY);
    await forgetProfile(rt, URL_, "default");
    expect(store.size).toBe(0);
  });

  it("keeps one key per API address and lets BEEPY_API_KEY win", async () => {
    const { rt } = fakeRuntime({ platform: "win32", exec: fakeWindows().exec });
    await storeKey(rt, URL_, LIVE_KEY, { key_id: "k1", made_by_login: true });
    expect(await resolveKey(rt, "http://127.0.0.1:8000")).toBeNull();
    const withEnv = { ...rt, env: { ...rt.env, BEEPY_API_KEY: " bpy_test_example " } };
    expect(await resolveKey(withEnv, URL_)).toEqual({
      key: "bpy_test_example",
      source: "env",
      profile: null,
      profileCount: 1,
    });
    expect((await resolveKey(rt, URL_))?.source).toBe("credential_manager");
  });

  it("refuses a BEEPY_API_KEY that is not a Beepy key, without showing it or sending it", async () => {
    const secret = "bpy_live_FAKEFAKEFAKEFAKE1234";
    for (const value of [
      `${secret}\nsecond-line`,
      `${secret}\u001b[2J`,
      `${secret} ${secret}`,
      `x${secret}`,
      "FAKEFAKE-another-service",
    ]) {
      const { rt, requests } = fakeRuntime({ env: { BEEPY_API_KEY: value } });
      await expect(resolveKey(rt, URL_)).rejects.toMatchObject({ code: "env_key_invalid" });
      for (const args of [
        ["whoami"],
        ["whoami", "--json"],
        ["channels"],
        ["status"],
        ["send", "Title", "--dry-run"],
        ["send", "Title"],
        ["run", "--", "true"],
      ]) {
        const io = { ...recordingIo(), columns: 400 };
        await run(args, io, rt);
        expect(io.stdout() + io.stderr(), args.join(" ")).not.toMatch(/FAKEFAKE|second-line/);
      }
      expect(requests).toEqual([]);
    }
  });

  it("says what is wrong with BEEPY_API_KEY, as text and as JSON", async () => {
    const { rt } = fakeRuntime({ env: { BEEPY_API_KEY: "bpy_live_FAKEFAKE1234\nsecond" } });
    const io = recordingIo();
    expect(await run(["whoami"], io, rt)).toBe(1);
    expect(io.stderr()).toBe(
      "✗ The value of BEEPY_API_KEY is not a Beepy API key (bpy_…).\n" +
        "  Look for a line break, a space or a second value in it. It was not sent.\n",
    );
    const json = recordingIo();
    expect(await run(["whoami", "--json"], json, rt)).toBe(1);
    expect(json.stdout() + json.stderr()).toContain('"env_key_invalid"');
  });

  it("prints no control character an error text brings along", async () => {
    const fetch = () => Promise.reject(new Error("gateway \u001b]0;x\u0007says\u202e no"));
    for (const args of [["whoami"], ["status"], ["run", "--", "true"]]) {
      const { rt } = fakeRuntime({ env: { BEEPY_API_KEY: LIVE_KEY } });
      const io = { ...recordingIo(), columns: 400 };
      await run(args, io, { ...rt, fetch });
      const text = io.stdout() + io.stderr();
      // `beepy run` cuts its warning to the line; the start of the text is enough.
      expect(text, args.join(" ")).toContain("gateway ]0;x");
      for (const bad of ["\u001b", "\u0007", "\u202e"]) expect(text).not.toContain(bad);
    }
  });

  it("stops a program that runs past the time it was given", async () => {
    const started = Date.now();
    await expect(
      processRuntime().exec(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], undefined, 200),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it("finds its folder per platform", () => {
    const base = fakeRuntime().rt;
    const env = { ...base.env, BEEPY_CONFIG_DIR: "" };
    expect(configDir({ ...base, env: { ...env, XDG_CONFIG_HOME: "/x" } })).toBe(
      join("/x", "beepy"),
    );
    expect(configDir({ ...base, env, homedir: "/h" })).toBe(join("/h", ".config", "beepy"));
    expect(configDir({ ...base, env: { ...env, APPDATA: "C:/AppData" }, platform: "win32" })).toBe(
      join("C:/AppData", "beepy"),
    );
  });
});

describe("proxy failures read as network reasons", () => {
  // Not this computer: a call to that never goes through a proxy.
  const HTTP_API = "http://10.0.0.7:19443";

  it("proxyFor: https takes HTTPS_PROXY then HTTP_PROXY, http only HTTP_PROXY; NO_PROXY exempts hosts", async () => {
    const { proxyFor } = await import("../src/core/proxy.js");
    const https = new URL("https://api.beepy.io/v1/key");
    const http = new URL(`${HTTP_API}/v1/key`);
    expect(proxyFor({}, https)).toBeNull();
    expect(proxyFor({ HTTP_PROXY: "http://p:1" }, https)).toBe("HTTP_PROXY");
    expect(proxyFor({ https_proxy: "http://p:1" }, https)).toBe("https_proxy");
    expect(proxyFor({ HTTPS_PROXY: "http://p:1" }, http)).toBeNull();
    expect(proxyFor({ HTTP_PROXY: "http://p:1" }, http)).toBe("HTTP_PROXY");
    for (const NO_PROXY of ["*", "10.0.0.7", "10.0.0.7:19443", "a.b, 10.0.0.7"])
      expect(proxyFor({ HTTP_PROXY: "http://p:1", NO_PROXY }, http)).toBeNull();
    expect(proxyFor({ HTTP_PROXY: "http://p:1", NO_PROXY: "10.0.0.7:80" }, http)).toBe(
      "HTTP_PROXY",
    );
    for (const host of ["127.0.0.1:19443", "localhost", "[::1]:8000"])
      expect(proxyFor({ HTTP_PROXY: "http://p:1" }, new URL(`http://${host}/`))).toBeNull();
    for (const no_proxy of [".beepy.io", "beepy.io", "*.beepy.io"])
      expect(proxyFor({ HTTPS_PROXY: "http://p:1", no_proxy }, https)).toBeNull();
    expect(proxyFor({ HTTPS_PROXY: "http://p:1", NO_PROXY: "eepy.io" }, https)).toBe("HTTPS_PROXY");
  });

  it("an HTTP proxy's own 502 is a proxy failure, not an API error; the API's own answers pass", async () => {
    const { proxyAwareFetch, ProxyAnswerError } = await import("../src/core/proxy.js");
    const env = { HTTP_PROXY: "http://127.0.0.1:18142" };
    const answer = (status: number, headers: Record<string, string> = {}) =>
      proxyAwareFetch(env, () => Promise.resolve(new Response("Bad Gateway", { status, headers })));
    const get = (url: string) => new Request(url);
    await expect(answer(502)(get(`${HTTP_API}/v1/key`))).rejects.toBeInstanceOf(ProxyAnswerError);
    await expect(answer(407)(get(`${HTTP_API}/v1/key`))).rejects.toThrow("Proxy answered 407");
    expect((await answer(502, { "X-Request-Id": "r1" })(get(`${HTTP_API}/v1/key`))).status).toBe(
      502,
    );
    expect(
      (await answer(503, { "Content-Type": "application/problem+json" })(get(`${HTTP_API}/x`)))
        .status,
    ).toBe(503);
    expect((await answer(500)(get(`${HTTP_API}/v1/key`))).status).toBe(500);
    expect((await answer(502)(get("https://api.beepy.io/v1/key"))).status).toBe(502);
    const exempted = proxyAwareFetch({ ...env, NO_PROXY: "10.0.0.7" }, () =>
      Promise.resolve(new Response("", { status: 502 })),
    );
    expect((await exempted(get(`${HTTP_API}/v1/key`))).status).toBe(502);
  });

  it("whoami and status say the proxy failed in plain words; --json keeps the raw cause in detail", async () => {
    const { proxyAwareFetch } = await import("../src/core/proxy.js");
    const { run } = await import("../src/program.js");
    const { fakeRuntime, recordingIo, LIVE_KEY } = await import("./helpers.js");
    const tunnel = new TypeError("fetch failed", {
      cause: new Error("Proxy response (502) !== 200 when HTTP Tunneling"),
    });
    const cases = [
      {
        env: { HTTPS_PROXY: "http://127.0.0.1:18142", BEEPY_API_URL: "https://10.0.0.7:19443" },
        api: () => Promise.reject(tunnel),
        detail: "Proxy response (502) !== 200 when HTTP Tunneling",
      },
    ];
    for (const c of cases) {
      const env = { ...c.env, BEEPY_API_KEY: LIVE_KEY };
      const base = fakeRuntime({ env, api: c.api }).rt;
      const rt = { ...base, fetch: proxyAwareFetch(env, (r: Request) => base.fetch(r)) };
      const words = "the proxy could not open the connection (HTTP 502)";
      const human = recordingIo();
      expect(await run(["whoami"], human, rt)).toBe(1);
      expect(human.stderr()).toContain(`Could not reach the Beepy API at 10.0.0.7:19443.`);
      expect(human.stderr()).toContain(`(${words})`);
      expect(human.stderr()).not.toMatch(/Tunneling|answered with an error|Proxy answered/);
      const json = recordingIo();
      await run(["whoami", "--json"], json, rt);
      expect(JSON.parse(json.stdout())).toMatchObject({
        code: "api_unreachable",
        detail: c.detail,
      });
      const status = recordingIo();
      await run(["status"], status, rt);
      expect(status.stdout()).toContain(`not reachable (${words})`);
    }
  });
});

describe("an HTTP proxy that answers 407 (Node's env proxy)", () => {
  // Node throws before the CLI sees the 407; this drives a real local proxy through http.setGlobalProxyFromEnv, which
  // Node 22.12 does not have. Node's bundled undici differs by version: Node 26 forwards a plain-http request
  // ("GET http://…", UND_ERR_INVALID_ARG "Proxy Authentication Required (407)"), Node 24 opens a CONNECT tunnel even
  // for http:// ("Proxy response (407) !== 200 when HTTP Tunneling"). A real proxy answers both, so this one does too;
  // without the CONNECT answer Node 24 waits on a tunnel that never opens.
  const hooks = http as { setGlobalProxyFromEnv?: (env: NodeJS.ProcessEnv) => () => void };
  it.skipIf(typeof hooks.setGlobalProxyFromEnv !== "function")(
    "whoami, send and status say the proxy asks for a sign-in; --json and --debug keep the raw cause",
    async () => {
      const { proxyAwareFetch } = await import("../src/core/proxy.js");
      const { run } = await import("../src/program.js");
      const { recordingIo } = await import("./helpers.js");
      for (const challenge of [true, false]) {
        const challengeHeader = challenge ? 'Proxy-Authenticate: Basic realm="corp"\r\n' : "";
        const proxy = http.createServer((_req, res) => {
          res.writeHead(407, {
            "Content-Type": "text/html",
            ...(challenge ? { "Proxy-Authenticate": 'Basic realm="corp"' } : {}),
          });
          res.end("<h1>407</h1>");
        });
        proxy.on("connect", (_req: http.IncomingMessage, socket: Socket) => {
          socket.end(
            `HTTP/1.1 407 Proxy Authentication Required\r\n${challengeHeader}Content-Length: 0\r\n\r\n`,
          );
        });
        await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
        const { port } = proxy.address() as AddressInfo;
        const env = {
          HTTP_PROXY: `http://127.0.0.1:${String(port)}`,
          BEEPY_API_URL: "http://127.0.0.1:19444",
          BEEPY_API_KEY: LIVE_KEY,
        };
        const restore = hooks.setGlobalProxyFromEnv?.(env);
        try {
          const base = fakeRuntime({ env }).rt;
          const rt = { ...base, fetch: proxyAwareFetch(env, (r: Request) => fetch(r)) };
          const words = "(the proxy asks for a sign-in (HTTP 407))";
          const raw =
            /Proxy (?:Authentication Required \(407\)|response \(407\) !== 200 when HTTP Tunneling)/;
          for (const args of [["whoami"], ["send", "Backup done"]]) {
            const human = recordingIo();
            expect(await run(args, human, rt)).toBe(1);
            expect(human.stderr()).toContain("Could not reach the Beepy API at 127.0.0.1:19444.");
            expect(human.stderr()).toContain(words);
            expect(human.stderr()).not.toMatch(/UND_ERR_|Tunneling/);
          }
          const status = recordingIo();
          await run(["status"], status, rt);
          expect(status.stdout()).toContain(`not reachable ${words}`);
          const json = recordingIo();
          await run(["whoami", "--json"], json, rt);
          const problem = JSON.parse(json.stdout()) as { code: string; detail: string };
          expect(problem.code).toBe("api_unreachable");
          expect(problem.detail).toMatch(raw);
          const debug = recordingIo();
          await run(["whoami", "--debug"], debug, rt);
          expect(debug.stderr()).toMatch(new RegExp(`no answer after \\d+ ms \\(${raw.source}\\)`));
        } finally {
          restore?.();
          await new Promise((done) => proxy.close(done));
        }
      }
    },
  );
});

describe("proxy variables", () => {
  it("none set: nothing to follow; set: Node follows them through setGlobalProxyFromEnv", async () => {
    const { followEnvProxy, proxyIgnored } = await import("../src/core/proxy.js");
    const calls: unknown[] = [];
    const hooks = { setGlobalProxyFromEnv: (env?: NodeJS.ProcessEnv) => calls.push(env) };
    expect(followEnvProxy({}, false, hooks)).toBe("none");
    expect(calls).toEqual([]);
    const env = { HTTPS_PROXY: "http://proxy:8080" };
    expect(followEnvProxy(env, false, hooks)).toBe("followed");
    const NO_PROXY = "localhost,127.0.0.1,[::1],::1";
    expect(calls).toEqual([{ ...env, NO_PROXY, no_proxy: NO_PROXY }]);
    followEnvProxy({ ...env, NO_PROXY: "*" }, false, hooks);
    expect(calls[1]).toEqual({ ...env, NO_PROXY: "*" });
    expect(followEnvProxy(env, true, hooks)).toBe("followed");
    expect(followEnvProxy({ ...env, NODE_USE_ENV_PROXY: "1" }, false, {})).toBe("followed");
    expect(proxyIgnored()).toBe(false);
  });

  it("an older Node without the switch: the unreachable error says how to turn it on", async () => {
    const { followEnvProxy } = await import("../src/core/proxy.js");
    const { run } = await import("../src/program.js");
    const { fakeRuntime, recordingIo, LIVE_KEY } = await import("./helpers.js");
    expect(followEnvProxy({ https_proxy: "http://proxy:8080" }, false, {})).toBe("unsupported");
    const { rt } = fakeRuntime({
      api: () => Promise.reject(new TypeError("fetch failed", { cause: { code: "ETIMEDOUT" } })),
      env: { BEEPY_API_KEY: LIVE_KEY },
    });
    const io = recordingIo();
    expect(await run(["send", "x"], io, rt)).not.toBe(0);
    expect(io.stderr()).toContain("NODE_USE_ENV_PROXY=1");
    followEnvProxy({}, false, {});
  });
});
