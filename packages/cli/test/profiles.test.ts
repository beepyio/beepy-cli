// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { KeyInfo } from "@beepyio/sdk";
import { readConfig, type HostProfiles, type Identity } from "../src/core/key-store.js";
import { autoName, setLocalChannel, slugify } from "../src/core/profiles.js";
import { run } from "../src/program.js";
import {
  approveInBrowser,
  fakeRuntime,
  json,
  HUGSY,
  keyInfo,
  LIVE_KEY,
  OTHER_KEY,
  problem,
  recordingIo,
  storeKey,
  type Handler,
} from "./helpers.js";

const API = "https://api.beepy.io";
const THIRD_KEY = "bpy_live_exampleexampleZz99";
const BETA: Identity = {
  ...HUGSY,
  workspace_id: "0193d000-0000-7000-8000-00000000b002",
  workspace_name: "Beta Ops",
};
const betaInfo = (over: Partial<KeyInfo> = {}) =>
  keyInfo({
    id: "beta-key",
    last4: "9fK2",
    workspace: { id: BETA.workspace_id ?? "", name: "Beta Ops" },
    channels: [{ id: "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8b01", name: "Alerts" }],
    ...over,
  });

/** `GET /v1/key` and revoke for known keys; the browser's token answer hands out `browserKey`. */
function fakeApi(
  keys: Record<string, KeyInfo>,
  o: { revoked?: string[]; browserKey?: string; posts?: boolean } = {},
): Handler {
  const revoked = o.revoked ?? [];
  return async (request) => {
    const path = new URL(request.url).pathname;
    const key = (request.headers.get("Authorization") ?? "").replace("Bearer ", "");
    if (path === "/oauth/token") {
      await request.text();
      const handed = o.browserKey ?? LIVE_KEY;
      return json(200, {
        access_token: handed,
        token_type: "Bearer",
        scope: "posts:write",
        api_key_id: keys[handed]?.id ?? "new-key",
        connection_id: "c1",
        workspace: null,
        channel_access: "custom",
        channels: [],
      });
    }
    const info = keys[key];
    if (info === undefined || revoked.includes(key))
      return problem(401, "invalid_api_key", "The API key is not valid.");
    if (path === "/v1/key") return json(200, info);
    if (path === "/v1/key/revoke") {
      revoked.push(key);
      return new Response(null, { status: 204 });
    }
    if (path === "/v1/posts" && o.posts === true) {
      const channel = info.channels?.[0]?.id ?? "";
      return json(201, {
        id: "0193f0a9-4d2e-7c11-b0a1-6f5e4d3c2b1a",
        channel_id: channel,
        is_test: false,
        sender: { type: "api_key", id: info.id, name: "CLI" },
        title: "Disk report",
        text: null,
        priority: "normal",
        status: "open",
        revision: 1,
        tags: [],
        tone: "neutral",
        created_at: "2026-12-09T04:00:00Z",
        updated_at: "2026-12-09T04:00:00Z",
        outcome: "created",
      });
    }
    return problem(404, "not_found", "Not found.");
  };
}

const browser = { openUrl: async (url: string) => (await approveInBrowser(url), true) };
const piped = (key: string) => ({
  stdinIsTTY: false,
  readStdin: () => Promise.resolve(`${key}\n`),
});
const hostOf = async (rt: Parameters<typeof readConfig>[0]): Promise<HostProfiles> =>
  (await readConfig(rt)).hosts[API] ?? { active: null, profiles: {} };

/** The first file layout: one key per API address, the keychain account named after the address. */
function writeV1(dir: string, storage: "keychain" | "file") {
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({
      version: 1,
      hosts: { [API]: { storage, key_id: "k1", made_by_login: true } },
    }),
  );
}

describe("storage v2 and the move from the first layout", () => {
  it("moves a keychain key to profile default without touching the secret", async () => {
    const { rt, keychain, dir, requests } = fakeRuntime({
      api: fakeApi({ [LIVE_KEY]: keyInfo() }),
    });
    writeV1(dir, "keychain");
    keychain.set(API, LIVE_KEY);
    const io = recordingIo();
    expect(await run(["whoami"], io, rt)).toBe(0);
    expect(io.stdout()).toContain("  Profile          default · active profile\n");
    expect([...keychain.entries()]).toEqual([[API, LIVE_KEY]]);
    const host = await hostOf(rt);
    expect(host.active).toBe("default");
    expect(host.profiles.default).toMatchObject({
      secret_ref: API,
      storage: "keychain",
      key_id: "k1",
    });
    // the first `GET /v1/key` with the profile fills in whose key it is
    expect(host.profiles.default?.identity).toMatchObject({ workspace_name: "Hugsy" });
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual(["/v1/key"]);
    expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf8"))).toMatchObject({
      version: 2,
    });
  });

  it("moves a file key and still reads it", async () => {
    const { rt, dir } = fakeRuntime({ platform: "linux", api: fakeApi({ [LIVE_KEY]: keyInfo() }) });
    mkdirSync(dir, { recursive: true });
    writeV1(dir, "file");
    writeFileSync(join(dir, "credentials.json"), JSON.stringify({ [API]: LIVE_KEY }));
    expect(await run(["whoami"], recordingIo(), rt)).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "credentials.json"), "utf8"))).toEqual({
      [API]: LIVE_KEY,
    });
  });

  // Windows ignores the read-only flag on a folder (the only mode bit chmod sets there), so the folder stays writable.
  it.skipIf(process.platform === "win32")(
    "keeps the first layout on disk when the folder cannot be written, and still works",
    async () => {
      const { rt, keychain, dir } = fakeRuntime({ api: fakeApi({ [LIVE_KEY]: keyInfo() }) });
      writeV1(dir, "keychain");
      keychain.set(API, LIVE_KEY);
      chmodSync(dir, 0o500);
      try {
        expect(await run(["status"], recordingIo(), rt)).toBe(0);
        expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf8"))).toMatchObject({
          version: 1,
        });
      } finally {
        chmodSync(dir, 0o700);
      }
    },
  );

  it("leaves out profiles whose name breaks the rule (terminal escapes, Object names); the rest still work", async () => {
    const { rt, dir } = fakeRuntime();
    const profile = (ref: string) => ({
      secret_ref: ref,
      storage: "keychain",
      key_id: ref,
      made_by_login: false,
      identity: { workspace_name: "Ops" },
    });
    const osc52 = "work\x1b]52;c;ZWNobyBoaQ==\x07\x1b[8m";
    const profiles: Record<string, unknown> = {
      [osc52]: profile("a"),
      constructor: profile("b"),
      Work: profile("c"),
      ok: profile("d"),
    };
    Object.defineProperty(profiles, "__proto__", { value: profile("e"), enumerable: true });
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({ version: 2, hosts: { [API]: { active: osc52, profiles } } }),
    );
    const host = (await readConfig(rt)).hosts[API];
    expect(Object.keys(host?.profiles ?? {})).toEqual(["ok"]);
    expect(host?.active).toBeNull();
    const io = recordingIo();
    expect(await run(["profiles"], io, rt)).toBe(0);
    expect(io.stdout()).toContain("  ok  ");
    const shown = io.stdout() + io.stderr();
    expect(shown).not.toContain("\x1b");
    expect(shown).not.toContain("\x07");
    const named = recordingIo();
    expect(await run(["--profile", "constructor", "send", "Hi"], named, rt)).toBe(64);
    expect(named.stderr()).toContain('not "constructor"');
  });

  it("never reads or overwrites a file from a newer beepy", async () => {
    const { rt, dir } = fakeRuntime();
    const newer = JSON.stringify({ version: 3, hosts: {} });
    writeFileSync(join(dir, "config.json"), newer);
    const io = recordingIo();
    expect(await run(["whoami"], io, rt)).toBe(1);
    expect(io.stderr()).toContain("made by a newer beepy; update it.");
    expect(await run(["login", "--with-key"], recordingIo(), { ...rt, ...piped(LIVE_KEY) })).toBe(
      1,
    );
    expect(readFileSync(join(dir, "config.json"), "utf8")).toBe(newer);
  });
});

describe("which profile a command uses", () => {
  async function twoProfiles() {
    const m = fakeRuntime({
      api: fakeApi({ [LIVE_KEY]: keyInfo(), [OTHER_KEY]: betaInfo() }),
    });
    await storeKey(m.rt, API, LIVE_KEY, { key_id: "a", made_by_login: true }, "acme");
    await storeKey(m.rt, API, OTHER_KEY, { key_id: "b", made_by_login: true }, "beta", BETA);
    return m;
  }
  const keyOf = (requests: Request[]) => requests.at(-1)?.headers.get("Authorization");

  it("BEEPY_API_KEY > --profile > BEEPY_PROFILE > active", async () => {
    const { rt, requests } = await twoProfiles();
    // the last one stored is active
    expect(await run(["whoami"], recordingIo(), rt)).toBe(0);
    expect(keyOf(requests)).toBe(`Bearer ${OTHER_KEY}`);
    const fromEnv = { ...rt, env: { ...rt.env, BEEPY_PROFILE: "acme" } };
    const io = recordingIo();
    expect(await run(["whoami"], io, fromEnv)).toBe(0);
    expect(keyOf(requests)).toBe(`Bearer ${LIVE_KEY}`);
    expect(io.stdout()).toContain("  Profile          acme · from BEEPY_PROFILE\n");
    const option = recordingIo();
    expect(await run(["--profile", "beta", "whoami"], option, fromEnv)).toBe(0);
    expect(keyOf(requests)).toBe(`Bearer ${OTHER_KEY}`);
    expect(option.stdout()).toContain("  Profile          beta · from --profile\n");
    const envKey = { ...fromEnv, env: { ...fromEnv.env, BEEPY_API_KEY: THIRD_KEY } };
    const warned = recordingIo();
    await run(["whoami", "--profile", "beta"], warned, envKey);
    expect(keyOf(requests)).toBe(`Bearer ${THIRD_KEY}`);
    expect(warned.stderr()).toContain("! BEEPY_API_KEY is set, so --profile beta is ignored.\n");
    const ci = recordingIo();
    await run(["whoami"], ci, { ...envKey, env: { ...envKey.env, CI: "true" } });
    expect(ci.stderr()).toContain("! BEEPY_API_KEY is set, so BEEPY_PROFILE (acme) is ignored.\n");
  });

  it("refuses an unknown profile, several without one in use, and a bad name, before any call", async () => {
    const { rt, requests } = await twoProfiles();
    const unknown = recordingIo();
    expect(await run(["--profile", "acme2", "send", "Hi"], unknown, rt)).toBe(1);
    expect(unknown.stderr()).toContain('✗ No profile named "acme2" on api.beepy.io.\n');
    expect(unknown.stderr()).toContain("Profiles: acme, beta");
    const bad = recordingIo();
    expect(await run(["--profile", "Acme!", "send", "Hi"], bad, rt)).toBe(64);
    expect(bad.stderr()).toContain('A profile name takes a-z 0-9 _ - (up to 32), not "Acme!"');
    const config = join(rt.env.BEEPY_CONFIG_DIR ?? "", "config.json");
    const raw = JSON.parse(readFileSync(config, "utf8")) as {
      hosts: Record<string, { active: string | null }>;
    };
    const host = raw.hosts[API];
    if (host !== undefined) host.active = null;
    writeFileSync(config, JSON.stringify(raw));
    const none = recordingIo();
    expect(await run(["send", "Hi"], none, rt)).toBe(1);
    expect(none.stderr()).toContain(
      "Several profiles and none in use. Choose one: beepy profiles use <name>",
    );
    expect(requests).toEqual([]);
  });

  it("names a profile whose key no longer works, and never falls back to another", async () => {
    const { rt, requests } = await twoProfiles();
    const dead = { ...rt, fetch: fakeRuntimeFetch(requests, fakeApi({ [OTHER_KEY]: betaInfo() })) };
    const io = recordingIo();
    expect(await run(["--profile", "acme", "whoami"], io, dead)).toBe(1);
    expect(io.stderr()).toContain(
      "✗ The key of profile acme no longer works (401 invalid_api_key)",
    );
    expect(io.stderr()).toContain("It was revoked, or you left the workspace.");
    expect(io.stderr()).toContain("Sign in again: beepy login --profile acme");
    expect(io.stderr()).toContain("Or remove it:  beepy profiles remove acme");
    expect(requests.every((r) => r.headers.get("Authorization") === `Bearer ${LIVE_KEY}`)).toBe(
      true,
    );
  });
});

function fakeRuntimeFetch(requests: Request[], api: Handler) {
  return async (request: Request) => {
    requests.push(request.clone());
    return api(request);
  };
}

describe("profile names", () => {
  const host = (...names: string[]): HostProfiles => ({
    active: null,
    profiles: Object.fromEntries(names.map((n) => [n, {} as never])),
  });
  it("starts with default, then the workspace slug, then the e-mail, then a number", () => {
    expect(autoName(host(), HUGSY)).toBe("default");
    expect(autoName(host("default"), HUGSY)).toBe("hugsy");
    const withMail = { ...HUGSY, email: "Rabia.K@example.com" };
    expect(autoName(host("default", "hugsy"), withMail)).toBe("hugsy-rabia-k");
    expect(autoName(host("default", "hugsy", "hugsy-rabia-k"), withMail)).toBe("hugsy-rabia-k-2");
    expect(autoName(host("default", "hugsy"), HUGSY)).toBe("hugsy-2");
    expect(autoName(host("x"), { ...HUGSY, workspace_slug: "acme" })).toBe("acme");
    const long = autoName(host("x"), { ...HUGSY, workspace_name: "A".repeat(50) });
    expect(long).toHaveLength(32);
  });
  it("never takes a server slug that is not a profile name, nor a name every object has", () => {
    const odd = { ...HUGSY, workspace_slug: "Hugsy\x1b[8m", workspace_name: "Hugsy" };
    expect(autoName(host("x"), odd)).toBe("hugsy");
    const proto = { ...HUGSY, workspace_slug: null, workspace_name: "Constructor", email: null };
    expect(autoName(host("x"), proto)).toBe("constructor-2");
  });
  it("makes a workspace name into a-z 0-9 -", () => {
    expect(slugify("  Şirket Ünal & Co.  ")).toBe("sirket-unal-co");
    expect(slugify("🚀")).toBe("workspace");
  });
});

describe("beepy login with profiles", () => {
  const capturing = (seen: URL[]) => ({
    openUrl: async (url: string) => {
      const { authorize } = await approveInBrowser(url);
      seen.push(authorize);
      return true;
    },
  });

  it("asks the consent for another account and preselects the previous key only when signing a profile in again", async () => {
    const seen: URL[] = [];
    const { rt } = fakeRuntime({
      api: fakeApi(
        { [LIVE_KEY]: keyInfo(), [OTHER_KEY]: betaInfo() },
        { revoked: [OTHER_KEY], browserKey: LIVE_KEY },
      ),
      ...capturing(seen),
    });
    expect(await run(["login"], recordingIo(), rt)).toBe(0);
    await storeKey(rt, API, OTHER_KEY, { key_id: "old-key", made_by_login: true }, "beta", BETA);
    expect(await run(["login", "--new"], recordingIo(), rt)).toBe(0);
    // The browser signs in to the other workspace, so this is refused; the URL is what counts here.
    expect(await run(["--profile", "beta", "login", "--new"], recordingIo(), rt)).toBe(1);
    const [first, plainNew, again] = seen;
    expect(first?.searchParams.has("prompt")).toBe(false);
    expect(first?.searchParams.has("previous_key_id")).toBe(false);
    expect(again?.searchParams.get("prompt")).toBe("select_account");
    expect(again?.searchParams.get("previous_key_id")).toBe("old-key");
    expect(plainNew?.searchParams.get("prompt")).toBe("select_account");
    expect(plainNew?.searchParams.has("previous_key_id")).toBe(false);
  });

  it("names the account that signed in and keys the profile by it", async () => {
    const maker = {
      id: "0193c000-0000-7000-8000-00000000d001",
      name: "Dana",
      email: "dana.okafor@hugsy.example",
    };
    const { rt } = fakeRuntime({ api: fakeApi({ [LIVE_KEY]: keyInfo({ maker }) }), ...browser });
    const io = recordingIo();
    expect(await run(["login"], io, rt)).toBe(0);
    // 83 columns on one line: the channel and the profile go on the next line.
    expect(io.stdout()).toContain(
      "✓ Signed in: dana.okafor@hugsy.example · Hugsy\n  › Payments, Deploys (profile default)\n",
    );
    const profile = (await hostOf(rt)).profiles.default;
    expect(profile?.identity?.account_id).toBe(maker.id);
    expect(profile?.identity?.email).toBe(maker.email);
    const other = recordingIo();
    expect(await run(["login", "--json"], other, rt)).toBe(0);
    expect(JSON.parse(other.stdout())).toMatchObject({
      account: { id: maker.id, email: maker.email },
    });
  });

  it("clears the default channel kept here when the new key does not reach it", async () => {
    const reached = [
      {
        id: "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a91",
        name: "Payments",
        recipients: "team" as const,
        default: true,
      },
    ];
    const { rt } = fakeRuntime({
      api: fakeApi(
        { [LIVE_KEY]: keyInfo({ reached_channels: reached, reached_count: 1 }) },
        { revoked: [OTHER_KEY] },
      ),
      ...browser,
    });
    await storeKey(rt, API, OTHER_KEY, { key_id: "old", made_by_login: true });
    await setLocalChannel(rt, API, "default", {
      id: "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99",
      name: "Gone",
    });
    const io = recordingIo();
    expect(await run(["login"], io, rt)).toBe(0);
    expect(io.stderr()).toContain("Default channel #Gone cleared: the new key does not reach it.");
    expect((await hostOf(rt)).profiles.default?.channel).toBeNull();
  });

  it("adds a profile for a new workspace, makes it active and revokes nothing", async () => {
    const revoked: string[] = [];
    const { rt } = fakeRuntime({
      api: fakeApi(
        { [LIVE_KEY]: keyInfo(), [OTHER_KEY]: betaInfo() },
        { revoked, browserKey: OTHER_KEY },
      ),
      ...browser,
    });
    await storeKey(rt, API, LIVE_KEY, { key_id: "a", made_by_login: true });
    const io = recordingIo();
    expect(await run(["login", "--new"], io, rt)).toBe(0);
    expect(io.stdout()).toContain("✓ Signed in: Beta Ops › Alerts (profile beta-ops)\n");
    expect(io.stdout()).toContain(
      "  The key bpy_live_…9fK2 is in the macOS Keychain.\n  Commands use profile beta-ops now.\n",
    );
    expect(revoked).toEqual([]);
    const host = await hostOf(rt);
    expect(host.active).toBe("beta-ops");
    expect(Object.keys(host.profiles).sort()).toEqual(["beta-ops", "default"]);
  });

  it("replaces the key of the same workspace and revokes the old one; an already revoked one says nothing", async () => {
    const revoked: string[] = [OTHER_KEY];
    const { rt, keychain } = fakeRuntime({
      api: fakeApi({ [LIVE_KEY]: keyInfo(), [OTHER_KEY]: keyInfo({ id: "old" }) }, { revoked }),
      ...browser,
    });
    await storeKey(rt, API, OTHER_KEY, { key_id: "old", made_by_login: true }, "acme");
    const io = recordingIo();
    expect(await run(["login"], io, rt)).toBe(0);
    expect(io.stdout()).toContain("✓ Signed in again: Hugsy › Payments, Deploys (profile acme)");
    expect(io.stderr()).not.toContain("revoke");
    expect([...keychain.values()]).toEqual([LIVE_KEY]);
    expect(Object.keys((await hostOf(rt)).profiles)).toEqual(["acme"]);
  });

  it("refuses --profile of another workspace, revokes the new key and leaves the profile alone", async () => {
    const revoked: string[] = [];
    const { rt, keychain } = fakeRuntime({
      api: fakeApi(
        { [LIVE_KEY]: keyInfo(), [OTHER_KEY]: betaInfo() },
        { revoked, browserKey: OTHER_KEY },
      ),
      ...browser,
    });
    await storeKey(rt, API, LIVE_KEY, { key_id: "a", made_by_login: true }, "acme");
    const before = await hostOf(rt);
    const io = recordingIo();
    expect(await run(["login", "--new", "--profile", "acme"], io, rt)).toBe(1);
    expect(io.stderr()).toContain(
      "✗ Profile acme is Hugsy, but the browser signed in as Beta Ops.\n  Nothing changed; the new key was revoked. Use another --profile name.\n",
    );
    expect(revoked).toEqual([OTHER_KEY]);
    expect(await hostOf(rt)).toEqual(before);
    expect([...keychain.values()]).toEqual([LIVE_KEY]);
  });

  it("updates the existing profile when --profile names a new name for a known workspace", async () => {
    const { rt } = fakeRuntime({
      api: fakeApi({ [LIVE_KEY]: keyInfo(), [OTHER_KEY]: keyInfo({ id: "old" }) }),
      ...browser,
    });
    await storeKey(rt, API, OTHER_KEY, { key_id: "old", made_by_login: true }, "acme");
    const io = recordingIo();
    expect(await run(["login", "--profile", "work"], io, rt)).toBe(0);
    expect(io.stdout()).toContain("(profile acme)");
    expect(io.stderr()).toContain(
      "This workspace is already profile acme. Rename it: beepy profiles rename acme work",
    );
    expect(Object.keys((await hostOf(rt)).profiles)).toEqual(["acme"]);
  });

  it("makes a named profile for a new workspace without making it active", async () => {
    const { rt } = fakeRuntime({
      api: fakeApi({ [LIVE_KEY]: keyInfo(), [OTHER_KEY]: betaInfo() }),
      ...piped(OTHER_KEY),
    });
    await storeKey(rt, API, LIVE_KEY, { key_id: "a", made_by_login: true });
    expect(await run(["login", "--with-key", "--profile", "ops"], recordingIo(), rt)).toBe(0);
    const host = await hostOf(rt);
    expect(host.active).toBe("default");
    expect(host.profiles.ops).toMatchObject({
      made_by_login: false,
      identity: { workspace_name: "Beta Ops" },
    });
  });

  it("never revokes a pasted key it replaces", async () => {
    const revoked: string[] = [];
    const { rt } = fakeRuntime({
      api: fakeApi({ [LIVE_KEY]: keyInfo(), [OTHER_KEY]: keyInfo({ id: "pasted" }) }, { revoked }),
      ...browser,
    });
    await storeKey(rt, API, OTHER_KEY, { key_id: "pasted", made_by_login: false });
    expect(await run(["login", "--new"], recordingIo(), rt)).toBe(0);
    expect(revoked).toEqual([]);
  });

  it("replaces a carried-over profile whose key no longer works", async () => {
    const { rt, keychain, dir } = fakeRuntime({
      api: fakeApi({ [LIVE_KEY]: keyInfo() }),
      ...browser,
    });
    writeV1(dir, "keychain");
    keychain.set(API, OTHER_KEY);
    expect(await run(["login"], recordingIo(), rt)).toBe(0);
    const host = await hostOf(rt);
    expect(Object.keys(host.profiles)).toEqual(["default"]);
    expect(host.profiles.default?.identity?.workspace_name).toBe("Hugsy");
    expect([...keychain.values()]).toEqual([LIVE_KEY]);
  });
});

describe("beepy logout and beepy profiles", () => {
  it("cuts long accounts and workspaces so the table fits 80 columns", async () => {
    const { rt } = fakeRuntime({ api: fakeApi({}) });
    const long: Identity = {
      ...HUGSY,
      email: "greta.zeller43@yarrow-health.example",
      workspace_name: "Quartz Analytics International",
    };
    await storeKey(rt, API, LIVE_KEY, { key_id: "a", made_by_login: true }, "default", long);
    await storeKey(rt, API, OTHER_KEY, { key_id: "b", made_by_login: true }, "quartz-analytics", {
      ...long,
      workspace_id: "w2",
    });
    const io = recordingIo();
    expect(await run(["profiles"], io, rt)).toBe(0);
    expect(
      io
        .stdout()
        .split("\n")
        .every((line) => line.length <= 80),
    ).toBe(true);
    expect(io.stdout()).toContain("…");
  });

  async function three() {
    const revoked: string[] = [];
    const m = fakeRuntime({
      api: fakeApi(
        { [LIVE_KEY]: keyInfo(), [OTHER_KEY]: betaInfo(), [THIRD_KEY]: betaInfo({ id: "c" }) },
        { revoked },
      ),
    });
    await storeKey(m.rt, API, THIRD_KEY, { key_id: "c", made_by_login: false }, "pasted", BETA);
    await storeKey(m.rt, API, OTHER_KEY, { key_id: "b", made_by_login: true }, "beta", BETA);
    await storeKey(m.rt, API, LIVE_KEY, { key_id: "a", made_by_login: true }, "acme");
    return { ...m, revoked };
  }

  it("lists profiles from the file alone, and checks them with --check", async () => {
    const { rt, requests, revoked } = await three();
    const io = recordingIo();
    expect(await run(["profiles"], io, rt)).toBe(0);
    expect(requests).toEqual([]);
    expect(io.stdout()).toBe(
      [
        "Profiles on api.beepy.io",
        "    NAME    ACCOUNT  WORKSPACE  CHANNEL  KEY",
        "  * acme    —        Hugsy      —        bpy_live_…x7Qd",
        "    beta    —        Beta Ops   —        bpy_live_…9fK2",
        "    pasted  —        Beta Ops   —        bpy_live_…Zz99",
        "",
        "  * in use (active profile). Switch: beepy profiles use <name>",
        "",
      ].join("\n"),
    );
    revoked.push(OTHER_KEY);
    const checked = recordingIo();
    expect(await run(["profiles", "--check"], checked, rt)).toBe(0);
    expect(checked.stdout()).toContain("bpy_live_…9fK2  key revoked\n");
    expect(checked.stdout()).toContain("bpy_live_…x7Qd  ok\n");
    const asJson = recordingIo();
    expect(await run(["--json", "profiles"], asJson, rt)).toBe(0);
    expect(JSON.parse(asJson.stdout())).toMatchObject({
      api_url: API,
      active: "acme",
      profiles: [
        {
          name: "acme",
          active: true,
          account: { email: null },
          workspace: { name: "Hugsy" },
          key: { prefix: "bpy_live_", last4: "x7Qd" },
          made_by_login: true,
          stored_in: "macOS Keychain",
          channel: null,
        },
        { name: "beta" },
        { name: "pasted" },
      ],
    });
  });

  it("switches, renames (the key stays put) and removes profiles", async () => {
    const { rt, keychain, revoked } = await three();
    const use = recordingIo();
    expect(await run(["profiles", "use", "beta"], use, rt)).toBe(0);
    expect(use.stdout()).toBe("✓ Now using profile beta (Beta Ops).\n");
    const secrets = new Map(keychain);
    expect(await run(["profiles", "rename", "beta", "ops"], recordingIo(), rt)).toBe(0);
    expect(new Map(keychain)).toEqual(secrets);
    expect((await hostOf(rt)).active).toBe("ops");
    const taken = recordingIo();
    expect(await run(["profiles", "rename", "ops", "acme"], taken, rt)).toBe(1);
    expect(taken.stderr()).toContain("A profile named acme already exists.");
    const removed = recordingIo();
    expect(await run(["profiles", "remove", "ops"], removed, rt)).toBe(0);
    expect(removed.stdout()).toBe(
      "✓ Removed profile ops; its key bpy_live_…9fK2 was revoked and removed from the macOS Keychain.\n",
    );
    expect(removed.stderr()).toContain(
      "Several profiles are left. Choose one: beepy profiles use <name>",
    );
    expect(revoked).toEqual([OTHER_KEY]);
    expect((await hostOf(rt)).active).toBeNull();
    expect(await run(["profiles", "use", "nope"], recordingIo(), rt)).toBe(1);
  });

  it("signs out of one profile, moves the active one to the last left, and --all signs out of every one", async () => {
    const { rt, keychain, revoked } = await three();
    expect(await run(["profiles", "remove", "pasted"], recordingIo(), rt)).toBe(0);
    const one = recordingIo();
    expect(await run(["logout"], one, rt)).toBe(0);
    expect(one.stdout()).toContain("✓ Profile acme is removed.\n");
    expect(one.stderr()).toContain("Now using profile beta.");
    expect((await hostOf(rt)).active).toBe("beta");
    expect(await run(["profiles", "remove", "beta"], recordingIo(), rt)).toBe(0);
    await storeKey(rt, API, THIRD_KEY, { key_id: "a2", made_by_login: true }, "acme");
    await storeKey(rt, API, OTHER_KEY, { key_id: "b2", made_by_login: false }, "beta", BETA);
    const all = recordingIo();
    expect(await run(["--json", "logout", "--all"], all, rt)).toBe(0);
    expect(JSON.parse(all.stdout())).toMatchObject({
      status: "signed_out",
      profiles: [
        { profile: "acme", revoked: true },
        { profile: "beta", revoked: false },
      ],
    });
    expect(keychain.size).toBe(0);
    expect(revoked).toEqual([LIVE_KEY, OTHER_KEY, THIRD_KEY]);
  });
});

describe("where a post went", () => {
  it("names the profile only when there are several", async () => {
    const { rt } = fakeRuntime({
      api: fakeApi(
        {
          [LIVE_KEY]: keyInfo({
            channels: [{ id: "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99", name: "ops" }],
          }),
          [OTHER_KEY]: betaInfo(),
        },
        { posts: true },
      ),
    });
    await storeKey(rt, API, LIVE_KEY, { key_id: "a", made_by_login: true }, "acme");
    const single = recordingIo();
    expect(await run(["send", "Disk report"], single, rt)).toBe(0);
    expect(single.stdout()).toContain('✓ Sent "Disk report" to Hugsy › #ops\n');
    await storeKey(rt, API, OTHER_KEY, { key_id: "b", made_by_login: true }, "beta", BETA);
    const several = recordingIo();
    expect(await run(["--profile", "acme", "send", "Disk report"], several, rt)).toBe(0);
    expect(several.stdout()).toContain('✓ Sent "Disk report" to Hugsy › #ops · profile acme\n');
    const ascii = recordingIo();
    const plainRt = { ...rt, env: { ...rt.env, LANG: "C" } };
    expect(await run(["--profile", "acme", "send", "Disk report"], ascii, plainRt)).toBe(0);
    expect(ascii.stdout()).toContain('+ Sent "Disk report" to Hugsy > #ops - profile acme\n');
  });
});
