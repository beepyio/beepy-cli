// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExecResult } from "../src/core/runtime.js";
import { CLI_VERSION } from "../src/core/version.js";
import { run } from "../src/program.js";
import { plain } from "../src/ui/style.js";
import {
  approveInBrowser,
  fakeRuntime,
  json,
  keyInfo,
  LIVE_KEY,
  OTHER_KEY,
  problem,
  recordingIo,
  type Handler,
  storeKey,
} from "./helpers.js";

const API = "https://api.beepy.io";

const tokenAnswer = {
  access_token: LIVE_KEY,
  token_type: "Bearer",
  scope: "posts:write asks:write own:read",
  api_key_id: "0193e000-0000-7000-8000-00000000c101",
  connection_id: "0193e500-0000-7000-8000-00000000e101",
  workspace: { id: "0193d000-0000-7000-8000-00000000a001", name: "Hugsy" },
  channel_access: "custom",
  channels: [{ id: "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99", name: "Payments" }],
};

/** The API of these tests: the token exchange, `GET /v1/key` for known keys, and key revocation. */
function fakeApi(
  keys: Record<string, ReturnType<typeof keyInfo>>,
  revoked: string[] = [],
): Handler {
  return async (request) => {
    const path = new URL(request.url).pathname;
    const key = (request.headers.get("Authorization") ?? "").replace("Bearer ", "");
    if (path === "/oauth/token") {
      const form = new URLSearchParams(await request.text());
      return form.get("code") === "bpo_ac_test"
        ? json(200, tokenAnswer)
        : json(400, { error: "invalid_grant" });
    }
    const info = keys[key];
    if (info === undefined || revoked.includes(key))
      return problem(401, "invalid_api_key", "The API key is not valid.");
    if (path === "/v1/key") return json(200, info);
    if (path === "/v1/key/revoke" && request.method === "POST") {
      revoked.push(key);
      return new Response(null, { status: 204 });
    }
    return problem(404, "not_found", "Not found.");
  };
}

function browserApproves(outcome?: Record<string, string>) {
  const seen: { authorize?: URL; html?: string } = {};
  const openUrl = async (url: string) => {
    const result = await approveInBrowser(url, outcome);
    seen.authorize = result.authorize;
    seen.html = result.html;
    return true;
  };
  return { openUrl, seen };
}

describe("beepy login", () => {
  it("signs in through the browser, keeps the key in the keychain and says what it reaches", async () => {
    const browser = browserApproves();
    const { rt, keychain, requests } = fakeRuntime({
      api: fakeApi({ [LIVE_KEY]: keyInfo() }),
      openUrl: browser.openUrl,
    });
    const io = recordingIo();
    expect(await run(["login", "--new-channel", "build-01"], io, rt)).toBe(0);
    expect(io.stderr()).toMatch(
      /^Opening your browser\. If it did not open, go to:\n {2}http:\/\/127\.0\.0\.1:\d+\/s\/[\w-]{32}\n\n/,
    );
    expect(io.stderr()).toMatch(
      /\n\n {2}Matching code {2}[BCDFGHJKLMNPQRSTVWXZ]{3}-[BCDFGHJKLMNPQRSTVWXZ]{3}\n/,
    );
    expect(io.stderr()).toContain(
      "  Only approve if the browser shows the same code.\n\n... Waiting for approval in the browser…\n",
    );
    expect(io.stdout()).toBe(
      "✓ Signed in: Hugsy › Payments, Deploys (profile default)\n" +
        "  The key bpy_live_…x7Qd is in the macOS Keychain.\n" +
        '  Next  beepy send "Hello from dana-mbp"\n',
    );
    expect(io.stdout() + io.stderr()).not.toContain(LIVE_KEY);
    expect([...keychain.values()]).toEqual([LIVE_KEY]);
    expect(browser.seen.authorize?.searchParams.get("channel_name")).toBe("build-01");
    expect(browser.seen.authorize?.searchParams.get("machine_name")).toBe("dana-mbp");
    expect(browser.seen.html).toContain("Signed in to Beepy");
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual(["/oauth/token", "/v1/key"]);
    expect(requests.map((r) => r.redirect)).toEqual(["error", "error"]);
  });

  it("highlights only the matching code; the address and the next command are in accent, never the theme's cyan", async () => {
    const answers: Record<string, string> = {
      dark: "\x1b]11;rgb:0e0e/1313/1a1a\x07\x1b[?62c",
      light: "\x1b]11;rgb:ffff/ffff/ffff\x07\x1b[?62c",
    };
    const seen: Record<string, string> = {};
    for (const bg of ["dark", "light", "unknown"] as const) {
      const { rt } = fakeRuntime({
        api: fakeApi({ [LIVE_KEY]: keyInfo() }),
        openUrl: browserApproves().openUrl,
        env: { COLORTERM: "truecolor", TERM: "xterm-256color", LANG: "en_US.UTF-8" },
        queryBackground: () => Promise.resolve(answers[bg] ?? ""),
      });
      const io = recordingIo(true);
      expect(await run(["login"], io, rt)).toBe(0);
      seen[bg] = io.stderr();
      expect(plain(io.stderr())).toMatch(/\n {2}Matching code {2}[A-Z]{3}-[A-Z]{3}\n/);
      expect(io.stdout() + io.stderr()).not.toContain("\x1b[36m");
    }
    expect(seen.dark).toContain("Matching code\x1b[39m  \x1b[1;38;2;255;152;5m");
    expect(seen.dark).toContain("\x1b[4m\x1b[38;2;159;192;238mhttp://127.0.0.1:");
    expect(seen.light).toContain("Matching code\x1b[39m  \x1b[1;38;2;143;79;0m");
    expect(seen.unknown).toContain("Matching code\x1b[22m  \x1b[1m");
    expect(seen.unknown).toContain("\x1b[4m\x1b[34mhttp://127.0.0.1:");
  });

  it("prints one JSON object with --json and never the key", async () => {
    const { rt } = fakeRuntime({
      api: fakeApi({ [LIVE_KEY]: keyInfo() }),
      openUrl: browserApproves().openUrl,
    });
    const io = recordingIo();
    expect(await run(["login", "--json"], io, rt)).toBe(0);
    const result = JSON.parse(io.stdout()) as Record<string, unknown>;
    expect(result).toMatchObject({
      status: "signed_in",
      workspace: { name: "Hugsy" },
      channel_access: "custom",
      key: { prefix: "bpy_live_", last4: "x7Qd" },
      stored_in: "keychain",
    });
    expect(io.stdout()).not.toContain(LIVE_KEY);
    expect(io.stderr()).not.toContain("\x1b[");
  });

  it("says when a working key is already stored, and --new replaces and revokes it", async () => {
    const revoked: string[] = [];
    const api = fakeApi(
      { [OTHER_KEY]: keyInfo({ id: "old-key", last4: "9fK2" }), [LIVE_KEY]: keyInfo() },
      revoked,
    );
    const { rt, keychain } = fakeRuntime({ api, openUrl: browserApproves().openUrl });
    await storeKey(rt, API, OTHER_KEY, { key_id: "old-key", made_by_login: true });
    const io = recordingIo();
    expect(await run(["login"], io, rt)).toBe(0);
    expect(io.stdout()).toContain(
      "✓ Already signed in: Hugsy › Payments, Deploys (profile default)\n" +
        "  The key bpy_live_…9fK2 is in the macOS Keychain.\n",
    );
    expect(io.stdout()).toContain("To add another workspace or account: beepy login --new\n");
    const again = recordingIo();
    expect(await run(["login", "--new"], again, rt)).toBe(0);
    expect([...keychain.values()]).toEqual([LIVE_KEY]);
    expect(revoked).toEqual([OTHER_KEY]);
    expect(again.stdout()).toContain("✓ Signed in again: Hugsy");
    expect(again.stderr()).toContain("The previous key of profile default was revoked.");
  });

  it("ends with exit 1 when the browser denies, and stores nothing", async () => {
    const { rt, keychain } = fakeRuntime({
      api: fakeApi({}),
      openUrl: browserApproves({ error: "access_denied" }).openUrl,
    });
    const io = recordingIo();
    expect(await run(["login"], io, rt)).toBe(1);
    expect(io.stderr()).toContain("✗ The sign-in was denied in the browser.");
    expect(keychain.size).toBe(0);
  });

  it("stops when the sign-in link is opened twice (another program read it) and stores nothing", async () => {
    const openUrl = async (url: string) => {
      // Another program on this computer read the link and opened it first; then the user's browser opens it.
      const first = await fetch(url, { redirect: "manual" });
      const authorize = new URL(first.headers.get("Location") ?? "");
      const second = await fetch(url, { redirect: "manual" });
      expect(second.status).toBe(410);
      // The other side approves with its own account: its code is no longer taken.
      const back = new URL(authorize.searchParams.get("redirect_uri") ?? "");
      back.searchParams.set("state", authorize.searchParams.get("state") ?? "");
      back.searchParams.set("code", "bpo_ac_test");
      expect((await fetch(back)).status).toBe(400);
      return true;
    };
    const { rt, keychain, requests } = fakeRuntime({ api: fakeApi({}), openUrl });
    const io = recordingIo();
    expect(await run(["login"], io, rt)).toBe(1);
    expect(io.stderr()).toContain(
      "✗ The sign-in link was opened twice, so this sign-in stopped.\n",
    );
    expect(io.stderr()).toContain(
      "Another program on this computer may have read it. Run beepy login again.",
    );
    expect(requests.some((r) => new URL(r.url).pathname === "/oauth/token")).toBe(false);
    expect(keychain.size).toBe(0);
  });

  it("refuses to open a browser in CI and points to BEEPY_API_KEY", async () => {
    const { rt } = fakeRuntime({ env: { CI: "true" } });
    const io = recordingIo();
    expect(await run(["login"], io, rt)).toBe(1);
    expect(io.stderr()).toBe(
      "x beepy login needs a browser on this computer.\n  In CI, create a key in the web dashboard and set BEEPY_API_KEY.\n".replace(
        "x",
        "✗",
      ),
    );
  });

  it("stores a piped key with --with-key after checking it, without revoking it on logout", async () => {
    const revoked: string[] = [];
    const { rt, keychain } = fakeRuntime({
      api: fakeApi({ [LIVE_KEY]: keyInfo({ origin: "panel" }) }, revoked),
      stdinIsTTY: false,
      readStdin: () => Promise.resolve(`${LIVE_KEY}\n`),
    });
    const io = recordingIo();
    expect(await run(["login", "--with-key"], io, rt)).toBe(0);
    expect([...keychain.values()]).toEqual([LIVE_KEY]);
    const out = recordingIo();
    expect(await run(["logout"], out, rt)).toBe(0);
    expect(revoked).toEqual([]);
    expect(out.stdout()).toContain("The key bpy_live_…x7Qd is removed from the macOS Keychain.");
    expect(out.stdout()).toContain("beepy login did not make this key, so it still works");
  });

  it("does not hang on a keychain that waits for a person: 10 s at most, then the 0600 file, said in one line", async () => {
    const timeouts: (number | undefined)[] = [];
    // A `security` that never answers: only the short timeout the CLI passes ends it, as the real exec does.
    const hanging = (
      file: string,
      args: readonly string[],
      _input?: string,
      timeoutMs?: number,
    ): Promise<ExecResult> => {
      if (file !== "/usr/bin/security" || args[0] !== "-i")
        return Promise.resolve({ code: 44, stdout: "", stderr: "" });
      timeouts.push(timeoutMs);
      return timeoutMs !== undefined && timeoutMs <= 10_000
        ? Promise.reject(Object.assign(new Error("timed out"), { code: null }))
        : new Promise<ExecResult>(() => undefined);
    };
    const { rt, dir } = fakeRuntime({
      api: fakeApi({ [LIVE_KEY]: keyInfo({ origin: "panel" }) }),
      stdinIsTTY: false,
      readStdin: () => Promise.resolve(`${LIVE_KEY}\n`),
      exec: hanging,
    });
    const io = recordingIo();
    expect(await run(["login", "--with-key"], io, rt)).toBe(0);
    expect(timeouts).toEqual([10_000]);
    expect(io.stderr()).toContain("Saving the key…\n");
    expect(io.stderr()).toContain("macOS Keychain did not take the key in time, so it is in");
    expect(io.stderr()).toContain("credentials.json (file mode 600, only you can read it).\n");
    expect(readFileSync(join(dir, "credentials.json"), "utf8")).toContain(LIVE_KEY);
    expect(io.stdout() + io.stderr()).not.toContain(LIVE_KEY);
  });

  it("refuses --with-key from a terminal, a key of the wrong shape, and a key the API refuses", async () => {
    const tty = recordingIo();
    expect(await run(["login", "--with-key"], tty, fakeRuntime().rt)).toBe(1);
    expect(tty.stderr()).toContain("Pipe the key in");
    const piped = (text: string) =>
      fakeRuntime({ api: fakeApi({}), stdinIsTTY: false, readStdin: () => Promise.resolve(text) })
        .rt;
    const shape = recordingIo();
    expect(await run(["login", "--with-key"], shape, piped("hello"))).toBe(1);
    expect(shape.stderr()).toContain("does not look like a Beepy API key");
    const refused = recordingIo();
    expect(await run(["login", "--with-key"], refused, piped(OTHER_KEY))).toBe(1);
    expect(refused.stderr()).toContain("✗ The API key is not valid. (401 invalid_api_key)");
    expect(refused.stderr()).toContain("Key: bpy_live_…9fK2 from stdin");
    expect(refused.stderr()).toContain("Request ID: req-1");
  });

  it("checks the --new-channel name; --channel is not a login option", async () => {
    expect(
      await run(["login", "--new-channel", "x".repeat(61)], recordingIo(), fakeRuntime().rt),
    ).toBe(64);
    const old = recordingIo();
    expect(await run(["login", "--channel", "ops"], old, fakeRuntime().rt)).toBe(64);
    expect(old.stderr()).toBe("✗ Unknown option: --channel.\n  See beepy login --help.\n");
  });
});

describe("beepy logout", () => {
  it("revokes the key beepy login made, then forgets it", async () => {
    const revoked: string[] = [];
    const { rt, keychain } = fakeRuntime({ api: fakeApi({ [LIVE_KEY]: keyInfo() }, revoked) });
    await storeKey(rt, API, LIVE_KEY, { key_id: "k1", made_by_login: true });
    const io = recordingIo();
    expect(await run(["logout"], io, rt)).toBe(0);
    expect(revoked).toEqual([LIVE_KEY]);
    expect(keychain.size).toBe(0);
    expect(io.stdout()).toBe(
      "✓ Signed out.\n  The key bpy_live_…x7Qd is revoked and removed from the macOS Keychain.\n",
    );
    const json_ = recordingIo();
    expect(await run(["logout", "--json"], json_, rt)).toBe(0);
    expect(JSON.parse(json_.stdout())).toEqual({
      status: "not_signed_in",
      revoked: false,
      key: null,
      removed_from: null,
    });
  });

  it("keeps the key when the API cannot be reached, and forgets an already revoked one", async () => {
    const offline = fakeRuntime({
      api: () => Promise.reject(new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } })),
    });
    await storeKey(offline.rt, API, LIVE_KEY, { key_id: "k1", made_by_login: true });
    const io = recordingIo();
    expect(await run(["logout"], io, offline.rt)).toBe(1);
    expect(io.stderr()).toContain(
      "✗ Could not reach the Beepy API at api.beepy.io.\n  (address not found in DNS: ENOTFOUND)\n  Check your connection, then run beepy status\n",
    );
    expect([...offline.keychain.values()]).toEqual([LIVE_KEY]);
    const gone = fakeRuntime({ api: fakeApi({}) });
    await storeKey(gone.rt, API, LIVE_KEY, { key_id: "k1", made_by_login: true });
    expect(await run(["logout"], recordingIo(), gone.rt)).toBe(0);
    expect(gone.keychain.size).toBe(0);
  });

  it("says that BEEPY_API_KEY stays in use", async () => {
    const io = recordingIo();
    expect(await run(["logout"], io, fakeRuntime({ env: { BEEPY_API_KEY: LIVE_KEY } }).rt)).toBe(0);
    expect(io.stdout()).toBe("Not signed in: no key is stored for api.beepy.io.\n");
    expect(io.stderr()).toBe("! BEEPY_API_KEY is still set; commands keep using it.\n");
  });
});

describe("beepy whoami", () => {
  it("shows workspace, key, where it is stored, channels, mode, permissions, workspace use and version", async () => {
    const { rt } = fakeRuntime({ api: fakeApi({ [LIVE_KEY]: keyInfo() }) });
    await storeKey(rt, API, LIVE_KEY, { key_id: "k1", made_by_login: true });
    const io = recordingIo();
    expect(await run(["whoami"], io, rt)).toBe(0);
    expect(io.stdout()).toBe(
      [
        "Hugsy › Beepy CLI on dana-mbp",
        "",
        "  Profile          default · active profile",
        "  Workspace        Hugsy",
        "  Key              Beepy CLI on dana-mbp  bpy_live_…x7Qd",
        "  Stored in        macOS Keychain",
        "  Channels         Payments, Deploys",
        "  Default channel  none",
        "  Mode             live",
        "  Can              send posts, send asks, read what it sent",
        "  Workspace use    1,204 posts, 37 asks this month (not only this key)",
        `  Version          beepy ${CLI_VERSION} · Node 22.12.0 · darwin-arm64`,
        "",
      ].join("\n"),
    );
  });

  it("counts one post or ask in the singular", async () => {
    const usage = [
      { limit_key: "posts_month", limit: 100, used: 1 },
      { limit_key: "asks_month", limit: 10, used: 1 },
    ];
    const env = { BEEPY_API_KEY: LIVE_KEY };
    const one = fakeRuntime({ env, api: fakeApi({ [LIVE_KEY]: keyInfo({ usage }) }) });
    const io = recordingIo();
    expect(await run(["whoami"], io, one.rt)).toBe(0);
    expect(io.stdout()).toContain(
      "  Workspace use    1 post, 1 ask this month (not only this key)\n",
    );
  });

  it("says 'All my channels' (glossary), test mode, wraps long lists and prints the API answer with --json", async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      id: `id-${String(i)}`,
      name: `channel-number-${String(i)}`,
    }));
    const env = { BEEPY_API_KEY: LIVE_KEY };
    const all = fakeRuntime({
      env,
      api: fakeApi({
        [LIVE_KEY]: keyInfo({ channel_access: "all", channels: null, mode: "test", usage: [] }),
      }),
    });
    const io = recordingIo();
    expect(await run(["whoami"], io, all.rt)).toBe(0);
    expect(io.stdout()).toContain(
      "  Channels         All my channels (every Team or shared API channel)\n",
    );
    expect(io.stdout()).toContain("  Profile          none: BEEPY_API_KEY\n");
    expect(io.stdout()).toContain("  Stored in        BEEPY_API_KEY\n");
    expect(io.stdout()).toContain("  Mode             test, nothing is delivered\n");
    expect(io.stdout()).toContain(
      `  Version          beepy ${CLI_VERSION} · Node 22.12.0 · darwin-arm64\n`,
    );
    expect(io.stdout()).not.toContain("Workspace use");
    const long = fakeRuntime({ env, api: fakeApi({ [LIVE_KEY]: keyInfo({ channels: many }) }) });
    const wrapped = recordingIo();
    await run(["whoami"], wrapped, long.rt);
    const lines = wrapped.stdout().split("\n");
    expect(lines.every((line) => line.length <= 80)).toBe(true);
    expect(
      lines.filter((line) => line.startsWith("                   channel-number")).length,
    ).toBeGreaterThan(1);
    const asJson = recordingIo();
    await run(["--json", "whoami"], asJson, all.rt);
    expect(JSON.parse(asJson.stdout())).toMatchObject({
      channel_access: "all",
      mode: "test",
      cli: { profile: null, profile_source: null, local_channel: null },
    });
  });

  it("ends with exit 1 when not signed in or when the key is refused", async () => {
    const none = recordingIo();
    expect(await run(["whoami"], none, fakeRuntime().rt)).toBe(1);
    expect(none.stderr()).toBe("✗ Not signed in.\n  Run beepy login, or set BEEPY_API_KEY.\n");
    const none_ = recordingIo();
    expect(await run(["whoami", "--json"], none_, fakeRuntime().rt)).toBe(1);
    expect(JSON.parse(none_.stdout())).toEqual({ code: "not_signed_in", title: "Not signed in." });
    const refused = recordingIo();
    expect(
      await run(
        ["whoami"],
        refused,
        fakeRuntime({ env: { BEEPY_API_KEY: OTHER_KEY }, api: fakeApi({}) }).rt,
      ),
    ).toBe(1);
    expect(refused.stderr()).toBe(
      [
        "✗ The API key is not valid. (401 invalid_api_key)",
        "  Key: bpy_live_…9fK2 from BEEPY_API_KEY",
        "  Update BEEPY_API_KEY, or make a new key with beepy login",
        "  Request ID: req-1",
        "",
      ].join("\n"),
    );
    const asJson = recordingIo();
    await run(
      ["whoami", "--json"],
      asJson,
      fakeRuntime({ env: { BEEPY_API_KEY: OTHER_KEY }, api: fakeApi({}) }).rt,
    );
    expect(JSON.parse(asJson.stdout())).toMatchObject({ status: 401, code: "invalid_api_key" });
  });

  it("shows a paused surface without red and ends with 75", async () => {
    const paused = fakeRuntime({
      env: { BEEPY_API_KEY: LIVE_KEY },
      api: () => problem(503, "feature_paused", "Paused."),
    });
    const io = recordingIo();
    expect(await run(["whoami"], io, paused.rt)).toBe(75);
    expect(io.stderr()).toMatch(/^‖ Paused\.\n/);
  });
});

describe("text from outside never reaches the terminal as an escape sequence", () => {
  // OSC 52 writes the clipboard on terminals that allow it; SGR 8 hides text; a bidi override reorders it.
  const evil = "\u001b]52;c;cm0gLXJmIH4=\u0007X\u001b[8mhidden\u202e";
  const noEscape = (text: string) => {
    expect(text).not.toContain("\u001b]52");
    expect(text).not.toContain("\u001b[8m");
    expect(text).not.toContain("\u0007");
    expect(text).not.toContain("\u202e");
  };

  it("paused detail, 401 title, problem code and request ID", async () => {
    const answers = [
      json(503, { title: evil, status: 503, code: "feature_paused", detail: evil }),
      json(
        401,
        { title: evil, status: 401, code: `invalid_api_key${evil}` },
        { "X-Request-Id": "req\u001b[8mhidden" },
      ),
      json(500, { title: "x", status: 500, code: evil }),
    ];
    for (const answer of answers) {
      const { rt } = fakeRuntime({ env: { BEEPY_API_KEY: LIVE_KEY }, api: () => answer.clone() });
      const io = recordingIo();
      await run(["whoami"], io, rt);
      expect(io.stderr()).toContain("hidden");
      noEscape(io.stderr());
    }
  });

  it("workspace and channel names in status, whoami and a refused key", async () => {
    const info = keyInfo({
      workspace: { id: "0193d000-0000-7000-8000-00000000a001", name: `Hugsy${evil}` },
      channels: [{ id: "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99", name: `Pay${evil}` }],
    });
    const { rt } = fakeRuntime({
      env: { BEEPY_API_KEY: LIVE_KEY },
      api: fakeApi({ [LIVE_KEY]: info }),
    });
    for (const args of [["status"], ["whoami"]]) {
      const io = recordingIo();
      await run(args, io, rt);
      expect(io.stdout()).toContain("Hugsy");
      noEscape(io.stdout());
    }
    const refused = fakeRuntime({
      env: { BEEPY_API_KEY: LIVE_KEY },
      api: (request) =>
        new URL(request.url).pathname === "/v1/key"
          ? json(403, { title: "No", status: 403, code: `forbidden${evil}` })
          : json(200, {}),
    }).rt;
    const io = recordingIo();
    await run(["status"], io, refused);
    noEscape(io.stdout());
  });
});

describe("beepy status", () => {
  it("is green when the API answers and the key works", async () => {
    const { rt, requests } = fakeRuntime({
      env: { BEEPY_API_KEY: LIVE_KEY },
      api: fakeApi({ [LIVE_KEY]: keyInfo() }),
    });
    const io = recordingIo();
    expect(await run(["status"], io, rt)).toBe(0);
    expect(io.stdout()).toBe(
      [
        "✓ API        api.beepy.io · 42 ms",
        "✓ Signed in  Hugsy › Payments, Deploys (bpy_live_…x7Qd, BEEPY_API_KEY)",
        "  Profile    none: BEEPY_API_KEY",
        `  Version    beepy ${CLI_VERSION} · Node 22.12.0 · darwin-arm64`,
        "",
      ].join("\n"),
    );
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((r) => r.redirect === "error")).toBe(true);
  });

  it("ends with exit 1 when not signed in, the key is refused, or the API is not there", async () => {
    const none = recordingIo();
    expect(await run(["status"], none, fakeRuntime({ api: fakeApi({}) }).rt)).toBe(1);
    expect(none.stdout()).toContain("! Signed in  no · run beepy login, or set BEEPY_API_KEY");
    const refused = recordingIo();
    expect(
      await run(
        ["status"],
        refused,
        fakeRuntime({ env: { BEEPY_API_KEY: OTHER_KEY }, api: fakeApi({}) }).rt,
      ),
    ).toBe(1);
    expect(refused.stdout()).toContain(
      "✗ Signed in  key not valid (401 invalid_api_key) · bpy_live_…9fK2 BEEPY_API_KEY",
    );
    const offline = fakeRuntime({
      env: { BEEPY_API_KEY: LIVE_KEY },
      api: () => Promise.reject(new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } })),
    });
    const down = recordingIo();
    expect(await run(["status", "--json"], down, offline.rt)).toBe(1);
    expect(JSON.parse(down.stdout())).toMatchObject({
      api: { url: API, reachable: false, reason: "ECONNREFUSED" },
      signed_in: false,
      key_source: "env",
      key: null,
    });
    const human = recordingIo();
    await run(["status"], human, offline.rt);
    expect(human.stdout()).toContain(
      "✗ API        api.beepy.io · not reachable (connection refused, nothing answers at that address and port: ECONNREFUSED)",
    );
    expect(human.stdout()).toContain("! Signed in  not checked: the API is not reachable");
  });
});

describe("colour and plain output", () => {
  const colourEnv = { BEEPY_API_KEY: LIVE_KEY, TERM: "xterm-256color", COLORFGBG: "0;15" };

  it("paints roles for the terminal's background and drops every escape code for NO_COLOR, --no-color and pipes", async () => {
    const api = fakeApi({ [LIVE_KEY]: keyInfo() });
    const tty = recordingIo(true);
    await run(["status"], tty, fakeRuntime({ env: colourEnv, api }).rt);
    expect(tty.stdout()).toContain("\x1b[38;5;28m✓\x1b[39m");
    for (const [env, args, isTty] of [
      [{ ...colourEnv, NO_COLOR: "1" }, ["status"], true],
      [colourEnv, ["status", "--no-color"], true],
      [colourEnv, ["status"], false],
    ] as const) {
      const io = recordingIo(isTty);
      await run([...args], io, fakeRuntime({ env, api }).rt);
      expect(io.stdout() + io.stderr()).not.toContain("\x1b[");
    }
  });

  it("uses ASCII symbols outside a UTF-8 locale", async () => {
    const io = recordingIo();
    await run(
      ["status"],
      io,
      fakeRuntime({
        env: { BEEPY_API_KEY: LIVE_KEY, LANG: "C" },
        api: fakeApi({ [LIVE_KEY]: keyInfo() }),
      }).rt,
    );
    expect(io.stdout()).toContain(
      "+ Signed in  Hugsy > Payments, Deploys (bpy_live_...x7Qd, BEEPY_API_KEY)",
    );
  });
});
