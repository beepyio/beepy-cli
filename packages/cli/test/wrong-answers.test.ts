// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { askExitCode, type WaitResult } from "../src/core/ask-wait.js";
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
} from "./helpers.js";

// `beepy ask --confirm … && deploy` in front of a server that answers wrongly: only a real Approve may exit 0.
const API = "https://api.beepy.io";
const CHANNEL = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99";
const ASK_ID = "0193f0a9-1111-7aaa-8bbb-00000000000a";
const OTHER_ID = "0193f0a9-1111-7aaa-8bbb-00000000000b";

const ask = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: ASK_ID,
  post_id: "0193f0a9-1111-7aaa-8bbb-000000000002",
  channel_id: CHANNEL,
  kind: "other",
  title: "Ship it?",
  questions: [{ key: "confirm", multi: false, allow_text: false }],
  tags: [],
  tone: "neutral",
  status: "pending",
  expires_at: "2026-12-09T14:52:00Z",
  answer: null,
  created_at: "2026-12-09T14:42:00Z",
  ...over,
});
const answer = (answers: unknown, over: Record<string, unknown> = {}) => ({
  answers,
  answered_by: { first_name: "Dana", last_name: "Whitfield" },
  answered_at: "2026-12-09T14:43:12Z",
  ...over,
});
const answered = (value: unknown) => ask({ status: "answered", answer: value });

/** The answers a wait can get that hold no answer of a person, or none this CLI can read. */
const NOT_ANSWERED: [string, unknown][] = [
  ["a status added later", ask({ status: "superseded", answer: answer({}) })],
  ["the word rejected", ask({ status: "rejected" })],
  ["a status that is a method's name", ask({ status: "toString" })],
  ["an empty object", {}],
  ["a gateway's own JSON", { message: "Service is starting" }],
  ["null", null],
  ["another ask's approve", { ...ask({ id: OTHER_ID }), status: "answered", answer: null }],
  ["answered without an answer", answered(null)],
  ["answered, the answer left out", answered(undefined)],
  ["answered, no answers in it", answered(answer(undefined))],
  ["answered, answers is null", answered(answer(null))],
  ["answered, answers is a text", answered(answer("approve"))],
];

/** The ask as it comes back when nothing is wrong with the create. */
const asked = ask();

async function runAsk(body: unknown, args: readonly string[], create: unknown = asked) {
  const io = recordingIo();
  const { rt } = fakeRuntime({
    env: { BEEPY_API_KEY: LIVE_KEY },
    api: (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/v1/key")
        return json(200, keyInfo({ channels: [{ id: CHANNEL, name: "Deploys" }] }));
      if (request.method !== "POST") return json(200, body);
      return create === asked ? asSent(request, json(201, create)) : json(201, create);
    },
  });
  const code = await run(["ask", "Ship it?", ...args], io, rt);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}

const OPTIONS = ["--option", "stg=Staging", "--option", "prod=Prod", "--wait"];

describe("beepy ask, when what comes back is no answer", () => {
  it.each(NOT_ANSWERED)(
    "%s: exits 1 and says why, with and without --confirm",
    async (_n, body) => {
      for (const args of [["--confirm"], OPTIONS, ["--allow-text", "--wait"]]) {
        const { code, stdout, stderr } = await runAsk(body, args);
        expect(code).toBe(1);
        const said = `${stdout}${stderr}`;
        expect(said).toMatch(/^[!✗] .*(status "|no answer|http_200)/m);
        expect(said).not.toMatch(/Approved|Answered|undefined|Cannot read/);
        if (args[0] !== "--confirm") expect(stdout).toBe("");
      }
    },
  );

  it.each(NOT_ANSWERED)("%s: exits 1 with --json", async (_n, body) => {
    for (const args of [["--confirm"], OPTIONS]) {
      const { code, stdout } = await runAsk(body, [...args, "--json"]);
      expect(code).toBe(1);
      expect(() => JSON.parse(stdout) as unknown).not.toThrow();
    }
  });

  it("another ask's approve is not a yes", async () => {
    const yes = answer({ confirm: { options: ["approve"] } });
    for (const id of [OTHER_ID, undefined]) {
      const { code, stderr } = await runAsk({ ...answered(yes), id }, ["--confirm"]);
      expect(code).toBe(1);
      expect(stderr).toContain("http_200");
    }
  });

  it("the approve of another ask in the answer to the new one is not a yes", async () => {
    const yes = answered(answer({ confirm: { options: ["approve"] } }));
    const { code, stdout, stderr } = await runAsk(yes, ["--confirm"], {
      ...yes,
      title: "Order lunch?",
    });
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).toContain("http_201");
  });

  it("names the status it does not know", async () => {
    const { stdout } = await runAsk(ask({ status: "superseded" }), ["--confirm"]);
    expect(stdout).toBe(
      '! No answer: the ask ended with the status "superseded", which this version of beepy does not know.\n',
    );
    const options = await runAsk(ask({ status: "super\u001b[31mseded" }), OPTIONS);
    expect(options.stdout).toBe("");
    expect(options.stderr).toContain("does not know");
    expect(options.stderr).not.toContain("\u001b[31m");
  });

  it("an ask that comes back from the create without an id or a status exits 1, also with --no-wait", async () => {
    for (const create of [{}, ask({ id: undefined }), ask({ status: undefined })]) {
      for (const args of [["--confirm"], ["--confirm", "--no-wait"], OPTIONS, OPTIONS.slice(0, 4)])
        expect((await runAsk(ask(), args, create)).code).toBe(1);
    }
  });

  it("an answer to another question, or an empty one, is no answer to an --option or --allow-text ask", async () => {
    for (const answers of [
      {},
      { other: { options: ["prod"] } },
      { answer: {} },
      { answer: { options: [] } },
      { answer: { text: "" } },
    ]) {
      const { code, stdout, stderr } = await runAsk(answered(answer(answers)), OPTIONS);
      expect([code, stdout]).toEqual([1, ""]);
      expect(stderr).toMatch(/^! .*no answer/m);
    }
    // A field of another type did not come from Beepy at all.
    for (const wrong of [null, { options: "prod" }, { options: [null] }, { text: 7 }]) {
      const { code, stdout, stderr } = await runAsk(answered(answer({ answer: wrong })), OPTIONS);
      expect([code, stdout]).toEqual([1, ""]);
      expect(stderr).toMatch(/\(200 http_200\)/);
    }
    const good = await runAsk(answered(answer({ answer: { options: ["prod"] } })), OPTIONS);
    expect([good.code, good.stdout]).toEqual([0, "prod\n"]);
  });

  it("an approve that says little about itself is still an approve", async () => {
    const bare = { answers: { confirm: { options: ["approve"] } } };
    const { code, stdout } = await runAsk(answered(bare), ["--confirm"]);
    expect(code).toBe(0);
    expect(stdout).toMatch(/^✓ Approved/);
  });

  it("still says what happened when the ask names no end time", async () => {
    const { code, stdout } = await runAsk(ask({ status: "expired", expires_at: undefined }), [
      "--confirm",
    ]);
    expect(code).toBe(2);
    expect(stdout).toBe("! No answer: the ask expired at ?.\n");
  });
});

describe("askExitCode", () => {
  it("is 1 for every end it does not know, whatever the ask says", () => {
    const yes = answered(answer({ confirm: { options: ["approve"] }, answer: { text: "yes" } }));
    for (const end of ["superseded", "pending", "", "toString", "__proto__", undefined, null, 0]) {
      const result = { ask: yes, end } as unknown as WaitResult;
      expect(askExitCode(result, "confirm", true)).toBe(1);
      expect(askExitCode(result, "answer", false)).toBe(1);
    }
  });
});

describe("a key counts as revoked only when the API says so", () => {
  const wrong: [string, () => Response][] = [
    ["200, empty", () => new Response("", { status: 200 })],
    ["200 with JSON", () => json(200, { message: "Service is starting" })],
    ["200 with a web page", () => new Response("<html>Sign in</html>", { status: 200 })],
    ["202", () => json(202, {})],
    ["a proxy's 401", () => new Response("<html>Sign in</html>", { status: 401 })],
    ["a gateway's 401", () => json(401, { message: "Unauthorized" })],
  ];

  it.each(wrong)("beepy logout on %s: exit 1, the copy stays", async (_what, revoke) => {
    const { rt, keychain } = fakeRuntime({ api: revoke });
    await storeKey(rt, API, LIVE_KEY, { key_id: "k1", made_by_login: true });
    for (const args of [["logout"], ["logout", "--all"], ["logout", "--json"]]) {
      const io = recordingIo();
      expect(await run(args, io, rt)).toBe(1);
      expect(`${io.stdout()}${io.stderr()}`).not.toMatch(/revoked|Signed out/);
      expect(io.stderr() + io.stdout()).toMatch(/http_/);
      expect([...keychain.values()]).toEqual([LIVE_KEY]);
    }
  });

  it.each(wrong)(
    "beepy login on %s: says the previous key was not revoked",
    async (_what, revoke) => {
      const { rt } = fakeRuntime({
        openUrl: async (url) => {
          await approveInBrowser(url);
          return true;
        },
        api: (request) => {
          const path = new URL(request.url).pathname;
          if (path === "/oauth/token")
            return json(200, {
              access_token: LIVE_KEY,
              token_type: "Bearer",
              scope: "posts:write asks:write own:read",
            });
          return path === "/v1/key/revoke" ? revoke() : json(200, keyInfo());
        },
      });
      await storeKey(rt, API, OTHER_KEY, { key_id: "k0", made_by_login: true });
      const io = recordingIo();
      expect(await run(["login", "--new"], io, rt)).toBe(0);
      expect(io.stderr()).not.toContain("was revoked");
      expect(io.stderr()).toContain("! The key this computer used before could not be revoked");
    },
  );
});

describe("what beepy logout and beepy profiles remove say about the key", () => {
  const goneApi = () => problem(401, "invalid_api_key", "The API key is not valid.");
  const signedOut = async (args: readonly string[], lose: boolean) => {
    const { rt, keychain } = fakeRuntime({ api: goneApi });
    await storeKey(rt, API, LIVE_KEY, { key_id: "k1", made_by_login: true });
    if (lose) keychain.clear();
    const io = recordingIo();
    expect(await run(args, io, rt)).toBe(0);
    expect(keychain.size).toBe(0);
    return io.stdout();
  };

  it("a key that is gone already: it no longer worked, not that it is revoked now", async () => {
    expect(await signedOut(["logout"], false)).toBe(
      "✓ Signed out.\n  The key bpy_live_…x7Qd no longer worked; it is removed from the macOS Keychain.\n",
    );
    expect(await signedOut(["profiles", "remove", "default"], false)).toContain(
      "no longer worked and was removed",
    );
  });

  it("a key that is missing here: it could not be revoked", async () => {
    for (const args of [["logout"], ["profiles", "remove", "default"]])
      expect(await signedOut(args, true)).toContain(
        "was missing from the macOS Keychain, so it could not be revoked; revoke it in the web dashboard.",
      );
  });
});
