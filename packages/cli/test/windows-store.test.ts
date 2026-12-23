// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hostProfiles } from "../src/core/key-store.js";
import { forgetProfile, resolveKey } from "../src/core/profiles.js";
import { run } from "../src/program.js";
import {
  credentialArgs,
  credentialScript,
  decodeCredentialArgs,
  windowsUser,
} from "../src/core/windows-store.js";
import {
  fakeRuntime,
  fakeWindows,
  json,
  keyInfo,
  LIVE_KEY,
  problem,
  recordingIo,
  storeKey,
} from "./helpers.js";

const URL_ = "https://api.beepy.io";
const REF = `${URL_}#k1`;
const TARGET = `beepy-cli:${REF}`;
const USER_ENV = { USERDOMAIN: "HUGSY", USERNAME: "dana", SystemRoot: "C:\\Windows" };
const POWERSHELL = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const ICACLS = "C:\\Windows\\System32\\icacls.exe";

function windowsMachine(o: { credentialManager?: boolean; icacls?: boolean } = {}) {
  const win = fakeWindows(o);
  const machine = fakeRuntime({
    platform: "win32",
    exec: win.exec,
    env: USER_ENV,
    api: (request) =>
      new URL(request.url).pathname === "/v1/key"
        ? json(200, keyInfo())
        : problem(404, "not_found", "Not found."),
  });
  return { ...machine, win };
}

/** The key must never be part of a program's arguments. */
function expectKeyNeverInArgs(calls: readonly { readonly args: readonly string[] }[]) {
  for (const call of calls) {
    expect(call.args.join(" ")).not.toContain(LIVE_KEY);
    expect(decodeCredentialArgs(call.args) ?? "").not.toContain(LIVE_KEY);
  }
}

describe("Windows Credential Manager script", () => {
  it("is fixed per call, holds no name or key, and reads both from stdin", () => {
    for (const op of ["get", "set", "delete"] as const) {
      const script = credentialScript(op);
      expect(decodeCredentialArgs(credentialArgs(op))).toBe(script);
      expect(script).toContain("$target = [Console]::In.ReadLine()");
      expect(script).toContain("PersistLocalMachine = 2");
      expect(script).not.toContain("beepy-cli:");
    }
    expect(credentialScript("set")).toContain("$secret = [Console]::In.ReadLine()");
    expect(credentialArgs("get").slice(0, 4)).toEqual([
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
    ]);
  });

  it("names the user for icacls as DOMAIN\\user", () => {
    const rt = fakeRuntime().rt;
    expect(windowsUser({ ...rt, env: USER_ENV })).toBe("HUGSY\\dana");
    expect(windowsUser({ ...rt, env: { USERNAME: "dana" } })).toBe("dana");
    expect(windowsUser({ ...rt, env: {} })).toBeNull();
  });
});

describe("key store on Windows", () => {
  it("keeps the key in the Credential Manager, the key only on stdin, and only its id beside it", async () => {
    const { rt, win, dir } = windowsMachine();
    expect(await storeKey(rt, URL_, LIVE_KEY, { key_id: "k1", made_by_login: true })).toBe(
      "credential_manager",
    );
    expect([...win.credentials]).toEqual([[TARGET, LIVE_KEY]]);
    const write = win.calls.find((c) => decodeCredentialArgs(c.args)?.includes("::Write("));
    expect(write).toMatchObject({ file: POWERSHELL, input: `${TARGET}\n${LIVE_KEY}\n` });
    expectKeyNeverInArgs(win.calls);
    expect(readFileSync(join(dir, "config.json"), "utf8")).not.toContain(LIVE_KEY);
    expect(existsSync(join(dir, "credentials.json"))).toBe(false);
    const found = await resolveKey(rt, URL_);
    expect(found).toMatchObject({ key: LIVE_KEY, source: "credential_manager" });
    await forgetProfile(rt, URL_, "default");
    expect(win.credentials.size).toBe(0);
    expect(await resolveKey(rt, URL_)).toBeNull();
  });

  it("falls back to a file made owner-only with icacls before the key is written into it", async () => {
    const { rt, win, dir } = windowsMachine({ credentialManager: false });
    expect(await storeKey(rt, URL_, LIVE_KEY, { key_id: "k1", made_by_login: false })).toBe("file");
    const icacls = win.calls.filter((c) => c.file === ICACLS);
    expect(icacls).toHaveLength(1);
    expect(icacls[0]?.args.slice(1)).toEqual(["/inheritance:r", "/grant:r", "HUGSY\\dana:F"]);
    expect(icacls[0]?.args[0]).toMatch(/credentials\.json\.[0-9a-f]{12}\.tmp$/);
    expect(icacls[0]?.fileText).toBe("");
    expect(JSON.parse(readFileSync(join(dir, "credentials.json"), "utf8"))).toEqual({
      [REF]: LIVE_KEY,
    });
    expectKeyNeverInArgs(win.calls);
    expect((await resolveKey(rt, URL_))?.source).toBe("file");
    await forgetProfile(rt, URL_, "default");
    expect(existsSync(join(dir, "credentials.json"))).toBe(false);
  });

  it("writes no key at all when the file cannot be made owner-only", async () => {
    const { rt, dir } = windowsMachine({ credentialManager: false, icacls: false });
    await expect(
      storeKey(rt, URL_, LIVE_KEY, { key_id: "k1", made_by_login: false }),
    ).rejects.toMatchObject({ code: "key_store_failed" });
    expect(existsSync(join(dir, "credentials.json"))).toBe(false);
    expect(existsSync(join(dir, "config.json"))).toBe(false);
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("moves a key from the file into the Credential Manager on first use, then out of the file", async () => {
    const { rt, win, dir } = windowsMachine({ credentialManager: false });
    await storeKey(rt, URL_, LIVE_KEY, { key_id: "k1", made_by_login: true });
    expect(existsSync(join(dir, "credentials.json"))).toBe(true);
    win.state.credentialManager = true;
    const found = await resolveKey(rt, URL_);
    expect(found).toMatchObject({ key: LIVE_KEY, source: "credential_manager" });
    expect(found?.profile?.profile.storage).toBe("credential_manager");
    expect([...win.credentials]).toEqual([[TARGET, LIVE_KEY]]);
    expect((await hostProfiles(rt, URL_)).profiles.default?.storage).toBe("credential_manager");
    expect(existsSync(join(dir, "credentials.json"))).toBe(false);
    expectKeyNeverInArgs(win.calls);
    expect((await resolveKey(rt, URL_))?.source).toBe("credential_manager");
  });

  it("keeps using the file when the move cannot be made", async () => {
    const { rt, win, dir } = windowsMachine({ credentialManager: false });
    await storeKey(rt, URL_, LIVE_KEY, { key_id: "k1", made_by_login: true });
    expect(await resolveKey(rt, URL_)).toMatchObject({ key: LIVE_KEY, source: "file" });
    expect((await hostProfiles(rt, URL_)).profiles.default?.storage).toBe("file");
    expect(win.credentials.size).toBe(0);
    expect(existsSync(join(dir, "credentials.json"))).toBe(true);
  });

  it("never moves a file key on macOS or Linux", async () => {
    const { rt } = fakeRuntime({ platform: "linux" });
    await storeKey(rt, URL_, LIVE_KEY, { key_id: "k1", made_by_login: true });
    expect((await resolveKey(rt, URL_))?.source).toBe("file");
  });

  it("whoami names the Credential Manager, and logout removes the key from it", async () => {
    const revoked: string[] = [];
    const { rt, win } = windowsMachine();
    const machine = {
      ...rt,
      fetch: (request: Request) => {
        if (new URL(request.url).pathname === "/v1/key/revoke") {
          revoked.push(LIVE_KEY);
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        return rt.fetch(request);
      },
    };
    await storeKey(machine, URL_, LIVE_KEY, { key_id: "k1", made_by_login: true });
    const who = recordingIo();
    expect(await run(["whoami"], who, machine)).toBe(0);
    expect(who.stdout()).toContain("Stored in        Windows Credential Manager");
    const out = recordingIo();
    expect(await run(["logout"], out, machine)).toBe(0);
    expect(revoked).toEqual([LIVE_KEY]);
    expect(win.credentials.size).toBe(0);
    expect(out.stdout()).toContain("removed from the Windows Credential Manager.");
  });
});
